import path from 'node:path'

export function sanitizeTenantId(raw) {
  const s = String(raw || 'default').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')
  if (!s || s === '.' || s === '..') throw new Error('invalid tenant_id')
  return s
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
 * Resolves tenant MCP policy preferring `ctx.svcplusAccount.getTenantSessionContext()`.
 * - On `cloud-web`: `allowStdio` is strictly restricted to `admin`/`operator` (`allowNonAdminStdio: false`).
 * - On `desktop`: local stdio MCP servers are usable by the local desktop user.
 */
export function resolveTenantMcpPolicy(env = process.env, ctx = null) {
  const accountCtx = readSvcPlusTenantContext(ctx)
  const edition = accountCtx?.edition
    || ((env.XWORKMATE_RUNTIME_EDITION || '').trim().toLowerCase() === 'cloud-web' ? 'cloud-web' : 'desktop')
  const tenantId = sanitizeTenantId(accountCtx?.tenantId || env.XWORKMATE_TENANT_ID)
  const isAdmin = accountCtx
    ? Boolean(accountCtx.isAdminOrOperator)
    : (env.XWORKMATE_TENANT_ROLE === 'admin' || env.XWORKMATE_TENANT_ROLE === 'operator')
  const role = isAdmin ? 'admin' : 'member'
  const root = path.resolve((env.XWORKMATE_WORKSPACES_ROOT || '/mnt/xworkmate').trim())
  const rawAllow = (env.XWORKMATE_MCP_ALLOWLIST || '').trim()
  const allowedServers = rawAllow
    ? rawAllow.split(',').map((s) => s.trim()).filter(Boolean)
    : null
  return {
    edition,
    tenantId,
    role,
    allowStdio: edition === 'desktop' ? true : isAdmin,
    allowedServers,
    mcpAllowlistVersion: accountCtx?.mcpAllowlistVersion || null,
    stateDir: path.join(root, 'tenants', tenantId, 'mcp'),
  }
}

export function evaluateMcpServerAccess(policy, server) {
  if (server.transport === 'stdio' && !policy.allowStdio) {
    return { allowed: false, reason: 'stdio_mcp_restricted_to_admin' }
  }
  if (policy.allowedServers && !policy.allowedServers.includes(server.name)) {
    return { allowed: false, reason: 'mcp_server_not_in_allowlist' }
  }
  return { allowed: true }
}
