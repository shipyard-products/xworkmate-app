import fs from 'node:fs'
import path from 'node:path'
import {resolveSpaceHome} from './paths.js'
import {assertNoResident} from './studio/portable-guard.js'

const backends=new Map([
  ['skill',async()=> (await import('./private-skill.js')).privateSkill],
  ['plugin',async()=> (await import('./private-plugin.js')).privatePlugin],
  ['local_tool',async()=> (await import('./private-tool.js')).privateTool],
  ['mcp',async()=> (await import('./private-mcp.js')).privateMcp],
])

// UI requests and approved agent calls share the implementation, not the
// authorization path. Never accept a destination home or approval in payloads.
export function createPrivateAssets(env){
  const {policy}=env
  let writing=false,closed=false
  function check(write){
    const {spaceId,spaceHome,mainHome}=policy
    const record=policy.getSpaceRecord()
    if(closed||!spaceId||record?.id!==spaceId||record.archived||!spaceHome||!mainHome||
      path.relative(resolveSpaceHome(mainHome,spaceId),spaceHome)||
      ![path.dirname(spaceHome),spaceHome].every(d=>fs.lstatSync(d,{throwIfNoEntry:false})?.isDirectory()))
      throw Error('当前空间不可用 / Workspace unavailable')
    if(write){
      if(policy.safeMode)throw Error('安全模式只允许查看 / Safe mode is read only')
      assertNoResident(mainHome,spaceId)
    }
  }
  async function dispatch(input,callCtx){
    const {kind,action,name}=input||{}
    const load=backends.get(kind)
    if(!load || !['list','install','remove'].includes(action) || (input.scope!=null && input.scope!=='space') || input.deleteFromMain)
      throw Error('不支持的空间扩展操作 / Invalid workspace extension action')
    const writingNow=action!=='list'
    if(writingNow && (typeof name!=='string'||!name.trim()||name!==name.trim()))throw Error('请填写有效名称 / Enter a valid name')
    if(writingNow && (writing||env.assetWriting))throw Error('正在保存另一项扩展，请稍后重试 / Another extension is being saved')
    const args={kind,action,name}
    if(action==='install') for(const key of ['code','content','dir','files','serverConfig','replace'])if(Object.hasOwn(input,key))args[key]=structuredClone(input[key])
    if(writingNow)writing=env.assetWriting=true
    try {
      const run=await load()
      if(kind==='local_tool')await env.ready
      callCtx?.signal?.throwIfAborted?.()
      check(writingNow)
      const online = new Set((await env.onlineNames?.(kind) || []).map(n=>n.toLowerCase()))
      if(writingNow && online.has(name.toLowerCase()))throw Error('此项由在线安装管理 / Manage this item under online extensions')
      const result=await run(env,args,callCtx)
      if(!result?.ok||!Array.isArray(result.items))throw Error('未取得变更回执，请刷新清单 / Check the list before retrying')
      if(kind==='plugin') {
        const {readSpaceExclusivePlugins}=await import('./generator.js')
        const known=new Set(result.items.map(r=>r.name))
        for(const row of readSpaceExclusivePlugins({mainHome:policy.mainHome,spaceId:policy.spaceId})){
          if(!known.has(row.name))result.items.push({name:row.name,removable:false,state:row.enabled&&!policy.safeMode?'saved':'disabled',description:'通过空间插件管理器维护 / Managed by the workspace plugin manager'})
        }
      }
      if(writingNow && result.needsReload) policy.markPluginSettingsChanged?.()
      result.items=result.items.filter(item=>!online.has(item.name.toLowerCase()))
      return {...result,scope:'space',kind,action,readOnly:!!policy.safeMode}
    } finally {if(writingNow)writing=env.assetWriting=false}
  }
  dispatch.dispose=()=>{closed=true}
  return dispatch
}
