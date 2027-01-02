// Q29 配置同步与差异（临时多来源单项/批量、按字段勾选或覆盖、模板收藏单列、自动备份与撤销）。
// 只处理可迁移配置；凭据、端口、地址、身份、权限白名单和托管块永不复制/覆盖。
// 所有写入仅限临时/显式主目录下的工作空间配置；不触碰真实档案与主端。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { normalizeDoc } from '../vendor/session-hub/lib/router/routes.js'
import { resolveMainProfileName, resolveSpaceHome, workspacesDataRoot, getYamlModule } from './paths.js'
import { writeJsonAtomic, writeFileAtomic } from './fs-utils.js'
import { portableValue, mergePortable, mergePluginData } from './plugin-settings.js'

const HUB = 'dsh-session-hub'
const ADAPTERS = new Map([
  ['dsh-int-model-router', ['router', 'routes.json']],
  ['dsh-prompt-palette', ['prompts', 'prompts.json']],
  ['dsh-int-tool-visibility-gate', ['gate', 'templates.json']],
  ['dsh-int-model-search', ['picker', 'favorites.json']],
])
const GENERIC_FILES = ['config.json', 'settings.json', 'preferences.json', 'options.json', 'templates.json']
const PROFILE_FILES = { main: (home) => `profiles/${resolveMainProfileName(home)}/cordis.patch.yml`, space: 'profiles/web/cordis.patch.yml' }
const PROFILE_PKG = { main: (home) => `profiles/${resolveMainProfileName(home)}/package.json`, space: 'profiles/web/package.json' }
const MAX_DATA_BYTES = 8 * 1024 * 1024
const MAX_PRESET_BYTES = 2 * 1024 * 1024
const MAX_PRESET_TOTAL = 16 * 1024 * 1024
const MANAGED_START = '# <<< dsh-workspaces:managed:start >>>'
const MANAGED_END = '# <<< dsh-workspaces:managed:end >>>'
const APP_SETTINGS_START = '# <<< dsh-workspaces:app-settings:start >>>'
const APP_SETTINGS_END = '# <<< dsh-workspaces:app-settings:end >>>'
const PLUGIN_CONFIGS_START = '# <<< dsh-workspaces:plugin-configs:start >>>'
const PLUGIN_CONFIGS_END = '# <<< dsh-workspaces:plugin-configs:end >>>'

/** 可同步字段（templates / prompts / favorites 为“单列”数据，默认不随通用/插件配置一起同步）。 */
export const SYNC_FIELDS = Object.freeze([
  { id: 'appSettings', zh: '通用设置', en: 'App settings', group: 'config', separate: false },
  { id: 'pluginConfig', zh: '插件配置', en: 'Plugin config', group: 'config', separate: false },
  { id: 'pluginData', zh: '插件数据', en: 'Plugin data', group: 'data', separate: false, requiresIncludeData: true },
  { id: 'presets', zh: '预设文件', en: 'Preset files', group: 'files', separate: false },
  { id: 'context', zh: '提示词与指令', en: 'Prompts & instructions', group: 'context', separate: false },
  { id: 'templates', zh: '模板（单列）', en: 'Templates (separate)', group: 'templates', separate: true },
  { id: 'prompts', zh: '提示词方案（单列）', en: 'Prompt palette (separate)', group: 'prompts', separate: true },
  { id: 'favorites', zh: '模型收藏（单列）', en: 'Model favorites (separate)', group: 'favorites', separate: true },
])
const FIELD_IDS = new Set(SYNC_FIELDS.map((f) => f.id))
const DEFAULT_GROUPS = ['appSettings', 'pluginConfig', 'presets', 'context']
const SEPARATE_GROUPS = ['templates', 'prompts', 'favorites']

const INHERITABLE_APP_IDS = new Set([
  'ui-theme', 'locale', 'shortcuts', 'ui-shortcuts', 'ui-chat', 'ui-conversation', 'ui-settings',
  'ui-settings-account', 'ui-settings-general', 'ui-settings-shell', 'ui-settings-agent-loop',
  'ui-settings-subagent', 'ui-settings-web-search', 'ui-settings-session-log',
  'ui-sidebar-documentpreview', 'ui-sidebar-files', 'ui-action-cards', 'ui-agent-preset',
  'ui-permission', 'permission', 'approval', 'agent-loop', 'agent-preset-registry',
  'session-log-deepseek', 'compaction-basic', 'tool-result-pruner', 'pwsh-sandbox', 'bash-sandbox',
  'web', 'web-search-deepseek', 'tool-subagent', 'tool-subagent-fork', 'tool-subagent-control', 'ui-cua',
])
const NEVER_APP_IDS = new Set([
  'credentials', 'workspaces-credentials', 'sandbox', 'sandbox-policy', 'workspaces-sandbox',
  'mcp-manager', 'mcp-connector', 'skill-filesystem', 'llm-pi-ai', 'llm-deepseek',
  'agent-default-model', 'subagent-model-selection-settings', 'speech-to-text-sensevoice',
  'plugin-market', 'dsh-workspaces', 'dsh-isolated-workspaces', 'permission', 'approval',
  'ui-permission', 'pwsh-sandbox', 'bash-sandbox', 'ui-cua', 'agent-preset-registry',
])

const CRED_RE = /(?:\b(?:Bearer|Basic)\s+\S+|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|npm_)[\w-]{12,}|:\/\/[^/\s:@]+:[^/\s@]+@|[?&](?:access_token|token|api[_-]?key|password|secret|signature)=)/i
const URL_RE = /^(?:https?|wss?|ftp|ssh|file):\/\//i
const LOCAL_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/(?:home|Users|root|tmp|var|etc)\/)/

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v))
const digest = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const normText = (s) => String(s).replace(/\r\n?/g, '\n')
const nowIso = () => new Date().toISOString()

// ═══════════════════════════════════════════════════════════════════════
// 1. 敏感字段/端口/身份/地址保护
// ═══════════════════════════════════════════════════════════════════════

function isCredentialKey(key) {
  const n = key.replace(/[-_.\s]/g, '').toLowerCase()
  if (['env', 'variables', 'headers', 'header', 'cookie', 'cookies', 'auth', 'authorization', 'credentials',
    'credential', 'password', 'passwd', 'pass', 'secret', 'secrets', 'token', 'tokens', 'apikey', 'apikeys',
    'accesskey', 'privatekey', 'keyring', 'keychain', 'sessionid', 'sessionkey', 'oauth'].includes(n)) return true
  return /(?:password|passwd|secret|token|apikey|privatekey|accesskey|credential|authorization|cookie|keyring|keychain|oauth|bearer)$/.test(n)
}

function isAddressIdentityKey(key, depth) {
  if (/^(?:port|ports|listenPort|serverPort|basePort|configPort|debugPort|proxyPort|host|hostname|bind|bindHost|listen|listenHost|socketPath|pipePath|pid|pidFile|userDataDir|profileDir|dataDir|storagePath|workspaceRoot|primaryDir|extraDirs|cwd|workDir|workingDirectory|rootDir|homeDir|baseURL|baseUrl|proxyUrl|proxyURL|endpoint|endpoints|url|uri|address|path|paths|file|files|origin|origins|allowedOrigins)$/i.test(key)) return true
  if (/Port$/.test(key)) return true
  if (/^(?:space|instance|workspace|user|account|tenant|org|device|machine|client|session|profile|project|member|owner|bot|app|agent)Id$/i.test(key)) return true
  if (key === 'id' && depth === 0) return true
  if (/^(?:username|user|account|accountName|email|mail|owner|tenant|organization|identity|uid|gid|fingerprint)$/i.test(key)) return true
  return false
}

function sanitizeValue(value, segs, depth, opts, out) {
  if (Array.isArray(value)) {
    const arr = []
    for (const item of value) {
      const c = sanitizeValue(item, [...segs, '[]'], depth + 1, opts, out)
      if (c !== undefined) arr.push(c)
    }
    return arr
  }
  if (isPlain(value)) {
    const obj = {}
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
      const childSegs = [...segs, k]
      if (opts.credentialKeys && isCredentialKey(k)) { out.push({ segs: childSegs, path: childSegs.join('.') }); continue }
      if (opts.addressIdentityKeys && isAddressIdentityKey(k, depth)) { out.push({ segs: childSegs, path: childSegs.join('.') }); continue }
      const c = sanitizeValue(v, childSegs, depth + 1, opts, out)
      if (c !== undefined) obj[k] = c
    }
    return obj
  }
  if (typeof value === 'string') {
    if (opts.credentialAlways !== false && CRED_RE.test(value)) { out.push({ segs, path: segs.join('.') }); return undefined }
    if (opts.protectUrls && (URL_RE.test(value) || LOCAL_PATH_RE.test(value))) { out.push({ segs, path: segs.join('.') }); return undefined }
  }
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') return undefined
  return value
}

const CONFIG_OPTS = Object.freeze({ credentialKeys: true, addressIdentityKeys: true, protectUrls: true, credentialAlways: true })
const CONTEXT_OPTS = Object.freeze({ credentialKeys: false, addressIdentityKeys: false, protectUrls: false, credentialAlways: false })

function sanitizeLoose(value, opts = CONFIG_OPTS) {
  const list = []
  const clean = sanitizeValue(value, [], 0, opts, list)
  return { clean: clean === undefined ? {} : clean, protectedList: list }
}

function sanitizeSafe(value, opts = CONFIG_OPTS) {
  if (!portableValue(value)) return { ok: false, clean: null, protectedList: [{ segs: [], path: '*' }] }
  const res = sanitizeLoose(value, opts)
  return { ok: true, ...res }
}

function flattenLeaves(value, segs = [], out = []) {
  if (isPlain(value)) {
    const keys = Object.keys(value)
    if (keys.length === 0) return out
    for (const k of keys) flattenLeaves(value[k], [...segs, k], out)
    return out
  }
  out.push({ segs, path: segs.join('.'), value })
  return out
}

function getAt(obj, segs) {
  let cur = obj
  if (!segs.length) return { exists: true, value: cur }
  for (const s of segs) {
    if (!isPlain(cur) || !Object.hasOwn(cur, s)) return { exists: false, value: undefined }
    cur = cur[s]
  }
  return { exists: true, value: cur }
}

function setAt(obj, segs, value) {
  if (!segs.length) return
  let cur = obj
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i]
    if (!isPlain(cur[s])) cur[s] = {}
    cur = cur[s]
  }
  cur[segs[segs.length - 1]] = value
}

function unsetAt(obj, segs) {
  if (!segs.length) return
  let cur = obj
  for (let i = 0; i < segs.length - 1; i++) {
    if (!isPlain(cur[segs[i]])) return
    cur = cur[segs[i]]
  }
  if (isPlain(cur)) delete cur[segs[segs.length - 1]]
}

function pickPaths(obj, segsList) {
  const out = {}
  for (const segs of segsList) {
    if (!segs.length) continue
    const got = getAt(obj, segs)
    if (got.exists) setAt(out, segs, clone(got.value))
  }
  return out
}

// ═══════════════════════════════════════════════════════════════════════
// 2. 字段勾选解析（group / group:item / group:item#path / group#path）
// ═══════════════════════════════════════════════════════════════════════

function parseSelectorString(sel) {
  if (typeof sel !== 'string' || !sel.trim()) throw new Error('同步字段选择器无效 / Invalid sync field selector')
  let s = sel.trim()
  let pathPart = null
  const hash = s.indexOf('#')
  if (hash >= 0) { pathPart = s.slice(hash + 1).trim() || null; s = s.slice(0, hash) }
  let item = null
  const colon = s.indexOf(':')
  if (colon >= 0) { item = s.slice(colon + 1).trim() || null; s = s.slice(0, colon) }
  const group = s.trim()
  if (!FIELD_IDS.has(group)) throw new Error(`未知同步字段：${sel}`)
  return { group, ...(item ? { item } : {}), ...(pathPart ? { path: pathPart } : {}) }
}

function flattenPathObject(prefix, value, out) {
  if (value === true) { out.push(prefix); return }
  if (!isPlain(value)) return
  for (const [k, v] of Object.entries(value)) if (v === true) out.push(`${prefix}.${k}`); else if (isPlain(v)) flattenPathObject(`${prefix}.${k}`, v, out)
}

function pushFieldSelectors(list, value) {
  if (value === undefined || value === null || value === false) return
  if (value === '*') { list.push({ group: '*', selectAll: true }); return }
  if (typeof value === 'string') { list.push(parseSelectorString(value)); return }
  if (Array.isArray(value)) {
    for (const v of value) {
      if (typeof v === 'string') pushFieldSelectors(list, v)
      else if (isPlain(v)) pushFieldSelectors(list, v)
    }
    return
  }
  if (!isPlain(value)) throw new Error('同步字段选择格式无效 / Invalid fields selection')
  for (const [group, val] of Object.entries(value)) {
    if (!FIELD_IDS.has(group)) throw new Error(`未知同步字段：${group}`)
    if (val === undefined || val === null || val === false) continue
    if (val === true || val === '*') { list.push({ group }); continue }
    if (Array.isArray(val)) {
      for (const v of val) {
        if (typeof v === 'string' && (v.includes('#') || v.startsWith('.'))) list.push(parseSelectorString(`${group}${v.startsWith('#') ? v : `#${v}`}`))
        else if (typeof v === 'string' && v.trim()) list.push({ group, item: v.trim() })
        else if (isPlain(v)) pushFieldSelectors(list, { [group]: v })
      }
      continue
    }
    if (isPlain(val)) {
      for (const [item, sub] of Object.entries(val)) {
        if (sub === undefined || sub === null || sub === false) continue
        if (sub === true || sub === '*') { list.push({ group, item }); continue }
        const paths = []
        if (Array.isArray(sub)) {
          for (const p of sub) {
            if (typeof p === 'string' && p.trim()) paths.push(p.trim())
            else if (isPlain(p)) flattenPathObject('', p, paths)
          }
        } else if (isPlain(sub)) {
          flattenPathObject('', sub, paths)
        }
        if (!paths.length) { list.push({ group, item }); continue }
        for (const p of paths) list.push({ group, item, path: p.replace(/^\./, '') })
      }
      continue
    }
    throw new Error(`同步字段选择无效：${group}`)
  }
}

function makeSelection(options = {}) {
  const rules = []
  const excludes = []
  let selectAll = false
  if (options.fields === '*' ) selectAll = true
  else if (options.fields !== undefined && options.fields !== null) {
    const list = []
    pushFieldSelectors(list, options.fields)
    for (const r of list) { if (r.group === '*') selectAll = true; else rules.push(r) }
  } else {
    for (const g of DEFAULT_GROUPS) rules.push({ group: g })
    if (options.includeData === true) rules.push({ group: 'pluginData' })
    if (options.includeTemplates === true) rules.push({ group: 'templates' })
    if (options.includePrompts === true) rules.push({ group: 'prompts' })
    if (options.includeFavorites === true) rules.push({ group: 'favorites' })
    if (options.overwrite === true) {
      // 一键覆盖可迁移配置：仍不包含单列的模板/收藏/提示词方案；插件数据仅在 includeData 时纳入。
      for (const g of ['appSettings', 'pluginConfig', 'presets', 'context']) if (!rules.some((r) => r.group === g)) rules.push({ group: g })
    }
  }
  if (options.includeData === true && !rules.some((r) => r.group === 'pluginData')) rules.push({ group: 'pluginData' })
  if (options.includeTemplates === true && !rules.some((r) => r.group === 'templates')) rules.push({ group: 'templates' })
  if (options.includePrompts === true && !rules.some((r) => r.group === 'prompts')) rules.push({ group: 'prompts' })
  if (options.includeFavorites === true && !rules.some((r) => r.group === 'favorites')) rules.push({ group: 'favorites' })
  if (options.excludeFields !== undefined && options.excludeFields !== null) pushFieldSelectors(excludes, options.excludeFields)

  const matchRule = (rule, group, aliases, pathPart) => {
    if (rule.group !== group) return false
    if (rule.item && !aliases.includes(rule.item)) return false
    if (rule.path) {
      if (typeof pathPart !== 'string') return false
      if (!(pathPart === rule.path || pathPart.startsWith(`${rule.path}.`) || pathPart.startsWith(`${rule.path}[`))) return false
    }
    return true
  }
  return {
    rules, excludes, selectAll,
    isSelected(group, aliases, pathPart) {
      if (excludes.some((r) => matchRule(r, group, aliases, pathPart))) return false
      if (selectAll) return !excludes.some((r) => r.group === group && (!r.item || aliases.includes(r.item)))
      return rules.some((r) => matchRule(r, group, aliases, pathPart))
    },
    hasExcludeForItem(group, aliases) {
      return excludes.some((r) => r.group === group && (!r.item || aliases.includes(r.item)))
    },
    itemWhole(group, aliases) {
      if (this.hasExcludeForItem(group, aliases)) return false
      if (selectAll) return true
      return rules.some((r) => r.group === group && !r.path && (!r.item || aliases.includes(r.item)))
    },
    describeDefault() {
      return SYNC_FIELDS.map((f) => ({
        id: f.id, zh: f.zh, en: f.en, separate: f.separate,
        selected: this.isSelected(f.id, [f.id], ''),
      }))
    },
  }
}

function normalizeNames(names) {
  if (names === undefined || names === null) return []
  const list = Array.isArray(names) ? names : [names]
  if (list.length > 200) throw new Error('同步名称列表过长 / Too many sync names')
  const out = []
  for (const n of list) {
    if (typeof n !== 'string' || !n.trim() || n.length > 256) throw new Error('同步名称无效 / Invalid sync name')
    if (!out.includes(n.trim())) out.push(n.trim())
  }
  return out
}

function matchNames(names, aliases) {
  if (!names.length) return true
  return names.some((n) => aliases.includes(n))
}

// ═══════════════════════════════════════════════════════════════════════
// 3. 安全路径读写与配置解析
// ═══════════════════════════════════════════════════════════════════════

function assertRelParts(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.includes('\0') || rel.startsWith('/')) throw new Error('配置路径无效 / Invalid config path')
  const parts = rel.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..' || p.includes(':') || p.includes('\0'))) throw new Error('配置路径无效 / Invalid config path')
  return parts
}

function readUnder(root, rel, max = MAX_DATA_BYTES) {
  if (!root) return null
  const parts = assertRelParts(rel)
  const base = path.resolve(root)
  let cur = base
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i])
    const st = fs.lstatSync(cur, { throwIfNoEntry: false })
    if (!st) return null
    if (st.isSymbolicLink()) throw new Error('配置路径包含链接 / Config path contains a link')
    if (i < parts.length - 1 && !st.isDirectory()) throw new Error('配置路径无效 / Invalid config path')
    if (i === parts.length - 1) {
      if (!st.isFile() || st.nlink !== 1) throw new Error('配置文件不是独立普通文件 / Config is not an independent regular file')
      if (st.size > max) throw new Error('配置文件过大 / Config file too large')
      return fs.readFileSync(cur)
    }
  }
  return null
}

function safeEnsureDir(root, rel = '') {
  const base = path.resolve(root)
  let cur = base
  if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true })
  if (rel) {
    for (const part of assertRelParts(rel)) {
      cur = path.join(cur, part)
      const st = fs.lstatSync(cur, { throwIfNoEntry: false })
      if (!st) fs.mkdirSync(cur)
      else if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('备份目录包含链接或非目录 / Backup path invalid')
    }
  }
  return cur
}

function parseJsonText(buf) {
  return JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''))
}

// ── YAML 设置行合并（与 generator.js 的托管块/行范围策略保持一致，只处理非托管行；不触碰权限托管逻辑） ──
function parseSettingRows(text, yaml) {
  if (!yaml?.parseDocument) throw new Error('无法加载内置 yaml 模块')
  const doc = yaml.parseDocument(text, { keepSourceTokens: true, logLevel: 'silent' })
  if (doc.errors.length || (doc.contents && !yaml.isSeq(doc.contents))) throw new Error('App 设置 YAML 格式无效')
  return { doc, rows: doc.toJS() || [] }
}

function settingRanges(text) {
  const ranges = []
  for (const [start, end] of [[MANAGED_START, MANAGED_END], [PLUGIN_CONFIGS_START, PLUGIN_CONFIGS_END], [APP_SETTINGS_START, APP_SETTINGS_END]]) {
    const starts = [...text.matchAll(new RegExp(`^${start}[ \\t]*$`, 'gm'))]
    const ends = [...text.matchAll(new RegExp(`^${end}[ \\t]*$`, 'gm'))]
    if (!starts.length && !ends.length) continue
    const a = starts[0]?.index
    const b = ends[0]?.index
    if (starts.length !== 1 || ends.length !== 1 || b < a || ranges.some((r) => a < r.end && b > r.start)) {
      throw new Error('App 设置块标记不完整或重复')
    }
    ranges.push({ start: a, end: b, tag: start })
  }
  return ranges
}

function parseSettingBlocks(text, yaml) {
  const ranges = settingRanges(text)
  const masked = text.replace(/^# <<< dsh-workspaces:(managed|plugin-configs|app-settings):(start|end) >>>[ \t]*$/gm, (s) => ' '.repeat(s.length))
  return { ...parseSettingRows(masked, yaml), ranges }
}

function settingRowSpan(seq, i, ranges) {
  const dash = seq.srcToken.items[i].start.find((t) => t.type === 'seq-item-ind')
  if (!dash) throw new Error('无法定位设置条目')
  const boundaries = ranges.flatMap((r) => [r.start, r.end]).filter((n) => n > dash.offset)
  return [dash.offset - dash.indent, Math.min(seq.items[i].range[2], ...boundaries), dash.indent]
}

function localSettingRows(text, yaml) {
  const { doc, rows, ranges } = parseSettingBlocks(text, yaml)
  const local = []
  for (const [i, row] of rows.entries()) {
    if (typeof row?.id !== 'string' || Array.isArray(row.insert)) continue
    const node = doc.contents.items[i]
    if (ranges.some((r) => r.tag === MANAGED_START && r.start < node.range[0] && node.range[0] < r.end)) continue
    local.push({ id: row.id.trim(), row, node, i })
  }
  return { doc, local, ranges }
}

function mergeAppSettings(existing, yaml, incoming) {
  const { doc, local, ranges } = localSettingRows(existing, yaml)
  const updates = new Map(incoming.map((node) => [node.get('id'), node]))
  const merged = new Map()
  const edits = []
  const combine = (id, node) => {
    if (!yaml.isMap(node)) throw new Error('不能合并引用形式的设置条目')
    const target = merged.get(id) || doc.createNode({ id })
    for (const pair of node.items) {
      const key = pair.key.value
      if (key === 'id') continue
      if (key === 'config' && target.has(key)) {
        const cfg = target.get(key, true)
        if (!yaml.isMap(cfg) || !yaml.isMap(pair.value)) throw new Error('设置 config 必须是映射')
        for (const field of pair.value.items) cfg.set(field.key, field.value)
      } else target.set(pair.key, pair.value)
    }
    merged.set(id, target)
  }
  for (const { id, node, i } of local) {
    if (!updates.has(id)) continue
    combine(id, node)
    if (!doc.contents.flow) edits.push(settingRowSpan(doc.contents, i, ranges))
  }
  for (const [id, node] of updates) combine(id, node)
  let text = existing
  if (doc.contents?.flow) {
    if (ranges.length) throw new Error('不支持混合托管块和行内设置序列')
    const removed = new Set(local.filter((r) => updates.has(r.id)).map((r) => r.i))
    doc.contents.items = doc.contents.items.filter((_, i) => !removed.has(i))
    doc.contents.flow = false
    text = doc.contents.items.length ? doc.toString() : ''
  } else {
    for (const [a, b] of edits.reverse()) text = text.slice(0, a) + text.slice(b)
  }
  const body = yaml.stringify([...merged.values()], { lineWidth: 0 })
  const end = settingRanges(text).find((r) => r.tag === APP_SETTINGS_START)?.end
  text = end === undefined ? `${text}\n${APP_SETTINGS_START}\n${body}${APP_SETTINGS_END}\n` : text.slice(0, end) + body + text.slice(end)
  const updated = localSettingRows(text, yaml).local
  const configs = new Map(updated.map(({ id, row }) => [id, row.config]))
  if ([...updates.keys()].some((id) => !configs.has(id))) throw new Error('设置写入校验失败')
  return { text, configs }
}

// ── 单空间设置锁与原子提交（与原生成器同一 .app-settings.lock 互斥） ──
function isLinkFile(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true
}

function settingPathSafe(root, file) {
  const rel = path.relative(root, file)
  if (path.isAbsolute(rel) || rel.split(path.sep).includes('..') || isLinkFile(root)) return false
  let cur = root
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part)
    if (isLinkFile(cur)) return false
  }
  return true
}

function readSettingFile(root, file) {
  if (!settingPathSafe(root, file)) throw new Error('配置或快照路径包含链接')
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return null
  if (!st.isFile() || st.nlink !== 1) throw new Error('配置或快照不是独立普通文件')
  return fs.readFileSync(file)
}

function withSettingLock(spaceHome, fn) {
  const root = path.dirname(path.dirname(spaceHome))
  if (!settingPathSafe(root, spaceHome)) throw new Error('空间目录包含链接')
  fs.mkdirSync(spaceHome, { recursive: true })
  const lock = path.join(spaceHome, '.app-settings.lock')
  const wait = new Int32Array(new SharedArrayBuffer(4))
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break } catch (err) {
      if (err.code !== 'EEXIST') throw err
      if (i >= 100) throw new Error('空间设置正在写入，请稍后重试或检查遗留锁 .app-settings.lock')
      Atomics.wait(wait, 0, 0, 20)
    }
  }
  try { return fn() } finally { fs.rmdirSync(lock) }
}

function fileDigest(data) {
  return data === null ? null : crypto.createHash('sha256').update(data).digest('hex')
}

function commitSettingFiles(spaceHome, changes) {
  const check = ({ file, before }) => {
    if (fileDigest(readSettingFile(spaceHome, file)) !== fileDigest(before)) throw new Error('空间设置已被并发修改，请重新读取')
  }
  const write = (file, data) => data === null ? fs.unlinkSync(file) : writeFileAtomic(file, data)
  const done = []
  try {
    for (const change of changes) {
      check(change)
      if (fileDigest(change.before) === fileDigest(change.after)) continue
      write(change.file, change.after)
      done.push(change)
    }
  } catch (err) {
    const errors = [err]
    for (const { file, before, after } of done.reverse()) {
      try { check({ file, before: after }); write(file, before) } catch (e) { errors.push(e) }
    }
    if (errors.length > 1) throw new AggregateError(errors, '设置写入失败且未完全还原，请核对快照')
    throw err
  }
}

function parseDataDoc(type, doc) {
  const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
  if (type === 'router' || type === 'gate') {
    const map = doc?.templates
    if (!map) return null
    if (!object(map) || !Object.values(map).every(object)) throw new Error('invalid templates')
    if (!Object.keys(map).length) return null
    if (type === 'router') {
      const normalized = normalizeDoc({ templates: map, defaultTemplateId: doc.defaultTemplateId })
      if (normalized.warnings.length || Object.keys(normalized.doc.templates).length !== Object.keys(map).length ||
        Object.values(map).some((t) => t.mainModelNote)) throw new Error('invalid router templates')
      return { templates: normalized.doc.templates, defaultTemplateId: normalized.doc.defaultTemplateId }
    }
    return { templates: map, defaultId: doc.defaultId }
  }
  if (type === 'prompts') {
    if (!Array.isArray(doc?.items)) throw new Error('invalid prompt palette')
    const items = doc.items.map(({ n, text, createdAt, updatedAt }) => {
      if (!Number.isSafeInteger(n) || n <= 0 || typeof text !== 'string' || !text || text.length > 20000) throw new Error('invalid prompt item')
      return { n, text, createdAt, updatedAt }
    })
    return items.length ? { items } : null
  }
  if (type === 'picker') {
    const items = Array.isArray(doc) ? doc : doc?.items
    if (!Array.isArray(items) || items.length > 500 || !items.every((x) => typeof x?.p === 'string' && typeof x?.m === 'string')) throw new Error('invalid favorites')
    return items.length ? items.map(({ p, m }) => ({ p, m })) : null
  }
  if (!object(doc)) throw new Error('invalid plugin data')
  const clean = {}
  for (const [k, v] of Object.entries(doc)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    clean[k] = v
  }
  return Object.keys(clean).length ? clean : null
}

// ═══════════════════════════════════════════════════════════════════════
// 4. 单元读取（主界面 / 空间 / 空白 / 公共默认快照）
// ═══════════════════════════════════════════════════════════════════════

function emptyUnit(info) {
  return {
    ...info,
    bundles: [],
    active: new Set(),
    patchRaw: null,
    rows: { appSettings: new Map(), pluginConfig: new Map() },
    data: { pluginData: new Map(), templates: new Map(), prompts: new Map(), favorites: new Map() },
    dataErrors: new Map(),
    presets: new Map(),
    context: null,
  }
}

function isProtectedSettingId(id) {
  return typeof id === 'string' && (id.startsWith('mcp') || NEVER_APP_IDS.has(id))
}

function isOfficialSettingRow(id, row) {
  if (id.startsWith('mcp')) return false
  if (INHERITABLE_APP_IDS.has(id)) return true
  if (typeof row.name === 'string' && row.name.startsWith('@deepseek-ai/')) return true
  return /^(ui-|tool-|session-log-|agent-loop|agent-preset|compaction-|pwsh-|bash-)/.test(id)
}

function ingestRows(unit, text, yaml) {
  const rows = { appSettings: new Map(), pluginConfig: new Map() }
  if (!text || !text.trim()) { unit.rows = rows; return }
  const { local } = localSettingRows(text, yaml)
  for (const { id, row } of local) {
    if (!id || row.disabled === true) continue
    if (!isPlain(row.config) || Object.keys(row.config).length === 0) continue
    if (isProtectedSettingId(id)) {
      rows.appSettings.set(id, { id, entryId: id, name: row.name || null, protected: true })
      continue
    }
    if (isOfficialSettingRow(id, row)) {
      rows.appSettings.set(id, { id, entryId: id, name: row.name || null, config: row.config })
    } else {
      const pluginId = row.name || id
      rows.pluginConfig.set(id, { id: pluginId, entryId: id, name: row.name || null, config: row.config })
    }
  }
  unit.rows = rows
}

function collectPresets(unit) {
  const root = path.join(unit.home, '.agent-presets')
  const out = new Map()
  let st
  try { st = fs.lstatSync(root, { throwIfNoEntry: false }) } catch { return out }
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return out
  let total = 0
  const walk = (dir, prefix) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      const abs = path.join(dir, ent.name)
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name
      let s
      try { s = fs.lstatSync(abs) } catch { continue }
      if (s.isSymbolicLink()) continue
      if (s.isDirectory()) { walk(abs, rel); continue }
      if (!s.isFile() || s.nlink !== 1 || s.size > MAX_PRESET_BYTES || total + s.size > MAX_PRESET_TOTAL) continue
      let buf
      try { buf = fs.readFileSync(abs) } catch { continue }
      total += buf.length
      const text = buf.toString('utf8')
      const isText = Buffer.from(text, 'utf8').equals(buf)
      out.set(rel, { buf, protected: isText ? CRED_RE.test(text) : false })
    }
  }
  walk(root, '')
  return out
}

function canonicalDataRel(unit, pluginId, type, file) {
  if (ADAPTERS.has(pluginId)) {
    const active = unit.active
    const viaHub = !active.has(pluginId)
    return viaHub ? `plugin-data/${HUB}/${type}/${file}` : `plugin-data/${pluginId}/${file}`
  }
  return `plugin-data/${pluginId}/${file}`
}

function alternateDataRel(pluginId, type, file, canonical) {
  if (!ADAPTERS.has(pluginId)) return null
  const direct = `plugin-data/${pluginId}/${file}`
  const hub = `plugin-data/${HUB}/${type}/${file}`
  return canonical === direct ? hub : direct
}

function collectData(unit, forTarget) {
  const pluginIds = new Set([...ADAPTERS.keys()])
  for (const b of unit.bundles) if (typeof b === 'string' && b) pluginIds.add(b)
  for (const row of unit.rows.pluginConfig.values()) for (const n of [row.id, row.name]) if (typeof n === 'string' && n) pluginIds.add(n)
  if (unit.kind === 'space' && unit.record && Array.isArray(unit.record.plugins)) for (const p of unit.record.plugins) if (typeof p === 'string' && p) pluginIds.add(p)

  const setProtected = (group, key, pluginId, type, file, label) => {
    unit.data[group].set(key, { group, key, id: pluginId, name: pluginId, type, file, label, protected: true })
  }
  const setItem = (group, key, pluginId, type, file, label, data, foundRel) => {
    unit.data[group].set(key, { group, key, id: pluginId, name: pluginId, type, file, label, data, foundRel })
  }

  for (const pluginId of pluginIds) {
    if (ADAPTERS.has(pluginId)) {
      const [type, file] = ADAPTERS.get(pluginId)
      const group = type === 'prompts' ? 'prompts' : type === 'picker' ? 'favorites' : 'templates'
      const key = `${group}|${pluginId}|${type}|${file}`
      const label = `${type}/${file}`
      const canonical = canonicalDataRel(unit, pluginId, type, file)
      const candidates = [canonical]
      if (!forTarget) {
        const alt = alternateDataRel(pluginId, type, file, canonical)
        if (alt && alt !== canonical) candidates.push(alt)
      }
      let buf = null, foundRel = null
      try {
        for (const rel of candidates) {
          const got = readUnder(unit.home, rel)
          if (got) { buf = got; foundRel = rel; break }
        }
      } catch (err) {
        unit.dataErrors.set(key, err.message || 'invalid-or-linked')
        continue
      }
      if (!buf) continue
      let data
      try { data = parseDataDoc(type, parseJsonText(buf)) } catch {
        unit.dataErrors.set(key, 'invalid-json-or-schema')
        continue
      }
      if (data === null) continue
      if (!portableValue(data)) { setProtected(group, key, pluginId, type, file, label); continue }
      setItem(group, key, pluginId, type, file, label, data, foundRel)
      continue
    }
    if (pluginId === HUB) continue
    for (const file of GENERIC_FILES) {
      const rel = `plugin-data/${pluginId}/${file}`
      const key = `pluginData|${pluginId}|${file}`
      let buf
      try { buf = readUnder(unit.home, rel) } catch (err) { unit.dataErrors.set(key, err.message || 'invalid-or-linked'); continue }
      if (!buf) continue
      let data
      try { data = parseDataDoc(undefined, parseJsonText(buf)) } catch {
        unit.dataErrors.set(key, 'invalid-json-or-schema')
        continue
      }
      if (data === null) continue
      if (!portableValue(data)) { setProtected('pluginData', key, pluginId, undefined, file, file); continue }
      setItem('pluginData', key, pluginId, undefined, file, file, data, rel)
    }
  }
}

function collectMainBundles(unit) {
  try {
    const buf = readUnder(unit.home, PROFILE_PKG.main(unit.home))
    if (!buf) return []
    const pkg = parseJsonText(buf)
    return Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles.filter((x) => typeof x === 'string' && x) : []
  } catch { return [] }
}

function collectUnit(refId, { doc, mainHome, yaml, forTarget = false, snapshot = null }) {
  if (refId === 'blank' || refId === 'empty' || refId === 'none') {
    return emptyUnit({ id: 'blank', kind: 'blank', name: '空白', home: null, record: null, profileKind: null })
  }
  if (refId === 'pool' || refId === 'public' || refId === 'default') {
    const unit = emptyUnit({ id: 'pool', kind: 'pool', name: '公共默认', home: null, record: null, profileKind: null })
    let snap = snapshot
    if (!snap) {
      try {
        const buf = readUnder(mainHome, 'plugin-data/dsh-isolated-workspaces/public-default.json')
        if (buf) snap = parseJsonText(buf)
      } catch { /* unavailable */ }
    }
    if (!snap || typeof snap !== 'object') throw new Error('公共默认来源不可用 / Public default source unavailable')
    applySnapshot(unit, snap)
    return unit
  }
  if (refId === 'main') {
    if (!doc) { /* main source only needs files */ }
    const mainProfileKind = resolveMainProfileName(mainHome)
    const unit = emptyUnit({ id: 'main', kind: 'main', name: '主界面', home: mainHome, record: null, profileKind: mainProfileKind })
    unit.patchRaw = readUnder(mainHome, PROFILE_FILES.main(mainHome))
    ingestRows(unit, unit.patchRaw ? unit.patchRaw.toString('utf8') : '', yaml)
    unit.bundles = collectMainBundles(unit)
    unit.active = new Set(unit.bundles)
    collectData(unit, forTarget)
    unit.presets = collectPresets(unit)
    return unit
  }
  const record = doc && doc.spaces ? doc.spaces[refId] : null
  if (!record) throw new Error(`未找到工作空间：${refId}`)
  const spaceHome = resolveSpaceHome(mainHome, refId)
  const unit = emptyUnit({ id: refId, kind: 'space', name: record.name || refId, home: spaceHome, record, profileKind: 'web' })
  unit.patchRaw = readUnder(spaceHome, PROFILE_FILES.space)
  ingestRows(unit, unit.patchRaw ? unit.patchRaw.toString('utf8') : '', yaml)
  unit.bundles = Array.isArray(record.plugins) ? record.plugins.slice() : []
  unit.active = new Set(unit.bundles)
  collectData(unit, forTarget)
  unit.presets = collectPresets(unit)
  const c = isPlain(record.context) ? record.context : {}
  unit.context = {
    spacePrompt: typeof c.spacePrompt === 'string' ? c.spacePrompt : '',
    mandatoryBlocks: Array.isArray(c.mandatoryBlocks) ? c.mandatoryBlocks : [],
    sourceOverrides: isPlain(c.sourceOverrides) ? c.sourceOverrides : {},
    guideSkillExtra: typeof record.guideSkillExtra === 'string' ? record.guideSkillExtra : '',
  }
  return unit
}

function applySnapshot(unit, snap) {
  // 文档化的最小公共默认快照：{ rows:[{id,name?,config}], data:[{group,pluginId,type?,file?,data}], presets:{rel:text}, context:{...} }
  const rows = Array.isArray(snap.rows) ? snap.rows : []
  for (const row of rows) {
    if (!isPlain(row) || typeof row.id !== 'string' || !isPlain(row.config) || !Object.keys(row.config).length) continue
    if (isProtectedSettingId(row.id)) { unit.rows.appSettings.set(row.id, { id: row.id, entryId: row.id, name: row.name || null, protected: true }); continue }
    if (isOfficialSettingRow(row.id, row)) unit.rows.appSettings.set(row.id, { id: row.id, entryId: row.id, name: row.name || null, config: row.config })
    else unit.rows.pluginConfig.set(row.id, { id: row.name || row.id, entryId: row.id, name: row.name || null, config: row.config })
  }
  const dataList = Array.isArray(snap.data) ? snap.data : []
  for (const item of dataList) {
    if (!isPlain(item)) continue
    const group = FIELD_IDS.has(item.group) ? item.group : null
    if (!group || !['pluginData', 'templates', 'prompts', 'favorites'].includes(group)) continue
    if (typeof item.pluginId !== 'string' || !item.pluginId) continue
    const type = group === 'templates' ? item.type : group === 'prompts' ? 'prompts' : group === 'favorites' ? 'picker' : undefined
    const file = item.file || (type ? (ADAPTERS.get(item.pluginId)?.[1] || `${type}.json`) : 'settings.json')
    const key = group === 'pluginData' ? `pluginData|${item.pluginId}|${file}` : `${group}|${item.pluginId}|${type}|${file}`
    const label = type ? `${type}/${file}` : file
    let data = item.data
    try { data = parseDataDoc(type, data) } catch { continue }
    if (data === null || data === undefined) continue
    if (!portableValue(data)) { unit.data[group].set(key, { group, key, id: item.pluginId, name: item.pluginId, type, file, label, protected: true }); continue }
    unit.data[group].set(key, { group, key, id: item.pluginId, name: item.pluginId, type, file, label, data, foundRel: null })
  }
  if (isPlain(snap.presets)) {
    for (const [rel, text] of Object.entries(snap.presets)) {
      if (typeof text !== 'string') continue
      try { assertRelParts(rel) } catch { continue }
      const buf = Buffer.from(text, 'utf8')
      unit.presets.set(rel, { buf, protected: CRED_RE.test(text) })
    }
  }
  if (isPlain(snap.context)) {
    unit.context = {
      spacePrompt: typeof snap.context.spacePrompt === 'string' ? snap.context.spacePrompt : '',
      mandatoryBlocks: Array.isArray(snap.context.mandatoryBlocks) ? snap.context.mandatoryBlocks : [],
      sourceOverrides: isPlain(snap.context.sourceOverrides) ? snap.context.sourceOverrides : {},
      guideSkillExtra: typeof snap.context.guideSkillExtra === 'string' ? snap.context.guideSkillExtra : '',
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 5. 差异计算
// ═══════════════════════════════════════════════════════════════════════

function diffObject({ group, aliases, srcClean, srcProtected, targetObj, targetExists, whole, selection, opts, overwrite = false }) {
  const fields = []
  const srcLeaves = flattenLeaves(srcClean || {})
  const seen = new Set()
  for (const leaf of srcLeaves) {
    seen.add(leaf.path)
    let change
    if (!targetExists || !isPlain(targetObj)) change = 'add'
    else {
      const got = getAt(targetObj, leaf.segs)
      change = !got.exists ? 'add' : (isDeepStrictEqual(got.value, leaf.value) ? 'same' : 'modify')
    }
    fields.push({ segs: leaf.segs, path: leaf.path, change, value: leaf.value })
  }
  const protSeen = new Set()
  for (const p of srcProtected || []) {
    if (protSeen.has(p.path)) continue
    protSeen.add(p.path)
    fields.push({ segs: p.segs, path: p.path, change: 'protected', protected: true })
  }
  if (whole && overwrite && targetExists && isPlain(targetObj)) {
    const tSan = sanitizeLoose(targetObj, opts)
    for (const leaf of flattenLeaves(tSan.clean)) {
      if (seen.has(leaf.path) || protSeen.has(leaf.path)) continue
      fields.push({ segs: leaf.segs, path: leaf.path, change: 'remove' })
    }
  }
  for (const f of fields) f.selected = f.protected ? false : selection.isSelected(group, aliases, f.path)
  return { fields, srcLeaves }
}

function computeDesired({ fields, targetObj, targetExists, whole, overwrite, san, opts }) {
  const effective = fields.filter((f) => f.selected && ['add', 'modify', 'remove'].includes(f.change))
  if (!effective.length) return { changed: false }
  let desired
  if (whole && overwrite) {
    const tSan = targetExists && isPlain(targetObj) ? sanitizeLoose(targetObj, opts) : { clean: {}, protectedList: [] }
    const keep = pickPaths(targetObj || {}, tSan.protectedList.map((p) => p.segs).filter((s) => s.length && !s.includes('[]')))
    const base = isPlain(keep) ? clone(keep) : {}
    const merged = mergePortable(base, clone(san.clean || {}))
    desired = isPlain(merged) ? merged : clone(san.clean || {})
  } else {
    desired = targetExists && isPlain(targetObj) ? clone(targetObj) : {}
    for (const f of effective) {
      if (f.change === 'remove') unsetAt(desired, f.segs)
      else setAt(desired, f.segs, clone(f.value))
    }
  }
  if (targetExists && isDeepStrictEqual(desired, targetObj)) return { changed: false, desired }
  return { changed: true, desired }
}

function makeItem({ group, id, name, entryId, label, fields, targetExists, extra = {} }) {
  const counts = { add: 0, modify: 0, remove: 0, same: 0, protected: 0, selected: 0 }
  for (const f of fields) {
    if (counts[f.change] !== undefined) counts[f.change]++
    if (f.selected && ['add', 'modify', 'remove'].includes(f.change)) counts.selected++
  }
  let change
  if (counts.add + counts.modify + counts.remove > 0) change = targetExists ? 'modify' : 'add'
  else if (counts.protected > 0) change = 'protected'
  else change = 'same'
  return {
    group, id,
    ...(name ? { name } : {}),
    ...(entryId ? { entryId } : {}),
    ...(label ? { label } : {}),
    ...extra,
    change,
    selected: counts.selected > 0,
    counts,
    fields: fields.map((f) => ({ path: f.path, change: f.change, selected: !!f.selected, ...(f.protected ? { protected: true } : {}) })),
  }
}

function selectedFieldPaths(items) {
  const out = []
  for (const item of items) {
    for (const f of item.fields) {
      if (f.selected && ['add', 'modify', 'remove'].includes(f.change)) {
        out.push(`${item.group}:${item.id}${item.label ? `/${item.label}` : ''}#${f.path}`)
      }
    }
  }
  return out
}

function protectedItem(group, id, name, extra = {}) {
  const fields = [{ path: '*', change: 'protected', protected: true, selected: false, segs: [] }]
  return makeItem({ group, id, name: name || id, fields, targetExists: false, extra: { ...extra, change: 'protected' } })
}

// ═══════════════════════════════════════════════════════════════════════
// 6. 目标计划
// ═══════════════════════════════════════════════════════════════════════

function planRowItem(group, srcRow, targetUnit, selection, overwrite) {
  const aliases = [...new Set([srcRow.id, srcRow.entryId, srcRow.name].filter((x) => typeof x === 'string' && x))]
  if (srcRow.protected) return { item: protectedItem(group, srcRow.id, srcRow.name || srcRow.id, { entryId: srcRow.entryId }), rowUpdate: null }
  const san = sanitizeSafe(srcRow.config, CONFIG_OPTS)
  if (!san.ok) return { item: protectedItem(group, srcRow.id, srcRow.name || srcRow.id, { entryId: srcRow.entryId }), rowUpdate: null }

  let tgtRow = null
  if (group === 'appSettings') tgtRow = targetUnit.rows.appSettings.get(srcRow.id) || null
  else {
    tgtRow = targetUnit.rows.pluginConfig.get(srcRow.entryId) ||
      [...targetUnit.rows.pluginConfig.values()].find((r) => srcRow.name && (r.name === srcRow.name || r.id === srcRow.name)) || null
  }
  const targetExists = !!tgtRow && !tgtRow.protected
  const targetObj = targetExists && isPlain(tgtRow.config) ? tgtRow.config : {}
  const whole = selection.itemWhole(group, aliases)
  const diff = diffObject({ group, aliases, srcClean: san.clean, srcProtected: san.protectedList, targetObj, targetExists, whole, selection, opts: CONFIG_OPTS, overwrite })
  if (!diff.fields.length) return { item: null, rowUpdate: null }
  const item = makeItem({
    group, id: srcRow.id, name: srcRow.name || srcRow.id, entryId: srcRow.entryId,
    fields: diff.fields, targetExists,
  })
  const desiredRes = computeDesired({ fields: diff.fields, targetObj, targetExists, whole, overwrite, san, opts: CONFIG_OPTS })
  let rowUpdate = null
  if (desiredRes.changed) {
    const entryId = tgtRow ? tgtRow.entryId || tgtRow.id : srcRow.entryId
    const name = targetExists ? null : (srcRow.name || (group === 'pluginConfig' ? srcRow.id : null))
    rowUpdate = { group, entryId, itemId: srcRow.id, name, config: desiredRes.desired }
  }
  return { item, rowUpdate }
}

function planDataItem(group, srcItem, targetUnit, selection, overwrite) {
  const aliases = [...new Set([
    srcItem.id, srcItem.label, `${srcItem.id}/${srcItem.file}`,
    ...(srcItem.type ? [`${srcItem.type}/${srcItem.file}`, `${srcItem.id}/${srcItem.type}/${srcItem.file}`] : []),
  ].filter(Boolean))]
  const baseInfo = { entryId: srcItem.entryId, label: srcItem.label }
  if (srcItem.protected) return { item: protectedItem(group, srcItem.id, srcItem.id, baseInfo), op: null }

  if (targetUnit.dataErrors.has(srcItem.key)) {
    // A junction may be the very thing being detached. A config-only plan
    // must neither follow nor require readable data for an unselected item.
    if (selection.selectAll || selection.rules.some(r => r.group === group && (!r.item || aliases.includes(r.item)))) {
      throw new Error(`目标插件数据格式错误：${srcItem.id}/${srcItem.label || ''}`)
    }
    return { item: protectedItem(group, srcItem.id, srcItem.id, baseInfo), op: null }
  }
  const tgtItem = targetUnit.data[group].get(srcItem.key) || null
  if (tgtItem && tgtItem.protected) {
    return { item: makeItem({ group, id: srcItem.id, name: srcItem.id, label: srcItem.label, fields: [{ path: '*', change: 'protected', protected: true, selected: false }], targetExists: true, extra: { reason: 'target-protected' } }), op: null }
  }

  if (group === 'pluginData') {
    const san = sanitizeSafe(srcItem.data, CONFIG_OPTS)
    if (!san.ok) return { item: protectedItem(group, srcItem.id, srcItem.id, baseInfo), op: null }
    const targetExists = !!tgtItem
    const targetObj = targetExists && isPlain(tgtItem.data) ? tgtItem.data : {}
    const whole = selection.itemWhole(group, aliases)
    const diff = diffObject({ group, aliases, srcClean: san.clean, srcProtected: san.protectedList, targetObj, targetExists, whole, selection, opts: CONFIG_OPTS, overwrite })
    if (!diff.fields.length) return { item: null, op: null }
    const item = makeItem({ group, id: srcItem.id, name: srcItem.id, label: srcItem.label, entryId: srcItem.entryId, fields: diff.fields, targetExists })
    const desiredRes = computeDesired({ fields: diff.fields, targetObj, targetExists, whole, overwrite, san, opts: CONFIG_OPTS })
    let op = null
    if (desiredRes.changed && isPlain(desiredRes.desired)) {
      const rel = canonicalDataRel(targetUnit, srcItem.id, srcItem.type, srcItem.file)
      const before = readUnder(targetUnit.home, rel)
      const after = Buffer.from(`${JSON.stringify(desiredRes.desired, null, 2)}\n`, 'utf8')
      if (!before || !before.equals(after)) op = { rel, before, after, label: `pluginData:${rel}` }
    }
    return { item, op }
  }

  if (group === 'templates') {
    const targetTemplates = tgtItem && isPlain(tgtItem.data?.templates) ? tgtItem.data.templates : {}
    const srcTemplates = srcItem.data.templates
    const fields = []
    for (const [tid, tpl] of Object.entries(srcTemplates)) {
      const matchId = Object.hasOwn(targetTemplates, tid) ? tid
        : Object.keys(targetTemplates).find((k) => tpl && tpl.name && targetTemplates[k]?.name === tpl.name)
      let change
      if (!matchId) change = 'add'
      else {
        const comparable = ({ id, createdAt, updatedAt, ...rest }) => rest
        change = isDeepStrictEqual(comparable(targetTemplates[matchId]), comparable(tpl)) ? 'same' : 'modify'
      }
      fields.push({ segs: ['templates', tid], path: `templates.${tid}`, change, value: tpl })
    }
    if (!fields.length) return { item: null, op: null }
    for (const f of fields) f.selected = selection.isSelected(group, aliases, f.path)
    const item = makeItem({ group, id: srcItem.id, name: srcItem.id, label: srcItem.label, fields, targetExists: !!tgtItem })
    const selectedTemplates = {}
    for (const f of fields) if (f.selected && ['add', 'modify'].includes(f.change)) selectedTemplates[f.segs[1]] = clone(f.value)
    if (!Object.keys(selectedTemplates).length) return { item, op: null }

    const rel = canonicalDataRel(targetUnit, srcItem.id, srcItem.type, srcItem.file)
    const before = readUnder(targetUnit.home, rel)
    const localObj = before ? parseJsonText(before) : null
    const defaultKey = srcItem.type === 'router' ? 'defaultTemplateId' : 'defaultId'
    const srcDefault = srcItem.data[defaultKey]
    const mergedBuf = mergePluginData({ type: srcItem.type, data: { templates: selectedTemplates } }, before)
    const mergedObj = parseJsonText(mergedBuf)
    if (!isPlain(mergedObj)) throw new Error('模板合并结果无效')
    if (localObj && localObj[defaultKey] !== undefined) mergedObj[defaultKey] = localObj[defaultKey]
    else if (!localObj && srcDefault !== undefined) mergedObj[defaultKey] = clone(srcDefault)
    if (localObj && isDeepStrictEqual(localObj, mergedObj)) return { item, op: null }
    const after = Buffer.from(`${JSON.stringify(mergedObj, null, 2)}\n`, 'utf8')
    if (before && before.equals(after)) return { item, op: null }
    return { item, op: { rel, before, after, label: `templates:${rel}` } }
  }

  if (group === 'prompts') {
    const targetItems = Array.isArray(tgtItem?.data?.items) ? tgtItem.data.items : []
    const targetTexts = new Set(targetItems.map((x) => normText(x.text)))
    const fields = []
    const seenPaths = new Set()
    for (const entry of srcItem.data.items) {
      const path = `items.${entry.n}`
      if (seenPaths.has(path)) continue
      seenPaths.add(path)
      fields.push({ segs: ['items', String(entry.n)], path, change: targetTexts.has(normText(entry.text)) ? 'same' : 'add', value: entry })
    }
    if (!fields.length) return { item: null, op: null }
    for (const f of fields) f.selected = selection.isSelected(group, aliases, f.path)
    const item = makeItem({ group, id: srcItem.id, name: srcItem.id, label: srcItem.label, fields, targetExists: !!tgtItem })
    const selected = []
    const texts = new Set()
    for (const f of fields) {
      if (!f.selected || f.change !== 'add') continue
      const key = normText(f.value.text)
      if (texts.has(key)) continue
      texts.add(key)
      selected.push(clone(f.value))
    }
    if (!selected.length) return { item, op: null }
    const rel = canonicalDataRel(targetUnit, srcItem.id, 'prompts', srcItem.file)
    const before = readUnder(targetUnit.home, rel)
    const mergedBuf = mergePluginData({ type: 'prompts', data: { items: selected } }, before)
    if (before && before.equals(mergedBuf)) return { item, op: null }
    return { item, op: { rel, before, after: mergedBuf, label: `prompts:${rel}` } }
  }

  if (group === 'favorites') {
    const targetItems = Array.isArray(tgtItem?.data) ? tgtItem.data : []
    const targetPairs = new Set(targetItems.map((x) => `${x.p}\u0000${x.m}`))
    const fields = []
    const seenPaths = new Set()
    for (const entry of srcItem.data) {
      const pair = `${entry.p}/${entry.m}`
      if (seenPaths.has(pair)) continue
      seenPaths.add(pair)
      fields.push({ segs: [entry.p, entry.m], path: `favorites.${pair}`, change: targetPairs.has(`${entry.p}\u0000${entry.m}`) ? 'same' : 'add', value: entry })
    }
    if (!fields.length) return { item: null, op: null }
    for (const f of fields) f.selected = selection.isSelected(group, aliases, f.path)
    const item = makeItem({ group, id: srcItem.id, name: srcItem.id, label: srcItem.label, fields, targetExists: !!tgtItem })
    const selected = fields.filter((f) => f.selected && f.change === 'add').map((f) => ({ p: f.value.p, m: f.value.m }))
    if (!selected.length) return { item, op: null }
    const rel = canonicalDataRel(targetUnit, srcItem.id, 'picker', srcItem.file)
    const before = readUnder(targetUnit.home, rel)
    const localRaw = before ? parseJsonText(before) : null
    const localItems = Array.isArray(localRaw) ? localRaw : (Array.isArray(localRaw?.items) ? localRaw.items : [])
    const merged = localItems.map((x) => ({ p: x.p, m: x.m }))
    const have = new Set(merged.map((x) => `${x.p}\u0000${x.m}`))
    for (const x of selected) {
      const k = `${x.p}\u0000${x.m}`
      if (!have.has(k)) { have.add(k); merged.push(x) }
    }
    if (merged.length === localItems.length) return { item, op: null }
    const afterRaw = localRaw === null ? merged : (Array.isArray(localRaw) ? merged : { ...localRaw, items: merged })
    const after = Buffer.from(`${JSON.stringify(afterRaw, null, 2)}\n`, 'utf8')
    if (before && before.equals(after)) return { item, op: null }
    return { item, op: { rel, before, after, label: `favorites:${rel}` } }
  }
  return { item: null, op: null }
}

function planTarget({ source, targetId, doc, selection, options, names, yaml }) {
  const record = doc.spaces[targetId]
  if (!record) throw new Error(`未找到目标工作空间：${targetId}`)
  if (source.id === targetId && source.kind === 'space') {
    return {
      id: targetId, name: record.name || targetId, status: 'unchanged', reason: 'same-source',
      items: [], counts: { add: 0, modify: 0, remove: 0, same: 0, protected: 0, selected: 0 },
      ops: [], recordUpdate: null, target: null,
    }
  }
  const target = collectUnit(targetId, { doc, mainHome: options.mainHome, yaml, forTarget: true })
  const items = []
  const ops = []
  const rowUpdates = []

  // 1) cordis.patch.yml 行
  for (const srcRow of source.rows.appSettings.values()) {
    const aliases = [...new Set([srcRow.id, srcRow.entryId, srcRow.name].filter(Boolean))]
    if (!matchNames(names, aliases)) continue
    const planned = planRowItem('appSettings', srcRow, target, selection, options.overwrite === true)
    if (planned.item) items.push(planned.item)
    if (planned.rowUpdate) rowUpdates.push(planned.rowUpdate)
  }
  for (const srcRow of source.rows.pluginConfig.values()) {
    const aliases = [...new Set([srcRow.id, srcRow.entryId, srcRow.name].filter(Boolean))]
    if (!matchNames(names, aliases)) continue
    const planned = planRowItem('pluginConfig', srcRow, target, selection, options.overwrite === true)
    if (planned.item) items.push(planned.item)
    if (planned.rowUpdate) rowUpdates.push(planned.rowUpdate)
  }

  // 2) 插件数据 / 模板 / 提示词方案 / 收藏（模板与收藏单列，按 group 分开）
  for (const group of ['pluginData', 'templates', 'prompts', 'favorites']) {
    for (const srcItem of source.data[group].values()) {
      const aliases = [...new Set([
        srcItem.id, srcItem.label, `${srcItem.id}/${srcItem.file}`,
        ...(srcItem.type ? [`${srcItem.type}/${srcItem.file}`, `${srcItem.id}/${srcItem.type}/${srcItem.file}`] : []),
      ].filter(Boolean))]
      if (!matchNames(names, aliases)) continue
      const planned = planDataItem(group, srcItem, target, selection, options.overwrite === true)
      if (planned.item) items.push(planned.item)
      if (planned.op) ops.push(planned.op)
    }
  }

  // 3) 预设文件
  for (const [rel, p] of source.presets) {
    const aliases = [...new Set([rel, path.posix.basename(rel), `.agent-presets/${rel}`])]
    if (!matchNames(names, aliases)) continue
    const tgtP = target.presets.get(rel) || null
    if (p.protected || (tgtP && tgtP.protected)) {
      items.push(makeItem({
        group: 'presets', id: rel, name: rel, fields: [{ segs: [], path: 'content', change: 'protected', protected: true, selected: false }],
        targetExists: !!tgtP, extra: tgtP?.protected ? { reason: 'target-protected' } : {},
      }))
      continue
    }
    let change
    if (!tgtP) change = 'add'
    else change = tgtP.buf.equals(p.buf) ? 'same' : 'modify'
    const fields = [{ segs: [], path: 'content', change, value: p.buf }]
    fields[0].selected = selection.isSelected('presets', aliases, 'content')
    const item = makeItem({ group: 'presets', id: rel, name: rel, fields, targetExists: !!tgtP })
    items.push(item)
    if (fields[0].selected && ['add', 'modify'].includes(change)) {
      const targetRel = `.agent-presets/${rel}`
      const before = readUnder(target.home, targetRel)
      if (!before || !before.equals(p.buf)) ops.push({ rel: targetRel, before, after: p.buf, label: `presets:${rel}` })
    }
  }

  // 4) 空间提示词/指令上下文（仅空间来源；主界面/空白没有空间上下文）
  let recordUpdate = null
  if (source.context && target.kind === 'space') {
    const aliases = ['context', 'context:spacePrompt', 'spacePrompt', 'guideSkillExtra', 'mandatoryBlocks', 'sourceOverrides']
    if (matchNames(names, aliases)) {
      const targetCtx = {
        spacePrompt: typeof target.record.context?.spacePrompt === 'string' ? target.record.context.spacePrompt : '',
        mandatoryBlocks: Array.isArray(target.record.context?.mandatoryBlocks) ? target.record.context.mandatoryBlocks : [],
        sourceOverrides: isPlain(target.record.context?.sourceOverrides) ? target.record.context.sourceOverrides : {},
        guideSkillExtra: typeof target.record.guideSkillExtra === 'string' ? target.record.guideSkillExtra : '',
      }
      if (!portableValue(source.context)) {
        items.push(protectedItem('context', 'context', 'context'))
      } else {
        const whole = selection.itemWhole('context', aliases)
        const diff = diffObject({
          group: 'context', aliases, srcClean: clone(source.context), srcProtected: [],
          targetObj: targetCtx, targetExists: true, whole, selection, opts: CONTEXT_OPTS, overwrite: options.overwrite === true,
        })
        if (diff.fields.length) {
          const item = makeItem({ group: 'context', id: 'context', name: 'context', fields: diff.fields, targetExists: true })
          items.push(item)
          const desiredRes = computeDesired({
            fields: diff.fields, targetObj: targetCtx, targetExists: true, whole,
            overwrite: options.overwrite === true,
            san: { ok: true, clean: clone(source.context), protectedList: [] }, opts: CONTEXT_OPTS,
          })
          if (desiredRes.changed && isPlain(desiredRes.desired)) {
            const d = desiredRes.desired
            const newContext = {
              spacePrompt: typeof d.spacePrompt === 'string' ? d.spacePrompt : '',
              mandatoryBlocks: Array.isArray(d.mandatoryBlocks) ? clone(d.mandatoryBlocks) : [],
              sourceOverrides: isPlain(d.sourceOverrides) ? clone(d.sourceOverrides) : {},
            }
            const newGuide = typeof d.guideSkillExtra === 'string' ? d.guideSkillExtra : ''
            const curContext = isPlain(target.record.context) ? target.record.context : {}
            const oldCtxNorm = {
              spacePrompt: typeof curContext.spacePrompt === 'string' ? curContext.spacePrompt : '',
              mandatoryBlocks: Array.isArray(curContext.mandatoryBlocks) ? curContext.mandatoryBlocks : [],
              sourceOverrides: isPlain(curContext.sourceOverrides) ? curContext.sourceOverrides : {},
            }
            const oldGuide = typeof target.record.guideSkillExtra === 'string' ? target.record.guideSkillExtra : ''
            if (!isDeepStrictEqual(oldCtxNorm, newContext) || oldGuide !== newGuide) {
              const now = nowIso()
              const beforeRec = { context: clone(oldCtxNorm), guideSkillExtra: oldGuide, updatedAt: target.record.updatedAt || null }
              // 记录本身由 registry 规范化；这里只改本次选中的上下文/指令字段与时间戳，保留其余全部字段。
              const newRecord = { ...target.record, context: newContext, guideSkillExtra: newGuide, updatedAt: now }
              const afterRec = { context: clone(newRecord.context), guideSkillExtra: newRecord.guideSkillExtra, updatedAt: newRecord.updatedAt }
              recordUpdate = { id: targetId, before: beforeRec, after: afterRec, record: newRecord }
              const workspaceBefore = readUnder(target.home, 'workspace.json')
              const workspaceAfter = Buffer.from(`${JSON.stringify(newRecord, null, 2)}\n`, 'utf8')
              if (!workspaceBefore || !workspaceBefore.equals(workspaceAfter)) {
                ops.push({ rel: 'workspace.json', before: workspaceBefore, after: workspaceAfter, label: 'workspace.json' })
              }
            }
          }
        }
      }
    }
  }

  // 5) 生成 cordis.patch.yml 合并文本（所有选择先规划、后写入）
  if (rowUpdates.length) {
    if (!yaml || typeof yaml.Document !== 'function') throw new Error('无法加载内置 yaml 模块')
    const rel = PROFILE_FILES.space
    const before = target.patchRaw
    const existing = before ? before.toString('utf8') : ''
    const yamlDoc = new yaml.Document()
    const incoming = rowUpdates.map((u) => {
      const node = { id: u.entryId }
      if (u.name) node.name = u.name
      node.config = clone(u.config)
      return yamlDoc.createNode(node)
    })
    const merged = mergeAppSettings(existing, yaml, incoming)
    if (merged.text !== existing) {
      ops.push({ rel, before, after: Buffer.from(merged.text, 'utf8'), label: 'cordis.patch.yml' })
    }
  }

  const counts = { add: 0, modify: 0, remove: 0, same: 0, protected: 0, selected: 0 }
  for (const item of items) for (const k of Object.keys(counts)) counts[k] += item.counts[k] || 0
  const status = ops.length || recordUpdate ? 'ready' : 'unchanged'
  return {
    id: targetId,
    name: record.name || targetId,
    status,
    ...(status === 'unchanged' && items.length === 0 ? { reason: 'no-matching-items' } : {}),
    items, counts, ops, recordUpdate, target,
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 7. 备份与撤销
// ═══════════════════════════════════════════════════════════════════════

const BACKUP_ID_RE = /^sync-\d{13}-[a-f0-9]{6}$/

function backupsRoot(mainHome) {
  return path.join(workspacesDataRoot(mainHome), 'sync-backups')
}

export function listSyncBackups({ mainHome } = {}) {
  if (!mainHome) throw new Error('缺少主目录 / Missing mainHome')
  const root = backupsRoot(mainHome)
  if (!fs.existsSync(root)) return []
  const out = []
  for (const name of fs.readdirSync(root)) {
    if (!BACKUP_ID_RE.test(name)) continue
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(root, name, 'manifest.json'), 'utf8'))
      out.push({
        backupId: name,
        createdAt: manifest.createdAt || null,
        sourceId: manifest.sourceId || null,
        status: manifest.status || 'applied',
        targets: Array.isArray(manifest.targets) ? manifest.targets.map((t) => t.id) : [],
      })
    } catch { /* ignore broken backup */ }
  }
  return out.sort((a, b) => b.backupId.localeCompare(a.backupId))
}

function createBackup(mainHome, backupId, sourceId, activePlans) {
  const root = backupsRoot(mainHome)
  safeEnsureDir(path.dirname(root))
  safeEnsureDir(root, backupId)
  const dir = path.join(root, backupId)
  safeEnsureDir(dir, 'files')
  safeEnsureDir(dir, 'records')
  const manifest = {
    version: 1, backupId, createdAt: nowIso(), sourceId, status: 'applying', targets: [],
  }
  for (const plan of activePlans) {
    const tMan = { id: plan.id, name: plan.name, files: [], record: null }
    for (let i = 0; i < plan.ops.length; i++) {
      const op = plan.ops[i]
      let stored = null
      if (op.before) {
        stored = `files/${plan.id}-${i}.before`
        fs.writeFileSync(path.join(dir, stored), op.before, { flag: 'wx', mode: 0o600 })
      }
      tMan.files.push({
        rel: op.rel, label: op.label || op.rel, hasBefore: !!op.before,
        beforeHash: op.before ? digest(op.before) : null,
        afterHash: op.after ? digest(op.after) : null,
        stored,
      })
    }
    if (plan.recordUpdate) {
      const ru = plan.recordUpdate
      const recordStored = `records/${plan.id}.json`
      const data = Buffer.from(`${JSON.stringify({ before: ru.before, after: ru.after, updatedAt: ru.after.updatedAt }, null, 2)}\n`, 'utf8')
      fs.writeFileSync(path.join(dir, recordStored), data, { flag: 'wx', mode: 0o600 })
      tMan.record = {
        stored: recordStored,
        beforeHash: digest(Buffer.from(JSON.stringify(ru.before))),
        afterHash: digest(Buffer.from(JSON.stringify(ru.after))),
      }
    }
    manifest.targets.push(tMan)
  }
  writeJsonAtomic(path.join(dir, 'manifest.json'), manifest)
  return manifest
}

function rollbackFromBackup(opts, registry) {
  const mainHome = opts.mainHome
  let backupId = typeof opts.backupId === 'string' ? opts.backupId.trim() : ''
  if (!backupId) {
    const latest = listSyncBackups({ mainHome })[0]
    backupId = latest?.backupId || ''
  }
  if (!backupId || !BACKUP_ID_RE.test(backupId)) {
    return { ok: false, action: 'rollback', backupId: backupId || null, error: '未找到可回滚的同步备份 / No sync backup found', targets: [] }
  }
  const root = backupsRoot(mainHome)
  const dir = path.join(root, backupId)
  let manifest
  try {
    const st = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Error('missing')
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    if (manifest?.version !== 1 || manifest.backupId !== backupId || !Array.isArray(manifest.targets)) throw new Error('invalid')
  } catch {
    return { ok: false, action: 'rollback', backupId, error: '同步备份不存在或已损坏 / Backup missing or invalid', targets: [] }
  }
  const filter = opts.targetIds !== undefined && opts.targetIds !== null
    ? new Set(Array.isArray(opts.targetIds) ? opts.targetIds : [opts.targetIds])
    : null
  const doc = registry.load()
  const tasks = []
  const results = []
  for (const t of manifest.targets) {
    if (filter && !filter.has(t.id)) continue
    const record = doc.spaces?.[t.id]
    if (!record) { results.push({ id: t.id, name: t.name || t.id, status: 'conflict', reason: '目标空间已不存在' }); continue }
    const spaceHome = resolveSpaceHome(mainHome, t.id)
    const restoreOps = []
    let conflict = null
    for (const f of t.files) {
      let cur
      try { cur = readUnder(spaceHome, f.rel) } catch { conflict = `回滚目标路径异常：${f.rel}`; break }
      const curHash = digest(cur)
      if (f.hasBefore) {
        if (cur && curHash === f.beforeHash) continue // 已是旧值
        if (!cur || curHash !== f.afterHash) { conflict = `文件在同步后已被修改：${f.rel}`; break }
        let beforeBuf
        try { beforeBuf = fs.readFileSync(path.join(dir, f.stored)) } catch { conflict = '备份文件缺失'; break }
        if (digest(beforeBuf) !== f.beforeHash) { conflict = '备份文件校验失败'; break }
        restoreOps.push({ rel: f.rel, before: cur, after: beforeBuf })
      } else {
        if (!cur) continue
        if (curHash !== f.afterHash) { conflict = `文件在同步后已被修改：${f.rel}`; break }
        restoreOps.push({ rel: f.rel, before: cur, after: null })
      }
    }
    let recRestore = null
    if (!conflict && t.record) {
      try {
        const rd = JSON.parse(fs.readFileSync(path.join(dir, t.record.stored), 'utf8'))
        const curCtx = isPlain(record.context) ? {
          spacePrompt: typeof record.context.spacePrompt === 'string' ? record.context.spacePrompt : '',
          mandatoryBlocks: Array.isArray(record.context.mandatoryBlocks) ? record.context.mandatoryBlocks : [],
          sourceOverrides: isPlain(record.context.sourceOverrides) ? record.context.sourceOverrides : {},
        } : { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} }
        const curGuide = typeof record.guideSkillExtra === 'string' ? record.guideSkillExtra : ''
        const curAfter = { context: curCtx, guideSkillExtra: curGuide, updatedAt: record.updatedAt || null }
        if (JSON.stringify(curAfter) === JSON.stringify(rd.after)) {
          if (JSON.stringify(curAfter) !== JSON.stringify(rd.before)) recRestore = { before: rd.before, after: rd.after }
        } else if (JSON.stringify(curAfter) !== JSON.stringify(rd.before)) {
          conflict = '提示词/指令配置在同步后已被修改'
        }
      } catch { conflict = '记录备份损坏' }
    }
    if (conflict) { results.push({ id: t.id, name: t.name || t.id, status: 'conflict', reason: conflict }); continue }
    tasks.push({ t, spaceHome, restoreOps, recRestore, changed: restoreOps.length > 0 || !!recRestore })
  }
  if (results.some((r) => r.status === 'conflict')) {
    return { ok: false, action: 'rollback', backupId, error: '存在冲突，未执行回滚 / Conflicts found; nothing restored', targets: results }
  }
  const applied = []
  let recordChanged = false
  try {
    for (const task of tasks) {
      if (!task.changed) { results.push({ id: task.t.id, name: task.t.name || task.t.id, status: 'unchanged' }); continue }
      if (task.restoreOps.length) {
        withSettingLock(task.spaceHome, () => {
          commitSettingFiles(task.spaceHome, task.restoreOps.map((op) => ({
            file: path.join(task.spaceHome, op.rel), before: op.before, after: op.after,
          })))
        })
      }
      if (task.recRestore) {
        const rec = doc.spaces[task.t.id]
        if (rec) {
          rec.context = clone(task.recRestore.before.context)
          rec.guideSkillExtra = task.recRestore.before.guideSkillExtra
          if (task.recRestore.before.updatedAt !== undefined) rec.updatedAt = task.recRestore.before.updatedAt
          recordChanged = true
        }
      }
      applied.push(task)
      results.push({ id: task.t.id, name: task.t.name || task.t.id, status: 'restored', files: task.restoreOps.length, record: !!task.recRestore })
    }
    if (recordChanged) registry.save(doc)
  } catch (err) {
    // 回退已恢复文件（记录只在最后一次性保存，失败时磁盘注册表尚未改变）。
    for (const task of applied.reverse()) {
      if (!task.restoreOps.length) continue
      try {
        withSettingLock(task.spaceHome, () => {
          commitSettingFiles(task.spaceHome, task.restoreOps.map((op) => ({
            file: path.join(task.spaceHome, op.rel), before: op.after, after: op.before,
          })))
        })
      } catch { /* report below */ }
    }
    return { ok: false, action: 'rollback', backupId, error: `回滚失败：${err.message}`, targets: results }
  }
  return {
    ok: true, action: 'rollback', backupId,
    restoredCount: results.filter((r) => r.status === 'restored').length,
    targets: results,
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 8. 主入口
// ═══════════════════════════════════════════════════════════════════════

function publicTargetPlan(plan) {
  return {
    id: plan.id, name: plan.name, status: plan.status,
    ...(plan.reason ? { reason: plan.reason } : {}),
    items: plan.items,
    counts: plan.counts,
    files: plan.ops.map((op) => op.rel),
    record: !!plan.recordUpdate,
  }
}

function normalizeTargets(targetIds) {
  const list = typeof targetIds === 'string' ? [targetIds] : (Array.isArray(targetIds) ? targetIds : [])
  if (!list.length) throw new Error('缺少同步目标 / Missing targetIds')
  const out = []
  for (const id of list) {
    if (typeof id !== 'string' || !id.trim()) throw new Error('同步目标无效 / Invalid target id')
    const tid = id.trim()
    if (tid === 'main') throw new Error('主界面不可作为同步目标 / Main cannot be a sync target')
    if (!out.includes(tid)) out.push(tid)
  }
  return out
}

export function syncResourceConfig(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const action = opts.action === undefined ? 'preview' : opts.action
  if (!['preview', 'apply', 'rollback'].includes(action)) throw new Error(`未知同步动作：${action}`)
  const mainHome = typeof opts.mainHome === 'string' && opts.mainHome.trim() ? opts.mainHome.trim() : ''
  if (!mainHome) throw new Error('缺少主目录 mainHome / Missing mainHome')
  const registry = opts.registry
  if (!registry || typeof registry.load !== 'function' || typeof registry.save !== 'function') {
    throw new Error('缺少工作区注册表 registry / Missing workspace registry')
  }

  if (action === 'rollback') return rollbackFromBackup(opts, registry)

  const yaml = getYamlModule(opts.installAnchor || null)
  if (!yaml) throw new Error('无法加载内置 yaml 模块 / YAML module unavailable')
  const doc = registry.load()
  const sourceId = typeof opts.sourceId === 'string' && opts.sourceId.trim() ? opts.sourceId.trim() : 'main'
  const snapshot = isPlain(opts.sourceSnapshot) ? opts.sourceSnapshot : null
  const source = collectUnit(sourceId, { doc, mainHome, yaml, forTarget: false, snapshot })
  const targetIds = normalizeTargets(opts.targetIds)
  for (const tid of targetIds) if (!Object.hasOwn(doc.spaces, tid)) throw new Error(`未找到工作空间：${tid}`)
  const names = normalizeNames(opts.names)
  const selection = makeSelection(opts)

  const plans = targetIds.map((tid) => planTarget({ source, targetId: tid, doc, selection, options: opts, names, yaml }))

  if (action === 'preview') {
    const targets = plans.map(publicTargetPlan)
    return {
      ok: true,
      action: 'preview',
      source: { id: source.id, name: source.name, kind: source.kind },
      fields: selection.describeDefault(),
      targets,
      summary: {
        targets: targets.length,
        changes: targets.filter((t) => t.status === 'ready').length,
        unchanged: targets.filter((t) => t.status === 'unchanged').length,
        protectedFields: targets.reduce((n, t) => n + t.items.reduce((m, i) => m + (i.counts?.protected || 0), 0), 0),
      },
    }
  }

  // apply：所有目标先完整规划，任何规划错误都会在写入前抛出。
  const activePlans = plans.filter((p) => p.ops.length || p.recordUpdate)
  if (!activePlans.length) {
    return {
      ok: true, action: 'apply', changed: false, backupId: null,
      targets: plans.map((p) => ({
        id: p.id, name: p.name, status: 'unchanged', ...(p.reason ? { reason: p.reason } : {}),
        files: [], record: false, appliedFields: [],
      })),
    }
  }
  const backupId = `sync-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  const manifest = createBackup(mainHome, backupId, source.id, activePlans)

  const applied = []
  let registryTouched = false
  try {
    for (const plan of activePlans) {
      withSettingLock(plan.target.home, () => {
        commitSettingFiles(plan.target.home, plan.ops.map((op) => ({
          file: path.join(plan.target.home, op.rel), before: op.before, after: op.after,
        })))
      })
      if (plan.recordUpdate) {
        doc.spaces[plan.id] = plan.recordUpdate.record
        registryTouched = true
      }
      applied.push(plan)
    }
    if (registryTouched) registry.save(doc)
  } catch (err) {
    const revertErrors = []
    for (const plan of applied.reverse()) {
      if (!plan.ops.length) continue
      try {
        withSettingLock(plan.target.home, () => {
          commitSettingFiles(plan.target.home, plan.ops.map((op) => ({
            file: path.join(plan.target.home, op.rel), before: op.after, after: op.before,
          })))
        })
      } catch (e) { revertErrors.push(`${plan.id}: ${e.message}`) }
    }
    try { manifest.status = 'failed'; manifest.error = err.message; writeJsonAtomic(path.join(backupsRoot(mainHome), backupId, 'manifest.json'), manifest) } catch { /* ignore */ }
    const wrapped = new Error(revertErrors.length ? `${err.message}（回退异常：${revertErrors.join('; ')}）` : err.message)
    wrapped.backupId = backupId
    throw wrapped
  }

  manifest.status = 'applied'
  manifest.appliedAt = nowIso()
  try { writeJsonAtomic(path.join(backupsRoot(mainHome), backupId, 'manifest.json'), manifest) } catch { /* backup already has before data */ }

  const outcome = new Map(applied.map((p) => [p.id, p]))
  return {
    ok: true,
    action: 'apply',
    changed: true,
    backupId,
    source: { id: source.id, name: source.name, kind: source.kind },
    targets: plans.map((p) => {
      const did = outcome.get(p.id)
      if (!did) return { id: p.id, name: p.name, status: 'unchanged', ...(p.reason ? { reason: p.reason } : {}), files: [], record: false, appliedFields: [] }
      return {
        id: p.id, name: p.name, status: 'applied',
        files: p.ops.map((op) => op.rel),
        record: !!p.recordUpdate,
        appliedFields: selectedFieldPaths(p.items),
      }
    }),
    summary: {
      targets: plans.length,
      applied: applied.length,
      unchanged: plans.length - applied.length,
      backupId,
    },
  }
}

export default syncResourceConfig
