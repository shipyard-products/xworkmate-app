import { randomUUID, createHash } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { resolveSpaceLedgerRoot } from '../ledger-bridge.js'
import { check, field, cleanLine, key, locate, retrieve, storage } from './knowledge-files.js'
import { project, selectable, config, matches, snapshot, compare } from './knowledge-plan.js'

const help = {
  summary:'Counts only. list: current revision, budget, role-bound sources, pending items and observed requests.',
  preview:'Optional config from list; session rules include sessionId. rules:[{id,mode:always|condition|demand|off,keyword}]; order = priority. budget:{total,history,tools,output,knowledge}; total 0 = unlimited custom blocks. query simulates text. save: revision + config; changes to bindings, disabling or removing rules require manual review.',
  references:'UI binds primary-root relative md, mdx, rst or txt files or one-level folders. Optional roleId and literal keyword for retrieval on actual user input. search:{query}.',
  once:'{id,mode:include|exclude|clear,revision} applies to the next turn of this session only; cannot revive disabled sources.',
  compare:'{before,after}: two observed request ids from list. Text and tool-schema estimates only. No actual usage claim.',
  recall:'{from,to}: at most 50 sequence numbers. Only user-authored text via the existing ledger. Compaction: official Settings → Compaction (compaction-basic).',
  propose:'{revision,kind:experience|principle,title,text,source}: draft only. UI review with {id,decision:approve|reject,revision,confirm:true}. Principles additionally need /ledger principles approve in the original session.',
}

function draft(item) {
  check(['experience','principle'].includes(item.kind))
  return {kind:item.kind,title:field(item.title,100),text:field(item.text,1200),source:field(item.source,240)}
}
function service(env,name) { return env.ctx?.get?.(name) || env.ctx?.[name] }
function liveAgent(env,sid) {
  const agents = service(env,'agents')
  const a = agents?.get?.(sid) || agents?.get?.(`session-${sid}`) || agents?.get?.(sid.replace(/^session-/,''))
  check(a && (a.session?.id || a.session?.header?.id) === sid, '请打开原对话 / Open the original session')
  return a
}
function ledgerCall(env,caller,sid,name) {
  const agent = liveAgent(env,sid)
  check(caller.source==='ui' || agent===caller.agent)
  const tools = service(env,'tools'), denied = env.toolGate?.computeDenySet?.(sid,agent)
  check(denied instanceof Set && !denied.has(name) && tools?.get?.(name,agent)?.name===name && typeof tools.execute==='function',
    '台账工具未加载或已关闭 / Ledger tool unavailable')
  const id = randomUUID()
  return async args => {
    const signal = caller.signal || new AbortController().signal
    check(env.isAdvanced() && !signal.aborted)
    try {
      const batch = await tools.execute({agent,signal,calls:[{type:'tool-call',id,name,arguments:JSON.stringify(args)}]})
      const first = batch?.results?.[0], result = first?.result
      check(first?.callId === id && result?.isError === false && !result.error)
      const value = result.value ?? JSON.parse(result.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'))
      check(value?.ok === true)
      return value
    } catch { throw Error('台账未确认结果，请核对原台账 / Check the ledger before retrying') }
  }
}

function ledgerRoot(rec) {
  const root = resolveSpaceLedgerRoot(rec), primary = path.resolve(rec.primaryDir)
  const rel = path.relative(primary,root)
  check(!path.isAbsolute(rel) && !rel.startsWith('..') && (rec.ledger?.mode!=='isolated-subdir' || rel))
  let dir = primary
  for (const part of ['',...rel.split(path.sep)]) {
    dir = path.join(dir,part)
    check(fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory(), '台账根目录不可用 / Ledger root unavailable')
  }
  return root
}

function rootKey(root) {
  return root && path.isAbsolute(root) ? createHash('sha256').update(path.resolve(root)).digest('hex') : ''
}

export function createModule(env) {
  const store = storage(env.spaceHome,env.spaceId)
  const bySession = new Map()
  let disposed = false
  const active = () => !disposed && env.isAdvanced() && !env.policy?.safeMode
  function state(sid) {
    if (!bySession.has(sid)) {
      if (bySession.size>=64) bySession.delete(bySession.keys().next().value)
      bySession.set(sid,{history:[],next:new Map(),current:new Map(),matched:new Set()})
    }
    return bySession.get(sid)
  }
  function scope(sid,cfg,data) {
    const roleId = sid ? env.roles?.getRolePolicy?.(sid)?.id || '' : ''
    const root = env.getSpaceRecord?.()?.primaryDir
    const relocated = !!cfg.references.length && (!rootKey(root) || data.rootKey!==rootKey(root))
    return {root, roleId, relocated, refs:relocated?[]:cfg.references.filter(r=>!r.roleId || r.roleId===roleId)}
  }
  function prepare(sid,contexts,payload,attach) {
    if (!active() || !sid) return
    const data = store.read(), cfg = config(data.config)
    if (!cfg.enabled) return
    const s = state(sid)
    if (payload) {
      if (!Number.isSafeInteger(payload.turn) || payload.turn !== s.turn) {
        s.turn = payload.turn
        s.current = s.next; s.next = new Map(); s.matched.clear()
      }
      for (const word of matches(cfg,payload.messages)) s.matched.add(word)
    }
    const here=scope(sid,cfg,data)
    const scoped=attach ? here.refs.filter(r=>r.roleId) : []
    const {output,view} = project({sid,cfg,contexts,...here,refs:attach ? here.refs.filter(r=>!r.roleId) : here.refs,lookup:!!payload,
      matched:payload ? s.matched : new Set(), overrides:payload ? s.current : s.next})
    // The workspace keeps its own source order and full priority. Only the
    // remainder of its knowledge budget can serve ephemeral role references.
    if (attach) {
      const budget={...cfg.budget,knowledge:Math.max(0,cfg.budget.knowledge-view.knowledgeTokens)}
      const extra=scoped.length && budget.knowledge ? project({sid,cfg:{...cfg,budget},contexts:[],root:here.root,refs:scoped,lookup:true,matched:s.matched}) : null
      attach(extra?.output[0]?.text || '')
      if (extra) {
        view.knowledgeTokens+=extra.view.knowledgeTokens
        view.matches+=extra.view.matches
        view.limited ||= extra.view.limited
      }
    }
    s.view = view
    return output
  }
  function observe(request) {
    if (!active() || !request?.sessionId || request.purpose || !Array.isArray(request.messages) || !store.read().config.enabled) return
    const s = state(request.sessionId)
    s.history.push(snapshot(request,s.view))
    if (s.history.length>12) s.history.shift()
  }
  async function dispatch(args={},caller={}) {
    check(active() && (!args.spaceId || args.spaceId===env.spaceId),'请开启本空间的角色与知识增强 / Studio only')
    caller.signal?.throwIfAborted()
    const action = args.action || 'list', ui = caller.source==='ui'
    if (action==='help' || action==='describe') return {ok:true,actions:help}
    const data = store.read(), cfg = config(data.config), revision = data.revision
    if (action==='summary') return {ok:true,enabled:cfg.enabled,referenceCount:cfg.references.length,ruleCount:cfg.rules.length,pendingCount:data.pending.length}
    const sid = (caller.sessionId || (ui && args.sessionId)) ? key(caller.sessionId || args.sessionId) : ''
    check(!args.sessionId || args.sessionId===sid,'仅限当前对话 / Current session only')
    const s = state(sid)
    const here = scope(sid,cfg,data)
    const contexts = selectable(env.contextEngine,sid)
    const selection = new Set(contexts.map(c=>c.name.slice('dsh-workspaces:'.length)))
    const local = r=> !r.sessionId || r.sessionId===sid
    const visible = {...cfg,rules:cfg.rules.filter(local),references:ui ? cfg.references : here.refs}
    const needsRevision = () => check(args.revision === revision,'版本冲突，请刷新 / Revision conflict, refresh')
    if (action==='list' || action==='preview' || action==='save') {
      const next = args.config ? config(args.config) : visible
      const changed = JSON.stringify(visible)!==JSON.stringify(next)
      if (args.config) {
        check(next.rules.every(r=>local(r) && (selection.has(r.id) || visible.rules.some(x=>x.id===r.id))), '请核对来源 / Unknown source')
        if (ui && action==='save') for (const ref of next.references) {
          if (!cfg.references.some(r=>r.path===ref.path) || here.relocated && args.rebind===true) locate(here.root,ref.path)
        }
      }
      const simulated = args.query ? matches(next,[{role:'user',source:{kind:'user'},content:[{type:'text',text:field(args.query,240)}]}]) : new Set()
      // Preview is not a grant. Read only still-selected, already approved
      // references for this role, and never read while scheduling is disabled.
      const refs = here.refs.filter(r=>next.references.some(n=>n.path===r.path && n.roleId===r.roleId && n.keyword===r.keyword))
      const {view} = project({sid,cfg:next,contexts,...here,refs,overrides:s.next,matched:simulated,
        lookup:action!=='save' && cfg.enabled && next.enabled && !!args.query})
      if (action==='save') {
        needsRevision(); check(!!args.config)
        // AI can rearrange existing voluntary blocks and budget, not enable
        // data access, override an explicit off, or change reference scope.
        if (!ui) check(sid && cfg.enabled && next.enabled && JSON.stringify(next.references)===JSON.stringify(here.refs) &&
          next.rules.length===visible.rules.length && next.rules.every(r=>visible.rules.some(p=>JSON.stringify(p)===JSON.stringify(r))) &&
          next.budget.knowledge<=cfg.budget.knowledge && (cfg.budget.total===0 || next.budget.total>0 && next.budget.total<=cfg.budget.total),
          '请在面板审核范围变更 / Review access changes in the panel')
        const combined = config({...next,references:ui ? next.references : cfg.references,rules:[...next.rules,...cfg.rules.filter(r=>!local(r))]})
        const saved = store.change(revision,d=>{
          d.config = combined
          if (!here.relocated || ui && args.rebind===true) d.rootKey = rootKey(here.root)
        })
        if (!combined.enabled) bySession.clear()
        return {ok:true,revision:saved,enabled:combined.enabled,changed}
      }
      return {ok:true,revision,config:next,changed,view,roleId:here.roleId ? key(here.roleId) : '',sessionId:sid,
        actualUsage:null,once:Object.fromEntries(s.next),requests:s.history.map(({id,at})=>({id,at})),
        pending:data.pending.filter(p=>p.sessionId===sid).map(p=>({id:key(p.id),...draft(p),submitted:!!p.submitted})),
        compression:'compaction-basic',available:!!env.contextEngine,relocated:here.relocated}
    }
    if (action==='compare') {
      const a = s.history.find(x=>x.id===args.before), b = s.history.find(x=>x.id===args.after)
      return {ok:true,groups:compare(a,b),before:a.view,after:b.view,actualUsage:null}
    }
    if (action==='once') {
      needsRevision()
      check(sid && cfg.enabled && selection.has(args.id) && ['include','exclude','clear'].includes(args.mode))
      check(ui || args.id.startsWith('session-block:') && visible.rules.find(r=>r.id===args.id)?.mode==='demand','请在面板调整 / Review in panel')
      if (args.mode==='clear') s.next.delete(args.id)
      else s.next.set(args.id,args.mode)
      return {ok:true,once:Object.fromEntries(s.next)}
    }
    if (action==='search') {
      check(cfg.enabled && (ui || sid),'请启用知识来源 / Enable knowledge first')
      return {ok:true,...retrieve(here.root,here.refs,field(args.query,96))}
    }
    if (action==='recall') {
      const {from,to} = args
      check(sid && Number.isSafeInteger(from) && from>=0 && Number.isSafeInteger(to) && to>=from && to-from<50 && to<Number.MAX_SAFE_INTEGER)
      const invoke = ledgerCall(env,caller,sid,'ledger_recall')
      const session = liveAgent(env,sid).session, seqs = []
      for (let seq=from;seq<=to;seq++) {
        const e = session.eventAt(seq)
        if (e?.type==='user/message' && e.data?.source?.kind==='user') seqs.push(seq)
      }
      if (!seqs.length) return {ok:true,events:[]}
      const {events,truncated} = await invoke({mode:'events',seqs,reasoning:false,maxChars:8000})
      return {ok:true,truncated:!!truncated,events:events.filter(e=>seqs.includes(e.seq) && e.type==='user/message').map(e=>({seq:e.seq,
        text:typeof e.text==='string' && !/-----BEGIN/.test(e.text) ? e.text.split(/\r?\n/).map(line=>cleanLine(line)?line:'[redacted]').join('\n').slice(0,8000) : '[redacted]'}))}
    }
    if (action==='propose') {
      needsRevision(); check(sid && data.pending.length<100,'请在当前对话处理待审建议 / Review existing drafts first')
      const item = {id:randomUUID(),sessionId:sid,...draft(args),target:rootKey(resolveSpaceLedgerRoot(env.getSpaceRecord()))}
      check(!data.pending.some(p=>p.sessionId===sid && p.text===item.text),'建议已存在 / Duplicate proposal')
      return {ok:true,id:item.id,revision:store.change(revision,d=>d.pending.push(item)),status:'pending'}
    }
    if (action==='review') {
      needsRevision(); check(ui && sid && args.confirm===true,'须人工确认 / Human confirmation required')
      const p = data.pending.find(x=>x.id===args.id && x.sessionId===sid)
      check(p && ['approve','reject'].includes(args.decision))
      const remove = d=>{d.pending = d.pending.filter(x=>x.id!==p.id)}
      if (args.decision==='reject') return {ok:true,revision:store.change(revision,remove),status:'dismissed'}
      check(!p.submitted, '已提交过，请先核对台账 / Verify previous submission in ledger')
      const item = draft(p), principle = item.kind==='principle'
      const invoke = ledgerCall(env,caller,sid,principle?'ledger_propose_principle':'ledger_lessons')
      const root = ledgerRoot(env.getSpaceRecord())
      check(rootKey(root)===p.target,'台账位置已变化，请重新提议 / Ledger moved; submit again')
      // Reserve with CAS before async dispatch; never replay a partial external write.
      const lock = store.change(revision,d=>{ d.pending.find(x=>x.id===p.id).submitted=true })
      const result = await invoke(principle ? {root,op:'add',text:item.text,reason:`${item.title} · ${item.source}`} :
        {root,op:'add',type:'经验',kind:'其他',title:item.title,source:item.source,fix:item.text})
      const id = key(principle?result.proposalId:result.id)
      let saved = null
      try { saved = store.change(lock,remove) } catch { /* leave blocked receipt for manual reconciliation */ }
      return {ok:true,revision:saved,status:principle?'pending-ledger-authorization':'recorded',id,reconcile:saved===null}
    }
    throw Error('未知知识操作 / Unknown knowledge action')
  }
  return {dispatch,prepare,observe,dispose(){ disposed=true; bySession.clear() }}
}
