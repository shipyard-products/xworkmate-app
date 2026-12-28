import { mkdtempSync, rmSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_FLAGD_PORT,
  DEFAULT_GFEATURE_WORKSPACE_ID,
  FEATURE_FLAG_TOOL_SCHEMAS,
  FeatureFlagsService,
  FlagValidationError,
  OTEL_DELTA_ENV_CONTRACT,
  applyFeatureFlagsRoutes,
  computeJcsSha256,
  createFeatureFlagToolMap,
  createFeatureFlagTools,
  createObservabilityHook,
  loadGFeatureEnvConfig,
  runGFeatureCli,
  sanitizeTargetingContext,
  tryCreateOpenFeatureGFeatureProvider,
  type FeatureFlagChangedEvent,
  type FeatureFlagHook,
  type ObservabilityEvaluationRecord,
} from '../src/index.js'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function attachFakeSvcPlusAccount(ctx: Context, tenantCtx: Record<string, unknown> | null): void {
  const get = ctx.get.bind(ctx)
  ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) => {
    if (key === 'svcplusAccount') {
      return {
        getTenantSessionContext: () => tenantCtx,
      }
    }
    return get(key as never)
  }
}

function makeTempOverridesPath(): { dir: string; filePath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-gfeature-flags-'))
  return { dir, filePath: join(dir, 'overrides.json') }
}

describe('dsh-gfeature-flags config & PII sanitization', () => {
  it('loads env config with default workspaceId, localOverridesPath, and detects unconfigured state', () => {
    const empty = loadGFeatureEnvConfig({})
    expect(empty.configured).toBe(false)
    expect(empty.mode).toBe('local_snapshot')
    expect(empty.workspaceId).toBe(DEFAULT_GFEATURE_WORKSPACE_ID)
    expect(empty.localOverridesPath).toBeNull()

    const full = loadGFeatureEnvConfig({
      GFEATURE_ENDPOINT: 'https://gfeature.guance.com/',
      GFEATURE_CLIENT_TOKEN: 'gf_tok_secret_never_echo',
      GFEATURE_ENVIRONMENT: 'prod',
      GFEATURE_PROJECT: 'xworkmate',
      GFEATURE_MODE: 'remote_ofrep',
      GFEATURE_WORKSPACE_ID: 'wksp_8270856bbed0450ca7aac1c6e9d9b1ca',
      GFEATURE_LOCAL_OVERRIDES_PATH: '/var/lib/xworkmate/flags-overrides.json',
    })
    expect(full.configured).toBe(true)
    expect(full.endpoint).toBe('https://gfeature.guance.com')
    expect(full.mode).toBe('remote_ofrep')
    expect(full.environment).toBe('prod')
    expect(full.project).toBe('xworkmate')
    expect(full.localOverridesPath).toBe('/var/lib/xworkmate/flags-overrides.json')
  })

  it('strips raw email PII and secret attributes from targeting context', () => {
    const sanitized = sanitizeTargetingContext(
      {
        targetingKey: 'alice@svc.plus',
        tenantId: 'tenant-1',
        role: 'tenant',
        edition: 'cloud-web',
        email: 'alice@svc.plus',
        sessionToken: 'tok_secret_123',
        authCookie: 'xc_session=abc',
      } as Record<string, string>,
      '1.2.7',
    )
    expect(sanitized.targetingKey).toMatch(/^anon_[a-f0-9]{16}$/)
    expect(sanitized.tenantId).toBe('tenant-1')
    expect(sanitized.role).toBe('tenant')
    expect(sanitized.edition).toBe('cloud-web')
    expect(sanitized['app.version']).toBe('1.2.7')
    const serialized = JSON.stringify(sanitized)
    expect(serialized).not.toContain('alice@svc.plus')
    expect(serialized).not.toContain('tok_secret_123')
    expect(serialized).not.toContain('xc_session')
  })
})

describe('FeatureFlagsService', () => {
  it('gracefully falls back when env vars are missing and supports instant rollback overrides', async () => {
    const ctx = new Context()
    const svc = new FeatureFlagsService(ctx, {
      fallbackFlags: { 'panel-ai-workspace-cloud-web': false, 'xworkmate-web-canary-cohort': 'stable' },
    }, { env: {} })

    expect(svc.diagnostics().providerStatus).toBe('unconfigured')
    expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', true)).toBe(false)
    expect(await svc.evaluateBoolean('unknown-flag', true)).toBe(true)
    expect(await svc.evaluateString('xworkmate-web-canary-cohort', 'default')).toBe('stable')

    const events: FeatureFlagChangedEvent[] = []
    ctx.on('feature-flags/changed', (ev) => events.push(ev))
    svc.setFallbackFlag('panel-ai-workspace-cloud-web', true)
    expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(true)
    expect(events.at(-1)?.reason).toBe('fallback-updated')

    const health = await svc.checkHealth()
    expect(health.ok).toBe(true)
    expect(health.status).toBe('unconfigured')
    await ctx.fiber.dispose()
  })

  it('supports setOverride -> immediate evaluation change -> rollback -> fallback restored and persists across restart', async () => {
    const { dir, filePath } = makeTempOverridesPath()
    try {
      const ctx1 = new Context()
      const events: FeatureFlagChangedEvent[] = []
      ctx1.on('feature-flags/changed', (ev) => events.push(ev))

      const svc1 = new FeatureFlagsService(ctx1, {
        fallbackFlags: {
          'panel-ai-workspace-cloud-web': false,
          'xworkmate-web-canary-cohort': 'stable',
        },
      }, {
        env: {
          GFEATURE_LOCAL_OVERRIDES_PATH: filePath,
          GFEATURE_CLIENT_TOKEN: 'gf_tok_never_allow_in_reason',
        },
      })

      // Baseline fallback
      expect(await svc1.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(false)
      expect(await svc1.evaluateString('xworkmate-web-canary-cohort', 'stable')).toBe('stable')

      // Set overrides on hyphenated keys
      const ov1 = svc1.setOverride('panel-ai-workspace-cloud-web', true, 'daily release canary 2026-12-28')
      const ov2 = svc1.setOverride('xworkmate-web-canary-cohort', 'canary-10pct', 'enable 10% cohort')
      expect(ov1.value).toBe(true)
      expect(ov2.value).toBe('canary-10pct')
      expect(events.at(-1)?.reason).toBe('override-updated')

      // Immediate evaluation reflects override
      const evalBool = await svc1.evaluateBooleanDetails('panel-ai-workspace-cloud-web', false)
      expect(evalBool.value).toBe(true)
      expect(evalBool.reason).toBe('OVERRIDE')
      expect(evalBool.provider).toBe('local-override')

      const evalStr = await svc1.evaluateStringDetails('xworkmate-web-canary-cohort', 'stable')
      expect(evalStr.value).toBe('canary-10pct')
      expect(evalStr.reason).toBe('OVERRIDE')

      const listed1 = await svc1.listFlags()
      expect(listed1.find((f) => f.key === 'panel-ai-workspace-cloud-web')?.source).toBe('override')
      expect(listed1.find((f) => f.key === 'xworkmate-web-canary-cohort')?.source).toBe('override')

      // Reject secret / PII in reason without echoing offending input
      for (const badReason of [
        'asked by alice@svc.plus',
        'using Bearer eyJhbGciOiJIUzI1NiJ9.payload12345.sig12345',
        'token=my_secret_value_123',
        'gf_tok_never_allow_in_reason',
        'call +1-415-555-0199',
      ]) {
        try {
          svc1.setOverride('panel-ai-workspace-cloud-web', false, badReason)
          throw new Error('Expected FlagValidationError')
        } catch (err) {
          expect(err).toBeInstanceOf(FlagValidationError)
          expect((err as FlagValidationError).code).toBe('SECRET_OR_PII_IN_REASON')
          expect((err as Error).message).not.toContain(badReason)
        }
      }

      await ctx1.fiber.dispose()

      // Simulate service restart: overrides persist from GFEATURE_LOCAL_OVERRIDES_PATH
      const ctx2 = new Context()
      const svc2 = new FeatureFlagsService(ctx2, {
        fallbackFlags: {
          'panel-ai-workspace-cloud-web': false,
          'xworkmate-web-canary-cohort': 'stable',
        },
      }, {
        env: { GFEATURE_LOCAL_OVERRIDES_PATH: filePath },
      })

      expect(svc2.diagnostics().localOverridesCount).toBe(2)
      expect(svc2.diagnostics().localOverridesPersisted).toBe(true)
      expect(await svc2.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(true)
      expect(await svc2.evaluateString('xworkmate-web-canary-cohort', 'stable')).toBe('canary-10pct')

      // Rollback single flag -> immediately snaps back to fallback
      const rolledSingle = svc2.rollbackOverride('panel-ai-workspace-cloud-web')
      expect(rolledSingle).toEqual(['panel-ai-workspace-cloud-web'])
      expect(await svc2.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(false)
      expect(await svc2.evaluateString('xworkmate-web-canary-cohort', 'stable')).toBe('canary-10pct')

      // Rollback all remaining -> snaps back to fallback
      const rolledAll = svc2.rollbackOverride()
      expect(rolledAll).toEqual(['xworkmate-web-canary-cohort'])
      expect(await svc2.evaluateString('xworkmate-web-canary-cohort', 'stable')).toBe('stable')
      await ctx2.fiber.dispose()

      // Restart after rollback -> overrides remain cleared
      const ctx3 = new Context()
      const svc3 = new FeatureFlagsService(ctx3, {
        fallbackFlags: {
          'panel-ai-workspace-cloud-web': false,
          'xworkmate-web-canary-cohort': 'stable',
        },
      }, {
        env: { GFEATURE_LOCAL_OVERRIDES_PATH: filePath },
      })
      expect(svc3.diagnostics().localOverridesCount).toBe(0)
      expect(await svc3.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(false)
      expect(await svc3.evaluateString('xworkmate-web-canary-cohort', 'stable')).toBe('stable')
      await ctx3.fiber.dispose()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('evaluates local_snapshot with JCS/SHA-256 verification, svcplusAccount targeting binding, and sync delta', async () => {
    const ctx = new Context()
    attachFakeSvcPlusAccount(ctx, {
      authenticated: true,
      tenantId: 'tenant-beta',
      userId: 'usr-99',
      role: 'admin',
      roles: ['admin'],
      isAdminOrOperator: true,
      edition: 'cloud-web',
      bridgeServerUrl: 'https://bridge.svc.plus',
      llmGatewayUrl: null,
      backupPrefix: null,
      memoryNamespace: null,
      mcpAllowlistVersion: null,
    })

    const secretToken = 'gf_live_secret_token_xyz987'
    let remoteFlags: Record<string, unknown> = {
      'panel-ai-workspace-cloud-web': {
        enabled: true,
        defaultValue: false,
        rules: [
          { attribute: 'tenantId', equals: 'tenant-beta', value: true, variant: 'canary-tenant' },
        ],
      },
      'xworkmate-web-canary-cohort': {
        enabled: true,
        defaultValue: 'stable',
        rules: [
          { attribute: 'role', in: ['admin', 'operator'], value: 'canary', variant: 'staff' },
        ],
      },
    }

    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toContain('/v1/snapshot')
      expect(String(url)).toContain('environment=prod')
      expect((init?.headers as Record<string, string>)?.authorization).toBe(`Bearer ${secretToken}`)
      const sha256 = computeJcsSha256(remoteFlags)
      return jsonResponse({ flags: remoteFlags, sha256 })
    })

    const svc = new FeatureFlagsService(ctx, {}, {
      env: {
        GFEATURE_ENDPOINT: 'https://gfeature.guance.com',
        GFEATURE_CLIENT_TOKEN: secretToken,
        GFEATURE_ENVIRONMENT: 'prod',
        GFEATURE_PROJECT: 'xworkmate',
        GFEATURE_MODE: 'local_snapshot',
        GFEATURE_WORKSPACE_ID: DEFAULT_GFEATURE_WORKSPACE_ID,
      },
      fetchFn,
      sdkLoader: async () => null,
    })

    await svc.initialize()
    const initialSha = computeJcsSha256(remoteFlags)
    expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(true)
    expect(await svc.evaluateString('xworkmate-web-canary-cohort', 'stable')).toBe('canary')

    // Update remote snapshot and sync -> returns revision + delta summary
    remoteFlags = {
      ...remoteFlags,
      'xworkmate-web-canary-cohort': 'ga',
      'panel-ai-workspace-beta-badge': true,
    }
    const syncRes = await svc.sync()
    expect(syncRes.ok).toBe(true)
    expect(syncRes.previousRevision).toBe(initialSha)
    expect(syncRes.revision).toBe(computeJcsSha256(remoteFlags))
    expect(syncRes.revisionChanged).toBe(true)
    expect(syncRes.delta).toEqual({
      added: ['panel-ai-workspace-beta-badge'],
      removed: [],
      changed: ['xworkmate-web-canary-cohort'],
      unchanged: 1,
      total: 3,
    })
    expect(JSON.stringify(syncRes)).not.toContain(secretToken)

    const diag = svc.diagnostics()
    expect(diag.mode).toBe('local_snapshot')
    expect(diag.providerStatus).toBe('ready')
    expect(diag.snapshotSha256).toBe(syncRes.revision)
    expect(diag.workspaceId).toBe(DEFAULT_GFEATURE_WORKSPACE_ID)
    expect(diag.otelContract).toEqual(OTEL_DELTA_ENV_CONTRACT)
    expect(JSON.stringify(diag)).not.toContain(secretToken)
    expect(JSON.stringify(svc)).not.toContain(secretToken)

    await ctx.fiber.dispose()
  })

  it('degrades gracefully on remote_ofrep 401/403/503 without throwing and falls back cleanly', async () => {
    const ctx = new Context()
    attachFakeSvcPlusAccount(ctx, {
      authenticated: true,
      tenantId: 'tenant-1',
      userId: 'usr-1',
      role: 'tenant',
      roles: ['tenant'],
      isAdminOrOperator: false,
      edition: 'cloud-web',
    })

    let statusToReturn = 200
    const capturedBodies: unknown[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.body) capturedBodies.push(JSON.parse(String(init.body)))
      if (statusToReturn === 200) {
        return jsonResponse({ value: true, variant: 'on', reason: 'TARGETING_MATCH' }, 200)
      }
      return jsonResponse({ error: 'service unavailable' }, statusToReturn)
    })

    const svc = new FeatureFlagsService(ctx, {
      fallbackFlags: { 'panel-ai-workspace-cloud-web': false },
    }, {
      env: {
        GFEATURE_ENDPOINT: 'https://gfeature.guance.com',
        GFEATURE_CLIENT_TOKEN: 'gf_tok_ofrep_secret',
        GFEATURE_ENVIRONMENT: 'prod',
        GFEATURE_MODE: 'remote_ofrep',
      },
      fetchFn,
      sdkLoader: async () => null,
    })

    expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(true)
    expect(capturedBodies[0]).toEqual({
      context: {
        'app.version': '1.2.7',
        targetingKey: 'usr-1',
        tenantId: 'tenant-1',
        role: 'tenant',
        edition: 'cloud-web',
      },
    })

    for (const code of [401, 403, 503]) {
      statusToReturn = code
      const res = await svc.evaluateBooleanDetails('panel-ai-workspace-cloud-web', false)
      expect(res.value).toBe(false)
      expect(res.provider).toBe('in-memory-fallback')
      expect(res.errorCode).toBe(`HTTP_${code}`)
      expect(svc.diagnostics().providerStatus).toBe('degraded')
    }

    await ctx.fiber.dispose()
  })

  it('dynamically wraps @cloudcare/gfeature-node via @openfeature/server-sdk when installed', async () => {
    const setProviderAndWait = vi.fn(async () => {})
    const getBooleanDetails = vi.fn(async () => ({ value: true, variant: 'sdk-on', reason: 'TARGETING_MATCH' }))
    const getStringDetails = vi.fn(async () => ({ value: 'canary', variant: 'sdk-canary', reason: 'TARGETING_MATCH' }))
    const refreshMock = vi.fn(async () => {})

    const provider = await tryCreateOpenFeatureGFeatureProvider(async () => ({
      openFeature: {
        setProviderAndWait,
        getClient: () => ({ getBooleanDetails, getStringDetails }),
      },
      gfeature: {
        loadConfigFromEnv: () => ({ mode: 'local_snapshot' }),
        GFeatureProvider: class {
          async refresh() { await refreshMock() }
        },
      },
    }))

    expect(provider).not.toBeNull()
    expect(provider!.name).toBe('openfeature:@cloudcare/gfeature-node')
    expect(setProviderAndWait).toHaveBeenCalledTimes(1)
    const b = await provider!.evaluateBoolean('panel-ai-workspace-cloud-web', false, { targetingKey: 'usr-1' })
    expect(b.value).toBe(true)
    expect(b.variant).toBe('sdk-on')
    const s = await provider!.evaluateString('xworkmate-web-canary-cohort', 'stable', { targetingKey: 'usr-1' })
    expect(s.value).toBe('canary')
    await provider!.refresh?.()
    expect(refreshMock).toHaveBeenCalledTimes(1)
  })
})

describe('applyFeatureFlagsRoutes (read + declarative admin control API)', () => {
  it('enforces 401/403 RBAC, executes set/list/rollback/sync, rejects PII in reason, and never echoes tokens', async () => {
    const ctx = new Context()
    const secretToken = 'gf_tok_route_secret_never_leaked'
    const adminBearer = 'adm_local_cli_bearer_987654'
    const remoteFlags = {
      'panel-ai-workspace-cloud-web': false,
      'xworkmate-web-canary-cohort': 'stable',
    }
    const fetchFn = vi.fn<typeof fetch>(async () => jsonResponse({
      flags: remoteFlags,
      sha256: computeJcsSha256(remoteFlags),
    }))

    const svc = new FeatureFlagsService(ctx, {
      fallbackFlags: {
        'panel-ai-workspace-cloud-web': false,
        'xworkmate-web-canary-cohort': 'stable',
      },
    }, {
      env: {
        GFEATURE_ENDPOINT: 'https://gfeature.guance.com',
        GFEATURE_CLIENT_TOKEN: secretToken,
        GFEATURE_ENVIRONMENT: 'prod',
      },
      fetchFn,
      sdkLoader: async () => null,
    })

    const handlers = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void> | void>()
    const fakeWebCtx = {
      webServer: {
        register: (route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }) => {
          handlers.set(route.path, route.handler)
          return () => handlers.delete(route.path)
        },
      },
    } as unknown as Context

    let currentTenant: Record<string, unknown> | null = null
    const dispose = applyFeatureFlagsRoutes(fakeWebCtx, {
      service: svc,
      adminBearerToken: adminBearer,
      resolveRequestTenant: () => currentTenant as never,
    })

    const callRoute = async (
      path: string,
      method = 'GET',
      options: { query?: string; body?: unknown; headers?: Record<string, string> } = {},
    ) => {
      const handler = handlers.get(path)
      if (!handler) throw new Error(`missing route ${path}`)
      let status = 0
      let headers: Record<string, string> = {}
      let bodyText = ''
      const res = {
        writeHead: (code: number, h: Record<string, string>) => { status = code; headers = h },
        end: (chunk?: string) => { if (chunk) bodyText += chunk },
      } as unknown as ServerResponse
      const stream = Readable.from(options.body !== undefined ? [JSON.stringify(options.body)] : [])
      const req = Object.assign(stream, {
        method,
        url: `${path}${options.query ?? ''}`,
        headers: options.headers ?? {},
      }) as unknown as IncomingMessage
      await handler(req, res)
      return { status, headers, body: bodyText, json: bodyText ? JSON.parse(bodyText) : null }
    }

    // 1. Unauthenticated -> 401 on all routes
    expect((await callRoute('/api/xworkmate/flags', 'GET', { query: '?keys=panel-ai-workspace-cloud-web' })).status).toBe(401)
    expect((await callRoute('/api/xworkmate/flags/diagnostics')).status).toBe(401)
    expect((await callRoute('/api/xworkmate/flags/list')).status).toBe(401)
    expect((await callRoute('/api/xworkmate/flags/set', 'POST', { body: { key: 'panel-ai-workspace-cloud-web', value: true } })).status).toBe(401)
    expect((await callRoute('/api/xworkmate/flags/rollback', 'POST', { body: {} })).status).toBe(401)
    expect((await callRoute('/api/xworkmate/flags/sync', 'POST', { body: {} })).status).toBe(401)

    // 2. Tenant -> 200 on read-only /api/xworkmate/flags; 403 on ALL admin/mutating endpoints
    currentTenant = {
      authenticated: true,
      tenantId: 'tenant-t',
      userId: 'usr-t',
      role: 'tenant',
      roles: ['tenant'],
      isAdminOrOperator: false,
      edition: 'cloud-web',
    }
    const flagsRes = await callRoute('/api/xworkmate/flags', 'GET', {
      query: '?keys=panel-ai-workspace-cloud-web,unknown-flag',
    })
    expect(flagsRes.status).toBe(200)
    expect(flagsRes.headers['cache-control']).toBe('private, no-store')
    expect(flagsRes.json.flags).toEqual({
      'panel-ai-workspace-cloud-web': false,
      'unknown-flag': false,
    })
    expect(flagsRes.body).not.toContain(secretToken)

    expect((await callRoute('/api/xworkmate/flags/diagnostics')).status).toBe(403)
    expect((await callRoute('/api/xworkmate/flags/list')).status).toBe(403)
    expect((await callRoute('/api/xworkmate/flags/set', 'POST', {
      body: { key: 'panel-ai-workspace-cloud-web', value: true, reason: 'tenant attempt' },
    })).status).toBe(403)
    expect((await callRoute('/api/xworkmate/flags/rollback', 'POST', {
      body: { key: 'panel-ai-workspace-cloud-web' },
    })).status).toBe(403)
    expect((await callRoute('/api/xworkmate/flags/sync', 'POST', { body: {} })).status).toBe(403)
    // Verify tenant mutation was blocked
    expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(false)

    // 3. Admin -> 200 on sync, list, set, rollback, diagnostics (zero token echo)
    currentTenant = {
      authenticated: true,
      tenantId: 'tenant-admin',
      userId: 'usr-admin',
      role: 'admin',
      roles: ['admin'],
      isAdminOrOperator: true,
      edition: 'cloud-web',
    }

    const syncRes = await callRoute('/api/xworkmate/flags/sync', 'POST', { body: {} })
    expect(syncRes.status).toBe(200)
    expect(syncRes.json.ok).toBe(true)
    expect(syncRes.json.sync.delta.total).toBe(2)
    expect(syncRes.body).not.toContain(secretToken)

    const listBefore = await callRoute('/api/xworkmate/flags/list')
    expect(listBefore.status).toBe(200)
    expect(listBefore.json.flags.find((f: { key: string }) => f.key === 'panel-ai-workspace-cloud-web')).toMatchObject({
      key: 'panel-ai-workspace-cloud-web',
      value: false,
      source: 'remote',
      hasOverride: false,
    })

    // Reject PII in reason -> 400
    const badReasonRes = await callRoute('/api/xworkmate/flags/set', 'POST', {
      body: { key: 'panel-ai-workspace-cloud-web', value: true, reason: 'requested by bob@example.com' },
    })
    expect(badReasonRes.status).toBe(400)
    expect(badReasonRes.json.error).toBe('SECRET_OR_PII_IN_REASON')
    expect(badReasonRes.body).not.toContain('bob@example.com')

    // Set override -> 200 and immediately active
    const setRes = await callRoute('/api/xworkmate/flags/set', 'POST', {
      body: { key: 'panel-ai-workspace-cloud-web', value: true, reason: 'canary release #147' },
    })
    expect(setRes.status).toBe(200)
    expect(setRes.json.flag).toMatchObject({
      key: 'panel-ai-workspace-cloud-web',
      value: true,
      source: 'override',
      hasOverride: true,
      reason: 'canary release #147',
    })
    expect(setRes.body).not.toContain(secretToken)
    expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(true)

    const listAfterSet = await callRoute('/api/xworkmate/flags/list')
    expect(listAfterSet.json.flags.find((f: { key: string }) => f.key === 'panel-ai-workspace-cloud-web').source).toBe('override')

    // Rollback -> 200 and snaps back to remote value
    const rollbackRes = await callRoute('/api/xworkmate/flags/rollback', 'POST', {
      body: { key: 'panel-ai-workspace-cloud-web' },
    })
    expect(rollbackRes.status).toBe(200)
    expect(rollbackRes.json.rolledBackKeys).toEqual(['panel-ai-workspace-cloud-web'])
    expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(false)

    // 4. Local bearer token auth (used by gfeature-cli) when no session tenant is present
    currentTenant = null
    const bearerDiag = await callRoute('/api/xworkmate/flags/diagnostics', 'GET', {
      headers: { authorization: `Bearer ${adminBearer}` },
    })
    expect(bearerDiag.status).toBe(200)
    expect(bearerDiag.json.diagnostics.environment).toBe('prod')
    expect(bearerDiag.body).not.toContain(secretToken)
    expect(bearerDiag.body).not.toContain(adminBearer)

    dispose()
    await ctx.fiber.dispose()
  })
})

describe('DSH Tool descriptors (src/tools.ts)', () => {
  it('exports all 5 tool descriptors, enforces 401/403 for unauth/tenant, and runs admin toggles & rollbacks', async () => {
    const ctx = new Context()
    const svc = new FeatureFlagsService(ctx, {
      fallbackFlags: {
        'panel-ai-workspace-cloud-web': false,
        'xworkmate-web-canary-cohort': 'stable',
      },
    }, { env: {} })

    const toolsList = createFeatureFlagTools(svc)
    expect(toolsList.map((t) => t.name)).toEqual([
      'feature_flags_list',
      'feature_flags_set',
      'feature_flags_rollback',
      'feature_flags_sync',
      'feature_flags_diagnostics',
    ])
    expect(Object.keys(FEATURE_FLAG_TOOL_SCHEMAS)).toHaveLength(5)

    const tools = createFeatureFlagToolMap(svc)
    const tenantSession = {
      authenticated: true,
      tenantId: 'tenant-1',
      userId: 'usr-1',
      role: 'tenant',
      roles: ['tenant'],
      isAdminOrOperator: false,
      edition: 'cloud-web' as const,
      bridgeServerUrl: null,
      llmGatewayUrl: null,
      backupPrefix: null,
      memoryNamespace: null,
      mcpAllowlistVersion: null,
    }
    const operatorSession = {
      ...tenantSession,
      role: 'operator',
      roles: ['operator'],
      isAdminOrOperator: true,
    }

    // Unauthenticated -> 401
    expect((await tools.feature_flags_set.execute({ key: 'panel-ai-workspace-cloud-web', value: true }, { tenant: null })).status).toBe(401)

    // Tenant -> 403 on ALL mutating & admin tools
    for (const tool of toolsList) {
      const res = await tool.execute(
        tool.name === 'feature_flags_set'
          ? { key: 'panel-ai-workspace-cloud-web', value: true }
          : {},
        { tenant: tenantSession },
      )
      expect(res.ok).toBe(false)
      expect(res.status).toBe(403)
      expect(res.error).toBe('admin_or_operator_role_required')
    }
    expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', false)).toBe(false)

    // Operator -> succeeds end-to-end
    const setRes = await tools.feature_flags_set.execute(
      { key: 'xworkmate-web-canary-cohort', value: 'canary', reason: 'operator rollout' },
      { tenant: operatorSession },
    )
    expect(setRes.ok).toBe(true)
    expect(await svc.evaluateString('xworkmate-web-canary-cohort', 'stable')).toBe('canary')

    const listRes = await tools.feature_flags_list.execute({}, { tenant: operatorSession })
    expect(listRes.ok).toBe(true)

    const rbRes = await tools.feature_flags_rollback.execute(
      { key: 'xworkmate-web-canary-cohort' },
      { tenant: operatorSession },
    )
    expect(rbRes.ok).toBe(true)
    expect(await svc.evaluateString('xworkmate-web-canary-cohort', 'stable')).toBe('stable')

    const syncRes = await tools.feature_flags_sync.execute({}, { tenant: operatorSession })
    expect(syncRes.ok).toBe(true)

    const diagRes = await tools.feature_flags_diagnostics.execute({}, { tenant: operatorSession })
    expect(diagRes.ok).toBe(true)

    await ctx.fiber.dispose()
  })
})

describe('gfeature-cli helper (src/cli.ts)', () => {
  it('operates in local overrides file mode for set/get/list/rollback/diagnostics', async () => {
    const { dir, filePath } = makeTempOverridesPath()
    try {
      const run = async (argv: string[]) => {
        const out: string[] = []
        const err: string[] = []
        const code = await runGFeatureCli(argv, {
          env: { GFEATURE_LOCAL_OVERRIDES_PATH: filePath },
          stdout: (line) => out.push(line),
          stderr: (line) => err.push(line),
        })
        return { code, stdout: out.join('\n'), stderr: err.join('\n') }
      }

      const setRes = await run(['set', 'panel-ai-workspace-cloud-web', 'true', '--reason', 'cli canary'])
      expect(setRes.code).toBe(0)
      expect(JSON.parse(setRes.stdout).flag.value).toBe(true)

      const getRes = await run(['get', 'panel-ai-workspace-cloud-web'])
      expect(getRes.code).toBe(0)
      expect(JSON.parse(getRes.stdout).value).toBe(true)

      const listRes = await run(['list'])
      expect(listRes.code).toBe(0)
      expect(JSON.parse(listRes.stdout).count).toBe(1)

      const diagRes = await run(['diagnostics'])
      expect(diagRes.code).toBe(0)
      expect(JSON.parse(diagRes.stdout).diagnostics.localOverridesCount).toBe(1)

      const rbRes = await run(['rollback', 'panel-ai-workspace-cloud-web'])
      expect(rbRes.code).toBe(0)
      expect(JSON.parse(rbRes.stdout).rolledBackKeys).toEqual(['panel-ai-workspace-cloud-web'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('calls local DSH HTTP API with env-injected bearer token and never prints the token', async () => {
    const bearer = 'secret_cli_bearer_token_do_not_print'
    const calls: Array<{ url: string; method: string; auth: string | undefined; body?: unknown }> = []
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({
        url: String(url),
        method: init?.method ?? 'GET',
        auth: headers.authorization,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      if (String(url).endsWith('/api/xworkmate/flags/list')) {
        return jsonResponse({
          ok: true,
          flags: [{ key: 'xworkmate-web-canary-cohort', value: 'canary', source: 'override', lastUpdated: '2026-12-28T00:00:00Z' }],
        })
      }
      return jsonResponse({ ok: true })
    })

    const out: string[] = []
    const err: string[] = []
    const run = (argv: string[]) => runGFeatureCli(argv, {
      env: { XWORKMATE_FLAGS_ADMIN_TOKEN: bearer },
      fetchFn,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    })

    expect(await run(['set', 'xworkmate-web-canary-cohort', 'canary', '--reason', 'rollout'])).toBe(0)
    expect(await run(['get', 'xworkmate-web-canary-cohort'])).toBe(0)
    expect(await run(['sync'])).toBe(0)
    expect(await run(['rollback', 'xworkmate-web-canary-cohort'])).toBe(0)
    expect(await run(['diagnostics'])).toBe(0)

    expect(calls.every((c) => c.url.startsWith('http://127.0.0.1:3000/api/xworkmate/flags/'))).toBe(true)
    expect(calls.every((c) => c.auth === `Bearer ${bearer}`)).toBe(true)
    expect(out.join('\n')).not.toContain(bearer)
    expect(err.join('\n')).not.toContain(bearer)
  })
})

describe('Multi-backend OpenFeature selector & Global Hooks (flagd / ofrep / cloudflare-flagship / guance-gfeature / fallback)', () => {
  it('auto-detects FEATURE_FLAG_BACKEND in priority order and respects explicit override', () => {
    expect(loadGFeatureEnvConfig({}).backend).toBe('fallback')
    expect(loadGFeatureEnvConfig({ FLAGSHIP_ENDPOINT: 'https://flagship.example.com' }).backend).toBe('cloudflare-flagship')
    expect(loadGFeatureEnvConfig({
      FLAGD_HOST: '127.0.0.1',
      FLAGSHIP_ENDPOINT: 'https://flagship.example.com',
    })).toMatchObject({
      backend: 'flagd',
      flagdPort: DEFAULT_FLAGD_PORT,
      flagdEndpoint: 'http://127.0.0.1:8013',
      configured: true,
    })
    expect(loadGFeatureEnvConfig({
      OFREP_ENDPOINT: 'https://ofrep.example.com',
      FLAGD_HOST: '127.0.0.1',
    }).backend).toBe('ofrep')
    expect(loadGFeatureEnvConfig({
      GFEATURE_ENDPOINT: 'https://gfeature.guance.com',
      OFREP_ENDPOINT: 'https://ofrep.example.com',
    }).backend).toBe('guance-gfeature')
    expect(loadGFeatureEnvConfig({
      FEATURE_FLAG_BACKEND: 'cloudflare-flagship',
      GFEATURE_ENDPOINT: 'https://gfeature.guance.com',
      FLAGSHIP_ENDPOINT: 'https://flagship.example.com',
    }).backend).toBe('cloudflare-flagship')
  })

  it('evaluates flagd, ofrep, cloudflare-flagship, guance-gfeature, and fallback backends with zero secret leakage', async () => {
    // 1. flagd (FLAGD_HOST + default port 8013)
    {
      const ctx = new Context()
      const capturedUrls: string[] = []
      const fetchFn = vi.fn<typeof fetch>(async (url) => {
        capturedUrls.push(String(url))
        return jsonResponse({ value: true, variant: 'flagd-on', reason: 'TARGETING_MATCH' })
      })
      const svc = new FeatureFlagsService(ctx, {}, {
        env: { FLAGD_HOST: 'flagd.internal' },
        fetchFn,
      })
      const res = await svc.evaluateBooleanDetails('panel-ai-workspace-cloud-web', false)
      expect(res.value).toBe(true)
      expect(res.provider).toBe('flagd-http')
      expect(res.variant).toBe('flagd-on')
      expect(capturedUrls[0]).toBe('http://flagd.internal:8013/ofrep/v1/evaluate/flags/panel-ai-workspace-cloud-web')
      expect(svc.diagnostics()).toMatchObject({
        backend: 'flagd',
        providerName: 'flagd-http',
        hooksCount: 1,
      })
      await ctx.fiber.dispose()
    }

    // 2. generic ofrep (OFREP_ENDPOINT + optional OFREP_AUTH_TOKEN)
    {
      const ctx = new Context()
      const ofrepToken = 'ofrep_secret_token_do_not_leak'
      let capturedAuth = ''
      const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe('https://flags.internal/ofrep/v1/evaluate/flags/xworkmate-web-canary-cohort')
        capturedAuth = (init?.headers as Record<string, string>)?.authorization ?? ''
        return jsonResponse({ value: 'canary', variant: 'ofrep-canary', reason: 'TARGETING_MATCH' })
      })
      const svc = new FeatureFlagsService(ctx, {}, {
        env: {
          FEATURE_FLAG_BACKEND: 'ofrep',
          OFREP_ENDPOINT: 'https://flags.internal/',
          OFREP_AUTH_TOKEN: ofrepToken,
        },
        fetchFn,
      })
      const res = await svc.evaluateStringDetails('xworkmate-web-canary-cohort', 'stable')
      expect(res.value).toBe('canary')
      expect(res.provider).toBe('ofrep-http')
      expect(capturedAuth).toBe(`Bearer ${ofrepToken}`)
      const diag = svc.diagnostics()
      expect(diag.backend).toBe('ofrep')
      expect(JSON.stringify(diag)).not.toContain(ofrepToken)
      await ctx.fiber.dispose()
    }

    // 3. cloudflare-flagship (FLAGSHIP_ENDPOINT + optional FLAGSHIP_API_TOKEN)
    {
      const ctx = new Context()
      const flagshipToken = 'cf_flagship_secret_token_999'
      let capturedAuth = ''
      const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe('https://flagship.svc.plus/ofrep/v1/evaluate/flags/panel-ai-workspace-cloud-web')
        capturedAuth = (init?.headers as Record<string, string>)?.authorization ?? ''
        return jsonResponse({ value: true, variant: 'cf-canary', reason: 'TARGETING_MATCH' })
      })
      const svc = new FeatureFlagsService(ctx, {}, {
        env: {
          FEATURE_FLAG_BACKEND: 'cloudflare-flagship',
          FLAGSHIP_ENDPOINT: 'https://flagship.svc.plus',
          FLAGSHIP_API_TOKEN: flagshipToken,
        },
        fetchFn,
      })
      const res = await svc.evaluateBooleanDetails('panel-ai-workspace-cloud-web', false)
      expect(res.value).toBe(true)
      expect(res.provider).toBe('cloudflare-flagship')
      expect(capturedAuth).toBe(`Bearer ${flagshipToken}`)
      expect(svc.diagnostics().backend).toBe('cloudflare-flagship')
      expect(JSON.stringify(svc.diagnostics())).not.toContain(flagshipToken)
      await ctx.fiber.dispose()
    }

    // 4. fallback backend
    {
      const ctx = new Context()
      const svc = new FeatureFlagsService(ctx, {
        fallbackFlags: { 'panel-ai-workspace-cloud-web': false },
      }, { env: { FEATURE_FLAG_BACKEND: 'fallback' } })
      expect(await svc.evaluateBoolean('panel-ai-workspace-cloud-web', true)).toBe(false)
      expect(svc.diagnostics().backend).toBe('fallback')
      expect(svc.diagnostics().providerName).toBe('in-memory-fallback')
      await ctx.fiber.dispose()
    }
  })

  it('executes global OpenFeature hooks (before/after/error), emits OTel/RUM telemetry, strips PII/secrets, and exposes backend & hooksCount in diagnostics route', async () => {
    const ctx = new Context()
    const secretToken = 'ofrep_hook_secret_xyz'
    let failRemote = false
    const fetchFn = vi.fn<typeof fetch>(async () => {
      if (failRemote) {
        return jsonResponse({ error: 'upstream down' }, 503)
      }
      return jsonResponse({ value: true, variant: 'v-canary', reason: 'TARGETING_MATCH' }, 200)
    })

    const records: ObservabilityEvaluationRecord[] = []
    const obsHook = createObservabilityHook({
      name: 'custom-otel-rum-hook',
      forbiddenSecrets: [secretToken],
      onRecord: (rec) => records.push(rec),
    })

    const lifecycleOrder: string[] = []
    const orderHook: FeatureFlagHook = {
      name: 'order-probe',
      before: () => { lifecycleOrder.push('before') },
      after: () => { lifecycleOrder.push('after') },
      error: () => { lifecycleOrder.push('error') },
      finally: () => { lifecycleOrder.push('finally') },
    }

    const svc = new FeatureFlagsService(ctx, {
      fallbackFlags: { 'panel-ai-workspace-cloud-web': false },
    }, {
      env: {
        FEATURE_FLAG_BACKEND: 'ofrep',
        OFREP_ENDPOINT: 'https://ofrep.internal',
        OFREP_AUTH_TOKEN: secretToken,
      },
      fetchFn,
      hooks: [obsHook, orderHook],
    })

    // Default observability hook + 2 custom hooks = 3
    expect(svc.diagnostics().hooksCount).toBe(3)
    expect(svc.diagnostics().backend).toBe('ofrep')

    // 1. Successful evaluation -> before -> after -> finally; zero email/token PII in rumContext
    const okRes = await svc.evaluateBooleanDetails('panel-ai-workspace-cloud-web', false, {
      targetingKey: 'alice@svc.plus',
      tenantId: 'tenant-beta',
      role: 'admin',
      edition: 'cloud-web',
      email: 'alice@svc.plus',
      sessionToken: secretToken,
    } as Record<string, string>)
    expect(okRes.value).toBe(true)
    expect(lifecycleOrder).toEqual(['before', 'after', 'finally'])

    const okRecord = records[0]
    expect(okRecord).toMatchObject({
      backend: 'ofrep',
      flagKey: 'panel-ai-workspace-cloud-web',
      variant: 'v-canary',
      reason: 'TARGETING_MATCH',
      outcome: 'ok',
    })
    expect(okRecord.latencyMs).toBeGreaterThanOrEqual(0)
    expect(okRecord.rumContext['feature_flag.key']).toBe('panel-ai-workspace-cloud-web')
    expect(okRecord.rumContext['feature_flag.backend']).toBe('ofrep')
    expect(okRecord.rumContext['feature_flag.variant']).toBe('v-canary')
    const serializedOk = JSON.stringify(okRecord)
    expect(serializedOk).not.toContain('alice@svc.plus')
    expect(serializedOk).not.toContain(secretToken)

    // 2. Failing evaluation -> before -> error -> finally + graceful fallback
    lifecycleOrder.length = 0
    failRemote = true
    const errRes = await svc.evaluateBooleanDetails('panel-ai-workspace-cloud-web', false)
    expect(errRes.value).toBe(false)
    expect(errRes.provider).toBe('in-memory-fallback')
    expect(errRes.errorCode).toBe('HTTP_503')
    expect(lifecycleOrder).toEqual(['before', 'error', 'finally'])

    const errRecord = records[1]
    expect(errRecord).toMatchObject({
      backend: 'ofrep',
      flagKey: 'panel-ai-workspace-cloud-web',
      outcome: 'error',
      reason: 'ERROR',
      errorCode: 'HTTP_503',
    })

    const metrics = obsHook.getMetrics()
    expect(metrics.totalEvaluations).toBe(2)
    expect(metrics.okCount).toBe(1)
    expect(metrics.errorCount).toBe(1)
    expect(metrics.byBackend.ofrep).toBe(2)
    expect(metrics.byFlag['panel-ai-workspace-cloud-web']).toBe(2)

    // 3. Verify GET /api/xworkmate/flags/diagnostics exposes backend & hooksCount with zero secrets
    const handlers = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void> | void>()
    const fakeWebCtx = {
      webServer: {
        register: (route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }) => {
          handlers.set(route.path, route.handler)
          return () => handlers.delete(route.path)
        },
      },
    } as unknown as Context
    const dispose = applyFeatureFlagsRoutes(fakeWebCtx, {
      service: svc,
      resolveRequestTenant: () => ({
        authenticated: true,
        tenantId: 'tenant-admin',
        userId: 'usr-admin',
        role: 'admin',
        roles: ['admin'],
        isAdminOrOperator: true,
        edition: 'cloud-web',
        bridgeServerUrl: null,
        llmGatewayUrl: null,
        backupPrefix: null,
        memoryNamespace: null,
        mcpAllowlistVersion: null,
      }),
    })

    let status = 0
    let bodyText = ''
    const res = {
      writeHead: (code: number) => { status = code },
      end: (chunk?: string) => { if (chunk) bodyText += chunk },
    } as unknown as ServerResponse
    await handlers.get('/api/xworkmate/flags/diagnostics')!(
      { method: 'GET', url: '/api/xworkmate/flags/diagnostics', headers: {} } as IncomingMessage,
      res,
    )
    expect(status).toBe(200)
    const diagPayload = JSON.parse(bodyText)
    expect(diagPayload.diagnostics.backend).toBe('ofrep')
    expect(diagPayload.diagnostics.hooksCount).toBe(3)
    expect(bodyText).not.toContain(secretToken)

    dispose()
    await ctx.fiber.dispose()
  })
})
