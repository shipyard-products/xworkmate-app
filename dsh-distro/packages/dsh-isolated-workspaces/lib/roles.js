import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { composeRole, createRoleLibrary, readRoleFile, mutateRoleFile, safeRolePath } from './role-library.js'
import { resolveSpaceHome } from './paths.js'
import { writeJsonAtomic } from './fs-utils.js'
import { catalog, instructions, presetProposal, roster } from './hall/role-plans.js'
import { installRoleHooks } from './hall/role-hooks.js'
import { preferenceAction, preferencePrompt } from './hall/preferences.js'
import { skillPolicy } from './hall/skill-names.js'
import { groupAllowed, pluginExceptions } from './group-policy.js'

function sessionKey(id) {
  const key = String(id || '').trim().replace(/^session-/, '')
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(key)) throw Error('无效的对话 ID')
  return key
}
function requests(home) { return safeRolePath(home, 'role-bindings', 'requests.json') }
function sessionFile(home, id) {
  const key = createHash('sha256').update(sessionKey(id)).digest('hex')
  return safeRolePath(home, 'role-bindings', `${key}.json`)
}
function readBinding(home, id) {
  return readRoleFile(sessionFile(home, id), null)?.binding ?? null
}
function hasGroup(rec, id) {
  return groupAllowed(rec.allowedGroups, id)
}
const builtinGroups = new Set(['builtin:core','builtin:filesystem','builtin:skills','builtin:shell','builtin:subagent'])
const requestable = id => typeof id === 'string' && /^(builtin|plugin|mcp):[^*\s]+$/.test(id)
function diagnose(rec, role, view, skillAllowed) {
  const conflicts = [], additions = []
  const groups = view?.groups || []
  const hidden = new Set((view?.l3?.hiddenTools || []).map(n => n.toLowerCase()))
  for (const id of role.requiredGroups) {
    const row = groups.find(g => g.groupId === id)
    const noRegistration = builtinGroups.has(id) && !row?.tools?.length && !row?.disconnectedReason
    if (view?.l3?.hiddenGroups?.includes(id) || (row?.tools?.length && row.tools.every(n=>hidden.has(n.toLowerCase())))) {
      conflicts.push(`${id} 已在本对话关闭`)
    } else if (id.startsWith('plugin:') && !row?.connected && !rec.plugins?.includes(id.slice(7)) && id !== 'plugin:dsh-isolated-workspaces') {
      conflicts.push(`${id} 未安装或未加载，相关工具步骤不可用`)
    } else if (!hasGroup(rec, id)) {
      conflicts.push(`${id} 被空间关闭，相关工具步骤不可用`)
      if (row?.connected && requestable(id) && (!Array.isArray(row.tools) || row.tools.length || row.catalogToolCount > 0)) additions.push(id)
    } else if (view && !row?.connected) {
      // Builtins belong to the Host, not a connection. An empty catalog is
      // inconclusive; only a concrete denial or failed source is a conflict.
      if (!noRegistration) conflicts.push(`${id} 未连接或不可用，需检查来源`)
    } else if (row?.l3Enabled === false) conflicts.push(`${id} 已在本对话关闭`)
  }
  for (const name of role.skills) if (skillAllowed && !skillAllowed(name)) conflicts.push(`技能 ${name} 未启用，相关步骤不可用`)
  for (const name of role.tools || []) {
    const row = groups.find(g=>g.tools?.includes(name))
    if (view && (!row?.connected || !row.l3Enabled || hidden.has(name.toLowerCase()))) conflicts.push(`工具 ${name} 未加载或被关闭`)
    else if (!view && !rec.allowedLocalTools?.includes(name)) conflicts.push(`工具 ${name} 须在目标空间核对`)
  }
  return { conflicts, additions }
}
function currentModel(agent) {
  const model = agent?.model
  const m = typeof model?.current === 'function' ? model.current() : model?.current
  return m?.provider && m?.model ? `${m.provider}/${m.model}` : ''
}
function resolveModel(rec, role, agent, providers, preferenceOnly) {
  const live = currentModel(agent), fixed = rec.models?.defaultModel
  const key = live || fixed || (!preferenceOnly && role.modelPreference) || ''
  const allowed = rec.models?.allowed || []
  const permits = k => (!allowed.length || allowed.includes('*') || allowed.includes(k)) &&
    (!Array.isArray(providers) || providers.some(p => (typeof p === 'string' ? p : p.id || p.provider) === k.split('/')[0]))
  const modelSource = live ? '当前对话' : fixed ? '空间确定值' : key ? '角色偏好' : '官方默认'
  if (key && !permits(key)) {
    if (preferenceOnly) return { effectiveModel:key, modelSource, blocked:`模型 ${key} 不可用，请手动检查当前对话的模型` }
    const route = role.routes.find(r => r.from === key && permits(r.to))
    if (route) return { effectiveModel: route.to, modelSource: `路由：${key}` }
    return { effectiveModel: '', modelSource, blocked: `模型 ${key} 不可用，且没有匹配的允许路由` }
  }
  return { effectiveModel: key, modelSource }
}

// Requests carry no arbitrary patch. Approval rechecks the stored, scoped request and binding.
function pendingRequest(req, rec) {
  if (typeof req?.id !== 'string' || !req.id.startsWith(`role:${rec.id}:`) || !req.bindingToken ||
      !Array.isArray(req.additions) || !req.additions.some(id => requestable(id) && !hasGroup(rec,id))) return false
  try { sessionKey(req.sessionId); return true } catch { return false }
}
export function roleEvents(mainHome, rec) {
  if (rec?.experienceMode !== 'studio' || rec.archived || rec.instancePolicy?.features?.roles === false) return []
  const home = resolveSpaceHome(mainHome, rec.id)
  const doc = readRoleFile(requests(home), null)
  if (!Array.isArray(doc?.items)) return []
  const library = createRoleLibrary({mainHome}).read()
  if (library.disabled.includes(rec.id)) return []
  return doc.items.flatMap(req => {
    if (!pendingRequest(req,rec)) return []
    const binding = readBinding(home, req.sessionId)
    if (!binding || binding.token !== req.bindingToken) return []
    const base = library.roles.find(r=>r.id === binding.roleId && r.spaceIds.includes(rec.id))
    if (!base) return []
    const live = composeRole(base,rec.id)
    const additions = req.additions.filter(id => requestable(id) && binding.role.requiredGroups.includes(id) && live.requiredGroups.includes(id) && !hasGroup(rec, id))
    if (!additions.length) return []
    const actions = [{ id: 'open-details', label: '核对空间配置', style: 'ghost' }, { id: 'dismiss', label: '拒绝本次申请', style: 'ghost' }]
    actions.unshift({ id: 'approve-role-groups', label: `允许工具组：${additions.join('、')}`, style: 'primary' })
    return [{ id: req.id, category: 'role', severity: 'warning', spaceId: rec.id, spaceName: rec.name,
      title: `${rec.name} · ${binding.role.name} 申请处理角色冲突`, detail: `申请启用：${additions.join('、')}`, actions, additions }]
  })
}
export function approveRoleGroups({ mainHome, registry, spaceId, eventId, payload }) {
  const rec = registry.get(spaceId)
  if (!rec || registry.getDismissedEventIds().includes(eventId)) throw Error('申请已失效')
  const evt = roleEvents(mainHome, rec).find(e => e.id === eventId)
  if (!evt?.additions.length || !isDeepStrictEqual(payload?.groups, evt.additions)) throw Error('角色申请已过期，请重新检查')
  registry.update(spaceId, { allowedGroups: pluginExceptions([...(rec.allowedGroups || []), ...evt.additions], evt.additions) })
  registry.dismissEvent(eventId)
  return { ok: true, message: '已批准列出的工具组。请在本空间重新核对连接、权限与实际可用性。', needsReload: true }
}

export function createRoles({ mainHome, registry, policy, ctx, presets, toolGate, skillsGuard, hub, modelGuard }) {
  const library = createRoleLibrary({ mainHome, registry, policy })
  const { scope } = library
  const home = policy?.spaceHome
  const changing = new Set()
  let disposed = false
  function advanced() {
    const rec = policy?.getSpaceRecord?.()
    return !disposed && !policy?.safeMode && !rec?.archived && rec?.experienceMode === 'studio' && rec.instancePolicy?.features?.roles !== false && (policy?.isStudio?.() ?? true)
  }
  function enabled() { return Boolean(scope && home && advanced() && !library.read().disabled.includes(scope)) }
  function bound(id) { return id && enabled() ? readBinding(home, id) : null }
  function agents() { return ctx?.get?.('agents') }
  function agentFor(id) {
    if (!id) return null
    const svc = agents(), key = sessionKey(id)
    return svc?.get?.(id) || svc?.get?.(`session-${key}`) || svc?.get?.(key) || null
  }
  function workspaceOf(id) {
    const session = agentFor(id)?.session
    if (!session) return ''
    try {
      // Read the current projection, never ensure(), scan logs or use the Host's cwd.
      const directory = ctx?.get?.('workingDirectory')
      if (directory?.host?.(session)) return ''
      return (directory?.get ? directory.get(session) : session.header?.cwd) || ''
    } catch { return '' }
  }
  function preferences(id, roleId, plan = {}) {
    if (scope && policy?.getSpaceRecord?.()?.instancePolicy?.features?.preferences === false) throw Error('未启用角色偏好 / Role preferences disabled')
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw Error('角色条目操作无效')
    if (scope) {
      const binding = bound(id)
      if (!binding || (roleId !== undefined && roleId !== binding.roleId)) throw Error('仅可操作当前会话绑定角色的条目')
      roleId = binding.roleId
    }
    const base = library.read().roles.find(r => r.id === roleId)
    if (!base || (scope && !base.spaceIds.includes(scope))) throw Error('角色不存在或不可见')
    for (const target of [plan.spaceId, plan.entry?.spaceId]) {
      if (target && ((scope && target !== scope) || !base.spaceIds.includes(target) || library.record(target).archived)) {
        throw Error('角色未分配到该空间或空间不可用')
      }
    }
    return preferenceAction({mainHome, roleId, spaceId:scope, workspace:scope ? workspaceOf(id) : '', plan, scoped:!!scope})
  }
  function busy(agent) {
    if (!agent) return false
    const svc = agents()
    if (typeof svc?.turnBoundaryOf === 'function' && svc.turnBoundaryOf(agent.session)?.openTurnStartSeq != null) return true
    return Boolean(agent.busy || agent.running || (agent.status && agent.status !== 'idle'))
  }
  function skillCheck(rec) {
    if (scope && skillsGuard?.allows) return skillsGuard.allows
    return skillPolicy({spaceHome:home || resolveSpaceHome(mainHome,rec.id), mainHome, allowedSkills:rec.allowedSkills || []})?.allows
  }
  function inspect(role, id, target = scope, preferenceOnly = !!id) {
    const rec = library.record(target)
    let providers
    try { providers = ctx?.get?.('llm')?.listProviders?.() } catch { /* optional provider directory */ }
    const agent = agentFor(id)
    const result = resolveModel(rec, role, agent, providers, preferenceOnly)
    const view = role.requiredGroups.length || role.tools?.length ? toolGate?.buildTriStateView(agent?.session?.id || id || '', agent) : null
    const { conflicts, additions } = diagnose(rec, role, view, skillCheck(rec))
    if (result.blocked) conflicts.push(result.blocked)
    return { role, ...result, conflicts, additions }
  }
  function prompt(id, terms = '') {
    const binding = bound(id)
    if (!binding) return ''
    const role = binding.role
    const { conflicts, additions } = inspect(role, id, scope, binding.preferenceOnly !== false)
    // An old binding keeps its snapshot, not continued access to a withdrawn role's live library.
    const visible = library.read().roles.some(r => r.id === binding.roleId && r.spaceIds.includes(scope))
    const preferencesOn = policy?.getSpaceRecord?.()?.instancePolicy?.features?.preferences !== false
    return [`当前对话角色：${role.name}（版本 ${role.version}）。以下仅补充用户未指定项，用户本轮要求优先，不改变原对话、配置或权限。`,
      instructions(role),
      visible && preferencesOn && preferencePrompt({mainHome, roleId:binding.roleId, spaceId:scope, workspace:workspaceOf(id), terms}),
      '写作时按用户要求交付正文。角色本身不授权自动修改原稿、业务文件、会话历史、记忆或设置。',
      preferencesOn && '仅在用户要求记录时，通过 workspace_inspect 的 role_preferences 提交可复用的偏好或经验候选，不保存对话或稿件。',
      conflicts.length && `当前冲突：${conflicts.join('；')}。请说明影响，不自行改变空间设置。`,
      visible && additions.length && '仅在用户要求时通过 workspace_inspect 的 role_request 申请缺少的工具组。',
    ].filter(Boolean).join('\n')
  }
  async function pick(id, roleId, options = {}) {
    if (!enabled()) throw Error('本空间未启用角色增强')
    if (typeof roleId !== 'string') throw Error('请指定角色，空串表示无角色')
    let agent = agentFor(id)
    if (!agent) {
      const ctrl = ctx?.get?.('sessionController')
      await ctrl?.state?.({ sessionId: id }, new AbortController().signal)
      agent = agentFor(id)
    }
    if (!agent) throw Error('请先打开并恢复该对话')
    if (!enabled()) throw Error('本空间未启用角色增强')
    if (busy(agent)) throw Error('会话忙碌，请等本轮结束后更换角色')
    const previousDoc = readRoleFile(sessionFile(home,id),null)
    const old = previousDoc?.binding
    const snapshot = library.read()
    if (options.revision !== undefined && options.revision !== snapshot.revision) throw Error('角色已更新，请重新预览再切换')
    const role = roleId ? composeRole(snapshot.roles.find(r => r.id === roleId), scope) : null
    // Only trusted creation paths can opt in. A side-panel selection (including
    // explicit no-role) never touches the host's preset/model or session log.
    const fresh = options.fresh === true && !!role && !previousDoc
    function assertCurrent() {
      if (!enabled() || library.read().revision !== snapshot.revision) throw Error('角色库已变化，请刷新后重新选择')
      if (agentFor(id) !== agent || !isDeepStrictEqual(previousDoc,readRoleFile(sessionFile(home,id),null))) {
        throw Error('对话或角色绑定已变化，请刷新 / Session or binding changed')
      }
      if (busy(agent)) throw Error('会话忙碌，请稍后再试')
    }
    const state = fresh ? await presets?.readSessionPresetState(id) : null
    if (fresh) assertCurrent()
    const defaultId = state?.defaultId || 'standard'
    const target = fresh ? role.presetId || state?.current || defaultId : null
    const info = role ? inspect(role, id, scope, !fresh) : null
    if (fresh && info?.blocked) throw Error(info.blocked)
    if (busy(agent)) throw Error('会话忙碌，请稍后再试')
    const before = state?.current || defaultId
    const modelBefore = fresh && (typeof agent.model?.current === 'function' ? agent.model.current() : agent.model?.current)
    const changeModel = fresh && info?.effectiveModel && !currentModel(agent) && !options.model && agent.model?.select
    const changePreset = fresh && !options.agentPreset && !!role.presetId && target !== state?.current
    let switched = false, selected = false
    try {
      if (changePreset) {
        const result = await presets?.switchSessionPreset(id, target)
        if (!result?.ok) throw Error(result?.error || '当前模式不可切换')
        switched = true
        assertCurrent()
      }
      if (changeModel) {
        const value = info.effectiveModel, pos = value.indexOf('/')
        const selection = { provider: value.slice(0, pos), model: value.slice(pos + 1),
          ...(role.reasoningEffort && !options.reasoningEffort && info.modelSource === '角色偏好' ? {reasoningEffort:role.reasoningEffort} : {}) }
        await ctx?.get?.('llm')?.resolveCallConfig?.(selection)
        assertCurrent()
        if (currentModel(agent)) throw Error('模型选择已变化，请刷新 / Model selection changed')
        await agent.model.select(selection)
        selected = true
      }
      assertCurrent()
      const binding = role ? { token: randomUUID(), roleId, role, version: role.version, preferenceOnly:!fresh } : null
      writeJsonAtomic(sessionFile(home, id), { schema: 1, binding })
      return { ok: true, roleId, version: role?.version || null, previous: old?.roleId || '', conflicts: info?.conflicts || [], presetId: options.agentPreset || target }
    } catch (err) {
      const failed = []
      // A same-ID replacement belongs to a different live Agent. Never roll back into it.
      const canRestore = () => !disposed && agentFor(id) === agent && !busy(agent)
      if (selected) { try { if (!modelBefore || !canRestore()) failed.push('模型'); else await agent.model.select(modelBefore) } catch { failed.push('模型') } }
      if (switched) { try { if (!canRestore() || !(await presets.switchSessionPreset(id, before)).ok) failed.push('预设') } catch { failed.push('预设') } }
      if (failed.length) throw Error(`${err.message}；${failed.join('、')}还原失败，请核对当前会话`)
      throw err
    }
  }
  async function select(id, roleId, options) {
    const key = sessionKey(id)
    if (changing.has(key)) throw Error('正在更换角色，请稍后重试')
    changing.add(key)
    try { return await pick(id, roleId, options) } finally { changing.delete(key) }
  }
  function priorChoice(id) {
    const doc = readRoleFile(sessionFile(home,id),null)
    if (!doc) return undefined
    const b = doc.binding
    return b ? {ok:true,roleId:b.roleId,version:b.version,conflicts:[]} : null
  }
  async function applyDefault(id, options = {}) {
    if (!enabled()) return null
    const existing = priorChoice(id)
    if (existing !== undefined) return existing // null is a deliberate no-role selection
    const snapshot = library.read(), {defaultRoleId} = roster(snapshot,scope)
    if (!defaultRoleId) return null
    return select(id,defaultRoleId,{...options,fresh:true,revision:snapshot.revision})
  }
  async function inherit(parent,id) {
    if (disposed || !scope || !home || policy?.safeMode || sessionKey(parent) === sessionKey(id)) return null
    const existing = priorChoice(id)
    if (existing !== undefined || changing.has(sessionKey(id))) return existing ?? null
    // No re-resolve: editing, unassigning or archiving a role must not rewrite a fork.
    const source = readRoleFile(sessionFile(home,parent),null)
    if (!source && !enabled()) return null
    // A fork is not a fresh model selection. Snapshot the absence of a role too.
    const binding = source?.binding ? {...source.binding,token:randomUUID(),preferenceOnly:true} : null
    writeJsonAtomic(sessionFile(home,id),{schema:1,binding})
    return binding ? {ok:true,roleId:binding.roleId,version:binding.version,conflicts:[]} : null
  }
  function staticConflicts(rec,role) {
    const {conflicts} = diagnose(rec,role,null,skillCheck(rec))
    const allowed = rec.models?.allowed || []
    if (role.modelPreference && allowed.length && !allowed.includes('*') && !allowed.includes(role.modelPreference)) conflicts.push(`模型偏好 ${role.modelPreference} 不在白名单`)
    if (role.flows?.length || role.presetId) {
      const directory = catalog(mainHome,rec,readRoleFile)
      for (const name of role.flows || []) if (!directory.flows.includes(name)) conflicts.push(`流程 ${name} 未启用或未找到`)
      if (role.presetId && !directory.presets.includes(role.presetId)) conflicts.push(`${role.presetId} 须在目标空间核对预设`)
    }
    return conflicts
  }
  async function dispatch(args = {}) {
    const { action = 'list', roleId, sessionId: id } = args
    if (scope && args.spaceId && scope !== args.spaceId) throw Error('不能操作其他空间')
    if (scope && !advanced()) {
      if (action === 'list') return { ok:true, enabled:false, spaceId:scope, roles:[], spaces:[], session:null,
        hubMode:hub?.mode || 'off', hubStatus:hub?.status || 'off' }
      throw Error('简洁（经典）或安全模式未启用角色，请在空间详情中切换为允许角色并重载')
    }
    if (action === 'preferences') return preferences(id,roleId,args.preferencePlan)
    if (action === 'check-import') {
      const data = args.role
      if (!data || typeof data !== 'object' || !Array.isArray(data.requiredGroups) || !Array.isArray(data.skills) ||
          !data.requiredGroups.concat(data.skills).every(x=>typeof x === 'string') || typeof data.presetId !== 'string' || typeof data.modelPreference !== 'string') throw Error('角色包结构无效')
      const spaceIds = scope ? [scope] : args.spaceIds
      if (!Array.isArray(spaceIds) || spaceIds.length > 256) throw Error('空间列表无效')
      const rows = []
      const choices = scope ? (await presets?.readSessionPresetState(''))?.presets : null
      for (const id of new Set(spaceIds)) {
        const rec = library.record(id)
        const {conflicts}=diagnose(rec, data, scope ? toolGate?.buildTriStateView('') : null, skillCheck(rec))
        if (rec.experienceMode !== 'studio' || rec.archived) conflicts.push('简洁或归档空间：不可分配角色')
        const allowed = rec.models?.allowed || []
        if (data.modelPreference && allowed.length && !allowed.includes('*') && !allowed.includes(data.modelPreference)) conflicts.push(`模型偏好 ${data.modelPreference} 不在白名单`)
        if (data.presetId && !choices?.some(p=>p.id===data.presetId)) conflicts.push(`${data.presetId} ${choices ? '未在本空间注册' : '须在目标空间核对预设'}`)
        rows.push({spaceId:id,conflicts})
      }
      return {ok:true,rows}
    }
    if (!scope && args.spaceId && ['override','preview'].includes(action) && library.record(args.spaceId).experienceMode !== 'studio') throw Error('目标空间未启用角色')
    if (['save','override','enable','create','edit','copy','assign','archive','restore','roster','draft','save-draft','delete-draft','save-team','delete-team'].includes(action)) {
      const plan = args.rolePlan ?? {}
      if (typeof plan !== 'object' || Array.isArray(plan) || (scope && args.rolePlan !== undefined)) throw Error('无效的大厅角色计划')
      const result = library.save({...args,...plan,action,revision:args.revision ?? plan.revision},staticConflicts)
      if (action === 'draft') return {ok:true,prompt:result.prompt,...await presetProposal(result.role)}
      return result
    }
    if (action === 'select') return select(id, roleId, {revision:args.revision})
    let state = null
    if (action === 'list') {
      if (id) sessionKey(id)
      try { state = await presets?.readSessionPresetState(id || '') } catch { /* optional preset service */ }
      if (scope && !advanced()) return {ok:true,enabled:false,spaceId:scope,roles:[],spaces:[],session:null,
        hubMode:hub?.mode || 'off',hubStatus:hub?.status || 'off'}
    }
    // Read bindings and the role library *after* the async Host call, not before it.
    const list = library.list()
    const target = scope || args.spaceId
    if (action === 'preview') {
      const base = list.roles.find(r => r.id === roleId)
      if (!base) throw Error('角色不存在或不可见')
      if (!target) return { ok: true, role: base, conflicts: [], effectiveModel: '', modelSource: '未指定空间，仅预览角色本体' }
      const role = composeRole(base, target)
      return { ok: true, revision:list.revision, ...inspect(role, id, target) }
    }
    const binding = bound(id)
    if (action === 'request') {
      const base = binding && list.roles.find(r=>r.id === binding.roleId)
      if (!base || !agentFor(id)) throw Error('当前对话没有可申请的角色')
      const live = composeRole(base,scope)
      const { conflicts, additions:requested } = inspect(binding.role, id, scope, binding.preferenceOnly !== false)
      const additions = requested.filter(group=>live.requiredGroups.includes(group))
      if (!additions.length) throw Error('当前没有可申请的工具组，请核对连接、技能或本对话设置')
      const eventId = `role:${scope}:${randomUUID()}`
      const item = { id: eventId, sessionId: id, bindingToken: binding.token, conflicts, additions }
      const rec = library.record(scope)
      mutateRoleFile(requests(home), { schema: 1, items: [] }, data => {
        data.items = data.items.filter(x => pendingRequest(x,rec) &&
          sessionKey(x.sessionId) !== sessionKey(id) && readBinding(home, x.sessionId)?.token === x.bindingToken)
        if (data.items.length >= 200) throw Error('待处理申请过多，请先在审批中心处理')
        data.items.push(item)
      })
      return { ok: true, eventId, conflicts }
    }
    if (action !== 'list') throw Error('未知角色操作')
    let session = null
    if (binding) {
      const base = list.roles.find(r => r.id === binding.roleId)
      const latestRole = base ? composeRole(base, scope) : null
      const updateAvailable = Boolean(base && !isDeepStrictEqual(binding.role, latestRole))
      session = { roleId: binding.roleId, version: binding.version, currentPreset: state?.current || '',
        routeNotice: modelGuard?.getFallbackNotices?.().filter(n => n.sessionId === id && n.type.startsWith('role-model-')).at(-1)?.message,
        ...inspect(binding.role, id, scope, binding.preferenceOnly !== false), ...(!base ? {additions:[]} : {}), withdrawn: !base, updateAvailable, latestRole: updateAvailable ? latestRole : null }
    }
    const models = [...new Set((scope ? [library.record(scope)] : registry.list()).flatMap(s => s.models?.allowed || []))]
    return { ...list, session, ...(!session && lifecycle.getNotice?.(id) ? {roleNotice:lifecycle.getNotice(id)} : {}), busy: busy(agentFor(id)), models, hubMode: hub?.mode || 'off', hubStatus: hub?.status || 'off',
      presets: (state?.presets || []).map(({ id, name }) => ({ id, name })), currentPreset: state?.current || '' }
  }
  const lifecycle = scope && home && !policy?.safeMode ? installRoleHooks(ctx,applyDefault,inherit) : {dispose(){},withoutAuto:fn=>fn()}
  function getRolePolicy(id) {
    const binding = bound(id)
    if (!binding) return null
    return binding.preferenceOnly === false ? binding.role : {...binding.role, preferenceOnly:true}
  }
  return { dispatch, prompt, select, applyDefault, inherit, ...lifecycle, getRolePolicy,
    dispose(){ disposed=true; lifecycle.dispose() } }
}
