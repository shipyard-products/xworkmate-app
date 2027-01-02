// Portable configuration only. Never enumerate and copy a plugin's entire
// data directory: it may contain credentials, per-session bindings and logs.
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { normalizeDoc } from '../vendor/session-hub/lib/router/routes.js'

const hub = 'dsh-session-hub'
const adapters = new Map([
  ['dsh-int-model-router', ['router', 'routes.json']],
  ['dsh-prompt-palette', ['prompts', 'prompts.json']],
  ['dsh-int-tool-visibility-gate', ['gate', 'templates.json']],
  ['dsh-int-model-search', ['picker', 'favorites.json']],
])
const generic = ['config.json','settings.json','preferences.json','options.json','templates.json']
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const valid = id => typeof id === 'string' && /^(?:@[a-z0-9_-][\w.-]*\/)?[a-z0-9-][\w.-]*$/i.test(id) &&
  !id.includes('..') && !id.endsWith('.') && !['dsh-isolated-workspaces','dsh-workspaces'].includes(id.toLowerCase())

export function pluginFile(home, rel) {
  const parts = rel.split('/')
  const file = parts.pop(), pkg = parts.join('/')
  const known = [...adapters].some(([id,[key,name]]) => (pkg === id || pkg === `${hub}/${key}`) && name === file)
  if (!known && !(valid(pkg) && !adapters.has(pkg) && pkg !== hub && generic.includes(file))) throw Error('插件配置路径无效')
  return path.join(home,'plugin-data',rel)
}

export function portableValue(value) {
  if (Array.isArray(value)) return value.every(portableValue)
  if (!object(value)) return typeof value !== 'string' || !/(?:\b(?:Bearer|Basic)\s+\S+|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|npm_)[\w-]{12,}|:\/\/[^/\s:@]+:[^/\s@]+@|[?&](?:access_token|token|api[_-]?key|password|secret|signature)=)/i.test(value)
  return Object.entries(value).every(([k,v])=> !Object.hasOwn(Object.prototype,k) &&
    !/(?:^sessions?|history|^logs?|accounts?|credentials?|cookies?|headers?|authorization|dataDir|storagePath|privateKey|password|passwd|tokens?|apiKeys?|secrets?|oauth|auth|sessionId|accessKey|keyring|keychain)$/i.test(k.replace(/[-_.\s]/g,'')) && portableValue(v))
}

const PROVIDER_SECRET_KEY_RE = /(?:^sessions?|history|^logs?|credentials?|cookies?|headers?|authorization|dataDir|storagePath|privateKey|password|passwd|tokens?|apiKeys?|secrets?|oauth|auth|sessionId|accessKey|keyring|keychain)$/i
const CREDENTIAL_REF_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/

function sanitizeSafeCredentialRef(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !CREDENTIAL_REF_NAME_RE.test(trimmed) || !portableValue(trimmed)) return null
  return trimmed
}

function sanitizeProviderAccountEntry(raw) {
  if (!object(raw)) return null
  const out = {}
  if (typeof raw.label === 'string' && raw.label.trim() && portableValue(raw.label.trim())) {
    out.label = raw.label.trim()
  }
  const apiKeyEnv = sanitizeSafeCredentialRef(raw.apiKeyEnv)
  if (apiKeyEnv) out.apiKeyEnv = apiKeyEnv
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled
  if (typeof raw.tier === 'string' && raw.tier.trim() && portableValue(raw.tier.trim())) {
    out.tier = raw.tier.trim()
  }
  if (typeof raw.priority === 'number' && Number.isFinite(raw.priority)) {
    out.priority = raw.priority
  }
  if (object(raw.quota) && portableValue(raw.quota)) {
    out.quota = structuredClone(raw.quota)
  }
  // Never copy literal apiKey or unknown secret fields from account entries.
  return Object.keys(out).length > 0 ? out : null
}

/**
 * 清洗云模型 Provider 插件配置（如 llm-google-aistudio / llm-nvidia-nim / llm-ollama-cloud / dsh-litellm-panel）：
 * - 严禁复制任何明文 apiKey / secret / token / password / headers / authorization；
 * - 允许保留安全凭据引用名（apiKeyEnv）、非敏感运行参数以及脱敏后的多账号引用元数据（仅 label / apiKeyEnv / enabled / tier / priority / quota）。
 */
export function sanitizeProviderPluginConfig(rawCfg) {
  if (!object(rawCfg)) return null
  const out = {}
  for (const [key, value] of Object.entries(rawCfg)) {
    if (Object.hasOwn(Object.prototype, key)) continue
    if (key === 'apiKeyEnv') {
      const ref = sanitizeSafeCredentialRef(value)
      if (ref) out.apiKeyEnv = ref
      continue
    }
    if (key === 'accounts') {
      if (Array.isArray(value)) {
        const sanitizedAccounts = value.map(sanitizeProviderAccountEntry).filter(Boolean)
        if (sanitizedAccounts.length > 0) out.accounts = sanitizedAccounts
      }
      continue
    }
    if (PROVIDER_SECRET_KEY_RE.test(key.replace(/[-_.\s]/g, ''))) continue
    if (!portableValue(value)) continue
    out[key] = structuredClone(value)
  }
  return Object.keys(out).length > 0 ? out : null
}

// Local-only siblings must not disappear just because the source supplied a partial object.
export function mergePortable(local, data) {
  if (!object(data) || !object(local)) return data
  return {...local,...Object.fromEntries(Object.entries(data).map(([k,v])=>[k,mergePortable(local[k],v)]))}
}

// Detaching an actual junction preserves its existing storage layout (including hub modules).
// Never enumerate arbitrary files, and never carry session bindings from the main profile.
export function detachedSettings(id, read) {
  if (!valid(id)) return []
  const entries = id===hub ? [...adapters.values()].map(([type,file])=>[type,`${type}/${file}`])
    : adapters.has(id) ? [adapters.get(id)] : generic.map(file=>[undefined,file])
  const files=[]
  for(const [type,name] of entries) {
    const rel=`${id}/${name}`
    const raw=read(rel)
    if (!raw) continue
    let data
    try { data=portableData(type,JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,''))) }
    catch { throw Error('共享插件设置损坏，迁移已中止 / Invalid shared plugin settings') }
    if (data!==null && portableValue(data)) files.push({name,bytes:mergePluginData({type,data},null)})
  }
  return files
}

// Cordis bundle presence and explicit overrides, not a stale node_modules
// directory, decide which implementation owns each module independently.
export function profileSelection(bundles, rows) {
  const active = new Set(bundles), explicit = new Set(), aliases = new Map()
  for(const row of rows) {
    if(!object(row)) continue
    if(Array.isArray(row.insert)) for(const e of row.insert) if(e?.name) aliases.set(e.id || e.name,e.name)
  }
  for(const row of rows) for(const e of [...(Array.isArray(row?.insert)?row.insert:[]),row]) {
    const name = e?.name || aliases.get(e?.id) || e?.id
    if(!name) continue
    if(e.disabled===true || e.enabled===false || e.config?.enabled===false) { active.delete(name); explicit.add(name) }
    else if(e.name || e.disabled===false || e.config?.enabled===true) { active.add(name); explicit.delete(name) }
  }
  return {active,explicit}
}

export function pluginSources({mainHome,spaceHome,space,source,target,read,safe}) {
  const ids = new Set([...(space.plugins || []), ...adapters.keys()].filter(valid))
  const entries = new Map()
  for(const id of ids) {
    const adapter=adapters.get(id), viaHub=!!adapter && !target.active.has(id)
    const dest=viaHub ? `${hub}/${adapter[0]}` : id
    // A checked preference is not evidence of a junction. A pre-existing
    // private directory is deliberately preserved and can receive a snapshot.
    const shared=!safe(spaceHome,path.join(spaceHome,'plugin-data',dest))
    const entry={id,viaHub,shared,files:[],skipped:[]}
    entries.set(id,entry)
    if(id===hub) continue // Module rows below own the portable subset. Never copy the whole hub.
    for(const file of adapter?[adapter[1]]:generic) {
      const rel=`${dest}/${file}`
      let src=`${id}/${file}`
      if(adapter && !source.active.has(id)) {
        const hubRel=`${hub}/${adapter[0]}/${file}`
        if(source.active.has(hub) || source.explicit.has(id) || !safe(mainHome,pluginFile(mainHome,hubRel)) || fs.existsSync(pluginFile(mainHome,hubRel))) src=hubRel
      }
      try {
        const srcFile=pluginFile(mainHome,src)
        if(!safe(mainHome,srcFile)) throw Error('link')
        const stat=fs.lstatSync(srcFile,{throwIfNoEntry:false})
        if(!stat) continue
        if(stat.size>8*1024*1024 || stat.nlink!==1 || !stat.isFile()) throw Error('invalid')
        const doc=JSON.parse(read(mainHome,srcFile).toString('utf8').replace(/^\uFEFF/,''))
        const data=portableData(adapter?.[0],doc)
        if(data===null) continue
        if(!portableValue(data)) {entry.skipped.push('protected');continue}
        entry.files.push({rel,data,type:adapter?.[0],label:adapter?`${adapter[0]}/${file}`:file})
      } catch { entry.skipped.push('invalid-or-linked') }
    }
  }
  return entries
}

function portableData(type,doc) {
  if(type==='router'||type==='gate') {
    const map=doc?.templates
    if(!map) return null
    if(!object(map) || !Object.values(map).every(object)) throw Error('invalid')
    if(!Object.keys(map).length) return null
    if(type==='router') {
      const normalized=normalizeDoc({templates:map,defaultTemplateId:doc.defaultTemplateId})
      if(normalized.warnings.length || Object.keys(normalized.doc.templates).length!==Object.keys(map).length || Object.values(map).some(t=>t.mainModelNote)) throw Error('invalid')
      return {templates:normalized.doc.templates,defaultTemplateId:normalized.doc.defaultTemplateId}
    }
    return {templates:map,defaultId:doc.defaultId}
  }
  if(type==='prompts') {
    if(!Array.isArray(doc?.items)) throw Error('invalid')
    const items=doc.items.map(({n,text,createdAt,updatedAt})=>{
      if(!Number.isSafeInteger(n)||n<=0||typeof text!=='string'||!text||text.length>20000) throw Error('invalid')
      return {n,text,createdAt,updatedAt}
    })
    return items.length?{items}:null
  }
  if(type==='picker') {
    const items=Array.isArray(doc)?doc:doc?.items
    if(!Array.isArray(items)||items.length>500||!items.every(x=>typeof x?.p==='string'&&typeof x?.m==='string')) throw Error('invalid')
    return items.length?items.map(({p,m})=>({p,m})):null
  }
  if(!object(doc)) throw Error('invalid')
  return Object.keys(doc).length ? doc : null
}

export function mergePluginData({type,data},before) {
  const local=before===null ? {} : JSON.parse(before.toString('utf8').replace(/^\uFEFF/,''))
  if(!object(local) && !(type==='picker'&&Array.isArray(local))) throw Error('目标配置格式无效')
  const result=merge(type,data,local)
  if(before && isDeepStrictEqual(result,local)) return before
  return Buffer.from(JSON.stringify(result,null,2)+'\n')
}

function merge(type,data,local) {
  if(type==='router'||type==='gate') {
    if(local.templates!==undefined && !object(local.templates)) throw Error('目标模板格式无效')
    const templates={...local.templates}
    const out={version:1,...(type==='router'?{sessions:{}}:{}),...local,templates}
    for(const [id,value] of Object.entries(data.templates)) {
      const match=Object.hasOwn(templates,id) ? id : Object.keys(templates).find(k=>value.name && templates[k]?.name===value.name)
      const target=match || id
      const comparable=({id,createdAt,updatedAt,...rest})=>rest
      if(match && isDeepStrictEqual(comparable(templates[target]),comparable(value))) continue
      templates[target]={...value,...(value.id!==undefined?{id:target}:{})}
    }
    return out
  }
  if(type==='prompts') {
    if(local.items!==undefined && !Array.isArray(local.items)) throw Error('目标提示词格式无效')
    const key=text=>text.replace(/\r\n?/g,'\n')
    const items=[...(local.items || [])], used=new Set(items.map(x=>x.n)), texts=new Set(items.map(x=>key(x.text)))
    let nextId=Number.isSafeInteger(local.nextId)?Math.max(1,local.nextId):1
    for(const n of used) {if(!Number.isSafeInteger(n)||n<=0) throw Error('目标提示词编号无效');nextId=Math.max(nextId,n+1)}
    for(const item of data.items) {
      if(texts.has(key(item.text))) continue
      const n=nextId++
      items.push({...item,n});texts.add(key(item.text))
    }
    if(items.length>500) throw Error('提示词数量超过上限')
    return {version:1,...local,items,nextId}
  }
  if(type==='picker') {
    const items=[...(Array.isArray(local)?local:local.items || [])]
    for(const x of data) if(!items.some(y=>x.p===y.p && x.m===y.m)) items.push(x)
    if(items.length>500) throw Error('模型收藏超过 500 条')
    return Array.isArray(local)?items:{...local,items}
  }
  return mergePortable(local,data)
}
