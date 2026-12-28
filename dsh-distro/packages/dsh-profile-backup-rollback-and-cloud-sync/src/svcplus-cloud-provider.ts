import { assertNoSecretsInSnapshot, redactSnapshot } from './redaction.js'
import { computeSnapshotChecksum, verifySnapshotChecksum } from './snapshot-manager.js'
import type {
  CloudSyncEdition,
  CloudSyncProvider,
  CloudSyncProviderStatus,
  SnapshotSummary,
  XWorkmateProfileSnapshotV1,
} from './types.js'

/**
 * Minimal structural contract satisfied by `@ai-workspace-lab/dsh-xworkmate-account`'s
 * `SvcPlusAccountService` (kept structural so this package does not require a hard
 * build-order dependency on `dsh-xworkmate-account`).
 */
export interface SvcPlusCloudSyncAccountLike {
  getCloudSyncStatus(): {
    readonly enabled: boolean
    readonly edition?: string
    readonly tenantId: string | null
    readonly bridgeEndpointHost?: string | null
    readonly lastSyncAtMs?: number | null
    readonly lastError?: string | null
  }
  invokeCloudSync<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>
}

export class CloudSyncDisconnectedError extends Error {
  readonly code = 'bridge_disconnected'

  constructor(message = 'accounts.svc.plus cloud sync is disconnected; sign in to sync profiles') {
    super(message)
    this.name = 'CloudSyncDisconnectedError'
  }
}

export class SnapshotChecksumError extends Error {
  readonly code = 'snapshot_checksum_mismatch'

  constructor(message = 'Remote profile snapshot failed SHA-256 checksum verification') {
    super(message)
    this.name = 'SnapshotChecksumError'
  }
}

function summarizeSnapshot(snapshot: XWorkmateProfileSnapshotV1): SnapshotSummary {
  return {
    snapshotId: snapshot.snapshotId,
    createdAt: snapshot.createdAt,
    trigger: snapshot.trigger,
    ...(snapshot.label ? { label: snapshot.label } : {}),
    profileName: snapshot.profileName,
    platform: snapshot.platform,
    pluginCount: snapshot.plugins.length,
    checksumSha256: snapshot.checksumSha256,
    isLkg: false,
  }
}

function assertConnected(account: SvcPlusCloudSyncAccountLike): void {
  const status = account.getCloudSyncStatus()
  if (!status || status.enabled !== true) {
    throw new CloudSyncDisconnectedError()
  }
}

function extractPulledSnapshot(response: unknown): XWorkmateProfileSnapshotV1 | null {
  if (!response || typeof response !== 'object') return null
  const record = response as Record<string, unknown>
  if (record.found === false) return null
  const candidate = (record.snapshot && typeof record.snapshot === 'object'
    ? record.snapshot
    : record.schemaVersion === 1
      ? record
      : null) as XWorkmateProfileSnapshotV1 | null
  return candidate
}

function extractRemoteSnapshots(response: unknown): SnapshotSummary[] {
  if (!response || typeof response !== 'object') return []
  const record = response as Record<string, unknown>
  const items = Array.isArray(record.snapshots)
    ? record.snapshots
    : Array.isArray(response)
      ? response
      : []
  const out: SnapshotSummary[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.snapshotId !== 'string' || !rec.snapshotId.trim()) continue
    out.push({
      snapshotId: rec.snapshotId,
      createdAt: typeof rec.createdAt === 'string'
        ? rec.createdAt
        : typeof rec.updatedAt === 'string'
          ? rec.updatedAt
          : '',
      trigger: rec.trigger === 'auto' || rec.trigger === 'pre-import' || rec.trigger === 'pre-rollback'
        ? rec.trigger
        : 'manual',
      ...(typeof rec.label === 'string' && rec.label ? { label: rec.label } : {}),
      profileName: typeof rec.profileName === 'string' ? rec.profileName : 'default',
      platform: typeof rec.platform === 'string' ? rec.platform : 'unknown',
      pluginCount: typeof rec.pluginCount === 'number' ? rec.pluginCount : 0,
      checksumSha256: typeof rec.checksumSha256 === 'string' ? rec.checksumSha256 : '',
      isLkg: rec.isLkg === true,
    })
  }
  return out
}

/**
 * Live `accounts.svc.plus` zero-secret profile cloud sync provider backed by
 * `ctx.svcplusAccount.invokeCloudSync('xworkmate.sync.profile.*')`.
 */
export class SvcPlusCloudSyncProvider implements CloudSyncProvider {
  readonly id = 'svcplus' as const
  readonly label = 'accounts.svc.plus Cloud Sync'
  readonly supportedEditions: readonly CloudSyncEdition[] = ['global', 'cn']
  readonly #account: SvcPlusCloudSyncAccountLike

  constructor(account: SvcPlusCloudSyncAccountLike) {
    this.#account = account
  }

  async getStatus(edition: CloudSyncEdition): Promise<CloudSyncProviderStatus> {
    const sync = this.#account.getCloudSyncStatus()
    const connected = Boolean(sync?.enabled)
    const lastSyncAt = typeof sync?.lastSyncAtMs === 'number' && Number.isFinite(sync.lastSyncAtMs)
      ? new Date(sync.lastSyncAtMs).toISOString()
      : undefined
    return {
      id: 'svcplus',
      label: this.label,
      edition: edition === 'cn' ? 'cn' : 'both',
      available: true,
      connected,
      ...(sync?.tenantId ? { accountLabel: sync.tenantId } : {}),
      ...(lastSyncAt ? { lastSyncAt } : {}),
      phase: 'phase-4',
      note: connected
        ? `Connected via managed bridge${sync.bridgeEndpointHost ? ` (${sync.bridgeEndpointHost})` : ''}`
        : 'Sign in via accounts.svc.plus to enable zero-secret profile cloud sync',
    }
  }

  async pushSnapshot(snapshot: XWorkmateProfileSnapshotV1): Promise<{
    readonly remoteId: string
    readonly syncedAt: string
  }> {
    assertConnected(this.#account)
    // Strict zero-secret gate: assert raw snapshot has no forbidden secrets/paths,
    // then redact and recompute deterministic SHA-256 checksum before transmission.
    assertNoSecretsInSnapshot(snapshot)
    const redacted = redactSnapshot(snapshot)
    assertNoSecretsInSnapshot(redacted)
    const sanitized: XWorkmateProfileSnapshotV1 = {
      ...redacted,
      checksumSha256: computeSnapshotChecksum(redacted),
    }

    const res = await this.#account.invokeCloudSync<{
      readonly snapshotId?: string
      readonly remoteId?: string
      readonly updatedAt?: string
      readonly syncedAt?: string
    }>('xworkmate.sync.profile.push', {
      snapshotId: sanitized.snapshotId,
      snapshot: sanitized,
      summary: summarizeSnapshot(sanitized),
    })

    return {
      remoteId: res?.remoteId || res?.snapshotId || sanitized.snapshotId,
      syncedAt: res?.syncedAt || res?.updatedAt || new Date().toISOString(),
    }
  }

  async pullLatestSnapshot(): Promise<XWorkmateProfileSnapshotV1 | null> {
    assertConnected(this.#account)
    const res = await this.#account.invokeCloudSync<unknown>('xworkmate.sync.profile.pull', {
      latest: true,
    })
    const snapshot = extractPulledSnapshot(res)
    if (!snapshot) return null
    if (!verifySnapshotChecksum(snapshot)) {
      throw new SnapshotChecksumError()
    }
    assertNoSecretsInSnapshot(snapshot)
    return snapshot
  }

  async pullSnapshotById(snapshotId: string): Promise<XWorkmateProfileSnapshotV1 | null> {
    assertConnected(this.#account)
    const trimmed = snapshotId.trim()
    if (!trimmed) return this.pullLatestSnapshot()
    const res = await this.#account.invokeCloudSync<unknown>('xworkmate.sync.profile.pull', {
      snapshotId: trimmed,
    })
    const snapshot = extractPulledSnapshot(res)
    if (!snapshot) return null
    if (!verifySnapshotChecksum(snapshot)) {
      throw new SnapshotChecksumError()
    }
    assertNoSecretsInSnapshot(snapshot)
    return snapshot
  }

  async listRemoteSnapshots(): Promise<readonly SnapshotSummary[]> {
    assertConnected(this.#account)
    const res = await this.#account.invokeCloudSync<unknown>('xworkmate.sync.profile.list', {})
    return extractRemoteSnapshots(res)
  }
}
