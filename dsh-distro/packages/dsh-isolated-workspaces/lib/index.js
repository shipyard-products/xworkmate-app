/**
 * dsh-workspaces 宿主总入口（主 Host 管理模式 + 空间 Host 隔离模式双态一体）。
 *
 * 主 Host 模式：
 * - 空间注册表（WorkspaceRegistry）+ 空间 Host 生命周期管理器（SpaceHostManager）
 * - 主 Host 共享 MCP 进程池代理服务端（/dsh-workspaces/mcp-proxy/{catalog,call}）
 * - 读取全局插件清单、模型清单、工具门控外部模板、磁盘统计与自愈接口
 * - 暴露 `ctx.workspacesManager` 供其它模块与插件集成
 *
 * 空间 Host 模式（`config.mode === 'space'`）：
 * - 暴露 `ctx.workspacePolicy` 只读策略服务
 * - 共享 MCP 代理客户端（向主 Host 共享池拉取目录与转发调用）
 * - 工具三层门控双轨融合（L2 硬天花板 + 外置优先/内置兜底 L3 + step/end 安全重装）
 * - 模型白名单 6 层全链路强约束（含 llm/stream 兜底硬拦截与中途踢出自动回退）
 * - Skills 白名单热过滤
 * - P3 挂载点：两层上下文注入引擎 + 项目台账双轨融合
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { snapshotCredentialsFromMain } from './credentials-ro.js'
import { installContextEngine } from './context-engine.js'
import { instanceRoutes, mainContext, mainRecord } from './instance-routes.js'
import { monitorReleases } from './release-monitor.js'
import { policyOf, policyPatch } from './instance-policy.js'
import { prepareCreation, finishCreation, captureSpacePoolBindings, replaySpacePoolBindings } from './creation.js'
import { installSharedConsumer } from './shared-consumer.js'
import { installMainEnhancements } from './main-enhancements.js'
import { resolveWorkspaceEvent, scanWorkspaceEvents } from './events-center.js'
import { inspectMainRescue, readPersistedMainFailure, restoreMainBackup, toggleMainPlugin } from './main-rescue.js'
import { lossless, readJsonSafe, writeJsonAtomic } from './fs-utils.js'
import {
  BRIDGE_MANAGED_PLUGINS,
  addDirectMcpToSpace,
  applyTemplateAppSettings,
  applyTemplateConfigurationToSpace,
  captureSpaceAppSettings,
  collectAllPluginsCatalog,
  collectMainConfiguredMcpServers,
  computeSyncedOfficialSpaceModels,
  generateSpaceProfile,
  getSpaceProviderKeyStatuses,
  listSyncableMainPluginConfigs,
  migrateSpaceIsolationMode,
  patchSpaceAppSetting,
  readMainLlmConfigs,
  readMainProfileManifest,
  readSpaceDirectMcpServers,
  readSpaceExclusivePlugins,
  refreshIsolatedAssetsFromMain,
  removeDirectMcpFromSpace,
  resetSpaceAppSettings,
  rollbackLastProfileSnapshot,
  setSpaceProviderApiKey,
  syncAppSettingsFromMain,
  syncPluginConfigsFromMain,
  syncSharedPluginDataJunctions,
  inspectPluginSharing,
  syncSpaceGateCatalog,
  syncWhitelistedMcpRowsToSpace,
} from './generator.js'
import { SpaceHostManager, readSpaceScheduledTasks, collectHostActivity } from './host-manager.js'
import { ensureSpaceLedgerInitialized, mountSpaceLedgerBridge, readSpaceLedgerSummary } from './ledger-bridge.js'
import {
  deleteLocalToolSource,
  installLocalToolsLoader,
  listLocalToolsCatalog,
  resolveSpaceLocalToolsDir,
  syncSpaceLocalToolsCopies,
} from './local-tools-loader.js'
import { installMainOrchestratorTools } from './main-orchestrator-tools.js'
import { installPeerClient, createPeerDispatcher } from './peer-control.js'
import { createMcpProxyClient } from './mcp-proxy-client.js'
import { collectMainMcpCatalog, mountMcpProxyServer } from './mcp-proxy-server.js'
import { installModelGuard } from './model-guard.js'
import { resolveDshInstall, resolveMainHome } from './paths.js'
import { installPresetSwapBridge } from './preset-swap-bridge.js'
import { WorkspaceRegistry } from './registry.js'
import { createSecretVault } from './secret-vault.js'
import { installSkillsGuard } from './skills-guard.js'
import { handleSpaceDelegateRoute, verifyInternalDelegateToken } from './space-delegate.js'
import {
  deleteDoctorReport,
  getDoctorReport,
  listDoctorReports,
  resolveDoctorReportsDir,
  runSpaceDoctor,
} from './space-doctor.js'
import { installToolGateBridge, readExternalToolGateTemplates } from './tool-gate-bridge.js'
import { TeamBoardStore } from './team-board.js'
import { ScenarioCatalogStore } from './scenario-catalog.js'
import {
  parseTemplateText,
  portableTemplateToRegistryPayload,
  scenarioToWorkspaceTemplate,
  slugifyTemplateId,
} from './scenario-format.js'
import {
  CLOUD_WEB_EDITION_MODE,
  assertCrossTenantAccess,
  assertNoTenantLinkSpecs,
  assertPathWithinTenant,
  createTenantScopeFromSession,
  resolveRequestTenantSession,
} from './tenant-workspace.js'
import { buildWorkspaceGuideSkillMarkdown, syncSpaceSkillsDirectory } from './workspace-skill.js'
import { installWorkspaceManagementTools } from './workspace-tools.js'
import { createRoles } from './roles.js'
import { discoverProviderModels, resolveProviderEndpoint } from './discovery-privacy.js'
import { installSessionHub } from './session-hub-bridge.js'
import { serveHubClient } from './session-hub-client.js'
import { createStudio } from './studio/runtime.js'
import { assertNoResident } from './studio/portable-guard.js'
import { connectOwnerSync } from './hall/owner.js'
import { mainLink } from './hall/link.js'
import { createDoctor, observeSpace, spaceDiagnostics } from './hall/doctor.js'
import { createUpdates } from './hall/updates.js'
import { hallSettings } from './hall/settings.js'
import { serveLayoutPrefs } from './hall/layout-prefs.js'
import { liveRoleCatalog, offlineRoleCatalog } from './hall/role-catalog.js'
import { discoverSkills } from './runtime-skills.js'
import { inspectAbilities, changeAbilities, liveAgent,seedAbilities } from './hall/capabilities.js'
import {createPrivateAssets} from './private-assets.js'
import {createOnlineAssets} from './online-assets.js'

// Not a JSON configuration option. Only the desktop service supplies this value.
export const hallRuntime = Symbol('standalone-hall')
const hallFiles = new Map([['/hall/theme.css','theme.css'],['/hall/roles.mjs','roles.client.js'],
  ['/hall/settings.mjs','settings.client.js'], ['/hall/capabilities.mjs','capabilities.client.js'],
  ['/hall/layout-prefs.mjs','layout-prefs.client.js'],['/hall/private-editor.mjs','private-editor.client.js'],
  ['/hall/online-editor.mjs','online-editor.client.js'],
  ['/hall/doctor.mjs','doctor.client.js'],['/hall/updates.mjs','updates.client.js']])
function hallAsset(req,res,route,space=false) {
  if (req.method !== 'GET' || !hallFiles.has(route) || (space && !['/hall/theme.css','/hall/roles.mjs','/hall/layout-prefs.mjs','/hall/capabilities.mjs','/hall/private-editor.mjs','/hall/online-editor.mjs'].includes(route))) return false
  const bytes = fs.readFileSync(new URL('./hall/'+hallFiles.get(route),import.meta.url))
  res.writeHead(200,{'content-type':(route.endsWith('.css')?'text/css':'text/javascript')+'; charset=utf-8',
    'cache-control':'no-store','x-content-type-options':'nosniff'})
  if(space && route==='/hall/theme.css')res.end(Buffer.concat([bytes,fs.readFileSync(new URL('./hall/online.css',import.meta.url))]))
  else res.end(bytes)
  return true
}
function fromPage(req) {
  const h = req.headers
  return /^application\/json(?:;|$)/i.test(h['content-type'] || '') &&
    (!h['sec-fetch-site'] || h['sec-fetch-site']==='same-origin') &&
    (!h.origin || h.origin===`http${req.socket?.encrypted?'s':''}://${h.host}`)
}

export const name = 'dsh-isolated-workspaces'
export const inject = ['webServer', 'tools']

const MAX_BODY_BYTES = 4 * 1024 * 1024

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('请求体超过 4MB 上限'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(lossless(payload),res[hallRuntime] ? (key,value)=>{
    if (['mcpProxyToken','_internalCookie','launchUrl','stderrTail','doctorLease'].includes(key)) return undefined
    if (typeof value==='string' && ['lastError','error'].includes(key)) return value.replace(/\?token=[^\s]+/gi,'?token=…')
    return value
  } : undefined)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function computeSpaceCookiePrefix(spaceId, tenantScope) {
  const safeSpaceId = String(spaceId || '').replace(/[^a-zA-Z0-9_-]/g, '_')
  const scopeKey = tenantScope?.scopeKey
  return (tenantScope?.enforceRoot || scopeKey) && scopeKey
    ? `__dshws_${createHash('sha256').update(String(scopeKey)).digest('hex').slice(0, 12)}_${safeSpaceId}__`
    : `__dshws_${safeSpaceId}__`
}

function parseCookiePair(rawPair) {
  const str = String(rawPair || '')
  const eqIdx = str.indexOf('=')
  if (eqIdx <= 0) return null
  const name = str.slice(0, eqIdx).trim()
  const value = str.slice(eqIdx + 1).trim()
  return name ? { name, value } : null
}

function extractChildCookies(cookieHeader, cookiePrefix) {
  const childCookies = []
  if (typeof cookieHeader === 'string' && cookiePrefix) {
    for (const part of cookieHeader.split(';')) {
      const trimmed = part.trim()
      if (trimmed.startsWith(cookiePrefix)) {
        childCookies.push(trimmed.slice(cookiePrefix.length))
      }
    }
  }
  return childCookies
}

function rewriteSpaceReferer(referer, prefix, childOrigin) {
  if (typeof referer !== 'string') return undefined
  try {
    const refUrl = new URL(referer)
    const refPath = refUrl.pathname.startsWith(prefix)
      ? (refUrl.pathname.slice(prefix.length) || '/')
      : '/'
    return `${childOrigin}${refPath}${refUrl.search || ''}`
  } catch {
    return undefined
  }
}

function sanitizeHeaderValue(value) {
  return String(value ?? '').replace(/[\r\n]+/g, '').trim()
}

function writeUpgradeHttpError(socket, status, reason) {
  if (!socket || socket.destroyed || socket.writableEnded) return
  const body = String(reason || 'Error').toLowerCase()
  const resp = `HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`
  try {
    socket.end(resp)
  } catch {
    try { socket.destroy() } catch {}
  }
}

/**
 * 拉起系统原生文件夹选择对话框（用于桌面原生桥不可用时的后端兜底，确保主界面/空间内随时可用）。
 * @param {string} [initialDir]
 * @param {string} [title]
 * @returns {Promise<{ ok: true, canceled: boolean, path: string | null }>}
 */
function pickNativeDirectory(initialDir = '', title = '选择工作目录') {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      const safeTitle = String(title || '选择工作目录').replace(/'/g, "''")
      const safeInit = String(initialDir || '').replace(/'/g, "''")
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
        '$owner = New-Object System.Windows.Forms.Form',
        '$owner.TopMost = $true',
        '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
        '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
        `$dlg.Description = '${safeTitle}'`,
        '$dlg.UseDescriptionForTitle = $true',
        '$dlg.ShowNewFolderButton = $true',
        ...(safeInit ? [`if (Test-Path '${safeInit}') { $dlg.SelectedPath = '${safeInit}' }`] : []),
        'if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {',
        '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        '  Write-Output $dlg.SelectedPath',
        '}',
        '$owner.Dispose()',
      ].join('\n')

      const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      let err = ''
      child.stdout.on('data', (c) => { out += c.toString('utf8') })
      child.stderr.on('data', (c) => { err += c.toString('utf8') })
      child.on('error', (e) => reject(e))
      child.on('exit', (code) => {
        const picked = out.trim()
        if (picked) {
          resolve({ ok: true, canceled: false, path: picked })
        } else if (code === 0) {
          resolve({ ok: true, canceled: true, path: null })
        } else {
          reject(new Error(`打开系统目录选择器失败 (code=${code}): ${err.trim()}`))
        }
      })
      return
    }
    resolve({ ok: true, canceled: true, path: null })
  })
}

/**
 * 枚举主界面全部可用模型（修复 0.3.0-rc.1 `LlmRuntime.listProviders()` + `listModels(provider)` 双步调用，
 * 并合并主 profile `cordis.patch.yml` 中 `llm-pi-ai` / `llm-deepseek` 的静态配置模型，绝不返回空表）。
 * @param {object} ctx
 * @param {string} mainHome
 * @param {string | null} installAnchor
 */
async function collectAllAvailableModels(ctx, mainHome, installAnchor, scoped = false) {
  const byKey = new Map()
  const addModel = (provider, id, name, providerName, extra = null) => {
    const p = String(provider || '').trim()
    const m = String(id || '').trim()
    if (!p || !m) return
    const key = `${p}/${m}`
    const prev = byKey.get(key)
    const merged = {
      key,
      provider: p,
      providerName: String(providerName || prev?.providerName || p),
      id: m,
      name: String(name || prev?.name || m),
      ...(prev?.reasoningEfforts ? { reasoningEfforts: prev.reasoningEfforts } : {}),
      ...(prev?.defaultReasoningEffort ? { defaultReasoningEffort: prev.defaultReasoningEffort } : {}),
      ...(prev?.inputModalities ? { inputModalities: prev.inputModalities } : {}),
      ...(prev?.contextWindow ? { contextWindow: prev.contextWindow } : {}),
      ...(extra && typeof extra === 'object' ? extra : {}),
    }
    byKey.set(key, merged)
  }

  // 1. 运行时动态枚举：优先使用 model-guard 保存的未过滤原函数，并调用 resolveModelInfo 提取每个模型支持的思考强度（reasoningEfforts）
  try {
    const llm = ctx?.get?.('llm') ?? ctx?.llm
    if (llm) {
      const listProvsFn = (!scoped && llm.__dshWorkspacesOrigListProviders) || (typeof llm.listProviders === 'function' ? llm.listProviders.bind(llm) : null)
      const listModsFn = (!scoped && llm.__dshWorkspacesOrigListModels) || (typeof llm.listModels === 'function' ? llm.listModels.bind(llm) : null)
      const resolveInfoFn = typeof llm.resolveModelInfo === 'function' ? llm.resolveModelInfo.bind(llm) : null
      let providers = []
      if (listProvsFn) {
        providers = (await listProvsFn()) || []
      }
      if (Array.isArray(providers) && providers.length > 0 && listModsFn) {
        await Promise.all(providers.map(async (prov) => {
          const pid = typeof prov === 'string' ? prov : prov?.id
          const pname = typeof prov === 'string' ? prov : (prov?.name || prov?.id)
          if (!pid) return
          try {
            const list = await listModsFn(pid)
            if (Array.isArray(list)) {
              await Promise.all(list.map(async (item) => {
                const mid = typeof item === 'string' ? item : (item?.id || item?.model || item?.name)
                const mname = typeof item === 'string' ? item : (item?.name || item?.id || item?.model)
                const extra = {}
                if (item && typeof item === 'object' && Array.isArray(item.inputModalities)) {
                  extra.inputModalities = [...item.inputModalities]
                }
                if (resolveInfoFn && mid) {
                  try {
                    const info = await resolveInfoFn(pid, mid)
                    if (info?.reasoning && Array.isArray(info.reasoning.efforts) && info.reasoning.efforts.length > 0) {
                      extra.reasoningEfforts = info.reasoning.efforts.map((e) => ({
                        id: String(e.id ?? e),
                        name: String(e.name || e.id || e),
                        ...(e.description ? { description: String(e.description) } : {}),
                      }))
                      if (info.reasoning.defaultEffort) extra.defaultReasoningEffort = String(info.reasoning.defaultEffort)
                    }
                    if (info?.context?.maxInputTokens || info?.context?.window) {
                      extra.contextWindow = Number(info.context.window || info.context.maxInputTokens)
                    }
                    if (Array.isArray(info?.inputModalities)) {
                      extra.inputModalities = [...info.inputModalities]
                    }
                  } catch {}
                }
                addModel(pid, mid, mname, pname, extra)
              }))
            }
          } catch {
            // 单个 provider 拉取失败（例如离线或未配 key）不影响其他 provider
          }
        }))
      }
    }
  } catch {
    // 忽略
  }

  // 2. 补充静态配置扫描（主 profile cordis.patch.yml 中的 llm-pi-ai 与 llm-deepseek）
  if (!scoped) try {
    const installInfo = resolveDshInstall({ ctx, installAnchor })
    const mainLlm = readMainLlmConfigs(mainHome, installInfo.installAnchor)
    if (mainLlm.piAiProviders && typeof mainLlm.piAiProviders === 'object') {
      for (const [provId, cfg] of Object.entries(mainLlm.piAiProviders)) {
        const provLabel = cfg?.name || provId
        const modelsArr = Array.isArray(cfg?.models) ? cfg.models : []
        for (const m of modelsArr) {
          const mid = typeof m === 'string' ? m : (m?.id || m?.model || m?.name)
          const mname = typeof m === 'string' ? m : (m?.name || m?.id || m?.model)
          addModel(provId, mid, mname, provLabel)
        }
      }
    }
    if (Array.isArray(mainLlm.deepseekModels)) {
      for (const m of mainLlm.deepseekModels) {
        const mid = typeof m === 'string' ? m : (m?.id || m?.model || m?.name)
        const mname = typeof m === 'string' ? m : (m?.name || m?.id || m?.model)
        addModel('deepseek-official', mid, mname, 'DeepSeek')
      }
    }
  } catch {
    // 忽略
  }

  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * 扫描主界面与 ~/.agents/skills 中的全部可用 Skills（用于空间设置 & 创建向导复选框勾选，绝不让用户手填）。
 */
async function collectAllAvailableSkills(ctx, mainHome) {
  const byName = new Map()
  const addSkill = (sName, desc, source) => {
    const clean = String(sName || '').trim()
    if (!clean || byName.has(clean)) return
    byName.set(clean, { name: clean, description: String(desc || ''), source: source || 'runtime' })
  }

  // 扫描磁盘目录：~/.agents/skills 与 mainHome/skills
  const scanDirs = [
    { dir: path.join(os.homedir(), '.agents', 'skills'), label: '~/.agents' },
    ...(mainHome ? [{ dir: path.join(path.resolve(mainHome), 'skills'), label: 'main-home' }] : []),
  ]
  for (const { dir, label } of scanDirs) {
    if (!fs.existsSync(dir)) continue
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isDirectory() && !ent.isSymbolicLink()) continue
        const skillMd = path.join(dir, ent.name, 'SKILL.md')
        if (!fs.existsSync(skillMd)) continue
        let desc = ''
        try {
          const head = fs.readFileSync(skillMd, 'utf8').slice(0, 600)
          const m = head.match(/description:\s*([^\r\n]+)/i)
          if (m) desc = m[1].trim().replace(/^["']|["']$/g, '')
        } catch {}
        addSkill(ent.name, desc, label)
      }
    } catch {}
  }

  return await discoverSkills(ctx,[...byName.values()],{unfiltered:true})
}

// 目录顺序影响上下文，插件清单只比较集合；环境变量不因键顺序不同触发重启。
function reloadStatus(before, after) {
  const reloadReasons = []
  if (before && after) {
    for (const key of ['plugins', 'sharedPluginData']) {
      if (!isDeepStrictEqual([...(before[key] || [])].sort(), [...(after[key] || [])].sort())) reloadReasons.push(key)
    }
    if ((before.experienceMode || 'classic') !== (after.experienceMode || 'classic')) reloadReasons.push('experienceMode')
    if (!isDeepStrictEqual(before.studioDisabled || [],after.studioDisabled || [])) reloadReasons.push('studioDisabled')
    for (const key of ['primaryDir', 'extraDirs', 'env', 'isolationMode', 'isolationOptions']) {
      if (!isDeepStrictEqual(before[key], after[key])) reloadReasons.push(key)
    }
  }
  return { needsReload: reloadReasons.length > 0, reloadReasons }
}

/**
 * 创建空间侧策略与热更新对象。
 * 空间侧允许通过「设置」随时修改白名单并同步写回主注册表 + 空间本地 workspace.json，
 * 工具/模型/Skills/上下文广播 `workspace/changed` 热生效；
 * 插件、目录及环境变量相对启动时仍有差异时，提示重载。
 */
function createSpaceRuntime(ctx, config) {
  const spaceHome = config.spaceHome || ''
  const mainHome = config.mainHome || ''
  const spaceId = config.spaceId || ''
  const localRecordPath = path.join(spaceHome, 'workspace.json')

  const readLatestRecord = () => readJsonSafe(localRecordPath, null)
  const bootRecord = readLatestRecord()
  let syncedPluginSettings=false
  const getReloadStatus=record=>{
    const status=reloadStatus(bootRecord,record)
    if(syncedPluginSettings) {status.needsReload=true;status.reloadReasons.push('pluginSettings')}
    return status
  }
  const sharing=record=>mainHome && spaceHome && record?.isolationMode!=='isolated' && !config.safeMode
    ? inspectPluginSharing({mainHome,spaceHome,sharedPluginData:record?.sharedPluginData||[]}) : {linked:[],blocked:[]}
  if (bootRecord) {
    bootRecord.primaryDir = config.primaryDir ?? bootRecord.primaryDir
    bootRecord.extraDirs = config.extraDirs ?? bootRecord.extraDirs
  }

  function updateSpaceRecord(patch) {
    const issues=[]
    const prev = readLatestRecord() || {}
    let updated
    if (mainHome) {
      const reg = new WorkspaceRegistry({ mainHome })
      updated = reg.update(spaceId, patch)
    } else {
      updated = { ...prev, ...patch, updatedAt: new Date().toISOString() }
      if (patch.models && typeof patch.models === 'object' && !Array.isArray(patch.models)) {
        updated.models = { ...prev.models, ...patch.models }
      }
      writeJsonAtomic(localRecordPath, updated)
    }
    const changes = reloadStatus(prev, updated).reloadReasons
    const sharedChanged = changes.includes('sharedPluginData')
    const modeChanged = changes.includes('isolationMode')
    const isoOptsChanged = changes.includes('isolationOptions')
    const pluginsChanged = changes.includes('plugins') || sharedChanged || modeChanged || isoOptsChanged
    if (mainHome && spaceHome) {
      if(patch.allowedSkills!==undefined||patch.guideSkillExtra!==undefined||pluginsChanged)try { syncSpaceSkillsDirectory({ mainHome, spaceHome, space: updated }) } catch {issues.push('skills')}
      if(patch.allowedGroups!==undefined||pluginsChanged)try { syncSpaceGateCatalog(mainHome, spaceHome, updated) } catch {issues.push('tool catalog')}
      if (updated.isolationMode === 'isolated' && updated.isolationOptions?.physicalCopyAssets !== false && patch.allowedLocalTools !== undefined) {
        try {
          syncSpaceLocalToolsCopies({
            mainHome,
            spaceHome,
            allowedLocalTools: updated.allowedLocalTools || [],
          })
        } catch {issues.push('local tools')}
      }
      if (patch.allowedGroups !== undefined && !config.safeMode && !modeChanged) {
        // 白名单 MCP 增减时立即同步空间连接器自定义 MCP 行（只增减白名单托管项，保留空间独属 MCP）
        try {
          syncWhitelistedMcpRowsToSpace({
            mainHome,
            space: updated,
            installAnchor: config.installAnchor,
            updateManifest: true,
          })
        } catch {issues.push('MCP')}
      }
      if (patch.sharedPluginData !== undefined && !modeChanged && !config.safeMode && updated.isolationMode !== 'isolated') {
        syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData: updated.sharedPluginData || [] })
      }
    }
    if (modeChanged && mainHome) {
      try {
        const reg = new WorkspaceRegistry({ mainHome })
        const mig = migrateSpaceIsolationMode({
          mainHome,
          space: updated,
          fromMode: prev?.isolationMode || 'normal',
          toMode: updated.isolationMode || 'normal',
          allSpaces: reg.list({ includeArchived: true }),
          installAnchor: config.installAnchor,
        })
        if (mig.isolatedPortsChanged && mig.isolatedPorts) {
          updated = reg.update(spaceId, { isolatedPorts: mig.isolatedPorts })
        }
      } catch {issues.push('isolation')}
    } else if (pluginsChanged && mainHome) {
      // 插件白名单、共享数据目录或隔离高级选项变动后立刻预生成最新 profile
      try {
        const reg = new WorkspaceRegistry({ mainHome })
        const gen = generateSpaceProfile({
          space: updated,
          mainHome,
          safeMode: Boolean(config.safeMode),
          mcpProxyUrl: updated.isolationMode === 'isolated' ? '' : (config.mcpProxyUrl || ''),
          mcpProxyToken: config.mcpProxyToken || '',
          installAnchor: config.installAnchor,
          createSnapshot: true,
          allSpaces: reg.list({ includeArchived: true }),
        })
        if (gen.isolatedPortsChanged && gen.isolatedPorts) {
          updated = reg.update(spaceId, { isolatedPorts: gen.isolatedPorts })
        }
      } catch {issues.push('profile')}
    }
    try {
      ctx?.emit?.('workspace/changed', { spaceId, record: updated, pluginsChanged })
    } catch {
      // 忽略
    }
    if(issues.length){syncedPluginSettings=true;throw Error('配置已保存，以下步骤未完成 / Saved, but incomplete: '+issues.join(', '))}
    return { record: updated, pluginsChanged, sharing:sharing(updated), ...getReloadStatus(updated) }
  }

  return {
    isSpaceMode: true,
    installAnchor: config.installAnchor,
    // Enabling requires an intentional reload. Disabling immediately stops new requests.
    isStudio: key => {
      if (config.safeMode || bootRecord?.experienceMode !== 'studio' || bootRecord.studioDisabled?.includes(key)) return false
      const current = readLatestRecord()
      return current?.experienceMode === 'studio' && !current.studioDisabled?.includes(key)
    },
    spaceId,
    spaceName: config.spaceName || '',
    mainHome,
    spaceHome,
    primaryDir: config.primaryDir || '',
    extraDirs: Array.isArray(config.extraDirs) ? config.extraDirs : [],
    safeMode: Boolean(config.safeMode),
    mcpProxyUrl: config.mcpProxyUrl || '',
    getSpaceRecord: readLatestRecord,
    getReloadStatus, sharing,
    markPluginSettingsChanged() { syncedPluginSettings=true },
    updateSpaceRecord,
    allowedGroupsOf() {
      const rec = readLatestRecord()
      return Array.isArray(rec?.allowedGroups) ? rec.allowedGroups : null
    },
    allowedModelsOf() {
      const rec = readLatestRecord()
      return Array.isArray(rec?.models?.allowed) ? rec.models.allowed : null
    },
    allowedSkillsOf() {
      const rec = readLatestRecord()
      return Array.isArray(rec?.allowedSkills) ? rec.allowedSkills : null
    },
    ledgerConfigOf() {
      const rec = readLatestRecord()
      return rec?.ledger || { mode: 'shared-primary', customMemoryRoot: null, protocol: 'v3' }
    },
  }
}

export function apply(ctx, config = {}) {
  const disposers = []
  const failures = []
  const attempt = (label, fn) => {
    try {
      const off = fn()
      if (typeof off === 'function') disposers.push(off)
      return off
    } catch (err) {
      failures.push({ label, message: String(err?.message || err) })
      ctx.logger?.warn?.('[%s] %s 失败: %s', name, label, err?.message || err)
      return null
    }
  }

  const isSpaceMode = config?.mode === 'space'

  if (isSpaceMode) {
    // ── 空间 Host 隔离运行模式 ──────────────────────────────────────────
    // A managed web Host owns its loopback endpoint. Never fall back to a
    // previous manager's port in the on-disk profile after a reconnect.
    const relay = process.env.DSH_HALL_RELAY === '1'
    if (relay) {
      const url = process.env.DSH_WORKSPACES_BRIDGE_URL || ''
      const valid = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/dsh-isolated-workspaces\/mcp-proxy$/.test(url)
      config = {...config,mcpProxyUrl:valid ? url : '',mcpProxyToken:process.env.DSH_WORKSPACES_BRIDGE_TOKEN || ''}
    }
    const policy = createSpaceRuntime(ctx, config)
    const features=()=>policyOf(policy.getSpaceRecord()).features
    let roles = null, sessionHub = null, studio = null
    attempt('会话中枢（空间级）', () => {
      sessionHub = installSessionHub({ ctx, spaceHome: policy.spaceHome, safeMode: policy.safeMode, selection:features().hub })
      return () => sessionHub.dispose()
    })
    const hubInfo = () => ({ sessionHubMode: sessionHub?.mode || 'error', sessionHubStatus: sessionHub?.status || 'error' })
    const bootRecordNow = policy.getSpaceRecord()
    const isIsolatedSpace = (config?.isolationMode || bootRecordNow?.isolationMode) === 'isolated'
    const controlPlaneScope = (config?.controlPlaneScope || bootRecordNow?.isolationOptions?.controlPlaneScope) === 'minimal' ? 'minimal' : 'full'
    attempt('注册 workspacePolicy 服务', () => {
      ctx.provide('workspacePolicy', policy)
    })

    // 1. 共享 MCP 代理客户端（隔离模式彻底跳过，保证零共享业务 MCP 进程，Q2/Q5）
    //    若 cordis.patch.yml 中 mcpProxyUrl 意外为空，自动回退读取主 Host 注入的环境变量 DSH_WORKSPACES_BRIDGE_URL
    const effectiveProxyUrl = isIsolatedSpace
      ? ''
      : (relay ? config.mcpProxyUrl : config.mcpProxyUrl || process.env.DSH_WORKSPACES_BRIDGE_URL || '')
    const effectiveProxyToken = config.mcpProxyToken || process.env.DSH_WORKSPACES_BRIDGE_TOKEN || ''
    let mcpClient = null
    const connectorNotices=[]
    if (!isIsolatedSpace) {
      attempt('启动共享 MCP 代理客户端', () => {
        mcpClient = createMcpProxyClient({
          ctx,
          spaceId: policy.spaceId,
          primaryDir: policy.primaryDir,
          extraDirs: policy.extraDirs,
          proxyUrl: effectiveProxyUrl,
          proxyToken: effectiveProxyToken,
          onConnectorEvent({type,server,code}) {
            connectorNotices.unshift({type,server,code,at:Date.now(),message:`MCP ${server}: ${type}`})
            if(connectorNotices.length>20)connectorNotices.pop()
            ctx.emit?.('workspace/connector-change',{type,server,code})
          },
          getSpaceRecord: policy.getSpaceRecord,
        })
        mcpClient.start()
        return () => mcpClient.dispose()
      })
    }

    // 1.5 将本空间绑定的主目录与所有附加目录自动同步进空间原生 workspaceRegistry，
    //     让左侧栏工作区列表直接呈现本空间选定的目录集合（且用户仍可在空间内继续添加其它目录）
    attempt('同步空间多目录到原生工作区列表', () => {
      const syncDirsToWorkspaceRegistry = (wsReg) => {
        if (!wsReg || typeof wsReg.create !== 'function') return
        const dirs = [policy.primaryDir, ...(policy.extraDirs || [])].filter(Boolean)
        for (let i = 0; i < dirs.length; i++) {
          const d = dirs[i]
          try {
            if (!fs.existsSync(d)) continue
            const base = path.basename(d) || d
            const title = i === 0 ? `${base} (主目录)` : base
            void Promise.resolve(wsReg.create(d, title)).catch(() => {})
          } catch {}
        }
      }
      const existingWsReg = ctx.get?.('workspaceRegistry')
      if (existingWsReg) {
        syncDirsToWorkspaceRegistry(existingWsReg)
      } else if (typeof ctx.inject === 'function') {
        ctx.inject(['workspaceRegistry'], (scoped) => syncDirsToWorkspaceRegistry(scoped.workspaceRegistry))
      }
    })

    // 2. 工具三层门控双轨融合（L2 天花板 + 外置优先/内置兜底 L3 + step/end 安全重装）
    let toolGate = null
    attempt('安装工具三层门控桥接', () => {
      toolGate = installToolGateBridge({
        selection:features().gate,
        ctx,
        mainHome: policy.mainHome,
        spaceHome: policy.spaceHome,
        getSpaceRecord: policy.getSpaceRecord,
        getMcpCatalog: () => mcpClient?.getCatalog?.(),
        getFallbackConfiguredMcps: () => (!isIsolatedSpace && policy.mainHome ? collectMainConfiguredMcpServers(policy.mainHome, config?.installAnchor) : []),
      })
      return () => toolGate.dispose()
    })

    // 3. 模型白名单 6 层防线（listModels 过滤 + 中途踢出自动回退 + llm/stream 兜底拦截）
    let modelGuard = null
    attempt('安装模型白名单全链路防线', () => {
      modelGuard = installModelGuard({
        ctx,
        getSpaceRecord: policy.getSpaceRecord,
        getRolePolicy: sid => roles?.getRolePolicy(sid) ?? null,
      })
      return () => modelGuard.dispose()
    })

    // 3.5 官方「设置 → 模型」新增/编辑/删除提供商双向热同步：
    //     在空间官方设置中新创建的提供商（如硅基流动等）立即自动归入本空间专属提供商并勾选进白名单，
    //     无需重载或再去「空间设置」手工勾选；删除时同步清理，重载绝不覆盖丢失。
    let officialModelSyncTimer = null
    let syncingOfficialModels = false
    function syncOfficialSpaceModelsNow(reason = 'event') {
      if (syncingOfficialModels || !policy.mainHome || !policy.spaceHome || config?.safeMode) return false
      syncingOfficialModels = true
      try {
        const rec = policy.getSpaceRecord()
        if (!rec) return false
        const res = computeSyncedOfficialSpaceModels({
          mainHome: policy.mainHome,
          spaceHome: policy.spaceHome,
          space: rec,
          installAnchor: config?.installAnchor,
        })
        if (!res.changed) return false
        policy.updateSpaceRecord({ models: res.nextModels })
        ctx.logger?.info?.(
          '[%s] 自动同步空间官方设置模型提供商 (%s): added=%j updated=%j removed=%j autoWhitelisted=%d',
          name,
          reason,
          res.addedProviders,
          res.updatedProviders,
          res.removedProviders,
          res.addedModelKeys.length,
        )
        // 通知前端模型选择器与官方设置模型列表立刻刷新（处于 syncingOfficialModels 守卫内，绝不递归）
        try {
          const llmSvc = ctx.get?.('llm') || ctx.llm
          if (llmSvc && typeof llmSvc.emitAdaptersUpdated === 'function') {
            llmSvc.emitAdaptersUpdated()
          }
        } catch {}
        return true
      } catch (err) {
        ctx.logger?.warn?.('[%s] 同步官方设置模型提供商异常: %s', name, err?.message || err)
        return false
      } finally {
        syncingOfficialModels = false
      }
    }
    function scheduleOfficialModelSync(reason) {
      if (syncingOfficialModels) return
      // 先立即同步一次（防与 listModels 竞态），再 120ms 后复核一次（兼容 settings 异步落盘尾差）
      syncOfficialSpaceModelsNow(reason)
      if (officialModelSyncTimer) clearTimeout(officialModelSyncTimer)
      officialModelSyncTimer = setTimeout(() => {
        officialModelSyncTimer = null
        syncOfficialSpaceModelsNow(`${reason}:settled`)
      }, 120)
      if (typeof officialModelSyncTimer.unref === 'function') officialModelSyncTimer.unref()
    }
    attempt('挂载官方设置模型提供商自动同步钩子', () => {
      syncOfficialSpaceModelsNow('boot')
      const offs = []
      if (typeof ctx.on === 'function') {
        const off1 = ctx.on('llm/adapters-updated', () => scheduleOfficialModelSync('llm/adapters-updated'))
        const off2 = ctx.on('loader/volatile-update', () => scheduleOfficialModelSync('loader/volatile-update'))
        if (typeof off1 === 'function') offs.push(off1)
        if (typeof off2 === 'function') offs.push(off2)
      }
      return () => {
        if (officialModelSyncTimer) { clearTimeout(officialModelSyncTimer); officialModelSyncTimer = null }
        for (const off of offs) { try { off() } catch {} }
      }
    })

    // 4. Skills 白名单热过滤（含永久必载技能 dsh-workspace-guide 与空间技能目录热同步）
    let skillsGuard = null
    attempt('安装 Skills 白名单热过滤', () => {
      skillsGuard = installSkillsGuard({
        ctx,
        safeMode:policy.safeMode,
        mainHome: policy.mainHome,
        spaceHome: policy.spaceHome,
        getSpaceRecord: policy.getSpaceRecord,
      })
      return () => skillsGuard.dispose()
    })

    // 5. 两层可编辑上下文注入引擎（常驻身份简报 + 空间必注层 + 单对话层 + 附加目录 AGENTS.md 自动合并）
    let contextEngine = null
    attempt('安装两层上下文注入引擎', () => {
      contextEngine = installContextEngine({
        getFeatures:features,
        ctx,
        getRolePrompt: (sid,terms) => roles?.prompt(sid,terms) || '',
        getKnowledge: policy.isStudio() ? () => studio?.module('knowledge') : undefined,
        spaceHome: policy.spaceHome,
        primaryDir: policy.primaryDir,
        extraDirs: policy.extraDirs,
        safeMode: policy.safeMode,
        getSpaceRecord: policy.getSpaceRecord,
        updateSpaceRecord: policy.updateSpaceRecord,
      })
      return () => contextEngine.dispose()
    })

    // 5.5 轻量 JS 工具动态热加载器（Q75/Q76：零重启按空间白名单注册到 ctx.tools）
    let localToolsLoader = null
    attempt('安装空间轻量 JS 工具加载器', () => {
      if (!policy.mainHome || policy.safeMode) return null
      localToolsLoader = installLocalToolsLoader({
        ctx,
        mainHome: policy.mainHome,
        mode: 'space',
        getToolsDir: () => {
          const rec = policy.getSpaceRecord()
          if (rec?.isolationMode === 'isolated' && rec?.isolationOptions?.physicalCopyAssets !== false && policy.spaceHome) {
            return resolveSpaceLocalToolsDir(policy.spaceHome)
          }
          return null
        },
        getEnabledNames: () => policy.getSpaceRecord()?.allowedLocalTools || [],
        getRuntimeEnv: () => {
          const rec = policy.getSpaceRecord()
          return {
            spaceId: policy.spaceId,
            spaceName: rec?.name || policy.spaceName,
            primaryDir: rec?.primaryDir || policy.primaryDir,
            extraDirs: rec?.extraDirs || policy.extraDirs,
          }
        },
      })
      return () => localToolsLoader.dispose()
    })

    const assetEnv={ctx,policy,config,skillsGuard,toolGate,localToolsLoader,mcpClient,privateLoader:null,getRoles:()=>roles}
    const privateAssets=createPrivateAssets(assetEnv)
    const onlineAssets=createOnlineAssets(assetEnv)
    let assetsClosed=false
    disposers.push(()=>{assetsClosed=true;onlineAssets.dispose();privateAssets.dispose();assetEnv.privateLoader?.dispose?.()})
    if(!policy.safeMode && policy.mainHome && policy.spaceHome) {
      assetEnv.ready=import('./private-tool.js').then(({installPrivateLoader})=>{
        if(assetsClosed)return
        assetEnv.privateLoader=installPrivateLoader(assetEnv)
        return assetEnv.privateLoader.sync()
      }).catch(()=>{if(!assetsClosed)failures.push({label:'Private tools',message:'Space tool loader unavailable'})})
    }

    // 5.6 空间内请求主 Host 重载当前空间的通用辅助函数
    async function requestSpaceReloadFromMain() {
      if (!config.mcpProxyUrl || !config.mcpProxyToken) {
        return { ok: false, error: '当前空间未连接主 Host 控制通道，请通过左侧栏「工作空间」菜单重载。' }
      }
      const r = await fetch(`${config.mcpProxyUrl}/reload-self`, {
        method: 'POST',redirect:'error',signal:AbortSignal.timeout(8000),
        headers: {
          'content-type': 'application/json',
          'x-workspace-id': policy.spaceId,
          'x-workspace-token': config.mcpProxyToken,
        },
        body: '{}',
      })
      return r.json().catch(() => ({ ok: r.ok }))
    }

    // 5.7 注册空间管理工具，包括在线扩展（仅当前档案）
    const spaceSecretVault = createSecretVault()
    disposers.push(() => spaceSecretVault.dispose())
    let peerClient = null
    if (process.env.DSH_HALL_TOKEN && !policy.safeMode && controlPlaneScope === 'full') attempt('注册对等空间管理工具',()=>{
      peerClient=installPeerClient({ctx,policy,getRoles:()=>roles})
      return ()=>peerClient.dispose()
    })
    attempt('注册工作空间管理常驻工具', () => {
      const reg = installWorkspaceManagementTools({
        ctx,
        peerClient,
        getRoles: () => roles,
        getStudio: () => studio,
        hubInfo,
        policy,
        config,
        mcpClient,
        toolGate,
        skillsGuard,
        contextEngine,
        localToolsLoader,
        privateAssets,
        onlineAssets,
        secretVault: spaceSecretVault,
        collectModels: () => collectAllAvailableModels(ctx, policy.mainHome, config?.installAnchor),
        collectSkills: () => collectAllAvailableSkills(ctx, policy.mainHome),
        requestSpaceReload: requestSpaceReloadFromMain,
      })
      return () => reg.dispose()
    })

    // 6. 项目台账双轨融合（外置优先、内置兜底 + 第 0 判据锁死空间根）
    let ledgerBridgeState = { mode: 'loading', vendorVersion: null }
    let ledgerDisposer = null
    attempt('挂载项目台账双轨融合', () => {
      let disposed=false
      void mountSpaceLedgerBridge({
        selection:features().ledger,
        ctx, spaceHome:policy.spaceHome,safeMode:policy.safeMode,
        getSpaceRecord: policy.getSpaceRecord,
      }).then((res) => {
        if(disposed) return res.dispose?.()
        ledgerBridgeState = { mode: res.mode, vendorVersion: res.vendorVersion }
        ledgerDisposer = res.dispose
      }).catch((err) => {
        failures.push({ label: '挂载项目台账双轨融合', message: String(err?.message || err) })
      })
      return () => {
        disposed=true
        if (typeof ledgerDisposer === 'function') ledgerDisposer()
      }
    })

    // 6.5 内置 Agent 预设（对话模式）切换与详情桥接（外置 dsh-agent-preset-swap 优先、内置兜底）
    let presetSwap = null
    attempt('挂载内置预设切换桥接', () => {
      presetSwap = installPresetSwapBridge({
        selection:features().preset,
        ctx,
        spaceHome: policy.spaceHome,
        getSpaceRecord: policy.getSpaceRecord,
        persistDefaultPreset: (presetId) => {
          if (!policy.mainHome) throw new Error('缺少 mainHome，无法持久化默认模式')
          return patchSpaceAppSetting({
            mainHome: policy.mainHome,
            spaceId: policy.spaceId,
            settingId: 'agent-preset-registry',
            config: { selectedDefault: presetId },
            installAnchor: config?.installAnchor,
          })
        },
      })
      return () => presetSwap?.dispose?.()
    })

    roles = createRoles({ mainHome: policy.mainHome, policy, ctx, presets: presetSwap, toolGate, skillsGuard, hub: sessionHub, modelGuard })
    disposers.push(() => roles.dispose?.())
    attempt('空间事实记录',()=>observeSpace({ctx,policy,spaceHome:policy.spaceHome,mcpClient,failures}))
    studio = createStudio({ ctx, policy, spaceId:policy.spaceId, spaceHome:policy.spaceHome, mainHome:policy.mainHome,
      getSpaceRecord:policy.getSpaceRecord, contextEngine, toolGate, presets:presetSwap, roles, skillsGuard, modelGuard,
      mcpClient, hub:sessionHub, installAnchor:config.installAnchor,
      restorePresets:Boolean(policy.spaceHome && fs.existsSync(path.join(policy.spaceHome,'studio/presets/library.json'))) })
    disposers.push(() => studio.dispose())
    if (policy.isStudio()) {
      let previous = policy.isStudio('presets')
      const onModeChange = () => {
        const active = policy.isStudio('presets')
        if (active === previous) return
        previous = active
        void studio.syncMode().catch(() => ctx.logger?.warn?.('切换预设状态失败，请重载空间'))
      }
      const file = path.join(policy.spaceHome,'workspace.json')
      fs.watchFile(file,{persistent:false,interval:1200},onModeChange)
      disposers.push(() => fs.unwatchFile(file,onModeChange))
    }
    let consumer
    if(isIsolatedSpace&&!policy.safeMode&&policy.mainHome)attempt('隔离实例显式接入公共资源',()=>{
      consumer=installSharedConsumer({ctx,policy,registry:new WorkspaceRegistry({mainHome:policy.mainHome}),mainHome:policy.mainHome,spaceHome:policy.spaceHome,spaceId:policy.spaceId,installAnchor:config.installAnchor})
      return ()=>consumer.dispose()
    })
    const serveInstance=instanceRoutes({ctx,policy,consumer,contextEngine,mcpClient,mainHome:policy.mainHome,installAnchor:config.installAnchor},{readJsonBody,sendJson,fromPage})
    // 7. 暴露空间内 HTTP 路由（探针、设置热更新、三态工具门控、两层上下文管理、台账概览与初始化）
    attempt('注册空间 HTTP 路由', () => ctx.webServer.register({
      kind: 'prefix',
      auth: 'required',
      path: `/${name}`,
      handler: async (req, res) => {
        const url = new URL(req.url || '/', 'http://localhost')
        const route = url.pathname.slice(`/${name}`.length) || '/'
        try {
          if (hallAsset(req,res,route,true)) return
          if(await serveInstance(req,res,url,route))return
          if(route.startsWith('/context/')&&req.method==='POST'&&!features().context)return sendJson(res,403,{ok:false,error:'上下文只读 / Context is read only'})
          if(route==='/online-assets' && req.method==='POST'){
            if(!fromPage(req)||!req.headers.origin||req.headers['sec-fetch-site']!=='same-origin')
              return sendJson(res,403,{ok:false,error:'Same-origin JSON required'})
            const body=await readJsonBody(req)
            if(!['search','list','versions','updates','preview'].includes(body?.action)&&body?.confirmed!==true)
              return sendJson(res,403,{ok:false,error:'请在空间设置中确认 / Confirm in Workspace Settings'})
            if(body?.action==='receipt')return sendJson(res,400,{ok:false,error:'Unsupported action'})
            try{return sendJson(res,200,await onlineAssets(body))}
            catch(e){return sendJson(res,400,{ok:false,error:e?.code?'请核对空间状态 / Check workspace state':String(e.message).slice(0,420)})}
          }
          if(route==='/private-assets' && req.method==='POST'){
            if(!fromPage(req))return sendJson(res,403,{ok:false,error:'Same-origin JSON required'})
            const body=await readJsonBody(req)
            if(body?.action!=='list' && (!req.headers.origin || req.headers['sec-fetch-site']!=='same-origin' || body?.confirmed!==true))
              return sendJson(res,403,{ok:false,error:'请在空间设置中确认 / Confirm in Workspace Settings'})
            try {return sendJson(res,200,await privateAssets(body))}
            catch(e){return sendJson(res,400,{ok:false,error:e?.code?'无法更新，请检查目录与文件状态 / Check workspace files and try again':String(e.message).slice(0,400)})}
          }
          if (route === '/hall/capabilities' && req.method === 'POST') {
            if (!fromPage(req)) return sendJson(res,403,{ok:false,error:'Same-origin JSON required'})
            const body = await readJsonBody(req)
            const env = {ctx,policy,toolGate,sessionId:String(body.sessionId||'')}
            if (body.action==='inspect') return sendJson(res,200,await inspectAbilities(env))
            if (policy.safeMode || !policy.mainHome) return sendJson(res,403,{ok:false,error:'Read only / 只读'})
            assertNoResident(policy.mainHome,policy.spaceId)
            const result = await changeAbilities(env,body)
            return sendJson(res,result.ok?200:409,result)
          }
          if (route === '/hall/layout-prefs') return await serveLayoutPrefs({req,res,spaceHome:policy.spaceHome,readJsonBody,sendJson})
          if (route === '/hall/role-catalog' && req.method === 'GET') {
            const models = await collectAllAvailableModels(ctx,null,null,true)
            return sendJson(res,200,await liveRoleCatalog({ctx,models,policy,skillsGuard}))
          }
          if (route.startsWith('/studio/')) return await studio.serve(req,res,route,readJsonBody,sendJson)
          if (route.startsWith('/internal/delegate/')) {
            if (isIsolatedSpace && controlPlaneScope === 'minimal') {
              return sendJson(res, 403, { ok: false, error: '当前隔离空间已启用精简控制面（已关闭跨空间委托）' })
            }
            const hdrToken = String(req.headers?.['x-workspace-token'] || '')
            if (['/internal/delegate/peer-check','/internal/delegate/peer-asset'].includes(route)) {
              const record=policy.getSpaceRecord()
              if (req.method!=='POST' || policy.safeMode || !record || record.archived || controlPlaneScope!=='full' || record.isolationOptions?.controlPlaneScope==='minimal' ||
                  !verifyInternalDelegateToken(process.env.DSH_HALL_TOKEN || process.env.DSH_WORKSPACES_DOCTOR_TOKEN || config?.mcpProxyToken,hdrToken)) return sendJson(res,403,{ok:false})
              const input=await readJsonBody(req)
              if (route.endsWith('/peer-check')) return sendJson(res,200,{ok:true,valid:peerClient?.check(input)===true})
              if (input.dir || input.replace || input.deleteFromMain) return sendJson(res,400,{ok:false})
              try { return sendJson(res,200,await privateAssets(input)) }
              catch { return sendJson(res,409,{ok:false,error:'目标空间扩展操作未完成，请检查清单与参数 / Check target inventory and parameters'}) }
            }
            if (!verifyInternalDelegateToken(process.env.DSH_WORKSPACES_DOCTOR_TOKEN || config?.mcpProxyToken, hdrToken)) {
              return sendJson(res, 403, { ok: false, error: '无效的内部委托令牌' })
            }
            const body = req.method === 'POST' ? await readJsonBody(req) : {}
            if (route === '/internal/delegate/diagnostics' && req.method === 'POST') {
              return sendJson(res,200,await spaceDiagnostics({ctx,policy,mcpClient,toolGate,body,failures}))
            }
            if (route === '/internal/delegate/studio' && req.method === 'POST') {
              const result = await studio.dispatch(body.studioModule,body.studioArgs,{source:'ai',sessionId:body.sessionId})
              return sendJson(res,result.ok === false ? 400 : 200,result)
            }
            if (route === '/internal/delegate/roles' && req.method === 'POST') return sendJson(res, 200, await roles.dispatch(body))
            const delRes = await handleSpaceDelegateRoute({
              route,
              method: req.method,
              body,
              ctx,
              policy,
              contextEngine,
              toolGate,
              mcpClient,
              presetSwap,
              roles,
            })
            return sendJson(res, delRes.status || 200, delRes.body || { ok: true })
          }
          if (route === '/roles' && req.method === 'POST') return sendJson(res, 200, await roles.dispatch(await readJsonBody(req)))
          if (route === '/session-hub.mjs' && req.method === 'GET' && sessionHub?.mode === 'builtin') return serveHubClient(res)
          if (route === '/health' && req.method === 'GET') {
            return sendJson(res, 200, {
              ok: true,
              mode: 'space',
              ...hubInfo(),
              studio: studio.status(),
              spaceId: policy.spaceId,
              mcpProxy: mcpClient?.getConnectionState?.() || null,
              failures,
            })
          }
          if (route === '/space-info' && req.method === 'GET') {
            const credSvc = ctx.get?.('credentials')
            const sandboxSvc = ctx.get?.('sandbox')
            const credCheck = credSvc && typeof credSvc.describe === 'function'
              ? await credSvc.describe('DEEPSEEK_API_KEY').catch(() => null)
              : null
            const sandboxDesc = sandboxSvc && typeof sandboxSvc.describe === 'function'
              ? await sandboxSvc.describe().catch(() => null)
              : null
            const record = policy.getSpaceRecord()
            const credSummary = typeof credSvc?.getSummary === 'function' ? credSvc.getSummary() : null
            const exclusivePlugins = policy.mainHome ? readSpaceExclusivePlugins({ mainHome: policy.mainHome, spaceId: policy.spaceId }) : []
            const directMcpServers = policy.mainHome ? readSpaceDirectMcpServers({ mainHome: policy.mainHome, spaceId: policy.spaceId, installAnchor: config?.installAnchor }) : {}
            const scheduledTasks = policy.mainHome ? readSpaceScheduledTasks(policy.mainHome, policy.spaceId) : []
            return sendJson(res, 200, {
              ok: true,
              mode: 'space',
              spaceId: policy.spaceId,
              spaceName: record?.name ?? policy.spaceName,
              primaryDir: record?.primaryDir ?? policy.primaryDir,
              extraDirs: record?.extraDirs ?? policy.extraDirs,
              ...policy.getReloadStatus(record),
              sharing:policy.sharing(record),
              studio: studio.status(),
              safeMode: policy.safeMode,
              mcpProxy: mcpClient?.getConnectionState?.() || null,
              mcpRegisteredTools: mcpClient?.getRegisteredToolNames?.() || [],
              exclusivePlugins,
              directMcpServers: Object.keys(directMcpServers),
              scheduledTasks,
              services: {
                ...hubInfo(),
                credentialsConfigured: Boolean(credCheck?.configured),
                credentialsWritable: credCheck?.writable ?? null,
                credentialsMainReadOnly: credSummary ? credSummary.mainReadOnly : true,
                credentialsSummary: credSummary,
                sandboxRunner: sandboxDesc?.runner || null,
                toolGateMode: toolGate?.engineMode || (toolGate?.externalGateDetected ? 'external-overlay' : 'builtin-l2-l3'),
                presetSwapMode: presetSwap?.engineMode || 'builtin-fallback',
                externalPresetSwapDetected: Boolean(presetSwap?.externalSwapDetected || ['builtin','external'].includes(sessionHub?.mode)),
                ledgerMode: ledgerBridgeState.mode,
                ledgerVendorVersion: ledgerBridgeState.vendorVersion,
              },
              notices: modelGuard?.getFallbackNotices?.() || [],
              connectorNotices,
              instancePolicy:policyOf(record),
              record,
            })
          }
          if (route === '/activity' && req.method === 'GET') {
            // 供主 Host 关闭空间前检测实时活跃对话、后台 Jobs 与定时任务（Q11）
            const { activeTurns, activeJobs } = await collectHostActivity(ctx)
            const scheduledTasks = policy.mainHome ? readSpaceScheduledTasks(policy.mainHome, policy.spaceId) : []
            return sendJson(res, 200, {
              ok: true,
              busy: activeTurns > 0 || activeJobs.length > 0,
              activeTurns,
              activeJobs,
              scheduledTasks,
            })
          }
          if (route === '/direct-mcp' && req.method === 'GET') {
            const servers = policy.mainHome
              ? readSpaceDirectMcpServers({ mainHome: policy.mainHome, spaceId: policy.spaceId, installAnchor: config?.installAnchor })
              : {}
            return sendJson(res, 200, { ok: true, servers:Object.fromEntries(Object.keys(servers).map(s=>[s,{direct:true}])) })
          }
          if (route === '/direct-mcp/add' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if(assetEnv.assetWriting||(await assetEnv.onlineNames('mcp')).includes(body.serverName))return sendJson(res,409,{ok:false,error:'请检查在线扩展清单 / Check online extensions'})
            if (!policy.mainHome) return sendJson(res, 400, { ok: false, error: '缺少主目录路径' })
            const added = addDirectMcpToSpace({
              mainHome: policy.mainHome,
              spaceId: policy.spaceId,
              serverName: body.serverName,
              serverConfig: body.serverConfig,
              installAnchor: config?.installAnchor,
            })
            return sendJson(res, 200, { ...added, needsReload: true })
          }
          if (route === '/direct-mcp/remove' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if(assetEnv.assetWriting||(await assetEnv.onlineNames('mcp')).includes(body.serverName))return sendJson(res,409,{ok:false,error:'请检查在线扩展清单 / Check online extensions'})
            if (!policy.mainHome) return sendJson(res, 400, { ok: false, error: '缺少主目录路径' })
            const removed = removeDirectMcpFromSpace({
              mainHome: policy.mainHome,
              spaceId: policy.spaceId,
              serverName: body.serverName,
              installAnchor: config?.installAnchor,
            })
            return sendJson(res, 200, { ...removed, needsReload: true })
          }
          if (route === '/space-providers' && req.method === 'GET') {
            syncOfficialSpaceModelsNow('space-providers:get')
            const rec = policy.getSpaceRecord()
            const list = Array.isArray(rec?.models?.customProviders) ? rec.models.customProviders : []
            const keyStatuses = policy.mainHome
              ? getSpaceProviderKeyStatuses({
                  mainHome: policy.mainHome,
                  spaceId: policy.spaceId,
                  keyNames: list.map((p) => p.apiKeyEnv).filter(Boolean),
                  installAnchor: config?.installAnchor,
                })
              : {}
            return sendJson(res, 200, {
              ok: true,
              providers: list.map((p) => ({ ...p, hasApiKey: Boolean(keyStatuses[p.apiKeyEnv]) })),
            })
          }
          if (route === '/space-providers/discover' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const providerId=String(body.provider||body.providerId||'').trim()
            let apiKey=typeof body.apiKey==='string'?body.apiKey.trim():''
            const endpoint=resolveProviderEndpoint({providers:policy.getSpaceRecord()?.models?.customProviders,providerId,
              baseURL:String(body.baseURL||body.baseUrl||'').trim(),api:body.api,hasNewKey:!!apiKey})
            if(endpoint.reuseKey) apiKey=(await ctx.get?.('credentials')?.resolve?.(endpoint.apiKeyEnv))?.value || ''
            try {return sendJson(res,200,await discoverProviderModels({...endpoint,apiKey}))}
            catch(err){return sendJson(res,400,{ok:false,error:err.message})}
          }
          if (route === '/space-providers/save' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if (!policy.mainHome) return sendJson(res, 400, { ok: false, error: '缺少主目录路径' })
            const provIn = body?.provider || {}
            const provId = String(provIn.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
            const baseURL = String(provIn.baseURL || provIn.baseUrl || '').trim()
            if (!provId) return sendJson(res, 400, { ok: false, error: 'Provider ID 不能为空' })
            if (!baseURL) return sendJson(res, 400, { ok: false, error: 'API Base URL 不能为空' })
            const {apiKeyEnv,api}=resolveProviderEndpoint({providerId:provId,baseURL,api:provIn.api,
              providers:policy.getSpaceRecord()?.models?.customProviders,hasNewKey:typeof body.apiKey==='string'&&!!body.apiKey.trim(),save:true})
            if (typeof body.apiKey === 'string' && body.apiKey.trim().length > 0) {
              await setSpaceProviderApiKey({
                mainHome: policy.mainHome,
                spaceId: policy.spaceId,
                apiKeyEnv,
                apiKey: body.apiKey.trim(),
                installAnchor: config?.installAnchor,
              })
            }
            const rec = policy.getSpaceRecord()
            const prevList = Array.isArray(rec?.models?.customProviders) ? rec.models.customProviders : []
            const modelsArr = Array.isArray(provIn.models) ? provIn.models : []
            const nextProv = {
              id: provId,
              displayName: String(provIn.displayName || provIn.name || provId).trim(),
              api,
              baseURL,
              apiKeyEnv,
              models: modelsArr,
            }
            const nextList = prevList.filter((p) => p.id !== provId).concat([nextProv])
            const prevCustomIds = Array.isArray(rec?.models?.spaceCustomProviders) ? rec.models.spaceCustomProviders : []
            const nextCustomIds = [...new Set([...prevCustomIds, provId])]
            // 默认自动把该专属提供商的所有模型勾选加入空间白名单（若白名单非空）
            const prevAllowed = Array.isArray(rec?.models?.allowed) ? [...rec.models.allowed] : []
            const nextAllowed = [...prevAllowed]
            if (nextAllowed.length > 0 && body.autoWhitelist !== false) {
              for (const m of modelsArr) {
                const mid = String(m?.id || '').trim()
                if (!mid) continue
                const key = `${provId}/${mid}`
                if (!nextAllowed.includes(key)) nextAllowed.push(key)
              }
            }
            const saved = policy.updateSpaceRecord({
              models: {
                ...(rec?.models || {}),
                allowed: nextAllowed,
                customProviders: nextList,
                spaceCustomProviders: nextCustomIds,
              },
            })
            generateSpaceProfile({
              space: saved.record,
              mainHome: policy.mainHome,
              safeMode: Boolean(config.safeMode),
              mcpProxyUrl: effectiveProxyUrl,
              mcpProxyToken: effectiveProxyToken,
              installAnchor: config.installAnchor,
              createSnapshot: true,
              preserveCustomProviders: [provId],
            })
            return sendJson(res, 200, { ok: true, provider: nextProv, allowed: nextAllowed, needsReload: true })
          }
          if (route === '/space-providers/delete' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if (!policy.mainHome) return sendJson(res, 400, { ok: false, error: '缺少主目录路径' })
            const provId = String(body?.providerId || '').trim()
            if (!provId) return sendJson(res, 400, { ok: false, error: '缺少 providerId' })
            const rec = policy.getSpaceRecord()
            const prevList = Array.isArray(rec?.models?.customProviders) ? rec.models.customProviders : []
            const target = prevList.find((p) => p.id === provId)
            if (target?.apiKeyEnv) {
              try {
                await setSpaceProviderApiKey({
                  mainHome: policy.mainHome,
                  spaceId: policy.spaceId,
                  apiKeyEnv: target.apiKeyEnv,
                  apiKey: null,
                  installAnchor: config?.installAnchor,
                })
              } catch {}
            }
            const nextList = prevList.filter((p) => p.id !== provId)
            const nextCustomIds = (Array.isArray(rec?.models?.spaceCustomProviders) ? rec.models.spaceCustomProviders : []).filter((x) => x !== provId)
            const nextAllowed = (Array.isArray(rec?.models?.allowed) ? rec.models.allowed : []).filter((m) => !String(m).startsWith(`${provId}/`))
            const saved = policy.updateSpaceRecord({
              models: {
                ...(rec?.models || {}),
                allowed: nextAllowed,
                customProviders: nextList,
                spaceCustomProviders: nextCustomIds,
              },
            })
            generateSpaceProfile({
              space: saved.record,
              mainHome: policy.mainHome,
              safeMode: Boolean(config.safeMode),
              mcpProxyUrl: effectiveProxyUrl,
              mcpProxyToken: effectiveProxyToken,
              installAnchor: config.installAnchor,
              createSnapshot: true,
              removeCustomProviders: [provId],
            })
            return sendJson(res, 200, { ok: true, deleted: provId, needsReload: true })
          }
          if (route === '/context/preview' && req.method === 'GET') {
            const sid = url.searchParams.get('sessionId') || ''
            if(features().context)await contextEngine?.sampleActiveSystemPrompt?.()
            return sendJson(res, 200, {
              ok: true,
              ...(contextEngine?.previewContext?.(sid) || { blocks: [], totalTokens: 0 }),
            })
          }
          if (route === '/context/reset' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if (body?.scope !== 'space' && body?.scope !== 'session') {
              return sendJson(res, 400, { ok: false, error: 'scope 必须为 space 或 session' })
            }
            if (body.scope === 'session' && (typeof body.sessionId !== 'string' || !body.sessionId.trim())) {
              return sendJson(res, 400, { ok: false, error: '重置对话上下文需要非空 sessionId' })
            }
            const saved = contextEngine?.resetOverrides?.(body.scope, body.scope === 'session' ? body.sessionId.trim() : '')
            return sendJson(res, 200, { ok: true, saved })
          }
          if (route === '/main-catalog' && req.method === 'GET') {
            // 供空间设置页使用：返回主界面全量可勾选的官方+社区插件（含主界面未启用项）、Skills、模型、共享 MCP、空间直连 MCP、轻量工具与桥接插件清单
            const onlinePlugins=new Set(await assetEnv.onlineNames('plugin').catch(()=>[]))
            const plugins = policy.mainHome ? collectAllPluginsCatalog(policy.mainHome, config?.installAnchor).filter(p=>!onlinePlugins.has(p.id||p)) : []
            const models = await collectAllAvailableModels(ctx, policy.mainHome, config?.installAnchor)
            const [candidateSkills,privateSkills,mainMcps]=await Promise.all([
              collectAllAvailableSkills(ctx,policy.mainHome),
              privateAssets({kind:'skill',action:'list'}).then(r=>r.items).catch(()=>[]),
              import('./private-mcp.js').then(m=>m.mainMcpChoices(assetEnv)).catch(()=>[]),
            ])
            const privateNames=new Set([...privateSkills.map(row=>row.name),...await assetEnv.onlineNames('skill').catch(()=>[])])
            const skills=candidateSkills.filter(row=>!privateNames.has(row.name) && !['user-agents','project','project-agents'].includes(row.source) && row.name!=='dsh-workspace-guide')
            const localTools = policy.mainHome ? listLocalToolsCatalog(policy.mainHome) : []
            const directMcpServers = policy.mainHome
              ? readSpaceDirectMcpServers({ mainHome: policy.mainHome, spaceId: policy.spaceId, installAnchor: config?.installAnchor })
              : {}
            const exclusivePlugins = policy.mainHome
              ? readSpaceExclusivePlugins({ mainHome: policy.mainHome, spaceId: policy.spaceId })
              : []
            return sendJson(res, 200, {
              ok: true,
              plugins,
              exclusivePlugins:exclusivePlugins.map(({name,enabled})=>({name,enabled})),
              mainMcps,
              models,
              skills,
              localTools,
              bridgeManagedPlugins: [...BRIDGE_MANAGED_PLUGINS],
              directMcpServers:Object.fromEntries(Object.keys(directMcpServers).map(s=>[s,{direct:true}])),
              mcp: mcpClient?.getCatalog?.() || { servers: [], tools: [] },
            })
          }
          if (route === '/guide-skill' && req.method === 'GET') {
            const rec = policy.getSpaceRecord()
            return sendJson(res, 200, {
              ok: true,
              markdown: buildWorkspaceGuideSkillMarkdown(rec || {}),
              extra: rec?.guideSkillExtra || '',
            })
          }
          if (route === '/guide-skill' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const extra = typeof body.extra === 'string' ? body.extra : ''
            const resUpd = policy.updateSpaceRecord({ guideSkillExtra: extra })
            skillsGuard?.notifyChanged?.()
            return sendJson(res, 200, {
              ok: true,
              extra: resUpd.record.guideSkillExtra || '',
              markdown: buildWorkspaceGuideSkillMarkdown(resUpd.record),
            })
          }
          if (route === '/context/space' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const saved = contextEngine?.saveSpaceContext?.(body)
            return sendJson(res, 200, { ok: true, spaceContext: saved })
          }
          if (route === '/context/session' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const saved = contextEngine?.saveSessionContext?.(body.sessionId, body)
            return sendJson(res, 200, { ok: true, sessionContext: saved })
          }
          if (route === '/preset-swap/state' && req.method === 'GET') {
            if (!presetSwap) return sendJson(res, 503, { ok: false, error: '预设切换桥接未就绪' })
            const sid = url.searchParams.get('sessionId') || ''
            const r = await presetSwap.readSessionPresetState(sid)
            return sendJson(res, r.ok ? 200 : 400, r)
          }
          if (route === '/preset-swap/detail' && req.method === 'GET') {
            if (!presetSwap) return sendJson(res, 503, { ok: false, error: '预设切换桥接未就绪' })
            const pid = url.searchParams.get('presetId') || ''
            const r = await presetSwap.getPresetDetail(pid)
            return sendJson(res, r.ok ? 200 : 400, r)
          }
          if (route === '/preset-swap/switch' && req.method === 'POST') {
            if (!presetSwap) return sendJson(res, 503, { ok: false, error: '预设切换桥接未就绪' })
            const body = await readJsonBody(req)
            const r = await presetSwap.switchSessionPreset(body.sessionId, body.presetId)
            return sendJson(res, r.ok ? 200 : 400, r)
          }
          if (route === '/preset-swap/set-default' && req.method === 'POST') {
            if (!presetSwap) return sendJson(res, 503, { ok: false, error: '预设切换桥接未就绪' })
            const body = await readJsonBody(req)
            const r = await presetSwap.setSpaceDefaultPreset(body.presetId)
            return sendJson(res, r.ok ? 200 : 400, r)
          }
          if (route === '/ledger/summary' && req.method === 'GET') {
            const rec = policy.getSpaceRecord()
            return sendJson(res, 200, {
              ok: true,
              engine: ledgerBridgeState,
              summary: rec ? readSpaceLedgerSummary(rec) : null,
            })
          }
          if (route === '/ledger/init' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const rec = policy.getSpaceRecord()
            if (!rec) return sendJson(res, 404, { ok: false, error: '未找到空间配置' })
            const initRes = ensureSpaceLedgerInitialized(rec, { protocol: body.protocol })
            return sendJson(res, 200, initRes)
          }
          if (route === '/space-settings' && req.method === 'POST') {
            if(!fromPage(req))return sendJson(res,403,{ok:false,error:'Same-origin JSON required'})
            if(policy.mainHome)assertNoResident(policy.mainHome,policy.spaceId)
            const body = await readJsonBody(req)
            if (body.expectedGroups!==undefined && JSON.stringify(body.expectedGroups)!==JSON.stringify(policy.getSpaceRecord()?.allowedGroups||[]))
              return sendJson(res,409,{ok:false,error:'工具权限已变化，请刷新后重试 / Tool access changed. Refresh and retry.'})
            if(Object.hasOwn(body.patch||body,'instancePolicy'))return sendJson(res,400,{ok:false,error:'Use instance policy settings'})
            const result = policy.updateSpaceRecord(body.patch || body)
            return sendJson(res, 200, {
              ok: true,
              record: result.record,
              sharing:result.sharing,
              needsReload: result.needsReload,
              reloadReasons: result.reloadReasons,
              notices: modelGuard?.getFallbackNotices?.() || [],
            })
          }
          if (route === '/space-reload' && req.method === 'POST') {
            // 通知主 Host 重启当前空间 Host（真正加载新生成的 bundles）
            const data = await requestSpaceReloadFromMain()
            return sendJson(res, data?.ok ? 200 : 502, data)
          }
          if (route === '/sync-app-settings' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const rec = policy.getSpaceRecord()
            if (!rec || !policy.mainHome) {
              return sendJson(res, 400, { ok: false, error: '无法读取当前空间或主界面路径' })
            }
            const syncRes = syncAppSettingsFromMain({
              space: rec,
              mainHome: policy.mainHome,
              installAnchor: config?.installAnchor,
            })
            let reloaded = false
            if (body.autoReload !== false) {
              const rr = await requestSpaceReloadFromMain().catch(() => ({ ok: false }))
              reloaded = Boolean(rr?.ok)
            }
            return sendJson(res, 200, { ...syncRes, reloading: reloaded, needsReload: !reloaded })
          }
          if (route === '/reset-app-settings' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const rec = policy.getSpaceRecord()
            if (!rec || !policy.mainHome) {
              return sendJson(res, 400, { ok: false, error: '无法读取当前空间或主界面路径' })
            }
            const resetRes = resetSpaceAppSettings({ space: rec, mainHome: policy.mainHome })
            let reloaded = false
            if (body.autoReload !== false) {
              const rr = await requestSpaceReloadFromMain().catch(() => ({ ok: false }))
              reloaded = Boolean(rr?.ok)
            }
            return sendJson(res, 200, { ...resetRes, reloading: reloaded, needsReload: !reloaded })
          }
          if (route === '/templates' && req.method === 'GET') {
            if (!policy.mainHome) return sendJson(res, 200, { ok: true, templates: [] })
            const reg = new WorkspaceRegistry({ mainHome: policy.mainHome })
            return sendJson(res, 200, { ok: true, templates: reg.listTemplates() })
          }
          if (route === '/apply-template' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if (!policy.mainHome) return sendJson(res, 400, { ok: false, error: '无法读取主界面路径' })
            const tplName = String(body.templateName || body.name || '').trim()
            if (!tplName) return sendJson(res, 400, { ok: false, error: '请选择要套用的模板' })
            const reg = new WorkspaceRegistry({ mainHome: policy.mainHome })
            const resApply = applyTemplateConfigurationToSpace({
              mainHome: policy.mainHome,
              registry: reg,
              spaceId: policy.spaceId,
              templateName: tplName,
              applyAppSettings: body.applyAppSettings !== false,
              installAnchor: config?.installAnchor,
              mcpProxyUrl: effectiveProxyUrl,
              mcpProxyToken: effectiveProxyToken,
            })
            let reloading = false
            if (body.autoReload === true) {
              const rr = await requestSpaceReloadFromMain().catch(() => ({ ok: false }))
              reloading = Boolean(rr?.ok)
            }
            return sendJson(res, 200, { ...resApply, reloading, needsReload: !reloading })
          }
          if (route === '/save-as-template' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const rec = policy.getSpaceRecord()
            if (!rec || !policy.mainHome) {
              return sendJson(res, 400, { ok: false, error: '无法读取当前空间或主界面路径' })
            }
            const tplName = String(body.name || '').trim()
            if (!tplName) return sendJson(res, 400, { ok: false, error: '模板名称不能为空' })
            const appSettings = body.includeAppSettings !== false
              ? captureSpaceAppSettings({ mainHome: policy.mainHome, spaceId: policy.spaceId })
              : null
            const reg = new WorkspaceRegistry({ mainHome: policy.mainHome })
            const poolBindings = captureSpacePoolBindings(policy.mainHome, rec.id)
            const saved = reg.saveTemplate(tplName, {
              ...rec,
              description: typeof body.description === 'string' ? body.description : '',
              sourceSpaceId: rec.id,
              sourceSpaceName: rec.name,
              appSettings,
              ...(poolBindings.length ? { poolBindings } : {}),
            })
            return sendJson(res, 200, { ok: true, template: saved })
          }
          if (route === '/tools/tristate' && req.method === 'GET') {
            const sid = url.searchParams.get('sessionId') || ''
            return sendJson(res, 200, {
              ok: true,
              ...(toolGate?.buildTriStateView?.(sid, liveAgent(ctx,sid)) || { groups: [], l3: {} }),
              routes:mcpClient?.getRoutes?.()||[],
            })
          }
          if (route === '/tools/l3' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const saved = toolGate?.setL3ForSession?.(body.sessionId, body.l3 || {})
            return sendJson(res, 200, { ok: true, l3: saved })
          }
          if (route === '/pick-directory' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const picked = await pickNativeDirectory(body.initialDir || '', body.title || '选择工作目录')
            return sendJson(res, 200, picked)
          }
          if (route === '/models/available' && req.method === 'GET') {
            const models = await collectAllAvailableModels(ctx, policy.mainHome, config?.installAnchor)
            return sendJson(res, 200, { ok: true, models })
          }
          if (route === '/mcp/sync' && req.method === 'POST') {
            if (isIsolatedSpace || !mcpClient) {
              return sendJson(res, 200, { ok: true, skipped: true, reason: '隔离模式不使用主 Host 共享 MCP 池' })
            }
            const synced = await mcpClient?.syncCatalog?.()
            toolGate?.refreshAllAgents?.('mcp-synced')
            return sendJson(res, 200, { ok: true, synced, state: mcpClient?.getConnectionState?.() })
          }
          if (route === '/syncable-plugin-configs' && req.method === 'GET') {
            const rec = policy.getSpaceRecord()
            if (!rec || !policy.mainHome) return sendJson(res, 400, { ok: false, error: '无法读取当前空间或主界面路径' })
            const items = listSyncableMainPluginConfigs({
              mainHome: policy.mainHome,
              space: rec,
              installAnchor: config?.installAnchor,
            })
            return sendJson(res, 200, { ok: true, items })
          }
          if (route === '/sync-plugin-configs' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const rec = policy.getSpaceRecord()
            if (!rec || !policy.mainHome) return sendJson(res, 400, { ok: false, error: '无法读取当前空间或主界面路径' })
            if(!Array.isArray(body.pluginIds)||!body.pluginIds.length) return sendJson(res,400,{ok:false,error:'请选择要同步的插件 / Select plugins to sync'})
            assertNoResident(policy.mainHome,rec.id)
            const syncRes = syncPluginConfigsFromMain({
              mainHome: policy.mainHome,
              space: rec,
              pluginIds: Array.isArray(body.pluginIds) ? body.pluginIds : [],
              syncCordisConfig: body.syncCordisConfig !== false,
              syncPluginData: body.syncPluginData !== false,
              installAnchor: config?.installAnchor,
            })
            if(syncRes.changed) policy.markPluginSettingsChanged()
            return sendJson(res, 200, { ...syncRes, needsReload: syncRes.changed })
          }
          if (route === '/sync-credentials-snapshot' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if (!policy.mainHome || !policy.spaceHome) return sendJson(res, 400, { ok: false, error: '缺少路径信息' })
            const snapRes = snapshotCredentialsFromMain({
              mainPath: path.join(path.resolve(policy.mainHome), '.credentials.yaml'),
              localPath: path.join(path.resolve(policy.spaceHome), '.credentials.local.yaml'),
              mode: body.mode === 'overwrite' ? 'overwrite' : 'merge',
              installAnchor: config?.installAnchor,
            })
            try { ctx.get?.('credentials')?.reloadLocalAndNotify?.() } catch {}
            return sendJson(res, 200, snapRes)
          }
          if (route === '/refresh-isolated-assets' && req.method === 'POST') {
            const rec = policy.getSpaceRecord()
            if (!rec || !policy.mainHome) return sendJson(res, 400, { ok: false, error: '无法读取当前空间或主界面路径' })
            const reg = new WorkspaceRegistry({ mainHome: policy.mainHome })
            const refRes = refreshIsolatedAssetsFromMain({
              mainHome: policy.mainHome,
              space: rec,
              allSpaces: reg.list({ includeArchived: true }),
              installAnchor: config?.installAnchor,
            })
            return sendJson(res, 200, { ...refRes, needsReload: true })
          }
          if (route === '/switch-isolation-mode' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const targetMode = body.isolationMode === 'isolated' ? 'isolated' : 'normal'
            const patch = { isolationMode: targetMode }
            if (body.isolationOptions && typeof body.isolationOptions === 'object') {
              patch.isolationOptions = body.isolationOptions
            }
            const resUpd = policy.updateSpaceRecord(patch)
            return sendJson(res, 200, {
              ok: true,
              record: resUpd.record,
              needsReload: true,
              reloadReasons: resUpd.reloadReasons,
            })
          }
          return sendJson(res, 404, { ok: false, error: 'not found', route })
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: String(err?.message || err) })
        }
      },
    }))

    ctx.logger?.info?.('[%s] 空间模式已启动 (spaceId=%s, safeMode=%s)', name, policy.spaceId, policy.safeMode)
  } else {
    // ── 主 Host 管理模式 ────────────────────────────────────────
    const hall = config[hallRuntime]
    const mainHome = hall?.mainHome || resolveMainHome({ ctx })
    const registry = hall?.registry || new WorkspaceRegistry({ mainHome, ctx })
    const owner = !hall && process.env.DSH_HALL_OWNER === '1' ? connectOwnerSync({mainHome,registry}) : null
    const bridge = owner && mainLink()
    const teamBoard = new TeamBoardStore(mainHome)
    const scenarioCatalog = new ScenarioCatalogStore({ mainHome })
    const scopedTenantServices = new Map()
    const roles = createRoles({ mainHome, registry })
    let observedMainOrigin = ''

    function httpError(statusCode, code, message) {
      const err = new Error(message)
      err.statusCode = statusCode
      err.code = code
      return err
    }

    function publicTenantScope(tenantScope) {
      if (!tenantScope) return null
      return {
        tenantId: tenantScope.tenantId,
        accountId: tenantScope.accountId,
        scopeKey: tenantScope.scopeKey,
        mode: tenantScope.mode,
      }
    }

    async function resolveTenantServices(req, bodyOrQuery = null) {
      const session = await resolveRequestTenantSession(ctx, req)
      const reqTenant = bodyOrQuery?.tenantId
      const reqAccount = bodyOrQuery?.accountId
      if (session.mode === CLOUD_WEB_EDITION_MODE) {
        if (!session.authenticated || !session.tenantId) {
          throw httpError(401, 'authentication_required', 'authentication_required')
        }
        assertCrossTenantAccess(session, reqTenant, reqAccount)
        const tenantScope = createTenantScopeFromSession(session)
        let scoped = scopedTenantServices.get(tenantScope.scopeKey)
        if (!scoped) {
          const scopedRegistry = new WorkspaceRegistry({ tenantScope, hostMainHome: mainHome, ctx })
          scoped = {
            tenantScope,
            registry: scopedRegistry,
            hostManager: new SpaceHostManager({
              registry: scopedRegistry,
              ctx,
              installAnchor: config?.installAnchor,
              keepAliveMs: config?.keepAliveMs,
              bootTimeoutMs: config?.bootTimeoutMs,
              getMcpProxyUrl: resolveMainMcpProxyUrl,
              logger: ctx.logger,
            }),
            teamBoard: new TeamBoardStore(mainHome, { tenantScope }),
            scenarioCatalog: new ScenarioCatalogStore({ mainHome, tenantScope }),
          }
          scopedTenantServices.set(tenantScope.scopeKey, scoped)
        }
        return {
          session,
          isCloudScoped: true,
          ...scoped,
        }
      }
      assertCrossTenantAccess(session, reqTenant, reqAccount)
      const tenantScope = createTenantScopeFromSession(session)
      return {
        session,
        isCloudScoped: false,
        tenantScope,
        registry,
        hostManager,
        teamBoard,
        scenarioCatalog,
      }
    }

    async function rejectInTenantMode(req, label) {
      const svc = await resolveTenantServices(req)
      if (svc.isCloudScoped || svc.tenantScope?.enforceRoot) {
        throw httpError(403, 'forbidden_in_tenant_mode', `${label} is disabled in tenant-confined mode`)
      }
      return svc
    }

    function ensureTenantBootstrap(svc) {
      const ensured = svc.tenantScope
        ? svc.registry.ensureDefaultWorkspace({
            tenantId: svc.tenantScope.tenantId,
            accountId: svc.tenantScope.accountId,
          })
        : {
            created: false,
            workspace: svc.registry.list({ includeArchived: false })[0] || null,
            workspaces: svc.registry.list({ includeArchived: false }),
          }
      const seeded = svc.scenarioCatalog.ensureSeeded({ defaultWorkspace: ensured.workspace })
      return { ensured, seeded }
    }

    function resolveMainMcpProxyUrl() {
      const ws = (() => {
        try { return ctx.get?.('webServer') || ctx.webServer || null } catch { return ctx.webServer || null }
      })()
      if (ws) {
        try {
          const origin = typeof ws.getOrigin === 'function' ? ws.getOrigin() : ''
          if (origin) return `${origin}/${name}/mcp-proxy`
        } catch {}
        try {
          const port = ws.port ?? ws.listenedPort
          if (port) {
            const proto = ws.protocol || 'http:'
            return `${proto}//127.0.0.1:${port}/${name}/mcp-proxy`
          }
        } catch {}
      }
      if (observedMainOrigin) {
        return `${observedMainOrigin}/${name}/mcp-proxy`
      }
      ctx.logger?.warn?.('[%s] 未能解析主 Host webServer origin，普通模式空间共享 MCP 代理可能暂不可用', name)
      return ''
    }

    const hostManager = hall?.hostManager || owner?.hostManager || new SpaceHostManager({
      registry,
      ctx,
      installAnchor: config?.installAnchor,
      keepAliveMs: config?.keepAliveMs,
      // 冷启动时插件较多（如 19 个插件）可能需要数十秒；默认 90s，可由配置覆盖
      bootTimeoutMs: config?.bootTimeoutMs,
      getMcpProxyUrl: resolveMainMcpProxyUrl,
      logger: ctx.logger,
    })

    const installAnchor = resolveDshInstall({ctx,installAnchor:config.installAnchor}).installAnchor
    let lastUrl = '', lastOwner, publishing = false, closed = false
    async function publish() {
      if (!owner || publishing || closed) return
      publishing = true
      try {
        await (owner.ensure?.() ?? owner.ready)
        if (closed) return
        const url = resolveMainMcpProxyUrl()
        if (url && (url !== lastUrl || lastOwner !== owner.ownerPid)) {
          await owner.setMainProxyUrl(url); lastUrl = url; lastOwner = owner.ownerPid
        }
      } catch { lastUrl = '' } finally { publishing = false }
    }
    if (owner) {
      const timer = setInterval(()=>{ if (!lastUrl || !hostManager.online || lastOwner !== owner.ownerPid) void publish() },3000)
      timer.unref?.()
      disposers.push(() => { closed = true; clearInterval(timer); return owner.close() })
    } else if (!hall) disposers.push(() => hostManager.stopAll())
    disposers.push(() => roles.dispose?.())
    const env = {ctx, mainHome, registry, hostManager, teamBoard, roles, installAnchor,externalOwner:!!owner,nativeShell:!!(hall||owner),
      collectMcpCatalog:()=>hall?.live?.mcp || collectMainMcpCatalog(ctx,mainHome)}
    let mainEngine,mainEnh,consumer
    if(!hall)attempt('主端上下文观察',()=>{
      mainEngine=mainContext(ctx,mainHome,(sid,terms)=>mainEnh?.getRolePrompt(sid,terms)||'')
      return ()=>mainEngine.dispose()
    })
    if(!hall)attempt('主端共享资源接入',()=>{
      consumer=installSharedConsumer({...env,spaceId:'main',spaceHome:mainHome})
      return ()=>consumer.dispose()
    })
    const serveInstance=instanceRoutes({...env,consumer,contextEngine:mainEngine},{readJsonBody,sendJson,fromPage})
    // The real main Host can inspect its own jobs. A standalone hall only
    // attests main idle when the desktop reports main is no longer running.
    const monitor = monitorReleases({...env,mainBusy:async()=>{
      if (hall) return hall.mainBusy?.()
      if (!ctx.get?.('agents')?.list || !ctx.get?.('jobs')?.list) return undefined
      return (await collectHostActivity(ctx)).busy
    }})
    disposers.push(()=>monitor.dispose())
    const studio = createStudio({...env,bridge})
    if(!hall)attempt('主端可选增强',()=>{
      mainEnh=installMainEnhancements({...env,studio,contextEngine:mainEngine,getRecord:()=>mainRecord(mainHome)})
      return ()=>mainEnh.dispose()
    })
    disposers.push(() => studio.dispose())
    if (hall) hall.studio = studio
    const doctor = createDoctor(env)
    disposers.push(()=>doctor.dispose?.())
    if (hall) {
      const peer=createPeerDispatcher({...env,config,doctor,studio,
        collectModels:()=>hall.live?.models || collectAllAvailableModels(ctx,mainHome,installAnchor),
        collectSkills:()=>hall.live?.skills || collectAllAvailableSkills(ctx,mainHome)})
      hall.peer=peer.dispatch
      disposers.push(()=>{hall.peer=null;peer.dispose()})
    }
    const updates = createUpdates({...env,isStandalone:!!hall,restartMain:hall?.restartMain})
    disposers.push(()=>updates.dispose?.())

    // 挂载主 Host 共享 MCP 进程池代理服务端
    if (!hall) attempt('挂载共享 MCP 代理服务端', () => mountMcpProxyServer({
      ctx,
      registry,
      hostManager,
      prefix: `/${name}/mcp-proxy`,
    }))

    // 主界面同步挂载轻量 JS 工具动态加载器（Q78：可在主界面设置中按需勾选启用）
    let mainLocalToolsLoader = null
    if (!hall) attempt('安装主界面轻量 JS 工具加载器', () => {
      mainLocalToolsLoader = installLocalToolsLoader({
        ctx,
        mainHome,
        mode: 'main',
        getEnabledNames: () => registry.getMainEnabledLocalTools(),
        getRuntimeEnv: () => ({
          spaceId: null,
          spaceName: '主界面',
          primaryDir: process.cwd(),
          extraDirs: [],
        }),
      })
      return () => mainLocalToolsLoader.dispose()
    })

    // 主界面安装 21 个单职责工作空间编排、跨空间团队协作与通用盲输密钥工具 + 常驻路由速查卡与按需技能 dsh-workspace-architect
    if (!hall) attempt('安装主界面工作空间编排工具集（21 工具）', () => {
      const mainSecretVault = createSecretVault()
      disposers.push(() => mainSecretVault.dispose())
      const orch = installMainOrchestratorTools({
        ctx,
        doctor,
        roles,
        studio,
        mainHome,
        registry,
        hostManager,
        teamBoard,
        mainLocalToolsLoader,
        secretVault: mainSecretVault,
        config,
        pluginName: name,
        collectMcpCatalog: collectMainMcpCatalog,
        collectModels: collectAllAvailableModels,
        collectSkills: collectAllAvailableSkills,
      })
      return () => orch.dispose()
    })

    attempt('注册 workspacesManager 服务', () => {
      ctx.provide('workspacesManager', {
        mode: 'main',
        mainHome,
        registry,
        hostManager,
        generateSpaceProfile: (spaceId, opts = {}) => {
          assertNoResident(mainHome,spaceId)
          const space = registry.get(spaceId)
          if (!space) throw new Error(`未找到工作空间: ${spaceId}`)
          return generateSpaceProfile({ space, mainHome, ...opts })
        },
        rollbackLastProfileSnapshot: (spaceId) => { assertNoResident(mainHome,spaceId); return rollbackLastProfileSnapshot(mainHome, spaceId) },
      })
    })

    const spaceUpgradeDisposers = new Map()
    disposers.push(() => {
      for (const off of spaceUpgradeDisposers.values()) {
        try { off() } catch {}
      }
      spaceUpgradeDisposers.clear()
    })

    function ensureSpaceUpgradeRoute(spaceId) {
      if (!spaceId || typeof ctx.webServer?.registerUpgrade !== 'function') return
      const prefix = `/${name}/space-proxy/${encodeURIComponent(spaceId)}`
      const upgradePath = `${prefix}/api/remote.mux`
      if (spaceUpgradeDisposers.has(upgradePath)) return
      const off = ctx.webServer.registerUpgrade({
        path: upgradePath,
        auth: 'required',
        handler: async (req, socket, head) => {
          if (req.headers?.['sec-fetch-site'] === 'cross-site') {
            writeUpgradeHttpError(socket, 403, 'Forbidden')
            return
          }
          let svc
          try {
            svc = await resolveTenantServices(req)
          } catch (err) {
            const status = err?.statusCode ?? err?.status
            if (status === 401) writeUpgradeHttpError(socket, 401, 'Unauthorized')
            else if (status === 403) writeUpgradeHttpError(socket, 403, 'Forbidden')
            else writeUpgradeHttpError(socket, 500, 'Internal Server Error')
            return
          }
          const sp = svc.registry.get(spaceId)
          if (!sp || sp.archived) {
            writeUpgradeHttpError(socket, 404, 'Not Found')
            return
          }
          const inst = svc.hostManager.instances.get(spaceId)
          if (!inst || !inst.port) {
            writeUpgradeHttpError(socket, 503, 'Service Unavailable')
            return
          }
          const childOrigin = `http://127.0.0.1:${inst.port}`
          const cookiePrefix = computeSpaceCookiePrefix(spaceId, svc.tenantScope)
          const rawChildCookies = extractChildCookies(req.headers?.cookie, cookiePrefix)
          const issuedCookies = inst._issuedCookies instanceof Map ? inst._issuedCookies : null
          const childCookies = issuedCookies && issuedCookies.size > 0
            ? rawChildCookies.filter((pair) => {
              const parsed = parseCookiePair(pair)
              return Boolean(parsed && issuedCookies.has(parsed.name))
            })
            : rawChildCookies
          let reqUrl
          try {
            reqUrl = new URL(req.url || upgradePath, 'http://localhost')
          } catch {
            writeUpgradeHttpError(socket, 400, 'Bad Request')
            return
          }
          const upstreamTarget = `/api/remote.mux${reqUrl.search || ''}`
          const lines = [
            `GET ${upstreamTarget} HTTP/1.1`,
            `Host: 127.0.0.1:${inst.port}`,
            `Origin: ${childOrigin}`,
            `Upgrade: ${sanitizeHeaderValue(req.headers?.upgrade || 'websocket')}`,
            'Connection: Upgrade',
          ]
          const rewrittenReferer = rewriteSpaceReferer(req.headers?.referer, prefix, childOrigin)
          if (rewrittenReferer) lines.push(`Referer: ${sanitizeHeaderValue(rewrittenReferer)}`)
          for (const [hdrName, label] of [
            ['sec-websocket-key', 'Sec-WebSocket-Key'],
            ['sec-websocket-version', 'Sec-WebSocket-Version'],
            ['sec-websocket-protocol', 'Sec-WebSocket-Protocol'],
            ['sec-websocket-extensions', 'Sec-WebSocket-Extensions'],
            ['user-agent', 'User-Agent'],
          ]) {
            const val = req.headers?.[hdrName]
            if (val !== undefined && val !== '') {
              lines.push(`${label}: ${sanitizeHeaderValue(Array.isArray(val) ? val.join(', ') : val)}`)
            }
          }
          if (childCookies.length > 0) {
            lines.push(`Cookie: ${sanitizeHeaderValue(childCookies.join('; '))}`)
          }

          const upstream = net.connect({ host: '127.0.0.1', port: inst.port })
          let connected = false
          const cleanupBoth = () => {
            if (!upstream.destroyed) upstream.destroy()
            if (!socket.destroyed) socket.destroy()
          }
          upstream.once('connect', () => {
            connected = true
            if (socket.destroyed) {
              upstream.destroy()
              return
            }
            upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
            if (head && head.length > 0) upstream.write(head)
            upstream.pipe(socket)
            socket.pipe(upstream)
          })
          upstream.on('error', () => {
            if (!connected) writeUpgradeHttpError(socket, 502, 'Bad Gateway')
            else if (!socket.destroyed) socket.destroy()
          })
          upstream.on('close', () => {
            if (!socket.destroyed) socket.destroy()
          })
          socket.on('error', () => {
            if (!upstream.destroyed) upstream.destroy()
          })
          socket.on('close', () => {
            if (!upstream.destroyed) upstream.destroy()
          })
          if (socket.destroyed) cleanupBoth()
        },
      })
      if (typeof off === 'function') spaceUpgradeDisposers.set(upgradePath, off)
    }

    try {
      ensureSpaceUpgradeRoute('default-workspace')
      for (const sp of registry.list({ includeArchived: false })) {
        if (sp?.id) ensureSpaceUpgradeRoute(sp.id)
      }
    } catch {}

    attempt('注册主控 HTTP 路由', () => ctx.webServer.register({
      kind: 'prefix',
      auth: 'required',
      path: `/${name}`,
      handler: async (req, res) => {
        if (owner || hall) res[hallRuntime]=true
        // 捕获本机回环 Host 头，作为 resolveMainMcpProxyUrl 的可靠兜底
        const rawHost = String(req.headers?.host || '').trim()
        if (/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/i.test(rawHost)) {
          if (!owner || Number(rawHost.split(':').at(-1)) === req.socket?.localPort) observedMainOrigin = `http://${rawHost}`
        }
        const url = new URL(req.url || '/', 'http://localhost')
        const route = url.pathname.slice(`/${name}`.length) || '/'
        try {
          if (route.startsWith('/space-proxy/')) {
            const m = /^\/space-proxy\/([^/]+)(\/.*)?$/.exec(route)
            if (!m) return sendJson(res, 404, { ok: false, error: 'invalid space-proxy path' })
            if (req.headers['sec-fetch-site'] === 'cross-site') {
              return sendJson(res, 403, { ok: false, error: 'cross-site request forbidden' })
            }
            const spaceId = decodeURIComponent(m[1])
            const subPath = m[2] || '/'
            const svc = await resolveTenantServices(req)
            if (svc.isCloudScoped || svc.tenantScope?.enforceRoot) {
              let decodedSubPath = subPath
              try {
                decodedSubPath = decodeURIComponent(subPath)
              } catch (err) {
                console.debug('[%s] space-proxy subpath decode failed: %s', name, err?.message || err)
                return sendJson(res, 400, { ok: false, error: 'invalid space-proxy subpath' })
              }
              const normalizedSubPath = decodedSubPath.toLowerCase()
              if (
                (normalizedSubPath === '/litellm-panel' || normalizedSubPath.startsWith('/litellm-panel/'))
                && svc.session?.isAdminOrOperator !== true
              ) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'forbidden_in_tenant_mode',
                  error: 'litellm-panel is restricted to admin/operator sessions in tenant mode',
                })
              }
            }
            const sp = svc.registry.get(spaceId)
            if (!sp || sp.archived) {
              return sendJson(res, 404, { ok: false, error: `未找到工作空间: ${spaceId}` })
            }
            const inst = svc.hostManager.instances.get(spaceId)
            if (!inst || !inst.port) {
              return sendJson(res, 503, { ok: false, error: '工作空间尚未启动，请返回重新启动' })
            }
            ensureSpaceUpgradeRoute(spaceId)
            const prefix = `/${name}/space-proxy/${encodeURIComponent(spaceId)}`
            if (!m[2]) {
              res.writeHead(302, {
                location: `${prefix}/${url.search || ''}`,
                'cache-control': 'no-store',
              })
              res.end()
              return
            }
            const cookiePrefix = computeSpaceCookiePrefix(spaceId, svc.tenantScope)
            if (!(inst._issuedCookies instanceof Map)) inst._issuedCookies = new Map()
            const issuedCookies = inst._issuedCookies
            const childCookies = extractChildCookies(req.headers.cookie, cookiePrefix)
            let upstreamPath = `${subPath}${url.search || ''}`
            let forwardChildCookies = childCookies
            let staleCookieNamesToExpire = []
            const hasCurrentChildAuth = childCookies.some((pair) => {
              const parsed = parseCookiePair(pair)
              return Boolean(parsed && parsed.value && issuedCookies.get(parsed.name) === parsed.value)
            })
            if (req.method === 'GET' && subPath === '/' && !url.searchParams.has('token') && !hasCurrentChildAuth && inst.launchUrl) {
              try {
                const launchTok = new URL(inst.launchUrl).searchParams.get('token')
                if (launchTok) {
                  const sep = upstreamPath.includes('?') ? '&' : '?'
                  upstreamPath = `${upstreamPath}${sep}token=${encodeURIComponent(launchTok)}`
                  forwardChildCookies = []
                  staleCookieNamesToExpire = [...new Set(
                    childCookies.map((pair) => parseCookiePair(pair)?.name).filter(Boolean),
                  )]
                }
              } catch {}
            } else if (issuedCookies.size > 0) {
              forwardChildCookies = childCookies.filter((pair) => {
                const parsed = parseCookiePair(pair)
                return Boolean(parsed && issuedCookies.has(parsed.name))
              })
            }
            const childOrigin = `http://127.0.0.1:${inst.port}`
            const forwardHeaders = { ...req.headers }
            forwardHeaders.host = `127.0.0.1:${inst.port}`
            if (forwardHeaders.origin !== undefined) {
              forwardHeaders.origin = childOrigin
            }
            if (typeof forwardHeaders.referer === 'string') {
              const rewrittenRef = rewriteSpaceReferer(forwardHeaders.referer, prefix, childOrigin)
              if (rewrittenRef) forwardHeaders.referer = rewrittenRef
              else delete forwardHeaders.referer
            }
            forwardHeaders['accept-encoding'] = 'identity'
            delete forwardHeaders['content-length']
            if (forwardChildCookies.length > 0) forwardHeaders.cookie = forwardChildCookies.join('; ')
            else delete forwardHeaders.cookie
            await new Promise((resolveProxy) => {
              const proxyReq = http.request({
                hostname: '127.0.0.1',
                port: inst.port,
                method: req.method,
                path: upstreamPath,
                headers: forwardHeaders,
              }, (proxyRes) => {
                const outHeaders = { ...proxyRes.headers }
                delete outHeaders['x-frame-options']
                delete outHeaders['content-length']
                outHeaders['content-security-policy'] = "frame-ancestors 'self'"
                if (typeof outHeaders.location === 'string') {
                  const loc = outHeaders.location
                  const originPrefix = `http://127.0.0.1:${inst.port}`
                  if (loc.startsWith(originPrefix)) {
                    outHeaders.location = `${prefix}${loc.slice(originPrefix.length)}`
                  } else if (loc.startsWith('/') && !loc.startsWith(prefix)) {
                    outHeaders.location = `${prefix}${loc}`
                  }
                }
                const mintedCookieNames = new Set()
                const rewrittenSetCookies = []
                if (outHeaders['set-cookie']) {
                  const cookies = Array.isArray(outHeaders['set-cookie']) ? outHeaders['set-cookie'] : [outHeaders['set-cookie']]
                  for (const c of cookies) {
                    const str = String(c)
                    const parsed = parseCookiePair(str.split(';', 1)[0])
                    const isClearing = !parsed?.value || /;\s*max-age\s*=\s*0(?:\s*;|$)/i.test(str)
                    if (parsed) {
                      if (isClearing) {
                        issuedCookies.delete(parsed.name)
                      } else {
                        issuedCookies.set(parsed.name, parsed.value)
                        mintedCookieNames.add(parsed.name)
                      }
                    }
                    let next = str.replace(/^\s*([^=;]+)=/, `${cookiePrefix}$1=`)
                    next = next.replace(/;\s*domain=[^;]*/gi, '')
                    if (/;\s*path=/i.test(next)) next = next.replace(/;\s*path=[^;]*/i, `; Path=${prefix}/`)
                    else next += `; Path=${prefix}/`
                    if (!/;\s*samesite=/i.test(next)) next += '; SameSite=Lax'
                    rewrittenSetCookies.push(next)
                  }
                }
                if (staleCookieNamesToExpire.length > 0) {
                  for (const staleName of staleCookieNamesToExpire) {
                    if (!mintedCookieNames.has(staleName)) {
                      rewrittenSetCookies.push(
                        `${cookiePrefix}${staleName}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=${prefix}/; HttpOnly; SameSite=Lax`,
                      )
                    }
                  }
                }
                if (rewrittenSetCookies.length > 0) {
                  outHeaders['set-cookie'] = rewrittenSetCookies
                }
                const ctype = String(outHeaders['content-type'] || '').toLowerCase()
                if (ctype.includes('text/html')) {
                  const chunks = []
                  proxyRes.on('data', (chunk) => chunks.push(chunk))
                  proxyRes.on('end', () => {
                    let html = Buffer.concat(chunks).toString('utf8')
                    const escapedPrefix = JSON.stringify(prefix)
                    const shim = `<base href="${prefix}/"><script>(function(){var P=${escapedPrefix};function rw(u){if(typeof u==='string'&&u.startsWith('/')&&!u.startsWith('//')&&!u.startsWith(P+'/'))return P+u;return u;}var of=window.fetch;if(of)window.fetch=function(i,n){if(typeof i==='string')return of.call(this,rw(i),n);if(i&&typeof i==='object'&&typeof i.url==='string'){try{var pu=new URL(i.url,location.href);if(pu.origin===location.origin&&pu.pathname.startsWith('/')&&!pu.pathname.startsWith(P+'/'))return of.call(this,new Request(P+pu.pathname+pu.search,i),n);}catch(e){}}return of.call(this,i,n);};var OE=window.EventSource;if(OE){window.EventSource=function(u,c){return new OE(rw(u),c);};window.EventSource.prototype=OE.prototype;}var OW=window.WebSocket;if(OW){window.WebSocket=function(u,p){try{var wu=new URL(u,location.href);if((wu.protocol==='ws:'||wu.protocol==='wss:')&&wu.host===location.host&&wu.pathname.startsWith('/')&&!wu.pathname.startsWith(P+'/'))u=wu.protocol+'//'+wu.host+P+wu.pathname+wu.search;}catch(e){}return p!==undefined?new OW(u,p):new OW(u);};window.WebSocket.prototype=OW.prototype;}})();</script>`
                    html = html.replace(/<base\b[^>]*>/gi, '')
                    html = html.replace(/<title>[^<]*DeepSeek\s+Harness[^<]*<\/title>/i, '<title>XWorkmate</title>')
                    html = html.replace(/(href|src)=["']\/(?!\/)/gi, `$1="${prefix}/`)
                    html = html.replace(/<link\b([^>]*\brel=["']manifest["'][^>]*)>/gi, (tag, attrs) => {
                      return /\bcrossorigin\s*=/i.test(attrs) ? tag : `<link${attrs} crossorigin="use-credentials">`
                    })
                    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head([^>]*)>/i, `<head$1>${shim}`)
                    else html = shim + html
                    res.writeHead(proxyRes.statusCode || 200, outHeaders)
                    res.end(html)
                    resolveProxy()
                  })
                  proxyRes.on('error', () => {
                    if (!res.headersSent) res.writeHead(502)
                    res.end()
                    resolveProxy()
                  })
                  return
                }
                res.writeHead(proxyRes.statusCode || 200, outHeaders)
                proxyRes.pipe(res)
                proxyRes.on('end', resolveProxy)
                proxyRes.on('error', () => {
                  if (!res.writableEnded) res.end()
                  resolveProxy()
                })
              })
              proxyReq.on('error', (err) => {
                if (!res.headersSent) sendJson(res, 502, { ok: false, error: `空间代理连接失败: ${err.message}` })
                resolveProxy()
              })
              if (req.method === 'GET' || req.method === 'HEAD') {
                proxyReq.end()
              } else {
                req.pipe(proxyReq)
              }
            })
            return
          }
          if (hallAsset(req,res,route)) return
          if(await serveInstance(req,res,url,route))return
          if (route === '/hall/role-catalog' && req.method === 'GET') {
            if (hall) return sendJson(res,200,hall.live?.roleCatalog || offlineRoleCatalog(mainHome))
            const models = await collectAllAvailableModels(ctx,mainHome,installAnchor)
            return sendJson(res,200,await liveRoleCatalog({ctx,models,mainHome}))
          }
          if (route === '/hall/settings' && ['GET','POST'].includes(req.method)) {
            await rejectInTenantMode(req, route)
            if (req.method==='POST' && !fromPage(req)) return sendJson(res,403,{ok:false,error:'请从当前大厅操作'})
            try {
              const result=await hallSettings(mainHome,req.method==='POST' ? await readJsonBody(req) : undefined)
              return sendJson(res,200,result)
            } catch (e) {
              const code=['SETTINGS_INVALID','SETTINGS_BUSY','SETTINGS_STALE'].includes(e.code) ? e.code : 'SETTINGS_FAILED'
              return sendJson(res,code==='SETTINGS_INVALID'?400:code==='SETTINGS_FAILED'?500:409,
                {ok:false,code,error:code==='SETTINGS_FAILED'?'无法读写插件总设置，请检查权限。':e.message})
            }
          }
          if (owner) { await (owner.ensure?.() ?? owner.ready); if (!lastUrl || lastOwner !== owner.ownerPid) void publish() }
          if (route.startsWith('/studio/')) return await studio.serve(req,res,route,readJsonBody,sendJson)
          if ((route === '/hall/updates' || route === '/hall/doctor') && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            if (!fromPage(req)) return sendJson(res,403,{ok:false,error:'请从当前大厅操作'})
            const target = route === '/hall/updates' ? updates : doctor
            const result = await target.dispatch(await readJsonBody(req),{source:'ui'})
            return sendJson(res,result?.ok === false ? 400 : 200,result)
          }
          if (route === '/roles' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            return sendJson(res, 200, await roles.dispatch(await readJsonBody(req)))
          }
          if (route === '/health' && req.method === 'GET') {
            return sendJson(res, 200, { ok: true, mode: 'main', mainHome, failures, studio:studio.status() })
          }
          if (route === '/pick-directory' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            const body = await readJsonBody(req)
            const picked = await pickNativeDirectory(body.initialDir || '', body.title || '选择工作目录')
            return sendJson(res, 200, picked)
          }
          if (route === '/templates' && req.method === 'GET') {
            const svc = await resolveTenantServices(req, {
              tenantId: url.searchParams.get('tenantId'),
              accountId: url.searchParams.get('accountId'),
            })
            return sendJson(res, 200, {
              ok: true,
              templates: svc.registry.listTemplates(),
              externalToolGateTemplates: readExternalToolGateTemplates(svc.registry.mainHome),
            })
          }
          if (route === '/templates/save' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const saved = svc.registry.saveTemplate(body.name, body.template || body)
            return sendJson(res, 200, { ok: true, template: saved, templates: svc.registry.listTemplates() })
          }
          if (route === '/templates/save-from-space' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetMainHome = svc.registry.mainHome
            const space = svc.registry.get(body.spaceId)
            if (!space) return sendJson(res, 404, { ok: false, error: `未找到工作空间: ${body.spaceId}` })
            const tplName = String(body.name || `${space.name}模板`).trim()
            const appSettings = body.includeAppSettings !== false
              ? captureSpaceAppSettings({ mainHome: targetMainHome, spaceId: space.id })
              : null
            const poolBindings = captureSpacePoolBindings(targetMainHome, space.id)
            const saved = svc.registry.saveTemplate(tplName, {
              ...space,
              description: typeof body.description === 'string' ? body.description : '',
              sourceSpaceId: space.id,
              sourceSpaceName: space.name,
              appSettings,
              ...(poolBindings.length ? { poolBindings } : {}),
            })
            return sendJson(res, 200, { ok: true, template: saved, templates: svc.registry.listTemplates() })
          }
          if (route === '/templates/delete' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const resDel = svc.registry.deleteTemplate(body.name)
            return sendJson(res, 200, { ...resDel, templates: svc.registry.listTemplates() })
          }
          if (route === '/templates/export' && req.method === 'GET') {
            const svc = await resolveTenantServices(req, {
              tenantId: url.searchParams.get('tenantId'),
              accountId: url.searchParams.get('accountId'),
            })
            const key = String(url.searchParams.get('name') || url.searchParams.get('scenarioId') || '').trim()
            const format = String(url.searchParams.get('format') || 'json').trim()
            const exported = svc.registry.exportPortableTemplate(key, format)
            return sendJson(res, 200, {
              ok: true,
              format: exported.format,
              filename: exported.filename,
              contentType: exported.contentType,
              content: exported.content,
              template: exported.template,
            })
          }
          if (route === '/templates/instantiate' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const enforceRoot = Boolean(svc.tenantScope?.enforceRoot && svc.tenantScope?.workspacesRoot)

            const assertTenantDir = (rawDir) => {
              if (!enforceRoot) return path.resolve(String(rawDir || ''))
              try {
                return assertPathWithinTenant(svc.tenantScope.workspacesRoot, rawDir)
              } catch (err) {
                throw httpError(403, 'path_escape_forbidden', String(err?.message || 'path escape blocked'))
              }
            }

            let resolvedTpl = null
            if (body.template !== undefined && body.template !== null) {
              const portableIn = typeof body.template === 'string'
                ? parseTemplateText(body.template, body.format || 'auto')
                : scenarioToWorkspaceTemplate(body.template)
              resolvedTpl = svc.registry.normalizeTemplatePayload(
                portableIn.name || portableIn.id,
                portableTemplateToRegistryPayload(portableIn, { builtIn: false, source: 'custom' }),
              )
            } else {
              const lookupKey = String(body.templateName || body.scenarioId || '').trim()
              if (!lookupKey) {
                throw httpError(400, 'missing_template', 'scenarioId, templateName, or template is required')
              }
              resolvedTpl = svc.registry.getTemplate(lookupKey)
              if (!resolvedTpl) {
                throw httpError(404, 'template_not_found', `未找到工作空间模板: ${lookupKey}`)
              }
            }

            const isPlainObject = (val) => {
              if (val === null || typeof val !== 'object' || Array.isArray(val)) return false
              const proto = Object.getPrototypeOf(val)
              return proto === Object.prototype || proto === null
            }

            const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

            const validateDirString = (val, fieldName) => {
              if (typeof val !== 'string' || val.trim() === '') {
                throw httpError(400, 'invalid_path', `${fieldName} must be a non-empty string`)
              }
              if (URL_SCHEME_RE.test(val.trim())) {
                throw httpError(400, 'invalid_path', `${fieldName} must not be a URL`)
              }
              return val
            }

            const validateOptionalDir = (val, fieldName) => {
              if (val === undefined || val === null || val === '') return ''
              return validateDirString(val, fieldName)
            }

            const validateOptionalExtraDirs = (val, fieldName) => {
              if (val === undefined || val === null) return null
              if (!Array.isArray(val)) {
                throw httpError(400, 'invalid_path', `${fieldName} must be an array of non-empty strings`)
              }
              for (const elem of val) {
                validateDirString(elem, `${fieldName} entries`)
              }
              return val
            }

            const assertSafeDesktopDir = (rawDir, fieldName) => {
              if (rawDir.includes('\0')) {
                throw httpError(400, 'invalid_path', `${fieldName} must not contain NUL bytes`)
              }
            }

            if (body.createOpts !== undefined && body.createOpts !== null && !isPlainObject(body.createOpts)) {
              throw httpError(400, 'invalid_input', 'createOpts must be a plain object')
            }
            const createOpts = body.createOpts ?? null

            const topPrimaryDir = validateOptionalDir(body.primaryDir, 'primaryDir')
            const topExtraDirs = validateOptionalExtraDirs(body.extraDirs, 'extraDirs')
            const nestedPrimaryDir = validateOptionalDir(createOpts?.primaryDir, 'createOpts.primaryDir')
            const nestedExtraDirs = validateOptionalExtraDirs(createOpts?.extraDirs, 'createOpts.extraDirs')

            if (enforceRoot) {
              if (topPrimaryDir) assertTenantDir(topPrimaryDir)
              if (topExtraDirs) {
                for (const d of topExtraDirs) assertTenantDir(d)
              }
              if (nestedPrimaryDir) assertTenantDir(nestedPrimaryDir)
              if (nestedExtraDirs) {
                for (const d of nestedExtraDirs) assertTenantDir(d)
              }
            } else {
              if (topPrimaryDir) assertSafeDesktopDir(topPrimaryDir, 'primaryDir')
              if (topExtraDirs) {
                for (const d of topExtraDirs) assertSafeDesktopDir(d, 'extraDirs')
              }
              if (nestedPrimaryDir) assertSafeDesktopDir(nestedPrimaryDir, 'createOpts.primaryDir')
              if (nestedExtraDirs) {
                for (const d of nestedExtraDirs) assertSafeDesktopDir(d, 'createOpts.extraDirs')
              }
            }

            const scenarioId = String(body.scenarioId || resolvedTpl.scenarioId || resolvedTpl.id || slugifyTemplateId(resolvedTpl.name)).trim()
            const portableTemplate = scenarioToWorkspaceTemplate({ ...resolvedTpl, id: scenarioId, env: {} })
            const activeSpaces = svc.registry.list({ includeArchived: false })
            let space = activeSpaces.find((s) => s.scenarioId === scenarioId)
              || activeSpaces.find((s) => s.templateRef === resolvedTpl.name && resolvedTpl.name === scenarioId)
              || null
            let created = false

            if (!space) {
              const safeSlug = slugifyTemplateId(scenarioId)
              const requestedPrimaryDir = topPrimaryDir || nestedPrimaryDir || ''
              const targetPrimaryDir = requestedPrimaryDir
                ? assertTenantDir(requestedPrimaryDir)
                : assertTenantDir(
                    enforceRoot
                      ? path.join(svc.tenantScope.workspacesRoot, `scenario-${safeSlug}`)
                      : path.join(svc.registry.mainHome, 'workspaces', `scenario-${safeSlug}`),
                  )
              const requestedExtraDirs = topExtraDirs ?? nestedExtraDirs ?? []
              const extraDirs = requestedExtraDirs.map((d) => assertTenantDir(d))
              fs.mkdirSync(targetPrimaryDir, { recursive: true })
              for (const d of extraDirs) fs.mkdirSync(d, { recursive: true })

              const spaceName = String(body.name || portableTemplate.titleZh || resolvedTpl.name || scenarioId).trim()
              space = svc.registry.create({
                ...resolvedTpl,
                name: spaceName,
                primaryDir: targetPrimaryDir,
                extraDirs,
                templateRef: resolvedTpl.name,
                scenarioId,
                creationMode: 'template',
              })
              created = true
              try {
                const gen = generateSpaceProfile({
                  space,
                  mainHome: svc.registry.mainHome,
                  hostMainHome: svc.registry.hostMainHome || mainHome,
                  createSnapshot: false,
                  allSpaces: svc.registry.list({ includeArchived: true }),
                  installAnchor: config?.installAnchor,
                })
                const regPatch = {}
                if (gen?.isolatedPortsChanged && gen.isolatedPorts) {
                  regPatch.isolatedPorts = gen.isolatedPorts
                }
                if (gen?.officialProvidersSynced?.changed && gen.officialProvidersSynced.nextModels) {
                  regPatch.models = gen.officialProvidersSynced.nextModels
                }
                if (Object.keys(regPatch).length > 0) {
                  space = svc.registry.update(space.id, regPatch)
                }
                finishCreation({
                  registry: svc.registry,
                  mainHome: svc.registry.mainHome,
                  hostMainHome: svc.registry.hostMainHome || mainHome,
                  space,
                  input: {
                    ...resolvedTpl,
                    creationMode: 'template',
                    templateRef: resolvedTpl.name,
                  },
                  installAnchor: config?.installAnchor,
                })
              } catch (err) {
                ctx.logger?.warn?.('[%s] instantiate generateSpaceProfile skipped for %s: %s', name, space.id, err?.message || err)
              }
            }

            try {
              svc.scenarioCatalog.bindToWorkspace(scenarioId, space)
            } catch (err) {
              ctx.logger?.warn?.('[%s] instantiate scenario bind skipped for %s: %s', name, scenarioId, err?.message || err)
            }

            let started = false
            let startError = null
            if (body.autoStart === true) {
              try {
                await svc.hostManager.start(space.id)
                started = true
              } catch (err) {
                startError = String(err?.message || err)
                ctx.logger?.warn?.('[%s] instantiate autoStart failed for %s: %s', name, space.id, startError)
              }
            } else {
              const rt = svc.hostManager.getStatus(space.id)
              started = ['running', 'keepalive'].includes(rt?.state)
            }

            if (space?.id) ensureSpaceUpgradeRoute(space.id)
            return sendJson(res, 200, {
              ok: true,
              created,
              space,
              template: portableTemplate,
              started,
              ...(startError ? { startError } : {}),
              launchUrl: `/${name}/space-proxy/${encodeURIComponent(space.id)}/`,
              scenarioPrompt: portableTemplate.promptZh || portableTemplate.promptEn || '',
            })
          }
          if (route === '/catalog' && req.method === 'GET') {
            const svc = await resolveTenantServices(req, {
              tenantId: url.searchParams.get('tenantId'),
              accountId: url.searchParams.get('accountId'),
            })
            const { ensured } = ensureTenantBootstrap(svc)
            const activeSpaces = ensured.workspaces || svc.registry.list({ includeArchived: false })
            const activeIdSet = new Set(activeSpaces.map((s) => s.id))
            const savedTargets = svc.registry.getAppSettingsSyncTargets().filter((id) => activeIdSet.has(id))
            const effectiveTargets = savedTargets.length > 0 ? savedTargets : activeSpaces.map((s) => s.id)
            // 返回主界面全量可挑白名单源（官方+社区插件含中文标题与说明、MCP、全部模型、Skills、轻量工具、用户自建模板）
            const plugins = collectAllPluginsCatalog(mainHome, config?.installAnchor)
            const mcpCatalog = hall?.live?.mcp || collectMainMcpCatalog(ctx, mainHome)
            const externalToolGateTemplates = readExternalToolGateTemplates(mainHome)
            const models = hall?.live?.models || await collectAllAvailableModels(ctx, mainHome, config?.installAnchor)
            const skills = hall?.live?.skills || await collectAllAvailableSkills(ctx, mainHome)
            const localTools = listLocalToolsCatalog(mainHome)
            return sendJson(res, 200, {
              ok: true,
              plugins,
              mcp: mcpCatalog,
              models,
              skills,
              localTools,
              mainEnabledLocalTools: svc.registry.getMainEnabledLocalTools(),
              mainLoadedLocalTools: mainLocalToolsLoader?.getLoadedNames?.() || [],
              appSettingsSyncTargets: effectiveTargets,
              tenantScope: publicTenantScope(svc.tenantScope),
              bridgeManagedPlugins: [...BRIDGE_MANAGED_PLUGINS],
              templates: svc.registry.listTemplates(),
              externalToolGateTemplates,
            })
          }
          if (route === '/scenarios' && req.method === 'GET') {
            const svc = await resolveTenantServices(req, {
              tenantId: url.searchParams.get('tenantId'),
              accountId: url.searchParams.get('accountId'),
            })
            const { ensured, seeded } = ensureTenantBootstrap(svc)
            return sendJson(res, 200, {
              ok: true,
              scenarios: seeded.scenarios,
              seededCount: seeded.seededCount,
              defaultWorkspaceId: ensured.workspace?.id || null,
              defaultWorkspace: ensured.workspace || null,
              tenantScope: publicTenantScope(svc.tenantScope),
            })
          }
          if (route === '/scenarios/bind' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const scenarioId = String(body.scenarioId || body.id || '').trim()
            if (!scenarioId) return sendJson(res, 400, { ok: false, error: 'missing scenarioId' })
            let workspace = null
            let createdDefault = false
            if (typeof body.workspaceId === 'string' && body.workspaceId.trim()) {
              workspace = svc.registry.get(body.workspaceId.trim())
              if (!workspace || workspace.archived) {
                if (svc.isCloudScoped) {
                  throw httpError(403, 'cross_tenant_forbidden', 'cross_tenant_forbidden: workspace not accessible in current tenant scope')
                }
                return sendJson(res, 404, { ok: false, error: `未找到工作空间: ${body.workspaceId}` })
              }
            } else {
              const ensured = svc.registry.ensureDefaultWorkspace({
                tenantId: svc.tenantScope?.tenantId || null,
                accountId: svc.tenantScope?.accountId || null,
              })
              workspace = ensured.workspace
              createdDefault = ensured.created
            }
            const scenario = svc.scenarioCatalog.bindToWorkspace(scenarioId, workspace)
            return sendJson(res, 200, {
              ok: true,
              scenario,
              workspace,
              createdDefault,
              tenantScope: publicTenantScope(svc.tenantScope),
            })
          }
          if (route === '/scenarios/custom' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const scenario = svc.scenarioCatalog.upsertCustom(body.scenario || body)
            return sendJson(res, 200, {
              ok: true,
              scenario,
              scenarios: svc.scenarioCatalog.list(),
              tenantScope: publicTenantScope(svc.tenantScope),
            })
          }
          if (route === '/local-tools/main' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            const body = await readJsonBody(req)
            const enabled = registry.setMainEnabledLocalTools(body.enabled || [])
            const syncRes = await mainLocalToolsLoader?.sync?.()
            return sendJson(res, 200, {
              ok: true,
              mainEnabledLocalTools: enabled,
              loaded: syncRes?.loaded || [],
              errors: syncRes?.errors || {},
            })
          }
          if (route === '/local-tools/delete' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            const body = await readJsonBody(req)
            const delRes = deleteLocalToolSource(mainHome, body.name)
            const curMain = registry.getMainEnabledLocalTools().filter((x) => x !== body.name)
            registry.setMainEnabledLocalTools(curMain)
            await mainLocalToolsLoader?.sync?.()
            return sendJson(res, 200, { ...delRes, localTools: listLocalToolsCatalog(mainHome) })
          }
          if (route === '/app-settings/sync-targets' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const requestedIds = Array.isArray(body.spaceIds) ? body.spaceIds : []
            if (svc.isCloudScoped) {
              for (const sid of requestedIds) {
                const sp = svc.registry.get(sid)
                if (!sp || sp.archived) {
                  throw httpError(403, 'cross_tenant_forbidden', `cross_tenant_forbidden: workspace "${sid}" not accessible`)
                }
              }
            }
            const targets = svc.registry.setAppSettingsSyncTargets(requestedIds)
            return sendJson(res, 200, {
              ok: true,
              appSettingsSyncTargets: targets,
              tenantScope: publicTenantScope(svc.tenantScope),
            })
          }
          if (route === '/app-settings/sync' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const spaceIds = Array.isArray(body.spaceIds)
              ? body.spaceIds
              : svc.registry.getAppSettingsSyncTargets()
            if (svc.isCloudScoped) {
              for (const sid of spaceIds) {
                const sp = svc.registry.get(sid)
                if (!sp || sp.archived) {
                  throw httpError(403, 'cross_tenant_forbidden', `cross_tenant_forbidden: workspace "${sid}" not accessible`)
                }
              }
            }
            if (body.saveTargets !== false && Array.isArray(body.spaceIds)) {
              svc.registry.setAppSettingsSyncTargets(body.spaceIds)
            }
            const autoReloadRunning = body.autoReloadRunning === true
            const results = []
            for (const sid of spaceIds) {
              const sp = svc.registry.get(sid)
                if (!sp || sp.archived) {results.push({spaceId:sid,ok:false,error:'Unavailable'}); continue}
                try {
                assertNoResident(svc.registry.mainHome,sid)
                const syncRes = syncAppSettingsFromMain({
                  space: sp,
                  mainHome: svc.registry.mainHome,
                  hostMainHome: svc.registry.hostMainHome || mainHome,
                  installAnchor: installInfo.installAnchor,
                })
                let reloaded = false
                let runtime = svc.hostManager.getStatus(sid)
                if (autoReloadRunning && (runtime.state === 'running' || runtime.state === 'keepalive')) {
                  try {
                    runtime = await svc.hostManager.reload(sid, { safeMode: Boolean(runtime.safeMode) })
                    reloaded = true
                  } catch {results.push({spaceId:sid,name:sp.name,...syncRes,ok:true,reloaded:false,reloadFailed:true});continue}
                }
                results.push({ spaceId: sid, name: sp.name, ok: true, ...syncRes, reloaded, runtime })
              } catch (err) {
                results.push({ spaceId: sid, name: sp.name, ok: false, error: String(err?.message || err) })
              }
            }
            return sendJson(res, 200, {
              ok: true,
              syncedCount: results.filter((r) => r.ok).length,
              results,
              appSettingsSyncTargets: svc.registry.getAppSettingsSyncTargets(),
              tenantScope: publicTenantScope(svc.tenantScope),
            })
          }
          if (route === '/spaces/ensure-default' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const ensured = svc.registry.ensureDefaultWorkspace({
              tenantId: svc.tenantScope?.tenantId || null,
              accountId: svc.tenantScope?.accountId || null,
              ...(typeof body.name === 'string' && body.name.trim() ? { name: body.name.trim() } : {}),
              ...(typeof body.defaultDir === 'string' && body.defaultDir.trim() ? { defaultDir: body.defaultDir.trim() } : {}),
            })
            svc.scenarioCatalog.ensureSeeded({ defaultWorkspace: ensured.workspace })
            return sendJson(res, 200, {
              ok: true,
              created: ensured.created,
              workspace: ensured.workspace,
              workspaces: ensured.workspaces,
              appSettingsSyncTargets: svc.registry.getAppSettingsSyncTargets(),
              tenantScope: publicTenantScope(svc.tenantScope),
            })
          }
          if (route === '/spaces' && req.method === 'GET') {
            const svc = await resolveTenantServices(req, {
              tenantId: url.searchParams.get('tenantId'),
              accountId: url.searchParams.get('accountId'),
            })
            if (url.searchParams.get('noAutoProvision') !== '1') {
              ensureTenantBootstrap(svc)
            }
            await svc.hostManager.refreshActivity()
            const records = svc.registry.list({ includeArchived: true })
            if (url.searchParams.get('runtime') === '1') {
              const spaces = records.map(({ id, name, archived }) => ({ id, name, archived, runtime: svc.hostManager.getStatus(id) }))
              return sendJson(res, 200, { ok: true, spaces, tenantScope: publicTenantScope(svc.tenantScope) })
            }
            const spaces = records.map((s) => ({
              ...s,
              runtime: svc.hostManager.getStatus(s.id),
              dirHealth: svc.registry.checkDirectories(s.id),
              disk: svc.registry.measureSpaceDisk(s.id),
              ledgerSummary: readSpaceLedgerSummary(s),
            }))
            return sendJson(res, 200, { ok: true, spaces, tenantScope: publicTenantScope(svc.tenantScope) })
          }
          if (route === '/spaces/create' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetRegistry = svc.registry
            const targetMainHome = targetRegistry.mainHome
            const modern=!!body.creationMode
            if (body.includeTemplateAppSettings !== false && !['quick', 'copy'].includes(body.creationMode)) {
              const tplName = body.templateRef || (modern ? body.templateName : null)
              const precheckAppSettings = (body.appSettings && typeof body.appSettings === 'object')
                ? body.appSettings
                : (tplName ? targetRegistry.getTemplate(tplName)?.appSettings : null)
              assertNoTenantLinkSpecs(precheckAppSettings, svc.tenantScope)
            }
            const input=modern?prepareCreation({registry:targetRegistry,mainHome:targetMainHome,input:body,installAnchor}):body
            if(modern){
              Object.assign(input,policyPatch(input,input.instancePolicy))
              input.ledger={...input.ledger,autoInit:false}
            }
            const space = targetRegistry.create(input)
            let ledgerInit = null
            if (space.ledger?.autoInit !== false) {
              try {
                ledgerInit = ensureSpaceLedgerInitialized(space)
              } catch {ledgerInit={ok:false,error:'Ledger initialization failed / 台账初始化未完成'}}
            }
            const gen = generateSpaceProfile({
              space,
              mainHome: targetMainHome,
              hostMainHome: targetRegistry.hostMainHome || mainHome,
              createSnapshot: false,
              allSpaces: targetRegistry.list({ includeArchived: true }),
              installAnchor: config?.installAnchor,
            })
            let finalSpace = space
            const createPatch = {}
            if (gen.isolatedPortsChanged && gen.isolatedPorts) {
              createPatch.isolatedPorts = gen.isolatedPorts
            }
            if (gen.officialProvidersSynced?.changed && gen.officialProvidersSynced.nextModels) {
              createPatch.models = gen.officialProvidersSynced.nextModels
            }
            if (Object.keys(createPatch).length > 0) {
              finalSpace = targetRegistry.update(space.id, createPatch)
            }
            let appSettingsApplied = { appliedYaml: false, presetsRestored: 0 }
            if (modern) {
              appSettingsApplied=finishCreation({registry:targetRegistry,mainHome:targetMainHome,hostMainHome:targetRegistry.hostMainHome || mainHome,space:finalSpace,input:body,installAnchor})
            } else if (body.includeTemplateAppSettings !== false) {
              const tplAppSettings = body.appSettings
                || (body.templateRef ? targetRegistry.getTemplate(body.templateRef)?.appSettings : null)
              if (tplAppSettings) {
                appSettingsApplied = applyTemplateAppSettings({
                  mainHome: targetMainHome,
                  spaceId: finalSpace.id,
                  appSettings: tplAppSettings,
                  tenantScope: svc.tenantScope,
                })
              }
            }
            const poolBindingsReplay = await replaySpacePoolBindings({ registry: targetRegistry, mainHome: targetMainHome, space: finalSpace, input: body, installAnchor }).catch(() => ({ applied: [], skipped: [] }))
            if (poolBindingsReplay.applied.length || poolBindingsReplay.skipped.length) {
              appSettingsApplied = { ...appSettingsApplied, poolBindings: poolBindingsReplay }
            }
            if (!['quick','copy'].includes(body.creationMode) && body.seedAbilities===true && !body.templateRef && !body.appSettings) {
              try {appSettingsApplied.abilities=seedAbilities({mainHome:targetMainHome,space:finalSpace})}
              catch {appSettingsApplied.abilities={ok:false}}
            }
            return sendJson(res, 200, { ok: true, space: finalSpace, ledgerInit, manifest: gen.manifest, appSettingsApplied })
          }
          if (route === '/spaces/update' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetRegistry = svc.registry
            const targetMainHome = targetRegistry.mainHome
            const before = targetRegistry.get(body.id)
            if (svc.isCloudScoped && !before) {
              throw httpError(403, 'cross_tenant_forbidden', `cross_tenant_forbidden: workspace "${body.id}" not accessible`)
            }
            assertNoResident(targetMainHome,body.id)
            let space = targetRegistry.update(body.id, body.patch || {})
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            let migration = null
            if (before && before.isolationMode !== space.isolationMode) {
              migration = migrateSpaceIsolationMode({
                mainHome: targetMainHome,
                hostMainHome: targetRegistry.hostMainHome || mainHome,
                space,
                fromMode: before.isolationMode || 'normal',
                toMode: space.isolationMode || 'normal',
                allSpaces: targetRegistry.list({ includeArchived: true }),
                installAnchor: installInfo.installAnchor,
              })
              if (migration.isolatedPortsChanged && migration.isolatedPorts) {
                space = targetRegistry.update(space.id, { isolatedPorts: migration.isolatedPorts })
              }
            } else if (body.patch?.isolationOptions !== undefined) {
              const gen = generateSpaceProfile({
                space,
                mainHome: targetMainHome,
                hostMainHome: targetRegistry.hostMainHome || mainHome,
                createSnapshot: true,
                allSpaces: targetRegistry.list({ includeArchived: true }),
                installAnchor: installInfo.installAnchor,
              })
              if (gen.isolatedPortsChanged && gen.isolatedPorts) {
                space = targetRegistry.update(space.id, { isolatedPorts: gen.isolatedPorts })
              }
            } else if (body.patch?.allowedGroups !== undefined) {
              try {
                syncWhitelistedMcpRowsToSpace({
                  mainHome: targetMainHome,
                  space,
                  installAnchor: installInfo.installAnchor,
                  updateManifest: true,
                })
              } catch {return sendJson(res,409,{ok:false,error:'白名单已保存，连接器更新未完成 / Allowlist saved, connector update failed'})}
            }
            const live = ['running', 'keepalive', 'starting'].includes(svc.hostManager.getStatus(body.id).state)
            return sendJson(res, 200, { ok: true, space, migration, ...reloadStatus(live ? before : null, space) })
          }
          if (route === '/spaces/switch-isolation-mode' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetRegistry = svc.registry
            const targetMainHome = targetRegistry.mainHome
            assertNoResident(targetMainHome,body.id)
            const before = targetRegistry.get(body.id)
            if (!before) return sendJson(res, 404, { ok: false, error: `未找到工作空间: ${body.id}` })
            const targetMode = body.isolationMode === 'isolated' ? 'isolated' : 'normal'
            const patch = { isolationMode: targetMode }
            if (body.isolationOptions && typeof body.isolationOptions === 'object') {
              patch.isolationOptions = body.isolationOptions
            }
            let space = targetRegistry.update(body.id, patch)
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const migration = migrateSpaceIsolationMode({
              mainHome: targetMainHome,
              hostMainHome: targetRegistry.hostMainHome || mainHome,
              space,
              fromMode: before.isolationMode || 'normal',
              toMode: targetMode,
              allSpaces: targetRegistry.list({ includeArchived: true }),
              installAnchor: installInfo.installAnchor,
            })
            if (migration.isolatedPortsChanged && migration.isolatedPorts) {
              space = targetRegistry.update(space.id, { isolatedPorts: migration.isolatedPorts })
            }
            let reloaded = false
            let runtime = svc.hostManager.getStatus(space.id)
            if (body.autoReload && (runtime.state === 'running' || runtime.state === 'keepalive')) {
              runtime = await svc.hostManager.reload(space.id, { safeMode: Boolean(runtime.safeMode) })
              reloaded = true
            }
            return sendJson(res, 200, { ok: true, space, migration, reloaded, needsReload: !reloaded && ['running', 'keepalive'].includes(runtime.state), runtime })
          }
          if (route === '/spaces/syncable-plugin-configs' && req.method === 'GET') {
            const svc = await resolveTenantServices(req, {
              tenantId: url.searchParams.get('tenantId'),
              accountId: url.searchParams.get('accountId'),
            })
            const spaceId = url.searchParams.get('id') || ''
            const space = svc.registry.get(spaceId)
            if (!space) return sendJson(res, 404, { ok: false, error: `未找到工作空间: ${spaceId}` })
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const items = listSyncableMainPluginConfigs({
              mainHome: svc.registry.mainHome,
              hostMainHome: svc.registry.hostMainHome || mainHome,
              space,
              installAnchor: installInfo.installAnchor,
            })
            return sendJson(res, 200, { ok: true, items })
          }
          if (route === '/spaces/sync-plugin-configs' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if(!Array.isArray(body.pluginIds)||!body.pluginIds.length) return sendJson(res,400,{ok:false,error:'请选择要同步的插件 / Select plugins to sync'})
            const svc = await resolveTenantServices(req, body)
            const targetMainHome = svc.registry.mainHome
            assertNoResident(targetMainHome,body.id)
            const space = svc.registry.get(body.id)
            if (!space) return sendJson(res, 404, { ok: false, error: `未找到工作空间: ${body.id}` })
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const syncRes = syncPluginConfigsFromMain({
              mainHome: targetMainHome,
              hostMainHome: svc.registry.hostMainHome || mainHome,
              space,
              pluginIds: Array.isArray(body.pluginIds) ? body.pluginIds : [],
              syncCordisConfig: body.syncCordisConfig !== false,
              syncPluginData: body.syncPluginData !== false,
              installAnchor: installInfo.installAnchor,
            })
            return sendJson(res, 200, { ...syncRes, needsReload: syncRes.changed && ['running', 'keepalive'].includes(svc.hostManager.getStatus(space.id).state) })
          }
          if (route === '/spaces/sync-credentials-snapshot' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetMainHome = svc.registry.mainHome
            assertNoResident(targetMainHome,body.id)
            const space = svc.registry.get(body.id)
            if (!space) return sendJson(res, 404, { ok: false, error: `未找到工作空间: ${body.id}` })
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const spaceHome = path.join(path.resolve(targetMainHome), 'workspaces', space.id)
            const snapRes = snapshotCredentialsFromMain({
              mainPath: path.join(path.resolve(targetMainHome), '.credentials.yaml'),
              localPath: path.join(spaceHome, '.credentials.local.yaml'),
              mode: body.mode === 'overwrite' ? 'overwrite' : 'merge',
              installAnchor: installInfo.installAnchor,
            })
            return sendJson(res, 200, snapRes)
          }
          if (route === '/spaces/refresh-isolated-assets' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetMainHome = svc.registry.mainHome
            assertNoResident(targetMainHome,body.id)
            const space = svc.registry.get(body.id)
            if (!space) return sendJson(res, 404, { ok: false, error: `未找到工作空间: ${body.id}` })
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const refRes = refreshIsolatedAssetsFromMain({
              mainHome: targetMainHome,
              hostMainHome: svc.registry.hostMainHome || mainHome,
              space,
              allSpaces: svc.registry.list({ includeArchived: true }),
              installAnchor: installInfo.installAnchor,
            })
            return sendJson(res, 200, { ...refRes, needsReload: ['running', 'keepalive'].includes(svc.hostManager.getStatus(space.id).state) })
          }
          if (route === '/spaces/start' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            ensureTenantBootstrap(svc)
            const result = await svc.hostManager.start(body.id, { safeMode: Boolean(body.safeMode) })
            ensureSpaceUpgradeRoute(body.id)
            return sendJson(res, 200, { ok: true, runtime: result })
          }
          if (route === '/spaces/close-tab' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const result = await svc.hostManager.closeTab(body.id, {
              force: Boolean(body.force),
              immediate: Boolean(body.immediate),
            })
            return sendJson(res, 200, result)
          }
          if (route === '/spaces/metrics' && req.method === 'GET') {
            const svc = await resolveTenantServices(req, {
              tenantId: url.searchParams.get('tenantId'),
              accountId: url.searchParams.get('accountId'),
            })
            const metrics = await svc.hostManager.sampleSpacesMetrics()
            return sendJson(res, 200, { ok: true, metrics, sampledAt: new Date().toISOString() })
          }
          if (route === '/events' && req.method === 'GET') {
            await rejectInTenantMode(req, route)
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const mcpCatalog = env.collectMcpCatalog()
            const mainStatus = hall?.mainStatus || { state: hall ? 'stopped' : 'running' }
            const mainFailure = hall ? (hall.mainFailure || (mainStatus.state !== 'running' ? readPersistedMainFailure(mainHome) : null)) : null
            const result = scanWorkspaceEvents({
              mainHome,
              registry,
              hostManager,
              mcpCatalog,
              installAnchor: installInfo.installAnchor,
              mainFailure,
              mainStatus,
            })
            return sendJson(res, 200, { ok: true, ...result })
          }
          if (route === '/events/resolve' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            const body = await readJsonBody(req)
            if (body.spaceId) assertNoResident(mainHome,body.spaceId)
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const mainStatus = hall?.mainStatus || { state: hall ? 'stopped' : 'running' }
            const mainFailure = hall ? (hall.mainFailure || (mainStatus.state !== 'running' ? readPersistedMainFailure(mainHome) : null)) : null
            const result = await resolveWorkspaceEvent({
              mcpCatalog:env.collectMcpCatalog(),
              fromApprovalCenter: true,
              eventId: body.eventId,
              actionId: body.actionId,
              actionLabel: body.actionLabel || '',
              eventMeta: body.eventMeta || {},
              spaceId: body.spaceId,
              payload: body.payload || {},
              mainHome,
              registry,
              hostManager,
              installAnchor: installInfo.installAnchor,
              rollbackFn: rollbackLastProfileSnapshot,
              mainFailure,
              mainStatus,
              startMain: hall?.startMain,
            })
            return sendJson(res, result.ok ? 200 : 400, result)
          }
          if (route === '/main-rescue' && req.method === 'GET') {
            await rejectInTenantMode(req, route)
            const mainStatus = hall?.mainStatus || { state: hall ? 'stopped' : 'running' }
            const mainFailure = hall ? (hall.mainFailure || (mainStatus.state !== 'running' ? readPersistedMainFailure(mainHome) : null)) : readPersistedMainFailure(mainHome)
            const data = inspectMainRescue({
              mainHome,
              logsDir: hall?.logsDir || '',
              mainStatus,
              mainFailure,
            })
            return sendJson(res, 200, { ok: true, canStartMain: typeof hall?.startMain === 'function', ...data })
          }
          if (route === '/main-rescue/toggle-plugin' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            const body = await readJsonBody(req)
            const result = toggleMainPlugin({ mainHome, pkgName: body.pkgName, enabled: body.enabled })
            return sendJson(res, 200, result)
          }
          if (route === '/main-rescue/restore-backup' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            const body = await readJsonBody(req)
            const result = restoreMainBackup({ mainHome, backupId: body.backupId })
            return sendJson(res, 200, result)
          }
          if (route === '/main-rescue/start-main' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            if (typeof hall?.startMain !== 'function') {
              return sendJson(res, 400, { ok: false, error: '仅独立大厅模式下支持直接拉起主界面' })
            }
            const status = await hall.startMain({ show: true })
            return sendJson(res, 200, { ok: true, status, message: '已尝试启动主界面' })
          }
          if (route === '/events/reset-dismissed' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            registry.resetDismissedEvents()
            return sendJson(res, 200, { ok: true })
          }
          if (route === '/events/history/clear' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            registry.clearEventHistory()
            return sendJson(res, 200, { ok: true })
          }
          if (route === '/doctor/reports' && req.method === 'GET') {
            await rejectInTenantMode(req, route)
            const filterSpaceId = url.searchParams.get('spaceId') || ''
            const limit = Number(url.searchParams.get('limit') || 100)
            const reports = listDoctorReports(mainHome, { spaceId: filterSpaceId || null, limit })
            const latestReport = reports.length > 0 ? getDoctorReport(mainHome, reports[0].reportId) : null
            return sendJson(res, 200, {
              ok: true,
              reportsDir: resolveDoctorReportsDir(mainHome),
              reports,
              latestReport,
            })
          }
          if (route === '/doctor/report' && req.method === 'GET') {
            await rejectInTenantMode(req, route)
            const rid = url.searchParams.get('id') || ''
            const report = getDoctorReport(mainHome, rid)
            if (!report) return sendJson(res, 404, { ok: false, error: `未找到体检报告: ${rid}` })
            return sendJson(res, 200, { ok: true, report })
          }
          if (route === '/doctor/run' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            const body = await readJsonBody(req)
            if (body.autoFix || body.fixActions) return sendJson(res,400,{ok:false,error:'体检只记录事实，不执行修复'})
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const mcpCatalog = env.collectMcpCatalog()
            const report = await runSpaceDoctor({
              mainHome,
              registry,
              hostManager,
              mcpCatalog,
              installAnchor: installInfo.installAnchor,
              spaceId: body?.spaceId || null,
              source: 'ui',
              persist: true,
            })
            const reports = listDoctorReports(mainHome, { limit: 100 })
            return sendJson(res, 200, { ok: true, report, reports, reportsDir: resolveDoctorReportsDir(mainHome) })
          }
          if (route === '/doctor/reports/delete' && req.method === 'POST') {
            await rejectInTenantMode(req, route)
            const body = await readJsonBody(req)
            const resDel = deleteDoctorReport(mainHome, body?.reportId || null)
            const reports = listDoctorReports(mainHome, { limit: 100 })
            return sendJson(res, resDel.ok ? 200 : 400, { ...resDel, reports })
          }
          if (route === '/team-board' && req.method === 'GET') {
            const svc = await resolveTenantServices(req, {
              tenantId: url.searchParams.get('tenantId'),
              accountId: url.searchParams.get('accountId'),
            })
            const { ensured } = ensureTenantBootstrap(svc)
            const includeArchived = url.searchParams.get('includeArchived') === '1'
            const aliases = svc.teamBoard.listAliases().map((a) => ({
              ...a,
              spaceRuntimeState: svc.hostManager.getStatus(a.spaceId).state,
            }))
            const tasks = svc.teamBoard.listTasks({ includeArchived })
            const settings = svc.teamBoard.getSettings()
            const spaces = svc.registry.list({ includeArchived: false })
            const effectiveBySpace = {}
            for (const sp of spaces) effectiveBySpace[sp.id] = svc.teamBoard.resolveEffectiveSettings(sp.id)
            return sendJson(res, 200, {
              ok: true,
              aliases,
              tasks,
              settings,
              effectiveBySpace,
              defaultWorkspaceId: ensured.workspace?.id || null,
              tenantScope: publicTenantScope(svc.tenantScope),
            })
          }
          if (route === '/team-board/settings/global' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const settings = svc.teamBoard.updateGlobalSettings(body?.settings || body || {})
            return sendJson(res, 200, { ok: true, settings, tenantScope: publicTenantScope(svc.tenantScope) })
          }
          if (route === '/team-board/settings/space' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const resUpd = svc.teamBoard.updateSpaceSettings(body?.spaceId, body?.override || {},{replace:true})
            return sendJson(res, 200, { ok: true, ...resUpd, tenantScope: publicTenantScope(svc.tenantScope) })
          }
          if (route === '/team-board/tasks/create' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const ownerSp = body?.ownerSpaceId ? svc.registry.get(body.ownerSpaceId) : null
            if (svc.isCloudScoped && body?.ownerSpaceId && !ownerSp) {
              throw httpError(403, 'cross_tenant_forbidden', `cross_tenant_forbidden: workspace "${body.ownerSpaceId}" not accessible`)
            }
            const task = svc.teamBoard.createTask({
              ...body,
              ownerSpaceName: ownerSp?.name || body?.ownerSpaceName || null,
            })
            return sendJson(res, 200, { ok: true, task, tasks: svc.teamBoard.listTasks(), tenantScope: publicTenantScope(svc.tenantScope) })
          }
          if (route === '/team-board/tasks/update' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const ownerSp = body?.patch?.ownerSpaceId ? svc.registry.get(body.patch.ownerSpaceId) : null
            if (svc.isCloudScoped && body?.patch?.ownerSpaceId && !ownerSp) {
              throw httpError(403, 'cross_tenant_forbidden', `cross_tenant_forbidden: workspace "${body.patch.ownerSpaceId}" not accessible`)
            }
            const task = svc.teamBoard.updateTask(body?.id || body?.taskId, {
              ...(body?.patch || {}),
              ...(ownerSp ? { ownerSpaceName: ownerSp.name } : {}),
            })
            return sendJson(res, 200, { ok: true, task, tasks: svc.teamBoard.listTasks(), tenantScope: publicTenantScope(svc.tenantScope) })
          }
          if (route === '/team-board/tasks/archive-completed' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const resArch = svc.teamBoard.archiveCompletedTasks()
            return sendJson(res, 200, { ...resArch, tasks: svc.teamBoard.listTasks(), tenantScope: publicTenantScope(svc.tenantScope) })
          }
          if (route === '/team-board/aliases/remove' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const resRem = svc.teamBoard.removeAlias(body?.alias)
            return sendJson(res, 200, { ...resRem, aliases: svc.teamBoard.listAliases(), tenantScope: publicTenantScope(svc.tenantScope) })
          }
          if (route === '/spaces/keepalive' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            if (svc.isCloudScoped && !svc.registry.get(body.id)) {
              throw httpError(403, 'cross_tenant_forbidden', `cross_tenant_forbidden: workspace "${body.id}" not accessible`)
            }
            assertNoResident(svc.registry.mainHome, body.id)
            const space = svc.registry.update(body.id, { keepAlive: Boolean(body.keepAlive) })
            return sendJson(res, 200, { ok: true, space, tenantScope: publicTenantScope(svc.tenantScope) })
          }
          if (route === '/spaces/stop' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            if (!body.force) {
              const activity = await svc.hostManager.inspectSpaceActivity(body.id)
              if (activity.hasBlockingWork) {
                return sendJson(res, 200, {
                  ok: false,
                  blocked: true,
                  reason: activity.scheduledTasks.length > 0 && !activity.busy && activity.activeJobs.length === 0 ? 'scheduled-tasks' : 'busy',
                  activity,
                  status: svc.hostManager.getStatus(body.id),
                })
              }
            }
            const result = !body.force && svc.hostManager.closeTab ? await svc.hostManager.closeTab(body.id,{immediate:true}) : await svc.hostManager.stop(body.id, { force: Boolean(body.force) })
            return sendJson(res, 200, result)
          }
          if (route === '/spaces/reload' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const result = await svc.hostManager.reload(body.id, { safeMode: body.safeMode })
            return sendJson(res, 200, { ok: true, runtime: result })
          }
          if (route === '/spaces/apply-template' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetMainHome = svc.registry.mainHome
            const spaceId = String(body.id || body.spaceId || '').trim()
            const templateName = String(body.templateName || body.name || '').trim()
            if (!spaceId || !templateName) {
              return sendJson(res, 400, { ok: false, error: '缺少空间 ID 或模板名称' })
            }
            const installInfo = resolveDshInstall({ ctx, installAnchor: config?.installAnchor })
            const inst = svc.hostManager.instances.get(spaceId)
            assertNoResident(targetMainHome,spaceId)
            const resApply = applyTemplateConfigurationToSpace({
              mainHome: targetMainHome,
              registry: svc.registry,
              spaceId,
              templateName,
              applyAppSettings: body.applyAppSettings !== false,
              installAnchor: installInfo.installAnchor,
              mcpProxyUrl: owner || hall ? svc.hostManager.getMcpProxyUrl() : resolveMainMcpProxyUrl(),
              mcpProxyToken: inst?.mcpProxyToken || '',
            })
            const rtBefore = svc.hostManager.getStatus(spaceId)
            const isLive = ['running', 'keepalive'].includes(rtBefore.state)
            let reloadedRuntime = null
            if (isLive && body.autoReload === true) {
              reloadedRuntime = await svc.hostManager.reload(spaceId)
            }
            return sendJson(res, 200, {
              ...resApply,
              needsReload: isLive && !reloadedRuntime,
              reloaded: Boolean(reloadedRuntime),
              ...(reloadedRuntime ? { runtime: reloadedRuntime } : {}),
            })
          }
          if (route === '/spaces/clone' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetMainHome = svc.registry.mainHome
            const space = svc.registry.clone(body.sourceId, body.overrides || {})
            // Q12：克隆时完整复刻原空间的独占插件、独立直连 MCP 与独立 App 设置
            try {
              const captured = captureSpaceAppSettings({ mainHome: targetMainHome, spaceId: body.sourceId })
              generateSpaceProfile({ space, mainHome: targetMainHome, hostMainHome: svc.registry.hostMainHome || mainHome, createSnapshot: false })
              applyTemplateAppSettings({ mainHome: targetMainHome, spaceId: space.id, appSettings: captured, tenantScope: svc.tenantScope })
            } catch {}
            return sendJson(res, 200, { ok: true, space })
          }
          if (route === '/spaces/archive' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            if (svc.isCloudScoped && !svc.registry.get(body.id)) {
              throw httpError(403, 'cross_tenant_forbidden', `cross_tenant_forbidden: workspace "${body.id}" not accessible`)
            }
            if (body.archived) {
              await svc.hostManager.assertInterruptible(body.id, true)
              await svc.hostManager.stop(body.id)
            }
            assertNoResident(svc.registry.mainHome,body.id)
            const space = svc.registry.setArchived(body.id, Boolean(body.archived))
            return sendJson(res, 200, { ok: true, space })
          }
          if (route === '/spaces/delete' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            if (svc.isCloudScoped) {
              const target = svc.registry.get(body.id)
              if (!target) {
                throw httpError(403, 'cross_tenant_forbidden', `cross_tenant_forbidden: workspace "${body.id}" not accessible`)
              }
            }
            await svc.hostManager.assertInterruptible(body.id, true)
            await svc.hostManager.stop(body.id, { force: true })
            assertNoResident(svc.registry.mainHome,body.id)
            const removed = svc.registry.remove(body.id)
            return sendJson(res, 200, removed)
          }
          if (route === '/spaces/relocate' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const before = svc.registry.get(body.id)
            assertNoResident(svc.registry.mainHome,body.id)
            const space = svc.registry.relocateDirectories(body.id, body.relocation || {})
            const live = ['running', 'keepalive', 'starting'].includes(svc.hostManager.getStatus(body.id).state)
            return sendJson(res, 200, { ok: true, space, ...reloadStatus(live ? before : null, space) })
          }
          if (route === '/spaces/rollback' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            assertNoResident(svc.registry.mainHome,body.id)
            const restored = rollbackLastProfileSnapshot(svc.registry.mainHome, body.id)
            return sendJson(res, restored.ok ? 200 : 400, restored)
          }
          if (route === '/spaces/export-template' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const template = svc.registry.exportTemplate(body.id)
            return sendJson(res, 200, { ok: true, template })
          }
          if (route === '/spaces/import-template' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const svc = await resolveTenantServices(req, body)
            const targetMainHome = svc.registry.mainHome
            const createOpts = body.createOpts && typeof body.createOpts === 'object' ? { ...body.createOpts } : null
            if (createOpts && svc.tenantScope?.enforceRoot && svc.tenantScope?.workspacesRoot) {
              try {
                if (createOpts.primaryDir) {
                  assertPathWithinTenant(svc.tenantScope.workspacesRoot, createOpts.primaryDir)
                }
                if (Array.isArray(createOpts.extraDirs)) {
                  for (const extraDir of createOpts.extraDirs) {
                    assertPathWithinTenant(svc.tenantScope.workspacesRoot, extraDir)
                  }
                }
              } catch (err) {
                throw httpError(403, 'path_escape_forbidden', String(err?.message || 'path escape blocked'))
              }
            }
            const sourceInput = typeof body.content === 'string' ? body.content : body.template
            const result = svc.registry.importTemplate(sourceInput, createOpts, body.format || 'auto')
            if (result.createdSpace) {
              try {
                generateSpaceProfile({ space: result.createdSpace, mainHome: targetMainHome, hostMainHome: svc.registry.hostMainHome || mainHome, createSnapshot: false })
                if (result.template?.appSettings) {
                  applyTemplateAppSettings({
                    mainHome: targetMainHome,
                    spaceId: result.createdSpace.id,
                    appSettings: result.template.appSettings,
                    tenantScope: svc.tenantScope,
                  })
                }
              } catch (err) {
                ctx.logger?.warn?.('[%s] import-template profile generation skipped: %s', name, err?.message || err)
              }
            }
            return sendJson(res, 200, { ok: true, ...result })
          }
          return sendJson(res, 404, { ok: false, error: 'not found', route })
        } catch (err) {
          const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500
          return sendJson(res, status, {
            ok: false,
            ...(err?.code ? { code: err.code } : {}),
            error: String(err?.message || err),
          })
        }
      },
    }))

    // 延迟后台自启所有勾选了「长期常驻（keepAlive）」的空间（unref 避免阻塞短命测试进程）
    if (!owner && config?.autoStartKeepAlive !== false) {
      const kaTimer = setTimeout(() => {
        void hostManager.startKeepAliveSpaces().catch(() => {})
      }, 3500)
      if (typeof kaTimer.unref === 'function') kaTimer.unref()
      disposers.push(() => clearTimeout(kaTimer))
    }

    if (owner) void publish()
    if (bridge) {
      let sending = false
      const catalog = async () => {
        if (sending || closed) return
        sending = true
        try {
          const models = await collectAllAvailableModels(ctx,mainHome,installAnchor)
          const roleCatalog = await liveRoleCatalog({ctx,mainHome,models})
          const skills = await collectAllAvailableSkills(ctx,mainHome)
          if (!closed) await bridge({kind:'catalog',models,skills,mcp:env.collectMcpCatalog(),roleCatalog})
        } catch {} finally { sending = false }
      }
      const timer = setInterval(catalog,30000); timer.unref?.(); void catalog()
      disposers.push(()=>clearInterval(timer))
    }
    if (!hall && !failures.length) void Promise.resolve().then(()=>owner?.ready).then(()=>updates.ready?.()).catch(()=>ctx.logger?.warn?.('主端就绪回执未完成'))
    ctx.logger?.info?.('[%s] 主控模式已加载 (mainHome=%s)', name, mainHome)
  }

  return () => {
    const pending = []
    for (const off of disposers.reverse()) {
      try {
        const result = off()
        if (result?.then) pending.push(result)
      } catch {
        // 忽略卸载尾差
      }
    }
    return Promise.allSettled(pending)
  }
}

export default { name, inject, apply }
