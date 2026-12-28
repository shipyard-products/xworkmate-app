// Backend-only loopback RPC. Discovery is public, authority is per launch. No
// credentials in URLs, cookies, browser storage or the discovery document.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import path from 'node:path'
import { workspacesDataRoot, isValidSpaceId } from '../paths.js'
import { readJsonSafe } from '../fs-utils.js'

export const discovery = home => path.join(workspacesDataRoot(home),'hall-origin.json')
const valid = origin => /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && new URL(origin).origin === origin
const actions = ['status','start','stop','restart']
const peerLimit = 1024 * 1024
// UTF-8 request plus the authenticated envelope, GCM tag/IV, base64url and outer JSON.
export const peerWireLimit = 4 * Math.ceil((peerLimit + 512) / 3) + 128
const peerFailure = error => ({ok:false,error})
// Older workspace.json files lack isolationOptions; the running Host still has to attest full.
const full = (rec,id) => rec?.id===id && !rec.archived && (rec.isolationOptions?.controlPlaneScope ?? 'full')==='full'
const peerObject = value => value && typeof value === 'object' && !Array.isArray(value)
const linkScope = (origin,id,route) => `${origin}/${id}${route==='/__peer'?'/peer':''}`
const key = (secret,scope) => hkdfSync('sha256', secret, '', 'workspace-hall-v1:'+scope, 32)
function seal(secret,scope,value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',key(secret,scope),iv)
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url')
}
function unseal(secret,scope,text) {
  const raw = Buffer.from(text,'base64url')
  const cipher = createDecipheriv('aes-256-gcm',key(secret,scope),raw.subarray(0,12))
  cipher.setAuthTag(raw.subarray(12,28))
  return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)),cipher.final()]).toString())
}
async function call(origin,secret,id,payload,route=id==='main'?'/__bridge':'/__main') {
  if (!secret || !valid(origin)) throw Error('未连接独立大厅')
  const nonce = randomBytes(24).toString('hex'), scope = linkScope(origin,id,route)
  const body = JSON.stringify({id,data:seal(secret,scope,{nonce,time:Date.now(),payload})})
  const response = await fetch(origin+route,{method:'POST',redirect:'error',
    headers:{'content-type':'application/json'},body,signal:AbortSignal.timeout(150000)})
  if (!response.ok) throw Error('大厅连接已失效，请核对空间状态')
  const {result,error} = unseal(secret,scope+'/'+nonce,await response.text())
  if (error) throw Error(error)
  return result
}
export function controlMain(policy, action='status') {
  const rec = policy.getSpaceRecord()
  if (!actions.includes(action) || !isValidSpaceId(policy.spaceId) || !rec || rec.archived || policy.safeMode ||
      rec.isolationOptions?.controlPlaneScope === 'minimal' || !process.env.DSH_HALL_TOKEN) throw Error('当前空间未开放主端控制')
  const origin = readJsonSafe(discovery(policy.mainHome),null)?.origin || process.env.DSH_HALL_ORIGIN
  return call(origin,process.env.DSH_HALL_TOKEN,policy.spaceId,{action})
}
export async function callPeer(policy,request) {
  try {
    const rec = policy.getSpaceRecord(), token = process.env.DSH_HALL_TOKEN
    if (!isValidSpaceId(policy.spaceId) || !full(rec,policy.spaceId) || policy.safeMode || !token ||
        (policy.controlPlaneScope ?? 'full')!=='full' ||
        (process.env.DSH_WORKSPACES_CONTROL_SCOPE ?? 'full')!=='full') return peerFailure('当前空间未开放跨空间控制')
    if (!peerObject(request) || Buffer.byteLength(JSON.stringify(request))>peerLimit) return peerFailure('请求无效或超过 1 MiB')
    const origin = readJsonSafe(discovery(policy.mainHome),null)?.origin || process.env.DSH_HALL_ORIGIN
    if (!origin) return peerFailure('未连接独立大厅')
    return await call(origin,token,policy.spaceId,{kind:'peer',request},'/__peer')
  } catch { return peerFailure('独立大厅连接失效或未收到回执，请先核对操作结果，未自动重试') }
}
export function mainLink() {
  const {DSH_HALL_ORIGIN:origin,DSH_HALL_LINK:secret} = process.env
  if (!secret || !valid(origin)) return null
  return payload => call(origin,secret,'main',payload)
}
export function receiveLink({origin, secret, registry, hostManager, onMain, onBridge, onPeer, approvePeer}) {
  const seen = new Map()
  return async (route,{id,data},connected=()=>true) => {
    const main = route === '/__bridge', peer = route === '/__peer'
    let auth = secret
    if (main) {
      if (id !== 'main') return null
    } else {
      if ((!peer && route !== '/__main') || !isValidSpaceId(id)) return null
      const inst = hostManager.instances.get(id), rec = registry.get(id)
      if (!rec || rec.archived || rec.isolationOptions?.controlPlaneScope === 'minimal' || !inst || inst.safeMode || inst.controlPlaneScope==='minimal' ||
          !['running','keepalive'].includes(inst.state) || !inst.mcpProxyToken) return null
      auth = inst.mcpProxyToken
    }
    const scope = linkScope(origin,id,route)
    const {nonce,time,payload} = unseal(auth,scope,data)
    const now = Date.now()
    for (const [k,expires] of seen) if (expires < now) seen.delete(k)
    if (!Number.isSafeInteger(time) || Math.abs(now-time)>30000 || typeof nonce!=='string' || !/^[a-f0-9]{48}$/.test(nonce) || seen.has(nonce) || seen.size>4096) return null
    seen.set(nonce,now+61000)
    const reply = value => seal(auth,scope+'/'+nonce,value)
    try {
      if (main) return reply({result:await onBridge(payload)})
      if (peer) {
        const request = payload?.request
        if (payload?.kind!=='peer' || !peerObject(request) || Buffer.byteLength(JSON.stringify(request))>peerLimit) return null
        if (typeof onPeer!=='function' || typeof approvePeer!=='function') return reply({result:peerFailure('独立大厅未开放人工审批通道')})
        // The owner's mirror updates existing rows in place. Capture values, not just the row.
        const launch = hostManager.instances.get(id), {startedAt,pid,origin:sourceOrigin} = launch
        const current = () => connected() && hostManager.online!==false && hostManager.instances.get(id)===launch &&
          launch.spaceId===id && launch.mcpProxyToken===auth && launch.startedAt===startedAt && launch.pid===pid &&
          launch.origin===sourceOrigin && launch.safeMode===false && launch.controlPlaneScope==='full' &&
          ['running','keepalive'].includes(launch.state) && full(registry.get(id),id)
        if (!current()) return null
        let asked=false, denied, finished=false
        const validApproval = () => !finished && current() && Date.now()-time<=120000
        const approve = async detail => {
          if (asked) return false
          asked=true
          try {
            if (!validApproval()) denied='来源空间或审批请求已失效'
            else if (typeof detail!=='string' || !detail.trim() || detail.length>2048) denied='审批详情为空或超过 2048 个字符，未执行'
            else if (await approvePeer(id,detail)!==true) denied='未获得本次人工批准'
            else if (!validApproval()) denied='来源空间或审批请求已失效'
          } catch { denied='独立大厅人工审批不可用' }
          return !denied
        }
        let result
        try { result = await onPeer({sourceId:id,request,approve}) } finally { finished=true }
        if (denied) return reply({result:peerFailure(denied)})
        if (typeof result?.ok!=='boolean') throw Error()
        return reply({result})
      }
      const {action} = payload
      if (!actions.includes(action)) return null
      const result = await onMain(action,{background:true,show:false})
      if (result?.ok === false || !['running','stopped','starting','stopping','crashed'].includes(result?.state)) throw Error()
      return reply({result:{ok:true,action,state:result.state,pid:Number.isSafeInteger(result.pid)?result.pid:null,
        impact:['stop','restart'].includes(action)?'只退出主端；主端进行中的任务和借用请求可能中断，不会自动重发。':''}})
    } catch(e) {
      if (peer) return reply({result:peerFailure('跨空间操作未完成，请核对大厅状态与操作结果')})
      return reply({error:main ? String(e.message).slice(0,400) : '主端操作未完成，请查看大厅状态与体检记录后重试'})
    }
  }
}
