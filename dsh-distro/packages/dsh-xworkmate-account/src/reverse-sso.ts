import { createHash } from 'node:crypto'
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'

export interface ReverseSsoConfig {
  readonly enabled: boolean
  readonly accountsBaseUrl: string
  readonly loginUrl: string
  readonly publicUrl: string
  readonly allowedEmails: readonly string[]
  readonly allowedRoles: readonly string[]
  readonly cacheTtlMs: number
  readonly requestTimeoutMs: number
}

interface VerifiedSessionUser {
  readonly email?: string
  readonly role?: string
  readonly roles?: readonly string[]
}

interface CacheEntry {
  readonly expiresAt: number
  readonly valid: boolean
  readonly user: VerifiedSessionUser | null
}

interface EntryUrlItem {
  readonly label?: string
  readonly url?: string
  readonly open?: boolean
}

export interface ReverseSsoOptions {
  readonly config?: ReverseSsoConfig
  readonly fetchFn?: typeof fetch
  readonly getConnection?: () => unknown
  readonly getAuthService?: () => unknown
  readonly exchangeLaunchToken?: (params: {
    readonly port: number
    readonly launchToken: string
    readonly hostHeader?: string
    readonly userAgent?: string
    readonly cookieHeader?: string
  }) => Promise<{ status: number; setCookies: readonly string[] }>
  readonly now?: () => number
}

const DEFAULT_ACCOUNTS_BASE_URL = 'https://accounts.svc.plus'
const DEFAULT_LOGIN_URL = 'https://xworkmate.svc.plus/login'
const DEFAULT_PUBLIC_URL = 'https://xworkmate-remote-desktop.svc.plus'
const DEFAULT_CACHE_TTL_MS = 30_000
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0)
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

export function resolveReverseSsoConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReverseSsoConfig {
  const enabled = (env.DSH_ACCOUNTS_SSO_ENABLED ?? '').trim().toLowerCase() === 'true'
  const accountsBaseUrl = trimTrailingSlash(
    (env.DSH_ACCOUNTS_SSO_BASE_URL ?? '').trim() || DEFAULT_ACCOUNTS_BASE_URL,
  )
  const loginUrl = (env.DSH_ACCOUNTS_SSO_LOGIN_URL ?? '').trim() || DEFAULT_LOGIN_URL
  const publicUrl = trimTrailingSlash(
    (env.DSH_ACCOUNTS_SSO_PUBLIC_URL ?? '').trim()
      || (env.DSH_PUBLIC_URL ?? '').trim()
      || DEFAULT_PUBLIC_URL,
  )
  const parsedTtl = Number(env.DSH_ACCOUNTS_SSO_CACHE_TTL_MS ?? DEFAULT_CACHE_TTL_MS)
  const cacheTtlMs = Number.isFinite(parsedTtl) && parsedTtl >= 0
    ? parsedTtl
    : DEFAULT_CACHE_TTL_MS

  return {
    enabled,
    accountsBaseUrl,
    loginUrl,
    publicUrl,
    allowedEmails: parseCsvList(env.DSH_ACCOUNTS_SSO_ALLOWED_EMAILS),
    allowedRoles: parseCsvList(env.DSH_ACCOUNTS_SSO_ALLOWED_ROLES),
    cacheTtlMs,
    requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
  }
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const segment of cookieHeader.split(';')) {
    const eqIndex = segment.indexOf('=')
    if (eqIndex === -1) continue
    const key = segment.slice(0, eqIndex).trim()
    if (key === name) {
      const value = segment.slice(eqIndex + 1).trim()
      return value.length > 0 ? value : null
    }
  }
  return null
}

export function buildLoginRedirectUrl(
  loginUrl: string,
  publicUrl: string,
  pathname: string,
  searchParams: URLSearchParams,
): string {
  const cleanSearch = new URLSearchParams(searchParams)
  cleanSearch.delete('token')
  const qs = cleanSearch.toString()
  const returnTarget = `${trimTrailingSlash(publicUrl)}${pathname.startsWith('/') ? pathname : `/${pathname}`}${qs ? `?${qs}` : ''}`
  const target = new URL(loginUrl)
  target.searchParams.set('redirect', returnTarget)
  return target.toString()
}

export function isIdentityAllowed(
  user: VerifiedSessionUser | null,
  config: Pick<ReverseSsoConfig, 'allowedEmails' | 'allowedRoles'>,
): boolean {
  if (config.allowedEmails.length === 0 && config.allowedRoles.length === 0) {
    return true
  }
  if (!user) return false

  if (config.allowedEmails.length > 0) {
    const email = (user.email ?? '').trim().toLowerCase()
    if (email && config.allowedEmails.includes(email)) {
      return true
    }
  }

  if (config.allowedRoles.length > 0) {
    const userRoles = new Set<string>()
    if (typeof user.role === 'string' && user.role.trim()) {
      userRoles.add(user.role.trim().toLowerCase())
    }
    if (Array.isArray(user.roles)) {
      for (const role of user.roles) {
        if (typeof role === 'string' && role.trim()) {
          userRoles.add(role.trim().toLowerCase())
        }
      }
    }
    for (const allowed of config.allowedRoles) {
      if (userRoles.has(allowed)) return true
    }
  }

  return false
}

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function extractUserFromSessionPayload(payload: unknown): VerifiedSessionUser | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  const userObj = (record.user && typeof record.user === 'object'
    ? record.user
    : record) as Record<string, unknown>
  const email = typeof userObj.email === 'string' ? userObj.email : undefined
  const role = typeof userObj.role === 'string' ? userObj.role : undefined
  const roles = Array.isArray(userObj.roles)
    ? userObj.roles.filter((r): r is string => typeof r === 'string')
    : undefined
  return { email, role, roles }
}

function ensureSecureCookie(cookie: string, publicUrl: string): string {
  if (!publicUrl.toLowerCase().startsWith('https://')) return cookie
  if (/;\s*secure\b/i.test(cookie)) return cookie
  return `${cookie}; Secure`
}

function extractLaunchToken(ctx: Context): string | null {
  const entries: EntryUrlItem[] = []
  try {
    const emitter = ctx as unknown as {
      emit?: (event: string, ...args: unknown[]) => void
    }
    emitter.emit?.('webserver/entry-url', 'http://127.0.0.1/', entries)
  } catch {
    return null
  }
  for (const entry of entries) {
    if (typeof entry?.url !== 'string' || !entry.url) continue
    try {
      const parsed = new URL(entry.url)
      const token = parsed.searchParams.get('token')
      if (token && token.trim().length > 0) {
        return token.trim()
      }
    } catch {
      continue
    }
  }
  return null
}

function defaultExchangeLaunchToken(params: {
  readonly port: number
  readonly launchToken: string
  readonly hostHeader?: string
  readonly userAgent?: string
  readonly cookieHeader?: string
}): Promise<{ status: number; setCookies: readonly string[] }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {}
    if (params.hostHeader) headers.host = params.hostHeader
    if (params.userAgent) headers['user-agent'] = params.userAgent
    if (params.cookieHeader) headers.cookie = params.cookieHeader

    const req = http.request(
      {
        host: '127.0.0.1',
        port: params.port,
        method: 'GET',
        path: `/?token=${encodeURIComponent(params.launchToken)}`,
        headers,
        timeout: DEFAULT_REQUEST_TIMEOUT_MS,
      },
      (res) => {
        const rawSetCookie = res.headers['set-cookie']
        const setCookies = Array.isArray(rawSetCookie)
          ? rawSetCookie
          : typeof rawSetCookie === 'string'
            ? [rawSetCookie]
            : []
        res.resume()
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, setCookies })
        })
      },
    )
    req.on('timeout', () => {
      req.destroy(new Error('loopback token exchange timed out'))
    })
    req.on('error', reject)
    req.end()
  })
}

function redirectToLogin(res: ServerResponse, location: string): void {
  res.writeHead(302, {
    location,
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  res.end()
}

function hasAdmittedDshPeer(
  ctx: Context,
  req: IncomingMessage,
  getConnection?: () => unknown,
  getAuthService?: () => unknown,
): { admitted: boolean; reason: string } {
  try {
    let authSvc = getAuthService?.() as
      | { authenticate?: (r: unknown) => unknown }
      | undefined
    if (!authSvc) {
      let connection = getConnection?.() as
        | { authentication?: { authenticate?: (r: unknown) => unknown } }
        | undefined
      if (!connection) {
        const getSvc = (ctx as unknown as { get?: (key: string) => unknown }).get
        if (typeof getSvc === 'function') {
          connection = getSvc.call(ctx, 'connection') as typeof connection
        }
      }
      authSvc = connection?.authentication
    }
    if (!authSvc || typeof authSvc.authenticate !== 'function') {
      return { admitted: false, reason: 'no_auth_service' }
    }
    const facts = {
      headers: req.headers,
      url: req.url,
      method: req.method,
      socket: req.socket,
      signal: (req as { signal?: AbortSignal }).signal,
    }
    const admission = authSvc.authenticate(facts)
    if (admission && typeof admission === 'object' && 'peer' in admission && admission.peer) {
      return { admitted: true, reason: 'peer_ok' }
    }
    if (admission && typeof admission === 'object' && 'rejection' in admission) {
      return { admitted: false, reason: `rejected_${String((admission as { rejection: unknown }).rejection)}` }
    }
    return { admitted: false, reason: `unexpected_${typeof admission}` }
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 120) : 'unknown'
    return { admitted: false, reason: `threw_${err instanceof Error ? err.name : 'unknown'}:${msg}` }
  }
}

export function applyReverseSsoMiddleware(
  ctx: Context,
  options: ReverseSsoOptions = {},
): () => void {
  const config = options.config ?? resolveReverseSsoConfig()
  if (!config.enabled) {
    return () => {}
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch
  const exchangeFn = options.exchangeLaunchToken ?? defaultExchangeLaunchToken
  const nowFn = options.now ?? Date.now
  const cache = new Map<string, CacheEntry>()

  async function verifyXcSession(xcSession: string): Promise<CacheEntry> {
    const cacheKey = hashSessionToken(xcSession)
    const now = nowFn()
    const cached = cache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs)
    try {
      const response = await fetchFn(`${config.accountsBaseUrl}/api/auth/session`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          cookie: `xc_session=${xcSession}`,
        },
        signal: controller.signal,
      })
      if (response.status !== 200) {
        const entry: CacheEntry = {
          valid: false,
          user: null,
          expiresAt: now + Math.min(config.cacheTtlMs, 5_000),
        }
        if (config.cacheTtlMs > 0) cache.set(cacheKey, entry)
        return entry
      }
      const payload = await response.json().catch(() => null)
      const entry: CacheEntry = {
        valid: true,
        user: extractUserFromSessionPayload(payload),
        expiresAt: now + config.cacheTtlMs,
      }
      if (config.cacheTtlMs > 0) cache.set(cacheKey, entry)
      return entry
    } catch {
      return { valid: false, user: null, expiresAt: 0 }
    } finally {
      clearTimeout(timer)
    }
  }

  const listener = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => Promise<void> | void,
  ): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      await next()
      return
    }
    const url = new URL(req.url ?? '/', 'http://dsh.invalid')
    if (url.pathname !== '/' || url.searchParams.has('token') || url.searchParams.has('login')) {
      await next()
      return
    }

    const xcSession = parseCookieValue(req.headers.cookie, 'xc_session')
    if (!xcSession) {
      redirectToLogin(res, buildLoginRedirectUrl(config.loginUrl, config.publicUrl, url.pathname, url.searchParams))
      return
    }

    const verified = await verifyXcSession(xcSession)
    if (!verified.valid) {
      redirectToLogin(res, buildLoginRedirectUrl(config.loginUrl, config.publicUrl, url.pathname, url.searchParams))
      return
    }

    if (!isIdentityAllowed(verified.user, config)) {
      res.writeHead(403, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      res.end('Access denied for this XWorkmate host.')
      return
    }

    const peerCheck = hasAdmittedDshPeer(ctx, req, options.getConnection, options.getAuthService)
    if (peerCheck.admitted) {
      await next()
      return
    }
    if (req.headers.cookie?.includes('dsh-auth-')) {
      console.warn('[dsh-xworkmate-account] reverse SSO dsh-auth cookie not admitted:', peerCheck.reason)
    }
    if (req.method === 'HEAD') {
      await next()
      return
    }

    const launchToken = extractLaunchToken(ctx)
    const webServer = (ctx as unknown as { get?: (key: string) => unknown }).get?.('webServer') as
      | { port?: number }
      | undefined
    const port = typeof webServer?.port === 'number' && webServer.port > 0
      ? webServer.port
      : Number(process.env.DSH_PORT || 3000)

    if (!launchToken || !Number.isInteger(port) || port <= 0) {
      await next()
      return
    }

    try {
      const exchanged = await exchangeFn({
        port,
        launchToken,
        hostHeader: req.headers.host,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
        cookieHeader: req.headers.cookie,
      })
      if (exchanged.status === 303 && exchanged.setCookies.length > 0) {
        const secureCookies = exchanged.setCookies.map((c) => ensureSecureCookie(c, config.publicUrl))
        const redirectTarget = `${url.pathname}${url.search || ''}`
        res.writeHead(303, {
          location: redirectTarget,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'set-cookie': secureCookies.length === 1 ? secureCookies[0]! : secureCookies,
        })
        res.end()
        return
      }
      ctx.logger?.warn?.('dsh-xworkmate-account: reverse SSO loopback exchange returned unexpected status', {
        status: exchanged.status,
      })
    } catch {
      ctx.logger?.warn?.('dsh-xworkmate-account: reverse SSO loopback exchange failed')
    }

    await next()
  }

  const dispose = (ctx as unknown as {
    on?: (event: string, fn: typeof listener) => () => void
  }).on?.('webserver/request', listener)

  return () => {
    cache.clear()
    dispose?.()
  }
}
