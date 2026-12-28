/**
 * MCP 连接器在 1.7「平级实例与公共资源池」里的领域适配层（后端）。
 *
 * 职责：
 * 1. 把资源中心 `center.list({human:true})` 的 MCP 行（sourceId = 'main' | 'pool' | 空间 ID）
 *    解析成某个空间真正要用的连接：shared 或满足协议门槛的 pool scoped，且 `enabled !== false`、
 *    `status === 'active'`；旧空间没有绑定记录时沿用 `allowedGroups` 白名单（兼容 1.6）。
 * 2. 从三类来源解析宿主连接配置（原始配置只在本机服务端使用，绝不进入目录/列表/响应）：
 *    - main：主端 desktop/cordis.patch.yml（由 services 现读）；
 *    - 空间来源：该空间自己的 profiles/web/cordis.patch.yml（readSpaceDirectMcpServers）；
 *    - 池自有来源：优先 `center.internal.mcpConfig(...)`，其次本模块的本地快照存储。
 *    配置可能含 env/headers 等敏感项：快照文件只写在本机 plugin-data 下，权限 0600。
 * 3. 维护 owner 侧「手动恢复闸门」：同名直连自动暂停（暂停后关闭直连不得自动切回，Q96）、
 *    来源主动关闭/隐身/移除后的手动恢复（Q94/Q102），以及来源退出再上线后的「可重新连接」标记。
 *
 * 说明（不伪造能力）：只有池自有 sourceId='pool' 且经服务端真实握手确认过的 MCP 才可能声明
 * scoped；服务连接时还会再次核对 SDK capabilities。其它来源的 scoped 一律不提供；shared 档
 * 由 owner 连接池按来源配置代建连接；independent 由资源中心 / 空间自己的直连连接器承接。
 */
import fs from 'node:fs'
import path from 'node:path'
import { workspacesDataRoot } from './paths.js'
import { readJsonSafe, writeJsonAtomic } from './fs-utils.js'
import { readSpaceDirectMcpServers } from './generator.js'
import { serviceFact, serviceReason, normalizeScopeConfig } from './hall/services-pool.js'
import { parseMcpToolName } from './mcp-proxy-server.js'

// ── 状态 ──
export const CONNECTOR_STATES = Object.freeze({
  ONLINE: 'online',
  TAKEOVER: 'takeover',
  PAUSED: 'paused',
  MANUAL: 'manual',
  OFF: 'off',
  DISABLED: 'disabled',
  UNSUPPORTED: 'unsupported',
  CONFLICT: 'conflict',
  ERROR: 'error',
})
/** 真正在提供工具的状态 */
export const SERVING_STATES = new Set(['online', 'takeover'])
/** 需要让空间侧撤销共享工具注册 / 拒绝转发的状态 */
export const BLOCKED_STATES = new Set(['paused', 'manual', 'off', 'disabled', 'unsupported', 'conflict', 'error'])

export function isMcpRow(row) {
  return !!row && typeof row === 'object' && row.kind === 'mcp' && typeof row.name === 'string' && row.name.length > 0
}

/** 公共行只在验证过服务端声明后才会带 scoped；其它来源/未标记资源永远不满足此门槛。 */
export function mcpSupportsScoped(row) {
  return isMcpRow(row) && row.sourceId === 'pool' && Array.isArray(row.modes) && row.modes.includes('scoped')
}

/**
 * 只通过资源中心 host 内部决策读取某条 scoped 绑定的配置；该配置从不进入公共目录或客户端消息。
 * 任意字段不合法/绑定已撤回/决策不可用都 fail-closed。
 */
export function readScopedBinding({ center, row, spaceId } = {}) {
  if (!mcpSupportsScoped(row) || typeof spaceId !== 'string' || !spaceId) return { ok: false }
  try {
    const decide = center?.internal?.bindingDecision
    if (typeof decide !== 'function') return { ok: false }
    const decision = decide({ id: row.id, spaceId })
    if (!decision || typeof decision !== 'object' || decision.ok !== true) return { ok: false }
    if (decision.removed === true || decision.state === 'removed' || decision.state === 'none') return { ok: false }
    if (decision.mode !== undefined && decision.mode !== 'scoped') return { ok: false }
    if (decision.enabled === false || decision.status === 'paused' || decision.status === 'offline') return { ok: false }
    const raw = Object.hasOwn(decision, 'scopeConfig') ? decision.scopeConfig : undefined
    const checked = normalizeScopeConfig(raw)
    if (!checked.ok) return { ok: false }
    return { ok: true, config: checked.config }
  } catch {
    return { ok: false }
  }
}

export function mcpRowsFromCenter(rows) {
  return Array.isArray(rows) ? rows.filter(isMcpRow) : []
}

/** 与 1.6 owner 相同的白名单选择规则（用于无绑定记录的旧空间）。 */
export function legacySelected(space, server) {
  return Boolean(space?.allowedGroups?.some(group => ['*', 'mcp:*', `mcp:${server}`].includes(group)
    || parseMcpToolName(String(group).replace(/^tool:/, ''))?.server === server))
}

/**
 * 只读解析某空间应当享受的共享连接（不读配置、不建连接）。
 *
 * @param {object} opts
 * @param {any[]} opts.rows        center.list({human:true}) 的结果（可为空数组/非数组）
 * @param {any[]} [opts.mainRows] collectMainConfiguredMcpServers(..., {forSharing:true}) 的结果
 * @param {string} opts.spaceId
 * @param {object} opts.space      注册表记录（用于旧白名单）
 * @param {Record<string, any>} [opts.direct] 本空间已启用的直连（旧逻辑用它跳过共享候选）
 * @param {(server: string) => boolean} [opts.isLegacySuppressed] 资源中心显式解绑（tombstone）时抑制旧白名单补回
 * @returns {{ mentions: Set<string>, candidates: any[], unsupported: any[] }}
 *   candidate.origin: 'center' | 'legacy'
 *   candidate.preBlocked?: 'SOURCE_OFF' | 'BINDING_PAUSED' | 'SCOPED_UNSUPPORTED' | 'MODE_UNSUPPORTED'
 *   candidate.conflict?: [{rowId, sourceId}]
 */
export function resolveConnectorPlan({ rows, mainRows = [], spaceId, space, direct = {}, isLegacySuppressed = null }) {
  const byServer = new Map()
  for (const row of mcpRowsFromCenter(rows)) {
    if (row.sourceId === spaceId) continue // 自己的资源不是自己的「绑定来源」
    for (const binding of Array.isArray(row.bindings) ? row.bindings : []) {
      if (!binding || typeof binding !== 'object' || binding.spaceId !== spaceId) continue
      const server = row.name
      if (!byServer.has(server)) byServer.set(server, [])
      byServer.get(server).push({ row, binding })
    }
  }
  const mentions = new Set(byServer.keys())
  const candidates = []
  const unsupported = []

  for (const [server, list] of byServer) {
    const active = [], inactive = [], odd = []
    for (const item of list) {
      const mode = item.binding.mode || 'shared'
      if (mode === 'independent') continue // 独立副本由空间自己的直连承接，不经共享服务
      if (mode === 'shared' || (mode === 'scoped' && mcpSupportsScoped(item.row))) {
        const supported = { ...item, mode }
        const status = item.binding.status ?? 'active'
        if (item.binding.enabled !== false && status === 'active') active.push(supported)
        else inactive.push(supported)
        continue
      }
      odd.push({ ...item, code: mode === 'scoped' ? 'SCOPED_UNSUPPORTED' : 'MODE_UNSUPPORTED' })
    }
    if (active.length > 1) {
      candidates.push({ server, origin: 'center', conflict: active.map(({ row }) => ({ rowId: row.id, sourceId: row.sourceId })) })
      continue
    }
    if (active.length === 1) {
      const { row, binding, mode } = active[0]
      candidates.push({ server, origin: 'center', rowId: row.id, sourceId: row.sourceId, mode, binding, row })
      continue
    }
    if (odd.length) {
      const { row, binding, code } = odd[0]
      unsupported.push({ server, rowId: row.id, sourceId: row.sourceId, mode: binding.mode || 'scoped', code })
      candidates.push({ server, origin: 'center', rowId: row.id, sourceId: row.sourceId, mode: binding.mode, binding, row, preBlocked: code })
      continue
    }
    if (inactive.length) {
      const { row, binding, mode } = inactive[0]
      const status = binding.status ?? 'paused'
      candidates.push({ server, origin: 'center', rowId: row.id, sourceId: row.sourceId, mode, binding, row,
        preBlocked: status === 'offline' ? 'SOURCE_OFF' : 'BINDING_PAUSED' })
      continue
    }
    // 只有 independent 绑定：不产生共享候选，也不用旧白名单补回。
  }

  // 旧空间兼容：没有任何绑定记录涉及的服务器，沿用 allowedGroups 选择主端行。
  for (const row of mainRows) {
    const server = row.server
    if (!server || mentions.has(server)) continue
    if (!legacySelected(space, server)) continue
    if (Object.hasOwn(direct, server)) continue // 旧行为：有直连就静默让位，直连撤下自动恢复
    // 资源中心显式解绑留下的 tombstone 优先于旧 allowedGroups：不能把已解绑的资源又悄悄供出来。
    if (typeof isLegacySuppressed === 'function') {
      let suppressed = false
      try { suppressed = isLegacySuppressed(server) === true } catch { suppressed = false }
      if (suppressed) continue
    }
    candidates.push({ server, origin: 'legacy', rowId: row.id || `mcp-server-${server}`, sourceId: 'main', mode: 'shared', mainRow: row })
  }
  return { mentions, candidates, unsupported }
}

// ── 恢复闸门 / 接管标记（owner 侧持久状态，0600） ──

function recoveryFile(mainHome) {
  return path.join(workspacesDataRoot(mainHome), 'mcp-recovery.json')
}

export function createRecoveryStore({ mainHome, file } = {}) {
  const target = file || recoveryFile(mainHome)
  let state = null
  function load() {
    if (state) return state
    const data = readJsonSafe(target, null)
    state = {
      version: 1,
      holds: data && typeof data.holds === 'object' && data.holds ? { ...data.holds } : {},
      reconnects: data && typeof data.reconnects === 'object' && data.reconnects ? { ...data.reconnects } : {},
    }
    return state
  }
  function save() {
    try {
      writeJsonAtomic(target, state)
      try { fs.chmodSync(target, 0o600) } catch {}
    } catch { /* 状态文件不可写不阻断目录；闸门仍在内存里 */ }
  }
  function k(spaceId, sourceId, server) { return `${spaceId}\u0000${sourceId}\u0000${server}` }
  return {
    getHold(spaceId, sourceId, server) { return load().holds[k(spaceId, sourceId, server)] || null },
    holdsForSpace(spaceId) {
      return Object.values(load().holds).filter(h => h && h.spaceId === spaceId)
    },
    /** @returns {boolean} 是否发生变化 */
    setHold({ spaceId, sourceId, server, rowId = null, reason }) {
      const s = load(), key = k(spaceId, sourceId, server)
      const prev = s.holds[key]
      if (prev && prev.reason === reason && prev.rowId === rowId) return false
      s.holds[key] = { spaceId, sourceId, server, rowId, reason, at: new Date().toISOString() }
      save()
      return true
    },
    clearHold(spaceId, sourceId, server) {
      const s = load(), key = k(spaceId, sourceId, server)
      if (!s.holds[key]) return false
      delete s.holds[key]
      save()
      return true
    },
    clearHoldByRow(rowId, spaceId) {
      const s = load()
      let changed = false
      for (const [key, hold] of Object.entries(s.holds)) {
        if (hold && hold.rowId === rowId && hold.spaceId === spaceId) { delete s.holds[key]; changed = true }
      }
      if (changed) save()
      return changed
    },
    pruneHolds(spaceId, validKeys) {
      const s = load()
      let changed = false
      for (const [key, hold] of Object.entries(s.holds)) {
        if (hold && hold.spaceId === spaceId && !validKeys.has(key)) { delete s.holds[key]; changed = true }
      }
      if (changed) save()
      return changed
    },
    getReconnect(spaceId, sourceId, server) { return load().reconnects[k(spaceId, sourceId, server)] || null },
    setReconnect({ spaceId, sourceId, server, rowId = null }) {
      const s = load(), key = k(spaceId, sourceId, server)
      if (s.reconnects[key]) return false
      s.reconnects[key] = { spaceId, sourceId, server, rowId, at: new Date().toISOString() }
      save()
      return true
    },
    clearReconnect(spaceId, sourceId, server) {
      const s = load(), key = k(spaceId, sourceId, server)
      if (!s.reconnects[key]) return false
      delete s.reconnects[key]
      save()
      return true
    },
    clearReconnectByRow(rowId, spaceId) {
      const s = load()
      let changed = false
      for (const [key, rec] of Object.entries(s.reconnects)) {
        if (rec && rec.rowId === rowId && rec.spaceId === spaceId) { delete s.reconnects[key]; changed = true }
      }
      if (changed) save()
      return changed
    },
    snapshot() { return JSON.parse(JSON.stringify(load())) },
  }
}

// ── 原始配置解析（仅服务端内部；永不进入目录） ──

/**
 * 读取空间来源（sourceId = 某空间 ID）自己的连接器配置。
 * @returns {{ state: 'ok', config: object } | { state: 'disabled' } | { state: 'missing' }}
 */
export function readSpaceMcpConfig({ mainHome, sourceId, name, installAnchor = null }) {
  try {
    const all = readSpaceDirectMcpServers({ mainHome, spaceId: sourceId, installAnchor, includeDisabled: true })
    if (!Object.hasOwn(all, name)) return { state: 'missing' }
    const raw = all[name]
    if (!raw || typeof raw !== 'object') return { state: 'missing' }
    const { disabled, ...config } = raw
    if (disabled === true) return { state: 'disabled' }
    return { state: 'ok', config }
  } catch {
    return { state: 'missing' }
  }
}

/**
 * 来源空间在 owner 视角的运行事实：
 * - running：空间宿主在运行（并不代表它的 MCP 进程归 owner 所有；owner 池始终按来源配置代建连接）
 * - exited：宿主已停止/崩溃/未启动 → 可由资源中心（owner 池）接管托管
 * - gone / hidden：已删档或隐身 → 对其它空间不可用
 */
export function sourceRuntimeStatus({ sourceId, registry, instances }) {
  if (sourceId === 'main' || sourceId === 'pool') return { kind: sourceId, running: sourceId === 'main' }
  let rec = null
  try { rec = registry?.get?.(sourceId) || null } catch {}
  if (!rec || rec.archived) return { kind: 'gone', running: false, code: 'SOURCE_GONE' }
  if (rec.instancePolicy?.inbound === 'hidden') return { kind: 'hidden', running: false, code: 'SOURCE_HIDDEN' }
  const inst = instances?.get?.(sourceId)
  const running = !!inst && ['running', 'keepalive', 'starting'].includes(inst.state) && !inst.safeMode
  return { kind: running ? 'running' : 'exited', running, code: running ? null : 'SOURCE_EXITED' }
}

/** 读取池自有来源的原始配置：优先资源中心内部接口，其次本地快照存储。 */
export function resolvePoolConfig({ row, center, store }) {
  try {
    const internal = center?.internal
    if (internal && typeof internal.mcpConfig === 'function') {
      const got = internal.mcpConfig({ id: row.id, name: row.name, sourceId: 'pool' })
      if (got && got.ok && got.config && typeof got.config === 'object') return { ok: true, config: got.config }
      if (got && got.ok === false && got.code === 'DISABLED') return { ok: false, code: 'DISABLED' }
    }
  } catch { /* 资源中心内部接口不可用时退回本地快照 */ }
  const entry = store?.pool?.[row.id] || Object.values(store?.pool || {}).find(item => item && item.name === row.name)
  if (entry?.config && typeof entry.config === 'object') return { ok: true, config: entry.config }
  return { ok: false, code: 'MISSING' }
}

// ── 本地快照存储（池自有来源/来源配置备份；由资源中心或服务在发布/接管时写入） ──

function poolStoreFile(mainHome) {
  return path.join(workspacesDataRoot(mainHome), 'mcp-pool-sources.json')
}

export function readPoolStore({ mainHome, file } = {}) {
  const target = file || poolStoreFile(mainHome)
  const data = readJsonSafe(target, null)
  return {
    version: 1,
    pool: data && data.pool && typeof data.pool === 'object' ? { ...data.pool } : {},
    snapshots: data && data.snapshots && typeof data.snapshots === 'object' ? { ...data.snapshots } : {},
  }
}

export function writePoolStore({ mainHome, file, store }) {
  const target = file || poolStoreFile(mainHome)
  const data = { version: 1, pool: store?.pool || {}, snapshots: store?.snapshots || {} }
  writeJsonAtomic(target, data)
  try { fs.chmodSync(target, 0o600) } catch {}
  return data
}

function validConfig(config) {
  return !!config && typeof config === 'object' && !Array.isArray(config)
}

/**
 * 记录/更新池自有 MCP 来源的配置快照（供资源中心发布池条目时调用，或在托管接管时自动写入）。
 * 原始配置只用于 owner 池建立连接；不返回给任何列表或客户端。
 */
export function capturePoolSource({ mainHome, id, name, config, capturedFrom = null, file } = {}) {
  if (typeof name !== 'string' || !name.trim() || !validConfig(config)) return { ok: false, error: 'invalid' }
  const store = readPoolStore({ mainHome, file })
  const key = typeof id === 'string' && id ? id : `pool:mcp:${name}`
  store.pool[key] = { id: key, name, config: structuredClone(config), capturedFrom, capturedAt: new Date().toISOString() }
  writePoolStore({ mainHome, file, store })
  return { ok: true, id: key, name }
}

export function removePoolSource({ mainHome, id, file } = {}) {
  if (typeof id !== 'string' || !id) return { ok: false }
  const store = readPoolStore({ mainHome, file })
  if (!Object.hasOwn(store.pool, id)) return { ok: false }
  delete store.pool[id]
  writePoolStore({ mainHome, file, store })
  return { ok: true }
}

function snapshotKey(sourceId, name) { return `${sourceId}\u0000${name}` }

export function snapshotConfigFor(store, sourceId, name) {
  const snap = store?.snapshots?.[snapshotKey(sourceId, name)]
  return snap && validConfig(snap.config) ? { ok: true, config: snap.config } : null
}

/** 仅在配置变化时落盘，避免每次目录刷新都写文件。 */
export function captureSourceSnapshot({ mainHome, sourceId, name, config, file } = {}) {
  if (typeof sourceId !== 'string' || !sourceId || typeof name !== 'string' || !name || !validConfig(config)) return { ok: false }
  const store = readPoolStore({ mainHome, file })
  const key = snapshotKey(sourceId, name)
  const prev = store.snapshots[key]
  let same = false
  try { same = !!prev && JSON.stringify(prev.config) === JSON.stringify(config) } catch {}
  if (same) return { ok: true, unchanged: true }
  store.snapshots[key] = { sourceId, name, config: structuredClone(config), capturedAt: new Date().toISOString() }
  try { writePoolStore({ mainHome, file, store }) } catch { return { ok: false } }
  return { ok: true }
}

export { serviceFact, serviceReason }
