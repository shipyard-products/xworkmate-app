import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  EnvSyncError,
  EnvSyncService,
  EnvSyncVaultClient,
  applyEnvSyncRoutes,
  assertValidVaultCategory,
  assertValidVaultEnv,
  buildScopedVaultPath,
  parseAndValidateVaultRef,
  type EnvReconcilePlan,
  type ReconcileSpawnFn,
  type SvcPlusAccountLike,
} from '../src/index.js'

type RouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void

function makeReq(options: {
  readonly method: string
  readonly url: string
  readonly body?: unknown
  readonly host?: string
}): IncomingMessage {
  const payload = options.body === undefined ? '' : JSON.stringify(options.body)
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage
  req.method = options.method
  req.url = options.url
  req.headers = { host: options.host ?? '127.0.0.1:13000' }
  return req
}

function makeRes() {
  let raw = ''
  const headers = new Map<string, string>()
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value)
    },
    end(chunk?: string) {
      if (chunk) raw += chunk
    },
  } as unknown as ServerResponse
  return {
    res,
    getStatus: () => res.statusCode,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    getRaw: () => raw,
    getJson: () => JSON.parse(raw) as Record<string, unknown>,
  }
}

function createHarness(options: {
  readonly enabled?: boolean
  readonly reconcileEnabled?: boolean
  readonly vaultUserKvEnabled?: boolean
  readonly vaultEnv?: string
  readonly verifyDesktop?: boolean
  readonly spawnReconcileFn?: ReconcileSpawnFn
  readonly invokeCloudSync?: SvcPlusAccountLike['invokeCloudSync']
} = {}) {
  const ctx = new Context()
  const routes = new Map<string, RouteHandler>()
  const webServer = {
    verifyDesktop: vi.fn(async () => options.verifyDesktop ?? true),
    register: (route: { kind: 'exact'; path: string; handler: RouteHandler }) => {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  }
  const origGet = ctx.get.bind(ctx)
  ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) =>
    key === 'webServer' ? webServer : origGet(key as never)

  const vaultSecretValue = 'sk-vault-supersecret-value-xyz999'
  const invokeSpy = vi.fn<SvcPlusAccountLike['invokeCloudSync']>(
    options.invokeCloudSync ??
      (async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.vault.token.exchange') {
          return {
            ok: true,
            env: 'prod',
            allowedPrefix: 'kv/prod/users/tenant-alpha/user-alpha/*',
            ttlSeconds: Math.min(Number(params?.ttlSeconds ?? 900), 900),
            expiresAt: '2026-12-29T08:40:00.000Z',
            token: 'hvs.short_lived_mock_token',
          } as T
        }
        if (method === 'xworkmate.vault.secret.list') {
          return {
            ok: true,
            env: 'prod',
            category: params?.category,
            keys: ['OPENAI_API_KEY', 'GITHUB_TOKEN'],
          } as T
        }
        if (method === 'xworkmate.vault.secret.put') {
          return {
            ok: true,
            vaultPath: `vault://kv/prod/users/tenant-alpha/user-alpha/${String(params?.category)}#${String(params?.key)}`,
            key: String(params?.key),
            version: 2,
            configured: true,
          } as T
        }
        if (method === 'xworkmate.vault.secret.get') {
          return {
            ok: true,
            vaultPath: `vault://kv/prod/users/tenant-alpha/user-alpha/${String(params?.category)}#${String(params?.key)}`,
            key: String(params?.key),
            value: vaultSecretValue,
            version: 2,
          } as T
        }
        if (method === 'xworkmate.vault.secret.delete') {
          return {
            ok: true,
            vaultPath: `vault://kv/prod/users/tenant-alpha/user-alpha/${String(params?.category)}#${String(params?.key)}`,
            key: String(params?.key),
            deleted: true,
          } as T
        }
        if (method === 'xworkmate.env.reconcile.plan') {
          const plan: EnvReconcilePlan = {
            schemaVersion: 1,
            dryRun: true,
            source: 'desired',
            targetEdition: 'cloud-web',
            platform: 'linux',
            hasTargetSnapshot: true,
            desiredRevision: 1,
            inSync: false,
            sudoRequired: false,
            miseRoot: '/mnt/xworkmate/tenants/tenant-alpha/user-alpha/env/mise',
            recommendedCommand: 'ansible-pull local-linux.yml --check --diff',
            recommendedArgs: ['ansible-pull', 'local-linux.yml', '--check', '--diff'],
            missingTools: [{ id: 'jq', versionPolicy: 'latest-stable' }],
            versionMismatches: [],
            missingSkills: [],
            missingPlugins: [],
            missingSecretRefs: [
              {
                key: 'OPENAI_API_KEY',
                vaultPath: 'vault://kv/prod/users/tenant-alpha/user-alpha/cli#OPENAI_API_KEY',
              },
            ],
          }
          return { ok: true, tenantId: 'tenant-alpha', accountId: 'user-alpha', plan } as T
        }
        if (method === 'xworkmate.env.snapshot.push') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            accountId: 'user-alpha',
            snapshotId: 'snap-p3-1',
            schemaVersion: 1,
            deviceId: 'dev-1',
            edition: 'cloud-web',
            reportedAt: '2026-12-29T08:25:00.000Z',
            sizeBytes: 256,
            checksumSha256: 'd'.repeat(64),
            createdAt: '2026-12-29T08:25:00.000Z',
          } as T
        }
        if (method === 'xworkmate.env.diff.get') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            accountId: 'user-alpha',
            diff: {
              schemaVersion: 1,
              hasDesktop: true,
              hasCloudWeb: true,
              inSync: true,
              os: { platformDiff: false, archDiff: false, osVersionDiff: false },
              tools: { onlyDesktop: [], onlyCloudWeb: [], changed: [], matching: [] },
              skills: { onlyDesktop: [], onlyCloudWeb: [], changed: [], matching: [] },
              workspaces: { onlyDesktop: [], onlyCloudWeb: [], changed: [], matching: [] },
              secretRefs: { onlyDesktop: [], onlyCloudWeb: [], changed: [], matching: [] },
            },
          } as T
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }),
  )

  const account: SvcPlusAccountLike = {
    getCloudSyncStatus: () => ({
      enabled: true,
      edition: 'cloud-web',
      tenantId: 'tenant-alpha',
      bridgeEndpointHost: 'xworkmate-cloud.svc.plus',
      lastSyncAtMs: null,
      lastError: null,
    }),
    getTenantSessionContext: () => ({
      authenticated: true,
      tenantId: 'tenant-alpha',
      userId: 'user-alpha',
      role: 'tenant',
      edition: 'cloud-web',
      bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
      memoryNamespace: null,
    }),
    invokeCloudSync: invokeSpy,
    getKnownSecretsForRedaction: () => [],
  }

  const spawnReconcileFn = vi.fn<ReconcileSpawnFn>(
    options.spawnReconcileFn ??
      (async () => ({ exitCode: 0, stdout: 'ok=1', stderr: '' })),
  )

  const service = new EnvSyncService(
    ctx,
    {
      enabled: options.enabled ?? true,
      reconcileEnabled: options.reconcileEnabled ?? false,
      vaultUserKvEnabled: options.vaultUserKvEnabled ?? false,
      vaultEnv: options.vaultEnv ?? 'prod',
    },
    {
      accountService: account,
      env: { XWORKMATE_RUNTIME_EDITION: 'cloud-web' },
      execFn: async () => {
        throw new Error('not found')
      },
      spawnReconcileFn,
      now: () => new Date('2026-12-29T08:25:00.000Z'),
    },
  )

  const dispose = applyEnvSyncRoutes(ctx, { service })
  return { ctx, routes, service, account, invokeSpy, spawnReconcileFn, vaultSecretValue, dispose }
}

describe('Phase 3 Vault KV broker, gates, and zero-disk injection', () => {
  it('validates strict vault:// scope and rejects cross-env, cross-account, kv/shared, traversal, and invalid categories', () => {
    const scope = { env: 'prod', tenantId: 'tenant-a', accountId: 'user-a' }

    expect(
      parseAndValidateVaultRef('vault://kv/prod/users/tenant-a/user-a/cli#OPENAI_API_KEY', scope),
    ).toEqual({
      env: 'prod',
      tenantId: 'tenant-a',
      accountId: 'user-a',
      category: 'cli',
      key: 'OPENAI_API_KEY',
      vaultPath: 'vault://kv/prod/users/tenant-a/user-a/cli#OPENAI_API_KEY',
    })

    // Cross-env
    expect(() =>
      parseAndValidateVaultRef('vault://kv/uat/users/tenant-a/user-a/cli#OPENAI_API_KEY', scope),
    ).toThrow(/Cross-environment/)

    // Cross-account / cross-tenant
    expect(() =>
      parseAndValidateVaultRef('vault://kv/prod/users/tenant-a/other-user/cli#OPENAI_API_KEY', scope),
    ).toThrow(/Cross-tenant or cross-account/)
    expect(() =>
      parseAndValidateVaultRef('vault://kv/prod/users/other-tenant/user-a/cli#OPENAI_API_KEY', scope),
    ).toThrow(/Cross-tenant or cross-account/)

    // kv/shared forbidden
    expect(() =>
      parseAndValidateVaultRef('vault://kv/shared/cli#OPENAI_API_KEY', scope),
    ).toThrow(/kv\/shared/)

    // Traversal forbidden
    expect(() =>
      parseAndValidateVaultRef('vault://kv/prod/users/tenant-a/../other/cli#OPENAI_API_KEY', scope),
    ).toThrow(/traversal/)

    // Invalid category / env
    expect(() => assertValidVaultCategory('system')).toThrow(EnvSyncError)
    expect(() => assertValidVaultEnv('staging')).toThrow(EnvSyncError)
    expect(
      buildScopedVaultPath({
        env: 'prod',
        tenantId: 'tenant-a',
        accountId: 'user-a',
        category: 'mcp',
        key: 'MCP_TOKEN',
      }),
    ).toBe('vault://kv/prod/users/tenant-a/user-a/mcp#MCP_TOKEN')
  })

  it('fails closed with 403 on all /api/env-sync/vault/* routes when unauthenticated or feature flag is off', async () => {
    const unauth = createHarness({ vaultUserKvEnabled: true, verifyDesktop: false })
    for (const c of [
      { method: 'GET', url: '/api/env-sync/vault/keys?category=cli' },
      { method: 'POST', url: '/api/env-sync/vault/secret', body: { category: 'cli', key: 'OPENAI_API_KEY', value: 'sk-123' } },
      { method: 'DELETE', url: '/api/env-sync/vault/secret', body: { category: 'cli', key: 'OPENAI_API_KEY' } },
    ]) {
      const res = makeRes()
      await unauth.routes.get(c.url.split('?')[0]!)!(makeReq({ ...c, host: 'evil.example.com' }), res.res)
      expect(res.getStatus(), `${c.method} ${c.url}`).toBe(403)
    }
    unauth.dispose()
    await unauth.ctx.fiber.dispose()

    const flagOff = createHarness({ vaultUserKvEnabled: false, verifyDesktop: true })
    for (const c of [
      { method: 'GET', url: '/api/env-sync/vault/keys?category=cli' },
      { method: 'POST', url: '/api/env-sync/vault/secret', body: { category: 'cli', key: 'OPENAI_API_KEY', value: 'sk-123' } },
      { method: 'DELETE', url: '/api/env-sync/vault/secret', body: { category: 'cli', key: 'OPENAI_API_KEY' } },
    ]) {
      const res = makeRes()
      await flagOff.routes.get(c.url.split('?')[0]!)!(makeReq(c), res.res)
      expect(res.getStatus(), `${c.method} ${c.url}`).toBe(403)
      expect(res.getJson().errorCode).toBe('vault_user_kv_disabled')
    }
    expect(flagOff.invokeSpy).not.toHaveBeenCalled()
    flagOff.dispose()
    await flagOff.ctx.fiber.dispose()
  })

  it('lists keys metadata only, writes secret without echoing value, deletes key, and redacts thrown secrets', async () => {
    const rawSecret = 'sk-never-echo-this-secret-123456'
    const { routes, invokeSpy, dispose, ctx } = createHarness({
      vaultUserKvEnabled: true,
      verifyDesktop: true,
    })

    const listRes = makeRes()
    await routes.get('/api/env-sync/vault/keys')!(
      makeReq({ method: 'GET', url: '/api/env-sync/vault/keys?category=cli' }),
      listRes.res,
    )
    expect(listRes.getStatus()).toBe(200)
    expect(listRes.getHeader('cache-control')).toBe('private, no-store')
    expect(listRes.getJson().keys).toEqual(['OPENAI_API_KEY', 'GITHUB_TOKEN'])
    expect(listRes.getRaw()).not.toContain('sk-vault-supersecret')

    const putRes = makeRes()
    await routes.get('/api/env-sync/vault/secret')!(
      makeReq({
        method: 'POST',
        url: '/api/env-sync/vault/secret',
        body: { category: 'cli', key: 'OPENAI_API_KEY', value: rawSecret },
      }),
      putRes.res,
    )
    expect(putRes.getStatus()).toBe(200)
    expect(putRes.getJson()).toMatchObject({
      ok: true,
      key: 'OPENAI_API_KEY',
      configured: true,
      vaultPath: 'vault://kv/prod/users/tenant-alpha/user-alpha/cli#OPENAI_API_KEY',
    })
    expect(putRes.getRaw()).not.toContain(rawSecret)

    // Redact rawSecret if bridge RPC throws an error containing it
    invokeSpy.mockRejectedValueOnce(new Error(`vault write error near ${rawSecret}`))
    const errRes = makeRes()
    await routes.get('/api/env-sync/vault/secret')!(
      makeReq({
        method: 'POST',
        url: '/api/env-sync/vault/secret',
        body: { category: 'cli', key: 'OPENAI_API_KEY', value: rawSecret },
      }),
      errRes.res,
    )
    expect(errRes.getStatus()).toBe(502)
    expect(errRes.getRaw()).not.toContain(rawSecret)
    expect(errRes.getRaw()).toContain('[REDACTED]')

    const delRes = makeRes()
    await routes.get('/api/env-sync/vault/secret')!(
      makeReq({
        method: 'DELETE',
        url: '/api/env-sync/vault/secret',
        body: { category: 'cli', key: 'OPENAI_API_KEY' },
      }),
      delRes.res,
    )
    expect(delRes.getStatus()).toBe(200)
    expect(delRes.getJson()).toMatchObject({ ok: true, deleted: true, key: 'OPENAI_API_KEY' })

    dispose()
    await ctx.fiber.dispose()
  })

  it('clamps token exchange TTL to 900s max and rejects oversized upstream TTL', async () => {
    const { account } = createHarness({ vaultUserKvEnabled: true })
    const client = new EnvSyncVaultClient(account, {
      env: 'prod',
      tenantId: 'tenant-alpha',
      accountId: 'user-alpha',
    })
    const tok = await client.exchangeScopedToken(3600)
    expect(tok.ttlSeconds).toBeLessThanOrEqual(900)

    const badClient = new EnvSyncVaultClient(
      {
        ...account,
        invokeCloudSync: async <T,>() =>
          ({ ok: true, env: 'prod', allowedPrefix: 'kv/prod/users/tenant-alpha/user-alpha/*', ttlSeconds: 3600, expiresAt: '', token: 'hvs.too_long' }) as T,
      },
      { env: 'prod', tenantId: 'tenant-alpha', accountId: 'user-alpha' },
    )
    await expect(badClient.exchangeScopedToken(900)).rejects.toMatchObject({
      errorCode: 'vault_ttl_exceeded',
    })
  })

  it('injects vault:// secrets only into child process env map (never argv) and redacts them from stdout/stderr', async () => {
    const spawnSpy = vi.fn<ReconcileSpawnFn>(async (input) => ({
      exitCode: 0,
      stdout: `ran with ${input.env.OPENAI_API_KEY}`,
      stderr: `warn ${input.env.OPENAI_API_KEY}`,
    }))

    const { routes, vaultSecretValue, dispose, ctx } = createHarness({
      enabled: true,
      reconcileEnabled: true,
      vaultUserKvEnabled: true,
      verifyDesktop: true,
      spawnReconcileFn: spawnSpy,
    })

    const res = makeRes()
    await routes.get('/api/env-sync/reconcile/apply')!(
      makeReq({
        method: 'POST',
        url: '/api/env-sync/reconcile/apply',
        body: { confirmed: true, targetEdition: 'cloud-web', platform: 'linux' },
      }),
      res.res,
    )
    expect(res.getStatus()).toBe(200)
    expect(spawnSpy).toHaveBeenCalledTimes(1)
    const call = spawnSpy.mock.calls[0]![0]
    expect(call.env.OPENAI_API_KEY).toBe(vaultSecretValue)
    expect(call.args.join(' ')).not.toContain(vaultSecretValue)
    expect(res.getRaw()).not.toContain(vaultSecretValue)
    expect(res.getRaw()).toContain('[REDACTED]')

    dispose()
    await ctx.fiber.dispose()
  })
})
