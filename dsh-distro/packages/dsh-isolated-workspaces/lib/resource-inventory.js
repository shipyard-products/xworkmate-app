/**
 * Read-only inventory for the resource center.
 *
 * This module only *reads* real main / normal-space / isolated-space assets and
 * projects safe metadata. Raw configuration (MCP commands, provider keys, etc.)
 * is returned separately in `rawById` for host-internal use; it must never be
 * copied into a public row.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseDocument } from 'yaml'
import { resolveMainProfileDir } from './paths.js'

export const KINDS = Object.freeze(['plugin', 'mcp', 'skill', 'tool', 'model', 'preset', 'prompt'])
export const MODE_ORDER = Object.freeze(['shared', 'scoped', 'independent'])

// Advertise only tiers this integration can honestly implement. MCP gets the
// `scoped` tier only for a verified pool-owned declaration (passed explicitly
// to normalizeModes); the default below deliberately excludes it. Skills, JS
// tools, models, presets and prompt collections still never offer scoped.
// Plugins keep their historical scoped choice (binding across an isolation
// boundary still needs explicit confirmation). Pure-file skills never pretend
// to be a process.
export const KIND_MODES = Object.freeze({
  plugin: Object.freeze(['shared', 'scoped', 'independent']),
  mcp: Object.freeze(['shared', 'independent']),
  skill: Object.freeze(['shared', 'independent']),
  tool: Object.freeze(['shared', 'independent']),
  model: Object.freeze(['shared', 'independent']),
  preset: Object.freeze(['shared', 'independent']),
  prompt: Object.freeze(['shared', 'independent']),
})

export function validKind(kind) {
  return typeof kind === 'string' && KINDS.includes(kind)
}

export function normalizeModes(kind, requested, { scopedProtocol = false } = {}) {
  let allowed = KIND_MODES[kind] || []
  if (kind === 'mcp' && scopedProtocol === true) {
    allowed = MODE_ORDER.filter(mode => mode === 'scoped' || allowed.includes(mode))
  }
  if (!Array.isArray(requested) || requested.length === 0) return [...allowed]
  const wanted = new Set(requested.filter(m => allowed.includes(m)))
  return allowed.filter(m => wanted.has(m))
}

const SENSITIVE = /(?:-----BEGIN[\w\s-]*PRIVATE KEY-----|\bbearer\s+\S|\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}|\bgh[pousr]_[A-Za-z0-9_]{8,}|\bgithub_pat_[A-Za-z0-9_]{8,}|\b(?:AKIA|ASIA)[0-9A-Z]{12,}|\bxox[baprs]-[A-Za-z0-9-]{8,}|\bAIza[0-9A-Za-z_-]{10,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|\b(?:api[-_]?key|apikey|password|passwd|pwd|secret|token|authorization|cookie|credential|access[-_]?key|secret[-_]?key)\b["'`]?\s*[:=：]\s*[^\s,;]+|:\/\/[^/\s:@]+:[^/\s@]+@|(?:^|[\s"'(\[])[A-Za-z]:[\\/][^\s]+|\\\\[^\s]+|\/(?:Users|home|root|etc|var|tmp|opt)\/[^\s]+|\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]{2,}|(?:密码|密钥|令牌|口令)\s*[:=：]\s*\S)/i

export function isSensitiveText(value) {
  return typeof value === 'string' && SENSITIVE.test(value)
}

export function sanitizeDescription(value, max = 400) {
  if (typeof value !== 'string') return ''
  let s = value
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s || SENSITIVE.test(s)) return ''
  if (s.length > max) s = s.slice(0, max).trim() + '…'
  return s
}

export function sanitizeVersion(value) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value)
  if (typeof value !== 'string') return ''
  const s = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!s || s.length > 60 || SENSITIVE.test(s)) return ''
  return s
}

function safeName(value, max = 200) {
  if (typeof value !== 'string') return ''
  const s = value.trim()
  if (!s || s.length > max || s === '.' || s === '..' || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s)) return ''
  if (s.includes('\\') || s.startsWith('/') || s.includes('..')) return ''
  if (SENSITIVE.test(s)) return ''
  return s
}

function safeVersionText(value) {
  return sanitizeVersion(value)
}

export function resourceId(sourceId, kind, name) {
  return `${sourceId}:${kind}:${encodeURIComponent(name)}`
}

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function readText(file, max = 2 * 1024 * 1024) {
  try {
    const st = stat(file)
    if (!st || !st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > max) return null
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    return text
  } catch { return null }
}

function readJson(file, max = 2 * 1024 * 1024) {
  const text = readText(file, max)
  if (text === null) return null
  try { return JSON.parse(text) } catch { return null }
}

function listDir(dir) {
  try {
    const st = stat(dir)
    if (!st || !st.isDirectory() || st.isSymbolicLink()) return []
    return fs.readdirSync(dir)
  } catch { return [] }
}

function isRealDirectory(dir) {
  const st = stat(dir)
  return !!(st && st.isDirectory() && !st.isSymbolicLink())
}

// ---------------------------------------------------------------------------
// plugins

const PLUGIN_NAME = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,99}$/i

function metaJson(file) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size > 512 * 1024) return null
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch { return null }
}

function pluginMeta(profileDir, name) {
  const parts = name.split('/')
  for (const base of ['private-plugins', 'node_modules']) {
    let dir = path.join(profileDir, base)
    for (let i = 0; i < parts.length; i++) {
      dir = path.join(dir, parts[i])
      let st
      try { st = fs.statSync(dir) } catch { break }
      if (!st.isDirectory()) break
      if (i === parts.length - 1) {
        const pkg = metaJson(path.join(dir, 'package.json'))
        if (plain(pkg) && pkg.name === name) return pkg
      }
    }
  }
  return null
}

function scanPlugins(profileDir, sourceId, { main }) {
  const pkg = readJson(path.join(profileDir, 'package.json'))
  if (!plain(pkg)) return []
  const bundles = Array.isArray(pkg.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles.filter(n => typeof n === 'string') : []
  const dependencies = plain(pkg.dependencies) ? Object.keys(pkg.dependencies) : []
  const manifest = main ? null : readJson(path.join(profileDir, 'manifest.json'))
  const managed = new Set(main ? [] : (Array.isArray(manifest?.managedBundles) ? manifest.managedBundles.filter(n => typeof n === 'string') : []))
  const privatePlugins = plain(pkg.dshPrivatePlugins) ? pkg.dshPrivatePlugins : {}
  const onlinePlugins = plain(pkg.dshOnlinePlugins) ? pkg.dshOnlinePlugins : {}
  const poolPlugins = plain(pkg.dshPoolPlugins) ? pkg.dshPoolPlugins : {}
  const names = [...new Set([...bundles, ...dependencies])]
  const rows = []
  const seen = new Set()
  for (const rawName of names) {
    const name = safeName(rawName, 120)
    if (!name || !PLUGIN_NAME.test(name) || seen.has(name)) continue
    // Infrastructure bundles are part of the runtime, not portable extensions.
    if (['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@deepseek-ai/dsh-desktop-app','dsh-isolated-workspaces','dsh-workspaces'].includes(name)) continue
    if (!main && Object.hasOwn(poolPlugins, name.toLowerCase())) continue
    if (!main && managed.has(name) && !Object.hasOwn(privatePlugins, name) && !Object.hasOwn(onlinePlugins, name)) continue
    seen.add(name)
    const meta = pluginMeta(profileDir, name)
    const description = sanitizeDescription(meta?.description, 400)
    const version = safeVersionText(meta?.version)
    rows.push({
      id: resourceId(sourceId, 'plugin', name), kind: 'plugin', name, sourceId, version,
      description, enabled: bundles.includes(name), defaultVisibility: 'public', modes: [...KIND_MODES.plugin],
    })
  }
  return rows
}

// ---------------------------------------------------------------------------
// MCP (read real cordis.patch.yml rows; never expose command/args/env/url/headers)

const MCP_ROW_PLUGIN = '@deepseek-ai/dsh-mcp-manager/server'
const LEGACY_MCP_CLIENT = '@deepseek-ai/dsh-mcp-client'

function clonePlain(value) {
  try { return JSON.parse(JSON.stringify(value)) } catch { return {} }
}

function parsePatchRows(file) {
  const text = readText(file, 8 * 1024 * 1024)
  if (!text || !text.trim()) return []
  try {
    const doc = parseDocument(text, { logLevel: 'error' })
    if (doc.errors?.length) return []
    const rows = doc.toJS({ maxAliasCount: 0 })
    return Array.isArray(rows) ? rows : []
  } catch { return [] }
}

export function extractMcpServers(rows) {
  if (!Array.isArray(rows)) return []
  const byId = new Map()
  const dict = new Map()
  let managerDisabled = false
  for (const entry of rows) {
    if (!plain(entry)) continue
    if (entry.id === 'mcp-manager' && plain(entry.config?.servers)) {
      if (entry.disabled === true || entry.enabled === false || entry.config?.enabled === false || entry.config?.disabled === true) managerDisabled = true
      for (const [name, cfg] of Object.entries(entry.config.servers)) {
        if (!plain(cfg)) continue
        const config = clonePlain(cfg)
        dict.set(name, { name, disabled: cfg.disabled === true || cfg.enabled === false, config })
      }
    }
    if (Array.isArray(entry.insert)) {
      for (const sub of entry.insert) {
        if (!plain(sub)) continue
        if (sub.name !== MCP_ROW_PLUGIN && sub.name !== LEGACY_MCP_CLIENT) continue
        const cfg = plain(sub.config) ? clonePlain(sub.config) : {}
        const rowId = String(sub.id || (cfg.serverName ? `mcp-server-${cfg.serverName}` : '')).trim()
        if (!rowId) continue
        byId.set(rowId, {
          id: rowId, config: cfg,
          disabled: sub.disabled === true || sub.enabled === false || cfg.enabled === false || cfg.disabled === true,
        })
      }
    }
    // Standalone definition row (rare, but harmless to accept).
    if (!Array.isArray(entry.insert) && typeof entry.id === 'string' && (entry.name === MCP_ROW_PLUGIN || entry.name === LEGACY_MCP_CLIENT) && plain(entry.config) && entry.config.serverName && !byId.has(entry.id)) {
      const cfg = clonePlain(entry.config)
      byId.set(entry.id, { id: entry.id, config: cfg, disabled: entry.disabled === true || entry.enabled === false || cfg.enabled === false || cfg.disabled === true })
    }
  }
  // Top-level declarations / overrides by row id.
  for (const entry of rows) {
    if (!plain(entry) || Array.isArray(entry.insert) || typeof entry.id !== 'string') continue
    if (entry.id === 'mcp-manager') continue
    const target = byId.get(entry.id)
    if (!target) continue
    if (typeof entry.disabled === 'boolean') target.disabled = entry.disabled
    if (entry.enabled === false || entry.config?.enabled === false || entry.config?.disabled === true) target.disabled = true
    if (plain(entry.config)) {
      const merged = { ...target.config, ...clonePlain(entry.config) }
      delete merged.enabled
      delete merged.disabled
      target.config = merged
    }
  }
  const out = new Map()
  for (const [name, item] of dict) {
    if (!out.has(name)) out.set(name, { ...item, disabled: item.disabled || managerDisabled })
  }
  for (const item of byId.values()) {
    const cfg = item.config || {}
    const name = String(cfg.serverName || item.id.replace(/^mcp-server-/, '').replace(/^mcp(?:v2)?-/, '')).trim()
    if (!name) continue
    out.set(name, { name, disabled: item.disabled || managerDisabled, config: cfg })
  }
  return [...out.values()]
}

function legacyMainMcp(mainHome, pkg) {
  const bundles = pkg?.dsh?.profile?.bundles
  if (plain(pkg) && Array.isArray(bundles) && !bundles.some(b => typeof b === 'string' && /(^|\/)dsh-mcp-connector$/.test(b))) return []
  const data = readJson(path.join(mainHome, 'storages', 'mcp_connector.json'))
  const connections = data?.tables?.connections
  if (!plain(connections)) return []
  const out = []
  for (const [id, entry] of Object.entries(connections)) {
    if (!plain(entry)) continue
    const name = String(entry.name || id).replace(/^json-/, '')
    out.push({ name, disabled: entry.enabled === false || entry.disabled === true, config: clonePlain(entry) })
  }
  return out
}

function scanMcpSource({ mainHome, profileDir, sourceId, main, rawById }) {
  const rows = []
  const mirror = new Set()
  if (!main) {
    const manifest = readJson(path.join(profileDir, 'manifest.json'))
    for (const key of ['managedWhitelistMcpServers', 'mirroredMainMcpServers']) {
      if (Array.isArray(manifest?.[key])) for (const n of manifest[key]) if (typeof n === 'string') mirror.add(n.toLowerCase())
    }
  }
  const parsed = parsePatchRows(path.join(profileDir, 'cordis.patch.yml'))
  let servers = extractMcpServers(parsed)
  if (main) {
    const pkg = readJson(path.join(profileDir, 'package.json'))
    const seen = new Set(servers.map(s => s.name))
    for (const item of legacyMainMcp(mainHome, pkg)) if (!seen.has(item.name)) { servers.push(item); seen.add(item.name) }
  }
  const seen = new Set()
  for (const item of servers) {
    const name = safeName(item.name, 128)
    if (!name || seen.has(name) || mirror.has(name.toLowerCase())) continue
    const transport = typeof item.config?.transport === 'string' && ['stdio', 'streamable-http', 'http'].includes(item.config.transport) ? item.config.transport : ''
    seen.add(name)
    const id = resourceId(sourceId, 'mcp', name)
    rows.push({
      id, kind: 'mcp', name, sourceId, version: '',
      description: transport ? `${transport}` : '', enabled: item.disabled !== true,
      defaultVisibility: 'public', modes: [...KIND_MODES.mcp],
    })
    rawById[id] = { kind: 'mcp', config: clonePlain(item.config) }
  }
  return rows
}

// ---------------------------------------------------------------------------
// skills

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function skillDescription(text) {
  const section = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!section) return ''
  const lines = section[1].split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = /^description:\s*(.*)$/.exec(lines[i])
    if (!m) continue
    let value = m[1].trim()
    if (/^[>|][+-]?$/.test(value)) {
      const parts = []
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) parts.push(lines[++i].trim())
      value = parts.join(' ')
    } else if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1)
    return value
  }
  return ''
}

function scanSkills(roots, sourceId) {
  const rows = []
  const seen = new Set()
  for (const root of roots) {
    for (const name of listDir(root).sort()) {
      if (seen.has(name) || name.length > 64 || !SKILL_NAME.test(name)) continue
      const dir = path.join(root, name)
      if (!isRealDirectory(dir)) continue
      const text = readText(path.join(dir, 'SKILL.md'), 128 * 1024)
      if (text === null) continue
      seen.add(name)
      rows.push({
        id: resourceId(sourceId, 'skill', name), kind: 'skill', name, sourceId, version: '',
        description: sanitizeDescription(skillDescription(text), 320), enabled: true,
        defaultVisibility: 'public', modes: [...KIND_MODES.skill],
      })
    }
  }
  return rows
}

// ---------------------------------------------------------------------------
// local tools

const TOOL_NAME = /^[a-z][a-z0-9_-]{1,63}$/
const PRIVATE_TOOL_NAME = /^spacejs_[a-z][a-z0-9_-]{0,55}$/

function scanTools(root, sourceId, { namePattern, enabledFor }) {
  const rows = []
  for (const file of listDir(root).sort()) {
    if (!file.endsWith('.mjs')) continue
    const name = file.slice(0, -4)
    if (!namePattern.test(name) || SENSITIVE.test(name)) continue
    const text = readText(path.join(root, file), 256 * 1024)
    if (text === null) continue
    rows.push({
      id: resourceId(sourceId, 'tool', name), kind: 'tool', name, sourceId, version: '',
      description: '', enabled: enabledFor(name), defaultVisibility: 'public', modes: [...KIND_MODES.tool],
    })
  }
  return rows
}

// ---------------------------------------------------------------------------
// models (only provider/model identifiers + safe descriptions; never keys/URLs/headers)

const MODEL_IDENT = /^[A-Za-z0-9][A-Za-z0-9._:@+\-]{0,127}(?:\/[A-Za-z0-9._:@+\-]{1,160})*$/

function validModelKey(key) {
  return typeof key === 'string' && key.length <= 240 && MODEL_IDENT.test(key) && !SENSITIVE.test(key)
}

function modelsFromRows(rows) {
  const found = new Map()
  const add = (provider, mid, extra, enabled) => {
    if (!validModelKey(String(provider)) || !validModelKey(String(mid))) return
    const key = `${provider}/${mid}`
    if (!validModelKey(key) || found.has(key)) return
    found.set(key, { key, description: sanitizeDescription(extra, 240), enabled })
  }
  for (const row of rows) {
    if (!plain(row)) continue
    const rowOff = row.disabled === true || row.enabled === false
    if (row.id === 'llm-pi-ai' && plain(row.config?.providers)) {
      for (const [pid, cfg] of Object.entries(row.config.providers)) {
        if (!plain(cfg)) continue
        const providerEnabled = !rowOff && cfg.disabled !== true && cfg.enabled !== false
        const models = Array.isArray(cfg.models) ? cfg.models : []
        for (const m of models) {
          let mid, extra = ''
          if (typeof m === 'string') mid = m
          else if (plain(m)) {
            mid = m.id ?? m.model ?? m.name
            extra = typeof m.name === 'string' && m.name !== mid ? m.name : (typeof m.description === 'string' ? m.description : '')
          } else continue
          if (typeof mid !== 'string') continue
          add(pid, mid, extra, providerEnabled && (!plain(m) || (m.disabled !== true && m.enabled !== false)))
        }
      }
    } else if (row.id === 'llm-deepseek' && Array.isArray(row.config?.models)) {
      const provider = typeof row.config.provider === 'string' && validModelKey(row.config.provider) ? row.config.provider : 'deepseek'
      for (const m of row.config.models) {
        const mid = typeof m === 'string' ? m : (plain(m) ? (m.id ?? m.model) : null)
        if (typeof mid !== 'string') continue
        const extra = plain(m) && typeof m.name === 'string' && m.name !== mid ? m.name : (plain(m) && typeof m.description === 'string' ? m.description : '')
        add(provider, mid, extra, !rowOff && (!plain(m) || (m.disabled !== true && m.enabled !== false)))
      }
    }
  }
  return [...found.values()]
}

function modelsFromRecord(record) {
  const found = new Map()
  const allowed = Array.isArray(record?.models?.allowed) ? record.models.allowed.filter(k => typeof k === 'string') : []
  const allowAll = allowed.includes('*')
  for (const key of allowed) {
    if (key === '*' || !validModelKey(key)) continue
    found.set(key, { key, description: '', enabled: true })
  }
  for (const provider of Array.isArray(record?.models?.customProviders) ? record.models.customProviders : []) {
    if (!plain(provider) || !validModelKey(String(provider.id))) continue
    for (const m of Array.isArray(provider.models) ? provider.models : []) {
      const mid = typeof m === 'string' ? m : (plain(m) ? (m.id ?? m.model) : null)
      if (typeof mid !== 'string') continue
      const key = `${provider.id}/${mid}`
      if (!validModelKey(key) || found.has(key)) continue
      const extra = plain(m) && typeof m.name === 'string' && m.name !== mid ? m.name : ''
      found.set(key, { key, description: sanitizeDescription(extra, 240), enabled: allowAll || allowed.includes(key) })
    }
  }
  return [...found.values()]
}

function modelRows(models, sourceId) {
  return models.map(m => ({
    id: resourceId(sourceId, 'model', m.key), kind: 'model', name: m.key, sourceId, version: '',
    description: m.description || '', enabled: m.enabled, defaultVisibility: 'public', modes: [...KIND_MODES.model],
  }))
}

// ---------------------------------------------------------------------------
// presets & prompt collections (pure data; never expose prompt bodies)

function scanPresets(sourceRoot, spaceHome, sourceId) {
  const rows = []
  const seen = new Set()
  const add = item => {
    const name = safeName(item.name, 120)
    if (!name || seen.has(name)) return false
    seen.add(name)
    rows.push({
      id: resourceId(sourceId, 'preset', name), kind: 'preset', name, sourceId,
      version: safeVersionText(item.version), description: sanitizeDescription(item.description, 300),
      enabled: item.enabled !== false, defaultVisibility: 'public', modes: [...KIND_MODES.preset],
    })
    return true
  }
  const doc = readJson(path.join(sourceRoot, '.agent-presets', 'presets.json'), 4 * 1024 * 1024)
  const presets = Array.isArray(doc?.presets) ? doc.presets : (Array.isArray(doc) ? doc : [])
  for (const item of presets) {
    if (!plain(item)) continue
    const name = typeof item.name === 'string' && item.name.trim() ? item.name : (typeof item.id === 'string' ? item.id : '')
    add({ name, version: item.version, description: item.description, enabled: item.enabled })
  }
  if (spaceHome) {
    const lib = readJson(path.join(spaceHome, 'studio', 'presets', 'library.json'), 4 * 1024 * 1024)
    for (const entry of Array.isArray(lib?.entries) ? lib.entries : []) {
      if (!plain(entry)) continue
      const versions = Array.isArray(entry.versions) ? entry.versions : []
      const last = versions.at(-1)
      if (!plain(last)) continue
      const name = typeof last.name === 'string' && last.name.trim() ? last.name : (typeof entry.id === 'string' ? entry.id : '')
      add({ name, version: last.version != null ? String(last.version) : '', description: last.description, enabled: true })
    }
  }
  return rows
}

function scanPrompts(sourceRoot, sourceId) {
  const candidates = [
    path.join(sourceRoot, 'plugin-data', 'dsh-prompt-palette', 'prompts.json'),
    path.join(sourceRoot, 'plugin-data', 'dsh-session-hub', 'prompts', 'prompts.json'),
  ]
  let doc = null
  for (const file of candidates) {
    const value = readJson(file, 4 * 1024 * 1024)
    if (plain(value) && Array.isArray(value.items)) { doc = value; break }
  }
  if (!doc) return []
  const rows = []
  const seen = new Set()
  doc.items.forEach((item, index) => {
    if (!plain(item)) return
    const rawId = item.n ?? item.id ?? index + 1
    const idText = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : String(index + 1)
    const title = typeof item.name === 'string' ? item.name : (typeof item.title === 'string' ? item.title : '')
    let name = safeName(title, 120) || `prompt-${idText.replace(/[^\w.-]/g, '').slice(0, 40) || index + 1}`
    if (!name) name = `prompt-${index + 1}`
    if (seen.has(name)) name = `${name}-${index + 1}`
    seen.add(name)
    rows.push({
      id: resourceId(sourceId, 'prompt', name), kind: 'prompt', name, sourceId,
      version: safeVersionText(item.version), description: sanitizeDescription(item.description, 200),
      enabled: item.enabled !== false, defaultVisibility: 'public', modes: [...KIND_MODES.prompt],
    })
  })
  return rows
}

// ---------------------------------------------------------------------------
// aggregation

const SPACE_ID = /^[a-z0-9][a-z0-9_-]{1,63}$/

export function scanInventory({ registry, mainHome, installAnchor = null, onError = null } = {}) {
  const report = error => { try { if (typeof onError === 'function') onError(error) } catch {} }
  const rows = []
  const rawById = Object.create(null)
  const spaces = []
  if (typeof mainHome !== 'string' || !mainHome) return { rows, rawById, spaces }
  mainHome = path.resolve(mainHome)
  try {
    const listed = typeof registry?.list === 'function' ? registry.list({ includeArchived: false }) : []
    if (Array.isArray(listed)) for (const record of listed) {
      if (!plain(record) || record.archived === true) continue
      if (typeof record.id !== 'string' || !SPACE_ID.test(record.id)) continue
      spaces.push(record)
    }
  } catch { /* a damaged registry yields main-only inventory */ }

  // --- main desktop profile ---
  try {
    const profileDir = resolveMainProfileDir(mainHome)
    const sourceId = 'main'
    rows.push(...scanPlugins(profileDir, sourceId, { main: true }))
    rows.push(...scanMcpSource({ mainHome, profileDir, sourceId, main: true, rawById }))
    rows.push(...scanSkills([path.join(mainHome, 'skills')], sourceId))
    let enabledNames = []
    try { enabledNames = registry?.getMainEnabledLocalTools?.() || [] } catch {}
    const toolSet = new Set(Array.isArray(enabledNames) ? enabledNames.filter(n => typeof n === 'string') : [])
    rows.push(...scanTools(path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'tools'), sourceId, {
      namePattern: TOOL_NAME, enabledFor: name => toolSet.has(name),
    }))
    const parsed = parsePatchRows(path.join(profileDir, 'cordis.patch.yml'))
    rows.push(...modelRows(modelsFromRows(parsed), sourceId))
    rows.push(...scanPresets(mainHome, null, sourceId))
    rows.push(...scanPrompts(mainHome, sourceId))
  } catch (error) { report(error) /* never let one category hide the others */ }

  // --- each live workspace (normal and isolated) ---
  for (const record of spaces) {
    try {
      const spaceHome = path.join(mainHome, 'workspaces', record.id)
      if (!isRealDirectory(spaceHome)) continue
      const profileDir = path.join(spaceHome, 'profiles', 'web')
      const sourceId = record.id
      const from = rows.length
      rows.push(...scanPlugins(profileDir, sourceId, { main: false }))
      rows.push(...scanMcpSource({ mainHome, profileDir, sourceId, main: false, rawById }))
      rows.push(...scanSkills([path.join(spaceHome, '.agents', 'skills'), path.join(spaceHome, 'skills')], sourceId))
      const allowedTools = new Set(Array.isArray(record.allowedLocalTools) ? record.allowedLocalTools.filter(n => typeof n === 'string') : [])
      const privateTools = scanTools(path.join(spaceHome, 'private-tools'), sourceId, {
        namePattern: PRIVATE_TOOL_NAME, enabledFor: () => true,
      })
      const taken = new Set(privateTools.map(r => r.name))
      const copyTools = scanTools(path.join(spaceHome, 'local-tools'), sourceId, {
        namePattern: TOOL_NAME, enabledFor: name => allowedTools.has(name) || allowedTools.has('*'),
      }).filter(r => !taken.has(r.name))
      rows.push(...privateTools, ...copyTools)
      rows.push(...modelRows(modelsFromRecord(record), sourceId))
      rows.push(...scanPresets(spaceHome, spaceHome, sourceId))
      rows.push(...scanPrompts(spaceHome, sourceId))
      // Isolated workspaces show their own inventory as private by default;
      // ordinary workspaces are open/shareable by default. Explicit state in
      // resource-center always overrides this default.
      const defaultVisibility = record.isolationMode === 'isolated' ? 'private' : 'public'
      for (let i = from; i < rows.length; i++) rows[i].defaultVisibility = defaultVisibility
    } catch (error) { report(error) /* skip damaged workspace and keep others visible */ }
  }

  // Deduplicate same id (a malformed profile may repeat a row) while keeping
  // same-name items from different sources separate.
  const unique = new Map()
  for (const row of rows) if (!unique.has(row.id)) unique.set(row.id, row)
  return { rows: [...unique.values()], rawById, spaces }
}
