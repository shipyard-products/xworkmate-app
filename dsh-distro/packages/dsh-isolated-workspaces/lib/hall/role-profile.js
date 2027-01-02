// Literal picker metadata only. Never load a profile as executable config.
import fs from 'node:fs'
import path from 'node:path'
import { parseDocument, visit } from 'yaml'
import { isValidSpaceId, resolveMainProfileName } from '../paths.js'
import { BUILTIN_PRESET_META } from '../preset-swap-bridge.js'

export const privateText = /-----BEGIN .*PRIVATE KEY|\b(?:bearer\s+|sk-|gh[pousr]_|github_pat_|sec_|AKIA)[\w.-]{8,}|(?:api[_-]?key|token|password|authorization|cookie|secret|密码|密钥|令牌)["']?\s*[:=：]\s*\S+|:\/|[\\]|(?:^|[\s"'`(])(?:~|\.{1,2})?\/[\w.-]/i
export function identifier(value, limit=256) {
  return typeof value === 'string' && value.length <= limit && /^[\p{L}\p{N}_@][\p{L}\p{N}_.:@+\-/]*$/u.test(value)
    && !value.includes('..') && !privateText.test(value) ? value : ''
}

function profileRows(home, parts) {
  if (!home) return []
  try {
    let dir = path.resolve(home)
    for (const part of ['',...parts]) {
      dir = path.join(dir,part)
      if (!fs.lstatSync(dir).isDirectory()) return []
    }
    const file = path.join(dir,'cordis.patch.yml'), st = fs.lstatSync(file)
    if (!st.isFile() || st.nlink!==1 || st.size>2*1024*1024) return []
    const raw = fs.readFileSync(file,'utf8')
    if (parts[0]==='workspaces' && !raw.includes('agent-preset-registry')) return []
    const doc = parseDocument(raw,{logLevel:'silent'})
    if (doc.errors.length) return []
    // Discard tagged expressions (including !!js) rather than interpreting
    // their source text as a model or preset name. Do not expand aliases.
    visit(doc,{Node(_,node){ if (node.tag) return visit.REMOVE }})
    const rows = doc.toJS({maxAliasCount:0})
    return Array.isArray(rows) ? rows.flatMap(r=>Array.isArray(r?.insert) ? r.insert : [r])
      .filter(r=>r && r.if==null && typeof r==='object') : []
  } catch { return [] }
}

function preset(rows) {
  const c = rows.findLast(r=>r.id==='agent-preset-registry' && !r.disabled && r.enabled!==false &&
    (r.config?.selectedDefault!=null || r.config?.default!=null))?.config
  return identifier(c?.selectedDefault ?? c?.default)
}
export function readSpacePreset(mainHome,spaceId) {
  if (!isValidSpaceId(spaceId)) return ''
  return preset(profileRows(mainHome,['workspaces',spaceId,'profiles','web']))
}

// Cold start: names only. Do not read skill bodies or preset prompts, traverse
// junctions or walk the user's home. Live service data supersedes this fallback.
function entries(home, folder) {
  try {
    const dir = path.join(home,folder)
    if (fs.lstatSync(home).isDirectory() && fs.lstatSync(dir).isDirectory()) {
      return fs.readdirSync(dir,{withFileTypes:true}).filter(e=>!e.isSymbolicLink() && identifier(e.name))
    }
  } catch { /* no local inventory */ }
  return []
}
function offlinePresets(home) {
  const list = Object.entries(BUILTIN_PRESET_META).map(([id,p])=>({id,name:p.name}))
  for (const e of entries(home,'.agent-presets')) {
    if (e.isDirectory()) list.push(e.name)
    else if (e.isFile() && /\.ya?ml$/i.test(e.name)) list.push(e.name.replace(/\.ya?ml$/i,''))
  }
  return list
}

export function readDesktopProfile(home) {
  const rows = profileRows(home,['profiles',resolveMainProfileName(home)])
  const models = [], defaults = {presetId:preset(rows)}
  const skills = entries(home,'skills').filter(e=>{
    try { return e.name.toLowerCase()!=='computer-use' && e.isDirectory() && fs.lstatSync(path.join(home,'skills',e.name,'SKILL.md')).isFile() }
    catch { return false }
  }).map(e=>e.name)
  const servers = new Map()
  function add(provider, entries) {
    if (!identifier(provider) || !Array.isArray(entries)) return
    for (const m of entries) {
      const id = identifier(typeof m==='string' ? m : m?.id ?? m?.model)
      if (id) models.push({id:`${provider}/${id}`,name:m?.name,reasoningEfforts:m?.reasoningEfforts})
    }
  }
  for (const {id,name,config:c,disabled,enabled} of rows) {
    if (name==='@deepseek-ai/dsh-mcp-manager/server' || name==='@deepseek-ai/dsh-mcp-client' || servers.has(id)) {
      const server = c?.serverName ?? servers.get(id)?.server ?? identifier(id).replace(/^mcp(?:v2)?-(?:server-)?/,'')
      if (identifier(server)) servers.set(id || `mcp-server-${server}`,{server,
        inactive:(disabled ?? servers.get(id)?.inactive) || enabled===false || c?.enabled===false || c?.disabled===true})
    }
    if (!c || disabled || enabled===false) continue
    if (id==='mcp-manager') for (const [server,s] of Object.entries(c.servers || {})) {
      if (identifier(server) && s && typeof s==='object') servers.set(`mcp-server-${server}`,{server,inactive:s.disabled || s.enabled===false})
    }
    if (id==='agent-default-model') {
      if (identifier(c.provider) && identifier(c.model)) defaults.modelPreference=`${c.provider}/${c.model}`
      else if (identifier(c.model)?.includes('/')) defaults.modelPreference=c.model
      if (c.reasoningEffort!=null) defaults.reasoningEffort=c.reasoningEffort
    }
    if (id==='llm-pi-ai') for (const [provider,p] of Object.entries(c.providers || {})) add(provider,p?.models)
    if (id==='llm-deepseek') add('deepseek-official',c.models)
  }
  const groups = [...servers.values()].filter(s=>!s.inactive).map(s=>`mcp:${s.server}`)
  return {models,defaults,groups,skills,presets:offlinePresets(home)}
}
