import { DEFAULT_CLOUD_URL } from './types.js'

export const VALID_SESSION_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/

export class CloudHandoffError extends Error {
  readonly statusCode: number
  readonly errorCode: string
  readonly details?: Record<string, unknown>

  constructor(options: {
    statusCode: number
    errorCode: string
    message: string
    details?: Record<string, unknown>
  }) {
    super(options.message)
    this.name = 'CloudHandoffError'
    this.statusCode = options.statusCode
    this.errorCode = options.errorCode
    if (options.details) {
      this.details = options.details
    }
  }
}

export function validateSessionId(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..' || !VALID_SESSION_ID_RE.test(trimmed)) {
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'invalid_session_id',
      message: 'sessionId must match [A-Za-z0-9._:@-]{1,128}',
    })
  }
  return trimmed
}

/**
 * Validates the cloud base URL and builds a strictly zero-token handoff URL.
 * Authentication is performed exclusively by `accounts.svc.plus` SSO cookies.
 */
export function buildCloudHandoffUrl(cloudBaseUrl: string | null | undefined, sessionId: string): string {
  const safeId = validateSessionId(sessionId)
  const raw = (cloudBaseUrl ?? '').trim() || DEFAULT_CLOUD_URL
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'invalid_cloud_url',
      message: `Invalid cloud handoff URL: ${raw}`,
    })
  }
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  if (parsed.protocol !== 'https:' && !(isLoopback && parsed.protocol === 'http:' && parsed.port)) {
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'insecure_cloud_url',
      message: 'Cloud handoff URL must use HTTPS (or loopback HTTP with explicit port)',
    })
  }
  if (parsed.username || parsed.password) {
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'invalid_cloud_url',
      message: 'Cloud handoff URL must not embed credentials',
    })
  }
  const target = new URL('/', parsed.origin)
  target.searchParams.set('handoffSession', safeId)
  return target.toString()
}

/**
 * Builds a strictly zero-token custom-protocol deep link to reopen a synced
 * session in the local XWorkmate Desktop App (`xworkmate://handoff?handoffSession=<id>`).
 */
export function buildDesktopHandoffUrl(sessionId: string): string {
  const safeId = validateSessionId(sessionId)
  const params = new URLSearchParams()
  params.set('handoffSession', safeId)
  return `xworkmate://handoff?${params.toString()}`
}
