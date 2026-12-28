import path from 'node:path'

export const DEFAULT_WORKSPACES_ROOT = '/mnt/xworkmate'
export const DEFAULT_MAX_BACKUP_MB = 512

export function sanitizeTenantId(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_')
  if (!s || s === '.' || s === '..') throw new Error('invalid tenant_id')
  return s
}

export function readSvcPlusTenantContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return null
  try {
    const svc = typeof ctx.get === 'function' ? ctx.get('svcplusAccount') : ctx.svcplusAccount
    if (svc && typeof svc.getTenantSessionContext === 'function') {
      const snap = svc.getTenantSessionContext()
      if (snap && snap.authenticated === true) return snap
    }
  } catch {
    return null
  }
  return null
}

/**
 * Resolves the backup target preferring `ctx.svcplusAccount.getTenantSessionContext()`
 * when signed in, falling back to `env.XWORKMATE_TENANT_ID` for headless cloud startup.
 * Returns null if neither a signed-in session nor an explicit env tenant exists.
 */
export function resolveActiveBackupTarget(ctx, dateStr, env = process.env) {
  const accountCtx = readSvcPlusTenantContext(ctx)
  const tenantId = accountCtx?.tenantId || (env.XWORKMATE_TENANT_ID || '').trim() || null
  if (!tenantId) return null
  const base = resolveTenantBackupTarget(tenantId, dateStr, env)
  const date = String(dateStr || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, '')
  const prefixRoot = accountCtx?.backupPrefix
    ? `${accountCtx.backupPrefix.replace(/\/+$/, '')}/${date}/`
    : base.s3Prefix
  return {
    ...base,
    s3Prefix: prefixRoot,
    bridgeServerUrl: accountCtx?.bridgeServerUrl || null,
    edition: accountCtx?.edition || ((env.XWORKMATE_RUNTIME_EDITION || '').trim().toLowerCase() === 'cloud-web' ? 'cloud-web' : 'desktop'),
  }
}

export function bindBackupSessionCleanup(ctx, onCleared) {
  if (!ctx || typeof ctx.on !== 'function') return () => {}
  const clear = () => {
    if (typeof onCleared === 'function') onCleared()
  }
  const offSignOut = ctx.on('svcplus-account/signed-out', clear)
  const offExpired = ctx.on('svcplus-account/session-expired', clear)
  return () => {
    if (typeof offSignOut === 'function') offSignOut()
    if (typeof offExpired === 'function') offExpired()
  }
}

export function resolveTenantBackupTarget(tenantId, dateStr, env = process.env) {
  const safeTenant = sanitizeTenantId(tenantId)
  const date = String(dateStr || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, '')
  const root = path.resolve((env.XWORKMATE_WORKSPACES_ROOT || DEFAULT_WORKSPACES_ROOT).trim())
  const s3Prefix = `tenants/${safeTenant}/backups/${date}/`
  return {
    tenantId: safeTenant,
    mountDir: path.join(root, 'tenants', safeTenant, 'backups', date),
    s3Bucket: (env.XWORKMATE_R2_BUCKET || '').trim() || null,
    s3Endpoint: (env.XWORKMATE_R2_ENDPOINT || '').trim() || null,
    s3Prefix,
    maxBackupMb: Number(env.XWORKMATE_BACKUP_MAX_MB || DEFAULT_MAX_BACKUP_MB),
  }
}

export function assertBackupWithinQuota(sizeBytes, maxBackupMb = DEFAULT_MAX_BACKUP_MB) {
  const limitBytes = Math.max(1, maxBackupMb) * 1024 * 1024
  if (sizeBytes > limitBytes) {
    return { allowed: false, code: 'backup_quota_exceeded', sizeBytes, limitBytes }
  }
  return { allowed: true, sizeBytes, limitBytes }
}

export {
  DEFAULT_CLOUD_BACKUP_MAX_MB,
  ENCRYPTED_BACKUP_SUFFIX,
  listDailyBackups,
  pullDailyBackup,
  pushDailyBackup,
  resolveBackupStorageMode,
  sanitizeBackupDate,
  sanitizeBackupFilename,
} from './cloud-backup-sync.js'
export {
  BACKUP_ENVELOPE_ALG,
  BACKUP_ENVELOPE_KDF,
  BACKUP_ENVELOPE_MAGIC,
  BACKUP_ENVELOPE_VERSION,
  decryptBackupPayload,
  encryptBackupPayload,
  isEncryptedBackupEnvelope,
} from './backup-crypto.js'
export {
  buildS3ObjectUrl,
  createS3CompatClient,
  parseListObjectsV2Xml,
  resolveS3CompatConfig,
  signAwsV4Request,
} from './s3-compat-client.js'
