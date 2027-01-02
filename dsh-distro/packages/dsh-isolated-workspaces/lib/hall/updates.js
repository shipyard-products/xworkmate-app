import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { safeRemoveDir } from '../fs-utils.js'
import { resolveMainProfileName } from '../paths.js'
import { NAME, UpdateError, requireUpdate as ensure, explain, version, compare, digest, sourceFor, checkRegistry, download } from './updates-package.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const json = data => { try { return JSON.parse(data) } catch { return null } }
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const same = (a, b) => path.relative(a, b) === ''
const literal = p => same(fs.realpathSync.native(p), p)
const writeNew = (file, bytes) => fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
function read(file, limit = 2 ** 20) {
  const s = stat(file)
  ensure(s?.isFile() && s.size <= limit && literal(file), '文件缺失、过大或路径含联接。')
  return fs.readFileSync(file)
}
function directory(p) {
  ensure(stat(p)?.isDirectory() && literal(p), '安装目录异常或经过联接。')
  return p
}
function loaded() {
  try {
    const doc = json(read(path.join(fs.realpathSync.native(root), 'package.json')))
    if (doc?.name === NAME && version(doc.version)) return doc.version
  } catch {}
  return null
}
// Capture once, NOT after restart: a stale host reading a changed manifest isn't proof of activation.
const bootVersion = loaded()

function paths(home) {
  ensure(typeof home === 'string' && path.isAbsolute(home), '无法定位桌面档案。')
  const profile = directory(path.join(directory(path.join(directory(home), 'profiles')), resolveMainProfileName(home)))
  const modules = directory(path.join(profile, 'node_modules'))
  return {
    profile, modules, entry: path.join(modules, NAME), manifest: path.join(profile, 'package.json'),
    lock: path.join(profile, '.hall-update.lock'), policy: path.join(profile, 'hall-update-sources.json'),
  }
}

function inspect(home) {
  const p = paths(home)
  const raw = read(p.manifest).toString('utf8')
  const profile = json(raw), spec = profile?.dependencies?.[NAME]
  ensure(Array.isArray(profile?.dsh?.profile?.bundles) && profile.dsh.profile.bundles.includes(NAME), '未找到启用的桌面插件声明。')
  ensure(typeof spec === 'string' && (version(spec.replace(/^[~^]/, '')) || ['latest', '*'].includes(spec)), '开发版或非标准依赖，仅支持检查。')
  const s = stat(p.entry)
  ensure(s, '找不到已安装的插件。')
  const pkg = fs.realpathSync.native(p.entry)
  // Only recognize pnpm's *own* versioned virtual store. Never traverse a junction
  // for writing. During install the old entry itself is renamed, target untouched.
  const pnpm = s.isSymbolicLink()
  let folder
  if (pnpm) {
    const store = path.join(p.modules, '.pnpm')
    const parts = path.relative(store, pkg).split(path.sep)
    folder = parts[0]
    ensure(parts.length === 3 && parts[1] === 'node_modules' && parts[2] === NAME && folder.startsWith(NAME + '@') &&
      stat(path.join(p.modules, '.modules.yaml'))?.isFile(), '开发联接或来源未知的联接，仅支持检查。')
    directory(store); directory(path.join(store, folder)); directory(path.dirname(pkg))
  } else directory(p.entry)
  directory(pkg)
  ensure(!stat(path.join(pkg, '.git')) && !stat(path.join(pkg, '.hg')), '开发目录，仅支持检查。')
  const installed = json(read(path.join(pkg, 'package.json')))
  ensure(installed?.name === NAME && version(installed.version), '本地包身份或版本异常。')
  if (pnpm) ensure(folder === `${NAME}@${installed.version}` || folder.startsWith(`${NAME}@${installed.version}_`), '虚拟仓路径与安装版本不符。')
  return { ...p, pkg, installed, pnpm, raw, spec, version: installed.version }
}

function validate(files, before, plan) {
  const next = json(files.get('package.json'))
  ensure(next?.name === NAME && next.version === plan.target && next.type === 'module' && next.main === 'lib/index.js' &&
    next.exports?.['.'] === './lib/index.js' && next.exports?.['./client'] === './lib/client.js' &&
    next.dsh?.bundle?.patch === './cordis.patch.yml' && next.dsh?.client?.platform === 'web', '插件包身份、版本或入口不匹配。')
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies', 'engines']) {
    ensure(isDeepStrictEqual(before[key] || {}, next[key] || {}), '依赖或宿主要求已变，请由插件管理器升级。')
  }
  ensure(!next.bin && !next.gypfile && !next.bundleDependencies && !next.bundledDependencies &&
    !Object.keys(next.scripts || {}).some(k => /^(preinstall|install|postinstall|prepare|prepublish|preprepare|postprepare)$/i.test(k)), '包包含不支持的安装钩子。')
  for (const key of ['lib/index.js', 'lib/client.js', 'lib/hall/updates.js', 'lib/hall/updates-package.js',
    'lib/hall/updates.client.js', 'lib/hall/standalone.js', 'cordis.patch.yml']) {
    ensure(files.get(key)?.length > 0, '更新包缺少大厅或插件入口。')
  }
}

function fingerprint(dir) {
  directory(dir)
  const rows = []
  let size = 0, count = 0
  function visit(at, depth) {
    ensure(depth < 24, '插件目录嵌套过深。')
    for (const name of fs.readdirSync(at).sort()) {
      const file = path.join(at, name), s = stat(file)
      ensure(++count <= 5000, '插件文件过多。')
      ensure(!/^(?:\.npmrc|\.env(?:\..*)?|\.credentials(?:\..*)?|\.git|\.hg|node_modules)$/i.test(name),
        '插件含本地配置、开发目录或私有依赖，仅支持检查。')
      if (s.isDirectory()) { visit(file, depth + 1); continue }
      ensure(s.isFile() && (size += s.size) <= 80 * 1024 * 1024, '插件中存在联接或异常文件，仅支持检查。')
      rows.push([path.relative(dir, file).split(path.sep).join('/'), digest(fs.readFileSync(file))])
    }
  }
  visit(dir, 0)
  return treeHash(rows)
}
const treeHash = rows => digest(JSON.stringify(rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))

function replaced(before, target) {
  const matches = [...before.raw.matchAll(/("dsh-isolated-workspaces"\s*:\s*")([^"\\]*)(")/g)]
  ensure(matches.length === 1 && matches[0][2] === before.spec, '插件声明不唯一或不支持安全替换。')
  const doc = json(before.raw)
  doc.dependencies[NAME] = target
  const raw = before.raw.replace(matches[0][0], matches[0][1] + target + '"')
  ensure(isDeepStrictEqual(json(raw), doc), '更新声明校验失败。')
  return raw
}
// A newly created tree can be briefly held open on Windows. Repeat only a
// rejected rename, checking the original object and destination each time.
async function moveEntry(from,to) {
  const initial=fs.lstatSync(from)
  for(let attempt=0;;attempt++) {
    const now=fs.lstatSync(from)
    ensure(initial.dev===now.dev && initial.ino===now.ino && !stat(to),'更新入口已变更，停止替换。')
    try { fs.renameSync(from,to); return }
    catch(err) {
      if (attempt>=4 || !['EBUSY','EPERM','EACCES'].includes(err.code)) throw err
      await delay(40 * (2 ** attempt))
    }
  }
}
function swapManifest(before, expected, next) {
  const tmp = path.join(before.profile, `.hall-${randomUUID()}.tmp`)
  writeNew(tmp, next)
  try {
    ensure(read(before.manifest).toString('utf8') === expected, '桌面配置已变更，请重新检查。')
    fs.renameSync(tmp, before.manifest)
  } finally { if (stat(tmp)) fs.unlinkSync(tmp) }
}

// A fresh main host only acknowledges at the end of successful plugin initialization.
function acknowledge(env) {
  if (env.isStandalone || !bootVersion) return false
  try {
    const p = paths(env.mainHome)
    if (!stat(p.lock)) return false
    const challenge = json(read(path.join(directory(p.lock), 'challenge.json'), 1024))
    if (challenge?.version !== bootVersion || !/^[0-9a-f-]{36}$/.test(challenge.id) ||
        !same(inspect(env.mainHome).pkg, fs.realpathSync.native(root))) return false
    writeNew(path.join(p.lock, challenge.id), JSON.stringify({ version: bootVersion, pid: process.pid }))
    return true
  } catch { return false }
}
async function restart(env, lock, target) {
  const id = randomUUID(), file = path.join(directory(lock), 'challenge.json'), receipt = path.join(lock, id)
  let timer
  writeNew(file, JSON.stringify({ id, version: target }))
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new UpdateError('主端重启超时。')), 90000)
    })
    const result = await Promise.race([env.restartMain(), deadline])
    ensure(result?.ok && result.state === 'running', '主端未启动。')
    for (let i = 0; i < 80 && !stat(receipt); i++) await delay(125)
    ensure(stat(receipt), '未收到主端插件加载回执。')
    const ack = json(read(receipt, 1024))
    ensure(ack?.version === target && Number.isInteger(ack.pid) && (!result.pid || ack.pid === result.pid), '主端插件回执与版本或进程不一致。')
  } catch (err) {
    throw err instanceof UpdateError ? err : new UpdateError('主端重启失败。')
  } finally {
    clearTimeout(timer)
    fs.unlinkSync(file)
    if (stat(receipt)) fs.unlinkSync(receipt)
  }
}

async function install(env, plan, source, closed) {
  const files = await download(source, plan)
  ensure(!closed(), '大厅已关闭，已取消安装。')
  const old = inspect(env.mainHome)
  ensure(old.version === plan.local && digest(old.raw) === plan.profileHash && old.pkg === plan.pkg &&
    old.pnpm === plan.pnpm && compare(plan.target, old.version) > 0, '本地安装已变化，请重新检查。')
  validate(files, old.installed, plan)
  const next = replaced(old, plan.target), id = randomUUID()
  const stage = path.join(old.modules, `.hall-stage-${id}`), backup = path.join(old.modules, `.hall-backup-${id}`)
  const previous = old.pnpm ? old.pkg : backup
  const newHash = treeHash([...files].map(([name, data]) => [name, digest(data)]))
  const oldHash = fingerprint(old.pkg)
  ensure(oldHash === plan.treeHash, '本地安装已变化，请重新检查。')
  const log = path.join(old.profile, `.hall-backup-${id}.json`)
  fs.mkdirSync(old.lock, { mode: 0o700 })
  let saved = false, active = false, pinned = false, attempted = false, staged = false, recover = false, quarantine = false
  try {
    fs.mkdirSync(stage, { mode: 0o700 }); staged = true
    for (const [name, bytes] of files) {
      const file = path.join(stage, name)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      writeNew(file, bytes)
    }
    ensure(fingerprint(stage) === newHash && !stat(backup), '暂存校验失败。')
    // Keep the previous entry untouched; store only the safe pin + hashes, never
    // copy the whole profile or user credentials into a journal.
    writeNew(log, JSON.stringify({ id, previous: old.version, spec: old.spec, target: plan.target,
      previousHash: oldHash, targetHash: newHash, integrity: plan.integrity, pnpm: old.pnpm }))
    await moveEntry(old.entry, backup); saved = true
    ensure(fingerprint(previous) === oldHash && (!old.pnpm || same(fs.realpathSync.native(backup), previous)), '备份校验失败。')
    await moveEntry(stage, old.entry); staged = false; active = true
    swapManifest(old, old.raw, next); pinned = true
    ensure(fingerprint(old.entry) === newHash, '新插件校验失败。')
    attempted = true
    await restart(env, old.lock, plan.target)
    const after = inspect(env.mainHome)
    ensure(after.version === plan.target && after.spec === plan.target && !after.pnpm && fingerprint(after.entry) === newHash,
      '重启后版本或文件核对失败。')
    return { outcome: 'installed', backupId: id, version: plan.target }
  } catch (error) {
    if (!saved) throw error
    let restored = false
    try {
      directory(old.modules)
      ensure(fingerprint(previous) === oldHash && (!old.pnpm || same(fs.realpathSync.native(backup), previous)), '旧版备份已变更。')
      if (active) {
        // If the host mutated or damaged its own files, keep that directory for
        // inspection. Do not recursively delete files we did not install.
        ensure(!stat(stage), '临时目录已占用。')
        if (stat(old.entry)) {
          directory(old.entry)
          try { quarantine = fingerprint(old.entry) !== newHash } catch { quarantine = true }
          await moveEntry(old.entry, stage); staged = true
        }
      }
      ensure(!stat(old.entry), '插件入口被占用。')
      await moveEntry(backup, old.entry)
      if (pinned) swapManifest(old, next, old.raw)
      const verifyRestored = () => {
        const back = inspect(env.mainHome)
        ensure(back.version === old.version && back.spec === old.spec && back.pnpm === old.pnpm &&
          same(back.pkg,old.pkg) && fingerprint(back.pkg) === oldHash, '回退后校验失败。')
      }
      verifyRestored()
      restored = true
      if (attempted) {
        try { await restart(env, old.lock, old.version) }
        finally {
          restored = false
          verifyRestored()
          restored = true
        }
      }
      return { outcome: 'rolledBack', version: old.version, error: explain(error), restarted: attempted, backupId: quarantine ? id : undefined }
    } catch (rollback) {
      recover = !restored
      return { outcome: restored ? 'restartFailed' : 'recoveryRequired', backupId: id, error: explain(error), rollbackError: explain(rollback) }
    }
  } finally {
    if (!recover) {
      if (!quarantine && staged && stat(stage)) safeRemoveDir(stage)
      if (!quarantine && !stat(backup) && stat(log)) fs.unlinkSync(log)
      fs.rmdirSync(old.lock)
    }
  }
}

export function createUpdates(env) {
  let pending, busy = false, disposed = false, last
  function current() {
    try {
      const p = inspect(env.mainHome)
      let blocked = null
      if (stat(p.lock)) blocked = '存在更新锁：操作尚未结束或上次更新中断，请先核对安装与备份。'
      else if (!bootVersion || p.version !== bootVersion || !same(p.pkg, fs.realpathSync.native(root))) blocked = '磁盘与当前大厅不一致，请完全退出后重新打开。'
      else if (!env.isStandalone || typeof env.restartMain !== 'function') blocked = '请从支持主端重启的独立大厅安装。'
      return { local: p.version, kind: p.pnpm ? 'pnpm' : 'npm', blocked, p }
    } catch (err) { return { local: bootVersion, kind: 'protected', blocked: explain(err) } }
  }
  function status() {
    const { local, kind, blocked } = current()
    return { name: NAME, local, kind, blocked, last, busy }
  }
  function resolveSource(args) {
    if (args.source !== 'private') return sourceFor(args)
    const { policy } = paths(env.mainHome)
    return sourceFor(args, stat(policy) ? json(read(policy, 32768)) : null)
  }
  async function dispatch(args = {}, caller) {
    ensure(!disposed && caller?.source === 'ui', '更新仅限大厅手动操作。')
    if (!args || args.action === 'status') return status()
    ensure(!busy, '已有更新操作正在执行。')
    busy = true
    try {
      const prior = pending
      pending = null
      if (args.action === 'check') {
        const source = resolveSource(args)
        const plan = await checkRegistry(source, args.prerelease === true)
        const { local, kind, blocked, p } = current()
        const available = !!local && compare(plan.target, local) > 0
        const missingPin = plan.key === 'private' && source.pins?.[plan.target] !== plan.integrity
        const reason = blocked || (missingPin ? '私有源未预置匹配此版本的 SHA-512 摘要。' : null)
        if (!reason && available && !disposed) pending = { ...plan, local, source: source.key, token: randomUUID(),
          expires: Date.now() + 180000, profileHash: digest(p.raw), treeHash: fingerprint(p.pkg), pkg: p.pkg, pnpm: p.pnpm }
        return { name: NAME, local, kind, blocked: reason, available, source: plan.key, target: plan.target,
          failures: plan.failures, integrity: plan.integrity, token: pending?.token }
      }
      ensure(args.action === 'install' && prior && args.confirm === true && prior.token === args.token &&
        prior.expires > Date.now(), '请重新检查并确认更新。')
      ensure(!current().blocked, '安装状态已变更，请重新检查。')
      const source = resolveSource({ source: prior.source, registry: prior.base })
      last = undefined
      try { last = await install(env, prior, source, () => disposed) }
      catch (err) { last = { outcome: 'failed', error: explain(err) } }
      return { ...status(), last, busy: false }
    } catch (err) { throw new UpdateError(explain(err)) }
    finally { busy = false }
  }
  return { dispatch, ready: () => acknowledge(env), dispose() { pending = null; disposed = true } }
}
