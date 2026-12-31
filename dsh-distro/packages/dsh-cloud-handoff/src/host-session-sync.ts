import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  getOptionalHostService,
  sanitizeDshHeader,
  sanitizeLosslessJson,
} from './session-collector.js'
import type {
  HandoffMaterializationSummary,
  SyncEventRecord,
} from './types.js'

const DEFAULT_SESSION_FORMAT_VERSION = 4
const SURFACE_EVENT_TYPES = new Set([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
])

const ALLOWED_DSH_EVENT_KEYS = new Set([
  'type',
  'seq',
  'time',
  'data',
  'surfaceOp',
  'sourceEventSeqs',
  'ignorable',
])

export interface LocalSessionInspection {
  readonly exists: boolean
  readonly storeAvailable: boolean
  readonly target: 'live-session' | 'persisted-session' | 'none'
  readonly eventCount: number
}

export interface DshEventEnvelope {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: Record<string, unknown>
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: readonly number[]
  readonly ignorable?: true
}

export type DshEventInputTuple =
  | readonly [type: string, data: Record<string, unknown>]
  | readonly [type: string, data: Record<string, unknown>, opts: { readonly surfaceOp: unknown; readonly sourceEventSeqs?: readonly number[] }]

interface LiveSessionLike {
  readonly id?: string
  readonly seq?: number
  readonly header?: Record<string, unknown>
  readEvents?(fromSeq?: number, toSeqExclusive?: number): Promise<readonly unknown[]>
  snapshotEvents?(fromSeq?: number, toSeqExclusive?: number): readonly unknown[]
  ownEvents?(): unknown[]
  append?(...args: unknown[]): unknown
}

interface SessionsServiceLike {
  get?(id: string): LiveSessionLike | undefined
  flush?(session: LiveSessionLike): Promise<boolean> | boolean
}

interface PersistenceHandleLike {
  readonly header?: Record<string, unknown>
  read?(offset?: number, length?: number): Promise<{ readonly events?: readonly unknown[] }>
  append?(events: readonly unknown[]): Promise<void> | void
  flush?(): Promise<void> | void
  close?(): Promise<void> | void
}

interface SessionPersistenceLike {
  readonly formatVersion?: number
  readonly currentVersion?: number
  list?(): Promise<readonly unknown[]> | readonly unknown[]
  open?(id: string, access: 'read' | 'write'): Promise<PersistenceHandleLike>
  readFrom?(id: string, fromSeq?: number): Promise<{ readonly meta?: Record<string, unknown>; readonly events?: readonly unknown[] } | null>
  create?(header: Record<string, unknown>): Promise<PersistenceHandleLike | void> | PersistenceHandleLike | void
  append?(id: string, events: readonly unknown[]): Promise<void> | void
}

export interface MaterializePulledSessionParams {
  readonly sessionId: string
  readonly title?: string
  readonly metadata?: Record<string, unknown>
  readonly events: readonly SyncEventRecord[]
  readonly workspaceDir?: string
}

function isAlreadyOwnedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = String((error as { name?: unknown }).name ?? '')
  if (name === 'SessionAlreadyOwnedError' || name === 'SessionAlreadyExistsError') {
    return true
  }
  const msg = String((error as { message?: unknown }).message ?? error)
  return /already owned by an active write handle|already exists/i.test(msg)
}

function parseEventTimeMs(ev: SyncEventRecord, fallbackMs: number): number {
  const native = ev.payload?.__dshNativeEvent
  if (native && typeof native === 'object' && !Array.isArray(native)) {
    const rawTime = (native as Record<string, unknown>).time
    if (typeof rawTime === 'number' && Number.isSafeInteger(rawTime) && rawTime >= 0) {
      return rawTime
    }
  }
  if (typeof ev.createdAt === 'string' && ev.createdAt.trim()) {
    const parsed = Date.parse(ev.createdAt)
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.trunc(parsed)
    }
  }
  return Math.trunc(fallbackMs)
}

function toTextContentArray(content: unknown): Array<{ type: 'text'; text: string }> {
  if (typeof content === 'string') {
    return [{ type: 'text', text: content }]
  }
  if (Array.isArray(content)) {
    const blocks = content
      .map((item) => {
        if (typeof item === 'string') return { type: 'text' as const, text: item }
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>
          if (typeof rec.text === 'string') return { type: 'text' as const, text: rec.text }
        }
        return { type: 'text' as const, text: JSON.stringify(item) }
      })
      .filter((b) => b.text.length > 0)
    return blocks.length > 0 ? blocks : [{ type: 'text', text: '' }]
  }
  if (content === undefined || content === null) {
    return [{ type: 'text', text: '' }]
  }
  return [{ type: 'text', text: JSON.stringify(content) }]
}

function extractCleanNativeEvent(ev: SyncEventRecord): Omit<DshEventEnvelope, 'seq'> | null {
  const raw = ev.payload?.__dshNativeEvent
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const sanitized = sanitizeLosslessJson(raw) as Record<string, unknown>
  if (typeof sanitized.type !== 'string' || !sanitized.type.trim()) return null
  if (!('data' in sanitized) || sanitized.data === undefined) return null

  const clean: Record<string, unknown> = {}
  for (const key of Object.keys(sanitized)) {
    if (ALLOWED_DSH_EVENT_KEYS.has(key) && key !== 'seq') {
      clean[key] = sanitized[key]
    }
  }

  const type = String(clean.type).trim()
  const rawTime = clean.time
  const time = typeof rawTime === 'number' && Number.isSafeInteger(rawTime) && rawTime >= 0
    ? rawTime
    : parseEventTimeMs(ev, Date.now())

  const data = (clean.data && typeof clean.data === 'object' && !Array.isArray(clean.data))
    ? (clean.data as Record<string, unknown>)
    : { value: clean.data }

  const out: Record<string, unknown> = {
    type,
    time,
    data,
  }

  if (SURFACE_EVENT_TYPES.has(type)) {
    out.surfaceOp = clean.surfaceOp !== undefined ? clean.surfaceOp : 'append'
    if (Array.isArray(clean.sourceEventSeqs)) {
      out.sourceEventSeqs = clean.sourceEventSeqs
    }
  }
  if (clean.ignorable === true) {
    out.ignorable = true
  }
  return out as Omit<DshEventEnvelope, 'seq'>
}

function synthesizeRelayDshEvents(ev: SyncEventRecord, nowMs: number): Array<Omit<DshEventEnvelope, 'seq'>> {
  const time = parseEventTimeMs(ev, nowMs)
  const role = (ev.role ?? '').trim().toLowerCase()
  const contentBlocks = toTextContentArray(ev.content)
  const msgId = `cloud-handoff-${ev.seq}-${randomUUID().slice(0, 8)}`

  if (role === 'assistant') {
    const turn = Math.max(1, Math.trunc(ev.seq))
    return [
      {
        type: 'assistant/message',
        time,
        surfaceOp: 'append',
        data: {
          turn,
          step: 1,
          stream: [],
          message: {
            id: msgId,
            role: 'assistant',
            source: {
              kind: 'model',
              provider: 'cloud-handoff',
              model: 'cloud-relay',
            },
            content: contentBlocks,
          },
        },
      },
    ]
  }

  if (role === 'system') {
    const turn = Math.max(1, Math.trunc(ev.seq))
    return [
      {
        type: 'system/message',
        time,
        surfaceOp: 'append',
        data: {
          turn,
          step: 1,
          message: {
            id: msgId,
            role: 'system',
            source: {
              kind: 'system-prompt',
            },
            content: contentBlocks,
          },
        },
      },
    ]
  }

  // Keep relay turns strictly 1-to-1 with bridge sequence numbers so incremental
  // `afterSeq` cursors stay isomorphic with local DSH log lengths.
  return [
    {
      type: 'user/message',
      time,
      surfaceOp: 'append',
      data: {
        id: msgId,
        role: 'user',
        source: { kind: 'user' },
        content: contentBlocks,
      },
    },
  ]
}

/**
 * Convert 1-based `SyncEventRecord[]` (from `xworkmate-bridge`) into contiguous
 * 0-based DSH 0.4.0 event envelopes starting at `startDshSeq`.
 * Only events with `ev.seq > startDshSeq` are converted, sorted ascending and
 * deduplicated by `ev.seq`.
 */
export function convertSyncEventsToDshEvents(
  events: readonly SyncEventRecord[],
  startDshSeq: number,
  nowMs: number = Date.now(),
): {
  readonly envelopes: DshEventEnvelope[]
  readonly inputs: DshEventInputTuple[]
  readonly appliedSourceCount: number
} {
  const bySeq = new Map<number, SyncEventRecord>()
  for (const ev of events) {
    if (!ev || typeof ev.seq !== 'number' || !Number.isFinite(ev.seq) || ev.seq <= startDshSeq) {
      continue
    }
    bySeq.set(Math.trunc(ev.seq), ev)
  }

  const ordered = [...bySeq.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, ev]) => ev)

  const envelopes: DshEventEnvelope[] = []
  const inputs: DshEventInputTuple[] = []
  let nextSeq = Math.max(0, Math.trunc(startDshSeq))

  for (const ev of ordered) {
    const native = extractCleanNativeEvent(ev)
    const parts = native ? [native] : synthesizeRelayDshEvents(ev, nowMs)
    for (const part of parts) {
      const sanitizedData = sanitizeLosslessJson(part.data) as Record<string, unknown>
      const envelope: DshEventEnvelope = {
        type: part.type,
        seq: nextSeq,
        time: part.time,
        data: sanitizedData,
        ...(part.surfaceOp !== undefined ? { surfaceOp: sanitizeLosslessJson(part.surfaceOp) } : {}),
        ...(part.sourceEventSeqs !== undefined ? { sourceEventSeqs: part.sourceEventSeqs } : {}),
        ...(part.ignorable === true ? { ignorable: true } : {}),
      }
      envelopes.push(envelope)

      if (part.surfaceOp !== undefined) {
        inputs.push([
          part.type,
          sanitizedData,
          {
            surfaceOp: sanitizeLosslessJson(part.surfaceOp),
            ...(part.sourceEventSeqs !== undefined ? { sourceEventSeqs: part.sourceEventSeqs } : {}),
          },
        ])
      } else {
        inputs.push([part.type, sanitizedData])
      }
      nextSeq += 1
    }
  }

  return {
    envelopes,
    inputs,
    appliedSourceCount: ordered.length,
  }
}

async function resolveLiveSessionLength(live: LiveSessionLike): Promise<number> {
  if (typeof live.seq === 'number' && Number.isSafeInteger(live.seq) && live.seq >= 0) {
    return live.seq
  }
  if (typeof live.readEvents === 'function') {
    try {
      const read = await live.readEvents(0)
      if (Array.isArray(read)) return read.length
    } catch {
      // Fallback to sync readers below.
    }
  }
  try {
    if (typeof live.snapshotEvents === 'function') {
      const snapped = live.snapshotEvents(0)
      if (Array.isArray(snapped)) return snapped.length
    }
    if (typeof live.ownEvents === 'function') {
      const own = live.ownEvents()
      if (Array.isArray(own)) return own.length
    }
  } catch {
    // Ignore optional reader errors.
  }
  return 0
}

/**
 * Inspect whether `sessionId` currently exists on this host (live or persisted)
 * and return its authoritative 0-based event count (which equals the next
 * 0-based `seq` and matches the count of 1-based bridge events).
 */
export async function inspectLocalSessionLength(
  ctx: Context,
  sessionId: string,
): Promise<LocalSessionInspection> {
  const sessionsSvc = getOptionalHostService<SessionsServiceLike>(ctx, 'sessions')
  const live = sessionsSvc?.get?.(sessionId)
  if (live) {
    const eventCount = await resolveLiveSessionLength(live)
    return { exists: true, storeAvailable: true, target: 'live-session', eventCount }
  }

  const sp = getOptionalHostService<SessionPersistenceLike>(ctx, 'sessionPersistence')
  if (!sp) {
    return { exists: false, storeAvailable: Boolean(sessionsSvc), target: 'none', eventCount: 0 }
  }

  if (typeof sp.open === 'function') {
    let handle: PersistenceHandleLike | undefined
    try {
      handle = await sp.open(sessionId, 'read')
      const res = typeof handle.read === 'function'
        ? await handle.read(0, Number.MAX_SAFE_INTEGER)
        : undefined
      const eventCount = Array.isArray(res?.events) ? res.events.length : 0
      return { exists: true, storeAvailable: true, target: 'persisted-session', eventCount }
    } catch {
      return { exists: false, storeAvailable: true, target: 'none', eventCount: 0 }
    } finally {
      if (handle && typeof handle.close === 'function') {
        try {
          await handle.close()
        } catch {
          // Best-effort close for read handle.
        }
      }
    }
  }

  if (typeof sp.readFrom === 'function') {
    try {
      const res = await sp.readFrom(sessionId, 0)
      if (res) {
        return {
          exists: true,
          storeAvailable: true,
          target: 'persisted-session',
          eventCount: Array.isArray(res.events) ? res.events.length : 0,
        }
      }
    } catch {
      return { exists: false, storeAvailable: true, target: 'none', eventCount: 0 }
    }
  }

  return { exists: false, storeAvailable: true, target: 'none', eventCount: 0 }
}

async function resolveHostFormatVersion(sp: SessionPersistenceLike): Promise<number> {
  for (const candidate of [sp.formatVersion, sp.currentVersion]) {
    if (typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0) {
      return candidate
    }
  }
  if (typeof sp.list === 'function') {
    try {
      const entries = await sp.list()
      if (Array.isArray(entries)) {
        let best: number | undefined
        for (const entry of entries) {
          const header = entry && typeof entry === 'object' && 'header' in entry
            ? (entry as { header?: Record<string, unknown> }).header
            : (entry as Record<string, unknown> | undefined)
          const v = header?.version
          if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && (best === undefined || v > best)) {
            best = v
          }
        }
        if (best !== undefined) return best
      }
    } catch {
      // Ignore list failure and fall back to default format version.
    }
  }
  return DEFAULT_SESSION_FORMAT_VERSION
}

function buildCreationHeader(
  sessionId: string,
  version: number,
  metadata: Record<string, unknown> | undefined,
  workspaceDir: string | undefined,
): Record<string, unknown> {
  const remoteHeader = sanitizeDshHeader(metadata?.dshHeader) ?? {}
  const rawCreatedAt = remoteHeader.createdAt
  const createdAt = typeof rawCreatedAt === 'number' && Number.isSafeInteger(rawCreatedAt) && rawCreatedAt >= 0
    ? rawCreatedAt
    : Date.now()

  const header: Record<string, unknown> = {
    version,
    id: sessionId,
    createdAt,
    isSeeded: false,
    delegationDepth: 0,
  }

  if (typeof remoteHeader.agentPreset === 'string' && remoteHeader.agentPreset.trim()) {
    header.agentPreset = remoteHeader.agentPreset.trim()
  }

  // Cross-OS cwd safety: only record cwd when the path is absolute AND exists
  // on this machine so macOS Desktop paths never break Linux Cloud-Web DSH.
  const candidateCwd = (workspaceDir ?? '').trim()
    || (typeof remoteHeader.cwd === 'string' ? remoteHeader.cwd.trim() : '')
  if (candidateCwd && isAbsolute(candidateCwd) && existsSync(candidateCwd)) {
    header.cwd = candidateCwd
  }

  return sanitizeLosslessJson(header)
}

async function appendToLiveSession(
  sessionsSvc: SessionsServiceLike,
  live: LiveSessionLike,
  sessionId: string,
  events: readonly SyncEventRecord[],
): Promise<HandoffMaterializationSummary> {
  const currentLen = await resolveLiveSessionLength(live)
  const { envelopes, inputs, appliedSourceCount } = convertSyncEventsToDshEvents(events, currentLen)
  if (appliedSourceCount === 0 || envelopes.length === 0) {
    return {
      action: 'noop',
      target: 'live-session',
      sessionId,
      appendedCount: 0,
      totalSeq: currentLen,
    }
  }

  if (typeof live.append !== 'function') {
    return {
      action: 'skipped',
      target: 'live-session',
      sessionId,
      appendedCount: 0,
      totalSeq: currentLen,
      reason: 'live_session_not_appendable',
    }
  }

  try {
    // Prefer DSH 0.4.0 atomic array append.
    live.append(inputs)
  } catch {
    // Fallback for mocks or older single-event signatures.
    for (const input of inputs) {
      live.append(...input)
    }
  }

  if (typeof sessionsSvc.flush === 'function') {
    await sessionsSvc.flush(live)
  }

  return {
    action: 'appended',
    target: 'live-session',
    sessionId,
    appendedCount: envelopes.length,
    totalSeq: currentLen + envelopes.length,
  }
}

/**
 * Materialize or incrementally append pulled cloud events into the local/cloud
 * DSH runtime under the **exact same `sessionId`** — never creating duplicates.
 */
export async function materializePulledSession(
  ctx: Context,
  params: MaterializePulledSessionParams,
): Promise<HandoffMaterializationSummary> {
  const { sessionId, metadata, events, workspaceDir } = params
  const sessionsSvc = getOptionalHostService<SessionsServiceLike>(ctx, 'sessions')
  const sp = getOptionalHostService<SessionPersistenceLike>(ctx, 'sessionPersistence')

  if (!sessionsSvc && !sp) {
    return {
      action: 'skipped',
      target: 'none',
      sessionId,
      appendedCount: 0,
      totalSeq: 0,
      reason: 'host_session_store_unavailable',
    }
  }

  // Path A: Live session is currently attached in memory.
  const live = sessionsSvc?.get?.(sessionId)
  if (live && sessionsSvc) {
    return appendToLiveSession(sessionsSvc, live, sessionId, events)
  }

  if (!sp) {
    return {
      action: 'skipped',
      target: 'none',
      sessionId,
      appendedCount: 0,
      totalSeq: 0,
      reason: 'session_persistence_unavailable',
    }
  }

  // Path B: Session exists on disk (cold), open write handle and append in place.
  const existing = await inspectLocalSessionLength(ctx, sessionId)
  if (existing.exists && existing.target === 'persisted-session') {
    if (typeof sp.open === 'function') {
      let handle: PersistenceHandleLike | undefined
      try {
        handle = await sp.open(sessionId, 'write')
      } catch (error) {
        // Race: session became live/owned between inspect and open. Fall back to Path A.
        if (isAlreadyOwnedError(error)) {
          const racedLive = sessionsSvc?.get?.(sessionId)
          if (racedLive && sessionsSvc) {
            return appendToLiveSession(sessionsSvc, racedLive, sessionId, events)
          }
        }
        throw error
      }
      try {
        const read = typeof handle.read === 'function'
          ? await handle.read(0, Number.MAX_SAFE_INTEGER)
          : undefined
        const currentLen = Array.isArray(read?.events) ? read.events.length : existing.eventCount
        const { envelopes, appliedSourceCount } = convertSyncEventsToDshEvents(events, currentLen)
        if (appliedSourceCount === 0 || envelopes.length === 0) {
          return {
            action: 'noop',
            target: 'persisted-session',
            sessionId,
            appendedCount: 0,
            totalSeq: currentLen,
          }
        }
        if (typeof handle.append === 'function') {
          await handle.append(envelopes)
        }
        if (typeof handle.flush === 'function') {
          await handle.flush()
        }
        return {
          action: 'appended',
          target: 'persisted-session',
          sessionId,
          appendedCount: envelopes.length,
          totalSeq: currentLen + envelopes.length,
        }
      } finally {
        if (typeof handle.close === 'function') {
          await handle.close()
        }
      }
    }

    // Legacy direct append fallback.
    if (typeof sp.append === 'function') {
      const currentLen = existing.eventCount
      const { envelopes, appliedSourceCount } = convertSyncEventsToDshEvents(events, currentLen)
      if (appliedSourceCount === 0 || envelopes.length === 0) {
        return {
          action: 'noop',
          target: 'persisted-session',
          sessionId,
          appendedCount: 0,
          totalSeq: currentLen,
        }
      }
      await sp.append(sessionId, envelopes)
      return {
        action: 'appended',
        target: 'persisted-session',
        sessionId,
        appendedCount: envelopes.length,
        totalSeq: currentLen + envelopes.length,
      }
    }
  }

  // Path C: Session does not exist on this host yet — create it under the exact same sessionId.
  if (typeof sp.create !== 'function') {
    return {
      action: 'skipped',
      target: 'none',
      sessionId,
      appendedCount: 0,
      totalSeq: 0,
      reason: 'session_persistence_create_unavailable',
    }
  }

  const version = await resolveHostFormatVersion(sp)
  const header = buildCreationHeader(sessionId, version, metadata, workspaceDir)
  const { envelopes } = convertSyncEventsToDshEvents(events, 0)

  const handle = await sp.create(header)
  if (handle && typeof handle.append === 'function') {
    try {
      if (envelopes.length > 0) {
        await handle.append(envelopes)
      }
      if (typeof handle.flush === 'function') {
        await handle.flush()
      }
    } finally {
      if (typeof handle.close === 'function') {
        await handle.close()
      }
    }
  } else if (typeof sp.append === 'function' && envelopes.length > 0) {
    await sp.append(sessionId, envelopes)
  }

  return {
    action: 'created',
    target: 'persisted-session',
    sessionId,
    appendedCount: envelopes.length,
    totalSeq: envelopes.length,
  }
}
