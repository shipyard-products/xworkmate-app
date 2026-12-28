// Session-local draft state is reset, never copied, on a conversation switch.
export default function Panel(props) {
  return props.h(Editor,{...props,key:JSON.stringify([props.spaceId,props.sessionId])})
}

function Editor({React,h,api,sessionId='',lang,notify}) {
  const t = (zh,en)=>lang==='en'?en:zh
  const [data,setData]=React.useState(null), [draft,setDraft]=React.useState(null)
  const [view,setView]=React.useState(null), [query,setQuery]=React.useState('')
  const [result,setResult]=React.useState(null), [diff,setDiff]=React.useState(null)
  const [a,setA]=React.useState(''), [b,setB]=React.useState('')
  const [busy,setBusy]=React.useState(false), [error,setError]=React.useState('')
  const [from,setFrom]=React.useState(''),[to,setTo]=React.useState(''),[events,setEvents]=React.useState(null)
  const empty={kind:'experience',title:'',text:'',source:''}
  const [item,setItem]=React.useState(empty), [confirm,setConfirm]=React.useState(null), [receipt,setReceipt]=React.useState('')
  const [page,setPage]=React.useState(0)
  const mounted=React.useRef(true), pending=React.useRef(false)
  const row=(...children)=>h('div',{className:'wsx-row'},...children)
  const note=text=>h('p',{className:'wsx-note'},text)
  const btn=(text,onClick,disabled=false,primary=false)=>h('button',{type:'button',disabled:busy||disabled,onClick,className:primary?'wsx-primary':undefined},text)
  const input=(label,value,onChange,props={})=>h('label',null,label,h('input',{value,disabled:busy,onChange:e=>onChange(e.target.value),...props}))
  const select=(label,value,options,onChange)=>h('label',null,label,h('select',{value,disabled:busy,onChange:e=>onChange(e.target.value)},options.map(([v,label])=>h('option',{key:v,value:v},label))))
  const group=(title,...children)=>h('details',null,h('summary',null,title),h('div',{className:'wsx-stack'},...children))
  const call=(action,args={})=>api({action,sessionId,...args})
  async function run(task) {
    if (pending.current) return
    pending.current=true; setBusy(true);setError('')
    try { await task() } catch(e) { if(mounted.current) setError(e?.message || t('操作失败，请刷新','Failed. Refresh to retry.')) }
    finally { pending.current=false; if(mounted.current) setBusy(false) }
  }
  async function refresh() {
    const d=await call('list')
    if (!mounted.current) return
    setData(d);setDraft(d.config);setView(d.view);setConfirm(null);setDiff(null);setResult(null);setEvents(null)
    setA(d.requests.at(-2)?.id||'');setB(d.requests.at(-1)?.id||'');setPage(0)
  }
  React.useEffect(()=>{ mounted.current=true; run(refresh);return ()=>{mounted.current=false} },[])
  const pair=/^([\u3400-\u9fff].+?) \/ ([A-Za-z].*)$/.exec(error)
  const status=busy?h('span',{role:'status'},t('处理中…','Working…')):error?h('div',{role:'alert',className:'wsx-error'},pair?t(pair[1],pair[2]):error):null
  if(!data || !draft) return h('div',{className:'dshws-next-studio wsx-row'},status,!busy&&btn(t('重试','Retry'),()=>run(refresh)))
  const {revision,roleId}=data, dirty=JSON.stringify(draft)!==JSON.stringify(data.config)
  const update=patch=>{setDraft({...draft,...patch});setView(null);setConfirm(null)}
  const editRef=(i,patch)=>update({references:draft.references.map((ref,j)=>i===j?{...ref,...patch}:ref)})
  const rows=data.view.rows.map(r=>({id:r.id,mode:r.mode,keyword:r.keyword,sessionId:r.id.startsWith('session-')?sessionId:''}))
  const rules=[...draft.rules,...rows.filter(r=>!draft.rules.some(x=>x.id===r.id))]
  const move=(i,offset)=>{const sorted=[...rules];sorted.splice(i+offset,0,...sorted.splice(i,1));update({rules:sorted});setPage(Math.floor((i+offset)/16))}
  const editRule=(i,patch)=>update({rules:rules.map((r,j)=>i===j?{...r,...patch}:r)})
  const modes=[['always',t('常驻','Always')],['condition',t('条件','Keyword')],['demand',t('按需','On demand')],['off',t('关闭','Off')]]
  const reason={included:t('纳入','Included'),unavailable:t('来源关闭或为空','Empty or disabled'),excluded:t('单轮排除','Excluded once'),budget:t('超预算','Over budget'),condition:t('未命中','No match'),off:t('关闭','Off'),demand:t('待选入','Not requested')}
  const once=(id,mode)=>run(async()=>{await call('once',{id,mode,revision});await refresh()})
  const requestChoices=data.requests.map(({id,at},i)=>[id,`${i+1} · ${new Date(at).toLocaleTimeString(t('zh-CN','en-US'))}`])
  function review(p,decision) {
    return run(async()=>{
      const r=await call('review',{id:p.id,decision,revision,confirm:true})
      const text=r.status==='dismissed'?t('已移出待审，不影响台账。','Dismissed; ledger unchanged.'):
        r.status==='pending-ledger-authorization'?t('尚未生效，请在原对话确认：','Not active. Confirm in the original chat: ')+`/ledger principles approve ${r.id}`:
          t('台账已登记，修改或撤回请到台账看板：','Recorded. Edit or withdraw on the ledger board: ')+r.id
      setReceipt(text+(r.reconcile?t(' 请核对提交记录。',' Verify receipt.') :''));await refresh()
    })
  }
  const budgetNames={total:t('总计','Total'),history:t('历史','History'),tools:t('工具','Tools'),output:t('输出','Output'),knowledge:t('资料','References')}
  return h('div',{className:'dshws-next-studio wsx-stack wsx-knowledge','aria-busy':busy},
    h('header',{className:'dshws-next-head'},
      h('span',{className:'dshws-card-icon','aria-hidden':true},h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinejoin:'round'},
        h('path',{d:'M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4q-6-1-10 2v15'}))),
      h('div',{className:'dshws-card-body'},h('h2',null,t('上下文与知识','Context and knowledge')),note(t('为自定义内容分配预算，选择资料来源和读取顺序。','Allocate space for custom content and order the sources to read.'))),
      btn(dirty?t('放弃草稿并刷新','Discard edits and reload'):t('刷新','Refresh'),()=>run(refresh)),status),
    h('section',{className:'wsx-panel'},
    row(h('label',{className:'wsx-row'},h('input',{type:'checkbox',checked:draft.enabled,disabled:busy,onChange:e=>update({enabled:e.target.checked})}),t('启用来源调度与请求对比','Enable scheduling and request comparison'))),
    !data.available&&note(t('上下文引擎未加载，请检查插件状态。','Context engine unavailable; check plugin status.')),
    h('h3',null,t('自定义块预算 · 估算 Token','Custom block budget · estimated tokens')),
    h('div',{className:'wsx-budget'},Object.entries(budgetNames).map(([name,label])=>h('div',{key:name},input(label,draft.budget[name],v=>update({budget:{...draft.budget,[name]:Number(v)}}),{type:'number',min:0,max:10000000})))),
    note(t('总计 0 不限制自定义块。其余四项是预留值，不裁剪官方消息；资料为 0 时不自动检索。','Zero total means no custom block limit. Reserves never trim host messages. Zero reference budget disables automatic lookup.'))),
    h('section',{className:'wsx-panel'},
    row(h('h3',null,t('来源顺序','Source priority')),view&&h('span',{role:'status'},`${view.customTokens} / ${view.customLimit??'∞'} · ${budgetNames.knowledge} ${view.knowledgeTokens}`)),
    !rules.length&&note(t('在原上下文设置添加空间或对话自定义块后刷新。','Add custom blocks in the original context settings, then refresh.')),
    ...rules.slice(page*16,page*16+16).map((r,j)=>{
      const i=j+page*16, rowData=view?.rows.find(x=>x.id===r.id), has=rows.some(x=>x.id===r.id)
      return h('div',{key:r.id,className:'wsx-row wsx-knowledge-source'},
        h('div',{className:'wsx-knowledge-fill'},h('strong',null,`${i+1}. ${data.view.rows.find(x=>x.id===r.id)?.title||r.id}`),rowData&&note(`${rowData.title?r.id+' · ':''}${rowData.tokens} · ${reason[rowData.reason]}`)),
        select(t('方式','Mode'),r.mode,modes,mode=>editRule(i,{mode})),
        r.mode==='condition'&&input(t('关键词','Keyword'),r.keyword,keyword=>editRule(i,{keyword}),{maxLength:64}),
        btn(t('上移','Up'),()=>move(i,-1),!i),btn(t('下移','Down'),()=>move(i,1),i===rules.length-1),
        has && sessionId && data.config.enabled && r.mode!=='off' && btn(data.once[r.id]?t('撤销单轮','Undo once'):r.mode==='always'?t('下轮排除','Skip once'):t('下轮选入','Include once'),()=>once(r.id,data.once[r.id]?'clear':r.mode==='always'?'exclude':'include'),dirty),
        !has&&btn(t('移除失效规则','Remove stale rule'),()=>{update({rules:rules.filter(x=>x.id!==r.id)});setPage(0)}))
    }),
    rules.length>16&&row(btn(t('上一页','Previous'),()=>setPage(page-1),!page),btn(t('下一页','Next'),()=>setPage(page+1),(page+1)*16>=rules.length)),
    data.relocated&&row(note(t('主目录已变更，检索已暂停。请检查绑定路径。','Project moved. Check reference paths before enabling retrieval.')),
      btn(t('确认在新目录重新绑定','Rebind in new directory'),()=>run(async()=>{await call('save',{config:draft,revision,rebind:true});await refresh()}),dirty)),
    group(t(`参考资料 · ${draft.references.length}`,`Reference bindings · ${draft.references.length}`),
      note(t('仅绑定可信的公开资料。主目录相对路径，用 / 分隔；支持 md、mdx、txt、rst 或单层子目录。关键词留空仅手查。','Bind public, trusted documents only. Use / relative to the project root. md, mdx, txt, rst or a single folder level. Blank keyword: manual only.')),
      ...draft.references.map((r,i)=>h('div',{key:i,className:'wsx-row'},input(t('路径','Path'),r.path,path=>editRef(i,{path}),{maxLength:260}),
        input(t('触发词','Trigger'),r.keyword,keyword=>editRef(i,{keyword}),{maxLength:64}),
        select(t('范围','Scope'),r.roleId,[['',t('本空间','Whole space')],...[...new Set([roleId,r.roleId].filter(Boolean))].map(v=>[v,v===roleId?t('当前角色','Current role'):v])],roleId=>editRef(i,{roleId})),
        btn(t('解绑','Unbind'),()=>update({references:draft.references.filter((_,j)=>j!==i)})))),
      btn(t('添加绑定','Add binding'),()=>update({references:[...draft.references,{path:'',keyword:'',roleId}]}),draft.references.length>=24))),
    row(input(t('模拟提问 / 查词','Simulate / look up'),query,v=>{setQuery(v);setResult(null);setView(null)},{maxLength:96}),
      btn(t('预估','Preview'),()=>run(async()=>{setView((await call('preview',{config:draft,query})).view)})),
      btn(t('检索已绑定资料','Search saved references'),()=>run(async()=>setResult(await call('search',{query}))),!query.trim()||!data.config.enabled),
      btn(t('保存到本空间','Save to space'),()=>run(async()=>{await call('save',{revision,config:draft});notify?.(t('已保存，下次组装生效','Saved for the next assembly'));await refresh()}),!dirty,true)),
    dirty&&note(t('未保存。空间块与预算影响本空间；对话块只影响当前对话。保存后可设置单轮选入或排除。','Unsaved. Space blocks and budget apply across the space; session blocks stay local. Save before scheduling one turn.')),
    result&&h('div',{role:'status'},!result.hits.length&&note(t('没有匹配行，检查范围或关键词。','No matches. Check scope or keyword.')),
      ...result.hits.map((x,i)=>h('p',{key:i},h('code',null,`${x.path}:${x.line} `),x.excerpt)),(result.limited||result.skipped.length>0)&&note(t('已达检索上限或部分文件不可读。','Some files were skipped or limits reached.'))),
    group(t('请求差异与回读','Request comparison and recall'),
      note(t('仅本进程最近 12 次请求的可见文本和工具定义估算，不代表账单。压缩请到官方设置 → 上下文压缩（compaction-basic）。','Last 12 in-process requests. Text and tool estimates only; not billed usage. Use Settings → Compaction (compaction-basic).')),
      data.requests.length<2?note(t('启用后，在同一对话发出两次请求并刷新。','Enable scheduling, make two requests in this session, then refresh.')):
        row(select(t('之前','Before'),a,requestChoices,v=>{setA(v);setDiff(null)}),select(t('之后','After'),b,requestChoices,v=>{setB(v);setDiff(null)}),btn(t('比较','Compare'),()=>run(async()=>setDiff(await call('compare',{before:a,after:b}))),a===b)),
      diff&&h('div',{role:'status'},...diff.groups.map(x=>h('p',{key:x.kind},`${x.kind} · ${x.before} → ${x.after} · ${t(({added:'新增',removed:'移除',changed:'变化',same:'相同'})[x.status],x.status)}`)),
        ...[diff.before,diff.after].map((v,i)=>v&&note((i?t('之后计划：','Plan after: '):t('之前计划：','Plan before: '))+v.rows.map(r=>`${r.id} ${reason[r.reason]}`).join(' / ')))),
      sessionId&&note(t('仅回读原对话中的用户正文，每次最多 50 个连续序号。','Original user messages only. Select up to 50 consecutive event numbers.')),
      sessionId&&row(input(t('起始序号','From seq'),from,setFrom,{type:'number',min:0}),input(t('结束序号','To seq'),to,setTo,{type:'number',min:0}),
        btn(t('回读用户消息','Recall user text'),()=>run(async()=>setEvents(await call('recall',{from:Number(from),to:Number(to)}))),!from||!to)),
      events&&h('pre',null,events.events.map(e=>`${e.seq}: ${e.text}`).join('\n')||t('区间内无用户正文','No user messages in range'))),
    group(t(`台账待审 · ${data.pending.length}`,`Ledger review · ${data.pending.length}`),
      !sessionId?note(t('请先打开一个对话。','Open a conversation first.')):h('div',{className:'wsx-stack'},
        note(t('经验确认后交给项目台账。长期纠正须在原对话再次批准；临时内容请用对话自定义块。','Experiences go to the project ledger after confirmation. Principles need a second approval. Use session blocks for temporary notes.')),
        ...data.pending.map(p=>h('div',{key:p.id},h('strong',null,p.title),h('p',null,p.text),note(p.source),
          p.submitted&&note(t('曾尝试提交，请核对台账后移出待审。','Submission attempted. Check the ledger before dismissing.')),
          confirm?.id===p.id?row(btn(confirm.decision==='approve'?t('确认交给台账','Confirm ledger handoff'):t('确认移出待审','Confirm dismissal'),()=>review(p,confirm.decision),dirty),btn(t('取消','Cancel'),()=>setConfirm(null))):row(
            !p.submitted&&btn(p.kind==='principle'?t('提交原则提议','Propose principle'):t('登记经验','Record experience'),()=>setConfirm({id:p.id,decision:'approve'}),dirty),
            btn(t('移出待审','Dismiss'),()=>setConfirm({id:p.id,decision:'reject'}),dirty)))),
        receipt&&h('p',{role:'status'},receipt),
        row(select(t('类别','Type'),item.kind,[['experience',t('项目经验','Experience')],['principle',t('长期纠正','Principle')]],kind=>setItem({...item,kind})),
          input(t('标题','Title'),item.title,title=>setItem({...item,title})),input(t('出处','Source'),item.source,source=>setItem({...item,source}))),
        input(t('建议内容','Suggestion'),item.text,text=>setItem({...item,text}),{maxLength:1200}),
        btn(t('送交人工审核','Submit for review'),()=>run(async()=>{await call('propose',{...item,revision});setItem(empty);await refresh()}),dirty||!item.title.trim()||!item.source.trim()||!item.text.trim()))))
}
