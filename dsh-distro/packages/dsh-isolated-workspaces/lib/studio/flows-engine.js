// Declarative dataflow only. References name previously computed values, never executable expressions.
import { randomUUID } from 'node:crypto'

export const tools = ['web_search', 'advanced_search', 'multi_search', 'platform_search', 'domain_search', 'weather']
export const ops = ['value', 'search', 'tool', 'pick', 'unique', 'sort', 'filter', 'slice', 'format', 'parse', 'pause', 'model']
export const types = ['text', 'number', 'boolean', 'select', 'json']
const unsafe = new Set(['prototype', '__proto__', 'constructor'])
const secret = /(?:api[-_ ]?key|pass(?:word|wd)|(?:^|[-_ ])auth$|authorization|bearer|access[-_ ]?token|refresh[-_ ]?token|secret|token|cookie|private[-_ ]?key|密码|密钥|令牌)/i
const sensitive = /(?:\b(?:sk-|gh[pousr]_|github_pat_|sec_|AKIA)[\w-]{10,}|-----BEGIN [^\r\n]*PRIVATE KEY|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\bbearer\s+\S+|(?:https?:\/\/)[^\s/]*:[^\s/]+@|(?:api[-_ ]?key|pass(?:word|wd)|authorization|access[-_ ]?token|refresh[-_ ]?token|secret|token|cookie|private[-_ ]?key|密码|密钥|令牌)["']?\s*[:=：]\s*\S+)/i
export class FlowError extends Error {}
export function check(test, message) { if (!test) throw new FlowError(message) }
const own = (v, k) => v != null && typeof v === 'object' && Object.hasOwn(v, k)
const record = v => v != null && typeof v === 'object' && !Array.isArray(v)
const array = (v, min, max) => Array.isArray(v) && v.length >= min && v.length <= max
const id = v => typeof v === 'string' && /^[A-Za-z][\w-]{0,39}$/.test(v) && !unsafe.has(v)
export function text(v, max = 100, empty = false) {
  check(typeof v === 'string' && (empty || v.trim()) && v.length <= max && !v.includes('\0'), `请填写有效文字（最多 ${max} 字符）`)
  return v
}
function keys(v, allowed) {
  check(record(v) && Object.keys(v).every(k => allowed.includes(k)), `参数仅支持 ${allowed.join(', ')}`)
}
// The same gate covers user inputs, external results and data returned by read-back.
export function checked(value, bytes, depth = 0) {
  check(depth <= 18, '数据嵌套过深')
  if (typeof value === 'string') check(!sensitive.test(value), '检测到疑似凭据，已停止；请先脱敏')
  else if (value && typeof value === 'object') {
    check(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null, '仅支持 JSON')
    for (const [k, item] of Object.entries(value)) {
      check(!unsafe.has(k) && !secret.test(k) && !sensitive.test(k), '不接受原型属性或敏感字段')
      checked(item, bytes, depth + 1)
    }
  } else check(value === null || typeof value === 'boolean' || Number.isFinite(value), '仅支持 JSON 值')
  if (!depth) check(Buffer.byteLength(JSON.stringify(value)) <= bytes, `数据超过 ${bytes / 1024} KiB，请分批处理`)
  return value
}
function parts(path) {
  const p = text(path, 240).split('.')
  check(p.length <= 12 && p.every(k => k && !unsafe.has(k)), '无效字段路径')
  return p
}
function at(data, path) {
  if (!path) return data
  for (const key of parts(path)) {
    check(own(data, key), `找不到字段 ${path}`)
    data = data[key]
  }
  return data
}
function fieldValue(field, value) {
  if (value === undefined || (field.type !== 'json' && (value === '' || value === null))) {
    check(!field.required, `${field.label} 为必填项`)
    return null
  }
  if (field.type === 'json') return value
  if (field.type === 'select') check(field.options.includes(value), `${field.label} 选项无效`)
  else if (field.type === 'text') text(value, 32768, !field.required)
  else check(typeof value === field.type, `${field.label} 类型应为 ${field.type}`)
  return value
}
export function form(flow, inputs = {}) {
  keys(inputs, flow.fields.map(f => f.key))
  return checked(Object.fromEntries(flow.fields.map(f => [f.key, fieldValue(f, own(inputs, f.key) ? inputs[f.key] : f.default)])), 96 * 1024)
}
export function validate(flow) {
  checked(flow, 96 * 1024)
  keys(flow, ['name','description','nodes','fields'])
  text(flow.name); text(flow.description ?? '', 1000, true)
  check(array(flow.fields, 0, 16) && array(flow.nodes, 1, 32), '表单最多 16 项，步骤 1–32 项')
  const fields = new Set()
  for (const f of flow.fields) {
    keys(f, ['key','label','type','required','options','default'])
    check(id(f.key) && !secret.test(f.key) && !fields.has(f.key) && types.includes(f.type), '字段标识重复、敏感或类型无效')
    fields.add(f.key); text(f.label)
    check(f.required == null || typeof f.required === 'boolean', 'required 应为布尔值')
    if (f.type === 'select') {
      check(array(f.options, 1, 50), '请选择 1–50 个选项'); f.options.forEach(x => text(x))
    }
    if (own(f, 'default')) fieldValue(f, f.default)
  }
  const seen = new Set(['input'])
  function ref(path) {
    const [root, key] = parts(path)
    check(seen.has(root) && (root !== 'input' || !key || fields.has(key)), `引用不存在或不是前序节点：${path}`)
  }
  for (const n of flow.nodes) {
    keys(n, ['id','op','from','when','each','parallel','params'])
    check(id(n.id) && !secret.test(n.id) && !seen.has(n.id) && ops.includes(n.op), '节点标识重复、敏感或操作不支持')
    if (n.from) ref(n.from)
    if (n.when != null) {
      keys(n.when, ['path','equals']); ref(n.when.path); check(own(n.when, 'equals'), '分支条件缺少 equals')
    }
    if (n.each != null) check(typeof n.each === 'boolean', 'each 应为布尔值')
    if (n.parallel != null) check(n.each && Number.isInteger(n.parallel) && n.parallel >= 1 && n.parallel <= 4, '并行度应为 1–4，需开启遍历')
    if (n.each) check(!['pause','model'].includes(n.op), '检查点与模型步骤不支持自动循环')
    const p = n.params ?? {}
    keys(p, ({ value:['literal'], search:[], tool:['name'], pick:['fields'], unique:['by'], sort:['by','desc'],
      filter:['by','equals','contains'], slice:['start','limit'], format:['as','separator'], parse:[], pause:['prompt'], model:['model','prompt'] })[n.op])
    if (n.op === 'tool') check(tools.includes(p.name), '仅允许目录中列出的只读检索工具')
    if (n.op === 'model') {
      check(/^[^/\s]+\/\S+$/.test(text(p.model, 256)), '必须指定 provider/model'); text(p.prompt, 4096)
    }
    if (n.op === 'pause') text(p.prompt ?? '', 3000, true)
    if (n.op === 'pick') { check(array(p.fields, 1, 32), '挑选字段需给出 fields 数组'); p.fields.forEach(parts) }
    if (p.by) parts(p.by)
    if (n.op === 'filter') {
      check(own(p,'equals') !== own(p,'contains'), '筛选需选 equals 或 contains 之一')
      if (own(p,'contains')) text(p.contains, 500, true)
    }
    if (n.op === 'sort' && own(p,'desc')) check(typeof p.desc === 'boolean', 'desc 应为布尔值')
    if (n.op === 'slice') for (const v of Object.values(p)) check(Number.isInteger(v) && v >= 0, '摘录起点和长度应为非负整数')
    if (n.op === 'format') {
      check(['json','lines','markdown'].includes(p.as), '格式应为 json / lines / markdown')
      if (own(p,'separator')) text(p.separator, 32, true)
    }
    seen.add(n.id)
  }
  return flow
}
export const dependency = n => n.op === 'search' ? 'web_search' : n.op === 'tool' ? n.params.name : n.op === 'model' ? `model:${n.params.model}` : null
export const dependencies = flow => [...new Set(flow.nodes.map(dependency).filter(Boolean))]
export function resolveStep(flow, run) {
  const n = flow.nodes[run.cursor]
  const state = { input: run.inputs, ...run.values }
  const skip = !!n.when && JSON.stringify(at(state, n.when.path)) !== JSON.stringify(n.when.equals)
  const value = skip ? null : at(state, n.from || flow.nodes[run.cursor - 1]?.id || 'input')
  return { n, skip, value }
}
const json = x => typeof x === 'string' ? x : JSON.stringify(x)
function transform(n, v) {
  const p = n.params ?? {}
  if (n.op === 'value') return own(p, 'literal') ? p.literal : v
  if (n.op === 'parse') {
    try { return JSON.parse(text(v, 262144)) } catch { throw new FlowError('输入不是有效 JSON') }
  }
  if (n.op === 'pick') {
    const pick = row => Object.fromEntries(p.fields.map(k => [k, at(row, k)]))
    return Array.isArray(v) ? v.map(pick) : pick(v)
  }
  if (n.op === 'slice') {
    check(typeof v === 'string' || Array.isArray(v), '摘录需要数组或文本')
    return v.slice(p.start || 0, (p.start || 0) + (p.limit ?? 20))
  }
  if (n.op === 'format') {
    if (p.as === 'json') return JSON.stringify(v, null, 2)
    return (Array.isArray(v) ? v : [v]).map(x => p.as === 'lines' ? json(x) : `- ${record(x) ? Object.entries(x).map(([k,y]) => `${k}: ${json(y)}`).join(' · ') : json(x)}`).join(p.separator ?? '\n')
  }
  check(array(v, 0, 10000), '排序、筛选和去重需要数组（最多一万条）')
  const key = row => at(row, p.by)
  if (n.op === 'unique') {
    const seen = new Set()
    return v.filter(row => { const k = JSON.stringify(key(row)); if (seen.has(k)) return false; seen.add(k); return true })
  }
  if (n.op === 'filter') return v.filter(row => own(p,'equals') ? JSON.stringify(key(row)) === JSON.stringify(p.equals) : json(key(row)).includes(p.contains))
  check(n.op === 'sort', '未知操作')
  return v.map(row => [row,key(row)]).sort(([,a],[,b]) => (p.desc ? -1 : 1) *
    (typeof a === 'number' && typeof b === 'number' ? a - b : json(a).localeCompare(json(b)))).map(([row]) => row)
}

export function service(env, name) { return env.ctx?.get?.(name) ?? env.ctx?.[name] }
function currentAgent(env, caller) {
  const sid = caller.sessionId
  const live = sid && service(env, 'agents')?.get?.(sid)
  const a = caller.source === 'ui' ? live : caller.agent
  check(a && (a.session?.id || a.session?.header?.id) === sid && (!live || live === a), '请在当前空间打开原对话后重试')
  return a
}
function toolArgs(name, value) {
  if (name === 'web_search') {
    const queries = record(value) ? value.queries : typeof value === 'string' ? [value] : value
    check(array(queries, 1, 10), '检索需提供 1–10 条查询'); queries.forEach(x => text(x, 1000))
    return { queries }
  }
  if (name === 'weather') {
    const location = text(record(value) ? value.location : value, 200)
    return { location }
  }
  const query = text(record(value) ? value.query : value, 1000)
  const out = { query }
  if (name === 'domain_search' || name === 'platform_search') {
    const k = name === 'domain_search' ? 'engine' : 'platform'
    check(/^[a-z0-9_-]+$/.test(text(value[k], 48)), `需要 ${k}`); out[k] = value[k]
  }
  if (value.maxResults != null) {
    check(Number.isInteger(value.maxResults) && value.maxResults > 0 && value.maxResults <= 10, 'maxResults 应为 1–10'); out.maxResults = value.maxResults
  }
  return out
}
export function checkTool(env, caller, name) {
  const agent = currentAgent(env, caller)
  const registry = service(env,'tools')
  check(tools.includes(name) && env.getSpaceRecord?.() && registry?.get?.(name, agent)?.name === name && typeof registry.execute === 'function', `${name} 在当前对话未加载或不可用`)
  const deny = env.toolGate?.computeDenySet?.(caller.sessionId,agent)
  check(deny instanceof Set && !deny.has(name), `${name} 被空间或对话禁用，或门控不可用`)
  return { agent, registry }
}
async function search(env, caller, name, value, signal) {
  const args = toolArgs(name, value)
  const {agent, registry} = checkTool(env, caller, name)
  const id = randomUUID()
  const batch = await registry.execute({agent, signal, calls:[{type:'tool-call', id, name, arguments:JSON.stringify(args)}]})
  // Approval and execution can outlive the caller's current tool selection.
  // Recheck before decoding, persisting, or passing the response downstream.
  check(checkTool(env,caller,name).agent === agent, '请在当前空间打开原对话后重试')
  const item = batch?.results?.[0], result = item?.result
  check(item?.callId === id && result?.isError === false && !result.error && result.value?.ok !== false, `${name} 未成功，请检查审批、参数或连接`)
  if (result.value != null && typeof result.value !== 'string') return result.value
  if (typeof result.value === 'string') {
    try { return JSON.parse(result.value) } catch { return result.value }
  }
  const body = result.content?.filter(x => x.type === 'text').map(x => x.text).join('\n')
  check(body, '工具未返回文本或 JSON')
  try { return JSON.parse(body) } catch { return body }
}
function modelAllowed(env, key) {
  const rec = env.getSpaceRecord?.(), allowed = rec?.models?.allowed
  check(rec && (allowed == null || (Array.isArray(allowed) && (!allowed.length || allowed.includes('*') || allowed.includes(key)))), `模型不在当前空间允许范围：${key}`)
}
async function ask(env, caller, params, value, signal, active) {
  const key = params.model, split = key.indexOf('/'), provider = key.slice(0,split), model = key.slice(split+1)
  modelAllowed(env, key)
  const llm = service(env,'llm')
  const info = await llm?.resolveModelInfo?.(provider, model, signal)
  check(info?.provider === provider && (info.id ?? info.model) === model && typeof llm.stream === 'function', `模型不可用或标识不一致：${key}`)
  active(); modelAllowed(env,key)
  const request = Object.freeze({provider, model, sessionId:caller.sessionId || undefined, signal, maxTokens:2048,
    messages:[{role:'user', content:[{type:'text', text:params.prompt + '\n\n' + json(value)}]}], tools:[]})
  let body = '', stop = false
  for await (const part of llm.stream(request)) {
    if (part.type === 'text-delta') body += part.text
    if (part.type === 'finish') stop = part.reason?.kind === 'stop'
    check(body.length <= 65536, '模型输出超长')
  }
  check(stop && body, '模型未正常结束或无文字输出')
  return body
}
export async function execute(env, caller, n, value, active) {
  const timeout = AbortSignal.timeout(90000)
  const signal = caller.signal ? AbortSignal.any([caller.signal, timeout]) : timeout
  const single = async v => {
    active(); check(!signal.aborted, '执行已取消或超时')
    const dep = dependency(n)
    const out = n.op === 'model' ? await ask(env,caller,n.params,v,signal,active) : dep ? await search(env,caller,dep,v,signal) : transform(n,v)
    check(!signal.aborted, '执行已取消或超时')
    return checked(out, 256 * 1024)
  }
  if (!n.each) return single(value)
  check(array(value, 0, dependency(n) ? 8 : 100), '遍历需要数组：工具最多 8 项，其他最多 100 项')
  const out = [], width = n.parallel ?? 1
  for (let i=0; i<value.length; i+=width) {
    const chunk = await Promise.allSettled(value.slice(i,i+width).map(single))
    for (const r of chunk) { if (r.status === 'rejected') throw r.reason; out.push(r.value) }
    checked(out, 256 * 1024)
  }
  return out
}
