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
  readonly adminEmails: readonly string[]
  readonly frameAncestors: readonly string[]
  readonly cacheTtlMs: number
  readonly requestTimeoutMs: number
}

export const CLOUD_SSO_SESSION_SYMBOL = Symbol.for('xworkmate.cloudSsoSession')

export interface CloudSsoVerifiedSession {
  readonly authenticated: true
  readonly userId: string | null
  readonly tenantId: string | null
  readonly email: string | null
  readonly name: string | null
  readonly role: XWorkmateRole
  readonly roles: readonly string[]
}

const verifiedCloudSsoSessions = new WeakMap<IncomingMessage, CloudSsoVerifiedSession>()

const CLOUD_SSO_ATTACH_PREFIXES = [
  '/plugins/svcplus-account',
  '/api/xworkmate/sync',
  '/api/profile-backup',
  '/api/cloud-handoff',
  '/api/env-sync',
  '/plugins/connectors',
  '/plugins/bridge-connector',
] as const

interface VerifiedSessionUser {
  readonly userId?: string
  readonly tenantId?: string
  readonly email?: string
  readonly name?: string
  readonly role?: string
  readonly roles?: readonly string[]
  readonly groups?: readonly string[]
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
const DEFAULT_FRAME_ANCESTORS = ["'self'", 'https://console.svc.plus', 'https://xworkmate.svc.plus'] as const
const DEFAULT_CACHE_TTL_MS = 30_000
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000

function parseFrameAncestors(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [...DEFAULT_FRAME_ANCESTORS]
  const parsed = raw
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  return parsed.length > 0 ? parsed : [...DEFAULT_FRAME_ANCESTORS]
}

export function applyFrameAncestorsHeaders(
  res: ServerResponse,
  frameAncestors: readonly string[] = DEFAULT_FRAME_ANCESTORS,
): string {
  const cspValue = `frame-ancestors ${frameAncestors.join(' ')}`
  if (!res.headersSent) {
    if (typeof res.setHeader === 'function') {
      res.setHeader('Content-Security-Policy', cspValue)
    }
    if (typeof res.removeHeader === 'function') {
      res.removeHeader('X-Frame-Options')
    }
  }
  return cspValue
}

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

  const adminEmails = parseCsvList(
    env.XWORKMATE_CLOUD_ADMIN_EMAILS ?? env.DSH_ACCOUNTS_SSO_ADMIN_EMAILS,
  )

  return {
    enabled,
    accountsBaseUrl,
    loginUrl,
    publicUrl,
    allowedEmails: parseCsvList(env.DSH_ACCOUNTS_SSO_ALLOWED_EMAILS),
    allowedRoles: parseCsvList(env.DSH_ACCOUNTS_SSO_ALLOWED_ROLES),
    adminEmails,
    frameAncestors: parseFrameAncestors(env.DSH_FRAME_ANCESTORS),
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

export type XWorkmateRole = 'admin' | 'operator' | 'tenant'

export const ADMIN_ONLY_ROUTE_PREFIXES = ['/litellm-panel'] as const

export function isTenantReadableLitellmUsageRoute(method: string | undefined, pathname: string): boolean {
  const normalizedMethod = (method ?? 'GET').toUpperCase()
  if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
    return false
  }
  return pathname === '/litellm-panel/usage'
}

export function isTenantPersonalVaultRoute(method: string | undefined, pathname: string): boolean {
  const normalizedMethod = (method ?? 'GET').toUpperCase()
  if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD' && normalizedMethod !== 'POST') {
    return false
  }
  return pathname === '/litellm-panel/vault'
}

const ADMIN_ROLE_TOKENS = new Set([
  'admin',
  'superadmin',
  'owner',
  'administrator',
  'platform-admin',
  'system-admin',
])

const OPERATOR_ROLE_TOKENS = new Set([
  'operator',
  'ops',
  'platform-operator',
])

export function normalizeUserRole(
  user: VerifiedSessionUser | null,
  adminEmails: readonly string[] = [],
): XWorkmateRole {
  if (!user) return 'tenant'
  if (adminEmails.length > 0) {
    const email = (user.email ?? '').trim().toLowerCase()
    if (email && adminEmails.includes(email)) {
      return 'admin'
    }
  }
  const candidates: string[] = []
  if (typeof user.role === 'string' && user.role.trim()) {
    candidates.push(user.role.trim().toLowerCase())
  }
  if (Array.isArray(user.roles)) {
    for (const role of user.roles) {
      if (typeof role === 'string' && role.trim()) {
        candidates.push(role.trim().toLowerCase())
      }
    }
  }
  if (Array.isArray(user.groups)) {
    for (const group of user.groups) {
      if (typeof group === 'string' && group.trim()) {
        candidates.push(group.trim().toLowerCase())
      }
    }
  }
  if (candidates.some((token) => ADMIN_ROLE_TOKENS.has(token))) {
    return 'admin'
  }
  if (candidates.some((token) => OPERATOR_ROLE_TOKENS.has(token))) {
    return 'operator'
  }
  return 'tenant'
}

export function isAdminOrOperatorRole(role: XWorkmateRole): boolean {
  return role === 'admin' || role === 'operator'
}

function isAdminOnlyPluginPath(pathname: string): boolean {
  return ADMIN_ONLY_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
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
  const rawId = typeof userObj.id === 'string' && userObj.id.trim()
    ? userObj.id.trim()
    : typeof userObj.uuid === 'string' && userObj.uuid.trim()
      ? userObj.uuid.trim()
      : undefined
  const rawTenantId = typeof userObj.tenantId === 'string' && userObj.tenantId.trim()
    ? userObj.tenantId.trim()
    : typeof record.tenantId === 'string' && record.tenantId.trim()
      ? record.tenantId.trim()
      : undefined
  const email = typeof userObj.email === 'string' ? userObj.email : undefined
  const name = typeof userObj.name === 'string' && userObj.name.trim()
    ? userObj.name.trim()
    : undefined
  const role = typeof userObj.role === 'string' ? userObj.role : undefined
  const roles = Array.isArray(userObj.roles)
    ? userObj.roles.filter((r): r is string => typeof r === 'string')
    : undefined
  const groups = Array.isArray(userObj.groups)
    ? userObj.groups.filter((g): g is string => typeof g === 'string')
    : undefined
  return { userId: rawId, tenantId: rawTenantId, email, name, role, roles, groups }
}

function toCloudSsoVerifiedSession(
  user: VerifiedSessionUser | null,
  adminEmails: readonly string[] = [],
): CloudSsoVerifiedSession {
  const role = normalizeUserRole(user, adminEmails)
  const roles = Array.isArray(user?.roles) && user.roles.length > 0
    ? [...user.roles]
    : user?.role
      ? [user.role]
      : [role]
  return {
    authenticated: true,
    userId: user?.userId ?? null,
    tenantId: user?.tenantId ?? user?.userId ?? null,
    email: user?.email ?? null,
    name: user?.name ?? null,
    role,
    roles,
  }
}

export function attachVerifiedCloudSsoSession(
  req: IncomingMessage,
  session: CloudSsoVerifiedSession,
): void {
  verifiedCloudSsoSessions.set(req, session)
  Object.defineProperty(req, CLOUD_SSO_SESSION_SYMBOL, {
    value: session,
    enumerable: false,
    configurable: true,
  })
}

export function getVerifiedCloudSsoSession(
  req: IncomingMessage,
): CloudSsoVerifiedSession | null {
  const fromMap = verifiedCloudSsoSessions.get(req)
  if (fromMap?.authenticated) {
    return fromMap
  }
  const fromSymbol = (req as unknown as Record<symbol, unknown>)[CLOUD_SSO_SESSION_SYMBOL] as
    | CloudSsoVerifiedSession
    | undefined
  if (fromSymbol && typeof fromSymbol === 'object' && fromSymbol.authenticated === true) {
    return fromSymbol
  }
  return null
}

function isCloudSsoAttachPath(pathname: string): boolean {
  return CLOUD_SSO_ATTACH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

function isCloudSsoVerificationActive(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    (env.DSH_ACCOUNTS_SSO_ENABLED ?? '').trim().toLowerCase() === 'true' ||
    (env.XWORKMATE_RUNTIME_EDITION ?? '').trim().toLowerCase() === 'cloud-web'
  )
}

async function verifyXcSessionDirect(
  xcSession: string,
  config: ReverseSsoConfig,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<VerifiedSessionUser | null> {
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
      return null
    }
    const payload = await response.json().catch(() => null)
    const user = extractUserFromSessionPayload(payload)
    if (!isIdentityAllowed(user, config)) {
      return null
    }
    return user
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Verifies either Desktop loopback host (via `webServer.verifyDesktop` / loopback Host)
 * OR a verified Cloud-Web `xc_session` SSO session when Cloud SSO / `cloud-web` edition is active.
 * Fails closed when invalid or missing.
 */
export async function verifyDesktopOrCloudSso(
  ctx: Context,
  req: IncomingMessage,
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>>
    readonly fetchFn?: typeof fetch
  },
): Promise<boolean> {
  const env = options?.env ?? process.env
  if (isCloudSsoVerificationActive(env)) {
    const existing = getVerifiedCloudSsoSession(req)
    if (existing?.authenticated) {
      return true
    }
    const xcSession = parseCookieValue(req.headers.cookie, 'xc_session')
    if (xcSession) {
      const config = resolveReverseSsoConfig(env)
      const user = await verifyXcSessionDirect(xcSession, config, options?.fetchFn)
      if (user) {
        attachVerifiedCloudSsoSession(req, toCloudSsoVerifiedSession(user, config.adminEmails))
        return true
      }
      return false
    }
  }

  const server = (ctx as unknown as { get?: (key: string) => unknown }).get?.('webServer') as
    | { verifyDesktop?: (r: IncomingMessage) => Promise<boolean> }
    | undefined
  if (server && typeof server.verifyDesktop === 'function') {
    return server.verifyDesktop(req)
  }
  const host = (req.headers.host ?? '').toLowerCase()
  return host.startsWith('127.0.0.1') || host.startsWith('localhost')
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

function redirectToLogin(res: ServerResponse, location: string, cspValue: string): void {
  res.writeHead(302, {
    location,
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': cspValue,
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
    const cspValue = applyFrameAncestorsHeaders(res, config.frameAncestors)
    const url = new URL(req.url ?? '/', 'http://dsh.invalid')

    // Role introspection endpoint for XWorkmate Cloud Web UI (never returns secrets/tokens).
    if (req.method === 'GET' && url.pathname === '/api/xworkmate/me') {
      const xcSession = parseCookieValue(req.headers.cookie, 'xc_session')
      if (!xcSession) {
        res.writeHead(401, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': cspValue,
        })
        res.end(JSON.stringify({ authenticated: false, role: 'tenant', roles: [], isAdminOrOperator: false }))
        return
      }
      const verified = await verifyXcSession(xcSession)
      if (!verified.valid) {
        res.writeHead(401, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': cspValue,
        })
        res.end(JSON.stringify({ authenticated: false, role: 'tenant', roles: [], isAdminOrOperator: false }))
        return
      }
      const role = normalizeUserRole(verified.user, config.adminEmails)
      const roles = Array.isArray(verified.user?.roles)
        ? verified.user.roles
        : verified.user?.role
          ? [verified.user.role]
          : [role]
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': cspValue,
      })
      res.end(JSON.stringify({
        authenticated: true,
        email: verified.user?.email ?? null,
        role,
        roles,
        isAdminOrOperator: isAdminOrOperatorRole(role),
      }))
      return
    }

    // Backend role guard for admin-only cloud-web plugins (dsh-litellm-panel).
    // Exception: authenticated GET /litellm-panel/usage is allowed for all signed-in roles (read-only personal usage card).
    if (isAdminOnlyPluginPath(url.pathname)) {
      const xcSession = parseCookieValue(req.headers.cookie, 'xc_session')
      if (!xcSession) {
        res.writeHead(401, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': cspValue,
        })
        res.end(JSON.stringify({ error: 'authentication_required' }))
        return
      }
      const verified = await verifyXcSession(xcSession)
      if (!verified.valid) {
        res.writeHead(401, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': cspValue,
        })
        res.end(JSON.stringify({ error: 'authentication_required' }))
        return
      }
      const role = normalizeUserRole(verified.user, config.adminEmails)
      if (isTenantReadableLitellmUsageRoute(req.method, url.pathname) || isTenantPersonalVaultRoute(req.method, url.pathname)) {
        // Attach verified non-sensitive tenant identity headers + SSO session for downstream handlers.
        req.headers['x-xworkmate-role'] = role
        if (verified.user?.email) {
          req.headers['x-xworkmate-user-email'] = verified.user.email
        }
        attachVerifiedCloudSsoSession(req, toCloudSsoVerifiedSession(verified.user, config.adminEmails))
        await next()
        return
      }
      if (!isAdminOrOperatorRole(role)) {
        res.writeHead(403, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': cspValue,
        })
        res.end(JSON.stringify({ error: 'admin_or_operator_role_required', role }))
        return
      }
      // Attach verified admin/operator identity onto the request so downstream loopback-guarded
      // plugins (e.g. dsh-litellm-panel) can trust reverse-SSO requests on cloud-web.
      req.headers['x-xworkmate-role'] = role
      if (verified.user?.email) {
        req.headers['x-xworkmate-user-email'] = verified.user.email
      }
      attachVerifiedCloudSsoSession(req, toCloudSsoVerifiedSession(verified.user, config.adminEmails))
      await next()
      return
    }

    // Attach verified Cloud SSO session onto plugin/sync host route requests when xc_session is present.
    if (isCloudSsoAttachPath(url.pathname)) {
      const xcSession = parseCookieValue(req.headers.cookie, 'xc_session')
      if (xcSession) {
        const verified = await verifyXcSession(xcSession)
        if (verified.valid && isIdentityAllowed(verified.user, config)) {
          attachVerifiedCloudSsoSession(req, toCloudSsoVerifiedSession(verified.user, config.adminEmails))
        }
      }
      await next()
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      await next()
      return
    }
    if (url.pathname !== '/' || url.searchParams.has('token') || url.searchParams.has('login')) {
      await next()
      return
    }

    const xcSession = parseCookieValue(req.headers.cookie, 'xc_session')
    if (!xcSession) {
      redirectToLogin(res, buildLoginRedirectUrl(config.loginUrl, config.publicUrl, url.pathname, url.searchParams), cspValue)
      return
    }

    const verified = await verifyXcSession(xcSession)
    if (!verified.valid) {
      redirectToLogin(res, buildLoginRedirectUrl(config.loginUrl, config.publicUrl, url.pathname, url.searchParams), cspValue)
      return
    }

    if (!isIdentityAllowed(verified.user, config)) {
      res.writeHead(403, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'content-security-policy': cspValue,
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
          'content-security-policy': cspValue,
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
