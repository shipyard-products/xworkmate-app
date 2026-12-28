// Passive diagnosis only. No lifecycle, config mutation, repair, or provider request entry points.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeJsonAtomic } from './fs-utils.js'
import { scanWorkspaceEvents } from './events-center.js'
import { resolveDshInstall, resolveSpaceHome } from './paths.js'
import { callSpaceInternalDelegate } from './space-delegate.js'
import { arr, clean, dataRoot, errorExcerpt, guard, ident, iso, json, recent } from './hall/doctor-records.js'
import { inspectProfile } from './hall/doctor-profile.js'
import { inspectPoolStoreHealth } from './pool-store.js'
import { inspectSecretsHealth } from './pool-secrets.js'
import { inspectOAuthHealth } from './pool-oauth.js'

const ID = /^[a-z0-9][a-z0-9_-]{3,80}$/i
const capacity = 200
export function resolveDoctorReportsDir(mainHome) { return guard(mainHome,path.join(dataRoot(mainHome),'doctor-reports')) }
function fileNames(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile() && /^dr-[\w-]+\.json$/.test(e.name)).map(e=>e.name).sort().reverse()
}
export function saveDoctorReport(mainHome, report) {
  const dir = resolveDoctorReportsDir(mainHome), reportId = report.reportId || `dr-${Date.now()}-${randomUUID().slice(0,8)}`
  if (!ID.test(reportId)) throw Error('非法的报告 ID')
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const filePath = guard(dir,path.join(dir,reportId+'.json'))
  const saved = {...report,reportId,checkedAt:report.checkedAt || iso()}
  writeJsonAtomic(filePath,saved)
  for (const file of fileNames(dir).slice(capacity)) try { fs.unlinkSync(guard(dir,path.join(dir,file))) } catch {}
  return {report:saved,filePath}
}
export function getDoctorReport(mainHome, reportId) {
  if (!ID.test(String(reportId||''))) return null
  const dir = resolveDoctorReportsDir(mainHome)
  let doc
  try { doc=json(guard(dir,path.join(dir,reportId+'.json'))) } catch {return null}
  if (!Array.isArray(doc?.reports)) return null
  if (doc.schema === 2) return doc.reportId===reportId && doc.reports.every(r=>r && Array.isArray(r.findings) && Array.isArray(r.checks) && Array.isArray(r.unchecked)) ? doc : null
  // Legacy reports stay on disk unchanged. Omit embedded repair payloads, secrets and unstructured advice.
  const reports = doc.reports.filter(Boolean).map((r,i)=>({
    spaceId:ident(r.spaceId),spaceName:clean(r.spaceName),runtimeState:ident(r.runtimeState),health:'incomplete',
    checks:[],unchecked:[{title:'旧报告未记录检查覆盖率'}],events:[],
    findings:arr(r.findings).map((f,j)=>({faultId:`${reportId}-${i+1}-${j+1}`,severity:ident(f.severity),code:ident(f.code),title:clean(f.title).split(/（仅自动/)[0],detail:errorExcerpt(f.detail),observedAt:doc.checkedAt,impact:'历史记录'})),
    summary:{errors:Number(r.summary?.errors)||0,warnings:Number(r.summary?.warnings)||0,unchecked:1}
  }))
  return {reportId,checkedAt:clean(doc.checkedAt),scopeLabel:clean(doc.scopeLabel),scopeSpaceId:ident(doc.scopeSpaceId),source:ident(doc.source),schema:1,checkedCount:reports.length,overallHealth:'incomplete',reports}
}
export function listDoctorReports(mainHome,{spaceId,limit}={}) {
  const result=[]
  for (const file of fileNames(resolveDoctorReportsDir(mainHome))) {
    const doc=getDoctorReport(mainHome,file.slice(0,-5))
    if (!doc || (spaceId && !doc.reports.some(r=>r?.spaceId===spaceId))) continue
    const sum=key=>doc.reports.reduce((s,r)=>s+(Number(r?.summary?.[key])||0),0)
    const {reportId,checkedAt,scopeLabel,scopeSpaceId,source,overallHealth}=doc
    result.push({reportId,checkedAt,scopeLabel,scopeSpaceId,source,overallHealth,checkedCount:doc.reports.length,totalErrors:sum('errors'),totalWarnings:sum('warnings'),unchecked:sum('unchecked'),spaceIds:doc.reports.map(r=>r?.spaceId)})
    if (result.length>=Math.max(1,Number(limit)||100)) break
  }
  return result
}
export function deleteDoctorReport(mainHome, reportId=null) {
  const dir=resolveDoctorReportsDir(mainHome)
  if (reportId && !ID.test(reportId)) return {ok:false,error:'非法的报告 ID'}
  let deleted=0
  for (const file of fileNames(dir)) if (!reportId || file===reportId+'.json') { fs.unlinkSync(guard(dir,path.join(dir,file))); deleted++ }
  return {ok:true,deleted}
}
export function rejectRepair(args) {
  if (args?.autoFix || (args?.fixActions && (!Array.isArray(args.fixActions) || args.fixActions.length))) throw Error('体检仅记录事实，不接受修复参数')
}
export function appendFact(rep, {severity='info',code,title,detail='',impact='运行状态',file='',key='',error='',at=''}) {
  const row={severity,code:ident(code),title:clean(title),detail:clean(detail),impact:clean(impact),file:clean(file),key:clean(key),observedAt:iso(),occurredAt:at||null,error:errorExcerpt(error)}
  if (['error','warning'].includes(severity)) {
    row.faultId='F-'+randomUUID().slice(0,13)
    rep.findings.push(row)
  } else if (severity==='unknown') rep.unchecked.push(row)
  else rep.checks.push(row)
}
export function summarize(doc) {
  for(const r of doc.reports) {
    const errors=r.findings.filter(f=>f.severity==='error').length,warnings=r.findings.length-errors
    Object.assign(r.summary,{errors,warnings,unchecked:r.unchecked.length,checks:r.checks.length})
    r.health=errors?'unhealthy':warnings?'warning':r.unchecked.length?'incomplete':'healthy'
  }
  doc.overallHealth=['unhealthy','warning','incomplete','healthy'].find(s=>doc.reports.some(r=>r.health===s))||'incomplete'
  return doc
}
export function persistReport(home,doc) {
  const {report,filePath}=saveDoctorReport(home,summarize(doc)); return {...report,savedPath:filePath}
}
function runtime(rep,rt,states,metrics) {
  const add=f=>appendFact(rep,f)
  add({code:'runtime',title:'管理器状态',detail:`${ident(rt.state)} · PID ${rt.pid??'—'} · port ${rt.port??'—'} · ready ${rt.readyMs??'—'} ms · busy ${!!rt.busy}`,file:'host-manager',key:'state'})
  if (rt.state==='crashed') add({severity:'error',code:'space_crashed',title:'管理器标记为空间崩溃',error:rt.lastError,file:'host-manager',key:'lastError',impact:'空间进程'})
  const errors=arr(rt.stderrTail).map(errorExcerpt).filter(Boolean)
  if (errors.length) add({severity:'warning',code:'stderr',title:`最近 stderr 中有 ${errors.length} 条诊断标记`,error:errors.join(' '),file:'host-manager',key:'stderrTail',impact:'运行日志'})
  for(const field of ['pid','port']) {
    const same=Object.entries(states).filter(([id,s])=>id!==rep.spaceId && rt[field] && rt[field]===s?.[field])
    if (same.length) add({severity:'warning',code:'runtime_duplicate',title:`管理器中重复 ${field}`,detail:same.map(([id])=>id).join('、'),file:'host-manager',key:field,impact:'进程归属'})
  }
  rep.metrics=null
  if (!metrics) add({severity:'unknown',code:'metrics',title:'未取得进程树与磁盘采样'})
  else {
    const m=Object.fromEntries(Object.entries(metrics).filter(([k,v])=>['memoryMB','cpuPercent','diskBytes','processCount','uptimeMs'].includes(k)&&Number.isFinite(v)))
    rep.metrics=m
    add({code:'metrics',title:'硬件采样',detail:JSON.stringify(m)})
    for(const [field,limit,code] of [['memoryMB',1024,'high_memory'],['cpuPercent',70,'high_cpu'],['diskBytes',524288000,'large_disk']]) if(m[field]>=limit) add({severity:'warning',code,title:`${field} = ${m[field]} ≥ ${limit}`,key:field,file:'host-manager',impact:'资源使用'})
  }
}
async function online(rep,hostManager,sp) {
  const add=f=>appendFact(rep,f)
  if (!['running','keepalive'].includes(rep.runtimeState)) return add({severity:'unknown',code:'offline',title:'未检查实时响应、实际装载与连接',detail:rep.runtimeState})
  const inst=hostManager.instances?.get(sp.id)
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(inst?.origin) || (inst.launchUrl && !inst.launchUrl.startsWith(inst.origin+'/?token=')) || (sp.isolationMode==='isolated' && sp.isolationOptions?.controlPlaneScope==='minimal')) return add({severity:'unknown',code:'channel',title:'无可用的本地诊断通道'})
  const start=Date.now()
  try {
    const r=await callSpaceInternalDelegate({hostManager,spaceId:sp.id,subroute:'diagnostics',body:{action:'inspect'},timeoutMs:4000})
    if(r.spaceId!==sp.id || !Array.isArray(r.facts)) return add({severity:'unknown',code:'incompatible',title:'诊断响应未包含匹配的空间与数据'})
    add({code:'response',title:`诊断通道响应 ${Date.now()-start} ms`,detail:`PID ${Number(r.pid)}`})
    if(inst.pid && r.pid && r.pid!==inst.pid) add({severity:'warning',code:'pid_mismatch',title:'管理器 PID 与诊断进程不同',detail:`${Number(inst.pid)} / ${Number(r.pid)}`,key:'pid',impact:'进程归属'})
    for(const f of r.facts.slice(0,150)) add(f)
  } catch(e) {
    add({severity:'warning',code:'runtime_response',title:`诊断请求未完成 · ${Date.now()-start} ms`,error:e,file:'/internal/delegate/diagnostics',impact:'运行态取证'})
    add({severity:'unknown',code:'live_inventory',title:'实时装载与连接状态未知'})
  }
}
export async function runSpaceDoctor(opts) {
  rejectRepair(opts)
  const {mainHome,registry,hostManager,spaceId,mcpCatalog,source='ui',persist=true}=opts
  const spaces=spaceId ? [registry.get(spaceId)].filter(Boolean) : registry.list({includeArchived:false})
  if(spaceId && !spaces.length) throw Error('未找到工作空间')
  const installAnchor=resolveDshInstall({installAnchor:opts.installAnchor}).installAnchor
  const states=hostManager?.listStatuses?.() || {}
  let metrics={},events=null
  try {metrics=await hostManager?.sampleSpacesMetrics?.()} catch {}
  try {events=scanWorkspaceEvents({mainHome,registry,hostManager,mcpCatalog,installAnchor}).events} catch {}
  const reports=[]
  for (const sp of spaces) {
    const rt=hostManager?.getStatus?.(sp.id) || {state:'unknown'}
    const home=resolveSpaceHome(mainHome,sp.id)
    const rep={spaceId:sp.id,spaceName:clean(sp.name),isolationMode:sp.isolationMode==='isolated'?'isolated':'normal',runtimeState:ident(rt.state),findings:[],checks:[],unchecked:[],events:recent(home,40),summary:{}}
    reports.push(rep)
    const add=f=>appendFact(rep,f)
    runtime(rep,rt,states,metrics?.[sp.id])
    const seen=new Set()
    for(const e of rep.events) {
      if(!['model','mcp','load','host'].includes(e.kind)) continue
      const key=e.kind+'/'+(e.subject||e.source||'')
      if(seen.has(key)) continue
      seen.add(key)
      if(['error','aborted','failed','disconnected','crashed'].includes(e.state)) add({severity:'warning',code:'recent_'+e.kind,title:`最近一次记录 · ${e.kind} / ${e.state}`,detail:[e.subject,e.code,e.elapsedMs!=null?e.elapsedMs+' ms':null].filter(Boolean).join(' · '),error:e.error,at:e.at,file:'doctor-history',key:ident(e.kind),impact:'历史事件，不代表当前连接'})
    }
    try {inspectProfile({mainHome,home,sp,registry,installAnchor,mcpCatalog,rep,add})} catch(e){add({severity:'unknown',code:'profile_read',title:'配置核验未完成',error:e})}
    const pending=events?.filter(e=>e.spaceId===sp.id)
    rep.summary.pendingEvents=pending?.length??null
    add({code:'approval',title:pending?`审批中心待处理 ${pending.length} 项`:'未取得审批事件',severity:pending?'info':'unknown',detail:pending?.map(e=>ident(e.category)).join('、'),impact:'变更审批'})
    await online(rep,hostManager,sp)
    for (const [code,title] of [['browser','页面渲染与重复控件'],['groups','副本插件分组核验'],['model','指定模型请求'],['mcp','指定 MCP 探测']]) add({severity:'unknown',code,title,detail:'本次未启用'})
  }
  const doc=summarize({schema:2,checkedAt:iso(),source:ident(source),scopeSpaceId:spaceId||null,scopeLabel:spaceId?reports[0].spaceName:`全部空间 (${reports.length})`,checkedCount:reports.length,reports})
  try {
    const storeHealth = inspectPoolStoreHealth(mainHome)
    const secretsHealth = inspectSecretsHealth(mainHome)
    const oauthHealth = inspectOAuthHealth(mainHome)
    const poolIssues = [...(storeHealth.issues || []), ...(secretsHealth.issues || []), ...(oauthHealth.issues || [])]
    doc.poolDiagnostics = {
      ok: storeHealth.ok && secretsHealth.ok && oauthHealth.ok && poolIssues.every(i => i.severity !== 'error'),
      packageCount: storeHealth.packageCount || 0,
      versionCount: storeHealth.versionCount || 0,
      orphanDirs: storeHealth.orphanDirs || [],
      secretEntryCount: secretsHealth.entryCount || 0,
      oauthGrantCount: oauthHealth.grantCount || 0,
      issues: poolIssues,
    }
  } catch {}
  return persist ? persistReport(mainHome,doc) : doc
}
