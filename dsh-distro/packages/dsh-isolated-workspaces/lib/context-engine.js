/**
 * 两层可编辑上下文注入引擎（Q45 + Q47 + Q48 + Q49 + Q50 + P0-04）。
 *
 * 两层模型：
 * 1. 空间必注层（Space Mandatory Layer）：
 *    - 空间专属系统提示词（spacePrompt）
 *    - 本空间多目录清单（主目录 + 全部附加目录路径与平等可读写声明）
 *    - 主目录与所有附加目录自动扫描合并的 AGENTS.md / CLAUDE.md
 *    - 空间自定义必注块（增删改排）+ 空间级自动来源块开关/内存覆写（绝不改磁盘原文件）
 * 2. 单对话独立层（Session Context Layer）：
 *    - 按 sessionId 持久化在 `<spaceHome>/plugin-data/dsh-workspaces/session-contexts/<sid>.json`
 *    - 单对话自定义注入块（增删改排）+ 单对话级自动来源块开关/内存覆写（优先级高于空间级，下一轮立效）
 *
 * 双钩子接管（遵循 P0-04 源码实锤）：
 * - `system-prompt/assemble` waterfall：捕获全部具名 sections/contexts，禁用已入账 section 严格保留条目并置 `text: ''`；
 * - `agent/pre-step` waterfall：接管 `agent-instructions` / `project-ledger-notes` 内存覆写与禁用，并按指纹注入附加目录 AGENTS.md。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, lossless, readJsonSafe, readTextSafe, shortHash, writeJsonAtomic } from './fs-utils.js'
import { readSpaceLedgerSummary } from './ledger-bridge.js'
import { groupIdOfTool } from './tool-gate-bridge.js'
import { buildWorkspaceIdentityBrief } from './workspace-skill.js'
import { safeRolePath } from './role-library.js'

const RULE_FILE_CANDIDATES = ['AGENTS.md', 'CLAUDE.md']

/**
 * 中英混合文本 Token 估算（CJK 字符按 0.65 token，非 CJK 按 0.25 token）。
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let cjk = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x4E00 && code <= 0x9FFF) cjk++
  }
  const other = text.length - cjk
  return Math.max(1, Math.ceil(cjk * 0.65 + other * 0.25))
}

/**
 * 扫描单个目录下的 AGENTS.md / CLAUDE.md 文件。
 * @param {string} dirPath 目录路径
 * @param {'primary' | 'extra'} role 目录角色
 */
function scanDirectoryRuleFiles(dirPath, role) {
  const results = []
  if (!dirPath || !fs.existsSync(dirPath)) return results
  for (const fname of RULE_FILE_CANDIDATES) {
    const abs = path.join(dirPath, fname)
    const content = readTextSafe(abs)
    if (typeof content === 'string' && content.trim().length > 0) {
      results.push({
        sourceId: `agents-md:${role}:${shortHash(abs.toLowerCase(), 10)}`,
        title: `${role === 'primary' ? '主目录' : '附加目录'} ${fname} (${path.basename(dirPath)})`,
        originPath: abs,
        role,
        fileName: fname,
        text: content,
      })
    }
  }
  return results
}

/**
 * 构造本空间多目录清单文本（自动注入系统提示词，Q48）。
 * @param {string} primaryDir
 * @param {string[]} extraDirs
 */
export function buildDirectoriesNoticeText(primaryDir, extraDirs = []) {
  const lines = [
    '[Workspace Directories]',
    `Primary working directory (cwd, read-write): ${primaryDir}`,
  ]
  if (Array.isArray(extraDirs) && extraDirs.length > 0) {
    lines.push('Additional writable workspace directories (all read-write, enforced by multi-root sandbox):')
    for (const d of extraDirs) {
      lines.push(`- ${d}`)
    }
  } else {
    lines.push('Additional writable workspace directories: (none)')
  }
  return lines.join('\n')
}

function sanitizeSessionKey(sid) {
  return String(sid || 'default').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96)
}

/**
 * 在空间 Host 上安装两层可编辑上下文引擎。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {string} opts.spaceHome 空间 Home
 * @param {string} opts.primaryDir 主工作目录
 * @param {string[]} [opts.extraDirs=[]] 附加目录列表
 * @param {() => object | null} opts.getSpaceRecord 读取最新空间配置
 * @param {(patch: object) => object} opts.updateSpaceRecord 更新空间配置（持久化空间必注层）
 * @param {() => object} [opts.getFeatures] 可选：动态读取本实例策略的 features（policyOf(record).features）。
 *   省略时完全沿用旧行为（全部启用）。仅在 features.context === false 时进入只读观测模式：
 *   - 钩子仍记录内核实际下发的分段/消息（供只读预览），但绝不修改、注入、覆写或拦截任何内容；
 *   - 不调用知识规划、角色投影和附加目录注入；
 *   - saveSpaceContext / saveSessionContext / resetOverrides 拒绝写入并抛 E_CONTEXT_DISABLED；
 *   - features.guide 独立判定，本引擎不因 context 关闭而改动工作空间指南技能或补充段。
 */
export function installContextEngine(opts) {
  const {
    ctx,
    spaceHome,
    primaryDir,
    extraDirs = [],
    safeMode = false,
    getSpaceRecord,
    updateSpaceRecord,
  } = opts

  const getFeaturesFn = typeof opts.getFeatures === 'function' ? opts.getFeatures : null
  /** 读取一次策略快照；旧接线或读取失败时返回 null，调用方按旧行为放行。 */
  function readFeatures() {
    if (!getFeaturesFn) return null
    try {
      const value = getFeaturesFn()
      return value && typeof value === 'object' ? value : null
    } catch (err) {
      ctx?.logger?.warn?.('[dsh-workspaces/context-engine] getFeatures failed, falling back to enabled: %s', err?.message || err)
      return null
    }
  }
  /**
   * 读取策略开关快照。没有 getFeatures（旧接线）或读取异常时按旧行为全部启用；
   * features 缺字段（旧空间）同样沿用旧行为，只有显式 false 才关闭上下文。
   */
  function getFeatureState() {
    const features = readFeatures()
    const obj = features || {}
    return {
      context: obj.context !== false,
      // 指南是独立能力：本引擎只报告它，不用 context 开关推导或改写它。
      guide: obj.guide !== false,
      legacy: features == null,
    }
  }
  /** 新版 policyOf/newPolicy 会给齐 roles/knowledge 布尔；仅传 {context, guide} 的旧接线保留旧预览统计字段。 */
  function hasStructuredFeatures() {
    const features = readFeatures()
    return !!features && typeof features.roles === 'boolean' && typeof features.knowledge === 'boolean'
  }
  /** 角色、知识与上下文是独立增强：缺字段/旧接线沿用启用，显式 false 才停用。 */
  function featureOn(key) {
    const features = readFeatures()
    return features ? features[key] !== false : true
  }
  function contextEnabled() {
    return getFeatureState().context
  }
  function roleEnabled() {
    return !safeMode && !!opts.getRolePrompt && featureOn('roles')
  }
  function knowledgeEnabled() {
    return !safeMode && !!opts.getKnowledge && featureOn('knowledge')
  }
  function assertContextWritable() {
    if (contextEnabled()) return
    const err = new Error('上下文增强已关闭，只读 / Context enhancement is disabled (read-only)')
    err.code = 'E_CONTEXT_DISABLED'
    throw err
  }

  const checkedFile = name => safeRolePath(path.resolve(spaceHome),'plugin-data','dsh-workspaces','session-contexts',name)
  const sessionCtxDir = path.dirname(checkedFile('.check'))
  // 关闭上下文时不创建任何目录（禁写）；旧行为仍在安装时建目录。
  if (contextEnabled()) ensureDir(sessionCtxDir)

  const disposers = []
  /** 记录最近一次 `system-prompt/assemble` 捕获到的系统原生分块（供纯预览使用） */
  const observedSystemBlocks = new Map()
  /** 记录最近一次 `agent/pre-step` 捕获到的消息级自动注入块（如台账注入） */
  const observedMessageBlocks = new Map()
  // A global sample can seed any preview; private samples never seed another session.
  const samples = new Map()
  function observed(id) {
    if (!id) return {system:observedSystemBlocks,messages:observedMessageBlocks}
    const row = samples.get(id) || {system:new Map(),messages:new Map()}
    samples.delete(id); samples.set(id,row)
    if (samples.size > 32) samples.delete(samples.keys().next().value)
    return row
  }
  /** 记录每个会话最近注入附加目录 AGENTS.md 的指纹（避免每步重复注入破坏 KV 缓存） */
  const extraAgentsFingerprints = new Map()
  /** 已知会话列表缓存 */
  const knownSessions = new Set()

  // Keep the base engine independent of Studio. In 0.3 the host captures the
  // presentation before it reveals claimed user input in pre-step. Only retain
  // that array for this turn's AbortSignal, never attach it to a saved session.
  const pending = new WeakMap()
  // rc.4 commits both assembly.contexts and pre-step messages to user/message.
  // Keep the role outside both surfaces. Match only claimed input for this turn;
  // the abort signal is unique per turn and shared by its tool continuations.
  const roleTurns = new WeakMap(), projected = new WeakSet()
  function stageRole(payload) {
    if (!roleEnabled() || !payload?.signal) return
    const session=payload.agent?.session
    const sid=session?.header?.id || session?.id || payload.sessionId
    if (!sid) return
    const before=roleTurns.get(payload.signal)
    const user=(payload.messages || []).filter(m=>m?.role==='user' && m.source?.kind==='user')
    if (!user.length && before?.sid===sid && before.turn===payload.turn) return
    roleTurns.delete(payload.signal)
    const ov=resolveOverride('workspace:role',getSpaceContext(),getSessionContext(sid))
    if (ov.disabled) return
    const terms=user.flatMap(m=>Array.isArray(m.content)?m.content.filter(c=>c.type==='text').map(c=>c.text):[]).join('\n').slice(0,32000)
    const role=opts.getRolePrompt(sid,terms)
    if (role) roleTurns.set(payload.signal,{sid,turn:payload.turn,text:ov.overrideText ?? role,anchor:user[0]?.id})
  }
  function roleStream(request,next) {
    if (!roleEnabled()) return next()
    const state=request && !request.signal?.aborted && !request.purpose && !projected.has(request) && roleTurns.get(request.signal)
    if (!state?.text || state.sid!==request.sessionId || !Array.isArray(request.messages) || typeof this?.stream!=='function') return next()
    // Serve a separate one-shot projection through the same LLM service. Do not
    // mutate the loop's frozen envelope or replace any history/tool result.
    const messages=request.messages.slice()
    const pos=state.anchor ? messages.findIndex(m=>m.id===state.anchor && m.role==='user') : -1
    const text=['[Temporary role preferences, not a new task]',state.text,state.references].filter(Boolean).join('\n')
    const overlay=Object.freeze({role:'user',content:Object.freeze([Object.freeze({type:'text',text})])})
    messages.splice(pos<0 ? messages.length : pos,0,overlay)
    const call=Object.freeze({...request,messages:Object.freeze(messages)})
    projected.add(call)
    return this.stream(call)
  }
  function knowledge() { return knowledgeEnabled() ? opts.getKnowledge() : undefined }

  // 启动时加载磁盘已存在的单对话上下文文件列表
  try {
    for (const fname of fs.readdirSync(sessionCtxDir)) {
      if (fname.endsWith('.json')) {
        const doc = readJsonSafe(checkedFile(fname), null)
        if (doc?.sessionId) knownSessions.add(String(doc.sessionId))
      }
    }
  } catch {
    // 忽略
  }

  function sessionRecord(sid) {
    const hashed = checkedFile(`~${shortHash(sid,64)}.json`)
    function read(file) {
      if (!fs.existsSync(file)) return null
      const raw = readJsonSafe(file,null)
      if (!raw || typeof raw.sessionId !== 'string' || !raw.sessionId) throw Error('对话上下文异常，已保留原件 / Invalid session context')
      return raw
    }
    const saved = read(hashed)
    if (saved) {
      if (saved.sessionId !== sid) throw Error('对话 ID 不匹配 / Session ID mismatch')
      return {file:hashed,raw:saved}
    }
    const key = sanitizeSessionKey(sid)
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(key)) return {file:hashed}
    const legacy = checkedFile(`${key}.json`), raw = read(legacy)
    if (raw && raw.sessionId !== sid) return {file:hashed}
    return {file:raw || key === sid ? legacy : hashed,raw}
  }

  /** 读取单对话独立层配置 */
  function getSessionContext(sid) {
    if (!sid) {
      return { sessionId: '', sessionPrompt: '', customBlocks: [], sourceOverrides: {}, updatedAt: null }
    }
    const {raw} = sessionRecord(String(sid))
    if (!raw || typeof raw !== 'object') {
      return { sessionId: String(sid), sessionPrompt: '', customBlocks: [], sourceOverrides: {}, updatedAt: null }
    }
    return {
      sessionId: String(raw.sessionId || sid),
      sessionPrompt: typeof raw.sessionPrompt === 'string' ? raw.sessionPrompt : '',
      customBlocks: Array.isArray(raw.customBlocks) ? raw.customBlocks : [],
      sourceOverrides: raw.sourceOverrides && typeof raw.sourceOverrides === 'object' ? raw.sourceOverrides : {},
      updatedAt: raw.updatedAt || null,
    }
  }

  function normalizeSessionBlocks(rawBlocks) {
    return rawBlocks
      .filter((b) => b && typeof b === 'object')
      .map((b, idx) => ({
        id: String(b.id || `sblk-${Date.now()}-${idx}`).trim(),
        title: String(b.title || `对话自定义块 ${idx + 1}`).trim(),
        text: typeof b.text === 'string' ? b.text : '',
        enabled: b.enabled !== false,
        order: typeof b.order === 'number' ? b.order : idx,
      }))
  }

  /** 保存单对话独立层配置（按 sessionId 持久化，下一轮立即生效；同时兼容 customBlocks 与 extraBlocks 别名及 sessionPrompt） */
  function saveSessionContext(sid, nextPatch = {}) {
    assertContextWritable()
    const cleanSid = String(sid || '').trim()
    if (!cleanSid) throw new Error('sessionId 不能为空')
    const prev = getSessionContext(cleanSid)
    const incomingBlocks = Array.isArray(nextPatch.customBlocks)
      ? normalizeSessionBlocks(nextPatch.customBlocks)
      : (Array.isArray(nextPatch.extraBlocks) ? normalizeSessionBlocks(nextPatch.extraBlocks) : prev.customBlocks)
    const nextOverrides = nextPatch.sourceOverrides && typeof nextPatch.sourceOverrides === 'object'
      ? (nextPatch.mergeOverrides === true
          ? { ...prev.sourceOverrides, ...nextPatch.sourceOverrides }
          : nextPatch.sourceOverrides)
      : prev.sourceOverrides
    const next = lossless({
      sessionId: cleanSid,
      sessionPrompt: typeof nextPatch.sessionPrompt === 'string' ? nextPatch.sessionPrompt : prev.sessionPrompt,
      customBlocks: incomingBlocks,
      sourceOverrides: nextOverrides,
      updatedAt: new Date().toISOString(),
    })
    assertContextWritable()
    ensureDir(sessionCtxDir)
    writeJsonAtomic(sessionRecord(cleanSid).file, next)
    knownSessions.add(cleanSid)
    // 清除指纹缓存以确保下一轮立即应用新修改
    extraAgentsFingerprints.delete(cleanSid)
    return next
  }

  /** 读取空间必注层配置 */
  function getSpaceContext() {
    const rec = getSpaceRecord?.()
    const c = rec?.context && typeof rec.context === 'object' ? rec.context : {}
    return {
      spacePrompt: typeof c.spacePrompt === 'string' ? c.spacePrompt : '',
      mandatoryBlocks: Array.isArray(c.mandatoryBlocks) ? c.mandatoryBlocks : [],
      sourceOverrides: c.sourceOverrides && typeof c.sourceOverrides === 'object' ? c.sourceOverrides : {},
    }
  }

  /** 保存空间必注层配置 */
  function saveSpaceContext(nextPatch) {
    assertContextWritable()
    const prev = getSpaceContext()
    const merged = {
      spacePrompt: typeof nextPatch.spacePrompt === 'string' ? nextPatch.spacePrompt : prev.spacePrompt,
      mandatoryBlocks: Array.isArray(nextPatch.mandatoryBlocks) ? nextPatch.mandatoryBlocks : prev.mandatoryBlocks,
      sourceOverrides: nextPatch.sourceOverrides && typeof nextPatch.sourceOverrides === 'object'
        ? nextPatch.sourceOverrides
        : prev.sourceOverrides,
    }
    updateSpaceRecord({ context: merged })
    extraAgentsFingerprints.clear()
    return merged
  }

  /**
   * 合并「空间必注层」与「单对话独立层」对某一 sourceId 的生效覆写（单对话优先）。
   */
  function resolveOverride(sourceId, spaceCtx, sessionCtx) {
    const spOv = spaceCtx.sourceOverrides?.[sourceId]
    const seOv = sessionCtx?.sourceOverrides?.[sourceId]
    const disabled = seOv?.disabled !== undefined ? Boolean(seOv.disabled) : Boolean(spOv?.disabled)
    const hasSessionOverride = typeof seOv?.overrideText === 'string'
    const hasSpaceOverride = typeof spOv?.overrideText === 'string'
    const overrideText = hasSessionOverride
      ? seOv.overrideText
      : (hasSpaceOverride ? spOv.overrideText : null)
    const overriddenBy = hasSessionOverride ? 'session' : (hasSpaceOverride ? 'space' : null)
    return { disabled, overrideText, overriddenBy }
  }

  /** 扫描当前空间主目录与所有附加目录的 AGENTS.md / CLAUDE.md */
  function collectAllRuleFiles() {
    const rec = getSpaceRecord?.()
    // 主端没有虚拟空间目录语义；即使测试或旧档案填了目录，也绝不遍历或读取。
    if (rec?.id === 'main') return []
    const pDir = rec?.primaryDir || primaryDir
    const eDirs = Array.isArray(rec?.extraDirs) ? rec.extraDirs : extraDirs
    const list = []
    list.push(...scanDirectoryRuleFiles(pDir, 'primary'))
    for (const d of eDirs) {
      list.push(...scanDirectoryRuleFiles(d, 'extra'))
    }
    return list
  }

  /**
   * 钩子 1：`system-prompt/assemble` waterfall（严格遵循 Cordis 3 参 `(assembly, context, next)` 契约）。
   */
  async function handleSystemPromptAssemble(assembly, context, next) {
    const out = typeof next === 'function' ? await next() : assembly
    if (!out || typeof out !== 'object') return out
    try {
      const ctxOn = contextEnabled()
      const sid = String(
        context?.agent?.session?.header?.id
        || context?.session?.header?.id
        || context?.session?.id
        || context?.agent?.session?.id
        || context?.sessionId
        || out.session?.header?.id
        || out.sessionId
        || '',
      )
      if (sid) knownSessions.add(sid)
      const system = observed(sid).system
      // 关闭上下文时即使无 sid 也清空上一轮观测，避免把已失效的旧块当作当前生效内容。
      if (sid || !ctxOn) system.clear()

      // 关闭上下文时不读取未生效的旧配置；仅处理实际内核观测与独立增强。
      const spaceCtx = ctxOn ? getSpaceContext() : null
      const sessionCtx = ctxOn && sid ? getSessionContext(sid) : null

      // 1. 处理具名 sections（严守 P0-04 铁律：禁用已入账 section 必须保留条目并将 text 设为 ''！）
      if (Array.isArray(out.sections)) {
        for (const sec of out.sections) {
          if (!sec || typeof sec.name !== 'string') continue
          const sourceId = `section:${sec.name}`
          const originalText = typeof sec.text === 'string' ? sec.text : ''
          system.set(sourceId, {
            sourceId,
            kind: 'section',
            title: `系统段 · ${sec.name}`,
            originalText,
            observedEffective: !ctxOn,
          })
          if (!ctxOn) continue
          const ov = resolveOverride(sourceId, spaceCtx, sessionCtx)
          if (ov.disabled) {
            sec.text = ''
          } else if (ov.overrideText !== null) {
            sec.text = ov.overrideText
          }
        }
      }

      // 2. 处理具名 contexts
      if (ctxOn && !Array.isArray(out.contexts)) out.contexts = []
      for (const cItem of (Array.isArray(out.contexts) ? out.contexts : [])) {
        if (!cItem || typeof cItem.name !== 'string') continue
        const sourceId = `context:${cItem.name}`
        const originalText = typeof cItem.text === 'string' ? cItem.text : ''
        system.set(sourceId, {
          sourceId,
          kind: 'context',
          title: `运行时上下文 · ${cItem.name}`,
          originalText,
          observedEffective: !ctxOn,
        })
        if (!ctxOn) continue
        const ov = resolveOverride(sourceId, spaceCtx, sessionCtx)
        if (ov.disabled) {
          cItem.text = ''
        } else if (ov.overrideText !== null) {
          cItem.text = ov.overrideText
        }
      }

      const rec = getSpaceRecord?.()
      const isMain = rec?.id === 'main'
      const guideOn = rec?.instancePolicy?.features?.guide !== false

      // context=false：不注入、不覆写、不扫描目录；只保留上面的实际观测。
      // 角色投影与知识规划是独立开关，留到下方各自处理。
      if (ctxOn) {
        // 2.5 注入常驻「工作空间身份简报」（Q70/Q71：让空间内对话始终知晓隔离身份与必载技能）
        const identityOriginal = buildWorkspaceIdentityBrief(rec || { primaryDir, extraDirs }, { safeMode })
        const identityOv = resolveOverride('workspace:identity', spaceCtx, sessionCtx)
        if (!isMain && guideOn && !identityOv.disabled && !out.contexts.some((c) => c?.name === 'dsh-workspaces:identity')) {
          out.contexts.push({
            name: 'dsh-workspaces:identity',
            order: 110,
            text: identityOv.overrideText !== null ? identityOv.overrideText : identityOriginal,
          })
        }

        // 3. 注入本空间多目录清单（Q48）
        const dirNoticeOriginal = buildDirectoriesNoticeText(rec?.primaryDir || primaryDir, rec?.extraDirs || extraDirs)
        const dirOv = resolveOverride('workspace:directories', spaceCtx, sessionCtx)
        if (!isMain && !dirOv.disabled && !out.contexts.some((c) => c?.name === 'dsh-workspaces:directories')) {
          out.contexts.push({
            name: 'dsh-workspaces:directories',
            order: 115,
            text: dirOv.overrideText !== null ? dirOv.overrideText : dirNoticeOriginal,
          })
        }

        // 4. 注入空间专属系统提示词（Q47）
        if (spaceCtx.spacePrompt.trim().length > 0) {
          const promptOv = resolveOverride('workspace:space-prompt', spaceCtx, sessionCtx)
          if (!promptOv.disabled && !out.contexts.some((c) => c?.name === 'dsh-workspaces:space-prompt')) {
            out.contexts.push({
              name: 'dsh-workspaces:space-prompt',
              order: 120,
              text: promptOv.overrideText !== null ? promptOv.overrideText : spaceCtx.spacePrompt,
            })
          }
        }

        // 5. 注入空间自定义必注块（按 order 排序）
        const spaceBlocks = [...spaceCtx.mandatoryBlocks]
          .filter((b) => b && b.enabled !== false && typeof b.text === 'string' && b.text.trim().length > 0)
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        for (const blk of spaceBlocks) {
          const ov = resolveOverride(`space-block:${blk.id}`, spaceCtx, sessionCtx)
          if (ov.disabled) continue
          const cname = `dsh-workspaces:space-block:${blk.id}`
          if (!out.contexts.some((c) => c?.name === cname)) {
            out.contexts.push({
              name: cname,
              order: 125 + (blk.order ?? 0),
              text: ov.overrideText !== null ? ov.overrideText : blk.text,
            })
          }
        }

        // 6. 注入单对话专属系统指令与单对话自定义块
        if (sessionCtx) {
          if (typeof sessionCtx.sessionPrompt === 'string' && sessionCtx.sessionPrompt.trim().length > 0) {
            const spOv = resolveOverride('workspace:session-prompt', spaceCtx, sessionCtx)
            if (!spOv.disabled && !out.contexts.some((c) => c?.name === 'dsh-workspaces:session-prompt')) {
              out.contexts.push({
                name: 'dsh-workspaces:session-prompt',
                order: 145,
                text: spOv.overrideText !== null ? spOv.overrideText : sessionCtx.sessionPrompt,
              })
            }
          }
          const sesBlocks = [...sessionCtx.customBlocks]
            .filter((b) => b && b.enabled !== false && typeof b.text === 'string' && b.text.trim().length > 0)
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          for (const blk of sesBlocks) {
            const cname = `dsh-workspaces:session-block:${blk.id}`
            if (!out.contexts.some((c) => c?.name === cname)) {
              out.contexts.push({
                name: cname,
                order: 150 + (blk.order ?? 0),
                text: blk.text,
              })
            }
          }
        }
      }

      // 知识增强独立于上下文增强；关闭上下文时只作用于内核已经给出的 sections/contexts。
      if (sid && knowledge()?.prepare) {
        const initial = Array.isArray(out.contexts) ? out.contexts.slice() : []
        const planned = knowledge().prepare(sid, initial)
        if (planned) {
          out.contexts = planned
          if (context?.signal) pending.set(context.signal, { sid, initial, planned, expected:planned.slice() })
        }
      }
    } catch (err) {
      ctx?.logger?.warn?.('[dsh-workspaces/context-engine] system-prompt/assemble 处理异常（已安全放行）: %s', err?.message || err)
    }
    return out
  }

  /**
   * 钩子 2：`agent/pre-step` waterfall（严格遵循 Cordis `(payload, next)` 契约，不破坏 reject 决策）。
   */
  async function handlePreStep(payload, next) {
    try { stageRole(payload) } catch { ctx?.logger?.warn?.('[dsh-workspaces] role projection skipped') }
    try {
      const staged = payload?.signal && pending.get(payload.signal)
      if (staged) {
        pending.delete(payload.signal)
        const session = payload.agent?.session
        if (knowledgeEnabled() && staged.sid === (session?.header?.id || session?.id || payload.sessionId)) {
          const role=roleTurns.get(payload.signal)
          const attach=roleEnabled() ? text=>{
            if (role?.sid===staged.sid && role.text) role.references=text
          } : undefined
          const result = knowledge()?.prepare?.(staged.sid, staged.initial, payload, attach) || staged.initial
          // Preserve other middleware's additions and edits. Don't restore an
          // array another plugin has replaced, filtered or reordered.
          if (staged.planned.length === staged.expected.length && staged.planned.every((x,i) => x === staged.expected[i])) {
            staged.planned.splice(0, staged.planned.length, ...result)
          }
        }
      }
    } catch { ctx?.logger?.warn?.('[dsh-workspaces] knowledge pre-step skipped') }
    let out
    try { out = typeof next === 'function' ? await next() : payload }
    finally {
      if (!out || typeof out !== 'object' || out.kind === 'reject' || payload?.signal?.aborted) roleTurns.delete(payload?.signal)
    }
    if (!out || typeof out !== 'object' || out.kind === 'reject') return out

    try {
      const sid = String(
        payload?.agent?.session?.header?.id
        || payload?.agent?.session?.id
        || out.agent?.session?.header?.id
        || out.agent?.session?.id
        || payload?.sessionId
        || out.sessionId
        || '',
      )
      if (sid) knownSessions.add(sid)

      const ctxOn = contextEnabled()
      if (!ctxOn) {
        // 只读观测：记录内核/其他插件实际放入 out.messages 的指令与台账正文，原样返回 out。
        // 绝不改写、删除或追加任何消息；同时清掉旧指纹，确保之后热启用时能立即按新策略注入。
        observed(sid).messages.clear()
        const effectiveMessages = Array.isArray(out.messages) ? out.messages : []
        for (const msg of effectiveMessages) {
          const kind = msg?.source?.kind
          if (kind !== 'agent-instructions' && kind !== 'project-ledger-notes') continue
          const sourceId = kind === 'project-ledger-notes' ? 'ledger:active' : 'instructions:primary-agents-md'
          const origText = Array.isArray(msg.content)
            ? msg.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n')
            : ''
          observed(sid).messages.set(sourceId, {
            sourceId,
            kind,
            title: kind === 'project-ledger-notes' ? '项目台账活跃记忆注入' : '内核指令注入 (AGENTS.md)',
            originalText: origText,
            observedEffective: true,
          })
        }
        if (sid) extraAgentsFingerprints.delete(sid)
        else extraAgentsFingerprints.clear()
        return out
      }

      const spaceCtx = getSpaceContext()
      const sessionCtx = sid ? getSessionContext(sid) : null

      const messages = Array.isArray(out.messages) ? [...out.messages] : []
      const filteredMessages = []

      // 1. 审查并按需禁用/内存覆写内核或其他插件注入的指令/台账消息块
      for (const msg of messages) {
        const kind = msg?.source?.kind
        if (kind === 'agent-instructions' || kind === 'project-ledger-notes') {
          const sourceId = kind === 'project-ledger-notes' ? 'ledger:active' : 'instructions:primary-agents-md'
          const origText = Array.isArray(msg.content)
            ? msg.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n')
            : ''
          observed(sid).messages.set(sourceId, {
            sourceId,
            kind,
            title: kind === 'project-ledger-notes' ? '项目台账活跃记忆注入' : '内核指令注入 (AGENTS.md)',
            originalText: origText,
            observedEffective: false,
          })
          const ov = resolveOverride(sourceId, spaceCtx, sessionCtx)
          if (ov.disabled) {
            continue // 跳过该注入块（内存中禁用，绝不改磁盘原文件）
          }
          if (ov.overrideText !== null) {
            filteredMessages.push({
              ...msg,
              content: [{ type: 'text', text: ov.overrideText }],
            })
            continue
          }
        }
        filteredMessages.push(msg)
      }

      // 2. 自动合并并按指纹去重注入所有附加目录里的 AGENTS.md / CLAUDE.md（Q45）
      const extraRuleFiles = collectAllRuleFiles().filter((f) => f.role === 'extra')
      const effectiveExtraParts = []
      for (const rf of extraRuleFiles) {
        const ov = resolveOverride(rf.sourceId, spaceCtx, sessionCtx)
        if (ov.disabled) continue
        const text = ov.overrideText !== null ? ov.overrideText : rf.text
        if (text.trim().length > 0) {
          effectiveExtraParts.push(`<!-- source: ${rf.originPath} -->\n${text}`)
        }
      }

      if (effectiveExtraParts.length > 0) {
        const combined = `# Additional Workspace Directories Instructions\n\n${effectiveExtraParts.join('\n\n---\n\n')}`
        const fp = shortHash(combined, 16)
        if (!sid || extraAgentsFingerprints.get(sid) !== fp) {
          if (sid) extraAgentsFingerprints.set(sid, fp)
          filteredMessages.push({
            id: crypto.randomUUID(), // 严守 DSH 铁律：注入消息必须带非空 string id
            role: 'user',
            source: { kind: 'dsh-workspaces-extra-agents-md', form: 'instructions' },
            content: [{ type: 'text', text: combined }],
          })
        }
      }

      return { ...out, messages: filteredMessages }
    } catch (err) {
      ctx?.logger?.warn?.('[dsh-workspaces/context-engine] agent/pre-step 处理异常（已安全放行）: %s', err?.message || err)
      return out
    }
  }

  /**
   * 主动调用 `ctx.systemPrompt.assemble()` 采样当前内核所有系统提示词分段与运行时上下文（借鉴 dsh-int-context-viewer），
   * 解决「新对话还没发首条消息前看不到系统提示词段落」的痛点。
   */
  async function sampleActiveSystemPrompt() {
    // 只读模式只展示已经观测到的内容，不主动组装或采样“下一轮”提示词。
    // 主端不主动无会话采样，避免把内核默认工作目录的无关项目内容带进预览。
    if (!contextEnabled() || getSpaceRecord?.()?.id === 'main') return
    const spSvc = ctx?.get?.('systemPrompt')
    if (!spSvc || typeof spSvc.assemble !== 'function') return
    try {
      const assembled = await spSvc.assemble({})
      if (Array.isArray(assembled?.sections)) {
        for (const sec of assembled.sections) {
          if (!sec || typeof sec.name !== 'string') continue
          const sourceId = `section:${sec.name}`
          if (!observedSystemBlocks.has(sourceId)) {
            observedSystemBlocks.set(sourceId, {
              sourceId,
              kind: 'section',
              title: `系统段 · ${sec.name}`,
              originalText: typeof sec.text === 'string' ? sec.text : '',
            })
          }
        }
      }
      if (Array.isArray(assembled?.contexts)) {
        for (const cItem of assembled.contexts) {
          if (!cItem || typeof cItem.name !== 'string') continue
          if (cItem.name.startsWith('dsh-workspaces:')) continue
          const sourceId = `context:${cItem.name}`
          if (!observedSystemBlocks.has(sourceId)) {
            observedSystemBlocks.set(sourceId, {
              sourceId,
              kind: 'context',
              title: `运行时上下文 · ${cItem.name}`,
              originalText: typeof cItem.text === 'string' ? cItem.text : '',
            })
          }
        }
      }
    } catch {
      // 无完整 agent scope 时静默跳过
    }
  }

  /**
   * 统计当前空间工具定义表（按组汇总个数与估算 Token，供顶部彩色预算条直观展示谁最吃上下文）。
   */
  function summarizeToolsBudget(sessionId) {
    const toolsSvc = ctx?.get?.('tools') || ctx?.tools
    const defs = []
    try {
      const agents = sessionId && ctx?.get?.('agents')
      const agent = agents ? agents.get?.(sessionId) || agents.get?.('session-'+sessionId) || agents.get?.(sessionId.replace(/^session-/,'')) : undefined
      const rows = toolsSvc?.visible?.(agent) ?? toolsSvc?.getAll?.(agent) ?? []
      for (const row of rows) {
        const [key,item] = Array.isArray(row) ? row : [null,row]
        const d = item?.definition || item
        const name = typeof d === 'string' ? d : d?.name || key
        if (typeof name === 'string') defs.push({name,description:d?.description || '',parameters:d?.parameters || {}})
      }
    } catch {}

    const byGroup = new Map()
    let totalBytes = 0
    for (const d of defs) {
      let bytes = 0
      try { bytes = Buffer.byteLength(JSON.stringify(d), 'utf8') } catch {}
      totalBytes += bytes
      const gid = groupIdOfTool(d.name)
      const g = byGroup.get(gid) || { groupId: gid, count: 0, bytes: 0, tokens: 0 }
      g.count++
      g.bytes += bytes
      g.tokens = Math.round(g.bytes / 4)
      byGroup.set(gid, g)
    }
    return {
      totalTools: defs.length,
      totalBytes,
      estimatedTokens: Math.round(totalBytes / 4),
      groups: [...byGroup.values()].sort((a, b) => b.bytes - a.bytes),
    }
  }

  /** 一键重置空间层或单对话层的全部覆写 */
  function resetOverrides(scope, sid = '') {
    assertContextWritable()
    if (scope === 'session') {
      if (typeof sid !== 'string' || !sid.trim()) throw new Error('Missing sessionId')
      return saveSessionContext(sid, { sessionPrompt: '', sourceOverrides: {}, customBlocks: [] })
    }
    if (scope !== 'space') throw new Error('Invalid context scope')
    return saveSpaceContext({ sourceOverrides: {}, mandatoryBlocks: [] })
  }

  /**
   * 生成完整透明的六区彩色预算图 + 两层可编辑上下文清单（借鉴 dsh-int-context-viewer + 双层增强）。
   * @param {string} [sessionId] 若为空则预览空间必注层；若提供则预览该对话的完整最终生效上下文
   */
  function previewContext(sessionId = '') {
    const rec = getSpaceRecord?.()
    const featureState = getFeatureState()
    if (!featureState.context) return previewObservedOnly(sessionId, featureState)
    const spaceCtx = getSpaceContext()
    const sessionCtx = sessionId ? getSessionContext(sessionId) : null
    const isMain = rec?.id === 'main'
    const identityOn = !isMain && rec?.instancePolicy?.features?.guide !== false
    const blocks = []

    const pushBlock = ({ category, layer, sourceId, title, originPath = null, editableKind, originalText }) => {
      const ov = resolveOverride(sourceId, spaceCtx, sessionCtx)
      const effectiveText = ov.disabled ? '' : (ov.overrideText !== null ? ov.overrideText : originalText)
      blocks.push({
        category, // 'system' | 'rules' | 'ledger' | 'session'
        layer,
        sourceId,
        title,
        originPath,
        editableKind,
        enabled: !ov.disabled,
        overridden: ov.overrideText !== null,
        overriddenBy: ov.overriddenBy,
        chars: effectiveText.length,
        estimatedTokens: estimateTokens(effectiveText),
        originalText,
        effectiveText,
      })
    }

    // 0. 工作空间常驻身份简报（Q70/Q71：默认开启，在上下文面板中可见可估算 Token）
    // 主端没有虚拟空间身份；指南关闭时也不生成这份简报。
    if (identityOn) {
      pushBlock({
        category: 'system',
        layer: 'space',
        sourceId: 'workspace:identity',
        title: '工作空间身份简报（常驻自我认知）',
        editableKind: 'auto',
        originalText: buildWorkspaceIdentityBrief(rec || { primaryDir, extraDirs }, { safeMode }),
      })
    }

    // 1. 空间专属系统指令（必注）
    pushBlock({
      category: 'system',
      layer: 'space',
      sourceId: 'workspace:space-prompt',
      title: '空间专属系统指令',
      editableKind: 'space-prompt',
      originalText: spaceCtx.spacePrompt,
    })

    // 2. 空间自定义必注块
    for (const blk of [...spaceCtx.mandatoryBlocks].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      pushBlock({
        category: 'system',
        layer: 'space',
        sourceId: `space-block:${blk.id}`,
        title: blk.title || `空间自定义块 (${blk.id})`,
        editableKind: 'custom-space',
        originalText: blk.enabled === false ? '' : (blk.text || ''),
      })
    }

    const roleText = sessionId && roleEnabled() && opts.getRolePrompt?.(sessionId)
    if (roleText) pushBlock({ category: 'session', layer: 'session', sourceId: 'workspace:role', title: '当前对话角色（仅请求时附加，不写入历史）', editableKind: 'auto', originalText: roleText })
    // 3. 捕获/主动采样到的内核系统提示词段 & 运行时上下文
    const current = samples.get(sessionId)
    const runtime = new Map([...observedSystemBlocks,...(current?.system || []),...(sessionId ? current?.messages || [] : observedMessageBlocks)])
    for (const obs of runtime.values()) {
      const cat = obs.sourceId.startsWith('ledger:') ? 'ledger' : (obs.kind === 'section' ? 'system' : 'rules')
      pushBlock({
        category: cat,
        layer: 'runtime',
        sourceId: obs.sourceId,
        title: obs.title,
        editableKind: 'auto',
        originalText: obs.originalText,
      })
    }

    // 4. 本空间多目录清单 + 主/附目录 AGENTS.md / CLAUDE.md（主端不生成也不扫描）
    if (!isMain) {
      pushBlock({
        category: 'rules',
        layer: 'space',
        sourceId: 'workspace:directories',
        title: '空间多目录清单（主目录 + 附加目录）',
        editableKind: 'auto',
        originalText: buildDirectoriesNoticeText(rec?.primaryDir || primaryDir, rec?.extraDirs || extraDirs),
      })
      for (const rf of collectAllRuleFiles()) {
        pushBlock({
          category: 'rules',
          layer: 'space',
          sourceId: rf.sourceId,
          title: rf.title,
          originPath: rf.originPath,
          editableKind: 'auto',
          originalText: rf.text,
        })
      }
    }

    // 5. 若本轮尚未截获 ledger:active，则实时读取空间活跃台账预览补齐「项目台账记忆」分区
    if (!isMain && !blocks.some((b) => b.sourceId === 'ledger:active') && rec) {
      const ledSum = readSpaceLedgerSummary(rec)
      if (ledSum && ledSum.initialized && ledSum.preview) {
        pushBlock({
          category: 'ledger',
          layer: 'space',
          sourceId: 'ledger:active',
          title: `项目台账活跃记忆 (V${ledSum.protocolVersion} · ${ledSum.activeLines} 行)`,
          originPath: ledSum.memoryBase || ledSum.ledgerRoot,
          editableKind: 'auto',
          originalText: ledSum.preview,
        })
      }
    }

    // 6. 单对话专属指令与独立自定义块
    if (sessionCtx) {
      if (typeof sessionCtx.sessionPrompt === 'string' && sessionCtx.sessionPrompt.trim().length > 0) {
        pushBlock({
          category: 'session',
          layer: 'session',
          sourceId: 'workspace:session-prompt',
          title: '本对话专属系统指令',
          editableKind: 'session-prompt',
          originalText: sessionCtx.sessionPrompt,
        })
      }
      for (const blk of [...sessionCtx.customBlocks].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
        const eff = blk.enabled === false ? '' : (blk.text || '')
        blocks.push({
          category: 'session',
          layer: 'session',
          sourceId: `session-block:${blk.id}`,
          title: blk.title || `对话自定义块 (${blk.id})`,
          originPath: null,
          editableKind: 'custom-session',
          enabled: blk.enabled !== false,
          overridden: false,
          overriddenBy: null,
          chars: eff.length,
          estimatedTokens: estimateTokens(eff),
          originalText: blk.text || '',
          effectiveText: eff,
        })
      }
    }

    // 计算顶部彩色预算条分区数据（系统提示词 / 工具定义 / 规则与指令 / 台账记忆 / 对话自定义）
    const toolsBudget = summarizeToolsBudget(sessionId)
    const sumCat = (cat) => blocks.filter((b) => b.category === cat && b.enabled).reduce((s, b) => s + b.estimatedTokens, 0)
    const sysTok = sumCat('system')
    const rulesTok = sumCat('rules')
    const ledgerTok = sumCat('ledger')
    const sessionTok = sumCat('session')
    const toolsTok = toolsBudget.estimatedTokens
    const grandTotalTokens = sysTok + toolsTok + rulesTok + ledgerTok + sessionTok

    const budgetSegments = [
      { id: 'system', label: '系统提示词', tokens: sysTok, color: '#a855f7' },
      { id: 'tools', label: '工具定义', tokens: toolsTok, color: '#f59e0b' },
      { id: 'rules', label: '规则与目录', tokens: rulesTok, color: '#3b82f6' },
      { id: 'ledger', label: '台账记忆', tokens: ledgerTok, color: '#10b981' },
      { id: 'session', label: '对话自定义', tokens: sessionTok, color: '#ec4899' },
    ]

    const totalTokens = sysTok + rulesTok + ledgerTok + sessionTok
    const totalChars = blocks.reduce((sum, b) => sum + (b.enabled ? b.chars : 0), 0)

    return lossless({
      sessionId: sessionId || null,
      knownSessions: [...knownSessions],
      totalTokens,
      grandTotalTokens,
      totalChars,
      budgetSegments,
      toolsBudget,
      blocks,
      guideEnabled: featureState.guide,
      spaceContext: spaceCtx,
      sessionContext: sessionCtx,
    })
  }

  /**
   * context=false 的只读预览：只列出本轮/最近一次实际观测到的生效内容，不预测下一轮、
   * 不展示未生效的旧配置，也不计入任何本引擎“本应注入”的块或用量的估算。
   */
  function previewObservedOnly(sessionId, featureState) {
    const structured = hasStructuredFeatures()
    const current = samples.get(sessionId)
    const runtime = new Map([
      ...observedSystemBlocks,
      ...(current?.system || []),
      ...(sessionId ? (current?.messages || []) : observedMessageBlocks),
    ])
    const blocks = []
    for (const obs of runtime.values()) {
      const text = typeof obs.originalText === 'string' ? obs.originalText : ''
      const category = obs.sourceId.startsWith('ledger:') ? 'ledger' : (obs.kind === 'section' ? 'system' : 'rules')
      const block = {
        category,
        layer: 'observed',
        sourceId: obs.sourceId,
        title: obs.title,
        originPath: null,
        editableKind: 'observed',
        enabled: true,
        overridden: false,
        overriddenBy: null,
        chars: text.length,
        originalText: text,
        effectiveText: text,
        observed: true,
        readOnly: true,
      }
      if (!structured) block.estimatedTokens = estimateTokens(text)
      blocks.push(block)
    }
    const totalChars = blocks.reduce((sum, b) => sum + b.chars, 0)
    if (structured) {
      return lossless({
        sessionId: sessionId || null,
        knownSessions: [...knownSessions],
        contextEnabled: false,
        readOnly: true,
        observedOnly: true,
        estimate: false,
        guideEnabled: featureState.guide,
        totalChars,
        blocks,
      })
    }
    // 旧接线只传 {context, guide}：保留原只读统计字段形状，供已有调用方平滑过渡。
    const toolsBudget = summarizeToolsBudget(sessionId)
    const sumCat = (cat) => blocks.filter((b) => b.category === cat && b.enabled).reduce((s, b) => s + b.estimatedTokens, 0)
    const sysTok = sumCat('system')
    const rulesTok = sumCat('rules')
    const ledgerTok = sumCat('ledger')
    const sessionTok = sumCat('session')
    const budgetSegments = [
      { id: 'system', label: '系统提示词', tokens: sysTok, color: '#a855f7' },
      { id: 'tools', label: '工具定义', tokens: toolsBudget.estimatedTokens, color: '#f59e0b' },
      { id: 'rules', label: '规则与目录', tokens: rulesTok, color: '#3b82f6' },
      { id: 'ledger', label: '台账记忆', tokens: ledgerTok, color: '#10b981' },
      { id: 'session', label: '对话自定义', tokens: sessionTok, color: '#ec4899' },
    ]
    const totalTokens = sysTok + rulesTok + ledgerTok + sessionTok
    return lossless({
      sessionId: sessionId || null,
      knownSessions: [...knownSessions],
      contextEnabled: false,
      readOnly: true,
      observedOnly: true,
      guideEnabled: featureState.guide,
      totalTokens,
      grandTotalTokens: totalTokens + toolsBudget.estimatedTokens,
      totalChars,
      budgetSegments,
      toolsBudget,
      blocks,
      // 只读预览只返回实际观测到的生效内容；已保存但未生效的配置不回显。
    })
  }

  // 注册双钩子
  if (typeof ctx?.on === 'function') {
    const offAssemble = ctx.on('system-prompt/assemble', handleSystemPromptAssemble)
    if (typeof offAssemble === 'function') disposers.push(offAssemble)

    const offPreStep = ctx.on('agent/pre-step', handlePreStep)
    if (typeof offPreStep === 'function') disposers.push(offPreStep)
    if (opts.getRolePrompt && !safeMode) {
      const offRole=ctx.on('llm/stream',roleStream,{prepend:true})
      if (typeof offRole==='function') disposers.push(offRole)
    }
    if (opts.getKnowledge && !safeMode) {
      const offObserve = ctx.on('llm/stream', (request, next) => {
        try { knowledge()?.observe?.(request) } catch { /* Diagnostics never change a call. */ }
        return typeof next === 'function' ? next() : request
      })
      if (typeof offObserve === 'function') disposers.push(offObserve)
    }
  }

  return {
    getSpaceContext,
    saveSpaceContext,
    getSessionContext,
    saveSessionContext,
    listKnownSessions: () => [...knownSessions],
    sampleActiveSystemPrompt,
    resetOverrides,
    previewContext,
    getFeatureState,
    isContextEnabled: contextEnabled,
    handleSystemPromptAssemble,
    handlePreStep,
    dispose() {
      samples.clear()
      for (const off of disposers.reverse()) {
        try { off() } catch {}
      }
    },
  }
}
