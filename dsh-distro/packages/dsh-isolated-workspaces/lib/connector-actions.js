/**
 * Actual official-connector side effects for the resource center (task-64).
 *
 * This module deliberately stays below center-actions: it never calls
 * center.apply() and never persists bindings in the resource-center state.
 * It only applies the underlying local policy / official connector changes:
 *   - main desktop profile: profile-control (safe simple configs) with a
 *     top-level official disabled override fallback for configs that contain
 *     env/headers/cwd and are rejected by profile-control's write validator;
 *   - workspace web profile: generator.changeDirectMcp()/changeAppSettings();
 *   - registry allowedGroups: shared bindings map to mcp:<name>;
 *   - independent imports are transactionally owned through a small digest
 *     ledger so unbind never deletes a connector the user has since edited.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { executeProfile } from './profile-control.js'
import {
  collectMainConfiguredMcpServers,
  readSpaceDirectMcpServers,
  changeDirectMcp,
  localSettingRows,
  extractMcpServersFromPatchDocs,
} from './generator.js'
import { getYamlModule, resolveDshInstall, resolveMainProfileDir, resolveMainProfileName, resolveSpaceHome, getAnchorRequire } from './paths.js'
import { createFallbackPool, serviceReason } from './hall/services-pool.js'
import { readJsonSafe, writeJsonAtomic } from './fs-utils.js'
import { isSensitiveText } from './resource-inventory.js'

const ACTIONS = new Set(['bind', 'unbind', 'enable', 'test', 'reconnect'])
const MODES = new Set(['shared', 'scoped', 'independent'])
const INSTANCE_SCOPE = 'dsh/instance-scope'
const OFFICIAL_NAME = /^[A-Za-z0-9_-]{1,32}$/
const MAIN_ROW_ID = /^[A-Za-z0-9_.:-]{1,160}$/
const CONFIG_KEYS = new Set([
  'serverName', 'transport', 'command', 'args', 'env', 'cwd', 'url', 'headers',
  'oauth', 'toolCallTimeoutMs', 'startupTimeoutMs', 'closeTimeoutMs', 'reconnect', 'toolLoading',
])
const MAIN_SIMPLE_STDIO = new Set(['serverName', 'transport', 'command', 'args'])
const MAIN_SIMPLE_HTTP = new Set(['serverName', 'transport', 'url'])

class ConnectorError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const fail = (code, message) => { throw new ConnectorError(code, message) }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const now = () => new Date().toISOString()

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (plain(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function cloneJson(value) {
  try {
    const copy = JSON.parse(JSON.stringify(value))
    return copy
  } catch {
    fail('UNSUPPORTED_CONFIG', '连接器配置不是可序列化的普通数据 / Connector config is not plain serializable data')
  }
}

function configDigest(config) {
  return createHash('sha256').update(stableStringify(config)).digest('hex')
}

function validateEnv(env) {
  if (!plain(env) || typeof env.mainHome !== 'string' || !env.mainHome.trim() || !path.isAbsolute(env.mainHome)) {
    fail('INVALID_ARGUMENT', '缺少有效的主家目录 / Missing a valid main home')
  }
  if (!env.registry || typeof env.registry.get !== 'function' || typeof env.registry.update !== 'function') {
    fail('INVALID_ARGUMENT', '缺少工作空间注册表 / Missing workspace registry')
  }
}

function resolveRow(env, raw) {
  if (!plain(raw)) fail('INVALID_ARGUMENT', '缺少资源行 / Missing resource row')
  let fresh = null
  if (typeof raw.id === 'string' && raw.id && env.center && typeof env.center.get === 'function') {
    try {
      const got = env.center.get(raw.id, { human: true })
      if (got && got.id === raw.id) fresh = got
    } catch { /* fall back to the supplied row */ }
  }
  // Trust the live catalog row over a caller-supplied snapshot: enabled,
  // visibility, name/source, modes and bindings all come from the fresh row
  // when it exists. Only fields the catalog does not carry fall back to raw.
  const row = fresh
    ? {
        ...raw,
        ...fresh,
        kind: fresh.kind,
        name: fresh.name,
        sourceId: fresh.sourceId,
        enabled: fresh.enabled !== undefined ? fresh.enabled : raw.enabled,
        bindings: Array.isArray(fresh.bindings) ? fresh.bindings : [],
      }
    : { ...raw, bindings: Array.isArray(raw.bindings) ? raw.bindings : [] }
  if (row.kind !== 'mcp') fail('INVALID_ARGUMENT', '这里只处理 MCP 连接器 / Only MCP connectors are supported here')
  if (typeof row.name !== 'string' || !row.name.trim() || row.name.length > 128 || /[\u0000-\u001f\u007f]/.test(row.name)) {
    fail('INVALID_ARGUMENT', '连接器名称无效 / Invalid connector name')
  }
  if (row.sourceId !== 'main' && row.sourceId !== 'pool' && (typeof row.sourceId !== 'string' || !row.sourceId)) {
    fail('INVALID_ARGUMENT', '缺少资源来源 / Missing resource source')
  }
  if (!row.id) row.id = `${row.sourceId}:mcp:${encodeURIComponent(row.name)}`
  return row
}

// Main-app shared and isolated explicit shared connections are served by the
// dedicated shared consumer (task-70). The connector layer only records the
// attachment as pending connection; it must never present it as active.
function pendingSharedClient(targetId, base) {
  return {
    ...base,
    changed: base.changed === true,
    needsReload: false,
    status: 'pending',
    connected: false,
    pending: true,
    awaitingClient: 'shared-consumer',
    effect: targetId === 'main' ? 'shared-main-pending-client' : 'isolated-shared-pending-client',
    message: targetId === 'main'
      ? '共享绑定已登记，等待主端共享客户端连接；连接前不会提供工具 / Shared attachment recorded; waiting for the main-app shared client. No tools are exposed until it connects'
      : '隔离实例的共享客户端尚未连接；绑定为待连接状态，连接前不提供共享工具 / The isolated shared client is not connected yet; the attachment is pending and exposes no shared tools',
  }
}

// Scoped is a distinct tier: never report it as shared. Main and isolated
// consumers receive the tool catalog through the owner-scoped consumer path.
function pendingScopedClient(targetId, base) {
  return {
    ...base,
    changed: base.changed === true,
    needsReload: false,
    status: 'pending',
    connected: false,
    pending: true,
    awaitingClient: 'scoped-consumer',
    effect: targetId === 'main' ? 'scoped-main-pending-client' : 'scoped-isolated-pending-client',
    message: targetId === 'main'
      ? '主端 scoped 接入已登记，等待 owner 按可信绑定配置连接；握手前不提供工具 / Scoped attachment recorded; waiting for the owner to connect with the trusted binding config. No tools are exposed before verification'
      : '隔离实例的 scoped 接入已登记，等待 owner 按可信绑定配置连接；握手前不提供工具 / Scoped attachment for the isolated instance recorded; waiting for the owner handshake. No tools are exposed before verification',
  }
}

function isIsolatedTarget(target) {
  return target?.id !== 'main' && target?.record?.isolationMode === 'isolated'
}

function trustedPoolEntry(env, row) {
  if (!row || row.kind !== 'mcp' || row.sourceId !== 'pool') return null
  try {
    const entry = env.center?.internal?.getPoolEntry?.(row.id)
    if (!entry || entry.kind !== 'mcp' || !String(entry.id || '').startsWith('pool:mcp:')) return null
    return entry
  } catch { return null }
}

// sourceId/modes/raw fields supplied by a caller are not proof. The persisted
// pool entry must carry the marker written only after connector-actions' live
// SDK handshake, and both the persisted and fresh public row must advertise it.
function assertTrustedScoped(env, row) {
  const entry = trustedPoolEntry(env, row)
  const persisted = !!entry && entry.scopedProtocol === true && Array.isArray(entry.modes) && entry.modes.includes('scoped')
  const advertised = Array.isArray(row.modes) && row.modes.includes('scoped')
  if (!persisted || !advertised) {
    fail('UNSUPPORTED_MODE', '仅经真实能力握手核验的池自有 MCP 支持 scoped，请选择 shared 或 independent / Scoped requires a verified pool-owned MCP declaration; choose shared or independent')
  }
  return entry
}

function assertScopedPoolOrigin(env, row, targetId) {
  const entry = trustedPoolEntry(env, row)
  if (entry && entry.scopedProtocol === true && Array.isArray(entry.modes) && entry.modes.includes('scoped')) return entry
  // After verification is revoked, an existing scoped binding may still be
  // paused or removed. Require the host-trusted binding record to say scoped;
  // raw source/row fields cannot turn an ordinary shared row into scoped.
  let decision = null
  try { decision = env.center?.internal?.bindingDecision?.({ id: row.id, spaceId: targetId }) } catch { decision = null }
  const scopedBinding = decision?.ok === true && decision.mode === 'scoped' &&
    (decision.state === 'explicit' || decision.state === 'removed')
  if (entry && scopedBinding) return entry
  fail('UNSUPPORTED_MODE', 'scoped 只适用于已核验的池自有 MCP 接入 / Scoped teardown requires a verified pool-owned MCP attachment')
}

function assertOfficialName(name) {
  if (!OFFICIAL_NAME.test(name) || name.includes('__') || name.endsWith('_') ||
      name === 'prototype' || Object.hasOwn(Object.prototype, name)) {
    fail('UNSUPPORTED_NAME', '官方连接器名称需为 1–32 位字母、数字、- 或 _，且不能双下划线或下划线结尾 / Official connector names must be 1–32 ASCII letters, digits, - or _, without __ or a trailing _')
  }
}

function normalizeConfig(name, raw) {
  if (!plain(raw)) fail('UNSUPPORTED_CONFIG', '连接器配置格式无效 / Invalid connector config')
  for (const key of Object.keys(raw)) {
    if (key === 'disabled' || key === 'enabled') continue
    if (!CONFIG_KEYS.has(key)) {
      fail('UNSUPPORTED_CONFIG', '连接器配置含不支持的字段，未复制或改写 / Connector config contains unsupported fields; nothing was copied or rewritten')
    }
  }
  if (raw.serverName !== undefined && raw.serverName !== name) {
    fail('UNSUPPORTED_CONFIG', '配置中的 serverName 与资源名不一致 / Config serverName does not match the resource name')
  }
  const copy = cloneJson(raw)
  const transport = copy.transport ?? (copy.url ? 'streamable-http' : 'stdio')
  if (!['stdio', 'streamable-http', 'http'].includes(transport)) {
    fail('UNSUPPORTED_CONFIG', '不支持的 MCP transport / Unsupported MCP transport')
  }
  const out = { serverName: name, transport }
  if (transport === 'stdio') {
    if (typeof copy.command !== 'string' || !copy.command.trim() || /[\u0000\r\n]/.test(copy.command)) {
      fail('UNSUPPORTED_CONFIG', 'stdio 连接器缺少有效 command / stdio connector has no valid command')
    }
    if (copy.args !== undefined) {
      if (!Array.isArray(copy.args) || copy.args.length > 128 || copy.args.some(item => typeof item !== 'string' || /[\u0000\r\n]/.test(item))) {
        fail('UNSUPPORTED_CONFIG', 'args 必须是字符串数组 / args must be a string array')
      }
      out.args = [...copy.args]
    }
    out.command = copy.command
  } else {
    if (typeof copy.url !== 'string' || !copy.url.trim() || /[\u0000\r\n]/.test(copy.url)) {
      fail('UNSUPPORTED_CONFIG', 'HTTP 连接器缺少有效 url / HTTP connector has no valid url')
    }
    let parsed
    try { parsed = new URL(copy.url) } catch { fail('UNSUPPORTED_CONFIG', 'HTTP 连接器 url 无效 / Invalid HTTP connector url') }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      fail('UNSUPPORTED_CONFIG', 'HTTP 连接器只支持不含嵌入凭据的 http(s) 地址 / HTTP connector requires an http(s) URL without embedded credentials')
    }
    out.url = copy.url
    if (copy.command !== undefined) out.command = copy.command
    if (copy.args !== undefined) {
      if (!Array.isArray(copy.args) || copy.args.some(item => typeof item !== 'string')) {
        fail('UNSUPPORTED_CONFIG', 'args 必须是字符串数组 / args must be a string array')
      }
      out.args = [...copy.args]
    }
  }
  if (copy.env !== undefined) {
    if (!plain(copy.env) || Object.values(copy.env).some(value => typeof value !== 'string')) {
      fail('UNSUPPORTED_CONFIG', 'env 必须是字符串映射 / env must map names to strings')
    }
    out.env = cloneJson(copy.env)
  }
  if (copy.headers !== undefined) {
    if (!plain(copy.headers) || Object.values(copy.headers).some(value => typeof value !== 'string')) {
      fail('UNSUPPORTED_CONFIG', 'headers 必须是字符串映射 / headers must map names to strings')
    }
    out.headers = cloneJson(copy.headers)
  }
  if (copy.cwd !== undefined) {
    if (typeof copy.cwd !== 'string' || !copy.cwd.trim() || /[\u0000\r\n]/.test(copy.cwd)) {
      fail('UNSUPPORTED_CONFIG', 'cwd 无效 / Invalid cwd')
    }
    out.cwd = copy.cwd
  }
  if (copy.oauth !== undefined) {
    if (!plain(copy.oauth) && typeof copy.oauth !== 'boolean') fail('UNSUPPORTED_CONFIG', 'oauth 无效 / Invalid oauth')
    out.oauth = cloneJson(copy.oauth)
  }
  for (const key of ['toolCallTimeoutMs', 'startupTimeoutMs', 'closeTimeoutMs']) {
    if (copy[key] !== undefined) {
      if (!Number.isFinite(copy[key]) || copy[key] <= 0) fail('UNSUPPORTED_CONFIG', `${key} 无效 / Invalid ${key}`)
      out[key] = copy[key]
    }
  }
  for (const key of ['reconnect', 'toolLoading']) {
    if (copy[key] !== undefined) {
      if (!['string', 'boolean'].includes(typeof copy[key]) && !plain(copy[key])) fail('UNSUPPORTED_CONFIG', `${key} 无效 / Invalid ${key}`)
      out[key] = cloneJson(copy[key])
    }
  }
  try {
    if (Buffer.byteLength(JSON.stringify(out)) > 128 * 1024) fail('UNSUPPORTED_CONFIG', '连接器配置过大 / Connector config too large')
  } catch (error) {
    if (error instanceof ConnectorError) throw error
    fail('UNSUPPORTED_CONFIG', '连接器配置无法序列化 / Connector config could not be serialized')
  }
  return out
}

function canonicalMainConfig(name, raw) {
  const normalized = normalizeConfig(name, raw)
  const transport = normalized.transport === 'http' ? 'streamable-http' : normalized.transport
  const allowed = transport === 'stdio' ? MAIN_SIMPLE_STDIO : MAIN_SIMPLE_HTTP
  for (const key of Object.keys(normalized)) {
    if (!allowed.has(key)) {
      fail('UNSUPPORTED_CONFIG', '主端官方连接器写入不接受 env、headers、cwd、oauth 或超时扩展；请在主端官方页面单独配置，未复制任何字段 / Main desktop connector writes do not accept env, headers, cwd, oauth or timeout extras; configure them in the official desktop page. Nothing was copied')
    }
  }
  const out = { serverName: name, transport }
  if (transport === 'stdio') {
    out.command = normalized.command
    if (normalized.args !== undefined) out.args = [...normalized.args]
  } else {
    out.url = normalized.url
  }
  return out
}

function normalizedExisting(name, raw) {
  try { return normalizeConfig(name, raw) } catch { return null }
}

function sameConfig(a, b) {
  return !!a && !!b && stableStringify(a) === stableStringify(b)
}

function stripDisabled(raw) {
  const copy = { ...raw }
  delete copy.disabled
  delete copy.enabled
  return copy
}

function anchorOf(env) {
  const installAnchor = env.installAnchor ?? null
  try { return resolveDshInstall({ installAnchor, ctx: env.ctx }).installAnchor || installAnchor } catch { return installAnchor }
}

function yamlOf(env) {
  let anchor = env.installAnchor ?? null
  try { anchor = resolveDshInstall({ installAnchor: anchor, ctx: env.ctx }).installAnchor || anchor } catch { /* own yaml fallback */ }
  const yaml = getYamlModule(anchor)
  if (!yaml) fail('UNAVAILABLE', '本机没有可用的 YAML 读写器 / No YAML module is available')
  return yaml
}

function mainRows(env, forSharing = false) {
  let rows
  try {
    rows = collectMainConfiguredMcpServers(env.mainHome, env.installAnchor ?? null, { forSharing })
  } catch {
    fail('UNAVAILABLE', '主端官方连接器配置不可读 / Main desktop connector config is unreadable')
  }
  if (!Array.isArray(rows)) fail('UNAVAILABLE', '主端官方连接器配置不可读 / Main desktop connector config is unreadable')
  return rows
}

function findMainRow(env, name, forSharing = false) {
  const rows = mainRows(env, forSharing)
  const exact = rows.filter(item => item.server === name)
  const matches = exact.length ? exact : rows.filter(item => String(item.server).toLowerCase() === name.toLowerCase())
  if (matches.length > 1) fail('CONFLICT', '主端存在多个同名连接器，无法安全判定 / Duplicate main connectors; refusing to guess')
  return matches[0] || null
}

function readSpaceRows(env, spaceId) {
  try {
    return readSpaceDirectMcpServers({
      mainHome: env.mainHome,
      spaceId,
      installAnchor: env.installAnchor ?? null,
      includeDisabled: true,
    })
  } catch {
    fail('UNAVAILABLE', '空间官方连接器配置不可读 / Workspace connector config is unreadable')
  }
}

function findSpaceRow(env, spaceId, name) {
  const rows = readSpaceRows(env, spaceId)
  const exact = Object.keys(rows).filter(key => key === name)
  const matches = exact.length ? exact : Object.keys(rows).filter(key => key.toLowerCase() === name.toLowerCase())
  if (matches.length > 1) fail('CONFLICT', '目标空间存在多个同名连接器 / Duplicate workspace connectors')
  return matches.length ? { key: matches[0], item: rows[matches[0]] } : null
}

function assertSpaceProfile(env, spaceId) {
  const spaceHome = resolveSpaceHome(env.mainHome, spaceId)
  const file = path.join(spaceHome, 'profiles', 'web', 'cordis.patch.yml')
  let st
  try { st = fs.lstatSync(file, { throwIfNoEntry: false }) } catch { fail('UNAVAILABLE', '目标空间官方配置不可读 / Target workspace official config is unreadable') }
  if (!st || !st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
    fail('UNAVAILABLE', '目标空间官方配置不是独立普通文件 / Target workspace official config is not a regular independent file')
  }
}

function runSpaceChange(env, spaceId, name, config, { keepDisabled = false } = {}) {
  assertSpaceProfile(env, spaceId)
  const yaml = yamlOf(env)
  try {
    return changeDirectMcp({
      mainHome: env.mainHome,
      spaceId,
      name,
      yaml,
      config,
      ...(keepDisabled ? { keepDisabled: true } : {}),
    })
  } catch {
    fail('UNAVAILABLE', '空间官方连接器写入失败或配置已变化 / Workspace connector write failed or changed concurrently')
  }
}

function writeSpaceRow(env, spaceId, name, config) {
  runSpaceChange(env, spaceId, name, config)
  const found = findSpaceRow(env, spaceId, name)
  if (!found || found.item.disabled === true) fail('UNAVAILABLE', '空间官方连接器写入后未生效 / Workspace connector write was not effective')
  const normalized = normalizedExisting(name, stripDisabled(found.item))
  if (!sameConfig(normalized, config)) fail('UNAVAILABLE', '空间官方连接器写入后配置不一致 / Workspace connector config differs after write')
  return true
}

function disableSpaceRow(env, spaceId, name) {
  const found = findSpaceRow(env, spaceId, name)
  if (!found) fail('NOT_FOUND', '目标空间没有该官方连接器 / Official connector not found in target workspace')
  if (found.item.disabled === true) return false
  runSpaceChange(env, spaceId, name, undefined, { keepDisabled: true })
  const after = findSpaceRow(env, spaceId, name)
  if (!after || after.item.disabled !== true) fail('UNAVAILABLE', '空间官方连接器未能停用 / Workspace connector could not be disabled')
  return true
}

function enableSpaceRow(env, spaceId, name) {
  const found = findSpaceRow(env, spaceId, name)
  if (!found) fail('NOT_FOUND', '目标空间没有该官方连接器 / Official connector not found in target workspace')
  if (found.item.disabled !== true) return false
  const config = normalizeConfig(name, stripDisabled(found.item))
  writeSpaceRow(env, spaceId, name, config)
  return true
}

function removeSpaceRow(env, spaceId, name) {
  const found = findSpaceRow(env, spaceId, name)
  if (!found) return false
  runSpaceChange(env, spaceId, name, undefined)
  if (findSpaceRow(env, spaceId, name)) fail('UNAVAILABLE', '空间官方连接器未能移除 / Workspace connector could not be removed')
  return true
}

async function runMainProfile(env, profile) {
  let result
  try {
    result = await executeProfile(
      { mainHome: env.mainHome, installAnchor: env.installAnchor ?? null, ctx: env.ctx },
      { action: 'main_profile', spaceId: 'main', profile },
      null,
      async () => true,
    )
  } catch {
    fail('UNAVAILABLE', '主端官方连接器操作失败 / Main desktop connector operation failed')
  }
  if (!result?.ok) {
    const message = typeof result?.error === 'string' ? result.error : ''
    const safe = message && message.length <= 260 && !/[\r\n]|[A-Za-z]:\\|Bearer |https?:\/\//i.test(message) ? message : '主端官方连接器操作失败 / Main desktop connector operation failed'
    const code = /不支持|格式|参数|无效|Invalid|Unsupported/i.test(message) ? 'UNSUPPORTED_CONFIG' : 'UNAVAILABLE'
    fail(code, safe)
  }
  let data
  try { data = JSON.parse(result.data) } catch { fail('UNAVAILABLE', '主端官方连接器未返回有效回执 / Main desktop connector returned no valid receipt') }
  if (!data || data.ok !== true) fail('UNAVAILABLE', '主端官方连接器操作未生效 / Main desktop connector operation did not take effect')
  return data
}

function mainStorageGuard(env) {
  const root = path.resolve(env.mainHome)
  const profiles = path.join(root, 'profiles')
  const desktop = path.join(profiles, resolveMainProfileName(root))
  for (const dir of [root, profiles, desktop]) {
    let st
    try { st = fs.lstatSync(dir) } catch { fail('UNAVAILABLE', '主端档案目录不可用 / Desktop profile directory unavailable') }
    if (!st.isDirectory() || st.isSymbolicLink()) fail('UNAVAILABLE', '主端档案目录不是真实目录 / Desktop profile directory is not a physical directory')
    try { if (path.relative(dir, fs.realpathSync.native(dir))) fail('UNAVAILABLE', '主端档案目录发生重定向 / Desktop profile directory is redirected') } catch (error) {
      if (error instanceof ConnectorError) throw error
      fail('UNAVAILABLE', '主端档案目录不可读 / Desktop profile directory unreadable')
    }
  }
  return path.join(desktop, 'cordis.patch.yml')
}

function withMainLock(env, work) {
  const dir = resolveMainProfileDir(env.mainHome)
  const lock = path.join(dir, '.main-profile.lock')
  const wait = new Int32Array(new SharedArrayBuffer(4))
  let held = false
  for (let i = 0; i < 100; i++) {
    try { fs.mkdirSync(lock, { mode: 0o700 }); held = true; break } catch (error) {
      if (error.code !== 'EEXIST') fail('UNAVAILABLE', '主端官方连接器锁不可用 / Desktop connector lock unavailable')
      Atomics.wait(wait, 0, 0, 20)
    }
  }
  if (!held) fail('UNAVAILABLE', '主端官方配置正在写入 / Desktop connectors are busy')
  try { return work() } finally { try { fs.rmdirSync(lock) } catch {} }
}

function replaceMainText(env, file, beforeText, afterText) {
  const dir = path.dirname(file)
  const tmp = path.join(dir, `.connector-${randomUUID()}.tmp`)
  const backup = path.join(dir, `cordis.patch.yml.${randomUUID()}.bak`)
  let tmpMade = false
  try {
    if (beforeText !== null) {
      fs.writeFileSync(backup, beforeText, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    }
    fs.writeFileSync(tmp, afterText, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    tmpMade = true
    if (fs.readFileSync(tmp, 'utf8') !== afterText) throw new Error('tmp verify')
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    if (current !== beforeText) throw new Error('concurrent')
    fs.renameSync(tmp, file)
    tmpMade = false
    if (fs.readFileSync(file, 'utf8') !== afterText) throw new Error('verify')
  } catch {
    if (tmpMade) { try { fs.unlinkSync(tmp) } catch {} }
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') !== beforeText) {
      try {
        const rollback = path.join(dir, `.connector-${randomUUID()}.rollback`)
        fs.writeFileSync(rollback, beforeText ?? '', { encoding: 'utf8', flag: 'wx', mode: 0o600 })
        fs.renameSync(rollback, file)
      } catch {}
    }
    fail('UNAVAILABLE', '主端官方连接器写入失败或已变化 / Desktop connector write failed or changed concurrently')
  }
}

/**
 * profile-control intentionally accepts only credential-free, extra-field-free
 * rows. Real desktop profiles often contain env/cwd/headers. The official
 * patch format resolves the last top-level `disabled` override for an id, so a
 * single appended override toggles those rows without touching their config.
 */
function toggleMainOverride(env, name, enabled) {
  const file = mainStorageGuard(env)
  const yaml = yamlOf(env)
  return withMainLock(env, () => {
    let text
    try { text = fs.readFileSync(file, 'utf8') } catch { fail('UNAVAILABLE', '主端官方配置不可读 / Desktop connector config unreadable') }
    let parsed
    try {
      parsed = localSettingRows(text, yaml)
      const map = extractMcpServersFromPatchDocs(parsed.doc.toJS(), false)
      const item = map.get(name) || [...map.values()].find(row => row.server.toLowerCase() === name.toLowerCase())
      if (!item) fail('NOT_FOUND', '主端没有该官方连接器 / Desktop connector not found')
      const currentlyEnabled = item.disabled !== true
      if (currentlyEnabled === enabled) return { changed: false }
      const rowId = String(item.id || '')
      if (!MAIN_ROW_ID.test(rowId)) fail('UNAVAILABLE', '主端连接器行标识不安全 / Unsafe desktop connector row id')
      const eol = text.includes('\r\n') ? '\r\n' : '\n'
      let after = text
      if (after && !after.endsWith('\n') && !after.endsWith('\r')) after += eol
      after += `- id: ${rowId}${eol}  disabled: ${enabled ? 'false' : 'true'}${eol}`
      replaceMainText(env, file, text, after)
      const reread = localSettingRows(fs.readFileSync(file, 'utf8'), yaml)
      const afterMap = extractMcpServersFromPatchDocs(reread.doc.toJS(), false)
      const afterItem = afterMap.get(name) || [...afterMap.values()].find(row => row.server.toLowerCase() === name.toLowerCase())
      if (!afterItem || (afterItem.disabled !== true) !== enabled) fail('UNAVAILABLE', '主端官方连接器开关未生效 / Desktop connector toggle did not take effect')
      return { changed: true }
    } catch (error) {
      if (error instanceof ConnectorError) throw error
      fail('UNAVAILABLE', '主端官方连接器解析失败，未修改 / Desktop connector config could not be parsed; not modified')
    }
  })
}

function mainRowIsSimple(row) {
  const config = normalizedExisting(row.server, row.config)
  if (!config) return false
  try { canonicalMainConfig(row.server, config); return true } catch { return false }
}

async function setMainEnabled(env, name, enabled) {
  assertOfficialName(name)
  const found = findMainRow(env, name, false)
  if (!found) fail('NOT_FOUND', '主端没有该官方连接器 / Desktop connector not found')
  if ((found.mainDisabled !== true) === enabled) return { changed: false, needsReload: false }
  if (mainRowIsSimple(found)) {
    try {
      const data = await runMainProfile(env, { kind: 'mcp', action: enabled ? 'enable' : 'disable', name })
      const after = findMainRow(env, name, false)
      if (!after || (after.mainDisabled !== true) !== enabled) fail('UNAVAILABLE', '主端官方连接器开关未生效 / Desktop connector toggle did not take effect')
      return { changed: data.changed !== false, needsReload: data.needsReload === true }
    } catch (error) {
      // Simple-looking rows can still be rejected by profile-control's strict
      // string rules (query URLs, long token-like args, etc.). Toggling only the
      // official disabled override is safe and does not rewrite their config.
      if (!(error instanceof ConnectorError) || error.code !== 'UNSUPPORTED_CONFIG') throw error
    }
  }
  const result = toggleMainOverride(env, name, enabled)
  return { changed: result.changed, needsReload: result.changed }
}

async function installMainRow(env, name, canonicalConfig) {
  const data = await runMainProfile(env, { kind: 'mcp', action: 'install', name, serverConfig: canonicalConfig })
  const after = findMainRow(env, name, false)
  if (!after || after.mainDisabled === true) fail('UNAVAILABLE', '主端官方连接器安装未生效 / Desktop connector install did not take effect')
  const normalized = normalizedExisting(name, after.config)
  if (!sameConfig(normalized, canonicalConfig)) fail('UNAVAILABLE', '主端官方连接器配置校验失败 / Desktop connector config verification failed')
  return { changed: true, needsReload: data.needsReload === true }
}

async function removeMainRow(env, name) {
  const data = await runMainProfile(env, { kind: 'mcp', action: 'remove', name })
  if (findMainRow(env, name, false)) fail('UNAVAILABLE', '主端官方连接器未能移除 / Desktop connector could not be removed')
  return { changed: data.changed !== false, needsReload: data.needsReload === true }
}

function targetRecord(env, targetId) {
  if (typeof targetId !== 'string' || !targetId) fail('INVALID_ARGUMENT', '缺少目标空间 / Missing target workspace')
  if (targetId === 'main') return { id: 'main', record: null }
  let record = null
  try { record = env.registry.get(targetId) } catch { record = null }
  if (!record) fail('NOT_FOUND', '目标空间不存在 / Target workspace not found')
  if (record.archived === true) fail('NOT_FOUND', '目标空间已归档 / Target workspace is archived')
  return { id: targetId, record }
}

function targetGroupName(name) { return `mcp:${name}` }

function activeDirectInTarget(env, targetId, name) {
  if (targetId === 'main') {
    const found = findMainRow(env, name, false)
    return !!found && found.mainDisabled !== true
  }
  const found = findSpaceRow(env, targetId, name)
  return !!found && found.item.disabled !== true
}

function otherSharedBindingNeedsGroup(env, row, targetId, name) {
  let rows = []
  try { rows = env.center?.list?.({ human: true }) || [] } catch { rows = [] }
  if (!Array.isArray(rows)) return false
  for (const other of rows) {
    if (!plain(other) || other.kind !== 'mcp' || other.id === row.id || other.sourceId === targetId) continue
    if (String(other.name).toLowerCase() !== name.toLowerCase()) continue
    for (const binding of Array.isArray(other.bindings) ? other.bindings : []) {
      if (binding && binding.spaceId === targetId && (binding.mode === 'shared' || binding.mode === 'scoped') && binding.enabled !== false) return true
    }
  }
  return false
}

function setTargetGroup(env, row, targetId, name, required) {
  if (targetId === 'main') return { changed: false, previous: null, wanted: false }
  const record = env.registry.get(targetId)
  if (!record) fail('NOT_FOUND', '目标空间不存在 / Target workspace not found')
  const current = Array.isArray(record.allowedGroups) ? [...record.allowedGroups] : []
  const group = targetGroupName(name)
  const has = current.includes(group)
  let wanted = required
  if (!required) wanted = activeDirectInTarget(env, targetId, name) || otherSharedBindingNeedsGroup(env, row, targetId, name)
  if (wanted === has) return { changed: false, previous: current, wanted }
  const next = wanted ? [...current, group] : current.filter(item => item !== group)
  try {
    env.registry.update(targetId, { allowedGroups: next })
  } catch {
    fail('UNAVAILABLE', '目标空间工具白名单更新失败 / Target workspace tool allowlist update failed')
  }
  let after = null
  try { after = env.registry.get(targetId) } catch {}
  if (after && Array.isArray(after.allowedGroups) && after.allowedGroups.includes(group) !== wanted) {
    fail('UNAVAILABLE', '目标空间工具白名单未生效 / Target workspace tool allowlist update was not effective')
  }
  return { changed: true, previous: current, wanted }
}

function restoreTargetGroup(env, targetId, previous) {
  if (targetId === 'main' || !Array.isArray(previous)) return
  try { env.registry.update(targetId, { allowedGroups: [...previous] }) } catch { /* best effort during compensation */ }
}

function manifestFile(env, spaceId) {
  return path.join(resolveSpaceHome(env.mainHome, spaceId), 'profiles', 'web', 'manifest.json')
}

function detachMirrorManifest(env, spaceId, name) {
  const file = manifestFile(env, spaceId)
  let data
  try { data = readJsonSafe(file, null) } catch { return null }
  if (!plain(data)) return null
  const prior = {}
  let changed = false
  for (const key of ['managedWhitelistMcpServers', 'mirroredMainMcpServers']) {
    if (!Array.isArray(data[key])) continue
    const match = data[key].find(item => typeof item === 'string' && item.toLowerCase() === name.toLowerCase())
    if (!match) continue
    prior[key] = match
    data[key] = data[key].filter(item => item !== match)
    changed = true
  }
  if (!changed) return null
  try { writeJsonAtomic(file, data) } catch { fail('UNAVAILABLE', '目标空间配置清单更新失败 / Target workspace manifest update failed') }
  return prior
}

function restoreMirrorManifest(env, spaceId, name, prior) {
  if (!plain(prior) || !Object.keys(prior).length) return
  const file = manifestFile(env, spaceId)
  let data
  try { data = readJsonSafe(file, null) } catch { return }
  if (!plain(data)) return
  let changed = false
  for (const [key, original] of Object.entries(prior)) {
    if (typeof original !== 'string') continue
    const list = Array.isArray(data[key]) ? [...data[key]] : []
    if (!list.some(item => typeof item === 'string' && item.toLowerCase() === name.toLowerCase())) {
      list.push(original)
      data[key] = list
      changed = true
    }
  }
  if (changed) { try { writeJsonAtomic(file, data) } catch {} }
}

function ownershipFile(env) {
  return path.join(path.resolve(env.mainHome), 'plugin-data', 'dsh-isolated-workspaces', 'connector-bindings.json')
}

function readOwnership(env) {
  const data = readJsonSafe(ownershipFile(env), null)
  if (!plain(data) || data.version !== 1 || !plain(data.bindings)) return { version: 1, bindings: {} }
  return { version: 1, bindings: { ...data.bindings } }
}

function writeOwnership(env, state) {
  const file = ownershipFile(env)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeJsonAtomic(file, state)
    try { fs.chmodSync(file, 0o600) } catch {}
  } catch {
    fail('UNAVAILABLE', '独立副本归属记录无法保存 / Could not save independent-copy ownership record')
  }
}

function ownKey(row, targetId) {
  return `${String(row.id)}\u0000${targetId}`
}

function setOwnership(env, key, record) {
  const state = readOwnership(env)
  state.bindings[key] = record
  writeOwnership(env, state)
}

function deleteOwnership(env, key) {
  const state = readOwnership(env)
  if (!Object.hasOwn(state.bindings, key)) return
  delete state.bindings[key]
  writeOwnership(env, state)
}

function resolveSource(env, row) {
  const name = row.name
  if (row.sourceId === 'pool') {
    let raw = null
    try {
      const got = env.center?.internal?.mcpConfig?.({ id: row.id, name, sourceId: 'pool' })
      if (got?.ok && plain(got.config)) raw = got.config
    } catch { raw = null }
    if (!raw) {
      try {
        const entry = env.center?.internal?.getPoolEntry?.(row.id)
        const payload = plain(entry?.payload) ? entry.payload : {}
        raw = payload.mcpConfig ?? payload.serverConfig ?? payload.config ?? payload.raw ?? payload.payload?.mcpConfig ?? payload.payload?.config ?? null
      } catch { raw = null }
    }
    if (!raw) fail('NOT_FOUND', '池条目缺少可用的原始连接器配置 / Pool entry has no raw connector config')
    const cleanRaw = { ...raw }
    const poolRuntimeMeta = {}
    for (const k of ['_poolSecretEnvKeys', '_poolSecretHeaderKeys', '_poolOAuthEntryId']) {
      if (cleanRaw[k] !== undefined) {
        poolRuntimeMeta[k] = cleanRaw[k]
        delete cleanRaw[k]
      }
    }
    const config = normalizeConfig(name, cleanRaw)
    const runtimeConfig = Object.keys(poolRuntimeMeta).length ? { ...config, ...poolRuntimeMeta } : config
    return { config, runtimeConfig, disabled: row.enabled === false }
  }
  if (row.sourceId === 'main') {
    const found = findMainRow(env, name, true)
    if (!found) fail('NOT_FOUND', '主端没有该官方连接器 / Desktop connector not found')
    return { config: normalizeConfig(name, found.config), disabled: found.mainDisabled === true }
  }
  let record = null
  try { record = env.registry.get(row.sourceId) } catch { record = null }
  if (!record || record.archived === true) fail('UNAVAILABLE', '来源空间不存在或已归档 / Source workspace is missing or archived')
  const found = findSpaceRow(env, row.sourceId, name)
  if (!found) fail('NOT_FOUND', '来源空间没有该官方连接器 / Source workspace has no such official connector')
  return { config: normalizeConfig(name, stripDisabled(found.item)), disabled: found.item.disabled === true }
}

async function probeSource(env, name, config) {
  const anchor = anchorOf(env)
  const pool = createFallbackPool({ installAnchor: anchor, mainHome: env.mainHome })
  try {
    const probeConfig = {
      ...config,
      startupTimeoutMs: Math.max(100, Math.min(Number(config.startupTimeoutMs) || 8000, 12000)),
    }
    const entry = pool.acquire({ sourceId: '__connector_test__', server: name, config: probeConfig }, '__test__')
    if (!entry.ready) fail('TEST_FAILED', `连接测试失败：${serviceReason(entry.code || 'CONFIG_INVALID')}`)
    try { await entry.ready } catch { /* entry.code carries the sanitized reason */ }
    if (entry.code) fail('TEST_FAILED', `连接测试失败：${serviceReason(entry.code)}`)
    return { toolCount: entry.tools?.size || 0 }
  } finally {
    try { await pool.dispose() } catch {}
  }
}

/**
 * Real MCP SDK handshake used before a pool MCP may advertise scoped. The
 * declaration is read from the connected client's negotiated capabilities;
 * missing/malformed versions and failed connections never count as declared.
 * This function returns a structured result and always closes its probe.
 */
export async function probeScopedProtocol(env, name, rawConfig) {
  let client = null
  let transport = null
  let timeout = null
  try {
    if (!plain(env)) fail('INVALID_ARGUMENT', '缺少连接器核验环境 / Missing connector probe environment')
    const config = normalizeConfig(name, rawConfig)
    let anchor = anchorOf(env)
    if (!anchor) {
      try { anchor = resolveDshInstall({ installAnchor: env.installAnchor ?? null, ctx: env.ctx }).installAnchor } catch { anchor = null }
    }
    if (!anchor) fail('UNAVAILABLE', '未找到本机 DSH 安装锚点，无法加载 MCP SDK / DSH install anchor is unavailable for the MCP SDK')
    let sdk
    try {
      const req = createRequire(getAnchorRequire(anchor).resolve('@deepseek-ai/dsh-mcp-client'))
      const load = spec => import(pathToFileURL(req.resolve(spec)).href)
      const [clientMod, stdioMod, subprocessMod] = await Promise.all([
        load('@modelcontextprotocol/client'), load('@modelcontextprotocol/client/stdio'), load('@deepseek-ai/dsh-subprocess'),
      ])
      sdk = { ...clientMod.default, ...clientMod, ...stdioMod.default, ...stdioMod, ...subprocessMod.default, ...subprocessMod }
      for (const key of ['Client', 'StdioClientTransport', 'StreamableHTTPClientTransport', 'scrubbedParentEnv']) {
        if (typeof sdk[key] !== 'function') throw new Error('sdk shape')
      }
    } catch {
      fail('UNAVAILABLE', '未找到兼容的 MCP SDK，无法核验 scoped 声明 / Compatible MCP SDK is unavailable for scoped verification')
    }
    const ms = Math.max(100, Math.min(Number(config.startupTimeoutMs) || 8000, 12000))
    timeout = AbortSignal.timeout(ms)
    if (config.transport === 'stdio') {
      transport = new sdk.StdioClientTransport({
        command: config.command, args: config.args || [], cwd: config.cwd || path.resolve(env.mainHome || '.'),
        env: { ...sdk.scrubbedParentEnv(), ...(config.env || {}) }, stderr: 'ignore',
      })
    } else {
      transport = new sdk.StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers, redirect: 'error' },
        fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
      })
    }
    client = new sdk.Client({ name: 'dsh-workspace-scope-probe', version: '1' })
    await client.connect(transport, { signal: timeout })
    const capabilities = client.getServerCapabilities()
    const declared = capabilities?.experimental?.[INSTANCE_SCOPE]?.version === 1
    if (!declared) {
      return {
        ok: false, declared: false, code: 'SCOPED_UNSUPPORTED',
        error: '服务端未声明 dsh/instance-scope v1，不能启用 scoped；请另选 shared 或 independent / Server did not declare dsh/instance-scope v1; choose shared or independent',
      }
    }
    return { ok: true, declared: true, version: 1 }
  } catch (error) {
    if (error instanceof ConnectorError) return { ok: false, declared: false, code: error.code, error: error.message }
    return {
      ok: false, declared: false,
      code: timeout?.aborted ? 'START_TIMEOUT' : 'TEST_FAILED',
      error: '无法连接 MCP 服务核验 scoped 声明 / Could not connect to verify the scoped declaration',
    }
  } finally {
    if (client) { try { await client.close() } catch {} } else if (transport && typeof transport.close === 'function') {
      try { await transport.close() } catch {}
    }
  }
}

function validateMode(mode) {
  if (typeof mode !== 'string' || !MODES.has(mode)) fail('UNSUPPORTED_MODE', '不支持的接入档位 / Unsupported attachment mode')
  // scoped is syntactically allowed so existing bindings can be revoked; every
  // grant path additionally requires assertTrustedScoped() below.
  return mode
}

function rowDeclaresMode(row, mode) {
  if (Array.isArray(row.modes) && row.modes.length && !row.modes.includes(mode)) {
    fail('UNSUPPORTED_MODE', '该资源未声明支持所选档位 / Resource does not advertise this mode')
  }
}

function bindingFor(row, targetId) {
  return (Array.isArray(row.bindings) ? row.bindings : []).find(binding => binding && binding.spaceId === targetId) || null
}

function modeForTarget(env, row, targetId, explicit, { required = false } = {}) {
  if (explicit !== undefined) return validateMode(explicit)
  const binding = bindingFor(row, targetId)
  if (binding?.mode) return validateMode(binding.mode)
  if (targetId !== 'main') {
    if (activeDirectInTarget(env, targetId, row.name)) return 'independent'
    const record = env.registry.get(targetId)
    if (record && Array.isArray(record.allowedGroups) && record.allowedGroups.includes(targetGroupName(row.name))) return 'shared'
  }
  fail('INVALID_ARGUMENT', required ? '无法确定接入档位，请传入 mode / Cannot determine attachment mode; pass mode' : '无法确定接入档位 / Cannot determine attachment mode')
}

async function bindShared(env, row, target, name) {
  if (target.id === 'main') {
    return pendingSharedClient('main', {
      ok: true, action: 'bind', rowId: row.id, targetId: 'main', mode: 'shared', enabled: true, changed: false,
    })
  }
  if (isIsolatedTarget(target)) {
    // Explicit, confirmed sharing into an isolated workspace: only record the
    // local allowlist and report the shared client as pending connection.
    const group = setTargetGroup(env, row, target.id, name, true)
    return pendingSharedClient(target.id, {
      ok: true, action: 'bind', rowId: row.id, targetId: target.id, mode: 'shared', enabled: true, changed: group.changed,
    })
  }
  const group = setTargetGroup(env, row, target.id, name, true)
  return {
    ok: true, action: 'bind', rowId: row.id, targetId: target.id, mode: 'shared', enabled: true,
    changed: group.changed, needsReload: group.changed, effect: 'shared-allowed-groups',
  }
}

async function bindScoped(env, row, target, name) {
  // Must be a persisted, verified pool-owned MCP and still advertised as scoped
  // by the fresh catalog row; caller-supplied source/raw/modes cannot opt in.
  assertTrustedScoped(env, row)
  if (target.id === 'main') {
    return pendingScopedClient('main', {
      ok: true, action: 'bind', rowId: row.id, targetId: 'main', mode: 'scoped', enabled: true, changed: false,
    })
  }
  if (isIsolatedTarget(target)) {
    const group = setTargetGroup(env, row, target.id, name, true)
    return pendingScopedClient(target.id, {
      ok: true, action: 'bind', rowId: row.id, targetId: target.id, mode: 'scoped', enabled: true, changed: group.changed,
    })
  }
  const group = setTargetGroup(env, row, target.id, name, true)
  return {
    ok: true, action: 'bind', rowId: row.id, targetId: target.id, mode: 'scoped', enabled: true,
    changed: group.changed, needsReload: group.changed, effect: 'scoped-allowed-groups',
  }
}

async function bindIndependent(env, row, target, name, input) {
  assertOfficialName(name)
  const source = resolveSource(env, row)
  let rawDesired = input.config !== undefined ? input.config : source.config
  let strippedPoolAuth = false
  const isPoolManaged = row.sourceId === 'pool' && (row.managedBy === 'pool-install' || env.center?.internal?.getPoolEntry?.(row.id)?.managedBy === 'pool-install')
  if (input.config === undefined && isPoolManaged && plain(rawDesired)) {
    const cleaned = { ...rawDesired }
    if (cleaned.env || cleaned.headers || cleaned.oauth || cleaned._poolOAuthEntryId || cleaned._poolSecretEnvKeys || cleaned._poolSecretHeaderKeys) {
      strippedPoolAuth = true
    }
    delete cleaned.env
    delete cleaned.headers
    delete cleaned.oauth
    delete cleaned.cwd
    delete cleaned._poolSecretEnvKeys
    delete cleaned._poolSecretHeaderKeys
    delete cleaned._poolOAuthEntryId
    rawDesired = cleaned
  }
  const desired = normalizeConfig(name, rawDesired)
  // A public service grant is not permission to copy a login, working tree or
  // environment. Reject the entire definition rather than silently stripping it.
  const args = [desired.command, ...(desired.args || [])].filter(Boolean)
  if (desired.env || desired.headers || desired.cwd || desired.oauth ||
      (desired.url && (new URL(desired.url).search || new URL(desired.url).hash || isSensitiveText(decodeURIComponent(desired.url)))) ||
      args.some(s=>isSensitiveText(s.replace(/[\\/]/g,'_')) || /(?:^|[-_?&])(?:key|api[-_]?key|password|token|secret|credential|auth|cookie|bearer)(?:[=:\s_-]|$)|:\/\/[^/\s:@]+:[^/\s@]+@/i.test(s)) ||
      [desired.toolLoading,desired.reconnect].some(v=>plain(v))) {
    fail('UNSUPPORTED_CONFIG', '独立接入不复制来源环境、工作目录、认证或复杂参数；请在目标官方连接器单独配置 / Configure the target locally; source environment, working directory, credentials and complex options are not portable')
  }
  const targetId = target.id
  const key = ownKey(row, targetId)
  const ledger = readOwnership(env)
  const existingOwn = plain(ledger.bindings[key]) ? ledger.bindings[key] : null
  const digest = configDigest(desired)

  if (targetId === 'main') {
    const mainDesired = canonicalMainConfig(name, desired)
    const existing = findMainRow(env, name, false)
    if (existing) {
      if (existing.server !== name) fail('CONFLICT', '主端已有仅大小写不同的同名连接器 / Desktop already has a connector with the same name in different case')
      const current = normalizedExisting(name, existing.config)
      if (!sameConfig(current, mainDesired)) {
        fail('CONFLICT', '主端已有同名但配置不同的官方连接器，未覆盖 / Desktop already has a same-name connector with different config; not overwritten')
      }
      if (existing.mainDisabled !== true) {
        const group = { changed: false }
        return { ok: true, action: 'bind', rowId: row.id, targetId: 'main', mode: 'independent', enabled: true, changed: group.changed, needsReload: false, effect: 'main-independent-existing' }
      }
      await setMainEnabled(env, name, true)
      const record = existingOwn && existingOwn.digest === digest && existingOwn.created === false && existingOwn.priorDisabled === true
        ? existingOwn
        : { rowId: row.id, name, sourceId: row.sourceId, targetId: 'main', digest, created: false, priorDisabled: true, at: now() }
      try { setOwnership(env, key, record) } catch (error) {
        try { await setMainEnabled(env, name, false) } catch {}
        throw error
      }
      return { ok: true, action: 'bind', rowId: row.id, targetId: 'main', mode: 'independent', enabled: true, changed: true, needsReload: true, effect: 'main-independent-enabled-existing' }
    }
    if (existingOwn) fail('CONFLICT', '独立副本归属记录与主端实际连接器不一致 / Ownership ledger does not match the desktop connector')
    const installed = await installMainRow(env, name, mainDesired)
    const record = { rowId: row.id, name, sourceId: row.sourceId, targetId: 'main', digest, created: true, at: now() }
    try { setOwnership(env, key, record) } catch (error) {
      try { await removeMainRow(env, name) } catch {}
      throw error
    }
    return { ok: true, action: 'bind', rowId: row.id, targetId: 'main', mode: 'independent', enabled: true, changed: true, needsReload: installed.needsReload !== false, effect: 'main-independent-imported' }
  }

  assertSpaceProfile(env, targetId)
  const existing = findSpaceRow(env, targetId, name)
  let created = false
  let priorDisabled = false
  let priorMirror = null
  let changedOfficial = false
  if (existing) {
    if (existing.key !== name) fail('CONFLICT', '目标空间已有仅大小写不同的同名连接器 / Target already has a same-name connector in different case')
    const current = normalizedExisting(name, stripDisabled(existing.item))
    if (!sameConfig(current, desired)) {
      fail('CONFLICT', '目标空间已有同名但配置不同的官方连接器，未覆盖 / Target already has a same-name connector with different config; not overwritten')
    }
    if (existingOwn) {
      if (existingOwn.digest !== digest || !sameConfig(current, desired)) fail('CONFLICT', '独立副本已被修改，不能按原记录重新绑定 / Independent copy was modified; refusing to rebind')
      if (existing.item.disabled === true) {
        enableSpaceRow(env, targetId, name)
        changedOfficial = true
      }
    } else if (existing.item.disabled === true) {
      enableSpaceRow(env, targetId, name)
      priorDisabled = true
      changedOfficial = true
    }
  } else {
    if (existingOwn) fail('CONFLICT', '独立副本归属记录与目标实际连接器不一致 / Ownership ledger does not match target connector')
    writeSpaceRow(env, targetId, name, desired)
    created = true
    changedOfficial = true
  }

  let manifestTouched = false
  let groupChange = null
  try {
    if (!existingOwn) priorMirror = detachMirrorManifest(env, targetId, name)
    if (priorMirror) manifestTouched = true
    groupChange = setTargetGroup(env, row, targetId, name, true)
    let record = existingOwn
    if (!record) {
      record = {
        rowId: row.id, name, sourceId: row.sourceId, targetId, digest,
        created, priorDisabled: created ? false : priorDisabled,
        ...(priorMirror ? { priorMirror } : {}),
        at: now(),
      }
      setOwnership(env, key, record)
    } else if (created || priorMirror) {
      record = { ...record, ...(priorMirror ? { priorMirror } : {}) }
      setOwnership(env, key, record)
    }
  } catch (error) {
    if (groupChange?.changed) restoreTargetGroup(env, targetId, groupChange.previous)
    if (manifestTouched) restoreMirrorManifest(env, targetId, name, priorMirror)
    if (changedOfficial) {
      try {
        if (created) removeSpaceRow(env, targetId, name)
        else if (priorDisabled || existing?.item.disabled === true) disableSpaceRow(env, targetId, name)
      } catch {}
    }
    throw error
  }

  const totalChanged = changedOfficial || !!groupChange?.changed || !!priorMirror
  return {
    ok: true, action: 'bind', rowId: row.id, targetId, mode: 'independent', enabled: true,
    changed: totalChanged, needsReload: totalChanged,
    effect: created ? 'space-independent-imported' : (changedOfficial ? 'space-independent-enabled-existing' : 'space-independent-already-active'),
  }
}

async function unbindShared(env, row, target, name, mode) {
  if (target.id === 'main') {
    return { ok: true, action: 'unbind', rowId: row.id, targetId: 'main', mode, changed: false, needsReload: false, status: 'idle', connected: false, pending: false, effect: 'shared-main-pending-client', message: '主端共享客户端未曾连接，只移除了绑定登记 / The main-app shared client was not connected; only the attachment record was removed' }
  }
  if (isIsolatedTarget(target)) {
    const group = setTargetGroup(env, row, target.id, name, false)
    return { ok: true, action: 'unbind', rowId: row.id, targetId: target.id, mode, changed: group.changed, needsReload: false, status: 'idle', connected: false, pending: false, effect: 'isolated-shared-pending-client', message: '隔离实例的共享绑定已移除；共享客户端未连接 / The isolated shared attachment was removed; its shared client was not connected' }
  }
  const group = setTargetGroup(env, row, target.id, name, false)
  return {
    ok: true, action: 'unbind', rowId: row.id, targetId: target.id, mode, changed: group.changed,
    needsReload: group.changed, effect: 'shared-allowed-groups',
  }
}

async function unbindScoped(env, row, target, name) {
  assertScopedPoolOrigin(env, row, target.id)
  if (target.id === 'main') {
    return { ok: true, action: 'unbind', rowId: row.id, targetId: 'main', mode: 'scoped', changed: false, needsReload: false, status: 'idle', connected: false, pending: false, effect: 'scoped-main-pending-client', message: '主端 scoped 接入登记已移除；仅移除了绑定记录 / Scoped attachment record removed; no tools are exposed after removal' }
  }
  if (isIsolatedTarget(target)) {
    const group = setTargetGroup(env, row, target.id, name, false)
    return { ok: true, action: 'unbind', rowId: row.id, targetId: target.id, mode: 'scoped', changed: group.changed, needsReload: false, status: 'idle', connected: false, pending: false, effect: 'scoped-isolated-pending-client', message: '隔离实例的 scoped 绑定已移除；不再授予该接入 / The isolated scoped attachment was revoked' }
  }
  const group = setTargetGroup(env, row, target.id, name, false)
  return {
    ok: true, action: 'unbind', rowId: row.id, targetId: target.id, mode: 'scoped', changed: group.changed,
    needsReload: group.changed, effect: 'scoped-allowed-groups',
  }
}

function targetExistingNormalized(env, targetId, name) {
  if (targetId === 'main') {
    const found = findMainRow(env, name, false)
    if (!found) return { exists: false, enabled: false, config: null }
    return { exists: true, enabled: found.mainDisabled !== true, config: normalizedExisting(name, found.config) }
  }
  const found = findSpaceRow(env, targetId, name)
  if (!found) return { exists: false, enabled: false, config: null }
  return { exists: true, enabled: found.item.disabled !== true, config: normalizedExisting(name, stripDisabled(found.item)) }
}

async function unbindIndependent(env, row, target, name, mode) {
  assertOfficialName(name)
  const targetId = target.id
  const key = ownKey(row, targetId)
  const state = readOwnership(env)
  const own = plain(state.bindings[key]) ? state.bindings[key] : null
  const existing = targetExistingNormalized(env, targetId, name)
  let changed = false
  let preserved = false
  let handledOwn = false
  let restoreManifestAfter = false
  let effect = 'independent-not-owned'
  let undo = null

  if (own && existing.exists) {
    const currentDigest = existing.config ? configDigest(existing.config) : null
    if (currentDigest === own.digest) {
      if (own.created === true) {
        if (targetId === 'main') {
          await removeMainRow(env, name)
          changed = true
          effect = 'main-independent-removed'
          undo = async () => { await installMainRow(env, name, canonicalMainConfig(name, existing.config)) }
        } else {
          removeSpaceRow(env, targetId, name)
          changed = true
          effect = 'space-independent-removed'
          const restoreCfg = existing.config
          undo = () => {
            writeSpaceRow(env, targetId, name, restoreCfg)
          }
        }
      } else if (own.priorDisabled === true) {
        if (targetId === 'main') {
          await setMainEnabled(env, name, false)
          changed = existing.enabled
          effect = 'main-independent-restored-disabled'
          undo = async () => { await setMainEnabled(env, name, true) }
        } else {
          changed = disableSpaceRow(env, targetId, name)
          effect = 'space-independent-restored-disabled'
          undo = () => { enableSpaceRow(env, targetId, name) }
        }
      }
      handledOwn = true
      if (targetId !== 'main' && (own.created === true || own.priorDisabled === true)) restoreManifestAfter = true
    } else {
      preserved = true
      effect = 'independent-modified-preserved'
      handledOwn = true
    }
  } else {
    if (existing.exists && !own) {
      preserved = true
      effect = 'independent-local-preserved'
    }
    if (own) handledOwn = true
  }

  let group = null
  if (targetId !== 'main') {
    try {
      group = setTargetGroup(env, row, targetId, name, false)
    } catch (error) {
      if (undo) { try { await undo() } catch {} }
      throw error
    }
  }
  if (handledOwn && own) {
    try {
      deleteOwnership(env, key)
    } catch (error) {
      if (group?.changed) restoreTargetGroup(env, targetId, group.previous)
      if (undo) { try { await undo() } catch {} }
      throw error
    }
  }
  if (restoreManifestAfter && own?.priorMirror) restoreMirrorManifest(env, targetId, name, own.priorMirror)
  changed = changed || !!group?.changed
  if (targetId === 'main' && !own) changed = false
  return {
    ok: true, action: 'unbind', rowId: row.id, targetId, mode, changed,
    needsReload: changed,
    ...(preserved ? { preserved: true } : {}),
    effect,
  }
}

async function enableScopedBinding(env, row, target, name, enabled) {
  if (enabled) assertTrustedScoped(env, row)
  else assertScopedPoolOrigin(env, row, target.id)
  const targetId = target.id
  if (targetId === 'main') {
    if (!enabled) return { ok: true, action: 'enable', rowId: row.id, targetId: 'main', mode: 'scoped', enabled: false, changed: false, needsReload: false, status: 'idle', connected: false, pending: false, effect: 'scoped-main-pending-client' }
    return pendingScopedClient('main', { ok: true, action: 'enable', rowId: row.id, targetId: 'main', mode: 'scoped', enabled: true, changed: false })
  }
  if (isIsolatedTarget(target)) {
    const group = setTargetGroup(env, row, targetId, name, enabled)
    if (!enabled) return { ok: true, action: 'enable', rowId: row.id, targetId, mode: 'scoped', enabled: false, changed: group.changed, needsReload: false, status: 'idle', connected: false, pending: false, effect: 'scoped-isolated-pending-client' }
    return pendingScopedClient(targetId, { ok: true, action: 'enable', rowId: row.id, targetId, mode: 'scoped', enabled: true, changed: group.changed })
  }
  const group = setTargetGroup(env, row, targetId, name, enabled)
  return { ok: true, action: 'enable', rowId: row.id, targetId, mode: 'scoped', enabled, changed: group.changed, needsReload: group.changed, effect: 'scoped-allowed-groups' }
}

async function enableBinding(env, row, target, name, mode, enabled) {
  const targetId = target.id
  if (mode === 'shared') {
    if (targetId === 'main') {
      if (!enabled) return { ok: true, action: 'enable', rowId: row.id, targetId: 'main', mode, enabled: false, changed: false, needsReload: false, status: 'idle', connected: false, pending: false, effect: 'shared-main-pending-client' }
      return pendingSharedClient('main', { ok: true, action: 'enable', rowId: row.id, targetId: 'main', mode, enabled: true, changed: false })
    }
    if (isIsolatedTarget(target)) {
      const group = setTargetGroup(env, row, targetId, name, enabled)
      if (!enabled) return { ok: true, action: 'enable', rowId: row.id, targetId, mode, enabled: false, changed: group.changed, needsReload: false, status: 'idle', connected: false, pending: false, effect: 'isolated-shared-pending-client' }
      return pendingSharedClient(targetId, { ok: true, action: 'enable', rowId: row.id, targetId, mode, enabled: true, changed: group.changed })
    }
    const group = setTargetGroup(env, row, targetId, name, enabled)
    return { ok: true, action: 'enable', rowId: row.id, targetId, mode, enabled, changed: group.changed, needsReload: group.changed, effect: 'shared-allowed-groups' }
  }
  if (mode === 'scoped') return await enableScopedBinding(env, row, target, name, enabled)

  assertOfficialName(name)
  const existing = targetExistingNormalized(env, targetId, name)
  if (enabled) {
    if (!existing.exists) fail('NOT_FOUND', '独立副本不存在，请重新绑定而不是启用 / Independent copy is missing; bind again instead of enabling')
    let changedOfficial = false
    let undo = null
    if (!existing.enabled) {
      if (targetId === 'main') {
        await setMainEnabled(env, name, true)
        undo = async () => { await setMainEnabled(env, name, false) }
      } else {
        enableSpaceRow(env, targetId, name)
        undo = () => { disableSpaceRow(env, targetId, name) }
      }
      changedOfficial = true
    }
    let group = { changed: false }
    if (targetId !== 'main') {
      try { group = setTargetGroup(env, row, targetId, name, true) } catch (error) {
        if (changedOfficial && undo) { try { await undo() } catch {} }
        throw error
      }
    }
    const changed = changedOfficial || !!group.changed
    return { ok: true, action: 'enable', rowId: row.id, targetId, mode, enabled: true, changed, needsReload: changed, effect: 'independent-enabled' }
  }

  if (!existing.exists) fail('NOT_FOUND', '独立副本不存在 / Independent copy is missing')
  let changedOfficial = false
  let undo = null
  if (existing.enabled) {
    if (targetId === 'main') {
      await setMainEnabled(env, name, false)
      undo = async () => { await setMainEnabled(env, name, true) }
    } else {
      disableSpaceRow(env, targetId, name)
      undo = () => { enableSpaceRow(env, targetId, name) }
    }
    changedOfficial = true
  }
  let group = { changed: false }
  if (targetId !== 'main') {
    try { group = setTargetGroup(env, row, targetId, name, false) } catch (error) {
      if (changedOfficial && undo) { try { await undo() } catch {} }
      throw error
    }
  }
  const changed = changedOfficial || !!group.changed
  return { ok: true, action: 'enable', rowId: row.id, targetId, mode, enabled: false, changed, needsReload: changed, effect: 'independent-disabled' }
}

async function sourceEnable(env, row, enabled) {
  const name = row.name
  if (row.sourceId === 'pool') {
    return {
      ok: true, action: 'enable', rowId: row.id, sourceId: 'pool', enabled, changed: false, needsReload: false,
      effect: 'pool-source-state-only',
      message: '池条目没有来源官方连接器；启停由资源中心状态维护 / Pool entries have no source official connector; state is kept by the resource center',
    }
  }
  if (row.sourceId === 'main') {
    assertOfficialName(name)
    const result = await setMainEnabled(env, name, enabled)
    return {
      ok: true, action: 'enable', rowId: row.id, sourceId: 'main', name, enabled,
      changed: result.changed, needsReload: result.needsReload, effect: 'main-official',
    }
  }

  assertOfficialName(name)
  const source = targetRecord(env, row.sourceId)
  if (source.id === 'main') fail('INVALID_ARGUMENT', '来源 ID 无效 / Invalid source id')
  const found = findSpaceRow(env, source.id, name)
  if (!found) fail('NOT_FOUND', '来源空间没有该官方连接器 / Source workspace has no such official connector')
  const wasEnabled = found.item.disabled !== true
  let changedOfficial = false
  let undoOfficial = null
  if (wasEnabled !== enabled) {
    if (enabled) {
      enableSpaceRow(env, source.id, name)
      undoOfficial = () => { disableSpaceRow(env, source.id, name) }
    } else {
      disableSpaceRow(env, source.id, name)
      undoOfficial = () => { enableSpaceRow(env, source.id, name) }
    }
    changedOfficial = true
  }
  let group = { changed: false }
  try { group = setTargetGroup(env, row, source.id, name, enabled) } catch (error) {
    if (changedOfficial && undoOfficial) { try { undoOfficial() } catch {} }
    throw error
  }
  const changed = changedOfficial || !!group.changed
  return {
    ok: true, action: 'enable', rowId: row.id, sourceId: source.id, name, enabled,
    changed, needsReload: changed, effect: 'space-official',
  }
}

async function actionTest(env, row) {
  if (row.enabled === false) fail('UNAVAILABLE', '来源当前已停用 / Source is currently disabled')
  const source = resolveSource(env, row)
  if (source.disabled) fail('UNAVAILABLE', '来源官方连接器已停用 / Source official connector is disabled')
  const probe = await probeSource(env, row.name, source.runtimeConfig || source.config)
  return {
    ok: true, action: 'test', rowId: row.id, name: row.name, connected: true,
    toolCount: probe.toolCount, changed: false, needsReload: false, effect: 'mcp-probe',
  }
}

async function actionReconnect(env, row, input) {
  if (row.enabled === false) fail('UNAVAILABLE', '来源当前已停用 / Source is currently disabled')
  const source = resolveSource(env, row)
  if (source.disabled) fail('UNAVAILABLE', '来源官方连接器已停用 / Source official connector is disabled')
  const probe = await probeSource(env, row.name, source.runtimeConfig || source.config)

  let targets = []
  if (input.targetId !== undefined && input.targetId !== null && input.targetId !== '') {
    const target = targetRecord(env, input.targetId)
    const mode = modeForTarget(env, row, target.id, input.mode)
    targets = [{ id: target.id, mode, enabled: bindingFor(row, target.id)?.enabled !== false }]
  } else {
    for (const binding of Array.isArray(row.bindings) ? row.bindings : []) {
      if (!binding || binding.enabled === false) continue
      if (typeof binding.spaceId !== 'string' || !binding.spaceId) continue
      if (!targets.some(item => item.id === binding.spaceId)) {
        targets.push({ id: binding.spaceId, mode: validateMode(binding.mode || 'shared'), enabled: true })
      }
    }
  }

  let proxyUrl = ''
  try { proxyUrl = typeof env.hostManager?.getMcpProxyUrl === 'function' ? String(env.hostManager.getMcpProxyUrl() || '') : '' } catch { proxyUrl = '' }
  const recovered = []
  const skipped = []
  const manual = []
  let changed = false
  const markManual = (targetId, reason) => {
    if (!manual.includes(targetId)) manual.push(targetId)
    skipped.push({ targetId, reason })
  }
  for (const target of targets) {
    if (target.id === 'main') {
      // Main-app shared connections belong to the main-app shared client; the
      // connector layer only reports that a manual reconnect is still needed.
      markManual('main', 'main-manual-reconnect')
      continue
    }
    let record = null
    try { record = env.registry.get(target.id) } catch {}
    if (!record || record.archived === true) {
      skipped.push({ targetId: target.id, reason: 'missing-or-archived' })
      continue
    }
    if (target.mode === 'independent') {
      const existing = targetExistingNormalized(env, target.id, row.name)
      if (!existing.exists || !existing.enabled) fail('UNAVAILABLE', '独立副本不存在或已停用，无法重连 / Independent copy is missing or disabled')
    }
    const inst = env.hostManager?.instances?.get?.(target.id)
    const live = !!inst && ['running', 'keepalive'].includes(inst.state)
    if (!live) {
      markManual(target.id, inst?.state ? `state-${inst.state}` : 'not-running')
      continue
    }
    const isolated = record.isolationMode === 'isolated' || inst?.isolationMode === 'isolated'
    if (target.mode === 'shared' && !isolated && proxyUrl && inst.mcpProxyToken) {
      // The owner service caches its recovery gates in memory, so ask the
      // authenticated local proxy to recover this server in place. This is an
      // in-process recovery route, not a business-host reload.
      if (target.enabled === false) fail('UNAVAILABLE', '该共享接入已暂停，请先启用接入再重连 / Shared attachment is paused; enable it before reconnecting')
      let response, data
      try {
        response = await fetch(`${proxyUrl.replace(/\/+$/, '')}/connector/recover`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
          headers: {
            'content-type': 'application/json',
            'x-workspace-id': target.id,
            'x-workspace-token': String(inst.mcpProxyToken),
          },
          body: JSON.stringify({ server: row.name }),
        })
        data = await response.json()
      } catch {
        fail('UNAVAILABLE', '共享连接服务不可达，未能重连 / Shared connector service is unreachable; reconnect failed')
      }
      if (!response.ok || data?.ok !== true) fail('UNAVAILABLE', '共享连接服务拒绝或未能恢复连接 / Shared connector service could not recover the connection')
      if (['online', 'takeover'].includes(data.state)) {
        if (!recovered.includes(target.id)) recovered.push(target.id)
        changed = true
        continue
      }
      markManual(target.id, `state-${typeof data.state === 'string' && data.state ? data.state : 'unknown'}`)
      continue
    }
    // Never reload a business host implicitly. A live target without an
    // in-place recovery route (independent connector, isolated shared client,
    // main shared client) or one that is not online is left for the user to
    // reconnect or reload manually.
    markManual(target.id, target.mode === 'independent' ? 'manual-reload-required' : 'manual-reconnect-or-reload-required')
  }
  const manualReloadRequired = manual.length > 0
  return {
    ok: true, action: 'reconnect', rowId: row.id, name: row.name, reachable: true,
    toolCount: probe.toolCount, reconnected: recovered, skipped, manual,
    changed, needsReload: false, pending: manualReloadRequired, autoReload: false,
    manualReloadRequired, status: recovered.length === 0 ? (manualReloadRequired ? 'manual' : 'online') : (manualReloadRequired ? 'partial' : 'online'),
    effect: 'mcp-probe-and-refresh',
    message: manualReloadRequired
      ? `来源可达，但未自动重载任何业务实例；请对 ${manual.join(', ')} 手动重连或重载 / Source reachable; no business host was reloaded automatically; manually reconnect or reload: ${manual.join(', ')}`
      : '共享连接已在运行中的目标内恢复；未重载任何业务实例 / Shared connection recovered in place; no business host was reloaded',
  }
}

/**
 * Apply only the underlying connector / local-policy side effect.
 * @returns {Promise<{ok:true, [key:string]:any}|{ok:false, code:string, error:string}>}
 */
export async function connectorAction(env, input = {}) {
  try {
    validateEnv(env)
    if (!plain(input)) fail('INVALID_ARGUMENT', '连接器操作参数无效 / Invalid connector action input')
    const action = input.action
    if (!ACTIONS.has(action)) fail('INVALID_ARGUMENT', '不支持的连接器操作 / Unsupported connector action')
    const row = resolveRow(env, input.row)
    const confirmed = input.confirmed === true
    // Preserve the caller's confirmation for the isolated-target guard.
    Object.defineProperty(row, 'confirmed', { value: confirmed, enumerable: false, configurable: true })

    // Fresh catalog visibility is authoritative: a private resource must not be
    // bound or have a binding enabled through the connector layer either.
    if (row.visibility === 'private' && action === 'bind') {
      fail('FORBIDDEN', '私有资源不能绑定给其他目标，请先公开 / Private resources cannot be bound; make it public first')
    }
    if (row.visibility === 'private' && action === 'enable' && input.targetId !== undefined) {
      fail('FORBIDDEN', '资源当前为私有，不能启用绑定，请先公开 / Resource is private; make it public before enabling a binding')
    }

    if (action === 'test') return await actionTest(env, row)
    if (action === 'reconnect') return await actionReconnect(env, row, input)

    if (action === 'enable' && (input.targetId === undefined || input.targetId === null || input.targetId === '')) {
      if (typeof input.enabled !== 'boolean') fail('INVALID_ARGUMENT', 'enabled 必须是布尔值 / enabled must be boolean')
      return await sourceEnable(env, row, input.enabled)
    }

    const target = targetRecord(env, input.targetId)
    const name = row.name

    if (action === 'bind') {
      const mode = validateMode(input.mode)
      rowDeclaresMode(row, mode)
      if (row.sourceId !== 'pool' && target.id === row.sourceId) {
        fail('CONFLICT', '资源不能接回自己的来源 / A resource cannot be attached back to its own source')
      }
      if (target.id !== 'main' && target.record?.isolationMode === 'isolated' && mode !== 'independent' && !confirmed) {
        fail('CONFIRMATION_REQUIRED', '跨隔离边界使用共享档位需要明确确认 / Sharing into an isolated workspace needs explicit confirmation')
      }
      if (mode === 'shared') return await bindShared(env, row, target, name)
      if (mode === 'scoped') return await bindScoped(env, row, target, name)
      return await bindIndependent(env, row, target, name, input)
    }

    if (action === 'unbind') {
      const mode = modeForTarget(env, row, target.id, input.mode, { required: true })
      if (mode === 'shared') return await unbindShared(env, row, target, name, mode)
      if (mode === 'scoped') return await unbindScoped(env, row, target, name)
      return await unbindIndependent(env, row, target, name, mode)
    }

    if (action === 'enable') {
      if (typeof input.enabled !== 'boolean') fail('INVALID_ARGUMENT', 'enabled 必须是布尔值 / enabled must be boolean')
      const mode = modeForTarget(env, row, target.id, input.mode, { required: true })
      return await enableBinding(env, row, target, name, mode, input.enabled)
    }

    fail('INVALID_ARGUMENT', '不支持的连接器操作 / Unsupported connector action')
  } catch (error) {
    if (error instanceof ConnectorError) {
      return { ok: false, code: error.code, error: error.message }
    }
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      error: '连接器操作未完成，请核对官方连接器与资源状态后重试 / Connector operation failed; check the official connector and resource state',
    }
  }
}

export default connectorAction
