import type { IncomingMessage } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import {
  CLOUD_SSO_SESSION_SYMBOL,
  createCloudWebAccountResolver,
} from '../src/cloud-web-bridge.js'

function makeReq(options: {
  readonly xcSession?: string
  readonly sso?: { authenticated: true; userId: string; tenantId: string; role?: string } | null
}): IncomingMessage {
  const req = {
    headers: options.xcSession ? { cookie: `other=1; xc_session=${options.xcSession}` } : {},
  } as unknown as IncomingMessage
  if (options.sso) {
    Object.defineProperty(req, CLOUD_SSO_SESSION_SYMBOL, {
      value: options.sso,
      enumerable: false,
      configurable: true,
    })
  }
  return req
}

describe('createCloudWebAccountResolver', () => {
  it('resolves xc_session via /api/auth/xworkmate/profile/sync, caches by sha256(cookie), and routes local cloud host to 127.0.0.1:8787/acp/rpc', async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = []
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      fetchCalls.push({ url, init })
      if (url === 'https://accounts.svc.plus/api/auth/xworkmate/profile/sync') {
        return new Response(
          JSON.stringify({
            bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
            bridgeToken: 'br_tok_secret_123456',
            sessionContext: {
              tenantId: 'svc-plus-xworkmate',
              userId: 'user-uuid-1',
              role: 'admin',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url === 'http://127.0.0.1:8787/acp/rpc') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: '1',
            result: { ok: true, tenantId: 'svc-plus-xworkmate', sessions: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    let nowMs = 1_000_000
    const resolver = createCloudWebAccountResolver({
      accountsBaseUrl: 'https://accounts.svc.plus',
      publicUrl: 'https://xworkmate-cloud.svc.plus',
      localBridgeUrl: '',
      fetchFn,
      cacheTtlMs: 60_000,
      now: () => nowMs,
    })

    const req = makeReq({
      xcSession: 'xc_cookie_value_abcdef',
      sso: { authenticated: true, userId: 'user-uuid-1', tenantId: 'svc-plus-xworkmate', role: 'admin' },
    })

    const first = await resolver(req)
    expect(first).not.toBeNull()
    expect(first!.userScopeKey).toBe('svc-plus-xworkmate:user-uuid-1')
    expect(first!.account.getCloudSyncStatus()).toMatchObject({
      enabled: true,
      edition: 'cloud-web',
      tenantId: 'svc-plus-xworkmate',
      bridgeEndpointHost: 'xworkmate-cloud.svc.plus',
    })

    // Second call within TTL hits cache (no extra /profile/sync request).
    nowMs += 10_000
    const second = await resolver(req)
    expect(second).not.toBeNull()
    expect(fetchCalls.filter((c) => c.url.includes('/profile/sync')).length).toBe(1)

    const result = await first!.account.invokeCloudSync<{ ok: boolean }>('xworkmate.sync.session.list', { limit: 10 })
    expect(result).toEqual({ ok: true, tenantId: 'svc-plus-xworkmate', sessions: [] })
    const rpcCall = fetchCalls.find((c) => c.url === 'http://127.0.0.1:8787/acp/rpc')
    expect(rpcCall).toBeDefined()
    expect((rpcCall!.init?.headers as Record<string, string>).authorization).toBe('Bearer br_tok_secret_123456')
  })

  it('fails closed when SSO symbol, xc_session, auth status, or bridgeToken is missing, or URL is insecure', async () => {
    const fetchFn = vi.fn(async () => new Response('unauthorized', { status: 401 })) as unknown as typeof fetch
    const resolver = createCloudWebAccountResolver({ fetchFn })

    expect(await resolver(makeReq({ xcSession: 'xc_abc', sso: null }))).toBeNull()
    expect(await resolver(makeReq({ sso: { authenticated: true, userId: 'u1', tenantId: 't1' } }))).toBeNull()
    expect(await resolver(makeReq({ xcSession: 'xc_abc', sso: { authenticated: true, userId: 'u1', tenantId: 't1' } }))).toBeNull()

    const missingTokenResolver = createCloudWebAccountResolver({
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ bridgeServerUrl: 'https://xworkmate-cloud.svc.plus' }), { status: 200 })) as unknown as typeof fetch,
    })
    expect(await missingTokenResolver(makeReq({ xcSession: 'xc_abc', sso: { authenticated: true, userId: 'u1', tenantId: 't1' } }))).toBeNull()

    const insecureResolver = createCloudWebAccountResolver({
      localBridgeUrl: '',
      publicUrl: 'https://xworkmate-cloud.svc.plus',
      fetchFn: vi.fn(async () => new Response(JSON.stringify({
        bridgeServerUrl: 'http://remote.example.com',
        bridgeToken: 'tok_insecure_123456',
      }), { status: 200 })) as unknown as typeof fetch,
    })
    expect(await insecureResolver(makeReq({ xcSession: 'xc_abc', sso: { authenticated: true, userId: 'u1', tenantId: 't1' } }))).toBeNull()
  })

  it('redacts bridgeToken and xc_session from bridge RPC error messages', async () => {
    const token = 'secret_bridge_token_xyz987'
    const cookie = 'secret_xc_session_xyz987'
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/profile/sync')) {
        return new Response(
          JSON.stringify({
            bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
            bridgeToken: token,
            tenantId: 'svc-plus-xworkmate',
            profile: { id: 'u-redact' },
          }),
          { status: 200 },
        )
      }
      return new Response(`Rejected ${token} and ${cookie}`, { status: 500 })
    }) as unknown as typeof fetch

    const resolver = createCloudWebAccountResolver({ fetchFn, localBridgeUrl: '' })
    const resolved = await resolver(makeReq({
      xcSession: cookie,
      sso: { authenticated: true, userId: 'u-redact', tenantId: 'svc-plus-xworkmate' },
    }))
    expect(resolved).not.toBeNull()
    await expect(
      resolved!.account.invokeCloudSync('xworkmate.sync.session.list', {}),
    ).rejects.toThrow(/\[REDACTED\]/)
    try {
      await resolved!.account.invokeCloudSync('xworkmate.sync.session.list', {})
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).not.toContain(token)
      expect(msg).not.toContain(cookie)
    }
  })
})
