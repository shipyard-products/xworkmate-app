// The tool sheet compares three different facts: the base scope, the reviewed recipe, and a live session.
export default function Panel({ React, h, api, sessionId, spaceId, lang, notify }) {
  const t = (zh, en) => lang === 'en' ? en : zh
  function explain(value) {
    if(value==='工具模式应为 resident、lazy 或 off')return t(value,'Choose resident, lazy or off for the tool mode.')
    const pair=/^([\u3400-\u9fff].+?) \/ ([A-Za-z].*)$/.exec(value)
    return pair?t(pair[1],pair[2]):value
  }
  const [db, setDb] = React.useState(null), [form, setForm] = React.useState(null)
  const [view, setView] = React.useState(null), [reviewed, setReviewed] = React.useState(false)
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('')
  const [query, setQuery] = React.useState(''), [group, setGroup] = React.useState('')
  const [page,setPage]=React.useState(0)
  const [discard, setDiscard] = React.useState('')
  const generation = React.useRef(0)
  const modes = { resident:t('常驻','Resident'), lazy:t('按需','On demand'), off:t('关闭','Off') }
  const reasons = { missing:t('基础模式无此项','Not in base'), 'base-filter':t('基础模式限制','Base restriction'), space:t('空间限制','Space limit'), session:t('会话限制','Session limit'), gate:t('其他门控','Other gate') }
  const empty = data => ({ id:'', recipe:{ name:t('新预设','New preset'), base:data.bases[0] || 'standard',
    defaultMode:'resident', tools:{}, groups:{}, pins:[], skills:null, budget:0, prompt:'' } })
  const note = (...children) => h('div',{className:'wsx-note'},...children)
  const row = (...children) => h('div',{className:'wsx-row'},...children)
  const label = (s, el) => h('label',null,s,el)
  const button = (text, fn, disabled = false, primary = false) => h('button',{type:'button',onClick:fn, disabled:busy || disabled, className:primary ? 'wsx-primary' : undefined},text)
  const options = obj => Object.entries(obj).map(([value,text]) => h('option',{key:value,value},text))
  const select = (name,value,obj,change,disabled = false) => h('select',{'aria-label':name,value,disabled:busy || disabled,onChange:e=>change(e.target.value)},options(obj))
  const check = (name,value,change,disabled = false) => h('label',{className:'wsx-ps-check'},h('input',{type:'checkbox',checked:value,disabled:busy || disabled,onChange:e=>change(e.target.checked)}),name)
  const message = msg => notify?.(msg)
  async function run(task) {
    const seq = ++generation.current
    setBusy(true); setError('')
    try { await task(() => seq === generation.current) }
    catch (e) { if (seq === generation.current) { setError(e.message || String(e)); setReviewed(false) } }
    finally { if (seq === generation.current) setBusy(false) }
  }
  const call = args => api({ ...args, sessionId })
  async function preview(data, next, current, confirm = false) {
    setReviewed(false)
    const v = await call({action:'preview',...next,revision:data.revision})
    if (current()) { setView(v); setReviewed(confirm) }
  }
  async function choose(data, key, current) {
    let next = empty(data)
    if (key) {
      const result = await call({action:'read',...key})
      if (!current()) return
      if (result.revision !== data.revision) throw Error(t('预设库已变化，请刷新','Library changed. Refresh first.'))
      next = { id: result.id, recipe: result.recipe, ...key }
    }
    setForm(next); setGroup(''); setQuery(''); setPage(0); setView(null); setReviewed(false); setDiscard('')
    if (data.bases.includes(next.recipe.base)) await preview(data,next,current)
  }
  async function init(current, key, action = 'list') {
    const data = await call({action})
    if (!current()) return
    setDb(data)
    await choose(data,key,current)
  }
  React.useEffect(() => {
    run(current=>init(current))
    return () => { ++generation.current }
  },[spaceId,sessionId])
  function update(patch) {
    setForm({ id:form.id, recipe:{...form.recipe,...patch}, proposalId:form.proposalId })
    setReviewed(false)
  }
  function changeRule(set, name, value) {
    const next = {...form.recipe[set]}
    if (value) next[name] = value
    else delete next[name]
    update({[set]:next})
  }
  const toggle = (list,n,on) => on ? [...new Set([...list,n])] : list.filter(x=>x!==n)
  const status = (busy || error || db?.serviceError) && h('div',{'aria-live':'polite'},busy && t('正在核对…','Checking…'),
    error && h('div',{role:'alert',className:'wsx-error'},explain(error)), db?.serviceError && h('div',{role:'alert',className:'wsx-error'},explain(db.serviceError)))
  const refresh = button(t('重新读取','Reload'),()=>run(current=>init(current,null,'retry')))
  if (!db || !form) return h('div',{className:'dshws-next-studio wsx-row'},status,refresh)
  const r = form.recipe, item = db.entries.find(e=>e.id===form.id), entries = Object.fromEntries(db.entries.map(e=>[e.id,`${e.name} v${e.version}${e.registered ? '' : t('（未注册）',' (not registered)')}`]))
  const available = db.bases.includes(r.base), tools = view?.tools || [], grouped = [...new Set([...tools.map(d=>d.group),...Object.keys(r.groups)])].sort()
  const filtered = tools.filter(d=>(!group || d.group===group) && `${d.name} ${d.group}`.toLowerCase().includes(query.trim().toLowerCase()))
  const pageSize=8, pageCount=Math.ceil(filtered.length/pageSize), currentPage=Math.max(0,Math.min(page,pageCount-1))
  const previewAction = () => run(current=>preview(db,form,current,true))
  const submit = () => run(async current=>{
    const saved = await call({action:'publish',...form,revision:db.revision,token:view.token})
    if (!current()) return
    message(`${t('已发布到原生选择器','Published to native roster')} · v${saved.version}`)
    await init(current,{id:saved.id})
  })
  const canReview = available && !!r.name.trim() && Number.isInteger(r.budget) && r.budget >= 0 && r.budget <= 1000000
  const drafts = db.proposals.map(p=>h('div',{className:'wsx-row',key:p.proposalId},
    h('span',null,`${p.source==='ai' ? 'AI' : t('手动','Manual')} · ${p.name} · ${new Date(p.at).toLocaleString(t('zh-CN','en-US'))}`),
    button(t('查看草稿','Review draft'),()=>run(current=>choose(db,{proposalId:p.proposalId},current))),
    discard!==p.proposalId ? button(t('丢弃','Discard'),()=>setDiscard(p.proposalId)) : row(
      button(t('确认丢弃','Confirm discard'),()=>run(async current=>{
        await call({action:'dismiss',revision:db.revision,proposalId:p.proposalId})
        if (current()) await init(current)
      })),button(t('取消','Cancel'),()=>setDiscard('')))))
  const renderTool = d => {
    const {name} = d, pinned = r.pins.includes(name), explicit = r.tools[name]
    const inherits = r.groups[d.group] ?? r.defaultMode
    const source = {base:t('基础模式','Base'),host:t('宿主','Host'),missing:t('缺失','Missing')}[d.source]
    return h('div',{key:name,className:'wsx-ps-tool'},
      h('div',null,h('strong',null,name),note(d.group,' · ',source,' · ',d.tokens==null?'?':`≈${d.tokens}`,' tok · ',d.calls,t(' 次',' calls')),
        note(d.reason ? reasons[d.reason] : d.direct ? t('基础模式可见','In base') : t('非直接入口','Not direct'),
          d.visibleNow==null ? '' : d.visibleNow ? t('；当前对话可见','; visible now') : t('；当前对话不可见','; not visible now'),
          d.mode!==d.declared && reviewed ? t('；超预算转按需','; deferred by budget') : '')),
      select(name,d.locked || pinned ? 'resident' : explicit || '',{'':`${t('继承','Inherit')}: ${modes[inherits]}`,...modes},v=>changeRule('tools',name,v),d.locked || pinned),
      d.locked ? note(t('宿主管理','Host')) : check(t('保留','Pin'),pinned,v=>update({pins:toggle(r.pins,name,v)})),
      form.id && view.current===form.id && !d.reason && d.mode==='lazy' && !d.visibleNow && !reviewed &&
        button(t('加载','Load'),()=>run(async current=>{
          const loaded = await call({action:'load',names:[name]})
          if (current()) { message(loaded.visible.includes(name)?t('已加载','Loaded'):t('仍非直接入口，请核对其他门控','Not directly visible; check other gates')); await preview(db,form,current) }
        })))
  }
  const selected = r.skills || [], skills = [...new Set([...(view?.skills || []), ...selected])]
  return h('div',{className:'dshws-next-studio wsx-stack wsx-ps','aria-busy':busy},
    h('header',{className:'dshws-next-head'},
      h('span',{className:'dshws-card-icon','aria-hidden':true},h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round'},
        h('path',{d:'M3 7h3m6 0h9M3 17h9m6 0h3'}),h('circle',{cx:9,cy:7,r:3}),h('circle',{cx:15,cy:17,r:3}))),
      h('div',{className:'dshws-card-body'},h('h2',null,t('预设与工具箱','Presets and tools')),note(t('从基础模式派生预设，核对差异后发布到对话选择器。','Start from a built-in mode, review the changes and publish to the conversation picker.'))),refresh),
    h('section',{className:'wsx-panel'},
    row(label(t('本空间预设','Space preset'),select('preset',form.id,{'':t('新建预设','New preset'),...entries},id=>run(current=>choose(db,id?{id}:null,current)))),
      item && label(t('版本','Version'),select('version',String(form.version || item.version),Object.fromEntries(item.history.map(v=>[v.version,`v${v.version} · ${new Date(v.at).toLocaleString(t('zh-CN','en-US'))}`])),version=>run(current=>choose(db,{id:item.id,version:Number(version)},current)))),
      item && button(t('复制为新预设','Make a copy'),()=>{setForm({id:'',recipe:{...r,name:`${r.name} ${t('副本','copy')}`}});setReviewed(false)})),
    status,
    !!db.gateErrors && h('div',{role:'alert',className:'wsx-error'},t('存在未就绪的门控，请重新读取。','Some policy checks failed. Reload.')),
    drafts.length>0 && h('details',null,h('summary',null,`${t('待审草稿','Proposals')} (${drafts.length})`),drafts),
    form.proposalId && h('strong',null,t('正在复核草稿，尚未发布','Reviewing an unpublished proposal')),
    h('div',{className:'wsx-grid'},label(t('预设名（必填）','Name (required)'),h('input',{value:r.name,required:true,name:'preset-name',disabled:busy||!!item,maxLength:80,onChange:e=>update({name:e.target.value})})),
      label(t('官方基础模式','Built-in base'),select('base',r.base,Object.fromEntries([...new Set([r.base,...db.bases])].map(k=>[k,k])),base=>{
        const next={id:'',recipe:{...r,base}}
        setForm(next);setView(null);setGroup('');setPage(0);run(current=>preview(db,next,current))
      },!!item))),
    !available && h('div',{role:'alert',className:'wsx-error'},t('基础模式不可用，请检查宿主服务或另选模式。','Base unavailable. Check the Host or choose another base.')),
    item && note(item.id,' · ',t('名称和基础模式固定，修改请复制。','Name and base are fixed. Make a copy to change them.')),
    label(t('行为与输出格式（不填写密钥）','Behavior and output format (no secrets)'),h('textarea',{rows:3,disabled:busy,name:'preset-prompt',value:r.prompt,maxLength:16000,onChange:e=>update({prompt:e.target.value})})),
    view?.suppressed && note(t('基础模式关闭了运行时上下文。请清空提示或改用标准模式，按需工具请手动加载。','This base suppresses runtime context. Clear the prompt or use Standard. Load on-demand tools manually.'))),
    h('fieldset',{className:'wsx-panel'},h('legend',null,t('工具清单','Tool sheet')),
      row(label(t('默认加载方式','Default'),select('defaultMode',r.defaultMode,modes,m=>update({defaultMode:m}))),
        label(t('工具预算（Token，0 不限）','Schema budget (0 = unlimited)'),h('input',{type:'number',min:0,max:1000000,disabled:busy,value:r.budget,onChange:e=>update({budget:Number(e.target.value)})}))),
      note(t('保留优先于单项、分组和默认值，但不会开放空间或对话禁止的工具。使用次数仅统计本次运行的手拼预设。','Pins override individual, group and default rules, never space or session limits. Calls count custom presets this run.')),
      row(label(t('查找工具','Find tools'),h('input',{type:'search',value:query,onChange:e=>{setQuery(e.target.value);setPage(0)}})),
        label(t('分组','Group'),select('group',group,{'':t('所有组','All groups'),...Object.fromEntries(grouped.map(g=>[g,g]))},v=>{setGroup(v);setPage(0)})),
        group && label(t('整组设置','Group mode'),select('group-mode',r.groups[group]||'',{'':t('继承默认','Default'),...modes},v=>changeRule('groups',group,v)))),
      pageCount>1 && row(button(t('上一页','Previous'),()=>setPage(currentPage-1),!currentPage),
        h('span',{role:'status'},`${currentPage+1} / ${pageCount} · ${filtered.length} ${t('项','tools')}`),
        button(t('下一页','Next'),()=>setPage(currentPage+1),currentPage+1===pageCount)),
      h('div',{className:'wsx-ps-tools'},filtered.length?filtered.slice(currentPage*pageSize,(currentPage+1)*pageSize).map(renderTool):note(t('没有匹配的工具，清空筛选或重新预览。','No matches. Clear the filter or preview again.')))),
    h('fieldset',{className:'wsx-panel'},h('legend',null,t('技能调用','Skill calls')),
      check(t('仅允许勾选的技能（工作空间指南除外）','Limit skill calls to selection (except workspace guide)'),r.skills!==null,v=>update({skills:v?[]:null})),
      note(t('不修改官方技能目录；限制的是模型调用。','Limits model calls without rewriting the native catalog.')),
      view?.skillStatus!=='listed' && note(t('当前基础模式没有可核对的技能目录。','No skill catalog confirmed for this base.')),
      r.skills!==null && row(...skills.map(n=>h('span',{key:n},check(n+(view?.missingSkills.includes(n)?t('（未发现）',' (missing)'):''),selected.includes(n),v=>update({skills:toggle(selected,n,v)})))))),
    view && h('div',{className:'wsx-panel wsx-stack'},
      h('strong',null,reviewed?t('发布前核对','Review changes'):t('上次测算，改动后请重新预览','Last estimate. Preview after changes.')),
      row(...[`≈${view.estimated} ${t('工具 Token','schema tokens')}`,`≈${view.promptTokens} ${t('提示 Token','prompt tokens')}`,
        ...Object.keys(modes).map(m=>`${modes[m]} ${tools.filter(d=>!d.reason && d.mode===m).length}`),`${t('受限或缺失','Blocked or missing')} ${tools.filter(d=>d.reason).length}`].map(s=>h('span',{key:s},s))),
      note(`${t('未知开销','Unknown cost')}: ${view.unknown}. `,t('按 UTF-8 字节数 ÷ 3 估算。可见不代表获批；PTC 内部调用不等于直接入口。','Estimated at 3 UTF-8 bytes per token. Visibility is not approval. PTC inner calls are not direct entries.')),
      view.overBudget && note(t('保留项已超预算。','Pinned items exceed budget.')),
      reviewed && note(`${t('影响本空间当前活跃对话','Live sessions affected')}: ${view.affected}. `,t('同一预设的旧对话下次使用也会更新。发布后如未显示，请刷新页面。','Reopened sessions also use the update. Refresh if the picker is cached.')),
      reviewed && view.previous && h('details',null,h('summary',null,`${t('变更字段','Changes')}: ${view.changed.join(', ') || '—'}`),
        view.changed.map(k=>h('pre',{key:k},`${k}\n− ${JSON.stringify(view.previous[k])}\n+ ${JSON.stringify(r[k])}`)))),
    row(button(t('保存草稿','Save draft'),()=>run(async current=>{
      const result=await call({action:'propose',...form,revision:db.revision})
      if (current()) {message(t('已保存为待审草稿','Draft saved'));await init(current,{proposalId:result.proposalId})}
    }),!canReview),button(t('预览差异','Preview changes'),previewAction,!canReview,!reviewed),
      view && reviewed && button(form.version && form.version!==item?.version?t('回退并保留历史','Restore as new version'):t('确认发布','Publish'),submit,!db.canPublish || !!(view.suppressed && r.prompt),true)))
}
