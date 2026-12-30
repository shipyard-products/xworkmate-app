import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import net from 'node:net'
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
    upstream.closeAllConnections?.()
    await new Promise((resolve) => upstream.close(resolve))
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})

test('space-proxy rewrites DeepSeek Harness title and proxies WebSocket upgrades with header/cookie isolation', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  process.env.XWORKMATE_RUNTIME_EDITION = 'desktop'
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot

  const receivedUpgrades = []
  const upstreamSockets = new Set()
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><head><title>DeepSeek Harness</title></head><body>ok</body></html>')
  })
  upstream.on('upgrade', (req, socket) => {
    upstreamSockets.add(socket)
    socket.on('close', () => upstreamSockets.delete(socket))
    receivedUpgrades.push({
      url: req.url,
      host: req.headers.host || '',
      origin: req.headers.origin || '',
      referer: req.headers.referer || '',
      cookie: req.headers.cookie || '',
      upgrade: req.headers.upgrade || '',
      connection: req.headers.connection || '',
      wsKey: req.headers['sec-websocket-key'] || '',
      wsVersion: req.headers['sec-websocket-version'] || '',
      wsProto: req.headers['sec-websocket-protocol'] || '',
    })
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + 'Sec-WebSocket-Accept: test-accept\r\n'
      + '\r\n',
    )
    socket.on('data', (chunk) => socket.write(chunk))
    socket.on('end', () => socket.end())
  })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address()

  let routeHandler = null
  const upgradeRoutes = new Map()
  let manager = null
  const mockCtx = {
    webServer: {
      register(spec) {
        routeHandler = spec.handler
        return () => {}
      },
      registerUpgrade(spec) {
        assert.equal(spec.auth, 'required')
        upgradeRoutes.set(spec.path, spec.handler)
        return () => { upgradeRoutes.delete(spec.path) }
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
  let clientServer = null
  const clientSockets = new Set()
  try {
    const spaceDir = join(workspacesRoot, 'default-workspace')
    mkdirSync(spaceDir, { recursive: true })
    manager.registry.create({
      id: 'default-workspace',
      name: '默认工作空间',
      primaryDir: spaceDir,
    })
    manager.hostManager.instances.set('default-workspace', {
      spaceId: 'default-workspace',
      port,
      launchUrl: `http://127.0.0.1:${port}/?token=test-tok`,
    })

    // 1. HTML title rewritten from DeepSeek Harness to XWorkmate
    const htmlRes = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace/',
    })
    assert.equal(htmlRes.status, 200)
    assert.ok(htmlRes.text.includes('<title>XWorkmate</title>'))
    assert.ok(!htmlRes.text.includes('DeepSeek Harness'))

    const wsPath = '/dsh-isolated-workspaces/space-proxy/default-workspace/api/remote.mux'
    const upgradeHandler = upgradeRoutes.get(wsPath)
    assert.equal(typeof upgradeHandler, 'function', 'WS upgrade route must be registered')

    // 2. Real TCP loopback socket pair tests 101 handshake, header/cookie rewrite, and bidirectional echo
    clientServer = http.createServer()
    clientServer.on('upgrade', (req, socket, head) => {
      clientSockets.add(socket)
      socket.on('close', () => clientSockets.delete(socket))
      void upgradeHandler(req, socket, head)
    })
    await new Promise((resolve) => clientServer.listen(0, '127.0.0.1', resolve))
    const proxyPort = clientServer.address().port

    // 2a. Cross-site upgrade attempt must be rejected with 403
    const crossSiteResp = await new Promise((resolve, reject) => {
      const sock = net.connect(proxyPort, '127.0.0.1', () => {
        sock.write(
          `GET ${wsPath} HTTP/1.1\r\n`
          + 'Host: xworkmate-cloud.svc.plus\r\n'
          + 'Origin: https://evil.example\r\n'
          + 'Sec-Fetch-Site: cross-site\r\n'
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
          + 'Sec-WebSocket-Version: 13\r\n\r\n',
        )
      })
      const chunks = []
      sock.on('data', (c) => chunks.push(c))
      sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      sock.on('error', reject)
    })
    assert.match(crossSiteResp, /^HTTP\/1\.1 403 Forbidden\r\n/)
    assert.equal(receivedUpgrades.length, 0)

    // 2b. Same-origin upgrade succeeds with 101, child-only cookie, rewritten Host/Origin/Referer, and echoes data
    const echoResult = await new Promise((resolve, reject) => {
      const sock = net.connect(proxyPort, '127.0.0.1', () => {
        sock.write(
          `GET ${wsPath}?v=1 HTTP/1.1\r\n`
          + 'Host: xworkmate-cloud.svc.plus\r\n'
          + 'Origin: https://xworkmate-cloud.svc.plus\r\n'
          + 'Referer: https://xworkmate-cloud.svc.plus/dsh-isolated-workspaces/space-proxy/default-workspace/chat?a=1\r\n'
          + 'Cookie: dsh-auth-4312=parent-session; xc_session=parent-sso; __dshws_default-workspace__dsh-auth-4312=child-session\r\n'
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
          + 'Sec-WebSocket-Version: 13\r\n'
          + 'Sec-WebSocket-Protocol: mux-v1\r\n\r\n',
        )
      })
      let headerBuf = ''
      let upgraded = false
      let echoed = ''
      sock.on('data', (chunk) => {
        if (!upgraded) {
          headerBuf += chunk.toString('utf8')
          const idx = headerBuf.indexOf('\r\n\r\n')
          if (idx >= 0) {
            upgraded = true
            const headLine = headerBuf.slice(0, idx)
            const rest = headerBuf.slice(idx + 4)
            if (rest) echoed += rest
            sock.write('ping-mux')
            headerBuf = headLine
          }
        } else {
          echoed += chunk.toString('utf8')
          if (echoed.includes('ping-mux')) {
            sock.destroy()
            resolve({ headers: headerBuf, echoed })
          }
        }
      })
      sock.on('error', reject)
    })

    assert.match(echoResult.headers, /^HTTP\/1\.1 101 Switching Protocols\r\n/)
    assert.equal(echoResult.echoed, 'ping-mux')
    assert.equal(receivedUpgrades.length, 1)
    assert.equal(receivedUpgrades[0].url, '/api/remote.mux?v=1')
    assert.equal(receivedUpgrades[0].host, `127.0.0.1:${port}`)
    assert.equal(receivedUpgrades[0].origin, `http://127.0.0.1:${port}`)
    assert.equal(receivedUpgrades[0].referer, `http://127.0.0.1:${port}/chat?a=1`)
    assert.equal(receivedUpgrades[0].cookie, 'dsh-auth-4312=child-session', 'parent cookies must never leak on WS upgrade')
    assert.equal(receivedUpgrades[0].wsKey, 'dGhlIHNhbXBsZSBub25jZQ==')
    assert.equal(receivedUpgrades[0].wsVersion, '13')
    assert.equal(receivedUpgrades[0].wsProto, 'mux-v1')

    // Dispose removes registered upgrade routes
    if (typeof dispose === 'function') dispose()
    assert.equal(upgradeRoutes.size, 0)
  } finally {
    for (const s of clientSockets) s.destroy()
    for (const s of upstreamSockets) s.destroy()
    if (clientServer) {
      clientServer.closeAllConnections?.()
      await new Promise((resolve) => clientServer.close(resolve))
    }
    upstream.closeAllConnections?.()
    await new Promise((resolve) => upstream.close(resolve))
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})

test('space-proxy re-authenticates stale child cookies after restart, expires stale cookies, and normalizes missing trailing slash', async () => {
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
    })
    if (req.url === '/?token=new-tok') {
      res.writeHead(303, {
        Location: '/',
        'Set-Cookie': 'dsh-auth-newport=fresh-val; Path=/; HttpOnly',
      })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><head><title>XWorkmate</title></head><body>ok</body></html>')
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
    const spaceDir = join(workspacesRoot, 'default-workspace')
    mkdirSync(spaceDir, { recursive: true })
    manager.registry.create({
      id: 'default-workspace',
      name: '默认工作空间',
      primaryDir: spaceDir,
    })
    manager.hostManager.instances.set('default-workspace', {
      spaceId: 'default-workspace',
      port,
      launchUrl: `http://127.0.0.1:${port}/?token=new-tok`,
    })

    // Request 1: stale cookie from previous child port triggers fresh ?token= exchange without forwarding stale cookie
    const req1 = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace/',
      headers: {
        cookie: '__dshws_default-workspace__dsh-auth-oldport=stale-val; dsh-auth-parent=keep-parent',
      },
    })
    assert.equal(req1.status, 303)
    assert.equal(req1.headers.location, '/dsh-isolated-workspaces/space-proxy/default-workspace/')
    assert.equal(receivedRequests[0].url, '/?token=new-tok')
    assert.equal(receivedRequests[0].cookie, '', 'stale child cookie must not be forwarded during token exchange')
    const setCookies1 = req1.headers['set-cookie']
    assert.ok(Array.isArray(setCookies1), 'set-cookie header must be an array')
    assert.ok(
      setCookies1.some((c) => /^__dshws_default-workspace__dsh-auth-newport=fresh-val\b/.test(c)),
      'proxy must rewrite and return newly minted cookie',
    )
    assert.ok(
      setCookies1.some(
        (c) => /^__dshws_default-workspace__dsh-auth-oldport=;\s*Max-Age=0;\s*Expires=Thu, 01 Jan 1970 00:00:00 GMT;\s*Path=\/dsh-isolated-workspaces\/space-proxy\/default-workspace\/;\s*HttpOnly;\s*SameSite=Lax$/.test(c),
      ),
      'proxy must expire stale child cookie',
    )

    // Request 2: fresh minted cookie is accepted without ?token= (no redirect loop)
    const req2 = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace/',
      headers: {
        cookie: '__dshws_default-workspace__dsh-auth-newport=fresh-val',
      },
    })
    assert.equal(req2.status, 200)
    assert.equal(receivedRequests[1].url, '/')
    assert.equal(receivedRequests[1].cookie, 'dsh-auth-newport=fresh-val')

    // Request 2b: stale cookie sent alongside fresh cookie on non-root request is filtered out
    const req2b = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace/assets/app.js',
      headers: {
        cookie: '__dshws_default-workspace__dsh-auth-oldport=stale-val; __dshws_default-workspace__dsh-auth-newport=fresh-val',
      },
    })
    assert.equal(req2b.status, 200)
    assert.equal(receivedRequests[2].cookie, 'dsh-auth-newport=fresh-val')

    // Request 3: missing trailing slash redirects 302 to trailing slash path with no-store
    const req3 = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace',
    })
    assert.equal(req3.status, 302)
    assert.equal(req3.headers.location, '/dsh-isolated-workspaces/space-proxy/default-workspace/')
    assert.equal(req3.headers['cache-control'], 'no-store')
  } finally {
    if (typeof dispose === 'function') dispose()
    upstream.closeAllConnections?.()
    await new Promise((resolve) => upstream.close(resolve))
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})
