/**
 * 监测中心 · 主界面救援后端（不依赖 AI 模型，直接在大厅只读诊断与受控恢复主界面）。
 *
 * 职责边界：
 * 1. 只读诊断：主界面最近一次故障摘要、官方崩溃报告（crash-*.json/log）、插件管理器失败日志、
 *    主端 profiles/desktop/package.json / cordis.patch.yml / pnpm-lock.yaml 健康状态；
 * 2. 单插件安全禁/启：使用官方兼容锁与写前自动备份，仅增删 profiles/desktop/package.json 的
 *    dsh.profile.bundles 中指定第三方插件，保护官方 @deepseek-ai/* 核心包且绝不清空其他插件；
 * 3. 配置与锁文件备份回滚：列出已知安全备份目录中包含可恢复主端配置/锁文件的快照，
 *    回滚前先为当前现场拍保护快照，按白名单文件名逐项原子还原。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readJsonSafe, writeJsonAtomic } from './fs-utils.js'
import { resolveMainProfileDir, resolveMainProfileName } from './paths.js'

const OFFICIAL_PREFIX = '@deepseek-ai/'
const DESKTOP_REQUIRED = '@deepseek-ai/dsh-desktop-host'
const RESCUE_BACKUP_ROOT_NAMES = ['workspace-install-backups', 'safety']
const MAX_LOG_BYTES = 12 * 1024
const MAX_LOGS = 5
const MAX_BACKUPS = 20

const RESTORABLE_FILE_MAP = [
  { backupNames: ['package.json', 'desktop-package.json'], targetRel: 'package.json', label: 'package.json' },
  { backupNames: ['pnpm-lock.yaml', 'desktop-pnpm-lock.yaml'], targetRel: 'pnpm-lock.yaml', label: 'pnpm-lock.yaml' },
  { backupNames: ['cordis.patch.yml', 'desktop-cordis.patch.yml'], targetRel: 'cordis.patch.yml', label: 'cordis.patch.yml' },
  { backupNames: ['node-modules-pnpm-lock.yaml', 'modules-lock.yaml'], targetRel: path.join('node_modules', '.pnpm', 'lock.yaml'), label: 'node_modules/.pnpm/lock.yaml', requireParent: true },
]

export function redactRescueText(text) {
  return String(text || '')
    .replace(/\?(?:token|ticket|code|auth|key)=\S+/gi, '?***')
    .replace(/\b(Bearer|Basic)\s+\S+/ig, '$1 …')
    .replace(/\b(token|ticket|api[_-]?key|password|cookie|secret|authorization)\s*[:=]\s*\S+/ig, '$1=…')
}

function safeStat(p) {
  try { return fs.lstatSync(p) } catch { return null }
}

function isRegularFile(p) {
  const st = safeStat(p)
  return Boolean(st && st.isFile() && !st.isSymbolicLink())
}

function isSafeDir(p) {
  const st = safeStat(p)
  return Boolean(st && st.isDirectory() && !st.isSymbolicLink())
}

function readTailUtf8(filePath, maxBytes = MAX_LOG_BYTES) {
  if (!isRegularFile(filePath)) return ''
  const st = fs.statSync(filePath)
  const size = st.size
  const start = Math.max(0, size - maxBytes)
  const len = size - start
  if (len <= 0) return ''
  const buf = Buffer.allocUnsafe(len)
  const fd = fs.openSync(filePath, 'r')
  try {
    const n = fs.readSync(fd, buf, 0, len, start)
    const text = buf.subarray(0, n).toString('utf8')
    return redactRescueText(start > 0 ? `… (已截断前 ${start} 字节)\n${text}` : text)
  } finally {
    fs.closeSync(fd)
  }
}

function defaultDesktopLogsDir() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'DeepSeek Harness', 'logs')
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Logs', 'DeepSeek Harness')
  }
  const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(cfg, 'DeepSeek Harness', 'logs')
}

// resolveMainProfileDir imported from ./paths.js

function withDesktopProfileLock(profileDir, fn) {
  fs.mkdirSync(profileDir, { recursive: true })
  const lockPath = path.join(fs.realpathSync(profileDir), 'lock')
  let fd
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600)
  } catch (err) {
    if (err.code === 'EEXIST') {
      const st = safeStat(lockPath)
      if (!st || st.isSymbolicLink() || !st.isFile()) {
        throw new Error('主界面档案锁状态异常，请先确认没有正在执行的插件操作')
      }
      const owner = Number.parseInt(fs.readFileSync(lockPath, 'utf8').trim(), 10)
      let active = !Number.isSafeInteger(owner) || owner <= 0
      if (!active) {
        try { process.kill(owner, 0); active = true } catch (sigErr) { active = sigErr.code !== 'ESRCH' }
      }
      if (active) throw new Error('主界面档案正被其他操作锁定，请稍后重试')
      fs.unlinkSync(lockPath)
      fd = fs.openSync(lockPath, 'wx', 0o600)
    } else {
      throw err
    }
  }
  try {
    fs.writeSync(fd, `${String(process.pid)}\n`)
    fs.fsyncSync(fd)
    return fn()
  } finally {
    try { fs.closeSync(fd) } catch {}
    try { fs.unlinkSync(lockPath) } catch {}
  }
}

function writeFileAtomicBytes(targetPath, data) {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(targetPath)}.rescue-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.tmp`)
  fs.writeFileSync(tmp, data)
  try {
    fs.renameSync(tmp, targetPath)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch {}
    throw err
  }
}

function createRescueSnapshot(mainHome, reason, extraMeta = {}) {
  const profileDir = resolveMainProfileDir(mainHome)
  const backupRoot = path.join(path.resolve(mainHome), 'workspace-install-backups')
  fs.mkdirSync(backupRoot, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const dirName = `main-rescue-${stamp}-${crypto.randomBytes(3).toString('hex')}`
  const destDir = path.join(backupRoot, dirName)
  fs.mkdirSync(destDir, { recursive: true })
  const files = []
  for (const item of RESTORABLE_FILE_MAP) {
    const src = path.join(profileDir, item.targetRel)
    if (!isRegularFile(src)) continue
    const outName = item.backupNames[0]
    fs.copyFileSync(src, path.join(destDir, outName))
    files.push(item.label)
  }
  writeJsonAtomic(path.join(destDir, 'meta.json'), {
    kind: 'main-rescue',
    reason: String(reason || 'manual'),
    createdAt: new Date().toISOString(),
    files,
    ...extraMeta,
  })
  return { backupId: `workspace-install-backups/${dirName}`, dirName, destDir, files }
}

function scanProfileHealth(mainHome) {
  const profileDir = resolveMainProfileDir(mainHome)
  const pkgPath = path.join(profileDir, 'package.json')
  const lockPath = path.join(profileDir, 'pnpm-lock.yaml')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const issues = []
  let pkg = null
  if (!isRegularFile(pkgPath)) {
    issues.push({ file: 'package.json', code: 'missing', message: `主界面 profiles/${resolveMainProfileName(mainHome)}/package.json 缺失` })
  } else {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        issues.push({ file: 'package.json', code: 'invalid', message: '主界面 package.json 顶层不是合法对象' })
      } else {
        pkg = parsed
        const bundles = parsed?.dsh?.profile?.bundles
        if (!Array.isArray(bundles)) {
          issues.push({ file: 'package.json', code: 'missing-bundles', message: '主界面 package.json 缺少 dsh.profile.bundles 列表' })
        } else if (!bundles.includes(DESKTOP_REQUIRED)) {
          issues.push({ file: 'package.json', code: 'missing-desktop-host', message: `主界面 bundles 缺少核心包 ${DESKTOP_REQUIRED}` })
        }
      }
    } catch (err) {
      issues.push({ file: 'package.json', code: 'corrupt', message: `主界面 package.json 解析失败：${redactRescueText(err?.message || err).slice(0, 200)}` })
    }
  }
  const lockStat = safeStat(lockPath)
  const patchStat = safeStat(patchPath)
  if (patchStat && patchStat.isFile()) {
    try {
      const raw = fs.readFileSync(patchPath, 'utf8')
      if (raw.includes('\u0000')) {
        issues.push({ file: 'cordis.patch.yml', code: 'corrupt', message: '主界面 cordis.patch.yml 包含非法空字节' })
      }
    } catch (err) {
      issues.push({ file: 'cordis.patch.yml', code: 'unreadable', message: `读取 cordis.patch.yml 失败：${redactRescueText(err?.message || err).slice(0, 200)}` })
    }
  }
  return {
    ok: issues.length === 0,
    profileDir,
    issues,
    pkg,
    hasLock: Boolean(lockStat && lockStat.isFile()),
    lockSize: lockStat?.isFile() ? lockStat.size : 0,
    lockMtime: lockStat?.isFile() ? lockStat.mtime.toISOString() : null,
    hasPatch: Boolean(patchStat && patchStat.isFile()),
  }
}

function listMainPlugins(pkg) {
  if (!pkg || typeof pkg !== 'object') return []
  const deps = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}
  const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles.filter(x => typeof x === 'string') : []
  const enabledSet = new Set(bundles)
  const names = new Set([...bundles, ...Object.keys(deps)])
  const rows = []
  for (const pkgName of names) {
    const official = pkgName.startsWith(OFFICIAL_PREFIX)
    rows.push({
      name: pkgName,
      spec: typeof deps[pkgName] === 'string' ? redactRescueText(deps[pkgName]) : '',
      enabled: enabledSet.has(pkgName),
      official,
      isWorkspaces: pkgName === 'dsh-isolated-workspaces',
    })
  }
  rows.sort((a, b) => Number(a.official) - Number(b.official) || a.name.localeCompare(b.name))
  return rows
}

function scanCrashLogs(mainHome, logsDir) {
  const items = []
  const effectiveLogsDir = logsDir && isSafeDir(logsDir) ? logsDir : defaultDesktopLogsDir()
  if (isSafeDir(effectiveLogsDir)) {
    try {
      const entries = fs.readdirSync(effectiveLogsDir, { withFileTypes: true })
        .filter(e => e.isFile() && /\.(?:json|log|txt)$/i.test(e.name))
        .map(e => {
          const full = path.join(effectiveLogsDir, e.name)
          const st = safeStat(full)
          return st ? { name: e.name, full, mtimeMs: st.mtimeMs, size: st.size } : null
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
      const prioritized = [
        ...entries.filter(e => /crash|fatal|error/i.test(e.name)),
        ...entries.filter(e => !/crash|fatal|error/i.test(e.name)),
      ].slice(0, MAX_LOGS)
      for (const entry of prioritized) {
        items.push({
          id: `desktop-log:${entry.name}`,
          source: 'desktop-logs',
          name: entry.name,
          at: new Date(entry.mtimeMs).toISOString(),
          size: entry.size,
          content: readTailUtf8(entry.full),
        })
      }
    } catch {}
  }

  // 同时检查主端插件管理器最近一次操作日志（如 pnpm 安装失败）
  const pmLogsDir = path.join(resolveMainProfileDir(mainHome), '.plugin-manager', 'logs')
  if (isSafeDir(pmLogsDir)) {
    try {
      const opDirs = fs.readdirSync(pmLogsDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && /^operation-/i.test(e.name))
        .map(e => {
          const full = path.join(pmLogsDir, e.name)
          const st = safeStat(full)
          return st ? { name: e.name, full, mtimeMs: st.mtimeMs } : null
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 3)
      for (const op of opDirs) {
        const pnpmLog = path.join(op.full, 'pnpm.log')
        if (!isRegularFile(pnpmLog)) continue
        items.push({
          id: `pm-log:${op.name}`,
          source: 'plugin-manager',
          name: `${op.name}/pnpm.log`,
          at: new Date(op.mtimeMs).toISOString(),
          size: fs.statSync(pnpmLog).size,
          content: readTailUtf8(pnpmLog),
        })
      }
    } catch {}
  }

  return items.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 8)
}

export function listMainRescueBackups(mainHome) {
  const rootAbs = path.resolve(mainHome)
  const found = []
  for (const bucket of RESCUE_BACKUP_ROOT_NAMES) {
    const bucketDir = path.join(rootAbs, bucket)
    if (!isSafeDir(bucketDir)) continue
    let entries = []
    try { entries = fs.readdirSync(bucketDir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!/^(?:main-rescue|workspaces)-[\w.-]+$/i.test(entry.name)) continue
      const dirPath = path.join(bucketDir, entry.name)
      if (!isSafeDir(dirPath)) continue
      const matchedFiles = []
      for (const spec of RESTORABLE_FILE_MAP) {
        const hit = spec.backupNames.find(name => isRegularFile(path.join(dirPath, name)))
        if (hit) matchedFiles.push({ backupName: hit, targetRel: spec.targetRel, label: spec.label, requireParent: Boolean(spec.requireParent) })
      }
      if (matchedFiles.length === 0) continue
      const meta = readJsonSafe(path.join(dirPath, 'meta.json'), null) || readJsonSafe(path.join(dirPath, 'plan.json'), null)
      const st = safeStat(dirPath)
      found.push({
        id: `${bucket}/${entry.name}`,
        bucket,
        name: entry.name,
        dirPath,
        reason: typeof meta?.reason === 'string' ? meta.reason : (entry.name.startsWith('main-rescue-') ? '主界面救援备份' : '插件安装前自动备份'),
        at: typeof meta?.createdAt === 'string' ? meta.createdAt : (st ? st.mtime.toISOString() : ''),
        files: matchedFiles.map(f => f.label),
        _matchedFiles: matchedFiles,
      })
    }
  }
  found.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return found.slice(0, MAX_BACKUPS)
}

export function readPersistedMainFailure(mainHome) {
  try {
    const failFile = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-isolated-workspaces', 'main-last-failure.json')
    const data = readJsonSafe(failFile, null)
    return data && typeof data === 'object' && (data.summary || data.code) ? data : null
  } catch {
    return null
  }
}

export function inspectMainRescue({ mainHome, logsDir = '', mainStatus = null, mainFailure = null }) {
  const health = scanProfileHealth(mainHome)
  const persisted = readPersistedMainFailure(mainHome)
  const effectiveFailure = mainFailure || (mainStatus?.state !== 'running' ? persisted : null)
  const effectiveLogsDir = logsDir || persisted?.logsDir || ''
  const plugins = listMainPlugins(health.pkg)
  const logs = scanCrashLogs(mainHome, effectiveLogsDir)
  const backups = listMainRescueBackups(mainHome).map(({ _matchedFiles, dirPath, ...pub }) => pub)
  return {
    mainStatus: mainStatus || { state: 'unknown' },
    mainFailure: effectiveFailure,
    profileHealth: {
      ok: health.ok,
      issues: health.issues,
      hasLock: health.hasLock,
      lockSize: health.lockSize,
      lockMtime: health.lockMtime,
      hasPatch: health.hasPatch,
    },
    plugins,
    logs,
    backups,
    checkedAt: new Date().toISOString(),
  }
}

export function toggleMainPlugin({ mainHome, pkgName, enabled }) {
  const name = String(pkgName || '').trim()
  if (!name || name.length > 160 || /[\\/\0\r\n]/.test(name.replace(/^@[^/]+\//, '')) || name.includes('..')) {
    throw new Error('插件包名无效')
  }
  if (name.startsWith(OFFICIAL_PREFIX)) {
    throw new Error(`不允许在救援面板停用官方内置组件：${name}`)
  }
  const profileDir = resolveMainProfileDir(mainHome)
  const pkgPath = path.join(profileDir, 'package.json')
  return withDesktopProfileLock(profileDir, () => {
    if (!isRegularFile(pkgPath)) throw new Error(`主界面 profiles/${resolveMainProfileName(mainHome)}/package.json 不存在，无法修改插件状态`)
    let pkg
    try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) } catch {
      throw new Error('主界面 package.json 已损坏，请先在下方使用「恢复配置备份」还原')
    }
    const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? [...pkg.dsh.profile.bundles] : []
    const deps = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}
    if (!bundles.includes(name) && !Object.prototype.hasOwnProperty.call(deps, name)) {
      throw new Error(`主界面档案中未找到插件：${name}`)
    }
    const currentlyEnabled = bundles.includes(name)
    const targetEnabled = Boolean(enabled)
    if (currentlyEnabled === targetEnabled) {
      return { ok: true, changed: false, pkgName: name, enabled: targetEnabled, message: targetEnabled ? `插件「${name}」已是启用状态` : `插件「${name}」已是停用状态` }
    }
    const snap = createRescueSnapshot(mainHome, `${targetEnabled ? 'enable' : 'disable'}:${name}`, { pkgName: name, enabled: targetEnabled })
    const nextBundles = targetEnabled ? [...bundles, name] : bundles.filter(b => b !== name)
    const nextPkg = { ...pkg, dsh: { ...(pkg.dsh || {}), profile: { ...(pkg.dsh?.profile || {}), bundles: nextBundles } } }
    writeFileAtomicBytes(pkgPath, `${JSON.stringify(nextPkg, null, 2)}\n`)
    return {
      ok: true,
      changed: true,
      pkgName: name,
      enabled: targetEnabled,
      backupId: snap.backupId,
      message: targetEnabled
        ? `已在主界面重新启用插件「${name}」（已自动备份 ${snap.backupId}）。请点击「尝试启动主界面」核验。`
        : `已在主界面停用插件「${name}」（其他插件不受影响，已自动备份 ${snap.backupId}）。请点击「尝试启动主界面」核验。`,
    }
  })
}

export function restoreMainBackup({ mainHome, backupId }) {
  const id = String(backupId || '').trim()
  const backups = listMainRescueBackups(mainHome)
  const target = backups.find(b => b.id === id)
  if (!target) throw new Error('未找到指定的配置备份或备份路径不受信任')
  const profileDir = resolveMainProfileDir(mainHome)

  // 校验待还原的 package.json（如有）是否合法，防止用坏备份覆盖
  const pkgItem = target._matchedFiles.find(f => f.targetRel === 'package.json')
  if (pkgItem) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(target.dirPath, pkgItem.backupName), 'utf8'))
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed?.dsh?.profile?.bundles)) {
        throw new Error('备份中的 package.json 缺少有效的 dsh.profile.bundles')
      }
    } catch (err) {
      throw new Error(`该备份中的 package.json 无效，已中止恢复：${redactRescueText(err?.message || err)}`)
    }
  }

  return withDesktopProfileLock(profileDir, () => {
    const preSnap = createRescueSnapshot(mainHome, `before-restore:${target.name}`, { restoring: target.id })
    const restored = []
    for (const item of target._matchedFiles) {
      const src = path.join(target.dirPath, item.backupName)
      const dest = path.join(profileDir, item.targetRel)
      if (!isRegularFile(src)) continue
      if (item.requireParent && !isSafeDir(path.dirname(dest))) continue
      const existingStat = safeStat(dest)
      if (existingStat && existingStat.isSymbolicLink()) continue
      writeFileAtomicBytes(dest, fs.readFileSync(src))
      restored.push(item.label)
    }
    if (restored.length === 0) throw new Error('该备份目录中没有可恢复的主界面配置文件')
    return {
      ok: true,
      backupId: target.id,
      preRestoreBackupId: preSnap.backupId,
      restored,
      message: `已从备份「${target.name}」恢复 ${restored.join('、')}（当前现场已另存至 ${preSnap.backupId}）。请点击「尝试启动主界面」核验。`,
    }
  })
}
