import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { AccountsSvcPlusClient, AccountsSvcPlusError } from './accounts-client.js'
import { SvcPlusCredentialStore, type SvcPlusNativeKeychain } from './credential-store.js'
import { applyAccountRoutes } from './routes.js'
import { applyReverseSsoMiddleware, getVerifiedCloudSsoSession, parseCookieValue } from './reverse-sso.js'
import { invokeManagedBridgeSync, resolveRpcEndpoint } from './sync-rpc.js'
import {
  DEFAULT_ACCOUNTS_BASE_URL,
  type CloudSyncCapabilityState,
  type ManagedBridgeAuth,
  type SvcPlusAccountPublicState,
  type SvcPlusAccountStatus,
  type SvcPlusLoginInput,
  type SvcPlusSyncedSessionContext,
  type SvcPlusSyncStatus,
  type SvcPlusUserProfile,
  type SvcPlusVerifyMfaInput,
  type TenantSessionContext,
  type XWorkmateRuntimeEdition,
  type XWorkmateTenantRole,
} from './types.js'
import { redactSecrets, validateServiceUrl } from './url-policy.js'

export { AccountsSvcPlusClient, AccountsSvcPlusError } from './accounts-client.js'
export { SvcPlusCredentialStore, type SvcPlusNativeKeychain, type SvcPlusCredentialStoreOptions } from './credential-store.js'
export { applyAccountRoutes } from './routes.js'
export {
  invokeManagedBridgeSync,
  resolveRpcEndpoint,
  type InvokeManagedBridgeSyncOptions,
} from './sync-rpc.js'
export {
  CLOUD_SSO_SESSION_SYMBOL,
  applyReverseSsoMiddleware,
  attachVerifiedCloudSsoSession,
  buildLoginRedirectUrl,
  getVerifiedCloudSsoSession,
  isAdminOrOperatorRole,
  isIdentityAllowed,
  isTenantPersonalVaultRoute,
  isTenantReadableLitellmUsageRoute,
  normalizeUserRole,
  parseCookieValue,
  resolveReverseSsoConfig,
  verifyDesktopOrCloudSso,
  type CloudSsoVerifiedSession,
} from './reverse-sso.js'
export {
  ServiceUrlValidationError,
  isLoopbackHttpUrl,
  redactSecrets,
  validateOptionalServiceUrl,
  validateServiceUrl,
} from './url-policy.js'
export * from './types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    svcplusAccount: SvcPlusAccountService
  }

  interface Events {
    'svcplus-account/state-changed'(state: SvcPlusAccountPublicState): void
    'svcplus-account/tenant-context-changed'(context: TenantSessionContext): void
    'svcplus-account/cloud-sync-activity'(state: CloudSyncCapabilityState): void
    'svcplus-account/signed-out'(): void
    'svcplus-account/session-expired'(): void
  }
}

export interface SvcPlusAccountConfig {
  readonly accountsBaseUrl: string
  readonly storageDir?: string
  readonly requestTimeoutMs: number
  readonly restoreOnStartup: boolean
}

export const Config = z.object({
  accountsBaseUrl: z.string().default(DEFAULT_ACCOUNTS_BASE_URL),
  storageDir: z.string(),
  requestTimeoutMs: z.number().default(10_000),
  restoreOnStartup: z.boolean().default(true),
})

export interface SvcPlusAccountServiceDeps {
  readonly store?: SvcPlusCredentialStore
  readonly nativeKeychain?: SvcPlusNativeKeychain
  readonly fetchFn?: typeof fetch
  readonly clientFactory?: (baseUrl: string) => AccountsSvcPlusClient
}

export const name = '@ai-workspace-lab/dsh-xworkmate-account'
export const inject: string[] = []

function onServiceAvailable(
  ctx: Context,
  serviceName: string,
  callback: (serviceCtx: Context) => () => void,
): void {
  const injectFn = (ctx as unknown as {
    inject?: (deps: string[], cb: (c: Context) => void) => void
  }).inject
  if (typeof injectFn === 'function') {
    injectFn.call(ctx, [serviceName], (serviceCtx: Context) => {
      const dispose = callback(serviceCtx)
      serviceCtx.effect(() => dispose, `dsh-xworkmate-account: ${serviceName}`)
    })
  }
}

const CLOUD_BRIDGE_CACHE_TTL_MS = 30_000
const CLOUD_BRIDGE_CACHE_MAX = 128

interface CloudBridgeCacheEntry {
  readonly expiresAt: number
  readonly auth: ManagedBridgeAuth
}

interface AccountServiceInternals {
  readonly store: SvcPlusCredentialStore
  readonly fetchFn: typeof fetch | undefined
  readonly clientFactory: ((baseUrl: string) => AccountsSvcPlusClient) | undefined
  readonly requestTimeoutMs: number
  readonly listeners: Set<(state: SvcPlusAccountPublicState) => void>
  readonly cloudBridgeCache: Map<string, CloudBridgeCacheEntry>
  accountsBaseUrl: string
  status: SvcPlusAccountStatus
  syncStatus: SvcPlusSyncStatus
  lastError: string | null
  pendingMfaToken: string | null
  pendingMfaBaseUrl: string | null
  syncedSessionContext: SvcPlusSyncedSessionContext | null
  lastCloudSyncAtMs: number | null
  lastCloudSyncError: string | null
  disposed: boolean
}

function resolveRuntimeEditionFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): XWorkmateRuntimeEdition {
  return (env.XWORKMATE_RUNTIME_EDITION ?? '').trim().toLowerCase() === 'cloud-web'
    ? 'cloud-web'
    : 'desktop'
}

function normalizeTenantRole(roleRaw: string | null | undefined, rolesRaw?: readonly string[]): XWorkmateTenantRole {
  const candidates: string[] = []
  if (typeof roleRaw === 'string' && roleRaw.trim()) candidates.push(roleRaw.trim().toLowerCase())
  if (Array.isArray(rolesRaw)) {
    for (const r of rolesRaw) {
      if (typeof r === 'string' && r.trim()) candidates.push(r.trim().toLowerCase())
    }
  }
  if (candidates.includes('admin') || candidates.includes('superadmin') || candidates.includes('owner')) {
    return 'admin'
  }
  if (candidates.includes('operator') || candidates.includes('ops')) {
    return 'operator'
  }
  return 'tenant'
}

function sanitizeTenantSlug(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') return null
  return cleaned
}

// Stored in a module-private WeakMap keyed by the real service instance so
// Cordis service Proxies cannot break private state access and raw tokens
// are never exposed as enumerable/inspectable properties on the service object.
const kSelf = Symbol('svcplusAccountSelf')
const accountInternals = new WeakMap<object, AccountServiceInternals>()

function getInternals(instance: SvcPlusAccountService): AccountServiceInternals {
  const target = (instance as unknown as { [kSelf]?: object })[kSelf] ?? instance
  const state = accountInternals.get(target)
  if (!state) {
    throw new Error('SvcPlusAccountService internal state is uninitialized')
  }
  return state
}

export class SvcPlusAccountService extends Service {
  constructor(
    ctx: Context,
    config: Partial<SvcPlusAccountConfig> = {},
    deps: SvcPlusAccountServiceDeps = {},
  ) {
    super(ctx, 'svcplusAccount')
    Object.defineProperty(this, kSelf, {
      value: this,
      enumerable: false,
      configurable: false,
      writable: false,
    })

    const store = deps.store ?? new SvcPlusCredentialStore({
      ...(config.storageDir ? { storageDir: config.storageDir } : {}),
      ...(deps.nativeKeychain ? { nativeKeychain: deps.nativeKeychain } : {}),
    })

    const internals: AccountServiceInternals = {
      store,
      fetchFn: deps.fetchFn,
      clientFactory: deps.clientFactory,
      requestTimeoutMs: config.requestTimeoutMs ?? 10_000,
      listeners: new Set(),
      cloudBridgeCache: new Map(),
      accountsBaseUrl: validateServiceUrl(
        config.accountsBaseUrl ?? DEFAULT_ACCOUNTS_BASE_URL,
        { label: 'Accounts' },
      ),
      status: 'signed-out',
      syncStatus: 'idle',
      lastError: null,
      pendingMfaToken: null,
      pendingMfaBaseUrl: null,
      syncedSessionContext: null,
      lastCloudSyncAtMs: null,
      lastCloudSyncError: null,
      disposed: false,
    }
    accountInternals.set(this, internals)

    ctx.effect(() => () => {
      internals.disposed = true
      internals.pendingMfaToken = null
      internals.pendingMfaBaseUrl = null
      internals.syncedSessionContext = null
      internals.lastCloudSyncAtMs = null
      internals.lastCloudSyncError = null
      internals.cloudBridgeCache.clear()
      internals.listeners.clear()
    }, 'dsh-xworkmate-account: dispose')
  }

  /** Prevents accidental token exposure via JSON.stringify(service). */
  toJSON(): SvcPlusAccountPublicState {
    return this.getState()
  }

  /** Safe public projection; never contains sessionToken, MFA ticket, or BRIDGE_AUTH_TOKEN. */
  getState(): SvcPlusAccountPublicState {
    const s = getInternals(this)
    const tokenPresence = s.store.getTokenPresence()
    const services = s.status === 'signed-in'
      ? (s.store.getSyncedServices() ?? {
          bridgeServerUrl: null,
        })
      : {
          bridgeServerUrl: null,
        }

    return {
      status: s.status,
      accountsBaseUrl: s.accountsBaseUrl,
      user: s.status === 'signed-in' ? s.store.getUserProfile() : null,
      mfaPending: s.status === 'mfa-required' && Boolean(s.pendingMfaToken),
      syncStatus: s.status === 'signed-in' ? s.syncStatus : 'idle',
      services,
      tokenConfigured: s.status === 'signed-in'
        ? tokenPresence
        : { session: false, bridge: false },
      lastSyncAtMs: s.status === 'signed-in' ? s.store.getLastSyncAtMs() : null,
      lastError: s.lastError,
    }
  }

  getProfile(): SvcPlusUserProfile | null {
    return this.getState().user
  }

  /**
   * Non-sensitive tenant session context consumed by multi-tenant DSH plugins
   * (`dsh-isolated-workspaces`, `dsh-daily-backup`, `dsh-butler-memory`,
   * `dsh-litellm-panel`). Cleared immediately on sign-out
   * or session expiry. Never exposes raw tokens, master keys, or DB/R2 creds.
   */
  getTenantSessionContext(): TenantSessionContext {
    const s = getInternals(this)
    const edition = resolveRuntimeEditionFromEnv()
    if (s.disposed || s.status !== 'signed-in') {
      return {
        authenticated: false,
        tenantId: null,
        userId: null,
        role: 'tenant',
        roles: [],
        isAdminOrOperator: false,
        edition,
        bridgeServerUrl: null,
        llmGatewayUrl: null,
        backupPrefix: null,
        memoryNamespace: null,
        mcpAllowlistVersion: null,
      }
    }

    const user = s.store.getUserProfile()
    const services = s.store.getSyncedServices()
    const remote = s.syncedSessionContext
    const userId = remote?.userId || user?.userId || null
    const tenantId = sanitizeTenantSlug(remote?.tenantId || user?.userId || user?.email)
    const roles = Array.isArray(remote?.roles) && remote.roles.length > 0
      ? [...remote.roles]
      : user?.role
        ? [user.role]
        : ['tenant']
    const role = normalizeTenantRole(remote?.role ?? user?.role, roles)
    const bridgeServerUrl = remote?.bridgeServerUrl ?? services?.bridgeServerUrl ?? null
    const envGateway = (process.env.XWORKMATE_LLM_GATEWAY_URL || process.env.LITELLM_BASE_URL || '').trim() || null
    const llmGatewayUrl = remote?.llmGatewayUrl ?? envGateway
    const backupPrefix = remote?.backupPrefix ?? (tenantId ? `tenants/${tenantId}/backups/` : null)
    const memoryNamespace = remote?.memoryNamespace
      ?? (tenantId && userId
        ? `tenant:${tenantId}:user:${userId}`
        : tenantId
          ? `tenant:${tenantId}`
          : null)
    const mcpAllowlistVersion = remote?.mcpAllowlistVersion ?? null

    return {
      authenticated: true,
      tenantId,
      userId,
      role,
      roles,
      isAdminOrOperator: role === 'admin' || role === 'operator',
      edition,
      bridgeServerUrl,
      llmGatewayUrl,
      backupPrefix,
      memoryNamespace,
      mcpAllowlistVersion,
    }
  }

  getKnownSecretsForRedaction(): readonly string[] {
    const s = getInternals(this)
    return [
      ...s.store.getKnownSecrets(),
      ...(s.pendingMfaToken ? [s.pendingMfaToken] : []),
    ]
  }

  /**
   * Host-only accessor for dsh-bridge-connector.
   * Returns null when signed out, missing BRIDGE_AUTH_TOKEN, or missing bridgeServerUrl.
   */
  getManagedBridgeAuth(): ManagedBridgeAuth | null {
    const s = getInternals(this)
    if (s.disposed || s.status !== 'signed-in') {
      return null
    }
    const sessionToken = s.store.getSessionToken()
    const bridgeToken = s.store.getBridgeToken()
    const bridgeServerUrl = s.store.getSyncedServices()?.bridgeServerUrl ?? null
    if (!sessionToken || !bridgeToken || !bridgeServerUrl) {
      return null
    }
    return {
      bridgeServerUrl,
      bridgeToken,
    }
  }

  /**
   * Safe public projection of zero-secret cloud sync readiness. Never exposes
   * BRIDGE_AUTH_TOKEN, session tokens, or embedded credentials.
   */
  getCloudSyncStatus(): CloudSyncCapabilityState {
    const s = getInternals(this)
    const tenant = this.getTenantSessionContext()
    const auth = this.getManagedBridgeAuth()
    let bridgeEndpointHost: string | null = null
    if (auth?.bridgeServerUrl) {
      try {
        bridgeEndpointHost = new URL(auth.bridgeServerUrl).host
      } catch {
        bridgeEndpointHost = null
      }
    }

    return {
      enabled: Boolean(auth),
      edition: tenant.edition,
      tenantId: tenant.tenantId,
      bridgeEndpointHost,
      lastSyncAtMs: auth ? s.lastCloudSyncAtMs : null,
      lastError: s.lastCloudSyncError,
    }
  }

  /**
   * Resolves per-request Cloud-Web bridge credentials from a verified `xc_session`
   * cookie via `/api/auth/xworkmate/profile/sync`, caching by SHA-256 cookie hash.
   * Never mutates the Desktop credential store.
   */
  async #resolveCloudSsoBridgeAuth(
    s: AccountServiceInternals,
    xcSession: string,
    timeoutMs: number,
  ): Promise<ManagedBridgeAuth> {
    const cacheKey = createHash('sha256').update(xcSession).digest('hex')
    const now = Date.now()
    const cached = s.cloudBridgeCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return cached.auth
    }

    const accountsBaseUrl = validateServiceUrl(
      (process.env.DSH_ACCOUNTS_SSO_BASE_URL ?? '').trim() || s.accountsBaseUrl,
      { label: 'Accounts' },
    )
    const defaultBridgeBaseUrl = (process.env.XWORKMATE_BRIDGE_URL ?? '').trim().replace(/\/+$/, '')
    const fetchImpl = s.fetchFn ?? globalThis.fetch
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()

    let resp: Response
    try {
      resp = await fetchImpl(`${accountsBaseUrl}/api/auth/xworkmate/profile/sync`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          cookie: `xc_session=${xcSession}`,
        },
        signal: controller.signal,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      throw new AccountsSvcPlusError({
        statusCode: 502,
        errorCode: 'cloud_bridge_sync_failed',
        message: redactSecrets(`Failed to sync Cloud Bridge credentials: ${msg}`, [xcSession]),
        knownSecrets: [xcSession],
      })
    } finally {
      clearTimeout(timer)
    }

    if (!resp.ok) {
      throw new AccountsSvcPlusError({
        statusCode: resp.status === 401 ? 401 : 502,
        errorCode: 'cloud_bridge_sync_failed',
        message: `Failed to sync Cloud Bridge credentials from accounts service (HTTP ${resp.status})`,
        knownSecrets: [xcSession],
      })
    }

    const payload = (await resp.json().catch(() => null)) as Record<string, unknown> | null
    const obj = payload && typeof payload === 'object' ? payload : {}
    const creds = obj.credentials && typeof obj.credentials === 'object'
      ? (obj.credentials as Record<string, unknown>)
      : {}
    const bridgeCred = obj.bridgeCredential && typeof obj.bridgeCredential === 'object'
      ? (obj.bridgeCredential as Record<string, unknown>)
      : creds.bridge && typeof creds.bridge === 'object'
        ? (creds.bridge as Record<string, unknown>)
        : {}
    const services = obj.services && typeof obj.services === 'object'
      ? (obj.services as Record<string, unknown>)
      : {}
    const endpoints = obj.endpoints && typeof obj.endpoints === 'object'
      ? (obj.endpoints as Record<string, unknown>)
      : {}
    const profile = obj.profile && typeof obj.profile === 'object'
      ? (obj.profile as Record<string, unknown>)
      : {}

    const bridgeToken = [
      bridgeCred.token,
      obj.bridgeToken,
      obj.BRIDGE_AUTH_TOKEN,
      creds.bridgeToken,
    ].find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim() ?? ''
    if (!bridgeToken) {
      throw new AccountsSvcPlusError({
        statusCode: 401,
        errorCode: 'missing_bridge_token',
        message: 'Accounts profile/sync did not return BRIDGE_AUTH_TOKEN',
        knownSecrets: [xcSession],
      })
    }

    const rawBase = [
      obj.bridgeServerUrl,
      obj.BRIDGE_SERVER_URL,
      services.bridge,
      endpoints.bridge,
      profile.bridgeServerUrl,
      defaultBridgeBaseUrl,
    ].find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim() ?? ''
    if (!rawBase) {
      throw new AccountsSvcPlusError({
        statusCode: 502,
        errorCode: 'missing_bridge_url',
        message: 'Bridge server URL is unavailable in synced profile',
        knownSecrets: [xcSession, bridgeToken],
      })
    }

    const auth: ManagedBridgeAuth = {
      bridgeServerUrl: validateServiceUrl(rawBase, { label: 'Bridge' }),
      bridgeToken,
    }
    if (s.cloudBridgeCache.size >= CLOUD_BRIDGE_CACHE_MAX) {
      for (const [key, entry] of s.cloudBridgeCache.entries()) {
        if (entry.expiresAt <= now) s.cloudBridgeCache.delete(key)
      }
      if (s.cloudBridgeCache.size >= CLOUD_BRIDGE_CACHE_MAX) {
        const oldestKey = s.cloudBridgeCache.keys().next().value
        if (oldestKey !== undefined) s.cloudBridgeCache.delete(oldestKey)
      }
    }
    s.cloudBridgeCache.set(cacheKey, { auth, expiresAt: now + CLOUD_BRIDGE_CACHE_TTL_MS })
    return auth
  }

  /**
   * Invokes a `xworkmate.sync.*`, `xworkmate.env.*`, or `xworkmate.vault.*`
   * JSON-RPC method through the managed bridge `/acp/rpc` endpoint.
   * Supports both Desktop credential-store auth and per-request Cloud-Web SSO (`options.req`).
   * Fails closed when signed out or missing `BRIDGE_AUTH_TOKEN`.
   */
  async invokeCloudSync<T>(
    method: string,
    params: Record<string, unknown> = {},
    options?: { readonly timeoutMs?: number; readonly req?: IncomingMessage },
  ): Promise<T> {
    const s = getInternals(this)
    const timeoutMs = options?.timeoutMs ?? s.requestTimeoutMs
    const secretValues: string[] = []
    if (typeof params.value === 'string' && params.value.length > 0) {
      secretValues.push(params.value)
    }

    let auth: ManagedBridgeAuth | null = null
    let isPerRequestCloudSso = false
    const req = options?.req
    if (req) {
      const sso = getVerifiedCloudSsoSession(req)
      const xcSession = parseCookieValue(req.headers?.cookie, 'xc_session')
      if (sso?.authenticated === true && xcSession) {
        isPerRequestCloudSso = true
        secretValues.push(xcSession)
        auth = await this.#resolveCloudSsoBridgeAuth(s, xcSession, timeoutMs)
        secretValues.push(auth.bridgeToken)
      }
    }

    if (!auth) {
      auth = this.getManagedBridgeAuth()
      if (auth) secretValues.push(auth.bridgeToken)
    }
    if (!auth) {
      throw new AccountsSvcPlusError({
        statusCode: 401,
        errorCode: 'bridge_disconnected',
        message: 'Managed bridge is disconnected; sign in and sync BRIDGE_AUTH_TOKEN before invoking cloud sync',
      })
    }

    try {
      const result = await invokeManagedBridgeSync<T>(auth, method, params, {
        ...(s.fetchFn ? { fetchFn: s.fetchFn } : {}),
        timeoutMs,
      })
      if (!isPerRequestCloudSso) {
        s.lastCloudSyncAtMs = Date.now()
        s.lastCloudSyncError = null
        this.ctx.emit('svcplus-account/cloud-sync-activity', this.getCloudSyncStatus())
      }
      return result
    } catch (error) {
      const safeMessage = this.#formatError(error, secretValues)
      if (!isPerRequestCloudSso) {
        s.lastCloudSyncError = safeMessage
        this.ctx.emit('svcplus-account/cloud-sync-activity', this.getCloudSyncStatus())
      }
      if (error instanceof AccountsSvcPlusError) {
        throw new AccountsSvcPlusError({
          statusCode: error.statusCode,
          errorCode: error.errorCode,
          message: safeMessage,
          knownSecrets: secretValues,
        })
      }
      throw new Error(safeMessage)
    }
  }

  subscribe(listener: (state: SvcPlusAccountPublicState) => void): () => void {
    const s = getInternals(this)
    s.listeners.add(listener)
    return () => {
      s.listeners.delete(listener)
    }
  }

  async *watch(signal?: AbortSignal): AsyncIterable<SvcPlusAccountPublicState> {
    const s = getInternals(this)
    if (signal?.aborted || s.disposed) return

    const queue: SvcPlusAccountPublicState[] = [this.getState()]
    let wake: (() => void) | undefined

    const unsubscribe = this.subscribe((next) => {
      queue.push(next)
      wake?.()
      wake = undefined
    })

    const onAbort = () => {
      wake?.()
      wake = undefined
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      while (!signal?.aborted && !s.disposed) {
        if (queue.length > 0) {
          yield queue.shift()!
          continue
        }
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }
    } finally {
      unsubscribe()
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async initialize(options: { readonly restoreSession?: boolean } = {}): Promise<SvcPlusAccountPublicState> {
    const s = getInternals(this)
    await s.store.load()
    const storedBaseUrl = s.store.getAccountsBaseUrl()
    if (storedBaseUrl) {
      s.accountsBaseUrl = validateServiceUrl(storedBaseUrl, { label: 'Accounts' })
    }

    const sessionToken = s.store.getSessionToken()
    if (!sessionToken) {
      s.status = 'signed-out'
      s.syncStatus = 'idle'
      return this.getState()
    }

    s.status = 'signed-in'
    s.syncStatus = s.store.getBridgeToken() ? 'ready' : 'missing-bridge-token'
    this.#emitStateChanged(s)

    if (options.restoreSession !== false) {
      await this.restoreSession()
    }
    return this.getState()
  }

  async login(input: SvcPlusLoginInput): Promise<SvcPlusAccountPublicState> {
    const s = getInternals(this)
    const baseUrl = input.accountsBaseUrl
      ? validateServiceUrl(input.accountsBaseUrl, { label: 'Accounts' })
      : s.accountsBaseUrl

    s.accountsBaseUrl = baseUrl
    s.lastError = null

    const client = this.#createClient(s, baseUrl)
    try {
      const result = await client.login({
        identifier: input.identifier,
        password: input.password,
      })

      if (result.status === 'mfa_required') {
        s.pendingMfaToken = result.mfaToken
        s.pendingMfaBaseUrl = baseUrl
        s.status = 'mfa-required'
        s.syncStatus = 'idle'
        this.#emitStateChanged(s)
        return this.getState()
      }

      s.pendingMfaToken = null
      s.pendingMfaBaseUrl = null
      await s.store.saveSession({
        sessionToken: result.token,
        accountsBaseUrl: baseUrl,
        user: result.user,
        expiresAtMs: result.expiresAtMs,
      })
      s.status = 'signed-in'
      this.#emitStateChanged(s)

      return await this.syncProfile()
    } catch (error) {
      s.lastError = this.#formatError(error, [input.password])
      this.#emitStateChanged(s)
      throw error
    }
  }

  async verifyMfa(input: SvcPlusVerifyMfaInput): Promise<SvcPlusAccountPublicState> {
    const s = getInternals(this)
    if (!s.pendingMfaToken) {
      throw new AccountsSvcPlusError({
        statusCode: 400,
        errorCode: 'missing_mfa_challenge',
        message: 'No pending MFA challenge is active',
      })
    }

    const baseUrl = input.accountsBaseUrl
      ? validateServiceUrl(input.accountsBaseUrl, { label: 'Accounts' })
      : (s.pendingMfaBaseUrl ?? s.accountsBaseUrl)

    s.lastError = null
    const client = this.#createClient(s, baseUrl)
    try {
      const result = await client.verifyMfa({
        mfaToken: s.pendingMfaToken,
        code: input.code,
      })

      s.pendingMfaToken = null
      s.pendingMfaBaseUrl = null
      s.accountsBaseUrl = baseUrl
      await s.store.saveSession({
        sessionToken: result.token,
        accountsBaseUrl: baseUrl,
        user: result.user,
        expiresAtMs: result.expiresAtMs,
      })
      s.status = 'signed-in'
      this.#emitStateChanged(s)

      return await this.syncProfile()
    } catch (error) {
      s.lastError = this.#formatError(error)
      this.#emitStateChanged(s)
      throw error
    }
  }

  cancelMfa(): SvcPlusAccountPublicState {
    const s = getInternals(this)
    s.pendingMfaToken = null
    s.pendingMfaBaseUrl = null
    if (s.status === 'mfa-required') {
      s.status = s.store.getSessionToken() ? 'signed-in' : 'signed-out'
      s.lastError = null
      this.#emitStateChanged(s)
    }
    return this.getState()
  }

  async restoreSession(): Promise<SvcPlusAccountPublicState> {
    const s = getInternals(this)
    const token = s.store.getSessionToken()
    if (!token) {
      s.status = 'signed-out'
      s.syncStatus = 'idle'
      return this.getState()
    }

    const client = this.#createClient(s, s.accountsBaseUrl)
    try {
      const session = await client.loadSession(token)
      await s.store.saveUserProfile(session.user)
      s.status = 'signed-in'
      s.lastError = null
      return await this.syncProfile()
    } catch (error) {
      if (error instanceof AccountsSvcPlusError && error.statusCode === 401) {
        await this.signOut()
        s.lastError = 'Session expired. Please sign in again.'
        this.ctx.emit('svcplus-account/session-expired')
        this.#emitStateChanged(s)
        return this.getState()
      }
      s.lastError = this.#formatError(error)
      this.#emitStateChanged(s)
      return this.getState()
    }
  }

  async syncProfile(): Promise<SvcPlusAccountPublicState> {
    const s = getInternals(this)
    const token = s.store.getSessionToken()
    if (!token || s.status !== 'signed-in') {
      await s.store.clearBridgeToken()
      s.syncStatus = 'idle'
      this.#emitStateChanged(s)
      return this.getState()
    }

    s.syncStatus = 'syncing'
    s.lastError = null
    this.#emitStateChanged(s)

    const client = this.#createClient(s, s.accountsBaseUrl)
    try {
      const synced = await client.syncProfile(token)
      s.syncedSessionContext = synced.sessionContext ?? null
      await s.store.saveBridgeSync({
        bridgeToken: synced.bridgeToken,
        services: {
          bridgeServerUrl: synced.bridgeServerUrl,
        },
        syncedAtMs: synced.syncedAtMs,
      })

      if (!synced.bridgeToken) {
        s.syncStatus = 'missing-bridge-token'
        s.lastError = 'Bridge authorization token (BRIDGE_AUTH_TOKEN) is unavailable'
      } else if (!synced.bridgeServerUrl) {
        s.syncStatus = 'error'
        s.lastError = 'Bridge server URL is unavailable in synced profile'
      } else {
        s.syncStatus = 'ready'
        s.lastError = null
      }

      this.#emitStateChanged(s)
      return this.getState()
    } catch (error) {
      if (error instanceof AccountsSvcPlusError && error.statusCode === 401) {
        await this.signOut()
        s.lastError = 'Session expired. Please sign in again.'
        this.ctx.emit('svcplus-account/session-expired')
        this.#emitStateChanged(s)
        return this.getState()
      }
      // Never retain stale BRIDGE_AUTH_TOKEN if sync failed.
      await s.store.clearBridgeToken()
      s.syncStatus = 'error'
      s.lastError = this.#formatError(error)
      this.#emitStateChanged(s)
      return this.getState()
    }
  }

  async signOut(): Promise<SvcPlusAccountPublicState> {
    const s = getInternals(this)
    // Immediately mark signed-out synchronously so concurrent callers see disconnected state right away.
    s.status = 'signed-out'
    s.syncStatus = 'idle'
    s.pendingMfaToken = null
    s.pendingMfaBaseUrl = null
    s.syncedSessionContext = null
    s.lastCloudSyncAtMs = null
    s.lastCloudSyncError = null
    s.lastError = null
    s.cloudBridgeCache.clear()

    await s.store.clearAll()

    this.ctx.emit('svcplus-account/signed-out')
    this.#emitStateChanged(s)
    return this.getState()
  }

  #createClient(s: AccountServiceInternals, baseUrl: string): AccountsSvcPlusClient {
    if (s.clientFactory) {
      return s.clientFactory(baseUrl)
    }
    return new AccountsSvcPlusClient({
      baseUrl,
      ...(s.fetchFn ? { fetchFn: s.fetchFn } : {}),
      timeoutMs: s.requestTimeoutMs,
    })
  }

  #formatError(error: unknown, extraSecrets: readonly string[] = []): string {
    const raw = error instanceof Error ? error.message : String(error)
    return redactSecrets(raw, [...this.getKnownSecretsForRedaction(), ...extraSecrets])
  }

  #emitStateChanged(s: AccountServiceInternals): void {
    const snapshot = this.getState()
    const tenantContext = this.getTenantSessionContext()
    this.ctx.emit('svcplus-account/state-changed', snapshot)
    this.ctx.emit('svcplus-account/tenant-context-changed', tenantContext)
    for (const listener of s.listeners) {
      try {
        listener(snapshot)
      } catch {
        // Isolate subscriber errors so all listeners receive sign-out/state updates.
      }
    }
  }
}

export function apply(ctx: Context, config: Partial<SvcPlusAccountConfig> = {}): void {
  const service = new SvcPlusAccountService(ctx, config)
  let connectionRef: unknown
  let authSvcRef: unknown
  onServiceAvailable(ctx, 'connection:authentication', (authCtx) => {
    authSvcRef = (authCtx as unknown as { get?: (key: string) => unknown }).get?.('connection:authentication')
    return () => {
      authSvcRef = undefined
    }
  })
  onServiceAvailable(ctx, 'connection', (connCtx) => {
    connectionRef = (connCtx as unknown as { get?: (key: string) => unknown }).get?.('connection')
      ?? (connCtx as unknown as { connection?: unknown }).connection
    return () => {
      connectionRef = undefined
    }
  })
  onServiceAvailable(ctx, 'webServer', (webCtx) => {
    const disposeRoutes = applyAccountRoutes(webCtx, { service })
    // The main host owns browser SSO and admits each workspace proxy request.
    const disposeSso = process.env.DSH_WORKSPACES_MODE === 'space' ? undefined : applyReverseSsoMiddleware(webCtx, {
      getConnection: () => connectionRef,
      getAuthService: () => authSvcRef,
    })
    return () => {
      disposeSso?.()
      disposeRoutes()
    }
  })

  ctx.effect(() => {
    void service.initialize({ restoreSession: config.restoreOnStartup !== false })
    return () => {}
  }, 'dsh-xworkmate-account: startup')
}
