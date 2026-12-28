// One definition, two editing projections. No browser-side execution of flow data.
const flowErrors={
  '数据嵌套过深':'Data nesting exceeds the limit.', '检测到疑似凭据，已停止；请先脱敏':'Possible credentials detected. Remove them before continuing.',
  '仅支持 JSON':'Only JSON is supported.', '不接受原型属性或敏感字段':'Prototype properties and sensitive fields are not allowed.',
  '仅支持 JSON 值':'Use JSON values only.', '无效字段路径':'Invalid field path.',
  '表单最多 16 项，步骤 1–32 项':'Use up to 16 fields and 1–32 steps.', '字段标识重复、敏感或类型无效':'Duplicate or sensitive field key, or invalid type.',
  'required 应为布尔值':'required must be a boolean.', '请选择 1–50 个选项':'Choose 1–50 options.',
  '节点标识重复、敏感或操作不支持':'Duplicate or sensitive node ID, or unsupported operation.', '分支条件缺少 equals':'Branch condition requires equals.',
  'each 应为布尔值':'each must be a boolean.', '并行度应为 1–4，需开启遍历':'Enable iteration and choose concurrency from 1 to 4.',
  '检查点与模型步骤不支持自动循环':'Checkpoints and model steps do not support automatic loops.',
  '仅允许目录中列出的只读检索工具':'Only listed read-only search tools are allowed.', '必须指定 provider/model':'Specify provider/model.',
  '挑选字段需给出 fields 数组':'Provide a fields array to select fields.', '筛选需选 equals 或 contains 之一':'Filter requires either equals or contains.',
  'desc 应为布尔值':'desc must be a boolean.', '摘录起点和长度应为非负整数':'Start and length must be nonnegative integers.',
  '格式应为 json / lines / markdown':'Choose json, lines or markdown.', '输入不是有效 JSON':'Invalid JSON input.',
  '摘录需要数组或文本':'Slice requires an array or text.', '排序、筛选和去重需要数组（最多一万条）':'Sort, filter and deduplicate require an array of up to 10,000 items.',
  '未知操作':'Unknown operation.', '请在当前空间打开原对话后重试':'Reopen the original chat in this workspace and retry.',
  '检索需提供 1–10 条查询':'Provide 1–10 search queries.', 'maxResults 应为 1–10':'maxResults must be 1–10.',
  '工具未返回文本或 JSON':'Tool returned neither text nor JSON.', '模型输出超长':'Model output exceeds the limit.',
  '模型未正常结束或无文字输出':'Model stopped unexpectedly or returned no text.', '执行已取消或超时':'Execution canceled or timed out.',
  '遍历需要数组：工具最多 8 项，其他最多 100 项':'Iteration requires an array: up to 8 items for tools or 100 otherwise.',
  '版本已变化，请重新加载并比较后重试':'Version changed. Reload and compare before retrying.',
  '宿主操作失败，请检查依赖、权限与存储后重试':'Host operation failed. Check dependencies, permissions and storage.',
  '记录标识无效':'Invalid record ID.', '空间目录不存在':'Workspace folder not found.', '拒绝链接或异常目录':'Link or invalid directory rejected.',
  '拒绝链接或异常文件':'Link or invalid file rejected.', '找不到该流程或技能':'Flow or skill not found.', '版本不存在':'Version not found.',
  '类型需为 flow / skill':'Use flow or skill.', '技能字段不支持':'Unsupported skill field.', '类型不一致或已归档':'Type mismatch or archived item.',
  '请另存 AI 草稿，在面板比较后启用':'Save a separate AI draft. Compare in the panel before enabling.',
  '请在当前对话的工坊里圈选；AI 可直接提供已选片段':'Select excerpts in the current chat’s workshop. AI can provide selected excerpts directly.',
  '当前宿主不支持读取对话，请粘贴已脱敏片段':'This host does not support reading chats. Paste redacted excerpts.',
  '请选择 1–16 段成功经验':'Choose 1–16 verified excerpts.', '类型应为 skill / flow':'Use skill or flow.', '该流程已停用':'Flow disabled.',
  '记录不存在或不属于当前对话':'Record missing or belongs to another chat.', '此节点等待用户在面板检查后确认':'Review and confirm this node in the panel.',
  '会话标识无效':'Invalid chat ID.', '空间增强未启用':'Studio is disabled.', '操作已取消':'Operation canceled.',
  '请用户手动确认版本切换或启停':'Manually confirm version or status changes.', '状态无效':'Invalid status.', '请先解除归档':'Unarchive first.',
  '仅能运行启用中的流程':'Only enabled flows can run.', '运行标识无效':'Invalid run ID.', '该节点尚无结果':'No results for this node yet.',
  '偏移超出范围':'Offset out of range.', '运行仍在进行，超时 3 分钟后可手动标记中断':'Run still active. Mark it interrupted after 3 minutes.',
  '上次未正常结束；重试前请检查原请求是否完成':'Previous run interrupted. Check whether the original request completed before retrying.',
  '运行状态不匹配，请刷新':'Run state changed. Refresh.', '尝试过多，请新建运行':'Too many attempts. Start a new run.',
  '未知动作，请先调用 describe':'Unknown action. Call describe first.',
}
export function flowText(value) {
  if(typeof value!=='string')return value
  if(Object.hasOwn(flowErrors,value))return flowErrors[value]
  return value.replace(/^请填写有效文字（最多 (\d+) 字符）$/,'Enter valid text (up to $1 characters).')
    .replace(/^参数仅支持 (.+)$/,'Supported parameters: $1').replace(/^数据超过 ([\d.]+) KiB，请分批处理$/,'Data exceeds $1 KiB. Process in batches.')
    .replace(/^找不到字段 (.+)$/,'Field not found: $1').replace(/^(.+) 为必填项$/,'$1 is required.').replace(/^(.+) 选项无效$/,'Invalid option for $1.')
    .replace(/^(.+) 类型应为 (\w+)$/,'$1 must have type $2.').replace(/^引用不存在或不是前序节点：(.+)$/,'Missing or forward reference: $1')
    .replace(/^需要 (\w+)$/,'Required: $1').replace(/^([\w.-]+) 在当前对话未加载或不可用$/,'$1 is not loaded or available in this chat.')
    .replace(/^([\w.-]+) 被空间或对话禁用，或门控不可用$/,'$1 is disabled for the workspace or chat, or policy checks are unavailable.')
    .replace(/^([\w.-]+) 未成功，请检查审批、参数或连接$/,'$1 failed. Check approvals, arguments or connectivity.')
    .replace(/^模型不在当前空间允许范围：(.+)$/,'Model not allowed in this workspace: $1')
    .replace(/^模型不可用或标识不一致：(.+)$/,'Model unavailable or ID mismatch: $1')
}
const format = x => JSON.stringify(x,null,2)
const update = (rows,i,patch) => rows.map((r,j)=>i===j?{...r,...patch}:r)
const omit = (rows,i) => rows.filter((_,j)=>j!==i)
const nodeDefaults = {value:{}, search:{}, tool:{name:'web_search'}, pick:{fields:['title','url']}, unique:{by:'url'},
  sort:{by:'title',desc:false},filter:{by:'title',contains:''},slice:{start:0,limit:5},format:{as:'markdown'},parse:{},pause:{prompt:''},model:{model:'',prompt:''}}
const operationNames = {value:'取值',search:'联网检索',tool:'检索工具',pick:'选择字段',unique:'去重',sort:'排序',filter:'筛选',slice:'摘录',format:'格式化',parse:'解析 JSON',pause:'人工检查',model:'模型判断'}
const node = (id,op,from='',params=nodeDefaults[op]) => ({id,op,from,params})
function sample(t) {
  return {name:t('整理出处','Collect references'),description:t('从样例去重、摘录并列出出处。','Deduplicate and list a selection of sample references.'),
    fields:[{key:'rows',type:'json',label:t('来源列表','Sources'),required:true,default:[{title:'A',url:'https://example.org/a'},{title:'A',url:'https://example.org/a'},{title:'B',url:'https://example.org/b'}]}],
    nodes:[node('distinct','unique','input.rows'),node('choose','pick'),node('first','slice'),node('report','format')]}
}
const encode = data => !data.nodes ? data : {...data,
  fields:data.fields.map(f=>({...f,initial:format(f.default) ?? '', choices:f.options?.join('\n') || ''})),
  nodes:data.nodes.map(n=>({...n,settings:format(n.params || {}),condition:format(n.when) || ''}))}
function decode(data) {
  if (!data.nodes) return data
  const fields = data.fields.map(({initial,choices,default:_,options:__,...f})=>({ ...f,
    ...(initial.trim()?{default:JSON.parse(initial)}:{}),...(f.type==='select'?{options:choices.split('\n').filter(Boolean)}:{}) }))
  const nodes = data.nodes.map(({condition,settings,when,parallel, ...n})=>({...n,params:JSON.parse(settings || '{}'),
    ...(condition.trim()?{when:JSON.parse(condition)}:{}),...(n.each?{parallel:parallel || 1}:{})}))
  return { ...data, fields, nodes }
}
function formValues(data,values) {
  const result = {}
  for (const f of data.fields) {
    if (!Object.hasOwn(values,f.key)) continue
    const s = values[f.key]
    result[f.key] = s === '' ? null : f.type === 'json' ? JSON.parse(s) : f.type==='boolean' ? s==='true' : f.type==='number' ? Number(s) : s
  }
  return result
}
function graph(ui, nodes, change) {
  const {h,t,source,setSource,op,note} = ui
  const targets = ['input',...nodes.map(n=>n.id)]
  const connect = (src,dest) => {
    if (src >= 0 && src < dest) {change(dest-1,{from:targets[src]});setSource(-1)}
    else setSource(dest===source?-1:dest)
  }
  return h('div',{className:'wsx-stack'},note(t('拖动前序节点到后续节点，或依次点选两个节点。连线替换整个输入路径。','Drag an earlier node onto a later one, or select them in order. This replaces the entire input path.')),
    h('div',{className:'wsf-map'},h('svg',{width:72,height:targets.length*44-8,'aria-hidden':true},nodes.map((n,i)=>{
      const src = n.from ? targets.indexOf(n.from.split('.')[0]) : i
      if (src<0 || src>i) return null
      const y=18+44*src, z=18+44*(i+1), x=58-Math.min(7,i-src)*7
      return h('path',{key:i,d:`M72 ${y} H${x} V${z} H70 m-5 -4 l5 4 -5 4`,stroke:'currentColor',strokeWidth:1.5,fill:'none'})
    })),targets.map((key,i)=>h('button',{key:i,type:'button',draggable:true,'aria-pressed':source===i,title:i?`${key} ← ${nodes[i-1].from || targets[i-1]}`:undefined,
      onClick:()=>connect(source,i),onDragStart:e=>{setSource(i);e.dataTransfer.setData('application/x-wsf-node',String(i))},
      onDragOver:e=>e.preventDefault(),onDrop:e=>{e.preventDefault();const src=e.dataTransfer.getData('application/x-wsf-node');if(src!=='') connect(Number(src),i)}},
      i ? `${i}. ${key} · ${op(nodes[i-1].op)}  ←  ${nodes[i-1].from || targets[i-1]}` : t('表单输入','Form input')))))
}
function editor(ui,data,patch) {
  const {h,t,btn,row,stack,note,input,select,area,check,op,db,graphMode,toggleGraph}=ui
  const {nodes,fields}=data
  const field = (i,p)=>patch({fields:update(fields,i,p)})
  const change = (i,p)=>patch({nodes:update(nodes,i,p)})
  const move = (i,j)=>{const copy=[...nodes]; copy.splice(j,0,...copy.splice(i,1)); patch({nodes:copy})}
  return h('section',{className:'wsx-panel'},
    h('details',null,h('summary',null,t('表单字段','Form fields'),` (${fields.length})`),stack(
      fields.map((f,i)=>h('div',{key:i,className:'wsx-stack wsf-step'},row(
        input(t('标识','Key'),f.key,key=>field(i,{key})),input(t('标签','Label'),f.label,label=>field(i,{label})),
        select(t('类型','Type'),f.type,['text','json','number','select','boolean'],type=>field(i,{type,initial:''})),
        check(t('必填','Required'),f.required,required=>field(i,{required})),btn(t('移除字段','Remove field'),()=>patch({fields:omit(fields,i)}))),
        f.type==='select'&&area(t('选项，每行一个','One option per line'),f.choices,choices=>field(i,{choices})),
        input(t('默认值（JSON，文本请加双引号）','Default JSON (quote strings)'),f.initial,initial=>field(i,{initial})))),
      btn(t('添加字段','Add field'),()=>patch({fields:[...fields,{key:`field${fields.length+1}`,label:'',type:'text',initial:'',choices:''}]}),{disabled:fields.length>=16}))),
    row(h('h3',{className:'wsf-grow'},t('步骤','Steps'),` (${nodes.length})`),btn(t('节点连线','Node map'),toggleGraph,{'aria-pressed':graphMode,className:'wsx-choice'}),
      btn(t('添加步骤','Add step'),()=>patch({nodes:[...nodes,{...node(`step${nodes.length+1}`,'value'),settings:'{}',condition:''}]}),{disabled:nodes.length>=32})),
    graphMode&&graph(ui,nodes,change),
    note(t('输入留空取上一步。可填 input.字段 或 前序节点.字段；展开参数配置条件和遍历。','Blank input uses the previous result. Enter input.field or node.field. Expand settings for conditions or loops.')),
    nodes.map((n,i)=>h('div',{key:i,className:'wsf-step'},row(h('strong',null,`${i+1}`),
      input(t('节点','Node'),n.id,id=>change(i,{id})),select(t('动作','Operation'),n.op,Object.keys(operationNames).map(k=>[k,op(k)]),
        k=>change(i,{op:k,settings:format(nodeDefaults[k]),each:false})),
      input(t('输入路径','Input path'),n.from,from=>change(i,{from}),{placeholder:i?nodes[i-1].id:'input'}),
      btn('↑',()=>move(i,i-1),{disabled:i===0,'aria-label':t('上移','Move up')+n.id}),btn('↓',()=>move(i,i+1),{disabled:i===nodes.length-1,'aria-label':t('下移','Move down')+n.id}),
      btn(t('移除','Remove'),()=>patch({nodes:omit(nodes,i)}),{disabled:nodes.length===1})),
      h('details',null,h('summary',null,t('参数 / 条件','Settings / condition'), n.each ? ` ×${n.parallel||1}`:'',n.condition?' · if':'',
        h('span',{className:'wsx-note'},' ',n.settings.replace(/\s+/g,' ').slice(0,90))),stack(
        n.op==='tool'&&select(t('选择工具，替换参数','Choose tool to replace parameters'),'', [['',t('选择…','Select…')],...db.tools.map(x=>[x.name,x.name+(x.available?'':` (${ui.explain(x.reason)})`)])],name=>name&&change(i,{settings:format({name})})),
        n.op==='model'&&note(t('单独确认发送至 provider/model，可能产生费用。','Sending to provider/model requires separate confirmation and may incur charges.')),
        area(t('参数 JSON','Parameters (JSON)'),n.settings,settings=>change(i,{settings}),4),
        input(t('条件 JSON，留空始终执行','Condition JSON, blank for always'),n.condition,condition=>change(i,{condition}),{placeholder:'{"path":"input.ok","equals":true}'}),
        !['pause','model'].includes(n.op)&&row(check(t('遍历输入数组','Map over array'),n.each,each=>change(i,{each})),n.each&&select(t('并行','Parallel'),String(n.parallel||1),['1','2','3','4'],x=>change(i,{parallel:Number(x)}))))))))
}

function result(ui,run,request) {
  const {h,t,row,stack,btn,note,area,answer,setAnswer,page,setPage,status}=ui
  if (!run) return null
  const review = ['review','model'].includes(run.reason)
  const load=(node,offset=0)=>request('read',{id:run.id,node,offset},r=>setPage({...r,node}))
  const follow=(action,extra={})=>request(action,{id:run.id,revision:run.revision,...extra})
  return stack(row(h('h3',null,run.name,` · ${status(run.status)} (${run.cursor}/${run.total})`),btn(t('查看原输入','Read inputs'),()=>load('input'))),
    run.error&&h('div',{role:'alert',className:'wsx-error'},ui.explain(run.error)),
    run.output!==undefined&&h('pre',null,format(run.output)),
    run.status==='paused'&&stack(h('strong',null,t('下一步：','Next: '),run.next.id,' · ',ui.op(run.next.op)),
      review&&h('div',{className:'wsf-review wsx-stack'},run.reason==='model'&&h('strong',null,t('发送给模型，可能产生费用：','Send to model (may incur charges): '),run.next.params.model),
        h('p',null,run.next.params?.prompt),h('pre',null,format(run.review)),
        run.reason==='review'&&area(t('补充文字，留空沿用原值','Replacement text, blank to keep original'),answer,setAnswer)),
      row(...[false,true].map(step=>btn((review?t('确认并','Confirm & '):'')+(step?t('走一步','Step'):t('继续','Resume')),
        ()=>follow('resume',{confirm:review,step,...(answer&&run.reason==='review'?{answer}:{})}),{key:String(step)})))),
    run.status==='failed'&&btn(t('从失败步骤重试','Retry failed step'),()=>follow('retry')),
    run.status==='running'&&row(btn(t('更新进度','Refresh progress'),()=>request('inspect',{id:run.id})),btn(t('超时 3 分钟后标记中断','Mark interrupted after 3 minutes'),()=>follow('recover'))),
    note(t('按节点查看输入、输出和耗时。失败重试会重新执行该节点。','Inspect inputs, outputs and timing. Retry repeats the whole failed node.')),
    run.trace.map((x,i)=>h('details',{key:run.id+i},h('summary',null,x.id,' · ',ui.op(x.op),` · ${x.ms} ms `,x.skipped?t('跳过','Skipped'):ui.explain(x.error)),
      h('pre',null,format(x.error?{...x,error:ui.explain(x.error)}:x)),!x.error&&btn(t('分页回读结果','Read result pages'),()=>load(x.id)))),
    page&&stack(row(h('strong',null,`${page.node} · ${page.offset+1}–${page.offset+page.text.length} / ${page.total}`),
      btn(t('上一页','Previous'),()=>load(page.node,Math.max(page.offset-8192,0)),{disabled:!page.offset}),
      btn(t('下一页','Next'),()=>load(page.node,page.offset+8192),{disabled:page.offset+8192>=page.total})),h('pre',null,page.text)))
}

function Workshop({React,h,api,sessionId,lang,notify}) {
  const t=(zh,en)=>lang==='en'?en:zh, use=React.useState
  const [db,setDb]=use(null),[busy,setBusy]=use(''),[error,setError]=use(''),[notice,setNotice]=use('')
  const [data,setData]=use(()=>encode(sample(t))),[item,setItem]=use(null),[values,setValues]=use({}),[dirty,setDirty]=use(false)
  const [graphMode,setGraph]=use(false),[source,setSource]=use(-1),[version,setVersion]=use(1),[diff,setDiff]=use(null)
  const [run,setRun]=use(null),[page,setPage]=use(null),[answer,setAnswer]=use(''),[preview,setPreview]=use(null)
  const [messages,setMessages]=use([]),[selected,setSelected]=use([]),[fragments,setFragments]=use(''),[title,setTitle]=use('')
  const [pending,setPending]=use(null),[advanced,setAdvanced]=use('')
  const attention=React.useRef(null),outcome=React.useRef(null)
  React.useEffect(()=>{
    if (pending || error) attention.current?.focus()
    else if (run) outcome.current?.scrollIntoView({block:'nearest'})
  },[pending,error,run])
  const status=s=>lang==='en'?s:({enabled:'已启用',disabled:'已停用',draft:'草稿',archived:'已归档',done:'完成',failed:'失败',running:'运行中',paused:'已暂停'})[s]
  const row=(...children)=>h('div',{className:'wsx-row'},...children), stack=(...children)=>h('div',{className:'wsx-stack'},...children)
  const note=(...children)=>h('p',{className:'wsx-note'},...children)
  const btn=(label,onClick,more={})=>h('button',{type:'button',onClick:()=>onClick(),...more,disabled:!!busy||!!more.disabled},label)
  const label=(name,child)=>h('label',{className:'wsf-label'},name,child)
  const input=(name,value,fn,extra={})=>label(name,h('input',{value:value??'',onChange:e=>fn(e.target.value),...extra}))
  const area=(name,value,fn,rows=3)=>label(name,h('textarea',{value:value??'',rows,onChange:e=>fn(e.target.value)}))
  const select=(name,value,options,fn)=>label(name,h('select',{value,onChange:e=>fn(e.target.value)},options.map(x=>{
    const [key,txt]=Array.isArray(x)?x:[x,x];return h('option',{value:key,key},txt)
  })))
  const check=(name,checked,fn)=>h('label',null,h('input',{type:'checkbox',checked:!!checked,onChange:e=>fn(e.target.checked)}),' ',name)
  const ui={h,t,db,row,stack,note,btn,input,area,select,check,source,setSource,graphMode,toggleGraph:()=>setGraph(!graphMode),
    op:k=>t(operationNames[k],k),explain:value=>lang==='en'?flowText(value):value,answer,setAnswer,page,setPage,status}
  const call=(action,args={})=>api({action,...args,...(sessionId?{sessionId}:{})})
  const resetRun=()=>{setRun(null);setAnswer('');setPage(null);setPreview(null)}
  const load=(d,it=null,modified=false)=>{
    setData(encode(d));setItem(it);setVersion(Math.max(1,(it?.version??1)-1));setDiff(null);setDirty(modified)
    setSource(-1);setAdvanced('');setValues({});resetRun()
  }
  const patch=p=>{setData({...data,...p});setDirty(true);setSource(-1);setAdvanced('');setPreview(null)}
  const safe=fn=>{try {setError('');fn()} catch(e) {setError(e instanceof SyntaxError?t('请检查 JSON 格式。','Check the JSON syntax.'):e.message)}}
  const ask=(message,fn)=>setPending({message,fn})
  const replace=fn=>dirty||advanced?ask(t('放弃当前未保存的修改？','Discard unsaved changes?'),fn):fn()
  async function request(action,args={},done) {
    if (busy) return
    setBusy(action);setError('');setNotice('')
    try {
      const r=await call(action,args)
      if (r.ok===false) throw Error(r.error)
      if (action==='list') setDb(r)
      if (r.run) {setRun(r.run);setPage(null);setAnswer('')}
      if (['save','rollback','status'].includes(action)) {
        const fresh=await call('get',{id:r.item.id});load(fresh.data,fresh.item)
        notify?.(t('已保存到本空间','Saved to this space'))
      }
      done?.(r)
      if (r.run || ['save','rollback','status'].includes(action)) setDb(await call('list'))
      setNotice(r.run?status(r.run.status):t('已更新','Updated'))
    } catch(e) {setError(e.message)} finally {setBusy('')}
  }
  React.useEffect(()=>{request('list')},[])
  const save=()=>safe(()=>{
    if (advanced) throw Error(t('请先应用或关闭高级编辑。','Apply or close advanced editing first.'))
    const payload={kind:data.nodes?'flow':'skill',revision:db.revision,data:decode(data),...(item?{id:item.id,version:item.version}:{})}
    request('save',payload)
  })
  const execute=(action,step=false)=>safe(()=>{
    if (advanced) throw Error(t('请先应用或关闭高级编辑。','Apply or close advanced editing first.'))
    const flow=decode(data), inputs=formValues(flow,values)
    request(action,{...(action==='run'?{id:item.id,version:item.version}:{data:flow}),inputs,step},r=>setPreview(r.nodes?r:null))
  })
  const extract=kind=>replace(()=>{
    const parts=[...messages.filter(m=>selected.includes(m.seq)).map(m=>m.text),...fragments.split(/\n\s*\n/).map(s=>s.trim()).filter(Boolean)]
    request('extract',{kind,name:title,fragments:parts,source:selected.length?`session:${sessionId} #${selected.join(',')}`:'manual'},r=>{
      // Extraction seeds these fields. Never translate saved data, titles, or excerpts.
      const draft={...r.draft}
      if(lang==='en') {
        if(draft.description==='根据所选片段整理；请逐步校对检查点。')draft.description='Based on selected excerpts. Review each checkpoint.'
        if(draft.description==='从所选片段整理，未自动启用')draft.description='Based on selected excerpts. Not enabled automatically.'
        if(kind==='flow')draft.fields=draft.fields.map(f=>f.key==='material'&&f.label==='材料'?{...f,label:'Material'}:f)
      }
      load(draft,null,true)
    })
  })
  const changeStatus=s=>ask(`${item.name} → ${status(s)}?`,()=>request('status',{id:item.id,status:s,revision:db.revision}))
  const locked=!!busy || !!pending
  return h('div',{className:'dshws-next-studio wsx-stack wsf','aria-busy':!!busy,onKeyDown:e=>{
    if ((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s') {e.preventDefault();if (!locked && db && item?.status!=='archived') save()}
    if (e.key==='Escape') setPending(null)
  }},
  h('header',{className:'dshws-next-head'},
    h('span',{className:'dshws-card-icon','aria-hidden':true},h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinejoin:'round'},
      h('rect',{x:2,y:3,width:7,height:6,rx:1.5}),h('rect',{x:15,y:15,width:7,height:6,rx:1.5}),h('polyline',{points:'5.5,9 5.5,18 14,18'}),h('polyline',{points:'10,14 14,18 10,22'}))),
    h('div',{className:'dshws-card-body'},h('h2',null,t('流程与技能','Flows & skills')),note(t('编排步骤并试跑，或将对话片段整理成文字技能。','Connect and test steps, or turn conversation excerpts into a written skill.'))),
    h('span',{role:'status'},busy?t('处理中…','Working…'):notice),
    btn(t('刷新列表','Refresh list'),()=>request('list'))),
  error&&h('div',{role:'alert',className:'wsx-error',ref:attention,tabIndex:-1},ui.explain(error)),
  pending&&h('div',{className:'wsf-review',ref:attention,tabIndex:-1},row(pending.message,btn(t('确认','Confirm'),()=>{setPending(null);pending.fn()}),btn(t('取消','Cancel'),()=>setPending(null)))),
  db&&h('fieldset',{disabled:locked,className:'wsx-stack','aria-label':t('本空间','This space')},
    h('section',{className:'wsx-panel'},
    row(select(t('已保存的流程和技能','Saved flows and skills'),item?.id||'', [['',t('未保存','Not saved')],...db.items.map(x=>[x.id,`${x.name} · v${x.version} · ${status(x.status)}`])],
      id=>id&&replace(()=>request('get',{id},r=>load(r.data,r.item)))),
      btn(t('新建流程','New flow'),()=>replace(()=>load({name:'',description:'',fields:[],nodes:[node('first','value')]}))),
      btn(t('载入示例','Load example'),()=>replace(()=>load(sample(t)))),btn(t('新建技能','New skill'),()=>replace(()=>load({name:'',description:'',steps:'',example:''})))),
    h('details',null,h('summary',null,t('从成功对话圈选步骤','Extract steps from a successful conversation')),stack(
      note(t('只选择已经验证的片段。模型可按你的描述调用 save 另存草稿；此处在本地整理，不调用模型。','Choose verified excerpts only. An agent can use save to draft from a description. This extraction is local.')),
      row(input(t('草稿名','Draft name'),title,setTitle),btn(t('读取当前对话','Read current conversation'),()=>request('messages',{},r=>{setSelected([]);setMessages(r.messages);if(!r.messages.length)setError(t('没有可选消息，请粘贴片段。','No messages available. Paste excerpts instead.'))}),{disabled:!sessionId})),
      messages.map(m=>h('div',{key:m.seq},check(`#${m.seq} ${m.role}: ${m.text}${m.truncated?'…':''}`,selected.includes(m.seq),yes=>setSelected(yes?[...selected,m.seq]:selected.filter(x=>x!==m.seq))))),
      area(t('或粘贴脱敏片段，空行分隔','Or paste redacted excerpts, separated by blank lines'),fragments,setFragments),
      row(btn(t('提炼技能','Draft skill'),()=>extract('skill')),btn(t('生成检查流程','Draft review flow'),()=>extract('flow'))))),
    row(input(t('名称 *','Name *'),data.name,name=>patch({name})),input(t('说明','Description'),data.description,description=>patch({description})))),
    data.nodes?editor(ui,data,patch):stack(area(t('操作步骤 *','Instructions *'),data.steps,steps=>patch({steps}),7),
      area(t('示例','Example'),data.example,example=>patch({example})),note(data.source || '',t(' 文字技能仅供手动或 AI 查阅，不自动注入。',' Text skills are reference material only, never injected.'))),
    !!advanced&&stack(area(t('完整定义（无脚本执行）','Definition (no script execution)'),advanced,setAdvanced,12),row(
      btn(t('应用到编辑器','Apply to editor'),()=>safe(()=>{const parsed=JSON.parse(advanced);request('preview',{data:parsed,definitionOnly:true},()=>load(parsed,item,true))})),btn(t('取消 JSON 编辑','Cancel JSON edit'),()=>setAdvanced('')))),
    row(btn(item?t('保存新版本','Save version'):data.nodes?t('保存并启用','Save and enable'):t('保存草稿','Save draft'),save,{className:'wsx-primary',title:'Ctrl+S',disabled:item?.status==='archived'}),
      data.nodes&&!advanced&&btn(t('高级 JSON','Advanced JSON'),()=>safe(()=>setAdvanced(format(decode(data))))),
      dirty&&note(t('有未保存的修改','Unsaved changes')),item&&note(`v${item.version} · ${status(item.status)}`),
      item&&!dirty&&btn(item.status==='enabled'?t('停用','Disable'):t('启用','Enable'),()=>changeStatus(item.status==='enabled'?'disabled':'enabled')),
      item&&!dirty&&item.status!=='archived'&&btn(t('归档','Archive'),()=>changeStatus('archived'))),
    item&&item.version>1&&h('details',null,h('summary',null,t('比较与回退','Compare and restore')),stack(row(
      select(t('旧版','Earlier version'),version,Array.from({length:item.version-1},(_,i)=>[i+1,`v${i+1}`]),x=>{setVersion(Number(x));setDiff(null)}),
      btn(t('与当前版本比较','Compare to current'),()=>request('compare',{id:item.id,version},r=>setDiff(r.diff))),
      diff&&btn(t('恢复为新版本','Restore as new version'),()=>replace(()=>request('rollback',{id:item.id,version,revision:db.revision})),{disabled:item.status==='archived'})),diff&&h('pre',null,format(diff)))),
    data.nodes&&h('section',{className:'wsx-panel'},h('h3',null,t('输入与试跑','Inputs and trial')),note(t('试跑会真正执行并保留记录。禁止输入密钥；联网节点会提交查询。','Trials execute and retain records. Never enter credentials. Search nodes send queries online.')),
      data.fields.map((f,i)=>{
        let initial='';try {initial=f.type==='json'?f.initial:String(JSON.parse(f.initial)??'')} catch {}
        const value=Object.hasOwn(values,f.key)?values[f.key]:initial, set=x=>{setValues({...values,[f.key]:x});setPreview(null)}
        const name=f.label+(f.required?' *':'')
        return h('div',{key:i},f.type==='json'?area(name,value,set,4):['boolean','select'].includes(f.type)?select(name,value,['',...(f.type==='boolean'?['true','false']:f.choices.split('\n').filter(Boolean))],set):input(name,value,set,{type:f.type==='number'?'number':'text'}))
      }),row(btn(t('只校验','Validate'),()=>execute('preview')),btn(t('试走一步','Trial step'),()=>execute('trial',true)),btn(t('试跑全部','Trial run'),()=>execute('trial')),
        item?.status==='enabled'&&!dirty&&btn(t('运行已保存版','Run saved version'),()=>execute('run'))),
      preview&&note(t('校验通过。依赖：','Valid. Dependencies: '),preview.dependencies.join(', ') || t('仅本地','Local only'))),
    row(h('h3',null,t('本对话最近运行','Recent runs in this chat')),db.runs.length?select(t('检查记录','Inspect run'),run?.id||'',[['',t('选择记录','Choose run')],...db.runs.map(r=>[r.id,`${r.name} · ${status(r.status)} · ${new Date(r.updatedAt).toLocaleString(t('zh-CN','en-US'))}`])],id=>id&&request('inspect',{id})):note(t('试走一步后在此查看结果。','Try a step to inspect the result here.'))),
    run&&h('div',{ref:outcome},result(ui,run,request))))
}
export default function Panel(props) {
  return props.h(Workshop,{...props,key:JSON.stringify([props.spaceId,props.sessionId])})
}
