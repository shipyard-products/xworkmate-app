import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  listDailyBackups,
  pullDailyBackup,
  pushDailyBackup,
} from '../lib/cloud-backup-sync.js'

function createFakeBackupBridge({ authenticated = true, edition = 'desktop', tenantId = 'tenant-b' } = {}) {
  const stored = new Map()
  const rpcCalls = []
  return {
    stored,
    rpcCalls,
    ctx: {
      get(key) {
        if (key !== 'svcplusAccount') return undefined
        return {
          getTenantSessionContext: () => ({
            authenticated,
            tenantId: authenticated ? tenantId : null,
            edition,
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
            if (method === 'xworkmate.sync.backup.push') {
              const key = `${params.date}/${params.filename}`
              stored.set(key, {
                date: params.date,
                filename: params.filename,
                contentBase64: params.contentBase64,
                size: params.size,
                sha256: params.sha256,
              })
              return { ok: true, sha256: params.sha256, updatedAt: '2026-12-28T11:00:00Z' }
            }
            if (method === 'xworkmate.sync.backup.list') {
              const all = Array.from(stored.values())
                .filter((b) => !params.date || b.date === params.date)
                .map(({ date, filename, size, sha256 }) => ({ date, filename, size, sha256 }))
              return { backups: all }
            }
            if (method === 'xworkmate.sync.backup.pull') {
              const item = stored.get(`${params.date}/${params.filename}`)
              if (!item) return { found: false }
              return { found: true, contentBase64: item.contentBase64, sha256: item.sha256 }
            }
            throw new Error(`unexpected method: ${method}`)
          },
        }
      },
    },
  }
}

test('dsh-daily-backup Desktop push/list/pull works with zero S3/R2 env vars and fails closed when signed out', async () => {
  // Explicitly empty env: zero S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, XWORKMATE_R2_*
  const zeroCredEnv = {}
  const signedIn = createFakeBackupBridge({ authenticated: true, edition: 'desktop', tenantId: 'tenant-b' })
  const archivePayload = Buffer.from('xworkmate-daily-backup-payload-v1', 'utf8')

  const pushed = await pushDailyBackup(signedIn.ctx, {
    date: '2026-12-28',
    filename: 'sessions-2026-12-28.tar.gz',
    content: archivePayload,
    env: zeroCredEnv,
  })
  assert.equal(pushed.transport, 'desktop-bridge-rpc')
  assert.equal(pushed.tenantId, 'tenant-b')
  assert.equal(pushed.size, archivePayload.byteLength)
  assert.equal(signedIn.rpcCalls[0].method, 'xworkmate.sync.backup.push')

  const listed = await listDailyBackups(signedIn.ctx, { date: '2026-12-28', env: zeroCredEnv })
  assert.equal(listed.transport, 'desktop-bridge-rpc')
  assert.equal(listed.backups.length, 1)
  assert.equal(listed.backups[0].filename, 'sessions-2026-12-28.tar.gz')

  const pulled = await pullDailyBackup(signedIn.ctx, {
    date: '2026-12-28',
    filename: 'sessions-2026-12-28.tar.gz',
    expectedSha256: pushed.sha256,
    env: zeroCredEnv,
  })
  assert.equal(pulled.found, true)
  assert.equal(pulled.sha256, pushed.sha256)
  assert.equal(pulled.content.toString('utf8'), 'xworkmate-daily-backup-payload-v1')

  // Forbidden secret filename rejected
  await assert.rejects(
    pushDailyBackup(signedIn.ctx, {
      date: '2026-12-28',
      filename: '.env',
      content: 'SECRET=1',
      env: zeroCredEnv,
    }),
    /forbidden secret filename/,
  )

  // Signed-out fails closed with zero RPC calls
  const signedOut = createFakeBackupBridge({ authenticated: false, edition: 'desktop' })
  await assert.rejects(
    pushDailyBackup(signedOut.ctx, {
      date: '2026-12-28',
      filename: 'sessions.tar.gz',
      content: archivePayload,
      env: zeroCredEnv,
    }),
    /bridge_disconnected/,
  )
  assert.equal(signedOut.rpcCalls.length, 0)
})

test('dsh-daily-backup Cloud Web writes directly to tenant-isolated mount with quota guard', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-daily-backup-cw-'))
  try {
    const cloud = createFakeBackupBridge({ authenticated: true, edition: 'cloud-web', tenantId: 'tenant-cw' })
    const env = { XWORKMATE_WORKSPACES_ROOT: root, XWORKMATE_RUNTIME_EDITION: 'cloud-web' }

    const pushed = await pushDailyBackup(cloud.ctx, {
      date: '2026-12-28',
      filename: 'daily.json',
      content: '{"ok":true}',
      env,
    })
    assert.equal(pushed.transport, 'cloud-web-mount')
    assert.equal(readFileSync(pushed.mountPath, 'utf8'), '{"ok":true}')
    assert.equal(cloud.rpcCalls.length, 0)

    const listed = await listDailyBackups(cloud.ctx, { date: '2026-12-28', env })
    assert.equal(listed.backups.length, 1)

    const pulled = await pullDailyBackup(cloud.ctx, {
      date: '2026-12-28',
      filename: 'daily.json',
      expectedSha256: pushed.sha256,
      env,
    })
    assert.equal(pulled.found, true)
    assert.equal(pulled.content.toString('utf8'), '{"ok":true}')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
