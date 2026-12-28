// No npm subprocess, user npmrc, shell, lifecycle scripts or network-directed URLs.
import { createHash } from 'node:crypto'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'

export const NAME = 'dsh-isolated-workspaces'
const registries = new Map([
  ['npm', 'https://registry.npmjs.org'],
  ['npmmirror', 'https://registry.npmmirror.com'],
  ['tencent', 'https://mirrors.cloud.tencent.com/npm'],
])
const MiB = 1024 * 1024
export const digest = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64')

// Never return a fetch error, response body, manifest field or filesystem error to the UI.
export class UpdateError extends Error {}
export function requireUpdate(ok, message) {
  if (!ok) throw new UpdateError(message)
}
export const explain = err => err instanceof UpdateError ? err.message : '本地文件操作失败，请检查目录权限、文件占用和磁盘空间。'

export function version(value) {
  if (typeof value !== 'string' || value.length > 100) return null
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value)
  if (!m) return null
  const pre = m[4]?.split('.') || []
  return pre.some(part => /^0\d+$/.test(part)) ? null : { core: m.slice(1, 4), pre }
}

export function compare(a, b) {
  const l = version(a), r = version(b)
  requireUpdate(l && r, '版本格式不受支持。')
  function parts(left, right) {
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const x = left[i], y = right[i]
      if (x === y) continue
      const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
      if (nx !== ny) return nx ? -1 : 1
      if (nx && x.length !== y.length) return Math.sign(x.length - y.length)
      return x < y ? -1 : 1
    }
    return Math.sign(left.length - right.length)
  }
  return parts(l.core, r.core) || Number(!l.pre.length) - Number(!r.pre.length) || parts(l.pre, r.pre)
}

// The UI can select an exact pre-trusted private registry, never add to the trust list.
export function sourceFor(args, policy) {
  const key = args.source ?? 'auto'
  if (key === 'auto') return { key, order: [...registries.keys()] }
  if (registries.has(key)) return { key, order: [key] }
  const url = args.registry
  requireUpdate(key === 'private' && typeof url === 'string' && url.length <= 240 &&
    /^https:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:\/[a-zA-Z0-9._-]+)*\/?$/.test(url) &&
    !url.split('/').some(part => part === '..' || part === '.'), '请填受信任的 HTTPS 源地址，不含账号、密码、参数或片段。')
  const base = url.replace(/\/$/, '')
  const entry = Array.isArray(policy) && policy.find(row => row?.registry === base)
  requireUpdate(entry && URL.canParse(base), '此源未在桌面配置的 hall-update-sources.json 中授权。')
  return { key, order: [key], base, pins: entry.integrity }
}

async function request(base, suffix, max, timeout) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeout)
  try {
    const res = await fetch(`${base}/${NAME}${suffix}`, {
      method: 'GET', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { accept: suffix ? 'application/octet-stream' : 'application/vnd.npm.install-v1+json, application/json' },
      signal: ac.signal,
    })
    requireUpdate(res.status === 200 && res.body, '源未返回可用内容。')
    requireUpdate(!(Number(res.headers.get('content-length')) > max), '响应超过大小限制。')
    let size = 0
    const chunks = []
    for await (const bytes of res.body) {
      size += bytes.byteLength
      requireUpdate(size <= max, '响应超过大小限制。')
      chunks.push(bytes)
    }
    return Buffer.concat(chunks)
  } catch (e) {
    if (e instanceof UpdateError) throw e
    throw new UpdateError(ac.signal.aborted ? '连接超时。' : '连接失败或发生重定向。')
  } finally { clearTimeout(timer); ac.abort() }
}

async function metadata(base) {
  const bytes = await request(base, '', 6 * MiB, 6500)
  let doc
  try { doc = JSON.parse(bytes) } catch {}
  requireUpdate(doc?.name === NAME && doc.versions && typeof doc.versions === 'object' && !Array.isArray(doc.versions), '源返回的包名或版本表不匹配。')
  return doc
}

function release(doc, key) {
  const row = doc.versions[key]
  const integrity = row?.dist?.integrity
  requireUpdate(row?.name === NAME && row.version === key && typeof integrity === 'string' &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity), '源缺少匹配的版本和 SHA-512 摘要。')
  return integrity
}

export async function checkRegistry(source, prerelease) {
  const failures = []
  for (const key of source.order) {
    const base = source.base || registries.get(key)
    try {
      const doc = await metadata(base)
      const candidates = Object.keys(doc.versions).filter(item => {
        const v = version(item)
        return v && (prerelease || !v.pre.length) && !doc.versions[item]?.deprecated
      })
      // Respect a publisher's stable rollout; opt-in previews use SemVer rather than lexical tag order.
      const latest = doc['dist-tags']?.latest
      const target = !prerelease && candidates.includes(latest) ? latest : candidates.sort(compare).at(-1)
      requireUpdate(target, '该通道没有可用版本。')
      const integrity = release(doc, target)
      return { target, key, base, integrity, failures }
    } catch (err) { failures.push(`${key}: ${explain(err)}`) }
  }
  throw new UpdateError(failures.join(' '))
}

// Mirror metadata alone must not be able to introduce executable code. Require an
// independent source's digest (or the exact per-version pin for the private source).
export async function download(source, plan) {
  if (plan.key === 'private') {
    requireUpdate(source.base === plan.base && source.pins?.[plan.target] === plan.integrity, '私有源版本摘要未授权或已变更。')
  } else if (plan.key !== 'npm') {
    let verified = false
    for (const [key, base] of registries) {
      if (key === plan.key || plan.failures.some(line => line.startsWith(key + ':'))) continue
      let doc
      try { doc = await metadata(base) } catch { continue }
      requireUpdate(release(doc, plan.target) === plan.integrity, '镜像与独立来源的摘要不一致。')
      verified = true
      break
    }
    requireUpdate(verified, '暂时没有独立来源可核对镜像摘要。')
  }
  const suffix = `/-/${NAME}-${plan.target}.tgz`
  let data, failure
  for (const key of source.order.slice(source.order.indexOf(plan.key))) {
    try {
      data = await request(source.base || registries.get(key), suffix, 12 * MiB, 25000)
      break
    } catch (err) { failure = err }
  }
  if (!data) throw failure
  requireUpdate(digest(data) === plan.integrity, '下载包 SHA-512 不匹配。')
  return unpack(data)
}

// Parse only npm's regular ustar subset into memory. No path is written until
// the entire archive has passed checks, including Windows aliases and collisions.
export async function unpack(data) {
  let tar
  try { tar = await promisify(gunzip)(data, { maxOutputLength: 48 * MiB }) } catch {}
  requireUpdate(tar && tar.length % 512 === 0, '压缩包损坏或展开后过大。')
  const files = new Map(), used = new Map()
  let pos = 0
  while (pos + 512 <= tar.length) {
    const header = tar.subarray(pos, pos + 512)
    if (header.every(b => !b)) break
    const field = (at, size) => header.subarray(at, at + size).toString('latin1').replace(/\0.*$/s, '')
    const octal = (at, size) => {
      const raw = field(at, size).trim()
      requireUpdate(/^[0-7]+$/.test(raw), '归档字段格式不受支持。')
      return parseInt(raw, 8)
    }
    const sum = header.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0)
    requireUpdate(sum === octal(148, 8) && field(257, 6) === 'ustar' && [0, 48].includes(header[156]), '归档头损坏，或含链接、目录及扩展条目。')
    const prefix = field(345, 155), name = (prefix ? prefix + '/' : '') + field(0, 100)
    const parts = name.split('/')
    requireUpdate(parts.shift() === 'package' && parts.length <= 16 && name.length <= 235 && parts.every(part =>
      /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part) && !part.endsWith('.') && !/^(?:node_modules|con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)), '归档路径不安全。')
    const relative = parts.join('/')
    requireUpdate(/^(?:(?:lib|docs|locale|tools|vendor)\/.*\.(?:js|mjs|cjs|md|css|json|yml|svg|png)|vendor\/hall-react\/LICENSE-react(?:-dom)?|package\.json|cordis\.patch\.yml|README\.md|LICENSE|CHANGELOG\.md|DESIGN_SYSTEM\.md)$/.test(relative), '归档含超出插件范围的文件。')
    for (let i = 1; i <= parts.length; i++) {
      const sub = parts.slice(0, i).join('/'), key = sub.toLowerCase()
      requireUpdate(!used.has(key) || (i < parts.length && used.get(key) === sub + '/'), '归档路径重复或大小写冲突。')
      used.set(key, i < parts.length ? sub + '/' : sub)
    }
    const size = octal(124, 12)
    pos += 512
    requireUpdate(files.size < 1800 && size <= 8 * MiB && pos + size <= tar.length, '文件数量或大小超限。')
    files.set(relative, tar.subarray(pos, pos + size))
    pos += Math.ceil(size / 512) * 512
  }
  requireUpdate(pos + 1024 <= tar.length && tar.subarray(pos).every(b => !b), '归档尾部异常。')
  return files
}
