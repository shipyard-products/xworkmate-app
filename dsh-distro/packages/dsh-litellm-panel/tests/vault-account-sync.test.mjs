import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../lib/index.js'
import { handle, handlePersonalVault } from '../lib/routes.js'
import { createStore } from '../lib/store.js'

const TRACKED_ENV_KEYS = [
  'LITELLM_API_KEY',
  'DSH_LITELLM_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_AI_STUDIO_API_KEY',
  'NVIDIA_API_KEY',
  'OLLAMA_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'CUSTOM_MY_KEY',
  'XWORKMATE_RUNTIME_EDITION',
  'DSH_WORKSPACES_MODE',
  'DSH_ACCOUNTS_SSO_ENABLED',
]

function snapshotEnv() {
  const saved = {}
  for (const k of TRACKED_ENV_KEYS) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
  return saved
}

function restoreEnv(saved) {
  for (const k of TRACKED_ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
}

function mockRes() {
  let status = 200
  let headers = {}
  const chunks = []
  let doneResolve
  const done = new Promise((resolve) => { doneResolve = resolve })
  return {
    headersSent: false,
    writeHead(code, hdrs = {}) {
      status = code
      headers = hdrs
      this.headersSent = true
    },
    end(payload) {
      if (payload !== undefined) chunks.push(Buffer.from(payload))
      doneResolve()
    },
    async result() {
      await done
      const text = Buffer.concat(chunks).toString('utf8')
      return { status, headers, text, json: text ? JSON.parse(text) : null }
    },
  }
}

async function callHandler(handler, { method = 'GET', url = '/litellm-panel/vault', headers = {}, body, ssoSession } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.socket = { remoteAddress: '127.0.0.1' }
  req.headers = { ...headers }
  if (ssoSession) {
    req[Symbol.for('xworkmate.cloudSsoSession')] = ssoSession
  }
  const res = mockRes()
  const maybePromise = handler(req, res)
  if (method === 'POST' && body !== undefined) {
    await new Promise((r) => setTimeout(r, 2))
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  }
  if (maybePromise && typeof maybePromise.then === 'function') await maybePromise
  return res.result()
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 5))
  }
}

test('handlePersonalVault isolates Cloud-Web tenant Vault ops without leaking plaintext or mutating shared process.env', async () => {
  const savedEnv = snapshotEnv()
  const home = mkdtempSync(join(tmpdir(), 'dsh-litellm-vault-tenant-'))
  try {
    process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
    const store = createStore(home)
    const vaultStore = new Map()
    const rpcCalls = []
    let runtimeSyncedCalled = false

    const deps = {
      home,
      store,
      async invokeCloudSync(method, params) {
        rpcCalls.push({ method, env: params.env, category: params.category, key: params.key })
        const vaultPath = `vault://kv/${params.env}/users/tenant-alpha/acc-1/cli`
        if (method === 'xworkmate.vault.secret.list') {
          return {
            vaultPath,
            keys: [...vaultStore.keys()],
            items: [...vaultStore.keys()].map((k) => ({ key: k, configured: true, updatedAt: '2027-01-02T00:00:00Z' })),
          }
        }
        if (method === 'xworkmate.vault.secret.put') {
          vaultStore.set(params.key, params.value)
          return { ok: true, vaultPath }
        }
        if (method === 'xworkmate.vault.secret.delete') {
          vaultStore.delete(params.key)
          return { ok: true, vaultPath }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      },
      async onVaultSecretSync() {
        runtimeSyncedCalled = true
      },
      async onVaultSecretDelete() {
        runtimeSyncedCalled = true
      },
    }

    const tenantHeaders = {
      host: 'xworkmate-cloud.svc.plus',
      'content-type': 'application/json',
      'x-xworkmate-role': 'tenant',
      'x-xworkmate-user-email': 'tenant@svc.plus',
    }
    const tenantSso = { authenticated: true, role: 'tenant', email: 'tenant@svc.plus' }

    // Unauthenticated cloud-web request -> 401
    const unauth = await callHandler((req, res) => handlePersonalVault(req, res, deps), {
      method: 'GET',
      url: '/litellm-panel/vault?env=prod',
      headers: { host: 'xworkmate-cloud.svc.plus' },
    })
    assert.equal(unauth.status, 401)

    // Cross-site request -> 403
    const crossSite = await callHandler((req, res) => handlePersonalVault(req, res, deps), {
      method: 'GET',
      url: '/litellm-panel/vault?env=prod',
      headers: { ...tenantHeaders, 'sec-fetch-site': 'cross-site' },
      ssoSession: tenantSso,
    })
    assert.equal(crossSite.status, 403)

    // Tenant PUT key -> succeeds, never echoes plaintext, never mutates shared host process.env
    const secretVal = 'nvapi-tenant-secret-do-not-echo-12345'
    const putOut = await callHandler((req, res) => handlePersonalVault(req, res, deps), {
      method: 'POST',
      url: '/litellm-panel/vault',
      headers: tenantHeaders,
      ssoSession: tenantSso,
      body: { op: 'vault.put', env: 'prod', key: 'NVIDIA_API_KEY', value: secretVal },
    })
    assert.equal(putOut.status, 200)
    assert.equal(putOut.json.ok, true)
    assert.equal(putOut.json.key, 'NVIDIA_API_KEY')
    assert.equal(putOut.json.configured, true)
    assert.equal(putOut.json.actorEmail, 'tenant@svc.plus')
    assert.equal(putOut.json.runtimeSynced, false)
    assert.equal(putOut.json.vaultPath, 'vault://kv/prod/users/tenant-alpha/acc-1/cli')
    assert.equal(putOut.text.includes(secretVal), false)
    assert.equal(process.env.NVIDIA_API_KEY, undefined)
    assert.equal(runtimeSyncedCalled, false)

    // Tenant GET list -> key name only, zero plaintext
    const getOut = await callHandler((req, res) => handlePersonalVault(req, res, deps), {
      method: 'GET',
      url: '/litellm-panel/vault?env=prod',
      headers: tenantHeaders,
      ssoSession: tenantSso,
    })
    assert.equal(getOut.status, 200)
    assert.equal(getOut.json.ok, true)
    assert.deepEqual(getOut.json.keys, ['NVIDIA_API_KEY'])
    assert.equal(getOut.text.includes(secretVal), false)

    // Tenant POST list
    const listOut = await callHandler((req, res) => handlePersonalVault(req, res, deps), {
      method: 'POST',
      url: '/litellm-panel/vault',
      headers: tenantHeaders,
      ssoSession: tenantSso,
      body: { op: 'vault.list', env: 'prod' },
    })
    assert.equal(listOut.status, 200)
    assert.deepEqual(listOut.json.keys, ['NVIDIA_API_KEY'])

    // Tenant DELETE
    const delOut = await callHandler((req, res) => handlePersonalVault(req, res, deps), {
      method: 'POST',
      url: '/litellm-panel/vault',
      headers: tenantHeaders,
      ssoSession: tenantSso,
      body: { op: 'vault.delete', env: 'prod', key: 'NVIDIA_API_KEY' },
    })
    assert.equal(delOut.status, 200)
    assert.equal(delOut.json.ok, true)
    assert.equal(delOut.json.key, 'NVIDIA_API_KEY')
    assert.equal(delOut.json.runtimeSynced, false)
    assert.equal(vaultStore.size, 0)
    assert.equal(runtimeSyncedCalled, false)
    assert.deepEqual(rpcCalls.map((c) => c.method), [
      'xworkmate.vault.secret.put',
      'xworkmate.vault.secret.list',
      'xworkmate.vault.secret.list',
      'xworkmate.vault.secret.delete',
    ])
  } finally {
    restoreEnv(savedEnv)
    rmSync(home, { recursive: true, force: true })
  }
})

for (const wipeEvent of ['svcplus-account/signed-out', 'svcplus-account/session-expired']) {
  test(`desktop zero-disk hydration populates memory from Vault on state-changed and wipes on ${wipeEvent}`, async () => {
    const savedEnv = snapshotEnv()
    const home = mkdtempSync(join(tmpdir(), 'dsh-litellm-hydrate-'))
    const resourceDir = join(home, 'resource-center')
    const keyFile = join(resourceDir, 'litellm.key')
    mkdirSync(resourceDir, { recursive: true })
    writeFileSync(keyFile, 'sk-stale-disk-key-must-be-removed\n', { mode: 0o600 })

    const secrets = new Map([
      ['LITELLM_API_KEY', 'sk-vault-litellm-999'],
      ['GEMINI_API_KEY', 'AIzaSyMockVaultGeminiKey'],
      ['NVIDIA_API_KEY', 'nvapi-MockVaultNvidiaKey'],
      ['OLLAMA_API_KEY', 'ollama-MockVaultKey'],
      ['CUSTOM_MY_KEY', 'custom-MockVaultVal'],
    ])
    const credStore = new Map()
    const listeners = new Map()

    const mockCtx = {
      credentials: {
        async set(k, v) { credStore.set(k, v) },
        async unset(k) { credStore.delete(k) },
      },
      webServer: { register() { return () => {} } },
      on(event, fn) {
        const arr = listeners.get(event) || []
        arr.push(fn)
        listeners.set(event, arr)
        return () => {}
      },
      get(name) {
        if (name === 'svcplusAccount') {
          return {
            getState: () => ({ status: 'signed-out', syncStatus: 'idle' }),
            getTenantSessionContext: () => ({ tenantId: 'tenant-1', userId: 'u-1', role: 'admin' }),
            async invokeCloudSync(method, params) {
              if (method === 'xworkmate.vault.secret.list') {
                return { keys: [...secrets.keys()], vaultPath: 'vault://kv/prod/users/tenant-1/u-1/cli' }
              }
              if (method === 'xworkmate.vault.secret.get') {
                return { key: params.key, value: secrets.get(params.key) }
              }
              throw new Error(`Unexpected method: ${method}`)
            },
          }
        }
        return undefined
      },
      effect(fn) {
        if (typeof fn === 'function') fn()
      },
      logger: { info() {}, warn() {}, error() {} },
    }

    try {
      apply(mockCtx, { dshHome: home })
      await flushMicrotasks()
      assert.equal(existsSync(keyFile), true, 'stale key file exists before account hydration')

      // Trigger account ready -> zero-disk hydration
      for (const fn of listeners.get('svcplus-account/state-changed') || []) {
        fn({ status: 'signed-in', syncStatus: 'ready' })
      }
      await flushMicrotasks()

      assert.equal(process.env.LITELLM_API_KEY, 'sk-vault-litellm-999')
      assert.equal(process.env.DSH_LITELLM_KEY, 'sk-vault-litellm-999')
      assert.equal(process.env.GEMINI_API_KEY, 'AIzaSyMockVaultGeminiKey')
      assert.equal(process.env.GOOGLE_AI_STUDIO_API_KEY, 'AIzaSyMockVaultGeminiKey')
      assert.equal(process.env.NVIDIA_API_KEY, 'nvapi-MockVaultNvidiaKey')
      assert.equal(process.env.OLLAMA_API_KEY, 'ollama-MockVaultKey')
      assert.equal(process.env.CUSTOM_MY_KEY, 'custom-MockVaultVal')

      assert.equal(credStore.get('LITELLM_API_KEY'), 'sk-vault-litellm-999')
      assert.equal(credStore.get('DSH_LITELLM_KEY'), 'sk-vault-litellm-999')
      assert.equal(credStore.get('GEMINI_API_KEY'), 'AIzaSyMockVaultGeminiKey')
      assert.equal(credStore.get('GOOGLE_AI_STUDIO_API_KEY'), 'AIzaSyMockVaultGeminiKey')
      assert.equal(credStore.get('NVIDIA_API_KEY'), 'nvapi-MockVaultNvidiaKey')
      assert.equal(credStore.get('OLLAMA_API_KEY'), 'ollama-MockVaultKey')
      assert.equal(credStore.get('CUSTOM_MY_KEY'), 'custom-MockVaultVal')

      assert.equal(existsSync(keyFile), false, 'stale litellm.key must be removed after Vault hydration')

      // Trigger sign-out / session-expired -> full memory wipe
      for (const fn of listeners.get(wipeEvent) || []) {
        fn()
      }
      await flushMicrotasks()

      for (const k of ['LITELLM_API_KEY', 'DSH_LITELLM_KEY', 'GEMINI_API_KEY', 'GOOGLE_AI_STUDIO_API_KEY', 'NVIDIA_API_KEY', 'OLLAMA_API_KEY', 'CUSTOM_MY_KEY']) {
        assert.equal(process.env[k], undefined, `process.env.${k} must be cleared after ${wipeEvent}`)
        assert.equal(credStore.has(k), false, `credentials.${k} must be unset after ${wipeEvent}`)
      }
    } finally {
      restoreEnv(savedEnv)
      rmSync(home, { recursive: true, force: true })
    }
  })
}

test('direct.sync, direct.save, and direct.disable manage google-aistudio, nvidia-nim, and ollama-cloud via llm-pi-ai', async () => {
  const savedEnv = snapshotEnv()
  const home = mkdtempSync(join(tmpdir(), 'dsh-litellm-direct-'))
  try {
    process.env.GEMINI_API_KEY = 'AIzaDirectGeminiSecret'
    process.env.NVIDIA_API_KEY = 'nvapi-DirectNvidiaSecret'
    process.env.OLLAMA_API_KEY = 'ollama-DirectSecret'

    const store = createStore(home)
    let llmPiAiConfig = { providers: { litellm: { api: 'openai-completions', models: [{ id: 'existing-gw' }] } } }
    const editor = {
      entries: () => [{ options: { id: 'llm-pi-ai' } }],
      async edit(_entry, updater) {
        llmPiAiConfig = updater({ providers: {} }, llmPiAiConfig)
      },
    }

    const fetchCalls = []
    const mockFetch = async (url, init) => {
      fetchCalls.push({ url, auth: init?.headers?.authorization })
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(JSON.stringify({ data: [{ id: 'models/gemini-2.5-flash' }, { id: 'models/gemini-2.5-pro' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('integrate.api.nvidia.com')) {
        return new Response(JSON.stringify({ data: [{ id: 'meta/llama-3.3-70b-instruct' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('ollama.com')) {
        return new Response(JSON.stringify({ data: [{ id: 'qwen3:32b' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const deps = { home, store, editor, fetch: mockFetch }
    const headers = { host: '127.0.0.1:4312', origin: 'http://127.0.0.1:4312', 'content-type': 'application/json' }
    const invoke = (body) => callHandler((req, res) => handle(req, res, deps), {
      method: 'POST',
      url: '/litellm-panel',
      headers,
      body,
    })

    const specs = [
      { id: 'google-aistudio', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', envKey: 'GEMINI_API_KEY', modelId: 'models/gemini-2.5-flash', secret: 'AIzaDirectGeminiSecret' },
      { id: 'nvidia-nim', baseURL: 'https://integrate.api.nvidia.com/v1', envKey: 'NVIDIA_API_KEY', modelId: 'meta/llama-3.3-70b-instruct', secret: 'nvapi-DirectNvidiaSecret' },
      { id: 'ollama-cloud', baseURL: 'https://ollama.com/v1', envKey: 'OLLAMA_API_KEY', modelId: 'qwen3:32b', secret: 'ollama-DirectSecret' },
    ]

    for (const spec of specs) {
      const syncOut = await invoke({ op: 'direct.sync', providerId: spec.id })
      assert.equal(syncOut.status, 200)
      assert.equal(syncOut.json.ok, true)
      assert.equal(syncOut.text.includes(spec.secret), false, `must not leak ${spec.envKey}`)
      const entry = syncOut.json.directProviders.find((p) => p.id === spec.id)
      assert.ok(entry)
      assert.equal(entry.keyConfigured, true)
      assert.ok(entry.catalog.some((m) => m.id === spec.modelId))

      const saveOut = await invoke({ op: 'direct.save', providerId: spec.id, modelIds: [spec.modelId] })
      assert.equal(saveOut.status, 200)
      assert.equal(saveOut.json.applied.applied, true)
      assert.equal(llmPiAiConfig.providers[spec.id].baseURL, spec.baseURL)
      assert.equal(llmPiAiConfig.providers[spec.id].apiKeyEnv, spec.envKey)
      assert.deepEqual(llmPiAiConfig.providers[spec.id].models.map((m) => m.id), [spec.modelId])

      const disableOut = await invoke({ op: 'direct.disable', providerId: spec.id })
      assert.equal(disableOut.status, 200)
      assert.equal(llmPiAiConfig.providers[spec.id], undefined)
    }

    assert.ok(llmPiAiConfig.providers.litellm, 'direct provider updates must preserve litellm provider')
    assert.equal(fetchCalls.length, 3)
  } finally {
    restoreEnv(savedEnv)
    rmSync(home, { recursive: true, force: true })
  }
})

test('client.js PRESET_VAULT_KEYS exposes exactly the 6 agreed optional preset buttons', () => {
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const match = src.match(/var PRESET_VAULT_KEYS = \[([\s\S]*?)\]/)
  assert.ok(match, 'PRESET_VAULT_KEYS array must exist in client.js')
  const keys = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
  assert.deepEqual(keys, [
    'LITELLM_API_KEY',
    'GEMINI_API_KEY',
    'NVIDIA_API_KEY',
    'OLLAMA_API_KEY',
    'OPENAI_API_KEY',
    'OPENROUTER_API_KEY',
  ])
  assert.equal(keys.includes('ANTHROPIC_API_KEY'), false)
  assert.equal(keys.includes('GOOGLE_AI_STUDIO_API_KEY'), false)
})
