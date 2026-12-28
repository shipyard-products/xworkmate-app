import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolveSpaceHome } from '../paths.js'
import { safeRemoveDir } from '../fs-utils.js'
import { appendFact } from '../space-doctor.js'
import { callSpaceInternalDelegate } from '../space-delegate.js'
import { arr, ident, json, readFile } from './doctor-records.js'
import { packageId } from './doctor-profile.js'
import { inspectPage } from './doctor-browser.js'

const run=promisify(execFile)
// Copy only entry sources, not configuration, secrets, linked trees or plugin data.
// Re-evaluate every projected bundle graph, including references to excluded dependencies.
async function groups(home,sp,add) {
  const dir=path.join(home,'profiles','web'), bundles=arr(json(path.join(dir,'package.json'))?.dsh?.profile?.bundles)
  const all=[...new Set(arr(sp.plugins).filter(p=>packageId(p)&&!p.startsWith('@deepseek-ai/') && !['dsh-isolated-workspaces','dsh-workspaces'].includes(p)))]
  const names=all.slice(0,32)
  if(!names.length) return add({severity:'unknown',title:'没有可分组的第三方插件'})
  if(names.length!==all.length) add({severity:'unknown',title:`超出 32 项的 ${all.length-names.length} 个插件未分组`})
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dshws-profile-'))
  try {
    const items=[]
    for(const name of names) {
      const base=path.join(dir,'node_modules',name), pkg=json(path.join(base,'package.json'))
      const issues=[], needs=arr(pkg?.dsh?.client?.inject).filter(packageId)
      if(!bundles.includes(name)) issues.push('NOT_LISTED')
      if(!pkg) issues.push('PACKAGE_UNREADABLE')
      else {
        for(const dep of Object.keys(pkg.dependencies||{}).filter(packageId)) {
          const candidates=[base,dir]
          try {candidates.push(fs.realpathSync(base))}catch{}
          if(!candidates.some(d=>fs.existsSync(path.join(d,'node_modules',dep,'package.json')))) issues.push('NOT_IN_MODULE_DIRS:'+dep)
        }
        const entry=p=>typeof p==='string'?p:p?.import||p?.default
        const entries=[entry(pkg.exports?.['.'])||pkg.main||entry(pkg.exports),entry(pkg.exports?.['./client'])].filter(v=>typeof v==='string')
        if(!entries.length) issues.push('NO_ENTRY_DECLARED')
        for(const value of new Set(entries)) {
          const file=path.resolve(base,value), rel=path.relative(base,file)
          if(!rel || rel.startsWith('..') || path.isAbsolute(rel) || !/\.[cm]?js$/i.test(rel)) {issues.push('ENTRY_UNCHECKED');continue}
          const source=readFile(file)
          if(source===null) {issues.push('ENTRY_UNREADABLE');continue}
          const copy=path.join(root,randomUUID()+(/\.mjs$/i.test(rel) || (pkg.type==='module'&&!/\.cjs$/i.test(rel))?'.mjs':'.cjs'))
          fs.writeFileSync(copy,source,{flag:'wx',mode:0o600})
          try {
            await run(process.execPath,['--check',copy],{cwd:root,windowsHide:true,timeout:2500,maxBuffer:65536,env:{ELECTRON_RUN_AS_NODE:'1',SystemRoot:process.env.SystemRoot,HOME:root,USERPROFILE:root}})
          } catch(e) {issues.push(/SyntaxError/.test(e.stderr||'')?'SYNTAX_ERROR':'CHECK_FAILED')}
        }
      }
      items.push({name,needs,issues})
    }
    const file=path.join(root,'package.json')
    const batchSize=Math.ceil(names.length/8)
    for(let index=-1;index<names.length;index=index<0?0:index+batchSize) {
      const excluded=index<0?[]:names.slice(index,index+batchSize)
      fs.writeFileSync(file,JSON.stringify({dsh:{profile:{bundles:bundles.filter(n=>!excluded.includes(n))}},plugins:items.filter(p=>!excluded.includes(p.name))}))
      const copy=json(file), active=copy.dsh.profile.bundles
      const issues=copy.plugins.flatMap(p=>[...p.issues,...p.needs.filter(n=>names.includes(n)&&!active.includes(n)).map(n=>'INJECT_NOT_LISTED:'+n)].map(code=>p.name+' '+code))
      add({severity:index<0 && issues.length?'warning':'info',title:`${index<0?'基线':'排除 '+excluded.join('、')} · ${copy.plugins.length} 项 / ${issues.length} 条记录`,detail:issues.join('；') || '清单及显式入口检查完成，未执行插件',file:dir,key:'dsh.profile.bundles'})
    }
  } finally {safeRemoveDir(root)}
}
export async function runProbes(env,sp,plan,collect) {
  const {mainHome,hostManager:hm}=env, id=sp.id, home=resolveSpaceHome(mainHome,id)
  const lease=randomUUID(), start=Date.now(), notes=[]
  let doc,opened,attempted=false
  function wake(title,severity='info',error) { notes.push({title,severity,error,code:'wake',impact:'唤醒与恢复',file:'host-manager'}) }
  try {
    if(plan.wake) {
      if(hm.getStatus(id)?.state!=='stopped' || !hm.supportsDoctorLease) throw Error('目标状态变化')
      attempted=true
      try {
        const rt=await hm.start(id,{doctorLease:lease,regenerate:false})
        if(!rt.reused && rt.pid) {opened=rt;wake(`唤醒 PID ${rt.pid} · ${Date.now()-start} ms`)}
        else wake('未取得独占进程','unknown')
      } catch(e){wake(`唤醒失败 · ${Date.now()-start} ms`,'error',e)}
    } else opened=hm.getStatus(id)
    doc=await collect()
    const rep=doc.reports[0]
    for(const code of ['model','mcp','browser','groups']) if(plan[code]) {
      rep.unchecked=rep.unchecked.filter(f=>f.code!==code)
      const add=f=>appendFact(rep,{impact:'主动检测',code,...f})
      try {
        if(code==='groups') {await groups(home,sp,add);continue}
        const rt=hm.getStatus(id)
        if(!opened||rt.pid!==opened.pid||rt.port!==opened.port||!['running','keepalive'].includes(rt.state)||!/^http:\/\/127\.0\.0\.1:\d+$/.test(rt.origin) || (rt.launchUrl&&!rt.launchUrl.startsWith(rt.origin+'/?token='))) {add({severity:'unknown',title:`${code} · 原进程未就绪或已变化`});continue}
        if(code==='browser') {
          const r=await inspectPage(rt)
          if(r.state!=='inspected') { add({severity:'unknown',title:'未找到兼容的无头浏览器'});continue }
          add({title:`独立页面 · ${r.ms} ms · 可见控件 ${r.controls} · 重复 ID ${r.duplicateIds}`,detail:`ready=${r.ready} · blank=${r.blank} · 阻止请求 ${r.blocked}`,severity:!r.ready||!r.controls||r.blank||r.duplicateIds?'warning':'info',file:rt.origin,key:'document'})
          add({title:`空间模式标记 ${r.workspace?'已出现':'未出现'} · 空间切换入口 ${r.switches} 个`,severity:r.workspace&&r.switches===1?'info':'warning',file:'document',key:'data-dsh-workspace-mode / data-dshws-ws-icon'})
          for(const error of new Set(r.errors)) add({severity:'warning',title:'页面加载错误',error,file:rt.origin,key:'CDP'})
          continue
        }
        const r=await callSpaceInternalDelegate({hostManager:hm,spaceId:id,subroute:'diagnostics',body:{action:'probe',confirmed:true,[code]:plan[code]},timeoutMs:15500})
        if(r.spaceId!==id || r.kind!==code || r.subject!==plan[code]) throw Error('响应不匹配')
        add({severity:r.state==='received'?'info':r.state==='error'?'error':'unknown',title:`${code} · ${plan[code]} · ${ident(r.state)} · ${Number(r.elapsedMs)} ms`,detail:`${ident(r.code)} ${r.detail||''}`,file:'/internal/delegate/diagnostics',key:code})
      } catch(e) {add({severity:'unknown',title:`${code} · 本次探测未完成`,error:e})}
    }
  } finally {
    if(attempted) try {
      const current=hm.getStatus(id)
      if(opened && (current.busy || opened.pid!==current.pid)) throw Error('进程变化或正在工作')
      if(opened && typeof hm.assertInterruptible==='function') await hm.assertInterruptible(id)
      const result=await hm.stop(id,{doctorLease:lease})
      if(result?.ok && hm.getStatus(id).state==='stopped') wake('已恢复停止状态')
      else wake('未确认恢复停止状态 · '+ident(result?.reason),'warning')
    } catch(e) {wake('空间正在工作、进程已变化或未能确认空闲；未确认停止','warning',e)}
    if(doc) for(const note of notes) appendFact(doc.reports[0],note)
  }
  return doc
}
