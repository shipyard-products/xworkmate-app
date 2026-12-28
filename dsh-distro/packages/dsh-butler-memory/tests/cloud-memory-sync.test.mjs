import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assertValidMemoryNamespace,
  importCloudWebSyncedMemory,
  mergeMemoryEntriesLww,
  syncDesktopMemoryWithCloud,
} from '../host/cloud-memory-sync.js'

function createFakeMemoryBridge({ authenticated = true, edition = 'desktop', tenantId = 'tenant-m', userId = 'usr-9' } = {}) {
  const namespaces = new Map()
  const rpcCalls = []
  return {
    namespaces,
    rpcCalls,
    ctx: {
      get(key) {
        if (key !== 'svcplusAccount') return undefined
        return {
          getTenantSessionContext: () => ({
            authenticated,
            tenantId: authenticated ? tenantId : null,
            userId: authenticated ? userId : null,
            edition,
            memoryNamespace: authenticated ? `tenant:${tenantId}:user:${userId}` : null,
            bridgeServerUrl: authenticated ? 'https://bridge.svc.plus' : null,
          }),
          getCloudSyncStatus: () => ({
            enabled: authenticated,
            edition,
            tenantId: authenticated ? tenantId : null,
            bridgeEndpointHost: authenticated ? 'bridge.svc.plus' : null,
          }),
          async invokeCloudSync(method, params) {
            rpcCalls.push({ method, params })
            if (!authenticated) throw new Error('bridge_disconnected')
            if (method === 'xworkmate.sync.memory.pull') {
              const rec = namespaces.get(params.namespace) || { revision: 0, entries: [] }
              return rec
            }
            if (method === 'xworkmate.sync.memory.push') {
              const prev = namespaces.get(params.namespace) || { revision: 0, entries: [] }
              if (params.expectedRevision !== prev.revision) {
                throw new Error('sync_conflict')
              }
              const next = { revision: prev.revision + 1, entries: params.entries }
              namespaces.set(params.namespace, next)
              return { ok: true, revision: next.revision }
            }
            throw new Error(`unexpected method: ${method}`)
          },
        }
      },
    },
  }
}

test('dsh-butler-memory LWW merge preserves newer items and tombstones without losing concurrent edits', () => {
  const local = [
    { id: 'm1', content: 'old local', updatedAt: '2026-12-28T08:00:00.000Z', deleted: false },
    { id: 'm2', content: 'newer local', updatedAt: '2026-12-28T10:00:00.000Z', deleted: false },
    { id: 'm3', content: 'deleted locally', updatedAt: '2026-12-28T11:00:00.000Z', deleted: true },
  ]
  const remote = [
    { id: 'm1', content: 'newer remote', updatedAt: '2026-12-28T09:30:00.000Z', deleted: false },
    { id: 'm2', content: 'stale remote', updatedAt: '2026-12-28T09:00:00.000Z', deleted: false },
    { id: 'm3', content: 'alive on remote before delete', updatedAt: '2026-12-28T10:00:00.000Z', deleted: false },
    { id: 'm4', content: 'remote only', updatedAt: '2026-12-28T09:45:00.000Z', deleted: false },
  ]

  const merged = mergeMemoryEntriesLww(local, remote)
  assert.deepEqual(merged.map((e) => e.id), ['m1', 'm2', 'm3', 'm4'])
  assert.equal(merged.find((e) => e.id === 'm1').content, 'newer remote')
  assert.equal(merged.find((e) => e.id === 'm2').content, 'newer local')
  assert.equal(merged.find((e) => e.id === 'm3').deleted, true)
  assert.equal(merged.find((e) => e.id === 'm4').content, 'remote only')
})

test('dsh-butler-memory enforces tenant namespace, syncs Desktop with zero PG credentials, and imports cleanly on Cloud Web', async () => {
  const zeroPgEnv = {} // No BUTLER_MEMORY_DATABASE_URL / PGPASSWORD
  const bridge = createFakeMemoryBridge({ authenticated: true, edition: 'desktop', tenantId: 'tenant-m', userId: 'usr-9' })
  bridge.namespaces.set('tenant:tenant-m:user:usr-9', {
    revision: 1,
    entries: [
      { id: 'k-remote', content: 'from cloud web', updatedAt: '2026-12-28T09:00:00.000Z', deleted: false },
    ],
  })

  // Cross-tenant namespace override is strictly blocked
  assert.throws(
    () => assertValidMemoryNamespace('tenant:other-tenant:user:usr-9', 'tenant-m'),
    /cross-tenant or invalid memory namespace/,
  )
  await assert.rejects(
    syncDesktopMemoryWithCloud(bridge.ctx, {
      namespaceOverride: 'tenant:other-tenant:user:usr-9',
      localEntries: [],
      env: zeroPgEnv,
    }),
    /cross-tenant or invalid memory namespace/,
  )

  const syncRes = await syncDesktopMemoryWithCloud(bridge.ctx, {
    localEntries: [
      { id: 'k-local', content: 'from desktop', updatedAt: '2026-12-28T10:00:00.000Z', deleted: false },
    ],
    env: zeroPgEnv,
  })
  assert.equal(syncRes.namespace, 'tenant:tenant-m:user:usr-9')
  assert.equal(syncRes.revision, 2)
  assert.equal(syncRes.mergedCount, 2)
  assert.deepEqual(bridge.rpcCalls.map((c) => c.method), [
    'xworkmate.sync.memory.pull',
    'xworkmate.sync.memory.push',
  ])

  // Cloud Web side imports & merges synced entries into the tenant namespace
  const cloudBridge = createFakeMemoryBridge({ authenticated: true, edition: 'cloud-web', tenantId: 'tenant-m', userId: 'usr-9' })
  let savedNamespace = null
  let savedEntries = null
  const cloudImport = await importCloudWebSyncedMemory(cloudBridge.ctx, {
    incomingEntries: syncRes.entries,
    loadCurrentEntries: async () => [
      { id: 'k-cloud-new', content: 'created on cloud web', updatedAt: '2026-12-28T11:00:00.000Z', deleted: false },
    ],
    saveMergedEntries: async (ns, entries) => {
      savedNamespace = ns
      savedEntries = entries
    },
    env: { XWORKMATE_RUNTIME_EDITION: 'cloud-web' },
  })
  assert.equal(cloudImport.namespace, 'tenant:tenant-m:user:usr-9')
  assert.equal(savedNamespace, 'tenant:tenant-m:user:usr-9')
  assert.equal(savedEntries.length, 3)

  // Signed-out Desktop fails closed
  const signedOut = createFakeMemoryBridge({ authenticated: false, edition: 'desktop' })
  await assert.rejects(
    syncDesktopMemoryWithCloud(signedOut.ctx, { localEntries: [], env: zeroPgEnv }),
    /bridge_disconnected/,
  )
  assert.equal(signedOut.rpcCalls.length, 0)
})
