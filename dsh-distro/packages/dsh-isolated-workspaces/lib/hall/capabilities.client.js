export default function Capabilities({React,h,api,lang,activeId,onChanged}) {
  const t=(zh,en)=>lang==='en'?en:zh
  const [sid,select]=React.useState(activeId||''), [data,set]=React.useState(null)
  const [busy,wait]=React.useState(true),[error,fail]=React.useState(''),[message,say]=React.useState('')
  const [settings,pick]=React.useState([]),[tools,allow]=React.useState([])
  const [removed,remove]=React.useState([])
  const [family,filter]=React.useState(''),[query,search]=React.useState('')
  const ticket=React.useRef(0)
  async function load(id,action='inspect',ids=[]) {
    const seq=++ticket.current
    fail('');say('');wait(true)
    try {
      if(action!=='inspect') {
        const result=await api({action,sessionId:id,ids,revision:data.revision})
        onChanged?.(result)
        if(ticket.current!==seq)return
        say(result.needsReload?t('已保存。请在空闲时重载空间，核对运行值。','Saved. Reload when idle to check live values.'):t('已保存。正在运行的对话可能要到下一步才更新。','Saved. Running sessions may update on their next step.'))
      }
      const next=await api({action:'inspect',sessionId:id})
      if(ticket.current===seq){set(next);pick([]);allow([]);remove([])}
    } catch(e) {if(ticket.current===seq){fail(e.message);set(null)}}
    finally {if(ticket.current===seq)wait(false)}
  }
  React.useEffect(()=>{void load(sid);return ()=>{ticket.current++}},[sid])
  function button(text,action,ids) {
    return h('button',{type:'button',className:'dshws-btn'+(ids?.length?' dshws-btn-primary':''),disabled:busy||!!ids&&(!data?.canWrite||!ids.length),onClick:()=>load(sid,action,ids)},text)
  }
  const box=(name,list,change)=>h('input',{type:'checkbox',disabled:busy||!data.canWrite,checked:list.includes(name),onChange:e=>change(e.target.checked?[...list,name]:list.filter(x=>x!==name))})
  const title=h('div',{className:'dshws-next-head'},h('h2',null,t('对话能力与设置对照','Session capabilities')),button(t('重新检查','Refresh')))
  const status=error?h('p',{role:'alert',className:'dshws-next-error'},error):h('div',{role:'status','aria-live':'polite'},busy?t('正在读取空间状态…','Inspecting workspace…'):message)
  if(!data)return h('div',null,title,status)
  const {counts,computer,rows,preset,sessions}=data
  const agent=data.scope==='agent', options=sessions.slice()
  if(sid&&!options.some(s=>s.id===sid)) options.unshift({id:sid,preset:t('未加载','Not loaded')})
  const labels={'':t('全部','All'),web:t('网页','Web'),computer:t('电脑','Computer'),image:t('图像','Images'),office:t('文档','Office'),history:t('会话','History'),terminal:t('终端','Terminal'),agent:t('智能体','Agents'),other:t('其他','Other')}
  const reasons={entry:t('程序入口','Program entry'),session:t('对话禁用','Session restriction'),space:t('空间未放行','Workspace restriction'),other:t('预设、提供方或其他限制','Preset, provider or other restriction')}
  const match=rows.filter(r=>(!family||r.family===family)&&`${r.name} ${r.group}`.toLowerCase().includes(query.trim().toLowerCase()))
  const marks={managed:t('单独管理','Managed'),unknown:t('未知','Unknown'),default:t('含默认值','Default'),different:t('有差异','Different'),same:t('一致','Same')}
  const display=v=>({on:t('开','On'),off:t('关','Off'),default:t('默认','Default'),auto:t('自动','Auto')})[v]||String(v)
  const note=text=>h('p',{className:'dshws-next-muted'},text)
  const cols=(key,...values)=>h('div',{key,className:'wsc-cols'},...values.map((v,i)=>h('span',{key:i},v)))
  return h('div',{className:'wsc dshws-next-stack','aria-busy':busy},title,(busy||message||error)?status:null,
    h('section',{className:'dshws-next-section'},
      h('div',{className:'dshws-next-head'},h('h3',null,t('检查范围','Inspect')),
        h('select',{'aria-label':t('选择已加载对话','Choose a loaded session'),value:sid,disabled:busy,onChange:e=>{set(null);select(e.target.value)}},
          h('option',{value:''},t('空间全局目录','Global registry')),
          ...options.map(s=>h('option',{value:s.id,key:s.id},`${s.preset||'—'} · ${s.id}`)))),
      !agent && h('p',{className:'dshws-next-notice'},t('仅显示全局目录，不代表对话可用。请打开对话后刷新，再选择该对话。','Global registry only. Open a session, refresh and select it to see its actual tools.')),
      h('div',{className:'wsc-counts'},...[ [t('已知工具','Known'),counts.known],[t('当前可见','Visible'),counts.visible],[t('模型声明','Declared'),counts.declared],[t('运行中并行上限','Live parallel limit'),data.parallel??'—'] ].map(([k,v])=>h('div',{key:k},h('strong',null,v),h('span',null,k)))),
      h('div',null,h('strong',null,t('电脑操作 · ','Computer use · ')),!agent?t('请选对话','Select a session'):computer.entry==='ptc'?'run_code → cua':computer.entry||t('未见工具入口','No visible entry'), '  /  ', computer.disabled?t('已关闭必读技能','Required skill disabled'):computer.skill?t('已发现官方必读技能','Official skill found'):t('未发现官方必读技能','Official skill not found')),
      agent && computer.entry && !computer.reader && h('p',{className:'dshws-next-notice'},t('当前对话没有可见的 skill 工具，可能无法读取操作说明。请检查预设和技能工具组。','No skill reader is visible. Check the preset and skill tool group before using computer control.')),
      data.limited && agent && note(t('部分运行态数据未取得，缺项不代表禁用。','Some live data is missing. Missing entries do not establish denial.')),
      agent && rows.some(r=>r.family==='web'&&r.reason==='other') && note(t('有网页工具未出现在可见列表。请检查官方设置中的提供方和登录状态，放行工具不会自动配置服务。','A web tool is not visible. Check provider readiness and sign-in. Allowing tools does not provision a service.')),
      note(t('声明不等于执行成功。预设可自带工具，PTC 可通过 run_code 间接调用。此页不访问应用、不发送模型请求。','Declarations do not confirm execution. Presets may own tools; PTC uses run_code. No application or model is contacted.')),
      h('details',null,h('summary',null,t('查看工具与限制来源','Inspect tools and restrictions')),
        h('div',{className:'dshws-next-actions',style:{marginBlock:12}},h('input',{type:'search','aria-label':t('查找工具','Search tools'),placeholder:t('搜索工具名、工具组','Search names and groups'),value:query,onChange:e=>search(e.target.value)}),
          h('select',{'aria-label':t('工具分类','Tool family'),value:family,onChange:e=>filter(e.target.value)},...Object.entries(labels).map(([key,v])=>h('option',{key,value:key},v+' · '+(key?data.families[key]?.known||0:rows.length))))),
        h('div',{className:'wsc-scroll'},!match.length?note(t('没有匹配工具','No matching tools')):match.map(r=>h('div',{key:r.name,className:'dshws-next-row'},h('div',null,h('code',null,r.name),note([r.group,r.own?t('预设自有','Agent owned'):''].filter(Boolean).join(' · '))),h('span',null,[r.visible?t('可见','Visible'):reasons[r.reason],r.declared?t('已声明','Declared'):t('未声明','Not declared')].join(' / '))))))),
    !!data.additions.length && h('section',{className:'dshws-next-section'},h('h3',null,t('仅补齐选中的工具','Allow selected tools only')),
      note(t('为整个空间按名称放行，不启用整个核心组，也不改变对话禁用项。','Adds named tools to this workspace without enabling all core tools or changing session restrictions.')),
      h('div',{className:'dshws-next-actions'},...data.additions.map(n=>h('label',{key:n},box(n,tools,allow),' ',n))),button(t('放行所选','Allow selected')+` (${tools.length})`,'allow',tools)),
    !!data.named?.length && h('details',{className:'dshws-next-section'},h('summary',null,t('撤销点名放行','Remove individual allowances')+` (${data.named.length})`),
      note(t('只删除所选空间例外。整组已开或预设自有的工具仍可见。','Only these workspace exceptions are removed. Group access and agent-owned tools are unchanged.')),
      h('div',{className:'dshws-next-actions',style:{marginBlock:12}},...data.named.map(n=>h('label',{key:n},box(n,removed,remove),' ',n))),button(t('撤销所选','Remove selected')+` (${removed.length})`,'remove',removed)),
    h('section',{className:'dshws-next-section'},h('h3',null,t('官方设置对照','Official settings')),
      note(t('对照已保存的值。仅同步勾选的差异，不安装提供方、不复制密钥或审批权限。空闲时重载空间生效。','Saved values. Sync selected differences only. Providers, keys and approval permissions are not copied. Reload when idle.')),
      data.settingsError?h('p',{role:'alert'},t('暂时无法读取设置','Settings unavailable')):h('div',{className:'wsc-scroll'},
        cols('heading',t('设置项','Setting'),t('主界面','Main'),t('此空间','Workspace'),t('状态','Status')),
        ...data.items.map(r=>cols(r.id,h('label',null,r.canSync&&box(r.id,settings,pick),lang==='en'?r.titleEn:r.title),display(r.main),display(r.local),marks[r.status]))),
      button(t('同步所选设置','Sync selected settings')+` (${settings.length})`,'sync',settings)))
}
