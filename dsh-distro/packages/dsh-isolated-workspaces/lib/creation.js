/**
 * 四种创建入口的统一准备与收尾（Q3–9、Q49、Q63–69）。
 *
 * - prepareCreation({registry, mainHome, input, installAnchor}) 同步返回 registry.create 入参；
 * - finishCreation({registry, mainHome, space, input, installAnchor}) 在 generateSpaceProfile 之后执行一次性复制；
 * - quick/copy 通过 space.creationMode 标记，generator 的凭据守卫据此断开对主 home 凭据的默认读取；
 * - 所有复制只发生在创建完成这一次，之后两个入口都修改当前实例，不再跟随主端（Q2/Q66）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_GROUPS } from './group-policy.js'
import { newPolicy, policyOf } from './instance-policy.js'
import {
  applyOfficialSettingsFromMainOnce,
  applyTemplateAppSettings,
  mergeSpaceAppSettingsRows,
  readMainLlmConfigs,
  readSpacePiAiProviders,
} from './generator.js'
import { portableValue } from './plugin-settings.js'
import { resolveSpaceHome } from './paths.js'
import {
  normalizeCreationMode,
  normalizeIsolationMode,
  normalizeIsolationOptions,
} from './registry.js'
import { writeFileAtomic, readJsonSafe } from './fs-utils.js'
import { createResourceCenter } from './resource-center.js'
import { createCenterActions } from './center-actions.js'

const own = (obj, key) => obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const clone = value => value === undefined ? undefined : structuredClone(value)
const given = (input, key) => input && input[key] !== undefined

function blankModels() {
  return {
    allowed: [],
    defaultModel: null,
    allowSubagentOtherModels: false,
    subagentAllowedModels: [],
    defaultParams: {},
  }
}

function resolveMode(input) {
  const explicit = normalizeCreationMode(input?.creationMode)
  if (explicit) return explicit
  if (input?.copyFrom || input?.cloneFromSpaceId) return 'copy'
  if (input?.templateRef || input?.templateName) return 'template'
  if (input?.quick === true) return 'quick'
  return 'custom'
}

function accountReuseConfirmed(input) {
  return input?.confirmAccountReuse === true || input?.reuseMainAccount === true || input?.accountReuse === true
}

function portableEnv(env) {
  const out = {}
  if (!isRecord(env)) return out
  const secretKey = /(?:^|[_.-])(?:api[_.-]?key|access[_.-]?key|secret|token|password|passwd|credential|auth|cookie|session|private[_.-]?key)(?:$|[_.-])/i
  for (const [key, value] of Object.entries(env)) {
    if (typeof key !== 'string' || !key.trim()) continue
    if (secretKey.test(key.trim())) continue
    if (!['string', 'number', 'boolean'].includes(typeof value)) continue
    const text = String(value)
    if (portableValue(text)) out[key.trim()] = text
  }
  return out
}

function cleanLedger(raw, fallbackAutoInit) {
  const src = isRecord(raw) ? raw : {}
  return {
    mode: src.mode === 'isolated-subdir' ? 'isolated-subdir' : 'shared-primary',
    protocol: src.protocol === 'v4' ? 'v4' : 'v3',
    autoInit: typeof src.autoInit === 'boolean' ? src.autoInit : fallbackAutoInit,
    // 唯一数据家另分配：复制/模板不沿用源空间的台账子目录名。
    customMemoryRoot: null,
  }
}

function cleanContext(raw) {
  const src = isRecord(raw) ? raw : {}
  return {
    spacePrompt: typeof src.spacePrompt === 'string' ? src.spacePrompt : '',
    mandatoryBlocks: Array.isArray(src.mandatoryBlocks) ? clone(src.mandatoryBlocks) : [],
    sourceOverrides: isRecord(src.sourceOverrides) ? clone(src.sourceOverrides) : {},
  }
}

function sanitizeProviderConfig(rawCfg) {
  if (!isRecord(rawCfg)) return null
  const out = {}
  for (const key of ['displayName', 'name', 'api', 'baseURL', 'apiKeyEnv']) {
    if (typeof rawCfg[key] === 'string' && rawCfg[key].trim() && portableValue(rawCfg[key].trim())) {
      out[key] = rawCfg[key].trim()
    }
  }
  if (isRecord(rawCfg.compat) && portableValue(rawCfg.compat)) out.compat = clone(rawCfg.compat)
  if (Array.isArray(rawCfg.models)) {
    out.models = rawCfg.models.map(item => {
      if (typeof item === 'string') return { id: item.trim(), name: item.trim() }
      if (!isRecord(item)) return null
      const id = String(item.id || item.model || item.name || '').trim()
      if (!id) return null
      const model = { id, name: String(item.name || id) }
      for (const key of ['contextWindow', 'maxTokens']) {
        if (Number.isFinite(Number(item[key])) && Number(item[key]) > 0) model[key] = Number(item[key])
      }
      if (Array.isArray(item.input)) model.input = item.input.filter(x => x === 'text' || x === 'image')
      if (item.reasoningEfforts !== undefined && portableValue(item.reasoningEfforts)) model.reasoningEfforts = clone(item.reasoningEfforts)
      if (isRecord(item.compat) && portableValue(item.compat)) model.compat = clone(item.compat)
      return model
    }).filter(Boolean)
  }
  return Object.keys(out).length ? out : null
}

function filterProviders(providers, allowedModels) {
  if (!isRecord(providers)) return {}
  const allowed = (Array.isArray(allowedModels) ? allowedModels : [])
    .filter(x => typeof x === 'string' && x.includes('/'))
  const unrestricted = allowed.length === 0
  const out = {}
  for (const [providerId, rawCfg] of Object.entries(providers)) {
    if (!isRecord(rawCfg)) continue
    if (unrestricted) {
      const sanitized = sanitizeProviderConfig(rawCfg)
      if (sanitized) out[providerId] = sanitized
      continue
    }
    const models = Array.isArray(rawCfg.models) ? rawCfg.models : []
    const kept = models.filter(item => {
      const modelId = typeof item === 'string' ? item : (item?.id || item?.model || item?.name || '')
      return typeof modelId === 'string' && allowed.includes(`${providerId}/${modelId}`)
    })
    const hasDirectMatch = allowed.some(key => key.startsWith(`${providerId}/`))
    if (kept.length === 0 && !(models.length === 0 && hasDirectMatch)) continue
    const sanitized = sanitizeProviderConfig(models.length ? { ...rawCfg, models: kept } : rawCfg)
    if (sanitized) out[providerId] = sanitized
  }
  return out
}

/** 复制主端同名引用时只读取常规文件，跳过联接、硬链接与异常大文件。 */
function readRegularUnder(rootDir, relPath, maxBytes = 2 * 1024 * 1024) {
  try {
    const root = path.resolve(rootDir)
    const stRoot = fs.lstatSync(root)
    if (stRoot.isSymbolicLink() || !stRoot.isDirectory()) return null
    let cur = root
    const parts = relPath.split(/[\\/]/)
    for (let i = 0; i < parts.length; i++) {
      cur = path.join(cur, parts[i])
      const st = fs.lstatSync(cur)
      if (st.isSymbolicLink()) return null
      if (i === parts.length - 1) {
        if (!st.isFile() || st.nlink !== 1 || st.size > maxBytes) return null
        const text = fs.readFileSync(cur, 'utf8')
        return text.includes('\0') ? null : text
      }
      if (!st.isDirectory()) return null
    }
  } catch {}
  return null
}

function resolveMainAgentsHome(mainHome) {
  const env = process.env.DSH_AGENTS_HOME
  if (typeof env === 'string' && env.trim()) return path.resolve(env)
  const resolved = path.resolve(mainHome)
  const defaultMain = path.join(os.homedir(), '.dsh')
  const same = process.platform === 'win32'
    ? resolved.toLowerCase() === defaultMain.toLowerCase()
    : resolved === defaultMain
  if (same) return path.join(os.homedir(), '.agents')
  // 临时/自定义 mainHome：优先实例家内的 .agents，其次与真实家目录同构的兄弟 .agents。
  const candidates = [path.join(resolved, '.agents'), path.join(path.dirname(resolved), '.agents')]
  return candidates.find(root => readRegularUnder(root, 'AGENTS.md') !== null) || candidates[0]
}

function copyGlobalInstructions({ sourceRoot, sourceAgentsHome, spaceHome }) {
  const copied = []
  const jobs = [
    { srcRoot: sourceRoot, rel: 'AGENTS.md', destRel: 'AGENTS.md' },
    { srcRoot: sourceAgentsHome, rel: 'AGENTS.md', destRel: path.join('.agents', 'AGENTS.md') },
  ]
  for (const job of jobs) {
    if (!job.srcRoot) continue
    const text = readRegularUnder(job.srcRoot, job.rel)
    if (text === null) continue
    const dest = path.join(spaceHome, job.destRel)
    try {
      const before = fs.lstatSync(path.dirname(dest), { throwIfNoEntry: false })
      if (before?.isSymbolicLink()) continue
      if (!before) fs.mkdirSync(path.dirname(dest), { recursive: true })
      writeFileAtomic(dest, text)
      copied.push(job.destRel.replace(/\\/g, '/'))
    } catch {}
  }
  return copied
}

function prepareQuick(input) {
  const policy = newPolicy(isRecord(input.instancePolicy) ? input.instancePolicy : {})
  const isolationMode = normalizeIsolationMode(input.isolationMode) === 'isolated' ? 'isolated' : 'normal'
  // 快速创建不读取/复制主端模型、账号、插件或插件配置；只保留空白出厂骨架。
  return {
    name: String(input.name || '').trim(),
    primaryDir: input.primaryDir,
    extraDirs: [],
    creationMode: 'quick',
    instancePolicy: policy,
    models: blankModels(),
    plugins: [],
    pluginConfigsSnapshot: {},
    allowedGroups: [...DEFAULT_GROUPS],
    allowedSkills: [],
    allowedLocalTools: [],
    sharedPluginData: [],
    guideSkillExtra: '',
    env: {},
    ledger: { mode: 'shared-primary', protocol: 'v3', autoInit: false },
    context: { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} },
    templateRef: null,
    experienceMode: 'classic',
    studioDisabled: [],
    isolationMode,
    isolationOptions: normalizeIsolationOptions({
      ...(isRecord(input.isolationOptions) ? input.isolationOptions : {}),
      initialCredentialsSnapshot: false,
      inheritPluginConfigsOnCreate: false,
    }),
    keepAlive: false,
    reuseMainAccount: false,
  }
}

function prepareCopy(registry, input) {
  const sourceId = String(input.copyFrom || input.cloneFromSpaceId || '').trim()
  const source = sourceId ? registry.get(sourceId) : null
  if (!source) throw new Error(`复制源空间不存在 / Copy source not found: ${sourceId || '(missing)'}`)
  if (typeof input.primaryDir !== 'string' || !input.primaryDir.trim()) {
    throw new Error('从已有空间复制必须重新选择主工作目录 / Reselect a primary directory when copying')
  }
  const confirmed = accountReuseConfirmed(input)
  const pick = (key, fallback) => given(input, key) ? clone(input[key]) : (own(source, key) ? clone(source[key]) : fallback)
  const models = pick('models', blankModels()) || blankModels()
  // Q69：模型清单照搬；Provider/账号引用只有明确确认后才随复制带入，私有凭据文件永不复制。
  if (!confirmed && isRecord(models)) {
    delete models.customProviders
    delete models.spaceCustomProviders
  }
  const isolationMode = normalizeIsolationMode(given(input, 'isolationMode') ? input.isolationMode : source.isolationMode) === 'isolated'
    ? 'isolated' : 'normal'
  const rawIsoOpts = {
    ...(isRecord(source.isolationOptions) ? clone(source.isolationOptions) : {}),
    ...(isRecord(input.isolationOptions) ? clone(input.isolationOptions) : {}),
  }
  // 不自动复制主端私有凭据快照；只有用户显式确认并显式给了 true 才保留该创建选项。
  rawIsoOpts.initialCredentialsSnapshot = confirmed && input.isolationOptions?.initialCredentialsSnapshot === true
  if (confirmed && isolationMode === 'isolated' && input.isolationOptions?.credentialsPolicy === undefined) {
    // 确认复用账号引用时用只读主凭据回退，而不是复制任何 Key。
    rawIsoOpts.credentialsPolicy = 'layered-ro'
  }
  const ledgerRaw = {
    ...(isRecord(source.ledger) ? source.ledger : {}),
    ...(isRecord(input.ledger) ? input.ledger : {}),
  }
  const snapshot = pick('pluginConfigsSnapshot', {})
  const safeSnapshot = isRecord(snapshot) && portableValue(snapshot) ? snapshot : {}
  return {
    name: String(input.name || `${source.name} (副本)`).trim(),
    primaryDir: input.primaryDir,
    // Q65：项目目录必须重选；不沿用源空间的主/附加目录。
    extraDirs: given(input, 'extraDirs') ? clone(input.extraDirs) : [],
    creationMode: 'copy',
    copyFrom: source.id,
    reuseMainAccount: confirmed,
    instancePolicy: given(input, 'instancePolicy')
      ? newPolicy(input.instancePolicy)
      : newPolicy(policyOf(source)),
    models,
    plugins: pick('plugins', []),
    pluginConfigsSnapshot: safeSnapshot,
    allowedGroups: pick('allowedGroups', [...DEFAULT_GROUPS]),
    allowedSkills: pick('allowedSkills', []),
    allowedLocalTools: pick('allowedLocalTools', []),
    sharedPluginData: pick('sharedPluginData', []),
    guideSkillExtra: pick('guideSkillExtra', ''),
    env: given(input, 'env') ? clone(input.env) : portableEnv(source.env),
    ledger: cleanLedger(ledgerRaw, false),
    context: cleanContext(pick('context', {})),
    templateRef: null,
    experienceMode: given(input, 'experienceMode') ? input.experienceMode : source.experienceMode,
    studioDisabled: pick('studioDisabled', []),
    isolationMode,
    isolationOptions: normalizeIsolationOptions(rawIsoOpts),
    keepAlive: given(input, 'keepAlive') ? Boolean(input.keepAlive) : Boolean(source.keepAlive),
  }
}

function prepareTemplate(registry, input, template) {
  const from = isRecord(template) ? template : {}
  const pick = (key, fallback) => given(input, key) ? clone(input[key]) : (own(from, key) ? clone(from[key]) : fallback)
  const ledgerRaw = {
    ...(isRecord(from.ledger) ? from.ledger : {}),
    ...(isRecord(input.ledger) ? input.ledger : {}),
  }
  return {
    name: String(input.name || '').trim(),
    primaryDir: input.primaryDir,
    extraDirs: pick('extraDirs', []),
    creationMode: 'template',
    instancePolicy: given(input, 'instancePolicy')
      ? newPolicy(input.instancePolicy)
      : (from.instancePolicy !== undefined ? newPolicy(from.instancePolicy) : newPolicy()),
    models: pick('models', blankModels()) || blankModels(),
    plugins: pick('plugins', []),
    pluginConfigsSnapshot: pick('pluginConfigsSnapshot', {}),
    allowedGroups: pick('allowedGroups', [...DEFAULT_GROUPS]),
    allowedSkills: pick('allowedSkills', []),
    allowedLocalTools: pick('allowedLocalTools', []),
    sharedPluginData: pick('sharedPluginData', []),
    guideSkillExtra: pick('guideSkillExtra', ''),
    env: pick('env', {}),
    ledger: cleanLedger(ledgerRaw, false),
    context: cleanContext(pick('context', {})),
    templateRef: template?.name || input.templateRef || input.templateName || null,
    experienceMode: pick('experienceMode', 'classic'),
    studioDisabled: pick('studioDisabled', []),
    isolationMode: normalizeIsolationMode(pick('isolationMode', 'normal')),
    isolationOptions: normalizeIsolationOptions(pick('isolationOptions', {})),
    keepAlive: Boolean(pick('keepAlive', false)),
    ...(typeof input.reuseMainAccount === 'boolean' ? { reuseMainAccount: input.reuseMainAccount } : {}),
  }
}

function prepareCustom(input) {
  const ledgerRaw = isRecord(input.ledger) ? clone(input.ledger) : { mode: 'shared-primary', protocol: 'v3', autoInit: false }
  return {
    id: input.id,
    name: String(input.name || '').trim(),
    primaryDir: input.primaryDir,
    extraDirs: given(input, 'extraDirs') ? clone(input.extraDirs) : [],
    creationMode: 'custom',
    instancePolicy: newPolicy(isRecord(input.instancePolicy) ? input.instancePolicy : {}),
    models: given(input, 'models') ? clone(input.models) : blankModels(),
    plugins: given(input, 'plugins') ? clone(input.plugins) : [],
    pluginConfigsSnapshot: given(input, 'pluginConfigsSnapshot') ? clone(input.pluginConfigsSnapshot) : {},
    allowedGroups: given(input, 'allowedGroups') ? clone(input.allowedGroups) : [...DEFAULT_GROUPS],
    allowedSkills: given(input, 'allowedSkills') ? clone(input.allowedSkills) : [],
    allowedLocalTools: given(input, 'allowedLocalTools') ? clone(input.allowedLocalTools) : [],
    sharedPluginData: given(input, 'sharedPluginData') ? clone(input.sharedPluginData) : [],
    guideSkillExtra: typeof input.guideSkillExtra === 'string' ? input.guideSkillExtra : '',
    env: given(input, 'env') ? clone(input.env) : {},
    ledger: cleanLedger(ledgerRaw, false),
    context: cleanContext(input.context),
    templateRef: null,
    experienceMode: input.experienceMode,
    studioDisabled: given(input, 'studioDisabled') ? clone(input.studioDisabled) : undefined,
    isolationMode: normalizeIsolationMode(input.isolationMode),
    isolationOptions: normalizeIsolationOptions(input.isolationOptions),
    keepAlive: input.keepAlive !== undefined ? Boolean(input.keepAlive) : undefined,
    ...(typeof input.reuseMainAccount === 'boolean' ? { reuseMainAccount: input.reuseMainAccount } : {}),
  }
}

/**
 * 同步准备 registry.create 的入参；不写磁盘，不读取主端凭据/模型文件。
 */
export function prepareCreation({ registry, mainHome, input, installAnchor = null } = {}) {
  if (!registry || typeof registry.get !== 'function') throw new Error('prepareCreation: 缺少 registry')
  const raw = isRecord(input) ? input : {}
  const mode = resolveMode(raw)
  if (mode === 'quick') return prepareQuick(raw)
  if (mode === 'copy') return prepareCopy(registry, raw)
  if (mode === 'template') {
    const templateName = raw.templateRef || raw.templateName
    const template = templateName ? registry.getTemplate(templateName) : null
    if (templateName && !template) throw new Error(`未找到工作空间模板: ${templateName}`)
    return prepareTemplate(registry, raw, template)
  }
  return prepareCustom(raw)
}

function mergeInitialProviders({ mainHome, space, spaceHome, installAnchor, providers }) {
  if (!providers || Object.keys(providers).length === 0) return []
  const existing = readSpacePiAiProviders(spaceHome, installAnchor).providers || {}
  const merged = { ...existing }
  const copied = []
  for (const [id, cfg] of Object.entries(providers)) {
    if (own(merged, id)) continue
    merged[id] = cfg
    copied.push(id)
  }
  if (copied.length > 0) {
    mergeSpaceAppSettingsRows({
      mainHome,
      spaceId: space.id,
      rows: [{ id: 'llm-pi-ai', config: { providers: merged } }],
      installAnchor,
    })
  }
  return copied
}

function seedInitialModelProviders({ registry, mainHome, hostMainHome, space, spaceHome, installAnchor, mode, input }) {
  if (mode === 'quick') return []
  if (mode === 'copy' && space.reuseMainAccount !== true) return []
  const allowed = Array.isArray(space?.models?.allowed) ? space.models.allowed : []
  const profileSourceHome = hostMainHome || registry?.hostMainHome || mainHome
  let sourceProviders = {}
  if (mode === 'copy') {
    const source = registry.get(space.copyFrom)
    if (source) {
      const sourceHome = resolveSpaceHome(mainHome, source.id)
      sourceProviders = readSpacePiAiProviders(sourceHome, installAnchor).providers || {}
    }
    if (Object.keys(sourceProviders).length === 0) {
      sourceProviders = readMainLlmConfigs(profileSourceHome, installAnchor)?.piAiProviders || {}
    }
  } else {
    sourceProviders = readMainLlmConfigs(profileSourceHome, installAnchor)?.piAiProviders || {}
  }
  const filtered = filterProviders(sourceProviders, allowed)
  return mergeInitialProviders({ mainHome, space, spaceHome, installAnchor, providers: filtered })
}

/**
 * 生成完成后的收尾；一次性执行，不注册任何后续跟随。
 */
export function finishCreation({ registry, mainHome, hostMainHome = null, space, input, installAnchor = null } = {}) {
  if (!space?.id) throw new Error('finishCreation: 缺少空间记录')
  const current = (registry?.get?.(space.id)) || space
  const raw = isRecord(input) ? input : {}
  const mode = normalizeCreationMode(raw.creationMode) || normalizeCreationMode(current.creationMode) || 'custom'
  const spaceHome = resolveSpaceHome(mainHome, current.id)
  const profileSourceHome = hostMainHome || registry?.hostMainHome || mainHome
  const result = {
    ok: true,
    spaceId: current.id,
    creationMode: mode,
    officialSettingsApplied: false,
    officialSettingsIds: [],
    instructionsCopied: [],
    templateSettingsApplied: null,
    initialProvidersCopied: [],
  }

  if (mode === 'quick') {
    const official = applyOfficialSettingsFromMainOnce({
      mainHome,
      hostMainHome: profileSourceHome,
      space: current,
      spaceId: current.id,
      installAnchor,
    })
    result.officialSettingsApplied = Boolean(official.applied)
    result.officialSettingsIds = Array.isArray(official.ids) ? official.ids : []
    result.instructionsCopied = copyGlobalInstructions({
      sourceRoot: mainHome,
      sourceAgentsHome: resolveMainAgentsHome(mainHome),
      spaceHome,
    })
    return result
  }

  if (mode === 'template' || mode === 'custom') {
    const templateName = raw.templateRef || raw.templateName || current.templateRef
    const template = mode === 'template' && templateName ? registry?.getTemplate?.(templateName) : null
    const appSettings = isRecord(raw.appSettings) ? raw.appSettings : (template?.appSettings || null)
    if (appSettings && raw.includeTemplateAppSettings !== false) {
      result.templateSettingsApplied = applyTemplateAppSettings({
        mainHome,
        spaceId: current.id,
        appSettings,
        tenantScope: registry?.tenantScope || null,
      })
    }
    result.initialProvidersCopied = seedInitialModelProviders({
      registry, mainHome, hostMainHome: profileSourceHome, space: current, spaceHome, installAnchor, mode, input: raw,
    })
    return result
  }

  if (mode === 'copy') {
    // 复制不携带源会话、项目文件、私有凭据、专属插件/直连 MCP；仅在明确确认账号引用时复制 Provider 定义并以只读方式回退主凭据。
    result.initialProvidersCopied = seedInitialModelProviders({
      registry, mainHome, hostMainHome: profileSourceHome, space: current, spaceHome, installAnchor, mode, input: raw,
    })
    return result
  }
  return result
}

/**
 * 捕获某工作空间当前启用的公共资源池绑定清单（仅含 pool 条目 ID 与 mode，绝不含私密凭据）。
 */
export function captureSpacePoolBindings(mainHome, spaceId) {
  if (!mainHome || !spaceId) return []
  try {
    const file = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-isolated-workspaces', 'resource-center.json')
    const state = readJsonSafe(file, null)
    if (!state || typeof state !== 'object' || !state.bindings || typeof state.bindings !== 'object') return []
    const out = []
    for (const [id, bySpace] of Object.entries(state.bindings)) {
      if (!id.startsWith('pool:') || !bySpace || typeof bySpace !== 'object') continue
      if (!state.entries?.[id]) continue
      const b = bySpace[spaceId]
      if (!b || typeof b !== 'object' || b.removed === true || b.enabled === false) continue
      const mode = ['shared', 'scoped', 'independent'].includes(b.mode) ? b.mode : 'shared'
      out.push({ id, mode })
    }
    return out
  } catch {
    return []
  }
}

/**
 * 在新空间基于模板或复制创建完成后，尽力重放公共池绑定（池条目已删则记录跳过不阻断创建，且永不复制私密凭据）。
 */
export async function replaySpacePoolBindings({ registry, mainHome, space, input = {}, installAnchor = null } = {}) {
  if (!mainHome || !space?.id) return { applied: [], skipped: [] }
  let list = Array.isArray(input.poolBindings) ? input.poolBindings : null
  if (!list) {
    const tplName = input.templateRef || input.templateName || space.templateRef
    const tpl = tplName ? registry?.getTemplate?.(tplName) : null
    if (Array.isArray(tpl?.poolBindings) && tpl.poolBindings.length) {
      list = tpl.poolBindings
    } else if (input.copyFrom || input.cloneFromSpaceId) {
      list = captureSpacePoolBindings(mainHome, input.copyFrom || input.cloneFromSpaceId)
    }
  }
  if (!Array.isArray(list) || list.length === 0) return { applied: [], skipped: [] }
  const center = createResourceCenter({ registry, mainHome, installAnchor })
  const actions = createCenterActions({ registry, mainHome, installAnchor, center })
  const actor = { id: 'main', human: true, hall: true }
  const applied = []
  const skipped = []
  for (const item of list) {
    const id = typeof item?.id === 'string' && item.id.startsWith('pool:') ? item.id : ''
    const mode = ['shared', 'scoped', 'independent'].includes(item?.mode) ? item.mode : 'shared'
    if (!id) continue
    const row = center.get(id, { human: true })
    if (!row) {
      skipped.push({ id, mode, reason: 'missing_from_pool' })
      continue
    }
    try {
      const targetMode = (space.isolationMode === 'isolated' && row.kind === 'plugin' && mode === 'shared') ? 'independent' : mode
      const res = await actions.run({ action: 'bind', id, targetId: space.id, mode: targetMode, confirmed: true }, actor)
      if (res?.ok) applied.push({ id, mode: targetMode })
      else skipped.push({ id, mode: targetMode, reason: res?.code || res?.error || 'bind_failed' })
    } catch (err) {
      skipped.push({ id, mode, reason: err?.code || String(err?.message || err) })
    }
  }
  return { applied, skipped }
}
