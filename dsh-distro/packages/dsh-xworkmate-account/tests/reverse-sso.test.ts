import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import {
  applyReverseSsoMiddleware,
  buildLoginRedirectUrl,
  isIdentityAllowed,
  parseCookieValue,
  resolveReverseSsoConfig,
  type ReverseSsoConfig,
} from '../src/reverse-sso.js'

const BASE_CONFIG: ReverseSsoConfig = {
  enabled: true,
  accountsBaseUrl: 'https://accounts.svc.plus',
  loginUrl: 'https://xworkmate.svc.plus/login',
  publicUrl: 'https://xworkmate-remote-desktop.svc.plus',
  allowedEmails: [],
  allowedRoles: [],
  cacheTtlMs: 30_000,
  requestTimeoutMs: 5_000,
}

function createFakeCtx(opts?: {
  launchToken?: string
  port?: number
  admitted?: boolean
}) {
  let listener: ((req: IncomingMessage, res: ServerResponse, next: () => Promise<void> | void) => Promise<void>) | undefined
  const ctx = {
    on: vi.fn((event: string, fn: typeof listener) => {
      if (event === 'webserver/request') listener = fn
      return () => {}
    }),
    emit: vi.fn((event: string, baseUrl: string, entries: Array<{ url: string }>) => {
      if (event === 'webserver/entry-url' && opts?.launchToken) {
        entries.push({ url: `${baseUrl}?token=${opts.launchToken}` })
      }
    }),
    get: vi.fn((key: string) => {
      if (key === 'webServer') return { port: opts?.port ?? 3000 }
      if (key === 'connection') {
        return {
          authentication: {
            authenticate: () => (opts?.admitted ? { peer: { id: 'p1' } } : { rejection: 401 }),
          },
        }
      }
      return undefined
    }),
    logger: { warn: vi.fn() },
  }
  return {
    ctx: ctx as unknown as Parameters<typeof applyReverseSsoMiddleware>[0],
    dispatch: async (req: Partial<IncomingMessage>) => {
      let status = 0
      let headers: Record<string, string | string[]> = {}
      let body = ''
      const next = vi.fn(async () => {})
      const res = {
        writeHead: (code: number, h: Record<string, string | string[]>) => {
          status = code
          headers = h
        },
        end: (chunk?: string) => {
          if (chunk) body += chunk
        },
      } as unknown as ServerResponse
      if (!listener) throw new Error('listener not registered')
      await listener(req as IncomingMessage, res, next)
      return { status, headers, body, next }
    },
  }
}

describe('reverse-sso helpers', () => {
  it('parses xc_session cookie safely', () => {
    expect(parseCookieValue('a=1; xc_session=abc.def; b=2', 'xc_session')).toBe('abc.def')
    expect(parseCookieValue('a=1; b=2', 'xc_session')).toBeNull()
    expect(parseCookieValue(undefined, 'xc_session')).toBeNull()
  })

  it('builds redirect URL stripping token query param', () => {
    expect(
      buildLoginRedirectUrl(
        'https://xworkmate.svc.plus/login',
        'https://xworkmate-remote-desktop.svc.plus/',
        '/',
        new URLSearchParams('view=chat&token=secret'),
      ),
    ).toBe('https://xworkmate.svc.plus/login?redirect=https%3A%2F%2Fxworkmate-remote-desktop.svc.plus%2F%3Fview%3Dchat')
  })

  it('evaluates allowedEmails and allowedRoles allowlists', () => {
    expect(isIdentityAllowed(null, { allowedEmails: [], allowedRoles: [] })).toBe(true)
    expect(isIdentityAllowed({ email: 'a@b.com' }, { allowedEmails: ['a@b.com'], allowedRoles: [] })).toBe(true)
    expect(isIdentityAllowed({ email: 'x@b.com' }, { allowedEmails: ['a@b.com'], allowedRoles: [] })).toBe(false)
    expect(isIdentityAllowed({ roles: ['Admin'] }, { allowedEmails: [], allowedRoles: ['admin'] })).toBe(true)
  })

  it('stays disabled unless DSH_ACCOUNTS_SSO_ENABLED=true', () => {
    expect(resolveReverseSsoConfig({}).enabled).toBe(false)
    expect(resolveReverseSsoConfig({ DSH_ACCOUNTS_SSO_ENABLED: 'true' }).enabled).toBe(true)
  })
})

describe('applyReverseSsoMiddleware', () => {
  it('does not register listener when disabled', () => {
    const { ctx } = createFakeCtx()
    applyReverseSsoMiddleware(ctx, { config: { ...BASE_CONFIG, enabled: false } })
    expect((ctx as unknown as { on: ReturnType<typeof vi.fn> }).on).not.toHaveBeenCalled()
  })

  it('redirects unauthenticated browser without xc_session to login URL', async () => {
    const { ctx, dispatch } = createFakeCtx()
    applyReverseSsoMiddleware(ctx, { config: BASE_CONFIG })
    const res = await dispatch({ method: 'GET', url: '/', headers: { host: 'xworkmate-remote-desktop.svc.plus' } })
    expect(res.status).toBe(302)
    expect(res.headers.location).toBe(
      'https://xworkmate.svc.plus/login?redirect=https%3A%2F%2Fxworkmate-remote-desktop.svc.plus%2F',
    )
    expect(res.next).not.toHaveBeenCalled()
  })

  it('redirects when accounts.svc.plus rejects xc_session with 401', async () => {
    const { ctx, dispatch } = createFakeCtx()
    const fetchFn = vi.fn(async () => new Response('{}', { status: 401 }))
    applyReverseSsoMiddleware(ctx, { config: BASE_CONFIG, fetchFn: fetchFn as unknown as typeof fetch })
    const res = await dispatch({ method: 'GET', url: '/', headers: { cookie: 'xc_session=bad' } })
    expect(res.status).toBe(302)
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('returns 403 when email is not allowed by DSH_ACCOUNTS_SSO_ALLOWED_EMAILS', async () => {
    const { ctx, dispatch } = createFakeCtx()
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ user: { email: 'other@svc.plus' } }), { status: 200 }))
    applyReverseSsoMiddleware(ctx, {
      config: { ...BASE_CONFIG, allowedEmails: ['owner@svc.plus'] },
      fetchFn: fetchFn as unknown as typeof fetch,
    })
    const res = await dispatch({ method: 'GET', url: '/', headers: { cookie: 'xc_session=good' } })
    expect(res.status).toBe(403)
    expect(res.next).not.toHaveBeenCalled()
  })

  it('exchanges launchToken server-side, sets Secure cookie, returns 303 without leaking token', async () => {
    const secretLaunchToken = 'SECRET_LAUNCH_TOKEN_NEVER_EXPOSED_1234567890'
    const { ctx, dispatch } = createFakeCtx({ launchToken: secretLaunchToken, port: 3000, admitted: false })
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ user: { email: 'ok@svc.plus' } }), { status: 200 }))
    const exchangeLaunchToken = vi.fn(async () => ({
      status: 303,
      setCookies: ['dsh-auth-abc=val; Max-Age=86400; Path=/; HttpOnly; SameSite=Strict'],
    }))
    applyReverseSsoMiddleware(ctx, {
      config: BASE_CONFIG,
      fetchFn: fetchFn as unknown as typeof fetch,
      exchangeLaunchToken,
    })
    const res = await dispatch({
      method: 'GET',
      url: '/',
      headers: { host: 'xworkmate-remote-desktop.svc.plus', cookie: 'xc_session=valid_session_xyz' },
    })
    expect(res.status).toBe(303)
    expect(res.headers.location).toBe('/')
    expect(String(res.headers['set-cookie'])).toContain('; Secure')
    expect(JSON.stringify(res.headers)).not.toContain(secretLaunchToken)
    expect(res.body).not.toContain(secretLaunchToken)
    expect(exchangeLaunchToken).toHaveBeenCalledWith(expect.objectContaining({
      port: 3000,
      launchToken: secretLaunchToken,
      hostHeader: 'xworkmate-remote-desktop.svc.plus',
    }))
  })

  it('passes through directly when DSH peer is already admitted and caches session validation', async () => {
    const { ctx, dispatch } = createFakeCtx({ launchToken: 'tok', port: 3000, admitted: true })
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ user: { email: 'ok@svc.plus' } }), { status: 200 }))
    const exchangeLaunchToken = vi.fn()
    applyReverseSsoMiddleware(ctx, {
      config: BASE_CONFIG,
      fetchFn: fetchFn as unknown as typeof fetch,
      exchangeLaunchToken,
    })
    const r1 = await dispatch({ method: 'GET', url: '/', headers: { cookie: 'xc_session=cached' } })
    const r2 = await dispatch({ method: 'GET', url: '/', headers: { cookie: 'xc_session=cached' } })
    expect(r1.next).toHaveBeenCalledTimes(1)
    expect(r2.next).toHaveBeenCalledTimes(1)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(exchangeLaunchToken).not.toHaveBeenCalled()
  })
})
