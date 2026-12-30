import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../lib/index.js'

function createTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-space-proxy-'))
  const workspacesRoot = join(root, 'workspaces')
  const mainHome = join(root, 'main-home')
  mkdirSync(workspacesRoot, { recursive: true })
  mkdirSync(mainHome, { recursive: true })
  return { root, workspacesRoot, mainHome }
}

async function invokeHandler(handler, { method = 'GET', url, headers = {} }) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = {
    host: 'xworkmate-cloud.svc.plus',
    ...headers,
  }
  req.socket = { localPort: 4312, encrypted: false }

  let statusCode = 200
  let resHeaders = {}
  const chunks = []
  let ended = false
  let endResolve
  const endPromise = new Promise((resolve) => { endResolve = resolve })
  const res = {
    headersSent: false,
    writableEnded: false,
    writeHead(code, hdrs = {}) {
      statusCode = code
      resHeaders = hdrs
      this.headersSent = true
    },
    write(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.from(chunk))
      return true
    },
    end(payload) {
      if (payload !== undefined) chunks.push(Buffer.from(payload))
      this.writableEnded = true
      if (!ended) {
        ended = true
        endResolve()
      }
    },
    on() {},
    once() {},
    emit() {},
    removeListener() {},
  }

  const pending = handler(req, res)
  await new Promise((resolve) => setTimeout(resolve, 10))
  req.emit('end')
  await Promise.all([pending, endPromise])

  const text = Buffer.concat(chunks).toString('utf8')
  let json = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { status: statusCode, headers: resHeaders, text, json }
}

test('space-proxy enforces existence/running checks, exchanges child launch token, rewrites headers/cookies/HTML, and strips X-Frame-Options', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  process.env.XWORKMATE_RUNTIME_EDITION = 'desktop'
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot

  const receivedRequests = []
  const upstream = http.createServer((req, res) => {
    receivedRequests.push({
      method: req.method,
      url: req.url,
      cookie: req.headers.cookie || '',
      host: req.headers.host || '',
      origin: req.headers.origin || '',
      referer: req.headers.referer || '',
    })
    if (req.url?.startsWith('/redirect-test')) {
      res.writeHead(302, { Location: '/dashboard?tab=1' })
      res.end()
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Frame-Options': 'DENY',
      'Set-Cookie': 'dsh-auth-4312=child-session; Path=/; HttpOnly',
    })
    res.end('<!doctype html><html><head><base href="./"><title>Child</title><link rel="manifest" href="./manifest.webmanifest"><link rel="stylesheet" crossorigin href="/assets/app.css"></head><body><script type="module" crossorigin src="/assets/app.js"></script></body></html>')
  })

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address()

  let routeHandler = null
  let manager = null
  const mockCtx = {
    webServer: {
      register(spec) {
        routeHandler = spec.handler
        return () => {}
      },
    },
    tools: { register() { return () => {} } },
    get(key) {
      if (key === 'profileContext') return { home: mainHome }
      return undefined
    },
    provide(name, value) {
      if (name === 'workspacesManager') manager = value
    },
    on() { return () => {} },
    emit() {},
    logger: { info() {}, warn() {}, error() {} },
  }

  const dispose = apply(mockCtx, { autoStartKeepAlive: false })
  try {
    assert.equal(typeof routeHandler, 'function')
    assert.ok(manager, 'workspacesManager should be provided')

    // 1. Unknown space returns 404
    const notFound = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/does-not-exist/',
    })
    assert.equal(notFound.status, 404)

    // 2. Create a workspace; stopped space returns 503
    const spaceDir = join(workspacesRoot, 'default-workspace')
    mkdirSync(spaceDir, { recursive: true })
    const created = manager.registry.create({
      id: 'default-workspace',
      name: '默认工作空间',
      primaryDir: spaceDir,
    })
    const spaceId = created.id
    assert.equal(spaceId, 'default-workspace')

    const stoppedRes = await invokeHandler(routeHandler, {
      url: `/dsh-isolated-workspaces/space-proxy/${spaceId}/`,
    })
    assert.equal(stoppedRes.status, 503)

    // 3. Register running child instance pointing at mock upstream
    manager.hostManager.instances.set(spaceId, {
      spaceId,
      port,
      launchUrl: `http://127.0.0.1:${port}/?token=test-launch-tok`,
    })

    const htmlRes = await invokeHandler(routeHandler, {
      url: `/dsh-isolated-workspaces/space-proxy/${spaceId}/`,
      headers: { cookie: 'dsh-auth-4312=parent-session; xc_session=parent-sso' },
    })
    assert.equal(htmlRes.status, 200)
    assert.equal(receivedRequests[0].url, '/?token=test-launch-tok')
    assert.equal(receivedRequests[0].cookie, '', 'parent cookies must not leak into child workspace')
    assert.equal(htmlRes.headers['x-frame-options'], undefined)
    assert.equal(htmlRes.headers['content-security-policy'], "frame-ancestors 'self'")

    const setCookies = htmlRes.headers['set-cookie']
    assert.ok(Array.isArray(setCookies) && setCookies.length === 1)
    assert.match(setCookies[0], /^__dshws_default-workspace__dsh-auth-4312=child-session/)
    assert.match(setCookies[0], /Path=\/dsh-isolated-workspaces\/space-proxy\/default-workspace\//)
    assert.match(setCookies[0], /SameSite=Lax/)

    assert.ok(htmlRes.text.includes('<base href="/dsh-isolated-workspaces/space-proxy/default-workspace/">'))
    assert.ok(!htmlRes.text.includes('<base href="./">'), 'upstream relative base tag must be stripped')
    assert.ok(htmlRes.text.includes('<link rel="manifest" href="./manifest.webmanifest" crossorigin="use-credentials">'))
    assert.ok(htmlRes.text.includes('href="/dsh-isolated-workspaces/space-proxy/default-workspace/assets/app.css"'))
    assert.ok(htmlRes.text.includes('src="/dsh-isolated-workspaces/space-proxy/default-workspace/assets/app.js"'))

    // 4. Browser crossorigin / module asset requests carry Origin/Referer — proxy must rewrite them to match loopback Host
    const assetRes = await invokeHandler(routeHandler, {
      url: `/dsh-isolated-workspaces/space-proxy/${spaceId}/assets/app.js`,
      headers: {
        cookie: 'dsh-auth-4312=parent-session; __dshws_default-workspace__dsh-auth-4312=child-session',
        origin: 'https://xworkmate-cloud.svc.plus',
        referer: `https://xworkmate-cloud.svc.plus/dsh-isolated-workspaces/space-proxy/${spaceId}/`,
        'sec-fetch-site': 'same-origin',
      },
    })
    assert.equal(assetRes.status, 200)
    assert.equal(receivedRequests[1].host, `127.0.0.1:${port}`)
    assert.equal(receivedRequests[1].origin, `http://127.0.0.1:${port}`)
    assert.equal(receivedRequests[1].referer, `http://127.0.0.1:${port}/`)

    // Reject cross-site proxy attempts early
    const crossSiteRes = await invokeHandler(routeHandler, {
      url: `/dsh-isolated-workspaces/space-proxy/${spaceId}/assets/app.js`,
      headers: {
        'sec-fetch-site': 'cross-site',
        origin: 'https://evil.example',
      },
    })
    assert.equal(crossSiteRes.status, 403)

    // 5. Redirect Location is rewritten under proxy prefix & child cookie is unwrapped
    const redirRes = await invokeHandler(routeHandler, {
      url: `/dsh-isolated-workspaces/space-proxy/${spaceId}/redirect-test`,
      headers: { cookie: 'dsh-auth-4312=parent-session; __dshws_default-workspace__dsh-auth-4312=child-session' },
    })
    assert.equal(redirRes.status, 302)
    assert.equal(receivedRequests[2].cookie, 'dsh-auth-4312=child-session')
    assert.equal(redirRes.headers.location, '/dsh-isolated-workspaces/space-proxy/default-workspace/dashboard?tab=1')
  } finally {
    if (typeof dispose === 'function') dispose()
    await new Promise((resolve) => upstream.close(resolve))
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})
