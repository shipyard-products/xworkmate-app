import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import {
  CLOUD_SSO_SESSION_SYMBOL,
  applyReverseSsoMiddleware,
  buildLoginRedirectUrl,
  getVerifiedCloudSsoSession,
  isIdentityAllowed,
  normalizeUserRole,
  parseCookieValue,
  resolveReverseSsoConfig,
  verifyDesktopOrCloudSso,
  type ReverseSsoConfig,
} from '../src/reverse-sso.js'

const BASE_CONFIG: ReverseSsoConfig = {
  enabled: true,
  accountsBaseUrl: 'https://accounts.svc.plus',
  loginUrl: 'https://xworkmate.svc.plus/login',
  publicUrl: 'https://xworkmate-remote-desktop.svc.plus',
  allowedEmails: [],
  allowedRoles: [],
  adminEmails: [],
  frameAncestors: ["'self'", 'https://console.svc.plus', 'https://xworkmate.svc.plus'],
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
      const removedHeaders: string[] = []
      let body = ''
      const next = vi.fn(async () => {})
      const res = {
        headersSent: false,
        setHeader: (k: string, v: string | string[]) => {
          headers[k.toLowerCase()] = v
        },
        removeHeader: (k: string) => {
          removedHeaders.push(k.toLowerCase())
          delete headers[k.toLowerCase()]
        },
        writeHead: (code: number, h: Record<string, string | string[]>) => {
          status = code
          headers = { ...headers, ...h }
        },
        end: (chunk?: string) => {
          if (chunk) body += chunk
        },
      } as unknown as ServerResponse
      if (!listener) throw new Error('listener not registered')
      await listener(req as IncomingMessage, res, next)
      return { status, headers, removedHeaders, body, next }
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
    expect(resolveReverseSsoConfig({}).frameAncestors).toEqual([
      "'self'",
      'https://console.svc.plus',
      'https://xworkmate.svc.plus',
    ])
    expect(
      resolveReverseSsoConfig({ DSH_FRAME_ANCESTORS: "'self', https://console.svc.plus" }).frameAncestors,
    ).toEqual(["'self'", 'https://console.svc.plus'])
    expect(resolveReverseSsoConfig({}).adminEmails).toEqual([])
    expect(
      resolveReverseSsoConfig({ XWORKMATE_CLOUD_ADMIN_EMAILS: ' Owner@Svc.Plus , ops@svc.plus ' }).adminEmails,
    ).toEqual(['owner@svc.plus', 'ops@svc.plus'])
    expect(
      resolveReverseSsoConfig({ DSH_ACCOUNTS_SSO_ADMIN_EMAILS: 'legacy-env@svc.plus' }).adminEmails,
    ).toEqual(['legacy-env@svc.plus'])
  })

  it('normalizes user role strictly from role, roles, groups, and explicit adminEmails allowlist', () => {
    expect(normalizeUserRole({ role: 'user', groups: ['User', 'segment:quota:plus-20gb'] })).toBe('tenant')
    expect(normalizeUserRole({ role: 'user', groups: ['admin'] })).toBe('admin')
    expect(normalizeUserRole({ role: 'user', groups: ['Platform-Admin'] })).toBe('admin')
    expect(normalizeUserRole({ role: 'user', groups: ['System-Admin'] })).toBe('admin')
    expect(normalizeUserRole({ role: 'user', groups: ['Administrator'] })).toBe('admin')
    expect(normalizeUserRole({ role: 'user', groups: ['operator'] })).toBe('operator')
    expect(normalizeUserRole({ role: 'user', groups: ['platform-operator'] })).toBe('operator')
    // Allowlist matches case-insensitively and fails closed when unset or non-matching.
    expect(
      normalizeUserRole(
        { email: 'owner@svc.plus', role: 'user', groups: ['User'] },
        ['owner@svc.plus'],
      ),
    ).toBe('admin')
    expect(
      normalizeUserRole(
        { email: 'member@svc.plus', role: 'user', groups: ['User', 'segment:quota:plus-20gb'] },
        ['owner@svc.plus'],
      ),
    ).toBe('tenant')
    expect(
      normalizeUserRole({ email: 'owner@svc.plus', role: 'user' }, []),
    ).toBe('tenant')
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
    expect(res.headers['content-security-policy']).toBe(
      "frame-ancestors 'self' https://console.svc.plus https://xworkmate.svc.plus",
    )
    expect(res.removedHeaders).toContain('x-frame-options')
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
    expect(r1.headers['content-security-policy']).toBe(
      "frame-ancestors 'self' https://console.svc.plus https://xworkmate.svc.plus",
    )
    expect(r1.removedHeaders).toContain('x-frame-options')
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(exchangeLaunchToken).not.toHaveBeenCalled()
  })

  it('exposes /api/xworkmate/me with normalized role and guards admin-only plugin routes', async () => {
    const { ctx, dispatch } = createFakeCtx()
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const cookie = String((init?.headers as Record<string, string>)?.cookie ?? '')
      if (cookie.includes('admin')) {
        return new Response(JSON.stringify({ user: { email: 'admin@svc.plus', role: 'admin' } }), { status: 200 })
      }
      return new Response(JSON.stringify({ user: { email: 'member@svc.plus', role: 'user' } }), { status: 200 })
    })
    applyReverseSsoMiddleware(ctx, { config: BASE_CONFIG, fetchFn: fetchFn as unknown as typeof fetch })

    // Unauthenticated /api/xworkmate/me -> 401
    const meUnauth = await dispatch({ method: 'GET', url: '/api/xworkmate/me', headers: {} })
    expect(meUnauth.status).toBe(401)

    // Tenant /api/xworkmate/me -> 200 tenant
    const meTenant = await dispatch({ method: 'GET', url: '/api/xworkmate/me', headers: { cookie: 'xc_session=tenant_tok' } })
    expect(meTenant.status).toBe(200)
    expect(JSON.parse(meTenant.body)).toEqual({
      authenticated: true,
      email: 'member@svc.plus',
      role: 'tenant',
      roles: ['user'],
      isAdminOrOperator: false,
    })

    // Tenant calling admin-only plugin routes -> 403
    const litellmDenied = await dispatch({ method: 'GET', url: '/litellm-panel/state', headers: { cookie: 'xc_session=tenant_tok' } })
    expect(litellmDenied.status).toBe(403)
    expect(litellmDenied.next).not.toHaveBeenCalled()

    const litellmPostDenied = await dispatch({ method: 'POST', url: '/litellm-panel/usage', headers: { cookie: 'xc_session=tenant_tok' } })
    expect(litellmPostDenied.status).toBe(403)
    expect(litellmPostDenied.next).not.toHaveBeenCalled()

    // Unauthenticated GET /litellm-panel/usage -> 401
    const usageUnauth = await dispatch({ method: 'GET', url: '/litellm-panel/usage', headers: {} })
    expect(usageUnauth.status).toBe(401)

    // Tenant calling read-only GET /litellm-panel/usage -> allowed through with verified role headers
    const usageReq: Partial<IncomingMessage> = {
      method: 'GET',
      url: '/litellm-panel/usage',
      headers: { cookie: 'xc_session=tenant_tok' },
    }
    const usageOk = await dispatch(usageReq)
    expect(usageOk.next).toHaveBeenCalledTimes(1)
    expect(usageReq.headers?.['x-xworkmate-role']).toBe('tenant')
    expect(usageReq.headers?.['x-xworkmate-user-email']).toBe('member@svc.plus')

    // Admin calling admin-only plugin routes -> allowed through with verified headers & Cloud SSO symbol
    const adminLitellmReq: Partial<IncomingMessage> = {
      method: 'GET',
      url: '/litellm-panel/state',
      headers: { cookie: 'xc_session=admin_tok' },
    }
    const litellmOk = await dispatch(adminLitellmReq)
    expect(litellmOk.next).toHaveBeenCalledTimes(1)
    expect(adminLitellmReq.headers?.['x-xworkmate-role']).toBe('admin')
    expect(adminLitellmReq.headers?.['x-xworkmate-user-email']).toBe('admin@svc.plus')
    const adminSso = (adminLitellmReq as Record<symbol, { authenticated?: boolean; role?: string }>)[Symbol.for('xworkmate.cloudSsoSession')]
    expect(adminSso?.authenticated).toBe(true)
    expect(adminSso?.role).toBe('admin')
  })

  it('recognizes groups and XWORKMATE_CLOUD_ADMIN_EMAILS without elevating regular tenant users', async () => {
    const { ctx, dispatch } = createFakeCtx()
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const cookie = String((init?.headers as Record<string, string>)?.cookie ?? '')
      if (cookie.includes('group_admin')) {
        return new Response(JSON.stringify({ user: { email: 'ga@svc.plus', role: 'user', groups: ['platform-admin'] } }), { status: 200 })
      }
      if (cookie.includes('group_ops')) {
        return new Response(JSON.stringify({ user: { email: 'ops@svc.plus', role: 'user', groups: ['operator'] } }), { status: 200 })
      }
      if (cookie.includes('allowlisted')) {
        return new Response(JSON.stringify({ user: { email: 'designated@svc.plus', role: 'user', groups: ['User'] } }), { status: 200 })
      }
      return new Response(JSON.stringify({ user: { email: 'plain@svc.plus', role: 'user', groups: ['User', 'segment:quota:plus-20gb'] } }), { status: 200 })
    })
    applyReverseSsoMiddleware(ctx, {
      config: { ...BASE_CONFIG, adminEmails: ['designated@svc.plus'] },
      fetchFn: fetchFn as unknown as typeof fetch,
    })

    // Regular user with segment group MUST remain tenant and get 403 on config routes.
    const plainMe = await dispatch({ method: 'GET', url: '/api/xworkmate/me', headers: { cookie: 'xc_session=plain_tok' } })
    expect(JSON.parse(plainMe.body)).toMatchObject({ role: 'tenant', isAdminOrOperator: false })
    const plainState = await dispatch({ method: 'GET', url: '/litellm-panel/state', headers: { cookie: 'xc_session=plain_tok' } })
    expect(plainState.status).toBe(403)
    const plainRoot = await dispatch({ method: 'GET', url: '/litellm-panel', headers: { cookie: 'xc_session=plain_tok' } })
    expect(plainRoot.status).toBe(403)

    // Regular tenant IS allowed to call their own scoped personal Vault route (/litellm-panel/vault)
    // and receives a verified CloudSsoVerifiedSession.
    const vaultReq = { method: 'POST', url: '/litellm-panel/vault', headers: { cookie: 'xc_session=plain_tok' } } as unknown as IncomingMessage
    const plainVault = await dispatch(vaultReq)
    expect(plainVault.next).toHaveBeenCalledTimes(1)
    expect(getVerifiedCloudSsoSession(vaultReq)).toMatchObject({
      authenticated: true,
      role: 'tenant',
    })
    const unauthVault = await dispatch({ method: 'POST', url: '/litellm-panel/vault', headers: {} })
    expect(unauthVault.status).toBe(401)

    // Group-based admin / operator and explicit adminEmails allowlist pass.
    const gaState = await dispatch({ method: 'GET', url: '/litellm-panel/state', headers: { cookie: 'xc_session=group_admin_tok' } })
    expect(gaState.next).toHaveBeenCalledTimes(1)
    const opsState = await dispatch({ method: 'GET', url: '/litellm-panel/state', headers: { cookie: 'xc_session=group_ops_tok' } })
    expect(opsState.next).toHaveBeenCalledTimes(1)
    const allowMe = await dispatch({ method: 'GET', url: '/api/xworkmate/me', headers: { cookie: 'xc_session=allowlisted_tok' } })
    expect(JSON.parse(allowMe.body)).toMatchObject({ role: 'admin', isAdminOrOperator: true })
    const allowState = await dispatch({ method: 'GET', url: '/litellm-panel/state', headers: { cookie: 'xc_session=allowlisted_tok' } })
    expect(allowState.next).toHaveBeenCalledTimes(1)
  })

  it('attaches verified Cloud SSO session onto plugin/sync host routes and verifies via verifyDesktopOrCloudSso', async () => {
    const { ctx, dispatch } = createFakeCtx()
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const cookie = String((init?.headers as Record<string, string>)?.cookie ?? '')
      if (cookie.includes('valid_cloud_tok')) {
        return new Response(
          JSON.stringify({
            user: {
              id: 'u-cloud-1',
              tenantId: 'tenant-cloud-1',
              email: 'cloud@svc.plus',
              name: 'Cloud User',
              role: 'operator',
            },
          }),
          { status: 200 },
        )
      }
      return new Response('{}', { status: 401 })
    })
    applyReverseSsoMiddleware(ctx, { config: BASE_CONFIG, fetchFn: fetchFn as unknown as typeof fetch })

    for (const path of [
      '/plugins/svcplus-account/state',
      '/api/xworkmate/sync/status',
      '/api/profile-backup/v1/status',
      '/plugins/connectors/state',
      '/plugins/bridge-connector/state',
    ]) {
      const req = {
        method: 'GET',
        url: path,
        headers: { host: 'xworkmate-cloud.svc.plus', cookie: 'xc_session=valid_cloud_tok' },
      } as unknown as IncomingMessage
      const out = await dispatch(req)
      expect(out.next).toHaveBeenCalledTimes(1)
      const session = getVerifiedCloudSsoSession(req)
      expect(session).toEqual({
        authenticated: true,
        userId: 'u-cloud-1',
        tenantId: 'tenant-cloud-1',
        email: 'cloud@svc.plus',
        name: 'Cloud User',
        role: 'operator',
        roles: ['operator'],
      })
      expect((req as unknown as Record<symbol, unknown>)[CLOUD_SSO_SESSION_SYMBOL]).toEqual(session)
      expect(
        await verifyDesktopOrCloudSso(ctx, req, {
          env: { XWORKMATE_RUNTIME_EDITION: 'cloud-web' },
          fetchFn: fetchFn as unknown as typeof fetch,
        }),
      ).toBe(true)
    }

    // Invalid or missing cookie fails closed on non-loopback host
    const unauthReq = {
      method: 'GET',
      url: '/plugins/svcplus-account/state',
      headers: { host: 'xworkmate-cloud.svc.plus' },
    } as unknown as IncomingMessage
    expect(
      await verifyDesktopOrCloudSso(ctx, unauthReq, {
        env: { XWORKMATE_RUNTIME_EDITION: 'cloud-web' },
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).toBe(false)

    const badCookieReq = {
      method: 'GET',
      url: '/plugins/svcplus-account/state',
      headers: { host: 'xworkmate-cloud.svc.plus', cookie: 'xc_session=bad_tok' },
    } as unknown as IncomingMessage
    expect(
      await verifyDesktopOrCloudSso(ctx, badCookieReq, {
        env: { XWORKMATE_RUNTIME_EDITION: 'cloud-web' },
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).toBe(false)
  })
})
