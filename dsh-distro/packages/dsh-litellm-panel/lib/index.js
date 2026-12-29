/**
 * Host half. Loopback routes serve the sidebar page.
 * Enabled MCP rows mount @deepseek-ai/dsh-mcp-client as child plugins.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createSupervisor, denyReason, loadMcpPlugin } from './mcp.js'
import { createHandler, createUsageHandler, ROUTE_PATH, USAGE_ROUTE_PATH } from './routes.js'
import { setHubSkillsActive } from './skills.js'
import { observeModelCall, skillNameFromArgs } from './spend.js'
import { createStore, KEY_ENV, publishKey, resolveHome } from './store.js'

export const name = 'dsh-litellm-panel'
export const inject = ['webServer', 'configEditor', 'tools', 'credentials']

export function apply(ctx, config = {}) {
  const home = typeof config.dshHome === 'string' && config.dshHome ? config.dshHome : resolveHome()
  if (config.dshHome !== undefined && typeof config.dshHome !== 'string') {
    throw new Error('dsh-litellm-panel: dshHome must be a string')
  }
  const store = createStore(home)
  const runtime = { observe: true, servers: [] }
  const supervisor = createSupervisor({
    start: async (mcpConfig) => {
      const plugin = await loadMcpPlugin()
      if (!ctx || typeof ctx.plugin !== 'function') throw new Error('当前宿主不能挂载子插件')
      return ctx.plugin(plugin, mcpConfig)
    },
  })
  const getTenantSessionContext = () => {
    try {
      const svc = typeof ctx?.get === 'function' ? ctx.get('svcplusAccount') : ctx?.svcplusAccount
      if (svc && typeof svc.getTenantSessionContext === 'function') {
        return svc.getTenantSessionContext()
      }
    } catch {
      // Optional dependency; ignore when account service is not mounted.
    }
    return null
  }
  const cloudBridgeCache = new Map()
  const CLOUD_BRIDGE_CACHE_TTL_MS = 30_000
  const CLOUD_BRIDGE_TIMEOUT_MS = 15_000
  const parseCookieValue = (cookieHeader, targetName) => {
    if (typeof cookieHeader !== 'string' || !cookieHeader) return ''
    for (const part of cookieHeader.split(';')) {
      const idx = part.indexOf('=')
      if (idx === -1) continue
      const key = part.slice(0, idx).trim()
      if (key === targetName) return part.slice(idx + 1).trim()
    }
    return ''
  }
  const redactText = (text, secrets) => {
    let out = String(text || '')
    for (const s of secrets) {
      if (typeof s === 'string' && s.length >= 4) out = out.split(s).join('[REDACTED]')
    }
    return out
  }
  const resolveCloudBridgeCredentials = async (xcSession, fetchImpl) => {
    const cacheKey = createHash('sha256').update(xcSession).digest('hex')
    const now = Date.now()
    const cached = cloudBridgeCache.get(cacheKey)
    if (cached && cached.expiresAt > now) return cached.value
    const accountsBaseUrl = (process.env.DSH_ACCOUNTS_SSO_BASE_URL || 'https://accounts.svc.plus').trim().replace(/\/+$/, '')
    const defaultBridgeBaseUrl = (process.env.XWORKMATE_BRIDGE_URL || 'https://xworkmate-cloud.svc.plus').trim().replace(/\/+$/, '')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CLOUD_BRIDGE_TIMEOUT_MS)
    let resp
    try {
      resp = await fetchImpl(`${accountsBaseUrl}/api/auth/xworkmate/profile/sync`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          cookie: `xc_session=${xcSession}`,
        },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
    if (!resp.ok) {
      throw Object.assign(new Error(`无法从 accounts.svc.plus 同步 Cloud Bridge 凭证（HTTP ${resp.status}）`), { status: resp.status === 401 ? 401 : 502 })
    }
    const payload = await resp.json().catch(() => null)
    const obj = payload && typeof payload === 'object' ? payload : {}
    const creds = obj.credentials && typeof obj.credentials === 'object' ? obj.credentials : {}
    const bridgeCred = creds.bridge && typeof creds.bridge === 'object' ? creds.bridge : {}
    const services = obj.services && typeof obj.services === 'object' ? obj.services : {}
    const endpoints = obj.endpoints && typeof obj.endpoints === 'object' ? obj.endpoints : {}
    const profile = obj.profile && typeof obj.profile === 'object' ? obj.profile : {}
    const bridgeToken = [bridgeCred.token, obj.bridgeToken, obj.BRIDGE_AUTH_TOKEN, creds.bridgeToken]
      .find((v) => typeof v === 'string' && v.trim().length > 0)?.trim() || ''
    if (!bridgeToken) {
      throw Object.assign(new Error('accounts.svc.plus profile/sync 未返回 BRIDGE_AUTH_TOKEN'), { status: 401 })
    }
    const rawBase = [obj.bridgeServerUrl, obj.BRIDGE_SERVER_URL, services.bridge, endpoints.bridge, profile.bridgeServerUrl, defaultBridgeBaseUrl]
      .find((v) => typeof v === 'string' && v.trim().length > 0)?.trim() || defaultBridgeBaseUrl
    const bridgeRpcUrl = `${rawBase.replace(/\/+$/, '').replace(/\/acp\/rpc$/, '')}/acp/rpc`
    const value = { bridgeRpcUrl, bridgeToken }
    if (cloudBridgeCache.size > 128) {
      for (const [k, entry] of cloudBridgeCache.entries()) {
        if (entry.expiresAt <= now) cloudBridgeCache.delete(k)
      }
    }
    cloudBridgeCache.set(cacheKey, { value, expiresAt: now + CLOUD_BRIDGE_CACHE_TTL_MS })
    return value
  }
  const rpcErrorStatus = (code) => {
    if (code === -32003) return 403
    if (code === -32001 || code === -32002) return 401
    if (code === -32602) return 400
    return 502
  }
  const invokeCloudSync = async (method, params, req) => {
    const sso = req?.[Symbol.for('xworkmate.cloudSsoSession')]
    const xcSession = parseCookieValue(req?.headers?.cookie, 'xc_session')
    if (sso?.authenticated === true && xcSession) {
      const fetchImpl = typeof deps.fetch === 'function' ? deps.fetch : globalThis.fetch
      const { bridgeRpcUrl, bridgeToken } = await resolveCloudBridgeCredentials(xcSession, fetchImpl)
      const secrets = [bridgeToken, xcSession, typeof params?.value === 'string' ? params.value : '']
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), CLOUD_BRIDGE_TIMEOUT_MS)
      let resp
      try {
        resp = await fetchImpl(bridgeRpcUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            authorization: `Bearer ${bridgeToken}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: randomUUID(),
            method,
            params: params || {},
          }),
          signal: controller.signal,
        })
      } catch (err) {
        const msg = err && err.name === 'AbortError'
          ? '调用 Cloud Bridge /acp/rpc 超时'
          : redactText(err?.message || err, secrets)
        throw Object.assign(new Error(msg), { status: 502 })
      } finally {
        clearTimeout(timer)
      }
      const data = await resp.json().catch(() => null)
      if (!resp.ok) {
        const errMsg = data?.error?.message || data?.error || `Cloud Bridge 返回 HTTP ${resp.status}`
        throw Object.assign(new Error(redactText(errMsg, secrets)), { status: resp.status >= 400 && resp.status < 600 ? resp.status : 502 })
      }
      if (data && data.error) {
        const code = typeof data.error.code === 'number' ? data.error.code : -32000
        const msg = data.error.message || `RPC error ${code}`
        throw Object.assign(new Error(redactText(msg, secrets)), { status: rpcErrorStatus(code), code })
      }
      return data?.result
    }
    const svc = typeof ctx?.get === 'function' ? ctx.get('svcplusAccount') : ctx?.svcplusAccount
    if (!svc || typeof svc.invokeCloudSync !== 'function') {
      throw Object.assign(new Error('当前环境未挂载 XWorkmate 账号同步服务（svcplusAccount）'), { status: 503 })
    }
    return svc.invokeCloudSync(method, params)
  }
  const deps = {
    store,
    supervisor,
    home,
    cwd: config.projectRoot,
    projectRoot: typeof config.projectRoot === 'string' ? config.projectRoot : undefined,
    editor: null,
    guard: null,
    fetch: globalThis.fetch,
    getTenantSessionContext,
    invokeCloudSync,
    async onKey(key) {
      publishKey(key, process.env, { force: true })
      try {
        if (ctx && ctx.credentials && typeof ctx.credentials.set === 'function') {
          await ctx.credentials.set(KEY_ENV, key)
        }
      } catch (err) {
        warn(ctx, err)
      }
    },
    async onVaultSecretSync(keyName, value) {
      if (!keyName || !value) return
      const targets = (keyName === 'GEMINI_API_KEY' || keyName === 'GOOGLE_AI_STUDIO_API_KEY')
        ? ['GEMINI_API_KEY', 'GOOGLE_AI_STUDIO_API_KEY']
        : [keyName]
      for (const targetKey of targets) {
        process.env[targetKey] = value
      }
      if (keyName === 'LITELLM_API_KEY' || keyName === KEY_ENV) {
        publishKey(value, process.env, { force: true })
      }
      for (const targetKey of targets) {
        try {
          if (ctx && ctx.credentials && typeof ctx.credentials.set === 'function') {
            await ctx.credentials.set(targetKey, value)
          }
        } catch (err) {
          warn(ctx, new Error(`credentials.set failed for ${targetKey}: ${redactText(err?.message || err, [value])}`))
        }
      }
    },
    async onVaultSecretDelete(keyName) {
      if (!keyName) return
      const targets = (keyName === 'GEMINI_API_KEY' || keyName === 'GOOGLE_AI_STUDIO_API_KEY')
        ? ['GEMINI_API_KEY', 'GOOGLE_AI_STUDIO_API_KEY']
        : [keyName]
      for (const targetKey of targets) {
        delete process.env[targetKey]
        try {
          if (ctx && ctx.credentials && typeof ctx.credentials.unset === 'function') {
            await ctx.credentials.unset(targetKey)
          }
        } catch (err) {
          warn(ctx, new Error(`credentials.unset failed for ${targetKey}: ${err?.message || err}`))
        }
      }
    },
    touch(state) {
      runtime.servers = state.mcpServers
      runtime.observe = state.observeModelCalls !== false
    },
  }

  const refreshGuardSource = async () => {
    const state = await store.read()
    runtime.observe = state.observeModelCalls
    runtime.servers = state.mcpServers
    return state
  }

  const registerRoute = (server) => {
    if (!server || typeof server.register !== 'function') return undefined
    const sharedDeps = {
      ...deps,
      get editor() {
        if (!ctx) return null
        try {
          return ctx.configEditor || null
        } catch {
          return null
        }
      },
    }
    const disposeMain = server.register({
      kind: 'exact',
      path: ROUTE_PATH,
      handler: createHandler(sharedDeps),
    })
    const disposeUsage = server.register({
      kind: 'exact',
      path: USAGE_ROUTE_PATH,
      handler: createUsageHandler(sharedDeps),
    })
    return () => {
      try {
        if (typeof disposeUsage === 'function') disposeUsage()
      } catch {
        // Unregister is best-effort.
      }
      try {
        if (typeof disposeMain === 'function') disposeMain()
      } catch {
        // Unregister is best-effort.
      }
    }
  }

  const arm = () => {
    let stopRoute = () => {}
    let stopEvents = () => {}
    let stopGuard = () => {}
    try {
      if (ctx && typeof ctx.tools?.guard === 'function') {
        deps.guard = true
        const dispose = ctx.tools.guard(execution => denyReason(runtime.servers, execution))
        if (typeof dispose === 'function') {
          let spent = false
          stopGuard = () => {
            if (spent) return
            spent = true
            dispose()
          }
        }
      }
    } catch (err) {
      warn(ctx, err)
    }
    try {
      if (ctx && typeof ctx.on === 'function') {
        const dispose = ctx.on('llm/stream', (options, next) => {
          if (runtime.observe) rememberCall(store, options)
          return typeof next === 'function' ? next() : undefined
        })
        const disposeSkill = ctx.on('tools/result', (execution, next) => {
          if (runtime.observe) rememberSkill(store, execution)
          return typeof next === 'function' ? next() : undefined
        })
        stopEvents = () => {
          if (typeof dispose === 'function') dispose()
          if (typeof disposeSkill === 'function') disposeSkill()
          stopGuard()
        }
      }
    } catch (err) {
      warn(ctx, err)
    }
    let disposed = false
    const boot = refreshGuardSource()
      .then(async (state) => {
        const key = await store.readKey()
        if (key) await deps.onKey(key)
        if (disposed) return
        try {
          await setHubSkillsActive({ home }, state.hub, state.litellm.enabled !== false)
        } catch (err) {
          warn(ctx, err)
        }
        if (disposed) return
        if (state.litellm.enabled !== false) await supervisor.reconcile(state.mcpServers)
        if (disposed) await supervisor.stopAll()
      })
      .catch(err => warn(ctx, err))
    if (ctx && typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        disposed = true
        stopRoute()
        stopEvents()
        stopGuard()
        supervisor.stopAll().catch(err => warn(ctx, err))
      })
    }
    void boot
    return { boot, setRoute(dispose) { stopRoute = dispose || (() => {}) } }
  }

  let started
  try {
    started = arm()
  } catch (err) {
    warn(ctx, err)
    started = { setRoute() {} }
  }
  const attach = (server) => {
    try {
      const dispose = registerRoute(server)
      started.setRoute(dispose)
      return dispose
    } catch (err) {
      warn(ctx, err)
      return undefined
    }
  }
  if (ctx && ctx.webServer && typeof ctx.effect === 'function') {
    ctx.effect(() => attach(ctx.webServer), 'dsh-litellm-panel: route')
    return
  }
  if (ctx && typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], (ready) => attach(ready && ready.webServer))
    } catch (err) {
      warn(ctx, err)
    }
  }
}

function rememberCall(store, options) {
  const row = observeModelCall(options)
  if (!row) return
  store.appendTrace({ kind: 'model', ...row }).catch(() => {})
}

function rememberSkill(store, execution) {
  if (!execution || execution.name !== 'skill') return
  const skill = skillNameFromArgs(execution.arguments)
  if (!skill) return
  const sessionId = execution.agent && (execution.agent.sessionId || execution.agent.session && execution.agent.session.id)
  store.appendTrace({
    kind: 'skill',
    skill,
    sessionId: typeof sessionId === 'string' ? sessionId : null,
    at: new Date().toISOString(),
  }).catch(() => {})
}

function warn(ctx, err) {
  const logger = ctx && ctx.logger
  const sink = (logger && (logger.warn || logger.info)) || console.warn
  try {
    sink.call(logger || console, `[dsh-litellm-panel] ${err instanceof Error ? err.message : String(err)}`)
  } catch {
    // A log failure must not stop the host.
  }
}
