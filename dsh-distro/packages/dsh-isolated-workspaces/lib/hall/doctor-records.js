// The journal is an allow-list, never a dump of a request, session or runtime object.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { getYamlModule, resolveSpaceHome } from '../paths.js'

export const iso = () => new Date().toISOString()
export const arr = value => Array.isArray(value) ? value : []
export const digest = value => createHash('sha256').update(value).digest('hex')
export const dataRoot = home => path.join(home, 'plugin-data', 'dsh-isolated-workspaces')
export function clean(value) {
  return String(value ?? '').slice(0, 3000)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/(?:https?|wss?):\/\/\S+/gi, '[URL]')
    .replace(/(?:authorization|cookie|api[ _-]?key|token|password|secret|credential|bearer|prompt|messages|body|payload|content)["'\s:=]+.*/gi, '[redacted]')
    .replace(/\b(?:sk-|ghp_|github_pat_|xox[baprs]-|eyJ)[\w.-]+/gi, '[redacted]')
}
export const ident = v => typeof v === 'string' && /^[a-z\d_.:/@+~-]{1,180}$/i.test(v) ? clean(v) : ''
// Never keep arbitrary stderr text. Retain the original diagnostic tokens and stack coordinates.
export function errorExcerpt(error) {
  const text = String(error?.stack || error?.message || error || '').slice(0, 4096)
  return [...new Set(text.match(/\b(?:ERR_[A-Z0-9_]+|E[A-Z0-9_]{3,}|MODULE_NOT_FOUND|HTTP[ /:]\d{3}|(?:Syntax|Type|Range|Reference|Abort|Timeout|URI)?Error|SIG[A-Z]+|(?:code|signal)=\w{1,12})\b|(?:Cannot find (?:module|package)|Unexpected token|Failed to fetch|启动超时|意外退出|提前退出|拒绝连接)|[\w.-]{1,90}\.(?:[cm]?[jt]s|tsx|ya?ml|json):\d+(?::\d+)?/g) || [])].slice(0, 12).map(clean).join(' · ')
}
export function guard(root, file) {
  const rel = path.relative(root, file)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw Error('诊断路径越界')
  let current = root
  for (const part of ['', ...rel.split(path.sep)]) {
    current = path.join(current, part)
    const st = fs.lstatSync(current, {throwIfNoEntry:false})
    if (st && (st.isSymbolicLink() || !(st.isDirectory() || (st.isFile() && st.nlink === 1)))) throw Error('诊断路径不接受链接或特殊文件')
  }
  return file
}
export function readFile(file, max = 4*1024*1024) {
  try {
    const stat = fs.lstatSync(file)
    if (stat.isFile() && stat.size <= max) return fs.readFileSync(file, 'utf8')
  } catch {}
  return null
}
export function json(file) { try { return JSON.parse(readFile(file)) } catch { return null } }
const keys = ['at','kind','state','key','subject','source','version','code','pid','port','elapsedMs','error']
function shape(row) {
  const event = {}
  for (const k of keys) {
    const v = row?.[k]
    if (v == null) continue
    if (['pid','port','elapsedMs'].includes(k)) { if (Number.isFinite(v)) event[k] = v }
    else if (k === 'error') event.error = errorExcerpt(v)
    else if (ident(v)) event[k] = ident(v)
  }
  return event
}
const channels = ['owner','space']
export function record(home, channel, event) {
  try {
    if (!home || !channels.includes(channel) || !fs.lstatSync(home).isDirectory()) return
    const file = guard(home, path.join(home,'doctor-history',`${channel}.jsonl`))
    fs.mkdirSync(path.dirname(file),{recursive:true, mode:0o700})
    if (fs.lstatSync(file,{throwIfNoEntry:false})?.size > 256*1024) fs.renameSync(file, guard(home,file+'.1'))
    fs.appendFileSync(file,JSON.stringify(shape({...event,at:iso()}))+'\n',{mode:0o600})
  } catch { /* diagnostics cannot interrupt a host */ }
}
export function recent(home, limit=100) {
  const events = []
  for (const channel of channels) for (const ext of ['.1','']) {
    try {
      const file = guard(home,path.join(home,'doctor-history',channel+'.jsonl'+ext))
      for (const line of (readFile(file,512*1024)||'').split('\n')) {
        if (line) try { const e = shape(JSON.parse(line)); if (e.kind && e.at) events.push(e) } catch {}
      }
    } catch {}
  }
  return events.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,limit)
}
export function service(ctx,key) { try { return ctx?.get?.(key) || ctx?.[key] } catch { return null } }
export function observeManager({mainHome, registry, hostManager, installAnchor}) {
  if (!mainHome || !registry || !hostManager) return () => {}
  const previous = new Map(), configs = new Map()
  function status(rt) {
    try {
      const id = rt.spaceId, home = resolveSpaceHome(mainHome,id)
      const state = {state:rt.state, pid:rt.pid, port:rt.port, elapsedMs:rt.readyMs, error:errorExcerpt(rt.lastError),code:rt.terminationReason}
      const fingerprint = JSON.stringify(state)
      if (previous.get(id) !== fingerprint && (previous.has(id) || rt.state!=='stopped')) record(home,'owner',{kind:'host',source:'host-manager',...state})
      previous.set(id,fingerprint)
      const frames = arr(rt.stderrTail).map(errorExcerpt).filter(Boolean).slice(-6).join(' ')
      if (frames && previous.get('err/'+id) !== frames) record(home,'owner',{kind:'stderr',source:'host-manager',error:frames})
      previous.set('err/'+id,frames)
    } catch {}
  }
  function sample() {
    try {
      for (const sp of registry.list({includeArchived:false})) {
        const home = resolveSpaceHome(mainHome,sp.id)
        status(hostManager.getStatus(sp.id))
        const config = new Map(), prev = configs.get(sp.id)
        const track = (source,key,value,version='') => {
          const k = source+'/'+key, mark = digest(JSON.stringify(value) ?? 'null')
          config.set(k,mark)
          if (prev && prev.get(k)!==mark) record(home,'owner',{kind:'config',source,key,version:String(version),state:'changed'})
        }
        for (const key of new Set([...Object.keys(sp), ...[...(prev?.keys()||[])].filter(k=>k.startsWith('registry/')).map(k=>k.slice(9))])) track('registry',key,sp[key],sp.updatedAt)
        const profile = path.join(home,'profiles','web')
        for (const name of ['package.json','manifest.json','cordis.patch.yml']) {
          const stat = fs.lstatSync(path.join(profile,name),{throwIfNoEntry:false})
          track('profile',name,[stat?.size,stat?.mtimeMs,name==='cordis.patch.yml'?readFile(path.join(profile,name)):null],stat?.mtimeMs)
          if(name!=='cordis.patch.yml') continue
          const prior=[...(prev?.keys()||[])].filter(k=>k.startsWith('settings/'))
          if(prev && prev.get('profile/'+name)===config.get('profile/'+name)) {
            for(const k of prior) config.set(k,prev.get(k))
            continue
          }
          // YAML nodes only: no execution of tags, no serialization of configuration values to disk.
          try {
            const yaml=getYamlModule(installAnchor), doc=yaml.parseDocument(readFile(path.join(profile,name))||'[]')
            if(doc.errors.length || !yaml.isSeq(doc.contents)) continue
            for(const row of doc.contents.items) {
              if(!yaml.isMap(row)) continue
              const id=ident(row.get('id')), cfg=row.get('config')
              if(!id || !yaml.isMap(cfg)) continue
              for(const pair of cfg.items) {
                const key=ident(pair.key?.value)
                if(key) track('settings',`${id}.${key}`,String(pair.value),stat?.mtimeMs)
              }
            }
            for(const k of prior) if(!config.has(k)) record(home,'owner',{kind:'config',source:'settings',key:k.slice(9),state:'removed',version:String(stat?.mtimeMs)})
          } catch {}
        }
        for (const pkg of arr(sp.plugins)) {
          if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(pkg)) continue
          const file = path.join(profile,'node_modules',pkg,'package.json')
          const v = json(file)?.version || 'unavailable'
          track('package',pkg,v,v)
        }
        configs.set(sp.id,config)
      }
    } catch {}
  }
  hostManager.on?.('status',status)
  const timer = setInterval(sample,10000); timer.unref?.()
  sample()
  return Object.assign(()=>{ clearInterval(timer); hostManager.off?.('status',status) },{sample})
}
export function observeSpace({ctx,policy,spaceHome = policy?.spaceHome,mcpClient,failures=[]}) {
  if (!spaceHome) return () => {}
  const offs = [], started = Date.now(), connecting = new Map()
  const note = e=>record(spaceHome,'space',e)
  function listen(name,fn) { try { const off=ctx?.on?.(name,fn); if (typeof off==='function') offs.push(off) } catch {} }
  note({kind:'load',state:'workspace',pid:process.pid,elapsedMs:Math.round(process.uptime()*1000)})
  let count = 0, previous = ''
  function sample() {
    try {
      while (count < failures.length) note({kind:'load',state:'error',error:failures[count++].message})
      const proxy = mcpClient?.getConnectionState?.()
      const mark = `${proxy?.connected}:${proxy?.services?.source}`
      if (proxy && previous!==mark) note({kind:'mcp',source:'proxy',state:proxy.connected?'connected':'disconnected',subject:proxy.services?.source,error:proxy.lastError})
      previous = mark
    } catch {}
  }
  sample(); const timer=setInterval(sample,5000); timer.unref?.()
  listen('ready',()=>{ sample(); note({kind:'load',state:'ready',elapsedMs:Date.now()-started}) })
  listen('mcp-manager/status',(subject,status)=>{
    if (status?.state==='connecting') connecting.set(subject,Date.now())
    note({kind:'mcp',subject,state:status?.state,code:status?.reason,elapsedMs:connecting.has(subject)?Date.now()-connecting.get(subject):undefined})
    if (status?.state!=='connecting') connecting.delete(subject)
  })
  // Preserve streaming semantics and backpressure. Do not inspect prompt/history or response content.
  listen('llm/stream',function(request,next) {
    const start = Date.now(), subject = ident(`${request?.provider}/${request?.model}`)
    function end(state,code) { note({kind:'model',subject,state,code:ident(String(code??'')),elapsedMs:Date.now()-start}) }
    let stream
    try { stream=next(request) } catch (e) { end('error',e.code); throw e }
    if (typeof stream?.[Symbol.asyncIterator]!=='function') return stream
    return (async function*(){
      let state='incomplete', code
      try {
        for await (const chunk of stream) {
          if (chunk?.type==='finish') { state=chunk.reason?.kind || 'finish'; code=chunk.reason?.failure?.code }
          yield chunk
        }
      } catch(e) { state='error'; code=e.code; throw e }
      finally { end(state,code) }
    })()
  })
  return () => { clearInterval(timer); for(const off of offs) try { off() } catch {}; note({kind:'load',state:'disposed',elapsedMs:Date.now()-started}) }
}
