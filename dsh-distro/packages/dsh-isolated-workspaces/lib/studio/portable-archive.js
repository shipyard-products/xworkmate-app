import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { component, directory } from './portable-guard.js'
import { bindings, check, decode, digest, identity, limit, read, readJson, regular, utf8, writeNew } from './portable-files.js'

const kinds = ['config','layout','materials','memory','sessions']
const dependencies = ['plugins','skills','tools','groups','models']
const secret = /(?:(?:authorization|cookie|pass(?:word|wd)?|access[_-]?key|api[ _-]?key|credentials?|secret|token)[\s"']*[:=]|(?:密码|密钥|令牌)\s*[:：=]|\b(?:bearer|basic)\s+\S+|-----BEGIN [^-]*PRIVATE KEY|(?:sk[-_]|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|eyJ)[\w.+/-]{4,}|:\/\/[^\s/]+:[^\s/]*@|[\w+=]{48,})/i
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const iso = () => new Date().toISOString()
const hash = obj => digest(JSON.stringify(obj))

function safeText(text) {
  check(typeof text === 'string' && !/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u.test(text) &&
    !secret.test(text.normalize('NFKC')), '含疑似凭据或二进制内容，请先脱敏 / Sensitive or binary content')
  return text
}

function shape(obj, fields) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).length === fields.length &&
    fields.every(k => Object.hasOwn(obj,k)), 'Unexpected archive fields')
}

function refs(space) {
  return {plugins:space.plugins || [], skills:space.allowedSkills || [], tools:space.allowedLocalTools || [],
    groups:space.allowedGroups || [], models:space.models?.allowed || []}
}

function configuration(space) {
  return { ...refs(space), defaultModel:space.models?.defaultModel || null,
    isolation:space.isolationMode === 'isolated' ? 'isolated' : 'normal',
    ledger:space.ledger?.mode === 'isolated-subdir' ? 'isolated-subdir' : 'shared-primary' }
}

// These are inert dependency references, never patterns for files or grants.
function reference(key, value) {
  if (typeof value !== 'string') return false
  if (value === '*') return ['groups','skills','models'].includes(key)
  if (key === 'groups' && /^(?:builtin|plugin|mcp):\*$/.test(value)) return true
  return /^[@\w][@\w.:/+\-]{0,179}$/.test(value) && !value.includes('..') && !value.includes('://') && !!safeText(value)
}

function configDoc(text) {
  const doc = decode(text)
  shape(doc,[...dependencies,'defaultModel','isolation','ledger'])
  check(['isolated','normal'].includes(doc.isolation) && ['isolated-subdir','shared-primary'].includes(doc.ledger))
  for (const key of dependencies) {
    const list = doc[key]
    check(Array.isArray(list) && list.length <= 1000 && list.every(v => reference(key,v)))
  }
  check(doc.defaultModel === null || doc.models.includes(doc.defaultModel) ||
    ((!doc.models.length || doc.models.includes('*')) && reference('models',doc.defaultModel) && /^[^/]+\/[^/].*$/.test(doc.defaultModel)),
    'Default model outside declared model list')
  return doc
}

const layoutKeys = ['color','home','sidebar','quick','shortcuts','panels']
export function layoutConfig(text) {
  const config = decode(text)
  shape(config,layoutKeys)
  const parts = ['roles','presets','flows','knowledge']
  const pages = ['dashboard',...parts]
  check(typeof config.color === 'string' && /^#[a-f0-9]{6}$/i.test(config.color) && pages.includes(config.home),'Invalid layout')
  for (const key of ['sidebar','quick','panels']) {
    const choices = key === 'panels' ? ['knowledge','presets','forms','history'] : parts
    const list = config[key]
    check(Array.isArray(list) && list.length <= choices.length && new Set(list).size === list.length && list.every(v=>choices.includes(v)), 'Invalid panel or action')
  }
  const map = config.shortcuts
  check(map && typeof map === 'object' && !Array.isArray(map) && Object.keys(map).every(k=>pages.includes(k) &&
    typeof map[k] === 'string' && /^Alt\+Shift\+[1-9]$/.test(map[k])) && new Set(Object.values(map)).size === Object.keys(map).length,'Invalid shortcuts')
  return config
}

export function dashboardState(home,space) {
  const spaceHome = path.join(home,'workspaces',space.id)
  check(directory(spaceHome),'Missing local workspace')
  const dir = path.join(spaceHome,'studio','dashboard')
  const file = path.join(dir,'layout.json')
  if (!directory(dir) || !fs.lstatSync(file,{throwIfNoEntry:false})) return {spaceHome, revision:0}
  const data = readJson(file,65536)
  check(data?.schema === 1 && Number.isSafeInteger(data.revision) && data.config,'Invalid local layout')
  return {spaceHome, revision:data.revision, body:JSON.stringify(Object.fromEntries(layoutKeys.map(key=>[key,data.config[key]])),null,2)}
}

function relative(str) {
  check(typeof str === 'string' && str.length <= 240 && str.split('/').length <= 10, 'Invalid relative path')
  for (const part of str.split('/')) {
    component(part)
    check(!/^\.|credentials?|secret|tokens?|password|api[_-]?key|passwd|^node_modules$|^id_(rsa|ed25519)|^private|^cookies?|^AGENTS\.md$/i.test(part), 'Sensitive or hidden path')
  }
  return safeText(str)
}

function validateName(kind, name) {
  relative(name)
  if (kind === 'config') check(name === 'reference.json')
  else if (kind === 'layout') check(name === 'dashboard.json')
  else if (kind === 'sessions') check(/^[^/]+\/[^/]+\/session(?:\.v[34])?\.jsonl(?:\.zstd)?$/.test(name), 'Expected slug/id/session.v4.jsonl[.zstd]')
  else if (kind === 'memory') check(/^(?:LEDGER|JOURNAL|LESSONS|GOALS|DECISIONS|(?:decisions|goals|lessons)\/[dgle][0-9]+)\.md$/i.test(name), 'Use a ledger document or card')
  else check(/\.(md|txt)$/i.test(name) && !/(?:^|\/)[^/]*ledger-memory(?:\/|$)/i.test(name), 'Only .md or .txt materials')
}

function sessionText(buffer, compressed) {
  if (compressed) {
    check(typeof zlib.zstdDecompressSync === 'function','Zstd requires Node 24')
    const chunks = []
    let left = limit*4
    while (buffer.length) {
      check(left > 0 && chunks.length < 2048,'Session too large')
      const part = zlib.zstdDecompressSync(buffer,{info:true,maxOutputLength:left})
      check(part.engine.bytesWritten > 0)
      chunks.push(part.buffer)
      left -= part.buffer.length
      buffer = buffer.subarray(part.engine.bytesWritten)
    }
    buffer = Buffer.concat(chunks)
  }
  const messages = []
  for (const line of utf8(buffer).split(/\r?\n/)) {
    if (!line.trim()) continue
    const event = decode(line)
    if (event?.surfaceOp != null && event.surfaceOp !== 'append') continue
    const role = { 'user/message':'user', 'assistant/message':'assistant', user:'user', assistant:'assistant' }[event?.type]
    if (role !== 'user' && role !== 'assistant') continue
    const msg = event.type === 'user/message' ? event.data : event.type === 'assistant/message' ? event.data?.message : event
    if (event.type === 'user/message' && msg?.source?.kind !== 'user') continue
    if (event.type === 'user' && msg.source && msg.source.kind !== 'user') continue
    const value = msg?.content ?? msg?.text
    const body = Array.isArray(value) ? value.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n') : value
    if (typeof body === 'string' && body.trim()) messages.push(`${role}: ${body}`)
  }
  check(messages.length, 'No supported messages')
  return messages.join('\n\n')
}

function memoryDir(root,space) {
  const ledger = space.ledger || {}
  const base = ledger.mode === 'isolated-subdir' ? path.join(root,component(ledger.customMemoryRoot || `.dsh-workspace-ledger-${space.id}`)) : root
  check(directory(base),'Ledger directory missing')
  const manifest = ['.ledger-memory.json','.dsh-ledger.json'].map(n => path.join(base,n)).find(f => fs.lstatSync(f,{throwIfNoEntry:false}))
  check(manifest,'No ledger manifest')
  const name = component(readJson(manifest,65536).memoryRoot)
  check(/^[^.].*-ledger-memory$/i.test(name),'Unsupported memory root')
  return path.join(base,name)
}

export function selection(list) {
  check(Array.isArray(list) && list.length > 0 && list.length <= kinds.length && new Set(list).size === list.length && list.every(s => kinds.includes(s)), 'Select one or more sections')
  return list
}

export function pack(home,space,args) {
  const entries = []
  const roots = bindings(home, space)
  let bytes = 0
  for (const kind of selection(args.sections)) {
    const names = kind === 'config' ? ['reference.json'] : kind === 'layout' ? ['dashboard.json'] : args[kind]
    check(Array.isArray(names) && names.length && entries.length + names.length <= 32, 'Select 1–32 documents')
    for (const name of names) {
      validateName(kind,name)
      let body
      if (kind === 'config') body = JSON.stringify(configuration(space),null,2)
      else if (kind === 'layout') {
        body = dashboardState(home,space).body
        check(body,'请先在空间保存一次首页布局 / Save a dashboard layout first')
      }
      else {
        const primary = roots[0]?.dir
        check(primary || kind === 'sessions','Missing or unsafe primary directory')
        const base = kind === 'sessions' ? path.join(home,'workspaces',space.id,'sessions') :
          kind === 'memory' ? memoryDir(primary,space) : primary
        const data = read(path.join(base,...name.split('/')))
        body = kind === 'sessions' ? sessionText(data,name.endsWith('.zstd')) : utf8(data)
      }
      bytes += Buffer.byteLength(body)
      check(bytes <= limit, 'Maximum archive size: 1 MiB')
      entries.push({kind,name,body:safeText(body)})
    }
  }
  return unpack({schema:'studio-text-1',entries,checksum:hash(entries)})
}

export function unpack(doc) {
  shape(doc,['schema','entries','checksum'])
  check(doc.schema === 'studio-text-1' && Array.isArray(doc.entries) && doc.entries.length && doc.entries.length <= 32, 'Invalid portable archive')
  const seen = new Set()
  for (const entry of doc.entries) {
    shape(entry,['kind','name','body'])
    const {kind,name,body} = entry
    check(kinds.includes(kind))
    validateName(kind,name)
    const key = kind+'/'+name.normalize('NFC').toLowerCase()
    check(!seen.has(key),'Duplicate document')
    seen.add(key)
    safeText(body)
    if (kind === 'config') configDoc(body)
    if (kind === 'layout') layoutConfig(body)
  }
  check(Buffer.byteLength(JSON.stringify(doc)) <= limit && doc.checksum === hash(doc.entries),'Archive too large or checksum mismatch')
  return doc
}

function recordFile(root,type,id) {
  check(typeof id === 'string' && uuid.test(id),'Invalid record ID')
  return path.join(root,`${type}-${id}.json`)
}

export function saveArchive(root,doc) {
  const id = randomUUID()
  directory(root,true)
  writeNew(recordFile(root,'backup',id),JSON.stringify(doc))
  return id
}

export const loadArchive = (root,id) => unpack(readJson(recordFile(root,'backup',id)))

export function records(root) {
  if (!directory(root)) return []
  const result = []
  const handle = fs.opendirSync(root)
  try {
    let entry
    while ((entry = handle.readSync())) {
      const [,type,id] = /^(backup|restore)-([a-f0-9-]+)\.json$/.exec(entry.name) || []
      if (!type || !uuid.test(id) || !entry.isFile()) continue
      const st = regular(recordFile(root,type,id))
      result.push({id,type,at:st.mtime.toISOString(),bytes:st.size})
      check(result.length <= 1024,'Too many archives; move old records offline')
    }
  } finally { handle.closeSync() }
  return result.sort((a,b)=>b.at.localeCompare(a.at))
}

function destination(home,space,index) {
  check(Number.isInteger(index) && index >= 0,'Invalid target binding')
  const target = bindings(home,space)[index]
  check(target,'Missing or unsafe destination')
  return target
}

export function plan(home,space,doc,sections,index) {
  const target = destination(home,space,index)
  selection(sections)
  const entries = doc.entries.filter(e => sections.includes(e.kind))
  check(sections.every(s => entries.some(e => e.kind === s)), 'Section not present in archive')
  const config = entries.find(e => e.kind === 'config')
  const missing = {}
  if (config) {
    const wanted = configDoc(config.body), declared = refs(space)
    for (const key of dependencies) missing[key] = wanted[key].filter(x => !declared[key].includes(x))
  }
  return {index,target,entries,missing,requiresAccountReview:true,sharedHostRequired:space.isolationMode !== 'isolated',
    fingerprint:hash([doc.checksum,space.id,space.updatedAt,configuration(space),index,target,sections])}
}

// Clip names, never restore executable suffixes or instructions into an active
// location. Only newly created, flat directories can be rolled back.
function output(entry,i) {
  return `${String(i+1).padStart(2,'0')}-${entry.kind}-${path.basename(entry.name).slice(0,110)}.txt`
}

function removeFiles(dir,items) {
  for (const item of items) {
    const file = path.join(dir,component(item.file))
    check(identity(regular(file)) === item.identity && digest(read(file)) === item.hash,'Document changed; retained')
    fs.unlinkSync(file)
  }
  fs.rmdirSync(dir)
}

export function restore(root,proposal) {
  const id = randomUUID()
  const {index,target,entries} = proposal
  directory(root,true)
  check(directory(target.dir) && identity(fs.lstatSync(target.dir)) === target.identity,'Target changed')
  const dir = path.join(target.dir,'Workspace-Restore-'+id)
  fs.mkdirSync(dir,{mode:0o700})
  const items = []
  try {
    const created = identity(fs.lstatSync(dir))
    for (const [i,entry] of entries.entries()) {
      const file = component(output(entry,i))
      const key = writeNew(path.join(dir,file),entry.body)
      items.push({file,identity:key,hash:digest(entry.body)})
    }
    writeNew(recordFile(root,'restore',id),JSON.stringify({id,index,parent:target.identity,created,items,at:iso()}))
    return {id,dir,count:items.length}
  } catch (error) {
    try { removeFiles(dir,items) } catch { throw Error(`Partial restore retained: Workspace-Restore-${id}`) }
    throw error
  }
}

export function rollback(home,space,root,id,apply = false) {
  const file = recordFile(root,'restore',id)
  const doc = readJson(file)
  check(doc.id === id && Array.isArray(doc.items) && doc.items.length && doc.items.length <= 32,'Invalid receipt')
  const target = destination(home,space,doc.index)
  const dir = path.join(target.dir,'Workspace-Restore-'+id)
  const unchanged = 'Files changed; rollback stopped'
  check(target.identity === doc.parent && directory(dir) && identity(fs.lstatSync(dir)) === doc.created, unchanged)
  const names = new Set(fs.readdirSync(dir))
  check(names.size === doc.items.length,unchanged)
  for (const item of doc.items) {
    const leaf = path.join(dir,component(item.file))
    check(/^\d\d-(?:config|layout|materials|memory|sessions)-.+\.txt$/.test(item.file) && names.delete(item.file) &&
      identity(regular(leaf)) === item.identity && digest(read(leaf)) === item.hash, unchanged)
  }
  if (apply) {
    removeFiles(dir,doc.items)
    if (hash(readJson(file)) === hash(doc)) fs.unlinkSync(file)
  }
  return {dir,count:doc.items.length,fingerprint:hash(doc)}
}
