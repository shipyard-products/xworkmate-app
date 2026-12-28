// A picker inventory, not a settings export. Project again on both sides of the
// bridge: neither a future Host field nor a modified cache can extend this API.
import { privateText, identifier, readDesktopProfile } from './role-profile.js'
import { readRoleFile, safeRolePath } from '../role-library.js'
import { writeJsonAtomic } from '../fs-utils.js'
import { discoverSkills } from '../runtime-skills.js'
import { groupIdOfTool, loadExternalToolGroupMap, classifyExtensions, toolAllowed } from '../tool-gate-bridge.js'

const array = a => Array.isArray(a) ? a : []
function label(value, limit=160) {
  if (typeof value !== 'string' || privateText.test(value)) return ''
  return value.replace(/\s+/g,' ').trim().slice(0,limit)
}
function modelKey(value) {
  const id = identifier(value,512)
  return /^[^/:]+\/[^/]+(?:\/[^/]+)*$/.test(id) ? id : ''
}
function project(source, input) {
  const defaults = {modelPreference:modelKey(input?.defaults?.modelPreference),
    reasoningEffort:identifier(input?.defaults?.reasoningEffort,64),presetId:identifier(input?.defaults?.presetId)}
  const result = {ok:true,source,defaults}
  for (const key of ['models','presets','groups','skills','tools','flows']) {
    const rows = new Map()
    for (const item of array(input?.[key])) {
      const raw = typeof item === 'string' ? item : item?.id
      const id = key==='models' ? modelKey(item?.key ?? raw) : identifier(raw)
      if (!id || rows.has(id)) continue
      const row = {id,name:label(item?.name) || id}
      if (key==='models') row.reasoningEfforts = [...new Set(array(item?.reasoningEfforts)
        .map(e=>identifier(e?.id ?? e,64)).filter(Boolean))]
      if (key==='skills') row.description = label(item?.description,320)
      rows.set(id,row)
    }
    // A configured default may be absent from a provider's discovery list.
    const selected = key==='models' ? defaults.modelPreference : key==='presets' ? defaults.presetId : ''
    if (selected && !rows.has(selected)) rows.set(selected,{id:selected,name:selected,...(key==='models'?{reasoningEfforts:[]}: {})})
    result[key] = [...rows.values()].sort((a,b)=>a.id.localeCompare(b.id))
  }
  return result
}

async function optional(read) {
  try { return await read() } catch { return undefined }
}
async function localTools(ctx,home,allowedGroups) {
  const svc = await optional(()=>ctx.get?.('tools') ?? ctx.tools)
  const names = new Set(), groups = new Set()
  const map = await optional(()=>{
    safeRolePath(home,'plugin-data','dsh-session-hub','gate','catalog.json')
    safeRolePath(home,'plugin-data','dsh-int-tool-visibility-gate','catalog.json')
    return loadExternalToolGroupMap(home)
  }) || {}
  const allowed = Array.isArray(allowedGroups) ? new Set(allowedGroups) : null
  for (const method of ['names','visible','getAll']) {
    const value = await optional(()=>svc?.[method]?.())
    const entries = value?.known ?? value
    if (!entries?.[Symbol.iterator] || typeof entries==='string') continue
    for (const t of entries) {
      const name = typeof t==='string' ? t : Array.isArray(t) ? t[0] : t?.definition?.name ?? t?.name
      if (!identifier(name) || name==='run_code') continue
      const group = groupIdOfTool(name,map,classifyExtensions(allowedGroups))
      if (!identifier(group)) continue
      if (!toolAllowed(allowed,group,name)) continue
      names.add(name); groups.add(group)
    }
  }
  return {tools:[...names],groups:[...groups]}
}
function spaceFlows(policy) {
  if (!policy.isStudio?.('flows')) return []
  const file = safeRolePath(policy.spaceHome,'studio','flows','library.json')
  return array(readRoleFile(file,null)?.items).filter(x=>x?.kind==='flow' && x.status==='enabled')
    .map(x=>({id:x.id,name:array(x.versions).at(-1)?.data?.name}))
}

export async function liveRoleCatalog({ctx,mainHome,models=[],policy,skillsGuard}) {
  const service = key => ctx.get?.(key) ?? ctx[key]
  const rec = policy?.getSpaceRecord()
  const scopeKey = r=>JSON.stringify([r?.id,r?.experienceMode,r?.studioDisabled,r?.allowedGroups,r?.allowedSkills,r?.models?.allowed])
  const initial = scopeKey(rec)
  if (policy && (!rec || rec.archived || policy.safeMode)) return project('space',{})
  const [selection,presetId,presets,skills] = await Promise.all([
    optional(()=>service('agentDefaultModel')?.currentSelection()),optional(()=>service('agentPresets')?.defaultId),
    optional(()=>service('agentPresets')?.list()),optional(()=>service('skills') ? discoverSkills(ctx) : undefined),
  ])
  // A Host can publish while optional services are still mounting. Do not let
  // that first publication hide the configured model or the cold-start list.
  const fallback = !policy && mainHome && (!selection?.model || !presetId || !models.length || !skills || !presets)
    ? readDesktopProfile(mainHome) : null
  const raw = selection?.provider && selection?.model ? `${selection.provider}/${selection.model}`
    : rec?.models?.defaultModel ?? fallback?.defaults.modelPreference
  const allowed = array(rec?.models?.allowed)
  const permits = id => !allowed.length || allowed.includes('*') || allowed.includes(id)
  const modelPreference = permits(raw) ? modelKey(raw) : ''
  const reasoningEffort = modelPreference && (selection?.reasoningEffort ?? rec?.models?.defaultParams?.reasoningEffort
    ?? (fallback?.defaults.modelPreference===modelPreference ? fallback.defaults.reasoningEffort : undefined)
    ?? models.find(m=>m.key===modelPreference)?.defaultReasoningEffort)
  const resources = {defaults:{modelPreference,reasoningEffort,presetId:presetId ?? fallback?.defaults.presetId},
    models:models.length ? models.filter(m=>permits(m.key)) : fallback?.models,
    presets:array(presets ?? fallback?.presets).filter(p=>!p?.broken),skills:[]}
  const items = skills ?? fallback?.skills?.filter(name=>name.toLowerCase()!=='computer-use')
  for (const s of items instanceof Map ? items.values() : array(items)) {
    const id = typeof s==='string' ? s : s?.name || s?.id
    if (!identifier(id)) continue
    if (policy && !(skillsGuard?.allows ? skillsGuard.allows(id) : !Array.isArray(rec.allowedSkills) ||
      rec.allowedSkills.includes('*') || rec.allowedSkills.includes(id))) continue
    resources.skills.push({id,name:id,description:s?.description})
  }
  // Do not use buildTriStateView: its disconnected-server fallback scans the
  // main profile. A space gets only its own registered tools under its L2 cap.
  Object.assign(resources,await localTools(ctx,policy ? policy.spaceHome : mainHome,rec?.allowedGroups))
  if (policy) resources.flows = await optional(()=>spaceFlows(policy))
  if (policy) {
    const latest = policy.getSpaceRecord()
    if (!latest || latest.archived || policy.safeMode || initial !== scopeKey(latest)) return project('space',{})
  }
  return project(policy?'space':'live',resources)
}

const snapshot = home => safeRolePath(home,'plugin-data','dsh-isolated-workspaces','role-catalog.json')
// Called only on authenticated main publication, never from a GET.
export function receiveRoleCatalog(home, payload, previous) {
  if (payload?.ok!==true || payload.source!=='live') return null
  const data = project('live',payload)
  if (JSON.stringify(previous)!==JSON.stringify(data)) {
    try { writeJsonAtomic(snapshot(home),{schema:1,data}) } catch { /* volatile inventory remains usable */ }
  }
  return data
}

export function offlineRoleCatalog(home) {
  try {
    const saved = readRoleFile(snapshot(home),null)?.data
    if (saved?.ok===true && saved.source==='live') return project('snapshot',saved)
  } catch { /* no usable publication */ }
  // First launch before main has ever run. Only parse literal metadata from the
  // desktop profile; no expressions, provider calls, new sessions or host starts.
  return project('offline',readDesktopProfile(home))
}
