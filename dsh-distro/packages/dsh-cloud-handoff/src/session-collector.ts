import type { Context } from '@deepseek-ai/cordis'
import { DEFAULT_CLOUD_URL, type SyncEventRecord } from './types.js'

const VALID_SESSION_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/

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

export interface CollectedLocalSession {
  readonly sessionId: string
  readonly title: string
  readonly events: SyncEventRecord[]
  readonly metadata: Record<string, unknown>
  readonly workspacePath?: string
}

interface LiveSessionLike {
  readonly id?: string
  readonly title?: string
  readonly name?: string
  ownEvents?(): unknown[]
  deriveMessages?(): unknown[]
  snapshot?(): Record<string, unknown>
}

interface SessionsServiceLike {
  get?(id: string): LiveSessionLike | undefined
}

interface WorkspaceRegistryLike {
  resolveBySession?(sessionId: string): unknown
}

function getOptionalService<T>(ctx: Context, name: string): T | undefined {
  try {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter === 'function') {
      const value = getter.call(ctx, name)
      if (value) return value as T
    }
  } catch {
    // Cordis 4.3 throws when a service is not declared in inject; degrade gracefully.
  }
  try {
    const direct = (ctx as unknown as Record<string, unknown>)[name]
    if (direct) return direct as T
  } catch {
    // Ignore proxy access errors when optional service is unavailable.
  }
  return undefined
}

function normalizeRawEvent(raw: unknown, fallbackSeq: number): SyncEventRecord {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>
    const seq = typeof obj.seq === 'number' && Number.isFinite(obj.seq) && obj.seq > 0
      ? Math.trunc(obj.seq)
      : fallbackSeq
    const type = typeof obj.type === 'string' && obj.type.trim() ? obj.type.trim() : 'event'
    const role = typeof obj.role === 'string' && obj.role.trim() ? obj.role.trim() : undefined
    const createdAt = typeof obj.createdAt === 'string' && obj.createdAt.trim()
      ? obj.createdAt.trim()
      : typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
        ? new Date(obj.timestamp).toISOString()
        : undefined
    const content = obj.content ?? obj.text ?? undefined
    const payload = obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.payload)
      ? (obj.payload as Record<string, unknown>)
      : obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
        ? (obj.data as Record<string, unknown>)
        : undefined
    return {
      seq,
      type,
      ...(role ? { role } : {}),
      ...(content !== undefined ? { content } : {}),
      ...(payload ? { payload } : {}),
      ...(createdAt ? { createdAt } : {}),
    }
  }
  return {
    seq: fallbackSeq,
    type: 'event',
    content: raw,
  }
}

function extractWorkspacePath(resolved: unknown): string | undefined {
  if (typeof resolved === 'string' && resolved.trim()) return resolved.trim()
  if (resolved && typeof resolved === 'object' && !Array.isArray(resolved)) {
    const rec = resolved as Record<string, unknown>
    for (const key of ['directory', 'path', 'mainDirectory', 'root']) {
      if (typeof rec[key] === 'string' && rec[key].trim()) {
        return rec[key].trim()
      }
    }
  }
  return undefined
}

/**
 * Best-effort snapshot collector for a live DSH session. Uses Cordis 4.3-safe
 * optional lookups so callers work identically in full runtime, Cloud-Web, and
 * isolated unit tests.
 */
export function collectLocalSessionSnapshot(
  ctx: Context,
  rawSessionId: string,
  overrides: {
    readonly title?: string
    readonly metadata?: Record<string, unknown>
    readonly events?: readonly SyncEventRecord[]
  } = {},
): CollectedLocalSession {
  const sessionId = validateSessionId(rawSessionId)
  const sessionsSvc = getOptionalService<SessionsServiceLike>(ctx, 'sessions')
  const live = sessionsSvc?.get?.(sessionId)

  let title = overrides.title?.trim() ?? ''
  let rawEvents: unknown[] = []
  let metadata: Record<string, unknown> = { ...(overrides.metadata ?? {}) }

  if (live) {
    if (!title) {
      title = (typeof live.title === 'string' && live.title.trim())
        ? live.title.trim()
        : (typeof live.name === 'string' && live.name.trim())
          ? live.name.trim()
          : ''
    }
    if (!overrides.events) {
      try {
        if (typeof live.ownEvents === 'function') {
          const own = live.ownEvents()
          if (Array.isArray(own)) rawEvents = own
        } else if (typeof live.deriveMessages === 'function') {
          const derived = live.deriveMessages()
          if (Array.isArray(derived)) rawEvents = derived
        }
      } catch {
        // Keep snapshot resilient if a live session does not expose events.
      }
    }
    try {
      const snap = typeof live.snapshot === 'function' ? live.snapshot() : undefined
      if (snap && typeof snap === 'object') {
        if (!title && typeof snap.title === 'string' && snap.title.trim()) {
          title = snap.title.trim()
        }
        if (snap.metadata && typeof snap.metadata === 'object' && !Array.isArray(snap.metadata)) {
          metadata = { ...(snap.metadata as Record<string, unknown>), ...metadata }
        }
      }
    } catch {
      // Optional metadata read failure is non-fatal.
    }
  }

  const events = overrides.events
    ? overrides.events.map((ev, idx) => normalizeRawEvent(ev, idx + 1))
    : rawEvents.map((ev, idx) => normalizeRawEvent(ev, idx + 1))

  const wsRegistry = getOptionalService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  let workspacePath: string | undefined
  try {
    workspacePath = extractWorkspacePath(wsRegistry?.resolveBySession?.(sessionId))
  } catch {
    workspacePath = undefined
  }

  return {
    sessionId,
    title: title || sessionId,
    events,
    metadata,
    ...(workspacePath ? { workspacePath } : {}),
  }
}
