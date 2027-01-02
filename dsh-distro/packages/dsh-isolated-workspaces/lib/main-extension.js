// Main desktop only. The caller must show summary and obtain a fresh human
// approval before calling apply. Never import candidate code, even to list it.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseDocument } from 'yaml'
import { safeRemoveDir, shortHash } from './fs-utils.js'
import { resolveMainProfileDir } from './paths.js'
import { commitSettingFiles, readMainProfileManifest } from './generator.js'
import { skillMetadata } from './private-skill.js'
import { privateSpec, verifiedPlugin } from './private-plugin.js'
import { resolveLocalToolsDir, validateLocalToolName } from './local-tools-loader.js'

const stat = p => fs.lstatSync(p, { throwIfNoEntry:false })
const hash = s => s === null ? null : shortHash(s, 64)
const plain = x => !!x && typeof x === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(x))
const json = obj => JSON.stringify(obj, null, 2) + '\n'
const changed = '审批后内容已变化，请重新预览 / Changed since preview; review again'
const unsupported = '不支持此名称、操作或内容 / Unsupported name, operation or content'
const invalid = '主端配置异常、含链接或正被占用 / Invalid, linked or busy main configuration'
const conflict = '同名资源已存在，未覆盖 / Existing resource will not be overwritten'
const owned = '仅支持未改动的主端托管插件 / Only intact managed main plugins are supported'
const sensitive = /(?:-----BEGIN [\w ]*PRIVATE KEY-----|\bbearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}|(?:password|passwd|secret|token|api[-_ ]?key|authorization|cookie)["'`]?\s*[:=]\s*["'`]?[^\s"'`\]};,]+|:\/\/[^/\s:@]+:[^/\s@]+@)/i
class Problem extends Error {}
function check(ok, reason = invalid) { if (!ok) throw new Problem(reason) }
function guard(fn) {
  try { return fn() } catch (err) { if (err instanceof Problem) throw err; throw new Problem(invalid) }
}
function directory(home, dir, create = false) {
  const rel = path.relative(home, dir)
  check(!path.isAbsolute(rel) && !rel.split(path.sep).includes('..'))
  let p = home
  for (const part of ['', ...rel.split(path.sep)]) {
    p = path.join(p, part)
    if (!stat(p)) {
      if (!create || !part) return false
      fs.mkdirSync(p, { mode:0o700 })
    }
    check(stat(p)?.isDirectory() && !path.relative(p, fs.realpathSync.native(p)))
  }
  return true
}
function read(home, file, max = 4 * 1024 * 1024) {
  if (!directory(home, path.dirname(file))) return null
  const s = stat(file)
  if (!s) return null
  check(s.isFile() && s.nlink === 1 && s.size <= max && !path.relative(file, fs.realpathSync.native(file)))
  const bytes = fs.readFileSync(file), text = bytes.toString('utf8')
  check(bytes.length === s.size && Buffer.from(text).equals(bytes))
  return text
}
function text(s, limit = 256 * 1024) {
  check(typeof s === 'string' && s.trim() && Buffer.byteLength(s) <= limit && !s.includes('\0') && Buffer.from(s).toString() === s, unsupported)
  check(!sensitive.test(s), '疑似含凭据，未保存 / Possible credentials; not saved')
  return s
}
function syntax(source) {
  // Check stdin as a module, no preload flags, imports or script evaluation.
  const result = spawnSync(process.execPath, ['--check','--input-type=module'], {
    input:source, timeout:5000, windowsHide:true, maxBuffer:65536,
    env:{ ELECTRON_RUN_AS_NODE:'1', SystemRoot:process.env.SystemRoot },
  })
  check(result.status === 0, 'JS 语法检查失败 / JS syntax check failed')
}
const skillName = s => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 64 &&
  !/^(?:con|prn|aux|nul|com\d|lpt\d|computer-use|dsh-workspace-guide|dsh-workspace-architect)$/.test(s)
const toolName = s => validateLocalToolName(s).name === s &&
  !/^(?:spacejs_|terminal_|user_terminal_|session_|team_task_|schedule_|job_|cua_|mcp__|workspaces?_|ledger_)/.test(s) &&
  !/^(?:constructor|prototype|glob|grep|apply_patch|read_image|present|subagent|subagent_fork|send_message|list_agents|wait_agent|interrupt_agent|ask_user_question|create_goal|get_goal|update_goal|enter_worktree|exit_worktree|describe_tool)$/.test(s)
const pluginName = s => /^dsh-(?:main|local)-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 64
const pluginKeys = ['cordis.patch.yml','lib/index.js','package.json']
const digest = files => hash(JSON.stringify(pluginKeys.map(k => [k, files[k]])))
function pluginSource(name, files) {
  check(plain(files) && Object.keys(files).sort().join('|') === pluginKeys.join('|'), unsupported)
  for (const k of pluginKeys) text(files[k], k === 'lib/index.js' ? 256*1024 : 16*1024)
  const pkg = JSON.parse(files['package.json'])
  check(plain(pkg) && Object.keys(pkg).every(k => ['name','description','type','version','main','dsh','license','author','exports'].includes(k)) &&
    pkg.name === name && pkg.type === 'module' && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(pkg.version) && typeof pkg.version === 'string' && pkg.version.length < 64 &&
    ['lib/index.js','./lib/index.js'].includes(pkg.main) && Object.keys(pkg.dsh).join() === 'bundle' && Object.keys(pkg.dsh.bundle).join() === 'patch' &&
    ['./cordis.patch.yml','cordis.patch.yml'].includes(pkg.dsh.bundle.patch) &&
    (pkg.exports === undefined || pkg.exports === './lib/index.js' || (plain(pkg.exports) && pkg.exports['.'] === './lib/index.js' &&
      Object.entries(pkg.exports).every(([k,v]) => k === '.' || (['./package.json','./cordis.patch.yml'].includes(k) && k === v)))), unsupported)
  const doc = parseDocument(files['cordis.patch.yml'], { logLevel:'error' })
  check(!doc.errors.length && !doc.warnings.length, unsupported)
  const rows = doc.toJS({ maxAliasCount:0 }), row = rows?.[0]?.insert?.[0]
  check(Array.isArray(rows) && rows.length === 1 && Object.keys(rows[0]).join() === 'insert' && Array.isArray(rows[0].insert) &&
    rows[0].insert.length === 1 && row?.name === name && row.id === name && Object.keys(row).length === 2,
    '补丁只能插入同名插件 / Patch must only insert this plugin')
  check(/\bexport\s+(?:default\s+|(?:async\s+)?function\s+apply\b|(?:const|let)\s+apply\b)/.test(files['lib/index.js']), unsupported)
  return pkg.version
}

// Do not construct WorkspaceRegistry here: its constructor can migrate an old
// registry. Do not serialize spaces into a backup or normalize their settings.
function registry(home, name, kind, action) {
  const file = path.join(home, 'plugin-data','dsh-isolated-workspaces','registry.json')
  const raw = read(home,file,16*1024*1024)
  if (raw === null) check(read(home,path.join(home,'plugin-data','dsh-workspaces','registry.json'),16*1024*1024) === null)
  const obj = raw === null ? {version:1,spaces:{}} : JSON.parse(raw.replace(/^\uFEFF/,''))
  const names = obj.mainEnabledLocalTools ?? []
  check(plain(obj.spaces) && (obj.version === undefined || obj.version === 1) && Array.isArray(names) && names.every(n => typeof n === 'string'))
  if (['install','update','remove'].includes(action)) {
    const field = {skill:'allowedSkills',local_tool:'allowedLocalTools',plugin:'plugins'}[kind]
    for (const space of Object.values(obj.spaces)) {
      const uses = space[field] ?? []
      check(Array.isArray(uses) && uses.every(n => typeof n === 'string'))
      check(!uses.some(n => n.toLowerCase() === name), '同名资源已分配给空间，请先解除共享 / Resource is assigned to a workspace; unshare first')
    }
  }
  return {file,raw,names}
}
function enabledEdit(reg, names) {
  if (reg.raw === null) return json({version:1,spaces:{},mainEnabledLocalTools:names})
  const raw = reg.raw, doc = parseDocument(raw, { logLevel:'error' })
  check(!doc.errors.length && !doc.warnings.length)
  const node = doc.get('mainEnabledLocalTools', true)
  const next = node ? raw.slice(0,node.range[0]) + JSON.stringify(names) + raw.slice(node.range[1]) :
    raw.replace(/}(\s*)$/, (_,tail) => `,"mainEnabledLocalTools":${JSON.stringify(names)}}${tail}`)
  check(JSON.stringify(JSON.parse(next.replace(/^\uFEFF/,''))) === JSON.stringify({...JSON.parse(raw.replace(/^\uFEFF/,'')),mainEnabledLocalTools:names}))
  return next
}
function list(home, kind) {
  if (kind === 'plugin') {
    const raw = read(home,path.join(resolveMainProfileDir(home),'package.json'))
    if (raw === null) return []
    const {bundles,dependencies} = readMainProfileManifest(home)
    const managed = JSON.parse(raw.replace(/^\uFEFF/,'')).dshPrivatePlugins ?? {}
    const names = [...new Set([...bundles,...Object.keys(dependencies)])]
    return names.filter(n => /^(?:@[\w-]+\/)?[a-z0-9][a-z0-9._-]{0,99}$/.test(n) && !sensitive.test(n))
      .map(name => ({name,enabled:bundles.includes(name),managed:pluginName(name) && Object.hasOwn(managed,name) && dependencies[name] === privateSpec(name)}))
  }
  const skill = kind === 'skill', root = skill ? path.join(home,'skills') : resolveLocalToolsDir(home)
  const enabled = skill ? [] : registry(home,null,kind,'list').names
  if (!directory(home,root)) return []
  const items = []
  for (const entry of fs.readdirSync(root).sort()) {
    const name = skill ? entry : entry.slice(0,-4)
    if (sensitive.test(name) || !(skill ? skillName(name) : entry.endsWith('.mjs') && toolName(name))) continue
    try {
      const source = read(home,skill ? path.join(root,name,'SKILL.md') : path.join(root,entry),256*1024)
      if (source !== null) items.push({name,...(skill ? {} : {enabled:enabled.includes(name)})})
    } catch { /* Never follow broken or redirected assets. */ }
  }
  return items
}

function single(home, {kind,action,name,code,content}, reg) {
  const skill = kind === 'skill', toggle = ['enable','disable'].includes(action)
  check(!skill || !toggle, unsupported)
  const dir = skill ? path.join(home,'skills',name) : resolveLocalToolsDir(home)
  const file = path.join(dir,skill ? 'SKILL.md' : `${name}.mjs`)
  const before = read(home,file,256*1024), enabled = !skill && reg.names.includes(name)
  if (action === 'install') check(before === null && !(skill && stat(dir)) && !enabled, conflict)
  else check(before !== null, '资源不存在 / Resource not found')
  if (before !== null && action !== 'disable') text(before)
  if (skill && before !== null) check(skillMetadata(before).name === name, unsupported)
  if (skill && action === 'remove') check(fs.readdirSync(dir).join() === 'SKILL.md', '仅移除单文件技能 / Only single-file skills can be removed')
  if (toggle && action === 'enable') check(!enabled, unsupported)
  if (action === 'disable') check(enabled, unsupported)
  if (action === 'remove') check(!enabled, '请先停用工具 / Disable this tool first')
  const after = toggle ? before : action === 'remove' ? null : skill ? text(content,128*1024) : text(code)
  if (skill && after !== null) check(skillMetadata(after).name === name, unsupported)
  const script = !skill && !['remove','disable'].includes(action) ? after : null
  if (script) {
    const declared = /\bname\s*[:=]\s*['"]([^'"]+)['"]/.exec(script)?.[1]
    check((!declared || declared === name) && /\bexport\s+/.test(script) && /\bexecute\s*(?:[(:=])/.test(script), unsupported)
  }
  const next = action === 'enable' ? [...reg.names,name] : reg.names.filter(n => n !== name)
  return {script, beforeHash:hash(before), afterHash:hash(after), size:Buffer.byteLength(after ?? before),
    enabled:skill ? undefined : toggle ? action === 'enable' : enabled,
    backup:toggle ? {enabled} : {source:before},
    change:toggle ? {file:reg.file,before:reg.raw,after:enabledEdit(reg,next)} : {file,before,after},
    cleanup:skill && action === 'remove' ? () => fs.rmdirSync(dir) : null}
}

function plugin(home, {action,name,files}) {
  check(action !== 'update', '插件不支持覆盖升级 / In-place plugin updates are not supported')
  const profile = resolveMainProfileDir(home), file = path.join(profile,'package.json')
  const before = text(read(home,file),4*1024*1024), pkg = JSON.parse(before.replace(/^\uFEFF/,''))
  const {dependencies,bundles} = readMainProfileManifest(home)
  const root = path.join(profile,'private-plugins'), target = path.join(root,name), modules = path.join(profile,'node_modules'), link = path.join(modules,name)
  directory(home,root); directory(home,modules); directory(home,path.join(home,'plugin-data'))
  check(!pkg.dshWorkspacesSuspended && Array.isArray(pkg.dsh?.profile?.bundles) && plain(pkg.dependencies))
  const installing = action === 'install', removing = action === 'remove', enabled = bundles.includes(name)
  let source, version, prior = null
  if (installing) {
    const taken = [...bundles,...Object.keys(pkg.dshPrivatePlugins ?? {})]
    for (const key of ['dependencies','optionalDependencies','peerDependencies','devDependencies']) taken.push(...Object.keys(pkg[key] ?? {}))
    check(!taken.some(n => n.toLowerCase() === name) && !stat(target) && !stat(link) && !stat(path.join(home,'plugin-data',name)), conflict)
    source = files
  } else {
    prior = pkg.dshPrivatePlugins?.[name]
    check(prior && dependencies[name] === privateSpec(name) && directory(home,path.join(target,'lib')) &&
      fs.readdirSync(target).sort().join('|') === 'cordis.patch.yml|lib|package.json' &&
      fs.readdirSync(path.join(target,'lib')).join('|') === 'index.js', owned)
    source = Object.fromEntries(pluginKeys.map(k => [k,read(home,path.join(target,k),256*1024)]))
    check(digest(source) === prior && verifiedPlugin(profile,name,prior), owned)
    check(removing || (action === 'enable') !== enabled, unsupported)
  }
  version = pluginSource(name,source)
  const fp = digest(source), active = installing || action === 'enable'
  if (installing) {
    pkg.dshPrivatePlugins ??= {}
    pkg.dshPrivatePlugins[name] = fp
    pkg.dependencies[name] = privateSpec(name)
  } else if (removing) {
    delete pkg.dependencies[name]; delete pkg.dshPrivatePlugins[name]
    if (!Object.keys(pkg.dshPrivatePlugins).length) delete pkg.dshPrivatePlugins
  }
  pkg.dsh.profile.bundles = active ? [...bundles,name] : bundles.filter(n => n !== name)
  // Only the exact junction produced here is permitted; never traverse it.
  function publish(commit) {
    if (installing) {
      directory(home,root,true); directory(home,modules,true)
      const stage = fs.mkdtempSync(path.join(root,'.install-'))
      let moved = false, linked = false
      try {
        fs.mkdirSync(path.join(stage,'lib'))
        for (const k of pluginKeys) fs.writeFileSync(path.join(stage,k),source[k],{flag:'wx',mode:0o600})
        check(!stat(target) && !stat(link),conflict)
        fs.renameSync(stage,target); moved = true
        fs.symlinkSync(target,link,'junction'); linked = true
        check(verifiedPlugin(profile,name,fp), owned)
        commit()
      } catch (err) {
        if (linked && stat(link)?.isSymbolicLink()) fs.unlinkSync(link)
        safeRemoveDir(moved ? target : stage)
        throw err
      }
    } else if (removing) {
      check(verifiedPlugin(profile,name,fp),owned)
      const trash = fs.mkdtempSync(path.join(root,'.withdrawn-')), old = path.join(trash,name)
      try {
        fs.renameSync(target,old); fs.unlinkSync(link); commit()
      } catch (err) {
        if (stat(old) && !stat(target)) fs.renameSync(old,target)
        if (!stat(link)) fs.symlinkSync(target,link,'junction')
        throw err
      } finally { if (!stat(old)) fs.rmdirSync(trash) }
      try { safeRemoveDir(trash) } catch { /* Registration is already committed. */ }
    } else {
      check(verifiedPlugin(profile,name,fp),owned)
      commit()
    }
  }
  return {publish,version,enabled:active,script:active ? source['lib/index.js'] : null,
    beforeHash:prior,afterHash:removing ? null : fp,size:Object.values(source).reduce((n,s)=>n+Buffer.byteLength(s),0),
    change:{file,before,after:json(pkg)},backup:{manifest:before,...(removing ? {files:source} : {})}}
}

function plan(home, args) {
  const reg = registry(home,args.name,args.kind,args.action)
  const item = args.kind === 'plugin' ? plugin(home,args) : single(home,args,reg)
  const revision = hash(JSON.stringify([hash(reg.raw),item.beforeHash,item.afterHash,hash(item.change.before),hash(item.change.after)]))
  return {...item,revision,lock:reg.file+'.lock'}
}
function save(home, args, p) {
  const {kind,action,name} = args
  const root = path.join(home,'safety','main-extensions')
  directory(home,root,true)
  const folder = fs.mkdtempSync(path.join(root,`${kind}-`)), backup = path.join(folder,'before.json')
  const data = json({kind,action,name,beforeHash:p.beforeHash,afterHash:p.afterHash,...p.backup})
  fs.writeFileSync(backup,data,{flag:'wx',mode:0o600})
  check(read(home,backup,16*1024*1024) === data)
  const {file,before,after} = p.change
  const commit = () => {
    const bytes = value => value === null ? null : Buffer.from(value)
    const set = (a,b) => commitSettingFiles(home,[{file,before:bytes(a),after:bytes(b)}])
    check(read(home,file,16*1024*1024) === before,changed)
    if (before === null) {
      directory(home,path.dirname(file),true)
      fs.writeFileSync(file,after,{flag:'wx',mode:0o600})
    } else set(before,after)
    try {
      check(read(home,file,16*1024*1024) === after,changed)
      if (kind === 'plugin') readMainProfileManifest(home)
      p.cleanup?.()
    } catch (err) { set(after,before); throw err }
  }
  if (p.publish) p.publish(commit); else commit()
  return {ok:true,kind,action,name,needsReload:true,backupId:path.basename(folder),sha256:p.afterHash,
    ...(p.enabled === undefined ? {} : {enabled:p.enabled})}
}

export async function prepareMainExtension({mainHome}, input) {
  return guard(() => {
    check(typeof mainHome === 'string' && path.isAbsolute(mainHome) && path.basename(mainHome) && directory(mainHome,mainHome))
    const home = path.resolve(mainHome)
    check(plain(input),unsupported)
    const {kind,action,name} = input
    check(['skill','local_tool','plugin'].includes(kind) && ['list','install','update','enable','disable','remove'].includes(action),unsupported)
    if (action === 'list') return {summary:`主端只读清单 / Main read-only list: ${kind}`,write:false,
      apply:async () => guard(() => ({ok:true,kind,items:list(home,kind)}))}
    check(typeof name === 'string' && !sensitive.test(name) && ({skill:skillName,local_tool:toolName,plugin:pluginName})[kind](name),unsupported)
    const args = {kind,action,name,code:input.code,content:input.content,files:input.files && structuredClone(input.files)}
    const p = plan(home,args)
    const operation = {install:'安装',update:'修改',enable:'启用',disable:'停用',remove:'移除'}[action]
    const target = {skill:'技能',local_tool:'轻量 JS 工具',plugin:'本地插件'}[kind]
    const summary = [`仅主端：${operation}${target} / Main desktop only: ${kind} ${action} ${name}`,p.version && `版本/version=${p.version}`,
      p.enabled !== undefined && `启用/enabled=${p.enabled}`,`字节/bytes=${p.size}`,`SHA-256: ${p.beforeHash || '-'} → ${p.afterHash || '-'}`,
      kind === 'skill' ? '风险：更改主端技能指令 / Risk: changes main skill instructions' :
        '高风险：启用后以宿主权限执行 JS / High risk: enabled JS runs with Host privileges',
      '写入前备份，不自动重启，不修改空间 / Backup before writing; no restart or workspace edits'].filter(Boolean).join('\n')
    let consumed = false
    return {summary,write:true,apply:async () => guard(() => {
      check(!consumed,changed); consumed = true
      if (p.script) syntax(p.script)
      check(plan(home,args).revision === p.revision,changed)
      directory(home,path.dirname(p.lock),true)
      fs.mkdirSync(p.lock)
      try {
        const current = plan(home,args)
        check(current.revision === p.revision,changed)
        return save(home,args,current)
      } finally { fs.rmdirSync(p.lock) }
    })}
  })
}
