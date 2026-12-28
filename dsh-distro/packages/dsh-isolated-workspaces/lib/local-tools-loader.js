/**
 * 工作空间轻量 JS 工具动态加载器（Q75 + Q76 + Q78）。
 *
 * 落盘规范（遵循 Q76 统一回落主界面正常路径原则）：
 * - 统一工具库目录：`<mainHome>/plugin-data/dsh-workspaces/tools/<name>.mjs`
 * - 模块导出格式（支持 default 导出或命名导出）：
 *   ```js
 *   export default {
 *     name: 'my_tool',
 *     description: '工具用途说明',
 *     parameters: { type: 'object', properties: { ... }, required: [] },
 *     async execute(args, env) { return { ok: true, ... } }
 *   }
 *   ```
 * - 零重启热生效：在主界面与各工作空间中均按各自白名单通过 `ctx.tools.register()` 热注册/更新/卸载。
 */

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ensureDir, lossless, shortHash, writeFileAtomic } from './fs-utils.js'
import { nativeText as t } from './native-language.js'

let importSeq = 0
function toolDirectory(root,...segments) {
  let current=path.resolve(root)
  for (const part of ['',...segments]) {
    current=path.join(current,part)
    const st=fs.lstatSync(current,{throwIfNoEntry:false})
    if (st && !st.isDirectory()) throw Error(t('轻量工具目录不可用。','Invalid local tool directory.'))
  }
  return current
}
function regular(file) {
  const st=fs.lstatSync(file,{throwIfNoEntry:false})
  if (st && (!st.isFile() || st.nlink !== 1)) throw Error(t('轻量工具文件不可用。','Invalid local tool file.'))
  return st
}

const LOCAL_TOOL_NAME_RE = /^[a-z][a-z0-9_-]{1,63}$/
const RESERVED_PREFIXES = ['workspace_', 'workspaces_', 'mcp__', 'ledger_']
const RESERVED_NAMES = new Set(['describe_tool', 'skill', 'use_skill', 'read', 'write', 'edit', 'bash', 'pwsh'])

/** 符合 DSH 0.3.0-rc.1 `assertSupportedJsonSchema` 的标准输出声明 */
export const STANDARD_LOCAL_TOOL_OUTPUT = {
  schema: {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      text: { type: 'string' },
      data: { type: 'string' },
      error: { type: 'string' },
    },
    required: ['ok', 'text'],
  },
  render(_args, value) {
    let text = ''
    if (value && typeof value.text === 'string' && value.text.length > 0) text = value.text
    else if (value && typeof value.error === 'string' && value.error.length > 0) text = `Error: ${value.error}`
    else {
      try { text = JSON.stringify(value ?? {}, null, 2) } catch { text = String(value ?? '') }
    }
    return [{ type: 'text', text }]
  },
}

/**
 * 解析全局轻量 JS 工具库目录。
 * @param {string} mainHome 主 DSH Home
 */
export function resolveLocalToolsDir(mainHome) {
  return toolDirectory(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'tools')
}

/**
 * 解析隔离空间私有轻量 JS 工具物理副本目录（`<spaceHome>/local-tools`）。
 * @param {string} spaceHome 空间 Home
 */
export function resolveSpaceLocalToolsDir(spaceHome) {
  return toolDirectory(spaceHome, 'local-tools')
}

/**
 * 将白名单轻量 JS 工具物理复制到隔离空间的 `<spaceHome>/local-tools/`（免疫主界面修改；仅 `forceRefresh: true` 时覆盖已有副本）。
 * @param {{ mainHome: string, spaceHome: string, allowedLocalTools?: string[], forceRefresh?: boolean }} opts
 */
export function syncSpaceLocalToolsCopies({ mainHome, spaceHome, allowedLocalTools = [], forceRefresh = false }) {
  if (!mainHome || !spaceHome) return { copied: [], preserved: [], removed: [] }
  const srcDir = resolveLocalToolsDir(mainHome)
  const dstDir = resolveSpaceLocalToolsDir(spaceHome)
  ensureDir(dstDir)

  const wantSet = new Set(
    (Array.isArray(allowedLocalTools) ? allowedLocalTools : [])
      .map((t) => validateLocalToolName(t))
      .filter((c) => c.ok)
      .map((c) => c.name),
  )

  const markerPath = path.join(dstDir, '.managed-local-tools.json')
  let prevManaged = [], priorHashes = {}
  regular(markerPath)
  try {
    if (fs.existsSync(markerPath)) {
      const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
      if (Array.isArray(parsed?.copied)) prevManaged = parsed.copied
      if (parsed?.hashes && typeof parsed.hashes === 'object') priorHashes = parsed.hashes
    }
  } catch {}
  const prevSet = new Set(prevManaged.filter(n=>typeof n==='string' && validateLocalToolName(n).name===n))

  const removed = []
  for (const name of prevSet) {
    if (!wantSet.has(name)) {
      const dstFile = path.join(dstDir, `${name}.mjs`)
      try {
        if (regular(dstFile) && Object.hasOwn(priorHashes,name) &&
            priorHashes[name] === shortHash(fs.readFileSync(dstFile),64)) {
          fs.unlinkSync(dstFile)
          removed.push(name)
        }
      } catch {}
    }
  }

  const copied = []
  const preserved = []
  const hashes = Object.create(null)
  for (const name of wantSet) {
    const srcFile = path.join(srcDir, `${name}.mjs`)
    const dstFile = path.join(dstDir, `${name}.mjs`)
    const exists = regular(dstFile)
    if (exists && (!forceRefresh || !regular(srcFile))) {
      preserved.push(name)
      // Do not claim user-created or locally edited files as our own.
      if (prevSet.has(name) && Object.hasOwn(priorHashes,name)) hashes[name]=priorHashes[name]
      continue
    }
    if (regular(srcFile)) {
      const bytes=fs.readFileSync(srcFile)
      writeFileAtomic(dstFile,bytes)
      copied.push(name)
      hashes[name]=shortHash(bytes,64)
    }
  }

  const nextManaged = Object.keys(hashes).sort()
  if (nextManaged.length > 0) {
    writeFileAtomic(markerPath, JSON.stringify({ copied: nextManaged, hashes, updatedAt: new Date().toISOString() }, null, 2))
  } else if (regular(markerPath)) {
    fs.unlinkSync(markerPath)
  }

  return { copied, preserved, removed, dir: dstDir }
}

/**
 * 校验轻量工具名合法性。
 * @param {string} toolName
 * @returns {{ ok: boolean, name?: string, error?: string }}
 */
export function validateLocalToolName(toolName) {
  const clean = String(toolName || '').trim()
  if (!LOCAL_TOOL_NAME_RE.test(clean)) {
    return { ok: false, error: '工具名须为 2–64 位小写字母开头，仅含小写字母/数字/下划线/短横线' }
  }
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(clean) || RESERVED_NAMES.has(clean) || RESERVED_PREFIXES.some((p) => clean.startsWith(p))) {
    return { ok: false, error: `工具名 "${clean}" 命中系统保留名或保留前缀（workspace_/workspaces_/mcp__/ledger_）` }
  }
  return { ok: true, name: clean }
}

/**
 * 规范化 JSON Schema，确保满足 DSH `assertSupportedJsonSchema` 要求。
 */
function sanitizeParametersSchema(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} }
  }
  try {
    const cloned = JSON.parse(JSON.stringify(raw))
    if (cloned.type !== 'object') cloned.type = 'object'
    if (!cloned.properties || typeof cloned.properties !== 'object') cloned.properties = {}
    return cloned
  } catch {
    return { type: 'object', properties: {} }
  }
}

/**
 * 动态加载单个 `.mjs` 工具模块（带缓存破坏查询串实现修改即热重载）。
 * @param {string} filePath
 * @param {number} [seq]
 * @param {Buffer} [snapshot] Verified single-file source for a space-private tool.
 */
export async function loadLocalToolModule(filePath, seq = Date.now(), snapshot) {
  if (!regular(filePath)) throw Error(t('轻量工具文件不存在。','Missing local tool file.'))
  // Private sources must execute the exact bytes checked by the owner, never a
  // second asynchronous read through a path that may have since been replaced.
  const id = `${seq}-${++importSeq}`
  const url = snapshot ? `data:text/javascript;base64,${snapshot.toString('base64')}#${id}`
    : `${pathToFileURL(path.resolve(filePath)).href}?v=${id}`
  const mod = await import(url)
  const raw = (mod && typeof mod.default === 'object' && mod.default !== null) ? mod.default : mod
  if (!raw || typeof raw !== 'object') {
    throw new Error('工具模块未导出对象（请使用 export default { name, description, parameters, execute }）')
  }
  const baseName = path.basename(filePath, '.mjs')
  const toolName = String(raw.name || baseName).trim()
  const nameCheck = validateLocalToolName(toolName)
  if (!nameCheck.ok) {
    throw new Error(nameCheck.error)
  }
  if (typeof raw.execute !== 'function') {
    throw new Error(`工具 "${toolName}" 缺少 execute(args, env) 执行函数`)
  }
  return {
    name: toolName,
    description: typeof raw.description === 'string' && raw.description.trim()
      ? raw.description.trim()
      : `工作空间轻量工具 ${toolName}`,
    parameters: sanitizeParametersSchema(raw.parameters),
    execute: raw.execute,
    filePath: path.resolve(filePath),
  }
}

/**
 * 扫描全局轻量工具库，返回工具目录清单（解析元信息不中断列表）。
 * @param {string} mainHome 主 DSH Home
 */
export function listLocalToolsCatalog(mainHome) {
  const dir = resolveLocalToolsDir(mainHome)
  if (!fs.existsSync(dir)) return []
  const items = []
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.mjs')) continue
      const abs = path.join(dir, ent.name)
      const name = ent.name.slice(0, -4)
      let description = ''
      let size = 0
      let updatedAt = null
      try {
        const st = regular(abs)
        size = st.size
        updatedAt = st.mtime.toISOString()
        const head = fs.readFileSync(abs, 'utf8').slice(0, 1200)
        const m = head.match(/description\s*[:=]\s*['"`]([^'"`\r\n]+)['"`]/)
        if (m) description = m[1].trim()
      } catch { continue }
      items.push({
        name,
        description: description || `自定义轻量 JS 工具 (${ent.name})`,
        filePath: abs,
        size,
        updatedAt,
      })
    }
  } catch {}
  return items.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * 写入并校验一个轻量 JS 工具源码（语法或接口校验失败时自动回滚，绝不留坏文件）。
 * @param {string} mainHome
 * @param {{ name: string, code: string }} input
 */
export async function saveLocalToolSource(mainHome, input) {
  const check = validateLocalToolName(input?.name)
  if (!check.ok) throw new Error(check.error)
  const code = typeof input?.code === 'string' ? input.code : ''
  if (!code.trim()) throw new Error('工具代码不能为空')

  const dir = resolveLocalToolsDir(mainHome)
  ensureDir(dir)
  const targetFile = path.join(dir, `${check.name}.mjs`)
  const hadOld = Boolean(regular(targetFile))
  const oldContent = hadOld ? fs.readFileSync(targetFile, 'utf8') : null

  writeFileAtomic(targetFile, code)
  try {
    const loaded = await loadLocalToolModule(targetFile, Date.now())
    if (loaded.name !== check.name) {
      throw new Error(`导出工具名 "${loaded.name}" 与文件名 "${check.name}" 不一致`)
    }
    return {
      ok: true,
      name: loaded.name,
      description: loaded.description,
      filePath: targetFile,
      parameters: loaded.parameters,
    }
  } catch (err) {
    // A later save/delete wins over a stale validation failure.
    if (!regular(targetFile) || fs.readFileSync(targetFile,'utf8') !== code) throw Error(t('校验期间工具已变更。','Local tool changed during validation.'))
    try {
      if (hadOld && oldContent !== null) writeFileAtomic(targetFile, oldContent)
      else if (fs.existsSync(targetFile)) fs.unlinkSync(targetFile)
    } catch {}
    throw new Error(`轻量工具校验失败（已自动回滚）：${err?.message || err}`)
  }
}

/**
 * 从全局轻量工具库中删除指定工具文件。
 * @param {string} mainHome
 * @param {string} toolName
 */
export function deleteLocalToolSource(mainHome, toolName) {
  const check = validateLocalToolName(toolName)
  if (!check.ok) throw new Error(check.error)
  const targetFile = path.join(resolveLocalToolsDir(mainHome), `${check.name}.mjs`)
  if (!regular(targetFile)) {
    return { ok: true, deleted: false, name: check.name }
  }
  fs.unlinkSync(targetFile)
  return { ok: true, deleted: true, name: check.name }
}

/**
 * 在主 Host 或空间 Host 上安装轻量 JS 工具动态热加载器。
 * @param {object} opts
 * @param {object} opts.ctx Cordis Context
 * @param {string} opts.mainHome 主 DSH Home
 * @param {'main' | 'space'} opts.mode 当前运行模式
 * @param {() => string[]} opts.getEnabledNames 获取当前应启用的轻量工具名列表
 * @param {() => object} [opts.getRuntimeEnv] 获取执行时注入给工具的环境上下文
 * @param {object} [opts.managed] Space-private source, registration and invocation checks.
 */
export function installLocalToolsLoader(opts) {
  const { ctx, mainHome, mode = 'space', getEnabledNames, getRuntimeEnv, toolsDir = null, getToolsDir = null } = opts
  const registered = new Map() // toolName -> { dispose, mtimeMs, filePath }
  const errors = new Map() // toolName -> errorMsg
  let reloadSeq = 1, disposed = false
  const disposers = []

  function unregisterOne(toolName) {
    const entry = registered.get(toolName)
    if (!entry) return
    try { entry.dispose?.() } catch {}
    registered.delete(toolName)
  }

  async function sync() {
    if (disposed) return { loaded: [], errors: {} }
    const epoch = ++reloadSeq
    const stale = () => disposed || epoch !== reloadSeq
    const toolsSvc = ctx?.get?.('tools') || ctx?.tools
    if (!toolsSvc || typeof toolsSvc.register !== 'function') {
      for (const key of registered.keys()) unregisterOne(key)
      errors.clear()
      return { loaded: [], errors: {} }
    }
    let desiredSet, dir
    try {
      const desired = getEnabledNames?.()
      desiredSet = new Set((Array.isArray(desired) ? desired : []).filter(name=>typeof name==='string' && validateLocalToolName(name).name===name))
      dir = toolDirectory(getToolsDir?.() || toolsDir || resolveLocalToolsDir(mainHome))
    } catch {
      for (const key of registered.keys()) unregisterOne(key)
      errors.clear();errors.set('directory',t('轻量工具不可用。','Local tools unavailable.'))
      return {loaded:[],errors:Object.fromEntries(errors)}
    }
    errors.clear()

    // 1. 卸载不再启用的工具
    for (const toolName of [...registered.keys()]) {
      const record=registered.get(toolName)
      if (!desiredSet.has(toolName) || record.service !== toolsSvc || path.dirname(record.filePath) !== dir) {
        unregisterOne(toolName)
        errors.delete(toolName)
      }
    }

    // 2. 加载或热重载新增/修改过的工具
    for (const toolName of desiredSet) {
      if (stale()) break
      const check = validateLocalToolName(toolName)
      if (!check.ok) continue
      const filePath = path.join(dir, `${check.name}.mjs`)
      let stat
      try { stat=regular(filePath) } catch {}
      if (!stat) {
        unregisterOne(check.name)
        errors.set(check.name, `工具文件不存在: ${filePath}`)
        continue
      }
      const mtimeMs = stat.mtimeMs
      const stamp = `${stat.ino}:${stat.size}:${stat.ctimeMs}:${mtimeMs}`
      const existing = registered.get(check.name)
      if (existing && existing.stamp === stamp) continue

      // 先卸旧版本再注册新版本
      unregisterOne(check.name)
      try {
        const snapshot = opts.managed?.read(check.name, toolsSvc)
        const loaded = await loadLocalToolModule(filePath, epoch, snapshot)
        if (stale()) break
        if (loaded.name !== check.name) throw Error(t('轻量工具导出名与文件名不一致。','Local tool export name does not match its file.'))
        opts.managed?.checkRegistration(check.name, snapshot, toolsSvc)
        const off = toolsSvc.register({
          name: loaded.name,
          description: `[Workspace Local Tool] ${loaded.description}`,
          parameters: loaded.parameters,
          output: STANDARD_LOCAL_TOOL_OUTPUT,
          execute: async (callArgs, callCtx) => {
            try {
              if (disposed || registered.get(loaded.name)?.module !== loaded) throw Error(t('轻量工具已停用。','Local tool is no longer enabled.'))
              opts.managed?.checkCall(loaded.name, snapshot, callCtx)
              const runtimeEnv = {
                mode,
                ...(!opts.managed ? { mainHome: path.resolve(mainHome) } : {}),
                ...(getRuntimeEnv?.() || {}),
                signal: callCtx?.signal,
              }
              const rawRes = await loaded.execute(callArgs || {}, runtimeEnv)
              if (typeof rawRes === 'string') {
                return { ok: true, text: rawRes }
              }
              const text = typeof rawRes?.text === 'string'
                ? rawRes.text
                : JSON.stringify(lossless(rawRes ?? { ok: true }), null, 2)
              return {
                ok: rawRes?.ok !== false,
                text,
                data: JSON.stringify(lossless(rawRes ?? {})),
              }
            } catch (execErr) {
              const msg = opts.managed ? t('专属工具不可用、未获放行或执行失败。','Private tool unavailable, blocked or failed.') : String(execErr?.message || execErr)
              return { ok: false, text: `轻量工具 "${loaded.name}" 执行失败：${msg}`, error: msg }
            }
          },
        })
        if (stale()) { if (typeof off === 'function') off(); break }
        if (opts.managed) {
          if (typeof off !== 'function') throw Error('Missing tool disposer')
          try { opts.managed.verifyRegistration(check.name, toolsSvc) }
          catch (err) { off(); throw err }
        }
        registered.set(loaded.name, {
          dispose: typeof off === 'function' ? off : () => {},
          stamp, module: loaded, service: toolsSvc,
          filePath,
        })
        errors.delete(loaded.name)
      } catch (err) {
        if (!stale()) errors.set(check.name, String(err?.message || err))
      }
    }

    return {
      loaded: [...registered.keys()].sort(),
      errors: Object.fromEntries(errors.entries()),
    }
  }

  // The private owner serializes events, installs and removals in one queue.
  if (!opts.managed && typeof ctx?.on === 'function') {
    const off1 = ctx.on('workspace/changed', () => { void sync() })
    const off2 = ctx.on('workspaces/local-tools-changed', () => { void sync() })
    if (typeof off1 === 'function') disposers.push(off1)
    if (typeof off2 === 'function') disposers.push(off2)
  }

  // 启动即刻同步一次
  if (!opts.managed) void sync()

  return {
    sync,
    getLoadedNames() { return [...registered.keys()].sort() },
    getErrors() { return Object.fromEntries(errors.entries()) },
    dispose() {
      if (disposed) return
      disposed = true
      errors.clear()
      for (const toolName of [...registered.keys()]) unregisterOne(toolName)
      for (const off of disposers.reverse()) {
        try { off() } catch {}
      }
    },
  }
}
