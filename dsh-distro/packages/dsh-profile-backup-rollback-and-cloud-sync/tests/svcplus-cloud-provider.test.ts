import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CloudSyncDisconnectedError,
  ProfileBackupService,
  SnapshotChecksumError,
  SnapshotSecretGateError,
  SvcPlusCloudSyncProvider,
  apply,
  applyProfileBackupRoutes,
  computeSnapshotChecksum,
  createDefaultCloudSyncProviders,
  type SvcPlusCloudSyncAccountLike,
  type XWorkmateProfileSnapshotV1,
} from '../src/index.js'

const tempDirs: string[] = []
const closeHooks: (() => Promise<void>)[] = []

afterEach(async () => {
  while (closeHooks.length > 0) {
    await closeHooks.pop()!()
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeSnapshot(overrides: Partial<XWorkmateProfileSnapshotV1> = {}): XWorkmateProfileSnapshotV1 {
  const base: XWorkmateProfileSnapshotV1 = {
    schemaVersion: 1,
    snapshotId: 'snap-20261228-abc123',
    createdAt: '2026-12-28T10:00:00.000Z',
    trigger: 'manual',
    label: 'desktop baseline',
    profileName: 'default',
    platform: process.platform,
    arch: process.arch,
    dshVersion: '0.4.0-rc.1',
    edition: 'global',
    plugins: [
      {
        name: 'dsh-better-sidebar',
        version: '0.36.0',
        source: 'npm',
        specifier: '0.36.0',
        enabled: true,
      },
    ],
    files: {
      packageJson: {
        name: 'default-profile',
        dependencies: { 'dsh-better-sidebar': '0.36.0' },
      },
    },
    checksumSha256: '',
    ...overrides,
  }
  return {
    ...base,
    checksumSha256: overrides.checksumSha256 ?? computeSnapshotChecksum(base),
  }
}

function createFakeAccount(initialConnected = true) {
  let connected = initialConnected
  const store = new Map<string, XWorkmateProfileSnapshotV1>()
  let latestId: string | null = null
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []

  const account: SvcPlusCloudSyncAccountLike = {
    getCloudSyncStatus() {
      return {
        enabled: connected,
        edition: 'desktop',
        tenantId: connected ? 'tenant-alpha' : null,
        bridgeEndpointHost: connected ? 'bridge.svc.plus' : null,
        lastSyncAtMs: connected ? Date.parse('2026-12-28T10:05:00.000Z') : null,
        lastError: null,
      }
    },
    async invokeCloudSync<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      calls.push({ method, params })
      if (!connected) {
        throw new Error('bridge_disconnected')
      }
      if (method === 'xworkmate.sync.profile.push') {
        const snap = params.snapshot as XWorkmateProfileSnapshotV1
        store.set(snap.snapshotId, snap)
        latestId = snap.snapshotId
        return {
          snapshotId: snap.snapshotId,
          updatedAt: '2026-12-28T10:10:00.000Z',
        } as T
      }
      if (method === 'xworkmate.sync.profile.pull') {
        const requestedId = typeof params.snapshotId === 'string' ? params.snapshotId : latestId
        const snap = requestedId ? store.get(requestedId) ?? null : null
        return { found: Boolean(snap), snapshot: snap } as T
      }
      if (method === 'xworkmate.sync.profile.list') {
        return {
          snapshots: Array.from(store.values()).map((s) => ({
            snapshotId: s.snapshotId,
            createdAt: s.createdAt,
            trigger: s.trigger,
            label: s.label,
            profileName: s.profileName,
            platform: s.platform,
            pluginCount: s.plugins.length,
            checksumSha256: s.checksumSha256,
            isLkg: false,
          })),
        } as T
      }
      throw new Error(`Unexpected method: ${method}`)
    },
  }

  return {
    account,
    calls,
    store,
    setConnected(next: boolean) {
      connected = next
    },
  }
}

describe('SvcPlusCloudSyncProvider', () => {
  it('reflects connected/disconnected status without leaking tokens and fails closed when signed out', async () => {
    const fake = createFakeAccount(false)
    const provider = new SvcPlusCloudSyncProvider(fake.account)

    const disconnectedStatus = await provider.getStatus('global')
    expect(disconnectedStatus.connected).toBe(false)
    expect(disconnectedStatus.accountLabel).toBeUndefined()

    const snap = makeSnapshot()
    await expect(provider.pushSnapshot(snap)).rejects.toBeInstanceOf(CloudSyncDisconnectedError)
    await expect(provider.pullLatestSnapshot()).rejects.toBeInstanceOf(CloudSyncDisconnectedError)
    await expect(provider.listRemoteSnapshots()).rejects.toBeInstanceOf(CloudSyncDisconnectedError)
    expect(fake.calls).toHaveLength(0)

    fake.setConnected(true)
    const connectedStatus = await provider.getStatus('cn')
    expect(connectedStatus.connected).toBe(true)
    expect(connectedStatus.edition).toBe('cn')
    expect(connectedStatus.accountLabel).toBe('tenant-alpha')
    expect(connectedStatus.lastSyncAt).toBe('2026-12-28T10:05:00.000Z')
    expect(JSON.stringify(connectedStatus)).not.toContain('Bearer')
  })

  it('enforces zero-secret redaction gate on push and SHA-256 checksum verification on pull', async () => {
    const fake = createFakeAccount(true)
    const provider = new SvcPlusCloudSyncProvider(fake.account)

    const leakySnap = makeSnapshot({
      plugins: [
        {
          name: 'dsh-better-sidebar',
          version: '0.36.0',
          source: 'npm',
          specifier: '0.36.0',
          enabled: true,
          config: { apiKey: 'sk-live-secret-token-99999999' },
        },
      ],
    })

    await expect(provider.pushSnapshot(leakySnap)).rejects.toBeInstanceOf(SnapshotSecretGateError)
    expect(fake.calls).toHaveLength(0)

    // Clean snapshot round-trip
    const cleanSnap = makeSnapshot()
    const pushed = await provider.pushSnapshot(cleanSnap)
    expect(pushed.remoteId).toBe(cleanSnap.snapshotId)
    expect(pushed.syncedAt).toBe('2026-12-28T10:10:00.000Z')

    const list = await provider.listRemoteSnapshots()
    expect(list).toHaveLength(1)
    expect(list[0]?.snapshotId).toBe(cleanSnap.snapshotId)

    const pulled = await provider.pullLatestSnapshot()
    expect(pulled?.snapshotId).toBe(cleanSnap.snapshotId)
    expect(pulled?.checksumSha256).toBe(cleanSnap.checksumSha256)

    // Tampered remote checksum must be rejected
    fake.store.set(cleanSnap.snapshotId, {
      ...cleanSnap,
      label: 'tampered-by-mitm',
    })
    await expect(provider.pullLatestSnapshot()).rejects.toBeInstanceOf(SnapshotChecksumError)
  })

  it('wires /api/profile-backup/v1/cloud/{snapshots,push,pull} with preview diff and apply pre-import snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-svcplus-cloud-routes-'))
    tempDirs.push(root)
    const dshHome = join(root, 'dsh-home')
    const profileDir = join(dshHome, 'profiles', 'default')
    await mkdir(profileDir, { recursive: true })
    await writeFile(
      join(profileDir, 'package.json'),
      JSON.stringify({
        name: 'default-profile',
        private: true,
        dependencies: { 'dsh-better-sidebar': '0.33.0' },
      }),
    )

    const ctx = new Context()
    const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void> | void>()
    ;(ctx as unknown as { webServer: unknown }).webServer = {
      register(route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
      async verifyDesktop() {
        return true
      },
    }

    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 200 }))
    const service = new ProfileBackupService(ctx, { dshHome, edition: 'global' }, { fetchFn })
    const fake = createFakeAccount(true)
    service.registerCloudProvider(new SvcPlusCloudSyncProvider(fake.account))
    const disposeRoutes = applyProfileBackupRoutes(ctx, { service })

    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      const handler = routes.get(pathname)
      if (!handler) {
        res.statusCode = 404
        res.end('Not Found')
        return
      }
      void handler(req, res)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${port}`

    closeHooks.push(async () => {
      disposeRoutes()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await ctx.fiber.dispose()
    })

    // 1. Push current profile snapshot to cloud
    const pushRes = await fetch(`${baseUrl}/api/profile-backup/v1/cloud/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(pushRes.status).toBe(200)
    const pushJson = (await pushRes.json()) as { provider: string; remoteId: string; snapshotId: string }
    expect(pushJson.provider).toBe('svcplus')
    expect(pushJson.remoteId).toBe(pushJson.snapshotId)

    // 2. List remote snapshots
    const listRes = await fetch(`${baseUrl}/api/profile-backup/v1/cloud/snapshots`)
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { snapshots: Array<{ snapshotId: string }> }
    expect(listJson.snapshots).toHaveLength(1)

    // 3. Seed newer remote snapshot (0.36.0) and pull with preview only
    const newer = makeSnapshot({ snapshotId: 'snap-remote-036' })
    await service.getCloudProvider('svcplus')!.pushSnapshot!(newer)

    const pullPreviewRes = await fetch(`${baseUrl}/api/profile-backup/v1/cloud/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'merge' }),
    })
    expect(pullPreviewRes.status).toBe(200)
    const previewJson = (await pullPreviewRes.json()) as {
      found: boolean
      diff: { upgraded: Array<{ name: string }> }
      result?: unknown
    }
    expect(previewJson.found).toBe(true)
    expect(previewJson.diff.upgraded.map((u) => u.name)).toEqual(['dsh-better-sidebar'])
    expect(previewJson.result).toBeUndefined()

    // 4. Pull with apply: true -> creates pre-import snapshot and applies upgrade
    const pullApplyRes = await fetch(`${baseUrl}/api/profile-backup/v1/cloud/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'merge', apply: true }),
    })
    expect(pullApplyRes.status).toBe(200)
    const applyJson = (await pullApplyRes.json()) as {
      result: { applied: boolean; preImportSnapshotId: string }
    }
    expect(applyJson.result.applied).toBe(true)
    expect(applyJson.result.preImportSnapshotId).toMatch(/^snap-/)

    // 5. Signed-out -> 401 fail-closed
    fake.setConnected(false)
    const unauthRes = await fetch(`${baseUrl}/api/profile-backup/v1/cloud/snapshots`)
    expect(unauthRes.status).toBe(401)
  })

  it('accepts verified Cloud-Web SSO symbol while failing closed (403) without symbol or loopback host', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-sso-guard-'))
    tempDirs.push(root)
    const ctx = new Context()
    const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void> | void>()
    ;(ctx as unknown as { webServer: unknown }).webServer = {
      register(route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void }) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
      async verifyDesktop() {
        return false
      },
    }

    const service = new ProfileBackupService(ctx, { dshHome: root, edition: 'global' })
    const dispose = applyProfileBackupRoutes(ctx, { service })

    const invokeStatus = async (withCloudSso: boolean) => {
      let statusCode = 0
      let body = ''
      const req = {
        method: 'GET',
        url: '/api/profile-backup/v1/status',
        headers: { host: 'xworkmate-cloud.svc.plus' },
      } as unknown as IncomingMessage
      if (withCloudSso) {
        Object.defineProperty(req, Symbol.for('xworkmate.cloudSsoSession'), {
          value: { authenticated: true, tenantId: 'tenant-cloud', role: 'tenant' },
          enumerable: false,
          configurable: true,
        })
      }
      const res = {
        setHeader() {},
        end(chunk?: string) {
          if (chunk) body += chunk
        },
        get statusCode() {
          return statusCode
        },
        set statusCode(code: number) {
          statusCode = code
        },
      } as unknown as ServerResponse
      await routes.get('/api/profile-backup/v1/status')!(req, res)
      return { statusCode, body }
    }

    // Without Cloud SSO symbol and non-desktop verifyDesktop -> 403 Forbidden
    const unauth = await invokeStatus(false)
    expect(unauth.statusCode).toBe(403)

    // With verified Cloud SSO symbol -> 200 OK
    const ssoOk = await invokeStatus(true)
    expect(ssoOk.statusCode).toBe(200)

    dispose()
    await ctx.fiber.dispose()
  })

  it('registers SvcPlusCloudSyncProvider both synchronously (pre-existing svcplusAccount) and asynchronously, and marks roadmap providers planned', async () => {
    const defaults = createDefaultCloudSyncProviders()
    for (const id of ['apple', 'google', 'microsoft'] as const) {
      const p = defaults.find((d) => d.id === id)!
      const st = await p.getStatus('global')
      expect(st.available).toBe(false)
      expect(st.connected).toBe(false)
      expect(st.phase).toBe('planned')
    }

    // 1. Synchronous registration via get('svcplusAccount') with Cordis 4.3-like Proxy
    //    that throws on un-injected direct property access (`ctx.svcplusAccount`).
    const syncCtx = new Context()
    const fakeSync = createFakeAccount(true)
    const origGet = syncCtx.get.bind(syncCtx)
    const cordisProxyCtx = new Proxy(syncCtx, {
      get(target, prop, receiver) {
        if (prop === 'svcplusAccount') {
          throw new Error('cannot get property "svcplusAccount" without inject')
        }
        if (prop === 'get') {
          return (key: string) => (key === 'svcplusAccount' ? fakeSync.account : origGet(key as never))
        }
        const value = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    apply(cordisProxyCtx, { edition: 'global' })
    expect(syncCtx.profileBackup.getCloudProvider('svcplus')).toBeInstanceOf(SvcPlusCloudSyncProvider)
    const syncStatuses = await syncCtx.profileBackup.getCloudProviderStatuses()
    expect(syncStatuses.find((s) => s.id === 'svcplus')?.connected).toBe(true)
    await syncCtx.fiber.dispose()

    // 2. Asynchronous registration when svcplusAccount becomes available via ctx.inject callback
    const asyncCtx = new Context()
    const fakeAsync = createFakeAccount(true)
    const injectCallbacks: Array<{ deps: string[]; cb: (c: Context) => void }> = []
    ;(asyncCtx as unknown as { inject: (deps: string[], cb: (c: Context) => void) => void }).inject = (
      deps,
      cb,
    ) => {
      injectCallbacks.push({ deps, cb })
    }
    apply(asyncCtx, { edition: 'cn' })
    expect(asyncCtx.profileBackup.getCloudProvider('svcplus')).not.toBeInstanceOf(SvcPlusCloudSyncProvider)

    const accountHook = injectCallbacks.find((c) => c.deps.includes('svcplusAccount'))
    expect(accountHook).toBeDefined()
    const childCtx = new Context()
    const origChildGet = childCtx.get.bind(childCtx)
    const childProxy = new Proxy(childCtx, {
      get(target, prop, receiver) {
        if (prop === 'svcplusAccount') {
          throw new Error('cannot get property "svcplusAccount" without inject')
        }
        if (prop === 'get') {
          return (key: string) => (key === 'svcplusAccount' ? fakeAsync.account : origChildGet(key as never))
        }
        const value = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    accountHook!.cb(childProxy)
    expect(asyncCtx.profileBackup.getCloudProvider('svcplus')).toBeInstanceOf(SvcPlusCloudSyncProvider)
    await childCtx.fiber.dispose()
    await asyncCtx.fiber.dispose()
  })
})
