// The registry is a journal as well as a snapshot. A version never moves: the
// registered asset can refer to it by absolute path, including during undo.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { resolveSpaceHome } from './paths.js'
import { safeRemoveDir, writeJsonAtomic } from './fs-utils.js'
import { assertNoResident, directory } from './studio/portable-guard.js'

const kinds = ['plugin', 'mcp', 'skill', 'local_tool']
const actions = ['install', 'update', 'enable', 'disable', 'rollback', 'remove']
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const maxIndex = 16 * 1024 * 1024
const bad = '在线扩展清单或路径异常 / Invalid online extension registry or path'
const changed = '扩展文件已变动或包含链接，请先核查 / Extension files changed or linked; inspect before retrying'
const busy = '此空间正在变更扩展，请稍后重试 / Another extension change is in progress in this workspace'
const interrupted = '扩展变更中断，请核查后重试原项目 / Interrupted change; inspect and retry the same extension'
const stale = '扩展状态已变化，请刷新后重新确认 / Extension changed; refresh and confirm again'
class StoreError extends Error {}
function check(ok, message = bad) { if (!ok) throw new StoreError(message) }
const clean = e => e instanceof StoreError ? e : new StoreError(bad)
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const digest = data => createHash('sha256').update(data).digest('hex')
const clone = data => JSON.parse(JSON.stringify(data))
const key = ({kind, name}) => `${kind}:${name.toLowerCase()}`
const text = (s, limit) => typeof s === 'string' && !!s && s.length <= limit && s.trim() === s && !/[\x00-\x1f\x7f]/.test(s)
function checkName(kind, name) {
  check(kinds.includes(kind) && text(name, 214) && /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name) &&
    !name.endsWith('.') && (kind === 'plugin' || !name.includes('/')), '扩展类型或名称无效 / Invalid extension kind or name')
}
function checkPlan(plan, kind, name) {
  checkName(kind, name)
  check(plan?.kind === kind && plan.name === name && text(plan.source, 8192) && text(plan.version, 512))
  if (plan.path) check(text(plan.path, 4096) && !/[\\:]/.test(plan.path) && !plan.path.split('/').some(x => !x || x === '.' || x === '..'))
  if (plan.bin != null) check(text(plan.bin, 256) && !/[\\/:]/.test(plan.bin))
  if (plan.description != null) check(typeof plan.description === 'string')
  if (plan.source.includes('://')) {
    const url = new URL(plan.source)
    check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !plan.source.includes('\\'))
  } else check(/^@?[\w-][\w.-]*(?:\/[\w.-]+)?$/.test(plan.source) && !/\/\.{1,2}$/.test(plan.source))
}
function sameSource(a, b) {
  return ['source','path','transport'].every(k => (a[k] ?? '') === (b[k] ?? ''))
}
function identity(dir) {
  const s = fs.lstatSync(dir, {bigint:true})
  check(s.isDirectory() && !path.relative(dir, fs.realpathSync.native(dir)), changed)
  return `${s.dev}:${s.ino}:${s.birthtimeNs}`
}

// Hash framed relative paths, entry types, lengths, modes and raw contents. No
// symlinks (npm stages without bin links), device files or shared hard links.
function tree(dir, version) {
  try {
    check(identity(dir) === version.identity, changed)
    const hash = createHash('sha256').update(JSON.stringify([version.id, version.plan]))
    let entries = 0, bytes = 0
    const buffer = Buffer.allocUnsafe(128 * 1024)
    function visit(parent, depth) {
      check(depth <= 80)
      for (const name of fs.readdirSync(parent).sort()) {
        const file = path.join(parent, name), s = fs.lstatSync(file)
        check(++entries <= 50000 && !s.isSymbolicLink())
        hash.update(JSON.stringify([path.relative(dir,file), s.mode, s.isDirectory() ? 'dir' : s.size]))
        if (s.isDirectory()) {
          check(!path.relative(file, fs.realpathSync.native(file)))
          visit(file, depth + 1)
        } else {
          bytes += s.size
          check(s.isFile() && s.nlink === 1 && s.size <= 256 * 1024 ** 2 && bytes <= 320 * 1024 ** 2)
          const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
          try {
            const actual = fs.fstatSync(fd)
            check(actual.isFile() && actual.ino === s.ino && actual.dev === s.dev && actual.nlink === 1)
            for (let left = s.size; left > 0;) {
              const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, left), null)
              check(n > 0)
              hash.update(buffer.subarray(0,n)); left -= n
            }
            const end = fs.fstatSync(fd)
            check(end.size === s.size && end.ctimeMs === s.ctimeMs)
          } finally { fs.closeSync(fd) }
        }
      }
    }
    visit(dir, 0)
    const result = hash.digest('hex')
    check(!version.hash || result === version.hash)
    return result
  } catch { throw new StoreError(changed) }
}

// The profile generator has no store/policy object at cold start. Its own
// manifest binds this content-only digest to a workspace and package name.
export function digestVersion(dir) {
  try {
    check(directory(dir))
    return tree(dir,{identity:identity(dir)})
  } catch { throw new StoreError(changed) }
}

// Publish a *non-empty* lock directory atomically. A stale-lock contender can
// only unlink the observed dead owner's random marker, never a successor's.
function acquire(root) {
  const lock = path.join(root, 'writer.lock'), token = `${process.pid}-${randomUUID()}`
  const temp = path.join(root, `.lock-${token}`)
  fs.mkdirSync(temp, {mode:0o700})
  try {
    fs.writeFileSync(path.join(temp,token), '', {flag:'wx',mode:0o600})
    if (stat(lock)) {
      check(directory(lock), busy)
      const files = fs.readdirSync(lock)
      if (files.length) {
        const [marker] = files, split = marker.indexOf('-'), pid = Number(marker.slice(0,split))
        check(files.length === 1 && uuid.test(marker.slice(split+1)) && Number.isSafeInteger(pid) && pid > 0, busy)
        try { process.kill(pid,0); throw new StoreError(busy) } catch (e) { check(e.code === 'ESRCH', busy) }
        const dead = path.join(lock,marker), s = stat(dead)
        check(s?.isFile() && s.nlink === 1 && s.size === 0, busy)
        fs.unlinkSync(dead)
      }
      fs.rmdirSync(lock)
    }
    fs.renameSync(temp,lock)
  } catch {
    try { if (directory(temp)) { fs.unlinkSync(path.join(temp,token)); fs.rmdirSync(temp) } } catch {}
    throw new StoreError(busy)
  }
  const verify = () => check(directory(lock) && stat(path.join(lock,token))?.isFile(), busy)
  return {verify, release() {
    try { verify(); fs.unlinkSync(path.join(lock,token)); fs.rmdirSync(lock) } catch {}
  }}
}

function validate(rows, pending) {
  check(Array.isArray(rows))
  const ids = new Set(), names = new Set()
  function version(v) {
    check(uuid.test(v?.id) && !ids.has(v.id) && /^\d+:\d+:\d+$/.test(v.identity) && /^[0-9a-f]{64}$/.test(v.hash))
    ids.add(v.id)
    checkPlan(v.plan,v.plan.kind,v.plan.name)
  }
  for (const row of rows) {
    version(row.current)
    const p = row.current.plan
    check(typeof row.enabled === 'boolean' && !names.has(key(p)))
    names.add(key(p))
    if (row.previous) {
      version(row.previous)
      checkPlan(row.previous.plan,p.kind,p.name)
      check(sameSource(row.previous.plan,p))
    }
  }
  if (pending) {
    checkName(pending.kind,pending.name)
    const row = rows.find(r => key(r.current.plan) === key(pending))
    check(!row || row.current.plan.name === pending.name)
    check(pending.detach === !!row?.enabled && (pending.detach || pending.attach))
    if (pending.attach || pending.prepared) {
      check(!pending.prepared || (pending.detach && !pending.attach))
      const v = pending.attach || pending.prepared
      if (!isDeepStrictEqual(row?.current,v) && !isDeepStrictEqual(row?.previous,v)) version(v)
      checkPlan(v.plan,pending.kind,pending.name)
      check(!row || sameSource(v.plan,row.current.plan))
    }
  }
}

export function createOnlineStore(env, hooks) {
  const {policy} = env, {spaceHome,mainHome,spaceId} = policy
  const root = path.join(spaceHome,'online-assets'), versions = path.join(root,'versions')
  const file = path.join(root,'state.json'), dir = v => path.join(versions,v.id)
  let closed = false
  function guard(write = false, recovering = false) {
    const r = policy.getSpaceRecord()
    check((!closed || recovering) && policy.spaceId === spaceId && policy.mainHome === mainHome && policy.spaceHome === spaceHome &&
      r?.id === spaceId && !r.archived && path.isAbsolute(mainHome) && !path.relative(resolveSpaceHome(mainHome,spaceId),spaceHome) &&
      directory(spaceHome), '当前空间不可用 / Workspace unavailable')
    if (write) {
      check(!policy.safeMode && !env.config?.safeMode, '安全模式只允许查看 / Safe mode is read only')
      assertNoResident(mainHome,spaceId)
    }
  }
  const seal = body => digest(JSON.stringify([spaceHome,body]))
  function load() {
    if (!directory(root) || !stat(file)) return {rows:[]}
    const s = stat(file)
    check(s?.isFile() && s.nlink === 1 && s.size <= maxIndex && directory(versions))
    const {body,checksum} = JSON.parse(fs.readFileSync(file,'utf8'))
    check(body?.schema === 1 && body.spaceId === spaceId && checksum === seal(body))
    validate(body.rows,body.pending)
    return {...body,checksum}
  }
  function read(kind) {
    try { guard(); check(kinds.includes(kind)); return load() } catch (e) { throw clean(e) }
  }
  // A crash during the very first activation has no previous row. Keep its
  // name reserved and present an error row so an approved Remove can undo it.
  function visibleRows({rows,pending}) {
    if (!pending?.attach || rows.some(r=>key(r.current.plan) === key(pending))) return rows
    return [...rows,{current:pending.attach,enabled:false}]
  }
  function names(kind) {
    return visibleRows(read(kind)).map(r=>r.current.plan).filter(p=>p.kind === kind).map(p=>p.name)
  }
  function get(kind,name) {
    checkName(kind,name)
    const row = visibleRows(read(kind)).find(r=>key(r.current.plan) === key({kind,name}))
    return row ? {plan:row.current.plan, enabled:row.enabled, ...(row.previous && {previous:row.previous.plan.version})} : null
  }
  function verify(v) { check(directory(versions), changed); tree(dir(v),v) }
  async function items(snapshot,kind,ctx) {
    const {pending} = snapshot, result = []
    for (const {current,previous,enabled} of visibleRows(snapshot)) {
      const p = current.plan
      if (p.kind !== kind) continue
      const item = {kind,name:p.name,source:p.source,version:p.version,description:p.description || '',enabled,state:'error'}
      if (p.path) item.path = p.path
      if (p.bin) item.bin = p.bin
      if (previous) item.previous = previous.plan.version
      try {
        guard()
        check(!pending || key(pending) !== key(p))
        verify(current)
        if (previous) verify(previous)
        const state = enabled ? await hooks.status(clone(p),dir(current),ctx) : 'disabled'
        if (['loaded','saved','disabled'].includes(state)) item.state = state
      } catch { /* one corrupt version must not hide the remaining assets */ }
      result.push(item)
    }
    return result
  }
  async function list(kind,ctx = {}) { return items(read(kind),kind,ctx) }

  // The hooks are atomic on rejection, and on recovery only accept their own
  // exact registration (or an already recovered state). Never undo a rejected
  // activate: it may have refused a pre-existing, manually registered asset.
  async function change(input, ctx = {}) {
    let lock
    try {
      const {kind,name,action,plan,expectedPlan,expected,scope} = clone(input)
      checkName(kind,name)
      check(actions.includes(action) && (scope === undefined || scope === 'space'))
      const staging = action === 'install' || action === 'update'
      if (staging) checkPlan(plan,kind,name)
      guard(true)
      check(!ctx.signal?.aborted, '操作已取消 / Operation cancelled')
      directory(root,true)
      lock = acquire(root)
      directory(versions,true)
      const initial = load(), {rows,pending} = initial
      let checksum = initial.checksum
      const old = rows.find(r=>key(r.current.plan) === key({kind,name}))
      check(!old || old.current.plan.name === name, '已有同名扩展 / Extension name already in use')
      const prior = old?.current.plan ?? (pending?.kind === kind && pending.name === name ? pending.attach?.plan : null)
      check(expectedPlan === undefined || isDeepStrictEqual(expectedPlan,prior ?? null), stale)
      if(expected!==undefined)check(expected===digest(JSON.stringify(get(kind,name))),stale)
      function fence(recovering = false) {
        guard(true,recovering); lock.verify()
        check(directory(versions) && load().checksum === checksum, stale)
        if (!recovering) check(!ctx.signal?.aborted, '操作已取消 / Operation cancelled')
      }
      function save(next, journal, recovering = false) {
        fence(recovering)
        const body = {schema:1,spaceId,rows:next,...(journal && {pending:journal})}
        validate(next,journal)
        const data = {body,checksum:seal(body)}
        check(Buffer.byteLength(JSON.stringify(data,null,2)) < maxIndex, '扩展清单过大 / Extension registry is too large')
        writeJsonAtomic(file,data)
        checksum = data.checksum
      }
      async function invoke(method,v,recovering = false) {
        fence(recovering)
        if (method !== 'stage') verify(v)
        const context = recovering ? {...ctx,signal:undefined,recovering:true} : ctx
        try { await hooks[method](clone(v.plan),dir(v),context) }
        catch (e) {
          const message = e?.message
          if (text(message,512) && message.includes(' / ') && !/[\\/\r\n]|(?:password|token|secret)\s*[:=]/i.test(message.replaceAll(' / ',''))) throw new StoreError(message)
          throw new StoreError(method === 'stage' ? '下载或依赖准备失败 / Download or dependency staging failed' :
            '扩展注册变更失败，请检查同名冲突和本地改动 / Registration failed; check for name conflicts or local edits')
        }
      }
      function discard(v) {
        // A failed cleanup is an orphan, not grounds to undo a committed switch.
        // Never sweep unreferenced directories or trust a replacement by name.
        try {
          fence(true)
          if (identity(dir(v)) !== v.identity) return
          if (v.hash) verify(v)
          safeRemoveDir(dir(v))
        } catch {}
      }
      async function restore(detached, attached, prepared) {
        try {
          // A crash or persistent write failure can leave an older journal
          // even though the original registration has already been restored.
          // Only the hook can prove exact ownership, not a name match.
          if (pending && detached && attached) {
            fence(true)
            const state = await hooks.status(clone(old.current.plan),dir(old.current),{...ctx,signal:undefined,recovering:true})
            if (['loaded','saved','disabled'].includes(state)) return save(rows,null,true)
          }
          if (attached) await invoke('deactivate',attached,true)
          if (detached) {
            // If we die during compensation, a second pass must not try to
            // remove the incoming version after the original was restored.
            // Keep restoring on ENOSPC: invoke has its own identity/CAS fence.
            try { save(rows,{kind,name,detach:true,...(prepared && {prepared})},true) } catch {}
            await invoke('activate',old.current,true)
          }
          save(rows,null,true)
        } catch { throw new StoreError(interrupted) }
      }
      if (pending) {
        // No reads or unrelated writes may (re)execute code after a crash.
        check(pending.name === name && pending.kind === kind, interrupted)
        if (old) verify(old.current)
        const candidate = pending.attach || pending.prepared
        const prepared = candidate && ![old?.current.id,old?.previous?.id].includes(candidate.id) ? candidate : null
        await restore(pending.detach,pending.attach,prepared)
        if (prepared) discard(prepared)
        if (!old && action === 'remove') return {items:await items({rows},kind,ctx),needsReload:pending.attach.plan.needsReload ?? ['mcp','plugin'].includes(kind)}
        throw new StoreError('已恢复中断前状态，请刷新后重新确认 / Previous state restored; refresh and confirm again')
      }
      if (action === 'install') check(!old, '已有同名扩展 / Extension name already in use')
      else check(old, '扩展不存在 / Extension not found')
      if (action === 'update') check(sameSource(old.current.plan,plan), '更新不允许替换来源 / Update cannot change the original source')
      if (action === 'rollback') check(old.previous, '没有可回退的版本 / No previous version available')
      if (old) verify(old.current)
      if (old?.previous) verify(old.previous)
      if ((action === 'enable' && old.enabled) || (action === 'disable' && !old.enabled)) return {items:await items(initial,kind,ctx),needsReload:false}
      const enabled = action === 'enable' || (!['remove','disable'].includes(action) && (old?.enabled ?? true))
      let staged, journaled = false, detached = false, attached, next, current
      try {
        if (staging) {
          const v = {id:randomUUID(),plan}
          fs.mkdirSync(dir(v),{mode:0o700})
          v.identity = identity(dir(v)); staged = v
          await invoke('stage',v)
          fence()
          v.hash = tree(dir(v),v)
          // Disabled updates have no deactivate hook to recheck after download.
          if (old && !old.enabled) verify(old.current)
        }
        current = staged || (action === 'rollback' ? old.previous : old.current)
        const previous = action === 'rollback' || action === 'update' ? old.current : old?.previous
        next = rows.filter(r=>r !== old)
        if (action !== 'remove') next.push({current,enabled,...(previous && {previous})})
        const journal = {kind,name,detach:!!old?.enabled}
        if (journal.detach) {
          save(rows,staged ? {...journal,prepared:staged} : journal); journaled = true
          await invoke('deactivate',old.current); detached = true
        }
        if (enabled) {
          save(rows,{...journal,attach:current}); journaled = true
          await invoke('activate',current); attached = current
          verify(current)
        }
        save(next)
      } catch (e) {
        if (journaled) await restore(detached,attached,staged)
        if (staged) discard(staged)
        throw e
      }
      // Receipt generation and garbage collection are outside the transaction:
      // no status error can roll back a committed change or reuse a deleted dir.
      if (action === 'remove') discard(old.current)
      if (old?.previous && ['update','remove'].includes(action)) discard(old.previous)
      const reload = p => p.needsReload ?? ['mcp','plugin'].includes(kind)
      return {items:await items({rows:next},kind,ctx),needsReload:!!((detached && reload(old.current.plan)) || (attached && reload(current.plan)))}
    } catch (e) { throw clean(e) }
    finally { lock?.release() }
  }
  return {names,get,list,change,dispose(){ closed = true }}
}
