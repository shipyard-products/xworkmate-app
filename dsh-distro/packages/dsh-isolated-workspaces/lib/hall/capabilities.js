import { createHash } from 'node:crypto'
import * as gate from '../tool-gate-bridge.js'
import { groupAllowed } from '../group-policy.js'
import { discoverSkills } from '../runtime-skills.js'
import { service } from './doctor-records.js'
import { assertNoResident } from '../studio/portable-guard.js'
import {compareOfficialSettings,syncOfficialSettings} from '../official-settings.js'

export function seedAbilities(args) {
  const {items}=compareOfficialSettings(args)
  const ids=items.filter(r=>r.canSync).map(r=>r.id)
  if(!ids.length)return {ok:true,count:0}
  return syncOfficialSettings({...args,ids,expectedItems:items})
}

export function liveAgent(ctx,sid) {
  if(!sid) return undefined
  try {return service(ctx,'agents')?.get?.(sid) || undefined} catch {return undefined}
}
const basic=['web_search','web_fetch','ask_user_question','skill','terminal_open','subagent']
const named=rec=>basic.filter(name=>rec?.allowedGroups?.includes('tool:'+name))
function additions(rec,view) {
  const allowed=rec?.allowedGroups
  if (!Array.isArray(allowed) || view.scope!=='agent') return []
  return basic.filter(name=>{
    const g=view.groups.find(row=>row.kind==='builtin' && row.tools.includes(name))
    return g && !groupAllowed(allowed,g.groupId) && !allowed.includes('tool:'+name) && !allowed.includes(name) && !view.own.includes(name)
  })
}
const stamp=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const settingsArgs=(policy,space)=>({mainHome:policy.mainHome,installAnchor:policy.installAnchor,space})
export async function inspectAbilities({ctx,policy,toolGate,sessionId='',compact=false}) {
  const rec=policy.getSpaceRecord(), a=liveAgent(ctx,sessionId)
  const view=await gate.gateCapabilities(ctx,toolGate,sessionId)
  const sessions=await gate.listGateSessions(ctx)
  const {visible,known,declared,own,scope,preset}=view
  const skillRows=await discoverSkills(ctx,[],{scope:a,cwd:a?.session?.cwd||policy.primaryDir})
  const skill=skillRows.some(s=>s.name==='computer-use' && s.provider==='dsh-cua')
  const families={}
  const rows=[]
  const groups=new Map(view.groups.flatMap(g=>g.tools.map(n=>[n,g])))
  for (const name of new Set([...known,...visible,...declared])) {
    const group=groups.get(name), family=gate.toolFamily(name)
    const row={name,family,group:group?.groupId||'',own:own.includes(name),visible:visible.includes(name),declared:declared.includes(name)}
    if (!row.visible) {
      if (name==='run_code' && row.declared) row.reason='entry'
      else if(group?.l2AllowedTools?.includes(name)&&!group.l3EnabledTools?.includes(name)) row.reason='session'
      else if(!row.own && group?.l2AllowedTools && !group.l2AllowedTools.includes(name)) row.reason='space'
      else row.reason='other'
    }
    const counts=families[family]??={known:0,visible:0,declared:0}
    counts.known++;counts.visible+=Number(row.visible);counts.declared+=Number(row.declared)
    if(!compact || family!=='other' || basic.includes(name)) rows.push(row)
  }
  let items=[],settingsError=false,parallel=null
  try {
    items=compareOfficialSettings(settingsArgs(policy,rec)).items
  } catch {settingsError=true}
  try {const n=service(ctx,'agentLoop')?.config?.maxParallelToolCalls?.get?.(); if(Number.isInteger(n)) parallel=n} catch {}
  const canWrite=!!rec && !!policy.mainHome && !policy.safeMode
  return {ok:true,scope,preset,sessionId,sessions,limited:!!view.limited,canWrite,items,settingsError,parallel,
    counts:{known:known.length,visible:visible.length,declared:declared.length},families,rows,
    computer:{skill,reader:visible.some(n=>n.toLowerCase()==='skill'),disabled:!!rec?.allowedSkills?.includes('deny:computer-use'),entry:visible.includes('cua_run_code')?'cua_run_code':preset==='ptc'&&visible.includes('cua')&&declared.includes('run_code')?'ptc':null},
    additions:additions(rec,view),named:named(rec),revision:stamp([rec?.allowedGroups,items]),needsReload:!!policy.getReloadStatus?.(rec)?.needsReload}
}

// Never accept arbitrary patches here. Compare the exact data shown to the user
// again after asynchronous discovery, before the synchronous read/modify/write.
export async function changeAbilities({ctx,policy,toolGate,sessionId},body) {
  const fail=()=>({ok:false,error:'选项或配置已变化，请刷新 / Options changed. Refresh and review.'})
  if (!['sync','allow','remove'].includes(body.action)||!Array.isArray(body.ids)||!body.ids.length||policy.safeMode||!policy.mainHome) return fail()
  const view=await gate.gateCapabilities(ctx,toolGate,sessionId)
  const rec=policy.getSpaceRecord(), args=settingsArgs(policy,rec)
  assertNoResident(policy.mainHome,policy.spaceId)
  const {items}=compareOfficialSettings(args)
  if (!rec || body.revision!==stamp([rec.allowedGroups,items])) return fail()
  const ids=[...new Set(body.ids)]
  if (body.action==='sync') {
    if (!ids.every(id=>items.some(row=>row.id===id&&row.canSync===true))) return fail()
    const result=syncOfficialSettings({...args,ids,expectedItems:items})
    if(result.count) policy.markPluginSettingsChanged()
    return {...result,needsReload:!!result.count}
  }
  const remove=body.action==='remove',available=remove?named(rec):additions(rec,view)
  if(!ids.every(id=>available.includes(id))) return fail()
  const keys=ids.map(id=>'tool:'+id)
  policy.updateSpaceRecord({allowedGroups:remove?rec.allowedGroups.filter(k=>!keys.includes(k)):[...rec.allowedGroups,...keys]})
  toolGate.refreshAllAgents?.('capabilities')
  return {ok:true,count:ids.length}
}
