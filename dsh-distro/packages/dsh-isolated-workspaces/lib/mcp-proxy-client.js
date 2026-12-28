/**
 * 空间 Host 侧共享 MCP 代理客户端（Q32 + Q42 + P0-04）。
 *
 * 严格遵循 DSH 0.3.0-rc.1 `dsh-tools/src/entries.ts` `assertToolDefinition` 契约：
 * - 每个注册到 `ctx.tools.register()` 的代理工具必须声明合法的 `output: { schema, render }`；
 * - 仅将当前空间 L2 白名单允许的 MCP 服务器工具注册到空间 `ctx.tools`（完整目录仍保存在
 *   `latestCatalog` 供空间设置 L2 三态面板展示），并在收到 `workspace/changed` 时增量增删注册；
 *   这样空间内的「工具可见性门控」即可天然按 `mcp:<server>` 整齐分组且只出现本空间授权的 MCP；
 * - 调用工具时附带空间上下文转发至主 Host `/dsh-workspaces/mcp-proxy/call`，透传多模态结果与可重试错误。
 */

import { lossless } from './fs-utils.js'

/**
 * 提取 MCP 返回 content 数组中的可读文本（与官方 dsh-mcp-client/src/tools.ts 一致）。
 * @param {any} value
 * @param {string} fallbackName
 */
function renderMcpOutput(value, fallbackName) {
  if (value === null || value === undefined) {
    return [{ type: 'text', text: '' }]
  }
  if (typeof value === 'string') {
    return [{ type: 'text', text: value }]
  }
  const blocks = Array.isArray(value.content) ? value.content : null
  if (blocks) {
    const out = []
    for (const blk of blocks) {
      if (!blk || typeof blk !== 'object') continue
      if (blk.type === 'text' && typeof blk.text === 'string') {
        out.push({ type: 'text', text: blk.text })
      } else if (blk.type === 'image' && typeof blk.data === 'string') {
        out.push({ type: 'text', text: `[MCP image: ${blk.mimeType || 'image/png'}, ${blk.data.length} base64 chars]` })
      } else {
        try {
          out.push({ type: 'text', text: JSON.stringify(blk) })
        } catch {
          out.push({ type: 'text', text: String(blk) })
        }
      }
    }
    if (out.length > 0) return out
  }
  try {
    return [{ type: 'text', text: JSON.stringify(value) }]
  } catch {
    return [{ type: 'text', text: `[${fallbackName}]` }]
  }
}

/** 符合 `assertSupportedJsonSchema` 的标准 MCP 输出 Schema */
const STANDARD_MCP_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    content: {
      type: 'array',
      items: {},
      description: 'MCP content blocks returned by the shared main-host MCP server.',
    },
    structuredContent: {
      type: 'object',
      additionalProperties: true,
    },
  },
  additionalProperties: true,
}

/**
 * 判断某个 MCP 工具是否被当前空间 L2 白名单允许注册。
 * @param {object | null} spaceRecord
 * @param {{ name: string, groupId: string }} meta
 */
function isToolAllowedBySpace(spaceRecord, meta) {
  if (!canShare(spaceRecord)) return false
  const groups = spaceRecord.allowedGroups
  return (
    groups.includes('*')
    || groups.includes('mcp:*')
    || groups.includes(meta.groupId)
    || groups.includes(`tool:${meta.name}`)
    || groups.includes(meta.name)
  )
}

function canShare(record) {
  return !!record && !record.archived && !record.safeMode && record.isolationMode !== 'isolated' && Array.isArray(record.allowedGroups)
}

function validDescriptor(meta) {
  return typeof meta?.name === 'string' && /^mcp__[A-Za-z0-9_-]{1,59}$/.test(meta.name) &&
    /^[A-Za-z0-9_-]{1,32}$/.test(meta.server) && meta.groupId === `mcp:${meta.server}` &&
    meta.name.indexOf('__', 5) === 5 + meta.server.length && meta.name.startsWith(`mcp__${meta.server}__`) &&
    meta.name.length > 7 + meta.server.length
}

/** 连接器状态（资源中心绑定）：不在提供工具的状态。 */
const CONNECTOR_BLOCKED = new Set(['paused', 'manual', 'off', 'disabled', 'unsupported', 'conflict', 'error'])

function connectorEventType(prev, next) {
  if (next.state !== prev?.state || (next.notify && next.code !== prev?.code)) {
    if (next.state === 'paused') return 'connector-paused'
    if (next.state === 'manual') return 'connector-needs-recovery'
    if (next.state === 'off') return 'connector-disconnected'
    if (next.state === 'conflict' || next.state === 'unsupported') return 'connector-unavailable'
    if (next.reconnectAvailable) return 'connector-reconnect-available'
    if (prev && CONNECTOR_BLOCKED.has(prev.state) && (next.state === 'online' || next.state === 'takeover')) return 'connector-restored'
  }
  if (!prev && next.reconnectAvailable) return 'connector-reconnect-available'
  return null
}

/**
 * 创建空间侧共享 MCP 代理客户端管理器。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {string} opts.spaceId 空间 ID
 * @param {string} opts.primaryDir 空间主目录
 * @param {string[]} [opts.extraDirs=[]] 空间附加目录
 * @param {string} opts.proxyUrl 主 Host 代理基准 URL
 * @param {string} opts.proxyToken 空间访问令牌
 * @param {() => object | null} [opts.getSpaceRecord] 读取最新空间记录（按 L2 白名单过滤注册）
 * @param {number} [opts.syncIntervalMs=15000] 自动刷新目录间隔（ms，0 禁用轮询）
 * @param {(event: object) => void} [opts.onConnectorEvent] 共享连接器状态变化回调（暂停/断开/需手动恢复/可重连）
 */
export function createMcpProxyClient(opts) {
  const {
    ctx,
    spaceId,
    primaryDir,
    extraDirs = [],
    proxyUrl: configuredUrl,
    proxyToken,
    getSpaceRecord,
    syncIntervalMs = 15_000,
    onConnectorEvent = null,
  } = opts
  const proxyUrl = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/dsh-(?:isolated-)?workspaces\/mcp-proxy$/.test(configuredUrl) ? configuredUrl : ''

  /** @type {Map<string, { signature: string, dispose: () => void, meta: object }>} */
  const registeredTools = new Map()
  let latestCatalog = { generatedAt: null, servers: [], tools: [] }
  let connectionState = { connected: false, lastSyncAt: null, lastError: null, registerErrors: [], shadowedByDirect: [] }
  /** @type {Record<string, any>} server → 连接器状态（来自 owner 目录的 services.connectors） */
  let connectorState = {}
  let pollTimer = null
  let warmTimer = null
  let inFlight = null
  const lifetime = new AbortController()
  let closed = false, started = false, refreshPending = false
  let offVolatile = null
  let offWsChanged = null
  let offConfigReload = null
  let offPluginChanged = null

  /**
   * 探测本空间已通过官方「连接器」（`@deepseek-ai/dsh-mcp-manager/server`）/ `mcp-manager` / `dsh-mcp-connector`
   * 独立直连的 MCP 服务器名集合（Q9）。
   * 若存在同名直连服务器，共享池代理自动退让跳过，确保零工具名冲突且空间直连优先。
   */
  function detectLocalDirectMcpServers(counts, rec) {
    const direct = new Set()
    try {
      const mcpMgr = ctx?.get?.('mcpManager') || ctx?.mcpManager
      if (mcpMgr) {
        if (typeof mcpMgr.list === 'function') {
          for (const item of mcpMgr.list()) {
            // rc.4 also lists configured but disabled rows, including mirrors.
            if (item?.configured && item.status?.state !== 'disabled' && typeof item.name === 'string') direct.add(item.name)
          }
        }
        // 1. 官方 0.3.0-rc.2 `@deepseek-ai/dsh-mcp-manager/server` 行插件注册表（开启态才在 registrations 中）
        if (mcpMgr.registrations instanceof Map) {
          for (const srvName of mcpMgr.registrations.keys()) {
            if (typeof srvName === 'string' && srvName) direct.add(srvName)
          }
        }
        // 2. 运行中实例映射
        if (mcpMgr.instances instanceof Map) {
          for (const srvName of mcpMgr.instances.keys()) {
            if (typeof srvName === 'string' && srvName) direct.add(srvName)
          }
        }
        // 3. 兼容旧版 / dict 形式 mcpManager.config.servers
        const cfgServers = typeof mcpMgr.config?.servers?.get === 'function'
          ? mcpMgr.config.servers.get()
          : (mcpMgr.config?.servers && typeof mcpMgr.config.servers === 'object' ? mcpMgr.config.servers : null)
        if (cfgServers && typeof cfgServers === 'object') {
          for (const [srvName, srvCfg] of Object.entries(cfgServers)) {
            if (srvCfg && srvCfg.disabled !== true && srvCfg.enabled !== false) direct.add(srvName)
          }
        }
      }
    } catch {}
    try {
      const toolsSvc = ctx?.get?.('tools') || ctx?.tools
      const visible = typeof toolsSvc?.visible === 'function' ? toolsSvc.visible() : toolsSvc?.getAll?.()
      for (const row of visible || []) {
        const [key, candidate] = Array.isArray(row) ? row : [undefined, row]
        const tName = candidate?.definition?.name || candidate?.name || key
        if (typeof tName !== 'string' || !tName.startsWith('mcp__')) continue
        if (registeredTools.has(tName)) continue
        const idx = tName.indexOf('__', 5)
        if (idx > 5) {
          const server = tName.slice(5, idx)
          direct.add(server)
          if (counts && (!getSpaceRecord || isToolAllowedBySpace(rec, { name: tName, groupId: `mcp:${server}` }))) {
            counts.set(server, (counts.get(server) || 0) + 1)
          }
        }
      }
    } catch {}
    return direct
  }

  function record() {
    try { return getSpaceRecord?.() } catch { return null }
  }
  function clearCatalog() {
    if (warmTimer) clearTimeout(warmTimer)
    latestCatalog = { generatedAt: null, servers: [], tools: [] }
    connectionState = { connected: false, lastSyncAt: null, lastError: null, registerErrors: [], shadowedByDirect: [] }
    connectorState = {}
    for (const entry of registeredTools.values()) {
      try { entry.dispose() } catch {}
    }
    registeredTools.clear()
  }

  function getRoutes() {
    if (closed) return []
    const rec = record(), counts = new Map()
    const local = detectLocalDirectMcpServers(counts, rec)
    for (const server of connectionState.services?.directServers || []) local.add(server)
    const servers = new Set([...local, ...latestCatalog.servers.map(s => s.server), ...Object.keys(connectorState)])
    for (const { meta } of registeredTools.values()) {
      servers.add(meta.server)
      if (!local.has(meta.server)) counts.set(meta.server, (counts.get(meta.server) || 0) + 1)
    }
    return [...servers].sort().map(server => {
      const toolCount = counts.get(server) || 0
      const allowed = !getSpaceRecord || rec?.allowedGroups?.some(group => ['*', 'mcp:*', `mcp:${server}`].includes(group) ||
        String(group).replace(/^tool:/, '').startsWith(`mcp__${server}__`))
      const cc = connectorState[server]
      const route = !allowed ? 'blocked' : local.has(server) ? 'direct' :
        cc?.state === 'paused' ? 'paused' : cc?.state === 'manual' ? 'manual' :
          (cc && CONNECTOR_BLOCKED.has(cc.state)) ? 'offline' :
            (!connectionState.connected || !toolCount || (getSpaceRecord && !canShare(rec))) ? 'offline' :
              cc?.host === 'owner-pool' ? 'owner' : cc?.host === 'main' ? 'main' :
                connectionState.services?.source === 'owner' ? 'owner' : 'main'
      return { server, route, toolCount: route === 'blocked' || route === 'offline' || route === 'paused' || route === 'manual' ? 0 : toolCount }
    })
  }

  async function invokeRemoteTool(toolMeta, args, exec) {
    if (closed || !proxyUrl || !proxyToken) {
      throw new Error(`共享 MCP 代理未配置，无法调用 "${toolMeta.name}"。`)
    }
    if (typeof getSpaceRecord === 'function' && !isToolAllowedBySpace(record(), toolMeta)) throw new Error('共享工具授权已撤回')
    if (detectLocalDirectMcpServers().has(toolMeta.server)) throw new Error('该服务已转为本空间独立直连')
    const knownConnector = connectorState[toolMeta.server]
    if (knownConnector && CONNECTOR_BLOCKED.has(knownConnector.state)) {
      throw new Error(knownConnector.reason || `共享连接器 ${toolMeta.server} 当前不可用（${knownConnector.code || knownConnector.state}）`)
    }
    const sid = exec?.agent?.session?.header?.id || exec?.sessionId || null
    let res, rawText
    try {
      res = await fetch(`${proxyUrl}/call`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-workspace-id': spaceId,
          'x-workspace-token': proxyToken,
        },
        body: JSON.stringify({
          name: toolMeta.name,
          arguments: args && typeof args === 'object' ? args : {},
          context: {
            workspaceId: spaceId,
            sessionId: sid,
            primaryDir,
            extraDirs,
          },
        }),
        redirect: 'error',
        signal: exec?.signal ? AbortSignal.any([exec.signal, lifetime.signal]) : lifetime.signal,
      })
      rawText = await res.text()
    } catch {
      exec?.signal?.throwIfAborted()
      connectionState = {
        ...connectionState,
        connected: false,
        lastError: `${toolMeta.server}：共享连接中断，未自动重发`,
      }
      throw new Error(connectionState.lastError)
    }

    let data = null
    try {
      data = rawText ? JSON.parse(rawText) : null
    } catch {
      data = null
    }

    if (res.status === 401) clearCatalog()
    if (typeof getSpaceRecord === 'function' && !isToolAllowedBySpace(record(), toolMeta)) throw new Error('共享工具授权已撤回')
    // owner 返回的连接器状态变化：立即本地标记并触发一次目录同步；不自动重发本次调用。
    if (data && typeof data.code === 'string' && ['DIRECT', 'DIRECT_PAUSED', 'SOURCE_OFF', 'MANUAL_RECOVERY_REQUIRED', 'SOURCE_HIDDEN', 'SOURCE_GONE', 'SOURCE_PRIVATE', 'DISABLED', 'NAME_CONFLICT', 'SCOPED_UNSUPPORTED', 'BINDING_DISABLED'].includes(data.code)) {
      const state = data.code === 'DIRECT' || data.code === 'DIRECT_PAUSED' ? 'paused'
        : data.code === 'MANUAL_RECOVERY_REQUIRED' ? 'manual'
          : data.code === 'NAME_CONFLICT' ? 'conflict'
            : data.code === 'SCOPED_UNSUPPORTED' ? 'unsupported'
              : data.code === 'BINDING_DISABLED' ? 'disabled' : 'off'
      connectorState = {
        ...connectorState,
        [toolMeta.server]: {
          ...(connectorState[toolMeta.server] || { server: toolMeta.server, sourceId: null, rowId: null, origin: 'center', mode: 'shared', host: null, takeover: false, reconnectAvailable: false }),
          server: toolMeta.server, state, code: data.code, reason: data.error || null, notify: true,
        },
      }
      if (!closed) void syncCatalog()
    }
    if (res.status === 403) {
      throw new Error(data?.error || `工具 "${toolMeta.name}" 未在本工作空间白名单中授权。`)
    }
    if (res.status === 503 || res.status >= 500) {
      throw new Error(data?.error || `共享 MCP 代理返回 HTTP ${res.status}，未自动重发`)
    }
    if (!res.ok || !data) {
      throw new Error(data?.error || `共享 MCP 代理调用失败 (HTTP ${res.status})`)
    }
    if (data.ok === false || data.isError) {
      throw new Error(data.error || `MCP 工具 "${toolMeta.name}" 返回错误`)
    }
    const val = lossless(data.value)
    // 确保返回值符合 output.schema 对象形态
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return val
    }
    return { content: [{ type: 'text', text: String(val ?? '') }] }
  }

  /**
   * 按最新 `latestCatalog` 和空间 `allowedGroups` 白名单同步注册/卸载空间 `ctx.tools`。
   */
  function reconcileRegisteredTools() {
    const rec = record()
    if (closed || (getSpaceRecord && !canShare(rec))) {
      clearCatalog()
      return { registered: 0, errors: [] }
    }
    const toolsSvc = ctx?.get?.('tools') || ctx?.tools
    if (!toolsSvc || typeof toolsSvc.register !== 'function') return { registered: 0, errors: [] }

    const directServers = detectLocalDirectMcpServers()
    const shadowedByDirect = new Set()
    const nextNames = new Set()
    const registerErrors = []

    for (const meta of latestCatalog.tools) {
      if (!validDescriptor(meta) || (getSpaceRecord && meta.restricted)) continue
      if (typeof getSpaceRecord === 'function' && !isToolAllowedBySpace(rec, meta)) continue
      // Q9：若空间内已独立直连同名 MCP，自动退让跳过共享池代理，零工具名冲突
      if (meta.server && directServers.has(meta.server)) {
        shadowedByDirect.add(meta.server)
        continue
      }
      // 1.7 连接器不在服务状态（来源关闭/需手动恢复/被中心暂停/名称冲突等）：不注册共享工具
      if (meta.server && connectorState[meta.server] && CONNECTOR_BLOCKED.has(connectorState[meta.server].state)) continue
      nextNames.add(meta.name)

      const safeParams = (meta.parameters && typeof meta.parameters === 'object' && meta.parameters.type === 'object')
        ? meta.parameters
        : { type: 'object', properties: {} }

      const sig = JSON.stringify([meta.description, safeParams])
      const existing = registeredTools.get(meta.name)
      if (existing && existing.signature === sig) continue
      if (existing) {
        try { existing.dispose() } catch {}
        registeredTools.delete(meta.name)
      }

      try {
        const dispose = toolsSvc.register({
          name: meta.name,
          description: meta.description || `Shared MCP tool from ${meta.server}`,
          parameters: safeParams,
          output: {
            schema: STANDARD_MCP_OUTPUT_SCHEMA,
            render: (_args, value) => renderMcpOutput(value, meta.rawName || meta.name),
          },
          execute: (args, exec) => invokeRemoteTool(meta, args, exec),
        })
        registeredTools.set(meta.name, {
          signature: sig,
          dispose: typeof dispose === 'function' ? dispose : () => {},
          meta,
        })
      } catch (err) {
        const msg = `${meta.name}: ${err?.message || err}`
        registerErrors.push(msg)
        ctx?.logger?.warn?.('[dsh-workspaces/mcp-proxy-client] 注册代理工具失败 %s', msg)
      }
    }

    for (const [toolName, entry] of [...registeredTools.entries()]) {
      if (!nextNames.has(toolName)) {
        try { entry.dispose() } catch {}
        registeredTools.delete(toolName)
      }
    }

    connectionState = {
      ...connectionState,
      registerErrors: registerErrors.slice(0, 10),
      shadowedByDirect: [...shadowedByDirect].sort(),
      directServers: [...directServers].sort(),
    }
    return { registered: registeredTools.size, errors: registerErrors, shadowedByDirect: [...shadowedByDirect] }
  }

  function syncCatalog() {
    if (!inFlight) inFlight = fetchCatalog().catch(() => {
      connectionState = { ...connectionState, connected: false, lastError: '共享 MCP 目录响应异常' }
      return { ok: false, error: connectionState.lastError }
    }).finally(() => {
      inFlight = null
      // If a connector was toggled during a listing, its old direct hint may
      // have excluded the whole server. Schedule one fresh listing, not a call.
      if (refreshPending && !closed) {
        refreshPending = false
        void syncCatalog()
      }
    })
    return inFlight
  }

  async function fetchCatalog() {
    if (closed || !proxyUrl || !proxyToken) {
      return { ok: false, skipped: true, reason: 'proxy_unconfigured' }
    }
    if (getSpaceRecord && !canShare(record())) {
      clearCatalog()
      return { ok: false, skipped: true, reason: 'disabled' }
    }
    let res
    try {
      res = await fetch(`${proxyUrl}/catalog`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(6500)]),
        headers: {
          'x-workspace-id': spaceId,
          'x-workspace-token': proxyToken,
          'x-workspace-direct': [...detectLocalDirectMcpServers()].filter(name => /^[A-Za-z0-9_-]{1,32}$/.test(name)).slice(0, 128).join(','),
        },
      })
    } catch {
      connectionState = {
        ...connectionState,
        connected: false,
        lastError: '拉取共享 MCP 目录失败或超时',
      }
      return { ok: false, retryable: true, error: connectionState.lastError }
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        clearCatalog()
      }
      connectionState = {
        ...connectionState,
        connected: false,
        lastError: `共享 MCP 目录返回 HTTP ${res.status}`,
      }
      return { ok: false, error: connectionState.lastError }
    }

    const data = await res.json()
    if (closed) return { ok: false, skipped: true, reason: 'disposed' }
    if ((getSpaceRecord && !canShare(record())) || (data?.spaceId && data.spaceId !== spaceId)) {
      clearCatalog()
      return { ok: false, skipped: true, reason: 'disabled' }
    }
    if (!data || data.ok !== true) {
      connectionState = {
        ...connectionState,
        connected: false,
        lastError: data?.error || '主 Host MCP 目录格式异常',
      }
      return { ok: false, error: connectionState.lastError }
    }

    const previousConnectors = connectorState
    const nextConnectors = {}
    for (const item of Array.isArray(data.services?.connectors) ? data.services.connectors : []) {
      if (!item || typeof item.server !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(item.server)) continue
      nextConnectors[item.server] = {
        server: item.server,
        sourceId: typeof item.sourceId === 'string' ? item.sourceId : null,
        rowId: typeof item.rowId === 'string' ? item.rowId : null,
        origin: item.origin === 'center' ? 'center' : 'legacy',
        mode: typeof item.mode === 'string' ? item.mode : 'shared',
        state: typeof item.state === 'string' ? item.state : 'online',
        code: typeof item.code === 'string' ? item.code : null,
        host: typeof item.host === 'string' ? item.host : null,
        takeover: item.takeover === true,
        reconnectAvailable: item.reconnectAvailable === true,
        recoverable: item.recoverable === true,
        notify: item.notify === true,
        reason: typeof item.reason === 'string' ? item.reason : null,
      }
    }
    connectorState = nextConnectors

    latestCatalog = {
      generatedAt: data.generatedAt || new Date().toISOString(),
      servers: Array.isArray(data.servers) ? data.servers : [],
      tools: Array.isArray(data.tools) ? data.tools.filter(validDescriptor) : [],
    }
    connectionState = {
      connected: true,
      services: data.services || null,
      lastSyncAt: new Date().toISOString(),
      lastError: null,
      registerErrors: [],
    }

    const recRes = reconcileRegisteredTools()
    if (typeof onConnectorEvent === 'function') {
      for (const item of Object.values(nextConnectors)) {
        const type = connectorEventType(previousConnectors[item.server], item)
        if (!type) continue
        try {
          onConnectorEvent({ type, server: item.server, state: item.state, code: item.code, reason: item.reason,
            previousState: previousConnectors[item.server]?.state || null, connector: { ...item } })
        } catch {}
      }
    }
    // 暖机未完成时仅刷新目录，绝不重放已中断的调用。
    if (warmTimer) clearTimeout(warmTimer)
    if (syncIntervalMs > 0 && data.services?.unavailable?.some(item => item.code === 'STARTING')) {
      warmTimer = setTimeout(() => { if (!closed) void syncCatalog() }, 1200)
      warmTimer.unref?.()
    }
    return {
      ok: true,
      toolCount: latestCatalog.tools.length,
      registeredCount: recRes.registered,
      serverCount: latestCatalog.servers.length,
      registerErrorCount: recRes.errors.length,
    }
  }

  /**
   * 使用者主动恢复某连接器：清除 owner 侧手动闸门，并在资源中心绑定处于 paused 时请求重新启用该绑定。
   * 同名直连仍存在 / 来源仍关闭时，恢复不会强行接通（返回的 state 为 paused/off/manual）。
   */
  async function recoverConnector(server, extra = {}) {
    if (closed || !proxyUrl || !proxyToken) return { ok: false, error: '共享 MCP 代理未配置' }
    if (typeof server !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(server)) return { ok: false, error: '无效的连接器名称' }
    let res, data
    try {
      res = await fetch(`${proxyUrl}/connector/recover`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-workspace-id': spaceId, 'x-workspace-token': proxyToken },
        body: JSON.stringify({ server, ...(typeof extra?.sourceId === 'string' ? { sourceId: extra.sourceId } : {}) }),
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(6500)]),
      })
      data = await res.json().catch(() => null)
    } catch {
      return { ok: false, error: '连接器恢复请求失败或超时' }
    }
    if (!res.ok || !data || data.ok !== true) return { ok: false, error: data?.error || `连接器恢复失败 (HTTP ${res.status})`, code: data?.code }
    await syncCatalog()
    return data
  }

  function start() {
    if (closed || started || !proxyUrl || !proxyToken) return
    started = true
    void syncCatalog()
    if (typeof ctx?.on === 'function') {
      const refresh = () => {
        if (closed) return
        reconcileRegisteredTools()
        if (getSpaceRecord && !canShare(record())) return
        if (inFlight) refreshPending = true
        else void syncCatalog()
      }
      offWsChanged = ctx.on('workspace/changed', refresh)
      // 监听官方连接器启停/配置热重载事件，实时让位或恢复共享池代理工具（免重启空间）
      offConfigReload = ctx.on('app-boot/config-reload', refresh)
      offPluginChanged = ctx.on('plugin-manager/changed', refresh)
      offVolatile = ctx.on('loader/volatile-update', refresh)
    }
    if (syncIntervalMs > 0) {
      pollTimer = setInterval(() => {
        if (!closed) void syncCatalog()
      }, syncIntervalMs)
      pollTimer.unref?.()
    }
  }

  function dispose() {
    closed = true
    lifetime.abort()
    if (warmTimer) clearTimeout(warmTimer)
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (typeof offWsChanged === 'function') {
      try { offWsChanged() } catch {}
      offWsChanged = null
    }
    if (typeof offConfigReload === 'function') {
      try { offConfigReload() } catch {}
      offConfigReload = null
    }
    if (typeof offPluginChanged === 'function') {
      try { offPluginChanged() } catch {}
      offPluginChanged = null
    }
    if (typeof offVolatile === 'function') { try { offVolatile() } catch {} }
    clearCatalog()
  }

  return {
    start,
    syncCatalog,
    reconcileRegisteredTools,
    dispose,
    getRoutes,
    getCatalog: () => latestCatalog,
    getConnectionState: () => ({ ...connectionState, connectors: Object.values(connectorState).map(c => ({ ...c })) }),
    getConnectors: () => Object.values(connectorState).map(c => ({ ...c })).sort((a, b) => a.server.localeCompare(b.server)),
    getRegisteredToolNames: () => [...registeredTools.keys()],
    recoverConnector,
  }
}
