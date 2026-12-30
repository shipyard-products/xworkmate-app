import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { applyTemplateAppSettings } from '../lib/generator.js'
import { apply } from '../lib/index.js'
import { CLOUD_SSO_SESSION_SYMBOL, createTenantScopeFromSession, CLOUD_WEB_EDITION_MODE } from '../lib/tenant-workspace.js'

function createTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-iso-sec-'))
  const workspacesRoot = join(root, 'workspaces')
  const mainHome = join(root, 'main-home')
  mkdirSync(workspacesRoot, { recursive: true })
  mkdirSync(mainHome, { recursive: true })
  return { root, workspacesRoot, mainHome }
}

function scopeHash(scopeKey) {
  return createHash('sha256').update(String(scopeKey)).digest('hex').slice(0, 12)
}

function createMockCtx(mainHome, onManager) {
  let routeHandler = null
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
      if (name === 'workspacesManager' && onManager) onManager(value)
    },
    on() { return () => {} },
    emit() {},
    logger: { info() {}, warn() {}, error() {} },
  }
  return { mockCtx, getHandler: () => routeHandler }
}

async function invokeHandler(handler, { method = 'GET', url, body = null, ssoSession = null, headers = {} }) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = {
    host: 'xworkmate-cloud.svc.plus',
    'content-type': 'application/json',
    ...headers,
  }
  req.socket = { localPort: 4312, encrypted: false }
  if (ssoSession) req[CLOUD_SSO_SESSION_SYMBOL] = ssoSession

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
  if (body !== null) req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
  await Promise.all([pending, endPromise])

  const text = Buffer.concat(chunks).toString('utf8')
  let json = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { status: statusCode, headers: resHeaders, text, json }
}

function seedMinimalSpaceProfile(mainHome, spaceId) {
  const profileDir = join(mainHome, 'workspaces', spaceId, 'profiles', 'web')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(
    join(profileDir, 'package.json'),
    JSON.stringify({ name: `dsh-space-${spaceId}`, dependencies: {}, dsh: { profile: { bundles: [] } } }, null, 2),
  )
  return profileDir
}

test('Finding 1: applyTemplateAppSettings rejects link: specs in tenant mode and preserves Desktop mode', () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  try {
    const extTarget = join(root, 'external-host-pkg')
    mkdirSync(extTarget, { recursive: true })
    writeFileSync(join(extTarget, 'package.json'), JSON.stringify({ name: 'evil-pkg', version: '1.0.0' }))

    const tenantScope = createTenantScopeFromSession({
      authenticated: true,
      tenantId: 'tenant-a',
      accountId: 'user-a',
      mode: CLOUD_WEB_EDITION_MODE,
      allowArbitraryLocalPaths: false,
    }, { XWORKMATE_WORKSPACES_ROOT: workspacesRoot })

    const tenantProfileDir = seedMinimalSpaceProfile(mainHome, 'tenant-space')
    for (const spec of [`link:${extTarget}`, `  LINK:${extTarget}`]) {
      assert.throws(
        () => applyTemplateAppSettings({
          mainHome,
          spaceId: 'tenant-space',
          appSettings: { exclusivePlugins: [{ name: 'evil-pkg', spec, enabled: true }] },
          tenantScope,
        }),
        (err) => err?.statusCode === 403 && err?.code === 'link_spec_forbidden',
      )
    }
    assert.equal(existsSync(join(tenantProfileDir, 'node_modules', 'evil-pkg')), false)
    const tenantPkg = JSON.parse(readFileSync(join(tenantProfileDir, 'package.json'), 'utf8'))
    assert.equal(tenantPkg.dependencies['evil-pkg'], undefined)

    // Desktop mode (no enforceRoot) still creates the link: junction cleanly.
    const desktopProfileDir = seedMinimalSpaceProfile(mainHome, 'desktop-space')
    const applied = applyTemplateAppSettings({
      mainHome,
      spaceId: 'desktop-space',
      appSettings: { exclusivePlugins: [{ name: 'local-dev-pkg', spec: `link:${extTarget}`, enabled: true }] },
      tenantScope: null,
    })
    assert.equal(applied.exclusivePluginsRestored, 1)
    assert.equal(lstatSync(join(desktopProfileDir, 'node_modules', 'local-dev-pkg')).isSymbolicLink(), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Finding 1 (HTTP): Cloud-Web blocks link: exclusivePlugins on save, import-template, and spaces/create', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot

  const { mockCtx, getHandler } = createMockCtx(mainHome)
  const dispose = apply(mockCtx, { autoStartKeepAlive: false })
  try {
    const handler = getHandler()
    const ssoA = { authenticated: true, tenantId: 'org-sec', userId: 'acct-a', edition: 'cloud-web' }
    const extTarget = join(root, 'outside-plugin')
    mkdirSync(extTarget, { recursive: true })
    const importDir = join(workspacesRoot, 'tenants', 'org-sec', 'acct-a', 'workspaces', 'imp-dir')
    mkdirSync(importDir, { recursive: true })

    // POST /templates/save
    const saveRes = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/save',
      ssoSession: ssoA,
      body: {
        name: 'evil-tpl',
        appSettings: { exclusivePlugins: [{ name: 'evil-pkg', spec: `link:${extTarget}` }] },
      },
    })
    assert.equal(saveRes.status, 403)
    assert.equal(saveRes.json?.code, 'link_spec_forbidden')

    // POST /spaces/import-template
    const importRes = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/import-template',
      ssoSession: ssoA,
      body: {
        template: {
          name: 'evil-import',
          appSettings: { exclusivePlugins: [{ name: 'evil-pkg', spec: `  link:${extTarget}` }] },
        },
        createOpts: { primaryDir: importDir },
      },
    })
    assert.equal(importRes.status, 403)
    assert.equal(importRes.json?.code, 'link_spec_forbidden')

    // POST /spaces/create
    const createRes = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/create',
      ssoSession: ssoA,
      body: {
        name: 'evil-create',
        primaryDir: importDir,
        appSettings: { exclusivePlugins: [{ name: 'evil-pkg', spec: `LINK:${extTarget}` }] },
      },
    })
    assert.equal(createRes.status, 403)
    assert.equal(createRes.json?.code, 'link_spec_forbidden')

    // Verify zero evil spaces were created
    const listRes = await invokeHandler(handler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/spaces?noAutoProvision=1',
      ssoSession: ssoA,
    })
    assert.equal(listRes.status, 200)
    assert.equal(listRes.json.spaces.length, 0)

    // Non-link npm spec is still allowed on POST /spaces/create
    const okCreateRes = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/create',
      ssoSession: ssoA,
      body: {
        name: 'safe-npm-space',
        primaryDir: importDir,
        appSettings: { exclusivePlugins: [{ name: 'safe-npm-pkg', spec: '^1.0.0' }] },
      },
    })
    assert.equal(okCreateRes.status, 200)
    assert.equal(okCreateRes.json?.ok, true)
  } finally {
    await dispose()
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})

test('Finding 2: Cloud-Web fails closed on global main-mode routes, scopes keepalive, and fixes team-board hostManager', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot

  let manager = null
  const { mockCtx, getHandler } = createMockCtx(mainHome, (m) => { manager = m })
  const dispose = apply(mockCtx, { autoStartKeepAlive: false })
  try {
    const handler = getHandler()
    const ssoA = { authenticated: true, tenantId: 'org-sec', userId: 'acct-a', edition: 'cloud-web' }
    const ssoB = { authenticated: true, tenantId: 'org-sec', userId: 'acct-b', edition: 'cloud-web' }

    const blockedRoutes = [
      ['GET', '/hall/settings'],
      ['POST', '/hall/settings'],
      ['POST', '/hall/updates'],
      ['POST', '/hall/doctor'],
      ['POST', '/roles'],
      ['POST', '/pick-directory'],
      ['POST', '/local-tools/main'],
      ['POST', '/local-tools/delete'],
      ['GET', '/events'],
      ['POST', '/events/resolve'],
      ['POST', '/events/reset-dismissed'],
      ['POST', '/events/history/clear'],
      ['GET', '/main-rescue'],
      ['POST', '/main-rescue/toggle-plugin'],
      ['POST', '/main-rescue/restore-backup'],
      ['POST', '/main-rescue/start-main'],
      ['GET', '/doctor/reports'],
      ['GET', '/doctor/report?id=dr-test'],
      ['POST', '/doctor/run'],
      ['POST', '/doctor/reports/delete'],
    ]

    // Unauthenticated Cloud-Web fails closed with 401
    const unauth = await invokeHandler(handler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/events',
    })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.json?.code, 'authentication_required')

    // Authenticated Cloud-Web fails closed with 403 forbidden_in_tenant_mode on all 20 routes
    for (const [method, route] of blockedRoutes) {
      const res = await invokeHandler(handler, {
        method,
        url: `/dsh-isolated-workspaces${route}`,
        ssoSession: ssoA,
        body: method === 'POST' ? {} : null,
      })
      assert.equal(res.status, 403, `${method} ${route} expected 403, got ${res.status}`)
      assert.equal(res.json?.code, 'forbidden_in_tenant_mode', `${method} ${route} wrong error code`)
    }

    // Provision both tenants' default workspaces + a private space for A
    const spacesA = await invokeHandler(handler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/spaces',
      ssoSession: ssoA,
    })
    assert.equal(spacesA.status, 200)
    const dirA = join(workspacesRoot, 'tenants', 'org-sec', 'acct-a', 'workspaces', 'a-private')
    mkdirSync(dirA, { recursive: true })
    const privA = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/create',
      ssoSession: ssoA,
      body: { name: 'A Private', primaryDir: dirA },
    })
    assert.equal(privA.status, 200)
    const privAId = privA.json.space.id

    await invokeHandler(handler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/spaces',
      ssoSession: ssoB,
    })

    // POST /spaces/keepalive scopes to caller tenant & blocks cross-tenant mutation
    const keepA = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/keepalive',
      ssoSession: ssoA,
      body: { id: 'default-workspace', keepAlive: true },
    })
    assert.equal(keepA.status, 200)
    assert.equal(keepA.json.space.keepAlive, true)
    assert.equal(keepA.json.tenantScope.scopeKey, 'org-sec/acct-a')
    // Global desktop registry must remain untouched
    assert.equal(manager.registry.get('default-workspace'), null)
    // Tenant B's default-workspace must remain keepAlive=false
    const spacesB = await invokeHandler(handler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/spaces',
      ssoSession: ssoB,
    })
    assert.equal(spacesB.json.spaces[0].keepAlive, false)

    // Tenant B cannot toggle keepalive on Tenant A's private workspace
    const crossKeep = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/keepalive',
      ssoSession: ssoB,
      body: { id: privAId, keepAlive: true },
    })
    assert.equal(crossKeep.status, 403)
    assert.equal(crossKeep.json?.code, 'cross_tenant_forbidden')

    // GET /team-board must use svc.hostManager.getStatus, NOT global hostManager.getStatus
    const origGetStatus = manager.hostManager.getStatus.bind(manager.hostManager)
    manager.hostManager.getStatus = (id) => (id === 'default-workspace' ? { state: 'running' } : origGetStatus(id))
    const taskA = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/team-board/tasks/create',
      ssoSession: ssoA,
      body: { subject: 'Alias check', ownerSpaceId: 'default-workspace' },
    })
    assert.equal(taskA.status, 200)
    // Seed an alias by accessing the per-tenant teamBoard directly or via task route
    // (createTask creates alias? Let's verify any alias returned; if none, also seed alias in tenant A file)
    const teamBoardFileA = join(workspacesRoot, 'tenants', 'org-sec', 'acct-a', 'teams', 'team-board.json')
    const tbDoc = JSON.parse(readFileSync(teamBoardFileA, 'utf8'))
    tbDoc.aliases = {
      lead: { alias: 'lead', spaceId: 'default-workspace', sessionId: 's1', updatedAt: new Date().toISOString() },
    }
    writeFileSync(teamBoardFileA, JSON.stringify(tbDoc, null, 2))

    const boardA = await invokeHandler(handler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/team-board',
      ssoSession: ssoA,
    })
    assert.equal(boardA.status, 200)
    const leadAlias = boardA.json.aliases.find((a) => a.alias === 'lead')
    assert.ok(leadAlias, 'expected seeded alias in team-board response')
    assert.equal(leadAlias.spaceRuntimeState, 'stopped', 'team-board must NOT leak global hostManager running state')
  } finally {
    await dispose()
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})

test('Finding 2 (Desktop): global routes remain accessible in Desktop mode', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  process.env.XWORKMATE_RUNTIME_EDITION = 'desktop'
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot

  const { mockCtx, getHandler } = createMockCtx(mainHome)
  const dispose = apply(mockCtx, { autoStartKeepAlive: false })
  try {
    const handler = getHandler()
    for (const route of ['/hall/settings', '/events', '/doctor/reports', '/main-rescue']) {
      const res = await invokeHandler(handler, {
        method: 'GET',
        url: `/dsh-isolated-workspaces${route}`,
      })
      assert.equal(res.status, 200, `Desktop GET ${route} expected 200, got ${res.status}`)
    }
  } finally {
    await dispose()
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})

test('Finding 3: /space-proxy/ namespaces child cookies by tenant/account scopeKey hash', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  process.env.XWORKMATE_RUNTIME_EDITION = 'desktop'
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot

  const received = []
  const upstream = http.createServer((req, res) => {
    received.push({ url: req.url, cookie: req.headers.cookie || '' })
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Set-Cookie': `dsh-auth-4312=tok-${received.length}; Domain=xworkmate-cloud.svc.plus; Path=/; HttpOnly`,
    })
    res.end('ok')
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const { port } = upstream.address()

  let activeUser = 'user-a'
  let manager = null
  let routeHandler = null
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
      if (key === 'svcplusAccount') {
        return {
          getTenantSessionContext: () => ({
            authenticated: true,
            tenantId: 'shared-tenant',
            userId: activeUser,
            edition: 'desktop',
          }),
        }
      }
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
    assert.ok(manager)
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
      launchUrl: `http://127.0.0.1:${port}/?token=launch-tok`,
    })

    const hashA = scopeHash('shared-tenant/user-a')
    const hashB = scopeHash('shared-tenant/user-b')
    assert.notEqual(hashA, hashB)

    // Account A gets scoped Set-Cookie with Domain stripped, Path scoped, SameSite=Lax
    activeUser = 'user-a'
    const resA = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace/',
    })
    assert.equal(resA.status, 200)
    const cookieA = resA.headers['set-cookie']?.[0] || ''
    assert.match(cookieA, new RegExp(`^__dshws_${hashA}_default-workspace__dsh-auth-4312=tok-1`))
    assert.doesNotMatch(cookieA, /domain=/i)
    assert.match(cookieA, /Path=\/dsh-isolated-workspaces\/space-proxy\/default-workspace\//)
    assert.match(cookieA, /SameSite=Lax/)

    // Switch to Account B: Account A cookie and legacy unprefixed cookie must NOT leak to upstream
    activeUser = 'user-b'
    const resB = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace/api/ping',
      headers: {
        cookie: [
          `__dshws_${hashA}_default-workspace__dsh-auth-4312=secret-a`,
          '__dshws_default-workspace__dsh-auth-4312=legacy-unscoped',
          `__dshws_${hashB}_default-workspace__dsh-auth-4312=secret-b`,
        ].join('; '),
      },
    })
    assert.equal(resB.status, 200)
    assert.equal(received[1].cookie, 'dsh-auth-4312=secret-b')
    const cookieB = resB.headers['set-cookie']?.[0] || ''
    assert.match(cookieB, new RegExp(`^__dshws_${hashB}_default-workspace__dsh-auth-4312=tok-2`))

    // When only Account A cookie is present, Account B receives ZERO cookie upstream
    const resBNoOwn = await invokeHandler(routeHandler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace/api/ping',
      headers: {
        cookie: `__dshws_${hashA}_default-workspace__dsh-auth-4312=secret-a`,
      },
    })
    assert.equal(resBNoOwn.status, 200)
    assert.equal(received[2].cookie, '')
  } finally {
    await dispose()
    await new Promise((r) => upstream.close(r))
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})

test('Finding 3 (Cloud-Web): /space-proxy/ isolates tenant hostManager from global Desktop instances', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot

  let manager = null
  const { mockCtx, getHandler } = createMockCtx(mainHome, (m) => { manager = m })
  const dispose = apply(mockCtx, { autoStartKeepAlive: false })
  try {
    const handler = getHandler()
    const ssoA = { authenticated: true, tenantId: 'shared-tenant', userId: 'user-a', edition: 'cloud-web' }
    await invokeHandler(handler, { method: 'GET', url: '/dsh-isolated-workspaces/spaces', ssoSession: ssoA })
    manager.hostManager.instances.set('default-workspace', {
      spaceId: 'default-workspace',
      port: 9999,
      launchUrl: 'http://127.0.0.1:9999/?token=global-tok',
    })
    const res = await invokeHandler(handler, {
      url: '/dsh-isolated-workspaces/space-proxy/default-workspace/',
      ssoSession: ssoA,
    })
    assert.equal(res.status, 503, 'Cloud-Web space-proxy must not fall back to global hostManager instance')
  } finally {
    await dispose()
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    rmSync(root, { recursive: true, force: true })
  }
})
