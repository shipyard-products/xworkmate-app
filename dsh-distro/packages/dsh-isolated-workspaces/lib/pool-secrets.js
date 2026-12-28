/**
 * 公共资源池自有 MCP 独立凭据库（0600）。
 *
 * 安全红线：
 * 1. 仅存储于 `<mainHome>/plugin-data/dsh-isolated-workspaces/resource-pool/mcp-secrets.json`（权限 0600），
 *    绝不写入 `resource-center.json`、`packages.json`、公开目录响应、脱敏清单或日志。
 * 2. 公开读接口 `getSecretSummary` 只返回键名列表与时间戳，永不返回明文值。
 * 3. AI 写入严禁明文传参，只能通过盲输密钥保险箱（`secret-vault.js` `secretHandle`）单次消费写入并粉碎。
 * 4. 阻断 `DSH_*`、`NODE_OPTIONS`、`LD_PRELOAD`、`PATH` 等宿主/进程注入环境变量与危险 HTTP 头。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const stat = p => fs.lstatSync(p, { throwIfNoEntry: false })
const same = (a, b) => path.relative(a, b) === ''

const ENTRY_ID_RE = /^pool:mcp:[A-Za-z0-9._:%-]{1,200}$/
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const HEADER_KEY_RE = /^[A-Za-z0-9-]{1,128}$/

const FORBIDDEN_ENV_KEYS = new Set([
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'NODE_PATH',
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ASAR',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'PATH',
  'PATHEXT',
  'COMSPEC',
  'SYSTEMROOT',
  'WINDIR',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'OPENSSL_CONF',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
])

const FORBIDDEN_HEADER_KEYS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'keep-alive',
  'te',
  'trailer',
  'proxy-authorization',
  'proxy-connection',
])

export class PoolSecretError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function fail(code, message) {
  throw new PoolSecretError(code, message)
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {}
}

function assertRealDir(root, parts, create = false) {
  let cur = path.resolve(root)
  const rootSt = stat(cur)
  if (!rootSt?.isDirectory() || rootSt.isSymbolicLink()) fail('storage-error', '主目录无效 / Invalid main home')
  cur = fs.realpathSync.native(cur)
  for (const part of parts) {
    cur = path.join(cur, part)
    let st = stat(cur)
    if (!st) {
      if (!create) return null
      fs.mkdirSync(cur, { mode: 0o700 })
      st = stat(cur)
    }
    if (!st?.isDirectory() || st.isSymbolicLink() || !same(cur, fs.realpathSync.native(cur))) {
      fail('storage-error', '资源池凭据目录含链接或类型异常 / Unsafe secrets directory')
    }
  }
  return cur
}

export function poolSecretsFile(mainHome, createDir = false) {
  const dir = assertRealDir(mainHome, ['plugin-data', 'dsh-isolated-workspaces', 'resource-pool'], createDir)
  return dir ? path.join(dir, 'mcp-secrets.json') : null
}

function withSecretsLock(mainHome, fn) {
  const file = poolSecretsFile(mainHome, true)
  const lock = `${file}.lock`
  const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
  const deadline = Date.now() + 5000
  let fd
  while (fd === undefined) {
    try {
      fd = fs.openSync(lock, 'wx', 0o600)
      try { fs.writeSync(fd, token) } catch {}
      break
    } catch (err) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) {
        fail('storage-error', '凭据锁不可用 / Secrets lock unavailable')
      }
      try {
        const st = stat(lock)
        if (st && Date.now() - st.mtimeMs > 15000) { try { fs.unlinkSync(lock) } catch {}; continue }
      } catch {}
      if (Date.now() >= deadline) fail('busy', '池凭据正在写入，请稍后重试 / Pool secrets busy; retry')
      sleepSync(10)
    }
  }
  try {
    return fn(file)
  } finally {
    try { fs.closeSync(fd) } catch {}
    try { if (fs.readFileSync(lock, 'utf8') === token) fs.unlinkSync(lock) } catch {}
  }
}

function blankDoc() {
  return { schema: 1, entries: {} }
}

function readDoc(file) {
  if (!file) return blankDoc()
  const st = stat(file)
  if (!st) return blankDoc()
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 4 * 1024 * 1024) {
    fail('storage-error', '池凭据文件类型异常 / Invalid pool secrets file')
  }
  if (!same(file, fs.realpathSync.native(file))) {
    fail('storage-error', '池凭据路径被重定向 / Redirected pool secrets file')
  }
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    fail('storage-error', '池凭据文件损坏 / Corrupt pool secrets file')
  }
  if (!plain(parsed) || parsed.schema !== 1 || !plain(parsed.entries)) {
    fail('storage-error', '池凭据结构损坏 / Invalid pool secrets schema')
  }
  return parsed
}

function writeDoc(file, doc) {
  const st = stat(file)
  if (st && (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1)) {
    fail('storage-error', '池凭据文件类型异常 / Invalid pool secrets file')
  }
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  let fd
  try {
    fd = fs.openSync(tmp, 'wx', 0o600)
    fs.writeFileSync(fd, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tmp, file)
    try { fs.chmodSync(file, 0o600) } catch {}
  } catch (err) {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch {} }
    try { fs.unlinkSync(tmp) } catch {}
    if (err instanceof PoolSecretError) throw err
    fail('storage-error', '池凭据保存失败 / Failed to save pool secrets')
  }
}

export function validateEnvKey(key) {
  if (typeof key !== 'string' || !ENV_KEY_RE.test(key)) {
    fail('invalid-argument', `环境变量名无效：${String(key).slice(0, 40)} / Invalid env key`)
  }
  const upper = key.toUpperCase()
  if (upper.startsWith('DSH_') || upper.startsWith('DYLD_') || FORBIDDEN_ENV_KEYS.has(upper)) {
    fail('forbidden-key', `禁止设置受保护系统环境变量：${key} / Protected system environment variable is forbidden`)
  }
  return key
}

export function validateHeaderKey(key) {
  if (typeof key !== 'string' || !HEADER_KEY_RE.test(key)) {
    fail('invalid-argument', `请求头名称无效：${String(key).slice(0, 40)} / Invalid header name`)
  }
  if (FORBIDDEN_HEADER_KEYS.has(key.toLowerCase())) {
    fail('forbidden-key', `禁止设置受保护 HTTP 请求头：${key} / Protected HTTP header is forbidden`)
  }
  return key
}

function validateSecretValue(value, kind) {
  if (typeof value !== 'string') fail('invalid-argument', `${kind} 值必须是字符串 / Value must be a string`)
  if (value.length === 0 || value.length > 16384) fail('invalid-argument', `${kind} 长度无效 / Invalid value length`)
  if (value.includes('\0')) fail('invalid-argument', `${kind} 不能包含空字节 / Null byte not allowed`)
  if (kind === 'header' && /[\r\n]/.test(value)) {
    fail('invalid-argument', 'HTTP 请求头值不能包含换行 / Newline not allowed in header value')
  }
  return value
}

function assertEntryId(entryId) {
  if (typeof entryId !== 'string' || !ENTRY_ID_RE.test(entryId)) {
    fail('invalid-argument', '无效的池 MCP 条目 ID / Invalid pool MCP entry id')
  }
  return entryId
}

/**
 * 公开安全摘要：仅返回键名清单与时间戳，绝不返回明文值。
 */
export function getSecretSummary(mainHome, entryId) {
  assertEntryId(entryId)
  try {
    const file = poolSecretsFile(mainHome, false)
    if (!file) return { envKeys: [], headerKeys: [], hasOAuthClientSecret: false, count: 0, updatedAt: null }
    const doc = readDoc(file)
    const rec = doc.entries[entryId]
    if (!plain(rec)) return { envKeys: [], headerKeys: [], hasOAuthClientSecret: false, count: 0, updatedAt: null }
    const envKeys = plain(rec.env) ? Object.keys(rec.env).sort() : []
    const headerKeys = plain(rec.headers) ? Object.keys(rec.headers).sort() : []
    const hasOAuthClientSecret = typeof rec.oauthClientSecret === 'string' && rec.oauthClientSecret.length > 0
    return {
      envKeys,
      headerKeys,
      hasOAuthClientSecret,
      count: envKeys.length + headerKeys.length + (hasOAuthClientSecret ? 1 : 0),
      updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : null,
    }
  } catch {
    return { envKeys: [], headerKeys: [], hasOAuthClientSecret: false, count: 0, updatedAt: null, error: 'unreadable' }
  }
}

/**
 * 仅供 Host / owner 内部连接池拉起 MCP 时在内存中读取，绝不向任何 HTTP 响应或目录暴露。
 */
export function getSecretValuesInternal(mainHome, entryId) {
  assertEntryId(entryId)
  const file = poolSecretsFile(mainHome, false)
  if (!file) return { env: {}, headers: {}, oauthClientSecret: null }
  const doc = readDoc(file)
  const rec = doc.entries[entryId]
  if (!plain(rec)) return { env: {}, headers: {}, oauthClientSecret: null }
  const env = {}
  if (plain(rec.env)) {
    for (const [k, v] of Object.entries(rec.env)) {
      if (typeof v === 'string') {
        try { validateEnvKey(k); env[k] = v } catch {}
      }
    }
  }
  const headers = {}
  if (plain(rec.headers)) {
    for (const [k, v] of Object.entries(rec.headers)) {
      if (typeof v === 'string') {
        try { validateHeaderKey(k); headers[k] = v } catch {}
      }
    }
  }
  const oauthClientSecret = typeof rec.oauthClientSecret === 'string' && rec.oauthClientSecret ? rec.oauthClientSecret : null
  return { env, headers, oauthClientSecret }
}

/**
 * 写入/增量更新池 MCP 的隔离环境变量、请求头或 OAuth clientSecret。
 */
export function setSecrets(mainHome, entryId, { env, headers, oauthClientSecret } = {}) {
  assertEntryId(entryId)
  const cleanEnv = {}
  const cleanHeaders = {}
  let envCount = 0
  let headerCount = 0
  if (env !== undefined) {
    if (!plain(env)) fail('invalid-argument', 'env 必须是键值对象 / env must be an object')
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined || v === null || v === '') continue
      validateEnvKey(k)
      cleanEnv[k] = validateSecretValue(v, 'env')
      envCount++
    }
  }
  if (headers !== undefined) {
    if (!plain(headers)) fail('invalid-argument', 'headers 必须是键值对象 / headers must be an object')
    for (const [k, v] of Object.entries(headers)) {
      if (v === undefined || v === null || v === '') continue
      validateHeaderKey(k)
      cleanHeaders[k] = validateSecretValue(v, 'header')
      headerCount++
    }
  }
  let cleanClientSecret
  if (oauthClientSecret !== undefined && oauthClientSecret !== null && oauthClientSecret !== '') {
    cleanClientSecret = validateSecretValue(oauthClientSecret, 'oauthClientSecret')
  }
  if (envCount === 0 && headerCount === 0 && cleanClientSecret === undefined) {
    fail('invalid-argument', '未提供任何有效凭据键值 / No valid secret keys provided')
  }
  return withSecretsLock(mainHome, file => {
    const doc = readDoc(file)
    const prev = plain(doc.entries[entryId]) ? doc.entries[entryId] : {}
    const nextEnv = { ...(plain(prev.env) ? prev.env : {}), ...cleanEnv }
    const nextHeaders = { ...(plain(prev.headers) ? prev.headers : {}), ...cleanHeaders }
    if (Object.keys(nextEnv).length > 64) fail('limit-exceeded', '环境变量数量超过 64 上限 / Too many env keys (max 64)')
    if (Object.keys(nextHeaders).length > 32) fail('limit-exceeded', '请求头数量超过 32 上限 / Too many header keys (max 32)')
    const next = {
      env: nextEnv,
      headers: nextHeaders,
      ...(cleanClientSecret !== undefined
        ? { oauthClientSecret: cleanClientSecret }
        : (typeof prev.oauthClientSecret === 'string' && prev.oauthClientSecret ? { oauthClientSecret: prev.oauthClientSecret } : {})),
      updatedAt: new Date().toISOString(),
    }
    doc.entries[entryId] = next
    writeDoc(file, doc)
    return {
      ok: true,
      entryId,
      summary: {
        envKeys: Object.keys(next.env).sort(),
        headerKeys: Object.keys(next.headers).sort(),
        hasOAuthClientSecret: Boolean(next.oauthClientSecret),
        count: Object.keys(next.env).length + Object.keys(next.headers).length + (next.oauthClientSecret ? 1 : 0),
        updatedAt: next.updatedAt,
      },
    }
  })
}

export function clearSecrets(mainHome, entryId, { envKeys = [], headerKeys = [], clearOAuthClientSecret = false, all = false } = {}) {
  assertEntryId(entryId)
  return withSecretsLock(mainHome, file => {
    const doc = readDoc(file)
    const prev = plain(doc.entries[entryId]) ? doc.entries[entryId] : null
    if (!prev) {
      return { ok: true, entryId, changed: false, summary: { envKeys: [], headerKeys: [], hasOAuthClientSecret: false, count: 0, updatedAt: null } }
    }
    if (all === true) {
      delete doc.entries[entryId]
      writeDoc(file, doc)
      return { ok: true, entryId, changed: true, summary: { envKeys: [], headerKeys: [], hasOAuthClientSecret: false, count: 0, updatedAt: null } }
    }
    const nextEnv = { ...(plain(prev.env) ? prev.env : {}) }
    const nextHeaders = { ...(plain(prev.headers) ? prev.headers : {}) }
    let changed = false
    for (const k of Array.isArray(envKeys) ? envKeys : []) {
      if (Object.hasOwn(nextEnv, k)) { delete nextEnv[k]; changed = true }
    }
    for (const k of Array.isArray(headerKeys) ? headerKeys : []) {
      if (Object.hasOwn(nextHeaders, k)) { delete nextHeaders[k]; changed = true }
    }
    let oauthClientSecret = typeof prev.oauthClientSecret === 'string' && prev.oauthClientSecret ? prev.oauthClientSecret : undefined
    if (clearOAuthClientSecret && oauthClientSecret) {
      oauthClientSecret = undefined
      changed = true
    }
    if (!changed) {
      return {
        ok: true,
        entryId,
        changed: false,
        summary: {
          envKeys: Object.keys(nextEnv).sort(),
          headerKeys: Object.keys(nextHeaders).sort(),
          hasOAuthClientSecret: Boolean(oauthClientSecret),
          count: Object.keys(nextEnv).length + Object.keys(nextHeaders).length + (oauthClientSecret ? 1 : 0),
          updatedAt: prev.updatedAt || null,
        },
      }
    }
    if (!Object.keys(nextEnv).length && !Object.keys(nextHeaders).length && !oauthClientSecret) {
      delete doc.entries[entryId]
      writeDoc(file, doc)
      return { ok: true, entryId, changed: true, summary: { envKeys: [], headerKeys: [], hasOAuthClientSecret: false, count: 0, updatedAt: null } }
    }
    const updatedAt = new Date().toISOString()
    doc.entries[entryId] = {
      env: nextEnv,
      headers: nextHeaders,
      ...(oauthClientSecret ? { oauthClientSecret } : {}),
      updatedAt,
    }
    writeDoc(file, doc)
    return {
      ok: true,
      entryId,
      changed: true,
      summary: {
        envKeys: Object.keys(nextEnv).sort(),
        headerKeys: Object.keys(nextHeaders).sort(),
        hasOAuthClientSecret: Boolean(oauthClientSecret),
        count: Object.keys(nextEnv).length + Object.keys(nextHeaders).length + (oauthClientSecret ? 1 : 0),
        updatedAt,
      },
    }
  })
}

export function deleteSecretsForEntry(mainHome, entryId) {
  if (typeof entryId !== 'string' || !ENTRY_ID_RE.test(entryId)) return { ok: true, changed: false }
  const file = poolSecretsFile(mainHome, false)
  if (!file || !stat(file)) return { ok: true, changed: false }
  return clearSecrets(mainHome, entryId, { all: true })
}

export function listSecretEntryIds(mainHome) {
  const file = poolSecretsFile(mainHome, false)
  if (!file || !stat(file)) return []
  const doc = readDoc(file)
  return Object.keys(doc.entries).sort()
}

export function inspectSecretsHealth(mainHome) {
  try {
    const file = poolSecretsFile(mainHome, false)
    if (!file || !stat(file)) return { ok: true, present: false, entryCount: 0, issues: [] }
    const doc = readDoc(file)
    return { ok: true, present: true, entryCount: Object.keys(doc.entries).length, entryIds: Object.keys(doc.entries), issues: [] }
  } catch (err) {
    return {
      ok: false,
      present: true,
      entryCount: 0,
      entryIds: [],
      issues: [{ code: 'pool_secrets_corrupt', severity: 'error', message: err instanceof Error ? err.message : '池凭据文件异常' }],
    }
  }
}
