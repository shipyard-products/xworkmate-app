import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../lib/index.js'

async function postVaultOp(handler, body) {
  const req = new EventEmitter()
  req.method = 'POST'
  req.url = '/litellm-panel'
  req.headers = {
    host: '127.0.0.1:4312',
    origin: 'http://127.0.0.1:4312',
    'content-type': 'application/json',
  }
  req.socket = { remoteAddress: '127.0.0.1' }

  let statusCode = 200
  const chunks = []
  let doneResolve
  const donePromise = new Promise((r) => { doneResolve = r })
  const res = {
    headersSent: false,
    writeHead(code) {
      statusCode = code
      res.headersSent = true
    },
    end(payload) {
      if (payload !== undefined) chunks.push(Buffer.from(payload))
      doneResolve()
    },
  }

  handler(req, res)
  await new Promise((r) => setTimeout(r, 5))
  req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
  await donePromise

  const text = Buffer.concat(chunks).toString('utf8')
  return { status: statusCode, json: text ? JSON.parse(text) : null }
}

test('dsh-litellm-panel mirrors GEMINI_API_KEY and GOOGLE_AI_STUDIO_API_KEY on vault.put and vault.delete and classifies AQ.A... notice', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-litellm-mirror-'))
  const prevGemini = process.env.GEMINI_API_KEY
  const prevAiStudio = process.env.GOOGLE_AI_STUDIO_API_KEY
  delete process.env.GEMINI_API_KEY
  delete process.env.GOOGLE_AI_STUDIO_API_KEY

  const credStore = new Map()
  let mainHandler = null
  const rpcCalls = []

  const mockCtx = {
    credentials: {
      async set(k, v) { credStore.set(k, v) },
      async unset(k) { credStore.delete(k) },
    },
    webServer: {
      register(spec) {
        if (spec.path === '/litellm-panel') mainHandler = spec.handler
        return () => {}
      },
    },
    get(key) {
      if (key === 'svcplusAccount') {
        return {
          async invokeCloudSync(method, params) {
            rpcCalls.push({ method, key: params.key })
            return { ok: true, vaultPath: 'kv/prod/users/test/cli' }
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

  apply(mockCtx, { dshHome: home })
  try {
    assert.equal(typeof mainHandler, 'function')

    // Put GOOGLE_AI_STUDIO_API_KEY with AQ.A... -> mirrors to GEMINI_API_KEY + returns vertex-express notice
    const putRes = await postVaultOp(mainHandler, {
      op: 'vault.put',
      env: 'prod',
      key: 'GOOGLE_AI_STUDIO_API_KEY',
      value: 'AQ.Ab8RN6-mock-test-key',
    })
    assert.equal(putRes.status, 200)
    assert.equal(putRes.json.ok, true)
    assert.equal(putRes.json.runtimeSynced, true)
    assert.equal(putRes.json.keyFormat, 'vertex-express')
    assert.match(putRes.json.notice, /LiteLLM|Vertex AI Express/)
    assert.equal(putRes.json.warning, undefined)
    assert.equal(process.env.GEMINI_API_KEY, 'AQ.Ab8RN6-mock-test-key')
    assert.equal(process.env.GOOGLE_AI_STUDIO_API_KEY, 'AQ.Ab8RN6-mock-test-key')
    assert.equal(credStore.get('GEMINI_API_KEY'), 'AQ.Ab8RN6-mock-test-key')
    assert.equal(credStore.get('GOOGLE_AI_STUDIO_API_KEY'), 'AQ.Ab8RN6-mock-test-key')
    assert.deepEqual(rpcCalls[0], { method: 'xworkmate.vault.secret.put', key: 'GOOGLE_AI_STUDIO_API_KEY' })

    // Delete GEMINI_API_KEY -> clears BOTH env vars and credentials entries
    const delRes = await postVaultOp(mainHandler, {
      op: 'vault.delete',
      env: 'prod',
      key: 'GEMINI_API_KEY',
    })
    assert.equal(delRes.status, 200)
    assert.equal(delRes.json.ok, true)
    assert.equal(process.env.GEMINI_API_KEY, undefined)
    assert.equal(process.env.GOOGLE_AI_STUDIO_API_KEY, undefined)
    assert.equal(credStore.has('GEMINI_API_KEY'), false)
    assert.equal(credStore.has('GOOGLE_AI_STUDIO_API_KEY'), false)
    assert.deepEqual(rpcCalls[1], { method: 'xworkmate.vault.secret.delete', key: 'GEMINI_API_KEY' })
  } finally {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY = prevGemini
    if (prevAiStudio === undefined) delete process.env.GOOGLE_AI_STUDIO_API_KEY
    else process.env.GOOGLE_AI_STUDIO_API_KEY = prevAiStudio
    rmSync(home, { recursive: true, force: true })
  }
})
