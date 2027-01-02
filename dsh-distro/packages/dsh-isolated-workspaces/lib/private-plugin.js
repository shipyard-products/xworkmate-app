import fs from 'node:fs'
import path from 'node:path'
import { isBuiltin } from 'node:module'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { parseDocument } from 'yaml'
import { resolveMainProfileDir, resolveSpaceHome } from './paths.js'
import { safeRemoveDir } from './fs-utils.js'

const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
const stat = p => fs.lstatSync(p, {throwIfNoEntry:false})
const same = (a,b) => path.relative(a,b) === ''
const inside = (root,p) => !path.isAbsolute(path.relative(root,p)) && path.relative(root,p).split(path.sep)[0] !== '..'
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
const validName = n => typeof n === 'string' && /^[a-z0-9][a-z0-9._-]{0,99}$/.test(n) && !n.endsWith('.') && !reserved.test(n) && !isBuiltin(n) &&
  !/^(?:mcp-server-|workspaces-)/.test(n) && !['constructor','prototype','node_modules','dsh-workspaces','dsh-isolated-workspaces',
    'dsh-session-hub','dsh-opencode-pool','mcp-manager','sandbox','sandbox-policy','credentials','approval','skill-filesystem','llm-pi-ai'].includes(n)
class Invalid extends Error {}
function check(test, message = '插件内容或路径无效 / Invalid plugin contents or path') {
  if (!test) throw new Invalid(message)
}
function directory(p) {
  check(stat(p)?.isDirectory() && same(fs.realpathSync.native(p), p), '必须使用真实目录 / Real directory required')
  return p
}
function relative(file) {
  const parts = file.split('/')
  check(parts.length <= 12 && file.length <= 220 && parts.every(s => /^[a-z0-9_-][a-z0-9_.-]*$/i.test(s) &&
    !s.endsWith('.') && !reserved.test(s) && !/^node_modules$/i.test(s)))
}
function collect(input) {
  const files = new Map(), seen = new Set()
  let size = 0, count = 0
  function visit(rel, src) {
    relative(rel)
    check(++count <= 128 && !seen.has(rel.toLowerCase()))
    seen.add(rel.toLowerCase())
    const p = src && path.join(src,rel), s = p && stat(p)
    if (s?.isDirectory()) {
      for (const child of fs.readdirSync(directory(p))) visit(`${rel}/${child}`,src)
      return
    }
    check(files.size < 64 && (src ? s?.isFile() && s.nlink === 1 : typeof input[rel] === 'string'))
    size += src ? s.size : Buffer.byteLength(input[rel])
    check(size <= 1024*1024, '插件不得超过 1 MiB / Plugin exceeds 1 MiB')
    const text = src ? new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(fs.readFileSync(p)) : input[rel]
    check(!text.includes('\0'))
    files.set(rel,text)
  }
  if (typeof input === 'string') for (const child of fs.readdirSync(directory(input))) visit(child,input)
  else {
    check(object(input))
    for (const key of Object.keys(input)) visit(key,null)
  }
  return files
}
function source(policy, dir) {
  check(typeof dir === 'string' && dir.trim() && !dir.split(/[\\/]/).includes('..'))
  const p = path.resolve(policy.primaryDir, dir)
  check(!inside(path.join(policy.mainHome,'workspaces'),p) && !inside(path.join(policy.mainHome,'profiles'),p))
  const root = [policy.primaryDir,...(policy.extraDirs || [])].find(d => d && inside(d,p))
  check(root,'仅可从本空间项目目录导入 / Source must be in a workspace project')
  let current = directory(root)
  for (const part of path.relative(root,p).split(path.sep)) current = directory(path.join(current,part))
  return collect(current)
}
function validate(files,name) {
  const pkg = JSON.parse(files.get('package.json'))
  check(pkg?.name === name && typeof pkg.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(pkg.version) && pkg.version.length <= 60 &&
    pkg.type === 'module' && ['lib/index.js','./lib/index.js'].includes(pkg.main) && files.get('lib/index.js')?.trim() &&
    ['./cordis.patch.yml','cordis.patch.yml'].includes(pkg.dsh?.bundle?.patch), '请核对包名、版本、ESM 入口和补丁 / Check name, version, ESM entry and patch')
  check(!pkg.exports || pkg.exports === './lib/index.js' || pkg.exports['.'] === './lib/index.js')
  check(!pkg.dsh.client && !pkg.bin && !pkg.workspaces, '仅支持宿主插件 / Only host plugins are supported')
  check(['scripts','dependencies','optionalDependencies','peerDependencies','devDependencies'].every(k => pkg[k] === undefined || (object(pkg[k]) && !Object.keys(pkg[k]).length)),
    '仅支持无依赖、无安装脚本的插件 / No dependencies or scripts allowed')
  const doc = parseDocument(files.get('cordis.patch.yml'))
  check(!doc.errors.length && !doc.warnings.length)
  const rows = doc.toJS({maxAliasCount:0}), row = rows?.[0]?.insert?.[0]
  check(Array.isArray(rows) && rows.length === 1 && Object.keys(rows[0]).length === 1 && Array.isArray(rows[0].insert) && rows[0].insert.length === 1 &&
    row?.id === name && row.name === name && Object.keys(row).every(k => ['name','id','config'].includes(k)),
    '补丁只能插入同名插件 / Patch must insert only the named plugin')
  for (const [key,text] of files) {
    if (/\.json$/i.test(key)) JSON.parse(text)
    if (!/\.[cm]?js$/i.test(key)) continue
    const result = spawnSync(process.execPath,['--check',`--input-type=${/\.cjs$/i.test(key)?'commonjs':'module'}`],{
      input:text,timeout:5000,windowsHide:true,env:{ELECTRON_RUN_AS_NODE:'1',SystemRoot:process.env.SystemRoot},maxBuffer:65536,
    })
    check(result.status === 0, '插件脚本语法校验失败 / Plugin syntax check failed')
  }
}
const digest = files => createHash('sha256').update(JSON.stringify([...files].sort(([a],[b])=>a<b?-1:1))).digest('hex')
export const privateSpec = name => `link:./private-plugins/${name}`
export function validPrivateMetadata(pkg) {
  const map = pkg.dshPrivatePlugins
  if (map !== undefined && (!object(map) || !Object.entries(map).every(([name,hash])=>
    validName(name) && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)))) return false
  for (const deps of [pkg.dependencies,pkg.dshWorkspacesSuspended?.dependencies]) {
    for (const [name,value] of Object.entries(deps || {})) {
      if ((value === privateSpec(name)) !== Object.hasOwn(map || {},name)) return false
    }
  }
  return true
}
function locations(profile,name) {
  check(validName(name),'请使用无 scope 的小写插件包名 / Use a lowercase unscoped plugin name')
  const root = path.join(profile,'private-plugins'), modules = directory(path.join(profile,'node_modules'))
  if (stat(root)) directory(root)
  return { root, target:path.join(root,name), link:path.join(modules,name) }
}
export function verifiedPlugin(profile,name,hash) {
  try {
    const {target,link} = locations(profile,name)
    if (!stat(link)?.isSymbolicLink() || !same(path.resolve(path.dirname(link),fs.readlinkSync(link)),target)) return null
    const files = collect(target)
    return hash === digest(files) ? JSON.parse(files.get('package.json')) : null
  } catch { return null }
}
function drop(pkg,name) {
  delete pkg.dshPrivatePlugins[name]
  if (!Object.keys(pkg.dshPrivatePlugins).length) delete pkg.dshPrivatePlugins
  if (pkg.dependencies) delete pkg.dependencies[name]
  if (pkg.dsh?.profile?.bundles) pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(n=>n!==name)
  const s = pkg.dshWorkspacesSuspended
  if (s?.dependencies) delete s.dependencies[name]
  if (s?.bundles) s.bundles = s.bundles.filter(n=>n!==name)
}
// Snapshots contain registrations, never code. Do not reactivate withdrawn or replaced code.
// Rolling back an install leaves a disabled, removable copy instead of an orphaned junction.
export function reconcilePluginSnapshot(doc,current) {
  let changed = false
  for (const [name,hash] of Object.entries(doc.dshPrivatePlugins || {})) {
    if (current?.dshPrivatePlugins?.[name] !== hash) { drop(doc,name); changed = true }
  }
  for (const [name,hash] of Object.entries(current?.dshPrivatePlugins || {})) {
    if (doc.dshPrivatePlugins?.[name] === hash) continue
    check(!doc.dependencies?.[name] && !doc.dsh?.profile?.bundles?.includes(name) && !doc.dshWorkspacesSuspended?.dependencies?.[name])
    doc.dshPrivatePlugins ??= {}
    doc.dshPrivatePlugins[name] = hash
    const storage = doc.dshWorkspacesSuspended || doc
    storage.dependencies ??= {}
    storage.dependencies[name] = privateSpec(name)
    changed = true
  }
  return changed
}

export async function privatePlugin({policy,config},args) {
  const g = await import('./generator.js')
  try {
    const {mainHome,spaceHome,spaceId} = policy
    check(mainHome && spaceHome && same(resolveSpaceHome(mainHome,spaceId),spaceHome))
    const profile = directory(path.join(spaceHome,'profiles','web')), file = path.join(profile,'package.json')
    const {action,name} = args
    check(['list','install','remove'].includes(action))
    const where = action === 'list' ? null : locations(profile,name)
    let files
    if (action === 'install') {
      check(!policy.safeMode && !args.replace, '安全模式或覆盖安装不可用 / Safe mode or replacement not supported')
      check(args.dir != null ? args.files == null : object(args.files))
      files = args.dir != null ? source(policy,args.dir) : collect(args.files)
      validate(files,name)
    }
    return g.withSettingLock(spaceHome,()=>{
      const before = g.readSettingFile(mainHome,file)
      const {pkg,main,manifest} = g.preflightProfile(mainHome,spaceHome,config?.installAnchor)
      check(pkg && object(pkg.dependencies) && Array.isArray(pkg.dsh?.profile?.bundles) &&
        (pkg.dshPrivatePlugins === undefined || object(pkg.dshPrivatePlugins)))
      const current = g.profilePluginState(pkg)
      if (action !== 'list') check(Object.entries(pkg.dshPrivatePlugins || {}).every(([id,hash])=>
        current.dependencies[id] === privateSpec(id) && verifiedPlugin(profile,id,hash)),
        '专属插件已损坏，未更改 / Damaged private plugin; no changes made')
      const list = () => {
        const {dependencies} = g.profilePluginState(pkg)
        const items = Object.entries(pkg.dshPrivatePlugins || {}).map(([id,hash])=>{
          check(validName(id))
          const meta = dependencies[id] === privateSpec(id) && verifiedPlugin(profile,id,hash)
          const state = !meta ? 'error' : policy.safeMode || !pkg.dsh.profile.bundles.includes(id) ? 'disabled' : 'saved'
          return {name:id,description:'空间专属插件 / Workspace-only plugin',...(meta?{version:meta.version}:{}),state,removable:!!meta}
        })
        return {ok:true,items,needsReload:action!=='list'}
      }
      if (action === 'list') return list()
      const {root,target,link} = where
      const commit = () => g.commitSettingFiles(spaceHome,[{file,before,after:Buffer.from(JSON.stringify(pkg,null,2)+'\n')}])
      if (action === 'install') {
        const record = policy.getSpaceRecord?.() || {}
        const names = [...main.bundles,...Object.keys(main.dependencies),...current.bundles,...Object.keys(current.dependencies),
          ...Object.keys(pkg.dshPrivatePlugins || {}),...(record.plugins || []),...(record.sharedPluginData || []),...(manifest?.managedBundles || [])]
        check(!names.some(n=>n.toLowerCase()===name) && !stat(target) && !stat(link) &&
          !stat(path.join(profile,'isolated-plugins',name)) && !stat(path.join(resolveMainProfileDir(mainHome),'node_modules',name)) &&
          !stat(path.join(spaceHome,'plugin-data',name)), '插件名称或目录已存在 / Plugin name or directory already exists')
        check(!pkg.dshWorkspacesSuspended)
        fs.mkdirSync(root,{recursive:true})
        const stage = fs.mkdtempSync(path.join(directory(root),'.install-'))
        let published = false, linked = false
        try {
          for (const [key,text] of files) {
            const p = path.join(stage,key)
            fs.mkdirSync(path.dirname(p),{recursive:true})
            fs.writeFileSync(p,text,{flag:'wx'})
          }
          g.writeProfileSnapshot(spaceHome,profile)
          check(!stat(target) && !stat(link))
          fs.renameSync(stage,target); published = true
          fs.symlinkSync(target,link,'junction'); linked = true
          pkg.dshPrivatePlugins ??= {}
          pkg.dshPrivatePlugins[name] = digest(files)
          check(verifiedPlugin(profile,name,pkg.dshPrivatePlugins[name]))
          pkg.dependencies[name] = privateSpec(name)
          pkg.dsh.profile.bundles.push(name)
          commit()
        } catch (err) {
          if (linked && stat(link)?.isSymbolicLink()) fs.unlinkSync(link)
          safeRemoveDir(published ? target : stage)
          throw err
        }
      } else {
        check(Object.hasOwn(pkg.dshPrivatePlugins || {},name), '仅可撤下本空间托管且未修改的插件 / Not an intact managed plugin')
        g.writeProfileSnapshot(spaceHome,profile)
        const trash = fs.mkdtempSync(path.join(root,'.withdrawn-'))
        const backup = path.join(trash,name)
        fs.renameSync(target,backup)
        try {
          fs.unlinkSync(link)
          drop(pkg,name)
          commit()
        } catch (err) {
          fs.renameSync(backup,target)
          if (!stat(link)) fs.symlinkSync(target,link,'junction')
          throw err
        } finally { if (!stat(backup)) fs.rmdirSync(trash) }
        // A locked file must not turn a successful withdrawal into a failed registration.
        try { safeRemoveDir(trash) } catch {}
      }
      return list()
    })
  } catch (err) {
    if (err instanceof Invalid) throw err
    throw new Error('插件或空间配置无效、被占用或已变化 / Invalid, busy or changed plugin or profile')
  }
}
