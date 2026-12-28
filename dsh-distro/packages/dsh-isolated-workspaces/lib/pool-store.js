/**
 * 公共资源池独立版本化包仓库（`resource-pool/packages.json` + `versions/<uuid>/` + `runtime/`）。
 *
 * 职责：
 * 1. 托管完全属于公共资源池的 npm 插件、npm MCP、本地拷贝包与本地开发只读联接（`devLink`），
 *    完全脱离任何工作空间目录；
 * 2. 复用 `online-store.js` 的非空原子锁（含死进程 PID 回收）与目录树防篡改哈希（50,000 文件 / 320 MiB）；
 * 3. 提供池自有 stdio MCP 默认隔离工作目录 `resource-pool/runtime/<safeName>`；
 * 4. 提供自动 GC（清理既非当前版也非上 1 回退版、且无任何活跃引用的旧 `versions/<uuid>`）与 Doctor 巡检。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { safeRemoveDir, writeJsonAtomic } from './fs-utils.js'
import { checkLocalImportPathBoundary } from './pool-lineage.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MAX_FILES = 50000
const MAX_TOTAL_BYTES = 320 * 1024 * 1024
const MAX_FILE_BYTES = 256 * 1024 * 1024
const MAX_INDEX_BYTES = 16 * 1024 * 1024

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const stat = f => fs.lstatSync(f, { throwIfNoEntry: false })
const same = (a, b) => path.relative(a, b) === ''
const sha256 = data => createHash('sha256').update(data).digest('hex')

export class PoolStoreError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function fail(code, message) {
  throw new PoolStoreError(code, message)
}

function check(ok, code, message) {
  if (!ok) fail(code, message)
}

function isRealDir(dir) {
  const s = stat(dir)
  return Boolean(s?.isDirectory() && !s.isSymbolicLink() && same(dir, fs.realpathSync.native(dir)))
}

export function ensurePoolRoot(mainHome, create = true) {
  check(typeof mainHome === 'string' && path.isAbsolute(mainHome), 'STORAGE_ERROR', '缺少有效主目录 / Missing valid main home')
  let cur = path.resolve(mainHome)
  check(isRealDir(cur), 'STORAGE_ERROR', '主目录无效或含链接 / Invalid or linked main home')
  cur = fs.realpathSync.native(cur)
  for (const part of ['plugin-data', 'dsh-isolated-workspaces', 'resource-pool']) {
    cur = path.join(cur, part)
    let st = stat(cur)
    if (!st) {
      if (!create) return null
      fs.mkdirSync(cur, { mode: 0o700 })
      st = stat(cur)
    }
    check(st?.isDirectory() && !st.isSymbolicLink() && same(cur, fs.realpathSync.native(cur)),
      'STORAGE_ERROR', '资源池目录含链接或类型异常 / Unsafe resource pool directory')
  }
  return cur
}

export function ensurePoolSubdir(mainHome, sub, create = true) {
  const root = ensurePoolRoot(mainHome, create)
  if (!root) return null
  const dir = path.join(root, sub)
  let st = stat(dir)
  if (!st) {
    if (!create) return null
    fs.mkdirSync(dir, { mode: 0o700 })
    st = stat(dir)
  }
  check(st?.isDirectory() && !st.isSymbolicLink() && same(dir, fs.realpathSync.native(dir)),
    'STORAGE_ERROR', `资源池子目录异常 (${sub}) / Unsafe resource pool subdirectory`)
  return dir
}

/**
 * 为池自有 stdio MCP 创建独立的默认运行目录 `resource-pool/runtime/<safeName>`，
 * 避免污染主目录 `~/.dsh`。
 */
export function ensurePoolRuntimeDir(mainHome, serverName) {
  const safe = String(serverName || '').trim().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
  check(safe && safe !== '.' && safe !== '..', 'INVALID_ARGUMENT', '无效的 MCP 运行目录名 / Invalid MCP runtime name')
  const rtRoot = ensurePoolSubdir(mainHome, 'runtime', true)
  const dir = path.join(rtRoot, safe)
  let st = stat(dir)
  if (!st) {
    fs.mkdirSync(dir, { mode: 0o700 })
    st = stat(dir)
  }
  check(st?.isDirectory() && !st.isSymbolicLink() && same(dir, fs.realpathSync.native(dir)),
    'STORAGE_ERROR', '池 MCP 运行目录异常 / Unsafe pool MCP runtime directory')
  return dir
}

export function dirIdentity(dir) {
  const s = fs.lstatSync(dir, { bigint: true })
  check(s.isDirectory() && same(dir, fs.realpathSync.native(dir)), 'TAMPERED', '版本目录含链接或已变更 / Version directory linked or changed')
  return `${s.dev}:${s.ino}:${s.birthtimeNs}`
}

/**
 * 计算池版本目录树的全量内容哈希（拒绝软链、硬链接、设备文件与超限包）。
 */
export function hashVersionTree(dir, expectedIdentity = null) {
  try {
    const id = dirIdentity(dir)
    if (expectedIdentity && id !== expectedIdentity) fail('TAMPERED', '版本目录身份不匹配 / Version directory identity mismatch')
    const hash = createHash('sha256')
    let entries = 0
    let bytes = 0
    const buf = Buffer.allocUnsafe(128 * 1024)
    function visit(parent, depth) {
      check(depth <= 80, 'LIMIT_EXCEEDED', '版本目录层级过深 / Version directory too deep')
      for (const name of fs.readdirSync(parent).sort()) {
        const file = path.join(parent, name)
        const s = fs.lstatSync(file)
        check(++entries <= MAX_FILES, 'LIMIT_EXCEEDED', '版本文件数超过 50,000 上限 / Too many files in package version')
        check(!s.isSymbolicLink(), 'TAMPERED', '版本目录包含符号链接 / Symlink found in package version')
        const rel = path.relative(dir, file).split(path.sep).join('/')
        hash.update(JSON.stringify([rel, s.mode, s.isDirectory() ? 'dir' : s.size]))
        if (s.isDirectory()) {
          check(same(file, fs.realpathSync.native(file)), 'TAMPERED', '版本子目录被重定向 / Redirected subdirectory')
          visit(file, depth + 1)
        } else {
          bytes += s.size
          check(s.isFile() && s.nlink === 1 && s.size <= MAX_FILE_BYTES && bytes <= MAX_TOTAL_BYTES,
            'LIMIT_EXCEEDED', '版本文件类型异常或超过 320 MiB 限制 / Invalid or oversized package file')
          const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
          try {
            const actual = fs.fstatSync(fd)
            check(actual.isFile() && actual.ino === s.ino && actual.dev === s.dev && actual.nlink === 1, 'TAMPERED', '文件校验时发生变化 / File changed during verification')
            for (let left = s.size; left > 0;) {
              const n = fs.readSync(fd, buf, 0, Math.min(buf.length, left), null)
              check(n > 0, 'TAMPERED', '读取失败 / Read failed')
              hash.update(buf.subarray(0, n))
              left -= n
            }
          } finally {
            fs.closeSync(fd)
          }
        }
      }
    }
    visit(dir, 0)
    return { identity: id, hash: hash.digest('hex'), fileCount: entries, totalBytes: bytes }
  } catch (err) {
    if (err instanceof PoolStoreError) throw err
    fail('TAMPERED', '版本目录校验失败或已被修改 / Version directory verification failed or tampered')
  }
}

// 非空目录原子锁（与 online-store.js 相同安全模型，支持死进程 PID 回收）
function acquirePoolWriterLock(root) {
  const lock = path.join(root, 'writer.lock')
  const token = `${process.pid}-${randomUUID()}`
  const temp = path.join(root, `.lock-${token}`)
  fs.mkdirSync(temp, { mode: 0o700 })
  try {
    fs.writeFileSync(path.join(temp, token), '', { flag: 'wx', mode: 0o600 })
    if (stat(lock)) {
      check(isRealDir(lock), 'BUSY', '资源池正忙 / Resource pool is busy')
      const files = fs.readdirSync(lock)
      if (files.length) {
        const [marker] = files
        const split = marker.indexOf('-')
        const pid = Number(marker.slice(0, split))
        check(files.length === 1 && UUID_RE.test(marker.slice(split + 1)) && Number.isSafeInteger(pid) && pid > 0, 'BUSY', '资源池正忙 / Resource pool is busy')
        try { process.kill(pid, 0); fail('BUSY', '资源池正忙，请稍后重试 / Resource pool is busy; retry') } catch (e) {
          if (e instanceof PoolStoreError) throw e
          check(e?.code === 'ESRCH', 'BUSY', '资源池正忙，请稍后重试 / Resource pool is busy; retry')
        }
        const dead = path.join(lock, marker)
        const s = stat(dead)
        check(s?.isFile() && s.nlink === 1 && s.size === 0, 'BUSY', '资源池锁状态异常 / Resource pool lock state invalid')
        fs.unlinkSync(dead)
      }
      fs.rmdirSync(lock)
    }
    fs.renameSync(temp, lock)
  } catch (err) {
    try { if (stat(temp)) { fs.unlinkSync(path.join(temp, token)); fs.rmdirSync(temp) } } catch {}
    if (err instanceof PoolStoreError) throw err
    fail('BUSY', '资源池正在写入，请稍后重试 / Resource pool is busy; retry')
  }
  return {
    release() {
      try {
        if (stat(path.join(lock, token))?.isFile()) {
          fs.unlinkSync(path.join(lock, token))
          fs.rmdirSync(lock)
        }
      } catch {}
    },
  }
}

export function withPoolPackageLock(mainHome, fn) {
  const root = ensurePoolRoot(mainHome, true)
  ensurePoolSubdir(mainHome, 'versions', true)
  const lock = acquirePoolWriterLock(root)
  try {
    return fn(root)
  } finally {
    lock.release()
  }
}

function packagesFile(root) {
  return path.join(root, 'packages.json')
}

function sealPackages(root, body) {
  return sha256(JSON.stringify([root, body]))
}

export function readPoolPackages(mainHome) {
  const root = ensurePoolRoot(mainHome, false)
  if (!root) return { schema: 1, entries: {}, versions: {} }
  const file = packagesFile(root)
  const st = stat(file)
  if (!st) return { schema: 1, entries: {}, versions: {} }
  check(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size <= MAX_INDEX_BYTES && same(file, fs.realpathSync.native(file)),
    'STORAGE_ERROR', '池包索引文件异常 / Invalid pool packages index')
  let parsed
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch {
    fail('STORAGE_ERROR', '池包索引损坏 / Corrupt pool packages index')
  }
  check(plain(parsed) && plain(parsed.body) && parsed.body.schema === 1 &&
    plain(parsed.body.entries) && plain(parsed.body.versions) &&
    parsed.checksum === sealPackages(root, parsed.body),
    'TAMPERED', '池包索引校验失败 / Pool packages index checksum mismatch')
  return parsed.body
}

export function writePoolPackages(mainHome, body) {
  const root = ensurePoolRoot(mainHome, true)
  const file = packagesFile(root)
  const st = stat(file)
  if (st) check(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && same(file, fs.realpathSync.native(file)),
    'STORAGE_ERROR', '池包索引路径异常 / Unsafe pool packages index')
  const payload = { body: { schema: 1, entries: body.entries || {}, versions: body.versions || {} }, checksum: sealPackages(root, { schema: 1, entries: body.entries || {}, versions: body.versions || {} }) }
  writeJsonAtomic(file, payload)
  try { fs.chmodSync(file, 0o600) } catch {}
  return payload.body
}

export function versionDirOf(mainHome, versionId) {
  check(typeof versionId === 'string' && UUID_RE.test(versionId), 'INVALID_ARGUMENT', '无效的版本 ID / Invalid version id')
  const root = ensurePoolRoot(mainHome, false)
  check(root, 'NOT_FOUND', '资源池目录不存在 / Resource pool missing')
  return path.join(root, 'versions', versionId)
}

/**
 * 在新的不可变版本目录 `versions/<uuid>` 中执行 `stageFn(dir)`，完成后校验并写入 `packages.json`。
 */
export async function stagePoolPackageVersion({ mainHome, entryId, kind, name, version, packageName = null, bin = null, args = [], sourceMeta = {}, stageFn }) {
  const root = ensurePoolRoot(mainHome, true)
  const versionsRoot = ensurePoolSubdir(mainHome, 'versions', true)
  const versionId = randomUUID()
  const dir = path.join(versionsRoot, versionId)
  fs.mkdirSync(dir, { mode: 0o700 })
  try {
    const extra = (await stageFn(dir)) || {}
    const measured = hashVersionTree(dir)
    const now = new Date().toISOString()
    const record = {
      versionId,
      entryId,
      kind,
      name,
      version: String(version || ''),
      packageName: extra.packageName || packageName || name,
      bin: extra.bin ?? bin ?? null,
      args: Array.isArray(extra.args) ? extra.args : (Array.isArray(args) ? args : []),
      sourceMeta: { ...sourceMeta, ...(plain(extra.sourceMeta) ? extra.sourceMeta : {}) },
      identity: measured.identity,
      hash: measured.hash,
      fileCount: measured.fileCount,
      totalBytes: measured.totalBytes,
      createdAt: now,
    }
    withPoolPackageLock(mainHome, () => {
      const doc = readPoolPackages(mainHome)
      doc.versions[versionId] = record
      const prev = plain(doc.entries[entryId]) ? doc.entries[entryId] : null
      const previousVersionId = prev?.currentVersionId && prev.currentVersionId !== versionId ? prev.currentVersionId : (prev?.previousVersionId || null)
      doc.entries[entryId] = {
        entryId,
        kind,
        name,
        mode: 'copy',
        currentVersionId: versionId,
        ...(previousVersionId ? { previousVersionId } : {}),
        updatedAt: now,
      }
      writePoolPackages(mainHome, doc)
    })
    return { ...record, dir }
  } catch (err) {
    try { safeRemoveDir(dir) } catch {}
    throw err
  }
}

/**
 * 登记本地开发只读联接模式（`devLink`）：仅记录指向外部开发目录的指针，不拷贝不修改外部目录。
 */
export function registerPoolDevLink({ mainHome, entryId, kind, name, version, targetDir, packageName = null, hiddenSpaceIds = [], sourceMeta = {} }) {
  const boundary = checkLocalImportPathBoundary(targetDir, { mainHome, hiddenSpaceIds })
  check(!boundary.forbidden, 'FORBIDDEN_PATH', boundary.reason || '禁止联接该路径 / Path is forbidden')
  const realTarget = boundary.realPath
  const st = stat(realTarget)
  check(st && !st.isSymbolicLink() && (st.isDirectory() || st.isFile()), 'INVALID_ARGUMENT', '开发联接目标不存在或含符号链接 / Dev link target missing or linked')
  const now = new Date().toISOString()
  return withPoolPackageLock(mainHome, () => {
    const doc = readPoolPackages(mainHome)
    doc.entries[entryId] = {
      entryId,
      kind,
      name,
      mode: 'devLink',
      devLink: true,
      targetPath: realTarget,
      isFile: st.isFile(),
      packageName: packageName || name,
      version: String(version || 'dev'),
      sourceMeta,
      updatedAt: now,
    }
    writePoolPackages(mainHome, doc)
    return doc.entries[entryId]
  })
}

export function getPoolPackageEntry(mainHome, entryId) {
  try {
    const doc = readPoolPackages(mainHome)
    const entry = doc.entries[entryId]
    if (!plain(entry)) return null
    if (entry.devLink) return { ...entry }
    const current = entry.currentVersionId ? doc.versions[entry.currentVersionId] || null : null
    const previous = entry.previousVersionId ? doc.versions[entry.previousVersionId] || null : null
    return { ...entry, current, previous }
  } catch {
    return null
  }
}

/**
 * 严格核验池中指定版本目录未丢失、未被篡改（用于 fail-closed 启动与 Doctor）。
 */
export function verifyPoolVersion(mainHome, versionId, expectedHash = null) {
  const doc = readPoolPackages(mainHome)
  const rec = doc.versions[versionId]
  check(plain(rec), 'POOL_VERSION_MISSING', `公共池版本记录缺失 (${versionId}) / Pool version metadata missing`)
  const dir = versionDirOf(mainHome, versionId)
  check(isRealDir(dir), 'POOL_VERSION_MISSING', `公共池版本目录缺失 (${rec.name}@${rec.version}) / Pool version directory missing`)
  const measured = hashVersionTree(dir, rec.identity)
  check(measured.hash === rec.hash, 'POOL_VERSION_TAMPERED', `公共池版本内容已被修改 (${rec.name}@${rec.version}) / Pool version tampered`)
  if (expectedHash) {
    check(measured.hash === expectedHash, 'POOL_VERSION_TAMPERED', `公共池版本哈希与绑定记录不符 (${rec.name}) / Pool version hash mismatch`)
  }
  return { ok: true, dir, record: rec, hash: measured.hash }
}

/**
 * 严格核验 `devLink` 外部开发目录/文件仍存在且合法（用于 fail-closed 启动与 Doctor）。
 */
export function verifyPoolDevLink(mainHome, entryId) {
  const doc = readPoolPackages(mainHome)
  const entry = doc.entries[entryId]
  check(plain(entry) && entry.devLink === true && typeof entry.targetPath === 'string', 'POOL_DEVLINK_MISSING', '开发联接记录缺失 / Dev link metadata missing')
  const st = stat(entry.targetPath)
  check(st && !st.isSymbolicLink() && (entry.isFile ? st.isFile() : st.isDirectory()),
    'POOL_DEVLINK_MISSING', `外部开发联接目标已丢失 (${entry.name}) / External dev link target missing`)
  const real = fs.realpathSync.native(entry.targetPath)
  check(same(real, entry.targetPath), 'POOL_DEVLINK_TAMPERED', `外部开发联接路径被重定向 (${entry.name}) / External dev link redirected`)
  return { ok: true, targetPath: real, entry }
}

/**
 * 移除池条目在 `packages.json` 中的登记，并尝试回收其不再被引用的版本目录。
 */
export function removePoolPackageEntry(mainHome, entryId, referencedVersionIds = new Set()) {
  const root = ensurePoolRoot(mainHome, false)
  if (!root || !stat(packagesFile(root))) return { ok: true, removedVersions: [] }
  const removedVersions = []
  withPoolPackageLock(mainHome, () => {
    const doc = readPoolPackages(mainHome)
    delete doc.entries[entryId]
    for (const [vid, rec] of Object.entries(doc.versions)) {
      if (rec?.entryId === entryId && !referencedVersionIds.has(vid)) {
        const dir = path.join(root, 'versions', vid)
        try {
          if (stat(dir)) safeRemoveDir(dir)
          delete doc.versions[vid]
          removedVersions.push(vid)
        } catch {
          // Windows 文件句柄占用时保留记录待下次 GC
        }
      }
    }
    writePoolPackages(mainHome, doc)
  })
  return { ok: true, removedVersions }
}

/**
 * 自动 GC：清理既非任何条目的当前版、也非上 1 回退版、也未被显式引用（如 pendingUpdate / 运行中空间）的旧版本目录。
 */
export function gcUnusedPoolVersions(mainHome, extraKeepVersionIds = new Set()) {
  const root = ensurePoolRoot(mainHome, false)
  if (!root) return { ok: true, removed: [], deferred: [] }
  const versionsRoot = ensurePoolSubdir(mainHome, 'versions', false)
  if (!versionsRoot) return { ok: true, removed: [], deferred: [] }
  const removed = []
  const deferred = []
  withPoolPackageLock(mainHome, () => {
    const doc = readPoolPackages(mainHome)
    const keep = new Set(extraKeepVersionIds)
    for (const entry of Object.values(doc.entries)) {
      if (!plain(entry)) continue
      if (entry.currentVersionId) keep.add(entry.currentVersionId)
      if (entry.previousVersionId) keep.add(entry.previousVersionId)
    }
    // 清理元数据里无引用的历史版本
    for (const vid of Object.keys(doc.versions)) {
      if (keep.has(vid)) continue
      const dir = path.join(versionsRoot, vid)
      try {
        if (stat(dir)) safeRemoveDir(dir)
        delete doc.versions[vid]
        removed.push(vid)
      } catch {
        deferred.push(vid)
      }
    }
    // 清理磁盘上完全孤立的 versions/<dir>
    for (const name of fs.readdirSync(versionsRoot)) {
      if (keep.has(name) || Object.hasOwn(doc.versions, name)) continue
      const dir = path.join(versionsRoot, name)
      try {
        safeRemoveDir(dir)
        removed.push(name)
      } catch {
        deferred.push(name)
      }
    }
    writePoolPackages(mainHome, doc)
  })
  return { ok: true, removed, deferred }
}

/**
 * 供体检医生（Doctor）巡检池版本库健康状态。
 */
export function inspectPoolStoreHealth(mainHome) {
  const root = ensurePoolRoot(mainHome, false)
  if (!root) return { ok: true, present: false, packageCount: 0, versionCount: 0, orphanDirs: [], issues: [] }
  const file = packagesFile(root)
  if (!stat(file)) return { ok: true, present: false, packageCount: 0, versionCount: 0, orphanDirs: [], issues: [] }
  let doc
  try {
    doc = readPoolPackages(mainHome)
  } catch (err) {
    return {
      ok: false,
      present: true,
      packageCount: 0,
      versionCount: 0,
      orphanDirs: [],
      issues: [{ code: 'pool_packages_corrupt', severity: 'error', message: err instanceof Error ? err.message : '池包索引损坏' }],
    }
  }
  const issues = []
  for (const entry of Object.values(doc.entries)) {
    if (!plain(entry)) continue
    if (entry.devLink) {
      try { verifyPoolDevLink(mainHome, entry.entryId) } catch (err) {
        issues.push({ code: 'pool_devlink_broken', severity: 'error', entryId: entry.entryId, name: entry.name, message: err instanceof Error ? err.message : '开发联接失效' })
      }
      continue
    }
    if (entry.currentVersionId) {
      try { verifyPoolVersion(mainHome, entry.currentVersionId) } catch (err) {
        issues.push({ code: 'pool_version_corrupt', severity: 'error', entryId: entry.entryId, name: entry.name, versionId: entry.currentVersionId, message: err instanceof Error ? err.message : '版本目录损坏' })
      }
    }
  }
  const versionsRoot = ensurePoolSubdir(mainHome, 'versions', false)
  const orphanDirs = []
  if (versionsRoot) {
    for (const name of fs.readdirSync(versionsRoot)) {
      if (!Object.hasOwn(doc.versions, name)) {
        orphanDirs.push(name)
        issues.push({ code: 'pool_orphan_version', severity: 'warning', versionId: name, message: `存在孤立版本目录 ${name}` })
      }
    }
  }
  return {
    ok: issues.every(i => i.severity !== 'error'),
    present: true,
    packageCount: Object.keys(doc.entries).length,
    versionCount: Object.keys(doc.versions).length,
    orphanDirs,
    issues,
  }
}
