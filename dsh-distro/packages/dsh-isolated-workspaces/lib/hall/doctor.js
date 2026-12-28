import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { resolveSpaceHome } from '../paths.js'
import { deleteDoctorReport, getDoctorReport, listDoctorReports, persistReport, rejectRepair, runSpaceDoctor } from '../space-doctor.js'
import { arr, clean, digest, ident, iso, observeManager, readFile, recent } from './doctor-records.js'
export { observeSpace } from './doctor-records.js'
export { spaceDiagnostics } from './doctor-runtime.js'

export const doctorActions=['run','list_reports','get_report','get_fault','events','export']
export const doctorFields={
  action:{type:'string',enum:doctorActions,description:'run 仅采集可见事实；get_fault 以故障编号查询；events 查本地变更；export 导出报告或故障。'},
  spaceId:{type:'string',description:'指定空间；run 不填则为全部未归档空间。'},
  reportId:{type:'string',description:'体检报告 ID'},faultId:{type:'string',description:'异常事实编号 F-…'},
  limit:{type:'number',description:'历史条数，最多 200'},format:{type:'string',enum:['markdown','text','json']}
}
function selectFindings(doc,ids) {
  if(!ids.length)return doc
  const reports=doc.reports.map(r=>({spaceId:r.spaceId,spaceName:r.spaceName,runtimeState:r.runtimeState,findings:r.findings.filter(f=>ids.includes(f.faultId))})).filter(r=>r.findings.length)
  if(!reports.length)throw Error('没有匹配的故障编号')
  return {reportId:doc.reportId,checkedAt:doc.checkedAt,reports}
}

// A shareable report is built from a closed vocabulary, not redacted with a path
// regex. Even titles, event strings, legacy records and keys can contain local data.
const categories={
  'Runtime|运行状态':'runtime space_crashed stderr runtime_duplicate metrics high_memory high_cpu large_disk offline channel incompatible response pid_mismatch runtime_response live_inventory recent_host recent_load recent_model recent_mcp',
  'Configuration|配置':'profile_read profile profile_corrupt record_missing registry_copy manifest main_changed policy reload directory dir_missing',
  'Plugins|插件':'dependency_missing plugin_versions missing_plugins isolated_plugin_copy_missing duplicate_bundle loader load_failed load_unmatched activation groups',
  'Network|网络':'isolated_port isolated_port_unassigned isolated_port_conflict_risk isolated_port_collision plugin_listener listeners plugin_port_seen tcp bridge proxy',
  'Credentials|凭据':'isolated_credentials_empty stale_credential_lock',
  'Tools and models|工具与模型':'model_policy skills abilities offline_shared_mcp mcp_missing isolated_mcp_conflict_risk tools tool_missing plugin_l2 providers default_provider direct unavailable model mcp',
  'Roles and Studio|角色与增强':'roles delegate presets flows knowledge ledger default_role_missing role_routes orphan_task delegate_status knowledge_ref',
  'Operations|运行管理':'approval snapshot schedule_without_keepalive schedule browser wake',
}
const exportCodes=new Map(Object.entries(categories).flatMap(([label,codes])=>codes.split(' ').map(code=>[code,label.split('|')])))
function shareFact(f,en) {
  const code=exportCodes.has(f.code)?f.code:'unknown'
  const severity=['error','warning','unknown','info'].includes(f.severity)?f.severity:'unknown'
  const title=(exportCodes.get(code)||['Other check','其他检查'])[en?0:1]
  // Modern fault references are random, unlike legacy IDs derived from report names.
  const ref=typeof f.faultId==='string'&&/^F-[0-9a-f]{8}-[0-9a-f]{4}$/.test(f.faultId)?{faultId:f.faultId}:{}
  return {...ref,severity,code,title}
}
export function renderReport(doc,format='markdown',ids=[],lang='zh') {
  const en=lang==='en', project=f=>shareFact(f,en)
  const reports=selectFindings(doc,ids).reports.map((r,i)=>({
    workspace:i+1,findings:r.findings.map(project),
    ...(!ids.length?{unchecked:arr(r.unchecked).map(project),checks:arr(r.checks).map(project)}:{}),
  }))
  if(format==='json')return JSON.stringify({redacted:true,reports},null,2)
  const md=format==='markdown', lines=[(md?'# ':'')+(en?'Workspace diagnostics (redacted)':'空间体检（已脱敏）')]
  for(const r of reports) {
    lines.push('',(md?'## ':'')+(en?'Workspace ':'空间 ')+r.workspace)
    for(const [name,rows] of [[en?'Findings':'异常',r.findings],[en?'Unchecked':'未检测',r.unchecked],[en?'Details':'明细',r.checks]]) if(rows?.length) {
      lines.push('',`${md?'### ':''}${name}`)
      for(const f of rows)lines.push('- '+[f.faultId,f.severity,f.code,f.title].filter(Boolean).join(' · '))
    }
  }
  return lines.join('\n')
}
function profileVersion(env,sp) {
  const profile=path.join(resolveSpaceHome(env.mainHome,sp.id),'profiles','web')
  const rt=env.hostManager.getStatus(sp.id)
  return digest(JSON.stringify([sp,rt.state,rt.pid,rt.port,rt.startedAt,...['package.json','cordis.patch.yml','manifest.json'].map(name=>readFile(path.join(profile,name)))]))
}
export function createDoctor(env) {
  const {mainHome,registry,hostManager}=env
  const grants=new Map(),active=new Set(), stop=env.externalOwner?()=>{}:observeManager(env)
  const spaces=()=>registry.list({includeArchived:false}).map(s=>({id:s.id,name:clean(s.name),state:hostManager.getStatus(s.id).state,models:arr(s.models?.allowed).filter(m=>m.includes('/')).map(ident),servers:arr(s.allowedGroups).filter(g=>g.startsWith('mcp:')).map(g=>ident(g.slice(4)))}))
  const locate=id=>{ const sp=id && registry.get(id); if(!sp || sp.archived) throw Error('未找到未归档空间'); return sp }
  const collect=async(spaceId,source,persist)=>{
    let mcpCatalog
    try {mcpCatalog=await env.collectMcpCatalog?.()} catch {}
    return runSpaceDoctor({mainHome,registry,hostManager,spaceId,source,persist,installAnchor:env.installAnchor,mcpCatalog})
  }
  async function dispatch(args={},caller={}) {
    rejectRepair(args)
    const action=args.action || (args.faultId?'get_fault':args.reportId?'get_report':'run'), ui=caller?.source==='ui'
    const {spaceId,reportId,faultId}=args, limit=Math.min(200,Math.max(1,Number(args.limit)||30))
    if(!ui && (!doctorActions.includes(action) || Object.keys(args).some(k=>!Object.hasOwn(doctorFields,k)))) throw Error('主动检测仅限大厅逐项确认')
    if(action==='run') return collect(spaceId,ui?'ui':'ai-tool',true)
    if(action==='events') { const sp=locate(spaceId);return {spaceId,events:recent(resolveSpaceHome(mainHome,sp.id),limit)} }
    if(action==='list_reports') return {reports:listDoctorReports(mainHome,{spaceId,limit}),...(ui?{spaces:spaces()}: {})}
    if(['get_report','get_fault','export'].includes(action)) {
      const ids=faultId?[faultId]:arr(args.faultIds)
      if(action==='get_fault'&&!faultId) throw Error('须指定故障编号')
      let doc=reportId && getDoctorReport(mainHome,reportId)
      if(!reportId && faultId) for(const summary of listDoctorReports(mainHome,{spaceId,limit:200})) {
        const record=getDoctorReport(mainHome,summary.reportId)
        if(record?.reports.some(r=>r.findings.some(f=>f.faultId===faultId))) {doc=record;break}
      }
      if(!doc) throw Error('未找到体检报告或故障')
      if(spaceId) {
        doc.reports=doc.reports.filter(r=>r.spaceId===spaceId)
        if(!doc.reports.length) throw Error('报告不含指定空间')
        doc.checkedCount=doc.reports.length; doc.scopeSpaceId=spaceId; doc.scopeLabel=doc.reports[0].spaceName; doc.overallHealth=doc.reports[0].health
      }
      if(action==='export') return {reportId:doc.reportId,text:renderReport(doc,args.format,ids,ui?args.lang:undefined)}
      return selectFindings(doc,ids)
    }
    if(!ui) throw Error('未知操作')
    if(action==='delete_report' && reportId) return deleteDoctorReport(mainHome,reportId)
    const sp=locate(spaceId)
    if(action==='preview') {
      const plan=Object.freeze({spaceId,wake:args.wake===true,browser:args.browser===true,groups:args.groups===true,model:ident(args.model),mcp:ident(args.mcp)})
      if((args.model && args.model!==plan.model) || (args.mcp && args.mcp!==plan.mcp)) throw Error('模型或 MCP 名称无效')
      if(!plan.wake&&!plan.browser&&!plan.groups&&!plan.model&&!plan.mcp) throw Error('请选择深检项目')
      const rt=hostManager.getStatus(spaceId)
      if(plan.wake && (rt.state!=='stopped'||!hostManager.supportsDoctorLease)) throw Error('空间未停止或管理器不支持独占唤醒')
      if((plan.model||plan.mcp||plan.browser) && !plan.wake && !['running','keepalive'].includes(rt.state)) throw Error('目标未运行，未授权唤醒')
      if(plan.model && (!plan.model.includes('/') || (sp.models?.allowed?.length && !sp.models.allowed.includes('*') && !sp.models.allowed.includes(plan.model)))) throw Error('模型不在空间可用范围')
      if(plan.mcp && !arr(sp.allowedGroups).some(g=>g==='*'||g==='mcp:'+plan.mcp)) throw Error('MCP 不在空间可用范围')
      const ticket=randomUUID(), expires=Date.now()+90000
      for(const [key,g] of grants) if(g.expires<Date.now() || g.plan.spaceId===spaceId) grants.delete(key)
      grants.set(ticket,{plan,version:profileVersion(env,sp),expires})
      return {plan,spaceName:clean(sp.name),ticket,expires}
    }
    if(action==='confirm') {
      const grant=grants.get(args.ticket); grants.delete(args.ticket)
      if(!grant || args.confirm!==true || grant.plan.spaceId!==spaceId || Date.now()>=grant.expires || grant.version!==profileVersion(env,sp)) throw Error('确认已过期或空间状态已变化，请重新核对')
      if(active.has(spaceId)) throw Error('此空间正在深检')
      active.add(spaceId)
      try {
        const {runProbes}=await import('./doctor-probes.js')
        if(grant.version!==profileVersion(env,locate(spaceId))) throw Error('空间状态已变化')
        const doc=await runProbes(env,sp,grant.plan,()=>collect(spaceId,'ui',false))
        doc.checkedAt=iso(); doc.scope=grant.plan
        return persistReport(mainHome,doc)
      } finally {active.delete(spaceId)}
    }
    throw Error('未知操作')
  }
  return {dispatch,dispose:()=>{grants.clear();stop()}}
}
