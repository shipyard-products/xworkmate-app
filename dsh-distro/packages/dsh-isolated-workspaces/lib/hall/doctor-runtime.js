import { Server } from 'node:net'
import { arr, errorExcerpt, ident, record, service } from './doctor-records.js'
import { listGateSessions,gateCapabilities } from '../tool-gate-bridge.js'
import { discoverSkills } from '../runtime-skills.js'

// Called only by the authenticated internal diagnostics route. No user-defined prompt or tool invocation.
async function probe({ctx,policy,body}) {
  const {model,mcp}=body, sp=policy.getSpaceRecord(), start=Date.now()
  if (!sp || Boolean(model)===Boolean(mcp) || body.confirmed!==true || policy.safeMode) throw Error('缺少唯一目标或空间策略')
  const subject=model||mcp, kind=model?'model':'mcp', signal=AbortSignal.timeout(10000)
  if(!ident(subject)||ident(subject)!==subject) throw Error('目标格式无效')
  const done=(state,code,detail='')=>{
    const event={kind,subject,state,code:ident(code),elapsedMs:Date.now()-start,source:'probe'}
    record(policy.spaceHome,'space',event)
    return {ok:true,spaceId:policy.spaceId,...event,detail}
  }
  try {
    if(model) {
      const n=model.indexOf('/'), provider=model.slice(0,n), name=model.slice(n+1), allowed=sp.models?.allowed
      if(n<1 || !name || !Array.isArray(allowed) || (allowed.length && !allowed.includes('*') && !allowed.includes(model))) return done('unknown','POLICY')
      const llm=service(ctx,'llm')
      if(typeof llm?.stream!=='function' || !llm.listProviders?.().some(p=>(p.id||p.provider||p)===provider)) return done('unknown','NO_PROVIDER')
      const request=Object.freeze({provider,model:name,maxTokens:1,signal,tools:[],messages:[{role:'user',content:[{type:'text',text:'1'}]}]})
      for await (const chunk of llm.stream(request)) {
        if(chunk.type!=='finish') continue
        const state=chunk.reason?.kind
        if(['error','aborted'].includes(state)) return done('error',chunk.reason?.failure?.code || state)
        return done(state?'received':'unknown',state||'NO_REASON')
      }
      return done('unknown','NO_FINISH')
    }
    if(!arr(sp.allowedGroups).some(g=>g==='*'||g==='mcp:'+mcp)) return done('unknown','POLICY')
    const manager=service(ctx,'mcpManager'), item=manager?.list?.().find(s=>s.name===mcp)
    if(!item || item.status?.state==='disabled' || typeof manager.probe!=='function') return done('unknown','NO_DIRECT_MCP')
    const r=await manager.probe(mcp,{signal,timeoutMs:9000,maxPages:1,maxToolNames:1})
    const closed=r.closeConfirmed===true && !r.cleanupError
    return done(r.ok && closed?'received':'error',closed?r.stage||'LIST':'CLEANUP',`tools/list ≤ 1 · close=${closed} · ${errorExcerpt(r.message)}`)
  } catch(e) {return done('error',ident(e.code)||ident(e.name)||'FAILED',errorExcerpt(e))}
}
export async function spaceDiagnostics({ctx,policy,mcpClient,toolGate,body={},failures=[]}) {
  if(body.action==='probe') return probe({ctx,policy,body})
  if(body.action!=='inspect') throw Error('未知诊断请求')
  const facts=[], sp=policy.getSpaceRecord()
  const add=(code,title,detail='',severity='info',key='',error='')=>facts.push({code,title,detail,severity,key,impact:title,file:'runtime',error:errorExcerpt(error)})
  function check(code,title,fn) {
    try { if(fn()!==false) return } catch {}
    add(code,title,'未取得运行态数据','unknown')
  }
  check('policy','配置生效',()=>{
    const delta=policy.getReloadStatus?.(sp)
    if(!delta || typeof delta.needsReload!=='boolean') return false
    add('reload','空间配置',`needsReload=${delta.needsReload}`,delta.needsReload?'warning':'info','needsReload')
  })
  // Only the current Node host, not an OS-wide socket scan. Absence says nothing about child processes.
  check('listeners','当前 Host 监听',()=>{
    if(typeof process._getActiveHandles!=='function') return false
    const ports=process._getActiveHandles().filter(h=>h instanceof Server && h.listening).map(h=>h.address()?.port).filter(Number.isInteger)
    add('listeners',`PID ${process.pid} 的活动 TCP 监听`,ports.join('、') || '未列出')
    for(const [pkg,port] of Object.entries(sp?.isolatedPorts||{})) if(ports.includes(port)) add('plugin_port_seen','当前 Host 持有配置端口（未归因到插件）',`${ident(pkg)} · ${port}`)
  })
  check('loader','插件装载',()=>{
    const loader=service(ctx,'loader')
    if(typeof loader?.entries!=='function') return false
    const items=[...loader.entries()].filter(e=>!e?.options?.disabled && !e?.disabled)
    const loaded=items.filter(e=>e?.fiber?.state===2).map(e=>ident(e?.options?.name||e?.name)).filter(Boolean)
    add('loader','Loader 启用条目',`共 ${items.length} · 活跃 ${loaded.length} · ${loaded.join('、')}`)
    for(const e of items.filter(e=>e?.fiber?.state===3)) add('load_failed','插件实例失败',ident(e?.options?.name||e?.name),'error','fiber.state',e?.fiber?.error)
    for(const name of arr(sp?.plugins)) if(!loaded.includes(name)) add('load_unmatched','未按同名匹配活跃插件实例（包名可不同）',ident(name),'unknown','plugins')
  })
  for(const f of failures) add('activation','工作空间模块挂载失败','','error','apply',f.message)
  check('tools','工具注册',()=>{
    const tools=service(ctx,'tools'), all=tools?.visible?.() || tools?.getAll?.()
    if(!all) return false
    const names=Array.from(all instanceof Map?all.keys():all,x=>ident(x?.name||x)).filter(Boolean)
    add('tools','当前全局可见工具',`${names.length} 项 · MCP ${names.filter(x=>x.startsWith('mcp__')).length}`)
    for(const g of arr(sp?.allowedGroups)) if(g.startsWith('tool:') && !names.includes(g.slice(5))) add('tool_missing','明确允许的工具不在全局可见列表',ident(g),'warning','allowedGroups')
  })
  if(toolGate) check('plugin_l2','插件工具组权限',()=>{
    const view=toolGate.buildTriStateView('',undefined,{localOnly:true})
    const denied=toolGate.computeDenySet('')
    for(const g of view.groups) {
      if(g.kind!=='plugin'||!g.intermediateDisabled||!g.tools.every(name=>denied.has(name))) continue
      const explicit=sp?.allowedGroups?.includes('deny:'+g.groupId)
      add('plugin_l2',explicit?'插件工具组已明确关闭':'插件工具已注册但未通过空间白名单',`${ident(g.groupId)} · ${g.toolCount}`,explicit?'info':'warning','allowedGroups')
    }
  })
  try {
    const list=await service(ctx,'skills')?.list?.({cwd:policy.primaryDir})
    if(!Array.isArray(list)) throw Error()
    add('skills','可见技能',`${list.length} 项 · ${list.map(s=>ident(s.name||s.id||s)).join('、')}`)
  } catch {add('skills','运行态技能','未取得运行态数据','unknown')}
  if(toolGate) try {
    const sessions=await listGateSessions(ctx)
    let total=0, web=0, cua=0, missing=0, noReader=0
    for(const {id} of sessions.slice(0,8)) {
      const v=await gateCapabilities(ctx,toolGate,id)
      if(v.scope!=='agent') continue
      total++
      if(v.visible.includes('web_search') || v.visible.includes('web_fetch')) web++
      if(v.visible.includes('cua_run_code')||v.visible.includes('cua')&&v.declared.includes('run_code')) {
        cua++
        if(!v.visible.some(name=>name.toLowerCase()==='skill'))noReader++
        const scope=service(ctx,'agents')?.get?.(id)
        const rows=await discoverSkills(ctx,[],{scope,cwd:scope?.session?.cwd||policy.primaryDir})
        if(!rows.some(s=>s.name==='computer-use'&&s.provider==='dsh-cua')) missing++
      }
    }
    add('abilities','已加载对话抽样',`Agent ${total}/${sessions.length} · web ${web} · CUA ${cua}`,total?'info':'unknown')
    if(noReader)add('abilities','电脑工具可见但缺少技能读取入口',`skill × ${noReader}`,'warning','agentPreset')
    if(missing) add('abilities','电脑工具可见但未发现配套技能',`computer-use × ${missing}`,sp?.allowedSkills?.includes('deny:computer-use')?'info':'warning','allowedSkills')
  } catch {add('abilities','已加载对话抽样','未取得运行态数据','unknown')}
  check('providers','模型提供商',()=>{
    const list=service(ctx,'llm')?.listProviders?.()
    if(!Array.isArray(list)) return false
    const ids=list.map(p=>ident(p.id||p.provider||p))
    add('providers','本地注册提供商',`${list.length} 项 · ${ids.join('、')}`)
    const def=sp?.models?.defaultModel
    if(def?.includes('/') && !ids.includes(def.split('/')[0])) add('default_provider','默认模型提供商未在当前目录列出',ident(def),'warning','models.defaultModel')
  })
  check('direct','直连 MCP',()=>{
    const list=service(ctx,'mcpManager')?.list?.()
    if(!Array.isArray(list)) return false
    add('direct','直连 MCP',`${list.length} 项`)
    for(const item of list) add('mcp_state',`MCP · ${ident(item.name)}`,`${ident(item.status?.state)} ${ident(item.status?.reason)}`,item.status?.state==='failed'?'warning':'info','mcpManager.status')
  })
  if(sp?.isolationMode!=='isolated') check('proxy','共享目录代理',()=>{
    const proxy=mcpClient?.getConnectionState?.()
    if(!proxy) return false
    const svc=proxy.services
    add('proxy','共享目录代理',`connected=${!!proxy.connected} · source=${ident(svc?.source)}`,proxy.connected?'info':'warning','connected',proxy.lastError)
    for(const row of arr(svc?.unavailable)) add('unavailable','MCP 不可用',`${ident(row.server)} · ${ident(row.code)}`,'warning','services.unavailable')
    for(const row of arr(svc?.modelProxies)) add('tcp','模型代理 TCP',`${ident(row.provider)}:${Number(row.port)} · ${ident(row.tcp)}`,row.tcp==='connected'?'info':row.tcp==='unknown'?'unknown':'warning','services.modelProxies')
    for(const row of arr(svc?.bridges)) add('bridge','主端桥接',`${ident(row.plugin)} · ${ident(row.state)}`,row.state==='main_offline'?'warning':'info','services.bridges')
  })
  return {ok:true,spaceId:policy.spaceId,pid:process.pid,facts}
}
