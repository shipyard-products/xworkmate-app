// Plugin-wide, per DSH home. Never read or write a space or an official profile here.
import fs from 'node:fs'
import path from 'node:path'
import { writeJsonAtomic } from '../fs-utils.js'

function fault(code, message) { return Object.assign(new Error(message), {code}) }
function invalid() { return fault('SETTINGS_INVALID','插件总设置内容或存储位置异常，原文件已保留，请核对后重试。') }
function location(home) {
  if (!home || !path.isAbsolute(home)) throw invalid()
  let p=home
  for (const part of ['plugin-data','dsh-isolated-workspaces']) {
    p=path.join(p,part)
    const s=fs.lstatSync(p,{throwIfNoEntry:false})
    if (s && (s.isSymbolicLink() || !s.isDirectory())) throw invalid()
  }
  return path.join(p,'hall-settings.json')
}
function valid({startup,revision}) {
  return ['main','hall'].includes(startup) && Number.isSafeInteger(revision) && revision>=0
}
export function readHallSettings(mainHome) {
  const file=location(mainHome)
  const s=fs.lstatSync(file,{throwIfNoEntry:false})
  if (!s) return {startup:'hall',revision:0}
  if (!s.isFile() || s.nlink!==1 || s.size>4096) throw invalid()
  let data
  try { data=JSON.parse(fs.readFileSync(file,'utf8')) } catch { throw invalid() }
  if (data?.schema!==1 || !valid(data)) throw invalid()
  return {startup:data.startup,revision:data.revision}
}
export function saveHallSettings(mainHome,input) {
  if (!input || !valid(input) || input.revision===Number.MAX_SAFE_INTEGER || Object.keys(input).some(k=>!['revision','startup'].includes(k))) {
    throw fault('SETTINGS_INVALID','请指定有效的启动方式和设置修订号。')
  }
  const file=location(mainHome), lock=file+'.lock'
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700})
  let handle
  try { handle=fs.openSync(lock,'wx',0o600) } catch (e) {
    if (e.code==='EEXIST') throw fault('SETTINGS_BUSY','另一个窗口正在保存插件设置，请刷新后重试。')
    throw e
  }
  try {
    const current=readHallSettings(mainHome)
    if (current.revision!==input.revision) throw fault('SETTINGS_STALE','插件总设置已在另一窗口更新，请先刷新。')
    const next={startup:input.startup,revision:current.revision+1}
    writeJsonAtomic(file,{schema:1,...next})
    return next
  } finally { fs.closeSync(handle);fs.unlinkSync(lock) }
}
export async function hallSettings(mainHome,input) {
  const value=input===undefined ? readHallSettings(mainHome) : saveHallSettings(mainHome,input)
  let patch
  try {
    const {inspectPatchHealth}=await import('./patch-health.js')
    patch=await inspectPatchHealth({mainHome})
  } catch { patch={state:'unknown',layout:'unknown',version:'',revision:'',details:[],suggestion:'请检查桌面安装位置与读取权限。'} }
  return {ok:true,...value,patch}
}
