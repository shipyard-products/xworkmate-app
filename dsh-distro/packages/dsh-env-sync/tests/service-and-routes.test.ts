import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_SSO_SESSION_SYMBOL,
  EnvSyncService,
  applyEnvSyncRoutes,
  createCloudWebAccountResolver,
  type EnvInventoryV1,
  type SvcPlusAccountLike,
} from '../src/index.js'

type RouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void

function makeReq(options: {
  readonly method: string
  readonly url: string
  readonly body?: unknown
  readonly host?: string
  readonly cookie?: string
  readonly cloudSso?: boolean
}): IncomingMessage {
  const payload = options.body === undefined ? '' : JSON.stringify(options.body)
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage
  req.method = options.method
  req.url = options.url
  req.headers = {
    host: options.host ?? '127.0.0.1:13000',
    ...(options.cookie ? { cookie: options.cookie } : {}),
  }
  if (options.cloudSso) {
    Object.defineProperty(req, CLOUD_SSO_SESSION_SYMBOL, {
      value: {
        authenticated: true,
        tenantId: 'tenant-cloud',
        userId: 'user-cloud',
        role: 'tenant',
      },
      enumerable: false,
      configurable: true,
    })
  }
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
  readonly verifyDesktop?: boolean
  readonly connected?: boolean
  readonly secrets?: readonly string[]
  readonly invokeCloudSync?: SvcPlusAccountLike['invokeCloudSync']
} = {}) {
  const ctx = new Context()
  const routes = new Map<string, RouteHandler>()
  const webServer = {
    verifyDesktop: vi.fn(async () => options.verifyDesktop === true),
    register: (route: { kind: 'exact'; path: string; handler: RouteHandler }) => {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  }
  const origGet = ctx.get.bind(ctx)
  ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) =>
    key === 'webServer' ? webServer : origGet(key as never)

  const connected = options.connected ?? true
  const invokeSpy = vi.fn<SvcPlusAccountLike['invokeCloudSync']>(
    options.invokeCloudSync ??
      (async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.env.snapshot.push') {
          const inv = params?.inventory as EnvInventoryV1
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            accountId: 'user-alpha',
            snapshotId: 'snap-env-001',
            schemaVersion: inv.schemaVersion,
            deviceId: inv.deviceId,
            edition: inv.edition,
            reportedAt: inv.reportedAt,
            sizeBytes: 512,
            checksumSha256: 'a'.repeat(64),
            createdAt: '2026-12-29T06:10:00.000Z',
            miseDir: '/mnt/xworkmate/tenants/tenant-alpha/user-alpha/env/mise',
          } as T
        }
        if (method === 'xworkmate.env.snapshot.list') {
          return { ok: true, tenantId: 'tenant-alpha', accountId: 'user-alpha', snapshots: [] } as T
        }
        if (method === 'xworkmate.env.diff.get') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            accountId: 'user-alpha',
            miseDir: '/mnt/xworkmate/tenants/tenant-alpha/user-alpha/env/mise',
            diff: {
              schemaVersion: 1,
              hasDesktop: true,
              hasCloudWeb: true,
              inSync: false,
              os: { platformDiff: true, archDiff: false, osVersionDiff: true, desktop: 'darwin/arm64', cloudWeb: 'linux/x64' },
              tools: {
                onlyDesktop: [{ id: 'agy', version: '1.2.0', manager: 'xworkmate' }],
                onlyCloudWeb: [],
                changed: [],
                matching: [{ id: 'node', version: '24.20.0', manager: 'system' }],
              },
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
      enabled: connected,
      edition: 'desktop',
      tenantId: connected ? 'tenant-alpha' : null,
      bridgeEndpointHost: connected ? 'xworkmate-cloud.svc.plus' : null,
      lastSyncAtMs: null,
      lastError: null,
    }),
    getTenantSessionContext: () => ({
      authenticated: connected,
      tenantId: connected ? 'tenant-alpha' : null,
      userId: connected ? 'user-alpha' : null,
      role: 'tenant',
      edition: 'desktop',
      bridgeServerUrl: connected ? 'https://xworkmate-cloud.svc.plus' : null,
      memoryNamespace: null,
    }),
    invokeCloudSync: invokeSpy,
    getKnownSecretsForRedaction: () => options.secrets ?? [],
  }

  const service = new EnvSyncService(
    ctx,
    { enabled: options.enabled ?? true },
    {
      accountService: account,
      env: {},
      execFn: async (bin) => {
        if (bin === 'node') return { stdout: 'v24.20.0\n', stderr: '' }
        throw new Error('not found')
      },
      secretKeys: ['OPENAI_API_KEY'],
      now: () => new Date('2026-12-29T06:00:00.000Z'),
    },
  )

  const dispose = applyEnvSyncRoutes(ctx, { service })
  return { ctx, routes, service, invokeSpy, dispose }
}

const originalEdition = process.env.XWORKMATE_RUNTIME_EDITION

afterEach(() => {
  if (originalEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
  else process.env.XWORKMATE_RUNTIME_EDITION = originalEdition
})

describe('EnvSyncService & HTTP routes', () => {
  it('fails closed with 403 on all /api/env-sync/* routes without Desktop auth or Cloud-Web SSO', async () => {
    const { routes, dispose, ctx } = createHarness({ verifyDesktop: false })
    const checks = [
      { method: 'GET', url: '/api/env-sync/status' },
      { method: 'POST', url: '/api/env-sync/scan', body: {} },
      { method: 'POST', url: '/api/env-sync/push', body: {} },
      { method: 'GET', url: '/api/env-sync/diff' },
    ]
    for (const c of checks) {
      const res = makeRes()
      await routes.get(c.url)!(makeReq({ ...c, host: 'xworkmate-cloud.svc.plus' }), res.res)
      expect(res.getStatus(), c.url).toBe(403)
      expect(res.getJson()).toEqual({ ok: false, error: 'Forbidden' })
    }
    dispose()
    await ctx.fiber.dispose()
  })

  it('enforces feature flag gate xworkmate_env_sync_enabled (403 feature_disabled when off)', async () => {
    const { routes, dispose, ctx } = createHarness({ enabled: false, verifyDesktop: true })
    const statusRes = makeRes()
    await routes.get('/api/env-sync/status')!(makeReq({ method: 'GET', url: '/api/env-sync/status' }), statusRes.res)
    expect(statusRes.getStatus()).toBe(200)
    expect((statusRes.getJson().status as { enabled: boolean }).enabled).toBe(false)

    for (const ep of [
      { method: 'POST', url: '/api/env-sync/scan', body: {} },
      { method: 'POST', url: '/api/env-sync/push', body: {} },
      { method: 'GET', url: '/api/env-sync/diff' },
    ]) {
      const res = makeRes()
      await routes.get(ep.url)!(makeReq(ep), res.res)
      expect(res.getStatus()).toBe(403)
      expect(res.getJson().errorCode).toBe('feature_disabled')
    }
    dispose()
    await ctx.fiber.dispose()
  })

  it('executes scan -> push (params.inventory) -> diff and redacts secrets from errors', async () => {
    const secretToken = 'bridge_env_sync_secret_999999'
    const { routes, invokeSpy, dispose, ctx } = createHarness({
      enabled: true,
      verifyDesktop: true,
      secrets: [secretToken],
    })

    const scanRes = makeRes()
    await routes.get('/api/env-sync/scan')!(makeReq({ method: 'POST', url: '/api/env-sync/scan', body: {} }), scanRes.res)
    expect(scanRes.getStatus()).toBe(200)
    expect(scanRes.getHeader('cache-control')).toBe('private, no-store')
    const inv = scanRes.getJson().inventory as EnvInventoryV1
    expect(inv.schemaVersion).toBe(1)

    const pushRes = makeRes()
    await routes.get('/api/env-sync/push')!(
      makeReq({ method: 'POST', url: '/api/env-sync/push', body: { inventory: inv } }),
      pushRes.res,
    )
    expect(pushRes.getStatus()).toBe(200)
    expect(invokeSpy).toHaveBeenCalledWith('xworkmate.env.snapshot.push', { inventory: inv })

    const diffRes = makeRes()
    await routes.get('/api/env-sync/diff')!(makeReq({ method: 'GET', url: '/api/env-sync/diff' }), diffRes.res)
    expect(diffRes.getStatus()).toBe(200)
    expect(invokeSpy).toHaveBeenCalledWith('xworkmate.env.diff.get', {})

    // Verify secret redaction when bridge RPC throws containing secret token
    invokeSpy.mockRejectedValueOnce(new Error(`upstream auth failed with ${secretToken}`))
    const errRes = makeRes()
    await routes.get('/api/env-sync/diff')!(makeReq({ method: 'GET', url: '/api/env-sync/diff' }), errRes.res)
    expect(errRes.getStatus()).toBe(502)
    expect(errRes.getRaw()).not.toContain(secretToken)
    expect(errRes.getRaw()).toContain('[REDACTED]')

    dispose()
    await ctx.fiber.dispose()
  })

  it('resolves per-user Cloud-Web bridge adapter for xworkmate.env.* RPC methods via verified CLOUD_SSO_SESSION_SYMBOL', async () => {
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).includes('/api/auth/xworkmate/profile/sync')) {
        return new Response(
          JSON.stringify({
            bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
            bridgeCredential: { token: 'per_user_bridge_token_abc123' },
            sessionContext: { tenantId: 'tenant-cloud', userId: 'user-cloud', role: 'tenant' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      expect(String(url)).toBe('http://127.0.0.1:8787/acp/rpc')
      expect((init?.headers as Record<string, string>).authorization).toBe('Bearer per_user_bridge_token_abc123')
      const body = JSON.parse(String(init?.body)) as { method: string }
      expect(body.method).toBe('xworkmate.env.diff.get')
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: '1', result: { ok: true, diff: { inSync: true } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const resolver = createCloudWebAccountResolver({ fetchFn })
    const req = makeReq({
      method: 'GET',
      url: '/api/env-sync/diff',
      host: 'xworkmate-cloud.svc.plus',
      cookie: 'xc_session=sess_cookie_xyz987',
      cloudSso: true,
    })

    const resolved = await resolver(req)
    expect(resolved).not.toBeNull()
    const rpcRes = await resolved!.account.invokeCloudSync<{ ok: boolean; diff: { inSync: boolean } }>(
      'xworkmate.env.diff.get',
      {},
    )
    expect(rpcRes.ok).toBe(true)
    expect(rpcRes.diff.inSync).toBe(true)
  })
})
