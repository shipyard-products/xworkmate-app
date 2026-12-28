// Workspace-only online extensions. Never accept an installation path, executable,
// registry response, or a previously serialized plan from the browser or the model.
import fs from 'node:fs'
import path from 'node:path'
import {createHash, randomBytes} from 'node:crypto'
import {resolveSpaceHome} from './paths.js'
import {assertNoResident} from './studio/portable-guard.js'
import {compare,version as semver} from './hall/updates-package.js'

const kinds=['plugin','mcp','local_tool','skill']
const writes=['install','update','enable','disable','rollback','remove']
const bad='在线扩展请求无效 / Invalid online extension request'
const changed='扩展或预览已变化，请刷新后重新确认 / Extension or preview changed. Refresh and confirm again.'
const unsafe='扩展来源或归属异常，保留现有文件 / Unexpected extension source or ownership. Existing files preserved.'
function check(ok,msg=bad){if(!ok)throw Error(msg)}
const metadata=(x,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(x,k)&&x[k]!==undefined).map(k=>[k,x[k]]))
const safeFields=['kind','name','source','version','description','path','ref','integrity','dependencies','fileCount','bin','bins','transport','warnings','needsReload','args','engines','repository']
const visible=plan=>structuredClone(metadata(plan,safeFields))
const revision=r=>createHash('sha256').update(JSON.stringify(r)).digest('hex')
const owner=ctx=>{
  const sid=ctx?.agent?.session?.id||ctx?.agent?.session?.header?.id||ctx?.sessionId
  return sid?'session:'+sid:ctx?.agent||'page'
}
const github=kind=>kind==='local_tool'||kind==='skill'
const isRemote=p=>p.kind==='mcp'&&p.transport==='streamable-http'
const npmName=/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const registryURL=/^https:\/\/(?:registry\.npmjs\.org|registry\.npmmirror\.com|(?:www\.)?npmjs\.com\/package)\//i
function parsePackage(input,requested){
  let source=input.replace(registryURL,'').replace(/%2f/i,'/').replace(/\/$/,'')
  if(registryURL.test(input))source=source.replace(/\/v\/(\d+\.\d+\.\d+[\w.+-]*)$/,'@$1')
  // A registry tarball link is a locator only. Resolve the immutable metadata
  // afresh from the registry, not from an arbitrary user-supplied download URL.
  const tgz=source.match(/^(.+)\/-\/([^/]+)\.tgz$/)
  if(tgz){const stem=tgz[1].split('/').at(-1)+'-';check(tgz[2].startsWith(stem));source=tgz[1]+'@'+tgz[2].slice(stem.length)}
  const at=source.lastIndexOf('@')
  if(at>0){const v=source.slice(at+1);check(!requested||requested===v||requested==='latest');requested=v;source=source.slice(0,at)}
  check(npmName.test(source)&&source.length<=214&&(!requested||requested==='latest'||semver(requested)), '请输入 npm 包名及可选的准确版本 / Enter an npm package and an optional exact version')
  return {source,version:requested||'latest'}
}
// A GitHub repository is a locator, not permission to run git, postinstall,
// or an arbitrary build. Cross-check the package's own npm repository field.
const repoURL=/^https:\/\/github\.com\//i
async function packageSource(input,requested,deps,signal){
  if(!repoURL.test(input))return parsePackage(input,requested)
  const match=/^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?(?:\/releases\/tag\/(v?\d+\.\d+\.\d+[a-z0-9.+-]*))?\/?$/i.exec(input)
  check(match,'请提供公开仓库首页或版本标签 / Use a public repository or release tag URL')
  const [,repository,tag]=match
  const {sha}=await deps.getJson(`https://api.github.com/repos/${repository}/commits/${tag||'HEAD'}`,{signal})
  check(/^[a-f0-9]{40}$/.test(sha),unsafe)
  const manifest=await deps.getJson(`https://raw.githubusercontent.com/${repository}/${sha}/package.json`,{signal,maxBytes:1024*1024})
  check(typeof manifest.name==='string'&&npmName.test(manifest.name),'仓库根目录缺少 npm 包名 / No npm package name at the repository root')
  const target=tag?.replace(/^v/,'')
  check(!target||(!requested||requested===target)&&manifest.version===target,changed)
  return {...parsePackage(manifest.name,target||requested),repository}
}
function mcpName(value,fallback){
  const name=value||fallback.toLowerCase().replace(/[^a-z0-9-]+/g,'-').slice(0,32)
  check(/^[A-Za-z0-9_-]{1,32}$/.test(name)&&!name.includes('__')&&!name.endsWith('_')&&!Object.hasOwn(Object.prototype,name)&&name!=='prototype','请指定有效的 MCP 名称 / Choose a valid MCP name')
  return name
}
function argumentsFor(input){
  const args=input||[]
  check(Array.isArray(args)&&args.length<=64&&args.every(s=>typeof s==='string'&&s.length<=1024&&!/[\p{Cc}\p{Cf}\u2028\u2029]|\$\{|(?:token|secret|password|authorization|api[-_]?key|cookie|credential|bearer\s|basic\s)|:\/\/[^/]*@/iu.test(s)),
    '启动参数必须是无凭据的字符串数组 / Use a credential-free string array for arguments')
  return [...args]
}
function remotePlan(a){
  let u;try{u=new URL(a.source)}catch{check(false)}
  check(/^https:\/\//i.test(a.source)&&u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&!a.source.includes('?')&&!a.source.includes('#')&&!a.args?.length&&!a.bin,
    '请填写不含凭据或查询参数的 HTTPS 端点 / Use an HTTPS endpoint without credentials or query parameters')
  return {kind:'mcp',source:u.href,name:mcpName(a.name,u.hostname),version:'remote',transport:'streamable-http',description:u.hostname,needsReload:true}
}
function request(input){
  check(input&&typeof input==='object'&&!Array.isArray(input)&&kinds.includes(input.kind)&&[...writes,'receipt','list','search','versions','updates','preview'].includes(input.action))
  check(input.scope===undefined||input.scope==='space')
  const a=metadata(input,['kind','action','source','query','version','path','bin','name','token','expected','update','args','page','lang'])
  for(const [key,v] of Object.entries(a)){
    if(key==='args')a.args=argumentsFor(v)
    else if(key==='page')check(Number.isSafeInteger(v)&&v>0&&v<10001)
    else if(key==='update')check(typeof v==='boolean')
    else check(typeof v==='string'&&v.length<=1024&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v))
  }
  return a
}
function snapshotFile(dir){return path.join(dir,'github.json')}
function readBundle(dir){
  const file=snapshotFile(dir),s=fs.lstatSync(file)
  check(s.isFile()&&s.nlink===1&&s.size<=48*1024*1024&&!path.relative(file,fs.realpathSync.native(file)),unsafe)
  const data=JSON.parse(fs.readFileSync(file,'utf8'))
  if(Object.hasOwn(data,'code'))return {code:data.code}
  return {content:data.content,resources:Object.fromEntries(Object.entries(data.resources).map(([key,value])=>[key,Buffer.from(value,'base64')]))}
}

// Only the store selects the version directory. The active copy uses existing
// host registration paths; cached snapshots are never scanned as active skills.
export function onlineHooks(env,deps,guard){
  function writable(ctx){
    guard(true)
    if(ctx?.recovering)return
    ctx?.signal?.throwIfAborted?.()
    if(ctx?.agent&&ctx.onlineCaller){
      const sid=ctx.agent.session?.id||ctx.agent.session?.header?.id||ctx.sessionId
      check(sid&&owner(ctx)===ctx.onlineCaller&&!env.getRoles?.()?.getRolePolicy(sid),'会话或角色已变化，请重新确认 / Session or role changed. Confirm again.')
    }
  }
  async function stage(plan,dir,ctx){
    writable(ctx)
    if(github(plan.kind)){
      const data=await deps.downloadGithub(plan,{signal:ctx?.signal})
      guard(true);ctx?.signal?.throwIfAborted?.()
      const cache=plan.kind==='local_tool'?{code:data.code}:{content:data.content,resources:Object.fromEntries(Object.entries(data.resources||{}).map(([key,b])=>[key,Buffer.from(b).toString('base64')]))}
      check(!path.relative(dir,fs.realpathSync.native(dir)),unsafe)
      fs.writeFileSync(snapshotFile(dir),JSON.stringify(cache),{flag:'wx',mode:0o600})
    }else if(!isRemote(plan)){
      const {packageDir}=await deps.stageNpm(plan,dir,{signal:ctx?.signal})
      if(plan.kind==='plugin')await deps.validateOnlinePlugin(env,{...plan,dir,packageDir})
    }
    writable(ctx)
  }
  async function reconcile(action,plan,dir,ctx){
    const {kind,name}=plan,listing=action==='list'
    if(listing)guard(false);else writable(ctx)
    if(kind==='plugin'){
      const packageDir=path.join(dir,'node_modules',name)
      if(action==='install')await deps.inspectNpm(plan,dir)
      const fn=listing?deps.pluginStatus:action==='install'?deps.activatePlugin:deps.deactivatePlugin
      return fn(env,{...plan,dir,packageDir,recovering:!!ctx?.recovering},ctx)
    }
    if(kind==='local_tool')await env.ready
    const fn=kind==='skill'?deps.privateSkill:kind==='mcp'?deps.privateMcp:deps.privateTool
    let asset
    if(github(kind))asset=readBundle(dir)
    else if(isRemote(plan))asset={serverConfig:{url:plan.source}}
    else {
      const {node,binPaths}=await deps.inspectNpm(plan,dir)
      check(Object.hasOwn(binPaths,plan.bin)&&path.isAbsolute(node)&&path.isAbsolute(binPaths[plan.bin]),unsafe)
      asset={serverConfig:{command:node,args:[binPaths[plan.bin],...argumentsFor(plan.args)]}}
    }
    const items=(await fn(env,{kind,action:'list'},ctx)).items
    const existing=items.find(item=>item.name===name)
    const matches=existing && (kind==='skill'?deps.matchesGithubSkill(env,name,asset):kind==='local_tool'?deps.matchesOnlineTool(env,name,asset.code):deps.matchesOnlineMcp(env,name,asset.serverConfig))
    if(listing)return !matches?'error':existing.state
    if(ctx?.recovering && ((action==='install'&&matches)||(action==='remove'&&!existing)))return
    if(action==='remove')check(matches&&existing.removable,unsafe)
    else check(!existing,'已有同名本地扩展 / A local extension already uses this name')
    writable(ctx)
    await fn(env,{kind,name,action,...(action==='install'?asset:{})},ctx)
  }
  return {stage,activate:(...a)=>reconcile('install',...a),deactivate:(...a)=>reconcile('remove',...a),status:(...a)=>reconcile('list',...a)}
}

async function modules(){
  const all=await Promise.all([import('./online-net.js'),import('./online-git.js'),import('./online-npm.js'),import('./online-store.js'),import('./private-skill.js'),import('./private-tool.js'),import('./private-mcp.js')])
  const plugin=method=>async (...args)=>(await import('./online-plugin.js'))[method](...args)
  return Object.assign({validateOnlinePlugin:plugin('validateOnlinePlugin'),activatePlugin:plugin('activatePlugin'),deactivatePlugin:plugin('deactivatePlugin'),pluginStatus:plugin('pluginStatus')},...all)
}
export function createOnlineAssets(env,load=modules){
  const {policy}=env, previews=new Map(),stop=new AbortController()
  let init,store,reading=0
  const guard=write=>{
    const {spaceId,spaceHome,mainHome}=policy,rec=policy.getSpaceRecord()
    check(!stop.signal.aborted&&spaceId&&rec?.id===spaceId&&!rec.archived&&mainHome&&spaceHome&&
      !path.relative(resolveSpaceHome(mainHome,spaceId),spaceHome)&&!path.relative(spaceHome,fs.realpathSync.native(spaceHome)), '当前空间不可用 / Workspace unavailable')
    if(write){check(!policy.safeMode&&!env.config?.safeMode,'安全模式仅可查看 / Safe mode is read only');assertNoResident(mainHome,spaceId)}
  }
  const ready=()=>init??=load().then(deps=>{guard(false);store=deps.createOnlineStore(env,onlineHooks(env,deps,guard));return deps}).catch(e=>{init=null;throw e})
  env.onlineNames=async kind=>{
    if(!fs.lstatSync(path.join(policy.spaceHome,'online-assets'),{throwIfNoEntry:false}))return []
    await ready();return store.names(kind)
  }
  const expired=()=>{for(const [k,v] of previews)if(v.until<=Date.now())previews.delete(k)}
  async function planFor(a,deps,ctx,prior){
    const {kind}=a,signal=ctx.signal
    if(prior){
      check(!isRemote(prior)&&(!a.source||a.source===prior.source)&&(!a.path||a.path===prior.path)&&(!a.bin||a.bin===prior.bin)&&(!a.args||JSON.stringify(a.args)===JSON.stringify(prior.args||[])),changed)
      a={...a,source:prior.source,path:prior.path,bin:prior.bin,args:prior.args,version:a.version||(github(kind)?prior.ref:'latest')}
    }
    check(a.source?.trim())
    if(github(kind)){
      const info=await deps.previewGithub(a,{signal})
      check(info?.name&&info.source&&/^[0-9a-f]{40}$/i.test(info.version),unsafe)
      check(!prior||prior.name===info.name&&prior.source===info.source&&prior.path===info.path,changed)
      return {...info,kind,needsReload:false}
    }
    if(kind==='mcp'&&/^https:\/\//i.test(a.source)&&!registryURL.test(a.source)&&!repoURL.test(a.source))return remotePlan(a)
    const spec=await packageSource(a.source,a.version,deps,signal)
    check(kind!=='plugin'||(spec.source!=='dsh-isolated-workspaces'&&!spec.source.startsWith('@deepseek-ai/')),'核心插件由主界面管理 / Core packages are managed by the main app')
    const info=await deps.npmInfo(spec.source,spec.version,{signal})
    check(info.source===spec.source&&semver(info.version)&&info.integrity&&info.tarball,unsafe)
    const repo=prior?.repository||spec.repository
    if(repo)check(repo.toLowerCase()===info.repository?.toLowerCase(),'npm 未声明同一 GitHub 仓库，请核实发行来源 / npm repository does not match. Verify the release source.')
    const plan={...metadata(info,['source','version','description','integrity','dependencies','bins','engines','registry','tarball']),kind,needsReload:true,warnings:[]}
    if(repo)plan.repository=repo
    if(kind==='plugin'){
      check(info.dsh?.bundle?.patch,'该包未声明 DSH 组合包 / Not a DSH bundle')
      plan.name=info.source
    }else{
      check(info.bins?.length,'此 npm 包没有可启动入口 / No executable declared by this npm package')
      plan.name=mcpName(a.name,info.source.split('/').at(-1));plan.transport='stdio'
      plan.args=argumentsFor(a.args)
      if(a.bin)check(info.bins.includes(a.bin),'启动入口不匹配 / Invalid executable selection')
      plan.bin=a.bin||(info.bins.length===1?info.bins[0]:null)
    }
    if(prior&&compare(plan.version,prior.version)<0)plan.warnings.push('所选版本低于已安装版本 / Selected version is older than the installed version')
    return plan
  }
  async function perform(a,ctx,deps){
    const {kind,action,name,token}=a
    const opts={signal:ctx.signal}
    if(action==='list')return {items:await store.list(kind,ctx)}
    if(action==='search')return github(kind)?deps.searchGithub(a,opts):deps.searchMarket(a,opts)
    if(action==='versions'){
      check(!github(kind)&&a.source)
      return {versions:await deps.npmVersions((await packageSource(a.source,undefined,deps,ctx.signal)).source,opts)}
    }
    if(action==='updates'){
      const keys=store.names(kind).filter(n=>!name||name===n),items=[]
      for(const key of keys){
        ctx.signal.throwIfAborted();const p=store.get(kind,key)?.plan
        if(!p)continue
        const row={name:key,version:p.version}
        try{
          if(!isRemote(p)){
            const next=await planFor({kind,name:key},deps,ctx,p)
            row.latest=next.version;row.updateAvailable=github(kind)?next.version!==p.version:compare(next.version,p.version)>0
          }else row.updateAvailable=false
        }catch{row.error='查询失败 / Lookup failed'}
        items.push(row)
      }
      return {items}
    }
    expired()
    if(action==='preview'){
      const old=a.update&&name?store.get(kind,name):null
      if(a.update)check(old,changed)
      const plan=JSON.parse(JSON.stringify(await planFor(a,deps,ctx,old?.plan)))
      const preview=visible(plan)
      if(plan.registry&&!github(kind)&&!isRemote(plan)){
        try{preview.latest=(await deps.npmInfo(plan.source,'latest',opts)).version}catch{ /* The selected release was verified separately. */ }
      }
      if(!a.update)check(!store.names(kind).some(n=>n.toLowerCase()===plan.name.toLowerCase()),'已在本空间安装，请使用更新 / Already installed. Use Update instead.')
      if(a.update)check(old.plan.version!==plan.version,'所选版本已经安装 / Selected version is already installed')
      if(plan.transport==='stdio'&&!plan.bin)return {preview,token:null}
      guard(false);ctx.signal.throwIfAborted()
      while(previews.size>=48)previews.delete(previews.keys().next().value)
      const ticket=randomBytes(24).toString('hex')
      previews.set(ticket,{owner:owner(ctx),plan,old,until:Date.now()+10*60*1000})
      return {preview,token:ticket,update:!!old}
    }
    if(action==='install'||action==='update'||(action==='receipt'&&token)){
      const rec=previews.get(token)
      check(rec&&rec.owner===owner(ctx)&&rec.plan.kind===kind&&(!name||name===rec.plan.name),changed)
      const {plan,old}=rec
      if(action==='receipt')return {preview:visible(plan),update:!!old}
      check((action==='update')===!!old,changed)
      previews.delete(token)
      if(old)check(revision(old)===revision(store.get(kind,plan.name)),changed)
      return store.change({kind,action,name:plan.name,plan,expectedPlan:old?.plan||null,...(old&&{expected:revision(old)})},ctx)
    }
    check(name)
    const current=store.get(kind,name);check(current,changed)
    const expected=revision(current)
    if(action==='receipt')return {preview:visible(current.plan),expected,previous:current.previous}
    if(a.expected!==undefined)check(a.expected===expected,changed)
    return store.change({kind,name,action,expectedPlan:current.plan,expected},ctx)
  }
  async function dispatch(input,callCtx={}){
    const a=request(input),write=writes.includes(a.action)
    guard(write)
    check(!write||!env.assetWriting,'另一项扩展正在保存 / Another extension is being saved')
    check(write||reading<12,'查询过多，请稍后重试 / Too many requests. Try later.')
    if(write)env.assetWriting=true;else reading++
    try{
      const ctx={...callCtx,agent:callCtx?.agent,onlineCaller:owner(callCtx||{}),signal:callCtx?.signal?AbortSignal.any([callCtx.signal,stop.signal]):stop.signal}
      const deps=await ready();guard(write);ctx.signal.throwIfAborted()
      const result=await perform(a,ctx,deps)
      if((write||a.action==='list')&&Array.isArray(result.items)){
        // Bind each button to the exact version and enablement the user saw.
        // Keep the executable arguments out of the human and agent inventories.
        for(const item of result.items){
          const current=store.get(a.kind,item.name)
          if(current&&current.plan.version===item.version&&current.enabled===item.enabled){
            item.expected=revision(current)
            if(current.plan.transport)item.transport=current.plan.transport
          }
        }
      }
      if(write&&result.needsReload)policy.markPluginSettingsChanged?.()
      return {...result,kind:a.kind,action:a.action,ok:true,scope:'space',readOnly:!!policy.safeMode}
    }catch(e){
      if(e?.name==='AbortError')throw Error('操作已取消，请刷新清单 / Cancelled. Refresh the list.')
      if(!e?.code&&typeof e?.message==='string'&&e.message.includes(' / ')&&!/[\r\n]|(?:https?|file):\/\/|[a-z]:[\\/]/i.test(e.message))throw Error(e.message.slice(0,420))
      throw Error('在线操作未完成，请检查来源、依赖和本地状态 / Could not complete action. Check the source, dependencies and local state.')
    }finally{if(write)env.assetWriting=false;else reading--}
  }
  dispatch.dispose=()=>{stop.abort();previews.clear();store?.dispose()}
  return dispatch
}
