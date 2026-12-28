

























export const name = 'dsh-session-hub-gate'


export const inject = ['tools', 'systemPrompt', 'webServer']

import {
  DESCRIBE_TOOL_NAME,
  isLockedTool,
  UNGROUPED_ID,
  applyGate,
  buildLazyCatalog,
  estimateTokens,
  groupSchemas,
  resolveToolModes,
} from './grouping.js'
import { NEW_SESSION_PREVIEW, StateStore, normalizeSessionId } from './store.js'
import { createOwners } from './owners.js'


const LAZY_CATALOG_SECTION = `${name}:lazy-catalog`








function sessionIdOf(context) {
  const agent = context?.agent ?? context?.scope
  if (agent === undefined || agent === null) return null
  const id = agent.id
  return typeof id === 'string' && id !== '' ? id : null
}






export const apply = (ctx, config) => {
  const cfg = config ?? {}


  const failures = []

  const disposers = []
  let stopping = false

  function attempt(label, fn) {
    try {
      const off = fn()
      if (typeof off === 'function') disposers.push(off)
      return true
    } catch (err) {
      failures.push({ label, message: err && err.message ? err.message : String(err) })
      try {
        ctx.logger?.warn?.(`[${name}] ${label} 失败：${err && err.message ? err.message : err}`)
      } catch {

      }
      return false
    }
  }

  if (typeof cfg.dataDir !== 'string' || !cfg.dataDir.trim()) {
    throw new TypeError(`[${name}] 缺少中枢分配的 dataDir`)
  }
  const paths = { dir: cfg.dataDir, source: 'config.dataDir' }
  const store = new StateStore(paths.dir)


  const enabled = cfg.enabled !== false

  const defaultVisible = cfg.defaultVisible !== false

  const reorderForCache = cfg.reorderForCache === true


  const probes = []
  function probe(tag, data) {
    try {
      probes.push({ at: Date.now(), tag, ...data })
      if (probes.length > 40) probes.shift()
    } catch {

    }
  }


  const lastAssembly = new Map()


  let restrictApi = null

  const lastUse = new Map()



  let lastGlobalSchemas = []
  const lastMountedBySession = new Map()











  const loadedBySession = new Map()


  function loadedOf(sessionId) {
    const norm = normalizeSessionId(sessionId)
    if (norm === null) return new Set()
    return loadedBySession.get(norm) ?? new Set()
  }

  function globalSchemasForUI() {
    const live = snapshotSchemas(undefined)
    if (live.length > 0) lastGlobalSchemas = live
    return live.length > 0 ? live : lastGlobalSchemas
  }

  function allGroupIds(sessionId) {
    const ids = groupOf(panelSchemas(sessionId)).groups.map((g) => g.id)
    store.setAllGroupIds(ids)
    return ids
  }

  function resolveModes(grouped, sessionId) {
    return resolveToolModes(grouped, {
      hiddenGroups: store.hiddenGroupsOf(sessionId, grouped.groups.map((g) => g.id)),
      hiddenTools: store.hiddenToolsOf(sessionId),
      lazyGroups: store.lazyGroupsOf(sessionId),
      lazyTools: store.lazyToolsOf(sessionId),
    })
  }

  function denyOf(modes, sessionId) {
    const loaded = loadedOf(sessionId)
    return new Set([...modes.disabled, ...[...modes.lazy].filter((n) => !loaded.has(n))])
  }





























  const defCache = new Map()
  const scopedCache = new WeakMap()
  const schemaOwner = new WeakMap()
  function activeDefinitions() {
    const definitions = new Set(visibleDefinitions(undefined))
    try {
      for (const agent of ctx.get?.('agents')?.list?.() ?? []) {
        for (const d of visibleDefinitions(agent)) definitions.add(d)
      }
    } catch {  }
    return [...definitions]
  }
  const owners = createOwners(ctx, activeDefinitions())
  if (enabled && ctx.registry) attempt('监听插件工具归属', owners.observe)

  function groupOf(schemas) {
    const packages = new Map()
    for (const schema of schemas) {
      const pkg = schemaOwner.get(schema)
      if (pkg) packages.set(schema.name, pkg)
    }
    return groupSchemas(schemas, store.catalog, packages)
  }

  const PROJECT_EMPTY = Object.freeze({ type: 'object', properties: {} })





  function projectDefinition(definition, fallbackName) {
    const name = typeof definition?.name === 'string' ? definition.name : fallbackName
    if (typeof name !== 'string' || name === '') return null
    const parameters = definition?.parameters
    return {
      name,
      description: typeof definition?.description === 'string' ? definition.description : '',
      parameters: parameters === undefined || parameters === null ? PROJECT_EMPTY : parameters,
    }
  }

  function rememberDefinitions(list, cache = defCache) {
    for (const definition of Array.isArray(list) ? list : []) {
      const projected = projectDefinition(definition)
      if (projected === null) continue
      const pkg = owners.owner(definition)
      if (pkg) schemaOwner.set(projected, pkg)
      cache.set(projected.name, projected)
    }
  }





  function visibleDefinitions(scope) {
    try {
      if (typeof ctx.tools.getAll === 'function') {
        const all = ctx.tools.getAll(scope)
        if (Array.isArray(all)) return all
      }
    } catch (err) {
      probe('getAll-throw', { msg: String(err && err.message ? err.message : err).slice(0, 120) })
    }
    try {
      const visible = ctx.tools.view?.(scope)?.visible
      if (visible && typeof visible.keys === 'function') {
        const out = []
        for (const [name, definition] of visible) out.push({ ...definition, name })
        return out
      }
    } catch {

    }
    return []
  }





  function snapshotSchemas(scope) {
    const current = visibleDefinitions(scope)
    const cache = scope ? scopedCache.get(scope) ?? new Map() : defCache
    if (scope) scopedCache.set(scope, cache)


    if (!scope && current.length > 0) cache.clear()
    rememberDefinitions(snapshotSchemasLegacy(scope), cache)
    rememberDefinitions(current, cache)
    const out = new Map(defCache)
    if (scope) for (const [name, schema] of cache) out.set(name, schema)
    return [...out.values()]
  }

  function panelSchemas(sessionId) {
    const global = globalSchemasForUI()
    const norm = normalizeSessionId(sessionId)
    const agent = norm === null ? null : restrictApi?.findAgent(norm)
    return agent ? snapshotSchemas(agent) : global
  }


  function snapshotSchemasLegacy(scope) {
    try {
      if (typeof ctx.tools.schemas !== 'function') return []
      const all = ctx.tools.schemas(scope)
      return Array.isArray(all) ? all : []
    } catch {
      return []
    }
  }

  function sessionSchemasOf(sessionId) {
    const norm = normalizeSessionId(sessionId)
    try {
      const agent = norm === null ? undefined : restrictApi?.findAgent(norm)
      const known = restrictApi?.knownNames(agent)
      if (known !== null) return known
    } catch {

    }
    return lastMountedBySession.get(norm ?? '__global__') ?? null
  }

























  if (enabled) {
    globalSchemasForUI()
    installRestrictPath()
    installDescribeTool()
    installAssemblePath()
  }



















  function installDescribeTool() {
    return attempt('注册 describe_tool', () => {

      const jsonOutput = (schema) => ({
        schema,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      })

      return ctx.tools.register({
        name: DESCRIBE_TOOL_NAME,
        description:
          '查看「按需」工具的完整参数定义并把它加载到当前工具表。' +
          '按需工具的名字与一句话说明列在系统提示词的「工具目录」段里。' +
          '传 name（单个）或 names（批量）。加载后**下一步**即可直接调用它。',






        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '要查看的工具名' },
            names: { type: 'array', items: { type: 'string' }, description: '批量查看多个工具名' },
          },
          required: [],
          additionalProperties: false,
        },
        output: jsonOutput({ type: 'object', additionalProperties: true }),
        execute: async (args, exec) => {
          if (stopping) return { ok: false, loaded: [], error: '门控已停用' }

          const sessionId = exec?.agent?.id ?? null
          const norm = normalizeSessionId(sessionId)

          const asked = []
          if (typeof args?.name === 'string' && args.name !== '') asked.push(args.name)
          if (Array.isArray(args?.names)) for (const n of args.names) if (typeof n === 'string' && n !== '') asked.push(n)
          const wanted = [...new Set(asked)]

          if (wanted.length === 0) {
            return { ok: false, error: '需要 name 或 names', hint: '目录在系统提示词的「工具目录」段' }
          }

          const agent = exec?.agent


          const live = snapshotSchemas(agent)
          const known = restrictApi?.knownNames(agent) ?? new Set(live.map((s) => s.name))
          const byName = new Map(live.map((s) => [s.name, s]))
          const modes = resolveModes(groupOf(live), norm)
          const found = []
          const missing = []
          for (const n of wanted) {
            const s = byName.get(n)
            if (!s || !known.has(n) || !modes.lazy.has(n)) missing.push(n)
            else found.push({ name: s.name, description: s.description, parameters: s.parameters })
          }

          if (norm !== null && found.length > 0) {
            const previous = loadedOf(norm)
            loadedBySession.set(norm, new Set([...previous, ...found.map((f) => f.name)]))
            const r = restrictApi.syncAgent(agent)
            if (!r.ok) {
              loadedBySession.set(norm, previous)
              return { ok: false, loaded: [], error: '加载未生效，可稍后重试。' }
            }

            const stillVisible = restrictApi?.visibleDefinitions?.(agent) ?? []
            const visibleSet = new Set(stillVisible.map((d) => d.name))
            if (typeof ctx.tools.getAll === 'function' || typeof ctx.tools.view === 'function') {
              const requested = found.length
              for (let i = found.length - 1; i >= 0; i -= 1) {
                if (!visibleSet.has(found[i].name)) {
                  const [{ name }] = found.splice(i, 1)
                  missing.push(name)
                  loadedBySession.get(norm).delete(name)
                }
              }
              if (found.length < requested) restrictApi.syncAgent(agent)
            }
            probe('describe-unlock', { sessionId: norm, unlocked: found.map((f) => f.name) })
          }

          return {
            ok: found.length > 0,
            loaded: found.map((f) => f.name),
            ...(missing.length > 0 ? { notFound: missing } : {}),
            note:
              found.length > 0
                ? '已加载，下一步即可直接调用（按上面 parameters 传参）。'
                : '这些名字不在当前工具表里，检查拼写或看系统提示词的「工具目录」段。',
            tools: found,
          }
        },
      })
    })
  }


  function installRestrictPath() {
    const installed = new Map()
    const tracked = new Map()
    const lastRegistry = new WeakMap()
    let changing = 0

    function agentsService() {
      try { return ctx.get?.('agents') ?? ctx.agents } catch { return undefined }
    }

    function findAgent(norm) {
      const service = agentsService()
      return service?.get?.(norm) ?? service?.get?.(`session-${norm}`) ?? tracked.get(norm)
    }







    function restrictableNames(agent) {
      const set = new Set()
      if (!agent?.ctx?.tools) return set
      try {
        const names = agent.ctx.tools.names?.(agent)
        if (names?.restrictable && typeof names.restrictable.has === 'function') {
          for (const name of names.restrictable) set.add(name)
          return set
        }
      } catch {

      }
      try {
        const known = agent.ctx.tools.view?.(agent)?.restrictableNames
        if (known && typeof known.has === 'function') for (const name of known) set.add(name)
      } catch {

      }
      return set
    }


    function knownNames(agent) {
      if (!agent?.ctx?.tools) return null
      try {
        const names = agent.ctx.tools.names?.(agent)
        if (names?.known && typeof names.known.has === 'function') return new Set(names.known)
      } catch {

      }
      try {
        const known = agent.ctx.tools.view?.(agent)?.knownNames
        if (known && typeof known.has === 'function') return new Set(known)
      } catch {

      }
      return null
    }


    function visibleNames(agent) {
      try {
        const visible = agent?.ctx?.tools?.visible?.(agent)
        if (visible && typeof visible.size === 'number') return visible.size
      } catch {

      }
      try {
        const visible = agent?.ctx?.tools?.view?.(agent)?.visible
        if (visible && typeof visible.size === 'number') return visible.size
      } catch {

      }
      return null
    }

    function release(agent) {
      const rec = installed.get(agent)
      if (!rec) return
      installed.delete(agent)
      changing += 1
      try { rec.dispose() } catch (err) {

        try { ctx.logger?.warn?.(`[${name}] 释放门控失败：${err?.message ?? err}`) } catch {}
      } finally { changing -= 1 }
    }

    function syncAgent(agent, registrationOnly = false) {
      if (stopping) return { ok: false, reason: 'plugin-unloading' }
      if (!agent?.ctx?.tools?.restrict) return { ok: false, reason: agent ? 'no-agent-ctx' : 'agent-not-live' }
      const norm = normalizeSessionId(agent.id)
      if (norm === null) return { ok: false, reason: 'no-session' }
      try {


        const known = knownNames(agent)
        if (known === null) return { ok: false, reason: 'no-tool-registry' }
        const cache = scopedCache.get(agent)
        if (cache) for (const n of cache.keys()) if (!known.has(n)) cache.delete(n)
        const byName = new Map(snapshotSchemas(agent).map(s => [s.name, s]))
        const names = [...known]
        const registryKey = names.map(n => n + '\u0001' + (schemaOwner.get(byName.get(n)) ?? '')).sort().join('\u0000')
        if (registrationOnly && lastRegistry.get(agent) === registryKey) return { ok: true, reason: 'same-registry' }
        const grouped = groupOf(names.map(name => byName.get(name) ?? { name }))
        const modes = resolveModes(grouped, norm)
        const loaded = loadedBySession.get(norm)
        if (loaded) for (const n of loaded) if (!modes.lazy.has(n)) loaded.delete(n)
        let deny = denyOf(modes, norm)


        if (typeof agent.ctx.tools.names !== 'function') {
          const restrictable = restrictableNames(agent)
          deny = new Set([...deny].filter((n) => restrictable.has(n)))
        }
        const prev = installed.get(agent)


        if (prev && [...deny].every((n) => prev.deny.has(n)) &&
            [...prev.deny].every((n) => !known.has(n) || deny.has(n))) {
          lastRegistry.set(agent, registryKey)
          return { ok: true, reason: 'unchanged', count: deny.size }
        }
        if (deny.size === 0) {
          release(agent)
          lastRegistry.set(agent, registryKey)
          return { ok: true, reason: 'nothing-to-hide', count: 0 }
        }
        changing += 1
        try {


          const dispose = agent.ctx.tools.restrict({ deny: [...deny].sort() })
          installed.set(agent, { dispose, deny, at: Date.now() })
          prev?.dispose()
        } finally { changing -= 1 }
        lastRegistry.set(agent, registryKey)
        return { ok: true, reason: 'restricted', count: deny.size }
      } catch (err) {
        lastRegistry.delete(agent)
        probe('restrict-error', { sessionId: norm, error: String(err?.message ?? err) })
        return { ok: false, reason: String(err?.message ?? err) }
      }
    }

    function syncAll(registrationOnly = false) {
      const active = new Set([...tracked.values(), ...(agentsService()?.list?.() ?? [])])
      for (const agent of active) syncAgent(agent, registrationOnly)
    }

    function sync(sessionId) {
      const norm = normalizeSessionId(sessionId)
      if (norm === null) { syncAll(); return { ok: true, reason: 'inherited-settings-refreshed' } }
      return syncAgent(findAgent(norm))
    }

    attempt('注册会话创建门控', () => ctx.on('agent/created', ({ agent }) => {
      const norm = normalizeSessionId(agent?.id)
      if (norm === null) return
      const previous = tracked.get(norm)
      if (previous && previous !== agent) {
        release(previous)
        loadedBySession.delete(norm)
      }
      tracked.set(norm, agent)
      const result = syncAgent(agent)
      probe('agent/created', { sessionId: norm, ...result })
    }))
    attempt('清理会话门控', () => ctx.on('agent/disposed', ({ agent }) => {
      release(agent)
      const norm = normalizeSessionId(agent?.id)
      if (tracked.get(norm) === agent) tracked.delete(norm)
      const replacement = tracked.get(norm)
      if (!replacement) {
        lastMountedBySession.delete(norm)
        loadedBySession.delete(norm)
      }
    }))
    attempt('监听工具注册变更', () => ctx.on('tools/change', () => {


      if (!stopping && changing === 0) {
        globalSchemasForUI()
        syncAll(true)
      }
    }))
    if (ctx.registry) attempt('核对插件工具归属', () => ctx.on('internal/status', fiber => {
      try {
        if (!stopping && owners.activated(fiber, activeDefinitions)) {
          globalSchemasForUI()
          syncAll(true)
        }
      } catch {  }
    }))

    attempt('同步现有会话门控', () => syncAll())
    disposers.push(() => {
      for (const agent of installed.keys()) release(agent)
      tracked.clear()
      loadedBySession.clear()
    })
    restrictApi = {
      sync, syncAgent, syncAll, restrictableNames, knownNames, visibleNames, findAgent,
      visibleDefinitions,
      detail: () => [...installed.entries()].map(([a, r]) => ({ sessionId: normalizeSessionId(a.id), count: r.deny.size, at: r.at })),
    }
  }



  function installAssemblePath() {
    return attempt('注册装配拦截', () => ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const out = await next()
      if (stopping) return out
      try {
        const sessionId = sessionIdOf(context)
        const mapKey = normalizeSessionId(sessionId) ?? '__global__'
        const subject = context?.agent ?? context?.scope
        const agent = subject?.ctx ? subject : restrictApi.findAgent(mapKey)


        if (agent) restrictApi.syncAgent(agent, true)
        const oldTools = Array.isArray(out?.tools) ? out.tools : null
        const live = snapshotSchemas(agent ?? undefined)
        if (!agent && live.length > 0) lastGlobalSchemas = live
        const mounted = agent ? restrictApi.knownNames(agent) : null


        const mountedOrOld = mounted ?? (oldTools ? new Set(oldTools.map((s) => s.name)) : null)
        if (mountedOrOld) lastMountedBySession.set(mapKey, mountedOrOld)
        const candidates = live.length > 0 ? live : (oldTools ?? [])
        const byName = new Map(candidates.map((s) => [s.name, s]))

        const schemas = mountedOrOld
          ? [...mountedOrOld].map((n) => byName.get(n) ?? { name: n })
          : candidates
        const grouped = groupOf(schemas)
        const groupIds = grouped.groups.map((g) => g.id)
        const hiddenGroups = store.hiddenGroupsOf(sessionId, groupIds)
        const hiddenToolNames = store.hiddenToolsOf(sessionId)
        const lazyGroups = store.lazyGroupsOf(sessionId)
        const modes = resolveModes(grouped, sessionId)
        const deny = denyOf(modes, sessionId)
        const visibleCount = (agent ? restrictApi.visibleNames(agent) : null) ?? schemas.filter((s) => !deny.has(s.name)).length
        lastAssembly.set(mapKey, {
          at: Date.now(), sessionId, totalTools: schemas.length, visibleTools: visibleCount,
          hiddenTools: modes.disabled.size, totalBytes: grouped.groups.reduce((sum, g) => sum + g.bytes, 0),
          hiddenGroupIds: [...hiddenGroups], hiddenToolNames: [...hiddenToolNames],
          lazyGroupIds: [...lazyGroups], lazyToolNames: [...modes.lazy],
          loadedToolNames: [...loadedOf(sessionId)].filter((n) => modes.lazy.has(n)),
          groups: grouped.groups.map((g) => ({
            id: g.id, kind: g.kind, label: g.label, toolCount: g.toolNames.length, bytes: g.bytes,
            tokens: estimateTokens(g.bytes), hidden: hiddenGroups.has(g.id), locked: g.kind === 'ungrouped',
            hiddenToolCount: g.toolNames.filter((n) => hiddenToolNames.has(n)).length,
            mountedCount: mounted ? g.toolNames.filter((n) => mounted.has(n)).length : g.toolNames.length, lazyToolCount: g.toolNames.filter((n) => modes.lazy.has(n)).length,
            lazy: lazyGroups.has(g.id),
          })),
        })
        const catalog = buildLazyCatalog(grouped, modes.lazy)
        const result = catalog === '' ? out : {
          ...out, sections: [
            ...(out?.sections ?? []).filter((section) => section?.name !== LAZY_CATALOG_SECTION),
            { name: LAZY_CATALOG_SECTION, text: catalog, interpolate: false },
          ],
        }
        if (oldTools === null || (deny.size === 0 && !reorderForCache)) return result
        return { ...result, tools: applyGate(oldTools, deny, reorderForCache ? buildReorderPlan(grouped, hiddenGroups) : null) }
      } catch (err) {
        probe('assemble-error', { sessionId: sessionIdOf(context), error: String(err?.message ?? err) })
        return out
      }
    }, { prepend: true }))
  }







  function buildReorderPlan(grouped, hiddenGroups) {
    const weightByGroupId = new Map()
    for (const g of grouped.groups) {

      const base = g.kind === 'ungrouped' ? 0 : g.kind === 'mcp' ? 10 : 20
      weightByGroupId.set(g.id, hiddenGroups.has(g.id) ? 100 : base)
    }
    return {
      weightOf(toolName) {
        const gid = grouped.byToolName.get(toolName)
        return gid === undefined ? 50 : (weightByGroupId.get(gid) ?? 50)
      },
    }
  }





  attempt('注册使用时间观察', () => {
    return ctx.on('tools/result', (exec) => {
      try {
        const toolName = exec?.name
        if (typeof toolName !== 'string') return
        lastUse.set(toolName, Date.now())
      } catch {

      }
    })
  })












  function syncResult(sessionId) {
    if (restrictApi === null) return { ok: false, reason: 'restrict-path-disabled' }
    try {
      return restrictApi.sync(sessionId)
    } catch (err) {
      return { ok: false, reason: String(err && err.message ? err.message : err) }
    }
  }

  attempt('注册 HTTP 路由', () => {
    return ctx.webServer.register({
      kind: 'prefix',
      path: `/${name}`,
      handler: async (req, res) => {
        try {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const route = url.pathname.slice(`/${name}`.length) || '/'


          const json = (status, body) => {
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(body))
          }


          if (req.headers?.['sec-fetch-site'] === 'cross-site') return json(403, {error:'仅限同源请求'})
          if (req.method === 'POST' && req.headers && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
            return json(415, {error:'请使用 JSON 请求体'})
          }
          const body = req.method === 'POST' ? await readJsonBody(req) : undefined
          if (stopping) return json(410, { error: '门控已停用' })
          if (req.method === 'POST' && (!body || typeof body !== 'object' || Array.isArray(body))) {
            return json(400, { error: 'invalid json body' })
          }

          if (route === '/health') {
            json(200, {
              ok: failures.length === 0 && store.failures.length === 0,
              name,
              enabled,
              defaultVisible,
              reorderForCache,
              dataDir: paths.dir,
              dataDirSource: paths.source,
              ...store.health(),
              failures: [...failures, ...store.failures],
            })
            return
          }

          if (route === '/groups') {
            const requestedId = url.searchParams.get('sessionId') ?? ''
            const preview = normalizeSessionId(requestedId) === null && url.searchParams.get('preview') === '1'
            const sessionId = preview ? NEW_SESSION_PREVIEW : requestedId

            const effectiveSchemas = panelSchemas(sessionId)
            const sessionSet = sessionSchemasOf(sessionId)
            const grouped = groupOf(effectiveSchemas)
            const hidden = store.hiddenGroupsOf(sessionId, grouped.groups.map((g) => g.id))
            const hiddenTools = store.hiddenToolsOf(sessionId)

            const lazyGroups = store.lazyGroupsOf(sessionId)
            const lazyToolsCfg = store.lazyToolsOf(sessionId)
            const modes = resolveToolModes(grouped, {
              hiddenGroups: hidden,
              hiddenTools,
              lazyGroups,
              lazyTools: lazyToolsCfg,
            })
            const loadedSet = loadedOf(sessionId)


            const inSession = (name) => sessionSet === null || sessionSet.has(name)

            json(200, {
              sessionId: requestedId || null,

              sessionKnown: sessionSet !== null,
              allowedGroups: store.allowedGroupsOf(sessionId, grouped.groups.map(g => g.id)),
              hiddenGroups: [...hidden],
              hiddenTools: [...hiddenTools],
              lazyGroups: [...lazyGroups],
              lazyTools: [...lazyToolsCfg],



              source: (() => {
                const e = store.entryOf(sessionId)
                if (e.source === 'session') return 'session'
                if (e.source === 'default-template') return 'default-template'
                return 'global'
              })(),
              sourceTemplate: (() => {
                const e = store.entryOf(sessionId)
                return e.source === 'default-template' ? e.templateName : null
              })(),
              totalTools: effectiveSchemas.length,
              totalBytes: grouped.groups.reduce((s, g) => s + g.bytes, 0),
              groups: grouped.groups.map((g) => {
                const mounted = g.toolNames.filter(inSession)
                return {
                  id: g.id,
                  kind: g.kind,
                  label: g.label,
                  toolNames: g.toolNames,
                  toolCount: g.toolNames.length,

                  mountedCount: mounted.length,
                  bytes: g.bytes,
                  tokens: estimateTokens(g.bytes),
                  hidden: hidden.has(g.id),

                  lazy: lazyGroups.has(g.id),
                  locked: g.kind === 'ungrouped',





                  tools: g.tools.map((t) => ({
                    name: t.name,
                    description:
                      typeof t.description === 'string' && t.description !== ''
                        ? t.description.length > 110
                          ? t.description.slice(0, 110) + '…'
                          : t.description
                        : '',
                    bytes: t.bytes,
                    tokens: t.tokens,
                    paramCount: t.paramCount,
                    hidden: hiddenTools.has(t.name),

                    lazy: lazyToolsCfg.has(t.name) && !hiddenTools.has(t.name),

                    loaded: modes.lazy.has(t.name) && loadedSet.has(t.name),
                    mounted: inSession(t.name),
                    locked: isLockedTool(t.name),
                    lastUsedAt: lastUse.get(t.name) ?? null,
                  })),
                  hiddenToolCount: g.toolNames.filter((t) => hiddenTools.has(t.name)).length,
                  lazyToolCount: g.toolNames.filter((t) => modes.lazy.has(t)).length,
                  lastUsedAt: g.toolNames.reduce((max, t) => Math.max(max, lastUse.get(t) ?? 0), 0) || null,
                }
              }),

              modeSummary: {
                resident: modes.resident.size,
                lazy: modes.lazy.size,
                disabled: modes.disabled.size,
                deny: modes.deny.size,
              },
              lastAssembly: lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__') ?? null,
            })
            return
          }


          if (route === '/tool') {
            const toolName = url.searchParams.get('name') ?? ''
            const sessionId = url.searchParams.get('sessionId') ?? ''
            if (toolName === '') {
              json(400, { error: 'missing name' })
              return
            }
            const found = panelSchemas(sessionId).find((s) => s?.name === toolName)
            if (found === undefined) {
              json(404, { error: 'tool not found', name: toolName })
              return
            }
            json(200, {
              name: toolName,

              mounted: sessionSchemasOf(sessionId)?.has(toolName) ?? true,

              schema: found,
              bytes: (() => {
                try {
                  return Buffer.byteLength(JSON.stringify(found), 'utf8')
                } catch {
                  return 0
                }
              })(),
            })
            return
          }

          if (route === '/toggle' && req.method === 'POST') {
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
            const groupId = typeof body?.groupId === 'string' ? body.groupId : ''
            const toolName = typeof body?.toolName === 'string' ? body.toolName : ''
            const nextHidden = body?.hidden === true
            allGroupIds(sessionId)

            const snap = lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__')


            if (toolName !== '') {
              if (isLockedTool(toolName)) {
                json(400, { error: `${toolName} 是调用入口，不可隐藏` })
                return
              }
              const curTools = store.hiddenToolsOf(sessionId)
              if (nextHidden) curTools.add(toolName)
              else curTools.delete(toolName)

              const saved = store.setHidden(sessionId, {
                groups: [...store.hiddenGroupsOf(sessionId)],
                tools: [...curTools],
              })
              store.recordSwitch({
                sessionId: sessionId || null,
                scope: 'tool',
                toolName,
                hidden: nextHidden,
                beforeVisibleTools: snap?.visibleTools ?? null,
                beforeTotalBytes: snap?.totalBytes ?? null,
              })
              json(200, { ok: true, sessionId: sessionId || null, ...saved, restrict: syncResult(sessionId) })
              return
            }


            if (groupId === '') {
              json(400, { error: 'missing groupId or toolName' })
              return
            }
            if (groupId === UNGROUPED_ID) {
              json(400, { error: '未归类组不可隐藏（防止新工具静默消失）' })
              return
            }

            const current = store.hiddenGroupsOf(sessionId)
            if (nextHidden) current.add(groupId)
            else current.delete(groupId)

            const saved = store.setHidden(sessionId, {
              groups: [...current],
              tools: [...store.hiddenToolsOf(sessionId)],
            })


            store.recordSwitch({
              sessionId: sessionId || null,
              scope: 'group',
              groupId,
              hidden: nextHidden,

              beforeVisibleTools: snap?.visibleTools ?? null,
              beforeTotalBytes: snap?.totalBytes ?? null,
            })

            json(200, { ok: true, sessionId: sessionId || null, ...saved, restrict: syncResult(sessionId) })
            return
          }











          if (route === '/templates' && req.method === 'GET') {
            const allGroups = allGroupIds(url.searchParams.get('sessionId'))
            const def = store.defaultTemplateOf()
            json(200, {
              ok: true,
              templates: store.listTemplates(),

              defaultId: def === null ? null : def.id,

              migrated: [],
              allGroups,
            })
            return
          }

          if (route === '/templates' && req.method === 'POST') {


            const r = store.saveTemplate({
              id: body?.id,
              name: body?.name,
              groups: body?.groups,
              hidden: body?.hidden,
              hiddenTools: body?.hiddenTools,
              allGroups: allGroupIds(),
              lazy: body?.lazy,
              lazyTools: body?.lazyTools,
            })
            if (!r.ok) {
              json(400, { error: r.error })
              return
            }
            if (r.template.id === store.defaultTemplateOf()?.id) restrictApi?.syncAll()
            json(200, { ok: true, template: r.template, templates: store.listTemplates() })
            return
          }










          if (route === '/templates/overwrite' && req.method === 'POST') {
            const id = typeof body?.id === 'string' ? body.id : ''
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
            const tpl = store.getTemplate(id)
            if (tpl === null) {
              json(404, { error: '模板不存在' })
              return
            }
            const norm = normalizeSessionId(sessionId)
            if (norm === null) {
              json(400, { error: '缺少 sessionId' })
              return
            }
            const all = allGroupIds(norm)
            const cur = store.entryOf(norm)


            const r = store.saveTemplate({
              id,
              name: tpl.name,
              groups: store.allowedGroupsOf(norm) ?? all.filter((g) => !store.hiddenGroupsOf(norm).has(g)),
              hiddenTools: [...store.hiddenToolsOf(norm)],
              lazy: [...store.lazyGroupsOf(norm)],
              lazyTools: [...store.lazyToolsOf(norm)],
            })
            if (!r.ok) {
              json(400, { error: r.error })
              return
            }
            if (r.template.id === store.defaultTemplateOf()?.id) restrictApi?.syncAll()
            json(200, {
              ok: true,
              template: r.template,
              templates: store.listTemplates(),

              from: cur.source,
            })
            return
          }


          if (route === '/templates/default' && req.method === 'POST') {
            const r = store.setDefaultTemplate(body?.id ?? null)
            if (!r.ok) {
              json(400, { error: r.error })
              return
            }
            restrictApi?.syncAll()
            const def = store.defaultTemplateOf()
            json(200, {
              ok: true,
              defaultId: r.defaultId,
              defaultName: def === null ? null : def.name,
              templates: store.listTemplates(),
            })
            return
          }

          if (route === '/templates/delete' && req.method === 'POST') {
            const wasDefault = body?.id === store.defaultTemplateOf()?.id
            const r = store.deleteTemplate(body?.id)
            if (!r.ok) {
              json(400, { error: r.error })
              return
            }
            if (wasDefault) restrictApi?.syncAll()
            json(200, { ok: true, templates: store.listTemplates() })
            return
          }

          if (route === '/templates/apply' && req.method === 'POST') {
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
            const tpl = store.getTemplate(body?.id)
            if (tpl === null) {
              json(404, { error: '模板不存在' })
              return
            }
            const snap = lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__')


            const saved = store.applyTemplate(sessionId, tpl.id, allGroupIds(sessionId))
            if (saved === null) {
              json(404, { error: '模板不存在' })
              return
            }
            store.recordSwitch({
              sessionId: sessionId || null,
              scope: 'template',
              templateId: tpl.id,
              templateName: tpl.name,
              hiddenGroupCount: saved.hidden.length,
              hiddenToolCount: saved.hiddenTools.length,
              lazyGroupCount: saved.lazy.length,
              lazyToolCount: saved.lazyTools.length,
              beforeVisibleTools: snap?.visibleTools ?? null,
              beforeTotalBytes: snap?.totalBytes ?? null,
            })
            json(200, { ok: true, sessionId: sessionId || null, applied: tpl.id, ...saved, restrict: syncResult(sessionId) })
            return
          }












          if (route === '/save' && req.method === 'POST') {
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
            const groups = Array.isArray(body.hiddenGroups) ? body.hiddenGroups : []
            const tools = Array.isArray(body.hiddenTools) ? body.hiddenTools : []

            const lazyGroups = Array.isArray(body.lazyGroups)
              ? body.lazyGroups
              : [...store.lazyGroupsOf(sessionId)]
            const lazyTools = Array.isArray(body.lazyTools)
              ? body.lazyTools
              : [...store.lazyToolsOf(sessionId)]


            if (groups.includes(UNGROUPED_ID)) {
              json(400, { error: '未归类组不可隐藏（防止新工具静默消失）' })
              return
            }

            if (lazyGroups.includes(UNGROUPED_ID)) {
              json(400, { error: '未归类组不可设为按需（防止新工具静默消失）' })
              return
            }

            if (tools.some(isLockedTool) || lazyTools.some(isLockedTool)) {
              json(400, { error: 'run_code 和 describe_tool 是调用入口，不可隐藏/按需' })
              return
            }

            const snap = lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__')
            allGroupIds(sessionId)
            const saved = store.setModes(sessionId, {
              groups, tools, lazyGroups, lazyTools,
              allowedGroups: body.allowedGroups, knownGroupIds: body.knownGroupIds, legacy: body.legacy === true,
            })


            store.recordSwitch({
              sessionId: sessionId || null,
              scope: 'save',
              hiddenGroupCount: saved.hidden.length,
              hiddenToolCount: saved.hiddenTools.length,
              lazyGroupCount: saved.lazy.length,
              lazyToolCount: saved.lazyTools.length,
              beforeVisibleTools: snap?.visibleTools ?? null,
              beforeTotalBytes: snap?.totalBytes ?? null,
            })

            json(200, { ok: true, sessionId: sessionId || null, ...saved, restrict: syncResult(sessionId) })
            return
          }

          if (route === '/debug') {
            json(200, {
              probes: [...probes],
              trackedSessions: [...lastAssembly.keys()],
              schemasKeys: [...lastMountedBySession.keys()],
              restrict: restrictApi === null ? null : restrictApi.detail(),
            })
            return
          }

          if (route === '/stats') {            const sessionId = url.searchParams.get('sessionId') ?? ''
            const snap = lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__') ?? null
            json(200, {
              sessionId: sessionId || null,
              lastAssembly: snap,
              note: snap === null
                ? '本会话尚未发生过一次装配。发一条消息后就有了。'
                : null,
            })
            return
          }

          json(404, { error: 'not found', route })
        } catch (err) {
          try {
            res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ error: err && err.message ? err.message : String(err) }))
          } catch {

          }
        }
      },
    })
  })


  try {
    const summary = failures.length ? `，${failures.length} 项失败` : ''
    ctx.logger?.info?.(`[${name}] 已加载${summary}；门控=${enabled ? '开' : '关'}；数据目录 = ${paths.dir}（${paths.source}）`)
  } catch {

  }


  return () => {
    if (stopping) return
    stopping = true
    for (const off of disposers.splice(0).reverse()) {
      try {
        off()
      } catch {

      }
    }
  }
}


function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    const MAX = 64 * 1024
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX) {
        req.destroy()
        resolve(null)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text === '' ? null : JSON.parse(text))
      } catch {
        resolve(null)
      }
    })
    req.on('error', () => resolve(null))
  })
}
