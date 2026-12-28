/** Only the Host may supply Cordis entries. A recipe can narrow an existing composition, never add plugins. */
import { groupIdOfTool, toolAllowed } from '../tool-gate-bridge.js'
import { WORKSPACE_MANAGEMENT_TOOLS, MANDATORY_WORKSPACE_SKILL_NAME } from '../workspace-skill.js'

export const bases = ['standard', 'chat', 'minimal', 'ptc', 'cordis']
const reserved = new Set(['run_code', 'describe_tool', ...WORKSPACE_MANAGEMENT_TOOLS])
const keywords = new Set(['__proto__', 'constructor', 'prototype'])
const modes = ['resident', 'lazy', 'off']
function check(value, message) { if (!value) throw Error(message) }
function text(s, limit) {
  check(typeof s === 'string' && s.length <= limit && !s.includes('\0'), '无效或过长的预设文本 / Invalid preset text')
  check(!/(?:-----BEGIN [^\n]*PRIVATE KEY-----|\bsk-[\w-]{16,}|\b(?:api[_-]?key|password|token|secret)\s*[:=]\s*\S+|\bBearer\s+\S{12,})/i.test(s), '请勿在预设中保存凭据 / Remove credentials')
  return s.trim()
}
export function validName(s) {
  return typeof s === 'string' && /^[\w.:-]{1,256}$/.test(s) && !keywords.has(s)
}
function names(values, max = 1024) {
  check(Array.isArray(values) && values.length <= max && values.every(validName), '名字列表无效 / Invalid name list')
  return [...new Set(values)]
}
function mode(value) {
  check(modes.includes(value), '工具模式应为 resident、lazy 或 off')
  return value
}
function rules(map) {
  check(map && typeof map === 'object' && !Array.isArray(map), '无效规则 / Invalid rules')
  return Object.fromEntries(names(Object.keys(map)).map(key => [key, mode(map[key])]))
}
export function recipe(x) {
  check(x && typeof x === 'object' && !Array.isArray(x) && bases.includes(x.base), '请选择官方基础模式 / Choose a built-in base')
  const name = text(x.name, 80), budget = x.budget ?? 0
  check(name && !/[\r\n]/.test(name), '请填写名称 / Name required')
  check(Number.isSafeInteger(budget) && budget >= 0 && budget <= 1000000, '无效工具预算 / Invalid schema budget')
  const result = { name, base: x.base, prompt: text(x.prompt ?? '', 16000), defaultMode: mode(x.defaultMode ?? 'resident'),
    groups: rules(x.groups ?? {}), tools: rules(x.tools ?? {}), pins: names(x.pins ?? []), budget,
    skills: x.skills == null ? null : names(x.skills, 256) }
  check(![...result.pins, ...Object.keys(result.tools)].some(n => reserved.has(n)), '管理工具及 run_code 由宿主管理 / Reserved name')
  return result
}

export function service(ctx, key) {
  try { return ctx?.get?.(key) ?? ctx?.[key] } catch { return null }
}
export function toolNames(svc, scope) {
  try { return [...svc.names(scope).known] } catch {}
  try { return svc.getAll(scope).map(d => d.name) } catch { return [] }
}
export function definitions(svc, scope) {
  try { return new Map(svc.getAll(scope).map(d => [d.name, d])) } catch { return null }
}
export function estimate(s) {
  if (!s) return 0
  return Math.ceil(Buffer.byteLength(s, 'utf8') / 3)
}
function cost(def) {
  if (!def) return null
  try { return estimate(JSON.stringify({ name: def.name, description: def.description, parameters: def.parameters })) }
  catch { return null }
}
export function groupOf(name, mapping) {
  return mapping.get(name) || groupIdOfTool(name, Object.create(null))
}
export function gateView(env, sid, agent) {
  const gate = env.toolGate, mapping = new Map(), space = env.getSpaceRecord?.() ?? env.policy?.getSpaceRecord?.()
  const view = gate?.buildTriStateView?.(sid, agent, {localOnly:true})
  for (const g of view?.groups || []) for (const n of g.tools || []) mapping.set(n, g.groupId)
  const l3 = gate?.getL3ForSession?.(sid) ?? view?.l3
  const hidden = new Set((l3?.hiddenTools || []).map(n => n.toLowerCase()))
  const blocked = gate?.computeDenySet?.(sid, agent) || new Set(), allowed = space?.allowedGroups
  const groups = Array.isArray(allowed) ? new Set(allowed) : null
  return { mapping, reason(name) {
    if (reserved.has(name)) return null
    const group = groupOf(name, mapping)
    if (groups && !space.allowedLocalTools?.includes(name) && !toolAllowed(groups,group,name)) return 'space'
    if (hidden.has(name.toLowerCase()) || l3?.hiddenGroups?.includes(group)) return 'session'
    if (blocked.has(name)) return 'gate'
    return null
  } }
}
export function modeOf(r, name, group) {
  if (reserved.has(name) || r.pins.includes(name)) return 'resident'
  const declared = (Object.hasOwn(r.tools, name) ? r.tools[name] : undefined) ??
    (Object.hasOwn(r.groups, group) ? r.groups[group] : undefined) ?? r.defaultMode
  // The budget allocation is frozen when reviewed. New tools cannot silently consume that budget.
  return declared === 'resident' && r.budget && r.keep && !r.keep.includes(name) ? 'lazy' : declared
}
export function skillAllowed(env, r, name) {
  if (name === MANDATORY_WORKSPACE_SKILL_NAME) return true
  if (!validName(name) || (r.skills && !r.skills.includes(name))) return false
  if (env.skillsGuard?.allows) return env.skillsGuard.allows(name) === true
  const allowed = (env.getSpaceRecord?.() ?? env.policy?.getSpaceRecord?.())?.allowedSkills
  return !Array.isArray(allowed) || allowed.includes('*') || allowed.includes(name)
}
export async function inspectBase(env, reg, r, agent, counts, signal) {
  if (!reg?.acquireScope) throw Error('宿主缺少 agentPresets.acquireScope / Unsupported Host')
  const lease = await reg.acquireScope(r.base)
  try {
    const scope = lease.key, svc = service(env.ctx, 'tools'), defs = definitions(svc, scope)
    if (!defs) throw Error('读取基础模式的工具注册表失败 / Base tool registry unavailable')
    const sid = agent?.session?.header?.id || agent?.session?.id || agent?.id || ''
    const gate = gateView(env, sid, agent), live = agent && definitions(svc, agent)
    const ptc = defs.has('run_code')
    const global = new Set(toolNames(svc)), mounted = new Set([...toolNames(svc, scope), ...defs.keys()])
    const all = new Set([...mounted, ...Object.keys(r.tools), ...r.pins])
    const tools = [...all].filter(validName).sort().map(name => {
      const group = groupOf(name, gate.mapping), declared = modeOf(r, name, group)
      const reason = !mounted.has(name) ? 'missing' : !ptc && !defs.has(name) ? 'base-filter' : gate.reason(name)
      return { name, group, declared, mode: declared, pinned: r.pins.includes(name), locked: reserved.has(name),
        source: !mounted.has(name) ? 'missing' : global.has(name) ? 'host' : 'base', reason,
        tokens: cost(defs.get(name)), direct: defs.has(name), visibleNow: live ? live.has(name) : null, calls: counts.get(name) ?? 0 }
    })
    let estimated = 0, unknown = 0
    const keep = []
    for (const t of [...tools].sort((a, b) => Number(b.pinned || b.locked) - Number(a.pinned || a.locked))) {
      // A session override is not a workspace policy: do not freeze it into a shared budget.
      if (t.mode !== 'resident' || (t.reason && t.reason !== 'session')) continue
      if (r.budget && !t.pinned && !t.locked && (t.tokens == null || estimated + t.tokens > r.budget)) t.mode = 'lazy'
      else {
        keep.push(t.name)
        if (t.tokens == null) unknown++
        else estimated += t.tokens
      }
    }
    const skills = new Set(), skillSvc = service(env.ctx, 'skills')
    let skillStatus = defs.has('skill') || (ptc && mounted.has('skill')) ? 'unknown' : 'no-loader'
    if (skillSvc?.list && skillStatus !== 'no-loader') {
      try {
        for (const entry of await skillSvc.list({ scope, signal })) {
          const name = typeof entry === 'string' ? entry : entry.name
          if (validName(name) && skillAllowed(env, { skills: null }, name)) skills.add(name)
        }
        skillStatus = 'listed'
      } catch { /* Do not expose provider diagnostics or private paths. */ }
    }
    return { tools, keep, estimated, unknown, overBudget: !!r.budget && estimated > r.budget, promptTokens: estimate(r.prompt),
      skills: [...skills].sort(), skillStatus, missingSkills: (r.skills || []).filter(n => !skills.has(n)),
      current: agent ? reg.composedPreset(agent.ctx) ?? null : null, sessionId: sid }
  } finally { await lease[Symbol.asyncDispose]() }
}
