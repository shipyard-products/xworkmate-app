import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  CLOUD_WEB_EDITION_MODE,
  assertPathWithinTenant,
  resolveTenantWorkspacePolicy,
} from './tenant-workspace.js'

export const MAX_SYNC_FILE_BYTES = 4 * 1024 * 1024 // 4 MiB
export const MAX_SYNC_WORKSPACE_BYTES = 50 * 1024 * 1024 // 50 MiB

const HARD_DENY_SEGMENTS = new Set([
  'node_modules',
  '.ds_store',
  '.vault-token',
  '.google-aistudio',
  '.guance-gfeature-token',
  'id_rsa',
  'id_ed25519',
])

const HARD_DENY_RELATIVE_PATHS = new Set([
  '.git/config',
])

function getSvcPlusAccountService(ctx) {
  if (!ctx || typeof ctx !== 'object') return null
  try {
    return typeof ctx.get === 'function' ? ctx.get('svcplusAccount') : ctx.svcplusAccount || null
  } catch {
    return null
  }
}

function assertCloudSyncService(ctx) {
  const svc = getSvcPlusAccountService(ctx)
  if (!svc || typeof svc.invokeCloudSync !== 'function') {
    throw new Error('svcplusAccount cloud sync service is unavailable')
  }
  if (typeof svc.getCloudSyncStatus === 'function') {
    const status = svc.getCloudSyncStatus()
    if (!status || status.enabled !== true) {
      throw new Error('bridge_disconnected: sign in via accounts.svc.plus to sync workspaces')
    }
  }
  return svc
}

export function sanitizeWorkspaceId(raw) {
  const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('invalid workspaceId')
  }
  return cleaned
}

export function assertSafeRelativeSyncPath(rawRelPath) {
  if (typeof rawRelPath !== 'string' || !rawRelPath.trim()) {
    throw new Error('invalid relative sync path')
  }
  const normalized = rawRelPath.replace(/\\/g, '/').trim()
  if (normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized) || normalized.includes('\0')) {
    throw new Error(`unsafe absolute sync path blocked: ${rawRelPath}`)
  }
  const segments = normalized.split('/').filter((s) => s.length > 0)
  if (segments.length === 0) {
    throw new Error(`invalid relative sync path: ${rawRelPath}`)
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new Error(`path traversal blocked in sync path: ${rawRelPath}`)
    }
  }
  return segments.join('/')
}

export function isHardDeniedSyncPath(relPath) {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const lower = normalized.toLowerCase()
  if (HARD_DENY_RELATIVE_PATHS.has(lower)) return true
  const segments = lower.split('/').filter(Boolean)
  for (const seg of segments) {
    if (HARD_DENY_SEGMENTS.has(seg)) return true
    if (seg === '.env' || seg.startsWith('.env.')) return true
    if (seg.endsWith('.pem') || seg.endsWith('.key')) return true
  }
  // Never sync raw .git internals except non-secret top-level files if ever needed;
  // skip .git directory completely to prevent credential/object bloat.
  if (segments[0] === '.git') return true
  return false
}

function escapeRegex(str) {
  return str.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

function compileGitignoreRules(content) {
  const rules = []
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const negated = line.startsWith('!')
    const patternBody = negated ? line.slice(1).trim() : line
    if (!patternBody) continue
    const dirOnly = patternBody.endsWith('/')
    const clean = patternBody.replace(/^\/+/, '').replace(/\/+$/, '')
    const anchored = patternBody.startsWith('/') || clean.includes('/')
    const regexStr = escapeRegex(clean)
      .replace(/\\\*\\\*/g, '.*')
      .replace(/\\\*/g, '[^/]*')
      .replace(/\\\?/g, '[^/]')
    const regex = anchored
      ? new RegExp(`^${regexStr}(?:/.*)?$`)
      : new RegExp(`(?:^|/)${regexStr}(?:/.*)?$`)
    rules.push({ negated, dirOnly, regex })
  }
  return rules
}

function isGitignored(relPath, isDirectory, rules) {
  let ignored = false
  for (const rule of rules) {
    if (rule.dirOnly && !isDirectory) {
      // Directory pattern also ignores descendants inside that directory.
      if (rule.regex.test(relPath)) {
        ignored = !rule.negated
      }
      continue
    }
    if (rule.regex.test(relPath)) {
      ignored = !rule.negated
    }
  }
  return ignored
}

export function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

/**
 * Scans a local workspace directory respecting `.gitignore`, hard secret deny lists,
 * symlink escape guards, and per-file (4 MiB) / workspace (50 MiB) size caps.
 */
export async function scanWorkspaceForSync(localDir, options = {}) {
  const maxFileBytes = options.maxFileBytes ?? MAX_SYNC_FILE_BYTES
  const maxTotalBytes = options.maxTotalBytes ?? MAX_SYNC_WORKSPACE_BYTES
  const rootAbs = await realpath(path.resolve(localDir))

  const gitignorePath = path.join(rootAbs, '.gitignore')
  const gitignoreRules = existsSync(gitignorePath)
    ? compileGitignoreRules(await readFile(gitignorePath, 'utf8'))
    : []

  const files = []
  const skipped = []
  let totalBytes = 0

  async function walk(currentDir, relPrefix) {
    const entries = await readdir(currentDir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      const fullPath = path.join(currentDir, entry.name)

      if (isHardDeniedSyncPath(relPath)) {
        skipped.push({ path: relPath, reason: 'denied-secret-or-ignored' })
        continue
      }

      const stat = await lstat(fullPath)
      if (stat.isSymbolicLink()) {
        skipped.push({ path: relPath, reason: 'symlink-skipped' })
        continue
      }

      const isDir = stat.isDirectory()
      if (isGitignored(relPath, isDir, gitignoreRules)) {
        skipped.push({ path: relPath, reason: 'gitignore' })
        continue
      }

      if (isDir) {
        await walk(fullPath, relPath)
        continue
      }

      if (!stat.isFile()) continue
      if (stat.size > maxFileBytes) {
        skipped.push({ path: relPath, reason: 'exceeds-max-file-bytes', size: stat.size })
        continue
      }
      if (totalBytes + stat.size > maxTotalBytes) {
        skipped.push({ path: relPath, reason: 'exceeds-workspace-quota', size: stat.size })
        continue
      }

      const content = await readFile(fullPath)
      totalBytes += content.byteLength
      files.push({
        path: relPath,
        size: content.byteLength,
        sha256: sha256Buffer(content),
        mtimeMs: Math.floor(stat.mtimeMs),
      })
    }
  }

  await walk(rootAbs, '')
  return { rootAbs, files, skipped, totalBytes }
}

function resolveTargetWorkspaceDir(policy, localDir) {
  if (policy.mode === CLOUD_WEB_EDITION_MODE) {
    if (!policy.enforcedTenantRoot) {
      throw new Error('tenant workspace root is not initialized on cloud-web')
    }
    return assertPathWithinTenant(policy.enforcedTenantRoot, localDir)
  }
  return path.resolve(String(localDir || ''))
}

/**
 * Incrementally pushes changed workspace files to the managed bridge (`/acp/rpc`)
 * and commits the updated workspace manifest with optimistic revision tracking.
 */
export async function pushWorkspaceToCloud(ctx, { workspaceId, localDir, env = process.env }) {
  const policy = resolveTenantWorkspacePolicy(ctx, env)
  const account = assertCloudSyncService(ctx)
  const safeWorkspaceId = sanitizeWorkspaceId(workspaceId)
  const resolvedLocalDir = resolveTargetWorkspaceDir(policy, localDir)

  const scanned = await scanWorkspaceForSync(resolvedLocalDir)

  const remoteManifestRes = await account.invokeCloudSync('xworkmate.sync.workspace.manifest.pull', {
    workspaceId: safeWorkspaceId,
  })
  const remoteManifest = remoteManifestRes?.manifest || remoteManifestRes || null
  const remoteFiles = new Map()
  if (remoteManifest && Array.isArray(remoteManifest.files)) {
    for (const f of remoteManifest.files) {
      if (f && typeof f.path === 'string' && typeof f.sha256 === 'string') {
        remoteFiles.set(f.path, f.sha256)
      }
    }
  }

  const uploaded = []
  const unchanged = []
  for (const file of scanned.files) {
    if (remoteFiles.get(file.path) === file.sha256) {
      unchanged.push(file.path)
      continue
    }
    const content = await readFile(path.join(scanned.rootAbs, file.path))
    await account.invokeCloudSync('xworkmate.sync.workspace.file.put', {
      workspaceId: safeWorkspaceId,
      path: file.path,
      contentBase64: content.toString('base64'),
      sha256: file.sha256,
      size: content.byteLength,
    })
    uploaded.push(file.path)
  }

  const expectedRevision = typeof remoteManifest?.revision === 'number'
    ? remoteManifest.revision
    : typeof remoteManifestRes?.revision === 'number'
      ? remoteManifestRes.revision
      : 0

  const manifestPushRes = await account.invokeCloudSync('xworkmate.sync.workspace.manifest.push', {
    workspaceId: safeWorkspaceId,
    expectedRevision,
    files: scanned.files,
    metadata: {
      totalBytes: scanned.totalBytes,
      updatedAt: new Date().toISOString(),
    },
  })

  return {
    workspaceId: safeWorkspaceId,
    mode: policy.mode,
    revision: manifestPushRes?.revision ?? expectedRevision + 1,
    uploaded,
    unchanged,
    skipped: scanned.skipped,
    totalFiles: scanned.files.length,
    totalBytes: scanned.totalBytes,
  }
}

/**
 * Pulls the latest cloud workspace manifest, enforces tenant/path traversal guards,
 * downloads missing or changed files, and verifies SHA-256 before atomic write.
 */
export async function pullWorkspaceFromCloud(ctx, { workspaceId, localDir, env = process.env }) {
  const policy = resolveTenantWorkspacePolicy(ctx, env)
  const account = assertCloudSyncService(ctx)
  const safeWorkspaceId = sanitizeWorkspaceId(workspaceId)
  const targetDir = resolveTargetWorkspaceDir(policy, localDir)
  await mkdir(targetDir, { recursive: true })
  const targetRootReal = await realpath(targetDir)
  const tenantRootReal = policy.mode === CLOUD_WEB_EDITION_MODE && policy.enforcedTenantRoot
    ? await realpath(policy.enforcedTenantRoot)
    : null

  const remoteManifestRes = await account.invokeCloudSync('xworkmate.sync.workspace.manifest.pull', {
    workspaceId: safeWorkspaceId,
  })
  const remoteFilesList = Array.isArray(remoteManifestRes?.files)
    ? remoteManifestRes.files
    : Array.isArray(remoteManifestRes?.manifest?.files)
      ? remoteManifestRes.manifest.files
      : null
  const remoteManifest = remoteManifestRes?.manifest || remoteManifestRes || null
  if (!remoteManifest || !remoteFilesList) {
    return {
      workspaceId: safeWorkspaceId,
      mode: policy.mode,
      found: false,
      downloaded: [],
      unchanged: [],
      skipped: [],
      revision: 0,
    }
  }

  const downloaded = []
  const unchanged = []
  const skipped = []

  for (const entry of remoteFilesList) {
    if (!entry || typeof entry.path !== 'string') continue
    const safeRel = assertSafeRelativeSyncPath(entry.path)
    if (isHardDeniedSyncPath(safeRel)) {
      skipped.push({ path: safeRel, reason: 'denied-secret-or-ignored' })
      continue
    }

    const destPath = policy.mode === CLOUD_WEB_EDITION_MODE
      ? assertPathWithinTenant(tenantRootReal || policy.enforcedTenantRoot, path.join(targetRootReal, safeRel))
      : assertPathWithinTenant(targetRootReal, safeRel)

    if (existsSync(destPath)) {
      const existingBuf = await readFile(destPath)
      if (entry.sha256 && sha256Buffer(existingBuf) === entry.sha256) {
        unchanged.push(safeRel)
        continue
      }
    }

    const fileRes = await account.invokeCloudSync('xworkmate.sync.workspace.file.get', {
      workspaceId: safeWorkspaceId,
      path: safeRel,
    })
    const b64 = fileRes?.contentBase64
    if (typeof b64 !== 'string') {
      throw new Error(`missing contentBase64 for workspace file: ${safeRel}`)
    }
    const buf = Buffer.from(b64, 'base64')
    if (buf.byteLength > MAX_SYNC_FILE_BYTES) {
      throw new Error(`downloaded file exceeds 4 MiB limit: ${safeRel}`)
    }
    const actualSha = sha256Buffer(buf)
    const expectedSha = fileRes?.sha256 || entry.sha256
    if (expectedSha && actualSha !== expectedSha) {
      throw new Error(`SHA-256 mismatch for workspace file: ${safeRel}`)
    }

    await mkdir(path.dirname(destPath), { recursive: true })
    const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmpPath, buf)
    await rename(tmpPath, destPath)
    downloaded.push(safeRel)
  }

  return {
    workspaceId: safeWorkspaceId,
    mode: policy.mode,
    found: true,
    revision: remoteManifest.revision ?? remoteManifestRes?.revision ?? 0,
    downloaded,
    unchanged,
    skipped,
  }
}
