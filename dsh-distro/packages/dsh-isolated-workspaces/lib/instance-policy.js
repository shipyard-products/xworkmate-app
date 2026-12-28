// Registry data is not an authorization decision. Normalize at every boundary.
const choices = (value, allowed, fallback) => allowed.includes(value) ? value : fallback
const bool = (value, fallback) => typeof value === 'boolean' ? value : fallback
const providers = ['off', 'builtin', 'external', 'auto']
export function newPolicy(raw = {}) {
  const f = raw?.features || {}
  const features = { guide: bool(f.guide, true) }
  for (const key of ['context','roles','preferences','knowledge','flows']) features[key] = bool(f[key], false)
  for (const key of ['gate','ledger','hub','preset']) features[key] = choices(f[key], providers, 'off')
  return { outbound: choices(raw?.outbound, ['self','collab','manage'], 'collab'),
    inbound: choices(raw?.inbound, ['open','protected','hidden'], 'open'), features, legacy:false }
}
export function policyOf(record) {
  if (record?.instancePolicy != null) return newPolicy(record.instancePolicy)
  const main = record?.id === 'main'
  const studio = record?.experienceMode === 'studio'
  const enabled = key => studio && !record?.studioDisabled?.includes(key)
  const auto = main ? 'off' : 'auto'
  return { legacy:true, outbound:'manage', inbound:'open', features:{ guide:true,context:!main,
    gate:auto,ledger:auto,hub:auto,preset:auto,roles:studio,preferences:studio,knowledge:enabled('knowledge'),flows:enabled('flows') } }
}
export function policyPatch(record, patch) {
  const prev=policyOf(record), main=record.id==='main'
  const next=newPolicy({...prev,...patch,features:{...prev.features,...patch?.features}})
  if(main){next.outbound='manage';next.inbound='open'}
  const studio=next.features.roles||next.features.flows||next.features.knowledge||next.features.preferences
  const disabled=new Set(record.studioDisabled||[])
  for(const k of ['flows','knowledge']) next.features[k]?disabled.delete(k):disabled.add(k)
  return {instancePolicy:next, experienceMode:studio?'studio':'classic',studioDisabled:[...disabled]}
}
