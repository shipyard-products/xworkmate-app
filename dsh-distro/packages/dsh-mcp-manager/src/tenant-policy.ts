import path from 'node:path'

export interface TenantMcpPolicy {
  tenantId: string
  role: 'admin' | 'member'
  allowStdio: boolean
  allowedServers: string[] | null
  stateDir: string
}

export function sanitizeTenantId(raw: string | undefined): string {
  const s = String(raw || 'default').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')
  if (!s || s === '.' || s === '..') throw new Error('invalid tenant_id')
  return s
}

export function resolveTenantMcpPolicy(env: Record<string, string | undefined> = process.env): TenantMcpPolicy {
  const tenantId = sanitizeTenantId(env.XWORKMATE_TENANT_ID)
  const role = env.XWORKMATE_TENANT_ROLE === 'admin' ? 'admin' : 'member'
  const root = path.resolve((env.XWORKMATE_WORKSPACES_ROOT || '/mnt/xworkmate').trim())
  const rawAllow = (env.XWORKMATE_MCP_ALLOWLIST || '').trim()
  const allowedServers = rawAllow
    ? rawAllow.split(',').map((s) => s.trim()).filter(Boolean)
    : null
  return {
    tenantId,
    role,
    allowStdio: role === 'admin',
    allowedServers,
    stateDir: path.join(root, 'tenants', tenantId, 'mcp'),
  }
}

export function evaluateMcpServerAccess(
  policy: TenantMcpPolicy,
  server: { name: string; transport: 'stdio' | 'streamable-http' },
): { allowed: boolean; reason?: string } {
  if (server.transport === 'stdio' && !policy.allowStdio) {
    return { allowed: false, reason: 'stdio_mcp_restricted_to_admin' }
  }
  if (policy.allowedServers && !policy.allowedServers.includes(server.name)) {
    return { allowed: false, reason: 'mcp_server_not_in_allowlist' }
  }
  return { allowed: true }
}
