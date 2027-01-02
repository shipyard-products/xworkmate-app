/**
 * 工作空间大厅「监测中心」（原「变更事件与审批中心」）。
 *
 * 自动扫描主界面与各工作空间之间的运行异常与联动差异，生成待处理事件，
 * 全部交由用户在大厅显式确认后执行（绝不静默删插件或强改配置）：
 * 0. 主界面启动/运行故障或主端配置档案损坏 → 展示脱敏报错、支持一键重试启动或前往主界面救援
 * 1. 主界面移除/停用了被某工作空间复用的插件 → 保留为空间独立副本 / 从空间移除 / 忽略
 * 2. 主界面存在新的未启用或已接通 MCP → 一键加入指定空间共享池或空间直连 / 忽略
 * 3. 某工作空间安装了主界面没有的独占插件 → 确认仅保留在空间 / 忽略
 * 4. 某工作空间配置了空间独有直连 MCP → 确认仅留在本空间 / 忽略
 * 5. 工作空间绑定的目录丢失或已移动 → 提示前往重新定位
 * 6. 工作空间配置了已启用的定时任务但未开启长期常驻 → 一键为该空间开启长期常驻保活
 */

import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readJsonSafe, shortHash } from './fs-utils.js'
import {
  addDirectMcpToSpace,
  collectAllPluginsCatalog,
  collectMainConfiguredMcpServers,
  generateSpaceProfile,
  readMainProfileManifest,
  readSpaceDirectMcpServers,
  readSpaceExclusivePlugins,
} from './generator.js'
import { readSpaceScheduledTasks } from './host-manager.js'
import { roleEvents, approveRoleGroups } from './roles.js'
import { subscriptionEvents, resolveSubscriptionEvent } from './studio/subscriptions.js'
import { resolveDshInstall, resolveMainProfileDir, resolveMainProfileName, resolveSpaceHome } from './paths.js'

/**
 * 扫描并生成当前所有待审批的跨主界面/跨空间联动事件列表。
 * @param {object} opts
 * @param {string} opts.mainHome
 * @param {import('./registry.js').WorkspaceRegistry} opts.registry
 * @param {import('./host-manager.js').SpaceHostManager} opts.hostManager
 * @param {object} [opts.mcpCatalog]
 * @param {string | null} [opts.installAnchor]
 */
export function scanWorkspaceEvents(opts) {
  const { mainHome, registry, hostManager, mcpCatalog, installAnchor = null, mainFailure = null, mainStatus = null } = opts
  const installInfo = resolveDshInstall({ installAnchor })
  const mainProfileName = resolveMainProfileName(mainHome)
  let mainProfile = { pkgPath: path.join(resolveMainProfileDir(mainHome), 'package.json'), exists: false, dependencies: {}, bundles: [], fingerprint: 'corrupt' }
  let mainProfileError = ''
  try {
    mainProfile = readMainProfileManifest(mainHome)
  } catch (err) {
    mainProfileError = String(err?.message || err)
  }
  const mainBundlesSet = new Set(mainProfile.bundles)
  const mainDepsSet = new Set(Object.keys(mainProfile.dependencies || {}))
  let allPlugins = []
  try { allPlugins = collectAllPluginsCatalog(mainHome, installInfo.installAnchor) } catch {}
  const officialSet = new Set(allPlugins.filter((p) => p.source === 'official').map((p) => p.id))
  let mainMcpConfigured = []
  try { mainMcpConfigured = collectMainConfiguredMcpServers(mainHome, installInfo.installAnchor) } catch {}
  const connectedMcpSet = new Set((mcpCatalog?.servers || []).filter((s) => s.connected).map((s) => s.server))
  const dismissed = new Set(registry.getDismissedEventIds())

  const spaces = registry.list({ includeArchived: false })
  const events = []

  const pushEvent = (evt) => {
    if (dismissed.has(evt.id)) return
    events.push(evt)
  }

  // 0a. 主界面档案损坏告警（绝不连坐监测中心或空间列表崩溃）
  if (mainProfileError) {
    pushEvent({
      id: `main-profile-corrupt:${shortHash(mainProfileError, 6)}`,
      category: 'main-runtime',
      severity: 'danger',
      spaceId: null,
      spaceName: '主界面',
      title: `主界面配置档案损坏，无法读取 profiles/${mainProfileName}/package.json`,
      detail: `${mainProfileError}。工作空间仍可在大厅中正常使用；请切换到「主界面救援」恢复配置备份。`,
      actions: [
        { id: 'open-main-rescue', label: '前往主界面救援', style: 'primary' },
        { id: 'dismiss', label: '忽略', style: 'ghost' },
      ],
    })
  }

  // 0b. 独立大厅捕获的主界面启动/运行失败告警
  if (mainFailure && mainStatus?.state !== 'running') {
    const code = String(mainFailure.code || 'MAIN_START')
    const summary = String(mainFailure.summary || mainFailure.detail || '主界面未能正常启动')
    pushEvent({
      id: `main-runtime-failure:${code}:${shortHash(`${mainFailure.at || ''}|${summary}`, 6)}`,
      category: 'main-runtime',
      severity: 'danger',
      spaceId: null,
      spaceName: '主界面',
      payload: { code, stage: mainFailure.stage || 'startup' },
      title: `主界面启动或运行异常 [${code}]`,
      detail: `${summary}。独立大厅与各工作空间可继续使用；可先查看「主界面救援」中的崩溃日志、停用可疑插件或回滚配置备份后再重试。`,
      actions: [
        { id: 'open-main-rescue', label: '前往主界面救援', style: 'primary' },
        { id: 'retry-main', label: '尝试启动主界面', style: 'ghost' },
        { id: 'dismiss', label: '忽略', style: 'ghost' },
      ],
    })
  }

  for (const sp of spaces) {
    const spaceHome = resolveSpaceHome(mainHome, sp.id)
    if (!sp.archived) {
      try { events.push(...subscriptionEvents(opts, sp)) } catch {
        pushEvent({ id: `subscription-data:${sp.id}`, category: 'settings-subscription', severity: 'warning',
          spaceId: sp.id, spaceName: sp.name, title: `${sp.name} · 无法检查订阅`,
          detail: '请到空间详情核对设置差异和档案。未自动覆盖配置。', actions: [{id:'open-details', label:'核对空间'}] })
      }
    }
    try { for (const evt of roleEvents(mainHome, sp)) pushEvent({ ...evt, payload: { groups: evt.additions } }) } catch (err) {
      pushEvent({ id: `role-data:${sp.id}`, category: 'role', severity: 'warning', spaceId: sp.id, spaceName: sp.name,
        title: `${sp.name} · 无法读取角色申请`, detail: String(err.message), actions: [{ id: 'open-details', label: '核对配置' }] })
    }
    const checkDirs = [sp.primaryDir, ...(Array.isArray(sp.extraDirs) ? sp.extraDirs : [])].filter(Boolean)
    const missingDirs = checkDirs.filter((d) => !fs.existsSync(d))
    const dirHealth = { ok: missingDirs.length === 0, missingDirs }

    // 1. 绑定目录丢失告警
    if (!dirHealth.ok) {
      pushEvent({
        id: `dir-missing:${sp.id}:${shortHash(dirHealth.missingDirs.join('|'), 6)}`,
        category: 'directory',
        severity: 'danger',
        spaceId: sp.id,
        spaceName: sp.name,
        title: `空间「${sp.name}」有 ${dirHealth.missingDirs.length} 个绑定目录丢失`,
        detail: `缺失路径：${dirHealth.missingDirs.join('，')}。请前往详情页重新定位目录。`,
        actions: [
          { id: 'open-details', label: '前往重新定位', style: 'primary' },
          { id: 'dismiss', label: '忽略', style: 'ghost' },
        ],
      })
    }

    // 2. 主界面移除了某空间仍在复用的插件（Q14；仅在主端档案完好时检测，避免主端损坏误报）
    if (!mainProfileError) for (const pkgName of sp.plugins || []) {
      if (officialSet.has(pkgName)) continue
      if (mainBundlesSet.has(pkgName) || mainDepsSet.has(pkgName)) continue
      const spacePkgDir = path.join(spaceHome, 'profiles', 'web', 'node_modules', ...pkgName.split('/'))
      const hasLocalCopy = fs.existsSync(spacePkgDir)
      pushEvent({
        id: `main-plugin-removed:${sp.id}:${pkgName}`,
        category: 'plugin',
        severity: 'warning',
        spaceId: sp.id,
        spaceName: sp.name,
        payload: { pkgName },
        title: `主界面已移除插件「${pkgName}」，但空间「${sp.name}」仍在使用`,
        detail: hasLocalCopy
          ? '可选择将该插件从本空间复用名单移除，或保留为空间独立副本（不影响其他空间）。'
          : '主界面已不再包含该插件依赖；建议从空间复用名单移除，或在空间官方「插件市场」单独重新安装。',
        actions: [
          { id: 'remove-space-plugin', label: '从空间白名单移除', style: 'danger' },
          { id: 'dismiss', label: '保持现状（知晓并忽略）', style: 'ghost' },
        ],
      })
    }

    // 3. 空间通过官方入口新安装了主界面没有的独占插件
    const exclusivePlugins = readSpaceExclusivePlugins({ mainHome, spaceId: sp.id })
    for (const ep of exclusivePlugins) {
      if (mainBundlesSet.has(ep.name) || mainDepsSet.has(ep.name)) continue
      pushEvent({
        id: `space-exclusive-plugin:${sp.id}:${ep.name}`,
        category: 'exclusive-plugin',
        severity: 'info',
        spaceId: sp.id,
        spaceName: sp.name,
        payload: { pkgName: ep.name },
        title: `空间「${sp.name}」新安装了独占插件「${ep.name}」`,
        detail: '当前仅在该工作空间生效，主界面未受影响。重载空间时将自动保留。',
        actions: [
          { id: 'dismiss', label: '确认仅留在本空间', style: 'primary' },
          { id: 'remove-exclusive-plugin', label: '从该空间彻底移除', style: 'danger' },
        ],
      })
    }

    // 4. 空间依赖的主 Host 共享 MCP 在主界面已断开/禁用 → 可一键转为本空间独立直连
    const directMcp = readSpaceDirectMcpServers({ mainHome, spaceId: sp.id, installAnchor: installInfo.installAnchor, includeDisabled:true })
    for (const grp of sp.isolationMode === 'isolated' ? [] : sp.allowedGroups || []) {
      if (typeof grp !== 'string' || !grp.startsWith('mcp:')) continue
      const srvName = grp.slice(4)
      if (!srvName || connectedMcpSet.has(srvName) || directMcp[srvName]) continue
      const mainCfgItem = mainMcpConfigured.find((x) => x.server === srvName)
      if (!mainCfgItem || !mainCfgItem.config) continue
      pushEvent({
        id: `main-mcp-offline:${sp.id}:${srvName}`,
        category: 'mcp',
        severity: 'warning',
        spaceId: sp.id,
        spaceName: sp.name,
        payload: { serverName: srvName },
        title: `共享 MCP「${srvName}」在主界面未启用，但空间「${sp.name}」已勾选它`,
        detail: '可一键将该 MCP 配置导入到本空间独立直连（不影响主界面保持关闭），或从空间共享池名单中移除。',
        actions: [
          { id: 'convert-mcp-direct', label: '转为本空间独立直连', style: 'primary' },
          { id: 'remove-space-mcp', label: '从空间白名单移除', style: 'danger' },
          { id: 'dismiss', label: '忽略', style: 'ghost' },
        ],
      })
    }

    // 5. 空间内有启用的定时任务但尚未开启「长期常驻」→ 提醒开启常驻防止关闭后漏跑
    const schedTasks = readSpaceScheduledTasks(mainHome, sp.id)
    if (schedTasks.length > 0 && !sp.keepAlive) {
      pushEvent({
        id: `schedule-keepalive:${sp.id}:${schedTasks.length}`,
        category: 'schedule',
        severity: 'info',
        spaceId: sp.id,
        spaceName: sp.name,
        payload: { count: schedTasks.length },
        title: `空间「${sp.name}」有 ${schedTasks.length} 个启用的定时任务，但未开启长期常驻`,
        detail: `定时任务：${schedTasks.map((t) => t.title).slice(0, 3).join('、')}。开启「长期常驻」后，关闭窗口时将自动留在后台保活执行定时任务。`,
        actions: [
          { id: 'enable-keepalive', label: '为该空间开启长期常驻', style: 'primary' },
          { id: 'dismiss', label: '暂不开启', style: 'ghost' },
        ],
      })
    }

    // 6. 空间上次启动异常崩溃告警
    const rt = hostManager?.getStatus?.(sp.id)
    // 仅在管理器明确记录了终止原因时作为「上次异常退出」告警；旧版本升级后管理器为空（无任何运行态）不虚构崩溃。
    if (rt && rt.state === 'crashed' && (rt.lastError || rt.exitCode || rt.terminationReason)) {
      pushEvent({
        id: `space-crashed:${sp.id}:${shortHash(String(rt.lastError || rt.exitCode || ''), 6)}`,
        category: 'runtime',
        severity: 'danger',
        spaceId: sp.id,
        spaceName: sp.name,
        title: `空间「${sp.name}」上次运行异常退出`,
        detail: String(rt.lastError || `退出码 ${rt.exitCode}`) + '。可尝试以安全模式启动或一键回滚至上一份配置快照。',
        actions: [
          { id: 'retry-start', label: '重新启动空间', style: 'primary' },
          { id: 'rollback-space', label: '回滚上一份快照', style: 'ghost' },
          { id: 'dismiss', label: '忽略', style: 'ghost' },
        ],
      })
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    total: events.length,
    events,
    history: typeof registry.getEventHistory === 'function' ? registry.getEventHistory(100) : [],
  }
}

/**
 * 执行用户在审批中心对某条事件做出的决策，并永久写入过往审批历史记录以便追溯。
 */
export async function resolveWorkspaceEvent(opts) {
  const {
    eventId,
    actionId,
    spaceId,
    payload = {},
    mainHome,
    registry,
    hostManager,
    installAnchor = null,
    rollbackFn,
  } = opts
  let actionLabel = actionId, eventMeta = {}

  const recordHistory = (res, fallbackSpaceName = null) => {
    try {
      if (typeof registry.recordEventHistory === 'function') {
        const sp = spaceId ? registry.get(spaceId) : null
        registry.recordEventHistory({
          eventId,
          spaceId: spaceId || eventMeta.spaceId || null,
          spaceName: eventMeta.spaceName || fallbackSpaceName || sp?.name || null,
          category: eventMeta.category || 'general',
          severity: eventMeta.severity || 'info',
          title: eventMeta.title || eventId || '变更审批操作',
          actionId,
          actionLabel: actionLabel || actionId,
          message: res?.message || '',
        })
      }
    } catch {
      // 历史记录失败不阻断审批结果
    }
    return res
  }

  if (String(eventId).startsWith('settings-subscription:') || String(actionId).startsWith('subscription-')) {
    return resolveSubscriptionEvent(opts)
  }
  if (actionId === 'approve-role-groups') {
    if (opts.fromApprovalCenter !== true) throw Error('请由用户在审批中心确认具体工具组')
    return recordHistory(approveRoleGroups({ mainHome, registry, spaceId, eventId, payload }))
  }
  // Never trust a cached action, client-supplied audit label or arbitrary configuration.
  const current = scanWorkspaceEvents(opts).events.find(e=>e.id===eventId && e.spaceId===spaceId)
  const action = current?.actions?.find(a=>a.id===actionId)
  if (!action || (actionId !== 'dismiss' && !isDeepStrictEqual(current.payload ?? {},payload) &&
      !(actionId==='enable-keepalive' && isDeepStrictEqual(payload,{})))) {
    throw Error('审批已失效或操作不匹配，请刷新 / Stale or mismatched event')
  }
  eventMeta = current
  actionLabel = action.label
  if (actionId === 'dismiss') {
    registry.dismissEvent(eventId)
    return recordHistory({ ok: true, message: '已标记为已处理/忽略' })
  }

  if (actionId === 'remove-space-plugin' && spaceId && payload.pkgName) {
    const sp = registry.get(spaceId)
    if (!sp) throw new Error('空间不存在')
    const nextPlugins = (sp.plugins || []).filter((p) => p !== payload.pkgName)
    registry.update(spaceId, { plugins: nextPlugins })
    generateSpaceProfile({
      space: registry.get(spaceId),
      mainHome,
      createSnapshot: true,
      installAnchor,
      removePlugins: [payload.pkgName],
    })
    registry.dismissEvent(eventId)
    return recordHistory({ ok: true, message: `已从空间「${sp.name}」彻底移除插件「${payload.pkgName}」`, needsReload: true }, sp.name)
  }

  if (actionId === 'remove-exclusive-plugin' && spaceId && payload.pkgName) {
    const sp = registry.get(spaceId)
    if (!sp) throw new Error('空间不存在')
    const nextPlugins = (sp.plugins || []).filter((p) => p !== payload.pkgName)
    registry.update(spaceId, { plugins: nextPlugins })
    generateSpaceProfile({
      space: registry.get(spaceId),
      mainHome,
      createSnapshot: true,
      installAnchor,
      removePlugins: [payload.pkgName],
    })
    registry.dismissEvent(eventId)
    return recordHistory({ ok: true, message: `已从空间「${sp.name}」彻底移除独占插件「${payload.pkgName}」`, needsReload: true }, sp.name)
  }

  if (actionId === 'convert-mcp-direct' && spaceId && payload.serverName) {
    if (opts.fromApprovalCenter !== true) throw Error('请在审批中心确认直连 / Confirm in the approval center')
    const sp = registry.get(spaceId)
    if (!sp) throw new Error('空间不存在')
    addDirectMcpToSpace({
      mainHome,
      spaceId,
      serverName: payload.serverName,
      installAnchor,
    })
    registry.dismissEvent(eventId)
    return recordHistory({ ok: true, message: `已将 MCP「${payload.serverName}」导入至空间「${sp.name}」独立直连`, needsReload: true }, sp.name)
  }

  if (actionId === 'remove-space-mcp' && spaceId && payload.serverName) {
    const sp = registry.get(spaceId)
    if (!sp) throw new Error('空间不存在')
    const grp = `mcp:${payload.serverName}`
    registry.update(spaceId, { allowedGroups: (sp.allowedGroups || []).filter((g) => g !== grp) })
    registry.dismissEvent(eventId)
    return recordHistory({ ok: true, message: `已从空间「${sp.name}」移除共享 MCP「${payload.serverName}」` }, sp.name)
  }

  if (actionId === 'enable-keepalive' && spaceId) {
    const sp = registry.get(spaceId)
    if (!sp) throw new Error('空间不存在')
    registry.update(spaceId, { keepAlive: true })
    registry.dismissEvent(eventId)
    return recordHistory({ ok: true, message: `已为空间「${sp.name}」开启长期常驻保活` }, sp.name)
  }

  if (actionId === 'retry-main') {
    if (typeof opts.startMain !== 'function') throw new Error('当前环境不支持从大厅直接拉起主界面')
    const st = await opts.startMain({ show: true })
    registry.dismissEvent(eventId)
    return recordHistory({ ok: true, status: st, message: '已尝试重新启动主界面' }, '主界面')
  }

  if (actionId === 'rollback-space' && spaceId && typeof rollbackFn === 'function') {
    const r = rollbackFn(mainHome, spaceId)
    if (!r.ok) throw new Error(r.reason || '回滚失败')
    registry.dismissEvent(eventId)
    if (hostManager) {
      try { await hostManager.reload(spaceId) } catch {
        return recordHistory({ok:true,needsReload:true,message:'已回滚，重新加载失败，请手动重载 / Restored; reload required'})
      }
    }
    return recordHistory({ ok: true, message: `已回滚至快照 ${r.restoredFrom}` })
  }

  if (actionId === 'retry-start' && spaceId && hostManager) {
    const sp = registry.get(spaceId)
    if (!sp) throw new Error('空间不存在')
    let started
    try {
      started = await hostManager.start(spaceId, { safeMode: false })
    } catch (err) {
      throw new Error(`重新启动失败：${String(err?.message || err)}`)
    }
    registry.dismissEvent(eventId)
    return recordHistory({ ok: true, message: `已重新启动空间「${sp.name}」（port=${started?.port ?? '未知'}）` }, sp.name)
  }

  return { ok: false, error: `未知审批动作: ${actionId}` }
}
