// Browser ESM; the host owns React and the authenticated, same-origin transport.
const unique = xs => [...new Set(xs.filter(Boolean))]
const split = s => unique(String(s || '').split(/[,，\n]/).map(x => x.trim()))
const toggle = (xs,id,on) => on ? unique([...xs,id]) : xs.filter(x=>x!==id)
const lists = ['requiredGroups','skills','tools','flows']
// Only built-in seeds are localized. Copies, imports, saved roles and edits are user data.
const builtins = {
  analyst:{name:'Research analyst',description:'Check requirements and collect verifiable facts.',method:'Compare independent sources, distinguish observations from inferences and retain counterexamples.',outputStyle:'Lead with the conclusion, then list evidence, sources and outstanding checks.'},
  editor:{name:'Editor',description:'Improve the text while preserving its meaning.',behavior:'Keep the author’s narrative perspective and vocabulary.',outputStyle:'Deliver the revision and list any changes affecting the original meaning.'},
  reviewer:{name:'Reviewer',description:'Independently check deliverables against acceptance criteria.',method:'Verify each requirement and record reproduction conditions and evidence locations.',outputStyle:'Rank findings by impact. State what was verified and what was not covered.'},
}
function localTemplate(template,lang) {
  if(lang!=='en'||!Object.hasOwn(builtins,template.id))return template
  const seed=builtins[template.id]
  return {...template,name:seed.name,role:{...template.role,...seed}}
}
// Mirror role-plans.instructions using the validated fields, never replace text inside a prompt.
function draftText(result,lang) {
  if(lang!=='en'||!result.role)return result.prompt
  const r=result.role
  const labels={expertise:'Expertise',behavior:'Behavior',method:'Method',outputStyle:'Output style',examples:'Examples',
    reasoningEffort:'Reasoning preference',budget:'Budget preference',presetDraft:'Preset notes',experience:'Shared experience',
    references:'References',requiredGroups:'Required tool groups',tools:'Required tools',skills:'Skills',flows:'Required flows'}
  return [r.description,r.prompt,...Object.entries(labels).map(([key,label])=>{
    const value=Array.isArray(r[key])?r[key].join(', '):r[key]
    return value&&`${label}: ${value}`
  })].filter(Boolean).join('\n')
}
function previewText(text,tr) {
  const header='已确认的角色偏好与经验（仅补充未指定项，以用户本轮要求为准；不授予权限，不据此自动写入文件）：'
  if(!text.startsWith(header+'\n'))return text
  return tr(text,'Confirmed preferences and experience (fill gaps only; current user instructions take priority. No permissions or automatic file writes):'+
    text.slice(header.length).replace(/^\- 偏好：/gm,'- Preference: ').replace(/^\- 经验：/gm,'- Experience: '))
}
function formRole(role={}) {
  return {...role,...Object.fromEntries(lists.map(k=>[k,(role[k] || []).join(', ')])),spaceIds:role.spaceIds || [],
    routes:(role.routes || []).map(r=>r.from+' → '+r.to).join('\n')}
}
function serialize(d,tr) {
  if (!d.name?.trim()) throw Error(tr('请填写角色名称。','Enter a role name.'))
  const routes=(d.routes || '').split('\n').filter(x=>x.trim()).map(line=>{
    const pair=line.split(/→|->/).map(x=>x.trim())
    if(pair.length!==2||!pair[0]||!pair[1]) throw Error(tr('请按「来源 → 目标」填写路由：','Use source → target: ')+line)
    return {from:pair[0],to:pair[1]}
  })
  return {...d,name:d.name.trim(),routes,...Object.fromEntries(lists.map(k=>[k,split(d[k])]))}
}
function controls(h,tr) {
  const wrap=(name,...children)=>h('div',{className:'dshws-next-'+name},...children)
  const button=(label,click,primary=false,options={})=>h('button',{type:'button',onClick:click,className:'dshws-btn'+(primary?' dshws-btn-primary':''),...options},label)
  const note=text=>h('p',{className:'dshws-next-muted'},text)
  const check=(id,label,checked,onChange,opts={})=>h('label',{key:id},h('input',{type:'checkbox',value:id,checked,onChange:e=>onChange(e.target.checked),...opts}),label)
  const field=(name,label,value,onChange,opts={})=>{
    const {rows,choices,...rest}=opts
    return h('label',{className:'dshws-next-field',key:name},label,
      h(choices?'select':rows?'textarea':'input',{name,value:value??'',rows,onChange:e=>onChange(e.target.value),...rest},
        choices?.map(([id,text])=>h('option',{key:id,value:id},text))))
  }
  const move=(xs,i,put)=>{
    function shift(by) { const next=[...xs];next.splice(i,1);next.splice(i+by,0,xs[i]);put(next) }
    return wrap('actions',button(tr('上移','Up'),()=>shift(-1),false,{disabled:!i}),button(tr('下移','Down'),()=>shift(1),false,{disabled:i===xs.length-1}))
  }
  return {wrap,button,note,check,field,move}
}
// Only the active form owns the navigation guard. Internal steps keep the same draft.
function useChanges({React,dirty},changed) {
  React.useEffect(()=>{dirty.current=changed;return ()=>{dirty.current=false}},[dirty,changed])
}
function usePageFocus(React,key) {
  const el=React.useRef(null)
  React.useEffect(()=>{el.current?.focus();el.current?.scrollIntoView?.({block:'nearest'})},[key])
  return {ref:el,tabIndex:-1}
}
export default function RolesPanel(props) {
  const {React,h,api,page,lang,notify,navigate}=props
  const [data,setData]=React.useState(null),[busy,wait]=React.useState(true),[error,fail]=React.useState('')
  const [epoch,bump]=React.useReducer(n=>n+1,0)
  const [pending,mark]=React.useState([]),[message,say]=React.useState('')
  const [question,ask]=React.useState(null),[detail,open]=React.useState(null)
  const dirty=React.useRef(false),focus=usePageFocus(React,question)
  const generation=React.useRef(0), tr=(zh,en)=>lang==='en'?en:zh
  const ctrl=controls(h,tr), {button,wrap}=ctrl
  async function load() {
    const id=++generation.current
    wait(true);fail('')
    try {
      const result=await api({action:'list'})
      if(!Array.isArray(result.roles)||!Array.isArray(result.spaces)||result.spaceId) throw Error(tr('大厅角色库不可用','Hall role library unavailable'))
      if(id===generation.current)setData(result)
    } catch(e) {if(id===generation.current)fail(e.message)} finally {if(id===generation.current)wait(false)}
  }
  React.useEffect(()=>{void load();return ()=>{++generation.current}},[api])
  async function run(fn) {
    if(busy)return
    wait(true);fail('');say('');mark([])
    try {return await fn()} catch(e) {fail(e.message)} finally {wait(false)}
  }
  function confirmInline(text,label,accept) {ask({text,label,accept})}
  function leave(action) {
    if(!dirty.current)return action()
    confirmInline(tr('当前更改尚未保存，离开会丢失这些更改。','Leaving will discard unsaved changes.'),tr('放弃更改','Discard changes'),action)
  }
  async function write(args,success) {
    const result=await api({...args,revision:data.revision})
    mark(result.pending || []);say(success);notify(success,'ok')
    if(['create','save','save-draft'].includes(args.action)){setData(null);bump()}
    await load()
    return result
  }
  const title={create:tr('创建向导','Create a role'),assign:tr('空间分配与配置','Assign to workspaces'),teams:tr('默认角色与团队','Defaults & teams'),preferences:tr('长期偏好与经验','Long-term preferences & experience')}[page]
  const Component={create:Wizard,assign:Assignment,teams:Teams,preferences:Preferences}[page]
  return h('section',{className:'dshws-next-stack'},
    !detail&&wrap('head',h('h2',null,title),...['home','role-manage'].map(key=>button(key==='home'?tr('返回大厅','Back to hall'):tr('管理角色','Manage roles'),()=>leave(()=>navigate(key)),false,{disabled:busy||!!question}))),
    question&&h('div',{className:'dshws-next-notice',role:'alert',...focus},question.text,wrap('actions',
      button(tr('取消','Cancel'),()=>ask(null)),button(question.label,()=>{ask(null);return question.accept()},false,{className:'dshws-btn dshws-btn-danger'}))),
    busy && h('div',{role:'status'},tr('处理中…','Working…')),
    error && h('div',{role:'alert',className:'dshws-next-error'},error,' ',button(tr('重新读取','Reload'),()=>leave(()=>{bump();return load()}),false,{disabled:busy||!!question})),
    !detail&&message && h('div',{role:'status'},message),
    !detail&&pending.length>0 && h('div',{role:'status',className:'dshws-next-notice'},h('strong',null,tr('待处理','Pending')),
      pending.map((r,i)=>h('div',{key:i},[data?.spaces.find(s=>s.id===r.spaceId)?.name || r.spaceId,r.reason].join(tr('：',': '))))),
    data && h('fieldset',{disabled:busy||!!question},h(Component,{key:page+':'+(props.editId||'')+':'+epoch,...props,...ctrl,tr,data,write,run,load,dirty,leave,confirmInline,detail,open,navigate:(...args)=>leave(()=>navigate(...args))})))
}

// This is a separate, per-role revision. Never pass the catalog revision or a session.
function Preferences(ui) {
  const {React,h,tr,wrap,button,note,api,data,editId:roleId}=ui
  const role=data.roles.find(r=>r.id===roleId)
  const [book,setBook]=React.useState(null),[busy,wait]=React.useState(true)
  const [error,fail]=React.useState(''),[message,say]=React.useState('')
  const [draft,edit]=React.useState(null),[revoke,ask]=React.useState(''),[preview,show]=React.useState(null)
  const generation=React.useRef(0)
  useChanges(ui,!!draft)
  function clear(next=null) { fail('');say('');ask('');show(next) }
  async function request(plan,success='') {
    const id=++generation.current
    wait(true);clear(plan.op==='preview'?plan:null)
    try {
      const result=await api({action:'preferences',roleId,preferencePlan:plan})
      if(id!==generation.current)return
      if(!result?.ok || !Array.isArray(result.entries) || !Number.isInteger(result.revision) || (plan.op==='preview'&&typeof result.preview!=='string')) throw Error(tr('条目读取失败，请刷新重试。','Could not load entries. Refresh and try again.'))
      setBook({entries:result.entries,revision:result.revision});say(success)
      if(plan.op==='preview')show({...plan,result:result.preview})
      else edit(null)
    } catch(e) { if(id===generation.current)fail(e.message) }
    finally { if(id===generation.current)wait(false) }
  }
  React.useEffect(()=>{
    if(role)void request({op:'list'})
    return ()=>{++generation.current}
  },[api,roleId,!!role])
  if(!role)return note(tr('未找到该角色，请返回管理角色重新选择。','Role not found. Choose a role in Manage roles.'))
  const spaceName=id=>id?(data.spaces.find(s=>s.id===id)?.name || id):tr('角色通用','All spaces for this role')
  const spaces=[['',spaceName('')],...data.spaces.filter(s=>!s.archived&&role.spaceIds.includes(s.id)).map(s=>[s.id,s.name])]
  const kinds={preference:tr('偏好','Preference'),experience:tr('经验','Experience')}
  const states={candidate:tr('待确认','Pending'),confirmed:tr('已确认','Confirmed'),revoked:tr('已撤回','Revoked')}
  function start(row={}) {
    clear();edit({kind:'preference',text:'',spaceId:'',workspace:'',...row,triggers:(row.triggers||[]).join('\n'),except:(row.except||[]).join('\n')})
  }
  function entry(row) {
    const {id,status,spaceId,workspace,triggers,except}=row
    const describe=[spaceName(spaceId),workspace,triggers.length?tr('触发：','Include: ')+triggers.join(' / '):'',except.length?tr('排除：','Exclude: ')+except.join(' / '):''].filter(Boolean)
    return h('div',{key:id,className:'dshws-next-row'},
      h('div',{style:{flex:'1 1 18rem'}},wrap('actions',h('strong',null,kinds[row.kind]),
        h('span',{className:'dshws-badge '+({candidate:'dshws-badge-warn',confirmed:'dshws-tag-main'}[status]||'')},states[status])),
        h('div',{style:{whiteSpace:'pre-wrap'}},row.text),note(describe.join(' · '))),
      revoke===id?wrap('stack',note(tr('撤回后不再匹配，已有对话记录不变。','Stop future matches without changing chat history.')),
        wrap('actions',button(tr('取消','Cancel'),()=>ask('')),button(tr('确认撤回','Confirm withdrawal'),()=>request({op:'revoke',id,revision:book.revision},states.revoked),false,{className:'dshws-btn dshws-btn-danger'}))):
        wrap('actions',button(status==='candidate'?tr('审核与编辑','Review & edit'):status==='revoked'?tr('编辑并恢复','Edit to restore'):tr('编辑','Edit'),()=>start(row)),
          status!=='revoked'&&button(tr('撤回','Withdraw'),()=>ask(id))))
  }
  const actions=wrap('actions',button(tr('刷新','Refresh'),()=>request({op:'list'})),
    button(tr('精确匹配预览','Preview matches'),()=>clear({spaceId:'',workspace:'',terms:''})),
    button(tr('新增条目','Add entry'),()=>start(),true))
  return h('fieldset',{disabled:busy,'aria-busy':busy,className:'dshws-next-stack'},
    wrap('head',h('div',{className:'dshws-next-title'},h('h3',null,role.name),
      note(tr('只保存手动提交的条目，不采集聊天。仅已确认且符合条件的条目会用于后续回复。','Only submitted entries are stored. Chats are not collected. Only confirmed matches apply to future replies.'))),
      book&&!draft&&!preview&&actions),
    busy?h('div',{role:'status'},tr('处理中…','Working…')):error?h('div',{role:'alert',className:'dshws-next-error'},error,' ',
      !preview&&button(draft?tr('放弃修改并刷新','Discard changes and refresh'):tr('重新读取','Reload'),()=>request({op:'list'}))):message&&h('div',{role:'status'},message),
    book&&(draft?h(PreferenceEditor,{...ui,draft,edit,spaces,kinds,request,revision:book.revision,cancel:()=>ui.leave(()=>{clear();edit(null)})}):
      preview?h(MatchPreview,{...ui,spaces,preview,request,clear}):
      wrap('section',h('h3',null,tr('全部条目','All entries')+' ('+book.entries.length+')'),
        book.entries.length?h('div',null,book.entries.map(entry)):note(tr('还没有条目。选择「新增条目」，写下一条偏好或可复用的经验。','Select Add entry to record a preference or lesson.')))))
}

function PreferenceEditor({h,tr,wrap,button,note,field,draft,edit,spaces,kinds,request,revision,cancel}) {
  const f=(name,label,opts)=>field(name,label,draft[name],value=>edit({...draft,[name]:value}),{autoComplete:'off',...opts})
  const phrases=s=>unique(s.split('\n').map(x=>x.trim()))
  const triggers=phrases(draft.triggers),except=phrases(draft.except)
  const invalid=[triggers,except].some(xs=>xs.length>12 || xs.some(x=>x.length>80))
  const unavailable=!spaces.some(([id])=>id===draft.spaceId)
  const disabled=invalid||unavailable||!draft.text.trim()
  // Keep the original scope selected rather than silently promoting an orphaned entry to all spaces.
  const choices=unavailable?[...spaces,[draft.spaceId,draft.spaceId+tr('（不可用）',' (unavailable)')]]:spaces
  function save(status) {
    const {id,kind,text,spaceId,workspace}=draft
    const entry={...(id?{id}:{}),kind,text:text.trim(),spaceId,workspace:workspace.trim(),triggers,except,status}
    return request({op:'save',revision,entry},status==='confirmed'?tr('条目已确认','Entry confirmed'):tr('已保存为待确认','Saved for review'))
  }
  return wrap('section',h('h3',null,draft.id?tr('编辑条目','Edit entry'):tr('新增条目','Add entry')),
    wrap('grid',f('kind',tr('类型','Type'),{choices:Object.entries(kinds)}),f('spaceId',tr('适用空间','Scope'),{choices,'aria-invalid':unavailable})),
    unavailable&&h('div',{role:'alert',className:'dshws-next-error'},tr('原空间不可用。请另选适用范围，或取消编辑。','Original space unavailable. Choose a new scope or cancel.')),
    f('text',tr('条目内容 *（最多 500 字）','Entry * (up to 500 characters)'),{rows:3,maxLength:500,required:true,placeholder:tr('写下简短的规则或经验，不要粘贴对话、原稿或密钥。','Write a short rule or lesson. Exclude chats, manuscripts and secrets.')}),
    f('workspace',tr('工作目录（绝对路径，留空不限）','Working directory (absolute path; blank for any)'),{maxLength:1024}),
    wrap('grid',f('triggers',tr('触发短语（任一命中）','Include any phrase'),{rows:2,'aria-describedby':'pref-phrases'}),f('except',tr('排除短语（优先）','Exclude any phrase (takes priority)'),{rows:2,'aria-describedby':'pref-phrases'})),
    h('div',{id:'pref-phrases'},note(tr('每行一个短语，每栏最多 12 个，每个最多 80 字。留空不限制。','One phrase per line. Up to 12 per field, 80 characters each. Leave blank for no filter.')),
      invalid&&h('div',{role:'alert',className:'dshws-next-error'},tr('请减少短语数量或缩短短语。','Use fewer or shorter phrases.'))),
    wrap('actions',button(tr('取消','Cancel'),cancel),draft.status!=='confirmed'&&button(tr('保存为待确认','Save for review'),()=>save('candidate'),false,{disabled}),
      button(tr('保存并确认','Save & confirm'),()=>save('confirmed'),true,{disabled})))
}

function MatchPreview({h,tr,wrap,field,note,button,preview,spaces,request,clear}) {
  const {spaceId,workspace,terms,result}=preview
  const f=(key,label,opts)=>field('preview-'+key,label,preview[key],value=>clear({spaceId,workspace,terms,[key]:value}),{autoComplete:'off',...opts})
  return wrap('section',h('h3',null,tr('精确匹配预览','Preview matches')),
    note(tr('按空间和工作目录精确匹配，短语不区分大小写。没有测试文字时，带短语条件的条目不参与匹配。最多显示 5 条，共 1200 字。','Space and directory must match exactly. Phrases ignore case. Rules with phrase filters require sample text. Up to 5 matches and 1,200 characters total.')),
    wrap('grid',f('spaceId',tr('目标空间','Target space'),{choices:[['',tr('仅角色通用','Shared entries only')],...spaces.slice(1)]}),f('workspace',tr('工作目录（绝对路径）','Working directory (absolute path)'),{maxLength:1024})),
    f('terms',tr('测试文字（仅用于本次预览，不保存）','Sample text (preview only, not saved)'),{spellCheck:false}),
    wrap('actions',button(tr('返回条目','Back to entries'),()=>clear()),button(tr('查看匹配结果','Show matches'),()=>request({op:'preview',spaceId,workspace:workspace.trim(),terms}),true)),
    result!==undefined&&h('div',{role:'status'},result?h('pre',null,previewText(result,tr)):note(tr('没有匹配的已确认条目。','No confirmed entries match.'))))
}

function Wizard(ui) {
  const {React,h,tr,wrap,button,field,check,note,api,run,write,data,editId,portableRole}=ui
  const existing=data.roles.find(r=>r.id===editId)
  const templates=(data.templates||[]).map(item=>localTemplate(item,ui.lang))
  const [d,set]=React.useState(()=>formRole(existing)),[step,go]=React.useState(existing?1:0)
  const [draftId,draft]=React.useState(''),[defaults,setDefaults]=React.useState([])
  const [raw,input]=React.useState(''),[imported,flag]=React.useState(false),[review,checked]=React.useState(null)
  const [generated,show]=React.useState(''),[source,select]=React.useState('')
  const touched=React.useRef(new Set()),focus=usePageFocus(React,step)
  useChanges(ui,!!source||!!raw||!!imported||touched.current.size>0)
  const labels=[tr('起点','Start'),tr('身份','Profile'),tr('行为与指令','Instructions'),tr('模型与路由','Models'),tr('预设与依赖','Dependencies'),tr('经验与资料','Knowledge'),tr('空间与默认','Workspaces')]
  function seed(role,opts={}) {
    touched.current.clear();select('');input('')
    set(formRole(role));draft(opts.draftId || '');setDefaults(opts.defaults || []);flag(!!opts.imported);checked(null);show('');go(1)
  }
  function change(key,v) {
    touched.current.add(key);checked(null);show('');set(prev=>({...prev,[key]:v}))
    if(key==='spaceIds')setDefaults(prev=>prev.filter(id=>v.includes(id)))
  }
  function chooseSource(value) {
    return run(()=>{
      const copy=value.startsWith('r:'),id=value.slice(2)
      const from=copy?data.roles.find(r=>r.id===id):templates.find(t=>t.id===id)?.role
      const next=formRole(value?portableRole(from).role:{})
      if(copy)next.name=next.name.slice(0,95)+tr(' 副本',' copy')
      // Changing the starting point replaces its suggestions, never explicit edits (including cleared fields).
      for(const key of touched.current)next[key]=d[key]
      set(next);select(value);show('');checked(null)
    })
  }
  const [resetCount,reset]=React.useReducer(n=>n+1,0)
  const resources=part=>h(ui.RoleResources,{key:part+source+':'+resetCount,data,draft:d,change,catalog:ui.resourceCatalog,part})
  const preferences=['modelPreference','reasoningEffort','presetId']
  const applied=preferences.map(k=>d[k]).filter(Boolean)
  const summary=()=>wrap('actions',note(applied.length?tr('已选配置：','Selected settings: ')+applied.join(' · '):
    tr('模型、思考档位和预设跟随空间默认值。','Model, reasoning and preset use workspace defaults.')),
    applied.length>0&&button(tr('跟随空间默认','Use workspace defaults'),()=>{preferences.forEach(key=>change(key,''));reset()}))
  const f=(key,label,opts)=>field(key,label,d[key],v=>change(key,v),opts)
  const suggested=!existing&&!imported&&!d.description?.trim()&&!d.prompt?.trim()&&d.name?.trim()?
    tr(`以${d.name.trim()}的身份完成任务，说明关键依据和待确认事项。`,`Work as ${d.name.trim()}. Explain key evidence and open questions.`):''
  const profile=()=>wrap('grid',f('name',tr('角色名称 *','Role name *'),{required:true,maxLength:100}),
    f('description',tr('职责说明（可选）','Responsibilities (optional)'),{placeholder:suggested||tr('可用模板填入','Choose a template to fill this in'),maxLength:2000}))
  const roleInput=()=>serialize(suggested?{...d,description:suggested}:d,tr)
  const save=(asDraft=false)=>run(async()=>{
    const role=asDraft?serialize(d,tr):roleInput()
    const rolePlan={role,defaultSpaceIds:defaults.filter(id=>role.spaceIds.includes(id)),...(draftId?{draftId}:{})}
    if(asDraft) return write({action:'save-draft',rolePlan},tr('已保存草稿','Draft saved'))
    if(imported&&!review){checked((await api({action:'check-import',role,spaceIds:role.spaceIds})).rows || []);return}
    await write(existing?{action:'save',role}:{action:'create',rolePlan},existing?tr('已保存新版本','New version saved'):tr('已创建角色','Role created'))
  })
  const removed=existing?.spaceIds.filter(id=>!d.spaceIds.includes(id)) || []
  const available=data.spaces.filter(eligible)
  const spaceCheck=s=>check(s.id,s.name,d.spaceIds.includes(s.id),on=>change('spaceIds',toggle(d.spaceIds,s.id,on)))
  if(editId&&!existing)return note(tr('未找到该角色，请返回管理角色重新选择。','Role not found. Choose a role in Manage roles.'))
  if(step===-1)return wrap('section',h('h3',focus,tr('导入角色包','Import a role')),
    field('rolePackage',tr('角色包 JSON','Role JSON'),raw,input,{rows:10}),
    wrap('actions',button(tr('返回起点','Back to start'),()=>go(0)),
      button(tr('检查并编辑副本','Review and edit copy'),()=>run(()=>{
        if(raw.length>150000)throw Error(tr('角色包过大','Package too large'))
        const doc=JSON.parse(raw)
        if(doc?.format!=='workspace-role/1')throw Error(tr('角色包格式不支持','Unsupported package'))
        const role=portableRole(doc.role).role
        const load=()=>seed(role,{imported:true})
        if(source||touched.current.size)ui.leave(load);else load()
      }),true,{disabled:!raw.trim()})))
  const start=()=>wrap('stack',
    wrap('section',h('h3',focus,tr('快速创建','Quick create')),
      field('source',tr('职业模板或已有角色','Template or existing role'),source,chooseSource,{choices:[['',tr('从空白开始','Start blank')],...templates.map(t=>['t:'+t.id,tr('模板：','Template: ')+t.name]),...data.roles.map(r=>['r:'+r.id,tr('复制：','Copy: ')+r.name])]}),
      note(tr('切换起点保留手动修改，不复制空间分配、覆盖或默认角色。','Switching preserves manual edits. Assignments, overrides and defaults are not copied.')),
      profile(),suggested&&note(tr('未填职责时将采用：','Default responsibilities: ')+suggested),resources('start'),summary(),
      available.length>0&&h('details',null,h('summary',null,tr('分配到可用空间（可选）','Assign to workspaces (optional)')+' · '+d.spaceIds.length),wrap('actions',available.map(spaceCheck))),
      !d.spaceIds.length&&note(tr('未分配空间，仅保存到角色库。','No workspace selected. Save to the role library only.')),
      wrap('actions',button(tr('快速创建','Create now'),()=>save(),true),button(tr('分步填写','Use steps'),()=>go(1)),button(tr('导入角色包','Import a role'),()=>go(-1)))),
    (data.drafts || []).length>0&&wrap('section',h('h3',null,tr('继续编辑草稿','Resume drafts')),
      note(tr('可让主界面对话起草角色，再到这里续编。已创建的角色可在「管理角色」里选择「向导续编」。','Ask the main chat to save a draft or resume a saved role through Manage roles.')),
      (data.drafts || []).map(x=>h('div',{key:x.id,className:'dshws-next-row'},x.role.name,
        wrap('actions',button(tr('继续编辑','Resume'),()=>ui.leave(()=>seed(x.role,{draftId:x.id,defaults:x.defaultSpaceIds}))),
          button(tr('删除草稿','Delete draft'),()=>ui.confirmInline(tr('删除角色草稿：','Delete draft: ')+x.role.name,tr('确认删除','Confirm deletion'),()=>run(()=>write({action:'delete-draft',draftId:x.id},tr('已删除草稿','Draft deleted'))))))))))
  const steps=[start,
    ()=>wrap('stack',profile(),suggested&&note(tr('未填职责时将采用：','Default responsibilities: ')+suggested),wrap('grid',f('avatar',tr('头像标识（文字）','Avatar initials')),f('expertise',tr('擅长任务','Expertise'))),resources('start'),summary()),
    ()=>wrap('stack',wrap('grid',f('behavior',tr('行为约定','Behavior'),{rows:3}),f('method',tr('工作方法','Method'),{rows:3}),f('outputStyle',tr('输出风格','Output style'),{rows:3}),f('examples',tr('示例','Examples'),{rows:3})),
      f('prompt',tr('角色指令','Instructions'),{rows:5}),note(tr('不要填写凭据和聊天记录。草稿根据各字段自动拼合，无需再粘贴到指令框。','Exclude secrets and transcripts. The preview combines all fields; do not paste it back.')),
      wrap('actions',button(tr('生成指令草稿','Generate instructions'),()=>run(async()=>show(await api({action:'draft',role:roleInput()})))),
        generated && button(tr('收起草稿','Hide preview'),()=>show(''))),generated&&h('pre',null,draftText(generated,ui.lang))),
    ()=>wrap('stack',resources('models'),f('budget',tr('预算偏好（可选）','Budget (optional)')),
      note(tr('明确选择的模型优先。偏好和路由不会扩大空间白名单。','Explicit choices take priority; preferences do not widen permissions.'))),
    ()=>wrap('stack',resources('deps'),f('presetDraft',tr('预设补充指令（可选）','Additional instructions (optional)'),{rows:3}),
      note(tr('工具和流程仅声明使用需求；清单来自可读取的配置，不代表已经安装或连通。','These are requirements, not grants. Lists reflect declared configuration, not live availability.'))),
    ()=>wrap('grid',f('experience',tr('通用经验','Shared experience'),{rows:8}),f('references',tr('参考资料','References'),{rows:8})),
    ()=>wrap('stack',h('h3',null,d.name),summary(),note(tr('不勾选则仅保存在大厅。简洁或停用空间不会自动启用。创建后可配置本地覆盖、团队和角色顺序。','Leave empty for hall only. Roles stay off in Classic or disabled workspaces. Set overrides, teams and order after creation.')),
      data.spaces.map(s=>h('div',{className:'dshws-next-row',key:s.id},spaceCheck(s),
        availability(s,tr),!existing&&d.spaceIds.includes(s.id)&&eligible(s)&&check('default-'+s.id,tr('设为新对话默认','Default for new chats'),defaults.includes(s.id),on=>{touched.current.add('spaceIds');setDefaults(toggle(defaults,s.id,on))}))),
      removed.length>0&&note(tr('将撤下角色：','Withdraw from: ')+removed.join(', ')),
      review && wrap('stack',h('strong',null,tr('依赖核对结果','Dependency review')),review.length?review.map(x=>h('div',{key:x.spaceId},x.spaceId,' ',x.conflicts?.join(tr('；','; ')) || tr('未见声明冲突','No declared conflicts'))):note(tr('没有可核对的目标空间。','No target workspace to check.'))))]
  if(step===0)return start()
  return wrap('stack',h('nav',{className:'dshws-next-steps','aria-label':labels[step],...focus},labels.map((label,i)=>i===0?null:button(i+'. '+label,()=>go(i),false,{key:i,'aria-current':step===i?'step':undefined}))),
    imported&&note(tr('导入副本：请核对指令、路由和依赖。','Imported copy: review instructions, routes and requirements.')),
    wrap('section',steps[step]()),wrap('actions',button(tr('上一步','Back'),()=>go(step-1),false,{disabled:step===1&&(!!existing||!!draftId||imported)}),
      !existing&&!imported&&button(tr('保存草稿','Save draft'),()=>save(true)),
      step<6?button(tr('下一步','Next'),()=>go(step+1),true):button(imported&&!review?tr('核对依赖','Check dependencies'):existing?tr('保存角色','Save role'):tr('创建角色','Create role'),
        ()=>removed.length?ui.confirmInline(tr('将撤下角色和本地配置：','Withdraw role and local overrides: ')+removed.map(id=>data.spaces.find(s=>s.id===id)?.name||id).join(', '),tr('确认撤下','Confirm withdrawal'),()=>save()):save(),true)))
}

const eligible=s=>!s.archived && s.experienceMode==='studio' && s.enabled!==false
const availability=(s,tr)=>s.archived?tr('已归档','Archived'):s.experienceMode!=='studio'?tr('简洁模式','Classic'):s.enabled===false?tr('角色已停用','Roles disabled'):tr('允许角色','Roles allowed')
function Assignment(ui) {
  const {React,h,tr,wrap,button,field,check,note,run,write,data,RoleEditor,RolePreview,load,navigate,detail,open}=ui
  const [id,pick]=React.useState(data.roles[0]?.id),[selection,choose]=React.useState(null)
  const [filter,search]=React.useState(''),focus=usePageFocus(React,detail)
  const role=data.roles.find(r=>r.id===id)
  const spaces=selection??role?.spaceIds??[]
  const removed=role?.spaceIds.filter(id=>!spaces.includes(id)) || []
  useChanges(ui,!!role&&(removed.length>0||spaces.length!==role.spaceIds.length))
  if(!role)return button(tr('先创建角色','Create a role first'),()=>navigate('role-create'))
  if(detail){
    const {spaceId,preview}=detail,close=()=>open(null)
    const title=data.spaces.find(s=>s.id===spaceId)?.name || spaceId
    if(!preview)return wrap('stack',h('strong',null,title+' / '+role.name),h(RoleEditor,{data:{...data,spaceId},role,close,saved:()=>{close();return load()}}))
    return h('section',{className:'dshws-role-page dshws-next dshws-roles dshws-role-stack','data-role-detail':true,onKeyDown:e=>{if(e.key==='Escape'&&!e.defaultPrevented&&!e.isComposing){e.preventDefault();close()}}},
      wrap('head',button(tr('返回分配','Back to assignments'),close),h('h2',focus,tr('预览生效配置：','Preview settings: ')+title+' / '+role.name)),h(RolePreview,{spaceId,roleId:id}))
  }
  const options=data.roles.filter(r=>r.name.toLowerCase().includes(filter.toLowerCase()))
  const withdraw=tr('将撤下角色和本地配置：','Withdraw role and local overrides: ')+removed.map(key=>data.spaces.find(s=>s.id===key)?.name||key).join(', ')
  const save=()=>run(async()=>{await write({action:'assign',roleId:id,spaceIds:spaces},tr('已提交空间分配','Assignments submitted'));choose(null)})
  return wrap('split',wrap('stack',field('search',tr('查找角色','Find a role'),filter,search,{type:'search'}),
    options.length?options.map(r=>button(r.name,()=>r!==role&&ui.leave(()=>{pick(r.id);choose(null)}),false,{key:r.id,'aria-pressed':r===role})):note(tr('没有匹配的角色。','No matching roles.'))),
    wrap('section',h('h3',focus,role.name),note(tr('勾选全部需要的空间；取消勾选将撤下角色。未分配的空间请先保存，再设置本地覆盖。','Select all target spaces. Unchecking withdraws a role. Save assignments before editing local settings.')),
      wrap('actions',button(tr('选中所有允许角色的空间','Add all eligible'),()=>choose(unique([...spaces,...data.spaces.filter(eligible).map(s=>s.id)]))),button(tr('还原选择','Reset selection'),()=>choose(null))),
      !data.spaces.length&&note(tr('还没有空间。请先在大厅创建空间。','Create a workspace in the hall first.')),
      data.spaces.map(s=>h('div',{className:'dshws-next-row',key:s.id},
        wrap('actions',check(s.id,s.name,spaces.includes(s.id),on=>choose(toggle(spaces,s.id,on)),{disabled:!eligible(s)&&!role.spaceIds.includes(s.id)}),note(availability(s,tr))),
        role.spaceIds.includes(s.id)&&eligible(s)&&wrap('actions',button(tr('预览生效配置','Preview settings'),()=>open({spaceId:s.id,preview:true})),
          button(tr('编辑本空间配置','Edit overrides'),()=>open({spaceId:s.id}))))),
      removed.length>0 && h('div',{className:'dshws-next-notice'},withdraw),
      wrap('actions',button(tr('保存分配','Save assignments'),()=>removed.length?ui.confirmInline(withdraw,tr('确认撤下','Confirm withdrawal'),save):save(),true))))
}

function Teams(ui) {
  const {React,h,wrap,tr,button,navigate}=ui
  const [tab,set]=React.useState('roster')
  const switchTab=next=>next!==tab&&ui.leave(()=>set(next))
  return wrap('stack',wrap('steps',button(tr('空间名单','Roster'),()=>switchTab('roster'),false,{'aria-pressed':tab==='roster'}),
    button(tr('跨空间团队模板','Team templates'),()=>switchTab('team'),false,{'aria-pressed':tab==='team'}),
    button(tr('前往团队看板','Open team board'),()=>navigate('team'))),
    h(tab==='roster'?Roster:TeamEditor,ui))
}
function Roster(ui) {
  const {React,h,data,field,tr,wrap,move,note,button,run,write,navigate}=ui
  const spaces=data.spaces.filter(eligible)
  const [spaceId,pick]=React.useState(spaces[0]?.id)
  const current=spaces.find(s=>s.id===spaceId)
  const [order,sort]=React.useState(current?.roleOrder || [])
  const [id,choose]=React.useState(current?.defaultRoleId || '')
  useChanges(ui,!!current&&(id!==(current.defaultRoleId||'')||JSON.stringify(order)!==JSON.stringify(current.roleOrder||[])))
  const roleName=id=>data.roles.find(r=>r.id===id)?.name || id
  if(!current)return wrap('section',note(tr('没有已开启角色的空间。请在空间详情自行切换。','No role-enabled space. Change mode in workspace details.')),button(tr('空间详情','Workspace details'),()=>navigate('details')))
  function switchSpace(id) {
    const row=spaces.find(x=>x.id===id)
    ui.leave(()=>{pick(id);sort(row.roleOrder || []);choose(row.defaultRoleId || '')})
  }
  return wrap('section',wrap('grid',field('spaceId',tr('工作空间','Workspace'),current.id,switchSpace,{choices:spaces.map(s=>[s.id,s.name])}),
    field('defaultRoleId',tr('新对话默认角色','Default for new chats'),id,choose,{choices:[['',tr('不设默认角色','No default')],...order.map(id=>[id,roleName(id)])]})),
    note(tr('仅应用于新对话，手选或明确无角色优先；不更改续聊和分叉。','New chats only. Explicit choices win, including no role. Existing chats and forks stay unchanged.')),
    order.length?h('div',null,order.map((key,i)=>h('div',{className:'dshws-next-row',key},(i+1)+'. '+roleName(key),move(order,i,sort)))):
      button(tr('先分配角色','Assign roles first'),()=>navigate('role-assign')),
    wrap('actions',button(tr('保存名单和默认角色','Save roster'),()=>run(()=>write({action:'roster',spaceId:current.id,defaultRoleId:id,roleOrder:order},tr('已保存名单和默认角色','Roster saved'))),true)))
}
const blankTeam=()=>({name:'',mode:'parallel',members:[],leader:'',handoff:'',summary:''})
function TeamEditor(ui) {
  const {React,h,tr,data,field,wrap,note,button,run,write,check,move,navigate}=ui
  const [team,set]=React.useState(blankTeam)
  useChanges(ui,JSON.stringify(team)!==JSON.stringify(data.teams?.find(x=>x.id===team.id) || blankTeam()))
  const update=patch=>set({...team,...patch}), members=team.members
  const spaces=data.spaces.filter(eligible)
  const roleName=m=>data.roles.find(r=>r.id===m.roleId)?.name || m.roleId || tr('未选角色','No role')
  const name=m=>m.id+' · '+(spaces.find(s=>s.id===m.spaceId)?.name || m.spaceId)+' / '+roleName(m)
  const available=id=>{
    const space=spaces.find(s=>s.id===id)
    const options=data.roles.filter(r=>r.spaceIds.includes(id))
    return options.sort((a,b)=>Number(b.id===space?.defaultRoleId)-Number(a.id===space?.defaultRoleId))
  }
  function add() {
    let n=members.length+1
    while(members.some(m=>m.id==='m'+n))n++
    const space=spaces.find(s=>!members.some(m=>m.spaceId===s.id)&&available(s.id).length)||spaces.find(s=>available(s.id).length)
    if(!space)return
    const id='m'+n,role=available(space.id)[0]
    update({leader:team.leader || id,members:[...members,{id,spaceId:space.id,roleId:role.id,duty:'',delegateTo:[]}]})
  }
  function remove(id) {
    const rest=members.filter(m=>m.id!==id).map(m=>({...m,delegateTo:m.delegateTo.filter(v=>v!==id)}))
    update({members:rest,leader:team.leader===id?rest[0]?.id || '':team.leader})
  }
  function row(m,i) {
    const patch=next=>update({members:members.map(x=>x.id===m.id?{...m,...next}:x)})
    const options=available(m.spaceId)
    const duty=options.find(r=>r.id===m.roleId)?.description
    const rows=(xs,id)=>xs.some(x=>x.id===id)?xs:[{id,name:id+tr('（不可用）',' (unavailable)')},...xs]
    return h('div',{key:m.id,className:'dshws-next-stack'},
      wrap('row',h('strong',null,name(m)),wrap('actions',move(members,i,v=>update({members:v})),button(tr('移除成员','Remove'),()=>remove(m.id)))),
      wrap('grid',field('space-'+m.id,tr('空间','Workspace'),m.spaceId,spaceId=>patch({spaceId,roleId:available(spaceId)[0]?.id || ''}),{choices:rows(spaces,m.spaceId).map(s=>[s.id,s.name])}),
        field('role-'+m.id,tr('角色','Role'),m.roleId,roleId=>patch({roleId}),{choices:rows(options,m.roleId).map(r=>[r.id,r.name || tr('请先分配角色','Assign a role first')])})),
      field('duty-'+m.id,tr('职责','Duty'),m.duty,duty=>patch({duty})),
      duty&&duty!==m.duty&&wrap('actions',button(tr('带入角色职责','Use role responsibilities'),()=>patch({duty})),note(duty)),
      members.length>1&&wrap('actions',tr('可委托给','Delegate to'),members.filter(x=>x.id!==m.id).map(x=>check(x.id,name(x),m.delegateTo.includes(x.id),on=>patch({delegateTo:toggle(m.delegateTo,x.id,on)})))))
  }
  const canAdd=spaces.some(s=>available(s.id).length>0)
  return wrap('split',wrap('stack',button(tr('新建团队模板','New template'),()=>ui.leave(()=>set(blankTeam()))),(data.teams||[]).map(x=>h('div',{key:x.id,className:'dshws-next-stack'},
      button(x.name,()=>ui.leave(()=>set(x)),false,{'aria-pressed':team.id===x.id}),
      button(tr('用已保存模板分工','Plan with saved template'),()=>navigate('team',{teamTemplate:x}))))),
    wrap('section',field('teamName',tr('团队名称 *','Team name *'),team.name,name=>update({name}),{required:true}),
      wrap('grid',field('mode',tr('执行方式','Execution'),team.mode,mode=>update({mode}),{choices:[['parallel',tr('并发','Parallel')],['sequential',tr('按名单顺序','Sequential')]]}),
        field('leader',tr('负责人','Lead'),team.leader,leader=>update({leader}),{choices:members.map(m=>[m.id,name(m)])})),
      members.map(row),canAdd?wrap('actions',button(tr('添加成员','Add member'),add)):note(tr('先向允许角色的空间分配角色，再添加成员。','Assign a role to an eligible workspace first.')),
      wrap('grid',field('handoff',tr('交接规则','Handoff'),team.handoff,handoff=>update({handoff}),{rows:3}),
        field('summary',tr('汇总规则','Summary'),team.summary,summary=>update({summary}),{rows:3})),
      note(tr('保存模板不启动空间，也不自动派发任务。请到团队看板分工与追踪。','Saving a template starts no workspace or task. Open the team board to coordinate work.')),
      wrap('actions',button(tr('保存团队模板','Save team'),()=>run(async()=>{
        if(!team.name.trim() || !members.length || members.some(m=>!m.roleId)) throw Error(tr('请填写团队名称并选择成员和角色。','Enter a name and select members and roles.'))
        const result=await write({action:'save-team',team},tr('已保存团队模板','Team saved'))
        if(result.team)set(result.team)
      }),true),team.id&&button(tr('删除团队模板','Delete team'),()=>ui.confirmInline(tr('删除团队模板：','Delete team template: ')+team.name,tr('确认删除','Confirm deletion'),()=>run(async()=>{
        await write({action:'delete-team',teamId:team.id},tr('已删除模板','Team deleted'));set(blankTeam())
      }))))))
}
