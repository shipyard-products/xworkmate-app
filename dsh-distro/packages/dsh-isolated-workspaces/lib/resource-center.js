/**
 * Resource center backend: live catalog over main / normal / isolated sources,
 * a persistent pool of independently owned entries, visibility overrides,
 * bindings and source switches.
 *
 * Security boundary: `list()` and `get()` only ever return whitelisted,
 * sanitized row fields. Raw configs/payloads live in the private state file and
 * are only readable through `center.internal.*` from Host code.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  KINDS, MODE_ORDER, normalizeModes, validKind, sanitizeDescription, sanitizeVersion,
  isSensitiveText, scanInventory, resourceId,
} from './resource-inventory.js'
import { sanitizeLineage, describeLineage, lineageFromPoolEntry } from './pool-lineage.js'
import { getSecretSummary, getSecretValuesInternal, deleteSecretsForEntry } from './pool-secrets.js'
import { getOAuthStatus, revokePoolOAuth } from './pool-oauth.js'
import { ensurePoolRuntimeDir, verifyPoolVersion, verifyPoolDevLink, removePoolPackageEntry } from './pool-store.js'
import { inspectNpm } from './online-npm.js'

const ACTIONS = Object.freeze([
  'publish', 'visibility', 'bind', 'unbind', 'enable', 'source', 'remove',
  'update', 'settle', 'cancelUpdate', 'deleteVersion', 'restoreVersion', 'purgeTarget',
])
const MODE_LABEL = { shared: 'shared', scoped: 'scoped', independent: 'independent' }
// Fields that belong to one release of a pool entry. The active copy lives on
// the entry itself; switching releases archives the previous set here.
const SWITCH_KEYS = Object.freeze(['description', 'payload', 'asset', 'digest', 'snapshotId', 'poolId', 'lineage'])
const ARCHIVE_ID = /^[A-Za-z0-9._:-]{1,100}$/
// Only the connector-actions SDK handshake can stamp this in-process proof.
// A plain JSON field named scopedProtocol/raw/source is never proof.
export const SCOPED_PROTOCOL_PROOF = Symbol('dsh.resourceCenter.scopedProtocolProof')

class Problem extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.code = code
    this.extra = extra
  }
}

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const now = () => new Date().toISOString()

import { normalizeScopeConfig } from './scope-config.js'
export { normalizeScopeConfig }

function clone(value) {
  if (value === undefined) return undefined
  try { return JSON.parse(JSON.stringify(value)) } catch { return undefined }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function blankState() {
  return { version: 1, revision: 0, updatedAt: null, entries: {}, overrides: {}, bindings: {}, sourceState: {} }
}

function newArchiveId() {
  return `arc-${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}`
}

function sanitizeArchiveRecord(record, fallbackId) {
  if (!plain(record)) return null
  const archiveId = typeof record.archiveId === 'string' && ARCHIVE_ID.test(record.archiveId) ? record.archiveId : fallbackId
  const out = {
    archiveId,
    version: sanitizeVersion(record.version) || '',
    archivedAt: typeof record.archivedAt === 'string' ? record.archivedAt : null,
  }
  const description = sanitizeDescription(record.description, 400)
  if (description) out.description = description
  if (plain(record.payload)) { const p = clone(record.payload); if (plain(p)) out.payload = p }
  if (plain(record.asset)) { const a = clone(record.asset); if (plain(a)) out.asset = a }
  for (const key of ['digest', 'snapshotId', 'poolId']) {
    if (typeof record[key] === 'string' && record[key]) out[key] = record[key].slice(0, 240)
  }
  return out
}

// Whitelisted release fields accepted by `update` and stored in a pending switch.
function sanitizeSwitchFields(source) {
  const out = {}
  if (!plain(source)) return out
  if (source.version !== undefined) out.version = sanitizeVersion(source.version) || ''
  if (source.description !== undefined) out.description = sanitizeDescription(source.description, 400)
  if (source.payload !== undefined) {
    if (source.payload === null) out.payload = null
    else if (plain(source.payload)) { const p = clone(source.payload); if (plain(p)) out.payload = p }
  }
  for (const key of ['asset', 'digest', 'snapshotId', 'poolId']) {
    if (source[key] === undefined) continue
    if (source[key] === null) { out[key] = null; continue }
    if (key === 'asset') {
      if (plain(source.asset)) { const a = clone(source.asset); if (plain(a)) out.asset = a }
    } else if (typeof source[key] === 'string') out[key] = source[key].slice(0, 240)
  }
  return out
}

function sanitizePendingUpdate(record) {
  if (!plain(record) || (record.kind !== 'update' && record.kind !== 'restore')) return null
  const pending = {
    kind: record.kind,
    fromVersion: sanitizeVersion(record.fromVersion) || '',
    requestedAt: typeof record.requestedAt === 'string' ? record.requestedAt : null,
  }
  if (record.kind === 'restore') {
    if (typeof record.archiveId !== 'string' || !ARCHIVE_ID.test(record.archiveId)) return null
    pending.archiveId = record.archiveId
    pending.version = sanitizeVersion(record.version) || ''
    return pending
  }
  Object.assign(pending, sanitizeSwitchFields(record))
  if (pending.version === undefined) pending.version = sanitizeVersion(record.version) || ''
  return pending
}

// Older state files may hold the raw MCP config that an earlier publish copied
// from the scanned source. Plaintext credentials must never be kept by the
// catalog: turn that legacy automatic copy into a reference-only record. The
// real value is resolved on demand for host-internal readers while the source
// is still live and readable.
function migrateLegacyAutoConfig(entry) {
  const payload = entry.payload
  if (!plain(payload) || payload.explicitConfig === true) return
  if (payload.config === undefined) return
  if (payload.mcpConfig !== undefined || payload.serverConfig !== undefined || payload.raw !== undefined) return
  const origin = payload.origin
  if (!plain(origin) || typeof origin.sourceId !== 'string' || typeof origin.id !== 'string') return
  if (!plain(payload.configRef)) {
    payload.configRef = { kind: 'mcp-config', sourceId: origin.sourceId, rowId: origin.id, name: entry.name }
  }
  delete payload.config
  payload.migratedFromAutoConfig = true
}

function normalizeName(value) {
  if (typeof value !== 'string') return ''
  const name = value.trim()
  if (!name || name.length > 200 || name === '.' || name === '..') return ''
  if (/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name)) return ''
  if (name.includes('\\') || name.startsWith('/') || name.includes('..') || isSensitiveText(name)) return ''
  return name
}

function statementDir(file) {
  // Keep every managed component local; refuse redirected state paths.
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (st && (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1)) {
    throw new Problem('storage-error', '资源中心状态文件类型异常 / Invalid resource center state file')
  }
}

function normalizeLoaded(raw, file) {
  if (!plain(raw)) throw new Problem('storage-error', '资源中心状态损坏 / Invalid resource center state')
  if (raw.version !== undefined && raw.version !== 1) throw new Problem('storage-error', '资源中心状态版本不兼容 / Unsupported resource center state version')
  const state = {
    ...raw,
    version: 1,
    revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    entries: raw.entries === undefined ? {} : raw.entries,
    overrides: raw.overrides === undefined ? {} : raw.overrides,
    bindings: raw.bindings === undefined ? {} : raw.bindings,
    sourceState: raw.sourceState === undefined ? {} : raw.sourceState,
  }
  for (const key of ['entries', 'overrides', 'bindings', 'sourceState']) {
    if (!plain(state[key])) throw new Problem('storage-error', '资源中心状态损坏 / Invalid resource center state')
  }
  for (const [id, entry] of Object.entries(state.entries)) {
    if (!plain(entry) || entry.id !== id || !validKind(entry.kind) || typeof entry.name !== 'string') {
      throw new Problem('storage-error', '资源中心条目损坏 / Invalid pool entry')
    }
    // Verification is a strict boolean fact recorded only after a live SDK
    // handshake. Anything else (including legacy/forged modes alone) is not proof.
    if (entry.scopedProtocol !== true) delete entry.scopedProtocol
    // Additive v1.7 fields. Older state files simply lack them; malformed
    // optional history is dropped instead of making the whole pool unreadable.
    const seenArchiveIds = new Set()
    const history = []
    if (Array.isArray(entry.versions)) {
      let legacyIndex = 0
      for (const record of entry.versions) {
        const clean = sanitizeArchiveRecord(record, `arc-legacy-${legacyIndex++}`)
        if (!clean || seenArchiveIds.has(clean.archiveId)) continue
        seenArchiveIds.add(clean.archiveId)
        history.push(clean)
      }
    }
    entry.versions = history
    if (entry.pendingUpdate !== undefined) {
      const pending = sanitizePendingUpdate(entry.pendingUpdate)
      if (pending) entry.pendingUpdate = pending
      else delete entry.pendingUpdate
    }
    migrateLegacyAutoConfig(entry)
  }
  for (const [id, value] of Object.entries(state.overrides)) {
    if (!plain(value)) throw new Problem('storage-error', '资源中心状态损坏 / Invalid resource override')
  }
  for (const [id, map] of Object.entries(state.bindings)) {
    if (!plain(map)) throw new Problem('storage-error', '资源中心状态损坏 / Invalid resource binding')
    for (const [target, binding] of Object.entries(map)) {
      if (!plain(binding)) throw new Problem('storage-error', '资源中心状态损坏 / Invalid resource binding')
      if (binding.removed !== true && (typeof binding.mode !== 'string' || typeof binding.enabled !== 'boolean')) {
        throw new Problem('storage-error', '资源中心绑定损坏 / Invalid resource binding')
      }
    }
  }
  return state
}

export function resourceCenterStateFile(mainHome) {
  return path.join(path.resolve(mainHome), 'plugin-data', 'dsh-isolated-workspaces', 'resource-center.json')
}

export function createResourceCenter(options = {}) {
  const registry = options.registry || null
  const mainHome = typeof options.mainHome === 'string' && options.mainHome.trim() ? path.resolve(options.mainHome) : ''
  const installAnchor = options.installAnchor || null
  // Trusted, in-process activity sources for idle-gated version switches.
  // `hostManager.getStatus(spaceId).busy` covers workspace hosts; callers may
  // add `activity` (function(target) => boolean|undefined, or a map
  // { main:false, 'ws-x':true } / { busy:['ws-x'] }) for main or custom probes.
  const hostManager = options.hostManager && typeof options.hostManager.getStatus === 'function' ? options.hostManager : null
  // An unobservable target is not proven idle. Only explicit `false` lets a
  // switch through while references exist, unless the caller opts out.
  const holdOnUnknownActivity = options.holdOnUnknownActivity !== false
  const stateFile = typeof options.stateFile === 'string' && options.stateFile
    ? path.resolve(options.stateFile)
    : (mainHome ? resourceCenterStateFile(mainHome) : '')

  function readState() {
    if (!stateFile) throw new Problem('storage-error', '缺少资源中心主目录 / Missing resource center home')
    let st
    try { st = fs.lstatSync(stateFile, { throwIfNoEntry: false }) } catch {
      throw new Problem('storage-error', '资源中心状态不可读 / Resource center state is unreadable')
    }
    if (!st) return blankState()
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 64 * 1024 * 1024) {
      throw new Problem('storage-error', '资源中心状态文件异常 / Invalid resource center state file')
    }
    let text
    try { text = fs.readFileSync(stateFile, 'utf8') } catch {
      throw new Problem('storage-error', '资源中心状态不可读 / Resource center state is unreadable')
    }
    let raw
    try { raw = JSON.parse(text.replace(/^\uFEFF/, '')) } catch {
      throw new Problem('storage-error', '资源中心状态损坏 / Invalid resource center state')
    }
    return normalizeLoaded(raw, stateFile)
  }

  function readStateOrBlank() {
    try { return readState() } catch { return blankState() }
  }

  function writeState(state) {
    statementDir(stateFile)
    const temp = `${stateFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    let fd
    try {
      fd = fs.openSync(temp, 'wx', 0o600)
      fs.writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = undefined
    } catch {
      if (fd !== undefined) { try { fs.closeSync(fd) } catch {} }
      try { fs.unlinkSync(temp) } catch {}
      throw new Problem('storage-error', '资源中心状态无法保存 / Resource center state could not be saved')
    }
    let lastError = null
    for (let attempt = 0; attempt < 12; attempt++) {
      try { fs.renameSync(temp, stateFile); return } catch (error) {
        lastError = error
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) break
        sleep(8 + attempt * 8)
      }
    }
    try { fs.unlinkSync(temp) } catch {}
    throw new Problem('storage-error', '资源中心状态无法保存 / Resource center state could not be saved')
  }

  function withLock(work) {
    if (!stateFile) throw new Problem('storage-error', '缺少资源中心主目录 / Missing resource center home')
    try { statementDir(stateFile) } catch (error) {
      if (error instanceof Problem) throw error
      throw new Problem('storage-error', '资源中心状态目录不可用 / Resource center state directory is unavailable')
    }
    const lockFile = `${stateFile}.lock`
    const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
    let fd
    const deadline = Date.now() + 6000
    while (fd === undefined) {
      try {
        fd = fs.openSync(lockFile, 'wx', 0o600)
        try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() })) } catch {}
        break
      } catch (error) {
        if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) {
          throw new Problem('storage-error', '资源中心写入锁不可用 / Resource center lock is unavailable')
        }
        try {
          const st = fs.lstatSync(lockFile, { throwIfNoEntry: false })
          if (st && Date.now() - st.mtimeMs > 15000) { try { fs.unlinkSync(lockFile) } catch {} continue }
        } catch {}
        if (Date.now() >= deadline) throw new Problem('busy', '资源中心正在写入，请稍后重试 / Resource center is busy; try again')
        sleep(5 + Math.floor(Math.random() * 9))
      }
    }
    try {
      return work()
    } finally {
      try { fs.closeSync(fd) } catch {}
      try {
        const text = fs.readFileSync(lockFile, 'utf8')
        if (text.includes(token)) fs.unlinkSync(lockFile)
      } catch {}
    }
  }

  // -------------------------------------------------------------------------
  // activity facts + credential references

  function activityFromShape(source, target) {
    if (source === undefined || source === null) return null
    if (Array.isArray(source)) return source.includes(target) ? true : null
    if (!plain(source)) return null
    if (typeof source[target] === 'boolean') return source[target]
    if (Array.isArray(source.busy)) return source.busy.includes(target) ? true : null
    if (Array.isArray(source.idle)) return source.idle.includes(target) ? false : null
    return null
  }

  function probeActivity(target, override) {
    let value = activityFromShape(override, target)
    if (value !== null) return value
    try {
      if (typeof options.activity === 'function') {
        const direct = options.activity(target)
        if (typeof direct === 'boolean') return direct
        if (direct !== undefined && direct !== null) {
          value = activityFromShape(direct, target)
          if (value !== null) return value
        }
      } else {
        value = activityFromShape(options.activity, target)
        if (value !== null) return value
      }
    } catch { /* a broken probe is treated as unknown below */ }
    if (target === 'main') return null
    if (hostManager) {
      try {
        const status = hostManager.getStatus(target)
        if (['starting', 'stopping'].includes(status?.state)) return null
        if (['running','keepalive'].includes(status?.state) && typeof hostManager.inspectSpaceActivity === 'function' && !status.busy) return null
        if (status && typeof status.busy === 'boolean') return status.busy
        const inst = hostManager.instances && typeof hostManager.instances.get === 'function' ? hostManager.instances.get(target) : null
        if (inst) return Boolean(inst.busy || inst.remoteBusy)
        return false // not tracked by the owner = not running = no work in flight
      } catch { return null }
    }
    return null
  }

  // Runtime references are enabled shared/scoped bindings to live targets.
  // `independent` copies and disabled bindings do not run on the pool release.
  function runtimeReferences(id, state, ctx) {
    const refs = []
    const map = state.bindings[id] || {}
    for (const [target, binding] of Object.entries(map)) {
      if (!plain(binding) || binding.removed === true) continue
      if (binding.enabled === false) continue
      if (binding.mode === 'independent') continue
      if (target !== 'main') {
        const rec = ctx.spacesById.get(target)
        if (!rec || rec.archived === true) continue
      }
      refs.push({ spaceId: target, mode: binding.mode, enabled: true })
    }
    return refs.sort((a, b) => a.spaceId.localeCompare(b.spaceId))
  }

  function evaluateReferences(id, ctx, override) {
    const refs = runtimeReferences(id, ctx.state, ctx)
    const busy = [], idle = [], unknown = []
    for (const ref of refs) {
      const v = probeActivity(ref.spaceId, override)
      if (v === true) busy.push(ref.spaceId)
      else if (v === false) idle.push(ref.spaceId)
      else unknown.push(ref.spaceId)
    }
    return {
      references: refs, busy, idle, unknown,
      hold: busy.length > 0 || (holdOnUnknownActivity && unknown.length > 0),
    }
  }

  function sourceRecordHidden(sourceId, spaces) {
    if (!sourceId || sourceId === 'main' || sourceId === 'pool') return false
    const rec = spaces instanceof Map ? spaces.get(sourceId) : (Array.isArray(spaces) ? spaces.find(item => item && item.id === sourceId) : null)
    return !!rec && inboundOf(rec) === 'hidden'
  }

  // Resolve a stored credential reference against the live source. Returns
  // undefined when the origin is gone, hidden (no new reads), or has no config.
  function resolveConfigRef(ref, entry, scan) {
    if (!plain(ref) || ref.kind !== 'mcp-config') return undefined
    if (typeof ref.rowId !== 'string' || !ref.rowId) return undefined
    const row = scan.rows.find(item => item.id === ref.rowId)
    if (!row || row.kind !== 'mcp' || row.name !== entry.name) return undefined
    if (row.sourceId !== ref.sourceId || row.sourceId === 'pool') return undefined
    const rec = row.sourceId === 'main' ? null : scan.spaces.find(item => item.id === row.sourceId)
    if (row.sourceId !== 'main' && (!rec || rec.archived === true)) return undefined
    if (rec && inboundOf(rec) === 'hidden') return undefined
    const raw = scan.rawById[row.id]
    if (!raw || raw.config === undefined) return undefined
    return clone(raw.config)
  }

  // Host-internal projection: credentials are materialised in memory from the
  // reference at read time; the state file itself only holds the reference.
  function materializeEntry(entry, scan) {
    const out = clone(entry)
    const payload = plain(out.payload) ? out.payload : null
    const hasExplicitConfig = !!payload && (payload.mcpConfig !== undefined || payload.serverConfig !== undefined || payload.raw !== undefined)
    if (payload && payload.config === undefined && plain(payload.configRef) && !hasExplicitConfig) {
      const config = resolveConfigRef(payload.configRef, entry, scan)
      if (config !== undefined) payload.config = config
    }
    if (entry.originSourceId || entry.originRowId) {
      const originId = entry.originRowId || ''
      out.originStatus = scan.rows.some(row => row.id === originId && row.name === entry.name) ? 'live' : 'retained'
    } else out.originStatus = 'self'
    return out
  }

  // -------------------------------------------------------------------------
  // row projection

  const poolItem = entry => {
    const scopedProtocol = entry.kind === 'mcp' && entry.scopedProtocol === true
    return {
      id: entry.id, kind: entry.kind, name: entry.name, sourceId: 'pool',
      version: entry.version || '', description: entry.description || '',
      enabled: entry.enabled !== false, defaultVisibility: 'public',
      modes: normalizeModes(entry.kind, entry.modes, { scopedProtocol }),
      ...(scopedProtocol ? { scopedProtocol: true } : {}),
      pool: entry,
    }
  }

  const inboundOf = record => {
    const value = record?.instancePolicy?.inbound
    return value === 'hidden' || value === 'protected' || value === 'open' ? value : 'open'
  }

  function baseItems(scan, state) {
    const items = scan.rows.map(row => ({ ...row, pool: null }))
    for (const entry of Object.values(state.entries).sort((a, b) => String(a.id).localeCompare(String(b.id)))) items.push(poolItem(entry))
    return items
  }

  function effectiveEnabled(item, state) {
    if (item.pool) return state.entries[item.id]?.enabled !== false && item.enabled !== false
    if (state.sourceState[item.sourceId]?.enabled === false) return false
    if (state.overrides[item.id]?.sourceOff === true) return false
    return item.enabled === true
  }

  function effectiveVisibility(item, state) {
    if (item.pool) {
      const entry = state.entries[item.id]
      if (entry?.managedBy === 'pool-install') return 'public'
      return entry?.visibility === 'private' ? 'private' : 'public'
    }
    if (item.sourceId === 'main') return 'public'
    const override = state.overrides[item.id]?.visibility
    if (override === 'public' || override === 'private') return override
    return item.defaultVisibility === 'private' ? 'private' : 'public'
  }

  // Legacy allowlists are real existing bindings: show them so the catalog is
  // truthful. An explicit stored binding (or an unbind tombstone) wins.
  function derivedBindings(item, spaces, state) {
    if (item.sourceId !== 'main') return []
    const explicit = state.bindings[item.id] || {}
    const out = []
    for (const rec of spaces) {
      if (!rec || rec.archived || !rec.id) continue
      if (Object.hasOwn(explicit, rec.id)) continue
      let used = false
      if (item.kind === 'plugin') used = Array.isArray(rec.plugins) && rec.plugins.includes(item.name)
      else if (item.kind === 'skill') used = Array.isArray(rec.allowedSkills) && (rec.allowedSkills.includes('*') || rec.allowedSkills.includes(item.name))
      else if (item.kind === 'tool') used = Array.isArray(rec.allowedLocalTools) && (rec.allowedLocalTools.includes('*') || rec.allowedLocalTools.includes(item.name))
      else if (item.kind === 'mcp') {
        const g = Array.isArray(rec.allowedGroups) ? rec.allowedGroups : []
        used = g.includes('*') || g.includes('mcp:*') || g.includes(`mcp:${item.name}`)
      }
      if (!used) continue
      const mode = rec.isolationMode === 'isolated' ? 'independent' : 'shared'
      if (!item.modes.includes(mode)) continue
      out.push({ spaceId: rec.id, mode, enabled: true })
    }
    return out
  }

  // A hidden workspace as *source* pauses every direct-supply binding
  // (shared/scoped). Independent copies and pool-hosted entries without a
  // live credential reference stay usable; the hidden workspace as a
  // *consumer* is unaffected (hidden only limits inbound).
  function hiddenSourceOf(item, spaces) {
    if (item.sourceId !== 'main' && item.sourceId !== 'pool') return sourceRecordHidden(item.sourceId, spaces)
    if (item.sourceId === 'pool' && item.pool) {
      const payload = plain(item.pool.payload) ? item.pool.payload : null
      const ref = payload && plain(payload.configRef) ? payload.configRef : null
      if (ref && typeof ref.sourceId === 'string') return sourceRecordHidden(ref.sourceId, spaces)
    }
    return false
  }

  function bindingsFor(item, enabled, state, spaces, hiddenTargets = null, hiddenSource = false) {
    const merged = new Map()
    for (const binding of derivedBindings(item, spaces, state)) {
      if (hiddenTargets && hiddenTargets.has(binding.spaceId)) continue
      merged.set(binding.spaceId, { ...binding })
    }
    const explicit = state.bindings[item.id] || {}
    for (const [target, binding] of Object.entries(explicit)) {
      if (!plain(binding)) continue
      if (binding.removed === true) { merged.delete(target); continue }
      if (hiddenTargets && hiddenTargets.has(target)) { merged.delete(target); continue }
      merged.set(target, { spaceId: target, mode: binding.mode, enabled: binding.enabled !== false })
    }
    return [...merged.values()].map(binding => {
      const on = binding.enabled !== false
      const pausedByHidden = hiddenSource && binding.mode !== 'independent'
      return {
        spaceId: binding.spaceId,
        mode: binding.mode,
        enabled: on,
        status: on ? (enabled ? (pausedByHidden ? 'paused' : 'active') : 'offline') : (enabled ? 'paused' : 'offline'),
      }
    }).sort((a, b) => a.spaceId.localeCompare(b.spaceId))
  }

  function publicRow(item, state, spaces, hiddenTargets = null) {
    const enabled = effectiveEnabled(item, state)
    const hiddenSource = hiddenSourceOf(item, spaces)
    const row = {
      id: item.id,
      kind: item.kind,
      name: item.name,
      sourceId: item.sourceId,
      version: sanitizeVersion(item.version) || '',
      visibility: effectiveVisibility(item, state),
      enabled,
      modes: normalizeModes(item.kind, item.modes, { scopedProtocol: item.kind === 'mcp' && item.sourceId === 'pool' && item.scopedProtocol === true }),
      status: enabled ? 'available' : 'offline',
      bindings: bindingsFor(item, enabled, state, spaces, hiddenTargets, hiddenSource),
    }
    const description = sanitizeDescription(item.description, 400)
    if (description) row.description = description
    if (item.pool && item.pool.managedBy === 'pool-install') {
      row.managedBy = 'pool-install'
      if (item.pool.devLink === true || item.pool.payload?.devLink === true) row.devLink = true
      const lin = lineageFromPoolEntry(item.pool)
      if (lin) row.lineageSummary = describeLineage(lin)
      if (item.kind === 'mcp' && mainHome) {
        row.secretSummary = getSecretSummary(mainHome, item.id)
        const oauthCfg = item.pool.payload?.mcpConfig?.oauth || item.pool.payload?.oauth || null
        if (oauthCfg && oauthCfg.enabled !== false) {
          row.oauthStatus = getOAuthStatus(mainHome, item.id, oauthCfg)
        }
      }
    }
    return row
  }

  function visibleTo(item, row, viewerId, human, spacesById) {
    if (item.sourceId === 'main') return true
    if (item.sourceId === 'pool') {
      // Private pool entries are not published catalog entries.
      if (row.visibility === 'private' && !human) return false
      return true
    }
    const rec = spacesById.get(item.sourceId)
    if (!rec) return false
    if (!human && viewerId !== item.sourceId && inboundOf(rec) === 'hidden') return false
    return true
  }

  function projectedList({ viewerId = 'main', human = false } = {}) {
    if (!mainHome) return []
    const scan = scanInventory({ registry, mainHome, installAnchor })
    const state = readStateOrBlank()
    const spacesById = new Map(scan.spaces.map(rec => [rec.id, rec]))
    const viewer = typeof viewerId === 'string' && viewerId ? viewerId : 'main'
    // A hidden workspace's usage (bindings targeting it) is also private from
    // other AI viewers; human management and the hidden workspace itself see it.
    const hiddenTargets = new Set(human === true ? [] : scan.spaces
      .filter(rec => rec.id !== viewer && inboundOf(rec) === 'hidden')
      .map(rec => rec.id))
    const out = []
    for (const item of baseItems(scan, state)) {
      const row = publicRow(item, state, scan.spaces, hiddenTargets)
      if (!visibleTo(item, row, viewer, human === true, spacesById)) continue
      out.push(row)
    }
    return out
  }

  function list(opts = {}) {
    return projectedList(plain(opts) ? opts : {})
  }

  function get(id, opts = {}) {
    if (typeof id !== 'string' || !id) return null
    const rows = projectedList(plain(opts) ? opts : {})
    return rows.find(row => row.id === id) || null
  }

  // -------------------------------------------------------------------------
  // apply helpers

  function makeRowFor(ctx, id) {
    const item = ctx.rowMap.get(id) || (ctx.state.entries[id] ? poolItem(ctx.state.entries[id]) : null)
    return item ? publicRow(item, ctx.state, ctx.scan.spaces) : null
  }

  function itemFor(ctx, id) {
    if (typeof id !== 'string' || !id) return null
    return ctx.rowMap.get(id) || (ctx.state.entries[id] ? poolItem(ctx.state.entries[id]) : null)
  }

  function pauseAllBindings(item, ctx, ts) {
    const existing = ctx.state.bindings[item.id] || {}
    const merged = new Map()
    for (const binding of derivedBindings(item, ctx.scan.spaces, ctx.state)) {
      merged.set(binding.spaceId, { spaceId: binding.spaceId, mode: binding.mode })
    }
    for (const [target, binding] of Object.entries(existing)) {
      if (!plain(binding) || binding.removed === true) continue
      const kept = { spaceId: target, mode: binding.mode }
      if (plain(binding.scopeConfig)) kept.scopeConfig = clone(binding.scopeConfig)
      merged.set(target, kept)
    }
    if (!merged.size) return false
    const next = { ...existing }
    for (const [target, binding] of merged) {
      next[target] = { ...binding, spaceId: target, enabled: false, updatedAt: ts }
    }
    ctx.state.bindings[item.id] = next
    return true
  }

  function toggleSingleSource(input, ctx, item, enabled, ts) {
    if (item.sourceId === 'pool') {
      const entry = ctx.state.entries[item.id]
      entry.enabled = enabled
      entry.updatedAt = ts
      if (!enabled) pauseAllBindings(item, ctx, ts)
    } else if (enabled) {
      const ov = ctx.state.overrides[item.id]
      if (ov?.sourceOff === true) {
        const next = { ...ov }
        delete next.sourceOff
        if (Object.keys(next).length) ctx.state.overrides[item.id] = next
        else delete ctx.state.overrides[item.id]
      }
    } else {
      ctx.state.overrides[item.id] = { ...(ctx.state.overrides[item.id] || {}), sourceOff: true }
      pauseAllBindings(item, ctx, ts)
    }
  }

  // -------------------------------------------------------------------------
  // release archive + idle-gated switching

  function publicPending(pending) {
    if (!plain(pending)) return null
    const out = { kind: pending.kind, fromVersion: pending.fromVersion || '', version: pending.version || '', requestedAt: pending.requestedAt || null }
    if (pending.kind === 'restore' && typeof pending.archiveId === 'string') out.archiveId = pending.archiveId
    return out
  }

  function snapshotRelease(entry, ts) {
    const record = { archiveId: newArchiveId(), version: sanitizeVersion(entry.version) || '', archivedAt: ts }
    for (const key of SWITCH_KEYS) {
      if (entry[key] === undefined) continue
      const copy = clone(entry[key])
      if (copy !== undefined) record[key] = copy
    }
    return record
  }

  function applyReleaseFields(entry, target) {
    if (target.version !== undefined) entry.version = sanitizeVersion(target.version) || ''
    for (const key of SWITCH_KEYS) {
      if (!Object.hasOwn(target, key)) continue
      if (target[key] === null || target[key] === undefined) delete entry[key]
      else {
        const copy = clone(target[key])
        if (copy !== undefined) entry[key] = copy
      }
    }
  }

  // Replace the active release, archiving the previous release in full
  // (version, description, payload/reference, asset refs, digest...).
  function commitSwitch(entry, target, ts) {
    const fromVersion = entry.version || ''
    const snapshot = snapshotRelease(entry, ts)
    const versions = Array.isArray(entry.versions) ? entry.versions.slice() : []
    versions.push(snapshot)
    entry.versions = versions
    applyReleaseFields(entry, target)
    delete entry.pendingUpdate
    entry.updatedAt = ts
    return { fromVersion, toVersion: entry.version || '', archivedRelease: { archiveId: snapshot.archiveId, version: snapshot.version } }
  }

  // Promote an archived release back to active. The version being replaced is
  // archived in the same step so the rollback is itself reversible.
  function commitRestore(entry, archiveId, ts) {
    const versions = Array.isArray(entry.versions) ? entry.versions.slice() : []
    const index = archiveId ? versions.findIndex(item => item.archiveId === archiveId) : -1
    if (index < 0) return null
    const restored = versions[index]
    const fromVersion = entry.version || ''
    const snapshot = snapshotRelease(entry, ts)
    versions.splice(index, 1)
    versions.push(snapshot)
    entry.versions = versions
    entry.version = restored.version || ''
    for (const key of SWITCH_KEYS) {
      if (restored[key] === undefined) delete entry[key]
      else {
        const copy = clone(restored[key])
        if (copy !== undefined) entry[key] = copy
      }
    }
    delete entry.pendingUpdate
    if (entry.kind === 'mcp') delete entry.scopedProtocol
    entry.updatedAt = ts
    return { fromVersion, toVersion: entry.version || '', restored: { archiveId: restored.archiveId, version: restored.version || '' } }
  }

  // A pending update whose credential reference can no longer be read (source
  // uninstalled, hidden, or config removed) must not silently switch and lose
  // credentials: it stays pending until the source returns or is cancelled.
  function blockedPendingReason(pending, entry, ctx) {
    if (pending.kind !== 'update') return ''
    const payload = plain(pending.payload) ? pending.payload : null
    if (!payload || !plain(payload.configRef)) return ''
    if (payload.config !== undefined || payload.mcpConfig !== undefined || payload.serverConfig !== undefined || payload.raw !== undefined) return ''
    if (resolveConfigRef(payload.configRef, entry, ctx.scan) !== undefined) return ''
    return sourceRecordHidden(payload.configRef.sourceId, ctx.spacesById) ? 'source-hidden' : 'source-unavailable'
  }

  function targetFromPending(pending) {
    const target = {}
    for (const key of ['version', 'description', 'payload', 'asset', 'digest', 'snapshotId', 'poolId']) {
      if (Object.hasOwn(pending, key)) target[key] = pending[key]
    }
    return target
  }

  // Gate one release switch on runtime references. Busy (proven work) always
  // holds. Unknown activity holds unless the caller opted out.
  function decideSwitch(entry, ctx, kind, target, ts) {
    const evaluation = evaluateReferences(entry.id, ctx, null)
    if (evaluation.hold) {
      let pending
      if (kind === 'restore') {
        pending = {
          kind: 'restore', fromVersion: sanitizeVersion(entry.version) || '', requestedAt: ts,
          archiveId: target.archiveId, version: sanitizeVersion(target.version) || '',
        }
      } else {
        const fields = sanitizeSwitchFields(target)
        if (fields.version === undefined) fields.version = sanitizeVersion(entry.version) || ''
        pending = { kind: 'update', fromVersion: sanitizeVersion(entry.version) || '', requestedAt: ts, ...fields }
      }
      entry.pendingUpdate = pending
      return {
        deferred: true, reason: evaluation.busy.length ? 'busy' : 'activity-unknown',
        busyWith: evaluation.busy, unknownWith: evaluation.unknown, pending,
      }
    }
    if (kind === 'restore') {
      const done = commitRestore(entry, target.archiveId, ts)
      if (!done) return { deferred: false, missing: true }
      return { deferred: false, switched: true, ...done }
    }
    return { deferred: false, switched: true, ...commitSwitch(entry, sanitizeSwitchFields(target), ts) }
  }

  function attemptPending(entry, ctx, ts, override) {
    const pending = plain(entry.pendingUpdate) ? entry.pendingUpdate : null
    if (!pending) return null
    const evaluation = evaluateReferences(entry.id, ctx, override)
    if (evaluation.hold) {
      return {
        id: entry.id, deferred: true, kind: pending.kind, fromVersion: pending.fromVersion || '', version: pending.version || '',
        reason: evaluation.busy.length ? 'busy' : 'activity-unknown',
        busyWith: evaluation.busy, unknownWith: evaluation.unknown, pending: publicPending(pending),
      }
    }
    if (pending.kind === 'restore') {
      const done = commitRestore(entry, pending.archiveId, ts)
      if (!done) {
        delete entry.pendingUpdate
        entry.updatedAt = ts
        return { id: entry.id, cancelled: true, kind: 'restore', reason: 'archive-missing', version: pending.version || '' }
      }
      return { id: entry.id, settled: true, kind: 'restore', ...done }
    }
    const blocked = blockedPendingReason(pending, entry, ctx)
    if (blocked) {
      return {
        id: entry.id, deferred: true, blocked, kind: 'update', fromVersion: pending.fromVersion || '',
        version: pending.version || '', pending: publicPending(pending),
      }
    }
    const done = commitSwitch(entry, targetFromPending(pending), ts)
    return { id: entry.id, settled: true, kind: 'update', ...done }
  }

  function settleAll(ctx, ts, override) {
    const settled = [], deferred = [], cancelled = []
    const entries = Object.values(ctx.state.entries).sort((a, b) => String(a.id).localeCompare(String(b.id)))
    for (const entry of entries) {
      if (!plain(entry.pendingUpdate)) continue
      const outcome = attemptPending(entry, ctx, ts, override)
      if (!outcome) continue
      if (outcome.settled) settled.push(outcome)
      else if (outcome.cancelled) cancelled.push(outcome)
      else deferred.push(outcome)
    }
    return { settled, deferred, cancelled }
  }

  function referencesOf(id, state, spacesById = null) {
    const explicit = state.bindings[id] || {}
    const out = []
    for (const [target, binding] of Object.entries(explicit)) {
      if (!plain(binding) || binding.removed === true) continue
      if (spacesById && target !== 'main') {
        const rec = spacesById.get(target)
        if (!rec || rec.archived === true) continue
      }
      out.push({ spaceId: target, mode: typeof binding.mode === 'string' ? binding.mode : 'shared', enabled: binding.enabled !== false })
    }
    return out.sort((a, b) => a.spaceId.localeCompare(b.spaceId))
  }

  function bindingUserList(entry, state, spacesById = null) {
    return referencesOf(entry.id, state, spacesById).map(ref => ({
      spaceId: ref.spaceId, mode: ref.mode, enabled: ref.enabled,
      status: ref.enabled ? (entry.enabled !== false ? 'active' : 'offline') : (entry.enabled !== false ? 'paused' : 'offline'),
    }))
  }

  function migrationInfo(entry) {
    const archived = Array.isArray(entry.versions) ? entry.versions : []
    return {
      current: entry.version || '',
      versions: archived.map(item => ({ archiveId: item.archiveId, version: item.version || '', archivedAt: item.archivedAt || null })),
      actions: ['restoreVersion', 'update', 'unbind', 'enable', 'remove'],
    }
  }

  // -------------------------------------------------------------------------
  // apply handlers — each returns { out, rowId, changed }

  function applyPublish(input, ctx) {
    const state = ctx.state
    const resource = plain(input.resource) ? input.resource : null
    let sourceItem = null
    let existing = null
    let kind, name, id
    if (typeof input.id === 'string' && input.id) {
      if (state.entries[input.id]) existing = state.entries[input.id]
      else {
        sourceItem = ctx.rowMap.get(input.id)
        if (!sourceItem) throw new Problem('not-found', '找不到要发布的资源 / Resource not found')
      }
      if (existing) { kind = existing.kind; name = existing.name; id = existing.id }
      else {
        kind = sourceItem.kind; name = sourceItem.name; id = resourceId('pool', kind, name)
        existing = state.entries[id] || null
        if (existing && (existing.kind !== kind || existing.name !== name)) {
          throw new Problem('conflict', '公共池同名条目类型不一致 / Pool entry conflict')
        }
      }
      if (existing && sourceItem && existing.originSourceId && existing.originSourceId !== sourceItem.sourceId) {
        throw new Problem('conflict', '公共池已有同名条目来自其他来源，请先清理 / A pool entry with this name belongs to another source')
      }
      if (existing && sourceItem && !existing.originSourceId) {
        throw new Problem('conflict', '公共池已有同名自有条目，请先清理 / A pool-owned entry with this name already exists')
      }
      if (resource && resource.kind !== undefined && resource.kind !== kind) throw new Problem('invalid-argument', '不能更改资源类型 / Resource kind cannot change')
      if (resource && resource.name !== undefined && resource.name !== name) throw new Problem('invalid-argument', '不能更改资源名称，请另建条目 / Resource name cannot change; create another entry')
    } else {
      if (!resource) throw new Problem('invalid-argument', '请提供要发布的资源 / Provide a resource or resource id')
      if (!validKind(resource.kind)) throw new Problem('invalid-argument', '不支持的资源类型 / Unsupported resource kind')
      kind = resource.kind
      name = normalizeName(resource.name)
      if (!name) throw new Problem('invalid-argument', '请填写有效的资源名称 / Enter a valid resource name')
      id = resourceId('pool', kind, name)
      existing = state.entries[id] || null
    }
    if (!state.entries[id] && sourceItem && resource && resource.name !== undefined && resource.name !== name) {
      throw new Problem('invalid-argument', '不能更改资源名称 / Resource name cannot change')
    }

    let visibility = 'public'
    if (input.visibility === 'public' || input.visibility === 'private') visibility = input.visibility
    else if (resource && (resource.visibility === 'public' || resource.visibility === 'private')) visibility = resource.visibility
    else if (existing) visibility = existing.visibility === 'private' ? 'private' : 'public'
    else if (sourceItem) {
      // Explicit private on the source always wins. An isolated source's
      // default-private marker is not explicit: publishing is a deliberate
      // move into the pool and yields a public pool entry unless private was
      // supplied above.
      if (state.overrides[sourceItem.id]?.visibility === 'private') visibility = 'private'
    }

    let version = existing ? (existing.version || '') : (sourceItem ? (sourceItem.version || '') : '')
    // A live source that reports a version is authoritative for its next
    // release; an empty source version never erases a known pool version.
    if (sourceItem && sourceItem.version) version = sanitizeVersion(sourceItem.version) || version
    if (input.version !== undefined) {
      const v = sanitizeVersion(input.version)
      if (v) version = v
    }
    if (resource && resource.version !== undefined) {
      const v = sanitizeVersion(resource.version)
      if (v) version = v
    }

    const description = sanitizeDescription(
      input.description !== undefined ? input.description
        : (resource && resource.description !== undefined ? resource.description : (existing?.description ?? sourceItem?.description ?? '')),
      400,
    )
    // `resource.scopedProtocol`, `resource.raw`, `resource.source` and even a
    // client-supplied `modes: ['scoped']` are declarations, never proof. Only
    // connector-actions' verified in-process symbol can add the tier. An
    // already-verified pool release keeps its proof across pure metadata
    // republishes; supplying/replacing connection config requires fresh proof.
    const provedScoped = kind === 'mcp' && input[SCOPED_PROTOCOL_PROOF] === true
    const suppliedConfig = !!resource && (
      resource.payload !== undefined ||
      ['mcpConfig', 'serverConfig', 'config', 'raw'].some(key => resource[key] !== undefined)
    )
    const verifiedScoped = provedScoped || (kind === 'mcp' && !sourceItem && existing?.scopedProtocol === true && !suppliedConfig)
    let modes = normalizeModes(kind, input.modes ?? resource?.modes ?? existing?.modes ?? sourceItem?.modes, { scopedProtocol: verifiedScoped })
    if (verifiedScoped && !modes.includes('scoped')) {
      modes = MODE_ORDER.filter(mode => mode === 'scoped' || modes.includes(mode))
    }
    const enabled = typeof input.enabled === 'boolean' ? input.enabled
      : (resource && typeof resource.enabled === 'boolean' ? resource.enabled : (existing ? existing.enabled !== false : true))

    let payload = existing && plain(existing.payload) ? clone(existing.payload) : undefined
    let explicitConfig = false
    if (sourceItem) {
      payload = plain(payload) ? payload : {}
      payload.origin = { sourceId: sourceItem.sourceId, id: sourceItem.id }
      const raw = ctx.scan.rawById[sourceItem.id]
      if (raw && raw.config !== undefined) {
        // Credentials are never copied into the catalog automatically. Only a
        // reference to the live source config is stored; host-internal readers
        // resolve it on demand (see materializeEntry).
        payload.configRef = { kind: 'mcp-config', sourceId: sourceItem.sourceId, rowId: sourceItem.id, name: sourceItem.name }
        delete payload.config
      }
    }
    if (resource) {
      if (plain(resource.payload)) {
        const extra = clone(resource.payload)
        if (plain(extra)) {
          payload = { ...(plain(payload) ? payload : {}), ...extra }
          if (['mcpConfig', 'serverConfig', 'config', 'raw'].some(key => Object.hasOwn(extra, key))) explicitConfig = true
        }
      }
      for (const key of ['mcpConfig', 'serverConfig', 'config', 'raw']) {
        if (resource[key] !== undefined) {
          const copy = clone(resource[key])
          if (copy !== undefined) { payload = plain(payload) ? payload : {}; payload[key] = copy; explicitConfig = true }
        }
      }
    }
    if (explicitConfig && plain(payload)) payload.explicitConfig = true

    const ts = now()
    const managedBy = (resource && resource.managedBy === 'pool-install') || input.managedBy === 'pool-install'
      ? 'pool-install'
      : (existing?.managedBy === 'pool-install' ? 'pool-install' : undefined)
    if (managedBy === 'pool-install') visibility = 'public'
    const entry = {
      id, kind, name, version, description, visibility, enabled, modes,
      createdAt: existing?.createdAt || ts, updatedAt: ts,
    }
    if (managedBy) entry.managedBy = managedBy
    if (resource && resource.devLink === true) entry.devLink = true
    else if (resource && resource.devLink === false) delete entry.devLink
    else if (existing?.devLink === true && !sourceItem) entry.devLink = true
    const lineage = sanitizeLineage(input.lineage ?? resource?.lineage ?? existing?.lineage)
    if (lineage) entry.lineage = lineage
    if (verifiedScoped) entry.scopedProtocol = true
    const originSourceId = managedBy === 'pool-install' ? undefined : (sourceItem?.sourceId || existing?.originSourceId)
    if (originSourceId) entry.originSourceId = String(originSourceId)
    const originRowId = managedBy === 'pool-install' ? undefined : (sourceItem?.id || existing?.originRowId)
    if (originRowId) entry.originRowId = String(originRowId)
    const snapshotId = resource && typeof resource.snapshotId === 'string' ? resource.snapshotId.slice(0, 240) : existing?.snapshotId
    if (snapshotId) entry.snapshotId = snapshotId
    const poolId = resource && typeof resource.poolId === 'string' ? resource.poolId.slice(0, 240) : existing?.poolId
    if (poolId) entry.poolId = poolId
    const digest = resource && typeof resource.digest === 'string' ? resource.digest.slice(0, 240) : existing?.digest
    if (digest) entry.digest = digest
    if (resource && plain(resource.asset)) {
      const asset = clone(resource.asset)
      if (plain(asset)) entry.asset = asset
    } else if (existing?.asset) entry.asset = clone(existing.asset)
    if (plain(payload) && Object.keys(payload).length) entry.payload = payload

    // Republishing an existing pool entry with a different version is a
    // release switch: hold while referenced workspaces are actually working.
    if (existing && (version !== (existing.version || '') || (entry.digest && existing.digest && entry.digest !== existing.digest))) {
      const target = { version, description }
      for (const key of ['payload', 'asset', 'digest', 'snapshotId', 'poolId']) {
        if (entry[key] !== undefined) target[key] = clone(entry[key])
      }
      const decision = decideSwitch(existing, ctx, 'update', target, ts)
      existing.visibility = visibility
      existing.modes = modes
      if (verifiedScoped) existing.scopedProtocol = true
      else delete existing.scopedProtocol
      existing.enabled = enabled
      existing.updatedAt = ts
      if (!enabled) pauseAllBindings(poolItem(existing), ctx, ts)
      state.entries[id] = existing
      if (decision.deferred) {
        return {
          out: { ok: true, action: 'publish', id, published: true, created: false, deferred: true, reason: decision.reason,
            busyWith: decision.busyWith, unknownWith: decision.unknownWith, pending: publicPending(existing.pendingUpdate) },
          rowId: id, changed: true,
        }
      }
      return {
        out: { ok: true, action: 'publish', id, published: true, created: false, deferred: false, switched: true,
          fromVersion: decision.fromVersion, toVersion: decision.toVersion },
        rowId: id, changed: true,
      }
    }

    entry.versions = existing && Array.isArray(existing.versions) ? clone(existing.versions) : []
    if (!Array.isArray(entry.versions)) entry.versions = []
    if (existing && plain(existing.pendingUpdate)) entry.pendingUpdate = clone(existing.pendingUpdate)
    // A same-version re-publish must not bypass a pending switch's credential
    // reference checks: keep the pending target untouched here.
    if (!enabled) pauseAllBindings(poolItem(entry), ctx, ts)
    state.entries[id] = entry
    return { out: { ok: true, action: 'publish', id, published: true, created: !existing }, rowId: id, changed: true }
  }

  function applyVisibility(input, ctx) {
    const { state } = ctx
    const id = typeof input.id === 'string' ? input.id : ''
    const visibility = input.visibility
    if (visibility !== 'public' && visibility !== 'private') throw new Problem('invalid-argument', '可见性只能是 public 或 private / Visibility must be public or private')
    const item = itemFor(ctx, id)
    if (!item) throw new Problem('not-found', '找不到资源 / Resource not found')
    if (item.sourceId === 'main') throw new Problem('forbidden', '主端资源始终共享，不能设为私有 / Main resources are always shared and cannot be private')
    if (item.sourceId === 'pool') {
      const entry = state.entries[id]
      if (entry?.managedBy === 'pool-install' && visibility === 'private') {
        throw new Problem('forbidden', '公共资源池直装条目与主界面同构，始终公开共享；如需暂停使用请点击停用 / Pool-installed entries are always public; disable it instead')
      }
      entry.visibility = visibility
      entry.updatedAt = now()
    } else {
      state.overrides[id] = { ...(state.overrides[id] || {}), visibility }
    }
    return { out: { ok: true, action: 'visibility', id, visibility }, rowId: id, changed: true }
  }

  function applyBind(input, ctx) {
    const { state } = ctx
    const id = typeof input.id === 'string' ? input.id : ''
    const targetId = typeof input.targetId === 'string' ? input.targetId : ''
    const mode = input.mode
    if (!MODE_ORDER.includes(mode)) throw new Problem('invalid-argument', '档位只能是 shared、scoped 或 independent / Mode must be shared, scoped or independent')
    const item = itemFor(ctx, id)
    if (!item) throw new Problem('not-found', '找不到资源 / Resource not found')
    if (!targetId) throw new Problem('invalid-argument', '缺少目标空间 / Missing target workspace')
    if (item.sourceId !== 'pool' && targetId === item.sourceId) throw new Problem('conflict', '资源已经在来源空间中 / Resource already belongs to that source')
    let targetRecord = null
    if (targetId !== 'main') {
      targetRecord = ctx.spacesById.get(targetId)
      if (!targetRecord) throw new Problem('not-found', '目标空间不存在 / Target workspace not found')
      if (targetRecord.archived === true) throw new Problem('forbidden', '目标空间已归档 / Target workspace is archived')
    }
    const row = publicRow(item, state, ctx.scan.spaces)
    if (row.visibility !== 'public') throw new Problem('forbidden', '私有资源不能绑定给其他目标，请先公开 / Private resources cannot be bound; make it public first')
    if (!row.modes.includes(mode)) throw new Problem('unsupported-mode', `该资源不支持 ${mode} 档位 / This resource does not support the ${mode} tier`, { modes: row.modes })
    let scopeConfig
    if (Object.hasOwn(input, 'scopeConfig') && input.scopeConfig !== undefined) {
      if (!(mode === 'scoped' && item.kind === 'mcp' && item.sourceId === 'pool')) {
        throw new Problem('invalid-argument', 'scopeConfig 仅用于池自有 MCP 的 scoped 绑定 / scopeConfig is only valid on a scoped pool-owned MCP binding')
      }
      try { scopeConfig = normalizeScopeConfig(input.scopeConfig) } catch (error) {
        throw new Problem('invalid-argument', error instanceof Error ? error.message : 'scopeConfig 无效 / Invalid scopeConfig')
      }
    }
    if (targetRecord && targetRecord.isolationMode === 'isolated' && mode !== 'independent' && input.confirmed !== true) {
      throw new Problem('confirmation-required', '跨隔离边界使用非独立档位需要明确确认 / Crossing the isolation boundary needs explicit confirmation', { needsConfirmation: true })
    }
    const ts = now()
    const map = { ...(state.bindings[id] || {}) }
    const binding = { spaceId: targetId, mode, enabled: true, updatedAt: ts }
    if (scopeConfig !== undefined) binding.scopeConfig = scopeConfig
    else if (mode === 'scoped' && map[targetId]?.mode === mode && !map[targetId].removed && Object.hasOwn(map[targetId], 'scopeConfig')) binding.scopeConfig = normalizeScopeConfig(map[targetId].scopeConfig)
    map[targetId] = binding
    state.bindings[id] = map
    return { out: { ok: true, action: 'bind', id, targetId, mode, changed: true }, rowId: id, changed: true }
  }

  function applyUnbind(input, ctx) {
    const { state } = ctx
    const id = typeof input.id === 'string' ? input.id : ''
    const targetId = typeof input.targetId === 'string' ? input.targetId : ''
    if (!targetId) throw new Problem('invalid-argument', '缺少目标空间 / Missing target workspace')
    const item = itemFor(ctx, id)
    if (!item) throw new Problem('not-found', '找不到资源 / Resource not found')
    const stored = state.bindings[id]?.[targetId]
    const hasStored = plain(stored) && stored.removed !== true
    const derived = derivedBindings(item, ctx.scan.spaces, state).find(b => b.spaceId === targetId)
    const hasDerived = !!derived
    if (!hasStored && !hasDerived) throw new Problem('not-found', '没有找到对应绑定 / Binding not found')
    const ts = now()
    const map = { ...(state.bindings[id] || {}) }
    const previousMode = plain(stored) && stored.removed !== true && typeof stored.mode === 'string'
      ? stored.mode : derived?.mode
    map[targetId] = {
      spaceId: targetId, removed: true, enabled: false, updatedAt: ts,
      ...(typeof previousMode === 'string' ? { mode: previousMode } : {}),
    }
    state.bindings[id] = map
    return { out: { ok: true, action: 'unbind', id, targetId }, rowId: id, changed: true }
  }

  function applyEnable(input, ctx) {
    const { state } = ctx
    const id = typeof input.id === 'string' ? input.id : ''
    if (typeof input.enabled !== 'boolean') throw new Problem('invalid-argument', '缺少 enabled 布尔值 / enabled must be a boolean')
    const enabled = input.enabled
    const item = itemFor(ctx, id)
    if (!item) throw new Problem('not-found', '找不到资源 / Resource not found')
    const ts = now()
    if (typeof input.targetId === 'string' && input.targetId) {
      const targetId = input.targetId
      const stored = state.bindings[id]?.[targetId]
      let binding = null
      if (plain(stored) && stored.removed !== true) {
        binding = { spaceId: targetId, mode: stored.mode, enabled: stored.enabled !== false }
        if (plain(stored.scopeConfig)) binding.scopeConfig = clone(stored.scopeConfig)
      } else if (!(plain(stored) && stored.removed === true)) {
        const derived = derivedBindings(item, ctx.scan.spaces, state).find(b => b.spaceId === targetId)
        if (derived) binding = { spaceId: targetId, mode: derived.mode, enabled: true }
      }
      if (!binding) throw new Problem('not-found', '没有找到对应绑定 / Binding not found')
      if (enabled) {
        const row = publicRow(item, state, ctx.scan.spaces)
        if (row.visibility !== 'public') throw new Problem('forbidden', '资源当前为私有，不能启用绑定 / Resource is private; cannot enable binding')
        if (!row.modes.includes(binding.mode)) throw new Problem('unsupported-mode', '该资源不支持当前档位 / This resource does not support this tier', { modes: row.modes })
      }
      const map = { ...(state.bindings[id] || {}) }
      map[targetId] = { ...binding, enabled, updatedAt: ts }
      state.bindings[id] = map
      return { out: { ok: true, action: 'enable', id, targetId, enabled }, rowId: id, changed: true }
    }
    toggleSingleSource(input, ctx, item, enabled, ts)
    return { out: { ok: true, action: 'enable', id, enabled }, rowId: id, changed: true }
  }

  function applySource(input, ctx) {
    const { state } = ctx
    let enabled
    if (typeof input.enabled === 'boolean') enabled = input.enabled
    else if (input.disabled === true) enabled = false
    else throw new Problem('invalid-argument', '缺少 enabled 布尔值 / enabled must be a boolean')
    const ts = now()
    const id = typeof input.id === 'string' ? input.id : ''
    if (id) {
      const item = itemFor(ctx, id)
      if (!item) throw new Problem('not-found', '找不到资源 / Resource not found')
      toggleSingleSource(input, ctx, item, enabled, ts)
      return { out: { ok: true, action: 'source', id, enabled }, rowId: id, changed: true }
    }
    const sourceId = typeof input.sourceId === 'string' ? input.sourceId : ''
    if (!sourceId) throw new Problem('invalid-argument', '缺少资源来源 / Missing source id')
    if (sourceId === 'pool') throw new Problem('invalid-argument', '请指定池条目 ID / Specify a pool entry id')
    if (sourceId !== 'main' && !ctx.spacesById.has(sourceId)) throw new Problem('not-found', '来源空间不存在 / Source workspace not found')
    state.sourceState[sourceId] = { enabled, updatedAt: ts }
    if (!enabled) {
      for (const row of ctx.scan.rows) if (row.sourceId === sourceId) pauseAllBindings(row, ctx, ts)
    }
    return { out: { ok: true, action: 'source', sourceId, enabled }, rowId: null, changed: true }
  }

  function applyRemove(input, ctx) {
    const { state } = ctx
    const id = typeof input.id === 'string' ? input.id : ''
    const entry = state.entries[id]
    if (!entry) {
      if (ctx.rowMap.has(id)) throw new Problem('forbidden', '来源条目不能在这里删除，请从来源卸载 / Source entries cannot be removed here; uninstall at the source')
      throw new Problem('not-found', '找不到池条目 / Pool entry not found')
    }
    const used = bindingUserList(entry, state, ctx.spacesById)
    if (used.length) {
      throw new Problem('in-use', '条目仍被绑定引用，请先解除绑定 / Entry is still bound; unbind it first', {
        bindings: used, users: used, migration: migrationInfo(entry),
      })
    }
    delete state.entries[id]
    delete state.bindings[id]
    delete state.overrides[id]
    if (mainHome) {
      try { deleteSecretsForEntry(mainHome, id) } catch {}
      try { revokePoolOAuth(mainHome, id) } catch {}
      try { removePoolPackageEntry(mainHome, id) } catch {}
    }
    return { out: { ok: true, action: 'remove', id, removed: true }, rowId: null, changed: true }
  }

  /**
   * 清理已删除或已归档目标空间的所有资源绑定（消除僵尸绑定锁死池删除）。
   */
  function applyPurgeTarget(input, ctx) {
    const targetId = typeof input.targetId === 'string' ? input.targetId : ''
    if (!targetId || targetId === 'main' || targetId === 'pool') {
      throw new Problem('invalid-argument', '无效的目标空间 ID / Invalid target workspace id')
    }
    const { state } = ctx
    const purged = []
    for (const [rowId, map] of Object.entries(state.bindings)) {
      if (!plain(map) || !Object.hasOwn(map, targetId)) continue
      delete map[targetId]
      purged.push(rowId)
      if (!Object.keys(map).length) delete state.bindings[rowId]
    }
    return { out: { ok: true, action: 'purgeTarget', targetId, purged }, rowId: null, changed: purged.length > 0 }
  }

  function poolEntryOrThrow(ctx, id) {
    if (!id) throw new Problem('invalid-argument', '缺少池条目 ID / Missing pool entry id')
    const entry = ctx.state.entries[id]
    if (entry) return entry
    if (ctx.rowMap.has(id)) {
      throw new Problem('forbidden', '来源条目没有池版本历史，请发布或更新池条目 / Source entries have no pool release history; publish or update a pool entry instead')
    }
    throw new Problem('not-found', '找不到池条目 / Pool entry not found')
  }

  function applyUpdate(input, ctx) {
    const id = typeof input.id === 'string' ? input.id : ''
    const entry = poolEntryOrThrow(ctx, id)
    const resource = plain(input.resource) ? input.resource : null
    const pick = key => {
      if (resource && resource[key] !== undefined) return resource[key]
      if (input[key] !== undefined) return input[key]
      return undefined
    }
    const version = sanitizeVersion(pick('version'))
    if (!version) throw new Problem('invalid-argument', '请提供有效的新版本号 / Provide a valid new version')
    const target = { version }
    const description = pick('description')
    if (description !== undefined) target.description = sanitizeDescription(description, 400)

    let payload = plain(entry.payload) ? clone(entry.payload) : {}
    let payloadGiven = false
    let explicitConfig = false
    const extra = pick('payload')
    if (plain(extra)) {
      const copy = clone(extra)
      if (plain(copy)) {
        payload = { ...(plain(payload) ? payload : {}), ...copy }
        payloadGiven = true
        if (['mcpConfig', 'serverConfig', 'config', 'raw'].some(key => Object.hasOwn(copy, key))) explicitConfig = true
      }
    }
    for (const key of ['mcpConfig', 'serverConfig', 'config', 'raw']) {
      const value = pick(key)
      if (value === undefined) continue
      const copy = clone(value)
      if (copy === undefined) continue
      payload = plain(payload) ? payload : {}
      payload[key] = copy
      payloadGiven = true
      explicitConfig = true
    }
    if (explicitConfig && plain(payload)) payload.explicitConfig = true
    if (payloadGiven) target.payload = payload
    for (const key of ['asset', 'digest', 'snapshotId', 'poolId']) {
      const value = pick(key)
      if (value === undefined) continue
      if (value === null) target[key] = null
      else if (key === 'asset') {
        if (plain(value)) { const copy = clone(value); if (plain(copy)) target.asset = copy }
      } else if (typeof value === 'string') target[key] = value.slice(0, 240)
    }

    // No-op detection: same version and every supplied release field equal.
    let same = (entry.version || '') === version
    if (same) {
      for (const key of SWITCH_KEYS) {
        if (!Object.hasOwn(target, key)) continue
        const current = entry[key] === undefined ? null : entry[key]
        if (JSON.stringify(current) !== JSON.stringify(target[key])) { same = false; break }
      }
    }
    if (same) {
      return { out: { ok: true, action: 'update', id, unchanged: true, deferred: false, version: entry.version || '' }, rowId: id, changed: false }
    }

    const ts = now()
    // A new release payload/config requires a new SDK handshake; an old proof
    // must not silently carry over to a changed server definition.
    if (payloadGiven && entry.kind === 'mcp') delete entry.scopedProtocol
    const decision = decideSwitch(entry, ctx, 'update', target, ts)
    entry.updatedAt = ts
    if (decision.deferred) {
      return {
        out: { ok: true, action: 'update', id, deferred: true, reason: decision.reason, busyWith: decision.busyWith,
          unknownWith: decision.unknownWith, pending: publicPending(entry.pendingUpdate) },
        rowId: id, changed: true,
      }
    }
    return {
      out: { ok: true, action: 'update', id, deferred: false, switched: true, fromVersion: decision.fromVersion,
        toVersion: decision.toVersion, archivedRelease: decision.archivedRelease },
      rowId: id, changed: true,
    }
  }

  function applyCancelUpdate(input, ctx) {
    const id = typeof input.id === 'string' ? input.id : ''
    const entry = poolEntryOrThrow(ctx, id)
    if (!plain(entry.pendingUpdate)) throw new Problem('not-found', '没有待生效的版本更新 / No pending version update')
    const cancelled = publicPending(entry.pendingUpdate)
    delete entry.pendingUpdate
    entry.updatedAt = now()
    return { out: { ok: true, action: 'cancelUpdate', id, cancelled: true, pending: cancelled }, rowId: id, changed: true }
  }

  function applyRestoreVersion(input, ctx) {
    const id = typeof input.id === 'string' ? input.id : ''
    const entry = poolEntryOrThrow(ctx, id)
    const versions = Array.isArray(entry.versions) ? entry.versions : []
    const archiveId = typeof input.archiveId === 'string' ? input.archiveId : ''
    const wantedVersion = input.version !== undefined ? sanitizeVersion(input.version) : ''
    let record = null
    if (archiveId) record = versions.find(item => item.archiveId === archiveId) || null
    else if (input.version !== undefined) {
      for (let i = versions.length - 1; i >= 0; i--) {
        if ((versions[i].version || '') === wantedVersion) { record = versions[i]; break }
      }
    }
    if (!record) {
      throw new Problem('not-found', '找不到要恢复的归档版本 / Archived release not found', { archived: migrationInfo(entry).versions })
    }
    const ts = now()
    const decision = decideSwitch(entry, ctx, 'restore', { archiveId: record.archiveId, version: record.version || '' }, ts)
    if (decision.deferred) {
      return {
        out: { ok: true, action: 'restoreVersion', id, deferred: true, reason: decision.reason, busyWith: decision.busyWith,
          unknownWith: decision.unknownWith, pending: publicPending(entry.pendingUpdate) },
        rowId: id, changed: true,
      }
    }
    return {
      out: { ok: true, action: 'restoreVersion', id, deferred: false, restored: true, fromVersion: decision.fromVersion,
        toVersion: decision.toVersion, restoredRelease: decision.restored },
      rowId: id, changed: true,
    }
  }

  function applyDeleteVersion(input, ctx) {
    const { state } = ctx
    const id = typeof input.id === 'string' ? input.id : ''
    const entry = poolEntryOrThrow(ctx, id)
    const activeVersion = entry.version || ''
    const versions = Array.isArray(entry.versions) ? entry.versions.slice() : []
    const archiveId = typeof input.archiveId === 'string' ? input.archiveId : ''
    const wantedVersion = input.version !== undefined ? sanitizeVersion(input.version) : ''
    const ts = now()

    let archiveIndex = -1
    if (archiveId) archiveIndex = versions.findIndex(item => item.archiveId === archiveId)
    else if (input.version !== undefined) {
      for (let i = versions.length - 1; i >= 0; i--) {
        if ((versions[i].version || '') === wantedVersion) { archiveIndex = i; break }
      }
      if (archiveIndex < 0 && activeVersion !== wantedVersion) {
        throw new Problem('not-found', '找不到该版本 / Release not found', { archived: migrationInfo(entry).versions })
      }
    } else {
      throw new Problem('invalid-argument', '请指定要删除的版本 / Specify the release to delete')
    }
    if (archiveId && archiveIndex < 0) {
      throw new Problem('not-found', '找不到该归档版本 / Archived release not found', { archived: migrationInfo(entry).versions })
    }

    if (archiveIndex >= 0) {
      const record = versions[archiveIndex]
      const pending = plain(entry.pendingUpdate) ? entry.pendingUpdate : null
      const pendingTargetsRecord = !!pending && (
        (pending.kind === 'restore' && pending.archiveId === record.archiveId) ||
        (pending.kind === 'update' && (record.version || '') !== activeVersion && (pending.version || '') === (record.version || ''))
      )
      if (pendingTargetsRecord) {
        const users = bindingUserList(entry, state)
        throw new Problem('in-use', '该归档版本被待生效的迁移引用，请先取消或等待切换完成 / This archived release is referenced by a pending switch', {
          users, bindings: users, migration: migrationInfo(entry), pending: publicPending(pending),
        })
      }
      versions.splice(archiveIndex, 1)
      entry.versions = versions
      entry.updatedAt = ts
      return {
        out: { ok: true, action: 'deleteVersion', id, deleted: { archiveId: record.archiveId, version: record.version || '' }, currentVersion: activeVersion },
        rowId: id, changed: true,
      }
    }

    // The target is the active release.
    const users = bindingUserList(entry, state)
    if (users.length) {
      throw new Problem('in-use', '该版本仍被引用，不能删除；请先解除绑定或迁移到其他版本 / Release is still referenced; unbind or migrate first', {
        users, bindings: users, migration: migrationInfo(entry), version: activeVersion,
      })
    }
    delete entry.pendingUpdate
    if (versions.length) {
      const promoted = versions.pop()
      entry.versions = versions
      entry.version = promoted.version || ''
      for (const key of SWITCH_KEYS) {
        if (promoted[key] === undefined) delete entry[key]
        else {
          const copy = clone(promoted[key])
          if (copy !== undefined) entry[key] = copy
        }
      }
      if (entry.kind === 'mcp') delete entry.scopedProtocol
      entry.updatedAt = ts
      return {
        out: { ok: true, action: 'deleteVersion', id, deleted: { version: activeVersion }, promoted: { archiveId: promoted.archiveId, version: promoted.version || '' } },
        rowId: id, changed: true,
      }
    }
    delete state.entries[id]
    delete state.bindings[id]
    delete state.overrides[id]
    return { out: { ok: true, action: 'deleteVersion', id, deleted: { version: activeVersion }, removedEntry: true }, rowId: null, changed: true }
  }

  const handlers = {
    publish: applyPublish,
    visibility: applyVisibility,
    bind: applyBind,
    unbind: applyUnbind,
    enable: applyEnable,
    source: applySource,
    remove: applyRemove,
    update: applyUpdate,
    cancelUpdate: applyCancelUpdate,
    restoreVersion: applyRestoreVersion,
    deleteVersion: applyDeleteVersion,
    purgeTarget: applyPurgeTarget,
  }

  function apply(input) {
    try {
      if (!plain(input) || typeof input.action !== 'string' || !ACTIONS.includes(input.action)) {
        return { ok: false, code: 'invalid-action', error: '不支持的资源中心操作 / Unsupported resource center action' }
      }
      if (!mainHome) return { ok: false, code: 'storage-error', error: '缺少资源中心主目录 / Missing resource center home' }
      const scan = scanInventory({ registry, mainHome, installAnchor })
      const rowMap = new Map(scan.rows.map(row => [row.id, row]))
      const spacesById = new Map(scan.spaces.map(record => [record.id, record]))
      return withLock(() => {
        const state = readState()
        const ctx = { state, scan, rowMap, spacesById }
        const ts = now()
        // Advance pending release switches whose references are idle now. The
        // activity facts come only from trusted in-process probes, never input.
        const pre = settleAll(ctx, ts, null)
        let result
        if (input.action === 'settle') {
          result = { out: { ok: true, action: 'settle', settled: pre.settled, deferred: pre.deferred, cancelled: pre.cancelled }, rowId: null, changed: false }
        } else {
          result = handlers[input.action](input, ctx)
        }
        const preMutated = pre.settled.length > 0 || pre.cancelled.length > 0
        if (result.changed !== false || preMutated) {
          state.revision = (Number.isSafeInteger(state.revision) ? state.revision : 0) + 1
          state.updatedAt = now()
          writeState(state)
        }
        const response = { ...result.out, revision: state.revision }
        if (preMutated) {
          response.settledUpdates = [...pre.settled, ...pre.cancelled].map(item => ({
            id: item.id, kind: item.kind || 'update', toVersion: item.toVersion ?? item.version ?? '',
          }))
        }
        if (result.rowId) {
          const row = makeRowFor(ctx, result.rowId)
          if (row) response.row = row
        }
        return response
      })
    } catch (error) {
      if (error instanceof Problem) return { ok: false, code: error.code, error: error.message, ...error.extra }
      return { ok: false, code: 'storage-error', error: '资源中心操作失败，请检查状态文件权限 / Resource center operation failed' }
    }
  }

  // Trusted host-side entry point: advance pending switches with optional
  // explicit activity facts (e.g. from a hostManager 'status' listener or the
  // main-host agent/job tracker). Never expose `activity` through HTTP input.
  function settle(activity, expectedRevision) {
    try {
      if (!mainHome) return { ok: false, code: 'storage-error', error: '缺少资源中心主目录 / Missing resource center home' }
      const scan = scanInventory({ registry, mainHome, installAnchor })
      const rowMap = new Map(scan.rows.map(row => [row.id, row]))
      const spacesById = new Map(scan.spaces.map(record => [record.id, record]))
      return withLock(() => {
        const state = readState()
        if (expectedRevision !== undefined && state.revision !== expectedRevision) return { ok:false, code:'state-changed' }
        const ctx = { state, scan, rowMap, spacesById }
        const ts = now()
        const summary = settleAll(ctx, ts, activity)
        const mutated = summary.settled.length > 0 || summary.cancelled.length > 0
        if (mutated) {
          state.revision = (Number.isSafeInteger(state.revision) ? state.revision : 0) + 1
          state.updatedAt = ts
          writeState(state)
        }
        return { ok: true, action: 'settle', ...summary, revision: state.revision }
      })
    } catch (error) {
      if (error instanceof Problem) return { ok: false, code: error.code, error: error.message, ...error.extra }
      return { ok: false, code: 'storage-error', error: '资源中心操作失败，请检查状态文件权限 / Resource center operation failed' }
    }
  }

  // -------------------------------------------------------------------------
  // Host-internal readers (never wire these to an HTTP/client response)

  function internalGetPoolEntry(id) {
    if (typeof id !== 'string' || !id) return null
    try {
      const entry = readState().entries[id]
      if (!entry) return null
      return materializeEntry(entry, scanInventory({ registry, mainHome, installAnchor }))
    } catch { return null }
  }

  function internalPoolList(options = {}) {
    try {
      const state = readState()
      const kind = plain(options) && typeof options.kind === 'string' ? options.kind : ''
      const scan = scanInventory({ registry, mainHome, installAnchor })
      return Object.values(state.entries)
        .filter(entry => !kind || entry.kind === kind)
        .map(entry => materializeEntry(entry, scan))
    } catch { return [] }
  }

  function resolveRuntimePoolMcpConfig(entry) {
    const payload = plain(entry.payload) ? entry.payload : {}
    let cfg = null
    if (plain(payload.poolPackage) && payload.poolPackage.versionId) {
      const verified = verifyPoolVersion(mainHome, payload.poolPackage.versionId, payload.poolPackage.hash || null)
      const pkgName = payload.poolPackage.packageName || verified.record.packageName
      const binName = payload.poolPackage.bin || verified.record.bin
      let nodePath = process.execPath
      let binFile = null
      if (payload.poolPackage.source === 'npm' && payload.sourceMeta?.integrity && payload.sourceMeta?.registry) {
        const info = {
          source: pkgName,
          version: entry.version || verified.record.version,
          integrity: payload.sourceMeta.integrity,
          registry: payload.sourceMeta.registry,
          tarball: payload.sourceMeta.tarball,
        }
        const inspected = inspectNpm(info, verified.dir)
        nodePath = inspected.node
        binFile = inspected.binPaths?.[binName] || null
      } else {
        const pkgDir = path.join(verified.dir, 'node_modules', ...String(pkgName).split('/'))
        const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
        const bins = typeof pkgJson.bin === 'string'
          ? { [String(pkgName).split('/').at(-1)]: pkgJson.bin }
          : (plain(pkgJson.bin) ? pkgJson.bin : {})
        const rel = binName ? bins[binName] : Object.values(bins)[0]
        if (typeof rel === 'string' && rel) {
          binFile = path.resolve(pkgDir, rel)
          if (!fs.lstatSync(binFile, { throwIfNoEntry: false })?.isFile()) binFile = null
        }
      }
      if (!binFile) return { ok: false, code: 'CONFIG_INVALID', error: 'missing pool mcp bin' }
      const extraArgs = Array.isArray(payload.poolPackage.args) ? payload.poolPackage.args : []
      cfg = {
        serverName: entry.name,
        transport: 'stdio',
        command: nodePath,
        args: [binFile, ...extraArgs],
        cwd: typeof payload.poolPackage.cwd === 'string' && payload.poolPackage.cwd ? payload.poolPackage.cwd : ensurePoolRuntimeDir(mainHome, entry.name),
      }
    } else if (payload.devLink === true && entry.id) {
      const verified = verifyPoolDevLink(mainHome, entry.id)
      const rawCfg = payload.mcpConfig ?? payload.serverConfig ?? payload.config ?? null
      if (plain(rawCfg)) {
        cfg = clone(rawCfg)
        if (!cfg.cwd && cfg.transport === 'stdio') cfg.cwd = verified.targetPath
      }
    } else {
      const raw = payload.mcpConfig ?? payload.serverConfig ?? payload.config ?? payload.raw ?? payload.payload?.mcpConfig ?? payload.payload?.config
      if (raw !== undefined) cfg = clone(raw)
    }
    if (!plain(cfg)) return null
    if (cfg.transport === 'stdio' && !cfg.cwd && mainHome && entry.managedBy === 'pool-install') {
      try { cfg.cwd = ensurePoolRuntimeDir(mainHome, entry.name) } catch {}
    }
    if (mainHome) {
      try {
        const sec = getSecretValuesInternal(mainHome, entry.id)
        if (cfg.transport === 'stdio' && Object.keys(sec.env).length) {
          cfg.env = { ...(plain(cfg.env) ? cfg.env : {}), ...sec.env }
          cfg._poolSecretEnvKeys = Object.keys(sec.env)
        }
        if (cfg.transport === 'streamable-http' && Object.keys(sec.headers).length) {
          cfg.headers = { ...(plain(cfg.headers) ? cfg.headers : {}), ...sec.headers }
          cfg._poolSecretHeaderKeys = Object.keys(sec.headers)
        }
      } catch {}
    }
    if (plain(payload.oauth) && payload.oauth.enabled !== false && !cfg.oauth) {
      cfg.oauth = clone(payload.oauth)
    }
    if (plain(cfg.oauth) && cfg.oauth.enabled !== false) {
      cfg._poolOAuthEntryId = entry.id
    }
    return { ok: true, id: entry.id, sourceId: 'pool', name: entry.name, config: cfg }
  }

  function internalMcpConfig(query = {}) {
    try {
      if (!plain(query)) return { ok: false, error: 'not found' }
      let id = typeof query.id === 'string' ? query.id : ''
      const name = typeof query.name === 'string' ? query.name : ''
      const sourceId = typeof query.sourceId === 'string' ? query.sourceId : ''
      if (!id && name && sourceId && sourceId !== 'pool') id = resourceId(sourceId, 'mcp', name)
      if (id && !id.startsWith('pool:')) {
        // Not a pool id: fall through to the live-source lookup below.
      } else if (id || (name && sourceId === 'pool')) {
        const state = readState()
        const rawEntry = id ? state.entries[id] : Object.values(state.entries).find(e => e.kind === 'mcp' && e.name === name)
        if (rawEntry) {
          if (rawEntry.kind !== 'mcp') return { ok: false, error: 'not found' }
          if (rawEntry.enabled === false) return { ok: false, code: 'DISABLED', error: 'disabled' }
          const scan = scanInventory({ registry, mainHome, installAnchor })
          const entry = materializeEntry(rawEntry, scan)
          const resolvedPool = resolveRuntimePoolMcpConfig(entry)
          if (resolvedPool) return resolvedPool
          const payload = plain(entry.payload) ? entry.payload : {}
          const ref = plain(payload.configRef) ? payload.configRef : null
          if (ref) {
            const hidden = sourceRecordHidden(ref.sourceId, scan.spaces)
            return hidden
              ? { ok: false, code: 'SOURCE_HIDDEN', error: 'source hidden' }
              : { ok: false, code: 'CONFIG_UNAVAILABLE', error: 'credential reference unavailable' }
          }
          return { ok: false, error: 'no config' }
        }
      }
      if (name && sourceId === 'pool') {
        const entry = Object.values(readState().entries).find(e => e.kind === 'mcp' && e.name === name)
        if (!entry) return { ok: false, error: 'not found' }
        const scan = scanInventory({ registry, mainHome, installAnchor })
        const materialized = materializeEntry(entry, scan)
        const resolvedPool = resolveRuntimePoolMcpConfig(materialized)
        if (resolvedPool) return resolvedPool
        return { ok: false, error: 'no config' }
      }
      if (name && (sourceId === 'main' || sourceId)) {
        const scan = scanInventory({ registry, mainHome, installAnchor })
        if (sourceRecordHidden(sourceId, scan.spaces)) return { ok: false, code: 'SOURCE_HIDDEN', error: 'source hidden' }
        const rid = resourceId(sourceId, 'mcp', name)
        const raw = scan.rawById[rid]
        if (raw && raw.config !== undefined) return { ok: true, id: rid, sourceId, name, config: clone(raw.config) }
        const row = scan.rows.find(r => r.id === rid)
        if (row) {
          const again = scanInventory({ registry, mainHome, installAnchor })
          const found = again.rawById[rid]
          if (found && found.config !== undefined) return { ok: true, id: rid, sourceId, name, config: clone(found.config) }
        }
      }
    } catch {}
    return { ok: false, error: 'not found' }
  }

  // Host-internal decision for one (row, target) pair. Used by service owners
  // to honor unbind tombstones even when the registry still has legacy
  // allowlists (allowedGroups / allowedSkills / ...).
  function internalBindingDecision(query = {}) {
    try {
      if (!plain(query)) return { ok: false, error: 'invalid query' }
      const spaceId = typeof query.spaceId === 'string' ? query.spaceId : (typeof query.targetId === 'string' ? query.targetId : '')
      if (!spaceId) return { ok: false, error: 'missing spaceId' }
      let rowId = typeof query.id === 'string' && query.id ? query.id : (typeof query.rowId === 'string' ? query.rowId : '')
      if (!rowId && typeof query.name === 'string' && query.name) {
        const sourceId = typeof query.sourceId === 'string' && query.sourceId ? query.sourceId : 'main'
        const kind = typeof query.kind === 'string' && validKind(query.kind) ? query.kind : 'mcp'
        rowId = resourceId(sourceId, kind, query.name)
      }
      if (!rowId) return { ok: false, error: 'missing resource id or name' }
      const state = readState()
      const stored = state.bindings[rowId]?.[spaceId]
      if (plain(stored) && stored.removed === true) {
        return {
          ok: true, rowId, spaceId, state: 'removed', removed: true,
          ...(typeof stored.mode === 'string' ? { mode: stored.mode } : {}),
        }
      }
      const scan = scanInventory({ registry, mainHome, installAnchor })
      const live = scan.rows.find(row => row.id === rowId) || (state.entries[rowId] ? poolItem(state.entries[rowId]) : null)
      if (!live) return { ok: true, rowId, spaceId, state: 'none' }
      const enabled = effectiveEnabled(live, state)
      const hiddenSource = hiddenSourceOf(live, scan.spaces)
      if (plain(stored)) {
        const on = stored.enabled !== false
        let status = on ? (enabled ? 'active' : 'offline') : (enabled ? 'paused' : 'offline')
        if (status === 'active' && hiddenSource && stored.mode !== 'independent') status = 'paused'
        const decision = { ok: true, rowId, spaceId, state: 'explicit', explicit: true, mode: stored.mode, enabled: on, status, ...(hiddenSource ? { sourceHidden: true } : {}) }
        // The per-binding scoped config is host-internal only. It never enters
        // publicRow/bindings, HTTP results or client messages. Invalid stored
        // data is represented as null so the consumer fails closed.
        if (stored.mode === 'scoped' && live.kind === 'mcp' && live.sourceId === 'pool' && Object.hasOwn(stored, 'scopeConfig')) {
          try { decision.scopeConfig = normalizeScopeConfig(stored.scopeConfig) } catch { decision.scopeConfig = null }
        }
        return decision
      }
      const derived = derivedBindings(live, scan.spaces, state).find(binding => binding.spaceId === spaceId)
      if (derived) {
        let status = enabled ? 'active' : 'offline'
        if (status === 'active' && hiddenSource && derived.mode !== 'independent') status = 'paused'
        return { ok: true, rowId, spaceId, state: 'derived', derived: true, mode: derived.mode, enabled: true, status, ...(hiddenSource ? { sourceHidden: true } : {}) }
      }
      return { ok: true, rowId, spaceId, state: 'none' }
    } catch {
      return { ok: false, error: 'unavailable' }
    }
  }

  function internalVersions(id) {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'not-found' }
    try {
      const entry = readState().entries[id]
      if (!entry) return { ok: false, error: 'not-found' }
      let originStatus = 'self'
      if (entry.originSourceId || entry.originRowId) {
        try {
          const scan = scanInventory({ registry, mainHome, installAnchor })
          originStatus = scan.rows.some(row => row.id === (entry.originRowId || '') && row.name === entry.name) ? 'live' : 'retained'
        } catch { originStatus = 'unknown' }
      }
      return {
        ok: true,
        id,
        version: entry.version || '',
        archived: (Array.isArray(entry.versions) ? entry.versions : []).map(item => ({
          archiveId: item.archiveId, version: item.version || '', archivedAt: item.archivedAt || null,
          ...(item.digest ? { digest: item.digest } : {}), ...(item.snapshotId ? { snapshotId: item.snapshotId } : {}),
        })),
        pendingUpdate: publicPending(entry.pendingUpdate),
        originStatus,
      }
    } catch { return { ok: false, error: 'unavailable' } }
  }

  function internalReferences(id) {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'not-found' }
    try {
      const scan = scanInventory({ registry, mainHome, installAnchor })
      const state = readState()
      const exists = !!state.entries[id] || scan.rows.some(row => row.id === id)
      if (!exists) return { ok: false, error: 'not-found' }
      const ctx = {
        state, scan,
        rowMap: new Map(scan.rows.map(row => [row.id, row])),
        spacesById: new Map(scan.spaces.map(record => [record.id, record])),
      }
      const evaluation = evaluateReferences(id, ctx, null)
      return {
        ok: true, id, references: evaluation.references, busy: evaluation.busy, idle: evaluation.idle,
        unknown: evaluation.unknown, hold: evaluation.hold, holdOnUnknownActivity,
      }
    } catch { return { ok: false, error: 'unavailable' } }
  }

  const internal = Object.freeze({
    pendingReferences() {
      const state = readState(), targets = new Set()
      let pending = false
      for (const [id, entry] of Object.entries(state.entries)) {
        if (!entry.pendingUpdate) continue
        pending = true
        for (const [key, binding] of Object.entries(state.bindings[id] || {})) {
          if (binding && !binding.removed && binding.enabled !== false && binding.mode !== 'independent') targets.add(key)
        }
      }
      return {revision:state.revision, pending, targets:[...targets]}
    },
    getPoolEntry: internalGetPoolEntry,
    poolList: internalPoolList,
    mcpConfig: internalMcpConfig,
    bindingDecision: internalBindingDecision,
    bindingState: internalBindingDecision,
    versions: internalVersions,
    references: internalReferences,
    settle,
  })

  return { list, get, apply, settle, internal }
}
