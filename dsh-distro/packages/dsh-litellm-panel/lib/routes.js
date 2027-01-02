/**
 * One loopback route. The browser sends an op; disk and process work stay here.
 */
import { isLoopback, readBody, send } from './loopback.js'
import { applyProvider, fetchCatalog, fetchGatewayMcp, fetchSkillHub, fetchSpend, normalizeBaseUrl, pingGateway, presentModel } from './litellm.js'
import {
  applyDirectProvider,
  fetchDirectProviderCatalog,
  getDirectProviderPreset,
  publicDirectProviders,
  resolveDirectProviderKey,
} from './direct-providers.js'
import { denyReason, normalizeServer, probeServer, redactServer, redactUrl, withGatewayKey } from './mcp.js'
import {
  attributeSpend,
} from './spend.js'
import { applyUpdate, packageVersion, releaseStatus } from './release.js'
import { KEY_ENV, publishKey } from './store.js'
import {
  findGitRoot,
  assertCanInstall,
  installGitSkills,
  installHttpSkill,
  previewSkill,
  scanSkills,
  setHubSkillsActive,
  setSkillEnabled,
  uninstallHubSkill,
} from './skills.js'

export const ROUTE_PATH = '/litellm-panel'
export const USAGE_ROUTE_PATH = '/litellm-panel/usage'
export const VAULT_ROUTE_PATH = '/litellm-panel/vault'

export function createVaultHandler(deps) {
  return function vaultHandler(req, res) {
    handlePersonalVault(req, res, deps).catch((err) => {
      if (!res.headersSent) send(res, statusOf(err), { ok: false, error: messageOf(err) })
    })
  }
}

function canApplyVaultSecretToRuntime(req, verifiedSso) {
  if (isLoopback(req)) return true
  if (process.env.DSH_WORKSPACES_MODE === 'space') return true
  if (verifiedSso && verifiedSso.authenticated === true && (verifiedSso.role === 'admin' || verifiedSso.role === 'operator')) {
    return true
  }
  return false
}

async function runVaultOp(req, res, deps, op, body, verifiedSso) {
  if (typeof deps.invokeCloudSync !== 'function') {
    send(res, 503, { ok: false, error: '当前环境未挂载 Vault KV 账号同步服务' })
    return
  }
  const env = normalizeVaultEnv(body.env)
  const category = 'cli'
  const actorEmail = verifiedSso?.email
    || (typeof req.headers?.['x-xworkmate-user-email'] === 'string' ? req.headers['x-xworkmate-user-email'].trim() : '')
    || 'account'
  const allowRuntimeMutation = canApplyVaultSecretToRuntime(req, verifiedSso)

  if (op === 'vault.list') {
    const result = await deps.invokeCloudSync('xworkmate.vault.secret.list', { env, category }, req)
    const keys = Array.isArray(result?.keys)
      ? result.keys.filter(k => typeof k === 'string' && k.trim())
      : Array.isArray(result?.items)
        ? result.items.map(it => it?.key).filter(k => typeof k === 'string' && k.trim())
        : []
    send(res, 200, {
      ok: true,
      env,
      category,
      actorEmail,
      vaultPath: typeof result?.vaultPath === 'string' ? result.vaultPath : '',
      keys,
      items: Array.isArray(result?.items) ? result.items.map(it => ({
        key: String(it?.key || ''),
        configured: Boolean(it?.configured !== false),
        updatedAt: typeof it?.updatedAt === 'string' ? it.updatedAt : null,
      })).filter(it => it.key) : keys.map(k => ({ key: k, configured: true, updatedAt: null })),
    })
    return
  }

  const keyName = normalizeVaultKeyName(body.key)
  if (op === 'vault.delete') {
    const result = await deps.invokeCloudSync('xworkmate.vault.secret.delete', { env, category, key: keyName }, req)
    let runtimeSynced = false
    if (allowRuntimeMutation && typeof deps.onVaultSecretDelete === 'function') {
      await deps.onVaultSecretDelete(keyName)
      runtimeSynced = true
    }
    send(res, 200, {
      ok: true,
      env,
      category,
      key: keyName,
      actorEmail,
      runtimeSynced,
      vaultPath: typeof result?.vaultPath === 'string' ? result.vaultPath : '',
    })
    return
  }

  const rawValue = typeof body.value === 'string' ? body.value.trim() : ''
  if (!rawValue) {
    send(res, 400, { ok: false, error: '请输入要写入 Vault KV 的 API Key 值' })
    return
  }
  const result = await deps.invokeCloudSync('xworkmate.vault.secret.put', {
    env,
    category,
    key: keyName,
    value: rawValue,
  }, req)
  let runtimeSynced = false
  if (allowRuntimeMutation && typeof deps.onVaultSecretSync === 'function') {
    await deps.onVaultSecretSync(keyName, rawValue)
    runtimeSynced = true
  }
  const keyMeta = classifyGoogleKeyFormat(keyName, rawValue)
  send(res, 200, {
    ok: true,
    env,
    category,
    key: keyName,
    actorEmail,
    configured: true,
    runtimeSynced,
    vaultPath: typeof result?.vaultPath === 'string' ? result.vaultPath : '',
    ...(keyMeta || {}),
  })
}

/**
 * Dedicated personal Vault KV endpoint (`/litellm-panel/vault`).
 * Accessible by Desktop loopback OR any authenticated Cloud-Web SSO role (`tenant`, `admin`, `operator`).
 * Strict tenant isolation is enforced both by xworkmate-bridge (env/tenant/account scope)
 * and here (never echoes plaintext values; never mutates shared host process.env for non-admin Cloud-Web tenants).
 */
export async function handlePersonalVault(req, res, deps) {
  const remoteAddr = req.socket && req.socket.remoteAddress
  const isLoopbackPeer = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1'
  const verifiedSso = req[Symbol.for('xworkmate.cloudSsoSession')]
  const isVerifiedCloudUser = Boolean(isLoopbackPeer && verifiedSso && verifiedSso.authenticated === true)
  const isCloudEdition = (process.env.XWORKMATE_RUNTIME_EDITION ?? '').trim().toLowerCase() === 'cloud-web'
    || (process.env.DSH_ACCOUNTS_SSO_ENABLED ?? '').trim().toLowerCase() === 'true'

  if (!isLoopback(req) && !isVerifiedCloudUser) {
    send(res, isCloudEdition ? 401 : 403, { ok: false, error: isCloudEdition ? '需要登录 XWorkmate 账号' : '只接受本机页面' })
    return
  }
  if (req.headers?.['sec-fetch-site'] === 'cross-site') {
    send(res, 403, { ok: false, error: '禁止跨站请求' })
    return
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end()
    return
  }
  if (req.method === 'GET') {
    const url = new URL(req.url || VAULT_ROUTE_PATH, 'http://127.0.0.1')
    const env = url.searchParams.get('env') || 'prod'
    await runVaultOp(req, res, deps, 'vault.list', { env }, verifiedSso)
    return
  }
  if (req.method !== 'POST') {
    send(res, 405, { ok: false, error: '只接受 GET 和 POST' })
    return
  }
  const body = await readBody(req)
  const op = body.op
  if (op !== 'vault.list' && op !== 'vault.put' && op !== 'vault.delete') {
    send(res, 400, { ok: false, error: '不支持的 Vault 操作' })
    return
  }
  await runVaultOp(req, res, deps, op, body, verifiedSso)
}

export function createUsageHandler(deps) {
  return function usageHandler(req, res) {
    handlePersonalUsage(req, res, deps).catch((err) => {
      if (!res.headersSent) send(res, statusOf(err), { ok: false, error: messageOf(err) })
    })
  }
}

/**
 * Read-only personal usage/quota summary endpoint (`GET /litellm-panel/usage`).
 * Returns ONLY the authenticated tenant's own quota/spend summary — NEVER exposes
 * upstream pools, master keys, key issuance, or cross-tenant records.
 */
export async function handlePersonalUsage(req, res, deps) {
  const remoteAddr = req.socket && req.socket.remoteAddress
  const isLoopbackPeer = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1'
  const verifiedSso = req[Symbol.for('xworkmate.cloudSsoSession')]
  const verifiedByReverseSso = (
    (typeof req.headers?.['x-xworkmate-role'] === 'string' && req.headers['x-xworkmate-role'].trim().length > 0)
    || Boolean(verifiedSso && verifiedSso.authenticated === true)
  )
  if (!isLoopback(req) && !(isLoopbackPeer && verifiedByReverseSso)) {
    send(res, 403, { ok: false, error: '只接受本机页面' })
    return
  }
  if (req.headers?.['sec-fetch-site'] === 'cross-site') {
    send(res, 403, { ok: false, error: '禁止跨站请求' })
    return
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end()
    return
  }
  if (req.method !== 'GET') {
    send(res, 405, { ok: false, error: '只接受 GET（个人用量仅只读）' })
    return
  }

  const tenantCtx = typeof deps.getTenantSessionContext === 'function'
    ? deps.getTenantSessionContext()
    : null
  const roleHeader = typeof req.headers?.['x-xworkmate-role'] === 'string'
    ? req.headers['x-xworkmate-role'].trim().toLowerCase()
    : null
  const emailHeader = typeof req.headers?.['x-xworkmate-user-email'] === 'string'
    ? req.headers['x-xworkmate-user-email'].trim()
    : null

  const state = await deps.store.read()
  const gatewayBaseUrl = (
    tenantCtx?.llmGatewayUrl
    || process.env.XWORKMATE_LLM_GATEWAY_URL
    || process.env.LITELLM_BASE_URL
    || state.litellm?.baseUrl
    || ''
  ).trim().replace(/\/+$/, '')
  const key = await resolveKey(deps)

  let quota = {
    tenantId: tenantCtx?.tenantId || process.env.XWORKMATE_TENANT_ID || null,
    userId: tenantCtx?.userId || emailHeader || null,
    role: roleHeader || tenantCtx?.role || 'tenant',
    readOnly: true,
    spendUsd: 0,
    dailySpendUsd: 0,
    maxBudgetUsd: null,
    dailyBudgetUsd: null,
    rpmLimit: null,
    tpmLimit: null,
    allowedModelsCount: 0,
    gatewayReachable: false,
  }

  let allowedGatewayModels = null
  if (gatewayBaseUrl && key && typeof deps.fetch === 'function') {
    try {
      const resp = await deps.fetch(`${gatewayBaseUrl}/key/info`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${key}`,
        },
      })
      if (resp.ok) {
        const payload = await resp.json().catch(() => null)
        const info = (payload && typeof payload === 'object' && payload.info && typeof payload.info === 'object')
          ? payload.info
          : (payload && typeof payload === 'object' ? payload : null)
        if (info) {
          if (Array.isArray(info.models)) {
            allowedGatewayModels = info.models.filter(m => typeof m === 'string' && m.trim()).map(m => m.trim())
          }
          quota = {
            tenantId: typeof info.tenant_id === 'string' ? info.tenant_id : quota.tenantId,
            userId: typeof info.user_id === 'string' ? info.user_id : quota.userId,
            role: quota.role,
            readOnly: true,
            spendUsd: typeof info.spend === 'number' ? info.spend : (typeof info.spend_usd === 'number' ? info.spend_usd : 0),
            dailySpendUsd: typeof info.daily_spend === 'number' ? info.daily_spend : (typeof info.daily_spend_usd === 'number' ? info.daily_spend_usd : 0),
            maxBudgetUsd: typeof info.max_budget === 'number' ? info.max_budget : (typeof info.max_budget_usd === 'number' ? info.max_budget_usd : null),
            dailyBudgetUsd: typeof info.daily_budget === 'number' ? info.daily_budget : (typeof info.daily_budget_usd === 'number' ? info.daily_budget_usd : null),
            rpmLimit: typeof info.rpm_limit === 'number' ? info.rpm_limit : null,
            tpmLimit: typeof info.tpm_limit === 'number' ? info.tpm_limit : null,
            allowedModelsCount: Array.isArray(info.models) ? info.models.length : 0,
            gatewayReachable: true,
          }
        }
      }
    } catch {
      // Gateway unreachable: return safe zeroed/offline summary without leaking secrets or stack traces.
    }
  }

  let catalogRows = Array.isArray(state.litellm?.catalog) ? state.litellm.catalog : []
  if (catalogRows.length === 0 && gatewayBaseUrl && key && state.litellm?.enabled !== false && typeof deps.fetch === 'function') {
    try {
      const fetchedCatalog = await fetchCatalog(gatewayBaseUrl, key, deps.fetch)
      if (Array.isArray(fetchedCatalog)) catalogRows = fetchedCatalog
    } catch {
      // Ignore upstream catalog fetch failures; keep read-only summary available.
    }
  }

  const WILDCARD_MODEL_GRANTS = new Set(['*', 'all', 'all-proxy-models', 'all-team-models'])
  const hasWildcardGrant = Boolean(
    allowedGatewayModels && allowedGatewayModels.some((m) => WILDCARD_MODEL_GRANTS.has(m.toLowerCase())),
  )
  const gatewayAllowEntries = allowedGatewayModels && allowedGatewayModels.length > 0 && !hasWildcardGrant
    ? allowedGatewayModels
    : null
  const matchesGatewayGrant = (modelId) => {
    if (!gatewayAllowEntries) return true
    for (const entry of gatewayAllowEntries) {
      if (entry === modelId) return true
      if (entry.endsWith('/*') && modelId.startsWith(entry.slice(0, -1))) return true
      if (entry.endsWith('*') && modelId.startsWith(entry.slice(0, -1))) return true
    }
    return false
  }

  const enabledModelSet = new Set(
    Array.isArray(state.litellm?.enabledModelIds)
      ? state.litellm.enabledModelIds.filter(id => typeof id === 'string' && id)
      : [],
  )

  let visibleCatalog = catalogRows.filter((row) => row && typeof row.id === 'string')
  if (enabledModelSet.size > 0) {
    visibleCatalog = visibleCatalog.filter((row) => enabledModelSet.has(row.id))
  }
  if (gatewayAllowEntries) {
    visibleCatalog = visibleCatalog.filter((row) => matchesGatewayGrant(row.id))
  }
  const readonlyModels = visibleCatalog.map((row) => {
    const model = presentModel(row)
    return {
      id: model.id,
      ownedBy: model.ownedBy || state.litellm?.providerId || 'litellm',
      contextWindow: model.contextWindow ?? null,
      maxTokens: model.maxTokens ?? null,
      supportsReasoning: Boolean(model.supportsReasoning),
      input: Array.isArray(model.input) ? model.input : null,
    }
  })

  if ((quota.allowedModelsCount === 0 || hasWildcardGrant) && readonlyModels.length > 0) {
    quota = { ...quota, allowedModelsCount: readonlyModels.length }
  }

  let readonlySkills = []
  try {
    const skillMap = new Map()
    const scanTargets = [await skillOptions(deps)]
    const hostDshHome = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
    if (hostDshHome && hostDshHome !== deps.home) {
      scanTargets.push({ home: hostDshHome, agentsHome: deps.agentsHome })
    }
    for (const target of scanTargets) {
      const scanned = await scanSkills(target)
      for (const skill of scanned.skills) {
        if (!skillMap.has(skill.name)) {
          skillMap.set(skill.name, {
            name: skill.name,
            source: skill.source,
            kind: skill.kind,
            description: skill.description || '',
            enabled: skill.enabled !== false,
          })
        }
      }
    }
    readonlySkills = [...skillMap.values()].sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    readonlySkills = []
  }

  let safeBaseUrl = ''
  if (gatewayBaseUrl) {
    try {
      safeBaseUrl = redactUrl(gatewayBaseUrl)
    } catch {
      safeBaseUrl = ''
    }
  }

  const resources = {
    litellm: {
      enabled: state.litellm?.enabled !== false,
      providerId: state.litellm?.providerId || 'litellm',
      baseUrl: safeBaseUrl,
      keyConfigured: Boolean(key),
      gatewayReachable: quota.gatewayReachable,
      syncedAt: state.litellm?.syncedAt || null,
      modelCount: readonlyModels.length,
    },
    models: readonlyModels,
    mcpServers: Array.isArray(state.mcpServers)
      ? state.mcpServers.map((server) => redactServer(server, deps.supervisor))
      : [],
    directProviders: publicDirectProviders(state),
    skills: readonlySkills,
  }

  send(res, 200, {
    ok: true,
    mode: quota.role === 'admin' || quota.role === 'operator' ? 'admin' : 'tenant-readonly',
    usage: quota,
    resources,
  })
}

export function createHandler(deps) {
  return function handler(req, res) {
    handle(req, res, deps).catch((err) => {
      if (!res.headersSent) send(res, statusOf(err), { ok: false, error: messageOf(err) })
    })
  }
}

export async function handle(req, res, deps) {
  const remoteAddr = req.socket && req.socket.remoteAddress
  const isLoopbackPeer = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1'
  const verifiedSso = req[Symbol.for('xworkmate.cloudSsoSession')]
  const isVerifiedCloudAdmin = Boolean(
    isLoopbackPeer
    && verifiedSso
    && verifiedSso.authenticated === true
    && (verifiedSso.role === 'admin' || verifiedSso.role === 'operator'),
  )
  if (!isLoopback(req) && !isVerifiedCloudAdmin) {
    send(res, 403, { ok: false, error: '只接受本机页面' })
    return
  }
  try {
    const url = new URL(req.url || ROUTE_PATH, 'http://127.0.0.1')
    if (req.method === 'GET' || req.method === 'HEAD') {
      const op = url.searchParams.get('op') || 'state'
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end()
        return
      }
      if (op === 'state') {
        send(res, 200, await statePayload(deps))
        return
      }
      if (op === 'preview') {
        const scanned = await scan(deps)
        send(res, 200, { ok: true, preview: await previewSkill(scanned, url.searchParams.get('name') || '') })
        return
      }
      if (op === 'spend') {
        send(res, 200, await spendPayload(deps, url.searchParams))
        return
      }
      if (op === 'litellm.ping') {
        send(res, 200, await pingPayload(deps))
        return
      }
      if (op === 'plugin.version') {
        send(res, 200, await releaseStatus(releaseOptions(deps)))
        return
      }
      send(res, 404, { ok: false, error: '没有这个操作' })
      return
    }
    if (req.method !== 'POST') {
      send(res, 405, { ok: false, error: '只接受 GET 和 POST' })
      return
    }
    const body = await readBody(req)
    const op = body.op
    if (op === 'litellm.key') {
      await deps.store.writeKey(body.apiKey)
      const key = await resolveKey(deps)
      if (key) await rememberKey(deps, key)
      if (key) await refreshGatewayKeys(deps, key)
      send(res, 200, { ok: true, keySaved: Boolean(key) })
      return
    }
    if (op === 'litellm.sync') {
      const baseUrl = normalizeBaseUrl(body.baseUrl || (await deps.store.read()).litellm.baseUrl)
      const key = await acceptKey(deps, body)
      const catalog = await fetchCatalog(baseUrl, key, deps.fetch)
      const state = await deps.store.update((current) => ({
        ...current,
        litellm: { ...current.litellm, baseUrl, catalog, syncedAt: new Date().toISOString() },
      }))
      await refreshGatewayKeys(deps, key)
      send(res, 200, { ok: true, litellm: publicLitellm(state, key) })
      return
    }
    if (op === 'litellm.save') {
      const current = await deps.store.read()
      const baseUrl = normalizeBaseUrl(body.baseUrl || current.litellm.baseUrl)
      const providerId = String(body.providerId || current.litellm.providerId || 'litellm')
      const modelIds = Array.isArray(body.modelIds) ? body.modelIds.filter(id => typeof id === 'string') : []
      const state = await deps.store.update((snapshot) => ({
        ...snapshot,
        litellm: { ...snapshot.litellm, baseUrl, providerId, enabledModelIds: modelIds },
      }))
      let applied = null
      if (body.apply === true) {
        const key = await resolveKey(deps)
        if (key) await rememberKey(deps, key)
        const liveIds = state.litellm.enabled === false ? [] : modelIds
        applied = await applyGateway(deps, state, liveIds)
      }
      send(res, 200, { ok: true, litellm: publicLitellm(state, await resolveKey(deps)), applied })
      return
    }
    if (op === 'litellm.enabled') {
      const current = await deps.store.read()
      const enabled = body.enabled !== false
      const baseUrl = body.baseUrl ? normalizeBaseUrl(body.baseUrl) : current.litellm.baseUrl
      if (!enabled) {
        const state = await deps.store.update((snapshot) => ({
          ...snapshot,
          litellm: { ...snapshot.litellm, enabled: false, baseUrl },
        }))
        await reconcile(deps, state)
        const applied = await applyGateway(deps, state, [])
        await setHubSkillsActive(await skillOptions(deps), state.hub, false)
        send(res, 200, { ok: true, litellm: publicLitellm(state, await resolveKey(deps)), applied })
        return
      }
      const key = await acceptKey(deps, body)
      const catalog = await fetchCatalog(baseUrl, key, deps.fetch)
      const modelIds = catalog.map(row => row.id)
      const state = await deps.store.update((snapshot) => ({
        ...snapshot,
        litellm: {
          ...snapshot.litellm,
          enabled: true,
          baseUrl,
          catalog,
          syncedAt: new Date().toISOString(),
          enabledModelIds: modelIds,
        },
      }))
      await reconcile(deps, state)
      const applied = await applyGateway(deps, state, modelIds)
      await setHubSkillsActive(await skillOptions(deps), state.hub, true)
      send(res, 200, { ok: true, litellm: publicLitellm(state, key), applied })
      return
    }
    if (op === 'mcp.pull') {
      const state = await deps.store.read()
      const key = await acceptKey(deps, body)
      const servers = await fetchGatewayMcp(state.litellm.baseUrl, key, deps.fetch)
      send(res, 200, { ok: true, servers })
      return
    }
    if (op === 'mcp.save') {
      const current = await deps.store.read()
      const previous = current.mcpServers.find(server => server.serverName === body.serverName)
      const key = await acceptKey(deps, {})
      const offered = (await fetchGatewayMcp(current.litellm.baseUrl, key, deps.fetch))
        .find(item => item.serverName === body.serverName)
      if (!offered) throw Object.assign(new Error('网关没有把这个 MCP 服务器分发给这把钥匙'), { status: 404 })
      const server = withGatewayKey(normalizeServer({ ...offered, enabled: body.enabled !== false }, previous), key)
      const state = await deps.store.update((snapshot) => {
        const others = snapshot.mcpServers.filter(item => item.serverName !== server.serverName)
        return { ...snapshot, mcpServers: [...others, server] }
      })
      touch(deps, state)
      await reconcile(deps, state)
      send(res, 200, { ok: true, server: redactServer(server, deps.supervisor) })
      return
    }
    if (op === 'mcp.probe') {
      const current = await deps.store.read()
      const server = current.mcpServers.find(item => item.serverName === body.serverName)
      if (!server) {
        send(res, 404, { ok: false, error: '没有这个 MCP 服务器' })
        return
      }
      const result = await probeServer(server, { fetchImpl: deps.fetch })
      send(res, 200, { ok: true, tools: result.tools, notice: result.notice || '' })
      return
    }
    if (op === 'mcp.delete') {
      const state = await deps.store.update((snapshot) => ({
        ...snapshot,
        mcpServers: snapshot.mcpServers.filter(server => server.serverName !== body.serverName),
      }))
      touch(deps, state)
      await reconcile(deps, state)
      send(res, 200, { ok: true })
      return
    }
    if (op === 'mcp.enabled' || op === 'mcp.tools') {
      const state = await deps.store.update((snapshot) => ({
        ...snapshot,
        mcpServers: snapshot.mcpServers.map((server) => {
          if (server.serverName !== body.serverName) return server
          if (op === 'mcp.enabled') return { ...server, enabled: body.enabled !== false }
          const disabledTools = Array.isArray(body.disabledTools) ? body.disabledTools.filter(name => typeof name === 'string') : []
          return { ...server, disabledTools }
        }),
      }))
      touch(deps, state)
      if (op === 'mcp.enabled') await reconcile(deps, state)
      send(res, 200, { ok: true, mcpServers: state.mcpServers.map(server => redactServer(server, deps.supervisor)) })
      return
    }
    if (op === 'skill.enabled') {
      const scanned = await setSkillEnabled(await skillOptions(deps), String(body.name || ''), body.enabled === true)
      send(res, 200, { ok: true, skills: publicSkills(scanned) })
      return
    }
    if (op === 'hub.pull') {
      const state = await deps.store.read()
      const key = await acceptKey(deps, body)
      const skills = await fetchSkillHub(state.litellm.baseUrl, key, deps.fetch)
      send(res, 200, { ok: true, skills })
      return
    }
    if (op === 'hub.install') {
      const names = Array.isArray(body.names) ? body.names.filter(name => typeof name === 'string') : []
      if (names.length === 0) throw Object.assign(new Error('没有选中的技能'), { status: 400 })
      const options = await skillOptions(deps)
      const scanned = await scanSkills(options)
      const current = await deps.store.read()
      assertCanInstall(scanned.skills, current.hub, names)
      // The source always comes from the gateway's own list, never from the request.
      const offered = await fetchSkillHub(current.litellm.baseUrl, await acceptKey(deps, {}), deps.fetch)
      const picked = names.map((name) => {
        const row = offered.find(item => item.name === name)
        if (!row) throw Object.assign(new Error(`网关没有把 ${name} 分发给这把钥匙`), { status: 404 })
        return row
      })
      const records = []
      const gitSources = new Map()
      for (const row of picked) {
        if (row.kind === 'git') gitSources.set(row.url, [...(gitSources.get(row.url) || []), row.name])
        else records.push(await installHttpSkill(options, row, deps.fetch))
      }
      for (const [url, skillNames] of gitSources) records.push(...await installGitSkills(options, url, skillNames, deps))
      const state = await deps.store.update((snapshot) => ({
        ...snapshot,
        hub: mergeHub(snapshot.hub, records),
      }))
      send(res, 200, { ok: true, hub: state.hub, skills: publicSkills(await scan(deps)) })
      return
    }
    if (op === 'hub.update' || op === 'hub.uninstall') {
      const name = String(body.name || '')
      const current = await deps.store.read()
      const record = current.hub.find(item => item.name === name)
      if (!record) {
        send(res, 404, { ok: false, error: '这个技能不是从资源中心安装的' })
        return
      }
      if (op === 'hub.uninstall') {
        await uninstallHubSkill(await skillOptions(deps), record)
        const state = await deps.store.update((snapshot) => ({
          ...snapshot,
          hub: snapshot.hub.filter(item => item.name !== name),
        }))
        send(res, 200, { ok: true, hub: state.hub, skills: publicSkills(await scan(deps)) })
        return
      }
      const options = await skillOptions(deps)
      const records = record.kind === 'git'
        ? await installGitSkills(options, record.url, [record.name], deps)
        : [await installHttpSkill(options, { name: record.name, url: record.url }, deps.fetch)]
      const state = await deps.store.update((snapshot) => ({
        ...snapshot,
        hub: mergeHub(snapshot.hub, records),
      }))
      send(res, 200, { ok: true, hub: state.hub })
      return
    }
    if (op === 'plugin.update') {
      send(res, 200, await applyUpdate(releaseOptions(deps)))
      return
    }
    if (op === 'spend.observe') {
      const state = await deps.store.update((snapshot) => ({ ...snapshot, observeModelCalls: body.enabled !== false }))
      touch(deps, state)
      send(res, 200, { ok: true, observeModelCalls: state.observeModelCalls })
      return
    }
    if (op === 'direct.sync') {
      const preset = getDirectProviderPreset(body.providerId)
      if (!preset) {
        send(res, 400, { ok: false, error: '未知的直连云供应商' })
        return
      }
      const apiKey = resolveDirectProviderKey(preset)
      const catalog = await fetchDirectProviderCatalog(preset, apiKey, deps.fetch)
      const state = await deps.store.update((snapshot) => {
        const prev = (snapshot.directProviders && snapshot.directProviders[preset.id]) || {}
        return {
          ...snapshot,
          directProviders: {
            ...(snapshot.directProviders || {}),
            [preset.id]: {
              enabled: prev.enabled === true,
              enabledModelIds: Array.isArray(prev.enabledModelIds) ? prev.enabledModelIds : [],
              catalog,
              syncedAt: new Date().toISOString(),
            },
          },
        }
      })
      send(res, 200, { ok: true, directProviders: publicDirectProviders(state) })
      return
    }
    if (op === 'direct.save' || op === 'direct.disable') {
      const preset = getDirectProviderPreset(body.providerId)
      if (!preset) {
        send(res, 400, { ok: false, error: '未知的直连云供应商' })
        return
      }
      const modelIds = op === 'direct.disable'
        ? []
        : (Array.isArray(body.modelIds) ? body.modelIds.filter(id => typeof id === 'string' && id) : [])
      const state = await deps.store.update((snapshot) => {
        const prev = (snapshot.directProviders && snapshot.directProviders[preset.id]) || {}
        return {
          ...snapshot,
          directProviders: {
            ...(snapshot.directProviders || {}),
            [preset.id]: {
              enabled: modelIds.length > 0,
              enabledModelIds: modelIds,
              catalog: Array.isArray(prev.catalog) ? prev.catalog : [],
              syncedAt: prev.syncedAt || null,
            },
          },
        }
      })
      const saved = (state.directProviders && state.directProviders[preset.id]) || {}
      const applied = body.apply === false
        ? null
        : await applyDirectProvider(deps.editor, {
            preset,
            modelIds,
            models: Array.isArray(saved.catalog) ? saved.catalog : [],
          })
      send(res, 200, { ok: true, directProviders: publicDirectProviders(state), applied })
      return
    }
    if (op === 'vault.list' || op === 'vault.put' || op === 'vault.delete') {
      await runVaultOp(req, res, deps, op, body, verifiedSso)
      return
    }
    send(res, 404, { ok: false, error: '没有这个操作' })
  } catch (err) {
    if (!res.headersSent) send(res, statusOf(err), { ok: false, error: messageOf(err) })
  }
}

const VAULT_ALLOWED_ENVS = new Set(['prod', 'uat'])
const VAULT_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/

function classifyGoogleKeyFormat(keyName, rawValue) {
  if (keyName !== 'GEMINI_API_KEY' && keyName !== 'GOOGLE_AI_STUDIO_API_KEY') return null
  if (rawValue.startsWith('AIza')) {
    return {
      keyFormat: 'ai-studio',
      notice: '已识别为 Google AI Studio Key（AIza...），已同步写入 Vault KV 并立即生效。',
    }
  }
  if (rawValue.startsWith('AQ.')) {
    return {
      keyFormat: 'vertex-express',
      notice: '已识别为 Vertex AI Express Key（AQ.A...）：已自动路由至 LiteLLM 网关或 Vertex AI Express Mode，不再直连 Google AI Studio。',
    }
  }
  return {
    keyFormat: 'unknown',
    warning: '未识别为标准 Google AI Studio Key（通常以 AIza 开头），已写入 Vault KV 与运行态；若调用报 401，请确认密钥来源。',
  }
}

function normalizeVaultEnv(raw) {
  const value = String(raw || 'prod').trim().toLowerCase()
  if (!VAULT_ALLOWED_ENVS.has(value)) {
    throw Object.assign(new Error('Vault 环境仅支持 prod 或 uat'), { status: 400 })
  }
  return value
}

function normalizeVaultKeyName(raw) {
  const value = String(raw || '').trim().toUpperCase()
  if (!VAULT_KEY_RE.test(value)) {
    throw Object.assign(new Error('键名格式无效，请使用大写字母/数字/下划线（例如 OPENAI_API_KEY）'), { status: 400 })
  }
  return value
}

function releaseOptions(deps) {
  return {
    fetch: deps.fetch,
    moduleUrl: deps.moduleUrl,
    current: deps.packageVersion,
    spawn: deps.spawnUpdate,
  }
}

function mergeHub(current, records) {
  const next = current.filter(item => !records.some(record => record.name === item.name))
  return [...next, ...records]
}

async function statePayload(deps) {
  let state = await deps.store.read()
  const key = await resolveKey(deps)
  state = await refreshStoredCatalog(deps, state, key)
  const scanned = await scan(deps)
  return {
    ok: true,
    pluginVersion: deps.packageVersion || packageVersion(),
    observeModelCalls: state.observeModelCalls,
    litellm: publicLitellm(state, key),
    directProviders: publicDirectProviders(state),
    mcpServers: state.mcpServers.map(server => redactServer(server, deps.supervisor)),
    skills: publicSkills(scanned),
    roots: scanned.roots,
    hub: state.hub.map(publicHub),
    guard: Boolean(deps.guard),
  }
}

function publicHub(item) {
  let url
  try {
    url = redactUrl(item.url)
  } catch {
    url = item.url
  }
  return { ...item, url }
}

function catalogLacksModelInfo(catalog) {
  return catalog.some(row => row
    && row.contextWindow == null
    && row.maxTokens == null
    && !row.input
    && row.supportsReasoning == null
    && (row.reasoningEfforts == null || (typeof row.reasoningEfforts === 'object' && Object.keys(row.reasoningEfforts).length === 0)))
}

async function refreshStoredCatalog(deps, state, key) {
  if (!key || state.litellm.enabled === false || !catalogLacksModelInfo(state.litellm.catalog)) return state
  try {
    const catalog = await fetchCatalog(state.litellm.baseUrl, key, deps.fetch)
    if (catalogLacksModelInfo(catalog)) return state
    return await deps.store.update(current => ({
      ...current,
      litellm: { ...current.litellm, catalog, syncedAt: new Date().toISOString() },
    }))
  } catch {
    return state
  }
}

function publicLitellm(state, key) {
  return {
    baseUrl: state.litellm.baseUrl,
    providerId: state.litellm.providerId,
    enabled: state.litellm.enabled !== false,
    enabledModelIds: state.litellm.enabledModelIds,
    catalog: state.litellm.catalog.map(presentModel),
    syncedAt: state.litellm.syncedAt,
    keySaved: Boolean(key),
  }
}

function publicSkills(scanned) {
  return scanned.skills.map(skill => ({
    name: skill.name,
    source: skill.source,
    rank: skill.rank,
    kind: skill.kind,
    description: skill.description || '',
    enabled: skill.enabled !== false,
    writable: skill.writable === true,
    error: skill.error || null,
  }))
}

async function skillOptions(deps) {
  const home = deps.home
  const projectRoot = deps.projectRoot || await findGitRoot(deps.cwd || process.cwd())
  return { home, projectRoot, agentsHome: deps.agentsHome }
}

async function scan(deps) {
  return scanSkills(await skillOptions(deps))
}

async function resolveKey(deps) {
  const saved = await deps.store.readKey()
  return saved || process.env[KEY_ENV] || process.env.XWORKMATE_TENANT_VIRTUAL_KEY || null
}

async function refreshGatewayKeys(deps, key) {
  const state = await deps.store.update((snapshot) => ({
    ...snapshot,
    mcpServers: snapshot.mcpServers.map(server => withGatewayKey(server, key)),
  }))
  touch(deps, state)
  await reconcile(deps, state)
  return state
}

async function acceptKey(deps, body) {
  const typed = body && typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (typed) {
    await deps.store.writeKey(typed)
    await rememberKey(deps, typed)
  }
  const key = await resolveKey(deps)
  if (!key) throw Object.assign(new Error('还没有虚拟钥匙。先在 LiteLLM 选项卡填写发给你的 Virtual Key，再同步。'), { status: 400 })
  return key
}

async function rememberKey(deps, key) {
  if (!key) return
  publishKey(key, process.env, { force: true })
  if (typeof deps.onKey === 'function') await deps.onKey(key)
}

function touch(deps, state) {
  if (typeof deps.touch === 'function') deps.touch(state)
}

async function reconcile(deps, state) {
  if (!deps.supervisor) return
  const live = state.litellm && state.litellm.enabled === false ? [] : state.mcpServers
  await deps.supervisor.reconcile(live)
}

function gatewayModels(state, modelIds) {
  const ids = modelIds.filter(id => typeof id === 'string')
  return {
    providerId: state.litellm.providerId || 'litellm',
    baseUrl: state.litellm.baseUrl,
    modelIds: ids,
    models: state.litellm.catalog.filter(row => ids.includes(row.id)).map(presentModel),
  }
}

async function applyGateway(deps, state, modelIds) {
  return applyProvider(deps.editor, gatewayModels(state, modelIds))
}

async function pingPayload(deps) {
  const state = await deps.store.read()
  const enabled = state.litellm.enabled !== false
  if (!enabled) return { ok: true, enabled: false, status: 'off', message: '已关闭' }
  const key = await resolveKey(deps)
  if (!key) return { ok: true, enabled: true, status: 'nokey', message: '还没有虚拟钥匙' }
  try {
    const reached = await pingGateway(state.litellm.baseUrl, key, deps.fetch)
    if (reached.ok) return { ok: true, enabled: true, status: 'on', message: '生效中' }
    return { ok: true, enabled: true, status: 'down', message: `未连通（HTTP ${reached.status}）` }
  } catch {
    return { ok: true, enabled: true, status: 'down', message: '未连通' }
  }
}

async function spendPayload(deps, params) {
  const start = params.get('start') || ''
  const end = params.get('end') || ''
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw Object.assign(new Error('开始日期格式要是 YYYY-MM-DD'), { status: 400 })
  if (end && !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw Object.assign(new Error('结束日期格式要是 YYYY-MM-DD'), { status: 400 })
  const state = await deps.store.read()
  const key = await acceptKey(deps, {})
  const logs = await fetchSpend(state.litellm.baseUrl, key, { start, end }, deps.fetch)
  const traces = await deps.store.readTraces()
  const marks = traces.filter(row => row && row.kind === 'skill')
  const calls = traces.filter(row => row && row.kind !== 'skill')
  const joined = attributeSpend(logs, calls, marks)
  return { ok: true, ...joined, observeModelCalls: state.observeModelCalls }
}

export function guardFrom(servers) {
  return execution => denyReason(servers, execution)
}

function statusOf(err) {
  return err && Number.isInteger(err.status) ? err.status : 500
}

function messageOf(err) {
  if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) return '连接超时'
  return err instanceof Error && err.message ? err.message : '内部错误'
}
