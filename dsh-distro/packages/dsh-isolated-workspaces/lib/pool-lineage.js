/**
 * 公共资源池规范血统指纹（Canonical Lineage Fingerprint）与本地禁区路径防护。
 *
 * 用于客观区分「同源覆盖升级（同一资源的新版本）」与「同名异物（不同来源/不同包碰撞）」，
 * 并拦截对敏感本机目录（主端档案、隐身空间、~/.ssh、系统目录等）的本地导入或开发联接。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { resolveMainProfileDir } from './paths.js'

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const sha256 = data => createHash('sha256').update(data).digest('hex')

function cleanStr(value, max = 320) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max)
}

function normalizeRegistryHost(registry) {
  if (typeof registry !== 'string' || !registry.trim()) return 'registry.npmjs.org'
  try {
    return new URL(registry).hostname.toLowerCase()
  } catch {
    return cleanStr(registry, 120).toLowerCase() || 'registry.npmjs.org'
  }
}

function normalizeRepo(repo) {
  if (typeof repo !== 'string' || !repo.trim()) return ''
  const m = /(?:github\.com[:/])?([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}?)(?:\.git)?(?:\/|#|$)/i.exec(repo.trim())
  return m ? m[1].toLowerCase() : ''
}

function normalizeRelPath(rel) {
  if (typeof rel !== 'string') return ''
  return rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/')
}

function normalizeHttpEndpoint(rawUrl) {
  const u = new URL(String(rawUrl || '').trim())
  const pathname = u.pathname.replace(/\/+$/, '') || '/'
  return `${u.origin.toLowerCase()}${pathname}`
}

function normalizeLocalPathKey(targetPath) {
  const resolved = path.resolve(String(targetPath || ''))
  let real = resolved
  try { real = fs.realpathSync.native(resolved) } catch {}
  const normalized = real.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function lineageForNpm({ registry, packageName, kind, transport = '', repository = '' }) {
  const pkg = cleanStr(packageName, 214).toLowerCase()
  const k = cleanStr(kind, 32).toLowerCase()
  const tr = cleanStr(transport, 32).toLowerCase()
  const host = normalizeRegistryHost(registry)
  const repo = normalizeRepo(repository)
  return {
    scheme: 'npm',
    key: `npm:${pkg}:${k}:${tr || 'pkg'}`,
    detail: {
      registryHost: host,
      packageName: pkg,
      kind: k,
      ...(tr ? { transport: tr } : {}),
      ...(repo ? { repository: repo } : {}),
    },
  }
}

export function lineageForHttp({ url, kind = 'mcp' }) {
  const endpoint = normalizeHttpEndpoint(url)
  return {
    scheme: 'http',
    key: `http:${cleanStr(kind, 32)}:${endpoint}`,
    detail: { endpoint, kind: cleanStr(kind, 32) },
  }
}

export function lineageForCommand({ command, args = [], kind = 'mcp' }) {
  const rawCmd = cleanStr(command, 260)
  const cmdBase = path.basename(rawCmd).toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '')
  const entryArg = Array.isArray(args)
    ? cleanStr(args.find(a => typeof a === 'string' && a.trim() && !a.trim().startsWith('-')) || '', 260)
    : ''
  const entryNorm = entryArg ? entryArg.replace(/\\/g, '/').toLowerCase() : ''
  return {
    scheme: 'command',
    key: `cmd:${cleanStr(kind, 32)}:${cmdBase}|${entryNorm}`,
    detail: { command: cmdBase, ...(entryNorm ? { entry: entryNorm } : {}) },
  }
}

export function lineageForGithub({ source, path: repoPath = '', kind }) {
  const repo = normalizeRepo(source) || cleanStr(source, 160).toLowerCase()
  const rel = normalizeRelPath(repoPath)
  const k = cleanStr(kind, 32).toLowerCase()
  return {
    scheme: 'github',
    key: `github:${k}:${repo}:${rel}`,
    detail: { repository: repo, path: rel, kind: k },
  }
}

export function lineageForLocalPlugin({ packageName, patchIds = [], mode = 'copy' }) {
  const pkg = cleanStr(packageName, 214).toLowerCase()
  const sortedIds = [...new Set((Array.isArray(patchIds) ? patchIds : []).map(x => cleanStr(x, 120)).filter(Boolean))].sort()
  return {
    scheme: 'local-plugin',
    key: `local-plugin:${pkg}|${sortedIds.join(',')}`,
    detail: { packageName: pkg, patchIds: sortedIds, mode: mode === 'devLink' ? 'devLink' : 'copy' },
  }
}

export function lineageForLocalAsset({ kind, sourcePath = '', name = '', paste = false, mode = 'copy' }) {
  const k = cleanStr(kind, 32).toLowerCase()
  if (paste || !sourcePath) {
    return {
      scheme: 'paste',
      key: `paste:${k}:${cleanStr(name, 200).toLowerCase()}`,
      detail: { kind: k, paste: true },
    }
  }
  const pathHash = sha256(normalizeLocalPathKey(sourcePath)).slice(0, 24)
  return {
    scheme: 'local-asset',
    key: `local-asset:${k}:${pathHash}`,
    detail: { kind: k, sourcePathDigest: pathHash, mode: mode === 'devLink' ? 'devLink' : 'copy' },
  }
}

export function lineageForPrompt({ name, text = '' }) {
  const norm = String(text || '').replace(/\r\n?/g, '\n')
  return {
    scheme: 'prompt',
    key: `prompt:${cleanStr(name, 200)}`,
    detail: { contentHash: sha256(norm) },
  }
}

export function lineageFromPoolEntry(entry) {
  if (!plain(entry)) return null
  if (plain(entry.lineage) && typeof entry.lineage.scheme === 'string' && typeof entry.lineage.key === 'string') {
    return entry.lineage
  }
  const payload = plain(entry.payload) ? entry.payload : {}
  if (entry.kind === 'mcp') {
    if (plain(payload.poolPackage) && typeof payload.poolPackage.packageName === 'string') {
      return lineageForNpm({
        registry: payload.sourceMeta?.registry,
        packageName: payload.poolPackage.packageName,
        kind: 'mcp',
        transport: payload.poolPackage.transport || 'stdio',
        repository: payload.sourceMeta?.repository,
      })
    }
    const cfg = payload.mcpConfig || payload.serverConfig || payload.config || null
    if (plain(cfg)) {
      if (typeof cfg.url === 'string' && cfg.url) {
        try { return lineageForHttp({ url: cfg.url, kind: 'mcp' }) } catch {}
      }
      if (typeof cfg.command === 'string' && cfg.command) {
        return lineageForCommand({ command: cfg.command, args: cfg.args, kind: 'mcp' })
      }
    }
  }
  if (entry.kind === 'plugin' && plain(payload.poolPackage) && typeof payload.poolPackage.packageName === 'string') {
    return lineageForNpm({
      registry: payload.sourceMeta?.registry,
      packageName: payload.poolPackage.packageName,
      kind: 'plugin',
      transport: '',
      repository: payload.sourceMeta?.repository,
    })
  }
  if (entry.kind === 'prompt') {
    return lineageForPrompt({ name: entry.name, text: payload.prompt?.text || '' })
  }
  if (entry.originSourceId) {
    return {
      scheme: 'space-origin',
      key: `space-origin:${entry.originSourceId}:${entry.kind}:${String(entry.name || '').toLowerCase()}`,
      detail: { originSourceId: entry.originSourceId, kind: entry.kind, name: entry.name },
    }
  }
  return {
    scheme: 'legacy',
    key: `legacy:${entry.kind}:${String(entry.name || '').toLowerCase()}`,
    detail: { kind: entry.kind, name: entry.name },
  }
}

export function sanitizeLineage(raw) {
  if (!plain(raw) || typeof raw.scheme !== 'string' || typeof raw.key !== 'string') return null
  const scheme = cleanStr(raw.scheme, 40)
  const key = cleanStr(raw.key, 512)
  if (!scheme || !key) return null
  const detail = plain(raw.detail) ? JSON.parse(JSON.stringify(raw.detail)) : {}
  return { scheme, key, detail }
}

/**
 * 对比已有池条目与新装资源的规范血统：
 * - 无已有条目：match=true, relation='new'
 * - 提示词：始终走 prompt-diff（人工核对正文差异）
 * - npm 插件与本地同包名插件：若 packageName 完全一致且补丁兼容，视为可识别同源
 * - 其他情况严格比对 `scheme + key`；不同则判定为 `conflict`（同名异物）
 */
export function compareLineage(existingEntry, incomingLineage) {
  if (!existingEntry) {
    return { match: true, relation: 'new', existing: null, incoming: sanitizeLineage(incomingLineage) }
  }
  const existing = lineageFromPoolEntry(existingEntry)
  const incoming = sanitizeLineage(incomingLineage)
  if (!incoming) {
    return { match: false, relation: 'conflict', existing, incoming: null }
  }
  if (existingEntry.kind === 'prompt' && incoming.scheme === 'prompt') {
    return {
      match: true,
      relation: 'prompt-diff',
      sameContent: existing?.detail?.contentHash === incoming?.detail?.contentHash,
      existing,
      incoming,
    }
  }
  if (existing && existing.key === incoming.key) {
    return { match: true, relation: 'same-origin', existing, incoming }
  }
  // 空间发布的插件快照转池托管：若原为插件且包名完全一致，允许同源接管
  if (existingEntry.kind === 'plugin' && existing?.scheme === 'space-origin') {
    const incomingPkg = incoming.detail?.packageName || ''
    if (incomingPkg && incomingPkg === String(existingEntry.name || '').toLowerCase()) {
      return { match: true, relation: 'takeover-same-origin', existing, incoming }
    }
  }
  // npm 插件与本地同包名插件（均带 packageName）在 scheme 跨轨时属于不同来源轨，
  // 判定为冲突并展示双方血统对比，避免把官方 npm 包静默换成非预期本地改包或反之。
  return {
    match: false,
    relation: 'conflict',
    existing,
    incoming,
  }
}

export function describeLineage(lineage) {
  if (!plain(lineage)) return '未知来源 / Unknown source'
  const d = plain(lineage.detail) ? lineage.detail : {}
  switch (lineage.scheme) {
    case 'npm': return `npm:${d.packageName || ''}${d.transport ? ` (${d.transport})` : ''}`
    case 'http': return `HTTP:${d.endpoint || ''}`
    case 'command': return `CMD:${d.command || ''}${d.entry ? ` ${d.entry}` : ''}`
    case 'github': return `GitHub:${d.repository || ''}${d.path ? `/${d.path}` : ''}`
    case 'local-plugin': return `本地插件:${d.packageName || ''} (${d.mode === 'devLink' ? 'devLink' : 'copy'})`
    case 'local-asset': return `本地导入:${d.kind || ''} (${d.mode === 'devLink' ? 'devLink' : 'copy'})`
    case 'paste': return `手动粘贴:${d.kind || ''}`
    case 'prompt': return `提示词`
    case 'space-origin': return `空间发布来源:${d.originSourceId || ''}`
    default: return `${lineage.scheme}:${lineage.key || ''}`
  }
}

function isInside(target, base) {
  if (!base) return false
  const rel = path.relative(base, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * 校验本地导入 / devLink 路径是否命中敏感禁区。
 * 返回 `{ forbidden: boolean, reason?: string }`。
 */
export function checkLocalImportPathBoundary(targetPath, { mainHome = '', hiddenSpaceIds = [] } = {}) {
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
    return { forbidden: true, reason: '路径无效 / Invalid local path' }
  }
  if (!path.isAbsolute(targetPath)) {
    return { forbidden: true, reason: '请提供本机绝对路径 / Provide an absolute local path' }
  }
  let real
  try {
    real = fs.realpathSync.native(path.resolve(targetPath))
  } catch {
    return { forbidden: true, reason: '目标路径不存在或不可访问 / Path does not exist or is inaccessible' }
  }
  const cmp = p => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p))
  const realCmp = cmp(real)

  // 禁止根目录本身
  if (realCmp === cmp(path.parse(real).root)) {
    return { forbidden: true, reason: '禁止导入磁盘根目录 / Disk root directory is forbidden' }
  }

  // 用户敏感凭据目录
  const home = os.homedir()
  if (home) {
    for (const sensitive of ['.ssh', '.aws', '.gnupg', '.kube', '.azure', '.docker']) {
      if (isInside(realCmp, cmp(path.join(home, sensitive)))) {
        return { forbidden: true, reason: `禁止访问敏感系统凭据目录 (${sensitive}) / Sensitive credential directory is forbidden` }
      }
    }
  }

  // 系统目录
  if (process.platform === 'win32') {
    const sysDirs = [
      process.env.SystemRoot || 'C:\\Windows',
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.ProgramData,
    ].filter(Boolean)
    for (const dir of sysDirs) {
      if (isInside(realCmp, cmp(dir))) {
        return { forbidden: true, reason: '禁止导入系统受保护目录 / System protected directory is forbidden' }
      }
    }
  } else {
    for (const dir of ['/etc', '/var', '/proc', '/sys', '/dev', '/root', '/System', '/Library']) {
      if (isInside(realCmp, cmp(dir))) {
        return { forbidden: true, reason: '禁止导入系统受保护目录 / System protected directory is forbidden' }
      }
    }
  }

  // DSH 主端敏感档案、资源池自身目录、隐身空间目录
  if (mainHome && path.isAbsolute(mainHome)) {
    let realMain = path.resolve(mainHome)
    try { realMain = fs.realpathSync.native(realMain) } catch {}
    const desktopProfile = cmp(resolveMainProfileDir(realMain))
    if (isInside(realCmp, desktopProfile)) {
      return { forbidden: true, reason: '禁止从主界面档案目录直接导入 / Importing from desktop profile is forbidden' }
    }
    const poolDir = cmp(path.join(realMain, 'plugin-data', 'dsh-isolated-workspaces', 'resource-pool'))
    if (isInside(realCmp, poolDir)) {
      return { forbidden: true, reason: '禁止从资源池内部目录循环导入 / Circular import from resource pool is forbidden' }
    }
    const credsFile = cmp(path.join(realMain, '.credentials.yaml'))
    if (realCmp === credsFile) {
      return { forbidden: true, reason: '禁止导入凭据文件 / Credential file is forbidden' }
    }
    for (const sid of Array.isArray(hiddenSpaceIds) ? hiddenSpaceIds : []) {
      if (typeof sid !== 'string' || !sid) continue
      const hiddenDir = cmp(path.join(realMain, 'workspaces', sid))
      if (isInside(realCmp, hiddenDir)) {
        return { forbidden: true, reason: '禁止从隐身空间目录导入 / Importing from a hidden workspace is forbidden' }
      }
    }
  }

  return { forbidden: false, realPath: real }
}
