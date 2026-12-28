// Shared by the ordinary host and the standalone launcher. No registry bootstrap,
// migration or directory creation during a read (including classic mode).
import fs from 'node:fs'
import path from 'node:path'

export function component(value) {
  if (typeof value !== 'string' || !value || value.length > 180 ||
      /[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]|[. ]$|^ |~\d/.test(value) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.|$)/i.test(value)) {
    throw new Error('Unsafe path component')
  }
  return value
}

export function directory(dir, create = false) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || /^[/\\]{2}/.test(dir) ||
      (process.platform === 'win32' && !/^[a-z]:[/\\]/i.test(dir))) throw new Error('Local absolute directory required')
  let base = path.parse(dir).root
  const parts = dir.slice(base.length).split(path.sep === '/' ? /\// : /[/\\]/).filter(Boolean).map(component)
  if (!parts.length) throw new Error('Drive root denied')
  for (const part of parts) {
    base = path.join(base, part)
    let st = fs.lstatSync(base, { throwIfNoEntry: false })
    if (!st && !create) return false
    if (!st) {
      try { fs.mkdirSync(base, { mode: 0o700 }) } catch (err) { if (err.code !== 'EEXIST') throw err }
      st = fs.lstatSync(base)
    }
    if (st.isSymbolicLink() || !st.isDirectory() || path.relative(base, fs.realpathSync.native(base))) {
      throw new Error('Unsafe directory or link')
    }
  }
  return true
}

export function portableRoot(mainHome, spaceId) {
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(component(spaceId))) throw new Error('Invalid space ID')
  if (!directory(mainHome)) throw new Error('Missing workspace home')
  return path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'studio', 'portable', spaceId)
}

export function residentPath(mainHome, spaceId) {
  return path.join(portableRoot(mainHome, spaceId), 'resident.lock')
}

export function assertNoResident(mainHome, spaceId) {
  // Classic installations may use a symlinked home (including macOS /tmp).
  // Check only the fixed directory's presence first; no caller path or file read.
  if (!mainHome || !fs.lstatSync(path.join(mainHome,'plugin-data','dsh-isolated-workspaces','studio','portable'),
    {throwIfNoEntry:false})) return
  const file = residentPath(mainHome, spaceId)
  if (directory(path.dirname(file)) && fs.lstatSync(file, { throwIfNoEntry: false })) {
    throw new Error('独立驻留已交接或保留锁，请先在原终端退出 / Resident handoff locked')
  }
}
