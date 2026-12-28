/**
 * 普通空间的共享临时连接池（owner 进程内的兼容层）。
 *
 * 1.7 起连接条目的身份是 `(sourceId, server)`：主端来源、空间来源与池自有来源可以由同一池
 * 按各自来源配置建立连接，互不覆盖租约；旧调用缺省 sourceId='main'，行为与 1.6 完全一致。
 * 绝不接受 RPC 传入的命令或地址；配置只来自服务端已核对的来源。
 */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { getAnchorRequire, isValidSpaceId } from '../paths.js'
import { createPoolOAuthRuntime } from '../pool-oauth.js'
import { ensurePoolRuntimeDir } from '../pool-store.js'

const reasons = {
  SDK_UNAVAILABLE: '本机未找到兼容的 DSH MCP 客户端',
  HOST_REQUIRED: '当前连接需要主端的授权、模板解析或按需加载器',
  OAUTH_REQUIRED: '池 MCP 需要 OAuth 登录授权或授权已过期，请前往大厅资源中心授权',
  CONFIG_INVALID: '连接配置不符合本机 MCP 客户端要求',
  START_FAILED: '临时连接未建立或工具列表读取失败',
  START_TIMEOUT: '建立临时连接超时',
  CLOSED: '临时连接已断开',
  STARTING: '正在连接临时服务',
  DISABLED: '主端配置已停用',
  MISSING: '未找到可移交的主端连接配置',
  NO_TOOLS: '没有返回已授权的工具',
  // ── 1.7 资源中心绑定状态（连接器 / connectors） ──
  SOURCE_OFF: '来源已关闭，依赖者已断开；重新开启后需手动恢复',
  SOURCE_HIDDEN: '来源已隐身，直供连接暂停',
  SOURCE_GONE: '来源已移除或归档',
  SOURCE_PRIVATE: '来源资源未公开',
  SOURCE_EXITED: '来源已退出，暂无可接管配置',
  DIRECT_PAUSED: '本空间已同名直连，共享连接暂停',
  MANUAL_RECOVERY_REQUIRED: '连接已暂停，需手动恢复',
  SCOPED_UNSUPPORTED: 'MCP 服务未协商同进程实例隔离协议，或当前绑定不允许实例共享；请选择共享或独立副本',
  MODE_UNSUPPORTED: '不支持的共享档位',
  NAME_CONFLICT: '多个来源提供同名服务，已暂停提供；请在资源中心只保留一个绑定',
  BINDING_DISABLED: '绑定已停用',
  TOOL_NOT_ALLOWED: '工具未在本空间白名单中授权',
}
export function serviceFact(server, code) {
  return { server, code, reason: `${server}：${reasons[code] || reasons.START_FAILED}` }
}
export function serviceReason(code) {
  return reasons[code] || reasons.START_FAILED
}

export function poolEntryKey(sourceId, server) {
  return `${sourceId || 'main'}\u0000${server}`
}

const INSTANCE_SCOPE = 'dsh/instance-scope'
import { normalizeScopeConfig as validateScope } from '../scope-config.js'
export function normalizeScopeConfig(raw) {
  try { return {ok:true, config:validateScope(raw === undefined ? {} : raw)} }
  catch { return {ok:false} }
}

function declaresInstanceScope(client) {
  try {
    const capabilities = client?.getServerCapabilities?.()
    return capabilities?.experimental?.[INSTANCE_SCOPE]?.version === 1
  } catch {
    return false
  }
}

// scope 来自服务端可信绑定决策；这里再做边界校验和克隆，避免把可变/非标量对象交给传输层。
function normalizeCallScope(scope) {
  try {
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return null
    if (!isValidSpaceId(scope.instanceId)) return null
    const verified = normalizeScopeConfig(scope.config)
    if (!verified.ok) return null
    return { instanceId: scope.instanceId, config: verified.config }
  } catch {
    return null
  }
}

// 与 DSH 0.3.0-rc.4 dsh-mcp-client/src/tools.ts 的 publicToolName 对齐。
function publicName(server, name) {
  const full = `mcp__${server}__${name}`
  const normalized = full.replace(/[^A-Za-z0-9_-]/g, '_')
  if (normalized === full && full.length <= 64) return full
  const suffix = createHash('sha256').update(`${server}\0${name}`).digest('hex').slice(0, 12)
  return `${normalized.slice(0, 51)}_${suffix}`
}

function hasTemplateExpr(cfg) {
  const secretEnv = new Set(Array.isArray(cfg._poolSecretEnvKeys) ? cfg._poolSecretEnvKeys : [])
  const secretHdr = new Set(Array.isArray(cfg._poolSecretHeaderKeys) ? cfg._poolSecretHeaderKeys : [])
  const scrubbed = { ...cfg }
  delete scrubbed._poolSecretEnvKeys
  delete scrubbed._poolSecretHeaderKeys
  delete scrubbed._poolOAuthEntryId
  if (scrubbed.env && typeof scrubbed.env === 'object') {
    const cleanEnv = {}
    for (const [k, v] of Object.entries(scrubbed.env)) if (!secretEnv.has(k)) cleanEnv[k] = v
    scrubbed.env = cleanEnv
  }
  if (scrubbed.headers && typeof scrubbed.headers === 'object') {
    const cleanHdr = {}
    for (const [k, v] of Object.entries(scrubbed.headers)) if (!secretHdr.has(k)) cleanHdr[k] = v
    scrubbed.headers = cleanHdr
  }
  return /\$\{/.test(JSON.stringify(scrubbed))
}

function unsupported({ server, config: cfg }) {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(server) || server.includes('__') || server.endsWith('_')) return 'CONFIG_INVALID'
  const isPoolOAuth = Boolean(cfg.oauth && cfg._poolOAuthEntryId)
  if ((cfg.oauth && !isPoolOAuth) || (cfg.toolLoading && cfg.toolLoading !== 'eager') || hasTemplateExpr(cfg)) return 'HOST_REQUIRED'
  if (cfg.transport === 'stdio') {
    if (typeof cfg.command !== 'string' || !cfg.command.trim() || (cfg.cwd && !path.isAbsolute(cfg.cwd))) return 'CONFIG_INVALID'
    if (cfg.args && (!Array.isArray(cfg.args) || cfg.args.some(x => typeof x !== 'string'))) return 'CONFIG_INVALID'
    if (Object.keys(cfg.env || {}).some(k => /^DSH_/i.test(k))) return 'HOST_REQUIRED'
  } else if (cfg.transport === 'streamable-http') {
    let url
    try { url = new URL(cfg.url) } catch { return 'CONFIG_INVALID' }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return 'CONFIG_INVALID'
  } else return 'CONFIG_INVALID'
  return null
}

async function loadSdk(installAnchor) {
  const req = createRequire(getAnchorRequire(installAnchor).resolve('@deepseek-ai/dsh-mcp-client'))
  const load = spec => import(pathToFileURL(req.resolve(spec)).href)
  const [client, stdio, subprocess] = await Promise.all([
    load('@modelcontextprotocol/client'), load('@modelcontextprotocol/client/stdio'), load('@deepseek-ai/dsh-subprocess'),
  ])
  const sdk = { ...client.default, ...client, ...stdio.default, ...stdio, ...subprocess.default, ...subprocess }
  for (const key of ['Client', 'StdioClientTransport', 'StreamableHTTPClientTransport', 'scrubbedParentEnv']) {
    if (typeof sdk[key] !== 'function') throw new Error('SDK_UNAVAILABLE')
  }
  return sdk
}

export function createFallbackPool({ installAnchor, mainHome, load = loadSdk }) {
  const entries = new Map()
  const closing = new Set()
  let sdkPromise, disposed = false

  function close(entry) {
    if (entries.get(entry.key) === entry) entries.delete(entry.key)
    if (entry.abort.signal.aborted) return
    entry.abort.abort()
    if (entry.client) {
      const pending = Promise.resolve().then(() => entry.client.close()).catch(() => {}).finally(() => closing.delete(pending))
      closing.add(pending)
    }
  }

  async function connect(entry, cfg) {
    const timeout = AbortSignal.timeout(Math.max(100, Math.min(Number(cfg.startupTimeoutMs) || 10000, 30000)))
    const signal = AbortSignal.any([entry.abort.signal, timeout])
    entry.scopeDeclared = false
    try {
      let sdk
      try { sdk = await (sdkPromise ??= load(installAnchor)) } catch { sdkPromise = undefined; entry.code = 'SDK_UNAVAILABLE'; return }
      signal.throwIfAborted()
      let transport
      if (cfg.transport === 'stdio') {
        const defaultCwd = entry.sourceId === 'pool' && mainHome ? ensurePoolRuntimeDir(mainHome, entry.server) : mainHome
        transport = new sdk.StdioClientTransport({
          command: cfg.command, args: cfg.args || [], cwd: cfg.cwd || defaultCwd,
          env: { ...sdk.scrubbedParentEnv(), ...cfg.env }, stderr: 'ignore',
        })
      } else {
        const oauthRuntime = cfg.oauth && cfg._poolOAuthEntryId
          ? createPoolOAuthRuntime({
            mainHome, entryId: cfg._poolOAuthEntryId, serverUrl: cfg.url, oauthConfig: cfg.oauth, installAnchor,
          })
          : null
        transport = new sdk.StreamableHTTPClientTransport(new URL(cfg.url), {
          requestInit: { headers: cfg.headers, redirect: 'error' },
          fetch: oauthRuntime ? oauthRuntime.fetch : ((input, init) => fetch(input, { ...init, redirect: 'error' })),
          ...(oauthRuntime ? { authProvider: oauthRuntime.authProvider, onInsufficientScope: 'throw' } : {}),
        })
      }
      const client = entry.client = new sdk.Client({ name: 'dsh-workspace-owner', version: '1' })
      client.onclose = () => {
        entry.scopeDeclared = false
        if (!entry.abort.signal.aborted && (entry.code === null || entry.code === 'STARTING')) {
          entry.code = 'CLOSED'
          entry.tools.clear()
        }
      }
      await client.connect(transport, { signal })
      signal.throwIfAborted()
      if (entry.code === 'CLOSED') return
      // 每次真实新建连接都在 listTools 前重新核对服务端声明，绝不沿用发布时或旧连接的结果。
      entry.scopeDeclared = declaresInstanceScope(client)
      const response = await client.listTools(undefined, { signal, cacheMode: 'refresh' })
      signal.throwIfAborted()
      if (entry.code === 'CLOSED') return
      for (const tool of response.tools) {
        if (tool.execution?.taskSupport === 'required' || typeof tool.name !== 'string' || !tool.name) continue
        const name = publicName(entry.server, tool.name)
        if (entry.tools.has(name)) throw new Error('duplicate')
        entry.tools.set(name, { definition: tool, meta: {
          name, rawName: tool.name, server: entry.server, groupId: `mcp:${entry.server}`,
          description: tool.description || '', parameters: tool.inputSchema || { type: 'object', properties: {} },
        } })
      }
      entry.code = null
    } catch (err) {
      entry.scopeDeclared = false
      if (entry.code !== 'CLOSED') {
        entry.code = err?.code === 'OAUTH_REQUIRED' ? 'OAUTH_REQUIRED' : (timeout.aborted ? 'START_TIMEOUT' : 'START_FAILED')
      }
      entry.tools.clear()
      if (entry.client && !entry.abort.signal.aborted) {
        try { await entry.client.close() } catch {}
        entry.client = null
      }
    }
  }

  // 单个服务单航班；失败短暂冷却，其他连接不等它。每次重新读配置后检查签名。
  function acquire(row, spaceId) {
    if (disposed) throw new Error('disposed')
    const { server, config } = row
    const sourceId = typeof row.sourceId === 'string' && row.sourceId ? row.sourceId : 'main'
    const key = poolEntryKey(sourceId, server)
    const code = row.mainDisabled ? 'DISABLED' : unsupported(row)
    const signature = createHash('sha256').update(JSON.stringify(config)).digest('hex')
    let entry = entries.get(key)
    const now = Date.now()
    if (entry && (code || entry.signature !== signature || (entry.code && entry.code !== 'STARTING' && now - entry.started > 30000))) {
      close(entry)
      entry = null
    }
    if (code) return { code }
    if (!entry) {
      entry = { key, sourceId, server, signature, started: now, code: 'STARTING', abort: new AbortController(), tools: new Map(), leases: new Map(), busy: 0 }
      entries.set(key, entry)
      entry.ready = connect(entry, config)
    }
    entry.leases.set(spaceId, now)
    return entry
  }

  async function call(entry, name, args, signal, timeoutMs, scope) {
    const tool = entry.tools.get(name)?.definition
    if (!tool || entry.code || entry.abort.signal.aborted) throw new Error('unavailable')
    let verifiedScope
    if (scope !== undefined) {
      if (entry.sourceId !== 'pool' || entry.scopeDeclared !== true || !declaresInstanceScope(entry.client)) {
        throw Object.assign(new Error('instance scope is not supported by this connection'), { code: 'SCOPED_UNSUPPORTED' })
      }
      verifiedScope = normalizeCallScope(scope)
      if (!verifiedScope) throw Object.assign(new Error('invalid instance scope'), { code: 'CONFIG_INVALID' })
    }
    entry.busy++
    try {
      const request = { name: tool.name, arguments: args }
      if (verifiedScope) {
        // 只写协议保留的顶层 _meta；调用参数原样放在 arguments，不能污染/覆盖此对象。
        request._meta = {
          [INSTANCE_SCOPE]: { version: 1, instanceId: verifiedScope.instanceId, config: verifiedScope.config },
        }
      }
      return await entry.client.callTool(request, {
        signal: AbortSignal.any([signal, entry.abort.signal]), toolDefinition: tool,
        timeout: Math.max(100, Math.min(Number(timeoutMs) || 60000, 600000)),
      })
    } finally {
      entry.busy--
      if (!entry.busy && !entry.leases.size) close(entry)
    }
  }

  // keep 可以是 poolEntryKey() 的集合；为兼容旧调用，单独的 server 名只匹配 sourceId='main' 的条目。
  function release(spaceId, keep = new Set()) {
    for (const entry of entries.values()) {
      const kept = keep.has(entry.key) || (entry.sourceId === 'main' && keep.has(entry.server))
      if (!kept) entry.leases.delete(spaceId)
      if (!entry.busy && !entry.leases.size) close(entry)
    }
  }
  const sweep = setInterval(() => {
    for (const entry of entries.values()) {
      for (const [id, last] of entry.leases) if (Date.now() - last > 60000) entry.leases.delete(id)
      if (!entry.busy && !entry.leases.size) close(entry)
    }
  }, 15000)
  sweep.unref?.()
  // 主端恢复时新请求走主池；仍在执行的临时调用按原超时完成。所有者退出才强制终止它们。
  function reset({ drain = false } = {}) {
    for (const entry of entries.values()) {
      entry.leases.clear()
      if (!drain || !entry.busy) close(entry)
    }
  }
  async function dispose() {
    disposed = true
    clearInterval(sweep)
    reset()
    await Promise.allSettled([...closing])
  }
  return { acquire, call, release, reset, dispose }
}
