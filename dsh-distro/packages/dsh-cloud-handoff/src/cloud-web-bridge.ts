import { createHash, randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { CloudHandoffError } from './session-collector.js'
import {
  DEFAULT_CLOUD_URL,
  type CloudSyncStatusLike,
  type SvcPlusAccountLike,
  type TenantSessionContextLike,
} from './types.js'

export const CLOUD_SSO_SESSION_SYMBOL = Symbol.for('xworkmate.cloudSsoSession')

const DEFAULT_ACCOUNTS_BASE_URL = 'https://accounts.svc.plus'
const DEFAULT_LOCAL_BRIDGE_URL = 'http://127.0.0.1:8787'
const DEFAULT_CACHE_TTL_MS = 60_000
const DEFAULT_TIMEOUT_MS = 8_000
const MAX_CACHE_ENTRIES = 256
const SYNC_METHOD_PREFIX = 'xworkmate.sync.'
const VALID_SYNC_METHOD_RE = /^xworkmate\.sync\.[a-z0-9]+(?:\.[a-z0-9_-]+)*$/
const FORBIDDEN_BRIDGE_PATH_RE = /\/(?:acp-server|gateway)(?:\/|$)/i

const LOCAL_CLOUD_HOSTS = new Set([
  'xworkmate-cloud.svc.plus',
  'xworkmate-remote-desktop.svc.plus',
])

export interface VerifiedCloudSsoSessionLike {
  readonly authenticated: true
  readonly userId?: string | null
  readonly tenantId?: string | null
  readonly email?: string | null
  readonly role?: string | null
}

export interface CloudWebResolvedAccount {
  readonly account: SvcPlusAccountLike
  readonly userScopeKey: string
}

export interface CloudWebAccountResolverOptions {
  readonly accountsBaseUrl?: string
  readonly localBridgeUrl?: string
  readonly publicUrl?: string
  readonly fetchFn?: typeof fetch
  readonly cacheTtlMs?: number
  readonly timeoutMs?: number
  readonly now?: () => number
}

interface CacheEntry {
  readonly expiresAt: number
  readonly resolved: CloudWebResolvedAccount
}

interface JsonRpcEnvelope<T> {
  readonly result?: T
  readonly error?: {
    readonly code?: unknown
    readonly message?: unknown
    readonly data?: unknown
  }
}

export function getVerifiedCloudSsoSession(req: IncomingMessage): VerifiedCloudSsoSessionLike | null {
  const attached = (req as unknown as Record<symbol, unknown>)[CLOUD_SSO_SESSION_SYMBOL]
  if (!attached || typeof attached !== 'object') return null
  const candidate = attached as Partial<VerifiedCloudSsoSessionLike>
  return candidate.authenticated === true ? (candidate as VerifiedCloudSsoSessionLike) : null
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const segment of cookieHeader.split(';')) {
    const eqIndex = segment.indexOf('=')
    if (eqIndex === -1) continue
    if (segment.slice(0, eqIndex).trim() === name) {
      const value = segment.slice(eqIndex + 1).trim()
      return value.length > 0 ? value : null
    }
  }
  return null
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function firstNonEmptyString(values: readonly unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim()
    }
  }
  return ''
}

function redactSecrets(message: string, secrets: readonly string[]): string {
  let out = message
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]'
}

function resolveBridgeRpcUrl(
  bridgeServerUrl: string,
  localBridgeUrl: string | undefined,
  publicUrl: string,
): string {
  const explicitLocal = (localBridgeUrl ?? '').trim().replace(/\/+$/, '')
  const trimmedServer = bridgeServerUrl.trim().replace(/\/+$/, '')
  if (explicitLocal) {
    return explicitLocal.endsWith('/acp/rpc') ? explicitLocal : `${explicitLocal}/acp/rpc`
  }

  let parsed: URL
  try {
    parsed = new URL(trimmedServer)
  } catch {
    throw new CloudHandoffError({
      statusCode: 502,
      errorCode: 'invalid_bridge_url',
      message: 'Managed bridge URL from accounts service is invalid',
    })
  }
  if (FORBIDDEN_BRIDGE_PATH_RE.test(parsed.pathname)) {
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'invalid_bridge_endpoint',
      message: 'Managed bridge URL must target the unified /acp/rpc endpoint',
    })
  }

  const publicHost = (() => {
    try {
      return new URL(publicUrl).hostname.toLowerCase()
    } catch {
      return ''
    }
  })()
  const serverHost = parsed.hostname.toLowerCase()
  if (serverHost === publicHost || LOCAL_CLOUD_HOSTS.has(serverHost)) {
    return `${DEFAULT_LOCAL_BRIDGE_URL}/acp/rpc`
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(serverHost))) {
    throw new CloudHandoffError({
      statusCode: 502,
      errorCode: 'insecure_bridge_url',
      message: 'Refusing non-TLS remote bridge URL',
    })
  }
  return trimmedServer.endsWith('/acp/rpc') ? trimmedServer : `${trimmedServer}/acp/rpc`
}

function mapRpcErrorCodeToStatus(code: number): number {
  if (code === -32001) return 401
  if (code === -32003) return 403
  if (code === -32004) return 404
  if (code === -32009) return 409
  return 400
}

function buildUserScopeKey(tenantId: string | null, userId: string | null): string {
  const tenant = (tenantId ?? '').trim() || 'default'
  const user = (userId ?? '').trim() || 'anon'
  return `${tenant}:${user}`
}

function buildPerUserAccountAdapter(params: {
  readonly bridgeRpcUrl: string
  readonly bridgeServerUrl: string
  readonly bridgeToken: string
  readonly xcSession: string
  readonly tenantId: string | null
  readonly userId: string | null
  readonly role: string
  readonly fetchFn: typeof fetch
  readonly timeoutMs: number
}): SvcPlusAccountLike {
  const secrets = [params.bridgeToken, params.xcSession].filter(Boolean)
  const bridgeEndpointHost = (() => {
    try {
      return new URL(params.bridgeServerUrl).host
    } catch {
      return null
    }
  })()
  const memoryNamespace =
    params.tenantId && params.userId
      ? `tenant:${params.tenantId}:user:${params.userId}`
      : null

  const syncStatus: CloudSyncStatusLike = {
    enabled: true,
    edition: 'cloud-web',
    tenantId: params.tenantId,
    bridgeEndpointHost,
    lastSyncAtMs: null,
    lastError: null,
  }

  const tenantContext: TenantSessionContextLike = {
    authenticated: true,
    tenantId: params.tenantId,
    userId: params.userId,
    role: params.role,
    edition: 'cloud-web',
    bridgeServerUrl: params.bridgeServerUrl,
    memoryNamespace,
  }

  return {
    getCloudSyncStatus: () => syncStatus,
    getTenantSessionContext: () => tenantContext,
    getKnownSecretsForRedaction: () => secrets,
    async invokeCloudSync<T>(
      method: string,
      rpcParams: Record<string, unknown> = {},
      options?: { readonly timeoutMs?: number },
    ): Promise<T> {
      const trimmedMethod = method.trim()
      if (!trimmedMethod.startsWith(SYNC_METHOD_PREFIX) || !VALID_SYNC_METHOD_RE.test(trimmedMethod)) {
        throw new CloudHandoffError({
          statusCode: 400,
          errorCode: 'invalid_sync_method',
          message: `Cloud sync method must start with "${SYNC_METHOD_PREFIX}"`,
        })
      }

      const timeoutMs =
        typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
          ? options.timeoutMs
          : params.timeoutMs

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      let response: Response
      try {
        response = await params.fetchFn(params.bridgeRpcUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            authorization: `Bearer ${params.bridgeToken}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: randomUUID(),
            method: trimmedMethod,
            params: rpcParams,
          }),
          signal: controller.signal,
        })
      } catch (error) {
        const isAbort = error instanceof Error && error.name === 'AbortError'
        const rawMsg = error instanceof Error ? error.message : String(error)
        throw new CloudHandoffError({
          statusCode: isAbort ? 504 : 502,
          errorCode: isAbort ? 'bridge_sync_timeout' : 'bridge_sync_network_error',
          message: redactSecrets(
            isAbort ? `Cloud sync RPC "${trimmedMethod}" timed out` : `Cloud sync RPC failed: ${rawMsg}`,
            secrets,
          ),
        })
      } finally {
        clearTimeout(timer)
      }

      const rawText = await response.text()
      if (!response.ok) {
        throw new CloudHandoffError({
          statusCode: response.status,
          errorCode: response.status === 401 ? 'bridge_unauthorized' : response.status === 403 ? 'bridge_forbidden' : 'bridge_sync_http_error',
          message: redactSecrets(
            rawText.trim() ? `Bridge sync HTTP ${response.status}: ${rawText.trim().slice(0, 400)}` : `Bridge sync HTTP ${response.status}`,
            secrets,
          ),
        })
      }

      let envelope: JsonRpcEnvelope<T>
      try {
        envelope = JSON.parse(rawText) as JsonRpcEnvelope<T>
      } catch {
        throw new CloudHandoffError({
          statusCode: 502,
          errorCode: 'bridge_sync_invalid_json',
          message: 'Bridge sync returned invalid JSON response',
        })
      }

      if (envelope.error) {
        const rpcCode = typeof envelope.error.code === 'number' ? envelope.error.code : -32000
        const rpcMessage = typeof envelope.error.message === 'string' && envelope.error.message.trim()
          ? envelope.error.message.trim()
          : `Bridge sync RPC error ${rpcCode}`
        const errorData = asRecord(envelope.error.data)
        const errorCode = typeof errorData.errorCode === 'string' && errorData.errorCode.trim()
          ? errorData.errorCode.trim()
          : `rpc_${rpcCode}`
        throw new CloudHandoffError({
          statusCode: mapRpcErrorCodeToStatus(rpcCode),
          errorCode,
          message: redactSecrets(rpcMessage, secrets),
        })
      }

      if (!('result' in envelope)) {
        throw new CloudHandoffError({
          statusCode: 502,
          errorCode: 'bridge_sync_missing_result',
          message: 'Bridge sync response missing result field',
        })
      }

      return envelope.result as T
    },
  }
}

export type CloudWebAccountResolver = (req: IncomingMessage) => Promise<CloudWebResolvedAccount | null>

export function createCloudWebAccountResolver(
  options: CloudWebAccountResolverOptions = {},
): CloudWebAccountResolver {
  const accountsBaseUrl = (
    options.accountsBaseUrl
    ?? process.env.DSH_ACCOUNTS_SSO_BASE_URL
    ?? DEFAULT_ACCOUNTS_BASE_URL
  ).trim().replace(/\/+$/, '')
  const publicUrl = (
    options.publicUrl
    ?? process.env.DSH_ACCOUNTS_SSO_PUBLIC_URL
    ?? process.env.DSH_PUBLIC_URL
    ?? DEFAULT_CLOUD_URL
  ).trim().replace(/\/+$/, '')
  const localBridgeUrl = options.localBridgeUrl ?? process.env.XWORKMATE_LOCAL_BRIDGE_URL
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const nowFn = options.now ?? Date.now
  const cache = new Map<string, CacheEntry>()

  function pruneExpired(now: number): void {
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= now) {
        cache.delete(key)
      }
    }
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value
      if (oldestKey !== undefined) cache.delete(oldestKey)
    }
  }

  return async (req: IncomingMessage): Promise<CloudWebResolvedAccount | null> => {
    const sso = getVerifiedCloudSsoSession(req)
    if (!sso) return null

    const xcSession = parseCookieValue(req.headers.cookie, 'xc_session')
    if (!xcSession) return null

    const cacheKey = createHash('sha256').update(xcSession).digest('hex')
    const now = nowFn()
    const cached = cache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached.resolved
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let response: Response
    try {
      response = await fetchFn(`${accountsBaseUrl}/api/auth/xworkmate/profile/sync`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          cookie: `xc_session=${xcSession}`,
        },
        signal: controller.signal,
      })
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }

    if (!response.ok) {
      return null
    }

    let rawPayload: unknown
    try {
      rawPayload = await response.json()
    } catch {
      return null
    }

    const payload = asRecord(rawPayload)
    const services = asRecord(payload.services)
    const endpoints = asRecord(payload.endpoints)
    const profile = asRecord(payload.profile)
    const credentials = asRecord(payload.credentials)
    const bridgeCredential = asRecord(credentials.bridge)
    const sessionCtx = asRecord(payload.sessionContext)

    const bridgeToken = firstNonEmptyString([
      bridgeCredential.token,
      payload.bridgeToken,
      payload.BRIDGE_AUTH_TOKEN,
      credentials.bridgeToken,
    ])
    if (!bridgeToken) {
      return null
    }

    const bridgeServerUrl = firstNonEmptyString([
      payload.bridgeServerUrl,
      payload.BRIDGE_SERVER_URL,
      services.bridge,
      endpoints.bridge,
      profile.bridgeServerUrl,
      DEFAULT_CLOUD_URL,
    ])

    let bridgeRpcUrl: string
    try {
      bridgeRpcUrl = resolveBridgeRpcUrl(bridgeServerUrl, localBridgeUrl, publicUrl)
    } catch {
      return null
    }

    const tenantId = firstNonEmptyString([
      sessionCtx.tenantId,
      payload.tenantId,
      profile.tenantId,
      sso.tenantId,
    ]) || null
    const userId = firstNonEmptyString([
      sessionCtx.userId,
      profile.id,
      profile.userId,
      sso.userId,
    ]) || null
    const role = firstNonEmptyString([sessionCtx.role, profile.role, sso.role]) || 'tenant'

    const resolved: CloudWebResolvedAccount = {
      userScopeKey: buildUserScopeKey(tenantId, userId),
      account: buildPerUserAccountAdapter({
        bridgeRpcUrl,
        bridgeServerUrl,
        bridgeToken,
        xcSession,
        tenantId,
        userId,
        role,
        fetchFn,
        timeoutMs,
      }),
    }

    if (cacheTtlMs > 0) {
      pruneExpired(now)
      cache.set(cacheKey, {
        expiresAt: now + cacheTtlMs,
        resolved,
      })
    }

    return resolved
  }
}
