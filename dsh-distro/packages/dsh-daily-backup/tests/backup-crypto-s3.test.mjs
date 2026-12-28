import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  BACKUP_ENVELOPE_MAGIC,
  decryptBackupPayload,
  encryptBackupPayload,
  isEncryptedBackupEnvelope,
} from '../lib/backup-crypto.js'
import {
  buildS3ObjectUrl,
  createS3CompatClient,
} from '../lib/s3-compat-client.js'
import {
  listDailyBackups,
  pullDailyBackup,
  pushDailyBackup,
} from '../lib/cloud-backup-sync.js'

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

async function startMockS3Server() {
  const objects = new Map()
  const requests = []

  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)

    requests.push({
      method: req.method,
      path: url.pathname,
      query: url.search,
      host: req.headers.host,
      authorization: req.headers.authorization,
      contentSha256: req.headers['x-amz-content-sha256'],
      amzDate: req.headers['x-amz-date'],
    })

    // Verify SigV4 headers are present on every request
    const auth = String(req.headers.authorization || '')
    const payloadHash = String(req.headers['x-amz-content-sha256'] || '')
    const expectedHash = createHash('sha256').update(body).digest('hex')
    if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=') || payloadHash !== expectedHash) {
      res.statusCode = 403
      res.end('SignatureDoesNotMatch')
      return
    }

    // Path-style: /<bucket> or /<bucket>/<key>
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    const bucket = segments[0]
    const key = segments.slice(1).join('/')

    if (req.method === 'PUT' && bucket && key) {
      objects.set(`${bucket}/${key}`, {
        key,
        body,
        contentType: req.headers['content-type'] || 'application/octet-stream',
        etag: createHash('md5').update(body).digest('hex'),
        lastModified: new Date().toISOString(),
      })
      res.statusCode = 200
      res.setHeader('etag', `"${objects.get(`${bucket}/${key}`).etag}"`)
      res.end()
      return
    }

    if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') || ''
      const matched = []
      for (const [fullKey, obj] of objects.entries()) {
        if (!fullKey.startsWith(`${bucket}/`)) continue
        if (prefix && !obj.key.startsWith(prefix)) continue
        matched.push(obj)
      }
      const contentsXml = matched
        .map(
          (o) =>
            `<Contents><Key>${escapeXml(o.key)}</Key><Size>${o.body.byteLength}</Size><LastModified>${escapeXml(o.lastModified)}</LastModified><ETag>&quot;${escapeXml(o.etag)}&quot;</ETag></Contents>`,
        )
        .join('')
      const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${contentsXml}</ListBucketResult>`
      res.statusCode = 200
      res.setHeader('content-type', 'application/xml')
      res.end(xml)
      return
    }

    if (req.method === 'GET' && bucket && key) {
      const obj = objects.get(`${bucket}/${key}`)
      if (!obj) {
        res.statusCode = 404
        res.end('NoSuchKey')
        return
      }
      res.statusCode = 200
      res.setHeader('content-type', obj.contentType)
      res.setHeader('etag', `"${obj.etag}"`)
      res.end(obj.body)
      return
    }

    res.statusCode = 400
    res.end('BadRequest')
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

test('AES-256-GCM backup crypto round-trip, wrong-key fail-closed, tamper fail-closed, and zero key leakage', () => {
  const secretKey = 'super-secret-tenant-backup-passphrase-2026'
  const plaintext = Buffer.from('{"session":"sensitive-user-notes-xyz","count":42}', 'utf8')

  const encrypted = encryptBackupPayload(plaintext, secretKey, {
    tenantId: 'tenant-enc',
    date: '2026-12-28',
    filename: 'sessions.json',
  })

  assert.equal(isEncryptedBackupEnvelope(encrypted), true)
  const rawStr = encrypted.toString('utf8')
  assert.ok(rawStr.includes(BACKUP_ENVELOPE_MAGIC))
  // Plaintext and encryption key must NEVER appear in envelope
  assert.ok(!rawStr.includes('sensitive-user-notes-xyz'))
  assert.ok(!rawStr.includes(secretKey))

  // Valid decryption round-trip
  const decrypted = decryptBackupPayload(encrypted, secretKey)
  assert.equal(decrypted.plaintext.toString('utf8'), plaintext.toString('utf8'))
  assert.equal(decrypted.metadata.tenantId, 'tenant-enc')
  assert.equal(decrypted.metadata.alg, 'aes-256-gcm')
  assert.equal(decrypted.metadata.kdf, 'hkdf-sha256')

  // Wrong key fails closed without leaking key
  assert.throws(
    () => decryptBackupPayload(encrypted, 'wrong-key-material'),
    (err) => {
      assert.match(err.message, /backup_decrypt_failed/)
      assert.ok(!err.message.includes('wrong-key-material'))
      return true
    },
  )

  // Tampered ciphertext fails closed
  const parsed = JSON.parse(rawStr)
  const tamperedCipher = Buffer.from(parsed.ciphertextBase64, 'base64')
  tamperedCipher[0] ^= 0xff
  const tamperedEnv = Buffer.from(JSON.stringify({
    ...parsed,
    ciphertextBase64: tamperedCipher.toString('base64'),
  }))
  assert.throws(() => decryptBackupPayload(tamperedEnv, secretKey), /ciphertext SHA-256/)

  // Tampered auth tag (with intact ciphertext) fails GCM authentication
  const tamperedTag = Buffer.from(parsed.authTagBase64, 'base64')
  tamperedTag[0] ^= 0xff
  const tamperedTagEnv = Buffer.from(JSON.stringify({
    ...parsed,
    authTagBase64: tamperedTag.toString('base64'),
  }))
  assert.throws(() => decryptBackupPayload(tamperedTagEnv, secretKey), /authentication tag/)

  // Missing key fails closed
  assert.throws(() => encryptBackupPayload(plaintext, ''), /backup_encryption_key_missing/)
})

test('S3-compatible SigV4 client supports PUT/LIST/GET (path-style & virtual-host URLs) and juicefs+s3 encrypted dual-write with zero plaintext at rest', async () => {
  const mockS3 = await startMockS3Server()
  const root = mkdtempSync(join(tmpdir(), 'dsh-backup-dual-'))
  try {
    // Verify virtual-host URL builder as well as path-style
    const vhost = buildS3ObjectUrl(
      { endpoint: 'https://s3.us-east-1.amazonaws.com', bucket: 'xworkmate-backups', forcePathStyle: false },
      'tenants/t1/backups/2026-12-28/a.xwbak.enc',
    )
    assert.equal(vhost.host, 'xworkmate-backups.s3.us-east-1.amazonaws.com')
    assert.equal(vhost.canonicalUri, '/tenants/t1/backups/2026-12-28/a.xwbak.enc')

    // Direct S3 client PUT / LIST / GET
    const s3 = createS3CompatClient({
      endpoint: mockS3.endpoint,
      bucket: 'xworkmate-backups',
      region: 'auto',
      forcePathStyle: true,
      accessKeyId: 'AKIA_TEST_KEY',
      secretAccessKey: 'SECRET_TEST_KEY_987654',
    })
    await s3.putObject('probe/hello.txt', Buffer.from('hello-s3'), 'text/plain')
    const listedProbe = await s3.listObjects('probe/')
    assert.equal(listedProbe.length, 1)
    assert.equal(listedProbe[0].key, 'probe/hello.txt')
    const gotProbe = await s3.getObject('probe/hello.txt')
    assert.equal(gotProbe.found, true)
    assert.equal(gotProbe.body.toString('utf8'), 'hello-s3')

    // Cloud Web juicefs+s3 encrypted dual-write
    const cloudCtx = {
      get(key) {
        if (key !== 'svcplusAccount') return undefined
        return {
          getTenantSessionContext: () => ({
            authenticated: true,
            tenantId: 'tenant-dual',
            edition: 'cloud-web',
            bridgeServerUrl: 'https://bridge.svc.plus',
          }),
        }
      },
    }
    const env = {
      XWORKMATE_RUNTIME_EDITION: 'cloud-web',
      XWORKMATE_WORKSPACES_ROOT: root,
      XWORKMATE_BACKUP_STORAGE_MODE: 'juicefs+s3',
      XWORKMATE_BACKUP_S3_ENDPOINT: mockS3.endpoint,
      XWORKMATE_BACKUP_S3_BUCKET: 'xworkmate-backups',
      XWORKMATE_BACKUP_S3_REGION: 'auto',
      XWORKMATE_BACKUP_S3_FORCE_PATH_STYLE: 'true',
      XWORKMATE_BACKUP_S3_ACCESS_KEY_ID: 'AKIA_TEST_KEY',
      XWORKMATE_BACKUP_S3_SECRET_ACCESS_KEY: 'SECRET_TEST_KEY_987654',
      XWORKMATE_BACKUP_ENCRYPTION_KEY: 'tenant-dual-enc-key-2026',
    }

    // requireEncryption without key fails closed before any write
    await assert.rejects(
      pushDailyBackup(cloudCtx, {
        date: '2026-12-28',
        filename: 'must-encrypt.json',
        content: 'top-secret',
        requireEncryption: true,
        env: { ...env, XWORKMATE_BACKUP_ENCRYPTION_KEY: '' },
      }),
      /backup_encryption_key_missing/,
    )

    const secretPlaintext = 'TOP_SECRET_WORKSPACE_BACKUP_PAYLOAD_2026'
    const pushed = await pushDailyBackup(cloudCtx, {
      date: '2026-12-28',
      filename: 'daily.tar.gz',
      content: secretPlaintext,
      env,
    })

    assert.equal(pushed.storageMode, 'juicefs+s3')
    assert.equal(pushed.encrypted, true)
    assert.equal(pushed.filename, 'daily.tar.gz.xwbak.enc')
    assert.ok(pushed.mountPath)
    assert.equal(pushed.s3Key, 'tenants/tenant-dual/backups/2026-12-28/daily.tar.gz.xwbak.enc')

    // Confirm ZERO plaintext on JuiceFS disk AND ZERO plaintext in S3 object store!
    const rawDisk = readFileSync(pushed.mountPath, 'utf8')
    assert.ok(rawDisk.includes(BACKUP_ENVELOPE_MAGIC))
    assert.ok(!rawDisk.includes(secretPlaintext))
    assert.ok(!rawDisk.includes('tenant-dual-enc-key-2026'))

    const rawS3Obj = mockS3.objects.get(`xworkmate-backups/${pushed.s3Key}`)
    assert.ok(rawS3Obj)
    assert.ok(!rawS3Obj.body.toString('utf8').includes(secretPlaintext))
    assert.ok(!rawS3Obj.body.toString('utf8').includes('tenant-dual-enc-key-2026'))

    // List merges both sources
    const listed = await listDailyBackups(cloudCtx, { date: '2026-12-28', env })
    assert.equal(listed.backups.length, 1)
    assert.deepEqual(listed.backups[0].sources, ['juicefs', 's3-compatible'])

    // Pull from juicefs+s3 decrypts & verifies plaintextSha256
    const pulled = await pullDailyBackup(cloudCtx, {
      date: '2026-12-28',
      filename: 'daily.tar.gz',
      expectedSha256: pushed.plaintextSha256,
      env,
    })
    assert.equal(pulled.found, true)
    assert.equal(pulled.encrypted, true)
    assert.equal(pulled.content.toString('utf8'), secretPlaintext)

    // Pull directly in s3-compatible-only mode also decrypts cleanly
    const pulledS3Only = await pullDailyBackup(cloudCtx, {
      date: '2026-12-28',
      filename: 'daily.tar.gz',
      storageMode: 's3-compatible',
      expectedSha256: pushed.plaintextSha256,
      env,
    })
    assert.equal(pulledS3Only.found, true)
    assert.equal(pulledS3Only.content.toString('utf8'), secretPlaintext)

    // Verify SigV4 Authorization & x-amz-content-sha256 were sent on every S3 request
    assert.ok(mockS3.requests.length >= 4)
    assert.ok(mockS3.requests.every((r) => String(r.authorization).startsWith('AWS4-HMAC-SHA256 ')))
    assert.ok(mockS3.requests.every((r) => /^[a-f0-9]{64}$/.test(String(r.contentSha256))))
  } finally {
    await mockS3.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('Desktop encrypted backup push/pull via /acp/rpc requires ZERO S3/R2 env vars and transmits only ciphertext', async () => {
  const zeroS3Env = {}
  const stored = new Map()
  const ctx = {
    get(key) {
      if (key !== 'svcplusAccount') return undefined
      return {
        getTenantSessionContext: () => ({
          authenticated: true,
          tenantId: 'tenant-desktop',
          edition: 'desktop',
          bridgeServerUrl: 'https://bridge.svc.plus',
        }),
        getCloudSyncStatus: () => ({
          enabled: true,
          edition: 'desktop',
          tenantId: 'tenant-desktop',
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

  const secretPlain = 'DESKTOP_PRIVATE_CONVERSATION_ARCHIVE'
  const encKey = 'desktop-local-e2ee-key-2026'

  const pushed = await pushDailyBackup(ctx, {
    date: '2026-12-28',
    filename: 'desktop-archive.tar.gz',
    content: secretPlain,
    encryptionKey: encKey,
    requireEncryption: true,
    env: zeroS3Env,
  })

  assert.equal(pushed.transport, 'desktop-bridge-rpc')
  assert.equal(pushed.encrypted, true)
  assert.equal(pushed.filename, 'desktop-archive.tar.gz.xwbak.enc')

  // Wire payload sent to bridge contains zero plaintext and zero key
  const wireEntry = stored.get('2026-12-28/desktop-archive.tar.gz.xwbak.enc')
  const wireText = Buffer.from(wireEntry.contentBase64, 'base64').toString('utf8')
  assert.ok(wireText.includes(BACKUP_ENVELOPE_MAGIC))
  assert.ok(!wireText.includes(secretPlain))
  assert.ok(!wireText.includes(encKey))

  const pulled = await pullDailyBackup(ctx, {
    date: '2026-12-28',
    filename: 'desktop-archive.tar.gz',
    encryptionKey: encKey,
    expectedSha256: pushed.plaintextSha256,
    env: zeroS3Env,
  })
  assert.equal(pulled.found, true)
  assert.equal(pulled.encrypted, true)
  assert.equal(pulled.content.toString('utf8'), secretPlain)
})
