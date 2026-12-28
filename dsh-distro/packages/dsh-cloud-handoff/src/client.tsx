import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  DEFAULT_CLOUD_URL,
  type HandoffCloudSessionSummary,
  type HandoffPullResult,
  type HandoffPushResult,
  type HandoffRelayTurnResult,
  type HandoffSessionRecord,
  type HandoffStatusPayload,
} from './types.js'

export const HANDOFF_TAB_KEY = 'cloud-handoff'

export interface CloudHandoffClientTransport {
  getStatus(): Promise<HandoffStatusPayload>
  listSessions(): Promise<{ tenantId: string | null; sessions: HandoffCloudSessionSummary[] }>
  handoff(input: { sessionId: string; force?: boolean; workspaceDir?: string }): Promise<HandoffPushResult>
  resumeLocal(input: { sessionId: string; afterSeq?: number; full?: boolean; workspaceDir?: string }): Promise<HandoffPullResult>
  pull(input: { sessionId: string; afterSeq?: number; full?: boolean }): Promise<HandoffPullResult>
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
  readonly onOpenDrawer?: () => void
}

export function CloudHandoffHeaderAction(props: CloudHandoffHeaderActionProps) {
  const [transport] = useState<CloudHandoffClientTransport>(
    () => props.transport ?? createHttpCloudHandoffTransport(),
  )
  const [status, setStatus] = useState<HandoffStatusPayload>(
    () => props.initialStatus ?? INITIAL_HANDOFF_STATUS,
  )
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (props.initialStatus) return
    let cancelled = false
    void transport.getStatus()
      .then((next) => {
        if (!cancelled) setStatus(next)
      })
      .catch(() => {
        // Keep header quiet if host route is temporarily unavailable.
      })
    return () => {
      cancelled = true
    }
  }, [props.initialStatus, transport])

  const record = findLocalRecord(status, props.sessionId)
  const isRelaying = record?.mode === 'cloud-relay'

  const handleClick = useCallback(async () => {
    if (!props.sessionId) {
      props.onOpenDrawer?.()
      return
    }
    if (isRelaying) {
      props.onOpenDrawer?.()
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const pushed = await transport.handoff({ sessionId: props.sessionId })
      setStatus((prev) => ({
        ...prev,
        activeRelayCount: prev.sessions.some((s) => s.sessionId === pushed.record.sessionId && s.mode === 'cloud-relay')
          ? prev.activeRelayCount
          : prev.activeRelayCount + 1,
        sessions: [
          pushed.record,
          ...prev.sessions.filter((s) => s.sessionId !== pushed.record.sessionId),
        ],
      }))
      setNotice(`rev ${pushed.record.revision}`)
      props.onOpenDrawer?.()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '同步失败')
    } finally {
      setBusy(false)
    }
  }, [isRelaying, props, transport])

  return (
    <button
      type="button"
      data-testid="cloud-handoff-header-action"
      onClick={handleClick}
      disabled={busy}
      title={
        isRelaying
          ? `已在云端接力中 (rev ${record?.revision ?? 0})，点击打开接力面板`
          : '一键同步当前会话到 https://xworkmate-cloud.svc.plus 并切换为云端接力模式'
      }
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
      }}
    >
      <span aria-hidden="true">☁️</span>
      <span>
        {busy
          ? '同步中...'
          : isRelaying
            ? `云端接力中 · rev ${record?.revision ?? 0}`
            : notice
              ? `同步: ${notice}`
              : '同步到云端'}
      </span>
    </button>
  )
}

export interface CloudHandoffEnvironmentRowProps {
  readonly sessionId?: string
  readonly transport?: CloudHandoffClientTransport
  readonly initialStatus?: HandoffStatusPayload
}

export function CloudHandoffEnvironmentRow(props: CloudHandoffEnvironmentRowProps) {
  const [transport] = useState<CloudHandoffClientTransport>(
    () => props.transport ?? createHttpCloudHandoffTransport(),
  )
  const [status, setStatus] = useState<HandoffStatusPayload>(
    () => props.initialStatus ?? INITIAL_HANDOFF_STATUS,
  )
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    if (props.initialStatus) return
    let cancelled = false
    void transport.getStatus()
      .then((next) => {
        if (!cancelled) setStatus(next)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [props.initialStatus, transport])

  const record = findLocalRecord(status, props.sessionId)
  const isRelaying = record?.mode === 'cloud-relay'
  const cloudHost = status.bridgeEndpointHost || 'xworkmate-cloud.svc.plus'

  const handleToggle = useCallback(async () => {
    if (!props.sessionId) return
    setBusy(true)
    setErrorMsg(null)
    try {
      if (isRelaying) {
        const pulled = await transport.resumeLocal({ sessionId: props.sessionId })
        setStatus((prev) => ({
          ...prev,
          sessions: [
            pulled.record,
            ...prev.sessions.filter((s) => s.sessionId !== pulled.record.sessionId),
          ],
        }))
      } else {
        const pushed = await transport.handoff({ sessionId: props.sessionId })
        setStatus((prev) => ({
          ...prev,
          sessions: [
            pushed.record,
            ...prev.sessions.filter((s) => s.sessionId !== pushed.record.sessionId),
          ],
        }))
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [isRelaying, props.sessionId, transport])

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
          {isRelaying ? `云端接力 (${cloudHost})` : '本地执行'}
        </span>
        <span style={{ opacity: 0.7 }}>
          {record ? `rev ${record.revision} · seq ${record.lastSeq}` : '未同步'}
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
        {busy ? '切换中...' : isRelaying ? '切回本地' : '切云端接力'}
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

export function CloudHandoffPanel(props: CloudHandoffPanelProps) {
  const [transport] = useState<CloudHandoffClientTransport>(
    () => props.transport ?? createHttpCloudHandoffTransport(),
  )
  const [status, setStatus] = useState<HandoffStatusPayload>(
    () => props.initialStatus ?? INITIAL_HANDOFF_STATUS,
  )
  const [sessions, setSessions] = useState<HandoffCloudSessionSummary[]>(
    () => [...(props.initialSessions ?? [])],
  )
  const [handoffParam] = useState<string | null>(
    () => props.initialHandoffParam ?? readUrlHandoffSession(),
  )
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [conflictRevision, setConflictRevision] = useState<number | null>(null)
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
        setSessions(listed.sessions)
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [transport])

  useEffect(() => {
    if (props.initialStatus) return
    void refreshAll()
  }, [props.initialStatus, refreshAll])

  // On cloud-web, auto-pull ?handoffSession=<id> so handed-off context loads immediately.
  useEffect(() => {
    if (props.initialStatus || !handoffParam) return
    let cancelled = false
    void transport.pull({ sessionId: handoffParam, full: true })
      .then((res) => {
        if (!cancelled) {
          setLastPulled(res)
          setNotice(`已自动载入云端接力会话 ${res.sessionId} (rev ${res.revision})`)
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorMsg(error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [handoffParam, props.initialStatus, transport])

  const handleHandoff = useCallback(async (force = false) => {
    if (!activeSessionId) {
      setErrorMsg('请先打开一个会话再执行云端接力。')
      return
    }
    setBusy(true)
    setErrorMsg(null)
    setConflictRevision(null)
    setNotice(null)
    try {
      const pushed = await transport.handoff({ sessionId: activeSessionId, force })
      setNotice(`已同步并切换为云端接力 (rev ${pushed.record.revision}, seq ${pushed.record.lastSeq})`)
      setStatus((prev) => ({
        ...prev,
        sessions: [
          pushed.record,
          ...prev.sessions.filter((s) => s.sessionId !== pushed.record.sessionId),
        ],
      }))
      const listed = await transport.listSessions().catch(() => null)
      if (listed) setSessions(listed.sessions)
    } catch (error) {
      const err = error as Error & { errorCode?: string; statusCode?: number; details?: { serverRevision?: number } }
      if (err.statusCode === 409 || err.errorCode === 'sync_conflict') {
        setConflictRevision(typeof err.details?.serverRevision === 'number' ? err.details.serverRevision : -1)
      }
      setErrorMsg(err.message || String(error))
    } finally {
      setBusy(false)
    }
  }, [activeSessionId, transport])

  const handleResumeLocal = useCallback(async (targetId: string) => {
    setBusy(true)
    setErrorMsg(null)
    setNotice(null)
    try {
      const pulled = await transport.resumeLocal({ sessionId: targetId })
      setLastPulled(pulled)
      setNotice(`已拉回本地 (rev ${pulled.revision}，新增 ${pulled.events.length} 条事件)`)
      setStatus((prev) => ({
        ...prev,
        sessions: [
          pulled.record,
          ...prev.sessions.filter((s) => s.sessionId !== pulled.record.sessionId),
        ],
      }))
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [transport])

  const handleRelaySubmit = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeSessionId || !relayInput.trim()) return
    setBusy(true)
    setErrorMsg(null)
    try {
      const res = await transport.relay({ sessionId: activeSessionId, content: relayInput })
      setRelayInput('')
      setNotice(`已发送云端接力回合 (rev ${res.record.revision}, seq ${res.appendedSeq})`)
      setStatus((prev) => ({
        ...prev,
        sessions: [
          res.record,
          ...prev.sessions.filter((s) => s.sessionId !== res.record.sessionId),
        ],
      }))
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [activeSessionId, relayInput, transport])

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
          <h3 style={{ margin: 0, fontSize: 15 }}>云端接力 (Cloud Handoff)</h3>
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
          {status.connected ? '已连接' : '未登录'}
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
            <button
              type="button"
              disabled={busy}
              onClick={() => handleHandoff(true)}
              style={{ marginTop: 6, fontSize: 12 }}
            >
              强制覆盖云端版本
            </button>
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
          当前会话：{activeSessionId ?? '未选中'}
        </div>
        <div style={{ fontSize: 12, opacity: 0.8 }}>
          模式：{isRelaying ? '云端接力 (cloud-relay)' : '本地执行 (local)'}
          {activeRecord ? ` · rev ${activeRecord.revision} · seq ${activeRecord.lastSeq}` : ''}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            disabled={busy || !activeSessionId || !status.connected}
            onClick={() => handleHandoff(false)}
          >
            一键同步并切云端接力
          </button>
          {activeSessionId ? (
            <>
              <button
                type="button"
                disabled={busy || !status.connected}
                onClick={() => handleResumeLocal(activeSessionId)}
              >
                切回本地 / 拉取增量
              </button>
              <button
                type="button"
                onClick={() => {
                  void safeCopyText(cloudUrl).then((ok) => {
                    if (ok) setNotice('已复制零 Token 云端接力链接')
                  })
                }}
              >
                复制链接
              </button>
              <button type="button" onClick={() => safeOpenExternal(cloudUrl)}>
                在云端打开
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
              placeholder="原位向云端接力会话追加指令..."
              style={{ flex: 1, padding: '4px 8px', borderRadius: 6, border: '1px solid rgba(128,128,128,0.35)' }}
            />
            <button type="submit" disabled={busy || !relayInput.trim()}>
              发送
            </button>
          </form>
        ) : null}
      </div>

      {lastPulled ? (
        <div style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(59, 130, 246, 0.3)', fontSize: 12 }}>
          <div style={{ fontWeight: 600 }}>最近拉取：{lastPulled.sessionId} (rev {lastPulled.revision})</div>
          <div>事件数：{lastPulled.events.length}</div>
          {lastPulled.workspacePull ? (
            <div>
              工作区文件：下载 {lastPulled.workspacePull.downloaded.length}，未变 {lastPulled.workspacePull.unchanged.length}
            </div>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 13 }}>云端接力会话列表 ({sessions.length})</strong>
        <button type="button" disabled={busy} onClick={refreshAll} style={{ fontSize: 12 }}>
          刷新
        </button>
      </div>

      {sessions.length === 0 ? (
        <div style={{ fontSize: 12, opacity: 0.7 }}>暂无云端同步会话</div>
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
                  拉回本地
                </button>
                <button
                  type="button"
                  onClick={() => safeOpenExternal(item.cloudUrl)}
                  style={{ fontSize: 11 }}
                >
                  打开云端
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function CloudHandoffFooterButton({ onOpen }: { readonly onOpen: () => void }) {
  return (
    <button
      type="button"
      data-testid="cloud-handoff-footer-action"
      onClick={onOpen}
      title="打开云端接力面板"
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
      <span>云端接力</span>
    </button>
  )
}

export const inject = ['slots']

export function apply(ctx: Context): void {
  const slots = (ctx as unknown as { slots?: LooseSlots }).slots
  if (!slots) return

  const openHandoffDrawer = () => {
    try {
      const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
      const sidebarRight = typeof getter === 'function'
        ? getter.call(ctx, 'sidebarRight') as { openTab?: (key: string) => void } | undefined
        : undefined
      sidebarRight?.openTab?.(HANDOFF_TAB_KEY)
    } catch {
      // Optional sidebarRight service unavailable in minimal hosts.
    }
  }

  slots.inject('conversation.session.header.actions', () =>
    slots.register(
      { name: 'conversation.session.header.actions', id: 'cloud-handoff', order: 20 },
      (props: { sessionId?: string }) => (
        <CloudHandoffHeaderAction sessionId={props.sessionId} onOpenDrawer={openHandoffDrawer} />
      ),
    ),
  )

  slots.inject('conversation.session.panel.environment.row', () =>
    slots.register(
      { name: 'conversation.session.panel.environment.row', id: 'cloud-handoff-env', order: 20 },
      (props: { sessionId?: string }) => <CloudHandoffEnvironmentRow sessionId={props.sessionId} />,
    ),
  )

  slots.inject('sidebar.right.pane.tab', () =>
    slots.register(
      { name: 'sidebar.right.pane.tab', key: HANDOFF_TAB_KEY },
      (props: { sessionId?: string }) => <CloudHandoffPanel sessionId={props.sessionId} />,
    ),
  )

  slots.inject('sidebar.footer.action', () =>
    slots.register(
      { name: 'sidebar.footer.action', id: 'cloud-handoff', order: 25 },
      () => <CloudHandoffFooterButton onOpen={openHandoffDrawer} />,
    ),
  )
}
