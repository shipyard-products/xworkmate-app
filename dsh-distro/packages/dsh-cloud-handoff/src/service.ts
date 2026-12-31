import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { type Context, Service } from '@deepseek-ai/cordis'
import {
  CloudHandoffError,
  buildCloudHandoffUrl,
  collectLocalSessionSnapshotAsync,
  validateSessionId,
} from './session-collector.js'
import {
  inspectLocalSessionLength,
  materializePulledSession,
} from './host-session-sync.js'
import { runHandoffEnvPreflight, type EnvSyncPreflightLike } from './env-preflight.js'
import {
  DEFAULT_CLOUD_URL,
  type CloudHandoffConfig,
  type ExecutionMode,
  type HandoffCloudSessionSummary,
  type HandoffMaterializationSummary,
  type HandoffMemorySyncSummary,
  type HandoffMergeStrategy,
  type HandoffPullInput,
  type HandoffPullResult,
  type HandoffPushInput,
  type HandoffPushResult,
  type HandoffRelayTurnInput,
  type HandoffRelayTurnResult,
  type HandoffSessionRecord,
  type HandoffStatusPayload,
  type HandoffWorkspacePullSummary,
  type HandoffWorkspaceSyncSummary,
  type RuntimeEdition,
  type SvcPlusAccountLike,
  type SyncEventRecord,
} from './types.js'

export type { EnvSyncPreflightLike }

const STATE_SCHEMA_VERSION = 1
const DEFAULT_ENV_PREFLIGHT_TIMEOUT_MS = 2_500

interface PersistedStateFile {
  readonly v: number
  readonly sessions: HandoffSessionRecord[]
}

export interface WorkspaceSyncAdapter {
  pushWorkspaceToCloud(
    ctx: unknown,
    input: { readonly workspaceId: string; readonly localDir: string },
  ): Promise<HandoffWorkspaceSyncSummary>
  pullWorkspaceFromCloud(
    ctx: unknown,
    input: { readonly workspaceId: string; readonly localDir: string },
  ): Promise<HandoffWorkspacePullSummary>
}

export interface MemorySyncAdapter {
  syncDesktopMemoryWithCloud(
    ctx: unknown,
    input: { readonly localEntries: readonly Record<string, unknown>[] },
  ): Promise<HandoffMemorySyncSummary>
}

export interface CloudHandoffServiceDeps {
  readonly accountService?: SvcPlusAccountLike
  readonly workspaceSync?: WorkspaceSyncAdapter
  readonly memorySync?: MemorySyncAdapter
  readonly envSync?: EnvSyncPreflightLike
  readonly envPreflightTimeoutMs?: number
  readonly stateFilePath?: string
  readonly inMemoryOnly?: boolean
  readonly now?: () => number
}

function buildAdapterCtx(ctx: Context, account: SvcPlusAccountLike): unknown {
  return {
    get(key: string): unknown {
      if (key === 'svcplusAccount') return account
      try {
        const getter = (ctx as unknown as { get?: (k: string) => unknown }).get
        return typeof getter === 'function' ? getter.call(ctx, key) : undefined
      } catch {
        return undefined
      }
    },
    svcplusAccount: account,
  }
}

async function loadDefaultWorkspaceSync(): Promise<WorkspaceSyncAdapter | null> {
  try {
    const mod = await import(/* @vite-ignore */ 'dsh-isolated-workspaces/cloud-workspace-sync' as string) as Partial<WorkspaceSyncAdapter>
    if (typeof mod.pushWorkspaceToCloud === 'function' && typeof mod.pullWorkspaceFromCloud === 'function') {
      return {
        pushWorkspaceToCloud: mod.pushWorkspaceToCloud,
        pullWorkspaceFromCloud: mod.pullWorkspaceFromCloud,
      }
    }
  } catch {
    // Optional sibling plugin disabled or not installed; degrade cleanly.
  }
  return null
}

async function loadDefaultMemorySync(): Promise<MemorySyncAdapter | null> {
  try {
    const mod = await import(/* @vite-ignore */ 'dsh-butler-memory/cloud-memory-sync' as string) as Partial<MemorySyncAdapter>
    if (typeof mod.syncDesktopMemoryWithCloud === 'function') {
      return {
        syncDesktopMemoryWithCloud: mod.syncDesktopMemoryWithCloud,
      }
    }
  } catch {
    // Optional sibling plugin disabled or not installed; degrade cleanly.
  }
  return null
}

interface BridgePushSessionResponse {
  readonly ok?: boolean
  readonly tenantId?: string
  readonly sessionId?: string
  readonly revision?: number
  readonly lastSeq?: number
  readonly updatedAt?: string
}

interface BridgePullSessionResponse {
  readonly ok?: boolean
  readonly tenantId?: string
  readonly sessionId?: string
  readonly title?: string
  readonly revision?: number
  readonly lastSeq?: number
  readonly updatedAt?: string
  readonly truncated?: boolean
  readonly metadata?: Record<string, unknown>
  readonly events?: SyncEventRecord[]
}

interface BridgeListSessionsResponse {
  readonly ok?: boolean
  readonly tenantId?: string
  readonly sessions?: Array<{
    readonly sessionId?: string
    readonly title?: string
    readonly revision?: number
    readonly lastSeq?: number
    readonly updatedAt?: string
  }>
}

interface BridgeRevisionResponse {
  readonly revision?: number
}

function defaultStateFilePath(): string {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'cloud-handoff', 'state.json')
}

function resolveRuntimeEdition(env: Readonly<Record<string, string | undefined>> = process.env): RuntimeEdition {
  const raw = (env.XWORKMATE_RUNTIME_EDITION ?? '').trim().toLowerCase()
  return raw === 'cloud-web' ? 'cloud-web' : 'desktop'
}

export function resolveAccountService(ctx: Context): SvcPlusAccountLike | undefined {
  try {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter === 'function') {
      const value = getter.call(ctx, 'svcplusAccount')
      if (value && typeof (value as SvcPlusAccountLike).invokeCloudSync === 'function') {
        return value as SvcPlusAccountLike
      }
    }
  } catch {
    // Cordis 4.3 forbids un-injected property reads; handled gracefully.
  }
  try {
    const direct = (ctx as unknown as { svcplusAccount?: unknown }).svcplusAccount
    if (direct && typeof (direct as SvcPlusAccountLike).invokeCloudSync === 'function') {
      return direct as SvcPlusAccountLike
    }
  } catch {
    // Ignore proxy errors when optional service is not yet mounted.
  }
  return undefined
}

function isRpcConflictError(error: unknown): { isConflict: boolean; serverRevision?: number; message: string } {
  const msg = error instanceof Error ? error.message : String(error)
  if (!error || typeof error !== 'object') {
    return { isConflict: false, message: msg }
  }
  const err = error as { statusCode?: unknown; errorCode?: unknown; message?: unknown }
  const isConflict = err.statusCode === 409 || err.errorCode === 'sync_conflict' || /sync_conflict/i.test(msg)
  if (!isConflict) {
    return { isConflict: false, message: msg }
  }
  const revMatch = msg.match(/server revision is\s+(\d+)/i)
  const serverRevision = revMatch ? Number(revMatch[1]) : undefined
  return { isConflict: true, ...(serverRevision !== undefined ? { serverRevision } : {}), message: msg }
}

function normalizeBridgeError(error: unknown): CloudHandoffError {
  if (error instanceof CloudHandoffError) return error
  const conflict = isRpcConflictError(error)
  if (conflict.isConflict) {
    return new CloudHandoffError({
      statusCode: 409,
      errorCode: 'sync_conflict',
      message: conflict.message,
      ...(conflict.serverRevision !== undefined ? { details: { serverRevision: conflict.serverRevision } } : {}),
    })
  }
  const statusCode = typeof (error as { statusCode?: unknown })?.statusCode === 'number'
    ? (error as { statusCode: number }).statusCode
    : 502
  const errorCode = typeof (error as { errorCode?: unknown })?.errorCode === 'string'
    ? (error as { errorCode: string }).errorCode
    : 'cloud_handoff_failed'
  const message = error instanceof Error ? error.message : String(error)
  return new CloudHandoffError({ statusCode, errorCode, message })
}

function redactText(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

async function writeAtomicPrivateJson(filePath: string, payload: unknown): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  try {
    await chmod(dir, 0o700)
  } catch {
    // Best-effort POSIX permission hardening.
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
  await rename(tmpPath, filePath)
  try {
    await chmod(filePath, 0o600)
  } catch {
    // Best-effort POSIX permission hardening.
  }
}

export interface HandoffCallOptions {
  readonly accountOverride?: SvcPlusAccountLike
  readonly userScopeKey?: string
}

export class CloudHandoffService extends Service {
  readonly #config: CloudHandoffConfig
  readonly #explicitAccount: SvcPlusAccountLike | undefined
  readonly #explicitWorkspaceSync: WorkspaceSyncAdapter | undefined
  readonly #explicitMemorySync: MemorySyncAdapter | undefined
  readonly #explicitEnvSync: EnvSyncPreflightLike | undefined
  readonly #envPreflightTimeoutMs: number
  readonly #stateFilePath: string
  readonly #inMemoryOnly: boolean
  readonly #now: () => number
  readonly #sessions = new Map<string, HandoffSessionRecord>()
  readonly #scopedSessions = new Map<string, Map<string, HandoffSessionRecord>>()
  #loaded = false

  constructor(
    ctx: Context,
    config: Partial<CloudHandoffConfig> = {},
    deps: CloudHandoffServiceDeps = {},
  ) {
    super(ctx, 'cloudHandoff')
    this.#config = {
      defaultCloudUrl: (config.defaultCloudUrl ?? '').trim() || DEFAULT_CLOUD_URL,
      syncWorkspaceOnHandoff: config.syncWorkspaceOnHandoff !== false,
      syncMemoryOnHandoff: config.syncMemoryOnHandoff !== false,
    }
    this.#explicitAccount = deps.accountService
    this.#explicitWorkspaceSync = deps.workspaceSync
    this.#explicitMemorySync = deps.memorySync
    this.#explicitEnvSync = deps.envSync
    this.#envPreflightTimeoutMs =
      typeof deps.envPreflightTimeoutMs === 'number' && deps.envPreflightTimeoutMs > 0
        ? deps.envPreflightTimeoutMs
        : DEFAULT_ENV_PREFLIGHT_TIMEOUT_MS
    this.#stateFilePath = deps.stateFilePath ?? defaultStateFilePath()
    this.#inMemoryOnly = deps.inMemoryOnly === true
    this.#now = deps.now ?? (() => Date.now())
  }

  #getAccount(options?: HandoffCallOptions): SvcPlusAccountLike {
    const account = options?.accountOverride ?? this.#explicitAccount ?? resolveAccountService(this.ctx)
    if (!account) {
      throw new CloudHandoffError({
        statusCode: 503,
        errorCode: 'account_service_unavailable',
        message: 'svcplusAccount service is unavailable; ensure @ai-workspace-lab/dsh-xworkmate-account is enabled',
      })
    }
    return account
  }

  #getOptionalAccount(options?: HandoffCallOptions): SvcPlusAccountLike | undefined {
    return options?.accountOverride ?? this.#explicitAccount ?? resolveAccountService(this.ctx)
  }

  #getSessionMap(options?: HandoffCallOptions): Map<string, HandoffSessionRecord> {
    const scopeKey = options?.userScopeKey?.trim()
    if (!scopeKey) return this.#sessions
    let scoped = this.#scopedSessions.get(scopeKey)
    if (!scoped) {
      scoped = new Map<string, HandoffSessionRecord>()
      this.#scopedSessions.set(scopeKey, scoped)
    }
    return scoped
  }

  #resolveCloudBaseUrl(account?: SvcPlusAccountLike): string {
    const tenant = account?.getTenantSessionContext()
    return (tenant?.bridgeServerUrl ?? '').trim() || this.#config.defaultCloudUrl
  }

  getKnownSecretsForRedaction(extraSecrets: readonly string[] = []): readonly string[] {
    const base = this.#getOptionalAccount()?.getKnownSecretsForRedaction?.() ?? []
    return extraSecrets.length > 0 ? [...base, ...extraSecrets] : base
  }

  redactMessage(message: string, extraSecrets: readonly string[] = []): string {
    return redactText(message, this.getKnownSecretsForRedaction(extraSecrets))
  }

  async ensureLoaded(options?: HandoffCallOptions): Promise<void> {
    if (options?.userScopeKey?.trim() || resolveRuntimeEdition() === 'cloud-web') {
      return
    }
    if (this.#loaded) return
    this.#loaded = true
    if (this.#inMemoryOnly) return
    try {
      const raw = await readFile(this.#stateFilePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PersistedStateFile>
      if (Array.isArray(parsed.sessions)) {
        for (const entry of parsed.sessions) {
          if (entry && typeof entry.sessionId === 'string' && entry.sessionId.trim()) {
            this.#sessions.set(entry.sessionId, entry)
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.#sessions.clear()
      }
    }
  }

  async #persist(options?: HandoffCallOptions): Promise<void> {
    if (this.#inMemoryOnly || options?.userScopeKey?.trim() || resolveRuntimeEdition() === 'cloud-web') {
      return
    }
    const payload: PersistedStateFile = {
      v: STATE_SCHEMA_VERSION,
      sessions: [...this.#sessions.values()],
    }
    await writeAtomicPrivateJson(this.#stateFilePath, payload)
  }

  getSessionRecord(sessionId: string, options?: HandoffCallOptions): HandoffSessionRecord | undefined {
    return this.#getSessionMap(options).get(sessionId.trim())
  }

  async getStatus(options?: HandoffCallOptions): Promise<HandoffStatusPayload> {
    await this.ensureLoaded(options)
    const account = this.#getOptionalAccount(options)
    const syncStatus = account?.getCloudSyncStatus()
    const edition = syncStatus?.edition ?? resolveRuntimeEdition()
    const cloudBaseUrl = this.#resolveCloudBaseUrl(account)
    const sessionMap = this.#getSessionMap(options)
    const sessions = [...sessionMap.values()].sort((a, b) => b.lastSyncedAtMs - a.lastSyncedAtMs)
    const activeRelayCount = sessions.filter((s) => s.mode === 'cloud-relay').length

    return {
      edition,
      connected: Boolean(syncStatus?.enabled),
      bridgeEndpointHost: syncStatus?.bridgeEndpointHost ?? null,
      tenantId: syncStatus?.tenantId ?? null,
      cloudBaseUrl,
      activeRelayCount,
      sessions,
    }
  }

  async listCloudSessions(limit = 50, options?: HandoffCallOptions): Promise<{
    readonly tenantId: string | null
    readonly sessions: HandoffCloudSessionSummary[]
  }> {
    await this.ensureLoaded(options)
    const account = this.#getAccount(options)
    const sessionMap = this.#getSessionMap(options)
    const cloudBaseUrl = this.#resolveCloudBaseUrl(account)
    let res: BridgeListSessionsResponse
    try {
      res = await account.invokeCloudSync<BridgeListSessionsResponse>('xworkmate.sync.session.list', {
        limit,
      })
    } catch (error) {
      throw normalizeBridgeError(error)
    }

    const remoteSessions = Array.isArray(res.sessions) ? res.sessions : []
    const summaries: HandoffCloudSessionSummary[] = []
    for (const item of remoteSessions) {
      const id = typeof item.sessionId === 'string' ? item.sessionId.trim() : ''
      if (!id) continue
      const local = sessionMap.get(id)
      summaries.push({
        sessionId: id,
        title: (typeof item.title === 'string' && item.title.trim()) || local?.title || id,
        revision: typeof item.revision === 'number' ? item.revision : 0,
        lastSeq: typeof item.lastSeq === 'number' ? item.lastSeq : 0,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : local?.updatedAt ?? '',
        mode: local?.mode ?? 'cloud-relay',
        cloudUrl: buildCloudHandoffUrl(cloudBaseUrl, id),
        trackedLocally: Boolean(local),
        ...(local ? { localRevision: local.revision, localLastSeq: local.lastSeq } : {}),
      })
    }
    return {
      tenantId: typeof res.tenantId === 'string' ? res.tenantId : null,
      sessions: summaries,
    }
  }

  async handoffToCloud(input: HandoffPushInput, options?: HandoffCallOptions): Promise<HandoffPushResult> {
    await this.ensureLoaded(options)
    const account = this.#getAccount(options)
    const sessionMap = this.#getSessionMap(options)
    const status = account.getCloudSyncStatus()
    if (!status.enabled) {
      throw new CloudHandoffError({
        statusCode: 401,
        errorCode: 'bridge_disconnected',
        message: 'Managed bridge is disconnected; sign in via Account (accounts.svc.plus) first',
      })
    }

    let snapshot = await collectLocalSessionSnapshotAsync(this.ctx, input.sessionId, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.events ? { events: input.events } : {}),
    })

    const existing = sessionMap.get(snapshot.sessionId)
    const nowMs = this.#now()
    const nowIso = new Date(nowMs).toISOString()
    const edition = status.edition ?? resolveRuntimeEdition()
    const cloudBaseUrl = this.#resolveCloudBaseUrl(account)
    const cloudUrl = buildCloudHandoffUrl(cloudBaseUrl, snapshot.sessionId)
    const mergeStrategy: HandoffMergeStrategy = input.force ? 'force' : (input.mergeStrategy ?? 'fail')

    const envPreflight = input.skipEnvPreflight
      ? undefined
      : await runHandoffEnvPreflight({
          ctx: this.ctx,
          explicitEnvSync: this.#explicitEnvSync,
          account,
          userScopeKey: options?.userScopeKey,
          timeoutMs: this.#envPreflightTimeoutMs,
          redactMessage: (msg) => this.redactMessage(msg),
        })

    const buildPushParams = (expectedRevision?: number): Record<string, unknown> => {
      const p: Record<string, unknown> = {
        sessionId: snapshot.sessionId,
        title: snapshot.title,
        metadata: {
          ...snapshot.metadata,
          executionMode: 'cloud-relay',
          handoffSource: edition,
          handoffAt: nowIso,
        },
        events: snapshot.events,
      }
      if (expectedRevision !== undefined) {
        p.expectedRevision = expectedRevision
      }
      return p
    }

    const initialExpectedRev = mergeStrategy === 'force'
      ? undefined
      : input.expectedRevision !== undefined
        ? input.expectedRevision
        : existing?.revision

    let pushed: BridgePushSessionResponse
    let mergedFromCloud = false
    let materialized: HandoffMaterializationSummary | undefined
    try {
      pushed = await account.invokeCloudSync<BridgePushSessionResponse>(
        'xworkmate.sync.session.push',
        buildPushParams(initialExpectedRev),
      )
    } catch (error) {
      const normalized = normalizeBridgeError(error)
      if (normalized.statusCode === 409 && normalized.errorCode === 'sync_conflict' && mergeStrategy === 'pull-and-push') {
        let pulledRemote: BridgePullSessionResponse
        try {
          pulledRemote = await account.invokeCloudSync<BridgePullSessionResponse>('xworkmate.sync.session.pull', {
            sessionId: snapshot.sessionId,
            afterSeq: 0,
          })
        } catch (pullErr) {
          throw normalizeBridgeError(pullErr)
        }
        const remoteEvents = Array.isArray(pulledRemote.events) ? pulledRemote.events : []
        const remoteRevision = typeof pulledRemote.revision === 'number'
          ? pulledRemote.revision
          : Number(normalized.details?.serverRevision ?? 0)

        materialized = await materializePulledSession(this.ctx, {
          sessionId: snapshot.sessionId,
          title: (typeof pulledRemote.title === 'string' && pulledRemote.title.trim()) || snapshot.title,
          metadata: pulledRemote.metadata ?? snapshot.metadata,
          events: remoteEvents,
          workspaceDir: input.workspaceDir ?? snapshot.workspacePath,
        })

        // Re-collect merged local snapshot if available; otherwise merge remote + explicit events by seq.
        if (input.events) {
          const mergedBySeq = new Map<number, SyncEventRecord>()
          for (const ev of remoteEvents) {
            if (ev && typeof ev.seq === 'number') mergedBySeq.set(Math.trunc(ev.seq), ev)
          }
          for (const ev of snapshot.events) {
            if (ev && typeof ev.seq === 'number' && !mergedBySeq.has(Math.trunc(ev.seq))) {
              mergedBySeq.set(Math.trunc(ev.seq), ev)
            }
          }
          const mergedEvents = [...mergedBySeq.entries()].sort((a, b) => a[0] - b[0]).map(([, ev]) => ev)
          snapshot = {
            ...snapshot,
            title: (typeof pulledRemote.title === 'string' && pulledRemote.title.trim()) || snapshot.title,
            metadata: { ...(pulledRemote.metadata ?? {}), ...snapshot.metadata },
            events: mergedEvents,
          }
        } else {
          snapshot = await collectLocalSessionSnapshotAsync(this.ctx, input.sessionId, {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(pulledRemote.metadata || input.metadata
              ? { metadata: { ...(pulledRemote.metadata ?? {}), ...(input.metadata ?? {}) } }
              : {}),
          })
        }

        try {
          pushed = await account.invokeCloudSync<BridgePushSessionResponse>(
            'xworkmate.sync.session.push',
            buildPushParams(remoteRevision),
          )
          mergedFromCloud = true
        } catch (retryErr) {
          throw normalizeBridgeError(retryErr)
        }
      } else {
        throw normalized
      }
    }

    const revision = typeof pushed.revision === 'number' ? pushed.revision : (existing?.revision ?? 0) + 1
    const lastSeq = typeof pushed.lastSeq === 'number' ? pushed.lastSeq : snapshot.events.length
    const updatedAt = typeof pushed.updatedAt === 'string' ? pushed.updatedAt : nowIso

    let workspaceRevision = existing?.workspaceRevision
    let workspaceId = input.workspaceId ?? existing?.workspaceId
    let workspaceSyncSummary: HandoffWorkspaceSyncSummary | undefined
    const shouldSyncWorkspace = input.includeWorkspace ?? this.#config.syncWorkspaceOnHandoff
    const targetWorkspaceDir = (input.workspaceDir ?? snapshot.workspacePath ?? '').trim()
    if (shouldSyncWorkspace) {
      const wsId = (workspaceId ?? `ws-${snapshot.sessionId}`).trim()
      if (targetWorkspaceDir) {
        const adapter = this.#explicitWorkspaceSync ?? await loadDefaultWorkspaceSync()
        if (adapter) {
          workspaceSyncSummary = await adapter.pushWorkspaceToCloud(buildAdapterCtx(this.ctx, account), {
            workspaceId: wsId,
            localDir: targetWorkspaceDir,
          })
          workspaceId = workspaceSyncSummary.workspaceId || wsId
          workspaceRevision = workspaceSyncSummary.revision
        }
      } else if (Array.isArray(input.workspaceFiles) && input.workspaceFiles.length > 0) {
        const wsRes = await account.invokeCloudSync<BridgeRevisionResponse>(
          'xworkmate.sync.workspace.manifest.push',
          {
            workspaceId: wsId,
            files: input.workspaceFiles,
            metadata: { sourceEdition: edition, sessionId: snapshot.sessionId },
          },
        )
        workspaceId = wsId
        if (typeof wsRes.revision === 'number') workspaceRevision = wsRes.revision
        workspaceSyncSummary = {
          workspaceId: wsId,
          revision: workspaceRevision ?? 1,
          uploaded: [],
          unchanged: [],
          skipped: [],
        }
      }
    }

    let memoryRevision = existing?.memoryRevision
    let memorySyncSummary: HandoffMemorySyncSummary | undefined
    const shouldSyncMemory = input.includeMemory ?? this.#config.syncMemoryOnHandoff
    if (shouldSyncMemory && Array.isArray(input.memoryEntries) && input.memoryEntries.length > 0) {
      const adapter = this.#explicitMemorySync ?? await loadDefaultMemorySync()
      if (adapter) {
        memorySyncSummary = await adapter.syncDesktopMemoryWithCloud(buildAdapterCtx(this.ctx, account), {
          localEntries: input.memoryEntries,
        })
        memoryRevision = memorySyncSummary.revision
      } else {
        const tenant = account.getTenantSessionContext()
        const namespace = tenant.memoryNamespace
          ?? (tenant.tenantId && tenant.userId ? `tenant:${tenant.tenantId}:user:${tenant.userId}` : null)
        if (namespace) {
          const memRes = await account.invokeCloudSync<BridgeRevisionResponse>(
            'xworkmate.sync.memory.push',
            {
              namespace,
              entries: input.memoryEntries,
            },
          )
          if (typeof memRes.revision === 'number') memoryRevision = memRes.revision
          memorySyncSummary = {
            namespace,
            revision: memoryRevision ?? 1,
            mergedCount: input.memoryEntries.length,
            tombstoneCount: 0,
          }
        }
      }
    }

    const record: HandoffSessionRecord = {
      sessionId: snapshot.sessionId,
      title: snapshot.title,
      mode: 'cloud-relay',
      revision,
      lastSeq,
      updatedAt,
      sourceEdition: edition,
      cloudUrl,
      ...(workspaceId ? { workspaceId } : {}),
      ...(workspaceRevision !== undefined ? { workspaceRevision } : {}),
      ...(memoryRevision !== undefined ? { memoryRevision } : {}),
      lastSyncedAtMs: nowMs,
    }

    sessionMap.set(snapshot.sessionId, record)
    await this.#persist(options)

    return {
      ok: true,
      record,
      tenantId: typeof pushed.tenantId === 'string' ? pushed.tenantId : (status.tenantId ?? ''),
      cloudUrl,
      ...(mergedFromCloud ? { mergedFromCloud: true } : {}),
      ...(materialized ? { materialized } : {}),
      ...(workspaceSyncSummary ? { workspaceSync: workspaceSyncSummary } : {}),
      ...(memorySyncSummary ? { memorySync: memorySyncSummary } : {}),
      ...(envPreflight ? { envPreflight } : {}),
    }
  }

  async pullSession(
    input: HandoffPullInput,
    nextMode?: ExecutionMode,
    options?: HandoffCallOptions,
  ): Promise<HandoffPullResult> {
    await this.ensureLoaded(options)
    const account = this.#getAccount(options)
    const sessionMap = this.#getSessionMap(options)
    const status = account.getCloudSyncStatus()
    if (!status.enabled) {
      throw new CloudHandoffError({
        statusCode: 401,
        errorCode: 'bridge_disconnected',
        message: 'Managed bridge is disconnected; sign in via Account (accounts.svc.plus) first',
      })
    }

    const sessionId = validateSessionId(input.sessionId)
    const existing = sessionMap.get(sessionId)
    const localInfo = await inspectLocalSessionLength(this.ctx, sessionId)

    let afterSeq: number
    if (input.full) {
      afterSeq = 0
    } else if (typeof input.afterSeq === 'number' && input.afterSeq >= 0) {
      afterSeq = Math.trunc(input.afterSeq)
    } else if (localInfo.storeAvailable) {
      // On hosts with a DSH session store, trust the actual local log length:
      // missing local sessions must pull from 0 so they hydrate cleanly in place.
      afterSeq = localInfo.exists ? localInfo.eventCount : 0
    } else {
      afterSeq = existing?.lastSeq ?? 0
    }

    let pulled: BridgePullSessionResponse
    try {
      pulled = await account.invokeCloudSync<BridgePullSessionResponse>('xworkmate.sync.session.pull', {
        sessionId,
        afterSeq,
      })
    } catch (error) {
      throw normalizeBridgeError(error)
    }

    // If bridge reports a truncated incremental range, retry once from seq 0.
    if (pulled.truncated && afterSeq > 0) {
      try {
        pulled = await account.invokeCloudSync<BridgePullSessionResponse>('xworkmate.sync.session.pull', {
          sessionId,
          afterSeq: 0,
        })
      } catch (error) {
        throw normalizeBridgeError(error)
      }
    }

    const nowMs = this.#now()
    const edition = status.edition ?? resolveRuntimeEdition()
    const cloudBaseUrl = this.#resolveCloudBaseUrl(account)
    const cloudUrl = buildCloudHandoffUrl(cloudBaseUrl, sessionId)
    const revision = typeof pulled.revision === 'number' ? pulled.revision : (existing?.revision ?? 0)
    const lastSeq = typeof pulled.lastSeq === 'number' ? pulled.lastSeq : (existing?.lastSeq ?? 0)
    const title = (typeof pulled.title === 'string' && pulled.title.trim()) || existing?.title || sessionId
    const updatedAt = typeof pulled.updatedAt === 'string' ? pulled.updatedAt : new Date(nowMs).toISOString()
    const pulledEvents = Array.isArray(pulled.events) ? pulled.events : []

    const shouldPullWorkspace = input.pullWorkspace ?? Boolean(nextMode === 'local' && input.workspaceDir && (input.workspaceId ?? existing?.workspaceId))
    let workspacePull: HandoffWorkspacePullSummary | undefined
    const targetWorkspaceDir = (input.workspaceDir ?? '').trim()
    const targetWorkspaceId = (input.workspaceId ?? existing?.workspaceId ?? '').trim()
    if (shouldPullWorkspace && targetWorkspaceDir && targetWorkspaceId) {
      const adapter = this.#explicitWorkspaceSync ?? await loadDefaultWorkspaceSync()
      if (adapter) {
        workspacePull = await adapter.pullWorkspaceFromCloud(buildAdapterCtx(this.ctx, account), {
          workspaceId: targetWorkspaceId,
          localDir: targetWorkspaceDir,
        })
      }
    }

    let materialized: HandoffMaterializationSummary | undefined
    if (input.hydrateLocal !== false) {
      materialized = await materializePulledSession(this.ctx, {
        sessionId,
        title,
        metadata: pulled.metadata ?? {},
        events: pulledEvents,
        ...(targetWorkspaceDir ? { workspaceDir: targetWorkspaceDir } : {}),
      })
    }

    const record: HandoffSessionRecord = {
      sessionId,
      title,
      mode: nextMode ?? existing?.mode ?? (edition === 'cloud-web' ? 'cloud-relay' : 'local'),
      revision,
      lastSeq,
      updatedAt,
      sourceEdition: edition,
      cloudUrl,
      ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : existing?.workspaceId ? { workspaceId: existing.workspaceId } : {}),
      ...(workspacePull?.revision !== undefined
        ? { workspaceRevision: workspacePull.revision }
        : existing?.workspaceRevision !== undefined
          ? { workspaceRevision: existing.workspaceRevision }
          : {}),
      ...(existing?.memoryRevision !== undefined ? { memoryRevision: existing.memoryRevision } : {}),
      lastSyncedAtMs: nowMs,
    }

    sessionMap.set(sessionId, record)
    await this.#persist(options)

    return {
      ok: true,
      sessionId,
      title,
      tenantId: typeof pulled.tenantId === 'string' ? pulled.tenantId : (status.tenantId ?? ''),
      revision,
      lastSeq,
      updatedAt,
      truncated: Boolean(pulled.truncated),
      metadata: pulled.metadata ?? {},
      events: pulledEvents,
      record,
      ...(materialized ? { materialized } : {}),
      ...(workspacePull ? { workspacePull } : {}),
    }
  }

  async resumeLocal(input: HandoffPullInput, options?: HandoffCallOptions): Promise<HandoffPullResult> {
    return this.pullSession(input, 'local', options)
  }

  async sendRelayTurn(input: HandoffRelayTurnInput, options?: HandoffCallOptions): Promise<HandoffRelayTurnResult> {
    await this.ensureLoaded(options)
    const account = this.#getAccount(options)
    const sessionMap = this.#getSessionMap(options)
    const status = account.getCloudSyncStatus()
    if (!status.enabled) {
      throw new CloudHandoffError({
        statusCode: 401,
        errorCode: 'bridge_disconnected',
        message: 'Managed bridge is disconnected; sign in via Account (accounts.svc.plus) first',
      })
    }

    const sessionId = validateSessionId(input.sessionId)
    const content = input.content.trim()
    if (!content) {
      throw new CloudHandoffError({
        statusCode: 400,
        errorCode: 'empty_relay_content',
        message: 'Relay message content is required',
      })
    }

    let pulled: BridgePullSessionResponse
    try {
      pulled = await account.invokeCloudSync<BridgePullSessionResponse>('xworkmate.sync.session.pull', {
        sessionId,
        afterSeq: 0,
      })
    } catch (error) {
      throw normalizeBridgeError(error)
    }

    const existingEvents = Array.isArray(pulled.events) ? pulled.events : []
    const prevRevision = typeof pulled.revision === 'number' ? pulled.revision : 0
    const prevLastSeq = typeof pulled.lastSeq === 'number' ? pulled.lastSeq : existingEvents.length
    const nextSeq = prevLastSeq + 1
    const nowMs = this.#now()
    const nowIso = new Date(nowMs).toISOString()
    const edition = status.edition ?? resolveRuntimeEdition()

    const appended: SyncEventRecord = {
      seq: nextSeq,
      type: input.type?.trim() || 'message',
      role: input.role?.trim() || 'user',
      content,
      ...(input.payload ? { payload: input.payload } : {}),
      createdAt: nowIso,
    }

    const nextEvents = [...existingEvents, appended]
    let pushed: BridgePushSessionResponse
    try {
      pushed = await account.invokeCloudSync<BridgePushSessionResponse>('xworkmate.sync.session.push', {
        sessionId,
        title: pulled.title ?? sessionId,
        expectedRevision: prevRevision,
        metadata: {
          ...(pulled.metadata ?? {}),
          executionMode: 'cloud-relay',
          lastRelayEdition: edition,
          lastRelayAt: nowIso,
        },
        events: nextEvents,
      })
    } catch (error) {
      throw normalizeBridgeError(error)
    }

    // Best-effort in-place sync to local DSH session if present on this host.
    const localInfo = await inspectLocalSessionLength(this.ctx, sessionId)
    if (localInfo.exists) {
      try {
        await materializePulledSession(this.ctx, {
          sessionId,
          title: (typeof pulled.title === 'string' && pulled.title.trim()) || sessionId,
          metadata: pulled.metadata ?? {},
          events: nextEvents,
        })
      } catch {
        // Relay push succeeded remotely; keep local sync failure non-fatal here.
      }
    }

    const cloudBaseUrl = this.#resolveCloudBaseUrl(account)
    const record: HandoffSessionRecord = {
      sessionId,
      title: (typeof pulled.title === 'string' && pulled.title.trim()) || sessionId,
      mode: 'cloud-relay',
      revision: typeof pushed.revision === 'number' ? pushed.revision : prevRevision + 1,
      lastSeq: typeof pushed.lastSeq === 'number' ? pushed.lastSeq : nextSeq,
      updatedAt: typeof pushed.updatedAt === 'string' ? pushed.updatedAt : nowIso,
      sourceEdition: edition,
      cloudUrl: buildCloudHandoffUrl(cloudBaseUrl, sessionId),
      lastSyncedAtMs: nowMs,
    }

    sessionMap.set(sessionId, record)
    await this.#persist(options)

    return {
      ok: true,
      record,
      appendedSeq: nextSeq,
    }
  }

  async setSessionMode(
    rawSessionId: string,
    mode: ExecutionMode,
    options?: HandoffCallOptions,
  ): Promise<HandoffSessionRecord | null> {
    await this.ensureLoaded(options)
    const sessionMap = this.#getSessionMap(options)
    const sessionId = validateSessionId(rawSessionId)
    const existing = sessionMap.get(sessionId)
    if (!existing) return null
    const updated: HandoffSessionRecord = {
      ...existing,
      mode,
      lastSyncedAtMs: this.#now(),
    }
    sessionMap.set(sessionId, updated)
    await this.#persist(options)
    return updated
  }
}
