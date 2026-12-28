// Public, read-only sources. No user npmrc, workspace headers, cookies or redirects.
import { compare, version as semver } from './hall/updates-package.js'

const MiB = 1024 * 1024
const registries = ['https://registry.npmjs.org', 'https://registry.npmmirror.com']
const catalog = 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json'
const mcp = 'https://registry.modelcontextprotocol.io/v0.1/servers'
const record = v => !!v && typeof v === 'object' && !Array.isArray(v)
const array = v => Array.isArray(v) ? v : []
const text = (s, n = 360) => typeof s === 'string' ? s.slice(0, n).replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').trim() : ''
const badUrl = '仅允许受支持的公开 HTTPS 来源 / Unsupported public HTTPS source'
const invalid = '在线来源数据无效 / Invalid online source data'
const tooLarge = '下载超过大小限制 / Download exceeds size limit'
const cancelled = '已取消在线请求 / Online request cancelled'
class SourceError extends Error {}
function check(ok, message = invalid, status) {
  if (!ok) throw Object.assign(new SourceError(message), { status })
}
const packageName = s => typeof s === 'string' && s.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(s) &&
  !s.replace(/^@/, '').split('/').some(p => /^(?:node_modules|favicon\.ico|prototype|constructor|__proto__|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)|\.$/i.test(p))
const tarPath = (name, v) => `/${name}/-/${name.split('/').at(-1)}-${v}.tgz`

function checkedUrl(input) {
  const raw = input instanceof URL ? input.href : input
  check(typeof raw === 'string' && raw.length <= 4096 && /^https:\/\/[a-z0-9.-]+(?::443)?\//i.test(raw) && !/[\s\\#\x00-\x1f\x7f]/.test(raw), badUrl)
  let u, path
  try {
    u = new URL(raw)
    path = decodeURIComponent(raw.slice(raw.indexOf('/', 8)).split('?')[0])
  } catch { check(false, badUrl) }
  check(!u.username && !u.password && !u.port && !/[\\\x00-\x1f\x7f]/.test(path) && !path.split('/').some(s => s === '.' || s === '..'), badUrl)
  const base = u.origin
  if (base === 'https://registry.modelcontextprotocol.io') {
    const keys = [...u.searchParams.keys()]
    check(base + path === mcp && keys.length === new Set(keys).size && keys.every(k => ['version', 'limit', 'search', 'cursor'].includes(k)), badUrl)
    return u
  }
  if (base === 'https://api.github.com') {
    check(/^\/repos\/[\w.-]+\/[\w.-]+\/(?:commits\/.+|git\/trees\/[a-f0-9]{40})$/i.test(path) && (!u.search || u.search === '?recursive=1'), badUrl)
    return u
  }
  check(!u.search, badUrl)
  if (registries.includes(base)) {
    const parts = path.slice(1).split('/')
    const name = parts.splice(0, path.startsWith('/@') ? 2 : 1).join('/')
    check(packageName(name), badUrl)
    const v = parts[1]?.slice(name.split('/').at(-1).length + 1, -4)
    check(!parts.length || (parts.length === 1 && (parts[0] === 'latest' || semver(parts[0]))) || (semver(v) && path === tarPath(name, v)), badUrl)
  } else if (base === 'https://raw.githubusercontent.com') {
    check(/^\/[\w.-]+\/[\w.-]+\/[a-f0-9]{40}\/.+$/i.test(path), badUrl)
  } else if (base === 'https://codeload.github.com') {
    check(/^\/[\w.-]+\/[\w.-]+\/(?:zip|tar\.gz)\/[a-f0-9]{40}$/i.test(path), badUrl)
  } else check(u.href === catalog, badUrl)
  return u
}

// Keep aggregate network use bounded even when multiple spaces issue requests.
const queue = new Set()
const retryAfter = new Map()
const limited = '来源拒绝请求或限流，请稍后重试 / Source denied or rate limited; retry later'
let active = 0
async function acquire(signal) {
  check(!signal.aborted, cancelled)
  if (active < 8) { active++; return }
  check(queue.size < 64, '下载队列已满，请稍后重试 / Download queue full; retry later')
  await new Promise((resolve, reject) => {
    const stop = () => { queue.delete(next); reject(new SourceError(cancelled)) }
    const next = () => { signal.removeEventListener('abort', stop); resolve() }
    queue.add(next)
    signal.addEventListener('abort', stop, { once: true })
  })
}
function release() {
  const next = queue.values().next().value
  if (next) { queue.delete(next); next() } else active--
}

async function download(u, maxBytes, signal) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  signal?.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, 30000)
  let acquired = false
  try {
    await acquire(controller.signal)
    acquired = true
    check(!(retryAfter.get(u.origin) > Date.now()), limited, 429)
    const packument = registries.includes(u.origin) && packageName(decodeURIComponent(u.pathname.slice(1)))
    const res = await fetch(u.href, {
      method: 'GET', credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer', signal: controller.signal,
      headers: { accept: packument ? 'application/vnd.npm.install-v1+json, application/json' : '*/*' },
    })
    const status = res.status
    check(!res.redirected && !(status >= 300 && status < 400), '拒绝在线来源重定向 / Source redirect refused', status)
    check(status !== 404, '未找到来源、版本或路径 / Source, version or path not found', status)
    if (status === 429) {
      const wait = Math.max(1, Math.min(60, Number(res.headers.get('retry-after')) || 5))
      retryAfter.set(u.origin, Date.now() + wait * 1000)
    }
    check(status !== 429 && status !== 403, limited, status)
    check(status === 200 && res.body, '在线来源暂不可用 / Online source unavailable', status)
    // fetch yields decompressed bytes, but Content-Length is the wire size.
    // A gzip header alone can exceed the size of a tiny GitHub blob.
    const encoded = res.headers.get('content-encoding')
    if (!encoded || encoded === 'identity') check(!(Number(res.headers.get('content-length')) > maxBytes), tooLarge)
    const chunks = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.byteLength
      check(size <= maxBytes, tooLarge)
      chunks.push(chunk)
    }
    check(!controller.signal.aborted, cancelled)
    return Buffer.concat(chunks, size)
  } catch (e) {
    check(!signal?.aborted, cancelled)
    check(!controller.signal.aborted, '在线来源请求超时 / Online request timed out', 408)
    if (e instanceof SourceError) throw e
    check(false, '在线来源连接失败 / Could not reach online source', 503)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
    stop()
    if (acquired) release()
  }
}

// Cache validated JSON bytes only. Parsing afresh prevents callers mutating a shared
// response. Never cache binary downloads or Git refs resolved for update checks.
const cache = new Map()
let cachedBytes = 0
async function request(input, { maxBytes = 8 * MiB, signal } = {}, json) {
  check(!signal?.aborted, cancelled)
  check(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 64 * MiB, tooLarge)
  const u = checkedUrl(input)
  const key = u.href
  const entry = cache.get(key)
  const hit = json && entry?.expires > Date.now()
  const data = hit ? entry.data : await download(u, maxBytes, signal)
  if (!json) return data
  check(data.length <= maxBytes, tooLarge)
  let result
  try { result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) } catch { check(false) }
  if (!hit && data.length <= 12 * MiB && !u.hostname.includes('github')) {
    cachedBytes -= cache.get(key)?.data.length || 0
    cache.delete(key)
    cache.set(key, { data, expires: Date.now() + 30000 })
    cachedBytes += data.length
    while (cache.size > 64 || cachedBytes > 24 * MiB) {
      const first = cache.keys().next().value
      cachedBytes -= cache.get(first).data.length
      cache.delete(first)
    }
  }
  return result
}
export const getBytes = (url, opts) => request(url, opts, false)
export const getJson = (url, opts) => request(url, opts, true)

function normalizePackage(source) {
  if (typeof source === 'string' && source.startsWith(registries[0] + '/')) source = source.slice(registries[0].length + 1).replace(/%2f/i, '/').replace(/\/$/, '')
  check(packageName(source), '请填写 npm 包名，不含版本 / Enter an npm package name without a version')
  return source
}
async function metadata(name, version, signal) {
  const suffix = `/${name.replace('/', '%2f')}` + (version ? `/${version}` : '')
  for (const registry of registries) {
    try {
      const data = await getJson(registry + suffix, { maxBytes: (version ? 4 : 32) * MiB, signal })
      check(data?.name === name, 'npm 包名不匹配 / npm package name mismatch')
      return { data, registry }
    } catch (e) {
      if (registry !== registries[0] || !(e.status === 408 || e.status === 429 || e.status >= 500)) throw e
    }
  }
}
export async function npmVersions(source, { signal } = {}) {
  const { data } = await metadata(normalizePackage(source), null, signal)
  check(record(data.versions))
  const values = Object.keys(data.versions).filter(v => {
    const row = data.versions[v]
    return semver(v) && record(row) && (row.name == null || row.name === data.name) && (row.version == null || row.version === v)
  })
  check(values.length <= 20000)
  return values.sort((a, b) => compare(b, a))
}
export async function npmInfo(source, version = 'latest', { signal } = {}) {
  source = normalizePackage(source)
  check(version === 'latest' || semver(version), '请填写精确的 npm 版本或 latest / Use an exact npm version or latest')
  const { data, registry } = await metadata(source, version, signal)
  check(semver(data.version) && (version === 'latest' || version === data.version), 'npm 版本不匹配 / npm version mismatch')
  const { integrity, tarball } = data.dist || {}
  check(typeof integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity), 'npm 包缺少 SHA-512 摘要 / Missing npm SHA-512 integrity')
  check(tarball === registry + tarPath(source, data.version), 'npm 包地址与名称或版本不匹配 / npm tarball URL mismatch')
  const bins = typeof data.bin === 'string' ? [source.split('/').at(-1)] : record(data.bin) ? Object.keys(data.bin) : []
  check(bins.length <= 128 && bins.every(b => /^[a-z0-9][\w.-]{0,127}$/i.test(b) && !Object.hasOwn(Object.prototype, b) && b !== 'prototype'), 'npm 命令名称无效 / Invalid npm executable name')
  const dependencies = new Set([data.dependencies, data.optionalDependencies].filter(record).flatMap(Object.keys)).size
  const info = { source, version: data.version, description: text(data.description), integrity, tarball, dependencies, bins, registry }
  const repository=typeof data.repository==='string'?data.repository:data.repository?.url
  const repo=typeof repository==='string'&&/^(?:(?:git\+)?https:\/\/github\.com\/|github:|git@github\.com:)([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(repository)
  if(repo)info.repository=repo[1]
  if (record(data.engines)) info.engines = Object.fromEntries(['node', 'dsh'].filter(k => typeof data.engines[k] === 'string').map(k => [k, text(data.engines[k], 160)]))
  if (record(data.dsh)) {
    const { client, bundle, compatibility } = data.dsh
    info.dsh = {}
    if (record(bundle)) info.dsh.bundle = { patch: Array.isArray(bundle.patch)?bundle.patch.slice(0,64).map(s=>text(s,200)):text(bundle.patch, 200) }
    if (record(client)) info.dsh.client = { platform: text(client.platform, 40) }
    if (record(compatibility)) info.dsh.compatibility = Object.fromEntries(['platforms', 'dshReleases'].map(k => [k, array(compatibility[k]).slice(0, 32).map(v => text(v, 160))]))
  }
  return info
}

const pageSize = 20
function localized(value, lang) {
  return text(value) || (lang === 'en' ? text(value?.en) || text(value?.zh) : text(value?.zh) || text(value?.en))
}
async function plugins(query, page, lang, signal) {
  const doc = await getJson(catalog, { maxBytes: 24 * MiB, signal })
  check(doc?.format === 1 && Array.isArray(doc.plugins), '不支持此插件目录格式 / Unsupported plugin catalog format')
  const items = [], seen = new Set(), skip = (page - 1) * pageSize
  for (const p of doc.plugins) {
    if (!packageName(p?.name) || p.name !== p.name.toLowerCase() || seen.has(p.name)) continue
    if (query && ![p.name, p.title, p.description, p.title?.en, p.title?.zh, p.description?.en, p.description?.zh]
      .some(v => text(v, 1024).toLowerCase().includes(query))) continue
    const release = array(p.versions).find(v => v?.source?.type === 'npm' && semver(v.version))
    if (!release) continue
    seen.add(p.name)
    if (seen.size <= skip) continue
    if (items.length === pageSize) return { items, more: true }
    items.push({ title: localized(p.title, lang) || p.name, description: localized(p.description, lang), source: p.name, version: release.version })
  }
  return { items, more: false }
}

// Registry URLs are suggestions only. Never contact a listed MCP server here.
function remoteUrl(s) {
  if (typeof s !== 'string' || s.length > 1000 || !/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,63}(?:\/[a-z0-9._~/-]*)?$/i.test(s)) return false
  const host = s.slice(8).split('/')[0]
  return !/\.(?:localhost|local|internal|lan|home|test|invalid)$/i.test(host) && !s.split('/').some(part => part === '.' || part === '..')
}
function mcpRows(servers, lang) {
  const items = [], seen = new Set()
  for (const row of servers) {
    const s = row?.server, status = row?._meta?.['io.modelcontextprotocol.registry/official']?.status
    if ((status && status !== 'active') || typeof s?.name !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(s.name) || s.name.length > 256) continue
    const title = localized(s.title, lang) || s.name, description = localized(s.description, lang)
    const [owner, id] = s.name.split('/')
    const short = `${owner.split('.').at(-1)}-${id}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 26) || 'server'
    function add(source, transport, config, version) {
      if (seen.has(source) || items.length >= 100) return
      seen.add(source)
      const name = `${short}-${version ? 'npm' : 'http'}`
      items.push({ title, description, name, source, transport, ...(version ? { version } : {}), requiresConfig: config })
    }
    for (const p of array(s.packages)) {
      if (p?.registryType !== 'npm' || p.transport?.type !== 'stdio' || !packageName(p.identifier) || p.identifier !== p.identifier.toLowerCase() || !semver(p.version)) continue
      if (p.registryBaseUrl != null && !registries.some(r => p.registryBaseUrl === r || p.registryBaseUrl === r + '/')) continue
      const cfg = [p.packageArguments, p.runtimeArguments, p.environmentVariables].some(a => array(a).some(v => v?.isRequired || v?.isSecret || v?.value != null))
      add(p.identifier, 'stdio', cfg, p.version)
    }
    for (const r of array(s.remotes)) {
      if (r?.type === 'streamable-http' && remoteUrl(r.url)) add(r.url, r.type, array(r.headers).length > 0)
    }
  }
  return items
}

// The MCP registry uses opaque cursors. Reuse public search cursors for normal
// next/previous navigation; a jump must not trigger arbitrarily many requests.
const cursors = new Map()
async function connectors(query, page, lang, signal) {
  let start = page, cursor
  while (start > 1) {
    const saved = cursors.get(`${start}:${query}`)
    if (saved?.expires > Date.now()) { cursor = saved.cursor; break }
    start--
    check(page - start < 8, '请从前几页逐页浏览 / Browse earlier pages first')
  }
  for (let n = start; n <= page; n++) {
    const params = new URLSearchParams({ version: 'latest', limit: String(pageSize) })
    if (query) params.set('search', query)
    if (cursor) params.set('cursor', cursor)
    const doc = await getJson(`${mcp}?${params}`, { maxBytes: 4 * MiB, signal })
    check(Array.isArray(doc?.servers) && doc.servers.length <= 100, 'MCP 注册表格式无效 / Invalid MCP registry response')
    const next = doc.metadata?.nextCursor
    if (next) {
      check(typeof next === 'string' && text(next, 512) === next && next !== cursor)
      cursors.set(`${n + 1}:${query}`, { cursor: next, expires: Date.now() + 120000 })
      if (cursors.size > 128) cursors.delete(cursors.keys().next().value)
    }
    if (n === page) return { items: mcpRows(doc.servers, lang), more: !!next }
    if (!next) return { items: [], more: false }
    cursor = next
  }
}

export async function searchMarket({ kind, query = '', page = 1, lang } = {}, { signal } = {}) {
  check(Number.isSafeInteger(page) && page > 0 && page <= 10000, '页码无效 / Invalid page number')
  check(typeof query === 'string' && query.length <= 160 && text(query) === query.trim(), '搜索词无效 / Invalid search term')
  if (kind === 'plugin') return plugins(query.trim().toLowerCase(), page, lang, signal)
  check(kind === 'mcp', '不支持此市场类型 / Unsupported market kind')
  return connectors(query.trim(), page, lang, signal)
}
