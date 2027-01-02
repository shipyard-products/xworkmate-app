import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CloudHandoffService,
  applyCloudHandoffRoutes,
  type SvcPlusAccountLike,
} from '../src/index.js'

const CLOUD_SSO_SESSION_SYMBOL = Symbol.for('xworkmate.cloudSsoSession')

type RouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void

function makeReq(options: {
  readonly method: string
  readonly url: string
  readonly body?: unknown
  readonly attachCloudSso?: boolean
}): IncomingMessage {
  const payload = options.body === undefined ? '' : JSON.stringify(options.body)
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage
  req.method = options.method
  req.url = options.url
  req.headers = { host: 'xworkmate-cloud.svc.plus' }
  if (options.attachCloudSso) {
    Object.defineProperty(req, CLOUD_SSO_SESSION_SYMBOL, {
      value: { authenticated: true, userId: 'u-cloud', tenantId: 'tenant-alpha', role: 'tenant' },
      enumerable: false,
      configurable: true,
    })
  }
  return req
}

function makeRes() {
  const headers = new Map<string, string>()
  let raw = ''
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value)
    },
    end(chunk?: string) {
      raw = chunk ?? ''
    },
  } as unknown as ServerResponse
  return {
    res,
    getStatus: () => res.statusCode,
    getRaw: () => raw,
    getJson: () => JSON.parse(raw) as Record<string, unknown>,
  }
}

function createRouteHarness(options: {
  readonly verifyDesktop?: boolean
  readonly invokeCloudSync?: SvcPlusAccountLike['invokeCloudSync']
  readonly secrets?: readonly string[]
} = {}) {
  const routes = new Map<string, RouteHandler>()
  const webServer = {
    verifyDesktop: vi.fn(async () => options.verifyDesktop === true),
    register: (route: { kind: 'exact'; path: string; handler: RouteHandler }) => {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  }
  const ctx = new Context()
  const origGet = ctx.get.bind(ctx)
  ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) =>
    key === 'webServer' ? webServer : origGet(key as never)
  const fakeCtx = ctx

  const account: SvcPlusAccountLike = {
    getCloudSyncStatus: () => ({
      enabled: true,
      edition: 'desktop',
      tenantId: 'tenant-alpha',
      bridgeEndpointHost: 'xworkmate-cloud.svc.plus',
      lastSyncAtMs: 1_766_934_000_000,
      lastError: null,
    }),
    getTenantSessionContext: () => ({
      authenticated: true,
      tenantId: 'tenant-alpha',
      userId: 'user-alpha',
      role: 'tenant',
      edition: 'desktop',
      bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
      memoryNamespace: 'tenant:tenant-alpha:user:user-alpha',
    }),
    invokeCloudSync:
      options.invokeCloudSync ??
      (async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.sync.session.list') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessions: [
              {
                sessionId: 'sess-r1',
                title: 'Route Test Session',
                revision: 2,
                lastSeq: 3,
                updatedAt: '2026-12-28T15:00:00.000Z',
              },
            ],
          } as T
        }
        if (method === 'xworkmate.sync.session.push') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: String(params?.sessionId ?? 'sess-r1'),
            revision: typeof params?.expectedRevision === 'number' ? params.expectedRevision + 1 : 1,
            lastSeq: Array.isArray(params?.events) ? params.events.length : 1,
            updatedAt: '2026-12-28T15:01:00.000Z',
          } as T
        }
        if (method === 'xworkmate.sync.session.pull') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: String(params?.sessionId ?? 'sess-r1'),
            title: 'Route Test Session',
            revision: 2,
            lastSeq: 3,
            updatedAt: '2026-12-28T15:02:00.000Z',
            truncated: false,
            metadata: { executionMode: 'cloud-relay' },
            events: [
              { seq: 1, type: 'message', role: 'user', content: 'hi' },
              { seq: 2, type: 'message', role: 'assistant', content: 'hello' },
              { seq: 3, type: 'message', role: 'user', content: 'next' },
            ],
          } as T
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }),
    getKnownSecretsForRedaction: () => options.secrets ?? [],
  }

  const service = new CloudHandoffService(fakeCtx, {}, { accountService: account, inMemoryOnly: true })
  const dispose = applyCloudHandoffRoutes(fakeCtx, { service })

  return { routes, dispose, webServer }
}

const originalEdition = process.env.XWORKMATE_RUNTIME_EDITION

afterEach(() => {
  if (originalEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
  else process.env.XWORKMATE_RUNTIME_EDITION = originalEdition
})

describe('applyCloudHandoffRoutes', () => {
  it('fails closed with 403 on all 6 routes when neither Desktop verifier nor Cloud-Web SSO is present', async () => {
    const { routes, dispose } = createRouteHarness({ verifyDesktop: false })

    const endpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/cloud-handoff/status' },
      { method: 'GET', path: '/api/cloud-handoff/sessions' },
      { method: 'POST', path: '/api/cloud-handoff/handoff', body: { sessionId: 'sess-r1' } },
      { method: 'POST', path: '/api/cloud-handoff/resume-local', body: { sessionId: 'sess-r1' } },
      { method: 'POST', path: '/api/cloud-handoff/pull', body: { sessionId: 'sess-r1' } },
      { method: 'POST', path: '/api/cloud-handoff/relay', body: { sessionId: 'sess-r1', content: 'hi' } },
    ]

    for (const ep of endpoints) {
      const handler = routes.get(ep.path)
      expect(handler, `Missing route handler for ${ep.path}`).toBeDefined()
      const res = makeRes()
      await handler!(makeReq({ method: ep.method, url: ep.path, body: ep.body }), res.res)
      expect(res.getStatus(), ep.path).toBe(403)
      expect(res.getJson()).toEqual({ ok: false, error: 'Forbidden' })
    }

    dispose()
  })

  it('admits both verified Desktop host and verified Cloud-Web SSO symbol across all 6 routes', async () => {
    // 1) Desktop verifier passes all 6 routes
    const desktop = createRouteHarness({ verifyDesktop: true })

    const statusRes = makeRes()
    await desktop.routes.get('/api/cloud-handoff/status')!(
      makeReq({ method: 'GET', url: '/api/cloud-handoff/status' }),
      statusRes.res,
    )
    expect(statusRes.getStatus()).toBe(200)
    expect(statusRes.getJson()).toMatchObject({ ok: true, status: { connected: true, tenantId: 'tenant-alpha' } })

    const sessionsRes = makeRes()
    await desktop.routes.get('/api/cloud-handoff/sessions')!(
      makeReq({ method: 'GET', url: '/api/cloud-handoff/sessions?limit=10' }),
      sessionsRes.res,
    )
    expect(sessionsRes.getStatus()).toBe(200)
    expect((sessionsRes.getJson().sessions as unknown[]).length).toBe(1)

    const handoffRes = makeRes()
    await desktop.routes.get('/api/cloud-handoff/handoff')!(
      makeReq({
        method: 'POST',
        url: '/api/cloud-handoff/handoff',
        body: { sessionId: 'sess-r1', includeWorkspace: false, includeMemory: false },
      }),
      handoffRes.res,
    )
    expect(handoffRes.getStatus()).toBe(200)
    expect(handoffRes.getJson()).toMatchObject({
      ok: true,
      cloudUrl: 'https://xworkmate-cloud.svc.plus/?handoffSession=sess-r1',
      record: { sessionId: 'sess-r1', mode: 'cloud-relay' },
    })

    const pullRes = makeRes()
    await desktop.routes.get('/api/cloud-handoff/pull')!(
      makeReq({ method: 'POST', url: '/api/cloud-handoff/pull', body: { sessionId: 'sess-r1', full: true } }),
      pullRes.res,
    )
    expect(pullRes.getStatus()).toBe(200)
    expect(pullRes.getJson()).toMatchObject({ ok: true, sessionId: 'sess-r1', revision: 2, lastSeq: 3 })

    const relayRes = makeRes()
    await desktop.routes.get('/api/cloud-handoff/relay')!(
      makeReq({
        method: 'POST',
        url: '/api/cloud-handoff/relay',
        body: { sessionId: 'sess-r1', content: 'follow-up turn' },
      }),
      relayRes.res,
    )
    expect(relayRes.getStatus()).toBe(200)
    expect(relayRes.getJson()).toMatchObject({ ok: true, appendedSeq: 4, record: { revision: 3, lastSeq: 4 } })

    const resumeRes = makeRes()
    await desktop.routes.get('/api/cloud-handoff/resume-local')!(
      makeReq({ method: 'POST', url: '/api/cloud-handoff/resume-local', body: { sessionId: 'sess-r1' } }),
      resumeRes.res,
    )
    expect(resumeRes.getStatus()).toBe(200)
    expect(resumeRes.getJson()).toMatchObject({ ok: true, record: { sessionId: 'sess-r1', mode: 'local' } })
    desktop.dispose()

    // 2) Cloud-Web edition rejects Desktop-only without SSO symbol, admits verified Cloud-Web SSO symbol
    process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
    const cloud = createRouteHarness({ verifyDesktop: true })

    const cloudDenied = makeRes()
    await cloud.routes.get('/api/cloud-handoff/status')!(
      makeReq({ method: 'GET', url: '/api/cloud-handoff/status', attachCloudSso: false }),
      cloudDenied.res,
    )
    expect(cloudDenied.getStatus()).toBe(403)

    const cloudAllowed = makeRes()
    await cloud.routes.get('/api/cloud-handoff/status')!(
      makeReq({ method: 'GET', url: '/api/cloud-handoff/status', attachCloudSso: true }),
      cloudAllowed.res,
    )
    expect(cloudAllowed.getStatus()).toBe(200)
    expect(cloudAllowed.getJson()).toMatchObject({ ok: true, status: { connected: true } })
    cloud.dispose()
  })

  it('admits loopback Host on Desktop when verifyDesktop is absent, rejects non-loopback and cloud-web without SSO', async () => {
    const routes = new Map<string, RouteHandler>()
    const webServer = {
      register: (route: { kind: 'exact'; path: string; handler: RouteHandler }) => {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    }
    const ctx = new Context()
    const origGet = ctx.get.bind(ctx)
    ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) =>
      key === 'webServer' ? webServer : origGet(key as never)
    const account: SvcPlusAccountLike = {
      getCloudSyncStatus: () => ({
        enabled: true,
        edition: 'desktop',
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
        edition: 'desktop',
        bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
        memoryNamespace: 'tenant:tenant-alpha:user:user-alpha',
      }),
      invokeCloudSync: async <T,>() => ({ ok: true } as T),
      getKnownSecretsForRedaction: () => [],
    }
    const service = new CloudHandoffService(ctx, {}, { accountService: account, inMemoryOnly: true })
    const dispose = applyCloudHandoffRoutes(ctx, { service })

    // Desktop loopback Host admitted when verifyDesktop is undefined
    delete process.env.XWORKMATE_RUNTIME_EDITION
    const loopbackReq = makeReq({ method: 'GET', url: '/api/cloud-handoff/status' })
    loopbackReq.headers = { host: '127.0.0.1:53694' }
    const loopbackRes = makeRes()
    await routes.get('/api/cloud-handoff/status')!(loopbackReq, loopbackRes.res)
    expect(loopbackRes.getStatus()).toBe(200)

    // Non-loopback Host rejected on Desktop
    const evilReq = makeReq({ method: 'GET', url: '/api/cloud-handoff/status' })
    evilReq.headers = { host: 'evil.example.com' }
    const evilRes = makeRes()
    await routes.get('/api/cloud-handoff/status')!(evilReq, evilRes.res)
    expect(evilRes.getStatus()).toBe(403)

    // Cloud-Web without SSO rejected even on loopback Host
    process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
    const cloudLoopbackReq = makeReq({ method: 'GET', url: '/api/cloud-handoff/status' })
    cloudLoopbackReq.headers = { host: '127.0.0.1:3000' }
    const cloudLoopbackRes = makeRes()
    await routes.get('/api/cloud-handoff/status')!(cloudLoopbackReq, cloudLoopbackRes.res)
    expect(cloudLoopbackRes.getStatus()).toBe(403)

    dispose()
  })

  it('redacts known secrets from error payloads returned by routes', async () => {
    const leakedSecret = 'secret_bridge_token_must_redact_999'
    const { routes, dispose } = createRouteHarness({
      verifyDesktop: true,
      secrets: [leakedSecret],
      invokeCloudSync: async () => {
        throw new Error(`Upstream bridge failed while checking ${leakedSecret}`)
      },
    })

    const res = makeRes()
    await routes.get('/api/cloud-handoff/handoff')!(
      makeReq({ method: 'POST', url: '/api/cloud-handoff/handoff', body: { sessionId: 'sess-err-1' } }),
      res.res,
    )
    expect(res.getStatus()).toBe(502)
    expect(res.getRaw()).not.toContain(leakedSecret)
    expect(res.getRaw()).toContain('[REDACTED]')
    dispose()
  })

  it('scopes cloud-web requests per verified user via cloudWebAccountResolver', async () => {
    process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
    const routes = new Map<string, RouteHandler>()
    const webServer = {
      register: (route: { kind: 'exact'; path: string; handler: RouteHandler }) => {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    }
    const ctx = new Context()
    const origGet = ctx.get.bind(ctx)
    ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) =>
      key === 'webServer' ? webServer : origGet(key as never)

    const disconnectedAccount: SvcPlusAccountLike = {
      getCloudSyncStatus: () => ({
        enabled: false,
        edition: 'cloud-web',
        tenantId: null,
        bridgeEndpointHost: null,
        lastSyncAtMs: null,
        lastError: null,
      }),
      getTenantSessionContext: () => ({
        authenticated: false,
        tenantId: null,
        userId: null,
        role: 'tenant',
        edition: 'cloud-web',
        bridgeServerUrl: null,
        memoryNamespace: null,
      }),
      invokeCloudSync: async () => {
        throw new Error('should not call disconnected global account')
      },
    }

    const makeScopedAccount = (userId: string): SvcPlusAccountLike => ({
      getCloudSyncStatus: () => ({
        enabled: true,
        edition: 'cloud-web',
        tenantId: 'svc-plus-xworkmate',
        bridgeEndpointHost: 'xworkmate-cloud.svc.plus',
        lastSyncAtMs: null,
        lastError: null,
      }),
      getTenantSessionContext: () => ({
        authenticated: true,
        tenantId: 'svc-plus-xworkmate',
        userId,
        role: 'tenant',
        edition: 'cloud-web',
        bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
        memoryNamespace: `tenant:svc-plus-xworkmate:user:${userId}`,
      }),
      invokeCloudSync: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.sync.session.pull') {
          return {
            ok: true,
            tenantId: 'svc-plus-xworkmate',
            sessionId: String(params?.sessionId),
            title: 'Alice Cloud Session',
            revision: 1,
            lastSeq: 1,
            updatedAt: '2026-12-28T16:00:00.000Z',
            truncated: false,
            metadata: {},
            events: [{ seq: 1, type: 'message', role: 'user', content: 'hello' }],
          } as T
        }
        return { ok: true, tenantId: 'svc-plus-xworkmate', sessions: [] } as T
      },
      getKnownSecretsForRedaction: () => [`tok_${userId}`],
    })

    const resolver = vi.fn(async (req: IncomingMessage) => {
      const sso = (req as unknown as Record<symbol, { userId?: string }>)[CLOUD_SSO_SESSION_SYMBOL]
      if (!sso?.userId || sso.userId === 'u-none') return null
      return {
        userScopeKey: `svc-plus-xworkmate:${sso.userId}`,
        account: makeScopedAccount(sso.userId),
      }
    })

    const service = new CloudHandoffService(ctx, {}, { accountService: disconnectedAccount, inMemoryOnly: true })
    const dispose = applyCloudHandoffRoutes(ctx, { service, cloudWebAccountResolver: resolver })

    const makeUserReq = (method: string, url: string, userId: string, body?: unknown) => {
      const req = makeReq({ method, url, body })
      Object.defineProperty(req, CLOUD_SSO_SESSION_SYMBOL, {
        value: { authenticated: true, userId, tenantId: 'svc-plus-xworkmate', role: 'tenant' },
        enumerable: false,
        configurable: true,
      })
      return req
    }

    // User A pulls a session in Cloud-Web Pull-first mode
    const pullA = makeRes()
    await routes.get('/api/cloud-handoff/pull')!(
      makeUserReq('POST', '/api/cloud-handoff/pull', 'u-alice', {
        sessionId: 'sess-alice',
        hydrateLocal: false,
      }),
      pullA.res,
    )
    expect(pullA.getStatus()).toBe(200)

    // User A sees connected: true and sess-alice in status
    const statusA = makeRes()
    await routes.get('/api/cloud-handoff/status')!(
      makeUserReq('GET', '/api/cloud-handoff/status', 'u-alice'),
      statusA.res,
    )
    expect(statusA.getStatus()).toBe(200)
    expect(statusA.getJson()).toMatchObject({ ok: true, status: { connected: true, edition: 'cloud-web' } })
    expect((statusA.getJson().status as { sessions: unknown[] }).sessions.length).toBe(1)

    // User B sees connected: true and ZERO cached sessions from User A
    const statusB = makeRes()
    await routes.get('/api/cloud-handoff/status')!(
      makeUserReq('GET', '/api/cloud-handoff/status', 'u-bob'),
      statusB.res,
    )
    expect(statusB.getStatus()).toBe(200)
    expect(statusB.getJson()).toMatchObject({ ok: true, status: { connected: true, edition: 'cloud-web' } })
    expect((statusB.getJson().status as { sessions: unknown[] }).sessions.length).toBe(0)

    // User with unresolvable bridge token cleanly returns connected: false
    const statusNone = makeRes()
    await routes.get('/api/cloud-handoff/status')!(
      makeUserReq('GET', '/api/cloud-handoff/status', 'u-none'),
      statusNone.res,
    )
    expect(statusNone.getStatus()).toBe(200)
    expect(statusNone.getJson()).toMatchObject({ ok: true, status: { connected: false } })

    dispose()
  })

  it('forwards mergeStrategy on /handoff and hydrateLocal on /pull and /resume-local', async () => {
    const seen: Array<{ method: string; params?: Record<string, unknown> }> = []
    let pushCalls = 0
    const { routes, dispose } = createRouteHarness({
      verifyDesktop: true,
      invokeCloudSync: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        seen.push({ method, params })
        if (method === 'xworkmate.sync.session.push') {
          pushCalls += 1
          if (pushCalls === 1) {
            throw Object.assign(new Error('sync_conflict: server revision is 4'), { statusCode: 409, errorCode: 'sync_conflict' })
          }
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: 'sess-fwd-1',
            revision: 5,
            lastSeq: 1,
            updatedAt: '2026-12-31T06:40:00Z',
          } as T
        }
        if (method === 'xworkmate.sync.session.pull') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: 'sess-fwd-1',
            title: 'Fwd',
            revision: 4,
            lastSeq: 1,
            updatedAt: '2026-12-31T06:39:00Z',
            truncated: false,
            metadata: {},
            events: [{ seq: 1, type: 'message', role: 'user', content: 'hi' }],
          } as T
        }
        throw new Error(`Unexpected RPC: ${method}`)
      },
    })

    const handoffRes = makeRes()
    await routes.get('/api/cloud-handoff/handoff')!(
      makeReq({
        method: 'POST',
        url: '/api/cloud-handoff/handoff',
        body: {
          sessionId: 'sess-fwd-1',
          mergeStrategy: 'pull-and-push',
          includeWorkspace: false,
          includeMemory: false,
          skipEnvPreflight: true,
        },
      }),
      handoffRes.res,
    )
    expect(handoffRes.getStatus()).toBe(200)
    expect(handoffRes.getJson()).toMatchObject({ ok: true, mergedFromCloud: true, record: { revision: 5 } })

    const pullRes = makeRes()
    await routes.get('/api/cloud-handoff/pull')!(
      makeReq({
        method: 'POST',
        url: '/api/cloud-handoff/pull',
        body: { sessionId: 'sess-fwd-1', full: true, hydrateLocal: false },
      }),
      pullRes.res,
    )
    expect(pullRes.getStatus()).toBe(200)
    expect(pullRes.getJson().materialized).toBeUndefined()

    const resumeRes = makeRes()
    await routes.get('/api/cloud-handoff/resume-local')!(
      makeReq({
        method: 'POST',
        url: '/api/cloud-handoff/resume-local',
        body: { sessionId: 'sess-fwd-1', hydrateLocal: false },
      }),
      resumeRes.res,
    )
    expect(resumeRes.getStatus()).toBe(200)
    expect(resumeRes.getJson().materialized).toBeUndefined()
    expect(seen.some((s) => s.method === 'xworkmate.sync.session.pull')).toBe(true)

    dispose()
  })

  it('enforces explicit config edition cloud-web on routes and returns 501 for planned cloud-agent-teams targetMode', async () => {
    delete process.env.XWORKMATE_RUNTIME_EDITION

    const routes = new Map<string, RouteHandler>()
    const webServer = {
      verifyDesktop: vi.fn(async () => true),
      register: (route: { kind: 'exact'; path: string; handler: RouteHandler }) => {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    }
    const ctx = new Context()
    const origGet = ctx.get.bind(ctx)
    ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) =>
      key === 'webServer' ? webServer : origGet(key as never)

    const account: SvcPlusAccountLike = {
      getCloudSyncStatus: () => ({
        enabled: true,
        edition: 'desktop',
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
        edition: 'desktop',
        bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
        memoryNamespace: 'tenant:tenant-alpha:user:user-alpha',
      }),
      invokeCloudSync: async <T,>() => ({ ok: true } as T),
    }

    const service = new CloudHandoffService(
      ctx,
      { edition: 'cloud-web' },
      { accountService: account, inMemoryOnly: true },
    )
    const dispose = applyCloudHandoffRoutes(ctx, { service })

    // Explicit config edition='cloud-web' rejects desktop-only requests without SSO symbol.
    const denied = makeRes()
    await routes.get('/api/cloud-handoff/status')!(
      makeReq({ method: 'GET', url: '/api/cloud-handoff/status', attachCloudSso: false }),
      denied.res,
    )
    expect(denied.getStatus()).toBe(403)

    // With SSO symbol, status reports cloud-web edition, distinct cloud-web defaults, and planned agentTeams capability.
    const okStatus = makeRes()
    await routes.get('/api/cloud-handoff/status')!(
      makeReq({ method: 'GET', url: '/api/cloud-handoff/status', attachCloudSso: true }),
      okStatus.res,
    )
    expect(okStatus.getStatus()).toBe(200)
    expect(okStatus.getJson()).toMatchObject({
      ok: true,
      status: {
        edition: 'cloud-web',
        defaultMode: 'pull',
        syncWorkspaceOnHandoff: false,
        syncMemoryOnHandoff: false,
        allowPushToCloud: false,
        allowOpenInLocalApp: true,
        desktopAppScheme: 'xworkmate://handoff',
        capabilities: {
          supportedTargetModes: ['cloud-relay'],
          agentTeams: {
            status: 'planned',
            pluginId: '@nanmicoder/dsh-agent-teams',
          },
        },
      },
    })

    // Standard push on default cloud-web config returns HTTP 403 push_disabled_on_edition.
    const pushBlocked = makeRes()
    await routes.get('/api/cloud-handoff/handoff')!(
      makeReq({
        method: 'POST',
        url: '/api/cloud-handoff/handoff',
        attachCloudSso: true,
        body: { sessionId: 'sess-cloud-blocked-1' },
      }),
      pushBlocked.res,
    )
    expect(pushBlocked.getStatus()).toBe(403)
    expect(pushBlocked.getJson()).toMatchObject({
      ok: false,
      errorCode: 'push_disabled_on_edition',
    })

    // Requesting targetMode='cloud-agent-teams' returns HTTP 501 target_mode_not_enabled.
    const notEnabled = makeRes()
    await routes.get('/api/cloud-handoff/handoff')!(
      makeReq({
        method: 'POST',
        url: '/api/cloud-handoff/handoff',
        attachCloudSso: true,
        body: {
          sessionId: 'sess-teams-1',
          targetMode: 'cloud-agent-teams',
          agentTeamContext: { scenarioId: 'sc-ops', teamId: 't-1' },
        },
      }),
      notEnabled.res,
    )
    expect(notEnabled.getStatus()).toBe(501)
    expect(notEnabled.getJson()).toMatchObject({
      ok: false,
      errorCode: 'target_mode_not_enabled',
    })

    dispose()
    await ctx.fiber.dispose()
  })
})
