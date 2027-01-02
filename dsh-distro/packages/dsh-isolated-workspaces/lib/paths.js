/**
 * 路径解析、规范化与安全边界工具模块。
 *
 * 严格遵循 P0 探针结论：
 * 1. 宿主进程里 process.env.DSH_HOME 可能不存在，优先读 ctx.get('profileContext')?.home；
 * 2. 传给 sandbox-policy.additionalWritableRoots 的目录必须先 realpathSync.native()（防 SANDBOX_INVALID_ROOT）；
 * 3. 加载 DSH 官方内置模块（如 yaml、koffi、dsh-sandbox-windows-acl）一律经安装锚点解析，不静态 import "@deepseek-ai/*"。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/** 本插件包的根目录 */
export const PLUGIN_ROOT = path.resolve(__dirname, '..')

/** 空间 ID 合法格式（防路径穿越） */
const SPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/

/**
 * 校验空间 ID 是否合法。
 * @param {string} id 空间唯一标识
 * @returns {boolean}
 */
export function isValidSpaceId(id) {
  return typeof id === 'string' && SPACE_ID_RE.test(id)
}

/**
 * 展开以 `~` 开头的路径。
 * @param {string} input 原始路径
 * @returns {string}
 */
export function expandHome(input) {
  if (typeof input !== 'string') return ''
  const trimmed = input.trim()
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return trimmed
}

/**
 * 解析主 DSH Home 目录。
 * 优先级：显式参数 > ctx.profileContext.home > 环境变量 DSH_MAIN_HOME > 环境变量 DSH_HOME > ~/.dsh
 * @param {object} [opts]
 * @param {string} [opts.explicitHome]
 * @param {object} [opts.ctx]
 * @returns {string}
 */
export function resolveMainHome(opts = {}) {
  const { explicitHome, ctx } = opts
  if (typeof explicitHome === 'string' && explicitHome.trim().length > 0) {
    return path.resolve(expandHome(explicitHome))
  }
  try {
    const fromProfile = ctx?.get?.('profileContext')?.home
    if (typeof fromProfile === 'string' && fromProfile.trim().length > 0) {
      return path.resolve(fromProfile)
    }
  } catch {
    // 忽略未注入 profileContext 的场景
  }
  const fromEnv = process.env.DSH_MAIN_HOME || process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
    return path.resolve(expandHome(fromEnv))
  }
  return path.join(os.homedir(), '.dsh')
}

function sanitizeProfileName(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..' || /[\\/\0]/.test(trimmed)) return null
  return trimmed
}

/**
 * 解析主 DSH profile 名称（如 xworkmate-distro / desktop）。
 * 优先级：显式 profile > ctx.profileContext > 环境变量 DSH_PROFILE > 已存在的 profiles/xworkmate-distro > 已存在的 profiles/desktop > 'desktop'
 * @param {string | null | undefined} mainHome 主 DSH Home
 * @param {object} [opts]
 * @param {string} [opts.profile]
 * @param {object} [opts.ctx]
 * @returns {string}
 */
export function resolveMainProfileName(mainHome, opts = {}) {
  const explicit = sanitizeProfileName(opts?.profile)
  if (explicit) return explicit

  try {
    const pc = opts?.ctx?.get?.('profileContext')
    if (pc && typeof pc === 'object') {
      const fromFields = sanitizeProfileName(pc.profile || pc.profileName || pc.name)
      if (fromFields) return fromFields
      if (typeof pc.profileDir === 'string' && pc.profileDir.trim()) {
        const dir = path.resolve(pc.profileDir)
        if (path.basename(path.dirname(dir)) === 'profiles') {
          const fromDir = sanitizeProfileName(path.basename(dir))
          if (fromDir) return fromDir
        }
      }
    }
  } catch (err) {
    console.debug('[dsh-isolated-workspaces] resolveMainProfileName profileContext lookup skipped:', err?.message || err)
  }

  const fromEnv = sanitizeProfileName(process.env.DSH_PROFILE)
  if (fromEnv) return fromEnv

  if (typeof mainHome === 'string' && mainHome.trim().length > 0) {
    const absMain = path.resolve(expandHome(mainHome))
    for (const candidate of ['xworkmate-distro', 'desktop']) {
      try {
        if (fs.existsSync(path.join(absMain, 'profiles', candidate))) {
          return candidate
        }
      } catch (err) {
        console.debug('[dsh-isolated-workspaces] resolveMainProfileName probe skipped:', err?.message || err)
      }
    }
  }

  return 'desktop'
}

/**
 * 解析主 DSH profile 目录（`<mainHome>/profiles/<profileName>`）。
 * @param {string} mainHome 主 DSH Home
 * @param {object} [opts]
 * @param {string} [opts.profile]
 * @param {object} [opts.ctx]
 * @returns {string}
 */
export function resolveMainProfileDir(mainHome, opts = {}) {
  return path.join(path.resolve(expandHome(mainHome)), 'profiles', resolveMainProfileName(mainHome, opts))
}

/**
 * 获取 dsh-isolated-workspaces 全局数据根目录（落在主 home 下）。
 * 若历史旧目录 `plugin-data/dsh-workspaces/registry.json` 存在而新目录尚未建库，则自动无损迁移。
 * @param {string} mainHome 主 DSH Home
 * @returns {string}
 */
export function workspacesDataRoot(mainHome) {
  const nextDir = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-isolated-workspaces')
  const nextReg = path.join(nextDir, 'registry.json')
  const legacyDir = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-workspaces')
  const legacyReg = path.join(legacyDir, 'registry.json')
  try {
    if (!fs.existsSync(nextReg) && fs.existsSync(legacyReg)) {
      fs.mkdirSync(nextDir, { recursive: true })
      fs.copyFileSync(legacyReg, nextReg)
    }
  } catch {
    // 忽略首次迁移尾差
  }
  return nextDir
}

/**
 * 获取空间注册表文件路径。
 * @param {string} mainHome 主 DSH Home
 * @returns {string}
 */
export function registryFilePath(mainHome) {
  return path.join(workspacesDataRoot(mainHome), 'registry.json')
}

/**
 * 获取空间回收区目录（软删空间数据存放处，不触碰用户代码目录与台账）。
 * @param {string} mainHome 主 DSH Home
 * @returns {string}
 */
export function trashRootDir(mainHome) {
  return path.join(workspacesDataRoot(mainHome), '_trash')
}

/**
 * 获取某空间的独立 spaceHome 目录（承载独立的 profiles/web、sessions、storages、plugin-data、.agents）。
 * @param {string} mainHome 主 DSH Home
 * @param {string} spaceId 空间 ID
 * @returns {string}
 */
export function resolveSpaceHome(mainHome, spaceId) {
  if (!isValidSpaceId(spaceId)) {
    throw new Error(`非法空间 ID: "${String(spaceId)}"`)
  }
  return path.join(path.resolve(mainHome), 'workspaces', spaceId)
}

/**
 * 获取某空间独立隔离的 AGENTS_HOME（堵死 ~/.agents 穿透，P0-04 关键要求）。
 * @param {string} spaceHome 空间 home 路径
 * @returns {string}
 */
export function resolveSpaceAgentsHome(spaceHome) {
  return path.join(path.resolve(spaceHome), '.agents')
}

/**
 * 获取某空间的配置快照目录（用于坏插件崩溃时一键回滚上一份可用配置，Q63）。
 * @param {string} spaceHome 空间 home 路径
 * @returns {string}
 */
export function resolveSpaceSnapshotsDir(spaceHome) {
  return path.join(path.resolve(spaceHome), '.snapshots')
}

/**
 * 将目录路径解析为物理规范绝对路径（`realpathSync.native`），并验证其为真实存在的目录。
 * P0-03 证实：DSH 沙箱 `additionalWritableRoots` 显式拒绝符号链接/Junction 与未规范化路径。
 * @param {string} rawDir 原始目录路径
 * @returns {{ ok: true, canonical: string, wasSymlink: boolean } | { ok: false, reason: string }}
 */
export function canonicalizeDirectory(rawDir) {
  if (typeof rawDir !== 'string' || rawDir.trim().length === 0) {
    return { ok: false, reason: '目录路径为空' }
  }
  const resolved = path.resolve(expandHome(rawDir))
  try {
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) {
      return { ok: false, reason: `路径不是目录: ${resolved}` }
    }
    const physical = fs.realpathSync.native(resolved)
    const physStat = fs.statSync(physical)
    if (!physStat.isDirectory()) {
      return { ok: false, reason: `物理路径不是目录: ${physical}` }
    }
    const wasSymlink = path.relative(resolved, physical) !== ''
    return { ok: true, canonical: physical, wasSymlink }
  } catch (err) {
    return { ok: false, reason: `目录不可访问或不存在: ${resolved} (${err?.code || err?.message || err})` }
  }
}

/**
 * 两道边界检查（词法 + realpath）：确认 target 位于 root 内部或等于 root。
 * @param {string} root 基准根目录
 * @param {string} target 目标路径
 * @returns {boolean}
 */
export function isUnderReal(root, target) {
  try {
    const absRoot = path.resolve(root)
    const absTarget = path.resolve(target)
    const lexRel = path.relative(absRoot, absTarget)
    const outside = rel => rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
    if (outside(lexRel)) return false
    const realRoot = fs.realpathSync.native(absRoot)
    let probe = absTarget
    let realProbe = null
    for (let i = 0; i < 64; i++) {
      // A dangling link is not a missing directory. Never climb past it or a denied path.
      if (fs.lstatSync(probe, { throwIfNoEntry: false })) {
        realProbe = fs.realpathSync.native(probe)
        break
      }
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
    if (realProbe === null) return false
    const realRel = path.relative(realRoot, realProbe)
    return !outside(realRel)
  } catch {
    return false
  }
}

/**
 * 查找 DSH 运行时安装信息（可执行文件、安装锚点 package.json、dsh CLI bin.js、runtime/bin）。
 * @param {object} [opts]
 * @param {object} [opts.ctx] Cordis Context
 * @param {string} [opts.installAnchor] 显式传入的 dsh/package.json 路径
 * @param {string} [opts.executablePath] 显式传入的 DeepSeek Harness.exe 路径
 * @returns {{ executablePath: string | null, installAnchor: string | null, dshBinPath: string | null, runtimeBinDir: string | null }}
 */
export function resolveDshInstall(opts = {}) {
  const normalizeInstallAnchor = (rawAnchor) => {
    if (typeof rawAnchor !== 'string' || !rawAnchor.trim() || !fs.existsSync(rawAnchor)) return null
    const absAnchor = path.resolve(rawAnchor)
    const dir = path.dirname(absAnchor)
    // DSH 0.3.x 的 profileContext.installAnchor 实际指向 `.../dsh/node_modules/@deepseek-ai/dsh/package.json`；
    // 若外层 `.../dsh/package.json` 存在且包含 `node_modules/@deepseek-ai/dsh/lib/bin.js`，则统一规范为外层 `.../dsh/package.json`，
    // 使 collectAllPluginsCatalog / getAnchorRequire / dshBinPath / runtimeBinDir 全部一致解析。
    if (fs.existsSync(path.join(dir, 'lib', 'bin.js'))) {
      const outerDshDir = path.resolve(dir, '..', '..', '..')
      const outerAnchor = path.join(outerDshDir, 'package.json')
      if (
        fs.existsSync(outerAnchor)
        && fs.existsSync(path.join(outerDshDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))
      ) {
        return outerAnchor
      }
      return absAnchor
    }
    if (fs.existsSync(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))) {
      return absAnchor
    }
    return null
  }

  let installAnchor = normalizeInstallAnchor(opts.installAnchor) || normalizeInstallAnchor(process.env.DSH_INSTALL_ANCHOR)
  if (!installAnchor) {
    try {
      const fromCtx = opts.ctx?.get?.('profileContext')?.installAnchor
      installAnchor = normalizeInstallAnchor(fromCtx)
    } catch {
      // 忽略
    }
  }

  let executablePath = opts.executablePath || process.env.DSH_EXECUTABLE_PATH || null
  if (!executablePath && process.execPath && fs.existsSync(process.execPath)) {
    executablePath = process.execPath
  }

  // Windows 默认安装位置回退探测
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    const defaultAppDir = path.join(localAppData, 'Programs', 'DeepSeek Harness')
    if (!executablePath) {
      const candidateExe = path.join(defaultAppDir, 'DeepSeek Harness.exe')
      if (fs.existsSync(candidateExe)) executablePath = candidateExe
    }
  }

  // 根据 executablePath 自动探测 resources/app（解包态，如 Purge 应用后）与 resources/app.asar（密封态）
  if (!installAnchor && executablePath) {
    const exeDir = path.dirname(executablePath)
    const resDir = process.platform === 'darwin'
      ? path.resolve(exeDir, '..', 'Resources')
      : path.join(exeDir, 'resources')
    const asarFile = path.join(resDir, 'app.asar')
    const hasSealedAsar = (() => {
      try {
        return fs.statSync(asarFile).isFile()
      } catch {
        return false
      }
    })()
    // Electron 存在 app.asar 时优先加载 app.asar，移走 app.asar 后加载解包目录 resources/app；
    // 纯 Node 进程无法穿越 .asar 内部，故将两种路径均纳入有序候选列表。
    const candidates = hasSealedAsar
      ? [
          path.join(resDir, 'app.asar', 'dsh', 'package.json'),
          path.join(resDir, 'app', 'dsh', 'package.json'),
        ]
      : [
          path.join(resDir, 'app', 'dsh', 'package.json'),
          path.join(resDir, 'app.asar', 'dsh', 'package.json'),
        ]
    for (const candidateAnchor of candidates) {
      if (fs.existsSync(candidateAnchor)) {
        installAnchor = candidateAnchor
        break
      }
    }
  }

  let dshBinPath = null
  let runtimeBinDir = null
  if (installAnchor) {
    const dshDir = path.dirname(installAnchor)
    const nestedBin = path.join(dshDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    const directBin = path.join(dshDir, 'lib', 'bin.js')
    if (fs.existsSync(nestedBin)) dshBinPath = nestedBin
    else if (fs.existsSync(directBin)) dshBinPath = directBin

    // 向上逐级查找 resources/runtime/bin（兼容外层 dsh/package.json 与内层 @deepseek-ai/dsh/package.json）
    let probe = dshDir
    for (let i = 0; i < 6; i++) {
      const candidateRuntimeBin = path.join(probe, 'runtime', 'bin')
      if (fs.existsSync(candidateRuntimeBin)) {
        runtimeBinDir = candidateRuntimeBin
        break
      }
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
  }

  return { executablePath, installAnchor, dshBinPath, runtimeBinDir }
}

/** 缓存每个 installAnchor 对应的 createRequire 实例 */
const anchorRequireCache = new Map()

/**
 * 获取锚定到 DSH 安装目录的 require 函数。
 * @param {string} installAnchor `app.asar/dsh/package.json` 路径
 */
export function getAnchorRequire(installAnchor) {
  if (!installAnchor) {
    throw new Error('缺少 DSH installAnchor，无法解析内核共享依赖')
  }
  let req = anchorRequireCache.get(installAnchor)
  if (!req) {
    req = createRequire(installAnchor)
    anchorRequireCache.set(installAnchor, req)
  }
  return req
}

let ownYamlModuleCache

/**
 * 加载 `yaml` 模块：优先用 DSH 安装锚点自带的版本（零依赖，行为与内核一致）；
 * 锚点缺失（如 macOS/Linux 离线环境、CI runner）或锚点内加载失败时，回退到插件自身的
 * `yaml` 依赖；两者都拿不到则返回 null，由调用方决定降级或抛错。
 * @param {string | null | undefined} installAnchor
 * @returns {{ parse?: Function, stringify?: Function, parseDocument?: Function, default?: any } | null}
 */
export function getYamlModule(installAnchor) {
  if (installAnchor) {
    try {
      const mod = getAnchorRequire(installAnchor)('yaml')
      if (mod && (typeof mod.parse === 'function' || typeof mod.default?.parse === 'function')) return mod
    } catch {
      // 回退到自身依赖
    }
  }
  try {
    if (ownYamlModuleCache === undefined) {
      ownYamlModuleCache = createRequire(import.meta.url)('yaml')
    }
    if (ownYamlModuleCache && (typeof ownYamlModuleCache.parse === 'function' || typeof ownYamlModuleCache.default?.parse === 'function')) {
      return ownYamlModuleCache
    }
  } catch {
    // 无可用 yaml 模块
  }
  return null
}

/**
 * 通过 DSH 安装锚点动态导入 ESM 包（避免跨盘 Junction 直接 import "@deepseek-ai/*" 失败）。
 * @param {string} installAnchor `app.asar/dsh/package.json` 路径
 * @param {string} specifier 包名（如 '@deepseek-ai/dsh-sandbox-windows-acl' 或 'yaml'）
 * @returns {Promise<any>}
 */
export async function importCorePackage(installAnchor, specifier) {
  const req = getAnchorRequire(installAnchor)
  const resolved = req.resolve(specifier)
  return import(pathToFileURL(resolved).href)
}
