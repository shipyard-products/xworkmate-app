import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  XWMBE2_AEAD,
  XWMBE2_KDF,
  XWMBE2_KEM,
  XWMBE2_MAGIC,
  XWMBE2_SIG,
  XWMBE2_VERSION,
  decryptBackupPayload,
  decryptBackupPayloadV2,
  encryptBackupPayload,
  encryptBackupPayloadV2,
  generateHybridRecipientKeypair,
  generateHybridSignerKeypair,
  isXwmbe2Envelope,
} from '../lib/backup-crypto.js'
import { pullDailyBackup, pushDailyBackup } from '../lib/cloud-backup-sync.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FIXTURE_PATH = join(__dirname, 'fixtures', 'xwmbe2_vector.json')

test('Go -> Node XWMBE2 cross-language interoperability (fixture decrypt, dual sig verify, recovery slot)', () => {
  const vector = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'))
  const expectedPlaintext = Buffer.from(vector.plaintextBase64, 'base64')
  const envelopeBuf = Buffer.from(JSON.stringify(vector.envelope), 'utf8')

  assert.equal(isXwmbe2Envelope(envelopeBuf), true)

  // 1. Decrypt with hybrid KEM private keys + verify ML-DSA-65 & Ed25519 signatures from Go
  const dec = decryptBackupPayloadV2(envelopeBuf, {
    recipientPrivate: vector.recipientPrivateTestOnly,
    signerPublic: vector.signerPublic,
    expectedContext: {
      tenantId: vector.context.tenantId,
      accountId: vector.context.accountId,
      archiveId: vector.context.archiveId,
      keyVersion: vector.context.keyVersion,
    },
  })
  assert.equal(dec.plaintext.toString('utf8'), expectedPlaintext.toString('utf8'))
  assert.equal(dec.metadata.magic, XWMBE2_MAGIC)
  assert.equal(dec.metadata.version, XWMBE2_VERSION)
  assert.equal(dec.metadata.kem, XWMBE2_KEM)
  assert.equal(dec.metadata.kdf, XWMBE2_KDF)
  assert.equal(dec.metadata.aead, XWMBE2_AEAD)
  assert.equal(dec.metadata.sig, XWMBE2_SIG)
  assert.equal(dec.metadata.chunkCount, 3)
  assert.equal(dec.metadata.hasRecoverySlot, true)

  // 2. Unseal the same Go-generated envelope via recovery passphrase dual-unseal slot
  const recovered = decryptBackupPayloadV2(envelopeBuf, {
    recoveryPassphrase: vector.recoveryPassphrase,
    signerPublic: vector.signerPublic,
  })
  assert.equal(recovered.plaintext.toString('utf8'), expectedPlaintext.toString('utf8'))

  // 3. Wrong recovery passphrase fails closed
  assert.throws(
    () =>
      decryptBackupPayloadV2(envelopeBuf, {
        recoveryPassphrase: 'wrong-passphrase-value',
        signerPublic: vector.signerPublic,
      }),
    /xwmbe2_recovery_failed/,
  )
})

test('XWMBE2 multi-chunk round-trip, tamper/reorder/truncation/replay/wrong-key rejections, and zero private key leakage', () => {
  const recipient = generateHybridRecipientKeypair()
  const signer = generateHybridSignerKeypair()
  const otherRecipient = generateHybridRecipientKeypair()
  const otherSigner = generateHybridSignerKeypair()
  const recoveryPassphrase = 'correct-horse-battery-staple-pqc-2026'

  // 5-chunk plaintext to exercise odd Merkle tree promotion as well
  const plaintext = Buffer.from('A'.repeat(64) + 'B'.repeat(64) + 'C'.repeat(64) + 'D'.repeat(64) + 'E'.repeat(17))
  const ctx = {
    tenantId: 'tenant-pqc-1',
    accountId: 'account-pqc-1',
    archiveId: 'archive-2026-12-29-01',
    keyVersion: 'v2',
  }

  const encBuf = encryptBackupPayloadV2(plaintext, {
    ...ctx,
    chunkSizeBytes: 64,
    recipientPublic: recipient.publicKey,
    signerPrivate: signer.privateKey,
    recoveryPassphrase,
    recoveryIterations: 12_000,
    vaultPqcKekRef: 'vault://kv/prod/users/tenant-pqc-1/account-pqc-1/pqc-kek',
  })

  const rawText = encBuf.toString('utf8')
  assert.ok(!rawText.includes(recoveryPassphrase))
  assert.ok(!rawText.includes(recipient.privateKey.mlkem1024SeedBase64))
  assert.ok(!rawText.includes(recipient.privateKey.x25519PrivBase64))
  assert.ok(!rawText.includes(signer.privateKey.mldsa65SeedBase64))
  assert.ok(!rawText.includes(plaintext.toString('utf8').slice(0, 32)))

  // Valid round-trip (KEM)
  const dec = decryptBackupPayloadV2(encBuf, {
    recipientPrivate: recipient.privateKey,
    signerPublic: signer.publicKey,
    expectedContext: ctx,
  })
  assert.equal(dec.plaintext.toString('utf8'), plaintext.toString('utf8'))
  assert.equal(dec.metadata.chunkCount, 5)
  assert.equal(dec.metadata.vaultPqcKekRef, 'vault://kv/prod/users/tenant-pqc-1/account-pqc-1/pqc-kek')

  // Valid round-trip (recovery slot)
  const decRec = decryptBackupPayloadV2(encBuf, {
    recoveryPassphrase,
    signerPublic: signer.publicKey,
  })
  assert.equal(decRec.plaintext.toString('utf8'), plaintext.toString('utf8'))

  const parsed = JSON.parse(rawText)

  // Tampered chunk ciphertext rejected
  const tamperedChunk = structuredClone(parsed)
  const ctBytes = Buffer.from(tamperedChunk.chunks[1].ciphertextBase64, 'base64')
  ctBytes[0] ^= 0xff
  tamperedChunk.chunks[1].ciphertextBase64 = ctBytes.toString('base64')
  assert.throws(
    () => decryptBackupPayloadV2(Buffer.from(JSON.stringify(tamperedChunk)), {
      recipientPrivate: recipient.privateKey,
      signerPublic: signer.publicKey,
    }),
    /ciphertext SHA-512 mismatch/,
  )

  // Reordered chunks rejected
  const reordered = structuredClone(parsed)
  ;[reordered.chunks[0], reordered.chunks[1]] = [reordered.chunks[1], reordered.chunks[0]]
  assert.throws(
    () => decryptBackupPayloadV2(Buffer.from(JSON.stringify(reordered)), {
      recipientPrivate: recipient.privateKey,
      signerPublic: signer.publicKey,
    }),
    /ordering\/truncation/,
  )

  // Truncated chunk rejected
  const truncated = structuredClone(parsed)
  truncated.chunks = truncated.chunks.slice(0, 3)
  assert.throws(
    () => decryptBackupPayloadV2(Buffer.from(JSON.stringify(truncated)), {
      recipientPrivate: recipient.privateKey,
      signerPublic: signer.publicKey,
    }),
    /finality mismatch|Merkle root mismatch/,
  )

  // Cross-account context replay rejected
  assert.throws(
    () => decryptBackupPayloadV2(encBuf, {
      recipientPrivate: recipient.privateKey,
      signerPublic: signer.publicKey,
      expectedContext: { ...ctx, accountId: 'other-account' },
    }),
    /cross-account replay/,
  )

  // Wrong recipient key rejected
  assert.throws(
    () => decryptBackupPayloadV2(encBuf, {
      recipientPrivate: otherRecipient.privateKey,
      signerPublic: signer.publicKey,
    }),
    /chunk GCM authentication failed|decapsulation failed/,
  )

  // Wrong signer public key rejected (hybrid signature check)
  assert.throws(
    () => decryptBackupPayloadV2(encBuf, {
      recipientPrivate: recipient.privateKey,
      signerPublic: otherSigner.publicKey,
    }),
    /ML-DSA-65 signature verification failed|Ed25519 signature verification failed/,
  )

  // Single-signature tamper (flip 1 byte in Ed25519 while keeping ML-DSA-65 intact) rejected
  const edTampered = structuredClone(parsed)
  const edBytes = Buffer.from(edTampered.ed25519SigBase64, 'base64')
  edBytes[0] ^= 0xff
  edTampered.ed25519SigBase64 = edBytes.toString('base64')
  assert.throws(
    () => decryptBackupPayloadV2(Buffer.from(JSON.stringify(edTampered)), {
      recipientPrivate: recipient.privateKey,
      signerPublic: signer.publicKey,
    }),
    /Ed25519 signature verification failed/,
  )

  // Single-signature tamper (flip 1 byte in ML-DSA-65 while keeping Ed25519 intact) rejected
  const dsaTampered = structuredClone(parsed)
  const dsaBytes = Buffer.from(dsaTampered.mlDsa65SigBase64, 'base64')
  dsaBytes[0] ^= 0xff
  dsaTampered.mlDsa65SigBase64 = dsaBytes.toString('base64')
  assert.throws(
    () => decryptBackupPayloadV2(Buffer.from(JSON.stringify(dsaTampered)), {
      recipientPrivate: recipient.privateKey,
      signerPublic: signer.publicKey,
    }),
    /ML-DSA-65 signature verification failed/,
  )
})

test('Legacy XWMBE1 read-only decrypt remains compatible alongside optional pqcArchiveV2 cloud-backup-sync push/pull', async () => {
  // 1. Legacy XWMBE1 decrypt compatibility
  const legacyEnc = encryptBackupPayload(Buffer.from('legacy-archive-data'), 'legacy-key-2026', {
    tenantId: 'tenant-legacy',
    date: '2026-12-01',
    filename: 'old.tar.gz',
  })
  const legacyDec = decryptBackupPayload(legacyEnc, 'legacy-key-2026')
  assert.equal(legacyDec.plaintext.toString('utf8'), 'legacy-archive-data')

  // 2. Opt-in pqcArchiveV2 through cloud-backup-sync desktop RPC with Vault pqc-kek ref
  const recipient = generateHybridRecipientKeypair()
  const signer = generateHybridSignerKeypair()
  const stored = new Map()
  const ctx = {
    get(key) {
      if (key !== 'svcplusAccount') return undefined
      return {
        getTenantSessionContext: () => ({
          authenticated: true,
          tenantId: 'tenant-pqc',
          userId: 'user-pqc',
          edition: 'desktop',
          bridgeServerUrl: 'https://bridge.svc.plus',
        }),
        getCloudSyncStatus: () => ({
          enabled: true,
          edition: 'desktop',
          tenantId: 'tenant-pqc',
        }),
        async invokeCloudSync(method, params) {
          if (method === 'xworkmate.sync.backup.push') {
            stored.set(`${params.date}/${params.filename}`, params)
            return { ok: true, sha256: params.sha256 }
          }
          if (method === 'xworkmate.sync.backup.pull') {
            const item = stored.get(`${params.date}/${params.filename}`)
            return item ? { found: true, contentBase64: item.contentBase64, sha256: item.sha256 } : { found: false }
          }
          throw new Error(`unexpected method: ${method}`)
        },
      }
    },
  }

  const pushed = await pushDailyBackup(ctx, {
    date: '2026-12-29',
    filename: 'pqc-backup.tar.gz',
    content: 'SENSITIVE_PQC_BACKUP_PAYLOAD',
    pqcArchiveV2: true,
    pqcOptions: {
      accountId: 'user-pqc',
      recipientPublic: recipient.publicKey,
      signerPrivate: signer.privateKey,
    },
    env: { XWORKMATE_VAULT_ENV: 'prod' },
  })
  assert.equal(pushed.envelopeVersion, 2)
  assert.equal(pushed.vaultPqcKekRef, 'vault://kv/prod/users/tenant-pqc/user-pqc/pqc-kek')

  const pulled = await pullDailyBackup(ctx, {
    date: '2026-12-29',
    filename: 'pqc-backup.tar.gz',
    pqcOptions: {
      recipientPrivate: recipient.privateKey,
      signerPublic: signer.publicKey,
    },
    env: {},
  })
  assert.equal(pulled.found, true)
  assert.equal(pulled.envelopeVersion, 2)
  assert.equal(pulled.vaultPqcKekRef, 'vault://kv/prod/users/tenant-pqc/user-pqc/pqc-kek')
  assert.equal(pulled.content.toString('utf8'), 'SENSITIVE_PQC_BACKUP_PAYLOAD')
})
