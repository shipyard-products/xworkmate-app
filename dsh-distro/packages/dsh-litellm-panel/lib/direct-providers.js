/**
 * Built-in direct OpenAI-compatible cloud providers aggregated inside dsh-litellm-panel.
 * Replaces default built-in installations of:
 *   - @ai-workspace-lab/dsh-aistudio-cloud-provider (GEMINI_API_KEY)
 *   - @ai-workspace-lab/dsh-nvidia-cloud-provider (NVIDIA_API_KEY)
 *   - @goodandready/dsh-ollama-cloud-provider (OLLAMA_API_KEY)
 *
 * Keys are read strictly from in-memory env (hydrated from Vault KV via dsh-xworkmate-account)
 * and never persisted to plugin state or returned to browser clients.
 */
import { parseModelList, presentModel } from './litellm.js'

const REQUEST_TIMEOUT_MS = 15000

export const DIRECT_PROVIDER_PRESETS = Object.freeze([
  Object.freeze({
    id: 'google-aistudio',
    displayName: 'Google AI Studio',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envKey: 'GEMINI_API_KEY',
    aliasEnvKeys: Object.freeze(['GOOGLE_AI_STUDIO_API_KEY']),
    api: 'openai-completions',
  }),
  Object.freeze({
    id: 'nvidia-nim',
    displayName: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    envKey: 'NVIDIA_API_KEY',
    aliasEnvKeys: Object.freeze([]),
    api: 'openai-completions',
  }),
  Object.freeze({
    id: 'ollama-cloud',
    displayName: 'Ollama Cloud',
    baseUrl: 'https://ollama.com/v1',
    envKey: 'OLLAMA_API_KEY',
    aliasEnvKeys: Object.freeze([]),
    api: 'openai-completions',
  }),
])

export function listDirectProviderConfigs() {
  return DIRECT_PROVIDER_PRESETS
}

export function getDirectProviderPreset(providerId) {
  const id = String(providerId || '').trim().toLowerCase()
  return DIRECT_PROVIDER_PRESETS.find(preset => preset.id === id) || null
}

export function resolveDirectProviderKey(preset, env = process.env) {
  if (!preset) return null
  const candidates = [preset.envKey, ...(preset.aliasEnvKeys || [])]
  for (const name of candidates) {
    const val = typeof env[name] === 'string' ? env[name].trim() : ''
    if (val) return val
  }
  return null
}

export async function fetchDirectProviderCatalog(preset, apiKey, fetchImpl = globalThis.fetch) {
  if (!preset) throw Object.assign(new Error('未知的直连云供应商'), { status: 400 })
  if (!apiKey) {
    throw Object.assign(
      new Error(`未检测到 ${preset.envKey}。请先在 Vault KV 同步卡片写入 ${preset.envKey}。`),
      { status: 400 },
    )
  }
  const url = `${preset.baseUrl.replace(/\/+$/, '')}/models`
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(
      new Error(`${preset.displayName} 拒绝了当前 ${preset.envKey}（HTTP ${response.status}）`),
      { status: 400 },
    )
  }
  if (!response.ok) {
    throw Object.assign(
      new Error(`读取 ${preset.displayName} 模型目录失败：HTTP ${response.status}`),
      { status: 400 },
    )
  }
  const payload = await response.json()
  const rows = parseModelList(payload)
  const seen = new Set()
  const catalog = []
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id || seen.has(row.id)) continue
    seen.add(row.id)
    catalog.push(presentModel({
      id: row.id,
      ownedBy: preset.id,
    }))
  }
  return catalog
}

export function mergeDirectProvider(inherited, current, spec) {
  const { preset, modelIds, models } = spec
  const ids = [...new Set((modelIds || []).filter(id => typeof id === 'string' && id))]
  const base = { ...(inherited || {}), ...(current || {}) }
  const providers = {
    ...(inherited && inherited.providers || {}),
    ...(current && current.providers || {}),
  }
  if (ids.length === 0) {
    delete providers[preset.id]
    return { ...base, providers }
  }
  const prev = providers[preset.id] && typeof providers[preset.id] === 'object' ? providers[preset.id] : {}
  const prevModels = Array.isArray(prev.models) ? prev.models : []
  const byId = new Map(
    (Array.isArray(models) ? models : []).filter(row => row && typeof row.id === 'string').map(row => [row.id, row]),
  )
  providers[preset.id] = {
    ...prev,
    api: preset.api || 'openai-completions',
    baseURL: preset.baseUrl,
    apiKeyEnv: preset.envKey,
    displayName: preset.displayName,
    compat: {
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      ...(prev.compat || {}),
    },
    models: ids.map((id) => {
      const existing = prevModels.find(m => m && m.id === id)
      const info = byId.get(id)
      const model = existing ? { ...existing, id } : { id }
      if (info && Number.isInteger(info.contextWindow) && info.contextWindow > 0) model.contextWindow = info.contextWindow
      if (info && Number.isInteger(info.maxTokens) && info.maxTokens > 0) model.maxTokens = info.maxTokens
      return model
    }),
  }
  return { ...base, providers }
}

export async function applyDirectProvider(editor, spec) {
  const { preset, modelIds } = spec
  const ids = (modelIds || []).filter(id => typeof id === 'string' && id)
  if (!editor || typeof editor.entries !== 'function' || typeof editor.edit !== 'function') {
    return {
      applied: false,
      reason: `当前配置档没有 configEditor，未自动写入 ${preset.displayName}（${ids.length} 个模型）。`,
    }
  }
  const entries = editor.entries() || []
  const entry = entries.find(item => item && item.options && item.options.id === 'llm-pi-ai')
  if (!entry) {
    return {
      applied: false,
      reason: `没有找到 llm-pi-ai 条目，${preset.displayName} 未写入对话配置。`,
    }
  }
  await editor.edit(entry, (current, inherited) => mergeDirectProvider(inherited, current, spec))
  return { applied: true, providerId: preset.id, modelCount: ids.length }
}

export function publicDirectProviders(state, env = process.env) {
  const savedMap = state && state.directProviders && typeof state.directProviders === 'object'
    ? state.directProviders
    : {}
  return DIRECT_PROVIDER_PRESETS.map((preset) => {
    const saved = savedMap[preset.id] && typeof savedMap[preset.id] === 'object' ? savedMap[preset.id] : {}
    return {
      id: preset.id,
      displayName: preset.displayName,
      baseUrl: preset.baseUrl,
      envKey: preset.envKey,
      keyConfigured: Boolean(resolveDirectProviderKey(preset, env)),
      enabled: saved.enabled === true,
      enabledModelIds: Array.isArray(saved.enabledModelIds)
        ? saved.enabledModelIds.filter(id => typeof id === 'string' && id)
        : [],
      catalog: Array.isArray(saved.catalog)
        ? saved.catalog.filter(row => row && typeof row.id === 'string').map(presentModel)
        : [],
      syncedAt: typeof saved.syncedAt === 'string' ? saved.syncedAt : null,
    }
  })
}
