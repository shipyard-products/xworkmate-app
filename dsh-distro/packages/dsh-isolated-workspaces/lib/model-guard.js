/**
 * 模型白名单 6 层全链路强约束防线（Q19 + Q46 + P0-04 实锤）。
 *
 * 前 3 层由 generator.js 在配置生成期落地（agent-default-model、subagent-model-selection-settings 等）；
 * 本模块在空间 Host 运行期落地第 4–6 层：
 * - 第 4 层：包装过滤 `ctx.llm.listModels()`，截断 `llm-deepseek-account` 远端动态拉取的非白名单模型，
 *   让前端模型下拉框永远只展示白名单内模型；
 * - 第 5 层：在 Agent 固定本步模型前选路。普通会话沿用默认回退，角色会话只走显式路由；
 * - 第 6 层：在 `agent/pre-step` 和 `llm/stream` 复核。无会话标识的后台调用只适用空间规则。
 */

/**
 * 归一化模型标识符为 `provider/model` 形态用于白名单匹配。
 * 同时兼容仅传 bare modelId（如 `deepseek-flash`）的宽松匹配。
 * @param {string} provider
 * @param {string} model
 * @returns {string}
 */
export function formatModelKey(provider, model) {
  const p = String(provider || '').trim()
  const m = String(model || '').trim()
  if (!p) return m
  if (m.startsWith(`${p}/`)) return m
  return `${p}/${m}`
}

/**
 * 将 `provider/model` 字符串拆分为 `{ provider, model }`。
 * @param {string} fullKey
 * @returns {{ provider: string | null, model: string }}
 */
export function parseModelKey(fullKey) {
  const raw = String(fullKey || '').trim()
  const idx = raw.indexOf('/')
  if (idx <= 0) return { provider: null, model: raw }
  return { provider: raw.slice(0, idx), model: raw.slice(idx + 1) }
}

/**
 * 判断某个 `{ provider, model }` 是否命中空间模型白名单。
 * @param {string[]} allowedList 白名单列表（空数组表示未限制）
 * @param {string} provider
 * @param {string} model
 * @returns {boolean}
 */
export function isModelAllowed(allowedList, provider, model) {
  if (!Array.isArray(allowedList) || allowedList.length === 0) return true
  if (allowedList.includes('*')) return true
  const full = exactKey(provider, model)
  // The provider prefix is not part of a bare ID. Never reinterpret a nested
  // model ID as a qualified grant for a different provider.
  return (full !== null && allowedList.includes(full)) ||
    (typeof model === 'string' && !!model && !model.includes('/') && allowedList.includes(model))
}

// 角色按二元组匹配。模型 ID 本身可以带 '/'，甚至以同名 provider/ 开头，不能用 formatModelKey 去重。
function exactKey(provider, model) {
  if (typeof provider !== 'string' || !provider || provider.includes('/') || provider.trim() !== provider) return null
  if (typeof model !== 'string' || !model || model.trim() !== model) return null
  return `${provider}/${model}`
}

function sessionOf(agent) {
  return agent?.session?.id || agent?.session?.header?.id || agent?.id || ''
}

/**
 * 在空间 Host 上安装模型白名单运行期防线（第 4/5/6 层）。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {() => object | null} opts.getSpaceRecord 读取最新空间配置
 * @param {(sessionId: string) => {routes?: {from: string, to: string}[], modelPreference?: string} | null} [opts.getRolePolicy] 同步读取当前会话角色；未选择返回 null
 */
export function installModelGuard(opts) {
  const { ctx, getSpaceRecord, getRolePolicy } = opts
  const disposers = []
  const trackedAgents = new Set()
  /** 最近发生的自动回退通知（供前端展示提示条） */
  const fallbackNotices = []

  function getPolicy() {
    let rec
    try { rec = getSpaceRecord?.() } catch { /* fail closed without exposing storage errors */ }
    const readable = !!rec && typeof rec === 'object' && !Array.isArray(rec) && !rec.then && !rec.archived &&
      (rec.models == null || (typeof rec.models === 'object' && !Array.isArray(rec.models))) &&
      (rec.models?.allowed == null || Array.isArray(rec.models.allowed))
    const allowed = Array.isArray(rec?.models?.allowed) ? rec.models.allowed : []
    const explicitDefault = typeof rec?.models?.defaultModel === 'string' ? rec.models.defaultModel.trim() : ''
    const defaultModel = [explicitDefault, ...allowed].find(key => {
      const { provider, model } = parseModelKey(key)
      return !!provider && exactKey(provider, model) === key && isModelAllowed(allowed, provider, model)
    }) || null
    const allowSubagentOtherModels = Boolean(rec?.models?.allowSubagentOtherModels)
    const subagentAllowedRaw = Array.isArray(rec?.models?.subagentAllowedModels) && rec.models.subagentAllowedModels.length > 0
      ? rec.models.subagentAllowedModels
      : allowed
    return { allowed, defaultModel, explicitDefault, allowSubagentOtherModels, subagentAllowedRaw, readable }
  }

  /** 将当前空间子代理允许的模型列表转为官方 AllowedModelRoute[] */
  function getEffectiveSubagentRoutes() {
    const { allowed, allowSubagentOtherModels, subagentAllowedRaw } = getPolicy()
    if (!allowSubagentOtherModels) return undefined
    const routes = []
    const seen = new Set()
    for (const raw of subagentAllowedRaw) {
      const parsed = parseModelKey(raw)
      if (!parsed.provider || !parsed.model) continue
      if (allowed.length > 0 && !isModelAllowed(allowed, parsed.provider, parsed.model)) continue
      const k = `${parsed.provider}\0${parsed.model}`
      if (seen.has(k)) continue
      seen.add(k)
      routes.push({ provider: parsed.provider, model: parsed.model })
    }
    return routes.length > 0 ? routes : undefined
  }

  function pushNotice(notice) {
    fallbackNotices.push({ ...notice, at: new Date().toISOString() })
    if (fallbackNotices.length > 20) fallbackNotices.shift()
  }

  function blocked(sessionId, from, reason) {
    const message = `角色会话模型 "${from || '未指定'}" 已停止请求：${reason}。`
    pushNotice({ type: 'role-model-blocked', sessionId, from, to: null, message })
    throw new Error(message)
  }

  function roleOf(sessionId) {
    if (!sessionId || !getRolePolicy) return null
    try {
      const role = getRolePolicy(sessionId)
      if (role === null || (role && typeof role === 'object' && !Array.isArray(role) && !role.then)) return role
    } catch { /* 读取错误不能当作“未选角色”，也不要泄露原始配置错误 */ }
    blocked(sessionId, null, '未能读取会话角色策略')
  }

  // listProviders 在 rc.4 是同步的本地注册表；listModels 是可联网的展示目录，不作为路由依据。
  function resolveRoleModel(sessionId, role, from, { allowed, readable }) {
    if (!readable) blocked(sessionId, from, '未能读取空间模型策略')
    const source = parseModelKey(from)
    if (!from || exactKey(source.provider, source.model) !== from) blocked(sessionId, from, '需要完整的 provider/model')
    const llm = ctx?.get?.('llm') || ctx?.llm
    // 用未过滤的注册表，避免逐个提供商重读空间文件；仍按本次快照精确校验白名单。
    const providers = llm?.__dshWorkspacesOrigListProviders?.() ?? llm?.listProviders?.()
    function unavailable(key) {
      if (typeof key !== 'string') return '无效路由'
      const { provider, model } = parseModelKey(key)
      if (exactKey(provider, model) !== key) return '无效路由'
      if (allowed.length && !allowed.includes('*') && !allowed.includes(key)) return '不在空间模型白名单内'
      if (Array.isArray(providers) && !providers.some(p => (typeof p === 'string' ? p : p?.id || p?.provider) === provider)) return '提供商未注册'
      return null
    }
    const reason = unavailable(from)
    if (!reason) return from
    if (role.preferenceOnly) blocked(sessionId, from, `${reason}，请手动选择允许的模型`)
    const routes = Array.isArray(role.routes) ? role.routes : []
    const route = routes.find(r => r?.from === from && !unavailable(r.to))
    if (!route) blocked(sessionId, from, `${reason}，没有匹配且可用的显式路由`)
    return route.to
  }

  function notifyRoute(sessionId, from, to) {
    pushNotice({
      type: 'role-model-route', sessionId, from, to,
      message: `角色会话模型 "${from}" 不可用，按显式路由切换至 "${to}"。`,
    })
  }

  /** 自有提供商允许在设置页管理；具体模型选择与发送仍受白名单约束。 */
  function getSpaceCustomProviders() {
    const rec = getSpaceRecord?.()
    const set = new Set()
    if (Array.isArray(rec?.models?.spaceCustomProviders)) {
      for (const p of rec.models.spaceCustomProviders) {
        if (typeof p === 'string' && p.trim()) set.add(p.trim())
      }
    }
    if (Array.isArray(rec?.models?.customProviders)) {
      for (const cp of rec.models.customProviders) {
        if (cp && typeof cp.id === 'string' && cp.id.trim()) set.add(cp.id.trim())
      }
    }
    return set.size > 0 ? set : null
  }

  /** 判断某个 Provider 是否应在官方「设置 → 模型」与模型列表接口中保留可见 */
  function isProviderAllowedByPolicy(providerId) {
    const prov = String(providerId || '').trim()
    if (!prov) return false
    const { allowed, readable } = getPolicy()
    if (!readable) return false
    if (!Array.isArray(allowed) || allowed.length === 0 || allowed.includes('*')) return true
    const customProvs = getSpaceCustomProviders()
    if (customProvs && customProvs.has(prov)) return true
    const hasScopedEntries = allowed.some((x) => typeof x === 'string' && x.includes('/'))
    if (!hasScopedEntries) return true
    return allowed.some((x) => typeof x === 'string' && x.startsWith(`${prov}/`))
  }

  // ── 第 4 层：过滤 ctx.llm.listModels / listProviders / listConfigurableProviders（对齐模型选择器与官方「设置 → 模型」） ──
  function wrapLlmListModels(llmSvc) {
    if (!llmSvc || typeof llmSvc.listModels !== 'function') return null
    if (llmSvc.__dshWorkspacesWrapped) return null
    const origListModels = llmSvc.listModels.bind(llmSvc)
    const origListProviders = typeof llmSvc.listProviders === 'function' ? llmSvc.listProviders.bind(llmSvc) : null
    const origListConfigurableProviders = typeof llmSvc.listConfigurableProviders === 'function'
      ? llmSvc.listConfigurableProviders.bind(llmSvc)
      : null

    // 保留未过滤原函数供本插件「空间设置 → 模型白名单」枚举全部可选模型
    llmSvc.__dshWorkspacesOrigListModels = origListModels
    if (origListProviders) llmSvc.__dshWorkspacesOrigListProviders = origListProviders

    llmSvc.listModels = async function filteredListModels(providerArg, ...rest) {
      // listModels can contact a remote provider. Don't start a disallowed
      // lookup; still recheck after awaiting one in case the policy changed.
      const before = getPolicy()
      if (!before.readable || (typeof providerArg === 'string' && providerArg && before.allowed.length &&
        before.allowed.every(key => typeof key === 'string' && key.includes('/') && !key.startsWith(`${providerArg}/`)))) return []
      const list = await origListModels(providerArg, ...rest)
      const { allowed, readable } = getPolicy()
      if (!readable) return []
      if (!Array.isArray(list) || allowed.length === 0) return list
      return list.filter((item) => {
        const provider = (typeof providerArg === 'string' && providerArg) || item?.provider || item?.providerId || ''
        const model = item?.id || item?.model || item?.name || ''
        return isModelAllowed(allowed, provider, model)
      })
    }

    if (origListProviders) {
      llmSvc.listProviders = function filteredListProviders(...args) {
        const res = origListProviders(...args)
        const filterArr = (arr) => (Array.isArray(arr)
          ? arr.filter((p) => isProviderAllowedByPolicy(typeof p === 'string' ? p : (p?.id || p?.provider)))
          : arr)
        return res && typeof res.then === 'function' ? res.then(filterArr) : filterArr(res)
      }
    }

    if (origListConfigurableProviders) {
      llmSvc.listConfigurableProviders = function filteredListConfigurableProviders(...args) {
        const res = origListConfigurableProviders(...args)
        const filterArr = (arr) => (Array.isArray(arr)
          ? arr.filter((p) => isProviderAllowedByPolicy(typeof p === 'string' ? p : (p?.provider || p?.id)))
          : arr)
        return res && typeof res.then === 'function' ? res.then(filterArr) : filterArr(res)
      }
    }

    llmSvc.__dshWorkspacesWrapped = true
    return () => {
      try {
        llmSvc.listModels = origListModels
        if (origListProviders) llmSvc.listProviders = origListProviders
        if (origListConfigurableProviders) llmSvc.listConfigurableProviders = origListConfigurableProviders
        delete llmSvc.__dshWorkspacesOrigListModels
        delete llmSvc.__dshWorkspacesOrigListProviders
        delete llmSvc.__dshWorkspacesWrapped
      } catch {}
    }
  }

  // ── 第 4.5 层：热同步 ctx.subagentModelSelection（允许主模型调用子代理时选用空间白名单内模型） ──
  function wrapSubagentModelSelection(subSelSvc) {
    if (!subSelSvc || typeof subSelSvc.allowedRoutes !== 'function') return null
    if (subSelSvc.__dshWorkspacesWrapped) return null
    const origAllowedRoutes = subSelSvc.allowedRoutes.bind(subSelSvc)
    subSelSvc.allowedRoutes = function spaceAllowedRoutes() {
      const { allowed, allowSubagentOtherModels, readable, subagentAllowedRaw } = getPolicy()
      if (!readable || !allowSubagentOtherModels) return undefined
      const routes = getEffectiveSubagentRoutes()
      if (routes && routes.length > 0) return routes
      // 若空间白名单为空但用户勾选了允许子代理选模，则放行原有配置
      if (allowed.length === 0 && !subagentAllowedRaw.length) return origAllowedRoutes()
      return undefined
    }
    subSelSvc.__dshWorkspacesWrapped = true
    return () => {
      try {
        subSelSvc.allowedRoutes = origAllowedRoutes
        delete subSelSvc.__dshWorkspacesWrapped
      } catch {}
    }
  }

  const existingSubSel = ctx?.get?.('subagentModelSelection')
  if (existingSubSel) {
    const offSub = wrapSubagentModelSelection(existingSubSel)
    if (offSub) disposers.push(offSub)
  } else if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['subagentModelSelection'], (scoped) => {
        const offSub = wrapSubagentModelSelection(scoped.subagentModelSelection)
        if (offSub) disposers.push(offSub)
      })
    } catch {}
  }

  const existingLlm = ctx?.get?.('llm')
  if (existingLlm) {
    const offWrap = wrapLlmListModels(existingLlm)
    if (offWrap) disposers.push(offWrap)
  } else if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['llm'], (scoped) => {
        const offWrap = wrapLlmListModels(scoped.llm)
        if (offWrap) disposers.push(offWrap)
      })
    } catch {
      // 忽略
    }
  }

  // ── 第 5 层：rc.4 在 pre-step 之前调用 model.current()，必须在捕获之前通过 select 选路。 ──
  function enforceAgentModel(agent, deferFallback = false) {
    const policy = getPolicy()
    const { allowed, defaultModel, explicitDefault } = policy
    const sessionId = sessionOf(agent)
    const model = agent?.model
    const current = typeof model?.current === 'function' ? model.current() : model?.current || model?.get?.()
    try {
      const role = roleOf(sessionId)
      if (role) {
        // A role attached to an existing conversation is prompt-only. Still
        // enforce the whitelist at pre-step and stream, never log a selection.
        if (role.preferenceOnly) return false
        // current() 已包含官方默认。白名单第一项不是明确值，偏好也不是备用路由。
        const from = current ? exactKey(current.provider || current.providerId, current.model || current.id)
          : explicitDefault || role.modelPreference
        const to = resolveRoleModel(sessionId, role, from, policy)
        if (current && from === to) return false
        if (typeof model?.select !== 'function') blocked(sessionId, from, '当前宿主不支持会话选模')
        model.select(parseModelKey(to))
        if (from !== to) notifyRoute(sessionId, from, to)
        return true
      }
    } catch (err) {
      // 不让模型故障导致整条对话无法打开。请求边界独立复核，允许用户先纠正选择。
      ctx?.logger?.warn?.('[dsh-workspaces/model-guard] %s', err?.message)
      return false
    }
    if (!policy.readable || deferFallback || allowed.length === 0 || !defaultModel) return false
    if (!current) return false
    const curProvider = current.provider || current.providerId || ''
    const curModel = current.model || current.id || ''
    if (!curModel || isModelAllowed(allowed, curProvider, curModel)) return false

    const parsedFallback = parseModelKey(defaultModel)
    if (typeof agent?.model?.select === 'function') {
      try {
        agent.model.select(
          parsedFallback.provider
            ? { provider: parsedFallback.provider, model: parsedFallback.model }
            : defaultModel,
        )
        pushNotice({
          type: 'model-fallback',
          sessionId,
          from: formatModelKey(curProvider, curModel),
          to: defaultModel,
          message: `当前模型 "${formatModelKey(curProvider, curModel)}" 已移出工作空间白名单，已自动切换回默认模型 "${defaultModel}"。`,
        })
        return true
      } catch (err) {
        ctx?.logger?.warn?.('[dsh-workspaces/model-guard] 自动切换回退模型失败: %s', err?.message || err)
      }
    }
    return false
  }

  function enforceAllAgents() {
    let count = 0
    for (const agent of trackedAgents) {
      if (enforceAgentModel(agent)) count++
    }
    return count
  }

  // ── 第 6 层：在适配器准备前及流式发送前分别复核 ──
  if (typeof ctx?.on === 'function') {
    const offCreated = ctx.on('agent/created', (payload) => {
      const agent = payload.agent || payload
      trackedAgents.add(agent)
      // 创建/分叉时角色可能稍后才绑定。不要在其绑定前把原来的确定值覆盖成普通会话回退值。
      enforceAgentModel(agent, Boolean(getRolePolicy && payload.source))
    })
    if (typeof offCreated === 'function') disposers.push(offCreated)

    const offDisposed = ctx.on('agent/disposed', (payload) => {
      trackedAgents.delete(payload.agent || payload)
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)

    const offWsChanged = ctx.on('workspace/changed', () => {
      enforceAllAgents()
    })
    if (typeof offWsChanged === 'function') disposers.push(offWsChanged)

    if (getRolePolicy) {
      // 角色和用户选模可在 created 之后变化。running 是同步通知，先于驱动首次读取 current()。
      const offStatus = ctx.on('agent/status', ({ agent, status }) => {
        if (status === 'running') enforceAgentModel(agent)
      })
      if (typeof offStatus === 'function') disposers.push(offStatus)
      const offStep = ctx.on('agent/pre-step', async ({ agent, modelSelection }, next) => {
        const sessionId = sessionOf(agent)
        const role = roleOf(sessionId)
        if (role) {
          const from = exactKey(modelSelection?.provider, modelSelection?.model)
          const to = resolveRoleModel(sessionId, role, from, getPolicy())
          if (from !== to) blocked(sessionId, from, `本步选模后策略发生变化，请重试以切换到 "${to}"`)
        }
        return next()
      }, { prepend: true })
      if (typeof offStep === 'function') disposers.push(offStep)
    }

    const offLlmStream = ctx.on('llm/stream', function (request, next) {
      const policy = getPolicy()
      const { allowed, defaultModel } = policy
      if (!policy.readable) throw new Error('未能读取空间模型策略 / Workspace model policy unavailable.')
      if (!request || typeof request !== 'object') {
        return typeof next === 'function' ? next(request) : request
      }

      const reqProvider = request.provider || request.model?.provider || ''
      const reqModel = typeof request.model === 'string' ? request.model : (request.model?.id || request.model?.model || '')
      const sessionId = request.sessionId || request.session?.id
      const role = roleOf(sessionId)
      if (role) {
        const from = exactKey(reqProvider, reqModel)
        const to = resolveRoleModel(sessionId, role, from, policy)
        if (from === to) return typeof next === 'function' ? next(request) : request
        // 主循环已经记录请求头、冻结请求并绑定适配器。此时只允许中止，不能伪造原模型的响应。
        if (!request.purpose && Object.isFrozen(request)) {
          blocked(sessionId, from, `发送前策略发生变化，请重试以切换到 "${to}"`)
        }
        const target = parseModelKey(to)
        const routed = typeof request.model === 'object'
          ? { provider: target.provider, model: { ...request.model, ...target, id: target.model } }
          : target
        notifyRoute(sessionId, from, to)
        // 标题等独立请求也可能已预绑定；rc.4 的 next() 不接收替换参数，应由目标适配器重新准备。
        if (typeof this?.stream === 'function') return this.stream({ ...request, ...routed })
        Object.assign(request, routed)
        return typeof next === 'function' ? next(request) : request
      }
      if (allowed.length === 0 || isModelAllowed(allowed, reqProvider, reqModel)) {
        return typeof next === 'function' ? next(request) : request
      }

      // A prepared chat has already committed its identity. Background requests
      // must be prepared again by the target adapter, not passed to the old one.
      if (defaultModel) {
        if (!request.purpose && Object.isFrozen(request)) {
          throw new Error('发送前空间模型策略发生变化，请重试 / Model policy changed; retry the turn.')
        }
        const fb = parseModelKey(defaultModel)
        const routed = request.model && typeof request.model === 'object'
          ? { provider: fb.provider, model: { ...request.model, ...fb, id: fb.model } } : fb
        pushNotice({
          type: 'llm-stream-rewrite',
          purpose: request.purpose || 'chat',
          from: formatModelKey(reqProvider, reqModel),
          to: defaultModel,
          message: `拦截到非白名单模型请求 "${formatModelKey(reqProvider, reqModel)}"（用途: ${request.purpose || 'chat'}），已强制回退至空间默认模型 "${defaultModel}"。`,
        })
        if (typeof this?.stream === 'function') return this.stream({ ...request, ...routed })
        const result = Object.isFrozen(request) ? { ...request, ...routed } : Object.assign(request, routed)
        return typeof next === 'function' ? next(result) : result
      }

      throw new Error(
        `模型越权拦截：工作空间不允许调用模型 "${formatModelKey(reqProvider, reqModel)}"，且未配置回退默认模型。`,
      )
    })
    if (typeof offLlmStream === 'function') disposers.push(offLlmStream)
  }

  function dispose() {
    for (const off of disposers.reverse()) {
      try { off() } catch {}
    }
    trackedAgents.clear()
  }

  return {
    enforceAgentModel,
    enforceAllAgents,
    getFallbackNotices: () => [...fallbackNotices],
    clearNotices: () => { fallbackNotices.length = 0 },
    dispose,
  }
}
