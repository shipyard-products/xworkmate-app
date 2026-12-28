import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { directory, component } from './portable-guard.js'

export const limit = 1024 * 1024
export const digest = value => createHash('sha256').update(value).digest('hex')
export const identity = stat => [stat.dev, stat.ino, stat.birthtimeMs].join(':')
export const utf8 = bytes => new TextDecoder('utf-8', {fatal:true}).decode(bytes)
export function check(ok, message = 'Invalid portable data') { if (!ok) throw Error(message) }

export function regular(file, max = limit) {
  component(path.basename(file))
  check(directory(path.dirname(file)), 'Missing directory')
  const st = fs.lstatSync(file)
  check(st.isFile() && st.nlink === 1 && st.size <= max && !path.relative(file, fs.realpathSync.native(file)),
    'Unsafe file, link or size limit exceeded')
  return st
}

// Never open a target for truncation. Bind a read to the inspected object,
// bound it even if the file grows, and fail closed on a concurrent replacement.
export function read(file, max = limit) {
  const before = regular(file, max)
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0))
  try {
    check(identity(fs.fstatSync(fd)) === identity(before), 'File changed')
    const bytes = Buffer.alloc(before.size)
    let offset = 0
    while (offset < bytes.length) {
      const got = fs.readSync(fd, bytes, offset, bytes.length - offset, offset)
      check(got, 'Short read')
      offset += got
    }
    const after = regular(file, max)
    check(identity(before) === identity(after) && before.size === after.size && before.mtimeMs === after.mtimeMs, 'File changed')
    return bytes
  } finally { fs.closeSync(fd) }
}

export function decode(text) {
  try { return JSON.parse(text) } catch { throw Error('Invalid JSON') }
}
export const readJson = (file, max) => decode(utf8(read(file, max)))

export function writeNew(file, data) {
  component(path.basename(file))
  check(directory(path.dirname(file)), 'Missing destination')
  const fd = fs.openSync(file, 'wx', 0o600)
  const object = identity(fs.fstatSync(fd))
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } catch (err) {
    try { if (identity(regular(file, Infinity)) === object) fs.unlinkSync(file) } catch {}
    throw err
  } finally { fs.closeSync(fd) }
  check(identity(regular(file, Infinity)) === object, 'Destination changed')
  return object
}

export function bindings(home, space) {
  const roots = [space.primaryDir, ...(space.extraDirs || [])]
  const within = (a,b) => {
    const rel = path.relative(a,b)
    return rel !== '..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel)
  }
  return roots.map(dir => {
    try {
      if (!directory(dir) || within(home, dir) || within(dir, home)) return null
      return { dir, identity: identity(fs.lstatSync(dir)) }
    } catch { return null }
  })
}
