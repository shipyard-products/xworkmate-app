import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  EnvSyncError,
  EnvSyncService,
  applyEnvSyncRoutes,
  assertSafeReconcileArgs,
  assertZeroSecretsInDesiredProfile,
  buildAllowlistedReconcileInvocation,
  resolveUserScopedMiseRoot,
  type EnvInventoryV1,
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
  const res = {
    statusCode: 200,
    setHeader() {},
    end(chunk?: string) {
      if (chunk) raw += chunk
    },
  } as unknown as ServerResponse
  return {
    res,
    getStatus: () => res.statusCode,
    getRaw: () => raw,
    getJson: () => JSON.parse(raw) as Record<string, unknown>,
  }
}

function samplePlan(overrides: Partial<EnvReconcilePlan> = {}): EnvReconcilePlan {
  return {
    schemaVersion: 1,
    dryRun: true,
    source: 'desired',
    targetEdition: 'cloud-web',
    platform: 'linux',
    hasTargetSnapshot: true,
    targetSnapshotId: 'snap-cloud-1',
    desiredRevision: 2,
    inSync: false,
    sudoRequired: false,
    miseRoot: '/mnt/xworkmate/tenants/tenant-alpha/user-alpha/env/mise',
    recommendedCommand: 'ansible-pull -U https://github.com/shipyard-platform/playbooks.git local-linux.yml --check --diff',
    recommendedArgs: ['ansible-pull', '-U', 'https://github.com/shipyard-platform/playbooks.git', 'local-linux.yml', '--check', '--diff'],
    missingTools: [{ id: 'jq', versionPolicy: 'latest-stable' }],
    versionMismatches: [{ id: 'node', versionPolicy: 'minor', desiredVersion: '24.20', currentVersion: '22.15.0' }],
    missingSkills: [{ id: 'harness-workflow', source: 'user-global' }],
    missingPlugins: [],
    missingSecretRefs: [{ key: 'OPENAI_API_KEY', vaultPath: 'vault://kv/prod/users/tenant-alpha/user-alpha/OPENAI_API_KEY' }],
    ...overrides,
  }
}

function createHarness(options: {
  readonly enabled?: boolean
  readonly reconcileEnabled?: boolean
  readonly verifyDesktop?: boolean
  readonly edition?: 'desktop' | 'cloud-web'
  readonly secrets?: readonly string[]
  readonly spawnReconcileFn?: ReconcileSpawnFn
  readonly takeLkgSnapshot?: ConstructorParameters<typeof EnvSyncService>[2]['takeLkgSnapshot']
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

  const invokeSpy = vi.fn<SvcPlusAccountLike['invokeCloudSync']>(
    options.invokeCloudSync ??
      (async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.env.desired.get') {
          return {
            ok: true,
            exists: false,
            tenantId: 'tenant-alpha',
            accountId: 'user-alpha',
            schemaVersion: 1,
            revision: 0,
            updatedAt: '',
            tools: [],
            skills: [],
            plugins: [],
            secretRefs: [],
          } as T
        }
        if (method === 'xworkmate.env.desired.upsert') {
          const desired = params?.desired as Record<string, unknown>
          return {
            ok: true,
            exists: true,
            tenantId: 'tenant-alpha',
            accountId: 'user-alpha',
            schemaVersion: 1,
            revision: Number(params?.expectedRevision ?? 0) + 1,
            updatedAt: '2026-12-29T07:40:00.000Z',
            tools: desired?.tools ?? [],
            skills: desired?.skills ?? [],
            plugins: desired?.plugins ?? [],
            secretRefs: desired?.secretRefs ?? [],
          } as T
        }
        if (method === 'xworkmate.env.reconcile.plan') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            accountId: 'user-alpha',
            plan: samplePlan({
              targetEdition: (params?.targetEdition as 'desktop' | 'cloud-web') ?? 'cloud-web',
              platform: (params?.platform as 'darwin' | 'linux' | 'windows') ?? 'linux',
            }),
          } as T
        }
        if (method === 'xworkmate.env.snapshot.push') {
          const inv = params?.inventory as EnvInventoryV1
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            accountId: 'user-alpha',
            snapshotId: 'snap-post-apply-1',
            schemaVersion: inv.schemaVersion,
            deviceId: inv.deviceId,
            edition: inv.edition,
            reportedAt: inv.reportedAt,
            sizeBytes: 512,
            checksumSha256: 'c'.repeat(64),
            createdAt: '2026-12-29T07:41:00.000Z',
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
        throw new Error(`Unexpected RPC method: ${method}`)
      }),
  )

  const account: SvcPlusAccountLike = {
    getCloudSyncStatus: () => ({
      enabled: true,
      edition: options.edition ?? 'desktop',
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
      edition: options.edition ?? 'desktop',
      bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
      memoryNamespace: null,
    }),
    invokeCloudSync: invokeSpy,
    getKnownSecretsForRedaction: () => options.secrets ?? [],
  }

  const spawnReconcileFn = vi.fn<ReconcileSpawnFn>(
    options.spawnReconcileFn ??
      (async () => ({
        exitCode: 0,
        stdout: 'ok=3 changed=1 failed=0',
        stderr: '',
      })),
  )

  const service = new EnvSyncService(
    ctx,
    {
      enabled: options.enabled ?? true,
      reconcileEnabled: options.reconcileEnabled ?? false,
    },
    {
      accountService: account,
      env: options.edition ? { XWORKMATE_RUNTIME_EDITION: options.edition } : {},
      execFn: async (bin) => {
        if (bin === 'node') return { stdout: 'v24.20.0\n', stderr: '' }
        throw new Error('not found')
      },
      spawnReconcileFn,
      takeLkgSnapshot: options.takeLkgSnapshot,
      now: () => new Date('2026-12-29T07:40:00.000Z'),
    },
  )

  const dispose = applyEnvSyncRoutes(ctx, { service })
  return { ctx, routes, service, invokeSpy, spawnReconcileFn, dispose }
}

describe('Phase 2 desired-env & reconciliation security', () => {
  it('fails closed with 403 on all 4 Phase 2 routes without auth', async () => {
    const { routes, dispose, ctx } = createHarness({ verifyDesktop: false })
    const checks = [
      { method: 'GET', url: '/api/env-sync/desired' },
      { method: 'POST', url: '/api/env-sync/desired', body: { desired: { tools: [], skills: [], plugins: [], secretRefs: [] } } },
      { method: 'POST', url: '/api/env-sync/reconcile/plan', body: {} },
      { method: 'POST', url: '/api/env-sync/reconcile/apply', body: { confirmed: true } },
    ]
    for (const c of checks) {
      const res = makeRes()
      await routes.get(c.url)!(makeReq({ ...c, host: 'untrusted.example.com' }), res.res)
      expect(res.getStatus(), `${c.method} ${c.url}`).toBe(403)
    }
    dispose()
    await ctx.fiber.dispose()
  })

  it('allows Dry-Run reconcile/plan when xworkmate_env_sync_enabled=true, but blocks reconcile/apply when xworkmate_env_reconcile_enabled=false', async () => {
    const { routes, spawnReconcileFn, dispose, ctx } = createHarness({
      enabled: true,
      reconcileEnabled: false,
      verifyDesktop: true,
    })

    const statusRes = makeRes()
    await routes.get('/api/env-sync/status')!(makeReq({ method: 'GET', url: '/api/env-sync/status' }), statusRes.res)
    expect(statusRes.getStatus()).toBe(200)
    expect((statusRes.getJson().status as { reconcileEnabled: boolean }).reconcileEnabled).toBe(false)

    const planRes = makeRes()
    await routes.get('/api/env-sync/reconcile/plan')!(
      makeReq({ method: 'POST', url: '/api/env-sync/reconcile/plan', body: { targetEdition: 'cloud-web', platform: 'linux' } }),
      planRes.res,
    )
    expect(planRes.getStatus()).toBe(200)
    expect((planRes.getJson().plan as EnvReconcilePlan).sudoRequired).toBe(false)

    const applyRes = makeRes()
    await routes.get('/api/env-sync/reconcile/apply')!(
      makeReq({ method: 'POST', url: '/api/env-sync/reconcile/apply', body: { confirmed: true, targetEdition: 'cloud-web', platform: 'linux' } }),
      applyRes.res,
    )
    expect(applyRes.getStatus()).toBe(403)
    expect(applyRes.getJson().errorCode).toBe('reconcile_disabled')
    expect(spawnReconcileFn).not.toHaveBeenCalled()

    dispose()
    await ctx.fiber.dispose()
  })

  it('rejects unconfirmed reconcile/apply with 400 confirmation_required', async () => {
    const { routes, spawnReconcileFn, dispose, ctx } = createHarness({
      enabled: true,
      reconcileEnabled: true,
      verifyDesktop: true,
    })

    for (const body of [{}, { confirmed: false }, { confirmed: 'yes' }]) {
      const res = makeRes()
      await routes.get('/api/env-sync/reconcile/apply')!(
        makeReq({ method: 'POST', url: '/api/env-sync/reconcile/apply', body }),
        res.res,
      )
      expect(res.getStatus()).toBe(400)
      expect(res.getJson().errorCode).toBe('confirmation_required')
    }
    expect(spawnReconcileFn).not.toHaveBeenCalled()
    dispose()
    await ctx.fiber.dispose()
  })

  it('executes confirmed apply with LKG snapshot, allowlisted argv (zero sudo), re-scan, push, and redacted output', async () => {
    const secret = 'reconcile_secret_tok_987654'
    const takeLkgSnapshot = vi.fn(async () => ({
      snapshotId: 'lkg-backup-001',
      createdAt: '2026-12-29T07:40:00.000Z',
      reason: 'pre-env-reconcile',
      source: 'hook' as const,
    }))
    const spawnReconcileFn = vi.fn<ReconcileSpawnFn>(async () => ({
      exitCode: 0,
      stdout: `applied cleanly with ${secret}`,
      stderr: '',
    }))

    const { routes, invokeSpy, dispose, ctx } = createHarness({
      enabled: true,
      reconcileEnabled: true,
      verifyDesktop: true,
      edition: 'cloud-web',
      secrets: [secret],
      takeLkgSnapshot,
      spawnReconcileFn,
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
    const json = res.getJson()
    expect(json).toMatchObject({
      ok: true,
      platform: 'linux',
      edition: 'cloud-web',
      sudoRequired: false,
      miseRoot: '/mnt/xworkmate/tenants/tenant-alpha/user-alpha/env/mise',
      postPushSnapshotId: 'snap-post-apply-1',
      converged: true,
      lkgSnapshot: { snapshotId: 'lkg-backup-001' },
    })
    expect(res.getRaw()).not.toContain(secret)
    expect(res.getRaw()).toContain('[REDACTED]')
    expect(takeLkgSnapshot).toHaveBeenCalledTimes(1)

    // Verify spawned process used allowlisted binary, argv array, user-scoped MISE_DATA_DIR, and zero sudo flags.
    expect(spawnReconcileFn).toHaveBeenCalledTimes(1)
    const spawnCall = spawnReconcileFn.mock.calls[0]![0]
    expect(spawnCall.bin).toBe('ansible-pull')
    expect(spawnCall.args).toContain('local-linux.yml')
    expect(spawnCall.args.some((a) => /sudo|--become|^-b$|^apt/.test(a))).toBe(false)
    expect(spawnCall.env.MISE_DATA_DIR).toBe('/mnt/xworkmate/tenants/tenant-alpha/user-alpha/env/mise')

    // Verify convergence loop: plan -> push -> diff.
    const calledMethods = invokeSpy.mock.calls.map((c) => c[0])
    expect(calledMethods).toEqual([
      'xworkmate.env.reconcile.plan',
      'xworkmate.env.snapshot.push',
      'xworkmate.env.diff.get',
    ])

    dispose()
    await ctx.fiber.dispose()
  })

  it('rejects shell injection, sudo/become flags, bad miseRoot, unknown fields, and secrets', () => {
    expect(() => assertSafeReconcileArgs('sh', ['-c', 'echo pwned'])).toThrow(EnvSyncError)
    expect(() => assertSafeReconcileArgs('ansible-pull', ['--become', 'local-linux.yml'])).toThrow(/ADR-03/)
    expect(() => assertSafeReconcileArgs('ansible-pull', ['sudo', 'apt-get'])).toThrow(EnvSyncError)

    expect(() =>
      buildAllowlistedReconcileInvocation({
        platform: 'linux',
        edition: 'cloud-web',
        dryRun: false,
        playbooksRepoUrl: 'https://github.com/org/repo.git; rm -rf /',
        tenantId: 'tenant-a',
        accountId: 'user-a',
      }),
    ).toThrow(EnvSyncError)

    expect(() =>
      buildAllowlistedReconcileInvocation({
        platform: 'windows',
        edition: 'desktop',
        dryRun: true,
        windowsScriptPath: '../../evil.ps1',
      }),
    ).toThrow(EnvSyncError)

    expect(() =>
      resolveUserScopedMiseRoot({ override: '/etc/mise' }),
    ).toThrow(/ADR-03/)
    expect(() =>
      resolveUserScopedMiseRoot({ override: '/Users/alice/mise' }),
    ).toThrow(/ADR-03/)
    expect(
      resolveUserScopedMiseRoot({ tenantId: 't-1', accountId: 'u-1' }),
    ).toBe('/mnt/xworkmate/tenants/t-1/u-1/env/mise')

    const validWin = buildAllowlistedReconcileInvocation({
      platform: 'windows',
      edition: 'desktop',
      dryRun: true,
    })
    expect(validWin.bin).toBe('pwsh')
    expect(validWin.args).toContain('-DryRun')
    expect(validWin.sudoRequired).toBe(false)

    // Tool IDs with shell metacharacters are stripped from extra-vars JSON.
    const safeLinux = buildAllowlistedReconcileInvocation({
      platform: 'linux',
      edition: 'cloud-web',
      dryRun: true,
      tenantId: 'tenant-a',
      accountId: 'user-a',
      toolIds: ['node', 'git; id', '$(whoami)'],
    })
    expect(safeLinux.args.join(' ')).not.toContain('whoami')
    expect(safeLinux.args.join(' ')).not.toContain('; id')

    // Desired profile validator rejects unknown fields, secrets, and missing version for minor/exact.
    expect(() =>
      assertZeroSecretsInDesiredProfile({
        tools: [{ id: 'node', versionPolicy: 'minor' }],
        skills: [],
        plugins: [],
        secretRefs: [],
      }),
    ).toThrow(/requires an explicit version/)

    expect(() =>
      assertZeroSecretsInDesiredProfile({
        tools: [],
        skills: [{ id: 'demo', sha256: 'abc' } as never],
        plugins: [],
        secretRefs: [],
      }),
    ).toThrow(/Unknown field/)

    expect(() =>
      assertZeroSecretsInDesiredProfile({
        tools: [],
        skills: [],
        plugins: [],
        secretRefs: [{ key: 'OPENAI_API_KEY', vaultPath: 'vault://kv/prod/users/t/u/OPENAI_API_KEY', value: 'sk-123' } as never],
      }),
    ).toThrow(/Forbidden secret/)
  })

  it('validates desired upsert and propagates 409 optimistic concurrency conflict', async () => {
    const { routes, dispose, ctx } = createHarness({
      enabled: true,
      verifyDesktop: true,
      invokeCloudSync: async (method) => {
        if (method === 'xworkmate.env.desired.upsert') {
          throw Object.assign(new Error('sync_conflict: revision mismatch'), {
            statusCode: 409,
            errorCode: 'sync_conflict',
          })
        }
        throw new Error(`unexpected ${method}`)
      },
    })

    const res = makeRes()
    await routes.get('/api/env-sync/desired')!(
      makeReq({
        method: 'POST',
        url: '/api/env-sync/desired',
        body: {
          expectedRevision: 1,
          desired: {
            schemaVersion: 1,
            tools: [{ id: 'node', versionPolicy: 'exact', version: '24.20.0' }],
            skills: [{ id: 'harness-workflow', source: 'user-global' }],
            plugins: [],
            secretRefs: [],
          },
        },
      }),
      res.res,
    )
    expect(res.getStatus()).toBe(409)
    expect(res.getJson().errorCode).toBe('sync_conflict')

    dispose()
    await ctx.fiber.dispose()
  })
})
