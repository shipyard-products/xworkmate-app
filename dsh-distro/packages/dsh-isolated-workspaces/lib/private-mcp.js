/** Current-space connectors. Never import a command or change the tool gate. */
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { changeDirectMcp, extractMcpServersFromPatchDocs, legacyMcpEntries, localSettingRows, readSettingFile } from './generator.js'
import { getYamlModule, resolveDshInstall, resolveMainProfileDir, resolveSpaceHome } from './paths.js'

const plugin = '@deepseek-ai/dsh-mcp-manager/server'
const displayName = s => typeof s === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(s)
const validName = s => displayName(s) && /^[A-Za-z0-9_-]{1,32}$/.test(s) && !s.includes('__') && !s.endsWith('_') && !Object.hasOwn(Object.prototype, s) && s !== 'prototype'
const parser = env => getYamlModule(resolveDshInstall({ installAnchor: env.config?.installAnchor }).installAnchor)
class McpError extends Error {}
function fail(message = 'MCP 配置损坏、路径不安全或已变化，请检查后重试 / Invalid or changed MCP profile or unsafe path') { throw new McpError(message) }

// Read-only metadata; descriptions are derived here, never taken from commands or tool text.
function catalog(env) {
  const { mainHome } = env.policy
  const rows = new Map()
  const add = (server, cfg, mainDisabled) => {
    if (displayName(server) && !rows.has(server)) rows.set(server, { server, description: cfg?.url ? 'HTTP' : 'stdio', mainDisabled })
  }
  const desktop = resolveMainProfileDir(mainHome)
  const raw = readSettingFile(mainHome, path.join(desktop, 'cordis.patch.yml'))
  if (raw !== null) {
    const { doc } = localSettingRows(raw.toString('utf8'), parser(env))
    if (!doc.contents) fail()
    for (const item of extractMcpServersFromPatchDocs(doc.toJS(), true).values()) add(item.server, item.config, item.disabled)
  }
  const pkg = readSettingFile(mainHome, path.join(desktop, 'package.json'))
  if (!pkg || JSON.parse(pkg.toString('utf8').replace(/^\uFEFF/, '')).dsh?.profile?.bundles?.some(b => /(^|\/)dsh-mcp-connector$/.test(b))) {
    readSettingFile(mainHome, path.join(mainHome, 'storages', 'mcp_connector.json'))
    for (const [server, cfg] of legacyMcpEntries(mainHome)) add(server, cfg, cfg?.enabled === false || cfg?.disabled === true)
  }
  for (const cached of env.mcpClient?.getCatalog?.()?.servers || []) {
    const server = cached?.server
    if (!displayName(server)) continue
    const row = rows.get(server) || { server, mainDisabled: cached.mainDisabled === true }
    if (typeof cached.connected === 'boolean') row.connected = cached.connected
    if (Number.isSafeInteger(cached.toolCount) && cached.toolCount >= 0) row.toolCount = cached.toolCount
    rows.set(server, row)
  }
  return [...rows.values()].sort((a, b) => a.server.localeCompare(b.server))
}

export function mainMcpChoices(env) {
  try { return catalog(env) } catch { return [] }
}

function configuration(name, cfg) {
  const invalid = () => fail('请提供不含凭据的 command、args 或 HTTP(S) url，不支持混用或导入 / Supply credential-free command and args or an HTTP(S) URL; no imports')
  const text = s => typeof s === 'string' && s.length <= 8192 && !/[\x00-\x1f\x7f]|\$\{|dsh-workspaces:|dsh-private-mcp:/i.test(s)
  if (!cfg || typeof cfg !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(cfg))) invalid()
  const transport = cfg.transport === undefined ? (Object.hasOwn(cfg, 'url') ? 'streamable-http' : 'stdio') : cfg.transport
  if (transport === 'stdio') {
    if (Object.keys(cfg).some(k => !['transport', 'command', 'args'].includes(k)) || !text(cfg.command) || !cfg.command.trim()) invalid()
    const args = cfg.args === undefined ? [] : cfg.args
    if (!Array.isArray(args) || args.length > 128 || args.some(s => !text(s) || /(?:^|[-_ ])(?:api[-_]?key|token|password|secret|authorization)(?:$|[=: ])/i.test(s))) invalid()
    return { serverName: name, transport, command: cfg.command, args: [...args] }
  }
  if (!['streamable-http', 'http'].includes(transport) || Object.keys(cfg).some(k => !['transport', 'url'].includes(k)) || !text(cfg.url) || !/^https?:\/\//i.test(cfg.url)) invalid()
  let url
  try { url = new URL(cfg.url) } catch { invalid() }
  if (url.username || url.password || url.search || url.hash) invalid()
  return { serverName: name, transport: 'streamable-http', url: cfg.url }
}

// Bind ownership to a single dedicated insert and its actual content. No second file
// to get out of sync on rollback; edited, copied or ambiguous rows become read-only.
function inspectPatch(text, yaml, spaceId) {
  const { doc, ranges } = localSettingRows(text, yaml)
  if (!doc.contents) fail()
  const rows = doc.toJS(), refs = new Map(), owned = new Map()
  const note = (name, entry) => {
    if (!name) return
    const key = name.toLowerCase()
    refs.set(key, refs.has(key) ? null : entry)
  }
  rows.forEach((outer, i) => {
    const root = doc.contents.items[i]
    if (!outer || typeof outer !== 'object') fail()
    if (outer.id === 'mcp-manager') for (const n of Object.keys(outer.config?.servers || {})) note(n, null)
    const visit = (row, node) => {
      const id = typeof row?.id === 'string' ? row.id.trim() : ''
      const byId = /^mcp-server-/i.test(id) ? id.slice(11) : ''
      const name = row?.config?.serverName
      if (byId) note(byId, node)
      if (typeof name === 'string' && name.trim() !== byId) note(name.trim(), null)
    }
    visit(outer, null)
    if (!Array.isArray(outer.insert)) return
    const seq = root.get?.('insert', true)
    outer.insert.forEach((row, j) => {
      const node = seq?.items?.[j]
      visit(row, node)
      const name = row?.config?.serverName
      if (!node || !validName(name) || row.name !== plugin || row.id !== `mcp-server-${name}` || outer.insert.length !== 1 || Object.keys(outer).length !== 1 ||
          ranges.some(r => r.start < root.range[0] && root.range[0] < r.end)) return
      const id = node.get?.('id', true)
      if (!yaml.isScalar(id) || !id.range) return
      const digest = createHash('sha256').update(JSON.stringify(row)).digest('hex')
      const marker = `dsh-private-mcp:v1:${spaceId}:${name}:${digest}`
      owned.set(name, { node, id, marker, matches: id.comment?.trim() === marker })
    })
  })
  for (const [name, item] of owned) if (refs.get(name.toLowerCase()) !== item.node) owned.delete(name)
  return { refs, owned, servers: extractMcpServersFromPatchDocs(rows, true) }
}

// Compare the effective config as well as the ownership marker. A subsequent
// manual edit must never be removed as part of an online version switch.
export function matchesOnlineMcp(env,name,serverConfig){
  try {
    const { mainHome, spaceHome, spaceId }=env.policy
    const bytes=readSettingFile(mainHome,path.join(spaceHome,'profiles','web','cordis.patch.yml'))
    const {owned,servers}=inspectPatch(bytes.toString('utf8'),parser(env),spaceId)
    const row=owned.get(name), want=configuration(name,serverConfig)
    return !!(row?.matches && servers.has(name) && isDeepStrictEqual(row.node.get('config',true).toJSON(),want))
  }catch{return false}
}

export async function privateMcp(env, args) {
  try {
    const { mainHome, spaceHome, spaceId, safeMode } = env.policy
    if (!mainHome || !spaceHome || path.relative(resolveSpaceHome(mainHome, spaceId), spaceHome)) fail()
    const read = file => {
      const data = readSettingFile(mainHome, path.join(spaceHome, 'profiles', 'web', file))
      if (data !== null) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    }
    const yaml = parser(env)
    function inventory(text) {
      const manifest = JSON.parse((read('manifest.json') ?? '{}').replace(/^\uFEFF/, ''))
      if (!manifest || Array.isArray(manifest) || typeof manifest !== 'object' || (manifest.spaceId && manifest.spaceId !== spaceId)) fail()
      const mirrors = new Set()
      for (const k of ['managedWhitelistMcpServers', 'mirroredMainMcpServers']) {
        if (!Object.hasOwn(manifest, k)) continue
        if (!Array.isArray(manifest[k]) || manifest[k].some(x => typeof x !== 'string' || !x.trim())) fail()
        for (const name of manifest[k]) mirrors.add(name.toLowerCase())
      }
      const { servers, refs, owned } = inspectPatch(text, yaml, spaceId)
      const items = []
      for (const [name, item] of servers) {
        if (!displayName(name)) continue
        const mirrored = mirrors.has(name.toLowerCase())
        const removable = !mirrored && owned.get(name)?.matches === true
        const source = mirrored ? '主端镜像 / Main mirror' : removable ? '空间专属 / Private' : '已有直连 / Existing direct'
        const { transport } = item.config
        const known = transport === 'stdio' || transport === 'streamable-http'
        items.push({ name, mirrored, removable, ...(known ? { transport } : {}), state: safeMode || item.disabled ? 'disabled' : 'saved',
          description: `${source} · ${known ? transport : 'MCP'} · 工具组 / Tool group: mcp:${name}` })
      }
      return { items, mirrors, refs, servers }
    }
    const initial = read('cordis.patch.yml')
    if (!initial?.trim()) fail()
    const action = args.action || 'list'
    if (action === 'list') return { ok: true, items: inventory(initial).items }
    if (safeMode) fail('安全模式下直连只读 / Direct MCP is read-only in safe mode')
    if (!['install', 'remove'].includes(action) || args.replace || args.fromMain) fail('仅支持新增或撤下，不支持替换或导入 / Add or remove only; no replacement or import')
    const { name } = args
    if (!validName(name)) fail('名称限 1–32 位字母、数字、-、_，禁止双下划线或以 _ 结尾 / Use 1–32 ASCII letters, digits, - or _, no double or trailing underscores')
    const config = action === 'install' ? configuration(name, args.serverConfig) : undefined
    const key = name.toLowerCase()
    const { snapshotId } = changeDirectMcp({ mainHome, spaceId, name, yaml, config, privateEdit: {
      before(text) {
        if (text !== initial) fail()
        const local = inventory(text)
        if (!config) {
          if (!local.items.some(s => s.name === name && s.removable)) fail('仅可撤下本空间在此新增且未被修改的直连 / Only unchanged private connectors created here can be removed')
          return
        }
        if (local.mirrors.has(key) || catalog(env).some(s => s.server.toLowerCase() === key)) fail('主端已有同名服务，请使用上方镜像开关 / Already in main; use the mirror selector above')
        if (local.refs.has(key) || [...local.servers.keys()].some(s => s.toLowerCase() === key)) fail('空间已有同名服务或配置，请换名 / A local connector or row already uses this name')
      },
      after(text) {
        const next = inspectPatch(text, yaml, spaceId)
        if (!config) {
          if (next.refs.has(key) || next.servers.has(name)) fail()
          return text
        }
        const row = next.owned.get(name)
        if (!row || row.id.comment) fail()
        const end = row.id.range[1]
        const marked = `${text.slice(0, end)} # ${row.marker}${text.slice(end)}`
        if (!inspectPatch(marked, yaml, spaceId).owned.get(name)?.matches) fail()
        return marked
      },
    } })
    return { ok: true, items: inventory(read('cordis.patch.yml')).items, needsReload: true, snapshotId,
      hint: config ? `工具组 mcp:${name} 需单独放行；请手动重载空间 / Allow mcp:${name} separately; reload the space manually`
        : `未更改工具组 mcp:${name}；请手动重载空间 / Tool group mcp:${name} is unchanged; reload the space manually` }
  } catch (err) {
    if (err instanceof McpError) throw err
    fail()
  }
}
