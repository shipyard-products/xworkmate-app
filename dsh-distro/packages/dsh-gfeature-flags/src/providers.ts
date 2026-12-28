import { computeJcsSha256 } from './config.js'
import type {
  FeatureFlagBackend,
  FeatureFlagEvaluationResult,
  FeatureFlagTargetingContext,
  GFeatureEnvConfig,
  PluggableFlagProvider,
} from './types.js'

interface FallbackEntry {
  readonly value: boolean | string
  readonly updatedAt: string | null
}

/**
 * In-memory config-driven fallback provider enabling instant rollback and
 * deterministic evaluation when no remote backend is configured or reachable.
 */
export class InMemoryFallbackProvider implements PluggableFlagProvider {
  readonly name = 'in-memory-fallback'
  readonly backend: FeatureFlagBackend = 'fallback'
  readonly #flags = new Map<string, FallbackEntry>()

  constructor(initial: Readonly<Record<string, boolean | string>> = {}) {
    for (const [k, v] of Object.entries(initial)) {
      this.#flags.set(k, { value: v, updatedAt: null })
    }
  }

  setFlag(flagKey: string, value: boolean | string, updatedAt: string | null = new Date().toISOString()): void {
    this.#flags.set(flagKey, { value, updatedAt })
  }

  deleteFlag(flagKey: string): boolean {
    return this.#flags.delete(flagKey)
  }

  clear(): void {
    this.#flags.clear()
  }

  listFlagKeys(): readonly string[] {
    return [...this.#flags.keys()].sort()
  }

  getEntry(flagKey: string): FallbackEntry | undefined {
    return this.#flags.get(flagKey)
  }

  getFlagValueType(flagKey: string): 'boolean' | 'string' | null {
    const entry = this.#flags.get(flagKey)
    if (!entry) return null
    return typeof entry.value === 'boolean' ? 'boolean' : 'string'
  }

  async evaluateBoolean(
    flagKey: string,
    fallback: boolean,
    _context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<boolean>> {
    const stored = this.#flags.get(flagKey)?.value
    if (typeof stored === 'boolean') {
      return {
        flagKey,
        value: stored,
        variant: stored ? 'on' : 'off',
        reason: 'STATIC',
        provider: this.name,
      }
    }
    return {
      flagKey,
      value: fallback,
      reason: 'DEFAULT',
      provider: this.name,
    }
  }

  async evaluateString(
    flagKey: string,
    fallback: string,
    _context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<string>> {
    const stored = this.#flags.get(flagKey)?.value
    if (typeof stored === 'string') {
      return {
        flagKey,
        value: stored,
        variant: stored,
        reason: 'STATIC',
        provider: this.name,
      }
    }
    return {
      flagKey,
      value: fallback,
      reason: 'DEFAULT',
      provider: this.name,
    }
  }
}

export class ProviderRequestError extends Error {
  readonly statusCode: number | null
  readonly errorCode: string

  constructor(errorCode: string, message: string, statusCode: number | null = null) {
    super(message)
    this.name = 'ProviderRequestError'
    this.errorCode = errorCode
    this.statusCode = statusCode
  }
}

async function evaluateOfrepRequest<T extends boolean | string>(params: {
  readonly providerName: string
  readonly endpoint: string
  readonly authToken: string | null
  readonly requestTimeoutMs: number
  readonly fetchFn: typeof fetch
  readonly flagKey: string
  readonly fallback: T
  readonly expectedType: 'boolean' | 'string'
  readonly context: FeatureFlagTargetingContext
  readonly extraHeaders?: Readonly<Record<string, string>>
}): Promise<FeatureFlagEvaluationResult<T>> {
  const url = `${params.endpoint.replace(/\/+$/, '')}/ofrep/v1/evaluate/flags/${encodeURIComponent(params.flagKey)}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), params.requestTimeoutMs)
  timer.unref?.()
  try {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(params.extraHeaders ?? {}),
    }
    if (params.authToken) {
      headers.authorization = `Bearer ${params.authToken}`
    }
    const resp = await params.fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ context: params.context }),
      signal: controller.signal,
    })
    if (!resp.ok) {
      throw new ProviderRequestError(
        `HTTP_${resp.status}`,
        `${params.providerName} OFREP request failed with HTTP ${resp.status}`,
        resp.status,
      )
    }
    const payload = (await resp.json()) as {
      value?: unknown
      variant?: string
      reason?: string
      errorCode?: string
    }
    if (typeof payload?.value === params.expectedType) {
      return {
        flagKey: params.flagKey,
        value: payload.value as T,
        ...(typeof payload.variant === 'string' ? { variant: payload.variant } : {}),
        reason: typeof payload.reason === 'string' ? payload.reason : 'TARGETING_MATCH',
        provider: params.providerName,
      }
    }
    return {
      flagKey: params.flagKey,
      value: params.fallback,
      reason: typeof payload?.reason === 'string' ? payload.reason : 'TYPE_MISMATCH',
      provider: params.providerName,
      ...(typeof payload?.errorCode === 'string' ? { errorCode: payload.errorCode } : {}),
    }
  } catch (error) {
    if (error instanceof ProviderRequestError) throw error
    throw new ProviderRequestError('TRANSPORT_ERROR', `${params.providerName} request failed`)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Vendor-neutral OpenFeature Remote Evaluation Protocol (OFREP) HTTP provider (`FEATURE_FLAG_BACKEND=ofrep`).
 */
export class OfrepHttpProvider implements PluggableFlagProvider {
  readonly name = 'ofrep-http'
  readonly backend: FeatureFlagBackend = 'ofrep'
  readonly #endpoint: string
  readonly #authToken: string | null
  readonly #requestTimeoutMs: number
  readonly #fetchFn: typeof fetch

  constructor(
    config: Pick<GFeatureEnvConfig, 'ofrepEndpoint' | 'ofrepAuthToken' | 'requestTimeoutMs'>,
    fetchFn: typeof fetch = globalThis.fetch,
  ) {
    if (!config.ofrepEndpoint) {
      throw new ProviderRequestError('UNCONFIGURED', 'OFREP_ENDPOINT is required for ofrep backend')
    }
    this.#endpoint = config.ofrepEndpoint
    this.#authToken = config.ofrepAuthToken
    this.#requestTimeoutMs = config.requestTimeoutMs
    this.#fetchFn = fetchFn
  }

  async evaluateBoolean(
    flagKey: string,
    fallback: boolean,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<boolean>> {
    return await evaluateOfrepRequest({
      providerName: this.name,
      endpoint: this.#endpoint,
      authToken: this.#authToken,
      requestTimeoutMs: this.#requestTimeoutMs,
      fetchFn: this.#fetchFn,
      flagKey,
      fallback,
      expectedType: 'boolean',
      context,
    })
  }

  async evaluateString(
    flagKey: string,
    fallback: string,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<string>> {
    return await evaluateOfrepRequest({
      providerName: this.name,
      endpoint: this.#endpoint,
      authToken: this.#authToken,
      requestTimeoutMs: this.#requestTimeoutMs,
      fetchFn: this.#fetchFn,
      flagKey,
      fallback,
      expectedType: 'string',
      context,
    })
  }
}

/**
 * CNCF OpenFeature `flagd` HTTP / OFREP adapter (`FEATURE_FLAG_BACKEND=flagd`).
 * Targets `FLAGD_ENDPOINT` or `http://${FLAGD_HOST}:${FLAGD_PORT}` (default port `8013`).
 */
export class FlagdHttpProvider implements PluggableFlagProvider {
  readonly name = 'flagd-http'
  readonly backend: FeatureFlagBackend = 'flagd'
  readonly #endpoint: string
  readonly #requestTimeoutMs: number
  readonly #fetchFn: typeof fetch

  constructor(
    config: Pick<GFeatureEnvConfig, 'flagdEndpoint' | 'requestTimeoutMs'>,
    fetchFn: typeof fetch = globalThis.fetch,
  ) {
    if (!config.flagdEndpoint) {
      throw new ProviderRequestError('UNCONFIGURED', 'FLAGD_ENDPOINT or FLAGD_HOST is required for flagd backend')
    }
    this.#endpoint = config.flagdEndpoint
    this.#requestTimeoutMs = config.requestTimeoutMs
    this.#fetchFn = fetchFn
  }

  async evaluateBoolean(
    flagKey: string,
    fallback: boolean,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<boolean>> {
    return await evaluateOfrepRequest({
      providerName: this.name,
      endpoint: this.#endpoint,
      authToken: null,
      requestTimeoutMs: this.#requestTimeoutMs,
      fetchFn: this.#fetchFn,
      flagKey,
      fallback,
      expectedType: 'boolean',
      context,
    })
  }

  async evaluateString(
    flagKey: string,
    fallback: string,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<string>> {
    return await evaluateOfrepRequest({
      providerName: this.name,
      endpoint: this.#endpoint,
      authToken: null,
      requestTimeoutMs: this.#requestTimeoutMs,
      fetchFn: this.#fetchFn,
      flagKey,
      fallback,
      expectedType: 'string',
      context,
    })
  }
}

/**
 * Cloudflare Flagship OpenFeature/OFREP-compatible HTTP adapter (`FEATURE_FLAG_BACKEND=cloudflare-flagship`).
 */
export class CloudflareFlagshipProvider implements PluggableFlagProvider {
  readonly name = 'cloudflare-flagship'
  readonly backend: FeatureFlagBackend = 'cloudflare-flagship'
  readonly #endpoint: string
  readonly #apiToken: string | null
  readonly #requestTimeoutMs: number
  readonly #fetchFn: typeof fetch

  constructor(
    config: Pick<GFeatureEnvConfig, 'flagshipEndpoint' | 'flagshipApiToken' | 'requestTimeoutMs'>,
    fetchFn: typeof fetch = globalThis.fetch,
  ) {
    if (!config.flagshipEndpoint) {
      throw new ProviderRequestError('UNCONFIGURED', 'FLAGSHIP_ENDPOINT is required for cloudflare-flagship backend')
    }
    this.#endpoint = config.flagshipEndpoint
    this.#apiToken = config.flagshipApiToken
    this.#requestTimeoutMs = config.requestTimeoutMs
    this.#fetchFn = fetchFn
  }

  async evaluateBoolean(
    flagKey: string,
    fallback: boolean,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<boolean>> {
    return await evaluateOfrepRequest({
      providerName: this.name,
      endpoint: this.#endpoint,
      authToken: this.#apiToken,
      requestTimeoutMs: this.#requestTimeoutMs,
      fetchFn: this.#fetchFn,
      flagKey,
      fallback,
      expectedType: 'boolean',
      context,
    })
  }

  async evaluateString(
    flagKey: string,
    fallback: string,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<string>> {
    return await evaluateOfrepRequest({
      providerName: this.name,
      endpoint: this.#endpoint,
      authToken: this.#apiToken,
      requestTimeoutMs: this.#requestTimeoutMs,
      fetchFn: this.#fetchFn,
      flagKey,
      fallback,
      expectedType: 'string',
      context,
    })
  }
}

interface SnapshotRule {
  readonly attribute?: string
  readonly equals?: string
  readonly in?: readonly string[]
  readonly value?: boolean | string
  readonly variant?: string
}

interface SnapshotFlagEntry {
  readonly enabled?: boolean
  readonly defaultValue?: boolean | string
  readonly value?: boolean | string
  readonly variant?: string
  readonly rules?: readonly SnapshotRule[]
}

interface SnapshotPayload {
  readonly flags?: Readonly<Record<string, SnapshotFlagEntry | boolean | string>>
  readonly sha256?: string
}

function inferSnapshotEntryType(entry: SnapshotFlagEntry | boolean | string | undefined): 'boolean' | 'string' | null {
  if (entry === undefined) return null
  if (typeof entry === 'boolean') return 'boolean'
  if (typeof entry === 'string') return 'string'
  if (typeof entry.value === 'boolean' || typeof entry.defaultValue === 'boolean') return 'boolean'
  if (typeof entry.value === 'string' || typeof entry.defaultValue === 'string') return 'string'
  if (Array.isArray(entry.rules)) {
    for (const rule of entry.rules) {
      if (typeof rule?.value === 'boolean') return 'boolean'
      if (typeof rule?.value === 'string') return 'string'
    }
  }
  return null
}

function evaluateSnapshotEntry(
  _flagKey: string,
  entry: SnapshotFlagEntry | boolean | string | undefined,
  context: FeatureFlagTargetingContext,
): { value: boolean | string; variant?: string; reason: string } | null {
  if (entry === undefined) return null
  if (typeof entry === 'boolean' || typeof entry === 'string') {
    return { value: entry, reason: 'STATIC' }
  }
  if (entry.enabled === false) {
    if (entry.defaultValue !== undefined) {
      return { value: entry.defaultValue, variant: 'disabled', reason: 'DISABLED' }
    }
    return null
  }
  if (Array.isArray(entry.rules)) {
    for (const rule of entry.rules) {
      if (!rule || typeof rule.attribute !== 'string') continue
      const attrVal = context[rule.attribute]
      if (attrVal === undefined) continue
      const asStr = String(attrVal)
      const matched = (rule.equals !== undefined && asStr === rule.equals)
        || (Array.isArray(rule.in) && rule.in.includes(asStr))
      if (matched && rule.value !== undefined) {
        return {
          value: rule.value,
          ...(rule.variant ? { variant: rule.variant } : {}),
          reason: 'TARGETING_MATCH',
        }
      }
    }
  }
  const resolved = entry.value ?? entry.defaultValue
  if (resolved !== undefined) {
    return {
      value: resolved,
      ...(entry.variant ? { variant: entry.variant } : {}),
      reason: 'STATIC',
    }
  }
  return null
}

/**
 * Built-in Guance GFeature HTTP provider supporting both:
 * - `local_snapshot`: fetches signed/hashed snapshot JSON with JCS/SHA-256 verification and caches locally.
 * - `remote_ofrep`: evaluates flags via OpenFeature Remote Evaluation Protocol (OFREP) `/ofrep/v1/evaluate/flags/<key>`.
 */
export class GFeatureHttpProvider implements PluggableFlagProvider {
  readonly name: string
  readonly backend: FeatureFlagBackend = 'guance-gfeature'
  readonly #config: GFeatureEnvConfig
  readonly #fetchFn: typeof fetch
  #snapshot: Readonly<Record<string, SnapshotFlagEntry | boolean | string>> = {}
  #snapshotSha256: string | null = null

  constructor(config: GFeatureEnvConfig, fetchFn: typeof fetch = globalThis.fetch) {
    this.#config = config
    this.#fetchFn = fetchFn
    this.name = `gfeature-http:${config.mode}`
  }

  getSnapshotHash(): string | null {
    return this.#snapshotSha256
  }

  listFlagKeys(): readonly string[] {
    return Object.keys(this.#snapshot).sort()
  }

  getFlagValueType(flagKey: string): 'boolean' | 'string' | null {
    return inferSnapshotEntryType(this.#snapshot[flagKey])
  }

  getFlagSnapshotDigestMap(): Readonly<Record<string, string>> {
    const out: Record<string, string> = {}
    for (const key of this.listFlagKeys()) {
      out[key] = computeJcsSha256(this.#snapshot[key])
    }
    return out
  }

  async initialize(): Promise<void> {
    if (this.#config.mode === 'local_snapshot') {
      await this.refresh()
    }
  }

  async refresh(): Promise<void> {
    if (!this.#config.endpoint || !this.#config.clientToken || !this.#config.environment) {
      throw new ProviderRequestError('UNCONFIGURED', 'GFeature endpoint/token/environment required')
    }
    if (this.#config.mode === 'remote_ofrep') {
      return
    }
    const url = new URL(`${this.#config.endpoint}/v1/snapshot`)
    url.searchParams.set('environment', this.#config.environment)
    url.searchParams.set('workspaceId', this.#config.workspaceId)
    if (this.#config.project) url.searchParams.set('project', this.#config.project)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.#config.requestTimeoutMs)
    timer.unref?.()
    try {
      const resp = await this.#fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.#config.clientToken}`,
        },
        signal: controller.signal,
      })
      if (!resp.ok) {
        throw new ProviderRequestError(
          `HTTP_${resp.status}`,
          `GFeature snapshot request failed with HTTP ${resp.status}`,
          resp.status,
        )
      }
      const payload = (await resp.json()) as SnapshotPayload
      const flags = payload && typeof payload === 'object' && payload.flags && typeof payload.flags === 'object'
        ? payload.flags
        : {}
      const computed = computeJcsSha256(flags)
      if (typeof payload?.sha256 === 'string' && payload.sha256.trim() && payload.sha256.trim() !== computed) {
        throw new ProviderRequestError('SNAPSHOT_HASH_MISMATCH', 'GFeature JCS/SHA-256 verification failed')
      }
      this.#snapshot = flags
      this.#snapshotSha256 = computed
    } catch (error) {
      if (error instanceof ProviderRequestError) throw error
      throw new ProviderRequestError('TRANSPORT_ERROR', 'GFeature snapshot request failed')
    } finally {
      clearTimeout(timer)
    }
  }

  async evaluateBoolean(
    flagKey: string,
    fallback: boolean,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<boolean>> {
    if (this.#config.mode === 'remote_ofrep') {
      if (!this.#config.endpoint || !this.#config.clientToken) {
        throw new ProviderRequestError('UNCONFIGURED', 'GFeature OFREP endpoint/token required')
      }
      return await evaluateOfrepRequest({
        providerName: this.name,
        endpoint: this.#config.endpoint,
        authToken: this.#config.clientToken,
        requestTimeoutMs: this.#config.requestTimeoutMs,
        fetchFn: this.#fetchFn,
        flagKey,
        fallback,
        expectedType: 'boolean',
        context,
      })
    }
    const evaluated = evaluateSnapshotEntry(flagKey, this.#snapshot[flagKey], context)
    if (evaluated && typeof evaluated.value === 'boolean') {
      return {
        flagKey,
        value: evaluated.value,
        ...(evaluated.variant ? { variant: evaluated.variant } : {}),
        reason: evaluated.reason,
        provider: this.name,
      }
    }
    return {
      flagKey,
      value: fallback,
      reason: 'DEFAULT',
      provider: this.name,
    }
  }

  async evaluateString(
    flagKey: string,
    fallback: string,
    context: FeatureFlagTargetingContext,
  ): Promise<FeatureFlagEvaluationResult<string>> {
    if (this.#config.mode === 'remote_ofrep') {
      if (!this.#config.endpoint || !this.#config.clientToken) {
        throw new ProviderRequestError('UNCONFIGURED', 'GFeature OFREP endpoint/token required')
      }
      return await evaluateOfrepRequest({
        providerName: this.name,
        endpoint: this.#config.endpoint,
        authToken: this.#config.clientToken,
        requestTimeoutMs: this.#config.requestTimeoutMs,
        fetchFn: this.#fetchFn,
        flagKey,
        fallback,
        expectedType: 'string',
        context,
      })
    }
    const evaluated = evaluateSnapshotEntry(flagKey, this.#snapshot[flagKey], context)
    if (evaluated && typeof evaluated.value === 'string') {
      return {
        flagKey,
        value: evaluated.value,
        ...(evaluated.variant ? { variant: evaluated.variant } : {}),
        reason: evaluated.reason,
        provider: this.name,
      }
    }
    return {
      flagKey,
      value: fallback,
      reason: 'DEFAULT',
      provider: this.name,
    }
  }
}

/**
 * Selects and instantiates the configured vendor-neutral OpenFeature backend adapter.
 */
export function createBackendProvider(
  config: GFeatureEnvConfig,
  fallbackProvider: InMemoryFallbackProvider,
  fetchFn: typeof fetch = globalThis.fetch,
): PluggableFlagProvider {
  if (!config.configured || config.backend === 'fallback') {
    return fallbackProvider
  }
  if (config.backend === 'flagd') {
    return new FlagdHttpProvider(config, fetchFn)
  }
  if (config.backend === 'ofrep') {
    return new OfrepHttpProvider(config, fetchFn)
  }
  if (config.backend === 'cloudflare-flagship') {
    return new CloudflareFlagshipProvider(config, fetchFn)
  }
  return new GFeatureHttpProvider(config, fetchFn)
}

export type DynamicSdkLoader = () => Promise<{
  openFeature: {
    setProviderAndWait?(provider: unknown): Promise<void>
    setProvider?(provider: unknown): void
    getClient(domain?: string): {
      getBooleanDetails(
        flagKey: string,
        defaultValue: boolean,
        context?: Record<string, unknown>,
      ): Promise<{ value: boolean; variant?: string; reason?: string; errorCode?: string }>
      getStringDetails(
        flagKey: string,
        defaultValue: string,
        context?: Record<string, unknown>,
      ): Promise<{ value: string; variant?: string; reason?: string; errorCode?: string }>
    }
  }
  gfeature: {
    GFeatureProvider: new (config: unknown) => {
      refresh?(): Promise<void>
      onClose?(): Promise<void>
    }
    loadConfigFromEnv(): unknown
  }
} | null>

async function defaultDynamicSdkLoader(): ReturnType<DynamicSdkLoader> {
  try {
    const openFeatureModName = '@openfeature/server-sdk'
    const gfeatureModName = '@cloudcare/gfeature-node'
    const [ofMod, gfMod] = await Promise.all([
      import(openFeatureModName),
      import(gfeatureModName),
    ])
    const openFeature = (ofMod as { OpenFeature?: unknown }).OpenFeature
    const gfeature = gfMod as { GFeatureProvider?: unknown; loadConfigFromEnv?: unknown }
    if (!openFeature || typeof gfeature.GFeatureProvider !== 'function' || typeof gfeature.loadConfigFromEnv !== 'function') {
      return null
    }
    return {
      openFeature: openFeature as NonNullable<Awaited<ReturnType<DynamicSdkLoader>>>['openFeature'],
      gfeature: gfeature as NonNullable<Awaited<ReturnType<DynamicSdkLoader>>>['gfeature'],
    }
  } catch {
    return null
  }
}

/**
 * Dynamically wraps `@cloudcare/gfeature-node` via `@openfeature/server-sdk`
 * when both optional packages are installed in the runtime environment.
 */
export async function tryCreateOpenFeatureGFeatureProvider(
  loader: DynamicSdkLoader = defaultDynamicSdkLoader,
): Promise<PluggableFlagProvider | null> {
  const sdk = await loader()
  if (!sdk) return null
  const rawConfig = sdk.gfeature.loadConfigFromEnv()
  const nativeProvider = new sdk.gfeature.GFeatureProvider(rawConfig)
  if (typeof sdk.openFeature.setProviderAndWait === 'function') {
    await sdk.openFeature.setProviderAndWait(nativeProvider)
  } else if (typeof sdk.openFeature.setProvider === 'function') {
    sdk.openFeature.setProvider(nativeProvider)
  }
  const client = sdk.openFeature.getClient('xworkmate-dsh-gfeature-flags')

  return {
    name: 'openfeature:@cloudcare/gfeature-node',
    backend: 'guance-gfeature',
    async refresh() {
      if (typeof nativeProvider.refresh === 'function') {
        await nativeProvider.refresh()
      }
    },
    async shutdown() {
      if (typeof nativeProvider.onClose === 'function') {
        await nativeProvider.onClose()
      }
    },
    async evaluateBoolean(flagKey, fallback, context) {
      const details = await client.getBooleanDetails(flagKey, fallback, context as Record<string, unknown>)
      return {
        flagKey,
        value: details.value,
        ...(details.variant ? { variant: details.variant } : {}),
        reason: details.reason ?? 'OPENFEATURE',
        provider: 'openfeature:@cloudcare/gfeature-node',
        ...(details.errorCode ? { errorCode: details.errorCode } : {}),
      }
    },
    async evaluateString(flagKey, fallback, context) {
      const details = await client.getStringDetails(flagKey, fallback, context as Record<string, unknown>)
      return {
        flagKey,
        value: details.value,
        ...(details.variant ? { variant: details.variant } : {}),
        reason: details.reason ?? 'OPENFEATURE',
        provider: 'openfeature:@cloudcare/gfeature-node',
        ...(details.errorCode ? { errorCode: details.errorCode } : {}),
      }
    },
  }
}
