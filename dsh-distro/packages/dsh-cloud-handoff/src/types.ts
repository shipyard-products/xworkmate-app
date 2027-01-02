export type ExecutionMode = 'local' | 'cloud-relay'

export type RuntimeEdition = 'desktop' | 'cloud-web'

export type EditionSetting = 'auto' | RuntimeEdition

export type HandoffDefaultMode = 'push' | 'pull'

export type AgentTeamsCapabilityStatus = 'planned' | 'preview' | 'enabled'

export type HandoffTargetMode = 'cloud-relay' | 'cloud-agent-teams'

export interface HandoffAgentTeamContext {
  readonly scenarioId?: string
  readonly teamId?: string
  readonly roleHint?: string
}

export interface HandoffCapabilities {
  readonly supportedTargetModes: readonly HandoffTargetMode[]
  readonly agentTeams: {
    readonly status: AgentTeamsCapabilityStatus
    readonly pluginId: '@nanmicoder/dsh-agent-teams'
  }
}

export const DEFAULT_CLOUD_URL = 'https://xworkmate-cloud.svc.plus'

export const DEFAULT_DESKTOP_APP_SCHEME = 'xworkmate://handoff'

export interface SyncEventRecord {
  readonly seq: number
  readonly type?: string
  readonly role?: string
  readonly content?: unknown
  readonly payload?: Record<string, unknown>
  readonly createdAt?: string
}

export interface HandoffSessionRecord {
  readonly sessionId: string
  readonly title: string
  readonly mode: ExecutionMode
  readonly targetMode?: HandoffTargetMode
  readonly agentTeamContext?: HandoffAgentTeamContext
  readonly revision: number
  readonly lastSeq: number
  readonly updatedAt: string
  readonly sourceEdition: RuntimeEdition
  readonly cloudUrl: string
  readonly workspaceId?: string
  readonly workspaceRevision?: number
  readonly memoryRevision?: number
  readonly lastSyncedAtMs: number
}

export interface HandoffCloudSessionSummary {
  readonly sessionId: string
  readonly title: string
  readonly revision: number
  readonly lastSeq: number
  readonly updatedAt: string
  readonly mode: ExecutionMode
  readonly cloudUrl: string
  readonly trackedLocally: boolean
  readonly localRevision?: number
  readonly localLastSeq?: number
}

export interface HandoffWorkspaceSyncSummary {
  readonly workspaceId: string
  readonly revision: number
  readonly uploaded: readonly string[]
  readonly unchanged: readonly string[]
  readonly skipped: readonly unknown[]
}

export interface HandoffWorkspacePullSummary {
  readonly workspaceId: string
  readonly found: boolean
  readonly revision: number
  readonly downloaded: readonly string[]
  readonly unchanged: readonly string[]
  readonly skipped: readonly unknown[]
}

export interface HandoffMemorySyncSummary {
  readonly namespace: string
  readonly revision: number
  readonly mergedCount: number
  readonly tombstoneCount: number
}

export interface HandoffEnvPreflightResult {
  readonly checked: boolean
  readonly missingTools: readonly string[]
  readonly missingSecretRefs: readonly string[]
  readonly warning?: string
}

export interface HandoffMaterializationSummary {
  readonly action: 'created' | 'appended' | 'noop' | 'skipped'
  readonly target: 'live-session' | 'persisted-session' | 'none'
  readonly sessionId: string
  readonly appendedCount: number
  readonly totalSeq: number
  readonly reason?: string
}

export type HandoffMergeStrategy = 'fail' | 'pull-and-push' | 'force'

export interface HandoffPushInput {
  readonly sessionId: string
  readonly title?: string
  readonly metadata?: Record<string, unknown>
  readonly events?: readonly SyncEventRecord[]
  readonly targetMode?: HandoffTargetMode
  readonly agentTeamContext?: HandoffAgentTeamContext
  readonly force?: boolean
  readonly mergeStrategy?: HandoffMergeStrategy
  readonly expectedRevision?: number
  readonly includeWorkspace?: boolean
  readonly workspaceId?: string
  readonly workspaceDir?: string
  readonly workspaceFiles?: readonly Record<string, unknown>[]
  readonly includeMemory?: boolean
  readonly memoryEntries?: readonly Record<string, unknown>[]
  readonly skipEnvPreflight?: boolean
}

export interface HandoffPushResult {
  readonly ok: true
  readonly record: HandoffSessionRecord
  readonly tenantId: string
  readonly cloudUrl: string
  readonly mergedFromCloud?: boolean
  readonly materialized?: HandoffMaterializationSummary
  readonly workspaceSync?: HandoffWorkspaceSyncSummary
  readonly workspaceSyncWarning?: string
  readonly memorySync?: HandoffMemorySyncSummary
  readonly envPreflight?: HandoffEnvPreflightResult
}

export interface HandoffPullInput {
  readonly sessionId: string
  readonly afterSeq?: number
  readonly full?: boolean
  readonly hydrateLocal?: boolean
  readonly pullWorkspace?: boolean
  readonly workspaceId?: string
  readonly workspaceDir?: string
}

export interface HandoffPullResult {
  readonly ok: true
  readonly sessionId: string
  readonly title: string
  readonly tenantId: string
  readonly revision: number
  readonly lastSeq: number
  readonly updatedAt: string
  readonly truncated: boolean
  readonly metadata: Record<string, unknown>
  readonly events: SyncEventRecord[]
  readonly record: HandoffSessionRecord
  readonly materialized?: HandoffMaterializationSummary
  readonly workspacePull?: HandoffWorkspacePullSummary
}

export interface HandoffRelayTurnInput {
  readonly sessionId: string
  readonly content: string
  readonly role?: string
  readonly type?: string
  readonly payload?: Record<string, unknown>
}

export interface HandoffRelayTurnResult {
  readonly ok: true
  readonly record: HandoffSessionRecord
  readonly appendedSeq: number
}

export interface HandoffStatusPayload {
  readonly edition: RuntimeEdition
  readonly connected: boolean
  readonly bridgeEndpointHost: string | null
  readonly tenantId: string | null
  readonly cloudBaseUrl: string
  readonly activeRelayCount: number
  readonly sessions: HandoffSessionRecord[]
  readonly defaultMode?: HandoffDefaultMode
  readonly syncWorkspaceOnHandoff?: boolean
  readonly syncMemoryOnHandoff?: boolean
  readonly allowPushToCloud?: boolean
  readonly allowOpenInLocalApp?: boolean
  readonly desktopAppScheme?: string
  readonly capabilities?: HandoffCapabilities
}

/**
 * Optional plugin configuration overrides before edition-specific default
 * presets (`CLOUD_HANDOFF_EDITION_DEFAULTS`) are applied.
 */
export interface CloudHandoffConfigInput {
  readonly edition?: EditionSetting
  readonly defaultMode?: HandoffDefaultMode
  readonly defaultCloudUrl?: string
  readonly desktopAppScheme?: string
  readonly syncWorkspaceOnHandoff?: boolean
  readonly syncMemoryOnHandoff?: boolean
  readonly allowPushToCloud?: boolean
  readonly allowOpenInLocalApp?: boolean
  readonly agentTeamsMode?: AgentTeamsCapabilityStatus
}

/**
 * Fully resolved per-edition Cloud Handoff configuration.
 */
export interface CloudHandoffConfig {
  readonly edition: RuntimeEdition
  readonly defaultMode: HandoffDefaultMode
  readonly defaultCloudUrl: string
  readonly desktopAppScheme: string
  readonly syncWorkspaceOnHandoff: boolean
  readonly syncMemoryOnHandoff: boolean
  readonly allowPushToCloud: boolean
  readonly allowOpenInLocalApp: boolean
  readonly agentTeamsMode: AgentTeamsCapabilityStatus
}

export const CLOUD_HANDOFF_EDITION_DEFAULTS: Readonly<Record<RuntimeEdition, CloudHandoffConfig>> = {
  desktop: {
    edition: 'desktop',
    defaultMode: 'push',
    defaultCloudUrl: DEFAULT_CLOUD_URL,
    desktopAppScheme: DEFAULT_DESKTOP_APP_SCHEME,
    syncWorkspaceOnHandoff: true,
    syncMemoryOnHandoff: true,
    allowPushToCloud: true,
    allowOpenInLocalApp: false,
    agentTeamsMode: 'planned',
  },
  'cloud-web': {
    edition: 'cloud-web',
    defaultMode: 'pull',
    defaultCloudUrl: DEFAULT_CLOUD_URL,
    desktopAppScheme: DEFAULT_DESKTOP_APP_SCHEME,
    syncWorkspaceOnHandoff: false,
    syncMemoryOnHandoff: false,
    allowPushToCloud: false,
    allowOpenInLocalApp: true,
    agentTeamsMode: 'planned',
  },
}

export interface CloudSyncStatusLike {
  readonly enabled: boolean
  readonly edition: RuntimeEdition
  readonly tenantId: string | null
  readonly bridgeEndpointHost: string | null
  readonly lastSyncAtMs: number | null
  readonly lastError: string | null
}

export interface TenantSessionContextLike {
  readonly authenticated: boolean
  readonly tenantId: string | null
  readonly userId: string | null
  readonly role: string
  readonly edition: RuntimeEdition
  readonly bridgeServerUrl: string | null
  readonly memoryNamespace: string | null
}

/**
 * Minimal duck-typed interface over `svcplusAccount` so `dsh-cloud-handoff`
 * never touches raw tokens, DB creds, or object storage secrets.
 */
export interface SvcPlusAccountLike {
  getCloudSyncStatus(): CloudSyncStatusLike
  getTenantSessionContext(): TenantSessionContextLike
  invokeCloudSync<T>(
    method: string,
    params?: Record<string, unknown>,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>
  getKnownSecretsForRedaction?(): readonly string[]
}
