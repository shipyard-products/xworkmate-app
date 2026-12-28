/**
 * 公共资源池自有远程 OAuth MCP 托管层（0600 独立存储 + 回环回调 + 自动刷新）。
 *
 * 对齐 DSH 0.3.0-rc.5 `@deepseek-ai/dsh-mcp-client/src/{oauth,oauth-credentials,transport}.ts`，
 * 但完全独立于主界面 `ctx.authorization` 与 `.credentials.yaml`：
 * - Grant 与客户端注册信息落盘于 `<mainHome>/plugin-data/dsh-isolated-workspaces/resource-pool/mcp-oauth.json`（0600）；
 * - 支持 MCP 标准动态客户端注册（DCR）及自定义 `clientId` / `scope` / 固定回环回调端口 `redirectPort`；
 * - 回环回调严格校验 `state`（`timingSafeEqual`）、`iss`、`cache-control: no-store` 与 `CSP: default-src 'none'`；
 * - 独立副本（`independent`）永不复制 OAuth Token；删除池 MCP 条目时同步销毁 Grant 与动态注册信息。
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { getAnchorRequire } from './paths.js'
import { getSecretValuesInternal } from './pool-secrets.js'

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const stat = p => fs.lstatSync(p, { throwIfNoEntry: false })
const same = (a, b) => path.relative(a, b) === ''
const ENTRY_ID_RE = /^pool:mcp:[A-Za-z0-9._:%-]{1,200}$/
const EXPIRY_BUFFER_MS = 60 * 1000

const CALLBACK_PAGE = lines => '<!doctype html><html><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width"><title>DSH Resource Pool OAuth</title>'
  + '<style>body{font:15px/1.6 system-ui,sans-serif;max-width:34em;margin:18vh auto;padding:0 1em;color:#1f2937}</style></head><body>'
  + lines.map(line => `<p>${line}</p>`).join('') + '</body></html>'

const CALLBACK_PAGES = {
  received: CALLBACK_PAGE([
    '已收到公共资源池 MCP 授权。可以关闭此页，回到 DeepSeek Harness 查看连接状态。',
    'Resource Pool MCP authorization received. You can close this page and return to DeepSeek Harness.',
  ]),
  incomplete: CALLBACK_PAGE([
    '授权未完成或已过期，请回到 DeepSeek Harness 重试。',
    'Authorization was not completed or has expired. Return to DeepSeek Harness and try again.',
  ]),
}

export class PoolOAuthError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function fail(code, message) {
  throw new PoolOAuthError(code, message)
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {}
}

export function assertOAuthUrl(value) {
  let url
  try { url = new URL(value) } catch { fail('OAUTH_INVALID_URL', '无效的 OAuth 地址 / Invalid OAuth URL') }
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !loopback) {
    fail('OAUTH_INVALID_URL', 'OAuth 仅允许 HTTPS 或本机回环 HTTP / OAuth requires HTTPS or loopback HTTP')
  }
  if (url.username || url.password) {
    fail('OAUTH_INVALID_URL', 'OAuth 地址不能包含用户名或密码 / OAuth URL must not contain credentials')
  }
  return url
}

export function normalizeOAuthConfig(raw) {
  if (raw === undefined || raw === null || raw === false) return null
  if (raw === true) return { enabled: true }
  if (!plain(raw)) fail('INVALID_ARGUMENT', 'oauth 配置无效 / Invalid oauth config')
  if (raw.enabled === false) return null
  const out = { enabled: true }
  if (raw.clientId !== undefined && raw.clientId !== null && raw.clientId !== '') {
    if (typeof raw.clientId !== 'string' || raw.clientId.length > 256 || /[\x00-\x1f\x7f]/.test(raw.clientId)) {
      fail('INVALID_ARGUMENT', 'clientId 无效 / Invalid OAuth clientId')
    }
    out.clientId = raw.clientId.trim()
  }
  if (raw.scope !== undefined && raw.scope !== null && raw.scope !== '') {
    if (typeof raw.scope !== 'string' || raw.scope.length > 512 || /[\x00-\x1f\x7f]/.test(raw.scope)) {
      fail('INVALID_ARGUMENT', 'scope 无效 / Invalid OAuth scope')
    }
    out.scope = raw.scope.trim()
  }
  if (raw.redirectPort !== undefined && raw.redirectPort !== null && raw.redirectPort !== '') {
    const port = Number(raw.redirectPort)
    if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
      fail('INVALID_ARGUMENT', '固定回调端口须在 1024–65535 之间 / redirectPort must be between 1024 and 65535')
    }
    out.redirectPort = port
  }
  if (raw.authorizationTimeoutMs !== undefined) {
    const ms = Number(raw.authorizationTimeoutMs)
    if (Number.isFinite(ms) && ms >= 15000 && ms <= 600000) out.authorizationTimeoutMs = Math.round(ms)
  }
  if (raw.requestTimeoutMs !== undefined) {
    const ms = Number(raw.requestTimeoutMs)
    if (Number.isFinite(ms) && ms >= 3000 && ms <= 60000) out.requestTimeoutMs = Math.round(ms)
  }
  return out
}

function assertRealDir(root, parts, create = false) {
  let cur = path.resolve(root)
  const st0 = stat(cur)
  if (!st0?.isDirectory() || st0.isSymbolicLink()) fail('STORAGE_ERROR', '主目录无效 / Invalid main home')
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
      fail('STORAGE_ERROR', '资源池 OAuth 目录异常 / Unsafe pool OAuth directory')
    }
  }
  return cur
}

export function poolOAuthFile(mainHome, createDir = false) {
  const dir = assertRealDir(mainHome, ['plugin-data', 'dsh-isolated-workspaces', 'resource-pool'], createDir)
  return dir ? path.join(dir, 'mcp-oauth.json') : null
}

function withOAuthLock(mainHome, fn) {
  const file = poolOAuthFile(mainHome, true)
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
        fail('STORAGE_ERROR', 'OAuth 锁不可用 / OAuth lock unavailable')
      }
      try {
        const st = stat(lock)
        if (st && Date.now() - st.mtimeMs > 15000) { try { fs.unlinkSync(lock) } catch {}; continue }
      } catch {}
      if (Date.now() >= deadline) fail('BUSY', 'OAuth 存储正忙，请稍后重试 / OAuth store busy; retry')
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
  return { schema: 1, grants: {}, clients: {} }
}

function readDoc(file) {
  if (!file) return blankDoc()
  const st = stat(file)
  if (!st) return blankDoc()
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 8 * 1024 * 1024) {
    fail('STORAGE_ERROR', '池 OAuth 文件类型异常 / Invalid pool OAuth file')
  }
  if (!same(file, fs.realpathSync.native(file))) {
    fail('STORAGE_ERROR', '池 OAuth 文件路径被重定向 / Redirected pool OAuth file')
  }
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    fail('STORAGE_ERROR', '池 OAuth 文件损坏 / Corrupt pool OAuth file')
  }
  if (!plain(parsed) || parsed.schema !== 1 || !plain(parsed.grants) || !plain(parsed.clients)) {
    fail('STORAGE_ERROR', '池 OAuth 结构损坏 / Invalid pool OAuth schema')
  }
  return parsed
}

function writeDoc(file, doc) {
  const st = stat(file)
  if (st && (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1)) {
    fail('STORAGE_ERROR', '池 OAuth 文件类型异常 / Invalid pool OAuth file')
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
    if (err instanceof PoolOAuthError) throw err
    fail('STORAGE_ERROR', '池 OAuth 保存失败 / Failed to save pool OAuth state')
  }
}

function assertEntryId(entryId) {
  if (typeof entryId !== 'string' || !ENTRY_ID_RE.test(entryId)) {
    fail('INVALID_ARGUMENT', '无效的池 MCP 条目 ID / Invalid pool MCP entry id')
  }
  return entryId
}

function clientRecordKey(entryId, serverUrl, issuer, redirectUri, oauthConfig) {
  const digest = crypto.createHash('sha256')
    .update(JSON.stringify([entryId, serverUrl, issuer, redirectUri, oauthConfig?.clientId || '', oauthConfig?.scope || '']))
    .digest('hex')
  return `${entryId}::${digest}`
}

async function loadOAuthSdk(installAnchor) {
  const req = createRequire(getAnchorRequire(installAnchor).resolve('@deepseek-ai/dsh-mcp-client'))
  const mod = await import(pathToFileURL(req.resolve('@modelcontextprotocol/client')).href)
  const sdk = { ...mod.default, ...mod }
  for (const fn of ['auth', 'exchangeAuthorization', 'refreshAuthorization', 'extractWWWAuthenticateParams']) {
    if (typeof sdk[fn] !== 'function') fail('SDK_UNAVAILABLE', '当前 DSH 环境缺少 MCP OAuth SDK / MCP OAuth SDK unavailable')
  }
  return sdk
}

function makeOAuthFetch(signal, timeoutMs = 20000) {
  return async (input, init) => {
    signal?.throwIfAborted?.()
    assertOAuthUrl(typeof input === 'string' || input instanceof URL ? input : input.url)
    const signals = [AbortSignal.timeout(timeoutMs)]
    if (signal) signals.push(signal)
    if (init?.signal) signals.push(init.signal)
    return globalThis.fetch(input, { ...init, redirect: 'error', signal: AbortSignal.any(signals) })
  }
}

export function openExternalBrowserUrl(url) {
  assertOAuthUrl(url)
  const href = new URL(url).href
  if (process.platform === 'win32') {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', href], {
      detached: true, windowsHide: true, stdio: 'ignore',
    })
    child.unref()
    return true
  }
  if (process.platform === 'darwin') {
    const child = spawn('open', [href], { detached: true, stdio: 'ignore' })
    child.unref()
    return true
  }
  const child = spawn('xdg-open', [href], { detached: true, stdio: 'ignore' })
  child.unref()
  return true
}

/**
 * 公开安全状态摘要：绝不返回 access_token / refresh_token / client_secret。
 */
export function getOAuthStatus(mainHome, entryId, oauthConfig = null) {
  assertEntryId(entryId)
  const enabled = Boolean(oauthConfig && oauthConfig.enabled !== false)
  try {
    const file = poolOAuthFile(mainHome, false)
    if (!file || !stat(file)) {
      return { enabled, authorized: false, status: enabled ? 'missing' : 'disabled', expiresAt: null, issuer: null, scope: null, hasRefreshToken: false, updatedAt: null }
    }
    const doc = readDoc(file)
    const grant = doc.grants[entryId]
    if (!plain(grant) || !plain(grant.tokens) || typeof grant.tokens.access_token !== 'string') {
      return { enabled, authorized: false, status: enabled ? 'missing' : 'disabled', expiresAt: null, issuer: null, scope: null, hasRefreshToken: false, updatedAt: null }
    }
    const expiresAt = typeof grant.expiresAt === 'number' ? grant.expiresAt : null
    const hasRefreshToken = typeof grant.tokens.refresh_token === 'string' && grant.tokens.refresh_token.length > 0
    const expired = expiresAt !== null && Date.now() >= expiresAt - EXPIRY_BUFFER_MS
    const status = expired && !hasRefreshToken ? 'expired' : 'authorized'
    return {
      enabled,
      authorized: status === 'authorized',
      status,
      expiresAt,
      issuer: typeof grant.issuer === 'string' ? grant.issuer : null,
      scope: typeof grant.tokens.scope === 'string' ? grant.tokens.scope : (grant.configuredScope || null),
      hasRefreshToken,
      updatedAt: typeof grant.updatedAt === 'string' ? grant.updatedAt : null,
    }
  } catch {
    return { enabled, authorized: false, status: 'invalid', expiresAt: null, issuer: null, scope: null, hasRefreshToken: false, updatedAt: null }
  }
}

export function revokePoolOAuth(mainHome, entryId) {
  if (typeof entryId !== 'string' || !ENTRY_ID_RE.test(entryId)) return { ok: true, changed: false }
  const file = poolOAuthFile(mainHome, false)
  if (!file || !stat(file)) return { ok: true, changed: false }
  return withOAuthLock(mainHome, f => {
    const doc = readDoc(f)
    let changed = false
    if (Object.hasOwn(doc.grants, entryId)) { delete doc.grants[entryId]; changed = true }
    for (const key of Object.keys(doc.clients)) {
      if (key.startsWith(`${entryId}::`)) { delete doc.clients[key]; changed = true }
    }
    if (changed) writeDoc(f, doc)
    return { ok: true, entryId, changed }
  })
}

/**
 * 为 `services-pool.js` 创建被动运行时 OAuth `AuthProvider`（仅读取与自动刷新 Token，绝不暗中拉起浏览器）。
 */
export function createPoolOAuthRuntime({ mainHome, entryId, serverUrl, oauthConfig, installAnchor, loadSdk = loadOAuthSdk }) {
  assertEntryId(entryId)
  const cfg = normalizeOAuthConfig(oauthConfig)
  if (!cfg) return null
  const normalizedUrl = assertOAuthUrl(serverUrl).href
  const requestTimeoutMs = cfg.requestTimeoutMs || 20000

  async function readValidGrant() {
    const file = poolOAuthFile(mainHome, false)
    if (!file || !stat(file)) fail('OAUTH_REQUIRED', '池 MCP 尚未完成 OAuth 登录授权，请前往大厅资源中心授权 / Pool MCP requires OAuth sign-in in the Hall Resource Center')
    const doc = readDoc(file)
    const grant = doc.grants[entryId]
    if (!plain(grant) || !plain(grant.tokens) || typeof grant.tokens.access_token !== 'string') {
      fail('OAUTH_REQUIRED', '池 MCP 缺少 OAuth 授权记录 / Missing OAuth grant')
    }
    if (grant.serverUrl !== normalizedUrl || (grant.configuredClientId || undefined) !== cfg.clientId || (grant.configuredScope || undefined) !== cfg.scope) {
      fail('OAUTH_REQUIRED', '池 MCP 端点或 OAuth 参数已变化，请重新授权 / OAuth binding changed; sign in again')
    }
    return { grant, client: doc.clients[grant.clientKey] || null }
  }

  async function refreshGrant(expectedAccessToken, signal) {
    const sdk = await loadSdk(installAnchor)
    // 先在锁外拿快照信息避免网络 I/O 期间长占文件锁；刷新成功后再在锁下 CAS 落盘
    const { grant, client } = await readValidGrant()
    if (grant.tokens.access_token !== expectedAccessToken) return grant
    if (!grant.tokens.refresh_token) {
      fail('OAUTH_REQUIRED', '池 MCP OAuth 令牌已过期且无刷新令牌，请前往大厅重新授权 / OAuth token expired; sign in again in the Hall')
    }
    const clientInfo = client?.information || (grant.clientId ? { client_id: grant.clientId } : null)
    if (!clientInfo?.client_id) {
      fail('OAUTH_REQUIRED', '缺少 OAuth 客户端注册信息，请重新授权 / Missing OAuth client info')
    }
    const secrets = getSecretValuesInternal(mainHome, entryId)
    const effectiveClient = secrets.oauthClientSecret && !clientInfo.client_secret
      ? { ...clientInfo, client_secret: secrets.oauthClientSecret }
      : clientInfo
    const nextTokens = await sdk.refreshAuthorization(grant.issuer, {
      ...(grant.metadata ? { metadata: grant.metadata } : {}),
      clientInformation: effectiveClient,
      refreshToken: grant.tokens.refresh_token,
      ...(grant.resource ? { resource: grant.resource } : {}),
      fetchFn: makeOAuthFetch(signal, requestTimeoutMs),
    })
    return withOAuthLock(mainHome, f => {
      const doc = readDoc(f)
      const cur = doc.grants[entryId]
      if (!plain(cur) || cur.id !== grant.id) fail('OAUTH_REQUIRED', 'OAuth 授权状态已变更 / OAuth grant changed')
      const updated = {
        ...cur,
        tokens: { ...nextTokens, scope: nextTokens.scope ?? cur.tokens.scope },
        ...(typeof nextTokens.expires_in === 'number' ? { expiresAt: Date.now() + nextTokens.expires_in * 1000 } : {}),
        updatedAt: new Date().toISOString(),
      }
      doc.grants[entryId] = updated
      writeDoc(f, doc)
      return updated
    })
  }

  let currentToken = null
  const authProvider = {
    async tokens() {
      const { grant } = await readValidGrant()
      const expired = typeof grant.expiresAt === 'number' && Date.now() >= grant.expiresAt - EXPIRY_BUFFER_MS
      const active = expired ? await refreshGrant(grant.tokens.access_token) : grant
      currentToken = active.tokens.access_token
      return active.tokens
    },
    async invalidateCredentials(scope) {
      if (scope === 'tokens' && currentToken) {
        try {
          const refreshed = await refreshGrant(currentToken)
          currentToken = refreshed.tokens.access_token
          return
        } catch { /* fall through to OAUTH_REQUIRED */ }
      }
      fail('OAUTH_REQUIRED', 'OAuth 授权已被服务端拒绝或失效，请前往大厅重新授权 / OAuth authorization rejected; sign in again in the Hall')
    },
    async saveTokens() { /* managed via refreshGrant / startPoolOAuthLogin */ },
  }

  return {
    authProvider,
    fetch: (input, init) => makeOAuthFetch(init?.signal, requestTimeoutMs)(input, init),
  }
}

const activeLogins = new Map()

/**
 * 发起交互式池 OAuth 授权登录：启动一次性本机回环回调监听 → 执行 OAuth 发现与 DCR →
 * 拉起系统默认浏览器交由用户本人登录 → 换取 Token 并原子落盘 `mcp-oauth.json`。
 */
export async function startPoolOAuthLogin({
  mainHome,
  entryId,
  serverUrl,
  oauthConfig,
  installAnchor,
  loadSdk = loadOAuthSdk,
  openBrowser = openExternalBrowserUrl,
  signal = null,
}) {
  assertEntryId(entryId)
  const cfg = normalizeOAuthConfig(oauthConfig)
  if (!cfg) fail('INVALID_ARGUMENT', '该池 MCP 未启用 OAuth / OAuth is not enabled on this pool MCP')
  const normalizedUrl = assertOAuthUrl(serverUrl).href
  if (activeLogins.has(entryId)) {
    fail('BUSY', '该池 MCP 正在进行 OAuth 授权，请先完成或取消当前登录 / An OAuth login is already in progress for this MCP')
  }

  const sdk = await loadSdk(installAnchor)
  const timeoutMs = cfg.authorizationTimeoutMs || 180000
  const reqTimeoutMs = cfg.requestTimeoutMs || 20000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const stateToken = crypto.randomBytes(32).toString('base64url')
  const cbPath = `/dsh-isolated-workspaces/pool/oauth/callback/${crypto.createHash('sha256').update(entryId).digest('hex').slice(0, 24)}`

  let discoveryState = null
  let expectedIssuer = null
  let resolvedCode
  let rejectCode
  const codePromise = new Promise((res, rej) => { resolvedCode = res; rejectCode = rej })
  codePromise.catch(() => {})
  let consumed = false

  const server = http.createServer((req, res) => {
    const reply = (status, page = 'incomplete') => {
      res.writeHead(status, {
        'cache-control': 'no-store',
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      }).end(CALLBACK_PAGES[page])
    }
    let received
    try { received = new URL(req.url || '/', 'http://127.0.0.1') } catch { reply(400); return }
    if (req.method !== 'GET' || received.pathname !== cbPath) { reply(404); return }
    const params = received.searchParams
    const gotState = params.get('state') || ''
    const validState = Buffer.byteLength(gotState) === Buffer.byteLength(stateToken)
      && crypto.timingSafeEqual(Buffer.from(gotState), Buffer.from(stateToken))
    if (!validState || params.getAll('state').length !== 1 || params.has('code') === params.has('error')) {
      reply(400); return
    }
    if (consumed || combined.aborted) { reply(410); return }
    if (typeof sdk.validateAuthorizationResponseIssuer === 'function' && discoveryState?.authorizationServerMetadata) {
      try {
        sdk.validateAuthorizationResponseIssuer({
          iss: params.get('iss') ?? undefined,
          expectedIssuer: discoveryState.authorizationServerMetadata.issuer,
          issParameterSupported: discoveryState.authorizationServerMetadata.authorization_response_iss_parameter_supported === true,
        })
      } catch { reply(400); return }
    }
    consumed = true
    const authCode = params.get('code')
    if (!authCode) {
      reply(200, 'incomplete')
      rejectCode(new PoolOAuthError('OAUTH_DENIED', `OAuth 授权被拒绝：${params.get('error') || 'access_denied'}`))
      return
    }
    reply(200, 'received')
    resolvedCode({ code: authCode, iss: params.get('iss') || undefined })
  })

  const bindPort = cfg.redirectPort || 0
  try {
    await new Promise((resolve, reject) => {
      server.once('error', err => {
        if (err?.code === 'EADDRINUSE' && cfg.redirectPort) {
          reject(new PoolOAuthError('OAUTH_PORT_IN_USE', `指定的固定回调端口 ${cfg.redirectPort} 已被占用，请更换端口后重试 / Fixed redirectPort ${cfg.redirectPort} is in use`))
        } else {
          reject(new PoolOAuthError('OAUTH_CALLBACK_FAILED', '无法启动本机 OAuth 回环回调服务 / Could not start local OAuth callback server'))
        }
      })
      server.listen(bindPort, '127.0.0.1', resolve)
    })
  } catch (err) {
    clearTimeout(timer)
    throw err
  }

  const actualPort = server.address().port
  const redirectUri = `http://127.0.0.1:${actualPort}${cbPath}`
  activeLogins.set(entryId, { controller, server, startedAt: Date.now() })

  let savedCodeVerifier = ''
  let savedClientInfo = null
  let savedTokens = null
  let authorizeUrl = ''

  const cleanup = () => {
    clearTimeout(timer)
    activeLogins.delete(entryId)
    try { server.closeAllConnections?.() } catch {}
    try { server.close() } catch {}
  }
  combined.addEventListener('abort', () => {
    rejectCode(new PoolOAuthError('OAUTH_TIMEOUT', 'OAuth 授权已取消或超时 / OAuth login cancelled or timed out'))
  }, { once: true })

  try {
    const fetchFn = makeOAuthFetch(combined, reqTimeoutMs)
    const secrets = getSecretValuesInternal(mainHome, entryId)
    const probeRes = await fetchFn(normalizedUrl, { headers: { Accept: 'application/json, text/event-stream' } }).catch(() => null)
    const challenge = probeRes && typeof sdk.extractWWWAuthenticateParams === 'function'
      ? sdk.extractWWWAuthenticateParams(probeRes)
      : {}
    try { await probeRes?.body?.cancel?.() } catch {}

    const provider = {
      redirectUrl: redirectUri,
      clientMetadata: {
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: secrets.oauthClientSecret ? 'client_secret_post' : 'none',
        client_name: 'DeepSeek Harness Resource Pool',
        ...(cfg.scope ? { scope: cfg.scope } : {}),
      },
      state: () => stateToken,
      async clientInformation() {
        if (cfg.clientId) {
          return {
            client_id: cfg.clientId,
            ...(secrets.oauthClientSecret ? { client_secret: secrets.oauthClientSecret } : {}),
          }
        }
        if (savedClientInfo) return savedClientInfo
        return undefined
      },
      async saveClientInformation(info) {
        savedClientInfo = info
      },
      async tokens() { return savedTokens || undefined },
      async saveTokens(tokens) { savedTokens = tokens },
      async redirectToAuthorization(url) {
        authorizeUrl = url instanceof URL ? url.href : String(url)
        assertOAuthUrl(authorizeUrl)
        await Promise.resolve(openBrowser(authorizeUrl))
      },
      async saveCodeVerifier(v) { savedCodeVerifier = v },
      async codeVerifier() { return savedCodeVerifier },
      async saveDiscoveryState(state) {
        discoveryState = state
        expectedIssuer = state?.authorizationServerMetadata?.issuer || expectedIssuer
      },
      async discoveryState() { return discoveryState || undefined },
    }

    const firstStep = await sdk.auth(provider, {
      serverUrl: normalizedUrl,
      scope: cfg.scope || challenge?.scope,
      resourceMetadataUrl: challenge?.resourceMetadataUrl,
      fetchFn,
    })

    if (firstStep === 'REDIRECT') {
      const { code } = await codePromise
      const secondStep = await sdk.auth(provider, {
        serverUrl: normalizedUrl,
        authorizationCode: code,
        scope: cfg.scope || challenge?.scope,
        resourceMetadataUrl: challenge?.resourceMetadataUrl,
        fetchFn,
      })
      if (secondStep !== 'AUTHORIZED' || !savedTokens?.access_token) {
        fail('OAUTH_FAILED', 'OAuth 授权码换取令牌失败 / Failed to exchange OAuth code for tokens')
      }
    } else if (firstStep !== 'AUTHORIZED' || !savedTokens?.access_token) {
      fail('OAUTH_FAILED', 'OAuth 授权未完成 / OAuth authorization did not complete')
    }

    const issuer = expectedIssuer || discoveryState?.authorizationServerMetadata?.issuer || new URL(normalizedUrl).origin
    const clientInfo = savedClientInfo || (cfg.clientId ? { client_id: cfg.clientId } : { client_id: 'dsh-pool' })
    const cKey = clientRecordKey(entryId, normalizedUrl, issuer, redirectUri, cfg)
    const now = new Date().toISOString()
    const grant = {
      version: 1,
      type: 'mcp-oauth-grant',
      id: crypto.randomUUID(),
      serverUrl: normalizedUrl,
      issuer,
      clientKey: cKey,
      clientId: clientInfo.client_id,
      ...(cfg.clientId ? { configuredClientId: cfg.clientId } : {}),
      ...(cfg.scope ? { configuredScope: cfg.scope } : {}),
      ...(discoveryState?.resourceMetadata?.resource ? { resource: discoveryState.resourceMetadata.resource } : {}),
      ...(discoveryState?.authorizationServerMetadata ? { metadata: discoveryState.authorizationServerMetadata } : {}),
      tokens: savedTokens,
      ...(typeof savedTokens.expires_in === 'number' ? { expiresAt: Date.now() + savedTokens.expires_in * 1000 } : {}),
      updatedAt: now,
    }
    withOAuthLock(mainHome, f => {
      const doc = readDoc(f)
      doc.clients[cKey] = { version: 1, type: 'mcp-oauth-client', issuer, information: clientInfo, updatedAt: now }
      doc.grants[entryId] = grant
      writeDoc(f, doc)
    })

    return {
      ok: true,
      entryId,
      authorized: true,
      authorizeUrl,
      redirectUri,
      status: getOAuthStatus(mainHome, entryId, cfg),
    }
  } catch (err) {
    if (err instanceof PoolOAuthError) throw err
    fail('OAUTH_FAILED', `OAuth 授权失败：${err instanceof Error ? err.message.slice(0, 200) : 'unknown error'}`)
  } finally {
    cleanup()
  }
}

export function inspectOAuthHealth(mainHome) {
  try {
    const file = poolOAuthFile(mainHome, false)
    if (!file || !stat(file)) return { ok: true, present: false, grantCount: 0, issues: [] }
    const doc = readDoc(file)
    const issues = []
    for (const [entryId, grant] of Object.entries(doc.grants)) {
      if (!plain(grant) || !plain(grant.tokens)) {
        issues.push({ code: 'pool_oauth_invalid', severity: 'error', entryId, message: `${entryId} OAuth 记录损坏` })
        continue
      }
      const expired = typeof grant.expiresAt === 'number' && Date.now() >= grant.expiresAt - EXPIRY_BUFFER_MS
      if (expired && !grant.tokens.refresh_token) {
        issues.push({ code: 'pool_oauth_expired', severity: 'warning', entryId, message: `${entryId} OAuth 授权已过期，需重新登录` })
      }
    }
    return { ok: issues.every(i => i.severity !== 'error'), present: true, grantCount: Object.keys(doc.grants).length, grantIds: Object.keys(doc.grants), issues }
  } catch (err) {
    return {
      ok: false,
      present: true,
      grantCount: 0,
      grantIds: [],
      issues: [{ code: 'pool_oauth_corrupt', severity: 'error', message: err instanceof Error ? err.message : '池 OAuth 文件损坏' }],
    }
  }
}
