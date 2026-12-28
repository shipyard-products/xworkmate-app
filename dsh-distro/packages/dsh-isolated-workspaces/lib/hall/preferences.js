/** Reviewed, role-local rules. No session, prompt or filesystem lookup for matching. */
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isValidSpaceId } from '../paths.js'
import { mutateRoleFile, readRoleFile, safeRolePath } from '../role-library.js'

const maxEntries = 256
const header = '已确认的角色偏好与经验（仅补充未指定项，以用户本轮要求为准；不授予权限，不据此自动写入文件）：'

function clean(value, max) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw Error(`条目字段格式错误或超过 ${max} 字符`)
  if (/(?:-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:bearer\s+|sk-|gh[pousr]_|github_pat_|sec_|AKIA)[\w.-]{8,}|(?:api[_-]?key|token|password|authorization|cookie|secret|密码|密钥|令牌)["']?\s*[:=：]\s*\S+|:\/\/[^/\s]+@)/i.test(value)) throw Error('请勿在角色条目中保存凭据')
  return value.trim()
}

function phrases(values = []) {
  if (!Array.isArray(values) || values.length > 12) throw Error('每组最多 12 个短语')
  const unique = new Map()
  for (const value of values) {
    const phrase = clean(value, 80)
    if (!phrase) throw Error('请移除空短语')
    unique.set(phrase.toLowerCase(), phrase)
  }
  return [...unique.values()]
}

// Compare absolute path spellings, never resolve against the Host cwd or follow links.
function directory(value) {
  if (value === '') return ''
  if (typeof value === 'string') {
    if (/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value)) return path.win32.normalize(value).toLowerCase().replace(/\\$/, '')
    if (path.posix.isAbsolute(value)) return path.posix.normalize(value).replace(/\/$/, '') || '/'
  }
  throw Error('工作区需为绝对路径或留空')
}

function rule(input, id) {
  const {kind, spaceId = '', status = 'candidate'} = input
  if (!['preference','experience'].includes(kind) || !['candidate','confirmed','revoked'].includes(status)) throw Error('条目类型或状态无效')
  if (spaceId !== '' && !isValidSpaceId(spaceId)) throw Error('条目空间无效')
  const text = clean(input.text, 500), workspace = clean(input.workspace ?? '', 1024)
  if (!text) throw Error('请填写条目内容')
  directory(workspace)
  return {id, kind, text, spaceId, workspace, triggers:phrases(input.triggers), except:phrases(input.except), status}
}

function key(entry) {
  const sorted = xs => xs.map(x => x.toLowerCase()).sort()
  return JSON.stringify([entry.kind,entry.text,entry.spaceId,directory(entry.workspace),sorted(entry.triggers),sorted(entry.except)])
}

function store(mainHome, roleId) {
  if (!mainHome || !path.isAbsolute(mainHome) || typeof roleId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(roleId)) throw Error('角色条目存储位置无效')
  const file = safeRolePath(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'role-preferences', `rules-${roleId}.json`)
  const blank = {schema:1, roleId, revision:0, entries:[]}
  function checked(data) {
    const ids = new Set()
    if (data.roleId !== roleId || !Number.isSafeInteger(data.revision) || data.revision < 0 || !Array.isArray(data.entries) || data.entries.length > maxEntries) throw Error('角色条目数据异常，已保留原件')
    for (const e of data.entries) {
      if (!e || typeof e.id !== 'string' || !/^[a-f0-9-]{36}$/.test(e.id) || ids.has(e.id) || !isDeepStrictEqual(e, rule(e, e.id))) throw Error('角色条目异常，已保留原件')
      ids.add(e.id)
    }
    return data
  }
  return { read:() => checked(readRoleFile(file, blank)), write:edit => mutateRoleFile(file, blank, data => edit(checked(data))) }
}

function render(entries, spaceId = '', workspace = '', terms = '') {
  if (typeof terms !== 'string') throw Error('预览输入应为文本')
  const cwd = directory(workspace), query = terms.trim().toLowerCase()
  const matches = x => query.includes(x.toLowerCase())
  const hits = []
  for (const e of entries) {
    if (e.status !== 'confirmed' || (e.spaceId && e.spaceId !== spaceId) || (e.workspace && directory(e.workspace) !== cwd)) continue
    if ((!query && e.except.length) || e.except.some(matches)) continue
    const length = Math.max(0, ...e.triggers.filter(matches).map(x => x.length))
    if (e.triggers.length && !length) continue
    hits.push({e, score:(e.workspace ? 200 : 0) + (e.spaceId ? 100 : 0) + length})
  }
  let result = header
  const seen = new Set()
  for (const {e} of hits.sort((a,b) => b.score - a.score)) {
    if (seen.has(e.text)) continue
    const line = `\n- ${e.kind === 'preference' ? '偏好' : '经验'}：${e.text.replace(/[\r\n\u2028\u2029]+/g, ' ')}`
    if (result.length + line.length > 1200) continue
    result += line
    seen.add(e.text)
    if (seen.size === 5) break
  }
  return seen.size ? result : ''
}

export function preferencePrompt({mainHome, roleId, spaceId, workspace, terms}) {
  try { return render(store(mainHome,roleId).read().entries, spaceId, workspace, terms) }
  catch { return '' } // An unreadable optional layer must not block the session. Management surfaces the error.
}

export function preferenceAction({mainHome, roleId, spaceId = '', workspace = '', plan = {}, scoped = false}) {
  const {op = 'list', entry} = plan
  if (scoped && (!isValidSpaceId(spaceId) || (plan.spaceId && plan.spaceId !== spaceId))) throw Error('只能使用本空间的角色条目')
  if (scoped && [plan.workspace,entry?.workspace].some(w => w && (!workspace || directory(w) !== directory(workspace)))) throw Error('只能使用当前会话的工作区')
  const db = store(mainHome,roleId)
  const visible = e => !scoped || ((!e.spaceId || e.spaceId === spaceId) && (!e.workspace || directory(e.workspace) === directory(workspace)))
  const view = data => ({ok:true, revision:data.revision, entries:data.entries.filter(visible)})
  if (op === 'list' || op === 'preview') {
    const result = view(db.read())
    if (op === 'preview') result.preview = render(result.entries, scoped ? spaceId : plan.spaceId ?? spaceId, scoped ? workspace : plan.workspace ?? workspace, plan.terms)
    return result
  }
  if (!['save','revoke'].includes(op)) throw Error('未知的角色条目操作')
  if (op === 'save' && (!entry || typeof entry !== 'object' || Array.isArray(entry))) throw Error('请提交完整条目')
  const id = plan.id ?? entry?.id
  if (plan.id && entry?.id && plan.id !== entry.id) throw Error('条目 ID 不一致')
  if (scoped && (op !== 'save' || id || entry.id || (entry.status !== undefined && entry.status !== 'candidate') || (entry.spaceId && entry.spaceId !== spaceId))) throw Error('空间内仅可新增本空间的待确认候选')
  return db.write(data => {
    if (plan.revision !== data.revision || data.revision === Number.MAX_SAFE_INTEGER) throw Error('角色条目已变化，请刷新后核对再保存')
    const rows = data.entries, index = rows.findIndex(e => e.id === id)
    if ((id || op === 'revoke') && index < 0) throw Error('条目不存在，请刷新')
    if (op === 'revoke') rows[index].status = 'revoked'
    else {
      const next = rule(scoped ? {...entry, spaceId} : entry, id || randomUUID())
      const fingerprint = key(next)
      const same = rows.find(e => e.id !== id && key(e) === fingerprint)
      if (same) {
        if (id || same.status !== next.status) throw Error('已有相同条目，请在大厅核对原条目')
        return view(data)
      }
      if (index >= 0) rows[index] = next
      else {
        if (rows.length >= maxEntries) throw Error('每个角色最多 256 条，请编辑已有条目')
        rows.push(next)
      }
    }
    data.revision++
    return view(data)
  })
}
