import { createHash, createHmac } from 'node:crypto'

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

function hmacSha256(key, data) {
  return createHmac('sha256', key).update(data).digest()
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function encodeS3Path(key) {
  return String(key || '')
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/')
}

function formatAmzDate(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  }
}

function redactCredentials(message, secrets) {
  let out = String(message || 'S3 request failed')
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 4) {
      out = out.split(s).join('[REDACTED]')
    }
  }
  return out
}

function decodeXmlEntities(text) {
  return String(text || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function extractXmlTag(block, tag) {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)
  const match = re.exec(block)
  return match ? decodeXmlEntities(match[1]) : null
}

export function parseListObjectsV2Xml(xml) {
  const items = []
  const contentRe = /<Contents>([\s\S]*?)<\/Contents>/g
  let match
  while ((match = contentRe.exec(xml)) !== null) {
    const block = match[1]
    const key = extractXmlTag(block, 'Key')
    if (!key) continue
    const sizeRaw = extractXmlTag(block, 'Size')
    const lastModified = extractXmlTag(block, 'LastModified')
    const etagRaw = extractXmlTag(block, 'ETag')
    items.push({
      key,
      size: sizeRaw ? Number(sizeRaw) : 0,
      lastModified: lastModified || null,
      etag: etagRaw ? etagRaw.replace(/^"|"$/g, '') : null,
    })
  }
  const truncated = extractXmlTag(xml, 'IsTruncated') === 'true'
  const nextContinuationToken = extractXmlTag(xml, 'NextContinuationToken')
  return {
    objects: items,
    isTruncated: truncated,
    nextContinuationToken: nextContinuationToken || null,
  }
}

export function resolveS3CompatConfig(options = {}, env = process.env) {
  const endpoint = String(
    options.endpoint
    || env.XWORKMATE_BACKUP_S3_ENDPOINT
    || env.XWORKMATE_R2_ENDPOINT
    || '',
  ).trim().replace(/\/+$/, '')

  const bucket = String(
    options.bucket
    || env.XWORKMATE_BACKUP_S3_BUCKET
    || env.XWORKMATE_R2_BUCKET
    || '',
  ).trim()

  const region = String(
    options.region
    || env.XWORKMATE_BACKUP_S3_REGION
    || 'auto',
  ).trim() || 'auto'

  const forcePathStyle = typeof options.forcePathStyle === 'boolean'
    ? options.forcePathStyle
    : String(env.XWORKMATE_BACKUP_S3_FORCE_PATH_STYLE ?? 'true').trim().toLowerCase() !== 'false'

  const accessKeyId = String(
    options.accessKeyId
    || env.XWORKMATE_BACKUP_S3_ACCESS_KEY_ID
    || '',
  ).trim()

  const secretAccessKey = String(
    options.secretAccessKey
    || env.XWORKMATE_BACKUP_S3_SECRET_ACCESS_KEY
    || '',
  ).trim()

  const sessionToken = String(
    options.sessionToken
    || env.XWORKMATE_BACKUP_S3_SESSION_TOKEN
    || '',
  ).trim() || null

  return {
    endpoint,
    bucket,
    region,
    forcePathStyle,
    accessKeyId,
    secretAccessKey,
    sessionToken,
    configured: Boolean(endpoint && bucket && accessKeyId && secretAccessKey),
  }
}

export function buildS3ObjectUrl(config, key = '', queryParams = {}) {
  const base = new URL(config.endpoint)
  const cleanKey = String(key || '').replace(/^\/+/, '')
  let host
  let pathname

  if (config.forcePathStyle) {
    host = base.host
    const basePath = base.pathname.replace(/\/+$/, '')
    const encodedBucket = encodeRfc3986(config.bucket)
    pathname = cleanKey
      ? `${basePath}/${encodedBucket}/${encodeS3Path(cleanKey)}`
      : `${basePath}/${encodedBucket}`
  } else {
    host = `${config.bucket}.${base.host}`
    const basePath = base.pathname.replace(/\/+$/, '')
    pathname = cleanKey
      ? `${basePath}/${encodeS3Path(cleanKey)}`
      : `${basePath}/`
  }
  if (!pathname.startsWith('/')) pathname = `/${pathname}`

  const sortedQuery = Object.entries(queryParams)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(String(v))])
    .sort(([aK, aV], [bK, bV]) => (aK === bK ? aV.localeCompare(bV) : aK.localeCompare(bK)))
  const canonicalQuery = sortedQuery.map(([k, v]) => `${k}=${v}`).join('&')

  const url = `${base.protocol}//${host}${pathname}${canonicalQuery ? `?${canonicalQuery}` : ''}`
  return { url, host, canonicalUri: pathname, canonicalQuery }
}

export function signAwsV4Request({
  method,
  host,
  canonicalUri,
  canonicalQuery,
  region,
  accessKeyId,
  secretAccessKey,
  sessionToken = null,
  body = Buffer.alloc(0),
  contentType = null,
  now = new Date(),
}) {
  const { amzDate, dateStamp } = formatAmzDate(now)
  const payloadHash = sha256Hex(body)
  const headersToSign = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  }
  if (contentType) {
    headersToSign['content-type'] = contentType
  }
  if (sessionToken) {
    headersToSign['x-amz-security-token'] = sessionToken
  }

  const headerKeys = Object.keys(headersToSign).sort()
  const canonicalHeaders = headerKeys.map((k) => `${k}:${headersToSign[k]}\n`).join('')
  const signedHeaders = headerKeys.join(';')

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256(kDate, region)
  const kService = hmacSha256(kRegion, 's3')
  const kSigning = hmacSha256(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  return {
    ...headersToSign,
    authorization,
  }
}

/**
 * Pure Node (`node:crypto` + native `fetch`) AWS SigV4 S3-compatible object storage client.
 * Works with Cloudflare R2, AWS S3, MinIO, Aliyun OSS, Tencent COS, Backblaze B2, Garage, RustFS.
 */
export function createS3CompatClient(options = {}, env = process.env) {
  const config = resolveS3CompatConfig(options, env)
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const nowFn = options.now ?? (() => new Date())
  const secrets = [config.accessKeyId, config.secretAccessKey, config.sessionToken]

  if (!config.configured) {
    throw new Error('s3_unconfigured: endpoint, bucket, accessKeyId, and secretAccessKey are required')
  }

  async function signedFetch(method, key, { body = Buffer.alloc(0), contentType = null, query = {} } = {}) {
    const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body)
    const { url, host, canonicalUri, canonicalQuery } = buildS3ObjectUrl(config, key, query)
    const headers = signAwsV4Request({
      method,
      host,
      canonicalUri,
      canonicalQuery,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      sessionToken: config.sessionToken,
      body: bodyBuf,
      contentType,
      now: nowFn(),
    })

    try {
      return await fetchFn(url, {
        method,
        headers,
        ...(method === 'PUT' || method === 'POST' ? { body: bodyBuf } : {}),
      })
    } catch (error) {
      throw new Error(redactCredentials(error instanceof Error ? error.message : String(error), secrets))
    }
  }

  return {
    config: {
      endpoint: config.endpoint,
      bucket: config.bucket,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
    },

    async putObject(key, body, contentType = 'application/octet-stream') {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
      const resp = await signedFetch('PUT', key, { body: buf, contentType })
      if (!resp.ok) {
        const text = await resp.text().catch(() => '')
        throw new Error(redactCredentials(`S3 putObject failed (HTTP ${resp.status}): ${text.slice(0, 200)}`, secrets))
      }
      const etag = resp.headers.get('etag')?.replace(/^"|"$/g, '') ?? null
      return {
        key,
        etag,
        status: resp.status,
        sha256: sha256Hex(buf),
        size: buf.byteLength,
      }
    },

    async getObject(key) {
      const resp = await signedFetch('GET', key)
      if (resp.status === 404) {
        return { found: false, body: null, contentType: null, etag: null }
      }
      if (!resp.ok) {
        const text = await resp.text().catch(() => '')
        throw new Error(redactCredentials(`S3 getObject failed (HTTP ${resp.status}): ${text.slice(0, 200)}`, secrets))
      }
      const arrayBuf = await resp.arrayBuffer()
      return {
        found: true,
        body: Buffer.from(arrayBuf),
        contentType: resp.headers.get('content-type') ?? null,
        etag: resp.headers.get('etag')?.replace(/^"|"$/g, '') ?? null,
      }
    },

    async listObjects(prefix = '') {
      const allObjects = []
      let continuationToken = null
      do {
        const query = {
          'list-type': '2',
          ...(prefix ? { prefix } : {}),
          ...(continuationToken ? { 'continuation-token': continuationToken } : {}),
        }
        const resp = await signedFetch('GET', '', { query })
        if (!resp.ok) {
          const text = await resp.text().catch(() => '')
          throw new Error(redactCredentials(`S3 listObjects failed (HTTP ${resp.status}): ${text.slice(0, 200)}`, secrets))
        }
        const xml = await resp.text()
        const parsed = parseListObjectsV2Xml(xml)
        allObjects.push(...parsed.objects)
        continuationToken = parsed.isTruncated ? parsed.nextContinuationToken : null
      } while (continuationToken)
      return allObjects
    },
  }
}
