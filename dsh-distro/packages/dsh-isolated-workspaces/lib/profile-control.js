import { createHash } from 'node:crypto'
import { callSpaceInternalDelegate } from './space-delegate.js'

export const profileField = {
  type:'object', additionalProperties:false, required:['kind','action'],
  description:'main_profile 须 spaceId:main；space_extension 指定运行中的空间 ID，仅 list/install/remove。一次一个目标，无自动授权或同步。',
  properties:{
    kind:{type:'string',enum:['mcp','setting','skill','local_tool','plugin']},
    action:{type:'string',enum:['list','install','update','enable','disable','remove']},
    name:{type:'string',description:'服务名、设置条目 ID、技能名、轻量工具名或包名'},
    settingConfig:{type:'object',description:'setting/update 合并非敏感设置，不含权限和密钥'},
    serverConfig:{type:'object',description:'不含凭据的 {command,args} 或 {url}'},
    content:{type:'string',description:'完整 SKILL.md'},code:{type:'string',description:'轻量工具 ESM 源码'},
    files:{type:'object',description:'受支持的本地插件文件映射，不接受目录或外部文件路径'},
  },
}
export const profileRequest = args => ['main_profile','space_extension'].includes(args.action) || Object.hasOwn(args,'profile')
const error = message => ({ok:false,text:message,error:message})

function validate(args) {
  const main = args.action === 'main_profile', p = args.profile
  if ((!main && args.action !== 'space_extension') || !args.spaceId || main !== (args.spaceId === 'main') ||
      Object.keys(args).some(k=>!['spaceId','action','profile'].includes(k))) throw Error('请明确指定单一目标 / Specify one target')
  if (!p || !profileField.properties.kind.enum.includes(p.kind) || !profileField.properties.action.enum.includes(p.action) ||
      (!main && (p.kind === 'setting' || !['list','install','remove'].includes(p.action)))) throw Error('不支持的档案操作 / Unsupported profile operation')
  if (p.action !== 'list' && (typeof p.name !== 'string' || !/^[\w@][\w./@-]{0,127}$/.test(p.name) || p.name.includes('..'))) throw Error('名称无效 / Invalid name')
  const field = {mcp:'serverConfig',setting:'settingConfig',skill:'content',local_tool:'code',plugin:'files'}[p.kind]
  const needs = ['install','update'].includes(p.action)
  if (Object.keys(p).some(k=>!['action','kind','name',...(needs?[field]:[])].includes(k)) ||
      (needs && (!p[field] || typeof p[field] !== profileField.properties[field].type || Array.isArray(p[field]))) ||
      (p.action==='list' && p.name != null)) throw Error('档案参数不匹配 / Invalid profile arguments')
  if (Buffer.byteLength(JSON.stringify(p)) > 768*1024) throw Error('档案请求过大 / Request too large')
  return main
}

async function planTarget(env,args) {
  const main = validate(args), {profile:p,spaceId} = args
  if (main) {
    const prepare = ['mcp','setting'].includes(p.kind) ? (await import('./main-profile.js')).prepareMainProfile
      : (await import('./main-extension.js')).prepareMainExtension
    return prepare({mainHome:env.mainHome,installAnchor:env.installAnchor},p)
  }
  const check = ()=>{
    const space = env.registry.get(spaceId), inst = env.hostManager.instances.get(spaceId)
    if (!space || space.archived || space.isolationOptions?.controlPlaneScope === 'minimal' || !inst || inst.safeMode ||
        inst.controlPlaneScope === 'minimal' || !['running','keepalive'].includes(inst.state)) throw Error('目标空间需正常运行且开放完整控制面 / Start the target in full mode')
    return inst
  }
  const inst = check(), write = p.action !== 'list'
  let detail = ''
  if (p.serverConfig) {
    const cfg = p.serverConfig
    if (Object.keys(cfg).some(k=>!['url','command','args','transport'].includes(k)) || /(?:password|secret|token|api[-_]?key|authorization|cookie)/i.test(JSON.stringify(cfg))) throw Error('不要提交凭据 / No credentials')
    if (cfg.url) {
      const u = new URL(cfg.url)
      if (u.username || u.password || u.search || u.hash || !['http:','https:'].includes(u.protocol)) throw Error('URL 不得包含凭据或参数')
    }
    detail = JSON.stringify(cfg)
    if (detail.length > 1300) throw Error('命令过长，无法完整核对 / Command too long for review')
  } else if (p.action === 'install') detail = 'SHA256: '+createHash('sha256').update(JSON.stringify(p)).digest('hex')
  return {write,summary:`${spaceId} · ${p.kind} / ${p.action} / ${p.name || ''}\n${detail}\n仅此空间。安装的代码可按宿主权限运行。 / Target only. Installed code may run with Host privileges.`,
    async apply(){
      if (check() !== inst) throw Error('目标已重启 / Target changed')
      const r = await callSpaceInternalDelegate({hostManager:env.hostManager,spaceId,subroute:'peer-asset',body:p,timeoutMs:20000})
      return {kind:p.kind,action:p.action,needsReload:!!r.needsReload,items:r.items.map(({name,state,removable})=>({name,state,removable}))}
    }}
}

export async function nativeApproval(ctx,callCtx,detail,toolName='workspaces_app_settings') {
  const service = ctx?.get?.('approval')
  if (!service?.request || !callCtx?.agent || callCtx.signal?.aborted) return false
  const decision = await service.request({agent:callCtx.agent,toolName,callId:callCtx.callId,
    reason:detail,displayReason:{zh:detail,en:detail},signal:callCtx.signal})
  return decision === 'allowed-once' && !callCtx.signal?.aborted
}

// The optional fourth argument is supplied only by the authenticated hall, never from tool args.
export async function executeProfile(env,raw,callCtx,hallApproval) {
  const args = structuredClone(raw)
  try {
    const plan = await planTarget(env,args)
    const detail = `目标 / Target: ${args.spaceId}\n${plan.summary}\n不联动其他档案 / No automatic sync.`
    if (hallApproval || plan.write) {
      const allowed = hallApproval ? await hallApproval(detail) : await nativeApproval(env.ctx,callCtx,detail)
      if (allowed !== true) return error('未获本次批准，未执行 / Not approved')
    }
    const result = await plan.apply()
    if (!result || result.ok === false) return error('未取得有效回执，请先查清单 / Check inventory before retrying')
    const summary = `${args.spaceId} · ${args.profile.kind} / ${args.profile.action}。${plan.write?'仅更新目标档案，未代为授权、同步或重启。':''}`
    const payload = {...result,ok:true,spaceId:args.spaceId,summary}
    return {ok:true,text:summary+'\n'+JSON.stringify(payload),data:JSON.stringify(payload)}
  } catch (e) {
    const message = String(e?.message || '')
    return error(!e?.code && message.length <= 300 && !/[\r\n]|[A-Za-z]:\\|Bearer |https?:\/\//i.test(message) ? message : '档案操作未完成，请先核对清单 / Check inventory before retrying')
  }
}
