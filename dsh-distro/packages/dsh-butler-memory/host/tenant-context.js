export function sanitizeTenantId(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')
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
 * Builds isolated environment variables for the Butler Memory PostgreSQL MCP bridge
 * so each tenant's memories are strictly scoped by tenant_id / schema namespace.
 * Prefers `ctx.svcplusAccount.getTenantSessionContext()` when provided & signed in,
 * falling back to explicit env overrides (`XWORKMATE_TENANT_ID` / `BUTLER_MEMORY_TENANT_ID`).
 */
export function buildTenantMemoryEnv(env = process.env, tenantOverride, ctx = null) {
  const accountCtx = readSvcPlusTenantContext(ctx)
  const rawTenant = tenantOverride || accountCtx?.tenantId || env.XWORKMATE_TENANT_ID || env.BUTLER_MEMORY_TENANT_ID || 'default'
  const tenantId = sanitizeTenantId(rawTenant)
  const namespace = accountCtx?.memoryNamespace || `tenant:${tenantId}`
  const databaseUrl = (env.BUTLER_MEMORY_DATABASE_URL || env.XWORKMATE_MEMORY_DATABASE_URL || '').trim()
  return {
    ...env,
    BUTLER_MEMORY_TENANT_ID: tenantId,
    BUTLER_MEMORY_NAMESPACE: namespace,
    ...(databaseUrl ? { BUTLER_MEMORY_DATABASE_URL: databaseUrl } : {}),
  }
}

export function scopeMemoryToolArgs(args, tenantId, namespaceOverride) {
  const safeTenant = sanitizeTenantId(tenantId)
  return {
    ...(args && typeof args === 'object' ? args : {}),
    tenant_id: safeTenant,
    namespace: namespaceOverride || `tenant:${safeTenant}`,
  }
}

/**
 * Resolves the tenant-scoped memory context from `ctx.svcplusAccount` (never reads PG credentials on Desktop).
 */
export function resolveTenantMemoryContext(ctx, env = process.env) {
  const accountCtx = readSvcPlusTenantContext(ctx)
  const rawEdition = accountCtx?.edition || env.XWORKMATE_RUNTIME_EDITION || 'desktop'
  const edition = String(rawEdition).trim().toLowerCase() === 'cloud-web' ? 'cloud-web' : 'desktop'
  const rawTenant = accountCtx?.tenantId || (edition === 'cloud-web' ? (env.XWORKMATE_TENANT_ID || '').trim() : '') || null
  if (!rawTenant) {
    return {
      authenticated: false,
      edition,
      tenantId: null,
      userId: null,
      memoryNamespace: null,
      bridgeServerUrl: null,
    }
  }
  const tenantId = sanitizeTenantId(rawTenant)
  const userId = accountCtx?.userId ? sanitizeTenantId(accountCtx.userId) : 'default'
  const expectedPrefix = `tenant:${tenantId}:`
  const candidateNs = typeof accountCtx?.memoryNamespace === 'string' && accountCtx.memoryNamespace.startsWith(expectedPrefix)
    ? accountCtx.memoryNamespace
    : `tenant:${tenantId}:user:${userId}`
  return {
    authenticated: Boolean(accountCtx?.authenticated || edition === 'cloud-web'),
    edition,
    tenantId,
    userId,
    memoryNamespace: candidateNs,
    bridgeServerUrl: accountCtx?.bridgeServerUrl || null,
  }
}
