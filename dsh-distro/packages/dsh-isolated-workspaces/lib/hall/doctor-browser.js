// One disposable headless browser, loopback-only DevTools, no user profile or launch token in argv.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { errorExcerpt } from './doctor-records.js'

export function chromiumPath() {
  return (process.platform==='win32' ? ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe'] : process.platform==='darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium'] : ['/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome']).find(p=>fs.existsSync(p))
}
export async function inspectPage(rt) {
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(rt.origin) || !rt.launchUrl?.startsWith(rt.origin+'/?token=') || !/^http:\/\/127\.0\.0\.1:\d+\/\?token=[\w.~-]{1,1024}={0,2}$/.test(rt.launchUrl)) throw Error('无匹配的本地页面')
  const binary=chromiumPath()
  if(!binary) return {state:'unavailable'}
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dshws-inspect-'))
  let child,socket
  try {
    const start=Date.now(), pending=new Map(), errors=[], requests=new Set()
    let next=0, blocked=0, spawnFailed=false
    if(typeof WebSocket!=='function') return {state:'unavailable'}
    child=spawn(binary,['--headless=new','--disable-extensions','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--disable-component-update','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${home}`,'about:blank'],{stdio:'ignore',windowsHide:true,env:{...Object.fromEntries(['SystemRoot','WINDIR','PATH','Path','LANG','TMP','TEMP','LD_LIBRARY_PATH'].map(k=>[k,process.env[k]])),HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home}})
    function abort() { for(const p of pending.values()) p.fail(); pending.clear() }
    child.on('error',()=>{spawnFailed=true})
    // On Windows the launcher can exit before the actual browser process starts.
    let endpoint
    while(!spawnFailed && Date.now()-start<6500) {
      try { endpoint=fs.readFileSync(path.join(home,'DevToolsActivePort'),'utf8').trim().match(/^(\d+)\r?\n(\/devtools\/browser\/[\w-]+)$/) } catch {}
      if(endpoint) break
      await delay(70)
    }
    if(!endpoint) throw Error('TimeoutError')
    socket=new WebSocket('ws://127.0.0.1:'+endpoint[1]+endpoint[2])
    socket.onerror=abort;socket.onclose=abort
    await once(socket,'open',{signal:AbortSignal.timeout(3000)})
    function send(method,params={},sessionId) {
      return new Promise((resolve,reject)=>{
        const id=++next, timer=setTimeout(()=>{pending.delete(id);reject(Error('TimeoutError'))},Math.max(1,Math.min(6000,16000+start-Date.now())))
        pending.set(id,{ok:r=>{clearTimeout(timer);resolve(r)},fail:()=>{clearTimeout(timer);reject(Error('CDP Error'))}})
        socket.send(JSON.stringify({id,method,params,sessionId}))
      })
    }
    socket.onmessage=({data:raw})=>{
        let msg; try {msg=JSON.parse(raw)} catch {return}
        const {id,method,params:p,sessionId}=msg
        if(id) {const req=pending.get(id);pending.delete(id);if(msg.error) req?.fail(); else req?.ok(msg.result);return}
        if(method==='Fetch.requestPaused') {
          const allowed=p.request.url.startsWith(rt.origin+'/') && ['GET','HEAD'].includes(p.request.method)
          if(!allowed) blocked++
          void send(allowed?'Fetch.continueRequest':'Fetch.failRequest',{requestId:p.requestId,...(!allowed?{errorReason:'BlockedByClient'}:{})},sessionId).catch(()=>{})
        }
        if(method==='Network.requestWillBeSent' && ['Script','Stylesheet','Document'].includes(p.type) && p.request.url.startsWith(rt.origin+'/')) requests.add(p.requestId)
        if(errors.length<20) {
          if(method==='Runtime.consoleAPICalled' && p.type==='error') errors.push('console.error')
          if(method==='Runtime.exceptionThrown') errors.push(errorExcerpt(p.exceptionDetails.exception?.description)||'JS Error')
          if(method==='Network.responseReceived' && requests.has(p.requestId) && p.response.status>=400) errors.push(`${p.type} HTTP ${p.response.status}`)
          if(method==='Network.loadingFailed' && requests.has(p.requestId)) errors.push(errorExcerpt(p.errorText)||'Load Error')
        }
    }
    const {targetId}=await send('Target.createTarget',{url:'about:blank'})
    const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true})
    const page=(method,args)=>send(method,args,sessionId)
    await Promise.all(['Runtime.enable','Network.enable','Page.enable','Fetch.enable'].map(method=>page(method)))
    await page('Page.navigate',{url:rt.launchUrl})
    const expression=`(()=>{
      const visible=n=>n.getClientRects().length && getComputedStyle(n).visibility!=='hidden';
      const controls=[...document.querySelectorAll('button,input,textarea,select,[role=button],[role=textbox]')].filter(visible);
      const ids=[...document.querySelectorAll('[id]')].filter(visible).map(n=>n.id).filter(Boolean);
      return {ready:document.readyState==='complete',local:location.origin===${JSON.stringify(rt.origin)},
        workspace:document.documentElement.getAttribute('data-dsh-workspace-mode')==='1',
        switches:document.querySelectorAll('[data-dshws-ws-icon]').length,
        blank:!document.body?.innerText?.trim()&&!controls.length,controls:controls.length,duplicateIds:ids.length-new Set(ids).size,
        ms:Math.round(performance.now())};
    })()`
    let stats
    const deadline=Math.min(Date.now()+7500,start+14500)
    do {
      await delay(400)
      stats=(await page('Runtime.evaluate',{expression,returnByValue:true})).result?.value
    } while(Date.now()<deadline && (!stats?.ready || !stats?.controls || !stats.workspace || stats.ms<1800))
    if (!stats?.local) throw Error('页面未完成本地导航')
    return {state:'inspected',...stats,blocked,errors}
  } finally {
    if(socket?.readyState===1) {
      const closed=once(socket,'close',{signal:AbortSignal.timeout(2000)}).catch(()=>{})
      socket.send(JSON.stringify({id:999999,method:'Browser.close'}));await closed
    }
    socket?.close()
    if(child?.pid && child.exitCode==null && child.signalCode==null) {
      const exited=once(child,'exit').catch(()=>{})
      const kill=setTimeout(()=>child.kill(),1300)
      await exited;clearTimeout(kill)
    }
    const {safeRemoveDir}=await import('../fs-utils.js')
    // Chromium helpers can hold profile databases briefly after the Windows
    // launcher exits. Retain the junction-safe remover on every attempt.
    for(let attempt=0;;attempt++) {
      try {safeRemoveDir(home);break} catch(e) {
        if(process.platform!=='win32'||attempt>=3||!['EBUSY','EPERM','ENOTEMPTY'].includes(e.code))throw e
        await delay(200*(attempt+1))
      }
    }
  }
}
