// Read-only disk projection. Pass only registry-selected IDs, never paths from a tool call.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { resolveSpaceHome } from './paths.js'

const MiB = 1024 ** 2, CHUNK = MiB, FRAME = 32 * MiB, TOTAL = 2 * 1024 * MiB
const names = ['session.v4.jsonl.zstd','session.v4.jsonl','session.v3.jsonl.zstd','session.v3.jsonl','session.jsonl.zstd','session.jsonl']
const uuid = /^(?:session-)?([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i
const key = id => uuid.exec(id)?.[1].toLowerCase() ?? id
const hash = text => createHash('sha256').update(text).digest('hex').slice(0,24)
const bound = (n,d,max) => Math.max(1,Math.min(max,Math.trunc(Number(n)) || d))
function fail(code) { throw Object.assign(new Error(code), {historyCode:code}) }
function checkTime(end) { if (Date.now() > end) fail('TIME_LIMIT') }

// Snapshot length, do not chase appends. Node 24 consumes only one zstd frame per
// sync call; retry only an incomplete frame, not bad data. Never join the archive.
function* blocks(file,stat,end) {
  if (stat.size > TOTAL) fail('FILE_LIMIT')
  const compressed = file.endsWith('.zstd')
  if (compressed && !zlib.zstdDecompressSync) fail('ZSTD_UNAVAILABLE')
  const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const live = fs.fstatSync(fd)
    if (!live.isFile() || live.ino !== stat.ino || live.dev !== stat.dev || live.nlink !== 1) fail('UNSAFE_FILE')
    let pos = 0, rest = Buffer.alloc(0), decoded = 0, need = CHUNK
    while (pos < stat.size || rest.length) {
      checkTime(end)
      if (rest.length < need && pos < stat.size) {
        const next = Buffer.allocUnsafe(Math.min(need-rest.length,stat.size-pos))
        const n = fs.readSync(fd,next,0,next.length,pos)
        if (!n) fail('FILE_CHANGED')
        pos += n
        rest = rest.length ? Buffer.concat([rest,next.subarray(0,n)]) : next.subarray(0,n)
      }
      if (!compressed) { yield rest; rest = Buffer.alloc(0); continue }
      let result
      try {
        result = zlib.zstdDecompressSync(rest,{info:true,maxOutputLength:FRAME,params:{[zlib.constants.ZSTD_d_windowLogMax]:25}})
      } catch (e) {
        if (e.code === 'Z_BUF_ERROR' && pos < stat.size) {
          if (rest.length >= FRAME) fail('FRAME_LIMIT')
          need = Math.min(FRAME, Math.max(CHUNK,rest.length*2)); continue
        }
        fail(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'FRAME_LIMIT' : e.code === 'Z_BUF_ERROR' ? 'TRUNCATED_FRAME' : 'BAD_FRAME')
      }
      const used = result.engine.bytesWritten
      if (!used || used > rest.length) fail('BAD_FRAME')
      rest = rest.subarray(used)
      // Refill only at the next boundary or after Z_BUF_ERROR (avoid copying each frame).
      need = rest.length ? 0 : CHUNK
      decoded += result.buffer.length
      if (decoded > TOTAL) fail('DECODE_LIMIT')
      yield result.buffer
    }
  } finally { fs.closeSync(fd) }
}

function* lines(file,stat,end) {
  const decoder = new TextDecoder('utf-8',{fatal:true})
  let pending = [], bytes = 0
  function decode(b) { try { return decoder.decode(b) } catch { fail('BAD_UTF8') } }
  for (const chunk of blocks(file,stat,end)) {
    for (let from=0; from<chunk.length;) {
      const idx = chunk.indexOf(10,from)
      const part = chunk.subarray(from,idx < 0 ? chunk.length : idx)
      bytes += part.length
      if (bytes > FRAME) fail('LINE_LIMIT')
      if (idx < 0) { pending.push(Buffer.from(part)); break }
      yield decode(pending.length ? Buffer.concat([...pending,part],bytes) : part)
      pending = []; bytes = 0; from = idx+1
    }
  }
  if (bytes) yield decode(Buffer.concat(pending,bytes))
}

function visible(row) {
  if (row.hidden || row.private || row.internal || row.reasoningOnly) return
  if (row.surfaceOp != null && row.surfaceOp !== 'append') return
  const user = row.type === 'user/message', assistant = row.type === 'assistant/message'
  if (!user && !assistant && !['user','assistant','message',undefined].includes(row.type)) return
  const m = user ? row.data : assistant ? row.data?.message : row.message ?? row.payload?.message ?? row
  if (!m || m.hidden || m.internal || m.private || m.reasoningOnly) return
  const role = user ? 'user' : assistant ? 'assistant' : m.role || row.type
  if (!['user','assistant'].includes(role) || (m.role && m.role !== role)) return
  const source = m.source ?? row.source
  if (role === 'user' && (user || source != null) && source?.kind !== 'user') return
  const body = m.content ?? m.text
  const text = typeof body === 'string' ? body : Array.isArray(body) ? body.map(b =>
    typeof b === 'string' ? b : b?.type === 'text' && !b.hidden && !b.private && !b.internal && typeof b.text === 'string' ? b.text : '').filter(Boolean).join('\n') : ''
  if (text.trim()) return {role,text}
}

function project({file,id,stat},opts,end) {
  if (!stat.isFile() || stat.nlink !== 1) fail('UNSAFE_FILE')
  const words = opts.words || [], missing = new Set(words), matches = [], messages = []
  let title = '', first = '', cwd = '', agentPreset = null, sessionId = id, count = 0, eligible = 0
  let createdAt = stat.birthtime.toISOString(), last = null, lastAssistantSnippet = '', valid = 0, invalid = 0, kept = 0
  const max = bound(opts.lastMessages,12,40)
  for (const line of lines(file,stat,end)) {
    checkTime(end)
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { invalid++; continue }
    if (!row || typeof row !== 'object' || Array.isArray(row)) { invalid++; continue }
    const stamp = row.time ?? row.timestamp ?? row.createdAt
    const date = ['string','number'].includes(typeof stamp) ? new Date(stamp) : null
    const at = date && Number.isFinite(date.getTime()) ? date.toISOString() : null
    valid++
    if (row.type === 'session') {
      if (typeof row.id === 'string' && row.id) {
        if (key(row.id) !== key(id)) fail('ID_MISMATCH')
        sessionId = row.id
      }
      if (at) createdAt = at
      if (typeof row.cwd === 'string') cwd = row.cwd.slice(0,2048)
      if (typeof row.agentPreset === 'string') agentPreset = row.agentPreset.slice(0,256)
      continue
    }
    if (['session/title','session-title','title','rename'].includes(row.type)) {
      const t = row.title || row.data?.title || row.payload?.title
      if (typeof t === 'string' && t.trim()) title = t.trim().slice(0,512)
      continue
    }
    if (row.type === 'working-directory/change' && typeof row.data?.cwd === 'string') cwd = row.data.cwd.slice(0,2048)
    if (row.type === 'agent-preset/selected' && typeof row.data?.agentPreset === 'string') agentPreset = row.data.agentPreset.slice(0,256)
    const msg = visible(row)
    if (!msg) continue
    const {role,text} = msg, seq = Number.isSafeInteger(row.seq) ? row.seq : undefined
    count++
    if (!first && role === 'user') first = text.slice(0,256).replace(/\s+/g,' ').slice(0,60)
    last = {role,text:text.slice(0,180)}
    if (role === 'assistant') lastAssistantSnippet = text.slice(0,400)
    if (words.length) {
      const low = text.toLowerCase()
      let hit = -1
      for (const word of words) {
        const i = low.indexOf(word)
        if (i >= 0) { missing.delete(word); if (hit < 0) hit = i }
      }
      if (hit >= 0) {
        matches.push({role,seq,at,snippet:text.slice(Math.max(0,hit-60),hit+140)})
        if (matches.length > 3) matches.shift()
      }
    }
    if (opts.full) {
      if ((kept += text.length) > 12*MiB || count > 100000) fail('PROJECTION_LIMIT')
      messages.push({role,seq,at,text})
    } else if (opts.action === 'read' && (opts.beforeSeq == null || seq < opts.beforeSeq)) {
      eligible++
      messages.push({role,seq,at,text:text.length > 4000 ? `${text.slice(0,4000)}\n...(已截断，共 ${text.length} 字符)` : text})
      if (messages.length > max) messages.shift()
    }
  }
  if (!valid) fail('EMPTY_OR_INVALID')
  title ||= first || '(空会话)'
  const meta = [sessionId,title,cwd,...(uuid.test(sessionId)?['session-'+key(sessionId)]:[])].map(s=>s.toLowerCase())
  const matched = [...missing].every(word=>meta.some(s=>s.includes(word)))
  const summary = {sessionId,title,cwd,agentPreset,createdAt,updatedAt:stat.mtime.toISOString(),messageCount:count,
    lastRole:last?.role || null,lastSnippet:last?.text || '',...(invalid ? {invalidLines:invalid} : {})}
  if (opts.full) return {...summary,filePath:file,sizeBytes:stat.size,lastAssistantSnippet,messages}
  if (opts.action === 'read') return {sessionId,title,cwd,agentPreset,createdAt,updatedAt:summary.updatedAt,messageCount:count,invalidLines:invalid,recentMessages:messages,hasMore:eligible > messages.length,
    nextBeforeSeq:eligible > messages.length ? messages[0]?.seq ?? null : null}
  if (matches.length) Object.assign(summary,{matches,matchSnippets:matches.map(m=>`[${m.role}] ${m.snippet}`)})
  return {summary,matched}
}

function fileId(file) {
  const name = path.basename(file)
  return names.includes(name) ? path.basename(path.dirname(file)) : name.replace(/\.jsonl(?:\.zstd)?$/,'')
}
export function parseSpaceSessionFile(file) {
  try { return project({file,id:fileId(file),stat:fs.lstatSync(file)},{full:true},Date.now()+15000) } catch { return null }
}

function collect(mainHome,space,exact,files,warn,end) {
  const main = space.mainProfile === true && space.id === 'main'
  const home = main ? path.resolve(mainHome) : resolveSpaceHome(mainHome,space.id), root = path.join(home,'sessions')
  const issue = (code,id) => warn({spaceId:space.id,sessionId:id,code})
  function walk(dir,depth) {
    checkTime(end)
    if (depth > 4) return
    const entries = fs.readdirSync(dir,{withFileTypes:true})
    const standard = names.find(n=>entries.some(e=>e.name === n))
    for (const ent of entries) {
      if (standard && ent.name !== standard) continue
      const file = path.join(dir,ent.name)
      try {
        if (ent.isSymbolicLink()) { if (!exact || key(ent.name) === exact || standard) issue('UNSAFE_LINK'); continue }
        if (ent.isDirectory()) {
          if (!fs.lstatSync(file).isDirectory()) { issue('UNSAFE_LINK'); continue }
          walk(file,depth+1); continue
        }
        if (!ent.isFile() || !/\.jsonl(?:\.zstd)?$/.test(ent.name)) continue
        const id = fileId(file)
        if (exact && key(id) !== exact) continue
        const stat = fs.lstatSync(file)
        if (!stat.isFile() || stat.nlink !== 1) { issue('UNSAFE_FILE',id); continue }
        if (files.length >= 50000) fail('ENTRY_LIMIT')
        files.push({space,file,id,stat,tie:hash(file)})
      } catch (e) { if (e.historyCode) throw e; issue('IO_ERROR') }
    }
  }
  try {
    for (const dir of main ? [home,root] : [path.dirname(home),home,root]) if (!fs.lstatSync(dir).isDirectory()) return issue('UNSAFE_ROOT')
    walk(root,0)
  } catch (e) { if (e.historyCode) throw e; if (e.code !== 'ENOENT') issue('IO_ERROR') }
}

// Cursor is a position, not a file path or permission grant. Re-enumerate the
// caller's current scope on every page; newly appended sessions sort ahead.
export function runHistory(opts) {
  const {mainHome,spaces,action,query='',cursor,sessionId,beforeSeq} = opts
  const read = action === 'read', limit = bound(opts.limit,25,100), files = [], warnings = [], sessions = []
  const words = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean)
  const exact = key(String(sessionId || '').trim()) || (words.length === 1 && uuid.test(words[0]) ? key(words[0]) : '')
  if (read && !sessionId?.trim()) fail('SESSION_ID_REQUIRED')
  if (beforeSeq != null && (!read || !Number.isSafeInteger(beforeSeq) || beforeSeq < 0)) fail('INVALID_BEFORE_SEQ')
  if (words.length > 32 || query.length > 1024) fail('QUERY_LIMIT')
  const scope = hash(JSON.stringify([spaces.map(s=>s.id).sort(),query,exact]))
  if (cursor && (read || !new RegExp(`^${scope}:\\d+:[a-f0-9]{24}$`).test(cursor))) fail('INVALID_CURSOR')
  const [,time,token] = cursor ? cursor.split(':') : []
  let warningCount=0, scanned=0, nextCursor=null, lastPosition=null, timedOut=false
  const warn = item => { warningCount++; if (warnings.length < 12) warnings.push(item) }
  const end = Date.now()+20000
  for (const space of spaces) collect(mainHome,space,exact,files,warn,end)
  if (read && files.length > 1) return {error:'AMBIGUOUS_ID',spaceIds:[...new Set(files.map(f=>f.space.id))]}
  files.sort((a,b)=>Math.trunc(b.stat.mtimeMs)-Math.trunc(a.stat.mtimeMs) || a.tie.localeCompare(b.tie))
  for (const f of files) {
    const ms = Math.trunc(f.stat.mtimeMs)
    if (cursor && (ms > +time || (ms === +time && f.tie.localeCompare(token) <= 0))) continue
    if (sessions.length >= limit || (scanned && Date.now() > end-5000)) { nextCursor = lastPosition; break }
    const identity = {spaceId:f.space.id,spaceName:f.space.name,spaceRuntimeState:f.space.state}
    try {
      const result = project(f,{...opts,words},end)
      const summary = read ? result : result.summary
      if (summary.invalidLines) warn({spaceId:f.space.id,sessionId:f.id,code:'BAD_LINES',count:summary.invalidLines})
      if (read) return {...identity,...summary,warnings,partial:warningCount>0}
      if (result.matched) sessions.push({...identity,...summary})
    } catch (e) {
      const code = e.historyCode || 'IO_ERROR'
      if (code === 'TIME_LIMIT' && lastPosition) { nextCursor = lastPosition; timedOut=true; break }
      warn({spaceId:f.space.id,sessionId:f.id,code})
    }
    scanned++; lastPosition = `${scope}:${ms}:${f.tie}`
  }
  if (read) return {error:warnings[0]?.code || 'NOT_FOUND',warnings}
  return {sessions,scanned,spaceCount:spaces.length,nextCursor,timedOut,partial:warningCount>0 || !!nextCursor,warningCount,warnings}
}

function single(opts,action) { return {...opts,action,spaces:[{id:opts.spaceId,name:opts.spaceName || ''}]} }
export function readSpaceSessionHistory(opts) {
  const result = runHistory(single({lastMessages:10,...opts},'read'))
  return result.error ? null : result
}
export function scanSpaceSessionsFromDisk(opts) { return runHistory(single({limit:30,...opts},'search')).sessions }

export function historyAsync(options,signal) {
  return new Promise(resolve=>{
    if (signal?.aborted) return resolve({error:'CANCELLED'})
    const worker = new Worker(new URL('./session-history-worker.js',import.meta.url),{
      workerData:options,execArgv:[],resourceLimits:{maxOldGenerationSizeMb:256}})
    let done = false
    const finish = result => {
      if (done) return
      done = true
      clearTimeout(timer); signal?.removeEventListener?.('abort',cancel)
      worker.removeAllListeners('message'); void worker.terminate(); resolve(result)
    }
    const cancel = ()=>finish({error:'CANCELLED'})
    const timer = setTimeout(()=>finish({error:'TIME_LIMIT'}),24500)
    signal?.addEventListener?.('abort',cancel,{once:true})
    worker.once('message',finish)
    worker.once('error',()=>finish({error:'WORKER_FAILED'}))
    worker.once('exit',()=>finish({error:'WORKER_EXIT'}))
  })
}
export async function localHistoryAsync(opts) {
  const result = await historyAsync(single(opts,'read'))
  return result.error ? null : result
}
