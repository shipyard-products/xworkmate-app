/**
 * 主 Host 共享 MCP 进程池代理服务端（Q32 + Q42 + P0-04）。
 *
 * 设计要点：
 * 1. 所有 MCP 进程统一托管在主 Host 共享进程池，空间内绝不重复拉起 MCP 子进程；
 * 2. 路由挂在主 Host `webServer` 的 `/dsh-workspaces/mcp-proxy`（auth: 'anonymous'），
 *    但严格校验：① 来源必须为本机回环（127.0.0.1 / ::1）；② `x-workspace-id` + `x-workspace-token`
 *    经 `hostManager.verifyMcpProxyToken()` 常量时间验签；
 * 3. 枚举主 Host `ctx.tools` 中所有 `mcp__<server>__<tool>` 工具，并补齐全局未接入的 MCP 清单（用于三态置灰展示）；
 * 4. 执行前在代理层执行第一道物理级 L2 白名单硬拦截（不在空间 `allowedGroups` 内直接 403 硬拒）；
 * 5. 调用官方 `ctx.tools.execute({ calls, signal, agent: undefined })` standalone 模式执行，原样透传 base64 多模态块。
 */

import { lossless } from './fs-utils.js'
import { collectMainConfiguredMcpServers, legacyMcpEntries, readSpaceDirectMcpServers } from './generator.js'

const MCP_TOOL_RE = /^mcp__[A-Za-z0-9_-]{1,59}$/
const MAX_PROXY_BODY_BYTES = 16 * 1024 * 1024 // 支持携带多模态图片返回/参数

/**
 * 解析 MCP 工具名的服务器归属。
 * @param {string} toolName 工具名（如 `mcp__context7__query-docs`）
 * @returns {{ server: string, rawName: string, groupId: string } | null}
 */
export function parseMcpToolName(toolName) {
  if (typeof toolName !== 'string' || !MCP_TOOL_RE.test(toolName)) return null
  const idx = toolName.indexOf('__', 5)
  if (idx <= 5) return null
  const server = toolName.slice(5, idx)
  const rawName = toolName.slice(idx + 2)
  if (!server || server.length > 32 || !rawName) return null
  return { server, rawName, groupId: `mcp:${server}` }
}

/**
 * 判断请求是否来自本机回环地址。
 * @param {import('node:http').IncomingMessage} req
 */
export function isLoopbackRequest(req) {
  const addr = req.socket?.remoteAddress || ''
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

/**
 * 读取 JSON 请求体。
 */
export function readBodyJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (c) => {
      total += c.length
      if (total > MAX_PROXY_BODY_BYTES) {
        reject(new Error('MCP 代理请求体超过上限'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new Error('无效 JSON 请求体'))
      }
    })
    req.on('error', reject)
  })
}

export function writeJson(res, status, data) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(lossless(data)))
}

// An empty visible view is authoritative, not an invitation to use the unfiltered registry.
function visibleDefinitions(toolsSvc) {
  let rawDefs = []
  try {
    if (toolsSvc && typeof toolsSvc.visible === 'function') {
      const vis = toolsSvc.visible()
      if (vis instanceof Map) {
        for (const [k, cand] of vis.entries()) {
          const def = cand?.definition || cand
          if (def && typeof def === 'object') rawDefs.push({ ...def, name: def.name || k })
        }
      } else if (Array.isArray(vis) || (vis && typeof vis[Symbol.iterator] === 'function')) {
        rawDefs = [...vis].map((item) => (Array.isArray(item) ? (item[1]?.definition || item[1]) : (item?.definition || item)))
      }
    } else if (toolsSvc && typeof toolsSvc.getAll === 'function') {
      rawDefs = [...toolsSvc.getAll()]
    }
  } catch {
    rawDefs = []
  }

  return rawDefs
}

/** 主 Host 活跃 MCP 工具及已配置但未接入的服务器列表（供 L2 三态面板）。 */
export function collectMainMcpCatalog(ctx, mainHome) {
  const tools = []
  const connectedServers = new Map()
  for (const def of visibleDefinitions(ctx?.get?.('tools') || ctx?.tools)) {
    if (!def || typeof def.name !== 'string') continue
    const parsed = parseMcpToolName(def.name)
    if (!parsed) continue

    // 兼容空 parameters 或非法 schema，确保单条损坏不拖垮整张目录
    let parameters = { type: 'object', properties: {} }
    try {
      if (def.parameters && typeof def.parameters === 'object') {
        parameters = JSON.parse(JSON.stringify(def.parameters))
      }
    } catch {
      parameters = { type: 'object', properties: {} }
    }

    tools.push({
      name: def.name,
      server: parsed.server,
      rawName: parsed.rawName,
      groupId: parsed.groupId,
      description: typeof def.description === 'string' ? def.description : '',
      parameters,
    })

    const cur = connectedServers.get(parsed.server) || {
      server: parsed.server,
      groupId: parsed.groupId,
      connected: true,
      toolCount: 0,
      source: 'runtime',
    }
    cur.toolCount++
    connectedServers.set(parsed.server, cur)
  }

  // 补充扫描主界面 desktop/cordis.patch.yml 中全部已配置但未启用/未连接的 MCP（支持在空间一键独立直连，Q3 + Q10）
  const disconnectedMap = new Map()
  try {
    const mainConfigured = collectMainConfiguredMcpServers(mainHome)
    for (const item of mainConfigured) {
      if (!item?.server) continue
      if (connectedServers.has(item.server)) {
        const cur = connectedServers.get(item.server)
        cur.configuredInMain = true
        cur.hasConfig = Boolean(item.config && Object.keys(item.config).length > 0)
        continue
      }
      disconnectedMap.set(item.server, {
        server: item.server,
        groupId: item.groupId,
        connected: false,
        toolCount: 0,
        source: item.source,
        configuredInMain: true,
        mainDisabled: Boolean(item.mainDisabled),
        hasConfig: Boolean(item.config && Object.keys(item.config).length > 0),
        reason: item.mainDisabled ? '主界面已禁用（可在本空间单独直连）' : '主界面未接入（可在本空间单独直连）',
      })
    }
  } catch {
    // 忽略扫描异常
  }

  // 仅当主界面仍实际启用了旧社区插件 dsh-mcp-connector（或无 desktop/package.json 的旧环境）时，才补充扫描 storages/mcp_connector.json，
  // 避免已迁移至官方连接器（0.3.0-rc.2）的用户被卸载残留文件里的历史重复项（如 mcp-playwright / GitHub）污染列表
  try {
    for (const [srvName, entry] of legacyMcpEntries(mainHome)) {
      if (!srvName || connectedServers.has(srvName) || disconnectedMap.has(srvName)) continue
      disconnectedMap.set(srvName, {
        server: srvName,
        groupId: `mcp:${srvName}`,
        connected: false,
        toolCount: 0,
        source: 'mcp_connector',
        configuredInMain: true,
        mainDisabled: entry?.enabled === false,
        hasConfig: Boolean(entry?.command || entry?.url),
        reason: entry?.enabled === false ? '全局已禁用（可在本空间单独直连）' : '全局未接入',
      })
    }
  } catch {
    // 忽略扫描异常
  }

  const servers = [
    ...[...connectedServers.values()].sort((a, b) => a.server.localeCompare(b.server)),
    ...[...disconnectedMap.values()].sort((a, b) => a.server.localeCompare(b.server)),
  ]

  return {
    generatedAt: new Date().toISOString(),
    tools,
    servers,
  }
}

/**
 * 校验某工具在目标空间 L2 白名单中是否被允许调用。
 * 规则：
 * - 若空间记录 `allowedGroups` 为数组，须显式包含 `mcp:<server>` 或具体工具名 `tool:<name>`（或通配 `*`）；
 * - 空数组代表严格拒绝所有 MCP 工具（默认封闭白名单原则，Q5/Q18/Q38）。
 * @param {object} space 空间记录
 * @param {string} toolName 工具名
 * @returns {{ allowed: boolean, groupId: string, reason?: string }}
 */
export function checkSpaceMcpAllowance(space, toolName) {
  const parsed = parseMcpToolName(toolName)
  if (space?.isolationMode === 'isolated' || space?.archived || space?.safeMode) {
    return { allowed: false, groupId: parsed?.groupId || 'unknown', reason: '该工作空间未启用共享 MCP' }
  }
  if (!parsed) {
    return { allowed: false, groupId: 'unknown', reason: `非法 MCP 工具名: ${toolName}` }
  }
  const allowedGroups = Array.isArray(space?.allowedGroups) ? space.allowedGroups : []
  if (
    allowedGroups.includes('*')
    || allowedGroups.includes('mcp:*')
    || allowedGroups.includes(parsed.groupId)
    || allowedGroups.includes(`tool:${toolName}`)
    || allowedGroups.includes(toolName)
  ) {
    return { allowed: true, groupId: parsed.groupId }
  }
  return {
    allowed: false,
    groupId: parsed.groupId,
    reason: `工具 "${toolName}"（所属组 ${parsed.groupId}）未在工作空间 "${space?.name || space?.id}" 的 L2 白名单中授权，已被共享 MCP 代理硬拒绝。`,
  }
}

/**
 * 在主 Host 上挂载共享 MCP 代理路由。
 * @param {object} opts
 * @param {object} opts.ctx 主 Host Cordis Context
 * @param {import('./registry.js').WorkspaceRegistry} opts.registry 空间注册表
 * @param {import('./host-manager.js').SpaceHostManager} opts.hostManager 空间进程管理器
 * @param {string} [opts.prefix='/dsh-workspaces/mcp-proxy'] 路由前缀
 * @returns {() => void} 卸载函数
 */
export function mountMcpProxyServer(opts) {
  const { ctx, registry, hostManager, prefix = '/dsh-workspaces/mcp-proxy' } = opts
  const webServer = ctx?.get?.('webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    throw new Error('mcp-proxy-server: 缺少 ctx.webServer 服务')
  }

  return webServer.register({
    kind: 'prefix',
    path: prefix,
    auth: 'anonymous', // 使用每空间独立临时令牌 + 本机回环强制验签，避免跨 host cookie 难题
    handler: async (req, res) => {
      if (!isLoopbackRequest(req)) {
        return writeJson(res, 403, { ok: false, error: 'MCP 共享代理仅接受本机回环请求' })
      }

      const spaceId = String(req.headers['x-workspace-id'] || '').trim()
      const token = String(req.headers['x-workspace-token'] || '').trim()
      let url
      try { url = new URL(req.url || '/', 'http://localhost') } catch {
        return writeJson(res, 400, { ok: false, error: '无效的共享代理路径' })
      }
      const route = url.pathname.slice(prefix.length) || '/'
      const reloadSelf = url.pathname === `${prefix}/reload-self` && req.method === 'POST'
      if (!spaceId || !hostManager.verifyMcpProxyToken(spaceId, token, { reloadSelf })) {
        return writeJson(res, 401, { ok: false, error: '无效的工作空间 MCP 代理令牌' })
      }

      const space = registry.get(spaceId)
      if (!space) {
        return writeJson(res, 404, { ok: false, error: `工作空间不存在: ${spaceId}` })
      }
      if (space.isolationMode === 'isolated' || space.archived || (!reloadSelf && (space.safeMode || hostManager.instances?.get(spaceId)?.safeMode))) {
        return writeJson(res, 403, { ok: false, error: '该工作空间未启用共享服务' })
      }

      const current = () => {
        if (!hostManager.verifyMcpProxyToken(spaceId, token)) return null
        const rec = registry.get(spaceId)
        return rec && !rec.archived && !rec.safeMode && rec.isolationMode !== 'isolated' ? rec : null
      }
      try {
        if (route === '/catalog' && req.method === 'GET') {
          const catalog = collectMainMcpCatalog(ctx, registry.mainHome)
          // 标注每个服务器/工具在当前空间的三态状态
          const allowedSet = new Set(space.allowedGroups || [])
          // 连接参数可能含 Authorization 和子进程环境。跨进程目录只发布元数据。
          const serversWithState = catalog.servers.map(srv => {
            const selected = allowedSet.has('*') || allowedSet.has('mcp:*') || allowedSet.has(srv.groupId)
            const triState = !srv.connected
              ? 'disconnected'
              : (selected ? 'enabled' : 'available')
            return { ...srv, hasConfig: selected && srv.hasConfig, selected, triState }
          })
          return writeJson(res, 200, {
            ok: true,
            spaceId,
            generatedAt: catalog.generatedAt,
            servers: serversWithState,
            // Keep names for the tri-state picker, never disclose ungranted schemas or prompts.
            tools: catalog.tools.map(meta => checkSpaceMcpAllowance(space, meta.name).allowed ? meta
              : { name: meta.name, server: meta.server, groupId: meta.groupId, restricted: true }),
          })
        }

        if (route === '/call' && req.method === 'POST') {
          const body = await readBodyJson(req)
          const toolName = String(body.name || '').trim()
          const args = body.arguments && typeof body.arguments === 'object' ? body.arguments : {}
          const callId = String(body.callId || `ws-proxy-${Date.now()}`)

          // 代理层第一道物理级 L2 白名单硬拦截
          const allowance = checkSpaceMcpAllowance(current(), toolName)
          if (!allowance.allowed) {
            return writeJson(res, 403, {
              ok: false,
              code: 'TOOL_NOT_ALLOWED_IN_WORKSPACE',
              error: allowance.reason,
              groupId: allowance.groupId,
            })
          }

          const direct = readSpaceDirectMcpServers({ mainHome: registry.mainHome, spaceId })
          if (Object.hasOwn(direct, parseMcpToolName(toolName).server)) {
            return writeJson(res, 409, { ok: false, code: 'DIRECT', error: '该服务已在本空间独立直连 / Local connection takes precedence.' })
          }
          const toolsSvc = ctx.get?.('tools') || ctx.tools
          if (!toolsSvc || typeof toolsSvc.execute !== 'function') {
            return writeJson(res, 503, {
              ok: false,
              retryable: true,
              error: '主 Host tools 服务暂不可用，请稍后重试',
            })
          }

          if (!visibleDefinitions(toolsSvc).some(def => def?.name === toolName)) {
            return writeJson(res, 404, { ok: false, code: 'TOOL_MISSING', error: '当前目录没有此工具 / Tool not visible.' })
          }
          const ac = new AbortController()
          res.on('close', () => {
            if (!res.writableEnded) ac.abort()
          })

          // 走官方 standalone 模式执行，原样保留 base64 多模态块（P0-04 实锤；0.3.0-rc.1 返回 ToolBatchResult { results: [{ callId, result }] }）
          const execResults = await toolsSvc.execute({
            calls: [{ id: callId, name: toolName, arguments: args }],
            signal: ac.signal,
            agent: undefined,
          })

          if (!checkSpaceMcpAllowance(current(), toolName).allowed) return writeJson(res, 403, { ok: false, error: '空间授权已变更 / Workspace grant changed.' })
          const firstItem = Array.isArray(execResults)
            ? execResults[0]
            : (Array.isArray(execResults?.results) ? execResults.results[0] : execResults)
          const first = firstItem?.result || firstItem
          if (!first) {
            return writeJson(res, 500, { ok: false, error: `主 Host 未返回工具 "${toolName}" 的执行结果` })
          }
          if (first.isError || first.error) {
            const errText = typeof first.error === 'string'
              ? first.error
              : (first.error?.message
                || (Array.isArray(first.content) ? first.content.map((b) => b?.text || '').filter(Boolean).join('\n') : '')
                || JSON.stringify(first.value ?? first.error ?? 'MCP execution error'))
            return writeJson(res, 200, {
              ok: false,
              isError: true,
              error: errText,
              value: first.value ?? (Array.isArray(first.content) ? { content: first.content } : null),
            })
          }

          // 若工具执行结果在 content 块中而 value 为空，自动封装为 { content }，确保空间侧完整拿到返回正文
          const resolvedValue = first.value !== undefined && first.value !== null
            ? first.value
            : (Array.isArray(first.content) ? { content: first.content } : null)
          return writeJson(res, 200, {
            ok: true,
            isError: false,
            value: resolvedValue,
          })
        }

        if (reloadSelf) {
          // 允许运行中的空间通过自身令牌请求主 Host 重新生成配置并重启该空间 Host
          setImmediate(() => {
            if (hostManager.verifyMcpProxyToken(spaceId, token, { reloadSelf })) void hostManager.reload(spaceId).catch(() => {})
          })
          return writeJson(res, 200, { ok: true, reloading: true, spaceId })
        }

        if (route.startsWith('/plugin-bridge/')) {
          // 通用主 Host 插件路由透明桥接（已通过本机回环 + 空间令牌验签，供 dsh-opencode-pool 等从属模式插件读写主 Host，Q79/Q80）
          const rest = route.slice('/plugin-bridge/'.length)
          const slashIdx = rest.indexOf('/')
          const bridgeKey = (slashIdx >= 0 ? rest.slice(0, slashIdx) : rest).trim()
          const enabled = rec => Array.isArray(rec?.plugins) && (rec.plugins.includes(`dsh-${bridgeKey}`) || rec.plugins.includes(bridgeKey))
          if (!enabled(space)) {
            return writeJson(res, 403, { ok: false, error: '工作空间未启用此桥接插件' })
          }
          const subPath = slashIdx >= 0 ? rest.slice(slashIdx) : '/'
          const bridges = globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__
          const handler = bridges && typeof bridges.get === 'function' ? bridges.get(bridgeKey) : null
          if (typeof handler !== 'function') {
            return writeJson(res, 503, {
              ok: false,
              error: `主 Host 未就绪或未加载桥接插件 "${bridgeKey}"，请确认主界面已启用该插件`,
            })
          }
          const body = (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH')
            ? await readBodyJson(req)
            : {}
          if (!enabled(current())) return writeJson(res, 403, { ok: false, error: '空间授权已变更 / Workspace grant changed.' })
          const result = await handler({
            method: req.method,
            subPath,
            search: url.search || '',
            searchParams: url.searchParams,
            body,
            spaceId,
          })
          if (!enabled(current())) return writeJson(res, 403, { ok: false, error: '空间授权已变更 / Workspace grant changed.' })
          const status = Number(result?.status) || 200
          return writeJson(res, status, result?.body ?? { ok: true })
        }

        return writeJson(res, 404, { ok: false, error: 'not found', route })
      } catch {
        return writeJson(res, 500, {
          ok: false,
          retryable: false,
          error: '主 Host MCP 代理执行异常，请检查请求状态；未自动重发',
        })
      }
    },
  })
}
