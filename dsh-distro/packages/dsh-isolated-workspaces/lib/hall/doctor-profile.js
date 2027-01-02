import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { getYamlModule, resolveMainProfileDir, resolveMainProfileName } from '../paths.js'
import { KNOWN_PORT_PLUGINS, readMainProfileManifest, readSpaceDirectMcpServers, readSpaceExclusivePlugins } from '../generator.js'
import { normalizeIsolationOptions, normalizeIsolatedPorts, allowsMainCredentialFallback } from '../registry.js'
import { readSpaceScheduledTasks } from '../host-manager.js'
import { resolveSpaceLedgerRoot } from '../ledger-bridge.js'
import { arr, dataRoot, digest, ident, json, readFile } from './doctor-records.js'

export const packageId = id => typeof id==='string' && /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(id)
const hasDir = dir => { try { return fs.statSync(dir).isDirectory() } catch {return false} }
const isFile = file => { try { return fs.statSync(file).isFile() } catch {return false} }
function patchCheck(file,yaml) {
  const raw=readFile(file)
  if(!raw || !yaml) return false
  try { const doc=yaml.parseDocument(raw); return !doc.errors.length && yaml.isSeq(doc.contents) } catch {return false}
}
function snapshotOK(dir, yaml) {
  const names=['package.json','manifest.json','cordis.patch.yml']
  const indexed=dir.endsWith('-p1'), idx=json(path.join(dir,'preset-changes.json'))
  if(indexed && (!idx || idx.version!==1 || !Array.isArray(idx.items) || !idx.profile)) return false
  let seen=false
  function match(file,expected) {
    const st=fs.lstatSync(file,{throwIfNoEntry:false})
    if(!st) return expected===null
    return st.isFile() && st.size<=4*1024*1024 && digest(fs.readFileSync(file))===expected
  }
  for(const name of names) {
    const file=path.join(dir,name)
    if(indexed && !match(file,idx.profile[name])) return false
    if(!fs.existsSync(file)) continue
    if(!(name.endsWith('.json') ? json(file) : patchCheck(file,yaml))) return false
    seen=true
  }
  return indexed ? idx.items.every((item,i)=>item && match(path.join(dir,`preset-${i}`),item.before)) : seen
}
function inspectDocuments({sp,home,mainHome,add}) {
  const root=dataRoot(mainHome), ledger=resolveSpaceLedgerRoot(sp)
  const ledgerName=['.ledger-memory.json','.dsh-ledger.json'].find(name=>isFile(path.join(ledger,name)))
  const docs=[
    ['roles','个人角色库',path.join(root,'personal-roles.json'),'roles'],
    ['delegate','团队委托',path.join(root,'team-board.json'),'tasks'],
    ['presets','预设',path.join(home,'studio','presets','library.json'),'entries'],
    ['flows','流程',path.join(home,'studio','flows','library.json'),'items'],
    ['knowledge','知识审核',path.join(home,'studio','knowledge','state.json'),'pending'],
    ['ledger','项目台账',path.join(ledger,ledgerName || '.dsh-ledger.json'),''],
  ]
  for(const [code,title,file,key] of docs) {
    if(!isFile(file)) { add({severity:'unknown',code,title,detail:'未找到记录',file}); continue }
    const doc=json(file)
    if (!doc || typeof doc!=='object' || Array.isArray(doc) || (key && !Array.isArray(doc[key])) || (doc.spaceId && doc.spaceId!==sp.id)) {
      add({severity:'warning',code,title:`${title}记录不符合当前结构或不可读`,file,key,impact:title}); continue
    }
    const items=arr(doc[key]).filter(x=>x && (code==='roles'?arr(x.spaceIds).includes(sp.id):code==='delegate'?x.ownerSpaceId===sp.id:true))
    add({code,title:`${title} · ${key?items.length+' 项':'清单已解析'}`,detail:`revision = ${Number(doc.revision)||0}`,file,key})
    if(code==='roles') {
      const defaultId=doc.rosters?.[sp.id]?.defaultRoleId
      if(defaultId && !items.some(r=>r.id===defaultId)) add({severity:'warning',code:'default_role_missing',title:'默认角色不在本空间可见列表',file,key:'rosters.defaultRoleId',impact:'新对话'})
      for(const role of items) {
        const allowed=arr(sp.models?.allowed), resolve=r=>typeof r==='string' && r.includes('/') && (!allowed.length||allowed.includes('*')||allowed.includes(r))
        const invalid=arr(role.routes).filter(r=>!resolve(r?.to))
        if (invalid.length) add({severity:'warning',code:'role_routes',title:`${invalid.length} 条备用路由的目标格式不完整或不在白名单`,file,key:`${ident(role.id)}.routes`,impact:'角色模型'})
      }
    }
    if(code==='delegate') {
      const tasks=new Set(doc.tasks.map(t=>t?.id)), missing=items.filter(t=>arr(t.blockedBy).some(id=>!tasks.has(id)))
      if (missing.length) add({severity:'warning',code:'orphan_task',title:`${missing.length} 项委托引用了未列出的前置任务`,file,key:'blockedBy',impact:title})
      add({code:'delegate_status',title:`进行中 ${items.filter(t=>t.status==='in_progress').length} · 阻塞 ${items.filter(t=>t.status==='blocked').length}`})
    }
    if(code==='knowledge') {
      const missing=arr(doc.config?.references).filter(ref=>{
        const abs=path.resolve(sp.primaryDir,String(ref?.path||'')), rel=path.relative(sp.primaryDir,abs)
        return !rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(abs)
      })
      if(missing.length) add({severity:'warning',code:'knowledge_ref',title:`${missing.length} 个资料引用不在主目录内或路径不存在`,file,key:'config.references',impact:'知识检索'})
    }
  }
}
export function inspectProfile({mainHome,home,sp,registry,installAnchor,mcpCatalog,rep,add}) {
  const dir=path.join(home,'profiles','web'), pkgFile=path.join(dir,'package.json'), pkg=json(pkgFile), patch=path.join(dir,'cordis.patch.yml')
  const manifestFile=path.join(dir,'manifest.json'), manifest=json(manifestFile), recFile=path.join(home,'workspace.json'), rec=json(recFile)
  const yaml=getYamlModule(installAnchor), bundles=arr(pkg?.dsh?.profile?.bundles), plugins=arr(sp.plugins).filter(packageId)
  const mainProfileName = resolveMainProfileName(mainHome)
  let main={pkgPath:path.join(resolveMainProfileDir(mainHome),'package.json'),exists:false,corrupt:false,dependencies:{},bundles:[],fingerprint:'missing'}
  try { main=readMainProfileManifest(mainHome) } catch (err) {
    main={...main,exists:true,corrupt:true,error:String(err?.message||err),fingerprint:'corrupt'}
    add({severity:'error',code:'main_profile_corrupt',title:`主界面 profiles/${mainProfileName}/package.json 损坏（空间已降级隔离运行）`,detail:main.error.slice(0,240),file:main.pkgPath,impact:'主界面启动'})
  }
  const isIso=rep.isolationMode==='isolated', isoOpts=normalizeIsolationOptions(sp.isolationOptions)
  const paths=[sp.primaryDir,...arr(sp.extraDirs)]
  for (const file of paths) {
    const found=hasDir(file)
    add({severity:found?'info':'error',code:found?'directory':'dir_missing',title:found?'绑定目录存在':'绑定目录不存在或不可访问',file,key:file===sp.primaryDir?'primaryDir':'extraDirs',impact:'工作目录'})
  }
  const pkgOK=Array.isArray(pkg?.dsh?.profile?.bundles), patchOK=patchCheck(patch,yaml)
  for(const [ok,file,label] of [[pkgOK,pkgFile,'包清单'],[patchOK,patch,'YAML 配置']]) add({severity:ok?'info':(!yaml&&file===patch?'unknown':'error'),code:ok?'profile':'profile_corrupt',title:label+(ok?'结构已核验':'结构未通过或无法读取'),file,impact:'空间启动'})
  if(!rec) add({severity:'warning',code:'record_missing',title:'注册表的空间副本不可读',file:recFile,impact:'配置读取'})
  else {
    const changed=['id','primaryDir','extraDirs','allowedGroups','plugins','models','allowedSkills','experienceMode','isolationMode','defaultRoleId','studioDisabled'].filter(k=>!isDeepStrictEqual(sp[k],rec[k]))
    add({severity:changed.length?'warning':'info',code:'registry_copy',title:`配置副本与注册表有 ${changed.length} 个检查键不同`,key:changed.join('、'),file:recFile,impact:'配置生效'})
  }
  if(!manifest) add({severity:'unknown',code:'manifest',title:'未读取到生成器清单',file:manifestFile})
  else {
    const mismatch=['spaceId','isolationMode','bundles'].filter(k=>!isDeepStrictEqual(manifest[k],({spaceId:sp.id,isolationMode:rep.isolationMode,bundles})[k]))
    add({severity:mismatch.length?'warning':'info',code:'manifest',title:`生成清单 v${Number(manifest.version)||0} · ${mismatch.length} 项不同`,detail:`${ident(manifest.generatedAt)} · safeMode=${!!manifest.safeMode}`,file:manifestFile,key:mismatch.join('、'),impact:'配置生效'})
    if(manifest.mainProfileFingerprint && main.exists && manifest.mainProfileFingerprint!==main.fingerprint) add({code:'main_changed',title:'主 profile 指纹与上次生成时不同',file:manifestFile,key:'mainProfileFingerprint'})
  }
  const versions=[], missing=[], copies=[]
  for(const pkgName of plugins) {
    const file=path.join(dir,'node_modules',pkgName,'package.json'), dep=json(file), official=installAnchor && isFile(path.join(path.dirname(installAnchor),'node_modules',pkgName,'package.json'))
    if(!dep && !official && !main.bundles.includes(pkgName) && !Object.hasOwn(main.dependencies,pkgName)) missing.push(pkgName)
    else if(!dep && !official) add({severity:'warning',code:'dependency_missing',title:`空间模块目录未找到 ${pkgName}`,file,key:'plugins',impact:'插件装载'})
    if(dep) versions.push(pkgName+'@'+ident(dep.version))
    if(isIso && isoOpts.physicalCopyAssets && !pkgName.startsWith('@deepseek-ai/') && !['dsh-isolated-workspaces','dsh-workspaces'].includes(pkgName) && !isFile(path.join(dir,'isolated-plugins',pkgName,'package.json'))) copies.push(pkgName)
  }
  add({code:'plugin_versions',title:`本地插件清单 ${versions.length} 项`,detail:versions.join('、'),file:pkgFile,key:'dependencies'})
  if(missing.length) add({severity:'warning',code:'missing_plugins',title:`${missing.length} 项白名单插件不在主清单和空间模块目录`,detail:missing.join('、'),file:pkgFile,key:'plugins',impact:'插件装载'})
  if(copies.length) add({severity:'warning',code:'isolated_plugin_copy_missing',title:`${copies.length} 项未找到隔离副本清单`,detail:copies.join('、'),file:dir,key:'isolated-plugins',impact:'隔离插件'})
  if(new Set(bundles).size!==bundles.length) add({severity:'warning',code:'duplicate_bundle',title:'包清单包含重复插件',file:pkgFile,key:'dsh.profile.bundles',impact:'插件声明'})
  const allowed=arr(sp.models?.allowed), chosen=sp.models?.defaultModel
  const invalid=chosen && allowed.length && !allowed.includes('*') && !allowed.includes(chosen)
  add({severity:invalid?'warning':'info',code:'model_policy',title:invalid?'默认模型不在明确白名单':`模型白名单 ${allowed.length} 项`,file:recFile,key:'models.defaultModel',impact:'模型选择'})
  const missingSkills=arr(sp.allowedSkills).filter(s=>!['*','computer-use','deny:computer-use','dsh-workspace-guide'].includes(s) && (!packageId(s) || !isFile(path.join(home,'skills',s,'SKILL.md'))))
  add({severity:missingSkills.length?'warning':'info',code:'skills',title:`技能目录未找到 ${missingSkills.length} 项`,detail:missingSkills.map(ident).join('、'),file:path.join(home,'skills'),key:'allowedSkills',impact:'技能加载'})
  rep.summary.exclusivePlugins=readSpaceExclusivePlugins({mainHome,spaceId:sp.id}).length
  const direct=readSpaceDirectMcpServers({mainHome,spaceId:sp.id,installAnchor})
  rep.summary.directMcpServers=Object.keys(direct).length
  const groups=arr(sp.allowedGroups).filter(g=>g.startsWith('mcp:')).map(g=>g.slice(4))
  if(!isIso) {
    const offline=groups.filter(name=>!direct[name] && arr(mcpCatalog?.servers).some(m=>m.server===name && m.connected===false))
    if(offline.length) add({severity:'warning',code:'offline_shared_mcp',title:'主目录中以下共享 MCP 未连接',detail:offline.map(ident).join('、'),file:'mcp-catalog',key:'connected',impact:'共享工具'})
    const unknown=groups.filter(name=>!direct[name] && !arr(mcpCatalog?.servers).some(m=>m.server===name))
    if(unknown.length) add({severity:'unknown',code:'mcp_missing',title:'主目录未列出以下 MCP',detail:unknown.map(ident).join('、')})
  }
  const ports=normalizeIsolatedPorts(sp.isolatedPorts); rep.isolatedPorts=ports
  if(isIso) {
    const cred=path.join(home,'.credentials.local.yaml')
    if(!allowsMainCredentialFallback(sp) && !sp.creationMode && !(fs.lstatSync(cred,{throwIfNoEntry:false})?.size>0)) add({severity:'warning',code:'isolated_credentials_empty',title:'本地凭据文件为空或不存在',file:cred,impact:'隔离凭据'})
    for(const [name,spec] of Object.entries(KNOWN_PORT_PLUGINS)) if(plugins.includes(name)) {
      const assigned=ports[name], duplicate=assigned && registry.list({includeArchived:false}).some(s=>s.id!==sp.id && Object.values(normalizeIsolatedPorts(s.isolatedPorts)).includes(assigned))
      const code=!isoOpts.smartConflictAvoidance?'isolated_port_conflict_risk':(!assigned || assigned===spec.defaultPort)?'isolated_port_unassigned':duplicate?'isolated_port_collision':'isolated_port'
      const title=!isoOpts.smartConflictAvoidance?'端口避让已关闭':code==='isolated_port_unassigned'?'未分配区别于默认值的端口':duplicate?'与其他空间配置端口相同':'已分配端口'
      add({severity:code==='isolated_port'?'info':'warning',code,title,detail:`${name} · ${assigned||spec.defaultPort}（配置值）`,file:recFile,key:'isolatedPorts',impact:'插件端口'})
      add({severity:'unknown',code:'plugin_listener',title:`${name} 实际监听归属未核验`})
    }
    for(const [name,config] of Object.entries(direct)) {
      const args=arr(config?.args).join(' ')
      if(/--(?:port|user-data-dir)(?:=|\s)/i.test(args)||Object.keys(config?.env||{}).some(k=>/PORT$/i.test(k))) add({severity:'warning',code:'isolated_mcp_conflict_risk',title:`${ident(name)} 配置含端口或浏览器目录参数`,file:patch,key:'args/env',impact:'隔离 MCP'})
    }
  }
  for(const file of [path.join(home,'.credentials.local.yaml.lock'),...(allowsMainCredentialFallback(sp)?[path.join(mainHome,'.credentials.yaml.lock')]:[])]) {
    const st=fs.lstatSync(file,{throwIfNoEntry:false}), age=st?Math.floor((Date.now()-st.mtimeMs)/1000):0
    if(st?.isFile() && age>=300) add({severity:'warning',code:'stale_credential_lock',title:`锁 ${age} 秒未更新 · ${st.size} B`,file,impact:'凭据文件锁',at:st.mtime.toISOString()})
  }
  const snaps=path.join(home,'.snapshots')
  const names=hasDir(snaps)?fs.readdirSync(snaps,{withFileTypes:true}).filter(d=>d.isDirectory() && d.name.startsWith('snap-')).map(d=>d.name):[]
  const bad=names.filter(n=>{try{return !snapshotOK(path.join(snaps,n),yaml)}catch{return true}})
  rep.summary.snapshotsAvailable=names.length-bad.length
  add({severity:bad.length?'warning':'info',code:'snapshot',title:`快照文件核验 ${names.length-bad.length}/${names.length} · 未执行恢复`,detail:bad.join('、'),file:snaps,impact:'快照完整性'})
  const tasks=readSpaceScheduledTasks(mainHome,sp.id); rep.summary.scheduledTasks=tasks.length
  const schedule=path.join(home,'storages','schedule.json'), corrupt=fs.existsSync(schedule)&&!json(schedule)?.tables
  add({severity:corrupt?'warning':tasks.length&&!sp.keepAlive?'warning':'info',code:tasks.length&&!sp.keepAlive?'schedule_without_keepalive':'schedule',title:corrupt?'定时任务表不可读':`${tasks.length} 个启用任务 · 常驻${sp.keepAlive?'开启':'关闭'}`,file:schedule,key:'tables',impact:'定时任务'})
  inspectDocuments({sp,home,mainHome,add})
}
