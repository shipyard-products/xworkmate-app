import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {
  ApplyImportResult,
  CloudSyncProviderStatus,
  ImportDiffReport,
  ImportMode,
  ProfileBackupStatus,
  RollbackResult,
  SnapshotIndex,
  SnapshotSummary,
  XWorkmateProfileSnapshotV1,
} from './types.js'

interface XWorkmateNativeGlobal {
  reportUiReady?: () => void
}

function notifyNativeUiReady(): void {
  if (typeof window === 'undefined') return
  const nativeBridge = (window as unknown as { xworkmateNative?: XWorkmateNativeGlobal })
    .xworkmateNative
  nativeBridge?.reportUiReady?.()
}

export interface CloudPushSnapshotResult {
  readonly provider: string
  readonly snapshotId: string
  readonly remoteId: string
  readonly syncedAt: string
  readonly checksumSha256: string
}

export interface CloudPullSnapshotResult {
  readonly provider: string
  readonly found: boolean
  readonly snapshot: XWorkmateProfileSnapshotV1 | null
  readonly diff: ImportDiffReport | null
  readonly result?: ApplyImportResult
}

export interface ProfileBackupClientTransport {
  getStatus(): Promise<ProfileBackupStatus>
  listSnapshots(): Promise<SnapshotIndex>
  createSnapshot(input: {
    readonly label?: string
    readonly markLkg?: boolean
  }): Promise<SnapshotSummary>
  rollback(snapshotId: string): Promise<RollbackResult>
  markLkg(snapshotId: string): Promise<SnapshotIndex>
  deleteSnapshot(snapshotId: string): Promise<SnapshotIndex>
  previewImport(input: {
    readonly snapshot: XWorkmateProfileSnapshotV1
    readonly mode: ImportMode
  }): Promise<ImportDiffReport>
  applyImport(input: {
    readonly snapshot: XWorkmateProfileSnapshotV1
    readonly mode: ImportMode
  }): Promise<ApplyImportResult>
  listCloudSnapshots(provider?: string): Promise<readonly SnapshotSummary[]>
  pushCloudSnapshot(input?: {
    readonly snapshotId?: string
    readonly provider?: string
  }): Promise<CloudPushSnapshotResult>
  pullCloudSnapshot(input?: {
    readonly snapshotId?: string
    readonly mode?: ImportMode
    readonly apply?: boolean
    readonly provider?: string
  }): Promise<CloudPullSnapshotResult>
  exportJsonUrl(snapshotId?: string): string
  exportZipUrl(snapshotId?: string): string
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  })
  const text = await response.text()
  if (!text.trim()) {
    throw new Error(`Empty response from host (HTTP ${response.status})`)
  }
  let parsed: T & { error?: string }
  try {
    parsed = JSON.parse(text) as T & { error?: string }
  } catch {
    throw new Error(`Invalid JSON response from host (HTTP ${response.status})`)
  }
  if (!response.ok) {
    throw new Error(parsed.error || `Request failed (HTTP ${response.status})`)
  }
  return parsed
}

export function createHttpProfileBackupTransport(): ProfileBackupClientTransport {
  return {
    async getStatus() {
      const data = await requestJson<{ status: ProfileBackupStatus }>(
        '/api/profile-backup/v1/status',
        { method: 'GET' },
      )
      return data.status
    },
    async listSnapshots() {
      return requestJson<SnapshotIndex>('/api/profile-backup/v1/snapshots', {
        method: 'GET',
      })
    },
    async createSnapshot(input) {
      const data = await requestJson<{ snapshot: SnapshotSummary }>(
        '/api/profile-backup/v1/snapshots',
        { method: 'POST', body: JSON.stringify({ trigger: 'manual', ...input }) },
      )
      return data.snapshot
    },
    async rollback(snapshotId) {
      const data = await requestJson<{ result: RollbackResult }>(
        '/api/profile-backup/v1/snapshots/rollback',
        { method: 'POST', body: JSON.stringify({ snapshotId }) },
      )
      return data.result
    },
    async markLkg(snapshotId) {
      return requestJson<SnapshotIndex>('/api/profile-backup/v1/snapshots/lkg', {
        method: 'POST',
        body: JSON.stringify({ snapshotId }),
      })
    },
    async deleteSnapshot(snapshotId) {
      return requestJson<SnapshotIndex>('/api/profile-backup/v1/snapshots/delete', {
        method: 'POST',
        body: JSON.stringify({ snapshotId }),
      })
    },
    async previewImport(input) {
      const data = await requestJson<{ diff: ImportDiffReport }>(
        '/api/profile-backup/v1/import/preview',
        { method: 'POST', body: JSON.stringify(input) },
      )
      return data.diff
    },
    async applyImport(input) {
      const data = await requestJson<{ result: ApplyImportResult }>(
        '/api/profile-backup/v1/import/apply',
        { method: 'POST', body: JSON.stringify({ ...input, validateStaging: true }) },
      )
      return data.result
    },
    async listCloudSnapshots(provider = 'svcplus') {
      const query = provider ? `?provider=${encodeURIComponent(provider)}` : ''
      const data = await requestJson<{ snapshots: SnapshotSummary[] }>(
        `/api/profile-backup/v1/cloud/snapshots${query}`,
        { method: 'GET' },
      )
      return Array.isArray(data.snapshots) ? data.snapshots : []
    },
    async pushCloudSnapshot(input = {}) {
      return requestJson<CloudPushSnapshotResult>('/api/profile-backup/v1/cloud/push', {
        method: 'POST',
        body: JSON.stringify({ provider: 'svcplus', ...input }),
      })
    },
    async pullCloudSnapshot(input = {}) {
      return requestJson<CloudPullSnapshotResult>('/api/profile-backup/v1/cloud/pull', {
        method: 'POST',
        body: JSON.stringify({ provider: 'svcplus', mode: 'merge', ...input }),
      })
    },
    exportJsonUrl(snapshotId) {
      return snapshotId
        ? `/api/profile-backup/v1/export/json?snapshotId=${encodeURIComponent(snapshotId)}`
        : '/api/profile-backup/v1/export/json'
    },
    exportZipUrl(snapshotId) {
      return snapshotId
        ? `/api/profile-backup/v1/export/zip?snapshotId=${encodeURIComponent(snapshotId)}`
        : '/api/profile-backup/v1/export/zip'
    },
  }
}

export const INITIAL_BACKUP_STATUS: ProfileBackupStatus = {
  dshHome: '',
  snapshotsDir: '',
  profileDir: '',
  profileName: 'default',
  edition: 'global',
  maxAutoSnapshots: 10,
  lkgSnapshotId: null,
  snapshotCount: 0,
  currentPluginsCount: 0,
  providers: [
    {
      id: 'apple',
      label: 'Apple iCloud Drive',
      edition: 'global',
      available: false,
      connected: false,
      phase: 'planned',
      note: 'Planned roadmap provider — use accounts.svc.plus Cloud Sync',
    },
    {
      id: 'google',
      label: 'Google Drive AppData',
      edition: 'global',
      available: false,
      connected: false,
      phase: 'planned',
      note: 'Planned roadmap provider — use accounts.svc.plus Cloud Sync',
    },
    {
      id: 'microsoft',
      label: 'Microsoft OneDrive AppRoot',
      edition: 'global',
      available: false,
      connected: false,
      phase: 'planned',
      note: 'Planned roadmap provider — use accounts.svc.plus Cloud Sync',
    },
    {
      id: 'svcplus',
      label: 'accounts.svc.plus Cloud Sync',
      edition: 'both',
      available: true,
      connected: false,
      phase: 'phase-4',
      note: 'Sign in via accounts.svc.plus to enable zero-secret profile cloud sync',
    },
  ],
}

export const INITIAL_SNAPSHOT_INDEX: SnapshotIndex = {
  version: 1,
  lkgSnapshotId: null,
  snapshots: [],
}

export interface ProfileBackupPanelProps {
  readonly transport?: ProfileBackupClientTransport
  readonly initialStatus?: ProfileBackupStatus
  readonly initialIndex?: SnapshotIndex
  readonly initialDiff?: ImportDiffReport | null
  readonly initialCloudSnapshots?: readonly SnapshotSummary[]
}

function triggerDownload(url: string): void {
  if (typeof document === 'undefined') return
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

function DiffCategorySection({
  title,
  tone,
  entries,
}: {
  readonly title: string
  readonly tone: string
  readonly entries: ImportDiffReport['added']
}) {
  return (
    <div style={{ padding: 8, borderRadius: 6, border: '1px solid rgba(128,128,128,0.22)' }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: tone }}>
        {title} ({entries.length})
      </div>
      {entries.length === 0 ? (
        <div style={{ fontSize: 12, opacity: 0.6 }}>None</div>
      ) : (
        <ul style={{ margin: '4px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {entries.map((entry) => (
            <li key={`${title}-${entry.name}`}>
              <code>{entry.name}</code>
              {entry.currentVersion && entry.targetVersion
                ? ` (${entry.currentVersion} → ${entry.targetVersion})`
                : entry.targetVersion
                  ? ` (${entry.targetVersion})`
                  : entry.currentVersion
                    ? ` (${entry.currentVersion})`
                    : ''}
              {entry.reason ? ` — ${entry.reason}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function CloudSyncProviderCard({
  provider,
}: {
  readonly provider: CloudSyncProviderStatus
}) {
  const isPlanned = provider.phase === 'planned' || !provider.available
  const badgeColor = provider.connected
    ? '#16a34a'
    : isPlanned
      ? '#9ca3af'
      : '#6b7280'
  const statusText = provider.connected
    ? 'Connected'
    : isPlanned
      ? 'Planned'
      : 'Not Signed In'

  return (
    <div
      data-testid={`cloud-provider-card-${provider.id}`}
      style={{
        padding: 10,
        borderRadius: 8,
        border: '1px solid rgba(128,128,128,0.25)',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>{provider.label}</strong>
        <span
          data-testid={`cloud-provider-badge-${provider.id}`}
          style={{ fontSize: 11, fontWeight: 600, color: badgeColor }}
        >
          {statusText}
        </span>
      </div>
      <div style={{ fontSize: 11, opacity: 0.75 }}>
        Edition: {provider.edition.toUpperCase()}
        {provider.accountLabel ? ` · Account: ${provider.accountLabel}` : ''}
        {' · '}
        {provider.note}
      </div>
    </div>
  )
}

export function ProfileBackupPanel(props: ProfileBackupPanelProps) {
  const [transport] = useState<ProfileBackupClientTransport>(
    () => props.transport ?? createHttpProfileBackupTransport(),
  )
  const [status, setStatus] = useState<ProfileBackupStatus>(
    () => props.initialStatus ?? INITIAL_BACKUP_STATUS,
  )
  const [index, setIndex] = useState<SnapshotIndex>(
    () => props.initialIndex ?? INITIAL_SNAPSHOT_INDEX,
  )
  const [cloudSnapshots, setCloudSnapshots] = useState<readonly SnapshotSummary[]>(
    () => props.initialCloudSnapshots ?? [],
  )
  const [backupLabel, setBackupLabel] = useState('')
  const [markNewLkg, setMarkNewLkg] = useState(false)
  const [importMode, setImportMode] = useState<ImportMode>('merge')
  const [importJsonText, setImportJsonText] = useState('')
  const [diffReport, setDiffReport] = useState<ImportDiffReport | null>(
    () => props.initialDiff ?? null,
  )
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const svcPlusProvider = status.providers.find((p) => p.id === 'svcplus')

  const refresh = useCallback(async () => {
    const [nextStatus, nextIndex] = await Promise.all([
      transport.getStatus(),
      transport.listSnapshots(),
    ])
    setStatus(nextStatus)
    setIndex(nextIndex)
  }, [transport])

  const refreshCloudSnapshots = useCallback(async () => {
    const remote = await transport.listCloudSnapshots('svcplus')
    setCloudSnapshots(remote)
    return remote
  }, [transport])

  useEffect(() => {
    notifyNativeUiReady()
    if (props.initialStatus && props.initialIndex) return
    let cancelled = false
    void refresh().catch((err) => {
      if (cancelled) return
      setErrorMessage(err instanceof Error ? err.message : String(err))
    })
    return () => {
      cancelled = true
    }
  }, [props.initialIndex, props.initialStatus, refresh])

  const handleCreateBackup = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const created = await transport.createSnapshot({
        ...(backupLabel.trim() ? { label: backupLabel.trim() } : {}),
        markLkg: markNewLkg,
      })
      setBackupLabel('')
      setMarkNewLkg(false)
      await refresh()
      setNotice(`Created snapshot ${created.snapshotId}`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRollback = async (snapshotId: string) => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const res = await transport.rollback(snapshotId)
      await refresh()
      setNotice(
        `Rolled back to ${res.rolledBackTo} (pre-rollback backup: ${res.preRollbackSnapshotId})`,
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleMarkLkg = async (snapshotId: string) => {
    setBusy(true)
    setErrorMessage(null)
    try {
      await transport.markLkg(snapshotId)
      await refresh()
      setNotice(`Marked ${snapshotId} as Last Known Good (LKG)`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (snapshotId: string) => {
    setBusy(true)
    setErrorMessage(null)
    try {
      await transport.deleteSnapshot(snapshotId)
      await refresh()
      setNotice(`Deleted snapshot ${snapshotId}`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCloudPush = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const res = await transport.pushCloudSnapshot({
        ...(index.lkgSnapshotId ? { snapshotId: index.lkgSnapshotId } : {}),
        provider: 'svcplus',
      })
      await refreshCloudSnapshots()
      setNotice(`Pushed snapshot ${res.remoteId} to accounts.svc.plus (${res.syncedAt})`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCloudRefresh = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const remote = await refreshCloudSnapshots()
      setNotice(`Loaded ${remote.length} cloud snapshot(s) from accounts.svc.plus`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCloudPreview = async (snapshotId: string) => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const res = await transport.pullCloudSnapshot({
        snapshotId,
        mode: importMode,
        apply: false,
        provider: 'svcplus',
      })
      if (!res.found || !res.diff) {
        setNotice(`Cloud snapshot ${snapshotId} was not found`)
      } else {
        setDiffReport(res.diff)
        setNotice(`Previewed dry-run diff for cloud snapshot ${snapshotId}`)
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCloudApply = async (snapshotId: string) => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const res = await transport.pullCloudSnapshot({
        snapshotId,
        mode: importMode,
        apply: true,
        provider: 'svcplus',
      })
      if (res.diff) setDiffReport(res.diff)
      await refresh()
      const preId = res.result?.preImportSnapshotId
      setNotice(
        preId
          ? `Applied cloud snapshot ${snapshotId} (pre-import backup: ${preId})`
          : `Pulled cloud snapshot ${snapshotId}`,
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const parseImportSnapshot = (): XWorkmateProfileSnapshotV1 => {
    if (!importJsonText.trim()) {
      throw new Error('Paste a snapshot JSON payload or upload a .json file first')
    }
    return JSON.parse(importJsonText) as XWorkmateProfileSnapshotV1
  }

  const handleFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    const text = await file.text()
    setImportJsonText(text)
    setDiffReport(null)
  }

  const handlePreviewDiff = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const snapshot = parseImportSnapshot()
      const diff = await transport.previewImport({ snapshot, mode: importMode })
      setDiffReport(diff)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleApplyImport = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const snapshot = parseImportSnapshot()
      const result = await transport.applyImport({ snapshot, mode: importMode })
      setDiffReport(result.diff)
      await refresh()
      setNotice(
        `Applied ${importMode} import (pre-import backup: ${result.preImportSnapshotId})`,
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      data-testid="profile-backup-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 12 }}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 16 }}>Profile Backup, Rollback &amp; Cloud Sync</h2>
          <div style={{ fontSize: 12, opacity: 0.75 }}>
            Profile: <code>{status.profileName}</code> · Plugins: {status.currentPluginsCount} ·
            Snapshots: {index.snapshots.length} · Edition: <strong>{status.edition.toUpperCase()}</strong>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            data-testid="export-json-btn"
            onClick={() => triggerDownload(transport.exportJsonUrl())}
            disabled={busy}
          >
            Export JSON
          </button>
          <button
            type="button"
            data-testid="export-zip-btn"
            onClick={() => triggerDownload(transport.exportZipUrl())}
            disabled={busy}
          >
            Export ZIP
          </button>
        </div>
      </header>

      {errorMessage ? (
        <div
          role="alert"
          style={{
            padding: '8px 12px',
            borderRadius: 6,
            background: 'rgba(220, 38, 38, 0.12)',
            color: '#dc2626',
            fontSize: 13,
          }}
        >
          {errorMessage}
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          style={{
            padding: '8px 12px',
            borderRadius: 6,
            background: 'rgba(22, 163, 74, 0.12)',
            color: '#16a34a',
            fontSize: 13,
          }}
        >
          {notice}
        </div>
      ) : null}

      <div
        data-testid="manual-backup-controls"
        style={{
          padding: 12,
          borderRadius: 8,
          border: '1px solid rgba(128,128,128,0.25)',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          alignItems: 'center',
        }}
      >
        <input
          type="text"
          value={backupLabel}
          onChange={(e) => setBackupLabel(e.target.value)}
          placeholder="Optional snapshot label (e.g. Before upgrade)"
          disabled={busy}
          style={{ flex: '1 1 220px' }}
        />
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={markNewLkg}
            onChange={(e) => setMarkNewLkg(e.target.checked)}
            disabled={busy}
          />
          Mark as LKG
        </label>
        <button
          type="button"
          data-testid="create-backup-btn"
          onClick={handleCreateBackup}
          disabled={busy}
        >
          Create Backup
        </button>
      </div>

      <div data-testid="snapshot-timeline" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>
          Snapshot Timeline (LKG: {index.lkgSnapshotId ?? 'None'})
        </h3>
        {index.snapshots.length === 0 ? (
          <div style={{ fontSize: 13, opacity: 0.7 }}>
            No snapshots yet. Create a manual backup or import a profile manifest.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {index.snapshots.map((snap) => (
              <div
                key={snap.snapshotId}
                data-testid={`snapshot-row-${snap.snapshotId}`}
                style={{
                  padding: 10,
                  borderRadius: 8,
                  border: '1px solid rgba(128,128,128,0.25)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    <code>{snap.snapshotId}</code>
                    {snap.isLkg ? (
                      <span style={{ marginLeft: 8, color: '#16a34a', fontSize: 11 }}>[LKG]</span>
                    ) : null}
                    <span style={{ marginLeft: 8, fontSize: 11, opacity: 0.7 }}>
                      ({snap.trigger})
                    </span>
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.75 }}>
                    {snap.label ? `${snap.label} · ` : ''}
                    {snap.pluginCount} plugins · {snap.platform} ·{' '}
                    {snap.createdAt} · sha256:{snap.checksumSha256.slice(0, 12)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => handleRollback(snap.snapshotId)}
                    disabled={busy}
                  >
                    Rollback
                  </button>
                  {!snap.isLkg ? (
                    <button
                      type="button"
                      onClick={() => handleMarkLkg(snap.snapshotId)}
                      disabled={busy}
                    >
                      Mark LKG
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => handleDelete(snap.snapshotId)}
                    disabled={busy || snap.isLkg}
                    title={snap.isLkg ? 'Active LKG snapshot cannot be deleted' : 'Delete snapshot'}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div
        data-testid="json-import-section"
        style={{
          padding: 12,
          borderRadius: 8,
          border: '1px solid rgba(128,128,128,0.25)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>Import Snapshot JSON (Zero-Secret Gate)</h3>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <label>
              Mode:{' '}
              <select
                value={importMode}
                onChange={(e) => setImportMode(e.target.value as ImportMode)}
                disabled={busy}
              >
                <option value="merge">Merge (Keep existing)</option>
                <option value="mirror">Mirror (Exact match)</option>
              </select>
            </label>
            <input
              type="file"
              accept=".json,application/json"
              onChange={handleFileUpload}
              disabled={busy}
            />
          </div>
        </div>

        <textarea
          rows={4}
          value={importJsonText}
          onChange={(e) => {
            setImportJsonText(e.target.value)
            setDiffReport(null)
          }}
          placeholder="Paste XWorkmateProfileSnapshotV1 JSON here..."
          disabled={busy}
          style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
        />

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            data-testid="preview-diff-btn"
            onClick={handlePreviewDiff}
            disabled={busy}
          >
            Preview Dry-Run Diff
          </button>
          <button
            type="button"
            data-testid="apply-import-btn"
            onClick={handleApplyImport}
            disabled={busy}
          >
            Validate &amp; Apply Import
          </button>
        </div>

        {diffReport ? (
          <div
            data-testid="import-diff-report"
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <div style={{ fontSize: 12, opacity: 0.8 }}>
              Dry-Run Diff ({diffReport.mode.toUpperCase()} · platform: {diffReport.platform} ·
              unchanged: {diffReport.unchangedCount})
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
              <DiffCategorySection title="Added" tone="#16a34a" entries={diffReport.added} />
              <DiffCategorySection title="Upgraded" tone="#2563eb" entries={diffReport.upgraded} />
              <DiffCategorySection title="Downgraded" tone="#d97706" entries={diffReport.downgraded} />
              <DiffCategorySection title="Removed" tone="#dc2626" entries={diffReport.removed} />
              <DiffCategorySection
                title="Skipped Incompatible"
                tone="#6b7280"
                entries={diffReport.skippedIncompatible}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div data-testid="cloud-sync-providers" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>
            Cloud Sync Providers ({status.edition === 'cn' ? 'CN Edition' : 'Global Edition'})
          </h3>
          <div data-testid="svcplus-cloud-actions" style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              data-testid="cloud-push-btn"
              onClick={handleCloudPush}
              disabled={busy || !svcPlusProvider?.connected}
            >
              Push Current/LKG to Cloud
            </button>
            <button
              type="button"
              data-testid="cloud-refresh-btn"
              onClick={handleCloudRefresh}
              disabled={busy || !svcPlusProvider?.connected}
            >
              Refresh Cloud Snapshots
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
          {status.providers.map((provider) => (
            <CloudSyncProviderCard
              key={provider.id}
              provider={provider}
            />
          ))}
        </div>

        <div
          data-testid="cloud-snapshots-list"
          style={{
            padding: 10,
            borderRadius: 8,
            border: '1px solid rgba(128,128,128,0.22)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 600 }}>
            accounts.svc.plus Remote Snapshots ({cloudSnapshots.length})
          </div>
          {cloudSnapshots.length === 0 ? (
            <div style={{ fontSize: 12, opacity: 0.7 }}>
              {svcPlusProvider?.connected
                ? 'No remote snapshots loaded yet. Click "Refresh Cloud Snapshots" or "Push Current/LKG to Cloud".'
                : 'Sign in via accounts.svc.plus to list, push, or pull remote snapshots.'}
            </div>
          ) : (
            cloudSnapshots.map((snap) => (
              <div
                key={snap.snapshotId}
                data-testid={`cloud-snapshot-row-${snap.snapshotId}`}
                style={{
                  padding: 8,
                  borderRadius: 6,
                  border: '1px solid rgba(128,128,128,0.2)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>
                    <code>{snap.snapshotId}</code>
                    {snap.label ? ` · ${snap.label}` : ''}
                  </div>
                  <div style={{ fontSize: 11, opacity: 0.75 }}>
                    {snap.pluginCount} plugins · {snap.platform} · {snap.createdAt}
                    {snap.checksumSha256 ? ` · sha256:${snap.checksumSha256.slice(0, 12)}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    data-testid={`cloud-preview-btn-${snap.snapshotId}`}
                    onClick={() => handleCloudPreview(snap.snapshotId)}
                    disabled={busy}
                  >
                    Preview Diff
                  </button>
                  <button
                    type="button"
                    data-testid={`cloud-apply-btn-${snap.snapshotId}`}
                    onClick={() => handleCloudApply(snap.snapshotId)}
                    disabled={busy}
                  >
                    Pull &amp; Apply
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  )
}

function ProfileBackupOption() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    notifyNativeUiReady()
  }, [])
  return (
    <details
      className="xw-connector-option"
      name="xworkmate-connectors"
      data-xw-profile-backup-connector
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        Profile Backup &amp; Cloud Sync <span>快照/回滚</span>
      </summary>
      {open && <ProfileBackupPanel />}
    </details>
  )
}

interface LooseSlots {
  inject(name: string, callback: () => () => void): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}

export const inject = ['slots']

export function apply(ctx: Context): void {
  const slots = (ctx as unknown as { slots?: LooseSlots }).slots
  if (!slots) return

  slots.inject('settings.connectors.option', () =>
    slots.register(
      { name: 'settings.connectors.option', id: 'profile-backup-sync', order: 20 },
      ProfileBackupOption,
    ),
  )
}
