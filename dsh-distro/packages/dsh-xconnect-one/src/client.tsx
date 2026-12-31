import { errorText, bindLocale, useChinese } from './locale.js'
import { useMemo, useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  DEFAULT_XCONNECT_CONTROLLER_URL,
  type XConnectOneDiagnoseResult,
  type XConnectOneStatus,
} from './types.js'

export interface XConnectOneClientTransport {
  getStatus(): Promise<XConnectOneStatus>
  setEnabled(enabled: boolean): Promise<XConnectOneStatus>
  configure(input: {
    readonly controllerUrl?: string
    readonly gatewayUrl?: string
  }): Promise<XConnectOneStatus>
  diagnose(): Promise<{
    readonly result: XConnectOneDiagnoseResult
    readonly status: XConnectOneStatus
  }>
}

async function requestRoute<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  })
  const text = await response.text()
  const parsed = JSON.parse(text || '{}') as T & { error?: string }
  if (!response.ok) {
    throw new Error(parsed.error || `Request failed (HTTP ${response.status})`)
  }
  return parsed
}

export function createHttpXConnectOneTransport(): XConnectOneClientTransport {
  return {
    async getStatus() {
      const data = await requestRoute<{ status: XConnectOneStatus }>(
        '/plugins/xconnect-one/status',
        { method: 'GET' },
      )
      return data.status
    },
    async setEnabled(enabled: boolean) {
      const data = await requestRoute<{ status: XConnectOneStatus }>(
        '/plugins/xconnect-one/toggle',
        { method: 'POST', body: JSON.stringify({ enabled }) },
      )
      return data.status
    },
    async configure(input) {
      const data = await requestRoute<{ status: XConnectOneStatus }>(
        '/plugins/xconnect-one/configure',
        { method: 'POST', body: JSON.stringify(input) },
      )
      return data.status
    },
    async diagnose() {
      return requestRoute<{
        readonly result: XConnectOneDiagnoseResult
        readonly status: XConnectOneStatus
      }>('/plugins/xconnect-one/diagnose', { method: 'POST', body: '{}' })
    },
  }
}

export interface XConnectOneSettingsPanelProps {
  readonly transport?: XConnectOneClientTransport
  readonly initialStatus?: XConnectOneStatus
}

export function XConnectOneSettingsPanel({
  transport,
  initialStatus,
}: XConnectOneSettingsPanelProps) {
  const zh = useChinese()
  const client = useMemo(() => transport ?? createHttpXConnectOneTransport(), [transport])
  const [status, setStatus] = useState<XConnectOneStatus | null>(initialStatus ?? null)
  const [controllerUrl, setControllerUrl] = useState(
    initialStatus?.controllerUrl ?? DEFAULT_XCONNECT_CONTROLLER_URL,
  )
  const [gatewayUrl, setGatewayUrl] = useState(initialStatus?.gatewayUrl ?? '')
  const [diag, setDiag] = useState<XConnectOneDiagnoseResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await client.getStatus()
      setStatus(next)
      setControllerUrl(next.controllerUrl)
      setGatewayUrl(next.gatewayUrl)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [client])

  useEffect(() => {
    if (!initialStatus) {
      void refresh()
    }
  }, [initialStatus, refresh])

  const handleToggle = async () => {
    if (!status) return
    setBusy(true)
    setError(null)
    try {
      const next = await client.setEnabled(!status.enabled)
      setStatus(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSave = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const next = await client.configure({ controllerUrl, gatewayUrl })
      setStatus(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDiagnose = async () => {
    setBusy(true)
    setError(null)
    try {
      const out = await client.diagnose()
      setDiag(out.result)
      setStatus(out.status)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      data-xconnect-one-panel="true"
      data-builtin="true"
      data-removable="false"
      data-user-toggleable="true"
    >
      <header>
        <h3>{zh ? 'XConnect-One 远程互联' : 'XConnect-One remote access'}</h3>
        <p>
          {zh ? '配置控制面和 Gateway，连接远程设备。' : 'Configure the controller and gateway to connect remote devices.'}
        </p>
      </header>

      <div className="xw-xconnect-controls">
        <span role="status">{status ? (status.enabled ? (status.connected ? (zh ? '已连接' : 'Connected') : (zh ? '已启用（待连接）' : 'Enabled (waiting for connection)')) : (zh ? '已停用' : 'Disabled')) : (zh ? '加载中...' : 'Loading…')}</span>
        <button
          type="button"
          data-testid="xconnect-one-toggle"
          role="switch"
          aria-label={zh ? '启用 XConnect-One' : 'Enable XConnect-One'}
          aria-checked={status?.enabled ?? false}
          disabled={busy || !status}
          onClick={() => void handleToggle()}
        >
          {status?.enabled ? (zh ? '关闭插件' : 'Disable plugin') : (zh ? '启用插件' : 'Enable plugin')}
        </button>
      </div>

      <form onSubmit={(e) => void handleSave(e)}>
        <label>
          {zh ? '控制面（accounts.svc.plus）' : 'Controller (accounts.svc.plus)'}
          <input
            type="url"
            value={controllerUrl}
            onChange={(e) => setControllerUrl(e.target.value)}
            placeholder={DEFAULT_XCONNECT_CONTROLLER_URL}
          />
        </label>
        <label>
          {zh ? 'Gateway 地址' : 'Gateway URL'}
          <input
            type="url"
            value={gatewayUrl}
            onChange={(e) => setGatewayUrl(e.target.value)}
            placeholder="https://ph-xconnect-gateway-01.svc.plus"
          />
        </label>
        <button type="submit" disabled={busy}>{zh ? '保存配置' : 'Save settings'}</button>
        <button type="button" disabled={busy} onClick={() => void handleDiagnose()}>
          {zh ? '运行诊断' : 'Run diagnostics'}
        </button>
      </form>

      {error ? <p role="alert">{errorText(error, zh)}</p> : null}
      {diag ? <pre>{diag.summary}: {diag.details}</pre> : null}
    </section>
  )
}

export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  bindLocale(ctx)
  const slots = (ctx as unknown as {
    slots?: {
      inject: (name: string, cb: () => () => void) => () => void
      register: (opts: Record<string, unknown>, comp: unknown) => () => void
    }
  }).slots
  if (!slots) return

  slots.inject('settings.connectors.option', () =>
    slots.register(
      {
        name: 'settings.connectors.option',
        id: 'xconnect-one',
        order: 15,
        builtIn: true,
        removable: false,
        userToggleable: true,
      },
      () => (
        <details className="xw-connector-option" name="xworkmate-connectors">
          <summary>XConnect-One <span>{useChinese() ? '内置' : 'Built in'}</span></summary>
          <XConnectOneSettingsPanel />
        </details>
      ),
    ),
  )
}
