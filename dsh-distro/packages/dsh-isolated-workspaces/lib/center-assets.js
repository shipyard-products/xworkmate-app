// Pool snapshots and independent local copies of installed extensions.
// A snapshot contains only explicit asset files, never credentials or configuration
// values. Installing reuses the existing private installers for plugins and skills;
// tools use the exact private-tool storage/marker format, and presets use the
// generator's settings transaction. No caller-supplied filesystem path is trusted.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { isBuiltin } from 'node:module'
import { parseDocument } from 'yaml'
import { safeRemoveDir, shortHash, writeFileAtomic, writeJsonAtomic } from './fs-utils.js'
import { isValidSpaceId, resolveMainProfileDir, resolveMainProfileName } from './paths.js'
import { privateSpec, verifiedPlugin, validPrivateMetadata, privatePlugin } from './private-plugin.js'
import { privateSkill, skillMetadata, safeSkillPath, validateSkillResources, skillDigest } from './private-skill.js'
import { COMPUTER_USE_SKILL } from './runtime-skills.js'
import { MANDATORY_WORKSPACE_SKILL_NAME, locateMainSkillDir } from './workspace-skill.js'
import { validateLocalToolName } from './local-tools-loader.js'

const KINDS = new Set(['plugin', 'skill', 'tool', 'preset'])
const PLUGIN_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const TOOL_NAME = /^spacejs_[a-z][a-z0-9_-]{0,55}$/
const PRESET_META = new Set(['presets', 'prompt-stats', 'tavern-state'])
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
const RESERVED_PLUGINS = new Set(['constructor', 'prototype', 'node_modules', 'dsh-workspaces', 'dsh-isolated-workspaces',
  'dsh-session-hub', 'dsh-opencode-pool', 'mcp-manager', 'sandbox', 'sandbox-policy', 'credentials', 'approval',
  'skill-filesystem', 'llm-pi-ai'])
const SKILL_MARKER = '.dsh-workspace-skill-v1'
const TOOL_MARKER = '// dsh-private-tool-v1 '
const STUDIO_PRESET_FILE = '.dsh-studio-preset.json'
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\.[^/]*)?|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:pem|key|p12|pfx|jks)|credentials?(?:\.[^/]*)?|secrets?(?:\.[^/]*)?)$/i
const SECRET_RULES = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b(?:sk|rk)-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i,
  /:\/\/[^/\s:@]+:[^/\s@]+@/,
  /(?:password|passwd|pwd|secret|token|api[-_ ]?key|apikey|authorization|cookie|credential)s?["'`]?\s*[:=]\s*["'`]([^"'`\r\n]{8,})["'`]/i,
  /\b(?:api[_-]?key|secret|token|password|passwd)\b\s*[:=]\s*([A-Za-z0-9_\-+/=]{24,})/i,
]
const LIMITS = {
  plugin: { maxFiles: 64, maxFileBytes: 1024 * 1024, maxTotalBytes: 1024 * 1024, maxDepth: 12 },
  skill: { maxFiles: 256, maxFileBytes: 4 * 1024 * 1024, maxTotalBytes: 16 * 1024 * 1024, maxDepth: 16 },
  tool: { maxFiles: 1, maxFileBytes: 256 * 1024, maxTotalBytes: 256 * 1024, maxDepth: 1 },
  preset: { maxFiles: 64, maxFileBytes: 512 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxDepth: 16 },
}
const stat = p => fs.lstatSync(p, { throwIfNoEntry: false })
const same = (a, b) => path.relative(a, b) === ''
const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
const sha256 = data => createHash('sha256').update(data).digest('hex')
const base64 = buf => Buffer.from(buf).toString('base64')

export class CenterAssetError extends Error {}
const fail = (zh, en) => { throw new CenterAssetError(`${zh} / ${en}`) }
const check = (ok, zh, en) => { if (!ok) throw new CenterAssetError(`${zh} / ${en}`) }

function cleanError(err, mainHome) {
  if (err instanceof CenterAssetError) return err
  const msg = typeof err?.message === 'string' ? err.message : ''
  if (msg && msg.length <= 400 && !/[A-Za-z]:[\\/]|\\\\/.test(msg) &&
      !(mainHome && msg.toLowerCase().includes(mainHome.toLowerCase()))) return err
  return new CenterAssetError('资源操作失败，请检查路径、权限或内容 / Resource operation failed; check path, permission or content')
}

function realMainHome(mainHome) {
  check(typeof mainHome === 'string' && path.isAbsolute(mainHome), '缺少有效主目录 / Missing valid main home')
  const resolved = path.resolve(mainHome)
  const st = stat(resolved)
  check(st?.isDirectory() && !st.isSymbolicLink(), '主目录无效或含链接 / Invalid or linked main home')
  return fs.realpathSync.native(resolved)
}

function assertRealDir(root, parts, create = false) {
  let current = root
  for (const part of parts) {
    if (typeof part !== 'string' || !part || part === '.' || part === '..' || /[\\/]/.test(part)) fail('路径无效 / Invalid path component')
    current = path.join(current, part)
    let st = stat(current)
    if (!st) {
      if (!create) return null
      fs.mkdirSync(current, { mode: 0o700 })
      st = stat(current)
    }
    check(st?.isDirectory() && !st.isSymbolicLink() && same(current, fs.realpathSync.native(current)),
      '路径含链接或类型异常 / Unsafe or linked path')
  }
  return current
}

function realDir(root, parts) { return assertRealDir(root, parts, false) }

function readFileBytes(file, max) {
  const st = stat(file)
  check(st?.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size <= max,
    '文件不存在、含链接、硬链接或超限 / Missing, linked, hard-linked or oversized file')
  check(same(file, fs.realpathSync.native(file)), '文件路径被重定向 / Redirected file path')
  const bytes = fs.readFileSync(file)
  check(bytes.length === st.size, '文件在读取时发生变化 / File changed while reading')
  return bytes
}

function decodeUtf8(bytes) {
  const text = bytes.toString('utf8')
  return Buffer.from(text).equals(bytes) ? text : null
}

function readOptionalText(file, max) {
  if (!stat(file)) return null
  const bytes = readFileBytes(file, max)
  const text = decodeUtf8(bytes)
  check(text !== null && !text.includes('\0'), '文件须为 UTF-8 文本 / File must be UTF-8 text')
  return text
}

function readText(file, max) {
  const text = readOptionalText(file, max)
  check(text !== null, '文件不存在 / File missing')
  return text
}

function readJson(file, max) {
  const text = readText(file, max)
  try { return JSON.parse(text.replace(/^\uFEFF/, '')) } catch { fail('JSON 文件损坏 / Invalid JSON file') }
}

function isPlaceholder(value) {
  return /^(?:\$\{|<|\[|your[_-]?|example|placeholder|changeme|none|null|undefined|true|false|xxx+|\.\.\.)/i.test(value) || /^\*+$/.test(value)
}

function hasSecret(text) {
  for (const rule of SECRET_RULES) {
    const match = rule.exec(text)
    if (!match) continue
    if (match[1] !== undefined && isPlaceholder(match[1])) continue
    return true
  }
  return false
}

function assertNoSecret(text) {
  check(!hasSecret(text), '内容疑似含凭据或私钥，已拒绝 / Possible credential or private key; refused')
}

function assertNoSecretBytes(bytes) {
  const text = bytes.toString('latin1')
  check(!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text) && !/\b(?:sk|rk)-[A-Za-z0-9_-]{16,}\b/.test(text),
    '内容疑似含凭据或私钥，已拒绝 / Possible credential or private key; refused')
}

function assertNoHomePath(text, homes) {
  const lower = text.toLowerCase()
  for (const home of homes) {
    if (typeof home === 'string' && home.length > 3 && lower.includes(home.toLowerCase())) {
      fail('内容含本机绝对路径，已拒绝 / Snapshot contains a local absolute path')
    }
  }
}

function sanitizeDescription(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text || text.length > 400 || hasSecret(text) || /(?:^|\s)(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|root|var|etc)\/)/i.test(text)) return ''
  return text.slice(0, 200)
}

function validPluginName(name) {
  return typeof name === 'string' && name.length <= 100 && PLUGIN_NAME.test(name) && !name.endsWith('.') &&
    !RESERVED_NAME.test(name) && !isBuiltin(name) && !/^(?:mcp-server-|workspaces-)/.test(name) && !RESERVED_PLUGINS.has(name)
}

function validSkillName(name) {
  return typeof name === 'string' && name.length <= 64 && SKILL_NAME.test(name) && !RESERVED_NAME.test(name) &&
    ![COMPUTER_USE_SKILL, MANDATORY_WORKSPACE_SKILL_NAME].includes(name)
}

function validToolName(name) { return typeof name === 'string' && TOOL_NAME.test(name) }

function validPresetName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 128 && name.trim() === name &&
    !/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) && !name.includes('..') && !/[. ]$/.test(name) &&
    !PRESET_META.has(name) && !RESERVED_NAME.test(name)
}

function safePluginRel(key) {
  if (typeof key !== 'string' || key.length > 220) return false
  const parts = key.split('/')
  return parts.length <= 12 && parts.every(s => /^[a-z0-9_-][a-z0-9_.-]*$/i.test(s) && !s.endsWith('.') &&
    !RESERVED_NAME.test(s) && !/^node_modules$/i.test(s))
}

function validPresetRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 512 || rel.includes('\\') || rel.includes('\0')) return false
  const parts = rel.split('/')
  return parts.length <= 16 && parts.every(p => p && p !== '.' && p !== '..' && p.length <= 128 &&
    !/[<>:"|?*\x00-\x1f\x7f]/.test(p) && !/[. ]$/.test(p) && !/^ /.test(p) &&
    !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?: *\.|$)/i.test(p) && !/^\.git$/i.test(p))
}

function collectTree(dir, opts) {
  const files = new Map()
  const seen = new Set()
  let count = 0, total = 0
  const prefix = opts.prefix || ''
  function visit(folder, relPrefix, depth) {
    check(depth <= (opts.maxDepth || 16), '目录层级过深 / Directory nesting too deep')
    for (const name of fs.readdirSync(folder).sort()) {
      const key = relPrefix ? `${relPrefix}/${name}` : name
      if (!relPrefix && prefix === '' && opts.skipTop?.includes(name)) continue
      check(opts.relCheck(key), '文件路径无效 / Invalid file path')
      const folded = key.normalize('NFC').toUpperCase()
      check(!seen.has(folded), '文件路径重复或大小写冲突 / Duplicate file path')
      seen.add(folded)
      const full = path.join(folder, name)
      const st = stat(full)
      check(st && !st.isSymbolicLink(), '资源目录含链接或异常文件 / Linked or invalid file in asset')
      if (st.isDirectory()) {
        check(same(full, fs.realpathSync.native(full)), '资源目录被重定向 / Redirected asset directory')
        visit(full, key, depth + 1)
      } else {
        check(st.isFile() && st.nlink === 1, '资源文件不是独立普通文件 / Asset file is not an independent regular file')
        check(++count <= opts.maxFiles, '文件数量超限 / Too many files')
        check(st.size <= opts.maxFileBytes, '单个文件过大 / File too large')
        total += st.size
        check(total <= opts.maxTotalBytes, '资源总大小超限 / Asset too large')
        files.set(key, readFileBytes(full, opts.maxFileBytes))
      }
    }
  }
  visit(dir, prefix.replace(/\/$/, ''), 0)
  return { files, total }
}

function ensurePoolDirs(mainHome) {
  const base = assertRealDir(mainHome, ['plugin-data', 'dsh-isolated-workspaces'], true)
  const root = assertRealDir(base, ['resource-pool'], true)
  const objects = assertRealDir(root, ['objects'], true)
  const installed = assertRealDir(root, ['installed'], true)
  return { base, root, objects, installed }
}

function poolRootOf(mainHome) {
  const base = realDir(mainHome, ['plugin-data', 'dsh-isolated-workspaces'])
  if (!base) return null
  return realDir(base, ['resource-pool'])
}

function withPoolLock(root, fn) {
  const lock = path.join(root, '.lock')
  const wait = new Int32Array(new SharedArrayBuffer(4))
  let got = false
  for (let i = 0; i < 100; i++) {
    try { fs.mkdirSync(lock, { mode: 0o700 }); got = true; break } catch (err) {
      if (err.code !== 'EEXIST') throw err
      const st = stat(lock)
      if (st && (!st.isDirectory() || st.isSymbolicLink())) fail('资源池锁路径异常 / Invalid resource pool lock')
      Atomics.wait(wait, 0, 0, 20)
    }
  }
  check(got, '资源池正忙，请稍后重试 / Resource pool is busy; retry')
  try { return fn() } finally { try { fs.rmdirSync(lock) } catch { /* best effort */ } }
}

function poolIdFor(kind, name) { return `pool:${kind}:${encodeURIComponent(name)}` }
function objectName(poolId) { return `${sha256(poolId)}.json` }

function loadIndex(root) {
  const file = path.join(root, 'index.json')
  if (!stat(file)) return { schema: 1, assets: {} }
  const doc = readJson(file, 4 * 1024 * 1024)
  check(object(doc) && doc.schema === 1 && object(doc.assets), '资源池索引损坏 / Invalid resource pool index')
  for (const [poolId, entry] of Object.entries(doc.assets)) {
    check(typeof poolId === 'string' && poolId.length <= 1024 && object(entry) && entry.poolId === poolId &&
      KINDS.has(entry.kind) && typeof entry.name === 'string' && typeof entry.version === 'string' &&
      typeof entry.snapshotId === 'string' && typeof entry.description === 'string' &&
      typeof entry.digest === 'string' && /^[a-f0-9]{64}$/.test(entry.digest) &&
      Number.isSafeInteger(entry.fileCount) && entry.fileCount > 0 && Number.isSafeInteger(entry.size) && entry.size >= 0 &&
      typeof entry.sourceId === 'string', '资源池索引损坏 / Invalid resource pool index')
  }
  return doc
}

function saveIndex(root, index) {
  const file = path.join(root, 'index.json')
  const st = stat(file)
  if (st) check(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && same(file, fs.realpathSync.native(file)),
    '资源池索引路径异常 / Unsafe resource pool index')
  writeJsonAtomic(file, index)
}

function canonicalFiles(files) {
  const out = {}
  for (const key of [...files.keys()].sort()) out[key] = base64(files.get(key))
  return out
}

function payloadDigest({ kind, name, version, description, filesObj }) {
  return sha256(JSON.stringify([kind, name, version, description, filesObj]))
}

function bundleId(poolId, digest) { return `snap-${sha256(`${poolId}\0${digest}`).slice(0, 20)}` }

function writeSnapshot({ mainHome, kind, name, sourceId, version, description, files }) {
  check(files instanceof Map && files.size > 0 && files.size <= LIMITS[kind].maxFiles, '快照文件清单无效 / Invalid snapshot files')
  const { root } = ensurePoolDirs(mainHome)
  const filesObj = canonicalFiles(files)
  const digest = payloadDigest({ kind, name, version, description, filesObj })
  const poolId = poolIdFor(kind, name)
  const snapshotId = bundleId(poolId, digest)
  const size = [...files.values()].reduce((n, b) => n + b.length, 0)
  const now = new Date().toISOString()
  return withPoolLock(root, () => {
    const index = loadIndex(root)
    const prior = index.assets[poolId]
    if (prior && prior.sourceId !== sourceId && sourceId !== 'pool') {
      fail('池中已有同名资源快照且来源不同，未覆盖 / Pool already has a snapshot of this name from another source')
    }
    const entry = {
      poolId, snapshotId, kind, name, version, description, digest, size, fileCount: files.size, sourceId,
      createdAt: prior?.createdAt || now, updatedAt: now,
    }
    const bundle = { schema: 1, ...entry, files: filesObj, checksum: digest }
    const file = path.join(root, 'objects', objectName(poolId))
    const priorSt = stat(file)
    if (priorSt) check(priorSt.isFile() && !priorSt.isSymbolicLink() && priorSt.nlink === 1, '池快照路径异常 / Unsafe pool snapshot file')
    // The catalog may still serve the previous version while a consumer is
    // busy. Keep verified bytes before switching the staging index, including
    // for a private direct import that never changes the public catalog.
    let previous
    if (prior) {
      previous = readBundle(root, prior).bundle
      if (prior.digest !== digest) {
        const archive = path.join(root,'objects',objectName(poolId+'@'+prior.digest))
        if (!stat(archive)) writeFileAtomic(archive,JSON.stringify(previous))
        readBundle(root,prior,archive)
      }
    }
    writeFileAtomic(file, JSON.stringify(bundle))
    index.assets[poolId] = entry
    try { saveIndex(root, index) } catch (err) {
      if (previous) writeFileAtomic(file,JSON.stringify(previous))
      if (!priorSt && stat(file)) { try { fs.unlinkSync(file) } catch { /* orphan object is harmless */ } }
      throw err
    }
    return {
      ok: true, action: 'snapshot', poolId, snapshotId, digest, kind, name, version, description,
      sourceId, fileCount: files.size, size, unchanged: !!prior && prior.digest === digest,
      asset: { kind, name, version, description, digest, fileCount: files.size, size },
    }
  })
}

function readBundle(root, entry, file = path.join(root, 'objects', objectName(entry.poolId))) {
  check(realDir(root,['objects']), '池快照目录缺失 / Missing snapshot directory')
  const text = readText(file, 32 * 1024 * 1024)
  let bundle
  try { bundle = JSON.parse(text) } catch { fail('池快照损坏 / Invalid pool snapshot') }
  check(object(bundle) && bundle.schema === 1 && bundle.poolId === entry.poolId && bundle.kind === entry.kind &&
    bundle.name === entry.name && bundle.version === entry.version && bundle.description === entry.description &&
    bundle.checksum === entry.digest && bundle.digest === entry.digest && bundle.snapshotId === bundleId(entry.poolId, entry.digest) && object(bundle.files), '池快照校验失败 / Pool snapshot verification failed')
  const files = new Map()
  let size = 0
  for (const [rel, encoded] of Object.entries(bundle.files)) {
    check(typeof rel === 'string' && typeof encoded === 'string', '池快照文件表无效 / Invalid snapshot file table')
    const bytes = Buffer.from(encoded, 'base64')
    check(bytes.toString('base64') === encoded, '池快照编码无效 / Invalid snapshot encoding')
    files.set(rel, bytes)
    size += bytes.length
  }
  const filesObj = canonicalFiles(files)
  check(files.size === entry.fileCount && size === entry.size &&
    payloadDigest({ kind: bundle.kind, name: bundle.name, version: bundle.version, description: bundle.description, filesObj }) === bundle.checksum,
    '池快照校验失败 / Pool snapshot verification failed')
  const limits = LIMITS[entry.kind]
  check(files.size > 0 && files.size <= limits.maxFiles && size <= limits.maxTotalBytes, '池快照超出限制 / Snapshot exceeds limits')
  for (const bytes of files.values()) check(bytes.length <= limits.maxFileBytes, '池快照单文件超限 / Snapshot file too large')
  return { bundle, files }
}

function findPoolEntry(mainHome, row, nested, kind, name, required = true) {
  const root = poolRootOf(mainHome)
  if (!root) {
    if (required) fail('池中不存在该资源快照 / Pool snapshot not found')
    return null
  }
  return withPoolLock(root, () => {
    const index = loadIndex(root)
    let poolId = null
    const keys = [row.id, row.poolId, nested.poolId, row.snapshotId, nested.snapshotId].filter(k => typeof k === 'string')
    for (const key of keys) {
      if (index.assets[key]) { poolId = key; break }
      const bySnap = Object.values(index.assets).find(a => a.snapshotId === key)
      if (bySnap) { poolId = bySnap.poolId; break }
    }
    if (!poolId) {
      const matches = Object.values(index.assets).filter(a => a.kind === kind && a.name === name)
      if (matches.length === 1) poolId = matches[0].poolId
      else if (matches.length > 1) fail('池中有多个同名快照，请提供 poolId / Multiple snapshots share this name; specify poolId')
      else if (required) fail('池中不存在该资源快照 / Pool snapshot not found')
      else return null
    }
    const entry = index.assets[poolId]
    check(entry.kind === kind && entry.name === name, '资源行与池快照不一致 / Resource row does not match pool snapshot')
    if (row.digest !== undefined && row.digest !== entry.digest) {
      check(typeof row.digest==='string' && /^[a-f0-9]{64}$/.test(row.digest),'无效版本指纹 / Invalid release digest')
      const objects = realDir(root,['objects'])
      check(objects,'池快照目录缺失 / Missing snapshot directory')
      const archive = path.join(objects,objectName(poolId+'@'+row.digest))
      const {files:encoded, ...archived} = readJson(archive,32*1024*1024)
      check(archived.digest===row.digest && archived.poolId===poolId && archived.kind===kind && archived.name===name && archived.sourceId===entry.sourceId,'历史快照与绑定版本不符 / Historical snapshot does not match release')
      return {poolId,entry:archived,...readBundle(root,archived,archive),root}
    }
    const { bundle, files } = readBundle(root, entry)
    return { poolId, entry, bundle, files, root }
  })
}

function poolMeta(mainHome, row, nested, kind, name) {
  try {
    const found = findPoolEntry(mainHome, row, nested, kind, name, false)
    return found ? { poolId: found.poolId, snapshotId: found.entry.snapshotId, digest: found.entry.digest } : {}
  } catch { return {} }
}

function describeRow(row) {
  check(object(row), '资源行无效 / Invalid resource row')
  const nested = object(row.resource) ? row.resource : {}
  const rawKind = row.kind ?? nested.kind
  const kind = rawKind === 'local_tool' ? 'tool' : rawKind
  check(KINDS.has(kind), '不支持的资源类型，仅支持 plugin/skill/tool/preset / Unsupported resource kind; only plugin, skill, tool and preset are supported')
  const name = row.name ?? nested.name
  check(typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 214, '资源名称无效 / Invalid resource name')
  return { kind, name, nested }
}

function getSpaceRecord(registry, id) {
  if (!registry || typeof registry !== 'object') return null
  try {
    if (typeof registry.get === 'function') return registry.get(id)
    if (typeof registry.load === 'function') return registry.load()?.spaces?.[id] ?? null
    if (object(registry.spaces)) return registry.spaces[id] ?? null
  } catch { return null }
  return null
}

function resolveSource(registry, mainHome, sourceId) {
  if (sourceId === 'main') return { home: mainHome, mainHome, isMain: true, sourceId: 'main' }
  check(sourceId !== 'pool', '池条目不能再次作为来源快照 / Pool entries cannot be re-snapshotted as a source')
  check(typeof sourceId === 'string' && isValidSpaceId(sourceId), '来源空间 ID 无效 / Invalid source workspace id')
  const record = getSpaceRecord(registry, sourceId)
  check(record && !record.archived, '来源空间不存在或已归档 / Source workspace missing or archived')
  const home = realDir(mainHome, ['workspaces', sourceId])
  check(home, '来源空间目录不存在 / Source workspace directory missing')
  return { home, mainHome, isMain: false, record, sourceId }
}

const sourceHomes = source => [source.home, source.mainHome]

function resolveTarget(registry, mainHome, targetId) {
  check(typeof targetId === 'string' && targetId.length > 0, '缺少目标实例 / Missing target instance')
  if (targetId === 'main') {
    fail('主端按共享方式使用池资源，不创建本地独立副本 / Main consumes pool resources as shared; no independent local copy is created')
  }
  check(isValidSpaceId(targetId), '目标实例 ID 无效 / Invalid target instance id')
  const record = getSpaceRecord(registry, targetId)
  check(record && !record.archived, '目标空间不存在或已归档 / Target workspace missing or archived')
  const spaceHome = realDir(mainHome, ['workspaces', targetId])
  check(spaceHome, '目标空间目录不存在 / Target workspace directory missing')
  return { record, spaceHome, targetId }
}

function buildPolicy(mainHome, target, registry) {
  const { record, spaceHome, targetId } = target
  return {
    mainHome, spaceHome, spaceId: targetId,
    primaryDir: record.primaryDir, extraDirs: Array.isArray(record.extraDirs) ? record.extraDirs : [],
    getSpaceRecord: () => getSpaceRecord(registry, targetId), safeMode: false,
  }
}

// ---------------------------------------------------------------- plugin

function pluginDigest(files) {
  return createHash('sha256').update(JSON.stringify([...files].sort(([a], [b]) => a < b ? -1 : 1))).digest('hex')
}

function validatePluginFiles(files, name) {
  const pkgText = files.get('package.json')
  check(typeof pkgText === 'string', '插件缺少 package.json / Plugin is missing package.json')
  let pkg
  try { pkg = JSON.parse(pkgText) } catch { fail('插件 package.json 无效 / Invalid plugin package.json') }
  check(pkg?.name === name && typeof pkg.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(pkg.version) &&
    pkg.version.length <= 60 && pkg.type === 'module' && ['lib/index.js', './lib/index.js'].includes(pkg.main) &&
    files.get('lib/index.js')?.trim() && ['./cordis.patch.yml', 'cordis.patch.yml'].includes(pkg.dsh?.bundle?.patch),
    '请核对包名、版本、ESM 入口和补丁 / Check name, version, ESM entry and patch')
  check(!pkg.exports || pkg.exports === './lib/index.js' || pkg.exports['.'] === './lib/index.js',
    '仅支持标准导出入口 / Unsupported plugin exports')
  check(!pkg.dsh.client && !pkg.bin && !pkg.workspaces, '仅支持宿主插件 / Only host plugins are supported')
  check(['scripts', 'dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'].every(k =>
    pkg[k] === undefined || (object(pkg[k]) && !Object.keys(pkg[k]).length)), '仅支持无依赖、无安装脚本的插件 / No dependencies or scripts allowed')
  const doc = parseDocument(files.get('cordis.patch.yml'))
  check(!doc.errors.length && !doc.warnings.length, '插件补丁无效 / Invalid plugin patch')
  const rows = doc.toJS({ maxAliasCount: 0 })
  const row = rows?.[0]?.insert?.[0]
  check(Array.isArray(rows) && rows.length === 1 && object(rows[0]) && Object.keys(rows[0]).length === 1 &&
    Array.isArray(rows[0].insert) && rows[0].insert.length === 1 && row?.id === name && row.name === name &&
    Object.keys(row).every(k => ['name', 'id', 'config'].includes(k)), '补丁只能插入同名插件 / Patch must insert only the named plugin')
  for (const [key, text] of files) {
    if (/\.json$/i.test(key)) { try { JSON.parse(text) } catch { fail('插件 JSON 文件无效 / Invalid plugin JSON file') } }
    if (!/\.[cm]?js$/i.test(key)) continue
    const result = spawnSync(process.execPath, ['--check', `--input-type=${/\.cjs$/i.test(key) ? 'commonjs' : 'module'}`], {
      input: text, timeout: 5000, windowsHide: true, env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot }, maxBuffer: 65536,
    })
    check(result.status === 0, '插件脚本语法校验失败 / Plugin syntax check failed')
  }
  return pkg
}

function readProfilePackage(profile) {
  const file = path.join(profile, 'package.json')
  if (!stat(file)) return null
  const pkg = readJson(file, 4 * 1024 * 1024)
  check(object(pkg), '插件档案 package.json 无效 / Invalid plugin profile package.json')
  return pkg
}

function snapshotPluginSource(source, name) {
  check(validPluginName(name), '请使用无 scope 的小写插件包名 / Use a lowercase unscoped plugin name')
  const profile = realDir(source.home, ['profiles', source.isMain ? resolveMainProfileName(source.home) : 'web'])
  check(profile, '来源实例插件档案不存在 / Source plugin profile missing')
  const pkg = readProfilePackage(profile)
  check(pkg, '来源实例插件档案不存在 / Source plugin profile missing')
  const managedHash = pkg.dshPrivatePlugins && Object.hasOwn(pkg.dshPrivatePlugins, name) ? pkg.dshPrivatePlugins[name] : null
  let dir
  if (managedHash) {
    check(validPrivateMetadata(pkg) && /^[a-f0-9]{64}$/.test(managedHash), '插件归属记录损坏 / Invalid plugin ownership metadata')
    check(verifiedPlugin(profile, name, managedHash), '插件内容已变化或含链接 / Plugin changed or linked')
    dir = realDir(profile, ['private-plugins', name])
    check(dir, '插件目录不存在 / Plugin directory missing')
  } else {
    const deps = object(pkg.dependencies) ? pkg.dependencies : {}
    const bundles = Array.isArray(pkg.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : []
    check(Object.hasOwn(deps, name) || bundles.includes(name), '来源实例未安装该插件 / Plugin is not installed in source instance')
    const nm = path.join(profile, 'node_modules', name)
    const st = stat(nm)
    check(st?.isDirectory() && !st.isSymbolicLink(), '插件目录缺失或为链接，无法安全快照 / Plugin directory missing or linked; cannot snapshot safely')
    dir = realDir(profile, ['node_modules', name])
    check(dir, '插件目录不存在 / Plugin directory missing')
  }
  const limits = LIMITS.plugin
  const collected = collectTree(dir, { ...limits, relCheck: safePluginRel })
  const files = new Map()
  for (const [rel, bytes] of collected.files) {
    const text = decodeUtf8(bytes)
    check(text !== null && !text.includes('\0'), '插件文件须为 UTF-8 文本 / Plugin files must be UTF-8 text')
    check(!SECRET_FILE.test(rel), '插件包含疑似凭据文件，已拒绝 / Plugin contains a credential-like file')
    assertNoSecret(text)
    assertNoHomePath(text, sourceHomes(source))
    files.set(rel, text)
  }
  const pkgInfo = validatePluginFiles(files, name)
  const digest = pluginDigest(files)
  return {
    files: new Map([...files].map(([k, v]) => [k, Buffer.from(v, 'utf8')])),
    version: pkgInfo.version, description: sanitizeDescription(pkgInfo.description), digest,
  }
}

async function installPluginDirect({ mainHome, installAnchor, policy, target, name, files, version, poolId, snapshotId, digest }) {
  const g = await import('./generator.js')
  const { spaceHome } = policy
  const profile = realDir(spaceHome, ['profiles', 'web'])
  check(profile, '目标实例档案未就绪 / Target profile not ready')
  realDir(profile, ['node_modules'])
  const file = path.join(profile, 'package.json')
  return g.withSettingLock(spaceHome, () => {
    const before = g.readSettingFile(mainHome, file)
    check(before !== null, '目标实例档案未就绪 / Target profile not ready')
    const { pkg, manifest } = g.preflightProfile(mainHome, spaceHome, installAnchor)
    check(pkg && object(pkg.dependencies) && Array.isArray(pkg.dsh?.profile?.bundles) &&
      (pkg.dshPrivatePlugins === undefined || object(pkg.dshPrivatePlugins)), '目标实例档案无效 / Invalid target profile')
    const current = g.profilePluginState(pkg)
    check(Object.entries(pkg.dshPrivatePlugins || {}).every(([id, hash]) =>
      current.dependencies[id] === privateSpec(id) && verifiedPlugin(profile, id, hash)),
      '专属插件已损坏，未更改 / Damaged private plugin; no changes made')
    const record = policy.getSpaceRecord() || {}
    const names = [...current.bundles, ...Object.keys(current.dependencies), ...Object.keys(pkg.dshPrivatePlugins || {}),
      ...(record.plugins || []), ...(record.sharedPluginData || []), ...(manifest?.managedBundles || [])]
    const root = path.join(profile, 'private-plugins')
    const targetDir = path.join(root, name)
    const link = path.join(profile, 'node_modules', name)
    check(!names.some(n => n.toLowerCase() === name) && !stat(targetDir) && !stat(link) &&
      !stat(path.join(profile, 'isolated-plugins', name)) && !stat(path.join(spaceHome, 'plugin-data', name)),
      '插件名称或目录已存在 / Plugin name or directory already exists')
    check(!pkg.dshWorkspacesSuspended, '空间配置处于挂起状态，未安装 / Workspace profile is suspended')
    if (!stat(root)) fs.mkdirSync(root, { mode: 0o700 })
    check(stat(root)?.isDirectory() && !stat(root).isSymbolicLink() && same(root, fs.realpathSync.native(root)),
      '插件目录含链接 / Unsafe plugin directory')
    const stage = fs.mkdtempSync(path.join(root, '.install-'))
    let published = false, linked = false
    try {
      for (const [key, text] of files) {
        const p = path.join(stage, key)
        fs.mkdirSync(path.dirname(p), { recursive: true })
        fs.writeFileSync(p, text, { flag: 'wx' })
      }
      g.writeProfileSnapshot(spaceHome, profile)
      check(!stat(targetDir) && !stat(link), '插件名称或目录已存在 / Plugin name or directory already exists')
      fs.renameSync(stage, targetDir); published = true
      fs.symlinkSync(targetDir, link, 'junction'); linked = true
      pkg.dshPrivatePlugins ??= {}
      pkg.dshPrivatePlugins[name] = digest
      check(verifiedPlugin(profile, name, digest), '插件校验失败 / Plugin verification failed')
      pkg.dependencies[name] = privateSpec(name)
      pkg.dsh.profile.bundles.push(name)
      g.commitSettingFiles(spaceHome, [{ file, before, after: Buffer.from(JSON.stringify(pkg, null, 2) + '\n') }])
    } catch (err) {
      if (linked && stat(link)?.isSymbolicLink()) fs.unlinkSync(link)
      safeRemoveDir(published ? targetDir : stage)
      throw err
    }
    return {
      ok: true, action: 'install', kind: 'plugin', name, version, poolId, snapshotId, digest, targetId: target.targetId,
      needsReload: true, items: [{ name, version, state: 'saved', removable: true, description: '池独立副本 / Pool independent copy' }],
    }
  })
}

async function installPlugin({ registry, mainHome, installAnchor, row, nested, kind, name, targetId }) {
  const { poolId, entry, bundle, files } = findPoolEntry(mainHome, row, nested, kind, name)
  check(bundle.kind === 'plugin' && bundle.name === name, '池快照类型不匹配 / Snapshot kind mismatch')
  const textFiles = new Map()
  for (const [rel, bytes] of files) {
    check(safePluginRel(rel), '插件文件路径无效 / Invalid plugin file path')
    check(!SECRET_FILE.test(rel), '插件包含疑似凭据文件，已拒绝 / Plugin contains a credential-like file')
    const text = decodeUtf8(bytes)
    check(text !== null && !text.includes('\0'), '插件文件须为 UTF-8 文本 / Plugin files must be UTF-8 text')
    assertNoSecret(text)
    textFiles.set(rel, text)
  }
  validatePluginFiles(textFiles, name)
  const contentDigest = pluginDigest(textFiles)
  const target = resolveTarget(registry, mainHome, targetId)
  const policy = buildPolicy(mainHome, target, registry)
  const profile = realDir(target.spaceHome, ['profiles', 'web'])
  check(profile, '目标实例档案未就绪 / Target profile not ready')
  const pkg = readProfilePackage(profile)
  check(pkg && object(pkg.dependencies) && Array.isArray(pkg.dsh?.profile?.bundles), '目标实例档案未就绪 / Target profile not ready')
  if (pkg.dshPrivatePlugins && Object.hasOwn(pkg.dshPrivatePlugins, name)) {
    if (pkg.dshPrivatePlugins[name] === contentDigest && verifiedPlugin(profile, name, contentDigest)) {
      return { ok: true, action: 'install', kind, name, version: bundle.version, description: bundle.description,
        poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: false, alreadyInstalled: true }
    }
    fail('目标实例已有同名独立插件 / A different private plugin with this name exists in target')
  }
  const mainProfile = resolveMainProfileDir(mainHome)
  let mainManifest = null
  try { mainManifest = stat(path.join(mainProfile, 'package.json')) ? readProfilePackage(mainProfile) : null } catch { mainManifest = null }
  const mainDeps = object(mainManifest?.dependencies) ? mainManifest.dependencies : {}
  const mainBundles = Array.isArray(mainManifest?.dsh?.profile?.bundles) ? mainManifest.dsh.profile.bundles : []
  const mainHasName = mainBundles.some(n => n.toLowerCase() === name) || Object.keys(mainDeps).some(n => n.toLowerCase() === name) ||
    !!stat(path.join(mainProfile, 'node_modules', name))
  let result
  if (!mainHasName) {
    result = await privatePlugin({ policy, config: { installAnchor } }, { kind: 'plugin', action: 'install', name, files: Object.fromEntries(textFiles) })
  } else {
    // Existing privatePlugin rejects names registered in main. A pool copy is a
    // deliberate independent copy, so reuse the same profile transaction with
    // only the target-space conflict rules (format stays identical to privatePlugin).
    result = await installPluginDirect({ mainHome, installAnchor, policy, target, name, files: textFiles, version: bundle.version, poolId, snapshotId: entry.snapshotId, digest: contentDigest })
  }
  return { ...result, kind, name, version: bundle.version, description: bundle.description, poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId }
}

async function removePlugin({ registry, mainHome, installAnchor, row, nested, kind, name, targetId }) {
  const meta = poolMeta(mainHome, row, nested, kind, name)
  const target = resolveTarget(registry, mainHome, targetId)
  const policy = buildPolicy(mainHome, target, registry)
  const profile = realDir(target.spaceHome, ['profiles', 'web'])
  check(profile, '目标实例档案未就绪 / Target profile not ready')
  const pkg = readProfilePackage(profile)
  const hasRecord = !!(pkg?.dshPrivatePlugins && Object.hasOwn(pkg.dshPrivatePlugins, name))
  const hasDir = !!stat(path.join(profile, 'private-plugins', name))
  if (!hasRecord && !hasDir) {
    return { ok: true, action: 'remove', kind, name, targetId, ...meta, needsReload: false, removed: false, absent: true }
  }
  const result = await privatePlugin({ policy, config: { installAnchor } }, { kind: 'plugin', action: 'remove', name })
  return { ...result, kind, name, targetId, ...meta, removed: true }
}

// ---------------------------------------------------------------- skill

function snapshotSkillSource(source, name) {
  check(validSkillName(name), '技能名保留或格式无效 / Invalid or reserved skill name')
  let dir = null
  if (source.isMain) dir = realDir(source.home, ['skills', name]) || realDir(source.home, ['.agents', 'skills', name])
  else dir = realDir(source.home, ['.agents', 'skills', name])
  check(dir, '来源实例未安装该技能 / Skill is not installed in source instance')
  const limits = LIMITS.skill
  const collected = collectTree(dir, { ...limits, skipTop: [SKILL_MARKER], relCheck: key => key === 'SKILL.md' || safeSkillPath(key) })
  const skillBytes = collected.files.get('SKILL.md')
  check(skillBytes, '技能缺少 SKILL.md / Skill is missing SKILL.md')
  const text = decodeUtf8(skillBytes)
  check(text !== null && Buffer.byteLength(text) <= 128 * 1024 && !text.includes('\0'), 'SKILL.md 无效 / Invalid SKILL.md')
  const meta = skillMetadata(text)
  check(meta.name === name, '技能名与 SKILL.md 不一致 / Skill name does not match SKILL.md')
  const resources = new Map()
  for (const [rel, bytes] of collected.files) if (rel !== 'SKILL.md') resources.set(rel, bytes)
  validateSkillResources([...resources].map(([rel, bytes]) => [rel, bytes.length]))
  const digest = skillDigest(text, Object.fromEntries(resources))
  const markerFile = path.join(dir, SKILL_MARKER)
  if (stat(markerFile)) {
    check(stat(markerFile).isFile() && stat(markerFile).nlink === 1 && readText(markerFile, 64) === digest,
      '技能内容已变化或归属异常 / Skill changed or ownership invalid')
  }
  assertNoSecret(text)
  assertNoHomePath(text, sourceHomes(source))
  for (const [rel, bytes] of resources) {
    check(!SECRET_FILE.test(rel), '技能包含疑似凭据文件，已拒绝 / Skill contains a credential-like file')
    const resourceText = decodeUtf8(bytes)
    if (resourceText !== null) { assertNoSecret(resourceText); assertNoHomePath(resourceText, sourceHomes(source)) }
    else assertNoSecretBytes(bytes)
  }
  const files = new Map([['SKILL.md', Buffer.from(text, 'utf8')], ...resources])
  return { files, version: `sha256-${digest.slice(0, 12)}`, description: sanitizeDescription(meta.description), digest }
}

function decodeSkillBundle(files, name) {
  check(files.has('SKILL.md') && !files.has(SKILL_MARKER), '技能快照缺少 SKILL.md / Skill snapshot is missing SKILL.md')
  const text = decodeUtf8(files.get('SKILL.md'))
  check(text !== null && Buffer.byteLength(text) <= 128 * 1024 && !text.includes('\0'), 'SKILL.md 无效 / Invalid SKILL.md')
  const meta = skillMetadata(text)
  check(meta.name === name, '技能名与 SKILL.md 不一致 / Skill name does not match SKILL.md')
  const resources = {}
  const entries = []
  for (const [rel, bytes] of files) {
    if (rel === 'SKILL.md') continue
    check(safeSkillPath(rel), '技能资源路径无效 / Invalid skill resource path')
    check(!SECRET_FILE.test(rel), '技能包含疑似凭据文件，已拒绝 / Skill contains a credential-like file')
    const resourceText = decodeUtf8(bytes)
    if (resourceText !== null) { assertNoSecret(resourceText) } else assertNoSecretBytes(bytes)
    resources[rel] = bytes
    entries.push([rel, bytes.length])
  }
  validateSkillResources(entries)
  return { content: text, resources, digest: skillDigest(text, resources), description: sanitizeDescription(meta.description) }
}

function skillEnv(mainHome, target, registry) {
  const policy = buildPolicy(mainHome, target, registry)
  return { policy, ctx: undefined, skillsGuard: undefined }
}

async function installSkill({ registry, mainHome, row, nested, kind, name, targetId }) {
  const { poolId, entry, bundle, files } = findPoolEntry(mainHome, row, nested, kind, name)
  const decoded = decodeSkillBundle(files, name)
  const target = resolveTarget(registry, mainHome, targetId)
  const env = skillEnv(mainHome, target, registry)
  // privateSkill refuses existing names, so report an identical managed copy as idempotent first.
  const dir = realDir(target.spaceHome, ['.agents', 'skills', name])
  if (dir && stat(path.join(dir, SKILL_MARKER))) {
    let current = null
    try { current = localSkillDigest(dir, name) } catch { current = null }
    if (current === decoded.digest) {
      return { ok: true, action: 'install', kind, name, version: bundle.version, description: decoded.description,
        poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: false, alreadyInstalled: true }
    }
  }
  if (locateMainSkillDir(mainHome, name)) {
    // privateSkill refuses names present in main. A pool copy is deliberately
    // independent and shadows the main skill for this workspace only.
    return installSkillDirect({ target, kind, name, bundle, entry, poolId, decoded, targetId })
  }
  const result = await privateSkill(env, { kind: 'skill', action: 'install', name, content: decoded.content, resources: decoded.resources })
  return { ok: true, action: 'install', kind, name, version: bundle.version, description: decoded.description,
    poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: !!result.needsReload, items: result.items }
}

function installSkillDirect({ target, kind, name, bundle, entry, poolId, decoded, targetId }) {
  check(!stat(path.join(target.spaceHome, 'skills', name)), '已有同名技能，不会覆盖 / A skill with this name already exists')
  const root = ensureRealDir(target.spaceHome, ['.agents', 'skills'])
  check(!stat(path.join(root, name)) && !fs.readdirSync(root).some(n => n.toLowerCase() === name),
    '已有同名技能，不会覆盖 / A skill with this name already exists')
  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.skill-'))
  const bundleDir = path.join(stage, name)
  try {
    fs.mkdirSync(bundleDir, { mode: 0o700 })
    fs.writeFileSync(path.join(bundleDir, 'SKILL.md'), decoded.content, { flag: 'wx', mode: 0o600 })
    for (const [key, bytes] of Object.entries(decoded.resources)) {
      let parent = bundleDir
      for (const part of key.split('/').slice(0, -1)) {
        parent = path.join(parent, part)
        if (!stat(parent)) fs.mkdirSync(parent, { mode: 0o700 })
        check(stat(parent)?.isDirectory() && !stat(parent).isSymbolicLink() && same(parent, fs.realpathSync.native(parent)),
          '技能目录含链接 / Unsafe skill directory')
      }
      fs.writeFileSync(path.join(bundleDir, ...key.split('/')), bytes, { flag: 'wx', mode: 0o600 })
    }
    fs.writeFileSync(path.join(bundleDir, SKILL_MARKER), decoded.digest, { flag: 'wx', mode: 0o600 })
    check(localSkillDigest(bundleDir, name) === decoded.digest, '技能校验失败 / Skill verification failed')
    check(!stat(path.join(root, name)), '已有同名技能，不会覆盖 / A skill with this name already exists')
    fs.renameSync(bundleDir, path.join(root, name))
  } finally {
    try {
      if (stat(bundleDir)) safeRemoveDir(bundleDir)
      fs.rmdirSync(stage)
    } catch { /* leave changed staging directories untouched */ }
  }
  return { ok: true, action: 'install', kind, name, version: bundle.version, description: decoded.description,
    poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: true,
    items: [{ name, description: decoded.description, state: 'saved', removable: true }] }
}

function localSkillDigest(dir, name) {
  const collected = collectTree(dir, { ...LIMITS.skill, skipTop: [SKILL_MARKER], relCheck: key => key === 'SKILL.md' || safeSkillPath(key) })
  const text = decodeUtf8(collected.files.get('SKILL.md'))
  if (text === null) return null
  const resources = Object.fromEntries([...collected.files].filter(([rel]) => rel !== 'SKILL.md'))
  validateSkillResources(Object.entries(resources).map(([rel, bytes]) => [rel, bytes.length]))
  return skillDigest(text, resources)
}

async function removeSkill({ registry, mainHome, row, nested, kind, name, targetId }) {
  const meta = poolMeta(mainHome, row, nested, kind, name)
  const target = resolveTarget(registry, mainHome, targetId)
  const env = skillEnv(mainHome, target, registry)
  const dir = realDir(target.spaceHome, ['.agents', 'skills', name])
  if (!dir) return { ok: true, action: 'remove', kind, name, targetId, ...meta, needsReload: false, removed: false, absent: true }
  const result = await privateSkill(env, { kind: 'skill', action: 'remove', name })
  return { ...result, kind, name, targetId, ...meta, removed: true }
}

// ---------------------------------------------------------------- tool

function validateToolCode(name, code) {
  check(typeof code === 'string' && code.trim() && Buffer.byteLength(code) <= 256 * 1024 && !code.includes('\0') &&
    Buffer.from(code).toString('utf8') === code, '工具代码无效 / Invalid tool code')
  check(!/(?:^|[^\w$])(?:import\s*(?:\([^)]*\))?\s*|from\s*)['"]\.{1,2}\//.test(code) && !/\brequire\s*\(\s*['"]\.{1,2}\//.test(code),
    '不支持相对导入 / Relative imports are not supported')
  assertNoSecret(code)
  const result = spawnSync(process.execPath, ['--check', '--input-type=module'], {
    input: code, timeout: 5000, windowsHide: true, env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot }, maxBuffer: 65536,
  })
  check(result.status === 0, '工具脚本语法校验失败 / Tool syntax check failed')
}

function snapshotToolSource(source, name) {
  check(validToolName(name), '工具名须以 spacejs_ 和小写字母开头 / Use spacejs_ followed by a lowercase letter')
  let code
  if (source.isMain) {
    const checkName = validateLocalToolName(name)
    check(checkName.ok, '主端工具名无效 / Invalid main tool name')
    const dir = realDir(source.home, ['plugin-data', 'dsh-isolated-workspaces', 'tools'])
    check(dir, '主端工具库不存在 / Main tool library missing')
    const bytes = readFileBytes(path.join(dir, `${name}.mjs`), 256 * 1024)
    code = decodeUtf8(bytes)
    check(code !== null && !code.includes('\0'), '工具文件须为 UTF-8 文本 / Tool file must be UTF-8 text')
  } else {
    const dir = realDir(source.home, ['private-tools'])
    check(dir, '来源空间未安装该工具 / Tool is not installed in source workspace')
    const bytes = readFileBytes(path.join(dir, `${name}.mjs`), 256 * 1024 + 128)
    const text = decodeUtf8(bytes)
    check(text !== null && !text.includes('\0'), '工具文件须为 UTF-8 文本 / Tool file must be UTF-8 text')
    const nl = text.indexOf('\n')
    check(nl > 0, '工具归属标记缺失 / Missing tool ownership marker')
    const marker = text.slice(0, nl)
    code = text.slice(nl + 1)
    const expected = `${TOOL_MARKER}${shortHash(JSON.stringify([source.record.id, name, code]), 64)}`
    check(marker === expected && code.trim() && Buffer.byteLength(code) <= 256 * 1024,
      '工具内容已变化或归属异常 / Tool changed or ownership invalid')
  }
  validateToolCode(name, code)
  assertNoHomePath(code, sourceHomes(source))
  const digest = sha256(code)
  return { files: new Map([['tool.mjs', Buffer.from(code, 'utf8')]]), version: `sha256-${digest.slice(0, 12)}`, description: '', digest }
}

function decodeToolBundle(files, name) {
  check(files.size === 1 && files.has('tool.mjs'), '工具快照格式无效 / Invalid tool snapshot')
  const code = decodeUtf8(files.get('tool.mjs'))
  check(code !== null, '工具快照不是 UTF-8 / Tool snapshot is not UTF-8')
  validateToolCode(name, code)
  return { code, digest: sha256(code) }
}

async function installTool({ registry, mainHome, row, nested, kind, name, targetId }) {
  const { poolId, entry, bundle, files } = findPoolEntry(mainHome, row, nested, kind, name)
  const { code, digest } = decodeToolBundle(files, name)
  const target = resolveTarget(registry, mainHome, targetId)
  const record = getSpaceRecord(registry, target.targetId) || target.record
  if (Array.isArray(record.allowedLocalTools) && record.allowedLocalTools.includes(name)) {
    fail('目标空间已启用同名共享工具，未安装独立副本 / Target uses a shared tool with this name')
  }
  const dir = assertRealDir(target.spaceHome, ['private-tools'], true)
  const file = path.join(dir, `${name}.mjs`)
  const bytes = Buffer.from(`${TOOL_MARKER}${shortHash(JSON.stringify([target.targetId, name, code]), 64)}\n${code}`, 'utf8')
  if (stat(file)) {
    const existing = stat(file)
    if (existing.isFile() && existing.nlink === 1 && existing.size === bytes.length && fs.readFileSync(file).equals(bytes)) {
      return { ok: true, action: 'install', kind, name, version: bundle.version, description: bundle.description,
        poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: false, alreadyInstalled: true }
    }
    fail('目标空间已有同名工具，未覆盖 / A tool with this name already exists in target')
  }
  const copies = resolveSpaceLocalToolsDirSafe(target.spaceHome)
  if (copies && stat(path.join(copies, `${name}.mjs`))) fail('目标空间已有同名本地工具副本 / A local tool copy with this name exists in target')
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
  try {
    const readBack = readFileBytes(file, 256 * 1024 + 128)
    check(readBack.equals(bytes), '工具写入校验失败 / Tool write verification failed')
  } catch (err) {
    try { if (readFileBytes(file, 256 * 1024 + 128).equals(bytes)) fs.unlinkSync(file) } catch { /* leave changed files */ }
    throw err
  }
  return { ok: true, action: 'install', kind, name, version: bundle.version, description: bundle.description,
    poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: true }
}

function resolveSpaceLocalToolsDirSafe(spaceHome) {
  try { return realDir(spaceHome, ['local-tools']) } catch { return null }
}

async function removeTool({ registry, mainHome, row, nested, kind, name, targetId }) {
  const meta = poolMeta(mainHome, row, nested, kind, name)
  const target = resolveTarget(registry, mainHome, targetId)
  const dir = realDir(target.spaceHome, ['private-tools'])
  if (!dir) return { ok: true, action: 'remove', kind, name, targetId, ...meta, needsReload: false, removed: false, absent: true }
  const file = path.join(dir, `${name}.mjs`)
  if (!stat(file)) return { ok: true, action: 'remove', kind, name, targetId, ...meta, needsReload: false, removed: false, absent: true }
  const st = stat(file)
  check(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size <= 256 * 1024 + 128, '工具文件含链接或异常 / Linked or invalid tool file')
  check(same(file, fs.realpathSync.native(file)), '工具文件路径被重定向 / Redirected tool file')
  const bytes = fs.readFileSync(file)
  const text = decodeUtf8(bytes)
  check(text !== null, '工具文件不是 UTF-8 / Tool file is not UTF-8')
  const nl = text.indexOf('\n')
  check(nl > 0, '工具归属标记缺失 / Missing tool ownership marker')
  const marker = text.slice(0, nl), code = text.slice(nl + 1)
  const expected = `${TOOL_MARKER}${shortHash(JSON.stringify([target.targetId, name, code]), 64)}`
  check(marker === expected, '工具内容已变化或归属异常，未撤下 / Tool changed or ownership invalid; not removed')
  fs.unlinkSync(file)
  return { ok: true, action: 'remove', kind, name, targetId, ...meta, needsReload: true, removed: true }
}

// ---------------------------------------------------------------- preset

async function snapshotPresetSource(source, name) {
  check(validPresetName(name), '预设名称无效 / Invalid preset name')
  const root = realDir(source.home, ['.agent-presets'])
  let files = null
  if (root) {
    const stems = new Set([name])
    const metaFile = path.join(root, 'presets.json')
    if (stat(metaFile)) {
      try {
        const doc = readJson(metaFile, 4 * 1024 * 1024)
        const list = Array.isArray(doc?.presets) ? doc.presets : (Array.isArray(doc) ? doc : [])
        for (const item of list) {
          if (!object(item) || (item.name !== name && item.id !== name)) continue
          for (const value of [item.id, item.name, item.file, item.filename]) if (validPresetName(value)) stems.add(value)
        }
      } catch { /* metadata is only an alias hint; malformed metadata is ignored here */ }
    }
    const dirMatches = [], fileMatches = new Set()
    for (const stem of stems) {
      const dir = stat(path.join(root, stem))
      if (dir?.isDirectory()) {
        check(!dir.isSymbolicLink(), '预设路径含链接或类型异常 / Unsafe preset path')
        dirMatches.push(stem)
        continue
      }
      for (const cand of [...new Set([stem, `${stem}.yaml`, `${stem}.yml`, `${stem}.json`])]) {
        const file = path.join(root, cand)
        const st = stat(file)
        if (!st) continue
        check(st.isFile() && !st.isSymbolicLink() && st.nlink === 1, '预设文件含链接或类型异常 / Unsafe preset file')
        fileMatches.add(cand)
      }
    }
    check(dirMatches.length + fileMatches.size <= 1, '预设名对应多个文件，请指定完整文件名 / Ambiguous preset files; specify the file name')
    if (dirMatches.length === 1) {
      const stem = dirMatches[0]
      const real = realDir(source.home, ['.agent-presets', stem])
      check(real, '预设目录不存在 / Preset directory missing')
      files = collectTree(real, { ...LIMITS.preset, prefix: `${stem}/`, relCheck: validPresetRel }).files
    } else if (fileMatches.size === 1) {
      const rel = [...fileMatches][0]
      check(validPresetRel(rel), '预设文件名无效 / Invalid preset file name')
      files = new Map([[rel, readFileBytes(path.join(root, rel), 512 * 1024)]])
    }
  }
  if (!files) {
    const studio = await studioPresetFromSource(source, name)
    check(studio, '来源实例未安装该预设 / Preset is not installed in source instance')
    files = studio
  }
  check(files.size > 0 && files.size <= LIMITS.preset.maxFiles, '预设文件清单无效 / Invalid preset files')
  let total = 0
  for (const [rel, bytes] of files) {
    check(validPresetRel(rel), '预设路径无效 / Invalid preset path')
    check(!SECRET_FILE.test(rel), '预设包含疑似凭据文件，已拒绝 / Preset contains a credential-like file')
    const text = decodeUtf8(bytes)
    check(text !== null && !text.includes('\0'), '预设文件须为 UTF-8 文本 / Preset files must be UTF-8 text')
    assertNoSecret(text)
    assertNoHomePath(text, sourceHomes(source))
    total += bytes.length
  }
  check(total <= LIMITS.preset.maxTotalBytes, '预设总大小超限 / Preset too large')
  const digest = sha256(JSON.stringify([...files].sort(([a], [b]) => a < b ? -1 : 1).map(([rel, bytes]) => [rel, sha256(bytes)])))
  return { files, version: `sha256-${digest.slice(0, 12)}`, description: '', digest }
}

async function studioPresetFromSource(source, name) {
  const dir = realDir(source.home, ['studio', 'presets'])
  if (!dir) return null
  const file = path.join(dir, 'library.json')
  if (!stat(file)) return null
  const doc = readJson(file, 4 * 1024 * 1024)
  if (!object(doc) || !Array.isArray(doc.entries)) return null
  const matches = []
  for (const entry of doc.entries) {
    if (!object(entry) || !Array.isArray(entry.versions) || !entry.versions.length) continue
    const last = entry.versions.at(-1)
    if (!object(last)) continue
    if (last.name === name || entry.id === name) matches.push({ entry, last })
  }
  check(matches.length <= 1, '来源有多个同名工作台预设 / Ambiguous studio presets')
  if (!matches.length) return null
  const { last } = matches[0]
  const { recipe: presetRecipe, validName: validPresetKey } = await import('./studio/presets-policy.js')
  const clean = presetRecipe(last)
  const keep = Array.isArray(last.keep) ? last.keep : []
  check(keep.length <= 1024 && keep.every(validPresetKey), '预设工具清单无效 / Invalid preset tool list')
  const payload = JSON.stringify({ schema: 1, kind: 'studio-preset', recipe: clean, keep }, null, 2)
  assertNoSecret(payload)
  assertNoHomePath(payload, sourceHomes(source))
  return new Map([[STUDIO_PRESET_FILE, Buffer.from(payload, 'utf8')]])
}

async function decodeStudioPreset(files) {
  check(files.size === 1 && files.has(STUDIO_PRESET_FILE), '工作台预设快照格式无效 / Invalid studio preset snapshot')
  const text = decodeUtf8(files.get(STUDIO_PRESET_FILE))
  check(text !== null && !text.includes('\0'), '工作台预设快照不是 UTF-8 / Studio preset snapshot is not UTF-8')
  let doc
  try { doc = JSON.parse(text) } catch { fail('工作台预设快照损坏 / Invalid studio preset snapshot') }
  const { recipe: presetRecipe, validName: validPresetKey } = await import('./studio/presets-policy.js')
  check(object(doc) && doc.schema === 1 && doc.kind === 'studio-preset' && Array.isArray(doc.keep) &&
    doc.keep.length <= 1024 && doc.keep.every(validPresetKey), '工作台预设快照损坏 / Invalid studio preset snapshot')
  const clean = presetRecipe(doc.recipe)
  return { recipe: clean, keep: [...new Set(doc.keep)] }
}

function decodePresetBundle(files, name) {
  if (files.has(STUDIO_PRESET_FILE)) return
  check(files.size > 0 && files.size <= LIMITS.preset.maxFiles, '预设快照文件清单无效 / Invalid preset snapshot files')
  let total = 0
  for (const [rel, bytes] of files) {
    check(validPresetRel(rel), '预设路径无效 / Invalid preset path')
    check(!SECRET_FILE.test(rel), '预设包含疑似凭据文件，已拒绝 / Preset contains a credential-like file')
    const text = decodeUtf8(bytes)
    check(text !== null && !text.includes('\0'), '预设文件须为 UTF-8 文本 / Preset files must be UTF-8 text')
    assertNoSecret(text)
    total += bytes.length
  }
  check(total <= LIMITS.preset.maxTotalBytes, '预设总大小超限 / Preset too large')
}

function readLedger(mainHome, targetId) {
  const root = poolRootOf(mainHome)
  const file = path.join(root, 'installed', `${targetId}.json`)
  if (!stat(file)) return { schema: 1, targetId, records: {} }
  const doc = readJson(file, 4 * 1024 * 1024)
  check(object(doc) && doc.schema === 1 && doc.targetId === targetId && object(doc.records), '池安装记录损坏 / Invalid pool installation ledger')
  for (const rec of Object.values(doc.records)) {
    const filesOk = Array.isArray(rec?.files) && rec.files.length > 0 &&
      rec.files.every(f => object(f) && validPresetRel(f.rel) && /^[a-f0-9]{64}$/.test(f.sha256))
    const studioOk = rec?.studio === true && typeof rec.studioId === 'string' && /^wsx-[0-9a-f-]{36}$/.test(rec.studioId) &&
      typeof rec.recipeDigest === 'string' && /^[a-f0-9]{64}$/.test(rec.recipeDigest)
    check(object(rec) && rec.kind === 'preset' && typeof rec.name === 'string' && typeof rec.poolId === 'string' &&
      typeof rec.digest === 'string' && (studioOk || filesOk),
      '池安装记录损坏 / Invalid pool installation ledger')
  }
  return doc
}

function writeLedger(mainHome, targetId, doc) {
  const root = poolRootOf(mainHome)
  const installed = assertRealDir(root, ['installed'], true)
  const file = path.join(installed, `${targetId}.json`)
  const st = stat(file)
  if (st) check(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && same(file, fs.realpathSync.native(file)),
    '池安装记录路径异常 / Unsafe installation ledger')
  writeJsonAtomic(file, doc)
}

function ensureRealDir(root, parts) { return assertRealDir(root, parts, true) }

function pruneEmptyDirs(dirs, stopAt) {
  for (const dir of [...new Set(dirs)].sort((a, b) => b.length - a.length)) {
    let current = dir
    while (current !== stopAt && !path.relative(stopAt, current).startsWith('..')) {
      try { fs.rmdirSync(current) } catch { break }
      current = path.dirname(current)
    }
  }
}

async function installPreset({ registry, mainHome, row, nested, kind, name, targetId }) {
  const { poolId, entry, bundle, files } = findPoolEntry(mainHome, row, nested, kind, name)
  decodePresetBundle(files, name)
  const target = resolveTarget(registry, mainHome, targetId)
  const g = await import('./generator.js')
  const rootPath = poolRootOf(mainHome)
  if (files.has(STUDIO_PRESET_FILE)) {
    const { recipe: clean, keep } = await decodeStudioPreset(files)
    const { recipe: presetRecipe } = await import('./studio/presets-policy.js')
    const { mutateRoleFile, readRoleFile } = await import('./role-library.js')
    const recipeDigest = sha256(JSON.stringify([clean, keep]))
    const libDir = ensureRealDir(target.spaceHome, ['studio', 'presets'])
    const libFile = path.join(libDir, 'library.json')
    const blank = () => ({ schema: 1, revision: 0, entries: [], proposals: [] })
    return withPoolLock(rootPath, () => g.withSettingLock(target.spaceHome, () => {
      const ledger = readLedger(mainHome, targetId)
      const key = `preset:${name}`
      const prior = ledger.records[key]
      if (prior) {
        if (prior.studio && prior.poolId === poolId && prior.recipeDigest === recipeDigest) {
          try {
            const doc = readRoleFile(libFile, blank())
            const existingEntry = Array.isArray(doc.entries) ? doc.entries.find(e => e?.id === prior.studioId) : null
            const last = existingEntry?.versions?.at(-1)
            if (last && sha256(JSON.stringify([presetRecipe(last), Array.isArray(last.keep) ? last.keep : []])) === recipeDigest) {
              return { ok: true, action: 'install', kind, name, version: bundle.version, description: bundle.description,
                poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: false, alreadyInstalled: true }
            }
          } catch { /* fall through to conflict */ }
        }
        fail('目标实例已安装同名预设 / A preset with this name is already installed in target')
      }
      const id = `wsx-${randomUUID()}`
      mutateRoleFile(libFile, blank(), doc => {
        check(Array.isArray(doc.entries) && Array.isArray(doc.proposals) && Number.isSafeInteger(doc.revision),
          '工作台预设库损坏 / Invalid studio preset library')
        check(Array.isArray(doc.entries) && doc.entries.length < 64, '预设数量已达上限 / Preset limit reached')
        check(!doc.entries.some(e => e?.id === id || (Array.isArray(e?.versions) && e.versions.at(-1)?.name === name)),
          '目标实例已有同名预设 / A preset with this name already exists')
        doc.entries.push({ id, versions: [{ ...clean, keep, version: 1, at: Date.now() }] })
        doc.revision++
      })
      try {
        ledger.records[key] = { kind: 'preset', name, poolId, snapshotId: entry.snapshotId, digest: entry.digest, version: bundle.version,
          studio: true, studioId: id, recipeDigest, files: [], installedAt: new Date().toISOString() }
        writeLedger(mainHome, targetId, ledger)
      } catch (err) {
        try { mutateRoleFile(libFile, blank(), doc => { doc.entries = doc.entries.filter(e => e?.id !== id); doc.revision++ }) } catch { /* report original */ }
        throw err
      }
      return { ok: true, action: 'install', kind, name, version: bundle.version, description: bundle.description,
        poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: true }
    }))
  }
  const entries = [...files.entries()].map(([rel, buf]) => ({ rel, buf, sha256: sha256(buf) }))
  return withPoolLock(rootPath, () => g.withSettingLock(target.spaceHome, () => {
    const ledger = readLedger(mainHome, targetId)
    const key = `preset:${name}`
    const prior = ledger.records[key]
    const root = path.join(target.spaceHome, '.agent-presets')
    if (prior) {
      const matches = prior.poolId === poolId && prior.digest === entry.digest && prior.files.length === entries.length &&
        entries.every(({ rel, sha256: sha }) => prior.files.some(f => f.rel === rel && f.sha256 === sha)) &&
        entries.every(({ rel, sha256: sha }) => {
          try {
            const dest = path.join(root, ...rel.split('/'))
            return stat(dest)?.isFile() && !stat(dest).isSymbolicLink() && sha256(readFileBytes(dest, 512 * 1024)) === sha
          } catch { return false }
        })
      if (matches) return { ok: true, action: 'install', kind, name, version: bundle.version, description: bundle.description,
        poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: false, alreadyInstalled: true }
      fail('目标实例已安装同名预设 / A preset with this name is already installed in target')
    }
    const realRoot = ensureRealDir(target.spaceHome, ['.agent-presets'])
    for (const { rel } of entries) {
      const parts = rel.split('/')
      const dest = path.join(realRoot, ...parts)
      check(!stat(dest), '预设文件已存在，未覆盖 / Preset file exists; not overwritten')
      const parent = parts.slice(0, -1)
      if (parent.length) ensureRealDir(target.spaceHome, ['.agent-presets', ...parent])
    }
    const changes = entries.map(({ rel, buf }) => ({ file: path.join(realRoot, ...rel.split('/')), before: null, after: buf }))
    g.commitSettingFiles(target.spaceHome, changes)
    try {
      ledger.records[key] = { kind: 'preset', name, poolId, snapshotId: entry.snapshotId, digest: entry.digest, version: bundle.version,
        files: entries.map(({ rel, sha256: sha }) => ({ rel, sha256: sha })), installedAt: new Date().toISOString() }
      writeLedger(mainHome, targetId, ledger)
    } catch (err) {
      try { g.commitSettingFiles(target.spaceHome, changes.slice().reverse().map(({ file, after }) => ({ file, before: after, after: null }))) } catch { /* report original */ }
      throw err
    }
    return { ok: true, action: 'install', kind, name, version: bundle.version, description: bundle.description,
      poolId, snapshotId: entry.snapshotId, digest: entry.digest, targetId, needsReload: true }
  }))
}

async function removePreset({ registry, mainHome, row, nested, kind, name, targetId }) {
  const target = resolveTarget(registry, mainHome, targetId)
  const g = await import('./generator.js')
  const { recipe: presetRecipe } = await import('./studio/presets-policy.js')
  const { mutateRoleFile } = await import('./role-library.js')
  const rootPath = poolRootOf(mainHome)
  if (!rootPath) return { ok: true, action: 'remove', kind, name, targetId, needsReload: false, removed: false, absent: true }
  return withPoolLock(rootPath, () => g.withSettingLock(target.spaceHome, () => {
    const ledger = readLedger(mainHome, targetId)
    const key = `preset:${name}`
    const rec = ledger.records[key]
    if (!rec) return { ok: true, action: 'remove', kind, name, targetId, needsReload: false, removed: false, absent: true }
    if (rec.studio) {
      const libDir = realDir(target.spaceHome, ['studio', 'presets'])
      check(libDir, '工作台预设目录不存在 / Studio preset directory missing')
      const libFile = path.join(libDir, 'library.json')
      const blank = () => ({ schema: 1, revision: 0, entries: [], proposals: [] })
      let saved = null
      mutateRoleFile(libFile, blank(), doc => {
        check(Array.isArray(doc.entries), '工作台预设库损坏 / Invalid studio preset library')
        const idx = doc.entries.findIndex(e => e?.id === rec.studioId)
        check(idx >= 0, '工作台预设不存在，未撤下 / Studio preset not found')
        const last = doc.entries[idx].versions?.at(-1)
        let current = null
        try { current = sha256(JSON.stringify([presetRecipe(last), Array.isArray(last.keep) ? last.keep : []])) } catch { current = null }
        check(current === rec.recipeDigest, '工作台预设已变化，未撤下 / Studio preset changed; not removed')
        saved = JSON.parse(JSON.stringify(doc.entries))
        doc.entries.splice(idx, 1)
        doc.revision++
      })
      try {
        delete ledger.records[key]
        writeLedger(mainHome, targetId, ledger)
      } catch (err) {
        try { mutateRoleFile(libFile, blank(), doc => { doc.entries = saved; doc.revision++ }) } catch { /* report original */ }
        throw err
      }
      return { ok: true, action: 'remove', kind, name, targetId, needsReload: true, removed: true,
        poolId: rec.poolId, snapshotId: rec.snapshotId, digest: rec.digest }
    }
    const root = path.join(target.spaceHome, '.agent-presets')
    const realRoot = realDir(target.spaceHome, ['.agent-presets'])
    check(realRoot, '预设目录不存在 / Preset directory missing')
    const checkFiles = () => {
      for (const f of rec.files) {
        const dest = path.join(realRoot, ...f.rel.split('/'))
        const st = stat(dest)
        check(st?.isFile() && !st.isSymbolicLink() && st.nlink === 1 && same(dest, fs.realpathSync.native(dest)),
          '预设文件已变化，未撤下 / Preset changed; not removed')
        check(sha256(readFileBytes(dest, 512 * 1024)) === f.sha256, '预设文件已变化，未撤下 / Preset changed; not removed')
      }
      const topDirs = [...new Set(rec.files.filter(f => f.rel.includes('/')).map(f => f.rel.split('/')[0]))]
      for (const dirName of topDirs) {
        const dir = path.join(realRoot, dirName)
        const collected = collectTree(dir, { ...LIMITS.preset, prefix: `${dirName}/`, relCheck: validPresetRel })
        const recorded = new Set(rec.files.map(f => f.rel))
        check(collected.files.size === [...collected.files.keys()].filter(k => recorded.has(k)).length,
          '预设目录含额外文件，未撤下 / Preset directory has extra files; not removed')
      }
    }
    checkFiles()
    const saved = []
    try {
      for (const f of rec.files) {
        const dest = path.join(realRoot, ...f.rel.split('/'))
        saved.push({ dest, bytes: readFileBytes(dest, 512 * 1024) })
      }
      for (const f of rec.files) fs.unlinkSync(path.join(realRoot, ...f.rel.split('/')))
      const parentDirs = rec.files.map(f => {
        const parts = f.rel.split('/')
        return parts.length > 1 ? path.join(realRoot, ...parts.slice(0, -1)) : null
      }).filter(Boolean)
      pruneEmptyDirs(parentDirs, realRoot)
      delete ledger.records[key]
      writeLedger(mainHome, targetId, ledger)
    } catch (err) {
      for (const { dest, bytes } of saved) {
        try {
          if (!stat(dest)) {
            fs.mkdirSync(path.dirname(dest), { recursive: true })
            fs.writeFileSync(dest, bytes, { flag: 'wx' })
          }
        } catch { /* best effort restore */ }
      }
      throw err
    }
    return { ok: true, action: 'remove', kind, name, targetId, needsReload: true, removed: true,
      poolId: rec.poolId, snapshotId: rec.snapshotId, digest: rec.digest }
  }))
}

// ---------------------------------------------------------------- public API

/**
 * Snapshot an installed local asset into the pool, or materialize / withdraw an
 * independent copy in a workspace instance.
 *
 * input = {registry, mainHome, installAnchor, row, targetId, action}
 * action: 'snapshot' | 'install' | 'remove'
 * row for snapshot: {kind, name, sourceId: 'main' | workspaceId}
 * row for install/remove: pool row {id: 'pool:<kind>:<encoded name>', kind, name}
 * Returns a plain JSON-safe result; throws CenterAssetError (or a sanitized
 * installer error) on refusal. targetId is ignored for snapshot.
 */
export async function materializeAsset(input = {}) {
  let mainHome
  try {
    check(object(input), '请求无效 / Invalid request')
    const { registry, installAnchor, row, targetId, action } = input
    mainHome = realMainHome(input.mainHome)
    const { kind, name, nested } = describeRow(row)
    if (action === 'snapshot') {
      const sourceId = row.sourceId ?? nested.sourceId ?? row.source ?? nested.source ?? 'main'
      const source = resolveSource(registry, mainHome, sourceId)
      let data
      if (kind === 'plugin') data = snapshotPluginSource(source, name)
      else if (kind === 'skill') data = snapshotSkillSource(source, name)
      else if (kind === 'tool') data = snapshotToolSource(source, name)
      else data = await snapshotPresetSource(source, name)
      return writeSnapshot({ mainHome, kind, name, sourceId, version: data.version, description: data.description || '', files: data.files })
    }
    if (action === 'install') {
      if (kind === 'plugin') return await installPlugin({ registry, mainHome, installAnchor, row, nested, kind, name, targetId })
      if (kind === 'skill') return await installSkill({ registry, mainHome, row, nested, kind, name, targetId })
      if (kind === 'tool') return await installTool({ registry, mainHome, row, nested, kind, name, targetId })
      return await installPreset({ registry, mainHome, row, nested, kind, name, targetId })
    }
    if (action === 'remove') {
      if (kind === 'plugin') return await removePlugin({ registry, mainHome, installAnchor, row, nested, kind, name, targetId })
      if (kind === 'skill') return await removeSkill({ registry, mainHome, row, nested, kind, name, targetId })
      if (kind === 'tool') return await removeTool({ registry, mainHome, row, nested, kind, name, targetId })
      return await removePreset({ registry, mainHome, row, nested, kind, name, targetId })
    }
    fail('不支持的操作，仅支持 snapshot/install/remove / Unsupported action; use snapshot, install or remove')
  } catch (err) {
    throw cleanError(err, mainHome)
  }
}

export function writeDirectPoolSnapshot({ mainHome, kind, name, version = '', description = '', files }) {
  try {
    const resolvedMain = realMainHome(mainHome)
    check(KINDS.has(kind), '不支持的快照资源类型 / Unsupported snapshot kind')
    check(typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 214, '资源名称无效 / Invalid resource name')
    const map = files instanceof Map
      ? new Map([...files.entries()].map(([k, v]) => [k, Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8')]))
      : new Map(Object.entries(files || {}).map(([k, v]) => [k, Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8')]))
    check(map.size > 0 && map.size <= LIMITS[kind].maxFiles, '快照文件清单无效或超限 / Invalid or oversized snapshot files')
    let total = 0
    for (const [rel, buf] of map) {
      check(!SECRET_FILE.test(rel), '包含疑似凭据文件，已拒绝 / Credential-like file refused')
      check(buf.length <= LIMITS[kind].maxFileBytes, '单文件超过限制 / File too large')
      total += buf.length
      const txt = decodeUtf8(buf)
      if (txt !== null) assertNoSecret(txt)
      else assertNoSecretBytes(buf)
    }
    check(total <= LIMITS[kind].maxTotalBytes, '资源总大小超限 / Total size exceeds limit')
    if (kind === 'skill') {
      const decoded = decodeSkillBundle(map, name)
      const ver = version || `sha256-${decoded.digest.slice(0, 12)}`
      const desc = sanitizeDescription(description || decoded.description)
      return writeSnapshot({ mainHome: resolvedMain, kind, name, sourceId: 'pool', version: ver, description: desc, files: map })
    }
    if (kind === 'tool') {
      check(validToolName(name), '工具名须以 spacejs_ 和小写字母开头 / Tool name must start with spacejs_')
      const { digest } = decodeToolBundle(map, name)
      const ver = version || `sha256-${digest.slice(0, 12)}`
      return writeSnapshot({ mainHome: resolvedMain, kind, name, sourceId: 'pool', version: ver, description: sanitizeDescription(description), files: map })
    }
    if (kind === 'preset') {
      check(validPresetName(name), '预设名称无效 / Invalid preset name')
      decodePresetBundle(map, name)
      const digest = sha256(JSON.stringify([...map].sort(([a], [b]) => a < b ? -1 : 1).map(([rel, bytes]) => [rel, sha256(bytes)])))
      const ver = version || `sha256-${digest.slice(0, 12)}`
      return writeSnapshot({ mainHome: resolvedMain, kind, name, sourceId: 'pool', version: ver, description: sanitizeDescription(description), files: map })
    }
    fail('插件包请通过池版本仓库存储 / Plugin packages are stored in the pool version store')
  } catch (err) {
    throw cleanError(err, mainHome)
  }
}

export default { materializeAsset, writeDirectPoolSnapshot }
