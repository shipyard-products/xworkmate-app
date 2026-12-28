import fs from 'node:fs'
import path from 'node:path'
import { readRoleFile, mutateRoleFile } from '../role-library.js'

export function check(ok, message = '知识参数无效 / Invalid knowledge input') {
  if (!ok) throw Error(message)
}

// Reject whole lines rather than attempting to retain parts of a secret. In particular,
// filter *before* windowing a search result or truncating an excerpt for display.
const sensitive = /(?:authorization|cookie|password|passwd|bearer\s|(?:api|private|session|access|signing|client|auth)[ _-]?key|secret|credential|access[ _-]?token|refresh[ _-]?token|token["'\s]*[:=]|密码|密钥|口令|令牌|凭据|(?:sk|pk|sec|ghp|gho|ghs|xox[baprs]|github_pat)[-_][a-z0-9_-]{4,}|AKIA[A-Z0-9]{16}|[a-z\d_+\/-]{32,}|:\/\/[^/\s]+@)/i
export function cleanLine(line) {
  return typeof line === 'string' && !sensitive.test(line) && !/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]/.test(line)
}
export function field(value, limit, optional = false) {
  check(typeof value === 'string' && value.length <= limit && cleanLine(value) && (optional || value.trim()),
    '请用简短单行纯文本，不含凭据 / Use short plain text without secrets')
  return value.trim()
}
export function key(value) {
  check(typeof value === 'string' && /^[a-z0-9][\w.-]{0,199}$/i.test(value) && (cleanLine(value) || /^(?:(?:session|role)-)?[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)))
  return value
}

function stat(file, directory) {
  const st = fs.lstatSync(file, {throwIfNoEntry:false})
  if (st) check(directory ? st.isDirectory() : st.isFile() && st.nlink === 1, '路径不安全 / Unsafe path')
  return st
}
export function storage(home, spaceId) {
  const base = path.resolve(home)
  const empty = () => ({schema:1, spaceId, revision:0, config:{enabled:false, rules:[], references:[], budget:{total:0,history:0,tools:0,output:0,knowledge:0}}, pending:[]})
  function file() {
    const dir = path.join(base,'studio','knowledge')
    check(stat(base,true))
    stat(path.dirname(dir),true); stat(dir,true)
    const target = path.join(dir,'state.json')
    check((stat(target,false)?.size || 0) <= 1024 * 1024)
    return target
  }
  function validate(data) {
    check(data.spaceId === spaceId && Number.isSafeInteger(data.revision) && data.revision >= 0 && Array.isArray(data.pending),
      '知识数据与空间不匹配 / Incompatible data')
    return data
  }
  return {
    read: () => validate(readRoleFile(file(),empty())),
    change(revision, edit) {
      return mutateRoleFile(file(),empty(),data => {
        check(validate(data).revision === revision, '版本冲突，请刷新 / Revision conflict, refresh')
        edit(data)
        check(Buffer.byteLength(JSON.stringify(data,null,2)) < 1024 * 1024, '请先清理待审建议 / Review pending items first')
        return ++data.revision
      })
    },
  }
}

const ignored = /^(?:node_modules|vendor|sessions|storages|studio|plugin-data|profiles|_ledger-log|.*-ledger-memory|agents\.md|claude\.md|con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i
function allowed(name) {
  return name && name.length <= 128 && cleanLine(name) && !ignored.test(name) && !/^[. ]|[. ]$|[\\/:*?"<>|]/.test(name)
}
export function relative(value) {
  check(typeof value === 'string' && value.length <= 260 && value.split('/').length <= 12 && value.split('/').every(allowed),
    '限主目录内的普通文档或子目录 / Use a relative document or folder path')
  return value
}

// No arbitrary file parameter on search. Only UI-approved, role-scoped bindings
// under the configured primary root. Reject every symlink/junction and hard link.
export function locate(root, rel) {
  check(root && path.isAbsolute(root) && stat(root,true))
  let file = path.resolve(root), st
  const parts = relative(rel).split('/')
  for (const [i,name] of parts.entries()) {
    file = path.join(file,name)
    st = fs.lstatSync(file,{throwIfNoEntry:false})
    check(st && (st.isDirectory() || (i === parts.length-1 && st.isFile() && st.nlink === 1 && /\.(?:md|txt|mdx|rst)$/i.test(name))),
      '仅支持普通 md/mdx/txt/rst 或子目录 / Missing or unsafe document')
  }
  check(fs.realpathSync(file) === path.join(fs.realpathSync(root),...parts), '路径发生重定向 / Redirected path')
  return {file, st}
}

export function retrieve(root, refs, query) {
  const hits = [], skipped = []
  let count = 0, bytes = 0, limited = false
  for (const ref of refs) {
    try {
      const {file, st} = locate(root,ref.path)
      const names = []
      if (st.isDirectory()) {
        const dir = fs.opendirSync(file)
        try {
          for (let i=0; i<=128; i++) {
            const ent = dir.readSync()
            if (!ent) break
            if (i === 128) { limited = true; break }
            if (ent.isFile() && allowed(ent.name) && /\.(?:md|txt|mdx|rst)$/i.test(ent.name)) names.push(`${ref.path}/${ent.name}`)
          }
        } finally { dir.closeSync() }
        names.sort()
      } else names.push(ref.path)
      const needle = (query || ref.keyword).toLowerCase()
      if (!needle) continue
      for (const name of names) {
        if (++count > 32 || hits.length >= 12) { limited = true; break }
        try {
          const entry = locate(root,name)
          if (entry.st.size > 256 * 1024 || (bytes + entry.st.size) > 1024 * 1024) { limited = true; continue }
          bytes += entry.st.size
          const fd = fs.openSync(entry.file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
          let text
          try {
            const now = fs.fstatSync(fd)
            check(now.isFile() && now.nlink === 1 && now.ino === entry.st.ino && now.dev === entry.st.dev && now.size === entry.st.size)
            const buf = Buffer.alloc(now.size)
            check(fs.readSync(fd,buf) === buf.length)
            text = buf.toString('utf8')
          } finally { fs.closeSync(fd) }
          if (/-----BEGIN|\u0000|\uFFFD/.test(text)) continue
          let n = 0
          for (const [index, line] of text.split(/\r?\n/).entries()) {
            if (!cleanLine(line)) continue
            const at = line.toLowerCase().indexOf(needle)
            if (at < 0) continue
            hits.push({path:name, line:index+1, excerpt:line.slice(Math.max(0,at-64),at+176)})
            if (++n >= 3 || hits.length >= 12) break
          }
        } catch { skipped.push(name) }
      }
    } catch { skipped.push(ref.path) }
  }
  return {hits,skipped,limited}
}
