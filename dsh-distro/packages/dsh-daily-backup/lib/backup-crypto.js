import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'

export const BACKUP_ENVELOPE_MAGIC = 'XWMBE1'
export const BACKUP_ENVELOPE_VERSION = 1
export const BACKUP_ENVELOPE_ALG = 'aes-256-gcm'
export const BACKUP_ENVELOPE_KDF = 'hkdf-sha256'
const HKDF_INFO = Buffer.from('xworkmate-daily-backup-v1', 'utf8')
const SALT_BYTES = 16
const IV_BYTES = 12
const KEY_BYTES = 32

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function normalizeKeyMaterial(keyMaterial) {
  if (Buffer.isBuffer(keyMaterial)) {
    if (keyMaterial.byteLength === 0) {
      throw new Error('backup_encryption_key_missing: encryption key must not be empty')
    }
    return keyMaterial
  }
  if (keyMaterial instanceof Uint8Array) {
    if (keyMaterial.byteLength === 0) {
      throw new Error('backup_encryption_key_missing: encryption key must not be empty')
    }
    return Buffer.from(keyMaterial)
  }
  if (typeof keyMaterial === 'string') {
    const trimmed = keyMaterial.trim()
    if (!trimmed) {
      throw new Error('backup_encryption_key_missing: encryption key must not be empty')
    }
    return Buffer.from(trimmed, 'utf8')
  }
  throw new Error('backup_encryption_key_missing: encryption key is required')
}

function normalizeBuffer(payload) {
  if (Buffer.isBuffer(payload)) return payload
  if (payload instanceof Uint8Array) return Buffer.from(payload)
  if (typeof payload === 'string') return Buffer.from(payload, 'utf8')
  throw new Error('backup payload must be a Buffer, Uint8Array, or string')
}

function deriveKey(keyBuf, salt) {
  const derived = hkdfSync('sha256', keyBuf, salt, HKDF_INFO, KEY_BYTES)
  return Buffer.from(derived)
}

export function isEncryptedBackupEnvelope(buf) {
  try {
    const text = normalizeBuffer(buf).toString('utf8').trim()
    if (!text.startsWith('{')) return false
    const parsed = JSON.parse(text)
    return parsed?.magic === BACKUP_ENVELOPE_MAGIC && parsed?.version === BACKUP_ENVELOPE_VERSION
  } catch {
    return false
  }
}

/**
 * Encrypts a daily backup payload with HKDF-SHA256 + AES-256-GCM into a canonical JSON Buffer envelope.
 * Never embeds the key material or passphrase in the envelope or error messages.
 */
export function encryptBackupPayload(plaintextBuffer, keyMaterial, meta = {}) {
  const keyBuf = normalizeKeyMaterial(keyMaterial)
  const plaintext = normalizeBuffer(plaintextBuffer)
  const plaintextSha256 = sha256Hex(plaintext)

  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const derivedKey = deriveKey(keyBuf, salt)

  const cipher = createCipheriv(BACKUP_ENVELOPE_ALG, derivedKey, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const authTag = cipher.getAuthTag()
  const ciphertextSha256 = sha256Hex(ciphertext)

  const envelope = {
    magic: BACKUP_ENVELOPE_MAGIC,
    version: BACKUP_ENVELOPE_VERSION,
    alg: BACKUP_ENVELOPE_ALG,
    kdf: BACKUP_ENVELOPE_KDF,
    saltBase64: salt.toString('base64'),
    ivBase64: iv.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    plaintextSha256,
    ciphertextSha256,
    tenantId: typeof meta.tenantId === 'string' ? meta.tenantId : null,
    date: typeof meta.date === 'string' ? meta.date : null,
    filename: typeof meta.filename === 'string' ? meta.filename : null,
    createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : new Date().toISOString(),
  }

  return Buffer.from(`${JSON.stringify(envelope)}\n`, 'utf8')
}

/**
 * Validates and decrypts an XWMBE1 AES-256-GCM backup envelope.
 * Fails closed on invalid envelope, wrong key, ciphertext tampering, or plaintext SHA-256 mismatch.
 */
export function decryptBackupPayload(encryptedBuffer, keyMaterial) {
  const keyBuf = normalizeKeyMaterial(keyMaterial)
  const raw = normalizeBuffer(encryptedBuffer)

  let envelope
  try {
    envelope = JSON.parse(raw.toString('utf8'))
  } catch {
    throw new Error('backup_decrypt_failed: invalid encrypted backup envelope JSON')
  }

  if (
    !envelope
    || typeof envelope !== 'object'
    || envelope.magic !== BACKUP_ENVELOPE_MAGIC
    || envelope.version !== BACKUP_ENVELOPE_VERSION
    || envelope.alg !== BACKUP_ENVELOPE_ALG
    || envelope.kdf !== BACKUP_ENVELOPE_KDF
  ) {
    throw new Error('backup_decrypt_failed: unsupported or corrupted backup envelope header')
  }

  for (const field of [
    'saltBase64',
    'ivBase64',
    'authTagBase64',
    'ciphertextBase64',
    'plaintextSha256',
    'ciphertextSha256',
  ]) {
    if (typeof envelope[field] !== 'string' || !envelope[field]) {
      throw new Error(`backup_decrypt_failed: missing required envelope field "${field}"`)
    }
  }

  const salt = Buffer.from(envelope.saltBase64, 'base64')
  const iv = Buffer.from(envelope.ivBase64, 'base64')
  const authTag = Buffer.from(envelope.authTagBase64, 'base64')
  const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64')

  if (salt.byteLength !== SALT_BYTES || iv.byteLength !== IV_BYTES || authTag.byteLength !== 16) {
    throw new Error('backup_decrypt_failed: invalid cryptographic parameter length')
  }

  const actualCiphertextSha = sha256Hex(ciphertext)
  if (actualCiphertextSha !== envelope.ciphertextSha256) {
    throw new Error('backup_decrypt_failed: ciphertext SHA-256 integrity check failed')
  }

  const derivedKey = deriveKey(keyBuf, salt)
  let plaintext
  try {
    const decipher = createDecipheriv(BACKUP_ENVELOPE_ALG, derivedKey, iv)
    decipher.setAuthTag(authTag)
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    throw new Error('backup_decrypt_failed: authentication tag verification failed (wrong key or tampered payload)')
  }

  const actualPlaintextSha = sha256Hex(plaintext)
  if (actualPlaintextSha !== envelope.plaintextSha256) {
    throw new Error('backup_decrypt_failed: plaintext SHA-256 verification failed')
  }

  return {
    plaintext,
    metadata: {
      magic: envelope.magic,
      version: envelope.version,
      alg: envelope.alg,
      kdf: envelope.kdf,
      plaintextSha256: envelope.plaintextSha256,
      ciphertextSha256: envelope.ciphertextSha256,
      tenantId: envelope.tenantId ?? null,
      date: envelope.date ?? null,
      filename: envelope.filename ?? null,
      createdAt: envelope.createdAt ?? null,
    },
  }
}

/**
 * Migration window compatibility (owner: xworkmate-platform, scope: read-only XWMBE1 decryption
 * for archives created before Phase 4 PQC rollout; planned removal: 2027-Q2 after full XWMBE2 re-archival).
 * New writes should prefer XWMBE2 via `backup-crypto-v2.js` when `xworkmate_pqc_archive_v2` is enabled.
 */
export {
  XWMBE2_AEAD,
  XWMBE2_DEFAULT_CHUNK_SIZE,
  XWMBE2_KDF,
  XWMBE2_KEM,
  XWMBE2_MAGIC,
  XWMBE2_RECOVERY_DEFAULT_ITERATIONS,
  XWMBE2_RECOVERY_KDF,
  XWMBE2_RECOVERY_MIN_ITERATIONS,
  XWMBE2_SIG,
  XWMBE2_VERSION,
  buildCanonicalManifestJson,
  computeChunkMerkleRootSha512,
  decryptBackupPayloadV2,
  encryptBackupPayloadV2,
  generateHybridRecipientKeypair,
  generateHybridSignerKeypair,
  isXwmbe2Envelope,
} from './backup-crypto-v2.js'
