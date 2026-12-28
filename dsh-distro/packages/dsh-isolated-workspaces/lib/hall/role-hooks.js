import { AsyncLocalStorage } from 'node:async_hooks'

// rc.4 emits agent/created serially, with source=startup for both create and fork.
// Unlike side conversations, ordinary forks have isSeeded but *no* parentSession.
// Carry just that request's parent or explicit preset to the serial hook. Never
// infer a parent from the last active session or a matching transcript.
export function installRoleHooks(ctx, applyDefault, inherit) {
  const flow = new AsyncLocalStorage(), undo = [], seen = new WeakSet(), notices = new Map()
  const withoutAuto = fn => flow.run({skip:true},fn)
  let stopped = false
  function attach(ctrl) {
    if (stopped || !ctrl) return
    const commands = ctrl.commands?.fork && ctrl.commands?.create ? ctrl.commands : ctrl
    const cleanup = []
    for (const method of ['fork','create']) {
      const original = commands[method]
      if (typeof original !== 'function') continue
      const own = Object.getOwnPropertyDescriptor(commands,method)
      function observed(request,...rest) {
        const invoke = () => original.call(this,request,...rest)
        if (stopped || flow.getStore()?.skip) return invoke()
        const info = method === 'fork' ? {parent:request?.sessionId} : {agentPreset:request?.agentPreset}
        return flow.run(info,invoke)
      }
      try {
        commands[method] = observed
        cleanup.push(()=>{
          if (commands[method] !== observed) return
          if (own) Object.defineProperty(commands,method,own)
          else delete commands[method]
        })
      } catch { ctx.logger?.warn?.('[roles] 无法读取原生对话创建参数，保留宿主选择') }
    }
    const detach = () => { for (const fn of cleanup.splice(0)) fn() }
    undo.push(detach)
    return detach
  }
  try {
    const ctrl = ctx?.get?.('sessionController')
    if (ctrl) attach(ctrl)
    else if (ctx?.inject) undo.push(ctx.inject(['sessionController'], scoped => attach(scoped.sessionController)))
  } catch { ctx?.logger?.warn?.('[roles] 原生对话控制器未提供创建参数') }
  if (ctx?.on) undo.push(ctx.on('agent/created', async ({agent,source})=>{
    if (stopped || !agent || source !== 'startup' || seen.has(agent)) return
    seen.add(agent)
    const request = flow.getStore(), header = agent.session?.header || {}, id = header.id || agent.session?.id || agent.id
    if (request?.skip || !id || header.origin === 'subagent') return
    try {
      const parent = header.parentSession || request?.parent
      if (parent) await inherit(parent,id)
      else if (!header.isSeeded && !header.origin) await applyDefault(id,{agentPreset:request ? request.agentPreset : header.agentPreset})
      else if (header.isSeeded) ctx.logger?.warn?.('[roles] 未提供分叉来源，未套用默认角色')
    } catch (err) {
      const reason = ['会话忙碌','角色库已变化','未启用角色','请先打开','模型','未知预设','激活异常','模式不可切换'].find(x=>err?.message?.includes(x)) || '角色配置异常'
      const message = `角色绑定未完成（${reason}），请在会话选择器检查配置`
      if (notices.size >= 128) notices.delete(notices.keys().next().value)
      notices.set(id,message)
      ctx.logger?.warn?.('[roles] '+message)
    }
  }))
  return { withoutAuto, getNotice:id=>notices.get(id), dispose() {
    stopped = true
    for (const off of undo.splice(0).reverse()) if (typeof off === 'function') { try { off() } catch {} }
    flow.disable()
  }}
}
