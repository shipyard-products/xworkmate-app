/**
 * 工作空间注册表管理模块。
 *
 * 覆盖能力（依据架构 v1 & Q1–Q66）：
 * - 空间 CRUD（支持同一主目录建多个空间，可选共享主目录台账或指定独立台账子目录）
 * - 重命名、克隆空间、归档与解档
 * - 删除空间：仅将 spaceHome 软删移入回收区，绝对不触碰项目目录与项目台账
 * - 脱敏模板 JSON 导出与导入（自动剥离密钥/环境变量敏感项）
 * - 目录丢失检测与重新定位目录（Q63 强自愈）
 */

import crypto from 'node:crypto'
import { DEFAULT_GROUPS } from './group-policy.js'
import { newPolicy } from './instance-policy.js'
import fs from 'node:fs'
import path from 'node:path'
import {
  ensureDir,
  lossless,
  measureDirSize,
  moveDirToTrash,
  writeJsonAtomic,
} from './fs-utils.js'
import {
  canonicalizeDirectory,
  expandHome,
  isValidSpaceId,
  registryFilePath,
  resolveMainHome,
  resolveSpaceHome,
  trashRootDir,
} from './paths.js'
import { assertNoTenantLinkSpecs, assertPathWithinTenant } from './tenant-workspace.js'
import { DEFAULT_DOCS_SCENARIOS_DIR, loadCuratedScenarioDocs } from './scenario-catalog.js'
import {
  assertNoPrototypePollution,
  parseTemplateText,
  portableTemplateToRegistryPayload,
  sanitizeSecretRefs,
  scenarioToWorkspaceTemplate,
  serializeTemplate,
  stripLocalUserPaths,
} from './scenario-format.js'

const REGISTRY_VERSION = 1
const revisions = new WeakMap()
const isRecord = x => x !== null && typeof x === 'object' && !Array.isArray(x)

/** 四种创建入口（Q3–9、Q63–69）。旧记录可没有该字段，不做默认回填。 */
export const CREATION_MODES = Object.freeze(['quick', 'custom', 'template', 'copy'])

/** 仅识别合法创建方式；旧记录/未知值返回 null，由调用方决定兼容路径。 */
export function normalizeCreationMode(raw) {
  return CREATION_MODES.includes(raw) ? raw : null
}

/**
 * 本次创建是否明确要求空白账号（Q4/Q8/Q69）：
 * 快速创建永不复用主端凭据；复制默认也不复用，只有用户明确确认账号引用后才放行。
 * 旧空间没有 creationMode，保持原有行为。
 */
export function hasBlankAccountCreation(space) {
  if (!space || typeof space !== 'object') return false
  if (space.creationMode === 'quick') return true
  if (space.creationMode === 'copy' && space.reuseMainAccount !== true) return true
  return false
}

/**
 * 运行时是否允许读取主 home 的只读凭据回退（绝不复制私有凭据）：
 * - 旧空间（无 creationMode）沿用原规则：普通模式分层回退，隔离模式仅 layered-ro 回退；
 * - quick 永远断开主凭据；
 * - copy 未明确确认复用账号引用时断开；确认后仅恢复普通/分层回退，不搬运私有 Key；
 * - custom/template 按原运行模式规则。
 */
export function allowsMainCredentialFallback(space) {
  if (!space || typeof space !== 'object') return false
  if (hasBlankAccountCreation(space)) return false
  if (normalizeIsolationMode(space.isolationMode) === 'isolated') {
    return normalizeIsolationOptions(space.isolationOptions).credentialsPolicy === 'layered-ro'
  }
  return true
}

function assertLocal(root, file) {
  let cur = root
  for (const part of ['', ...path.relative(root, file).split(path.sep)]) {
    cur = path.join(cur, part)
    const stat = fs.lstatSync(cur, {throwIfNoEntry:false})
    if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink !== 1)) throw Error('工作空间注册表或副本路径包含链接 / Linked registry or workspace path')
  }
}

function readRegistry(root, file) {
  assertLocal(root, file)
  if (!fs.lstatSync(file, {throwIfNoEntry:false})) return {raw:null, revision:null}
  const text = fs.readFileSync(file, 'utf8')
  let raw
  try { raw = JSON.parse(text.replace(/^\uFEFF/,'')) } catch {}
  const invalid = () => { throw Error('注册表损坏或版本不兼容，已停止保存 / Invalid or incompatible workspace registry') }
  if (!isRecord(raw) || !isRecord(raw.spaces) || (raw.version !== undefined && raw.version !== REGISTRY_VERSION) ||
      (raw.templates !== undefined && (!isRecord(raw.templates) || !Object.values(raw.templates).every(isRecord)))) invalid()
  for (const key of ['order','mainEnabledLocalTools','appSettingsSyncTargets','dismissedEventIds','eventHistory']) {
    if (raw[key] !== undefined && !Array.isArray(raw[key])) invalid()
  }
  for (const [id, rec] of Object.entries(raw.spaces)) {
    if (!isValidSpaceId(id) || !isRecord(rec) || (rec.id !== undefined && rec.id !== id) || typeof rec.primaryDir !== 'string' || !rec.primaryDir.trim()) invalid()
    if (rec.models !== undefined && !isRecord(rec.models)) invalid()
    if (rec.instancePolicy !== undefined && !isRecord(rec.instancePolicy)) invalid()
    if (rec.creationMode !== undefined && !CREATION_MODES.includes(rec.creationMode)) invalid()
    if (rec.copyFrom !== undefined && !isValidSpaceId(rec.copyFrom)) invalid()
    if (rec.reuseMainAccount !== undefined && typeof rec.reuseMainAccount !== 'boolean') invalid()
    for (const ids of [rec.plugins,rec.allowedGroups,rec.allowedSkills,rec.allowedLocalTools,rec.sharedPluginData,rec.extraDirs,rec.models?.allowed,rec.models?.subagentAllowedModels]) {
      if (ids !== undefined && (!Array.isArray(ids) || !ids.every(x=>typeof x==='string' && x.trim()))) invalid()
    }
  }
  return {raw, revision:crypto.createHash('sha256').update(text).digest('hex')}
}

/**
 * 隔离模式 6 项折叠高级选项默认配置（依据双模式需求对齐 Q1–Q14）。
 */
export const DEFAULT_ISOLATION_OPTIONS = Object.freeze({
  /** 凭据隔离策略：'isolated-snapshot'（极致文件断连，默认）| 'layered-ro'（分层只读回退主凭据） */
  credentialsPolicy: 'isolated-snapshot',
  /** 创建隔离空间时是否自动拍一次主界面凭据快照（默认 true 保证模型立即可用；false 为纯空凭据） */
  initialCredentialsSnapshot: true,
  /** 插件与 Skills/轻量工具磁盘形态：true（彻底物理复制，默认）| false（轻量软链复用主界面代码包） */
  physicalCopyAssets: true,
  /** 智能冲突避让（自动隔离 playwright 浏览器目录 & 自动分配 opencode-pool 等独立端口，默认 true） */
  smartConflictAvoidance: true,
  /** 创建隔离空间时是否自动继承主界面插件配置与 plugin-data（默认 false，彻底留白，需要时手动同步） */
  inheritPluginConfigsOnCreate: false,
  /** 管理控制面范围：'full'（保留完整控制面含委托与遥测，默认）| 'minimal'（仅保留启停与重载） */
  controlPlaneScope: 'full',
})

/**
 * 规范化工作空间隔离模式。
 * @param {unknown} raw
 * @returns {'normal' | 'isolated'}
 */
export function normalizeIsolationMode(raw) {
  return raw === 'isolated' ? 'isolated' : 'normal'
}

/** 体验与隔离策略独立。旧记录、缺省或未知值不自动开启高级工作台。 */
export function normalizeExperienceMode(raw) {
  return raw === 'studio' ? 'studio' : 'classic'
}

/**
 * 规范化隔离模式 6 项高级选项。
 * @param {unknown} raw
 * @returns {typeof DEFAULT_ISOLATION_OPTIONS}
 */
export function normalizeIsolationOptions(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    credentialsPolicy: src.credentialsPolicy === 'layered-ro' ? 'layered-ro' : 'isolated-snapshot',
    initialCredentialsSnapshot: src.initialCredentialsSnapshot !== false,
    physicalCopyAssets: src.physicalCopyAssets !== false,
    smartConflictAvoidance: src.smartConflictAvoidance !== false,
    inheritPluginConfigsOnCreate: Boolean(src.inheritPluginConfigsOnCreate),
    controlPlaneScope: src.controlPlaneScope === 'minimal' ? 'minimal' : 'full',
  }
}

/**
 * 规范化隔离空间分配的持久化独立端口映射（如 { 'dsh-opencode-pool': 18801 }）。
 * @param {unknown} raw
 * @returns {Record<string, number>}
 */
export function normalizeIsolatedPorts(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim()
    const port = Number(v)
    if (key && Number.isInteger(port) && port >= 1024 && port <= 65535) {
      out[key] = port
    }
  }
  return out
}

// Sharing is an allowlist, not a copy of a local snapshot with selected keys removed.
// Reject unportable entries rather than emptying an allowlist (which may mean unrestricted).
function shareIds(values) {
  return (values || []).map(id => {
    if (typeof id !== 'string' || id.length > 512 || !/^(?:\*|[\p{L}\p{N}_@][\p{L}\p{N}_.:@+\-]*(?:\/[\p{L}\p{N}_@.+-]+)*\*?)$/u.test(id) ||
      /(?:\.\.|:\/|\b(?:sk-|gh[pousr]_|github_pat_|sec_|AKIA|npm_)[\w.-]{8,}|\b(?:ws|session|role)-[a-f0-9]{8}\b|.\S*@\S+\.\w+$)/i.test(id)) {
      throw Error('资源名称含本地路径或疑似私有标识，已取消分享')
    }
    return id
  })
}

/**
 * 生成默认的空间唯一 ID（如 ws-8位随机十六进制）。
 * @returns {string}
 */
export function generateSpaceId() {
  return `ws-${crypto.randomBytes(4).toString('hex')}`
}

/**
 * 规范化空间专属自定义模型 Provider 配置列表（绝不存明文 API Key，仅存凭据引用名 apiKeyEnv）。
 */
function normalizeCustomProviders(list) {
  if (!Array.isArray(list)) return []
  const out = []
  const seen = new Set()
  const validApis = new Set(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'])
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const id = String(item.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
    if (!id || seen.has(id)) continue
    seen.add(id)
    const api = validApis.has(item.api) ? item.api : 'openai-completions'
    const baseURL = String(item.baseURL || item.baseUrl || '').trim()
    const displayName = String(item.displayName || item.name || id).trim()
    const apiKeyEnv = String(item.apiKeyEnv || `SPACE_LLM_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`).trim()
    const rawModels = Array.isArray(item.models) ? item.models : []
    const models = []
    const seenMod = new Set()
    for (const m of rawModels) {
      const mid = typeof m === 'string' ? m.trim() : String(m?.id || m?.model || '').trim()
      if (!mid || seenMod.has(mid)) continue
      seenMod.add(mid)
      const ctxWin = Number(m?.contextWindow)
      const maxTok = Number(m?.maxTokens)
      models.push({
        id: mid,
        name: typeof m === 'object' && m?.name ? String(m.name).trim() : mid,
        ...(Number.isFinite(ctxWin) && ctxWin > 0 ? { contextWindow: ctxWin } : { contextWindow: 128000 }),
        ...(Number.isFinite(maxTok) && maxTok > 0 ? { maxTokens: maxTok } : { maxTokens: 16384 }),
        input: Array.isArray(m?.input) && m.input.length > 0 ? m.input.filter((x) => x === 'text' || x === 'image') : ['text', 'image'],
      })
    }
    out.push({ id, displayName, api, baseURL, apiKeyEnv, models })
  }
  return out
}

/**
 * 规范化空间记录字段，补齐缺省值，保证结构一致。
 * @param {object} raw 原始空间配置
 * @returns {object}
 */
export function normalizeSpaceRecord(raw) {
  const now = new Date().toISOString()
  const extraDirs = Array.isArray(raw.extraDirs)
    ? [...new Set(raw.extraDirs.filter((d) => typeof d === 'string' && d.trim().length > 0))]
    : []
  const plugins = Array.isArray(raw.plugins)
    ? [...new Set(raw.plugins.filter((p) => typeof p === 'string' && p.trim().length > 0))]
    : []
  const allowedGroups = Array.isArray(raw.allowedGroups)
    ? [...new Set(raw.allowedGroups.filter((g) => typeof g === 'string' && g.trim().length > 0))]
    : []
  const allowedSkills = Array.isArray(raw.allowedSkills)
    ? [...new Set(raw.allowedSkills.filter((s) => typeof s === 'string' && s.trim().length > 0))]
    : []
  const allowedLocalTools = Array.isArray(raw.allowedLocalTools)
    ? [...new Set(raw.allowedLocalTools.filter((t) => typeof t === 'string' && t.trim().length > 0))]
    : []
  const sharedPluginData = Array.isArray(raw.sharedPluginData)
    ? [...new Set(raw.sharedPluginData.filter((p) => typeof p === 'string' && p.trim().length > 0))]
    : []
  const guideSkillExtra = typeof raw.guideSkillExtra === 'string' ? raw.guideSkillExtra : ''

  const modelsRaw = raw.models && typeof raw.models === 'object' ? raw.models : {}
  const allowedModels = Array.isArray(modelsRaw.allowed)
    ? [...new Set(modelsRaw.allowed.filter((m) => typeof m === 'string' && m.trim().length > 0))]
    : []
  const defaultModel = typeof modelsRaw.defaultModel === 'string' && modelsRaw.defaultModel.trim().length > 0
    ? modelsRaw.defaultModel.trim()
    : (allowedModels[0] || null)
  const allowSubagentOtherModels = Boolean(modelsRaw.allowSubagentOtherModels)
  const subagentAllowedModels = Array.isArray(modelsRaw.subagentAllowedModels)
    ? [...new Set(modelsRaw.subagentAllowedModels.filter((m) => typeof m === 'string' && m.trim().length > 0))]
    : []

  const ledgerRaw = raw.ledger && typeof raw.ledger === 'object' ? raw.ledger : {}
  const ledgerMode = ledgerRaw.mode === 'isolated-subdir' ? 'isolated-subdir' : 'shared-primary'
  const ledgerProtocol = ledgerRaw.protocol === 'v4' ? 'v4' : 'v3'

  const contextRaw = raw.context && typeof raw.context === 'object' ? raw.context : {}
  const isolationMode = normalizeIsolationMode(raw.isolationMode)
  const isolationOptions = normalizeIsolationOptions(raw.isolationOptions)
  const isolatedPorts = normalizeIsolatedPorts(raw.isolatedPorts)
  const envRaw = raw.env && typeof raw.env === 'object' ? raw.env : {}
  const cleanEnv = {}
  for (const [k, v] of Object.entries(envRaw)) {
    if (typeof k === 'string' && k.trim().length > 0 && v !== undefined && v !== null) {
      cleanEnv[k.trim()] = String(v)
    }
  }
  const creationMode = normalizeCreationMode(raw.creationMode)
  const hasInstancePolicy = Object.prototype.hasOwnProperty.call(raw, 'instancePolicy') &&
    raw.instancePolicy !== undefined && raw.instancePolicy !== null

  return lossless({
    id: raw.id,
    name: String(raw.name || raw.id || '未命名工作空间').trim(),
    primaryDir: String(raw.primaryDir || '').trim(),
    extraDirs,
    ledger: {
      mode: ledgerMode,
      customMemoryRoot: ledgerMode === 'isolated-subdir' && typeof ledgerRaw.customMemoryRoot === 'string'
        ? ledgerRaw.customMemoryRoot.trim()
        : null,
      protocol: ledgerProtocol,
      autoInit: ledgerRaw.autoInit !== false,
    },
    plugins,
    pluginConfigsSnapshot: raw.pluginConfigsSnapshot && typeof raw.pluginConfigsSnapshot === 'object'
      ? raw.pluginConfigsSnapshot
      : {},
    allowedGroups,
    allowedSkills,
    allowedLocalTools,
    sharedPluginData,
    guideSkillExtra,
    models: {
      allowed: allowedModels,
      defaultModel,
      allowSubagentOtherModels,
      subagentAllowedModels,
      ...(Array.isArray(modelsRaw.spaceCustomProviders) && modelsRaw.spaceCustomProviders.length > 0
        ? {
            spaceCustomProviders: [...new Set(modelsRaw.spaceCustomProviders.filter((p) => typeof p === 'string' && p.trim().length > 0))],
          }
        : {}),
      ...(Array.isArray(modelsRaw.customProviders) && modelsRaw.customProviders.length > 0
        ? {
            customProviders: normalizeCustomProviders(modelsRaw.customProviders),
          }
        : {}),
      defaultParams: modelsRaw.defaultParams && typeof modelsRaw.defaultParams === 'object'
        ? modelsRaw.defaultParams
        : {},
    },
    env: cleanEnv,
    context: {
      spacePrompt: typeof contextRaw.spacePrompt === 'string' ? contextRaw.spacePrompt : '',
      mandatoryBlocks: Array.isArray(contextRaw.mandatoryBlocks) ? contextRaw.mandatoryBlocks : [],
      sourceOverrides: contextRaw.sourceOverrides && typeof contextRaw.sourceOverrides === 'object'
        ? contextRaw.sourceOverrides
        : {},
    },
    templateRef: typeof raw.templateRef === 'string' && raw.templateRef.trim().length > 0
      ? raw.templateRef.trim()
      : null,
    ...(typeof raw.scenarioId === 'string' && raw.scenarioId.trim().length > 0
      ? { scenarioId: raw.scenarioId.trim() }
      : {}),
    experienceMode: normalizeExperienceMode(raw.experienceMode),
    studioDisabled: ['dashboard','presets','flows','knowledge'].filter(k=>Array.isArray(raw.studioDisabled) && raw.studioDisabled.includes(k)),
    isolationMode,
    isolationOptions,
    ...(Object.keys(isolatedPorts).length > 0 ? { isolatedPorts } : {}),
    keepAlive: Boolean(raw.keepAlive),
    archived: Boolean(raw.archived),
    // 旧记录不含 instancePolicy 时保持完全无字段，由 policyOf() 沿用旧版 manage/open 语义。
    ...(hasInstancePolicy ? { instancePolicy: newPolicy(raw.instancePolicy) } : {}),
    ...(creationMode ? { creationMode } : {}),
    ...(creationMode === 'copy' && typeof raw.copyFrom === 'string' && raw.copyFrom.trim()
      ? { copyFrom: raw.copyFrom.trim() }
      : {}),
    ...(typeof raw.reuseMainAccount === 'boolean' ? { reuseMainAccount: raw.reuseMainAccount } : {}),
    ...(typeof raw.tenantId === 'string' && raw.tenantId.trim() ? { tenantId: raw.tenantId.trim() } : {}),
    ...(typeof raw.accountId === 'string' && raw.accountId.trim() ? { accountId: raw.accountId.trim() } : {}),
    ...(raw.autoProvisioned === true ? { autoProvisioned: true } : {}),
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || now,
  })
}

/**
 * 工作空间注册表管理器。
 */
export class WorkspaceRegistry {
  /**
   * @param {object} [opts]
   * @param {string} [opts.mainHome] 主 DSH Home 路径
   * @param {string} [opts.hostMainHome] 宿主运行时主 DSH Home（多租户模式下与租户 storageRoot/.dsh-home 解耦）
   * @param {object} [opts.ctx] Cordis Context
   * @param {object | null} [opts.tenantScope] 可选多租户/账号隔离范围
   */
  constructor(opts = {}) {
    this.tenantScope = opts.tenantScope || null
    this.docsDir = opts.docsDir || DEFAULT_DOCS_SCENARIOS_DIR
    if (this.tenantScope?.workspacesRoot) {
      const lexicalRoot = path.resolve(this.tenantScope.workspacesRoot)
      this.filePath = assertPathWithinTenant(lexicalRoot, path.join(lexicalRoot, '.registry', 'registry.json'))
      this.storageRoot = path.dirname(path.dirname(this.filePath))
      this.mainHome = path.join(this.storageRoot, '.dsh-home')
      const explicitHostHome = (typeof opts.hostMainHome === 'string' && opts.hostMainHome.trim())
        ? opts.hostMainHome
        : ((typeof opts.mainHome === 'string' && opts.mainHome.trim()) ? opts.mainHome : null)
      this.hostMainHome = explicitHostHome
        ? path.resolve(expandHome(explicitHostHome))
        : resolveMainHome({ ctx: opts.ctx })
      this.trashDir = assertPathWithinTenant(this.storageRoot, path.join(this.storageRoot, '.registry', '_trash'))
      assertLocal(this.storageRoot, this.filePath)
    } else {
      this.mainHome = resolveMainHome({ explicitHome: opts.mainHome, ctx: opts.ctx })
      this.hostMainHome = (typeof opts.hostMainHome === 'string' && opts.hostMainHome.trim())
        ? path.resolve(expandHome(opts.hostMainHome))
        : this.mainHome
      this.storageRoot = this.mainHome
      for (const id of ['dsh-workspaces','dsh-isolated-workspaces']) assertLocal(this.mainHome,path.join(this.mainHome,'plugin-data',id,'registry.json'))
      this.filePath = registryFilePath(this.mainHome)
      this.trashDir = trashRootDir(this.mainHome)
    }
  }

  _matchesScope(rec) {
    if (!this.tenantScope) return true
    if (rec?.tenantId && rec.tenantId !== this.tenantScope.tenantId) return false
    if (rec?.accountId && rec.accountId !== this.tenantScope.accountId) return false
    return true
  }

  _assertWithinScope(dirPath) {
    if (!this.tenantScope?.enforceRoot || !this.tenantScope?.workspacesRoot) return dirPath
    return assertPathWithinTenant(this.tenantScope.workspacesRoot, dirPath)
  }

  /**
   * 从磁盘读取完整注册表文档（缺失时返回空注册表，不抛错）。
   * @returns {{ version: number, updatedAt: string | null, spaces: Record<string, object>, order: string[], templates: Record<string, object> }}
   */
  load() {
    const {raw,revision} = readRegistry(this.storageRoot,this.filePath)
    const track = doc => { revisions.set(doc, revision); return doc }
    if (!raw) {
      return track({
        version: REGISTRY_VERSION,
        updatedAt: null,
        spaces: {},
        order: [],
        templates: {},
        mainEnabledLocalTools: [],
        appSettingsSyncTargets: [],
        dismissedEventIds: [],
        eventHistory: [],
      })
    }
    const spaces = {}
    if (raw.spaces && typeof raw.spaces === 'object') {
      for (const [id, rec] of Object.entries(raw.spaces)) {
        if (isValidSpaceId(id) && rec && typeof rec === 'object') {
          spaces[id] = normalizeSpaceRecord({ ...rec, id })
        }
      }
    }
    const order = Array.isArray(raw.order)
      ? [...new Set(raw.order.filter((id) => Object.hasOwn(spaces,id)))]
      : Object.keys(spaces)
    for (const id of Object.keys(spaces)) {
      if (!order.includes(id)) order.push(id)
    }
    const templates = raw.templates && typeof raw.templates === 'object' ? raw.templates : {}
    // 仅补齐体验模式，不重新生成旧模板的 savedAt 或丢弃其他字段。
    for (const tpl of Object.values(templates)) {
      if (tpl && typeof tpl === 'object') tpl.experienceMode = normalizeExperienceMode(tpl.experienceMode)
    }
    const mainEnabledLocalTools = Array.isArray(raw.mainEnabledLocalTools)
      ? [...new Set(raw.mainEnabledLocalTools.filter((t) => typeof t === 'string' && t.trim().length > 0))]
      : []
    const appSettingsSyncTargets = Array.isArray(raw.appSettingsSyncTargets)
      ? [...new Set(raw.appSettingsSyncTargets.filter((id) => Object.hasOwn(spaces,id)))]
      : []
    const dismissedEventIds = Array.isArray(raw.dismissedEventIds)
      ? [...new Set(raw.dismissedEventIds.filter((id) => typeof id === 'string' && id.trim().length > 0))]
      : []
    const eventHistory = Array.isArray(raw.eventHistory)
      ? raw.eventHistory.filter((item) => item && typeof item === 'object' && item.at).slice(-200)
      : []
    return track({
      version: REGISTRY_VERSION,
      updatedAt: raw.updatedAt || null,
      spaces,
      order,
      templates,
      mainEnabledLocalTools,
      appSettingsSyncTargets,
      dismissedEventIds,
      eventHistory,
    })
  }

  /**
   * 原子保存注册表文档。
   * @param {object} doc 注册表文档
   */
  save(doc) {
    const payload = {
      version: REGISTRY_VERSION,
      updatedAt: new Date().toISOString(),
      order: doc.order,
      spaces: doc.spaces,
      templates: doc.templates || {},
      mainEnabledLocalTools: Array.isArray(doc.mainEnabledLocalTools) ? doc.mainEnabledLocalTools : [],
      appSettingsSyncTargets: Array.isArray(doc.appSettingsSyncTargets) ? doc.appSettingsSyncTargets : [],
      dismissedEventIds: Array.isArray(doc.dismissedEventIds) ? doc.dismissedEventIds : [],
      eventHistory: Array.isArray(doc.eventHistory) ? doc.eventHistory.slice(-200) : [],
    }
    assertLocal(this.storageRoot,this.filePath)
    ensureDir(path.dirname(this.filePath))
    const lock = this.filePath + '.lock'
    try { fs.mkdirSync(lock) } catch (err) {
      if (err.code === 'EEXIST') throw Error('注册表正在保存，请重试 / Registry busy; retry')
      throw err
    }
    try {
      const {raw,revision} = readRegistry(this.storageRoot,this.filePath)
      if ((revisions.get(doc) ?? null) !== revision) throw Error('注册表已被修改，请重新读取 / Registry changed; reload before saving')
      // Preserve extension metadata not owned by this release, but never merge back deleted spaces.
      const next = {...raw,...payload}
      writeJsonAtomic(this.filePath,next)
      revisions.set(doc,crypto.createHash('sha256').update(JSON.stringify(next,null,2)+'\n').digest('hex'))
    } finally { fs.rmdirSync(lock) }
  }

  /** 读取变更审批中心历史记录（倒序：最新在前） */
  getEventHistory(limit = 100) {
    const list = this.load().eventHistory || []
    const max = Math.max(1, Math.min(200, Number(limit) || 100))
    return list.slice(-max).reverse()
  }

  /** 记录一条变更审批操作历史（永久可追溯，最多保留最近 200 条） */
  recordEventHistory(entry) {
    if (!entry || typeof entry !== 'object') return null
    const doc = this.load()
    const item = {
      id: `eh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      eventId: String(entry.eventId || ''),
      spaceId: entry.spaceId || null,
      spaceName: entry.spaceName || null,
      category: String(entry.category || 'general'),
      severity: String(entry.severity || 'info'),
      title: String(entry.title || entry.eventId || '变更审批操作'),
      actionId: String(entry.actionId || ''),
      actionLabel: String(entry.actionLabel || entry.actionId || ''),
      message: String(entry.message || ''),
      at: entry.at || new Date().toISOString(),
    }
    const next = Array.isArray(doc.eventHistory) ? doc.eventHistory.slice() : []
    next.push(item)
    doc.eventHistory = next.slice(-200)
    this.save(doc)
    return item
  }

  /** 清空过往审批历史记录 */
  clearEventHistory() {
    const doc = this.load()
    doc.eventHistory = []
    this.save(doc)
    return []
  }

  /** 读取大厅审批中心已忽略的事件 ID 列表 */
  getDismissedEventIds() {
    return this.load().dismissedEventIds || []
  }

  /** 标记某事件 ID 为已忽略/已审批 */
  dismissEvent(eventId) {
    const id = String(eventId || '').trim()
    if (!id) return this.getDismissedEventIds()
    const doc = this.load()
    const next = new Set(doc.dismissedEventIds || [])
    next.add(id)
    doc.dismissedEventIds = [...next].slice(-500)
    this.save(doc)
    return doc.dismissedEventIds
  }

  /** 清空所有已忽略事件记录（重新检查全部事件） */
  resetDismissedEvents() {
    const doc = this.load()
    doc.dismissedEventIds = []
    this.save(doc)
    return []
  }

  /** 读取主界面一键同步 App 设置的目标工作空间名单 */
  getAppSettingsSyncTargets() {
    return this.load().appSettingsSyncTargets || []
  }

  /** 保存主界面一键同步 App 设置的目标工作空间名单 */
  setAppSettingsSyncTargets(spaceIds) {
    const doc = this.load()
    doc.appSettingsSyncTargets = Array.isArray(spaceIds)
      ? [...new Set(spaceIds.filter((id) => Object.hasOwn(doc.spaces,id)))]
      : []
    this.save(doc)
    return doc.appSettingsSyncTargets
  }

  /** 读取主界面启用的轻量 JS 工具白名单（Q78） */
  getMainEnabledLocalTools() {
    return this.load().mainEnabledLocalTools || []
  }

  /** 更新主界面启用的轻量 JS 工具白名单（Q78） */
  setMainEnabledLocalTools(names) {
    const doc = this.load()
    doc.mainEnabledLocalTools = Array.isArray(names)
      ? [...new Set(names.filter((t) => typeof t === 'string' && t.trim().length > 0))]
      : []
    this.save(doc)
    return doc.mainEnabledLocalTools
  }

  /**
   * 列出所有空间（按 order 排序，可过滤是否包含已归档空间）。
   * @param {object} [opts]
   * @param {boolean} [opts.includeArchived=true]
   * @returns {object[]}
   */
  list(opts = {}) {
    const { includeArchived = true } = opts
    const doc = this.load()
    const items = doc.order
      .map((id) => doc.spaces[id])
      .filter((s) => Boolean(s) && this._matchesScope(s))
    return includeArchived ? items : items.filter((s) => !s.archived)
  }

  /**
   * 按 ID 读取单个空间记录。
   * @param {string} spaceId 空间 ID
   * @returns {object | null}
   */
  get(spaceId) {
    if (!isValidSpaceId(spaceId)) return null
    const doc = this.load()
    const rec = Object.hasOwn(doc.spaces,spaceId) ? doc.spaces[spaceId] : null
    if (!rec || !this._matchesScope(rec)) return null
    return rec
  }

  /**
   * 自动且幂等地为当前租户/账号创建默认工作空间（仅在活跃工作空间数量为 0 时触发）。
   * - Cloud Web (`enforceRoot: true`) 严格限制在 `<workspacesRoot>/default`；
   * - Desktop 保留任意本地目录能力，默认落到 `<mainHome>/workspaces/default-<tenant>-<account>` 或显式 `defaultDir`；
   * - 若 `appSettingsSyncTargets` 为空，自动勾选新创建的默认工作空间。
   */
  ensureDefaultWorkspace(opts = {}) {
    const active = this.list({ includeArchived: false })
    if (active.length > 0) {
      return { created: false, workspace: active[0], workspaces: active }
    }
    const tenantId = opts.tenantId || this.tenantScope?.tenantId || null
    const accountId = opts.accountId || this.tenantScope?.accountId || tenantId || null
    const rawTargetDir = opts.defaultDir
      || this.tenantScope?.defaultWorkspaceDir
      || (tenantId && accountId
        ? path.join(this.mainHome, 'workspaces', `default-${tenantId}-${accountId}`)
        : path.join(this.mainHome, 'workspaces', 'default'))
    const checkedDir = this._assertWithinScope(rawTargetDir)
    ensureDir(checkedDir)
    const space = this.create({
      id: opts.id || 'default-workspace',
      name: opts.name || '默认工作空间',
      primaryDir: checkedDir,
      creationMode: 'custom',
      autoProvisioned: true,
      ...(tenantId ? { tenantId } : {}),
      ...(accountId ? { accountId } : {}),
    })
    const curTargets = this.getAppSettingsSyncTargets()
    if (curTargets.length === 0) {
      this.setAppSettingsSyncTargets([space.id])
    }
    return { created: true, workspace: space, workspaces: [space] }
  }

  /**
   * 创建新工作空间（校验主目录和附加目录均为真实目录并规范化为物理路径）。
   * 允许多个空间绑定同一个 primaryDir（Q55）。
   * @param {object} input 创建参数
   * @returns {object} 新建后的空间记录
   */
  create(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('创建工作空间参数无效')
    }
    const name = String(input.name || '').trim()
    if (!name) throw new Error('工作空间名称不能为空')

    if (this.tenantScope) {
      if (
        (input.tenantId && input.tenantId !== this.tenantScope.tenantId)
        || (input.accountId && input.accountId !== this.tenantScope.accountId)
      ) {
        const err = new Error('cross_tenant_forbidden: workspace scope mismatch')
        err.statusCode = 403
        err.code = 'cross_tenant_forbidden'
        throw err
      }
      this._assertWithinScope(input.primaryDir)
    }

    const primaryCheck = canonicalizeDirectory(input.primaryDir)
    if (!primaryCheck.ok) {
      throw new Error(`主工作目录无效：${primaryCheck.reason}`)
    }
    if (this.tenantScope?.enforceRoot) {
      this._assertWithinScope(primaryCheck.canonical)
    }

    const extraCanonical = []
    for (const dir of Array.isArray(input.extraDirs) ? input.extraDirs : []) {
      if (this.tenantScope?.enforceRoot) this._assertWithinScope(dir)
      const check = canonicalizeDirectory(dir)
      if (!check.ok) {
        throw new Error(`附加工作目录无效：${check.reason}`)
      }
      if (this.tenantScope?.enforceRoot) this._assertWithinScope(check.canonical)
      if (check.canonical !== primaryCheck.canonical && !extraCanonical.includes(check.canonical)) {
        extraCanonical.push(check.canonical)
      }
    }

    const doc = this.load()
    let id = input.id && isValidSpaceId(input.id) ? input.id : generateSpaceId()
    while (doc.spaces[id]) {
      id = generateSpaceId()
    }

    const now = new Date().toISOString()
    const refTpl = input.templateRef ? this.getTemplate(input.templateRef) : null
    // 新入口显式带 creationMode 或 instancePolicy 时，新空间默认不自动初始化台账（Q54/Q56）；旧 API 缺字段保持旧默认。
    const modernCreate = Boolean(input.creationMode || input.instancePolicy)
    const record = normalizeSpaceRecord({
      ...input,
      ledger: input.ledger === undefined && modernCreate ? { autoInit: false } : input.ledger,
      allowedGroups: input.allowedGroups === undefined ? (refTpl?.allowedGroups ?? DEFAULT_GROUPS) : input.allowedGroups,
      experienceMode: input.experienceMode ?? refTpl?.experienceMode,
      studioDisabled: input.studioDisabled ?? refTpl?.studioDisabled,
      isolationMode: input.isolationMode ?? refTpl?.isolationMode ?? 'normal',
      isolationOptions: input.isolationOptions
        ? { ...(refTpl?.isolationOptions || {}), ...input.isolationOptions }
        : (refTpl?.isolationOptions || undefined),
      keepAlive: input.keepAlive ?? refTpl?.keepAlive ?? false,
      id,
      name,
      primaryDir: primaryCheck.canonical,
      extraDirs: extraCanonical,
      archived: false,
      ...(this.tenantScope ? { tenantId: this.tenantScope.tenantId, accountId: this.tenantScope.accountId } : {}),
      createdAt: now,
      updatedAt: now,
    })

    // 若同主目录选择独立台账子目录但未手填目录名，自动生成不冲突的子目录名
    if (record.ledger.mode === 'isolated-subdir' && !record.ledger.customMemoryRoot) {
      record.ledger.customMemoryRoot = `.dsh-workspace-ledger-${id}`
    }

    assertLocal(this.storageRoot,path.join(resolveSpaceHome(this.mainHome,id),'workspace.json'))
    doc.spaces[id] = record
    doc.order.unshift(id)
    this.save(doc)

    // 同步一份只读副本到 spaceHome/workspace.json 便于空间 host 独立读取
    const spaceHome = resolveSpaceHome(this.mainHome, id)
    ensureDir(spaceHome)
    writeJsonAtomic(path.join(spaceHome, 'workspace.json'), record)

    return record
  }

  /**
   * 更新工作空间配置。
   * @param {string} spaceId 空间 ID
   * @param {object} patch 待更新字段
   * @returns {object} 更新后的空间记录
   */
  update(spaceId, patch) {
    const doc = this.load()
    const existing = Object.hasOwn(doc.spaces,spaceId) ? doc.spaces[spaceId] : null
    if (!existing || !this._matchesScope(existing)) {
      throw new Error(`未找到工作空间: ${spaceId}`)
    }

    const nextRaw = { ...existing, ...patch, id: spaceId, createdAt: existing.createdAt, updatedAt: new Date().toISOString() }
    // Older UI and tool clients write experienceMode or studioDisabled only.
    // A modern record must not keep contradictory per-feature switches.
    if (existing.instancePolicy && !patch.instancePolicy && (patch.experienceMode || Array.isArray(patch.studioDisabled))) {
      const features={...existing.instancePolicy.features}
      if (patch.experienceMode==='classic') Object.assign(features,{roles:false,preferences:false,knowledge:false,flows:false})
      if (patch.experienceMode==='studio') features.roles=true
      if (nextRaw.experienceMode==='studio' && Array.isArray(patch.studioDisabled)) {
        for(const key of ['flows','knowledge']) if (patch.studioDisabled.includes(key)!==!!existing.studioDisabled?.includes(key)) features[key]=!patch.studioDisabled.includes(key)
      }
      nextRaw.instancePolicy=newPolicy({...existing.instancePolicy,features})
    }
    // 各编辑器只提交可见字段；保留未提交的同级设置，显式 [] / {} 仍可清空子字段。
    for (const key of ['models', 'ledger', 'context', 'isolationOptions']) {
      if (patch[key] && typeof patch[key] === 'object' && !Array.isArray(patch[key])) {
        nextRaw[key] = { ...existing[key], ...patch[key] }
      }
    }
    if (patch.instancePolicy && typeof patch.instancePolicy === 'object' && !Array.isArray(patch.instancePolicy)) {
      const prevPolicy = existing.instancePolicy && typeof existing.instancePolicy === 'object' ? existing.instancePolicy : {}
      nextRaw.instancePolicy = newPolicy({
        ...prevPolicy,
        ...patch.instancePolicy,
        features: {
          ...(prevPolicy.features && typeof prevPolicy.features === 'object' ? prevPolicy.features : {}),
          ...(patch.instancePolicy.features && typeof patch.instancePolicy.features === 'object' ? patch.instancePolicy.features : {}),
        },
      })
    }
    if (patch.isolatedPorts !== undefined) {
      nextRaw.isolatedPorts = normalizeIsolatedPorts(patch.isolatedPorts)
    }

    if (patch.primaryDir !== undefined) {
      if (this.tenantScope?.enforceRoot) this._assertWithinScope(patch.primaryDir)
      const primaryCheck = canonicalizeDirectory(patch.primaryDir)
      if (!primaryCheck.ok) {
        throw new Error(`主工作目录无效：${primaryCheck.reason}`)
      }
      if (this.tenantScope?.enforceRoot) this._assertWithinScope(primaryCheck.canonical)
      nextRaw.primaryDir = primaryCheck.canonical
    }

    if (patch.extraDirs !== undefined) {
      const extraCanonical = []
      for (const dir of Array.isArray(patch.extraDirs) ? patch.extraDirs : []) {
        if (this.tenantScope?.enforceRoot) this._assertWithinScope(dir)
        const check = canonicalizeDirectory(dir)
        if (!check.ok) {
          throw new Error(`附加工作目录无效：${check.reason}`)
        }
        if (this.tenantScope?.enforceRoot) this._assertWithinScope(check.canonical)
        if (check.canonical !== nextRaw.primaryDir && !extraCanonical.includes(check.canonical)) {
          extraCanonical.push(check.canonical)
        }
      }
      nextRaw.extraDirs = extraCanonical
    }

    const updated = normalizeSpaceRecord(nextRaw)
    if (updated.ledger.mode === 'isolated-subdir' && !updated.ledger.customMemoryRoot) {
      updated.ledger.customMemoryRoot = `.dsh-workspace-ledger-${spaceId}`
    }
    assertLocal(this.storageRoot,path.join(resolveSpaceHome(this.mainHome,spaceId),'workspace.json'))
    doc.spaces[spaceId] = updated
    this.save(doc)

    const spaceHome = resolveSpaceHome(this.mainHome, spaceId)
    ensureDir(spaceHome)
    writeJsonAtomic(path.join(spaceHome, 'workspace.json'), updated)

    return updated
  }

  /**
   * 用指定已保存模板全量覆盖某个已有工作空间的全部 12 维配置（保留其 id、name、primaryDir、extraDirs、archived、createdAt、历史会话与项目台账）。
   * 返回新旧记录与被模板移除的旧插件名单（便于生成器彻底清理而不残留为空间独占插件）。
   * @param {string} spaceId 目标工作空间 ID
   * @param {string} templateName 模板名称
   * @returns {{ space: object, previous: object, template: object, removedPlugins: string[] }}
   */
  applyTemplateToSpace(spaceId, templateName) {
    const cleanTpl = String(templateName || '').trim()
    if (!cleanTpl) throw new Error('模板名称不能为空')
    const doc = this.load()
    const existing = Object.hasOwn(doc.spaces,spaceId) ? doc.spaces[spaceId] : null
    if (!existing) throw new Error(`未找到工作空间: ${spaceId}`)
    const tpl = this.getTemplate(cleanTpl)
    if (!tpl) throw new Error(`未找到工作空间模板: ${cleanTpl}`)

    const tplPlugins = Array.isArray(tpl.plugins) ? [...tpl.plugins] : []
    const tplPluginSet = new Set(tplPlugins)
    const removedPlugins = (Array.isArray(existing.plugins) ? existing.plugins : []).filter((p) => !tplPluginSet.has(p))

    const nextLedger = {
      mode: tpl.ledger?.mode || 'shared-primary',
      protocol: tpl.ledger?.protocol || 'v3',
      autoInit: tpl.ledger?.autoInit !== false,
      customMemoryRoot: (tpl.ledger?.mode || 'shared-primary') === 'isolated-subdir'
        ? (existing.ledger?.customMemoryRoot || `.dsh-workspace-ledger-${spaceId}`)
        : null,
    }

    const nextRaw = {
      // 严格保留已有空间的身份与目录绑定
      id: spaceId,
      name: existing.name,
      primaryDir: existing.primaryDir,
      extraDirs: Array.isArray(existing.extraDirs) ? [...existing.extraDirs] : [],
      archived: Boolean(existing.archived),
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
      // 用模板全量覆盖 12 维配置
      plugins: tplPlugins,
      pluginConfigsSnapshot: tpl.pluginConfigsSnapshot ? JSON.parse(JSON.stringify(tpl.pluginConfigsSnapshot)) : {},
      allowedGroups: Array.isArray(tpl.allowedGroups) ? [...tpl.allowedGroups] : [],
      allowedSkills: Array.isArray(tpl.allowedSkills) ? [...tpl.allowedSkills] : [],
      allowedLocalTools: Array.isArray(tpl.allowedLocalTools) ? [...tpl.allowedLocalTools] : [],
      sharedPluginData: Array.isArray(tpl.sharedPluginData) ? [...tpl.sharedPluginData] : [],
      guideSkillExtra: typeof tpl.guideSkillExtra === 'string' ? tpl.guideSkillExtra : '',
      models: tpl.models ? JSON.parse(JSON.stringify(tpl.models)) : {},
      env: tpl.env ? JSON.parse(JSON.stringify(tpl.env)) : {},
      ledger: nextLedger,
      context: tpl.context ? JSON.parse(JSON.stringify(tpl.context)) : { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} },
      experienceMode: tpl.experienceMode,
      studioDisabled: tpl.studioDisabled ?? existing.studioDisabled,
      isolationMode: tpl.isolationMode === 'isolated' ? 'isolated' : 'normal',
      isolationOptions: tpl.isolationOptions ? JSON.parse(JSON.stringify(tpl.isolationOptions)) : undefined,
      // 保留已有空间的独立端口映射（避免覆盖后端口漂移，若需要新端口由生成器按需补齐）
      isolatedPorts: existing.isolatedPorts ? normalizeIsolatedPorts(existing.isolatedPorts) : {},
      keepAlive: Boolean(tpl.keepAlive),
      templateRef: tpl.name,
      // 模板覆盖只改配置，不改变来源身份与对外/保护策略（Q65）。
      ...(existing.instancePolicy !== undefined ? { instancePolicy: existing.instancePolicy } : {}),
      ...(existing.creationMode !== undefined ? { creationMode: existing.creationMode } : {}),
      ...(existing.copyFrom !== undefined ? { copyFrom: existing.copyFrom } : {}),
      ...(existing.reuseMainAccount !== undefined ? { reuseMainAccount: existing.reuseMainAccount } : {}),
    }

    const updated = normalizeSpaceRecord(nextRaw)
    if (updated.ledger.mode === 'isolated-subdir' && !updated.ledger.customMemoryRoot) {
      updated.ledger.customMemoryRoot = `.dsh-workspace-ledger-${spaceId}`
    }

    assertLocal(this.mainHome,path.join(resolveSpaceHome(this.mainHome,spaceId),'workspace.json'))
    doc.spaces[spaceId] = updated
    this.save(doc)

    const spaceHome = resolveSpaceHome(this.mainHome, spaceId)
    ensureDir(spaceHome)
    writeJsonAtomic(path.join(spaceHome, 'workspace.json'), updated)

    return { space: updated, previous: existing, template: tpl, removedPlugins }
  }

  /**
   * 重命名工作空间。
   * @param {string} spaceId 空间 ID
   * @param {string} newName 新名称
   * @returns {object}
   */
  rename(spaceId, newName) {
    const trimmed = String(newName || '').trim()
    if (!trimmed) throw new Error('新名称不能为空')
    return this.update(spaceId, { name: trimmed })
  }

  /**
   * 归档或取消归档工作空间（归档后只读冻结，随时可解档，Q53）。
   * @param {string} spaceId 空间 ID
   * @param {boolean} archived 是否归档
   * @returns {object}
   */
  setArchived(spaceId, archived) {
    const updated = this.update(spaceId, { archived: Boolean(archived) })
    if (Boolean(archived)) this._purgePoolBindings(spaceId)
    return updated
  }

  /**
   * 克隆工作空间：复制全部白名单、指令、模型参数、环境变量，仅替换为新名称与新目录（Q54）。
   * @param {string} sourceSpaceId 源空间 ID
   * @param {object} overrides 新空间的名称和目录覆写
   * @returns {object}
   */
  clone(sourceSpaceId, overrides = {}) {
    const src = this.get(sourceSpaceId)
    if (!src) throw new Error(`源工作空间不存在: ${sourceSpaceId}`)
    const cloneInput = {
      ...structuredClone(src),
      id: undefined,
      isolatedPorts: {},
      name: overrides.name || `${src.name} (副本)`,
      experienceMode: overrides.experienceMode ?? src.experienceMode,
      primaryDir: overrides.primaryDir || src.primaryDir,
      extraDirs: overrides.extraDirs !== undefined ? overrides.extraDirs : src.extraDirs,
      ledger: overrides.ledger !== undefined ? overrides.ledger : { ...src.ledger, customMemoryRoot: null },
      archived: false,
    }
    return this.create(cloneInput)
  }

  /**
   * 删除工作空间（Q53 安全边界）：
   * - 绝对不触碰用户项目代码目录与项目台账目录；
   * - 将该空间的 spaceHome（配置/会话/插件私有数据）软删移入回收区 _trash。
   * @param {string} spaceId 空间 ID
   * @returns {{ ok: true, id: string, trashPath: string | null }}
   */
  remove(spaceId) {
    const doc = this.load()
    const existing = Object.hasOwn(doc.spaces,spaceId) ? doc.spaces[spaceId] : null
    if (!existing || !this._matchesScope(existing)) {
      throw new Error(`未找到工作空间: ${spaceId}`)
    }
    assertLocal(this.storageRoot,resolveSpaceHome(this.mainHome,spaceId))
    assertLocal(this.storageRoot,this.trashDir)
    delete doc.spaces[spaceId]
    doc.order = doc.order.filter((id) => id !== spaceId)
    this.save(doc)

    const spaceHome = resolveSpaceHome(this.mainHome, spaceId)
    const moved = moveDirToTrash(spaceHome, this.trashDir, spaceId)
    this._purgePoolBindings(spaceId)
    return {
      ok: true,
      id: spaceId,
      trashPath: moved.destPath,
    }
  }

  _purgePoolBindings(spaceId) {
    if (!spaceId || !this.mainHome) return
    void import('./resource-center.js')
      .then(mod => {
        const statePath = mod.resourceCenterStateFile(this.mainHome)
        if (!fs.existsSync(statePath)) return
        const center = mod.createResourceCenter({ registry: this, mainHome: this.mainHome })
        center.apply({ action: 'purgeTarget', targetId: spaceId })
      })
      .catch(() => {})
  }

  /**
   * 检测某空间的主目录和附加目录是否仍然存在（Q63 目录丢失自愈检测）。
   * @param {string} spaceId 空间 ID
   * @returns {{ ok: boolean, missingPrimary: boolean, missingExtraDirs: string[] }}
   */
  checkDirectories(spaceId) {
    const space = this.get(spaceId)
    if (!space) throw new Error(`未找到工作空间: ${spaceId}`)
    const primaryOk = canonicalizeDirectory(space.primaryDir).ok
    const missingExtraDirs = []
    for (const dir of space.extraDirs) {
      if (!canonicalizeDirectory(dir).ok) {
        missingExtraDirs.push(dir)
      }
    }
    return {
      ok: primaryOk && missingExtraDirs.length === 0,
      missingPrimary: !primaryOk,
      missingExtraDirs,
    }
  }

  /**
   * 重新定位丢失的主目录或附加目录（Q63 自愈操作）。
   * @param {string} spaceId 空间 ID
   * @param {object} relocation
   * @param {string} [relocation.primaryDir] 新主目录
   * @param {Record<string, string>} [relocation.extraDirMap] 旧附加目录 -> 新附加目录映射
   * @returns {object}
   */
  relocateDirectories(spaceId, relocation = {}) {
    const space = this.get(spaceId)
    if (!space) throw new Error(`未找到工作空间: ${spaceId}`)
    const patch = {}
    if (relocation.primaryDir) {
      patch.primaryDir = relocation.primaryDir
    }
    if (relocation.extraDirMap && typeof relocation.extraDirMap === 'object') {
      patch.extraDirs = space.extraDirs
        .map((oldDir) => relocation.extraDirMap[oldDir] ?? oldDir)
        .filter((d) => typeof d === 'string' && d.trim().length > 0)
    }
    return this.update(spaceId, patch)
  }

  /**
   * 规范化全维度工作空间模板结构（兼容 v1 / v2，涵盖插件/MCP/模型/Skills/轻量工具/共享数据/上下文/必载技能补充/环境变量/台账/独立App设置）。
   * @param {string} templateName 模板名称
   * @param {object} tplInput 原始输入
   * @returns {object}
   */
  normalizeTemplatePayload(templateName, tplInput = {}) {
    const cleanName = String(templateName || tplInput.name || '').trim()
    if (!cleanName) throw new Error('模板名称不能为空')
    if (cleanName === '__proto__' || cleanName === 'constructor' || cleanName === 'prototype') {
      const err = new Error(`模板名称不能使用保留键 ${cleanName}`)
      err.statusCode = 400
      err.code = 'forbidden_key'
      throw err
    }
    assertNoPrototypePollution(tplInput)
    const modelsIn = tplInput.models && typeof tplInput.models === 'object' ? tplInput.models : {}
    const ledgerIn = tplInput.ledger && typeof tplInput.ledger === 'object' ? tplInput.ledger : {}
    const contextIn = tplInput.context && typeof tplInput.context === 'object' ? tplInput.context : {}
    const envIn = tplInput.env && typeof tplInput.env === 'object' ? tplInput.env : {}
    const cleanEnv = {}
    for (const [k, v] of Object.entries(envIn)) {
      if (typeof k === 'string' && k.trim().length > 0 && v !== undefined && v !== null) {
        cleanEnv[k.trim()] = String(v)
      }
    }
    const appSettingsIn = tplInput.appSettings && typeof tplInput.appSettings === 'object' ? tplInput.appSettings : null
    assertNoTenantLinkSpecs(appSettingsIn, this.tenantScope)
    const cordisOutsideYaml = appSettingsIn && typeof appSettingsIn.cordisOutsideYaml === 'string'
      ? appSettingsIn.cordisOutsideYaml.trim()
      : ''
    const agentPresets = appSettingsIn && appSettingsIn.agentPresets && typeof appSettingsIn.agentPresets === 'object'
      ? appSettingsIn.agentPresets
      : {}
    const presetFileCount = Object.keys(agentPresets).length
    const exclusivePlugins = (Array.isArray(appSettingsIn?.exclusivePlugins) ? appSettingsIn.exclusivePlugins : [])
      .filter((ep) => typeof ep?.name === 'string' && ep.name.trim())
      .map((ep) => ({ name: ep.name.trim(), spec: typeof ep.spec === 'string' ? ep.spec : '', enabled: ep.enabled !== false }))
    const names = (arr) => Array.isArray(arr) ? [...new Set(arr.filter((s) => typeof s === 'string' && s.trim()))] : []
    const directMcpServers = names(appSettingsIn?.directMcpServers)
    const localCredentialKeys = names(appSettingsIn?.localCredentialKeys)
    const rawPoolBindings = Array.isArray(tplInput.poolBindings) ? tplInput.poolBindings : []
    const poolBindings = []
    const seenPoolIds = new Set()
    for (const pb of rawPoolBindings) {
      if (!pb || typeof pb !== 'object') continue
      const id = typeof pb.id === 'string' && pb.id.startsWith('pool:') ? pb.id.trim() : ''
      const mode = ['shared', 'scoped', 'independent'].includes(pb.mode) ? pb.mode : 'shared'
      if (!id || seenPoolIds.has(id)) continue
      seenPoolIds.add(id)
      poolBindings.push({ id, mode })
      if (poolBindings.length >= 200) break
    }
    const hasAppSettings = Boolean(cordisOutsideYaml || presetFileCount || exclusivePlugins.length || directMcpServers.length || localCredentialKeys.length)
    const hasScenarioMeta = Boolean(
      tplInput.schemaVersion === 1
      || tplInput.workspaceTemplate
      || tplInput.scenarioId
      || (Array.isArray(tplInput.roles) && tplInput.roles.length > 0)
      || typeof tplInput.promptZh === 'string'
      || typeof tplInput.promptEn === 'string'
      || tplInput.builtIn === true
      || tplInput.source === 'curated',
    )
    const portable = hasScenarioMeta ? scenarioToWorkspaceTemplate({ ...tplInput, name: cleanName }) : null

    return lossless({
      schema: 'dsh-workspaces/template@v2',
      ...(portable ? {
        schemaVersion: portable.schemaVersion,
        id: portable.id,
        scenarioId: portable.id,
        category: portable.category,
        badgeZh: portable.badgeZh,
        badgeEn: portable.badgeEn,
        titleZh: portable.titleZh,
        titleEn: portable.titleEn,
        summaryZh: portable.summaryZh,
        summaryEn: portable.summaryEn,
        deliverableZh: portable.deliverableZh,
        deliverableEn: portable.deliverableEn,
        hasHumanGate: portable.hasHumanGate,
        workspaceTemplate: portable.workspaceTemplate,
        roles: portable.roles,
        workspaces: portable.workspaces,
        secretRefs: sanitizeSecretRefs(portable.secretRefs),
        promptZh: portable.promptZh,
        promptEn: portable.promptEn,
        source: tplInput.source === 'curated' || tplInput.source === 'plugin' ? tplInput.source : 'custom',
        builtIn: tplInput.builtIn === true,
      } : {}),
      name: cleanName,
      experienceMode: normalizeExperienceMode(tplInput.experienceMode),
      ...(tplInput.instancePolicy ? {instancePolicy:newPolicy(tplInput.instancePolicy)} : {}),
      ...(poolBindings.length ? { poolBindings } : {}),
      studioDisabled: ['dashboard','presets','flows','knowledge'].filter(k=>Array.isArray(tplInput.studioDisabled) && tplInput.studioDisabled.includes(k)),
      isolationMode: normalizeIsolationMode(tplInput.isolationMode),
      isolationOptions: normalizeIsolationOptions(tplInput.isolationOptions),
      keepAlive: Boolean(tplInput.keepAlive),
      description: typeof tplInput.description === 'string' ? tplInput.description.trim() : '',
      sourceSpaceId: typeof tplInput.sourceSpaceId === 'string' ? tplInput.sourceSpaceId : null,
      sourceSpaceName: typeof tplInput.sourceSpaceName === 'string' ? tplInput.sourceSpaceName : null,
      plugins: Array.isArray(tplInput.plugins) ? [...new Set(tplInput.plugins.filter(Boolean))] : [],
      pluginConfigsSnapshot: tplInput.pluginConfigsSnapshot && typeof tplInput.pluginConfigsSnapshot === 'object'
        ? tplInput.pluginConfigsSnapshot
        : {},
      allowedGroups: Array.isArray(tplInput.allowedGroups) ? [...new Set(tplInput.allowedGroups.filter(Boolean))] : [],
      allowedSkills: Array.isArray(tplInput.allowedSkills) ? [...new Set(tplInput.allowedSkills.filter(Boolean))] : [],
      allowedLocalTools: Array.isArray(tplInput.allowedLocalTools) ? [...new Set(tplInput.allowedLocalTools.filter(Boolean))] : [],
      sharedPluginData: Array.isArray(tplInput.sharedPluginData) ? [...new Set(tplInput.sharedPluginData.filter(Boolean))] : [],
      guideSkillExtra: typeof tplInput.guideSkillExtra === 'string' ? tplInput.guideSkillExtra : '',
      models: {
        allowed: Array.isArray(modelsIn.allowed) ? [...new Set(modelsIn.allowed.filter(Boolean))] : [],
        defaultModel: typeof modelsIn.defaultModel === 'string' && modelsIn.defaultModel.trim() ? modelsIn.defaultModel.trim() : null,
        allowSubagentOtherModels: Boolean(modelsIn.allowSubagentOtherModels),
        subagentAllowedModels: Array.isArray(modelsIn.subagentAllowedModels) ? [...new Set(modelsIn.subagentAllowedModels.filter(Boolean))] : [],
        ...(Array.isArray(modelsIn.spaceCustomProviders) && modelsIn.spaceCustomProviders.length
          ? { spaceCustomProviders: names(modelsIn.spaceCustomProviders) } : {}),
        ...(Array.isArray(modelsIn.customProviders) && modelsIn.customProviders.length > 0
          ? { customProviders: normalizeCustomProviders(modelsIn.customProviders) }
          : {}),
        defaultParams: modelsIn.defaultParams && typeof modelsIn.defaultParams === 'object' ? modelsIn.defaultParams : {},
      },
      ledger: {
        mode: ledgerIn.mode === 'isolated-subdir' ? 'isolated-subdir' : 'shared-primary',
        protocol: ledgerIn.protocol === 'v4' ? 'v4' : 'v3',
        autoInit: ledgerIn.autoInit !== false,
      },
      context: {
        spacePrompt: typeof contextIn.spacePrompt === 'string' ? contextIn.spacePrompt : '',
        mandatoryBlocks: Array.isArray(contextIn.mandatoryBlocks) ? contextIn.mandatoryBlocks : [],
        sourceOverrides: contextIn.sourceOverrides && typeof contextIn.sourceOverrides === 'object' ? contextIn.sourceOverrides : {},
      },
      env: cleanEnv,
      appSettings: hasAppSettings
        ? { cordisOutsideYaml, agentPresets, presetFileCount, exclusivePlugins, directMcpServers, localCredentialKeys }
        : null,
      savedAt: typeof tplInput.savedAt === 'string' ? tplInput.savedAt : new Date().toISOString(),
    })
  }

  _loadBuiltInTemplates() {
    const docs = loadCuratedScenarioDocs(this.docsDir)
    const map = new Map()
    for (const doc of docs) {
      try {
        const regPayload = portableTemplateToRegistryPayload(doc, {
          builtIn: true,
          source: 'curated',
        })
        const normalized = this.normalizeTemplatePayload(regPayload.name || regPayload.id, regPayload)
        map.set(normalized.name, { ...normalized, builtIn: true, source: 'curated' })
      } catch {
        // Skip invalid built-in scenario doc instead of breaking registry.
      }
    }
    return map
  }

  /**
   * Export a portable resource selection, never a backup of the local profile.
   * Preserves scenario metadata if present while stripping `env` secrets and local `/Users/...` paths.
   * @param {string} spaceId 空间 ID
   * @returns {object}
   */
  exportTemplate(spaceId) {
    const space = this.get(spaceId)
    if (!space) throw new Error(`未找到工作空间: ${spaceId}`)
    const models = space.models || {}
    const effort = models.defaultParams?.reasoningEffort
    const scenarioTpl = (space.templateRef ? this.getTemplate(space.templateRef) : null)
      || (space.scenarioId ? this.getTemplate(space.scenarioId) : null)
    const base = this.normalizeTemplatePayload(stripLocalUserPaths(space.name || 'Shared workspace'), {
      ...(scenarioTpl ? {
        schemaVersion: scenarioTpl.schemaVersion,
        id: scenarioTpl.id,
        scenarioId: scenarioTpl.scenarioId || scenarioTpl.id,
        category: scenarioTpl.category,
        badgeZh: scenarioTpl.badgeZh,
        badgeEn: scenarioTpl.badgeEn,
        titleZh: scenarioTpl.titleZh,
        titleEn: scenarioTpl.titleEn,
        summaryZh: scenarioTpl.summaryZh,
        summaryEn: scenarioTpl.summaryEn,
        deliverableZh: scenarioTpl.deliverableZh,
        deliverableEn: scenarioTpl.deliverableEn,
        hasHumanGate: scenarioTpl.hasHumanGate,
        workspaceTemplate: scenarioTpl.workspaceTemplate,
        roles: scenarioTpl.roles,
        workspaces: scenarioTpl.workspaces,
        secretRefs: sanitizeSecretRefs(scenarioTpl.secretRefs),
        promptZh: scenarioTpl.promptZh,
        promptEn: scenarioTpl.promptEn,
        source: scenarioTpl.source,
      } : {}),
      experienceMode: space.experienceMode, studioDisabled: space.studioDisabled,
      isolationMode: space.isolationMode, isolationOptions: space.isolationOptions,
      keepAlive: space.keepAlive, ledger: space.ledger,
      plugins: shareIds(space.plugins), allowedGroups: shareIds(space.allowedGroups),
      allowedSkills: shareIds(space.allowedSkills), allowedLocalTools: shareIds(space.allowedLocalTools),
      models: {
        allowed: shareIds(models.allowed), defaultModel: models.defaultModel ? shareIds([models.defaultModel])[0] : null,
        allowSubagentOtherModels: models.allowSubagentOtherModels,
        subagentAllowedModels: shareIds(models.subagentAllowedModels),
        defaultParams: ['none','minimal','low','medium','high','xhigh','max'].includes(effort) ? {reasoningEffort:effort} : {},
      },
      env: {},
    })
    return { ...base, exportedAt: base.savedAt, strippedEnvCount: Object.keys(space.env || {}).length }
  }

  /**
   * Export a saved or built-in template (or fallback space ID) in canonical portable format
   * (`json` | `yaml` | `md`), always stripping `env` secrets and local `/Users/...` paths.
   */
  exportPortableTemplate(nameOrId, format = 'json') {
    const cleanKey = String(nameOrId || '').trim()
    if (!cleanKey) {
      const err = new Error('缺少模板名称或 scenarioId')
      err.statusCode = 400
      throw err
    }
    const tpl = this.getTemplate(cleanKey)
    if (tpl) {
      return serializeTemplate({ ...tpl, env: {} }, format)
    }
    const space = this.get(cleanKey)
    if (space) {
      const exported = this.exportTemplate(space.id)
      return serializeTemplate({ ...exported, env: {} }, format)
    }
    const err = new Error(`未找到模板: ${cleanKey}`)
    err.statusCode = 404
    err.code = 'template_not_found'
    throw err
  }

  /**
   * 导入配置模板（支持 JSON 对象，或原始 JSON / YAML / Markdown-with-frontmatter 文本），
   * 保存为可复用模板，或直接基于模板创建新空间。
   * @param {object | string} templateInput 导入的模板对象或文本
   * @param {object} [createOpts] 若提供 primaryDir 则直接创建空间
   * @param {string} [formatHint='auto'] 文本解析格式提示
   * @returns {{ templateName: string, template: object, createdSpace?: object }}
   */
  importTemplate(templateInput, createOpts = null, formatHint = 'auto') {
    let parsedObj
    if (typeof templateInput === 'string') {
      parsedObj = portableTemplateToRegistryPayload(parseTemplateText(templateInput, formatHint), {
        builtIn: false,
        source: 'custom',
      })
    } else if (templateInput && typeof templateInput === 'object' && !Array.isArray(templateInput)) {
      assertNoPrototypePollution(templateInput)
      const isCanonical = Boolean(
        templateInput.schemaVersion === 1
        || templateInput.workspaceTemplate
        || templateInput.scenarioId
        || Array.isArray(templateInput.roles)
        || typeof templateInput.promptZh === 'string'
        || typeof templateInput.promptEn === 'string',
      )
      if (isCanonical) {
        const sanitized = { ...templateInput }
        delete sanitized.env
        const portable = scenarioToWorkspaceTemplate(sanitized)
        parsedObj = portableTemplateToRegistryPayload(portable, {
          ...(sanitized.appSettings ? { appSettings: sanitized.appSettings } : {}),
          ...(sanitized.poolBindings ? { poolBindings: sanitized.poolBindings } : {}),
          ...(sanitized.pluginConfigsSnapshot ? { pluginConfigsSnapshot: sanitized.pluginConfigsSnapshot } : {}),
          ...(sanitized.sharedPluginData ? { sharedPluginData: sanitized.sharedPluginData } : {}),
          ...(typeof sanitized.guideSkillExtra === 'string' ? { guideSkillExtra: sanitized.guideSkillExtra } : {}),
          ...(sanitized.ledger ? { ledger: sanitized.ledger } : {}),
          ...(sanitized.studioDisabled ? { studioDisabled: sanitized.studioDisabled } : {}),
          ...(sanitized.instancePolicy ? { instancePolicy: sanitized.instancePolicy } : {}),
          builtIn: false,
          source: 'custom',
        })
      } else {
        parsedObj = { ...templateInput, env: {}, builtIn: false }
      }
    } else {
      const err = new Error('模板格式无效')
      err.statusCode = 400
      throw err
    }

    const templateName = String(parsedObj.name || parsedObj.id || '导入模板').trim()
    const normalizedTpl = this.normalizeTemplatePayload(templateName, { ...parsedObj, env: {}, builtIn: false })

    const doc = this.load()
    doc.templates = doc.templates && typeof doc.templates === 'object' ? doc.templates : {}
    doc.templates[templateName] = normalizedTpl
    this.save(doc)

    if (createOpts && createOpts.primaryDir) {
      const createdSpace = this.create({
        ...normalizedTpl,
        name: createOpts.name || normalizedTpl.titleZh || templateName,
        experienceMode: createOpts.experienceMode ?? normalizedTpl.experienceMode,
        primaryDir: createOpts.primaryDir,
        extraDirs: createOpts.extraDirs || [],
        templateRef: templateName,
        ...(normalizedTpl.scenarioId ? { scenarioId: normalizedTpl.scenarioId } : {}),
      })
      return { templateName, template: normalizedTpl, createdSpace }
    }
    return { templateName, template: normalizedTpl }
  }

  /**
   * 列出所有可用工作空间模板（自动包含内置场景模板，用户自建同名模板优先覆盖）。
   * @returns {object[]}
   */
  listTemplates() {
    const doc = this.load()
    const userMap = doc.templates && typeof doc.templates === 'object' ? doc.templates : {}
    const merged = new Map()
    const builtInIdToKey = new Map()

    for (const [key, tpl] of this._loadBuiltInTemplates().entries()) {
      merged.set(key, tpl)
      if (tpl.id) builtInIdToKey.set(tpl.id, key)
    }
    for (const [name, tpl] of Object.entries(userMap)) {
      const entry = { ...tpl, name: tpl?.name || name, builtIn: false }
      const existingBuiltInKey = entry.id ? builtInIdToKey.get(entry.id) : null
      if (existingBuiltInKey && existingBuiltInKey !== entry.name) {
        merged.delete(existingBuiltInKey)
      }
      merged.set(entry.name, entry)
    }
    return [...merged.values()]
  }

  /**
   * 按名称或 scenarioId 获取单个工作空间模板（用户自建覆盖内置）。
   * @param {string} templateName
   * @returns {object | null}
   */
  getTemplate(templateName) {
    const cleanName = String(templateName || '').trim()
    if (!cleanName) return null
    const doc = this.load()
    const userMap = doc.templates && typeof doc.templates === 'object' ? doc.templates : {}
    if (Object.hasOwn(userMap, cleanName)) {
      const tpl = userMap[cleanName]
      return tpl ? { ...tpl, name: tpl.name || cleanName, builtIn: false } : null
    }
    for (const [name, tpl] of Object.entries(userMap)) {
      if (tpl && (tpl.id === cleanName || tpl.scenarioId === cleanName)) {
        return { ...tpl, name: tpl.name || name, builtIn: false }
      }
    }
    const builtIns = this._loadBuiltInTemplates()
    if (builtIns.has(cleanName)) {
      return builtIns.get(cleanName)
    }
    for (const tpl of builtIns.values()) {
      if (tpl && (tpl.id === cleanName || tpl.scenarioId === cleanName)) {
        return tpl
      }
    }
    return null
  }

  /**
   * 新建或更新一个全维度工作空间模板。
   * @param {string} templateName 模板名称
   * @param {object} tplInput 模板配置内容
   * @returns {object}
   */
  saveTemplate(templateName, tplInput = {}) {
    const normalized = this.normalizeTemplatePayload(templateName, { ...tplInput, builtIn: false })
    const doc = this.load()
    doc.templates = doc.templates && typeof doc.templates === 'object' ? doc.templates : {}
    doc.templates[normalized.name] = normalized
    this.save(doc)
    return normalized
  }

  /**
   * 删除指定名称的工作空间模板（内置场景模板不可删除）。
   * @param {string} templateName 模板名称
   * @returns {{ ok: true, deleted: boolean, name: string }}
   */
  deleteTemplate(templateName) {
    const cleanName = String(templateName || '').trim()
    if (!cleanName) throw new Error('模板名称不能为空')
    const doc = this.load()
    const existed = Boolean(doc.templates && Object.prototype.hasOwnProperty.call(doc.templates, cleanName))
    if (existed) {
      delete doc.templates[cleanName]
      this.save(doc)
      return { ok: true, deleted: true, name: cleanName }
    }
    const builtIns = this._loadBuiltInTemplates()
    const isBuiltIn = builtIns.has(cleanName) || [...builtIns.values()].some((t) => t.id === cleanName || t.scenarioId === cleanName)
    if (isBuiltIn) {
      const err = new Error(`内置场景模板不可删除: ${cleanName}`)
      err.statusCode = 400
      err.code = 'builtin_template_readonly'
      throw err
    }
    return { ok: true, deleted: false, name: cleanName }
  }

  /**
   * 获取某空间的磁盘占用摘要（仅统计 spaceHome 内部会话/插件数据/快照大小）。
   * @param {string} spaceId 空间 ID
   * @returns {{ spaceHome: string, bytes: number, files: number, truncated: boolean }}
   */
  measureSpaceDisk(spaceId) {
    const spaceHome = resolveSpaceHome(this.mainHome, spaceId)
    const stats = measureDirSize(spaceHome)
    return { spaceHome, ...stats }
  }
}
