import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  DEFAULT_ACCOUNTS_BASE_URL,
  type SvcPlusAccountPublicState,
} from './types.js'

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

export interface SvcPlusAccountClientTransport {
  getState(): Promise<SvcPlusAccountPublicState>
  login(input: {
    readonly identifier: string
    readonly password: string
    readonly accountsBaseUrl?: string
  }): Promise<SvcPlusAccountPublicState>
  verifyMfa(input: { readonly code: string }): Promise<SvcPlusAccountPublicState>
  cancelMfa(): Promise<SvcPlusAccountPublicState>
  syncProfile(): Promise<SvcPlusAccountPublicState>
  signOut(): Promise<SvcPlusAccountPublicState>
}

async function requestRoute<T>(url: string, init?: RequestInit): Promise<T> {
  // A proxied workspace uses the main app's account session. An absolute
  // same-origin URL keeps account calls out of the child fetch rewrite.
  const endpoint = new URL(url, window.location.origin).href
  const response = await fetch(endpoint, {
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  })
  const text = await response.text()
  if (!text.trim()) {
    throw new Error(`Empty response from host (HTTP ${response.status})`)
  }
  let parsed: T & { error?: string }
  try {
    parsed = JSON.parse(text) as T & { error?: string }
  } catch {
    throw new Error(`Invalid JSON response from host (HTTP ${response.status})`)
  }
  if (!response.ok) {
    throw new Error(parsed.error || `Request failed (HTTP ${response.status})`)
  }
  return parsed
}

export function createHttpAccountTransport(): SvcPlusAccountClientTransport {
  return {
    async getState() {
      const data = await requestRoute<{ state: SvcPlusAccountPublicState }>(
        '/plugins/svcplus-account/state',
        { method: 'GET' },
      )
      return data.state
    },
    async login(input) {
      const data = await requestRoute<{ state: SvcPlusAccountPublicState }>(
        '/plugins/svcplus-account/login',
        { method: 'POST', body: JSON.stringify(input) },
      )
      return data.state
    },
    async verifyMfa(input) {
      const data = await requestRoute<{ state: SvcPlusAccountPublicState }>(
        '/plugins/svcplus-account/mfa',
        { method: 'POST', body: JSON.stringify(input) },
      )
      return data.state
    },
    async cancelMfa() {
      const data = await requestRoute<{ state: SvcPlusAccountPublicState }>(
        '/plugins/svcplus-account/mfa/cancel',
        { method: 'POST', body: '{}' },
      )
      return data.state
    },
    async syncProfile() {
      const data = await requestRoute<{ state: SvcPlusAccountPublicState }>(
        '/plugins/svcplus-account/sync',
        { method: 'POST', body: '{}' },
      )
      return data.state
    },
    async signOut() {
      const data = await requestRoute<{ state: SvcPlusAccountPublicState }>(
        '/plugins/svcplus-account/signout',
        { method: 'POST', body: '{}' },
      )
      return data.state
    },
  }
}

export const INITIAL_PUBLIC_STATE: SvcPlusAccountPublicState = {
  status: 'signed-out',
  accountsBaseUrl: DEFAULT_ACCOUNTS_BASE_URL,
  user: null,
  mfaPending: false,
  syncStatus: 'idle',
  services: {
    bridgeServerUrl: null,
  },
  tokenConfigured: {
    session: false,
    bridge: false,
  },
  lastSyncAtMs: null,
  lastError: null,
}

export interface SvcPlusAccountPanelProps {
  readonly transport?: SvcPlusAccountClientTransport
  readonly initialState?: SvcPlusAccountPublicState
}

function formatSyncBadge(state: SvcPlusAccountPublicState): { label: string; tone: string } {
  if (state.status !== 'signed-in') {
    return { label: 'Disconnected', tone: '#6b7280' }
  }
  if (!state.tokenConfigured.bridge || state.syncStatus === 'missing-bridge-token') {
    return { label: 'Bridge Token Missing (Disconnected)', tone: '#dc2626' }
  }
  if (state.syncStatus === 'ready' && state.services.bridgeServerUrl) {
    return { label: 'Bridge Ready', tone: '#16a34a' }
  }
  if (state.syncStatus === 'syncing') {
    return { label: 'Syncing...', tone: '#2563eb' }
  }
  return { label: 'Sync Error', tone: '#dc2626' }
}

export function SvcPlusAccountPanel(props: SvcPlusAccountPanelProps) {
  const [transport] = useState<SvcPlusAccountClientTransport>(
    () => props.transport ?? createHttpAccountTransport(),
  )
  const [state, setState] = useState<SvcPlusAccountPublicState>(
    () => props.initialState ?? INITIAL_PUBLIC_STATE,
  )
  const [accountsBaseUrl, setAccountsBaseUrl] = useState(
    () => props.initialState?.accountsBaseUrl ?? DEFAULT_ACCOUNTS_BASE_URL,
  )
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [totpCode, setTotpCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(
    () => props.initialState?.lastError ?? null,
  )

  useEffect(() => {
    if (props.initialState) return
    let cancelled = false
    void transport.getState()
      .then((next) => {
        if (cancelled) return
        setState(next)
        setAccountsBaseUrl(next.accountsBaseUrl)
        setErrorMessage(next.lastError)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorMessage(error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [props.initialState, transport])

  const handleLogin = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setErrorMessage(null)
    try {
      const next = await transport.login({
        identifier,
        password,
        accountsBaseUrl,
      })
      setState(next)
      setPassword('')
      setErrorMessage(next.lastError)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [accountsBaseUrl, identifier, password, transport])

  const handleVerifyMfa = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setErrorMessage(null)
    try {
      const next = await transport.verifyMfa({ code: totpCode })
      setState(next)
      setTotpCode('')
      setErrorMessage(next.lastError)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [totpCode, transport])

  const handleCancelMfa = useCallback(async () => {
    setBusy(true)
    setErrorMessage(null)
    try {
      const next = await transport.cancelMfa()
      setState(next)
      setTotpCode('')
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [transport])

  const handleSync = useCallback(async () => {
    setBusy(true)
    setErrorMessage(null)
    try {
      const next = await transport.syncProfile()
      setState(next)
      setErrorMessage(next.lastError)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [transport])

  const handleSignOut = useCallback(async () => {
    setBusy(true)
    setErrorMessage(null)
    try {
      const next = await transport.signOut()
      setState(next)
      setPassword('')
      setTotpCode('')
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [transport])

  const handleRefreshState = useCallback(async () => {
    setBusy(true)
    setErrorMessage(null)
    try {
      const next = await transport.getState()
      setState(next)
      setAccountsBaseUrl(next.accountsBaseUrl)
      setErrorMessage(next.lastError)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [transport])

  const badge = state.authMode === 'cloud-sso'
    ? { label: 'Cloud SSO Connected', tone: '#16a34a' }
    : formatSyncBadge(state)

  return (
    <section data-testid="svcplus-account-panel" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>XWorkmate Account (accounts.svc.plus)</h2>
          <p style={{ margin: '4px 0 0', opacity: 0.75, fontSize: 13 }}>
            Managed authentication &amp; unified bridge endpoint (/acp/rpc)
          </p>
        </div>
        <span
          data-testid="svcplus-sync-badge"
          style={{
            padding: '4px 10px',
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 600,
            color: '#fff',
            backgroundColor: badge.tone,
          }}
        >
          {badge.label}
        </span>
      </header>

      {errorMessage ? (
        <div
          role="alert"
          data-testid="svcplus-error-banner"
          style={{
            padding: '10px 12px',
            borderRadius: 8,
            backgroundColor: 'rgba(220, 38, 38, 0.1)',
            color: '#dc2626',
            fontSize: 13,
          }}
        >
          {errorMessage}
        </div>
      ) : null}

      {state.authMode === 'cloud-sso' ? (
        <div data-testid="svcplus-cloud-sso-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ padding: 12, borderRadius: 8, border: '1px solid rgba(22, 163, 74, 0.35)' }}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>
              Cloud SSO Connected
            </div>
            <div style={{ fontSize: 13, opacity: 0.85, marginTop: 4 }}>
              {state.user?.email || state.user?.name || 'Authenticated Cloud SSO User'}
              {state.user?.role ? ` · ${state.user.role}` : ''}
              {state.tenantId ? ` · tenant: ${state.tenantId}` : ''}
            </div>
          </div>

          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '150px 1fr', gap: '6px 12px', fontSize: 13 }}>
            <dt style={{ opacity: 0.7 }}>Unified RPC Endpoint</dt>
            <dd style={{ margin: 0 }}>
              {state.services.bridgeServerUrl
                ? `${state.services.bridgeServerUrl.replace(/\/+$/, '')}/acp/rpc`
                : 'https://xworkmate-cloud.svc.plus/acp/rpc'}
            </dd>
            <dt style={{ opacity: 0.7 }}>Tenant</dt>
            <dd style={{ margin: 0 }}>{state.tenantId ?? state.user?.userId ?? 'default'}</dd>
          </dl>

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={handleRefreshState} disabled={busy}>
              {busy ? 'Refreshing...' : 'Refresh Status'}
            </button>
          </div>
        </div>
      ) : null}

      {state.authMode !== 'cloud-sso' && state.status === 'mfa-required' && state.mfaPending ? (
        <form
          data-testid="svcplus-mfa-form"
          onSubmit={handleVerifyMfa}
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <p style={{ margin: 0, fontSize: 13 }}>
            Enter the 6-digit TOTP code from your authenticator app to complete sign-in.
          </p>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span>TOTP Verification Code</span>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              name="totpCode"
              placeholder="123456"
              value={totpCode}
              onChange={(event) => setTotpCode(event.target.value)}
              disabled={busy}
              required
            />
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" disabled={busy || !totpCode.trim()}>
              {busy ? 'Verifying...' : 'Verify TOTP'}
            </button>
            <button type="button" onClick={handleCancelMfa} disabled={busy}>
              Back
            </button>
          </div>
        </form>
      ) : null}

      {state.authMode !== 'cloud-sso' && state.status === 'signed-out' ? (
        <form
          data-testid="svcplus-login-form"
          onSubmit={handleLogin}
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span>Accounts Service URL</span>
            <input
              type="url"
              name="accountsBaseUrl"
              value={accountsBaseUrl}
              onChange={(event) => setAccountsBaseUrl(event.target.value)}
              placeholder={DEFAULT_ACCOUNTS_BASE_URL}
              disabled={busy}
              required
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span>Email or Username</span>
            <input
              type="text"
              name="identifier"
              autoComplete="username"
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              placeholder="user@svc.plus"
              disabled={busy}
              required
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <span>Password</span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
              required
            />
          </label>
          <div>
            <button type="submit" disabled={busy || !identifier.trim() || !password}>
              {busy ? 'Signing in...' : 'Sign In'}
            </button>
          </div>
        </form>
      ) : null}

      {state.authMode !== 'cloud-sso' && state.status === 'signed-in' ? (
        <div data-testid="svcplus-signed-in-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ padding: 12, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>
              {state.user?.name || state.user?.email || 'Authenticated Account'}
            </div>
            <div style={{ fontSize: 13, opacity: 0.8 }}>
              {state.user?.email || 'No email'}
              {state.user?.role ? ` · ${state.user.role}` : ''}
              {state.user?.totpEnabled ? ' · TOTP Enabled' : ''}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 14 }}>Synced Services</h3>
            <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '150px 1fr', gap: '6px 12px', fontSize: 13 }}>
              <dt style={{ opacity: 0.7 }}>XWorkmate Cloud</dt>
              <dd style={{ margin: 0 }}>
                {state.services.bridgeServerUrl ?? 'Not configured'}{' '}
                ({state.tokenConfigured.bridge ? 'BRIDGE_AUTH_TOKEN configured' : 'Missing BRIDGE_AUTH_TOKEN'})
              </dd>

              <dt style={{ opacity: 0.7 }}>Last Sync</dt>
              <dd style={{ margin: 0 }}>
                {state.lastSyncAtMs ? new Date(state.lastSyncAtMs).toISOString() : 'Never'}
              </dd>
            </dl>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={handleSync} disabled={busy}>
              {busy ? 'Syncing...' : 'Sync Now'}
            </button>
            <button type="button" onClick={handleSignOut} disabled={busy}>
              Sign Out
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function AccountConnector({ initiallyOpen }: { initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <details className="xw-connector-option" name="xworkmate-connectors"
      data-xw-account-connector open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Account (accounts.svc.plus) <span>内置</span></summary>
      {open && <SvcPlusAccountPanel />}
    </details>
  )
}

function SettingsLauncher({ openSettings, settingsOpen, wide, openAccount, bindOpenSettings, locale }: {
  openSettings: (sectionId?: string) => void
  settingsOpen: boolean
  wide: boolean
  openAccount: () => void
  bindOpenSettings: (open: (sectionId?: string) => void) => () => void
  locale?: LocaleServiceLike
}) {
  const isZh = useIsZh(locale)
  const [connected, setConnected] = useState(false)
  useEffect(() => bindOpenSettings(openSettings), [bindOpenSettings, openSettings])
  useEffect(() => {
    let active = true
    void createHttpAccountTransport().getState().then(
      (state) => {
        if (active) setConnected(state.status === 'signed-in' && state.syncStatus === 'ready')
      },
      () => { if (active) setConnected(false) },
    )
    return () => { active = false }
  }, [settingsOpen])

  const accountLabel = isZh
    ? (connected ? 'accounts.svc.plus · 已连接' : 'accounts.svc.plus · 未连接')
    : (connected ? 'accounts.svc.plus · Connected' : 'accounts.svc.plus · Disconnected')
  const settingsLabel = isZh ? '设置' : 'Settings'
  return (
    <div className="xw-settings-launcher" data-xw-collapsed={!wide}>
      <button type="button" title={accountLabel} aria-label={accountLabel}
        onClick={openAccount}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
          <circle cx="8" cy="5" r="2.5" />
          <path d="M3.5 13v-1a3 3 0 0 1 3-3h3a3 3 0 0 1 3 3v1" strokeLinecap="round" />
        </svg>
        <span className="xw-account-dot" data-connected={connected} />
      </button>
      <button type="button" title={settingsLabel} aria-label={settingsLabel} onClick={() => openSettings()}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
          <path d="M3 4h10M3 8h10M3 12h10M6 2.5v3M10 6.5v3M7 10.5v3" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  )
}

function DeferredAccountOnboarding({ complete }: { complete: () => void }) {
  // DSH mounts this startup slot in sidebar.settings. The user launcher opens
  // the Account connector on demand, so acknowledge this step without a card.
  useEffect(() => { complete() }, [complete])
  return null
}

interface LooseSlots {
  inject(name: string, callback: () => () => void): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}

export const inject = ['slots']

export function apply(ctx: Context): void {
  const slots = (ctx as unknown as { slots?: LooseSlots }).slots
  if (!slots) return

  let openSettings: ((sectionId?: string) => void) | undefined
  let openAccountOnMount = false
  const bindOpenSettings = (open: (sectionId?: string) => void) => {
    openSettings = open
    return () => { if (openSettings === open) openSettings = undefined }
  }
  const openAccount = () => {
    if (!openSettings) return
    openAccountOnMount = true
    openSettings('connectors')
  }
  function AccountOption() {
    const [initiallyOpen] = useState(openAccountOnMount)
    useEffect(() => { openAccountOnMount = false }, [])
    return <AccountConnector initiallyOpen={initiallyOpen} />
  }

  slots.inject('settings.connectors.option', () =>
    slots.register(
      { name: 'settings.connectors.option', id: 'svcplus-account', order: -10 },
      AccountOption,
    ),
  )

  const getLocale = () => {
    try {
      const getter = (ctx as unknown as { get?: (k: string) => unknown }).get
      return typeof getter === 'function' ? (getter.call(ctx, 'locale') as LocaleServiceLike | undefined) : undefined
    } catch {
      return undefined
    }
  }

  slots.inject('settings.launcher', () =>
    slots.register({ name: 'settings.launcher' }, (props: Omit<Parameters<typeof SettingsLauncher>[0], 'openAccount' | 'bindOpenSettings' | 'locale'>) => (
      <SettingsLauncher {...props} openAccount={openAccount} bindOpenSettings={bindOpenSettings} locale={getLocale()} />
    )),
  )

  slots.inject('settings.models.sign-in', () =>
    slots.register(
      { name: 'settings.models.sign-in', id: 'svcplus-account-signin' },
      DeferredAccountOnboarding,
    ),
  )
}
