/** 固定在 owner 的普通空间业务入口。主进程更换时，无需重启空间或更新令牌。 */
import net from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { BRIDGE_MANAGED_PLUGINS, collectMainConfiguredMcpServers, readSpaceDirectMcpServers, readSpacePiAiProviders } from '../generator.js'
import { isValidSpaceId, resolveSpaceHome } from '../paths.js'
import { checkSpaceMcpAllowance, isLoopbackRequest, parseMcpToolName, readBodyJson, writeJson } from '../mcp-proxy-server.js'
import { createFallbackPool, poolEntryKey, serviceFact, serviceReason } from './services-pool.js'
import { attachConsumerGateway } from '../shared-consumer.js'
import {
  resolveConnectorPlan, createRecoveryStore, readPoolStore, captureSourceSnapshot, readSpaceMcpConfig,
  sourceRuntimeStatus, resolvePoolConfig, snapshotConfigFor, legacySelected, mcpSupportsScoped, readScopedBinding,
} from '../center-mcp.js'

const PREFIX = '/dsh-isolated-workspaces/mcp-proxy'
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])
const SERVING = new Set(['online', 'takeover'])

// Real registry only: the dynamically imported resource center must never be pulled in by the
// tiny stub registries older unit tests pass to createSharedServices.
export function isRealRegistry(registry) {
  return !!registry && registry.constructor?.name === 'WorkspaceRegistry'
    && typeof registry.get === 'function' && typeof registry.list === 'function' && typeof registry.update === 'function'
}

let centerModulePromise = null
async function importResourceCenter() {
  if (!centerModulePromise) {
    centerModulePromise = import('../resource-center.js')
      .then(mod => mod?.createResourceCenter || mod?.default?.createResourceCenter || null)
      .catch(() => { centerModulePromise = null; return null })
  }
  return centerModulePromise
}

function probeTcp(host, port) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port })
    const done = state => { socket.destroy(); resolve(state) }
    socket.once('connect', () => done('connected'))
    socket.once('error', error => done(error.code === 'ECONNREFUSED' ? 'refused' : 'unknown'))
    socket.setTimeout(300, () => done('timeout'))
  })
}

// 不读取或迁移帐号库，不向模型发送请求。独立模型代理沿用空间当前配置；这里只报告 TCP 事实。
async function localModels(mainHome, spaceId, installAnchor) {
  const { providers } = readSpacePiAiProviders(resolveSpaceHome(mainHome, spaceId), installAnchor)
  const probes = new Map(), rows = []
  for (const [provider, config] of Object.entries(providers)) {
    let url
    try { url = new URL(config.baseURL) } catch { continue }
    if (!LOOPBACK.has(url.hostname) || !['http:', 'https:'].includes(url.protocol)) continue
    const host = url.hostname === '[::1]' ? '::1' : url.hostname === 'localhost' ? '127.0.0.1' : url.hostname
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    const key = `${host}:${port}`
    if (!probes.has(key) && probes.size < 16) probes.set(key, probeTcp(host, port))
    rows.push(Promise.resolve(probes.get(key)).then(tcp => ({ provider, port, tcp: tcp || 'unknown' })))
  }
  return Promise.all(rows)
}

function mainTarget(raw) {
  if (!raw) return ''
  const url = new URL(raw)
  if (!LOOPBACK.has(url.hostname) || !url.port || url.protocol !== 'http:' || url.username || url.password
    || url.pathname !== PREFIX || url.search || url.hash) throw new Error('invalid_main_origin')
  return `${url.origin}${PREFIX}`
}

function publicConnector(e) {
  const out = {
    server: e.server, sourceId: e.sourceId ?? null, rowId: e.rowId ?? null, origin: e.origin, mode: e.mode,
    state: e.state, code: e.code || null, host: e.host || null, takeover: Boolean(e.takeover),
    reconnectAvailable: Boolean(e.reconnectAvailable), recoverable: Boolean(e.recoverable), notify: Boolean(e.notify),
    reason: e.reason || null,
  }
  if (e.blockedBy) out.blockedBy = e.blockedBy
  if (e.sources) out.sources = e.sources
  return out
}

/**
 * @param {object} opts
 * @param {object} opts.registry        真实 WorkspaceRegistry（或旧测试的桩）
 * @param {object} opts.hostManager
 * @param {string} [opts.installAnchor]
 * @param {() => string} [opts.getMainProxyUrl]
 * @param {(anchor: string) => any} [opts.loadSdk]
 * @param {object} [opts.center]        资源中心实例（list/apply/internal）；不传且 registry 真实时动态 import createResourceCenter
 * @param {(args: object) => any} [opts.createCenter] 仅测试用工厂覆盖
 */
export function createSharedServices({ registry, hostManager, installAnchor, getMainProxyUrl, loadSdk, center: providedCenter, createCenter, enableCenter = true } = /** @type {any} */ ({})) {
  const mainHome = registry.mainHome
  const pool = createFallbackPool({ installAnchor, mainHome, load: loadSdk })
  const recovery = createRecoveryStore({ mainHome })
  let center = providedCenter && typeof providedCenter.list === 'function' ? providedCenter : null
  let centerResolved = Boolean(center) || enableCenter === false

  async function ensureCenter() {
    if (centerResolved) return center
    centerResolved = true
    try {
      if (!isRealRegistry(registry)) return null
      let created
      if (typeof createCenter === 'function') created = await createCenter({ registry, mainHome, installAnchor, hostManager })
      else {
        const create = await importResourceCenter()
        if (typeof create === 'function') created = create({ registry, mainHome, installAnchor, hostManager })
      }
      if (created && typeof created.list === 'function') center = created
    } catch { center = null }
    return center
  }

  let target = '', disposed = false
  let generation = new AbortController()
  const consumers = new Map()
  const lastGood = new Map() // owner lifetime only, never persist raw connector secrets
  // 主端 / 隔离空间的显式共享受限消费端：复用本 owner 的同一连接池与资源中心，
  // 只开放经显式 shared 绑定确认的资源；不改变普通空间 /catalog /call 的既有逻辑。
  let consumerGateway = null
  try {
    consumerGateway = attachConsumerGateway({
      registry, hostManager, mainHome, installAnchor, pool, ensureCenter, getCenter: () => center,
    })
  } catch { consumerGateway = null }
  function onStatus({ spaceId, state }) {
    if (!['stopped', 'crashed', 'stopping'].includes(state)) return
    consumers.delete(spaceId)
    pool.release(spaceId)
  }
  hostManager.on?.('status', onStatus)

  function authorized(id, token, reloadSelf = false) {
    if (!isValidSpaceId(id) || !token || !hostManager.verifyMcpProxyToken(id, token, { reloadSelf })) return null
    const inst = hostManager.instances?.get(id)
    const space = registry.get(id)
    if (!space || space.archived || space.isolationMode === 'isolated' || inst?.isolationMode === 'isolated'
      || (!reloadSelf && (inst?.safeMode || space.safeMode)) || (inst && !['starting', 'running', 'keepalive'].includes(inst.state))) return null
    return space
  }

  function directFor(id) {
    const direct = readSpaceDirectMcpServers({ mainHome, spaceId: id, installAnchor })
    // 兼顾未写入配置文件的运行时直连；此提示只能缩小候选集，不能授予权限。
    for (const name of consumers.get(id) || []) Object.defineProperty(direct, name, { value: true })
    return direct
  }

  function configuredDirect(id) {
    try { return readSpaceDirectMcpServers({ mainHome, spaceId: id, installAnchor }) } catch { return {} }
  }

  function centerRows() {
    if (!center) return null
    try {
      const rows = center.list({ human: true })
      return Array.isArray(rows) ? rows.filter(r => r && r.kind === 'mcp') : null
    } catch { return null }
  }

  /**
   * 计算某空间当前的全部连接器计划（不产生响应对象）：
   * 每次目录/调用都重新读取 center 绑定、主端配置、来源空间配置与恢复闸门。
   */
  async function computePlan(id, space, { signal, wait = true } = {}) {
    const base = target
    const direct = directFor(id)
    const fileDirect = configuredDirect(id)
    const rows = centerRows()
    const mainRows = collectMainConfiguredMcpServers(mainHome, installAnchor, { forSharing: true })
    const mainByName = new Map(mainRows.map(r => [r.server, r]))
    const store = readPoolStore({ mainHome })
    // 资源中心显式解绑的 tombstone（row.bindings 里已不出现该空间）优先于旧 allowedGroups 兼容补回。
    const legacySuppressed = server => {
      try {
        const fn = center?.internal?.bindingDecision
        if (typeof fn !== 'function') return false
        const decision = fn({ name: server, sourceId: 'main', kind: 'mcp', spaceId: id })
        return !!(decision && decision.ok !== false && (decision.removed === true || decision.state === 'removed'))
      } catch { return false }
    }
    const resolved = resolveConnectorPlan({ rows: rows || [], mainRows, spaceId: id, space, direct, isLegacySuppressed: legacySuppressed })
    const keep = new Set()
    const entries = []
    const byServer = new Map()
    const add = entry => { entries.push(entry); if (!byServer.has(entry.server)) byServer.set(entry.server, entry) }
    const holdKey = (sourceId, server) => `${id}\u0000${sourceId}\u0000${server}`

    for (const c of resolved.candidates) {
      const server = c.server
      if (c.conflict) {
        add({ server, sourceId: null, rowId: null, origin: 'center', mode: 'shared', state: 'conflict', code: 'NAME_CONFLICT',
          host: null, takeover: false, recoverable: false, notify: true, reason: serviceFact(server, 'NAME_CONFLICT').reason, sources: c.conflict })
        continue
      }
      if (c.origin === 'legacy') {
        // ── 1.6 旧语义：主端在线转发主端；主端离线由 owner 池按主端配置临时接管；同名直连静默让位且撤下后自动恢复 ──
        const row = c.mainRow
        const common = { server, sourceId: 'main', rowId: c.rowId, origin: 'legacy', mode: 'shared', _row: row, _mainRow: row }
        if (base) {
          add({ ...common, state: 'online', code: null, host: 'main', takeover: false, recoverable: false, notify: false, reason: null })
          continue
        }
        const pe = pool.acquire(row, id)
        keep.add(poolEntryKey('main', server))
        add({ ...common, _poolEntry: pe, state: pe.code ? 'error' : 'online', code: pe.code || null, host: 'owner-pool',
          takeover: true, recoverable: false, notify: false, reason: pe.code ? serviceFact(server, pe.code).reason : null })
        continue
      }

      // ── 2. 资源中心绑定（main / 空间来源 / pool 自有来源） ──
      const row = c.row, sourceId = c.sourceId, rowId = c.rowId
      const baseEntry = { server, sourceId, rowId, origin: 'center', mode: c.mode || 'shared', _row: row, binding: c.binding || null }
      if (c.preBlocked === 'SCOPED_UNSUPPORTED' || c.preBlocked === 'MODE_UNSUPPORTED') {
        add({ ...baseEntry, state: 'unsupported', code: c.preBlocked, reason: serviceFact(server, c.preBlocked).reason, host: null, takeover: false, recoverable: false, notify: true })
        continue
      }
      if (c.preBlocked === 'SOURCE_OFF' || c.preBlocked === 'BINDING_PAUSED') {
        // 资源中心自己维护绑定闸门：offline=来源仍关；paused=等使用者手动启用（Q94/Q102）
        if (c.preBlocked === 'SOURCE_OFF') {
          if (!c.binding || c.binding.enabled !== false) {
            // 来源被关但资源中心尚未把绑定记为暂停（官方开关直写配置 / 来源级总开关）：owner 自己记账，
            // 来源重开后保持 manual，直到使用者主动恢复。
            const offCode = row?.sourceId === 'main' ? 'DISABLED' : 'SOURCE_OFF'
            recovery.setHold({ spaceId: id, sourceId, server, rowId, reason: offCode })
            add({ ...baseEntry, state: 'off', code: offCode, reason: serviceFact(server, offCode).reason, host: null, takeover: false, recoverable: false, notify: true })
          } else {
            recovery.clearHold(id, sourceId, server)
            add({ ...baseEntry, state: 'off', code: 'SOURCE_OFF', reason: serviceFact(server, 'SOURCE_OFF').reason, host: null, takeover: false, recoverable: false, notify: true })
          }
        } else {
          recovery.clearHold(id, sourceId, server)
          add({ ...baseEntry, state: 'manual', code: 'MANUAL_RECOVERY_REQUIRED', blockedBy: 'binding', host: null, takeover: false, recoverable: true, notify: true,
            reason: `${server}：${serviceReason('MANUAL_RECOVERY_REQUIRED')}（绑定已暂停，可点重新连接）` })
        }
        continue
      }
      if (!row) { add({ ...baseEntry, state: 'off', code: 'MISSING', reason: serviceFact(server, 'MISSING').reason, host: null, takeover: false, recoverable: false, notify: true }); continue }

      const blockSource = (code, state = 'off') => {
        recovery.setHold({ spaceId: id, sourceId, server, rowId, reason: code })
        add({ ...baseEntry, state, code, host: null, takeover: false, recoverable: false, notify: true, reason: serviceFact(server, code).reason })
      }
      if (row.enabled === false) { blockSource(sourceId === 'main' ? 'DISABLED' : 'SOURCE_OFF'); continue }
      if (row.visibility === 'private' && sourceId !== id) { blockSource('SOURCE_PRIVATE'); continue }

      // 同名直连：共享暂停。只有写进空间官方连接器配置的直连才形成持久闸门（Q96）；运行时提示只是瞬时让位。
      if (Object.hasOwn(direct, server)) {
        const sticky = Object.hasOwn(fileDirect, server)
        if (sticky) recovery.setHold({ spaceId: id, sourceId, server, rowId, reason: 'direct' })
        add({ ...baseEntry, state: 'paused', code: 'DIRECT_PAUSED', blockedBy: 'direct', host: null, takeover: false, recoverable: sticky, notify: true,
          reason: serviceFact(server, 'DIRECT_PAUSED').reason })
        continue
      }

      let config = null, code = null, sourceExited = false, liveConfig = null, mainRowExists = false, mainRowDisabled = false
      if (sourceId === 'main') {
        const m = mainByName.get(server)
        if (!m) {
          const snap = lastGood.get(`main:${server}`)
          if (snap) { config = snap.config; sourceExited = true } else code = 'MISSING'
        } else {
          mainRowExists = true
          if (m.mainDisabled) { mainRowDisabled = true; code = 'DISABLED' } else { config = m.config; liveConfig = m.config }
        }
      } else if (sourceId === 'pool') {
        const got = resolvePoolConfig({ row, center, store })
        if (got.ok) config = got.config; else code = got.code || 'MISSING'
      } else {
        const st = sourceRuntimeStatus({ sourceId, registry, instances: hostManager.instances })
        if (st.kind === 'gone') code = 'SOURCE_GONE'
        else if (st.kind === 'hidden') code = 'SOURCE_HIDDEN'
        else {
          const read = readSpaceMcpConfig({ mainHome, sourceId, name: server, installAnchor })
          if (read.state === 'disabled') code = 'DISABLED'
          else if (read.state === 'missing') {
            const snap = lastGood.get(`${sourceId}:${server}`)
            if (snap) { config = snap.config; sourceExited = true } else code = 'MISSING'
          } else {
            config = read.config; liveConfig = read.config
            if (st.kind === 'exited') sourceExited = true // 来源宿主已退出：资源中心池继续托管（接管）
          }
        }
      }
      // 空间来源的 stdio 配置未写 cwd 时，默认沿用该来源空间自己的 home（而不是主端 home）。
      if (config && !config.cwd && sourceId !== 'main' && sourceId !== 'pool') {
        try { config = { ...config, cwd: resolveSpaceHome(mainHome, sourceId) } } catch {}
      }
      if (liveConfig) liveConfig = config
      if (code) { blockSource(code); continue }

      // owner 侧手动恢复闸门（同名直连暂停后关闭直连、来源重开等）
      const hold = recovery.getHold(id, sourceId, server)
      if (hold) {
        add({ ...baseEntry, state: 'manual', code: 'MANUAL_RECOVERY_REQUIRED', blockedBy: hold.reason, host: null, takeover: false, recoverable: true, notify: true,
          reason: `${server}：${serviceReason('MANUAL_RECOVERY_REQUIRED')}（${serviceReason(hold.reason)}）` })
        continue
      }

      // scoped 只允许池自有且已验证声明的 MCP；每条绑定配置只从 host 可信内部决策读取，绝不看客户端参数。
      let scope = null
      if (baseEntry.mode === 'scoped') {
        if (!mcpSupportsScoped(row) || sourceId !== 'pool') {
          add({ ...baseEntry, state: 'unsupported', code: 'SCOPED_UNSUPPORTED', reason: serviceFact(server, 'SCOPED_UNSUPPORTED').reason,
            host: null, takeover: false, recoverable: false, notify: true })
          continue
        }
        const resolvedScope = readScopedBinding({ center, row, spaceId: id })
        if (!resolvedScope.ok) {
          add({ ...baseEntry, state: 'unsupported', code: 'SCOPED_UNSUPPORTED', reason: serviceFact(server, 'SCOPED_UNSUPPORTED').reason,
            host: null, takeover: false, recoverable: false, notify: true })
          continue
        }
        scope = { instanceId: id, config: resolvedScope.config }
        baseEntry._scope = scope
      }

      // 最近一次可用配置快照：来源宿主退出/配置文件消失时供中心池接管；不挽救主动关闭/隐身/归档。
      if(liveConfig)lastGood.set(`${sourceId}:${server}`,{config:structuredClone(liveConfig)})

      const hostMain = sourceId === 'main' && base !== '' && mainRowExists && !mainRowDisabled
      let reconnectAvailable = false
      if (!hostMain && sourceId !== 'main' && sourceId !== 'pool') {
        if (sourceExited) recovery.setReconnect({ spaceId: id, sourceId, server, rowId })
        else if (recovery.getReconnect(id, sourceId, server)) reconnectAvailable = true
      }
      const takeover = !hostMain && (sourceExited || (sourceId === 'main' && base === ''))
      if (hostMain) {
        add({ ...baseEntry, state: 'online', code: null, host: 'main', takeover: false, recoverable: false, notify: false, reason: null })
        continue
      }
      const poolRow = { sourceId, server, config, mainDisabled: false }
      let pe
      try { pe = pool.acquire(poolRow, id) } catch { pe = { code: 'START_FAILED', tools: new Map() } }
      // scoped 要等真实连接核对服务端声明后才续租；未声明的失败连接不保留租约、不注册工具。
      if (baseEntry.mode !== 'scoped') keep.add(pe.key || poolEntryKey(sourceId, server))
      add({ ...baseEntry, _scope: scope, _poolEntry: pe, _poolRow: poolRow, _config: config, state: pe.code ? 'error' : (takeover ? 'takeover' : 'online'),
        code: pe.code || null, host: 'owner-pool', takeover: Boolean(takeover), recoverable: reconnectAvailable, reconnectAvailable,
        notify: false, reason: pe.code ? serviceFact(server, pe.code).reason : null })
    }

    const starting = entries.map(e => e._poolEntry).filter(e => e && e.code === 'STARTING')
    if (wait && starting.length) {
      // scoped 必须等真实握手结果才能判断是否放行；普通旧流程仍只作短等待，保持原时延。
      const grace = entries.some(e => e.mode === 'scoped' && e._poolEntry?.code === 'STARTING') ? 5000 : 100
      await Promise.race([Promise.allSettled(starting.map(e => e.ready)), delay(grace, null, signal ? { signal } : undefined).catch(() => {})])
    }
    if (signal?.throwIfAborted) signal.throwIfAborted()

    for (const e of entries) {
      const pe = e._poolEntry
      if (!pe) continue
      if (pe.code) {
        e.state = 'error'; e.host = 'owner-pool'; e.takeover = false; e.serving = false
        e.code = pe.code
        e.reason = serviceFact(e.server, pe.code).reason
        // 仍在连接时先保留租约让握手完成（本轮不注册、不提供调用）；下次目录会重新核对声明。
        if (e.mode === 'scoped' && pe.code === 'STARTING') keep.add(pe.key || poolEntryKey(e.sourceId, e.server))
        continue
      }
      if (e.mode === 'scoped' && pe.scopeDeclared !== true) {
        e.state = 'unsupported'; e.host = null; e.takeover = false; e.serving = false
        e.code = 'SCOPED_UNSUPPORTED'
        e.reason = serviceFact(e.server, e.code).reason
        continue
      }
      if (e.mode === 'scoped') keep.add(pe.key || poolEntryKey(e.sourceId, e.server))
      e.code = null
      e.serving = true
      e.state = e.takeover ? 'takeover' : 'online'
      e.host = 'owner-pool'
      e.reason = null
      e.defs = [...pe.tools.values()].map(item => item.meta).filter(meta => checkSpaceMcpAllowance(space, meta.name).allowed)
    }

    pool.release(id, keep)
    const validHoldKeys = new Set()
    for (const e of entries) if (e.sourceId) validHoldKeys.add(holdKey(e.sourceId, e.server))
    recovery.pruneHolds(id, validHoldKeys)

    return { base, entries, byServer, resolved, rows, mainRows, keep, connectors: entries.map(publicConnector) }
  }

  function localCatalogFromPlan(plan, space, id) {
    const local = directFor(id)
    const servers = [], tools = [], unavailable = []
    for (const e of plan.entries) {
      if (e.origin === 'legacy') {
        const row = e._mainRow, pe = e._poolEntry
        const defs = e.defs || []
        const connected = Boolean(e.serving && pe && pe.code === null && defs.length > 0)
        const fact = pe && !connected ? serviceFact(e.server, pe.code || 'NO_TOOLS') : null
        if (fact) unavailable.push(fact)
        servers.push({ server: e.server, groupId: row.groupId || `mcp:${e.server}`, connected, toolCount: connected ? defs.length : 0,
          mainDisabled: Boolean(row.mainDisabled), configuredInMain: true, selected: true, source: 'owner',
          hasConfig: Boolean(space.allowedGroups?.some(g => ['*', 'mcp:*', row.groupId || `mcp:${e.server}`].includes(g))),
          triState: connected ? 'enabled' : 'disconnected', reason: fact?.reason })
        if (connected) tools.push(...defs)
        continue
      }
      const defs = e.defs || []
      const connected = Boolean(e.serving && defs.length > 0)
      if (SERVING.has(e.state)) {
        // 正常在线：不产生 unavailable 事实
      } else {
        unavailable.push({ server: e.server, code: e.code || 'MANUAL_RECOVERY_REQUIRED', reason: e.reason })
      }
      servers.push({ server: e.server, groupId: `mcp:${e.server}`, connected, toolCount: connected ? defs.length : 0,
        mainDisabled: false, configuredInMain: false, selected: true, source: 'center',
        hasConfig: Boolean(space.allowedGroups?.some(g => ['*', 'mcp:*', `mcp:${e.server}`].includes(g))),
        triState: connected ? 'enabled' : 'disconnected', reason: e.reason })
      if (connected) tools.push(...defs)
    }
    const missing = new Set()
    for (const group of space.allowedGroups || []) {
      const server = group.startsWith('mcp:') ? group.slice(4) : parseMcpToolName(group.replace(/^tool:/, ''))?.server
      if (server && server !== '*' && !plan.byServer.has(server) && !Object.hasOwn(local, server)) missing.add(server)
    }
    for (const server of missing) unavailable.push(serviceFact(server, 'MISSING'))
    return { ok: true, generatedAt: new Date().toISOString(), spaceId: id, servers, tools, unavailable, services: { source: 'owner' } }
  }

  function catalogWithMain(mainData, plan, space, id) {
    const local = directFor(id)
    const byServer = plan.byServer
    const servingMain = s => { const e = byServer.get(s); return !!e && e.host === 'main' && SERVING.has(e.state) }
    const suppressMain = new Set()
    for (const s of plan.resolved.mentions) if (!servingMain(s)) suppressMain.add(s)
    for (const e of plan.entries) if (!(e.host === 'main' && SERVING.has(e.state))) suppressMain.add(e.server)

    const servers = [], tools = [], unavailable = []
    for (const item of mainData.servers || []) {
      if (!item || typeof item.server !== 'string') continue
      if (suppressMain.has(item.server)) {
        const e = byServer.get(item.server)
        // 若同名条目正由 owner 池提供（空间来源/池来源/快照接管），交给下方 owner-pool 分支追加准确描述；
        // 仅对确实不可用的条目保留主端“已断开”占位。
        if (e && !(SERVING.has(e.state) && e.host === 'owner-pool')) {
          servers.push({ ...item, connected: false, toolCount: 0, source: 'main', selected: true, triState: 'disconnected', reason: e.reason })
        }
        continue
      }
      servers.push({ ...item, hasConfig: Boolean(item.hasConfig && space.allowedGroups?.some(g => ['*', 'mcp:*', item.groupId].includes(g))) })
    }
    for (const meta of mainData.tools || []) {
      if (!meta || typeof meta.name !== 'string') continue
      const parsed = parseMcpToolName(meta.name)
      if (!parsed) continue
      if (suppressMain.has(parsed.server)) continue
      if (Object.hasOwn(local, parsed.server)) continue
      if (meta.restricted || !checkSpaceMcpAllowance(space, meta.name).allowed) continue
      tools.push(meta)
    }
    for (const e of plan.entries) {
      if (e.host !== 'owner-pool') continue
      if (e.origin === 'legacy' && plan.base !== '') continue
      const defs = e.defs || []
      const connected = Boolean(e.serving && defs.length > 0)
      if (e.origin === 'center' && !SERVING.has(e.state)) {
        unavailable.push({ server: e.server, code: e.code || 'MANUAL_RECOVERY_REQUIRED', reason: e.reason })
      }
      if (!servers.some(s => s.server === e.server)) {
        servers.push({ server: e.server, groupId: `mcp:${e.server}`, connected, toolCount: connected ? defs.length : 0,
          mainDisabled: false, configuredInMain: e.sourceId === 'main', selected: true, source: e.sourceId === 'main' ? 'owner' : 'center',
          hasConfig: Boolean(space.allowedGroups?.some(g => ['*', 'mcp:*', `mcp:${e.server}`].includes(g))),
          triState: connected ? 'enabled' : 'disconnected', reason: e.reason })
      }
      if (!connected) continue
      for (const meta of defs) {
        if (Object.hasOwn(local, e.server)) continue
        if (!checkSpaceMcpAllowance(space, meta.name).allowed) continue
        tools.push(meta)
      }
    }
    for (const item of mainData.servers || []) {
      if (!item || typeof item.server !== 'string') continue
      if (suppressMain.has(item.server) || item.connected) continue
      if (!legacySelected(space, item.server)) continue
      if (Object.hasOwn(local, item.server)) continue
      if (unavailable.some(f => f.server === item.server && f.code === 'MAIN_DISCONNECTED')) continue
      unavailable.push({ server: item.server, code: 'MAIN_DISCONNECTED', reason: `${item.server}：主端未连接` })
    }
    return { ok: true, spaceId: id, generatedAt: mainData.generatedAt, servers, tools, unavailable, services: { source: 'main' } }
  }

  function mainChanged() {
    if (disposed) return
    let next
    try { next = mainTarget(getMainProxyUrl?.()) } catch { next = null }
    if (next === target) return
    target = next
    generation.abort()
    generation = new AbortController()
    if (target !== '') return pool.reset({ drain: Boolean(target) })
    // 主端退出不等旧调用。暖启动只服务此前已使用共享入口、仍在运行的空间。
    const signal = generation.signal
    setImmediate(() => {
      void (async () => {
        if (signal.aborted || disposed) return
        await ensureCenter()
        if (signal.aborted || disposed) return
        for (const id of [...consumers.keys()]) {
          try {
            const space = authorized(id, hostManager.instances?.get(id)?.mcpProxyToken)
            if (space) await computePlan(id, space, { wait: false })
            else { consumers.delete(id); pool.release(id) }
          } catch { /* 下一次目录请求独立报告 */ }
        }
      })()
    })
  }
  mainChanged()

  async function forward(base, route, req, id, token, body, signal) {
    const url = new URL(base + route)
    if (!url.href.startsWith(base + '/') || url.port === String(req.socket.localPort)) throw new Error('invalid_target')
    const response = await fetch(url, {
      method: req.method, redirect: 'error', headers: { 'x-workspace-id': id, 'x-workspace-token': token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(route === '/catalog' ? 4000 : 600000)]),
    })
    return { status: response.status, data: await response.json() }
  }

  async function handler(req, res) {
    const fail = (status, code, error) => writeJson(res, status, { ok: false, code, error, retryable: false })
    try {
      if (disposed) return fail(503, 'CLOSED', '共享服务已关闭')
      if (!isLoopbackRequest(req)) return fail(403, 'NOT_LOCAL', '共享服务仅限本机')
      const id = String(req.headers['x-workspace-id'] || '')
      const token = String(req.headers['x-workspace-token'] || '')
      const url = new URL(req.url, 'http://localhost')
      if (!url.pathname.startsWith(PREFIX + '/')) return fail(404, 'NOT_FOUND', '未知共享服务')
      const route = url.pathname.slice(PREFIX.length)
      const reloadSelf = route === '/reload-self' && req.method === 'POST'
      let space = authorized(id, token, reloadSelf)
      if (!space) return fail(401, 'DENIED', '无效的工作空间令牌或未启用共享服务')
      const cancelled = new AbortController()
      res.once('close', () => { if (!res.writableEnded) cancelled.abort() })
      const signal = AbortSignal.any([cancelled.signal, generation.signal])
      const base = target
      if (reloadSelf) {
        setImmediate(() => {
          if (!disposed && authorized(id, token, reloadSelf)) void Promise.resolve().then(() => hostManager.reload(id)).catch(() => {})
        })
        return writeJson(res, 200, { ok: true, spaceId: id, reloading: true })
      }
      if (base === null) return fail(503, 'INVALID_MAIN_ORIGIN', '主端代理地址不是受支持的本机地址')
      await ensureCenter()
      if (signal.aborted) return fail(503, 'SERVICE_INTERRUPTED', '共享服务请求中断或响应无效，未自动重发')

      if (route === '/catalog' && req.method === 'GET') {
        const directHint = String(req.headers['x-workspace-direct'] || '').split(',').filter(s => /^[A-Za-z0-9_-]{1,32}$/.test(s))
        consumers.set(id, new Set(directHint))
        const plan = await computePlan(id, space, { signal })
        let data
        if (base) {
          const forwarded = await forward(base, route, req, id, token, undefined, signal)
          signal.throwIfAborted()
          if (!forwarded.data || !forwarded.data.ok) return fail(forwarded.status, 'CATALOG_FAILED', `主端目录返回 HTTP ${forwarded.status}`)
          data = catalogWithMain(forwarded.data, plan, space, id)
        } else {
          data = localCatalogFromPlan(plan, space, id)
        }
        const modelProxies = await localModels(mainHome, id, installAnchor).catch(() => [])
        signal.throwIfAborted()
        space = authorized(id, token)
        if (!space) { pool.release(id); consumers.delete(id); return fail(401, 'DENIED', '空间授权已变更') }
        data.services.modelProxies = modelProxies
        data.services.unavailable = Array.isArray(data.unavailable) ? data.unavailable : []
        delete data.unavailable
        data.services.bridges = [...BRIDGE_MANAGED_PLUGINS].filter(plugin => space.plugins?.includes(plugin))
          .map(plugin => ({ plugin, state: base ? 'main' : 'main_offline' }))
        data.services.directServers = Object.keys(directFor(id))
        data.services.connectors = plan.connectors
        data.services.notices = plan.connectors.filter(c => c.notify)
        return writeJson(res, 200, data)
      }

      if (route === '/connector/recover' && req.method === 'POST') {
        const body = await readBodyJson(req)
        const server = String(body?.server || '')
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(server)) return fail(400, 'INVALID_SERVER', '无效的连接器名称')
        signal.throwIfAborted()
        const plan = await computePlan(id, space, { wait: false, signal })
        let changed = false
        for (const hold of recovery.holdsForSpace(id)) {
          if (hold && hold.server === server && recovery.clearHold(id, hold.sourceId, server)) changed = true
        }
        for (const e of plan.entries) {
          if (e.server !== server || !e.sourceId) continue
          if (recovery.clearReconnect(id, e.sourceId, server)) changed = true
        }
        // 资源中心绑定的手动闸门（来源重开后 status:paused / enabled:false）：由使用者这次主动点击解除。
        let centerResult = null
        let row = plan.byServer.get(server)?._row || null
        if (!row) {
          for (const r of plan.rows || []) {
            if (r && r.kind === 'mcp' && r.name === server && (r.bindings || []).some(b => b && b.spaceId === id
              && ((b.mode || 'shared') === 'shared' || (b.mode === 'scoped' && mcpSupportsScoped(r))))) { row = r; break }
          }
        }
        const binding = row ? (row.bindings || []).find(b => b && b.spaceId === id
          && ((b.mode || 'shared') === 'shared' || (b.mode === 'scoped' && mcpSupportsScoped(row)))) : null
        if (binding && center && typeof center.apply === 'function' && (binding.enabled === false || binding.status === 'paused') && binding.status !== 'offline') {
          try {
            const result = await Promise.resolve(center.apply({ action: 'enable', id: row.id, targetId: id, enabled: true }))
            centerResult = { ok: result?.ok !== false, error: result?.ok === false ? String(result?.error || '资源中心未启用该绑定') : undefined }
          } catch (err) { centerResult = { ok: false, error: String(err?.message || err) } }
        }
        if (centerResult && centerResult.ok === false) return fail(409, 'RECOVER_FAILED', centerResult.error)
        space = authorized(id, token)
        if (!space) return fail(401, 'DENIED', '空间授权已变更')
        const after = await computePlan(id, space, { wait: true, signal })
        const next = after.byServer.get(server)
        return writeJson(res, 200, { ok: true, server, changed, state: next?.state || 'unknown', code: next?.code || null,
          reason: next?.reason || null, host: next?.host || null })
      }

      const call = route === '/call' && req.method === 'POST'
      const bridge = route.match(/^\/plugin-bridge\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1]
      if (!call && (!bridge || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method))) return fail(404, 'NOT_FOUND', '未知共享服务')
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBodyJson(req) : undefined
      signal.throwIfAborted()
      space = authorized(id, token)
      if (!space) return fail(401, 'DENIED', '空间授权已变更')
      if (bridge) {
        if (!space.plugins?.includes(`dsh-${bridge}`) && !space.plugins?.includes(bridge)) return fail(403, 'PLUGIN_DENIED', '空间未启用此桥接插件')
        if (!base) return fail(503, 'MAIN_OFFLINE', `${bridge}：主端桥接服务未运行`)
      }
      const name = body?.name
      if (call && !checkSpaceMcpAllowance(space, name).allowed) return fail(403, 'TOOL_NOT_ALLOWED_IN_WORKSPACE', '该 MCP 工具未在工作空间白名单中授权')
      const server = call && parseMcpToolName(name)?.server
      if (call && Object.hasOwn(directFor(id), server)) return fail(409, 'DIRECT', '该服务已在本空间独立直连 / Local connection takes precedence.')
      let plan = null
      if (call) {
        plan = await computePlan(id, space, { signal })
        signal.throwIfAborted()
        space = authorized(id, token)
        if (!space) return fail(401, 'DENIED', '空间授权已变更')
      }
      const failForConnector = conn => {
        const code = conn.code || 'SERVICE_INTERRUPTED'
        const reason = conn.reason || serviceFact(conn.server || 'mcp', code).reason
        if (conn.state === 'paused') return fail(409, 'DIRECT', reason)
        if (conn.state === 'conflict') return fail(409, code, reason)
        if (conn.state === 'disabled') return fail(403, code, reason)
        return fail(503, code, reason)
      }
      const conn = call && plan ? plan.byServer.get(server) : null
      if (call && conn) {
        if (!(SERVING.has(conn.state) && conn.host)) return failForConnector(conn)
        if (conn.host === 'owner-pool') {
          // 资源中心（owner 池）托管的来源：主端在线与否都走池，不转发主端
          const entry = conn._poolEntry
          if (!entry) return fail(503, conn.code || 'SERVICE_INTERRUPTED', conn.reason || serviceReason('START_FAILED'))
          if (entry.code) return fail(503, entry.code, serviceFact(server, entry.code).reason)
          if (!entry.tools.has(name)) return fail(404, 'TOOL_MISSING', `${server}：当前目录没有此工具`)
          const args = body.arguments && typeof body.arguments === 'object' ? body.arguments : {}
          let value
          const scope = conn.mode === 'scoped' ? conn._scope : undefined
          if (conn.mode === 'scoped' && (!scope || entry.scopeDeclared !== true)) {
            return fail(503, 'SCOPED_UNSUPPORTED', serviceFact(server, 'SCOPED_UNSUPPORTED').reason)
          }
          try {
            value = await pool.call(entry, name, args, cancelled.signal, conn._config?.toolCallTimeoutMs ?? conn._row?.config?.toolCallTimeoutMs, scope)
          } catch (error) {
            if (error?.code === 'SCOPED_UNSUPPORTED') return fail(503, 'SCOPED_UNSUPPORTED', serviceFact(server, 'SCOPED_UNSUPPORTED').reason)
            return fail(503, 'SERVICE_INTERRUPTED', '共享服务请求中断或响应无效，未自动重发')
          }
          if (!checkSpaceMcpAllowance(authorized(id, token), name).allowed) return fail(403, 'DENIED', '空间授权已变更')
          if (value?.isError) return fail(502, 'TOOL_ERROR', `${server}：工具返回错误，未自动重发`)
          return writeJson(res, 200, { ok: true, value })
        }
      }
      if (base) {
        const result = await forward(base, route + url.search, req, id, token, body, signal)
        signal.throwIfAborted()
        space = authorized(id, token)
        if (!space || (call && !checkSpaceMcpAllowance(space, name).allowed) ||
          (bridge && !space.plugins?.includes(`dsh-${bridge}`) && !space.plugins?.includes(bridge))) {
          return fail(403, 'DENIED', '空间授权已变更 / Workspace grant changed.')
        }
        return writeJson(res, result.status, result.data)
      }
      // 兜底：计划外的离线调用沿用旧路径（主端行直接匹配）
      const rows = collectMainConfiguredMcpServers(mainHome, installAnchor, { forSharing: true })
      const row = rows.find(item => item.server === server)
      if (!row) return fail(503, 'MISSING', serviceFact(server, 'MISSING').reason)
      const entry = pool.acquire(row, id)
      if (entry.code) return fail(503, entry.code, serviceFact(server, entry.code).reason)
      if (!entry.tools.has(name)) return fail(404, 'TOOL_MISSING', `${server}：当前目录没有此工具`)
      const args = body.arguments && typeof body.arguments === 'object' ? body.arguments : {}
      const value = await pool.call(entry, name, args, cancelled.signal, row.config.toolCallTimeoutMs)
      if (!checkSpaceMcpAllowance(authorized(id, token), name).allowed) return fail(403, 'DENIED', '空间授权已变更')
      if (value?.isError) return fail(502, 'TOOL_ERROR', `${server}：工具返回错误，未自动重发`)
      return writeJson(res, 200, { ok: true, value })
    } catch {
      return fail(503, 'SERVICE_INTERRUPTED', '共享服务请求中断或响应无效，未自动重发')
    }
  }
  async function dispose() {
    disposed = true
    hostManager.off?.('status', onStatus)
    generation.abort()
    consumers.clear()
    try { await consumerGateway?.dispose?.() } catch {}
    await pool.dispose()
  }
  return { handler, mainChanged, dispose, _center: () => center, _consumerGateway: () => consumerGateway }
}
