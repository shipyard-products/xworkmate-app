// Only the authenticated, same-origin UI may change its own policy. No body-supplied actor.
import path from 'node:path'
import fs from 'node:fs'
import { writeJsonAtomic, readJsonSafe } from './fs-utils.js'
import { policyOf, policyPatch } from './instance-policy.js'
import { createInstanceInstructions } from './instance-instructions.js'
import { createCenterActions } from './center-actions.js'
import { createResourceCenter } from './resource-center.js'
import { createPoolInstaller } from './pool-installer.js'
import { syncResourceConfig } from './center-sync.js'
import { createMigration } from './instance-migration.js'
import { WorkspaceRegistry } from './registry.js'
import { installContextEngine } from './context-engine.js'
import { isValidSpaceId } from './paths.js'

const mainFile = root => path.join(root,'plugin-data','dsh-isolated-workspaces','main-instance.json')
export function mainRecord(root) {
  const saved = root && readJsonSafe(mainFile(root),null)
  return {id:'main', name:'Main', primaryDir:'', extraDirs:[], context:saved?.context || {},
    ...(saved?.instancePolicy ? policyPatch({id:'main'},saved.instancePolicy) : {})}
}
function saveMain(root,patch) {
  const file=mainFile(root)
  for(const item of [path.dirname(path.dirname(file)),path.dirname(file),file]) {
    if(fs.lstatSync(item,{throwIfNoEntry:false})?.isSymbolicLink()) throw Error('Redirected main policy path')
  }
  if(fs.existsSync(file)&&!readJsonSafe(file,null)) throw Error('Invalid main policy; original preserved')
  const next={...mainRecord(root),...patch}
  writeJsonAtomic(file,{instancePolicy:next.instancePolicy,context:next.context})
  return {record:next}
}
export function mainContext(ctx,mainHome,getRolePrompt){
  const get=()=>mainRecord(mainHome)
  return installContextEngine({ctx,spaceHome:mainHome,primaryDir:'',extraDirs:[],getSpaceRecord:get,getRolePrompt,
    getFeatures:()=>policyOf(get()).features,updateSpaceRecord:patch=>saveMain(mainHome,patch)})
}
const endpoints=new Set(['/instance-policy','/resource-center','/pool-install','/center-sync','/instance-instructions','/instance-migration'])
const ownContext=new Set(['/context/preview','/context/reset','/context/space','/context/session'])
const deny=error=>({ok:false,error})
const needBoot=(a,b)=>['gate','hub','preset','ledger','roles','flows','knowledge','preferences'].some(k=>a.features[k]!==b.features[k]) || a.outbound!==b.outbound
export function instanceRoutes(env,{readJsonBody,sendJson,fromPage}) {
  const {policy,ctx,contextEngine:context,mainHome,mcpClient,hostManager,installAnchor}=env
  const id=policy?.spaceId||'main', main=!policy
  const current=()=>main?mainRecord(mainHome):policy.getSpaceRecord()
  const boot=policyOf(current())
  let registry=env.registry, center, actions, installer, editor
  const getReg=()=>registry??=new WorkspaceRegistry({mainHome})
  const actor={id,human:true,hall:main,delegated:false}
  const initCenter=()=>{
    center??=createResourceCenter({registry:getReg(),mainHome,hostManager,installAnchor})
    return actions??=createCenterActions({...env,registry:getReg(),center})
  }
  const initInstaller=()=>{
    initCenter()
    return installer??=createPoolInstaller({...env,registry:getReg(),mainHome,hostManager,installAnchor,center})
  }
  const getEditor=()=>editor??=createInstanceInstructions({instanceId:id, instanceHome:main?mainHome:policy.spaceHome,
    instanceName:current()?.name,getRecord:current,getInstances:()=>getReg().list({includeArchived:false})})
  function info(){
    const rec=policyOf(current())
    return {ok:true,mode:main?'main':'space',spaceId:id,policy:rec,needsReload:needBoot(boot,rec),
      sessions:(context?.listKnownSessions?.()||[]).slice(-100).map(s=>({id:s,title:s}))}
  }
  async function handle(route,url,body,post){
    if(route==='/instance-policy'){
      if(!post)return info()
      if(!body?.instancePolicy || typeof body.instancePolicy!=='object'||Array.isArray(body.instancePolicy)) return deny('Invalid instance policy')
      const patch=policyPatch(current(),body.instancePolicy)
      if(main)saveMain(mainHome,patch)
      else policy.updateSpaceRecord({...patch,ledger:{...current().ledger,autoInit:false}})
      return info()
    }
    const readOnly=!context?.isContextEnabled?.()||policy?.safeMode
    if(route==='/instance-instructions'){
      if(readOnly)return deny('上下文增强未启用，仅能查看已观测的上下文 / Observed context only')
      if(!post)return url.searchParams.has('id')?getEditor().read(url.searchParams.get('id')):getEditor().list()
      return getEditor().write({id:body.id,baseRevision:body.baseRevision,content:body.content,acknowledgeImpact:body.acknowledgeImpact===true})
    }
    if(ownContext.has(route)){
      if(!context)return deny('Context not available on this host')
      if(route==='/context/preview'&&!post){
        if(!readOnly)await context.sampleActiveSystemPrompt?.()
        return {ok:true,...context.previewContext(url.searchParams.get('sessionId')||'')}
      }
      if(!post||readOnly)return deny('上下文只读 / Context is read only')
      if(route==='/context/space')return {ok:true,saved:context.saveSpaceContext(body)}
      if(route==='/context/session')return {ok:true,saved:context.saveSessionContext(body.sessionId,body)}
      if(route==='/context/reset'&&['space','session'].includes(body.scope))return {ok:true,saved:context.resetOverrides(body.scope,body.sessionId||'')}
      return deny('Invalid context operation')
    }
    if(route==='/instance-migration'){
      if(!main || !post)return deny('Hall settings POST required')
      return createMigration({registry:getReg(),mainHome,installAnchor}).run(body)
    }
    if(route==='/center-sync'){
      if(!post)return deny('POST required')
      const {sourceId,action,names,fields,excludeFields,overwrite,includeData,includeTemplates,includePrompts,includeFavorites,backupId}=body
      const targetIds=main?body.targetIds:[id]
      if(!(main&&action==='rollback'&&targetIds==null)&&(!Array.isArray(targetIds)||!targetIds.length||!targetIds.every(x=>isValidSpaceId(x)&&getReg().get(x))))return deny('Select a valid destination')
      if(sourceId&&isValidSpaceId(sourceId)&&sourceId!==id&&policyOf(getReg().get(sourceId)).inbound==='hidden')return deny('来源已不可用 / Source unavailable')
      return syncResourceConfig({registry:getReg(),mainHome,installAnchor,sourceId,targetIds,action,names,fields,excludeFields,overwrite,includeData,includeTemplates,includePrompts,includeFavorites,backupId})
    }
    if(route==='/pool-install'){
      const inst=initInstaller()
      const callCtx={caller:main?'hall':`space:${id}`}
      if(!post){
        const op=url.searchParams.get('action')||'list'
        if(op==='list')return inst.list()
        if(op==='updates')return await inst.checkUpdates({id:url.searchParams.get('id')||undefined},callCtx)
        if(op==='export_manifest')return inst.exportManifest()
        if(op==='secret_keys')return inst.secretKeys({id:url.searchParams.get('id')||''})
        return deny('Unsupported pool-install GET action')
      }
      const action=String(body?.action||'')
      const readOnlyActions=new Set(['list','search','versions','preview','updates','secret_keys','export_manifest','parse_mcp_snippet'])
      if(!main && !readOnlyActions.has(action)) return deny('公共资源池安装与凭据修改仅限大厅管理页操作 / Pool install mutations require the Hall')
      try {
        switch(action){
          case 'list': return inst.list()
          case 'search': return await inst.search(body,callCtx)
          case 'versions': return await inst.versions(body,callCtx)
          case 'preview': return await inst.preview(body,callCtx)
          case 'install': return await inst.install(body,callCtx)
          case 'update': return await inst.update(body,callCtx)
          case 'import_local': return await inst.importLocal(body,callCtx)
          case 'define_mcp': return await inst.defineMcp(body,callCtx)
          case 'define_prompt': return inst.definePrompt(body)
          case 'set_mcp_secrets': return inst.setMcpSecrets(body,{fromAi:false})
          case 'clear_mcp_secrets': return inst.clearMcpSecrets(body)
          case 'secret_keys': return inst.secretKeys(body)
          case 'oauth_login': return await inst.oauthLogin(body,callCtx)
          case 'oauth_revoke': return inst.oauthRevoke(body)
          case 'updates': return await inst.checkUpdates(body,callCtx)
          case 'rollback': return inst.rollback(body)
          case 'remove': return inst.remove(body)
          case 'export_manifest': return inst.exportManifest()
          case 'parse_mcp_snippet': return {ok:true,entries:inst.parseMcpServersSnippet(body.paste)}
          default: return deny(`Unsupported pool-install action: ${action}`)
        }
      } catch(err){
        return {ok:false,code:err?.code||'POOL_INSTALL_ERROR',error:err instanceof Error?err.message:String(err),...(err?.extra&&typeof err.extra==='object'?err.extra:{})}
      }
    }
    if(route==='/resource-center'){
      const service=initCenter()
      if(!post){
        const data=service.list(actor)
        if(data.ok){
          data.spaces.unshift({id:'main',name:'主界面 / Main'})
          data.connectors=mcpClient?.getConnectors?.()||env.consumer?.getConnectors?.()||[]
          if(main)for(const row of data.rows)if(row.sourceId==='pool'){
            const v=center.internal.versions(row.id)
            if(v.ok){row.versions=v.archived;row.pending=v.pendingUpdate}
          }
        }
        return data
      }
      if(['restoreVersion','deleteVersion','cancelUpdate'].includes(body.action)){
        if(!main||body.confirmed!==true||!body.id?.startsWith('pool:')|| (body.action!=='cancelUpdate'&&!body.archiveId))return deny('Select and confirm a pool release')
        const result=center.apply({action:body.action,id:body.id,archiveId:body.archiveId})
        return {ok:result.ok,code:result.code,error:result.error,deferred:result.deferred,changed:result.changed}
      }
      if(!main&&body.action==='reconnect'&&!env.consumer){
        const row=center.get(body.id,{viewerId:id})
        if(!row||row.kind!=='mcp'||!row.bindings.some(b=>b.spaceId===id&&['shared','scoped'].includes(b.mode))||!mcpClient?.recoverConnector)return deny('No local shared connection')
        return mcpClient.recoverConnector(row.name)
      }
      const result=await service.run(body,actor)
      if(result.ok&&env.consumer)await env.consumer.refresh().catch(()=>{})
      if(result.ok&&!main)try{await mcpClient?.sync?.()}catch{result.needsReload=true}
      return result
    }
  }
  return async function serve(req,res,url,route){
    if(!endpoints.has(route)&&!(main&&ownContext.has(route)))return false
    const post=req.method==='POST'
    if(!post&&req.method!=='GET'){sendJson(res,405,deny('GET/POST only'));return true}
    if(post&&(!fromPage(req)||!req.headers.origin||policy?.safeMode)){sendJson(res,403,deny('Same-origin settings page required'));return true}
    try{
      const result=await handle(route,url,post?await readJsonBody(req):{},post)
      sendJson(res,result?.ok===false?409:200,result)
    }catch(err){sendJson(res,400,{ok:false,code:String(err?.code||'INVALID_REQUEST').slice(0,64),error:'操作未完成，请检查来源、选项与当前状态 / Check source, options and current state'})}
    return true
  }
}
