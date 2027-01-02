// Read only explicitly supported scalars. Never turn a profile into a JS object or
// return YAML diagnostics: both could expose credentials or evaluate tagged data.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { getYamlModule, resolveMainProfileDir, resolveSpaceHome } from '../paths.js'

const oneOf = (...options) => value => options.includes(value)
const theme = oneOf('light', 'dark', 'system', 'auto')
export const supported = new Map([
  ['locale.preference', oneOf('zh', 'zh-CN', 'zh-TW', 'en', 'en-US', 'de', 'es', 'fr', 'ja', 'pt', 'ru', 'system', 'auto')],
  ['ui-theme.preference', theme], ['ui-theme.mode', theme],
  ['ui-theme.fontSize', n => Number.isInteger(n) && n >= 8 && n <= 48],
  ['ui-conversation.busyEnter', oneOf('queue', 'steer')],
  ['ui-settings-account.usage', oneOf('detailed', 'simple', 'compact', 'hidden')],
])
const ids = new Set([...supported.keys()].map(k => k.split('.')[0]))
const plain = node => node && !node.anchor && !node.tag

function blocks(text) {
  const spans = []
  let open
  for (const m of text.matchAll(/^# <<< dsh-workspaces:(managed|plugin-configs|app-settings):(start|end) >>>[ \t]*$/gm)) {
    if (m[2] === 'start' && !open && !spans.some(s => s.kind === m[1])) open = { kind: m[1], start: m.index }
    else if (m[2] === 'end' && open?.kind === m[1]) {
      spans.push({ ...open, end: m.index })
      open = undefined
    } else throw Error('设置块标记冲突，请先修复配置')
  }
  if (open) throw Error('设置块标记不完整，请先修复配置')
  return spans
}

// Missing, rejected and present are distinct. A rejected field is never treated as empty.
export function profile(text) {
  const { isMap, isScalar, isSeq, parseDocument } = getYamlModule(null) ?? {}
  let doc
  try { doc = parseDocument(text, { logLevel: 'silent', keepSourceTokens: true }) } catch {}
  if (!doc || doc.errors.length || (doc.contents && !isSeq(doc.contents))) throw Error('设置 YAML 无效，请在官方设置中检查档案')
  const spans = blocks(text)
  const rows = new Map(), rejected = new Set(), values = new Map()
  let omitted = 0
  for (const [index, row] of (doc.contents?.items || []).entries()) {
    if (!isMap(row)) { omitted++; continue }
    const id = row.get('id'), cfg = row.get('config', true)
    const protectedRow = spans.some(s => s.kind !== 'app-settings' && s.start < row.range[0] && row.range[0] < s.end)
    if (!ids.has(id)) { if (!protectedRow && cfg) omitted++; continue }
    const name = row.get('name')
    if (protectedRow || rows.has(id) || !plain(row) || !plain(row.get('id', true)) ||
        (name !== undefined && (!plain(row.get('name', true)) || ![`@deepseek-ai/dsh-${id}`, `@deepseek-ai/dsh-client-${id}`].includes(name))) ||
        row.items.some(p => !['id','name','config','disabled'].includes(p.key?.value) || !plain(p.key)) ||
        (row.has('disabled') && (row.get('disabled') !== false || !plain(row.get('disabled', true)))) ||
        !isMap(cfg) || !plain(cfg) || cfg.items.some(p => !isScalar(p.key) || !plain(p.key) || p.key.value === '<<')) {
      for (const key of supported.keys()) if (key.startsWith(id + '.')) rejected.add(key)
      continue
    }
    rows.set(id, { row, cfg, index })
    for (const { key: field, value } of cfg.items) {
      const key = `${id}.${field.value}`
      if (!supported.has(key)) { omitted++; continue }
      if (plain(value) && isScalar(value) && supported.get(key)(value.value) && !value.type?.startsWith('BLOCK')) values.set(key, value.value)
      else rejected.add(key)
    }
  }
  for (const key of rejected) values.delete(key)
  return { values, rejected, omitted, text, rows, doc, spans }
}

// Replace single scalar ranges in place. For adding/removing fields reprint only
// that config map, keeping comments, tags and unrelated rows in their original order.
export function patch(local, changes) {
  const { stringify } = getYamlModule(null)
  const { text, doc, rows, spans } = local
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const byId = new Map(), edits = [], append = []
  for (const [key, value] of changes) {
    if (local.rejected.has(key) || !supported.has(key) || (value !== null && !supported.get(key)(value))) throw Error('不支持写入该设置')
    const [id, field] = key.split('.')
    if (!byId.has(id)) byId.set(id, new Map())
    byId.get(id).set(field, value)
  }
  for (const [id, fields] of byId) {
    const target = rows.get(id)
    if (!target) {
      append.push({ id, config: Object.fromEntries(fields) })
      continue
    }
    const { cfg, row, index } = target
    if ([...fields].every(([k,v]) => cfg.has(k) && v !== null)) {
      for (const [k,v] of fields) {
        const [a,b] = cfg.get(k, true).range
        edits.push([a,b,JSON.stringify(v)])
      }
      continue
    }
    const next = cfg.clone()
    for (const [k,v] of fields) v === null ? next.delete(k) : next.set(k, v)
    const [a,b] = cfg.range
    if (!next.items.length && row.items.length === 2 && !doc.contents.flow && !row.comment && !cfg.comment) {
      const dash = doc.contents.srcToken.items[index].start.find(t => t.type === 'seq-item-ind')
      if (!dash) throw Error('无法定位设置条目，请检查档案')
      edits.push([dash.offset, row.range[1], ''])
      continue
    }
    // The leading comment is outside the node's range; don't duplicate it.
    delete next.commentBefore
    delete next.comment
    const indent = ' '.repeat(a - text.lastIndexOf('\n', a-1) - 1)
    const rendered = stringify(next, { lineWidth: 0 }).trimEnd().replaceAll('\n', eol + indent)
    edits.push([a,b,rendered + (text[b-1] === '\n' ? eol : '')])
  }
  if (append.length) {
    if (doc.contents?.flow) {
      const pos = doc.contents.range[1] - 1
      edits.push([pos,pos,(doc.contents.items.length ? ', ' : '') + append.map(item => JSON.stringify(item)).join(', ')])
    } else {
      const pos = spans.find(s => s.kind === 'app-settings')?.end ?? text.length
      const chunk = stringify(append, { lineWidth: 0 }).replaceAll('\n', eol)
      edits.push([pos,pos,(pos && text[pos-1] !== '\n' ? eol : '') + chunk])
    }
  }
  let result = text
  for (const [a,b,s] of edits.sort((x,y) => y[0]-x[0])) result = result.slice(0,a) + s + result.slice(b)
  const check = profile(result)
  for (const key of supported.keys()) {
    const expected = changes.has(key) ? changes.get(key) : local.values.get(key) ?? null
    if ((check.values.get(key) ?? null) !== expected || check.rejected.has(key) !== local.rejected.has(key)) throw Error('设置写入校验未通过')
  }
  return result
}

function safe(root, file) {
  let cursor = path.resolve(root)
  const parts = path.relative(cursor, file).split(path.sep)
  if (parts.includes('..') || path.isAbsolute(parts.join(path.sep))) throw Error('非法设置路径')
  for (const part of ['', ...parts]) {
    cursor = path.join(cursor, part)
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false })
    if (!stat) return false
    if (stat.isSymbolicLink() || (cursor === file ? !stat.isFile() || stat.nlink !== 1 || stat.size > 8*1024*1024 : !stat.isDirectory())) {
      throw Error('设置目录、链接或文件大小异常，已停止')
    }
  }
  return true
}

export function locations(mainHome, id) {
  const root = path.resolve(mainHome), home = resolveSpaceHome(root, id)
  // Same location as workspacesDataRoot, without its legacy migration on a read.
  const state = path.join(root, 'plugin-data', 'dsh-isolated-workspaces', 'studio', 'subscriptions', id + '.json')
  const main = path.join(resolveMainProfileDir(root), 'cordis.patch.yml')
  const local = path.join(home, 'profiles', 'web', 'cordis.patch.yml')
  function read(file) {
    if (!safe(root,file)) return null
    const bytes = fs.readFileSync(file)
    const raw = bytes.toString('utf8')
    if (!Buffer.from(raw).equals(bytes)) throw Error('设置编码无效')
    return raw
  }
  function lock(fn) {
    if (!safe(root,local)) throw Error('空间尚未初始化，请先启动一次')
    const dir = path.join(home, '.app-settings.lock') // shared with generator
    try { fs.mkdirSync(dir) } catch { throw Error('空间设置正在写入，请刷新重试') }
    try { return fn() } finally { fs.rmdirSync(dir) }
  }
  function replace(file, before, after) {
    safe(root,file)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const tmp = file + '.' + randomUUID() + '.tmp'
    const fd = fs.openSync(tmp, 'wx', 0o600)
    try {
      try { fs.writeFileSync(fd, after) } finally { fs.closeSync(fd) }
      if (read(file) !== before) throw Error('配置已并发修改，请刷新重试')
      fs.renameSync(tmp, file)
    } finally { fs.rmSync(tmp, { force: true }) }
  }
  return { state, main, local, read, lock, replace }
}
