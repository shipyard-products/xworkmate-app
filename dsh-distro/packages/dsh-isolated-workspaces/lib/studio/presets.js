/** Space-only recipes. No edits to profiles, native defaults or session history. */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { importCorePackage } from '../paths.js'
import { mutateRoleFile, readRoleFile } from '../role-library.js'
import { bases, inspectBase, recipe, service, validName } from './presets-policy.js'
import { runtime } from './presets-runtime.js'

const blank = () => ({ schema: 1, revision: 0, entries: [], proposals: [] })
const last = item => item?.versions.at(-1)
const idPattern = /^wsx-[0-9a-f-]{36}$/
function checked(data) {
  if (!Number.isSafeInteger(data.revision) || !Array.isArray(data.entries) || !Array.isArray(data.proposals) ||
      data.entries.length > 64 || data.proposals.length > 64) throw Error('预设库损坏，拒绝覆盖 / Invalid preset library')
  for (const item of data.entries) {
    if (!idPattern.test(item.id) || !Array.isArray(item.versions) || !item.versions.length ||
        !Array.isArray(last(item).keep) || !last(item).keep.every(validName)) throw Error('预设版本损坏 / Invalid preset version')
    recipe(last(item))
  }
  return data
}
function location(home) {
  if (!home || !path.isAbsolute(home)) throw Error('缺少空间目录 / Missing space home')
  let p = home
  for (const key of ['', 'studio', 'presets', 'library.json']) {
    p = path.join(p, key)
    const st = fs.lstatSync(p, { throwIfNoEntry: false })
    if (st && (st.isSymbolicLink() || (key === 'library.json' ? !st.isFile() || st.nlink !== 1 : !st.isDirectory()))) throw Error('预设路径含链接或类型异常 / Invalid preset path')
  }
  return p
}
async function parseBase(env, reg, base) {
  const doc = await reg.readDocument(base)
  if (typeof doc?.content !== 'string' || (doc.agentPreset && doc.agentPreset !== base)) throw Error('基础模式声明不兼容 / Unsupported declaration')
  const anchor = env.installAnchor || env.policy?.installAnchor || service(env.ctx, 'profileContext')?.installAnchor
  if (anchor) {
    const { parseEntryYaml } = await importCorePackage(anchor, '@deepseek-ai/cordis-plugin-include')
    return parseEntryYaml(doc.content) // Preserve conditional !!js exactly as declared by the Host.
  }
  // JSON-only hosts may omit the Cordis parser. Never reinterpret a typed expression as a string.
  return JSON.parse(doc.content)
}

export function createModule(env) {
  let closed = false, queue = Promise.resolve(), startupError = null
  const isOn = () => !closed && !env.policy?.safeMode && env.isAdvanced() === true
  const registry = () => service(env.ctx, 'agentPresets')
  const live = runtime(env, registry, isOn), registrations = new Map()
  const read = () => checked(readRoleFile(location(env.spaceHome), blank()))
  function ensure() { if (!isOn()) throw Error('手拼预设已停用 / Preset studio inactive') }
  function enqueue(fn) {
    const result = queue.then(fn)
    queue = result.catch(() => {})
    return result
  }
  function write(revision, edit) {
    ensure()
    return mutateRoleFile(location(env.spaceHome), blank(), db => {
      if (checked(db).revision !== revision) throw Error('预设库已变化，请刷新核对 / Revision conflict')
      edit(db)
      checked(db); return ++db.revision
    })
  }
  async function unregister(id) {
    const undo = registrations.get(id)
    registrations.delete(id); live.published.delete(id)
    if (undo) await undo()
  }
  async function register(id, row) {
    if (registrations.has(id)) return
    const reg = registry()
    if (!reg?.register || !reg.readDocument || !reg.list || !reg.resolve) throw Error('当前宿主不支持原生预设注册 / Unsupported Host')
    let undo
    try {
      const plugins = await parseBase(env, reg, row.base)
      if (!Array.isArray(plugins) || closed) throw Error('invalid declaration')
      live.published.set(id, row)
      undo = await reg.register({ id, name: row.name, description: `空间预设 / Workspace · ${row.base}`, plugins })
      if (typeof undo !== 'function') throw Error('missing disposer')
      const [target, rows] = await Promise.all([reg.resolve(id), reg.list()])
      if (closed || !target || target.id !== id || target.broken || !rows.some(p => p.id === id && !p.broken)) throw Error('invalid registration')
      registrations.set(id, undo)
    } catch {
      live.published.delete(id)
      if (typeof undo === 'function') await undo()
      throw Error('原生注册或回读失败，检查基础模式、服务与同名冲突 / Native registration failed')
    }
  }
  // A recorded session needs its ID even after switching back to Classic. Keep only the
  // base declaration there, no prompt listener, skill guard, masks, or runtime counters.
  async function restore() {
    if (closed || env.policy?.safeMode) return
    if (!isOn()) live.stop()
    const db = read()
    if (db.entries.length && isOn()) live.start()
    startupError = null
    for (const entry of db.entries) {
      if (closed) return
      const row = last(entry)
      try {
        await register(entry.id, row)
        live.published.set(entry.id, row)
      } catch { startupError = '部分预设未恢复，检查基础模式后重新读取 / Some presets failed to restore. Check bases and reload.' }
    }
    if (isOn()) live.refresh(); else live.stop()
  }
  function syncMode() {
    if (!isOn()) live.stop()
    return enqueue(restore).catch(() => { startupError = '预设恢复失败，请检查空间存档及宿主服务 / Restore failed' })
  }
  // Do not await registry diagnostics inside the declaring Host row's activation.
  const ready = new Promise(resolve => setImmediate(resolve)).then(syncMode)
  async function list(ui) {
    const db = read(), reg = registry()
    let roster = [], serviceError = startupError
    try { roster = await reg.list() } catch { serviceError = '预设注册表暂不可用 / Registry unavailable' }
    const available = roster.filter(p => bases.includes(p.id) && !p.broken).map(p => p.id)
    return { ok: true, revision: db.revision, bases: available, serviceError,
      entries: db.entries.map(e => ({ id: e.id, name: last(e).name, base: last(e).base, version: last(e).version,
        registered: registrations.has(e.id) && roster.some(p => p.id === e.id && !p.broken),
        history: e.versions.map(v => ({ version: v.version, at: v.at })) })),
      proposals: db.proposals.map(p => ({ proposalId: p.proposalId, id: p.id, name: p.recipe.name, at: p.at, source: p.source })),
      gateErrors: live.issue.size, canPublish: ui && !!reg?.register && !!reg?.acquireScope }
  }
  function plan(args, db) {
    const id = args.id || '', item = id && db.entries.find(e => e.id === id)
    if (id && !item) throw Error('找不到预设 / Unknown preset')
    const old = item ? last(item) : null
    const input = args.version != null ? item?.versions.find(v => v.version === args.version) : args.recipe
    const r = recipe(input)
    if (old && (old.name !== r.name || old.base !== r.base)) throw Error('更换名称或基础模式请另存 / Copy to rename or change the base')
    const changed = Object.keys(r).filter(k => JSON.stringify(old?.[k]) !== JSON.stringify(r[k]))
    return { id, item, old, r, changed }
  }
  async function dispatch(args = {}, caller = {}) {
    ensure()
    const ui = caller.source === 'ui', action = args.action ?? 'list'
    if (['help','describe'].includes(action)) return { ok: true, actions: {
      list: 'revision, bases, entries, proposals', summary: 'counts', read: '{id,version?} or {proposalId}',
      preview: '{recipe,id?} or {id,version} → changed, tools, skills, estimated; no model call',
      propose: '{revision,recipe,id?} → new local proposal only; user reviews before publishing',
      load: '{names:[...]} for the calling agent only, already approved lazy tools only',
      publish: 'UI only: reviewed preview + revision; rollback uses {id,version} and appends a version',
      dismiss: 'UI only: {proposalId,revision}', retry: 'UI only: retry native registration' },
      recipe: { name: 'Research', base: 'standard', defaultMode: 'resident', groups: { 'builtin:shell': 'off' },
        tools: { grep: 'lazy' }, pins: ['read'], skills: null, prompt: '', budget: 0 },
      note: 'skills:null inherits, [] excludes except workspace guide; pins override rules but not external gates. No plugin YAML, secrets or permissions.' }
    await ready
    ensure()
    if (action === 'summary') {
      const db = read()
      return { ok: true, count: db.entries.length, registered: registrations.size, revision: db.revision }
    }
    if (action === 'list') return list(ui)
    if (action === 'retry' && ui) { await syncMode(); return list(ui) }
    const agent = ui ? live.find(caller.sessionId || args.sessionId) : caller.agent
    if (action === 'load') return live.load(agent, args.names)
    if (action === 'read') {
      const db = read(), entry = db.entries.find(e => e.id === args.id)
      const proposal = args.proposalId && db.proposals.find(p => p.proposalId === args.proposalId)
      const v = args.proposalId ? proposal?.recipe : args.version == null ? last(entry) : entry?.versions.find(v => v.version === args.version)
      if (!v) throw Error('预设或版本不存在 / Version not found')
      const value = recipe(v)
      return { ok: true, revision: db.revision, id: proposal?.id ?? entry?.id ?? '', recipe: ui ? value : { ...value, prompt: '' }, promptHidden: !ui && !!value.prompt }
    }
    if (action === 'dismiss' && ui) {
      const revision = write(args.revision, db => {
        const i = db.proposals.findIndex(p => p.proposalId === args.proposalId)
        if (i < 0) throw Error('草稿不存在 / Draft not found')
        db.proposals.splice(i, 1)
      })
      return { ok: true, revision }
    }
    if (action === 'propose') {
      const proposalId = randomUUID()
      const { id, r } = plan(args, read())
      const revision = write(args.revision, db => {
        if (db.proposals.length >= 64) throw Error('先处理待审草稿 / Proposal limit reached')
        db.proposals.push({ proposalId, id, recipe: r, at: Date.now(), source: ui ? 'ui' : 'ai' })
      })
      return { ok: true, revision, proposalId, published: false }
    }
    if (action !== 'preview' && !(action === 'publish' && ui)) throw Error('请在工作台复核发布 / UI review required')
    return enqueue(async () => {
      ensure()
      const db = read(), { id, old, r, changed } = plan(args, db)
      if (args.revision != null && args.revision !== db.revision) throw Error('预设库已变化，请刷新核对 / Revision conflict')
      const reg = registry(), view = await inspectBase(env, reg, r, agent, live.counts, caller.signal)
      const baseDoc = await reg.readDocument(r.base)
      view.suppressed = /\bincludeRuntimeContext["']?\s*:\s*false\b/.test(baseDoc.content)
      caller.signal?.throwIfAborted()
      ensure()
      const affected = id ? live.affected(id) : []
      const token = createHash('sha256').update(JSON.stringify([db.revision, id, r, baseDoc.content, view.tools.map(t => [t.name,t.mode,t.reason,t.tokens]), view.skills, affected.length])).digest('hex')
      if (action === 'preview') return { ok: true, ...view, revision: db.revision, affected: affected.length, changed,
        ...(ui ? { token, previous: old && recipe(old) } : {}) }
      if (args.revision !== db.revision || args.token !== token) throw Error('清单或配置变化，请重新预览 / Preview again')
      if (view.suppressed && r.prompt) throw Error('基础模式禁用运行时提示，请清空提示或改用标准模式 / Base disables runtime context')
      const target = id || `wsx-${randomUUID()}`
      const row = { ...r, keep: view.keep, version: 1 + (old?.version || 0), at: Date.now() }
      const existed = registrations.has(target)
      live.start()
      try {
        await register(target, row)
        caller.signal?.throwIfAborted()
        ensure()
        if (live.affected(target).some(a => a.status === 'running')) throw Error('对话正在运行，请空闲后发布 / Wait for idle')
        const revision = write(args.revision, store => {
          if (id) store.entries.find(e => e.id === id).versions.push(row)
          else {
            if (store.entries.length >= 64) throw Error('预设数量已达上限 / Preset limit reached')
            store.entries.push({ id: target, versions: [row] })
          }
          if (args.proposalId) store.proposals = store.proposals.filter(p => p.proposalId !== args.proposalId)
        })
        live.published.set(target, row)
        live.refresh()
        return { ok: true, revision, id: target, version: row.version, registered: true, gateErrors: live.issue.size }
      } catch (e) {
        if (!existed) await unregister(target)
        if (!registrations.size) live.stop()
        throw e
      }
    })
  }
  async function dispose() {
    closed = true; live.stop()
    await queue
    for (const id of [...registrations.keys()]) { try { await unregister(id) } catch {} }
  }
  return { dispatch, syncMode, ready, dispose }
}
