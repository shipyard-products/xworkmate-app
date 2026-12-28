import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readRoleFile, mutateRoleFile } from '../role-library.js'
import { check, checked, checkTool, dependencies, dependency, execute, FlowError, form, ops, resolveStep, service, text, tools, types, validate } from './flows-engine.js'

const now = () => new Date().toISOString()
const runId = /^run-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const blank = () => ({schema:1, revision:0, items:[]})
const mode = caller => caller.source === 'ui' ? 'ui' : 'ai'
const fresh = (a,b) => check(a === b, '版本已变化，请重新加载并比较后重试')
const publicError = e => e instanceof FlowError ? e.message : '宿主操作失败，请检查依赖、权限与存储后重试'
const excerpt = value => {
  const s = JSON.stringify(value)
  return !s || s.length <= 3000 ? value : {excerpt:s.slice(0,3000), total:s.length}
}
function fileIn(home, name) {
  check(name === 'library' || (typeof name === 'string' && runId.test(name)), '记录标识无效')
  let dir = path.resolve(home)
  for (const part of ['', 'studio', 'flows']) {
    dir = path.join(dir, part)
    let stat = fs.lstatSync(dir, {throwIfNoEntry:false})
    if (!stat) {
      check(part, '空间目录不存在')
      try { fs.mkdirSync(dir, {mode:0o700}) } catch (e) { if (e.code !== 'EEXIST') throw e }
      stat = fs.lstatSync(dir)
    }
    check(stat.isDirectory() && !stat.isSymbolicLink(), '拒绝链接或异常目录')
  }
  const file = path.join(dir, `${name}.json`)
  const stat = fs.lstatSync(file, {throwIfNoEntry:false})
  check(!stat || (stat.isFile() && stat.nlink === 1 && !stat.isSymbolicLink()), '拒绝链接或异常文件')
  return file
}
const find = (db, id) => {
  const entry = db.items.find(x => x.id === id)
  check(entry, '找不到该流程或技能'); return entry
}
const versionOf = (item, version = item.versions.length) => {
  check(Number.isInteger(version) && version > 0 && version <= item.versions.length, '版本不存在')
  return item.versions[version-1].data
}
function summary(item) {
  const {id,kind,status,versions} = item, d = versionOf(item)
  return { id, kind, status, version:versions.length, name:d.name, description:d.description || '', updatedAt:versions.at(-1).at,
    ...(kind === 'flow' ? {fields:d.fields, dependencies:dependencies(d)} : {}) }
}
function save(db, args, caller) {
  const kind = args.kind ?? 'flow', data = args.data
  check(['skill','flow'].includes(kind), '类型需为 flow / skill')
  if (kind === 'flow') validate(data)
  else {
    checked(data, 96*1024); text(data.name); text(data.description ?? '',1000,true); text(data.steps,32000); text(data.example ?? '',16000,true)
    check(Object.keys(data).every(k => ['name','description','steps','example','source'].includes(k)), '技能字段不支持')
    if (data.source != null) text(data.source,512,true)
  }
  let item
  if (args.id) {
    item = find(db,args.id)
    check(item.kind === kind && item.status !== 'archived', '类型不一致或已归档')
    check(mode(caller) === 'ui' || item.status === 'draft', '请另存 AI 草稿，在面板比较后启用')
    fresh(item.versions.length, args.version)
  } else {
    item = {id:`${kind}-${randomUUID()}`, kind, status:(mode(caller) !== 'ui' || kind === 'skill' || args.draft) ? 'draft' : 'enabled', versions:[]}
    db.items.push(item)
  }
  item.versions.push({at:now(), by:mode(caller), data})
  return item
}
function runSummary(run) {
  const {id,flowId,name,version,status,updatedAt,cursor,revision} = run
  return {id,flowId,name,version,status,updatedAt,cursor,revision}
}
function present(run, caller) {
  const node = run.flow.nodes[run.cursor]
  return {...runSummary(run), total:run.flow.nodes.length, reason:run.reason, error:run.error,
    next:node, output:excerpt(run.values[run.flow.nodes[run.cursor-1]?.id]),
    ...(mode(caller)==='ui' && (run.reason === 'review' || run.reason === 'model') ? {review:resolveStep(run.flow,run).value} : {}),
    trace:run.trace.map(x => mode(caller)==='ui' ? {...x, result:x.error ? undefined : excerpt(run.values[x.id])} :
      {id:x.id,op:x.op,ms:x.ms,skipped:x.skipped,error:x.error})}
}

// Read only the visible text of the current session. No tool payloads, reasoning or history-file scans.
async function messages(env, caller) {
  const sessionId = caller.sessionId
  check(mode(caller) === 'ui' && sessionId, '请在当前对话的工坊里圈选；AI 可直接提供已选片段')
  const ctrl = service(env,'sessionController')
  check(ctrl?.state, '当前宿主不支持读取对话，请粘贴已脱敏片段')
  const state = await ctrl.state({sessionId}, caller.signal)
  const view = state.state ?? state, throughSeq = view.cursor ?? view.seq ?? view.lastSeq
  const page = ctrl.events && Number.isInteger(throughSeq) ? await ctrl.events({address:{kind:'session',sessionId},throughSeq,maxMessages:40},caller.signal) : state
  const records = page?.output?.records ?? page?.records ?? view.messages ?? []
  const list = []
  for (const rec of records.slice(-100)) {
    const e = rec.event || rec
    const m = e.type === 'assistant/message' ? e.data?.message : e.type === 'user/message' ? e.data : rec
    const role = e.type === 'user/message' ? 'user' : m?.role
    if (!['user','assistant'].includes(role)) continue
    // rc.4 also stores plugin reminders and context injections as user/message.
    if (role === 'user' && m?.source?.kind !== 'user') continue
    if (role === 'assistant' && e.type !== 'assistant/message') continue
    const content = m?.content ?? m?.text
    const body = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b=>b.text).join('\n') : ''
    if (!body.trim()) continue
    try { checked(body, 256*1024) } catch { continue }
    list.push({seq:e.seq ?? list.length, role, text:body.slice(0,3000), truncated:body.length>3000})
  }
  return list.slice(-40)
}
function extract(args) {
  const {fragments, name, kind = 'skill'} = args
  check(Array.isArray(fragments) && fragments.length && fragments.length <= 16, '请选择 1–16 段成功经验')
  text(name); fragments.forEach(x => text(x,3000))
  if (kind === 'flow') return validate({name, description:'根据所选片段整理；请逐步校对检查点。', fields:[{key:'material',label:'材料',type:'text',required:true}],
    nodes:fragments.map((x,i) => ({id:`step${i+1}`, op:'pause', params:{prompt:x}}))})
  check(kind === 'skill','类型应为 skill / flow')
  return {name, description:'从所选片段整理，未自动启用', source:text(args.source ?? '手动选段',512,true),
    steps:text(fragments.map((x,i)=>`${i+1}. ${x}`).join('\n'),32000), example:fragments.at(-1)}
}

export function createModule(env) {
  const pathFor = key => fileIn(env.spaceHome, key)
  const read = () => readRoleFile(pathFor('library'), blank())
  function change(args, edit) {
    return mutateRoleFile(pathFor('library'),blank(), db => {
      fresh(db.revision,args.revision)
      const item = edit(db)
      db.revision++
      return {revision:db.revision, item:summary(item)}
    })
  }
  function writable(run) {
    if (!run.version) return
    const item = find(read(),run.flowId)
    check(item.status === 'enabled', '该流程已停用')
    fresh(item.versions.length,run.version)
    fresh(JSON.stringify(versionOf(item)), JSON.stringify(run.flow))
  }
  function persist(run) {
    run.updatedAt = now()
    mutateRoleFile(pathFor(run.id),{schema:1,revision:0}, draft => {
      fresh(draft.revision,run.revision); run.revision++; Object.assign(draft,run)
    })
  }
  function visible(run, caller) {
    return run && run.sessionId === caller.sessionId && (mode(caller) === 'ui' || (caller.sessionId && run.source === 'ai'))
  }
  function lookup(id, caller) {
    const run = readRoleFile(pathFor(id),null)
    check(visible(run,caller) && run.id === id,'记录不存在或不属于当前对话')
    validate(run.flow); checked(run.inputs,96*1024); checked(run.values,1024*1024)
    if (mode(caller) === 'ai') for (const node of run.flow.nodes.slice(0,run.cursor)) {
      const dep = dependency(node)
      if (tools.includes(dep) && run.values[node.id] != null) checkTool(env,caller,dep)
    }
    return run
  }
  async function advance(run, args, caller, active) {
    const step = args.step === true
    const resume = args.action === 'resume'
    const approved = resume && mode(caller) === 'ui' && args.confirm === true ? run.reason : ''
    if (resume && ['model','review'].includes(run.reason)) check(approved,'此节点等待用户在面板检查后确认')
    const first = run.cursor
    run.reason = ''; run.error = ''; run.status = 'running'
    persist(run) // reserve the cursor with CAS before any async work
    while (run.cursor < run.flow.nodes.length) {
      const current = run.flow.nodes[run.cursor], start = performance.now()
      let input
      try {
        active(); writable(run)
        const {n, skip, value} = resolveStep(run.flow,run)
        input = excerpt(value)
        const reason = n.op === 'pause' ? 'review' : n.op === 'model' ? 'model' : ''
        if (!skip && reason && !(run.cursor === first && approved === reason)) {
          run.status = 'paused'; run.reason = reason; break
        }
        const verify = dependency(n) ? () => { active(); writable(run) } : active
        const result = skip ? null : n.op === 'pause' ? (args.answer ?? value) : await execute(env,caller,n,value,verify)
        active(); writable(run)
        checked(result,256*1024)
        const values = {...run.values, [n.id]:result}
        checked(values,1024*1024)
        run.values = values
        run.trace.push({id:n.id, op:n.op, input, skipped:skip, ms:Math.round(performance.now()-start)})
        run.cursor++
        if (run.cursor === run.flow.nodes.length) {run.status = 'done'; break}
        if (step) {run.status = 'paused'; run.reason = 'step'; break}
      } catch (e) {
        run.status = 'failed'; run.error = publicError(e)
        run.trace.push({id:current.id,op:current.op,input,error:run.error,ms:Math.round(performance.now()-start)})
        break
      }
      persist(run)
    }
    persist(run)
    active()
    return {run:present(run,caller)}
  }
  async function dispatch(args = {}, caller = {}) {
    const sessionId = caller.agent?.session?.id || caller.agent?.session?.header?.id || caller.sessionId || ''
    check(typeof sessionId === 'string' && sessionId.length <= 256, '会话标识无效')
    caller = {...caller, sessionId, source:mode(caller)}
    const active = () => {
      check(env.isAdvanced() && !env.signal?.aborted, '空间增强未启用')
      check(!caller.signal?.aborted, '操作已取消')
    }
    active()
    args = Object.fromEntries(Object.entries(args).filter(([,v])=>v!==undefined))
    checked(args,256*1024)
    const {action = 'list', id} = args
    // A hall inspection does not own a local session. Never pool unrelated AI
    // runs under the empty ID, even when a sessionId was supplied in args.
    const unbound = mode(caller) === 'ai' && !sessionId
    if (unbound && ['run','trial','inspect','read','resume','retry','recover'].includes(action)) {
      throw new FlowError('请在原空间对话中运行或回读 / Open the original workspace session to run or read results')
    }
    if (action === 'help' || action === 'describe') return {ops,tools,types,
      actions:['list','get','compare','save','rollback','status','messages','extract','preview','run','trial','inspect','read','resume','retry','recover'],
      usage:'list → get {id,version?} / compare {id,version,other?}; save {revision,id?,version?,kind:flow|skill,draft?,data}; status {revision,id,status:enabled|disabled|archived|draft}、rollback {revision,id,version} 仅手动。AI 修改现有已启用项时请另存 draft:true。extract {name,kind,fragments:string[]} 生成可编辑草稿，未保存。技能为 {name,description,steps,example}，不自动注入。',
      flow:'data={name,description,fields:[{key,label,type,required,default?,options?}],nodes:[{id,op,from?:input.key或前序节点.字段,params?,when?:{path,equals},each?:boolean,parallel?:1..4}]}; 默认取上一步。search 输入查询文字，tool {name} 输入查询对象，value {literal?}，pick {fields}，unique {by}，sort {by,desc}，filter {by,equals或contains}，slice {start,limit}，format {as:json|lines|markdown}，parse 解析 JSON，pause {prompt}，model {model:provider/model,prompt}。',
      run:'preview/run {id,version?,inputs,step?}; trial {data,inputs,step?} 实际执行；inspect {id:run.id}; read {id,node:节点ID或input,offset?} 取 JSON 分页；resume/retry {id,revision:run.revision,step?}。暂停 review/model 仅用户检查后确认；无自动执行或扩权。'}
    if (action === 'messages') {
      const selected = await messages(env,caller)
      active()
      return {messages:selected}
    }
    if (action === 'extract') return {draft:extract(args)}
    if (action === 'list') {
      const db = read(), items = db.items.map(summary)
      const dir = path.dirname(pathFor('library'))
      const recent = unbound ? [] : fs.readdirSync(dir).filter(f => f.endsWith('.json') && runId.test(f.slice(0,-5))).map(f => {
        const file = pathFor(f.slice(0,-5)); return {file, time:fs.lstatSync(file).mtimeMs}
      }).sort((a,b)=>b.time-a.time)
      const runs = []
      for (const {file} of recent) {
        const r = readRoleFile(file,null)
        if (visible(r,caller)) runs.push(runSummary(r))
        if (runs.length >= 30) break
      }
      return {revision:db.revision,flows:items.filter(x=>x.kind==='flow' && x.status==='enabled'),drafts:items.filter(x=>x.status==='draft'),
        archived:items.filter(x=>x.status==='archived'),skills:items.filter(x=>x.kind==='skill' && x.status==='enabled'),items,runs,
        tools:tools.map(name=>{try {checkTool(env,caller,name); return {name,available:true}} catch(e) {return {name,available:false,reason:publicError(e)}}})}
    }
    if (action === 'get' || action === 'compare') {
      const db = read(), item = find(db,id), data = versionOf(item,args.version)
      const out = {revision:db.revision, item:summary(item),data, history:item.versions.map(({at,by},i)=>({at,by,version:i+1}))}
      if (action === 'compare') {
        const other = versionOf(item,args.other)
        out.diff = [...new Set([...Object.keys(data),...Object.keys(other)])].filter(k=>JSON.stringify(data[k])!==JSON.stringify(other[k])).map(field=>({field,before:data[field],after:other[field]}))
      }
      return out
    }
    if (action === 'save') return change(args,db=>save(db,args,caller))
    if (action === 'status' || action === 'rollback') {
      check(mode(caller)==='ui','请用户手动确认版本切换或启停')
      return change(args,db=>{
        const item = find(db,id)
        if (action === 'status') {
          check(['enabled','draft','disabled','archived'].includes(args.status),'状态无效')
          item.status = args.status
        } else {
          check(item.status!=='archived','请先解除归档')
          item.versions.push({at:now(),by:'ui',data:versionOf(item,args.version)})
        }
        return item
      })
    }
    if (['preview','run','trial'].includes(action)) {
      const trial = action === 'trial' || (action==='preview' && !id)
      const item = trial ? null : find(read(),id)
      if (item) {
        check(item.kind==='flow' && item.status==='enabled','仅能运行启用中的流程')
        if (args.version != null) fresh(item.versions.length,args.version)
      }
      const flow = validate(trial ? args.data : versionOf(item))
      const inputs = action==='preview' && args.definitionOnly ? {} : form(flow,args.inputs)
      if (action==='preview') return {inputs,dependencies:dependencies(flow),nodes:flow.nodes.map(({id,op})=>({id,op}))}
      return advance({schema:1,id:`run-${randomUUID()}`,revision:0,source:mode(caller),sessionId,flowId:item?.id || '',version:item?.versions.length || 0,
        name:flow.name,flow,inputs,values:{},cursor:0,trace:[]},args,caller,active)
    }
    if (['inspect','read','resume','retry','recover'].includes(action)) {
      check(typeof id === 'string' && runId.test(id),'运行标识无效')
      const run = lookup(id,caller)
      if (action==='inspect') return {run:present(run,caller)}
      if (action==='read') {
        check(args.node==='input'|| Object.hasOwn(run.values,args.node),'该节点尚无结果')
        const raw = JSON.stringify(args.node==='input'?run.inputs:run.values[args.node]), offset = args.offset ?? 0
        check(Number.isInteger(offset) && offset>=0 && offset<=raw.length,'偏移超出范围')
        return {text:raw.slice(offset,offset+8192),offset,total:raw.length}
      }
      fresh(run.revision,args.revision)
      if (action==='recover') {
        check(mode(caller)==='ui' && run.status==='running' && Date.now()-Date.parse(run.updatedAt)>180000,'运行仍在进行，超时 3 分钟后可手动标记中断')
        run.status='failed'; run.error='上次未正常结束；重试前请检查原请求是否完成'; persist(run); return {run:present(run,caller)}
      }
      check(run.status===(action==='retry'?'failed':'paused'),'运行状态不匹配，请刷新')
      check(run.trace.length<100,'尝试过多，请新建运行')
      writable(run)
      return advance(run,args,caller,active)
    }
    throw new FlowError('未知动作，请先调用 describe')
  }
  return {async dispatch(...args) {
    try { return {ok:true,...await dispatch(...args)} } catch (e) { throw new Error(publicError(e)) }
  }}
}
