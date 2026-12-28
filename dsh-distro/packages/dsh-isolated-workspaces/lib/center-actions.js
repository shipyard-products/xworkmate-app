/**
 * Resource-center operations service (task-63).
 *
 * This is the orchestration layer between the trusted access-control actor and
 * the concrete asset / connector implementations:
 *   - center.apply() is the single persistence point for catalog state/bindings;
 *   - center-assets.js snapshots and materializes independent local copies;
 *   - connector-actions.js writes real official MCP connectors / allowlists;
 *   - model and prompt resources get real target-side access as well
 *     (model allowlist + prompt palette copy, both tracked for safe withdrawal).
 *
 * It never evaluates user-supplied code/commands, never returns raw config or
 * secrets, and compensates state + side effects when an operation fails.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createResourceCenter, normalizeScopeConfig, SCOPED_PROTOCOL_PROOF } from './resource-center.js'
import { resourceId, validKind, isSensitiveText } from './resource-inventory.js'
import { materializeAsset } from './center-assets.js'
import { getPoolPackageEntry } from './pool-store.js'
import {
  attachPoolPluginShared, detachPoolPluginShared,
  copyPoolPluginIndependent, removePoolPluginIndependent,
} from './pool-plugin.js'
import { syncSpaceLocalToolsCopies } from './local-tools-loader.js'
import { syncSpaceSkillsDirectory } from './workspace-skill.js'
import { readSpacePiAiProviders } from './generator.js'
import { policyOf } from './instance-policy.js'

const KINDS = new Set(['plugin', 'mcp', 'skill', 'tool', 'model', 'preset', 'prompt'])
const ASSET_KINDS = new Set(['plugin', 'skill', 'tool', 'preset'])
const MODES = new Set(['shared', 'scoped', 'independent'])
const SPACE_ID = /^[a-z0-9][a-z0-9_-]{1,63}$/
const CONTROL = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
const RESOURCE_KEYS = new Set(['kind', 'name', 'version', 'description', 'visibility', 'enabled', 'modes', 'mcpConfig', 'scopedProtocol'])
function poolConnection(body,actor){
  const c=body.resource?.mcpConfig
  const wantsScoped=body.resource?.scopedProtocol===true
  if(c===undefined){
    if(wantsScoped)fail('invalid-argument','显式请求 scoped 需由大厅确认并提供新的 MCP 配置 / Explicit scoped verification needs a confirmed new MCP definition from the hall')
    return
  }
  const reject=()=>fail('invalid-argument','仅支持确认后的无凭据 MCP 配置 / Confirm a credential-free MCP definition')
  if(!actor.human||!actor.hall||!body.confirmed||body.action!=='publish'||body.id||body.resource.kind!=='mcp'||!plain(c)||!/^[A-Za-z0-9_-]{1,64}$/.test(body.resource.name))reject()
  const looksPrivate=s=>typeof s!=='string'||s.length>4096||/[\r\n\0]|(?:api[-_]?key|token|password|passwd|secret|authorization|cookie|bearer|private.key|sk-[a-z0-9]{10}|gh[pousr]_)/i.test(s)
  if(Object.hasOwn(c,'url')){
    if(Object.keys(c).length!==1||looksPrivate(c.url))reject()
    let u;try{u=new URL(c.url)}catch{reject()}
    if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname))))reject()
    c.transport='streamable-http'
  }else{
    if(Object.keys(c).some(k=>!['command','args'].includes(k))||looksPrivate(c.command)||!c.command.trim()||!Array.isArray(c.args)||c.args.length>64||c.args.some(looksPrivate))reject()
    c.transport='stdio'
  }
  c.serverName=body.resource.name
}
const ACTION_KEYS = Object.freeze({
  publish: new Set(['action', 'id', 'resource', 'confirmed', 'visibility', 'version', 'description', 'modes', 'enabled']),
  visibility: new Set(['action', 'id', 'visibility', 'confirmed']),
  bind: new Set(['action', 'id', 'targetId', 'mode', 'confirmed', 'scopeConfig']),
  unbind: new Set(['action', 'id', 'targetId', 'mode', 'confirmed']),
  enable: new Set(['action', 'id', 'targetId', 'enabled', 'confirmed']),
  source: new Set(['action', 'sourceId', 'id', 'enabled', 'confirmed']),
  remove: new Set(['action', 'id', 'confirmed']),
  test: new Set(['action', 'id', 'targetId']),
  reconnect: new Set(['action', 'id', 'targetId']),
  sync: new Set(['action', 'id', 'targetId', 'mode', 'confirmed']),
})
const WHITELIST_FIELD = Object.freeze({ plugin: 'plugins', skill: 'allowedSkills', tool: 'allowedLocalTools' })

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sha256 = data => createHash('sha256').update(data).digest('hex')
const normalizePromptText = text => text.replace(/\r\n?/g, '\n')

class ActionError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.code = code
    this.extra = plain(extra) ? extra : {}
  }
}
const fail = (code, message, extra) => { throw new ActionError(code, message, extra) }
const safeMessage = error => {
  if (error instanceof ActionError) return error.message
  if (typeof error?.message === 'string' && error.message.length <= 400 &&
      !CONTROL.test(error.message) && !isSensitiveText(error.message) &&
      !/[A-Za-z]:[\\/]|\\\\/.test(error.message)) return error.message
  return '资源操作失败，请核对权限、目标状态或稍后重试 / Resource operation failed; check permissions and target state'
}
const failure = (code, error, extra = {}) => ({ ok: false, code, error, ...extra })
const fromError = (error, fallback = 'operation-failed') => {
  if (error instanceof ActionError) return failure(error.code, error.message, error.extra)
  return failure(fallback, safeMessage(error))
}
const fromCenter = result => {
  if (!plain(result)) return failure('storage-error', '资源中心返回无效 / Invalid resource center response')
  if (result.ok === true) return null
  const out = failure(typeof result.code === 'string' ? result.code : 'operation-failed',
    typeof result.error === 'string' ? result.error : '资源中心操作失败 / Resource center operation failed')
  for (const key of ['modes', 'needsConfirmation', 'bindings']) if (result[key] !== undefined) out[key] = result[key]
  return out
}

function checkString(value, field, { min = 0, max = 240, trim = false, sensitive = true } = {}) {
  if (typeof value !== 'string') fail('invalid-argument', `参数 ${field} 无效 / Invalid field: ${field}`)
  if (trim && value !== value.trim()) fail('invalid-argument', `参数 ${field} 不能含首尾空白 / Field ${field} must be trimmed`)
  if (value.length < min || value.length > max || CONTROL.test(value)) {
    fail('invalid-argument', `参数 ${field} 无效 / Invalid field: ${field}`)
  }
  if (sensitive && isSensitiveText(value)) fail('invalid-argument', `参数 ${field} 含有敏感内容，已拒绝 / Sensitive content rejected in ${field}`)
  return value
}
function checkId(value, field = 'id') {
  if (typeof value !== 'string' || !value || value.length > 1024 || CONTROL.test(value) || /\s/.test(value)) {
    fail('invalid-argument', `参数 ${field} 无效 / Invalid field: ${field}`)
  }
  return value
}
function checkTargetId(value) {
  if (value === 'main') return 'main'
  if (typeof value !== 'string' || !SPACE_ID.test(value) || value === 'pool' || value === 'self') {
    fail('invalid-argument', '目标实例无效 / Invalid target instance')
  }
  return value
}
function checkSourceId(value) {
  if (value === 'main') return 'main'
  if (typeof value !== 'string' || !SPACE_ID.test(value) || value === 'pool') {
    fail('invalid-argument', '来源实例无效 / Invalid source instance')
  }
  return value
}
function checkMode(value) {
  if (typeof value !== 'string' || !MODES.has(value)) {
    fail('invalid-argument', '档位只能是 shared、scoped 或 independent / Mode must be shared, scoped or independent')
  }
  return value
}
function checkEnabled(value) {
  if (typeof value !== 'boolean') fail('invalid-argument', '缺少 enabled 布尔值 / enabled must be a boolean')
  return value
}
function validateBody(body) {
  if (!plain(body)) fail('invalid-argument', '请求无效 / Invalid request')
  const proto = Object.getPrototypeOf(body)
  if (proto !== Object.prototype && proto !== null) fail('invalid-argument', '请求格式无效 / Invalid request')
  const action = body.action
  if (typeof action !== 'string' || !Object.hasOwn(ACTION_KEYS, action)) {
    fail('invalid-action', '不支持的资源中心操作 / Unsupported resource center action')
  }
  let size = 0
  try { size = JSON.stringify(body).length } catch { fail('invalid-argument', '请求无法序列化 / Request is not serializable') }
  if (size > 65536) fail('invalid-argument', '请求过大 / Request too large')
  const allowed = ACTION_KEYS[action]
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) fail('invalid-argument', `不支持的参数 ${String(key).slice(0, 40)} / Unsupported field`)
  }
  for (const key of ['id', 'targetId', 'mode', 'enabled', 'confirmed', 'sourceId', 'visibility']) {
    if (body[key] !== undefined) {
      if (key === 'id') checkId(body.id)
      else if (key === 'targetId') checkTargetId(body.targetId)
      else if (key === 'mode') checkMode(body.mode)
      else if (key === 'enabled') checkEnabled(body.enabled)
      else if (key === 'confirmed' && typeof body.confirmed !== 'boolean') fail('invalid-argument', 'confirmed 必须是布尔值 / confirmed must be boolean')
      else if (key === 'sourceId') checkSourceId(body.sourceId)
      else if (key === 'visibility' && body.visibility !== 'public' && body.visibility !== 'private') {
        fail('invalid-argument', '可见性只能是 public 或 private / Visibility must be public or private')
      }
    }
  }
  if (Object.hasOwn(body, 'scopeConfig') && body.scopeConfig !== undefined) {
    try { normalizeScopeConfig(body.scopeConfig) } catch (error) {
      fail('invalid-argument', error instanceof Error ? error.message : 'scopeConfig 无效 / Invalid scopeConfig')
    }
  }
  if (body.version !== undefined) checkString(body.version, 'version', { max: 60 })
  if (body.description !== undefined) checkString(body.description, 'description', { max: 400 })
  if (body.modes !== undefined) {
    if (!Array.isArray(body.modes) || body.modes.length > 3 || !body.modes.every(m => typeof m === 'string' && MODES.has(m))) {
      fail('invalid-argument', '档位清单无效 / Invalid modes list')
    }
  }
  if (body.resource !== undefined) {
    if (!plain(body.resource)) fail('invalid-argument', '资源元数据无效 / Invalid resource metadata')
    for (const key of Object.keys(body.resource)) {
      if (!RESOURCE_KEYS.has(key)) fail('invalid-argument', '资源元数据含不支持的字段 / Unsupported resource metadata field')
    }
    const r = body.resource
    if (!validKind(r.kind)) fail('invalid-argument', '不支持的资源类型 / Unsupported resource kind')
    checkString(r.name, 'resource.name', { min: 1, max: 200 })
    if (r.version !== undefined) checkString(r.version, 'resource.version', { max: 60 })
    if (r.description !== undefined) checkString(r.description, 'resource.description', { max: 400 })
    if (r.visibility !== undefined && r.visibility !== 'public' && r.visibility !== 'private') {
      fail('invalid-argument', '可见性只能是 public 或 private / Visibility must be public or private')
    }
    if (r.enabled !== undefined && typeof r.enabled !== 'boolean') fail('invalid-argument', 'enabled 必须是布尔值 / enabled must be boolean')
    if (r.scopedProtocol !== undefined) {
      if (typeof r.scopedProtocol !== 'boolean') fail('invalid-argument', 'scopedProtocol 必须是显式布尔值 / scopedProtocol must be an explicit boolean')
      if (r.scopedProtocol === true && r.kind !== 'mcp') fail('invalid-argument', 'scopedProtocol 仅适用于 MCP / scopedProtocol is only valid for MCP resources')
    }
    if (r.modes !== undefined) {
      if (!Array.isArray(r.modes) || r.modes.length > 3 || !r.modes.every(m => typeof m === 'string' && MODES.has(m))) {
        fail('invalid-argument', '档位清单无效 / Invalid modes list')
      }
    }
  }
  return action
}

function normalizeActor(actor) {
  if (!plain(actor) || typeof actor.id !== 'string') return null
  if (actor.id !== 'main' && !SPACE_ID.test(actor.id)) return null
  const out = { id: actor.id, human: false, hall: false, delegated: false }
  for (const key of ['human', 'hall', 'delegated']) {
    if (actor[key] === undefined) continue
    if (typeof actor[key] !== 'boolean') return null
    out[key] = actor[key]
  }
  return out
}

function cleanPublicRow(row) {
  if (!plain(row)) return null
  const out = {}
  for (const key of ['id', 'kind', 'name', 'sourceId', 'version', 'visibility', 'enabled', 'description', 'modes', 'status', 'bindings', 'managedBy', 'devLink', 'lineageSummary', 'secretSummary', 'oauthStatus']) {
    if (row[key] !== undefined) out[key] = row[key]
  }
  return out
}
function cleanConnectorResult(result) {
  if (!plain(result)) return null
  const out = {}
  for (const key of ['ok', 'action', 'rowId', 'targetId', 'sourceId', 'mode', 'enabled', 'changed', 'needsReload', 'effect', 'message', 'code', 'error', 'status', 'name', 'toolCount', 'connected', 'reachable', 'preserved', 'pending', 'awaitingClient', 'autoReload', 'manualReloadRequired']) {
    if (result[key] !== undefined) out[key] = result[key]
  }
  for (const key of ['reconnected', 'manual']) {
    if (Array.isArray(result[key])) out[key] = result[key].filter(x => typeof x === 'string').slice(0, 64)
  }
  if (Array.isArray(result.skipped)) {
    out.skipped = result.skipped.filter(item => plain(item) && typeof item.targetId === 'string' && typeof item.reason === 'string')
      .slice(0, 64).map(item => ({ targetId: item.targetId.slice(0, 128), reason: item.reason.slice(0, 120) }))
  }
  return out
}

// Copy only the connection-state facts a connector layer may report. A
// pending shared client (main app / isolated target) is not an active binding
// effect and must survive the whitelist sanitizer above.
function copyConnectionState(source, out) {
  if (!plain(source) || !plain(out)) return out
  for (const key of ['status', 'connected', 'pending', 'awaitingClient', 'autoReload', 'manualReloadRequired']) {
    if (source[key] !== undefined) out[key] = source[key]
  }
  return out
}

export function createCenterActions(env = {}) {
  const options = plain(env) ? env : {}
  const registry = options.registry || null
  const mainHome = typeof options.mainHome === 'string' && options.mainHome.trim() ? path.resolve(options.mainHome) : ''
  const installAnchor = options.installAnchor || null
  const hostManager = options.hostManager || null
  const center = (options.center && typeof options.center.apply === 'function' && typeof options.center.list === 'function')
    ? options.center
    : (registry && mainHome ? createResourceCenter({ registry, mainHome, installAnchor, hostManager }) : null)
  const connectorEnv = { ...options, registry, mainHome, installAnchor, hostManager, center }
  const effectsFile = mainHome
    ? path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'resource-center-effects.json')
    : ''
  let queue = Promise.resolve()
  let cachedJournal = null

  function getSpace(id) {
    if (!registry || typeof id !== 'string' || id === 'main' || id === 'pool') return null
    try {
      if (typeof registry.get === 'function') return registry.get(id) || null
      if (typeof registry.list === 'function') return (registry.list({ includeArchived: true }) || []).find(r => r && r.id === id) || null
      if (typeof registry.load === 'function') {
        const loaded = registry.load()
        return loaded && plain(loaded.spaces) ? loaded.spaces[id] || null : null
      }
      if (plain(registry.spaces)) return registry.spaces[id] || null
    } catch { /* invalid registry entries are treated as absent */ }
    return null
  }
  function requireSpace(id, allowMain = false) {
    if (allowMain && id === 'main') return { main: true, id: 'main' }
    const rec = getSpace(id)
    if (!rec || rec.archived === true) fail('not-found', '目标空间不存在或已归档 / Target workspace missing or archived')
    return rec
  }
  function updateSpace(id, patch) {
    if (!registry || typeof registry.update !== 'function') fail('unsupported-capability', '当前宿主无法更新空间白名单 / Workspace allowlists cannot be updated by this host')
    try { return registry.update(id, patch) } catch (error) {
      fail('storage-error', '目标空间配置无法保存 / Target workspace configuration could not be saved')
    }
  }
  const spaceHomeOf = id => path.join(mainHome, 'workspaces', id)
  const allRows = () => {
    if (!center) return []
    try { return center.list({ viewerId: 'main', human: true }) || [] } catch { return [] }
  }
  function viewOptions(actor) {
    return { viewerId: actor.id, human: actor.human === true }
  }
  function visibleRows(actor) {
    if (!center) return []
    let rows
    try { rows = center.list(viewOptions(actor)) || [] } catch { return [] }
    if (!Array.isArray(rows)) return []
    if (actor.hall !== true) {
      rows = rows.filter(row => {
        if (!plain(row)) return false
        if (row.sourceId === 'pool') return row.visibility === 'public'
        if (row.sourceId === 'main' || row.sourceId === actor.id) return true
        const rec = getSpace(row.sourceId)
        return !(rec && rec.instancePolicy && rec.instancePolicy.inbound === 'hidden')
      })
    }
    return rows
  }
  function rowVisible(id, actor) {
    return visibleRows(actor).find(row => row.id === id) || null
  }
  function rawRow(id) {
    return allRows().find(row => row.id === id) || null
  }
  function responseRow(id, actor) {
    if (!id) return undefined
    return cleanPublicRow(rowVisible(id, actor))
  }
  function listSpacesFor(actor) {
    let list = []
    try {
      if (registry && typeof registry.list === 'function') list = registry.list({ includeArchived: false }) || []
      else if (registry && typeof registry.load === 'function') {
        const loaded = registry.load()
        list = loaded && plain(loaded.spaces) ? Object.values(loaded.spaces) : []
      } else if (registry && plain(registry.spaces)) list = Object.values(registry.spaces)
    } catch { list = [] }
    const out = []
    const humanViewer = actor && actor.human === true
    for (const rec of Array.isArray(list) ? list : []) {
      if (!plain(rec) || typeof rec.id !== 'string' || !SPACE_ID.test(rec.id) || rec.archived === true) continue
      const item = { id: rec.id, name: typeof rec.name === 'string' && rec.name ? rec.name : rec.id }
      let inbound = 'open'
      try { inbound = policyOf(rec).inbound } catch { inbound = 'open' }
      if (!humanViewer && actor && actor.id !== rec.id && inbound === 'hidden') {
        // Other AIs only see the name and the hidden marker (never layout/mode).
        item.hidden = true
      } else if (rec.isolationMode === 'normal' || rec.isolationMode === 'isolated') {
        item.isolationMode = rec.isolationMode
      }
      out.push(item)
    }
    return out
  }

  // -------------------------------------------------------------------------
  // private sidecar journal for model allowlist / prompt palette additions
  // (bindings themselves always live in resource-center state)

  function blankJournal() { return { version: 1, models: {}, prompts: {}, sourceOff: {}, sources: {} } }
  function readJournal() {
    if (cachedJournal) return cachedJournal
    if (!effectsFile) return blankJournal()
    let st
    try { st = fs.lstatSync(effectsFile, { throwIfNoEntry: false }) } catch { fail('storage-error', '资源操作记录不可读 / Operation ledger is unreadable') }
    if (!st) { cachedJournal = blankJournal(); return cachedJournal }
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 2 * 1024 * 1024) {
      fail('storage-error', '资源操作记录类型异常 / Invalid operation ledger')
    }
    let doc
    try { doc = JSON.parse(fs.readFileSync(effectsFile, 'utf8').replace(/^\uFEFF/, '')) } catch {
      fail('storage-error', '资源操作记录损坏 / Operation ledger is corrupt')
    }
    if (!plain(doc) || doc.version !== 1 || !plain(doc.models) || !plain(doc.prompts)) {
      fail('storage-error', '资源操作记录损坏 / Operation ledger is corrupt')
    }
    if (doc.sourceOff === undefined) doc.sourceOff = {}
    if (!plain(doc.sourceOff)) fail('storage-error', '资源操作记录损坏 / Operation ledger is corrupt')
    if (doc.sources === undefined) doc.sources = {}
    if (!plain(doc.sources)) fail('storage-error', '资源操作记录损坏 / Operation ledger is corrupt')
    cachedJournal = doc
    return cachedJournal
  }
  function saveJournal(journal) {
    if (!effectsFile) fail('storage-error', '缺少操作记录主目录 / Missing operation ledger home')
    const dir = path.dirname(effectsFile)
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const dst = fs.lstatSync(dir, { throwIfNoEntry: false })
      if (!dst || !dst.isDirectory() || dst.isSymbolicLink()) fail('storage-error', '资源操作记录目录异常 / Invalid operation ledger directory')
    } catch (error) {
      if (error instanceof ActionError) throw error
      fail('storage-error', '资源操作记录无法保存 / Operation ledger could not be saved')
    }
    const text = `${JSON.stringify(journal, null, 2)}\n`
    const temp = `${effectsFile}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`
    let fd
    try {
      fd = fs.openSync(temp, 'wx', 0o600)
      fs.writeFileSync(fd, text, 'utf8')
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = undefined
      fs.renameSync(temp, effectsFile)
    } catch {
      if (fd !== undefined) { try { fs.closeSync(fd) } catch {} }
      try { fs.unlinkSync(temp) } catch {}
      cachedJournal = null
      fail('storage-error', '资源操作记录无法保存 / Operation ledger could not be saved')
    }
    cachedJournal = journal
  }
  const journalKey = (rowId, targetId) => `${rowId}\u0000${targetId}`

  // -------------------------------------------------------------------------
  // model allowlist side effects

  function modelBindEffect(row, targetId, journal) {
    const rec = requireSpace(targetId)
    const key = journalKey(row.id, targetId)
    if (!plain(journal.models[key])) journal.models[key] = {}
    const record = journal.models[key]
    const allowed = Array.isArray(rec.models?.allowed) ? rec.models.allowed.slice() : []
    record.targetId = targetId
    record.model = row.name
    let changed = false
    if (allowed.length === 0) {
      record.added = false
      record.present = true
    } else if (allowed.includes(row.name)) {
      record.added = false
      record.present = true
    } else {
      const next = [...allowed, row.name]
      updateSpace(targetId, { models: { allowed: next } })
      record.added = true
      record.present = true
      try { saveJournal(journal) } catch (error) {
        record.added = false
        record.present = false
        try { updateSpace(targetId, { models: { allowed } }) } catch {}
        throw error
      }
      changed = true
      return { changed, needsReload: true, row: null }
    }
    try { saveJournal(journal) } catch (error) { throw error }
    return { changed, needsReload: false }
  }

  function otherModelRecords(journal, key, targetId, model) {
    return Object.entries(journal.models).filter(([k, rec]) =>
      k !== key && plain(rec) && rec.targetId === targetId && rec.model === model && rec.present === true)
  }

  function modelRemoveEffect(key, journal, deleteRecord) {
    const record = journal.models[key]
    if (!plain(record)) return { changed: false, needsReload: false }
    let changed = false
    if (record.present === true && record.added === true) {
      const others = otherModelRecords(journal, key, record.targetId, record.model)
      if (others.length > 0) {
        // Transfer ownership so the last bound row withdraws what the first added.
        if (others[0][1].added !== true) others[0][1].added = true
        record.added = false
      } else {
        const rec = getSpace(record.targetId)
        if (rec) {
          const allowed = Array.isArray(rec.models?.allowed) ? rec.models.allowed.slice() : []
          if (allowed.length > 0 && allowed.includes(record.model)) {
            const next = allowed.filter(m => m !== record.model)
            updateSpace(record.targetId, { models: { allowed: next } })
            changed = true
            record.added = false
            try { saveJournal(journal) } catch (error) {
              try { updateSpace(record.targetId, { models: { allowed } }) } catch {}
              throw error
            }
          }
        }
      }
    }
    record.present = false
    record.added = false
    if (deleteRecord) delete journal.models[key]
    saveJournal(journal)
    return { changed, needsReload: changed }
  }

  function modelProviderConfigured(targetId, rec, provider) {
    if (!rec || rec.main) return false
    const custom = Array.isArray(rec.models?.customProviders) ? rec.models.customProviders : []
    if (custom.some(p => plain(p) && p.id === provider)) return true
    const scoped = Array.isArray(rec.models?.spaceCustomProviders) ? rec.models.spaceCustomProviders : []
    if (scoped.includes(provider)) return true
    const allowed = Array.isArray(rec.models?.allowed) ? rec.models.allowed : []
    if (allowed.some(m => typeof m === 'string' && m.startsWith(`${provider}/`))) return true
    try {
      const { providers } = readSpacePiAiProviders(spaceHomeOf(targetId), installAnchor)
      if (plain(providers) && Object.hasOwn(providers, provider)) return true
    } catch { /* unreadable target profile is reported as missing provider */ }
    return false
  }

  // -------------------------------------------------------------------------
  // prompt palette side effects (copy into target palette with ownership journal)

  function promptCandidates(root) {
    return [
      path.join(root, 'plugin-data', 'dsh-prompt-palette', 'prompts.json'),
      path.join(root, 'plugin-data', 'dsh-session-hub', 'prompts', 'prompts.json'),
    ]
  }
  function readPromptDoc(file) {
    let st
    try { st = fs.lstatSync(file, { throwIfNoEntry: false }) } catch { fail('storage-error', '提示词文件不可读 / Prompt store is unreadable') }
    if (!st) return null
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 4 * 1024 * 1024) {
      fail('storage-error', '提示词文件类型异常 / Invalid prompt store file')
    }
    let doc
    try { doc = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch { fail('storage-error', '提示词文件损坏 / Prompt store is corrupt') }
    if (!plain(doc) || !Array.isArray(doc.items)) fail('storage-error', '提示词文件损坏 / Prompt store is corrupt')
    return doc
  }
  function promptSafeName(value, max = 120) {
    if (typeof value !== 'string') return ''
    const s = value.trim()
    if (!s || s.length > max || s === '.' || s === '..' || CONTROL.test(s)) return ''
    if (s.includes('\\') || s.startsWith('/') || s.includes('..') || isSensitiveText(s)) return ''
    return s
  }
  function promptNameFor(item, index, seen) {
    const rawId = item.n ?? item.id ?? index + 1
    const idText = (typeof rawId === 'string' || typeof rawId === 'number') ? String(rawId) : String(index + 1)
    const title = typeof item.name === 'string' ? item.name : (typeof item.title === 'string' ? item.title : '')
    let name = promptSafeName(title, 120) || `prompt-${idText.replace(/[^\w.-]/g, '').slice(0, 40) || index + 1}`
    if (!name) name = `prompt-${index + 1}`
    if (seen.has(name)) name = `${name}-${index + 1}`
    seen.add(name)
    return name
  }
  function findPromptInRoot(root, name) {
    for (const file of promptCandidates(root)) {
      const doc = readPromptDoc(file)
      if (!doc) continue
      const seen = new Set()
      for (let i = 0; i < doc.items.length; i++) {
        const item = doc.items[i]
        if (!plain(item)) continue
        const itemName = promptNameFor(item, i, seen)
        if (itemName === name) return { file, doc, index: i, item }
      }
      // Inventory uses the first valid store it finds.
      return null
    }
    return null
  }
  function validatePromptText(text) {
    if (typeof text !== 'string' || !text || text.length > 20000 || text.includes('\0')) {
      fail('unsupported-capability', '提示词正文为空、过长或格式无效 / Prompt text is empty, too long or invalid')
    }
    if (isSensitiveText(text)) fail('invalid-argument', '提示词正文疑似包含凭据或私钥，已拒绝接入 / Prompt text appears to contain credentials or private paths')
    return text
  }
  function resolvePromptForRow(row) {
    if (row.sourceId === 'pool') {
      let entry = null
      try { entry = center.internal?.getPoolEntry?.(row.id) || null } catch { entry = null }
      const text = entry?.payload?.prompt?.text
      if (typeof text !== 'string') fail('unavailable', '公共池条目缺少提示词正文快照，请从来源重新发布 / Pool prompt has no text snapshot; publish it again from its source')
      return { name: row.name, text: validatePromptText(text) }
    }
    const root = row.sourceId === 'main' ? mainHome : spaceHomeOf(row.sourceId)
    const found = findPromptInRoot(root, row.name)
    if (!found) fail('unavailable', '找不到来源提示词正文 / Source prompt text could not be found')
    return { name: row.name, text: validatePromptText(found.item.text) }
  }
  function targetRoot(targetId) {
    if (targetId === 'main') return mainHome
    requireSpace(targetId)
    return spaceHomeOf(targetId)
  }
  function promptTargetStore(targetId) {
    const root = targetRoot(targetId)
    for (const file of promptCandidates(root)) {
      const doc = readPromptDoc(file)
      if (doc) return { file, doc }
    }
    return { file: promptCandidates(root)[0], doc: null }
  }
  function ensurePromptDir(file) {
    const dir = path.dirname(file)
    const root = mainHome
    const rel = path.relative(root, dir)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) fail('storage-error', '提示词目录无效 / Invalid prompt directory')
    let current = root
    for (const part of rel.split(path.sep)) {
      current = path.join(current, part)
      let st
      try { st = fs.lstatSync(current, { throwIfNoEntry: false }) } catch { fail('storage-error', '提示词目录不可用 / Prompt directory is unavailable') }
      if (!st) {
        try { fs.mkdirSync(current, { mode: 0o700 }) } catch { fail('storage-error', '提示词目录无法创建 / Prompt directory could not be created') }
        continue
      }
      if (!st.isDirectory() || st.isSymbolicLink()) fail('storage-error', '提示词目录含链接或类型异常 / Unsafe prompt directory')
    }
  }
  function writePromptDoc(file, doc) {
    ensurePromptDir(file)
    const beforeExists = (() => { try { return fs.lstatSync(file, { throwIfNoEntry: false }) } catch { return null } })()
    if (beforeExists && (!beforeExists.isFile() || beforeExists.isSymbolicLink() || beforeExists.nlink !== 1)) {
      fail('storage-error', '提示词文件类型异常 / Invalid prompt store file')
    }
    const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`
    let fd
    try {
      fd = fs.openSync(temp, 'wx', 0o600)
      fs.writeFileSync(fd, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = undefined
      fs.renameSync(temp, file)
    } catch {
      if (fd !== undefined) { try { fs.closeSync(fd) } catch {} }
      try { fs.unlinkSync(temp) } catch {}
      fail('storage-error', '提示词文件无法保存 / Prompt store could not be saved')
    }
  }
  function otherPromptRecords(journal, key, targetId, file, n, textHash) {
    return Object.entries(journal.prompts).filter(([k, rec]) =>
      k !== key && plain(rec) && rec.present === true && rec.targetId === targetId &&
      rec.file === file && rec.n === n && rec.textHash === textHash)
  }
  function promptBindEffect(ctx, journal) {
    const { row, targetId, prompt } = ctx
    const key = journalKey(row.id, targetId)
    const { file, doc } = promptTargetStore(targetId)
    const textHash = sha256(normalizePromptText(prompt.text))
    if (doc) {
      const existing = doc.items.find(it => plain(it) && typeof it.text === 'string' &&
        normalizePromptText(it.text) === normalizePromptText(prompt.text) && Number.isSafeInteger(it.n) && it.n > 0)
      if (existing) {
        journal.prompts[key] = { targetId, file, n: existing.n, textHash, added: false, present: true }
        saveJournal(journal)
        return { changed: false, needsReload: false }
      }
    }
    const base = doc || { version: 1, items: [] }
    const items = Array.isArray(base.items) ? base.items.slice() : []
    let maxN = 0
    for (const it of items) if (plain(it) && Number.isSafeInteger(it.n) && it.n > maxN) maxN = it.n
    const n = Math.max(maxN + 1, Number.isSafeInteger(base.nextId) && base.nextId > 0 ? base.nextId : 1)
    const now = new Date().toISOString()
    const item = { n, name: prompt.name, text: prompt.text, createdAt: now, updatedAt: now }
    const next = { ...base, version: 1, nextId: n + 1, items: [...items, item] }
    writePromptDoc(file, next)
    journal.prompts[key] = { targetId, file, n, textHash, added: true, present: true }
    try { saveJournal(journal) } catch (error) {
      try {
        if (doc) writePromptDoc(file, doc)
        else fs.unlinkSync(file)
      } catch {}
      throw error
    }
    return { changed: true, needsReload: true }
  }
  function promptRemoveEffect(key, journal, deleteRecord) {
    const record = journal.prompts[key]
    if (!plain(record)) return { changed: false, needsReload: false }
    let changed = false
    if (record.present === true && record.added === true) {
      const others = otherPromptRecords(journal, key, record.targetId, record.file, record.n, record.textHash)
      if (others.length > 0) {
        if (others[0][1].added !== true) others[0][1].added = true
        record.added = false
      } else {
        const doc = readPromptDoc(record.file)
        if (doc) {
          const idx = doc.items.findIndex(it => plain(it) && it.n === record.n &&
            typeof it.text === 'string' && sha256(normalizePromptText(it.text)) === record.textHash)
          if (idx >= 0) {
            const before = doc
            const next = { ...doc, items: doc.items.filter((_, i) => i !== idx) }
            writePromptDoc(record.file, next)
            changed = true
            record.added = false
            try { saveJournal(journal) } catch (error) {
              try { writePromptDoc(record.file, before) } catch {}
              throw error
            }
          }
        }
      }
    }
    record.present = false
    record.added = false
    if (deleteRecord) delete journal.prompts[key]
    saveJournal(journal)
    return { changed, needsReload: changed }
  }

  // -------------------------------------------------------------------------
  // shared whitelist / independent copy side effects

  async function ensureAssetSnapshot(row) {
    if (row.sourceId === 'pool') return null
    try {
      return await materializeAsset({ registry, mainHome, installAnchor, row, action: 'snapshot' })
    } catch (error) {
      fail('asset-error', safeMessage(error))
    }
  }
  function independentAvailable(row, targetId, mode) {
    if (!ASSET_KINDS.has(row.kind)) return
    if (targetId === 'main') {
      fail('unsupported-capability', '主端不创建独立副本；请将资源发布到公共池后由主端按共享方式接入 MCP，或在主端直接安装 / Main does not create independent copies')
    }
    requireSpace(targetId)
    if (mode !== 'independent') return
    // Source row must still be accessible; pool entries use the already stored snapshot.
    if (row.sourceId !== 'pool') {
      const rec = getSpace(row.sourceId)
      if (rec && rec.archived) fail('unavailable', '来源空间已归档，不能快照 / Source workspace is archived')
    }
  }
  function checkSharedWhitelistSupport(row, targetId) {
    if (targetId === 'main') {
      fail('unsupported-capability', `主端不支持该资源类型的共享绑定 / Main does not support shared binding for ${row.kind}`)
    }
    requireSpace(targetId)
    if (row.sourceId !== 'main') {
      fail('unsupported-capability', '跨空间资源不能直接共享运行；请由来源发布到公共池并以 independent 独立副本接入 / Cross-workspace resources cannot share runtime directly; publish to the pool and attach an independent copy')
    }
    const field = WHITELIST_FIELD[row.kind]
    if (!field) fail('unsupported-capability', '该资源类型不支持白名单共享 / This resource kind has no shared allowlist')
  }
  function isPoolStorePlugin(row) {
    return row?.kind === 'plugin' && row?.sourceId === 'pool' && Boolean(mainHome && getPoolPackageEntry(mainHome, row.id))
  }
  function checkEffectCapability(row, targetId, mode) {
    requireSpace(targetId, targetId === 'main')
    switch (row.kind) {
      case 'plugin':
        if (isPoolStorePlugin(row)) {
          if (targetId === 'main') fail('unsupported-capability', '主端不挂载公共池插件，请按主端官方路径安装 / Main does not mount pool plugins')
          requireSpace(targetId)
          break
        }
        if (mode === 'shared' || mode === 'scoped') checkSharedWhitelistSupport(row, targetId)
        else independentAvailable(row, targetId, mode)
        break
      case 'tool':
        if (mode === 'shared' || mode === 'scoped') checkSharedWhitelistSupport(row, targetId)
        else independentAvailable(row, targetId, mode)
        break
      case 'skill':
        if (mode === 'shared') checkSharedWhitelistSupport(row, targetId)
        else independentAvailable(row, targetId, mode)
        break
      case 'preset':
        if (mode !== 'independent') {
          fail('unsupported-capability', '预设仅支持 independent 独立副本接入；共享或同步配置请使用配置同步 / Presets support only independent copies; use config sync for shared settings')
        }
        independentAvailable(row, targetId, mode)
        break
      case 'model':
        if (targetId === 'main') fail('unsupported-capability', '主端模型白名单由主端官方设置维护，不能通过资源中心代写 / Main model allowlist is managed by official settings')
        requireSpace(targetId)
        break
      case 'prompt':
        if (mode !== 'shared' && mode !== 'independent') fail('invalid-argument', '提示词方案仅支持 shared 或 independent / Prompts support only shared or independent')
        requireSpace(targetId, true)
        break
      default:
        fail('unsupported-capability', '该资源类型不能通过此处接入 / This resource kind cannot be attached here')
    }
  }
  function reconcileWhitelist(kind, name, targetId) {
    const field = WHITELIST_FIELD[kind]
    const rec = requireSpace(targetId)
    const rows = allRows()
    const active = rows.some(r => r.kind === kind && r.name === name && r.enabled === true &&
      Array.isArray(r.bindings) && r.bindings.some(b => b.spaceId === targetId && b.enabled === true && b.status === 'active' &&
        (b.mode === 'shared' || (b.mode === 'scoped' && (kind === 'plugin' || kind === 'tool')))))
    const current = Array.isArray(rec[field]) ? rec[field].slice() : []
    const has = current.includes(name)
    if (active === has) return { changed: false, needsReload: false }
    const next = active ? [...current, name] : current.filter(x => x !== name)
    const updated = updateSpace(targetId, { [field]: next })
    try {
      if (kind === 'skill') {
        syncSpaceSkillsDirectory({ mainHome, spaceHome: spaceHomeOf(targetId), space: updated || { ...rec, [field]: next } })
      } else if (kind === 'tool' && rec.isolationMode === 'isolated' && rec.isolationOptions?.physicalCopyAssets !== false) {
        syncSpaceLocalToolsCopies({ mainHome, spaceHome: spaceHomeOf(targetId), allowedLocalTools: next })
      }
    } catch (error) {
      try { updateSpace(targetId, { [field]: current }) } catch {}
      try {
        if (kind === 'skill') syncSpaceSkillsDirectory({ mainHome, spaceHome: spaceHomeOf(targetId), space: rec })
      } catch {}
      fail('storage-error', '目标实例资源目录同步失败，已还原白名单 / Target resource directory sync failed; allowlist restored')
    }
    return { changed: true, needsReload: true }
  }
  async function applyIndependent(row, targetId, snapshot) {
    const ref = { id: resourceId('pool', row.kind, row.name), kind: row.kind, name: row.name, sourceId: 'pool' }
    const release = row.sourceId==='pool' ? center.internal?.getPoolEntry?.(row.id) : snapshot
    if (!release?.digest) fail('asset-error','没有可核对的发行快照 / Verified release snapshot required')
    ref.digest = release.digest
    try {
      return await materializeAsset({ registry, mainHome, installAnchor, row: ref, targetId, action: 'install' })
    } catch (error) {
      fail('asset-error', safeMessage(error))
    }
  }
  async function removeIndependent(row, targetId) {
    if (targetId === 'main') return { ok: true, removed: false, absent: true, needsReload: false }
    const ref = { id: resourceId('pool', row.kind, row.name), kind: row.kind, name: row.name, sourceId: 'pool' }
    try {
      return await materializeAsset({ registry, mainHome, installAnchor, row: ref, targetId, action: 'remove' })
    } catch (error) {
      fail('asset-error', safeMessage(error))
    }
  }

  async function prepareEffect(row, targetId, mode, journal) {
    checkEffectCapability(row, targetId, mode)
    const ctx = { row, targetId, mode, journal }
    if (ASSET_KINDS.has(row.kind) && mode === 'independent' && row.sourceId !== 'pool') {
      ctx.snapshot = await ensureAssetSnapshot(row)
    }
    if (row.kind === 'prompt') ctx.prompt = resolvePromptForRow(row)
    if (row.kind === 'model') ctx.target = requireSpace(targetId)
    return ctx
  }
  function describeDegradation(row, targetId, mode) {
    const notes = []
    let providerInfo = null
    let actualMode = mode
    let verified = true
    let degraded = false
    const rec = getSpace(targetId)
    const isolatedTarget = !!(rec && rec.isolationMode === 'isolated')
    if (ASSET_KINDS.has(row.kind)) {
      if (mode === 'independent') {
        actualMode = isolatedTarget ? 'independent-copy-isolated' : 'independent-copy'
      } else if (row.kind === 'plugin' || row.kind === 'tool' || row.kind === 'skill') {
        // None of these mechanisms is the same process with per-caller config
        // and identity (tier 2), nor do they share the source process (tier 1).
        verified = false
        degraded = true
        if (isolatedTarget) {
          actualMode = 'isolated-own-runtime'
          notes.push('隔离目标由实例自己的运行副本/目录承载，不共用来源进程、配置或数据；未验证为第一档完全共享或第二档同进程隔离 / The isolated target uses its own runtime copy/directory; not verified as tier-1 full sharing or tier-2 same-process isolation')
        } else if (mode === 'scoped') {
          actualMode = 'target-instance-whitelist'
          notes.push('scoped 未验证为第二档同进程隔离；仅按兼容路径写入目标实例白名单，由目标实例自己的进程加载且未复制来源配置 / scoped is not verified as tier-2 same-process isolation; this compatibility path only writes the target-instance allowlist, loaded by the target instance process')
        } else {
          actualMode = 'target-instance-whitelist'
          notes.push('实际为兼容路径：写入目标实例白名单并由目标实例自己的进程加载（独立进程与配置），未验证为第一档完全共享，也不是第二档同进程隔离 / Compatibility path only: target-instance allowlist loaded by the target process; not verified as tier-1 full sharing or tier-2 same-process isolation')
        }
      } else {
        actualMode = 'independent-copy'
      }
    } else if (row.kind === 'model') {
      const provider = row.name.includes('/') ? row.name.slice(0, row.name.indexOf('/')) : row.name
      const configured = modelProviderConfigured(targetId, rec, provider)
      actualMode = 'target-allowlist-only'
      verified = false
      degraded = true
      notes.push('实际仅接入目标模型白名单（非第一/二档共享进程或身份）；不复制账号、凭据或提供商路由，实际调用还取决于目标自己的模型配置与权限守卫 / Only added to the target model allowlist; credentials and provider routing are not copied')
      if (!configured) notes.push(`目标尚未配置提供商 ${provider}，需在目标自行配置提供商/凭据后才能实际调用 / Provider ${provider} is not configured in the target yet`)
      providerInfo = { configured, provider }
    }
    if (row.kind === 'prompt') {
      actualMode = 'prompt-copy'
      verified = false
      degraded = true
      notes.push('提示词方案以目标提示词库副本接入（不共享同一提示词存储，非第一/二档）；不复制会话历史或凭据 / Prompt is attached as a copy in the target prompt palette (not shared storage); no history or credentials are copied')
    }
    return { notes, providerInfo, actualMode, verified, degraded }
  }
  async function applyPrepared(ctx) {
    const { row, targetId, mode, journal } = ctx
    let result
    if (isPoolStorePlugin(row)) {
      const rec = requireSpace(targetId)
      const forcePhysical = mode === 'independent' || rec.isolationMode === 'isolated'
      const installed = forcePhysical
        ? await copyPoolPluginIndependent({ mainHome, spaceId: targetId, installAnchor, poolId: row.id, name: row.name })
        : await attachPoolPluginShared({ mainHome, spaceId: targetId, installAnchor, poolId: row.id, name: row.name })
      return {
        changed: installed.changed !== false,
        needsReload: installed.needsReload === true,
        requestedMode: mode,
        actualMode: forcePhysical ? 'pool-plugin-independent-copy' : 'pool-plugin-shared-link',
        verified: true,
        message: forcePhysical
          ? '已从公共池物理复制独立插件副本到目标空间 / Copied independent pool plugin to target workspace'
          : '已以只读联接挂载公共池插件（代码共享、配置与业务数据按空间独立） / Mounted pool plugin via read-only link',
      }
    }
    if (ASSET_KINDS.has(row.kind)) {
      if (mode === 'independent') {
        const installed = await applyIndependent(row, targetId, ctx.snapshot)
        result = { changed: installed.changed !== false, needsReload: installed.needsReload === true || installed.alreadyInstalled === true }
        if (installed.alreadyInstalled === true) result.changed = false
      } else {
        result = reconcileWhitelist(row.kind, row.name, targetId)
      }
    } else if (row.kind === 'model') {
      result = modelBindEffect(row, targetId, journal)
    } else if (row.kind === 'prompt') {
      result = promptBindEffect(ctx, journal)
    } else {
      fail('unsupported-capability', '该资源类型不能通过此处接入 / This resource kind cannot be attached here')
    }
    const { notes, providerInfo, actualMode, verified, degraded } = describeDegradation(row, targetId, mode)
    if (row.kind === 'model' && providerInfo) {
      if (!providerInfo.configured) result.degraded = true
      result.providerConfigured = providerInfo.configured
      result.provider = providerInfo.provider
    }
    if (degraded) result.degraded = true
    result.requestedMode = mode
    result.actualMode = actualMode
    result.verified = verified
    if (notes.length) { result.message = notes.join(' '); result.warnings = notes }
    return result
  }
  async function removeEffect(row, targetId, mode, journal, deleteRecord) {
    if (isPoolStorePlugin(row)) {
      if (targetId === 'main') return { changed: false, needsReload: false }
      const rec = getSpace(targetId)
      const forcePhysical = mode === 'independent' || rec?.isolationMode === 'isolated'
      const removed = forcePhysical
        ? await removePoolPluginIndependent({ mainHome, spaceId: targetId, installAnchor, name: row.name })
        : await detachPoolPluginShared({ mainHome, spaceId: targetId, installAnchor, name: row.name })
      return { changed: removed.removed === true, needsReload: removed.needsReload === true }
    }
    if (ASSET_KINDS.has(row.kind)) {
      if (mode === 'independent') {
        const removed = await removeIndependent(row, targetId)
        return { changed: removed.removed !== false && removed.absent !== true, needsReload: removed.needsReload === true }
      }
      if (WHITELIST_FIELD[row.kind]) return reconcileWhitelist(row.kind, row.name, targetId)
      return { changed: false, needsReload: false }
    }
    if (row.kind === 'model') return modelRemoveEffect(journalKey(row.id, targetId), journal, deleteRecord)
    if (row.kind === 'prompt') return promptRemoveEffect(journalKey(row.id, targetId), journal, deleteRecord)
    return { changed: false, needsReload: false }
  }

  // -------------------------------------------------------------------------
  // connector bridge (real implementation lives in ./connector-actions.js)

  async function callConnector(input) {
    let result
    try {
      if (typeof options.connectorAction === 'function') result = await options.connectorAction(connectorEnv, input)
      else {
        const mod = await import('./connector-actions.js')
        if (typeof mod.connectorAction !== 'function') fail('unavailable', '连接器操作模块不可用 / Connector actions module is unavailable')
        result = await mod.connectorAction(connectorEnv, input)
      }
    } catch (error) {
      if (error instanceof ActionError) throw error
      fail('connector-error', safeMessage(error))
    }
    if (!plain(result)) fail('connector-error', '连接器未返回有效结果 / Connector returned no valid result')
    return cleanConnectorResult(result)
  }
  async function callScopedProbe(name, config) {
    let result
    try {
      if (typeof options.probeScopedProtocol === 'function') {
        result = await options.probeScopedProtocol(connectorEnv, name, config)
      } else {
        const mod = await import('./connector-actions.js')
        if (typeof mod.probeScopedProtocol !== 'function') fail('unavailable', '连接器能力核验模块不可用 / Connector capability probe is unavailable')
        result = await mod.probeScopedProtocol(connectorEnv, name, config)
      }
    } catch (error) {
      if (error instanceof ActionError) throw error
      fail('connector-error', '无法连接 MCP 服务核验 scoped 声明 / Could not connect to verify the scoped declaration')
    }
    if (!plain(result)) fail('connector-error', 'MCP 能力核验未返回有效结果 / Scoped capability probe returned no valid result')
    return result
  }
  function connectorFailure(result, fallback = 'connector-error') {
    if (plain(result) && result.ok === true) return null
    if (!plain(result)) return failure(fallback, '连接器操作失败 / Connector operation failed')
    return failure(typeof result.code === 'string' ? result.code : fallback,
      typeof result.error === 'string' && result.error ? result.error : '连接器操作失败 / Connector operation failed')
  }
  function findBinding(row, targetId) {
    if (!row || !Array.isArray(row.bindings)) return null
    return row.bindings.find(b => plain(b) && b.spaceId === targetId) || null
  }
  function restoreBindingState(id, targetId, previous, scopeConfig) {
    try {
      if (previous && typeof previous.mode === 'string' && MODES.has(previous.mode)) {
        const bind = center.apply({
          action: 'bind', id, targetId, mode: previous.mode, confirmed: true,
          ...(previous.mode === 'scoped' && plain(scopeConfig) ? { scopeConfig } : {}),
        })
        if (!bind || bind.ok !== true) return false
        if (previous.enabled === false) {
          const off = center.apply({ action: 'enable', id, targetId, enabled: false })
          if (!off || off.ok !== true) return false
        }
        return true
      }
      const removed = center.apply({ action: 'unbind', id, targetId })
      return !!(removed && (removed.ok === true || removed.code === 'not-found'))
    } catch { return false }
  }
  function rememberedScopeConfig(id, targetId, previous) {
    if (previous?.mode !== 'scoped') return undefined
    try {
      const decision = center?.internal?.bindingDecision?.({ id, spaceId: targetId })
      if (decision?.ok === true && decision.mode === 'scoped' && plain(decision.scopeConfig)) return decision.scopeConfig
    } catch { /* absence is restored without optional config */ }
    return undefined
  }
  async function restorePreviousEffect(row, targetId, previous, journal, previousScopeConfig) {
    const scopeConfig = previous?.mode === 'scoped'
      ? (plain(previousScopeConfig) ? previousScopeConfig : rememberedScopeConfig(row.id, targetId, previous))
      : undefined
    const restoredState = restoreBindingState(row.id, targetId, previous, scopeConfig)
    if (!restoredState) return false
    if (!previous || previous.enabled === false) return true
    if (row.kind === 'mcp') {
      try {
        const fresh = rawRow(row.id) || row
        const res = await callConnector({ action: 'bind', row: fresh, targetId, mode: previous.mode, confirmed: true })
        return !connectorFailure(res)
      } catch { return false }
    }
    try {
      const ctx = await prepareEffect(row, targetId, previous.mode, journal)
      const result = await applyPrepared(ctx)
      return !!result
    } catch { return false }
  }

  // -------------------------------------------------------------------------
  // permissions

  function fullAuthority(actor) {
    // hall marks trusted management authority, human marks an actual person.
    // An AI session granted hall (main assistant or a manage-tier workspace)
    // must not inherit the human hall's unrestricted authority.
    return actor.hall === true && actor.human === true && actor.delegated !== true
  }
  const PRIVATE_TEXT = '私有资源对其他调用者仅显示摘要，不能测试、调用、发布或修改 / Private resources are summary-only to other callers and cannot be tested, invoked, published or modified'
  function outboundTierOf(actor) {
    if (actor.id === 'main') return 'manage'
    const rec = getSpace(actor.id)
    if (!rec) return 'self'
    try {
      const tier = policyOf(rec).outbound
      return tier === 'collab' || tier === 'manage' ? tier : 'self'
    } catch { return 'self' }
  }
  function inboundOfSpace(id) {
    if (id === 'main' || id === 'pool') return 'open'
    const rec = getSpace(id)
    if (!rec || rec.archived === true) return 'hidden'
    try { return policyOf(rec).inbound } catch { return 'hidden' }
  }
  function assertAiTarget(actor, targetId, tier) {
    if (targetId === undefined) return
    if (targetId === actor.id) return
    if (targetId === 'main') {
      // A workspace AI cannot write the main-app target directly; main's own
      // assistant (actor.id === 'main') already returned above.
      fail('forbidden', '空间 AI 不能直接修改主端目标 / A workspace AI cannot modify the main-app target directly')
    }
    if (tier !== 'manage') {
      fail('forbidden', '当前对外档位不能为其他空间调整接入 / This outbound tier cannot attach or adjust resources for another workspace')
    }
    const inbound = inboundOfSpace(targetId)
    if (inbound === 'hidden' || inbound === 'protected') {
      fail('forbidden', '目标空间受保护或隐身，外部 AI 不能修改 / Target workspace is protected or hidden from external AI changes')
    }
  }
  function assertAiSource(actor, sourceId) {
    if (!sourceId || sourceId === 'main' || sourceId === 'pool' || sourceId === actor.id) return
    const inbound = inboundOfSpace(sourceId)
    if (inbound === 'protected' || inbound === 'hidden') {
      fail('forbidden', '不能修改受保护或隐身的来源 / Protected or hidden sources cannot be modified by another AI')
    }
  }
  function assertAiPermission(actor, action, row, body) {
    const tier = outboundTierOf(actor)
    const own = !!row && row.sourceId === actor.id
    if (row && row.visibility === 'private' && !own) {
      // Summary visibility only: never test/invoke/publish/write someone
      // else's private resource (including the main assistant).
      fail('forbidden', PRIVATE_TEXT)
    }
    if (row && action !== 'test') assertAiSource(actor, row.sourceId)
    switch (action) {
      case 'bind': {
        if (row && row.visibility !== 'public') {
          fail('forbidden', '私有资源不能绑定给其他目标，请先公开 / Private resources cannot be bound; make it public first')
        }
        assertAiTarget(actor, body.targetId, tier)
        if (tier === 'self' && body.targetId !== actor.id) {
          fail('forbidden', '仅自己档位只能把资源引入当前空间 / The self-only tier may only attach resources to its own workspace')
        }
        if (tier === 'collab' && body.targetId !== actor.id) {
          fail('forbidden', '协作档只能把资源引入当前空间；为其他空间调整接入需要管理档位 / The collaboration tier may only attach resources to its own workspace; cross-workspace changes need the manage tier')
        }
        return
      }
      case 'unbind': {
        assertAiTarget(actor, body.targetId, tier)
        if (tier !== 'manage' && body.targetId !== actor.id) {
          fail('forbidden', '只能解除当前空间自己的接入 / Only attachments of your own workspace can be removed at this tier')
        }
        return
      }
      case 'enable': {
        if (body.targetId !== undefined) {
          assertAiTarget(actor, body.targetId, tier)
          if (tier !== 'manage' && body.targetId !== actor.id) {
            fail('forbidden', '只能调整当前空间自己的接入 / Only attachments of your own workspace can be toggled at this tier')
          }
          return
        }
        if (!row) fail('not-found', '找不到资源 / Resource not found')
        if (own) {
          if (tier === 'self' && row.visibility === 'public') {
            fail('forbidden', '仅自己档位 AI 不能启停已公开资源 / The self-only tier cannot toggle a published resource')
          }
          return
        }
        if (tier === 'self') {
          fail('forbidden', '仅自己档位 AI 只能引入资源，不能变更公共服务 / The self-only tier cannot change public services')
        }
        if (row.visibility !== 'public') fail('forbidden', PRIVATE_TEXT)
        return
      }
      case 'source': {
        if (row) {
          if (own) {
            if (tier === 'self' && row.visibility === 'public') {
              fail('forbidden', '仅自己档位 AI 不能启停已公开资源 / The self-only tier cannot toggle a published resource')
            }
            return
          }
          if (tier === 'self') {
            fail('forbidden', '仅自己档位 AI 只能引入资源，不能变更公共服务 / The self-only tier cannot change public services')
          }
          if (row.visibility !== 'public') fail('forbidden', PRIVATE_TEXT)
          return
        }
        const sourceId = body.sourceId
        if (tier === 'self') {
          fail('forbidden', '仅自己档位 AI 不能启停来源级开关 / The self-only tier cannot toggle source switches')
        }
        if (sourceId !== actor.id) {
          assertAiSource(actor, sourceId)
          if (sourceId !== 'main' && tier !== 'manage') {
            fail('forbidden', '协作档只能操作已开放主端来源的联动开关；其他空间来源级开关需要管理档位 / The collaboration tier may toggle open main-source switches only; another workspace source switch needs the manage tier')
          }
        }
        return
      }
      case 'visibility': {
        if (!row) fail('not-found', '找不到资源 / Resource not found')
        if (tier === 'self') {
          fail('forbidden', '仅自己档位 AI 不能修改资源共享范围 / The self-only tier cannot change public sharing options')
        }
        if (own) return
        if (row.visibility !== 'public') fail('forbidden', PRIVATE_TEXT)
        return
      }
      case 'publish': {
        if (tier === 'self') {
          fail('forbidden', '仅自己档位 AI 不能向公共池发布或登记资源 / The self-only tier cannot publish resources to the public pool')
        }
        if (!row) return
        if (own) return
        if (row.visibility !== 'public') fail('forbidden', PRIVATE_TEXT)
        return
      }
      case 'test': {
        if (!row) return
        if (row.visibility !== 'public' && !own) fail('forbidden', PRIVATE_TEXT)
        if (tier === 'self' && !own) {
          fail('forbidden', '仅自己档位 AI 只能测试自己的资源 / The self-only tier can only test its own resources')
        }
        return
      }
      case 'reconnect': {
        if (tier === 'self') {
          fail('forbidden', '仅自己档位 AI 不能重连公共服务 / The self-only tier cannot reconnect public services')
        }
        if (row && row.visibility !== 'public' && !own) fail('forbidden', PRIVATE_TEXT)
        if (body.targetId !== undefined) {
          assertAiTarget(actor, body.targetId, tier)
          if (tier !== 'manage' && body.targetId !== actor.id) {
            fail('forbidden', '只能重连当前空间自己的接入 / Only attachments of your own workspace can be reconnected at this tier')
          }
        }
        return
      }
      case 'remove': {
        if (tier !== 'manage') {
          fail('forbidden', '删除公共池条目需要管理档位或大厅人工确认 / Removing pool entries requires the manage tier or a human in the hall')
        }
        return
      }
      default:
        fail('forbidden', '无权执行该资源操作 / This resource operation is not permitted')
    }
  }
  function assertPermission(actor, action, row, body) {
    const full = fullAuthority(actor)
    if (actor.delegated === true) {
      const self = actor.id !== 'main' && SPACE_ID.test(actor.id) ? actor.id : null
      if (action === 'test') return
      if (self && (action === 'bind' || action === 'unbind' || action === 'enable') &&
          typeof body.targetId === 'string' && body.targetId === self) return
      fail('forbidden', '受托会话不能直接修改公共资源或跨实例配置，请回到发起对话确认 / Delegated sessions cannot change shared resources or other instances; confirm in the originating chat')
    }
    if (full) return
    if (actor.human !== true) return assertAiPermission(actor, action, row, body)
    if (actor.id === 'main') {
      fail('forbidden', '缺少大厅管理权限，不能修改资源中心 / Hall management authority is required')
    }
    const self = actor.id
    if (row && row.visibility === 'private' && row.sourceId !== self) fail('forbidden', PRIVATE_TEXT)
    switch (action) {
      case 'bind':
      case 'unbind':
        if (body.targetId !== self) fail('forbidden', '只能修改当前空间自己的接入 / Only attachments targeting your own workspace can be changed')
        return
      case 'enable':
        if (body.targetId !== undefined) {
          if (body.targetId !== self) fail('forbidden', '只能修改当前空间自己的接入 / Only attachments targeting your own workspace can be changed')
        } else if (!row || row.sourceId !== self) {
          fail('forbidden', '只能启停当前空间自己的资源 / Only your own workspace resources can be toggled')
        }
        return
      case 'source':
        if (body.sourceId !== undefined ? body.sourceId !== self : (!row || row.sourceId !== self)) {
          fail('forbidden', '只能启停当前空间自己的来源 / Only your own workspace source can be toggled')
        }
        return
      case 'visibility':
      case 'publish':
        if (!row || row.sourceId !== self) fail('forbidden', '只能公开或发布当前空间自己的资源 / Only your own workspace resources can be published or shared')
        return
      case 'test':
        return
      case 'remove':
      case 'reconnect':
        fail('forbidden', '该操作需要大厅管理权限 / Hall management authority is required')
        return
      default:
        fail('forbidden', '无权执行该资源操作 / This resource operation is not permitted')
    }
  }

  // Validate every precondition that depends only on the visible row before a
  // handler performs any side effect (creation of a pool snapshot, copying
  // files, writing an official connector or tearing down an old attachment).
  function precheckBind(row, body, actor) {
    if (row.visibility !== 'public') {
      fail('forbidden', '私有资源不能绑定给其他目标，请先公开 / Private resources cannot be bound; make it public first')
    }
    if (!Array.isArray(row.modes) || !row.modes.includes(body.mode)) {
      fail('unsupported-mode', `该资源不支持 ${body.mode} 档位 / This resource does not support the ${body.mode} tier`, { modes: row.modes })
    }
    if (body.scopeConfig !== undefined && !(body.mode === 'scoped' && row.kind === 'mcp' && row.sourceId === 'pool')) {
      fail('invalid-argument', 'scopeConfig 仅用于池自有 MCP 的 scoped 绑定 / scopeConfig is only valid on a scoped pool-owned MCP binding')
    }
    const target = requireSpace(body.targetId, body.targetId === 'main')
    if (body.targetId !== 'main') {
      let inbound = 'open'
      try { inbound = policyOf(target).inbound } catch { inbound = 'open' }
      if (actor && actor.human !== true && actor.id !== body.targetId && (inbound === 'protected' || inbound === 'hidden')) {
        fail('forbidden', '目标空间受保护或隐身，外部 AI 不能修改 / Target workspace is protected or hidden from external AI changes')
      }
      if (target.isolationMode === 'isolated' && body.mode !== 'independent' && body.confirmed !== true) {
        fail('confirmation-required', '跨隔离边界使用非独立档位需要明确确认 / Crossing the isolation boundary needs explicit confirmation', { needsConfirmation: true })
      }
    }
  }

  // -------------------------------------------------------------------------
  // action handlers

  function baseRowInput(body) {
    const out = {}
    for (const key of ['visibility', 'enabled', 'modes', 'version', 'description']) {
      if (body[key] !== undefined) out[key] = body[key]
    }
    if (body.resource) {
      out.resource = { ...body.resource }
      if (out.resource.name !== undefined) out.resource.name = out.resource.name.trim()
      // A request flag is never proof. Only the successful live SDK probe
      // below may stamp the in-process verification symbol on the input.
      delete out.resource.scopedProtocol
    }
    return out
  }

  async function handlePublish(body, actor) {
    let row = null
    if (body.id !== undefined) {
      row = rowVisible(body.id, actor)
      if (!row) fail('not-found', '找不到资源 / Resource not found')
    } else if (!body.resource) {
      fail('invalid-argument', '请提供要发布的资源 / Provide a resource or resource id')
    }
    assertPermission(actor, 'publish', row, body)
    if (row && body.resource) {
      if (body.resource.kind !== row.kind || body.resource.name.trim() !== row.name) {
        fail('invalid-argument', '不能更改资源类型或名称 / Resource kind and name cannot change')
      }
    }
    const input = { action: 'publish', ...baseRowInput(body) }
    if (body.confirmed !== undefined) input.confirmed = body.confirmed
    let message = ''
    if (row) {
      input.id = row.id
      const resource = plain(input.resource) ? { ...input.resource, kind: row.kind, name: row.name } : { kind: row.kind, name: row.name }
      if (ASSET_KINDS.has(row.kind) && row.sourceId !== 'pool') {
        const snap = await ensureAssetSnapshot(row)
        resource.poolId = snap.poolId
        resource.snapshotId = snap.snapshotId
        resource.digest = snap.digest
        resource.asset = snap.asset
        if (input.version === undefined && resource.version === undefined) resource.version = snap.version || row.version
        if (input.description === undefined && resource.description === undefined) resource.description = snap.description || row.description || ''
        message = '已生成池快照并发布到公共池 / Snapshot created and published to the public pool'
      } else if (row.kind === 'prompt' && row.sourceId !== 'pool') {
        const prompt = resolvePromptForRow(row)
        resource.payload = { ...(plain(resource.payload) ? {} : {}), prompt: { name: row.name, text: prompt.text } }
        message = '已收录提示词正文快照到公共池 / Prompt text snapshot published to the pool'
      } else {
        message = '已发布到公共池 / Published to the public pool'
      }
      input.resource = resource
    } else {
      message = '已登记资源池条目 / Pool entry registered'
    }
    if (body.resource?.scopedProtocol === true) {
      // Explicit hall request, already confirmed as a new credential-free MCP
      // definition by poolConnection(). Verify the live server with the real
      // SDK before any pool row can advertise scoped.
      const probe = await callScopedProbe(body.resource.name, body.resource.mcpConfig)
      if (probe.ok !== true || probe.declared !== true) {
        const unsupported = probe.code === 'SCOPED_UNSUPPORTED'
        const reason = unsupported
          ? '服务端未声明 dsh/instance-scope v1；不能启用 scoped，请另选 shared 或 independent / Server did not declare dsh/instance-scope v1; scoped was not enabled, choose shared or independent instead'
          : `${typeof probe.error === 'string' && probe.error ? probe.error : '无法连接 MCP 服务核验 scoped 声明'}；请另选 shared 或 independent / Verification failed; choose shared or independent instead`
        fail(unsupported ? 'unsupported-mode' : 'test-failed', reason, { modes: ['shared', 'independent'] })
      }
      input[SCOPED_PROTOCOL_PROOF] = true
      message = '服务端 scoped 声明已核验并发布到公共池 / Scoped declaration verified and published to the public pool'
    }
    const result = center.apply(input)
    const denied = fromCenter(result)
    if (denied) return denied
    const id = result.id || row?.id
    const out = {
      ok: true, action: 'publish', id, published: true, created: result.created === true,
      changed: true, needsReload: false, message,
      ...(result.deferred ? {deferred:true,message:'版本已暂存，等待使用方空闲 / Release staged until consumers are idle'} : {}),
    }
    const outRow = responseRow(id, actor) || cleanPublicRow(result.row)
    if (outRow) out.row = outRow
    return out
  }

  async function handleVisibility(body, actor) {
    const row = rowVisible(body.id, actor)
    if (!row) fail('not-found', '找不到资源 / Resource not found')
    assertPermission(actor, 'visibility', row, body)
    const result = center.apply({ action: 'visibility', id: row.id, visibility: body.visibility, confirmed: body.confirmed })
    const denied = fromCenter(result)
    if (denied) return denied
    return {
      ok: true, action: 'visibility', id: row.id, visibility: body.visibility, changed: true, needsReload: false,
      message: body.visibility === 'public' ? '共享范围已设为公开 / Visibility set to public' : '共享范围已设为私有 / Visibility set to private',
      row: responseRow(row.id, actor) || cleanPublicRow(result.row),
    }
  }

  async function handleRemove(body, actor) {
    const row = rowVisible(body.id, actor)
    if (!row) fail('not-found', '找不到资源 / Resource not found')
    assertPermission(actor, 'remove', row, body)
    const result = center.apply({ action: 'remove', id: row.id, confirmed: body.confirmed })
    const denied = fromCenter(result)
    if (denied) return denied
    return { ok: true, action: 'remove', id: row.id, removed: true, changed: true, needsReload: false, message: '已从公共池移除 / Removed from the public pool' }
  }

  async function handleTestOrReconnect(body, actor, action) {
    const row = rowVisible(body.id, actor)
    if (!row) fail('not-found', '找不到资源 / Resource not found')
    assertPermission(actor, action, row, body)
    if (row.kind !== 'mcp') {
      fail('unsupported-capability', action === 'test'
        ? '在线测试当前仅支持 MCP 连接器；该资源没有可测试的运行连接 / Online test is available for MCP connectors only'
        : '重连当前仅支持 MCP 连接器 / Reconnect is available for MCP connectors only')
    }
    if (body.targetId !== undefined) requireSpace(body.targetId, body.targetId === 'main')
    const autoEnabled = []
    async function undoAutoEnabled() {
      let complete = true
      for (const binding of autoEnabled.reverse()) {
        try {
          const fresh = rawRow(row.id) || row
          const undone = await callConnector({ action: 'enable', row: fresh, targetId: binding.spaceId, mode: binding.mode, enabled: false, confirmed: true })
          if (connectorFailure(undone)) complete = false
        } catch { complete = false }
        try {
          const stateUndone = center.apply({ action: 'enable', id: row.id, targetId: binding.spaceId, enabled: false })
          if (!stateUndone || stateUndone.ok !== true) complete = false
        } catch { complete = false }
      }
      autoEnabled.length = 0
      return complete
    }
    async function failedAfterUndo(errorResult) {
      const complete = await undoAutoEnabled()
      if (complete) return errorResult
      return {
        ...errorResult, code: 'rollback-failed', rollbackFailed: true,
        error: `${errorResult.error}；且为本次重连临时恢复的接入未能完全还原 / Attachments resumed for this reconnect could not be fully restored`,
      }
    }
    if (action === 'reconnect' && row.enabled === true) {
      // Explicit reconnect is the human-initiated recovery path for attachments
      // paused by a source/row switch: restore them before asking the
      // connector layer to reconnect its live service (it never reloads hosts).
      const candidates = (row.bindings || []).filter(binding => binding && binding.enabled !== true &&
        (body.targetId === undefined || binding.spaceId === body.targetId) && MODES.has(binding.mode))
      if (actor.human !== true) {
        // An AI reconnect must not implicitly resume a paused attachment that
        // the AI itself could not enable directly (other workspace / protected target).
        for (const binding of candidates) {
          try { assertPermission(actor, 'enable', row, { targetId: binding.spaceId, enabled: true }) } catch (error) {
            return fromError(error)
          }
        }
      }
      for (const binding of candidates) {
        const st = center.apply({ action: 'enable', id: row.id, targetId: binding.spaceId, enabled: true })
        const stDenied = fromCenter(st)
        if (stDenied) return await failedAfterUndo(stDenied)
        autoEnabled.push(binding)
        let en
        try {
          const fresh = rawRow(row.id) || row
          en = await callConnector({ action: 'enable', row: fresh, targetId: binding.spaceId, mode: binding.mode, enabled: true, confirmed: true })
        } catch (error) {
          return await failedAfterUndo(fromError(error, 'connector-error'))
        }
        const enDenied = connectorFailure(en)
        if (enDenied) return await failedAfterUndo(enDenied)
      }
    }
    const freshRow = rawRow(row.id) || row
    const input = { action, row: freshRow }
    if (body.targetId !== undefined) input.targetId = body.targetId
    let result
    try { result = await callConnector(input) } catch (error) {
      return await failedAfterUndo(fromError(error, 'connector-error'))
    }
    const denied = connectorFailure(result, action === 'test' ? 'test-failed' : 'connector-error')
    if (denied) return await failedAfterUndo(denied)
    return {
      ...result, ok: true, action, id: row.id,
      ...(body.targetId !== undefined ? { targetId: body.targetId } : {}),
      ...(autoEnabled.length ? { resumed: autoEnabled.map(binding => binding.spaceId) } : {}),
    }
  }

  async function handleBindMcp(row, body, actor, journal) {
    const targetId = body.targetId
    const mode = body.mode
    if (!targetId) fail('invalid-argument', '缺少目标空间 / Missing target workspace')
    if (!mode) fail('invalid-argument', '缺少共享档位 / Missing sharing mode')
    if (targetId === row.sourceId && row.sourceId !== 'pool') fail('conflict', '资源已经在来源空间中 / Resource already belongs to that source')
    requireSpace(targetId, targetId === 'main')
    // Reject private rows / undeclared tiers / missing isolation confirmation
    // before any snapshot, whitelist edit or connector teardown can happen.
    precheckBind(row, body, actor)
    const previous = findBinding(row, targetId)
    const previousScopeConfig = previous && previous.mode === 'scoped' ? rememberedScopeConfig(row.id, targetId, previous) : undefined
    const hasScopeConfig = body.scopeConfig !== undefined
    if (previous && previous.mode === mode && previous.enabled === true) {
      let stateUpdated = false
      if (mode === 'scoped' && hasScopeConfig) {
        const updated = center.apply({ action: 'bind', id: row.id, targetId, mode, confirmed: body.confirmed === true, scopeConfig: body.scopeConfig })
        const updatedDenied = fromCenter(updated)
        if (updatedDenied) return updatedDenied
        stateUpdated = updated.changed === true
      }
      const base = {
        ok: true, action: 'bind', id: row.id, targetId, mode,
        changed: stateUpdated, needsReload: false,
        message: stateUpdated ? '实例配置已更新 / Instance configuration updated' : '接入已存在 / Attachment already exists',
        row: responseRow(row.id, actor) || cleanPublicRow(row),
      }
      // For MCP, an existing attachment can still be pending its shared client
      // or already active. Ask the connector layer for its real state instead
      // of pretending the attachment is fully connected.
      try {
        const probe = await callConnector({ action: 'bind', row: rawRow(row.id) || row, targetId, mode, confirmed: body.confirmed === true })
        if (!connectorFailure(probe)) {
          const out = {
            ...base,
            changed: stateUpdated || probe.changed === true,
            needsReload: probe.needsReload === true,
            ...(probe.effect !== undefined ? { effect: probe.effect } : {}),
            ...(typeof probe.message === 'string' && probe.message ? { message: probe.message } : {}),
          }
          return copyConnectionState(probe, out)
        }
      } catch { /* keep the idempotent base reply when state could not be refreshed */ }
      return base
    }
    if (mode === 'independent' && targetId !== 'main') {
      const conflict = allRows().find(r => r.id !== row.id && r.kind === 'mcp' && r.name === row.name &&
        r.bindings.some(b => b.spaceId === targetId && b.mode === 'independent' && b.enabled === true && b.status === 'active'))
      if (conflict) fail('conflict', '目标已通过其他来源接入同名独立 MCP / Another independent connector with this name is already attached')
    }
    if (previous && previous.enabled === true) {
      let oldResult = null
      try {
        oldResult = await callConnector({ action: 'unbind', row, targetId, mode: previous.mode, confirmed: true })
      } catch (error) { return fromError(error, 'connector-error') }
      const oldDenied = connectorFailure(oldResult)
      if (oldDenied) return oldDenied
    }
    const state = center.apply({
      action: 'bind', id: row.id, targetId, mode, confirmed: body.confirmed === true,
      ...(mode === 'scoped' && hasScopeConfig ? { scopeConfig: body.scopeConfig } : {}),
    })
    const denied = fromCenter(state)
    if (denied) {
      if (previous && previous.enabled !== false) {
        const restored = await restorePreviousEffect(row, targetId, previous, journal, previousScopeConfig)
        if (!restored) return { ...denied, code: 'rollback-failed', rollbackFailed: true, error: `${denied.error}；且旧接入未能完全还原 / Previous attachment could not be fully restored` }
      }
      return denied
    }
    const freshRow = rawRow(row.id) || row
    let connectorRes
    try {
      connectorRes = await callConnector({ action: 'bind', row: freshRow, targetId, mode, confirmed: body.confirmed === true })
    } catch (error) {
      const restored = await restorePreviousEffect(row, targetId, previous, journal, previousScopeConfig)
      const f = fromError(error, 'connector-error')
      if (!restored) return { ...f, code: 'rollback-failed', rollbackFailed: true, error: `${f.error}；且旧接入未能完全还原 / Previous attachment could not be fully restored` }
      return f
    }
    const connectorDenied = connectorFailure(connectorRes)
    if (connectorDenied) {
      const restored = await restorePreviousEffect(row, targetId, previous, journal, previousScopeConfig)
      if (!restored) return { ...connectorDenied, code: 'rollback-failed', rollbackFailed: true, error: `${connectorDenied.error}；且旧接入未能完全还原 / Previous attachment could not be fully restored` }
      return connectorDenied
    }
    const out = {
      ok: true, action: 'bind', id: row.id, targetId, mode,
      changed: connectorRes.changed !== false || state.changed !== false,
      needsReload: connectorRes.needsReload === true,
      message: typeof connectorRes.message === 'string' && connectorRes.message ? connectorRes.message : '接入已保存 / Attachment saved',
      ...(connectorRes.effect !== undefined ? { effect: connectorRes.effect } : {}),
      row: responseRow(row.id, actor) || cleanPublicRow(state.row),
    }
    return copyConnectionState(connectorRes, out)
  }

  async function handleBindNonMcp(row, body, actor, journal) {
    const targetId = body.targetId
    const mode = body.mode
    if (!targetId) fail('invalid-argument', '缺少目标空间 / Missing target workspace')
    if (!mode) fail('invalid-argument', '缺少共享档位 / Missing sharing mode')
    if (targetId === row.sourceId && row.sourceId !== 'pool') fail('conflict', '资源已经在来源空间中 / Resource already belongs to that source')
    requireSpace(targetId, targetId === 'main')
    // Reject private rows / undeclared tiers / missing isolation confirmation
    // before a pool snapshot, prompt read or target-side copy is attempted.
    precheckBind(row, body, actor)
    const previous = findBinding(row, targetId)
    if (previous && previous.mode === mode && previous.enabled === true) {
      return { ok: true, action: 'bind', id: row.id, targetId, mode, changed: false, needsReload: false, message: '接入已存在 / Attachment already exists', row: responseRow(row.id, actor) }
    }
    // Prepare concrete side effects before changing persisted state.
    let ctx
    try { ctx = await prepareEffect(row, targetId, mode, journal) } catch (error) { return fromError(error) }
    const state = center.apply({ action: 'bind', id: row.id, targetId, mode, confirmed: body.confirmed === true })
    const denied = fromCenter(state)
    if (denied) {
      if (previous && previous.enabled !== false) {
        const restored = await restorePreviousEffect(row, targetId, previous, journal)
        if (!restored) return { ...denied, code: 'rollback-failed', rollbackFailed: true, error: `${denied.error}；且旧接入未能完全还原 / Previous attachment could not be fully restored` }
      }
      return denied
    }
    if (previous && ASSET_KINDS.has(row.kind)) {
      // Withdraw the old tier's actual access after state moved to the new tier.
      try { await removeEffect(row, targetId, previous.mode, journal, false) } catch (error) {
        const restored = await restorePreviousEffect(row, targetId, previous, journal)
        const f = fromError(error)
        return restored ? f : { ...f, code: 'rollback-failed', rollbackFailed: true, error: `${f.error}；且旧接入未能完全还原 / Previous attachment could not be fully restored` }
      }
    }
    let effect
    try { effect = await applyPrepared(ctx) } catch (error) {
      const restored = await restorePreviousEffect(row, targetId, previous, journal)
      const f = fromError(error)
      if (!restored) return { ...f, code: 'rollback-failed', rollbackFailed: true, error: `${f.error}；且旧接入未能完全还原 / Previous attachment could not be fully restored` }
      return f
    }
    return {
      ok: true, action: 'bind', id: row.id, targetId, mode,
      changed: effect.changed !== false || state.changed !== false,
      needsReload: effect.needsReload === true,
      requestedMode: mode,
      actualMode: effect.actualMode || mode,
      verified: effect.verified !== false,
      ...(effect.degraded === true ? { degraded: true } : {}),
      ...(effect.providerConfigured !== undefined ? { providerConfigured: effect.providerConfigured, provider: effect.provider } : {}),
      message: effect.message || '接入已保存 / Attachment saved',
      ...(effect.warnings ? { warnings: effect.warnings } : {}),
      row: responseRow(row.id, actor) || cleanPublicRow(state.row),
    }
  }

  async function handleUnbind(row, body, actor, journal) {
    const targetId = body.targetId
    if (!targetId) fail('invalid-argument', '缺少目标空间 / Missing target workspace')
    const previous = findBinding(row, targetId)
    if (!previous) fail('not-found', '没有找到对应绑定 / Binding not found')
    if (body.mode !== undefined && body.mode !== previous.mode) {
      // The stored binding is authoritative; a mismatched hint is rejected rather than guessed.
      fail('conflict', '档位与已保存绑定不一致 / Mode does not match the stored attachment')
    }
    const previousScopeConfig = previous.mode === 'scoped' ? rememberedScopeConfig(row.id, targetId, previous) : undefined
    if (row.kind === 'mcp') {
      const oldRow = { ...row, bindings: row.bindings.map(b => ({ ...b })) }
      const state = center.apply({ action: 'unbind', id: row.id, targetId, confirmed: body.confirmed })
      const denied = fromCenter(state)
      if (denied) return denied
      let otherShared = false
      if (['shared','scoped'].includes(previous.mode)) {
        otherShared = allRows().some(r => r.id !== row.id && r.kind === 'mcp' && r.name === row.name && r.enabled === true &&
          r.bindings.some(b => b.spaceId === targetId && ['shared','scoped'].includes(b.mode) && b.enabled === true && b.status === 'active'))
      }
      let connectorRes = null
      if (!(['shared','scoped'].includes(previous.mode) && otherShared)) {
        try {
          connectorRes = await callConnector({ action: 'unbind', row: oldRow, targetId, mode: previous.mode, confirmed: body.confirmed === true })
        } catch (error) {
          const restored = await restorePreviousEffect(oldRow, targetId, previous, journal, previousScopeConfig)
          const f = fromError(error, 'connector-error')
          return restored ? f : { ...f, code: 'rollback-failed', rollbackFailed: true }
        }
        const connectorDenied = connectorFailure(connectorRes)
        if (connectorDenied) {
          const restored = await restorePreviousEffect(oldRow, targetId, previous, journal, previousScopeConfig)
          return restored ? connectorDenied : { ...connectorDenied, code: 'rollback-failed', rollbackFailed: true }
        }
      }
      return {
        ok: true, action: 'unbind', id: row.id, targetId, mode: previous.mode, changed: true,
        needsReload: connectorRes?.needsReload === true,
        ...(typeof connectorRes?.effect === 'string' ? { effect: connectorRes.effect } : {}),
        message: ['shared','scoped'].includes(previous.mode) && otherShared
          ? '已解除本来源接入；同名共享接入仍生效 / This attachment was removed; another shared attachment with the same name remains active'
          : '已断开接入 / Attachment removed',
        row: responseRow(row.id, actor) || cleanPublicRow(state.row),
      }
    }
    const state = center.apply({ action: 'unbind', id: row.id, targetId, confirmed: body.confirmed })
    const denied = fromCenter(state)
    if (denied) return denied
    let effect
    try { effect = await removeEffect(row, targetId, previous.mode, journal, true) } catch (error) {
      const restored = await restorePreviousEffect(row, targetId, previous, journal)
      const f = fromError(error)
      return restored ? f : { ...f, code: 'rollback-failed', rollbackFailed: true }
    }
    return {
      ok: true, action: 'unbind', id: row.id, targetId, changed: true,
      needsReload: effect.needsReload === true, message: '已断开接入 / Attachment removed',
      row: responseRow(row.id, actor) || cleanPublicRow(state.row),
    }
  }

  async function handleEnableBinding(row, body, actor, journal) {
    const targetId = body.targetId
    const enabled = body.enabled
    const previous = findBinding(row, targetId)
    if (!previous) fail('not-found', '没有找到对应绑定 / Binding not found')
    if (enabled === true && row.visibility !== 'public') {
      fail('forbidden', '资源当前为私有，不能启用绑定，请先公开 / Resource is private; make it public before enabling a binding')
    }
    if (previous.enabled === enabled) {
      return { ok: true, action: 'enable', id: row.id, targetId, enabled, changed: false, needsReload: false, message: '绑定已是该状态 / Attachment already in that state', row: responseRow(row.id, actor) }
    }
    const previousScopeConfig = previous.mode === 'scoped' ? rememberedScopeConfig(row.id, targetId, previous) : undefined
    if (enabled && row.enabled !== true) {
      fail('unavailable', '资源当前已停用，请先启用资源再恢复接入 / Resource is disabled; enable the resource before resuming an attachment')
    }
    if (row.kind === 'mcp') {
      const state = center.apply({ action: 'enable', id: row.id, targetId, enabled })
      const denied = fromCenter(state)
      if (denied) return denied
      if (!enabled && ['shared','scoped'].includes(previous.mode)) {
        const otherShared = allRows().some(r => r.id !== row.id && r.kind === 'mcp' && r.name === row.name && r.enabled === true &&
          r.bindings.some(b => b.spaceId === targetId && ['shared','scoped'].includes(b.mode) && b.enabled === true && b.status === 'active'))
        if (otherShared) {
          return { ok: true, action: 'enable', id: row.id, targetId, enabled, changed: true, needsReload: false, message: '本接入已停用；同名共享接入仍生效 / This attachment is disabled; another shared attachment with the same name remains active', row: responseRow(row.id, actor) || cleanPublicRow(state.row) }
        }
      }
      let connectorRes
      try {
        connectorRes = await callConnector({ action: 'enable', row: rawRow(row.id) || row, targetId, mode: previous.mode, enabled, confirmed: body.confirmed === true })
      } catch (error) {
        const restored = await restorePreviousEffect(row, targetId, previous, journal, previousScopeConfig)
        const f = fromError(error, 'connector-error')
        return restored ? f : { ...f, code: 'rollback-failed', rollbackFailed: true }
      }
      const connectorDenied = connectorFailure(connectorRes)
      if (connectorDenied) {
        const restored = await restorePreviousEffect(row, targetId, previous, journal, previousScopeConfig)
        return restored ? connectorDenied : { ...connectorDenied, code: 'rollback-failed', rollbackFailed: true }
      }
      const out = {
        ok: true, action: 'enable', id: row.id, targetId, mode: previous.mode, enabled, changed: true,
        needsReload: connectorRes.needsReload === true,
        ...(typeof connectorRes.effect === 'string' ? { effect: connectorRes.effect } : {}),
        message: typeof connectorRes.message === 'string' && connectorRes.message ? connectorRes.message : (enabled ? '接入已启用 / Attachment enabled' : '接入已停用 / Attachment disabled'),
        row: responseRow(row.id, actor) || cleanPublicRow(state.row),
      }
      return copyConnectionState(connectorRes, out)
    }
    let ctx = null
    if (enabled) {
      try { ctx = await prepareEffect(row, targetId, previous.mode, journal) } catch (error) { return fromError(error) }
    }
    const state = center.apply({ action: 'enable', id: row.id, targetId, enabled })
    const denied = fromCenter(state)
    if (denied) return denied
    let effect
    try {
      effect = enabled ? await applyPrepared(ctx) : await removeEffect(row, targetId, previous.mode, journal, false)
    } catch (error) {
      const restored = await restorePreviousEffect(row, targetId, previous, journal)
      const f = fromError(error)
      return restored ? f : { ...f, code: 'rollback-failed', rollbackFailed: true }
    }
    return {
      ok: true, action: 'enable', id: row.id, targetId, enabled, changed: true,
      needsReload: effect.needsReload === true,
      ...(enabled ? { requestedMode: previous.mode, actualMode: effect.actualMode || previous.mode, verified: effect.verified !== false } : {}),
      ...(effect.degraded === true ? { degraded: true } : {}),
      message: enabled ? '接入已启用 / Attachment enabled' : '接入已停用 / Attachment disabled',
      row: responseRow(row.id, actor) || cleanPublicRow(state.row),
    }
  }

  async function handleEnableRow(row, body, actor, journal) {
    const enabled = body.enabled
    if (row.enabled === enabled) {
      return { ok: true, action: 'enable', id: row.id, enabled, changed: false, needsReload: false, message: '资源已是该状态 / Resource already in that state', row: responseRow(row.id, actor) }
    }
    const oldRow = { ...row, bindings: (row.bindings || []).map(b => ({ ...b })) }
    const oldActive = (oldRow.bindings || []).filter(b => b.enabled === true)
    if (row.kind === 'mcp') {
      if (row.sourceId !== 'pool') {
        const state = center.apply({ action: 'enable', id: row.id, enabled })
        const denied = fromCenter(state)
        if (denied) return denied
        let connectorRes = null
        let sourceToggled = false
        const toggledBindings = []
        let touchedReload = false
        try {
          connectorRes = await callConnector({ action: 'enable', row: oldRow, enabled, confirmed: body.confirmed === true })
          const firstBad = connectorFailure(connectorRes)
          if (firstBad) throw new ActionError(firstBad.code, firstBad.error)
          sourceToggled = true
          if (!enabled) {
            for (const binding of oldActive) {
              if (['shared','scoped'].includes(binding.mode)) {
                const otherShared = allRows().some(r => r.id !== row.id && r.kind === 'mcp' && r.name === row.name && r.enabled === true &&
                  r.bindings.some(b => b.spaceId === binding.spaceId && ['shared','scoped'].includes(b.mode) && b.enabled === true && b.status === 'active'))
                if (otherShared) continue
              }
              const res = await callConnector({ action: 'enable', row: oldRow, targetId: binding.spaceId, mode: binding.mode, enabled: false, confirmed: body.confirmed === true })
              const bad = connectorFailure(res)
              if (bad) throw new ActionError(bad.code, bad.error)
              toggledBindings.push(binding)
              if (res.needsReload === true) touchedReload = true
            }
          }
        } catch (error) {
          // Restore state first, then real connectors, including any paused bindings.
          center.apply({ action: 'enable', id: row.id, enabled: oldRow.enabled })
          for (const binding of oldActive) {
            try { center.apply({ action: 'enable', id: row.id, targetId: binding.spaceId, enabled: true }) } catch {}
          }
          for (const binding of toggledBindings.reverse()) {
            try { await callConnector({ action: 'enable', row: oldRow, targetId: binding.spaceId, mode: binding.mode, enabled: true, confirmed: true }) } catch {}
          }
          if (sourceToggled) {
            try { await callConnector({ action: 'enable', row: oldRow, enabled: oldRow.enabled, confirmed: true }) } catch {}
          }
          return error instanceof ActionError ? failure(error.code, error.message) : fromError(error, 'connector-error')
        }
        if (!plain(journal.sourceOff)) journal.sourceOff = {}
        if (enabled) delete journal.sourceOff[row.id]
        else journal.sourceOff[row.id] = true
        try { saveJournal(journal) } catch { /* the row state itself is already persisted in the center */ }
        return {
          ok: true, action: 'enable', id: row.id, enabled, changed: true,
          needsReload: connectorRes.needsReload === true || touchedReload,
          message: connectorRes.message || (enabled ? '来源连接器已启用 / Source connector enabled' : '来源连接器已停用 / Source connector disabled'),
          row: responseRow(row.id, actor) || cleanPublicRow(state.row),
        }
      }
      // Pool-owned MCP entry: state pauses all bindings on disable. Reflect that
      // in the real target connectors as well.
      const state = center.apply({ action: 'enable', id: row.id, enabled })
      const denied = fromCenter(state)
      if (denied) return denied
      const touched = []
      try {
        if (!enabled) {
          for (const binding of oldActive) {
            if (['shared','scoped'].includes(binding.mode)) {
              const otherShared = allRows().some(r => r.id !== row.id && r.kind === 'mcp' && r.name === row.name && r.enabled === true &&
                r.bindings.some(b => b.spaceId === binding.spaceId && ['shared','scoped'].includes(b.mode) && b.enabled === true && b.status === 'active'))
              if (otherShared) continue
            }
            const res = await callConnector({ action: 'enable', row: oldRow, targetId: binding.spaceId, mode: binding.mode, enabled: false, confirmed: body.confirmed === true })
            const bad = connectorFailure(res)
            if (bad) throw new ActionError(bad.code, bad.error)
            touched.push(binding)
          }
        } else {
          const fresh = rawRow(row.id) || row
          for (const binding of (fresh.bindings || []).filter(b => b.enabled === true)) {
            const res = await callConnector({ action: 'enable', row: fresh, targetId: binding.spaceId, mode: binding.mode, enabled: true, confirmed: body.confirmed === true })
            const bad = connectorFailure(res)
            if (bad) throw new ActionError(bad.code, bad.error)
            touched.push(binding)
          }
        }
      } catch (error) {
        center.apply({ action: 'enable', id: row.id, enabled: oldRow.enabled })
        for (const binding of oldActive) {
          try { center.apply({ action: 'enable', id: row.id, targetId: binding.spaceId, enabled: true }) } catch {}
        }
        for (const binding of touched.reverse()) {
          try { await callConnector({ action: 'enable', row: oldRow, targetId: binding.spaceId, mode: binding.mode, enabled: !enabled, confirmed: true }) } catch {}
        }
        return fromError(error, 'connector-error')
      }
      return {
        ok: true, action: 'enable', id: row.id, enabled, changed: true,
        needsReload: touched.length > 0,
        message: enabled ? '公共连接器条目已恢复 / Pool connector enabled' : '公共连接器条目已停用，相关接入已暂停 / Pool connector disabled and dependent attachments paused',
        row: responseRow(row.id, actor) || cleanPublicRow(state.row),
      }
    }

    let prepared = []
    if (enabled) {
      const fresh = rawRow(row.id) || row
      for (const binding of (fresh.bindings || []).filter(b => b.enabled === true)) {
        try {
          const ctx = await prepareEffect({ ...row, enabled: true }, binding.spaceId, binding.mode, journal)
          prepared.push({ binding, ctx })
        } catch (error) { return fromError(error) }
      }
    }
    const state = center.apply({ action: 'enable', id: row.id, enabled })
    const denied = fromCenter(state)
    if (denied) return denied
    const done = []
    try {
      if (enabled) {
        for (const item of prepared) {
          const effect = await applyPrepared(item.ctx)
          done.push({ binding: item.binding, effect })
        }
      } else {
        for (const binding of oldActive) {
          const effect = await removeEffect(oldRow, binding.spaceId, binding.mode, journal, false)
          done.push({ binding, effect })
        }
      }
    } catch (error) {
      // Restore resource state first so whitelist reconciliation sees it.
      center.apply({ action: 'enable', id: row.id, enabled: oldRow.enabled })
      if (oldRow.enabled === true) {
        for (const binding of oldActive) {
          try { center.apply({ action: 'enable', id: row.id, targetId: binding.spaceId, enabled: true }) } catch {}
        }
      }
      if (enabled) {
        for (const item of done.reverse()) {
          try { await removeEffect(oldRow, item.binding.spaceId, item.binding.mode, journal, false) } catch {}
        }
      } else {
        for (const item of done.reverse()) {
          try {
            const ctx = await prepareEffect({ ...oldRow, enabled: true }, item.binding.spaceId, item.binding.mode, journal)
            await applyPrepared(ctx)
          } catch {}
        }
      }
      return fromError(error)
    }
    const needsReload = done.some(item => item.effect && item.effect.needsReload === true)
    return {
      ok: true, action: 'enable', id: row.id, enabled, changed: true, needsReload,
      message: enabled ? '资源已启用 / Resource enabled' : '资源已停用 / Resource disabled',
      row: responseRow(row.id, actor) || cleanPublicRow(state.row),
    }
  }

  async function handleSource(body, actor, journal) {
    if (body.id !== undefined) {
      const row = rowVisible(body.id, actor)
      if (!row) fail('not-found', '找不到资源 / Resource not found')
      if (row.sourceId === 'pool') fail('invalid-argument', '池条目请使用 enable 操作 / Use enable for a pool entry')
      assertPermission(actor, 'source', row, body)
      const out = await handleEnableRow(row, body, actor, journal)
      if (out.ok) out.action = 'source'
      return out
    }
    if (body.sourceId === undefined) fail('invalid-argument', '缺少资源来源 / Missing source id')
    const sourceId = body.sourceId
    if (sourceId === 'main') { /* main source allowed */ }
    else {
      const rec = getSpace(sourceId)
      if (!rec || rec.archived === true) fail('not-found', '来源空间不存在或已归档 / Source workspace missing or archived')
    }
    assertPermission(actor, 'source', null, body)
    const enabled = body.enabled
    const oldRows = allRows().filter(r => r.sourceId === sourceId).map(r => ({ ...r, bindings: (r.bindings || []).map(b => ({ ...b })) }))
    const rowWasIndividuallyOff = id => !!(plain(journal.sourceOff) && journal.sourceOff[id] === true)
    let oldSourceEnabled
    if (plain(journal.sources) && typeof journal.sources[sourceId] === 'boolean') oldSourceEnabled = journal.sources[sourceId]
    else if (oldRows.length > 0 && oldRows.every(r => r.enabled !== true)) oldSourceEnabled = oldRows.every(r => rowWasIndividuallyOff(r.id))
    else oldSourceEnabled = true
    if (oldSourceEnabled === enabled) {
      return { ok: true, action: 'source', sourceId, enabled, changed: false, needsReload: false, message: '来源已是该状态 / Source already in that state' }
    }
    const oldActiveBindings = []
    for (const row of oldRows) {
      if (row.enabled !== true) continue
      for (const binding of row.bindings) if (binding.enabled === true) oldActiveBindings.push({ row, binding })
    }
    const oldMcpRows = oldRows.filter(r => r.kind === 'mcp' &&
      (enabled === true ? !rowWasIndividuallyOff(r.id) : r.enabled === true))
    const state = center.apply({ action: 'source', sourceId, enabled })
    const denied = fromCenter(state)
    if (denied) return denied
    const toggledConnectors = []
    const toggledMcpBindings = []
    const appliedEffects = []
    let failed = null
    try {
      if (!enabled) {
        for (const oldRow of oldMcpRows) {
          const res = await callConnector({ action: 'enable', row: oldRow, enabled: false, confirmed: body.confirmed === true })
          const bad = connectorFailure(res)
          if (bad) throw new ActionError(bad.code, bad.error)
          toggledConnectors.push(oldRow)
        }
        for (const { row, binding } of oldActiveBindings) {
          if (row.kind !== 'mcp' || !['shared','scoped','independent'].includes(binding.mode)) continue
          const res = await callConnector({ action: 'enable', row, targetId: binding.spaceId, mode: binding.mode, enabled: false, confirmed: body.confirmed === true })
          const bad = connectorFailure(res)
          if (bad) throw new ActionError(bad.code, bad.error)
          toggledMcpBindings.push({ row, binding })
        }
        for (const { row, binding } of oldActiveBindings) {
          if (row.kind === 'mcp') continue
          const effect = await removeEffect(row, binding.spaceId, binding.mode, journal, false)
          appliedEffects.push({ row, binding, effect })
        }
      } else {
        for (const oldRow of oldMcpRows) {
          const res = await callConnector({ action: 'enable', row: oldRow, enabled: true, confirmed: body.confirmed === true })
          const bad = connectorFailure(res)
          if (bad) throw new ActionError(bad.code, bad.error)
          toggledConnectors.push(oldRow)
        }
        const freshRows = allRows().filter(r => r.sourceId === sourceId)
        for (const row of freshRows) {
          if (row.kind === 'mcp' || row.enabled !== true) continue
          for (const binding of (row.bindings || [])) {
            if (binding.enabled !== true) continue
            const ctx = await prepareEffect(row, binding.spaceId, binding.mode, journal)
            const effect = await applyPrepared(ctx)
            appliedEffects.push({ row, binding, effect })
          }
        }
      }
    } catch (error) { failed = error }
    if (failed) {
      // Restore center state first so whitelist reconciliation can re-add or
      // withdraw access against the restored view.
      center.apply({ action: 'source', sourceId, enabled: oldSourceEnabled })
      if (oldSourceEnabled && enabled === false) {
        for (const { row, binding } of oldActiveBindings) {
          try { center.apply({ action: 'enable', id: row.id, targetId: binding.spaceId, enabled: true }) } catch {}
        }
      }
      for (const { row, binding } of toggledMcpBindings.reverse()) {
        try { await callConnector({ action: 'enable', row, targetId: binding.spaceId, mode: binding.mode, enabled: true, confirmed: true }) } catch {}
      }
      if (enabled) {
        for (const { row, binding } of appliedEffects.reverse()) {
          try { await removeEffect(row, binding.spaceId, binding.mode, journal, false) } catch {}
        }
      } else {
        for (const { row, binding } of appliedEffects.reverse()) {
          try {
            const ctx = await prepareEffect({ ...row, enabled: true }, binding.spaceId, binding.mode, journal)
            await applyPrepared(ctx)
          } catch {}
        }
      }
      for (const oldRow of toggledConnectors.reverse()) {
        try { await callConnector({ action: 'enable', row: oldRow, enabled: !enabled, confirmed: true }) } catch {}
      }
      return fromError(failed, 'connector-error')
    }
    const needsReload = toggledConnectors.length > 0 || toggledMcpBindings.length > 0 || appliedEffects.some(x => x.effect && x.effect.needsReload === true)
    if (!plain(journal.sources)) journal.sources = {}
    journal.sources[sourceId] = enabled
    try { saveJournal(journal) } catch { /* source state itself is persisted by center.apply */ }
    return {
      ok: true, action: 'source', sourceId, enabled, changed: true, needsReload,
      message: enabled
        ? '来源级开关已恢复；单独停用的资源或接入仍需手动启用 / Source switch restored; individually disabled resources or attachments still need explicit enabling'
        : '来源已停用，相关资源离线且接入暂停 / Source disabled; its resources are offline and attachments paused',
    }
  }

  async function dispatch(body, actor) {
    const action = validateBody(body)
    poolConnection(body,actor)
    if (action === 'sync') {
      fail('unsupported-action', '资源行的 sync 不直接覆盖配置；请使用 /center-sync 预览并按字段应用 / Row sync does not overwrite configuration here; use /center-sync preview and apply selected fields')
    }
    if (!center) fail('storage-error', '资源中心不可用 / Resource center is unavailable')
    let journal = null
    const getJournal = () => journal || (journal = readJournal())

    if (action === 'publish') return await handlePublish(body, actor)
    if (action === 'visibility') return await handleVisibility(body, actor)
    if (action === 'remove') return await handleRemove(body, actor)
    if (action === 'test' || action === 'reconnect') return await handleTestOrReconnect(body, actor, action)

    if (action === 'bind') {
      if (body.id === undefined) fail('invalid-argument', '缺少资源 ID / Missing resource id')
      const row = rowVisible(body.id, actor)
      if (!row) fail('not-found', '找不到资源 / Resource not found')
      assertPermission(actor, 'bind', row, body)
      if (body.targetId === undefined) fail('invalid-argument', '缺少目标空间 / Missing target workspace')
      if (body.mode === undefined) fail('invalid-argument', '缺少共享档位 / Missing sharing mode')
      requireSpace(body.targetId, body.targetId === 'main')
      if (row.enabled !== true) fail('unavailable', '资源当前已停用，不能新建接入 / Resource is disabled; a new attachment cannot be created')
      const j = getJournal()
      return row.kind === 'mcp' ? await handleBindMcp(row, body, actor, j) : await handleBindNonMcp(row, body, actor, j)
    }
    if (action === 'unbind') {
      if (body.id === undefined) fail('invalid-argument', '缺少资源 ID / Missing resource id')
      const row = rowVisible(body.id, actor)
      if (!row) fail('not-found', '找不到资源 / Resource not found')
      assertPermission(actor, 'unbind', row, body)
      return await handleUnbind(row, body, actor, getJournal())
    }
    if (action === 'enable') {
      if (body.id === undefined) fail('invalid-argument', '缺少资源 ID / Missing resource id')
      const row = rowVisible(body.id, actor)
      if (!row) fail('not-found', '找不到资源 / Resource not found')
      assertPermission(actor, 'enable', row, body)
      if (body.targetId !== undefined) return await handleEnableBinding(row, body, actor, getJournal())
      return await handleEnableRow(row, body, actor, getJournal())
    }
    if (action === 'source') return await handleSource(body, actor, getJournal())
    fail('invalid-action', '不支持的资源中心操作 / Unsupported resource center action')
  }

  return {
    async run(body, actor) {
      const task = queue.then(async () => {
        try {
          const trusted = normalizeActor(actor)
          if (!trusted) return failure('forbidden', '调用身份无效 / Invalid actor')
          return await dispatch(body, trusted)
        } catch (error) {
          return fromError(error)
        } finally {
          // A failed transaction must not leave a half-mutated cached journal.
          // Every successful save refreshes it; next operation re-reads from disk.
          cachedJournal = null
        }
      })
      queue = task.catch(() => undefined)
      return task
    },
    list(actor) {
      try {
        const trusted = normalizeActor(actor)
        if (!trusted) return { ok: false, code: 'forbidden', error: '调用身份无效 / Invalid actor', rows: [], spaces: [] }
        if (!center) return { ok: false, code: 'storage-error', error: '资源中心不可用 / Resource center is unavailable', rows: [], spaces: [] }
        const rows = []
        for (const row of visibleRows(trusted)) {
          const clean = cleanPublicRow(row)
          if (clean) rows.push(clean)
        }
        return { ok: true, rows, spaces: listSpacesFor(trusted) }
      } catch (error) {
        return { ...fromError(error), rows: [], spaces: [] }
      }
    },
  }
}

export default { createCenterActions }
