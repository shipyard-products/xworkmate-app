import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { resolveSpaceHome } from '../paths.js'
import { identifier, readSpacePreset } from './role-profile.js'

export const templates = [
  {id:'analyst',name:'调研员',role:{name:'调研员',description:'核对需求并收集可复核的事实',method:'比较独立来源，区分观察与推断，保留反例。',outputStyle:'先结论，再列证据、出处与待核对项。'}},
  {id:'editor',name:'编辑',role:{name:'编辑',description:'在保留原意的前提下改善稿件',behavior:'保持原作者的叙述视角与用词习惯。',outputStyle:'交付修改稿，列明影响原意的修改。'}},
  {id:'reviewer',name:'评审',role:{name:'评审',description:'独立检查交付物与验收条件',method:'逐项复核要求，标注复现条件与证据位置。',outputStyle:'按影响排序，明确已验证和未覆盖范围。'}},
]

export function instructions(r) {
  return [r.description,r.prompt,...Object.entries({expertise:'擅长任务',behavior:'行为要求',method:'工作方法',outputStyle:'输出风格',
    examples:'示例',reasoningEffort:'思考偏好',budget:'预算偏好',presetDraft:'预设补充',experience:'通用经验',references:'参考资料',
    requiredGroups:'工作所需工具组',tools:'工具需求',skills:'工作技能',flows:'流程需求'}).map(([key,label])=>{
    const v = Array.isArray(r[key]) ? r[key].join('、') : r[key]
    return v && `${label}：${v}`
  })].filter(Boolean).join('\n')
}

export async function presetProposal(role) {
  const {recipe,bases} = await import('../studio/presets-policy.js')
  try {
    const resident = names=>Object.fromEntries((names || []).map(id=>[id,'resident']))
    return {recipe:recipe({name:role.name.slice(0,80),base:role.presetId || 'standard',prompt:role.presetDraft,
      defaultMode:'lazy',groups:resident(role.requiredGroups),tools:resident(role.tools),skills:role.skills.length ? role.skills : null})}
  } catch (err) {
    return {recipe:null,recipeNotice:role.presetId && !bases.includes(role.presetId) ? '该预设可直接选择；新配方须从官方模式派生。' : err.message}
  }
}

export function unavailable(rec, data) {
  if (!rec) return '空间不存在'
  if (rec.archived) return '空间已归档'
  if (rec.experienceMode !== 'studio') return '简洁空间未启用角色'
  if (data.disabled.includes(rec.id)) return '空间已暂停角色'
  return ''
}

// No Host startup or linked files. Expose only resource IDs and declared defaults.
export function catalog(mainHome, rec, readFile) {
  const value = x => typeof x === 'string' && x.trim() !== '*' ? x.trim() : ''
  const values = xs => Array.isArray(xs) ? xs.map(value).filter(Boolean) : []
  function entries(kind, key) {
    if (!mainHome || rec.studioDisabled?.includes(kind)) return []
    try {
      let dir = mainHome
      const home = resolveSpaceHome(mainHome, rec.id)
      for (const s of [...path.relative(mainHome,home).split(path.sep),'studio',kind]) {
        dir = path.join(dir,s)
        const st = fs.lstatSync(dir,{throwIfNoEntry:false})
        if (!st?.isDirectory() || st.isSymbolicLink()) return []
      }
      const file = path.join(dir,'library.json')
      if (fs.lstatSync(file,{throwIfNoEntry:false})?.nlink !== 1) return []
      return values((readFile(file,null)?.[key] || []).filter(x => kind !== 'flows' || x.kind === 'flow' && x.status === 'enabled').map(x => x.id))
    } catch { return [] }
  }
  const model=identifier(value(rec.models?.defaultModel),512)
  const defaultModel=model.includes('/') ? model : ''
  const defaultPreset=mainHome ? readSpacePreset(mainHome,rec.id) : ''
  return {defaultModel,defaultPreset,reasoningEffort:identifier(value(rec.models?.defaultParams?.reasoningEffort),64),
    models:values(rec.models?.allowed),groups:values(rec.allowedGroups).filter(g=>!g.startsWith('deny:') && !g.startsWith('policy:') && g!=='plugin:*'),skills:values(rec.allowedSkills),tools:values(rec.allowedLocalTools),
    flows:entries('flows','items'),presets:['standard','minimal','chat','ptc','cordis',...entries('presets','entries')]}
}

export function roster(data, spaceId) {
  const ids = data.roles.filter(r => r.spaceIds.includes(spaceId)).map(r => r.id)
  const cfg = data.rosters?.[spaceId]
  return {defaultRoleId:ids.includes(cfg?.defaultRoleId) ? cfg.defaultRoleId : '',
    roleOrder:[...new Set([...(cfg?.roleOrder || []).filter(id=>ids.includes(id)),...ids])]}
}

export function teamPlan(input, newId, text, strings) {
  const name = text(input?.name,100,'团队名称')
  if (!name || !Array.isArray(input.members) || !input.members.length || input.members.length > 64) throw Error('请填写团队名称及 1–64 名成员')
  if (!['parallel','sequential'].includes(input.mode)) throw Error('请选择并发或顺序')
  const members = input.members.map(m=>({id:text(m.id,64,'成员 ID'),spaceId:text(m.spaceId,64,'空间 ID'),
    roleId:text(m.roleId === '$new' ? newId : m.roleId,128,'角色 ID'),duty:text(m.duty ?? '',4000,'职责'),delegateTo:strings(m.delegateTo ?? [],'委托对象')}))
  const byId = new Map(members.map(m=>[m.id,m]))
  if (byId.size !== members.length || members.some(m=>!/^[a-z0-9][a-z0-9_-]*$/i.test(m.id)) || !byId.has(input.leader)) throw Error('成员 ID 无效、重复或负责人不存在')
  const active = new Set(), done = new Set()
  function visit(id) {
    if (done.has(id)) return
    if (active.has(id)) throw Error('委托关系成环')
    if (!byId.has(id)) throw Error('委托对象不存在')
    active.add(id); byId.get(id).delegateTo.forEach(visit); active.delete(id); done.add(id)
  }
  members.forEach(m=>visit(m.id))
  return {id: input.id || `team-${randomUUID()}`,name,leader:input.leader,members,mode:input.mode,
    handoff:text(input.handoff ?? '',4000,'交接规则'),summary:text(input.summary ?? '',4000,'汇总规则')}
}
