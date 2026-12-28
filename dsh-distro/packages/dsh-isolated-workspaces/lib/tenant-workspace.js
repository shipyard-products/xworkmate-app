import path from 'node:path'

export const DEFAULT_WORKSPACES_ROOT = '/mnt/xworkmate'
export const DEFAULT_MAX_WORKSPACES_PER_TENANT = 5
export const DEFAULT_MAX_STORAGE_MB_PER_TENANT = 2048

export const DESKTOP_EDITION_MODE = 'cloud-workspace-sync'
export const CLOUD_WEB_EDITION_MODE = 'enforced-tenant-root'

export function sanitizeTenantId(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('invalid tenant_id')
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

/**
 * Resolves the active workspace policy for either Desktop (`cloud-workspace-sync`)
 * or Cloud Web (`enforced-tenant-root`).
 * - On Desktop: never blocks opening arbitrary local directories; when signed in,
 *   attaches a remote cloud-workspace mapping (`remoteWorkspacePrefix` + `bridgeServerUrl`).
 * - On Cloud Web: strictly confines tenant workspace roots under `$XWORKMATE_WORKSPACES_ROOT/tenants/<id>/workspaces`.
 */
export function resolveActiveWorkspaceSession(ctx, env = process.env) {
  const accountCtx = readSvcPlusTenantContext(ctx)
  const mode = resolveEditionMode(accountCtx?.edition || env.XWORKMATE_RUNTIME_EDITION || 'desktop', env)
  const envTenant = (env.XWORKMATE_TENANT_ID || '').trim()
  const rawTenant = accountCtx?.tenantId || envTenant || null
  const tenantId = rawTenant ? sanitizeTenantId(rawTenant) : null

  if (mode === DESKTOP_EDITION_MODE) {
    return {
      mode,
      allowArbitraryLocalPaths: true,
      authenticated: Boolean(accountCtx?.authenticated),
      tenantId,
      bridgeServerUrl: accountCtx?.bridgeServerUrl || null,
      remoteWorkspacePrefix: tenantId ? `tenants/${tenantId}/workspaces` : null,
      enforcedTenantRoot: null,
    }
  }

  return {
    mode,
    allowArbitraryLocalPaths: false,
    authenticated: Boolean(accountCtx?.authenticated || envTenant),
    tenantId,
    bridgeServerUrl: accountCtx?.bridgeServerUrl || null,
    remoteWorkspacePrefix: tenantId ? `tenants/${tenantId}/workspaces` : null,
    enforcedTenantRoot: tenantId ? resolveTenantWorkspaceRoot(tenantId, env) : null,
  }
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
  if (!session.enforcedTenantRoot) {
    throw new Error('tenant workspace root is not initialized')
  }
  return assertPathWithinTenant(session.enforcedTenantRoot, targetPath)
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
  const normalizedRoot = path.resolve(tenantRoot)
  const resolvedTarget = path.resolve(normalizedRoot, targetPath)
  const rel = path.relative(normalizedRoot, resolvedTarget)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`path escape blocked outside tenant root: ${targetPath}`)
  }
  return resolvedTarget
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
