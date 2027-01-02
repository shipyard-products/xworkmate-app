import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_WORKSPACES_ROOT = '/mnt/xworkmate'
export const DEFAULT_MAX_WORKSPACES_PER_TENANT = 5
export const DEFAULT_MAX_STORAGE_MB_PER_TENANT = 2048

export const DESKTOP_EDITION_MODE = 'cloud-workspace-sync'
export const CLOUD_WEB_EDITION_MODE = 'enforced-tenant-root'
export const CLOUD_SSO_SESSION_SYMBOL = Symbol.for('xworkmate.cloudSsoSession')

const DEFAULT_ACCOUNTS_BASE_URL = 'https://accounts.svc.plus'
const DEFAULT_SSO_CACHE_TTL_MS = 30_000
const DEFAULT_SSO_TIMEOUT_MS = 5_000
const ssoSessionCache = new Map()

function resolveRealOrLexical(targetPath) {
  let current = path.resolve(String(targetPath || ''))
  const missingParts = []
  for (let i = 0; i < 64; i++) {
    try {
      if (fs.existsSync(current)) {
        const real = fs.realpathSync.native(current)
        return missingParts.length > 0 ? path.join(real, ...missingParts.reverse()) : real
      }
    } catch {
      return path.resolve(String(targetPath || ''))
    }
    const parent = path.dirname(current)
    if (parent === current) break
    missingParts.push(path.basename(current))
    current = parent
  }
  return path.resolve(String(targetPath || ''))
}

export function sanitizeTenantId(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('invalid tenant_id')
  }
  return cleaned
}

export function sanitizeAccountId(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('invalid account_id')
  }
  return cleaned
}

export function resolveEditionMode(ctxOrEdition, env = process.env) {
  const svcCtx = typeof ctxOrEdition === 'object' && ctxOrEdition !== null
    ? readSvcPlusTenantContext(ctxOrEdition)
    : null
  const rawEdition = typeof ctxOrEdition === 'string'
    ? ctxOrEdition
    : svcCtx?.edition || env.XWORKMATE_RUNTIME_EDITION || 'desktop'
  return String(rawEdition).trim().toLowerCase() === 'cloud-web'
    ? CLOUD_WEB_EDITION_MODE
    : DESKTOP_EDITION_MODE
}

export function readSvcPlusTenantContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return null
  try {
    const svc = typeof ctx.get === 'function' ? ctx.get('svcplusAccount') : ctx.svcplusAccount
    if (svc && typeof svc.getTenantSessionContext === 'function') {
      const snap = svc.getTenantSessionContext()
      if (snap && snap.authenticated === true) return snap
    }
  } catch {
    return null
  }
  return null
}

function readVerifiedCloudSsoFromReq(req) {
  if (!req || typeof req !== 'object') return null
  const snap = req[CLOUD_SSO_SESSION_SYMBOL]
  if (snap && typeof snap === 'object' && snap.authenticated === true) {
    return snap
  }
  return null
}

function parseCookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return null
  for (const segment of cookieHeader.split(';')) {
    const eqIdx = segment.indexOf('=')
    if (eqIdx === -1) continue
    if (segment.slice(0, eqIdx).trim() === name) {
      const value = segment.slice(eqIdx + 1).trim()
      return value.length > 0 ? value : null
    }
  }
  return null
}

function extractUserFromSessionPayload(payload) {
  if (!payload || typeof payload !== 'object') return null
  const record = payload
  const userObj = record.user && typeof record.user === 'object' ? record.user : record
  const rawId = typeof userObj.id === 'string' && userObj.id.trim()
    ? userObj.id.trim()
    : typeof userObj.uuid === 'string' && userObj.uuid.trim()
      ? userObj.uuid.trim()
      : null
  const rawTenantId = typeof userObj.tenantId === 'string' && userObj.tenantId.trim()
    ? userObj.tenantId.trim()
    : typeof record.tenantId === 'string' && record.tenantId.trim()
      ? record.tenantId.trim()
      : null
  const email = typeof userObj.email === 'string' && userObj.email.trim() ? userObj.email.trim() : null
  const userId = rawId || email || null
  const tenantId = rawTenantId || rawId || email || null
  if (!tenantId && !userId) return null
  return {
    authenticated: true,
    tenantId,
    userId: userId || tenantId,
    email,
    edition: 'cloud-web',
  }
}

async function verifyXcSessionCookie(xcSession, env = process.env, options = {}) {
  const fetchFn = options.fetchFn || globalThis.fetch
  if (typeof fetchFn !== 'function') return null
  const nowFn = options.now || Date.now
  const now = nowFn()
  const baseUrl = String(env.DSH_ACCOUNTS_SSO_BASE_URL || DEFAULT_ACCOUNTS_BASE_URL).trim().replace(/\/+$/, '')
  const parsedTtl = Number(env.DSH_ACCOUNTS_SSO_CACHE_TTL_MS ?? DEFAULT_SSO_CACHE_TTL_MS)
  const ttlMs = Number.isFinite(parsedTtl) && parsedTtl >= 0 ? parsedTtl : DEFAULT_SSO_CACHE_TTL_MS
  const cacheKey = createHash('sha256').update(`${baseUrl}\0${xcSession}`).digest('hex')
  const cached = ssoSessionCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    return cached.session
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DEFAULT_SSO_TIMEOUT_MS)
  try {
    const res = await fetchFn(`${baseUrl}/api/auth/session`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        cookie: `xc_session=${xcSession}`,
      },
      signal: controller.signal,
    })
    if (res.status !== 200) {
      if (ttlMs > 0) ssoSessionCache.set(cacheKey, { session: null, expiresAt: now + Math.min(ttlMs, 5_000) })
      return null
    }
    const payload = await res.json().catch(() => null)
    const session = extractUserFromSessionPayload(payload)
    if (ttlMs > 0) ssoSessionCache.set(cacheKey, { session, expiresAt: now + ttlMs })
    return session
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function resolveTenantAccountRoot(tenantId, accountId, env = process.env) {
  const safeTenant = sanitizeTenantId(tenantId)
  const safeAccount = sanitizeAccountId(accountId)
  const baseRoot = path.resolve((env.XWORKMATE_WORKSPACES_ROOT || DEFAULT_WORKSPACES_ROOT).trim())
  return path.join(baseRoot, 'tenants', safeTenant, safeAccount)
}

export function resolveTenantAccountDirs(tenantId, accountId, env = process.env) {
  const root = resolveTenantAccountRoot(tenantId, accountId, env)
  const workspaces = path.join(root, 'workspaces')
  return {
    root,
    workspaces,
    defaultWorkspace: path.join(workspaces, 'default'),
    teams: path.join(root, 'teams'),
    scenarios: path.join(root, 'scenarios'),
  }
}

/**
 * Creates a strict per-tenant/per-account storage scope descriptor used by
 * `WorkspaceRegistry`, `TeamBoardStore`, and `ScenarioCatalogStore`.
 * Returns null when the session has no authenticated tenant/account identity.
 */
export function createTenantScopeFromSession(session, env = process.env) {
  if (!session || !session.authenticated || !session.tenantId) return null
  const safeTenant = sanitizeTenantId(session.tenantId)
  const safeAccount = sanitizeAccountId(session.accountId || session.tenantId)
  const enforceRoot = session.mode === CLOUD_WEB_EDITION_MODE && !session.allowArbitraryLocalPaths
  const dirs = resolveTenantAccountDirs(safeTenant, safeAccount, env)
  return {
    tenantId: safeTenant,
    accountId: safeAccount,
    scopeKey: `${safeTenant}/${safeAccount}`,
    mode: session.mode,
    enforceRoot,
    root: enforceRoot ? dirs.root : null,
    workspacesRoot: enforceRoot ? dirs.workspaces : null,
    defaultWorkspaceDir: enforceRoot ? dirs.defaultWorkspace : null,
    teamsRoot: enforceRoot ? dirs.teams : null,
    scenariosRoot: enforceRoot ? dirs.scenarios : null,
  }
}

/**
 * Throws a 403 cross_tenant_forbidden error if a caller explicitly passes a
 * tenantId or accountId that conflicts with the authenticated session scope.
 */
export function assertCrossTenantAccess(session, requestedTenantId, requestedAccountId) {
  if (!session || !session.authenticated || !session.tenantId) return
  if (requestedTenantId !== undefined && requestedTenantId !== null && String(requestedTenantId).trim() !== '') {
    const reqTenant = sanitizeTenantId(requestedTenantId)
    if (reqTenant !== session.tenantId) {
      const err = new Error(`cross_tenant_forbidden: requested tenant "${reqTenant}" does not match session tenant`)
      err.statusCode = 403
      err.code = 'cross_tenant_forbidden'
      throw err
    }
  }
  if (requestedAccountId !== undefined && requestedAccountId !== null && String(requestedAccountId).trim() !== '') {
    const reqAccount = sanitizeAccountId(requestedAccountId)
    const sessionAccount = session.accountId || session.tenantId
    if (reqAccount !== sessionAccount) {
      const err = new Error(`cross_tenant_forbidden: requested account "${reqAccount}" does not match session account`)
      err.statusCode = 403
      err.code = 'cross_tenant_forbidden'
      throw err
    }
  }
}

const ADMIN_ROLE_NAMES = new Set(['admin', 'superadmin', 'owner', 'operator', 'ops'])

function isAdminOrOperatorContext(src) {
  if (!src || typeof src !== 'object') return false
  if (src.isAdminOrOperator === true) return true
  if (typeof src.role === 'string' && ADMIN_ROLE_NAMES.has(src.role.trim().toLowerCase())) return true
  if (Array.isArray(src.roles)) {
    return src.roles.some((r) => typeof r === 'string' && ADMIN_ROLE_NAMES.has(r.trim().toLowerCase()))
  }
  return false
}

function buildSessionSnapshot({ mode, authenticated, rawTenant, rawAccount, bridgeServerUrl, isAdminOrOperator = false, env }) {
  const tenantId = rawTenant ? sanitizeTenantId(rawTenant) : null
  const accountId = rawAccount ? sanitizeAccountId(rawAccount) : tenantId
  const scopeKey = tenantId && accountId ? `${tenantId}/${accountId}` : null
  const dirs = mode === CLOUD_WEB_EDITION_MODE && tenantId && accountId
    ? resolveTenantAccountDirs(tenantId, accountId, env)
    : null

  if (mode === DESKTOP_EDITION_MODE) {
    return {
      mode,
      allowArbitraryLocalPaths: true,
      authenticated: Boolean(authenticated),
      isAdminOrOperator: Boolean(isAdminOrOperator),
      tenantId,
      accountId,
      scopeKey,
      bridgeServerUrl: bridgeServerUrl || null,
      remoteWorkspacePrefix: tenantId ? `tenants/${tenantId}/workspaces` : null,
      accountRemotePrefix: scopeKey ? `tenants/${scopeKey}/workspaces` : null,
      enforcedTenantRoot: null,
      accountRoot: null,
      accountWorkspacesRoot: null,
      accountTeamsRoot: null,
      accountScenariosRoot: null,
    }
  }

  return {
    mode,
    allowArbitraryLocalPaths: false,
    authenticated: Boolean(authenticated),
    isAdminOrOperator: Boolean(isAdminOrOperator),
    tenantId,
    accountId,
    scopeKey,
    bridgeServerUrl: bridgeServerUrl || null,
    remoteWorkspacePrefix: tenantId ? `tenants/${tenantId}/workspaces` : null,
    accountRemotePrefix: scopeKey ? `tenants/${scopeKey}/workspaces` : null,
    enforcedTenantRoot: tenantId ? resolveTenantWorkspaceRoot(tenantId, env) : null,
    accountRoot: dirs ? dirs.root : null,
    accountWorkspacesRoot: dirs ? dirs.workspaces : null,
    accountTeamsRoot: dirs ? dirs.teams : null,
    accountScenariosRoot: dirs ? dirs.scenarios : null,
  }
}

/**
 * Resolves the active workspace policy for either Desktop (`cloud-workspace-sync`)
 * or Cloud Web (`enforced-tenant-root`).
 * - On Desktop: never blocks opening arbitrary local directories; when signed in,
 *   attaches a remote cloud-workspace mapping (`remoteWorkspacePrefix` + `bridgeServerUrl`).
 * - On Cloud Web: strictly confines tenant workspace roots under `$XWORKMATE_WORKSPACES_ROOT/tenants/<id>/workspaces`
 *   and account-scoped roots under `$XWORKMATE_WORKSPACES_ROOT/tenants/<tenantId>/<accountId>/{workspaces,teams,scenarios}`.
 */
export function resolveActiveWorkspaceSession(ctx, env = process.env) {
  const accountCtx = readSvcPlusTenantContext(ctx)
  const mode = resolveEditionMode(accountCtx?.edition || env.XWORKMATE_RUNTIME_EDITION || 'desktop', env)
  const envTenant = (env.XWORKMATE_TENANT_ID || '').trim()
  const envAccount = (env.XWORKMATE_ACCOUNT_ID || '').trim()
  const rawTenant = accountCtx?.tenantId || envTenant || null
  const rawAccount = accountCtx?.userId || accountCtx?.accountId || envAccount || rawTenant || null
  const authenticated = mode === DESKTOP_EDITION_MODE
    ? Boolean(accountCtx?.authenticated)
    : Boolean(accountCtx?.authenticated || envTenant)

  return buildSessionSnapshot({
    mode,
    authenticated,
    rawTenant,
    rawAccount,
    bridgeServerUrl: accountCtx?.bridgeServerUrl || null,
    isAdminOrOperator: isAdminOrOperatorContext(accountCtx),
    env,
  })
}

/**
 * Resolves the verified tenant/account session for an incoming HTTP request.
 * Trust order:
 * 1. Unforgeable `CLOUD_SSO_SESSION_SYMBOL` attached by `reverse-sso.ts`
 * 2. Host `svcplusAccount.getTenantSessionContext()`
 * 3. On Cloud-Web with `DSH_ACCOUNTS_SSO_ENABLED=true`, verifies `xc_session` cookie
 *    against `$DSH_ACCOUNTS_SSO_BASE_URL/api/auth/session` (SHA-256 keyed TTL cache)
 * 4. Explicit environment fallback (`XWORKMATE_TENANT_ID` / `XWORKMATE_ACCOUNT_ID`)
 * Never trusts client-supplied tenant headers or body/query tenant IDs.
 */
export async function resolveRequestTenantSession(ctx, req, env = process.env, options = {}) {
  const ssoSnap = readVerifiedCloudSsoFromReq(req)
  if (ssoSnap && (ssoSnap.tenantId || ssoSnap.userId || ssoSnap.email)) {
    const mode = resolveEditionMode(ssoSnap.edition || env.XWORKMATE_RUNTIME_EDITION || 'cloud-web', env)
    const rawTenant = ssoSnap.tenantId || ssoSnap.userId || ssoSnap.email
    const rawAccount = ssoSnap.userId || ssoSnap.email || rawTenant
    return buildSessionSnapshot({
      mode,
      authenticated: true,
      rawTenant,
      rawAccount,
      bridgeServerUrl: null,
      isAdminOrOperator: isAdminOrOperatorContext(ssoSnap),
      env,
    })
  }

  const accountCtx = readSvcPlusTenantContext(ctx)
  if (accountCtx) {
    const mode = resolveEditionMode(accountCtx.edition || env.XWORKMATE_RUNTIME_EDITION || 'desktop', env)
    const rawTenant = accountCtx.tenantId || accountCtx.userId || null
    const rawAccount = accountCtx.userId || rawTenant || null
    return buildSessionSnapshot({
      mode,
      authenticated: true,
      rawTenant,
      rawAccount,
      bridgeServerUrl: accountCtx.bridgeServerUrl || null,
      isAdminOrOperator: isAdminOrOperatorContext(accountCtx),
      env,
    })
  }

  const ssoEnabled = String(env.DSH_ACCOUNTS_SSO_ENABLED || '').trim().toLowerCase() === 'true'
  if (ssoEnabled && req && req.headers) {
    const xcSession = parseCookieValue(req.headers.cookie, 'xc_session')
    if (xcSession) {
      const verified = await verifyXcSessionCookie(xcSession, env, options)
      if (verified) {
        return buildSessionSnapshot({
          mode: CLOUD_WEB_EDITION_MODE,
          authenticated: true,
          rawTenant: verified.tenantId,
          rawAccount: verified.userId,
          bridgeServerUrl: null,
          isAdminOrOperator: isAdminOrOperatorContext(verified),
          env,
        })
      }
      return buildSessionSnapshot({
        mode: CLOUD_WEB_EDITION_MODE,
        authenticated: false,
        rawTenant: null,
        rawAccount: null,
        bridgeServerUrl: null,
        env,
      })
    }
  }

  return resolveActiveWorkspaceSession(ctx, env)
}

/**
 * Validates a local or tenant workspace path under the active edition mode.
 * Desktop (`cloud-workspace-sync`) allows arbitrary local directories; Cloud Web
 * (`enforced-tenant-root`) rejects path escapes outside the tenant root.
 */
export function validateWorkspacePathForSession(session, targetPath) {
  if (!session || session.allowArbitraryLocalPaths) {
    return path.resolve(String(targetPath || ''))
  }
  const activeRoot = session.enforcedTenantRoot || session.accountWorkspacesRoot
  if (!activeRoot) {
    throw new Error('tenant workspace root is not initialized')
  }
  return assertPathWithinTenant(activeRoot, targetPath)
}

/**
 * Subscribes to `svcplus-account/signed-out` and `svcplus-account/session-expired`
 * so remote cloud-workspace sync state is cleared immediately on sign-out.
 */
export function bindTenantWorkspaceLifecycle(ctx, onCleared) {
  if (!ctx || typeof ctx.on !== 'function') return () => {}
  const clear = () => {
    if (typeof onCleared === 'function') onCleared()
  }
  const offSignOut = ctx.on('svcplus-account/signed-out', clear)
  const offExpired = ctx.on('svcplus-account/session-expired', clear)
  return () => {
    if (typeof offSignOut === 'function') offSignOut()
    if (typeof offExpired === 'function') offExpired()
  }
}

export function resolveTenantWorkspaceRoot(tenantId, env = process.env) {
  const safeTenant = sanitizeTenantId(tenantId)
  const baseRoot = path.resolve((env.XWORKMATE_WORKSPACES_ROOT || DEFAULT_WORKSPACES_ROOT).trim())
  return path.join(baseRoot, 'tenants', safeTenant, 'workspaces')
}

export function assertPathWithinTenant(tenantRoot, targetPath) {
  const normalizedRoot = resolveRealOrLexical(tenantRoot)
  const rawTarget = String(targetPath || '')
  if (rawTarget.includes('\0')) {
    throw new Error(`path escape blocked outside tenant root: ${targetPath}`)
  }
  const candidate = path.isAbsolute(rawTarget)
    ? resolveRealOrLexical(rawTarget)
    : resolveRealOrLexical(path.resolve(normalizedRoot, rawTarget))
  const rel = path.relative(normalizedRoot, candidate)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`path escape blocked outside tenant root: ${targetPath}`)
  }
  return candidate
}

/**
 * Rejects `link:` exclusive plugin specs when operating under a tenant-confined
 * root (`tenantScope.enforceRoot === true`) to prevent arbitrary host symlinks.
 */
export function assertNoTenantLinkSpecs(appSettings, tenantScope) {
  if (!tenantScope?.enforceRoot) return
  const exclusive = Array.isArray(appSettings?.exclusivePlugins) ? appSettings.exclusivePlugins : []
  for (const ep of exclusive) {
    if (typeof ep?.spec === 'string' && ep.spec.trim().toLowerCase().startsWith('link:')) {
      const err = new Error(`link_spec_forbidden: exclusive plugin "${ep?.name || ''}" cannot use link: spec in tenant mode`)
      err.statusCode = 403
      err.code = 'link_spec_forbidden'
      throw err
    }
  }
}

export function evaluateWorkspaceQuota({ existingCount, requestedStorageMb = 0 }, env = process.env) {
  const maxWorkspaces = Number(env.XWORKMATE_TENANT_MAX_WORKSPACES || DEFAULT_MAX_WORKSPACES_PER_TENANT)
  const maxStorageMb = Number(env.XWORKMATE_TENANT_MAX_STORAGE_MB || DEFAULT_MAX_STORAGE_MB_PER_TENANT)
  if (existingCount >= maxWorkspaces) {
    return { allowed: false, code: 'workspace_quota_exceeded', maxWorkspaces }
  }
  if (requestedStorageMb > maxStorageMb) {
    return { allowed: false, code: 'storage_quota_exceeded', maxStorageMb }
  }
  return { allowed: true, maxWorkspaces, maxStorageMb }
}

/**
 * Alias matching the cross-plugin cloud-workspace-sync contract.
 */
export function resolveTenantWorkspacePolicy(ctx, env = process.env) {
  return resolveActiveWorkspaceSession(ctx, env)
}
