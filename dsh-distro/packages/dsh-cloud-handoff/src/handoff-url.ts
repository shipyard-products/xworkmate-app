import { DEFAULT_CLOUD_URL, DEFAULT_DESKTOP_APP_SCHEME } from './types.js'

export const VALID_SESSION_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/
const SAFE_DESKTOP_SCHEME_RE = /^[a-z][a-z0-9+.-]{1,31}:\/\/[a-z0-9._-]+$/i
const FORBIDDEN_DESKTOP_SCHEMES = new Set(['http', 'https', 'javascript', 'data', 'vbscript', 'file'])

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
 * Validates and normalizes a custom desktop app URL scheme prefix
 * (default `xworkmate://handoff`), rejecting web/script schemes,
 * credentials, query strings, or fragments.
 */
export function normalizeDesktopAppScheme(rawScheme?: string | null): string {
  const candidate = (rawScheme ?? '').trim().replace(/\/+$/, '') || DEFAULT_DESKTOP_APP_SCHEME
  if (!SAFE_DESKTOP_SCHEME_RE.test(candidate)) {
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'invalid_desktop_app_scheme',
      message: `Invalid desktopAppScheme: ${candidate}`,
    })
  }
  const scheme = candidate.slice(0, candidate.indexOf('://')).toLowerCase()
  if (FORBIDDEN_DESKTOP_SCHEMES.has(scheme)) {
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'invalid_desktop_app_scheme',
      message: `Forbidden desktopAppScheme protocol: ${scheme}`,
    })
  }
  return candidate.toLowerCase()
}

/**
 * Builds a strictly zero-token custom-protocol deep link to reopen a synced
 * session in the local XWorkmate Desktop App (`xworkmate://handoff?handoffSession=<id>`).
 */
export function buildDesktopHandoffUrl(
  sessionId: string,
  desktopAppScheme: string = DEFAULT_DESKTOP_APP_SCHEME,
): string {
  const safeId = validateSessionId(sessionId)
  const baseScheme = normalizeDesktopAppScheme(desktopAppScheme)
  const params = new URLSearchParams()
  params.set('handoffSession', safeId)
  return `${baseScheme}?${params.toString()}`
}
