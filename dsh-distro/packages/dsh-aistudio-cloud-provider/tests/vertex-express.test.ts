import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'

import { isVertexExpressKey, OllamaCloudAdapter } from '../src/adapter.ts'
import { resolveConfig } from '../src/config.ts'

async function collectChunks(iterable: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

async function removeTempDir(dir: string): Promise<void> {
  // OllamaCloudAdapter persists sticky/quota state asynchronously; let pending writes settle before rm.
  await new Promise((resolve) => setTimeout(resolve, 100))
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}

function sseResponse(events: readonly string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const evt of events) {
        controller.enqueue(encoder.encode(evt))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

test('isVertexExpressKey identifies AQ. prefix keys only', () => {
  assert.equal(isVertexExpressKey('AQ.Ab8RN6-dummy-vertex-express-key'), true)
  assert.equal(isVertexExpressKey('  AQ.test  '), true)
  assert.equal(isVertexExpressKey('AIzaSy-dummy-aistudio-key'), false)
  assert.equal(isVertexExpressKey(''), false)
})

test('AQ.A... key routes through LiteLLM gateway (Path A) when gateway URL & key are configured', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aistudio-vertex-path-a-'))
  const prevUrl = process.env.LITELLM_BASE_URL
  const prevGwUrl = process.env.XWORKMATE_LLM_GATEWAY_URL
  const prevKey = process.env.DSH_LITELLM_KEY
  const prevTenantKey = process.env.XWORKMATE_TENANT_VIRTUAL_KEY
  delete process.env.XWORKMATE_LLM_GATEWAY_URL
  delete process.env.XWORKMATE_TENANT_VIRTUAL_KEY
  process.env.LITELLM_BASE_URL = 'http://127.0.0.1:4000/'
  process.env.DSH_LITELLM_KEY = 'sk-test-litellm-gateway-virtual-key'

  const captured: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = []
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    captured.push({
      url: String(input),
      auth: headers.get('authorization'),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    })
    return sseResponse([
      'data: {"choices":[{"index":0,"delta":{"content":"Hello from LiteLLM"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }) as typeof fetch

  try {
    const adapter = new OllamaCloudAdapter({
      config: () => resolveConfig({ transport: 'openai-chat' }),
      resolveKey: async () => ({ key: 'AQ.Ab8RN6-mock-vertex-key', source: 'env', label: 'default' }),
      fetchImpl: fakeFetch,
      recordRequest: () => {},
      cooldownPath: join(dir, 'cooldowns.json'),
      stickyPath: join(dir, 'sticky.json'),
      quotaPath: join(dir, 'quotas.json'),
    })

    const options: GenerateOptions = {
      provider: 'google-aistudio',
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
    }

    const chunks = await collectChunks(adapter.stream(options))
    assert.equal(captured.length, 1)
    assert.equal(captured[0]?.url, 'http://127.0.0.1:4000/v1/chat/completions')
    assert.equal(captured[0]?.auth, 'Bearer sk-test-litellm-gateway-virtual-key')
    assert.ok(!captured[0]?.url.includes('generativelanguage.googleapis.com'))

    const textDeltas = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.equal(textDeltas, 'Hello from LiteLLM')
  } finally {
    if (prevUrl === undefined) delete process.env.LITELLM_BASE_URL
    else process.env.LITELLM_BASE_URL = prevUrl
    if (prevGwUrl === undefined) delete process.env.XWORKMATE_LLM_GATEWAY_URL
    else process.env.XWORKMATE_LLM_GATEWAY_URL = prevGwUrl
    if (prevKey === undefined) delete process.env.DSH_LITELLM_KEY
    else process.env.DSH_LITELLM_KEY = prevKey
    if (prevTenantKey === undefined) delete process.env.XWORKMATE_TENANT_VIRTUAL_KEY
    else process.env.XWORKMATE_TENANT_VIRTUAL_KEY = prevTenantKey
    await removeTempDir(dir)
  }
})

test('AQ.A... key tries generativelanguage.googleapis.com first and succeeds without hitting aiplatform.googleapis.com', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aistudio-vertex-path-b-direct-'))
  const prevUrl = process.env.LITELLM_BASE_URL
  const prevGwUrl = process.env.XWORKMATE_LLM_GATEWAY_URL
  const prevKey = process.env.DSH_LITELLM_KEY
  const prevTenantKey = process.env.XWORKMATE_TENANT_VIRTUAL_KEY
  delete process.env.LITELLM_BASE_URL
  delete process.env.XWORKMATE_LLM_GATEWAY_URL
  delete process.env.DSH_LITELLM_KEY
  delete process.env.XWORKMATE_TENANT_VIRTUAL_KEY

  const captured: Array<{ url: string; auth: string | null }> = []
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    captured.push({ url: String(input), auth: headers.get('authorization') })
    return sseResponse([
      'data: {"choices":[{"index":0,"delta":{"content":"Hello AI Studio AQ"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ])
  }) as typeof fetch

  try {
    const adapter = new OllamaCloudAdapter({
      config: () => resolveConfig({ transport: 'openai-chat' }),
      resolveKey: async () => ({ key: 'AQ.Ab8RN6-mock-aistudio-key', source: 'env', label: 'default' }),
      fetchImpl: fakeFetch,
      recordRequest: () => {},
      cooldownPath: join(dir, 'cooldowns.json'),
      stickyPath: join(dir, 'sticky.json'),
      quotaPath: join(dir, 'quotas.json'),
    })

    const chunks = await collectChunks(adapter.stream({
      provider: 'google-aistudio',
      model: 'gemini-helium',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    } as unknown as GenerateOptions))

    assert.equal(captured.length, 1)
    assert.ok(captured[0]?.url.includes('generativelanguage.googleapis.com'))
    assert.equal(captured[0]?.auth, 'Bearer AQ.Ab8RN6-mock-aistudio-key')
    const textDeltas = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.equal(textDeltas, 'Hello AI Studio AQ')
  } finally {
    if (prevUrl === undefined) delete process.env.LITELLM_BASE_URL
    else process.env.LITELLM_BASE_URL = prevUrl
    if (prevGwUrl === undefined) delete process.env.XWORKMATE_LLM_GATEWAY_URL
    else process.env.XWORKMATE_LLM_GATEWAY_URL = prevGwUrl
    if (prevKey === undefined) delete process.env.DSH_LITELLM_KEY
    else process.env.DSH_LITELLM_KEY = prevKey
    if (prevTenantKey === undefined) delete process.env.XWORKMATE_TENANT_VIRTUAL_KEY
    else process.env.XWORKMATE_TENANT_VIRTUAL_KEY = prevTenantKey
    await removeTempDir(dir)
  }
})

test('AQ.A... key falls back to Vertex AI Express Mode SSE only when generativelanguage.googleapis.com returns 401', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aistudio-vertex-path-b-'))
  const prevUrl = process.env.LITELLM_BASE_URL
  const prevGwUrl = process.env.XWORKMATE_LLM_GATEWAY_URL
  const prevKey = process.env.DSH_LITELLM_KEY
  const prevTenantKey = process.env.XWORKMATE_TENANT_VIRTUAL_KEY
  delete process.env.LITELLM_BASE_URL
  delete process.env.XWORKMATE_LLM_GATEWAY_URL
  delete process.env.DSH_LITELLM_KEY
  delete process.env.XWORKMATE_TENANT_VIRTUAL_KEY

  const captured: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = []
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    captured.push({
      url,
      auth: headers.get('authorization'),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    })
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response('{"error":{"code":401,"message":"API keys not supported"}}', { status: 401 })
    }
    return sseResponse([
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hello "}]}}]}\n\n',
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Vertex Express!"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":4,"totalTokenCount":14}}\n\n',
    ])
  }) as typeof fetch

  try {
    const adapter = new OllamaCloudAdapter({
      config: () => resolveConfig({ transport: 'openai-chat' }),
      resolveKey: async () => ({ key: 'AQ.Ab8RN6-mock-vertex-key', source: 'env', label: 'default' }),
      fetchImpl: fakeFetch,
      recordRequest: () => {},
      cooldownPath: join(dir, 'cooldowns.json'),
      stickyPath: join(dir, 'sticky.json'),
      quotaPath: join(dir, 'quotas.json'),
    })

    const options = {
      provider: 'google-aistudio',
      model: 'gemini-2.5-flash',
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'Be concise.' }] },
        { role: 'developer', content: [{ type: 'text', text: 'Use JSON.' }] },
        { role: 'user', content: [{ type: 'text', text: '' }] },
        { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        { role: 'user', content: [{ type: 'text', text: 'There' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
        { role: 'user', content: [{ type: 'text', text: 'Next' }] },
      ],
    } as unknown as GenerateOptions

    const chunks = await collectChunks(adapter.stream(options))
    assert.equal(captured.length, 2)
    assert.ok(captured[0]?.url.includes('generativelanguage.googleapis.com'))
    assert.equal(captured[0]?.auth, 'Bearer AQ.Ab8RN6-mock-vertex-key')
    assert.equal(
      captured[1]?.url,
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=AQ.Ab8RN6-mock-vertex-key',
    )
    assert.equal(captured[1]?.auth, null)
    assert.deepEqual(captured[1]?.body.systemInstruction, { parts: [{ text: 'Be concise.\n\nUse JSON.' }] })
    assert.deepEqual(captured[1]?.body.contents, [
      { role: 'user', parts: [{ text: 'Hi' }, { text: 'There' }] },
      { role: 'model', parts: [{ text: 'Hello' }] },
      { role: 'user', parts: [{ text: 'Next' }] },
    ])

    const textDeltas = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.equal(textDeltas, 'Hello Vertex Express!')
    const usage = chunks.find((c) => c.type === 'usage')
    assert.ok(usage && usage.type === 'usage')
    assert.equal(usage.usage.inputTokens, 10)
    assert.equal(usage.usage.outputTokens, 4)
    const finish = chunks.find((c) => c.type === 'finish')
    assert.ok(finish && finish.type === 'finish')
    assert.equal(finish.reason.kind, 'stop')
  } finally {
    if (prevUrl === undefined) delete process.env.LITELLM_BASE_URL
    else process.env.LITELLM_BASE_URL = prevUrl
    if (prevGwUrl === undefined) delete process.env.XWORKMATE_LLM_GATEWAY_URL
    else process.env.XWORKMATE_LLM_GATEWAY_URL = prevGwUrl
    if (prevKey === undefined) delete process.env.DSH_LITELLM_KEY
    else process.env.DSH_LITELLM_KEY = prevKey
    if (prevTenantKey === undefined) delete process.env.XWORKMATE_TENANT_VIRTUAL_KEY
    else process.env.XWORKMATE_TENANT_VIRTUAL_KEY = prevTenantKey
    await removeTempDir(dir)
  }
})
