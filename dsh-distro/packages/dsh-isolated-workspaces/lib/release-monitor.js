// Poll only the state file's metadata unless it changed or a release is waiting.
// No client-supplied idle claims. Never start a host to check its activity.
import fs from 'node:fs'
import { createResourceCenter, resourceCenterStateFile } from './resource-center.js'
import { isValidSpaceId } from './paths.js'

export function monitorReleases({registry,mainHome,installAnchor,hostManager,mainBusy}) {
  const file = resourceCenterStateFile(mainHome)
  const center = createResourceCenter({registry,mainHome,installAnchor,hostManager})
  let stopped=false, probing=false, stamp, snapshot
  async function check() {
    if (stopped || probing) return
    probing=true
    try {
      const stat = fs.lstatSync(file,{throwIfNoEntry:false,bigint:true})
      if (!stat || !stat.isFile() || stat.isSymbolicLink()) { stamp=null; snapshot=null; return }
      const key = `${stat.ino}:${stat.mtimeNs}:${stat.size}`
      if (key !== stamp) { snapshot=center.internal.pendingReferences(); stamp=key }
      if (!snapshot.pending) return
      const facts=Object.create(null), observed=new Map()
      for (const id of snapshot.targets) {
        if (id==='main' || stopped) continue
        if (!isValidSpaceId(id)) { facts[id]=true; continue }
        const status=hostManager.getStatus(id)
        observed.set(id,status)
        if (['stopped','crashed'].includes(status?.state)) facts[id]=false
        else if (['running','keepalive'].includes(status?.state)) {
          const work=await hostManager.inspectSpaceActivity(id).catch(()=>null)
          facts[id]=!work || work.unknown || work.busy!==false || !!work.activeTurns || !!work.activeJobs?.length
        } else facts[id]=true
      }
      if (snapshot.targets.includes('main')) facts.main=(await mainBusy())!==false
      if (stopped) return
      for (const [id, prior] of observed) {
        const now=hostManager.getStatus(id)
        if (now?.busy || now?.state!==prior.state || now?.pid!==prior.pid || now?.origin!==prior.origin) facts[id]=true
      }
      const result=center.settle(facts,snapshot.revision)
      if (!result.ok || result.settled.length || result.cancelled.length) stamp=null
      return result
    } catch { return {ok:false,code:'probe-unavailable'} }
    finally { probing=false }
  }
  const timer=setInterval(check,15000)
  timer.unref?.()
  return { check, dispose(){ stopped=true;clearInterval(timer) } }
}
