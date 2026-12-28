/** Space-owned workbench layout. Never persist field values, results or role state here. */
import fs from 'node:fs'
import path from 'node:path'
import { readRoleFile, mutateRoleFile } from '../role-library.js'

const modules = ['roles', 'presets', 'flows', 'knowledge']
const destinations = ['dashboard', ...modules]
const widgets = ['presets', 'knowledge', 'forms', 'history']
const defaults = () => ({
  name: '', icon: '', color: '#2563eb', home: 'dashboard', sidebar: [...modules], shortcuts: {},
  quick: ['roles', 'flows'], panels: [...widgets], flowIds: [],
})
const initial = () => ({ schema: 1, revision: 0, config: defaults(), previous: null })
const description = {
  list: 'Read revision, config, available flow forms, and dashboard summaries. layout reads navigation only.',
  preview: 'Use {revision,config:{...changed fields}} to review changes for this space. Arrays and shortcuts replace the entire field.',
  save: 'Same parameters as preview. Refresh on revision conflict. undo with current revision swaps the last two layouts.',
  config: { name: 'display alias, 0–48 characters', icon: 'one character, empty for automatic', color: '#RRGGBB',
    home: destinations, sidebar: modules, quick: modules, panels: widgets,
    shortcuts: 'map destinations to distinct Alt+Shift+1 … Alt+Shift+9', flowIds: 'pin up to 12 flow IDs, in order' },
  previewFlow: 'Use {id,version,inputs} from list, without credentials. Validates without execution.',
  run: 'Explicit action only. Same parameters as previewFlow. Caller and permissions unchanged. Continue paused runs in flows.',
}

function check(condition, message) {
  if (!condition) throw Error(message)
}
function record(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function sequence(value, choices, key) {
  check(Array.isArray(value) && value.length <= choices.length && new Set(value).size === value.length &&
    value.every(k => choices.includes(k)), `Invalid or duplicate dashboard ${key}`)
  return [...value]
}
function validId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id)
}
function normalize(c) {
  check(record(c) && Object.keys(c).every(k => Object.hasOwn(defaults(), k)), 'Unknown dashboard setting')
  check(typeof c.name === 'string' && c.name.length <= 48 && typeof c.icon === 'string' && [...c.icon].length <= 1 &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(c.name + c.icon), 'Invalid dashboard name or icon')
  check(typeof c.color === 'string' && /^#[\da-f]{6}$/i.test(c.color), 'Expected #RRGGBB')
  check(destinations.includes(c.home), 'Invalid dashboard home')
  check(record(c.shortcuts), 'Invalid shortcuts')
  const shortcuts = {}
  for (const [key, value] of Object.entries(c.shortcuts)) {
    check(destinations.includes(key) && typeof value === 'string' && /^Alt\+Shift\+[1-9]$/.test(value) &&
      !Object.values(shortcuts).includes(value), '快捷键重复或无效 / Invalid or duplicate shortcut')
    shortcuts[key] = value
  }
  check(Array.isArray(c.flowIds) && c.flowIds.length <= 12 && new Set(c.flowIds).size === c.flowIds.length &&
    c.flowIds.every(validId), 'Invalid or duplicate flow IDs (max 12)')
  check(!/(?:sk-|gh[pousr]_|github_pat_|sec_|AKIA)[\w-]{10,}|bearer\s+\S+|(?:api[-_ ]?key|password|token|secret|密码|密钥|令牌)\s*[:=：]/i.test([c.name, ...c.flowIds].join(' ')), 'Do not store credentials')
  return { name: c.name.trim(), icon: c.icon.trim(), color: c.color.toLowerCase(), home: c.home,
    sidebar: sequence(c.sidebar, modules, 'sidebar'), shortcuts, quick: sequence(c.quick, modules, 'quick'),
    panels: sequence(c.panels, widgets, 'panels'), flowIds: [...c.flowIds] }
}

function storage(home) {
  check(typeof home === 'string' && path.isAbsolute(home), 'Workspace home missing')
  const dir = path.join(home, 'studio', 'dashboard')
  const file = path.join(dir, 'layout.json')
  for (const item of [home, path.dirname(dir), dir, file]) {
    const info = fs.lstatSync(item, { throwIfNoEntry: false })
    if (!info && item !== home) continue
    check(info && !info.isSymbolicLink() && (item === file
      ? info.isFile() && info.nlink === 1 && info.size <= 65536 : info.isDirectory()), 'Invalid dashboard path or link')
  }
  return file
}
function verify(data) {
  check(Number.isSafeInteger(data.revision) && data.revision >= 0 && data.revision < Number.MAX_SAFE_INTEGER,
    'Invalid dashboard revision')
  data.config = normalize(data.config)
  if (data.previous !== null) data.previous = normalize(data.previous)
  return data
}
function snapshot({ revision, config, previous }) {
  return { ok: true, revision, config, canUndo: previous !== null }
}
function change(data, args) {
  check(args.revision === data.revision, '首页已更改，请刷新 / Dashboard revision conflict; refresh before saving')
  const undo = args.action === 'undo'
  check(undo ? !!data.previous : record(args.config), undo ? 'No previous layout' : 'Expected dashboard config')
  const next = undo ? data.previous : normalize({ ...data.config, ...args.config })
  const changes = Object.keys(next).filter(k => JSON.stringify(data.config[k]) !== JSON.stringify(next[k]))
    .map(key => ({ key, before: data.config[key], after: next[key] }))
  if (changes.length && args.action !== 'preview') {
    data.previous = data.config
    data.config = next
    data.revision++
  }
  return { ...snapshot(data), changes }
}

// Only transfer metadata for the panel; never relay drafts, transcripts or arbitrary module responses.
function catalog(data) {
  return {
    flows: data.flows.filter(f => validId(f.id)).map(({ id, name, version, fields, description }) =>
      ({ id, name, version, fields: fields ?? [], description })),
    runs: (data.runs ?? []).map(({ id, flowId, version, name, status, updatedAt }) =>
      ({ id, flowId, version, name, status, updatedAt }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 5),
  }
}

export function createModule(env) {
  function active() {
    check(env.spaceId && env.isAdvanced?.() === true, '请在空间详情允许角色并启用首页 / Advanced workspace required')
  }
  async function call(key, args, caller) {
    active()
    caller.signal?.throwIfAborted?.()
    const target = env.module(key)
    check(target?.dispatch, `${key} unavailable`)
    const result = await target.dispatch(args, caller)
    active()
    caller.signal?.throwIfAborted?.()
    check(env.module(key) === target, `${key} unavailable`)
    check(result?.ok, result?.error || `${key} failed`)
    return result
  }
  async function list(data, caller) {
    const view = { ...snapshot(data), defaults: defaults(), spaceId: env.spaceId,
      spaceName: env.getSpaceRecord?.()?.name || env.spaceId, flows: [], runs: [], unavailable: [] }
    const tasks = [ ['flows', 'list', catalog] ]
    if (data.config.panels.includes('presets')) {
      tasks.push(['presets', 'summary', ({ count, registered }) => ({ presets: { count, registered } })])
    }
    if (data.config.panels.includes('knowledge')) {
      tasks.push(['knowledge', 'summary', ({ enabled, referenceCount, pendingCount, ruleCount }) =>
        ({ knowledge: { enabled, referenceCount, pendingCount, ruleCount } })])
    }
    const results = await Promise.all(tasks.map(async ([key, action, select]) => {
      try { return select(await call(key, { action }, caller)) }
      catch { return null }
    }))
    active()
    caller.signal?.throwIfAborted?.()
    tasks.forEach(([key],i)=>{
      if (results[i] && env.module(key)) Object.assign(view,results[i])
      else view.unavailable.push(key)
    })
    return view
  }
  async function dispatch(args = {}, caller = {}) {
    active()
    const action = args.action ?? 'list'
    if (action === 'help' || action === 'describe') return { ok: true, actions: description }
    const file = storage(env.spaceHome)
    if (action === 'save' || action === 'undo') {
      return mutateRoleFile(file, initial(), data => change(verify(data), args))
    }
    const data = verify(readRoleFile(file, initial()))
    if (action === 'layout') {
      const { home, sidebar, shortcuts, color, name, icon } = data.config
      return { ok: true, revision: data.revision, config: { home, sidebar, shortcuts, color, name, icon } }
    }
    if (action === 'list') return list(data, caller)
    if (action === 'preview') return change(data, args)
    if (action === 'previewFlow' || action === 'run') {
      const { id, version, inputs = {} } = args
      check(['ui', 'ai'].includes(caller.source), 'Missing flow caller')
      check(validId(id) && Number.isSafeInteger(version) && version > 0 && record(inputs), 'Expected flow id, version and inputs')
      const result = await call('flows', { action: action === 'run' ? 'run' : 'preview', id, version, inputs }, caller)
      if (action === 'previewFlow') return { ok: true, dependencies: result.dependencies, nodes: result.nodes }
      const { id: runId, flowId, status, output, error } = result.run
      return { ok: true, run: { id: runId, flowId, status, output, error } }
    }
    throw Error('Unknown dashboard action; use describe')
  }
  return { dispatch }
}
