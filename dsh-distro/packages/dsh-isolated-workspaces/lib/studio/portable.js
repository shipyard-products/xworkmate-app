import { randomUUID } from 'node:crypto'
import { assertNoResident, portableRoot } from './portable-guard.js'
import { bindings, check } from './portable-files.js'
import { claim, inspectResident, launcher, reserve, residentState } from './portable-resident.js'
import { dashboardState, layoutConfig, loadArchive, pack, plan, records, restore, rollback, saveArchive, unpack } from './portable-archive.js'

const help = {
  list:'Active spaces. Supply spaceId for other actions.',
  status:'Bindings, runtime, resident handoff, local backup and rollback IDs; no launch credentials.',
  contents:'backupId. Show available section keys and count, not text.',
  backup:'sections:["config"] for AI. In UI also select materials, memory, sessions and supply relative filename arrays by section.',
  preflight:'backupId, sections, rootIndex (0 = primary). Compare declared dependencies. No automatic setup or login.',
  rollbackPreview:'restoreId. Verify all original restored files are unchanged.',
  manual:'Only in panel: window, download, upload archive for preflight, restore, applyLayout (stopped; undo via dashboard), rollback, handoff, cancel. Writes need a fresh preview.',
}

export function createModule(env) {
  const {mainHome:home,registry,hostManager} = env
  const approvals = new Map()
  function consent(ui,action,id,stamp,token) {
    if (!ui) return {}
    if (token === undefined) {
      const confirm = randomUUID()
      if (approvals.size >= 64) approvals.delete(approvals.keys().next().value)
      approvals.set(confirm,{action,id,stamp,expires:Date.now()+120000})
      return {confirm}
    }
    const old = approvals.get(token)
    approvals.delete(token)
    check(old && old.expires > Date.now() && old.action === action && old.id === id && old.stamp === stamp,
      '预检失效，请重新检查 / Review expired or changed')
  }
  function advanced(space) {
    return !!space && !space.archived && env.isAdvanced(space.id) === true
  }
  async function handle(args,caller) {
    caller.signal?.throwIfAborted()
    const {action='list',spaceId:id,rootIndex=0,sections} = args
    const ui = caller.source === 'ui'
    if (action === 'describe' || action === 'help') return {help}
    if (action === 'list') return {spaces:registry.list().filter(advanced).map(s => ({id:s.id,name:s.name}))}
    const root = portableRoot(home,id)
    const space = registry.get(id)
    check(space?.id === id && advanced(space),'Active workspace required')
    const status = hostManager.getStatus(id)
    const resident = residentState(home,id)
    const state = status?.state || 'unknown'
    if (action === 'status') {
      let reason = ''
      try { inspectResident(home,space) } catch (e) { reason = e.code || e.message }
      return {state,resident,reason,records:records(root),
        roots:bindings(home,space).map((item,i) => ({index:i,valid:!!item,...(ui && item ? {dir:item.dir} : {})})),
        ...(ui && resident === 'reserved' ? {command:launcher(home,id)} : {})}
    }
    const manual = () => check(ui,'Review in the workspace panel')
    if (action === 'cancel' || action === 'cancelPreview') {
      manual()
      check(resident === 'reserved','Not an unclaimed handoff')
      const {reservation, release} = claim(home,id)
      let cancel = false
      try {
        if (action === 'cancelPreview') return consent(ui,'cancel',id,reservation.lease)
        consent(ui,'cancel',id,reservation.lease,args.confirm ?? null)
        cancel = true
        return {resident:'none'}
      } finally { release(cancel) }
    }
    assertNoResident(home,id)
    if (action === 'layoutPreview' || action === 'applyLayout') {
      manual()
      // No general configuration restore. Only static navigation fields pass
      // through the dashboard's own validation, revision CAS and undo mechanism.
      const {createModule:dashboard} = await import('./dashboard.js')
      const active = () => {
        assertNoResident(home,id)
        const current = registry.get(id), live = hostManager.getStatus(id)
        return advanced(current) && current.experienceMode === 'studio' && !current.studioDisabled?.includes('dashboard') && current.updatedAt === space.updatedAt && live?.state === 'stopped' && !live.pid && !live.busy
      }
      check(active(),'Stop the workspace and refresh before applying a layout')
      check(sections?.length === 1 && sections[0] === 'layout','Select only the layout')
      const doc = args.archive === undefined ? loadArchive(root,args.backupId) : unpack(args.archive)
      const entry = doc.entries.find(e=>e.kind === 'layout')
      check(entry,'No layout in backup')
      const config = layoutConfig(entry.body)
      const local = dashboardState(home,space)
      const module = dashboard({spaceHome:local.spaceHome,spaceId:id,isAdvanced:active})
      const input = {revision:local.revision,config}
      const diff = await module.dispatch({...input,action:'preview'},caller)
      const stamp = JSON.stringify([doc.checksum,local.revision,space.updatedAt,diff.changes])
      check(diff.changes.length,'布局相同，无需应用 / Layout already matches')
      if (action === 'layoutPreview') return {changes:diff.changes,...consent(ui,'applyLayout',id,stamp)}
      consent(ui,'applyLayout',id,stamp,args.confirm ?? null)
      check(dashboardState(home,space).revision===local.revision,'Layout changed')
      const saved = await module.dispatch({...input,action:'save'},caller)
      return {revision:saved.revision,canUndo:saved.canUndo}
    }
    if (action === 'window') {
      manual()
      check(!env.nativeShell,'请通过桌面空间切换器打开')
      check(['running','keepalive'].includes(state) && status.origin === `http://127.0.0.1:${status.port}` &&
        Number.isInteger(status.port) && status.port > 0 && status.port <= 65535 &&
        typeof status.launchUrl === 'string' && status.launchUrl.startsWith(`${status.origin}/?token=`) &&
        /^http:\/\/127\.0\.0\.1:\d+\/\?token=[\w.~-]{1,1024}={0,2}$/.test(status.launchUrl),
        '先在大厅启动本空间 / Start the workspace first')
      return {url:status.launchUrl}
    }
    if (action === 'download') {
      manual()
      return {archive:loadArchive(root,args.backupId)}
    }
    if (action === 'contents') {
      const archive = loadArchive(root,args.backupId)
      return {sections:[...new Set(archive.entries.map(e=>e.kind))],count:archive.entries.length}
    }
    if (action === 'backup' || action === 'backupPreview') {
      const configOnly = Array.isArray(sections) && sections.length === 1 && sections[0] === 'config'
      if (!configOnly) manual()
      const doc = pack(home,space,args)
      if (action === 'backupPreview') return {entries:ui ? doc.entries : undefined,...consent(ui,'backup',id,doc.checksum)}
      if (ui) consent(ui,'backup',id,doc.checksum,args.confirm ?? null)
      return {backupId:saveArchive(root,doc),count:doc.entries.length}
    }
    if (action === 'preflight' || action === 'restore') {
      if (action === 'restore' || args.archive !== undefined) manual()
      const doc = args.archive === undefined ? loadArchive(root,args.backupId) : unpack(args.archive)
      const proposal = plan(home,space,doc,sections,rootIndex)
      if (action === 'preflight') {
        return {missing:proposal.missing,requiresAccountReview:true,sharedHostRequired:proposal.sharedHostRequired,
          count:proposal.entries.length,...(ui ? {entries:proposal.entries,destination:proposal.target.dir} : {}),
          ...consent(ui,'restore',id,proposal.fingerprint)}
      }
      consent(ui,'restore',id,proposal.fingerprint,args.confirm ?? null)
      return restore(root,proposal)
    }
    if (action === 'rollbackPreview' || action === 'rollback') {
      if (action === 'rollback') manual()
      const proposal = rollback(home,space,root,args.restoreId)
      if (action === 'rollbackPreview') return {count:proposal.count,...(ui ? {dir:proposal.dir} : {}),...consent(ui,'rollback',id,proposal.fingerprint)}
      consent(ui,'rollback',id,proposal.fingerprint,args.confirm ?? null)
      return rollback(home,space,root,args.restoreId,true)
    }
    if (action === 'handoffPreview' || action === 'handoff') {
      manual()
      check(state === 'stopped' && !status.pid && !status.busy,'Stop the workspace first')
      const {stamp} = inspectResident(home,space)
      if (action === 'handoffPreview') return {command:launcher(home,id),...consent(ui,'handoff',id,stamp)}
      consent(ui,'handoff',id,stamp,args.confirm ?? null)
      reserve(home,space)
      return {resident:'reserved',command:launcher(home,id)}
    }
    throw Error('Unknown portable action')
  }
  return {async dispatch(args={},caller={}) {
    try { return {ok:true,...await handle(args,caller)} }
    catch (e) {
      if (e.code || e instanceof TypeError || e instanceof RangeError) throw Error(`Portable: ${e.code || 'Invalid input'}`)
      throw e
    }
  }, dispose() { approvals.clear() }}
}
