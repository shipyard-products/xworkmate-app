// Loaded ONLY by the versioned desktop adapter. This module never starts a
// desktop of its own; all desktop Host operations belong to the official shell.
import { isValidSpaceId } from '../paths.js'
import { nativeLanguage, nativeText } from '../native-language.js'
import { readHallSettings } from './settings.js'

const CHANNEL = 'dsh-workspaces:'
const RUNNING = new Set(['running', 'keepalive'])
const ACTIVE = new Set(['starting', 'running', 'keepalive', 'stopping'])
const validOrigin = origin => {
  if (typeof origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)) return false
  try { return new URL(origin).origin === origin } catch { return false }
}
const live = win => Boolean(win && !win.isDestroyed())
const visible = win => live(win) && win.isVisible() && !win.isMinimized()
function raise(win) {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
function send(wc, event, data) {
  if (live(wc)) wc.send(CHANNEL + event, data)
}
function checkedLaunch({ origin, launchUrl } = {}, invalid) {
  if (!validOrigin(origin) || typeof launchUrl !== 'string' || !launchUrl.startsWith(origin + '/?token=') ||
      !/^http:\/\/127\.0\.0\.1:\d+\/\?token=[\w.~-]{1,1024}={0,2}$/.test(launchUrl)) throw invalid()
  return { origin, launchUrl }
}
const defaultService = async args => (await import('./standalone.js')).startHall(args)

// ipcMain.handle serializes only Error.message. Never forward a Host message,
// path, URL, or stderr; only errors constructed from this catalogue can cross.
const messages = {
  SPACE_LIST: ['无法核对空间状态，请刷新大厅列表。', 'Could not verify workspace status. Refresh the hall list.'],
  SPACE_LINK: ['空间插件目录联接失败。请检查目录权限、占用及旧联接，勿删除项目目录。', 'Workspace plugin junction failed. Check permissions, locks and existing links; do not delete the project.'],
  SPACE_BUSY: ['旧空间仍在运行或退出未确认，请先在大厅核对进程状态。', 'The previous workspace may still be running. Check its status in the hall first.'],
  SPACE_TIMEOUT: ['空间启动超时，请先刷新状态并查看体检记录。', 'Workspace startup timed out. Refresh status and check diagnostics before retrying.'],
  SPACE_EXIT: ['空间进程在启动时退出，请查看体检记录或尝试安全模式。', 'The workspace exited during startup. Check diagnostics or try safe mode.'],
  SPACE_START: ['空间启动失败，请在空间详情查看状态与体检记录。', 'Workspace startup failed. Check status and diagnostics in workspace details.'],
  SPACE_ORIGIN: ['空间启动地址与运行状态不匹配，请刷新大厅列表。', 'Workspace address and runtime state do not match. Refresh the hall list.'],
  SPACE_PAGE: ['空间页面未载入，请检查运行状态后重新打开。', 'Workspace page failed to load. Check status before reopening.'],
  HALL_LOAD: ['独立大厅未载入，请从托盘重试。', 'The independent hall failed to load. Retry from the tray.'],
  MAIN_START: ['主端启动失败，请重试或以官方入口启动。', 'Main startup failed. Retry or use the official startup option.'],
  MAIN_HOST: ['主端进程异常退出，可重新启动。', 'The main Host exited unexpectedly. Restart it.'],
  MAIN_RENDERER: ['主端渲染进程异常，请重新打开主界面。', 'Main renderer failed. Reopen the main window.'],
  MAIN_WEB_BOOT: ['主端页面启动失败，请重新打开主界面。', 'Main page startup failed. Reopen the main window.'],
  MAIN_STOP: ['主端退出未确认，请检查运行状态。', 'Main shutdown is unconfirmed. Check its status.'],
  MAIN_ABORTED: ['主端启动已中止。', 'Main startup was cancelled.'],
}
class DesktopFailure extends Error {
  constructor(code, en) {
    super(`[${code}] ${messages[code][en ? 1 : 0]}`)
    this.code = code
  }
}
function spaceFailure(error) {
  // Older owners relay only the first line of a redacted message, not errno.
  const message = String(error?.message || '').slice(0, 500)
  if (/dsh-isolated-workspaces junction|\b(?:EPERM|EACCES)\b.*\b(?:symlink|junction)\b/i.test(message)) return 'SPACE_LINK'
  if (/拒绝重复启动|尚未确认退出|空间正在工作|未确认空间进程已退出/.test(message)) return 'SPACE_BUSY'
  if (/启动超时|操作超时|启动时限/.test(message)) return 'SPACE_TIMEOUT'
  if (/提前退出/.test(message)) return 'SPACE_EXIT'
  return 'SPACE_START'
}

const redact = text => String(text || '')
  .replace(/\?(?:token|ticket|code|auth|key)=\S+/gi, '?***')
  .replace(/\b(Bearer|Basic)\s+\S+/ig, '$1 …')
  .replace(/\b(token|ticket|api[_-]?key|password|cookie|secret|authorization)\s*[:=]\s*\S+/ig, '$1=…')

function buildFailureDetail(stage, code, error) {
  if (!error) return null
  const rawMessage = typeof error === 'string' ? error : (error?.message || String(error))
  const summary = redact(rawMessage).split(/\r?\n/)[0].trim().slice(0, 320)
  const parts = []
  if (rawMessage) parts.push(redact(rawMessage).trim())
  if (error && typeof error === 'object') {
    if (typeof error.diagnostic === 'string' && error.diagnostic.trim()) parts.push(redact(error.diagnostic).trim())
    else if (typeof error.stack === 'string' && error.stack.trim()) parts.push(redact(error.stack).trim())
  }
  const detail = parts.join('\n\n').slice(0, 8000)
  return { stage: String(stage || 'startup'), code: String(code || 'MAIN_START'), summary, detail, at: new Date().toISOString() }
}

export function createDesktop(native, startHall = defaultService) {
  let service, shell, hall, timer, closing, loading, refreshPending, stopping, starting
  let onMainScreen = false, activeId, sidebar = 0, rows = [], epoch = 0, revision = 0
  let failure, failureDetail, reporting, ready, rejectReady, installed = false
  const spaces = new Map(), loadingSpaces = new Map()
  const t = (zh, en) => nativeText(zh, en, native.locale())
  const unavailable = () => Error(t('桌面当前不可操作，请完成官方更新或稍后重试。', 'The desktop is unavailable. Finish the official update or try again later.'))
  const invalid = () => Error(t('桌面请求来源或工作空间无效。', 'Invalid desktop request source or workspace.'))
  const problem = code => new DesktopFailure(code, nativeLanguage(native.locale()) === 'en')
  const blocked = () => closing || native.busy() || native.blocked()
  function guard() { if (blocked() || !service) throw unavailable() }
  function status() {
    const facts = native.facts()
    const state = stopping ? 'stopping' : facts ? 'running' : starting ? 'starting' : 'stopped'
    return { ok: true, state, ...(facts ?? {}), ...(failure && { code: failure.code, error: failure.message }) }
  }
  function report(notify = true) {
    if (closing || !service || (!notify && reporting)) return
    const snapshot = {
      ...status(),
      ...(failureDetail ? { failureDetail } : {}),
      ...(native.logsDir ? { logsDir: native.logsDir } : {}),
    }
    // Notify before invoking stop, but never hold a Host shutdown hostage to
    // an in-flight borrowed tool call or the management server.
    // Send the state change immediately. A broken dependency must not hold
    // newer states in a queue behind a timed-out notification.
    const notice = (async () => service.mainChanged(snapshot))().catch(() => {
      console.warn('desktop: management state notification unavailable')
    }).finally(() => { if (reporting === notice) reporting = undefined })
    reporting = notice
    if (notify) changed()
  }
  function broadcast(event, data) {
    send(hall?.webContents, event, data)
    send(native.mainWindow()?.webContents, event, data)
    for (const item of spaces.values()) send(item.view.webContents, event, data)
  }
  function changed() {
    if (closing) return
    native.relabel()
    broadcast('changed')
  }
  function snapshot() {
    return rows.map(({ id, name, state }) => ({ id, name, state }))
  }
  async function refresh() {
    if (!service || closing) return
    refreshPending ??= (async () => {
      let source
      try { source = await service.list() } catch { throw problem('SPACE_LIST') }
      if (!Array.isArray(source) || closing) throw problem('SPACE_LIST')
      const next = source.filter(sp => sp && !sp.archived && isValidSpaceId(sp.id)).map(sp => ({
        id: sp.id, name: String(sp.name || sp.id).replace(/[\x00-\x1f]/g, ' ').slice(0, 120),
        state: String(sp.state), busy: Boolean(sp.busy), scheduled: Number(sp.scheduledCount) > 0,
        origin: sp.origin, safeMode: Boolean(sp.safeMode), allowMainControl: sp.allowMainControl === true,
      }))
      if (JSON.stringify(rows) === JSON.stringify(next)) return
      rows = next
      for (const [id, item] of spaces) {
        const current = rows.find(sp => sp.id === id)
        if (!current || !ACTIVE.has(current.state) || (current.origin && current.origin !== item.origin)) removeSpace(id)
      }
      changed()
    })().finally(() => { refreshPending = undefined })
    return refreshPending
  }
  async function registered(id) {
    if (!isValidSpaceId(id)) throw invalid()
    await refresh()
    guard()
    const row = rows.find(sp => sp.id === id)
    if (!row) throw problem('SPACE_LIST')
    return row
  }
  function layout() {
    if (!live(shell)) return
    const [width, height] = shell.getContentSize()
    const target = spaces.get(activeId)?.view
    const margin = target && sidebar ? Math.min(sidebar, Math.max(0, width - 320)) : 0
    for (const { view } of spaces.values()) {
      if (view !== target) view.setVisible(false)
      else {
        view.setBounds({ x: 0, y: 0, width, height })
        view.setVisible(true)
      }
    }
    if (hall) {
      hall.setVisible(!target || sidebar > 0)
      hall.setBounds({ x: margin, y: 0, width: width - margin, height })
    }
    shell.setTitle(target ? `${rows.find(sp => sp.id === activeId)?.name || activeId} · DeepSeek Harness` : 'DeepSeek Harness')
  }
  function activate(id, width = 0) {
    guard()
    activeId = id
    sidebar = width
    onMainScreen = false
    const primary = native.primary()
    if (live(primary)) primary.hide()
    layout()
    raise(shell)
    const view = id && !width ? spaces.get(id)?.view : hall
    view?.webContents.focus()
    broadcast('active-changed', id || 'main')
  }
  function removeSpace(id) {
    const item = spaces.get(id)
    if (!item) return
    spaces.delete(id)
    if (live(shell)) shell.contentView.removeChildView(item.view)
    if (live(item.view.webContents)) item.view.webContents.close()
    if (activeId === id) {
      activeId = undefined
      sidebar = 0
      layout()
      if (!closing && !onMainScreen) broadcast('active-changed', 'main')
      // Main-first can open a space before a hall view has ever existed.
      if (!hall && !blocked() && visible(shell)) ensureHall().catch(warn)
      else send(hall?.webContents, 'navigate', { sidebar: false, subView: 'home' })
    }
  }
  function createView(kind, origin, id) {
    const partition = id ? `persist:dsh-space-${id}` : 'dsh-workspace-hall'
    const partitionSession = native.session.fromPartition(partition)
    const allowed = (wc, permission, requestingOrigin, details) => Boolean(id && !blocked() && activeId === id &&
      wc === spaces.get(id)?.view.webContents && visible(shell) && (!requestingOrigin || requestingOrigin === origin) &&
      wc.getURL().startsWith(origin + '/') && details?.isMainFrame !== false &&
      (permission === 'clipboard-sanitized-write' || permission === 'audioCapture' ||
        (permission === 'media' && (details?.mediaType === 'audio' || details?.mediaTypes?.join() === 'audio'))))
    partitionSession.setPermissionCheckHandler(allowed)
    partitionSession.setPermissionRequestHandler((wc, permission, answer, details) => {
      let ok = false
      try { ok = allowed(wc, permission, undefined, details) && new URL(details.requestingUrl).origin === origin } catch {}
      answer(ok)
    })
    const view = new native.WebContentsView({ webPreferences: {
      partition, preload: native.appPreload, sandbox: true, contextIsolation: true,
      nodeIntegration: false, webSecurity: true, webviewTag: false,
      additionalArguments: [`--dsh-hall-view=${kind}`],
    } })
    const wc = view.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    const restrict = (event, legacyUrl) => {
      try { if (new URL(event.url ?? legacyUrl).origin === origin && !blocked()) return } catch {}
      event.preventDefault()
    }
    wc.on('will-navigate', restrict)
    wc.on('will-redirect', restrict)
    wc.on('render-process-gone', () => {
      if (closing) return
      if (id && spaces.get(id)?.view === view) removeSpace(id)
      else if (view === hall) {
        rejectReady?.(invalid())
        shell.contentView.removeChildView(view)
        hall = undefined
        if (live(wc)) wc.close()
        if (!blocked()) ensureHall().catch(warn)
      }
    })
    view.setVisible(false)
    // Hall stays above the current view only when the sidebar is exposed.
    shell.contentView.addChildView(view)
    if (id && hall) shell.contentView.addChildView(hall)
    return view
  }
  async function ensureHall() {
    if (loading) return loading
    if (live(hall?.webContents)) return
    loading = (async () => {
      let deadline
      try {
        const url = service.freshUrl ? service.freshUrl() : service.url
        if (!validOrigin(service.origin) || typeof url !== 'string' || !url.startsWith(service.origin + '/#') || !new URL(url).hash) throw invalid()
        hall = createView('hall', service.origin)
        // A successful loadURL only confirms the HTML, not the ticket exchange,
        // JS/CSS boot graph or that the client actually mounted the hall.
        const mounted = new Promise((resolve, reject) => {
          ready = resolve
          rejectReady = reject
        })
        const expired = new Promise((_, reject) => { deadline = setTimeout(() => reject(unavailable()), 20000) })
        await Promise.race([Promise.all([mounted, hall.webContents.loadURL(url)]), expired])
        layout()
      } catch {
        if (hall) {
          shell.contentView.removeChildView(hall)
          if (live(hall.webContents)) hall.webContents.close()
          hall = undefined
        }
        throw problem('HALL_LOAD')
      } finally {
        clearTimeout(deadline)
        ready = rejectReady = undefined
      }
    })().finally(() => { loading = undefined })
    return loading
  }
  async function showHall(id, width) {
    guard()
    const request = ++revision
    await ensureHall()
    if (request !== revision) return { ok: true }
    const sidebar = id && spaces.has(id) ? Math.round(Math.min(480, Math.max(40, Number.isFinite(width) ? width : 240))) : 0
    activate(sidebar ? id : undefined, sidebar)
    send(hall.webContents, 'navigate', { subView: 'home', sidebar: !!sidebar, nativeSidebar: !!sidebar, ...(sidebar && { spaceId: id }) })
    return { ok: true }
  }
  async function loadSpace(id, safeMode) {
    const row = await registered(id)
    let result, launch
    try { result = await service.open(id, safeMode === true ? { safeMode: true } : {}) }
    catch (error) { throw problem(spaceFailure(error)) }
    guard()
    try { launch = checkedLaunch(result, invalid) } catch { throw problem('SPACE_ORIGIN') }
    const current = await registered(row.id)
    if (!RUNNING.has(current.state) || current.origin !== launch.origin ||
        launch.origin === service.origin || launch.origin === native.facts()?.origin ||
        (result.id && result.id !== id)) throw problem('SPACE_ORIGIN')
    const old = spaces.get(id)
    if (old && live(old.view.webContents) && old.launchUrl === launch.launchUrl) return
    if (old) removeSpace(id)
    let view
    try {
      view = createView('space', launch.origin, id)
      spaces.set(id, { view, ...launch })
      await view.webContents.loadURL(launch.launchUrl)
      if (spaces.get(id)?.view !== view || new URL(view.webContents.getURL()).origin !== launch.origin) throw invalid()
    } catch {
      if (spaces.get(id)?.view === view) removeSpace(id)
      throw problem('SPACE_PAGE')
    }
  }
  async function open(id, safeMode = false) {
    guard()
    const request = ++revision
    let operation = loadingSpaces.get(id)
    if (!operation) {
      operation = loadSpace(id, safeMode).finally(() => loadingSpaces.delete(id))
      loadingSpaces.set(id, operation)
    }
    await operation
    if (request === revision && spaces.has(id)) activate(id)
    await refresh()
    return { ok: true, activeId }
  }
  function sender(event) {
    guard()
    const wc = event.sender, frame = event.senderFrame
    if (!live(wc) || !frame || frame !== wc.mainFrame) throw invalid()
    if (wc === native.mainWindow()?.webContents && frame.url.startsWith('dsh-app://app/') && frame.origin === 'dsh-app://app') return { kind: 'main' }
    if (wc === hall?.webContents && frame.origin === service.origin && frame.url.startsWith(service.origin + '/')) return { kind: 'hall' }
    for (const [id, item] of spaces) {
      if (item.view.webContents === wc && frame.origin === item.origin && frame.url.startsWith(item.origin + '/')) return { kind: 'space', id }
    }
    throw invalid()
  }
  async function handle(event, action, value, flag) {
    const source = sender(event)
    try {
      if (action === 'ready' && source.kind === 'hall') {
        ready?.()
        return { ok: true }
      }
      if (action === 'list' || action === 'refresh') {
        await refresh()
        return action === 'list' ? snapshot() : { ok: true, count: rows.length }
      }
      if (action === 'tabs') return { ok: true, activeId: onMainScreen ? 'main' : activeId || 'main', openIds: [...spaces.keys()] }
      if (action === 'main' && value === 'status') return status()
      if (source.kind === 'space') {
        const row = await registered(source.id)
        if (!visible(shell) || source.id !== activeId || !RUNNING.has(row.state) ||
            row.origin !== spaces.get(source.id)?.origin || sender(event).id !== source.id) throw invalid()
        if (action === 'main' && value !== 'start' && (row.safeMode || !row.allowMainControl)) throw invalid()
      }
      if (action === 'main') return await onMain(value, { show: true })
      if (action === 'hall') return await showHall(source.id, value)
      if (action === 'open') return await open(value, flag === true && source.kind !== 'space')
      if (source.kind === 'space' && value !== source.id) throw invalid()
      if (action === 'close' && isValidSpaceId(value)) {
        removeSpace(value)
        return { ok: true }
      }
      if (action === 'reload') {
        await registered(value)
        await ensureHall()
        send(hall.webContents, 'request-reload', value)
        return { ok: true }
      }
      throw invalid()
    } catch (error) {
      if (error instanceof DesktopFailure) throw error
      throw Error(t('桌面操作未完成，请返回工作空间大厅查看状态。', 'Desktop action failed. Check the status in Workspace Hall.'))
    }
  }
  function warn(error) {
    if (!blocked()) native.dialog.showErrorBox('DeepSeek Harness', error instanceof DesktopFailure ? error.message : t('操作未完成。请在工作空间大厅查看状态及待确认任务。', 'Action failed. Check the status and pending requests in Workspace Hall.'))
  }
  function stop() {
    if (stopping) return stopping
    if (!starting && !native.facts() && !live(native.mainWindow()) && !failure) return Promise.resolve()
    ++epoch
    const pending = starting
    stopping = Promise.resolve().then(async () => {
      await Promise.all([native.stop(), pending?.catch(() => {})])
      if (native.facts()) throw Error('Desktop Host still running')
      onMainScreen = false
    }).catch(() => {
      failure = problem('MAIN_STOP')
      throw failure
    }).finally(() => { stopping = undefined; report() })
    report()
    return stopping
  }
  async function start(show, official = false) {
    // Re-check both conditions after each wait: queued concurrent restarts
    // must never race the same controller or invalidate one another's epoch.
    while (stopping || starting) await (stopping ?? starting)
    if (!official) guard()
    if (native.busy()) throw unavailable()
    if (native.facts() && (!show || (onMainScreen && visible(native.primary())))) {
      if (show) raise(native.primary())
      return
    }
    const attempt = ++epoch
    failure = undefined
    failureDetail = undefined
    starting = Promise.resolve().then(async () => {
      if (epoch !== attempt) throw unavailable()
      await native.start(show)
      if (epoch !== attempt || !native.facts()) throw unavailable()
      if (show) mainFocused()
    }).catch((err) => {
      if (epoch === attempt) {
        failure = problem('MAIN_START')
        failureDetail = failureDetail || buildFailureDetail('startup', 'MAIN_START', err)
      }
      throw failure || problem('MAIN_ABORTED')
    }).finally(() => { starting = undefined; report() })
    report()
    return starting
  }
  async function onMain(action, opts = {}) {
    if (action === 'status') return status()
    guard()
    if (!['stop', 'start', 'restart'].includes(action)) throw invalid()
    if (action !== 'start') await stop()
    if (action !== 'stop') await start(opts.show === true || opts.background === false)
    return status()
  }
  function mainFocused() {
    ++revision
    const switched = !onMainScreen
    onMainScreen = true
    if (live(shell)) shell.hide()
    if (switched && !closing) broadcast('active-changed', 'main')
  }
  function focusCurrent() {
    if (onMainScreen && live(native.primary())) return false
    if (!blocked() && live(shell)) {
      if (spaces.has(activeId) || (live(hall?.webContents) && !loading)) {
        raise(shell)
        broadcast('active-changed', activeId || 'main')
      }
      else if (!starting) showHall().catch(warn)
    }
    return true
  }
  function failed(stage, err) {
    if (blocked() || !service) return false
    if (!stopping) {
      const code = stage === 'host' ? 'MAIN_HOST' : stage === 'renderer' ? 'MAIN_RENDERER' : stage === 'web-boot' ? 'MAIN_WEB_BOOT' : 'MAIN_START'
      failure = problem(code)
      failureDetail = buildFailureDetail(stage, code, err) || { stage: String(stage || 'startup'), code, summary: failure.message, detail: failure.message, at: new Date().toISOString() }
      const restore = onMainScreen && visible(native.primary())
      stop().then(() => { if (restore && !blocked()) return showHall() }).catch(warn)
    }
    return true
  }
  function menu() {
    if (!service || blocked()) return []
    const en = nativeLanguage(native.locale()) === 'en'
    const item = (zh, text, callback) => ({ label: en ? text : zh, click: () => Promise.resolve().then(() => { guard(); return callback() }).catch(warn) })
    const list = rows.map(sp => ({
      label: `${RUNNING.has(sp.state) ? '●' : '○'} ${sp.name.replaceAll('&', '&&')}`,
      submenu: [
        item('打开工作空间', 'Open workspace', () => open(sp.id)),
        RUNNING.has(sp.state) ? item('关闭工作空间', 'Stop workspace', async () => {
          await registered(sp.id)
          await service.stop(sp.id)
          removeSpace(sp.id)
          await refresh()
        }) : item('仅在后台启动', 'Start in background', async () => {
          await registered(sp.id)
          try { await service.start(sp.id) } catch (error) { throw problem(spaceFailure(error)) }
          await refresh()
        }),
      ],
    }))
    return [
      { type: 'separator' },
      item('工作空间大厅', 'Workspace Hall', () => showHall()),
      ...(list.length ? [{ label: en ? 'Workspaces' : '工作空间', submenu: list }] : []),
      item('打开主界面', 'Open main app', () => onMain('start', { show: true })),
      ...(native.facts() || starting ? [item('只退出主界面', 'Quit main app only', () => onMain('stop'))] : []),
    ]
  }
  async function inspectQuit(inspect) {
    const [host, spacesNow] = await Promise.all([inspect, service?.list({inspect:true}) ?? []])
    return {
      activeTasks: Boolean(host?.activeTasks || spacesNow.some(sp => ACTIVE.has(sp.state) && sp.busy)),
      scheduledTasks: Boolean(host?.scheduledTasks || spacesNow.some(sp => ACTIVE.has(sp.state) && sp.scheduledCount>0)),
    }
  }
  async function policy() {
    if (live(shell)) shell.hide()
    if (!native.busy()) {
      await start(true, true)
      native.policyFocus()
    }
  }
  // Main-process only. No approval IPC or renderer-controlled buttons/response.
  let prompting = false
  async function approvePeer(sourceId, detail) {
    guard()
    if (prompting || !isValidSpaceId(sourceId) || typeof detail !== 'string' ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(detail)) throw invalid()
    prompting = true
    try {
      const signal = AbortSignal.timeout(110000)
      const options = {
        type: 'warning', title: t('工作空间大厅 · 逐次审批', 'Workspace Hall · One-time approval'),
        message: t(`来源空间 ${sourceId} 请求执行以下操作`, `Workspace ${sourceId} requests this operation`),
        detail, buttons: [t('拒绝', 'Deny'), t('允许一次', 'Allow once')],
        defaultId: 0, cancelId: 0, noLink: true, signal,
      }
      const parent = visible(shell) ? shell : native.primary()
      const result = visible(parent) ? await native.dialog.showMessageBox(parent, options) : await native.dialog.showMessageBox(options)
      return result?.response === 1 && !signal.aborted && !blocked()
    } finally { prompting = false }
  }
  async function boot() {
    if (native.mandatory()) throw unavailable()
    let mainFirst = false
    try { mainFirst = !!native.mainHome && readHallSettings(native.mainHome).startup === 'main' }
    catch { console.warn('desktop: invalid hall settings, using hall startup') }
    service = await startHall({ mainHome: native.mainHome, installAnchor: native.installAnchor, executablePath: native.executablePath, logsDir: native.logsDir, onMain,
      approvePeer: typeof native.dialog?.showMessageBox === 'function' ? approvePeer : undefined })
    if (native.busy() || closing || !validOrigin(service.origin)) {
      if (closing) await service.close({ all: true })
      throw unavailable()
    }
    native.ipcMain.handle(CHANNEL + 'hall', handle)
    installed = true
    shell = new native.BrowserWindow({
      title: 'DeepSeek Harness', width: 1280, height: 820, minWidth: 520, minHeight: 600,
      show: false, frame: true, autoHideMenuBar: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true },
    })
    shell.on('resize', layout)
    shell.on('focus', native.onFocus)
    shell.on('session-end', native.sessionEnd)
    shell.on('close', event => {
      if (native.busy() || closing) return
      event.preventDefault()
      if (native.mandatory()) return native.policyFocus()
      native.closeWindow(() => { if (live(shell)) shell.hide() })
    })
    shell.on('closed', () => { if (!closing && !native.busy()) native.quit() })
    // The owner and hidden shell must exist in both modes (IPC, tray, quit).
    // Defer the hall renderer in main-first mode: no flash, no mount timeout
    // on the critical path, and no duplicate Host on a failed main startup.
    if (mainFirst && !blocked()) {
      try { await start(true) } catch { onMainScreen = false /* status() retains the safe cause */ }
    }
    if (!onMainScreen && !blocked()) {
      await ensureHall()
      if (!blocked() && !onMainScreen && !activeId) activate()
    }
    await refresh().catch(() => {})
    if (closing) return
    report()
    timer = setInterval(() => {
      if (blocked()) return
      refresh().catch(() => {})
      report(false)
    }, 3000)
    timer.unref?.()
  }
  function close(all) {
    closing ??= Promise.resolve().then(async () => {
      clearInterval(timer)
      rejectReady?.(unavailable())
      if (installed) native.ipcMain.removeHandler(CHANNEL + 'hall')
      for (const id of spaces.keys()) removeSpace(id)
      if (live(hall?.webContents)) hall.webContents.close()
      if (live(shell)) shell.destroy()
      await service?.close({ all })
    })
    return closing
  }
  return {
    boot, close, onMain, mainFocused, focusCurrent, failed, menu, inspectQuit, policy,
    ensureOfficial: () => start(true, true),
    visibleWindow: () => visible(shell) ? shell : undefined,
    get stopping() { return Boolean(stopping) },
    get mainEnv() {
      return service && !closing ? {
        DSH_HALL_ORIGIN: service.origin, DSH_HALL_OWNER: '1',
        ...(service.mainEnv?.DSH_HALL_LINK && { DSH_HALL_LINK: service.mainEnv.DSH_HALL_LINK }),
      } : {}
    },
  }
}
