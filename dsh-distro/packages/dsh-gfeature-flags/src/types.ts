export type GFeatureMode = 'local_snapshot' | 'remote_ofrep'

export type FeatureFlagBackend =
  | 'flagd'
  | 'ofrep'
  | 'cloudflare-flagship'
  | 'guance-gfeature'
  | 'fallback'

export type ProviderHealthStatus = 'ready' | 'degraded' | 'fallback' | 'unconfigured'

export type FlagValueSource = 'override' | 'remote' | 'fallback'

export const DEFAULT_GFEATURE_WORKSPACE_ID = 'wksp_8270856bbed0450ca7aac1c6e9d9b1ca'
export const DEFAULT_FLAGD_PORT = 8013

export const OTEL_DELTA_ENV_CONTRACT = Object.freeze({
  opentelemetryApiVersion: '1.9.1',
  metricsTemporalityEnv: 'OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE',
  metricsTemporalityValue: 'delta',
  headersEnv: 'OTEL_EXPORTER_OTLP_HEADERS',
  headersTemplate: 'X-Token=<token>,To-Headless=true',
})

export interface GFeatureEnvConfig {
  readonly backend: FeatureFlagBackend
  readonly endpoint: string | null
  readonly clientToken: string | null
  readonly environment: string | null
  readonly project: string | null
  readonly mode: GFeatureMode
  readonly workspaceId: string
  readonly flagdEndpoint: string | null
  readonly flagdHost: string | null
  readonly flagdPort: number
  readonly ofrepEndpoint: string | null
  readonly ofrepAuthToken: string | null
  readonly flagshipEndpoint: string | null
  readonly flagshipApiToken: string | null
  readonly appVersion: string
  readonly refreshIntervalMs: number
  readonly requestTimeoutMs: number
  readonly localOverridesPath: string | null
  readonly configured: boolean
}

/**
 * Non-sensitive OpenFeature targeting context.
 * Strictly excludes raw emails, tokens, cookies, and credentials (zero PII / secret leakage).
 */
export interface FeatureFlagTargetingContext {
  readonly targetingKey?: string
  readonly tenantId?: string
  readonly role?: string
  readonly edition?: 'desktop' | 'cloud-web'
  readonly 'app.version'?: string
  readonly [key: string]: string | number | boolean | undefined
}

export interface FeatureFlagEvaluationResult<T> {
  readonly flagKey: string
  readonly value: T
  readonly variant?: string
  readonly reason: string
  readonly provider: string
  readonly errorCode?: string
}

export interface LocalFlagOverride {
  readonly key: string
  readonly value: boolean | string
  readonly reason?: string
  readonly updatedAt: string
}

export interface FeatureFlagListItem {
  readonly key: string
  readonly value: boolean | string
  readonly valueType: 'boolean' | 'string'
  readonly source: FlagValueSource
  readonly lastUpdated: string | null
  readonly hasOverride: boolean
  readonly reason?: string
}

export interface FeatureFlagSyncDelta {
  readonly added: readonly string[]
  readonly removed: readonly string[]
  readonly changed: readonly string[]
  readonly unchanged: number
  readonly total: number
}

export interface FeatureFlagSyncResult {
  readonly ok: boolean
  readonly backend: FeatureFlagBackend
  readonly mode: GFeatureMode
  readonly providerName: string
  readonly providerStatus: ProviderHealthStatus
  readonly previousRevision: string | null
  readonly revision: string | null
  readonly revisionChanged: boolean
  readonly syncedAt: string
  readonly delta: FeatureFlagSyncDelta
  readonly errorCode?: string
}

export interface FeatureFlagDiagnostics {
  readonly backend: FeatureFlagBackend
  readonly mode: GFeatureMode
  readonly providerStatus: ProviderHealthStatus
  readonly providerName: string
  readonly configured: boolean
  readonly environment: string | null
  readonly project: string | null
  readonly workspaceId: string
  readonly lastRefresh: string | null
  readonly snapshotSha256: string | null
  readonly lastErrorCode: string | null
  readonly localOverridesCount: number
  readonly localOverridesPersisted: boolean
  readonly hooksCount: number
  readonly otelContract: typeof OTEL_DELTA_ENV_CONTRACT
}

export interface FeatureFlagHealth {
  readonly ok: boolean
  readonly status: ProviderHealthStatus
  readonly backend: FeatureFlagBackend
  readonly mode: GFeatureMode
  readonly providerName: string
  readonly checkedAt: string
  readonly errorCode?: string
}

/**
 * Pluggable OpenFeature-compatible provider interface.
 * Implementations can wrap `flagd`, generic `OFREP`, `Cloudflare Flagship`,
 * `@cloudcare/gfeature-node` via `@openfeature/server-sdk`, HTTP `local_snapshot`/`remote_ofrep`,
 * or an in-memory fallback map.
 */
export interface PluggableFlagProvider {
  readonly name: string
  readonly backend?: FeatureFlagBackend
  initialize?(): Promise<void> | void
  shutdown?(): Promise<void> | void
  refresh?(): Promise<void> | void
  getSnapshotHash?(): string | null
  listFlagKeys?(): readonly string[]
  getFlagSnapshotDigestMap?(): Readonly<Record<string, string>>
  getFlagValueType?(flagKey: string): 'boolean' | 'string' | null
  evaluateBoolean(
    flagKey: string,
    fallback: boolean,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<boolean>>
  evaluateString(
    flagKey: string,
    fallback: string,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<string>>
}

export interface FeatureFlagChangedEvent {
  readonly reason:
    | 'provider-registered'
    | 'refreshed'
    | 'fallback-updated'
    | 'override-updated'
    | 'override-rolled-back'
    | 'degraded'
  readonly providerName: string
  readonly timestamp: string
  readonly flagKeys?: readonly string[]
}

export interface GFeaturePluginConfig {
  readonly backend?: FeatureFlagBackend
  readonly endpoint?: string
  readonly environment?: string
  readonly project?: string
  readonly mode?: GFeatureMode
  readonly workspaceId?: string
  readonly flagdEndpoint?: string
  readonly flagdHost?: string
  readonly flagdPort?: number
  readonly ofrepEndpoint?: string
  readonly flagshipEndpoint?: string
  readonly appVersion?: string
  readonly refreshIntervalMs?: number
  readonly requestTimeoutMs?: number
  readonly localOverridesPath?: string
  readonly fallbackFlags?: Readonly<Record<string, boolean | string>>
}
