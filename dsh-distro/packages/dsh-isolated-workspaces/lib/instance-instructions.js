/**
 * 本实例官方用户指令（<instanceHome>/AGENTS.md）与已授权目录项目原件（<dir>/AGENTS.md）
 * 的受控读写。
 *
 * 设计约束（平级实例与公共资源池 · Q9 / Q10 / Q40 / Q113）：
 * - 只认显式传入的 instanceHome 与已授权目录；绝不回退到真实用户家目录或真实 ~/.dsh。
 * - 目标 id 只能来自 list() 内部枚举，不接受调用方拼路径；每次读写重新校验根目录真实路径。
 * - 禁止跟随任何联接/符号链接：目标文件本身是链接、或根目录在首次解析后被重定向，一律拒绝。
 * - 读取返回 revision（sha256 或 missing）；写入必须携带 baseRevision，磁盘已变化即 CONFLICT，不覆盖。
 * - 写项目原件前返回受影响实例清单与双语提示；未显式 acknowledgeImpact:true 不落盘。
 * - 用户指令原件只影响本实例；项目原件可能被多个实例共用，由 getInstances 计算影响范围。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shortHash, writeFileAtomic } from './fs-utils.js'

export const INSTANCE_INSTRUCTIONS_FILE = 'AGENTS.md'
export const DEFAULT_MAX_INSTRUCTIONS_BYTES = 1024 * 1024

function keyOf(p) {
  const resolved = path.resolve(String(p || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function realpathOr(p) {
  try { return fs.realpathSync.native(p) } catch { return null }
}

function isDirectory(p) {
  try { return fs.statSync(p).isDirectory() } catch { return false }
}

function fail(code, message, extra = {}) {
  return { ok: false, code, error: message, ...extra }
}

function normalizeFileName(name) {
  const value = typeof name === 'string' && name.trim() ? name.trim() : INSTANCE_INSTRUCTIONS_FILE
  if (value === '.' || value === '..' || value.includes('..') || /[\\/:\0*?"<>|]/.test(value)) {
    const err = new Error('指令文件名不合法 / Invalid instruction file name')
    err.code = 'INVALID_FILE_NAME'
    throw err
  }
  return value
}

function revisionOf(buf) {
  if (buf == null) return 'missing'
  return `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`
}

function hashOf(buf) {
  if (buf == null) return null
  return crypto.createHash('sha256').update(buf).digest('hex')
}

/**
 * 判断路径是否为禁止写入的“真实用户目录”根（%USERPROFILE%）或磁盘/文件系统根。
 * 注意：不禁止其子目录（独立实例家、临时目录、项目目录都可能是其子目录）。
 */
function isForbiddenRoot(realDir) {
  const dirKey = keyOf(realDir)
  const homeReal = realpathOr(os.homedir())
  if (homeReal && keyOf(homeReal) === dirKey) return true
  if (dirKey === keyOf(path.parse(realDir).root)) return true
  return false
}

/**
 * 创建某实例的指令原件控制器。
 * @param {object} options
 * @param {string} options.instanceId 本实例 ID（如 'main' 或空间 ID）
 * @param {string} [options.instanceName] 本实例显示名称
 * @param {string} options.instanceHome 本实例自己的 DSH 家（用户 AGENTS.md 位于其根）
 * @param {() => ({primaryDir?: string, extraDirs?: string[]} | Array)} [options.getDirectories] 授权目录读取器
 * @param {() => object} [options.getRecord] 备选：从空间记录读取 primaryDir / extraDirs
 * @param {() => Array<{id:string,name?:string,primaryDir?:string,extraDirs?:string[]}>} [options.getInstances]
 *   全部实例清单（含主端），用于计算项目原件影响范围；省略时只知道自己。
 * @param {string} [options.fileName='AGENTS.md']
 * @param {number} [options.maxBytes=1048576]
 */
export function createInstanceInstructions(options = {}) {
  const instanceId = typeof options.instanceId === 'string' ? options.instanceId.trim() : ''
  if (!instanceId) {
    const err = new Error('instanceId 不能为空 / instanceId is required')
    err.code = 'MISSING_INSTANCE_ID'
    throw err
  }
  if (typeof options.instanceHome !== 'string' || !options.instanceHome.trim()) {
    const err = new Error('instanceHome 必须显式给出，绝不回退真实用户目录 / instanceHome is required')
    err.code = 'MISSING_INSTANCE_HOME'
    throw err
  }
  const fileName = normalizeFileName(options.fileName)
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? Math.floor(options.maxBytes)
    : DEFAULT_MAX_INSTRUCTIONS_BYTES

  let instanceHomeInput = path.resolve(options.instanceHome)
  let canonicalHome = realpathOr(instanceHomeInput)
  if (!canonicalHome || !isDirectory(canonicalHome)) {
    const err = new Error('instanceHome 不存在或不是目录 / instanceHome is not an existing directory')
    err.code = 'INVALID_INSTANCE_HOME'
    throw err
  }
  if (isForbiddenRoot(canonicalHome)) {
    const err = new Error('拒绝把真实用户目录或根目录当作实例家 / Refusing real user home or filesystem root as instanceHome')
    err.code = 'UNSAFE_INSTANCE_HOME'
    throw err
  }
  instanceHomeInput = canonicalHome

  const displayName = () => {
    if (typeof options.instanceName === 'string' && options.instanceName.trim()) return options.instanceName.trim()
    try {
      const rows = options.getInstances?.()
      const self = Array.isArray(rows) ? rows.find((r) => r && String(r.id ?? r.spaceId ?? r.instanceId ?? '') === instanceId) : null
      if (self?.name) return String(self.name)
    } catch {}
    return instanceId
  }

  function readDirectories() {
    let value
    try {
      if (typeof options.getDirectories === 'function') value = options.getDirectories()
      else if (options.getDirectories && typeof options.getDirectories === 'object') value = options.getDirectories
    } catch { value = undefined }
    let primaryDir, extraDirs = []
    if (Array.isArray(value)) {
      primaryDir = value[0]
      extraDirs = value.slice(1)
    } else if (value && typeof value === 'object') {
      primaryDir = value.primaryDir
      extraDirs = Array.isArray(value.extraDirs) ? value.extraDirs : []
    }
    if (!primaryDir && typeof options.getRecord === 'function') {
      try {
        const rec = options.getRecord()
        primaryDir = rec?.primaryDir
        extraDirs = Array.isArray(rec?.extraDirs) ? rec.extraDirs : extraDirs
      } catch {}
    }
    if (!primaryDir) primaryDir = options.primaryDir
    if ((!Array.isArray(extraDirs) || extraDirs.length === 0) && Array.isArray(options.extraDirs)) extraDirs = options.extraDirs
    const rows = []
    const seen = new Set()
    const push = (dir, role) => {
      if (typeof dir !== 'string' || !dir.trim()) return
      const k = keyOf(path.resolve(dir))
      if (seen.has(k)) return
      seen.add(k)
      rows.push({ dir: path.resolve(dir), role })
    }
    push(primaryDir, 'primary')
    for (const d of Array.isArray(extraDirs) ? extraDirs : []) push(d, 'extra')
    return rows
  }

  /** 首次解析每个配置目录的真实路径；之后若真实路径变化（被改成联接/替换）一律拒绝。 */
  const rootCache = new Map()
  function resolveProjectRoot(dirInput) {
    const cacheKey = keyOf(dirInput)
    const current = realpathOr(dirInput)
    if (!current || !isDirectory(current)) {
      return fail('DIRECTORY_UNAVAILABLE', `授权目录不可用 / Authorized directory unavailable: ${dirInput}`, { directory: dirInput })
    }
    if (isForbiddenRoot(current)) {
      return fail('UNSAFE_DIRECTORY', `拒绝把真实用户目录或根目录当作项目目录 / Refusing real user home or filesystem root: ${dirInput}`, { directory: dirInput })
    }
    const prev = rootCache.get(cacheKey)
    if (prev && keyOf(prev) !== keyOf(current)) {
      return fail('ROOT_REDIRECTED', `授权目录的真实路径已变化（疑似被联接重定向），已拒绝 / Authorized directory now resolves elsewhere (possible link redirection): ${dirInput}`, { directory: dirInput })
    }
    if (!prev) rootCache.set(cacheKey, current)
    return { ok: true, root: current, rootInput: dirInput }
  }

  function inspectTarget(target) {
    const now = realpathOr(target.rootInput)
    if (!now || !isDirectory(now)) return fail('DIRECTORY_UNAVAILABLE', `目录不可用 / Directory unavailable: ${target.rootInput}`)
    if (keyOf(now) !== keyOf(target.root)) {
      return fail('ROOT_REDIRECTED', `目录真实路径已变化，已拒绝读写 / Directory now resolves elsewhere; refused: ${target.rootInput}`)
    }
    const abs = path.join(target.root, fileName)
    let st
    try {
      st = fs.lstatSync(abs)
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { ok: true, exists: false, revision: 'missing', hash: null, size: 0, modifiedAt: null, content: '' }
      }
      return fail('STAT_FAILED', `无法检查指令文件 / Cannot inspect instruction file: ${err?.message || err}`)
    }
    if (st.isSymbolicLink()) {
      return fail('LINK_FORBIDDEN', `指令文件是符号链接或联接，已拒绝 / Instruction file is a symlink or junction; refused: ${abs}`)
    }
    if (!st.isFile()) {
      return fail('NOT_REGULAR_FILE', `指令路径不是普通文件 / Instruction path is not a regular file: ${abs}`)
    }
    const real = realpathOr(abs)
    if (!real || keyOf(real) !== keyOf(abs)) {
      return fail('LINK_FORBIDDEN', `指令文件解析到目录之外，已拒绝 / Instruction file resolves outside its authorized directory: ${abs}`)
    }
    if (st.size > maxBytes) {
      return fail('TOO_LARGE', `指令文件超过大小上限 / Instruction file exceeds the size limit (${maxBytes} bytes)`, { size: st.size })
    }
    let buf
    try {
      buf = fs.readFileSync(abs)
    } catch (err) {
      return fail('READ_FAILED', `读取指令文件失败 / Cannot read instruction file: ${err?.message || err}`)
    }
    return {
      ok: true,
      exists: true,
      revision: revisionOf(buf),
      hash: hashOf(buf),
      size: buf.length,
      modifiedAt: st.mtime ? new Date(st.mtime).toISOString() : null,
      content: buf.toString('utf8'),
    }
  }

  function selfDirs() {
    return readDirectories().map((r) => r.dir)
  }

  function instanceMatchesDir(rec, canonicalDir) {
    const dirs = []
    if (rec?.primaryDir) dirs.push(rec.primaryDir)
    if (Array.isArray(rec?.extraDirs)) dirs.push(...rec.extraDirs)
    if (rec?.directories && typeof rec.directories === 'object') {
      if (rec.directories.primaryDir) dirs.push(rec.directories.primaryDir)
      if (Array.isArray(rec.directories.extraDirs)) dirs.push(...rec.directories.extraDirs)
    }
    const want = keyOf(canonicalDir)
    for (const d of dirs) {
      if (typeof d !== 'string' || !d.trim()) continue
      const real = realpathOr(d)
      if (real && keyOf(real) === want) return true
    }
    return false
  }

  function affectedFor(target) {
    const self = { id: instanceId, name: displayName(), self: true }
    if (target.kind === 'user') return [self]
    const rows = []
    const seen = new Set()
    const add = (row) => {
      if (!row || !row.id || seen.has(row.id)) return
      seen.add(row.id)
      rows.push(row)
    }
    add(self)
    let list = []
    try {
      const got = typeof options.getInstances === 'function' ? options.getInstances() : options.getInstances
      if (Array.isArray(got)) list = got
    } catch { list = [] }
    for (const rec of list) {
      if (!rec || typeof rec !== 'object') continue
      const id = String(rec.id ?? rec.spaceId ?? rec.instanceId ?? '').trim()
      if (!id || id === instanceId) continue
      if (!instanceMatchesDir(rec, target.root)) continue
      add({ id, name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : id, self: false })
    }
    // 自己总是受影响（目标来自本实例授权目录）；若动态目录已变化仍保留自身条目。
    return rows
  }

  function impactOf(target, affected) {
    const names = affected.map((r) => `${r.name}（${r.id}）`).join('、') || displayName()
    const shared = affected.some((r) => !r.self)
    if (target.kind === 'user') {
      return {
        affected: affected.map((r) => ({ id: r.id, name: r.name, self: r.self })),
        affectedIds: affected.map((r) => r.id),
        shared: false,
        requiresAck: false,
        notice: `本实例官方用户指令：${target.path}。保存只影响本实例「${displayName()}」，不改主端或其他实例。`,
        noticeEn: `Official user instructions for this instance: ${target.path}. Saving affects only "${displayName()}" and never the main profile or other instances.`,
      }
    }
    const other = affected.filter((r) => !r.self)
    return {
      affected: affected.map((r) => ({ id: r.id, name: r.name, self: r.self })),
      affectedIds: affected.map((r) => r.id),
      shared,
      requiresAck: true,
      notice: other.length
        ? `项目指令原件：${target.path}。修改会影响使用该目录的多个实例：${names}。项目原件是共享文件，请确认后再保存。`
        : `项目指令原件：${target.path}。将影响使用该目录的实例：${names}；其他实例一旦也打开此目录同样会读到新内容。`,
      noticeEn: other.length
        ? `Project instruction original: ${target.path}. Editing affects every instance using this directory: ${names}. This is a shared file; confirm before saving.`
        : `Project instruction original: ${target.path}. Affects instance(s) using this directory: ${names}; any other instance that opens it later will also read the change.`,
    }
  }

  function describe(target) {
    const affected = affectedFor(target)
    const impact = impactOf(target, affected)
    return {
      id: target.id,
      kind: target.kind,
      scope: target.kind === 'user' ? 'self-user' : 'project-original',
      path: target.path,
      root: target.root,
      fileName,
      role: target.role || null,
      label: target.label,
      affected: impact.affected,
      affectedIds: impact.affectedIds,
      shared: impact.shared,
      requiresAck: impact.requiresAck,
      notice: impact.notice,
      noticeEn: impact.noticeEn,
      impact,
    }
  }

  function enumerateTargets() {
    const rootNow = realpathOr(instanceHomeInput)
    if (!rootNow || !isDirectory(rootNow)) return fail('DIRECTORY_UNAVAILABLE', `实例家不可用 / Instance home unavailable: ${instanceHomeInput}`)
    if (keyOf(rootNow) !== keyOf(canonicalHome)) {
      return fail('ROOT_REDIRECTED', '实例家的真实路径已变化（疑似被联接重定向），已拒绝 / Instance home now resolves elsewhere; refused')
    }
    const targets = [{
      id: 'user',
      kind: 'user',
      root: canonicalHome,
      rootInput: instanceHomeInput,
      path: path.join(canonicalHome, fileName),
      role: 'user',
      label: `本实例用户指令 · ${displayName()}`,
    }]
    const issues = []
    const seenRoots = new Set([keyOf(canonicalHome)])
    for (const row of readDirectories()) {
      const resolved = resolveProjectRoot(row.dir)
      if (!resolved.ok) {
        issues.push({ code: resolved.code, error: resolved.error, directory: row.dir })
        continue
      }
      // 同一物理目录经不同路径列出（或与实例家重合）只登记一次，避免同 id 重复。
      if (seenRoots.has(keyOf(resolved.root))) continue
      seenRoots.add(keyOf(resolved.root))
      targets.push({
        id: `project:${shortHash(`project|${keyOf(resolved.root)}`, 12)}`,
        kind: 'project',
        root: resolved.root,
        rootInput: row.dir,
        path: path.join(resolved.root, fileName),
        role: row.role,
        label: `${row.role === 'primary' ? '主目录项目指令' : '附加目录项目指令'} · ${path.basename(resolved.root)}`,
      })
    }
    return { ok: true, targets, issues }
  }

  function resolveTarget(id) {
    if (typeof id !== 'string' || !id) return null
    const all = enumerateTargets()
    if (!all.ok) return { error: all }
    const target = all.targets.find((t) => t.id === id)
    return target ? { target } : null
  }

  /** 列出本实例用户指令与全部已授权目录项目原件（含不存在但可新建的目标）。 */
  function list() {
    const all = enumerateTargets()
    if (!all.ok) return all
    const targets = all.targets.map((target) => {
      const base = describe(target)
      const snap = inspectTarget(target)
      if (!snap.ok) return { ...base, status: 'blocked', code: snap.code, error: snap.error }
      const { content, ...meta } = snap
      return { ...base, status: 'ok', ...meta }
    })
    return {
      ok: true,
      instance: { id: instanceId, name: displayName(), home: canonicalHome },
      fileName,
      targets,
      issues: all.issues,
    }
  }

  /** 读取单个目标；返回 revision/hash 供写入时做 baseRevision。 */
  function read(id) {
    const resolved = resolveTarget(id)
    if (!resolved) return fail('UNKNOWN_TARGET', '未知的指令目标，请先重新 list() / Unknown instruction target; list() again')
    if (resolved.error) return resolved.error
    const { target } = resolved
    const base = describe(target)
    const snap = inspectTarget(target)
    if (!snap.ok) return { ...snap, ...base }
    return { ok: true, ...base, ...snap }
  }

  /** 比较基准 revision 与磁盘现值（不写盘）。 */
  function compare(input = {}) {
    const { id, baseRevision } = input && typeof input === 'object' ? input : {}
    const resolved = resolveTarget(id)
    if (!resolved) return fail('UNKNOWN_TARGET', '未知的指令目标 / Unknown instruction target')
    if (resolved.error) return resolved.error
    const { target } = resolved
    const base = describe(target)
    const snap = inspectTarget(target)
    if (!snap.ok) return { ...snap, ...base }
    const current = {
      exists: snap.exists,
      revision: snap.revision,
      hash: snap.hash,
      size: snap.size,
      modifiedAt: snap.modifiedAt,
    }
    return {
      ok: true,
      id: target.id,
      kind: target.kind,
      path: target.path,
      conflict: baseRevision !== snap.revision,
      baseRevision: baseRevision ?? null,
      current,
      ...(typeof input.content === 'string' ? { sameAsProposed: snap.content === input.content } : {}),
      affected: base.affected,
      affectedIds: base.affectedIds,
      impact: base.impact,
      notice: base.notice,
      noticeEn: base.noticeEn,
    }
  }

  /**
   * 受控写入。必须携带 baseRevision（read() 返回的 revision，或不存在时的 'missing'）。
   * 冲突时返回 CONFLICT 且绝不写盘；写项目原件还必须 acknowledgeImpact:true。
   */
  function write(input = {}) {
    if (!input || typeof input !== 'object') return fail('INVALID_INPUT', '无效的写入参数 / Invalid write input')
    const { id, content, baseRevision, acknowledgeImpact } = input
    if (typeof content !== 'string') return fail('INVALID_CONTENT', 'content 必须是字符串 / content must be a string')
    if (Buffer.byteLength(content, 'utf8') > maxBytes) {
      return fail('TOO_LARGE', `指令内容超过大小上限 / Instruction content exceeds the size limit (${maxBytes} bytes)`)
    }
    if (typeof baseRevision !== 'string' || !baseRevision) {
      return fail('BASE_REVISION_REQUIRED', '写入前必须先 read() 并携带 baseRevision（sha256:… 或 missing）/ Read first and pass baseRevision')
    }
    const resolved = resolveTarget(id)
    if (!resolved) return fail('UNKNOWN_TARGET', '未知的指令目标，请先重新 list() / Unknown instruction target; list() again')
    if (resolved.error) return resolved.error
    const { target } = resolved
    const base = describe(target)
    let snap = inspectTarget(target)
    if (!snap.ok) return { ...snap, ...base }
    const currentMeta = { exists: snap.exists, revision: snap.revision, hash: snap.hash, size: snap.size, modifiedAt: snap.modifiedAt }
    if (baseRevision !== snap.revision) {
      return {
        ok: false,
        code: 'CONFLICT',
        conflict: true,
        error: '原件已在别处被修改，已拒绝覆盖；请重新读取并对比后再保存 / The original changed elsewhere; re-read and compare before saving',
        id: target.id,
        kind: target.kind,
        path: target.path,
        baseRevision,
        current: currentMeta,
        affected: base.affected,
        affectedIds: base.affectedIds,
        impact: base.impact,
        notice: base.notice,
        noticeEn: base.noticeEn,
      }
    }
    if (base.requiresAck && acknowledgeImpact !== true) {
      return {
        ok: false,
        code: 'IMPACT_ACK_REQUIRED',
        requiresAck: true,
        error: `${base.notice} ${base.noticeEn}`,
        id: target.id,
        kind: target.kind,
        path: target.path,
        current: currentMeta,
        affected: base.affected,
        affectedIds: base.affectedIds,
        impact: base.impact,
        notice: base.notice,
        noticeEn: base.noticeEn,
      }
    }
    // 内容与原件相同：不触碰文件、不改变 mtime。
    if (snap.exists && snap.content === content) {
      return {
        ok: true,
        changed: false,
        id: target.id,
        kind: target.kind,
        path: target.path,
        revision: snap.revision,
        hash: snap.hash,
        size: snap.size,
        modifiedAt: snap.modifiedAt,
        affected: base.affected,
        affectedIds: base.affectedIds,
        impact: base.impact,
        notice: base.notice,
        noticeEn: base.noticeEn,
      }
    }
    // 落盘前再次核对（防同进程其他回调或外部改动造成的 TOCTOU 窗口）。
    snap = inspectTarget(target)
    if (!snap.ok) return { ...snap, ...base }
    if (snap.revision !== baseRevision) {
      return {
        ok: false,
        code: 'CONFLICT',
        conflict: true,
        error: '原件在保存前刚被修改，已拒绝覆盖 / The original changed just before saving; refused',
        id: target.id,
        kind: target.kind,
        path: target.path,
        baseRevision,
        current: { exists: snap.exists, revision: snap.revision, hash: snap.hash, size: snap.size, modifiedAt: snap.modifiedAt },
        affected: base.affected,
        affectedIds: base.affectedIds,
        impact: base.impact,
        notice: base.notice,
        noticeEn: base.noticeEn,
      }
    }
    try {
      writeFileAtomic(target.path, content)
    } catch (err) {
      return fail('WRITE_FAILED', `写入失败，原件未被替换 / Write failed: ${err?.message || err}`, { id: target.id, path: target.path })
    }
    const after = inspectTarget(target)
    if (!after.ok) return { ...after, ...base }
    return {
      ok: true,
      changed: true,
      id: target.id,
      kind: target.kind,
      path: target.path,
      revision: after.revision,
      hash: after.hash,
      size: after.size,
      modifiedAt: after.modifiedAt,
      affected: base.affected,
      affectedIds: base.affectedIds,
      impact: base.impact,
      notice: base.notice,
      noticeEn: base.noticeEn,
    }
  }

  return { list, read, compare, write }
}
