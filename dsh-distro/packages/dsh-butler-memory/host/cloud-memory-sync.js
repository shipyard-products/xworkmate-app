import { resolveTenantMemoryContext, sanitizeTenantId } from './tenant-context.js'

function getSvcPlusAccountService(ctx) {
  if (!ctx || typeof ctx !== 'object') return null
  try {
    return typeof ctx.get === 'function' ? ctx.get('svcplusAccount') : ctx.svcplusAccount || null
  } catch {
    return null
  }
}

function assertCloudSyncService(ctx) {
  const svc = getSvcPlusAccountService(ctx)
  if (!svc || typeof svc.invokeCloudSync !== 'function') {
    throw new Error('svcplusAccount cloud sync service is unavailable')
  }
  if (typeof svc.getCloudSyncStatus === 'function') {
    const status = svc.getCloudSyncStatus()
    if (!status || status.enabled !== true) {
      throw new Error('bridge_disconnected: sign in via accounts.svc.plus to sync memory')
    }
  }
  return svc
}

export function assertValidMemoryNamespace(namespace, tenantId) {
  const safeTenant = sanitizeTenantId(tenantId)
  const ns = String(namespace || '').trim()
  const expectedPrefix = `tenant:${safeTenant}:`
  if (!ns.startsWith(expectedPrefix) || ns.length <= expectedPrefix.length) {
    throw new Error(`cross-tenant or invalid memory namespace rejected: ${ns}`)
  }
  return ns
}

function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  const id = String(entry.id || '').trim()
  if (!id) return null
  const updatedAtMs = parseTimestampMs(entry.updatedAt)
  return {
    ...entry,
    id,
    updatedAt: typeof entry.updatedAt === 'string' && entry.updatedAt
      ? entry.updatedAt
      : new Date(updatedAtMs).toISOString(),
    deleted: entry.deleted === true,
  }
}

/**
 * Deterministic per-entry Last-Write-Wins (LWW) merge by `updatedAt`, preserving tombstones
 * (`deleted: true`). Tie-breaker prefers deleted tombstone, then lexicographic content digest
 * so concurrent merges converge identically across Desktop and Cloud Web.
 */
export function mergeMemoryEntriesLww(localEntries = [], remoteEntries = []) {
  const merged = new Map()

  const apply = (raw) => {
    const entry = normalizeEntry(raw)
    if (!entry) return
    const existing = merged.get(entry.id)
    if (!existing) {
      merged.set(entry.id, entry)
      return
    }
    const existingTs = parseTimestampMs(existing.updatedAt)
    const incomingTs = parseTimestampMs(entry.updatedAt)
    if (incomingTs > existingTs) {
      merged.set(entry.id, entry)
      return
    }
    if (incomingTs === existingTs) {
      if (entry.deleted && !existing.deleted) {
        merged.set(entry.id, entry)
      } else if (entry.deleted === existing.deleted && JSON.stringify(entry) > JSON.stringify(existing)) {
        merged.set(entry.id, entry)
      }
    }
  }

  for (const item of localEntries) apply(item)
  for (const item of remoteEntries) apply(item)

  return Array.from(merged.values()).sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * Desktop zero-PG-credential memory sync:
 * Pulls remote entries via `xworkmate.sync.memory.pull`, merges deterministically with local
 * entries via LWW (preserving tombstones), and pushes the merged state via `xworkmate.sync.memory.push`.
 */
export async function syncDesktopMemoryWithCloud(
  ctx,
  { localEntries = [], namespaceOverride, env = process.env } = {},
) {
  const memCtx = resolveTenantMemoryContext(ctx, env)
  if (!memCtx.authenticated || !memCtx.tenantId || !memCtx.memoryNamespace) {
    throw new Error('bridge_disconnected: sign in via accounts.svc.plus to sync memory')
  }
  const namespace = assertValidMemoryNamespace(
    namespaceOverride || memCtx.memoryNamespace,
    memCtx.tenantId,
  )
  const account = assertCloudSyncService(ctx)

  const pulled = await account.invokeCloudSync('xworkmate.sync.memory.pull', {
    namespace,
  })
  const remoteEntries = Array.isArray(pulled?.entries) ? pulled.entries : []
  const expectedRevision = typeof pulled?.revision === 'number' ? pulled.revision : 0

  const mergedEntries = mergeMemoryEntriesLww(localEntries, remoteEntries)

  const pushed = await account.invokeCloudSync('xworkmate.sync.memory.push', {
    namespace,
    expectedRevision,
    entries: mergedEntries,
  })

  return {
    namespace,
    tenantId: memCtx.tenantId,
    edition: memCtx.edition,
    revision: pushed?.revision ?? expectedRevision + 1,
    entries: mergedEntries,
    localCount: localEntries.length,
    remoteCount: remoteEntries.length,
    mergedCount: mergedEntries.length,
    tombstoneCount: mergedEntries.filter((e) => e.deleted).length,
  }
}

/**
 * Cloud Web helper to import and LWW-merge synced memory entries into a tenant's
 * isolated namespace store without ever accepting cross-tenant namespaces.
 */
export async function importCloudWebSyncedMemory(
  ctx,
  { incomingEntries = [], namespace, loadCurrentEntries, saveMergedEntries, env = process.env },
) {
  const memCtx = resolveTenantMemoryContext(ctx, env)
  if (!memCtx.tenantId) {
    throw new Error('tenant context is required for cloud-web memory import')
  }
  const safeNamespace = assertValidMemoryNamespace(
    namespace || memCtx.memoryNamespace,
    memCtx.tenantId,
  )
  const existingEntries = typeof loadCurrentEntries === 'function'
    ? await loadCurrentEntries(safeNamespace)
    : []
  const merged = mergeMemoryEntriesLww(existingEntries, incomingEntries)
  if (typeof saveMergedEntries === 'function') {
    await saveMergedEntries(safeNamespace, merged)
  }
  return {
    namespace: safeNamespace,
    tenantId: memCtx.tenantId,
    edition: memCtx.edition,
    entries: merged,
    mergedCount: merged.length,
    tombstoneCount: merged.filter((e) => e.deleted).length,
  }
}
