import { containsSecretOrPii } from './overrides.js'
import type {
  FeatureFlagBackend,
  FeatureFlagEvaluationResult,
  FeatureFlagTargetingContext,
} from './types.js'

const SENSITIVE_KEY_PATTERN = /(email|mail|token|secret|password|passwd|cookie|auth|credential|phone|ssn|api[_-]?key)/i

export interface FeatureFlagHookContext {
  readonly flagKey: string
  readonly flagValueType: 'boolean' | 'string'
  readonly defaultValue: boolean | string
  readonly backend: FeatureFlagBackend
  readonly providerName: string
  evaluationContext: FeatureFlagTargetingContext
  readonly startedAtMs: number
  readonly hookData: Record<string, unknown>
}

/**
 * OpenFeature-compatible global hook interface (`before`, `after`, `error`, `finally`).
 */
export interface FeatureFlagHook {
  readonly name: string
  before?(
    hookCtx: FeatureFlagHookContext,
  ): Promise<FeatureFlagTargetingContext | void> | FeatureFlagTargetingContext | void
  after?(
    hookCtx: FeatureFlagHookContext,
    result: FeatureFlagEvaluationResult<boolean | string>,
  ): Promise<void> | void
  error?(
    hookCtx: FeatureFlagHookContext,
    error: unknown,
  ): Promise<void> | void
  finally?(hookCtx: FeatureFlagHookContext): Promise<void> | void
}

export interface ObservabilityEvaluationRecord {
  readonly timestamp: string
  readonly backend: FeatureFlagBackend
  readonly providerName: string
  readonly flagKey: string
  readonly valueType: 'boolean' | 'string'
  readonly variant: string | null
  readonly reason: string
  readonly outcome: 'ok' | 'error' | 'fallback'
  readonly latencyMs: number
  readonly errorCode: string | null
  readonly rumContext: Readonly<Record<string, string | number | boolean>>
}

export interface ObservabilityHookMetrics {
  readonly totalEvaluations: number
  readonly okCount: number
  readonly errorCount: number
  readonly fallbackCount: number
  readonly avgLatencyMs: number
  readonly byBackend: Readonly<Record<string, number>>
  readonly byFlag: Readonly<Record<string, number>>
}

export interface ObservabilityHook extends FeatureFlagHook {
  getMetrics(): ObservabilityHookMetrics
  getRecentRecords(): readonly ObservabilityEvaluationRecord[]
  clear(): void
}

export interface CreateObservabilityHookOptions {
  readonly name?: string
  readonly maxRecords?: number
  readonly forbiddenSecrets?: readonly (string | null | undefined)[]
  readonly onRecord?: (record: ObservabilityEvaluationRecord) => void
  readonly now?: () => number
}

/**
 * Produces a strictly non-PII, non-secret RUM / OTel / structured-log attribute map.
 */
export function buildSanitizedRumContext(
  hookCtx: FeatureFlagHookContext,
  variant: string | null,
  reason: string,
  forbiddenSecrets: readonly (string | null | undefined)[] = [],
): Readonly<Record<string, string | number | boolean>> {
  const rum: Record<string, string | number | boolean> = {
    'feature_flag.key': hookCtx.flagKey,
    'feature_flag.backend': hookCtx.backend,
    'feature_flag.provider': hookCtx.providerName,
    'feature_flag.reason': reason,
  }
  if (variant) {
    rum['feature_flag.variant'] = variant
  }
  for (const [k, v] of Object.entries(hookCtx.evaluationContext)) {
    if (v === undefined) continue
    if (k !== 'targetingKey' && SENSITIVE_KEY_PATTERN.test(k)) continue
    if (typeof v === 'string') {
      if (containsSecretOrPii(v, forbiddenSecrets)) continue
      rum[k] = v
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      rum[k] = v
    }
  }
  return rum
}

function extractSafeErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'errorCode' in error && typeof (error as { errorCode?: unknown }).errorCode === 'string') {
    return (error as { errorCode: string }).errorCode
  }
  if (error instanceof Error && error.name) {
    return error.name
  }
  return 'PROVIDER_ERROR'
}

/**
 * Global OpenFeature-style observability hook recording evaluation count, latency ms,
 * backend, flagKey, variant, reason, outcome, and sanitized RUM/OTel context with zero PII/secrets.
 */
export function createObservabilityHook(options: CreateObservabilityHookOptions = {}): ObservabilityHook {
  const maxRecords = options.maxRecords && options.maxRecords > 0 ? options.maxRecords : 200
  const forbiddenSecrets = options.forbiddenSecrets ?? []
  const now = options.now ?? (() => Date.now())

  let totalEvaluations = 0
  let okCount = 0
  let errorCount = 0
  let fallbackCount = 0
  let totalLatencyMs = 0
  const byBackend: Record<string, number> = {}
  const byFlag: Record<string, number> = {}
  const records: ObservabilityEvaluationRecord[] = []

  const pushRecord = (record: ObservabilityEvaluationRecord): void => {
    totalEvaluations += 1
    totalLatencyMs += record.latencyMs
    if (record.outcome === 'ok') okCount += 1
    else if (record.outcome === 'error') errorCount += 1
    else fallbackCount += 1

    byBackend[record.backend] = (byBackend[record.backend] ?? 0) + 1
    byFlag[record.flagKey] = (byFlag[record.flagKey] ?? 0) + 1

    records.push(record)
    if (records.length > maxRecords) {
      records.shift()
    }
    try {
      options.onRecord?.(record)
    } catch {
      // Never allow observer errors to disrupt evaluation.
    }
  }

  return {
    name: options.name ?? 'openfeature-observability',

    before(hookCtx) {
      hookCtx.hookData.observabilityStartMs = now()
    },

    after(hookCtx, result) {
      const startMs = typeof hookCtx.hookData.observabilityStartMs === 'number'
        ? hookCtx.hookData.observabilityStartMs
        : hookCtx.startedAtMs
      const latencyMs = Math.max(0, now() - startMs)
      const outcome: 'ok' | 'fallback' =
        result.errorCode || (hookCtx.backend !== 'fallback' && result.provider === 'in-memory-fallback')
          ? 'fallback'
          : 'ok'
      const variant = result.variant ?? null
      const record: ObservabilityEvaluationRecord = {
        timestamp: new Date(now()).toISOString(),
        backend: hookCtx.backend,
        providerName: result.provider,
        flagKey: hookCtx.flagKey,
        valueType: hookCtx.flagValueType,
        variant,
        reason: result.reason,
        outcome,
        latencyMs,
        errorCode: result.errorCode ?? null,
        rumContext: buildSanitizedRumContext(hookCtx, variant, result.reason, forbiddenSecrets),
      }
      pushRecord(record)
    },

    error(hookCtx, error) {
      const startMs = typeof hookCtx.hookData.observabilityStartMs === 'number'
        ? hookCtx.hookData.observabilityStartMs
        : hookCtx.startedAtMs
      const latencyMs = Math.max(0, now() - startMs)
      const errorCode = extractSafeErrorCode(error)
      const record: ObservabilityEvaluationRecord = {
        timestamp: new Date(now()).toISOString(),
        backend: hookCtx.backend,
        providerName: hookCtx.providerName,
        flagKey: hookCtx.flagKey,
        valueType: hookCtx.flagValueType,
        variant: null,
        reason: 'ERROR',
        outcome: 'error',
        latencyMs,
        errorCode,
        rumContext: buildSanitizedRumContext(hookCtx, null, 'ERROR', forbiddenSecrets),
      }
      pushRecord(record)
    },

    getMetrics(): ObservabilityHookMetrics {
      return {
        totalEvaluations,
        okCount,
        errorCount,
        fallbackCount,
        avgLatencyMs: totalEvaluations > 0 ? Number((totalLatencyMs / totalEvaluations).toFixed(3)) : 0,
        byBackend: { ...byBackend },
        byFlag: { ...byFlag },
      }
    },

    getRecentRecords(): readonly ObservabilityEvaluationRecord[] {
      return [...records]
    },

    clear(): void {
      totalEvaluations = 0
      okCount = 0
      errorCount = 0
      fallbackCount = 0
      totalLatencyMs = 0
      for (const k of Object.keys(byBackend)) delete byBackend[k]
      for (const k of Object.keys(byFlag)) delete byFlag[k]
      records.length = 0
    },
  }
}
