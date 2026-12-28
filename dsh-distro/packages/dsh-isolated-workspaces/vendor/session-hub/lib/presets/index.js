


















export const name = 'dsh-session-hub-presets'
export const inject = ['webServer']

import fs from 'node:fs'
import path from 'node:path'

const PREFIX = '/dsh-session-hub-presets'
const MAX_BODY = 64 * 1024










const BUILTIN_NAMES = {
  standard: '标准模式',
  chat: '聊天模式',
  ptc: 'PTC 模式',
  minimal: '极简模式',
  cordis: '创造模式',
}

export function apply(ctx, config = {}) {
  let disposed = false
  const cfg = {
    showPresetName: config.showPresetName !== false,
    allowLiveSwitch: config.allowLiveSwitch !== false,
  }


  const presetRegistry = () => {
    try {
      const direct = ctx.agentPresets
      if (direct && typeof direct.list === 'function') return direct
    } catch {  }
    try {
      const fromGet = ctx.get?.('agentPresets')
      if (fromGet && typeof fromGet.list === 'function') return fromGet
    } catch {  }
    return null
  }

  const agentsService = () => {
    try {
      const fromGet = ctx.get?.('agents')
      if (fromGet && typeof fromGet.get === 'function') return fromGet
    } catch {  }
    try { if (typeof ctx.agents?.get === 'function') return ctx.agents } catch {  }
    return null
  }


  function findAgent(sessionId) {
    if (!sessionId) return null
    const svc = agentsService()
    if (!svc) return null
    const raw = String(sessionId)
    const bare = raw.startsWith('session-') ? raw.slice('session-'.length) : raw
    for (const key of [raw, `session-${bare}`, bare]) {
      try {
        const agent = svc.get(key)
        if (agent && agent.session) return agent
      } catch {  }
    }
    return null
  }


  const locks = new Map()
  function withLock(key, fn) {
    const prev = locks.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    const guard = next.then(() => undefined, () => undefined)
    locks.set(key, guard)
    guard.then(() => { if (locks.get(key) === guard) locks.delete(key) })
    return next
  }

  function blocked(agent) {
    if (disposed) return { ok: false, code: 'disabled', message: '预设切换已停用' }
    if (!agent) return { ok: false, code: 'not-live', message: '请先打开并恢复这个会话' }
    if (!cfg.allowLiveSwitch) return { ok: false, code: 'live-disabled', message: '实时切换已关闭' }
    let boundary
    try { boundary = agentsService()?.turnBoundaryOf?.(agent.session) } catch {  }
    if (boundary?.openTurnStartSeq === undefined) {
      return { ok: false, code: 'unknown-state', message: '无法确认会话空闲，暂不切换' }
    }
    if (boundary.openTurnStartSeq !== null || agent.busy === true || agent.running === true ||
        (agent.status !== undefined && agent.status !== 'idle')) {
      return { ok: false, code: 'busy', message: '这一轮还在进行，请等会话空闲后再切换' }
    }
    return null
  }


  function sendJson(res, code, body) {
    try {
      res.statusCode = code
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(body))
    } catch {  }
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (c) => {
        size += c.length
        if (size > MAX_BODY) { reject(new Error('请求体过大')); req.destroy?.(); return }
        chunks.push(c)
      })
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        if (!text) return resolve({})
        try { resolve(JSON.parse(text)) } catch { reject(new Error('请求体不是 JSON')) }
      })
      req.on('error', reject)
    })
  }

















  async function readColdPreset(sessionId) {
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(sessionId)) return { id: null, source: 'no-session' }

    let header = null
    try {
      const persistence = ctx.get?.('sessionPersistence')
      if (persistence && typeof persistence.stat === 'function') {
        const stored = await persistence.stat(sessionId)
        header = stored?.header ?? null
      }
    } catch { header = null }

    if (header) {
      try {
        const cache = ctx.get?.('sessionProjectionCache')
        if (cache && typeof cache.cachedSnapshot === 'function') {
          const snap = cache.cachedSnapshot(header, ['agentPreset'])
          const value = snap?.values?.agentPreset
          if (typeof value === 'string' && value) return { id: value, source: 'projcache' }
        }
      } catch {  }
    }


    const fromDisk = readPresetFromDisk(sessionId)
    if (fromDisk) return { id: fromDisk, source: 'projcache-file' }





    if (header && typeof header.agentPreset === 'string' && header.agentPreset) {
      return { id: header.agentPreset, source: 'header' }
    }

    return { id: null, source: header ? 'absent' : 'no-header' }
  }





  function readPresetFromDisk(sessionId) {
    try {
      const home = ctx.get?.('dshHomePath')
      if (!home) return null
      const parts = ['storages','session_projcache','sessions',`${sessionId}.json`]
      const file = typeof home === 'function' ? home(...parts) : path.join(home,...parts)
      if (!fs.existsSync(file)) return null
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
      const value = doc?.record?.rows?.agentPreset?.val
      return typeof value === 'string' && value ? value : null
    } catch {
      return null
    }
  }


  async function readState(sessionId) {
    const reg = presetRegistry()
    if (!reg) return { ok: false, code: 'no-service', message: 'agentPresets 服务不可用' }

    let presets = []
    try {
      presets = await reg.list()
    } catch (error) {
      return { ok: false, code: 'list-failed', message: String(error?.message ?? error) }
    }

    const agent = findAgent(sessionId)
    let current = null
    let source = 'live'
    if (agent) {
      try { current = reg.presetForSession(agent.session) } catch { current = null }
      if (!current) {

        try { current = reg.composedPreset?.(agent.ctx) } catch {  }
        if (current) source = 'composed'
      }
      if (!current) {

        const cold = await readColdPreset(sessionId)
        current = cold.id
        source = cold.source
      }
    } else {

      const cold = await readColdPreset(sessionId)
      current = cold.id
      source = cold.source
    }

    const defaultId = (() => { try { return reg.defaultId ?? null } catch { return null } })()
    const reason = blocked(agent)

    return {
      ok: true,
      live: agent !== null,
      current,
      source,
      defaultId,
      canSwitchLive: reason === null,
      switchBlocked: reason?.message ?? null,
      showPresetName: cfg.showPresetName,
      presets: presets.map((row) => ({
        id: row.id,
        name: typeof row.name === 'string' ? row.name : (BUILTIN_NAMES[row.id] ?? null),
        description: typeof row.description === 'string' ? row.description : null,
        broken: row.broken ?? null,
      })),
    }
  }

  function switchPreset(sessionId, presetId) {
    return withLock(sessionId.replace(/^session-/, ''), () => switchLocked(sessionId, presetId))
  }

  async function switchLocked(sessionId, presetId) {
    const reg = presetRegistry()
    if (!reg) return { ok: false, code: 'no-service', message: 'agentPresets 服务不可用' }
    if (!sessionId) return { ok: false, code: 'no-session', message: '缺少 sessionId' }
    if (!presetId) return { ok: false, code: 'no-preset', message: '缺少 presetId' }


    let presets
    try { presets = await reg.list() } catch (error) {
      return { ok: false, code: 'list-failed', message: String(error?.message ?? error) }
    }
    const row = presets.find((row) => row.id === presetId)
    if (!row) {
      return {
        ok: false,
        code: 'unknown-preset',
        message: `未知预设：${presetId}`,
        available: presets.map((row) => row.id),
      }
    }

    if (row.broken) return { ok: false, code: 'broken-preset', message: '该预设激活异常，不能切换' }


    const agent = findAgent(sessionId)
    const reason = blocked(agent)
    if (reason) return reason

    if (typeof agent.runMaintenance === 'function') {
      try {
        return agent.runMaintenance(signal => commitSwitch(reg, agent, sessionId, presetId, signal))
      } catch {
        return { ok: false, code: 'busy', message: '会话有其他任务，稍后再试' }
      }
    }
    return commitSwitch(reg, agent, sessionId, presetId)
  }

  function officiallySelectable(session, recorded) {
    try {
      const snapshot = ctx.get?.('sessionProjections')?.getProjections?.(session, ['agentPresetSelectable'])
      const selectable = snapshot?.values?.agentPresetSelectable
      if (!snapshot?.error && typeof selectable === 'boolean') return selectable
    } catch {  }

    return !recorded || !(agentsService()?.turnBoundaryOf?.(session)?.lastTurn > 0)
  }

  async function commitSwitch(reg, agent, sessionId, presetId, signal) {
    const recorded = reg.presetForSession?.(agent.session)
    if (typeof reg.select === 'function' && officiallySelectable(agent.session, recorded)) {

      const current = await reg.select(agent, presetId)
      if (current !== presetId) return { ok: false, code: 'wrong-preset', message: '官方返回的预设与请求不一致' }
      return { ok: true, mode: 'live', current }
    }
    if (typeof reg.mount !== 'function' && typeof reg.recompose !== 'function') {
      return { ok: false, code: 'no-mount', message: '当前内核没有可用的预设挂载服务' }
    }
    const before = recorded ?? reg.composedPreset?.(agent.ctx) ?? reg.defaultId
    if (!before || typeof agent.session.append !== 'function') {
      return { ok: false, code: 'not-ready', message: '当前会话尚未就绪，暂不切换' }
    }
    if (before === presetId) {
      return { ok: true, mode: 'unchanged', current: before }
    }


    const mount = id => typeof reg.mount === 'function' ? reg.mount(agent.ctx, id) : reg.recompose(agent.ctx, id)
    const preset = await mount(presetId)
    try {
      const late = signal?.aborted ? { ok: false, code: 'aborted', message: '切换已取消' }
        : blocked(findAgent(sessionId) === agent ? agent : null)
      if (late || preset?.id !== presetId) {
        await mount(before)
        return late ?? { ok: false, code: 'wrong-preset', message: '挂载结果与请求不一致，已恢复原预设' }
      }
      try {
        await agent.session.append('agent-preset/selected', { agentPreset: presetId })
      } catch (err) {
        await mount(before)
        throw err
      }
      return { ok: true, mode: 'live', current: presetId, previous: before }
    } finally {
      if (typeof reg.mount === 'function') {
        try { ctx.emit('tools/change') } catch {  }
      }
    }
  }


  const off = ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: async (req, res) => {
        try {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const route = url.pathname.slice(PREFIX.length) || '/'
          const method = (req.method ?? 'GET').toUpperCase()
          if (req.headers?.['sec-fetch-site'] === 'cross-site') return sendJson(res, 403, { ok: false, message: '仅限同源请求' })
          if (method === 'POST' && req.headers && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
            return sendJson(res, 415, { ok: false, message: '请使用 JSON 请求体' })
          }

          if (route === '/state' && method === 'GET') {
            return sendJson(res, 200, await readState(url.searchParams.get('sessionId') ?? ''))
          }

          if (route === '/switch' && method === 'POST') {
            let body
            try { body = await readBody(req) } catch (error) {
              return sendJson(res, 400, { ok: false, message: error.message })
            }
            const result = await switchPreset(String(body?.sessionId ?? ''), String(body?.presetId ?? ''))
            return sendJson(res, result.ok ? 200 : result.code === 'busy' ? 409 : 400, result)
          }

          if (route === '/health' && method === 'GET') {
            return sendJson(res, 200, {
              ok: true,
              presetService: presetRegistry() !== null,
              agentsService: agentsService() !== null,
              config: cfg,
            })
          }

          return sendJson(res, 404, { ok: false, code: 'not-found', message: `未知路由：${route}` })
        } catch (error) {
          return sendJson(res, 500, { ok: false, code: 'exception', message: String(error?.message ?? error) })
        }
      },
    })
  return () => {
    if (disposed) return
    disposed = true
    if (typeof off === 'function') off()
  }
}
