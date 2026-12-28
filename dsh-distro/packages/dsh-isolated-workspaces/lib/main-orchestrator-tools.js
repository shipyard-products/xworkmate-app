/**
 * 主界面工作空间编排工具集（21 个单职责工具 + 一次性 confirmToken 硬令牌确认 + 按需技能 dsh-workspace-architect）。
 *
 * 严格遵循需求对齐结论（Q1–Q11）：
 * - 主界面工具保持 Tool Gate ungrouped，角色库复用 workspaces_sessions；
 * - 模型定制默认从主界面现有全量模型池挑选写入白名单（同时支持空间专属自定义 Provider）；
 * - 支持对任意已存在工作空间的全维度选项做增量增/删/替换定制（修改前自动留快照）；
 * - 高自治策略：创建与常规修改直接落盘执行，仅「软删除空间 / 强制关闭活跃或带定时任务空间 / 删除模板」要求一次性 confirmToken 硬令牌二次确认；
 * - 跨空间委托：支持新建委托会话或续聊目标空间已有 sessionId；休眠空间自动按需拉起且不设自动休眠；
 *   同步默认等待 180s（可调至 600s），超时绝不中断任务而是平滑返回 sessionId 供后续查询；支持多空间并行；绝不抢切前端视图。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { WorkspaceCredentialsProvider, snapshotCredentialsFromMain } from './credentials-ro.js'
import { resolveWorkspaceEvent, scanWorkspaceEvents } from './events-center.js'
import { ensureDir, lossless, readJsonSafe, writeFileAtomic, writeJsonAtomic } from './fs-utils.js'
import {
  BRIDGE_MANAGED_PLUGINS,
  addDirectMcpToSpace,
  applyTemplateAppSettings,
  applyTemplateConfigurationToSpace,
  captureSpaceAppSettings,
  collectAllPluginsCatalog,
  collectMainConfiguredMcpServers,
  generateSpaceProfile,
  getSpaceProviderKeyStatuses,
  inspectPluginSharing,
  listSpaceSnapshots,
  listSyncableMainPluginConfigs,
  migrateSpaceIsolationMode,
  patchSpaceAppSetting,
  readSpaceAppSettingsEntries,
  readSpaceDirectMcpServers,
  readSpaceExclusivePlugins,
  refreshIsolatedAssetsFromMain,
  removeDirectMcpFromSpace,
  removeSpaceExclusivePlugin,
  resetSpaceAppSettings,
  rollbackLastProfileSnapshot,
  rollbackSpaceSnapshot,
  saveProfileSnapshot,
  setSpaceProviderApiKey,
  syncAppSettingsFromMain,
  syncPluginConfigsFromMain,
  syncSharedPluginDataJunctions,
  syncSpaceGateCatalog,
  syncWhitelistedMcpRowsToSpace,
} from './generator.js'
import { readSpaceScheduledTasks } from './host-manager.js'
import { ensureSpaceLedgerInitialized, readSpaceLedgerSummary } from './ledger-bridge.js'
import {
  STANDARD_LOCAL_TOOL_OUTPUT,
  deleteLocalToolSource,
  listLocalToolsCatalog,
  resolveLocalToolsDir,
  saveLocalToolSource,
  syncSpaceLocalToolsCopies,
} from './local-tools-loader.js'
import { resolveDshInstall, resolveSpaceHome } from './paths.js'
import { normalizeExperienceMode, allowsMainCredentialFallback } from './registry.js'
import { prepareCreation, finishCreation, replaySpacePoolBindings } from './creation.js'
import { mainRecord } from './instance-routes.js'
import { policyOf, policyPatch } from './instance-policy.js'
import { guardedExecution, currentExecution } from './access-control.js'
import { createCenterActions } from './center-actions.js'
import { createPoolInstaller } from './pool-installer.js'
import { PEER_EXTRA_SCHEMAS, PEER_EXTRA_DESCRIPTIONS } from './peer-policy.js'
import { nativeApproval } from './profile-control.js'
import { assertNoResident } from './studio/portable-guard.js'
import { STUDIO_MAIN_KEYS, STUDIO_SPACE_KEYS } from './studio/runtime.js'
import {
  createSecretInputToolSpec,
  createSecretVault,
  resolveSecretInput,
} from './secret-vault.js'
import {
  callSpaceInternalDelegate,
  isDirInsideSpaceSandbox,
  readSpaceWorkspacesFromDisk,
} from './space-delegate.js'
import { historyAsync } from './session-history.js'
import { profileField, profileRequest, executeProfile } from './profile-control.js'
import { createDoctor, doctorFields } from './hall/doctor.js'
import { roleActions, roleFields, dispatchRoleTool } from './hall/role-tools.js'
import { hallSettings } from './hall/settings.js'
import { TeamBoardStore } from './team-board.js'
import { createRoles } from './roles.js'
import { syncSpaceSkillsDirectory } from './workspace-skill.js'
import { DEFAULT_GROUPS, pluginExceptions } from './group-policy.js'
import { resolveProviderEndpoint } from './discovery-privacy.js'
import { validateLocalToolName } from './local-tools-loader.js'
import {seedAbilities} from './hall/capabilities.js'

/** 新建空间未显式指定 allowedGroups 时的默认放行核心内置工具组（避免误拦截 builtin:core 与项目台账工具） */
export const DEFAULT_ALLOWED_BUILTIN_GROUPS = DEFAULT_GROUPS

/** 主界面按需引导技能名 */
export const MAIN_ARCHITECT_SKILL_NAME = 'dsh-workspace-architect'

/** 主界面 21 个单职责工作空间编排与团队协作工具名清单（全部保持 Tool Gate ungrouped 始终可见） */
export const MAIN_ORCHESTRATOR_TOOLS = [
  'workspaces_list',
  'workspaces_catalog',
  'workspaces_create',
  'workspaces_update',
  'workspaces_lifecycle',
  'workspaces_archive_delete',
  'workspaces_snapshots',
  'workspaces_in_space_dirs',
  'workspaces_context',
  'workspaces_tool_gate',
  'workspaces_ledger',
  'workspaces_local_tools',
  'workspaces_app_settings',
  'workspaces_templates',
  'workspaces_events',
  'workspaces_doctor',
  'workspaces_sessions',
  'workspaces_delegate',
  'workspaces_delegate_status',
  'workspaces_team_tasks',
  'workspaces_secret_input',
  'workspaces_resources',
  'workspaces_pool_install',
]

const CONFIRM_TOKEN_TTL_MS = 5 * 60 * 1000 // 一次性硬确认令牌 5 分钟有效

const experienceModeSchema = () => ({
  type: 'string', enum: ['classic', 'studio'],
  description: '体验模式：classic 简洁（默认）或 studio 允许角色和空间内增强；独立于 isolationMode。克隆或模板继承源值。切换保留数据，运行中需重载。',
})

function validateExperienceMode(value) {
  if (value !== undefined && normalizeExperienceMode(value) !== value) throw Error('experienceMode 必须为 classic 或 studio')
}

function requireStudio(sp) {
  if (sp.experienceMode !== 'studio') throw Error(`工作空间「${sp.name}」为简洁（原经典模式），角色与空间内增强仅在明确允许角色（experienceMode: "studio"）并重载后可用`)
}

const studioRouting = `主端模块 ${STUDIO_MAIN_KEYS.join(' / ')} 可按需指定目标，空间模块 ${STUDIO_SPACE_KEYS.join(' / ')} 必传 spaceId。`
const experienceGuide = '- `classic` 简洁模式支持无角色评审、订阅、迁移和独立运行。仅在用户明确选择后将 `experienceMode` 改为 `studio` 允许角色，按 `needsReload` 提示重载。`workspaces_sessions({action:"studio",studioModule,studioArgs:{action:"describe"},spaceId})` 查询模块说明；' + studioRouting + ' 创建角色用 workspaces_sessions({action:"roles",roleAction:"create",rolePlan})；不自动扩权。新建省略角色用空间默认，显式空串无角色，续聊和分叉沿用原选择。'

function okRes(summary, data = {}) {
  const payload = lossless({ ok: true, summary, ...data })
  // 登录链接只交给桌面视图，不写进工具结果和持久化会话。
  if (payload.runtime) {
    delete payload.runtime.launchUrl
    delete payload.runtime.stderrTail
  }
  // Do not copy local snapshots into transcripts, even when the variable name looks harmless.
  for (const record of [payload.space, payload.previous, payload.template, ...(payload.templates || []), ...(Array.isArray(payload.spaces)?payload.spaces:[])]) {
    if (!record || typeof record !== 'object') continue
    for (const key of Object.keys(record.env || {})) record.env[key] = '[redacted]'
    if (record.appSettings) record.appSettings = {presetFileCount:record.appSettings.presetFileCount || 0,
      exclusivePluginCount:record.appSettings.exclusivePlugins?.length || 0, hasSettings:!!record.appSettings.cordisOutsideYaml}
    if (record.pluginConfigsSnapshot) record.pluginConfigsSnapshot = {}
    if (record.schema === 'dsh-workspaces/template@v2' && !record.exportedAt) {
      delete record.context
      delete record.guideSkillExtra
      if (record.models) {
        delete record.models.customProviders
        delete record.models.defaultParams
      }
    }
  }
  return {
    ok: true,
    text: `${summary}\n\n${JSON.stringify(payload, null, 2)}`,
    data: JSON.stringify(payload),
  }
}

function errRes(error) {
  const msg = String(error?.message || error || '未知错误')
  return {
    ok: false,
    text: `操作失败：${msg}`,
    error: msg,
  }
}

/**
 * 对数组字段执行增量增/删或全量替换（保证无重复、不误清无关项）。
 */
function inspectSpaceDirHealth(sp) {
  const dirs = [sp?.primaryDir, ...(Array.isArray(sp?.extraDirs) ? sp.extraDirs : [])].filter(Boolean)
  const missingDirs = dirs.filter((d) => !fs.existsSync(d))
  return { ok: missingDirs.length === 0, missingDirs }
}

function applyListOps(current, { set, add, remove, normalize = (x) => String(x || '').trim() }) {
  let list = Array.isArray(current) ? current.map(normalize).filter(Boolean) : []
  if (Array.isArray(set)) {
    list = set.map(normalize).filter(Boolean)
  }
  if (Array.isArray(add) && add.length > 0) {
    for (const item of add) {
      const clean = normalize(item)
      if (clean && !list.includes(clean)) list.push(clean)
    }
  }
  if (Array.isArray(remove) && remove.length > 0) {
    const remSet = new Set(remove.map(normalize).filter(Boolean))
    list = list.filter((x) => !remSet.has(x))
  }
  return [...new Set(list)]
}

/**
 * 构造主界面常驻系统提示词的极精简「跨空间团队路由速查卡」（约 230–280 tok，Q5–Q8 + Q12）。
 */
export function buildMainTeamRoutingQuickCard(globalSettings = {}) {
  const reuseLabel = globalSettings.sessionReusePolicy === 'conservative'
    ? '保守（默认新开，仅明确续聊才复用）'
    : (globalSettings.sessionReusePolicy === 'aggressive'
        ? '激进（同区有未归档对话优先复用，换模才新开）'
        : '三分法（同区同主题续接/返工且健康→复用；继承前期调研做分支试探→fork；全新任务/对话过长/换模型→新开）')
  const routeLabel = globalSettings.workspaceRoutingPolicy === 'prefer-extend'
    ? '优先复用已有空间并扩展 extraDirs'
    : (globalSettings.workspaceRoutingPolicy === 'one-project-one-space'
        ? '严格一项目一空间（新项目根优先新建独立工作空间）'
        : '五级阶梯：①本空间当前区→②本空间另一已有区→③紧密关联仓本空间建区(+extraDir)→④归属/更匹配另一已有空间则切换→⑤全新独立项目/不同白名单或需隔离模式则新建空间（核心项目根作 primaryDir，关联外仓作 extraDirs，严禁整盘挂载）')
  const authLabel = globalSettings.inputRequiredPolicy === 'always-escalate'
    ? '任何 input-required 一律转用户拍板'
    : '普通业务提问有充分依据可代答，权限审批/高危操作一律透传用户确认绝不静默放行'

  return [
    '[Workspace Agent Team Routing Policy]',
    '你可通过 `workspaces_*`（21 个单职责工具）编排工作空间。跨空间查历史用 workspaces_sessions({action:"read",sessionId}) 或 search；官方 session_search 只查当前工作区。主端档案需显式 spaceId:"main"。',
    '- 只配置主端用 workspaces_app_settings({spaceId:"main",action:"main_profile",profile:{kind:"mcp",action:"install",name,serverConfig}})，不自动同步或授权。只配置某空间用它的 spaceId 和 workspaces_update 或 space_extension。',
    `- 对话策略：${reuseLabel}。`,
    `- 空间与工作区路由：${routeLabel}。`,
    experienceGuide,
    '- 个人角色：用 `workspaces_sessions({ action:"roles", roleAction:"list", spaceId })` 查空间可用角色，省略 `spaceId` 查主库。派发（含 `tasks[]`）、`configure`、`fork` 可传 `roleId`，空串回官方，省略则新建按默认、续聊和分叉保留原选择。`alias` 只定位会话；角色偏好不改变空间权限或用户明确选择。',
    '- 选模、思考强度、模式与单对话定制：先调 `workspaces_sessions({ action:"capabilities" })` 查看目标空间模型及思考强度档位、权限预设、以及全部 Agent 对话模式（系统内置/插件注入/用户自定义及其说明、来源与默认状态；可用 `preset_detail` 看详情、`set_default_preset` 改空间默认模式）。新建/分叉对话可在白名单内指定 `model`/`reasoningEffort`（默认仅作用于该新对话）；续聊保持原模型不变。派发或 `configure` 均支持设置 `agentPreset`（含已聊过会话热切）、`permissionPreset`、`planMode`、`teamMode`、单对话工具禁用（`disabledToolGroups`/`disabledTools`）与单对话提示词/源块覆写（`sessionPrompt`/`contextBlocks`/`contextOverrides`）。',
    '- 安全盲输密钥：任何需要用户输入 API Key/Token/密码的场景（严禁要求用户在对话粘贴明文密钥），调用 `workspaces_secret_input({ action:"prompt", label, purpose })` 弹出原生掩码框直写本地临时文件（绝不返回明文给模型），再把 `secretHandle` 传给 `workspaces_update.saveCustomProvider.apiKeySecretHandle` 或 `workspaces_app_settings.credentialSecretHandle`（后端直读并自动粉碎），或由脚本静默读取 `tempFilePath` 后立刻 `shred`。',
    '- 团队协作：复杂多空间任务优先用 `workspaces_delegate`（支持批量并行 `tasks`、会话别名 `alias`、运行中插队 `deliveryMode:"steer"`、分叉 `forkFromSessionId`）+ `workspaces_delegate_status`（`roster`/`wait_any`/`wait_all`/`respond`/`abort`）+ `workspaces_team_tasks`（持久化跨空间任务板）。',
    `- 授权红线：${authLabel}；删空间、强停活跃空间、删模板、删空间内工作区必须先向用户确认并携 confirmToken 二次调用。需完整范例时加载技能 \`${MAIN_ARCHITECT_SKILL_NAME}\`。`,
  ].join('\n')
}

/**
 * 生成主界面按需技能 `dsh-workspace-architect/SKILL.md` 内容。
 */
export function buildMainArchitectSkillMarkdown() {
  return [
    '---',
    `name: ${MAIN_ARCHITECT_SKILL_NAME}`,
    'description: DeepSeek Harness 主界面多工作空间编排、现有空间全能力定制、跨空间智能体团队并行协作与 5 级路由决策完整手册。当用户在主界面要求创建/调整工作空间、管理个人角色库/工作区/上下文/门控/台账/快照/模板，或把任务像智能体团队一样派发给多个工作空间执行时加载使用。',
    '---',
    '',
    '# 主界面工作空间编排与跨空间智能体团队指南（21 个专职工具）',
    '',
    '主界面已装配 **21 个单职责工作空间编排与团队协作工具**。跨空间会话用 workspaces_sessions({action:"read",sessionId}) 或 search。默认查未归档空间；spaceId:"main" 只查主端。按 nextCursor / nextBeforeSeq 继续，注意 warnings。',
    '主端与空间是分开的目标：workspaces_app_settings({spaceId:"main",action:"main_profile",profile:{kind:"mcp",action:"install",name,serverConfig}}) 仅改主端。选具体空间用 workspaces_update；主端配置不自动放行给空间。',
    '',
    '## 一、三大核心决策规范',
    '',
    '### 1. 对话路由三分法（复用 vs 分叉 vs 新开）',
    '- **复用已有对话**（传 `sessionId` 或 `alias`）：同一工作区、同一主题的直接续接、追问、报错返工或阶段二交付，且原对话上下文未跑偏、体量未过重；先用 `workspaces_sessions` 或 `workspaces_delegate_status({ action: "roster" })` 查现有会话。**铁律：复用已有对话严格保持原模型不变，绝不改模。**',
    '- **分叉已有对话**（传 `forkFromSessionId`）：需要继承原对话大量前期调研与环境上下文，但接下来要做对比方案、高风险试探或独立子分支（不污染原对话）。分叉出的新会话允许按需选用白名单内的新模型。',
    '- **新开对话**（不传 `sessionId`）：全新独立子任务、原对话过长/已偏移，或需要切换目标空间模型白名单中的另一款模型时。',
    '',
    '### 2. 空间与工作区 5 级阶梯决策（含选文件夹规范）',
    '1. **本空间当前工作区**：任务目录就是当前工作区或其子目录，且插件/MCP/模型满足需求；',
    '2. **切到本空间另一已有工作区**：目标目录已在该空间的 `extraDirs` 或左侧栏工作区列表中（可用 `workspaces_in_space_dirs` 查看），直接指定 `workspaceId` 或 `cwd`；',
    '3. **在本空间内新建工作区（+ 按需追加 `extraDir`）**：目标目录是当前项目的紧密关联仓/文档夹/测试夹具，共用同一套插件/MCP/台账规则时，先用 `workspaces_update({ addExtraDirs })`（若超出沙箱）+ `workspaces_in_space_dirs({ action: "create" })` 建区挂对话；',
    '4. **切到另一个已有工作空间**：目标目录已被另一空间绑定为 `primaryDir`，或另一空间更匹配所需 MCP/插件/隔离模式/台账；',
    '5. **新建工作空间**：属于全新独立项目、需要不同的插件/MCP/模型白名单、或需要高隔离环境（高风险实验/端口型插件/浏览器独占选 `isolationMode: "isolated"`，轻量日常选 `"normal"`）。**选文件夹规范**：将核心项目代码根目录设为 `primaryDir`（承接 `cwd` 与项目台账），强关联协同外仓/文档库设为 `extraDirs`，**严禁把整盘或无关总父目录塞入**。',
    '',
    '### 3. 单会话选模、思考强度与人类输入框全控制',
    experienceGuide,
    '- **个人角色库**：`workspaces_sessions({ action: "roles", roleAction: "list" })` 查主库；`save` 传 `role`（`spaceIds` 指定可见空间），`override` 传 `spaceId`、`roleId` 和 `rolePatch` 替换该空间偏好（传 `{}` 清空）。`save` / `override` / `enable` 携带读到的 `revision`。`list` / `preview` 指定 `spaceId` 时在目标空间查询，可用 `autoStart: false` 避免唤醒。',
    '- **选择角色**：`roleAction:"assign"` 需传 `roleId` 与 `rolePlan:{spaceIds:[...]}` 替换分配。`select` 传 `sessionId`、`roleId`；已有对话只切换独立偏好，不重写模型、预设或上下文。新建按默认，续聊和分叉保留原选择，空串回官方。`roleAction:"preferences"` 用 `preferencePlan` 查询、预览匹配或新增候选，只有人可确认。',
    '- **选模、思考强度与对话模式**：调用 `workspaces_catalog` 或 `workspaces_sessions({ spaceId, action: "capabilities" })` 查看目标空间实时可用模型（含 `reasoningEfforts`）、权限预设、以及全部 Agent 对话模式（系统自带/插件注入/用户自定义，均附带说明、来源与是否默认）；可用 `workspaces_sessions({ action: "preset_detail", agentPreset })` 查看某模式完整构成与 YAML 定义，用 `set_default_preset` 修改空间默认模式（热生效 + 持久化）；在 `workspaces_delegate` 或 `configure` 中传入 `agentPreset` 可随时指定或热切已有对话的模式（包含已聊过的对话）。',
    '- **权限/计划/团队/单对话工具与提示词**：派发或 `workspaces_sessions({ action: "configure" })` 可直接配置单会话的 `permissionPreset`（`read-only`/`workspace-write`/`danger-full-access`）、`planMode`、`teamMode`、`disabledToolGroups`/`disabledTools`（首轮前即生效，与外置门控自动交集共存），以及 `sessionPrompt`/`contextBlocks`/`contextOverrides`（首轮前即生效）；也可随时用 `workspaces_tool_gate(set_l3)` 与 `workspaces_context(save_session)` 调整。空间级 App 设置与私有 API Key 使用 `workspaces_app_settings`（`patch_space_setting`/`set_space_credential`）。',
    '- **工具组**：新建默认放行 `builtin:core`、`builtin:filesystem`、`builtin:shell`、`builtin:subagent`、`builtin:skills`、`plugin:*`（含台账及未归类扩展）；MCP 按需选 `mcp:<server>`。显式 allowedGroups/setGroups 是完整替换，需保留 plugin:* 及 deny:plugin:<包名> 例外。',
    '- **分级授权**：目标空间触发 `input-required` 时，回执会带完整 `pendingInputDetails`；普通业务澄清提问且你掌握充分依据时可用 `workspaces_delegate_status({ action: "respond" })` 代答，涉及 `approval/request`（权限审批/高危操作）一律透传给用户获明确同意后再带 `userApproved: true` 回应，绝不静默放行；',
    '- **硬确认红线**：软删除空间、强停活跃/带定时任务空间、删除模板、删除空间内原生工作区，首次调用返回一次性 `confirmToken`，必须先获得用户明确同意后再携令牌二次调用。',
    '',
    '## 二、21 个专职工具速查',
    '- **空间核心（7）**：`workspaces_list` / `workspaces_catalog` / `workspaces_create` / `workspaces_update` / `workspaces_lifecycle`（含 `relocate`） / `workspaces_archive_delete` / `workspaces_snapshots`',
    '- **空间内部管理（6）**：`workspaces_in_space_dirs` / `workspaces_context` / `workspaces_tool_gate` / `workspaces_ledger` / `workspaces_local_tools` / `workspaces_app_settings`',
    '- **模板审批体检与安全盲输（4）**：`workspaces_templates` / `workspaces_events` / `workspaces_doctor` / `workspaces_secret_input`（原生掩码弹窗采集任意密钥直写本地临时文件、绝不回显明文、支持 `apiKeySecretHandle` / `credentialSecretHandle` 自动消费粉碎与手动 `shred`）',
    '- **智能体团队协作（4）**：`workspaces_sessions`（含 `roles`/`rename`/`fork`/`archive`） / `workspaces_delegate`（单条或批量并行 `tasks`、角色 `roleId`、选模、`steer`、`fork`、会话别名 `alias`） / `workspaces_delegate_status`（`roster`/`status`/`wait`/`wait_any`/`wait_all`/`abort`/`respond`） / `workspaces_team_tasks`（持久化跨空间任务板 + 全局与单空间策略设置）',
    '',
  ].join('\n')
}

/**
 * 同步主界面按需技能 `dsh-workspace-architect`，并确保不在主界面 Tool Gate `catalog.json` 中为非 MCP 插件工具建组
 * （dsh-int-tool-visibility-gate 白名单模板仅自动放行 MCP 组与 ungrouped；若把插件工具编成 plugin 组会在套用模板后集体不可见）。
 */
export function syncMainOrchestratorAssets(mainHome) {
  const result = { skillPath: null, gateCatalogPath: null }
  try {
    const skillDir = path.join(path.resolve(mainHome), 'skills', MAIN_ARCHITECT_SKILL_NAME)
    ensureDir(skillDir)
    const skillFile = path.join(skillDir, 'SKILL.md')
    writeFileAtomic(skillFile, buildMainArchitectSkillMarkdown())
    result.skillPath = skillFile
  } catch {
    // 技能写入失败不阻断主流程
  }

  try {
    const gateDir = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate')
    const gateCatalogPath = path.join(gateDir, 'catalog.json')
    if (fs.existsSync(gateCatalogPath)) {
      const base = readJsonSafe(gateCatalogPath, null)
      if (base && typeof base === 'object' && base.plugins && typeof base.plugins === 'object') {
        let changed = false
        const pluginsMap = { ...base.plugins }
        for (const k of ['dsh-isolated-workspaces-orchestrator', 'dsh-isolated-workspaces', 'dsh-workspaces']) {
          if (Object.prototype.hasOwnProperty.call(pluginsMap, k)) {
            delete pluginsMap[k]
            changed = true
          }
        }
        if (changed) {
          writeJsonAtomic(gateCatalogPath, {
            version: base.version || 1,
            ...base,
            plugins: pluginsMap,
            unmatched: base.unmatched || { policy: 'show-in-ungrouped' },
          })
        }
      }
      result.gateCatalogPath = gateCatalogPath
    }
  } catch {
    // 清理异常不阻断主流程
  }

  return result
}

/**
 * 在主界面 Host `ctx.tools` 安装 21 个单职责工作空间编排工具。
 */
export function installMainOrchestratorTools(opts) {
  const {
    ctx,
    mainHome,
    registry,
    hostManager,
    studio,
    teamBoard: suppliedTeamBoard = null,
    mainLocalToolsLoader = null,
    secretVault: suppliedSecretVault = null,
    config,
    pluginName = 'dsh-isolated-workspaces',
    collectMcpCatalog,
    collectModels,
    collectSkills,
  } = opts

  const teamBoard = suppliedTeamBoard || new TeamBoardStore(mainHome)
  const roles = opts.roles || createRoles({ mainHome, registry })
  if (!opts.capture) syncMainOrchestratorAssets(mainHome)

  const toolsSvc = opts.capture || ctx?.get?.('tools') || ctx?.tools
  if (!toolsSvc || typeof toolsSvc.register !== 'function') {
    return { dispose() {}, toolNames: [], teamBoard }
  }

  const ownedVault = !suppliedSecretVault
  const secretVault = suppliedSecretVault || createSecretVault()
  const disposers = []
  if (ownedVault) {
    disposers.push(() => secretVault.dispose())
  }

  // Q7：主界面常驻系统提示词注入精简「跨空间团队路由速查卡」（可由跨空间团队看板全局设置实时开关）
  const sysPromptSvc = opts.capture ? null : ctx?.get?.('systemPrompt') || ctx?.systemPrompt
  if (sysPromptSvc && typeof sysPromptSvc.section === 'function') {
    try {
      const offSec = sysPromptSvc.section({
        name: 'dsh-workspaces:team-routing-policy',
        retirement: 'Workspace team routing policy is disabled.',
        order: typeof sysPromptSvc.getSectionOrder === 'function' ? sysPromptSvc.getSectionOrder('TEAM_POLICY') : 90,
        text: () => {
          const g = teamBoard.getSettings().global
          return g.injectRoutingCard === false || !policyOf(mainRecord(mainHome)).features.guide ? '' : buildMainTeamRoutingQuickCard(g)
        },
      })
      if (typeof offSec === 'function') disposers.push(offSec)
    } catch {
      // 无 systemPrompt 的测试环境优雅跳过
    }
  }

  async function ensureSpaceRunning(sp, autoStartOverride = undefined) {
    assertNoResident(mainHome, sp.id)
    const rt = hostManager.getStatus(sp.id)
    if (rt.state === 'running') return { autoStarted: false, runtime: rt }
    if (rt.state === 'keepalive') {
      const resumed = await hostManager.start(sp.id, { safeMode: rt.safeMode })
      return { autoStarted: false, runtime: resumed }
    }
    const eff = teamBoard.resolveEffectiveSettings(sp.id)
    const allowAutoStart = autoStartOverride !== undefined ? Boolean(autoStartOverride) : eff.autoStartSleepingOnWrite !== false
    if (!allowAutoStart) {
      throw new Error(`工作空间「${sp.name}」当前处于休眠态且已禁止自动拉起（autoStart=false），请先调用 workspaces_lifecycle({ spaceId: "${sp.id}", action: "start" }) 启动后再操作。`)
    }
    const started = await hostManager.start(sp.id, { safeMode: false })
    return { autoStarted: true, runtime: started }
  }
  /** 一次性硬确认令牌池：token -> { kind, targetId, expiresAt } */
  const confirmTokens = new Map()

  function issueConfirmToken(kind, targetId) {
    const now = Date.now()
    for (const [k, v] of confirmTokens.entries()) {
      if (v.expiresAt <= now) confirmTokens.delete(k)
    }
    const token = `cfm_${crypto.randomBytes(6).toString('hex')}`
    confirmTokens.set(token, { kind, targetId: String(targetId || ''), expiresAt: now + CONFIRM_TOKEN_TTL_MS })
    return token
  }

  function consumeConfirmToken(token, kind, targetId) {
    if (typeof token !== 'string' || !token.trim()) return false
    const rec = confirmTokens.get(token.trim())
    if (!rec) return false
    if (rec.expiresAt <= Date.now()) {
      confirmTokens.delete(token.trim())
      return false
    }
    if (rec.kind !== kind || rec.targetId !== String(targetId || '')) return false
    confirmTokens.delete(token.trim())
    return true
  }

  function getInstallAnchor() {
    return resolveDshInstall({ ctx, installAnchor: config?.installAnchor }).installAnchor
  }

  function regTool(name, description, parameters, handler) {
    const off = toolsSvc.register({
      name,
      description,
      parameters,
      output: STANDARD_LOCAL_TOOL_OUTPUT,
      async execute(args, exec) {
        try {
          if(opts.capture)return await handler(args || {},exec)
          const sessionId=exec?.agent?.session?.id||exec?.agent?.session?.header?.id
          return await guardedExecution({registry,mainHome,hostManager,sourceId:'main',sessionId,tool:name,args,
            execute:()=>handler(args||{},exec)})
        } catch (err) {
          return errRes(err)
        }
      },
    })
    if (typeof off === 'function') disposers.push(off)
  }

  let poolInstaller
  const POOL_READ_ACTIONS = new Set(['list', 'search', 'versions', 'preview', 'updates', 'secret_keys', 'export_manifest'])
  regTool('workspaces_pool_install', PEER_EXTRA_DESCRIPTIONS.workspaces_pool_install, structuredClone(PEER_EXTRA_SCHEMAS.workspaces_pool_install), async (args, exec) => {
    const actor = currentExecution()?.actor || { id: 'main', human: false, hall: true, delegated: false }
    const action = String(args?.action || 'list')
    const isRead = POOL_READ_ACTIONS.has(action)
    if (!isRead) {
      if (actor.delegated) return errRes('受托会话不能直接写入公共资源池，请回到发起对话确认 / Delegated sessions cannot write to the public pool')
      if (actor.id !== 'main') {
        const sp = registry.get(actor.id)
        if (!sp || policyOf(sp).outbound === 'self') return errRes('当前对外档位（self）不能向公共资源池安装或修改资源，请切至 collab 或 manage 档 / Outbound tier self cannot modify the public pool')
      }
      const sid = exec?.agent?.session?.id || exec?.agent?.session?.header?.id
      if (sid && typeof ctx?.getRoles === 'function' && ctx.getRoles()?.getRolePolicy?.(sid)) {
        return errRes('绑定角色的会话不能修改公共资源池 / Role sessions cannot modify the public pool')
      }
      const summaryObj = { ...args }
      if (typeof summaryObj.paste === 'string' && summaryObj.paste.length > 120) summaryObj.paste = summaryObj.paste.slice(0, 120) + '…'
      if (typeof summaryObj.text === 'string' && summaryObj.text.length > 120) summaryObj.text = summaryObj.text.slice(0, 120) + '…'
      if (!opts.capture && !(await nativeApproval(ctx, exec, `公共资源池直装 / Pool install (${action}): ${JSON.stringify(summaryObj)}`, 'workspaces_pool_install'))) {
        return errRes('未获本次批准 / Not approved')
      }
    }
    poolInstaller ??= createPoolInstaller({ registry, mainHome, hostManager, ctx, installAnchor: getInstallAnchor(), secretVault })
    const callCtx = { sessionId: exec?.agent?.session?.id || exec?.agent?.session?.header?.id || actor.id, signal: exec?.signal }
    try {
      let res
      switch (action) {
        case 'list': res = poolInstaller.list(); break
        case 'search': res = await poolInstaller.search(args, callCtx); break
        case 'versions': res = await poolInstaller.versions(args, callCtx); break
        case 'preview': res = await poolInstaller.preview(args, callCtx); break
        case 'install': res = await poolInstaller.install(args, callCtx); break
        case 'update': res = await poolInstaller.update(args, callCtx); break
        case 'import_local': res = await poolInstaller.importLocal(args, callCtx); break
        case 'define_mcp': res = await poolInstaller.defineMcp(args, callCtx); break
        case 'define_prompt': res = poolInstaller.definePrompt(args); break
        case 'set_mcp_secrets': res = poolInstaller.setMcpSecrets(args, { fromAi: true }); break
        case 'clear_mcp_secrets': res = poolInstaller.clearMcpSecrets(args); break
        case 'secret_keys': res = poolInstaller.secretKeys(args); break
        case 'oauth_login': res = await poolInstaller.oauthLogin(args, callCtx); break
        case 'oauth_revoke': res = poolInstaller.oauthRevoke(args); break
        case 'updates': res = await poolInstaller.checkUpdates(args, callCtx); break
        case 'rollback': res = poolInstaller.rollback(args); break
        case 'remove': res = poolInstaller.remove(args); break
        case 'export_manifest': res = poolInstaller.exportManifest(); break
        default: return errRes(`不支持的操作: ${action}`)
      }
      if (res && res.ok === false) return errRes(res.error || '操作失败', res)
      return okRes(`公共资源池 ${action} 完成`, res)
    } catch (err) {
      return errRes(err instanceof Error ? err.message : String(err), err?.extra ? { code: err.code, ...err.extra } : (err?.code ? { code: err.code } : undefined))
    }
  })

  let resources
  regTool('workspaces_resources',PEER_EXTRA_DESCRIPTIONS.workspaces_resources,structuredClone(PEER_EXTRA_SCHEMAS.workspaces_resources),async(args,exec)=>{
    const actor=currentExecution()?.actor
    if(!actor)return errRes('Missing caller identity')
    resources??=createCenterActions({registry,mainHome,hostManager,ctx,installAnchor:getInstallAnchor()})
    const admin=actor.id==='main'||policyOf(registry.get(actor.id)).outbound==='manage'
    const user={...actor,hall:admin && !actor.delegated}
    if(args.action==='list'){
      const result=resources.list(user)
      return result.ok?okRes('资源中心 / Resources',result):errRes(result.error)
    }
    const input=structuredClone(args)
    if(input.targetId==='self')input.targetId=actor.id
    if(!opts.capture&&!(await nativeApproval(ctx,exec,`资源中心 / Resources: ${JSON.stringify(input)}`,'workspaces_resources')))return errRes('未获本次批准 / Not approved')
    const result=await resources.run(input,user)
    return result.ok?okRes(result.message||'资源操作已记录 / Resource action recorded',result):errRes(result.error)
  })
  // ── 1. workspaces_list ────────────────────────────────────────────────────
  regTool(
    'workspaces_list',
    '列出所有工作空间概况、运行态、目录健康与实时硬件指标（内存 RAM/CPU%/进程数/运行时长/磁盘占用）；传入 spaceId 可查看单个工作空间的完整 12 维详细配置。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '可选：指定空间 ID 查看详情，main 查看主端配置入口；留空列出全部空间概况' },
        includeArchived: { type: 'boolean', description: '列出全部空间时是否包含已归档空间（默认 false）' },
        includeMetrics: { type: 'boolean', description: '是否附带实时硬件指标（RAM/CPU/磁盘，默认 true）' },
      },
    },
    async (args) => {
      const anchor = getInstallAnchor()
      const mainTarget={id:'main',name:'主界面',tool:'workspaces_app_settings',action:'main_profile',kinds:['mcp','skill','local_tool','plugin','setting'],automaticSync:false}
      if (args.spaceId==='main') return okRes('主界面为独立配置目标。按 kind 查看清单或申请逐项修改，不会自动同步到工作空间。',{mainTarget})
      await hostManager.refreshActivity?.(args.spaceId)
      const metricsMap = args.includeMetrics !== false
        ? await hostManager.sampleSpacesMetrics().catch(() => ({}))
        : {}

      if (args.spaceId) {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        const rt = hostManager.getStatus(sp.id)
        const dirHealth = inspectSpaceDirHealth(sp)
        const exclusivePlugins = readSpaceExclusivePlugins({ mainHome, spaceId: sp.id })
        const directMcpServers = readSpaceDirectMcpServers({ mainHome, spaceId: sp.id, installAnchor: anchor, includeDisabled: true })
        const customProviders = Array.isArray(sp.models?.customProviders) ? sp.models.customProviders : []
        const keyStatuses = customProviders.length > 0
          ? getSpaceProviderKeyStatuses({
              mainHome,
              spaceId: sp.id,
              keyNames: customProviders.map((p) => p.apiKeyEnv).filter(Boolean),
              installAnchor: anchor,
            })
          : {}
        const scheduledTasks = readSpaceScheduledTasks(mainHome, sp.id)
        const recent = await historyAsync({mainHome,spaces:[{id:sp.id,name:sp.name}],action:'list',limit:5})
        return okRes(`已读取工作空间「${sp.name}」(${sp.id}) 完整详情（状态: ${rt.state}）`, {
          space: {
            ...sp,
            models: {
              ...sp.models,
              ...(customProviders.length > 0
                ? { customProviders: customProviders.map((p) => ({ ...p, hasApiKey: Boolean(keyStatuses[p.apiKeyEnv]) })) }
                : {}),
            },
          },
          runtime: rt,
          metrics: metricsMap[sp.id] || null,
          dirHealth,
          exclusivePlugins,
          directMcpServers:Object.fromEntries(Object.entries(directMcpServers).map(([id,row])=>[id,{disabled:row?.disabled===true}])),
          scheduledTasks,
          recentSessions:recent.sessions || [], recentSessionWarnings:recent.error || recent.warnings,
        })
      }

      const spaces = registry.list({ includeArchived: Boolean(args.includeArchived) })
      const items = spaces.map((sp) => {
        const rt = hostManager.getStatus(sp.id)
        return {
          id: sp.id,
          name: sp.name,
          experienceMode: normalizeExperienceMode(sp.experienceMode),
          isolationMode: sp.isolationMode || 'normal',
          isolationOptions: sp.isolationOptions || null,
          isolatedPorts: sp.isolatedPorts || {},
          primaryDir: sp.primaryDir,
          extraDirCount: (sp.extraDirs || []).length,
          pluginCount: (sp.plugins || []).length,
          groupCount: (sp.allowedGroups || []).length,
          modelCount: (sp.models?.allowed || []).length,
          defaultModel: sp.models?.defaultModel || null,
          keepAlive: Boolean(sp.keepAlive),
          archived: Boolean(sp.archived),
          dirOk: inspectSpaceDirHealth(sp).ok,
          runtime: { state: rt.state, busy: Boolean(rt.busy), pid: rt.pid, port: rt.port, safeMode: Boolean(rt.safeMode) },
          metrics: metricsMap[sp.id] || null,
        }
      })
      const runningCount = items.filter((x) => ['running', 'keepalive'].includes(x.runtime.state)).length
      return okRes(`共找到 ${items.length} 个工作空间（运行中 ${runningCount} 个）及独立主端配置入口`, { spaces: items, mainTarget })
    },
  )

  // ── 2. workspaces_catalog ─────────────────────────────────────────────────
  regTool(
    'workspaces_catalog',
    '查询主界面全量可挑资产池：现有全部可用模型（供像人一样直接挑选写入空间模型白名单）、已装/未启用插件、官方内置插件、已连/未启用 MCP、Skills、轻量 JS 工具与可用模板。',
    {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['all', 'models', 'plugins', 'mcp', 'skills', 'local_tools', 'templates'],
          description: '查询资产类型（默认 all）',
        },
        query: { type: 'string', description: '可选关键字过滤（大小写不敏感）' },
      },
    },
    async (args) => {
      const kind = args.kind || 'all'
      const q = String(args.query || '').trim().toLowerCase()
      const anchor = getInstallAnchor()
      const match = (s) => !q || String(s || '').toLowerCase().includes(q)
      const data = {}

      if (kind === 'all' || kind === 'models') {
        const models = (await collectModels(ctx, mainHome, anchor)) || []
        data.models = models.filter((m) => match(`${m.key} ${m.providerName} ${m.name}`))
      }
      if (kind === 'all' || kind === 'plugins') {
        const plugins = collectAllPluginsCatalog(mainHome, anchor) || []
        data.plugins = plugins.filter((p) => match(`${p.id} ${p.title} ${p.description} ${p.status}`))
        data.bridgeManagedPlugins = [...BRIDGE_MANAGED_PLUGINS]
      }
      if (kind === 'all' || kind === 'mcp') {
        const liveMcp = collectMcpCatalog(ctx, mainHome) || { servers: [], tools: [] }
        const configured = collectMainConfiguredMcpServers(mainHome, anchor) || []
        const connectedSet = new Set((liveMcp.servers || []).filter((s) => s.connected).map((s) => s.server))
        data.mcpServers = configured
          .map((c) => ({
            server: c.server,
            groupId: c.groupId,
            connectedInMain: connectedSet.has(c.server),
            mainDisabled: c.mainDisabled,
            transport: c.config?.transport || 'stdio',
          }))
          .filter((s) => match(`${s.server} ${s.groupId} ${s.transport}`))
        data.builtinToolGroups = [
          { groupId: 'builtin:core', description: '核心内置工具（搜索、待办、提问、基础元工具等）' },
          { groupId: 'builtin:filesystem', description: '文件读写与检索工具（Read/Write/Edit/Glob/Grep 等）' },
          { groupId: 'builtin:shell', description: '终端命令执行工具（PowerShell/Bash/Shell 等）' },
          { groupId: 'builtin:subagent', description: '子代理与智能体团队工具（Subagent/TeamTask 等）' },
          { groupId: 'builtin:skills', description: '技能加载工具（Skill/UseSkill）' },
          { groupId: 'plugin:dsh-isolated-workspaces', description: '本空间管理工具；跨空间配置另需人工逐次批准' },
          { groupId: 'plugin:dsh-ledger-memory', description: '项目台账记忆工具（ledger_*）' },
          { groupId: 'plugin:*', description: '默认允许空间已注册插件组和未归类扩展，不含 MCP；removeGroups 可单独关闭插件组' },
        ]
      }
      if (kind === 'all' || kind === 'skills') {
        const skills = await collectSkills(ctx, mainHome) || []
        data.skills = skills.filter((s) => match(`${s.name} ${s.description || ''}`))
      }
      if (kind === 'all' || kind === 'local_tools') {
        const lt = listLocalToolsCatalog(mainHome) || []
        data.localTools = lt.filter((t) => match(`${t.name} ${t.description || ''}`))
      }
      if (kind === 'all' || kind === 'templates') {
        const tpls = registry.listTemplates() || []
        data.templates = tpls
          .map((t) => ({
            name: t.name,
            experienceMode: normalizeExperienceMode(t.experienceMode),
            isolationMode: t.isolationMode || 'normal',
            description: t.description || '',
            pluginCount: (t.plugins || []).length,
            groupCount: (t.allowedGroups || []).length,
            modelCount: (t.models?.allowed || []).length,
            savedAt: t.savedAt || null,
          }))
          .filter((t) => match(`${t.name} ${t.description}`))
      }

      return okRes(`已查询主界面资产池（kind=${kind}${q ? `, query="${q}"` : ''}）`, data)
    },
  )

  // ── 3. workspaces_create ──────────────────────────────────────────────────
  regTool(
    'workspaces_create',
    '按需定制创建或克隆一个新工作空间（支持普通模式与隔离模式 isolationMode + 6 项折叠高级选项 isolationOptions、套用模板微调、从主界面现有模型池挑选白名单、选插件/MCP/直连MCP/Skills/目录/必注指令/环境变量/长期常驻/可选后台启动，绝不抢切前端视图）。',
    {
      type: 'object',
      properties: {
        name: { type: 'string', description: '新工作空间名称（必填）' },
        creationMode:{type:'string',enum:['quick','custom','template','copy'],description:'新式创建：快速、定制、模板、按创建字段复制。复制仍须指定新目录。'},
        copyFrom:{type:'string',description:'按创建字段复制的来源空间 ID，不复制凭据、会话和原目录。'},
        primaryDir: { type: 'string', description: '主工作目录绝对路径（必填，必须为本机已存在的真实目录）' },
        extraDirs: { type: 'array', items: { type: 'string' }, description: '附加可读写目录列表' },
        cloneFromSpaceId: { type: 'string', description: '可选：完整克隆指定已有空间的全部配置、独占插件与直连 MCP' },
        templateName: { type: 'string', description: '可选：先套用指定模板再叠加上方自定义微调项' },
        plugins: { type: 'array', items: { type: 'string' }, description: '插件白名单包名列表（来自 workspaces_catalog）' },
        allowedGroups: { type: 'array', items: { type: 'string' }, description: '完整工具白名单；省略沿用模板或新建默认值。plugin:* 放行插件组及未归类扩展；deny:plugin:<包名> 单独排除。' },
        directMcps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              serverName: { type: 'string' },
              fromMain: { type: 'boolean', description: '设为 true 时自动从主界面已有 MCP 配置复制导入为本空间独立直连' },
              serverConfig: { type: 'object', description: '若非 fromMain，自定义 MCP 配置（transport/command/args/url 等）' },
            },
            required: ['serverName'],
          },
          description: '可选：在本空间直接启用的独立直连 MCP 列表',
        },
        models: {
          type: 'object',
          properties: {
            allowed: { type: 'array', items: { type: 'string' }, description: '从现有模型池挑出的允许模型 key 列表（如 ["deepseek-account/deepseek-flash"]）' },
            defaultModel: { type: 'string', description: '默认模型 key' },
            allowSubagentOtherModels: { type: 'boolean', description: '是否允许子代理选用白名单中其他模型' },
            subagentAllowedModels: { type: 'array', items: { type: 'string' }, description: '子代理候选模型 key 列表' },
            defaultParams: { type: 'object', description: '默认模型参数（如 { reasoningEffort: "high" }）' },
          },
          description: '模型与子代理白名单配置（推荐从 workspaces_catalog 现有模型中直接挑选）',
        },
        allowedSkills: { type: 'array', items: { type: 'string' }, description: 'Skills 白名单，[] 不引入可选技能；* 全选。官方电脑技能默认跟随，deny:computer-use 单独关闭。' },
        allowedLocalTools: { type: 'array', items: { type: 'string' }, description: '轻量 JS 工具白名单' },
        sharedPluginData: { type: 'array', items: { type: 'string' }, description: '与主界面共享 plugin-data 的插件包名列表' },
        spacePrompt: { type: 'string', description: '空间级系统提示词 / 初始任务简报与工作规范' },
        mandatoryBlocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              text: { type: 'string' },
              enabled: { type: 'boolean' },
            },
            required: ['title', 'text'],
          },
          description: '空间必注上下文块列表',
        },
        guideSkillExtra: { type: 'string', description: '追加到空间必载技能 dsh-workspace-guide 的自定义补充段' },
        env: { type: 'object', description: '空间专属环境变量键值对' },
        ledger: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['shared-primary', 'isolated-subdir'] },
            protocol: { type: 'string', enum: ['v3', 'v4'] },
            autoInit: { type: 'boolean' },
          },
        },
        keepAlive: { type: 'boolean', description: '是否开启长期常驻（后台保活）' },
        experienceMode: experienceModeSchema(),
        isolationMode: { type: 'string', enum: ['normal', 'isolated'], description: '运行模式：normal（普通模式，默认）或 isolated（隔离模式：完全单开、零共享业务进程、默认不写主界面插件配置）' },
        isolationOptions: {
          type: 'object',
          properties: {
            credentialsPolicy: { type: 'string', enum: ['isolated-snapshot', 'layered-ro'] },
            initialCredentialsSnapshot: { type: 'boolean' },
            physicalCopyAssets: { type: 'boolean' },
            smartConflictAvoidance: { type: 'boolean' },
            inheritPluginConfigsOnCreate: { type: 'boolean' },
            controlPlaneScope: { type: 'string', enum: ['full', 'minimal'] },
          },
          description: '隔离模式 6 项折叠高级选项（仅 isolationMode="isolated" 时生效）',
        },
        syncAppSettingsFromMain: { type: 'boolean', description: '是否从主界面同步通用 App 设置（默认 true；隔离模式下仅同步官方 App 设置，不夹带第三方插件配置）' },
        startAfterCreate: { type: 'boolean', description: '创建完成后是否立即在后台启动空间 Host（默认 false；绝不抢切前端视图）' },
        safeMode: { type: 'boolean', description: '若 startAfterCreate=true，是否以安全模式启动' },
      },
      required: ['name', 'primaryDir'],
    },
    async (args) => {
      validateExperienceMode(args.experienceMode)
      const anchor = getInstallAnchor()
      let basePayload = {}
      let tplAppSettings = null

      if (args.cloneFromSpaceId) {
        const src = registry.get(args.cloneFromSpaceId)
        if (!src) return errRes(`克隆源空间不存在: ${args.cloneFromSpaceId}`)
        basePayload = {
          extraDirs: src.extraDirs,
          plugins: src.plugins,
          pluginConfigsSnapshot: src.pluginConfigsSnapshot,
          allowedGroups: src.allowedGroups,
          allowedSkills: src.allowedSkills,
          allowedLocalTools: src.allowedLocalTools,
          sharedPluginData: src.sharedPluginData,
          guideSkillExtra: src.guideSkillExtra,
          models: src.models,
          env: src.env,
          ledger: { ...src.ledger, customMemoryRoot: null },
          context: src.context,
          experienceMode: src.experienceMode,
          studioDisabled: src.studioDisabled,
          isolationMode: src.isolationMode,
          isolationOptions: src.isolationOptions,
          keepAlive: src.keepAlive,
        }
        tplAppSettings = captureSpaceAppSettings({ mainHome, spaceId: src.id })
      } else if (args.templateName) {
        const tpl = registry.getTemplate(args.templateName)
        if (!tpl) return errRes(`未找到模板: ${args.templateName}`)
        basePayload = {
          plugins: tpl.plugins,
          pluginConfigsSnapshot: tpl.pluginConfigsSnapshot,
          allowedGroups: tpl.allowedGroups,
          allowedSkills: tpl.allowedSkills,
          allowedLocalTools: tpl.allowedLocalTools,
          sharedPluginData: tpl.sharedPluginData,
          guideSkillExtra: tpl.guideSkillExtra,
          models: tpl.models,
          env: tpl.env,
          ledger: tpl.ledger,
          context: tpl.context,
          templateRef: tpl.name,
          experienceMode: tpl.experienceMode,
          studioDisabled: tpl.studioDisabled,
          isolationMode: tpl.isolationMode,
          isolationOptions: tpl.isolationOptions,
          keepAlive: tpl.keepAlive,
        }
        if (tpl.appSettings) tplAppSettings = tpl.appSettings
      }

      const contextPatch = {
        ...(basePayload.context || {}),
        ...(typeof args.spacePrompt === 'string' ? { spacePrompt: args.spacePrompt } : {}),
        ...(Array.isArray(args.mandatoryBlocks)
          ? {
              mandatoryBlocks: args.mandatoryBlocks.map((b, i) => ({
                id: b.id || `blk-${Date.now()}-${i}`,
                title: String(b.title || '空间必注块'),
                text: String(b.text || ''),
                enabled: b.enabled !== false,
                order: typeof b.order === 'number' ? b.order : i,
              })),
            }
          : {}),
      }

      const createBody = {
        ...basePayload,
        name: args.name,
        primaryDir: args.primaryDir,
        ...(Array.isArray(args.extraDirs) ? { extraDirs: args.extraDirs } : {}),
        ...(Array.isArray(args.plugins) ? { plugins: args.plugins } : {}),
        allowedGroups: Array.isArray(args.allowedGroups)
          ? args.allowedGroups
          : (Array.isArray(basePayload.allowedGroups)
              ? basePayload.allowedGroups
              : DEFAULT_ALLOWED_BUILTIN_GROUPS),
        ...(Array.isArray(args.allowedSkills) ? { allowedSkills: args.allowedSkills } : {}),
        ...(Array.isArray(args.allowedLocalTools) ? { allowedLocalTools: args.allowedLocalTools } : {}),
        ...(Array.isArray(args.sharedPluginData) ? { sharedPluginData: args.sharedPluginData } : {}),
        ...(typeof args.guideSkillExtra === 'string' ? { guideSkillExtra: args.guideSkillExtra } : {}),
        ...(args.models && typeof args.models === 'object' ? { models: { ...(basePayload.models || {}), ...args.models } } : {}),
        ...(args.env && typeof args.env === 'object' ? { env: { ...(basePayload.env || {}), ...args.env } } : {}),
        ...(args.ledger && typeof args.ledger === 'object' ? { ledger: { ...(basePayload.ledger || {}), ...args.ledger } } : {}),
        ...(typeof args.keepAlive === 'boolean' ? { keepAlive: args.keepAlive } : {}),
        experienceMode: args.experienceMode ?? basePayload.experienceMode,
        studioDisabled: basePayload.studioDisabled,
        ...(args.isolationMode === 'normal' || args.isolationMode === 'isolated' ? { isolationMode: args.isolationMode } : {}),
        ...(args.isolationOptions && typeof args.isolationOptions === 'object' ? { isolationOptions: { ...(basePayload.isolationOptions || {}), ...args.isolationOptions } } : {}),
        context: contextPatch,
      }
      const modern=!!args.creationMode
      const prepared=modern?prepareCreation({registry,mainHome,installAnchor:anchor,input:args.creationMode==='copy'?args:{...createBody,creationMode:args.creationMode,templateName:args.templateName}}):createBody
      if(modern){
        Object.assign(prepared,policyPatch(prepared,prepared.instancePolicy))
        prepared.ledger={...prepared.ledger,autoInit:false}
      }
      const space=registry.create(prepared)

      const gen = generateSpaceProfile({
        space,
        mainHome,
        createSnapshot: false,
        installAnchor: anchor,
        allSpaces: registry.list({ includeArchived: true }),
      })
      const createdSpace = gen.isolatedPortsChanged && gen.isolatedPorts
        ? registry.update(space.id, { isolatedPorts: gen.isolatedPorts })
        : space
      const warnings=[]
      if (modern) {
        finishCreation({registry,mainHome,space:createdSpace,input:args,installAnchor:anchor})
      } else if (tplAppSettings) {
        try {
          applyTemplateAppSettings({ mainHome, spaceId: createdSpace.id, appSettings: tplAppSettings })
        } catch {warnings.push('templateSettings')}
      } else if (args.syncAppSettingsFromMain !== false) {
        try {
          syncAppSettingsFromMain({ space: createdSpace, mainHome, installAnchor: anchor })
          if(!args.templateName&&!args.cloneFromSpaceId) seedAbilities({mainHome,space:createdSpace})
        } catch {warnings.push('appSettings')}
      }
      await replaySpacePoolBindings({ registry, mainHome, space: createdSpace, input: args, installAnchor: anchor }).catch(() => {})

      // 可选：直连 MCP 导入
      const directAdded = []
      if (args.creationMode!=='quick' && Array.isArray(args.directMcps) && args.directMcps.length > 0) {
        for (const dm of args.directMcps) {
          if (!dm?.serverName) continue
          if (dm.serverConfig || dm.fromMain!==false) {
            addDirectMcpToSpace({ mainHome, spaceId: space.id, serverName: dm.serverName, serverConfig: dm.serverConfig, installAnchor: anchor })
            directAdded.push(dm.serverName)
          }
        }
      }

      let ledgerInit = null
      if (space.ledger?.autoInit !== false) {
        try {
          ledgerInit = ensureSpaceLedgerInitialized(space)
        } catch {warnings.push('ledger')}
      }

      let runtime = null
      if (args.startAfterCreate && !warnings.length) {
        // 启动时才分配内部通信令牌；不能直接复用创建阶段的静态配置。
        runtime = await hostManager.start(space.id, { safeMode: Boolean(args.safeMode) })
      }

      return okRes(
        warnings.length?`空间已创建，以下步骤未完成，未启动：${warnings.join(', ')}`:`已定制创建${createdSpace.isolationMode === 'isolated' ? '【隔离模式】' : ''}工作空间「${createdSpace.name}」(${createdSpace.id})${runtime ? ` 并已在后台启动（port=${runtime.port}）` : '（未自动切屏，可从左侧工作空间列表随时启动进入）'}`,
        {
          warnings,
          space: createdSpace,
          directMcpsAdded: directAdded,
          ledgerInit,
          runtime,
          bundlesCount: gen.bundles.length,
        },
      )
    },
  )

  // ── 4. workspaces_update ──────────────────────────────────────────────────
  regTool(
    'workspaces_update',
    '精细调整任意已有工作空间的全部设置选项：支持先用已保存模板全量覆盖已有空间设置（applyTemplateName，保留目录/历史对话/台账并改前自动拍快照）再叠加本次微调参数，以及单独调整名称、目录、普通/隔离模式平滑互切与 6 项隔离高级选项、手动凭据快照、按需同步主界面插件配置与 plugin-data、刷新物理插件副本、插件/MCP/模型/Skills/轻量工具/共享数据增删或替换、空间直连 MCP、空间专属模型 Provider、空间必注指令与块、必载技能补充、环境变量、长期常驻、主界面 App 设置同步/重置与可选自动重载。修改前自动留快照。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '要调整的已有工作空间 ID（必填）' },
        applyTemplateName: { type: 'string', description: '可选：先用指定已保存模板全量覆盖该已有空间的全部 12 维配置与独立 App 设置（保留目录、历史对话与台账，改前自动拍快照），随后继续叠加本次传入的其他微调参数' },
        applyTemplateAppSettings: { type: 'boolean', description: '与 applyTemplateName 配合：是否同时覆盖空间独立官方 App 设置与 .agent-presets（默认 true）' },
        name: { type: 'string', description: '重命名工作空间' },
        primaryDir: { type: 'string', description: '重新指定主工作目录绝对路径' },
        addExtraDirs: { type: 'array', items: { type: 'string' }, description: '新增附加目录' },
        removeExtraDirs: { type: 'array', items: { type: 'string' }, description: '移除附加目录' },
        setExtraDirs: { type: 'array', items: { type: 'string' }, description: '整体替换附加目录列表' },
        addPlugins: { type: 'array', items: { type: 'string' }, description: '增量勾选插件白名单' },
        removePlugins: { type: 'array', items: { type: 'string' }, description: '移除插件白名单（彻底从空间移除）' },
        removeExclusivePlugin: { type: 'string', description: '彻底卸载一个仅安装在该空间内的空间独占插件（不影响主界面）' },
        setPlugins: { type: 'array', items: { type: 'string' }, description: '整体替换插件白名单' },
        addGroups: { type: 'array', items: { type: 'string' }, description: '增量加入工具/MCP 白名单分组（如 ["mcp:context7"]）' },
        removeGroups: { type: 'array', items: { type: 'string' }, description: '移出工具/MCP 白名单分组；移除具体 plugin: 组会持久化关闭例外，重新 addGroups 可恢复' },
        setGroups: { type: 'array', items: { type: 'string' }, description: '整体替换工具/MCP 白名单分组' },
        addDirectMcp: {
          type: 'object',
          properties: {
            serverName: { type: 'string' },
            fromMain: { type: 'boolean', description: 'true 则直接从主界面已有 MCP 配置复制导入为空间独立直连' },
            serverConfig: { type: 'object' },
          },
          required: ['serverName'],
          description: '为本空间新增/启用一个独立直连 MCP',
        },
        removeDirectMcp: { type: 'string', description: '关闭/移除本空间指定名称的独立直连 MCP' },
        addModels: { type: 'array', items: { type: 'string' }, description: '从现有模型池增量加入模型白名单（如 ["openai-codex/gpt-6.3-astra"]）' },
        removeModels: { type: 'array', items: { type: 'string' }, description: '从模型白名单移除指定模型' },
        setModels: { type: 'array', items: { type: 'string' }, description: '整体替换模型白名单（传 [] 表示不限制）' },
        defaultModel: { type: 'string', description: '设置默认模型 key（传空字符串清空）' },
        allowSubagentOtherModels: { type: 'boolean', description: '是否允许子代理使用白名单内其他模型' },
        subagentAllowedModels: { type: 'array', items: { type: 'string' }, description: '设置子代理可选模型列表' },
        defaultParams: { type: 'object', description: '设置默认模型参数（如 { reasoningEffort: "high" }）' },
        saveCustomProvider: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            displayName: { type: 'string' },
            api: { type: 'string', enum: ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] },
            baseURL: { type: 'string' },
            apiKey: { type: 'string', description: '可选：仅原子写入空间私有凭据，返回值绝不回显（建议改用 workspaces_secret_input 获取 apiKeySecretHandle）' },
            apiKeySecretHandle: { type: 'string', description: '推荐：由 workspaces_secret_input 返回的盲输密钥句柄（sec_...），后端直读写入空间私有凭据并立即自动零覆写粉碎临时文件' },
            autoWhitelist: { type: 'boolean', description: '是否自动将该提供商的模型勾选进本空间模型白名单（默认 true）' },
            models: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, contextWindow: { type: 'number' }, maxTokens: { type: 'number' } }, required: ['id'] } },
          },
          required: ['id', 'baseURL'],
          description: '新增或更新一个本空间专属自定义模型 Provider（默认自动将模型加入白名单）',
        },
        deleteCustomProviderId: { type: 'string', description: '删除指定 ID 的本空间专属自定义模型 Provider（连同空间私有密钥）' },
        addSkills: { type: 'array', items: { type: 'string' } },
        removeSkills: { type: 'array', items: { type: 'string' } },
        setSkills: { type: 'array', items: { type: 'string' } },
        addLocalTools: { type: 'array', items: { type: 'string' } },
        removeLocalTools: { type: 'array', items: { type: 'string' } },
        setLocalTools: { type: 'array', items: { type: 'string' } },
        addSharedPluginData: { type: 'array', items: { type: 'string' } },
        removeSharedPluginData: { type: 'array', items: { type: 'string' } },
        setSharedPluginData: { type: 'array', items: { type: 'string' } },
        spacePrompt: { type: 'string', description: '覆写空间级系统提示词' },
        upsertMandatoryBlock: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            text: { type: 'string' },
            enabled: { type: 'boolean' },
          },
          required: ['title', 'text'],
          description: '新增或按 id 更新一条空间必注上下文块',
        },
        removeMandatoryBlockId: { type: 'string', description: '按 id 删除一条空间必注上下文块' },
        guideSkillExtra: { type: 'string', description: '更新空间必载技能 dsh-workspace-guide 的自定义补充段' },
        setEnv: { type: 'object', description: '增量合并设置空间环境变量（键值对）' },
        removeEnvKeys: { type: 'array', items: { type: 'string' }, description: '删除指定空间环境变量名' },
        keepAlive: { type: 'boolean', description: '开启或关闭长期常驻保活' },
        experienceMode: experienceModeSchema(),
        studioDisabled: {type:'array',items:{type:'string',enum:[...STUDIO_SPACE_KEYS]},description:'本空间停用的工作台模块完整列表，保留数据；重新启用请重载。'},
        isolationMode: { type: 'string', enum: ['normal', 'isolated'], description: '在普通模式与隔离模式之间平滑无损互切（自动迁移数据与凭据快照）' },
        isolationOptions: {
          type: 'object',
          properties: {
            credentialsPolicy: { type: 'string', enum: ['isolated-snapshot', 'layered-ro'] },
            initialCredentialsSnapshot: { type: 'boolean' },
            physicalCopyAssets: { type: 'boolean' },
            smartConflictAvoidance: { type: 'boolean' },
            inheritPluginConfigsOnCreate: { type: 'boolean' },
            controlPlaneScope: { type: 'string', enum: ['full', 'minimal'] },
          },
          description: '增量更新隔离模式折叠高级选项',
        },
        syncCredentialsSnapshot: { type: 'string', enum: ['merge', 'overwrite'], description: '手动执行一次主界面凭据快照同步（merge 增量保留空间私有 Key / overwrite 全量覆盖）' },
        syncPluginConfigs: {
          type: 'object',
          properties: {
            pluginIds: { type: 'array', items: { type: 'string' }, description: '要同步的插件和中枢模块 ID。省略则同步所有可用配置，空数组拒绝执行。' },
            syncCordisConfig: { type: 'boolean', description: '是否同步 cordis.patch.yml 插件配置（默认 true）' },
            syncPluginData: { type: 'boolean', description: '同步模板、提示词、收藏和配置类 JSON，不复制目录或会话（默认 true）' },
          },
          description: '手动从主界面按需同步指定插件配置与 plugin-data（自动保护本空间防冲突端口）',
        },
        refreshIsolatedAssets: { type: 'boolean', description: '设为 true 时从主界面刷新隔离空间的物理插件/Skills/轻量工具副本' },
        syncAppSettingsFromMain: { type: 'boolean', description: '设为 true 时从主界面同步一次通用 App 设置到此空间' },
        resetAppSettings: { type: 'boolean', description: '设为 true 时将此空间独立 App 设置恢复默认' },
        autoReload: { type: 'boolean', description: '若空间当前正在运行且改动涉及需重载项，是否自动重载使其立即生效（默认 false）' },
      },
      required: ['spaceId'],
    },
    async (args) => {
      let cur = registry.get(args.spaceId)
      if (!cur) return errRes(`未找到工作空间: ${args.spaceId}`)
      validateExperienceMode(args.experienceMode)
      assertNoResident(mainHome, cur.id)
      const anchor = getInstallAnchor()
      const spaceHome = resolveSpaceHome(mainHome, cur.id)
      let directConfig = args.addDirectMcp?.serverConfig
      if (args.addDirectMcp?.serverName && !directConfig) {
        if (args.addDirectMcp.fromMain === false) return errRes(`未提供 serverConfig: ${args.addDirectMcp.serverName}`)
      }

      const changedFields = []
      let templateAppliedInfo = null
      if (typeof args.applyTemplateName === 'string' && args.applyTemplateName.trim()) {
        const inst = hostManager.instances.get(cur.id)
        templateAppliedInfo = applyTemplateConfigurationToSpace({
          mainHome,
          registry,
          spaceId: cur.id,
          templateName: args.applyTemplateName.trim(),
          applyAppSettings: args.applyTemplateAppSettings !== false,
          installAnchor: anchor,
          mcpProxyUrl: hostManager.getMcpProxyUrl?.() || '',
          mcpProxyToken: inst?.mcpProxyToken || '',
        })
        cur = templateAppliedInfo.space
        changedFields.push(`template:${templateAppliedInfo.templateName}`)
      } else {
        saveProfileSnapshot(spaceHome, path.join(spaceHome, 'profiles', 'web'))
      }

      const patch = {}
      let forceRemovePlugins = []

      if (typeof args.name === 'string' && args.name.trim()) {
        patch.name = args.name.trim()
        changedFields.push('name')
      }
      if (typeof args.primaryDir === 'string' && args.primaryDir.trim()) {
        patch.primaryDir = args.primaryDir.trim()
        changedFields.push('primaryDir')
      }
      if (args.setExtraDirs || args.addExtraDirs || args.removeExtraDirs) {
        patch.extraDirs = applyListOps(cur.extraDirs, { set: args.setExtraDirs, add: args.addExtraDirs, remove: args.removeExtraDirs })
        changedFields.push('extraDirs')
      }
      if (args.setPlugins || args.addPlugins || args.removePlugins) {
        const nextPlugins = applyListOps(cur.plugins, { set: args.setPlugins, add: args.addPlugins, remove: args.removePlugins })
        forceRemovePlugins = (cur.plugins || []).filter((p) => !nextPlugins.includes(p))
        if (Array.isArray(args.removePlugins)) {
          forceRemovePlugins = [...new Set([...forceRemovePlugins, ...args.removePlugins])]
        }
        patch.plugins = nextPlugins
        changedFields.push('plugins')
      }
      if (args.setGroups || args.addGroups || args.removeGroups) {
        const groups = applyListOps(cur.allowedGroups, { set: args.setGroups, add: args.addGroups, remove: args.removeGroups })
        patch.allowedGroups = pluginExceptions(groups, args.addGroups?.map(g => g.trim()), args.removeGroups?.map(g => g.trim()))
        changedFields.push('allowedGroups')
      }
      if (args.setSkills || args.addSkills || args.removeSkills) {
        patch.allowedSkills = applyListOps(cur.allowedSkills, { set: args.setSkills, add: args.addSkills, remove: args.removeSkills })
        changedFields.push('allowedSkills')
      }
      if (args.setLocalTools || args.addLocalTools || args.removeLocalTools) {
        patch.allowedLocalTools = applyListOps(cur.allowedLocalTools, { set: args.setLocalTools, add: args.addLocalTools, remove: args.removeLocalTools })
        changedFields.push('allowedLocalTools')
      }
      if (args.setSharedPluginData || args.addSharedPluginData || args.removeSharedPluginData) {
        patch.sharedPluginData = applyListOps(cur.sharedPluginData, { set: args.setSharedPluginData, add: args.addSharedPluginData, remove: args.removeSharedPluginData })
          .filter((p) => !BRIDGE_MANAGED_PLUGINS.has(p))
        changedFields.push('sharedPluginData')
      }
      if (typeof args.guideSkillExtra === 'string') {
        patch.guideSkillExtra = args.guideSkillExtra
        changedFields.push('guideSkillExtra')
      }
      if (typeof args.keepAlive === 'boolean') {
        patch.keepAlive = args.keepAlive
        changedFields.push('keepAlive')
      }
      if (args.setEnv || args.removeEnvKeys) {
        const nextEnv = { ...(cur.env || {}) }
        if (args.setEnv && typeof args.setEnv === 'object') {
          for (const [k, v] of Object.entries(args.setEnv)) {
            if (k && v !== undefined && v !== null) nextEnv[k.trim()] = String(v)
          }
        }
        if (Array.isArray(args.removeEnvKeys)) {
          for (const rk of args.removeEnvKeys) delete nextEnv[String(rk || '').trim()]
        }
        patch.env = nextEnv
        changedFields.push('env')
      }

      // 模型白名单 + 空间专属自定义 Provider 调整
      const modelsTouched = Boolean(
        args.setModels || args.addModels || args.removeModels
        || args.defaultModel !== undefined
        || args.allowSubagentOtherModels !== undefined
        || args.subagentAllowedModels !== undefined
        || args.defaultParams !== undefined
        || args.saveCustomProvider
        || args.deleteCustomProviderId,
      )
      if (modelsTouched) {
        const nextModels = { ...(cur.models || {}) }
        if (args.setModels || args.addModels || args.removeModels) {
          nextModels.allowed = applyListOps(cur.models?.allowed, { set: args.setModels, add: args.addModels, remove: args.removeModels })
        }
        if (args.defaultModel !== undefined) {
          nextModels.defaultModel = typeof args.defaultModel === 'string' && args.defaultModel.trim() ? args.defaultModel.trim() : null
        }
        if (args.allowSubagentOtherModels !== undefined) {
          nextModels.allowSubagentOtherModels = Boolean(args.allowSubagentOtherModels)
        }
        if (Array.isArray(args.subagentAllowedModels)) {
          nextModels.subagentAllowedModels = [...new Set(args.subagentAllowedModels.filter(Boolean))]
        }
        if (args.defaultParams && typeof args.defaultParams === 'object') {
          nextModels.defaultParams = args.defaultParams
        }
        if (args.saveCustomProvider && args.saveCustomProvider.id && args.saveCustomProvider.baseURL) {
          const cpIn = args.saveCustomProvider
          const cleanId = String(cpIn.id).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
          const resolvedKey = resolveSecretInput({
            directValue: cpIn.apiKey,
            secretHandle: cpIn.apiKeySecretHandle,
            vault: secretVault,
            shredAfter: true,
          })
          const {apiKeyEnv,api,baseURL}=resolveProviderEndpoint({providers:nextModels.customProviders,providerId:cleanId,
            baseURL:String(cpIn.baseURL).trim(),api:cpIn.api,hasNewKey:!!resolvedKey.value,save:true})
          if (resolvedKey.value) {
            await setSpaceProviderApiKey({ mainHome, spaceId: cur.id, apiKeyEnv, apiKey: resolvedKey.value, installAnchor: anchor })
          }
          const modelsArr = Array.isArray(cpIn.models) ? cpIn.models : []
          const prevCps = Array.isArray(nextModels.customProviders) ? nextModels.customProviders : []
          nextModels.customProviders = prevCps.filter((p) => p.id !== cleanId).concat([{
            id: cleanId,
            displayName: String(cpIn.displayName || cleanId).trim(),
            api,baseURL,
            apiKeyEnv,
            models: modelsArr,
          }])
          nextModels.spaceCustomProviders = [...new Set([...(nextModels.spaceCustomProviders || []), cleanId])]
          if (Array.isArray(nextModels.allowed) && nextModels.allowed.length > 0 && cpIn.autoWhitelist !== false) {
            const nextAllowed = [...nextModels.allowed]
            for (const m of modelsArr) {
              const mid = String(m?.id || '').trim()
              if (!mid) continue
              const key = `${cleanId}/${mid}`
              if (!nextAllowed.includes(key)) nextAllowed.push(key)
            }
            nextModels.allowed = nextAllowed
          }
        }
        if (args.deleteCustomProviderId) {
          const delId = String(args.deleteCustomProviderId).trim()
          const target = (nextModels.customProviders || []).find((p) => p.id === delId)
          if (target?.apiKeyEnv) {
            try { await setSpaceProviderApiKey({ mainHome, spaceId: cur.id, apiKeyEnv: target.apiKeyEnv, apiKey: null, installAnchor: anchor }) } catch {}
          }
          nextModels.customProviders = (nextModels.customProviders || []).filter((p) => p.id !== delId)
          nextModels.spaceCustomProviders = (nextModels.spaceCustomProviders || []).filter((x) => x !== delId)
          nextModels.allowed = (nextModels.allowed || []).filter((m) => !String(m).startsWith(`${delId}/`))
        }
        patch.models = nextModels
        changedFields.push('models')
      }

      // 空间上下文调整
      if (args.spacePrompt !== undefined || args.upsertMandatoryBlock || args.removeMandatoryBlockId) {
        const nextCtx = {
          spacePrompt: cur.context?.spacePrompt || '',
          mandatoryBlocks: Array.isArray(cur.context?.mandatoryBlocks) ? [...cur.context.mandatoryBlocks] : [],
          sourceOverrides: cur.context?.sourceOverrides ? { ...cur.context.sourceOverrides } : {},
        }
        if (typeof args.spacePrompt === 'string') nextCtx.spacePrompt = args.spacePrompt
        if (args.upsertMandatoryBlock) {
          const blk = args.upsertMandatoryBlock
          const bid = blk.id || `blk-${Date.now()}`
          const item = { id: bid, title: String(blk.title || '空间必注块'), text: String(blk.text || ''), enabled: blk.enabled !== false, order: nextCtx.mandatoryBlocks.length }
          const idx = nextCtx.mandatoryBlocks.findIndex((b) => b.id === bid)
          if (idx >= 0) nextCtx.mandatoryBlocks[idx] = { ...nextCtx.mandatoryBlocks[idx], ...item }
          else nextCtx.mandatoryBlocks.push(item)
        }
        if (args.removeMandatoryBlockId) {
          nextCtx.mandatoryBlocks = nextCtx.mandatoryBlocks.filter((b) => b.id !== args.removeMandatoryBlockId)
        }
        patch.context = nextCtx
        changedFields.push('context')
      }

      if (args.experienceMode !== undefined && args.experienceMode !== normalizeExperienceMode(cur.experienceMode)) {
        patch.experienceMode = args.experienceMode
        changedFields.push('experienceMode')
      }
      if (args.studioDisabled !== undefined) {
        if (!Array.isArray(args.studioDisabled) || args.studioDisabled.some(k=>!STUDIO_SPACE_KEYS.includes(k))) throw Error('未知工作台模块')
        patch.studioDisabled = args.studioDisabled
        changedFields.push('studioDisabled')
      }
      if (args.isolationMode === 'normal' || args.isolationMode === 'isolated') {
        patch.isolationMode = args.isolationMode
        changedFields.push('isolationMode')
      }
      if (args.isolationOptions && typeof args.isolationOptions === 'object') {
        patch.isolationOptions = { ...(cur.isolationOptions || {}), ...args.isolationOptions }
        changedFields.push('isolationOptions')
      }

      // 凭据操作可能已让出执行权，写回前重新检查独立驻留。
      if (args.saveCustomProvider || args.deleteCustomProviderId) assertNoResident(mainHome, cur.id)
      let updated = Object.keys(patch).length > 0 ? registry.update(cur.id, patch) : cur

      // 同步落盘配置与目录（绝不留脏状态；模式互切自动走平滑无损迁移）
      const modeChanged = Boolean(patch.isolationMode && patch.isolationMode !== (cur.isolationMode || 'normal'))
      const needsProfileRegen = Boolean(
        patch.plugins || patch.primaryDir || patch.extraDirs || patch.models || patch.sharedPluginData || patch.env || patch.isolationOptions || args.saveCustomProvider || args.deleteCustomProviderId,
      )
      if (modeChanged) {
        const mig = migrateSpaceIsolationMode({
          mainHome,
          space: updated,
          fromMode: cur.isolationMode || 'normal',
          toMode: updated.isolationMode || 'normal',
          allSpaces: registry.list({ includeArchived: true }),
          installAnchor: anchor,
        })
        if (mig.isolatedPortsChanged && mig.isolatedPorts) {
          updated = registry.update(cur.id, { isolatedPorts: mig.isolatedPorts })
        }
      } else if (needsProfileRegen) {
        const genRes = generateSpaceProfile({
          space: updated,
          mainHome,
          createSnapshot: false, // 前面已拍快照
          installAnchor: anchor,
          removePlugins: forceRemovePlugins,
          preserveCustomProviders: args.saveCustomProvider?.id
            ? [String(args.saveCustomProvider.id).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')]
            : [],
          removeCustomProviders: args.deleteCustomProviderId ? [String(args.deleteCustomProviderId).trim()] : [],
          allSpaces: registry.list({ includeArchived: true }),
        })
        if (genRes.isolatedPortsChanged && genRes.isolatedPorts) {
          updated = registry.update(cur.id, { isolatedPorts: genRes.isolatedPorts })
        }
      } else {
        if (patch.allowedGroups !== undefined) {
          syncWhitelistedMcpRowsToSpace({ mainHome, space: updated, installAnchor: anchor, updateManifest: true })
        }
        if (patch.allowedSkills !== undefined || patch.guideSkillExtra !== undefined) {
          syncSpaceSkillsDirectory({ mainHome, spaceHome, space: updated })
        }
        if (patch.allowedLocalTools !== undefined) {
          if (updated.isolationMode==='isolated' && updated.isolationOptions?.physicalCopyAssets!==false) {
            syncSpaceLocalToolsCopies({mainHome,spaceHome,allowedLocalTools:updated.allowedLocalTools || []})
          }
          syncSpaceGateCatalog(mainHome, spaceHome, updated)
        }
        if (patch.sharedPluginData !== undefined && updated.isolationMode !== 'isolated') {
          syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData: updated.sharedPluginData || [] })
        }
      }

      if (args.syncCredentialsSnapshot === 'merge' || args.syncCredentialsSnapshot === 'overwrite') {
        snapshotCredentialsFromMain({
          mainPath: path.join(path.resolve(mainHome), '.credentials.yaml'),
          localPath: path.join(spaceHome, '.credentials.local.yaml'),
          mode: args.syncCredentialsSnapshot,
          installAnchor: anchor,
        })
        changedFields.push(`credentialsSnapshot:${args.syncCredentialsSnapshot}`)
      }
      let pluginSync
      if (args.syncPluginConfigs && typeof args.syncPluginConfigs === 'object') {
        pluginSync=syncPluginConfigsFromMain({
          mainHome,
          space: updated,
          pluginIds: args.syncPluginConfigs.pluginIds,
          syncCordisConfig: args.syncPluginConfigs.syncCordisConfig !== false,
          syncPluginData: args.syncPluginConfigs.syncPluginData !== false,
          installAnchor: anchor,
        })
        if(pluginSync.changed) changedFields.push('syncPluginConfigs')
      }
      if (args.refreshIsolatedAssets === true) {
        refreshIsolatedAssetsFromMain({
          mainHome,
          space: updated,
          allSpaces: registry.list({ includeArchived: true }),
          installAnchor: anchor,
        })
        changedFields.push('refreshIsolatedAssets')
      }

      if (args.removeExclusivePlugin) {
        removeSpaceExclusivePlugin({ mainHome, spaceId: updated.id, pluginName: args.removeExclusivePlugin })
        changedFields.push(`exclusivePlugin-${args.removeExclusivePlugin}`)
      }
      if (args.addDirectMcp?.serverName) {
        addDirectMcpToSpace({ mainHome, spaceId: updated.id, serverName: args.addDirectMcp.serverName, serverConfig: directConfig, installAnchor: anchor })
        changedFields.push(`directMcp+${args.addDirectMcp.serverName}`)
      }
      if (args.removeDirectMcp) {
        removeDirectMcpFromSpace({ mainHome, spaceId: updated.id, serverName: args.removeDirectMcp, installAnchor: anchor })
        changedFields.push(`directMcp-${args.removeDirectMcp}`)
      }
      if (args.syncAppSettingsFromMain) {
        syncAppSettingsFromMain({ space: updated, mainHome, installAnchor: anchor })
        changedFields.push('syncAppSettingsFromMain')
      }
      if (args.resetAppSettings) {
        resetSpaceAppSettings({ space: updated, mainHome })
        changedFields.push('resetAppSettings')
      }

      const rtBefore = hostManager.getStatus(updated.id)
      const isLive = ['running', 'keepalive'].includes(rtBefore.state)
      const needsReload = isLive && Boolean(
        patch.experienceMode || patch.studioDisabled || modeChanged || templateAppliedInfo || needsProfileRegen || args.removeExclusivePlugin || args.addDirectMcp || args.removeDirectMcp || args.syncAppSettingsFromMain || args.resetAppSettings || pluginSync?.changed ||
        (updated.isolationMode==='isolated' && (patch.allowedGroups || patch.allowedLocalTools)),
      )
      let reloadedRuntime = null
      if (needsReload && args.autoReload) {
        reloadedRuntime = await hostManager.reload(updated.id)
      }

      return okRes(
        `已更新工作空间「${updated.name}」配置（改动：${changedFields.join('、') || '无实质改动'}；修改前已自动留配置快照）`
        + (reloadedRuntime ? `，并已重载生效（port=${reloadedRuntime.port}）` : (needsReload ? '，该空间正在运行，建议调用 workspaces_lifecycle reload 使配置生效' : '')),
        {
          space: updated,
          changedFields,
          ...(pluginSync?{pluginSync}:{}),
          ...(patch.sharedPluginData && updated.isolationMode!=='isolated' ? {sharing:inspectPluginSharing({mainHome,spaceHome,sharedPluginData:updated.sharedPluginData})}:{}),
          ...(templateAppliedInfo ? { templateApplied: { name: templateAppliedInfo.templateName, modeMigrated: templateAppliedInfo.modeMigrated, appSettingsApplied: templateAppliedInfo.appSettingsApplied, removedPlugins: templateAppliedInfo.removedPlugins } } : {}),
          needsReload: needsReload && !reloadedRuntime,
          reloaded: Boolean(reloadedRuntime),
        },
      )
    },
  )

  // ── 5. workspaces_lifecycle ───────────────────────────────────────────────
  regTool(
    'workspaces_lifecycle',
    '控制任意工作空间的启动、停止、重载、安全模式启动，以及丢失绑定目录后的映射重定位（relocate）。若目标空间正在执行任务或存在已启用定时任务，强制停止需先展示摘要并获用户同意后带 confirmToken 二次调用。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['start', 'stop', 'reload', 'safe_mode_start', 'relocate'], description: '生命周期动作（relocate 用于重定位丢失的主/附加目录）' },
        primaryDir: { type: 'string', description: 'action="relocate" 时可选：新的主工作目录路径' },
        extraDirMap: { type: 'object', description: 'action="relocate" 时可选：旧附加目录 -> 新附加目录映射键值对' },
        force: { type: 'boolean', description: '仅 stop 时有效：强制停止活跃/带定时任务空间（须配 confirmToken）' },
        confirmToken: { type: 'string', description: '强制停止活跃空间时的一次性二次确认令牌' },
      },
      required: ['spaceId', 'action'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)

      assertNoResident(mainHome, sp.id)
      if (args.action === 'relocate') {
        const updated = registry.relocateDirectories(sp.id, {
          ...(args.primaryDir ? { primaryDir: args.primaryDir } : {}),
          ...(args.extraDirMap && typeof args.extraDirMap === 'object' ? { extraDirMap: args.extraDirMap } : {}),
        })
        generateSpaceProfile({ space: updated, mainHome, createSnapshot: true, installAnchor: getInstallAnchor(), allSpaces: registry.list({ includeArchived: true }) })
        return okRes(`已重新定位工作空间「${updated.name}」的绑定目录并刷新配置`, { space: updated, dirHealth: inspectSpaceDirHealth(updated) })
      }
      if (args.action === 'start' || args.action === 'safe_mode_start') {
        const rt = await hostManager.start(sp.id, { safeMode: args.action === 'safe_mode_start' })
        return okRes(`工作空间「${sp.name}」已启动（port=${rt.port}${rt.safeMode ? '，安全模式' : ''}；不设自动休眠，未抢切前端视图）`, { runtime: rt })
      }
      if (args.action === 'reload') {
        const rt = await hostManager.reload(sp.id)
        return okRes(`工作空间「${sp.name}」已完成重载（port=${rt.port}）`, { runtime: rt })
      }
      if (args.action === 'stop') {
        const activity = await hostManager.inspectSpaceActivity(sp.id)
        if (activity.hasBlockingWork) {
          const confirmed = args.force === true && consumeConfirmToken(args.confirmToken, 'force_stop', sp.id)
          if (!confirmed) {
            const token = issueConfirmToken('force_stop', sp.id)
            return okRes(
              `[需要用户二次确认] 工作空间「${sp.name}」${activity.unknown ? '未能确认空闲状态' : '当前存在活跃任务或已启用的定时任务'}，不能直接强制关闭。请先向用户展示下方阻塞明细并获明确同意后，再携带 force: true 与 confirmToken 再次调用。`,
              {
                requiresConfirmation: true,
                confirmToken: token,
                expiresInSeconds: Math.round(CONFIRM_TOKEN_TTL_MS / 1000),
                spaceId: sp.id,
                spaceName: sp.name,
                activity,
              },
            )
          }
          const stopped = await hostManager.stop(sp.id, { force: true })
          return okRes(`已凭二次确认令牌强制关闭工作空间「${sp.name}」`, { runtime: stopped })
        }
        const stopped = hostManager.closeTab ? await hostManager.closeTab(sp.id,{immediate:true}) : await hostManager.stop(sp.id, { force: false })
        if(stopped?.blocked || stopped?.ok===false) return errRes('空间状态已变化，未停止 / Workspace state changed; not stopped')
        return okRes(`已停止工作空间「${sp.name}」`, { runtime: stopped })
      }

      return errRes(`不支持的生命周期动作: ${args.action}`)
    },
  )

  // ── 6. workspaces_archive_delete ──────────────────────────────────────────
  regTool(
    'workspaces_archive_delete',
    '归档、取消归档或软删除工作空间（软删除仅移入回收区，绝对不删项目代码与项目台账；软删除强制要求先向用户确认并带一次性 confirmToken 二次调用）。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['archive', 'unarchive', 'soft_delete'], description: '归档/取消归档/软删除' },
        confirmToken: { type: 'string', description: '软删除必须提供的一次性二次确认令牌' },
      },
      required: ['spaceId', 'action'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)

      assertNoResident(mainHome, sp.id)
      if (args.action === 'unarchive') {
        const updated = registry.update(sp.id, { archived: false })
        return okRes(`已取消归档工作空间「${updated.name}」`, { space: updated })
      }
      if (args.action === 'archive') {
        const activity = await hostManager.inspectSpaceActivity(sp.id)
        if (activity.hasBlockingWork) {
          return errRes(`空间「${sp.name}」当前有活跃任务或启用定时任务，请先停止该空间再归档`)
        }
        await hostManager.stop(sp.id, { force: false }).catch(() => {})
        assertNoResident(mainHome, sp.id)
        const updated = registry.update(sp.id, { archived: true })
        return okRes(`已归档工作空间「${updated.name}」`, { space: updated })
      }
      if (args.action === 'soft_delete') {
        if (!consumeConfirmToken(args.confirmToken, 'soft_delete', sp.id)) {
          const token = issueConfirmToken('soft_delete', sp.id)
          const disk = registry.measureSpaceDisk(sp.id)
          const rt = hostManager.getStatus(sp.id)
          return okRes(
            `[需要用户二次确认] 软删除工作空间「${sp.name}」(${sp.id}) 将停止其运行实例并将空间配置与会话移入回收区（项目代码目录 ${sp.primaryDir} 与项目台账完整保留不删）。请先向用户确认，得到同意后再带 confirmToken 调用一次。`,
            {
              requiresConfirmation: true,
              confirmToken: token,
              expiresInSeconds: Math.round(CONFIRM_TOKEN_TTL_MS / 1000),
              spaceId: sp.id,
              spaceName: sp.name,
              primaryDir: sp.primaryDir,
              runtimeState: rt.state,
              diskBytes: disk.bytes,
            },
          )
        }
        await hostManager.stop(sp.id, { force: true }).catch(() => {})
        assertNoResident(mainHome, sp.id)
        const delRes = registry.remove(sp.id)
        return okRes(`已软删除工作空间「${sp.name}」并移入回收区（项目代码与台账完好保留）`, delRes)
      }
      return errRes(`不支持的动作: ${args.action}`)
    },
  )

  // ── 7. workspaces_templates ───────────────────────────────────────────────
  regTool(
    'workspaces_templates',
    '工作空间模板全生命周期管理：列出模板、查看详情、将已有空间存为全 12 维模板、凭空创建通用模板、用模板覆盖已有工作空间的全部设置（apply_to_space，保留目录/历史会话/台账并改前留快照）、脱敏导出 JSON、导入模板或删除模板（删除需 confirmToken 二次确认）。',
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'save_from_space', 'create_standalone', 'apply_to_space', 'export_sanitized', 'import', 'delete'] },
        name: { type: 'string', description: '模板名称' },
        spaceId: { type: 'string', description: 'save_from_space / apply_to_space / export_sanitized 时的目标/源空间 ID' },
        description: { type: 'string', description: '模板说明' },
        includeAppSettings: { type: 'boolean', description: 'save_from_space 或 apply_to_space 时是否包含/覆盖空间独立 App 设置与预设（默认 true）' },
        autoReload: { type: 'boolean', description: 'apply_to_space 时若目标空间正在运行，是否自动重载生效（默认 false）' },
        template: { type: 'object', description: 'create_standalone 或 import 时的模板对象；experienceMode 可为 classic（默认）或 studio，独立于 isolationMode' },
        confirmToken: { type: 'string', description: 'delete 时的一次性确认令牌' },
      },
      required: ['action'],
    },
    async (args) => {
      if (args.action === 'list') {
        const list = registry.listTemplates()
        return okRes(`当前共有 ${list.length} 个工作空间模板`, { templates: list })
      }
      if (args.action === 'get') {
        const tpl = registry.getTemplate(args.name)
        if (!tpl) return errRes(`未找到模板: ${args.name}`)
        return okRes(`已读取模板「${tpl.name}」`, { template: tpl })
      }
      if (args.action === 'save_from_space') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到源空间: ${args.spaceId}`)
        const tplName = String(args.name || `${sp.name}模板`).trim()
        const appSettings = args.includeAppSettings !== false
          ? captureSpaceAppSettings({ mainHome, spaceId: sp.id })
          : null
        const saved = registry.saveTemplate(tplName, {
          ...sp,
          description: typeof args.description === 'string' ? args.description : '',
          sourceSpaceId: sp.id,
          sourceSpaceName: sp.name,
          appSettings,
        })
        return okRes(`已将工作空间「${sp.name}」全部配置存为模板「${saved.name}」`, { template: saved })
      }
      if (args.action === 'create_standalone') {
        validateExperienceMode(args.template?.experienceMode)
        const tplName = String(args.name || args.template?.name || '').trim()
        if (!tplName) return errRes('缺少模板名称 name')
        const saved = registry.saveTemplate(tplName, {
          ...(args.template || {}),
          ...(typeof args.description === 'string' ? { description: args.description } : {}),
        })
        return okRes(`已独立创建通用工作空间模板「${saved.name}」`, { template: saved })
      }
      if (args.action === 'apply_to_space') {
        const tplName = String(args.name || '').trim()
        const targetId = String(args.spaceId || '').trim()
        if (!tplName || !targetId) return errRes('apply_to_space 必须同时提供模板名 name 与目标空间 spaceId')
        assertNoResident(mainHome, targetId)
        const inst = hostManager.instances.get(targetId)
        const applied = applyTemplateConfigurationToSpace({
          mainHome,
          registry,
          spaceId: targetId,
          templateName: tplName,
          applyAppSettings: args.includeAppSettings !== false,
          installAnchor: getInstallAnchor(),
          mcpProxyUrl: hostManager.getMcpProxyUrl?.() || '',
          mcpProxyToken: inst?.mcpProxyToken || '',
        })
        const isLive = ['running', 'keepalive'].includes(hostManager.getStatus(targetId).state)
        let reloaded = false
        if (isLive && args.autoReload === true) {
          await hostManager.reload(targetId)
          reloaded = true
        }
        return okRes(
          `已用模板「${applied.templateName}」覆盖工作空间「${applied.space.name}」的全部配置（保留目录、历史会话与项目台账；覆盖前已自动拍快照）${reloaded ? '并已重载生效' : (isLive ? '，运行中空间需重载生效' : '')}`,
          { ...applied, needsReload: isLive && !reloaded, reloaded },
        )
      }
      if (args.action === 'export_sanitized') {
        if (!args.spaceId) return errRes('缺少 spaceId')
        const exported = registry.exportTemplate(args.spaceId)
        return okRes('已导出分享模板，仅保留运行选项与资源标识。发送前请核对资源名称。 / Review resource IDs before sharing. Local profile data is excluded.', { template: exported })
      }
      if (args.action === 'import') {
        if (!args.template || typeof args.template !== 'object') return errRes('缺少 template 对象')
        const imported = registry.importTemplate({ ...args.template, name: args.name || args.template.name }, null)
        return okRes(`已导入模板「${imported.templateName}」`, imported)
      }
      if (args.action === 'delete') {
        const tplName = String(args.name || '').trim()
        if (!tplName) return errRes('缺少模板名称 name')
        if (!consumeConfirmToken(args.confirmToken, 'delete_template', tplName)) {
          const token = issueConfirmToken('delete_template', tplName)
          return okRes(
            `[需要用户二次确认] 确定删除工作空间模板「${tplName}」？请先询问用户并在获得同意后携带 confirmToken 再次调用。`,
            { requiresConfirmation: true, confirmToken: token, templateName: tplName },
          )
        }
        const del = registry.deleteTemplate(tplName)
        return okRes(`已删除模板「${tplName}」`, del)
      }
      return errRes(`不支持的模板动作: ${args.action}`)
    },
  )

  // ── 8. workspaces_events ──────────────────────────────────────────────────
  regTool(
    'workspaces_events',
    '访问大厅「变更审批与历史中心」：查看跨空间待审批事件、查询过往审批历史记录、执行某条审批动作或重置忽略项。',
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'history', 'resolve', 'reset_dismissed', 'clear_history'] },
        eventId: { type: 'string', description: 'resolve 时的事件 ID' },
        actionId: { type: 'string', description: 'resolve 时选定的动作 ID（来自 list 返回的 actions）' },
        actionLabel: { type: 'string', description: 'resolve 时的中文动作说明（记入历史）' },
        spaceId: { type: 'string', description: 'resolve 时的关联空间 ID' },
        payload: { type: 'object', description: 'resolve 时透传的事件 payload' },
        limit: { type: 'number', description: 'history 返回最大条数（默认 50）' },
      },
      required: ['action'],
    },
    async (args) => {
      const anchor = getInstallAnchor()
      if (args.action === 'list') {
        const mcpCatalog = collectMcpCatalog(ctx, mainHome)
        const res = scanWorkspaceEvents({ mainHome, registry, hostManager, mcpCatalog, installAnchor: anchor })
        return okRes(`当前共有 ${res.total} 条待审批变更事件，历史记录 ${res.history.length} 条`, res)
      }
      if (args.action === 'history') {
        const history = registry.getEventHistory(args.limit || 50)
        return okRes(`已读取最近 ${history.length} 条过往审批历史记录`, { history })
      }
      if (args.action === 'resolve') {
        if (!args.eventId || !args.actionId) return errRes('resolve 必须提供 eventId 与 actionId')
        if (args.spaceId && args.actionId !== 'dismiss') assertNoResident(mainHome, args.spaceId)
        const res = await resolveWorkspaceEvent({
          mcpCatalog:collectMcpCatalog(ctx,mainHome),
          eventId: args.eventId,
          actionId: args.actionId,
          actionLabel: args.actionLabel || args.actionId,
          spaceId: args.spaceId || null,
          payload: args.payload || {},
          mainHome,
          registry,
          hostManager,
          installAnchor: anchor,
          rollbackFn: rollbackLastProfileSnapshot,
        })
        return res.ok ? okRes(res.message || '审批执行成功', res) : errRes(res.error || '审批执行失败')
      }
      if (args.action === 'reset_dismissed') {
        registry.resetDismissedEvents()
        return okRes('已重置全部忽略事件，下次 list 将重新扫描')
      }
      if (args.action === 'clear_history') {
        registry.clearEventHistory()
        return okRes('已清空过往审批历史记录')
      }
      return errRes(`不支持的动作: ${args.action}`)
    },
  )

  // ── 9. workspaces_doctor ──────────────────────────────────────────────────
  const doctor = opts.doctor || createDoctor({ctx, mainHome, registry, hostManager, installAnchor:getInstallAnchor(), collectMcpCatalog:()=>collectMcpCatalog(ctx, mainHome)})
  if (!opts.doctor) disposers.push(() => doctor.dispose?.())
  if (!opts.roles) disposers.push(() => roles.dispose?.())
  regTool('workspaces_doctor', '只读事实体检。按空间、报告或故障编号查证据、未检测项与历史，支持导出。无修复操作，主动探测须在界面单独确认。',
    {type:'object',properties:doctorFields}, async args => {
      if (args.autoFix || args.fixActions) return errRes('体检只记录事实，不执行修复')
      const result = await doctor.dispatch(args,{source:'ai'})
      return result?.ok === false ? errRes(result.error) : okRes(`空间体检：${result?.reportId || args.action || 'run'}`, result)
    })

  // ── 10. workspaces_sessions ───────────────────────────────────────────────
  const legacyRoles = ['list', 'save', 'override', 'preview', 'select', 'request', 'enable', 'check-import']
  const roleIdSchema = () => ({
    type: 'string', description: '允许角色的空间可传角色 ID（非 alias）；空串回官方，省略时新建用默认，续聊和分叉沿用原角色',
  })
  const rolePreferences = () => ({
    prompt: { type: 'string' },
    presetId: { type: 'string' },
    modelPreference: { type: 'string', description: '模型偏好，格式 provider/model' },
    requiredGroups: { type: 'array', items: { type: 'string' } },
    skills: { type: 'array', items: { type: 'string' } },
  })
  function studioSpace(spaceId) {
    const sp = registry.get(spaceId)
    if (!sp) throw Error(`未找到工作空间: ${spaceId}`)
    requireStudio(sp)
    if (sp.archived) throw Error(`工作空间「${sp.name}」已归档，请先取消归档`)
    return sp
  }

  async function dispatchStudioAction({ spaceId, studioModule, studioArgs = {}, autoStart }, callCtx) {
    if (!studioArgs || typeof studioArgs !== 'object' || Array.isArray(studioArgs)) return errRes('studioArgs 必须为对象')
    if (spaceId !== undefined && studioArgs.spaceId !== undefined && spaceId !== studioArgs.spaceId) {
      return errRes('spaceId 与 studioArgs.spaceId 不一致')
    }
    let result
    if (STUDIO_SPACE_KEYS.includes(studioModule)) {
      if (!spaceId) return errRes(`空间模块 ${studioModule} 必须提供 spaceId`)
      const sp = studioSpace(spaceId)
      if (sp.studioDisabled?.includes(studioModule)) throw Error('目标空间已停用这个工作台模块')
      await ensureSpaceRunning(sp, autoStart)
      result = await callSpaceInternalDelegate({
        hostManager, spaceId: sp.id, pluginName, subroute: 'studio', method: 'POST', body: { studioModule, studioArgs },
      })
    } else if (STUDIO_MAIN_KEYS.includes(studioModule)) {
      if (!studio?.dispatch) return errRes('大厅管理模块尚未加载')
      const target = spaceId === undefined ? studioArgs.spaceId : spaceId
      if (target !== undefined) {
        const record = registry.get(target)
        if (!record || record.archived) throw Error('未找到目标空间或已归档')
      }
      // 调用者身份仅来自工具执行环境，不信任模型提交的 sessionId 或 source。
      const sessionId = callCtx?.agent?.session?.id || callCtx?.agent?.session?.header?.id || callCtx?.sessionId
      result = await studio.dispatch(studioModule, spaceId === undefined ? studioArgs : { ...studioArgs, spaceId }, {
        ...(callCtx?.signal?{signal:callCtx.signal}:{}),
        source: 'ai', ...(sessionId ? { sessionId } : {}),
      })
    } else return errRes('请提供有效的 studioModule 模块名')
    if (result?.ok !== true) return errRes(result?.error || `增强模块 ${studioModule} 未返回有效结果`)
    return okRes(`增强模块「${spaceId || '主端'}」：${studioModule}`, result)
  }

  async function dispatchRoleAction(args) {
    const action = args.roleAction || 'list'
    if (!roleActions.includes(action)) return errRes(`不支持的角色操作: ${action}`)
    if (!legacyRoles.includes(action)) {
      const result = await dispatchRoleTool({roles,action,args,caller:{source:'ai'}})
      return result?.ok === false ? errRes(result.error) : okRes(`个人角色库：${action}`,result)
    }
    const { spaceId, roleId, sessionId, role, revision, rolePatch: patch, enabled } = args
    const sp = spaceId !== undefined ? studioSpace(spaceId) : null
    if (action === 'check-import') {
      const checked = await roles.dispatch({action,role:{presetId:'',modelPreference:'',skills:[],requiredGroups:[],...role},spaceIds:sp?[spaceId]:role?.spaceIds || []})
      return okRes('静态依赖核对；未写入配置，实际可用性须在空间中核对。',checked)
    }
    const scoped = ['select', 'request', 'enable'].includes(action) || (spaceId && ['list', 'preview'].includes(action))
    if (!scoped) {
      const result = await roles.dispatch({ action, spaceId, roleId, sessionId, role, revision, patch, enabled })
      if (result?.ok === false) return errRes(result.error || `个人角色库 ${action} 失败`)
      return okRes(`个人角色库：${action}`, result)
    }

    if (!spaceId) return errRes(`角色操作 ${action} 必须提供 spaceId`)
    if (action === 'select' && (!sessionId || typeof roleId !== 'string')) return errRes('选择角色必须提供 sessionId 和 roleId（空串回官方）')
    if (action === 'request' && !sessionId) return errRes('提交当前角色的冲突申请必须提供 sessionId')
    if (action === 'enable' && typeof enabled !== 'boolean') return errRes('启停角色功能必须提供 enabled')
    await ensureSpaceRunning(sp, args.autoStart)
    // 目标空间从自己的可见集合解析角色，不向它发送主库本体或其他空间的覆写。
    const result = await callSpaceInternalDelegate({
      hostManager, spaceId: sp.id, pluginName, subroute: 'roles', method: 'POST',
      body: { action, roleId, sessionId, revision, enabled }, timeoutMs: 30_000,
    })
    return okRes(`工作空间「${sp.name}」角色操作：${action}`, { spaceName: sp.name, ...result })
  }
  const contextBlocksSchema = () => ({
    type: 'array',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' }, title: { type: 'string' },
        text: { type: 'string' }, enabled: { type: 'boolean' },
      },
    },
    description: '替换单对话额外上下文块，传 [] 清空，省略则保留',
  })
  regTool(
    'workspaces_sessions',
    '跨空间会话浏览、搜索、历史读取、个人角色库（roles）与增强模块（studio）。capabilities 查模型思考强度、权限预设及全部 Agent 对话模式与来源、说明和默认状态；preset_detail 查模式构成，set_default_preset 热切并持久化空间默认模式。会话支持重命名（rename）、分叉（fork）、配置（configure：角色、思考强度、模式热切、权限、计划、团队、工具收紧、提示词）或归档（archive）。',
    {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'search', 'read', 'capabilities', 'preset_detail', 'set_default_preset', 'configure', 'rename', 'fork', 'archive', 'roles', 'studio'],
          description: 'studio 调用增强模块；roles 配合 roleAction 管理角色，create 传 rolePlan。简洁空间可用无角色评审、订阅和迁移。',
        },
        studioModule: {
          type: 'string', enum: [...STUDIO_MAIN_KEYS, ...STUDIO_SPACE_KEYS],
          description: `studio 必填：${studioRouting}`,
        },
        studioArgs: { type: 'object', description: 'studio 模块参数，如 {"action":"describe"} 查询操作说明；默认 {}' },
        ...roleFields,
        roleAction: {
          type: 'string', enum: roleActions,
          description: 'roles 子操作：list（默认）/ preview 不带 spaceId 查主库，带 spaceId 查空间；save 保存角色，override 改单空间偏好；select 切换会话角色，request 提交冲突申请，enable 启停空间角色功能',
        },
        roleId: roleIdSchema(),
        role: {
          type: 'object', description: 'save 的角色本体，新增时省略 id',
          properties: {
            id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' },
            ...rolePreferences(),
            routes: {
              type: 'array', description: '模型替代路由，from 与 to 均为 provider/model',
              items: {
                type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } },
                required: ['from', 'to'], additionalProperties: false,
              },
            },
            spaceIds: { type: 'array', items: { type: 'string' }, description: '角色可见的工作空间 ID 列表' },
            overrides: { type: 'object', description: '以空间 ID 为键、rolePatch 为值的覆写映射' },
          },
          required: ['name'], additionalProperties: false,
        },
        revision: { type: 'number', description: 'save / override / enable 传入读取到的版本号，避免覆盖并发修改' },
        rolePatch: { type: 'object', properties: rolePreferences(), additionalProperties: false, description: 'override 替换空间偏好，配合 spaceId、roleId 使用；传 {} 清空覆写' },
        enabled: { type: 'boolean', description: 'roleAction=enable 时启用或停用空间角色功能' },
        spaceId: { type: 'string', description: '目标空间 ID（list/search/read 留空查未归档空间，含休眠；main 只查主端；roles 可省略查主库；studio 按模块选择）' },
        query: { type: 'string', description: '跨空间搜索：完整会话 UUID 快速定位；多词匹配会话 ID、标题、cwd、用户和助手正文。' },
        cursor: { type:'string', description:'list/search 上页 nextCursor，保持空间和关键词不变；空表示已经扫完。' },
        beforeSeq: { type:'number', description:'read 只取该事件序号之前的可见消息；传上页 nextBeforeSeq 翻页。' },
        sessionId: { type: 'string', description: '目标会话 ID（read/configure/rename/fork/archive、roles 的 select / request 必填）' },
        title: { type: 'string', description: 'rename 或 fork 时的会话标题' },
        atSeq: { type: 'number', description: 'fork 时可选：分叉截断事件序号' },
        model: { type: 'string', description: 'fork 时可选：为分叉出的新会话指定目标空间白名单内的模型（provider/model）' },
        reasoningEffort: { type: 'string', description: 'fork 或 configure 时可选：思考强度档位（如 low/medium/high/xhigh；先用 capabilities 查看该模型支持的精确档位 ID）' },
        agentPreset: { type: 'string', description: 'preset_detail / set_default_preset / fork / configure 时指定 Agent 对话模式 ID（支持系统内置、插件注入与用户自定义预设；configure 支持对已聊过对话热切）' },
        permissionPreset: { type: 'string', description: 'configure 时可选：切换该会话权限预设（如 read-only / workspace-write / danger-full-access）' },
        planMode: { type: 'boolean', description: 'configure 时可选：开启或关闭该会话的计划模式（Plan Mode）' },
        teamMode: { type: 'boolean', description: 'configure 时可选：开启或关闭该会话的智能体团队模式（Agent Team）' },
        disabledToolGroups: { type: 'array', items: { type: 'string' }, description: 'configure 时可选：对该会话单独禁用的工具组（如 ["builtin:shell","mcp:context7"]；设 [] 清空禁用）' },
        disabledTools: { type: 'array', items: { type: 'string' }, description: 'configure 时可选：对该会话单独禁用的具体工具名列表' },
        sessionPrompt: { type: 'string', description: 'configure 时可选：覆写该会话专属系统指令（下一轮立即生效）' },
        contextBlocks: contextBlocksSchema(),
        contextOverrides: { type: 'object', description: 'configure 时可选：增量覆写或禁用该会话的上下文源块（如 { "ledger:active": { disabled: true } }）' },
        autoStart: { type: 'boolean', description: '需运行态操作遇休眠空间时是否自动拉起（默认跟随策略 true）' },
        limit: { type: 'number', description: 'list/search 返回最大条数（默认 25）' },
        lastMessages: { type: 'number', description: 'action="read" 返回最近消息条数（默认 12，最大 40）' },
      },
    },
    async (args, callCtx) => {
      const action = args.action || (args.sessionId ? 'read' : (args.query ? 'search' : 'list'))
      if (action === 'studio') return dispatchStudioAction(args, callCtx)
      if (action === 'roles') return dispatchRoleAction(args)
      if (action === 'capabilities') {
        if (!args.spaceId) return errRes('capabilities 必须提供 spaceId')
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        await ensureSpaceRunning(sp, args.autoStart)
        const caps = await callSpaceInternalDelegate({
          hostManager,
          spaceId: sp.id,
          pluginName,
          subroute: 'capabilities',
          method: 'GET',
          timeoutMs: 20_000,
        })
        return okRes(
          `已读取空间「${sp.name}」实时可用能力（${(caps.models || []).length} 个模型、${(caps.agentPresets || []).length} 个对话模式[默认: ${caps.defaultAgentPreset || '未设'}]、权限预设与计划/团队开关）`,
          { spaceName: sp.name, ...caps },
        )
      }
      if (action === 'preset_detail') {
        if (!args.spaceId || !args.agentPreset) return errRes('preset_detail 必须同时提供 spaceId 与 agentPreset')
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        await ensureSpaceRunning(sp, args.autoStart)
        const detail = await callSpaceInternalDelegate({
          hostManager,
          spaceId: sp.id,
          pluginName,
          subroute: 'presets',
          method: 'POST',
          body: { action: 'detail', presetId: args.agentPreset },
          timeoutMs: 20_000,
        })
        return okRes(`已读取空间「${sp.name}」对话模式「${detail.preset?.name || args.agentPreset}」详情`, { spaceName: sp.name, ...detail })
      }
      if (action === 'set_default_preset') {
        if (!args.spaceId || !args.agentPreset) return errRes('set_default_preset 必须同时提供 spaceId 与 agentPreset')
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        await ensureSpaceRunning(sp, args.autoStart)
        const res = await callSpaceInternalDelegate({
          hostManager,
          spaceId: sp.id,
          pluginName,
          subroute: 'presets',
          method: 'POST',
          body: { action: 'set_default', presetId: args.agentPreset },
          timeoutMs: 20_000,
        })
        return okRes(
          `已将空间「${sp.name}」默认对话模式设为「${res.preset?.name || args.agentPreset}」(${args.agentPreset})${res.liveApplied ? '（运行态已热生效' : ''}${res.persisted ? '并已持久化落盘）' : '）'}`,
          { spaceName: sp.name, ...res },
        )
      }
      if (action === 'configure' || action === 'rename' || action === 'fork' || action === 'archive') {
        if (!args.spaceId || !args.sessionId) return errRes(`${action} 操作必须同时提供 spaceId 与 sessionId`)
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        if ((action === 'configure' || action === 'fork') && typeof args.roleId === 'string') requireStudio(sp)
        await ensureSpaceRunning(sp, args.autoStart)
        const eff = teamBoard.resolveEffectiveSettings(sp.id)
        const res = await callSpaceInternalDelegate({
          hostManager,
          spaceId: sp.id,
          pluginName,
          subroute: 'session-op',
          method: 'POST',
          body: {
            action,
            sessionId: args.sessionId,
            ...(args.title ? { title: args.title } : {}),
            ...(args.atSeq !== undefined ? { atSeq: args.atSeq } : {}),
            ...(args.model ? { model: args.model } : {}),
            ...(args.reasoningEffort ? { reasoningEffort: args.reasoningEffort } : {}),
            ...(args.agentPreset ? { agentPreset: args.agentPreset } : {}),
            ...((action === 'configure' || action === 'fork') && typeof args.roleId === 'string' ? { roleId: args.roleId } : {}),
            ...(args.permissionPreset ? { permissionPreset: args.permissionPreset } : {}),
            ...(typeof args.planMode === 'boolean' ? { planMode: args.planMode } : {}),
            ...(typeof args.teamMode === 'boolean' ? { teamMode: args.teamMode } : {}),
            ...(Array.isArray(args.disabledToolGroups) ? { disabledToolGroups: args.disabledToolGroups } : {}),
            ...(Array.isArray(args.disabledTools) ? { disabledTools: args.disabledTools } : {}),
            ...(typeof args.sessionPrompt === 'string' ? { sessionPrompt: args.sessionPrompt } : {}),
            ...(Array.isArray(args.contextBlocks) ? { contextBlocks: args.contextBlocks } : {}),
            ...(args.contextOverrides && typeof args.contextOverrides === 'object' ? { contextOverrides: args.contextOverrides } : {}),
            saveModelAsDefault: eff.newSessionModelPolicy === 'whitelist-and-save-default',
          },
          timeoutMs: 30_000,
        })
        return okRes(`已对空间「${sp.name}」会话 ${args.sessionId} 执行 ${action}`, { spaceName: sp.name, ...res })
      }
      if (!['read','list','search'].includes(action)) return errRes('不支持的会话操作')
      if (action === 'read' && !args.sessionId?.trim()) return errRes('读取对话请提供 sessionId（可省略 session- 前缀）')
      const targetSpaces = args.spaceId === 'main' ? [{id:'main',name:'主界面'}] : args.spaceId
        ? [registry.get(args.spaceId)].filter(Boolean)
        : registry.list({ includeArchived: false })
      if (args.spaceId && targetSpaces.length === 0) return errRes(`未找到工作空间: ${args.spaceId}`)
      const spaces = targetSpaces.map(({id,name})=>args.spaceId === 'main' ? {id,name,mainProfile:true} : {id,name,state:hostManager.getStatus(id)?.state})
      const {query,sessionId,limit,lastMessages,beforeSeq,cursor} = args
      const page = await historyAsync({mainHome,spaces,action,query,sessionId,limit,lastMessages,beforeSeq,cursor},callCtx?.signal)
      if (page.error === 'AMBIGUOUS_ID') return errRes(`AMBIGUOUS_ID 会话编号重复，请指定 spaceId 并核对档案：${page.spaceIds.join(', ')}`)
      if (page.error === 'NOT_FOUND') return errRes(`NOT_FOUND 指定范围内未找到会话: ${sessionId}`)
      if (page.error) return errRes(`会话查询未完成 / History unavailable: ${page.error}。请核对范围、参数或档案完整性。`)
      if (action === 'read') return okRes(`已读取「${page.spaceName}」的 ${page.recentMessages.length} 条消息${page.partial?'（档案部分异常，见 warnings）':''}`,page)
      return okRes(`跨空间会话：本页返回 ${page.sessions.length} 条，检查 ${page.scanned} 份档案${page.nextCursor?'；用 nextCursor 继续':''}${page.warningCount?'；有异常，见 warnings':''}`,page)
    },
  )

  // ── 11. workspaces_delegate ───────────────────────────────────────────────
  async function dispatchSingleDelegate(spec) {
    let targetSpaceId = String(spec.spaceId || '').trim()
    let targetSessionId = String(spec.sessionId || '').trim()
    const aliasName = typeof spec.alias === 'string' && spec.alias.trim() ? spec.alias.trim() : ''

    // 若传入已有角色别名且未显式给 spaceId/sessionId，自动解析句柄续聊
    if (targetSessionId && (spec.forceNewSession || spec.forkFromSessionId)) throw Error('sessionId 与新建或分叉不能并用 / Conflicting session targets')
    const expectedBinding = aliasName ? teamBoard.getAlias(aliasName) || null : null
    const taskBefore = spec.taskId ? teamBoard.getTask(spec.taskId) : null
    if (spec.taskId && !taskBefore) throw Error('任务不存在 / Task not found')
    if (aliasName) {
      const existingAlias = expectedBinding
      if (existingAlias) {
        if (!spec.forkFromSessionId && spec.forceNewSession !== true && ((targetSpaceId && targetSpaceId!==existingAlias.spaceId) || (targetSessionId && targetSessionId!==existingAlias.sessionId))) throw Error('别名与目标不一致 / Alias and target disagree')
        if (!targetSpaceId) targetSpaceId = existingAlias.spaceId
        if (!targetSessionId && !spec.forkFromSessionId && spec.forceNewSession !== true) {
          targetSessionId = existingAlias.sessionId
        }
      }
    }
    if (!targetSpaceId) throw new Error('缺少目标工作空间 spaceId（或已注册的角色别名 alias）')
    const sp = registry.get(targetSpaceId)
    if (!sp) throw new Error(`未找到工作空间: ${targetSpaceId}`)
    if (sp.archived) throw new Error(`工作空间「${sp.name}」已归档，请先取消归档再委托`)
    if (typeof spec.roleId === 'string') requireStudio(sp)

    const eff = teamBoard.resolveEffectiveSettings(sp.id)
    if (eff.allowDelegation === false) {
      throw new Error(`工作空间「${sp.name}」在团队看板策略中已关闭远程委托（allowDelegation=false）`)
    }
    const prompt = String(spec.prompt || '').trim()
    if (!prompt) throw new Error('prompt 不能为空')

    // Q3 沙箱边界联动检查：若显式指定了新会话 cwd，校验是否落在空间多根沙箱内
    let effectiveCwd = typeof spec.cwd === 'string' && spec.cwd.trim() ? spec.cwd.trim() : ''
    let autoExtendedExtraDir = false
    if (!targetSessionId && !spec.forkFromSessionId && effectiveCwd) {
      const box = isDirInsideSpaceSandbox(effectiveCwd, sp)
      if (!box.ok) throw new Error(`指定工作目录无效：${box.reason}`)
      if (!box.inside) {
        if (eff.sandboxBoundaryPolicy === 'auto-extend') {
          assertNoResident(mainHome, sp.id)
          const updated = registry.update(sp.id, { extraDirs: [...(sp.extraDirs || []), box.canonical] })
          generateSpaceProfile({ space: updated, mainHome, createSnapshot: true, installAnchor: getInstallAnchor(), allSpaces: registry.list({ includeArchived: true }) })
          if (['running', 'keepalive'].includes(hostManager.getStatus(sp.id).state)) {
            await hostManager.reload(sp.id)
          }
          autoExtendedExtraDir = true
        } else {
          throw new Error(
            `目标目录 "${box.canonical}" 超出工作空间「${sp.name}」的多根可写沙箱边界（当前策略：${eff.sandboxBoundaryPolicy}，允许根目录：${(box.allowedRoots || []).join('、')}）。请按 5 级路由决策：先用 workspaces_update({ spaceId: "${sp.id}", addExtraDirs: ["${box.canonical}"], autoReload: true }) 扩权，或切换/新建更匹配的工作空间。`,
          )
        }
      }
      effectiveCwd = box.canonical
    }

    const { autoStarted } = await ensureSpaceRunning(sp, spec.autoStart)
    const waitSec = Number(spec.waitSeconds) || eff.defaultWaitSeconds || 180
    const waitMs = Math.max(5, Math.min(600, waitSec)) * 1000
    const mode = spec.mode === 'async' ? 'async' : 'sync'
    const deliveryMode = spec.deliveryMode === 'steer' ? 'steer' : 'queue'
    // 新建/分叉对话若未显式指定 model 且该空间在团队策略里配置了 preferredModel，自动采用；已有对话绝不传 model！
    const requestedModel = (!targetSessionId) ? (spec.model || eff.preferredModel || '') : (spec.model || '')

    const delRes = await callSpaceInternalDelegate({
      hostManager,
      spaceId: sp.id,
      pluginName,
      subroute: 'run',
      method: 'POST',
      body: {
        prompt,
        sessionId: targetSessionId,
        forkFromSessionId: spec.forkFromSessionId || '',
        ...(spec.forkAtSeq !== undefined ? { forkAtSeq: spec.forkAtSeq } : {}),
        title: spec.title || '',
        workspaceId: spec.workspaceId || '',
        cwd: effectiveCwd,
        workspaceTitle: spec.workspaceTitle || '',
        autoCreateWorkspace: spec.autoCreateWorkspace !== false,
        model: requestedModel,
        reasoningEffort: spec.reasoningEffort || '',
        saveModelAsDefault: eff.newSessionModelPolicy === 'whitelist-and-save-default',
        permissionPreset: spec.permissionPreset || '',
        ...(typeof spec.planMode === 'boolean' ? { planMode: spec.planMode } : {}),
        ...(typeof spec.teamMode === 'boolean' ? { teamMode: spec.teamMode } : {}),
        agentPreset: spec.agentPreset || '',
        ...(typeof spec.roleId === 'string' ? { roleId: spec.roleId } : {}),
        ...(Array.isArray(spec.disabledToolGroups) ? { disabledToolGroups: spec.disabledToolGroups } : {}),
        ...(Array.isArray(spec.disabledTools) ? { disabledTools: spec.disabledTools } : {}),
        ...(typeof spec.sessionPrompt === 'string' ? { sessionPrompt: spec.sessionPrompt } : {}),
        ...(Array.isArray(spec.contextBlocks) ? { contextBlocks: spec.contextBlocks } : {}),
        ...(spec.contextOverrides && typeof spec.contextOverrides === 'object' ? { contextOverrides: spec.contextOverrides } : {}),
        mode,
        deliveryMode,
        waitMs,
      },
      timeoutMs: waitMs + 20_000,
    })

    // 若指定了角色别名或自动跟踪，同步落盘至持久化 team-board.json
    const trackingErrors=[]
    if (aliasName && delRes.sessionId) {
      try {teamBoard.upsertAlias({
        expectedBinding,
        alias: aliasName,
        spaceId: sp.id,
        spaceName: sp.name,
        sessionId: delRes.sessionId,
        title: spec.title || '',
        cwd: delRes.cwd || effectiveCwd || sp.primaryDir,
        workspaceId: delRes.workspaceId || spec.workspaceId || null,
        model: delRes.modelApplied?.selected ? `${delRes.modelApplied.selected.provider}/${delRes.modelApplied.selected.model}` : undefined,
        status: delRes.status || 'running',
        lastAfterSeq: delRes.afterSeq,
        lastReplySnippet: delRes.reply || '',
      })} catch {trackingErrors.push('alias')}
    }
    if (spec.taskId && delRes.sessionId) {
      try {
        teamBoard.updateTask(spec.taskId, {
          expectedRevision:taskBefore.revision,
          status: delRes.status === 'completed' ? 'completed' : 'in_progress',
          ownerSpaceId: sp.id,
          ownerSpaceName: sp.name,
          ownerAlias: aliasName || null,
          sessionId: delRes.sessionId,
          ...(delRes.reply ? { resultSummary: delRes.reply.slice(0, 400) } : {}),
        })
      } catch {trackingErrors.push('task')}
    }

    return {
      ...delRes,
      ...(trackingErrors.length?{trackingErrors}:{}),
      spaceName: sp.name,
      alias: trackingErrors.includes('alias')?null:aliasName || null,
      autoStarted,
      autoExtendedExtraDir,
    }
  }

  regTool(
    'workspaces_delegate',
    '跨空间智能体团队任务派发：单条或批量并行派发（tasks 数组每项）可指定个人角色 roleId；新建/分叉对话支持在目标空间模型白名单内指定 model，续聊已有对话严守原模型不变；支持空间内工作区挂载、会话别名 alias、运行中插队引导 deliveryMode="steer" 与分叉 forkFromSessionId；绝不抢切前端视图。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '单条派发时的目标工作空间 ID（如已用 alias 绑定则可省略）' },
        prompt: { type: 'string', description: '单条派发时的任务提示词' },
        roleId: roleIdSchema(),
        alias: { type: 'string', description: '可选：会话别名（如「后端排查员」），自动绑定并持久化句柄，后续可直接按 alias 续聊/等待/插队；不选择角色' },
        sessionId: { type: 'string', description: '可选：目标空间已有会话 ID（续聊时强制保持原模型不变）；留空则新建或按 alias 解析' },
        forceNewSession: { type: 'boolean', description: '当 alias 已存在时设为 true 可强制开新会话并重新绑定该别名' },
        forkFromSessionId: { type: 'string', description: '可选：从指定已有会话分叉出新分支对话并派发任务（不污染原对话）' },
        forkAtSeq: { type: 'number', description: '可选：分叉截断事件序号' },
        workspaceId: { type: 'string', description: '可选：新建对话时指定空间左侧栏已有工作区 ID' },
        cwd: { type: 'string', description: '可选：新建对话的目标目录（沙箱内自动匹配/建左侧栏工作区，沙箱外遵循边界策略）' },
        workspaceTitle: { type: 'string', description: '可选：自动新建左侧栏工作区时的显示标题' },
        model: { type: 'string', description: '可选：新建/分叉对话时从目标空间模型白名单挑选的模型（provider/model，仅对本次新对话生效；续聊已有对话时强制忽略）' },
        reasoningEffort: { type: 'string', description: '可选：新建/分叉对话时的思考强度档位（如 low/medium/high/xhigh；可单独传不改模型，自动沿用空间默认模型；可先用 workspaces_catalog 或 workspaces_sessions(capabilities) 查支持档位）' },
        permissionPreset: { type: 'string', description: '可选：像人类在输入框底栏一样指定本次会话的权限预设（如 read-only / workspace-write / danger-full-access）' },
        planMode: { type: 'boolean', description: '可选：开启或关闭本次会话的计划模式（Plan Mode）' },
        teamMode: { type: 'boolean', description: '可选：开启或关闭本次会话的智能体团队模式（Agent Team）' },
        title: { type: 'string', description: '可选：新建/分叉对话标题' },
        agentPreset: { type: 'string', description: '可选：指定对话模式/Agent 预设 ID（支持系统内置、插件注入与用户自定义预设；续聊已有对话时传入亦可热切模式，先用 workspaces_sessions(capabilities) 查看可选列表与说明）' },
        disabledToolGroups: { type: 'array', items: { type: 'string' }, description: '可选：在首轮发送前对该对话单独禁用的工具组（如 ["builtin:shell","mcp:context7"]）' },
        disabledTools: { type: 'array', items: { type: 'string' }, description: '可选：在首轮发送前对该对话单独禁用的具体工具名列表' },
        sessionPrompt: { type: 'string', description: '可选：在首轮发送前注入该对话专属的系统提示词指令（仅作用于本对话）' },
        contextBlocks: contextBlocksSchema(),
        contextOverrides: { type: 'object', description: '可选：在首轮发送前对该对话覆写或禁用指定自动上下文源块（如 { "ledger:active": { disabled: true }, "workspace:space-prompt": { overrideText: "..." } }）' },
        deliveryMode: { type: 'string', enum: ['queue', 'steer'], description: 'queue（默认排队）或 steer（目标会话正在执行时运行中插队引导纠偏）' },
        mode: { type: 'string', enum: ['sync', 'async'], description: 'sync（默认等待完成或超时转异步）或 async（派发后立刻返回句柄）' },
        waitSeconds: { type: 'number', description: 'sync 等待秒数（默认跟随策略 180s，范围 5–600）' },
        autoStart: { type: 'boolean', description: '目标空间休眠时是否自动拉起（默认跟随策略 true）' },
        taskId: { type: 'string', description: '可选：关联跨空间任务板上的任务 ID，自动更新归属与状态' },
        tasks: {
          type: 'array',
          description: '可选：批量并行派发任务数组（每项含 spaceId/alias、prompt 及上述可选字段），一次并发启动多个工作空间智能体',
          items: {
            type: 'object',
            properties: {
              spaceId: { type: 'string' },
              alias: { type: 'string' },
              roleId: roleIdSchema(),
              prompt: { type: 'string' },
              sessionId: { type: 'string' },
              forceNewSession: { type: 'boolean' },
              autoStart: { type: 'boolean' },
              forkAtSeq: { type: 'number' },
              workspaceTitle: { type: 'string' },
              contextBlocks: contextBlocksSchema(),
              forkFromSessionId: { type: 'string' },
              workspaceId: { type: 'string' },
              cwd: { type: 'string' },
              model: { type: 'string' },
              reasoningEffort: { type: 'string' },
              agentPreset: { type: 'string' },
              permissionPreset: { type: 'string' },
              planMode: { type: 'boolean' },
              teamMode: { type: 'boolean' },
              disabledToolGroups: { type: 'array', items: { type: 'string' } },
              disabledTools: { type: 'array', items: { type: 'string' } },
              sessionPrompt: { type: 'string' },
              contextOverrides: { type: 'object' },
              title: { type: 'string' },
              deliveryMode: { type: 'string', enum: ['queue', 'steer'] },
              mode: { type: 'string', enum: ['sync', 'async'] },
              waitSeconds: { type: 'number' },
              taskId: { type: 'string' },
            },
            required: ['prompt'],
          },
        },
      },
    },
    async (args) => {
      if (Array.isArray(args.tasks) && args.tasks.length > 0) {
        const settled = await Promise.all(args.tasks.map(async (item, idx) => {
          try {
            const r = await dispatchSingleDelegate({
              ...item,
              mode: item.mode || args.mode || 'async',
              waitSeconds: item.waitSeconds ?? args.waitSeconds,
              autoStart: item.autoStart ?? args.autoStart,
            })
            return { index: idx, ok: true, ...r }
          } catch (err) {
            return { index: idx, ok: false, spaceId: item.spaceId || null, alias: item.alias || null, error: String(err?.message || err) }
          }
        }))
        const okCount = settled.filter((x) => x.ok).length
        return okRes(
          `批量并行派发完成：成功 ${okCount}/${settled.length} 个跨空间委托（可用 workspaces_delegate_status 的 wait_any / wait_all 统一等待结果）`,
          { batch: true, total: settled.length, succeeded: okCount, results: settled },
        )
      }

      const single = await dispatchSingleDelegate(args)
      const statusNote = single.status === 'completed'
        ? '已完成并拿回回复'
        : single.status === 'input-required' ? '正在等待输入/审批，请查看 pendingInputDetails'
        : single.status === 'error' ? '执行失败，请查看 error'
        : (single.timedOut
            ? '已达同步等待上限仍在后台执行（未中断，可用 workspaces_delegate_status 继续等待）'
            : '已异步派发执行中（可用 workspaces_delegate_status 查询或 wait_any/wait_all 等待）')

      return okRes(
        `已向工作空间「${single.spaceName}」${single.forkedFrom ? '分叉新会话' : (single.createdNew ? '新建委托会话' : '续聊已有会话')} (${single.sessionId}${single.alias ? ` · 别名:${single.alias}` : ''})：${statusNote}${single.modelIgnoredNotice ? `；${single.modelIgnoredNotice}` : ''}`,
        single,
      )
    },
  )

  // ── 12. workspaces_delegate_status ────────────────────────────────────────
  function resolveDelegateTarget(t) {
    let spaceId = String(t?.spaceId || '').trim()
    let sessionId = String(t?.sessionId || '').trim()
    let afterSeq = Number.isFinite(Number(t?.afterSeq)) ? Number(t.afterSeq) : undefined
    const alias = typeof t?.alias === 'string' && t.alias.trim() ? t.alias.trim() : ''
    if (alias) {
      const rec = teamBoard.getAlias(alias)
      if (!rec) throw new Error(`未找到角色别名: ${alias}`)
      if ((spaceId && spaceId!==rec.spaceId) || (sessionId && sessionId!==rec.sessionId)) throw Error('别名与目标不一致 / Alias and target disagree')
      if (!spaceId) spaceId = rec.spaceId
      if (!sessionId) sessionId = rec.sessionId
      if (afterSeq === undefined) afterSeq = rec.lastAfterSeq
    }
    if (!spaceId || !sessionId) throw new Error('必须提供 (spaceId + sessionId) 或已注册的角色别名 alias')
    return { spaceId, sessionId, alias: alias || null, afterSeq: afterSeq ?? -1 }
  }

  async function queryOneTargetStatus(target, waitMs, lastMessages) {
    const sp = registry.get(target.spaceId)
    if (!sp) throw new Error(`未找到工作空间: ${target.spaceId}`)
    const rt = hostManager.getStatus(sp.id)
    const isLive = ['running', 'keepalive'].includes(rt.state)
    if (!isLive) {
      const disk = await historyAsync({mainHome,spaces:[{id:sp.id,name:sp.name}],action:'read',sessionId:target.sessionId,lastMessages})
      if (disk.error) throw new Error(`空间「${sp.name}」离线会话读取失败：${disk.error}`)
      const last = disk.recentMessages.at(-1)
      const cursor = target.afterSeq
      const lastAss = last?.role === 'assistant' && (last.seq == null ? cursor < 0 : last.seq > cursor) ? last : null
      return {
        spaceId: sp.id,
        spaceName: sp.name,
        alias: target.alias,
        sessionId: disk.sessionId,
        status: 'stopped',
        afterSeq: Math.max(cursor, last?.seq ?? -1),
        reply: lastAss?.text || '',
        recentMessages: disk.recentMessages,
      }
    }
    const res = await callSpaceInternalDelegate({
      hostManager,
      spaceId: sp.id,
      pluginName,
      subroute: 'status',
      method: 'POST',
      body: { sessionId: target.sessionId, waitMs, afterSeq: target.afterSeq, lastMessages },
      timeoutMs: waitMs + 20_000,
    })
    if (target.alias) {
      try {
        teamBoard.upsertAlias({
          requireExistingBinding:true,
          alias: target.alias,
          spaceId: sp.id,
          spaceName: sp.name,
          sessionId: target.sessionId,
          status: res.status === 'idle' ? 'completed' : res.status,
          lastAfterSeq: res.afterSeq,
          ...(res.reply ? { lastReplySnippet: res.reply } : {}),
        })
      } catch {}
    }
    return { ...res, spaceName: sp.name, alias: target.alias }
  }

  regTool(
    'workspaces_delegate_status',
    '跨空间智能体团队运行态控制：查看全部活跃委托角色看板（roster）、单条/批量状态查询（status）、单条等待（wait）、多空间并行等待最快完成（wait_any）或全部完成（wait_all）、中止回合（abort）、以及分级回应阻塞提问或审批（respond，权限审批绝不静默放行）。',
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['roster', 'status', 'wait', 'wait_any', 'wait_all', 'abort', 'respond'], description: '团队控制动作（默认 status；不传 sessionId/alias 时可查 roster）' },
        spaceId: { type: 'string', description: '目标空间 ID（传 alias 时可省略）' },
        sessionId: { type: 'string', description: '目标会话 ID（传 alias 时可省略）' },
        alias: { type: 'string', description: '可选：按角色别名定位目标委托会话' },
        targets: {
          type: 'array',
          description: 'wait_any / wait_all / 批量 status 时的目标列表（每项传 alias 或 spaceId+sessionId）',
          items: {
            type: 'object',
            properties: {
              alias: { type: 'string' },
              spaceId: { type: 'string' },
              sessionId: { type: 'string' },
              afterSeq: { type: 'number' },
            },
          },
        },
        waitSeconds: { type: 'number', description: 'wait / wait_any / wait_all 的等待秒数（默认 60，最大 600）' },
        afterSeq: { type: 'number', description: '上次返回的游标 afterSeq（可选）' },
        lastMessages: { type: 'number', description: '附带返回的最近消息条数（默认 6）' },
        eventId: { type: 'string', description: 'action="respond" 时可选：挂起的 pendingInputDetails[].eventId' },
        callId: { type: 'string', description: 'action="respond" 时可选：计时提问 callId' },
        response: { type: 'object', description: 'action="respond" 时提交给目标空间的结构化回答/审批响应' },
        answer: { type: 'string', description: 'action="respond" 时的简明文本回答（可选）' },
        userApproved: { type: 'boolean', description: '仅在向用户展示审批详情并获明确同意后设为 true（权限审批严禁静默传 true）' },
      },
    },
    async (args) => {
      const action = args.action || ((!args.sessionId && !args.alias && !(args.targets?.length)) ? 'roster' : 'status')
      const lastMsgs = args.lastMessages || 6

      if (action === 'roster') {
        const aliases = teamBoard.listAliases(args.spaceId ? { spaceId: args.spaceId } : {})
        const enriched = aliases.map((a) => ({
          ...a,
          spaceRuntimeState: hostManager.getStatus(a.spaceId).state,
        }))
        return okRes(`当前跨空间团队看板共有 ${enriched.length} 个已绑定角色别名句柄`, { roster: enriched })
      }

      if (action === 'wait_any' || action === 'wait_all') {
        const rawList = Array.isArray(args.targets) && args.targets.length > 0
          ? args.targets
          : teamBoard.listAliases().filter((a) => a.status === 'running').map((a) => ({ alias: a.alias }))
        if (rawList.length === 0) return errRes('缺少等待目标 targets（且当前无运行中的角色别名）')
        const targets = rawList.map(resolveDelegateTarget)
        const waitMs = Math.max(5, Math.min(600, Number(args.waitSeconds) || 60)) * 1000

        if (action === 'wait_all') {
          const results = await Promise.all(targets.map(async (tg) => {
            try { return { ok: true, ...(await queryOneTargetStatus(tg, waitMs, lastMsgs)) } }
            catch (err) { return { ok: false, ...tg, error: String(err?.message || err) } }
          }))
          return okRes(`wait_all 已汇总 ${results.length} 个跨空间委托结果`, { action: 'wait_all', results })
        }

        // wait_any：并发等待任意一个先达到完成 / input-required / error
        const firstDone = await Promise.race(targets.map(async (tg) => {
          try { return { ok: true, ...(await queryOneTargetStatus(tg, waitMs, lastMsgs)) } }
          catch (err) { return { ok: false, ...tg, error: String(err?.message || err) } }
        }))
        return okRes(`wait_any 最先返回：空间「${firstDone.spaceName || firstDone.spaceId}」(${firstDone.alias || firstDone.sessionId}) 状态=${firstDone.status || 'error'}`, {
          action: 'wait_any',
          first: firstDone,
          totalWatched: targets.length,
        })
      }

      const target = resolveDelegateTarget(args)
      const sp = registry.get(target.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${target.spaceId}`)
      const rt = hostManager.getStatus(sp.id)
      const isLive = ['running', 'keepalive'].includes(rt.state)

      if (action === 'abort') {
        if (!isLive) return errRes(`工作空间「${sp.name}」当前未运行，无需中止`)
        const res = await callSpaceInternalDelegate({
          hostManager,
          spaceId: sp.id,
          pluginName,
          subroute: 'abort',
          method: 'POST',
          body: { sessionId: target.sessionId },
          timeoutMs: 15_000,
        })
        return okRes(res.message || '已发送中止请求', { ...res, spaceName: sp.name, alias: target.alias })
      }

      if (action === 'respond') {
        if (!isLive) return errRes(`工作空间「${sp.name}」当前未运行，无法回应阻塞交互`)
        const eff = teamBoard.resolveEffectiveSettings(sp.id)
        if (eff.inputRequiredPolicy === 'always-escalate' && args.userApproved !== true) {
          return okRes(
            `[需要用户拍板] 空间「${sp.name}」当前团队策略为 always-escalate（全部 input-required 均须用户决定），请先向用户确认后再携带 userApproved: true 调用。`,
            { requiresUserApproval: true, spaceId: sp.id, sessionId: target.sessionId },
          )
        }
        const respondWaitMs = args.waitSeconds !== undefined
          ? Math.max(0, Math.min(600, Number(args.waitSeconds) || 0)) * 1000
          : 60_000
        const res = await callSpaceInternalDelegate({
          hostManager,
          spaceId: sp.id,
          pluginName,
          subroute: 'respond',
          method: 'POST',
          body: {
            sessionId: target.sessionId,
            eventId: args.eventId || '',
            callId: args.callId || '',
            response: args.response !== undefined ? args.response : args.answer,
            answer: args.answer,
            userApproved: args.userApproved === true,
            waitMs: respondWaitMs,
          },
          timeoutMs: respondWaitMs + 20_000,
        })
        return okRes(
          `已向空间「${sp.name}」会话 ${target.sessionId} 提交交互回应${res.status ? `（当前状态：${res.status}）` : ''}`,
          { ...res, spaceName: sp.name, alias: target.alias },
        )
      }

      const waitMs = action === 'wait'
        ? Math.max(5, Math.min(600, Number(args.waitSeconds) || 60)) * 1000
        : 0
      const out = await queryOneTargetStatus(target, waitMs, lastMsgs)
      return okRes(`空间「${out.spaceName}」委托会话 ${out.sessionId}${out.alias ? ` (${out.alias})` : ''} 当前状态：${out.status}`, out)
    },
  )

  // ── 13. workspaces_snapshots ──────────────────────────────────────────────
  regTool(
    'workspaces_snapshots',
    '列出指定工作空间的历史配置快照，或一键回滚到最近一份/指定一份历史配置快照（与详情页回滚按钮 100% 等效）。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['list', 'rollback'], description: 'list（列出全部可回滚快照，默认）或 rollback（执行回滚）' },
        snapshotId: { type: 'string', description: 'rollback 时可选：指定快照 ID；留空回滚最近一份' },
      },
      required: ['spaceId'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
      const action = args.action || 'list'
      if (action === 'list') {
        const snapshots = listSpaceSnapshots(mainHome, sp.id)
        return okRes(`空间「${sp.name}」共有 ${snapshots.length} 份可回滚配置快照`, { spaceId: sp.id, snapshots })
      }
      if (action === 'rollback') {
        assertNoResident(mainHome, sp.id)
        const res = args.snapshotId
          ? rollbackSpaceSnapshot(mainHome, sp.id, args.snapshotId)
          : rollbackLastProfileSnapshot(mainHome, sp.id)
        return res.ok ? okRes(`已将空间「${sp.name}」配置回滚至快照 ${res.restoredFrom}`, res) : errRes(res.reason || '回滚失败')
      }
      return errRes(`不支持的快照动作: ${action}`)
    },
  )

  // ── 14. workspaces_in_space_dirs ──────────────────────────────────────────
  regTool(
    'workspaces_in_space_dirs',
    '管理指定工作空间内部左侧栏的原生工作区文件夹列表（workspaceRegistry）：支持离线+在线列出工作区（list）、新增工作区（create，自动校验多根沙箱边界）、重命名工作区（rename）或删除工作区（delete，需 confirmToken 硬确认）。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['list', 'create', 'rename', 'delete'], description: '操作类型（默认 list）' },
        path: { type: 'string', description: 'action="create" 时必填：要挂为空间内工作区的文件夹绝对路径' },
        title: { type: 'string', description: 'create 或 rename 时的工作区显示标题' },
        workspaceId: { type: 'string', description: 'rename 或 delete 时必填：空间内原生工作区 ID' },
        autoExtendExtraDir: { type: 'boolean', description: 'create 时若目录超出当前空间多根沙箱，是否顺便追加为 extraDir 并重载' },
        autoStart: { type: 'boolean', description: '写操作遇休眠空间时是否自动拉起（默认跟随策略 true）' },
        confirmToken: { type: 'string', description: 'delete 时的一次性确认令牌' },
      },
      required: ['spaceId'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
      const action = args.action || 'list'
      const rt = hostManager.getStatus(sp.id)
      const isLive = ['running', 'keepalive'].includes(rt.state)

      if (action === 'list') {
        if (!isLive) {
          const disk = readSpaceWorkspacesFromDisk(mainHome, sp.id)
          return okRes(`已离线读取空间「${sp.name}」内部工作区列表（共 ${disk.workspaces.length} 个）`, { spaceId: sp.id, source: 'disk', ...disk })
        }
        const live = await callSpaceInternalDelegate({
          hostManager,
          spaceId: sp.id,
          pluginName,
          subroute: 'workspaces',
          method: 'POST',
          body: { action: 'list' },
          timeoutMs: 15_000,
        })
        return okRes(`已读取运行中空间「${sp.name}」内部工作区列表（共 ${(live.workspaces || []).length} 个）`, { spaceId: sp.id, ...live })
      }

      if (action === 'delete') {
        const wsId = String(args.workspaceId || '').trim()
        if (!wsId) return errRes('delete 必须提供 workspaceId')
        if (!consumeConfirmToken(args.confirmToken, 'delete_in_space_dir', `${sp.id}:${wsId}`)) {
          const token = issueConfirmToken('delete_in_space_dir', `${sp.id}:${wsId}`)
          return okRes(
            `[需要用户二次确认] 确定从空间「${sp.name}」左侧栏移除工作区 (${wsId})？（仅移除工作区列表项，不删磁盘代码）。请先征得用户同意后再携 confirmToken 调用。`,
            { requiresConfirmation: true, confirmToken: token, spaceId: sp.id, workspaceId: wsId },
          )
        }
      }

      if (action === 'create') {
        if (!args.path) return errRes('create 必须提供目录绝对路径 path')
        const box = isDirInsideSpaceSandbox(args.path, sp)
        if (!box.ok) return errRes(`目录无效：${box.reason}`)
        const eff = teamBoard.resolveEffectiveSettings(sp.id)
        if (!box.inside) {
          if (args.autoExtendExtraDir === true || eff.sandboxBoundaryPolicy === 'auto-extend') {
            assertNoResident(mainHome, sp.id)
            const updated = registry.update(sp.id, { extraDirs: [...(sp.extraDirs || []), box.canonical] })
            generateSpaceProfile({ space: updated, mainHome, createSnapshot: true, installAnchor: getInstallAnchor(), allSpaces: registry.list({ includeArchived: true }) })
            if (isLive) await hostManager.reload(sp.id)
          } else {
            return errRes(`目录 "${box.canonical}" 超出空间「${sp.name}」多根沙箱边界；请传 autoExtendExtraDir: true 扩权，或切换到更匹配的工作空间。`)
          }
        }
      }

      await ensureSpaceRunning(sp, args.autoStart)
      const res = await callSpaceInternalDelegate({
        hostManager,
        spaceId: sp.id,
        pluginName,
        subroute: 'workspaces',
        method: 'POST',
        body: { action, path: args.path, title: args.title, workspaceId: args.workspaceId },
        timeoutMs: 20_000,
      })
      return okRes(`已对空间「${sp.name}」内部工作区执行 ${action}`, { spaceId: sp.id, ...res })
    },
  )

  // ── 15. workspaces_context ────────────────────────────────────────────────
  regTool(
    'workspaces_context',
    '精细管理工作空间两层上下文（空间层 + 单对话层）：支持完整 Token 预算预览（preview）、编辑 spacePrompt/mandatoryBlocks/sourceOverrides（save_space）、编辑单对话上下文覆写（save_session）与重置（reset）。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['preview', 'save_space', 'save_session', 'reset'], description: '操作类型（默认 preview）' },
        sessionId: { type: 'string', description: 'preview/save_session/reset(scope=session) 时的目标会话 ID' },
        scope: { type: 'string', enum: ['space', 'session'], description: 'reset 时的作用域' },
        spacePrompt: { type: 'string', description: 'save_space 时覆写空间系统提示词' },
        mandatoryBlocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              text: { type: 'string' },
              enabled: { type: 'boolean' },
            },
          },
          description: 'save_space 时的必注上下文块数组',
        },
        sourceOverrides: { type: 'object', description: 'save_space/save_session 时的来源块开关/覆写映射（如 { "section:foo": { disabled: true } }）' },
        sessionPrompt: { type: 'string', description: 'save_session 时的单对话专属系统指令（写入并注入 dsh-workspaces:session-prompt，下一轮立效）' },
        extraBlocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, title: { type: 'string' }, text: { type: 'string' }, enabled: { type: 'boolean' } },
          },
          description: 'save_session 时的单对话额外上下文块（等同 customBlocks）',
        },
        mergeOverrides: { type: 'boolean', description: 'save_session 时设为 true 表示增量合并 sourceOverrides 而不覆盖该对话其他源块覆写' },
        autoStart: { type: 'boolean', description: '需要运行态时是否自动拉起（默认跟随策略 true）' },
      },
      required: ['spaceId'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
      const action = args.action || 'preview'
      const rt = hostManager.getStatus(sp.id)
      const isLive = ['running', 'keepalive'].includes(rt.state)

      // 休眠态下 save_space 可直接离线更新注册表（免拉起进程）
      if (action === 'save_space' && !isLive) {
        assertNoResident(mainHome, sp.id)
        const nextCtx = {
          spacePrompt: args.spacePrompt !== undefined ? String(args.spacePrompt) : (sp.context?.spacePrompt || ''),
          mandatoryBlocks: Array.isArray(args.mandatoryBlocks) ? args.mandatoryBlocks : (sp.context?.mandatoryBlocks || []),
          sourceOverrides: args.sourceOverrides && typeof args.sourceOverrides === 'object' ? args.sourceOverrides : (sp.context?.sourceOverrides || {}),
        }
        const updated = registry.update(sp.id, { context: nextCtx })
        return okRes(`已离线保存空间「${sp.name}」上下文配置（下次启动生效）`, { spaceId: sp.id, spaceContext: updated.context })
      }

      await ensureSpaceRunning(sp, args.autoStart)
      const payload = action === 'save_space'
        ? {
            ...(args.spacePrompt !== undefined ? { spacePrompt: args.spacePrompt } : {}),
            ...(Array.isArray(args.mandatoryBlocks) ? { mandatoryBlocks: args.mandatoryBlocks } : {}),
            ...(args.sourceOverrides && typeof args.sourceOverrides === 'object' ? { sourceOverrides: args.sourceOverrides } : {}),
          }
        : {
            ...(args.sessionPrompt !== undefined ? { sessionPrompt: args.sessionPrompt } : {}),
            ...(Array.isArray(args.extraBlocks) ? { customBlocks: args.extraBlocks, extraBlocks: args.extraBlocks } : {}),
            ...(args.sourceOverrides && typeof args.sourceOverrides === 'object' ? { sourceOverrides: args.sourceOverrides } : {}),
            ...(args.mergeOverrides === true ? { mergeOverrides: true } : {}),
          }
      const res = await callSpaceInternalDelegate({
        hostManager,
        spaceId: sp.id,
        pluginName,
        subroute: 'context',
        method: 'POST',
        body: { action, sessionId: args.sessionId || '', scope: args.scope || 'space', payload },
        timeoutMs: 20_000,
      })
      return okRes(`已对空间「${sp.name}」上下文执行 ${action}`, { spaceId: sp.id, ...res })
    },
  )

  // ── 16. workspaces_tool_gate ──────────────────────────────────────────────
  regTool(
    'workspaces_tool_gate',
    '查看并操控指定工作空间内部的三态 L2/L3 工具门控矩阵（tristate）、调整单对话 L3 可用工具/分组开关（set_l3，无论空间是否装了外置工具门控均走内核交集立即生效）或刷新同步主界面共享 MCP 池（sync_mcp，普通模式可用）。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['tristate', 'capabilities', 'set_l3', 'sync_mcp'], description: '门控操作（默认 tristate）；capabilities 查看会话预设、工具声明、可见性、依赖与设置差异，传 sessionId 读取活跃 Agent，否则仅全局目录。' },
        sessionId: { type: 'string', description: 'tristate（可选）或 set_l3（必填）时的会话 ID' },
        l3: { type: 'object', description: 'set_l3 时的单对话禁用设置：既支持 { hiddenGroups: ["mcp:context7"], hiddenTools: ["PowerShell"] }，也支持布尔映射 { "mcp:context7": false, "tool:PowerShell": false } 或 { reset: true }' },
        autoStart: { type: 'boolean', description: '休眠空间是否自动拉起（默认跟随策略 true）' },
      },
      required: ['spaceId'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
      const action = args.action || 'tristate'
      await ensureSpaceRunning(sp, args.autoStart)
      const res = await callSpaceInternalDelegate({
        hostManager,
        spaceId: sp.id,
        pluginName,
        subroute: 'tool-gate',
        method: 'POST',
        body: { action, sessionId: args.sessionId || '', l3: args.l3 || {} },
        timeoutMs: 20_000,
      })
      return okRes(`已对空间「${sp.name}」工具门控执行 ${action}`, { spaceId: sp.id, ...res })
    },
  )

  // ── 17. workspaces_ledger ─────────────────────────────────────────────────
  regTool(
    'workspaces_ledger',
    '读取指定工作空间的项目台账摘要（summary）、修改台账协议与归属模式（configure：v3/v4、shared-primary/isolated-subdir）或一键初始化项目台账（init）。全部支持离线直操免拉起。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['summary', 'configure', 'init'], description: '操作类型（默认 summary）' },
        mode: { type: 'string', enum: ['shared-primary', 'isolated-subdir'], description: 'configure 时可选：共享主目录台账或独立子目录台账' },
        customMemoryRoot: { type: 'string', description: 'isolated-subdir 时可选：自定义台账子目录名' },
        protocol: { type: 'string', enum: ['v3', 'v4'], description: 'configure 或 init 时的台账协议版本' },
        autoInit: { type: 'boolean', description: 'configure 时是否自动初始化' },
      },
      required: ['spaceId'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
      const action = args.action || 'summary'
      if (action === 'summary') {
        const summary = readSpaceLedgerSummary(sp)
        return okRes(`已读取空间「${sp.name}」项目台账摘要`, { spaceId: sp.id, ledger: sp.ledger, summary })
      }
      if (action === 'configure') {
        assertNoResident(mainHome, sp.id)
        const updated = registry.update(sp.id, {
          ledger: {
            ...(sp.ledger || {}),
            ...(args.mode ? { mode: args.mode } : {}),
            ...(args.customMemoryRoot !== undefined ? { customMemoryRoot: args.customMemoryRoot } : {}),
            ...(args.protocol ? { protocol: args.protocol } : {}),
            ...(typeof args.autoInit === 'boolean' ? { autoInit: args.autoInit } : {}),
          },
        })
        return okRes(`已更新空间「${sp.name}」台账配置`, { spaceId: sp.id, ledger: updated.ledger, summary: readSpaceLedgerSummary(updated) })
      }
      if (action === 'init') {
        assertNoResident(mainHome, sp.id)
        const initRes = ensureSpaceLedgerInitialized(sp, { protocol: args.protocol })
        return okRes(`已初始化空间「${sp.name}」项目台账`, { spaceId: sp.id, initRes, summary: readSpaceLedgerSummary(sp) })
      }
      return errRes(`不支持的台账动作: ${action}`)
    },
  )

  // ── 18. workspaces_local_tools ────────────────────────────────────────────
  regTool(
    'workspaces_local_tools',
    '管理全局轻量 JS 工具库（~/.dsh/plugin-data/dsh-isolated-workspaces/tools/*.mjs）：列出清单、读取源码、新增/修改源码（带语法与结构校验及失败回滚）、删除工具、以及调整主界面启用的轻量工具名单。',
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'save', 'delete', 'set_main_enabled'], description: '操作类型（默认 list）' },
        name: { type: 'string', description: 'read/save/delete 时的工具名' },
        code: { type: 'string', description: 'save 时的完整 ESM 源码' },
        enabledNames: { type: 'array', items: { type: 'string' }, description: 'set_main_enabled 时在主界面启用的轻量工具名列表' },
      },
    },
    async (args) => {
      const action = args.action || 'list'
      if (action === 'list') {
        return okRes('已读取全局轻量 JS 工具库', {
          tools: listLocalToolsCatalog(mainHome),
          mainEnabledLocalTools: registry.getMainEnabledLocalTools(),
        })
      }
      if (action === 'read') {
        if (!args.name) return errRes('read 必须提供工具名 name')
        const check=validateLocalToolName(args.name)
        if(!check.ok) return errRes('工具名无效 / Invalid tool name')
        const filePath = path.join(resolveLocalToolsDir(mainHome), `${check.name}.mjs`)
        const stat=fs.lstatSync(filePath,{throwIfNoEntry:false})
        if (!stat?.isFile() || stat.nlink!==1) return errRes(`未找到独立轻量工具文件: ${args.name}`)
        return okRes(`已读取轻量工具 "${args.name}" 源码`, { name: args.name, filePath, code: fs.readFileSync(filePath, 'utf8') })
      }
      if (action === 'save') {
        const saved = await saveLocalToolSource(mainHome, { name: args.name, code: args.code })
        await mainLocalToolsLoader?.sync?.().catch(() => {})
        return okRes(`已保存并校验通过轻量工具 "${saved.name}"`, saved)
      }
      if (action === 'delete') {
        const del = deleteLocalToolSource(mainHome, args.name)
        const nextMain = registry.getMainEnabledLocalTools().filter((x) => x !== del.name)
        registry.setMainEnabledLocalTools(nextMain)
        await mainLocalToolsLoader?.sync?.().catch(() => {})
        return okRes(`已删除轻量工具 "${del.name}"`, del)
      }
      if (action === 'set_main_enabled') {
        const enabled = registry.setMainEnabledLocalTools(args.enabledNames || [])
        const syncRes = await mainLocalToolsLoader?.sync?.().catch(() => null)
        return okRes(`已更新主界面轻量工具启用列表（共 ${enabled.length} 个）`, { mainEnabledLocalTools: enabled, loaded: syncRes?.loaded || [] })
      }
      return errRes(`不支持的轻量工具动作: ${action}`)
    },
  )

  // ── 19. workspaces_app_settings ───────────────────────────────────────────
  regTool(
    'workspaces_app_settings',
    '按目标管理配置：main_profile 仅主界面 MCP、设置、技能、轻量工具和本地插件；space_extension 仅运行中目标空间的专属扩展。支持空间 App 设置、私有凭据与按需同步。写主端或安装扩展单独确认，不自动同步或重载。',
    {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['main_profile','space_extension','get_sync_targets', 'set_sync_targets', 'sync_batch', 'list_syncable_plugins', 'sync_plugin_configs', 'reset_space', 'read_space_settings', 'patch_space_setting', 'credentials_status', 'set_space_credential','read_hall_settings','set_hall_startup'],
          description: '操作类型（read_space_settings/patch_space_setting 读写空间官方App设置；credentials_status/set_space_credential 管理空间私有API Key）',
        },
        profile:profileField,
        startup:{type:'string',enum:['main','hall'],description:'仅用户明确选择时用 set_hall_startup 设置插件冷启动方式：主界面或大厅。不是单个空间设置。'},
        revision:{type:'integer',description:'set_hall_startup 必填，从 read_hall_settings 取得。'},
        spaceIds: { type: 'array', items: { type: 'string' }, description: 'set_sync_targets 或 sync_batch 时的空间 ID 列表' },
        spaceId: { type: 'string', description: '针对单个空间操作时的空间 ID' },
        settingId: { type: 'string', description: 'patch_space_setting 时必填：官方设置条目 ID（如 permission / locale / ui-theme / compaction-basic）' },
        settingConfig: { type: 'object', description: 'patch_space_setting 时必填：要合并写入的配置对象（如 { defaultPreset: "danger-full-access" }）' },
        credentialKey: { type: 'string', description: 'set_space_credential 时必填：凭据键名（如 DEEPSEEK_API_KEY / OPENAI_API_KEY）' },
        credentialValue: { type: 'string', description: 'set_space_credential 时可选：要写入该空间私有凭据的密钥值（留空字符串表示清除该空间私有覆写；推荐改用 credentialSecretHandle 避免明文进对话；绝不回显明文，绝不修改主界面凭据）' },
        credentialSecretHandle: { type: 'string', description: 'set_space_credential 时推荐：由 workspaces_secret_input 返回的盲输密钥句柄（sec_...），后端直读写入空间私有凭据并立即自动零覆写粉碎临时文件' },
        pluginIds: { type: 'array', items: { type: 'string' }, description: 'sync_plugin_configs 时勾选要同步的插件包名列表' },
        syncCordisConfig: { type: 'boolean', description: '是否同步 cordis.patch.yml 插件设置（默认 true）' },
        syncPluginData: { type: 'boolean', description: '同步模板、提示词、收藏和配置类 JSON，不复制目录或会话（默认 true）' },
        autoReloadRunning: { type: 'boolean', description: 'sync_batch 或 patch_space_setting 时是否自动重载运行中的目标空间（默认 false）' },
      },
    },
    async (args,callCtx) => {
      if (profileRequest(args)) return executeProfile({ctx,mainHome,registry,hostManager,installAnchor:getInstallAnchor()},args,callCtx)
      const action = args.action || 'get_sync_targets'
      if (action==='read_hall_settings' || action==='set_hall_startup') {
        if (args.spaceId || args.spaceIds) return errRes('插件总设置不接受空间 ID')
        return okRes('工作空间插件总设置（不修改空间和桌面文件）',await hallSettings(mainHome,action==='read_hall_settings'?undefined:{revision:args.revision,startup:args.startup}))
      }
      const anchor = getInstallAnchor()
      if (action === 'read_space_settings') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        const res = readSpaceAppSettingsEntries({ mainHome, spaceId: sp.id, installAnchor: anchor })
        return okRes(`已读取空间「${sp.name}」的独立官方 App 设置（${res.entries.length} 项）`, { spaceId: sp.id, ...res })
      }
      if (action === 'patch_space_setting') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        assertNoResident(mainHome, sp.id)
        const res = patchSpaceAppSetting({
          mainHome,
          spaceId: sp.id,
          settingId: args.settingId,
          config: args.settingConfig,
          baseConfig: args.baseConfig,
          installAnchor: anchor,
        })
        if(res.conflict)return errRes('官方设置已变化，请刷新冲突项 / Setting changed; refresh conflicts')
        let reloaded = false
        if (args.autoReloadRunning && ['running', 'keepalive'].includes(hostManager.getStatus(sp.id).state)) {
          await hostManager.reload(sp.id)
          reloaded = true
        }
        return okRes(`已更新空间「${sp.name}」官方设置 "${res.settingId}"${reloaded ? '并已重载生效' : '（运行中空间需重载生效）'}`, { spaceId: sp.id, ...res, reloaded })
      }
      if (action === 'credentials_status') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        const spaceHome = resolveSpaceHome(mainHome, sp.id)
        const isolatedLocalOnly = !allowsMainCredentialFallback(sp)
        const prov = new WorkspaceCredentialsProvider(null, {
          mainPath: isolatedLocalOnly ? '' : path.join(path.resolve(mainHome), '.credentials.yaml'),
          localPath: path.join(spaceHome, '.credentials.local.yaml'),
          isolatedLocalOnly,
          watch: false,
          installAnchor: anchor,
        })
        const summary = prov.getSummary()
        prov.dispose()
        return okRes(`已读取空间「${sp.name}」凭据状态（脱敏键名摘要，绝不回显密文）`, { spaceId: sp.id, summary })
      }
      if (action === 'set_space_credential') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        assertNoResident(mainHome, sp.id)
        const keyName = String(args.credentialKey || '').trim()
        if (!keyName) return errRes('缺少 credentialKey')
        const resolved = resolveSecretInput({
          directValue: args.credentialValue,
          secretHandle: args.credentialSecretHandle,
          vault: secretVault,
          shredAfter: true,
        })
        const val = resolved.value
        const res = await setSpaceProviderApiKey({
          mainHome,
          spaceId: sp.id,
          apiKeyEnv: keyName,
          apiKey: val,
          installAnchor: anchor,
        })
        return okRes(
          val
            ? `已原子写入空间「${sp.name}」私有凭据键 "${keyName}"（主界面零修改，已脱敏不回显${resolved.usedHandle ? '，盲输临时文件已自动粉碎' : ''}）`
            : `已清除空间「${sp.name}」私有凭据键 "${keyName}"`,
          { spaceId: sp.id, keyName, action: res.action, secretHandleShredded: Boolean(resolved.shredded) },
        )
      }
      if (action === 'get_sync_targets') {
        return okRes('已读取 App 设置同步目标名单', { appSettingsSyncTargets: registry.getAppSettingsSyncTargets() })
      }
      if (action === 'set_sync_targets') {
        const targets = registry.setAppSettingsSyncTargets(args.spaceIds || [])
        return okRes(`已保存 App 设置同步目标名单（${targets.length} 个空间）`, { appSettingsSyncTargets: targets })
      }
      if (action === 'sync_batch') {
        const targets = Array.isArray(args.spaceIds) && args.spaceIds.length > 0 ? args.spaceIds : registry.getAppSettingsSyncTargets()
        const results = []
        for (const sid of targets) {
          const sp = registry.get(sid)
          if (!sp || sp.archived) continue
          try {
            assertNoResident(mainHome, sid)
            const r = syncAppSettingsFromMain({ space: sp, mainHome, installAnchor: anchor })
            let reloaded = false
            if (args.autoReloadRunning && ['running', 'keepalive'].includes(hostManager.getStatus(sid).state)) {
              await hostManager.reload(sid)
              reloaded = true
            }
            results.push({ spaceId: sid, name: sp.name, ok: true, ...r, reloaded })
          } catch (err) {
            results.push({ spaceId: sid, name: sp.name, ok: false, error: String(err?.message || err) })
          }
        }
        return okRes(`已向 ${results.filter((x) => x.ok).length}/${results.length} 个空间批量同步主界面 App 设置`, { results })
      }
      if (action === 'list_syncable_plugins') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        const items = listSyncableMainPluginConfigs({ mainHome, space: sp, installAnchor: anchor })
        return okRes(`已扫描空间「${sp.name}」可从主界面同步的插件配置（${items.length} 项）`, { spaceId: sp.id, items })
      }
      if (action === 'sync_plugin_configs') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        assertNoResident(mainHome, sp.id)
        const res = syncPluginConfigsFromMain({
          mainHome,
          space: sp,
          pluginIds: args.pluginIds,
          syncCordisConfig: args.syncCordisConfig !== false,
          syncPluginData: args.syncPluginData !== false,
          installAnchor: anchor,
        })
        return okRes(res.changed?`已为空间「${sp.name}」同步插件设置；若正在运行，请重载后再编辑。`:'没有配置变化，请核对跳过原因。', { spaceId: sp.id, ...res, needsReload:res.changed && ['running','keepalive'].includes(hostManager.getStatus(sp.id).state) })
      }
      if (action === 'reset_space') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        assertNoResident(mainHome, sp.id)
        const res = resetSpaceAppSettings({ space: sp, mainHome })
        return okRes(`已将空间「${sp.name}」独立 App 设置重置为默认`, { spaceId: sp.id, ...res })
      }
      return errRes(`不支持的 App 设置动作: ${action}`)
    },
  )

  // ── 20. workspaces_team_tasks ─────────────────────────────────────────────
  regTool(
    'workspaces_team_tasks',
    '管理持久化共享跨空间任务板、角色别名表以及全局/单空间团队编排策略设置（落盘于 team-board.json，与大厅第 7 卡「跨空间团队看板」实时同步）。',
    {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'create', 'update', 'archive_completed', 'aliases_list', 'alias_remove', 'settings_get', 'settings_update_global', 'settings_update_space'],
          description: '任务板与策略操作（默认 list）',
        },
        taskId: { type: 'string', description: 'get / update 时的任务 ID' },
        subject: { type: 'string', description: 'create / update 时的任务标题' },
        description: { type: 'string', description: 'create / update 时的任务详情与验收标准' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'blocked', 'archived'], description: '任务状态（list 筛选或 create/update 设置）' },
        ownerSpaceId: { type: 'string', description: '负责该任务的工作空间 ID' },
        ownerAlias: { type: 'string', description: '负责该任务的角色别名' },
        sessionId: { type: 'string', description: '关联的委托会话 ID' },
        blockedBy: { type: 'array', items: { type: 'string' }, description: '前置依赖任务 ID 列表' },
        resultSummary: { type: 'string', description: '任务交付摘要' },
        expectedRevision: { type: 'number', description: 'update 时可选乐观锁 revision' },
        includeArchived: { type: 'boolean', description: 'list 时是否包含已归档任务' },
        ready: { type: 'boolean', description: 'list 时按是否就绪筛选' },
        alias: { type: 'string', description: 'alias_remove 时的角色别名' },
        spaceId: { type: 'string', description: 'settings_update_space / settings_get 时的空间 ID' },
        globalSettings: { type: 'object', description: 'settings_update_global 时的全局策略补丁' },
        spaceSettings: { type: 'object', description: 'settings_update_space 时的单空间策略覆盖（mode: "inherit" | "custom" + 自定义字段）' },
      },
    },
    async (args) => {
      const action = args.action || 'list'
      if (action === 'list') {
        const tasks = teamBoard.listTasks({
          includeArchived: Boolean(args.includeArchived),
          ...(args.status ? { status: args.status } : {}),
          ...(args.ownerSpaceId ? { spaceId: args.ownerSpaceId } : {}),
          ...(args.ownerAlias ? { ownerAlias: args.ownerAlias } : {}),
          ...(typeof args.ready === 'boolean' ? { ready: args.ready } : {}),
        })
        return okRes(`共享跨空间任务板共有 ${tasks.length} 条任务`, { tasks })
      }
      if (action === 'get') {
        const task = teamBoard.getTask(args.taskId)
        if (!task) return errRes(`未找到团队任务: ${args.taskId}`)
        return okRes(`已读取团队任务「${task.subject}」(${task.status})`, { task })
      }
      if (action === 'create') {
        const ownerSp = args.ownerSpaceId ? registry.get(args.ownerSpaceId) : null
        const task = teamBoard.createTask({
          subject: args.subject,
          description: args.description,
          status: args.status,
          ownerSpaceId: args.ownerSpaceId || null,
          ownerSpaceName: ownerSp?.name || null,
          ownerAlias: args.ownerAlias || null,
          sessionId: args.sessionId || null,
          blockedBy: args.blockedBy,
          resultSummary: args.resultSummary,
        })
        return okRes(`已创建跨空间团队任务「${task.subject}」(${task.id})`, { task })
      }
      if (action === 'update') {
        const ownerSp = args.ownerSpaceId ? registry.get(args.ownerSpaceId) : null
        const task = teamBoard.updateTask(args.taskId, {
          ...(args.subject !== undefined ? { subject: args.subject } : {}),
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.status !== undefined ? { status: args.status } : {}),
          ...(args.ownerSpaceId !== undefined ? { ownerSpaceId: args.ownerSpaceId, ownerSpaceName: ownerSp?.name || null } : {}),
          ...(args.ownerAlias !== undefined ? { ownerAlias: args.ownerAlias } : {}),
          ...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
          ...(args.blockedBy !== undefined ? { blockedBy: args.blockedBy } : {}),
          ...(args.resultSummary !== undefined ? { resultSummary: args.resultSummary } : {}),
          ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
        })
        return okRes(`已更新团队任务「${task.subject}」(${task.status} · rev ${task.revision})`, { task })
      }
      if (action === 'archive_completed') {
        const res = teamBoard.archiveCompletedTasks()
        return okRes(`已归档 ${res.archivedCount} 条已完成的跨空间团队任务`, res)
      }
      if (action === 'aliases_list') {
        return okRes('已读取角色别名表', { aliases: teamBoard.listAliases(args.spaceId ? { spaceId: args.spaceId } : {}) })
      }
      if (action === 'alias_remove') {
        const res = teamBoard.removeAlias(args.alias)
        return okRes(`已移除角色别名 "${res.alias}"`, res)
      }
      if (action === 'settings_get') {
        return okRes('已读取跨空间团队编排策略设置', {
          settings: teamBoard.getSettings(),
          ...(args.spaceId ? { effectiveForSpace: teamBoard.resolveEffectiveSettings(args.spaceId) } : {}),
        })
      }
      if (action === 'settings_update_global') {
        const settings = teamBoard.updateGlobalSettings(args.globalSettings || {})
        return okRes('已更新跨空间团队全局策略设置', { settings })
      }
      if (action === 'settings_update_space') {
        const res = teamBoard.updateSpaceSettings(args.spaceId, args.spaceSettings || {})
        return okRes(`已更新空间 ${res.spaceId} 的团队策略设置（mode=${res.override.mode}）`, res)
      }
      return errRes(`不支持的任务板动作: ${action}`)
    },
  )

  // ── 21. workspaces_secret_input ───────────────────────────────────────────
  const secretTool = createSecretInputToolSpec({
    vault: secretVault,
    toolName: 'workspaces_secret_input',
    okResult: okRes,
    errResult: errRes,
  })
  regTool(secretTool.name, secretTool.description, secretTool.parameters, secretTool.handler)

  return {
    toolNames: [...MAIN_ORCHESTRATOR_TOOLS],
    teamBoard,
    secretVault,
    dispose() {
      for (const off of disposers.splice(0)) {
        try { off() } catch {}
      }
      confirmTokens.clear()
    },
  }
}
