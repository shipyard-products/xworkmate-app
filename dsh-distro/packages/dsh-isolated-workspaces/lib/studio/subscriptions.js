import { randomUUID } from 'node:crypto'
import { shortHash } from '../fs-utils.js'
import { isValidSpaceId } from '../paths.js'
import { assertNoResident } from './portable-guard.js'
import { locations, patch, profile, supported } from './subscriptions-profile.js'

const actions = new Map([['apply','同步一次'], ['subscribe','同步并订阅'], ['unsubscribe','取消订阅'], ['undo','撤销']])
const prefix = 'settings-subscription:'
const hash = value => shortHash(JSON.stringify(value), 40)
const advanced = sp => !!sp && !sp.archived && isValidSpaceId(sp.id)
const owner = sp => hash([sp.id, sp.createdAt]) // do not inherit subscriptions after deleting/recreating an ID
const validKeys = keys => Array.isArray(keys) && keys.length && keys.length <= supported.size &&
  keys.every(key => supported.has(key)) && new Set(keys).size === keys.length
const stale = () => { throw Error('设置或订阅已变化，请刷新差异后重新确认 / Stale preview') }
const requiredSpace = (env, id) => {
  const sp = isValidSpaceId(id) && env.registry.get(id)
  if (!advanced(sp) || sp.id !== id || (env.isAdvanced && !env.isAdvanced(id))) throw Error('仅限未归档空间 / Active workspace required')
  return sp
}

// Only allow the exact public data shape back out of the journal. Never return
// caller payloads, file content, or unvalidated records to events, UI or tools.
function decode(raw, sp) {
  const empty = () => ({ schema: 1, owner: owner(sp), revision: 0, follows: {}, history: [], request: null })
  if (raw === null) return empty()
  try {
    const data = JSON.parse(raw)
    const guid = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
    const { schema, revision, follows, history, request } = data
    if (schema !== 1 || !Number.isSafeInteger(revision) || revision < 0 || !/^[a-f0-9]{40}$/.test(data.owner) ||
        !Array.isArray(history) || history.length > 50 || !follows || Array.isArray(follows) || typeof follows !== 'object') throw Error()
    if (data.owner !== owner(sp)) return empty()
    const state = empty()
    state.revision = revision
    for (const [key, sub] of Object.entries(follows)) {
      if (!supported.get(key)?.(sub.source) || typeof sub.override !== 'boolean') throw Error()
      state.follows[key] = { source: sub.source, override: sub.override }
    }
    state.history = history.map(({id,at,action,items}) => {
      if (!guid(id) || !Number.isSafeInteger(at) || !(actions.has(action) || ['auto','approve'].includes(action)) || !validKeys(items.map(i => i.key))) throw Error()
      return { id, at, action, items: items.map(({key,before,after,undone}) => {
        if (!supported.get(key)(after) || (before !== null && !supported.get(key)(before))) throw Error()
        return {key,before,after,undone:undone === true}
      }) }
    })
    if (request) {
      const { id, action, keys, batchId, fingerprint } = request
      if (!guid(id) || !actions.has(action) || !validKeys(keys) || (batchId !== null && !guid(batchId)) ||
          typeof fingerprint !== 'string' || !/^[0-9a-f]{40}$/.test(fingerprint)) throw Error()
      state.request = {id,action,keys,batchId,fingerprint}
    }
    return state
  } catch { throw Error('订阅历史损坏或版本不受支持，已停止写入 / Invalid subscription data') }
}

function inspect(env, sp, files, activeOnly = false) {
  const raw = files.read(files.state), state = decode(raw,sp)
  if (activeOnly && !state.request && !Object.keys(state.follows).length) return null
  const localText = files.read(files.local), mainText = files.read(files.main)
  if (localText === null) throw Error('空间设置未初始化，请先启动一次 / Start the workspace first')
  const local = profile(localText), main = profile(mainText || '')
  const items = []
  for (const key of supported.keys()) {
    const from = main.values.get(key) ?? null, to = local.values.get(key) ?? null
    const sub = state.follows[key]
    const blocked = local.rejected.has(key) || main.rejected.has(key)
    const changed = !!sub && from !== sub.source
    const override = !!sub && (sub.override || to !== sub.source)
    const status = blocked ? 'blocked' : from === null ? 'missing' : from === to ? 'same' :
      !sub ? 'different' : changed ? (override ? 'conflict' : 'incoming') : 'override'
    if (from !== null || to !== null || sub || blocked) items.push({ key, main: from, local: to, subscribed: !!sub, status, baseline: sub?.source ?? null })
  }
  const revision = hash([state,items])
  return { env, sp, files, raw, mainText, local, state, items, revision, omitted:local.omitted + main.omitted }
}

function preview(view) {
  const { sp, revision, state, items, omitted } = view
  return { ok:true, spaceId:sp.id, name:sp.name, revision, items, omitted,
    source:'desktop', target:'web', effect:'manual-reload', pending:state.request?.action ?? null,
    history:state.history.map(batch => ({...batch, items:batch.items.map(i => {
      const now = items.find(x => x.key === i.key)
      return {...i, canUndo: canUndo(view,batch,i,now)}
    })})) }
}

function canUndo(view,batch,item,row) {
  // Later A → B → A cycles must not make an old batch silently eligible again.
  return !!item && !item.undone && row?.local === item.after && row.status !== 'blocked' && row.status !== 'conflict' &&
    view.state.history.find(b=>b.items.some(i=>i.key === item.key && !i.undone)) === batch
}

function plan(view, { action, keys, batchId = null }) {
  if (!actions.has(action) || !validKeys(keys)) throw Error('请选择受支持的设置项 / Choose supported keys')
  const batch = action === 'undo' && view.state.history.find(b => b.id === batchId)
  return keys.map(key => {
    const row = view.items.find(i => i.key === key)
    if (!row) stale()
    if (action === 'unsubscribe') {
      if (!row.subscribed) stale()
      return {key, before:row.local, after:row.local}
    }
    if (row.status === 'conflict') throw Error('订阅冲突，请在大厅变更审批与历史中心选择 / Resolve in the approval center')
    if (row.status === 'blocked') throw Error('字段格式或来源未核验，请使用官方设置 / Unsupported field')
    if (action === 'undo') {
      const saved = batch && batch.items.find(item => item.key === key)
      if (!canUndo(view,batch,saved,row)) stale()
      return { key, before:row.local, after:saved.before }
    }
    if (row.main === null || (action === 'subscribe' && row.subscribed)) stale()
    return { key, before:row.local, after:row.main }
  })
}

// One batch => one CAS on the profile, not one full sync per selected option.
// The per-key journal is the undo snapshot. No secret-bearing raw YAML is archived.
function commit(view, action, items = [], batchId = null) {
  const { env, sp, files, raw, state, local, mainText } = view
  const changed = items.filter(i => i.before !== i.after)
  if (action === 'undo') {
    const batch = state.history.find(b => b.id === batchId)
    for (const {key} of items) batch.items.find(i => i.key === key).undone = true
  } else if (changed.length) {
    state.history.unshift({id:randomUUID(),at:Date.now(),action,items:changed.map(i => ({...i,undone:false}))})
    state.history.length = Math.min(state.history.length,50)
  }
  for (const { key, after } of items) {
    const sub = state.follows[key]
    if (action === 'unsubscribe') delete state.follows[key]
    else if (action === 'undo' || action === 'keep') {
      if (sub) {
        sub.source = view.items.find(i => i.key === key).main ?? sub.source
        sub.override = after !== sub.source
      }
    } else if (sub || action === 'subscribe') state.follows[key] = { source:after, override:false }
  }
  state.revision++
  let after = local.text
  if (changed.length) {
    try { after = patch(local,new Map(changed.map(i => [i.key,i.after]))) }
    catch { throw Error('无法安全修改此设置结构，已停止。请使用官方设置。 / Unsafe YAML update') }
  }
  const serialized = JSON.stringify(state) + '\n'
  decode(serialized,sp)
  if (owner(requiredSpace(env,sp.id)) !== owner(sp) || files.read(files.main) !== mainText ||
      files.read(files.local) !== local.text || files.read(files.state) !== raw) stale()
  assertNoResident(env.mainHome,sp.id)
  if (changed.length) files.replace(files.local,local.text,after)
  try { files.replace(files.state,raw,serialized) } catch (err) {
    if (changed.length) {
      try { files.replace(files.local,after,local.text) } catch { throw Error('订阅记录保存失败，设置发生并发修改，未强行回滚，请核对') }
    }
    throw err
  }
  return {ok:true, spaceId:sp.id, action, keys:items.map(i=>i.key), changed:changed.length, needsReload:!!changed.length}
}

function withLock(env, id, run) {
  requiredSpace(env,id)
  assertNoResident(env.mainHome,id)
  const files = locations(env.mainHome,id)
  return files.lock(() => run(inspect(env,requiredSpace(env,id),files)))
}

const fingerprint = (view, request) => hash([request.keys.map(k => view.items.find(i => i.key === k)),
  request.batchId && view.state.history.find(b => b.id === request.batchId)])
const show = value => value ?? '未显式设置'
function pending(view) {
  const { sp, state, items } = view
  const event = (id, title, detail, choices) => ({ id:prefix + sp.id + ':' + id,
    category:'settings-subscription', severity:'warning', spaceId:sp.id, spaceName:sp.name,
    title:`${sp.name} · ${title}`, detail, actions:choices.map(([id,label],n) => ({ id,label,style:n ? 'primary' : 'ghost' })) })
  const events = items.filter(i => i.status === 'conflict').map(row => event(hash([state.owner,state.revision,row]),
    `订阅冲突：${row.key}`, `上次主值 ${show(row.baseline)}，本地 ${show(row.local)}，主界面 ${show(row.main)}。两种选择都保留订阅；采用后请手动重载。`,
    [['subscription-keep','保留本地'],['subscription-take','采用主界面']]))
  const req = state.request
  if (req) {
    const choices = [['subscription-reject','拒绝申请']]
    let detail = '差异已变化，请拒绝此申请后重新预览。'
    if (req.fingerprint === fingerprint(view,req)) {
      try {
        const changes = plan(view,req)
        detail = changes.map(i => `${i.key}：${show(i.before)} → ${show(i.after)}`).join('；') + '。修改设置后请手动重载。'
        choices.push(['subscription-approve','批准' + actions.get(req.action)])
      } catch { /* stale: decline only */ }
    }
    events.push(event(req.id, 'AI 申请：' + actions.get(req.action), detail, choices))
  }
  return events
}

export function subscriptionEvents(env, sp) {
  if (!advanced(sp)) return []
  const view = inspect(env,sp,locations(env.mainHome,sp.id),true)
  return view ? pending(view) : []
}

export function resolveSubscriptionEvent(opts) {
  if (opts.fromApprovalCenter !== true) throw Error('请由用户在变更审批与历史中心确认')
  return withLock(opts,opts.spaceId,view => {
    const event = pending(view).find(e => e.id === opts.eventId)
    const choice = event?.actions.find(a => a.id === opts.actionId)
    if (!choice) stale()
    let result
    if (choice.id === 'subscription-reject' || choice.id === 'subscription-approve') {
      const req = view.state.request
      view.state.request = null
      result = choice.id === 'subscription-reject' ? commit(view,'reject') : commit(view,req.action,plan(view,req),req.batchId)
    } else {
      const row = view.items.find(i => i.status === 'conflict' && event.id === prefix + view.sp.id + ':' + hash([view.state.owner,view.state.revision,i]))
      if (!row) stale()
      const keep = choice.id === 'subscription-keep'
      result = commit(view,keep ? 'keep' : 'approve',[{key:row.key,before:row.local,after:keep ? row.local : row.main}])
    }
    const message = choice.label + (result.needsReload ? '，请手动重载空间' : '，已处理')
    try { opts.registry.recordEventHistory?.({ eventId:event.id,spaceId:view.sp.id,spaceName:view.sp.name,category:event.category,
      severity:event.severity,title:event.title,actionId:choice.id,actionLabel:choice.label,message }) } catch { /* value journal already committed */ }
    return {...result,message}
  })
}

function tick(env) {
  const updates = [], errors = []
  for (const sp of env.registry.list({includeArchived:false}).filter(advanced)) {
    try {
      if (!env.isAdvanced(sp.id)) continue
      const files = locations(env.mainHome,sp.id)
      const state = decode(files.read(files.state),sp)
      if (!Object.keys(state.follows).length) continue
      withLock(env,sp.id,view => {
        const changes = view.items.filter(i => i.subscribed && (i.status === 'incoming' ||
          (i.status === 'same' && (i.main !== i.baseline || view.state.follows[i.key].override))))
        if (changes.length) updates.push(commit(view,'auto',changes.map(i => ({key:i.key,before:i.local,after:i.main}))))
      })
    } catch { errors.push(sp.id) }
  }
  return {updates,errors}
}

export function createModule(env) {
  let closed = false, errors = []
  function scan() {
    if (closed || env.signal?.aborted) return
    const result = tick(env)
    errors = result.errors
    return result
  }
  const timer = env.externalOwner ? null : setInterval(() => {
    try { scan() } catch { env.ctx?.logger?.warn?.('[subscriptions] 扫描失败，下轮重试') }
  },30000)
  timer?.unref?.()
  return {
    scan,
    dispose() { closed = true; clearInterval(timer) },
    async dispatch(args = {}, caller = {}) {
      if (closed || env.signal?.aborted || caller.signal?.aborted) throw Error('订阅模块已停用')
      const {action = 'list', spaceId, revision, keys} = args
      if (action === 'help' || action === 'describe') return {ok:true, actions:['list','preview',...actions.keys()],
        keys:[...supported.keys()], help:'list → preview(spaceId) → apply/subscribe/unsubscribe/undo(spaceId, revision, keys[]; undo 需 batchId)。订阅会立即采用主值；AI 仅发起申请，待用户在大厅审批。无自动重载。'}
      if (action === 'list') return {ok:true,spaces:env.registry.list({includeArchived:false}).filter(sp => advanced(sp) && env.isAdvanced(sp.id)).map(({id,name}) => ({id,name}))}
      const sp = requiredSpace(env,spaceId)
      if (action === 'preview') return {...preview(inspect(env,sp,locations(env.mainHome,spaceId))),scanError:errors.includes(spaceId)}
      if (!actions.has(action)) throw Error('未知设置操作 / Unknown action')
      return withLock(env,spaceId,view => {
        if (revision !== view.revision) stale()
        const request = {action,keys,batchId:action === 'undo' ? args.batchId : null}
        const items = plan(view,request)
        if (caller.source !== 'ui') {
          if (view.state.request) throw Error('已有申请等待用户处理 / Pending approval')
          const id = randomUUID()
          view.state.request = {...request,id,fingerprint:fingerprint(view,request)}
          commit(view,'request')
          return {ok:true, pending:true, applied:false, eventId:prefix + spaceId + ':' + id, message:'已提交大厅审批，未改设置或订阅'}
        }
        return commit(view,action,items,request.batchId)
      })
    },
  }
}
