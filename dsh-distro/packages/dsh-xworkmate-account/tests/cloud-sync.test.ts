import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  AccountsSvcPlusError,
  CLOUD_SSO_SESSION_SYMBOL,
  SvcPlusAccountService,
  SvcPlusCredentialStore,
  applyAccountRoutes,
  attachVerifiedCloudSsoSession,
  invokeManagedBridgeSync,
  resolveRpcEndpoint,
  type CloudSyncCapabilityState,
} from '../src/index.js'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function createSignedInService(options: {
  readonly bridgeToken?: string | null
  readonly bridgeServerUrl?: string | null
  readonly fetchFn: ReturnType<typeof vi.fn<typeof fetch>>
}) {
  const ctx = new Context()
  const sessionSecret = 'session_secret_cloud_sync_111'
  const bridgeSecret = options.bridgeToken === undefined ? 'bridge_secret_cloud_sync_999' : options.bridgeToken
  const bridgeUrl = options.bridgeServerUrl === undefined ? 'https://bridge.svc.plus' : options.bridgeServerUrl

  options.fetchFn
    .mockResolvedValueOnce(
      jsonResponse({
        token: sessionSecret,
        user: {
          id: 'user-sync-1',
          email: 'sync@svc.plus',
          name: 'Sync User',
          role: 'tenant',
          mfaEnabled: false,
        },
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        bridgeServerUrl: bridgeUrl,
        bridgeCredential: bridgeSecret ? { token: bridgeSecret } : null,
        sessionContext: {
          tenantId: 'tenant-sync-1',
          userId: 'user-sync-1',
          role: 'tenant',
          bridgeServerUrl: bridgeUrl,
        },
      }),
    )

  const store = new SvcPlusCredentialStore({ inMemoryOnly: true })
  const service = new SvcPlusAccountService(ctx, {}, { store, fetchFn: options.fetchFn })
  await service.login({ identifier: 'sync@svc.plus', password: 'password-secret' })
  return { ctx, service, sessionSecret, bridgeSecret }
}

function makeFakeReq(
  method: string,
  body?: unknown,
  host = '127.0.0.1:13000',
): IncomingMessage {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const stream = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage
  stream.method = method
  stream.headers = { host }
  return stream
}

function makeFakeRes() {
  const headers = new Map<string, string>()
  let rawBody = ''
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value)
    },
    end(chunk?: string) {
      rawBody = chunk ?? ''
    },
  } as unknown as ServerResponse
  return {
    res,
    getStatus: () => res.statusCode,
    getJson: () => JSON.parse(rawBody) as Record<string, unknown>,
    getRaw: () => rawBody,
  }
}

describe('dsh-xworkmate-account cloud sync RPC & host routes', () => {
  it('fails closed when signed out or missing BRIDGE_AUTH_TOKEN without calling fetch', async () => {
    const fetchSignedOut = vi.fn<typeof fetch>()
    const ctxSignedOut = new Context()
    const signedOutService = new SvcPlusAccountService(
      ctxSignedOut,
      {},
      { store: new SvcPlusCredentialStore({ inMemoryOnly: true }), fetchFn: fetchSignedOut },
    )

    expect(signedOutService.getCloudSyncStatus()).toMatchObject({
      enabled: false,
      tenantId: null,
      bridgeEndpointHost: null,
      lastSyncAtMs: null,
      lastError: null,
    })

    await expect(
      signedOutService.invokeCloudSync('xworkmate.sync.session.list'),
    ).rejects.toMatchObject({
      name: 'AccountsSvcPlusError',
      statusCode: 401,
      errorCode: 'bridge_disconnected',
    })
    expect(fetchSignedOut).not.toHaveBeenCalled()
    await ctxSignedOut.fiber.dispose()

    const fetchMissingToken = vi.fn<typeof fetch>()
    const { ctx, service } = await createSignedInService({
      bridgeToken: null,
      fetchFn: fetchMissingToken,
    })
    fetchMissingToken.mockClear()

    expect(service.getCloudSyncStatus().enabled).toBe(false)
    await expect(
      service.invokeCloudSync('xworkmate.sync.session.list'),
    ).rejects.toMatchObject({
      statusCode: 401,
      errorCode: 'bridge_disconnected',
    })
    expect(fetchMissingToken).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('rejects non-xworkmate.sync.* methods and forbids /acp-server or /gateway URLs', async () => {
    const fetchFn = vi.fn<typeof fetch>()
    const auth = {
      bridgeServerUrl: 'https://bridge.svc.plus',
      bridgeToken: 'tok_must_not_leak_abc',
    }

    for (const badMethod of ['acp.capabilities', 'session.prompt', 'xworkmate.sync.', 'xworkmate.env.', 'xworkmate.vault.', '']) {
      await expect(
        invokeManagedBridgeSync(auth, badMethod, {}, { fetchFn }),
      ).rejects.toMatchObject({
        statusCode: 400,
        errorCode: 'invalid_sync_method',
      })
    }
    expect(fetchFn).not.toHaveBeenCalled()

    fetchFn.mockResolvedValueOnce(jsonResponse({ jsonrpc: '2.0', id: 'env-1', result: { ok: true } }))
    await expect(
      invokeManagedBridgeSync(auth, 'xworkmate.env.diff.get', {}, { fetchFn }),
    ).resolves.toEqual({ ok: true })
    for (const method of [
      'xworkmate.env.desired.get',
      'xworkmate.env.desired.upsert',
      'xworkmate.env.reconcile.plan',
      'xworkmate.vault.token.exchange',
      'xworkmate.vault.secret.list',
      'xworkmate.vault.secret.put',
      'xworkmate.vault.secret.get',
      'xworkmate.vault.secret.delete',
    ]) {
      fetchFn.mockResolvedValueOnce(jsonResponse({ jsonrpc: '2.0', id: method, result: { ok: true } }))
      await expect(
        invokeManagedBridgeSync(auth, method, {}, { fetchFn }),
      ).resolves.toEqual({ ok: true })
    }
    expect(fetchFn).toHaveBeenCalledTimes(9)

    expect(resolveRpcEndpoint('https://bridge.svc.plus')).toBe('https://bridge.svc.plus/acp/rpc')
    expect(resolveRpcEndpoint('https://bridge.svc.plus/acp/rpc')).toBe('https://bridge.svc.plus/acp/rpc')
    expect(() => resolveRpcEndpoint('https://bridge.svc.plus/acp-server/v1')).toThrow(AccountsSvcPlusError)
    expect(() => resolveRpcEndpoint('https://bridge.svc.plus/gateway/rpc')).toThrow(AccountsSvcPlusError)
  })

  it('routes session.push/pull/list to /acp/rpc with Bearer auth, emits activity, and redacts token on HTTP 500', async () => {
    const fetchFn = vi.fn<typeof fetch>()
    const { ctx, service, bridgeSecret, sessionSecret } = await createSignedInService({ fetchFn })
    fetchFn.mockClear()

    const activities: CloudSyncCapabilityState[] = []
    ctx.on('svcplus-account/cloud-sync-activity', (state) => activities.push(state))

    fetchFn
      .mockResolvedValueOnce(jsonResponse({ jsonrpc: '2.0', id: '1', result: { revision: 2, sessionId: 'sess-1' } }))
      .mockResolvedValueOnce(jsonResponse({ jsonrpc: '2.0', id: '2', result: { sessionId: 'sess-1', revision: 2, events: [] } }))
      .mockResolvedValueOnce(jsonResponse({ jsonrpc: '2.0', id: '3', result: { sessions: [{ sessionId: 'sess-1', revision: 2, lastSeq: 4 }] } }))

    const pushed = await service.invokeCloudSync<{ revision: number }>(
      'xworkmate.sync.session.push',
      { sessionId: 'sess-1', events: [] },
    )
    expect(pushed).toEqual({ revision: 2, sessionId: 'sess-1' })

    const pulled = await service.invokeCloudSync<{ sessionId: string }>(
      'xworkmate.sync.session.pull',
      { sessionId: 'sess-1', afterSeq: 0 },
    )
    expect(pulled).toEqual({ sessionId: 'sess-1', revision: 2, events: [] })

    const listed = await service.invokeCloudSync<{ sessions: unknown[] }>(
      'xworkmate.sync.session.list',
      {},
    )
    expect(listed.sessions).toHaveLength(1)

    expect(fetchFn).toHaveBeenCalledTimes(3)
    for (const [url, init] of fetchFn.mock.calls as [string, RequestInit][]) {
      expect(url).toBe('https://bridge.svc.plus/acp/rpc')
      expect(init.method).toBe('POST')
      expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${bridgeSecret}`)
    }

    const status = service.getCloudSyncStatus()
    expect(status).toMatchObject({
      enabled: true,
      tenantId: 'tenant-sync-1',
      bridgeEndpointHost: 'bridge.svc.plus',
      lastError: null,
    })
    expect(status.lastSyncAtMs).toBeTypeOf('number')
    expect(activities).toHaveLength(3)

    // HTTP 500 error echoing the raw Bearer token must be redacted completely.
    fetchFn.mockResolvedValueOnce(
      new Response(
        `Internal error while validating Bearer ${bridgeSecret} (${bridgeSecret})`,
        { status: 500 },
      ),
    )
    let caughtError: unknown
    try {
      await service.invokeCloudSync('xworkmate.sync.session.list')
    } catch (err) {
      caughtError = err
    }
    expect(caughtError).toBeInstanceOf(AccountsSvcPlusError)
    const errMsg = (caughtError as AccountsSvcPlusError).message
    expect(errMsg).not.toContain(bridgeSecret!)
    expect(errMsg).toContain('[REDACTED]')

    const dump = JSON.stringify({
      status: service.getCloudSyncStatus(),
      serviceJson: service.toJSON(),
      activities,
      error: caughtError,
    })
    expect(dump).not.toContain(bridgeSecret!)
    expect(dump).not.toContain(sessionSecret)

    await ctx.fiber.dispose()
  })

  it('serves local host REST routes /api/xworkmate/sync/* without exposing tokens', async () => {
    const fetchFn = vi.fn<typeof fetch>()
    const { ctx, service, bridgeSecret, sessionSecret } = await createSignedInService({ fetchFn })
    fetchFn.mockClear()

    const handlers = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void> | void>()
    const fakeWebCtx = {
      webServer: {
        register: (route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }) => {
          handlers.set(route.path, route.handler)
          return () => handlers.delete(route.path)
        },
      },
    } as unknown as Context

    const dispose = applyAccountRoutes(fakeWebCtx, {
      service,
      verifyHost: async () => true,
    })

    // GET /api/xworkmate/sync/status
    const statusRes = makeFakeRes()
    await handlers.get('/api/xworkmate/sync/status')!(makeFakeReq('GET'), statusRes.res)
    expect(statusRes.getStatus()).toBe(200)
    expect(statusRes.getJson()).toMatchObject({
      ok: true,
      sync: { enabled: true, tenantId: 'tenant-sync-1', bridgeEndpointHost: 'bridge.svc.plus' },
      tenant: { authenticated: true, tenantId: 'tenant-sync-1' },
    })
    expect(statusRes.getRaw()).not.toContain(bridgeSecret!)
    expect(statusRes.getRaw()).not.toContain(sessionSecret)

    // GET /api/xworkmate/sync/sessions
    fetchFn.mockResolvedValueOnce(jsonResponse({ jsonrpc: '2.0', id: '1', result: { sessions: [] } }))
    const listRes = makeFakeRes()
    await handlers.get('/api/xworkmate/sync/sessions')!(makeFakeReq('GET'), listRes.res)
    expect(listRes.getStatus()).toBe(200)
    expect(listRes.getJson()).toEqual({ ok: true, result: { sessions: [] } })

    // POST /api/xworkmate/sync/sessions/push
    fetchFn.mockResolvedValueOnce(jsonResponse({ jsonrpc: '2.0', id: '2', result: { revision: 3 } }))
    const pushRes = makeFakeRes()
    await handlers.get('/api/xworkmate/sync/sessions/push')!(
      makeFakeReq('POST', { sessionId: 'sess-1', events: [] }),
      pushRes.res,
    )
    expect(pushRes.getStatus()).toBe(200)
    expect(pushRes.getJson()).toEqual({ ok: true, result: { revision: 3 } })

    // POST /api/xworkmate/sync/sessions/pull
    fetchFn.mockResolvedValueOnce(jsonResponse({ jsonrpc: '2.0', id: '3', result: { events: [] } }))
    const pullRes = makeFakeRes()
    await handlers.get('/api/xworkmate/sync/sessions/pull')!(
      makeFakeReq('POST', { sessionId: 'sess-1', afterSeq: 0 }),
      pullRes.res,
    )
    expect(pullRes.getStatus()).toBe(200)
    expect(pullRes.getJson()).toEqual({ ok: true, result: { events: [] } })

    dispose()
    await ctx.fiber.dispose()
  })

  it('returns projected authMode=cloud-sso state for verified Cloud-Web xc_session and 403 when missing/invalid', async () => {
    const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
    const prevSso = process.env.DSH_ACCOUNTS_SSO_ENABLED
    const prevBridge = process.env.XWORKMATE_BRIDGE_URL
    process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
    process.env.DSH_ACCOUNTS_SSO_ENABLED = 'true'
    process.env.XWORKMATE_BRIDGE_URL = 'https://xworkmate-cloud.svc.plus'

    const ctx = new Context()
    const service = new SvcPlusAccountService(
      ctx,
      {},
      { store: new SvcPlusCredentialStore({ inMemoryOnly: true }), fetchFn: vi.fn<typeof fetch>() },
    )
    const handlers = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void> | void>()
    const fakeWebCtx = {
      get: (key: string) =>
        key === 'webServer'
          ? {
              verifyDesktop: async () => false,
              register: (route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }) => {
                handlers.set(route.path, route.handler)
                return () => handlers.delete(route.path)
              },
            }
          : undefined,
    } as unknown as Context

    const dispose = applyAccountRoutes(fakeWebCtx, { service })
    try {
      // Unauthenticated request on cloud host fails closed with 401 (clear SSO re-auth prompt)
      const unauthReq = makeFakeReq('GET', undefined, 'xworkmate-cloud.svc.plus')
      const unauthRes = makeFakeRes()
      await handlers.get('/plugins/svcplus-account/state')!(unauthReq, unauthRes.res)
      expect(unauthRes.getStatus()).toBe(401)

      // Verified Cloud SSO session passes without 403 and returns authMode: 'cloud-sso'
      const ssoReq = makeFakeReq('GET', undefined, 'xworkmate-cloud.svc.plus')
      attachVerifiedCloudSsoSession(ssoReq, {
        authenticated: true,
        userId: 'u-cloud-99',
        tenantId: 'tenant-cloud-99',
        email: 'operator@svc.plus',
        name: 'Cloud Operator',
        role: 'operator',
        roles: ['operator'],
      })
      expect((ssoReq as unknown as Record<symbol, unknown>)[CLOUD_SSO_SESSION_SYMBOL]).toBeDefined()

      const ssoRes = makeFakeRes()
      await handlers.get('/plugins/svcplus-account/state')!(ssoReq, ssoRes.res)
      expect(ssoRes.getStatus()).toBe(200)
      const json = ssoRes.getJson() as { state: Record<string, unknown> }
      expect(json.state).toMatchObject({
        status: 'signed-in',
        authMode: 'cloud-sso',
        syncStatus: 'ready',
        tenantId: 'tenant-cloud-99',
        services: {
          bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
        },
        tokenConfigured: { session: true, bridge: true },
        user: {
          userId: 'u-cloud-99',
          email: 'operator@svc.plus',
          name: 'Cloud Operator',
          role: 'operator',
        },
      })
      expect(ssoRes.getRaw()).not.toContain('xc_session')
      expect(ssoRes.getRaw()).not.toContain('BRIDGE_AUTH_TOKEN')
    } finally {
      dispose()
      await ctx.fiber.dispose()
      if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
      else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
      if (prevSso === undefined) delete process.env.DSH_ACCOUNTS_SSO_ENABLED
      else process.env.DSH_ACCOUNTS_SSO_ENABLED = prevSso
      if (prevBridge === undefined) delete process.env.XWORKMATE_BRIDGE_URL
      else process.env.XWORKMATE_BRIDGE_URL = prevBridge
    }
  })

  it('resolves per-request Cloud-Web xc_session bridge auth for vault RPC, caches it, isolates users, and redacts secrets on error', async () => {
    const fetchFn = vi.fn<typeof fetch>()
    const ctx = new Context()
    const service = new SvcPlusAccountService(
      ctx,
      {},
      { store: new SvcPlusCredentialStore({ inMemoryOnly: true }), fetchFn },
    )

    const userACookie = 'xc_user_a_secret_cookie_123'
    const userBCookie = 'xc_user_b_secret_cookie_456'
    const userABridgeTok = 'bridge_tok_a_999'
    const userBBridgeTok = 'bridge_tok_b_888'
    const rawApiKey = 'nvapi-super-secret-value-xyz'

    fetchFn.mockImplementation(async (input, init) => {
      const url = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      if (url.endsWith('/api/auth/xworkmate/profile/sync')) {
        if (headers.cookie === `xc_session=${userACookie}`) {
          return jsonResponse({
            bridgeServerUrl: 'https://bridge-a.svc.plus',
            bridgeCredential: { token: userABridgeTok },
          })
        }
        if (headers.cookie === `xc_session=${userBCookie}`) {
          return jsonResponse({
            bridgeServerUrl: 'https://bridge-b.svc.plus',
            bridgeCredential: { token: userBBridgeTok },
          })
        }
        return new Response('unauthorized', { status: 401 })
      }
      if (url === 'https://bridge-a.svc.plus/acp/rpc') {
        expect(headers.authorization).toBe(`Bearer ${userABridgeTok}`)
        return jsonResponse({
          jsonrpc: '2.0',
          id: 'rpc-a',
          result: { ok: true, vaultPath: 'vault://kv/prod/users/t-a/u-a/cli#NVIDIA_API_KEY' },
        })
      }
      if (url === 'https://bridge-b.svc.plus/acp/rpc') {
        expect(headers.authorization).toBe(`Bearer ${userBBridgeTok}`)
        return new Response(`Upstream rejected ${rawApiKey} with token ${userBBridgeTok} cookie ${userBCookie}`, { status: 500 })
      }
      return new Response('unexpected', { status: 500 })
    })

    const reqA = makeFakeReq('POST', {}, 'xworkmate-cloud.svc.plus')
    reqA.headers.cookie = `xc_session=${userACookie}`
    attachVerifiedCloudSsoSession(reqA, {
      authenticated: true,
      userId: 'u-a',
      tenantId: 't-a',
      email: 'a@example.com',
      name: 'User A',
      role: 'tenant',
      roles: ['tenant'],
    })

    // First call hits profile/sync + bridge-a; second call reuses cached bridge auth for User A
    const putA1 = await service.invokeCloudSync<{ ok: boolean; vaultPath: string }>(
      'xworkmate.vault.secret.put',
      { env: 'prod', category: 'cli', key: 'NVIDIA_API_KEY', value: rawApiKey },
      { req: reqA },
    )
    expect(putA1.ok).toBe(true)
    await service.invokeCloudSync('xworkmate.vault.secret.list', { env: 'prod', category: 'cli' }, { req: reqA })
    const profileSyncCallsA = fetchFn.mock.calls.filter(([u]) => String(u).endsWith('/profile/sync')).length
    expect(profileSyncCallsA).toBe(1)

    // User B gets isolated credentials and secret values are redacted on error
    const reqB = makeFakeReq('POST', {}, 'xworkmate-cloud.svc.plus')
    reqB.headers.cookie = `xc_session=${userBCookie}`
    attachVerifiedCloudSsoSession(reqB, {
      authenticated: true,
      userId: 'u-b',
      tenantId: 't-b',
      email: 'b@example.com',
      name: 'User B',
      role: 'tenant',
      roles: ['tenant'],
    })
    let errB: unknown
    try {
      await service.invokeCloudSync(
        'xworkmate.vault.secret.put',
        { env: 'prod', category: 'cli', key: 'NVIDIA_API_KEY', value: rawApiKey },
        { req: reqB },
      )
    } catch (err) {
      errB = err
    }
    expect(errB).toBeInstanceOf(AccountsSvcPlusError)
    const msg = (errB as AccountsSvcPlusError).message
    expect(msg).not.toContain(rawApiKey)
    expect(msg).not.toContain(userBBridgeTok)
    expect(msg).not.toContain(userBCookie)
    expect(msg).toContain('[REDACTED]')

    // Desktop store remains untouched
    expect(service.getState().status).toBe('signed-out')
    expect(service.getManagedBridgeAuth()).toBeNull()

    await ctx.fiber.dispose()
  })
})
