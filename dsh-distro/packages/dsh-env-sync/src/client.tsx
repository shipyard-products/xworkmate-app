import { useCallback, useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  DEFAULT_FEATURE_FLAG_KEY,
  type EnvDiffResponse,
  type EnvDiffResult,
  type EnvInventoryV1,
  type EnvPushResponse,
  type EnvSyncStatusPayload,
} from './types.js'

export const ENV_SYNC_TAB_ID = '@ai-workspace-lab/dsh-env-sync'
export const ENV_SYNC_TAB_KEY = 'env-sync'

export interface EnvSyncClientTransport {
  getStatus(): Promise<EnvSyncStatusPayload>
  scan(): Promise<EnvInventoryV1>
  push(inventory?: EnvInventoryV1): Promise<EnvPushResponse>
  getDiff(): Promise<EnvDiffResponse>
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
  let parsed: (T & { error?: string; errorCode?: string }) | undefined
  if (text.trim()) {
    try {
      parsed = JSON.parse(text) as T & { error?: string; errorCode?: string }
    } catch {
      throw new Error(`Invalid JSON from host (HTTP ${response.status})`)
    }
  }
  if (!response.ok) {
    const err = new Error(parsed?.error || `Request failed (HTTP ${response.status})`) as Error & {
      statusCode?: number
      errorCode?: string
    }
    err.statusCode = response.status
    err.errorCode = parsed?.errorCode
    throw err
  }
  return (parsed ?? {}) as T
}

export function createHttpEnvSyncTransport(): EnvSyncClientTransport {
  return {
    async getStatus() {
      const data = await requestJson<{ status: EnvSyncStatusPayload }>('/api/env-sync/status', {
        method: 'GET',
      })
      return data.status
    },
    async scan() {
      const data = await requestJson<{ inventory: EnvInventoryV1 }>('/api/env-sync/scan', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      return data.inventory
    },
    async push(inventory) {
      return requestJson<EnvPushResponse>('/api/env-sync/push', {
        method: 'POST',
        body: JSON.stringify(inventory ? { inventory } : {}),
      })
    },
    async getDiff() {
      return requestJson<EnvDiffResponse>('/api/env-sync/diff', { method: 'GET' })
    },
  }
}

export const INITIAL_ENV_SYNC_STATUS: EnvSyncStatusPayload = {
  edition: 'desktop',
  enabled: false,
  featureFlagKey: DEFAULT_FEATURE_FLAG_KEY,
  connected: false,
  tenantId: null,
  accountId: null,
  bridgeEndpointHost: null,
  miseDir: null,
  lastScanAt: null,
  lastPushAt: null,
  lastSnapshotId: null,
}

export interface EnvSyncPanelProps {
  readonly transport?: EnvSyncClientTransport
  readonly initialStatus?: EnvSyncStatusPayload
  readonly initialDiff?: EnvDiffResult | null
  readonly initialInventory?: EnvInventoryV1 | null
}

function StatusBadge({
  label,
  tone,
}: {
  readonly label: string
  readonly tone: 'ok' | 'warn' | 'muted' | 'danger'
}) {
  const color =
    tone === 'ok'
      ? '#16a34a'
      : tone === 'warn'
        ? '#d97706'
        : tone === 'danger'
          ? '#dc2626'
          : '#6b7280'
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        color,
        padding: '2px 6px',
        borderRadius: 4,
        border: `1px solid ${color}40`,
      }}
    >
      {label}
    </span>
  )
}

export function EnvSyncComparisonTable({ diff }: { readonly diff: EnvDiffResult }) {
  const missingOnCloudSecrets = diff.secretRefs.onlyDesktop.filter((s) => s.configured)
  const missingSecretKeys = [
    ...missingOnCloudSecrets,
    ...diff.secretRefs.changed.filter((c) => c.desktop.configured && !c.cloudWeb.configured).map((c) => c.desktop),
    ...diff.secretRefs.onlyCloudWeb.filter((s) => !s.configured),
  ]

  return (
    <div data-testid="env-sync-diff-view" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* OS Comparison */}
      <div
        data-testid="env-sync-os-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>Operating System</strong>
          <StatusBadge
            label={diff.inSync ? 'In Sync' : 'Drift Detected'}
            tone={diff.inSync ? 'ok' : 'warn'}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 6, fontSize: 12 }}>
          <div>
            <div style={{ opacity: 0.65 }}>Local Desktop</div>
            <code>{diff.os.desktop ?? (diff.hasDesktop ? diff.desktop?.platform : 'Not pushed')}</code>
          </div>
          <div>
            <div style={{ opacity: 0.65 }}>Cloud-Web</div>
            <code>{diff.os.cloudWeb ?? (diff.hasCloudWeb ? diff.cloudWeb?.platform : 'Not pushed')}</code>
          </div>
        </div>
      </div>

      {/* CLI Tools */}
      <div
        data-testid="env-sync-tools-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          CLI Versions ({diff.tools.matching.length} matching · {diff.tools.changed.length} changed ·{' '}
          {diff.tools.onlyDesktop.length} desktop-only · {diff.tools.onlyCloudWeb.length} cloud-only)
        </strong>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {diff.tools.changed.map((t) => (
            <li key={`tool-chg-${t.id}`}>
              <code>{t.id}</code>: Local <code>{t.desktop.version}</code> ⇄ Cloud{' '}
              <code>{t.cloudWeb.version}</code>
            </li>
          ))}
          {diff.tools.onlyDesktop.map((t) => (
            <li key={`tool-d-${t.id}`}>
              <code>{t.id}</code>: Local <code>{t.version}</code> ⇄ Cloud <em>missing</em>
            </li>
          ))}
          {diff.tools.onlyCloudWeb.map((t) => (
            <li key={`tool-c-${t.id}`}>
              <code>{t.id}</code>: Local <em>missing</em> ⇄ Cloud <code>{t.version}</code>
            </li>
          ))}
          {diff.tools.matching.map((t) => (
            <li key={`tool-m-${t.id}`} style={{ opacity: 0.75 }}>
              <code>{t.id}</code>: <code>{t.version}</code> (matching)
            </li>
          ))}
        </ul>
      </div>

      {/* Skills */}
      <div
        data-testid="env-sync-skills-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          Skills ({diff.skills.matching.length} matching · {diff.skills.changed.length} changed ·{' '}
          {diff.skills.onlyDesktop.length} desktop-only · {diff.skills.onlyCloudWeb.length} cloud-only)
        </strong>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {diff.skills.changed.map((s) => (
            <li key={`skill-chg-${s.id}`}>
              <code>{s.id}</code>: Local <code>{s.desktop.sha256?.slice(0, 8) ?? s.desktop.version ?? '—'}</code> ⇄
              Cloud <code>{s.cloudWeb.sha256?.slice(0, 8) ?? s.cloudWeb.version ?? '—'}</code>
            </li>
          ))}
          {diff.skills.onlyDesktop.map((s) => (
            <li key={`skill-d-${s.id}`}>
              <code>{s.id}</code> (desktop only · {s.source ?? 'local'})
            </li>
          ))}
          {diff.skills.onlyCloudWeb.map((s) => (
            <li key={`skill-c-${s.id}`}>
              <code>{s.id}</code> (cloud only · {s.source ?? 'cloud-web'})
            </li>
          ))}
          {diff.skills.matching.map((s) => (
            <li key={`skill-m-${s.id}`} style={{ opacity: 0.75 }}>
              <code>{s.id}</code> (matching)
            </li>
          ))}
        </ul>
      </div>

      {/* Workspaces */}
      <div
        data-testid="env-sync-workspaces-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          Workspaces ({diff.workspaces.matching.length} matching · {diff.workspaces.changed.length} changed ·{' '}
          {diff.workspaces.onlyDesktop.length} desktop-only · {diff.workspaces.onlyCloudWeb.length} cloud-only)
        </strong>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {diff.workspaces.changed.map((w) => (
            <li key={`ws-chg-${w.id}`}>
              <code>{w.id}</code>: <code>{w.desktop.logicalPath}</code> ⇄ <code>{w.cloudWeb.logicalPath}</code>
            </li>
          ))}
          {diff.workspaces.onlyDesktop.map((w) => (
            <li key={`ws-d-${w.id}`}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> (desktop only)
            </li>
          ))}
          {diff.workspaces.onlyCloudWeb.map((w) => (
            <li key={`ws-c-${w.id}`}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> (cloud only)
            </li>
          ))}
          {diff.workspaces.matching.map((w) => (
            <li key={`ws-m-${w.id}`} style={{ opacity: 0.75 }}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> (matching)
            </li>
          ))}
        </ul>
      </div>

      {/* Secret Key Presence Refs (boolean only — NEVER raw values) */}
      <div
        data-testid="env-sync-secrets-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>Secret Key Refs (Presence Only)</strong>
          <StatusBadge
            label={missingSecretKeys.length === 0 ? 'All Present' : `${missingSecretKeys.length} Missing`}
            tone={missingSecretKeys.length === 0 ? 'ok' : 'danger'}
          />
        </div>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {diff.secretRefs.changed.map((ref) => (
            <li key={`sec-chg-${ref.key}`}>
              <code>{ref.key}</code>: Local {ref.desktop.configured ? 'configured' : 'missing'} ⇄ Cloud{' '}
              {ref.cloudWeb.configured ? 'configured' : 'missing'}
            </li>
          ))}
          {diff.secretRefs.onlyDesktop.map((ref) => (
            <li key={`sec-d-${ref.key}`}>
              <code>{ref.key}</code>: Local {ref.configured ? 'configured' : 'missing'} ⇄ Cloud missing
            </li>
          ))}
          {diff.secretRefs.onlyCloudWeb.map((ref) => (
            <li key={`sec-c-${ref.key}`}>
              <code>{ref.key}</code>: Local missing ⇄ Cloud {ref.configured ? 'configured' : 'missing'}
            </li>
          ))}
          {diff.secretRefs.matching.map((ref) => (
            <li key={`sec-m-${ref.key}`} style={{ opacity: 0.75 }}>
              <code>{ref.key}</code>: {ref.configured ? 'configured' : 'missing'} (both)
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

export function EnvSyncPanel(props: EnvSyncPanelProps) {
  const [transport] = useState<EnvSyncClientTransport>(
    () => props.transport ?? createHttpEnvSyncTransport(),
  )
  const [status, setStatus] = useState<EnvSyncStatusPayload>(
    () => props.initialStatus ?? INITIAL_ENV_SYNC_STATUS,
  )
  const [inventory, setInventory] = useState<EnvInventoryV1 | null>(
    () => props.initialInventory ?? null,
  )
  const [diff, setDiff] = useState<EnvDiffResult | null>(
    () => props.initialDiff ?? null,
  )
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const refreshStatus = useCallback(async () => {
    const next = await transport.getStatus()
    setStatus(next)
    return next
  }, [transport])

  useEffect(() => {
    if (props.initialStatus) return
    let cancelled = false
    void refreshStatus().catch((err) => {
      if (cancelled) return
      setErrorMessage(err instanceof Error ? err.message : String(err))
    })
    return () => {
      cancelled = true
    }
  }, [props.initialStatus, refreshStatus])

  const handleScan = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const scanned = await transport.scan()
      setInventory(scanned)
      await refreshStatus()
      setNotice(`Scanned ${scanned.tools.length} CLIs, ${scanned.skills.length} skills, ${scanned.workspaces.length} workspaces`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePushAndDiff = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const pushed = await transport.push(inventory ?? undefined)
      const diffRes = await transport.getDiff()
      setDiff(diffRes.diff)
      await refreshStatus()
      setNotice(`Pushed snapshot ${pushed.snapshotId}`)
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshDiff = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const diffRes = await transport.getDiff()
      setDiff(diffRes.diff)
      await refreshStatus()
      setNotice('Refreshed Local ⇄ Cloud-Web comparison')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      data-testid="env-sync-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12 }}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15 }}>Env Sync (Local ⇄ Cloud-Web)</h3>
          <div style={{ fontSize: 11, opacity: 0.75 }}>
            Edition: <code>{status.edition}</code> · Flag: <code>{status.featureFlagKey}</code>
            {status.tenantId ? ` · Tenant: ${status.tenantId}` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <StatusBadge
            label={status.enabled ? 'Enabled' : 'Disabled'}
            tone={status.enabled ? 'ok' : 'muted'}
          />
          <StatusBadge
            label={status.connected ? 'Connected' : 'Signed Out'}
            tone={status.connected ? 'ok' : 'muted'}
          />
        </div>
      </header>

      {!status.enabled ? (
        <div
          data-testid="env-sync-disabled-banner"
          style={{
            padding: 10,
            borderRadius: 6,
            border: '1px solid rgba(128,128,128,0.25)',
            fontSize: 12,
            opacity: 0.85,
          }}
        >
          Read-only environment sync is disabled. Enable feature flag{' '}
          <code>{status.featureFlagKey}</code> to scan, push, and compare Desktop vs Cloud-Web environments.
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          style={{
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(220,38,38,0.12)',
            color: '#dc2626',
            fontSize: 12,
          }}
        >
          {errorMessage}
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          style={{
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(22,163,74,0.12)',
            color: '#16a34a',
            fontSize: 12,
          }}
        >
          {notice}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          data-testid="env-sync-scan-btn"
          disabled={busy || !status.enabled}
          onClick={handleScan}
        >
          Scan Local
        </button>
        <button
          type="button"
          data-testid="env-sync-push-btn"
          disabled={busy || !status.enabled || !status.connected}
          onClick={handlePushAndDiff}
        >
          Push &amp; Compare
        </button>
        <button
          type="button"
          data-testid="env-sync-diff-btn"
          disabled={busy || !status.enabled || !status.connected}
          onClick={handleRefreshDiff}
        >
          Refresh Diff
        </button>
      </div>

      {inventory ? (
        <div
          data-testid="env-sync-local-summary"
          style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.2)', fontSize: 12 }}
        >
          <strong>Latest Local Scan</strong> · {inventory.platform}/{inventory.arch} ({inventory.osVersion}) ·{' '}
          {inventory.tools.length} CLIs · {inventory.skills.length} skills ·{' '}
          {inventory.workspaces.length} workspaces ·{' '}
          {inventory.secretRefs.filter((r) => r.configured).length}/{inventory.secretRefs.length} secret refs configured
        </div>
      ) : null}

      {diff ? <EnvSyncComparisonTable diff={diff} /> : null}
    </section>
  )
}

function EnvSyncFooterButton({ onOpen }: { readonly onOpen: () => void }) {
  return (
    <button
      type="button"
      data-testid="env-sync-footer-action"
      onClick={onOpen}
      title="Open Env Sync (Local ⇄ Cloud-Web)"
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
      <span aria-hidden="true">⇄</span>
      <span>环境同步</span>
    </button>
  )
}

function EnvSyncConnectorOption() {
  const [open, setOpen] = useState(false)
  return (
    <details
      className="xw-connector-option"
      name="xworkmate-connectors"
      data-xw-env-sync-connector
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        Env Sync (Local ⇄ Cloud-Web) <span>环境对比</span>
      </summary>
      {open && <EnvSyncPanel />}
    </details>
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

  const registerTabType = (tabs: SidebarRightTabsLike) =>
    tabs.register({
      id: ENV_SYNC_TAB_ID,
      kind: ENV_SYNC_TAB_KEY,
      multiple: false,
      priority: 'extension',
      title: () => '环境同步',
    })

  const immediateTabs = getOptional<SidebarRightTabsLike>('sidebarRightTabs')
  if (immediateTabs && typeof immediateTabs.register === 'function') {
    const dispose = registerTabType(immediateTabs)
    ctx.effect?.(() => dispose, 'dsh-env-sync:tab-type')
  } else {
    const injectFn = (ctx as unknown as { inject?: (deps: string[], cb: (c: Context) => void) => void }).inject
    if (typeof injectFn === 'function') {
      injectFn.call(ctx, ['sidebarRightTabs'], (scopedCtx) => {
        const tabs = (scopedCtx as unknown as { sidebarRightTabs?: SidebarRightTabsLike }).sidebarRightTabs
        if (!tabs || typeof tabs.register !== 'function') return
        const dispose = registerTabType(tabs)
        scopedCtx.effect?.(() => dispose, 'dsh-env-sync:tab-type')
      })
    }
  }

  const openDrawer = () => {
    const sidebarRight = getOptional<SidebarRightLike>('sidebarRight')
    sidebarRight?.openTab?.(ENV_SYNC_TAB_KEY)
  }

  slots.inject('sidebar.right.pane.tab', () =>
    slots.register(
      { name: 'sidebar.right.pane.tab', key: ENV_SYNC_TAB_ID },
      () => <EnvSyncPanel />,
    ),
  )

  slots.inject('sidebar.right.pane.tab.title', () =>
    slots.register(
      { name: 'sidebar.right.pane.tab.title', key: ENV_SYNC_TAB_ID },
      () => <span>⇄ 环境同步</span>,
    ),
  )

  slots.inject('sidebar.footer.action', () =>
    slots.register(
      { name: 'sidebar.footer.action', id: 'env-sync', order: 28 },
      () => <EnvSyncFooterButton onOpen={openDrawer} />,
    ),
  )

  slots.inject('settings.connectors.option', () =>
    slots.register(
      { name: 'settings.connectors.option', id: 'env-sync', order: 25 },
      EnvSyncConnectorOption,
    ),
  )
}
