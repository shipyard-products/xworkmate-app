import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  DEFAULT_CLOUD_URL,
  type HandoffCloudSessionSummary,
  type HandoffMaterializationSummary,
  type HandoffMergeStrategy,
  type HandoffPullResult,
  type HandoffPushResult,
  type HandoffRelayTurnResult,
  type HandoffSessionRecord,
  type HandoffStatusPayload,
} from './types.js'

export const HANDOFF_TAB_ID = '@ai-workspace-lab/dsh-cloud-handoff'
export const HANDOFF_TAB_KEY = 'cloud-handoff'

const FOCUS_REFRESH_THROTTLE_MS = 3_000
const handledUrlHandoffSessions = new Set<string>()

export interface CloudHandoffClientTransport {
  getStatus(): Promise<HandoffStatusPayload>
  listSessions(): Promise<{ tenantId: string | null; sessions: HandoffCloudSessionSummary[] }>
  handoff(input: { sessionId: string; force?: boolean; mergeStrategy?: HandoffMergeStrategy; workspaceDir?: string }): Promise<HandoffPushResult>
  resumeLocal(input: { sessionId: string; afterSeq?: number; full?: boolean; hydrateLocal?: boolean; workspaceDir?: string }): Promise<HandoffPullResult>
  pull(input: { sessionId: string; afterSeq?: number; full?: boolean; hydrateLocal?: boolean }): Promise<HandoffPullResult>
  relay(input: { sessionId: string; content: string }): Promise<HandoffRelayTurnResult>
}

interface LooseSlots {
  inject(name: string, mount: () => () => void): unknown
  register(options: Record<string, unknown>, Component: unknown): () => void
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  })
  const text = await response.text()
  let parsed: (T & { error?: string; errorCode?: string; details?: Record<string, unknown> }) | undefined
  if (text.trim()) {
    try {
      parsed = JSON.parse(text) as T & { error?: string; errorCode?: string; details?: Record<string, unknown> }
    } catch {
      throw new Error(`Invalid JSON from host (HTTP ${response.status})`)
    }
  }
  if (!response.ok) {
    const err = new Error(parsed?.error || `Request failed (HTTP ${response.status})`) as Error & {
      statusCode?: number
      errorCode?: string
      details?: Record<string, unknown>
    }
    err.statusCode = response.status
    err.errorCode = parsed?.errorCode
    err.details = parsed?.details
    throw err
  }
  return (parsed ?? {}) as T
}

export function createHttpCloudHandoffTransport(): CloudHandoffClientTransport {
  return {
    async getStatus() {
      const data = await requestJson<{ status: HandoffStatusPayload }>('/api/cloud-handoff/status', {
        method: 'GET',
      })
      return data.status
    },
    async listSessions() {
      return requestJson<{ tenantId: string | null; sessions: HandoffCloudSessionSummary[] }>(
        '/api/cloud-handoff/sessions',
        { method: 'GET' },
      )
    },
    async handoff(input) {
      return requestJson<HandoffPushResult>('/api/cloud-handoff/handoff', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
    async resumeLocal(input) {
      return requestJson<HandoffPullResult>('/api/cloud-handoff/resume-local', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
    async pull(input) {
      return requestJson<HandoffPullResult>('/api/cloud-handoff/pull', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
    async relay(input) {
      return requestJson<HandoffRelayTurnResult>('/api/cloud-handoff/relay', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
  }
}

export const INITIAL_HANDOFF_STATUS: HandoffStatusPayload = {
  edition: 'desktop',
  connected: false,
  bridgeEndpointHost: null,
  tenantId: null,
  cloudBaseUrl: DEFAULT_CLOUD_URL,
  activeRelayCount: 0,
  sessions: [],
}

function applyRecordUpdate(prev: HandoffStatusPayload, record: HandoffSessionRecord): HandoffStatusPayload {
  const nextSessions = [
    record,
    ...prev.sessions.filter((s) => s.sessionId !== record.sessionId),
  ]
  return {
    ...prev,
    activeRelayCount: nextSessions.filter((s) => s.mode === 'cloud-relay').length,
    sessions: nextSessions,
  }
}

export interface HandoffStoreSnapshot {
  readonly status: HandoffStatusPayload
  readonly sessions: HandoffCloudSessionSummary[]
  readonly loaded: boolean
}

export interface HandoffStore {
  getSnapshot(): HandoffStoreSnapshot
  subscribe(listener: () => void): () => void
  setStatus(status: HandoffStatusPayload): void
  upsertRecord(record: HandoffSessionRecord): void
  setSessions(sessions: HandoffCloudSessionSummary[]): void
  ensureLoaded(transport: CloudHandoffClientTransport): Promise<void>
  refresh(transport: CloudHandoffClientTransport): Promise<HandoffStatusPayload | null>
  reset(): void
}

export function createHandoffStore(
  initialStatus: HandoffStatusPayload = INITIAL_HANDOFF_STATUS,
): HandoffStore {
  let snapshot: HandoffStoreSnapshot = {
    status: initialStatus,
    sessions: [],
    loaded: false,
  }
  let inflight: Promise<HandoffStatusPayload | null> | null = null
  const listeners = new Set<() => void>()

  const emit = () => {
    for (const listener of listeners) {
      listener()
    }
  }

  const refresh = async (transport: CloudHandoffClientTransport): Promise<HandoffStatusPayload | null> => {
    if (inflight) return inflight
    inflight = transport.getStatus()
      .then((next) => {
        snapshot = { ...snapshot, status: next, loaded: true }
        emit()
        return next
      })
      .catch(() => {
        // Keep UI quiet if host route is temporarily unavailable.
        return null
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setStatus(status) {
      snapshot = { ...snapshot, status, loaded: true }
      emit()
    },
    upsertRecord(record) {
      snapshot = {
        ...snapshot,
        status: applyRecordUpdate(snapshot.status, record),
        loaded: true,
      }
      emit()
    },
    setSessions(sessions) {
      snapshot = { ...snapshot, sessions: [...sessions] }
      emit()
    },
    async ensureLoaded(transport) {
      if (snapshot.loaded) return
      await refresh(transport)
    },
    refresh,
    reset() {
      snapshot = { status: INITIAL_HANDOFF_STATUS, sessions: [], loaded: false }
      inflight = null
      emit()
    },
  }
}

export const defaultHandoffStore: HandoffStore = createHandoffStore()

function useHandoffStatus(
  transport: CloudHandoffClientTransport,
  initialStatus?: HandoffStatusPayload,
  store: HandoffStore = defaultHandoffStore,
): {
  readonly status: HandoffStatusPayload
  readonly setStatus: (next: HandoffStatusPayload) => void
  readonly upsertRecord: (record: HandoffSessionRecord) => void
  readonly refresh: () => Promise<HandoffStatusPayload | null>
} {
  const [isolatedStatus, setIsolatedStatus] = useState<HandoffStatusPayload>(
    () => initialStatus ?? INITIAL_HANDOFF_STATUS,
  )
  const sharedSnapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )

  useEffect(() => {
    if (initialStatus) return
    void store.ensureLoaded(transport)
  }, [initialStatus, store, transport])

  // Re-check status when the window regains focus (e.g. after signing in via Account).
  useEffect(() => {
    if (initialStatus || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return
    }
    let lastRefreshAt = 0
    const onFocus = () => {
      const now = Date.now()
      if (now - lastRefreshAt < FOCUS_REFRESH_THROTTLE_MS) return
      lastRefreshAt = now
      void store.refresh(transport)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
    }
  }, [initialStatus, store, transport])

  const setStatus = useCallback((next: HandoffStatusPayload) => {
    if (initialStatus) {
      setIsolatedStatus(next)
      return
    }
    store.setStatus(next)
  }, [initialStatus, store])

  const upsertRecord = useCallback((record: HandoffSessionRecord) => {
    if (initialStatus) {
      setIsolatedStatus((prev) => applyRecordUpdate(prev, record))
      return
    }
    store.upsertRecord(record)
  }, [initialStatus, store])

  const refresh = useCallback(async () => {
    if (initialStatus) {
      try {
        const next = await transport.getStatus()
        setIsolatedStatus(next)
        return next
      } catch {
        return null
      }
    }
    return store.refresh(transport)
  }, [initialStatus, store, transport])

  return {
    status: initialStatus ? isolatedStatus : sharedSnapshot.status,
    setStatus,
    upsertRecord,
    refresh,
  }
}

export function formatMaterializationHint(
  materialized: HandoffMaterializationSummary | undefined,
  isZh: boolean,
): string {
  if (!materialized) return ''
  if (materialized.action === 'created') {
    return isZh
      ? `已按同 ID 创建本地会话（写入 ${materialized.appendedCount} 条事件，无重复会话）`
      : `Created session in place (${materialized.appendedCount} events, no duplicate)`
  }
  if (materialized.action === 'appended') {
    return isZh
      ? `已原地追加 ${materialized.appendedCount} 条事件到本地会话（无重复会话）`
      : `Appended ${materialized.appendedCount} events in place (no duplicate)`
  }
  if (materialized.action === 'noop') {
    return isZh ? '本地会话已是最新（无新增事件）' : 'Local session already up to date'
  }
  return isZh ? `未写入本地会话（${materialized.reason ?? 'skipped'}）` : `Local hydration skipped (${materialized.reason ?? 'skipped'})`
}

function findLocalRecord(status: HandoffStatusPayload, sessionId: string | undefined): HandoffSessionRecord | undefined {
  if (!sessionId) return undefined
  return status.sessions.find((s) => s.sessionId === sessionId)
}

function safeOpenExternal(url: string): void {
  try {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  } catch {
    // Ignore popup blockers gracefully.
  }
}

async function safeCopyText(value: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // Ignore clipboard permission errors.
  }
  return false
}

export interface CloudHandoffHeaderActionProps {
  readonly sessionId?: string
  readonly transport?: CloudHandoffClientTransport
  readonly initialStatus?: HandoffStatusPayload
  readonly store?: HandoffStore
  readonly onOpenDrawer?: (sessionId?: string) => void
  readonly onSessionsMutated?: () => void
  readonly locale?: LocaleServiceLike
}

export function CloudHandoffHeaderAction(props: CloudHandoffHeaderActionProps) {
  const isZh = useIsZh(props.locale)
  const [transport] = useState<CloudHandoffClientTransport>(
    () => props.transport ?? createHttpCloudHandoffTransport(),
  )
  const { status, upsertRecord, refresh } = useHandoffStatus(transport, props.initialStatus, props.store)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [noticeTitle, setNoticeTitle] = useState<string | null>(null)

  const record = findLocalRecord(status, props.sessionId)
  const isRelaying = record?.mode === 'cloud-relay'

  // Clear transient push notice whenever another surface toggles the session back to local.
  useEffect(() => {
    if (!isRelaying && notice && notice.startsWith('rev ')) {
      setNotice(null)
      setNoticeTitle(null)
    }
  }, [isRelaying, notice])

  const handleClick = useCallback(async () => {
    if (!status.connected) {
      setBusy(true)
      try {
        const refreshed = await refresh()
        if (!refreshed?.connected) {
          props.onOpenDrawer?.(props.sessionId)
          return
        }
      } finally {
        setBusy(false)
      }
    }
    if (!props.sessionId) {
      props.onOpenDrawer?.()
      return
    }
    if (isRelaying) {
      props.onOpenDrawer?.(props.sessionId)
      return
    }
    setBusy(true)
    setNotice(null)
    setNoticeTitle(null)
    try {
      const pushed = await transport.handoff({ sessionId: props.sessionId })
      upsertRecord(pushed.record)
      setNotice(`rev ${pushed.record.revision}`)
      props.onSessionsMutated?.()
      props.onOpenDrawer?.(props.sessionId)
    } catch (error) {
      const fullErr = error instanceof Error ? error.message : String(error)
      setNotice(isZh ? '同步失败' : 'Sync failed')
      setNoticeTitle(fullErr)
      props.onOpenDrawer?.(props.sessionId)
    } finally {
      setBusy(false)
    }
  }, [isRelaying, isZh, props, refresh, status.connected, transport, upsertRecord])

  const titleText = noticeTitle
    ? noticeTitle
    : !status.connected
      ? (isZh
        ? '尚未连接云端接力桥接：请先在 Account (accounts.svc.plus) 登录，点击打开接力面板'
        : 'Managed bridge disconnected: sign in via Account (accounts.svc.plus) first. Click to open handoff panel.')
      : isRelaying
        ? (isZh
          ? `已在云端接力中 (rev ${record?.revision ?? 0})，点击打开接力面板`
          : `Relaying in cloud (rev ${record?.revision ?? 0}). Click to open handoff panel.`)
        : (isZh
          ? '一键同步当前会话到 https://xworkmate-cloud.svc.plus 并切换为云端接力模式'
          : 'Sync this session to https://xworkmate-cloud.svc.plus and switch to cloud relay mode')

  return (
    <button
      type="button"
      data-testid="cloud-handoff-header-action"
      onClick={handleClick}
      disabled={busy}
      title={titleText}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '3px 10px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 500,
        cursor: busy ? 'wait' : 'pointer',
        border: isRelaying ? '1px solid rgba(22, 163, 74, 0.45)' : '1px solid rgba(128, 128, 128, 0.3)',
        backgroundColor: isRelaying ? 'rgba(22, 163, 74, 0.12)' : 'transparent',
        color: isRelaying ? '#15803d' : 'inherit',
        whiteSpace: 'nowrap',
        maxWidth: 220,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
    >
      <span aria-hidden="true">☁️</span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {busy
          ? (isZh ? '同步中...' : 'Syncing...')
          : !status.connected
            ? (isZh ? '未登录账号' : 'Sign in')
            : isRelaying
              ? (isZh ? `云端接力中 · rev ${record?.revision ?? 0}` : `Cloud Relay · rev ${record?.revision ?? 0}`)
              : notice
                ? (isZh ? `同步: ${notice}` : `Synced: ${notice}`)
                : (isZh ? '同步到云端' : 'Sync to Cloud')}
      </span>
    </button>
  )
}

export interface CloudHandoffEnvironmentRowProps {
  readonly sessionId?: string
  readonly transport?: CloudHandoffClientTransport
  readonly initialStatus?: HandoffStatusPayload
  readonly store?: HandoffStore
  readonly onSessionsMutated?: () => void
  readonly locale?: LocaleServiceLike
}

export function CloudHandoffEnvironmentRow(props: CloudHandoffEnvironmentRowProps) {
  const isZh = useIsZh(props.locale)
  const [transport] = useState<CloudHandoffClientTransport>(
    () => props.transport ?? createHttpCloudHandoffTransport(),
  )
  const { status, upsertRecord } = useHandoffStatus(transport, props.initialStatus, props.store)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const record = findLocalRecord(status, props.sessionId)
  const isRelaying = record?.mode === 'cloud-relay'
  const cloudHost = status.bridgeEndpointHost || 'xworkmate-cloud.svc.plus'

  const handleToggle = useCallback(async () => {
    if (!props.sessionId) return
    setBusy(true)
    setErrorMsg(null)
    try {
      if (isRelaying) {
        const pulled = await transport.resumeLocal({ sessionId: props.sessionId, hydrateLocal: true })
        upsertRecord(pulled.record)
        props.onSessionsMutated?.()
      } else {
        const pushed = await transport.handoff({ sessionId: props.sessionId })
        upsertRecord(pushed.record)
        props.onSessionsMutated?.()
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [isRelaying, props, transport, upsertRecord])

  return (
    <div
      data-testid="cloud-handoff-env-row"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        fontSize: 12,
        padding: '4px 0',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{ fontWeight: 500 }}>
          {isRelaying
            ? (isZh ? `云端接力 (${cloudHost})` : `Cloud Relay (${cloudHost})`)
            : (isZh ? '本地执行' : 'Local')}
        </span>
        <span style={{ opacity: 0.7 }}>
          {record ? `rev ${record.revision} · seq ${record.lastSeq}` : (isZh ? '未同步' : 'Not synced')}
          {errorMsg ? ` · ${errorMsg}` : ''}
        </span>
      </div>
      <button
        type="button"
        disabled={busy || !props.sessionId}
        onClick={handleToggle}
        style={{
          padding: '2px 8px',
          borderRadius: 6,
          fontSize: 11,
          cursor: busy ? 'wait' : 'pointer',
          border: '1px solid rgba(128, 128, 128, 0.35)',
          background: 'transparent',
          whiteSpace: 'nowrap',
        }}
      >
        {busy
          ? (isZh ? '切换中...' : 'Switching...')
          : isRelaying
            ? (isZh ? '切回本地' : 'Back to Local')
            : (isZh ? '切云端接力' : 'Cloud Relay')}
      </button>
    </div>
  )
}

export interface CloudHandoffPanelProps {
  readonly sessionId?: string
  readonly transport?: CloudHandoffClientTransport
  readonly initialStatus?: HandoffStatusPayload
  readonly initialSessions?: readonly HandoffCloudSessionSummary[]
  readonly initialHandoffParam?: string | null
  readonly initialConflictRevision?: number | null
  readonly initialError?: string | null
  readonly store?: HandoffStore
  readonly onSessionsMutated?: () => void
  readonly locale?: LocaleServiceLike
}

function readUrlHandoffSession(): string | null {
  try {
    if (typeof window === 'undefined' || !window.location?.search) return null
    const params = new URLSearchParams(window.location.search)
    const val = params.get('handoffSession')?.trim()
    return val || null
  } catch {
    return null
  }
}

function clearUrlHandoffSession(): void {
  try {
    if (typeof window === 'undefined' || !window.location?.href || typeof window.history?.replaceState !== 'function') {
      return
    }
    const url = new URL(window.location.href)
    if (!url.searchParams.has('handoffSession')) return
    url.searchParams.delete('handoffSession')
    window.history.replaceState(window.history.state, '', url.toString())
  } catch {
    // Ignore history API restrictions.
  }
}

export async function maybeAutoHydrateFromUrl(options: {
  readonly transport: CloudHandoffClientTransport
  readonly store: HandoffStore
  readonly onOpenDrawer?: (sessionId?: string) => void
  readonly onSessionsMutated?: () => void
  readonly handoffParam?: string | null
  readonly handledSet?: Set<string>
}): Promise<HandoffPullResult | null> {
  const sessionId = (options.handoffParam ?? readUrlHandoffSession() ?? '').trim()
  if (!sessionId) return null
  const seen = options.handledSet ?? handledUrlHandoffSessions
  if (seen.has(sessionId)) return null
  seen.add(sessionId)

  try {
    const res = await options.transport.pull({ sessionId, full: true, hydrateLocal: true })
    options.store.upsertRecord(res.record)
    options.onSessionsMutated?.()
    options.onOpenDrawer?.(sessionId)
    clearUrlHandoffSession()
    return res
  } catch {
    // Allow retry if the user opens the drawer or reloads after signing in.
    seen.delete(sessionId)
    options.onOpenDrawer?.(sessionId)
    return null
  }
}

export function CloudHandoffPanel(props: CloudHandoffPanelProps) {
  const isZh = useIsZh(props.locale)
  const [transport] = useState<CloudHandoffClientTransport>(
    () => props.transport ?? createHttpCloudHandoffTransport(),
  )
  const store = props.store ?? defaultHandoffStore
  const { status, setStatus, upsertRecord } = useHandoffStatus(transport, props.initialStatus, store)
  const sharedSnapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
  const [isolatedSessions, setIsolatedSessions] = useState<HandoffCloudSessionSummary[]>(
    () => [...(props.initialSessions ?? [])],
  )
  const sessions = props.initialStatus ? isolatedSessions : sharedSnapshot.sessions
  const updateSessions = useCallback((next: HandoffCloudSessionSummary[]) => {
    if (props.initialStatus) {
      setIsolatedSessions(next)
      return
    }
    store.setSessions(next)
  }, [props.initialStatus, store])
  const [handoffParam] = useState<string | null>(
    () => props.initialHandoffParam ?? readUrlHandoffSession(),
  )
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(() => props.initialError ?? null)
  const [conflictRevision, setConflictRevision] = useState<number | null>(() => props.initialConflictRevision ?? null)
  const [notice, setNotice] = useState<string | null>(null)
  const [relayInput, setRelayInput] = useState('')
  const [lastPulled, setLastPulled] = useState<HandoffPullResult | null>(null)

  const activeSessionId = props.sessionId || handoffParam || undefined
  const activeRecord = findLocalRecord(status, activeSessionId)
  const isRelaying = activeRecord?.mode === 'cloud-relay'

  const refreshAll = useCallback(async () => {
    setBusy(true)
    setErrorMsg(null)
    try {
      const nextStatus = await transport.getStatus()
      setStatus(nextStatus)
      if (nextStatus.connected) {
        const listed = await transport.listSessions()
        updateSessions(listed.sessions)
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [setStatus, transport, updateSessions])

  useEffect(() => {
    if (props.initialStatus) return
    void refreshAll()
  }, [props.initialStatus, refreshAll])

  // On cloud-web, auto-pull ?handoffSession=<id> so handed-off context loads immediately.
  useEffect(() => {
    if (props.initialStatus || !handoffParam || handledUrlHandoffSessions.has(handoffParam)) return
    let cancelled = false
    handledUrlHandoffSessions.add(handoffParam)
    void transport.pull({ sessionId: handoffParam, full: true, hydrateLocal: true })
      .then((res) => {
        if (!cancelled) {
          upsertRecord(res.record)
          setLastPulled(res)
          props.onSessionsMutated?.()
          clearUrlHandoffSession()
          const matHint = formatMaterializationHint(res.materialized, isZh)
          setNotice(isZh
            ? `已自动载入云端接力会话 ${res.sessionId} (rev ${res.revision})${matHint ? ` · ${matHint}` : ''}`
            : `Auto-loaded cloud relay session ${res.sessionId} (rev ${res.revision})${matHint ? ` · ${matHint}` : ''}`)
        }
      })
      .catch((error: unknown) => {
        handledUrlHandoffSessions.delete(handoffParam)
        if (!cancelled) {
          setErrorMsg(error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [handoffParam, isZh, props.initialStatus, props.onSessionsMutated, transport, upsertRecord])

  const handleHandoff = useCallback(async (strategy: HandoffMergeStrategy = 'fail') => {
    if (!activeSessionId) {
      setErrorMsg(isZh ? '请先打开一个会话再执行云端接力。' : 'Open a session before starting cloud handoff.')
      return
    }
    setBusy(true)
    setErrorMsg(null)
    setConflictRevision(null)
    setNotice(null)
    try {
      const pushed = await transport.handoff({
        sessionId: activeSessionId,
        force: strategy === 'force',
        mergeStrategy: strategy,
      })
      const matHint = formatMaterializationHint(pushed.materialized, isZh)
      const prefix = pushed.mergedFromCloud
        ? (isZh ? '已合并云端增量并同步' : 'Merged cloud updates and synced')
        : (isZh ? '已同步并切换为云端接力' : 'Synced and switched to cloud relay')
      setNotice(`${prefix} (rev ${pushed.record.revision}, seq ${pushed.record.lastSeq})${matHint ? ` · ${matHint}` : ''}`)
      upsertRecord(pushed.record)
      if (pushed.mergedFromCloud || pushed.materialized?.action === 'appended' || pushed.materialized?.action === 'created') {
        props.onSessionsMutated?.()
      }
      const listed = await transport.listSessions().catch(() => null)
      if (listed) updateSessions(listed.sessions)
    } catch (error) {
      const err = error as Error & { errorCode?: string; statusCode?: number; details?: { serverRevision?: number } }
      if (err.statusCode === 409 || err.errorCode === 'sync_conflict') {
        setConflictRevision(typeof err.details?.serverRevision === 'number' ? err.details.serverRevision : -1)
      }
      setErrorMsg(err.message || String(error))
    } finally {
      setBusy(false)
    }
  }, [activeSessionId, isZh, props.onSessionsMutated, transport, updateSessions, upsertRecord])

  const handleResumeLocal = useCallback(async (targetId: string) => {
    setBusy(true)
    setErrorMsg(null)
    setNotice(null)
    try {
      const pulled = await transport.resumeLocal({ sessionId: targetId, hydrateLocal: true })
      setLastPulled(pulled)
      const matHint = formatMaterializationHint(pulled.materialized, isZh)
      setNotice(isZh
        ? `已拉回本地 (rev ${pulled.revision}，新增 ${pulled.events.length} 条事件)${matHint ? ` · ${matHint}` : ''}`
        : `Pulled back to local (rev ${pulled.revision}, ${pulled.events.length} new events)${matHint ? ` · ${matHint}` : ''}`)
      upsertRecord(pulled.record)
      props.onSessionsMutated?.()
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [isZh, props.onSessionsMutated, transport, upsertRecord])

  const handleRelaySubmit = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeSessionId || !relayInput.trim()) return
    setBusy(true)
    setErrorMsg(null)
    try {
      const res = await transport.relay({ sessionId: activeSessionId, content: relayInput })
      setRelayInput('')
      setNotice(isZh
        ? `已发送云端接力回合 (rev ${res.record.revision}, seq ${res.appendedSeq})`
        : `Sent cloud relay turn (rev ${res.record.revision}, seq ${res.appendedSeq})`)
      upsertRecord(res.record)
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [activeSessionId, isZh, relayInput, transport, upsertRecord])

  const cloudUrl = activeRecord?.cloudUrl
    ?? `${(status.cloudBaseUrl || DEFAULT_CLOUD_URL).replace(/\/+$/, '')}/?handoffSession=${encodeURIComponent(activeSessionId ?? '')}`

  return (
    <section
      data-testid="cloud-handoff-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: 12,
        height: '100%',
        overflowY: 'auto',
        boxSizing: 'border-box',
        fontSize: 13,
      }}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15 }}>{isZh ? '云端接力 (Cloud Handoff)' : 'Cloud Handoff'}</h3>
          <div style={{ fontSize: 12, opacity: 0.75, marginTop: 2 }}>
            {status.bridgeEndpointHost ?? 'xworkmate-cloud.svc.plus'} · {status.edition}
            {status.tenantId ? ` · ${status.tenantId}` : ''}
          </div>
        </div>
        <span
          data-testid="cloud-handoff-connection-badge"
          style={{
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 600,
            color: '#fff',
            backgroundColor: status.connected ? '#16a34a' : '#6b7280',
          }}
        >
          {status.connected ? (isZh ? '已连接' : 'Connected') : (isZh ? '未登录' : 'Signed out')}
        </span>
      </header>

      {errorMsg ? (
        <div
          role="alert"
          data-testid="cloud-handoff-error"
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            backgroundColor: 'rgba(220, 38, 38, 0.1)',
            color: '#dc2626',
            fontSize: 12,
          }}
        >
          <div>{errorMsg}</div>
          {conflictRevision !== null ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              <button
                type="button"
                data-testid="cloud-handoff-merge-btn"
                disabled={busy}
                onClick={() => handleHandoff('pull-and-push')}
                style={{ fontSize: 12, fontWeight: 600 }}
              >
                {isZh ? '拉取云端增量并同步' : 'Pull & Merge then Sync'}
              </button>
              <button
                type="button"
                data-testid="cloud-handoff-force-btn"
                disabled={busy}
                onClick={() => handleHandoff('force')}
                style={{ fontSize: 12 }}
              >
                {isZh ? '强制覆盖云端版本' : 'Force overwrite cloud version'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <div
          data-testid="cloud-handoff-notice"
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            backgroundColor: 'rgba(22, 163, 74, 0.1)',
            color: '#15803d',
            fontSize: 12,
          }}
        >
          {notice}
        </div>
      ) : null}

      <div style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ fontWeight: 600 }}>
          {isZh ? '当前会话：' : 'Session: '}{activeSessionId ?? (isZh ? '未选中' : 'None')}
        </div>
        <div style={{ fontSize: 12, opacity: 0.8 }}>
          {isZh ? '模式：' : 'Mode: '}{isRelaying ? (isZh ? '云端接力 (cloud-relay)' : 'Cloud relay (cloud-relay)') : (isZh ? '本地执行 (local)' : 'Local (local)')}
          {activeRecord ? ` · rev ${activeRecord.revision} · seq ${activeRecord.lastSeq}` : ''}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            disabled={busy || !activeSessionId || !status.connected}
            onClick={() => handleHandoff('fail')}
          >
            {isZh ? '一键同步并切云端接力' : 'Sync & Switch to Cloud Relay'}
          </button>
          {activeSessionId ? (
            <>
              <button
                type="button"
                disabled={busy || !status.connected}
                onClick={() => handleResumeLocal(activeSessionId)}
              >
                {isZh ? '切回本地 / 拉取增量' : 'Resume Local / Pull Diff'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void safeCopyText(cloudUrl).then((ok) => {
                    if (ok) setNotice(isZh ? '已复制零 Token 云端接力链接' : 'Copied zero-token cloud handoff link')
                  })
                }}
              >
                {isZh ? '复制链接' : 'Copy Link'}
              </button>
              <button type="button" onClick={() => safeOpenExternal(cloudUrl)}>
                {isZh ? '在云端打开' : 'Open in Cloud'}
              </button>
            </>
          ) : null}
        </div>

        {activeSessionId && isRelaying ? (
          <form onSubmit={handleRelaySubmit} style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <input
              type="text"
              value={relayInput}
              onChange={(e) => setRelayInput(e.target.value)}
              placeholder={isZh ? '原位向云端接力会话追加指令...' : 'Send follow-up to cloud relay session...'}
              style={{ flex: 1, padding: '4px 8px', borderRadius: 6, border: '1px solid rgba(128,128,128,0.35)' }}
            />
            <button type="submit" disabled={busy || !relayInput.trim()}>
              {isZh ? '发送' : 'Send'}
            </button>
          </form>
        ) : null}
      </div>

      {lastPulled ? (
        <div style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(59, 130, 246, 0.3)', fontSize: 12 }}>
          <div style={{ fontWeight: 600 }}>
            {isZh ? '最近拉取：' : 'Last pull: '}{lastPulled.sessionId} (rev {lastPulled.revision})
          </div>
          <div>{isZh ? '事件数：' : 'Events: '}{lastPulled.events.length}</div>
          {lastPulled.materialized ? (
            <div data-testid="cloud-handoff-materialization-summary">
              {formatMaterializationHint(lastPulled.materialized, isZh)}
            </div>
          ) : null}
          {lastPulled.workspacePull ? (
            <div>
              {isZh
                ? `工作区文件：下载 ${lastPulled.workspacePull.downloaded.length}，未变 ${lastPulled.workspacePull.unchanged.length}`
                : `Workspace files: ${lastPulled.workspacePull.downloaded.length} downloaded, ${lastPulled.workspacePull.unchanged.length} unchanged`}
            </div>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 13 }}>
          {isZh ? `云端接力会话列表 (${sessions.length})` : `Cloud Relay Sessions (${sessions.length})`}
        </strong>
        <button type="button" disabled={busy} onClick={refreshAll} style={{ fontSize: 12 }}>
          {isZh ? '刷新' : 'Refresh'}
        </button>
      </div>

      {sessions.length === 0 ? (
        <div style={{ fontSize: 12, opacity: 0.7 }}>{isZh ? '暂无云端同步会话' : 'No cloud-synced sessions'}</div>
      ) : (
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {sessions.map((item) => (
            <li
              key={item.sessionId}
              style={{
                padding: 8,
                borderRadius: 8,
                border: item.sessionId === handoffParam
                  ? '1px solid rgba(22, 163, 74, 0.6)'
                  : '1px solid rgba(128, 128, 128, 0.25)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ fontSize: 12 }}>{item.title}</strong>
                <span style={{ fontSize: 11, opacity: 0.75 }}>
                  rev {item.revision} · seq {item.lastSeq}
                </span>
              </div>
              <div style={{ fontSize: 11, opacity: 0.65 }}>
                {item.sessionId} · {item.mode}
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                <button
                  type="button"
                  disabled={busy || !status.connected}
                  onClick={() => handleResumeLocal(item.sessionId)}
                  style={{ fontSize: 11 }}
                >
                  {isZh ? '拉取 / 接力' : 'Pull / Resume'}
                </button>
                <button
                  type="button"
                  onClick={() => safeOpenExternal(item.cloudUrl)}
                  style={{ fontSize: 11 }}
                >
                  {isZh ? '打开云端' : 'Open Cloud'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

interface LocaleServiceLike {
  subscribe?(listener: () => void): () => void
  getSnapshot?(): { readonly active?: string }
}

function useIsZh(locale?: LocaleServiceLike): boolean {
  const active = useSyncExternalStore(
    (listener) => (locale?.subscribe ? locale.subscribe(listener) : () => undefined),
    () => locale?.getSnapshot?.()?.active ?? 'zh',
    () => locale?.getSnapshot?.()?.active ?? 'zh',
  )
  return active.startsWith('zh')
}

function CloudHandoffFooterButton({
  onOpen,
  onOpenDrawer,
  onSessionsMutated,
  locale,
}: {
  readonly onOpen: () => void
  readonly onOpenDrawer?: (sessionId?: string) => void
  readonly onSessionsMutated?: () => void
  readonly locale?: LocaleServiceLike
}) {
  const isZh = useIsZh(locale)
  const [transport] = useState<CloudHandoffClientTransport>(() => createHttpCloudHandoffTransport())

  // Bootstrap URL ?handoffSession=<id> auto-hydration even when the rightbar drawer is closed.
  useEffect(() => {
    void maybeAutoHydrateFromUrl({
      transport,
      store: defaultHandoffStore,
      onOpenDrawer,
      onSessionsMutated,
    })
  }, [onOpenDrawer, onSessionsMutated, transport])

  return (
    <button
      type="button"
      data-testid="cloud-handoff-footer-action"
      onClick={onOpen}
      title={isZh ? '打开云端接力面板' : 'Open Cloud Handoff panel'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '4px 8px',
        borderRadius: 6,
        fontSize: 12,
        cursor: 'pointer',
        border: 'none',
        background: 'transparent',
        color: 'inherit',
      }}
    >
      <span aria-hidden="true">☁️</span>
      <span>{isZh ? '云端接力' : 'Cloud Handoff'}</span>
    </button>
  )
}

interface SidebarRightTabsLike {
  register(definition: {
    readonly id: string
    readonly kind: string
    readonly multiple?: boolean
    readonly priority?: 'extension' | 'builtin' | 'fallback'
    readonly title: (address: string) => string
  }): () => void
}

interface SidebarRightLike {
  openTab?(kind: string): void
  openTabIn?(sessionId: string, kind: string): void
}

export const inject = ['slots']

export function apply(ctx: Context): void {
  const slots = (ctx as unknown as { slots?: LooseSlots }).slots
  if (!slots) return

  const getOptional = <T,>(key: string): T | undefined => {
    try {
      const getter = (ctx as unknown as { get?: (k: string) => unknown }).get
      if (typeof getter === 'function') {
        return getter.call(ctx, key) as T | undefined
      }
    } catch {
      // Optional service unavailable in minimal hosts.
    }
    return undefined
  }

  const getLocale = () => getOptional<LocaleServiceLike>('locale')
  const isZhNow = () => (getLocale()?.getSnapshot?.()?.active ?? 'zh').startsWith('zh')

  // Register rightbar tab type in DSH 0.4.0-rc.1 `sidebarRightTabs` registry so
  // `sidebarRight.openTab` / `openTabIn` can resolve `kind: 'cloud-handoff'`.
  const registerTabType = (tabs: SidebarRightTabsLike) => {
    const dispose = tabs.register({
      id: HANDOFF_TAB_ID,
      kind: HANDOFF_TAB_KEY,
      multiple: false,
      priority: 'extension',
      title: () => (isZhNow() ? '云端接力' : 'Cloud Handoff'),
    })
    return dispose
  }

  const immediateTabs = getOptional<SidebarRightTabsLike>('sidebarRightTabs')
  if (immediateTabs && typeof immediateTabs.register === 'function') {
    const dispose = registerTabType(immediateTabs)
    ctx.effect?.(() => dispose, 'cloud-handoff:tab-type')
  } else {
    const injectFn = (ctx as unknown as { inject?: (deps: string[], cb: (c: Context) => void) => void }).inject
    if (typeof injectFn === 'function') {
      injectFn.call(ctx, ['sidebarRightTabs'], (scopedCtx) => {
        const tabs = (scopedCtx as unknown as { sidebarRightTabs?: SidebarRightTabsLike }).sidebarRightTabs
        if (!tabs || typeof tabs.register !== 'function') return
        const dispose = registerTabType(tabs)
        scopedCtx.effect?.(() => dispose, 'cloud-handoff:tab-type')
      })
    }
  }

  const openHandoffDrawer = (sessionId?: string) => {
    const sidebarRight = getOptional<SidebarRightLike>('sidebarRight')
    if (!sidebarRight) {
      console.warn('[dsh-cloud-handoff] sidebarRight service unavailable')
      return
    }
    try {
      if (sessionId && typeof sidebarRight.openTabIn === 'function') {
        sidebarRight.openTabIn(sessionId, HANDOFF_TAB_KEY)
        return
      }
      if (typeof sidebarRight.openTab === 'function') {
        sidebarRight.openTab(HANDOFF_TAB_KEY)
        return
      }
      console.warn('[dsh-cloud-handoff] sidebarRight has no openTab/openTabIn method')
    } catch (error) {
      console.warn('[dsh-cloud-handoff] failed to open cloud-handoff rightbar tab:', error)
    }
  }

  const refreshHostSessions = () => {
    try {
      const sessions = getOptional<{ refresh?(): Promise<void> | void }>('sessions')
      if (sessions && typeof sessions.refresh === 'function') {
        void sessions.refresh()
      }
    } catch {
      // Optional client sessions service unavailable in minimal hosts.
    }
  }

  // Refresh cloud handoff connection state whenever account state changes.
  try {
    const onFn = (ctx as unknown as { on?: (event: string, listener: () => void) => () => void }).on
    if (typeof onFn === 'function') {
      const off = onFn.call(ctx, 'svcplus-account/state-changed', () => {
        void defaultHandoffStore.refresh(createHttpCloudHandoffTransport())
      })
      if (typeof off === 'function') {
        ctx.effect?.(() => off, 'cloud-handoff:account-state')
      }
    }
  } catch {
    // Ignore optional event subscription errors.
  }

  slots.inject('conversation.session.header.actions', () =>
    slots.register(
      { name: 'conversation.session.header.actions', id: 'cloud-handoff', order: 20 },
      (props: { sessionId?: string }) => (
        <CloudHandoffHeaderAction
          sessionId={props.sessionId}
          onOpenDrawer={openHandoffDrawer}
          onSessionsMutated={refreshHostSessions}
          locale={getLocale()}
        />
      ),
    ),
  )

  slots.inject('conversation.session.panel.environment.row', () =>
    slots.register(
      { name: 'conversation.session.panel.environment.row', id: 'cloud-handoff-env', order: 20 },
      (props: { sessionId?: string }) => (
        <CloudHandoffEnvironmentRow
          sessionId={props.sessionId}
          onSessionsMutated={refreshHostSessions}
          locale={getLocale()}
        />
      ),
    ),
  )

  slots.inject('sidebar.right.pane.tab', () =>
    slots.register(
      { name: 'sidebar.right.pane.tab', key: HANDOFF_TAB_ID },
      (props: { sessionId?: string }) => (
        <CloudHandoffPanel
          sessionId={props.sessionId}
          onSessionsMutated={refreshHostSessions}
          locale={getLocale()}
        />
      ),
    ),
  )

  slots.inject('sidebar.right.pane.tab.title', () =>
    slots.register(
      { name: 'sidebar.right.pane.tab.title', key: HANDOFF_TAB_ID },
      () => {
        const isZh = useIsZh(getLocale())
        return <span>☁️ {isZh ? '云端接力' : 'Cloud Handoff'}</span>
      },
    ),
  )

  slots.inject('sidebar.footer.action', () =>
    slots.register(
      { name: 'sidebar.footer.action', id: 'cloud-handoff', order: 25 },
      () => (
        <CloudHandoffFooterButton
          onOpen={() => openHandoffDrawer()}
          onOpenDrawer={openHandoffDrawer}
          onSessionsMutated={refreshHostSessions}
          locale={getLocale()}
        />
      ),
    ),
  )
}
