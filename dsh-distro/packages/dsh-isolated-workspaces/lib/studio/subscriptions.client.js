// Studio provides the theme, React runtime and a scoped request function.
const notices={
  '设置块标记冲突，请先修复配置':'Conflicting setting block markers. Repair the configuration first.',
  '设置块标记不完整，请先修复配置':'Incomplete setting block markers. Repair the configuration first.',
  '设置 YAML 无效，请在官方设置中检查档案':'Invalid YAML. Check the profile in official settings.',
  '不支持写入该设置':'Writing this setting is unsupported.',
  '无法定位设置条目，请检查档案':'Setting not found. Check the profile.',
  '设置写入校验未通过':'Could not verify the saved settings.',
  '非法设置路径':'Invalid settings path.',
  '设置目录、链接或文件大小异常，已停止':'Invalid settings directory, link or file size. Operation stopped.',
  '设置编码无效':'Invalid settings encoding.',
  '空间尚未初始化，请先启动一次':'Start this workspace once to initialize it.',
  '空间设置正在写入，请刷新重试':'Workspace settings are being saved. Refresh and retry.',
  '配置已并发修改，请刷新重试':'Configuration changed elsewhere. Refresh and retry.',
  '订阅记录保存失败，设置发生并发修改，未强行回滚，请核对':'Subscription save failed. Settings changed elsewhere and were not rolled back. Review them.',
  '订阅模块已停用':'Subscriptions are disabled.',
  '请由用户在变更审批与历史中心确认':'User confirmation is required in the approval center.',
}
export default function Panel({ React, h, api, lang, notify, navigate, spaceId:initialSpace='' }) {
  const tr = (zh,en) => lang === 'en' ? en : zh
  function explain(value) {
    const pair=/^([\u3400-\u9fff].+?) \/ ([A-Za-z].*)$/.exec(value)
    return pair?tr(pair[1],pair[2]):Object.hasOwn(notices,value)?tr(value,notices[value]):value
  }
  const [spaces,setSpaces] = React.useState([])
  const [id,setId] = React.useState('')
  const [view,setView] = React.useState(null)
  const [busy,setBusy] = React.useState(true)
  const [error,setError] = React.useState('')
  const [message,setMessage] = React.useState('')
  const [action,setAction] = React.useState('apply')
  const [picked,setPicked] = React.useState([])
  const [confirmation,setConfirmation] = React.useState(null)
  const [limit,setLimit] = React.useState(5)
  const version = React.useRef(0)
  const titles = {
    apply:tr('同步一次','Copy once'), subscribe:tr('同步并订阅','Copy and subscribe'),
    unsubscribe:tr('取消订阅','Unsubscribe'), undo:tr('撤销','Undo'),
    auto:tr('订阅更新','Subscribed update'), approve:tr('审批采用','Approved update'),
  }
  const names = {
    'locale.preference':tr('语言','Language'), 'ui-theme.preference':tr('主题偏好','Theme preference'),
    'ui-theme.mode':tr('主题模式','Theme mode'), 'ui-theme.fontSize':tr('字号','Font size'),
    'ui-conversation.busyEnter':tr('忙碌时回车','Enter while busy'), 'ui-settings-account.usage':tr('用量显示','Usage display'),
  }
  const states = {
    missing:tr('主界面未设置','Not set in main'), blocked:tr('未核验，已暂停','Unverified, paused'),
    different:tr('不同','Different'), same:tr('一致','Same'), override:tr('本地覆盖','Local override'),
    incoming:tr('等待同步','Update pending'), conflict:tr('冲突，等待审批','Conflict, needs review'),
  }
  const hints = {
    apply:tr('只把勾选项复制到空间，不改变已有订阅。','Copy selected values into this space without changing subscriptions.'),
    subscribe:tr('立即采用主界面值，之后每 30 秒检查更新。本地覆盖与主界面更新冲突时交由你审批。',
      'Copy values now and check every 30 seconds. Updates conflicting with local edits need your approval.'),
    unsubscribe:tr('停止跟随主界面，保留空间当前值。','Stop following the main profile. Keep current values.'),
  }
  const show = value => value ?? tr('未显式设置','Not set')
  const button = (label,onClick,props={}) => h('button',{type:'button',disabled:busy,onClick,...props},label)
  function reset() { setPicked([]); setConfirmation(null); setLimit(5) }
  async function load(spaceId, refreshList = false, change = null) {
    const seq = ++version.current
    setBusy(true); setError(''); setMessage(''); reset()
    if (spaceId !== id || refreshList) setView(null)
    try {
      if (change) {
        const result = await api({spaceId,...change})
        if (seq !== version.current) return
        const text = result.needsReload ? tr('设置已保存，请在空间详情手动重载。','Saved. Reload manually from space details.') :
          tr('操作已完成，空间设置值未变。','Done. Workspace values are unchanged.')
        setMessage(text); notify?.(text)
      }
      if (refreshList) {
        const { spaces: list } = await api({action:'list'})
        if (seq !== version.current) return
        setSpaces(list)
        if (!list.some(s=>s.id === spaceId)) spaceId = list[0]?.id || ''
      }
      setId(spaceId)
      const result = spaceId ? await api({action:'preview',spaceId}) : null
      if (seq === version.current) setView(result)
    } catch (ex) {
      if (seq === version.current) { setView(null); setError(String(ex?.message || ex)) }
    } finally { if (seq === version.current) setBusy(false) }
  }
  React.useEffect(()=>{ void load(initialSpace,true); return ()=>{ version.current++ } },[api,initialSpace])

  const choices = view?.items || []
  const canPick = row => action === 'unsubscribe' ? row.subscribed :
    !['blocked','missing','conflict'].includes(row.status) && (action === 'apply' ? row.main !== row.local : !row.subscribed)
  const selected = choices.filter(row => canPick(row) && picked.includes(row.key))
  const review = (op,rows,batchId) => {
    setConfirmation({op,rows,batchId,revision:view.revision})
    setMessage('')
  }
  function renderRow(row) {
    const selected = picked.includes(row.key), pickable = canPick(row)
    return h('label',{key:row.key,className:'wsx-sub-row'},
      h('input',{type:'checkbox','aria-label':names[row.key],checked:selected,disabled:busy || !pickable || !!confirmation,
        onChange:e=>setPicked(e.target.checked ? [...picked,row.key] : picked.filter(k=>k!==row.key))}),
      h('span',null,h('strong',null,names[row.key]),h('br'),h('code',{className:'wsx-note'},row.key)),
      h('span',null,h('span',{className:'wsx-note'},tr('现值 → 主界面值','Current → main value')),h('br'),
        row.status === 'blocked' ? tr('请检查官方设置','Check official settings') : `${show(row.local)} → ${show(row.main)}`),
      h('span',null,row.subscribed && h('strong',null,tr('已订阅 · ','Following · ')),states[row.status],
        row.subscribed && h('div',{className:'wsx-note'},tr('上次主值：','Last main: '),show(row.baseline))))
  }
  function batchRow(batch) {
    const rest = batch.items.filter(i=>!i.undone)
    return h('details',{key:batch.id,className:'wsx-sub-batch'},
      h('summary',null,new Date(batch.at).toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN'), ' · ', titles[batch.action],
        ' · ', batch.items.map(i=>names[i.key]).join(' / '),!rest.length && tr('（已撤销）',' (undone)')),
      batch.items.map(i=>h('div',{key:i.key,className:'wsx-row'},
        h('span',null,names[i.key], tr('：',': '),show(i.before),' → ',show(i.after)),
        i.canUndo ? button(tr('撤销此项','Undo item'),()=>review('undo',[i],batch.id),{disabled:busy||!!confirmation}) :
          h('span',{className:'wsx-note'},i.undone ? tr('已撤销','Undone') : tr('已变化或待审批，不能直接撤销','Changed or pending review')))),
      rest.length>1 && rest.every(i=>i.canUndo) && button(tr('撤销本批剩余项','Undo remaining items'),()=>review('undo',rest,batch.id),{disabled:busy||!!confirmation}))
  }
  function confirmRow({op,rows,batchId,revision}) {
    return h('fieldset',{className:'wsx-stack',onKeyDown:e=>{if (e.key==='Escape') setConfirmation(null)}},
      h('legend',null,view.name,' · ',titles[op]),
      rows.map(i=>h('div',{key:i.key}, names[i.key], tr('：',': '), op === 'undo' ? `${show(i.after)} → ${show(i.before)}` :
        op === 'unsubscribe' ? tr('保留当前值','Keep current value') : `${show(i.local)} → ${show(i.main)}`)),
      h('div',{className:'wsx-note'},op === 'undo' ? tr('只还原字段，不取消订阅。','Restore values without canceling subscriptions.') : hints[op]),
      h('div',{className:'wsx-row'},button(tr('取消','Cancel'),()=>setConfirmation(null),{autoFocus:true}),
        button(tr('确认','Confirm'),()=>load(id,false,{action:op,keys:rows.map(i=>i.key),revision,batchId}),{className:'wsx-primary'})))
  }
  const needsReview = view?.pending || choices.some(i=>i.status === 'conflict')
  return h('section',{className:'dshws-next-studio wsx-stack wsx-sub','aria-busy':busy},
    h('header',{className:'dshws-next-head'},
      h('span',{className:'dshws-card-icon','aria-hidden':true},h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round'},
        h('path',{d:'M3 10a9 9 0 0 1 16-4l2 3m0-6v6h-6m6 5a9 9 0 0 1-16 4l-2-3m6 0H3v6'}))),
      h('div',{className:'dshws-card-body'},h('h2',null,tr('设置差异与订阅','Settings and subscriptions')),
        h('p',null,tr('从主界面复制到所选空间，保存后请手动重载。','Copy from main to this space, then reload manually.'))),
      spaces.length>0 && h('label',{className:'wsx-row'},tr('目标空间','Target space'),
        h('select',{value:id,disabled:busy,onChange:e=>load(e.target.value)},spaces.map(s=>h('option',{key:s.id,value:s.id},s.name+' · '+s.id)))),
      button(tr('刷新差异','Refresh'),()=>load(id,true))),
    busy && h('div',{role:'status'},tr('正在核对设置…','Checking settings…')),
    message && h('div',{role:'status'},message),
    error && h('div',{className:'wsx-error',role:'alert'},explain(error)),
    !busy && !error && !spaces.length && h('p',null,tr('还没有可同步的空间，请先创建空间。','Create a workspace to sync its settings.')),
    view && h(React.Fragment,null,
      h('section',{className:'wsx-panel'},
      h('p',{className:'wsx-note'},tr('只比较显式值，未记录的旧默认值未知。','Only explicit values are compared; earlier implicit defaults are unknown.')),
      view.scanError && h('div',{className:'wsx-error',role:'alert'},tr('上次检查未完成。请检查空间驻留或设置锁，稍后刷新。','Last check failed. Check resident or settings locks and refresh.')),
      needsReview && h('div',{className:'wsx-row'},tr('冲突或 AI 申请待处理。','Conflicts or AI requests need review.'),
        button(tr('打开审批中心','Open approval center'),()=>navigate('events'))),
      h('div',{className:'wsx-row'},h('label',{className:'wsx-row'},tr('操作','Action'),
        h('select',{value:action,disabled:busy || !!confirmation,onChange:e=>{reset();setAction(e.target.value)}},
          Object.keys(hints).map(key=>h('option',{key,value:key},titles[key])))),h('span',null,hints[action])),
      choices.length ? h('div',null,choices.map(renderRow)) : h('p',null,tr('未找到可比较的显式值。请先在官方设置选择语言或主题。','No explicit values to compare. Choose a language or theme in official settings.')),
      !choices.some(canPick) && choices.length>0 && h('div',{className:'wsx-note'},tr('此操作没有可选项。请切换操作或检查官方设置。','No eligible items. Change action or check official settings.')),
      !confirmation && h('div',{className:'wsx-row'},button(tr('核对所选','Review selected')+` (${selected.length})`,()=>review(action,selected),{disabled:busy||!selected.length,className:'wsx-primary'}),
        h('span',{className:'wsx-note'},tr(`另有 ${view.omitted} 处配置未纳入对比。受管和敏感配置不参与，请使用官方设置。`,
          `${view.omitted} other entries or fields omitted. Managed and sensitive settings are excluded. Use official settings instead.`))),
      confirmation && confirmRow(confirmation)),
      h('section',{className:'wsx-panel'},
      h('h3',null,tr('设置变更记录','Value history')),
      h('div',{className:'wsx-note'},tr('仅还原此处记录的设置值，不影响订阅、外部操作或已运行的会话。','Undo restores only recorded values, not subscriptions, external actions or running sessions.')),
      !view.history.length && h('p',null,tr('尚无同步记录。','No values copied yet.')),
      h('div',null,view.history.slice(0,limit).map(batchRow)),
      view.history.length>limit && h('div',null,button(tr('更早记录','Show older changes'),()=>setLimit(limit+5))))))
}
