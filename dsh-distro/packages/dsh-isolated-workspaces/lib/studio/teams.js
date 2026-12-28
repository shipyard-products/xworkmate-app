import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { isValidSpaceId } from '../paths.js'
import { createRoleLibrary } from '../role-library.js'
import { callSpaceInternalDelegate } from '../space-delegate.js'
import { assignment, limits, modelKey, normalize, promptFor, text } from './teams-plan.js'

const marker = '[studio:teams] '
const active = e => ['sending','running','input','uncertain'].includes(e.state)
function gateApplied(receipt, requested) {
  if (!Array.isArray(receipt?.hiddenGroups) || !requested.disabledToolGroups.every(g => receipt.hiddenGroups.includes(g))) return false
  // Older delegates report only groups. If individual tools are reported,
  // verify every one using the L3 store's case-insensitive name semantics.
  if (receipt.hiddenTools === undefined) return true
  if (!Array.isArray(receipt.hiddenTools)) return false
  const hidden = new Set(receipt.hiddenTools.map(name=>name.toLowerCase()))
  return requested.disabledTools.every(name=>hidden.has(name.toLowerCase()))
}
const help = {
  actions: ['list','catalog {spaceId}','propose {plan}','get {id}','refresh {id}'], limits,
  plan: { material: '仅选定的文本', concurrency: 2, maxDepth: 3, offline: false, imageRef: false, budget: null,
    steps: [{ id: 'a', spaceId: '目标空间 ID', kind: 'work | review | summary', instruction: '任务说明',
      roleId: '可选角色 ID', model: '可选 provider/model', reasoningEffort: '', material: true,
      after: [], share: [], routes: [{ when: 'unavailable | long | budget | imageRef | offline', from: 'a/m', to: 'b/m', threshold: 8000 }] }] },
  rules: '仅运行中的空间；先 catalog。简洁空间不指定角色。依赖 after 只选前序步骤；share 仅交接勾选依赖的产出。盲评至少两步，均无依赖；汇总等待全部盲评。propose 创建临时草案，由用户在面板核对、逐批确认外发。AI 仅查看本会话提案和状态；仅在用户明确分享后可读产出。不能自动答复审批。',
  ui: 'start/advance/steer/takeover/release/dismiss 需 id、revision、confirm:true；steer 另需 stepId、message；takeover 另需 stepId。'
}

export function createModule(env) {
  const { registry, teamBoard: board, hostManager, mainHome } = env
  const call = env.callSpaceInternalDelegate ?? callSpaceInternalDelegate
  const runs = new Map()
  const library = () => createRoleLibrary({ mainHome, registry }).read()
  let busy = false, closed = false

  // TeamBoardStore and the shared personal library are the only disk-backed dependencies here.
  function verifyPaths() {
    const root = join(mainHome,'plugin-data','dsh-isolated-workspaces')
    for (const path of [mainHome,join(mainHome,'plugin-data'),root,join(root,'team-board.json'),join(root,'personal-roles.json')]) {
      const st = lstatSync(path,{throwIfNoEntry:false})
      if (st?.isSymbolicLink() || (st?.isFile() && st.nlink !== 1)) throw Error('团队数据路径存在链接，请检查后重试')
    }
  }
  function allowed(id) {
    if (closed || !isValidSpaceId(id)) return false
    const rec = registry.get(id)
    return rec?.id === id && !rec.archived && env.isAdvanced(id) === true
  }
  function check(id) {
    verifyPaths()
    if (!allowed(id)) throw Error('仅允许未归档空间')
    const settings = board.resolveEffectiveSettings(id)
    if (settings.allowDelegation !== true) throw Error('团队板策略已关闭该空间的委托')
    const host = hostManager.getStatus(id)
    if (!['running','keepalive'].includes(host?.state) || host.safeMode) throw Error('请手动以非安全模式启动目标空间后重试')
    return settings
  }
  async function remote(spaceId, subroute, body) {
    check(spaceId)
    let data
    try { data = await call({ hostManager, spaceId, subroute, body:{...body,requireStudio:!!body.roleId}, timeoutMs: 30000 }) }
    catch { throw Error(`${spaceId}：${subroute} 调用失败，请核对空间状态及可用能力`) }
    if (data?.ok !== true || (data.spaceId && data.spaceId !== spaceId)) throw Error('目标回执异常')
    return data
  }
  async function catalog(spaceId) {
    const caps = await remote(spaceId, 'capabilities', {})
    const settings = check(spaceId), record = registry.get(spaceId)
    const whitelist = record.models?.allowed ?? []
    const models = (caps.models ?? []).filter(m => (!whitelist.length || whitelist.includes('*') || whitelist.includes(m.key)) &&
      (!m.provider || m.key === `${m.provider}/${m.id}`)).map(m => ({ key: modelKey(m.key), efforts: (m.reasoningEfforts ?? []).map(x => x.id) }))
    const lib = record.experienceMode === 'studio' ? library() : {disabled:[spaceId],roles:[]}
    return { record, settings, models, official: modelKey(caps.defaultModel), library: lib, teamMode: caps.supportsAgentTeams === true }
  }
  async function resolve(plan, steps) {
    const found = new Map()
    for (const s of steps) if (!found.has(s.spaceId)) found.set(s.spaceId, await catalog(s.spaceId))
    return steps.map(s => assignment(plan, s, found.get(s.spaceId)))
  }
  const visible = (r, c) => (c.source === 'ui' || (c.source === 'ai' && c.sessionId && r.owner === c.sessionId)) && r.plan.steps.every(s => allowed(s.spaceId) && (!s.roleId || registry.get(s.spaceId)?.experienceMode === 'studio'))
  const ready = (r, i) => r.entries[i].state === 'pending' && r.plan.steps[i].after.every(id => r.entries.some(e => e.id === id && e.state === 'done'))
  const short = r => ({ id: r.id, revision: r.revision, source: r.source, createdAt: r.createdAt, started: r.started,
    total: r.entries.length, done: r.entries.filter(e => e.state === 'done').length, active: r.entries.filter(active).length })
  function view(r,c) {
    if (!visible(r,c)) throw Error('提案已不可用')
    const ui = c.source === 'ui'
    return { ok:true, ...short(r), released: r.released,
      ...(ui ? { plan: structuredClone(r.plan), assignments: structuredClone(r.assignments), proposer:r.source === 'ai' ? r.owner : null } : {}),
      entries: r.entries.map((e,i) => ({ ...(ui ? e : { id:e.id, label:e.label, state:e.state, elapsedMs:e.elapsedMs, cost:null,
        ...(r.released && e.state === 'done' ? { output:e.output } : {}) }), ready:ready(r,i) })) }
  }
  function task(e) {
    const t = board.getTask(e.taskId)
    if (!t || t.revision !== e.taskRevision) throw Error('团队板记录已变更，请通过团队板接管')
    return t
  }
  function sync(e, status, resultSummary = '') {
    verifyPaths()
    const t = board.updateTask(e.taskId, { expectedRevision:e.taskRevision, status, resultSummary, sessionId:e.sessionId })
    e.taskRevision = t.revision
  }
  function createTasks(r) {
    for (const [i,e] of r.entries.entries()) {
      const s = r.plan.steps[i]
      const t = board.createTask({ subject:`${marker}${r.id.slice(0,8)} · ${e.label}`, ownerSpaceId:s.spaceId,
        ownerSpaceName:r.assignments[i].spaceName, blockedBy:s.after.map(id => r.entries.find(x => x.id === id).taskId),
        description:`${s.kind} · ${s.id} · ${r.assignments[i].selected}` })
      e.taskId = t.id
      e.taskRevision = t.revision
    }
  }
  function free(r) {
    // Include outstanding reservations left by a previous main Host, not unrelated board tasks.
    const ids = new Set(board.listTasks({status:'in_progress'}).filter(t => t.subject.startsWith(marker)).map(t => t.id))
    for (const run of runs.values()) for (const e of run.entries) if (active(e)) ids.add(e.taskId)
    return Math.min(limits.concurrency - ids.size, r.plan.concurrency - r.entries.filter(active).length)
  }
  function verifyStep(r,i) {
    const s = r.plan.steps[i], e = r.entries[i]
    check(s.spaceId)
    if (!task(e).ready || s.after.some(id => !['completed','archived'].includes(task(r.entries.find(x => x.id === id)).status))) throw Error('任务未就绪或团队板依赖已变化')
  }
  async function batch(r, caller) {
    const slots = free(r)
    if (slots < 1) throw Error('并发已满；先刷新在途任务或在团队板检查遗留任务')
    const indices = r.entries.map((_,i) => i).filter(i => ready(r,i)).slice(0,slots)
    if (!indices.length) throw Error('暂无就绪步骤，请刷新状态或核对依赖')
    const jobs = []
    for (const i of indices) {
      const s = r.plan.steps[i], a = r.assignments[i], id = s.spaceId
      const live = await catalog(id)
      if (!isDeepStrictEqual(assignment(r.plan,s,live),a)) throw Error('角色、模型或路由已改变，请重新核对并新建提案')
      const gate = await remote(id, 'tool-gate', {action:'tristate'})
      if (!Array.isArray(gate.groups) || !gate.groups.length || gate.groups.some(g=>
        typeof g?.groupId !== 'string' || !g.groupId.trim() || !Array.isArray(g.tools) ||
        g.tools.some(name=>typeof name !== 'string' || !name.trim()))) throw Error('无法确认目标工具目录，请检查空间工具门控')
      jobs.push({i, body:{ mode:'async', title:`${marker}${r.entries[i].label}`, prompt:promptFor(r.plan,s,r.entries),
        permissionPreset:'read-only', ...(live.teamMode ? {teamMode:false} : {}), model:a.selected,
        ...(s.roleId ? {roleId:s.roleId} : {skipDefaultRole:true}), ...(s.reasoningEffort ? {reasoningEffort:s.reasoningEffort} : {}),
        saveModelAsDefault:false, autoCreateWorkspace:false, disabledToolGroups:[...new Set(['builtin:subagent', ...gate.groups.map(g => g.groupId)])],
        disabledTools:[...new Set(gate.groups.flatMap(g => g.tools || []))] }})
    }
    caller.signal?.throwIfAborted()
    for (const s of r.plan.steps) check(s.spaceId)
    if (indices.length > free(r)) throw Error('并发名额已变化，请刷新后重试')
    for (const i of indices) {
      const a = r.assignments[i]
      if (a.roleRevision != null && a.roleRevision !== library().revision) throw Error('角色库已变化，请重新核对')
    }
    if (!r.started) {
      r.started = true
      try { createTasks(r) } catch (err) {
        for (const e of r.entries) {
          e.state = 'blocked'
          if (e.taskId) try { sync(e,'blocked','建单中断，未派发') } catch { e.conflict = true }
        }
        throw err
      }
    }
    for (const i of indices) verifyStep(r,i)
    await Promise.all(jobs.map(async ({i,body}) => {
      const s = r.plan.steps[i], e = r.entries[i]
      try {
        sync(e,'in_progress')
        e.startedAt = Date.now()
        e.state = 'sending'
        const res = await remote(s.spaceId,'run',body)
        if (res.createdNew !== true || !res.sessionId || res.forkedFrom || r.entries.some(x => x.sessionId === res.sessionId && x.spaceId === s.spaceId)) throw Error('未返回独立会话')
        e.sessionId = res.sessionId
        e.afterSeq = res.afterSeq
        if (modelKey(res.modelApplied?.selected) !== body.model || (s.roleId && (res.roleApplied?.roleId !== s.roleId || res.roleApplied.version !== r.assignments[i].roleVersion)) ||
            res.controlsApplied?.permissionPreset !== 'read-only' || (body.teamMode === false && res.controlsApplied.teamMode !== false) ||
            !gateApplied(res.toolGateApplied,body) || !Number.isSafeInteger(e.afterSeq) || e.afterSeq < -1) throw Error('配置回执异常')
        e.state = 'running'
        sync(e,'in_progress')
      } catch {
        e.state = e.state === 'pending' ? 'blocked' : 'uncertain'
        e.note = '派发或配置回执异常，请检查目标会话并手动接管；不会自动重发'
        try { sync(e,active(e) ? 'in_progress' : 'blocked',e.note) } catch { e.conflict = true }
      }
    }))
  }
  async function refresh(r) {
    await Promise.all(r.entries.filter(e => ['running','input'].includes(e.state)).map(async e => {
      try {
        const res = await remote(e.spaceId,'status',{ sessionId:e.sessionId,afterSeq:e.afterSeq,lastMessages:1,waitMs:0 })
        check(e.spaceId)
        if (res.sessionId !== e.sessionId) throw Error('会话不匹配')
        e.note = ''
        if (res.status === 'input-required') { e.state = 'input'; e.note = '请在目标会话处理提问或审批'; return }
        if (res.status === 'running' || res.timedOut) { e.state = 'running'; return }
        if (!['idle','completed','error'].includes(res.status)) throw Error('未知状态')
        e.elapsedMs = Date.now() - e.startedAt
        if (res.status === 'error' || res.error || !res.reply?.trim()) {
          e.state = 'blocked'; e.note = '目标报错或无有效回复，请检查目标会话'
        } else {
          try { e.output = text(res.reply, limits.output, 'reply'); e.state = 'done' }
          catch { e.state = 'blocked'; e.note = '产出超限或疑含凭据，已停止交接' }
        }
        // Board entries are shared. Keep outputs in the target session and in this short-lived view only.
        try { sync(e,e.state === 'done' ? 'completed' : 'blocked',e.note || `${e.output.length} 字符 · ${e.elapsedMs} ms · 到协作面板或目标会话查看结果`) }
        catch { e.state = 'blocked'; e.conflict = true; e.note = '团队板有并发修改，未覆盖，后续交接已阻止' }
      } catch { e.note = '状态未确认，保留并发名额，请重试或接管' }
    }))
  }
  async function dispatch(args = {}, caller = {}) {
    const action = args.action ?? 'list', ui = caller.source === 'ui'
    if (closed) throw Error('协作模块已关闭')
    if (action === 'describe' || action === 'help') return { ok:true, ...structuredClone(help) }
    if (!ui && (caller.source !== 'ai' || !caller.sessionId)) throw Error('缺少调用会话身份')
    verifyPaths()
    for (const r of runs.values()) if (!r.entries.some(active) && Date.now() - r.updated > (r.started ? 86400000 : 1800000)) runs.delete(r.id)
    if (action === 'list') {
      const spaces = registry.list({ includeArchived:false }).filter(s => allowed(s.id)).map(({id,name}) => {
        const host = hostManager.getStatus(id)
        return { id,name,state:host?.state,enabled:!host?.safeMode && board.resolveEffectiveSettings(id).allowDelegation === true }
      })
      return { ok:true, spaces, limits:{...limits}, runs:[...runs.values()].filter(r => visible(r,caller)).map(short).reverse() }
    }
    if (action === 'catalog') {
      const c = await catalog(args.spaceId)
      const roles = c.library.disabled.includes(args.spaceId) ? [] : c.library.roles.filter(x => x.spaceIds.includes(args.spaceId)).map(({id,name,version}) => ({id,name,version}))
      return { ok:true, models:c.models, roles, spaceDefault:c.record.models?.defaultModel || '', official:c.official }
    }
    const r = runs.get(args.id)
    if (action !== 'propose' && (!r || !visible(r,caller))) throw Error('提案不存在、已过期或空间已关闭增强')
    if (busy) throw Error('协作状态正在更新，请稍后刷新')
    if (action === 'get') return view(r,caller)
    busy = true
    try {
      if (action === 'propose') {
        if (runs.size >= 48) throw Error('临时提案过多，请先关闭旧提案')
        const plan = normalize(args.plan)
        for (const s of plan.steps) check(s.spaceId)
        const assignments = await resolve(plan,plan.steps)
        const draft = { plan, assignments, id:randomUUID(), revision:1, source:caller.source, owner:caller.sessionId,
          started:false, released:false, createdAt:Date.now(), updated:Date.now(),
          entries:plan.steps.map(s => ({id:s.id,spaceId:s.spaceId,label:randomUUID().slice(0,8),state:'pending',cost:null})) }
        const result = view(draft,caller)
        runs.set(draft.id,draft)
        return ui ? result : { ...result, assignments:structuredClone(assignments), message:'已提交草案，请在主界面协作面板核对并确认' }
      }
      if (action === 'refresh') {
        if (r.started && r.entries.some(active)) { await refresh(r); r.revision++; r.updated = Date.now() }
        return view(r,caller)
      }
      if (!ui || args.confirm !== true || args.revision !== r.revision) throw Error('请在面板刷新核对，由用户明确确认当前版本')
      const e = r.entries.find(x => x.id === args.stepId)
      if (action === 'dismiss' && !r.entries.some(active)) {
        for (const x of r.entries) if (x.taskId && x.state === 'pending') sync(x,'blocked','已关闭，不再派发')
        runs.delete(r.id)
        return {ok:true}
      }
      if ((action === 'start' && !r.started) || (action === 'advance' && r.started)) {
        await batch(r,caller); r.revision++; r.updated = Date.now()
      } else if (action === 'release' && r.source === 'ai' && r.entries.every(x => x.state === 'done')) {
        r.released = true; r.revision++
      } else if (action === 'takeover' && e && active(e)) {
        try { sync(e,'blocked','已转人工接管；请在目标会话核对状态') } catch { e.conflict = true }
        e.state = 'blocked'; e.note = '已转人工接管，未中止目标会话'; r.revision++
      } else if (action === 'steer' && e && ['running','done'].includes(e.state) && !r.released) {
        if (e.state === 'done' && (free(r) < 1 || r.plan.steps.some((s,i) => s.after.includes(e.id) && r.entries[i].state !== 'pending'))) throw Error('后续任务已启动或并发已满，请新建提案')
        const prompt = text(args.message,3000,'message')
        check(e.spaceId); task(e); sync(e,'in_progress')
        const deliveryMode = e.state === 'running' ? 'steer' : 'queue'
        e.output = ''; e.elapsedMs = null; e.startedAt = Date.now(); r.revision++
        try {
          const res = await remote(e.spaceId,'run',{sessionId:e.sessionId,prompt,deliveryMode,mode:'async'})
          if (res.sessionId !== e.sessionId || res.createdNew !== false || !Number.isSafeInteger(res.afterSeq)) throw Error('追问回执异常')
          e.afterSeq = res.afterSeq; e.state = 'running'
        } catch { e.state = 'uncertain'; e.note = '追问结果未知，请核对会话后接管' }
      } else throw Error('操作与当前状态不符，请刷新')
      return view(r,caller)
    } finally { busy = false }
  }
  return { dispatch, dispose() { closed = true; runs.clear() } }
}
