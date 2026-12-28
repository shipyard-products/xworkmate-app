/**
 * 内置 Agent 预设（对话模式）切换与详情桥接模块（外置优先、内置兜底）。
 *
 * 融合参考 `dsh-agent-preset-swap`：
 * 1. 自动检测空间是否已安装外部 `dsh-agent-preset-swap` 插件：
 *    - 若已安装：空间前端 UI 不再挂载重复的输入框预设按钮（避免双按钮冲突）；
 *    - 若未安装：空间前端自动启用内置预设切换按钮与上拉详情面板；
 *    - 无论是否安装外部插件，空间侧后端引擎与主界面编排工具始终完整可用！
 * 2. 支持全部来源的预设：系统内置预设（standard/ptc/minimal/cordis）、插件注入预设、用户自定义预设；
 * 3. 支持展示每个模式的名称、说明、来源分类、是否默认、异常诊断与插件构成详情（readDocument / compositionInventory）；
 * 4. 支持「已聊过会话」热切换预设：校验 id 在官方花名册且未损坏后，串行加锁重放官方 `mount` + `session.append('agent-preset/selected')` + `emit('tools/change')`；
 * 5. 支持 4 级权威冷读（活 Agent -> sessionProjectionCache -> 磁盘 projcache -> header 兜底）；
 * 6. 支持修改空间「默认模式」（运行态热写 volatile `selectedDefault` + 持久化写入 `cordis.patch.yml`）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { isSpacePluginEnabled } from './session-hub-bridge.js'

/** 外部预设切换器插件包名（检测到已装入空间时跳过内置前端按钮防重复） */
export const EXTERNAL_PRESET_SWAP_PLUGIN = 'dsh-agent-preset-swap'

/**
 * DSH 官方内置预设的默认中文名与兜底说明。
 * 官方 `agentPresets.list()` 对内置预设返回的 `name` / `description` 往往为空（依赖前端 locale 字典），
 * 因此在后端补齐可读名称与说明，用户自定义或插件注入预设自带的 `name`/`description` 始终优先保留。
 */
export const BUILTIN_PRESET_META = Object.freeze({
  standard: {
    name: '标准模式',
    description: 'DeepSeek Harness 默认通用智能体模式，具备完整的文件读写、命令执行、搜索、技能与子代理编排能力。',
  },
  ptc: {
    name: 'PTC 模式',
    description: '面向程序化工具调用（Programmatic Tool Calling）的高效代码批处理与自动化执行模式。',
  },
  minimal: {
    name: '极简模式',
    description: '精简工具与系统提示词开销的轻量对话模式，适合纯讨论、快速问答与低上下文占用场景。',
  },
  cordis: {
    name: '创造模式',
    description: '面向插件与 Cordis 扩展开发、系统深度定制的增强创作模式。',
  },
})

const BUILTIN_IDS = new Set(Object.keys(BUILTIN_PRESET_META))

// rc.4 返回声明或挂载清单。条件表达式不是布尔值，未挂载也不代表已禁用。
function normalizeCompositionRow(row) {
  const id = row?.entryId ?? row?.id ?? null
  const name = row?.moduleName ?? row?.name ?? null
  const state = row?.fiberState ?? row?.state ?? row?.status ?? null
  const enabled = typeof row?.enabled === 'boolean' || row?.enabled === 'conditional'
    ? row.enabled
    : typeof row?.disabled === 'boolean' ? !row.disabled : null
  return {
    id, name, state, disabled: typeof enabled === 'boolean' ? !enabled : null,
    entryId: id, moduleName: name, fiberState: state, enabled,
    condition: typeof row?.condition === 'string' ? row.condition : null,
  }
}

const PRESET_SELECTIONS = Object.freeze(['off', 'builtin', 'external', 'auto'])
/** Optional provider choice from instance policy: off | builtin | external | auto (default, legacy). */
export function normalizePresetSelection(value) {
  return PRESET_SELECTIONS.includes(value) ? value : 'auto'
}

/**
 * 在空间 Host 中安装预设切换与详情桥接器。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {string} [opts.spaceHome] 空间 Home 目录
 * @param {() => object | null} [opts.getSpaceRecord] 读取最新空间配置
 * @param {(presetId: string) => Promise<object> | object} [opts.persistDefaultPreset] 将默认预设持久化写入空间 cordis.patch.yml
 * @param {'off'|'builtin'|'external'|'auto'} [opts.selection] 实例策略的预设提供者选择；缺省 auto 沿用旧行为
 */
export function installPresetSwapBridge(opts) {
  const {
    ctx,
    spaceHome = '',
    getSpaceRecord = null,
    persistDefaultPreset = null,
  } = opts || {}
  const selection = normalizePresetSelection(opts?.selection)

  /** 检测空间是否安装了外部 `dsh-agent-preset-swap` 插件（外置优先，内置兜底） */
  function detectExternalSwapPlugin() {
    try {
      if (spaceHome && fs.existsSync(path.join(spaceHome, 'profiles', 'web', 'package.json'))) {
        return isSpacePluginEnabled(ctx, spaceHome, EXTERNAL_PRESET_SWAP_PLUGIN)
      }
      const rec = getSpaceRecord?.()
      if (Array.isArray(rec?.plugins) && rec.plugins.includes(EXTERNAL_PRESET_SWAP_PLUGIN)) {
        return true
      }
    } catch {}
    return false
  }

  // 'off' never probes anything. 'builtin' ignores the external plugin (overlap
  // is reported as a conflict). 'external' defers to it and refuses to fall back
  // silently; 'auto' keeps the legacy external-first behaviour.
  const externalPresent = selection === 'off' ? false : detectExternalSwapPlugin()
  const externalSwapDetected = selection === 'builtin' || selection === 'off' ? false : externalPresent
  const engineMode = selection === 'off' ? 'off'
    : selection === 'builtin' ? 'builtin-fallback'
    : selection === 'external' ? (externalPresent ? 'external-plugin' : 'external-missing')
    : (externalPresent ? 'external-plugin' : 'builtin-fallback')
  const provider = selection === 'auto' ? (externalPresent ? 'external' : 'builtin') : selection
  const status = selection === 'off' ? 'off'
    : selection === 'external' ? (externalPresent ? 'ready' : 'missing')
    : selection === 'builtin' ? (externalPresent ? 'conflict' : 'ready')
    : 'ready'
  const blocked = selection === 'off' || (selection === 'external' && !externalPresent)
  const unavailable = () => selection === 'off'
    ? { ok: false, code: 'feature-off', error: '预设切换增强已关闭 / Preset swap enhancement is off', status: 'off', provider: 'off', selection, engineMode, externalSwapDetected: false, defaultId: null, presets: [] }
    : { ok: false, code: 'external-missing', error: '已选择外置预设插件，但当前空间未启用 dsh-agent-preset-swap / External preset provider selected but not active in this space', status: 'missing', provider: 'external', selection, engineMode, externalSwapDetected: false, defaultId: null, presets: [] }

  function getPresetRegistry() {
    try {
      const direct = ctx?.agentPresets
      if (direct && typeof direct.list === 'function') return direct
    } catch {}
    try {
      const fromGet = ctx?.get?.('agentPresets')
      if (fromGet && typeof fromGet.list === 'function') return fromGet
    } catch {}
    return null
  }

  function getAgentsService() {
    try {
      const direct = ctx?.agents
      if (direct && typeof direct.get === 'function') return direct
    } catch {}
    try {
      const fromGet = ctx?.get?.('agents')
      if (fromGet && typeof fromGet.get === 'function') return fromGet
    } catch {}
    return null
  }

  /** 按多种 ID 形态查找内存中的活 Agent */
  function findLiveAgent(sessionId) {
    if (!sessionId) return null
    const svc = getAgentsService()
    if (!svc) return null
    const raw = String(sessionId).trim()
    const bare = raw.startsWith('session-') ? raw.slice('session-'.length) : raw
    for (const key of [raw, `session-${bare}`, bare]) {
      try {
        const agent = svc.get(key)
        if (agent && agent.session) return agent
      } catch {}
    }
    return null
  }

  /** 扫描 `<spaceHome>/.agent-presets` 中的自定义预设文件名/目录名，辅助区分 custom vs plugin 来源 */
  function listCustomPresetIdsOnDisk() {
    const ids = new Set()
    const home = spaceHome || (() => { try { return ctx?.get?.('dshHomePath') || '' } catch { return '' } })()
    if (!home) return ids
    const dir = path.join(path.resolve(home), '.agent-presets')
    if (!fs.existsSync(dir)) return ids
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ent.isDirectory()) {
          ids.add(ent.name)
        } else if (ent.isFile() && /\.(ya?ml|json)$/i.test(ent.name)) {
          const base = ent.name.replace(/\.(ya?ml|json)$/i, '')
          if (base && !['presets', 'prompt-stats', 'tavern-state'].includes(base)) ids.add(base)
        }
      }
      const metaJson = path.join(dir, 'presets.json')
      if (fs.existsSync(metaJson)) {
        const parsed = JSON.parse(fs.readFileSync(metaJson, 'utf8'))
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.presets) ? parsed.presets : Object.keys(parsed || {}))
        for (const item of arr) {
          const id = typeof item === 'string' ? item : item?.id
          if (id) ids.add(String(id))
        }
      }
    } catch {}
    return ids
  }

  function classifyPresetSource(id, customIds, rowMeta) {
    if (BUILTIN_IDS.has(id)) return 'builtin'
    if (customIds.has(id)) return 'custom'
    if (rowMeta?.sourceKind) return String(rowMeta.sourceKind)
    return 'plugin'
  }

  /** 每个会话一把串行锁，防止并发热切打架 */
  const sessionLocks = new Map()
  function withSessionLock(key, fn) {
    const prev = sessionLocks.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    const done=()=>{if(sessionLocks.get(key)===tail)sessionLocks.delete(key)}
    const tail=next.then(done,done)
    sessionLocks.set(key,tail)
    return next
  }

  /** 直接从磁盘读取投影缓存文件（第 3 级冷读） */
  function readPresetFromDiskProjCache(sessionId) {
    try {
      const home = spaceHome || ctx?.get?.('dshHomePath')
      if (!home || typeof home!=='string' || !/^[a-z0-9_-]+$/i.test(sessionId)) return null
      const file = path.join(path.resolve(home), 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
      const st=fs.lstatSync(file,{throwIfNoEntry:false})
      if (!st?.isFile() || st.nlink!==1 || st.size>16*1024*1024 || fs.realpathSync.native(file)!==file) return null
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
      const value = doc?.record?.rows?.agentPreset?.val
      return typeof value === 'string' && value ? value : null
    } catch {
      return null
    }
  }

  /**
   * 4 级权威冷读（严格保序，绝不让 header 初值压过后续 selection 事件）：
   * 1. (调用方优先走活 Agent presetForSession)
   * 2. sessionPersistence.stat(id) -> sessionProjectionCache.cachedSnapshot(header, ['agentPreset'])
   * 3. 磁盘 storages/session_projcache/sessions/<id>.json
   * 4. header.agentPreset（仅在前三层都拿不到时兜底）
   */
  async function readColdPreset(sessionId) {
    if (!sessionId) return { id: null, source: 'no-session' }
    let header = null
    try {
      const persistence = ctx?.get?.('sessionPersistence')
      if (persistence && typeof persistence.stat === 'function') {
        const stored = await persistence.stat(sessionId)
        header = stored?.header ?? null
      }
    } catch { header = null }

    if (header) {
      try {
        const cache = ctx?.get?.('sessionProjectionCache')
        if (cache && typeof cache.cachedSnapshot === 'function') {
          const snap = cache.cachedSnapshot(header, ['agentPreset'])
          const value = snap?.values?.agentPreset
          if (typeof value === 'string' && value) return { id: value, source: 'projcache' }
        }
      } catch {}
    }

    const fromDisk = readPresetFromDiskProjCache(sessionId)
    if (fromDisk) return { id: fromDisk, source: 'projcache-file' }

    if (header && typeof header.agentPreset === 'string' && header.agentPreset) {
      return { id: header.agentPreset, source: 'header' }
    }
    return { id: null, source: header ? 'absent' : 'no-header' }
  }

  /**
   * 读取目标空间全部可用预设的丰富元数据（含系统自带、插件注入、用户自定义）。
   */
  async function listPresetsDetailed(detailId = null) {
    if (blocked) return unavailable()
    const reg = getPresetRegistry()
    if (!reg) {
      return {
        ok: false,
        code: 'no-service',
        error: '当前空间 Host 未挂载 agentPresets 服务',
        defaultId: null,
        presets: [],
        selection, provider, status,
        externalSwapDetected,
        engineMode,
      }
    }

    let rawList = []
    try {
      rawList = (await reg.list()) || []
    } catch (err) {
      return {
        ok: false,
        code: 'list-failed',
        error: String(err?.message || err),
        defaultId: null,
        presets: [],
        selection, provider, status,
        externalSwapDetected,
        engineMode,
      }
    }

    const inventoryById = new Map()
    try {
      for (const row of await reg.compositionInventory?.() || []) {
        if (row?.id) inventoryById.set(String(row.id), row)
      }
    } catch {}

    const defaultId = (() => {
      try { return reg.defaultId ?? null } catch { return null }
    })()
    const customIds = listCustomPresetIdsOnDisk()

    const presets = rawList
      .map((row) => {
        const id = String(row?.id || '').trim()
        if (!id) return null
        const builtinMeta = BUILTIN_PRESET_META[id] || null
        const inv = inventoryById.get(id) || null
        const sourceKind = classifyPresetSource(id, customIds, row)
        const name = (typeof row.name === 'string' && row.name.trim())
          ? row.name.trim()
          : (builtinMeta?.name || id)
        const description = (typeof row.description === 'string' && row.description.trim())
          ? row.description.trim()
          : (builtinMeta?.description || '')
        const broken = row.broken || inv?.broken
        const rows = !broken && Array.isArray(inv?.rows) ? inv.rows.map(normalizeCompositionRow) : null
        const names = rows?.map((r) => String(r.name || r.id || '').trim()) || []
        const pluginNames = [...new Set(names.filter(Boolean))]
        return {
          id,
          name,
          description,
          sourceKind,
          isDefault: id === defaultId,
          order: typeof row.order === 'number' ? row.order : null,
          broken: broken ? String(broken) : null,
          pluginCount: rows && names.every(Boolean) ? pluginNames.length : null,
          plugins: pluginNames.slice(0, 40),
          ...(id === detailId ? { compositionRows: rows } : {}),
        }
      })
      .filter(Boolean)

    return {
      ok: true,
      defaultId,
      selection, provider, status,
      externalSwapDetected,
      engineMode,
      presets,
    }
  }

  /**
   * 读取单个预设的完整详情（含说明、来源、全部插件行构成与官方 YAML 文档，供主界面与前端弹窗展示详情）。
   */
  async function getPresetDetail(presetId) {
    const cleanId = String(presetId || '').trim()
    if (!cleanId) return { ok: false, code: 'missing-id', error: '缺少 presetId' }
    // 概览和明细取自同一份快照，避免二次探测时预设已被重挂载。
    const listed = await listPresetsDetailed(cleanId)
    if (!listed.ok) return listed
    const target = listed.presets.find((p) => p.id === cleanId)
    if (!target) {
      return {
        ok: false,
        code: 'unknown-preset',
        error: `未找到预设 "${cleanId}"（可用：${listed.presets.map((p) => p.id).join('、')}）`,
        available: listed.presets.map((p) => p.id),
      }
    }

    const reg = getPresetRegistry()
    let documentText = null
    try {
      const doc = await reg?.readDocument?.(cleanId)
      if (typeof doc === 'string') documentText = doc
      else if (doc && typeof doc.yaml === 'string') documentText = doc.yaml
      else if (doc && typeof doc.document === 'string') documentText = doc.document
      else if (doc && typeof doc.content === 'string') documentText = doc.content
      else if (doc && typeof doc === 'object') documentText = JSON.stringify(doc, null, 2)
    } catch {}

    return {
      ok: true,
      preset: {
        ...target,
        ...(documentText ? { document: documentText } : {}),
      },
      defaultId: listed.defaultId,
      selection, provider, status,
      externalSwapDetected,
      engineMode: listed.engineMode,
    }
  }

  /**
   * 读取指定会话的当前预设状态 + 空间全量预设花名册（兼容冷/热会话）。
   */
  async function readSessionPresetState(sessionId) {
    if (blocked) return unavailable()
    const listed = await listPresetsDetailed()
    if (!listed.ok) return listed
    const reg = getPresetRegistry()
    const sid = String(sessionId || '').trim()
    const agent = sid ? findLiveAgent(sid) : null
    let current = null
    let source = 'live'

    if (agent) {
      try { current = reg.presetForSession?.(agent.session) || null } catch { current = null }
      if (!current) {
        try { current = reg.composedPreset?.(agent.ctx) || null } catch {}
      }
      if (!current) {
        const cold = await readColdPreset(sid)
        current = cold.id
        source = cold.source
      }
    } else if (sid) {
      const cold = await readColdPreset(sid)
      current = cold.id
      source = cold.source
    } else {
      current = listed.defaultId
      source = 'default'
    }

    return {
      ok: true,
      sessionId: sid || null,
      live: agent !== null,
      current,
      source,
      defaultId: listed.defaultId,
      canSwitchLive: Boolean(reg && (typeof reg.mount === 'function' || typeof reg.recompose === 'function' || typeof reg.select === 'function')),
      selection, provider, status,
      externalSwapDetected,
      engineMode: listed.engineMode,
      presets: listed.presets,
    }
  }

  /**
   * 切换指定会话的 Agent 预设（支持全新空白会话与已经聊过的会话热切！）。
   * 严守白名单红线：必须确认 `presetId` 存在于 `reg.list()` 且非 broken，防止写坏会话日志。
   */
  async function switchSessionPreset(sessionId, presetId) {
    if (blocked) return unavailable()
    const reg = getPresetRegistry()
    if (!reg) return { ok: false, code: 'no-service', error: '当前空间 Host 未挂载 agentPresets 服务' }
    const sid = String(sessionId || '').trim()
    const pid = String(presetId || '').trim()
    if (!sid) return { ok: false, code: 'no-session', error: '缺少 sessionId' }
    if (!pid) return { ok: false, code: 'no-preset', error: '缺少 presetId' }

    const listed = await listPresetsDetailed()
    if (!listed.ok) return listed
    const target = listed.presets.find((p) => p.id === pid)
    if (!target) {
      return {
        ok: false,
        code: 'unknown-preset',
        error: `未知预设 "${pid}"（当前空间可用预设：${listed.presets.map((p) => p.id).join('、')}）`,
        available: listed.presets.map((p) => p.id),
      }
    }
    if (target.broken) {
      return {
        ok: false,
        code: 'preset-broken',
        error: `预设 "${pid}" 激活异常，禁止切换以免破坏会话：${target.broken}`,
      }
    }

    let agent = findLiveAgent(sid)
    // 若会话尚未唤醒到内存，尝试通过 sessionController.state() 或 agents.resume() 温和唤醒一次
    if (!agent) {
      try {
        const ctrl = ctx?.get?.('sessionController') || ctx?.sessionController
        if (ctrl && typeof ctrl.state === 'function') {
          await ctrl.state({ sessionId: sid }, new AbortController().signal).catch(() => {})
          agent = findLiveAgent(sid)
        }
      } catch {}
    }
    if (!agent) {
      try {
        const agentsSvc = getAgentsService()
        if (agentsSvc && typeof agentsSvc.resume === 'function') {
          await agentsSvc.resume(sid).catch(() => {})
          agent = findLiveAgent(sid)
        }
      } catch {}
    }
    if (!agent) {
      return {
        ok: false,
        code: 'not-live',
        error: '目标会话当前未在内存中激活（无法热切）；请先发送一条消息或唤醒该会话后再切换。',
      }
    }

    return withSessionLock(sid, async () => {
      if(!findLiveAgent(sid)) return {ok:false,code:'not-live',error:'会话已卸载 / Session unloaded'}
      if(agent.status==='running'||agent.running===true) return {ok:false,code:'busy',error:'请在回合结束后切换预设 / Switch presets after this turn'}
      const before = (() => {
        try { return reg.presetForSession?.(agent.session) || reg.composedPreset?.(agent.ctx) || null } catch { return null }
      })()
      if (before === pid) {
        return { ok: true, mode: 'unchanged', sessionId: sid, current: before, previous: before, preset: target }
      }

      // 优先尝试官方 select()（适用于空白会话）；若已聊过被 agent-preset/locked 拦截，重放官方闸门后两步完成热切！
      if (typeof reg.select === 'function') {
        try {
          const committed = await reg.select(agent, pid)
          return {
            ok: true,
            mode: 'select',
            sessionId: sid,
            current: typeof committed === 'string' ? committed : pid,
            previous: before,
            preset: target,
          }
        } catch (err) {
          const code = err?.code || err?.data?.code || ''
          const msg = String(err?.message || '')
          const isLocked = code === 'agent-preset/locked' || (!code && /already started/i.test(msg))
          if (!isLocked) {
            return { ok: false, code: code || 'select-failed', error: msg || '切换预设失败' }
          }
        }
      }

      // 热切路径（参考 dsh-agent-preset-swap 实证方案：recompose/mount + append 事件 + emit('tools/change')）
      if (typeof reg.recompose === 'function') {
        const preset = await reg.recompose(agent.ctx, pid)
        const committedId = preset?.id || pid
        agent.session.append('agent-preset/selected', { agentPreset: committedId })
        return { ok: true, mode: 'live-swap', sessionId: sid, current: committedId, previous: before, preset: target }
      }
      if (typeof reg.mount === 'function') {
        const preset = await reg.mount(agent.ctx, pid)
        const committedId = preset?.id || pid
        agent.session.append('agent-preset/selected', { agentPreset: committedId })
        try { ctx?.emit?.('tools/change') } catch {}
        return { ok: true, mode: 'live-swap', sessionId: sid, current: committedId, previous: before, preset: target }
      }

      return { ok: false, code: 'no-mount', error: '当前内核 agentPresets 不支持 recompose/mount 热切' }
    })
  }

  /**
   * 切换空间默认模式（同时热更新运行态 volatile `selectedDefault` 并持久化写入空间 `cordis.patch.yml`）。
   */
  async function setSpaceDefaultPreset(presetId) {
    if (blocked) return unavailable()
    const reg = getPresetRegistry()
    if (!reg) return { ok: false, code: 'no-service', error: '当前空间 Host 未挂载 agentPresets 服务' }
    const pid = String(presetId || '').trim()
    if (!pid) return { ok: false, code: 'no-preset', error: '缺少 presetId' }

    const listed = await listPresetsDetailed()
    if (!listed.ok) return listed
    const target = listed.presets.find((p) => p.id === pid)
    if (!target) {
      return {
        ok: false,
        code: 'unknown-preset',
        error: `未知预设 "${pid}"（可用：${listed.presets.map((p) => p.id).join('、')}）`,
        available: listed.presets.map((p) => p.id),
      }
    }
    if (target.broken) {
      return {
        ok: false,
        code: 'preset-broken',
        error: `预设 "${pid}" 激活异常，不能设为默认模式：${target.broken}`,
      }
    }

    const previousDefault = listed.defaultId
    let liveApplied = false
    try {
      if (reg.config?.selectedDefault && typeof reg.config.selectedDefault.set === 'function') {
        reg.config.selectedDefault.set(pid)
        liveApplied = true
      } else if (reg.config && typeof reg.config === 'object') {
        reg.config.default = pid
        liveApplied = true
      }
    } catch {}

    let persisted = false
    let persistError = null
    if (typeof persistDefaultPreset === 'function') {
      try {
        await persistDefaultPreset(pid)
        persisted = true
      } catch (err) {
        persistError = String(err?.message || err)
      }
    }

    return {
      ok: true,
      defaultId: pid,
      previousDefault,
      liveApplied,
      persisted,
      ...(persistError ? { persistError } : {}),
      preset: target,
    }
  }

  return {
    selection,
    provider,
    status,
    engineMode,
    externalSwapDetected,
    externalAlsoDetected: externalPresent,
    unavailable: blocked,
    listPresetsDetailed,
    getPresetDetail,
    readSessionPresetState,
    switchSessionPreset,
    setSpaceDefaultPreset,
    dispose() {
      sessionLocks.clear()
    },
  }
}
