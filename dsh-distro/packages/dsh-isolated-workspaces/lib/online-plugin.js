// Only the web profile and its junctions are owned here. The version store
// owns all package bytes, including the private npm dependency tree.
import fs from 'node:fs'
import path from 'node:path'
import { isBuiltin } from 'node:module'
import { parseDocument } from 'yaml'
import { resolveDshInstall, resolveSpaceHome, importCorePackage } from './paths.js'
import { digestVersion } from './online-store.js'

const object = x => !!x && typeof x === 'object' && !Array.isArray(x)
const stat = f => fs.lstatSync(f,{throwIfNoEntry:false})
const same = (a,b) => !path.relative(a,b)
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const version = v => typeof v === 'string' && v.length <= 256 && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(v)
const reserved = /^(?:constructor|prototype|node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/
const core = /^(?:@deepseek-ai\/|workspaces-|mcp-server-|(?:dsh-workspaces|dsh-isolated-workspaces|dsh-session-hub|dsh-opencode-pool|mcp-manager|credentials|sandbox|sandbox-policy|approval|skill-filesystem|llm-pi-ai|dsh-base|dsh-web-app)$)/
const conflict = '插件名称或目录已被占用 / Plugin name or directory already in use'
const damaged = '在线插件、联接或登记已变更 / Online plugin, link or registration changed'
const invalid = '插件清单、入口或组合包补丁无效 / Invalid plugin manifest, entry or bundle patch'
const compatibility = '插件与当前 DSH 版本不兼容，请选择其他版本 / Incompatible DSH version; choose another plugin version'
class PluginError extends Error {}
function check(ok, message=damaged) { if (!ok) throw new PluginError(message) }
function validName(name) {
  return typeof name === 'string' && name.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) &&
    !isBuiltin(name) && !core.test(name) && name.replace(/^@/,'').split('/').every(n=>!n.endsWith('.') && !reserved.test(n))
}
const spec = (name,id) => `link:../../online-assets/versions/${id}/node_modules/${name}`
export const isOnlineSpec = value => typeof value === 'string' && /^(?:link|file):(?:.*[\\/])?online-assets[\\/]versions[\\/]/i.test(value)
export function validOnlineMetadata(pkg) {
  const rows = pkg.dshOnlinePlugins ?? {}
  if (pkg.dshOnlinePlugins === null || !object(rows)) return false
  const deps = [pkg.dependencies,pkg.dshWorkspacesSuspended?.dependencies]
  for (const [name,row] of Object.entries(rows)) {
    if (!validName(name) || !object(row) || typeof row.id !== 'string' || !uuid.test(row.id) || !version(row.version) ||
        typeof row.hash !== 'string' || !/^[a-f0-9]{64}$/.test(row.hash) || !deps.some(map=>map?.[name] === spec(name,row.id))) return false
  }
  for (const map of deps) for (const [name,value] of Object.entries(map || {})) {
    const row = rows[name.toLowerCase()]
    if (Object.hasOwn(rows,name.toLowerCase()) ? name !== name.toLowerCase() || value !== spec(name,row.id) : isOnlineSpec(value)) return false
  }
  return true
}

function drop(pkg,name) {
  delete pkg.dshOnlinePlugins[name]
  if (!Object.keys(pkg.dshOnlinePlugins).length) delete pkg.dshOnlinePlugins
  if (pkg.dependencies) delete pkg.dependencies[name]
  const p = pkg.dsh?.profile, s = pkg.dshWorkspacesSuspended
  if (p?.bundles) p.bundles = p.bundles.filter(n=>n!==name)
  if (s?.dependencies) delete s.dependencies[name]
  if (s?.bundles) s.bundles = s.bundles.filter(n=>n!==name)
}

// Profile snapshots never own the store's enable bit or version pointer.
// Keep live registrations, including across safe-mode snapshots, and never
// revive deleted versions or a private plugin since replaced by an online one.
export function reconcileOnlineSnapshot(doc,current) {
  const past = Object.keys(doc.dshOnlinePlugins || {}), live = Object.entries(current?.dshOnlinePlugins || {})
  if (!past.length && !live.length) return false
  for (const name of past) drop(doc,name)
  for (const [name,row] of live) {
    const s = doc.dshWorkspacesSuspended
    check(![...Object.keys(doc.dependencies || {}),...Object.keys(s?.dependencies || {}),
      ...(doc.dsh?.profile?.bundles || []),...(s?.bundles || [])].some(n=>n.toLowerCase()===name),conflict)
    doc.dshOnlinePlugins ??= {}
    doc.dshOnlinePlugins[name] = row
    const storage = s || doc
    storage.dependencies ??= {}
    storage.dependencies[name] = spec(name,row.id)
    if (current.dsh?.profile?.bundles?.includes(name) || current.dshWorkspacesSuspended?.bundles?.includes(name)) {
      const p = s || ((doc.dsh ??= {}).profile ??= {})
      ;(p.bundles ??= []).push(name)
    }
  }
  return true
}

function realDir(dir) {
  check(stat(dir)?.isDirectory() && same(fs.realpathSync.native(dir),dir))
  return dir
}
function locations(spaceHome,name,id) {
  check(validName(name) && typeof id === 'string' && uuid.test(id), '包名被保留或版本目录无效 / Reserved package name or invalid version directory')
  const dir = realDir(path.join(spaceHome,'online-assets','versions',id))
  const target = realDir(path.join(dir,'node_modules',name))
  const profile = realDir(path.join(spaceHome,'profiles','web'))
  const link = path.join(realDir(path.join(profile,'node_modules')),name)
  if (stat(path.dirname(link))) realDir(path.dirname(link))
  return {dir,target,profile,link}
}
function owns({link,target}) {
  return stat(link)?.isSymbolicLink() && same(path.resolve(path.dirname(link),fs.readlinkSync(link)),target)
}
export function verifyOnlineRegistration(spaceHome,name,row) {
  const loc = locations(spaceHome,name,row.id)
  check(owns(loc) && digestVersion(loc.dir) === row.hash)
  const pkg = JSON.parse(fs.readFileSync(path.join(loc.target,'package.json'),'utf8'))
  check(pkg.name === name && pkg.version === row.version)
}

function member(target,relative) {
  check(typeof relative === 'string' && relative.length && !/[\\:\0]/.test(relative) && !relative.startsWith('/') &&
    relative.replace(/^\.\//,'').split('/').every(s=>s && s!=='.' && s!=='..' && !/[. ]$/.test(s) && !/^node_modules$/i.test(s)),invalid)
  const file = path.join(target,relative), s = stat(file)
  check(s?.isFile() && s.nlink===1 && s.size && same(file,fs.realpathSync.native(file)),invalid)
  return file
}
function hostEntry(value) {
  if (typeof value === 'string') return value
  if (object(value)) for (const key of Object.keys(value)) if (['node','import','default','node-addons','module-sync'].includes(key)) return hostEntry(value[key])
}
function validateEntries(pkg,target) {
  const entry = pkg.exports == null ? pkg.main || 'index.js' : hostEntry(pkg.exports['.'] ?? pkg.exports)
  member(target,entry)
  const client = pkg.dsh.client
  if (client === undefined) return
  check(object(client) && client.platform === 'web' && [client.external,client.inject].every(a=>a===undefined ||
    Array.isArray(a) && a.every(x=>typeof x==='string' && x.trim())) &&
    (client.immediately === undefined || typeof client.immediately === 'boolean'),invalid)
  check(!client.inject?.some(n=>/^@deepseek-ai\/dsh-client-(?:ui-settings-plugins|runtime|store)(?:\/client)?$/.test(n)),
    '前端依赖已被 DSH 移除 / Client requires a retired DSH module')
  const exported = pkg.exports?.['./client']
  member(target,typeof exported === 'string' ? exported : exported?.default)
}

function inspect(env,asset) {
  const {mainHome,spaceHome,spaceId} = env.policy
  check(same(resolveSpaceHome(mainHome,spaceId),realDir(spaceHome)) && asset.kind==='plugin' && version(asset.version))
  const {name,packageDir} = asset
  check(validName(name) && path.isAbsolute(packageDir),'不允许替换核心包或使用非法包名 / Core or invalid plugin name')
  const id = path.relative(path.join(spaceHome,'online-assets','versions'),packageDir).split(path.sep)[0]
  const loc = locations(spaceHome,name,id)
  check(same(packageDir,loc.target) && (asset.dir===undefined || same(asset.dir,loc.dir)))
  return {...loc,id,name,spaceHome,mainHome}
}

async function validate(env,asset,loc) {
  const {target,name} = loc
  const anchor = resolveDshInstall({ctx:env.ctx,installAnchor:env.config?.installAnchor}).installAnchor
  const boot = anchor && await importCorePackage(anchor,'@deepseek-ai/dsh-app-boot')
  const file = member(target,'package.json')
  const pkg = JSON.parse(fs.readFileSync(file,'utf8'))
  check(pkg.name===name && pkg.version===asset.version && object(pkg.dsh?.bundle),invalid)
  validateEntries(pkg,target)
  const bundle = pkg.dsh.bundle
  if (boot) {
    // Same runtime version, pre-release semantics, engines.dsh precedence and
    // platform admission as loadProfileDirectory; never grant an exemption.
    try { check(!boot.evaluatePluginCompatibility(pkg),compatibility) } catch { throw new PluginError(compatibility) }
    try { boot.assertBundlePlatform(bundle.platforms,process.platform) } catch { throw new PluginError('插件不支持当前宿主平台 / Unsupported host platform') }
    boot.readProfileManifest('dsh',target)
  } else {
    // A standalone, offline profile has no DSH runtime to check against.
    check(!Object.hasOwn(pkg.engines || {},'dsh') && !Object.keys(pkg.peerDependencies || {}).some(k=>/^@deepseek-ai\/dsh(?:-|$)/.test(k)) &&
      bundle.platforms===undefined, '缺少 DSH 运行时，无法校验兼容性 / DSH runtime required for compatibility check')
  }
  const files = Array.isArray(bundle.patch) ? bundle.patch : [bundle.patch]
  check(files.length && files.length<=64,invalid)
  const ids = new Set()
  let inserted = false
  for (const rel of files) {
    const patch = member(target,rel)
    check(stat(patch).size <= 1024*1024,invalid)
    // The official parser handles Cordis expression tags without evaluating
    // them. A standalone profile accepts only plain, alias-free YAML.
    let rows
    if (boot) rows = boot.loadOverlayPatches('dsh',patch)
    else {
      const doc = parseDocument(fs.readFileSync(patch,'utf8'),{logLevel:'silent'})
      check(!doc.errors.length && !doc.warnings.length,invalid)
      rows = doc.toJS({maxAliasCount:0})
    }
    check(Array.isArray(rows),invalid)
    for (const row of rows) {
      check(object(row) && Array.isArray(row.insert) && Object.keys(row).every(k=>['insert','before','after'].includes(k)),invalid)
      for (const item of row.insert) {
        check(item?.name===name && !item.group && (item.id===undefined || (typeof item.id==='string' && item.id.trim() && !ids.has(item.id) &&
          !core.test(item.id.toLowerCase()))),'补丁仅可插入本包条目 / Patch may only insert entries for this package')
        if (item.id) ids.add(item.id)
        inserted = true
      }
    }
  }
  check(inserted,invalid)
  return {boot,anchor,ids}
}
export async function validateOnlinePlugin(env,asset) {
  try { await validate(env,asset,inspect(env,asset)) }
  catch (e) { throw e instanceof PluginError ? e : new PluginError(invalid) }
}

// A live fiber from a withdrawn version is not evidence that the new version
// loaded. HMR can keep that old fiber alive until the next workspace reload.
const retired = new WeakSet()
function entries(ctx) {
  try {
    const loader = ctx?.get?.('loader',false) || ctx?.loader
    return Array.from(loader?.entries?.() || [])
  } catch { return [] }
}
function fibers(ctx,name) {
  return entries(ctx).filter(e=>e?.options?.name===name && e.fiber && typeof e.fiber==='object').map(e=>e.fiber)
}
function checkEntryConflicts(ctx,raw,name,ids) {
  // A manually inserted row need not have a corresponding npm dependency.
  // Config-only overrides are not insertions and must survive an upgrade.
  const inspect = row=>{
    check(!ids.has(row?.id) && row?.name?.toLowerCase()!==name,conflict)
    if (row?.group && Array.isArray(row.config)) row.config.forEach(inspect)
  }
  if (raw) {
    const patches = parseDocument(raw.toString('utf8'),{logLevel:'silent'}).toJS()
    for (const patch of patches || []) if (Array.isArray(patch?.insert)) patch.insert.forEach(inspect)
  }
  for (const entry of entries(ctx)) {
    if (entry?.options?.name!==name) check(!ids.has(entry?.options?.id),conflict)
  }
}
async function change(env,asset,action) {
  try {
    const g = await import('./generator.js')
    const loc = inspect(env,asset)
    const {name,spaceHome,mainHome,profile,dir,id,link,target} = loc
    const api = action==='activate' ? await validate(env,asset,loc) : null
    const file = path.join(profile,'package.json')
    return g.withSettingLock(spaceHome,()=>{
      // Recheck real directories after loading the Host API and taking the lock.
      locations(spaceHome,name,id)
      const before = g.readSettingFile(mainHome,file)
      const {pkg,main,manifest,raw} = g.preflightProfile(mainHome,spaceHome,env.config?.installAnchor)
      check(object(pkg?.dependencies) && Array.isArray(pkg.dsh?.profile?.bundles))
      const row = pkg.dshOnlinePlugins?.[name], current = g.profilePluginState(pkg)
      const commit = ()=>g.commitSettingFiles(spaceHome,[{file,before,after:Buffer.from(JSON.stringify(pkg,null,2)+'\n')}])
      const present = names => names.some(n=>n.toLowerCase()===name)
      if (row) {
        check(row.id===id && row.version===asset.version)
        verifyOnlineRegistration(spaceHome,name,row)
      } else {
        check(!present([...current.bundles,...Object.keys(current.dependencies),...Object.keys(pkg.dshPrivatePlugins || {})]) && !stat(link),conflict)
      }
      if (action==='status') {
        if (!row) return 'error'
        if (env.policy.safeMode || !pkg.dsh.profile.bundles.includes(name)) return 'disabled'
        const live = fibers(env.ctx,name).filter(f=>!retired.has(f))
        if (live.some(f=>f.state===2 && f.uid!==null)) return 'loaded'
        return live.some(f=>f.state===3) ? 'error' : 'saved'
      }
      check(!env.policy.safeMode && !pkg.dshWorkspacesSuspended,'安全模式只允许查看 / Safe mode is read only')
      if (action==='deactivate') {
        if (!row) return
        const previous = fibers(env.ctx,name)
        drop(pkg,name)
        check(owns(loc)); fs.unlinkSync(link)
        try { commit() } catch (e) {
          if (!stat(link)) fs.symlinkSync(target,link,'junction')
          throw e
        }
        previous.forEach(f=>retired.add(f))
        return
      }
      if (row) {
        check(pkg.dsh.profile.bundles.includes(name),conflict)
        return
      }
      const record = env.policy.getSpaceRecord?.() || {}
      checkEntryConflicts(env.ctx,raw,name,api.ids)
      if (!asset.recovering) check(!present([...main.bundles,...Object.keys(main.dependencies),...(record.plugins || []),
        ...(record.sharedPluginData || []),...(manifest?.managedBundles || [])]) &&
        !stat(path.join(path.dirname(main.pkgPath),'node_modules',name)),conflict)
      check(!stat(path.join(profile,'private-plugins',name)) && !stat(path.join(profile,'isolated-plugins',name)),conflict)
      for (const part of ['plugin-data',...(name.startsWith('@') ? [`plugin-data/${name.split('/')[0]}`] : []),`plugin-data/${name}`]) {
        const p = path.join(spaceHome,part)
        if (stat(p)) realDir(p)
      }
      const hash = digestVersion(dir)
      const parent = path.dirname(link), create = !stat(parent)
      let created = false, linked = false
      try {
        if (create) { fs.mkdirSync(parent); created = true }
        realDir(parent)
        fs.symlinkSync(target,link,'junction'); linked = true
        check(owns(loc))
        if (api.boot) check(same(api.boot.resolveBundleDir('dsh',name,api.anchor,profile),link),conflict)
        pkg.dshOnlinePlugins ??= {}
        pkg.dshOnlinePlugins[name] = {id,version:asset.version,hash}
        pkg.dependencies[name] = spec(name,id)
        pkg.dsh.profile.bundles.push(name)
        commit()
      } catch (e) {
        if (linked && owns(loc)) fs.unlinkSync(link)
        if (created) try { fs.rmdirSync(parent) } catch {}
        throw e
      }
    })
  } catch (e) { throw e instanceof PluginError ? e : new PluginError(action==='activate' ? invalid : damaged) }
}
export async function activatePlugin(env,asset) { await change(env,asset,'activate') }
export async function deactivatePlugin(env,asset) { await change(env,asset,'deactivate') }
export async function pluginStatus(env,asset) {
  try { return await change(env,asset,'status') } catch { return 'error' }
}
