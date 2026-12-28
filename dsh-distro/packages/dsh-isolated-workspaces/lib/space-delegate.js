/**
 * 跨空间会话检索（运行态 + 休眠态离线 zstd 解压）与空间侧受鉴权远程委托执行引擎。
 *
 * 架构边界：
 * 1. 离线/全量会话浏览与搜索：直接扫描 `<spaceHome>/sessions/<cwd-slug>/<sessionId>/session.v4.jsonl.zstd`
 *    逐帧解压和投影在独立工作线程执行，不要求启动目标空间；
 * 2. 运行中空间远程委托：空间 Host 挂载受 `mcpProxyToken` 强鉴权的 `/internal/delegate/*` 接口，
 *    调用官方 `@deepseek-ai/dsh-api-session-controller` 的 `create` / `prompt` / `state` / `wait` / `rename`，
 *    令委托任务真正在目标空间的隔离沙箱、MCP、模型、插件与台账中执行，且留存真实可见会话；
 * 3. 远程配置与委托分离，配置通道不转发委托、代审批或嵌套管理调用。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { localHistoryAsync } from './session-history.js'
export { parseSpaceSessionFile, readSpaceSessionHistory, scanSpaceSessionsFromDisk } from './session-history.js'
import { readJsonSafe } from './fs-utils.js'
import { canonicalizeDirectory, resolveSpaceHome } from './paths.js'
import { inspectAbilities, liveAgent } from './hall/capabilities.js'
import { markDelegated, currentExecution, inboundOf } from './access-control.js'

/**
 * 校验并规范化可信的内部委托来源（只来自受鉴权的宿主调用，不来自模型工具参数）。
 * 结构：{ spaceId, sessionId, chain:[{spaceId,sessionId}, ...] }，chain[0] 为最初由人发起的对话。
 */
function sanitizeRouteOrigin(raw) {
  const clean = p => {
    if (!p || typeof p !== 'object') return null
    const spaceId = typeof p.spaceId === 'string' && /^(?:main|[a-z0-9][a-z0-9_-]{0,63})$/.test(p.spaceId) && p.spaceId !== 'self' ? p.spaceId : null
    const sessionId = typeof p.sessionId === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(p.sessionId) ? p.sessionId : null
    return spaceId && sessionId ? { spaceId, sessionId } : null
  }
  const head = clean(raw)
  if (!head) return null
  const chain = []
  const add = p => { const c = clean(p); if (c && !chain.some(x => x.spaceId === c.spaceId && x.sessionId === c.sessionId)) chain.push(c) }
  add(head)
  if (Array.isArray(raw.chain)) for (const p of raw.chain.slice(0, 12)) add(p)
  return { spaceId: head.spaceId, sessionId: head.sessionId, chain }
}

/** 仅由当前可信执行上下文（guardedExecution）或显式宿主参数推导委托来源，忽略 body 里任何自称来源的字段。 */
function trustedOrigin(explicit) {
  const ctx = currentExecution()
  const base = sanitizeRouteOrigin(explicit) || sanitizeRouteOrigin(ctx?.origin)
  if (!base) return null
  const chain = []
  const add = p => { const c = sanitizeRouteOrigin(p); if (c && !chain.some(x => x.spaceId === c.spaceId && x.sessionId === c.sessionId)) chain.push({ spaceId: c.spaceId, sessionId: c.sessionId }) }
  add(base)
  if (ctx && Array.isArray(ctx.chain)) for (const p of ctx.chain) add(p)
  if (ctx && typeof ctx.sourceId === 'string' && typeof ctx.sessionId === 'string') add({ spaceId: ctx.sourceId, sessionId: ctx.sessionId })
  return { spaceId: base.spaceId, sessionId: base.sessionId, chain: chain.slice(0, 12) }
}

/**
 * 离线读取指定空间 `<spaceHome>/storages/workspace.json` 中的原生工作区列表（免拉起空间进程，Q10）。
 */
export function readSpaceWorkspacesFromDisk(mainHome, spaceId) {
  try {
    const spaceHome = resolveSpaceHome(mainHome, spaceId)
    const wsPath = path.join(spaceHome, 'storages', 'workspace.json')
    if (!fs.existsSync(wsPath)) {
      return { workspaces: [], archivedSessionIds: [], defaultWorkspaceId: null }
    }
    const doc = readJsonSafe(wsPath, null)
    if (!doc || typeof doc !== 'object') {
      return { workspaces: [], archivedSessionIds: [], defaultWorkspaceId: null }
    }
    const state = doc.state && typeof doc.state === 'object' ? doc.state : doc
    const table = doc.tables?.workspaces && typeof doc.tables.workspaces === 'object' ? doc.tables.workspaces : {}
    const order = Array.isArray(state.workspaceIds) ? state.workspaceIds : Object.keys(table)
    const seen = new Set()
    const workspaces = []
    for (const id of [...order, ...Object.keys(table)]) {
      if (seen.has(id)) continue
      seen.add(id)
      const row = table[id]
      if (!row || typeof row !== 'object' || !row.path) continue
      workspaces.push({
        id: String(id),
        title: String(row.title || path.basename(row.path) || id),
        path: String(row.path),
        sessionIds: Array.isArray(row.sessionIds) ? row.sessionIds : [],
        createdAt: row.createdAt || null,
        updatedAt: row.updatedAt || null,
      })
    }
    return {
      workspaces,
      archivedSessionIds: Array.isArray(state.archivedSessionIds) ? state.archivedSessionIds : [],
      defaultWorkspaceId: state.defaultWorkspaceId || null,
    }
  } catch {
    return { workspaces: [], archivedSessionIds: [], defaultWorkspaceId: null }
  }
}

/**
 * 判断候选目录是否落在空间的多根可写沙箱边界内（`primaryDir` 或任一 `extraDirs` 及其子目录）。
 */
export function isDirInsideSpaceSandbox(targetDir, spaceRecord) {
  const check = canonicalizeDirectory(targetDir)
  if (!check.ok) return { ok: false, inside: false, reason: check.reason, canonical: null }
  const roots = [spaceRecord?.primaryDir, ...(Array.isArray(spaceRecord?.extraDirs) ? spaceRecord.extraDirs : [])]
    .filter(Boolean)
    .map((d) => {
      const c = canonicalizeDirectory(d)
      return c.ok ? c.canonical : path.resolve(d)
    })
  const norm = (p) => process.platform === 'win32' ? p.toLowerCase() : p
  const targetNorm = norm(check.canonical)
  for (const r of roots) {
    const rNorm = norm(r)
    if (targetNorm === rNorm || targetNorm.startsWith(rNorm + path.sep)) {
      return { ok: true, inside: true, matchedRoot: r, canonical: check.canonical }
    }
  }
  return { ok: true, inside: false, matchedRoot: null, canonical: check.canonical, allowedRoots: roots }
}

// Cordis 未声明 inject 的属性即便用 ?. 读取也可能抛错。单个可选服务不可用不影响其余项。
function optionalService(ctx, key, status) {
  let service, failed = false
  try { service = ctx?.get?.(key) } catch { failed = true }
  if (service == null) {
    try { service = ctx?.[key] } catch { failed = true }
  }
  if (status) status[key] = service != null ? 'available' : failed ? 'unknown' : 'missing'
  return service
}

/**
 * 解析模型标识字符串（支持 `provider/model` 或 `{ provider, model, reasoningEffort }`）。
 */
function parseModelSelectionInput(modelInput, reasoningEffort) {
  let provider, model
  if (typeof modelInput === 'string') {
    const slash = modelInput.indexOf('/')
    if (slash <= 0) return null
    provider = modelInput.slice(0, slash)
    model = modelInput.slice(slash + 1)
  } else {
    const id = modelInput?.model ?? modelInput?.id
    if (typeof modelInput?.provider !== 'string' || typeof id !== 'string') return null
    provider = modelInput.provider
    model = id
  }
  if (!provider || /[\s/]/.test(provider) || !model || model.startsWith('/') || /\s/.test(model)) return null
  const eff = String(modelInput.reasoningEffort || reasoningEffort || '').trim()
  return { provider, model, ...(eff ? { reasoningEffort: eff } : {}) }
}

/**
 * 校验目标模型是否属于当前工作空间的允许模型白名单（白名单为空表示不限制，均放行）。
 */
function assertModelAllowedForSpace(selection, policy) {
  const allowed = policy?.allowedModelsOf?.()
  if (!Array.isArray(allowed) || allowed.length === 0) return true
  const fullKey = `${selection.provider}/${selection.model}`
  if (allowed.includes('*') || allowed.includes(fullKey)) return true
  throw new Error(
    `模型 "${fullKey}" 不在当前工作空间的模型白名单内（允许列表：${allowed.join('、')}）。请从该空间模型白名单中选择，或先用 workspaces_update 调整白名单。`,
  )
}

/**
 * 为「新建/分叉」的委托会话应用单会话选模与/或思考强度（`reasoningEffort`）：
 * - 允许单独传 `reasoningEffort`（自动继承该空间当前默认 `provider`/`model` 并叠加思考强度！）；
 * - 严格校验目标模型在空间白名单内，且若模型声明了 `reasoning.efforts` 则校验 `reasoningEffort` 合法性并给出可选档位列表；
 * - 当 `saveAsDefault === false`（默认，Q1）：优先直接操作 `agent.model.select(selected)`，严禁改写空间全局 `agentDefaultModel`；
 */
async function applyNewSessionModel({ ctx, ctrl, policy, sessionId, modelInput, reasoningEffort, saveAsDefault = false, keepExistingModel = false }) {
  const agentsSvc = optionalService(ctx, 'agents')
  const liveAgent = agentsSvc?.get?.(sessionId)
  const defaultModelSvc = optionalService(ctx, 'agentDefaultModel')
  const effStr = typeof reasoningEffort === 'string' && reasoningEffort.trim() ? reasoningEffort.trim() : ''

  let selected = null
  if (keepExistingModel) {
    // 未唤醒的旧会话绝不借用空间默认模型，否则只调思考强度也会换模。
    const cur = liveAgent?.model?.current?.()
    if (!cur?.provider || !cur?.model) {
      throw new Error('无法读取该已有会话的当前模型，无法单独调整思考强度')
    }
    selected = { provider: cur.provider, model: cur.model, ...(effStr ? { reasoningEffort: effStr } : {}) }
  } else if (modelInput) {
    selected = parseModelSelectionInput(modelInput, effStr)
    if (!selected) {
      throw new Error('模型参数格式无效：请使用 "provider/model" 格式（例如 "deepseek-account/deepseek-flash"）')
    }
  } else if (effStr) {
    // 仅传 reasoningEffort 未传 model：沿用该新建会话当前默认模型并施加思考强度！
    const cur = liveAgent?.model?.current?.() || defaultModelSvc?.currentSelection?.()
    if (!cur?.provider || !cur?.model) {
      throw new Error('未能解析该空间当前默认模型，请同时传入 model ("provider/model") 与 reasoningEffort')
    }
    selected = { provider: cur.provider, model: cur.model, reasoningEffort: effStr }
  } else {
    return null
  }
  assertModelAllowedForSpace(selected, policy)

  const llmSvc = optionalService(ctx, 'llm')
  let supportedEfforts = null
  if (llmSvc && typeof llmSvc.resolveModelInfo === 'function') {
    const info = await llmSvc.resolveModelInfo(selected.provider, selected.model)
    if (!info || (info.provider != null && info.provider !== selected.provider) || (info.id ?? info.model) !== selected.model) {
      throw new Error(`无法确认目标模型：${selected.provider}/${selected.model}`)
    }
    if (Array.isArray(info.reasoning?.efforts) && info.reasoning.efforts.length > 0) {
      supportedEfforts = info.reasoning.efforts.map((e) => ({ id: String(e.id), name: String(e.name || e.id) }))
      if (selected.reasoningEffort && !supportedEfforts.some((e) => e.id === selected.reasoningEffort)) {
        throw new Error(
          `模型 "${selected.provider}/${selected.model}" 不支持思考强度 "${selected.reasoningEffort}"（可选档位：${supportedEfforts.map((e) => e.id).join('、')}）`,
        )
      }
    }
  }
  if (llmSvc && typeof llmSvc.resolveCallConfig === 'function') {
    const config = await llmSvc.resolveCallConfig({ ...selected })
    if (config?.ok === false || (config?.provider != null && config.provider !== selected.provider) || (config?.model != null && config.model !== selected.model)) {
      throw new Error(`目标模型不可用或解析结果不一致：${selected.provider}/${selected.model}`)
    }
  }

  if (!saveAsDefault && liveAgent?.model && typeof liveAgent.model.select === 'function') {
    if (typeof liveAgent.model.current !== 'function' && !llmSvc?.resolveCallConfig && !llmSvc?.resolveModelInfo) {
      throw new Error('无法确认当前会话所选模型')
    }
    await liveAgent.model.select({ ...selected })
    if (typeof liveAgent.model.current === 'function') assertSelectedModel(selected, liveAgent.model.current())
    return { selected, appliedScope: 'session-only', ...(supportedEfforts ? { supportedEfforts } : {}) }
  }

  const prevDefault = !saveAsDefault && typeof defaultModelSvc?.currentSelection === 'function'
    ? defaultModelSvc.currentSelection()
    : null

  if (typeof ctrl?.selectModel === 'function') {
    const res = await ctrl.selectModel({ sessionId, ...selected })
    if (!saveAsDefault && prevDefault && typeof defaultModelSvc?.saveSelection === 'function') {
      try { await defaultModelSvc.saveSelection(prevDefault) } catch {}
    }
    assertSelectedModel(selected, res?.selected)
    return {
      selected: res.selected,
      appliedScope: saveAsDefault ? 'session-and-default' : 'session-only',
      ...(supportedEfforts ? { supportedEfforts } : {}),
    }
  }

  throw new Error('当前空间 Host 未提供单会话选模能力（agent.model.select 与 sessionController.selectModel 均不可用）')
}

function assertSelectedModel(expected, actual) {
  if (actual?.provider !== expected.provider || actual?.model !== expected.model) {
    throw new Error(`会话实际模型与所选模型不一致：${expected.provider}/${expected.model}`)
  }
}

/**
 * 为运行中的会话应用人类在聊天输入框底栏可调的运行态开关：权限预设（permissionPreset）、计划模式（planMode）、团队模式（teamMode）。
 */
async function applySessionRuntimeControls({ ctx, sessionId, permissionPreset, planMode, teamMode }) {
  const applied = {}
  const liveAgent = typeof planMode === 'boolean' || typeof teamMode === 'boolean'
    ? optionalService(ctx, 'agents')?.get?.(sessionId) : null

  if (typeof permissionPreset === 'string' && permissionPreset.trim()) {
    const permSvc = optionalService(ctx, 'permissionPresets')
    if (!permSvc || typeof permSvc.setPreset !== 'function') {
      throw new Error('当前空间 Host 未挂载 permissionPresets 服务，无法切换权限预设')
    }
    const sel = await permSvc.setPreset({ sessionId, preset: permissionPreset.trim() })
    applied.permissionPreset = sel?.currentValue || permissionPreset.trim()
  }

  if (typeof planMode === 'boolean') {
    const pmSvc = optionalService(ctx, 'planMode')
    if (!pmSvc || typeof pmSvc.set !== 'function' || !liveAgent) {
      throw new Error('当前空间 Host 未挂载 planMode 服务或会话未就绪，无法切换计划模式')
    }
    await pmSvc.set(liveAgent, planMode)
    applied.planMode = planMode
  }

  if (typeof teamMode === 'boolean') {
    const tmSvc = optionalService(ctx, 'agentTeams')
    if (!tmSvc || typeof tmSvc.setEnabled !== 'function' || !liveAgent) {
      throw new Error('当前空间 Host 未挂载 agentTeams 服务或会话未就绪，无法切换团队模式')
    }
    await tmSvc.setEnabled(liveAgent, teamMode)
    applied.teamMode = teamMode
  }

  return Object.keys(applied).length > 0 ? applied : null
}

/**
 * 枚举目标空间实时可用的全套人类输入框能力（可用模型及各自支持的思考强度档位、权限预设、全量 Agent 预设含说明与来源、计划/团队模式支持）。
 */
async function collectSpaceLiveCapabilities(ctx, policy, presetSwap = null) {
  const capabilityStatus = {}
  const models = []
  const llmSvc = optionalService(ctx, 'llm', capabilityStatus)
  try {
    if (llmSvc && typeof llmSvc.listProviders === 'function' && typeof llmSvc.listModels === 'function') {
      const allowed = policy?.allowedModelsOf?.()
      const allowSet = Array.isArray(allowed) && allowed.length && !allowed.includes('*') ? new Set(allowed) : null
      const providers = (await llmSvc.listProviders()) || []
      await Promise.all(providers.map(async (prov) => {
        const pid = typeof prov === 'string' ? prov : prov?.id
        const pname = typeof prov === 'string' ? prov : (prov?.name || prov?.id)
        if (!pid) return
        try {
          const list = (await llmSvc.listModels(pid)) || []
          await Promise.all(list.map(async (item) => {
            const mid = typeof item === 'string' ? item : (item?.id || item?.model)
            if (!mid) return
            const key = `${pid}/${mid}`
            if (allowSet && !allowSet.has(key)) return
            const rec = {
              key,
              provider: pid,
              providerName: String(pname || pid),
              id: mid,
              name: String((typeof item === 'object' ? item?.name : null) || mid),
            }
            if (typeof llmSvc.resolveModelInfo === 'function') {
              try {
                const info = await llmSvc.resolveModelInfo(pid, mid)
                if (info?.reasoning && Array.isArray(info.reasoning.efforts) && info.reasoning.efforts.length > 0) {
                  rec.reasoningEfforts = info.reasoning.efforts.map((e) => ({
                    id: String(e.id),
                    name: String(e.name || e.id),
                    ...(e.description ? { description: String(e.description) } : {}),
                  }))
                  if (info.reasoning.defaultEffort) rec.defaultReasoningEffort = String(info.reasoning.defaultEffort)
                }
                const window = info?.context?.contextWindow || info?.context?.window || info?.context?.maxInputTokens
                if (window) rec.contextWindow = Number(window)
                if (Array.isArray(info?.inputModalities)) {
                  rec.inputModalities = [...info.inputModalities]
                }
              } catch { capabilityStatus.llm = 'partial' }
            }
            models.push(rec)
          }))
        } catch { capabilityStatus.llm = 'partial' }
      }))
    } else if (llmSvc) capabilityStatus.llm = 'unknown'
  } catch { capabilityStatus.llm = 'unknown' }
  models.sort((a, b) => a.key.localeCompare(b.key))

  async function readCapability(key, method) {
    const service = optionalService(ctx, key, capabilityStatus)
    if (service != null) {
      try { return await service[method]() ?? null } catch { capabilityStatus[key] = 'unknown' }
    }
    return null
  }
  const currentDefaultModel = await readCapability('agentDefaultModel', 'currentSelection')
  const permissionPresets = await readCapability('permissionPresets', 'catalog')

  let agentPresets = []
  let defaultAgentPreset = null
  let presetSwapMode = 'builtin-fallback'
  try {
    const detailed = await presetSwap?.listPresetsDetailed?.()
    if (detailed?.ok && Array.isArray(detailed.presets)) {
      agentPresets = detailed.presets
      defaultAgentPreset = detailed.defaultId ?? null
      presetSwapMode = detailed.engineMode || presetSwapMode
      capabilityStatus.agentPresets = 'available'
    } else if (presetSwap) capabilityStatus.presetSwap = 'unknown'
  } catch { capabilityStatus.presetSwap = 'unknown' }
  if (!capabilityStatus.agentPresets) {
    const presetsSvc = optionalService(ctx, 'agentPresets', capabilityStatus)
    try {
      if (presetsSvc) {
        const raw = (await presetsSvc.list()) || []
        try { defaultAgentPreset = presetsSvc.defaultId ?? null } catch { capabilityStatus.agentPresets = 'partial' }
        agentPresets = raw.map((p) => ({
          id: String(p?.id || p?.name || ''),
          name: String(p?.name || p?.title || p?.id || ''),
          description: String(p?.description || ''),
          isDefault: String(p?.id || '') === defaultAgentPreset,
          broken: p?.broken ? String(p.broken) : null,
        })).filter((p) => p.id)
      }
    } catch { capabilityStatus.agentPresets = 'unknown' }
  }

  function supports(key, method) {
    const service = optionalService(ctx, key, capabilityStatus)
    if (service == null) return capabilityStatus[key] === 'missing' ? false : null
    try { if (typeof service[method] === 'function') return true } catch {}
    capabilityStatus[key] = 'unknown'
    return null
  }

  return {
    spaceId: policy?.spaceId || '',
    defaultModel: currentDefaultModel,
    models,
    permissionPresets,
    defaultAgentPreset,
    presetSwapMode,
    agentPresets,
    supportsPlanMode: supports('planMode', 'set'),
    supportsAgentTeams: supports('agentTeams', 'setEnabled'),
    capabilityStatus,
  }
}

/**
 * 提取某会话当前所有挂起的远端交互事件明细（`approval/request` 审批与 `user-questions/request` 提问）。
 */
function inspectPendingInputDetails(ctx, sessionId) {
  const out = []
  const gw = ctx?.get?.('typertGateway') || ctx?.typertGateway
  if (!gw) return out

  if (gw.pendingRemoteEvents && typeof gw.pendingRemoteEvents.values === 'function') {
    for (const pending of gw.pendingRemoteEvents.values()) {
      const frame = pending?.frame
      if (!frame || String(frame.agentId) !== String(sessionId)) continue
      const evName = String(frame.event || '')
      const kind = evName === 'approval/request' ? 'approval' : (evName === 'user-questions/request' ? 'question' : 'other')
      out.push({
        eventId: String(pending.id || frame.eventId || ''),
        kind,
        event: evName,
        payload: frame.request ?? frame.payload ?? null,
      })
    }
    return out
  }

  if (typeof gw.getPendingRemoteEvents === 'function') {
    for (const item of gw.getPendingRemoteEvents() || []) {
      if (String(item?.agentId) !== String(sessionId)) continue
      const evName = String(item?.event || '')
      const kind = evName === 'approval/request' ? 'approval' : (evName === 'user-questions/request' ? 'question' : 'other')
      out.push({
        eventId: String(item?.eventId || ''),
        kind,
        event: evName,
        payload: item?.request ?? item?.payload ?? null,
      })
    }
  }
  return out
}

/**
 * 从 DSH 会话消息的 content 字段提取可读纯文本。
 */
export function extractTextFromMessageContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const blk of content) {
    if (!blk) continue
    if (typeof blk === 'string') {
      parts.push(blk)
    } else if (typeof blk === 'object') {
      if ((!blk.type || blk.type === 'text') && typeof blk.text === 'string' && blk.text.trim()) {
        parts.push(blk.text)
      } else if (blk.type === 'tool_use' || blk.type === 'toolCall') {
        const tn = blk.name || blk.toolName || 'tool'
        parts.push(`[工具调用:${tn}]`)
      }
    }
  }
  return parts.join('\n').trim()
}

/**
 * 校验主 Host 发往空间内部委托端点的 `x-workspace-token`（防未授权本地进程调用）。
 */
export function verifyInternalDelegateToken(expectedToken, headerToken) {
  if (!expectedToken || typeof headerToken !== 'string' || !headerToken) return false
  const a = Buffer.from(String(expectedToken), 'utf8')
  const b = Buffer.from(headerToken, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

/**
 * 从 sessionController.state() 或 wait() 返回对象中提取最新助手回复与运行状态。
 */
function summarizeControllerState(stateObj, afterSeq = -1) {
  if (!stateObj || typeof stateObj !== 'object') {
    return { status: 'unknown', seq: afterSeq, reply: '', error: null }
  }
  const state = stateObj.state ?? stateObj
  const pendingInput = Array.isArray(state.pendingInput) ? state.pendingInput : []
  const busy = state.busy || state.running || state.queue?.length || state.phase === 'running' || state.status === 'running'
  const seq = state.cursor ?? state.seq ?? state.lastSeq ?? afterSeq
  const msgs = stateObj.output?.records ?? state.messages ?? state.turns ?? []
  let reply = ''
  for (let i = msgs.length - 1; i >= 0; i--) {
    const event = msgs[i]?.event
    const m = event?.type === 'assistant/message' ? event.data?.message : msgs[i]
    if ((event?.seq ?? m?.seq) <= afterSeq) break
    const role = m?.role || m?.message?.role
    if(event?.type==='user/message' && event.data?.source!=null && event.data.source.kind!=='user')continue
    if (role === 'user' || event?.type === 'user/message') break
    if (role === 'assistant') {
      const txt = extractTextFromMessageContent(m?.content ?? m?.message?.content ?? m?.text ?? '')
      if (txt) {
        reply = txt
        break
      }
    }
  }
  const errText = state.error?.message || (typeof state.error === 'string' ? state.error : null)
  let status = busy ? 'running' : (errText ? 'error' : 'idle')
  if (stateObj.reason === 'idle') status = 'idle'
  if (stateObj.reason === 'input-required' || pendingInput.length) status = 'input-required'
  if (stateObj.reason === 'timeout') status = 'running'
  return {
    status,
    pendingInput,
    seq,
    reply,
    error: errText,
  }
}

async function readDelegateState(ctrl, sessionId, afterSeq, waitMs, signal) {
  let result
  let timedOut = false
  if (waitMs > 0 && typeof ctrl.wait === 'function') {
    try {
      result = await ctrl.wait({ sessionId, afterSeq, timeoutMs: Math.ceil(waitMs), maxMessages: 50 }, signal)
      timedOut = result?.reason === 'timeout'
    } catch (err) {
      if (err?.code !== 'session/wait-timeout') throw err
      timedOut = true
    }
  }
  result ??= await ctrl.state?.({ sessionId }, signal)
  const summary = summarizeControllerState(result, afterSeq)
  if (timedOut) summary.status = 'running'
  return { ...summary, timedOut }
}

function diskReply(history, afterSeq, throughSeq) {
  const last = history?.recentMessages.at(-1)
  if (last?.role !== 'assistant') return ''
  if (last.seq == null) return afterSeq < 0 ? last.text : ''
  return last.seq > afterSeq && last.seq <= throughSeq ? last.text : ''
}

// Suppress native auto-selection until explicit model and preset choices are known.
const createForDelegate = (roles, fn) => roles?.withoutAuto ? roles.withoutAuto(fn) : fn()
async function applyRequestedRole(roles, sessionId, body, presetSwap, created = false, parent = null) {
  const failure = (status, error, code) => ({ failure: { status, body: { ok: false, sessionId, error, code } } })
  try {
    if (typeof body?.roleId !== 'string') {
      if (!created) return {}
      const choices = {model:body.model, agentPreset:body.agentPreset, reasoningEffort:body.reasoningEffort}
      const roleApplied = parent ? await roles?.inherit?.(parent, sessionId, choices)
        : body.skipDefaultRole === true ? null : await roles?.applyDefault?.(sessionId, choices)
      if (roleApplied?.ok === false) return failure(400, roleApplied.error || '角色未应用', 'role-failed')
      return roleApplied ? {roleApplied} : {}
    }
    if (typeof roles?.select !== 'function') return failure(503, '当前空间未启用角色服务', 'roles-unavailable')
    if (typeof body.agentPreset === 'string' && body.agentPreset.trim() && typeof presetSwap?.switchSessionPreset !== 'function') {
      return failure(503, '当前空间 Host 未挂载预设切换桥接器', 'preset-unavailable')
    }
    const roleApplied = await roles.select(sessionId, body.roleId, { model: body.model, agentPreset: body.agentPreset,
      ...(created && !parent ? {fresh:true} : {}), ...(body.reasoningEffort ? {reasoningEffort:body.reasoningEffort} : {}) })
    if (!roleApplied || roleApplied.ok === false) {
      return failure(400, roleApplied?.error || '选择角色失败', roleApplied?.code || 'role-failed')
    }
    return { roleApplied }
  } catch (err) {
    return failure(400, String(err?.message || err), err?.code || 'role-failed')
  }
}

/**
 * 空间侧内部委托处理器：挂载在空间 Host `/${pluginName}/internal/delegate/*`。
 * 通过官方 `ctx.get('sessionController')` 在本空间真实创建/续聊并执行任务。
 */
const HIDDEN_ROUTE_ERROR = '当前空间已开启隐身，外部访问与委托均已暂停 / Hidden workspace: external access and delegation are paused'
const hiddenRouteResponse = () => ({ status: 403, body: { ok: false, code: 'hidden', error: HIDDEN_ROUTE_ERROR } })
const isRouteHidden = policy => {
  try { return inboundOf(policy?.getSpaceRecord?.()) === 'hidden' } catch { return true }
}

async function handleSpaceDelegateRouteInner({ route, method, body, ctx, policy, contextEngine = null, toolGate = null, mcpClient = null, presetSwap = null, roles = null }) {
  // 隐身（入站）空间：立即暂停全部外部 AI 访问与委托回传；内部工作与人在本地的管理不受影响。
  if (route !== '/internal/delegate/peer-check' && isRouteHidden(policy)) return hiddenRouteResponse()
  if ((body?.requireStudio === true && !policy?.isStudio?.()) || (typeof body?.roleId === 'string' && policy?.isStudio && !policy.isStudio())) {
    return { status:403, body:{ ok:false, code:'roles-unavailable', error:'当前空间未启用角色' } }
  }
  if (route === '/internal/delegate/capabilities' && (method === 'GET' || method === 'POST')) {
    const caps = await collectSpaceLiveCapabilities(ctx, policy, presetSwap)
    return { status: 200, body: { ok: true, ...caps } }
  }

  if (route === '/internal/delegate/presets' && method === 'POST') {
    if (!presetSwap) {
      return { status: 503, body: { ok: false, error: '当前空间 Host 未挂载预设切换桥接器' } }
    }
    const action = String(body?.action || 'list')
    if (action === 'list') {
      const r = await presetSwap.listPresetsDetailed()
      return { status: r.ok ? 200 : 400, body: r }
    }
    if (action === 'detail') {
      const r = await presetSwap.getPresetDetail(body?.presetId)
      return { status: r.ok ? 200 : 400, body: r }
    }
    if (action === 'session_state') {
      const r = await presetSwap.readSessionPresetState(body?.sessionId || '')
      return { status: r.ok ? 200 : 400, body: r }
    }
    if (action === 'switch') {
      const r = await presetSwap.switchSessionPreset(body?.sessionId, body?.presetId)
      return { status: r.ok ? 200 : 400, body: r }
    }
    if (action === 'set_default') {
      const r = await presetSwap.setSpaceDefaultPreset(body?.presetId)
      return { status: r.ok ? 200 : 400, body: r }
    }
    return { status: 400, body: { ok: false, error: `不支持的预设动作: ${action}` } }
  }

  // ── 空间内部管理面路由（无需 sessionController 亦可工作的路由优先处理） ──
  if (route === '/internal/delegate/workspaces' && method === 'POST') {
    const wsReg = ctx?.get?.('workspaceRegistry') || ctx?.workspaceRegistry
    const action = String(body?.action || 'list')
    if (!wsReg) {
      if (action === 'list' && policy?.mainHome) {
        return { status: 200, body: { ok: true, source: 'disk', ...readSpaceWorkspacesFromDisk(policy.mainHome, policy.spaceId) } }
      }
      return { status: 503, body: { ok: false, error: '当前空间 Host 未挂载 workspaceRegistry 服务' } }
    }
    const formatWs = (w) => ({
      id: String(w.id),
      title: String(w.title || ''),
      path: String(w.path || ''),
      sessionIds: Array.isArray(w.sessionIds) ? w.sessionIds : [],
      createdAt: w.createdAt || null,
      updatedAt: w.updatedAt || null,
    })
    if (action === 'list') {
      const list = (wsReg.list?.() || []).map(formatWs)
      return { status: 200, body: { ok: true, source: 'live', workspaces: list, archivedSessionIds: wsReg.archivedSessionIds || [] } }
    }
    if (action === 'create') {
      const dirPath = String(body?.path || body?.cwd || '').trim()
      if (!dirPath) return { status: 400, body: { ok: false, error: '缺少目录 path' } }
      const box=isDirInsideSpaceSandbox(dirPath,policy)
      if(!box.inside)return {status:403,body:{ok:false,error:'目录不在空间范围内 / Outside workspace roots'}}
      const title = typeof body?.title === 'string' && body.title.trim() ? body.title.trim() : undefined
      const created = await wsReg.create(box.canonical, title)
      return { status: 200, body: { ok: true, workspace: formatWs(created) } }
    }
    if (action === 'rename') {
      const ws = wsReg.get?.(String(body?.workspaceId || '').trim())
      if (!ws) return { status: 404, body: { ok: false, error: `未找到工作区: ${body?.workspaceId}` } }
      const title = String(body?.title || '').trim()
      if (!title) return { status: 400, body: { ok: false, error: '新标题不能为空' } }
      await ws.setTitle(title)
      return { status: 200, body: { ok: true, workspace: formatWs(ws) } }
    }
    if (action === 'delete') {
      const wsId = String(body?.workspaceId || '').trim()
      if (!wsId) return { status: 400, body: { ok: false, error: '缺少 workspaceId' } }
      await wsReg.delete(wsId)
      return { status: 200, body: { ok: true, deleted: wsId } }
    }
    return { status: 400, body: { ok: false, error: `不支持的工作区动作: ${action}` } }
  }

  if (route === '/internal/delegate/context' && method === 'POST') {
    if (!contextEngine) {
      return { status: 503, body: { ok: false, error: '当前空间 Host 未挂载上下文引擎' } }
    }
    const action = String(body?.action || 'preview')
    if (action === 'preview') {
      await contextEngine.sampleActiveSystemPrompt?.().catch(() => {})
      const preview = contextEngine.previewContext?.(String(body?.sessionId || '')) || { blocks: [], totalTokens: 0 }
      return { status: 200, body: { ok: true, ...preview } }
    }
    if (action === 'save_space') {
      const saved = contextEngine.saveSpaceContext?.(body?.payload || {})
      return { status: 200, body: { ok: true, spaceContext: saved } }
    }
    if (action === 'save_session') {
      const sid = String(body?.sessionId || '').trim()
      if (!sid) return { status: 400, body: { ok: false, error: '缺少 sessionId' } }
      const saved = contextEngine.saveSessionContext?.(sid, body?.payload || {})
      return { status: 200, body: { ok: true, sessionContext: saved } }
    }
    if (action === 'reset') {
      const scope = body?.scope === 'session' ? 'session' : 'space'
      const sid = scope === 'session' ? String(body?.sessionId || '').trim() : ''
      if (scope === 'session' && !sid) return { status: 400, body: { ok: false, error: '重置单对话上下文需要 sessionId' } }
      const saved = contextEngine.resetOverrides?.(scope, sid)
      return { status: 200, body: { ok: true, saved } }
    }
    return { status: 400, body: { ok: false, error: `不支持的上下文动作: ${action}` } }
  }

  if (route === '/internal/delegate/tool-gate' && method === 'POST') {
    if (!toolGate) {
      return { status: 503, body: { ok: false, error: '当前空间 Host 未挂载工具门控桥接' } }
    }
    const action = String(body?.action || 'tristate')
    if (action === 'capabilities') {
      const report=await inspectAbilities({ctx,policy,toolGate,sessionId:String(body.sessionId||''),compact:true})
      return {status:200,body:report}
    }
    if (action === 'tristate') {
      const sid=String(body?.sessionId||'')
      const view = toolGate.buildTriStateView?.(sid,liveAgent(ctx,sid)) || { groups: [], l3: {} }
      return { status: 200, body: { ok: true, ...view } }
    }
    if (action === 'set_l3') {
      const sid = String(body?.sessionId || '').trim()
      if (!sid) return { status: 400, body: { ok: false, error: '缺少 sessionId' } }
      const saved = toolGate.setL3ForSession?.(sid, body?.l3 || {})
      return { status: 200, body: { ok: true, l3: saved } }
    }
    if (action === 'sync_mcp') {
      if (!mcpClient) return { status: 200, body: { ok: true, skipped: true, reason: '隔离模式不使用主 Host 共享 MCP 池' } }
      const synced = await mcpClient.syncCatalog?.()
      toolGate.refreshAllAgents?.('mcp-synced')
      return { status: 200, body: { ok: true, synced, state: mcpClient.getConnectionState?.() } }
    }
    return { status: 400, body: { ok: false, error: `不支持的门控动作: ${action}` } }
  }

  const ctrl = optionalService(ctx, 'sessionController')
  if (!ctrl) {
    return { status: 503, body: { ok: false, error: '当前空间 Host 未挂载 sessionController 服务，无法执行远程委托' } }
  }

  if (route === '/internal/delegate/sessions' && method === 'GET') {
    const ac = new AbortController()
    const res = await ctrl.list({}, ac.signal)
    const liveList = Array.isArray(res) ? res : res.items ?? res.sessions ?? []
    return { status: 200, body: { ok: true, sessions: liveList } }
  }

  if (route === '/internal/delegate/session-op' && method === 'POST') {
    const action = String(body?.action || '').trim()
    const sessionId = String(body?.sessionId || '').trim()
    if (!sessionId) return { status: 400, body: { ok: false, error: '缺少 sessionId' } }
    if (action === 'rename') {
      const title = String(body?.title || '').trim()
      if (!title) return { status: 400, body: { ok: false, error: '缺少新标题 title' } }
      if (typeof ctrl.rename !== 'function') return { status: 503, body: { ok: false, error: '当前版本不支持会话重命名' } }
      const r = await ctrl.rename({ sessionId, title })
      return { status: 200, body: { ok: true, sessionId, title: r?.title || title } }
    }
    if (action === 'fork') {
      if (typeof ctrl.fork !== 'function') return { status: 503, body: { ok: false, error: '当前版本不支持会话分叉' } }
      const forked = await createForDelegate(roles, () => ctrl.fork({
        sessionId,
        ...(Number.isSafeInteger(Number(body?.atSeq)) && Number(body?.atSeq) >= 0 ? { atSeq: Number(body.atSeq) } : {}),
      }))
      const newSessionId = forked?.sessionId || forked?.id || ''
      if (!newSessionId) return { status: 500, body: { ok: false, error: '分叉会话未返回新 sessionId' } }
      if (typeof body?.title === 'string' && body.title.trim() && typeof ctrl.rename === 'function') {
        try { await ctrl.rename({ sessionId: newSessionId, title: body.title.trim() }) } catch {}
      }
      let modelApplied = null
      if (body?.model || (typeof body?.reasoningEffort === 'string' && body.reasoningEffort.trim())) {
        modelApplied = await applyNewSessionModel({
          ctx,
          ctrl,
          policy,
          sessionId: newSessionId,
          modelInput: body.model || null,
          reasoningEffort: body.reasoningEffort,
          saveAsDefault: body.saveModelAsDefault === true,
        })
      }
      const role = await applyRequestedRole(roles, newSessionId, body, presetSwap, true, sessionId)
      if (role.failure) return role.failure
      let presetApplied = null
      if (typeof body?.agentPreset === 'string' && body.agentPreset.trim() && presetSwap) {
        const sw = await presetSwap.switchSessionPreset(newSessionId, body.agentPreset.trim())
        if (!sw.ok) return { status: 400, body: sw }
        presetApplied = sw
      }
      return { status: 200, body: { ok: true, sourceSessionId: sessionId, sessionId: newSessionId, modelApplied, ...role, presetApplied } }
    }
    if (action === 'configure') {
      let modelApplied = null
      if (typeof body?.reasoningEffort === 'string' && body.reasoningEffort.trim()) {
        modelApplied = await applyNewSessionModel({
          ctx,
          ctrl,
          policy,
          sessionId,
          modelInput: null,
          reasoningEffort: body.reasoningEffort,
          saveAsDefault: false,
          keepExistingModel: true,
        })
      }
      const role = await applyRequestedRole(roles, sessionId, body, presetSwap)
      if (role.failure) return role.failure
      let presetApplied = null
      if (typeof body?.agentPreset === 'string' && body.agentPreset.trim()) {
        if (!presetSwap) return { status: 503, body: { ok: false, error: '当前空间 Host 未挂载预设切换桥接器' } }
        const sw = await presetSwap.switchSessionPreset(sessionId, body.agentPreset.trim())
        if (!sw.ok) return { status: 400, body: sw }
        presetApplied = sw
      }
      const controlsApplied = await applySessionRuntimeControls({
        ctx,
        sessionId,
        permissionPreset: body?.permissionPreset,
        planMode: typeof body?.planMode === 'boolean' ? body.planMode : undefined,
        teamMode: typeof body?.teamMode === 'boolean' ? body.teamMode : undefined,
      })
      let toolGateApplied = null
      if (toolGate && (Array.isArray(body?.disabledToolGroups) || Array.isArray(body?.disabledTools) || (body?.toolGateL3 && typeof body.toolGateL3 === 'object'))) {
        toolGateApplied = toolGate.setL3ForSession?.(sessionId, {
          ...(body?.toolGateL3 && typeof body.toolGateL3 === 'object' ? body.toolGateL3 : {}),
          ...(Array.isArray(body?.disabledToolGroups) ? { hiddenGroups: body.disabledToolGroups } : {}),
          ...(Array.isArray(body?.disabledTools) ? { hiddenTools: body.disabledTools } : {}),
        })
      }
      let contextApplied = null
      if (contextEngine && (typeof body?.sessionPrompt === 'string' || Array.isArray(body?.contextBlocks) || (body?.contextOverrides && typeof body.contextOverrides === 'object'))) {
        contextApplied = contextEngine.saveSessionContext?.(sessionId, {
          ...(typeof body?.sessionPrompt === 'string' ? { sessionPrompt: body.sessionPrompt } : {}),
          ...(Array.isArray(body?.contextBlocks) ? { customBlocks: body.contextBlocks } : {}),
          ...(body?.contextOverrides && typeof body.contextOverrides === 'object' ? { sourceOverrides: body.contextOverrides, mergeOverrides: true } : {}),
        })
      }
      return { status: 200, body: { ok: true, sessionId, modelApplied, ...role, presetApplied, controlsApplied, toolGateApplied, contextApplied } }
    }
    if (action === 'archive') {
      const wsReg = ctx?.get?.('workspaceRegistry') || ctx?.workspaceRegistry
      if (wsReg && typeof wsReg.archiveSession === 'function') {
        await wsReg.archiveSession(sessionId)
        return { status: 200, body: { ok: true, sessionId, archived: true } }
      }
      if (wsReg && typeof wsReg.list === 'function') {
        for (const w of wsReg.list()) {
          if (Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId) && typeof w.detachSession === 'function') {
            await w.detachSession(sessionId)
          }
        }
        return { status: 200, body: { ok: true, sessionId, detached: true } }
      }
      return { status: 503, body: { ok: false, error: '当前版本不支持归档该会话' } }
    }
    return { status: 400, body: { ok: false, error: `不支持的会话操作: ${action}` } }
  }

  if (route === '/internal/delegate/run' && method === 'POST') {
    const prompt = String(body?.prompt || '').trim()
    if (!prompt) {
      return { status: 400, body: { ok: false, error: 'prompt 不能为空' } }
    }
    const mode = body?.mode === 'async' ? 'async' : 'sync'
    const deliveryMode = body?.deliveryMode === 'steer' ? 'steer' : 'queue'
    const waitMs = Math.max(5_000, Math.min(600_000, Number(body?.waitMs) || 180_000))
    const ac = new AbortController()

    let sessionId = typeof body?.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : ''
    const forkFromSessionId = typeof body?.forkFromSessionId === 'string' && body.forkFromSessionId.trim() ? body.forkFromSessionId.trim() : ''
    let createdNew = false
    let forkedFrom = null
    let attachedWorkspaceId = null
    let effectiveCwd = ''
    let modelApplied = null
    let modelIgnoredNotice = null

    if (sessionId && body?.model) {
      // Q1 铁律：调用空间内已有对话时强制保持原模型不变！
      modelIgnoredNotice = `已按规范保持已有对话 (${sessionId}) 的原模型不变，已忽略本次传入的 model 参数`
    }

    if (!sessionId && forkFromSessionId) {
      if (typeof ctrl.fork !== 'function') {
        return { status: 503, body: { ok: false, error: '当前版本不支持会话分叉（fork）' } }
      }
      const forked = await createForDelegate(roles, () => ctrl.fork({
        sessionId: forkFromSessionId,
        ...(Number.isSafeInteger(Number(body?.forkAtSeq)) && Number(body?.forkAtSeq) >= 0 ? { atSeq: Number(body.forkAtSeq) } : {}),
      }))
      sessionId = forked?.sessionId || forked?.id || ''
      if (!sessionId) {
        return { status: 500, body: { ok: false, error: '目标空间分叉委托会话失败（未返回 sessionId）' } }
      }
      createdNew = true
      forkedFrom = forkFromSessionId
      const customTitle = typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim()
        : `[分支委托] ${prompt.replace(/\s+/g, ' ').slice(0, 36)}`
      try {
        if (typeof ctrl.rename === 'function') await ctrl.rename({ sessionId, title: customTitle })
      } catch {}
    } else if (!sessionId) {
      const wsReg = optionalService(ctx, 'workspaceRegistry')
      const reqWsId = typeof body?.workspaceId === 'string' && body.workspaceId.trim() ? body.workspaceId.trim() : ''
      if (reqWsId && !wsReg) return { status: 503, body: { ok: false, error: '当前空间 Host 未挂载 workspaceRegistry 服务' } }
      const reqCwd = typeof body?.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : ''
      if(reqCwd && !isDirInsideSpaceSandbox(reqCwd,policy).inside)return {status:403,body:{ok:false,error:'目录不在空间范围内 / Outside workspace roots'}}
      const createReq = {
        ...(typeof body?.roleId !== 'string' && typeof body?.agentPreset === 'string' && body.agentPreset.trim() ? { agentPreset: body.agentPreset.trim() } : {}),
      }

      if (wsReg && reqWsId) {
        const wsObj = wsReg.get?.(reqWsId)
        if (!wsObj) return { status: 404, body: { ok: false, error: `空间内未找到工作区 ID: ${reqWsId}` } }
        if(!isDirInsideSpaceSandbox(wsObj.path,policy).inside)return {status:403,body:{ok:false,error:'工作区已超出空间范围 / Workspace folder no longer allowed'}}
        createReq.workspaceId = wsObj.id
        attachedWorkspaceId = wsObj.id
        effectiveCwd = wsObj.path
      } else if (wsReg && (reqCwd || policy.primaryDir)) {
        const desiredDir = reqCwd || policy.primaryDir
        const checkDir = canonicalizeDirectory(desiredDir)
        const targetCanon = checkDir.ok ? checkDir.canonical : path.resolve(desiredDir)
        const normP = (p) => process.platform === 'win32' ? p.toLowerCase() : p
        const existingWs = (wsReg.list?.() || []).find((w) => normP(String(w.path || '')) === normP(targetCanon))
        if (existingWs) {
          createReq.workspaceId = existingWs.id
          attachedWorkspaceId = existingWs.id
          effectiveCwd = existingWs.path
        } else if (body?.autoCreateWorkspace !== false && checkDir.ok) {
          try {
            const wsTitle = typeof body?.workspaceTitle === 'string' && body.workspaceTitle.trim()
              ? body.workspaceTitle.trim()
              : (path.basename(targetCanon) || targetCanon)
            const newWs = await wsReg.create(targetCanon, wsTitle)
            createReq.workspaceId = newWs.id
            attachedWorkspaceId = newWs.id
            effectiveCwd = newWs.path
          } catch {
            createReq.cwd = targetCanon
            effectiveCwd = targetCanon
          }
        } else {
          createReq.cwd = targetCanon
          effectiveCwd = targetCanon
        }
      } else {
        createReq.cwd = reqCwd || policy.primaryDir
        effectiveCwd = createReq.cwd
      }

      const created = await createForDelegate(roles, () => ctrl.create(createReq))
      sessionId = created?.sessionId || created?.id || ''
      if (!sessionId) {
        return { status: 500, body: { ok: false, error: '目标空间创建委托会话失败（未返回 sessionId）' } }
      }
      createdNew = true
      const customTitle = typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim()
        : `[主界面委托] ${prompt.replace(/\s+/g, ' ').slice(0, 36)}`
      try {
        if (typeof ctrl.rename === 'function') {
          await ctrl.rename({ sessionId, title: customTitle })
        }
      } catch {}
    }

    // 真实委托追踪：本次会话由受鉴权的内部委托通道创建或续聊，落盘为受托会话（不信任工具参数）。
    // 受托会话的跨实例管理/公共资源变更会被 access-control 拦下并回传给最初由人发起的对话。
    let delegationTracked = null
    if (policy?.mainHome && policy?.spaceId && sessionId) {
      const origin = sanitizeRouteOrigin(body?.__origin)
      delegationTracked = markDelegated(policy.mainHome, policy.spaceId, sessionId, {
        origin: origin ? { spaceId: origin.spaceId, sessionId: origin.sessionId } : null,
        chain: origin ? origin.chain : [],
        createdNew,
        via: 'internal-delegate',
      })
      if (!delegationTracked) {
        return { status: 500, body: { ok: false, error: '无法记录委托来源，已拒绝执行 / Could not record delegation provenance', sessionId, createdNew } }
      }
    }

    // Q1 + 思考强度：新建/分叉会话支持同时指定 model + reasoningEffort，或单独指定 reasoningEffort（沿用空间默认模型）！
    if (createdNew && (body?.model || (typeof body?.reasoningEffort === 'string' && body.reasoningEffort.trim()))) {
      try {
        modelApplied = await applyNewSessionModel({
          ctx,
          ctrl,
          policy,
          sessionId,
          modelInput: body.model || null,
          reasoningEffort: body.reasoningEffort || '',
          saveAsDefault: body.saveModelAsDefault === true,
        })
      } catch (err) {
        return { status: 400, body: { ok: false, error: String(err?.message || err), sessionId, createdNew } }
      }
    }

    // 同时指定角色与预设时，手选预设最后生效（含新会话）。角色失败不得继续发送。
    const role = await applyRequestedRole(roles, sessionId, body, presetSwap, createdNew, forkedFrom)
    if (role.failure) return { ...role.failure, body: { ...role.failure.body, createdNew } }
    let presetApplied = null
    if (typeof body?.agentPreset === 'string' && body.agentPreset.trim()) {
      if (!createdNew || forkedFrom || role.roleApplied) {
        if (presetSwap) {
          const sw = await presetSwap.switchSessionPreset(sessionId, body.agentPreset.trim())
          if (!sw.ok) {
            return { status: 400, body: { ok: false, error: sw.error || '切换对话预设失败', code: sw.code, sessionId, createdNew } }
          }
          presetApplied = sw
        }
      } else {
        presetApplied = { ok: true, mode: 'create', current: body.agentPreset.trim() }
      }
    }

    // 人类输入框运行态控制：权限预设（permissionPreset）、计划模式（planMode）、团队模式（teamMode）
    let controlsApplied = null
    if (body?.permissionPreset || typeof body?.planMode === 'boolean' || typeof body?.teamMode === 'boolean') {
      try {
        controlsApplied = await applySessionRuntimeControls({
          ctx,
          sessionId,
          permissionPreset: body.permissionPreset,
          planMode: typeof body?.planMode === 'boolean' ? body.planMode : undefined,
          teamMode: typeof body?.teamMode === 'boolean' ? body.teamMode : undefined,
        })
      } catch (err) {
        return { status: 400, body: { ok: false, error: String(err?.message || err), sessionId, createdNew } }
      }
    }

    // 首轮发送前注入单对话 L3 工具收紧（保证第一轮即严格按该对话工具可见集执行）
    let toolGateApplied = null
    if (toolGate && (Array.isArray(body?.disabledToolGroups) || Array.isArray(body?.disabledTools) || (body?.toolGateL3 && typeof body.toolGateL3 === 'object'))) {
      try {
        toolGateApplied = toolGate.setL3ForSession?.(sessionId, {
          ...(body?.toolGateL3 && typeof body.toolGateL3 === 'object' ? body.toolGateL3 : {}),
          ...(Array.isArray(body?.disabledToolGroups) ? { hiddenGroups: body.disabledToolGroups } : {}),
          ...(Array.isArray(body?.disabledTools) ? { hiddenTools: body.disabledTools } : {}),
        })
      } catch (err) {
        return { status: 400, body: { ok: false, error: String(err?.message || err), sessionId, createdNew } }
      }
    }

    // 首轮发送前注入单对话专属系统指令 / 自定义上下文块 / 源块覆写（保证第一轮即生效）
    let contextApplied = null
    if (contextEngine && (typeof body?.sessionPrompt === 'string' || Array.isArray(body?.contextBlocks) || (body?.contextOverrides && typeof body.contextOverrides === 'object'))) {
      try {
        contextApplied = contextEngine.saveSessionContext?.(sessionId, {
          ...(typeof body?.sessionPrompt === 'string' ? { sessionPrompt: body.sessionPrompt } : {}),
          ...(Array.isArray(body?.contextBlocks) ? { customBlocks: body.contextBlocks } : {}),
          ...(body?.contextOverrides && typeof body.contextOverrides === 'object' ? { sourceOverrides: body.contextOverrides, mergeOverrides: true } : {}),
        })
      } catch (err) {
        return { status: 400, body: { ok: false, error: String(err?.message || err), sessionId, createdNew } }
      }
    }

    const beforeSeq = summarizeControllerState(await ctrl.state({ sessionId }, ac.signal)).seq
    if (body?.requireStudio === true && policy?.isStudio?.() !== true) {
      return { status:403, body:{ok:false,sessionId,createdNew,error:'已关闭角色，未发送委托'} }
    }
    if (isRouteHidden(policy)) return hiddenRouteResponse()

    const requestId = `dshws-del-${crypto.randomUUID()}`
    await ctrl.prompt({
      sessionId,
      requestId,
      content: [{ type: 'text', text: prompt }],
      mode: deliveryMode,
    }, ac.signal)
    if (isRouteHidden(policy)) return hiddenRouteResponse()

    if (mode === 'async') {
      return {
        status: 200,
        body: {
          ok: true,
          mode: 'async',
          deliveryMode,
          status: 'running',
          spaceId: policy.spaceId,
          sessionId,
          createdNew,
          forkedFrom,
          workspaceId: attachedWorkspaceId,
          cwd: effectiveCwd || null,
          modelApplied,
          ...role,
          presetApplied,
          controlsApplied,
          toolGateApplied,
          contextApplied,
          modelIgnoredNotice,
          requestId,
          afterSeq: beforeSeq,
        },
      }
    }

    const stateSummary = await readDelegateState(ctrl, sessionId, beforeSeq, waitMs, ac.signal)
    const pendingInputDetails = stateSummary.status === 'input-required'
      ? inspectPendingInputDetails(ctx, sessionId)
      : []

    // 修复 lead 实测问题 #2：即使处于 input-required，也补查磁盘/事件流回填已产出的助手正文，绝不丢回复
    if (!stateSummary.reply && (stateSummary.status === 'idle' || stateSummary.status === 'input-required') && policy.mainHome) {
      const diskHist = await localHistoryAsync({
        mainHome: policy.mainHome,
        spaceId: policy.spaceId,
        sessionId,
        lastMessages: 6,
      })
      stateSummary.reply = diskReply(diskHist, beforeSeq, stateSummary.seq)
    }

    return {
      status: 200,
      body: {
        ok: true,
        mode: 'sync',
        deliveryMode,
        status: stateSummary.status === 'idle' ? 'completed' : stateSummary.status,
        timedOut: stateSummary.timedOut,
        pendingInput: stateSummary.pendingInput,
        pendingInputDetails,
        spaceId: policy.spaceId,
        sessionId,
        createdNew,
        forkedFrom,
        workspaceId: attachedWorkspaceId,
        cwd: effectiveCwd || null,
        modelApplied,
        ...role,
        presetApplied,
        controlsApplied,
        toolGateApplied,
        contextApplied,
        modelIgnoredNotice,
        requestId,
        afterSeq: stateSummary.seq,
        reply: stateSummary.reply || '',
        error: stateSummary.error || null,
      },
    }
  }

  if (route === '/internal/delegate/status' && method === 'POST') {
    const sessionId = String(body?.sessionId || '').trim()
    if (!sessionId) return { status: 400, body: { ok: false, error: '缺少 sessionId' } }
    const waitMs = Math.max(0, Math.min(600_000, Number(body?.waitMs) || 0))
    const afterSeq = Number.isFinite(Number(body?.afterSeq)) ? Number(body.afterSeq) : -1
    const ac = new AbortController()
    if (!Number.isSafeInteger(afterSeq) || afterSeq < -1 || Object.is(afterSeq, -0)) {
      return { status: 400, body: { ok: false, error: 'afterSeq 必须是不小于 -1 的整数' } }
    }
    const summary = await readDelegateState(ctrl, sessionId, afterSeq, waitMs, ac.signal)
    const pendingInputDetails = summary.status === 'input-required'
      ? inspectPendingInputDetails(ctx, sessionId)
      : []
    if (!waitMs && summary.status === 'idle' && !summary.reply && summary.seq > afterSeq && typeof ctrl.events === 'function') {
      const page = await ctrl.events({ address: { kind: 'session', sessionId }, throughSeq: summary.seq, maxMessages: 6 }, ac.signal)
      summary.reply = summarizeControllerState({ output: page }, afterSeq).reply
    }
    const diskHist = policy.mainHome
      ? await localHistoryAsync({
          mainHome: policy.mainHome,
          spaceId: policy.spaceId,
          sessionId,
          lastMessages: Number(body?.lastMessages) || 6,
        })
      : null
    if (!summary.reply && (summary.status === 'idle' || summary.status === 'input-required')) summary.reply = diskReply(diskHist, afterSeq, summary.seq)

    return {
      status: 200,
      body: {
        ok: true,
        spaceId: policy.spaceId,
        sessionId,
        status: summary.status,
        timedOut: summary.timedOut,
        pendingInput: summary.pendingInput,
        pendingInputDetails,
        afterSeq: summary.seq,
        reply: summary.reply || '',
        error: summary.error || null,
        title: diskHist?.title || null,
        recentMessages: diskHist?.recentMessages || [],
      },
    }
  }

  if (route === '/internal/delegate/respond' && method === 'POST') {
    const sessionId = String(body?.sessionId || '').trim()
    if (!sessionId) return { status: 400, body: { ok: false, error: '缺少 sessionId' } }
    const eventId = String(body?.eventId || '').trim()
    const gw = ctx?.get?.('typertGateway') || ctx?.typertGateway

    const waitAfterMs = Number.isFinite(Number(body?.waitMs)) ? Math.max(0, Math.min(600_000, Number(body.waitMs))) : 0
    const beforeSeq = summarizeControllerState(await ctrl.state({ sessionId }, new AbortController().signal)).seq

    const finishRespond = async (basePayload) => {
      if (isRouteHidden(policy)) return hiddenRouteResponse()
      if (waitAfterMs <= 0) return { status: 200, body: { ok: true, ...basePayload } }
      const ac = new AbortController()
      const after = await readDelegateState(ctrl, sessionId, beforeSeq, waitAfterMs, ac.signal)
      if (isRouteHidden(policy)) return hiddenRouteResponse()
      const nextPending = after.status === 'input-required' ? inspectPendingInputDetails(ctx, sessionId) : []
      if (!after.reply && (after.status === 'idle' || after.status === 'input-required') && policy.mainHome) {
        const diskHist = await localHistoryAsync({ mainHome: policy.mainHome, spaceId: policy.spaceId, sessionId, lastMessages: 6 })
        after.reply = diskReply(diskHist, beforeSeq, after.seq)
      }
      return {
        status: 200,
        body: {
          ok: true,
          ...basePayload,
          status: after.status === 'idle' ? 'completed' : after.status,
          timedOut: after.timedOut,
          pendingInput: after.pendingInput,
          pendingInputDetails: nextPending,
          afterSeq: after.seq,
          reply: after.reply || '',
          error: after.error || null,
        },
      }
    }

    // 1. 优先处理挂起的 typertGateway 远端交互事件（approval/request 或 user-questions/request）
    if (gw?.pendingRemoteEvents && typeof gw.pendingRemoteEvents.values === 'function') {
      let targetPending = null
      for (const p of gw.pendingRemoteEvents.values()) {
        if (String(p?.frame?.agentId) !== sessionId) continue
        if (!eventId || String(p.id) === eventId || String(p.frame?.eventId) === eventId) {
          targetPending = p
          break
        }
      }
      if (targetPending) {
        if (isRouteHidden(policy)) return hiddenRouteResponse()
        const evName = String(targetPending.frame?.event || '')
        if (evName === 'approval/request' && body?.userApproved !== true) {
          // Q8 安全红线：权限审批绝不静默放行，必须透传用户明确同意
          return {
            status: 403,
            body: {
              ok: false,
              requiresUserApproval: true,
              eventId: String(targetPending.id || ''),
              event: evName,
              payload: targetPending.frame?.request ?? targetPending.frame?.payload ?? null,
              error: '该待处理事件为权限审批（approval/request），严禁主对话静默放行。请先将审批详情呈现给用户，获得明确同意后再携带 userApproved: true 回应。',
            },
          }
        }
        if (typeof gw.settleRemoteEvent === 'function') {
          gw.settleRemoteEvent(targetPending, { kind: 'result', value: body?.response ?? body?.answer })
          return finishRespond({ settled: true, eventId: String(targetPending.id || ''), event: evName })
        }
      }
    }

    // 2. 兼容已转为 continued 的计时提问（ctx.userQuestions.answer）
    const uq = ctx?.get?.('userQuestions') || ctx?.userQuestions
    const agentsSvc = ctx?.get?.('agents') || ctx?.agents
    const liveAgent = agentsSvc?.get?.(sessionId)
    if (uq && typeof uq.answer === 'function' && liveAgent && body?.callId) {
      if (isRouteHidden(policy)) return hiddenRouteResponse()
      const accepted = uq.answer(liveAgent, body.callId, body?.answer ?? body?.response)
      return finishRespond({ settled: Boolean(accepted), via: 'userQuestions.answer' })
    }

    return {
      status: 404,
      body: { ok: false, error: '未找到对应的挂起审批或提问事件（可能已超时或已被处理）', pendingInputDetails: inspectPendingInputDetails(ctx, sessionId) },
    }
  }

  if (route === '/internal/delegate/abort' && method === 'POST') {
    const sessionId = String(body?.sessionId || '').trim()
    if (!sessionId) return { status: 400, body: { ok: false, error: '缺少 sessionId' } }
    const fnName = ['cancel', 'abort', 'interrupt', 'stop'].find(name => typeof ctrl[name] === 'function')
    if (!fnName) return { status: 503, body: { ok: false, error: '当前版本未提供中止方法' } }
    try {
      const result = await ctrl[fnName]({ sessionId })
      if (result?.accepted === false) throw new Error('中止请求未被接受')
    } catch (err) {
      return { status: 409, body: { ok: false, error: String(err?.message || err) } }
    }
    return {
      status: 200,
      body: {
        ok: true,
        spaceId: policy.spaceId,
        sessionId,
        message: '已向目标会话发送中止信号',
      },
    }
  }

  return { status: 404, body: { ok: false, error: `未知内部委托路由: ${route}` } }
}

/**
 * Outer Q50 gate: hiding can be switched on at any moment, including while an
 * authenticated delegate/status/respond call is in flight. Re-check both before
 * entry and after the inner handler resolves; a newly hidden workspace never
 * returns its in-flight reply, transcript, snapshot or receipt to external AI.
 */
export async function handleSpaceDelegateRoute(opts) {
  const route = opts?.route
  const policy = opts?.policy
  if (route !== '/internal/delegate/peer-check' && isRouteHidden(policy)) return hiddenRouteResponse()
  let out
  try {
    out = await handleSpaceDelegateRouteInner(opts)
  } catch (err) {
    if (route !== '/internal/delegate/peer-check' && isRouteHidden(policy)) return hiddenRouteResponse()
    throw err
  }
  if (route !== '/internal/delegate/peer-check' && isRouteHidden(policy)) return hiddenRouteResponse()
  return out
}

/**
 * 为主 Host 内部调用获取并缓存目标空间 webServer 的认证 Cookie（复用 launchUrl 登录，不干扰前端视图）。
 */
async function ensureSpaceInternalCookie(inst) {
  if (inst._internalCookie) return inst._internalCookie
  if (!inst.launchUrl) return ''
  try {
    const loginRes = await fetch(inst.launchUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
    const rawCookie = loginRes.headers.get('set-cookie') || ''
    const cookie = rawCookie.split(';')[0].trim()
    if (cookie) inst._internalCookie = cookie
    return cookie
  } catch {
    return ''
  }
}

/**
 * 主 Host 侧调用运行中空间内部委托接口的 HTTP 客户端（自动携带空间认证 Cookie 与 x-workspace-token）。
 */
export async function callSpaceInternalDelegate({ hostManager, spaceId, pluginName = 'dsh-isolated-workspaces', subroute, method = 'POST', body = null, timeoutMs = 620_000, origin = null }) {
  const inst = hostManager?.instances?.get?.(spaceId)
  if (!inst || !inst.origin || !inst.mcpProxyToken || !['running', 'keepalive'].includes(inst.state)) {
    throw new Error(`目标空间 "${spaceId}" 当前未运行，无法调用内部委托通道`)
  }
  const url = `${inst.origin}/${pluginName}/internal/delegate/${subroute.replace(/^\/+/, '')}`
  // 委托会话创建/续聊：把可信来源（根对话）随请求交给目标空间落盘；绝不采用 body 中已有的自称 __origin。
  let payload = body
  if (subroute.replace(/^\/+/, '') === 'run' && body && typeof body === 'object' && !Array.isArray(body)) {
    const { __origin: _ignored, ...rest } = body
    const trusted = trustedOrigin(origin)
    payload = trusted ? { ...rest, __origin: trusted } : rest
  }
  const sendOnce = async (cookie) => {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        method, redirect:'error',
        headers: {
          'x-workspace-token': inst.mcpProxyToken,
          ...(cookie ? { cookie } : {}),
          ...(payload ? { 'content-type': 'application/json' } : {}),
        },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: ac.signal,
      })
      const text = await res.text()
      let data = null
      try { data = JSON.parse(text) } catch {}
      return { res, text, data }
    } finally {
      clearTimeout(timer)
    }
  }

  let cookie = await ensureSpaceInternalCookie(inst)
  let { res, text, data } = await sendOnce(cookie)
  if (res.status === 401 && inst.launchUrl) {
    inst._internalCookie = ''
    cookie = await ensureSpaceInternalCookie(inst)
    ;({ res, text, data } = await sendOnce(cookie))
  }
  if (!res.ok) {
    throw new Error(data?.error || `目标空间返回 HTTP ${res.status}: ${text.slice(0, 200)}`)
  }
  if (data?.ok !== true) throw new Error(data?.error || '目标空间未返回有效的委托响应')
  return data
}
