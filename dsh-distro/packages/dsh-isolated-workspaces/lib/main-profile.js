// Desktop only. The caller must obtain human approval of this exact plan before
// invoking apply(). Never resolve a path, a module or a profile from tool args.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import * as yaml from 'yaml'
import { extractMcpServersFromPatchDocs, readSettingFile } from './generator.js'
import { resolveMainProfileDir } from './paths.js'
import { supported } from './studio/subscriptions-profile.js'

const plugin = '@deepseek-ai/dsh-mcp-manager/server'
const official = new Map(supported)
official.set('agent-loop.maxParallelToolCalls', n => Number.isInteger(n) && n >= 1 && n <= 128)
const officialIds = new Set([...official.keys()].map(k => k.split('.')[0]))
const plain = obj => obj && typeof obj === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(obj))
const subset = (obj, names) => plain(obj) && Object.keys(obj).every(key => names.includes(key))
const idText = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(s) && !s.includes('__') && !Object.hasOwn(Object.prototype, s) && s !== 'prototype'
const mcpName = s => idText(s) && s.length <= 32 && !s.endsWith('_')
const same = (a, b) => typeof a === 'string' && a.trim().toLowerCase() === b.toLowerCase()
const sensitive = /password|passwd|passphrase|secret|credential|auth(?:orization)?|cookie|bearer|token|(?:api|access|private|client|session|signing)[-_. ]?key|(?:^|[\s=/:_-])(?:key|pwd|pass|jwt|otp|pin)(?:$|[\s=:._-])|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[\w-]{6,}|[a-z0-9_+\-]{40,}|[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{8,}/i
const text = s => typeof s === 'string' && s.length <= 1024 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\$\{|dsh-workspaces:|!!js/iu.test(s) && !sensitive.test(s)
class ProfileError extends Error {}
function fail(msg = '主档案格式或路径异常，已停止 / Invalid desktop profile or unsafe path') { throw new ProfileError(msg) }
function sanitized(error) {
  if (error instanceof ProfileError) throw error
  fail('主档案操作失败，请检查路径、格式、锁与备份 / Desktop profile operation failed; check paths, format, lock and backup')
}
const conflict = () => fail('配置已变化，请重新核对 / Profile changed; review again')
const ambiguous = () => fail('同名、覆盖、旧版或受保护的条目，请从主端检查 / Duplicate, overridden, legacy or protected entry; inspect in desktop')
const unsupported = () => fail('不支持该设置或参数，禁止安全项及敏感数据 / Unsupported field or parameter; security settings and secrets are excluded')

function serverConfig(name, input) {
  if (!plain(input) || (Object.hasOwn(input, 'serverName') && input.serverName !== name)) unsupported()
  const transport = input.transport === undefined ? (Object.hasOwn(input, 'url') ? 'streamable-http' : 'stdio') : input.transport
  if (transport === 'stdio') {
    const { command, args = [] } = input
    if (!subset(input, ['serverName','transport','command','args']) || !text(command) || !command.trim() || command.trim() !== command ||
        !/^[\p{L}\p{N}_ .():/\\+@-]+$/u.test(command) || !Array.isArray(args) || args.length > 64 ||
        !Array.from(args).every(a => text(a) && /^[\p{L}\p{N}_ .():/\\+@,=-]*$/u.test(a) && !/:\/\/|^-p$/i.test(a))) unsupported()
    return { serverName: name, transport, command, args: [...args] }
  }
  const { url } = input
  if (!subset(input, ['serverName','transport','url']) || !['streamable-http','http'].includes(transport) || !text(url) ||
      !/^https?:\/\//i.test(url) || /[\s@?#%\\]/.test(url)) unsupported()
  let parsed
  try { parsed = new URL(url) } catch { unsupported() }
  if (parsed.username || parsed.password || !parsed.host || !/^[/a-z0-9._~-]*$/i.test(parsed.pathname)) unsupported()
  return { serverName: name, transport: 'streamable-http', url }
}

// Do not admit arbitrary new namespaces or arbitrary fields through a plugin
// alias. Only merge appearance, presentation and ordinary scalar preferences.
const protectedId = /permission|approval|sandbox|policy|security|trust|gate|access|allow|deny|workspaces?|agent|cua|mcp|tool|shell|pwsh|bash|script|prompt|preset|skill|model|llm|provider|account|market|proxy|network|filesystem|process|exec|command|admin|debug|purge|session|privilege|unsafe|bypass|unrestricted|^ui-/i
const pluginField = /^(?:theme|mode|color|fontSize|fontFamily|fontWeight|width|height|opacity|language|locale|preference|layout|position|alignment|density|compact|compactMode|darkMode|flag|size|scale|style|accentColor|pageSize|refreshIntervalMs|timeoutMs|limit|show(?:Icon|Badge|Title|Time|Status|Header|Footer|Sidebar|LineNumbers)|visible|notifications|animation|animate|wrap|display|appearance)$/
const pluginId = id => idText(id) && text(id) && !protectedId.test(id)
function preference(patch, depth = 0) {
  if (!plain(patch) || !Object.keys(patch).length || depth > 3) unsupported()
  for (const [key, v] of Object.entries(patch)) {
    if (!pluginField.test(key)) unsupported()
    if (plain(v)) preference(v, depth + 1)
    else if (!(typeof v === 'boolean' || (Number.isFinite(v) && Math.abs(v) <= 1e9) ||
        (text(v) && /^[\p{L}\p{N}#_. ,\-]{1,80}$/u.test(v) && !protectedId.test(v)))) unsupported()
  }
}

function parse(raw) {
  const doc = yaml.parseDocument(raw ?? '', { keepSourceTokens: true, logLevel: 'silent' })
  if (doc.errors.length || (doc.contents && !yaml.isSeq(doc.contents)) || doc.contents?.tag) fail()
  // No aliases into edited rows, merge keys, computed keys, or dynamic IDs.
  yaml.visit(doc, {
    Alias() { fail() },
    Pair(_, p) { if (!yaml.isScalar(p.key) || typeof p.key.value !== 'string' || p.key.value === '<<' || p.key.tag) fail() },
  })
  const rows = doc.toJS() ?? [], entries = []
  const add = (row, node, outer, index, parent = null) => {
    if (!plain(row) || !yaml.isMap(node) || node.tag || node.get('id', true)?.tag || node.get('name', true)?.tag ||
        node.getIn(['config','serverName'], true)?.tag || (row.id !== undefined && typeof row.id !== 'string')) fail()
    const e = { row, node, outer, index, parent }
    entries.push(e)
    if (row.insert !== undefined) {
      const seq = node.get('insert', true)
      if (parent || !yaml.isSeq(seq) || seq.tag) fail()
      row.insert.forEach((child, j) => add(child, seq.items[j], outer, j, e))
    }
  }
  rows.forEach((row, i) => add(row, doc.contents.items[i], i, i))
  return { doc, rows, entries, servers: extractMcpServersFromPatchDocs(rows) }
}

function staticNode(node) {
  yaml.visit(node, (_, n) => { if (n?.tag || n?.anchor) ambiguous() })
}

// Reprint changed sequence items only. Keep all unrelated top-level bytes,
// especially conditional !!js values and comments, in their original location.
function render(raw, state, changed, added) {
  const { doc } = state, seq = doc.contents, eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const edits = [], keep = []
  for (const [i, node] of (seq?.items ?? []).entries()) {
    const remove = changed.get(i) === 'remove'
    if (!remove) keep.push(node)
    if (!changed.has(i) || seq.flow) continue
    const dash = seq.srcToken.items[i].start.find(t => t.type === 'seq-item-ind')
    if (!dash || dash.indent !== 0) ambiguous()
    const copy = node.clone()
    delete copy.commentBefore
    delete copy.spaceBefore
    edits.push([dash.offset, node.range[2], remove ? '' : yaml.stringify([copy], { lineWidth: 0 }).replaceAll('\n', eol)])
  }
  if (added) keep.push(doc.createNode(added))
  let result = raw
  if (seq?.flow) {
    seq.items = keep
    seq.flow = false
    result = doc.toString({ lineWidth: 0 }).replaceAll('\n', eol)
  } else {
    for (const [a,b,s] of edits.reverse()) result = result.slice(0,a) + s + result.slice(b)
    if (added || !keep.length) result += (result && !result.endsWith('\n') ? eol : '') + yaml.stringify(added ? [added] : []).replaceAll('\n', eol)
  }
  const next = parse(result)
  if (!equal(next.rows, keep.map(n => n.toJSON()))) fail()
  return { result, next }
}

function references(state, name) {
  const id = `mcp-server-${name}`
  return state.entries.filter(({row}) => same(row.id, id) || same(row.config?.serverName, name) ||
    (row.id === 'mcp-manager' && Object.keys(row.config?.servers ?? {}).some(k => same(k,name))) ||
    (row.name === '@deepseek-ai/dsh-mcp-client' && same(row.id?.replace(/^mcp(?:v2)?-/, ''), name)))
}

function editMcp(raw, state, home, legacy, action, name, input) {
  if (!mcpName(name) || !text(name) || !['install','update','enable','disable','remove'].includes(action)) unsupported()
  const changes = new Map(), id = `mcp-server-${name}`, refs = references(state, name)
  if (references(home, name).length || legacy.some(n => same(n, name)) || [...home.servers.keys()].some(n => same(n,name))) ambiguous()
  const matches = [...state.servers.keys()].filter(n => same(n, name))
  const previous = state.servers.get(name)
  let added, config, disabled = previous?.disabled ?? false
  if (action === 'install' || action === 'update') config = serverConfig(name, input)
  else if (input !== undefined) unsupported()
  if (action === 'install') {
    if (refs.length || matches.length) ambiguous()
    added = { insert: [{ id, name: plugin, config }] }
  } else {
    const [base, ...overrides] = refs
    if (!previous || matches.length !== 1 || !base || base.row.id !== id || base.row.name !== plugin || base.row.config?.serverName !== name ||
        !subset(base.row, ['id','name','config','disabled']) || (base.parent && !subset(base.parent.row, ['insert'])) ||
        overrides.some(e => e.parent || e.row.id !== id || !subset(e.row, ['id','disabled']) || typeof e.row.disabled !== 'boolean') ||
        (base.row.disabled !== undefined && typeof base.row.disabled !== 'boolean')) ambiguous()
    for (const e of refs) staticNode(e.node)
    // Never discard existing environment, authentication or unsupported options.
    const old = serverConfig(name, base.row.config)
    if (action === 'remove') {
      if (base.parent && base.parent.row.insert.length > 1) {
        base.parent.node.get('insert', true).delete(base.index)
        changes.set(base.outer,'edit')
      } else changes.set(base.outer,'remove')
      for (const e of overrides) changes.set(e.outer,'remove')
    } else if (action === 'update') {
      base.node.set('config',state.doc.createNode(config))
      changes.set(base.outer,'edit')
    } else {
      disabled = action === 'disable'
      if (disabled === previous.disabled) return { result: raw, next: state, detail: { disabled } }
      const target = refs.at(-1)
      target.node.set('disabled',disabled)
      changes.set(target.outer,'edit')
      if (!disabled) config = old
    }
  }
  const out = render(raw, state, changes, added)
  const saved = out.next.servers.get(name)
  if (action === 'remove' ? saved || references(out.next, name).length : !saved || saved.disabled !== disabled ||
      (config && !equal(serverConfig(name, saved.config), config))) fail()
  return { ...out, detail: action === 'remove' ? { remove: id } : { disabled, ...config } }
}

function merge(doc, cfg, values) {
  for (const [key, value] of Object.entries(values)) {
    const old = cfg.get(key, true)
    if (old) staticNode(old)
    if (yaml.isMap(old) && plain(value)) merge(doc, old, value)
    else {
      if (old && (!yaml.isScalar(old) || plain(value))) unsupported()
      cfg.set(key, doc.createNode(value))
    }
  }
}

function editSetting(raw, state, home, action, name, input) {
  if (action !== 'update' || !idText(name) || !plain(input) || !Object.keys(input).length) unsupported()
  const matches = state.entries.filter(e => same(e.row.id,name))
  if (matches.length > 1 || home.entries.some(e => same(e.row.id,name))) ambiguous()
  const entry = matches[0], known = officialIds.has(name)
  if (known) {
    for (const [key, value] of Object.entries(input)) if (!official.get(`${name}.${key}`)?.(value)) unsupported()
  } else {
    if (!entry || !pluginId(name)) unsupported()
    preference(input)
  }
  const changes = new Map()
  let added
  if (!entry) added = { id: name, config: input }
  else {
    const { row, node, outer } = entry, cfg = node.get('config', true)
    if (entry.parent || row.id !== name || !subset(row, ['id','name','config','disabled']) || !yaml.isMap(cfg) || cfg.tag || cfg.anchor ||
        (row.disabled !== undefined && row.disabled !== false) || node.get('disabled',true)?.tag ||
        (row.name !== undefined && !(known ? [`@deepseek-ai/dsh-${name}`,`@deepseek-ai/dsh-client-${name}`].includes(row.name) :
          typeof row.name === 'string' && !row.name.startsWith('@deepseek-ai/') && !protectedId.test(row.name) && text(row.name)))) ambiguous()
    merge(state.doc, cfg, input)
    changes.set(outer,'edit')
  }
  return { ...render(raw, state, changes, added), detail: input }
}

function listing(state, kind) {
  if (kind === 'mcp') return [...extractMcpServersFromPatchDocs(state.rows,true).values()]
    .filter(s => mcpName(s.server) && text(s.server)).map(s => ({ name:s.server, disabled:s.disabled,
      transport:['stdio','streamable-http'].includes(s.config.transport) ? s.config.transport : 'other' }))
  const names = new Set(officialIds), configured = new Set()
  for (const {row, parent} of state.entries) {
    configured.add(row.id)
    if (!parent && pluginId(row.id) && plain(row.config)) names.add(row.id)
  }
  return [...names].map(name => ({ name, official:officialIds.has(name), configured:configured.has(name) }))
}

// Snapshot the desktop layer and all read-only conflict sources. A symlink in
// any component (including a redirected home), or a hardlinked file, fails shut.
function storage(root, kind) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !path.basename(path.resolve(root))) fail()
  root = path.resolve(root)
  const dir = resolveMainProfileDir(root), file = path.join(dir,'cordis.patch.yml')
  function guard() {
    for (const folder of [root,path.dirname(dir),dir]) {
      const st = fs.lstatSync(folder)
      if (st.isSymbolicLink() || !st.isDirectory() || path.relative(folder,fs.realpathSync.native(folder))) fail()
    }
  }
  function read(target) {
    guard()
    const stat = fs.lstatSync(target,{throwIfNoEntry:false})
    if (stat && stat.size > 8 * 1024 * 1024) fail()
    const bytes = readSettingFile(root,target)
    return bytes === null ? null : new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  }
  function snapshot() {
    const patch = read(file), home = read(path.join(root,'cordis.patch.yml'))
    const legacy = []
    let pkg = null
    if (kind === 'mcp') {
      pkg = read(path.join(dir,'package.json'))
      const bundles = pkg === null ? null : JSON.parse(pkg.replace(/^\uFEFF/,'')).dsh?.profile?.bundles
      if (!bundles || bundles.some(b => /(^|\/)dsh-mcp-connector$/.test(b))) {
        const data = read(path.join(root,'storages','mcp_connector.json'))
        if (data !== null) for (const [id, item] of Object.entries(JSON.parse(data.replace(/^\uFEFF/,'')).tables?.connections ?? {})) {
          legacy.push(String(item?.name || id).replace(/^json-/,''))
        }
      }
    }
    return { patch, home, legacy, pkg }
  }
  function removeOwned(target, identity) {
    guard()
    const st = fs.lstatSync(target,{throwIfNoEntry:false})
    if (st && st.dev === identity.dev && st.ino === identity.ino && st.isFile() && st.nlink === 1) fs.unlinkSync(target)
  }
  function create(target, body) {
    guard()
    const fd = fs.openSync(target,'wx',0o600)
    let identity
    try {
      try {
        identity = fs.fstatSync(fd)
        fs.writeFileSync(fd, body)
        fs.fsyncSync(fd)
      } finally { fs.closeSync(fd) }
      if (read(target) !== body) fail()
      return identity
    } catch (error) {
      if (identity) removeOwned(target,identity)
      throw error
    }
  }
  function replace(before, after, check) {
    const tmp = `${file}.${randomUUID()}.tmp`
    const identity = create(tmp, after)
    try {
      if (check && !equal(check, snapshot())) conflict()
      if (read(tmp) !== after || read(file) !== before) conflict()
      fs.renameSync(tmp,file)
    } catch (error) { removeOwned(tmp,identity); throw error }
  }
  function commit(before, after) {
    guard()
    const lock = path.join(dir,'.main-profile.lock')
    fs.mkdirSync(lock,{mode:0o700})
    try {
      if (!equal(snapshot(),before)) conflict()
      if ((before.patch ?? '') === after) return null
      const backupId = before.patch === null ? null : `cordis.patch.yml.${randomUUID()}.bak`
      if (backupId) create(path.join(dir,backupId),before.patch)
      replace(before.patch,after,before)
      try {
        if (read(file) !== after) conflict()
      } catch (error) {
        // Never undo somebody else's write. Recover only our exact replacement.
        if (read(file) === after) {
          if (before.patch === null) fs.unlinkSync(file)
          else replace(after,before.patch)
        }
        throw error
      }
      return backupId
    } finally { guard(); fs.rmdirSync(lock) }
  }
  return { snapshot, commit }
}

/** The packaged YAML parser is pinned by this plugin, not loaded from the target home. */
export async function prepareMainProfile({mainHome, installAnchor: _anchor}, args) {
  try {
    const { kind, action, name, serverConfig: server, settingConfig: setting } = structuredClone(args)
    if (!['mcp','setting'].includes(kind) || (kind === 'mcp' ? setting : server) !== undefined) unsupported()
    const disk = storage(mainHome, kind), before = disk.snapshot(), raw = before.patch ?? ''
    const state = parse(raw), result = { ok:true, kind, action }
    if (action === 'list') {
      const items = listing(state,kind)
      return { summary:`主界面只读 / Desktop read-only: ${kind}`, write:false, apply:async () => ({ ...result, items }) }
    }
    const home = parse(before.home)
    const plan = kind === 'mcp' ? editMcp(raw,state,home,before.legacy,action,name,server) : editSetting(raw,state,home,action,name,setting)
    const detail = JSON.stringify(plan.detail)
    if (detail.length > 1300 || Buffer.byteLength(plan.result) > 8 * 1024 * 1024) unsupported()
    const warning = kind === 'mcp' ? '可能以主端权限运行程序或连接网络 / May execute code or connect to a network as the desktop user' :
      '合并主端偏好，会影响主界面 / Merge preferences affecting the desktop'
    const summary = `仅主界面 / Desktop only · ${kind} ${action} ${name}\n${warning}\n${detail}\n不改空间、不主动重载 / No space writes or forced reload`
    const items = listing(plan.next,kind), changed = plan.result !== raw
    let used = false
    return { summary, write:true, apply:async () => {
      if (used) conflict()
      used = true
      try {
        const backupId = disk.commit(before,plan.result)
        return { ...result, name, items, changed, needsReload:changed, backupId }
      } catch (error) { sanitized(error) }
    } }
  } catch (error) { sanitized(error) }
}
