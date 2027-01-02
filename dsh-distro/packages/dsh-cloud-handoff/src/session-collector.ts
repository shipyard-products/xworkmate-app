import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  CloudHandoffError,
  buildCloudHandoffUrl,
  buildDesktopHandoffUrl,
  validateSessionId,
} from './handoff-url.js'
import type { SyncEventRecord } from './types.js'

export {
  CloudHandoffError,
  buildCloudHandoffUrl,
  buildDesktopHandoffUrl,
  validateSessionId,
}

const NATIVE_PREVIEW_MAX_CHARS = 512
const SYNTHETIC_WORKSPACE_DIR_NAMES = new Set([
  'dsh-chat-import-workspace',
])

const HOST_HEADER_WHITELIST = [
  'version',
  'id',
  'createdAt',
  'cwd',
  'parentSession',
  'isSeeded',
  'origin',
  'delegationDepth',
  'agentPreset',
] as const

/**
 * Returns true for synthetic/non-project working directories (such as DSH chat
 * import workspaces) that must never be uploaded via workspace file sync.
 */
export function isSyntheticWorkspaceDir(dir: string): boolean {
  const trimmed = dir.trim()
  if (!trimmed) return false
  const leaf = basename(trimmed).toLowerCase()
  if (SYNTHETIC_WORKSPACE_DIR_NAMES.has(leaf)) return true
  const segments = trimmed.split(/[\\/]+/).map((s) => s.toLowerCase())
  return segments.some((seg) => SYNTHETIC_WORKSPACE_DIR_NAMES.has(seg))
}

/**
 * Strip `undefined` fields, normalize non-finite numbers and `-0` to `null`,
 * and guard circular references so DSH's lossless JSON validation accepts
 * exported and re-imported events and headers.
 */
export function sanitizeLosslessJson<T = unknown>(
  value: T,
  ancestors: Set<object> = new Set(),
): T {
  if (value === null) return null as T
  const kind = typeof value
  if (kind === 'string' || kind === 'boolean') return value
  if (kind === 'number') {
    if (Number.isFinite(value) && !Object.is(value, -0)) return value
    return null as T
  }
  if (kind !== 'object') {
    return undefined as T
  }
  const obj = value as object
  if (ancestors.has(obj)) {
    return undefined as T
  }
  ancestors.add(obj)
  try {
    if (Array.isArray(obj)) {
      const out = obj.map((item) => {
        const cleaned = sanitizeLosslessJson(item, ancestors)
        return cleaned === undefined ? null : cleaned
      })
      return out as T
    }
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(obj as Record<string, unknown>)) {
      const cleaned = sanitizeLosslessJson(item, ancestors)
      if (cleaned !== undefined) {
        out[key] = cleaned
      }
    }
    return out as T
  } finally {
    ancestors.delete(obj)
  }
}

export function sanitizeDshHeader(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of HOST_HEADER_WHITELIST) {
    if (src[key] !== undefined) {
      out[key] = src[key]
    }
  }
  if (Object.keys(out).length === 0) return undefined
  return sanitizeLosslessJson(out)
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
  readonly header?: Record<string, unknown>
  readonly seq?: number
  readEvents?(fromSeq?: number, toSeqExclusive?: number): Promise<readonly unknown[]>
  snapshotEvents?(fromSeq?: number, toSeqExclusive?: number): readonly unknown[]
  ownEvents?(): unknown[]
  deriveMessages?(): unknown[]
  snapshot?(): Record<string, unknown>
}

interface SessionsServiceLike {
  get?(id: string): LiveSessionLike | undefined
}

interface PersistenceHandleLike {
  readonly header?: Record<string, unknown>
  read?(offset?: number, length?: number): Promise<{ readonly events?: readonly unknown[] }>
  close?(): Promise<void>
}

interface SessionPersistenceLike {
  open?(id: string, access: 'read' | 'write'): Promise<PersistenceHandleLike>
  readFrom?(id: string, fromSeq?: number): Promise<{ readonly meta?: Record<string, unknown>; readonly events?: readonly unknown[] } | null>
}

interface WorkspaceRegistryLike {
  resolveBySession?(sessionId: string): unknown
  environments?: {
    mainDirectory?(envId: string): string | undefined
    get?(envId: string): unknown
  }
}

export function getOptionalHostService<T>(ctx: Context, name: string): T | undefined {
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

function isNativeDshEvent(obj: Record<string, unknown>): boolean {
  return (
    typeof obj.type === 'string'
    && obj.type.trim().length > 0
    && 'data' in obj
    && typeof obj.seq === 'number'
    && Number.isSafeInteger(obj.seq)
    && obj.seq >= 0
    && !('payload' in obj)
  )
}

function extractPreviewFields(obj: Record<string, unknown>): {
  readonly role?: string
  readonly content?: unknown
} {
  const type = typeof obj.type === 'string' ? obj.type : ''
  const data = obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
    ? (obj.data as Record<string, unknown>)
    : undefined

  if (data) {
    if (type === 'user/message') {
      return {
        role: typeof data.role === 'string' && data.role.trim() ? data.role.trim() : 'user',
        ...(data.content !== undefined ? { content: data.content } : {}),
      }
    }
    if (type === 'assistant/message' || type === 'tool/result' || type === 'system/message' || type === 'developer/message') {
      const msg = data.message && typeof data.message === 'object' && !Array.isArray(data.message)
        ? (data.message as Record<string, unknown>)
        : undefined
      if (msg) {
        return {
          ...(typeof msg.role === 'string' && msg.role.trim() ? { role: msg.role.trim() } : {}),
          ...(msg.content !== undefined ? { content: msg.content } : {}),
        }
      }
    }
  }

  const role = typeof obj.role === 'string' && obj.role.trim() ? obj.role.trim() : undefined
  const content = obj.content ?? obj.text ?? undefined
  return {
    ...(role ? { role } : {}),
    ...(content !== undefined ? { content } : {}),
  }
}

function compactNativePreviewContent(raw: unknown): unknown {
  if (raw === undefined || raw === null) return undefined
  let text = ''
  if (typeof raw === 'string') {
    text = raw
  } else if (Array.isArray(raw)) {
    const parts: string[] = []
    for (const item of raw) {
      if (typeof item === 'string') {
        parts.push(item)
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        if (typeof rec.text === 'string') {
          parts.push(rec.text)
        }
      }
      if (parts.join('\n').length >= NATIVE_PREVIEW_MAX_CHARS) break
    }
    text = parts.join('\n')
  } else {
    try {
      text = JSON.stringify(sanitizeLosslessJson(raw)) ?? ''
    } catch {
      text = ''
    }
  }
  const trimmed = text.trim()
  if (!trimmed) return undefined
  if (trimmed.length <= NATIVE_PREVIEW_MAX_CHARS) return trimmed
  return `${trimmed.slice(0, NATIVE_PREVIEW_MAX_CHARS)}…`
}

function normalizeRawEvent(raw: unknown, fallbackSeq: number): SyncEventRecord {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>
    const native = isNativeDshEvent(obj)

    // xworkmate-bridge enforces 1-based StoredSyncEvent.Seq, while DSH 0.4.0
    // SessionEvent.seq is 0-based. Shift native DSH seqs by +1 on export and
    // preserve the exact native event inside payload.__dshNativeEvent.
    let seq: number
    let dshSeq: number | undefined
    if (native) {
      dshSeq = Math.trunc(obj.seq as number)
      seq = dshSeq + 1
    } else if (typeof obj.seq === 'number' && Number.isFinite(obj.seq) && obj.seq > 0) {
      seq = Math.trunc(obj.seq)
    } else {
      seq = fallbackSeq
    }

    const type = typeof obj.type === 'string' && obj.type.trim() ? obj.type.trim() : 'event'
    const { role, content } = extractPreviewFields(obj)
    const createdAt = typeof obj.createdAt === 'string' && obj.createdAt.trim()
      ? obj.createdAt.trim()
      : typeof obj.time === 'number' && Number.isFinite(obj.time)
        ? new Date(obj.time).toISOString()
        : typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
          ? new Date(obj.timestamp).toISOString()
          : undefined

    // For native DSH events, store the lossless envelope ONCE in __dshNativeEvent
    // plus a compact preview string in `content` — avoiding 3x payload duplication
    // of `obj.data` across content, spread payload, and __dshNativeEvent.
    if (native) {
      const compactPreview = compactNativePreviewContent(content)
      return {
        seq,
        type,
        ...(role ? { role } : {}),
        ...(compactPreview !== undefined ? { content: compactPreview } : {}),
        payload: {
          __dshSeq: dshSeq,
          __dshNativeEvent: sanitizeLosslessJson(obj),
        },
        ...(createdAt ? { createdAt } : {}),
      }
    }

    const basePayload = obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.payload)
      ? (sanitizeLosslessJson(obj.payload) as Record<string, unknown>)
      : obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
        ? (sanitizeLosslessJson(obj.data) as Record<string, unknown>)
        : undefined

    return {
      seq,
      type,
      ...(role ? { role } : {}),
      ...(content !== undefined ? { content: sanitizeLosslessJson(content) } : {}),
      ...(basePayload ? { payload: basePayload } : {}),
      ...(createdAt ? { createdAt } : {}),
    }
  }
  return {
    seq: fallbackSeq,
    type: 'event',
    content: sanitizeLosslessJson(raw),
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

function extractLiveEventsSync(live: LiveSessionLike): unknown[] {
  try {
    if (typeof live.snapshotEvents === 'function') {
      const snapped = live.snapshotEvents(0)
      if (Array.isArray(snapped)) return [...snapped]
    }
    if (typeof live.ownEvents === 'function') {
      const own = live.ownEvents()
      if (Array.isArray(own)) return [...own]
    }
    if (typeof live.deriveMessages === 'function') {
      const derived = live.deriveMessages()
      if (Array.isArray(derived)) return [...derived]
    }
  } catch {
    // Keep snapshot resilient if a live session does not expose events.
  }
  return []
}

function applyLiveMetadata(
  live: LiveSessionLike,
  initialTitle: string,
  initialMetadata: Record<string, unknown>,
): { title: string; metadata: Record<string, unknown>; header?: Record<string, unknown> } {
  let title = initialTitle
  let metadata = { ...initialMetadata }
  const header = sanitizeDshHeader(live.header)
  if (!title) {
    title = (typeof live.title === 'string' && live.title.trim())
      ? live.title.trim()
      : (typeof live.name === 'string' && live.name.trim())
        ? live.name.trim()
        : ''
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
  return { title, metadata, ...(header ? { header } : {}) }
}

function resolveWorkspacePath(ctx: Context, sessionId: string, header?: Record<string, unknown>): string | undefined {
  const wsRegistry = getOptionalHostService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  try {
    const resolved = wsRegistry?.resolveBySession?.(sessionId)
    const direct = extractWorkspacePath(resolved)
    if (direct) return direct
    // DSH 0.4.0-rc.1 Workspace resolves its working directory via defaultEnvironmentId.
    if (resolved && typeof resolved === 'object' && !Array.isArray(resolved)) {
      const envId = (resolved as Record<string, unknown>).defaultEnvironmentId
      if (typeof envId === 'string' && envId.trim()) {
        const fromMainDir = wsRegistry?.environments?.mainDirectory?.(envId.trim())
        if (typeof fromMainDir === 'string' && fromMainDir.trim()) {
          return fromMainDir.trim()
        }
        const fromEnv = extractWorkspacePath(wsRegistry?.environments?.get?.(envId.trim()))
        if (fromEnv) return fromEnv
      }
    }
  } catch {
    // Ignore optional workspaceRegistry lookup failures.
  }
  if (header && typeof header.cwd === 'string' && header.cwd.trim()) {
    return header.cwd.trim()
  }
  return undefined
}

/**
 * Synchronous best-effort snapshot collector for a live DSH session.
 * Preserved for backwards compatibility; prefer `collectLocalSessionSnapshotAsync`
 * so cold/persisted sessions and DSH 0.4.0 `readEvents(0)` are also supported.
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
  const sessionsSvc = getOptionalHostService<SessionsServiceLike>(ctx, 'sessions')
  const live = sessionsSvc?.get?.(sessionId)

  let title = overrides.title?.trim() ?? ''
  let rawEvents: unknown[] = []
  let metadata: Record<string, unknown> = { ...(overrides.metadata ?? {}) }
  let dshHeader: Record<string, unknown> | undefined

  if (live) {
    const applied = applyLiveMetadata(live, title, metadata)
    title = applied.title
    metadata = applied.metadata
    dshHeader = applied.header
    if (!overrides.events) {
      rawEvents = extractLiveEventsSync(live)
    }
  }

  if (dshHeader && metadata.dshHeader === undefined) {
    metadata.dshHeader = dshHeader
  }

  const events = overrides.events
    ? overrides.events.map((ev, idx) => normalizeRawEvent(ev, idx + 1))
    : rawEvents.map((ev, idx) => normalizeRawEvent(ev, idx + 1))

  const workspacePath = resolveWorkspacePath(ctx, sessionId, dshHeader)

  return {
    sessionId,
    title: title || sessionId,
    events,
    metadata,
    ...(workspacePath ? { workspacePath } : {}),
  }
}

/**
 * Async lossless snapshot collector for DSH 0.4.0-rc.1 live and persisted sessions.
 * Reads full history (`readEvents(0)` or `sessionPersistence.open(id, 'read')`),
 * preserves native DSH events under `payload.__dshNativeEvent`, and shifts 0-based
 * DSH sequence numbers to 1-based `xworkmate-bridge` sequence numbers.
 */
export async function collectLocalSessionSnapshotAsync(
  ctx: Context,
  rawSessionId: string,
  overrides: {
    readonly title?: string
    readonly metadata?: Record<string, unknown>
    readonly events?: readonly SyncEventRecord[]
  } = {},
): Promise<CollectedLocalSession> {
  const sessionId = validateSessionId(rawSessionId)
  const sessionsSvc = getOptionalHostService<SessionsServiceLike>(ctx, 'sessions')
  const live = sessionsSvc?.get?.(sessionId)

  let title = overrides.title?.trim() ?? ''
  let rawEvents: unknown[] = []
  let metadata: Record<string, unknown> = { ...(overrides.metadata ?? {}) }
  let dshHeader: Record<string, unknown> | undefined

  if (live) {
    const applied = applyLiveMetadata(live, title, metadata)
    title = applied.title
    metadata = applied.metadata
    dshHeader = applied.header
    if (!overrides.events) {
      if (typeof live.readEvents === 'function') {
        try {
          const read = await live.readEvents(0)
          if (Array.isArray(read)) rawEvents = [...read]
        } catch {
          rawEvents = extractLiveEventsSync(live)
        }
      } else {
        rawEvents = extractLiveEventsSync(live)
      }
    }
  }

  // Fall back to durable persistence when the session is cold (not live) or returned 0 events.
  if (!overrides.events && rawEvents.length === 0) {
    const sp = getOptionalHostService<SessionPersistenceLike>(ctx, 'sessionPersistence')
    if (sp) {
      if (typeof sp.open === 'function') {
        let handle: PersistenceHandleLike | undefined
        try {
          handle = await sp.open(sessionId, 'read')
          if (!dshHeader && handle?.header) {
            dshHeader = sanitizeDshHeader(handle.header)
          }
          if (typeof handle?.read === 'function') {
            const read = await handle.read(0, Number.MAX_SAFE_INTEGER)
            if (Array.isArray(read?.events)) {
              rawEvents = [...read.events]
            }
          }
        } catch {
          // Session may not be materialized on disk yet; keep empty snapshot.
        } finally {
          if (handle && typeof handle.close === 'function') {
            try {
              await handle.close()
            } catch {
              // Closing a read handle is best-effort.
            }
          }
        }
      } else if (typeof sp.readFrom === 'function') {
        try {
          const read = await sp.readFrom(sessionId, 0)
          if (read) {
            if (!dshHeader && read.meta) {
              dshHeader = sanitizeDshHeader(read.meta)
            }
            if (Array.isArray(read.events)) {
              rawEvents = [...read.events]
            }
          }
        } catch {
          // Ignore cold read failure if session does not exist on disk.
        }
      }
    }
  }

  if (dshHeader && metadata.dshHeader === undefined) {
    metadata.dshHeader = dshHeader
  }

  const events = overrides.events
    ? overrides.events.map((ev, idx) => normalizeRawEvent(ev, idx + 1))
    : rawEvents.map((ev, idx) => normalizeRawEvent(ev, idx + 1))

  const workspacePath = resolveWorkspacePath(ctx, sessionId, dshHeader)

  return {
    sessionId,
    title: title || sessionId,
    events,
    metadata,
    ...(workspacePath ? { workspacePath } : {}),
  }
}
