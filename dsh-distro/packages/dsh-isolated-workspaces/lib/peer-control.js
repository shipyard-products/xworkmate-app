// The space receives schemas and a request transport only, never an owner or a
// callable copy of the main handlers. Only the desktop hall runs the handlers.
// Access control (tiers, hidden inbound, delegation provenance, handoffs) lives
// in access-control.js and is enforced on both ends of the bridge.
import { createHash, randomUUID } from 'node:crypto'
import { callPeer } from './hall/link.js'
import {
  PEER_TOOLS, PEER_FIELDS, PEER_ACTIONS,
  PEER_EXTRA_TOOLS, PEER_EXTRA_SCHEMAS, PEER_EXTRA_DESCRIPTIONS,
  peerPlan, peerExtraPlan, peerResult, isExtraPeerTool,
} from './peer-policy.js'
import { installMainOrchestratorTools } from './main-orchestrator-tools.js'
import { callSpaceInternalDelegate } from './space-delegate.js'
import { executeProfile, profileRequest } from './profile-control.js'
import { policyOf } from './instance-policy.js'
import { guardedExecution, evaluateAccess, scrubPayload, recordHandoff } from './access-control.js'

const settings = 'workspaces_app_settings'
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const failure = error => ({ ok: false, text: error, error })
const full = record => record && !record.archived && record.isolationOptions?.controlPlaneScope !== 'minimal'
const inactive = '仅完整控制面、非安全模式的普通对话可申请跨空间管理 / Full control and an unbound session required'
const changed = '来源会话、授权或目标已改变，本次请求已失效 / Source or target changed'
const noGrant = '未获本次批准，未执行 / Not approved'

function specs(env, { schemasOnly = false, wanted = null, extraSpecs = null } = {}) {
  const rows = new Map()
  const want = new Set(wanted || [...PEER_TOOLS, ...PEER_EXTRA_TOOLS])
  const capture = {
    register(spec) {
      if (spec && typeof spec.name === 'string' && want.has(spec.name) && !rows.has(spec.name)) {
        rows.set(spec.name, schemasOnly ? { name: spec.name, description: spec.description, parameters: spec.parameters, output:spec.output } : spec)
      }
    },
  }
  const instance = installMainOrchestratorTools({ ...env, capture, secretVault: {},
    ...(schemasOnly ? { ctx: {}, roles: {}, doctor: {}, teamBoard: {} } : {}) })
  if (Array.isArray(extraSpecs)) {
    for (const s of extraSpecs) {
      if (s && typeof s.name === 'string' && want.has(s.name)) {
        rows.set(s.name, schemasOnly ? { name: s.name, description: s.description, parameters: s.parameters } : s)
      }
    }
  }
  return { rows, dispose: () => instance.dispose() }
}

const labels = {
  list:'空间目录与配置摘要',catalog:'主端候选资源',create:'创建独立空间，不复制凭据',update:'增量配置工作空间或从主端同步，默认不重启',
  sessions:'跨空间会话搜索与读取（含休眠，省略 spaceId 查所有未归档空间；main 只查主界面），或配置已有会话',
  app_settings:'配置主端：spaceId:"main",action:"main_profile",profile:{kind,action,...}；其他运行空间的专属扩展用 space_extension；按需同步或修改空间显示设置',
  lifecycle:'管理目标空间启停',archive_delete:'归档或恢复空间',snapshots:'列出快照',in_space_dirs:'列出或更名工作区',context:'查看上下文用量或配置提示',
  tool_gate:'查询或收紧工具，刷新共享目录',ledger:'查看台账配置摘要',local_tools:'轻量工具目录',templates:'模板清单与摘要',
}
function narrow(spec) {
  const { name } = spec, app = name === settings
  const keys = [...PEER_FIELDS[name], ...(app ? ['profile'] : [])]
  const schema = structuredClone(spec.parameters)
  schema.properties = Object.fromEntries(keys.filter(k => schema.properties[k]).map(k => [k, schema.properties[k]]))
  if (schema.required) schema.required = schema.required.filter(k => keys.includes(k))
  if (PEER_ACTIONS[name]) schema.properties.action = { type: 'string', enum: [...PEER_ACTIONS[name], ...(app ? ['main_profile', 'space_extension'] : [])] }
  if (name === 'workspaces_create') {
    schema.properties.isolationMode = { type: 'string', enum: ['isolated'] }
    for (const k of ['ledger', 'isolationOptions', 'startAfterCreate']) delete schema.properties[k]
  }
  if (name === 'workspaces_update') schema.properties.addDirectMcp = { type: 'object', properties: { serverName: { type: 'string' }, fromMain: { type: 'boolean', description: '必须为 true；自定义命令请用 space_extension' } }, required: ['serverName', 'fromMain'] }
  if (schema.properties.spaceId) schema.properties.spaceId.description = 'self 指本空间，其他空间传 ID。' + (app || name === 'workspaces_sessions' || name === 'workspaces_list' ? 'main 指主档案。' : '')
  if (schema.properties.autoStart) schema.properties.autoStart.description = '需要运行态时默认不唤醒；磁盘检索不启动空间。'
  if (app) {
    schema.properties.settingId.description = '空间语言和显示设置，例如 locale 或 ui-theme。主端使用 profile.name。'
    schema.properties.settingConfig.description = '例如 {mode:"dark"}；不支持权限与凭据。'
  }
  schema.additionalProperties = false
  return { ...spec, parameters: schema, description: `${labels[name.slice(11)]}。经独立大厅逐次人工确认；不代审批、不传密钥。` }
}

function extraDefinition(name, invoke) {
  return {
    name,
    description: PEER_EXTRA_DESCRIPTIONS[name],
    parameters: structuredClone(PEER_EXTRA_SCHEMAS[name]),
    execute: (args, exec) => invoke(name, args || {}, exec),
  }
}

function safeRecord(policy) {
  try { return policy?.getSpaceRecord?.() || null } catch { return null }
}

export function installPeerClient({ ctx, policy, getRoles, transport = callPeer, extraSpecs = null }) {
  const tools = ctx.get?.('tools') || ctx.tools
  const pending = new Map(), off = []
  let dispose = () => {}
  let rows = new Map()
  const can = (exec, sid) => {
    const agentSid = exec?.agent?.session?.id || exec?.agent?.session?.header?.id
    const record = policy.getSpaceRecord(), roles = getRoles()
    return !!sid && agentSid === sid && record?.id === policy.spaceId && full(record) && !policy.safeMode &&
      !exec.signal?.aborted && typeof roles?.getRolePolicy === 'function' && !roles.getRolePolicy(sid)
  }
  const check = ({ requestId, sessionId, digest, phase }) => {
    const row = pending.get(requestId)
    if (!row || row.sid !== sessionId || row.digest !== digest || row.phase !== phase || !can(row.exec, row.sid)) return false
    if (phase === 'prepare') row.phase = 'commit'
    else pending.delete(requestId)
    return true
  }
  async function invoke(tool, args, exec) {
    const sid = exec?.agent?.session?.id || exec?.agent?.session?.header?.id
    if (!can(exec, sid) || !rows.has(tool)) return failure(inactive)
    const requestId = randomUUID()
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    try {
      const result = await guardedExecution({
        mainHome: policy.mainHome, sourceId: policy.spaceId, sessionId: sid, tool, args: input,
        execute: async () => {
          if (!(tool === settings && profileRequest(input))) {
            if (isExtraPeerTool(tool)) peerExtraPlan(tool, input, policy.spaceId)
            else peerPlan(tool, input, policy.spaceId)
          }
          const request = { tool, args: structuredClone(input), sessionId: sid, requestId }
          pending.set(requestId, { sid, digest: fingerprint(request), exec, phase: 'prepare' })
          try {
            const result = await transport(policy, request)
            if (!can(exec, sid)) return failure(changed)
            // Permission revoked while the request was in flight: do not deliver success.
            const after = evaluateAccess({ mainHome: policy.mainHome, sourceId: policy.spaceId, sessionId: sid, tool, args: input })
            if (!after.allow) return failure(after.text)
            return result?.ok === true ? result : failure(result?.error || '未收到有效回执 / Missing receipt')
          } finally { pending.delete(requestId) }
        },
      })
      return result?.ok === false && result.code ? failure(result.text) : result
    } catch (e) {
      return failure(e?.message?.includes('Unsupported peer operation') ? e.message : '请求未完成，请先核对目标 / Check target before retrying')
    }
  }
  const close = () => { pending.clear(); for (const stop of off.splice(0)) stop?.(); dispose() }
  try {
    const record = safeRecord(policy)
    const modern = record && record.instancePolicy !== undefined && record.instancePolicy !== null
    const wanted = [...PEER_TOOLS]
    if (modern) {
      wanted.push('workspaces_resources')
      if (policyOf(record).outbound !== 'self') wanted.push('workspaces_delegate', 'workspaces_delegate_status', 'workspaces_pool_install')
    }
    const built = specs({}, { schemasOnly: true, wanted, extraSpecs })
    rows = built.rows
    dispose = built.dispose
    for (const spec of rows.values()) {
      if (isExtraPeerTool(spec.name)) {
        const def = extraDefinition(spec.name, invoke)
        off.push(tools.register({ name: def.name, description: def.description, parameters: def.parameters, output:spec.output, execute: def.execute }))
      } else {
        off.push(tools.register({ ...narrow(spec), execute: (args, exec) => invoke(spec.name, args || {}, exec) }))
      }
    }
  } catch (e) { close(); throw e }
  return { invoke, check, dispose: close }
}

function scrubToolOutput(tool, raw, decision) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true || typeof raw.data !== 'string') return raw
  try {
    const payload = JSON.parse(raw.data)
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return raw
    scrubPayload(tool, payload, decision.scrub)
    return { ...raw, data: JSON.stringify(payload) }
  } catch { return raw }
}

function handoffRevoked(env, sourceId, sessionId, tool, post, ids) {
  try {
    recordHandoff(env.mainHome, {
      origin: post.delegated ? post.origin : { spaceId: sourceId, sessionId },
      from: { spaceId: sourceId, sessionId },
      tool, action: post.action || '', targets: ids || post.targets || [], reason: 'revoked',
      summary: `${tool} ${post.action || ''}`.trim(),
    })
  } catch {}
}

export function createPeerDispatcher(env) {
  const { rows, dispose } = specs(env, { extraSpecs: env.extraSpecs || null })
  const verify = env.verifySource || (async (spaceId, body) => {
    const result = await callSpaceInternalDelegate({ hostManager: env.hostManager, spaceId, subroute: 'peer-check', body, timeoutMs: 6000 })
    return result.valid === true
  })
  async function dispatch({ sourceId, request, approve }) {
    try {
      const { tool, args, sessionId, requestId } = request || {}
      if (!sessionId || !requestId || !rows.has(tool) || !full(env.registry.get(sourceId))) return failure(inactive)
      const digest = fingerprint(request)
      const valid = phase => verify(sourceId, { requestId, sessionId, digest, phase })
      const isProfile = tool === settings && profileRequest(args || {})
      let plan = null, pre = null
      if (isProfile) {
        pre = evaluateAccess({ registry: env.registry, mainHome: env.mainHome, sourceId, sessionId, tool, args: args || {} })
      } else {
        plan = isExtraPeerTool(tool) ? peerExtraPlan(tool, args, sourceId) : peerPlan(tool, args, sourceId)
        pre = evaluateAccess({ registry: env.registry, mainHome: env.mainHome, sourceId, sessionId, tool, args: plan.args })
      }
      // Deny before prompting the human: forbidden tiers / hidden targets / delegated hand-offs.
      if (!pre.allow) return failure(pre.text)
      if (await valid('prepare') !== true) return failure(changed)
      const approved = async detail => typeof approve === 'function' && await approve(`${tool}\n${detail}`) === true && await valid('commit') === true

      if (isProfile) {
        const profile = { ...args, spaceId: args.spaceId === 'self' ? sourceId : args.spaceId }
        return await executeProfile(env, profile, null, async detail => {
          if (!(await approved(detail))) return false
          // Revocation while waiting for approval: hand the request back instead of executing.
          const post = evaluateAccess({ registry: env.registry, mainHome: env.mainHome, sourceId, sessionId, tool, args: args || {} })
          if (!post.allow) { handoffRevoked(env, sourceId, sessionId, tool, post); return false }
          return true
        })
      }

      const input = plan.args
      const ids = input.spaceIds || (tool === 'workspaces_resources' && input.targetId && input.targetId !== 'pool' ? [input.targetId] : input.spaceId ? [input.spaceId] : [])
      if (ids.includes(sourceId) && (['workspaces_lifecycle', 'workspaces_archive_delete'].includes(tool) || input.autoReload || input.autoReloadRunning)) return failure('请勿在当前请求中中断来源空间 / Do not interrupt the calling workspace')
      const targets = () => ids.map(id => {
        if (['workspaces_sessions', 'workspaces_list'].includes(tool) && id === 'main') return 'main'
        const record = env.registry.get(id), inst = env.hostManager.instances.get(id)
        if (!record || (record.archived && input.action !== 'unarchive') || (plan.write && (record.isolationOptions?.controlPlaneScope === 'minimal' || inst?.safeMode || inst?.controlPlaneScope === 'minimal'))) throw Error('target')
        return [record, inst?.startedAt || null]
      })
      const before = fingerprint(targets())
      if (!await approved(plan.summary)) return failure(noGrant)
      if (!full(env.registry.get(sourceId)) || before !== fingerprint(targets())) return failure(changed)
      // Re-evaluate after approval: a downgraded tier / new protection / hidden inbound must stop the change.
      const post = evaluateAccess({ registry: env.registry, mainHome: env.mainHome, sourceId, sessionId, tool, args: input })
      if (!post.allow) { handoffRevoked(env, sourceId, sessionId, tool, post, ids); return failure(post.text) }
      const actor = { id: sourceId, sourceId, sessionId, human: false, hall: false, delegated: post.delegated }
      const result = await guardedExecution({
        registry: env.registry, mainHome: env.mainHome, hostManager: env.hostManager,
        sourceId, sessionId, tool, args: input,
        execute: async () => {
          const raw = await rows.get(tool).execute(input, actor)
          return scrubToolOutput(tool, raw, post)
        },
      })
      if (result && result.ok === false && result.code) return failure(result.text)
      return peerResult(tool, result)
    } catch { return failure('管理请求未完成，请核对目标、控制面与会话状态 / Check target, control scope and session') }
  }
  return { dispatch, dispose }
}
