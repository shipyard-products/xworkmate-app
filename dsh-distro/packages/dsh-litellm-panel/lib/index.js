/**
 * Host half. Loopback & verified Cloud-Web routes serve the sidebar page.
 * Enabled MCP rows mount @deepseek-ai/dsh-mcp-client as child plugins.
 * Account-backed Vault KV sync flows strictly through dsh-xworkmate-account (`svcplusAccount`).
 */
import { createSupervisor, denyReason, loadMcpPlugin } from './mcp.js'
import {
  createHandler,
  createUsageHandler,
  createVaultHandler,
  ROUTE_PATH,
  USAGE_ROUTE_PATH,
  VAULT_ROUTE_PATH,
} from './routes.js'
import { setHubSkillsActive } from './skills.js'
import { observeModelCall, skillNameFromArgs } from './spend.js'
import { createStore, KEY_ENV, publishKey, resolveHome } from './store.js'

export const name = 'dsh-litellm-panel'
export const inject = ['webServer', 'configEditor', 'tools', 'credentials']

const VAULT_ALLOWED_ENVS = new Set(['prod', 'uat'])
const VAULT_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/
export const HYDRATE_VAULT_KEYS = Object.freeze([
  'LITELLM_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_AI_STUDIO_API_KEY',
  'NVIDIA_API_KEY',
  'OLLAMA_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
])

function resolveVaultEnv(env = process.env) {
  const candidate = String(env.XWORKMATE_VAULT_ENV || 'prod').trim().toLowerCase()
  return VAULT_ALLOWED_ENVS.has(candidate) ? candidate : 'prod'
}

function redactText(text, secrets) {
  let out = String(text || '')
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 4) out = out.split(s).join('[REDACTED]')
  }
  return out
}

function expandSecretTargets(keyName) {
  if (keyName === 'GEMINI_API_KEY' || keyName === 'GOOGLE_AI_STUDIO_API_KEY') {
    return ['GEMINI_API_KEY', 'GOOGLE_AI_STUDIO_API_KEY']
  }
  if (keyName === 'LITELLM_API_KEY' || keyName === KEY_ENV) {
    return ['LITELLM_API_KEY', KEY_ENV]
  }
  return [keyName]
}

export function apply(ctx, config = {}) {
  const home = typeof config.dshHome === 'string' && config.dshHome ? config.dshHome : resolveHome()
  if (config.dshHome !== undefined && typeof config.dshHome !== 'string') {
    throw new Error('dsh-litellm-panel: dshHome must be a string')
  }
  const store = createStore(home)
  const runtime = { observe: true, servers: [] }
  const hydratedVaultKeys = new Set()
  let hydratingPromise = null
  let lastHydratedKey = ''

  const supervisor = createSupervisor({
    start: async (mcpConfig) => {
      const plugin = await loadMcpPlugin()
      if (!ctx || typeof ctx.plugin !== 'function') throw new Error('当前宿主不能挂载子插件')
      return ctx.plugin(plugin, mcpConfig)
    },
  })

  const getAccountService = () => {
    try {
      return typeof ctx?.get === 'function' ? ctx.get('svcplusAccount') : ctx?.svcplusAccount
    } catch {
      return undefined
    }
  }

  const getTenantSessionContext = () => {
    const svc = getAccountService()
    if (svc && typeof svc.getTenantSessionContext === 'function') {
      return svc.getTenantSessionContext()
    }
    return null
  }

  const invokeCloudSync = async (method, params, req) => {
    const svc = getAccountService()
    if (!svc || typeof svc.invokeCloudSync !== 'function') {
      throw Object.assign(new Error('当前环境未挂载 XWorkmate 账号同步服务（svcplusAccount）'), { status: 503 })
    }
    return req ? svc.invokeCloudSync(method, params, { req }) : svc.invokeCloudSync(method, params)
  }

  const setRuntimeSecret = async (keyName, value) => {
    if (!keyName || !value) return
    const targets = expandSecretTargets(keyName)
    for (const targetKey of targets) {
      process.env[targetKey] = value
      hydratedVaultKeys.add(targetKey)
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
  }

  const unsetRuntimeSecret = async (keyName) => {
    if (!keyName) return
    const targets = expandSecretTargets(keyName)
    for (const targetKey of targets) {
      delete process.env[targetKey]
      hydratedVaultKeys.delete(targetKey)
      try {
        if (ctx && ctx.credentials && typeof ctx.credentials.unset === 'function') {
          await ctx.credentials.unset(targetKey)
        }
      } catch (err) {
        warn(ctx, new Error(`credentials.unset failed for ${targetKey}: ${err?.message || err}`))
      }
    }
  }

  const hydrateFromAccountVault = async (options = {}) => {
    if (hydratingPromise) return hydratingPromise
    const svc = getAccountService()
    if (!svc || typeof svc.invokeCloudSync !== 'function') return { hydrated: 0, skipped: 'no-service' }
    const env = options.env && VAULT_ALLOWED_ENVS.has(options.env) ? options.env : resolveVaultEnv()
    const tenantCtx = getTenantSessionContext()
    const hydrationTag = `${tenantCtx?.tenantId || ''}:${tenantCtx?.userId || ''}:${env}`
    if (!options.force && lastHydratedKey === hydrationTag && hydratedVaultKeys.size > 0) {
      return { hydrated: hydratedVaultKeys.size, skipped: 'already-hydrated' }
    }

    hydratingPromise = (async () => {
      let hydrated = 0
      try {
        const listed = await svc.invokeCloudSync('xworkmate.vault.secret.list', { env, category: 'cli' })
        const rawKeys = Array.isArray(listed?.keys)
          ? listed.keys
          : Array.isArray(listed?.items)
            ? listed.items.map(item => item?.key)
            : []
        const keys = [...new Set(rawKeys.filter(k => typeof k === 'string' && VAULT_KEY_RE.test(k.trim().toUpperCase())).map(k => k.trim().toUpperCase()))]
        const fetchKeys = keys.length > 0 ? keys : []
        let litellmHydrated = false
        for (const keyName of fetchKeys) {
          try {
            const secret = await svc.invokeCloudSync('xworkmate.vault.secret.get', { env, category: 'cli', key: keyName })
            const val = typeof secret?.value === 'string' ? secret.value.trim() : ''
            if (!val) continue
            await setRuntimeSecret(keyName, val)
            hydrated += 1
            if (keyName === 'LITELLM_API_KEY' || keyName === KEY_ENV) {
              litellmHydrated = true
            }
          } catch (err) {
            warn(ctx, new Error(`vault hydrate skipped for ${keyName}: ${err?.message || err}`))
          }
        }
        if (litellmHydrated) {
          // Zero-disk enforcement: once account Vault supplies the gateway key, drop any stale local file.
          await store.clearKey().catch(() => {})
          const state = await store.read().catch(() => null)
          if (state && state.litellm.enabled !== false) {
            await supervisor.reconcile(state.mcpServers).catch(err => warn(ctx, err))
          }
        }
        lastHydratedKey = hydrationTag
        return { hydrated, env }
      } catch (err) {
        warn(ctx, new Error(`vault hydrate failed: ${err?.message || err}`))
        return { hydrated, error: err?.message || String(err) }
      } finally {
        hydratingPromise = null
      }
    })()

    return hydratingPromise
  }

  const wipeAccountSecrets = async () => {
    lastHydratedKey = ''
    const keysToClear = [...hydratedVaultKeys]
    hydratedVaultKeys.clear()
    for (const keyName of keysToClear) {
      delete process.env[keyName]
      try {
        if (ctx && ctx.credentials && typeof ctx.credentials.unset === 'function') {
          await ctx.credentials.unset(keyName)
        }
      } catch (err) {
        warn(ctx, new Error(`credentials.unset failed for ${keyName}: ${err?.message || err}`))
      }
    }
    await store.clearKey().catch(() => {})
    await supervisor.stopAll().catch(err => warn(ctx, err))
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
    hydrateFromAccountVault,
    wipeAccountSecrets,
    async onKey(key) {
      publishKey(key, process.env, { force: true })
      hydratedVaultKeys.add(KEY_ENV)
      try {
        if (ctx && ctx.credentials && typeof ctx.credentials.set === 'function') {
          await ctx.credentials.set(KEY_ENV, key)
        }
      } catch (err) {
        warn(ctx, err)
      }
    },
    onVaultSecretSync: setRuntimeSecret,
    onVaultSecretDelete: unsetRuntimeSecret,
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
    const disposeVault = server.register({
      kind: 'exact',
      path: VAULT_ROUTE_PATH,
      handler: createVaultHandler(sharedDeps),
    })
    return () => {
      for (const dispose of [disposeVault, disposeUsage, disposeMain]) {
        try {
          if (typeof dispose === 'function') dispose()
        } catch {
          // Unregister is best-effort.
        }
      }
    }
  }

  const arm = () => {
    let stopRoute = () => {}
    let stopEvents = () => {}
    let stopGuard = () => {}
    const disposers = []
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
        const pushDispose = (fn) => {
          if (typeof fn === 'function') disposers.push(fn)
        }
        pushDispose(ctx.on('llm/stream', (options, next) => {
          if (runtime.observe) rememberCall(store, options)
          return typeof next === 'function' ? next() : undefined
        }))
        pushDispose(ctx.on('tools/result', (execution, next) => {
          if (runtime.observe) rememberSkill(store, execution)
          return typeof next === 'function' ? next() : undefined
        }))
        pushDispose(ctx.on('svcplus-account/state-changed', (state) => {
          if (state && state.status === 'signed-in' && state.syncStatus === 'ready') {
            void hydrateFromAccountVault()
          }
        }))
        pushDispose(ctx.on('svcplus-account/signed-out', () => {
          void wipeAccountSecrets()
        }))
        pushDispose(ctx.on('svcplus-account/session-expired', () => {
          void wipeAccountSecrets()
        }))
        stopEvents = () => {
          while (disposers.length > 0) {
            const dispose = disposers.pop()
            try { dispose() } catch { /* best-effort */ }
          }
          stopGuard()
        }
      }
    } catch (err) {
      warn(ctx, err)
    }
    let disposed = false
    const boot = refreshGuardSource()
      .then(async (state) => {
        const accountState = getAccountService()?.getState?.()
        if (accountState && accountState.status === 'signed-in' && accountState.syncStatus === 'ready') {
          await hydrateFromAccountVault()
        } else {
          const key = await store.readKey()
          if (key) await deps.onKey(key)
        }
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
