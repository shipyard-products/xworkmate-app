/**
 * 平级实例访问控制：分级对外/入站策略、隐身过滤、真实委托来源追踪与回传。
 *
 * 边界：
 * - `guardedExecution` 只接受可信调用方传入的 `sourceId` / `sessionId`；工具参数里的
 *   sourceId / actor / delegated / origin / human / approved 等字段一律不参与判定。
 * - `delegated` 只来自 `delegationRecord`（由目标空间在受鉴权的 /internal/delegate/run 中落盘），
 *   不能由工具参数声明。
 * - 旧空间（注册表记录无 instancePolicy）保持旧版 manage/open 语义与旧对等工具集。
 * - 主端（sourceId==='main'）对外恒为 manage，入站恒为 open；其他人的入站保护仍生效。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { policyOf } from './instance-policy.js'

const RESOURCE_ACTIONS = Object.freeze(['list', 'bind', 'unbind', 'enable', 'visibility', 'publish', 'test', 'reconnect'])
const EXTRA_TOOLS = Object.freeze(['workspaces_delegate', 'workspaces_delegate_status', 'workspaces_resources', 'workspaces_pool_install'])
const POOL_INSTALL_READ = Object.freeze(['list', 'search', 'versions', 'preview', 'updates', 'secret_keys', 'export_manifest'])
const SPACE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
const SESSION_ID = /^[A-Za-z0-9._:-]{1,200}$/
const MAX_CHAIN = 12
const executionStore = new AsyncLocalStorage()

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

// ── paths / storage ──────────────────────────────────────────────────────────

function dataDir(mainHome) {
  if (!mainHome || typeof mainHome !== 'string') return null
  try { return path.join(path.resolve(mainHome), 'plugin-data', 'dsh-isolated-workspaces') } catch { return null }
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

/** Strict read for security-sensitive stores: missing is distinct from corrupt/unreadable. */
function readJsonStrict(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'missing' }
    return { status: 'corrupt' }
  }
  try { return { status: 'ok', value: JSON.parse(text.replace(/^\uFEFF/, '')) } }
  catch { return { status: 'corrupt' } }
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { const t = Date.now(); while (Date.now() - t < ms) {} }
}

function writeJsonFile(file, value) {
  const dir = path.dirname(file)
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  try { fs.renameSync(tmp, file) } catch {
    try { fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8') } finally { try { fs.unlinkSync(tmp) } catch {} }
  }
}

/**
 * Small cross-process lock (mkdir) with stale-lock recovery.
 * If the lock cannot be acquired, throws LOCK_UNAVAILABLE and never runs `fn`:
 * callers must fail closed instead of writing without mutual exclusion.
 */
function withFileLock(file, fn) {
  const lock = `${file}.lock`
  // Older builds accidentally appended `.lock` twice; honour a fresh legacy
  // lock directory as contention so mixed-version writers cannot race.
  const legacyLock = `${lock}.lock`
  const started = Date.now()
  let held = false
  while (Date.now() - started < 1800) {
    try {
      const legacy = fs.statSync(legacyLock)
      if (Date.now() - legacy.mtimeMs <= 12000) { sleepSync(12 + Math.floor(Math.random() * 12)); continue }
      try { fs.rmdirSync(legacyLock) } catch {}
    } catch {}
    try { fs.mkdirSync(lock); held = true; break } catch (err) {
      if (err?.code !== 'EEXIST') break
      try {
        const st = fs.statSync(lock)
        if (Date.now() - st.mtimeMs > 12000) { try { fs.rmdirSync(lock) } catch {} continue }
      } catch {}
      sleepSync(12 + Math.floor(Math.random() * 12))
    }
  }
  if (!held) {
    const err = new Error('文件锁不可用，已拒绝写入 / File lock unavailable')
    err.code = 'LOCK_UNAVAILABLE'
    throw err
  }
  try {
    return fn()
  } finally {
    try { fs.rmdirSync(lock) } catch {}
  }
}

function cleanText(value, max = 300) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, max)
}

// ── delegation tracking (target-space truth, written by space-delegate.js) ───

function delegationFile(mainHome, spaceId) {
  const dir = dataDir(mainHome)
  if (!dir || typeof spaceId !== 'string' || !SPACE_ID.test(spaceId)) return null
  return path.join(dir, `delegations-${spaceId}.json`)
}

/** Synchronous boolean: was this session created/continued through the authenticated delegate channel? */
export function isDelegated(mainHome, spaceId, sessionId) {
  return delegationRecord(mainHome, spaceId, sessionId) !== null
}

/** Validate the persisted delegation store shape; anything unexpected is corrupt, never reset. */
function inspectDelegationFile(file, spaceId) {
  const read = readJsonStrict(file)
  if (read.status !== 'ok') return read
  const doc = read.value
  if (!isObj(doc) || !isObj(doc.sessions)) return { status: 'corrupt' }
  if (doc.version !== undefined && doc.version !== 1) return { status: 'corrupt' }
  if (doc.spaceId !== undefined && doc.spaceId !== spaceId) return { status: 'corrupt' }
  for (const rec of Object.values(doc.sessions)) {
    if (!isObj(rec) || rec.delegated !== true) return { status: 'corrupt' }
  }
  return { status: 'ok', doc }
}

/**
 * A damaged delegation store must not fail open and silently turn a delegated
 * session into an ordinary one. Treat every session in that workspace as
 * delegated (with unknown origin) until the file is repaired.
 */
function corruptDelegationRecord(spaceId, sessionId) {
  return {
    sessionId, spaceId, delegated: true, corrupt: true,
    origin: null, chain: [], depth: 0, via: 'corrupt-store', firstAt: null, updatedAt: null,
  }
}

export function delegationRecord(mainHome, spaceId, sessionId) {
  if (typeof spaceId !== 'string' || !SPACE_ID.test(spaceId) || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null
  const file = delegationFile(mainHome, spaceId)
  if (!file) return null
  const state = inspectDelegationFile(file, spaceId)
  if (state.status === 'missing') return null
  if (state.status === 'corrupt') return corruptDelegationRecord(spaceId, sessionId)
  const doc = state.doc
  const rec = hasOwn(doc.sessions, sessionId) ? doc.sessions[sessionId] : null
  return rec && isObj(rec) && rec.delegated === true ? rec : null
}

function sanitizeOrigin(raw) {
  if (!isObj(raw)) return null
  const spaceId = typeof raw.spaceId === 'string' && SPACE_ID.test(raw.spaceId) ? raw.spaceId : null
  const sessionId = typeof raw.sessionId === 'string' && SESSION_ID.test(raw.sessionId) ? raw.sessionId : null
  if (!spaceId || !sessionId) return null
  return { spaceId, sessionId }
}

function sanitizeChain(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    const clean = sanitizeOrigin(item)
    if (!clean) continue
    if (out.some(x => x.spaceId === clean.spaceId && x.sessionId === clean.sessionId)) continue
    out.push(clean)
    if (out.length >= MAX_CHAIN) break
  }
  return out
}

/**
 * Record that a session in `spaceId` is a delegated (受托) session.
 * Only called from space-delegate.js inside the authenticated internal route; never from tool args.
 */
export function markDelegated(mainHome, spaceId, sessionId, meta = {}) {
  const file = delegationFile(mainHome, spaceId)
  if (!file || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null
  const origin = sanitizeOrigin(meta.origin)
  const chain = sanitizeChain(meta.chain)
  const now = new Date().toISOString()
  let saved = null
  const work = () => {
    const state = inspectDelegationFile(file, spaceId)
    // Damaged/unreadable stores fail closed: never overwrite them with an empty document.
    if (state.status === 'corrupt') return
    const doc = state.status === 'missing' ? { version: 1, spaceId, sessions: {} } : state.doc
    const prev = isObj(doc.sessions[sessionId]) ? doc.sessions[sessionId] : null
    const merged = []
    const add = p => { if (p && !merged.some(x => x.spaceId === p.spaceId && x.sessionId === p.sessionId)) merged.push(p) }
    if (origin) add(origin)
    for (const p of sanitizeChain(prev?.chain)) add(p)
    for (const p of chain) add(p)
    const finalOrigin = origin || sanitizeOrigin(prev?.origin)
    if (finalOrigin && merged[0]?.spaceId !== finalOrigin.spaceId || (finalOrigin && merged[0]?.sessionId !== finalOrigin.sessionId)) {
      // keep root first
      const idx = merged.findIndex(x => x.spaceId === finalOrigin.spaceId && x.sessionId === finalOrigin.sessionId)
      if (idx > 0) merged.unshift(...merged.splice(idx, 1))
      else if (idx < 0) merged.unshift(finalOrigin)
    }
    const next = {
      sessionId,
      spaceId,
      delegated: true,
      origin: finalOrigin || null,
      chain: merged.slice(0, MAX_CHAIN),
      depth: Math.max(1, merged.length),
      via: cleanText(meta.via || 'internal-delegate', 40) || 'internal-delegate',
      createdNew: meta.createdNew === true,
      firstAt: prev?.firstAt || now,
      updatedAt: now,
    }
    doc.version = 1
    doc.spaceId = spaceId
    doc.sessions[sessionId] = next
    // Delegation markers are security state: old sessions are never evicted.
    doc.updatedAt = now
    writeJsonFile(file, doc)
    saved = next
  }
  try { withFileLock(file, work) } catch { return null }
  return saved
}

// ── handoffs (回传): changes a delegate may not execute are returned to the origin conversation ──

function handoffsFile(mainHome) {
  const dir = dataDir(mainHome)
  return dir ? path.join(dir, 'handoffs.json') : null
}

export function recordHandoff(mainHome, item = {}) {
  const file = handoffsFile(mainHome)
  if (!file || !isObj(item)) return null
  const origin = sanitizeOrigin(item.origin)
  const from = sanitizeOrigin(item.from)
  const entry = {
    id: 'ho-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'),
    at: new Date().toISOString(),
    origin: origin || null,
    from: from || null,
    tool: cleanText(item.tool, 80),
    action: cleanText(item.action || '', 60),
    targets: Array.isArray(item.targets) ? item.targets.filter(t => typeof t === 'string' && (t === 'main' || SPACE_ID.test(t))).slice(0, 16) : [],
    reason: cleanText(item.reason || 'delegated', 60),
    summary: cleanText(item.summary || '', 500),
  }
  try {
    let kept = null
    withFileLock(file, () => {
      const state = readJsonStrict(file)
      if (state.status === 'corrupt') return
      const doc = state.status === 'missing' ? { version: 1, items: [] } : state.value
      if (!isObj(doc) || (doc.version !== undefined && doc.version !== 1) || (doc.items !== undefined && !Array.isArray(doc.items))) return
      if (!Array.isArray(doc.items)) doc.items = []
      const now = Date.now()
      // Collapse duplicates produced when both the source host and the owner deny the same attempt.
      const dup = [...doc.items].reverse().find(x => isObj(x) && x.tool === entry.tool && x.action === entry.action && x.reason === entry.reason &&
        x.from?.spaceId === entry.from?.spaceId && x.from?.sessionId === entry.from?.sessionId &&
        x.origin?.spaceId === entry.origin?.spaceId && x.origin?.sessionId === entry.origin?.sessionId &&
        Math.abs(now - Date.parse(x.at || 0)) < 30000)
      if (dup) { kept = dup; return }
      doc.version = 1
      doc.items.push(entry)
      if (doc.items.length > 400) doc.items = doc.items.slice(-400)
      doc.updatedAt = entry.at
      writeJsonFile(file, doc)
      kept = entry
    })
    return kept
  } catch { return null }
}

export function listHandoffs(mainHome, query = {}) {
  const file = handoffsFile(mainHome)
  if (!file) return []
  const doc = readJsonFile(file)
  let items = Array.isArray(doc?.items) ? doc.items.filter(isObj) : []
  if (isObj(query.origin)) {
    items = items.filter(i => i.origin && i.origin.spaceId === query.origin.spaceId && i.origin.sessionId === query.origin.sessionId)
  } else if (query.spaceId || query.sessionId) {
    items = items.filter(i => i.origin && (!query.spaceId || i.origin.spaceId === query.spaceId) && (!query.sessionId || i.origin.sessionId === query.sessionId))
  }
  return typeof query.limit === 'number' && query.limit > 0 ? items.slice(-query.limit) : items
}

// ── registry access ──────────────────────────────────────────────────────────

function readRegistryDoc(mainHome) {
  const dir = dataDir(mainHome)
  if (!dir) return null
  const next = readJsonFile(path.join(dir, 'registry.json'))
  if (next && isObj(next)) return next
  try {
    const legacy = readJsonFile(path.join(path.resolve(mainHome), 'plugin-data', 'dsh-workspaces', 'registry.json'))
    if (legacy && isObj(legacy)) return legacy
  } catch {}
  return null
}

export function makeAccessor(registry, mainHome) {
  return {
    get(id) {
      if (typeof id !== 'string' || !id || id === 'main') return null
      if (registry && typeof registry.get === 'function') {
        try { const rec = registry.get(id); if (rec && typeof rec === 'object') return { ...rec, id: rec.id || id } } catch {}
      }
      const doc = readRegistryDoc(mainHome)
      const rec = doc && isObj(doc.spaces) && hasOwn(doc.spaces, id) ? doc.spaces[id] : null
      return isObj(rec) ? { ...rec, id: rec.id || id } : null
    },
    list() {
      if (registry && typeof registry.list === 'function') {
        try { const items = registry.list({ includeArchived: true }); if (Array.isArray(items)) return items.filter(isObj) } catch {}
      }
      const doc = readRegistryDoc(mainHome)
      const spaces = doc && isObj(doc.spaces) ? doc.spaces : {}
      return Object.entries(spaces).filter(([, rec]) => isObj(rec)).map(([id, rec]) => ({ ...rec, id: rec.id || id }))
    },
  }
}

export function inboundOf(record) {
  if (!record) return 'open'
  const p = policyOf(record)
  return p.inbound === 'hidden' || p.inbound === 'protected' ? p.inbound : 'open'
}

export function sourcePolicyOf(accessor, sourceId) {
  if (sourceId === 'main') return { main: true, outbound: 'manage', inbound: 'open', legacy: false, archived: false, record: null }
  const record = accessor.get(sourceId)
  if (!record) return null
  const p = policyOf(record)
  return {
    main: false,
    outbound: p.outbound,
    inbound: p.inbound,
    legacy: p.legacy === true,
    archived: record.archived === true,
    record,
  }
}

export function hiddenSpaceIds(accessor, viewerId = 'main') {
  const set = new Set()
  for (const rec of accessor.list()) {
    if (!rec || typeof rec.id !== 'string' || rec.id === viewerId) continue
    if (inboundOf(rec) === 'hidden') set.add(rec.id)
  }
  return set
}

function lookupAlias(mainHome, alias) {
  if (typeof alias !== 'string' || !alias.trim()) return null
  const dir = dataDir(mainHome)
  if (!dir) return null
  const doc = readJsonFile(path.join(dir, 'team-board.json'))
  const aliases = doc && isObj(doc.aliases) ? doc.aliases : null
  if (!aliases) return null
  for (const [key, value] of Object.entries(aliases)) {
    if (!isObj(value)) continue
    const lower = alias.trim().toLowerCase()
    if (key === alias || value.alias === alias || key.toLowerCase() === lower || String(value.alias || '').toLowerCase() === lower) {
      return { spaceId: typeof value.spaceId === 'string' ? value.spaceId : null, sessionId: typeof value.sessionId === 'string' ? value.sessionId : null }
    }
  }
  return null
}

// ── call classification ──────────────────────────────────────────────────────

function classifyCall(tool, rawArgs, sourceId) {
  const a = isObj(rawArgs) ? rawArgs : {}
  const norm = id => (id === 'self' && sourceId !== 'main') ? sourceId : id
  const rawAction = typeof a.action === 'string' ? a.action : ''
  const cls = { tool, action: rawAction, ops: [], targets: [], aggregate: false, aggregateKind: null, unrecognized: false, delegate: null, delegateStatus: null, resource: null }
  const push = (target, kind, extra = {}) => {
    const t = typeof target === 'string' ? target : null
    cls.ops.push({ target: t, kind, ...extra })
    if (t) cls.targets.push(t)
  }
  switch (tool) {
    case 'workspaces_list':
      if (a.spaceId !== undefined && a.spaceId !== null) push(norm(a.spaceId), 'read')
      else { cls.aggregate = true; cls.aggregateKind = 'list' }
      break
    case 'workspaces_catalog':
    case 'workspaces_local_tools':
      push(null, 'read', { publicCatalog: true })
      break
    case 'workspaces_templates':
      if (['', 'list', 'get'].includes(rawAction)) push(null, 'read', { publicCatalog: true })
      else push(norm(a.spaceId ?? 'main'), 'admin')
      break
    case 'workspaces_create':
      push(null, 'admin', { create: true })
      break
    case 'workspaces_update':
      push(norm(a.spaceId ?? sourceId), 'write')
      break
    case 'workspaces_lifecycle':
    case 'workspaces_archive_delete':
      push(norm(a.spaceId), 'admin')
      break
    case 'workspaces_snapshots':
      push(norm(a.spaceId), rawAction === 'rollback' ? 'write' : 'read')
      break
    case 'workspaces_in_space_dirs':
      push(norm(a.spaceId), !rawAction || rawAction === 'list' ? 'read' : 'write')
      break
    case 'workspaces_context':
      push(norm(a.spaceId), ['save_space', 'save_session', 'reset'].includes(rawAction) ? 'write' : 'read')
      break
    case 'workspaces_tool_gate':
      push(norm(a.spaceId), ['set_l3', 'sync_mcp'].includes(rawAction) ? 'write' : 'read')
      break
    case 'workspaces_ledger':
      push(norm(a.spaceId), ['configure', 'init'].includes(rawAction) ? 'write' : 'read')
      break
    case 'workspaces_app_settings': {
      const profile = rawAction === 'main_profile' || rawAction === 'space_extension' || a.profile !== undefined
      if (Array.isArray(a.spaceIds)) {
        for (const id of a.spaceIds) push(norm(id), 'write')
      } else if (profile) {
        push(norm(a.spaceId ?? 'main'), 'write')
      } else if (['read_space_settings', 'list_syncable_plugins'].includes(rawAction)) {
        push(norm(a.spaceId ?? sourceId), 'read')
      } else {
        push(norm(a.spaceId ?? 'main'), 'write')
      }
      break
    }
    case 'workspaces_sessions': {
      const readActs = ['list', 'search', 'read', 'capabilities', 'preset_detail']
      if (readActs.includes(rawAction)) {
        if (a.spaceId !== undefined && a.spaceId !== null) push(norm(a.spaceId), 'read')
        else { cls.aggregate = true; cls.aggregateKind = 'sessions' }
      } else if (rawAction === 'roles') {
        const ro = typeof a.roleAction === 'string' ? a.roleAction : 'list'
        const kind = ['list', 'preview', 'check-import', 'roster'].includes(ro) ? 'read' : 'write'
        push(a.spaceId !== undefined && a.spaceId !== null ? norm(a.spaceId) : 'main', kind)
      } else {
        // set_default_preset / configure / rename / fork / archive / studio / unknown → treat as write
        push(a.spaceId !== undefined && a.spaceId !== null ? norm(a.spaceId) : 'main', 'write')
      }
      break
    }
    case 'workspaces_events': {
      const ro = ['list', 'history'].includes(rawAction)
      push(a.spaceId !== undefined && a.spaceId !== null ? norm(a.spaceId) : null, ro ? 'read' : 'approval')
      if (ro && (a.spaceId === undefined || a.spaceId === null)) cls.aggregate = true
      break
    }
    case 'workspaces_doctor':
      if (a.spaceId !== undefined && a.spaceId !== null) push(norm(a.spaceId), 'read')
      else { cls.aggregate = true; cls.aggregateKind = 'generic' }
      break
    case 'workspaces_secret_input':
      push(null, 'secret')
      break
    case 'workspaces_team_tasks': {
      const act = rawAction || 'list'
      if (['list', 'get', 'aliases_list', 'settings_get'].includes(act)) {
        const explicit = (act === 'aliases_list' || act === 'settings_get') && a.spaceId !== undefined && a.spaceId !== null ? norm(a.spaceId) : null
        push(explicit, 'read', { boardRead: true })
      }
      else if (act === 'settings_update_global') push('main', 'admin')
      else if (act === 'settings_update_space') push(norm(a.spaceId ?? sourceId), 'admin')
      else push(null, 'collab', { boardTask: true })
      break
    }
    case 'workspaces_delegate': {
      push(null, 'collab', { delegate: true })
      const ids = []
      if (a.spaceId !== undefined && a.spaceId !== null) ids.push(norm(a.spaceId))
      const aliases = []
      if (typeof a.alias === 'string' && a.alias) aliases.push(a.alias)
      if (Array.isArray(a.tasks)) {
        for (const item of a.tasks) {
          if (!isObj(item)) continue
          if (item.spaceId !== undefined && item.spaceId !== null) ids.push(norm(item.spaceId))
          if (typeof item.alias === 'string' && item.alias) aliases.push(item.alias)
        }
      }
      cls.delegate = { spaceIds: ids, aliases }
      cls.targets.push(...ids)
      break
    }
    case 'workspaces_delegate_status': {
      const act = rawAction || ((a.sessionId || a.alias) ? 'status' : 'roster')
      if (act === 'respond') push(null, 'approval')
      else if (act === 'abort') push(null, 'collab')
      else push(null, 'read', { boardRead: true })
      const ids = []
      if (a.spaceId !== undefined && a.spaceId !== null) ids.push(norm(a.spaceId))
      if (Array.isArray(a.targets)) for (const item of a.targets) if (isObj(item) && item.spaceId !== undefined && item.spaceId !== null) ids.push(norm(item.spaceId))
      const targets = Array.isArray(a.targets) ? a.targets.filter(isObj).map(item => ({
        spaceId: item.spaceId !== undefined && item.spaceId !== null ? norm(item.spaceId) : null,
        sessionId: typeof item.sessionId === 'string' ? item.sessionId : null,
        alias: typeof item.alias === 'string' ? item.alias : null,
      })) : []
      cls.delegateStatus = {
        action: act,
        spaceId: a.spaceId !== undefined && a.spaceId !== null ? norm(a.spaceId) : null,
        sessionId: typeof a.sessionId === 'string' ? a.sessionId : null,
        alias: typeof a.alias === 'string' ? a.alias : null,
        targets,
      }
      cls.targets.push(...ids)
      break
    }
    case 'workspaces_pool_install': {
      const act = rawAction || 'list'
      const isRead = POOL_INSTALL_READ.includes(act)
      cls.poolInstall = { action: act, isRead }
      if (isRead) push(null, 'read')
      else push(null, 'resource', { resourceWrite: true, poolWide: true })
      break
    }
    case 'workspaces_resources': {
      const act = rawAction || 'list'
      const tid = a.targetId !== undefined && a.targetId !== null ? norm(a.targetId) : null
      cls.resource = { action: act, id: a.id, targetId: tid, mode: a.mode, enabled: a.enabled, visibility: a.visibility }
      if (act === 'list') { cls.aggregate = true; cls.aggregateKind = 'resources'; push(tid, 'read') }
      else if (act === 'bind' || act === 'unbind') push(tid, 'resource', { resourceWrite: true })
      else if (act === 'enable') push(tid, 'resource', { resourceWrite: true, poolWide: !tid })
      else if (act === 'visibility' || act === 'publish' || act === 'reconnect') push(null, 'resource', { resourceWrite: true, poolWide: true })
      else if (act === 'test') push(tid, 'resource', { resourceWrite: false })
      else push(null, 'resource', { resourceWrite: true, poolWide: true })
      if (tid) cls.targets.push(tid)
      break
    }
    default:
      cls.unrecognized = true
  }
  return cls
}

// ── result scrubbing: hidden spaces only expose name + hidden marker ─────────

function hiddenStub(rec) {
  return { id: String(rec?.id || ''), name: String(rec?.name || ''), inbound: 'hidden', hidden: true }
}

const HIDDEN_REF_FIELDS = Object.freeze(['spaceId', 'ownerSpaceId', 'originSpaceId', 'sourceId', 'targetSpaceId', 'targetId', 'fromSpaceId', 'toSpaceId', 'scopeSpaceId'])
const HIDDEN_MESSAGE = 'HIDDEN_TARGET: 目标空间处于隐身状态，外部 AI 不可访问 / Target workspace is hidden'

function looksLikeSpaceRecord(item) {
  return isObj(item) && typeof item.id === 'string' && (typeof item.primaryDir === 'string' || typeof item.isolationMode === 'string' || typeof item.experienceMode === 'string' || item.inbound !== undefined)
}

/** Replace a successful payload about a hidden target with a content-free denial. */
function blockHiddenPayload(payload) {
  for (const key of Object.keys(payload)) delete payload[key]
  Object.assign(payload, { ok: false, code: 'HIDDEN_TARGET', error: HIDDEN_MESSAGE, text: HIDDEN_MESSAGE })
  return payload
}

function carriesHiddenRef(item, hiddenIds, sourceId) {
  for (const f of HIDDEN_REF_FIELDS) {
    if (typeof item?.[f] === 'string' && item[f] !== sourceId && hiddenIds.has(item[f])) return true
  }
  return false
}

/** Recursive scrub for aggregate/default payloads. Undefined means "drop this value entirely". */
function deepScrub(value, hiddenIds, sourceId, selfOnly, depth = 0) {
  if (depth > 10 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const out = []
    for (const item of value) {
      if (!isObj(item)) { out.push(item); continue }
      let drop = false
      for (const f of ['spaceId', 'ownerSpaceId', 'originSpaceId', 'sourceId']) {
        if (typeof item[f] === 'string' && item[f] !== sourceId) {
          if (hiddenIds.has(item[f])) drop = true
          if (selfOnly && sourceId !== 'main') drop = true
        }
      }
      if (typeof item.sourceId === 'string' && item.sourceId !== sourceId && selfOnly && sourceId !== 'main') drop = true
      if (drop) continue
      if (looksLikeSpaceRecord(item) && item.id !== sourceId) {
        if (hiddenIds.has(item.id)) { out.push(hiddenStub(item)); continue }
        if (selfOnly && sourceId !== 'main') continue
      }
      const scrubbed = deepScrub(item, hiddenIds, sourceId, selfOnly, depth + 1)
      if (scrubbed !== undefined) out.push(scrubbed)
    }
    return out
  }
  if (carriesHiddenRef(value, hiddenIds, sourceId)) return undefined
  if (looksLikeSpaceRecord(value) && value.id !== sourceId) {
    if (hiddenIds.has(value.id)) return hiddenStub(value)
    if (selfOnly && sourceId !== 'main') return undefined
  }
  for (const key of Object.keys(value)) {
    const v = value[key]
    if (hiddenIds.has(key) && key !== sourceId) { delete value[key]; continue }
    if (key === 'spaceIds' && Array.isArray(v)) { value[key] = v.filter(id => !(typeof id === 'string' && id !== sourceId && hiddenIds.has(id))); continue }
    if (key === 'space' && isObj(v) && v.id !== sourceId) {
      if (hiddenIds.has(v.id)) { value[key] = hiddenStub(v); continue }
      if (selfOnly && sourceId !== 'main') { delete value[key]; continue }
    }
    if (selfOnly && sourceId !== 'main' && ['spaceId', 'ownerSpaceId', 'originSpaceId', 'sourceId'].includes(key) && typeof v === 'string' && v !== sourceId) {
      delete value[key]
      continue
    }
    if (v && typeof v === 'object') {
      const next = deepScrub(v, hiddenIds, sourceId, selfOnly, depth + 1)
      if (next === undefined) delete value[key]
      else if (next !== v) value[key] = next
    }
  }
  return value
}

/**
 * Remove hidden spaces (and, for the self-only tier, other spaces) from a tool payload.
 * Mutates `payload` in place and returns it.
 */
export function scrubPayload(tool, payload, info = {}) {
  if (!isObj(payload)) return payload
  const hiddenIds = info.hiddenIds instanceof Set ? info.hiddenIds : new Set(Array.isArray(info.hiddenIds) ? info.hiddenIds : [])
  const sourceId = typeof info.sourceId === 'string' ? info.sourceId : 'main'
  const selfOnly = info.selfOnly === true
  const ownership = info.ownership && typeof info.ownership.allow === 'function' ? info.ownership : null
  const dropId = id => typeof id === 'string' && id !== sourceId && hiddenIds.has(id)
  // A single-target response about a workspace that is hidden (or became hidden
  // while the tool was running, including a bare-UUID session read) is cut whole.
  if (dropId(payload.spaceId) || (isObj(payload.space) && dropId(payload.space.id))) {
    return blockHiddenPayload(payload)
  }
  if (tool !== 'workspaces_resources' && dropId(payload.sourceId)) {
    return blockHiddenPayload(payload)
  }
  const scrubList = (arr, fields) => {
    if (!Array.isArray(arr)) return arr
    return arr.filter(item => {
      if (!isObj(item)) return true
      for (const f of fields) if (dropId(item[f])) return false
      if (selfOnly && sourceId !== 'main') {
        const sid = item.spaceId || item.ownerSpaceId
        if (typeof sid === 'string' && sid !== sourceId) return false
      }
      if (ownership && !ownership.allow(item)) return false
      return true
    })
  }
  switch (tool) {
    case 'workspaces_list': {
      if (Array.isArray(payload.spaces)) {
        payload.spaces = payload.spaces.map(sp => {
          if (!isObj(sp)) return sp
          if (selfOnly && sourceId !== 'main' && sp.id !== sourceId) return null
          if (dropId(sp.id)) return hiddenStub(sp)
          return sp
        }).filter(Boolean)
      }
      break
    }
    case 'workspaces_sessions': {
      if (Array.isArray(payload.sessions)) payload.sessions = scrubList(payload.sessions, ['spaceId'])
      if (Array.isArray(payload.warnings)) payload.warnings = scrubList(payload.warnings, ['spaceId'])
      if (Array.isArray(payload.recentSessions)) payload.recentSessions = scrubList(payload.recentSessions, ['spaceId'])
      if (Array.isArray(payload.recentSessionWarnings)) payload.recentSessionWarnings = scrubList(payload.recentSessionWarnings, ['spaceId'])
      if (selfOnly && sourceId !== 'main' && typeof payload.spaceId === 'string' && payload.spaceId !== sourceId) {
        payload.spaceId = null; payload.spaceName = ''; payload.recentMessages = []; payload.sessions = []
      }
      break
    }
    case 'workspaces_delegate': {
      if (Array.isArray(payload.results)) payload.results = scrubList(payload.results, ['spaceId'])
      break
    }
    case 'workspaces_delegate_status': {
      if (Array.isArray(payload.roster)) payload.roster = scrubList(payload.roster, ['spaceId'])
      if (Array.isArray(payload.results)) payload.results = scrubList(payload.results, ['spaceId'])
      if (isObj(payload.first)) {
        if (dropId(payload.first.spaceId) || dropId(payload.first.targetSpaceId)) return blockHiddenPayload(payload)
        if (ownership && !ownership.allow(payload.first)) delete payload.first
      }
      break
    }
    case 'workspaces_events': {
      for (const k of ['events', 'items', 'history', 'pending']) if (Array.isArray(payload[k])) payload[k] = scrubList(payload[k], ['spaceId'])
      break
    }
    case 'workspaces_team_tasks': {
      for (const k of ['tasks', 'aliases', 'results']) if (Array.isArray(payload[k])) payload[k] = scrubList(payload[k], ['spaceId', 'ownerSpaceId'])
      if (isObj(payload.task) && dropId(payload.task.ownerSpaceId)) delete payload.task
      if (isObj(payload.settings)) {
        const cleaned = deepScrub(payload.settings, hiddenIds, sourceId, selfOnly)
        if (cleaned === undefined) delete payload.settings
        else payload.settings = cleaned
      }
      break
    }
    case 'workspaces_pool_install':
      break
    case 'workspaces_resources': {
      if (Array.isArray(payload.rows)) {
        payload.rows = payload.rows.filter(row => isObj(row) && !(typeof row.sourceId === 'string' && row.sourceId !== sourceId && hiddenIds.has(row.sourceId)) && !(selfOnly && sourceId !== 'main' && typeof row.sourceId === 'string' && row.sourceId !== sourceId && row.sourceId !== 'pool')).map(row => {
          if (Array.isArray(row.bindings)) row.bindings = row.bindings.filter(b => isObj(b) && !(hiddenIds.has(b.spaceId) && b.spaceId !== sourceId) && !(selfOnly && sourceId !== 'main' && b.spaceId !== sourceId))
          return row
        })
      }
      if (Array.isArray(payload.spaces)) {
        payload.spaces = payload.spaces.map(sp => isObj(sp) && dropId(sp.id) ? hiddenStub(sp) : sp).filter(sp => !(selfOnly && sourceId !== 'main' && sp?.id !== sourceId))
      }
      if (isObj(payload.row)) {
        if (typeof payload.row.sourceId === 'string' && hiddenIds.has(payload.row.sourceId) && payload.row.sourceId !== sourceId) delete payload.row
        else if (Array.isArray(payload.row.bindings)) payload.row.bindings = payload.row.bindings.filter(b => isObj(b) && !(hiddenIds.has(b.spaceId) && b.spaceId !== sourceId) && !(selfOnly && sourceId !== 'main' && b.spaceId !== sourceId))
      }
      break
    }
    default: {
      const cleaned = deepScrub(payload, hiddenIds, sourceId, selfOnly)
      if (cleaned === undefined) return blockHiddenPayload(payload)
    }
  }
  return payload
}

// ── execution context (AsyncLocalStorage) for trusted origin propagation ─────

export function currentExecution() {
  return executionStore.getStore() || null
}

export function runWithExecution(context, fn) {
  return executionStore.run(context, fn)
}

// ── evaluateAccess ───────────────────────────────────────────────────────────

const HANDOFF_TEXT = '本会话是受托会话：跨实例管理、审批与公共资源变更不会由受托方直接执行，须回传给最初由人发起的对话，由它按自身权限和审批执行 / Delegated sessions cannot perform cross-instance, approval or public-resource changes; the request is handed back to the originating human-initiated conversation.'

function fail(code, zh, en, extra = {}) {
  const text = `${code}: ${zh} / ${en}`
  return { allow: false, code, text, error: text, write: false, targets: [], ...extra }
}

function resolveItem(mainHome, item) {
  let spaceId = typeof item.spaceId === 'string' ? item.spaceId : null
  let sessionId = typeof item.sessionId === 'string' ? item.sessionId : null
  if ((!spaceId || !sessionId) && typeof item.alias === 'string' && item.alias) {
    const found = lookupAlias(mainHome, item.alias)
    if (found) { spaceId = spaceId || found.spaceId; sessionId = sessionId || found.sessionId }
  }
  return { spaceId, sessionId }
}

function ownsDelegation(mainHome, actor, item) {
  const { spaceId, sessionId } = resolveItem(mainHome, item)
  if (!spaceId || !sessionId) return false
  const rec = delegationRecord(mainHome, spaceId, sessionId)
  if (!rec) return false
  const pairs = []
  if (rec.origin) pairs.push(rec.origin)
  if (Array.isArray(rec.chain)) pairs.push(...rec.chain)
  return pairs.some(p => p && p.spaceId === actor.spaceId && p.sessionId === actor.sessionId)
}

/**
 * Decide whether an AI actor (main assistant or a workspace assistant) may execute `tool`/`args`.
 * Pure read-only apart from recording a handoff entry when a delegated session attempts a change.
 */
export function evaluateAccess(options = {}) {
  const { registry, mainHome, sourceId = 'main', sessionId, tool, args } = options
  if (typeof sourceId !== 'string' || !sourceId || (sourceId !== 'main' && !SPACE_ID.test(sourceId))) {
    return fail('UNKNOWN_SOURCE', '来源无效', 'Invalid source')
  }
  if (typeof tool !== 'string' || !tool) return fail('INVALID_ARGUMENT', '缺少工具名', 'Missing tool name')
  const accessor = makeAccessor(registry, mainHome)
  const sourcePolicy = sourcePolicyOf(accessor, sourceId)
  if (!sourcePolicy) return fail('UNKNOWN_SOURCE', '来源空间不存在或已删除', 'Unknown or removed source workspace')
  if (!sourcePolicy.main && sourcePolicy.archived) return fail('UNKNOWN_SOURCE', '来源空间已归档，跨空间入口已停用', 'Source workspace is archived')
  const legacySource = sourcePolicy.legacy === true
  const delegatedRec = typeof sessionId === 'string' && sessionId ? delegationRecord(mainHome, sourceId, sessionId) : null
  const delegated = delegatedRec !== null
  const origin = sanitizeOrigin(delegatedRec?.origin)
  const chain = sanitizeChain(delegatedRec?.chain)
  const actor = { id: sourceId, human: false, hall: false, delegated }
  const hidden = hiddenSpaceIds(accessor, sourceId)
  const selfOnly = sourceId !== 'main' && sourcePolicy.outbound === 'self'
  const cls = classifyCall(tool, args, sourceId)
  const a = isObj(args) ? args : {}
  const norm = id => (id === 'self' && sourceId !== 'main') ? sourceId : id

  const base = {
    allow: false, actor, delegated, origin, chain, legacySource,
    policy: { outbound: sourcePolicy.outbound, inbound: sourcePolicy.inbound, legacy: legacySource, main: sourcePolicy.main },
    action: cls.action, tool,
    scrub: { hiddenIds: hidden, sourceId, selfOnly, ownership: null },
  }
  const deny = (code, zh, en, extra = {}) => ({
    ...base, ...fail(code, zh, en, extra),
    scrub: base.scrub, actor, policy: base.policy, legacySource, delegated, origin, chain,
  })
  const allow = (extra = {}) => ({
    ...base, allow: true, code: 'ALLOW', text: 'allowed', error: null, write: false, targets: [...new Set(cls.targets.filter(Boolean))], ...extra,
  })

  // ── unknown tools: only the main assistant (non-delegated) passes through ──
  if (cls.unrecognized) {
    if (sourceId === 'main' && !delegated) return allow({ write: false })
    return deny('UNKNOWN_TOOL', '该工具不在此来源的可用范围', 'Tool is not available to this source')
  }

  // ── extra tools (delegate/status/resources) exist only for modern workspaces ──
  const isExtra = EXTRA_TOOLS.includes(tool)
  if (isExtra && sourceId !== 'main' && legacySource) {
    return deny('LEGACY_TOOLSET', '旧版空间沿用旧对等工具集，不包含该工具', 'Legacy workspaces keep the legacy peer toolset')
  }

  // ── 1. delegated sessions: changes are handed back to the origin conversation ──
  if (delegated) {
    const targets = [...new Set(cls.targets.filter(Boolean))]
    // Q115: saving in the delegated workspace's own settings stays local self-management;
    // only cross-instance management and explicit public-pool changes are handed back.
    const isLocalSelfOp = op => {
      if (sourceId === 'main') return false // a delegated main session is never local self-management
      if (op.kind === 'write' && op.target === sourceId) return true
      if (op.kind === 'admin' && !op.create && op.target === sourceId) return true
      if (op.kind === 'resource' && op.target === sourceId && ['bind', 'unbind', 'enable'].includes(cls.resource?.action || cls.action)) return true
      return false
    }
    for (const op of cls.ops) {
      if (op.kind === 'approval') {
        return deny('APPROVAL_FORBIDDEN', '受托会话不能审批或代为回应权限审批', 'A delegated session cannot approve or answer approval prompts for another instance')
      }
      if (op.kind === 'write' || op.kind === 'admin' || (op.kind === 'resource' && op.resourceWrite !== false)) {
        if (isLocalSelfOp(op)) continue
        const entry = recordHandoff(mainHome, { origin, from: { spaceId: sourceId, sessionId }, tool, action: cls.action, targets, reason: 'delegated', summary: `${tool} ${cls.action || ''}`.trim() })
        return deny('DELEGATED_HANDOFF', `${HANDOFF_TEXT}${entry?.id ? `（回传请求 ${entry.id}）` : ''}`, 'Handed back to the originating conversation', { write: true, targets, handoff: entry?.id || null })
      }
    }
    if (tool === 'workspaces_delegate_status' && cls.action === 'respond') {
      return deny('APPROVAL_FORBIDDEN', '受托会话不能代为回应权限审批', 'A delegated session cannot answer approval prompts')
    }
  }

  // ── 2. resource-center tool ──
  if (cls.resource) {
    const r = cls.resource
    if (!RESOURCE_ACTIONS.includes(r.action)) return deny('INVALID_ACTION', '不支持的资源操作', 'Unsupported resource action')
    if (typeof r.id === 'string' && r.id.length > 512) return deny('INVALID_ARGUMENT', '资源 ID 过长', 'Resource id too long')
    if (sourceId !== 'main') {
      const out = sourcePolicy.outbound
      const target = r.targetId
      if (r.action !== 'list') {
        if (target && target !== sourceId && target !== 'pool') {
          if (target === 'main') {
            // Q47: an ordinary (non-delegated) local session with manage tier may apply to change main.
            if (delegated || out !== 'manage') return deny('MAIN_LOCAL_ONLY', '主端资源由人直接发起的本地对话或大厅管理', 'Main resources are managed by humans in the main app or hall')
          } else if (target === sourceId) { /* self */ } else {
            const rec = accessor.get(target)
            if (!rec) return deny('INVALID_TARGET', '目标空间不存在', 'Unknown target workspace')
            if (inboundOf(rec) === 'hidden' || hidden.has(target)) return deny('HIDDEN_TARGET', '目标空间处于隐身状态，外部 AI 不可访问', 'Target workspace is hidden')
            if (inboundOf(rec) === 'protected') return deny('PROTECTED_TARGET', '目标空间开启了防改，外部 AI 不能修改其绑定或资源', 'Target workspace is protected against external changes')
            if (out !== 'manage') return deny('OUTBOUND_TIER', '当前对外档位不能在其他空间绑定、启用或调整资源', 'Outbound tier cannot bind or enable resources for another workspace')
          }
        }
        if (out === 'self') {
          const selfTarget = target === sourceId
          const allowed = selfTarget && ['bind', 'unbind', 'enable', 'test'].includes(r.action)
          if (!allowed) return deny('OUTBOUND_TIER', '仅自己档位只能查看公共目录并把资源引入到自己，不能变更公共服务、发布或调整其他空间', 'Self-only tier may browse the catalog and import resources to itself only')
        }
      }
    }
  }

  // ── 2b. pool-install tool (Q9/C3: collab+ normal & isolated allowed; self/delegated denied for writes) ──
  if (cls.poolInstall) {
    if (sourceId !== 'main' && !cls.poolInstall.isRead) {
      if (sourcePolicy.outbound === 'self') {
        return deny('OUTBOUND_TIER', '仅自己档位不能向公共资源池安装或修改资源，请切至 collab 或 manage 档', 'Self-only tier cannot install or modify public pool resources')
      }
    }
  }

  // ── 3. generic per-operation rules ──
  let write = false
  let mainLocalRequest = false
  for (const op of cls.ops) {
    const t = op.target === 'self' ? sourceId : op.target
    if (op.kind === 'resource') { if (op.resourceWrite !== false) write = true; continue }
    if (op.kind === 'read') {
      if (op.publicCatalog) continue
      if (op.boardRead) {
        if (sourceId !== 'main' && sourcePolicy.outbound === 'self') return deny('OUTBOUND_TIER', '仅自己档位不能读取跨空间协作信息', 'Self-only tier cannot read cross-space collaboration data')
        if (t && t !== 'main' && t !== sourceId && hidden.has(t)) return deny('HIDDEN_TARGET', '目标空间处于隐身状态，外部 AI 不可访问', 'Target workspace is hidden')
        continue
      }
      if (t === null) continue
      if (t === 'main') {
        if (sourceId !== 'main' && sourcePolicy.outbound === 'self') return deny('OUTBOUND_TIER', '仅自己档位不能读取其他实例', 'Self-only tier cannot read other instances')
        continue
      }
      if (t === sourceId) continue
      if (hidden.has(t)) return deny('HIDDEN_TARGET', '目标空间处于隐身状态，外部 AI 不可访问，仅可见名称与隐身标记', 'Target workspace is hidden')
      if (sourcePolicy.outbound === 'self') return deny('OUTBOUND_TIER', '仅自己档位不能读取其他实例', 'Self-only tier cannot read other instances')
      continue
    }
    if (op.kind === 'secret') {
      if (sourceId !== 'main') return deny('OUTBOUND_TIER', '仅主端可使用盲输密钥', 'Secret input is only available in the main app')
      continue
    }
    if (op.kind === 'approval') {
      if (sourceId === 'main' && !delegated) continue
      return deny('APPROVAL_FORBIDDEN', '只有人直接发起的主端对话可处理变更审批', 'Only a human-initiated main conversation may resolve change approvals')
    }
    if (op.kind === 'write' || op.kind === 'admin') {
      write = true
      if (op.create) {
        if (sourcePolicy.outbound !== 'manage') return deny('OUTBOUND_TIER', '当前对外档位不能新建空间', 'Outbound tier cannot create workspaces')
        continue
      }
      if (t === null) {
        if (sourceId === 'main') continue
        if (tool === 'workspaces_team_tasks' && (legacySource || sourcePolicy.outbound === 'manage')) continue
        return deny('OUTBOUND_TIER', '该操作仅主端可执行', 'This operation is only available in the main app')
      }
      if (t === 'main') {
        if (sourceId === 'main') continue
        if (delegated) {
          // Defense in depth: a delegated session can never directly change main (Q47).
          return deny('DELEGATED_HANDOFF', HANDOFF_TEXT, 'Handed back to the originating conversation', { write: true })
        }
        if (legacySource) continue // legacy workspaces keep their existing main-management capability
        if (sourcePolicy.outbound === 'manage') { mainLocalRequest = true; continue } // Q47
        return deny('MAIN_LOCAL_ONLY', '主端设置只能由人直接发起的本地对话修改，空间不能代改主端', 'Main settings can only be changed by a human-initiated local conversation in the main app')
      }
      if (t === sourceId) {
        // Self-management / importing into itself stays available in every tier.
        continue
      }
      if (hidden.has(t)) return deny('HIDDEN_TARGET', '目标空间处于隐身状态，外部 AI 不可访问', 'Target workspace is hidden')
      if (sourcePolicy.outbound !== 'manage') return deny('OUTBOUND_TIER', '当前对外档位不能管理其他空间', 'Outbound tier does not permit managing other workspaces')
      const targetRec = accessor.get(t)
      if (!targetRec) return deny('INVALID_TARGET', '目标空间不存在', 'Unknown target workspace')
      if (inboundOf(targetRec) === 'hidden') return deny('HIDDEN_TARGET', '目标空间处于隐身状态，外部 AI 不可访问', 'Target workspace is hidden')
      if (inboundOf(targetRec) === 'protected') return deny('PROTECTED_TARGET', '目标空间开启了防改，外部 AI 不能修改', 'Target workspace is protected against external changes')
      continue
    }
    if (op.kind === 'collab') {
      if (op.delegate) {
        if (sourcePolicy.outbound === 'self') return deny('OUTBOUND_TIER', '仅自己档位不能发起委托', 'Self-only tier cannot delegate')
        if (delegated) {
          if (!origin) return deny('ORIGIN_UNVERIFIED', '无法核定最初发起方，不能继续转委托', 'Origin conversation cannot be verified')
          const originPolicy = sourcePolicyOf(accessor, origin.spaceId)
          if (!originPolicy || !['collab', 'manage'].includes(originPolicy.outbound)) {
            return deny('ORIGIN_TIER', '最初发起方当前没有协作/委托权限，第三方委托不成立', 'The originating conversation no longer has collaboration permission')
          }
        }
      }
      if (op.boardTask && sourcePolicy.outbound === 'self') return deny('OUTBOUND_TIER', '仅自己档位不能操作跨空间协作任务板', 'Self-only tier cannot operate the collaboration task board')
      if (sourceId !== 'main' && tool === 'workspaces_team_tasks' && !legacySource && sourcePolicy.outbound === 'self') return deny('OUTBOUND_TIER', '仅自己档位不能操作跨空间协作任务板', 'Self-only tier cannot operate the collaboration task board')
      continue
    }
  }
  if (cls.delegateStatus && cls.delegateStatus.action === 'abort') write = true

  // ── 4. delegate targets ──
  if (cls.delegate) {
    const targets = new Set(cls.delegate.spaceIds)
    let unresolvedAlias = false
    for (const alias of cls.delegate.aliases) {
      const found = lookupAlias(mainHome, alias)
      if (found?.spaceId) targets.add(found.spaceId)
      else unresolvedAlias = true
    }
    if (!targets.size && !unresolvedAlias) return deny('INVALID_ARGUMENT', '委托缺少目标空间或别名', 'Delegation requires a target workspace or alias')
    for (const t of targets) {
      if (t === sourceId) return deny('INVALID_TARGET', '不能向自己发起委托', 'Cannot delegate to the calling workspace itself')
      if (t === 'main') return deny('MAIN_LOCAL_ONLY', '主端不接受跨空间委托会话', 'The main app does not accept delegated sessions')
      const rec = accessor.get(t)
      if (!rec) return deny('INVALID_TARGET', '目标空间不存在', 'Unknown target workspace')
      if (rec.archived === true) return deny('INVALID_TARGET', '目标空间已归档，无法委托', 'Target workspace is archived')
      if (hidden.has(t) || inboundOf(rec) === 'hidden') return deny('HIDDEN_TARGET', '隐身空间不接受委托，外部 AI 只见名称与隐身标记', 'Hidden workspace does not accept delegation')
      if (!cls.targets.includes(t)) cls.targets.push(t)
    }
  }

  // ── 5. delegate status: hidden targets + ownership of one's own delegations ──
  if (cls.delegateStatus) {
    for (const t of cls.targets) {
      if (t && t !== 'main' && t !== sourceId && hidden.has(t)) return deny('HIDDEN_TARGET', '目标空间处于隐身状态，外部 AI 不可访问', 'Target workspace is hidden')
    }
    const adminViewer = sourceId === 'main' && !delegated
    if (!adminViewer) {
      const ds = cls.delegateStatus
      const own = { allow: item => ownsDelegation(mainHome, { spaceId: sourceId, sessionId }, isObj(item) ? item : {}) }
      base.scrub.ownership = own
      const items = []
      if (ds.targets.length) items.push(...ds.targets)
      else if (ds.spaceId || ds.sessionId || ds.alias) items.push({ spaceId: ds.spaceId, sessionId: ds.sessionId, alias: ds.alias })
      if (ds.action !== 'roster' && !items.length) return deny('INVALID_ARGUMENT', '需要指定被委托的空间与会话或别名', 'Specify the delegated workspace/session or alias')
      for (const item of items) {
        if (ds.action === 'roster' && !item.sessionId && !item.alias) continue
        const resolved = resolveItem(mainHome, item)
        if (!resolved.spaceId || !resolved.sessionId) return deny('NOT_DELEGATION_OWNER', '只能查看或停止本会话自己发出的委托', 'Only the conversation that initiated a delegation may query or stop it')
        if (resolved.spaceId !== sourceId && hidden.has(resolved.spaceId)) return deny('HIDDEN_TARGET', '目标空间处于隐身状态，外部 AI 不可访问', 'Target workspace is hidden')
        if (!ownsDelegation(mainHome, { spaceId: sourceId, sessionId }, resolved)) {
          return deny('NOT_DELEGATION_OWNER', '只能查看或停止本会话自己发出的委托', 'Only the conversation that initiated a delegation may query or stop it')
        }
        if (resolved.spaceId && !cls.targets.includes(resolved.spaceId)) cls.targets.push(resolved.spaceId)
      }
    }
  }

  // `code: MAIN_LOCAL_ONLY` is kept as the category label for manage-tier main
  // requests; callers must consult `allow` (true here) before prompting/executing.
  return allow({ write, ...(mainLocalRequest ? { code: 'MAIN_LOCAL_ONLY' } : {}) })
}

// ── guardedExecution ─────────────────────────────────────────────────────────

function rebuildResult(result, payload, originalData) {
  const after = JSON.stringify(payload)
  if (after === originalData) return result
  const text = typeof payload.summary === 'string' ? `${payload.summary}\n\n${JSON.stringify(payload, null, 2)}` : JSON.stringify(payload, null, 2)
  return { ...result, text, data: after }
}

function postFilterResult(result, tool, decision) {
  if (!result || typeof result !== 'object' || result.ok !== true || typeof result.data !== 'string') return result
  let payload
  try {
    payload = JSON.parse(result.data)
  } catch { return result }
  if (!isObj(payload)) return result
  scrubPayload(tool, payload, decision.scrub)
  if (payload.ok === false && payload.code === 'HIDDEN_TARGET') {
    return { ok: false, text: payload.error, error: payload.error, code: 'HIDDEN_TARGET' }
  }
  return rebuildResult(result, payload, result.data)
}

/**
 * Wrap one AI tool execution with the policy gate.
 *
 * @param {object} opts
 * @param {object} [opts.registry] WorkspaceRegistry-like ({get,list}); falls back to reading registry.json from mainHome.
 * @param {string} opts.mainHome
 * @param {string} [opts.sourceId='main'] Trusted caller identity: 'main' or the real space id.
 * @param {string} [opts.sessionId] Trusted session id from the host exec context.
 * @param {string} opts.tool
 * @param {object} [opts.args]
 * @param {() => any|Promise<any>} opts.execute Zero-argument callback running the real tool.
 * @returns original tool result on success; {ok:false,text,error,code} on refusal.
 */
export async function guardedExecution(options = {}) {
  const { registry, mainHome, hostManager, sourceId = 'main', sessionId, tool, args, execute } = options
  if (typeof execute !== 'function') {
    return { ok: false, text: '缺少执行回调 / Missing execute callback', error: 'INVALID_EXECUTE: 缺少执行回调 / Missing execute callback', code: 'INVALID_EXECUTE' }
  }
  const decision = evaluateAccess({ registry, mainHome, sourceId, sessionId, tool, args })
  if (!decision.allow) {
    return { ok: false, text: decision.text, error: decision.error, code: decision.code, ...(decision.handoff ? { handoff: decision.handoff } : {}) }
  }
  const sid = typeof sessionId === 'string' && sessionId ? sessionId : null
  const root = decision.delegated ? (decision.origin || null) : (sid ? { spaceId: sourceId, sessionId: sid } : null)
  const chainAll = []
  const addChain = p => { if (p && !chainAll.some(x => x.spaceId === p.spaceId && x.sessionId === p.sessionId)) chainAll.push(p) }
  if (decision.delegated) for (const p of decision.chain) addChain(p)
  if (sid) addChain({ spaceId: sourceId, sessionId: sid })
  const context = Object.freeze({
    sourceId, sessionId: sid, tool, action: decision.action, at: Date.now(),
    delegated: decision.delegated, origin: root, chain: Object.freeze(chainAll.map(p => Object.freeze({ ...p }))),
    actor: Object.freeze({ id: sourceId, human: false, hall: false, delegated: decision.delegated }),
    policy: decision.policy,
  })
  const result = await executionStore.run(context, () => execute())
  // Q50: hiding takes effect immediately, including for work that was already in
  // flight. Re-read the registry after execution and cut the return if a target
  // became hidden; aggregate results are re-scrubbed with the fresh hidden set.
  let finalDecision = decision
  try {
    const freshAccessor = makeAccessor(registry, mainHome)
    const freshPolicy = sourcePolicyOf(freshAccessor, sourceId)
    if (!freshPolicy || (!freshPolicy.main && freshPolicy.archived)) {
      const msg = 'UNKNOWN_SOURCE: 来源空间不存在或已归档，已停止回传 / Source workspace is unknown or archived'
      return { ok: false, text: msg, error: msg, code: 'UNKNOWN_SOURCE' }
    }
    const freshHidden = hiddenSpaceIds(freshAccessor, sourceId)
    const hiddenTarget = (decision.targets || []).find(t => typeof t === 'string' && t !== 'main' && t !== 'pool' && t !== sourceId && freshHidden.has(t))
    if (hiddenTarget) {
      return { ok: false, text: HIDDEN_MESSAGE, error: HIDDEN_MESSAGE, code: 'HIDDEN_TARGET' }
    }
    const freshSelfOnly = sourceId !== 'main' && freshPolicy.outbound === 'self'
    finalDecision = { ...decision, scrub: { ...decision.scrub, hiddenIds: freshHidden, selfOnly: freshSelfOnly } }
  } catch {
    const msg = 'ACCESS_RECHECK_FAILED: 无法复核隐身与授权状态 / Could not recheck visibility and policy'
    return { ok: false, text: msg, error: msg, code: 'ACCESS_RECHECK_FAILED' }
  }
  return postFilterResult(result, tool, finalDecision)
}

export default { guardedExecution, evaluateAccess, isDelegated, delegationRecord, markDelegated, recordHandoff, listHandoffs, scrubPayload, currentExecution, runWithExecution }
