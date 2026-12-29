/**
 * 跨空间智能体团队持久化存储引擎：
 * 1. 角色别名句柄表（aliases）：把人类/模型易读的角色名（如「后端排查员」「文档审查员」）映射到 `{ spaceId, sessionId, cwd, model, ... }`；
 * 2. 共享跨空间任务板（tasks）：支持 `blockedBy` 任务依赖、`ready` 自动计算、`revision` 乐观锁与一键归档已完成项；
 * 3. 全局与按空间可覆写的团队编排策略设置（settings.global + settings.perSpace[spaceId]），
 *    所有默认值严格对齐 Q1–Q12，支持空间级「跟随全局 / 自定义」，绝不侵入创建工作空间流程。
 *
 * 落盘路径：`<mainHome>/plugin-data/dsh-isolated-workspaces/team-board.json`
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, lossless, shortHash, writeJsonAtomic } from './fs-utils.js'
import { workspacesDataRoot } from './paths.js'
import { assertPathWithinTenant } from './tenant-workspace.js'

const TEAM_BOARD_VERSION = 1

/** 全局默认团队编排策略（100% 对齐 Q1–Q12 拍板值） */
export const DEFAULT_TEAM_GLOBAL_SETTINGS = Object.freeze({
  /** 是否在主界面常驻系统提示词注入精简「跨空间团队路由速查卡」 */
  injectRoutingCard: true,
  /** 对话策略：'tri-mode'（三分法，默认）| 'conservative'（保守优先新开）| 'aggressive'（激进优先复用） */
  sessionReusePolicy: 'tri-mode',
  /** 空间路由策略：'five-tier'（五级阶梯，默认）| 'prefer-extend'（优先复用扩目录）| 'one-project-one-space'（严格一项目一空间） */
  workspaceRoutingPolicy: 'five-tier',
  /** 沙箱边界联动：'auto-inside-decide-outside'（沙箱内自动建区、沙箱外先决策，默认）| 'auto-extend'（自动追加 extraDir）| 'strict-reject'（严格拒绝越界） */
  sandboxBoundaryPolicy: 'auto-inside-decide-outside',
  /** 新建委托对话选模策略：'whitelist-session-only'（仅作用于本次新会话不改默认，默认）| 'whitelist-and-save-default'（同步存为空间默认） */
  newSessionModelPolicy: 'whitelist-session-only',
  /** input-required 授权策略：'tiered'（分级授权：普通提问有依据可代答、权限审批一律转用户，默认）| 'always-escalate'（一律转用户拍板） */
  inputRequiredPolicy: 'tiered',
  /** 写/委托操作遇到休眠空间时是否默认自动按需拉起 */
  autoStartSleepingOnWrite: true,
  /** 同步委托默认等待秒数（5–600） */
  defaultWaitSeconds: 180,
})

const VALID_SESSION_REUSE = new Set(['tri-mode', 'conservative', 'aggressive'])
const VALID_WORKSPACE_ROUTING = new Set(['five-tier', 'prefer-extend', 'one-project-one-space'])
const VALID_SANDBOX_BOUNDARY = new Set(['auto-inside-decide-outside', 'auto-extend', 'strict-reject'])
const VALID_MODEL_POLICY = new Set(['whitelist-session-only', 'whitelist-and-save-default'])
const VALID_INPUT_POLICY = new Set(['tiered', 'always-escalate'])
const VALID_TASK_STATUS = new Set(['pending', 'in_progress', 'completed', 'blocked', 'archived'])

export function normalizeTeamGlobalSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const waitSec = Number(s.defaultWaitSeconds)
  return {
    injectRoutingCard: s.injectRoutingCard !== false,
    sessionReusePolicy: VALID_SESSION_REUSE.has(s.sessionReusePolicy) ? s.sessionReusePolicy : DEFAULT_TEAM_GLOBAL_SETTINGS.sessionReusePolicy,
    workspaceRoutingPolicy: VALID_WORKSPACE_ROUTING.has(s.workspaceRoutingPolicy) ? s.workspaceRoutingPolicy : DEFAULT_TEAM_GLOBAL_SETTINGS.workspaceRoutingPolicy,
    sandboxBoundaryPolicy: VALID_SANDBOX_BOUNDARY.has(s.sandboxBoundaryPolicy) ? s.sandboxBoundaryPolicy : DEFAULT_TEAM_GLOBAL_SETTINGS.sandboxBoundaryPolicy,
    newSessionModelPolicy: VALID_MODEL_POLICY.has(s.newSessionModelPolicy) ? s.newSessionModelPolicy : DEFAULT_TEAM_GLOBAL_SETTINGS.newSessionModelPolicy,
    inputRequiredPolicy: VALID_INPUT_POLICY.has(s.inputRequiredPolicy) ? s.inputRequiredPolicy : DEFAULT_TEAM_GLOBAL_SETTINGS.inputRequiredPolicy,
    autoStartSleepingOnWrite: s.autoStartSleepingOnWrite !== false,
    defaultWaitSeconds: Number.isFinite(waitSec) ? Math.max(5, Math.min(600, Math.round(waitSec))) : DEFAULT_TEAM_GLOBAL_SETTINGS.defaultWaitSeconds,
  }
}

export function normalizePerSpaceTeamOverride(raw) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const mode = s.mode === 'custom' ? 'custom' : 'inherit'
  const out = { mode }
  if (mode === 'custom') {
    if (typeof s.allowDelegation === 'boolean') out.allowDelegation = s.allowDelegation
    if (VALID_SESSION_REUSE.has(s.sessionReusePolicy)) out.sessionReusePolicy = s.sessionReusePolicy
    if (VALID_SANDBOX_BOUNDARY.has(s.sandboxBoundaryPolicy)) out.sandboxBoundaryPolicy = s.sandboxBoundaryPolicy
    if (VALID_MODEL_POLICY.has(s.newSessionModelPolicy)) out.newSessionModelPolicy = s.newSessionModelPolicy
    if (VALID_INPUT_POLICY.has(s.inputRequiredPolicy)) out.inputRequiredPolicy = s.inputRequiredPolicy
    if (typeof s.autoStartSleepingOnWrite === 'boolean') out.autoStartSleepingOnWrite = s.autoStartSleepingOnWrite
    if (Number.isFinite(Number(s.defaultWaitSeconds))) {
      out.defaultWaitSeconds = Math.max(5, Math.min(600, Math.round(Number(s.defaultWaitSeconds))))
    }
    if (typeof s.preferredModel === 'string' && s.preferredModel.trim()) {
      out.preferredModel = s.preferredModel.trim()
    }
  }
  return out
}

export function teamBoardFilePath(mainHome, tenantScope = null) {
  if (tenantScope?.teamsRoot) {
    const teamsRoot = path.resolve(tenantScope.teamsRoot)
    return assertPathWithinTenant(teamsRoot, path.join(teamsRoot, 'team-board.json'))
  }
  return path.join(workspacesDataRoot(mainHome), 'team-board.json')
}

// 500 是软上限。只淘汰最早且未被依赖的归档项，不能截断在途任务和依赖链。
function retainTasks(tasks) {
  if (!Array.isArray(tasks)) return []
  let excess = tasks.length - 500
  if (excess <= 0) return tasks
  const referenced = new Set(tasks.flatMap(t => Array.isArray(t.blockedBy) ? t.blockedBy : []))
  return tasks.filter(t => {
    if (excess <= 0 || t.status !== 'archived' || referenced.has(t.id)) return true
    excess--
    return false
  })
}

function normalizeAliasKey(alias) {
  const key = String(alias || '').trim()
  if (key.length > 60 || key === '__proto__' || /[\u0000-\u001f]/.test(key)) throw Error('角色别名无效或超过 60 字符 / Invalid alias')
  return key
}

const snapshots = new WeakMap()
const record = value => value && typeof value === 'object' && !Array.isArray(value)
function boardSource(store) {
  let dir = store.storageRoot
  for (const part of ['', ...path.relative(dir,path.dirname(store.filePath)).split(path.sep)]) {
    dir = path.join(dir,part)
    const st = fs.lstatSync(dir,{throwIfNoEntry:false})
    if (st && !st.isDirectory()) throw Error('团队数据目录含链接或类型异常 / Unsafe board directory')
  }
  const st = fs.lstatSync(store.filePath,{throwIfNoEntry:false})
  if (!st) return null
  if (!st.isFile() || st.nlink !== 1) throw Error('团队数据文件含链接或类型异常 / Unsafe board file')
  return fs.readFileSync(store.filePath,'utf8')
}
const stamp = source => source === null ? null : shortHash(source,64)
function validatePolicy(value, scoped = false) {
  const invalid = () => { throw Error('团队策略格式错误，未修改 / Invalid team policy') }
  if (!record(value) || (scoped && !['inherit','custom'].includes(value.mode))) invalid()
  for (const k of ['allowDelegation','autoStartSleepingOnWrite','injectRoutingCard']) {
    if (Object.hasOwn(value,k) && typeof value[k] !== 'boolean') invalid()
  }
  for (const [k,choices] of Object.entries({sessionReusePolicy:VALID_SESSION_REUSE,workspaceRoutingPolicy:VALID_WORKSPACE_ROUTING,
    sandboxBoundaryPolicy:VALID_SANDBOX_BOUNDARY,newSessionModelPolicy:VALID_MODEL_POLICY,inputRequiredPolicy:VALID_INPUT_POLICY})) {
    if (Object.hasOwn(value,k) && !choices.has(value[k])) invalid()
  }
}

/**
 * 跨空间智能体团队看板持久化管理器。
 */
export class TeamBoardStore {
  /**
   * @param {string} mainHome
   * @param {object} [opts]
   * @param {object | null} [opts.tenantScope]
   */
  constructor(mainHome, opts = {}) {
    this.tenantScope = opts?.tenantScope || null
    this.mainHome = path.resolve(mainHome || this.tenantScope?.teamsRoot || process.cwd())
    this.filePath = teamBoardFilePath(this.mainHome, this.tenantScope)
    this.storageRoot = this.tenantScope?.teamsRoot ? path.dirname(this.filePath) : this.mainHome
  }

  _matchesScope(item) {
    if (!this.tenantScope) return true
    if (item?.tenantId && item.tenantId !== this.tenantScope.tenantId) return false
    if (item?.accountId && item.accountId !== this.tenantScope.accountId) return false
    return true
  }

  load() {
    const source = boardSource(this)
    let raw
    try { raw = source === null ? {} : JSON.parse(source) } catch { throw Error('团队看板损坏，已保留原件 / Invalid board JSON') }
    if (!record(raw) || (source !== null && (raw.version !== TEAM_BOARD_VERSION || !record(raw.settings) ||
      !record(raw.settings.perSpace) || !record(raw.aliases) || !Array.isArray(raw.tasks) || raw.tasks.some(t=>!t?.id || !t.subject)))) {
      throw Error('团队看板结构或版本异常，已保留原件 / Invalid board format')
    }
    if (source !== null) validatePolicy(raw.settings.global)
    const globalSettings = normalizeTeamGlobalSettings(raw?.settings?.global)
    const perSpace = {}
    if (raw?.settings?.perSpace && typeof raw.settings.perSpace === 'object') {
      for (const [sid, ov] of Object.entries(raw.settings.perSpace)) {
        validatePolicy(ov,true)
        if (!sid || sid === '__proto__') throw Error('空间标识无效 / Invalid workspace ID')
        if (sid && ov && typeof ov === 'object') {
          perSpace[sid] = normalizePerSpaceTeamOverride(ov)
        }
      }
    }
    const aliases = {}
    if (raw?.aliases && typeof raw.aliases === 'object') {
      for (const [k, v] of Object.entries(raw.aliases)) {
        const key = normalizeAliasKey(k)
        if (!key || key !== k || !v?.spaceId || !v.sessionId) throw Error('团队别名数据异常 / Invalid stored alias')
        if (key && v && typeof v === 'object' && v.spaceId && v.sessionId) {
          aliases[key] = {
            alias: key,
            spaceId: String(v.spaceId),
            spaceName: String(v.spaceName || v.spaceId),
            sessionId: String(v.sessionId),
            title: String(v.title || ''),
            cwd: String(v.cwd || ''),
            workspaceId: v.workspaceId ? String(v.workspaceId) : null,
            model: v.model ? String(v.model) : null,
            status: String(v.status || 'idle'),
            lastAfterSeq: Number.isFinite(Number(v.lastAfterSeq)) ? Number(v.lastAfterSeq) : -1,
            lastReplySnippet: String(v.lastReplySnippet || ''),
            createdAt: v.createdAt || new Date().toISOString(),
            updatedAt: v.updatedAt || new Date().toISOString(),
          }
        }
      }
    }
    const tasks = Array.isArray(raw?.tasks)
      ? raw.tasks.filter((t) => t && typeof t === 'object' && t.id && t.subject)
      : []
    const doc = {
      version: TEAM_BOARD_VERSION,
      updatedAt: raw?.updatedAt || null,
      settings: { global: globalSettings, perSpace },
      aliases,
      tasks,
    }
    snapshots.set(doc,stamp(source))
    return doc
  }

  save(doc) {
    const before = snapshots.get(doc) ?? null
    // Read/CAS/rename must not race the other Host or silently overwrite a stale view.
    if (stamp(boardSource(this)) !== before) throw Error('团队看板版本冲突，请刷新 / Stale board')
    ensureDir(path.dirname(this.filePath))
    const payload = lossless({
      version: TEAM_BOARD_VERSION,
      updatedAt: new Date().toISOString(),
      settings: {
        global: normalizeTeamGlobalSettings(doc?.settings?.global),
        perSpace: doc?.settings?.perSpace || {},
      },
      aliases: doc?.aliases || {},
      tasks: retainTasks(doc?.tasks),
    })
    const lock = this.filePath + '.lock'
    let fd
    try { fd=fs.openSync(lock,'wx',0o600) } catch (err) {
      if (err.code==='EEXIST') throw Error('团队看板正在写入，请刷新 / Board busy')
      throw err
    }
    try {
      if (stamp(boardSource(this)) !== before) throw Error('团队看板版本冲突，请刷新 / Stale board')
      writeJsonAtomic(this.filePath, payload)
      const next = stamp(JSON.stringify(payload,null,2)+'\n')
      snapshots.set(doc,next); snapshots.set(payload,next)
    } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
    return payload
  }

  // ── 策略设置（全局 + 单空间跟随/自定义） ─────────────────────────────────

  getSettings() {
    return this.load().settings
  }

  /** 解析指定空间的生效策略（全局默认 + 空间自定义覆盖） */
  resolveEffectiveSettings(spaceId = null) {
    const { global: g, perSpace } = this.load().settings
    const ov = spaceId && perSpace[spaceId] ? perSpace[spaceId] : { mode: 'inherit' }
    if (ov.mode !== 'custom') {
      return {
        ...g,
        allowDelegation: true,
        preferredModel: null,
        source: 'global',
      }
    }
    return {
      ...g,
      allowDelegation: ov.allowDelegation !== false,
      sessionReusePolicy: ov.sessionReusePolicy || g.sessionReusePolicy,
      sandboxBoundaryPolicy: ov.sandboxBoundaryPolicy || g.sandboxBoundaryPolicy,
      newSessionModelPolicy: ov.newSessionModelPolicy || g.newSessionModelPolicy,
      inputRequiredPolicy: ov.inputRequiredPolicy || g.inputRequiredPolicy,
      autoStartSleepingOnWrite: ov.autoStartSleepingOnWrite ?? g.autoStartSleepingOnWrite,
      defaultWaitSeconds: ov.defaultWaitSeconds ?? g.defaultWaitSeconds,
      preferredModel: ov.preferredModel || null,
      source: 'custom',
    }
  }

  updateGlobalSettings(patch = {}) {
    validatePolicy(patch)
    const doc = this.load()
    doc.settings.global = normalizeTeamGlobalSettings({ ...doc.settings.global, ...(patch || {}) })
    this.save(doc)
    return doc.settings
  }

  updateSpaceSettings(spaceId, override = {}, {replace=false} = {}) {
    const sid = String(spaceId || '').trim()
    if (!sid || sid === '__proto__') throw new Error('缺少或无效的 spaceId / Invalid workspace ID')
    validatePolicy(override,true)
    const doc = this.load()
    const normalized = normalizePerSpaceTeamOverride(replace ? override : { ...doc.settings.perSpace[sid], ...override })
    if (normalized.mode === 'inherit') {
      delete doc.settings.perSpace[sid]
    } else {
      doc.settings.perSpace[sid] = normalized
    }
    this.save(doc)
    return {
      spaceId: sid,
      override: doc.settings.perSpace[sid] || { mode: 'inherit' },
      effective: this.resolveEffectiveSettings(sid),
      settings: doc.settings,
    }
  }

  // ── 角色别名句柄表 ────────────────────────────────────────────────────────

  listAliases(filter = {}) {
    const doc = this.load()
    let rows = Object.values(doc.aliases).filter((a) => this._matchesScope(a))
    if (filter.spaceId) rows = rows.filter((a) => a.spaceId === filter.spaceId)
    rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    return rows
  }

  getAlias(alias) {
    const key = normalizeAliasKey(alias)
    if (!key) return null
    const doc = this.load()
    const rec = Object.hasOwn(doc.aliases,key) ? doc.aliases[key] : null
    return rec && this._matchesScope(rec) ? rec : null
  }

  upsertAlias(entry) {
    const key = normalizeAliasKey(entry?.alias)
    if (!key) throw new Error('角色别名不能为空')
    if (!entry?.spaceId || !entry?.sessionId) throw new Error('角色别名必须绑定 spaceId 与 sessionId')
    const doc = this.load()
    const now = new Date().toISOString()
    const current = Object.hasOwn(doc.aliases,key) ? doc.aliases[key] : null
    const matches = other => current && current.spaceId === other?.spaceId && current.sessionId === other.sessionId
    const prev = matches(entry) ? current : null
    if ((entry.requireExistingBinding && !prev) || (entry.expectedBinding !== undefined &&
        (entry.expectedBinding === null ? !!current : !matches(entry.expectedBinding)))) {
      throw Error('角色别名绑定已变化，请刷新 / Stale alias binding')
    }
    if (prev && Number.isFinite(entry.lastAfterSeq) && entry.lastAfterSeq < prev.lastAfterSeq) return prev
    doc.aliases[key] = {
      alias: key,
      spaceId: String(entry.spaceId),
      spaceName: String(entry.spaceName || prev?.spaceName || entry.spaceId),
      sessionId: String(entry.sessionId),
      title: String(entry.title ?? prev?.title ?? ''),
      cwd: String(entry.cwd ?? prev?.cwd ?? ''),
      workspaceId: entry.workspaceId !== undefined ? (entry.workspaceId ? String(entry.workspaceId) : null) : (prev?.workspaceId || null),
      model: entry.model !== undefined ? (entry.model ? String(entry.model) : null) : (prev?.model || null),
      status: String(entry.status || prev?.status || 'idle'),
      lastAfterSeq: Number.isFinite(Number(entry.lastAfterSeq)) ? Number(entry.lastAfterSeq) : (prev?.lastAfterSeq ?? -1),
      lastReplySnippet: entry.lastReplySnippet !== undefined
        ? String(entry.lastReplySnippet || '').slice(0, 260)
        : (prev?.lastReplySnippet || ''),
      ...(this.tenantScope ? { tenantId: this.tenantScope.tenantId, accountId: this.tenantScope.accountId } : {}),
      createdAt: prev?.createdAt || now,
      updatedAt: now,
    }
    this.save(doc)
    return doc.aliases[key]
  }

  removeAlias(alias) {
    const key = normalizeAliasKey(alias)
    const doc = this.load()
    const existed = Boolean(key && Object.hasOwn(doc.aliases,key))
    if (existed) {
      delete doc.aliases[key]
      this.save(doc)
    }
    return { ok: true, deleted: existed, alias: key }
  }

  // ── 共享跨空间任务板 ──────────────────────────────────────────────────────

  _validateBlockers(tasks, task) {
    if (!task.blockedBy.length) return
    const byId = new Map(tasks.map(t => [t.id, t]))
    const pending = [...task.blockedBy]
    const visited = new Set()
    while (pending.length) {
      const id = pending.pop()
      if (id === task.id) throw new Error(`任务存在循环依赖: ${task.id}`)
      if (visited.has(id)) continue
      visited.add(id)
      const dep = byId.get(id)
      if (!dep) throw new Error(`依赖任务不存在: ${id}`)
      if (Array.isArray(dep.blockedBy)) for (const parent of dep.blockedBy) pending.push(parent)
    }
  }

  _decorateTasks(tasks) {
    const byId = new Map(tasks.map((t) => [t.id, t]))
    return tasks.map((t) => {
      const blockedBy = Array.isArray(t.blockedBy) ? t.blockedBy : []
      const unresolvedBlockers = blockedBy.filter((bid) => {
        const dep = byId.get(bid)
        return !dep || (dep.status !== 'completed' && dep.status !== 'archived')
      })
      return {
        ...t,
        blockedBy,
        unresolvedBlockers,
        ready: t.status === 'pending' && unresolvedBlockers.length === 0,
      }
    })
  }

  listTasks(filter = {}) {
    const doc = this.load()
    let rows = this._decorateTasks(doc.tasks).filter((t) => this._matchesScope(t))
    if (!filter.includeArchived && filter.status !== 'archived') rows = rows.filter((t) => t.status !== 'archived')
    if (filter.status) rows = rows.filter((t) => t.status === filter.status)
    if (filter.spaceId) rows = rows.filter((t) => t.ownerSpaceId === filter.spaceId)
    if (filter.ownerAlias) rows = rows.filter((t) => t.ownerAlias === filter.ownerAlias)
    if (typeof filter.ready === 'boolean') rows = rows.filter((t) => t.ready === filter.ready)
    return rows
  }

  getTask(taskId) {
    const doc = this.load()
    const decorated = this._decorateTasks(doc.tasks).filter((t) => this._matchesScope(t))
    return decorated.find((t) => t.id === taskId) || null
  }

  createTask(input = {}) {
    const subject = String(input.subject || '').trim()
    if (!subject) throw new Error('任务标题 subject 不能为空')
    const doc = this.load()
    const now = new Date().toISOString()
    const id = `tt-${crypto.randomBytes(4).toString('hex')}`
    const task = {
      id,
      revision: 1,
      subject,
      description: String(input.description || '').trim(),
      status: VALID_TASK_STATUS.has(input.status) ? input.status : 'pending',
      ownerSpaceId: input.ownerSpaceId ? String(input.ownerSpaceId).trim() : null,
      ownerSpaceName: input.ownerSpaceName ? String(input.ownerSpaceName).trim() : null,
      ownerAlias: input.ownerAlias ? normalizeAliasKey(input.ownerAlias) : null,
      sessionId: input.sessionId ? String(input.sessionId).trim() : null,
      blockedBy: Array.isArray(input.blockedBy) ? [...new Set(input.blockedBy.map((x) => String(x || '').trim()).filter(Boolean))] : [],
      resultSummary: String(input.resultSummary || '').trim(),
      ...(this.tenantScope ? { tenantId: this.tenantScope.tenantId, accountId: this.tenantScope.accountId } : {}),
      createdAt: now,
      updatedAt: now,
    }
    this._validateBlockers(doc.tasks, task)
    doc.tasks.push(task)
    this.save(doc)
    return this.getTask(id)
  }

  updateTask(taskId, patch = {}) {
    const id = String(taskId || '').trim()
    if (!id) throw new Error('缺少 taskId')
    const doc = this.load()
    const idx = doc.tasks.findIndex((t) => t.id === id)
    if (idx < 0) throw new Error(`未找到团队任务: ${id}`)
    const cur = doc.tasks[idx]
    if (patch.expectedRevision !== undefined && Number(patch.expectedRevision) !== cur.revision) {
      throw new Error(`任务版本冲突：期望 revision=${patch.expectedRevision}，当前为 ${cur.revision}`)
    }
    const next = {
      ...cur,
      revision: cur.revision + 1,
      ...(typeof patch.subject === 'string' && patch.subject.trim() ? { subject: patch.subject.trim() } : {}),
      ...(typeof patch.description === 'string' ? { description: patch.description.trim() } : {}),
      ...(VALID_TASK_STATUS.has(patch.status) ? { status: patch.status } : {}),
      ...(patch.ownerSpaceId !== undefined ? { ownerSpaceId: patch.ownerSpaceId ? String(patch.ownerSpaceId).trim() : null } : {}),
      ...(patch.ownerSpaceName !== undefined ? { ownerSpaceName: patch.ownerSpaceName ? String(patch.ownerSpaceName).trim() : null } : {}),
      ...(patch.ownerAlias !== undefined ? { ownerAlias: patch.ownerAlias ? normalizeAliasKey(patch.ownerAlias) : null } : {}),
      ...(patch.sessionId !== undefined ? { sessionId: patch.sessionId ? String(patch.sessionId).trim() : null } : {}),
      ...(Array.isArray(patch.blockedBy) ? { blockedBy: [...new Set(patch.blockedBy.map((x) => String(x || '').trim()).filter(Boolean))] } : {}),
      ...(typeof patch.resultSummary === 'string' ? { resultSummary: patch.resultSummary.trim() } : {}),
      updatedAt: new Date().toISOString(),
    }
    if (Array.isArray(patch.blockedBy)) this._validateBlockers(doc.tasks, next)
    doc.tasks[idx] = next
    this.save(doc)
    return this.getTask(id)
  }

  archiveCompletedTasks() {
    const doc = this.load()
    let count = 0
    const now = new Date().toISOString()
    for (const t of doc.tasks) {
      if (t.status === 'completed') {
        t.status = 'archived'
        t.revision = (t.revision || 1) + 1
        t.updatedAt = now
        count++
      }
    }
    if (count > 0) this.save(doc)
    return { ok: true, archivedCount: count }
  }
}
