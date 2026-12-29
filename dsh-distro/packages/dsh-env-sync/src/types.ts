export type RuntimeEdition = 'desktop' | 'cloud-web'

export const ENV_INVENTORY_SCHEMA_VERSION = 1 as const
export const DEFAULT_FEATURE_FLAG_KEY = 'xworkmate_env_sync_enabled'
export const DEFAULT_CLOUD_WEB_PUBLIC_URL = 'https://xworkmate-cloud.svc.plus'
export const DEFAULT_VAULT_ENV = 'prod'

export interface EnvToolV1 {
  readonly id: string
  readonly version: string
  readonly manager: string
  readonly detectedAt?: string
}

export interface EnvSkillV1 {
  readonly id: string
  readonly name?: string
  readonly version?: string
  readonly source?: string
  readonly logicalPath?: string
  readonly sha256?: string
}

export interface EnvWorkspaceV1 {
  readonly id: string
  readonly name?: string
  readonly logicalPath: string
  readonly gitRemote?: string
  readonly branch?: string
}

export interface EnvSecretRefV1 {
  readonly key: string
  readonly vaultPath?: string
  readonly configured: boolean
}

export interface EnvInventoryV1 {
  readonly schemaVersion: 1
  readonly deviceId: string
  readonly edition: RuntimeEdition
  readonly platform: string
  readonly arch: string
  readonly osVersion: string
  readonly reportedAt: string
  readonly tools: readonly EnvToolV1[]
  readonly skills: readonly EnvSkillV1[]
  readonly workspaces: readonly EnvWorkspaceV1[]
  readonly secretRefs: readonly EnvSecretRefV1[]
}

export interface StoredEnvSnapshotSummary {
  readonly snapshotId: string
  readonly schemaVersion: number
  readonly deviceId: string
  readonly edition: RuntimeEdition
  readonly platform: string
  readonly arch: string
  readonly osVersion: string
  readonly reportedAt: string
  readonly toolCount: number
  readonly skillCount: number
  readonly workspaceCount: number
  readonly secretRefCount: number
  readonly sizeBytes: number
  readonly checksumSha256: string
  readonly createdAt: string
}

export interface EnvSnapshotHeader {
  readonly snapshotId: string
  readonly deviceId: string
  readonly edition: RuntimeEdition
  readonly platform: string
  readonly arch: string
  readonly osVersion: string
  readonly reportedAt: string
  readonly checksumSha256: string
}

export interface EnvOSDiff {
  readonly platformDiff: boolean
  readonly archDiff: boolean
  readonly osVersionDiff: boolean
  readonly desktop?: string
  readonly cloudWeb?: string
}

export interface EnvToolChange {
  readonly id: string
  readonly desktop: EnvToolV1
  readonly cloudWeb: EnvToolV1
}

export interface EnvToolDiff {
  readonly onlyDesktop: readonly EnvToolV1[]
  readonly onlyCloudWeb: readonly EnvToolV1[]
  readonly changed: readonly EnvToolChange[]
  readonly matching: readonly EnvToolV1[]
}

export interface EnvSkillChange {
  readonly id: string
  readonly desktop: EnvSkillV1
  readonly cloudWeb: EnvSkillV1
}

export interface EnvSkillDiff {
  readonly onlyDesktop: readonly EnvSkillV1[]
  readonly onlyCloudWeb: readonly EnvSkillV1[]
  readonly changed: readonly EnvSkillChange[]
  readonly matching: readonly EnvSkillV1[]
}

export interface EnvWorkspaceChange {
  readonly id: string
  readonly desktop: EnvWorkspaceV1
  readonly cloudWeb: EnvWorkspaceV1
}

export interface EnvWorkspaceDiff {
  readonly onlyDesktop: readonly EnvWorkspaceV1[]
  readonly onlyCloudWeb: readonly EnvWorkspaceV1[]
  readonly changed: readonly EnvWorkspaceChange[]
  readonly matching: readonly EnvWorkspaceV1[]
}

export interface EnvSecretRefChange {
  readonly key: string
  readonly desktop: EnvSecretRefV1
  readonly cloudWeb: EnvSecretRefV1
}

export interface EnvSecretRefDiff {
  readonly onlyDesktop: readonly EnvSecretRefV1[]
  readonly onlyCloudWeb: readonly EnvSecretRefV1[]
  readonly changed: readonly EnvSecretRefChange[]
  readonly matching: readonly EnvSecretRefV1[]
}

export interface EnvDiffResult {
  readonly schemaVersion: number
  readonly hasDesktop: boolean
  readonly hasCloudWeb: boolean
  readonly inSync: boolean
  readonly desktop?: EnvSnapshotHeader
  readonly cloudWeb?: EnvSnapshotHeader
  readonly os: EnvOSDiff
  readonly tools: EnvToolDiff
  readonly skills: EnvSkillDiff
  readonly workspaces: EnvWorkspaceDiff
  readonly secretRefs: EnvSecretRefDiff
}

export interface EnvPushResponse {
  readonly ok: boolean
  readonly tenantId: string
  readonly accountId: string
  readonly snapshotId: string
  readonly schemaVersion: number
  readonly deviceId: string
  readonly edition: RuntimeEdition
  readonly reportedAt: string
  readonly sizeBytes: number
  readonly checksumSha256: string
  readonly createdAt: string
  readonly miseDir?: string
}

export interface EnvListResponse {
  readonly ok: boolean
  readonly tenantId: string
  readonly accountId: string
  readonly snapshots: readonly StoredEnvSnapshotSummary[]
}

export interface EnvDiffResponse {
  readonly ok: boolean
  readonly tenantId: string
  readonly accountId: string
  readonly miseDir?: string
  readonly diff: EnvDiffResult
}

export interface EnvSyncConfig {
  readonly enabled?: boolean
  readonly featureFlagKey?: string
  readonly vaultEnv?: string
  readonly deviceId?: string
  readonly secretKeys?: readonly string[]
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

export interface SvcPlusAccountLike {
  getCloudSyncStatus(): CloudSyncStatusLike
  getTenantSessionContext(): TenantSessionContextLike
  invokeCloudSync<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>
  getKnownSecretsForRedaction?(): readonly string[]
}

export interface EnvSyncStatusPayload {
  readonly edition: RuntimeEdition
  readonly enabled: boolean
  readonly featureFlagKey: string
  readonly connected: boolean
  readonly tenantId: string | null
  readonly accountId: string | null
  readonly bridgeEndpointHost: string | null
  readonly miseDir: string | null
  readonly lastScanAt: string | null
  readonly lastPushAt: string | null
  readonly lastSnapshotId: string | null
}
