/**
 * 原子文件读写、安全 JSON 操作、软删回收与目录统计工具模块。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * 递归创建目录（已存在则静默跳过）。
 * @param {string} dir 目标目录
 */
export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

/**
 * 原子写入文本文件（同目录随机 .tmp + rename，带 Windows 瞬态 EPERM/EBUSY/EACCES 重试）。
 * @param {string} filePath 目标文件路径
 * @param {string} content 文件内容（UTF-8）
 */
export function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath)
  ensureDir(dir)
  const tempPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`
  fs.writeFileSync(tempPath, content, { encoding: 'utf8', flag: 'wx' })
  let lastErr = null
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      fs.renameSync(tempPath, filePath)
      return
    } catch (err) {
      lastErr = err
      const code = err?.code
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        // Windows 瞬态文件句柄竞争：短暂停顿后重试
        const waitMs = Math.min(20 * (attempt + 1), 150)
        const deadline = Date.now() + waitMs
        while (Date.now() < deadline) {
          // 同步短退避
        }
        continue
      }
      break
    }
  }
  try {
    fs.unlinkSync(tempPath)
  } catch {
    // 忽略清理失败
  }
  throw lastErr
}

/**
 * 安全读取文本文件，读不到返回 undefined（不抛错）。
 * @param {string} filePath 文件路径
 * @returns {string | undefined}
 */
export function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return undefined
  }
}

/**
 * 安全读取 JSON 文件，不存在或解析失败返回 fallback。
 * @template T
 * @param {string} filePath 文件路径
 * @param {T} fallback 回退默认值
 * @returns {T}
 */
export function readJsonSafe(filePath, fallback) {
  const raw = readTextSafe(filePath)
  if (raw === undefined) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

/**
 * 原子写入格式化 JSON 文件。
 * @param {string} filePath 文件路径
 * @param {unknown} data 数据对象
 */
export function writeJsonAtomic(filePath, data) {
  writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`)
}

/**
 * 递归剥离对象中的 undefined 字段，确保工具/API 返回值严格符合 JSON 契约。
 * @param {any} value 任意值
 * @returns {any}
 */
export function lossless(value) {
  if (value === undefined) return null
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : lossless(item)))
  }
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = lossless(v)
  }
  return out
}

/**
 * 计算字符串的短 SHA-256 指纹（用于配置指纹与变更检测）。
 * @param {string} text 文本内容
 * @param {number} [len=16] 截取长度
 * @returns {string}
 */
export function shortHash(text, len = 16) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, len)
}

/**
 * 安全删除目录：先递归摘除所有符号链接与 Windows Junction（只 unlink 链接本身，绝不进入其目标），
 * 再安全删除目录，彻底杜绝删除 spaceHome 时误伤被 link 的插件源码仓或外部目录。
 * @param {string} targetDir 待删除目录
 */
export function safeRemoveDir(targetDir) {
  // Electron's Windows recursive rm may descend through a junction. Never
  // delegate a directory tree to it, even if a preliminary unlink failed.
  if (!targetDir || !path.basename(path.resolve(targetDir)) || path.resolve(targetDir)===process.cwd()) throw Error('拒绝清理根目录或当前工作目录')
  const target=path.resolve(targetDir)
  if (!fs.lstatSync(target,{throwIfNoEntry:false})) return
  const parent=fs.realpathSync.native(path.dirname(target))
  function remove(file) {
    const st=fs.lstatSync(file,{throwIfNoEntry:false})
    if (!st) return
    if (st.isSymbolicLink()) {
      try { fs.unlinkSync(file) } catch(e) {
        if (process.platform!=='win32' || !['EPERM','EACCES','EISDIR'].includes(e.code) || !fs.lstatSync(file).isSymbolicLink()) throw e
        fs.rmdirSync(file)
      }
      return
    }
    if (!st.isDirectory()) return fs.unlinkSync(file)
    if (path.relative(file,fs.realpathSync.native(file))) throw Error('检测到重定向的目录，已停止清理')
    for (const child of fs.readdirSync(file)) remove(path.join(file,child))
    fs.rmdirSync(file)
  }
  const root=path.join(parent,path.basename(target))
  for (let attempt=0;;attempt++) {
    try { return remove(root) } catch (e) {
      if (attempt>=4 || !['EBUSY','EPERM','ENOTEMPTY','ENOENT','EACCES'].includes(e.code)) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25*(attempt+1))
    }
  }
}

/**
 * 将源目录软删除移入回收区（重命名失败时跨卷兜底复制再安全删，绝不触碰外部目录与 junction 目标）。
 * @param {string} srcDir 待移走的目录
 * @param {string} trashRoot 回收区根目录
 * @param {string} label 回收目录前缀标识
 * @returns {{ moved: boolean, destPath: string | null }}
 */
export function moveDirToTrash(srcDir, trashRoot, label) {
  if (!fs.existsSync(srcDir)) {
    return { moved: false, destPath: null }
  }
  ensureDir(trashRoot)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const safeLabel = String(label || 'item').replace(/[^a-zA-Z0-9_-]/g, '_')
  const destPath = path.join(trashRoot, `${safeLabel}-${stamp}-${crypto.randomBytes(3).toString('hex')}`)
  try {
    fs.renameSync(srcDir, destPath)
    return { moved: true, destPath }
  } catch (err) {
    if (err?.code === 'EXDEV') {
      fs.cpSync(srcDir, destPath, { recursive: true, verbatimSymlinks: true })
      safeRemoveDir(srcDir)
      return { moved: true, destPath }
    }
    throw err
  }
}

/**
 * 统计目录磁盘占用（字节与文件数，带最大节点上限防超大目录卡死）。
 * @param {string} targetDir 目标目录
 * @param {number} [maxEntries=10000] 最大遍历条目上限
 * @returns {{ bytes: number, files: number, truncated: boolean }}
 */
export function measureDirSize(targetDir, maxEntries = 10000) {
  if (!fs.existsSync(targetDir)) {
    return { bytes: 0, files: 0, truncated: false }
  }
  let bytes = 0
  let files = 0
  let visited = 0
  let truncated = false
  const stack = [targetDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      visited++
      if (visited > maxEntries) {
        truncated = true
        return { bytes, files, truncated }
      }
      const full = path.join(dir, ent.name)
      if (ent.isSymbolicLink()) continue
      if (ent.isDirectory()) {
        stack.push(full)
      } else if (ent.isFile()) {
        files++
        try {
          bytes += fs.statSync(full).size
        } catch {
          // 忽略并发删除
        }
      }
    }
  }
  return { bytes, files, truncated }
}
