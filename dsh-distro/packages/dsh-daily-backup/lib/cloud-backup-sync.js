import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  decryptBackupPayload,
  decryptBackupPayloadV2,
  encryptBackupPayload,
  encryptBackupPayloadV2,
  isEncryptedBackupEnvelope,
  isXwmbe2Envelope,
} from './backup-crypto.js'
import { createS3CompatClient } from './s3-compat-client.js'
import {
  assertBackupWithinQuota,
  resolveActiveBackupTarget,
} from './tenant-s3-target.js'

export const DEFAULT_CLOUD_BACKUP_MAX_MB = 50
export const ENCRYPTED_BACKUP_SUFFIX = '.xwbak.enc'

const VALID_STORAGE_MODES = new Set(['juicefs', 's3-compatible', 'juicefs+s3'])

const FORBIDDEN_BACKUP_FILENAMES = new Set([
  '.env',
  '.vault-token',
  '.google-aistudio',
  '.guance-gfeature-token',
  'id_rsa',
  'id_ed25519',
])

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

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
      throw new Error('bridge_disconnected: sign in via accounts.svc.plus to sync backups')
    }
  }
  return svc
}

export function resolveBackupStorageMode(explicitMode, env = process.env) {
  const raw = String(explicitMode || env.XWORKMATE_BACKUP_STORAGE_MODE || 'juicefs').trim().toLowerCase()
  if (VALID_STORAGE_MODES.has(raw)) return raw
  throw new Error(`invalid backup storageMode "${raw}" (expected juicefs, s3-compatible, or juicefs+s3)`)
}

export function sanitizeBackupDate(rawDate) {
  const value = String(rawDate || new Date().toISOString().slice(0, 10)).trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`invalid backup date (expected YYYY-MM-DD): ${rawDate}`)
  }
  return value
}

export function sanitizeBackupFilename(rawName) {
  const name = String(rawName || '').trim()
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
    throw new Error(`invalid backup filename: ${rawName}`)
  }
  const lower = name.toLowerCase()
  if (
    FORBIDDEN_BACKUP_FILENAMES.has(lower)
    || lower.startsWith('.env.')
    || lower.endsWith('.pem')
    || lower.endsWith('.key')
  ) {
    throw new Error(`forbidden secret filename rejected for backup: ${rawName}`)
  }
  return name
}

function toBuffer(payload) {
  if (Buffer.isBuffer(payload)) return payload
  if (payload instanceof Uint8Array) return Buffer.from(payload)
  if (typeof payload === 'string') return Buffer.from(payload, 'utf8')
  throw new Error('backup payload must be a Buffer, Uint8Array, or UTF-8 string')
}

function resolveEncryptionSettings(options, env) {
  const key = options.encryptionKey !== undefined
    ? options.encryptionKey
    : (env.XWORKMATE_BACKUP_ENCRYPTION_KEY || null)
  const hasKey = Boolean(
    (Buffer.isBuffer(key) && key.byteLength > 0)
    || (key instanceof Uint8Array && key.byteLength > 0)
    || (typeof key === 'string' && key.trim().length > 0),
  )
  const requireEncryption = options.requireEncryption === true
    || String(env.XWORKMATE_BACKUP_REQUIRE_ENCRYPTION || '').trim().toLowerCase() === 'true'

  if (requireEncryption && !hasKey) {
    throw new Error('backup_encryption_key_missing: encryption is required but no encryptionKey or XWORKMATE_BACKUP_ENCRYPTION_KEY is configured')
  }
  return { encryptionKey: hasKey ? key : null, encrypted: hasKey }
}

function ensureEncryptedFilename(filename, encrypted) {
  if (!encrypted) return filename
  return filename.endsWith(ENCRYPTED_BACKUP_SUFFIX)
    ? filename
    : `${filename}${ENCRYPTED_BACKUP_SUFFIX}`
}

function getS3Client(options, env) {
  if (options.s3Client) return options.s3Client
  return createS3CompatClient(options.s3Options ?? {}, env)
}

/**
 * Pushes a daily backup archive:
 * - On `cloud-web`: supports `storageMode` = `'juicefs'` (default) | `'s3-compatible'` | `'juicefs+s3'`
 *   with tenant isolation and quota guard.
 * - On `desktop`: NEVER reads or requires S3/R2 root credentials; routes strictly through
 *   `ctx.svcplusAccount.invokeCloudSync('xworkmate.sync.backup.push', ...)` with size cap & SHA-256.
 * - Client-side `AES-256-GCM` encryption (`*.xwbak.enc`) is applied BEFORE writing to disk, S3, or bridge RPC
 *   whenever `encryptionKey` or `XWORKMATE_BACKUP_ENCRYPTION_KEY` is provided.
 */
export async function pushDailyBackup(
  ctx,
  {
    date,
    filename,
    content,
    maxBackupMb = DEFAULT_CLOUD_BACKUP_MAX_MB,
    storageMode,
    encryptionKey,
    requireEncryption,
    pqcArchiveV2,
    pqcOptions,
    s3Client,
    s3Options,
    env = process.env,
  },
) {
  const safeDate = sanitizeBackupDate(date)
  const safeFilename = sanitizeBackupFilename(filename)
  const plaintextBuf = toBuffer(content)
  const plaintextSha256 = sha256Hex(plaintextBuf)
  const target = resolveActiveBackupTarget(ctx, safeDate, env)
  if (!target) {
    throw new Error('bridge_disconnected: no active tenant session for backup push')
  }

  const usePqcV2 = pqcArchiveV2 === true
    || String(env.XWORKMATE_PQC_ARCHIVE_V2 || '').trim().toLowerCase() === 'true'
  const enc = usePqcV2
    ? { encryptionKey: null, encrypted: true }
    : resolveEncryptionSettings({ encryptionKey, requireEncryption }, env)
  const storedFilename = ensureEncryptedFilename(safeFilename, enc.encrypted)
  const vaultEnv = String(env.XWORKMATE_VAULT_ENV || 'prod').trim().toLowerCase() || 'prod'
  const accountId = pqcOptions?.accountId || target.accountId || 'default'
  const vaultPqcKekRef = usePqcV2
    ? (pqcOptions?.vaultPqcKekRef || `vault://kv/${vaultEnv}/users/${target.tenantId}/${accountId}/pqc-kek`)
    : undefined
  const payloadBuf = usePqcV2
    ? encryptBackupPayloadV2(plaintextBuf, {
        tenantId: target.tenantId,
        accountId,
        archiveId: pqcOptions?.archiveId || `${safeDate}-${safeFilename}`,
        keyVersion: pqcOptions?.keyVersion || 'v1',
        recipientPublic: pqcOptions?.recipientPublic,
        signerPrivate: pqcOptions?.signerPrivate,
        recoveryPassphrase: pqcOptions?.recoveryPassphrase,
        chunkSizeBytes: pqcOptions?.chunkSizeBytes,
        vaultPqcKekRef,
      })
    : enc.encrypted
      ? encryptBackupPayload(plaintextBuf, enc.encryptionKey, {
          tenantId: target.tenantId,
          date: safeDate,
          filename: safeFilename,
        })
      : plaintextBuf

  const quota = assertBackupWithinQuota(payloadBuf.byteLength, maxBackupMb)
  if (!quota.allowed) {
    throw new Error(`${quota.code}: ${quota.sizeBytes} bytes exceeds ${quota.limitBytes} byte cap`)
  }
  const storedSha256 = sha256Hex(payloadBuf)

  if (target.edition === 'cloud-web') {
    const mode = resolveBackupStorageMode(storageMode, env)
    let mountPath = null
    let s3Key = null

    if (mode === 'juicefs' || mode === 'juicefs+s3') {
      await mkdir(target.mountDir, { recursive: true })
      const destPath = path.join(target.mountDir, storedFilename)
      const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`
      await writeFile(tmpPath, payloadBuf)
      await rename(tmpPath, destPath)
      mountPath = destPath
    }

    if (mode === 's3-compatible' || mode === 'juicefs+s3') {
      const client = getS3Client({ s3Client, s3Options }, env)
      s3Key = `${target.s3Prefix.replace(/^\/+/, '')}${storedFilename}`
      await client.putObject(
        s3Key,
        payloadBuf,
        enc.encrypted ? 'application/json' : 'application/octet-stream',
      )
    }

    return {
      transport: mode === 'juicefs' ? 'cloud-web-mount' : `cloud-web-${mode}`,
      storageMode: mode,
      tenantId: target.tenantId,
      date: safeDate,
      filename: storedFilename,
      originalFilename: safeFilename,
      encrypted: enc.encrypted,
      envelopeVersion: usePqcV2 ? 2 : (enc.encrypted ? 1 : 0),
      ...(vaultPqcKekRef ? { vaultPqcKekRef } : {}),
      size: payloadBuf.byteLength,
      sha256: storedSha256,
      plaintextSha256,
      ...(mountPath ? { mountPath } : {}),
      ...(s3Key ? { s3Key } : {}),
    }
  }

  // Desktop: zero S3/R2 root credentials — strictly routed via managed bridge RPC
  const account = assertCloudSyncService(ctx)
  const res = await account.invokeCloudSync('xworkmate.sync.backup.push', {
    date: safeDate,
    filename: storedFilename,
    contentBase64: payloadBuf.toString('base64'),
    size: payloadBuf.byteLength,
    sha256: storedSha256,
    encrypted: enc.encrypted,
  })
  return {
    transport: 'desktop-bridge-rpc',
    storageMode: 'desktop-bridge-rpc',
    tenantId: target.tenantId,
    date: safeDate,
    filename: storedFilename,
    originalFilename: safeFilename,
    encrypted: enc.encrypted,
    envelopeVersion: usePqcV2 ? 2 : (enc.encrypted ? 1 : 0),
    ...(vaultPqcKekRef ? { vaultPqcKekRef } : {}),
    size: payloadBuf.byteLength,
    sha256: res?.sha256 || storedSha256,
    plaintextSha256,
    updatedAt: res?.updatedAt || new Date().toISOString(),
  }
}

/**
 * Lists daily backups for the active tenant:
 * - On `cloud-web`: lists JuiceFS mount and/or S3-compatible bucket per `storageMode`.
 * - On `desktop`: invokes `xworkmate.sync.backup.list` via `ctx.svcplusAccount.invokeCloudSync`.
 */
export async function listDailyBackups(
  ctx,
  { date, storageMode, s3Client, s3Options, env = process.env } = {},
) {
  const safeDate = date ? sanitizeBackupDate(date) : undefined
  const target = resolveActiveBackupTarget(ctx, safeDate, env)
  if (!target) {
    throw new Error('bridge_disconnected: no active tenant session for backup list')
  }

  if (target.edition === 'cloud-web') {
    const mode = resolveBackupStorageMode(storageMode, env)
    const byKey = new Map()

    if (mode === 'juicefs' || mode === 'juicefs+s3') {
      const backupsRoot = path.dirname(target.mountDir)
      const dateDirs = safeDate
        ? (existsSync(target.mountDir) ? [safeDate] : [])
        : (existsSync(backupsRoot)
          ? (await readdir(backupsRoot, { withFileTypes: true }))
              .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
              .map((d) => d.name)
              .sort()
          : [])

      for (const d of dateDirs) {
        const dirPath = path.join(backupsRoot, d)
        const files = await readdir(dirPath, { withFileTypes: true })
        for (const f of files) {
          if (!f.isFile()) continue
          const full = path.join(dirPath, f.name)
          const st = await stat(full)
          byKey.set(`${d}/${f.name}`, {
            date: d,
            filename: f.name,
            size: st.size,
            encrypted: f.name.endsWith(ENCRYPTED_BACKUP_SUFFIX),
            updatedAt: st.mtime.toISOString(),
            sources: ['juicefs'],
          })
        }
      }
    }

    if (mode === 's3-compatible' || mode === 'juicefs+s3') {
      const client = getS3Client({ s3Client, s3Options }, env)
      const tenantBackupRoot = `tenants/${target.tenantId}/backups/`
      const prefix = safeDate ? `${tenantBackupRoot}${safeDate}/` : tenantBackupRoot
      const objects = await client.listObjects(prefix)
      for (const obj of objects) {
        const rel = obj.key.startsWith(tenantBackupRoot)
          ? obj.key.slice(tenantBackupRoot.length)
          : obj.key
        const parts = rel.split('/').filter(Boolean)
        if (parts.length < 2) continue
        const d = parts[0]
        const name = parts.slice(1).join('/')
        const mapKey = `${d}/${name}`
        const existing = byKey.get(mapKey)
        if (existing) {
          existing.sources.push('s3-compatible')
        } else {
          byKey.set(mapKey, {
            date: d,
            filename: name,
            size: obj.size,
            encrypted: name.endsWith(ENCRYPTED_BACKUP_SUFFIX),
            updatedAt: obj.lastModified,
            sources: ['s3-compatible'],
          })
        }
      }
    }

    return {
      transport: mode === 'juicefs' ? 'cloud-web-mount' : `cloud-web-${mode}`,
      storageMode: mode,
      tenantId: target.tenantId,
      backups: Array.from(byKey.values()).sort((a, b) =>
        `${a.date}/${a.filename}`.localeCompare(`${b.date}/${b.filename}`),
      ),
    }
  }

  const account = assertCloudSyncService(ctx)
  const res = await account.invokeCloudSync('xworkmate.sync.backup.list', {
    ...(safeDate ? { date: safeDate } : {}),
  })
  return {
    transport: 'desktop-bridge-rpc',
    storageMode: 'desktop-bridge-rpc',
    tenantId: target.tenantId,
    backups: Array.isArray(res?.backups) ? res.backups : [],
  }
}

/**
 * Pulls a daily backup archive, decrypts `AES-256-GCM` envelopes automatically when encrypted,
 * and verifies SHA-256 checksums before returning plaintext Buffer.
 */
export async function pullDailyBackup(
  ctx,
  {
    date,
    filename,
    expectedSha256,
    storageMode,
    encryptionKey,
    requireEncryption,
    pqcOptions,
    s3Client,
    s3Options,
    env = process.env,
  },
) {
  const safeDate = sanitizeBackupDate(date)
  const safeFilename = sanitizeBackupFilename(filename)
  const target = resolveActiveBackupTarget(ctx, safeDate, env)
  if (!target) {
    throw new Error('bridge_disconnected: no active tenant session for backup pull')
  }

  const enc = resolveEncryptionSettings({ encryptionKey, requireEncryption }, env)
  const candidateNames = enc.encrypted && !safeFilename.endsWith(ENCRYPTED_BACKUP_SUFFIX)
    ? [`${safeFilename}${ENCRYPTED_BACKUP_SUFFIX}`, safeFilename]
    : [safeFilename, ...(safeFilename.endsWith(ENCRYPTED_BACKUP_SUFFIX) ? [] : [`${safeFilename}${ENCRYPTED_BACKUP_SUFFIX}`])]

  const finalize = (rawBuf, resolvedFilename, transport, resolvedStorageMode, remoteSha) => {
    const rawSha = sha256Hex(rawBuf)
    if (remoteSha && rawSha !== remoteSha) {
      throw new Error(`backup SHA-256 mismatch for ${safeDate}/${resolvedFilename}`)
    }
    if (isXwmbe2Envelope(rawBuf)) {
      const decryptedV2 = decryptBackupPayloadV2(rawBuf, {
        recipientPrivate: pqcOptions?.recipientPrivate,
        signerPublic: pqcOptions?.signerPublic,
        recoveryPassphrase: pqcOptions?.recoveryPassphrase,
        expectedContext: pqcOptions?.expectedContext,
      })
      return {
        transport,
        storageMode: resolvedStorageMode,
        found: true,
        encrypted: true,
        envelopeVersion: 2,
        date: safeDate,
        filename: resolvedFilename,
        size: decryptedV2.plaintext.byteLength,
        sha256: decryptedV2.metadata.plaintextSha512,
        plaintextSha512: decryptedV2.metadata.plaintextSha512,
        manifestSha512: decryptedV2.metadata.manifestSha512,
        ...(decryptedV2.metadata.vaultPqcKekRef ? { vaultPqcKekRef: decryptedV2.metadata.vaultPqcKekRef } : {}),
        content: decryptedV2.plaintext,
      }
    }
    const isEncrypted = resolvedFilename.endsWith(ENCRYPTED_BACKUP_SUFFIX) || isEncryptedBackupEnvelope(rawBuf)
    if (isEncrypted) {
      if (!enc.encryptionKey) {
        throw new Error('backup_encryption_key_missing: encrypted backup requires encryptionKey to decrypt')
      }
      const decrypted = decryptBackupPayload(rawBuf, enc.encryptionKey)
      if (
        expectedSha256
        && expectedSha256 !== decrypted.metadata.plaintextSha256
        && expectedSha256 !== rawSha
      ) {
        throw new Error(`backup SHA-256 mismatch for ${safeDate}/${resolvedFilename}`)
      }
      return {
        transport,
        storageMode: resolvedStorageMode,
        found: true,
        encrypted: true,
        date: safeDate,
        filename: resolvedFilename,
        size: decrypted.plaintext.byteLength,
        sha256: decrypted.metadata.plaintextSha256,
        plaintextSha256: decrypted.metadata.plaintextSha256,
        ciphertextSha256: decrypted.metadata.ciphertextSha256,
        content: decrypted.plaintext,
      }
    }

    if (expectedSha256 && rawSha !== expectedSha256) {
      throw new Error(`backup SHA-256 mismatch for ${safeDate}/${resolvedFilename}`)
    }
    return {
      transport,
      storageMode: resolvedStorageMode,
      found: true,
      encrypted: false,
      date: safeDate,
      filename: resolvedFilename,
      size: rawBuf.byteLength,
      sha256: rawSha,
      plaintextSha256: rawSha,
      content: rawBuf,
    }
  }

  if (target.edition === 'cloud-web') {
    const mode = resolveBackupStorageMode(storageMode, env)
    const transport = mode === 'juicefs' ? 'cloud-web-mount' : `cloud-web-${mode}`

    if (mode === 'juicefs' || mode === 'juicefs+s3') {
      for (const name of candidateNames) {
        const fullPath = path.join(target.mountDir, name)
        if (existsSync(fullPath)) {
          const rawBuf = await readFile(fullPath)
          return finalize(rawBuf, name, transport, mode, null)
        }
      }
    }

    if (mode === 's3-compatible' || mode === 'juicefs+s3') {
      const client = getS3Client({ s3Client, s3Options }, env)
      const prefix = target.s3Prefix.replace(/^\/+/, '')
      for (const name of candidateNames) {
        const obj = await client.getObject(`${prefix}${name}`)
        if (obj.found && obj.body) {
          return finalize(obj.body, name, transport, mode, null)
        }
      }
    }

    return { transport, storageMode: mode, found: false, content: null, sha256: null }
  }

  const account = assertCloudSyncService(ctx)
  for (const name of candidateNames) {
    const res = await account.invokeCloudSync('xworkmate.sync.backup.pull', {
      date: safeDate,
      filename: name,
    })
    if (res?.found !== false && typeof res?.contentBase64 === 'string') {
      const rawBuf = Buffer.from(res.contentBase64, 'base64')
      return finalize(rawBuf, name, 'desktop-bridge-rpc', 'desktop-bridge-rpc', res.sha256 || null)
    }
  }

  return {
    transport: 'desktop-bridge-rpc',
    storageMode: 'desktop-bridge-rpc',
    found: false,
    content: null,
    sha256: null,
  }
}
