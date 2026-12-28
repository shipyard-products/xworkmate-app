// No shared 127.0.0.1 cookie: the browser capability belongs to this tab only.
;(async () => {
  const ticket = location.hash.slice(1)
  history.replaceState(null,'','/')
  const root = document.getElementById('root')
  let english = !navigator.language?.toLowerCase().startsWith('zh'), ready, dispose
  try {
    const lang = localStorage.getItem('dsh-workspaces/lang')
    if (lang === 'en' || lang === 'zh') english = lang === 'en'
  } catch {}
  document.documentElement.lang = english ? 'en' : 'zh-CN'
  document.title = english ? 'Workspace Hall · DeepSeek Harness' : '工作空间 · DeepSeek Harness'
  root.textContent = english ? 'Opening Workspace Hall…' : '正在打开工作空间…'
  try {
    const request = window.fetch.bind(window)
    if (ticket) {
      const response = await request('/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ticket}),redirect:'error'})
      if (!response.ok) throw Error()
      sessionStorage.setItem('hall',(await response.json()).session)
    }
    const session = sessionStorage.getItem('hall')
    if (!session) throw Error()
    window.fetch = (input,options) => {
      const req = new Request(input,options)
      if (new URL(req.url).origin!==location.origin) return Promise.reject(Error(document.documentElement.lang === 'en' ? 'Workspace Hall can only access its local management service.' : '独立大厅只访问本地管理面'))
      req.headers.set('x-hall-session',session)
      return request(req,{credentials:'omit',redirect:'error'})
    }
    window.__DSH_INDEPENDENT_HALL__ = true
    window.__ModuleLoader__ = { load(module) {
      const plugin = module.factory(name => ({react:window.React,'react-dom':window.ReactDOM})[name])
      dispose = plugin.mountHall(root)
      ready = window.dshHallShell?.ready?.()
    } }
    await import('/client.js')
    if ((await ready)?.ok === false) throw Error()
  } catch {
    dispose?.()
    root.setAttribute('role','alert')
    root.textContent = english ? 'The independent hall could not connect. Reopen it from the tray. If this persists, fully quit and launch with --dsh-official-start.' :
      '独立大厅未连接。请从桌面托盘重新打开大厅。若仍失败，请完全退出后用 --dsh-official-start 启动官方主界面。'
  }
})()
