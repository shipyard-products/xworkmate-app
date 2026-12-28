import { createHash } from 'node:crypto'
import type { TenantSessionContext } from '@ai-workspace-lab/dsh-xworkmate-account'
import {
  DEFAULT_FLAGD_PORT,
  DEFAULT_GFEATURE_WORKSPACE_ID,
  type FeatureFlagBackend,
  type FeatureFlagTargetingContext,
  type GFeatureEnvConfig,
  type GFeatureMode,
  type GFeaturePluginConfig,
} from './types.js'

const SENSITIVE_KEY_PATTERN = /(email|mail|token|secret|password|passwd|cookie|auth|key|credential|phone|ssn)/i
const EMAIL_VALUE_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const VALID_BACKENDS: ReadonlySet<FeatureFlagBackend> = new Set([
  'flagd',
  'ofrep',
  'cloudflare-flagship',
  'guance-gfeature',
  'fallback',
])

function cleanStr(value: string | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function cleanUrl(value: string | undefined): string | null {
  const cleaned = cleanStr(value)
  return cleaned ? cleaned.replace(/\/+$/, '') : null
}

function parseMode(raw: string | undefined): GFeatureMode {
  const normalized = (raw ?? '').trim().toLowerCase()
  return normalized === 'remote_ofrep' ? 'remote_ofrep' : 'local_snapshot'
}

export function resolveFeatureFlagBackend(
  explicit: string | undefined,
  endpoints: {
    readonly gfeatureEndpoint: string | null
    readonly ofrepEndpoint: string | null
    readonly flagdEndpoint: string | null
    readonly flagshipEndpoint: string | null
  },
): FeatureFlagBackend {
  const normalized = (explicit ?? '').trim().toLowerCase()
  if (normalized && VALID_BACKENDS.has(normalized as FeatureFlagBackend)) {
    return normalized as FeatureFlagBackend
  }
  if (endpoints.gfeatureEndpoint) return 'guance-gfeature'
  if (endpoints.ofrepEndpoint) return 'ofrep'
  if (endpoints.flagdEndpoint) return 'flagd'
  if (endpoints.flagshipEndpoint) return 'cloudflare-flagship'
  return 'fallback'
}

export function loadGFeatureEnvConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  overrides: Partial<GFeaturePluginConfig> = {},
): GFeatureEnvConfig {
  const endpoint = cleanUrl(overrides.endpoint ?? env.GFEATURE_ENDPOINT)
  const clientToken = cleanStr(env.GFEATURE_CLIENT_TOKEN)
  const environment = cleanStr(overrides.environment ?? env.GFEATURE_ENVIRONMENT)
  const project = cleanStr(overrides.project ?? env.GFEATURE_PROJECT)
  const mode = parseMode(overrides.mode ?? env.GFEATURE_MODE)
  const workspaceId = cleanStr(overrides.workspaceId ?? env.GFEATURE_WORKSPACE_ID) ?? DEFAULT_GFEATURE_WORKSPACE_ID

  const flagdHost = cleanStr(overrides.flagdHost ?? env.FLAGD_HOST)
  const rawFlagdPort = Number(overrides.flagdPort ?? env.FLAGD_PORT ?? DEFAULT_FLAGD_PORT)
  const flagdPort = Number.isInteger(rawFlagdPort) && rawFlagdPort >= 1 && rawFlagdPort <= 65535
    ? rawFlagdPort
    : DEFAULT_FLAGD_PORT
  const explicitFlagdEndpoint = cleanUrl(overrides.flagdEndpoint ?? env.FLAGD_ENDPOINT)
  const flagdEndpoint = explicitFlagdEndpoint ?? (flagdHost ? `http://${flagdHost}:${flagdPort}` : null)

  const ofrepEndpoint = cleanUrl(overrides.ofrepEndpoint ?? env.OFREP_ENDPOINT)
  const ofrepAuthToken = cleanStr(env.OFREP_AUTH_TOKEN)

  const flagshipEndpoint = cleanUrl(overrides.flagshipEndpoint ?? env.FLAGSHIP_ENDPOINT)
  const flagshipApiToken = cleanStr(env.FLAGSHIP_API_TOKEN)

  const backend = resolveFeatureFlagBackend(overrides.backend ?? env.FEATURE_FLAG_BACKEND, {
    gfeatureEndpoint: endpoint,
    ofrepEndpoint,
    flagdEndpoint,
    flagshipEndpoint,
  })

  const appVersion = cleanStr(overrides.appVersion ?? env.XWORKMATE_APP_VERSION ?? env.npm_package_version) ?? '1.2.7'
  const rawRefresh = Number(overrides.refreshIntervalMs ?? env.GFEATURE_REFRESH_INTERVAL_MS ?? 60_000)
  const refreshIntervalMs = Number.isFinite(rawRefresh) && rawRefresh >= 5_000 ? rawRefresh : 60_000
  const rawTimeout = Number(overrides.requestTimeoutMs ?? env.GFEATURE_REQUEST_TIMEOUT_MS ?? 5_000)
  const requestTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 500 ? rawTimeout : 5_000
  const localOverridesPath = cleanStr(overrides.localOverridesPath ?? env.GFEATURE_LOCAL_OVERRIDES_PATH)

  let configured = false
  if (backend === 'guance-gfeature') {
    configured = Boolean(endpoint && clientToken && environment)
  } else if (backend === 'ofrep') {
    configured = Boolean(ofrepEndpoint)
  } else if (backend === 'flagd') {
    configured = Boolean(flagdEndpoint)
  } else if (backend === 'cloudflare-flagship') {
    configured = Boolean(flagshipEndpoint)
  }

  return {
    backend,
    endpoint,
    clientToken,
    environment,
    project,
    mode,
    workspaceId,
    flagdEndpoint,
    flagdHost,
    flagdPort,
    ofrepEndpoint,
    ofrepAuthToken,
    flagshipEndpoint,
    flagshipApiToken,
    appVersion,
    refreshIntervalMs,
    requestTimeoutMs,
    localOverridesPath,
    configured,
  }
}

/**
 * Canonical JSON serialization (RFC 8785 / JCS-compatible key sorting) + SHA-256 digest
 * for deterministic local_snapshot verification and change detection.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(record[k])}`).join(',')}}`
}

export function computeJcsSha256(value: unknown): string {
  return createHash('sha256').update(canonicalJsonStringify(value)).digest('hex')
}

/**
 * Strips any PII (such as raw emails) or secret-bearing attributes from targeting contexts.
 */
export function sanitizeTargetingContext(
  raw: FeatureFlagTargetingContext | undefined,
  appVersion: string,
): FeatureFlagTargetingContext {
  const out: Record<string, string | number | boolean | undefined> = {}
  if (raw && typeof raw === 'object') {
    for (const [key, val] of Object.entries(raw)) {
      if (val === undefined) continue
      if (key !== 'targetingKey' && SENSITIVE_KEY_PATTERN.test(key)) continue
      if (typeof val === 'string') {
        const trimmed = val.trim()
        if (!trimmed) continue
        if (EMAIL_VALUE_PATTERN.test(trimmed)) {
          // Hash accidental email values if passed as targetingKey; drop otherwise.
          if (key === 'targetingKey') {
            out.targetingKey = `anon_${createHash('sha256').update(trimmed.toLowerCase()).digest('hex').slice(0, 16)}`
          }
          continue
        }
        out[key] = trimmed
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        out[key] = val
      }
    }
  }
  if (!out['app.version']) {
    out['app.version'] = appVersion
  }
  return out as FeatureFlagTargetingContext
}

/**
 * Builds an OpenFeature targeting context from `SvcPlusAccountService.getTenantSessionContext()`.
 * Never includes email, session tokens, or credentials.
 */
export function buildTargetingContextFromTenant(
  tenantCtx: TenantSessionContext | null | undefined,
  overrides: FeatureFlagTargetingContext | undefined,
  appVersion: string,
): FeatureFlagTargetingContext {
  const base: Record<string, string | number | boolean | undefined> = {
    'app.version': appVersion,
  }
  if (tenantCtx && tenantCtx.authenticated) {
    const targetingKey = tenantCtx.userId || tenantCtx.tenantId || undefined
    if (targetingKey) base.targetingKey = targetingKey
    if (tenantCtx.tenantId) base.tenantId = tenantCtx.tenantId
    if (tenantCtx.role) base.role = tenantCtx.role
    if (tenantCtx.edition) base.edition = tenantCtx.edition
  }
  return sanitizeTargetingContext({ ...base, ...overrides }, appVersion)
}
