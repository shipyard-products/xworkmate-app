/**
 * 工具三层门控双轨融合模块（L1 全局接入 -> L2 空间白名单 -> L3 对话选择）。
 *
 * 严格落实 Q18/Q23–Q25/Q59/Q61 与 P0-04 源码实锤：
 * 1. 生效公式：deny(session) = L3.deny ∪ (allGroups − space.allowedGroups)；
 * 2. 两道闸独立（插件加载闸 vs 工具可见闸），允许「插件已加载但工具组被禁」的合法中间态；
 * 3. 外置优先、内置兜底（Q61）：
 *    - 因为内核 ToolLayer.admits() 对多个 restrict() 取交集，L2 空间天花板永远由本模块直接通过
 *      `agent.ctx.tools.restrict({ deny })` 强制硬拒，与外置 `dsh-int-tool-visibility-gate` 无缝叠加；
 *    - 未检测到外置门控插件时，自动启用本模块内置 L3 对话级状态管理（并读取 `vendor/tool-gate` 分组规范）；
 * 4. P0-04 精确时序防崩：
 *    - 切换 restrict 采用「先装新、再拆旧」实现零空隙原子替换；
 *    - 当 `agent.status === 'running'` 且本次变更包含收紧（新增 deny）时，绝不打断当步流式 tool-call，
 *      而是排队到 `session/event` 的 `step/end` 或 `agent/status === 'idle'` 时立即刷新！
 * 5. 分层模板联动（Q59）：支持只读读取主 home 已有工具门控插件的 `templates.json` 作为新空间 L2 初值。
 */

import fs from 'node:fs'
import path from 'node:path'
import { lossless, readJsonSafe, writeJsonAtomic } from './fs-utils.js'
import { parseMcpToolName } from './mcp-proxy-server.js'
import { WORKSPACE_MANAGEMENT_TOOLS } from './workspace-skill.js'
import { PEER_TOOLS } from './peer-policy.js'
import { groupAllowed } from './group-policy.js'
export { toolFamily } from './group-policy.js'

/** 永不被 L2 误杀的最小内置核心工具与工作空间管理常驻工具（保障自我认知、工具描述与空间调整随时可用，Q74） */
const ALWAYS_ALLOWED_BUILTIN_TOOLS = new Set([
  'describe_tool',
  ...WORKSPACE_MANAGEMENT_TOOLS,
])

/**
 * 推导任意工具名所属的分组 ID（与 dsh-int-tool-visibility-gate 分组语义对齐）。
 * - `mcp__<server>__<tool>` -> `mcp:<server>`
 * - `ledger_*`              -> `plugin:dsh-ledger-memory`
 * - 其余按 catalog 映射或归入 `builtin:<prefix>`
 * @param {string} toolName 工具名
 * @param {Record<string, string>} [toolToGroupMap] 外部目录映射表
 * @returns {string}
 */
export function groupIdOfTool(toolName, toolToGroupMap = {}, extensions = false) {
  if (typeof toolName !== 'string') return 'unknown'
  const mcp = parseMcpToolName(toolName)
  if (mcp) return mcp.groupId
  if (/^mcp__/i.test(toolName)) return 'mcp:invalid'
  if (WORKSPACE_MANAGEMENT_TOOLS.includes(toolName) || PEER_TOOLS.includes(toolName)) return 'plugin:dsh-isolated-workspaces'
  if (/^ledger_/i.test(toolName)) return 'plugin:dsh-ledger-memory'
  // Never turn a native tool into a plugin just because a catalog lists it.
  if (/^(?:describe_tool|run_code|ask_user_question|create_goal|update_goal|get_goal|present|load_workspace_dependencies|delegate|workflow|ralph|cua_run_code|enter_worktree|exit_worktree|user_terminal_.*|timeline_.*|session_.*|schedule_.*|job_.*|remote_.*|list_mcp_.*|read_mcp_.*|codex_.*|chatgpt_connectors_.*|web_search|web_fetch|TODO_Write|TodoWrite|AskUserQuestion|PlanMode)$/i.test(toolName)) return 'builtin:core'
  if (/^(read|write|edit|multi_?edit|apply_?patch|str_replace|glob|grep|list_?dir|find_?by_?name|find_?files|fs_|file_)/i.test(toolName)) {
    return 'builtin:filesystem'
  }
  if (/^(pwsh|powershell|bash|shell|terminal|exec|run_command|command_status|send_command_input)/i.test(toolName)) {
    return 'builtin:shell'
  }
  if (/^(subagent|spawn_agent|list_agents|send_message|wait_agent|close_agent|interrupt_agent|team_task_|list_subagent_models)/i.test(toolName)) {
    return 'builtin:subagent'
  }
  if (/^(skill|use_skill|load_skill)/i.test(toolName)) {
    return 'builtin:skills'
  }
  if (Object.hasOwn(toolToGroupMap, toolName) && typeof toolToGroupMap[toolName] === 'string') return toolToGroupMap[toolName]
  // Only for registered, unscoped tools. DSH has no package ID on a tool
  // definition. Label unmatched extensions honestly, never guess a package.
  return extensions ? 'plugin:ungrouped' : 'builtin:core'
}

export function classifyExtensions(groups) {
  return Array.isArray(groups) && groups.some(g => g === 'plugin:*' || g === 'plugin:ungrouped' || g === 'deny:plugin:ungrouped' || g === 'policy:explicit-plugins')
}

export function toolAllowed(groups, group, name) {
  if (ALWAYS_ALLOWED_BUILTIN_TOOLS.has(name)) return true
  if (groups?.has(`deny:${group}`) && group.startsWith('plugin:')) return false
  return groupAllowed(groups, group) || groups.has(`tool:${name}`) || groups.has(name)
}

// Use the same explicit policy decisions for the matrix and the installed
// restriction. Neither predicts external filters or agent-owned registrations.
// useBuiltinL3=false keeps only the base L2 resource ceiling (space whitelist),
// which is never dropped by a provider choice.
function policyFor(rec, l3, useBuiltinL3 = true) {
  const allowed = Array.isArray(rec?.allowedGroups) ? new Set(rec.allowedGroups) : null
  const local = new Set(Array.isArray(rec?.allowedLocalTools) ? rec.allowedLocalTools : [])
  const hiddenGroups = new Set(l3.hiddenGroups)
  const hiddenTools = new Set(l3.hiddenTools.map(t => String(t).toLowerCase()))
  const groupHidden = id => hiddenGroups.has(id) || (id === 'plugin:ungrouped' && hiddenGroups.has('builtin:core'))
  const l3Active = useBuiltinL3 !== false
  return {
    allowed, groupHidden,
    l2: (id, name) => !allowed || local.has(name) || toolAllowed(allowed, id, name),
    l3: (id, name) => ALWAYS_ALLOWED_BUILTIN_TOOLS.has(name) || !l3Active || (!groupHidden(id) && !hiddenTools.has(name.toLowerCase())),
  }
}

function service(ctx, name) {
  try { const svc = ctx?.get?.(name); if (svc) return svc } catch {}
  try { return ctx?.[name] } catch { return undefined }
}

function sessionKey(agent) {
  const id = agent?.session?.header?.id || agent?.session?.id || agent?.id
  return typeof id === 'string' ? id : ''
}

function liveAgent(ctx, sid) {
  if (!sid) return undefined
  try {
    const agent = service(ctx, 'agents')?.get?.(sid)
    if (sessionKey(agent) === sid) return agent
  } catch {}
}

function mountedPreset(ctx, agent) {
  const presets = service(ctx, 'agentPresets')
  for (const get of [() => presets?.composedPreset?.(agent.ctx),
    () => presets?.presetForSession?.(agent.session), () => agent.session?.header?.agentPreset]) {
    try { const id = get(); if (typeof id === 'string' && id) return id } catch {}
  }
  return null
}

/** Only live registrations; never open sessions, query logs or return titles. */
export function listGateSessions(ctx) {
  const agents = service(ctx, 'agents'), rows = new Map()
  try {
    for (const agent of agents?.list?.() ?? agents?.values?.() ?? []) {
      const id = sessionKey(agent)
      if (id) rows.set(id, { id, preset: mountedPreset(ctx, agent) })
    }
  } catch {}
  return [...rows.values()]
}

function namesOf(entries) {
  if (!entries?.[Symbol.iterator] || typeof entries === 'string') return null
  const names = new Set()
  for (const item of entries) {
    const name = typeof item === 'string' ? item : Array.isArray(item) ? item[0] : item?.name || item?.definition?.name
    if (typeof name === 'string' && name) names.add(name)
  }
  return names
}

// The root (getAll) can expose only run_code; the candidate layer (visible)
// and the pre-filter inventory (known) answer different questions. A failed
// read must never promote known or declared names to observed visibility.
function inventoryOf(ctx, agent) {
  const svc = service(ctx, 'tools')
  let visible, known, restrictable, declared
  try { visible = namesOf(svc?.visible?.(agent)) } catch {}
  try {
    const catalog = svc?.names?.(agent)
    known = namesOf(catalog?.known ?? catalog)
    restrictable = namesOf(catalog?.restrictable)
  } catch {}
  try { declared = namesOf(svc?.getAll?.(agent)) } catch {}
  const all = new Set([...(visible || []), ...(known || []), ...(declared || [])])
  return { visible, known, restrictable, declared, all }
}

/** Name-only, local observation. Never fall through to a different live agent. */
export function gateCapabilities(ctx, toolGate, sessionId) {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
  const agent = liveAgent(ctx, sid)
  const inventory = inventoryOf(ctx, agent)
  const { known, restrictable, declared, visible } = inventory
  const own = new Set(agent && known && restrictable ? [...known].filter(n => !restrictable.has(n)) : [])
  const notes = []
  if (!agent) notes.push('无活跃 Agent，仅显示全局目录，不代表对话可用工具。 / No live agent; global inventory only, not session availability.')
  const missing = Object.entries({ visible, known, declared, ...(agent ? { restrictable } : {}) }).filter(([, v]) => !v).map(([k]) => k)
  if (missing.length) notes.push(`未能读取 / Unavailable: ${missing.join(', ')}`)
  let view
  try { view = toolGate?.buildTriStateView?.(sid, agent, { localOnly: true, inventory }) } catch {}
  if (!view) notes.push('空间门控不可用。 / Workspace gate unavailable.')
  const groups = (view?.groups || []).map(g => {
    const tools = g.tools.filter(n => inventory.all.has(n))
    return {
      groupId: g.groupId, kind: g.kind, connected: g.connected,
      l2Allowed: g.l2Allowed, l3Enabled: g.l3Enabled, tools,
      l2AllowedTools: g.l2AllowedTools, l3EnabledTools: g.l3EnabledTools,
      visibleTools: tools.filter(n => visible?.has(n)), declaredTools: tools.filter(n => declared?.has(n)),
      ownTools: tools.filter(n => own.has(n)),
    }
  })
  return {
    scope: agent ? 'agent' : 'global', preset: agent ? mountedPreset(ctx, agent) : null,
    groups, declared: [...(declared || [])], visible: [...(visible || [])], known: [...(known || [])], own: [...own],
    ...(notes.length ? { limited: notes.join(' ') } : {}),
  }
}

/**
 * 读取主 home 已有 `dsh-int-tool-visibility-gate` 的模板清单（Q59 分层联动，只读不破坏原文件）。
 * @param {string} mainHome 主 DSH Home
 * @returns {Array<{ name: string, source: string, hiddenGroups: string[], hiddenTools: string[], lazyGroups: string[] }>}
 */
export function readExternalToolGateTemplates(mainHome) {
  const candidates = [
    path.join(path.resolve(mainHome), 'plugin-data', 'dsh-session-hub', 'gate', 'templates.json'),
    path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'templates.json'),
    path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'state.json'),
  ]
  const out = []
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue
    const doc = readJsonSafe(file, null)
    if (!doc || typeof doc !== 'object') continue
    const tplMap = doc.templates && typeof doc.templates === 'object' ? doc.templates : (file.endsWith('templates.json') ? doc : null)
    if (!tplMap || typeof tplMap !== 'object') continue
    for (const [key, entry] of Object.entries(tplMap)) {
      if (!entry || typeof entry !== 'object' || key === 'version') continue
      const displayName = String(entry.name || key).trim()
      if (!displayName || out.some((x) => x.name === displayName)) continue
      // 会话中枢及新版门控的 groups 是允许名单，不是旧的 hidden。
      const hiddenGroups = Array.isArray(entry.hiddenGroups) ? entry.hiddenGroups : (Array.isArray(entry.hidden) ? entry.hidden : [])
      out.push({
        id: entry.id || key,
        name: displayName,
        source: file.includes(`${path.sep}dsh-session-hub${path.sep}`) ? 'dsh-session-hub' : 'dsh-int-tool-visibility-gate',
        hiddenGroups,
        allowedGroups: Array.isArray(entry.groups) ? entry.groups : null,
        hiddenTools: Array.isArray(entry.hiddenTools) ? entry.hiddenTools : (Array.isArray(entry.tools) ? entry.tools : []),
        lazyGroups: Array.isArray(entry.lazyGroups) ? entry.lazyGroups : (Array.isArray(entry.lazy) ? entry.lazy : []),
      })
    }
  }
  return out
}

/**
 * 读取主 home 已有工具门控插件的 catalog.json（用于将非 MCP 工具精准归组到插件包名）。
 * @param {string} mainHome 主 DSH Home
 * @returns {Record<string, string>} toolName -> `plugin:<pkgName>`
 */
export function loadExternalToolGroupMap(mainHome) {
  const map = Object.create(null)
  if (!mainHome) return map
  const catalogPath = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'catalog.json')
  const doc = readJsonSafe(path.join(path.resolve(mainHome), 'plugin-data', 'dsh-session-hub', 'gate', 'catalog.json'), null) ?? readJsonSafe(catalogPath, null)
  if (!doc || typeof doc !== 'object') return map
  for (const [pkg, entry] of Object.entries(doc.plugins || {})) {
    for (const name of Array.isArray(entry?.tools) ? entry.tools : []) {
      if (typeof name === 'string' && !WORKSPACE_MANAGEMENT_TOOLS.includes(name) && !Object.hasOwn(map, name)) map[name] = `plugin:${pkg}`
    }
  }
  const entries = doc.tools || doc.byTool || (doc.plugins ? null : doc)
  if (entries && typeof entries === 'object') {
    for (const [toolName, info] of Object.entries(entries)) {
      if (typeof info === 'string') {
        map[toolName] = info.startsWith('plugin:') || info.startsWith('mcp:') ? info : `plugin:${info}`
      } else if (info && typeof info === 'object' && typeof info.group === 'string') {
        map[toolName] = info.group
      } else if (info && typeof info === 'object' && typeof info.plugin === 'string') {
        map[toolName] = `plugin:${info.plugin}`
      }
    }
  }
  return map
}

const GATE_SELECTIONS = Object.freeze(['off', 'builtin', 'external', 'auto'])
/** Optional provider choice from instance policy: off | builtin | external | auto (default, legacy). */
export function normalizeGateSelection(value) {
  return GATE_SELECTIONS.includes(value) ? value : 'auto'
}

/**
 * 在空间 Host 中安装三层工具门控桥接器（L2 空间天花板 + 可选的 L3 提供者）。
 * opts.selection：off 仅保留 L2 基础边界、不启用内置 L3、不写 L3 状态；
 * builtin 强制内置 L3（与外部插件并存时报 conflict）；external 把 L3 交给
 * 外置门控插件、缺失时报 missing 且绝不悄悄回落内置；auto 为旧版默认。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {string} opts.mainHome 主 DSH Home
 * @param {string} opts.spaceHome 空间 Home
 * @param {() => object | null} opts.getSpaceRecord 读取最新空间配置
 * @param {() => object} [opts.getMcpCatalog] 读取共享 MCP 代理拉回的全量目录（含全局未接入项）
 */
export function installToolGateBridge(opts) {
  const { ctx, mainHome, spaceHome, getSpaceRecord, getMcpCatalog, getFallbackConfiguredMcps } = opts
  const selection = normalizeGateSelection(opts?.selection)
  const l3StatePath = path.join(path.resolve(spaceHome), 'plugin-data', 'dsh-workspaces', 'l3-state.json')
  let toolToGroupMap = loadExternalToolGroupMap(spaceHome)

  /** 检测当前空间 Host 是否配置了外部 `dsh-int-tool-visibility-gate` */
  let externalPresent = false
  try {
    const rec = getSpaceRecord?.()
    if (Array.isArray(rec?.plugins) && rec.plugins.includes('dsh-int-tool-visibility-gate')) {
      externalPresent = true
    }
  } catch {
    externalPresent = false
  }
  // externalGateDetected keeps its legacy meaning: "external overlay is in charge".
  const externalGateDetected = selection === 'auto' || selection === 'external' ? externalPresent : false
  // Builtin L3 state is applied only when we are the selected L3 provider.
  const builtinL3Active = selection === 'auto' || selection === 'builtin'
  const engineMode = selection === 'off' ? 'l2-only'
    : selection === 'builtin' ? 'builtin-l2-l3'
    : selection === 'external' ? (externalPresent ? 'external-overlay' : 'external-missing')
    : (externalPresent ? 'external-overlay' : 'builtin-l2-l3')
  const provider = selection === 'auto' ? 'builtin' : selection
  const status = selection === 'off' ? 'off'
    : selection === 'builtin' ? (externalPresent ? 'conflict' : 'ready')
    : selection === 'external' ? (externalPresent ? 'ready' : 'missing')
    : 'ready'

  /** @type {Map<object, { dispose: (() => void) | null, denySet: Set<string>, pendingTighten: boolean, sessionId: string }>} */
  const agentStates = new Map()
  const disposers = []
  let reenterGuard = false

  /** 读取空间内置 L3 状态文件（按 sessionId 存储） */
  function readL3Store() {
    const doc = readJsonSafe(l3StatePath, null)
    if (!doc || typeof doc !== 'object' || !doc.bySession) {
      return { version: 1, bySession: {} }
    }
    return doc
  }

  function getL3ForSession(sessionId) {
    if (!sessionId) return { hiddenGroups: [], hiddenTools: [], lazyGroups: [], lazyTools: [] }
    if (!builtinL3Active) return { hiddenGroups: [], hiddenTools: [], lazyGroups: [], lazyTools: [] }
    const store = readL3Store()
    const s = store.bySession[String(sessionId)]
    return {
      hiddenGroups: Array.isArray(s?.hiddenGroups) ? s.hiddenGroups : [],
      hiddenTools: Array.isArray(s?.hiddenTools) ? s.hiddenTools : [],
      lazyGroups: Array.isArray(s?.lazyGroups) ? s.lazyGroups : [],
      lazyTools: Array.isArray(s?.lazyTools) ? s.lazyTools : [],
    }
  }

  /**
   * 兼容两种单对话 L3 写入形态：
   * 1. 结构化清单：`{ hiddenGroups / disabledGroups, hiddenTools / disabledTools, lazyGroups, lazyTools, reset }`；
   * 2. 布尔开关映射：`{ "mcp:context7": false, "builtin:shell": true, "tool:Bash": false }`（`false` = 禁用，`true` = 恢复启用）。
   */
  function normalizeL3Patch(nextL3, prev) {
    const base = nextL3?.reset === true
      ? { hiddenGroups: [], hiddenTools: [], lazyGroups: [], lazyTools: [] }
      : {
          hiddenGroups: [...(prev?.hiddenGroups || [])],
          hiddenTools: [...(prev?.hiddenTools || [])],
          lazyGroups: [...(prev?.lazyGroups || [])],
          lazyTools: [...(prev?.lazyTools || [])],
        }
    if (!nextL3 || typeof nextL3 !== 'object') return base

    const hiddenGroupSet = new Set(base.hiddenGroups)
    // 与运行时匹配规则一致：忽略工具名大小写，保留首次写入的显示名。
    const hiddenTools = new Map()
    function setToolHidden(name, hidden) {
      const key = name.toLowerCase()
      if (!hidden) hiddenTools.delete(key)
      else if (!hiddenTools.has(key)) hiddenTools.set(key, name)
    }

    const rawHiddenGroups = Array.isArray(nextL3.hiddenGroups)
      ? nextL3.hiddenGroups
      : (Array.isArray(nextL3.disabledGroups) ? nextL3.disabledGroups : null)
    const rawHiddenTools = Array.isArray(nextL3.hiddenTools)
      ? nextL3.hiddenTools
      : (Array.isArray(nextL3.disabledTools) ? nextL3.disabledTools : null)

    if (rawHiddenGroups !== null) {
      hiddenGroupSet.clear()
      for (const g of rawHiddenGroups) {
        const s = String(g || '').trim()
        if (s) hiddenGroupSet.add(s)
      }
    }
    for (const t of rawHiddenTools ?? base.hiddenTools) {
      const s = String(t || '').trim()
      if (s) setToolHidden(s, true)
    }

    // 兼容布尔映射写法（如 { "mcp:context7": false, "tool:PowerShell": false, "builtin:shell": true }）
    const knownMetaKeys = new Set(['hiddenGroups', 'disabledGroups', 'hiddenTools', 'disabledTools', 'lazyGroups', 'lazyTools', 'reset', 'updatedAt', 'forceNow'])
    for (const [k, v] of Object.entries(nextL3)) {
      if (knownMetaKeys.has(k) || typeof v !== 'boolean') continue
      const key = String(k).trim()
      if (!key) continue
      const isGroupKey = key.startsWith('mcp:') || key.startsWith('builtin:') || key.startsWith('plugin:')
      if (key.startsWith('tool:')) {
        const tn = key.slice('tool:'.length).trim()
        if (tn) setToolHidden(tn, !v)
      } else if (isGroupKey) {
        if (v === false) hiddenGroupSet.add(key)
        else hiddenGroupSet.delete(key)
      } else {
        // 裸工具名（如 "PowerShell": false）
        setToolHidden(key, !v)
      }
    }

    const lazyGroups = Array.isArray(nextL3.lazyGroups)
      ? [...new Set(nextL3.lazyGroups.map((x) => String(x || '').trim()).filter(Boolean))]
      : base.lazyGroups
    const lazyTools = Array.isArray(nextL3.lazyTools)
      ? [...new Set(nextL3.lazyTools.map((x) => String(x || '').trim()).filter(Boolean))]
      : base.lazyTools

    return {
      hiddenGroups: [...hiddenGroupSet],
      hiddenTools: [...hiddenTools.values()],
      lazyGroups,
      lazyTools,
    }
  }

  function setL3ForSession(sessionId, nextL3, optsSet = {}) {
    const sid = String(sessionId || '').trim()
    if (!sid) throw new Error('sessionId 不能为空')
    // Provider is off / external: never write L3 state or refresh restrictions.
    if (!builtinL3Active) return null
    const store = readL3Store()
    const prev = store.bySession[sid] || null
    const normalized = normalizeL3Patch(nextL3, prev)
    store.bySession[sid] = {
      ...normalized,
      updatedAt: new Date().toISOString(),
    }
    writeJsonAtomic(l3StatePath, store)
    refreshAllAgents('l3-updated', optsSet.forceNow === true)
    return store.bySession[sid]
  }

  /** Unscoped visible() can be empty or partial. names(scope).known also
   * includes inherited declarations before filtering; never use a filtered
   * list alone when replacing an existing deny set. */
  function listAllToolNames(agent) {
    const names = inventoryOf(ctx, agent).all
    names.delete('run_code') // reserved PTC entry: invalid in tools.restrict()
    return [...names]
  }

  /**
   * 计算指定会话的完整 `deny` 工具集合：
   * `deny(session) = L3.deny ∪ (allToolsOutsideL2)`。
   * 注意：当 `space.allowedGroups` 为 `null`（未启用白名单）时不拦截；若为数组（哪怕为空），严格按白名单放行！
   */
  function computeDenySet(sessionId, agent) {
    agent ??= liveAgent(ctx, sessionId)
    const rec = getSpaceRecord?.()
    const policy = policyFor(rec, getL3ForSession(sessionId), builtinL3Active)
    const extensions = classifyExtensions(rec?.allowedGroups)
    const globalTools = new Set(listAllToolNames())
    const allTools = agent ? new Set([...globalTools, ...listAllToolNames(agent)]) : globalTools
    const deny = new Set()
    for (const name of allTools) {
      const id = groupIdOfTool(name, toolToGroupMap, extensions && globalTools.has(name))
      if (!policy.l2(id, name) || !policy.l3(id, name)) deny.add(name)
    }

    return deny
  }

  /** 判断 nextSet 相比 prevSet 是否包含「收紧（新增了禁调工具）」 */
  function isTightening(prevSet, nextSet) {
    for (const item of nextSet) {
      if (!prevSet.has(item)) return true
    }
    return false
  }

  function setsEqual(a, b) {
    if (a.size !== b.size) return false
    for (const item of a) if (!b.has(item)) return false
    return true
  }

  /**
   * 将计算出的 denySet 原子安装到单个 agent（先装新再拆旧，保证零空隙）。
   * 若 `agent.status === 'running'` 且存在收紧，则推迟到 `step/end` 或 `idle` 刷新（P0-04）。
   */
  function syncAgentRestriction(agent, optsSync = {}) {
    const toolsLayer = agent?.ctx?.get?.('tools') || agent?.ctx?.tools
    if (!toolsLayer || typeof toolsLayer.restrict !== 'function') return { applied: false, reason: 'no_restrict_api' }

    const sid = String(agent?.session?.header?.id || agent?.session?.id || '')
    let state = agentStates.get(agent)
    if (!state) {
      state = { dispose: null, denySet: new Set(), pendingTighten: false, sessionId: sid }
      agentStates.set(agent, state)
    }

    const nextDeny = computeDenySet(sid, agent)
    if (setsEqual(state.denySet, nextDeny) && state.dispose !== null) {
      state.pendingTighten = false
      return { applied: false, reason: 'unchanged', denyCount: nextDeny.size }
    }

    const tightening = isTightening(state.denySet, nextDeny)
    const isRunning = agent.status === 'running'
    if (isRunning && tightening && !optsSync.forceNow) {
      state.pendingTighten = true
      return { applied: false, queued: true, reason: 'deferred_until_step_end' }
    }

    // 原子替换：先装新 restrict，再卸载旧 restrict（零空隙防越权窗口）
    reenterGuard = true
    try {
      const nextDispose = nextDeny.size > 0
        ? toolsLayer.restrict({ deny: [...nextDeny] })
        : null
      const prevDispose = state.dispose
      state.dispose = typeof nextDispose === 'function' ? nextDispose : null
      state.denySet = nextDeny
      state.pendingTighten = false
      if (typeof prevDispose === 'function') {
        try { prevDispose() } catch {}
      }
      return { applied: true, denyCount: nextDeny.size }
    } finally {
      reenterGuard = false
    }
  }

  /** 对当前所有活跃 agent 刷新门控 */
  function refreshAllAgents(_reason = 'manual', forceNow = false) {
    if (reenterGuard) return
    for (const agent of [...agentStates.keys()]) {
      syncAgentRestriction(agent, { forceNow })
    }
  }

  /**
   * 构造 L2/L3 面板三态视图数据（可用已选 / 可用未选 / 全局未接入置灰，Q25）。
   * @param {string} [sessionId]
   */
  function buildTriStateView(sessionId, agent, { localOnly = false, inventory } = {}) {
    if (!agent && !inventory) agent = liveAgent(ctx, sessionId)
    const rec = getSpaceRecord?.()
    const l3 = getL3ForSession(sessionId)
    const policy = policyFor(rec, l3, builtinL3Active)
    const globalTools = inventory && !agent ? inventory.all : new Set(listAllToolNames())
    const extensions = classifyExtensions(rec?.allowedGroups)
    const allTools = inventory?.all ?? (agent ? new Set([...globalTools, ...listAllToolNames(agent)]) : globalTools)
    const groupsMap = new Map()

    // 1. 当前空间实际已加载的工具组（含本地插件、内置工具、以及已接入的共享 MCP）
    for (const toolName of allTools) {
      const gid = groupIdOfTool(toolName, toolToGroupMap, extensions && globalTools.has(toolName))
      const cur = groupsMap.get(gid) || {
        groupId: gid,
        kind: gid.startsWith('mcp:') ? 'mcp' : (gid.startsWith('plugin:') ? 'plugin' : 'builtin'),
        connected: true,
        tools: [],
      }
      cur.tools.push(toolName)
      groupsMap.set(gid, cur)
    }

    // 2. 补齐主 Host 共享目录中已接入/未接入的 MCP 服务器（三态置灰，Q25）
    const mcpCat = !localOnly && typeof getMcpCatalog === 'function' ? getMcpCatalog() : null
    const isIsolated = rec?.isolationMode === 'isolated'
    const proxyCatalogReady = Boolean(mcpCat && Array.isArray(mcpCat.servers) && mcpCat.servers.length > 0)
    if (proxyCatalogReady) {
      for (const srv of mcpCat.servers) {
        if (!srv?.groupId) continue
        if (!groupsMap.has(srv.groupId)) {
          groupsMap.set(srv.groupId, {
            groupId: srv.groupId,
            server: srv.server || srv.groupId.slice(4),
            kind: 'mcp',
            connected: Boolean(srv.connected),
            tools: [],
            catalogToolCount: Number(srv.toolCount || 0),
            disconnectedReason: srv.connected ? null : (srv.reason || '全局未接入'),
          })
        } else {
          const existing = groupsMap.get(srv.groupId)
          if (!existing.server && srv.server) existing.server = srv.server
        }
      }
    } else if (!localOnly && typeof getFallbackConfiguredMcps === 'function') {
      // 兜底：若共享池暂未连通（或隔离模式不启共享池），仍从主界面配置与空间已选白名单补齐 MCP 清单，绝不整表消失
      try {
        const configured = getFallbackConfiguredMcps() || []
        for (const item of configured) {
          const gid = item?.groupId || (item?.server ? `mcp:${item.server}` : '')
          if (!gid || groupsMap.has(gid)) continue
          groupsMap.set(gid, {
            groupId: gid,
            server: item.server || gid.slice(4),
            kind: 'mcp',
            connected: false,
            tools: [],
            disconnectedReason: isIsolated
              ? '隔离模式未直连（可在下方一键导入直连）'
              : (item.mainDisabled ? '主界面已禁用（可在下方独立直连）' : '共享 MCP 代理暂未连通（请重载空间）'),
          })
        }
      } catch {}
    }

    // 2.5 确保空间 allowedGroups 中已显式勾选的 mcp:* 永远可见（避免已选却看不见）
    for (const gid of policy.allowed || []) {
      if (typeof gid !== 'string' || !gid.startsWith('mcp:') || groupsMap.has(gid)) continue
      groupsMap.set(gid, {
        groupId: gid,
        server: gid.slice(4),
        kind: 'mcp',
        connected: false,
        tools: [],
        disconnectedReason: isIsolated ? '隔离模式未直连' : '共享 MCP 代理暂未连通（请重载空间）',
      })
    }

    const groups = [...groupsMap.values()]
      .sort((a, b) => a.groupId.localeCompare(b.groupId))
      .map((g) => {
        const l2Allowed = groupAllowed(policy.allowed, g.groupId)
        const l2AllowedTools = inventory && g.tools.filter(n => n !== 'run_code' && policy.l2(g.groupId, n))
        const l3EnabledTools = inventory && l2AllowedTools.filter(n => policy.l3(g.groupId, n))
        const triState = !g.connected
          ? 'disconnected'
          : (l2Allowed ? 'enabled' : 'available')
        return {
          ...g,
          toolCount: g.tools.length > 0 ? g.tools.length : Number(g.catalogToolCount || 0),
          l2Allowed,
          triState,
          l3Enabled: l2Allowed && !policy.groupHidden(g.groupId),
          ...(inventory ? { l2AllowedTools, l3EnabledTools } : {}),
          // 显式标出「两道闸中间态」：插件/工具已装进空间但被 L2 禁用（Q23）
          intermediateDisabled: g.connected && !l2Allowed && g.tools.length > 0,
        }
      })

    return lossless({
      selection,
      provider,
      status,
      engineMode,
      l2Enforced: true,
      builtinL3Active,
      externalGateDetected,
      proxyCatalogReady,
      groups,
      l3,
    })
  }

  // 挂载内核事件钩子
  if (typeof ctx?.on === 'function') {
    const offCreated = ctx.on('agent/created', (event) => {
      syncAgentRestriction(event.agent || event, { forceNow: true })
    })
    if (typeof offCreated === 'function') disposers.push(offCreated)

    const offDisposed = ctx.on('agent/disposed', (event) => {
      const agent = event.agent || event
      const st = agentStates.get(agent)
      if (st?.dispose) {
        try { st.dispose() } catch {}
      }
      agentStates.delete(agent)
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)

    // P0-04 关键时序：step/end（当前步工具全结、下一步 capture 尚未执行）刷新待收紧队列
    const offSessionEvent = ctx.on('session/event', (session, event) => {
      const eventType = event?.type || session?.event?.type || session?.type
      if (eventType !== 'step/end') return
      const sid = String(session?.header?.id || session?.session?.id || session?.id || '')
      for (const [agent, st] of agentStates.entries()) {
        if (st.pendingTighten && (!sid || st.sessionId === sid)) {
          syncAgentRestriction(agent, { forceNow: true })
        }
      }
    })
    if (typeof offSessionEvent === 'function') disposers.push(offSessionEvent)

    const offStatus = ctx.on('agent/status', (payload, status) => {
      const agent = payload.agent || payload
      status = payload.agent ? payload.status : status
      const st = agentStates.get(agent)
      if (st?.pendingTighten && (status === 'idle' || agent?.status === 'idle')) {
        syncAgentRestriction(agent, { forceNow: true })
      }
    })
    if (typeof offStatus === 'function') disposers.push(offStatus)

    const offToolsChange = ctx.on('tools/change', () => {
      if (!reenterGuard) refreshAllAgents('tools/change')
    })
    if (typeof offToolsChange === 'function') disposers.push(offToolsChange)

    const offWsChanged = ctx.on('workspace/changed', () => {
      refreshAllAgents('workspace/changed')
    })
    if (typeof offWsChanged === 'function') disposers.push(offWsChanged)

    // The main orchestrator writes the record from a different process. An
    // updated panel must not leave already-created agents on the old deny set.
    const onPolicyChange = () => {
      try {
        if (!getSpaceRecord?.()) return
        toolToGroupMap = loadExternalToolGroupMap(spaceHome)
        refreshAllAgents('policy-file')
      } catch (err) { ctx.logger?.warn?.('[workspaces] Tool policy refresh failed: %s', err?.message) }
    }
    for (const file of [path.join(spaceHome, 'workspace.json'),
      path.join(spaceHome, 'plugin-data', 'dsh-session-hub', 'gate', 'catalog.json'),
      path.join(spaceHome, 'plugin-data', 'dsh-int-tool-visibility-gate', 'catalog.json')]) {
      fs.watchFile(file, { persistent: false, interval: 1000 }, onPolicyChange)
      disposers.push(() => fs.unwatchFile(file, onPolicyChange))
    }
  }

  function dispose() {
    for (const off of disposers.reverse()) {
      try { off() } catch {}
    }
    for (const st of agentStates.values()) {
      if (st.dispose) {
        try { st.dispose() } catch {}
      }
    }
    agentStates.clear()
  }

  return {
    selection,
    provider,
    status,
    engineMode,
    l2Enforced: true,
    builtinL3Active,
    externalGateDetected,
    computeDenySet,
    syncAgentRestriction,
    refreshAllAgents,
    getL3ForSession,
    setL3ForSession,
    buildTriStateView,
    dispose,
  }
}
