import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'

import {
  AccountsSvcPlusError,
  SvcPlusAccountService,
  SvcPlusCredentialStore,
} from '../packages/dsh-xworkmate-account/lib/index.js'
import {
  SvcPlusCloudSyncProvider,
  computeSnapshotChecksum,
  redactSnapshot,
  verifySnapshotChecksum,
} from '../packages/dsh-profile-backup-rollback-and-cloud-sync/lib/index.js'
import {
  CLOUD_WEB_EDITION_MODE,
  DESKTOP_EDITION_MODE,
  bindTenantWorkspaceLifecycle,
  resolveActiveWorkspaceSession,
  validateWorkspacePathForSession,
} from '../packages/dsh-isolated-workspaces/lib/tenant-workspace.js'
import {
  pullWorkspaceFromCloud,
  pushWorkspaceToCloud,
} from '../packages/dsh-isolated-workspaces/lib/cloud-workspace-sync.js'
import {
  bindBackupSessionCleanup,
  resolveActiveBackupTarget,
} from '../packages/dsh-daily-backup/lib/tenant-s3-target.js'
import {
  listDailyBackups,
  pullDailyBackup,
  pushDailyBackup,
} from '../packages/dsh-daily-backup/lib/cloud-backup-sync.js'
import { buildTenantMemoryEnv } from '../packages/dsh-butler-memory/host/tenant-context.js'
import {
  importCloudWebSyncedMemory,
  syncDesktopMemoryWithCloud,
} from '../packages/dsh-butler-memory/host/cloud-memory-sync.js'
import {
  evaluateMcpServerAccess,
  resolveTenantMcpPolicy,
} from '../packages/dsh-mcp-manager/lib/tenant-policy.js'
import { handlePersonalUsage } from '../packages/dsh-litellm-panel/lib/routes.js'
import { createStore } from '../packages/dsh-litellm-panel/lib/store.js'

function createFakeAccountCtx(initialContext) {
  let current = initialContext
  const handlers = new Map()
  return {
    get(name) {
      if (name === 'svcplusAccount') {
        return {
          getTenantSessionContext: () => current,
        }
      }
      return undefined
    },
    on(event, fn) {
      const set = handlers.get(event) ?? new Set()
      set.add(fn)
      handlers.set(event, set)
      return () => set.delete(fn)
    },
    emit(event) {
      for (const fn of handlers.get(event) ?? []) fn()
    },
    setContext(next) {
      current = next
    },
  }
}

test('dsh-isolated-workspaces: desktop cloud-workspace-sync allows arbitrary local dirs while cloud-web enforces tenant root', () => {
  const ctx = createFakeAccountCtx({
    authenticated: true,
    tenantId: 'tenant-1',
    userId: 'u-1',
    role: 'tenant',
    isAdminOrOperator: false,
    edition: 'desktop',
    bridgeServerUrl: 'https://bridge.svc.plus',
  })

  const desktopSession = resolveActiveWorkspaceSession(ctx, {})
  assert.equal(desktopSession.mode, DESKTOP_EDITION_MODE)
  assert.equal(desktopSession.allowArbitraryLocalPaths, true)
  assert.equal(desktopSession.remoteWorkspacePrefix, 'tenants/tenant-1/workspaces')
  assert.equal(desktopSession.bridgeServerUrl, 'https://bridge.svc.plus')
  assert.equal(validateWorkspacePathForSession(desktopSession, '/Users/dev/arbitrary-project'), '/Users/dev/arbitrary-project')

  ctx.setContext({
    authenticated: true,
    tenantId: 'tenant-1',
    userId: 'u-1',
    role: 'tenant',
    isAdminOrOperator: false,
    edition: 'cloud-web',
    bridgeServerUrl: 'https://bridge.svc.plus',
  })
  const cloudSession = resolveActiveWorkspaceSession(ctx, { XWORKMATE_WORKSPACES_ROOT: '/mnt/xworkmate' })
  assert.equal(cloudSession.mode, CLOUD_WEB_EDITION_MODE)
  assert.equal(cloudSession.allowArbitraryLocalPaths, false)
  assert.equal(cloudSession.enforcedTenantRoot, '/mnt/xworkmate/tenants/tenant-1/workspaces')
  assert.equal(
    validateWorkspacePathForSession(cloudSession, 'proj-a/src'),
    '/mnt/xworkmate/tenants/tenant-1/workspaces/proj-a/src',
  )
  assert.throws(() => validateWorkspacePathForSession(cloudSession, '../../etc/passwd'), /path escape blocked/)

  // Sign-out cleanup hook fires on signed-out / session-expired
  let cleared = 0
  const off = bindTenantWorkspaceLifecycle(ctx, () => { cleared += 1 })
  ctx.setContext({ authenticated: false, tenantId: null, edition: 'desktop' })
  ctx.emit('svcplus-account/signed-out')
  assert.equal(cleared, 1)
  assert.equal(resolveActiveWorkspaceSession(ctx, {}).tenantId, null)
  off()
})

test('dsh-daily-backup: prefers svcplusAccount sessionContext and clears on signed-out', () => {
  const ctx = createFakeAccountCtx({
    authenticated: true,
    tenantId: 'tenant-b',
    edition: 'desktop',
    bridgeServerUrl: 'https://bridge.svc.plus',
    backupPrefix: 'tenants/tenant-b/backups/',
  })
  const target = resolveActiveBackupTarget(ctx, '2026-12-28', { XWORKMATE_WORKSPACES_ROOT: '/mnt/xworkmate' })
  assert.equal(target.tenantId, 'tenant-b')
  assert.equal(target.s3Prefix, 'tenants/tenant-b/backups/2026-12-28/')
  assert.equal(target.bridgeServerUrl, 'https://bridge.svc.plus')

  let cleared = 0
  const off = bindBackupSessionCleanup(ctx, () => { cleared += 1 })
  ctx.setContext({ authenticated: false, tenantId: null, backupPrefix: null })
  ctx.emit('svcplus-account/session-expired')
  assert.equal(cleared, 1)
  assert.equal(resolveActiveBackupTarget(ctx, '2026-12-28', {}), null)
  off()
})

test('dsh-butler-memory: scopes tenant namespace from svcplusAccount and falls back to env when signed out', () => {
  const ctx = createFakeAccountCtx({
    authenticated: true,
    tenantId: 'tenant-m',
    userId: 'u-9',
    memoryNamespace: 'tenant:tenant-m:user:u-9',
  })
  const envSignedIn = buildTenantMemoryEnv({ XWORKMATE_TENANT_ID: 'env-fallback' }, undefined, ctx)
  assert.equal(envSignedIn.BUTLER_MEMORY_TENANT_ID, 'tenant-m')
  assert.equal(envSignedIn.BUTLER_MEMORY_NAMESPACE, 'tenant:tenant-m:user:u-9')

  ctx.setContext({ authenticated: false, tenantId: null, memoryNamespace: null })
  const envSignedOut = buildTenantMemoryEnv({ XWORKMATE_TENANT_ID: 'env-fallback' }, undefined, ctx)
  assert.equal(envSignedOut.BUTLER_MEMORY_TENANT_ID, 'env-fallback')
  assert.equal(envSignedOut.BUTLER_MEMORY_NAMESPACE, 'tenant:env-fallback')
})

test('dsh-mcp-manager: restricts stdio to admin/operator on cloud-web while allowing local stdio on desktop', () => {
  const tenantCloudCtx = createFakeAccountCtx({
    authenticated: true,
    tenantId: 'tenant-c',
    role: 'tenant',
    isAdminOrOperator: false,
    edition: 'cloud-web',
    mcpAllowlistVersion: 'v1',
  })
  const cloudPolicy = resolveTenantMcpPolicy({}, tenantCloudCtx)
  assert.equal(cloudPolicy.allowStdio, false)
  assert.equal(cloudPolicy.mcpAllowlistVersion, 'v1')
  assert.equal(evaluateMcpServerAccess(cloudPolicy, { name: 'local-sh', transport: 'stdio' }).allowed, false)

  const tenantDesktopCtx = createFakeAccountCtx({
    authenticated: true,
    tenantId: 'tenant-c',
    role: 'tenant',
    isAdminOrOperator: false,
    edition: 'desktop',
  })
  const desktopPolicy = resolveTenantMcpPolicy({}, tenantDesktopCtx)
  assert.equal(desktopPolicy.allowStdio, true)
  assert.equal(evaluateMcpServerAccess(desktopPolicy, { name: 'local-sh', transport: 'stdio' }).allowed, true)
})

test('dsh-litellm-panel: GET /litellm-panel/usage returns read-only personal usage for tenants and rejects POST', async () => {
  const home = mkdtempSync(join(tmpdir(), 'litellm-usage-test-'))
  try {
    const store = createStore(home)
    await store.writeKey('sk-xw-demo-tenant-key')

    const makeRes = () => {
      let status = 0
      let body = ''
      return {
        headersSent: false,
        writeHead(code) { status = code; this.headersSent = true },
        end(chunk) { if (chunk) body += chunk },
        result: () => ({ status, json: body ? JSON.parse(body) : null }),
      }
    }

    const fakeFetch = async (url) => {
      assert.equal(url, 'http://127.0.0.1:4000/key/info')
      return new Response(JSON.stringify({
        info: {
          tenant_id: 'demo-shared',
          user_id: 'demo@xworkmate.svc.plus',
          spend: 0.125,
          daily_spend: 0.05,
          max_budget: 20.0,
          daily_budget: 2.0,
          rpm_limit: 30,
          tpm_limit: 60000,
          models: ['*'],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const deps = {
      store,
      fetch: fakeFetch,
      getTenantSessionContext: () => ({
        authenticated: true,
        tenantId: 'demo-shared',
        userId: 'demo@xworkmate.svc.plus',
        role: 'tenant',
        llmGatewayUrl: 'http://127.0.0.1:4000',
      }),
    }

    const resGet = makeRes()
    await handlePersonalUsage(
      {
        method: 'GET',
        url: '/litellm-panel/usage',
        headers: { host: 'xworkmate-remote-desktop.svc.plus', 'x-xworkmate-role': 'tenant' },
        socket: { remoteAddress: '127.0.0.1' },
      },
      resGet,
      deps,
    )
    const out = resGet.result()
    assert.equal(out.status, 200)
    assert.equal(out.json.ok, true)
    assert.equal(out.json.mode, 'tenant-readonly')
    assert.equal(out.json.usage.tenantId, 'demo-shared')
    assert.equal(out.json.usage.readOnly, true)
    assert.equal(out.json.usage.spendUsd, 0.125)
    assert.equal(out.json.usage.maxBudgetUsd, 20.0)
    assert.equal(out.json.usage.gatewayReachable, true)
    assert.ok(!JSON.stringify(out.json).includes('sk-xw-demo-tenant-key'))

    const resPost = makeRes()
    await handlePersonalUsage(
      {
        method: 'POST',
        url: '/litellm-panel/usage',
        headers: { host: '127.0.0.1:3000' },
        socket: { remoteAddress: '127.0.0.1' },
      },
      resPost,
      deps,
    )
    assert.equal(resPost.result().status, 405)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

/**
 * In-process mock `/acp/rpc` server mirroring xworkmate-bridge Step 1:
 * - Server-authoritative principal resolution from Bearer token
 * - Rejects unauthenticated (-32001) and cross-tenant mismatch (-32003)
 * - Stores tenant data under `${syncRoot}/tenants/<tenantId>/...` so Cloud Web
 *   direct JuiceFS/R2 mounts and Desktop bridge RPC share identical storage.
 */
function createInProcessMockBridgeRpc({ syncRoot, principalsByToken }) {
  const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex')
  const stateByTenant = new Map()
  const getTenantState = (tenantId) => {
    if (!stateByTenant.has(tenantId)) {
      stateByTenant.set(tenantId, {
        sessions: new Map(),
        workspaces: new Map(),
        memory: new Map(),
        profiles: new Map(),
      })
    }
    return stateByTenant.get(tenantId)
  }

  const rpcOk = (id, result) =>
    new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })

  const rpcErr = (id, code, message, data) =>
    new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code, message, ...(data ? { data } : {}) },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )

  return async function handleBridgeRpc(init) {
    const headers = init?.headers || {}
    const authHeader =
      typeof headers.get === 'function'
        ? headers.get('authorization')
        : headers.authorization || headers.Authorization || ''
    const token = String(authHeader).replace(/^Bearer\s+/i, '').trim()
    const body = JSON.parse(String(init?.body || '{}'))
    const { id, method, params = {} } = body

    const principal = principalsByToken.get(token)
    if (!principal || !principal.active) {
      return rpcErr(id, -32001, 'Unauthorized bridge principal')
    }
    const tenantId = principal.tenantId
    if (params.tenantId && params.tenantId !== tenantId) {
      return rpcErr(id, -32003, `Cross-tenant access denied for ${params.tenantId}`, {
        errorCode: 'cross_tenant_forbidden',
      })
    }

    const store = getTenantState(tenantId)

    switch (method) {
      case 'xworkmate.sync.session.push': {
        const sessionId = String(params.sessionId || '')
        const existing = store.sessions.get(sessionId) || { revision: 0, events: [] }
        if (
          typeof params.expectedRevision === 'number'
          && params.expectedRevision !== existing.revision
        ) {
          return rpcErr(id, -32009, 'Revision conflict', {
            errorCode: 'sync_conflict',
            serverRevision: existing.revision,
          })
        }
        const incomingEvents = Array.isArray(params.events) ? params.events : []
        const bySeq = new Map(existing.events.map((e) => [e.seq, e]))
        for (const ev of incomingEvents) bySeq.set(ev.seq, ev)
        const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq)
        const next = {
          sessionId,
          revision: existing.revision + 1,
          updatedAtMs: Date.now(),
          title: params.title ?? existing.title ?? '',
          events: merged,
        }
        store.sessions.set(sessionId, next)
        return rpcOk(id, {
          sessionId,
          revision: next.revision,
          lastSeq: merged.length ? merged[merged.length - 1].seq : 0,
        })
      }

      case 'xworkmate.sync.session.pull': {
        const sessionId = String(params.sessionId || '')
        const existing = store.sessions.get(sessionId)
        if (!existing) {
          return rpcOk(id, { found: false, sessionId, revision: 0, events: [], truncated: false })
        }
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : 0
        const events = existing.events.filter((e) => e.seq > afterSeq)
        return rpcOk(id, {
          found: true,
          sessionId,
          revision: existing.revision,
          updatedAtMs: existing.updatedAtMs,
          title: existing.title,
          events,
          truncated: false,
        })
      }

      case 'xworkmate.sync.session.list': {
        const sessions = Array.from(store.sessions.values()).map((s) => ({
          sessionId: s.sessionId,
          revision: s.revision,
          updatedAtMs: s.updatedAtMs,
          lastSeq: s.events.length ? s.events[s.events.length - 1].seq : 0,
          title: s.title,
        }))
        return rpcOk(id, { sessions })
      }

      case 'xworkmate.sync.workspace.manifest.pull': {
        const wsId = String(params.workspaceId || '')
        const ws = store.workspaces.get(wsId)
        if (!ws) return rpcOk(id, { found: false, revision: 0, manifest: null })
        return rpcOk(id, { found: true, revision: ws.revision, manifest: ws.manifest })
      }

      case 'xworkmate.sync.workspace.file.put': {
        const wsId = String(params.workspaceId || '')
        const relPath = String(params.path || '')
        const buf = Buffer.from(String(params.contentBase64 || ''), 'base64')
        const actualSha = sha256Hex(buf)
        if (params.sha256 && actualSha !== params.sha256) {
          return rpcErr(id, -32602, 'Workspace file SHA-256 mismatch')
        }
        const ws = store.workspaces.get(wsId) || { revision: 0, manifest: null, files: new Map() }
        ws.files.set(relPath, { contentBase64: buf.toString('base64'), sha256: actualSha })
        store.workspaces.set(wsId, ws)
        return rpcOk(id, { workspaceId: wsId, path: relPath, sha256: actualSha, size: buf.byteLength })
      }

      case 'xworkmate.sync.workspace.file.get': {
        const wsId = String(params.workspaceId || '')
        const relPath = String(params.path || '')
        const ws = store.workspaces.get(wsId)
        const file = ws?.files.get(relPath)
        if (!file) return rpcErr(id, -32004, `File not found: ${relPath}`)
        return rpcOk(id, { workspaceId: wsId, path: relPath, ...file })
      }

      case 'xworkmate.sync.workspace.manifest.push': {
        const wsId = String(params.workspaceId || '')
        const ws = store.workspaces.get(wsId) || { revision: 0, manifest: null, files: new Map() }
        ws.revision += 1
        assert.ok(Array.isArray(params.files), 'manifest.push must send top-level files array')
        ws.manifest = {
          workspaceId: wsId,
          files: params.files,
          metadata: params.metadata ?? {},
          revision: ws.revision,
        }
        store.workspaces.set(wsId, ws)
        return rpcOk(id, { workspaceId: wsId, revision: ws.revision, files: params.files })
      }

      case 'xworkmate.sync.backup.push': {
        const date = String(params.date || '')
        const filename = String(params.filename || '')
        const buf = Buffer.from(String(params.contentBase64 || ''), 'base64')
        const actualSha = sha256Hex(buf)
        if (params.sha256 && actualSha !== params.sha256) {
          return rpcErr(id, -32602, 'Backup SHA-256 mismatch')
        }
        const destPath = join(syncRoot, 'tenants', tenantId, 'backups', date, filename)
        mkdirSync(dirname(destPath), { recursive: true })
        writeFileSync(destPath, buf)
        return rpcOk(id, { date, filename, size: buf.byteLength, sha256: actualSha })
      }

      case 'xworkmate.sync.backup.list': {
        const backupsRoot = join(syncRoot, 'tenants', tenantId, 'backups')
        const backups = []
        if (existsSync(backupsRoot)) {
          const dateFilter = params.date ? [String(params.date)] : ['2026-12-28']
          for (const d of dateFilter) {
            const p = join(backupsRoot, d, 'daily.tar.gz')
            if (existsSync(p)) {
              const buf = readFileSync(p)
              backups.push({ date: d, filename: 'daily.tar.gz', size: buf.byteLength })
            }
          }
        }
        return rpcOk(id, { backups })
      }

      case 'xworkmate.sync.backup.pull': {
        const date = String(params.date || '')
        const filename = String(params.filename || '')
        const p = join(syncRoot, 'tenants', tenantId, 'backups', date, filename)
        if (!existsSync(p)) return rpcOk(id, { found: false })
        const buf = readFileSync(p)
        return rpcOk(id, {
          found: true,
          date,
          filename,
          contentBase64: buf.toString('base64'),
          sha256: sha256Hex(buf),
          size: buf.byteLength,
        })
      }

      case 'xworkmate.sync.memory.pull': {
        const ns = String(params.namespace || '')
        if (!ns.startsWith(`tenant:${tenantId}:`)) {
          return rpcErr(id, -32003, `Cross-tenant memory namespace denied: ${ns}`, {
            errorCode: 'cross_tenant_forbidden',
          })
        }
        const entry = store.memory.get(ns) || { revision: 0, entries: [] }
        return rpcOk(id, { namespace: ns, revision: entry.revision, entries: entry.entries })
      }

      case 'xworkmate.sync.memory.push': {
        const ns = String(params.namespace || '')
        if (!ns.startsWith(`tenant:${tenantId}:`)) {
          return rpcErr(id, -32003, `Cross-tenant memory namespace denied: ${ns}`, {
            errorCode: 'cross_tenant_forbidden',
          })
        }
        const existing = store.memory.get(ns) || { revision: 0, entries: [] }
        const next = {
          revision: existing.revision + 1,
          entries: Array.isArray(params.entries) ? params.entries : [],
        }
        store.memory.set(ns, next)
        return rpcOk(id, { namespace: ns, revision: next.revision })
      }

      case 'xworkmate.sync.profile.push': {
        const snap = params.snapshot
        if (!snap || !verifySnapshotChecksum(snap)) {
          return rpcErr(id, -32602, 'Profile snapshot SHA-256 verification failed')
        }
        store.profiles.set(snap.snapshotId, snap)
        return rpcOk(id, {
          snapshotId: snap.snapshotId,
          remoteId: snap.snapshotId,
          syncedAt: new Date().toISOString(),
        })
      }

      case 'xworkmate.sync.profile.pull': {
        const all = Array.from(store.profiles.values())
        if (all.length === 0) return rpcOk(id, { found: false })
        const hit = params.latest
          ? all[all.length - 1]
          : store.profiles.get(String(params.snapshotId || ''))
        if (!hit) return rpcOk(id, { found: false })
        return rpcOk(id, { found: true, snapshot: hit })
      }

      case 'xworkmate.sync.profile.list': {
        const snapshots = Array.from(store.profiles.values()).map((s) => ({
          snapshotId: s.snapshotId,
          createdAt: s.createdAt,
          trigger: s.trigger,
          profileName: s.profileName,
          platform: s.platform,
          pluginCount: s.plugins.length,
          checksumSha256: s.checksumSha256,
        }))
        return rpcOk(id, { snapshots })
      }

      default:
        return rpcErr(id, -32601, `Unknown RPC method: ${method}`)
    }
  }
}

async function createSignedInRuntime({
  edition,
  tenantId,
  userId,
  email,
  sessionToken,
  bridgeToken,
  handleBridgeRpc,
}) {
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  process.env.XWORKMATE_RUNTIME_EDITION = edition

  const fetchFn = async (url, init) => {
    const urlStr = String(url)
    if (urlStr === 'https://bridge.svc.plus/acp/rpc') {
      return handleBridgeRpc(init)
    }
    if (urlStr.endsWith('/api/auth/login')) {
      return new Response(
        JSON.stringify({
          token: sessionToken,
          user: { id: userId, email, name: userId, role: 'tenant', mfaEnabled: false },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (urlStr.includes('/api/auth/xworkmate/profile')) {
      return new Response(
        JSON.stringify({
          bridgeServerUrl: 'https://bridge.svc.plus',
          bridgeCredential: { token: bridgeToken },
          sessionContext: {
            tenantId,
            userId,
            role: 'tenant',
            bridgeServerUrl: 'https://bridge.svc.plus',
            backupPrefix: `tenants/${tenantId}/backups/`,
            memoryNamespace: `tenant:${tenantId}:user:${userId}`,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    throw new Error(`Unexpected fetch URL in e2e test: ${urlStr}`)
  }

  const ctx = new Context()
  const store = new SvcPlusCredentialStore({ inMemoryOnly: true })
  const service = new SvcPlusAccountService(ctx, {}, { store, fetchFn })
  await service.login({ identifier: email, password: 'test-password' })

  if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
  else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition

  // Adapter wrapping the real SvcPlusAccountService so edition stays pinned per runtime
  // even when Desktop and Cloud Web run side-by-side inside the same Node test process.
  const runtimeAccount = {
    getState: () => service.getState(),
    getCloudSyncStatus: () => ({ ...service.getCloudSyncStatus(), edition }),
    getTenantSessionContext: () => ({ ...service.getTenantSessionContext(), edition }),
    invokeCloudSync: (method, params, opts) => service.invokeCloudSync(method, params, opts),
  }
  const runtimeCtx = {
    get: (key) => (key === 'svcplusAccount' ? runtimeAccount : undefined),
    svcplusAccount: runtimeAccount,
  }

  return {
    ctx,
    runtimeCtx,
    service,
    account: runtimeAccount,
    dispose: () => ctx.fiber.dispose(),
  }
}

test('e2e zero-secret Desktop -> mock /acp/rpc -> Cloud Web handoff across all 5 plugins with cross-tenant isolation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xworkmate-cloud-sync-e2e-'))
  const syncRoot = join(root, 'mnt-xworkmate')
  const desktopWorkspaceDir = join(root, 'desktop-project')
  const cloudTenantRoot = join(syncRoot, 'tenants', 'tenant-alpha', 'workspaces')
  const cloudWorkspaceDir = join(cloudTenantRoot, 'proj-sync')
  mkdirSync(desktopWorkspaceDir, { recursive: true })
  mkdirSync(cloudTenantRoot, { recursive: true })

  const principalsByToken = new Map([
    ['tok_tenant_a_desktop', { active: true, accountId: 'acc-a', tenantId: 'tenant-alpha', credentialId: 'cred-a-1' }],
    ['tok_tenant_a_cloud', { active: true, accountId: 'acc-a', tenantId: 'tenant-alpha', credentialId: 'cred-a-2' }],
    ['tok_tenant_b_cloud', { active: true, accountId: 'acc-b', tenantId: 'tenant-beta', credentialId: 'cred-b-1' }],
  ])
  const handleBridgeRpc = createInProcessMockBridgeRpc({ syncRoot, principalsByToken })

  const desktop = await createSignedInRuntime({
    edition: 'desktop',
    tenantId: 'tenant-alpha',
    userId: 'user-a',
    email: 'alpha@svc.plus',
    sessionToken: 'sess_tok_alpha_desktop',
    bridgeToken: 'tok_tenant_a_desktop',
    handleBridgeRpc,
  })
  const cloudA = await createSignedInRuntime({
    edition: 'cloud-web',
    tenantId: 'tenant-alpha',
    userId: 'user-a',
    email: 'alpha@svc.plus',
    sessionToken: 'sess_tok_alpha_cloud',
    bridgeToken: 'tok_tenant_a_cloud',
    handleBridgeRpc,
  })
  const tenantB = await createSignedInRuntime({
    edition: 'cloud-web',
    tenantId: 'tenant-beta',
    userId: 'user-b',
    email: 'beta@svc.plus',
    sessionToken: 'sess_tok_beta_cloud',
    bridgeToken: 'tok_tenant_b_cloud',
    handleBridgeRpc,
  })

  try {
    // Zero DB/S3/R2 root credentials in Desktop env.
    const desktopEnv = { XWORKMATE_RUNTIME_EDITION: 'desktop' }
    const cloudEnv = {
      XWORKMATE_RUNTIME_EDITION: 'cloud-web',
      XWORKMATE_WORKSPACES_ROOT: syncRoot,
    }

    // 1) Session/task envelope push + afterSeq replay
    const pushSessionRes = await desktop.account.invokeCloudSync('xworkmate.sync.session.push', {
      sessionId: 'sess-e2e-1',
      title: 'Desktop-to-Cloud Handoff',
      expectedRevision: 0,
      events: [
        { seq: 1, kind: 'prompt', payload: { text: 'analyze repo' } },
        { seq: 2, kind: 'tool', payload: { name: 'read_file' } },
        { seq: 3, kind: 'assistant', payload: { text: 'ready on cloud web' } },
      ],
    })
    assert.equal(pushSessionRes.revision, 1)
    assert.equal(pushSessionRes.lastSeq, 3)

    // 2) Workspace files push (verify .env excluded + incremental manifest diff)
    writeFileSync(join(desktopWorkspaceDir, '.gitignore'), 'dist/\n')
    writeFileSync(join(desktopWorkspaceDir, '.env'), 'AWS_SECRET_ACCESS_KEY=super_secret_should_never_sync\n')
    writeFileSync(join(desktopWorkspaceDir, 'README.md'), '# XWorkmate Sync\n')
    mkdirSync(join(desktopWorkspaceDir, 'src'), { recursive: true })
    writeFileSync(join(desktopWorkspaceDir, 'src', 'app.ts'), 'export const v = 1\n')
    mkdirSync(join(desktopWorkspaceDir, 'dist'), { recursive: true })
    writeFileSync(join(desktopWorkspaceDir, 'dist', 'bundle.js'), 'ignored\n')

    const wsPush1 = await pushWorkspaceToCloud(desktop.runtimeCtx, {
      workspaceId: 'proj-sync',
      localDir: desktopWorkspaceDir,
      env: desktopEnv,
    })
    assert.deepEqual(wsPush1.uploaded.sort(), ['.gitignore', 'README.md', 'src/app.ts'])
    assert.ok(wsPush1.skipped.some((s) => s.path === '.env' && s.reason === 'denied-secret-or-ignored'))
    assert.ok(wsPush1.skipped.some((s) => s.path === 'dist' && s.reason === 'gitignore'))

    // Modify only src/app.ts -> incremental diff must upload ONLY src/app.ts
    writeFileSync(join(desktopWorkspaceDir, 'src', 'app.ts'), 'export const v = 2\n')
    const wsPush2 = await pushWorkspaceToCloud(desktop.runtimeCtx, {
      workspaceId: 'proj-sync',
      localDir: desktopWorkspaceDir,
      env: desktopEnv,
    })
    assert.deepEqual(wsPush2.uploaded, ['src/app.ts'])
    assert.deepEqual(wsPush2.unchanged.sort(), ['.gitignore', 'README.md'])
    assert.equal(wsPush2.revision, 2)

    // 3) Daily backup archive push on Desktop (zero S3/R2 env vars)
    const backupBytes = Buffer.from('xworkmate-daily-backup-payload-2026-12-28', 'utf8')
    const backupPush = await pushDailyBackup(desktop.runtimeCtx, {
      date: '2026-12-28',
      filename: 'daily.tar.gz',
      content: backupBytes,
      env: desktopEnv,
    })
    assert.equal(backupPush.transport, 'desktop-bridge-rpc')
    assert.equal(backupPush.tenantId, 'tenant-alpha')

    // 4) Butler memory push on Desktop (LWW merge + tombstone, zero PG DSN)
    const memSync = await syncDesktopMemoryWithCloud(desktop.runtimeCtx, {
      localEntries: [
        { id: 'mem-1', content: 'prefer pnpm', updatedAt: '2026-12-28T10:00:00.000Z', deleted: false },
        { id: 'mem-2', content: 'old note', updatedAt: '2026-12-28T10:05:00.000Z', deleted: true },
      ],
      env: desktopEnv,
    })
    assert.equal(memSync.namespace, 'tenant:tenant-alpha:user:user-a')
    assert.equal(memSync.revision, 1)
    assert.equal(memSync.tombstoneCount, 1)

    // 5) Redacted profile snapshot push via SvcPlusCloudSyncProvider (SHA-256 verified)
    const desktopProfileProvider = new SvcPlusCloudSyncProvider(desktop.account)
    const baseSnapshot = {
      schemaVersion: 1,
      snapshotId: 'snap-e2e-20261228',
      createdAt: '2026-12-28T10:10:00.000Z',
      trigger: 'manual',
      label: 'desktop-handoff',
      profileName: 'default',
      platform: 'darwin',
      dshVersion: '0.4.0-rc.1',
      plugins: [{ name: '@ai-workspace-lab/dsh-xworkmate-account', version: '0.1.0', enabled: true }],
      files: [{ path: 'cordis.patch.yml', content: 'plugins:\n  account: true\n' }],
    }
    const desktopSnapshot = {
      ...baseSnapshot,
      checksumSha256: computeSnapshotChecksum(baseSnapshot),
    }
    const profilePush = await desktopProfileProvider.pushSnapshot(desktopSnapshot)
    assert.equal(profilePush.remoteId, 'snap-e2e-20261228')

    // === Cloud Web (same tenant-alpha) pulls all 5 identically ===
    const cloudSession = await cloudA.account.invokeCloudSync('xworkmate.sync.session.pull', {
      sessionId: 'sess-e2e-1',
      afterSeq: 1,
    })
    assert.equal(cloudSession.found, true)
    assert.equal(cloudSession.revision, 1)
    assert.deepEqual(cloudSession.events.map((e) => e.seq), [2, 3])
    assert.equal(cloudSession.events[1].payload.text, 'ready on cloud web')

    const cloudWsPull = await pullWorkspaceFromCloud(cloudA.runtimeCtx, {
      workspaceId: 'proj-sync',
      localDir: cloudWorkspaceDir,
      env: cloudEnv,
    })
    assert.equal(cloudWsPull.found, true)
    assert.equal(cloudWsPull.revision, 2)
    assert.equal(readFileSync(join(cloudWorkspaceDir, 'README.md'), 'utf8'), '# XWorkmate Sync\n')
    assert.equal(readFileSync(join(cloudWorkspaceDir, 'src', 'app.ts'), 'utf8'), 'export const v = 2\n')
    assert.equal(existsSync(join(cloudWorkspaceDir, '.env')), false)

    const cloudBackupList = await listDailyBackups(cloudA.runtimeCtx, {
      date: '2026-12-28',
      env: cloudEnv,
    })
    assert.equal(cloudBackupList.transport, 'cloud-web-mount')
    assert.equal(cloudBackupList.backups.length, 1)
    const cloudBackupPull = await pullDailyBackup(cloudA.runtimeCtx, {
      date: '2026-12-28',
      filename: 'daily.tar.gz',
      expectedSha256: backupPush.sha256,
      env: cloudEnv,
    })
    assert.equal(cloudBackupPull.transport, 'cloud-web-mount')
    assert.equal(cloudBackupPull.found, true)
    assert.deepEqual(cloudBackupPull.content, backupBytes)

    const cloudMemPulled = await cloudA.account.invokeCloudSync('xworkmate.sync.memory.pull', {
      namespace: 'tenant:tenant-alpha:user:user-a',
    })
    let savedCloudMemory = []
    const cloudMemImported = await importCloudWebSyncedMemory(cloudA.runtimeCtx, {
      incomingEntries: cloudMemPulled.entries,
      loadCurrentEntries: async () => [
        { id: 'mem-1', content: 'stale older preference', updatedAt: '2026-12-28T09:00:00.000Z', deleted: false },
      ],
      saveMergedEntries: async (_ns, merged) => { savedCloudMemory = merged },
      env: cloudEnv,
    })
    assert.equal(cloudMemImported.mergedCount, 2)
    assert.equal(savedCloudMemory.find((e) => e.id === 'mem-1').content, 'prefer pnpm')
    assert.equal(savedCloudMemory.find((e) => e.id === 'mem-2').deleted, true)

    const cloudProfileProvider = new SvcPlusCloudSyncProvider(cloudA.account)
    const pulledSnapshot = await cloudProfileProvider.pullLatestSnapshot()
    assert.ok(pulledSnapshot)
    assert.equal(pulledSnapshot.snapshotId, desktopSnapshot.snapshotId)
    assert.equal(
      pulledSnapshot.checksumSha256,
      computeSnapshotChecksum(redactSnapshot(desktopSnapshot)),
    )
    assert.equal(verifySnapshotChecksum(pulledSnapshot), true)

    // === Tenant B (tenant-beta) cross-tenant isolation enforced with -32003 ===
    const crossTenantCalls = [
      ['xworkmate.sync.session.pull', { tenantId: 'tenant-alpha', sessionId: 'sess-e2e-1', afterSeq: 0 }],
      ['xworkmate.sync.workspace.manifest.pull', { tenantId: 'tenant-alpha', workspaceId: 'proj-sync' }],
      ['xworkmate.sync.backup.pull', { tenantId: 'tenant-alpha', date: '2026-12-28', filename: 'daily.tar.gz' }],
      ['xworkmate.sync.memory.pull', { namespace: 'tenant:tenant-alpha:user:user-a' }],
      ['xworkmate.sync.profile.pull', { tenantId: 'tenant-alpha', latest: true }],
    ]
    for (const [method, params] of crossTenantCalls) {
      await assert.rejects(
        () => tenantB.account.invokeCloudSync(method, params),
        (err) => err instanceof AccountsSvcPlusError && err.statusCode === 403 && err.errorCode === 'cross_tenant_forbidden',
        `Expected -32003 cross_tenant_forbidden for ${method}`,
      )
    }

    // Even without explicit params.tenantId, server derives tenant-beta -> sees 0 Tenant A records
    const betaSession = await tenantB.account.invokeCloudSync('xworkmate.sync.session.pull', {
      sessionId: 'sess-e2e-1',
    })
    assert.equal(betaSession.found, false)
    const betaProfileProvider = new SvcPlusCloudSyncProvider(tenantB.account)
    assert.equal(await betaProfileProvider.pullLatestSnapshot(), null)
  } finally {
    await desktop.dispose()
    await cloudA.dispose()
    await tenantB.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
