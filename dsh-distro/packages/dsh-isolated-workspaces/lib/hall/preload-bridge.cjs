'use strict'
/**
 * 独立沙箱安全预加载桥（`lib/hall/preload-bridge.cjs`）。
 *
 * - 驻留在插件自身目录内，彻底消除对官方 `resources/app/lib/preload-app.cjs` 的磁盘修改；
 * - 严格遵守 Electron `sandbox: true` + `contextIsolation: true`（仅使用 `require('electron')`）；
 * - 主界面窗口通过 `session.defaultSession.registerPreloadScript` 与官方 `preload-app.cjs` 并行加载；
 * - 独立大厅（`hall`）与工作空间（`space`）视图直接将其作为 `webPreferences.preload` 加载。
 */
const el = require('electron')

const mode = process.argv.find(v => /^--dsh-hall-view=(main|hall|space)$/.test(v))
if (mode && process.isMainFrame) {
  const kind = mode.slice(mode.indexOf('=') + 1)
  const request = (action, ...args) => {
    if (
      kind === 'space' &&
      !['list', 'refresh', 'tabs'].includes(action) &&
      !(action === 'main' && args[0] === 'status') &&
      !navigator.userActivation?.isActive
    ) {
      return Promise.reject(Error('请使用空间侧栏或托盘执行桌面操作。'))
    }
    return el.ipcRenderer.invoke('dsh-workspaces:hall', action, ...args)
  }
  const listen = (channel, callback) => {
    const onEvent = (_, value) => callback(value)
    el.ipcRenderer.on(channel, onEvent)
    return () => el.ipcRenderer.off(channel, onEvent)
  }
  const api = {
    kind,
    ...(kind === 'hall' && { ready: () => request('ready') }),
    list: () => request('list'),
    main: action => request('main', action),
    showHall: options => request('hall', options?.sidebarWidth),
    openSpace: (id, options) => request('open', id, options?.safeMode === true),
    closeSpace: id => request('close', id),
    reloadSpace: id => request('reload', id),
    onChange: callback => listen('dsh-workspaces:changed', callback),
  }
  el.contextBridge.exposeInMainWorld('dshHallShell', api)
  el.contextBridge.exposeInMainWorld('dshWorkspaceTabs', {
    isPatched: true,
    openOrFocus: tab => api.openSpace(tab?.id, tab),
    switchTo: id => (id === 'main' ? api.main('start') : api.openSpace(id)),
    openHall: () => api.showHall(),
    close: api.closeSpace,
    list: () => request('tabs'),
    requestReload: api.reloadSpace,
    onRequestReload: cb => listen('dsh-workspaces:request-reload', cb),
    onActiveChanged: cb => listen('dsh-workspaces:active-changed', cb),
    updateTraySpaces: () => request('refresh'),
    onTrayAction: cb => listen('dsh-workspaces:tray-action', cb),
  })
  if (kind === 'hall') {
    listen('dsh-workspaces:navigate', detail => {
      window.dispatchEvent(new CustomEvent('dsh-hall-navigate', { detail }))
    })
  }
  if (kind !== 'main' && el.webUtils && typeof el.webUtils.getPathForFile === 'function') {
    el.contextBridge.exposeInMainWorld('__DSH_HOST_PATHS__', {
      pathFor: file => el.webUtils.getPathForFile(file),
    })
  }
}
