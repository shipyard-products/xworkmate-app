function portableError(message,t) {
  if(message==='请通过桌面空间切换器打开')return t(message,'Open from the desktop workspace switcher.')
  const pair=/^([\u3400-\u9fff].+?) \/ ([A-Za-z].*)$/.exec(message)
  return pair?t(pair[1],pair[2]):message
}
export default function Panel({ React, h, api, lang, spaceId='' }) {
  const t = (zh,en) => lang === 'en' ? en : zh
  const [spaces,setSpaces] = React.useState(null)
  const [id,select] = React.useState('')
  const [error,fail] = React.useState('')
  const [attempt,retry] = React.useState(0)
  React.useEffect(() => {
    let live = true
    setSpaces(null);fail('')
    api({action:'list'}).then(r=>{
      if (!live) return
      setSpaces(r.spaces);select(r.spaces.some(s=>s.id===spaceId) ? spaceId : r.spaces[0]?.id || '')
    }).catch(e=>{ if(live) fail(e.message) })
    return ()=>{live=false}
  },[spaceId,attempt])
  return h('div',{className:'dshws-next-studio wsx-stack wsx-portable'},
    h('header',{className:'dshws-next-head'},
      h('span',{className:'dshws-card-icon','aria-hidden':true},h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round'},
        h('path',{d:'M3 7h18V3H3zM5 7v13h14V7m-10 4h6'}))),
      h('div',{className:'dshws-card-body'},h('h2',null,t('独立运行与迁移','Windows and migration')),
        h('p',null,t('管理空间窗口、终端交接与文本备份。','Manage windows, terminal handoff and text backups.'))),
      !!spaces?.length && h('label',null,t('目标空间','Target workspace'),
        h('select',{value:id,onChange:e=>select(e.target.value)},...spaces.map(s=>h('option',{value:s.id,key:s.id},`${s.name} (${s.id})`))))),
    error ? h('div',{className:'wsx-error wsx-row',role:'alert'},portableError(error,t),h('button',{type:'button',onClick:()=>retry(v=>v+1)},t('重试','Retry'))) :
    !spaces ? h('div',{role:'status'},t('加载空间…','Loading workspaces…')) :
    !spaces.length ? h('div',{className:'wsx-note'},t('请先在大厅创建空间。','Create a workspace in the hall first.')) :
    h(Transfer,{key:id,id,React,h,api,t}))
}

function Transfer({id,React,h,api,t}) {
  const [info,setInfo] = React.useState(null)
  const [busy,setBusy] = React.useState(false)
  const [error,setError] = React.useState('')
  const [result,setResult] = React.useState('')
  const [review,setReview] = React.useState(null)
  const [mode,setMode] = React.useState('backup')
  const [selected,setSelected] = React.useState(['config'])
  const [paths,setPaths] = React.useState({})
  const [root,setRoot] = React.useState(0)
  const [archive,setArchive] = React.useState(null)
  const [available,setAvailable] = React.useState([])
  const [record,setRecord] = React.useState('')
  const live = React.useRef(true)
  const ask = (action,args={})=>api({...args,action,spaceId:id})
  const status = async()=>setInfo(await ask('status'))
  async function execute(fn) {
    setBusy(true);setError('');setResult('');setReview(null)
    try { await fn() } catch (e) { setError(e.message || String(e)) } finally { setBusy(false) }
  }
  React.useEffect(()=>{
    live.current=true
    execute(status)
    return ()=>{live.current=false}
  },[])
  const row = (...children)=>h('div',{className:'wsx-row'},...children)
  const block = (...children)=>h('section',{className:'wsx-panel wsx-stack'},...children)
  const note = text=>h('div',{className:'wsx-note'},text)
  const button = (label,fn,disabled=false,primary=false)=>h('button',{type:'button',disabled:busy||disabled,
    onClick:()=>execute(fn),className:primary?'wsx-primary':undefined},label)
  const labels = {
    config:t('配置参考','Configuration reference'),materials:t('资料','Materials'),memory:t('台账文档','Ledger documents'),sessions:t('会话正文','Transcripts'),
    layout:t('首页布局','Dashboard layout'),applyLayout:t('仅应用首页布局','Apply layout only'),
    backup:t('保存备份','Save backup'),restore:t('恢复到新目录','Restore to new folder'),rollback:t('撤销本次恢复','Undo restore'),download:t('下载本机备份','Download local backup'),
    handoff:t('锁定并交接','Reserve for terminal'),cancel:t('撤销交接','Cancel handoff'),
  }
  const hints = {materials:'docs/notes.md',memory:'LEDGER.md\ndecisions/D1.md',sessions:'slug/id/session.v4.jsonl.zstd'}
  async function preview(action,args={}) {
    const data = await ask(action==='restore'?'preflight':action==='applyLayout'?'layoutPreview':action+'Preview',args)
    setReview({action,args,data})
  }
  async function apply() {
    const {action,args,data} = review
    const response = await ask(action,{...args,confirm:data.confirm})
    setResult(`${t('已完成','Completed')}: ${labels[action]} ${response.dir || response.backupId || ''}`)
    setRecord('');setArchive(null);setSelected([]);await status()
  }
  async function openWindow() {
    if (globalThis.dshHallShell) return globalThis.dshHallShell.openSpace(id)
    const {url} = await ask('window')
    if (!live.current) return
    if (!/^http:\/\/127\.0\.0\.1:\d+\/\?token=[\w.~-]{1,1024}={0,2}$/.test(url)) throw Error(t('工作空间地址无效','Invalid workspace URL'))
    window.open(url,'_blank','popup,noopener,noreferrer,width=1160,height=820')
    setResult(t('已请求打开独立窗口。若未出现，请检查弹窗限制或从浏览器操作。','Window requested. If blocked, check popup settings or use a browser.'))
  }
  async function download() {
    if (review?.action!=='download' || !record || record!==review.backupId) return
    const {archive:doc} = await ask('download',{backupId:record})
    if (!live.current) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc)],{type:'application/json'}))
    const link = document.createElement('a')
    link.href=url;link.download=`studio-${record}.json`;link.click()
    setTimeout(()=>URL.revokeObjectURL(url),30000)
  }
  const load = event=>{
    const file = event.target.files?.[0]
    event.target.value=''
    if (!file) return
    execute(async()=>{
      setRecord('');setArchive(null)
      if (file.size>1048576) throw Error(t('备份包不能超过 1 MiB','Archive exceeds 1 MiB'))
      let doc
      try { doc=JSON.parse(await file.text()) } catch { throw Error(t('不是有效的 JSON 备份','Invalid JSON backup')) }
      if (!Array.isArray(doc?.entries) || !doc.entries.length || doc.entries.length>32) throw Error(t('备份文件无效','Invalid archive'))
      setArchive(doc);setAvailable(doc.entries.map(e=>e?.kind));setSelected([])
    })
  }
  const controls = row(button(t('刷新','Refresh'),status),info && h('strong',null,
    ({stopped:t('已停止','Stopped'),running:t('运行中','Running'),keepalive:t('保活中','Kept alive')})[info.state] || info.state))
  const feedback = error ? h('div',{className:'wsx-error',role:'alert'},portableError(error,t)) : (busy || result) && h('div',{role:'status'},busy?t('处理中…','Working…'):result)
  if (!info) return h('div',{className:'wsx-stack'},controls,feedback)
  const {state,resident,reason,command,records,roots} = info
  const backup = mode==='backup', undo = mode==='rollback'
  const options = records.filter(r=>r.type===(undo?'restore':'backup'))
  const choose = h('label',null,t('本机记录','Local record'),h('select',{value:record,disabled:busy,onChange:e=>{
    const backupId=e.target.value
    setRecord(backupId);setArchive(null);setSelected([]);setReview(null);setAvailable([])
    if (backupId && !undo) execute(async()=>setAvailable((await ask('contents',{backupId})).sections))
  }},h('option',{value:''},t('请选择','Select a record')),...options.map(r=>h('option',{key:r.id,value:r.id},
    `${new Date(r.at).toLocaleString(t('zh-CN','en-US'))} · ${r.id.slice(0,8)} · ${r.bytes} B`))))
  const payload = {sections:selected,rootIndex:root,...(archive ? {archive} : {backupId:record})}
  for (const key of Object.keys(hints)) payload[key]=(paths[key]||'').split(/\r?\n/).map(v=>v.trim()).filter(Boolean)
  const confirm = review?.action==='download' ? block(
    h('strong',null,labels.download,' · ',review.backupId.slice(0,8)),
    note(t('将下载整个明文 JSON 备份，不受下方恢复选项限制。可能包含会话历史、资料、台账和配置。请妥善保管，不要直接分享。','This downloads the entire unencrypted JSON backup, regardless of restore selections. It may include conversation history, documents, ledger entries and settings. Keep it private.')),
    note(available.map(k=>labels[k]).filter(Boolean).join(' · ')),
    row(button(t('取消','Cancel'),()=>setReview(null)),button(t('确认下载整个备份','Confirm full backup download'),download,record!==review.backupId,true))
  ) : review && block(
    h('strong',null,labels[review.action]),
    review.data.entries && note(t('核对全文及文件名，发现私密内容请取消。配置只作参考，不会启用资源。','Review names and full text. Cancel if private. Configuration is reference-only.')),
    review.data.entries && h('pre',{style:{maxHeight:280,overflow:'auto',whiteSpace:'pre-wrap'}},review.data.entries.map(e=>`[${labels[e.kind]}] ${e.name}\n${e.body}`).join('\n\n')),
    review.data.destination && h('div',null,
      h('strong',null,t('恢复位置：','Destination: '),review.data.destination,' / Workspace-Restore-…'),
      h('pre',null,t('目标未声明（非在线检测）','Undeclared on target (offline check)'),'\n',JSON.stringify(review.data.missing,null,2)),
      note(t('请重新检查账号与连接器登录。','Review accounts and connector sign-in.')+(review.data.sharedHostRequired?t(' 请核对共享服务是否可用。',' Check shared service availability.'):''))),
    review.data.command && h('pre',null,review.data.command),
    review.data.changes && h('div',null,note(t('将修改目标首页，保留名称、图标、流程绑定和权限。再次启动后，可在首页撤销。','Changes the target dashboard, preserving identity, flows and permissions. Undo on the dashboard after restart.')),
      h('pre',null,JSON.stringify(review.data.changes,null,2))),
    review.data.dir && h('div',null,t('将删除未改动的恢复文件：','Delete unchanged restored files: '),review.data.dir,` (${review.data.count})`),
    row(button(t('取消','Cancel'),()=>setReview(null)),button(t('确认：','Confirm: ')+labels[review.action],apply,false,true)))
  return h('div',{className:'wsx-stack',style:{overflowWrap:'anywhere'}},controls,feedback,
    block(row(h('strong',null,t('窗口与独立驻留','Window and terminal host')),
      button(globalThis.dshHallShell?t('切换到空间','Switch to workspace'):t('新窗口打开','Open window'),openWindow,resident!=='none'||!['running','keepalive'].includes(state))),
      note(t('沿用运行中的空间。仅在需要终端驻留时才需先停止空间，预检、确认交接后按提示执行命令。','Uses the running space. Only terminal handoff requires stopping the space first. Review and confirm, then follow the command instructions.')),
      resident==='none' ? row(button(t('预检驻留交接','Review handoff'),()=>preview('handoff'),state!=='stopped'||!!reason),reason && note(portableError(reason,t))) :
        resident==='reserved' ? h('div',null,h('pre',null,command),button(t('检查并撤销交接','Review cancellation'),()=>preview('cancel'))) :
          note(t('终端已认领或留有异常锁。核对任务后从原终端退出。','Terminal claim or stale lock. Check tasks and exit from the original terminal.')),
      resident!=='none' && note(t('运行期间保留终端；退出请先确认没有工作，再输入 ','Keep the terminal open. When idle, type ')+`STOP ${id}`)),
    resident==='none' && block(
      row(...['backup','restore','rollback'].map(k=>h('button',{type:'button',key:k,disabled:busy,'aria-pressed':mode===k,
        onClick:()=>{setMode(k);setReview(null);setResult('');setRecord('');setArchive(null);setSelected(k==='backup'?['config']:[])}},labels[k]))),
      note(t('仅处理 UTF-8 文本，最多 32 项、整包 1 MiB。会话仅保留双方文字，不重放；配置、台账均恢复为参考文本，不改现有文件。','UTF-8 text only. Up to 32 entries, 1 MiB total. Conversation text only, no replay. Settings and ledger are restored as reference text. Existing files stay unchanged.')),
      !backup && row(choose,!undo && button(labels.download,()=>setReview({action:'download',backupId:record}),!record)),
      mode==='restore' && row(h('label',null,t('或导入 JSON','Or load JSON'),h('input',{type:'file',accept:'.json',disabled:busy,onChange:load})),
        archive && note(t('已加载条目：','Loaded entries: ')+archive.entries.length),
        h('label',null,t('绑定目录','Bound directory'),h('select',{value:root,disabled:busy,onChange:e=>{setRoot(Number(e.target.value));setReview(null)}},
          ...roots.map(r=>h('option',{value:r.index,key:r.index,disabled:!r.valid},r.dir || t('目录不可用','Unavailable')))))),
      !undo && row(...['config','layout','materials','memory','sessions'].map(k=>h('label',{key:k,className:'wsx-row'},h('input',{
        type:'checkbox',disabled:busy || (!backup && (!(record || archive) || !available.includes(k))),checked:selected.includes(k),
        onChange:e=>{setSelected(e.target.checked?[...selected,k]:selected.filter(v=>v!==k));setReview(null)}
      }),labels[k]))),
      backup && selected.length>0 && selected.some(k=>hints[k]) && note(t('每行一个相对路径，使用 /。资料相对主目录；台账相对记忆目录；会话相对 sessions。','One relative path per line using /. Based at primary directory, ledger memory folder or sessions respectively.')),
      ...(backup ? selected.filter(k=>hints[k]).map(k=>h('label',{key:k},labels[k],h('textarea',{rows:2,disabled:busy,placeholder:hints[k],value:paths[k]||'',onChange:e=>{setPaths({...paths,[k]:e.target.value});setReview(null)}}))) : []),
      row(button(t('检查所选内容','Review selection'),()=>preview(mode,undo?{restoreId:record}:payload),undo?!record:!selected.length || (!backup && ((!record && !archive) || !roots[root]?.valid)),!review),
        mode==='restore' && selected.includes('layout') && button(t('预览直接应用首页布局','Preview applying layout'),()=>preview('applyLayout',payload),state!=='stopped'||selected.length!==1)),
      mode==='restore' && selected.includes('layout') && note(t('直接应用需先停止空间，且仅勾选首页布局。','To apply directly, stop the workspace and select only the layout.'))),
    confirm)
}
