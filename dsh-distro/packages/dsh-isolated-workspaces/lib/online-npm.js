// npm owns dependency resolution and extraction. Only the guarded net adapter
// sees the Internet; npm gets a short-lived, read-only, loopback registry.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createGunzip } from 'node:zlib'
import { safeRemoveDir } from './fs-utils.js'

const MiB = 1024 * 1024
const registryHosts = ['https://registry.npmjs.org', 'https://registry.npmmirror.com']
const invalid = 'npm 包来源、版本或完整性不匹配 / Invalid npm source, version or integrity'
const dependency = '依赖缺失或来源不受支持，仅允许注册表包 / Missing or unsupported dependency; registry packages only'
const unsafe = 'npm 安装目录或入口不安全 / Unsafe npm installation directory or entry point'
const failed = 'npm 依赖安装失败，请检查版本和网络 / npm dependency installation failed; check versions and network'
const cancelled = 'npm 安装已取消或超时 / npm installation cancelled or timed out'
const limit = 'npm 安装超过大小或数量限制 / npm installation size or count limit exceeded'
class NpmError extends Error {}
function check(value, message = invalid) { if (!value) throw new NpmError(message) }
function record(v) { return v && typeof v === 'object' && !Array.isArray(v) }
function component(s) {
  return typeof s === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(s) && !s.endsWith('.') &&
    !/^(?:node_modules|__proto__|constructor|prototype|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?)$/i.test(s)
}
function packageName(name) {
  if (typeof name !== 'string' || name.length > 214) return false
  const parts = name.split('/')
  return parts.length === 1 ? component(name) : parts.length === 2 && name.startsWith('@') && component(parts[0].slice(1)) && component(parts[1])
}
function exact(v) {
  return typeof v === 'string' && v.length <= 256 && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i.test(v)
}
function sri(s) { return typeof s === 'string' && /^sha512-[a-zA-Z0-9+/]{86}==$/.test(s) }
function tarPath(name, version) { return `${name}/-/${name.split('/').at(-1)}-${version}.tgz` }
function validate(info, dir) {
  check(packageName(info?.source) && exact(info.version) && sri(info.integrity) && registryHosts.includes(info.registry))
  check(info.tarball === `${info.registry}/${tarPath(info.source, info.version)}`)
  check(path.isAbsolute(dir) && path.basename(dir) && fs.lstatSync(dir).isDirectory() && !path.relative(dir, fs.realpathSync.native(dir)), unsafe)
}

// No git shorthand, file:, paths, remote tarballs, workspace references or
// URL-like tags; npm: aliases must themselves denote registry specs.
function dependencies(pkg) {
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const entries = pkg[field] ?? {}
    check(record(entries), dependency)
    for (const [name, spec] of Object.entries(entries)) {
      check(packageName(name) && typeof spec === 'string' && spec.length <= 512, dependency)
      const alias = /^npm:((?:@[^/]+\/)?[^@]+)(?:@(.+))?$/.exec(spec)
      if (alias) check(packageName(alias[1]), dependency)
      const range = alias ? alias[2] ?? '*' : spec
      check(/^[a-z0-9 .~*+^<>=|-]*$/i.test(range) && !/^\.|\.(?:tgz|tar\.gz)$/i.test(range.trim()), dependency)
    }
  }
  check(!pkg.bundleDependencies?.length && !pkg.bundledDependencies?.length && pkg.bundleDependencies !== true && pkg.bundledDependencies !== true, dependency)
}

function runtime(needCli) {
  const win = process.platform === 'win32'
  const exe = win ? 'node.exe' : 'node'
  const env = process.env
  const resources = process.resourcesPath || (win && env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs/DeepSeek Harness/resources'))
  const roots = [resources && path.join(resources, 'runtime/primary-runtime'),
    path.join(os.homedir(), '.dsh/dsh-runtimes/dsh-primary-runtime')]
  const dirs = [ ...roots.filter(Boolean).map(r => path.join(r, 'dependencies/node/bin')),
    !process.versions.electron && path.dirname(process.execPath),
    ...(win ? [env.ProgramFiles && path.join(env.ProgramFiles, 'nodejs')] : ['/usr/local/bin', '/usr/bin', '/opt/homebrew/bin']),
    ...(env.PATH || '').split(path.delimiter) ].filter(d => d && path.isAbsolute(d))
  const file = f => { try { return fs.statSync(f).isFile() } catch { return false } }
  const node = dirs.map(d => path.join(d, exe)).find(file)
  check(node, '未找到 Node.js 运行时 / Node.js runtime not found')
  if (!needCli) return { node }
  const cli = dirs.flatMap(d => [path.join(d, 'node_modules/npm/bin/npm-cli.js'), path.join(d, '../lib/node_modules/npm/bin/npm-cli.js'),
    ...(win ? [] : [path.join(d, '../share/nodejs/npm/bin/npm-cli.js')])]).find(file)
  check(cli, '需安装带 npm 的 Node.js / Install Node.js with npm to download dependencies')
  return { node, cli }
}

// Expose only selected manifest fields. In particular, never hand registry
// hooks, embedded shrinkwrap instructions, or untrusted dist URLs to npm.
function packument(doc, name, info, base, tarballs) {
  check(doc?.name === name && record(doc.versions), dependency)
  const versions = Object.create(null)
  for (const [version, m] of Object.entries(doc.versions)) {
    if (!exact(version) || m?.name !== name || m.version !== version || !sri(m.dist?.integrity)) continue
    const key = tarPath(name, version)
    if (m.dist.tarball !== `${info.registry}/${key}`) continue
    if (name === info.source && version === info.version) check(m.dist.integrity === info.integrity)
    try { dependencies(m) } catch { continue }
    const row = { name, version, dist: { integrity: m.dist.integrity, tarball: base + key } }
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta', 'os', 'cpu', 'libc', 'engines']) {
      if (Object.hasOwn(m, field)) row[field] = m[field]
    }
    versions[version] = row
    check(!tarballs.has(key) || tarballs.get(key) === m.dist.integrity)
    tarballs.set(key, m.dist.integrity)
    check(tarballs.size <= 150000, limit)
  }
  check(name === info.source ? versions[info.version] : Object.keys(versions).length, dependency)
  const tags = Object.fromEntries(Object.entries(doc['dist-tags'] || {}).filter(([tag, v]) => component(tag) && exact(v) && versions[v]))
  return { name, versions, 'dist-tags': tags }
}

async function withRegistry(info, signal, getBytes, install) {
  const tarballs = new Map(), served = new Set()
  let base, count = 0, total = 0, expanded = 0, cause
  const prefix = `/${randomUUID()}/`
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'GET' || !req.url.startsWith(prefix)) { res.writeHead(404).end(); return }
    try {
      check(++count <= 4096 && !signal.aborted, signal.aborted ? cancelled : limit)
      const key = decodeURIComponent(req.url.slice(prefix.length))
      const hash = tarballs.get(key)
      check(hash || packageName(key), dependency)
      const url = `${info.registry}/${hash ? key : key.replace('/', '%2f')}`
      const data = await getBytes(url, { signal, maxBytes: (hash ? 64 : 32) * MiB })
      total += data.length
      check(total <= 512 * MiB, limit)
      if (hash) {
        check('sha512-' + createHash('sha512').update(data).digest('base64') === hash)
        // Bound compressed bombs before npm can write their contents to disk.
        const stream = createGunzip({ signal })
        stream.end(data)
        for await (const chunk of stream) {
          expanded += chunk.length
          check(expanded <= 384 * MiB, limit)
        }
        served.add(key)
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(data)
      } else {
        const doc = packument(JSON.parse(data.toString('utf8')), key, info, base, tarballs)
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(doc))
      }
    } catch (e) {
      cause ??= e instanceof NpmError ? e : new NpmError(failed)
      res.writeHead(404).end()
    }
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    base = `http://127.0.0.1:${server.address().port}${prefix}`
    try { await install(base, tarballs, served) } catch (e) { throw cause || e }
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

async function runNpm({ node, cli }, dir, registry, signal) {
  const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dsh-npm-'))
  try {
    const env = { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home, TMPDIR: home,
      PATH: path.dirname(node), NPM_CONFIG_USERCONFIG: path.join(home, 'user.npmrc'), NPM_CONFIG_GLOBALCONFIG: path.join(home, 'global.npmrc'),
      NPM_CONFIG_CACHE: path.join(home, 'cache'), NPM_CONFIG_IGNORE_SCRIPTS: 'true' }
    if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot
    const args = [cli, 'install', '--prefix', dir, `--registry=${registry}`, '--workspaces=false', '--no-bin-links',
      '--ignore-scripts', '--allow-git=none', '--allow-file=none', '--allow-directory=none', '--allow-remote=none',
      '--lockfile-version=3', '--replace-registry-host=never', '--fetch-retries=0', '--fetch-timeout=45000', '--maxsockets=6',
      '--no-audit', '--no-fund', '--no-update-notifier', '--no-progress', '--logs-max=0', '--loglevel=error']
    check(!signal.aborted, cancelled)
    await new Promise((resolve, reject) => {
      const child = spawn(node, args, { cwd: dir, env, shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      const stop = () => child.kill()
      signal.addEventListener('abort', stop, { once: true })
      let stderr = ''
      child.stderr.on('data', data => { if (stderr.length < 8192) stderr += data })
      child.once('error', () => reject(new NpmError(failed)))
      child.once('close', code => {
        signal.removeEventListener('abort', stop)
        if (code === 0) resolve()
        else reject(new NpmError(/\b(?:ERESOLVE|ETARGET|EBADPLATFORM|EBADENGINE)\b/.test(stderr) ? dependency : failed))
      })
    })
  } finally { safeRemoveDir(home) }
}

function readJson(file) {
  const stat = fs.lstatSync(file)
  check(stat.isFile() && stat.nlink === 1 && stat.size <= 16 * MiB, unsafe)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
function checkTree(root, packages, local) {
  let count = 0, bytes = 0
  function visit(dir, depth) {
    check(depth <= 80, limit)
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name), st = fs.lstatSync(file)
      check(++count <= 50000, limit)
      if (path.basename(dir) === 'node_modules' && !(local && file === path.join(root, 'node_modules/.package-lock.json'))) {
        // Also reject undeclared bundled packages inside a downloaded tarball.
        check(st.isDirectory(), unsafe)
        const rel = path.relative(root, file).split(path.sep).join('/')
        if (name.startsWith('@')) {
          for (const p of fs.readdirSync(file)) check(Object.hasOwn(packages, `${rel}/${p}`), dependency)
        } else check(Object.hasOwn(packages, rel), dependency)
      }
      if (st.isDirectory()) visit(file, depth + 1)
      else {
        check(st.isFile() && st.nlink === 1, unsafe)
        bytes += st.size
        check(bytes <= 320 * MiB && st.size <= 256 * MiB, limit)
      }
    }
  }
  visit(root, 0)
}
function bins(pkg, packageDir) {
  const entries = typeof pkg.bin === 'string' ? { [pkg.name.split('/').at(-1)]: pkg.bin } : pkg.bin ?? {}
  check(record(entries), unsafe)
  return Object.fromEntries(Object.entries(entries).map(([name, value]) => {
    check(component(name) && typeof value === 'string', unsafe)
    const rel = value.replace(/^\.\//, '')
    check(!/[\\:\x00-\x1f]/.test(rel) && rel.split('/').every(p => p && !/[. ]$/.test(p)), unsafe)
    const file = path.join(packageDir, rel)
    check(fs.lstatSync(file).isFile() && !path.relative(file, fs.realpathSync.native(file)), unsafe)
    return [name, file]
  }))
}

function inspect(info, dir, local) {
  validate(info, dir)
  const lockPath = path.join(dir, 'package-lock.json')
  const lock = readJson(lockPath)
  const root = 'node_modules/' + info.source
  check(lock?.lockfileVersion === 3 && record(lock.packages) && lock.packages[root]?.integrity === info.integrity)
  checkTree(dir, lock.packages, local)
  for (const p of [lock.packages[''], readJson(path.join(dir, 'package.json'))]) {
    check(p?.dependencies?.[info.source] === info.version && Object.keys(p.dependencies).length === 1)
  }
  let result
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key) continue
    const parts = key.slice('node_modules/'.length).split('/node_modules/')
    check(key.startsWith('node_modules/') && parts.every(packageName), unsafe)
    const name = entry.name ?? parts.at(-1)
    check(packageName(name) && exact(entry.version) && !entry.link && sri(entry.integrity))
    dependencies(entry)
    const tar = tarPath(name, entry.version)
    const url = `${info.registry}/${tar}`
    if (local) {
      check(entry.resolved === local.base + tar && local.tarballs.get(tar) === entry.integrity)
      entry.resolved = url
    } else check(entry.resolved === url)
    const packageDir = path.join(dir, key)
    if (key !== root && entry.optional && !fs.existsSync(packageDir)) continue
    check(!local || local.served.has(tar))
    const pkg = readJson(path.join(packageDir, 'package.json'))
    check(pkg.name === name && pkg.version === entry.version)
    dependencies(pkg)
    // A published manifest may differ from its packument. Required imports
    // must resolve inside this version, never from an enclosing workspace.
    for (const dep of Object.keys(pkg.dependencies || {})) {
      if (Object.hasOwn(pkg.optionalDependencies || {}, dep)) continue
      let parent = key
      while (parent && !Object.hasOwn(lock.packages, `${parent}/node_modules/${dep}`)) {
        parent = parent.slice(0, Math.max(0, parent.lastIndexOf('/node_modules/')))
      }
      const depKey = (parent ? parent + '/' : '') + 'node_modules/' + dep
      check(Object.hasOwn(lock.packages, depKey) && fs.existsSync(path.join(dir, depKey, 'package.json')), dependency)
    }
    if (key === root) {
      check(name === info.source && pkg.version === info.version && url === info.tarball)
      const binPaths = bins(pkg, packageDir)
      if (info.bins) check(Array.isArray(info.bins) && info.bins.length === Object.keys(binPaths).length && info.bins.every(b => Object.hasOwn(binPaths, b)))
      result = { packageDir, binPaths, node: runtime(false).node }
    }
  }
  check(result)
  if (local) {
    // Never persist the ephemeral registry or its bearer path.
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n')
    fs.rmSync(path.join(dir, 'node_modules/.package-lock.json'), { force: true })
  }
  return result
}

export async function inspectNpm(info, dir) {
  try { return inspect(info, dir) } catch (e) { throw e instanceof NpmError ? e : new NpmError(invalid) }
}

export async function stageNpm(info, dir, { signal, getBytes } = {}) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, 180000)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    check(!signal?.aborted, cancelled)
    validate(info, dir)
    check(!fs.readdirSync(dir).length, unsafe)
    const tools = runtime(true)
    const download = getBytes || (await import('./online-net.js')).getBytes
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ private: true, dependencies: { [info.source]: info.version } }), { flag: 'wx' })
    let result
    await withRegistry(info, controller.signal, download, async (base, tarballs, served) => {
      await runNpm(tools, dir, base, controller.signal)
      check(!controller.signal.aborted, cancelled)
      result = inspect(info, dir, { base, tarballs, served })
    })
    return result
  } catch (e) {
    if (controller.signal.aborted) throw new NpmError(cancelled)
    throw e instanceof NpmError ? e : new NpmError(failed)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    abort()
  }
}
