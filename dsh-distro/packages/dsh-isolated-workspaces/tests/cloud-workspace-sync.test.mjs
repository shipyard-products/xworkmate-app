import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  pullWorkspaceFromCloud,
  pushWorkspaceToCloud,
  scanWorkspaceForSync,
  sha256Buffer,
} from '../lib/cloud-workspace-sync.js'

function createBridgeMock(edition = 'desktop', tenantId = 'tenant-alpha') {
  const manifests = new Map()
  const files = new Map()
  const putCalls = []

  return {
    manifests,
    files,
    putCalls,
    ctx: {
      get(key) {
        if (key !== 'svcplusAccount') return undefined
        return {
          getTenantSessionContext: () => ({
            authenticated: true,
            tenantId,
            userId: 'usr-1',
            edition,
            bridgeServerUrl: 'https://bridge.svc.plus',
          }),
          getCloudSyncStatus: () => ({
            enabled: true,
            edition,
            tenantId,
            bridgeEndpointHost: 'bridge.svc.plus',
          }),
          async invokeCloudSync(method, params) {
            if (method === 'xworkmate.sync.workspace.manifest.pull') {
              const m = manifests.get(params.workspaceId)
              return m ? { found: true, revision: m.revision, manifest: m } : { found: false, revision: 0, manifest: null }
            }
            if (method === 'xworkmate.sync.workspace.file.put') {
              putCalls.push(params.path)
              files.set(`${params.workspaceId}:${params.path}`, {
                contentBase64: params.contentBase64,
                sha256: params.sha256,
              })
              return { ok: true }
            }
            if (method === 'xworkmate.sync.workspace.manifest.push') {
              const prev = manifests.get(params.workspaceId)
              const prevRev = prev?.revision ?? 0
              if (params.expectedRevision !== prevRev) {
                throw new Error('sync_conflict')
              }
              assert.ok(Array.isArray(params.files), 'manifest.push must send top-level files array')
              const next = {
                workspaceId: params.workspaceId,
                files: params.files,
                metadata: params.metadata ?? {},
                revision: prevRev + 1,
              }
              manifests.set(params.workspaceId, next)
              return { ok: true, revision: next.revision, files: next.files }
            }
            if (method === 'xworkmate.sync.workspace.file.get') {
              const entry = files.get(`${params.workspaceId}:${params.path}`)
              if (!entry) throw new Error('not_found')
              return entry
            }
            throw new Error(`unexpected method: ${method}`)
          },
        }
      },
    },
  }
}

test('dsh-isolated-workspaces cloud-workspace-sync excludes secrets/.gitignore, uploads incremental diff, blocks path traversal, and round-trips Desktop -> Cloud Web', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ws-sync-test-'))
  try {
    const desktopDir = join(root, 'desktop-project')
    const cloudRoot = join(root, 'cloud-mount')
    mkdirSync(join(desktopDir, 'src'), { recursive: true })
    mkdirSync(join(desktopDir, '.git'), { recursive: true })
    mkdirSync(join(desktopDir, 'node_modules', 'pkg'), { recursive: true })
    mkdirSync(join(desktopDir, 'dist'), { recursive: true })

    writeFileSync(join(desktopDir, '.gitignore'), 'dist/\n*.log\n')
    writeFileSync(join(desktopDir, 'README.md'), '# XWorkmate Sync\n')
    writeFileSync(join(desktopDir, 'src', 'app.ts'), 'export const v = 1\n')
    // Forbidden secret & ignored files that MUST NEVER be uploaded
    writeFileSync(join(desktopDir, '.env'), 'SECRET=never_upload\n')
    writeFileSync(join(desktopDir, '.env.production'), 'API_KEY=never\n')
    writeFileSync(join(desktopDir, 'server.pem'), '-----BEGIN PRIVATE KEY-----\n')
    writeFileSync(join(desktopDir, 'tls.key'), 'secret-key\n')
    writeFileSync(join(desktopDir, '.vault-token'), 'hvs.secret\n')
    writeFileSync(join(desktopDir, '.google-aistudio'), 'AIzaSecret\n')
    writeFileSync(join(desktopDir, '.guance-gfeature-token'), 'gf_tok_secret\n')
    writeFileSync(join(desktopDir, '.git', 'config'), '[core]\n')
    writeFileSync(join(desktopDir, 'node_modules', 'pkg', 'index.js'), 'module.exports={}\n')
    writeFileSync(join(desktopDir, 'dist', 'bundle.js'), 'console.log(1)\n')
    writeFileSync(join(desktopDir, 'debug.log'), 'ignored log\n')

    const scan = await scanWorkspaceForSync(desktopDir)
    const scannedPaths = scan.files.map((f) => f.path)
    assert.deepEqual(scannedPaths, ['.gitignore', 'README.md', 'src/app.ts'])

    const bridge = createBridgeMock('desktop', 'tenant-alpha')
    const push1 = await pushWorkspaceToCloud(bridge.ctx, {
      workspaceId: 'proj-alpha',
      localDir: desktopDir,
    })
    assert.equal(push1.revision, 1)
    assert.deepEqual(push1.uploaded, ['.gitignore', 'README.md', 'src/app.ts'])
    assert.deepEqual(push1.unchanged, [])
    assert.ok(!bridge.putCalls.some((p) => p.includes('.env') || p.endsWith('.pem') || p.endsWith('.key')))

    // Incremental diff: modify only src/app.ts -> only src/app.ts uploaded
    bridge.putCalls.length = 0
    writeFileSync(join(desktopDir, 'src', 'app.ts'), 'export const v = 2\n')
    const push2 = await pushWorkspaceToCloud(bridge.ctx, {
      workspaceId: 'proj-alpha',
      localDir: desktopDir,
    })
    assert.equal(push2.revision, 2)
    assert.deepEqual(push2.uploaded, ['src/app.ts'])
    assert.deepEqual(push2.unchanged, ['.gitignore', 'README.md'])
    assert.deepEqual(bridge.putCalls, ['src/app.ts'])

    // Pull on Cloud Web inside tenant root
    const cloudCtx = {
      get(key) {
        if (key !== 'svcplusAccount') return undefined
        const inner = bridge.ctx.get('svcplusAccount')
        return {
          ...inner,
          getTenantSessionContext: () => ({
            authenticated: true,
            tenantId: 'tenant-alpha',
            userId: 'usr-1',
            edition: 'cloud-web',
            bridgeServerUrl: 'https://bridge.svc.plus',
          }),
        }
      },
    }
    const cloudEnv = { XWORKMATE_WORKSPACES_ROOT: cloudRoot, XWORKMATE_RUNTIME_EDITION: 'cloud-web' }
    const pullRes = await pullWorkspaceFromCloud(cloudCtx, {
      workspaceId: 'proj-alpha',
      localDir: 'proj-alpha',
      env: cloudEnv,
    })
    assert.equal(pullRes.found, true)
    assert.deepEqual(pullRes.downloaded, ['.gitignore', 'README.md', 'src/app.ts'])
    const pulledApp = join(cloudRoot, 'tenants', 'tenant-alpha', 'workspaces', 'proj-alpha', 'src', 'app.ts')
    assert.equal(readFileSync(pulledApp, 'utf8'), 'export const v = 2\n')
    assert.equal(existsSync(join(cloudRoot, 'tenants', 'tenant-alpha', 'workspaces', 'proj-alpha', '.env')), false)

    // Path traversal blocked on Cloud Web
    await assert.rejects(
      pullWorkspaceFromCloud(cloudCtx, {
        workspaceId: 'proj-alpha',
        localDir: '../../escape',
        env: cloudEnv,
      }),
      /path escape blocked/,
    )

    // Malicious remote manifest entry with '..' blocked on Desktop
    bridge.manifests.set('evil-ws', {
      workspaceId: 'evil-ws',
      revision: 1,
      files: [{ path: '../outside.txt', sha256: sha256Buffer(Buffer.from('bad')), size: 3 }],
    })
    await assert.rejects(
      pullWorkspaceFromCloud(bridge.ctx, {
        workspaceId: 'evil-ws',
        localDir: join(root, 'desktop-pull-evil'),
      }),
      /path traversal blocked/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
