import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SvcPlusAccountService, TenantSessionContext } from '@ai-workspace-lab/dsh-xworkmate-account'
import {
  buildTargetingContextFromTenant,
  canonicalJsonStringify,
  computeJcsSha256,
  loadGFeatureEnvConfig,
  resolveFeatureFlagBackend,
  sanitizeTargetingContext,
} from './config.js'
import {
  buildSanitizedRumContext,
  createObservabilityHook,
  type FeatureFlagHook,
  type FeatureFlagHookContext,
  type ObservabilityHook,
} from './hooks.js'
import {
  FlagValidationError,
  LocalOverrideStore,
  containsSecretOrPii,
  validateFlagKey,
  validateFlagValue,
  validateOverrideReason,
} from './overrides.js'
import {
  CloudflareFlagshipProvider,
  FlagdHttpProvider,
  GFeatureHttpProvider,
  InMemoryFallbackProvider,
  OfrepHttpProvider,
  ProviderRequestError,
  createBackendProvider,
  tryCreateOpenFeatureGFeatureProvider,
  type DynamicSdkLoader,
} from './providers.js'
import { applyFeatureFlagsRoutes } from './routes.js'
import {
  FEATURE_FLAG_TOOL_SCHEMAS,
  createFeatureFlagToolMap,
  createFeatureFlagTools,
} from './tools.js'
import {
  DEFAULT_FLAGD_PORT,
  DEFAULT_GFEATURE_WORKSPACE_ID,
  OTEL_DELTA_ENV_CONTRACT,
  type FeatureFlagBackend,
  type FeatureFlagChangedEvent,
  type FeatureFlagDiagnostics,
  type FeatureFlagEvaluationResult,
  type FeatureFlagHealth,
  type FeatureFlagListItem,
  type FeatureFlagSyncResult,
  type FeatureFlagTargetingContext,
  type GFeatureEnvConfig,
  type GFeaturePluginConfig,
  type LocalFlagOverride,
  type PluggableFlagProvider,
  type ProviderHealthStatus,
} from './types.js'

export * from './types.js'
export {
  buildTargetingContextFromTenant,
  canonicalJsonStringify,
  computeJcsSha256,
  loadGFeatureEnvConfig,
  resolveFeatureFlagBackend,
  sanitizeTargetingContext,
} from './config.js'
export {
  buildSanitizedRumContext,
  createObservabilityHook,
  type CreateObservabilityHookOptions,
  type FeatureFlagHook,
  type FeatureFlagHookContext,
  type ObservabilityEvaluationRecord,
  type ObservabilityHook,
  type ObservabilityHookMetrics,
} from './hooks.js'
export {
  FlagValidationError,
  LocalOverrideStore,
  containsSecretOrPii,
  validateFlagKey,
  validateFlagValue,
  validateOverrideReason,
} from './overrides.js'
export {
  CloudflareFlagshipProvider,
  FlagdHttpProvider,
  GFeatureHttpProvider,
  InMemoryFallbackProvider,
  OfrepHttpProvider,
  ProviderRequestError,
  createBackendProvider,
  tryCreateOpenFeatureGFeatureProvider,
  type DynamicSdkLoader,
} from './providers.js'
export { applyFeatureFlagsRoutes, type FeatureFlagsRouteOptions } from './routes.js'
export {
  FEATURE_FLAG_TOOL_SCHEMAS,
  createFeatureFlagToolMap,
  createFeatureFlagTools,
  type CreateFeatureFlagToolsOptions,
  type DshFeatureFlagToolName,
  type FeatureFlagToolDescriptor,
  type FeatureFlagToolExecutionContext,
  type FeatureFlagToolResult,
  type FeatureFlagToolSchema,
} from './tools.js'
export {
  parseCliFlagValue,
  runGFeatureCli,
  type GFeatureCliOptions,
} from './cli.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    featureFlags: FeatureFlagsService
  }

  interface Events {
    'feature-flags/changed'(event: FeatureFlagChangedEvent): void
  }
}

export const name = '@ai-workspace-lab/dsh-gfeature-flags'
export const inject: string[] = []

export const Config = z.object({
  backend: z.union([
    z.const('flagd'),
    z.const('ofrep'),
    z.const('cloudflare-flagship'),
    z.const('guance-gfeature'),
    z.const('fallback'),
  ]).default('fallback'),
  endpoint: z.string(),
  environment: z.string(),
  project: z.string(),
  mode: z.union([z.const('local_snapshot'), z.const('remote_ofrep')]).default('local_snapshot'),
  workspaceId: z.string().default(DEFAULT_GFEATURE_WORKSPACE_ID),
  flagdEndpoint: z.string(),
  flagdHost: z.string(),
  flagdPort: z.number().default(DEFAULT_FLAGD_PORT),
  ofrepEndpoint: z.string(),
  flagshipEndpoint: z.string(),
  appVersion: z.string(),
  refreshIntervalMs: z.number().default(60_000),
  requestTimeoutMs: z.number().default(5_000),
  localOverridesPath: z.string(),
})

export interface FeatureFlagsServiceDeps {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchFn?: typeof fetch
  readonly provider?: PluggableFlagProvider
  readonly sdkLoader?: DynamicSdkLoader
  readonly hooks?: readonly FeatureFlagHook[]
  readonly includeDefaultObservabilityHook?: boolean
  readonly now?: () => Date
}

function onServiceAvailable(
  ctx: Context,
  serviceName: string,
  callback: (serviceCtx: Context) => () => void,
): void {
  const injectFn = (ctx as unknown as {
    inject?: (deps: string[], cb: (c: Context) => void) => void
  }).inject
  if (typeof injectFn === 'function') {
    injectFn.call(ctx, [serviceName], (serviceCtx: Context) => {
      const dispose = callback(serviceCtx)
      serviceCtx.effect(() => dispose, `dsh-gfeature-flags: ${serviceName}`)
    })
  }
}

export class FeatureFlagsService extends Service {
  readonly #envConfig: GFeatureEnvConfig
  readonly #fallbackProvider: InMemoryFallbackProvider
  readonly #overrideStore: LocalOverrideStore
  readonly #fetchFn: typeof fetch
  readonly #sdkLoader: DynamicSdkLoader | undefined
  readonly #now: () => Date
  readonly #hooks: FeatureFlagHook[] = []
  readonly #observabilityHook: ObservabilityHook | null
  readonly #forbiddenSecrets: readonly (string | null | undefined)[]
  #activeProvider: PluggableFlagProvider
  #activeBackend: FeatureFlagBackend
  #status: ProviderHealthStatus
  #lastRefresh: string | null = null
  #lastErrorCode: string | null = null
  #disposed = false

  constructor(
    ctx: Context,
    config: Partial<GFeaturePluginConfig> = {},
    deps: FeatureFlagsServiceDeps = {},
  ) {
    super(ctx, 'featureFlags')
    this.#envConfig = loadGFeatureEnvConfig(deps.env ?? process.env, config)
    this.#fetchFn = deps.fetchFn ?? globalThis.fetch
    this.#sdkLoader = deps.sdkLoader
    this.#now = deps.now ?? (() => new Date())
    this.#forbiddenSecrets = [
      this.#envConfig.clientToken,
      this.#envConfig.ofrepAuthToken,
      this.#envConfig.flagshipApiToken,
    ]
    this.#fallbackProvider = new InMemoryFallbackProvider(config.fallbackFlags ?? {})
    this.#overrideStore = new LocalOverrideStore(
      this.#envConfig.localOverridesPath,
      this.#forbiddenSecrets,
    )

    if (deps.includeDefaultObservabilityHook !== false) {
      this.#observabilityHook = createObservabilityHook({
        forbiddenSecrets: this.#forbiddenSecrets,
        now: () => this.#now().getTime(),
      })
      this.#hooks.push(this.#observabilityHook)
    } else {
      this.#observabilityHook = null
    }
    if (Array.isArray(deps.hooks)) {
      for (const hook of deps.hooks) {
        this.#hooks.push(hook)
      }
    }

    if (deps.provider) {
      this.#activeProvider = deps.provider
      this.#activeBackend = deps.provider.backend ?? this.#envConfig.backend
      this.#status = 'ready'
    } else if (this.#envConfig.configured) {
      this.#activeProvider = createBackendProvider(this.#envConfig, this.#fallbackProvider, this.#fetchFn)
      this.#activeBackend = this.#envConfig.backend
      this.#status = this.#envConfig.backend === 'guance-gfeature' && this.#envConfig.mode === 'local_snapshot'
        ? 'degraded'
        : 'ready'
    } else {
      this.#activeProvider = this.#fallbackProvider
      this.#activeBackend = this.#envConfig.backend
      this.#status = 'unconfigured'
    }

    ctx.effect(() => () => {
      this.#disposed = true
      void Promise.resolve(this.#activeProvider.shutdown?.()).catch(() => undefined)
    }, 'dsh-gfeature-flags: dispose')
  }

  /** Registers an OpenFeature-style global hook (`before`, `after`, `error`, `finally`) and returns a disposer. */
  addHook(hook: FeatureFlagHook): () => void {
    this.#hooks.push(hook)
    return () => {
      const idx = this.#hooks.indexOf(hook)
      if (idx >= 0) this.#hooks.splice(idx, 1)
    }
  }

  getHooksCount(): number {
    return this.#hooks.length
  }

  getObservabilityHook(): ObservabilityHook | null {
    return this.#observabilityHook
  }

  /** Dynamically attach/swap an OpenFeature-compatible provider at runtime (instant rollback supported). */
  registerProvider(provider: PluggableFlagProvider): void {
    this.#activeProvider = provider
    if (provider.backend) {
      this.#activeBackend = provider.backend
    }
    this.#status = 'ready'
    this.#lastErrorCode = null
    this.#emitChanged({
      reason: 'provider-registered',
      providerName: provider.name,
      timestamp: this.#now().toISOString(),
    })
  }

  /** Updates a local fallback default (lowest precedence below local overrides and remote provider). */
  setFallbackFlag(flagKey: string, value: boolean | string): void {
    const key = validateFlagKey(flagKey)
    const val = validateFlagValue(value)
    const timestamp = this.#now().toISOString()
    this.#fallbackProvider.setFlag(key, val, timestamp)
    this.#emitChanged({
      reason: 'fallback-updated',
      providerName: this.#fallbackProvider.name,
      timestamp,
      flagKeys: [key],
    })
  }

  /**
   * Immediately sets a local runtime override (highest evaluation precedence),
   * persists to `GFEATURE_LOCAL_OVERRIDES_PATH` if configured, and emits `'feature-flags/changed'`.
   * Rejects any secret/PII in `reason`.
   */
  setOverride(flagKey: string, value: boolean | string, reason?: string): LocalFlagOverride {
    const timestamp = this.#now().toISOString()
    const entry = this.#overrideStore.set(
      flagKey,
      value,
      reason,
      timestamp,
      this.#forbiddenSecrets,
    )
    this.#emitChanged({
      reason: 'override-updated',
      providerName: 'local-override',
      timestamp,
      flagKeys: [entry.key],
    })
    return entry
  }

  /**
   * Clears one override (when `flagKey` is supplied) or all local overrides (when omitted),
   * snapping evaluation back to the remote provider or fallback immediately.
   */
  rollbackOverride(flagKey?: string): string[] {
    const timestamp = this.#now().toISOString()
    const cleared = this.#overrideStore.rollback(flagKey, timestamp)
    if (cleared.length > 0) {
      this.#emitChanged({
        reason: 'override-rolled-back',
        providerName: this.#activeProvider.name,
        timestamp,
        flagKeys: cleared,
      })
    }
    return cleared
  }

  /** Lists all registered flags across local overrides, remote snapshot, and fallbacks. */
  async listFlags(context?: FeatureFlagTargetingContext): Promise<FeatureFlagListItem[]> {
    const safeCtx = this.buildTargetingContext(context)
    const allKeys = new Set<string>([
      ...this.#overrideStore.keys(),
      ...(this.#activeProvider.listFlagKeys?.() ?? []),
      ...this.#fallbackProvider.listFlagKeys(),
    ])
    const sortedKeys = [...allKeys].sort()
    const items: FeatureFlagListItem[] = []

    for (const key of sortedKeys) {
      const override = this.#overrideStore.get(key)
      if (override) {
        items.push({
          key,
          value: override.value,
          valueType: typeof override.value === 'boolean' ? 'boolean' : 'string',
          source: 'override',
          lastUpdated: override.updatedAt,
          hasOverride: true,
          ...(override.reason ? { reason: override.reason } : {}),
        })
        continue
      }

      if (this.#activeProvider !== this.#fallbackProvider) {
        const inferredType = this.#activeProvider.getFlagValueType?.(key) ?? null
        try {
          if (inferredType === 'string') {
            const res = await this.#activeProvider.evaluateString(key, '', safeCtx)
            if (res.reason !== 'DEFAULT') {
              items.push({
                key,
                value: res.value,
                valueType: 'string',
                source: 'remote',
                lastUpdated: this.#lastRefresh,
                hasOverride: false,
                reason: res.reason,
              })
              continue
            }
          } else {
            const res = await this.#activeProvider.evaluateBoolean(key, false, safeCtx)
            if (res.reason !== 'DEFAULT') {
              items.push({
                key,
                value: res.value,
                valueType: 'boolean',
                source: 'remote',
                lastUpdated: this.#lastRefresh,
                hasOverride: false,
                reason: res.reason,
              })
              continue
            }
            if (inferredType === null) {
              const strRes = await this.#activeProvider.evaluateString(key, '', safeCtx)
              if (strRes.reason !== 'DEFAULT') {
                items.push({
                  key,
                  value: strRes.value,
                  valueType: 'string',
                  source: 'remote',
                  lastUpdated: this.#lastRefresh,
                  hasOverride: false,
                  reason: strRes.reason,
                })
                continue
              }
            }
          }
        } catch (error) {
          this.#markDegraded(error)
        }
      }

      const fallbackEntry = this.#fallbackProvider.getEntry(key)
      if (fallbackEntry) {
        items.push({
          key,
          value: fallbackEntry.value,
          valueType: typeof fallbackEntry.value === 'boolean' ? 'boolean' : 'string',
          source: 'fallback',
          lastUpdated: fallbackEntry.updatedAt,
          hasOverride: false,
          reason: 'STATIC',
        })
      }
    }

    return items
  }

  /** Attempts to bind `@cloudcare/gfeature-node` via `@openfeature/server-sdk` when configured, falling back safely. */
  async initialize(): Promise<void> {
    if (this.#disposed) return
    if (
      this.#activeBackend === 'guance-gfeature'
      && this.#envConfig.configured
      && this.#activeProvider instanceof GFeatureHttpProvider
    ) {
      try {
        const sdkProvider = await tryCreateOpenFeatureGFeatureProvider(this.#sdkLoader)
        if (sdkProvider) {
          this.#activeProvider = sdkProvider
          this.#status = 'ready'
          this.#lastRefresh = this.#now().toISOString()
          this.#lastErrorCode = null
          this.#emitChanged({
            reason: 'provider-registered',
            providerName: sdkProvider.name,
            timestamp: this.#lastRefresh,
          })
          return
        }
      } catch (error) {
        this.#lastErrorCode = error instanceof ProviderRequestError ? error.errorCode : 'SDK_INIT_FAILED'
      }
    }
    if (this.#activeProvider !== this.#fallbackProvider && typeof this.#activeProvider.refresh === 'function') {
      await this.refresh()
    }
  }

  getAccountTenantContext(): TenantSessionContext | null {
    try {
      const accountSvc = (this.ctx as unknown as { get?: (key: string) => unknown }).get?.('svcplusAccount') as
        | SvcPlusAccountService
        | undefined
      if (accountSvc && typeof accountSvc.getTenantSessionContext === 'function') {
        return accountSvc.getTenantSessionContext()
      }
    } catch {
      return null
    }
    return null
  }

  buildTargetingContext(overrides?: FeatureFlagTargetingContext): FeatureFlagTargetingContext {
    return buildTargetingContextFromTenant(
      this.getAccountTenantContext(),
      overrides,
      this.#envConfig.appVersion,
    )
  }

  async evaluateBoolean(
    flagKey: string,
    fallback: boolean,
    context?: FeatureFlagTargetingContext,
  ): Promise<boolean> {
    const result = await this.evaluateBooleanDetails(flagKey, fallback, context)
    return result.value
  }

  async evaluateBooleanDetails(
    flagKey: string,
    fallback: boolean,
    context?: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<boolean>> {
    return await this.#evaluateWithHooks<boolean>(
      flagKey,
      'boolean',
      fallback,
      context,
      async (safeCtx) => {
        const override = this.#overrideStore.get(flagKey)
        if (override && typeof override.value === 'boolean') {
          return {
            result: {
              flagKey,
              value: override.value,
              variant: override.value ? 'override-on' : 'override-off',
              reason: 'OVERRIDE',
              provider: 'local-override',
            },
            providerError: null,
          }
        }

        let providerError: unknown = null
        if (this.#activeProvider !== this.#fallbackProvider) {
          try {
            const res = await this.#activeProvider.evaluateBoolean(flagKey, fallback, safeCtx)
            if (res.reason !== 'DEFAULT') {
              this.#status = 'ready'
              this.#lastErrorCode = null
              return { result: res, providerError: null }
            }
          } catch (error) {
            providerError = error
            this.#markDegraded(error)
          }
        }

        const fb = await this.#fallbackProvider.evaluateBoolean(flagKey, fallback, safeCtx)
        return {
          result: {
            ...fb,
            ...(this.#lastErrorCode ? { errorCode: this.#lastErrorCode } : {}),
          },
          providerError,
        }
      },
    )
  }

  async evaluateString(
    flagKey: string,
    fallback: string,
    context?: FeatureFlagTargetingContext,
  ): Promise<string> {
    const result = await this.evaluateStringDetails(flagKey, fallback, context)
    return result.value
  }

  async evaluateStringDetails(
    flagKey: string,
    fallback: string,
    context?: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<string>> {
    return await this.#evaluateWithHooks<string>(
      flagKey,
      'string',
      fallback,
      context,
      async (safeCtx) => {
        const override = this.#overrideStore.get(flagKey)
        if (override && typeof override.value === 'string') {
          return {
            result: {
              flagKey,
              value: override.value,
              variant: override.value,
              reason: 'OVERRIDE',
              provider: 'local-override',
            },
            providerError: null,
          }
        }

        let providerError: unknown = null
        if (this.#activeProvider !== this.#fallbackProvider) {
          try {
            const res = await this.#activeProvider.evaluateString(flagKey, fallback, safeCtx)
            if (res.reason !== 'DEFAULT') {
              this.#status = 'ready'
              this.#lastErrorCode = null
              return { result: res, providerError: null }
            }
          } catch (error) {
            providerError = error
            this.#markDegraded(error)
          }
        }

        const fb = await this.#fallbackProvider.evaluateString(flagKey, fallback, safeCtx)
        return {
          result: {
            ...fb,
            ...(this.#lastErrorCode ? { errorCode: this.#lastErrorCode } : {}),
          },
          providerError,
        }
      },
    )
  }

  async #evaluateWithHooks<T extends boolean | string>(
    flagKey: string,
    flagValueType: 'boolean' | 'string',
    defaultValue: T,
    rawContext: FeatureFlagTargetingContext | undefined,
    evaluator: (
      safeCtx: FeatureFlagTargetingContext,
    ) => Promise<{ result: FeatureFlagEvaluationResult<T>; providerError: unknown }>,
  ): Promise<FeatureFlagEvaluationResult<T>> {
    const initialCtx = this.buildTargetingContext(rawContext)
    const hookCtx: FeatureFlagHookContext = {
      flagKey,
      flagValueType,
      defaultValue,
      backend: this.#activeBackend,
      providerName: this.#activeProvider.name,
      evaluationContext: initialCtx,
      startedAtMs: this.#now().getTime(),
      hookData: {},
    }

    const hooksSnapshot = [...this.#hooks]
    for (const hook of hooksSnapshot) {
      if (typeof hook.before === 'function') {
        try {
          const updated = await hook.before(hookCtx)
          if (updated && typeof updated === 'object') {
            hookCtx.evaluationContext = sanitizeTargetingContext(
              { ...hookCtx.evaluationContext, ...updated },
              this.#envConfig.appVersion,
            )
          }
        } catch {
          // Never allow hook before errors to block evaluation.
        }
      }
    }

    try {
      const { result, providerError } = await evaluator(hookCtx.evaluationContext)
      if (providerError) {
        for (let i = hooksSnapshot.length - 1; i >= 0; i -= 1) {
          const hook = hooksSnapshot[i]
          if (typeof hook.error === 'function') {
            try {
              await hook.error(hookCtx, providerError)
            } catch {
              // Ignore hook error failures.
            }
          }
        }
      } else {
        for (let i = hooksSnapshot.length - 1; i >= 0; i -= 1) {
          const hook = hooksSnapshot[i]
          if (typeof hook.after === 'function') {
            try {
              await hook.after(hookCtx, result)
            } catch {
              // Ignore hook after failures.
            }
          }
        }
      }
      return result
    } finally {
      for (let i = hooksSnapshot.length - 1; i >= 0; i -= 1) {
        const hook = hooksSnapshot[i]
        if (typeof hook.finally === 'function') {
          try {
            await hook.finally(hookCtx)
          } catch {
            // Ignore hook finally failures.
          }
        }
      }
    }
  }

  async refresh(): Promise<boolean> {
    if (this.#activeProvider === this.#fallbackProvider) {
      this.#lastRefresh = this.#now().toISOString()
      return true
    }
    try {
      if (typeof this.#activeProvider.refresh === 'function') {
        await this.#activeProvider.refresh()
      } else if (typeof this.#activeProvider.initialize === 'function') {
        await this.#activeProvider.initialize()
      }
      this.#status = 'ready'
      this.#lastErrorCode = null
      this.#lastRefresh = this.#now().toISOString()
      this.#emitChanged({
        reason: 'refreshed',
        providerName: this.#activeProvider.name,
        timestamp: this.#lastRefresh,
      })
      return true
    } catch (error) {
      this.#markDegraded(error)
      return false
    }
  }

  /**
   * Triggers `refresh()` against the configured remote backend and returns
   * revision & flag delta summary (zero token echo).
   */
  async sync(): Promise<FeatureFlagSyncResult> {
    const previousRevision = this.#activeProvider.getSnapshotHash?.() ?? null
    const prevDigests = this.#activeProvider.getFlagSnapshotDigestMap?.() ?? {}
    const ok = await this.refresh()
    const revision = this.#activeProvider.getSnapshotHash?.() ?? null
    const nextDigests = this.#activeProvider.getFlagSnapshotDigestMap?.() ?? {}

    const added: string[] = []
    const removed: string[] = []
    const changed: string[] = []
    let unchanged = 0

    const prevKeys = Object.keys(prevDigests)
    const nextKeys = Object.keys(nextDigests)

    for (const key of nextKeys) {
      if (!(key in prevDigests)) {
        added.push(key)
      } else if (prevDigests[key] !== nextDigests[key]) {
        changed.push(key)
      } else {
        unchanged += 1
      }
    }
    for (const key of prevKeys) {
      if (!(key in nextDigests)) {
        removed.push(key)
      }
    }

    added.sort()
    removed.sort()
    changed.sort()

    return {
      ok,
      backend: this.#activeBackend,
      mode: this.#envConfig.mode,
      providerName: this.#activeProvider.name,
      providerStatus: this.#status,
      previousRevision,
      revision,
      revisionChanged: previousRevision !== revision,
      syncedAt: this.#lastRefresh ?? this.#now().toISOString(),
      delta: {
        added,
        removed,
        changed,
        unchanged,
        total: nextKeys.length,
      },
      ...(!ok && this.#lastErrorCode ? { errorCode: this.#lastErrorCode } : {}),
    }
  }

  async checkHealth(): Promise<FeatureFlagHealth> {
    const checkedAt = this.#now().toISOString()
    if (!this.#envConfig.configured && this.#activeProvider === this.#fallbackProvider) {
      return {
        ok: true,
        status: 'unconfigured',
        backend: this.#activeBackend,
        mode: this.#envConfig.mode,
        providerName: this.#activeProvider.name,
        checkedAt,
      }
    }
    if (this.#activeBackend === 'guance-gfeature' && this.#envConfig.mode === 'local_snapshot') {
      const ok = await this.refresh()
      return {
        ok,
        status: this.#status,
        backend: this.#activeBackend,
        mode: this.#envConfig.mode,
        providerName: this.#activeProvider.name,
        checkedAt,
        ...(this.#lastErrorCode ? { errorCode: this.#lastErrorCode } : {}),
      }
    }
    return {
      ok: this.#status === 'ready',
      status: this.#status,
      backend: this.#activeBackend,
      mode: this.#envConfig.mode,
      providerName: this.#activeProvider.name,
      checkedAt,
      ...(this.#lastErrorCode ? { errorCode: this.#lastErrorCode } : {}),
    }
  }

  /**
   * Non-sensitive operational diagnostics (zero client tokens or secrets).
   */
  diagnostics(): FeatureFlagDiagnostics {
    return {
      backend: this.#activeBackend,
      mode: this.#envConfig.mode,
      providerStatus: this.#status,
      providerName: this.#activeProvider.name,
      configured: this.#envConfig.configured,
      environment: this.#envConfig.environment,
      project: this.#envConfig.project,
      workspaceId: this.#envConfig.workspaceId,
      lastRefresh: this.#lastRefresh,
      snapshotSha256: this.#activeProvider.getSnapshotHash?.() ?? null,
      lastErrorCode: this.#lastErrorCode,
      localOverridesCount: this.#overrideStore.size,
      localOverridesPersisted: Boolean(this.#overrideStore.filePath),
      hooksCount: this.#hooks.length,
      otelContract: OTEL_DELTA_ENV_CONTRACT,
    }
  }

  /** Prevents accidental secret leakage via JSON.stringify(service). */
  toJSON(): FeatureFlagDiagnostics {
    return this.diagnostics()
  }

  #markDegraded(error: unknown): void {
    this.#status = this.#activeProvider === this.#fallbackProvider ? 'fallback' : 'degraded'
    this.#lastErrorCode = error instanceof ProviderRequestError
      ? error.errorCode
      : error instanceof Error && error.name
        ? error.name
        : 'PROVIDER_ERROR'
    this.#emitChanged({
      reason: 'degraded',
      providerName: this.#activeProvider.name,
      timestamp: this.#now().toISOString(),
    })
  }

  #emitChanged(event: FeatureFlagChangedEvent): void {
    if (this.#disposed) return
    try {
      this.ctx.emit('feature-flags/changed', event)
    } catch {
      // Never allow listener errors to disrupt flag evaluation.
    }
  }
}

export function apply(ctx: Context, config: Partial<GFeaturePluginConfig> = {}): void {
  const service = new FeatureFlagsService(ctx, config)

  onServiceAvailable(ctx, 'webServer', (webCtx) => {
    return applyFeatureFlagsRoutes(webCtx, { service })
  })

  ctx.effect(() => {
    void service.initialize()
    return () => {}
  }, 'dsh-gfeature-flags: startup')
}
