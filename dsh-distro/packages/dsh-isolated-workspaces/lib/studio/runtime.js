import fs from 'node:fs'

// All import specifiers are constants. Never use request data as a module or file path.
const spaceModules = {
  presets: () => import('./presets.js'),
  flows: () => import('./flows.js'),
  knowledge: () => import('./knowledge.js'),
  dashboard: () => import('./dashboard.js'),
}
const mainModules = {
  teams: () => import('./teams.js'),
  subscriptions: () => import('./subscriptions.js'),
  portable: () => import('./portable.js'),
}
export const STUDIO_MAIN_KEYS = Object.freeze(Object.keys(mainModules))
export const STUDIO_SPACE_KEYS = Object.freeze(Object.keys(spaceModules))
export function createStudio(options) {
  const { policy, registry } = options
  const local = Boolean(policy)
  const loaders = local ? spaceModules : mainModules
  const loaded = new Map(), errors = new Map()
  const controller = new AbortController()
  const stopped = () => controller.signal.aborted
  function isAdvanced(id) {
    if (stopped()) return false
    if (local) return policy.isStudio()
    const record = id && registry.get(id)
    // Management modules are independent of role availability (Q10).
    return Boolean(record && !record.archived && record.id === id)
  }
  function module(key) {
    return stopped() || (local && !policy.isStudio(key)) ? undefined : loaded.get(key)
  }
  const env = { ...options, module, isAdvanced, signal: controller.signal }
  const ready = Promise.all(Object.keys(loaders).map(async key => {
    if (local && !policy.isStudio(key) && !(key === 'presets' && !policy.safeMode && options.restorePresets)) return
    try {
      const entry = await loaders[key]()
      if (stopped()) return
      const instance = entry.createModule(local ? {...env,isAdvanced:()=>!stopped() && policy.isStudio(key)} : env)
      if (typeof instance?.dispatch !== 'function') throw Error('模块接口不兼容')
      loaded.set(key, instance)
    } catch (e) {
      errors.set(key, e.code || 'initialization-failed')
      options.ctx?.logger?.warn?.('[studio] %s: %s', key, errors.get(key))
    }
  }))
  function check(key) {
    if (stopped() || (local && !isAdvanced())) throw Error('空间增强未启用，切换后请重载空间')
    if (typeof key !== 'string' || !Object.hasOwn(loaders, key)) throw Error('当前入口不支持该模块')
    if (local && !policy.isStudio(key)) throw Error('该模块已停用，重新开启后请重载空间')
  }
  async function dispatch(key, args = {}, caller = {}) {
    check(key)
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('工作台参数必须是对象')
    await ready
    check(key)
    if (!loaded.has(key)) throw Error(`模块 ${key} 不可用：${errors.get(key) || '未加载'}`)
    const source = caller.source === 'ui' ? 'ui' : 'ai'
    const signal = caller.signal ? AbortSignal.any([controller.signal, caller.signal]) : controller.signal
    signal.throwIfAborted()
    // Team drafts belong to the hall, not the transient main Host. Do not
    // forward an already cancelled action to that independent process.
    if (!local && key === 'teams' && options.bridge) return options.bridge({kind:'teams',args,source,sessionId:caller.sessionId})
    return loaded.get(key).dispatch(args, { ...caller, source, signal })
  }
  async function serve(req, res, route, readBody, json) {
    const match = /^\/studio\/([a-z]+)(\.mjs)?$/.exec(route)
    if (!match) return json(res, 404, {ok:false, error:'未知工作台入口'})
    const [, key, asset] = match
    if (stopped() || !Object.hasOwn(loaders, key) || (local && !policy.isStudio(key))) return json(res, 403, {ok:false, error:'当前模式未开放此模块'})
    if (asset && req.method === 'GET') {
      const bytes = fs.readFileSync(new URL(`./${key}.client.js`, import.meta.url))
      res.writeHead(200, {'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'})
      return res.end(bytes)
    }
    if (asset || req.method !== 'POST') return json(res,405,{ok:false,error:'请求方式错误'})
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
        (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)) {
      return json(res,403,{ok:false,error:'请从当前工作台操作'})
    }
    const body = await readBody(req)
    const result = await dispatch(key, body, {source:'ui',sessionId:local ? body?.sessionId : undefined})
    return json(res, result?.ok === false ? 400 : 200, result)
  }
  async function dispose() {
    if (stopped()) return
    controller.abort()
    await ready
    for (const [key, instance] of [...loaded].reverse()) {
      try { await instance.dispose?.() } catch { options.ctx?.logger?.warn?.('[studio] %s 释放失败', key) }
    }
    loaded.clear()
  }
  return { module, dispatch, serve, ready, dispose, isAdvanced,
    status: () => ({active: local ? isAdvanced() : !stopped(), loaded: [...loaded.keys()], failures:Object.fromEntries(errors),
      disabled: local && isAdvanced() ? STUDIO_SPACE_KEYS.filter(k=>!policy.isStudio(k)) : []}),
    async syncMode() { await ready; if (!stopped()) await loaded.get('presets')?.syncMode?.() },
  }
}
