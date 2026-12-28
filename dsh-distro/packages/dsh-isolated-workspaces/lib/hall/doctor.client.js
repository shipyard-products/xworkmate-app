// The archive is evidence, not localized state. Only project known report fields;
// never run these translations over paths, workspace names or arbitrary JSON.
const facts = {
  '没有匹配的故障编号':'No matching fault ID','未找到未归档空间':'Active workspace not found','须指定故障编号':'Specify a fault ID',
  '未找到体检报告或故障':'Report or fault not found','报告不含指定空间':'The report does not include this workspace',
  '模型或 MCP 名称无效':'Invalid model or MCP name','请选择深检项目':'Select an active check',
  '空间未停止或管理器不支持独占唤醒':'Workspace is not stopped or the manager does not support an exclusive wake lease',
  '目标未运行，未授权唤醒':'Target is offline and wake was not authorized',
  '模型不在空间可用范围':'Model unavailable in this workspace','MCP 不在空间可用范围':'MCP unavailable in this workspace',
  '确认已过期或空间状态已变化，请重新核对':'Confirmation expired or workspace changed. Review again.',
  '此空间正在深检':'Active check already in progress','空间状态已变化':'Workspace status changed','未知操作':'Unknown operation',
  '非法的报告 ID':'Invalid report ID','未找到工作空间':'Workspace not found','诊断路径越界':'Diagnostic path out of bounds',
  '诊断路径不接受链接或特殊文件':'Links or special files are not allowed in diagnostic paths',
  '旧报告未记录检查覆盖率':'This older report did not record coverage','历史记录':'History','运行状态':'Runtime status',
  '管理器状态':'Manager status','管理器标记为空间崩溃':'Manager reports a workspace crash','空间进程':'Workspace process',
  '运行日志':'Runtime logs','进程归属':'Process ownership','未取得进程树与磁盘采样':'Process tree and disk samples unavailable',
  '硬件采样':'Resource sample','资源使用':'Resource use','未检查实时响应、实际装载与连接':'Live responses, loading and connections not checked',
  '无可用的本地诊断通道':'No local diagnostic channel available','诊断响应未包含匹配的空间与数据':'Diagnostic response missing matching workspace or data',
  '管理器 PID 与诊断进程不同':'Manager and diagnostic process IDs differ','运行态取证':'Runtime evidence',
  '实时装载与连接状态未知':'Live loading and connection status unknown','历史事件，不代表当前连接':'Historical event, not current connectivity',
  '配置核验未完成':'Configuration check incomplete','未取得审批事件':'Approval events unavailable','变更审批':'Change approvals',
  '页面渲染与重复控件':'Page rendering and duplicate controls','副本插件分组核验':'Plugin copy groups',
  '指定模型请求':'Selected model request','指定 MCP 探测':'Selected MCP probe','本次未启用':'Not enabled for this check',
  '个人角色库':'Personal roles','团队委托':'Team delegation','预设':'Presets','流程':'Flows','知识审核':'Knowledge review','项目台账':'Project ledger',
  '未找到记录':'No records found','默认角色不在本空间可见列表':'Default role is not visible in this workspace',
  '新对话':'New chats','角色模型':'Role model','知识检索':'Knowledge search','工作目录':'Working directory',
  '绑定目录存在':'Bound folder exists','绑定目录不存在或不可访问':'Bound folder missing or inaccessible',
  '包清单结构已核验':'Package manifest structure verified','包清单结构未通过或无法读取':'Invalid or unreadable package manifest',
  'YAML 配置结构已核验':'YAML structure verified','YAML 配置结构未通过或无法读取':'Invalid or unreadable YAML configuration',
  '空间启动':'Workspace startup','注册表的空间副本不可读':'Workspace copy of the registry is unreadable','配置读取':'Configuration access',
  '配置生效':'Effective configuration','未读取到生成器清单':'Generator manifest unavailable',
  '主 profile 指纹与上次生成时不同':'Main profile fingerprint changed since last generation','插件装载':'Plugin loading','隔离插件':'Isolated plugins',
  '包清单包含重复插件':'Duplicate plugins in package manifest','插件声明':'Plugin declarations','默认模型不在明确白名单':'Default model missing from explicit allowlist',
  '模型选择':'Model selection','技能加载':'Skill loading','主目录中以下共享 MCP 未连接':'These shared MCP servers are offline in the main catalog',
  '共享工具':'Shared tools','主目录未列出以下 MCP':'These MCP servers are not in the main catalog','本地凭据文件为空或不存在':'Local credentials file missing or empty',
  '隔离凭据':'Isolated credentials','端口避让已关闭':'Port conflict avoidance disabled','未分配区别于默认值的端口':'No port distinct from the default assigned',
  '与其他空间配置端口相同':'Configured port also used by another workspace','已分配端口':'Port assigned','插件端口':'Plugin ports',
  '隔离 MCP':'Isolated MCP','凭据文件锁':'Credential file lock','快照完整性':'Snapshot integrity','定时任务表不可读':'Schedule table unreadable','定时任务':'Scheduled tasks',
  '未取得运行态数据':'Runtime data unavailable','空间配置':'Workspace configuration','当前 Host 监听':'Host listeners','未列出':'Not listed',
  '当前 Host 持有配置端口（未归因到插件）':'Configured port held by this Host (not attributed to a plugin)',
  'Loader 启用条目':'Enabled loader entries','插件实例失败':'Plugin instance failed','未按同名匹配活跃插件实例（包名可不同）':'No active plugin with this name (package name may differ)',
  '工作空间模块挂载失败':'Failed to mount workspace module','工具注册':'Tool registration','当前全局可见工具':'Globally visible tools',
  '插件工具组权限':'Plugin tool permissions','插件工具组已明确关闭':'Plugin group explicitly disabled','插件工具已注册但未通过空间白名单':'Registered plugin tools excluded by the workspace allowlist',
  '明确允许的工具不在全局可见列表':'Explicitly allowed tool not globally visible','运行态技能':'Runtime skills','可见技能':'Visible skills',
  '已加载对话抽样':'Loaded session sample','电脑工具可见但未发现配套技能':'Computer tool visible without its required skill',
  '电脑工具可见但缺少技能读取入口':'Computer tool visible without a skill reader',
  '模型提供商':'Model providers','本地注册提供商':'Locally registered providers','默认模型提供商未在当前目录列出':'Default model provider missing from this catalog',
  '直连 MCP':'Direct MCP','共享目录代理':'Shared catalog proxy','MCP 不可用':'MCP unavailable','模型代理 TCP':'Model proxy TCP','主端桥接':'Main app bridge',
  '没有可分组的第三方插件':'No third-party plugins to group','清单及显式入口检查完成，未执行插件':'Manifest and explicit entry points checked; plugins not executed',
  '唤醒与恢复':'Wake and restore','未取得独占进程':'No exclusive process acquired','主动检测':'Active checks','未找到兼容的无头浏览器':'No compatible headless browser found',
  '页面加载错误':'Page load error','已恢复停止状态':'Returned to stopped state','空间正在工作、进程已变化或未能确认空闲；未确认停止':'Workspace busy, process changed or idle state unknown. Stop not confirmed.',
  '启动超时':'Startup timed out','意外退出':'Unexpected exit','提前退出':'Early exit','拒绝连接':'Connection refused',
}
const patterns = [
  [/^最近 stderr 中有 (\d+) 条诊断标记$/,'Diagnostic markers in recent stderr: $1'],[/^管理器中重复 (.+)$/,'Duplicate $1 in manager'],
  [/^诊断通道响应 (\d+) ms$/,'Diagnostic response: $1 ms'],[/^诊断请求未完成 · (\d+) ms$/,'Diagnostic request incomplete · $1 ms'],
  [/^最近一次记录 · (.+)$/,'Latest observation · $1'],[/^审批中心待处理 (\d+) 项$/,'Pending approvals: $1'],
  [/^(\d+) 条备用路由的目标格式不完整或不在白名单$/,'Invalid or unlisted fallback destinations: $1'],
  [/^(\d+) 项委托引用了未列出的前置任务$/,'Delegations with missing dependencies: $1'],[/^进行中 (\d+) · 阻塞 (\d+)$/,'In progress: $1 · Blocked: $2'],
  [/^(\d+) 个资料引用不在主目录内或路径不存在$/,'References outside the primary folder or missing: $1'],
  [/^配置副本与注册表有 (\d+) 个检查键不同$/,'Checked keys differing from the registry: $1'],[/^生成清单 v([\d.]+) · (\d+) 项不同$/,'Generated manifest v$1 · Differences: $2'],
  [/^空间模块目录未找到 (.+)$/,'Not found in workspace modules: $1'],[/^本地插件清单 (\d+) 项$/,'Local plugins: $1'],
  [/^(\d+) 项白名单插件不在主清单和空间模块目录$/,'Allowed plugins missing from both main manifest and workspace modules: $1'],
  [/^(\d+) 项未找到隔离副本清单$/,'Missing isolated copy manifests: $1'],[/^模型白名单 (\d+) 项$/,'Allowed models: $1'],
  [/^技能目录未找到 (\d+) 项$/,'Skills missing from the directory: $1'],[/^(.+) · (\d+)（配置值）$/,'$1 · $2 (configured)'],
  [/^(.+) 实际监听归属未核验$/,'$1 listener ownership not verified'],[/^(.*) 配置含端口或浏览器目录参数$/,'$1 configuration includes port or browser directory arguments'],
  [/^锁 (\d+) 秒未更新 · (\d+) B$/,'Lock unchanged for $1 seconds · $2 B'],[/^快照文件核验 (\d+\/\d+) · 未执行恢复$/,'Snapshot files verified: $1 · No restore performed'],
  [/^(\d+) 个启用任务 · 常驻开启$/,'Enabled tasks: $1 · Keep alive on'],[/^(\d+) 个启用任务 · 常驻关闭$/,'Enabled tasks: $1 · Keep alive off'],
  [/^PID (\d+) 的活动 TCP 监听$/,'Active TCP listeners for PID $1'],[/^共 (\d+) · 活跃 (\d+) · (.*)$/,'Total: $1 · Active: $2 · $3'],
  [/^(\d+) 项( · .*)?$/,'Items: $1$2'],[/^超出 32 项的 (\d+) 个插件未分组$/,'Ungrouped plugins beyond the first 32: $1'],
  [/^基线 · (\d+) 项 \/ (\d+) 条记录$/,'Baseline · $1 items / $2 records'],[/^排除 (.+) · (\d+) 项 \/ (\d+) 条记录$/,'Exclude $1 · $2 items / $3 records'],
  [/^唤醒 PID (\d+) · (\d+) ms$/,'Woke PID $1 · $2 ms'],[/^唤醒失败 · (\d+) ms$/,'Wake failed · $1 ms'],
  [/^(\w+) · 原进程未就绪或已变化$/,'$1 · Original process not ready or changed'],[/^(\w+) · 本次探测未完成$/,'$1 · Probe incomplete'],
  [/^独立页面 · (\d+) ms · 可见控件 (\d+) · 重复 ID (\d+)$/,'Independent page · $1 ms · Visible controls: $2 · Duplicate IDs: $3'],
  [/^(ready=\w+ · blank=\w+) · 阻止请求 (\d+)$/,'$1 · Blocked requests: $2'],
  [/^空间模式标记 已出现 · 空间切换入口 (\d+) 个$/,'Workspace marker present · Switchers: $1'],
  [/^空间模式标记 未出现 · 空间切换入口 (\d+) 个$/,'Workspace marker absent · Switchers: $1'],
  [/^未确认恢复停止状态 · (.*)$/,'Stop not confirmed · $1'],
]
function factText(text) {
  if(typeof text!=='string'||!/[\u3400-\u9fff]/.test(text))return text
  if(Object.hasOwn(facts,text))return facts[text]
  const item=/^(个人角色库|团队委托|预设|流程|知识审核|项目台账)(?:记录不符合当前结构或不可读| · (?:清单已解析|(\d+) 项))$/.exec(text)
  if(item)return facts[item[1]]+(item[2]?` · ${item[2]} items`:text.endsWith('清单已解析')?' · Manifest parsed':' · Invalid or unreadable record')
  for(const [pattern,translation] of patterns)if(pattern.test(text))return text.replace(pattern,translation)
  return text
}
const errorTokens=text=>typeof text==='string'?text.split(' · ').map(factText).join(' · '):text
export function doctorFact(f,lang) {
  if(lang!=='en')return f
  return {...f,title:factText(f.title),detail:factText(f.detail),impact:factText(f.impact),error:errorTokens(f.error)}
}

export default function DoctorPanel({React,h,api,lang,notify,spaceId}) {
  const t=(zh,en)=>lang==='en'?en:zh
  const scopeLabel=d=>lang==='en'&&!d.scopeSpaceId?d.scopeLabel?.replace(/^全部空间 \((\d+)\)$/,'All workspaces ($1)'):d.scopeLabel
  const [scope,scopeSet]=React.useState(spaceId||''), [history,historySet]=React.useState([]), [spaces,spacesSet]=React.useState([])
  const [report,show]=React.useState(null), [busy,work]=React.useState(false), [error,fail]=React.useState('')
  const [choice,choose]=React.useState({}), [grant,setGrant]=React.useState(null), [checked,select]=React.useState([])
  const [remove,setRemove]=React.useState(false), [query,querySet]=React.useState(''), [manual,manualSet]=React.useState('')
  const target=spaces.find(s=>s.id===scope), reports=report?.reports||[], all=reports.flatMap(r=>r.findings||[])
  const date=v=>v?new Date(v).toLocaleString(lang==='en'?'en':'zh-CN'):'—'
  const btn=(label,onClick,primary=false,disabled=false)=>h('button',{type:'button',className:'dshws-btn'+(primary?' dshws-btn-primary':''),onClick,disabled:!!(busy||disabled)},label)
  const row=(...children)=>h('div',{className:'dshws-next-actions'},...children)
  const hint=text=>h('p',{className:'dshws-next-muted'},text)
  const title=text=>h('h3',null,text)
  const section=(...children)=>h('section',{className:'dshws-next-section'},...children)
  const fold=(label,...children)=>h('details',null,h('summary',null,label),...children)
  const box=(label,value,onChange,disabled=false)=>h('label',null,h('input',{type:'checkbox',checked:!!value,onChange:e=>onChange(e.target.checked),disabled:!!(busy||disabled)}),' ',label)
  function display(doc) { show(doc);select([]);setGrant(null);setRemove(false);manualSet('') }
  async function run(fn) {
    fail('');work(true)
    try {await fn()} catch(e){fail(e.message||String(e))} finally {work(false)}
  }
  async function refresh(initial=false,filter=scope) {
    const result=await api({action:'list_reports',limit:200,...(filter?{spaceId:filter}:{})})
    historySet(result.reports||[]);spacesSet(result.spaces||[])
    if(initial) display(result.reports?.length?await api({action:'get_report',reportId:result.reports[0].reportId,...(filter?{spaceId:filter}:{})}):null)
  }
  React.useEffect(()=>{void run(()=>refresh(true))},[])
  const execute=args=>run(async()=>{setGrant(null);display(await api(args));await refresh()})
  const option=(k,v)=>{choose({...choice,[k]:v});setGrant(null)}
  const model=choice.model||'', mcp=choice.mcp||''
  function exportDoc(format,copy) {
    void run(async()=>{
      const {text}=await api({action:'export',format,reportId:report.reportId,faultIds:checked,spaceId:report.scopeSpaceId||undefined,...(lang==='en'?{lang}:{})})
      if(copy) {
        try {await navigator.clipboard.writeText(text);notify?.(t('已复制脱敏异常摘要','Copied redacted findings'),'ok')}
        catch {manualSet(text)}
        return
      }
      const a=document.createElement('a'), url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
      a.href=url;a.download='workspace-diagnostics.'+({markdown:'md',text:'txt',json:'json'})[format];a.click();setTimeout(()=>URL.revokeObjectURL(url),1500)
    })
  }
  function fact(source,index,r,selectable=false) {
    const f=doctorFact(source,lang)
    const id=f.faultId
    return h('div',{className:'dshws-next-row',key:id||index},h('div',{style:{minWidth:0,flex:1}},
      row(selectable&&id?box(id,checked.includes(id),v=>select(v?[...checked,id]:checked.filter(x=>x!==id))):null,
        selectable?h('strong',{className:f.severity==='error'?'dshws-next-error':''},`${r.spaceName} · ${f.severity==='error'?t('错误','Error'):t('关注','Warning')}`):null,
        h('strong',null,f.title)),
      f.detail?h('div',null,f.detail):null,f.error?h('code',null,f.error):null,
      hint([f.code,f.impact,f.file,f.key,f.occurredAt?t('发生 ','Occurred ')+date(f.occurredAt):f.observedAt?t('采集 ','Observed ')+date(f.observedAt):''].filter(Boolean).join(' · '))))
  }
  const findings=reports.flatMap(r=>(r.findings||[]).map(f=>({r,f}))).sort((a,b)=>Number(b.f.severity==='error')-Number(a.f.severity==='error'))
  const unknown=reports.reduce((n,r)=>n+(r.unchecked?.length||0),0)
  return h('div',{className:'dshws-next dshws-next-stack','aria-busy':busy},
    h('header',{className:'dshws-next-head'},h('span',{className:'dshws-card-icon','aria-hidden':true},h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round'},h('path',{d:'M2 12h5l3-9 4 18 3-9h5'}))),
      h('div',{className:'dshws-card-body'},h('h2',null,t('空间体检医生','Space doctor')),hint(t('按空间核对配置、运行和加载记录。只列事实，不修复。','Inspect configuration, runtime and loading records without repairs.')))),
    row(h('select',{'aria-label':t('体检范围','Scope'),value:scope,disabled:busy,onChange:e=>{const v=e.target.value;scopeSet(v);choose({});display(null);void run(()=>refresh(true,v))}},
      h('option',{value:''},t('全部未归档空间','All active spaces')),spaces.map(s=>h('option',{key:s.id,value:s.id},`${s.name} · ${s.state}`))),
      btn(t('开始体检','Run check'),()=>execute({action:'run',spaceId:scope||undefined}),true),
      history.length?h('select',{'aria-label':t('历史报告','History'),value:report?.reportId||'',disabled:busy,onChange:e=>{const id=e.target.value;void run(async()=>display(await api({action:'get_report',reportId:id,spaceId:scope||undefined}))) }},history.map(d=>h('option',{value:d.reportId,key:d.reportId},`${date(d.checkedAt)} · ${scopeLabel(d)||d.reportId}`))):null,
      btn(t('刷新记录','Refresh'),()=>run(()=>refresh(true)))),
    error?h('p',{role:'alert',className:'dshws-next-error'},t(error,factText(error))):null,
    busy?h('p',{role:'status'},t('正在读取并核验…','Checking…')):null,
    fold(t('主动深检 · 单个空间，逐项确认','Active checks · confirm one space at a time'),!target?hint(t('请先选择一个空间。','Select a space first.')):h('div',null,
      row(box(t('临时唤醒','Wake temporarily'),choice.wake,v=>option('wake',v),target.state!=='stopped'),box(t('隔离浏览器','Isolated browser'),choice.browser,v=>option('browser',v)),box(t('插件副本分组','Plugin copy groups'),choice.groups,v=>option('groups',v))),
      row(h('label',null,t('模型','Model'),h('input',{value:model,placeholder:'provider/model',list:'doctor-models',disabled:busy,onChange:e=>option('model',e.target.value)}),h('datalist',{id:'doctor-models'},(target.models||[]).map(v=>h('option',{key:v,value:v})))),
        h('label',null,'MCP',h('select',{disabled:busy,value:mcp,onChange:e=>option('mcp',e.target.value)},h('option',{value:''},t('不请求','Skip')),(target.servers||[]).map(v=>h('option',{key:v,value:v},v)))),
        btn(t('核对深检范围','Review scope'),()=>run(async()=>setGrant(await api({action:'preview',spaceId:scope,...choice}))),false,!Object.values(choice).some(Boolean))),
      grant?h('div',{className:'dshws-next-notice',role:'group'},title(grant.spaceName),
        grant.plan.wake?hint(t('启动现有配置及插件，可能触发定时任务。仅空闲且无人接管时恢复停止。','Starts existing plugins and may run schedules. Stops only if idle and still owned.')):null,
        grant.plan.groups?hint(t('临时副本逐组排除，比对清单、依赖和入口语法，不执行插件。','Compare manifests, dependencies and syntax on copies; no plugin execution.')):null,
        grant.plan.browser?hint(t('临时无头浏览器加载本地空间，检查空白、重复 ID 和加载错误。','Inspect a temporary browser for blank pages, duplicate IDs and load errors.')):null,
        grant.plan.model?hint(t('可能计费：发送“1”，请求最多 1 个输出 token · ','May incur charges: send “1”, request 1 output token · ')+grant.plan.model):null,
        grant.plan.mcp?hint(t('建立独立连接并列出工具，不执行工具 · ','Connect and list tools without executing · ')+grant.plan.mcp):null,
        row(btn(t('确认并开始深检','Confirm active checks'),()=>execute({action:'confirm',spaceId:scope,ticket:grant.ticket,confirm:true}),true),btn(t('取消','Cancel'),()=>setGrant(null)))):null)),
    !report?(!busy?hint(t('还没有报告。点击“开始体检”记录当前事实。','No reports yet. Run a check to capture facts.')):null):h(React.Fragment,null,
      section(title(t(`异常事实 ${all.length} · 未检测 ${unknown}`,`Findings ${all.length} · Unchecked ${unknown}`)),hint(`${scopeLabel(report)||''} · ${date(report.checkedAt)} · ${report.reportId}`),
        row(btn(t(`复制选中异常 (${checked.length})`,`Copy selection (${checked.length})`),()=>exportDoc('text',true),false,!checked.length),...['markdown','text','json'].map((f,i)=>btn((checked.length?t('选中 · ','Selected · '):t('导出 · ','Export · '))+['Markdown','TXT','JSON'][i],()=>exportDoc(f,false)))),
        hint(t('复制和导出仅含匿名空间序号、检查分类、状态、代码和随机故障编号。详细证据仅在本机查看。','Copy and export include only workspace numbers, categories, severity, codes and random fault references. Detailed evidence stays local.')),
        manual?h('textarea',{readOnly:true,value:manual,'aria-label':t('手动复制','Copy manually'),onFocus:e=>e.target.select()}):null,
        !findings.length?hint(t('已测范围内未记录异常。','No findings within the tested scope.')):findings.map(({r,f},i)=>fact(f,i,r,true))),
      section(fold(t(`未检测 (${unknown})`,`Unchecked (${unknown})`),reports.map(r=>h('div',{key:r.spaceId},title(r.spaceName),(r.unchecked||[]).map((f,i)=>fact(f,i,r))))),
        fold(t('完整检查明细','Check details'),reports.map(r=>h('div',{key:r.spaceId},title(`${r.spaceName} · ${r.runtimeState}`),(r.checks||[]).map((f,i)=>fact(f,i,r))))),
        fold(t('近期事实记录','Recent observations'),reports.map(r=>h('div',{key:r.spaceId},title(r.spaceName),r.events?.length?r.events.map((e,i)=>h('div',{key:i,className:'dshws-next-row'},Object.entries(e).map(([k,v])=>`${k}: ${k==='error'&&lang==='en'?errorTokens(v):v}`).join(' · '))):hint(t('未记录','No records'))))),
        row(btn(t('删除此报告','Delete this report'),()=>setRemove(true)),remove?btn(t('确认删除归档','Confirm deletion'),()=>run(async()=>{await api({action:'delete_report',reportId:report.reportId});display(null);await refresh(true)})):null,remove?btn(t('取消','Cancel'),()=>setRemove(false)):null))),
    row(h('input',{'aria-label':t('故障编号','Fault ID'),placeholder:t('输入故障编号 F-…','Fault ID F-…'),value:query,onChange:e=>querySet(e.target.value)}),btn(t('查找故障','Find fault'),()=>run(async()=>{const result=await api({action:'get_fault',faultId:query.trim(),spaceId:scope||undefined});display(await api({action:'get_report',reportId:result.reportId,spaceId:scope||undefined}));select([query.trim()])}),false,!query.trim())))
}
