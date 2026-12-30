import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { handle, handlePersonalUsage } from '../lib/routes.js'
import { createStore } from '../lib/store.js'

function mockReq({ method = 'GET', url = '/litellm-panel/usage', headers = {} } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.socket = { remoteAddress: '127.0.0.1' }
  req.headers = {
    host: '127.0.0.1:3000',
    'x-xworkmate-role': 'tenant',
    'x-xworkmate-user-email': 'tenant@example.com',
    ...headers,
  }
  return req
}

function mockRes() {
  let status = 200
  let headers = {}
  const chunks = []
  return {
    headersSent: false,
    writeHead(code, hdrs = {}) {
      status = code
      headers = hdrs
      this.headersSent = true
    },
    end(payload) {
      if (payload !== undefined) chunks.push(Buffer.from(payload))
    },
    result() {
      const text = Buffer.concat(chunks).toString('utf8')
      return { status, headers, json: text ? JSON.parse(text) : null, text }
    },
  }
}

test('handlePersonalUsage exposes redacted read-only LiteLLM, models, MCP, skills, and quota for normal tenants', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-litellm-ro-'))
  try {
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const store = createStore(home)
    await store.writeKey('sk-super-secret-virtual-key-value')
    await store.update(() => ({
      observeModelCalls: true,
      litellm: {
        enabled: true,
        providerId: 'litellm',
        baseUrl: 'https://user:pass@litellm.example.com:4000/v1',
        syncedAt: '2026-12-30T04:00:00Z',
        enabledModelIds: ['gemini-3.5-flash', 'gpt-secret-admin-only'],
        catalog: [
          {
            id: 'gemini-3.5-flash',
            ownedBy: 'google',
            contextWindow: 1048576,
            maxTokens: 65536,
            supportsReasoning: true,
            input: ['text', 'image'],
          },
          {
            id: 'gpt-secret-admin-only',
            ownedBy: 'openai',
            contextWindow: 128000,
          },
        ],
      },
      mcpServers: [
        {
          serverName: 'owl-observability',
          transport: 'streamable-http',
          url: 'https://token:secret@mcp.example.com/sse',
          headers: { Authorization: 'Bearer mcp-secret-123' },
          enabled: true,
          viaGateway: true,
          disabledTools: ['dangerous_tool'],
        },
      ],
      hub: [],
    }))

    const mockFetch = async (url) => {
      assert.match(url, /\/key\/info$/)
      return new Response(JSON.stringify({
        info: {
          tenant_id: 'svc-plus-xworkmate',
          user_id: 'tenant@example.com',
          spend: 1.25,
          daily_spend: 0.4,
          max_budget: 50,
          rpm_limit: 120,
          tpm_limit: 200000,
          models: ['gemini-3.5-flash'],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const req = mockReq()
    const res = mockRes()
    await handlePersonalUsage(req, res, { home, store, fetch: mockFetch })
    const out = res.result()

    assert.equal(out.status, 200)
    assert.equal(out.json.ok, true)
    assert.equal(out.json.mode, 'tenant-readonly')

    // Zero secret leakage across entire JSON payload
    assert.equal(out.text.includes('sk-super-secret-virtual-key-value'), false)
    assert.equal(out.text.includes('mcp-secret-123'), false)
    assert.equal(out.text.includes('user:pass@'), false)
    assert.equal(out.text.includes('token:secret@'), false)

    // Resources read-only checks
    assert.equal(out.json.resources.litellm.enabled, true)
    assert.equal(out.json.resources.litellm.keyConfigured, true)
    assert.equal(out.json.resources.litellm.gatewayReachable, true)
    assert.equal(out.json.resources.litellm.modelCount, 1)
    assert.equal(out.json.resources.models.length, 1)
    assert.equal(out.json.resources.models[0].id, 'gemini-3.5-flash')
    assert.equal(out.json.resources.mcpServers.length, 1)
    assert.equal(out.json.resources.mcpServers[0].serverName, 'owl-observability')
    assert.deepEqual(out.json.resources.mcpServers[0].headerNames, ['Authorization'])
    assert.equal(out.json.resources.mcpServers[0].headers, undefined)
    assert.ok(Array.isArray(out.json.resources.skills))

    // Cross-site blocked
    const csRes = mockRes()
    await handlePersonalUsage(mockReq({ headers: { 'sec-fetch-site': 'cross-site' } }), csRes, { home, store, fetch: mockFetch })
    assert.equal(csRes.result().status, 403)

    // Admin route still blocked (403) for non-admin remote/SSO tenant
    const adminReq = mockReq({ url: '/litellm-panel?op=state', headers: { host: 'xworkmate-cloud.svc.plus' } })
    adminReq[Symbol.for('xworkmate.cloudSsoSession')] = { authenticated: true, role: 'tenant' }
    const adminRes = mockRes()
    await handle(adminReq, adminRes, { home, store, fetch: mockFetch })
    assert.equal(adminRes.result().status, 403)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('handlePersonalUsage treats wildcard gateway model grants (all-proxy-models) as full catalog and scans DSH_HOME skills', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-litellm-ro-wild-'))
  const prevDshHome = process.env.DSH_HOME
  try {
    const tenantHome = join(root, 'tenant-home')
    const hostDshHome = join(root, 'host-dsh-home')
    mkdirSync(tenantHome, { recursive: true })
    mkdirSync(join(hostDshHome, 'skills', 'butler-memory'), { recursive: true })
    const fs = await import('node:fs/promises')
    await fs.writeFile(
      join(hostDshHome, 'skills', 'butler-memory', 'SKILL.md'),
      '---\nname: butler-memory\ndescription: Cross-session memory\n---\nBody\n',
    )
    process.env.DSH_HOME = hostDshHome

    const store = createStore(tenantHome)
    await store.update(() => ({
      observeModelCalls: true,
      litellm: {
        enabled: true,
        providerId: 'litellm',
        baseUrl: 'http://127.0.0.1:4000',
        enabledModelIds: ['gemini-3.5-flash-lite', 'gemini-3.5-flash'],
        catalog: [
          { id: 'gemini-3.5-flash-lite', ownedBy: 'google' },
          { id: 'gemini-3.5-flash', ownedBy: 'google' },
        ],
      },
      mcpServers: [],
      hub: [],
    }))

    const mockFetch = async () => new Response(JSON.stringify({
      info: {
        tenant_id: 'demo-shared',
        user_id: 'tenant@example.com',
        models: ['all-proxy-models'],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })

    const res = mockRes()
    await handlePersonalUsage(mockReq(), res, { home: tenantHome, store, fetch: mockFetch })
    const out = res.result()
    assert.equal(out.status, 200)
    assert.equal(out.json.resources.models.length, 2)
    assert.equal(out.json.usage.allowedModelsCount, 2)
    assert.ok(out.json.resources.skills.some((s) => s.name === 'butler-memory'))
  } finally {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('client.js renders all 5 read-only tabs for normal tenants without admin write forms', () => {
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(src, /只读资源总览（普通租户视图）/)
  assert.match(src, /LiteLLM 网关状态（只读）/)
  assert.match(src, /模型目录（只读/)
  assert.match(src, /MCP 服务配置（只读/)
  assert.match(src, /技能配置（只读/)
  assert.match(src, /function TenantReadOnlyPanel/)
})

test('client.js scopes mobile CSS rules under html[data-xw-surface="cloud-web"]', () => {
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(src, /@media \(max-width:768px\)/)
  assert.match(src, /html\[data-xw-surface="cloud-web"\] \.urc-tabs/)
  assert.match(src, /html\[data-xw-surface="cloud-web"\] \.urc-page/)
  assert.match(src, /html\[data-xw-surface="cloud-web"\] \.urc-vault-form/)
  assert.match(src, /className: 'urc-vault-form'/)
  assert.match(src, /font-size:16px/)
})
