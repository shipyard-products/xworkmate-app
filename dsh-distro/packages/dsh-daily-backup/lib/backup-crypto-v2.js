import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  decapsulate,
  diffieHellman,
  encapsulate,
  generateKeyPairSync,
  hkdfSync,
  pbkdf2Sync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto'

export const XWMBE2_MAGIC = 'XWMBE2'
export const XWMBE2_VERSION = 2
export const XWMBE2_KEM = 'ml-kem-1024+x25519'
export const XWMBE2_KDF = 'hkdf-sha-512'
export const XWMBE2_AEAD = 'aes-256-gcm'
export const XWMBE2_SIG = 'ml-dsa-65+ed25519'
export const XWMBE2_DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024 // 4 MiB
export const XWMBE2_RECOVERY_KDF = 'pbkdf2-sha-512'
export const XWMBE2_RECOVERY_DEFAULT_ITERATIONS = 210_000
export const XWMBE2_RECOVERY_MIN_ITERATIONS = 10_000

const SALT_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const DEK_BYTES = 32
const X25519_KEY_BYTES = 32
const ED25519_PUB_BYTES = 32
const ED25519_SIG_BYTES = 64
const MLKEM1024_PUB_BYTES = 1568
const MLKEM1024_SEED_BYTES = 64
const MLKEM1024_CT_BYTES = 1568
const MLDSA65_PUB_BYTES = 1952
const MLDSA65_SEED_BYTES = 32
const MLDSA65_SIG_BYTES = 3309

// Node 24 / OpenSSL 3.5 DER ASN.1 prefixes matching Go stdlib/circl raw keys (#318).
const MLKEM1024_SPKI_PREFIX = Buffer.from('30820632300b06096086480165030404030382062100', 'hex')
const MLKEM1024_PKCS8_SEED_PREFIX = Buffer.from('3054020100300b060960864801650304040304428040', 'hex')
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const MLDSA65_SPKI_PREFIX = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex')
const MLDSA65_PKCS8_SEED_PREFIX = Buffer.from('3034020100300b060960864801650304031204228020', 'hex')
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const ED25519_PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

function sha512Raw(buf) {
  return createHash('sha512').update(buf).digest()
}

function sha512Hex(buf) {
  return sha512Raw(buf).toString('hex')
}

function toBuf(input) {
  if (Buffer.isBuffer(input)) return input
  if (input instanceof Uint8Array) return Buffer.from(input)
  if (typeof input === 'string') return Buffer.from(input, 'utf8')
  throw new Error('xwmbe2_invalid_input: expected Buffer, Uint8Array, or string')
}

function importRawPublicKey(rawOrBase64, prefix, expectedLen, label) {
  const raw = typeof rawOrBase64 === 'string'
    ? Buffer.from(rawOrBase64, 'base64')
    : toBuf(rawOrBase64)
  if (raw.byteLength !== expectedLen) {
    throw new Error(`xwmbe2_invalid_key: ${label} public key must be ${expectedLen} bytes`)
  }
  return createPublicKey({
    key: Buffer.concat([prefix, raw]),
    format: 'der',
    type: 'spki',
  })
}

function importRawPrivateKey(rawOrBase64, prefix, expectedLen, label) {
  const raw = typeof rawOrBase64 === 'string'
    ? Buffer.from(rawOrBase64, 'base64')
    : toBuf(rawOrBase64)
  if (raw.byteLength !== expectedLen) {
    throw new Error(`xwmbe2_invalid_key: ${label} private key/seed must be ${expectedLen} bytes`)
  }
  return createPrivateKey({
    key: Buffer.concat([prefix, raw]),
    format: 'der',
    type: 'pkcs8',
  })
}

function exportRawPublicBytes(keyObj, prefix, expectedLen) {
  const der = keyObj.export({ format: 'der', type: 'spki' })
  if (der.byteLength !== prefix.byteLength + expectedLen) {
    throw new Error('xwmbe2_invalid_key: unexpected SPKI DER length')
  }
  return der.subarray(prefix.byteLength)
}

function exportRawX25519PrivateBytes(keyObj) {
  const der = keyObj.export({ format: 'der', type: 'pkcs8' })
  if (der.byteLength !== X25519_PKCS8_PREFIX.byteLength + X25519_KEY_BYTES) {
    throw new Error('xwmbe2_invalid_key: unexpected X25519 PKCS8 DER length')
  }
  return der.subarray(X25519_PKCS8_PREFIX.byteLength)
}

function exportRawMlKemSeed(keyObj) {
  const jwk = keyObj.export({ format: 'jwk' })
  if (typeof jwk.priv === 'string') {
    const raw = Buffer.from(jwk.priv, 'base64url')
    if (raw.byteLength === MLKEM1024_SEED_BYTES) return raw
  }
  const der = keyObj.export({ format: 'der', type: 'pkcs8' })
  const idx = der.indexOf(Buffer.from([0x80, 0x40]))
  if (idx >= 0 && idx + 2 + MLKEM1024_SEED_BYTES <= der.byteLength) {
    return der.subarray(idx + 2, idx + 2 + MLKEM1024_SEED_BYTES)
  }
  throw new Error('xwmbe2_invalid_key: unable to extract 64-byte ML-KEM-1024 seed')
}

function exportRawMlDsaSeed(keyObj) {
  const jwk = keyObj.export({ format: 'jwk' })
  if (typeof jwk.priv === 'string') {
    const raw = Buffer.from(jwk.priv, 'base64url')
    if (raw.byteLength === MLDSA65_SEED_BYTES) return raw
  }
  const der = keyObj.export({ format: 'der', type: 'pkcs8' })
  const idx = der.indexOf(Buffer.from([0x80, 0x20]))
  if (idx >= 0 && idx + 2 + MLDSA65_SEED_BYTES <= der.byteLength) {
    return der.subarray(idx + 2, idx + 2 + MLDSA65_SEED_BYTES)
  }
  throw new Error('xwmbe2_invalid_key: unable to extract 32-byte ML-DSA-65 seed')
}

function exportRawEd25519Seed(keyObj) {
  const der = keyObj.export({ format: 'der', type: 'pkcs8' })
  if (der.byteLength !== ED25519_PKCS8_SEED_PREFIX.byteLength + 32) {
    throw new Error('xwmbe2_invalid_key: unexpected Ed25519 PKCS8 DER length')
  }
  return der.subarray(ED25519_PKCS8_SEED_PREFIX.byteLength)
}

function assertContextString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`xwmbe2_invalid_context: "${field}" is required`)
  }
  return value.trim()
}

function buildHkdfInfo(ctx) {
  return Buffer.from(
    `XWMBE2|${ctx.tenantId}|${ctx.accountId}|${ctx.archiveId}|${ctx.keyVersion}`,
    'utf8',
  )
}

function buildChunkAad(ctx, index, isFinal) {
  return Buffer.from(
    `XWMBE2|${ctx.archiveId}|${index}|${isFinal ? 'true' : 'false'}|${ctx.tenantId}|${ctx.accountId}`,
    'utf8',
  )
}

function buildRecoveryAad(ctx) {
  return Buffer.from(
    `XWMBE2-RECOVERY|${ctx.tenantId}|${ctx.accountId}|${ctx.archiveId}|${ctx.keyVersion}`,
    'utf8',
  )
}

function deriveDek(mlkemSS, x25519SS, salt, ctx) {
  const ikm = Buffer.concat([mlkemSS, x25519SS])
  const info = buildHkdfInfo(ctx)
  return Buffer.from(hkdfSync('sha512', ikm, salt, info, DEK_BYTES))
}

/**
 * Computes binary SHA-512 Merkle root over raw leaf digests (`SHA-512(ciphertext || authTag)`).
 * Empty -> SHA-512(""). Single leaf -> leaf itself. Odd trailing node -> duplicated (`H(left || left)`).
 */
export function computeChunkMerkleRootSha512(leafDigests) {
  if (!leafDigests || leafDigests.length === 0) {
    return sha512Hex(Buffer.alloc(0))
  }
  let level = leafDigests.map((d) => Buffer.from(d))
  while (level.length > 1) {
    const next = []
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]
      const right = i + 1 < level.length ? level[i + 1] : left
      next.push(sha512Raw(Buffer.concat([left, right])))
    }
    level = next
  }
  return level[0].toString('hex')
}

/**
 * Canonical sorted-key JSON manifest signed by BOTH ML-DSA-65 and Ed25519.
 */
export function buildCanonicalManifestJson(envelope) {
  const ordered = {
    accountId: envelope.accountId,
    aead: envelope.aead,
    archiveId: envelope.archiveId,
    chunkCount: envelope.chunks.length,
    chunkMerkleRootSha512: envelope.chunkMerkleRootSha512,
    chunkSizeBytes: envelope.chunkSizeBytes,
    kdf: envelope.kdf,
    kem: envelope.kem,
    kemCiphertextSha512: sha512Hex(Buffer.from(envelope.kemCiphertextBase64, 'base64')),
    keyVersion: envelope.keyVersion,
    magic: envelope.magic,
    plaintextSha512: envelope.plaintextSha512,
    saltBase64: envelope.saltBase64,
    sig: envelope.sig,
    tenantId: envelope.tenantId,
    version: envelope.version,
    x25519EphemeralPubBase64: envelope.x25519EphemeralPubBase64,
  }
  return Buffer.from(JSON.stringify(ordered), 'utf8')
}

export function isXwmbe2Envelope(buf) {
  try {
    const text = toBuf(buf).toString('utf8').trim()
    if (!text.startsWith('{')) return false
    const parsed = JSON.parse(text)
    return parsed?.magic === XWMBE2_MAGIC && parsed?.version === XWMBE2_VERSION
  } catch {
    return false
  }
}

/**
 * Generates synthetic/fresh hybrid PQC recipient & signer keypairs in raw base64 format
 * compatible with Go stdlib `crypto/mlkem`, `crypto/ecdh`, `crypto/ed25519`, and `circl/sign/mldsa/mldsa65`.
 */
export function generateHybridRecipientKeypair() {
  const mlkem = generateKeyPairSync('ml-kem-1024')
  const x25519 = generateKeyPairSync('x25519')
  return {
    publicKey: {
      mlkem1024PubBase64: exportRawPublicBytes(mlkem.publicKey, MLKEM1024_SPKI_PREFIX, MLKEM1024_PUB_BYTES).toString('base64'),
      x25519PubBase64: exportRawPublicBytes(x25519.publicKey, X25519_SPKI_PREFIX, X25519_KEY_BYTES).toString('base64'),
    },
    privateKey: {
      mlkem1024SeedBase64: exportRawMlKemSeed(mlkem.privateKey).toString('base64'),
      x25519PrivBase64: exportRawX25519PrivateBytes(x25519.privateKey).toString('base64'),
    },
  }
}

export function generateHybridSignerKeypair() {
  const mldsa = generateKeyPairSync('ml-dsa-65')
  const ed25519 = generateKeyPairSync('ed25519')
  return {
    publicKey: {
      mldsa65PubBase64: exportRawPublicBytes(mldsa.publicKey, MLDSA65_SPKI_PREFIX, MLDSA65_PUB_BYTES).toString('base64'),
      ed25519PubBase64: exportRawPublicBytes(ed25519.publicKey, ED25519_SPKI_PREFIX, ED25519_PUB_BYTES).toString('base64'),
    },
    privateKey: {
      mldsa65SeedBase64: exportRawMlDsaSeed(mldsa.privateKey).toString('base64'),
      ed25519SeedBase64: exportRawEd25519Seed(ed25519.privateKey).toString('base64'),
    },
  }
}

function wrapDekWithRecoveryPassphrase(dek, passphrase, ctx, iterations = XWMBE2_RECOVERY_DEFAULT_ITERATIONS) {
  const safePass = typeof passphrase === 'string' ? passphrase : ''
  if (!safePass.trim()) {
    throw new Error('xwmbe2_invalid_recovery: recovery passphrase must be non-empty')
  }
  const safeIters = Math.max(XWMBE2_RECOVERY_MIN_ITERATIONS, Math.trunc(iterations))
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const wrapKey = pbkdf2Sync(Buffer.from(safePass, 'utf8'), salt, safeIters, DEK_BYTES, 'sha512')
  const cipher = createCipheriv(XWMBE2_AEAD, wrapKey, iv)
  cipher.setAAD(buildRecoveryAad(ctx))
  const wrappedDek = Buffer.concat([cipher.update(dek), cipher.final()])
  const authTag = cipher.getAuthTag()
  wrapKey.fill(0)
  return {
    kdf: XWMBE2_RECOVERY_KDF,
    iterations: safeIters,
    saltBase64: salt.toString('base64'),
    ivBase64: iv.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    wrappedDekBase64: wrappedDek.toString('base64'),
  }
}

function unwrapDekWithRecoveryPassphrase(recoverySlot, passphrase, ctx) {
  if (!recoverySlot || typeof recoverySlot !== 'object') {
    throw new Error('xwmbe2_recovery_missing: envelope has no recoverySlot')
  }
  if (recoverySlot.kdf !== XWMBE2_RECOVERY_KDF) {
    throw new Error('xwmbe2_recovery_invalid: unsupported recovery KDF')
  }
  const iterations = Number(recoverySlot.iterations)
  if (!Number.isInteger(iterations) || iterations < XWMBE2_RECOVERY_MIN_ITERATIONS) {
    throw new Error(`xwmbe2_recovery_invalid: iterations must be >= ${XWMBE2_RECOVERY_MIN_ITERATIONS}`)
  }
  const salt = Buffer.from(String(recoverySlot.saltBase64 || ''), 'base64')
  const iv = Buffer.from(String(recoverySlot.ivBase64 || ''), 'base64')
  const authTag = Buffer.from(String(recoverySlot.authTagBase64 || ''), 'base64')
  const wrappedDek = Buffer.from(String(recoverySlot.wrappedDekBase64 || ''), 'base64')
  if (salt.byteLength !== SALT_BYTES || iv.byteLength !== IV_BYTES || authTag.byteLength !== TAG_BYTES) {
    throw new Error('xwmbe2_recovery_invalid: invalid recovery slot parameter lengths')
  }
  const wrapKey = pbkdf2Sync(Buffer.from(String(passphrase || ''), 'utf8'), salt, iterations, DEK_BYTES, 'sha512')
  try {
    const decipher = createDecipheriv(XWMBE2_AEAD, wrapKey, iv)
    decipher.setAAD(buildRecoveryAad(ctx))
    decipher.setAuthTag(authTag)
    const dek = Buffer.concat([decipher.update(wrappedDek), decipher.final()])
    if (dek.byteLength !== DEK_BYTES) {
      throw new Error('xwmbe2_recovery_failed: unexpected unwrapped DEK length')
    }
    return dek
  } catch {
    throw new Error('xwmbe2_recovery_failed: invalid recovery passphrase or tampered recovery slot')
  } finally {
    wrapKey.fill(0)
  }
}

/**
 * Encrypts & signs a backup payload into an `XWMBE2` hybrid post-quantum envelope Buffer.
 * Never embeds private keys or recovery passphrase in the envelope or error messages.
 */
export function encryptBackupPayloadV2(plaintextBuffer, options = {}) {
  const plaintext = toBuf(plaintextBuffer)
  const ctx = {
    tenantId: assertContextString(options.tenantId, 'tenantId'),
    accountId: assertContextString(options.accountId, 'accountId'),
    archiveId: assertContextString(options.archiveId, 'archiveId'),
    keyVersion: assertContextString(options.keyVersion || 'v1', 'keyVersion'),
  }
  const chunkSizeBytes = Number.isInteger(options.chunkSizeBytes) && options.chunkSizeBytes > 0
    ? options.chunkSizeBytes
    : XWMBE2_DEFAULT_CHUNK_SIZE

  if (!options.recipientPublic) {
    throw new Error('xwmbe2_invalid_key: recipientPublic is required')
  }
  if (!options.signerPrivate) {
    throw new Error('xwmbe2_invalid_key: signerPrivate is required')
  }

  const recipientMlKemPub = importRawPublicKey(
    options.recipientPublic.mlkem1024PubBase64,
    MLKEM1024_SPKI_PREFIX,
    MLKEM1024_PUB_BYTES,
    'ML-KEM-1024',
  )
  const recipientX25519Pub = importRawPublicKey(
    options.recipientPublic.x25519PubBase64,
    X25519_SPKI_PREFIX,
    X25519_KEY_BYTES,
    'X25519',
  )
  const signerMlDsaPriv = importRawPrivateKey(
    options.signerPrivate.mldsa65SeedBase64,
    MLDSA65_PKCS8_SEED_PREFIX,
    MLDSA65_SEED_BYTES,
    'ML-DSA-65',
  )
  const signerEdPriv = importRawPrivateKey(
    options.signerPrivate.ed25519SeedBase64,
    ED25519_PKCS8_SEED_PREFIX,
    32,
    'Ed25519',
  )

  const { sharedKey: mlkemSS, ciphertext: kemCiphertext } = encapsulate(recipientMlKemPub)
  const ephX25519 = generateKeyPairSync('x25519')
  const x25519SS = diffieHellman({
    privateKey: ephX25519.privateKey,
    publicKey: recipientX25519Pub,
  })
  const ephPubRaw = exportRawPublicBytes(ephX25519.publicKey, X25519_SPKI_PREFIX, X25519_KEY_BYTES)
  const salt = randomBytes(SALT_BYTES)
  const dek = deriveDek(mlkemSS, x25519SS, salt, ctx)

  const chunks = []
  const leafDigests = []
  try {
    const totalChunks = plaintext.byteLength === 0
      ? 0
      : Math.ceil(plaintext.byteLength / chunkSizeBytes)

    for (let i = 0; i < totalChunks; i += 1) {
      const start = i * chunkSizeBytes
      const end = Math.min(start + chunkSizeBytes, plaintext.byteLength)
      const slice = plaintext.subarray(start, end)
      const isFinal = i === totalChunks - 1
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv(XWMBE2_AEAD, dek, iv)
      cipher.setAAD(buildChunkAad(ctx, i, isFinal))
      const ct = Buffer.concat([cipher.update(slice), cipher.final()])
      const authTag = cipher.getAuthTag()
      const ctAndTag = Buffer.concat([ct, authTag])
      const digest = sha512Raw(ctAndTag)
      leafDigests.push(digest)
      chunks.push({
        index: i,
        isFinal,
        ivBase64: iv.toString('base64'),
        authTagBase64: authTag.toString('base64'),
        ciphertextBase64: ct.toString('base64'),
        ciphertextSha512: digest.toString('hex'),
      })
    }

    const envelope = {
      magic: XWMBE2_MAGIC,
      version: XWMBE2_VERSION,
      kem: XWMBE2_KEM,
      kdf: XWMBE2_KDF,
      aead: XWMBE2_AEAD,
      chunkSizeBytes,
      sig: XWMBE2_SIG,
      keyVersion: ctx.keyVersion,
      tenantId: ctx.tenantId,
      accountId: ctx.accountId,
      archiveId: ctx.archiveId,
      saltBase64: salt.toString('base64'),
      kemCiphertextBase64: kemCiphertext.toString('base64'),
      x25519EphemeralPubBase64: ephPubRaw.toString('base64'),
      chunks,
      chunkMerkleRootSha512: computeChunkMerkleRootSha512(leafDigests),
      plaintextSha512: sha512Hex(plaintext),
    }

    const manifestBytes = buildCanonicalManifestJson(envelope)
    envelope.manifestSha512 = sha512Hex(manifestBytes)
    envelope.mlDsa65SigBase64 = sign(null, manifestBytes, signerMlDsaPriv).toString('base64')
    envelope.ed25519SigBase64 = sign(null, manifestBytes, signerEdPriv).toString('base64')

    if (typeof options.recoveryPassphrase === 'string' && options.recoveryPassphrase.trim()) {
      envelope.recoverySlot = wrapDekWithRecoveryPassphrase(
        dek,
        options.recoveryPassphrase,
        ctx,
        options.recoveryIterations,
      )
    }

    if (typeof options.vaultPqcKekRef === 'string' && options.vaultPqcKekRef.trim()) {
      envelope.vaultPqcKekRef = options.vaultPqcKekRef.trim()
    }

    return Buffer.from(`${JSON.stringify(envelope)}\n`, 'utf8')
  } finally {
    dek.fill(0)
    mlkemSS.fill(0)
    x25519SS.fill(0)
  }
}

/**
 * Verifies hybrid signatures (`ML-DSA-65 + Ed25519`), chunk Merkle root, per-chunk AAD/GCM tags,
 * ordering/finality, and plaintext SHA-512, then decrypts an `XWMBE2` envelope.
 * Supports unsealing via either `recipientPrivate` OR `recoveryPassphrase`.
 */
export function decryptBackupPayloadV2(encryptedBuffer, options = {}) {
  const raw = toBuf(encryptedBuffer)
  let envelope
  try {
    envelope = JSON.parse(raw.toString('utf8'))
  } catch {
    throw new Error('xwmbe2_decrypt_failed: invalid JSON envelope')
  }

  if (
    !envelope
    || typeof envelope !== 'object'
    || envelope.magic !== XWMBE2_MAGIC
    || envelope.version !== XWMBE2_VERSION
    || envelope.kem !== XWMBE2_KEM
    || envelope.kdf !== XWMBE2_KDF
    || envelope.aead !== XWMBE2_AEAD
    || envelope.sig !== XWMBE2_SIG
  ) {
    throw new Error('xwmbe2_decrypt_failed: unsupported or corrupted XWMBE2 header')
  }

  const ctx = {
    tenantId: assertContextString(envelope.tenantId, 'tenantId'),
    accountId: assertContextString(envelope.accountId, 'accountId'),
    archiveId: assertContextString(envelope.archiveId, 'archiveId'),
    keyVersion: assertContextString(envelope.keyVersion, 'keyVersion'),
  }

  if (options.expectedContext) {
    if (options.expectedContext.tenantId && options.expectedContext.tenantId !== ctx.tenantId) {
      throw new Error('xwmbe2_decrypt_failed: tenantId mismatch (cross-tenant replay rejected)')
    }
    if (options.expectedContext.accountId && options.expectedContext.accountId !== ctx.accountId) {
      throw new Error('xwmbe2_decrypt_failed: accountId mismatch (cross-account replay rejected)')
    }
    if (options.expectedContext.archiveId && options.expectedContext.archiveId !== ctx.archiveId) {
      throw new Error('xwmbe2_decrypt_failed: archiveId mismatch')
    }
    if (options.expectedContext.keyVersion && options.expectedContext.keyVersion !== ctx.keyVersion) {
      throw new Error('xwmbe2_decrypt_failed: keyVersion mismatch')
    }
  }

  if (!Array.isArray(envelope.chunks)) {
    throw new Error('xwmbe2_decrypt_failed: missing chunks array')
  }

  // 1. Validate chunk indices, finality, and compute Merkle root over raw leaf digests.
  const leafDigests = []
  for (let i = 0; i < envelope.chunks.length; i += 1) {
    const ch = envelope.chunks[i]
    if (!ch || ch.index !== i) {
      throw new Error(`xwmbe2_decrypt_failed: chunk ordering/truncation error at index ${i}`)
    }
    const expectFinal = i === envelope.chunks.length - 1
    if (Boolean(ch.isFinal) !== expectFinal) {
      throw new Error(`xwmbe2_decrypt_failed: chunk finality mismatch at index ${i}`)
    }
    const iv = Buffer.from(String(ch.ivBase64 || ''), 'base64')
    const authTag = Buffer.from(String(ch.authTagBase64 || ''), 'base64')
    const ct = Buffer.from(String(ch.ciphertextBase64 || ''), 'base64')
    if (iv.byteLength !== IV_BYTES || authTag.byteLength !== TAG_BYTES) {
      throw new Error(`xwmbe2_decrypt_failed: invalid chunk crypto parameter length at index ${i}`)
    }
    const digest = sha512Raw(Buffer.concat([ct, authTag]))
    if (digest.toString('hex') !== ch.ciphertextSha512) {
      throw new Error(`xwmbe2_decrypt_failed: chunk ${i} ciphertext SHA-512 mismatch`)
    }
    leafDigests.push(digest)
  }

  const computedMerkle = computeChunkMerkleRootSha512(leafDigests)
  if (
    typeof envelope.chunkMerkleRootSha512 !== 'string'
    || computedMerkle.length !== envelope.chunkMerkleRootSha512.length
    || !timingSafeEqual(Buffer.from(computedMerkle), Buffer.from(envelope.chunkMerkleRootSha512))
  ) {
    throw new Error('xwmbe2_decrypt_failed: chunk Merkle root mismatch')
  }

  // 2. Verify canonical manifest hash + BOTH hybrid signatures (ML-DSA-65 AND Ed25519).
  if (!options.signerPublic) {
    throw new Error('xwmbe2_decrypt_failed: signerPublic is required to verify hybrid signatures')
  }
  const manifestBytes = buildCanonicalManifestJson(envelope)
  const manifestSha = sha512Hex(manifestBytes)
  if (manifestSha !== envelope.manifestSha512) {
    throw new Error('xwmbe2_decrypt_failed: manifest SHA-512 mismatch')
  }

  const mlDsaSig = Buffer.from(String(envelope.mlDsa65SigBase64 || ''), 'base64')
  const edSig = Buffer.from(String(envelope.ed25519SigBase64 || ''), 'base64')
  if (mlDsaSig.byteLength !== MLDSA65_SIG_BYTES || edSig.byteLength !== ED25519_SIG_BYTES) {
    throw new Error('xwmbe2_decrypt_failed: invalid hybrid signature length')
  }

  const signerMlDsaPub = importRawPublicKey(
    options.signerPublic.mldsa65PubBase64,
    MLDSA65_SPKI_PREFIX,
    MLDSA65_PUB_BYTES,
    'ML-DSA-65',
  )
  const signerEdPub = importRawPublicKey(
    options.signerPublic.ed25519PubBase64,
    ED25519_SPKI_PREFIX,
    ED25519_PUB_BYTES,
    'Ed25519',
  )

  if (!verify(null, manifestBytes, signerMlDsaPub, mlDsaSig)) {
    throw new Error('xwmbe2_decrypt_failed: ML-DSA-65 signature verification failed')
  }
  if (!verify(null, manifestBytes, signerEdPub, edSig)) {
    throw new Error('xwmbe2_decrypt_failed: Ed25519 signature verification failed')
  }

  // 3. Derive/unwrap DEK via either hybrid KEM OR recovery passphrase slot.
  let dek
  if (options.recipientPrivate) {
    const kemCt = Buffer.from(String(envelope.kemCiphertextBase64 || ''), 'base64')
    if (kemCt.byteLength !== MLKEM1024_CT_BYTES) {
      throw new Error('xwmbe2_decrypt_failed: invalid ML-KEM-1024 ciphertext length')
    }
    const salt = Buffer.from(String(envelope.saltBase64 || ''), 'base64')
    if (salt.byteLength !== SALT_BYTES) {
      throw new Error('xwmbe2_decrypt_failed: invalid salt length')
    }
    const mlkemPriv = importRawPrivateKey(
      options.recipientPrivate.mlkem1024SeedBase64,
      MLKEM1024_PKCS8_SEED_PREFIX,
      MLKEM1024_SEED_BYTES,
      'ML-KEM-1024',
    )
    const x25519Priv = importRawPrivateKey(
      options.recipientPrivate.x25519PrivBase64,
      X25519_PKCS8_PREFIX,
      X25519_KEY_BYTES,
      'X25519',
    )
    const ephPub = importRawPublicKey(
      envelope.x25519EphemeralPubBase64,
      X25519_SPKI_PREFIX,
      X25519_KEY_BYTES,
      'X25519 ephemeral',
    )
    let mlkemSS
    let x25519SS
    try {
      mlkemSS = decapsulate(mlkemPriv, kemCt)
      x25519SS = diffieHellman({ privateKey: x25519Priv, publicKey: ephPub })
      dek = deriveDek(mlkemSS, x25519SS, salt, ctx)
    } catch {
      throw new Error('xwmbe2_decrypt_failed: hybrid KEM decapsulation failed (wrong recipient key)')
    } finally {
      mlkemSS?.fill(0)
      x25519SS?.fill(0)
    }
  } else if (typeof options.recoveryPassphrase === 'string') {
    dek = unwrapDekWithRecoveryPassphrase(envelope.recoverySlot, options.recoveryPassphrase, ctx)
  } else {
    throw new Error('xwmbe2_decrypt_failed: recipientPrivate or recoveryPassphrase is required')
  }

  // 4. Decrypt chunks with strict AAD binding and verify full plaintext SHA-512.
  const parts = []
  try {
    for (let i = 0; i < envelope.chunks.length; i += 1) {
      const ch = envelope.chunks[i]
      const iv = Buffer.from(ch.ivBase64, 'base64')
      const authTag = Buffer.from(ch.authTagBase64, 'base64')
      const ct = Buffer.from(ch.ciphertextBase64, 'base64')
      const decipher = createDecipheriv(XWMBE2_AEAD, dek, iv)
      decipher.setAAD(buildChunkAad(ctx, ch.index, Boolean(ch.isFinal)))
      decipher.setAuthTag(authTag)
      parts.push(Buffer.concat([decipher.update(ct), decipher.final()]))
    }
  } catch {
    throw new Error('xwmbe2_decrypt_failed: chunk GCM authentication failed (wrong key or tampered payload)')
  } finally {
    dek.fill(0)
  }

  const plaintext = Buffer.concat(parts)
  const actualPlaintextSha = sha512Hex(plaintext)
  if (actualPlaintextSha !== envelope.plaintextSha512) {
    throw new Error('xwmbe2_decrypt_failed: plaintext SHA-512 verification failed')
  }

  return {
    plaintext,
    metadata: {
      magic: envelope.magic,
      version: envelope.version,
      kem: envelope.kem,
      kdf: envelope.kdf,
      aead: envelope.aead,
      sig: envelope.sig,
      keyVersion: ctx.keyVersion,
      tenantId: ctx.tenantId,
      accountId: ctx.accountId,
      archiveId: ctx.archiveId,
      chunkCount: envelope.chunks.length,
      chunkSizeBytes: envelope.chunkSizeBytes,
      chunkMerkleRootSha512: envelope.chunkMerkleRootSha512,
      plaintextSha512: envelope.plaintextSha512,
      manifestSha512: envelope.manifestSha512,
      hasRecoverySlot: Boolean(envelope.recoverySlot),
      ...(typeof envelope.vaultPqcKekRef === 'string' ? { vaultPqcKekRef: envelope.vaultPqcKekRef } : {}),
    },
  }
}
