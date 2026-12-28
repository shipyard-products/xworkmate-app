const protocols = new Set(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'])
const keySlot = id => `SPACE_LLM_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`
function endpoint(raw) {
  if (typeof raw === 'string' && /^https?:\/\/[^/]/i.test(raw) && !/[\\?#\s\x00-\x1f]/.test(raw)) {
    try {
      const url = new URL(raw)
      if (!url.username && !url.password && !raw.split('/')[2].includes('@')) return url
    } catch { /* Never reflect a URL that may contain a credential. */ }
  }
  throw new Error('提供商地址无效，请使用不带凭据、查询或片段的 HTTP(S) 地址 / Invalid provider endpoint.')
}

// A saved key is bound to the configured service, including its path.
export function mayReuseKey(existing, requested) {
  if (!existing?.baseURL) return false
  try {
    const saved = endpoint(existing.baseURL)
    const next = endpoint(requested || existing.baseURL)
    return next.href.replace(/\/+$/,'') === saved.href.replace(/\/+$/,'')
  } catch { return false }
}

export function resolveProviderEndpoint({ providers, providerId = '', baseURL = '', api, hasNewKey = false, save = false }) {
  if (typeof providerId !== 'string' || (save && !providerId) || (providerId && !/^[a-z0-9_-]+$/.test(providerId))) {
    throw new Error('提供商 ID 无效 / Invalid provider ID.')
  }
  const rows = Array.isArray(providers) ? providers : []
  const existing = providerId && rows.find(row => row?.id === providerId)
  baseURL = baseURL || existing?.baseURL
  endpoint(baseURL)
  api = api || existing?.api || 'openai-completions'
  if (!protocols.has(api)) throw new Error('不支持此模型协议 / Unsupported provider protocol.')
  const reuseKey = Boolean(existing && hasNewKey !== true)
  if (reuseKey && !mayReuseKey(existing, baseURL)) {
    throw new Error('提供商地址已变化，请重新输入密钥 / Endpoint changed; provide a new key.')
  }
  // Never accept a credential slot from the draft. Keep a previously registered
  // slot only for unchanged endpoints; new writes go to a workspace-owned slot.
  const apiKeyEnv = providerId ? (reuseKey && existing.apiKeyEnv || keySlot(providerId)) : ''
  if ((save || reuseKey) && rows.some(row => row?.id && row.id !== providerId &&
    (row.apiKeyEnv || keySlot(row.id)).toUpperCase() === apiKeyEnv.toUpperCase())) {
    throw new Error('提供商凭据名称冲突，请更换 ID / Credential slot conflict; choose a different ID.')
  }
  return { providerId, baseURL, api, apiKeyEnv, reuseKey }
}

export function discoveryFailure(err) {
  const code=Number(err?.status ?? err?.statusCode)
  if (Number.isInteger(code) && code>=400 && code<600) return `拉取模型失败：HTTP ${code}`
  return ['AbortError','TimeoutError'].includes(err?.name) ? '拉取模型超时 / Model discovery timed out.' : '拉取模型失败，请检查提供商地址、连接和密钥 / Model discovery failed; check endpoint, connection and key.'
}

// Bound the decoded body too: a compressed/streamed response need not declare its size.
async function listing(response) {
  const max = 4 * 1024 * 1024
  if (!response.ok || Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel().catch(() => {})
    throw Object.assign(new Error(), { status: response.status })
  }
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > max) throw new Error()
    chunks.push(chunk)
  }
  const json = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (Array.isArray(json?.data)) return json.data
  if (Array.isArray(json?.models)) return json.models
  if (json?.models && typeof json.models === 'object') return Object.entries(json.models).map(([id, item]) => ({ id, ...item }))
  throw new Error()
}

// No provider lookup, inherited request headers or redirected credentials.
export async function discoverProviderModels({ baseURL, api = 'openai-completions', apiKey, signal }) {
  const base = endpoint(baseURL).href.replace(/\/+$/, '').replace(/\/models$/, '')
  if (!protocols.has(api)) throw new Error('不支持此模型协议 / Unsupported provider protocol.')
  const deadline = AbortSignal.timeout(15000)
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  const google = api === 'google-generative-ai'
  const headers = { accept: 'application/json' }
  let url = `${base}/models`
  if (api === 'anthropic-messages') {
    url = `${base.replace(/\/v1$/, '')}/v1/models?limit=1000`
    headers['anthropic-version'] = '2023-06-01'
    if (key) headers['x-api-key'] = key
  } else if (google) {
    url += '?pageSize=1000'
    if (key) headers['x-goog-api-key'] = key
  } else if (key) headers.authorization = `Bearer ${key}`
  try {
    const response = await fetch(url, { headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline })
    const rows = await listing(response)
    const models = [], seen = new Set()
    const capacity = (...values) => values.find(n => Number.isSafeInteger(n) && n > 0)
    const text = (...values) => values.find(s => typeof s === 'string' && s.trim())?.trim() || ''
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      if (google && Array.isArray(row.supportedGenerationMethods) && !row.supportedGenerationMethods.includes('generateContent')) continue
      let id = text(row.id, row.name)
      if (google) id = id.replace(/^models\//, '')
      if (!id || seen.has(id) || (key && id.includes(key))) continue
      seen.add(id)
      const label = text(row.displayName, row.display_name, google ? id : row.name, id)
      const name = key && label.includes(key) ? id : label
      const contextWindow = capacity(row.contextWindow, row.context_window, row.context_length, row.inputTokenLimit, row.max_input_tokens, row.limit?.context)
      const maxTokens = capacity(row.maxTokens, row.max_tokens, row.maxOutputTokens, row.max_output_tokens, row.outputTokenLimit, row.limit?.output, row.top_provider?.max_completion_tokens)
      models.push({ id, name, ...(contextWindow && { contextWindow }), ...(maxTokens && { maxTokens }) })
    }
    return { ok: true, source: 'http-fallback', models }
  } catch (err) { throw new Error(discoveryFailure(err)) }
}
