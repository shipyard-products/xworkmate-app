// Conservative migration for the legacy explicit ``sharedPluginData`` junction model.
//
// This module only separates a space's plugin configuration/data from the main
// plugin-data directory. It does NOT create a same-process scoped runtime, a
// separate plugin process, or promise that arbitrary plugin state is portable.
// Anything outside a small, known JSON layout is reported as blocked and left
// byte-for-byte untouched. The main directory is never modified.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { isValidSpaceId } from './paths.js'
import { safeRemoveDir, writeFileAtomic, writeJsonAtomic } from './fs-utils.js'
import { syncResourceConfig } from './center-sync.js'
import { detachedSettings, portableValue } from './plugin-settings.js'

const HUB = 'dsh-session-hub'
const ADAPTERS = new Map([
  ['dsh-int-model-router', ['router', 'routes.json']],
  ['dsh-prompt-palette', ['prompts', 'prompts.json']],
  ['dsh-int-tool-visibility-gate', ['gate', 'templates.json']],
  ['dsh-int-model-search', ['picker', 'favorites.json']],
])
const HUB_FILES = [...ADAPTERS.values()].map(([type, file]) => `${type}/${file}`)
const GENERIC_FILES = ['config.json', 'settings.json', 'preferences.json', 'options.json', 'templates.json']
const RESERVED_PLUGINS = new Set(['dsh-isolated-workspaces', 'dsh-workspaces', 'dsh-opencode-pool'])
const PLUGIN_NAME_RE = /^(?:@[a-z0-9_-][\w.-]*\/)?[a-z0-9-][\w.-]*$/i
const MIGRATION_ID_RE = /^mig-\d{13}-[a-f0-9]{6}$/
const SYNC_ID_RE = /^sync-\d{13}-[a-f0-9]{6}$/
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TREE_ENTRIES = 200
const MAX_WORKSPACE_BYTES = 16 * 1024 * 1024
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024
const LINK_KIND = process.platform === 'win32' ? 'junction' : 'dir'
const SEPARATION = Object.freeze({
  kind: 'data-and-config-only',
  sameProcess: false,
  processIsolation: false,
  automaticReload: false,
  notice: '仅把限定范围内的插件数据与可迁移配置复制为空间本地副本；主端共享数据不改。这不是同进程隔离或独立进程，也不会自动重载。',
  noticeEn: 'Copies only allowlisted plugin data and portable configuration into a space-local copy; shared main data is untouched. This is not same-process or process isolation and never reloads automatically.',
})

class MigrationIssue extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'MigrationIssue'
    this.code = code
  }
}

const nowIso = () => new Date().toISOString()
const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const lstat = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) || null
const sameStrings = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i])
const itemKey = (spaceId, plugin) => `${spaceId}\u0000${plugin}`
const separation = () => ({ ...SEPARATION })

function failure(action, code, error, extra = {}) {
  return { ok: false, action, code, error, ...extra }
}

function safeMessage(err, fallback) {
  return err instanceof MigrationIssue ? err.message : fallback
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validPluginName(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 214 &&
    PLUGIN_NAME_RE.test(id) && !id.includes('..') && !id.endsWith('.') &&
    !RESERVED_PLUGINS.has(id.toLowerCase())
}

function knownFilesFor(plugin) {
  if (plugin === HUB) return HUB_FILES.slice()
  if (ADAPTERS.has(plugin)) return [ADAPTERS.get(plugin)[1]]
  return GENERIC_FILES.slice()
}

function relParts(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.includes('\0') || rel.startsWith('/')) return null
  const parts = rel.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..' || p.includes(':'))) return null
  return parts
}

function readRegularUnder(root, rel, maxBytes) {
  const parts = relParts(rel)
  if (!parts) return { ok: false, reason: 'invalid-path' }
  let cur = root
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i])
    const st = lstat(cur)
    if (!st) return { ok: false, missing: true, reason: 'missing' }
    if (st.isSymbolicLink()) return { ok: false, reason: 'linked' }
    if (i < parts.length - 1) {
      if (!st.isDirectory()) return { ok: false, reason: 'invalid-path' }
      continue
    }
    if (!st.isFile() || st.nlink !== 1) return { ok: false, reason: 'not-regular-file' }
    if (st.size > maxBytes) return { ok: false, reason: 'too-large' }
    try { return { ok: true, buf: fs.readFileSync(cur) } } catch { return { ok: false, reason: 'unreadable' } }
  }
  return { ok: false, reason: 'invalid-path' }
}

function realDirectoryChain(root, parts) {
  let cur = root
  for (const part of parts) {
    cur = path.join(cur, part)
    const st = lstat(cur)
    if (!st) return { ok: false, missing: true, path: cur }
    if (st.isSymbolicLink()) return { ok: false, linked: true, path: cur }
    if (!st.isDirectory()) return { ok: false, notDirectory: true, path: cur }
  }
  return { ok: true, path: cur }
}

function canonicalExistingDir(dir) {
  try {
    const st = lstat(dir)
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null
    return fs.realpathSync.native(dir)
  } catch { return null }
}

function samePath(a, b) {
  try { return path.relative(a, b) === '' } catch { return false }
}

function ensureOwnDataRoot(canonMain, create) {
  let cur = path.resolve(canonMain)
  for (const part of ['plugin-data', 'dsh-isolated-workspaces']) {
    cur = path.join(cur, part)
    let st = lstat(cur)
    if (!st) {
      if (!create) return null
      fs.mkdirSync(cur, { mode: 0o700 })
      st = lstat(cur)
    }
    if (!st || st.isSymbolicLink() || !st.isDirectory()) {
      throw new MigrationIssue('UNSAFE_DATA_ROOT', '插件数据路径包含链接或不是目录 / Plugin data path is linked or not a directory')
    }
  }
  return cur
}

function migrationBackupRoot(canonMain, create) {
  const data = ensureOwnDataRoot(canonMain, create)
  if (!data) return null
  const root = path.join(data, 'migration-backups')
  let st = lstat(root)
  if (!st) {
    if (!create) return null
    fs.mkdirSync(root, { mode: 0o700 })
    st = lstat(root)
  }
  if (!st || st.isSymbolicLink() || !st.isDirectory()) {
    throw new MigrationIssue('UNSAFE_DATA_ROOT', '迁移备份路径包含链接或不是目录 / Migration backup path is linked or not a directory')
  }
  return root
}

function syncBackupRoot(canonMain) {
  const data = ensureOwnDataRoot(canonMain, false)
  if (!data) return null
  return path.join(data, 'sync-backups')
}

function orderedSpaceIds(doc) {
  const spaces = doc && isPlainObject(doc.spaces) ? doc.spaces : {}
  const ids = []
  const seen = new Set()
  const order = Array.isArray(doc?.order) ? doc.order : []
  for (const id of [...order, ...Object.keys(spaces)]) {
    if (typeof id !== 'string' || seen.has(id) || !Object.hasOwn(spaces, id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function normalizeShared(rec) {
  const raw = Array.isArray(rec?.sharedPluginData) ? rec.sharedPluginData : []
  const out = []
  for (const value of raw) {
    if (typeof value === 'string' && value.trim() && !out.includes(value)) out.push(value)
  }
  return out
}

function inspectSourceTree(plugin, root) {
  const knownFiles = new Set(knownFilesFor(plugin))
  const knownDirs = new Set()
  for (const rel of knownFiles) {
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i++) knownDirs.add(parts.slice(0, i).join('/'))
  }
  const found = []
  let entries = 0
  let total = 0
  const walk = (dir, prefix) => {
    let list
    try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch { throw new MigrationIssue('source-unreadable', '共享目录无法读取 / Shared directory is unreadable') }
    list.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of list) {
      entries++
      if (entries > MAX_TREE_ENTRIES) throw new MigrationIssue('unsupported-data', '共享目录包含过多条目，保持不动 / Shared directory has too many entries; left untouched')
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name
      const abs = path.join(dir, ent.name)
      const st = lstat(abs)
      if (!st || st.isSymbolicLink()) throw new MigrationIssue('linked-source', '共享目录内部包含链接，保持不动 / A link exists inside shared data; left untouched')
      if (st.isDirectory()) {
        if (!knownDirs.has(rel)) throw new MigrationIssue('unsupported-data', '共享目录含有无法安全拆分的项目，保持不动 / Shared data contains non-allowlisted state; left untouched')
        walk(abs, rel)
        continue
      }
      if (!st.isFile()) throw new MigrationIssue('unsupported-data', '共享目录包含特殊文件，保持不动 / Shared data contains a special entry; left untouched')
      if (!knownFiles.has(rel)) throw new MigrationIssue('unsupported-data', '共享目录含有无法安全拆分的文件，保持不动 / Shared data contains a non-allowlisted file; left untouched')
      if (st.nlink !== 1) throw new MigrationIssue('hardlink-source', '共享设置文件存在硬链接，保持不动 / Shared settings file is hard-linked; left untouched')
      if (st.size > MAX_FILE_BYTES || total + st.size > MAX_FILE_BYTES) throw new MigrationIssue('too-large', '共享设置文件过大，保持不动 / Shared settings are too large; left untouched')
      total += st.size
      found.push(rel)
    }
  }
  walk(root, '')
  found.sort()
  return { files: found, bytes: total }
}

function snapshotPortableData(canonMain, plugin, sourceDir) {
  inspectSourceTree(plugin, sourceDir)
  const mainData = path.join(canonMain, 'plugin-data')
  const rawByRel = new Map()
  const read = (rel) => {
    if (typeof rel !== 'string' || !rel.startsWith(`${plugin}/`)) throw new Error('invalid-data-path')
    const result = readRegularUnder(mainData, rel, MAX_FILE_BYTES)
    if (result.missing) return null
    if (!result.ok) throw new Error(result.reason)
    rawByRel.set(rel.slice(plugin.length + 1), result.buf)
    return result.buf
  }
  let normalized
  try { normalized = detachedSettings(plugin, read) }
  catch { throw new MigrationIssue('invalid-or-nonportable-data', '共享设置损坏或含不可移植状态，保持不动 / Shared settings are invalid or carry non-portable state; left untouched') }

  if (plugin !== HUB && !ADAPTERS.has(plugin)) {
    for (const [, buf] of rawByRel) {
      let parsed
      try { parsed = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')) }
      catch { throw new MigrationIssue('invalid-or-nonportable-data', '共享设置不是有效 JSON，保持不动 / Shared settings are not valid JSON; left untouched') }
      if (!portableValue(parsed)) throw new MigrationIssue('nonportable-data', '共享设置含历史、账号或凭据类字段，保持不动 / Shared settings contain history, account or credential-like fields; left untouched')
    }
  }

  const allowed = new Set(knownFilesFor(plugin))
  const files = []
  for (const entry of normalized) {
    if (!entry || typeof entry.name !== 'string' || !allowed.has(entry.name) || !Buffer.isBuffer(entry.bytes)) {
      throw new MigrationIssue('invalid-or-nonportable-data', '共享设置布局不受支持，保持不动 / Shared settings layout is unsupported; left untouched')
    }
    if (entry.bytes.length > MAX_FILE_BYTES) throw new MigrationIssue('too-large', '共享设置文件过大，保持不动 / Shared settings are too large; left untouched')
    files.push({
      rel: entry.name,
      bytes: entry.bytes,
      size: entry.bytes.length,
      sha256: hash(entry.bytes),
    })
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel))
  return { files, rawCount: rawByRel.size, bytes: files.reduce((n, f) => n + f.size, 0) }
}

function inspectDataCandidate(canonMain, spaceId, plugin) {
  if (!validPluginName(plugin)) return { ok: false, reason: 'unsupported-plugin' }
  const pluginParts = plugin.split('/')
  const scopeParts = pluginParts.length === 2 ? [pluginParts[0]] : []

  const sourceDirCheck = realDirectoryChain(canonMain, ['plugin-data', ...pluginParts])
  if (!sourceDirCheck.ok) {
    return { ok: false, reason: sourceDirCheck.linked ? 'linked-source' : sourceDirCheck.notDirectory ? 'source-not-directory' : 'source-missing' }
  }
  const sourceDir = canonicalExistingDir(sourceDirCheck.path)
  if (!sourceDir) return { ok: false, reason: 'source-missing' }

  const destParentCheck = realDirectoryChain(canonMain, ['workspaces', spaceId, 'plugin-data', ...scopeParts])
  if (!destParentCheck.ok) {
    return { ok: false, reason: destParentCheck.linked ? 'linked-destination-path' : destParentCheck.notDirectory ? 'unexpected-destination' : 'dest-parent-missing' }
  }
  const pluginDataRoot = path.join(canonMain, 'workspaces', spaceId, 'plugin-data')
  const destPath = path.join(pluginDataRoot, ...pluginParts)
  const destStat = lstat(destPath)
  if (!destStat) return { ok: false, reason: 'link-missing' }
  if (!destStat.isSymbolicLink()) return { ok: false, reason: destStat.isDirectory() ? 'already-local' : 'unexpected-destination' }
  let linkedReal = null
  try {
    const rawTarget = fs.readlinkSync(destPath)
    const target = path.resolve(path.dirname(destPath), rawTarget)
    linkedReal = fs.realpathSync.native(target)
  } catch { return { ok: false, reason: 'link-unreadable' } }
  if (!samePath(sourceDir, linkedReal)) return { ok: false, reason: 'foreign-link' }

  let snapshot
  try { snapshot = snapshotPortableData(canonMain, plugin, sourceDir) }
  catch (err) {
    if (err instanceof MigrationIssue) return { ok: false, reason: err.code }
    return { ok: false, reason: 'invalid-or-nonportable-data' }
  }
  return {
    ok: true,
    sourceDir,
    destPath,
    pluginDataRoot,
    spaceHome: path.join(canonMain, 'workspaces', spaceId),
    files: snapshot.files,
    bytes: snapshot.bytes,
  }
}

function previewPluginConfig({ registry, mainHome, installAnchor, spaceId, plugins }) {
  try {
    const result = syncResourceConfig({
      registry, mainHome, installAnchor, action: 'preview', sourceId: 'main', targetIds: [spaceId],
      fields: plugins.map((plugin) => `pluginConfig:${plugin}`),
    })
    if (!result || result.ok !== true || !Array.isArray(result.targets)) return { ok: false }
    const ready = new Set((result.targets[0]?.items || []).filter(item=>item.group==='pluginConfig' && item.selected).map(item=>item.id))
    return { ok: true, ready }
  } catch { return { ok: false } }
}

function inspectPlan({ registry, mainHome, installAnchor, doc }) {
  const publicSpaces = []
  const eligibleItems = []
  const internal = new Map()
  let archivedSkipped = 0
  let pluginCount = 0
  for (const spaceId of orderedSpaceIds(doc)) {
    const record = doc.spaces[spaceId]
    if (!isPlainObject(record)) continue
    const rawShared = normalizeShared(record)
    if (!rawShared.length) continue
    if (record.archived === true) { archivedSkipped++; continue }
    const states = []
    for (const plugin of rawShared) {
      pluginCount++
      if (record.isolationMode === 'isolated') states.push({ plugin, data: { ok: false, reason: 'isolated-space' } })
      else if (!isValidSpaceId(spaceId)) states.push({ plugin, data: { ok: false, reason: 'invalid-space-id' } })
      else {
        try { states.push({ plugin, data: inspectDataCandidate(mainHome, spaceId, plugin) }) }
        catch (err) { states.push({ plugin, data: { ok: false, reason: err instanceof MigrationIssue ? err.code : 'source-unreadable' } }) }
      }
    }
    const potential = states.filter((x) => x.data.ok).map((x) => x.plugin)
    let config = { ok: true, ready: false }
    if (potential.length) config = previewPluginConfig({ registry, mainHome, installAnchor, spaceId, plugins: potential })
    const items = []
    let eligibleCount = 0
    let blockedCount = 0
    for (const state of states) {
      const { plugin, data } = state
      let eligible = false
      let reason = data.ok ? null : data.reason
      let configState = null
      if (data.ok) {
        if (!config.ok) reason = 'config-preview-unavailable'
        else if (data.files.length === 0 && !config.ready.has(plugin)) reason = 'no-migratable-config'
        else {
          eligible = true
          configState = config.ready.has(plugin) ? 'copy' : 'unchanged'
        }
      }
      const publicItem = {
        spaceId, plugin, eligible, reason,
        config: configState,
        dataFiles: data.ok ? data.files.length : 0,
        dataBytes: data.ok ? data.bytes : 0,
      }
      items.push(publicItem)
      if (eligible) {
        eligibleCount++
        eligibleItems.push({ spaceId, plugin })
        internal.set(itemKey(spaceId, plugin), { ...publicItem, ...data })
      } else blockedCount++
    }
    publicSpaces.push({
      id: spaceId,
      name: typeof record.name === 'string' && record.name ? record.name : spaceId,
      status: eligibleCount && blockedCount ? 'mixed' : eligibleCount ? 'eligible' : 'blocked',
      items,
    })
  }
  return {
    spaces: publicSpaces,
    items: eligibleItems,
    internal,
    summary: {
      spaces: publicSpaces.length,
      plugins: pluginCount,
      eligible: eligibleItems.length,
      blocked: pluginCount - eligibleItems.length,
      archivedSkipped,
    },
  }
}

function digestTree(root) {
  const initial = lstat(root)
  if (!initial || initial.isSymbolicLink() || !initial.isDirectory()) return null
  const h = crypto.createHash('sha256')
  let entries = 0
  let total = 0
  const walk = (dir, prefix) => {
    let list
    try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    list.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of list) {
      entries++
      if (entries > MAX_TREE_ENTRIES) return false
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name
      const abs = path.join(dir, ent.name)
      const st = lstat(abs)
      if (!st || st.isSymbolicLink()) return false
      if (st.isDirectory()) {
        h.update('d\0')
        h.update(rel)
        h.update('\0')
        if (!walk(abs, rel)) return false
      } else if (st.isFile()) {
        if (st.nlink !== 1 || st.size > MAX_FILE_BYTES || total + st.size > MAX_FILE_BYTES) return false
        total += st.size
        let buf
        try { buf = fs.readFileSync(abs) } catch { return false }
        h.update('f\0')
        h.update(rel)
        h.update('\0')
        h.update(buf)
        h.update('\0')
      } else return false
    }
    return true
  }
  return walk(root, '') ? h.digest('hex') : null
}

function unlinkConfirmedSymlink(dest) {
  const st = lstat(dest)
  if (!st || !st.isSymbolicLink()) throw new MigrationIssue('link-changed', '共享目录联接已变化，操作已停止 / Shared-directory link changed; stopped')
  try { fs.unlinkSync(dest) } catch (err) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'EISDIR'].includes(err?.code) && lstat(dest)?.isSymbolicLink()) fs.rmdirSync(dest)
    else throw err
  }
}

function linkDirectory(sourceDir, destPath) {
  fs.symlinkSync(sourceDir, destPath, LINK_KIND)
}

function sameSnapshot(files, other) {
  if (!Array.isArray(files) || !Array.isArray(other) || files.length !== other.length) return false
  return files.every((f, i) => f.rel === other[i].rel && f.sha256 === other[i].sha256)
}

function verifyCandidateUnchanged(candidate) {
  const current = inspectDataCandidate(candidate.mainHome, candidate.spaceId, candidate.plugin)
  if (!current.ok) throw new MigrationIssue('state-changed', '迁移前共享目录状态已变化，操作已停止 / Shared state changed before applying; stopped')
  if (current.destPath !== candidate.destPath || current.sourceDir !== candidate.sourceDir || !sameSnapshot(candidate.files, current.files)) {
    throw new MigrationIssue('state-changed', '迁移前共享目录状态已变化，操作已停止 / Shared state changed before applying; stopped')
  }
  return current
}

function readWorkspaceRaw(file) {
  const st = lstat(file)
  if (!st) return { exists: false, buf: null }
  if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1 || st.size > MAX_WORKSPACE_BYTES) {
    throw new MigrationIssue('unsafe-workspace-file', '空间记录文件包含链接或格式异常，保持不动 / Space record file is linked or abnormal; left untouched')
  }
  return { exists: true, buf: fs.readFileSync(file) }
}

function validateManifest(canonMain, id, manifest, backupDir) {
  const bad = (why) => { throw new MigrationIssue('BACKUP_CORRUPT', why) }
  if (!isPlainObject(manifest) || manifest.version !== 1 || manifest.id !== id || manifest.kind !== 'plugin-data-config-split') bad('迁移备份清单无效 / Invalid migration manifest')
  if (!['applying', 'applied', 'failed', 'rolledBack'].includes(manifest.status)) bad('迁移备份状态无效 / Invalid migration status')
  if (!Array.isArray(manifest.spaces) || !Array.isArray(manifest.items) || manifest.spaces.length > 500 || manifest.items.length === 0) bad('迁移备份内容无效 / Invalid migration contents')
  const spaceIds = new Set()
  for (const space of manifest.spaces) {
    if (!isPlainObject(space) || !isValidSpaceId(space.id) || spaceIds.has(space.id)) bad('迁移备份空间记录无效 / Invalid migration space record')
    spaceIds.add(space.id)
    if (!Array.isArray(space.sharedBefore) || !Array.isArray(space.sharedAfter) ||
      !space.sharedBefore.every((x) => typeof x === 'string') || !space.sharedAfter.every((x) => typeof x === 'string')) bad('迁移备份共享列表无效 / Invalid migration share list')
    if (space.workspaceAfterHash !== null && !/^[a-f0-9]{64}$/.test(String(space.workspaceAfterHash))) bad('迁移备份记录指纹无效 / Invalid workspace fingerprint')
    if (space.workspaceBeforeHash !== null && !/^[a-f0-9]{64}$/.test(String(space.workspaceBeforeHash))) bad('迁移备份记录指纹无效 / Invalid workspace fingerprint')
    if (space.workspaceBeforeStored !== null) {
      if (typeof space.workspaceBeforeStored !== 'string' || !/^spaces\/\d+\.before$/.test(space.workspaceBeforeStored)) bad('迁移备份记录路径无效 / Invalid stored workspace path')
      const stored = readRegularUnder(backupDir, space.workspaceBeforeStored, MAX_WORKSPACE_BYTES)
      if (!stored.ok || !space.workspaceBeforeHash || hash(stored.buf) !== space.workspaceBeforeHash) bad('迁移备份记录校验失败 / Stored workspace backup failed verification')
    }
    if (space.configBackupId !== null && !SYNC_ID_RE.test(String(space.configBackupId))) bad('迁移备份配置编号无效 / Invalid config backup id')
  }
  const seenItems = new Set()
  for (const item of manifest.items) {
    if (!isPlainObject(item) || !isValidSpaceId(item.spaceId) || !spaceIds.has(item.spaceId) || !validPluginName(item.plugin)) bad('迁移备份项目无效 / Invalid migration item')
    const key = itemKey(item.spaceId, item.plugin)
    if (seenItems.has(key)) bad('迁移备份项目重复 / Duplicate migration item')
    seenItems.add(key)
    if (!/^[a-f0-9]{64}$/.test(String(item.treeDigest))) bad('迁移备份树指纹无效 / Invalid tree fingerprint')
    if (!Array.isArray(item.files)) bad('迁移备份文件清单无效 / Invalid file list')
    const allowed = new Set(knownFilesFor(item.plugin))
    for (const file of item.files) {
      if (!isPlainObject(file) || !allowed.has(file.rel) || !/^[a-f0-9]{64}$/.test(String(file.sha256))) bad('迁移备份文件记录无效 / Invalid file record')
    }
  }
  if (!Array.isArray(manifest.configBackups)) bad('迁移配置备份清单无效 / Invalid config backup list')
  for (const entry of manifest.configBackups) {
    if (!isPlainObject(entry) || !spaceIds.has(entry.spaceId) || !SYNC_ID_RE.test(String(entry.backupId))) bad('迁移配置备份无效 / Invalid config backup reference')
  }
  for (const space of manifest.spaces) {
    const selected = manifest.items.filter((it) => it.spaceId === space.id).map((it) => it.plugin)
    const expected = space.sharedBefore.filter((plugin) => !selected.includes(plugin))
    if (!sameStrings(expected, space.sharedAfter)) bad('迁移备份共享列表不一致 / Inconsistent share list in backup')
  }
  if (canonMain && backupDir && manifest.status === 'applied') {
    if (manifest.spaces.some((s) => !s.workspaceAfterHash)) bad('迁移备份缺少应用后指纹 / Missing applied workspace fingerprint')
  }
}

function loadMigrationManifest(canonMain, id) {
  if (typeof id !== 'string' || !MIGRATION_ID_RE.test(id)) return { ok: false, code: 'INVALID_MIGRATION_ID', error: '迁移编号无效 / Invalid migration ID' }
  let root
  try { root = migrationBackupRoot(canonMain, false) } catch (err) { return { ok: false, code: err?.code || 'BACKUP_UNAVAILABLE', error: safeMessage(err, '迁移备份不可用 / Migration backups unavailable') } }
  if (!root) return { ok: false, code: 'BACKUP_NOT_FOUND', error: '未找到迁移备份 / Migration backup not found' }
  const dir = path.join(root, id)
  const dirStat = lstat(dir)
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return { ok: false, code: 'BACKUP_NOT_FOUND', error: '未找到迁移备份 / Migration backup not found' }
  const file = path.join(dir, 'manifest.json')
  const manifestStat = lstat(file)
  if (!manifestStat || manifestStat.isSymbolicLink() || !manifestStat.isFile() || manifestStat.nlink !== 1 || manifestStat.size > MAX_MANIFEST_BYTES) {
    return { ok: false, code: 'BACKUP_CORRUPT', error: '迁移备份清单损坏 / Migration manifest is corrupted' }
  }
  let manifest
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return { ok: false, code: 'BACKUP_CORRUPT', error: '迁移备份清单损坏 / Migration manifest is corrupted' } }
  try { validateManifest(canonMain, id, manifest, dir) } catch (err) { return { ok: false, code: err?.code || 'BACKUP_CORRUPT', error: safeMessage(err, '迁移备份清单损坏 / Migration manifest is corrupted') } }
  return { ok: true, backupDir: dir, manifest }
}

function listMigrationRollbacks(canonMain) {
  let root
  try { root = migrationBackupRoot(canonMain, false) } catch { return [] }
  if (!root) return []
  let entries
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.isSymbolicLink() || !MIGRATION_ID_RE.test(ent.name)) continue
    const loaded = loadMigrationManifest(canonMain, ent.name)
    if (!loaded.ok || loaded.manifest.status !== 'applied') continue
    const m = loaded.manifest
    out.push({ migrationId: m.id, createdAt: typeof m.createdAt === 'string' ? m.createdAt : null, spaces: m.spaces.length, plugins: m.items.length })
  }
  return out.sort((a, b) => b.migrationId.localeCompare(a.migrationId)).slice(0, 20)
}

function preflightSyncBackup(canonMain, backupId, doc) {
  if (typeof backupId !== 'string' || !SYNC_ID_RE.test(backupId)) return { ok: false, reason: 'invalid-config-backup' }
  const root = syncBackupRoot(canonMain)
  if (!root) return { ok: false, reason: 'config-backup-missing' }
  const rootStat = lstat(root)
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { ok: false, reason: 'config-backup-missing' }
  const dir = path.join(root, backupId)
  const dirStat = lstat(dir)
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return { ok: false, reason: 'config-backup-missing' }
  const manifestRes = readRegularUnder(dir, 'manifest.json', MAX_MANIFEST_BYTES)
  if (!manifestRes.ok) return { ok: false, reason: 'config-backup-corrupt' }
  let manifest
  try { manifest = JSON.parse(manifestRes.buf.toString('utf8')) } catch { return { ok: false, reason: 'config-backup-corrupt' } }
  if (!isPlainObject(manifest) || manifest.version !== 1 || manifest.backupId !== backupId || !Array.isArray(manifest.targets)) return { ok: false, reason: 'config-backup-corrupt' }
  for (const target of manifest.targets) {
    if (!isPlainObject(target) || !isValidSpaceId(target.id) || !isPlainObject(doc.spaces?.[target.id])) return { ok: false, reason: 'config-target-missing' }
    if (target.record) return { ok: false, reason: 'unexpected-config-backup-record' }
    const spaceHome = path.join(canonMain, 'workspaces', target.id)
    for (const file of Array.isArray(target.files) ? target.files : []) {
      if (!isPlainObject(file) || typeof file.rel !== 'string') return { ok: false, reason: 'config-backup-corrupt' }
      const cur = readRegularUnder(spaceHome, file.rel, MAX_FILE_BYTES)
      if (cur.ok === false && !cur.missing) return { ok: false, reason: cur.reason }
      const curHash = cur.ok ? hash(cur.buf) : null
      if (file.hasBefore) {
        if (cur.ok && curHash === file.beforeHash) continue
        if (!cur.ok || curHash !== file.afterHash) return { ok: false, reason: 'config-changed-after-migration' }
        if (typeof file.stored !== 'string') return { ok: false, reason: 'config-backup-corrupt' }
        const stored = readRegularUnder(dir, file.stored, MAX_FILE_BYTES)
        if (!stored.ok || hash(stored.buf) !== file.beforeHash) return { ok: false, reason: 'config-backup-corrupt' }
      } else {
        if (!cur.ok) continue
        if (curHash !== file.afterHash) return { ok: false, reason: 'config-changed-after-migration' }
      }
    }
  }
  return { ok: true }
}

function normalizeSelection(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, code: 'NO_SELECTION', error: '请选择至少一个可迁移项目 / Select at least one eligible item' }
  if (raw.length > 500) return { ok: false, code: 'TOO_MANY_ITEMS', error: '所选项目过多 / Too many selected items' }
  const out = []
  const seen = new Set()
  const push = (spaceId, plugin) => {
    if (typeof spaceId !== 'string' || !isValidSpaceId(spaceId) || typeof plugin !== 'string' || !validPluginName(plugin)) throw new MigrationIssue('INVALID_SELECTION', '所选迁移项目无效 / Invalid migration selection')
    const key = itemKey(spaceId, plugin)
    if (seen.has(key)) return
    seen.add(key)
    out.push({ spaceId, plugin })
  }
  try {
    for (const entry of raw) {
      if (!isPlainObject(entry)) throw new MigrationIssue('INVALID_SELECTION', '所选迁移项目无效 / Invalid migration selection')
      if (typeof entry.plugin === 'string') push(entry.spaceId, entry.plugin)
      else if (Array.isArray(entry.plugins)) {
        for (const plugin of entry.plugins) push(entry.spaceId, plugin)
      } else throw new MigrationIssue('INVALID_SELECTION', '所选迁移项目无效 / Invalid migration selection')
    }
  } catch (err) { return { ok: false, code: err?.code || 'INVALID_SELECTION', error: safeMessage(err, '所选迁移项目无效 / Invalid migration selection') } }
  if (!out.length) return { ok: false, code: 'NO_SELECTION', error: '请选择至少一个可迁移项目 / Select at least one eligible item' }
  return { ok: true, items: out }
}

export function createMigration({ registry, mainHome, installAnchor = null } = {}) {
  if (!registry || typeof registry.load !== 'function' || typeof registry.save !== 'function') {
    throw new Error('缺少工作区注册表 registry / Missing workspace registry')
  }
  const rawHome = typeof mainHome === 'string' ? mainHome.trim() : ''
  if (!rawHome) throw new Error('缺少主目录 mainHome / Missing mainHome')
  let canonMain
  try { canonMain = fs.realpathSync.native(path.resolve(rawHome)) } catch { throw new Error('主目录不可用 / mainHome is unavailable') }
  if (!canonicalExistingDir(canonMain)) throw new Error('主目录无效 / Invalid mainHome')

  function previewAction() {
    let doc
    try { doc = registry.load() } catch { return failure('preview', 'REGISTRY_UNAVAILABLE', '无法读取工作区注册表 / Could not read the workspace registry') }
    let plan
    try { plan = inspectPlan({ registry, mainHome: canonMain, installAnchor, doc }) }
    catch (err) { return failure('preview', err instanceof MigrationIssue ? err.code : 'PLAN_FAILED', safeMessage(err, '无法生成迁移预览 / Could not build migration preview')) }
    return {
      ok: true, action: 'preview',
      spaces: plan.spaces,
      items: plan.items,
      summary: plan.summary,
      rollbacks: listMigrationRollbacks(canonMain),
      separation: separation(),
      reloaded: false, needsReload: false, reloadMode: 'manual',
    }
  }

  function applyAction(options) {
    if (options.confirmed !== true) return failure('apply', 'CONFIRMATION_REQUIRED', '请先确认批量迁移；预览不会改动任何文件 / Explicit batch confirmation is required')
    const selected = normalizeSelection(options.items ?? options.selection)
    if (!selected.ok) return failure('apply', selected.code, selected.error)
    let doc
    try { doc = registry.load() } catch { return failure('apply', 'REGISTRY_UNAVAILABLE', '无法读取工作区注册表 / Could not read the workspace registry') }
    let plan
    try { plan = inspectPlan({ registry, mainHome: canonMain, installAnchor, doc }) }
    catch (err) { return failure('apply', err instanceof MigrationIssue ? err.code : 'PLAN_FAILED', safeMessage(err, '无法重新核对迁移状态 / Could not re-check migration state')) }

    const publicByKey = new Map()
    for (const space of plan.spaces) for (const item of space.items) publicByKey.set(itemKey(item.spaceId, item.plugin), item)
    const chosen = []
    const blockedSelection = []
    for (const item of selected.items) {
      const internal = plan.internal.get(itemKey(item.spaceId, item.plugin))
      if (!internal) {
        const pub = publicByKey.get(itemKey(item.spaceId, item.plugin))
        blockedSelection.push({ spaceId: item.spaceId, plugin: item.plugin, reason: pub?.reason || 'not-a-legacy-shared-plugin' })
      } else chosen.push({ ...internal, spaceId: item.spaceId, plugin: item.plugin, mainHome: canonMain })
    }
    if (blockedSelection.length) {
      return failure('apply', 'NOT_ELIGIBLE', '所选项目已不符合安全迁移条件，请刷新预览 / Some selected items are no longer eligible; refresh the preview', { blocked: blockedSelection })
    }
    if (!chosen.length) return failure('apply', 'NO_SELECTION', '请选择至少一个可迁移项目 / Select at least one eligible item')

    const groups = []
    const groupBySpace = new Map()
    for (const item of chosen) {
      let group = groupBySpace.get(item.spaceId)
      if (!group) {
        const record = doc.spaces[item.spaceId]
        group = {
          spaceId: item.spaceId,
          name: typeof record?.name === 'string' && record.name ? record.name : item.spaceId,
          spaceHome: item.spaceHome,
          workspaceFile: path.join(item.spaceHome, 'workspace.json'),
          sharedBefore: normalizeShared(record),
          plugins: [],
        }
        groupBySpace.set(item.spaceId, group)
        groups.push(group)
      }
      group.plugins.push(item.plugin)
    }
    for (const group of groups) {
      const removeSet = new Set(group.plugins)
      group.sharedAfter = group.sharedBefore.filter((plugin) => !removeSet.has(plugin))
    }

    const id = `mig-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
    let backupDir = null
    let manifest = null
    let manifestPath = null
    const staged = []
    const committed = []
    const workspaceWritten = []
    try {
      backupDir = path.join(migrationBackupRoot(canonMain, true), id)
      fs.mkdirSync(backupDir, { mode: 0o700 })
      fs.mkdirSync(path.join(backupDir, 'spaces'), { mode: 0o700 })
      manifestPath = path.join(backupDir, 'manifest.json')

      for (let i = 0; i < chosen.length; i++) {
        const item = chosen[i]
        verifyCandidateUnchanged(item)
        const stagePath = path.join(item.pluginDataRoot, `.dsh-migration-stage-${id}-${i}`)
        if (lstat(stagePath)) throw new MigrationIssue('STAGE_COLLISION', '迁移暂存目录冲突 / Migration staging path already exists')
        fs.mkdirSync(stagePath, { mode: 0o700 })
        staged.push({ item, stagePath, index: i, moved: false })
        for (const file of item.files) {
          const parts = relParts(file.rel)
          if (!parts) throw new MigrationIssue('invalid-or-nonportable-data', '迁移文件路径无效 / Invalid migration file path')
          const target = path.join(stagePath, ...parts)
          fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
          fs.writeFileSync(target, file.bytes, { flag: 'wx', mode: 0o600 })
        }
        const treeDigest = digestTree(stagePath)
        if (!treeDigest) throw new MigrationIssue('STAGE_FAILED', '无法校验迁移暂存目录 / Could not verify migration staging directory')
        staged[staged.length - 1].treeDigest = treeDigest
      }

      const manifestSpaces = []
      for (let si = 0; si < groups.length; si++) {
        const group = groups[si]
        const before = readWorkspaceRaw(group.workspaceFile)
        let stored = null
        if (before.exists) {
          stored = `spaces/${si}.before`
          fs.writeFileSync(path.join(backupDir, 'spaces', `${si}.before`), before.buf, { flag: 'wx', mode: 0o600 })
        }
        manifestSpaces.push({
          id: group.spaceId,
          name: group.name,
          sharedBefore: group.sharedBefore.slice(),
          sharedAfter: group.sharedAfter.slice(),
          workspaceBeforeHash: before.exists ? hash(before.buf) : null,
          workspaceBeforeStored: stored,
          workspaceAfterHash: null,
          configBackupId: null,
        })
      }
      manifest = {
        version: 1,
        kind: 'plugin-data-config-split',
        id,
        createdAt: nowIso(),
        status: 'applying',
        separation: separation(),
        spaces: manifestSpaces,
        items: staged.map(({ item, treeDigest }) => ({
          spaceId: item.spaceId,
          plugin: item.plugin,
          files: item.files.map((file) => ({ rel: file.rel, size: file.size, sha256: file.sha256 })),
          treeDigest,
        })),
        configBackups: [],
        reloaded: false,
        needsReload: true,
      }
      writeJsonAtomic(manifestPath, manifest)

      // Reuse center-sync to copy only sanitized portable Cordis rows. Data
      // files above are staged separately and never become a whole-dir copy.
      for (let gi = 0; gi < groups.length; gi++) {
        const group = groups[gi]
        const result = syncResourceConfig({
          registry, mainHome: canonMain, installAnchor, action: 'apply',
          sourceId: 'main', targetIds: [group.spaceId],
          fields: group.plugins.map((plugin) => `pluginConfig:${plugin}`),
        })
        if (!result || result.ok !== true) throw new MigrationIssue('CONFIG_COPY_FAILED', '可迁移插件配置复制失败 / Portable plugin configuration could not be copied')
        if (result.backupId) {
          manifest.configBackups.push({ spaceId: group.spaceId, backupId: result.backupId })
          manifest.spaces[gi].configBackupId = result.backupId
          writeJsonAtomic(manifestPath, manifest)
        }
      }

      for (const stage of staged) {
        verifyCandidateUnchanged(stage.item)
        if (digestTree(stage.stagePath) !== stage.treeDigest) throw new MigrationIssue('state-changed', '迁移暂存内容校验失败 / Staged migration content failed verification')
        unlinkConfirmedSymlink(stage.item.destPath)
        try { fs.renameSync(stage.stagePath, stage.item.destPath) } catch (err) {
          try { linkDirectory(stage.item.sourceDir, stage.item.destPath) } catch { /* reported by the outer compensation */ }
          throw err
        }
        stage.moved = true
        committed.push(stage)
      }

      const fresh = registry.load()
      for (const ms of manifest.spaces) {
        const rec = fresh.spaces?.[ms.id]
        if (!rec || !sameStrings(normalizeShared(rec), ms.sharedBefore)) throw new MigrationIssue('state-changed', '工作区共享设置已变化，操作已停止 / Workspace sharing changed; stopped')
        const current = readWorkspaceRaw(path.join(groups.find((g) => g.spaceId === ms.id).spaceHome, 'workspace.json'))
        if ((current.exists ? hash(current.buf) : null) !== ms.workspaceBeforeHash) throw new MigrationIssue('state-changed', '空间记录文件已变化，操作已停止 / Space record changed; stopped')
      }

      for (const group of groups) {
        const ms = manifest.spaces.find((entry) => entry.id === group.spaceId)
        const next = { ...fresh.spaces[group.spaceId], sharedPluginData: ms.sharedAfter.slice() }
        fresh.spaces[group.spaceId] = next
        writeJsonAtomic(group.workspaceFile, next)
        ms.workspaceAfterHash = hash(Buffer.from(`${JSON.stringify(next, null, 2)}\n`, 'utf8'))
        workspaceWritten.push(group.spaceId)
      }
      writeJsonAtomic(manifestPath, manifest)
      registry.save(fresh)
    } catch (err) {
      const compensationErrors = []
      for (const spaceId of workspaceWritten.slice().reverse()) {
        const ms = manifest?.spaces?.find((entry) => entry.id === spaceId)
        const group = groups.find((g) => g.spaceId === spaceId)
        if (!ms || !group) continue
        try {
          if (ms.workspaceBeforeStored) {
            const stored = readRegularUnder(backupDir, ms.workspaceBeforeStored, MAX_WORKSPACE_BYTES)
            if (!stored.ok || hash(stored.buf) !== ms.workspaceBeforeHash) throw new Error('backup-invalid')
            writeFileAtomic(group.workspaceFile, stored.buf.toString('utf8'))
          } else {
            try { fs.unlinkSync(group.workspaceFile) } catch (e) { if (e?.code !== 'ENOENT') throw e }
          }
        } catch { compensationErrors.push(`workspace:${spaceId}`) }
      }
      for (const stage of committed.slice().reverse()) {
        try {
          if (digestTree(stage.item.destPath) !== stage.treeDigest) throw new Error('changed')
          safeRemoveDir(stage.item.destPath)
          linkDirectory(stage.item.sourceDir, stage.item.destPath)
        } catch { compensationErrors.push(`data:${stage.item.spaceId}:${stage.item.plugin}`) }
      }
      if (manifest) {
        for (const entry of manifest.configBackups.slice().reverse()) {
          try {
            const undone = syncResourceConfig({ registry, mainHome: canonMain, installAnchor, action: 'rollback', backupId: entry.backupId })
            if (!undone || undone.ok !== true) throw new Error('config-rollback-failed')
          } catch { compensationErrors.push(`config:${entry.spaceId}`) }
        }
      }
      for (const stage of staged) {
        if (!stage.moved && lstat(stage.stagePath)) {
          try { safeRemoveDir(stage.stagePath) } catch { compensationErrors.push(`stage:${stage.index}`) }
        }
      }
      if (manifest && manifestPath) {
        manifest.status = 'failed'
        manifest.errorCode = err instanceof MigrationIssue ? err.code : 'APPLY_FAILED'
        try { writeJsonAtomic(manifestPath, manifest) } catch { /* the failed attempt is still not reported as applied */ }
      }
      return failure('apply', err instanceof MigrationIssue ? err.code : 'APPLY_FAILED', safeMessage(err, '迁移未完成，已尝试还原 / Migration did not complete and was compensated'), {
        migrationId: id,
        compensated: compensationErrors.length === 0,
        compensationErrors,
        reloaded: false,
      })
    }

    let manifestFinalized = true
    try {
      manifest.status = 'applied'
      manifest.appliedAt = nowIso()
      writeJsonAtomic(manifestPath, manifest)
    } catch { manifestFinalized = false }
    return {
      ok: true, action: 'apply', changed: true,
      migrationId: id, backupId: id,
      spaces: manifest.spaces.map((space) => ({
        id: space.id, name: space.name, status: 'applied',
        plugins: manifest.items.filter((it) => it.spaceId === space.id).map((it) => it.plugin),
      })),
      summary: {
        spaces: manifest.spaces.length,
        plugins: manifest.items.length,
        dataFiles: manifest.items.reduce((n, it) => n + it.files.length, 0),
        configBackups: manifest.configBackups.length,
      },
      separation: separation(),
      reloaded: false, needsReload: true, reloadMode: 'manual',
      reloadRequiredSpaces: manifest.spaces.map((space) => space.id),
      rollbackAvailable: manifestFinalized,
      ...(manifestFinalized ? {} : { warning: 'MIGRATION_MANIFEST_FINALIZE_FAILED' }),
    }
  }

  function rollbackAction(options) {
    if (options.confirmed !== true) return failure('rollback', 'CONFIRMATION_REQUIRED', '回退前需要明确确认 / Explicit confirmation is required before rollback')
    const id = String(options.migrationId ?? options.backupId ?? '').trim()
    const loaded = loadMigrationManifest(canonMain, id)
    if (!loaded.ok) return failure('rollback', loaded.code, loaded.error, { migrationId: id || null })
    const { backupDir, manifest } = loaded
    if (manifest.status === 'rolledBack') {
      return {
        ok: true, action: 'rollback', migrationId: id, changed: false, restored: 0,
        separation: separation(), reloaded: false, needsReload: false, reloadMode: 'manual',
      }
    }
    if (manifest.status !== 'applied') return failure('rollback', 'MIGRATION_NOT_APPLIED', '该迁移未处于可回退的已应用状态 / This migration is not in an applied state', { migrationId: id })

    let doc
    try { doc = registry.load() } catch { return failure('rollback', 'REGISTRY_UNAVAILABLE', '无法读取工作区注册表 / Could not read the workspace registry', { migrationId: id }) }
    const conflicts = []
    const itemPaths = new Map()
    for (const ms of manifest.spaces) {
      const record = doc.spaces?.[ms.id]
      if (!record) { conflicts.push({ spaceId: ms.id, code: 'space-missing' }); continue }
      if (!sameStrings(normalizeShared(record), ms.sharedAfter)) conflicts.push({ spaceId: ms.id, code: 'sharing-changed' })
      const workspaceFile = path.join(canonMain, 'workspaces', ms.id, 'workspace.json')
      try {
        const current = readWorkspaceRaw(workspaceFile)
        if (!current.exists || hash(current.buf) !== ms.workspaceAfterHash) conflicts.push({ spaceId: ms.id, code: 'workspace-changed' })
      } catch { conflicts.push({ spaceId: ms.id, code: 'workspace-unavailable' }) }
    }
    for (const item of manifest.items) {
      const src = realDirectoryChain(canonMain, ['plugin-data', ...item.plugin.split('/')])
      const sd = src.path
      const pluginDataRoot = path.join(canonMain, 'workspaces', item.spaceId, 'plugin-data')
      const destPath = path.join(canonMain, 'workspaces', item.spaceId, 'plugin-data', ...item.plugin.split('/'))
      const parentParts = item.plugin.includes('/') ? [item.plugin.split('/')[0]] : []
      const parent = realDirectoryChain(canonMain, ['workspaces', item.spaceId, 'plugin-data', ...parentParts])
      if (!src.ok || !parent.ok) { conflicts.push({ spaceId: item.spaceId, plugin: item.plugin, code: 'source-unavailable' }); continue }
      const ds = lstat(destPath)
      if (!ds || ds.isSymbolicLink() || !ds.isDirectory()) { conflicts.push({ spaceId: item.spaceId, plugin: item.plugin, code: 'local-data-changed' }); continue }
      const treeDigest = digestTree(destPath)
      if (!treeDigest || treeDigest !== item.treeDigest) { conflicts.push({ spaceId: item.spaceId, plugin: item.plugin, code: 'local-data-changed' }); continue }
      const sourceDir = canonicalExistingDir(sd)
      if (!sourceDir) { conflicts.push({ spaceId: item.spaceId, plugin: item.plugin, code: 'source-unavailable' }); continue }
      itemPaths.set(itemKey(item.spaceId, item.plugin), { sourceDir, destPath, pluginDataRoot })
    }
    for (const entry of manifest.configBackups) {
      const check = preflightSyncBackup(canonMain, entry.backupId, doc)
      if (!check.ok) conflicts.push({ spaceId: entry.spaceId, code: check.reason, backupId: entry.backupId })
    }
    if (conflicts.length) {
      return failure('rollback', 'CONFLICT', '迁移后数据或配置已变化，未执行任何回退 / Data or configuration changed after migration; nothing was restored', {
        migrationId: id, conflicts: conflicts.slice(0, 100),
      })
    }

    const moved = []
    const workspaceApplied = new Map()
    const workspaceRestored = []
    let registryRestored = false
    try {
      for (let i = 0; i < manifest.items.length; i++) {
        const item = manifest.items[i]
        const paths = itemPaths.get(itemKey(item.spaceId, item.plugin))
        const holding = path.join(paths.pluginDataRoot, `.dsh-migration-rollback-${id}-${i}`)
        if (lstat(holding)) throw new MigrationIssue('ROLLBACK_STAGING_COLLISION', '回退暂存目录冲突 / Rollback holding path already exists')
        fs.renameSync(paths.destPath, holding)
        try { linkDirectory(paths.sourceDir, paths.destPath) } catch (err) {
          try { fs.renameSync(holding, paths.destPath) } catch { /* reported below */ }
          throw err
        }
        moved.push({ item, paths, holding })
      }

      const fresh = registry.load()
      for (const ms of manifest.spaces) {
        const rec = fresh.spaces?.[ms.id]
        if (!rec || !sameStrings(normalizeShared(rec), ms.sharedAfter)) throw new MigrationIssue('state-changed', '工作区共享设置已变化，回退已停止 / Workspace sharing changed; rollback stopped')
        const group = { spaceHome: path.join(canonMain, 'workspaces', ms.id) }
        const workspaceFile = path.join(group.spaceHome, 'workspace.json')
        const current = readWorkspaceRaw(workspaceFile)
        if (!current.exists || hash(current.buf) !== ms.workspaceAfterHash) throw new MigrationIssue('state-changed', '空间记录文件已变化，回退已停止 / Space record changed; rollback stopped')
        workspaceApplied.set(ms.id, current.buf)
      }

      for (const ms of manifest.spaces) {
        const workspaceFile = path.join(canonMain, 'workspaces', ms.id, 'workspace.json')
        if (ms.workspaceBeforeStored) {
          const stored = readRegularUnder(backupDir, ms.workspaceBeforeStored, MAX_WORKSPACE_BYTES)
          if (!stored.ok || hash(stored.buf) !== ms.workspaceBeforeHash) throw new MigrationIssue('BACKUP_CORRUPT', '迁移前空间记录备份损坏 / Original space record backup is corrupted')
          writeFileAtomic(workspaceFile, stored.buf.toString('utf8'))
        } else {
          fs.unlinkSync(workspaceFile)
        }
        workspaceRestored.push(ms.id)
      }
      for (const ms of manifest.spaces) {
        const rec = fresh.spaces?.[ms.id]
        if (!rec) throw new MigrationIssue('state-changed', '空间已不存在，回退已停止 / Space no longer exists; rollback stopped')
        rec.sharedPluginData = ms.sharedBefore.slice()
      }
      registry.save(fresh)
      registryRestored = true

      for (const entry of manifest.configBackups.slice().reverse()) {
        const undone = syncResourceConfig({ registry, mainHome: canonMain, installAnchor, action: 'rollback', backupId: entry.backupId })
        if (!undone || undone.ok !== true) throw new MigrationIssue('CONFIG_ROLLBACK_FAILED', '配置备份回退失败 / Configuration backup rollback failed')
      }
    } catch (err) {
      const compensationErrors = []
      if (registryRestored) {
        // The configuration rollback is the only step after registry restore;
        // if it failed, put the applied data/record back so the space is not left mixed.
        try {
          const restoreDoc = registry.load()
          for (const ms of manifest.spaces) restoreDoc.spaces[ms.id].sharedPluginData = ms.sharedAfter.slice()
          registry.save(restoreDoc)
          for (const [spaceId, buf] of workspaceApplied) writeFileAtomic(path.join(canonMain, 'workspaces', spaceId, 'workspace.json'), buf.toString('utf8'))
        } catch { compensationErrors.push('registry') }
        for (const entry of moved.slice().reverse()) {
          try {
            unlinkConfirmedSymlink(entry.paths.destPath)
            fs.renameSync(entry.holding, entry.paths.destPath)
          } catch { compensationErrors.push(`data:${entry.item.spaceId}:${entry.item.plugin}`) }
        }
      } else {
        for (const spaceId of workspaceRestored.reverse()) {
          try {
            const appliedBuf = workspaceApplied.get(spaceId)
            if (appliedBuf) writeFileAtomic(path.join(canonMain, 'workspaces', spaceId, 'workspace.json'), appliedBuf.toString('utf8'))
          } catch { compensationErrors.push(`workspace:${spaceId}`) }
        }
        for (const entry of moved.slice().reverse()) {
          try {
            unlinkConfirmedSymlink(entry.paths.destPath)
            fs.renameSync(entry.holding, entry.paths.destPath)
          } catch { compensationErrors.push(`data:${entry.item.spaceId}:${entry.item.plugin}`) }
        }
      }
      return failure('rollback', err instanceof MigrationIssue ? err.code : 'ROLLBACK_FAILED', safeMessage(err, '回退失败 / Rollback failed'), {
        migrationId: id, compensated: compensationErrors.length === 0, compensationErrors,
      })
    }

    const cleanupWarnings = []
    for (const entry of moved) {
      try { safeRemoveDir(entry.holding) } catch { cleanupWarnings.push(`${entry.item.spaceId}:${entry.item.plugin}`) }
    }
    let manifestFinalized = true
    try {
      manifest.status = 'rolledBack'
      manifest.rolledBackAt = nowIso()
      writeJsonAtomic(path.join(backupDir, 'manifest.json'), manifest)
    } catch { manifestFinalized = false }
    return {
      ok: true, action: 'rollback', migrationId: id, changed: true, restored: manifest.items.length,
      spaces: manifest.spaces.map((space) => ({ id: space.id, name: space.name, status: 'restored' })),
      summary: { spaces: manifest.spaces.length, plugins: manifest.items.length, configBackups: manifest.configBackups.length },
      separation: separation(), reloaded: false, needsReload: true, reloadMode: 'manual',
      reloadRequiredSpaces: manifest.spaces.map((space) => space.id),
      ...(cleanupWarnings.length ? { cleanupWarnings } : {}),
      ...(manifestFinalized ? {} : { warning: 'MIGRATION_MANIFEST_FINALIZE_FAILED' }),
    }
  }

  return {
    run(options = {}) {
      const opts = isPlainObject(options) ? options : {}
      const action = opts.action === undefined ? 'preview' : opts.action
      if (action === 'preview') return previewAction()
      if (action === 'apply') return applyAction(opts)
      if (action === 'rollback') return rollbackAction(opts)
      return failure(String(action), 'INVALID_ACTION', '未知迁移动作 / Unknown migration action')
    },
  }
}

export default createMigration
