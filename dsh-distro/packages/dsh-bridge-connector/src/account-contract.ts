/** Minimal runtime contract consumed from the separately installed account plugin. */
export interface ManagedBridgeAuth {
  readonly bridgeServerUrl: string
  readonly bridgeToken: string
}

export interface SvcPlusAccountService {
  getManagedBridgeAuth(): ManagedBridgeAuth | null
  subscribe(listener: () => void): () => void
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])
const EXPLICIT_PORT_IN_AUTHORITY = /^https?:\/\/[^/?#]+:(\d{1,5})(?:[/?#]|$)/i

export class ServiceUrlValidationError extends Error {
  readonly code = 'invalid_service_url'

  constructor(message: string) {
    super(message)
    this.name = 'ServiceUrlValidationError'
  }
}

/** Validate bridge service URLs without requiring the account package at runtime. */
export function validateServiceUrl(rawUrl: string, label = 'Service'): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) throw new ServiceUrlValidationError(`${label} URL is required`)

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ServiceUrlValidationError(`${label} URL must be a valid URL`)
  }
  if (!parsed.hostname) throw new ServiceUrlValidationError(`${label} URL must include a host`)
  if (parsed.username || parsed.password) throw new ServiceUrlValidationError(`${label} URL must not contain embedded credentials`)
  if (parsed.search || parsed.hash) throw new ServiceUrlValidationError(`${label} URL must not contain query parameters or fragments`)

  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  if (parsed.protocol === 'https:') return `${parsed.origin}${cleanPath}`
  if (parsed.protocol === 'http:') {
    const portMatch = EXPLICIT_PORT_IN_AUTHORITY.exec(trimmed)
    const portNum = portMatch ? Number(portMatch[1]) : 0
    if (
      LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) &&
      Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535
    ) {
      return `${parsed.origin}${cleanPath}`
    }
    throw new ServiceUrlValidationError(`${label} URL must use https:// for remote endpoints (http:// is allowed only for http://127.0.0.1:<port> or http://localhost:<port>)`)
  }
  throw new ServiceUrlValidationError(`${label} URL must use https:// (or loopback http://)`)
}

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi
const TOKEN_KV_PATTERN = /(\"(?:token|access_token|bridgeToken|BRIDGE_AUTH_TOKEN|mfaToken|mfaTicket|password)\"\s*:\s*\")[^\"]*(\")/gi

export function redactSecrets(
  input: string,
  knownSecrets: readonly (string | null | undefined)[] = [],
): string {
  let sanitized = input
  for (const secret of knownSecrets) {
    const trimmed = secret?.trim()
    if (trimmed && trimmed.length >= 4) sanitized = sanitized.split(trimmed).join('[REDACTED]')
  }
  return sanitized.replace(BEARER_PATTERN, 'Bearer [REDACTED]').replace(TOKEN_KV_PATTERN, '$1[REDACTED]$2')
}
