import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { WorkspaceRegistry } from '../registry.js'
import { readSpaceScheduledTasks } from '../host-manager.js'
import { readJsonSafe, writeJsonAtomic } from '../fs-utils.js'
import { isValidSpaceId } from '../paths.js'
import { apply, name, hallRuntime } from '../index.js'
import { connectOwner } from './owner.js'
import { discovery, receiveLink, peerWireLimit } from './link.js'
import { receiveRoleCatalog } from './role-catalog.js'

const random = () => randomBytes(32).toString('base64url')
// Keep first paint language-neutral until boot reads this tab's locale preference.
const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DeepSeek Harness</title><link rel="stylesheet" href="/shell.css"><link rel="icon" href="data:,"></head>
<body><div id="root" aria-live="polite">…</div><script src="/react.js"></script><script src="/dom.js"></script><script src="/boot.js"></script></body></html>`
const resources = new Map([['/react.js','../../vendor/hall-react/react.production.min.js'],
  ['/dom.js','../../vendor/hall-react/react-dom.production.min.js'],['/boot.js','./boot.client.js'],
  ['/shell.css','./shell.css'],['/client.js','../client.js']])
const modules = new Set(['hall/theme.css','hall/roles.mjs','hall/doctor.mjs','hall/updates.mjs','hall/settings.mjs',
  'studio/teams.mjs','studio/portable.mjs','studio/subscriptions.mjs'].map(key=>`/${name}/${key}`))
async function json(req,max) {
  const chunks = []; let size=0
  for await (const part of req) {
    if ((size+=part.length)>max) throw Error('请求过大')
    chunks.push(part)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

export async function startHall({mainHome,installAnchor,executablePath,logsDir,onMain,approvePeer}, connect=connectOwner, applyPlugin=apply) {
  if (!mainHome || !path.isAbsolute(mainHome) || typeof onMain !== 'function') throw Error('独立大厅缺少档案或桌面控制器')
  const registry = new WorkspaceRegistry({mainHome})
  const tickets = new Map(), sessions = new Set(), secret = random()
  let origin, owner, handle, receive, dispose, closing, lastState, lastFailureKey = ''
  const server = http.createServer({maxHeaderSize:16384},async(req,res)=>{
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cache-Control','no-store')
    const send = (status,body='',type='application/json')=>{
      if (res.headersSent) return res.destroy()
      res.writeHead(status,{'content-type':type+'; charset=utf-8'}); res.end(body)
    }
    try {
      const h=req.headers, post=req.method==='POST', get=req.method==='GET'
      if (!handle || closing) return send(503)
      if (req.socket.remoteAddress!=='127.0.0.1' || `http://${h.host}`!==origin || (h.origin && h.origin!==origin) ||
          (h['sec-fetch-site'] && !['same-origin','none'].includes(h['sec-fetch-site'])) || !/^\/(?!\/)/.test(req.url) ||
          /[\\%]|(?:^|\/)\.{1,2}(?:\/|$)/.test(req.url.split('?')[0])) return send(403)
      if (!get && !post) return send(405)
      if (post && !/^application\/json(?:;|$)/i.test(h['content-type']||'')) return send(415)
      const route = new URL(req.url,origin).pathname
      if (get && route==='/') return send(200,page,'text/html')
      if (get && resources.has(route)) return send(200,fs.readFileSync(new URL(resources.get(route),import.meta.url)),route.endsWith('css')?'text/css':'text/javascript')
      if (post && (route==='/__main' || route==='/__bridge' || route==='/__peer')) {
        if (h.origin || h['sec-fetch-site']) return send(403)
        const limit = route==='/__main'?4096:route==='/__peer'?peerWireLimit:6*1024*1024
        const response = await receive(route,await json(req,limit),()=>!closing && !res.destroyed)
        return response ? send(200,response,'text/plain') : send(403)
      }
      if (post && route==='/session') {
        if (h.origin!==origin) return send(403)
        const {ticket} = await json(req,512), expiry = tickets.get(ticket)
        tickets.delete(ticket)
        if (!expiry || expiry<Date.now()) return send(401)
        const session = random()
        if (sessions.size>=16) sessions.delete(sessions.values().next().value)
        sessions.add(session)
        return send(200,JSON.stringify({session}))
      }
      if (!route.startsWith(`/${name}/`)) return send(404)
      if (!(get && modules.has(route)) && !sessions.has(h['x-hall-session'])) return send(401)
      await handle(req,res)
    } catch { send(400,JSON.stringify({ok:false,error:'大厅请求无效或连接已关闭'})) }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  origin = 'http://127.0.0.1:'+server.address().port
  function freshUrl() {
    const ticket=random()
    if (tickets.size>=16) tickets.delete(tickets.keys().next().value)
    tickets.set(ticket,Date.now()+60000)
    return `${origin}/#${ticket}`
  }
  function close({all=false}={}) {
    return closing ??= (async()=>{
      tickets.clear(); sessions.clear()
      const drained=new Promise(resolve=>server.close(resolve)); server.closeAllConnections()
      try { await dispose?.() } finally {
        try { if (readJsonSafe(discovery(mainHome),null)?.origin===origin) fs.unlinkSync(discovery(mainHome)) } catch {}
        await owner?.close({all}); await drained
      }
    })()
  }
  try {
    owner = await connect({mainHome,installAnchor,executablePath,registry,hallOrigin:origin})
    const {hostManager} = owner
    const runtime = {mainHome,registry,hostManager,logsDir:logsDir || '',mainStatus:{state:'stopped'},mainFailure:null,
      restartMain:()=>onMain('restart',{background:true,show:false}),
      startMain:(opts={show:true})=>onMain('start',opts),
      mainBusy:async()=>!['stopped','crashed'].includes((await onMain('status'))?.state)}
    const services = new Map([['profileContext',{home:mainHome,installAnchor}]])
    const webServer = {getOrigin:()=>origin,register(route){
      if (route.path!==`/${name}` || route.auth!=='required' || handle) throw Error('大厅路由不匹配')
      handle=route.handler
      return ()=>{handle=null}
    }}
    services.set('webServer',webServer)
    const ctx={webServer,get:key=>services.get(key),provide:(key,value)=>services.set(key,value)}
    dispose = applyPlugin(ctx,{[hallRuntime]:runtime,installAnchor})
    if (!handle) throw Error('独立大厅路由注册失败')
    receive = receiveLink({origin,secret,registry,hostManager,onMain,onPeer:runtime.peer,approvePeer,onBridge(payload){
      if (payload.kind==='catalog') {
        const roleCatalog=receiveRoleCatalog(mainHome,payload.roleCatalog,runtime.live?.roleCatalog)
        runtime.live={models:payload.models,skills:payload.skills,mcp:payload.mcp,roleCatalog}; return {ok:true}
      }
      if (payload.kind!=='teams') throw Error('未知管理请求')
      return runtime.studio.dispatch('teams',payload.args,{source:payload.source==='ui'?'ui':'ai',sessionId:payload.sessionId})
    }})
    writeJsonAtomic(discovery(mainHome),{origin})
    function check(id) {
      const sp = isValidSpaceId(id) && registry.get(id)
      if (!sp || sp.archived || closing) throw Error('工作空间不可用')
    }
    async function open(id,opts={}) {
      check(id)
      // A disconnected mirror only knows 'starting', not the recovered Host's safe mode.
      await owner.ensure?.()
      check(id)
      const old = hostManager.getStatus(id)
      const safeMode = opts.safeMode ?? (['running','starting','keepalive'].includes(old.state) && old.safeMode)
      const {launchUrl,origin,state,reused} = await hostManager.start(id,{safeMode:!!safeMode})
      return {launchUrl,origin,state,reused}
    }
    return {origin,url:freshUrl(),freshUrl,open,close,
      mainEnv:{DSH_HALL_OWNER:'1',DSH_HALL_ORIGIN:origin,DSH_HALL_LINK:secret},
      async mainChanged(snapshot = {}) {
        const { state, code, error, failureDetail, logsDir: nextLogsDir } = snapshot
        if (nextLogsDir) runtime.logsDir = nextLogsDir
        runtime.mainStatus = { state: state || 'stopped', ...(code ? { code } : {}), ...(error ? { error } : {}) }
        if (state === 'running') {
          runtime.mainFailure = null
          lastFailureKey = ''
        } else if (failureDetail || code) {
          const nextFail = failureDetail || { stage: 'startup', code: code || 'MAIN_START', summary: error || '', detail: error || '', at: new Date().toISOString() }
          const key = `${nextFail.code}|${nextFail.at}|${nextFail.summary}`
          runtime.mainFailure = nextFail
          if (key !== lastFailureKey) {
            lastFailureKey = key
            try {
              const failFile = path.join(mainHome, 'plugin-data', name, 'main-last-failure.json')
              fs.mkdirSync(path.dirname(failFile), { recursive: true })
              writeJsonAtomic(failFile, { ...nextFail, logsDir: runtime.logsDir || '' })
            } catch {}
          }
        }
        if (lastState===state) return
        lastState=state
        if (['stopped','stopping','crashed'].includes(state)) {
          runtime.live=null
          await owner.setMainProxyUrl('')
        }
      },
      async list({inspect=false}={}){
        await owner.ensure?.()
        return Promise.all(registry.list({includeArchived:false}).map(async ({id,name,isolationOptions})=>{
          const before=hostManager.getStatus(id)
          const work=inspect && ['running','keepalive'].includes(before.state)
            ? await hostManager.inspectSpaceActivity(id).catch(()=>({unknown:true})) : null
          const {state,busy,origin,safeMode,controlPlaneScope}=work ? hostManager.getStatus(id) : before
          const live=['running','keepalive'].includes(state)
          const allowMainControl=!safeMode && controlPlaneScope!=='minimal' && isolationOptions?.controlPlaneScope!=='minimal' && live
          const uncertain=inspect && (state==='starting'||state==='stopping'||(live && (!work||before.origin!==origin||work.unknown)))
          return {id,name,state,busy:!!(busy||uncertain||(live&&work?.busy)),origin,safeMode,allowMainControl,scheduledCount:readSpaceScheduledTasks(mainHome,id).length}
        }))
      },
      async start(id){const {state}=await open(id);return {ok:true,state}},
      async stop(id){
        check(id)
        const result=await hostManager.closeTab(id,{immediate:true})
        if(!result?.ok) throw Error('空间正在工作或无法确认空闲')
        return result
      },
    }
  } catch (error) { await close(); throw error }
}
