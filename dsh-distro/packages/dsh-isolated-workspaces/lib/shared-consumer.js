/**
 * 1.7 显式共享的受限消费端（task-70）。
 *
 * 普通空间继续走既有主端 / owner 共享代理（services.js 的 /catalog /call 等保持原样）。
 * 主端（spaceId='main'）与隔离空间（spaceId=<隔离空间 ID>）**不**经过那套公开代理：
 *
 *   - owner 进程在受保护的 owner-channel（目录写权限 + Ed25519 双 nonce 证明）上，
 *     为每个消费者单独监听 `consumer-<id>` 端点，与 owner / relay / space-* 均不共用一个端点；
 *   - 只有资源中心里对该目标存在「显式、已启用、公开的 shared 绑定」，或池自有且已声明协议的
 *     scoped 绑定才提供工具；绝不沿用 allowedGroups 兜底，也不接受其它 scoped / independent / 自身来源；
 *   - 私有条目、来源关闭/隐身/缺失、同名直连、同名冲突一律暂停并撤销已注册工具；
 *   - MCP 进程只由 owner 既有连接池（createSharedServices 创建的同一个 pool）启动、复用和回收，
 *     本模块不创建任何第二个连接池；消费端只拿到工具元数据与调用结果，拿不到原始配置/凭据。
 *
 * 本模块同时导出 owner 侧网关 attachConsumerGateway() 与 Host 侧安装函数 installSharedConsumer()。
 */
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runtimeDirectory, dial, listen } from './hall/owner-channel.js'
import { poolEntryKey, serviceFact } from './hall/services-pool.js'
import {
  resolvePoolConfig, readPoolStore, readSpaceMcpConfig, sourceRuntimeStatus, mcpSupportsScoped, readScopedBinding,
} from './center-mcp.js'
import { collectMainConfiguredMcpServers, readSpaceDirectMcpServers } from './generator.js'
import { isValidSpaceId, resolveSpaceHome } from './paths.js'
import { parseMcpToolName } from './mcp-proxy-server.js'
import { lossless } from './fs-utils.js'

const SERVER_RE = /^[A-Za-z0-9_-]{1,32}$/
const SERVING = new Set(['online', 'takeover'])
const DEFAULT_SYNC_MS = 3000
const CALL_TIMEOUT_MS = 600000
const DESCRIPTOR_RE = /^mcp__[A-Za-z0-9_-]{1,59}$/

/** 符合 `assertSupportedJsonSchema` 的标准 MCP 输出 Schema（与 mcp-proxy-client 一致）。 */
const STANDARD_MCP_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    content: { type: 'array', items: {}, description: 'MCP content blocks returned by the shared owner pool.' },
    structuredContent: { type: 'object', additionalProperties: true },
  },
  additionalProperties: true,
}

function renderMcpOutput(value, fallbackName) {
  if (value === null || value === undefined) return [{ type: 'text', text: '' }]
  if (typeof value === 'string') return [{ type: 'text', text: value }]
  const blocks = Array.isArray(value.content) ? value.content : null
  if (blocks) {
    const out = []
    for (const blk of blocks) {
      if (!blk || typeof blk !== 'object') continue
      if (blk.type === 'text' && typeof blk.text === 'string') out.push({ type: 'text', text: blk.text })
      else if (blk.type === 'image' && typeof blk.data === 'string') out.push({ type: 'text', text: `[MCP image: ${blk.mimeType || 'image/png'}, ${blk.data.length} base64 chars]` })
      else {
        try { out.push({ type: 'text', text: JSON.stringify(blk) }) } catch { out.push({ type: 'text', text: String(blk) }) }
      }
    }
    if (out.length > 0) return out
  }
  try { return [{ type: 'text', text: JSON.stringify(value) }] } catch { return [{ type: 'text', text: `[${fallbackName}]` }] }
}

function validDescriptor(meta) {
  return typeof meta?.name === 'string' && DESCRIPTOR_RE.test(meta.name) &&
    typeof meta.server === 'string' && SERVER_RE.test(meta.server) &&
    meta.groupId === `mcp:${meta.server}` && meta.name.startsWith(`mcp__${meta.server}__`) &&
    meta.name.indexOf('__', 5) === 5 + meta.server.length && meta.name.length > 7 + meta.server.length
}

/** 消费者的受保护端点名；主端固定 consumer-main，其余必须是合法空间 ID。 */
export function consumerRole(spaceId) {
  if (spaceId !== 'main' && !isValidSpaceId(spaceId)) throw new Error('共享消费端名称无效')
  return `consumer-${spaceId}`
}

function cleanHints(raw) {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter(s => typeof s === 'string' && SERVER_RE.test(s)))].slice(0, 128)
}

function normalizeConnector(item) {
  return {
    server: item.server,
    sourceId: typeof item.sourceId === 'string' ? item.sourceId : null,
    rowId: typeof item.rowId === 'string' ? item.rowId : null,
    origin: item.origin === 'center' ? 'center' : 'consumer',
    mode: item.mode === 'scoped' ? 'scoped' : 'shared',
    state: typeof item.state === 'string' ? item.state : 'off',
    code: typeof item.code === 'string' ? item.code : null,
    reason: typeof item.reason === 'string' ? item.reason : null,
    host: typeof item.host === 'string' ? item.host : null,
    takeover: false,
    recoverable: false,
    notify: item.notify === true,
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// owner 侧受限网关（只挂在 createSharedServices 的同一 pool / center 上）
// ═════════════════════════════════════════════════════════════════════════════

/**
 * @param {object} opts
 * @param {object} opts.registry
 * @param {object} opts.hostManager
 * @param {string} opts.mainHome
 * @param {string|null} [opts.installAnchor]
 * @param {object} opts.pool            createSharedServices 的同一连接池实例
 * @param {() => Promise<any>} opts.ensureCenter
 * @param {() => any} [opts.getCenter]
 * @param {{ warn?: Function }} [opts.logger]
 */
export function attachConsumerGateway({ registry, hostManager, mainHome, installAnchor = null, pool, ensureCenter, getCenter, logger = null } = {}) {
  const unavailable = reason => ({ enabled: false, reason, async sync() {}, async dispose() {} })
  if (typeof mainHome !== 'string' || !path.isAbsolute(mainHome) || !pool || typeof ensureCenter !== 'function') {
    return unavailable('consumer-gateway-unconfigured')
  }
  let dir
  try { dir = runtimeDirectory(mainHome) } catch { return unavailable('consumer-gateway-runtime-unavailable') }

  const listeners = new Map() // role -> { id, role, server }
  const opening = new Map() // role -> Promise
  const channelsBy = new Map() // consumerId -> Set<channel>
  const touched = new Set()
  let disposed = false
  let syncing = null
  let timer = null

  function neededIds() {
    const ids = new Set(['main'])
    try {
      const list = typeof registry?.list === 'function' ? registry.list({ includeArchived: true }) : []
      for (const rec of Array.isArray(list) ? list : []) {
        if (!rec || rec.archived || rec.id === 'main' || !isValidSpaceId(rec.id)) continue
        ids.add(rec.id)
      }
    } catch { /* 目录不可读时仍保留主端端点，空间端点随同步重试 */ }
    return ids
  }

  function releaseConsumer(id) {
    try { pool.release(id, new Set()) } catch { /* 下一次目录刷新会再次核对租约 */ }
  }

  function closeListener(entry) {
    listeners.delete(entry.role)
    try { entry.server?.close() } catch {}
    const channels = channelsBy.get(entry.id)
    if (channels) {
      for (const channel of [...channels]) { try { channel.socket?.destroy() } catch {} }
      channelsBy.delete(entry.id)
    }
    releaseConsumer(entry.id)
  }

  function failed(code, error) {
    return { ok: false, code, error }
  }

  function publicPlan(plan) {
    return {
      ok: true,
      spaceId: plan.spaceId,
      generatedAt: plan.generatedAt,
      servers: plan.servers,
      tools: plan.tools,
      connectors: plan.connectors,
      services: { source: 'owner-consumer', consumer: plan.spaceId },
    }
  }

  /**
   * 计算某消费者当前真正可用的受限共享资源。
   * 只接受显式 shared 绑定；never 回退 allowedGroups；永远不返回配置/凭据。
   */
  async function consumerPlan(id, directHint = []) {
    if (id !== 'main') {
      let rec = null
      try { rec = registry?.get?.(id) || null } catch {}
      if (!rec || rec.archived) return failed('NOT_FOUND', '目标空间不存在或已归档')
      let inst = null
      try { inst = hostManager?.instances?.get?.(id) || null } catch {}
      const isolated = rec.isolationMode === 'isolated' || inst?.isolationMode === 'isolated'
      if (!isolated) return failed('DENIED', '普通空间仅使用原有共享代理')
      if (rec.safeMode || inst?.safeMode) return failed('DENIED', '安全模式不接入共享资源')
      if (inst?.isolationMode && inst.isolationMode !== 'isolated') return failed('DENIED', '普通空间实例不接入受限消费端')
      if (hostManager?.instances && !(inst && ['starting', 'running', 'keepalive'].includes(inst.state))) {
        return failed('DENIED', '目标空间实例不在线')
      }
    }
    let center = null
    try { center = await ensureCenter() } catch { center = null }
    if (!center || typeof center.list !== 'function') return failed('UNAVAILABLE', '资源中心不可用')
    let rows
    try { rows = center.list({ human: true }) } catch { return failed('UNAVAILABLE', '资源目录不可读') }
    if (!Array.isArray(rows)) return failed('UNAVAILABLE', '资源目录不可读')

    const mcpRows = rows.filter(r => r && r.kind === 'mcp' && typeof r.name === 'string' && r.name.length > 0)
    const byServer = new Map()
    for (const row of mcpRows) {
      if (row.sourceId === id) continue // 自己的资源不能再绑定回自己
      const bindings = Array.isArray(row.bindings) ? row.bindings : []
      for (const binding of bindings) {
        if (!binding || typeof binding !== 'object' || binding.spaceId !== id) continue
        const mode = binding.mode || 'shared'
        if (mode === 'independent') continue // 独立副本由目标自己的直连承接，不经本消费端
        if (!byServer.has(row.name)) byServer.set(row.name, [])
        byServer.get(row.name).push({ row, binding, mode })
      }
    }

    // 与普通计划一致：读取主端配置与目标自己的直连（Q96 同名直连优先）。
    let mainRows = []
    try { mainRows = collectMainConfiguredMcpServers(mainHome, installAnchor, { forSharing: true }) || [] } catch { mainRows = [] }
    const mainByName = new Map(mainRows.map(r => [r.server, r]))
    const direct = new Set(directHint)
    if (id === 'main') {
      for (const r of mainRows) if (r && SERVER_RE.test(r.server) && !r.mainDisabled) direct.add(r.server)
    } else {
      try {
        const fileDirect = readSpaceDirectMcpServers({ mainHome, spaceId: id, installAnchor })
        for (const name of Object.keys(fileDirect || {})) if (SERVER_RE.test(name)) direct.add(name)
      } catch {}
    }

    const store = readPoolStore({ mainHome })
    const connectors = []
    const entries = new Map()
    const servers = []
    const tools = []
    const keep = new Set()
    for (const [server, list] of [...byServer.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (!SERVER_RE.test(server)) continue
      const supported = [], odd = []
      for (const item of list) {
        if (item.mode === 'shared' || (item.mode === 'scoped' && mcpSupportsScoped(item.row))) supported.push(item)
        else odd.push({ ...item, code: item.mode === 'scoped' ? 'SCOPED_UNSUPPORTED' : 'MODE_UNSUPPORTED' })
      }
      const active = supported.filter(x => x.binding.enabled !== false && (x.binding.status ?? 'active') === 'active')
      const base = x => ({
        server, sourceId: x?.row?.sourceId ?? null, rowId: x?.row?.id ?? null, origin: 'center', mode: x?.mode || 'shared',
        state: 'off', code: null, reason: null, host: null, takeover: false, recoverable: false, notify: false,
      })
      if (active.length > 1) {
        connectors.push({ ...base(active[0]), state: 'conflict', code: 'NAME_CONFLICT', notify: true,
          reason: serviceFact(server, 'NAME_CONFLICT').reason,
          sources: active.map(x => ({ rowId: x.row.id ?? null, sourceId: x.row.sourceId ?? null })) })
        continue
      }
      if (active.length === 0) {
        if (odd.length) {
          const x = odd[0], code = x.code
          connectors.push({ ...base(x), state: 'unsupported', code, notify: true, reason: serviceFact(server, code).reason })
        } else if (supported.length) {
          const x = supported[0]
          const off = x.binding.enabled === false
          const offline = !off && (x.binding.status ?? 'paused') === 'offline'
          const code = off ? 'BINDING_PAUSED' : offline ? 'SOURCE_OFF' : 'BINDING_PAUSED'
          connectors.push({ ...base(x), state: offline ? 'off' : 'manual', code, notify: true, reason: serviceFact(server, code).reason })
        }
        continue
      }

      const { row, mode } = active[0]
      const entry = { ...base(active[0]) }
      const block = (state, code) => connectors.push({ ...entry, state, code, notify: true, reason: serviceFact(server, code).reason })
      if (row.visibility !== 'public') { block('off', 'SOURCE_PRIVATE'); continue }
      if (row.enabled === false) { block('off', row.sourceId === 'main' ? 'DISABLED' : 'SOURCE_OFF'); continue }
      if (direct.has(server)) { block('paused', 'DIRECT_PAUSED'); continue }

      let scope = null
      if (mode === 'scoped') {
        // bindingDecision 是 owner 侧唯一可信配置来源；消息里的 scope/instanceId/scopeConfig 一律不看。
        const resolvedScope = readScopedBinding({ center, row, spaceId: id })
        if (!resolvedScope.ok) { block('unsupported', 'SCOPED_UNSUPPORTED'); continue }
        scope = { instanceId: id, config: resolvedScope.config }
      }

      let config = null, code = null
      if (row.sourceId === 'main') {
        const m = mainByName.get(server)
        if (!m) code = 'MISSING'
        else if (m.mainDisabled) code = 'DISABLED'
        else config = m.config
      } else if (row.sourceId === 'pool') {
        const got = resolvePoolConfig({ row, center, store })
        if (got.ok) config = got.config
        else code = got.code || 'MISSING'
      } else {
        const st = sourceRuntimeStatus({ sourceId: row.sourceId, registry, instances: hostManager?.instances })
        if (st.kind === 'gone') code = 'SOURCE_GONE'
        else if (st.kind === 'hidden') code = 'SOURCE_HIDDEN'
        else {
          const read = readSpaceMcpConfig({ mainHome, sourceId: row.sourceId, name: server, installAnchor })
          if (read.state === 'disabled') code = 'DISABLED'
          else if (read.state === 'missing') code = 'MISSING'
          else config = read.config
        }
        // 空间来源的 stdio 配置缺省沿用来源空间自己的 home。
        if (config && !config.cwd) {
          try { config = { ...config, cwd: resolveSpaceHome(mainHome, row.sourceId) } } catch {}
        }
      }
      if (code) { block('off', code); continue }

      let pe
      try { pe = pool.acquire({ sourceId: row.sourceId, server, config, mainDisabled: false }, id) } catch { pe = { code: 'START_FAILED', tools: new Map() } }
      // scoped 等真实连接核对服务端声明后才续租；失败不保留、不注册、不调用。
      if (mode !== 'scoped') keep.add(pe.key || poolEntryKey(row.sourceId, server))
      entries.set(server, { ...entry, row, config, pe, mode, scope })
    }

    const waiting = [...entries.values()].map(e => e.pe?.ready).filter(Boolean)
    if (waiting.length) {
      const grace = [...entries.values()].some(e => e.mode === 'scoped' && e.pe?.code === 'STARTING') ? 5000 : 1800
      await Promise.race([
        Promise.allSettled(waiting.map(p => Promise.resolve(p).catch(() => {}))),
        delay(grace, null, { ref: false }),
      ])
    }

    for (const [server, e] of [...entries.entries()]) {
      const pe = e.pe
      if (pe.code) {
        if (e.mode === 'scoped' && pe.code === 'STARTING') keep.add(pe.key || poolEntryKey(e.sourceId, server))
        connectors.push({ server, sourceId: e.sourceId, rowId: e.rowId, origin: 'center', mode: e.mode, state: 'error',
          code: pe.code, reason: serviceFact(server, pe.code).reason, host: 'owner-pool', takeover: false,
          recoverable: false, notify: true })
        entries.delete(server)
        continue
      }
      if (e.mode === 'scoped' && pe.scopeDeclared !== true) {
        connectors.push({ server, sourceId: e.sourceId, rowId: e.rowId, origin: 'center', mode: 'scoped', state: 'unsupported',
          code: 'SCOPED_UNSUPPORTED', reason: serviceFact(server, 'SCOPED_UNSUPPORTED').reason, host: null, takeover: false,
          recoverable: false, notify: true })
        entries.delete(server)
        continue
      }
      if (e.mode === 'scoped') keep.add(pe.key || poolEntryKey(e.sourceId, server))
      const defs = [...(pe.tools?.values?.() || [])].map(item => item.meta).filter(validDescriptor)
      connectors.push({ server, sourceId: e.sourceId, rowId: e.rowId, origin: 'center', mode: e.mode, state: 'online',
        code: null, reason: null, host: 'owner-pool', takeover: false, recoverable: false, notify: false })
      servers.push({ server, groupId: `mcp:${server}`, connected: true, toolCount: defs.length, mainDisabled: false,
        configuredInMain: e.sourceId === 'main', selected: true, source: 'shared-consumer', triState: 'enabled', reason: null })
      for (const meta of defs) tools.push(meta)
    }
    try { pool.release(id, keep) } catch {}
    return { ok: true, spaceId: id, generatedAt: new Date().toISOString(), servers, tools, connectors, entries }
  }

  async function handleMessage(id, channel, msg, signal) {
    const seq = Number.isSafeInteger(msg?.seq) ? msg.seq : 0
    const reply = payload => {
      if (disposed || channel.socket?.destroyed) return
      try { channel.send({ seq, ...payload }) } catch {}
    }
    try {
      if (!msg || typeof msg !== 'object' || !Number.isSafeInteger(msg.seq)) return reply(failed('BAD_REQUEST', '共享请求无效'))
      if (msg.op === 'catalog') {
        const plan = await consumerPlan(id, cleanHints(msg.direct))
        if (!plan.ok) return reply(failed(plan.code, plan.error))
        return reply(publicPlan(plan))
      }
      if (msg.op === 'call') {
        if (typeof msg.name !== 'string') return reply(failed('INVALID_TOOL', '无效的工具名称'))
        const parsed = parseMcpToolName(msg.name)
        if (!parsed) return reply(failed('INVALID_TOOL', '无效的工具名称'))
        const plan = await consumerPlan(id, cleanHints(msg.direct))
        if (!plan.ok) return reply(failed(plan.code, plan.error))
        const entry = plan.entries.get(parsed.server)
        if (!entry) {
          const conn = plan.connectors.find(c => c.server === parsed.server)
          const code = conn?.code || 'UNAVAILABLE'
          return reply(failed(code, conn?.reason || serviceFact(parsed.server, code).reason))
        }
        const pe = entry.pe
        if (pe.code) return reply(failed('SERVICE_INTERRUPTED', serviceFact(parsed.server, pe.code).reason))
        if (!pe.tools?.has(msg.name)) return reply(failed('TOOL_MISSING', `${parsed.server}：当前目录没有此工具`))
        if (entry.mode === 'scoped' && (!entry.scope || pe.scopeDeclared !== true)) {
          return reply(failed('SCOPED_UNSUPPORTED', serviceFact(parsed.server, 'SCOPED_UNSUPPORTED').reason))
        }
        const args = msg.arguments && typeof msg.arguments === 'object' && !Array.isArray(msg.arguments) ? msg.arguments : {}
        let value
        try {
          value = await pool.call(pe, msg.name, args, signal,
            entry.config?.toolCallTimeoutMs ?? entry.row?.config?.toolCallTimeoutMs,
            entry.mode === 'scoped' ? entry.scope : undefined)
        } catch (error) {
          if (error?.code === 'SCOPED_UNSUPPORTED') {
            return reply(failed('SCOPED_UNSUPPORTED', serviceFact(parsed.server, 'SCOPED_UNSUPPORTED').reason))
          }
          return reply(failed('SERVICE_INTERRUPTED', '共享服务请求中断或响应无效，未自动重发'))
        }
        if (signal.aborted) return
        if (value?.isError) return reply(failed('TOOL_ERROR', `${parsed.server}：工具返回错误，未自动重发`))
        return reply({ ok: true, value })
      }
      return reply(failed('BAD_REQUEST', '未知共享操作'))
    } catch {
      reply(failed('SERVICE_INTERRUPTED', '共享服务请求中断或响应无效，未自动重发'))
    }
  }

  function onChannel(id, channel) {
    touched.add(id)
    let set = channelsBy.get(id)
    if (!set) { set = new Set(); channelsBy.set(id, set) }
    set.add(channel)
    const abort = new AbortController()
    channel.on('close', () => {
      abort.abort()
      const current = channelsBy.get(id)
      if (current) {
        current.delete(channel)
        if (current.size === 0) { channelsBy.delete(id); releaseConsumer(id) }
      }
    })
    channel.on('message', msg => { void handleMessage(id, channel, msg, abort.signal) })
  }

  async function sync() {
    if (disposed) return
    if (syncing) return syncing
    syncing = (async () => {
      const needed = neededIds()
      for (const entry of [...listeners.values()]) if (!needed.has(entry.id)) closeListener(entry)
      await Promise.all([...needed].map(async id => {
        let role
        try { role = consumerRole(id) } catch { return }
        if (listeners.has(role)) return
        if (opening.has(role)) return opening.get(role)
        const task = (async () => {
          try {
            const server = await listen(dir, role, channel => onChannel(id, channel))
            if (disposed || !neededIds().has(id)) { try { server.close() } catch {}; return }
            server.unref?.()
            listeners.set(role, { id, role, server })
          } catch (error) {
            logger?.warn?.('[shared-consumer] 无法监听 %s: %s', role, String(error?.message || error))
          }
        })().finally(() => { opening.delete(role) })
        opening.set(role, task)
        await task
      }))
    })().finally(() => { syncing = null })
    return syncing
  }

  const startPromise = sync().catch(() => {})
  timer = setInterval(() => { if (!disposed) void sync().catch(() => {}) }, 2000)
  timer.unref?.()

  async function dispose() {
    if (disposed) return
    disposed = true
    clearInterval(timer)
    timer = null
    for (const entry of [...listeners.values()]) {
      try { entry.server?.close() } catch {}
    }
    listeners.clear()
    for (const [id, set] of [...channelsBy]) {
      for (const channel of [...set]) { try { channel.socket?.destroy() } catch {} }
      releaseConsumer(id)
    }
    channelsBy.clear()
    for (const id of touched) releaseConsumer(id)
    touched.clear()
  }

  return { enabled: true, dir, startPromise, sync, dispose, _consumerPlan: consumerPlan }
}

// ═════════════════════════════════════════════════════════════════════════════
// Host 侧消费端：主端（spaceId='main'）与隔离空间（显式安装）
// ═════════════════════════════════════════════════════════════════════════════

/**
 * 安装受限共享消费端。它在主端或隔离空间 Host 内以宿主上下文注册工具，工具带
 * output { schema, render }；只有 owner 侧显式绑定的工具才会出现，绑定撤销/离线后
 * 立即撤销注册（fail-closed）。返回句柄支持 start / stop / dispose / refresh。
 *
 * @param {object} opts
 * @param {object} opts.ctx
 * @param {object} [opts.registry]
 * @param {string} opts.mainHome
 * @param {string|null} [opts.installAnchor]
 * @param {object} [opts.hostManager]
 * @param {object} [opts.policy]
 * @param {'main'|string} opts.spaceId
 * @param {string} [opts.spaceHome]
 * @param {number} [opts.syncIntervalMs]
 */
export function installSharedConsumer(opts = {}) {
  const { ctx, registry, mainHome, installAnchor = null, policy, spaceId } = opts
  const isMain = spaceId === 'main'
  const syncIntervalMs = Number.isFinite(opts.syncIntervalMs) && opts.syncIntervalMs > 0
    ? Math.max(50, Math.min(Number(opts.syncIntervalMs), 60000)) : DEFAULT_SYNC_MS

  const disabled = (reason, role = null) => {
    const snapshot = {
      spaceId: spaceId ?? null, role, mode: 'shared-consumer', disabled: true, reason,
      status: 'disabled', connected: false, lastError: null, lastSyncAt: null, generatedAt: null,
      registered: 0, toolNames: [], connectors: [], servers: [], registerErrors: [], services: null,
    }
    const handle = {
      kind: 'shared-consumer', spaceId: spaceId ?? null, role, mode: 'shared-consumer', disabled: true, reason,
      start() { return handle }, stop() { return handle }, dispose() { return handle },
      refresh: async () => ({ ok: false, skipped: true, reason }),
      getState: () => ({ ...snapshot }), getStatus: () => ({ ...snapshot }),
      getCatalog: () => ({ generatedAt: null, servers: [], tools: [] }),
      getConnectors: () => [], getRegisteredToolNames: () => [],
    }
    return handle
  }

  if (typeof mainHome !== 'string' || !path.isAbsolute(mainHome)) return disabled('no-main-home')
  let role
  try { role = consumerRole(spaceId) } catch { return disabled('invalid-space') }
  if (!isMain) {
    let rec = null
    try { rec = policy?.getSpaceRecord?.() || registry?.get?.(spaceId) || null } catch {}
    if (!rec) return disabled('missing-space', role)
    if (rec.archived === true) return disabled('archived', role)
    if (rec.isolationMode !== 'isolated') return disabled('not-isolated', role)
    if (rec.safeMode === true) return disabled('safe-mode', role)
  }

  /** 当前注册到 Host ctx.tools 的共享工具（名称 → 注册信息）。 */
  const registeredTools = new Map()
  const pending = new Map()
  let channel = null
  let connecting = null
  let ticking = null
  let retryTimer = null
  let pollTimer = null
  let retryDelay = 200
  let seqCounter = 0
  let started = false
  let closed = false
  let latestCatalog = { generatedAt: null, servers: [], tools: [] }
  let connectorState = {}
  const state = {
    spaceId, role, mode: 'shared-consumer', disabled: false, status: 'stopped', connected: false,
    lastError: null, lastSyncAt: null, generatedAt: null, registered: 0, toolNames: [],
    connectors: [], servers: [], registerErrors: [], services: null,
  }

  function toolsService() {
    try { return ctx?.get?.('tools') || ctx?.tools || null } catch { return ctx?.tools || null }
  }

  function detectLocalDirect() {
    const direct = new Set()
    try {
      const mcpMgr = ctx?.get?.('mcpManager') || ctx?.mcpManager
      if (mcpMgr) {
        if (typeof mcpMgr.list === 'function') {
          for (const item of mcpMgr.list()) {
            if (item?.configured && item.status?.state !== 'disabled' && typeof item.name === 'string') direct.add(item.name)
          }
        }
        if (mcpMgr.registrations instanceof Map) for (const n of mcpMgr.registrations.keys()) if (typeof n === 'string' && n) direct.add(n)
        if (mcpMgr.instances instanceof Map) for (const n of mcpMgr.instances.keys()) if (typeof n === 'string' && n) direct.add(n)
      }
    } catch {}
    try {
      const svc = toolsService()
      const visible = typeof svc?.visible === 'function' ? svc.visible() : svc?.getAll?.()
      for (const row of visible || []) {
        const [key, cand] = Array.isArray(row) ? row : [undefined, row]
        const tName = cand?.definition?.name || cand?.name || key
        if (typeof tName !== 'string' || !tName.startsWith('mcp__')) continue
        if (registeredTools.has(tName)) continue
        const parsed = parseMcpToolName(tName)
        if (parsed && SERVER_RE.test(parsed.server)) direct.add(parsed.server)
      }
    } catch {}
    return direct
  }

  function rejectPending(error) {
    for (const [seq, item] of [...pending]) {
      pending.delete(seq)
      try { item.reject(error) } catch {}
    }
  }

  function sendRequest(op, payload, { timeoutMs = 8000, signal } = {}) {
    return new Promise((resolve, reject) => {
      const ch = channel
      if (!started || closed || !ch || ch.socket?.destroyed) {
        reject(Object.assign(new Error('共享消费端未连接'), { code: 'DISCONNECTED' }))
        return
      }
      if (signal?.aborted) {
        reject(Object.assign(new Error('调用已取消'), { code: 'ABORTED' }))
        return
      }
      const seq = ++seqCounter
      const cleanup = () => { try { signal?.removeEventListener?.('abort', onAbort) } catch {} }
      const onAbort = () => {
        const item = pending.get(seq)
        if (!item) return
        pending.delete(seq)
        clearTimeout(timer)
        cleanup()
        reject(Object.assign(new Error('调用已取消'), { code: 'ABORTED' }))
      }
      const timer = setTimeout(() => {
        const item = pending.get(seq)
        if (!item) return
        pending.delete(seq)
        cleanup()
        reject(Object.assign(new Error('共享服务响应超时'), { code: 'TIMEOUT' }))
      }, Math.max(100, timeoutMs))
      timer.unref?.()
      try { signal?.addEventListener?.('abort', onAbort, { once: true }) } catch {}
      pending.set(seq, {
        resolve: value => { clearTimeout(timer); cleanup(); resolve(value) },
        reject: error => { clearTimeout(timer); cleanup(); reject(error) },
      })
      try { ch.send({ seq, op, ...payload }) } catch {
        pending.delete(seq)
        clearTimeout(timer)
        cleanup()
        reject(Object.assign(new Error('共享服务发送失败'), { code: 'DISCONNECTED' }))
      }
    })
  }

  function onMessage(msg) {
    if (!msg || typeof msg !== 'object' || !Number.isSafeInteger(msg.seq)) return
    const item = pending.get(msg.seq)
    if (!item) return
    pending.delete(msg.seq)
    if (msg.ok === true) item.resolve(msg)
    else item.reject(Object.assign(new Error(typeof msg.error === 'string' ? msg.error : '共享服务请求失败'), { code: msg.code || 'FAILED' }))
  }

  function clearCatalog() {
    latestCatalog = { generatedAt: null, servers: [], tools: [] }
    connectorState = {}
    for (const entry of registeredTools.values()) { try { entry.dispose() } catch {} }
    registeredTools.clear()
    state.registered = 0
    state.toolNames = []
    state.connectors = []
    state.servers = []
  }

  function onChannelClosed() {
    rejectPending(Object.assign(new Error('共享服务连接已断开，未自动重发'), { code: 'DISCONNECTED' }))
    clearCatalog()
    state.connected = false
    state.lastError = '共享服务连接已断开'
    if (started && !closed) { state.status = 'disconnected'; scheduleRetry() }
  }

  function scheduleRetry() {
    if (retryTimer || closed || !started) return
    const wait = retryDelay
    retryDelay = Math.min(retryDelay * 2, Math.max(1000, syncIntervalMs * 2))
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (started && !closed) void tick()
    }, wait)
    retryTimer.unref?.()
  }

  async function openChannel() {
    if (closed || !started) throw new Error('消费端已停止')
    if (channel && !channel.socket?.destroyed) return channel
    if (connecting) return connecting
    connecting = (async () => {
      const dir = runtimeDirectory(mainHome)
      const ch = await dial(dir, role)
      if (closed || !started) { try { ch.socket?.destroy() } catch {}; throw new Error('消费端已停止') }
      channel = ch
      ch.on('message', onMessage)
      ch.on('close', () => {
        if (channel !== ch) return
        channel = null
        onChannelClosed()
      })
      return ch
    })().finally(() => { connecting = null })
    return connecting
  }

  function applyCatalog(data) {
    latestCatalog = {
      generatedAt: data.generatedAt || new Date().toISOString(),
      servers: Array.isArray(data.servers) ? data.servers.filter(s => s && SERVER_RE.test(s.server)) : [],
      tools: Array.isArray(data.tools) ? data.tools.filter(validDescriptor) : [],
    }
    const next = {}
    for (const item of Array.isArray(data.connectors) ? data.connectors : []) {
      if (!item || typeof item.server !== 'string' || !SERVER_RE.test(item.server)) continue
      next[item.server] = normalizeConnector(item)
    }
    connectorState = next
    state.connected = true
    state.status = 'online'
    state.lastError = null
    state.lastSyncAt = new Date().toISOString()
    state.generatedAt = latestCatalog.generatedAt
    state.servers = latestCatalog.servers.map(s => ({ ...s }))
    state.connectors = Object.values(connectorState).map(c => ({ ...c })).sort((a, b) => a.server.localeCompare(b.server))
    state.services = data.services || null
    retryDelay = 200
    reconcileTools()
  }

  async function pullCatalog() {
    const direct = [...detectLocalDirect()].filter(n => SERVER_RE.test(n)).slice(0, 128)
    const data = await sendRequest('catalog', { direct }, { timeoutMs: 12000 })
    if (closed || !started) throw new Error('消费端已停止')
    if (data.spaceId !== spaceId) throw new Error('共享服务返回了其他实例的数据')
    applyCatalog(data)
    return { ok: true, toolCount: latestCatalog.tools.length, registered: registeredTools.size, connectors: state.connectors.length }
  }

  async function tick() {
    if (closed || !started) return { ok: false, skipped: true }
    if (ticking) return ticking
    ticking = (async () => {
      try {
        if (!channel || channel.socket?.destroyed) await openChannel()
        return await pullCatalog()
      } catch (error) {
        state.connected = false
        state.lastError = String(error?.message || error)
        if (state.status !== 'stopped') state.status = 'disconnected'
        if (channel) { try { channel.socket?.destroy() } catch {} }
        scheduleRetry()
        return { ok: false, error: state.lastError, code: error?.code || null }
      }
    })().finally(() => { ticking = null })
    return ticking
  }

  async function invokeTool(meta, args, exec) {
    if (closed || !started) throw new Error('共享消费端未启动')
    if (!channel || channel.socket?.destroyed) throw new Error('共享消费端未连接，工具不可用')
    const cc = connectorState[meta.server]
    if (!cc || !SERVING.has(cc.state)) throw new Error(cc?.reason || `共享连接器 ${meta.server} 当前不可用`)
    if (!latestCatalog.tools.some(t => t.name === meta.name)) throw new Error('共享工具授权已撤回')
    if (detectLocalDirect().has(meta.server)) throw new Error('该服务已转为本实例独立直连')
    const payloadArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    let data
    try {
      data = await sendRequest('call', { name: meta.name, arguments: payloadArgs, direct: [...detectLocalDirect()].filter(n => SERVER_RE.test(n)).slice(0, 128) }, {
        timeoutMs: CALL_TIMEOUT_MS, signal: exec?.signal,
      })
    } catch (error) {
      if (error?.code === 'ABORTED') throw new Error('共享工具调用已取消')
      throw new Error(error?.message || '共享调用失败，未自动重发')
    }
    const value = lossless(data.value)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
    return { content: [{ type: 'text', text: String(value ?? '') }] }
  }

  function reconcileTools() {
    const svc = toolsService()
    if (!svc || typeof svc.register !== 'function') {
      state.registered = registeredTools.size
      state.toolNames = [...registeredTools.keys()].sort()
      return { registered: registeredTools.size, errors: [] }
    }
    const nextNames = new Set()
    const errors = []
    for (const meta of latestCatalog.tools) {
      if (!validDescriptor(meta)) continue
      const cc = connectorState[meta.server]
      if (!cc || !SERVING.has(cc.state)) continue
      const params = meta.parameters && typeof meta.parameters === 'object' && meta.parameters.type === 'object'
        ? meta.parameters : { type: 'object', properties: {} }
      const sig = JSON.stringify([meta.description || '', params])
      nextNames.add(meta.name)
      const existing = registeredTools.get(meta.name)
      if (existing && existing.signature === sig) continue
      if (existing) {
        try { existing.dispose() } catch {}
        registeredTools.delete(meta.name)
      }
      try {
        const dispose = svc.register({
          name: meta.name,
          description: meta.description || `Shared MCP tool from ${meta.server}`,
          parameters: params,
          output: {
            schema: STANDARD_MCP_OUTPUT_SCHEMA,
            render: (_args, value) => renderMcpOutput(value, meta.rawName || meta.name),
          },
          execute: (args, exec) => invokeTool(meta, args, exec),
        })
        registeredTools.set(meta.name, { signature: sig, dispose: typeof dispose === 'function' ? dispose : () => {}, meta })
      } catch (error) {
        errors.push(`${meta.name}: ${error?.message || error}`)
        try { ctx?.logger?.warn?.('[shared-consumer] 注册工具失败 %s', `${meta.name}: ${error?.message || error}`) } catch {}
      }
    }
    for (const [name, entry] of [...registeredTools.entries()]) {
      if (!nextNames.has(name)) {
        try { entry.dispose() } catch {}
        registeredTools.delete(name)
      }
    }
    state.registered = registeredTools.size
    state.toolNames = [...registeredTools.keys()].sort()
    state.registerErrors = errors.slice(0, 10)
    return { registered: registeredTools.size, errors }
  }

  function start() {
    if (closed || started) return handle
    started = true
    retryDelay = 200
    state.status = 'connecting'
    state.lastError = null
    void tick()
    if (!pollTimer) {
      pollTimer = setInterval(() => { if (started && !closed) void tick() }, syncIntervalMs)
      pollTimer.unref?.()
    }
    return handle
  }

  function stop() {
    started = false
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    state.status = 'stopped'
    state.connected = false
    const ch = channel
    channel = null
    rejectPending(Object.assign(new Error('共享消费端已停止'), { code: 'STOPPED' }))
    if (ch) { try { ch.socket?.destroy() } catch {} }
    clearCatalog()
    return handle
  }

  function dispose() {
    closed = true
    stop()
    try { if (ctx?.get?.('sharedConsumer') === handle) ctx?.set?.('sharedConsumer', null) } catch {}
    return handle
  }

  function getState() {
    return {
      spaceId, role, mode: 'shared-consumer', disabled: false, status: state.status, connected: state.connected,
      lastError: state.lastError, lastSyncAt: state.lastSyncAt, generatedAt: state.generatedAt,
      registered: registeredTools.size, toolNames: [...registeredTools.keys()].sort(),
      connectors: Object.values(connectorState).map(c => ({ ...c })).sort((a, b) => a.server.localeCompare(b.server)),
      servers: state.servers.map(s => ({ ...s })), registerErrors: [...state.registerErrors],
      services: state.services,
    }
  }

  const handle = {
    kind: 'shared-consumer', spaceId, role, mode: 'shared-consumer', disabled: false,
    start, stop, dispose, refresh: () => tick(), sync: () => tick(),
    getState, getStatus: getState,
    getCatalog: () => ({
      generatedAt: latestCatalog.generatedAt,
      servers: latestCatalog.servers.map(s => ({ ...s })),
      tools: latestCatalog.tools.map(t => ({ ...t })),
    }),
    getConnectors: () => Object.values(connectorState).map(c => ({ ...c })).sort((a, b) => a.server.localeCompare(b.server)),
    getRegisteredToolNames: () => [...registeredTools.keys()].sort(),
  }

  try { if (typeof ctx?.provide === 'function') ctx.provide('sharedConsumer', handle) } catch {}
  if (opts.autoStart !== false) start()
  return handle
}

export default { attachConsumerGateway, installSharedConsumer, consumerRole }
