import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// Windows 后台扫描器可能短暂持有目录句柄；只重试占用类错误，最多等 70 ms。
function withRetry(fn) {
  for (let i = 0; ; i++) {
    try { return fn() } catch (err) {
      if (process.platform !== 'win32' || i >= 3 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 << i)
    }
  }
}

// lstat 也能看到失效的 junction。只允许摘除本次移走的联接，不跟随目标。
function checkLink(file, expected) {
  const st = fs.lstatSync(file, { bigint: true })
  if (!st.isSymbolicLink() || st.dev !== expected.dev || st.ino !== expected.ino) {
    throw new Error(`联接已被并发修改，保留现场: ${file}`)
  }
}

function detach(file, expected) {
  checkLink(file, expected)
  try { fs.unlinkSync(file) } catch (err) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EISDIR'].includes(err.code)) throw err
    checkLink(file, expected)
    fs.rmdirSync(file) // Windows 目录联接；不递归
  }
}

/** 确保空间底盘联接指向当前插件，返回 created / unchanged / replaced。 */
export function ensureSelfLink(link, target) {
  const dir = path.dirname(link)
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`联接父路径不是真实目录: ${dir}`)
  const dest = fs.realpathSync.native(target)
  if (!fs.statSync(dest).isDirectory()) throw new Error(`联接目标不是目录: ${target}`)
  const create = () => withRetry(() => fs.symlinkSync(dest, link, 'junction'))
  const old = fs.lstatSync(link, { bigint: true, throwIfNoEntry: false })
  if (!old) {
    create()
    return 'created'
  }
  if (!old.isSymbolicLink()) throw new Error(`拒绝覆盖非联接文件或目录: ${link}`)
  try {
    if (!path.relative(fs.realpathSync.native(link), dest)) return 'unchanged'
  } catch (err) {
    // 旧安装可能已被移走或无法访问；只操作联接本身，不要求能进入旧包。
    if (!['ENOENT', 'ENOTDIR', 'ELOOP', 'EPERM', 'EACCES'].includes(err.code)) throw err
  }

  // 同目录改名保留原联接（含断链、相对链接），避免 rm 的递归路径及 Windows EPERM。
  // 新建而非覆盖，以免另一个进程同时写入；失败时原样回滚。
  const backup = path.join(dir, `.self-link-${randomUUID()}`)
  withRetry(() => {
    checkLink(link, old)
    fs.renameSync(link, backup)
  })
  try {
    checkLink(backup, old)
    create()
  } catch (err) {
    try {
      withRetry(() => {
        if (fs.lstatSync(link, { throwIfNoEntry: false })) throw new Error(`原位置已被占用: ${link}`)
        checkLink(backup, old)
        fs.renameSync(backup, link)
      })
    } catch (rollback) {
      throw new Error(`${err.message}；回滚失败: ${rollback.message}；备份: ${backup}`, { cause: err })
    }
    throw err
  }
  withRetry(() => detach(backup, old))
  return 'replaced'
}
