import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { buildDesktopHandoffUrl } from './handoff-url.js'
import {
  CLOUD_HANDOFF_EDITION_DEFAULTS,
  DEFAULT_CLOUD_URL,
  type CloudHandoffConfig,
  type HandoffCapabilities,
  type HandoffCloudSessionSummary,
  type HandoffMaterializationSummary,
  type HandoffMergeStrategy,
  type HandoffPullResult,
  type HandoffPushResult,
  type HandoffRelayTurnResult,
  type HandoffSessionRecord,
  type HandoffStatusPayload,
  type HandoffTargetMode,
  type RuntimeEdition,
} from './types.js'

export const HANDOFF_TAB_ID = '@ai-workspace-lab/dsh-cloud-handoff'
export const HANDOFF_TAB_KEY = 'cloud-handoff'

const FOCUS_REFRESH_THROTTLE_MS = 3_000
const DESKTOP_LAUNCH_FALLBACK_MS = 1_200
const NATIVE_PLATFORMS: ReadonlySet<string> = new Set(['darwin', 'win32', 'linux'])
const handledUrlHandoffSessions = new Set<string>()

const DEFAULT_CLIENT_CAPABILITIES: HandoffCapabilities = {
  supportedTargetModes: ['cloud-relay'],
  agentTeams: {
    status: 'planned',
    pluginId: '@nanmicoder/dsh-agent-teams',
  },
}

export interface ClientEditionEnv {
  readonly hostname?: string
  readonly protocol?: string
  readonly dataPlatform?: string | null
  readonly hasWebkitMessageHandlers?: boolean
  readonly hasNativeBridge?: boolean
}

function isLoopbackHostname(rawHostname: string): boolean {
  const normalized = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!normalized) return true
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return true
  if (normalized === '127.0.0.1' || /^127\./.test(normalized)) return true
  if (normalized === '0.0.0.0') return true
  if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') return true
  return false
}

function readBrowserEditionEnv(): ClientEditionEnv | undefined {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return undefined
  }
  const win = window as unknown as {
    location?: { hostname?: string; protocol?: string }
    webkit?: { messageHandlers?: unknown }
    xworkmateNative?: unknown
  }
  const root = document.documentElement
  const dataPlatform =
    root?.getAttribute?.('data-platform') ??
    root?.dataset?.platform ??
    document.body?.getAttribute?.('data-platform') ??
    null
  const handlers = win.webkit?.messageHandlers
  const hasWebkitMessageHandlers = Boolean(handlers && typeof handlers === 'object')
  const hasNativeBridge = win.xworkmateNative !== undefined && win.xworkmateNative !== null
  return {
    hostname: win.location?.hostname ?? '',
    protocol: win.location?.protocol ?? '',
    dataPlatform,
    hasWebkitMessageHandlers,
    hasNativeBridge,
  }
}

/**
 * Initial browser-surface fallback edition before `GET /api/cloud-handoff/status`
 * responds. Non-loopback `http:`/`https:` origins without a native Desktop bridge
 * or native `data-platform` default to `'cloud-web'`; otherwise `'desktop'`.
 */
export function detectClientEditionFallback(env?: ClientEditionEnv): RuntimeEdition {
  const resolved = env ?? readBrowserEditionEnv()
  if (!resolved) return 'desktop'

  const protocol = (resolved.protocol ?? '').trim().toLowerCase()
  if (protocol && protocol !== 'http:' && protocol !== 'https:') {
    return 'desktop'
  }

  const platform = (resolved.dataPlatform ?? '').trim().toLowerCase()
  if (NATIVE_PLATFORMS.has(platform)) {
    return 'desktop'
  }

  if (resolved.hasWebkitMessageHandlers || resolved.hasNativeBridge) {
    return 'desktop'
  }

  if (isLoopbackHostname(resolved.hostname ?? '')) {
    return 'desktop'
  }

  return 'cloud-web'
}

export interface CloudHandoffClientTransport {
  getStatus(): Promise<HandoffStatusPayload>
  listSessions(): Promise<{ tenantId: string | null; sessions: HandoffCloudSessionSummary[] }>
  handoff(input: {
    sessionId: string
    force?: boolean
    mergeStrategy?: HandoffMergeStrategy
    targetMode?: HandoffTargetMode
    workspaceDir?: string
  }): Promise<HandoffPushResult>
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
  defaultMode: CLOUD_HANDOFF_EDITION_DEFAULTS.desktop.defaultMode,
  syncWorkspaceOnHandoff: CLOUD_HANDOFF_EDITION_DEFAULTS.desktop.syncWorkspaceOnHandoff,
  syncMemoryOnHandoff: CLOUD_HANDOFF_EDITION_DEFAULTS.desktop.syncMemoryOnHandoff,
  allowPushToCloud: CLOUD_HANDOFF_EDITION_DEFAULTS.desktop.allowPushToCloud,
  allowOpenInLocalApp: CLOUD_HANDOFF_EDITION_DEFAULTS.desktop.allowOpenInLocalApp,
  desktopAppScheme: CLOUD_HANDOFF_EDITION_DEFAULTS.desktop.desktopAppScheme,
  capabilities: DEFAULT_CLIENT_CAPABILITIES,
}

export function resolveClientEffectiveConfig(status: HandoffStatusPayload): CloudHandoffConfig {
  const preset = CLOUD_HANDOFF_EDITION_DEFAULTS[status.edition] ?? CLOUD_HANDOFF_EDITION_DEFAULTS.desktop
  return {
    edition: status.edition,
    defaultMode: status.defaultMode ?? preset.defaultMode,
    defaultCloudUrl: (status.cloudBaseUrl || '').trim() || preset.defaultCloudUrl,
    desktopAppScheme: (status.desktopAppScheme || '').trim() || preset.desktopAppScheme,
    syncWorkspaceOnHandoff: status.syncWorkspaceOnHandoff ?? preset.syncWorkspaceOnHandoff,
    syncMemoryOnHandoff: status.syncMemoryOnHandoff ?? preset.syncMemoryOnHandoff,
    allowPushToCloud: status.allowPushToCloud ?? preset.allowPushToCloud,
    allowOpenInLocalApp: status.allowOpenInLocalApp ?? preset.allowOpenInLocalApp,
    agentTeamsMode: status.capabilities?.agentTeams.status ?? preset.agentTeamsMode,
  }
}

function createInitialHandoffStatus(): HandoffStatusPayload {
  const edition = detectClientEditionFallback()
  const preset = CLOUD_HANDOFF_EDITION_DEFAULTS[edition]
  return {
    ...INITIAL_HANDOFF_STATUS,
    edition,
    defaultMode: preset.defaultMode,
    syncWorkspaceOnHandoff: preset.syncWorkspaceOnHandoff,
    syncMemoryOnHandoff: preset.syncMemoryOnHandoff,
    allowPushToCloud: preset.allowPushToCloud,
    allowOpenInLocalApp: preset.allowOpenInLocalApp,
    desktopAppScheme: preset.desktopAppScheme,
  }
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

export interface HandoffStoreError {
  readonly sessionId?: string
  readonly message: string
  readonly errorCode?: string
  readonly statusCode?: number
  readonly conflictRevision?: number
  readonly occurredAtMs: number
}

function toStoreError(error: unknown, sessionId?: string): HandoffStoreError {
  const err = error as Error & {
    statusCode?: number
    errorCode?: string
    details?: { serverRevision?: number }
  }
  const message = err instanceof Error ? err.message : String(error)
  const isConflict = err?.statusCode === 409 || err?.errorCode === 'sync_conflict'
  const conflictRevision = isConflict
    ? (typeof err?.details?.serverRevision === 'number' ? err.details.serverRevision : -1)
    : undefined
  return {
    ...(sessionId ? { sessionId } : {}),
    message,
    ...(typeof err?.errorCode === 'string' ? { errorCode: err.errorCode } : {}),
    ...(typeof err?.statusCode === 'number' ? { statusCode: err.statusCode } : {}),
    ...(conflictRevision !== undefined ? { conflictRevision } : {}),
    occurredAtMs: Date.now(),
  }
}

export interface HandoffStoreSnapshot {
  readonly status: HandoffStatusPayload
  readonly sessions: HandoffCloudSessionSummary[]
  readonly loaded: boolean
  readonly lastError: HandoffStoreError | null
}

export interface HandoffStore {
  getSnapshot(): HandoffStoreSnapshot
  subscribe(listener: () => void): () => void
  setStatus(status: HandoffStatusPayload): void
  upsertRecord(record: HandoffSessionRecord): void
  setSessions(sessions: HandoffCloudSessionSummary[]): void
  setError(error: HandoffStoreError | null): void
  clearError(sessionId?: string): void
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
    lastError: null,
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
      const shouldClearErr = snapshot.lastError !== null
        && (!snapshot.lastError.sessionId || snapshot.lastError.sessionId === record.sessionId)
      snapshot = {
        ...snapshot,
        status: applyRecordUpdate(snapshot.status, record),
        loaded: true,
        ...(shouldClearErr ? { lastError: null } : {}),
      }
      emit()
    },
    setSessions(sessions) {
      snapshot = { ...snapshot, sessions: [...sessions] }
      emit()
    },
    setError(error) {
      snapshot = { ...snapshot, lastError: error }
      emit()
    },
    clearError(sessionId) {
      if (!snapshot.lastError) return
      if (sessionId && snapshot.lastError.sessionId && snapshot.lastError.sessionId !== sessionId) {
        return
      }
      snapshot = { ...snapshot, lastError: null }
      emit()
    },
    async ensureLoaded(transport) {
      if (snapshot.loaded) return
      await refresh(transport)
    },
    refresh,
    reset() {
      snapshot = { status: initialStatus, sessions: [], loaded: false, lastError: null }
      inflight = null
      emit()
    },
  }
}

export const defaultHandoffStore: HandoffStore = createHandoffStore(createInitialHandoffStatus())

function useHandoffStatus(
  transport: CloudHandoffClientTransport,
  initialStatus?: HandoffStatusPayload,
  store: HandoffStore = defaultHandoffStore,
): {
  readonly status: HandoffStatusPayload
  readonly lastError: HandoffStoreError | null
  readonly setStatus: (next: HandoffStatusPayload) => void
  readonly upsertRecord: (record: HandoffSessionRecord) => void
  readonly setError: (error: HandoffStoreError | null) => void
  readonly clearError: (sessionId?: string) => void
  readonly refresh: () => Promise<HandoffStatusPayload | null>
} {
  const [isolatedStatus, setIsolatedStatus] = useState<HandoffStatusPayload>(
    () => initialStatus ?? createInitialHandoffStatus(),
  )
  const [isolatedError, setIsolatedError] = useState<HandoffStoreError | null>(null)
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
      setIsolatedError((prev) => (prev && (!prev.sessionId || prev.sessionId === record.sessionId) ? null : prev))
      return
    }
    store.upsertRecord(record)
  }, [initialStatus, store])

  const setError = useCallback((error: HandoffStoreError | null) => {
    if (initialStatus) {
      setIsolatedError(error)
      return
    }
    store.setError(error)
  }, [initialStatus, store])

  const clearError = useCallback((sessionId?: string) => {
    if (initialStatus) {
      setIsolatedError((prev) => {
        if (!prev) return null
        if (sessionId && prev.sessionId && prev.sessionId !== sessionId) return prev
        return null
      })
      return
    }
    store.clearError(sessionId)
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
    lastError: initialStatus ? isolatedError : sharedSnapshot.lastError,
    setStatus,
    upsertRecord,
    setError,
    clearError,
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

/**
 * Triggers a custom-protocol launch for `xworkmate://handoff?handoffSession=<id>`
 * and invokes `onFallback()` if the browser tab remains visible/focused after
 * `fallbackDelayMs` (indicating the Desktop App handler did not open).
 */
export function triggerDesktopProtocolLaunch(
  desktopUrl: string,
  onFallback: () => void,
  fallbackDelayMs: number = DESKTOP_LAUNCH_FALLBACK_MS,
): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    onFallback()
    return () => {}
  }
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const cleanup = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('blur', markSwitched)
      window.removeEventListener('pagehide', markSwitched)
    }
    if (typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }

  const markSwitched = () => {
    settled = true
    cleanup()
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      markSwitched()
    }
  }

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('blur', markSwitched, { once: true })
    window.addEventListener('pagehide', markSwitched, { once: true })
  }
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  try {
    if (typeof document.createElement === 'function' && document.body) {
      const anchor = document.createElement('a')
      anchor.href = desktopUrl
      anchor.style.display = 'none'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    } else if (typeof window.location?.assign === 'function') {
      window.location.assign(desktopUrl)
    }
  } catch {
    // Protocol launch blocked; fallback timer below surfaces manual instructions.
  }

  timer = setTimeout(() => {
    if (!settled && document.visibilityState !== 'hidden') {
      settled = true
      cleanup()
      onFallback()
    } else {
      cleanup()
    }
  }, fallbackDelayMs)

  return cleanup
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

function getEditionTabLabel(status: HandoffStatusPayload, isZh: boolean): string {
  const cfg = resolveClientEffectiveConfig(status)
  if (cfg.defaultMode === 'pull' || !cfg.allowPushToCloud) {
    return isZh ? '云端同步' : 'Cloud Sync'
  }
  return isZh ? '云端接力' : 'Cloud Handoff'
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
  const { status, lastError, upsertRecord, setError, clearError, refresh } = useHandoffStatus(
    transport,
    props.initialStatus,
    props.store,
  )
  const [busy, setBusy] = useState(false)
  const [successRev, setSuccessRev] = useState<number | null>(null)

  const effectiveConfig = resolveClientEffectiveConfig(status)
  const isPullFirst = effectiveConfig.defaultMode === 'pull' || !effectiveConfig.allowPushToCloud
  const record = findLocalRecord(status, props.sessionId)
  const isRelaying = !isPullFirst && record?.mode === 'cloud-relay'
  const activeError = lastError && (!lastError.sessionId || !props.sessionId || lastError.sessionId === props.sessionId)
    ? lastError
    : null

  // Clear transient push notice whenever another surface toggles the session back to local.
  useEffect(() => {
    if (!isRelaying && successRev !== null) {
      setSuccessRev(null)
    }
  }, [isRelaying, successRev])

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
    if (isPullFirst) {
      setBusy(true)
      clearError(props.sessionId)
      try {
        const pulled = await transport.pull({ sessionId: props.sessionId, hydrateLocal: true })
        upsertRecord(pulled.record)
        setSuccessRev(pulled.record.revision)
        props.onSessionsMutated?.()
        props.onOpenDrawer?.(props.sessionId)
      } catch (error) {
        setError(toStoreError(error, props.sessionId))
        props.onOpenDrawer?.(props.sessionId)
      } finally {
        setBusy(false)
      }
      return
    }
    if (isRelaying && !activeError) {
      props.onOpenDrawer?.(props.sessionId)
      return
    }
    setBusy(true)
    setSuccessRev(null)
    clearError(props.sessionId)
    try {
      const pushed = await transport.handoff({
        sessionId: props.sessionId,
        mergeStrategy: 'pull-and-push',
      })
      upsertRecord(pushed.record)
      setSuccessRev(pushed.record.revision)
      props.onSessionsMutated?.()
      props.onOpenDrawer?.(props.sessionId)
    } catch (error) {
      setError(toStoreError(error, props.sessionId))
      props.onOpenDrawer?.(props.sessionId)
    } finally {
      setBusy(false)
    }
  }, [activeError, clearError, isPullFirst, isRelaying, props, refresh, setError, status.connected, transport, upsertRecord])

  const hasError = Boolean(activeError)
  const titleText = activeError
    ? activeError.message
    : !status.connected
      ? (isZh
        ? '尚未连接云端同步桥接：请先在 Account (accounts.svc.plus) 登录，点击打开面板'
        : 'Managed bridge disconnected: sign in via Account (accounts.svc.plus) first. Click to open panel.')
      : isPullFirst
        ? (isZh
          ? `从云端拉取当前会话最新增量${record ? ` (rev ${record.revision})` : ''}，或打开云端同步面板`
          : `Pull latest incremental updates for this session${record ? ` (rev ${record.revision})` : ''}, or open Cloud Sync panel.`)
        : isRelaying
          ? (isZh
            ? `已在云端接力中 (rev ${record?.revision ?? 0})，点击打开接力面板`
            : `Relaying in cloud (rev ${record?.revision ?? 0}). Click to open handoff panel.`)
          : (isZh
            ? '一键同步当前会话到 https://xworkmate-cloud.svc.plus 并切换为云端接力模式'
            : 'Sync this session to https://xworkmate-cloud.svc.plus and switch to cloud relay mode')

  const pillLabel = busy
    ? (isPullFirst ? (isZh ? '拉取中...' : 'Pulling...') : (isZh ? '同步中...' : 'Syncing...'))
    : !status.connected
      ? (isZh ? '未登录账号' : 'Sign in')
      : hasError
        ? (isZh ? '同步失败' : 'Sync failed')
        : isPullFirst
          ? (record
            ? (isZh ? `云端会话 · rev ${record.revision}` : `Cloud Session · rev ${record.revision}`)
            : (isZh ? '拉取同步' : 'Pull Sync'))
          : isRelaying
            ? (isZh ? `云端接力中 · rev ${record?.revision ?? 0}` : `Cloud Relay · rev ${record?.revision ?? 0}`)
            : successRev !== null
              ? (isZh ? `已同步 · rev ${successRev}` : `Synced · rev ${successRev}`)
              : (isZh ? '同步到云端' : 'Sync to Cloud')

  const borderColor = hasError
    ? '1px solid rgba(220, 38, 38, 0.5)'
    : isRelaying || (isPullFirst && Boolean(record))
      ? '1px solid rgba(22, 163, 74, 0.45)'
      : '1px solid rgba(128, 128, 128, 0.3)'
  const backgroundColor = hasError
    ? 'rgba(220, 38, 38, 0.1)'
    : isRelaying || (isPullFirst && Boolean(record))
      ? 'rgba(22, 163, 74, 0.12)'
      : 'transparent'
  const textColor = hasError
    ? '#dc2626'
    : isRelaying || (isPullFirst && Boolean(record))
      ? '#15803d'
      : 'inherit'

  return (
    <button
      type="button"
      data-testid="cloud-handoff-header-action"
      data-edition={status.edition}
      data-error={hasError ? 'true' : undefined}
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
        border: borderColor,
        backgroundColor,
        color: textColor,
        whiteSpace: 'nowrap',
        maxWidth: 220,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
    >
      <span aria-hidden="true">{hasError ? '⚠️' : '☁️'}</span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {pillLabel}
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
  const { status, upsertRecord, setError } = useHandoffStatus(transport, props.initialStatus, props.store)
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)
  const cancelLaunchRef = useRef<(() => void) | null>(null)

  useEffect(() => () => {
    cancelLaunchRef.current?.()
  }, [])

  const effectiveConfig = resolveClientEffectiveConfig(status)
  const isPullFirst = effectiveConfig.defaultMode === 'pull' || !effectiveConfig.allowPushToCloud
  const allowOpenInLocalApp = effectiveConfig.allowOpenInLocalApp
  const record = findLocalRecord(status, props.sessionId)
  const isRelaying = !isPullFirst && record?.mode === 'cloud-relay'
  const cloudHost = status.bridgeEndpointHost || 'xworkmate-cloud.svc.plus'

  const handleToggle = useCallback(async () => {
    if (!props.sessionId) return
    setBusy(true)
    setErrorMsg(null)
    setNoticeMsg(null)
    try {
      if (isPullFirst) {
        const pulled = await transport.pull({ sessionId: props.sessionId, hydrateLocal: true })
        upsertRecord(pulled.record)
        props.onSessionsMutated?.()
      } else if (isRelaying) {
        const pulled = await transport.resumeLocal({ sessionId: props.sessionId, hydrateLocal: true })
        upsertRecord(pulled.record)
        props.onSessionsMutated?.()
      } else {
        const pushed = await transport.handoff({
          sessionId: props.sessionId,
          mergeStrategy: 'pull-and-push',
        })
        upsertRecord(pushed.record)
        props.onSessionsMutated?.()
      }
    } catch (error) {
      const storeErr = toStoreError(error, props.sessionId)
      setError(storeErr)
      setErrorMsg(storeErr.message)
    } finally {
      setBusy(false)
    }
  }, [isPullFirst, isRelaying, props, setError, transport, upsertRecord])

  const handleOpenInLocalApp = useCallback(() => {
    if (!props.sessionId) return
    setErrorMsg(null)
    setNoticeMsg(null)
    try {
      const desktopUrl = buildDesktopHandoffUrl(props.sessionId, effectiveConfig.desktopAppScheme)
      cancelLaunchRef.current?.()
      cancelLaunchRef.current = triggerDesktopProtocolLaunch(desktopUrl, () => {
        setNoticeMsg(isZh
          ? `未检测到本地 App 自动唤起，请打开桌面端或复制：${desktopUrl}`
          : `Local App did not open automatically. Open XWorkmate Desktop or copy: ${desktopUrl}`)
      })
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    }
  }, [effectiveConfig.desktopAppScheme, isZh, props.sessionId])

  return (
    <div
      data-testid="cloud-handoff-env-row"
      data-edition={status.edition}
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
          {isPullFirst
            ? (isZh ? `云端工作台 (${cloudHost})` : `Cloud Workbench (${cloudHost})`)
            : isRelaying
              ? (isZh ? `云端接力 (${cloudHost})` : `Cloud Relay (${cloudHost})`)
              : (isZh ? '本地执行' : 'Local')}
        </span>
        <span style={{ opacity: 0.7 }}>
          {record
            ? `rev ${record.revision} · seq ${record.lastSeq}`
            : (isPullFirst ? (isZh ? '待拉取' : 'Ready to pull') : (isZh ? '未同步' : 'Not synced'))}
          {errorMsg ? ` · ${errorMsg}` : ''}
          {noticeMsg ? ` · ${noticeMsg}` : ''}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        <button
          type="button"
          data-testid={isPullFirst ? 'cloud-handoff-env-pull-btn' : 'cloud-handoff-env-toggle-btn'}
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
            ? (isPullFirst ? (isZh ? '拉取中...' : 'Pulling...') : (isZh ? '切换中...' : 'Switching...'))
            : isPullFirst
              ? (isZh ? '拉取最新' : 'Pull Latest')
              : isRelaying
                ? (isZh ? '切回本地' : 'Back to Local')
                : (isZh ? '切云端接力' : 'Cloud Relay')}
        </button>
        {allowOpenInLocalApp ? (
          <button
            type="button"
            data-testid="cloud-handoff-env-open-desktop-btn"
            disabled={busy || !props.sessionId}
            onClick={handleOpenInLocalApp}
            style={{
              padding: '2px 8px',
              borderRadius: 6,
              fontSize: 11,
              cursor: 'pointer',
              border: '1px solid rgba(128, 128, 128, 0.35)',
              background: 'transparent',
              whiteSpace: 'nowrap',
            }}
          >
            {isZh ? '在本地 App 打开' : 'Open in Local App'}
          </button>
        ) : null}
      </div>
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
  } catch (error) {
    // Allow retry if the user opens the drawer or reloads after signing in.
    seen.delete(sessionId)
    options.store.setError(toStoreError(error, sessionId))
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
  const { status, lastError, setStatus, upsertRecord, setError, clearError } = useHandoffStatus(
    transport,
    props.initialStatus,
    store,
  )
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
  const [warningNotice, setWarningNotice] = useState<string | null>(null)
  const [relayInput, setRelayInput] = useState('')
  const [lastPulled, setLastPulled] = useState<HandoffPullResult | null>(null)
  const [desktopFallback, setDesktopFallback] = useState<{ readonly sessionId: string; readonly desktopUrl: string } | null>(null)
  const cancelLaunchRef = useRef<(() => void) | null>(null)

  useEffect(() => () => {
    cancelLaunchRef.current?.()
  }, [])

  const effectiveConfig = resolveClientEffectiveConfig(status)
  const isPullFirst = effectiveConfig.defaultMode === 'pull' || !effectiveConfig.allowPushToCloud
  const allowPushToCloud = effectiveConfig.allowPushToCloud
  const allowOpenInLocalApp = effectiveConfig.allowOpenInLocalApp
  const activeSessionId = props.sessionId || handoffParam || undefined
  const activeRecord = findLocalRecord(status, activeSessionId)
  const isRelaying = allowPushToCloud && activeRecord?.mode === 'cloud-relay'
  const capabilities = status.capabilities ?? DEFAULT_CLIENT_CAPABILITIES

  const matchingStoreError = lastError && (!lastError.sessionId || !activeSessionId || lastError.sessionId === activeSessionId)
    ? lastError
    : null
  const displayedError = errorMsg ?? matchingStoreError?.message ?? null
  const displayedConflictRevision = conflictRevision
    ?? (matchingStoreError?.conflictRevision !== undefined ? matchingStoreError.conflictRevision : null)

  const refreshAll = useCallback(async (opts?: { readonly preserveStoreError?: boolean }) => {
    setBusy(true)
    setErrorMsg(null)
    if (!opts?.preserveStoreError) {
      clearError(activeSessionId)
    }
    try {
      const nextStatus = await transport.getStatus()
      setStatus(nextStatus)
      if (nextStatus.connected) {
        const listed = await transport.listSessions()
        updateSessions(listed.sessions)
      }
    } catch (error) {
      const storeErr = toStoreError(error, activeSessionId)
      setErrorMsg(storeErr.message)
      setError(storeErr)
    } finally {
      setBusy(false)
    }
  }, [activeSessionId, clearError, setError, setStatus, transport, updateSessions])

  useEffect(() => {
    if (props.initialStatus) return
    // Preserve errors propagated from CloudHandoffHeaderAction when drawer opens on failure.
    void refreshAll({ preserveStoreError: true })
  }, [props.initialStatus, refreshAll])

  // Auto-pull ?handoffSession=<id> on both Cloud-Web and Desktop (via xworkmate:// deep link).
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
            ? `已自动载入云端会话 ${res.sessionId} (rev ${res.revision})${matHint ? ` · ${matHint}` : ''}`
            : `Auto-loaded cloud session ${res.sessionId} (rev ${res.revision})${matHint ? ` · ${matHint}` : ''}`)
        }
      })
      .catch((error: unknown) => {
        handledUrlHandoffSessions.delete(handoffParam)
        if (!cancelled) {
          const storeErr = toStoreError(error, handoffParam)
          setError(storeErr)
          setErrorMsg(storeErr.message)
        }
      })
    return () => {
      cancelled = true
    }
  }, [handoffParam, isZh, props.initialStatus, props.onSessionsMutated, setError, transport, upsertRecord])

  const handleHandoff = useCallback(async (strategy: HandoffMergeStrategy = 'fail') => {
    if (!activeSessionId) {
      setErrorMsg(isZh ? '请先打开一个会话再执行云端接力。' : 'Open a session before starting cloud handoff.')
      return
    }
    setBusy(true)
    setErrorMsg(null)
    setConflictRevision(null)
    setNotice(null)
    setWarningNotice(null)
    clearError(activeSessionId)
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
      if (pushed.workspaceSyncWarning) {
        setWarningNotice(pushed.workspaceSyncWarning)
      }
      upsertRecord(pushed.record)
      if (pushed.mergedFromCloud || pushed.materialized?.action === 'appended' || pushed.materialized?.action === 'created') {
        props.onSessionsMutated?.()
      }
      const listed = await transport.listSessions().catch(() => null)
      if (listed) updateSessions(listed.sessions)
    } catch (error) {
      const storeErr = toStoreError(error, activeSessionId)
      if (storeErr.conflictRevision !== undefined) {
        setConflictRevision(storeErr.conflictRevision)
      }
      setError(storeErr)
      setErrorMsg(storeErr.message)
    } finally {
      setBusy(false)
    }
  }, [activeSessionId, clearError, isZh, props.onSessionsMutated, setError, transport, updateSessions, upsertRecord])

  const handlePullLatest = useCallback(async (targetId: string) => {
    setBusy(true)
    setErrorMsg(null)
    setNotice(null)
    setWarningNotice(null)
    clearError(targetId)
    try {
      const pulled = await transport.pull({ sessionId: targetId, hydrateLocal: true })
      setLastPulled(pulled)
      const matHint = formatMaterializationHint(pulled.materialized, isZh)
      setNotice(isZh
        ? `已拉取云端最新 (rev ${pulled.revision}，新增 ${pulled.events.length} 条事件)${matHint ? ` · ${matHint}` : ''}`
        : `Pulled latest from cloud (rev ${pulled.revision}, ${pulled.events.length} new events)${matHint ? ` · ${matHint}` : ''}`)
      upsertRecord(pulled.record)
      props.onSessionsMutated?.()
    } catch (error) {
      const storeErr = toStoreError(error, targetId)
      setError(storeErr)
      setErrorMsg(storeErr.message)
    } finally {
      setBusy(false)
    }
  }, [clearError, isZh, props.onSessionsMutated, setError, transport, upsertRecord])

  const handleResumeLocal = useCallback(async (targetId: string) => {
    setBusy(true)
    setErrorMsg(null)
    setNotice(null)
    setWarningNotice(null)
    clearError(targetId)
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
      const storeErr = toStoreError(error, targetId)
      setError(storeErr)
      setErrorMsg(storeErr.message)
    } finally {
      setBusy(false)
    }
  }, [clearError, isZh, props.onSessionsMutated, setError, transport, upsertRecord])

  const handleOpenInLocalApp = useCallback((targetId: string) => {
    setErrorMsg(null)
    setNotice(null)
    setDesktopFallback(null)
    try {
      const desktopUrl = buildDesktopHandoffUrl(targetId, effectiveConfig.desktopAppScheme)
      cancelLaunchRef.current?.()
      cancelLaunchRef.current = triggerDesktopProtocolLaunch(desktopUrl, () => {
        setDesktopFallback({ sessionId: targetId, desktopUrl })
      })
      setNotice(isZh
        ? `正在尝试唤起本地 XWorkmate App (${targetId})...`
        : `Attempting to open local XWorkmate App (${targetId})...`)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setErrorMsg(msg)
    }
  }, [effectiveConfig.desktopAppScheme, isZh])

  const handleRelaySubmit = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeSessionId || !relayInput.trim()) return
    setBusy(true)
    setErrorMsg(null)
    clearError(activeSessionId)
    try {
      const res = await transport.relay({ sessionId: activeSessionId, content: relayInput })
      setRelayInput('')
      setNotice(isZh
        ? `已发送云端接力回合 (rev ${res.record.revision}, seq ${res.appendedSeq})`
        : `Sent cloud relay turn (rev ${res.record.revision}, seq ${res.appendedSeq})`)
      upsertRecord(res.record)
    } catch (error) {
      const storeErr = toStoreError(error, activeSessionId)
      setError(storeErr)
      setErrorMsg(storeErr.message)
    } finally {
      setBusy(false)
    }
  }, [activeSessionId, clearError, isZh, relayInput, setError, transport, upsertRecord])

  const cloudUrl = activeRecord?.cloudUrl
    ?? `${(status.cloudBaseUrl || DEFAULT_CLOUD_URL).replace(/\/+$/, '')}/?handoffSession=${encodeURIComponent(activeSessionId ?? '')}`

  const safeDesktopUrl = (() => {
    if (!activeSessionId || !allowOpenInLocalApp) return null
    try {
      return buildDesktopHandoffUrl(activeSessionId, effectiveConfig.desktopAppScheme)
    } catch {
      return null
    }
  })()

  return (
    <section
      data-testid="cloud-handoff-panel"
      data-edition={status.edition}
      data-default-mode={effectiveConfig.defaultMode}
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
          <h3 style={{ margin: 0, fontSize: 15 }}>
            {isPullFirst
              ? (isZh ? '云端同步 (Cloud Sync)' : 'Cloud Sync')
              : (isZh ? '云端接力 (Cloud Handoff)' : 'Cloud Handoff')}
          </h3>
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

      {displayedError ? (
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
            <span>{displayedError}</span>
            <button
              type="button"
              aria-label={isZh ? '关闭错误提示' : 'Dismiss error'}
              onClick={() => {
                setErrorMsg(null)
                setConflictRevision(null)
                clearError(activeSessionId)
              }}
              style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12, padding: 0 }}
            >
              ×
            </button>
          </div>
          {displayedConflictRevision !== null && allowPushToCloud ? (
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

      {warningNotice ? (
        <div
          data-testid="cloud-handoff-warning"
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            backgroundColor: 'rgba(217, 119, 6, 0.12)',
            color: '#b45309',
            fontSize: 12,
          }}
        >
          {warningNotice}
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

      {desktopFallback ? (
        <div
          data-testid="cloud-handoff-desktop-fallback"
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            border: '1px solid rgba(59, 130, 246, 0.35)',
            backgroundColor: 'rgba(59, 130, 246, 0.08)',
            fontSize: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontWeight: 600 }}>
            {isZh
              ? '未检测到本地 XWorkmate Desktop 自动唤起'
              : 'Local XWorkmate Desktop App did not open automatically'}
          </div>
          <div style={{ opacity: 0.85 }}>
            {isZh
              ? '请确认已安装并启动桌面端，或复制下方零 Token 链接 / 会话 ID 在本地 App 中打开：'
              : 'Ensure XWorkmate Desktop is installed, or copy the zero-token link / session ID below:'}
          </div>
          <code style={{ fontSize: 11, wordBreak: 'break-all', padding: '4px 6px', borderRadius: 4, background: 'rgba(0,0,0,0.06)' }}>
            {desktopFallback.desktopUrl}
          </code>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button
              type="button"
              data-testid="cloud-handoff-copy-fallback-uri-btn"
              onClick={() => {
                void safeCopyText(desktopFallback.desktopUrl).then((ok) => {
                  if (ok) {
                    setNotice(isZh ? '已复制本地 App 零 Token 链接' : 'Copied zero-token Desktop App link')
                  }
                })
              }}
              style={{ fontSize: 11 }}
            >
              {isZh ? '复制 xworkmate:// 链接' : 'Copy xworkmate:// Link'}
            </button>
            <button
              type="button"
              data-testid="cloud-handoff-copy-fallback-id-btn"
              onClick={() => {
                void safeCopyText(desktopFallback.sessionId).then((ok) => {
                  if (ok) {
                    setNotice(isZh ? '已复制会话 ID' : 'Copied session ID')
                  }
                })
              }}
              style={{ fontSize: 11 }}
            >
              {isZh ? '复制会话 ID' : 'Copy Session ID'}
            </button>
          </div>
        </div>
      ) : null}

      <div style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ fontWeight: 600 }}>
          {isZh ? '当前会话：' : 'Session: '}{activeSessionId ?? (isZh ? '未选中' : 'None')}
        </div>
        <div style={{ fontSize: 12, opacity: 0.8 }}>
          {isZh ? '模式：' : 'Mode: '}
          {isPullFirst
            ? (isZh ? '云端工作台 (cloud-web)' : 'Cloud Workbench (cloud-web)')
            : isRelaying
              ? (isZh ? '云端接力 (cloud-relay)' : 'Cloud relay (cloud-relay)')
              : (isZh ? '本地执行 (local)' : 'Local (local)')}
          {activeRecord ? ` · rev ${activeRecord.revision} · seq ${activeRecord.lastSeq}` : ''}
        </div>

        <div
          data-testid="cloud-handoff-target-modes"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 11 }}
        >
          <span
            data-testid="cloud-handoff-target-relay-chip"
            style={{
              padding: '2px 8px',
              borderRadius: 999,
              border: '1px solid rgba(22, 163, 74, 0.45)',
              backgroundColor: 'rgba(22, 163, 74, 0.1)',
              color: '#15803d',
              fontWeight: 500,
            }}
          >
            {isPullFirst
              ? (isZh ? '单会话云端同步 (Cloud Relay)' : 'Single-Session Cloud Sync')
              : (isZh ? '单会话云端接力 (Cloud Relay)' : 'Single-Session Cloud Relay')}
          </span>
          <button
            type="button"
            disabled
            aria-disabled="true"
            data-testid="cloud-handoff-agent-teams-badge"
            title={isZh
              ? `预留模式：将对接 ${capabilities.agentTeams.pluginId} 多智能体协同编排（${capabilities.agentTeams.status}）`
              : `Reserved target mode for ${capabilities.agentTeams.pluginId} multi-agent orchestration (${capabilities.agentTeams.status})`}
            style={{
              padding: '2px 8px',
              borderRadius: 999,
              border: '1px dashed rgba(128, 128, 128, 0.45)',
              backgroundColor: 'transparent',
              color: 'inherit',
              opacity: 0.65,
              cursor: 'not-allowed',
              fontSize: 11,
            }}
          >
            {isZh ? 'Cloud-Web Agent Teams (即将支持)' : 'Cloud-Web Agent Teams (Coming Soon)'}
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {isPullFirst ? (
            <>
              <button
                type="button"
                data-testid="cloud-handoff-pull-latest-btn"
                disabled={busy || !activeSessionId || !status.connected}
                onClick={() => activeSessionId && void handlePullLatest(activeSessionId)}
              >
                {isZh ? '拉取云端最新' : 'Pull Latest from Cloud'}
              </button>
              {allowOpenInLocalApp && activeSessionId && safeDesktopUrl ? (
                <>
                  <button
                    type="button"
                    data-testid="cloud-handoff-open-desktop-btn"
                    onClick={() => handleOpenInLocalApp(activeSessionId)}
                  >
                    {isZh ? '在本地 App 打开' : 'Open in Local App'}
                  </button>
                  <button
                    type="button"
                    data-testid="cloud-handoff-copy-desktop-link-btn"
                    onClick={() => {
                      void safeCopyText(safeDesktopUrl).then((ok) => {
                        if (ok) setNotice(isZh ? '已复制零 Token 本地 App 链接' : 'Copied zero-token Desktop App link')
                      })
                    }}
                  >
                    {isZh ? '复制本地链接' : 'Copy App Link'}
                  </button>
                </>
              ) : null}
            </>
          ) : (
            <>
              {allowPushToCloud ? (
                <button
                  type="button"
                  disabled={busy || !activeSessionId || !status.connected}
                  onClick={() => handleHandoff('fail')}
                >
                  {isZh ? '一键同步并切云端接力' : 'Sync & Switch to Cloud Relay'}
                </button>
              ) : null}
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
            </>
          )}
        </div>

        {allowPushToCloud && activeSessionId && isRelaying ? (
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
          {isPullFirst
            ? (isZh ? `云端会话列表 (${sessions.length})` : `Cloud Sessions (${sessions.length})`)
            : (isZh ? `云端接力会话列表 (${sessions.length})` : `Cloud Relay Sessions (${sessions.length})`)}
        </strong>
        <button type="button" disabled={busy} onClick={() => void refreshAll()} style={{ fontSize: 12 }}>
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
                {isPullFirst ? (
                  <>
                    <button
                      type="button"
                      disabled={busy || !status.connected}
                      onClick={() => void handlePullLatest(item.sessionId)}
                      style={{ fontSize: 11 }}
                    >
                      {isZh ? '拉取最新' : 'Pull Latest'}
                    </button>
                    {allowOpenInLocalApp ? (
                      <button
                        type="button"
                        onClick={() => handleOpenInLocalApp(item.sessionId)}
                        style={{ fontSize: 11 }}
                      >
                        {isZh ? '在本地 App 打开' : 'Open in Local App'}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy || !status.connected}
                      onClick={() => void handleResumeLocal(item.sessionId)}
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
                  </>
                )}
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

export function CloudHandoffFooterButton({
  onOpen,
  onOpenDrawer,
  onSessionsMutated,
  store = defaultHandoffStore,
  initialStatus,
  locale,
}: {
  readonly onOpen: () => void
  readonly onOpenDrawer?: (sessionId?: string) => void
  readonly onSessionsMutated?: () => void
  readonly store?: HandoffStore
  readonly initialStatus?: HandoffStatusPayload
  readonly locale?: LocaleServiceLike
}) {
  const isZh = useIsZh(locale)
  const [transport] = useState<CloudHandoffClientTransport>(() => createHttpCloudHandoffTransport())
  const { status } = useHandoffStatus(transport, initialStatus, store)
  const label = getEditionTabLabel(status, isZh)

  // Bootstrap URL ?handoffSession=<id> auto-hydration even when the rightbar drawer is closed.
  useEffect(() => {
    if (initialStatus) return
    void maybeAutoHydrateFromUrl({
      transport,
      store,
      onOpenDrawer,
      onSessionsMutated,
    })
  }, [initialStatus, onOpenDrawer, onSessionsMutated, store, transport])

  return (
    <button
      type="button"
      data-testid="cloud-handoff-footer-action"
      data-edition={status.edition}
      onClick={onOpen}
      title={isZh ? `打开${label}面板` : `Open ${label} panel`}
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
      <span>{label}</span>
    </button>
  )
}

function CloudHandoffTabTitle({
  store = defaultHandoffStore,
  locale,
}: {
  readonly store?: HandoffStore
  readonly locale?: LocaleServiceLike
}) {
  const isZh = useIsZh(locale)
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
  return <span>☁️ {getEditionTabLabel(snapshot.status, isZh)}</span>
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
      title: () => getEditionTabLabel(defaultHandoffStore.getSnapshot().status, isZhNow()),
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
      () => <CloudHandoffTabTitle locale={getLocale()} />,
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

export { buildDesktopHandoffUrl } from './handoff-url.js'
