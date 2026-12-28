













import fs from 'node:fs'
import path from 'node:path'

import { UNGROUPED_ID, PLUGIN_PREFIX, isLockedTool } from './grouping.js'


export const NEW_SESSION_PREVIEW = Symbol('new-session-preview')


export function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}


export function readJsonSafe(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    return parsed === null || typeof parsed !== 'object' ? fallback : parsed
  } catch {
    return fallback
  }
}


export function appendJsonlSafe(file, record) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
  } catch {

  }
}


export function defaultCatalog() {
  return {
    version: 1,

    plugins: {},

    unmatched: { policy: 'show-in-ungrouped' },
  }
}


export function defaultState() {
  return {
    version: 1,



    sessions: {},

    global: { hidden: [], hiddenTools: [], lazy: [], lazyTools: [] },
  }
}


























export function normalizeSessionId(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '') return null

  if (trimmed.startsWith('session-')) {
    const rest = trimmed.slice('session-'.length)

    if (rest !== '' && /^[0-9a-zA-Z]/.test(rest)) return rest
  }
  return trimmed
}










export function defaultTemplates() {
  return { version: 1, templates: {} }
}




export class StateStore {



  constructor(dataDir) {
    this.dir = dataDir
    this.catalogFile = path.join(dataDir, 'catalog.json')
    this.stateFile = path.join(dataDir, 'state.json')
    this.statsFile = path.join(dataDir, 'stats.jsonl')
    this.templatesFile = path.join(dataDir, 'templates.json')


    this.failures = []


    this.readOnly = new Set()
    const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
    const table = v => object(v) && Object.values(v).every(object)
    const open = (file, makeDefault, valid) => {
      const doc = readJsonSafe(file, null)
      if (object(doc) && valid(doc)) return doc
      const fallback = makeDefault()
      try {
        fs.mkdirSync(this.dir, { recursive: true })
        fs.writeFileSync(file, JSON.stringify(fallback, null, 2), { flag: 'wx', mode: 0o600 })
      } catch {
        this.readOnly.add(file)
        this.failures.push({ label: path.basename(file), message: '无法读取或初始化，已保护原文件；请检查后重新启用门控' })
      }
      return fallback
    }
    this.catalog = open(this.catalogFile, defaultCatalog, v => object(v.plugins))
    this.state = open(this.stateFile, defaultState, v => (v.sessions !== undefined || v.global !== undefined) &&
      (v.sessions === undefined || table(v.sessions)) && (v.global === undefined || object(v.global)))

    if (!this.state.sessions || typeof this.state.sessions !== 'object') this.state.sessions = {}
    if (!this.state.global || (!Array.isArray(this.state.global.groups) && !Array.isArray(this.state.global.hidden))) {
      this.state.global = { ...this.state.global, hidden: [] }
    }


    this.templates = open(this.templatesFile, defaultTemplates, v => table(v.templates))


    this.groupIds = []
  }


  setAllGroupIds(ids) {
    this.groupIds = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : []
  }


  safeWrite(file, value, label) {
    if (this.readOnly.has(file)) return false
    try {
      writeJsonAtomic(file, value)
      return true
    } catch (err) {
      this.failures.push({ label, message: err && err.message ? err.message : String(err) })
      return false
    }
  }













  entryOf(sessionId) {


    const key = normalizeSessionId(sessionId)
    if (key === null && sessionId !== NEW_SESSION_PREVIEW) return { key: null, entry: this.state.global }

    const own = key === null ? undefined : this.state.sessions[key] ?? this.state.sessions[`session-${key}`]
    if (own && typeof own === 'object') return { key, entry: own, source: 'session' }


    const def = this.defaultTemplateOf()
    if (def !== null) {
      return {
        key,

        entry: {
          ...(def.legacy ? { hidden: def.hidden } : { groups: def.groups, pluginGroups: def.pluginGroups }),
          hiddenTools: def.hiddenTools,
          lazy: def.lazy,
          lazyTools: def.lazyTools,
        },
        source: 'default-template',
        templateId: def.id,
        templateName: def.name,
      }
    }


    return { key, entry: this.state.global, source: 'global' }
  }


  defaultTemplateOf() {
    const id = this.templates?.defaultId
    if (typeof id !== 'string' || id === '') return null
    return this.getTemplate(id)
  }





  setDefaultTemplate(id) {
    const next = { ...this.templates }
    const defaultId = id || null
    if (defaultId === null) delete next.defaultId
    else {
      if (this.getTemplate(defaultId) === null) return { ok: false, error: '模板不存在' }
      next.defaultId = defaultId
    }
    if (!this.safeWrite(this.templatesFile, next, '写模板库')) {
      return { ok: false, error: '写模板文件失败' }
    }
    this.templates = next
    return { ok: true, defaultId }
  }


  hiddenGroupsOf(sessionId, groupIds = this.groupIds) {
    const { entry } = this.entryOf(sessionId)
    if (Array.isArray(entry?.groups)) {
      const allow = new Set(this.expandGroups(entry, groupIds))
      return new Set(groupIds.filter((g) => g !== UNGROUPED_ID && !allow.has(g)))
    }
    const list = Array.isArray(entry?.hidden) ? entry.hidden : []
    return new Set(list.filter((x) => typeof x === 'string'))
  }




  expandGroups(entry, ids) {
    if (!Array.isArray(entry?.groups)) return null
    const groups = new Set(entry.groups.filter(g => typeof g === 'string'))
    if (entry.pluginGroups !== true && ![...groups].some(g => g.startsWith(PLUGIN_PREFIX))) {
      for (const id of ids) if (id.startsWith(PLUGIN_PREFIX) && !Object.hasOwn(this.catalog.plugins, id.slice(PLUGIN_PREFIX.length))) groups.add(id)
    }
    return [...groups]
  }

  allowedGroupsOf(sessionId, ids = this.groupIds) {
    const { entry } = this.entryOf(sessionId)
    return this.expandGroups(entry, ids)
  }









  hiddenToolsOf(sessionId) {
    const { entry } = this.entryOf(sessionId)
    const list = Array.isArray(entry?.hiddenTools) ? entry.hiddenTools : []
    return new Set(list.filter((x) => typeof x === 'string' && !isLockedTool(x)))
  }















  lazyGroupsOf(sessionId) {
    const { entry } = this.entryOf(sessionId)
    const list = Array.isArray(entry?.lazy) ? entry.lazy : []
    return new Set(list.filter((x) => typeof x === 'string'))
  }


  lazyToolsOf(sessionId) {
    const { entry } = this.entryOf(sessionId)
    const list = Array.isArray(entry?.lazyTools) ? entry.lazyTools : []
    return new Set(list.filter((x) => typeof x === 'string' && !isLockedTool(x)))
  }







  setModes(sessionId, next) {
    const key = normalizeSessionId(sessionId)
    const clean = (v) => [...new Set((v ?? []).filter((x) => typeof x === 'string'))]

    const hidden = clean(next?.groups)
    const tools = clean(next?.tools)
    const lazyGroups = clean(next?.lazyGroups)
    const lazyTools = clean(next?.lazyTools)


    const lazyG = lazyGroups.filter((x) => !hidden.includes(x))
    const lazyT = lazyTools.filter((x) => !tools.includes(x))











    const all = Array.isArray(this.groupIds) ? this.groupIds : []
    const previous = this.allowedGroupsOf(sessionId)

    const edited = clean(Array.isArray(next?.knownGroupIds) ? next.knownGroupIds : all)
    const editedSet = new Set(edited)
    const h = new Set(hidden)
    let allowGroups = Array.isArray(next?.allowedGroups) ? clean(next.allowedGroups) : null
    let legacyHidden = hidden
    if (allowGroups === null && next?.legacy === true) {

    } else if (allowGroups === null && (edited.length > 0 || previous !== null)) {
      allowGroups = clean([...(previous ?? []).filter((g) => !editedSet.has(g) && !h.has(g)), ...edited.filter((g) => !h.has(g))])
    } else if (allowGroups === null && Array.isArray(next?.knownGroupIds)) {
      legacyHidden = clean([...this.hiddenGroupsOf(sessionId), ...hidden])
    }
    if (allowGroups !== null && !allowGroups.includes(UNGROUPED_ID)) allowGroups.push(UNGROUPED_ID)

    const entry = allowGroups === null
      ? { hidden: legacyHidden, hiddenTools: tools, lazy: lazyG, lazyTools: lazyT }
      : { groups: allowGroups, pluginGroups: true, hiddenTools: tools, lazy: lazyG, lazyTools: lazyT }
    const nextState = key === null
      ? { ...this.state, global: entry }
      : { ...this.state, sessions: { ...this.state.sessions, [key]: { ...entry, updatedAt: new Date().toISOString() } } }
    if (!this.safeWrite(this.stateFile, nextState, '写状态')) throw new Error('保存设置失败；已保留原设置')
    this.state = nextState

    return {
      allowedGroups: allowGroups,
      hidden: [...this.hiddenGroupsOf(sessionId, all)],
      hiddenTools: tools,
      lazy: lazyG,
      lazyTools: lazyT,
    }
  }










  migrateStateToAllow(allGroups) {
    const clean = (v) => [...new Set((v ?? []).filter((x) => typeof x === 'string'))]
    const all = clean(allGroups)
    if (all.length === 0) return { migrated: 0, skipped: true }
    const toAllow = (entry) => {
      const { hidden, ...rest } = entry
      const closed = new Set(Array.isArray(hidden) ? hidden : [])
      const groups = all.filter((g) => !closed.has(g))
      if (!groups.includes(UNGROUPED_ID)) groups.push(UNGROUPED_ID)
      return { ...rest, groups }
    }
    const global = Array.isArray(this.state.global.groups) ? this.state.global : toAllow(this.state.global)
    const sessions = { ...this.state.sessions }
    let count = 0
    for (const [key, entry] of Object.entries(sessions)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry.groups)) continue
      sessions[key] = toAllow(entry)
      count += 1
    }
    if (count === 0 && global === this.state.global) return { migrated: 0, skipped: true }
    const next = { ...this.state, version: Math.max(2, Number(this.state.version) || 0), global, sessions }
    if (!this.safeWrite(this.stateFile, next, '迁移 state 为白名单')) return { migrated: 0, skipped: true }
    this.state = next
    return { migrated: count, skipped: false }
  }










  setHidden(sessionId, next) {
    const cur = this.entryOf(sessionId)
    const r = this.setModes(sessionId, {
      groups: next?.groups,
      tools: next?.tools,
      lazyGroups: [...this.lazyGroupsOf(sessionId)],
      lazyTools: [...this.lazyToolsOf(sessionId)],
    })
    void cur
    return { hidden: r.hidden, hiddenTools: r.hiddenTools }
  }


  setLazy(sessionId, next) {
    this.setModes(sessionId, {
      groups: [...this.hiddenGroupsOf(sessionId)],
      tools: [...this.hiddenToolsOf(sessionId)],
      lazyGroups: next?.groups,
      lazyTools: next?.tools,
    })
  }


  recordSwitch(record) {
    appendJsonlSafe(this.statsFile, { at: new Date().toISOString(), ...record })
  }
























  listTemplates() {
    const all = Object.values(this.templates.templates ?? {})
    return all
      .filter((t) => t && typeof t.id === 'string')
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
      .map((t) => this._normalizeTemplate(t, this.groupIds))
  }


  getTemplate(id, ids = []) {
    if (typeof id !== 'string' || id === '') return null
    const t = this.templates.templates?.[id]
    if (!t || typeof t.id !== 'string') return null
    return this._normalizeTemplate(t, ids)
  }









  _normalizeTemplate(t, ids) {
    const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
    const hasAllow = Array.isArray(t.groups)
    return {
      id: t.id,
      name: t.name,

      groups: this.expandGroups(t, ids) ?? [],
      pluginGroups: t.pluginGroups === true,
      tools: arr(t.tools),

      lazy: arr(t.lazy),
      lazyTools: arr(t.lazyTools),

      hidden: arr(t.hidden),
      hiddenTools: arr(t.hiddenTools),

      legacy: !hasAllow,
      createdAt: t.createdAt ?? null,
      updatedAt: t.updatedAt ?? null,
    }
  }















  saveTemplate(input) {
    const name = typeof input?.name === 'string' ? input.name.trim() : ''
    if (name === '') return { ok: false, error: '模板名不能为空' }
    if (name.length > 60) return { ok: false, error: '模板名太长（上限 60 字）' }

    const now = new Date().toISOString()

    let id = input?.id
    if (typeof id !== 'string' || id === '') {
      const base = `tpl-${Date.now().toString(36)}`
      id = base

      for (let i = 1; Object.hasOwn(this.templates.templates, id); i++) id = `${base}-${i}`
    }
    const existing = this.templates.templates?.[id]

    const clean = (v) => [...new Set((v ?? []).filter((x) => typeof x === 'string'))]


    let groups
    if (Array.isArray(input?.groups)) {
      groups = clean(input.groups)
    } else if (Array.isArray(input?.allGroups)) {
      const hidden = new Set(clean(input?.hidden))
      groups = clean(input.allGroups).filter((g) => !hidden.has(g))
    } else {
      return { ok: false, error: '缺少 groups（白名单）或 allGroups（用于兼容旧格式）' }
    }



    if (!groups.includes(UNGROUPED_ID)) groups.push(UNGROUPED_ID)

    const tools = []
    const lazy = clean(input?.lazy)
    const lazyTools = clean(input?.lazyTools)


    if (lazy.includes(UNGROUPED_ID)) return { ok: false, error: '模板不能把未归类组设为按需' }
    if (lazyTools.some(isLockedTool)) return { ok: false, error: '模板不能把 run_code 或 describe_tool 设为按需' }


    const lazyInAllow = lazy.filter((x) => groups.includes(x))
    const hiddenTools = clean(input?.hiddenTools ?? existing?.hiddenTools)
    if (hiddenTools.some(isLockedTool)) return { ok: false, error: '模板不能关闭 run_code 或 describe_tool' }
    const next = {
      ...existing,
      id,
      name,
      groups,
      pluginGroups: true,
      tools: existing?.tools ?? tools,
      hiddenTools,
      lazy: lazyInAllow,
      lazyTools: lazyTools.filter((x) => !hiddenTools.includes(x)),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    const library = { ...this.templates, templates: { ...this.templates.templates, [id]: next } }
    if (!this.safeWrite(this.templatesFile, library, '写模板库')) {
      return { ok: false, error: '写模板文件失败' }
    }
    this.templates = library
    return { ok: true, template: this.getTemplate(id) }
  }








  migrateTemplates(allGroups) {
    const clean = (v) => [...new Set((v ?? []).filter((x) => typeof x === 'string'))]
    const all = clean(allGroups)
    const migrated = []
    let skipped = 0
    const current = this.templates?.templates
    if (all.length === 0 || current === undefined || typeof current !== 'object') return { migrated, skipped }
    const next = { ...current }

    for (const [id, t] of Object.entries(current)) {
      if (!t || typeof t.id !== 'string') continue
      if (Array.isArray(t.groups)) {
        skipped += 1
        continue
      }
      const hidden = new Set(Array.isArray(t.hidden) ? t.hidden : [])
      const groups = all.filter((g) => !hidden.has(g))
      if (!groups.includes(UNGROUPED_ID)) groups.push(UNGROUPED_ID)

      const { hidden: _legacyHidden, ...original } = t
      next[id] = { ...original, groups }
      migrated.push(id)
    }

    if (migrated.length > 0) {
      const library = { ...this.templates, templates: next }
      if (!this.safeWrite(this.templatesFile, library, '迁移模板为白名单')) return { migrated: [], skipped }
      this.templates = library
    }
    return { migrated, skipped }
  }


  deleteTemplate(id) {
    if (typeof id !== 'string' || id === '') return { ok: false, error: '缺少 id' }
    if (!this.templates.templates?.[id]) return { ok: false, error: '模板不存在' }
    const next = { ...this.templates, templates: { ...this.templates.templates } }
    delete next.templates[id]
    if (next.defaultId === id) delete next.defaultId
    if (!this.safeWrite(this.templatesFile, next, '写模板库')) {
      return { ok: false, error: '写模板文件失败' }
    }
    this.templates = next
    return { ok: true }
  }












  applyTemplate(sessionId, id, allGroups) {
    const tpl = this.getTemplate(id, allGroups)
    if (tpl === null) return null

    const r = this.setModes(sessionId, {
      groups: tpl.legacy ? tpl.hidden : allGroups.filter((g) => !tpl.groups.includes(g) && g !== UNGROUPED_ID),
      allowedGroups: tpl.legacy ? undefined : tpl.groups,
      legacy: tpl.legacy,
      tools: tpl.hiddenTools,
      lazyGroups: tpl.lazy,
      lazyTools: tpl.lazyTools,
    })
    return { ...r, toolAllow: tpl.tools }
  }


  health() {
    return {
      dataDir: this.dir,
      catalogFile: this.catalogFile,
      stateFile: this.stateFile,
      templatesFile: this.templatesFile,
      statsFile: this.statsFile,
      catalogPlugins: Object.keys(this.catalog.plugins ?? {}).length,
      trackedSessions: Object.keys(this.state.sessions ?? {}).length,
      failures: this.failures.slice(),
    }
  }
}
