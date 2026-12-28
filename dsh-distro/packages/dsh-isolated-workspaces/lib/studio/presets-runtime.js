import { definitions, gateView, groupOf, modeOf, service, skillAllowed, toolNames, validName } from './presets-policy.js'

/** Keep masks on the concrete Agent scope, never on the whole workspace or its saved L3. */
export function runtime(env, registry, enabled) {
  const states = new Map(), published = new Map(), tracked = new Set(), off = [], counts = new Map()
  const agents = () => service(env.ctx, 'agents')
  const tools = () => service(env.ctx, 'tools')
  const idOf = agent => agent?.session?.header?.id || agent?.session?.id || agent?.id || ''
  const bare = sid => String(sid).replace(/^session-/, '')
  const issue = new Set()
  let changing = false
  function find(sid) {
    if (!sid) return null
    for (const key of [sid, bare(sid), `session-${bare(sid)}`]) {
      const a = agents()?.get?.(key)
      if (a?.ctx) return a
    }
    return [...tracked].find(a => bare(idOf(a)) === bare(sid)) || null
  }
  function active(agent) {
    if (!agent?.ctx || !enabled() || !published.size) return null
    return published.get(registry()?.composedPreset?.(agent.ctx))
  }
  function release(agent) {
    const prev = states.get(agent)
    states.delete(agent); issue.delete(agent)
    prev?.dispose?.()
  }
  function sync(agent) {
    if (changing || !agent?.ctx) return
    changing = true
    try {
      const row = active(agent), prev = states.get(agent)
      if (!row) return release(agent)
      const svc = service(agent.ctx, 'tools'), gate = gateView(env, idOf(agent), agent)
      const loaded = row === prev?.row ? prev.loaded : new Set(), lazy = new Set(), deny = new Set()
      for (const name of toolNames(svc, agent)) {
        if (name === 'run_code') continue
        const m = modeOf(row, name, groupOf(name, gate.mapping))
        if (gate.reason(name) || m === 'off') { deny.add(name); loaded.delete(name) }
        else if (m === 'lazy') {
          lazy.add(name)
          if (!loaded.has(name)) deny.add(name)
        }
      }
      const signature = JSON.stringify([...deny].sort())
      const same = prev?.signature === signature
      const dispose = same ? prev.dispose : deny.size ? svc.restrict({ deny: [...deny] }) : null
      if (deny.size && typeof dispose !== 'function') throw Error('missing restriction disposer')
      states.set(agent, { row, loaded, lazy, deny, dispose, signature, gate })
      if (!same) prev?.dispose?.()
      issue.delete(agent)
    } catch { issue.add(agent) } finally { changing = false }
  }
  function all() {
    const set = new Set(tracked)
    try { for (const a of agents()?.list?.() || []) if (a?.ctx) set.add(a) } catch {}
    return set
  }
  function refresh() { if (!changing) for (const a of all()) sync(a) }
  function stop() {
    changing = true
    try {
      for (const undo of off.splice(0).reverse()) { try { undo() } catch {} }
      for (const a of states.keys()) { try { release(a) } catch {} }
      tracked.clear(); issue.clear()
    } finally { changing = false }
  }
  function start() {
    if (off.length) return
    if (!tools()?.guard || !tools()?.restrict || !env.ctx?.on || !registry()?.composedPreset) throw Error('宿主缺少预设执行门控 / Host lacks tools.guard or tools.restrict')
    function listen(key, fn) { off.push(env.ctx.on(key, fn)) }
    try {
      // Also covers nested calls, registrations owned by an Agent (restrict only masks inherited
      // names), and a tool added after the last sync. This guard never grants an invocation.
      off.push(tools().guard(exec => {
        const agent = exec.agent, row = active(agent)
        if (!row || exec.name === 'run_code') return
        const state = states.get(agent)
        if (issue.has(agent) || state?.row !== row) return '预设门控未就绪 / Preset policy unavailable'
        const name = exec.name, m = modeOf(row, name, groupOf(name, state.gate.mapping))
        if (state.deny.has(name) || state.gate.reason(name) || m === 'off' || (m === 'lazy' && !state.loaded.has(name))) return '该工具在当前预设中未加载 / Tool not loaded'
        if (name === 'skill' && !skillAllowed(env, row, exec.arguments?.name)) return '技能不在本预设允许范围 / Skill excluded'
      }))
      listen('agent/created', e => { const a = e.agent || e; tracked.add(a); sync(a) })
      listen('agent/disposed', e => { const a = e.agent || e; tracked.delete(a); release(a) })
      for (const key of ['tools/change', 'workspace/changed', 'agent-preset/selected']) listen(key, refresh)
      listen('agent/status', e => { if (e.status === 'idle' || e.status === 'running') sync(e.agent) })
      listen('tools/result', e => {
        if (active(e?.agent) && validName(e.name)) counts.set(e.name, 1 + (counts.get(e.name) || 0))
      })
      listen('system-prompt/assemble', async (assembly, context, next) => {
        const out = next ? await next() : assembly
        if (!enabled() || !out) return out
        const a = context?.agent || (context?.scope?.ctx ? context.scope : find(context?.session?.id || context?.session?.header?.id))
        const row = active(a)
        if (!row) return out
        sync(a)
        const state = states.get(a)
        if (!state || issue.has(a)) throw Error('预设门控未就绪 / Preset policy unavailable')
        const waiting = [...state.lazy].filter(n => validName(n) && !state.loaded.has(n))
        const lines = [row.prompt]
        if (row.skills) lines.push(`Preset skill selection (workspace guide exempt): ${row.skills.join(', ') || 'none'}.`)
        if (waiting.length) lines.push(`On-demand: ${waiting.join(', ')}. Load for a later step via workspace_inspect({section:"studio",studioModule:"presets",studioArgs:{action:"load",names:["toolName"]}}).`)
        const text = lines.filter(Boolean).join('\n\n'), name = 'dsh-workspaces:studio-preset'
        if (text && !out.contexts?.some(c => c.name === name)) (out.contexts ??= []).push({ name, text, interpolate: false })
        return out
      })
      refresh()
    } catch (e) { stop(); throw e }
  }
  function load(agent, names) {
    if (!active(agent) || !Array.isArray(names) || !names.length || names.length > 64 || !names.every(validName)) throw Error('请在已选手拼预设的对话中提供工具名 / Active preset and tool names required')
    sync(agent)
    const state = states.get(agent)
    if (issue.has(agent) || !state || names.some(n => !state.lazy.has(n))) throw Error('只能加载当前对话内允许的按需工具 / Not eligible for lazy loading')
    for (const name of names) state.loaded.add(name)
    sync(agent)
    if (issue.has(agent)) throw Error('更新工具门控失败 / Restriction update failed')
    const live = definitions(tools(), agent)
    return { ok: true, requested: names, visible: names.filter(n => live?.has(n)),
      notDirect: names.filter(n => !live?.has(n)), note: '下一步生效，仍受其他门控、PTC 和审批限制 / Other gates, PTC and approvals still apply.' }
  }
  function affected(id) { return [...all()].filter(a => registry()?.composedPreset?.(a.ctx) === id) }
  return { published, counts, find, refresh, start, stop, load, affected, issue }
}
