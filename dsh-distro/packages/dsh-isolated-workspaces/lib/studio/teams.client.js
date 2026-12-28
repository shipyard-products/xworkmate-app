// The server holds the approved shape; buttons never resubmit an edited plan as a run.
const teamMessages={
  '需使用完整 provider/model，不能按显示名匹配':'Use the full provider/model ID, not the display name.',
  '依赖和分享只能勾选不重复的前序步骤':'Dependencies and sharing must refer to distinct earlier steps.',
  '未知路由条件':'Unknown routing condition.', '路由起点和终点相同':'Route source and target are identical.',
  '请填写 1–8 个步骤':'Enter 1–8 steps.', '请选择目标空间':'Select a target workspace.', '步骤 ID 无效或重复':'Invalid or duplicate step ID.',
  '未知步骤类型':'Unknown step type.', '只能分享已选依赖的产出':'Share only outputs of selected dependencies.',
  '盲评必须独立，不能依赖或接收其他步骤的产出':'Blind reviews must be independent and receive no output from other steps.',
  '汇总需要明确勾选要分享的产出':'Select outputs to share for synthesis.', '依赖链超过指定的最大深度':'Dependency chain exceeds the depth limit.',
  '每步最多 12 条路由':'Up to 12 routes per step.', '请为盲评选择至少两位评审并填写同一份材料':'Choose at least two blind reviewers and provide the same material.',
  '汇总须等所有盲评完成；分享范围可单独勾选':'Synthesis must wait for all blind reviews. Choose outputs to share separately.',
  '简洁空间不允许选择角色':'Roles are unavailable in Classic workspaces.', '目标空间已关闭角色功能':'Roles disabled in target workspace.',
  '交接材料不完整':'Incomplete handoff material.', '交接过长，请缩减材料或拆分步骤':'Shorten handoff material or split the steps.',
  '团队数据路径存在链接，请检查后重试':'Link in the team data path. Check and retry.', '仅允许未归档空间':'Choose an unarchived workspace.',
  '团队板策略已关闭该空间的委托':'Team board policy disables delegation to this workspace.', '请手动以非安全模式启动目标空间后重试':'Start the target manually outside safe mode and retry.',
  '目标回执异常':'Invalid target response.', '提案已不可用':'Proposal no longer available.', '团队板记录已变更，请通过团队板接管':'Team record changed. Take over from the team board.',
  '任务未就绪或团队板依赖已变化':'Task not ready or dependencies changed.', '并发已满；先刷新在途任务或在团队板检查遗留任务':'Concurrency limit reached. Refresh active tasks or check the board for leftover tasks.',
  '暂无就绪步骤，请刷新状态或核对依赖':'No steps ready. Refresh or check dependencies.', '角色、模型或路由已改变，请重新核对并新建提案':'Role, model or route changed. Review and create a new proposal.',
  '无法确认目标工具目录，请检查空间工具门控':'Could not verify target tool catalog. Check workspace tool policies.',
  '并发名额已变化，请刷新后重试':'Concurrency changed. Refresh and retry.', '角色库已变化，请重新核对':'Role library changed. Review again.',
  '建单中断，未派发':'Task creation interrupted. Nothing dispatched.', '未返回独立会话':'No independent chat returned.', '配置回执异常':'Invalid configuration receipt.',
  '派发或配置回执异常，请检查目标会话并手动接管；不会自动重发':'Dispatch or configuration unconfirmed. Check the target chat and take over manually. No automatic retries.',
  '会话不匹配':'Chat mismatch.', '请在目标会话处理提问或审批':'Answer questions or handle approvals in the target chat.', '未知状态':'Unknown status.',
  '目标报错或无有效回复，请检查目标会话':'Target failed or returned no valid reply. Check the target chat.', '产出超限或疑含凭据，已停止交接':'Handoff stopped: output too long or may contain credentials.',
  '团队板有并发修改，未覆盖，后续交接已阻止':'Team board changed elsewhere. Nothing overwritten; further handoffs blocked.',
  '状态未确认，保留并发名额，请重试或接管':'Status unconfirmed. Slot retained. Retry or take over.', '协作模块已关闭':'Team review disabled.',
  '缺少调用会话身份':'Missing caller chat ID.', '提案不存在、已过期或空间已关闭增强':'Proposal missing, expired or Studio disabled.',
  '协作状态正在更新，请稍后刷新':'Team status updating. Refresh in a moment.', '临时提案过多，请先关闭旧提案':'Too many temporary proposals. Close old ones first.',
  '已提交草案，请在主界面协作面板核对并确认':'Draft submitted. Review and confirm in Team review in the main app.',
  '请在面板刷新核对，由用户明确确认当前版本':'Refresh, review and explicitly confirm the current version in the panel.',
  '已关闭，不再派发':'Closed. No further dispatches.', '已转人工接管；请在目标会话核对状态':'Handed over. Check status in the target chat.',
  '已转人工接管，未中止目标会话':'Handed over without stopping the target chat.', '后续任务已启动或并发已满，请新建提案':'Later tasks started or slots full. Create a new proposal.',
  '追问回执异常':'Invalid follow-up receipt.', '追问结果未知，请核对会话后接管':'Follow-up result unknown. Check the chat and take over.',
  '操作与当前状态不符，请刷新':'Action incompatible with the current state. Refresh.',
}
function teamText(value,lang) {
  if(lang!=='en'||typeof value!=='string')return value
  if(Object.hasOwn(teamMessages,value))return teamMessages[value]
  return value.replace(/^请检查 (\w+)（最多 (\d+) 字符）$/,'Check $1 (up to $2 characters).')
    .replace(/^(\w+) 疑似包含凭据，请移除后重试$/,'Remove possible credentials from $1 and retry.')
    .replace(/^(\w+) 应为 1–(\d+) 的整数$/,'$1 must be an integer from 1 to $2.')
    .replace(/^([\w-]+)：未解析到默认模型，请手选 provider\/model$/,'$1: No default model. Select provider/model manually.')
    .replace(/^([\w-]+)：(.+) 不可用或不在允许列表，无有效的精确路由$/,'$1: $2 is unavailable or not allowed, with no exact route.')
    .replace(/^([\w-]+)：(.+) 未声明指定思考强度$/,'$1: $2 does not list that reasoning effort.')
    .replace(/^([\w-]+)：(.+) 调用失败，请核对空间状态及可用能力$/,'$1: $2 failed. Check workspace status and capabilities.')
    .replace(/^(\d+) 字符 · (\d+) ms · 到协作面板或目标会话查看结果$/,'$1 characters · $2 ms · View results in Team review or the target chat.')
}
export default function Panel({ React, h, api, lang, notify, teamTemplate }) {
  const { useState, useEffect, useRef } = React
  const t = (zh,en) => lang === 'en' ? en : zh
  const step = (id, kind) => ({ id, kind, spaceId:'', roleId:'', model:'', reasoningEffort:'', instruction:'',
    after:[], share:[], routes:[], material:kind === 'review' })
  const initial = () => ({ material:'', steps:[step('s1','review'), step('s2','review')], concurrency:2, maxDepth:3 })
  const [plan,setPlan] = useState(initial), [data,setData] = useState(null), [run,setRun] = useState(null)
  const [catalogs,setCatalogs] = useState({}), [pending,setPending] = useState(null), [reveal,setReveal] = useState(false)
  const [error,setError] = useState(''), [busy,setBusy] = useState(false), [messages,setMessages] = useState({})
  const [templateReview,reviewTemplate] = useState(null), [batch,setBatch] = useState(0), [blind,setBlind] = useState(false)
  const lock = useRef(false)
  const kinds = {review:t('独立盲评','Blind review'), work:t('分工','Task'), summary:t('汇总','Synthesis')}
  const states = {pending:t('等待','Pending'), sending:t('派发中','Sending'), running:t('进行中','Running'), done:t('完成','Done'),
    blocked:t('已阻止','Blocked'), input:t('需要人工回应','Input required'), uncertain:t('需核对','Check session')}
  const sources = {user:t('步骤手选','Step choice'),role:t('角色偏好','Role preference'),space:t('空间默认','Space default'),
    official:t('官方默认','Host default'),team:t('团队偏好','Team preference')}
  const rules = {unavailable:t('不可用','Unavailable'),long:t('材料字数 ≥','Text length ≥'),budget:t('预算 ≤','Budget ≤'),
    imageRef:t('含图片引用','Image reference'),offline:t('离线偏好','Prefer offline')}
  const reload = async () => setData(await api({action:'list'}))
  async function act(fn) {
    if (lock.current) return
    lock.current = true; setBusy(true); setError(''); setPending(null)
    try { await fn() } catch (err) { setError(String(err?.message || err)) }
    finally { setBusy(false); lock.current = false }
  }
  useEffect(() => { act(reload) }, [])
  async function load(id) {
    if (!id) return
    const result = await api({ action:'catalog', spaceId:id })
    setCatalogs(prev => ({ ...prev, [id]:result }))
  }
  function open(value) { setRun(value); setPending(null); setReveal(false); setMessages({}); reviewTemplate(null) }
  function change(patch) { setPlan(prev => ({...prev,...patch})) }
  function update(i,patch) { change({ steps:plan.steps.map((s,j) => i === j ? {...s,...patch} : s) }) }
  function add(kind) {
    let k = 1
    while (plan.steps.some(s => s.id === `s${k}`)) k++
    const next = step(`s${k}`, kind)
    if (kind === 'summary') next.after = plan.steps.map(s => s.id)
    change({steps:[...plan.steps,next]})
  }
  function remove(id) {
    change({steps:plan.steps.filter(s => s.id !== id).map(s => ({...s,after:s.after.filter(v => v !== id),share:s.share.filter(v => v !== id)}))})
  }
  const stack = (...items) => h('div',{className:'wsx-stack'},...items)
  const row = (...items) => h('div',{className:'wsx-row'},...items)
  const grid = (...items) => h('div',{className:'wsx-grid'},...items)
  const note = value => h('div',{className:'wsx-note'},value)
  const btn = (label,onClick,primary=false,disabled=false) => h('button',{type:'button',disabled:busy || disabled,onClick,className:primary?'wsx-primary':undefined},label)
  const field = (label,control) => h('label',{className:'dshws-next-field'},label,control)
  const input = (label,value,set,attrs={}) => field(label,h('input',{value:value ?? '',disabled:busy,onChange:e => set(e.target.value),...attrs}))
  const area = (label,value,set,maxLength=3000) => field(label,h('textarea',{value:value ?? '',rows:maxLength>3000?4:2,maxLength,disabled:busy,onChange:e => set(e.target.value)}))
  const check = (label,value,set,disabled=false) => h('label',{className:'wsx-row'},h('input',{type:'checkbox',checked:!!value,disabled:disabled || busy,onChange:e=>set(e.target.checked)}),label)
  const select = (label,value,choices,set) => field(label,h('select',{value,disabled:busy,onChange:e=>set(e.target.value)},
    choices.map(([v,name,disabled]) => h('option',{key:v,value:v,disabled},name))))
  const number = (label,value,set,max) => input(label,value,v=>set(v ? Number(v) : null),{type:'number',min:1,max})
  const toggle = (list,id,on) => on ? [...list,id] : list.filter(v=>v!==id)
  // Team membership is not an approval to share material, wake hosts or send messages.
  // A template can exceed the plan's step/depth limits; never silently truncate it.
  function templatePanel(team) {
    const sequential=team.mode==='sequential'
    const size=sequential ? 4 : 8, count=Math.ceil(team.members.length/size)
    const start=Math.min(batch,count-1)*size, members=team.members.slice(start,start+size)
    const canReview=!sequential && members.length>1, asReview=canReview && blind
    const ready=id=>data.spaces.some(s=>s.id===id && s.enabled && ['running','keepalive'].includes(s.state))
    const checking=templateReview===team
    const blocked=members.some(m=>!ready(m.spaceId) || m.duty?.length>3000)
    async function applyTemplate() {
      const bySpace=new Map()
      for(const m of members) {
        if(!bySpace.has(m.spaceId)) bySpace.set(m.spaceId,await api({action:'catalog',spaceId:m.spaceId}))
        if(m.roleId && !bySpace.get(m.spaceId)?.roles?.some(r=>r.id===m.roleId)) {
          throw Error(`${m.id} · ${m.spaceId}: `+t('角色不可用，请检查分配或修改模板。原步骤已保留。','Role unavailable. Check assignments or edit the template. Current steps were kept.'))
        }
      }
      const steps=members.map((m,i)=>({ ...step('s'+(i+1),asReview?'review':'work'),spaceId:m.spaceId,
        roleId:m.roleId||'',instruction:m.duty||'',after:sequential&&i?['s'+i]:[] }))
      setCatalogs(prev=>({...prev,...Object.fromEntries(bySpace)}))
      change({steps,concurrency:sequential?1:Math.min(4,steps.length),maxDepth:4})
      reviewTemplate(null);notify?.(t('已载入草案，请核对材料和步骤。','Draft loaded. Review materials and steps.'))
    }
    return h('section',{className:'wsx-panel'},
      row(h('h3',null,team.name),sequential?t('按名单顺序','Sequential'):t('并发','Parallel'),
        count>1 && select(t('手动分批','Manual batch'),String(start/size),Array.from({length:count},(_,i)=>[String(i),`${i*size+1}–${Math.min((i+1)*size,team.members.length)} / ${team.members.length}`]),v=>{setBatch(Number(v));reviewTemplate(null);setBlind(false)}),
        !checking && btn(t('载入团队模板','Load team template'),()=>reviewTemplate(team))),
      count>1 && note(t('人数超出单次计划限制。每批单独核对、派发，不自动跨批交接。','This team needs separate batches. Review and send each batch manually. No cross-batch handoff.')),
      h('details',{open:checking||undefined},h('summary',null,t('成员、委托和交接规则','Members, delegation and handoff')),
        ...members.map((m,i)=>h('div',{key:m.id,className:'dshws-next-row'},
          h('strong',null,`s${i+1} · ${m.id}${team.leader===m.id?t('（负责人）',' (lead)'):''}`),
          h('span',null,m.spaceId,' / ',m.roleId || t('无角色','No role')),m.duty,
          m.delegateTo?.length>0 && note(t('可委托给：','Delegate to: ')+m.delegateTo.join(', ')),
          !ready(m.spaceId) && note(t('空间未运行或未开放委托','Space offline or delegation unavailable')),
          m.duty?.length>3000 && note(t('请先将职责缩短到 3000 字以内。','Shorten the duty to 3,000 characters first.')))),
        team.handoff && h('p',null,t('交接：','Handoff: '),team.handoff),team.summary && h('p',null,t('汇总：','Summary: '),team.summary)),
      checking && stack(note(t('将替换当前步骤、并发和深度，保留材料。只生成草案，负责人、委托关系、产出交接与汇总须另行安排。','Replaces steps, concurrency and depth. Keeps material. Draft only; arrange leadership, delegation, sharing and synthesis separately.')),
        canReview&&check(t('改为独立盲评（各步附上同一份材料）','Use blind reviews with the same material'),blind,setBlind),
        !asReview&&note(t('分工默认不附原始材料；需要时请逐步勾选。','Tasks omit original material by default. Include it per step as needed.')),
        row(btn(t('取消','Cancel'),()=>reviewTemplate(null)),btn(t('确认载入','Confirm load'),()=>act(applyTemplate),true,blocked))))
  }
  function editor(s,i) {
    const catalog = catalogs[s.spaceId], models = catalog?.models || []
    const options = (items,value,empty) => [['',empty],...items,...(value && !items.some(([v]) => v === value) ? [[value,`${value} (?)`]] : [])]
    const spaces = data.spaces.map(x => {
      const available = x.enabled && ['running','keepalive'].includes(x.state)
      return [x.id,`${x.name} (${x.id})${available?'':t(' · 未启动或已禁委托',' · offline or disabled')}`,!available]
    })
    const patch = p => update(i,p)
    return h('fieldset',{key:s.id,className:'wsx-stack wsx-panel'},h('legend',null,`${s.id} · ${kinds[s.kind]}`),
      grid(select(t('目标空间 *','Target space *'),s.spaceId,options(spaces,s.spaceId,t('选择运行中的空间','Choose running space')),spaceId=>{
        patch({spaceId,roleId:'',model:'',reasoningEffort:'',routes:[]}); act(()=>load(spaceId))
      }), (!!catalog?.roles?.length || !!s.roleId) && select(t('个人角色','Role'),s.roleId,options((catalog?.roles||[]).map(x=>[x.id,`${x.name} v${x.version}`]),s.roleId,t('不使用角色','No role')),roleId=>patch({roleId})),
      select(t('本步模型','Model'),s.model,options(models.map(x=>[x.key,x.key]),s.model,`${t('自动解析','Automatic')} · ${catalog?.spaceDefault || catalog?.official || t('按优先级','by priority')}`),model=>patch({model,reasoningEffort:''})),
      select(t('思考强度','Reasoning'),s.reasoningEffort,options([...new Set(models.filter(m=>!s.model||m.key===s.model).flatMap(x=>x.efforts))].map(v=>[v,v]),s.reasoningEffort,t('默认','Default')),reasoningEffort=>patch({reasoningEffort}))),
      area(t('本步说明 *','Instructions *'),s.instruction,instruction=>patch({instruction})),
      s.kind === 'review' ? note(t('使用同一份材料，不接收其他评审结果。','Same material, no other reviews.')) :
        stack(check(t('附上原始材料','Include source material'),s.material,material=>patch({material})),
          ...plan.steps.slice(0,i).map(x=>row(h('strong',null,x.id),check(t('等待完成','Wait'),s.after.includes(x.id),on=>patch({after:toggle(s.after,x.id,on),share:on?s.share:toggle(s.share,x.id,false)})),
            check(t('交接该步产出','Share result'),s.share.includes(x.id),on=>patch({share:toggle(s.share,x.id,on)}),!s.after.includes(x.id))))),
      h('details',null,h('summary',null,t('精确路由','Exact routes')+` (${s.routes.length})`),stack(
        note(t('手选模型跳过条件；不可用时仅走明确匹配的备用。按顺序选择，运行报错不重发。','Manual choice skips conditions. Only exact fallback routes apply, in order. No runtime retry.')),
        ...s.routes.map((r,j)=>{
          const edit = p=>patch({routes:s.routes.map((v,k)=>k===j?{...v,...p}:v)})
          return grid(input(t('从 provider/model','From provider/model'),r.from,from=>edit({from})),select(t('条件','Condition'),r.when,Object.entries(rules),when=>edit({when})),
            ['long','budget'].includes(r.when) && number(t('阈值','Threshold'),r.threshold,threshold=>edit({threshold}),1000000),
            input(t('到 provider/model','To provider/model'),r.to,to=>edit({to})),btn(t('删除路由','Remove route'),()=>patch({routes:s.routes.filter((_,k)=>k!==j)})))
        }),btn(t('添加路由','Add route'),()=>patch({routes:[...s.routes,{from:s.model||catalog?.spaceDefault||catalog?.official||'',to:'',when:'unavailable'}]}),false,s.routes.length>=12))),
      row(s.spaceId && btn(t('刷新可用项','Reload choices'),()=>act(()=>load(s.spaceId))),btn(t('移除步骤','Remove step'),()=>remove(s.id))))
  }
  function form() {
    return stack(h('section',{className:'wsx-panel'},area(t('选定材料（纯文本）','Selected material (text only)'),plan.material,material=>change({material}),24000),
      h('div',{className:'wsx-grid wsx-limits'},number(t('最大并发','Concurrency'),plan.concurrency,concurrency=>change({concurrency}),4),number(t('依赖深度','Depth limit'),plan.maxDepth,maxDepth=>change({maxDepth}),4),
        number(t('预算标签（可选）','Budget tag (optional)'),plan.budget,budget=>change({budget}),1000000)),
      row(check(t('含图片引用','Image reference'),plan.imageRef,imageRef=>change({imageRef})),check(t('偏好离线','Prefer offline'),plan.offline,offline=>change({offline}))),
      note(t('标签只匹配路由，不限制计费或断网。新会话使用只读预设，收紧已知工具；仍有目标空间上下文和常驻管理工具。','Tags select routes, not spending or network limits. New read-only sessions restrict known tools; space context and permanent tools remain.'))),
      h('div',{className:'wsx-reviewers'},plan.steps.map(editor)),row(...Object.entries(kinds).map(([kind,name])=>btn(`+ ${name}`,()=>add(kind),false,plan.steps.length>=8)),
        btn(t('核对分工','Review plan'),()=>act(async()=>{ open(await api({action:'propose',plan})); await reload() }),true)))
  }
  function command(action,label,e,message) {
    return btn(label,()=>setPending({action,label,stepId:e?.id,message}),['start','advance'].includes(action))
  }
  function confirm() {
    if (!pending) return null
    const { action,label,stepId,message } = pending
    const send = ['start','advance'].includes(action)
    return h('div',{className:'wsx-panel wsx-stack',role:'group','aria-label':label},h('strong',null,`${label} ${stepId || ''}`),
      note(send?t('向下列就绪会话发送材料（受剩余并发限制），可能产生费用。请核查目标和全部内容。','Send to these ready sessions up to free slots. Charges may apply. Verify recipients and content.'):
        action==='steer'?t('发送到原会话，沿用原模型，可能产生费用。','Send to the same session and model. Charges may apply.'):
        action==='release'?t('将所有结果提供给发起提案的 AI 会话。此共享无法收回。','Give all results to the proposing AI session. This cannot be undone.'):
        action==='takeover'?t('停止跟踪并释放名额，不中止远端会话。请先核实远端已停止。','Stop tracking and release the slot. Verify the remote session has stopped first.'):
          t('移除临时提案，未派发步骤将标为阻塞。团队板及会话保留。','Remove this proposal and block unsent tasks. Board and sessions remain.')),
      action==='release' && h('code',null,run.proposer),
      message && h('pre',null,message),send && run.entries.filter(x=>x.ready).slice(0,run.plan.concurrency-run.active).map(e=>{
        const i = run.entries.indexOf(e), s = run.plan.steps[i]
        return h('div',{key:e.id},identity(i),h('pre',null,s.instruction),s.material && h('pre',null,run.plan.material),
          run.entries.filter(x=>s.share.includes(x.id)).sort((a,b)=>a.label.localeCompare(b.label)).map(x=>h('pre',{key:x.id},`${x.label}\n${x.output}`)))
      }),row(btn(t('取消','Cancel'),()=>setPending(null)),btn(t('确认','Confirm'),()=>act(async()=>{
        const result = await api({action,id:run.id,revision:run.revision,stepId,message,confirm:true})
        open(action==='dismiss'?null:result); await reload(); notify?.(t('协作状态已更新','Team status updated'))
      }),true)))
  }
  function identity(i) {
    const s = run.plan.steps[i], a = run.assignments[i]
    return stack(row(h('strong',null,`${s.id} · ${a.spaceName} (${s.spaceId})`),`${a.roleName || t('官方默认','Host default')} ${a.roleVersion ? `v${a.roleVersion}`:''}`,a.preset),
      row(sources[a.source],h('code',null,[a.requested,a.condition && `${rules[a.condition]} → ${a.target}`,a.fallback && `${rules.unavailable} → ${a.selected}`].filter(Boolean).join(' · ')),s.reasoningEffort),
      a.needsTools && note(t('角色声明需要工具，本轮按只读评审收紧。','This role requests tools restricted for this review.')))
  }
  function result(e) {
    const i = run.entries.indexOf(e), s = run.plan.steps[i], blind = run.started && !reveal && s.kind==='review'
    const waiting = blind && run.entries.some((v,j)=>run.plan.steps[j].kind==='review' && !['done','blocked'].includes(v.state))
    return h('section',{key:e.id,className:'wsx-panel wsx-stack'},row(h('strong',null,`${kinds[s.kind]} ${blind||run.started?e.label:s.id}`),states[e.state],
      e.elapsedMs!=null && `${e.elapsedMs} ms`,note(t('费用未知','Cost unknown'))),
      !blind && stack(identity(i),h('pre',null,s.instruction),note(`${s.material?t('带原文','With source'):t('不带原文','No source')} · ${t('等待','Wait')}: ${s.after.join(', ')||'—'} · ${t('分享','Share')}: ${s.share.join(', ')||'—'}`),
        e.taskId && h('code',null,`${e.taskId} ${e.sessionId||''}`)),
      e.note && h('div',{role:'status'},teamText(e.note,lang)),e.output && (waiting ? note(t('等待其他盲评完成后再对照。','Compare once all reviewers finish.')) : h('pre',null,e.output)),
      !blind && !run.released && ['running','done'].includes(e.state) && row(input(t('发送补充说明','Follow-up'),messages[e.id],v=>setMessages({...messages,[e.id]:v}),{maxLength:3000}),
        messages[e.id]?.trim() && command('steer',e.state==='running'?t('调整方向','Steer'):t('追问','Ask again'),e,messages[e.id])),
      ['running','input','uncertain'].includes(e.state) && !blind && command('takeover',t('转人工接管','Hand over'),e))
  }
  function progress() {
    const blind = run.started && !reveal && run.plan.steps.some(s=>s.kind==='review')
    const ordered = blind ? [...run.entries.filter((e,i)=>run.plan.steps[i].kind==='review').sort((a,b)=>a.label.localeCompare(b.label)),
      ...run.entries.filter((e,i)=>run.plan.steps[i].kind!=='review')] : run.entries
    return stack(row(h('strong',null,`${run.source==='ai'?t('AI 提案','AI proposal'):t('手动提案','Manual proposal')} · ${run.done}/${run.total}`),
      btn(t('返回编辑副本','Edit a copy'),()=>act(async()=>{ setPlan(run.plan);open(null);for (const id of new Set(run.plan.steps.map(s=>s.spaceId))) await load(id) })),
      btn(t('刷新进度','Refresh status'),()=>act(async()=>{setRun(await api({action:'refresh',id:run.id})); await reload()}))),
      note(`${t('并发','Concurrency')} ${run.plan.concurrency} · ${t('深度','Depth')} ${run.plan.maxDepth} · ${t('耗时截至刷新时，非模型计费数据。','Time measured up to refresh, not billing data.')}`),
      !run.started && run.plan.material && h('pre',null,run.plan.material),
      !run.started && note(t('只读新会话，按目录收紧工具；保留空间上下文和常驻管理工具。确认前核对所有目标、任务和交接。','New read-only sessions restrict listed tools; space context and permanent tools remain. Check recipients, tasks and handoffs before sending.')),
      run.started && run.plan.steps.some(s=>s.kind==='review') && check(t('揭示评审身份与会话','Reveal reviewers and sessions'),reveal,setReveal),
      ...ordered.map(result),row(!run.started && command('start',t('派发首批','Send first batch')),
        run.started && run.entries.some(x=>x.ready) && run.active < run.plan.concurrency && command('advance',t('交接下一批','Send next batch')),
        run.done===run.total && run.source==='ai' && (run.released?note(t('已分享给发起会话','Shared with proposer')):command('release',t('分享给发起 AI','Share with proposing AI'))),
        !run.active && command('dismiss',t('关闭提案','Dismiss proposal'))),confirm())
  }
  return h('div',{className:'dshws-next-studio wsx-stack wsx-teams','aria-busy':busy},
    h('header',{className:'dshws-next-head'},
      h('span',{className:'dshws-card-icon','aria-hidden':true},h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round'},
        h('circle',{cx:8,cy:7,r:3.5}),h('path',{d:'M2 20v-2a6 5 0 0 1 12 0v2M15 4a3.5 3.5 0 0 1 0 7m2 2q5 1 5 6'}))),
      h('div',{className:'dshws-card-body'},h('h2',null,t('分工与评审','Team review')),note(t('选择运行中的空间，可直接按模型盲评，无需角色。','Review with models in running spaces. Roles are optional.'))),
      btn(t('刷新列表','Reload list'),()=>act(reload))),
    data && row(select(t('临时提案','Proposals'),run?.id||'', [['',t('编辑区','Editor')],...data.runs.map(x=>[x.id,`${x.source} · ${x.id.slice(0,8)} · ${x.done}/${x.total}`])],id=>act(async()=>open(id?await api({action:'get',id}):null))),
      note(t('草案保留 30 分钟。重启后到团队看板和目标会话接管。','Drafts last 30 minutes. After restart, use the team board and target sessions.'))),
    busy && h('div',{role:'status'},t('正在更新…','Updating…')),error && h('div',{className:'wsx-error',role:'alert'},teamText(error,lang)),
    !!(!run && data && teamTemplate?.members?.length) && templatePanel(teamTemplate),
    run ? progress() : data?.spaces.length ? form() : data && note(t('请先创建并启动目标空间。','Create and start a target workspace first.')))
}
