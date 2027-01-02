// Persisted DSH 0.3 settings, not a probe of a running Host. Never evaluate !!js,
// query credentials, or copy whole namespaces (even official ones) between homes.
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import * as yaml from 'yaml'
import { resolveMainProfileName, resolveSpaceHome } from './paths.js'
import { readSettingFile, changeAppSettings, localSettingRows, mergeAppSettings } from './generator.js'

const MODEL = 'subagent-model-selection-settings'
const CUA = 'ui-cua'
const names = new Map([
  [MODEL, 'tool-subagent/model-selection-settings'], [CUA, 'cua'],
  ...['agent-loop', 'subagent', 'web', 'bash-sandbox', 'pwsh-sandbox'].map(id => [id, id]),
])
const positive = n => Number.isSafeInteger(n) && n > 0
const provider = (...ids) => v => ids.includes(v)
// The base composition pins http and Bash's timeout. The loader replaces
// `config` as a unit; preserve these when introducing a sibling-only override.
const base = { web: { fetchProvider: 'http' }, 'bash-sandbox': { timeoutMs: 60000 } }
const fields = [
  ['subagent', 'maxDepth', '子智能体 · 递归层级', 'Subagents · Depth', 1, n => n === 0 || positive(n)],
  ['subagent', 'maxActiveSubagents', '子智能体 · 数量上限', 'Subagents · Active limit', 8],
  [MODEL, '', '子智能体 · 可选模型（空间管理）', 'Subagents · Model selection (space managed)', 'off'],
  ['web', 'searchProvider', '网页搜索 · 提供方', 'Web search · Provider', 'auto', provider('deepseek-search-api', 'deepseek-official')],
  ['web', 'fetchProvider', '网页获取 · 提供方', 'Web fetch · Provider', 'auto', provider('http', 'deepseek-fetch-api', 'codex-subscription-fetch-chain')],
  ['agent-loop', 'maxParallelToolCalls', 'Agent 循环 · 并行工具调用数', 'Agent loop · Parallel tool calls', 10],
  ...['pwsh', 'bash'].flatMap(shell => {
    const label = shell === 'pwsh' ? 'PowerShell' : 'Bash'
    return [
      [`${shell}-sandbox`, 'timeoutMs', `终端 · ${label} 超时 (ms)`, `Terminal · ${label} timeout (ms)`, 120000, n => positive(n) && n <= 2147483647],
      [`${shell}-sandbox`, 'maxOutputBytes', `终端 · ${label} 输出上限 (B)`, `Terminal · ${label} output limit (B)`, 64000],
    ]
  }),
  [CUA, 'enabled', '自动电脑操作 · 请在官方设置中管理', 'Computer use · Manage in official settings', 'default'],
].map(([ns, key, title, titleEn, fallback, valid = positive]) => ({
  ns, key, title, titleEn, fallback, valid, id: key ? `${ns}.${key}` : ns,
  managed: ns === MODEL || ns === CUA,
}))

const plain = node => yaml.isScalar(node) && !node.tag && !node.anchor
const safeMap = node => yaml.isMap(node) && !node.tag && !node.anchor &&
  node.items.every(p => plain(p.key) && typeof p.key.value === 'string' && p.key.value !== '<<')

// Last matching config wins. A home-level override sits above the profile;
// writing the profile in this case would produce a misleading success report.
function layer(rows, text, home) {
  const { doc, local } = localSettingRows(text, yaml)
  const editable = new Set(local.map(r => r.node))
  for (const node of doc.contents?.items ?? []) {
    if (!yaml.isMap(node)) continue
    const id = node.get('id')
    if (!names.has(id)) continue
    const state = rows.get(id) ?? {}
    rows.set(id, state)
    if (!safeMap(node) || !plain(node.get('id', true)) || node.has('insert') ||
        (node.has('name') && (!plain(node.get('name', true)) || node.get('name') !== `@deepseek-ai/dsh-${names.get(id)}`))) state.invalid = true
    if (node.has('disabled')) state.disabled = !plain(node.get('disabled', true)) || node.get('disabled') !== false
    if (!editable.has(node)) state.locked = true
    if (!node.has('config')) continue
    state.config = node.get('config', true)
    if (home) state.locked = true
  }
}

function load(root, dir, profile, current) {
  const file = (...parts) => readSettingFile(root, path.join(dir, ...parts, 'cordis.patch.yml'))?.toString('utf8') ?? ''
  const rows = new Map()
  layer(rows, current ?? file('profiles', profile), false)
  layer(rows, file(), true)
  return rows
}

function project(rows, f) {
  const state = rows?.get(f.ns)
  const cfg = state?.config
  if (!rows || state?.invalid || state?.disabled || (cfg !== undefined && !safeMap(cfg))) return null
  if (f.ns === MODEL) {
    const enabled = cfg?.get('enabled', true)
    if (!enabled) return { value: 'off', implicit: true }
    if (!plain(enabled) || typeof enabled.value !== 'boolean') return null
    const list = cfg.get('allowedModels', true)
    if (enabled.value && !yaml.isSeq(list)) return null
    return { value: enabled.value ? `on × ${list.items.length}` : 'off' }
  }
  if (!cfg?.has(f.key)) return { value: (!cfg ? base[f.ns]?.[f.key] : undefined) ?? f.fallback, implicit: true }
  const node = cfg.get(f.key, true)
  if (!plain(node)) return null
  if (f.ns === CUA) return typeof node.value === 'boolean' ? { value: node.value ? 'on' : 'off' } : null
  return f.valid(node.value) ? { value: node.value } : null
}

function describe(main, local, f) {
  const a = project(main, f), b = project(local, f)
  const status = !a || !b ? 'unknown' : f.managed || local.get(f.ns)?.locked ? 'managed'
    : a.implicit ? 'default' : a.value !== b.value ? 'different' : b.implicit ? 'default' : 'same'
  return { id: f.id, title: f.title, titleEn: f.titleEn, main: a?.value ?? '?', local: b?.value ?? '?',
    status, canSync: status === 'different', mainDefault: !!a?.implicit, localDefault: !!b?.implicit }
}

// Invalid documents yield no data from that side, including parser diagnostics
// (they may carry arbitrary profile contents). Never create a file during preview.
export function compareOfficialSettings({ mainHome, space }) {
  const dir = resolveSpaceHome(mainHome, space?.id)
  let main, local
  const mainProfileName = resolveMainProfileName(mainHome)
  try { main = load(mainHome, mainHome, mainProfileName) } catch (err) {
    console.debug('[dsh-isolated-workspaces] compareOfficialSettings main load skipped:', err?.message || err)
  }
  try { local = load(mainHome, dir, 'web') } catch (err) {
    console.debug('[dsh-isolated-workspaces] compareOfficialSettings local load skipped:', err?.message || err)
  }
  return { items: fields.map(f => describe(main, local, f)) }
}

// Edit only the last active config. Re-merging earlier, shadowed rows can revive
// stale fields. The replacements are checked integers or fixed provider literals.
function patch(text, local, changes) {
  const edits = [], added = []
  for (const [ns, values] of changes) {
    const cfg = local.get(ns)?.config
    if (!cfg) {
      added.push(new yaml.Document({ id: ns, config: { ...base[ns], ...values } }).contents)
      continue
    }
    const missing = []
    for (const [key, value] of Object.entries(values)) {
      const old = cfg.get(key, true)
      if (old) edits.push([old.range[0], old.range[1], String(value)])
      else missing.push(`${key}: ${value}`)
    }
    if (!missing.length) continue
    if (cfg.flow) {
      const start = cfg.range[0] + 1
      edits.push([start, start, missing.join(', ') + (cfg.items.length ? ', ' : '')])
    } else {
      const start = cfg.items[0].key.range[0]
      const indent = text.slice(text.lastIndexOf('\n', start - 1) + 1, start)
      if (!/^ *$/.test(indent)) throw Error('indent')
      const sep = (text.includes('\r\n') ? '\r\n' : '\n') + indent
      edits.push([start, start, missing.join(sep) + sep])
    }
  }
  for (const [a, b, value] of edits.sort((x, y) => y[0] - x[0] || y[1] - x[1])) text = text.slice(0, a) + value + text.slice(b)
  return added.length ? mergeAppSettings(text, yaml, added).text : text
}

export function syncOfficialSettings({ mainHome, space, ids, expectedItems }) {
  const dir = resolveSpaceHome(mainHome, space?.id)
  if (!Array.isArray(ids) || !ids.length || !ids.every(id => fields.some(f => f.id === id))) {
    throw Error('请明确选择有效设置项 / Select valid settings explicitly')
  }
  const selected = new Set(ids)
  const conflict = Error('选项或配置已变化，请刷新 / Options changed. Refresh and review.')
  try {
    return changeAppSettings(dir, existing => {
      const main = load(mainHome, mainHome, resolveMainProfileName(mainHome))
      const local = load(mainHome, dir, 'web', existing)
      // A competing writer may have committed while we waited for the lock.
      if (expectedItems !== undefined && !isDeepStrictEqual(expectedItems, fields.map(f => describe(main, local, f)))) throw conflict
      const changes = new Map(), applied = [], skipped = []
      for (const f of fields) {
        if (!selected.has(f.id)) continue
        const row = describe(main, local, f)
        if (!row.canSync) { skipped.push(f.id); continue }
        if (!changes.has(f.ns)) changes.set(f.ns, {})
        changes.get(f.ns)[f.key] = row.main
        applied.push(f.id)
      }
      const result = { ok: true, ids: applied, count: applied.length, skipped, snapshotId: null }
      if (!applied.length) return { result }
      const text = patch(existing, local, changes)
      const next = load(mainHome, dir, 'web', text)
      for (const f of fields) {
        const expected = project(applied.includes(f.id) ? main : local, f)?.value
        if (project(next, f)?.value !== expected) throw Error('verification')
      }
      return { result, text }
    })
  } catch (err) {
    if (err === conflict) throw err
    throw Error('同步失败，请检查档案格式、路径、并发修改和快照 / Sync failed; check profile format, paths, concurrent changes and snapshots')
  }
}
