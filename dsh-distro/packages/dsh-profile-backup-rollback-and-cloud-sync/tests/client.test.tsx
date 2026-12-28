import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  INITIAL_BACKUP_STATUS,
  INITIAL_SNAPSHOT_INDEX,
  ProfileBackupPanel,
  apply,
  createHttpProfileBackupTransport,
  type ProfileBackupClientTransport,
} from '../src/client.js'
import type { ImportDiffReport, ProfileBackupStatus, SnapshotIndex, SnapshotSummary } from '../src/types.js'

const noopTransport: ProfileBackupClientTransport = {
  async getStatus() {
    return INITIAL_BACKUP_STATUS
  },
  async listSnapshots() {
    return INITIAL_SNAPSHOT_INDEX
  },
  async createSnapshot() {
    return {
      snapshotId: 'snap-new',
      createdAt: '2026-01-01T00:00:00.000Z',
      trigger: 'manual',
      profileName: 'default',
      platform: 'darwin',
      pluginCount: 1,
      checksumSha256: 'a'.repeat(64),
      isLkg: false,
    }
  },
  async rollback(snapshotId) {
    return {
      rolledBackTo: snapshotId,
      preRollbackSnapshotId: 'snap-pre',
      restoredFiles: ['package.json'],
      checksumSha256: 'a'.repeat(64),
    }
  },
  async markLkg() {
    return INITIAL_SNAPSHOT_INDEX
  },
  async deleteSnapshot() {
    return INITIAL_SNAPSHOT_INDEX
  },
  async previewImport() {
    return {
      mode: 'merge',
      platform: 'darwin',
      added: [],
      upgraded: [],
      downgraded: [],
      removed: [],
      skippedIncompatible: [],
      unchangedCount: 0,
    }
  },
  async applyImport() {
    return {
      applied: true,
      preImportSnapshotId: 'snap-pre-import',
      diff: {
        mode: 'merge',
        platform: 'darwin',
        added: [],
        upgraded: [],
        downgraded: [],
        removed: [],
        skippedIncompatible: [],
        unchangedCount: 0,
      },
      staging: null,
    }
  },
  async listCloudSnapshots() {
    return []
  },
  async pushCloudSnapshot() {
    return {
      provider: 'svcplus',
      snapshotId: 'snap-1',
      remoteId: 'snap-1',
      syncedAt: '2026-12-28T12:00:00.000Z',
      checksumSha256: 'a'.repeat(64),
    }
  },
  async pullCloudSnapshot() {
    return {
      provider: 'svcplus',
      found: false,
      snapshot: null,
      diff: null,
    }
  },
  exportJsonUrl: () => '/api/profile-backup/v1/export/json',
  exportZipUrl: () => '/api/profile-backup/v1/export/zip',
}

describe('ProfileBackupPanel & Settings Connector', () => {
  it('registers settings.connectors.option slot with id profile-backup-sync', () => {
    const registered: { readonly options: Record<string, unknown>; readonly Component: () => React.ReactElement }[] = []
    apply({
      slots: {
        inject: (_name: string, mount: () => () => void) => mount(),
        register: (options: Record<string, unknown>, Component: () => React.ReactElement) => {
          registered.push({ options, Component })
          return () => undefined
        },
      },
    } as unknown as Parameters<typeof apply>[0])

    expect(registered).toHaveLength(1)
    expect(registered[0]!.options).toMatchObject({
      name: 'settings.connectors.option',
      id: 'profile-backup-sync',
    })

    const Connector = registered[0]!.Component
    const html = renderToStaticMarkup(<Connector />)
    expect(html).toContain('Profile Backup &amp; Cloud Sync')
    expect(html).toContain('data-xw-profile-backup-connector')
  })

  it('renders honest Planned/Not Signed In/Connected badges, interactive svc.plus cloud controls, and 5-category diff', () => {
    const sampleIndex: SnapshotIndex = {
      version: 1,
      lkgSnapshotId: 'snap-1',
      snapshots: [
        {
          snapshotId: 'snap-1',
          createdAt: '2026-02-01T12:00:00.000Z',
          trigger: 'manual',
          label: 'Golden baseline',
          profileName: 'default',
          platform: 'darwin',
          pluginCount: 12,
          checksumSha256: 'deadbeef'.repeat(8),
          isLkg: true,
        },
      ],
    }

    const connectedStatus: ProfileBackupStatus = {
      ...INITIAL_BACKUP_STATUS,
      providers: INITIAL_BACKUP_STATUS.providers.map((p) =>
        p.id === 'svcplus'
          ? { ...p, connected: true, accountLabel: 'tenant-alpha' }
          : p,
      ),
    }

    const remoteSnapshots: SnapshotSummary[] = [
      {
        snapshotId: 'snap-remote-1',
        createdAt: '2026-12-28T11:00:00.000Z',
        trigger: 'manual',
        label: 'Cloud baseline',
        profileName: 'default',
        platform: 'linux',
        pluginCount: 22,
        checksumSha256: 'cafebabe'.repeat(8),
        isLkg: false,
      },
    ]

    const sampleDiff: ImportDiffReport = {
      mode: 'mirror',
      platform: 'darwin',
      added: [{ name: 'pkg-add', targetVersion: '1.0.0', source: 'npm' }],
      upgraded: [{ name: 'pkg-up', currentVersion: '1.0.0', targetVersion: '2.0.0', source: 'npm' }],
      downgraded: [{ name: 'pkg-down', currentVersion: '2.0.0', targetVersion: '1.5.0', source: 'npm' }],
      removed: [{ name: 'pkg-del', currentVersion: '0.9.0', source: 'npm' }],
      skippedIncompatible: [
        { name: 'pkg-win', targetVersion: '1.0.0', source: 'npm', reason: 'Requires win32' },
      ],
      unchangedCount: 5,
    }

    // Signed-out status: Planned for Apple/Google/Microsoft, Not Signed In for svcplus (NO Ready phase-2/3/4!)
    const signedOutHtml = renderToStaticMarkup(
      <ProfileBackupPanel
        transport={noopTransport}
        initialStatus={INITIAL_BACKUP_STATUS}
        initialIndex={sampleIndex}
      />,
    )
    expect(signedOutHtml).toContain('Planned')
    expect(signedOutHtml).toContain('Not Signed In')
    expect(signedOutHtml).not.toContain('Ready (phase-')

    // Connected status with remote snapshots
    const html = renderToStaticMarkup(
      <ProfileBackupPanel
        transport={noopTransport}
        initialStatus={connectedStatus}
        initialIndex={sampleIndex}
        initialDiff={sampleDiff}
        initialCloudSnapshots={remoteSnapshots}
      />,
    )

    expect(html).toContain('snap-1')
    expect(html).toContain('[LKG]')
    expect(html).toContain('Export JSON')
    expect(html).toContain('Export ZIP')
    expect(html).toContain('pkg-add')
    expect(html).toContain('pkg-up')
    expect(html).toContain('pkg-down')
    expect(html).toContain('pkg-del')
    expect(html).toContain('pkg-win')
    expect(html).toContain('Apple iCloud Drive')
    expect(html).toContain('Google Drive AppData')
    expect(html).toContain('Microsoft OneDrive AppRoot')
    expect(html).toContain('accounts.svc.plus Cloud Sync')
    expect(html).toContain('Connected')
    expect(html).toContain('Planned')
    expect(html).not.toContain('Ready (phase-')
    expect(html).toContain('Push Current/LKG to Cloud')
    expect(html).toContain('Refresh Cloud Snapshots')
    expect(html).toContain('snap-remote-1')
    expect(html).toContain('Preview Diff')
    expect(html).toContain('Pull &amp; Apply')
  })

  it('HTTP transport invokes /api/profile-backup/v1/cloud/{snapshots,push,pull}', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = []
    const origFetch = globalThis.fetch
    globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url: String(url), method, body })
      if (String(url).includes('/cloud/snapshots')) {
        return new Response(JSON.stringify({ provider: 'svcplus', snapshots: [{ snapshotId: 'snap-cloud-1' }] }), {
          status: 200,
        })
      }
      if (String(url).includes('/cloud/push')) {
        return new Response(JSON.stringify({
          provider: 'svcplus',
          snapshotId: 'snap-1',
          remoteId: 'snap-1',
          syncedAt: '2026-12-28T12:00:00Z',
          checksumSha256: 'a'.repeat(64),
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        provider: 'svcplus',
        found: true,
        snapshot: null,
        diff: { mode: 'merge', platform: 'darwin', added: [], upgraded: [], downgraded: [], removed: [], skippedIncompatible: [], unchangedCount: 1 },
      }), { status: 200 })
    })

    try {
      const transport = createHttpProfileBackupTransport()
      const list = await transport.listCloudSnapshots()
      expect(list).toHaveLength(1)
      expect(calls[0]).toMatchObject({
        url: '/api/profile-backup/v1/cloud/snapshots?provider=svcplus',
        method: 'GET',
      })

      const pushed = await transport.pushCloudSnapshot({ snapshotId: 'snap-1' })
      expect(pushed.remoteId).toBe('snap-1')
      expect(calls[1]).toMatchObject({
        url: '/api/profile-backup/v1/cloud/push',
        method: 'POST',
        body: { provider: 'svcplus', snapshotId: 'snap-1' },
      })

      const pulled = await transport.pullCloudSnapshot({ snapshotId: 'snap-cloud-1', mode: 'merge', apply: true })
      expect(pulled.found).toBe(true)
      expect(calls[2]).toMatchObject({
        url: '/api/profile-backup/v1/cloud/pull',
        method: 'POST',
        body: { provider: 'svcplus', mode: 'merge', snapshotId: 'snap-cloud-1', apply: true },
      })
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
