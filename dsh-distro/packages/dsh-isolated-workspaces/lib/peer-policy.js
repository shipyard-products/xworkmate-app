// Pure policy, shared by both ends of the bridge. The owner must still check
// the caller, resolve registry targets, and approve the exact normalized call.
import path from 'node:path'

// Modern-policy workspaces get a few extra, narrowly scoped peer tools; the
// legacy PEER_TOOLS table above stays frozen so legacy spaces and tests keep
// exactly their old surface.
export const PEER_EXTRA_TOOLS = Object.freeze(['workspaces_delegate', 'workspaces_delegate_status', 'workspaces_resources', 'workspaces_pool_install'])
export const COLLAB_TOOLS = PEER_EXTRA_TOOLS
const EXTRA_TOOLS = PEER_EXTRA_TOOLS
export function isExtraPeerTool(name) { return EXTRA_TOOLS.includes(name) }

const own = (o,k) => Object.hasOwn(o,k)
const object = o => o !== null && typeof o === 'object' && !Array.isArray(o)
const unsafeKey = k => own(Object.prototype,k) || k === 'prototype' || k === 'toJSON'
function check(ok, field = 'args') {
  if (!ok) throw Error(`对等管理不支持此操作或参数无效 / Unsupported peer operation or invalid field: ${field}`)
}
const choices = (...values) => x => values.includes(x)
const bool = x => typeof x === 'boolean'
const int = (min,max) => x => Number.isSafeInteger(x) && x >= min && x <= max
const secret = /(?:\b(?:basic|bearer)\s+\S+|-----BEGIN [^\n]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|npm_|sec_)[\w-]{6,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|(?:password|passwd|secret|token|api[-_ ]?key|access[-_ ]?key|authorization|cookie|密钥|密码|口令|令牌)["'\s]*[:=：]|(?:https?|wss?|file|dsh):\/\/|<\/?(?:system(?:-reminder)?|developer|think|analysis|tool_call)\b)/i
const text = max => x => typeof x === 'string' && x.length <= max && !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(x) && !secret.test(x)
const label = x => text(160)(x) && !!x.trim() && x === x.trim() && !/[\t\n]/.test(x)
const ident = x => label(x) && /^[\w-][\w.-]*$/.test(x) && !unsafeKey(x) && !x.includes('..') && !x.endsWith('.')
const space = x => ident(x) && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(x) && x !== 'main' && x !== 'self'
const resource = x => label(x) && /^[\w@-][\w.@+/-]*$/.test(x) && x.split('/').every(s => s && !unsafeKey(s) && !s.startsWith('.') && !s.endsWith('.')) && !x.includes('..')
const managed = /(?:^|[:/])(?:dsh-(?:isolated-)?workspaces(?:$|[:/])|workspaces_|workspace_peer|dsh-purge(?:$|-))/i
const plugin = x => resource(x) && /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(x) && !managed.test(x)
const skill = x => ident(x) || x === '*' || x === 'deny:computer-use'
const tool = x => ident(x) && !managed.test(x)
const group = x => label(x) && !managed.test(x) && (/^builtin:(?:core|filesystem|skills|shell|subagent)$/.test(x) || x === 'plugin:*' || (/^(?:deny:)?plugin:/.test(x) && plugin(x.split(':').at(-1)) && x.split(':').length === (x.startsWith('deny:') ? 3 : 2)) || /^mcp:[\w.-]+(?::[\w.-]+)?$/.test(x))
const model = x => resource(x) && x.includes('/')
const many = (valid,min=0,max=64) => xs => Array.isArray(xs) && xs.length >= min && xs.length <= max && xs.every(valid)
const directory = x => {
  if (!text(512)(x) || x !== x.trim() || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(x) || /[\t\n]/.test(x)) return false
  const p = x.startsWith('/') ? path.posix : path.win32
  const parts = x.slice(p.parse(x).root.length).split(/[\\/]/)
  return parts.length > 0 && parts.every(s => !!s && !/[. ]$|[:*?"<>|]|^\.dsh$|^\.ssh$|^\.gnupg$/i.test(s))
}

// Accept JSON data only. Rebuild it so a mutable caller, accessor, toJSON,
// sparse array or inherited option cannot change what the approver saw.
function snapshot(x, depth=0) {
  check(depth <= 6)
  if (x === null || typeof x !== 'object') {
    check(typeof x === 'string' || bool(x) || Number.isFinite(x))
    return x
  }
  const array = Array.isArray(x), proto = Object.getPrototypeOf(x)
  check(array ? proto === Array.prototype && x.length <= 64 : proto === Object.prototype || proto === null)
  const keys = Reflect.ownKeys(x), copy = array ? [] : {}
  check(keys.length <= 65 && (!array || keys.length === x.length + 1))
  for (const k of keys) {
    if (array && k === 'length') continue
    const d = Object.getOwnPropertyDescriptor(x,k)
    check(typeof k === 'string' && !unsafeKey(k) && d.enumerable && own(d,'value') && (!array || k === String(copy.length)))
    copy[k] = snapshot(d.value,depth+1)
  }
  return copy
}
function validate(values, schema, required=[]) {
  check(object(values))
  for (const k of required) check(own(values,k),k)
  for (const [k,v] of Object.entries(values)) {
    check(own(schema,k),'field')
    check(schema[k](v),k)
  }
  return true
}
const record = (schema, required=[]) => o => validate(o,schema,required)
const nonempty = schema => o => validate(o,schema) && Object.keys(o).length > 0
const block = record({id:ident,title:label,text:text(1000),enabled:bool},['title','text'])
const blocks = many(block,0,10)
const params = record({reasoningEffort:ident,temperature:v=>Number.isFinite(v) && v>=0 && v<=2,topP:v=>Number.isFinite(v) && v>=0 && v<=1,maxTokens:int(1,1_000_000)})
const models = {defaultModel:x=>x === '' || model(x),defaultParams:params,subagentAllowedModels:many(model),allowSubagentOtherModels:bool}
const direct = record({serverName:tool,fromMain:choices(true)},['serverName','fromMain'])
const sync = {pluginIds:many(plugin,1),syncCordisConfig:bool,syncPluginData:bool}
const syncSelection = o => validate(o,sync,['pluginIds']) && !(o.syncCordisConfig === false && o.syncPluginData === false)
const mode = choices('light','dark','system','auto','default')
const settings = {
  locale:{preference:v=>label(v) && /^[a-z]{2,8}(?:-[a-z\d]{1,8}){0,3}$/i.test(v)},
  'ui-theme':{mode,theme:mode,preference:mode,colorScheme:mode,fontSize:int(8,48),accentColor:v=>label(v) && /^(?:#[a-f\d]{6}|[a-z]{2,20})$/i.test(v)},
  'ui-chat':{fontSize:int(8,48),showTimestamps:bool,showThinking:bool,compactMode:bool},
  'ui-conversation':{fontSize:int(8,48),showTimestamps:bool,compactMode:bool},
}
const l3 = nonempty({hiddenGroups:many(group),hiddenTools:many(tool)})
const white = {}
for (const [suffix,test] of Object.entries({Plugins:plugin,Groups:group,Skills:skill,LocalTools:tool,Models:model})) {
  for (const verb of ['set','add','remove']) white[verb+suffix] = many(test,verb==='set'?0:1)
}
const target = {spaceId:space}
const live = {...target,autoStart:bool}
const session = {...live,sessionId:ident}
const page = {spaceId:choicesOrMain,sessionId:ident,query:text(1024),limit:int(1,100),cursor:x=>typeof x === 'string' && /^[a-f\d]{24}:\d{1,16}:[a-f\d]{24}$/.test(x)}
function choicesOrMain(x) {return space(x) || x === 'main'}
const create = {
  name:label,primaryDir:directory,plugins:many(plugin),allowedGroups:many(group),allowedLocalTools:many(tool),allowedSkills:many(skill),
  keepAlive:bool,models:nonempty({...models,allowed:many(model)}),spacePrompt:text(1000),mandatoryBlocks:blocks,
  isolationMode:choices('isolated'),syncAppSettingsFromMain:bool,startAfterCreate:choices(false),
  isolationOptions:record({initialCredentialsSnapshot:choices(false)}),ledger:record({autoInit:choices(false)}),
}
const update = {
  ...target,...white,...models,name:label,keepAlive:bool,autoReload:bool,spacePrompt:text(1000),
  upsertMandatoryBlock:block,removeMandatoryBlockId:ident,syncAppSettingsFromMain:choices(true),
  syncPluginConfigs:syncSelection,addDirectMcp:direct,removeDirectMcp:tool,
}

// One table drives discovery AND the per-action checks. Never authorize a
// parameter merely because it exists on some other action of the same tool.
const read = (scope,fields,required=[]) => ({scope,fields,required,write:false})
const write = (scope,fields,required=['spaceId']) => ({scope,fields,required,write:true})
const rules = {
  list:{'':read('空间配置与状态 / Workspace settings and status',{spaceId:choicesOrMain,includeArchived:bool,includeMetrics:bool})},
  catalog:{'':read('主端资源目录 / Main asset catalog',{kind:choices('all','models','plugins','mcp','skills','local_tools','templates'),query:text(256)})},
  create:{'':write('新建隔离空间，不复制凭据 / Create isolated workspace without credential snapshot',create,['name','primaryDir'])},
  update:{'':write('修改空间配置 / Change workspace settings',update)},
  lifecycle:{
    start:write('启动 / Start',target),safe_mode_start:write('安全模式启动 / Safe start',target),
    stop:write('空闲时停止 / Stop only if idle',{...target,force:choices(false)}),reload:write('重载 / Reload',target),
  },
  archive_delete:{archive:write('归档空闲空间 / Archive idle workspace',target),unarchive:write('取消归档 / Unarchive',target)},
  snapshots:{list:read('配置快照目录 / Snapshot metadata',target,['spaceId'])},
  in_space_dirs:{list:read('工作区目录 / Workspace folders',target,['spaceId']),
    rename:write('重命名工作区 / Rename folder entry',{...live,workspaceId:ident,title:label},['spaceId','workspaceId','title'])},
  context:{
    preview:read('上下文用量，不含正文 / Context budget only',session,['spaceId']),
    save_space:write('修改空间自定义上下文 / Edit workspace context',{...live,spacePrompt:text(1000),mandatoryBlocks:blocks}),
    save_session:write('修改会话自定义上下文 / Edit session context',{...session,sessionPrompt:text(1000),extraBlocks:blocks},['spaceId','sessionId']),
  },
  tool_gate:{
    tristate:read('工具可见性 / Tool visibility',session,['spaceId']),capabilities:read('工具能力 / Tool capabilities',session,['spaceId']),
    set_l3:write('替换会话工具隐藏清单 / Replace session tool exclusions',{...session,l3},['spaceId','sessionId','l3']),
    sync_mcp:write('刷新共享 MCP 目录 / Refresh shared MCP catalog',live),
  },
  ledger:{summary:read('台账配置，不含正文 / Ledger settings only',target,['spaceId'])},
  local_tools:{list:read('轻量工具清单，不含源码 / Local tool names only',{})},
  app_settings:{
    read_space_settings:read('显示与语言设置 / Display and language settings',target,['spaceId']),
    patch_space_setting:write('修改显示或语言 / Change display or language',{...target,settingId:x=>typeof x==='string' && own(settings,x),settingConfig:object,autoReloadRunning:bool},['spaceId','settingId','settingConfig']),
    list_syncable_plugins:read('可同步插件清单 / Syncable plugins',target,['spaceId']),
    sync_plugin_configs:write('同步选定插件配置 / Sync selected plugin settings',{...target,...sync},['spaceId','pluginIds']),
    sync_batch:write('同步主端通用设置及预设 / Sync main settings and presets',{spaceIds:many(space,1,16),autoReloadRunning:bool},['spaceIds']),
  },
  templates:{list:read('模板目录 / Template list',{}),get:read('模板资源清单 / Template resources',{name:label},['name'])},
  sessions:{
    list:read('会话列表与可见摘要 / Session list and public snippets',page),
    search:read('检索用户和助手正文 / Search public user and assistant messages',page),
    read:read('读取用户和助手正文 / Read public user and assistant messages',{spaceId:choicesOrMain,sessionId:ident,lastMessages:int(1,40),beforeSeq:int(0,Number.MAX_SAFE_INTEGER),autoStart:choices(false)},['sessionId']),
    capabilities:read('模型与模式清单 / Model and preset catalog',live,['spaceId']),
    rename:write('重命名会话 / Rename session',{...session,title:label},['spaceId','sessionId','title']),
    configure:write('修改会话配置 / Change session settings',{...session,reasoningEffort:ident,planMode:bool,disabledToolGroups:many(group),disabledTools:many(tool),sessionPrompt:text(1000),contextBlocks:blocks},['spaceId','sessionId']),
  },
}
const defaults = {snapshots:'list',in_space_dirs:'list',context:'preview',tool_gate:'tristate',ledger:'summary',local_tools:'list',templates:'list'}
const table = Object.fromEntries(Object.entries(rules).map(([id,actions])=>['workspaces_'+id,actions]))
export const PEER_TOOLS = Object.freeze(Object.keys(table))
export const PEER_ACTIONS = Object.freeze(Object.fromEntries(PEER_TOOLS.filter(t=>!own(table[t],'')).map(t=>[t,Object.freeze(Object.keys(table[t]))])))
export const PEER_FIELDS = Object.freeze(Object.fromEntries(PEER_TOOLS.map(t=>[t,Object.freeze([...new Set([
  ...(own(PEER_ACTIONS,t)?['action']:[]),...Object.values(table[t]).flatMap(r=>Object.keys(r.fields)),
])])])))

export function peerPlan(toolName,input,sourceId) {
  check(PEER_TOOLS.includes(toolName),'tool')
  check(space(sourceId),'sourceId')
  const id = toolName.slice('workspaces_'.length), args = snapshot(input)
  check(object(args))
  if (args.spaceId === 'self') args.spaceId = sourceId
  if (Array.isArray(args.spaceIds)) args.spaceIds = args.spaceIds.map(x=>x==='self'?sourceId:x)
  const hasAction = own(PEER_ACTIONS,toolName)
  const action = hasAction ? (args.action ?? (id==='sessions' ? (args.sessionId?'read':args.query?'search':'list') : defaults[id])) : ''
  check(typeof action==='string' && own(table[toolName],action),'action')
  const rule = table[toolName][action]
  if (hasAction) delete args.action
  validate(args,rule.fields,rule.required)
  if (hasAction) args.action = action
  if (own(rule.fields,'autoStart')) args.autoStart ??= false
  if (id==='create') {
    args.isolationMode='isolated'
    args.isolationOptions={initialCredentialsSnapshot:false}
    args.ledger={autoInit:false}
    args.syncAppSettingsFromMain ??= false
  }
  if (id==='update' || ['configure','save_space','save_session'].includes(action)) {
    check(Object.keys(args).some(k=>!['action','spaceId','sessionId','autoStart','autoReload'].includes(k)),'changes')
  }
  if (action==='patch_space_setting') check(nonempty(settings[args.settingId])(args.settingConfig),'settingConfig')
  if (action==='sync_plugin_configs') check(args.syncCordisConfig!==false || args.syncPluginData!==false,'sync')
  if (action==='sync_batch') check(new Set(args.spaceIds).size===args.spaceIds.length,'spaceIds')
  if (action==='search') check(args.query?.trim() || args.sessionId,'query')
  const all = !args.spaceId && (id==='sessions' || id==='list')
  const scope = all ? (args.includeArchived?'全部空间 / All spaces':'全部未归档空间 / All active and sleeping spaces') : ''
  const changes = rule.write || args.autoStart===true
  const summary = [changes?'写入 / Write':'读取 / Read',rule.scope,scope,JSON.stringify(args)].filter(Boolean).join(' · ')
  // Never hide part of a write behind a clipped preview.
  check(summary.length<=1400,'summary (请拆分请求 / split request)')
  return {args,summary,write:changes}
}

// Results travel back to a different host. Project only typed, known paths;
// never forward the original text, error, HTML, summary or serialized subtree.
const historyCodes = new Set([
  'NOT_FOUND','AMBIGUOUS_ID','INVALID_CURSOR','INVALID_BEFORE_SEQ','SESSION_ID_REQUIRED','QUERY_LIMIT',
  'TIME_LIMIT','FILE_LIMIT','ZSTD_UNAVAILABLE','UNSAFE_FILE','FILE_CHANGED','FRAME_LIMIT','TRUNCATED_FRAME',
  'BAD_FRAME','DECODE_LIMIT','BAD_UTF8','LINE_LIMIT','ID_MISMATCH','PROJECTION_LIMIT','EMPTY_OR_INVALID',
  'UNSAFE_LINK','ENTRY_LIMIT','IO_ERROR','UNSAFE_ROOT','BAD_LINES','CANCELLED','WORKER_FAILED','WORKER_EXIT',
])
function safeString(s) {
  if (!secret.test(s)) return s
  // A single URL or token should not hide an entire Markdown answer. Do not
  // attempt to recover any text from a private key or internal instruction.
  const cleaned = s
    .replace(/(?:https?|wss?|file|dsh):\/\/[^\s<>"'，。；！？]+/gi,'[link]')
    .replace(/\b(?:basic|bearer)\s+[^\s,;，。；]+/gi,'[redacted]')
    .replace(/(?:password|passwd|secret|token|api[-_ ]?key|access[-_ ]?key|authorization|cookie|密钥|密码|口令|令牌)["'\s]*[:=：][^\r\n]*/gi,'[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AKIA|npm_|sec_)[\w-]{6,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi,'[redacted]')
  return secret.test(cleaned) ? '[redacted]' : cleaned
}
function pick(row,fields) {
  const out = {}
  if (!object(row)) return out
  for (const key of fields.split(' ')) {
    if (!own(row,key)) continue
    const v = row[key]
    if (typeof v==='string') out[key] = safeString(v)
    else if (v===null || bool(v) || Number.isFinite(v)) out[key] = v
  }
  return out
}
function children(out,row,fields) {
  for (const [key,fn] of Object.entries(fields)) {
    if (!own(row,key)) continue
    const v = row[key]
    if (Array.isArray(v)) out[key] = v.filter(object).map(fn).filter(Boolean)
    else if (object(v)) out[key] = fn(v)
  }
  return out
}
function names(out,row,fields) {
  for (const k of fields.split(' ')) if (Array.isArray(row[k])) out[k]=row[k].filter(x=>typeof x==='string').map(safeString)
  return out
}
const asset = row => pick(row,'id name key title kind groupId server status version enabled disabled provider providerName transport connectedInMain mainDisabled connected isDefault contextWindow defaultReasoningEffort hasCordisConfig hasPluginData pluginDataFiles shared viaHub')
const modelInfo = row => children(asset(row),row,{reasoningEfforts:asset})
const runtime = row => pick(row,'state busy safeMode running uptimeMs')
const metrics = row => pick(row,'memoryBytes ramBytes rssBytes cpuPercent processCount uptimeMs diskBytes')
const ledger = row => pick(row,'mode protocol autoInit initialized')
function workspace(row) {
  const out = pick(row,'id name primaryDir isolationMode experienceMode keepAlive archived dirOk pluginCount groupCount modelCount extraDirCount defaultModel savedAt inbound hidden')
  names(out,row,'plugins allowedGroups allowedSkills allowedLocalTools extraDirs')
  if (object(row.models)) {
    const m=row.models
    out.models=names(pick(m,'defaultModel allowSubagentOtherModels'),m,'allowed subagentAllowedModels')
    if (object(m.defaultParams)) out.models.defaultParams=pick(m.defaultParams,'reasoningEffort temperature maxTokens topP')
  }
  return children(out,row,{runtime,metrics,ledger})
}
function setting(row) {
  const out = pick(row,'id settingId')
  const id = out.settingId ?? out.id
  if (!own(settings,id)) return null
  out.config = {}
  for (const [k,test] of Object.entries(settings[id])) if (object(row.config) && test(row.config[k])) out.config[k]=row.config[k]
  return out
}
function publicMessage(row) {
  if (!['user','assistant'].includes(row.role) || row.hidden || row.private || row.internal || row.reasoningOnly) return null
  if (row.source && row.role==='user' && row.source.kind!=='user') return null
  if (row.type && !['message','text','user','assistant',`${row.role}/message`].includes(row.type)) return null
  const msg = pick(row,'role seq at')
  for (const k of ['text','content','snippet']) if (typeof row[k]==='string') msg[k]=safeString(row[k])
  return msg.text || msg.content || msg.snippet ? msg : null
}
function history(row) {
  const out = pick(row,'spaceId spaceName spaceRuntimeState sessionId title cwd agentPreset createdAt updatedAt messageCount invalidLines hasMore nextBeforeSeq beforeSeq')
  if (['user','assistant'].includes(row.lastRole)) Object.assign(out,pick(row,'lastRole lastSnippet'))
  children(out,row,{recentMessages:publicMessage,messages:publicMessage,matches:publicMessage})
  if (Array.isArray(out.matches)) out.matchSnippets=out.matches.filter(x=>x.snippet).map(x=>`[${x.role}] ${x.snippet}`)
  return out
}
const syncResult = row => children(names(pick(row,'ok spaceId name count presetsCopied filesCopied changed needsReload reloaded snapshotId'),row,'ids selectedPlugins syncedDataIds syncedCordisIds'),row,{skipped:r=>pick(r,'id reason')})
const folder = row => pick(row,'id title path createdAt updatedAt')
const gate = row => names(pick(row,'groupId kind connected toolCount triState l2Allowed l3Enabled intermediateDisabled'),row,'tools l2AllowedTools l3EnabledTools visibleTools declaredTools ownTools')
const exclusions = row => names({},row,'hiddenGroups hiddenTools lazyGroups lazyTools')
function project(toolName,row) {
  const out = pick(row,'spaceId spaceName workspaceId sessionId snapshotId requiresConfirmation changed needsReload reloaded reset persisted liveApplied')
  switch (toolName) {
    case 'workspaces_list': case 'workspaces_create': case 'workspaces_update': case 'workspaces_archive_delete': case 'workspaces_lifecycle':
      names(out,row,'changedFields')
      if (row.mainTarget?.id==='main') out.mainTarget=names(pick(row.mainTarget,'id name tool action automaticSync'),row.mainTarget,'kinds')
      children(out,row,{space:workspace,spaces:workspace,runtime,metrics,pluginSync:syncResult,exclusivePlugins:asset})
      if (object(row.directMcpServers)) out.directMcpServers=Object.fromEntries(Object.entries(row.directMcpServers).filter(([id])=>ident(id)).map(([id,r])=>[id,{disabled:r?.disabled===true}]))
      if (Array.isArray(row.warnings)) out.warningCount=row.warnings.length
      break
    case 'workspaces_catalog': case 'workspaces_local_tools': case 'workspaces_templates':
      children(out,row,{models:modelInfo,plugins:asset,skills:asset,mcpServers:asset,builtinToolGroups:asset,localTools:asset,tools:asset,template:workspace,templates:workspace})
      names(out,row,'mainEnabledLocalTools bridgeManagedPlugins')
      break
    case 'workspaces_snapshots': children(out,row,{snapshots:r=>pick(r,'snapshotId createdAt')}); break
    case 'workspaces_in_space_dirs': children(out,row,{workspaces:folder,workspace:folder}); break
    case 'workspaces_ledger': children(out,row,{ledger}); break
    case 'workspaces_context':
      Object.assign(out,pick(row,'totalTokens grandTotalTokens totalChars'))
      children(out,row,{blocks:r=>pick(r,'category enabled chars estimatedTokens'),budgetSegments:r=>pick(r,'id tokens'),toolsBudget:r=>pick(r,'totalTools totalBytes estimatedTokens')})
      break
    case 'workspaces_tool_gate':
      Object.assign(out,pick(row,'externalGateDetected engineMode proxyCatalogReady skipped synced scope preset limited parallel'))
      children(out,row,{groups:gate,l3:exclusions,counts:r=>pick(r,'known visible declared'),rows:r=>pick(r,'name family group own visible declared reason'),synced:r=>pick(r,'ok skipped serverCount toolCount retryable')})
      break
    case 'workspaces_app_settings':
      Object.assign(out,syncResult(row),setting(row))
      children(out,row,{items:asset,entries:setting,results:syncResult})
      break
    case 'workspaces_sessions':
      Object.assign(out,history(row),pick(row,'cursor nextCursor scanned spaceCount timedOut partial warningCount defaultAgentPreset reasoningEffort planMode'))
      children(out,row,{sessions:history,models:modelInfo,agentPresets:asset,warnings:r=>historyCodes.has(r.code)?pick(r,'spaceId sessionId code count'):null})
      break
    case 'workspaces_delegate':
      Object.assign(out,pick(row,'status mode deliveryMode timedOut createdNew forkedFrom alias autoStarted error reply afterSeq requestId'))
      names(out,row,'trackingErrors')
      break
    case 'workspaces_delegate_status': {
      const status = r=>pick(r,'ok spaceId spaceName alias sessionId status timedOut afterSeq reply error')
      Object.assign(out,status(row),pick(row,'action totalWatched'))
      children(out,row,{roster:r=>pick(r,'alias spaceId sessionId status title updatedAt')})
      if (object(row.first)) out.first=status(row.first)
      if (Array.isArray(row.results)) out.results=row.results.filter(object).map(status)
      break
    }
    case 'workspaces_resources': {
      const binding = r=>pick(r,'spaceId mode enabled status')
      const resRow = r=>children(names(pick(r,'id kind name sourceId version visibility enabled status managedBy devLink lineageSummary'),r,'modes'),r,{bindings:binding})
      Object.assign(out,pick(row,'action id targetId mode visibility enabled revision removed published needsReload message'))
      children(out,row,{rows:resRow,row:resRow,spaces:r=>pick(r,'id name inbound hidden')})
      break
    }
    case 'workspaces_pool_install': {
      Object.assign(out,pick(row,'action id kind name version versionId mode token isUpdate needsBinSelection oauthRequired authorized removed changed count code error'))
      if (object(row.preview)) out.preview = pick(row.preview,'kind name source sourceType version description path bin transport fileCount lineageSummary')
      if (object(row.lineageCheck)) out.lineageCheck = pick(row.lineageCheck,'relation existingVersion')
      if (object(row.secrets)) out.secrets = names(pick(row.secrets,'count updatedAt hasOAuthClientSecret'),row.secrets,'envKeys headerKeys')
      if (object(row.oauth)) out.oauth = pick(row.oauth,'enabled authorized status expiresAt issuer scope hasRefreshToken updatedAt')
      if (object(row.summary)) out.summary = names(pick(row.summary,'count updatedAt hasOAuthClientSecret'),row.summary,'envKeys headerKeys')
      if (Array.isArray(row.items)) out.items = row.items.filter(object).map(r=>pick(r,'id kind name source title description version latest updateAvailable path bin packageMode devLink lineageSummary'))
      if (Array.isArray(row.versions)) out.versions = row.versions.filter(x=>typeof x==='string').slice(0,64)
      if (object(row.manifest)) out.manifest = pick(row.manifest,'schema format exportedAt redacted')
      break
    }
  }
  return out
}
export function peerResult(toolName,result) {
  const fallback = '操作未完成，请在主端核对目标和状态 / Operation incomplete; check the target and status in the main app.'
  const code = toolName==='workspaces_sessions' && result?.ok===false
    ? [result.error,result.text].filter(x=>typeof x==='string').join(' ').match(/\b[A-Z][A-Z0-9_]{2,32}\b/g)?.find(x=>historyCodes.has(x)) : null
  const failure = {ok:false,text:code?`${code}: ${fallback}`:fallback,error:code || fallback}
  if ((!PEER_TOOLS.includes(toolName) && !EXTRA_TOOLS.includes(toolName)) || result?.ok!==true || typeof result.data!=='string') return failure
  try {
    const payload = JSON.parse(result.data)
    if (!object(payload) || payload.ok===false) return failure
    const data = {ok:true,...project(toolName,payload)}
    if (data.requiresConfirmation) data.summary='未执行，须在主端二次确认 / Not executed; confirm in the main app.'
    return {ok:true,text:JSON.stringify(data,null,2),data:JSON.stringify(data)}
  } catch {return failure}
}

// ── Extra peer tools for modern-policy workspaces ────────────────────────────
// They are validated by peerExtraPlan (NOT peerPlan): unknown fields, approval
// responses, permission presets, tool exclusions, context overlays and cwd are
// rejected, so a delegated peer request cannot widen the target's sandbox or
// answer its approvals.
export const PEER_EXTRA_DESCRIPTIONS = Object.freeze({
  workspaces_delegate: '向目标工作空间发起受限跨空间委托（单目标、每次人工批准；不转发权限预设、工具收紧、上下文覆写或 cwd）。Limited cross-workspace delegation, one target per call, human approval each time.',
  workspaces_delegate_status: '查看、等待或中止本会话自己发出的跨空间委托（roster/status/wait/abort）；不转发代审批。Inspect, wait for, or abort delegations this conversation initiated; approval responses are never forwarded.',
  workspaces_resources: '资源中心受限入口：列出可见资源，或申请绑定/解绑/启用/可见性/发布/测试/重连；写入需人工批准。Limited resource center: list visible rows or request bind/unbind/enable/visibility/publish/test/reconnect with human approval.',
  workspaces_pool_install: '公共资源池直装与托管工具（collab 及以上可用，受托与角色会话禁写，每次写入须人工一次性确认）：支持在线搜索/预览/安装/升级（plugin/mcp/skill/tool）、本地拷贝或 devLink 导入（全 6 类）、定义 MCP/提示词、盲输 secretHandle 写入池凭据、发起池 OAuth 登录、回退、移除与导出脱敏清单。',
})

export const PEER_EXTRA_SCHEMAS = Object.freeze({
  workspaces_delegate: {
    type:'object', additionalProperties:false,
    properties:{
      spaceId:{type:'string',description:'目标工作空间 ID（不能是 self 或 main）'},
      prompt:{type:'string',description:'委托任务提示词'},
      sessionId:{type:'string',description:'续聊目标空间已有会话（保持原模型）'},
      forkFromSessionId:{type:'string',description:'从已有会话分叉新委托'},
      forkAtSeq:{type:'number'},
      forceNewSession:{type:'boolean'},
      title:{type:'string'}, alias:{type:'string',description:'可选：会话别名（用于本会话后续查询/中止）'},
      taskId:{type:'string'},
      model:{type:'string',description:'新建/分叉时的目标模型（provider/model）'},
      reasoningEffort:{type:'string'}, agentPreset:{type:'string'}, roleId:{type:'string'},
      planMode:{type:'boolean'}, teamMode:{type:'boolean'}, workspaceId:{type:'string'},
      deliveryMode:{type:'string',enum:['queue','steer']},
      mode:{type:'string',enum:['sync','async']},
      waitSeconds:{type:'number'}, autoStart:{type:'boolean'},
    },
    required:['prompt'],
  },
  workspaces_delegate_status: {
    type:'object', additionalProperties:false,
    properties:{
      action:{type:'string',enum:['roster','status','wait','abort']},
      spaceId:{type:'string'}, sessionId:{type:'string'}, alias:{type:'string'},
      afterSeq:{type:'number'}, waitSeconds:{type:'number'}, lastMessages:{type:'number'},
    },
  },
  workspaces_resources: {
    type:'object', additionalProperties:false,
    properties:{
      action:{type:'string',enum:['list','bind','unbind','enable','visibility','publish','test','reconnect']},
      id:{type:'string'}, targetId:{type:'string'},
      mode:{type:'string',enum:['shared','scoped','independent']},
      confirmed:{type:'boolean'}, enabled:{type:'boolean'},
      visibility:{type:'string',enum:['public','private']},
    },
    required:['action'],
  },
  workspaces_pool_install: {
    type:'object', additionalProperties:false,
    properties:{
      action:{type:'string',enum:['list','search','versions','preview','install','update','import_local','define_mcp','define_prompt','set_mcp_secrets','clear_mcp_secrets','secret_keys','oauth_login','oauth_revoke','updates','rollback','remove','export_manifest']},
      kind:{type:'string',enum:['plugin','mcp','skill','tool','preset','prompt']},
      id:{type:'string',description:'池条目 ID（如 pool:mcp:demo）'},
      name:{type:'string',description:'资源名称'},
      source:{type:'string',description:'在线来源（npm 包名、GitHub 仓库或 HTTPS 端点）'},
      query:{type:'string'}, path:{type:'string'}, version:{type:'string'}, bin:{type:'string'},
      token:{type:'string',description:'preview 返回的一次性预览令牌'},
      archiveId:{type:'string',description:'回退目标归档 ID'},
      mode:{type:'string',enum:['copy','devLink'],description:'本地导入模式：copy（物理拷贝）或 devLink（只读开发联接）'},
      localPath:{type:'string',description:'本地目录、.tgz/.zip 或单文件绝对路径'},
      paste:{type:'string',description:'直接粘贴的 SKILL.md / JS 代码 / 预设 / 提示词 / mcpServers JSON'},
      installDeps:{type:'boolean',description:'本地包缺第三方依赖时是否允许 --ignore-scripts 补齐'},
      transport:{type:'string',enum:['stdio','streamable-http','url']},
      command:{type:'string'}, args:{type:'array',items:{type:'string'}}, url:{type:'string'}, cwd:{type:'string'},
      scopedProtocol:{type:'boolean'},
      oauth:{type:'object',properties:{enabled:{type:'boolean'},clientId:{type:'string'},scope:{type:'string'},redirectPort:{type:'number'}},additionalProperties:false},
      text:{type:'string',description:'提示词正文'},
      description:{type:'string'},
      envSecretHandles:{type:'object',additionalProperties:true,description:'env 键名到盲输密钥句柄 secretHandle 的映射（严禁明文）'},
      headerSecretHandles:{type:'object',additionalProperties:true,description:'HTTP 请求头到 secretHandle 的映射（严禁明文）'},
      oauthClientSecretHandle:{type:'string',description:'OAuth clientSecret 盲输句柄'},
      envKeys:{type:'array',items:{type:'string'}},
      headerKeys:{type:'array',items:{type:'string'}},
      clearOAuthClientSecret:{type:'boolean'},
      all:{type:'boolean'},
      page:{type:'number'},
    },
    required:['action'],
  },
})

const safePrompt = x => typeof x==='string' && x.trim().length>0 && x.length<=20000 &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(x) &&
  !/<\/?(?:system(?:-reminder)?|developer|tool_call)\b/i.test(x)
const resId = x => typeof x==='string' && x.length>0 && x.length<=512 && !/[\x00-\x20\x7f]/.test(x)
const targetId = x => x==='main' || x==='self' || x==='pool' || space(x)

export function peerExtraPlan(toolName, input, sourceId) {
  check(EXTRA_TOOLS.includes(toolName), 'tool')
  check(space(sourceId), 'sourceId')
  const args = snapshot(input)
  check(object(args))

  if (toolName === 'workspaces_pool_install') {
    const poolRead = new Set(['list','search','versions','preview','updates','secret_keys','export_manifest'])
    const poolWrite = new Set(['install','update','import_local','define_mcp','define_prompt','set_mcp_secrets','clear_mcp_secrets','oauth_login','oauth_revoke','rollback','remove'])
    check(typeof args.action === 'string' && (poolRead.has(args.action) || poolWrite.has(args.action)), 'action')
    check(args.env === undefined && args.headers === undefined && args.oauthClientSecret === undefined, 'plaintext_secrets_forbidden')
    const isWrite = poolWrite.has(args.action)
    const shown = { ...args }
    if (typeof shown.paste === 'string' && shown.paste.length > 120) shown.paste = shown.paste.slice(0, 120) + '…'
    if (typeof shown.text === 'string' && shown.text.length > 120) shown.text = shown.text.slice(0, 120) + '…'
    const summary = `${isWrite ? '写入 / Write' : '读取 / Read'} · 公共资源池直装 / Pool install ${args.action} · ${JSON.stringify(shown)}`
    check(summary.length <= 1400, 'summary (请拆分请求 / split request)')
    return { args, summary, write: isWrite }
  }

  if (toolName === 'workspaces_resources') {
    validate(args, {
      action: choices('list','bind','unbind','enable','visibility','publish','test','reconnect'),
      id: resId, targetId, mode: choices('shared','scoped','independent'),
      confirmed: bool, enabled: bool, visibility: choices('public','private'),
    }, ['action'])
    if (args.targetId === 'self') args.targetId = sourceId
    if (args.action !== 'list') check(typeof args.id === 'string', 'id')
    if (args.action === 'bind') check(typeof args.targetId === 'string' && typeof args.mode === 'string', 'targetId')
    if (args.action === 'unbind') check(typeof args.targetId === 'string', 'targetId')
    if (args.action === 'enable') check(typeof args.enabled === 'boolean', 'enabled')
    if (args.action === 'visibility') check(typeof args.visibility === 'string', 'visibility')
    const summary = `${args.action==='list' ? '读取 / Read' : '写入 / Write'} · 资源中心 / Resource center ${args.action} · ${JSON.stringify(args)}`
    check(summary.length <= 1400, 'summary (请拆分请求 / split request)')
    return { args, summary, write: args.action !== 'list' }
  }

  if (toolName === 'workspaces_delegate') {
    validate(args, {
      spaceId: x => space(x) && x !== 'self',
      prompt: safePrompt,
      sessionId: ident, forkFromSessionId: ident, forkAtSeq: int(0, Number.MAX_SAFE_INTEGER), forceNewSession: bool,
      title: label, alias: label, taskId: ident, workspaceId: ident,
      model, reasoningEffort: ident, agentPreset: ident, roleId: ident,
      planMode: bool, teamMode: bool,
      deliveryMode: choices('queue','steer'), mode: choices('sync','async'), waitSeconds: int(5, 600), autoStart: bool,
    }, ['prompt'])
    check(typeof args.spaceId === 'string' || typeof args.alias === 'string', 'spaceId')
    check(args.spaceId !== 'main', 'spaceId')
    if (args.sessionId) check(!args.forkFromSessionId && args.forceNewSession !== true, 'sessionId')
    const shown = { ...args, prompt: args.prompt.length > 160 ? args.prompt.slice(0,160) + '…' : args.prompt }
    const summary = `写入 / Write · 跨空间受限委托 / Limited delegation · ${JSON.stringify(shown)}`
    check(summary.length <= 1400, 'summary (请拆分请求 / split request)')
    return { args, summary, write: true }
  }

  validate(args, {
    action: choices('roster','status','wait','abort'),
    spaceId: space, sessionId: ident, alias: label,
    afterSeq: int(-1, Number.MAX_SAFE_INTEGER), waitSeconds: int(5, 600), lastMessages: int(1, 40),
  })
  const action = args.action ?? ((args.sessionId || args.alias) ? 'status' : 'roster')
  if (action !== 'roster') check(typeof args.alias === 'string' || (typeof args.spaceId === 'string' && typeof args.sessionId === 'string'), 'sessionId')
  if (args.action === undefined) args.action = action
  const summary = `${action==='abort' ? '写入 / Write' : '读取 / Read'} · 委托状态 / Delegation ${action} · ${JSON.stringify(args)}`
  check(summary.length <= 1400, 'summary (请拆分请求 / split request)')
  return { args, summary, write: action === 'abort' }
}

