export type RuntimeEdition = 'desktop' | 'cloud-web'

export const ENV_INVENTORY_SCHEMA_VERSION = 1 as const
export const DESIRED_ENV_SCHEMA_VERSION = 1 as const
export const DEFAULT_FEATURE_FLAG_KEY = 'xworkmate_env_sync_enabled'
export const DEFAULT_RECONCILE_FLAG_KEY = 'xworkmate_env_reconcile_enabled'
export const DEFAULT_VAULT_USER_KV_FLAG_KEY = 'xworkmate_vault_user_kv_enabled'
export const DEFAULT_PQC_ARCHIVE_V2_FLAG_KEY = 'xworkmate_pqc_archive_v2'
export const DEFAULT_STORAGE_QUOTA_ENFORCE_FLAG_KEY = 'xworkmate_storage_quota_enforce'
export const DEFAULT_CLOUD_WEB_PUBLIC_URL = 'https://xworkmate-cloud.svc.plus'
export const DEFAULT_VAULT_ENV = 'prod'
export const ALLOWED_VAULT_ENVS = ['sit', 'uat', 'prod'] as const
export type VaultEnv = (typeof ALLOWED_VAULT_ENVS)[number]
export const ALLOWED_VAULT_CATEGORIES = ['cli', 'mcp', 'backup', 'pqc-kek'] as const
export type VaultSecretCategory = (typeof ALLOWED_VAULT_CATEGORIES)[number]
export const MAX_VAULT_TOKEN_TTL_SECONDS = 900
export const DEFAULT_PLAYBOOKS_REPO_URL = 'https://github.com/shipyard-platform/playbooks.git'
export const DEFAULT_WINDOWS_RECONCILE_SCRIPT = 'roles/vhosts/xworkmate_dev_env/files/xworkmate-env-reconcile.ps1'

export type EnvPlatform = 'darwin' | 'linux' | 'windows'
export type EnvVersionPolicy = 'exact' | 'minor' | 'latest-stable'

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
  readonly reconcileEnabled?: boolean
  readonly reconcileFlagKey?: string
  readonly vaultUserKvEnabled?: boolean
  readonly vaultUserKvFlagKey?: string
  readonly pqcArchiveV2Enabled?: boolean
  readonly pqcArchiveV2FlagKey?: string
  readonly storageQuotaEnforceEnabled?: boolean
  readonly storageQuotaEnforceFlagKey?: string
  readonly vaultEnv?: string
  readonly deviceId?: string
  readonly secretKeys?: readonly string[]
  readonly playbooksRepoUrl?: string
  readonly windowsReconcileScriptPath?: string
  readonly miseRoot?: string
}

export interface VaultTokenExchangeResponse {
  readonly ok: boolean
  readonly env: VaultEnv
  readonly allowedPrefix: string
  readonly ttlSeconds: number
  readonly expiresAt: string
  readonly token: string
}

export interface VaultSecretMetadata {
  readonly key: string
  readonly category: VaultSecretCategory
  readonly vaultPath: string
  readonly configured: boolean
  readonly version?: number
}

export interface VaultSecretListResponse {
  readonly ok: boolean
  readonly env?: string
  readonly category: VaultSecretCategory
  readonly vaultPath?: string
  readonly keys: readonly string[]
  readonly items?: ReadonlyArray<{
    readonly key: string
    readonly vaultPath?: string
    readonly configured?: boolean
  }>
  readonly metadata?: readonly VaultSecretMetadata[]
}

export interface VaultSecretPutRequest {
  readonly category: VaultSecretCategory
  readonly key: string
  readonly value: string
}

export interface VaultSecretPutResponse {
  readonly ok: boolean
  readonly vaultPath: string
  readonly category?: VaultSecretCategory
  readonly key: string
  readonly version?: number
  readonly configured: boolean
}

export interface VaultSecretGetResponse {
  readonly ok: boolean
  readonly vaultPath: string
  readonly key: string
  readonly value: string
  readonly version?: number
}

export interface VaultSecretDeleteRequest {
  readonly category: VaultSecretCategory
  readonly key: string
}

export interface VaultSecretDeleteResponse {
  readonly ok: boolean
  readonly vaultPath: string
  readonly key: string
  readonly deleted: boolean
}

export interface DesiredEnvToolV1 {
  readonly id: string
  readonly versionPolicy: EnvVersionPolicy
  readonly version?: string
}

export interface DesiredEnvSkillV1 {
  readonly id: string
  readonly version?: string
  readonly source?: string
}

export interface DesiredEnvPluginV1 {
  readonly id: string
  readonly version?: string
  readonly enabled?: boolean
}

export interface DesiredEnvSecretRefV1 {
  readonly key: string
  readonly vaultPath?: string
}

export interface DesiredEnvPayloadV1 {
  readonly schemaVersion?: 1
  readonly tools: readonly DesiredEnvToolV1[]
  readonly skills: readonly DesiredEnvSkillV1[]
  readonly plugins: readonly DesiredEnvPluginV1[]
  readonly secretRefs: readonly DesiredEnvSecretRefV1[]
}

export interface DesiredEnvGetResponse {
  readonly ok: boolean
  readonly exists: boolean
  readonly tenantId: string
  readonly accountId: string
  readonly schemaVersion: number
  readonly revision: number
  readonly updatedAt: string
  readonly createdAt?: string
  readonly updatedByDeviceId?: string
  readonly checksumSha256?: string
  readonly desiredYaml?: string
  readonly tools: readonly DesiredEnvToolV1[]
  readonly skills: readonly DesiredEnvSkillV1[]
  readonly plugins: readonly DesiredEnvPluginV1[]
  readonly secretRefs: readonly DesiredEnvSecretRefV1[]
}

export interface DesiredEnvUpsertRequest {
  readonly desired: DesiredEnvPayloadV1
  readonly expectedRevision?: number
  readonly deviceId?: string
}

export interface DesiredEnvUpsertResponse extends DesiredEnvGetResponse {
  readonly sizeBytes?: number
}

export interface EnvReconcilePlanRequest {
  readonly targetEdition?: RuntimeEdition
  readonly platform?: EnvPlatform
}

export interface EnvReconcileMissingTool {
  readonly id: string
  readonly versionPolicy: EnvVersionPolicy
  readonly desiredVersion?: string
}

export interface EnvReconcileVersionMismatch {
  readonly id: string
  readonly versionPolicy: EnvVersionPolicy
  readonly desiredVersion: string
  readonly currentVersion: string
}

export interface EnvReconcileMissingPlugin {
  readonly id: string
  readonly version?: string
}

export interface EnvReconcilePlan {
  readonly schemaVersion: number
  readonly dryRun: boolean
  readonly source: 'desired' | 'peer-snapshot' | 'none'
  readonly targetEdition: RuntimeEdition
  readonly platform: EnvPlatform
  readonly hasTargetSnapshot: boolean
  readonly targetSnapshotId?: string
  readonly desiredRevision: number
  readonly inSync: boolean
  readonly sudoRequired: boolean
  readonly miseRoot?: string
  readonly recommendedCommand: string
  readonly recommendedArgs: readonly string[]
  readonly missingTools: readonly EnvReconcileMissingTool[]
  readonly versionMismatches: readonly EnvReconcileVersionMismatch[]
  readonly missingSkills: readonly DesiredEnvSkillV1[]
  readonly missingPlugins: readonly EnvReconcileMissingPlugin[]
  readonly missingSecretRefs: readonly DesiredEnvSecretRefV1[]
}

export interface EnvReconcilePlanResponse {
  readonly ok: boolean
  readonly tenantId: string
  readonly accountId: string
  readonly plan: EnvReconcilePlan
}

export interface EnvReconcileLkgSnapshot {
  readonly snapshotId: string
  readonly createdAt: string
  readonly reason: string
  readonly source: 'hook' | 'inventory-metadata'
}

export interface EnvReconcileApplyRequest {
  readonly confirmed: boolean
  readonly targetEdition?: RuntimeEdition
  readonly platform?: EnvPlatform
}

export interface EnvReconcileApplyResult {
  readonly ok: boolean
  readonly platform: EnvPlatform
  readonly edition: RuntimeEdition
  readonly sudoRequired: false
  readonly miseRoot?: string
  readonly command: string
  readonly exitCode: number
  readonly stdoutSummary: string
  readonly stderrSummary: string
  readonly lkgSnapshot: EnvReconcileLkgSnapshot | null
  readonly postPushSnapshotId: string | null
  readonly converged: boolean
  readonly diff: EnvDiffResult | null
  readonly appliedAt: string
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

export type StorageQuotaTier = 'free' | 'pro' | 'team'

export interface StorageQuotaSnapshot {
  readonly tier: StorageQuotaTier | string
  readonly hotUsedBytes: number
  readonly hotLimitBytes: number
  readonly archiveUsedBytes: number
  readonly archiveLimitBytes: number
  readonly retentionDays: number
  readonly enforce: boolean
  readonly byosEnabled?: boolean
  readonly prunableItems?: readonly string[]
}

export interface EnvQuotaGetResponse {
  readonly ok: boolean
  readonly tenantId: string
  readonly accountId: string
  readonly quota: StorageQuotaSnapshot
}

export interface EnvSyncStatusPayload {
  readonly edition: RuntimeEdition
  readonly platform: EnvPlatform
  readonly enabled: boolean
  readonly featureFlagKey: string
  readonly reconcileEnabled: boolean
  readonly reconcileFlagKey: string
  readonly vaultUserKvEnabled: boolean
  readonly vaultUserKvFlagKey: string
  readonly pqcArchiveV2Enabled: boolean
  readonly pqcArchiveV2FlagKey: string
  readonly storageQuotaEnforceEnabled: boolean
  readonly storageQuotaEnforceFlagKey: string
  readonly vaultEnv: string
  readonly adr03ZeroSudo: boolean
  readonly connected: boolean
  readonly tenantId: string | null
  readonly accountId: string | null
  readonly bridgeEndpointHost: string | null
  readonly miseDir: string | null
  readonly lastScanAt: string | null
  readonly lastPushAt: string | null
  readonly lastSnapshotId: string | null
  readonly lastApplyAt: string | null
  readonly lastLkgSnapshotId: string | null
}
