import { randomUUID } from 'node:crypto'
import { AccountsSvcPlusError } from './accounts-client.js'
import type { ManagedBridgeAuth } from './types.js'
import { redactSecrets, validateServiceUrl } from './url-policy.js'

const SYNC_METHOD_PREFIXES = ['xworkmate.sync.', 'xworkmate.env.', 'xworkmate.vault.'] as const
const VALID_SYNC_METHOD_RE = /^xworkmate\.(?:sync|env|vault)\.[a-z0-9]+(?:\.[a-z0-9_-]+)*$/
const FORBIDDEN_BRIDGE_PATH_RE = /\/(?:acp-server|gateway)(?:\/|$)/i
const DEFAULT_SYNC_TIMEOUT_MS = 15_000

export interface InvokeManagedBridgeSyncOptions {
  readonly fetchFn?: typeof fetch
  readonly timeoutMs?: number
}

interface JsonRpcErrorBody {
  readonly code?: unknown
  readonly message?: unknown
  readonly data?: unknown
}

interface JsonRpcResponseEnvelope<T> {
  readonly jsonrpc?: unknown
  readonly id?: unknown
  readonly result?: T
  readonly error?: JsonRpcErrorBody
}

/**
 * Resolves the unified managed bridge RPC endpoint (`${origin}${path}/acp/rpc`).
 * Never constructs provider-specific `/acp-server/*` or `/gateway/*` paths.
 */
export function resolveRpcEndpoint(bridgeServerUrl: string): string {
  const validated = validateServiceUrl(bridgeServerUrl, { label: 'Bridge' })
  const parsed = new URL(validated)
  if (FORBIDDEN_BRIDGE_PATH_RE.test(parsed.pathname)) {
    throw new AccountsSvcPlusError({
      statusCode: 400,
      errorCode: 'invalid_bridge_endpoint',
      message: 'Managed bridge URL must target the unified /acp/rpc endpoint',
    })
  }
  if (validated.endsWith('/acp/rpc')) {
    return validated
  }
  return `${validated}/acp/rpc`
}

function mapRpcErrorCodeToStatus(code: number): number {
  if (code === -32001) return 401
  if (code === -32003) return 403
  if (code === -32004) return 404
  if (code === -32009) return 409
  return 400
}

/**
 * Host-only JSON-RPC 2.0 client for `xworkmate.sync.*` methods routed strictly
 * through the unified managed bridge `/acp/rpc` endpoint.
 */
export async function invokeManagedBridgeSync<T>(
  auth: ManagedBridgeAuth,
  method: string,
  params: Record<string, unknown>,
  options: InvokeManagedBridgeSyncOptions = {},
): Promise<T> {
  const trimmedMethod = method.trim()
  const hasAllowedPrefix = SYNC_METHOD_PREFIXES.some((prefix) => trimmedMethod.startsWith(prefix))
  if (!hasAllowedPrefix || !VALID_SYNC_METHOD_RE.test(trimmedMethod)) {
    throw new AccountsSvcPlusError({
      statusCode: 400,
      errorCode: 'invalid_sync_method',
      message: 'Cloud sync method must start with "xworkmate.sync.", "xworkmate.env.", or "xworkmate.vault."',
      knownSecrets: [auth.bridgeToken],
    })
  }

  const token = auth.bridgeToken.trim()
  if (!token) {
    throw new AccountsSvcPlusError({
      statusCode: 401,
      errorCode: 'bridge_disconnected',
      message: 'Missing managed bridge authorization token',
    })
  }

  const endpoint = resolveRpcEndpoint(auth.bridgeServerUrl)
  const fetchImpl = options.fetchFn ?? fetch
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_SYNC_TIMEOUT_MS

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  let response: Response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: randomUUID(),
        method: trimmedMethod,
        params,
      }),
      signal: controller.signal,
    })
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error)
    const isAbort = error instanceof Error && error.name === 'AbortError'
    throw new AccountsSvcPlusError({
      statusCode: isAbort ? 504 : 502,
      errorCode: isAbort ? 'bridge_sync_timeout' : 'bridge_sync_network_error',
      message: redactSecrets(
        isAbort ? `Cloud sync RPC "${trimmedMethod}" timed out` : `Cloud sync RPC failed: ${rawMessage}`,
        [token],
      ),
      knownSecrets: [token],
    })
  } finally {
    clearTimeout(timer)
  }

  const rawBody = await response.text()
  if (!response.ok) {
    const safeBody = redactSecrets(rawBody.trim().slice(0, 512), [token])
    throw new AccountsSvcPlusError({
      statusCode: response.status,
      errorCode:
        response.status === 401
          ? 'bridge_unauthorized'
          : response.status === 403
            ? 'bridge_forbidden'
            : 'bridge_sync_http_error',
      message: safeBody
        ? `Bridge sync HTTP ${response.status}: ${safeBody}`
        : `Bridge sync HTTP ${response.status}`,
      knownSecrets: [token],
    })
  }

  let payload: JsonRpcResponseEnvelope<T>
  try {
    payload = JSON.parse(rawBody) as JsonRpcResponseEnvelope<T>
  } catch {
    throw new AccountsSvcPlusError({
      statusCode: 502,
      errorCode: 'bridge_sync_invalid_json',
      message: 'Bridge sync returned malformed JSON response',
      knownSecrets: [token],
    })
  }

  if (payload && typeof payload === 'object' && payload.error) {
    const rpcCode = typeof payload.error.code === 'number' ? payload.error.code : -32000
    const rpcMessage =
      typeof payload.error.message === 'string' && payload.error.message.trim()
        ? payload.error.message.trim()
        : `Bridge sync RPC error ${rpcCode}`
    const errorData =
      payload.error.data && typeof payload.error.data === 'object' && !Array.isArray(payload.error.data)
        ? (payload.error.data as Record<string, unknown>)
        : undefined
    const dataErrorCode =
      typeof errorData?.errorCode === 'string' && errorData.errorCode.trim()
        ? errorData.errorCode.trim()
        : `rpc_${rpcCode}`
    throw new AccountsSvcPlusError({
      statusCode: mapRpcErrorCodeToStatus(rpcCode),
      errorCode: dataErrorCode,
      message: redactSecrets(rpcMessage, [token]),
      knownSecrets: [token],
    })
  }

  if (!payload || typeof payload !== 'object' || !('result' in payload)) {
    throw new AccountsSvcPlusError({
      statusCode: 502,
      errorCode: 'bridge_sync_missing_result',
      message: 'Bridge sync response missing result field',
      knownSecrets: [token],
    })
  }

  return payload.result as T
}
