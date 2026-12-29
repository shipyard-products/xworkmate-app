import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../lib/index.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { ScenarioCatalogStore } from '../lib/scenario-catalog.js'
import { TeamBoardStore } from '../lib/team-board.js'
import {
  CLOUD_SSO_SESSION_SYMBOL,
  CLOUD_WEB_EDITION_MODE,
  DESKTOP_EDITION_MODE,
  assertCrossTenantAccess,
  createTenantScopeFromSession,
  resolveActiveWorkspaceSession,
  resolveRequestTenantSession,
  resolveTenantAccountDirs,
} from '../lib/tenant-workspace.js'

function createTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-mt-auto-'))
  const workspacesRoot = join(root, 'mnt-xworkmate')
  const mainHome = join(root, 'main-home')
  mkdirSync(workspacesRoot, { recursive: true })
  mkdirSync(mainHome, { recursive: true })
  return { root, workspacesRoot, mainHome }
}

function createFakeAccountCtx({ edition, authenticated = true, tenantId = null, userId = null }) {
  return {
    get(key) {
      if (key === 'svcplusAccount') {
        return {
          getTenantSessionContext: () => ({
            authenticated,
            tenantId,
            userId,
            role: 'tenant',
            roles: ['tenant'],
            isAdminOrOperator: false,
            edition,
            bridgeServerUrl: authenticated ? 'https://bridge.svc.plus' : null,
          }),
        }
      }
      return undefined
    },
    on() { return () => {} },
    emit() {},
    provide() {},
    logger: { info() {}, warn() {}, error() {} },
  }
}

async function invokeHandler(handler, { method = 'GET', url = '/dsh-isolated-workspaces/spaces', body = null, ssoSession = null, headers = {} }) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = {
    host: '127.0.0.1:4312',
    'content-type': 'application/json',
    ...headers,
  }
  req.socket = { localPort: 4312, encrypted: false }
  if (ssoSession) {
    req[CLOUD_SSO_SESSION_SYMBOL] = ssoSession
  }

  let statusCode = 200
  let resHeaders = {}
  const chunks = []
  const res = {
    writeHead(code, hdrs = {}) {
      statusCode = code
      resHeaders = hdrs
    },
    end(payload) {
      if (payload !== undefined) chunks.push(Buffer.from(payload))
    },
  }

  const pending = handler(req, res)
  await new Promise((resolve) => setTimeout(resolve, 10))
  if (body !== null) {
    req.emit('data', Buffer.from(JSON.stringify(body)))
  }
  req.emit('end')
  await pending

  const text = Buffer.concat(chunks).toString('utf8')
  let json = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { status: statusCode, headers: resHeaders, text, json }
}

test('auto-provisions default workspace idempotently (0 -> 1) on Cloud-Web and signed-in Desktop', () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  try {
    const cloudEnv = { XWORKMATE_WORKSPACES_ROOT: workspacesRoot, XWORKMATE_RUNTIME_EDITION: 'cloud-web' }
    const cloudCtx = createFakeAccountCtx({
      edition: 'cloud-web',
      tenantId: 'shared-tenant',
      userId: 'user-a',
    })
    const cloudSession = resolveActiveWorkspaceSession(cloudCtx, cloudEnv)
    assert.equal(cloudSession.mode, CLOUD_WEB_EDITION_MODE)
    assert.equal(cloudSession.accountId, 'user-a')
    assert.equal(cloudSession.scopeKey, 'shared-tenant/user-a')

    const scopeA = createTenantScopeFromSession(cloudSession, cloudEnv)
    const dirsA = resolveTenantAccountDirs('shared-tenant', 'user-a', cloudEnv)
    assert.equal(scopeA.workspacesRoot, dirsA.workspaces)
    assert.equal(scopeA.defaultWorkspaceDir, dirsA.defaultWorkspace)
    assert.equal(scopeA.teamsRoot, dirsA.teams)
    assert.equal(scopeA.scenariosRoot, dirsA.scenarios)

    const regA = new WorkspaceRegistry({ tenantScope: scopeA })
    assert.equal(regA.list({ includeArchived: false }).length, 0)

    const first = regA.ensureDefaultWorkspace()
    assert.equal(first.created, true)
    assert.equal(first.workspaces.length, 1)
    assert.equal(first.workspace.id, 'default-workspace')
    assert.equal(first.workspace.autoProvisioned, true)
    assert.equal(first.workspace.tenantId, 'shared-tenant')
    assert.equal(first.workspace.accountId, 'user-a')
    assert.ok(existsSync(first.workspace.primaryDir))
    assert.deepEqual(regA.getAppSettingsSyncTargets(), ['default-workspace'])

    // Idempotent second call must NOT create a duplicate workspace.
    const second = regA.ensureDefaultWorkspace()
    assert.equal(second.created, false)
    assert.equal(second.workspace.id, 'default-workspace')
    assert.equal(regA.list({ includeArchived: false }).length, 1)

    // Path traversal blocked on Cloud-Web tenant root.
    assert.throws(() => regA.create({
      name: 'escape',
      primaryDir: join(workspacesRoot, 'tenants', 'shared-tenant', 'user-b', 'workspaces'),
    }), /path escape blocked/)

    // Signed-in Desktop keeps arbitrary local paths intact while auto-provisioning default workspace.
    const desktopCtx = createFakeAccountCtx({
      edition: 'desktop',
      tenantId: 'shared-tenant',
      userId: 'user-desktop',
    })
    const desktopSession = resolveActiveWorkspaceSession(desktopCtx, { XWORKMATE_RUNTIME_EDITION: 'desktop' })
    assert.equal(desktopSession.mode, DESKTOP_EDITION_MODE)
    assert.equal(desktopSession.allowArbitraryLocalPaths, true)

    const desktopReg = new WorkspaceRegistry({ mainHome })
    const desktopEnsured = desktopReg.ensureDefaultWorkspace({
      tenantId: desktopSession.tenantId,
      accountId: desktopSession.accountId,
    })
    assert.equal(desktopEnsured.created, true)
    const arbitraryDir = join(root, 'custom-desktop-project')
    mkdirSync(arbitraryDir, { recursive: true })
    const localWs = desktopReg.create({ name: 'Local Arbitrary', primaryDir: arbitraryDir })
    assert.ok(localWs.id)
    assert.equal(desktopReg.list({ includeArchived: false }).length, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('strict per-account isolation across workspaces, Agent Teams, and Scenario Catalog within a shared tenant', () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  try {
    const cloudEnv = { XWORKMATE_WORKSPACES_ROOT: workspacesRoot, XWORKMATE_RUNTIME_EDITION: 'cloud-web' }
    const sessionA = resolveActiveWorkspaceSession(
      createFakeAccountCtx({ edition: 'cloud-web', tenantId: 'shared-tenant', userId: 'user-a' }),
      cloudEnv,
    )
    const sessionB = resolveActiveWorkspaceSession(
      createFakeAccountCtx({ edition: 'cloud-web', tenantId: 'shared-tenant', userId: 'user-b' }),
      cloudEnv,
    )
    const scopeA = createTenantScopeFromSession(sessionA, cloudEnv)
    const scopeB = createTenantScopeFromSession(sessionB, cloudEnv)

    assert.throws(() => assertCrossTenantAccess(sessionA, 'shared-tenant', 'user-b'), /cross_tenant_forbidden/)
    assert.throws(() => assertCrossTenantAccess(sessionA, 'other-tenant', 'user-a'), /cross_tenant_forbidden/)

    const regA = new WorkspaceRegistry({ tenantScope: scopeA })
    const regB = new WorkspaceRegistry({ tenantScope: scopeB })
    const wsA = regA.ensureDefaultWorkspace().workspace
    const customDirA = join(scopeA.workspacesRoot, 'proj-alpha')
    mkdirSync(customDirA, { recursive: true })
    const projA = regA.create({ name: 'Alpha Private', primaryDir: customDirA })

    const wsB = regB.ensureDefaultWorkspace().workspace
    assert.notEqual(wsA.primaryDir, wsB.primaryDir)
    assert.equal(regB.get(projA.id), null)
    assert.deepEqual(regB.list({ includeArchived: false }).map((s) => s.id), ['default-workspace'])

    // TeamBoardStore strictly separated under tenants/<tenantId>/<accountId>/teams/team-board.json
    const teamA = new TeamBoardStore(mainHome, { tenantScope: scopeA })
    const teamB = new TeamBoardStore(mainHome, { tenantScope: scopeB })
    assert.notEqual(teamA.filePath, teamB.filePath)
    assert.ok(teamA.filePath.includes(join('tenants', 'shared-tenant', 'user-a', 'teams')))
    assert.ok(teamB.filePath.includes(join('tenants', 'shared-tenant', 'user-b', 'teams')))

    const taskA = teamA.createTask({ subject: 'User A private task', ownerSpaceId: projA.id })
    teamA.upsertAlias({ alias: 'architect', spaceId: projA.id, sessionId: 'sess-a1' })
    assert.equal(teamB.listTasks().length, 0)
    assert.equal(teamB.listAliases().length, 0)
    assert.equal(teamB.getTask(taskA.id), null)
    assert.equal(teamB.getAlias('architect'), null)

    // ScenarioCatalogStore auto-seeds bundled *.scenario.json per account & binds to own default workspace
    const catA = new ScenarioCatalogStore({ mainHome, tenantScope: scopeA })
    const catB = new ScenarioCatalogStore({ mainHome, tenantScope: scopeB })
    const seededA = catA.ensureSeeded({ defaultWorkspace: wsA })
    const seededB = catB.ensureSeeded({ defaultWorkspace: wsB })
    assert.ok(seededA.seededCount >= 1)
    assert.ok(seededB.seededCount >= 1)
    assert.equal(seededA.scenarios[0].boundWorkspaceId, wsA.id)
    assert.equal(seededB.scenarios[0].boundWorkspaceId, wsB.id)
    assert.equal(seededA.scenarios[0].accountId, 'user-a')
    assert.equal(seededB.scenarios[0].accountId, 'user-b')

    // Re-seeding is idempotent and preserves custom binding
    catA.bindToWorkspace(seededA.scenarios[0].id, projA)
    const reseedA = catA.ensureSeeded({ defaultWorkspace: wsA })
    assert.equal(reseedA.seededCount, 0)
    assert.equal(catA.get(seededA.scenarios[0].id).boundWorkspaceId, projA.id)

    // Custom scenarios never leak across accounts, and binding cross-tenant workspace throws 403
    catA.upsertCustom({ id: 'custom-a', titleZh: 'A 专属场景', promptZh: 'run a' })
    assert.equal(catB.get('custom-a'), null)
    assert.throws(() => catB.bindToWorkspace('custom-a', projA), /cross_tenant_forbidden/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('HTTP routes enforce Cloud-Web auth/isolation, auto-provision workspaces, auto-populate sync targets, and support fallback creation', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  const prevTenant = process.env.XWORKMATE_TENANT_ID
  const prevAccount = process.env.XWORKMATE_ACCOUNT_ID
  process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot
  delete process.env.XWORKMATE_TENANT_ID
  delete process.env.XWORKMATE_ACCOUNT_ID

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
    provide() {},
    on() { return () => {} },
    emit() {},
    logger: { info() {}, warn() {}, error() {} },
  }

  const dispose = apply(mockCtx, { autoStartKeepAlive: false })
  try {
    assert.equal(typeof routeHandler, 'function')

    const ssoA = {
      authenticated: true,
      tenantId: 'shared-tenant',
      userId: 'user-a',
      edition: 'cloud-web',
    }
    const ssoB = {
      authenticated: true,
      tenantId: 'shared-tenant',
      userId: 'user-b',
      edition: 'cloud-web',
    }

    // 1. Unauthenticated Cloud-Web requests fail closed with 401
    const unauth = await invokeHandler(routeHandler, { method: 'GET', url: '/dsh-isolated-workspaces/spaces' })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.json?.code, 'authentication_required')

    // 2. user-a GET /spaces auto-provisions default workspace (0 -> 1)
    const spacesA1 = await invokeHandler(routeHandler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/spaces',
      ssoSession: ssoA,
    })
    assert.equal(spacesA1.status, 200)
    assert.equal(spacesA1.json.spaces.length, 1)
    assert.equal(spacesA1.json.spaces[0].id, 'default-workspace')
    assert.equal(spacesA1.json.tenantScope.scopeKey, 'shared-tenant/user-a')

    // 3. user-a GET /catalog auto-populates appSettingsSyncTargets
    const catA = await invokeHandler(routeHandler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/catalog',
      ssoSession: ssoA,
    })
    assert.equal(catA.status, 200)
    assert.deepEqual(catA.json.appSettingsSyncTargets, ['default-workspace'])
    assert.equal(catA.json.tenantScope.scopeKey, 'shared-tenant/user-a')

    // 4. user-a GET /scenarios auto-seeds curated scenarios bound to user-a's default workspace
    const scenA = await invokeHandler(routeHandler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/scenarios',
      ssoSession: ssoA,
    })
    assert.equal(scenA.status, 200)
    assert.ok(scenA.json.scenarios.length >= 1)
    assert.equal(scenA.json.defaultWorkspaceId, 'default-workspace')
    assert.equal(scenA.json.scenarios[0].boundWorkspaceId, 'default-workspace')

    // 5. user-a creates a private team task & private workspace
    const customDirA = join(workspacesRoot, 'tenants', 'shared-tenant', 'user-a', 'workspaces', 'secret-a')
    mkdirSync(customDirA, { recursive: true })
    const createA = await invokeHandler(routeHandler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/create',
      ssoSession: ssoA,
      body: { name: 'Secret A', primaryDir: customDirA },
    })
    assert.equal(createA.status, 200)
    const secretSpaceId = createA.json.space.id

    const taskA = await invokeHandler(routeHandler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/team-board/tasks/create',
      ssoSession: ssoA,
      body: { subject: 'A-only task', ownerSpaceId: secretSpaceId },
    })
    assert.equal(taskA.status, 200)

    // 6. user-b sees ONLY its own default workspace and 0 of user-a's spaces/tasks
    const spacesB = await invokeHandler(routeHandler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/spaces',
      ssoSession: ssoB,
    })
    assert.equal(spacesB.status, 200)
    assert.deepEqual(spacesB.json.spaces.map((s) => s.id), ['default-workspace'])
    assert.equal(spacesB.json.tenantScope.scopeKey, 'shared-tenant/user-b')

    const teamB = await invokeHandler(routeHandler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/team-board',
      ssoSession: ssoB,
    })
    assert.equal(teamB.status, 200)
    assert.equal(teamB.json.tasks.length, 0)

    // 7. Cross-tenant spoofing & mutation attempts fail with 403 cross_tenant_forbidden
    const spoofGet = await invokeHandler(routeHandler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/spaces?tenantId=shared-tenant&accountId=user-a',
      ssoSession: ssoB,
    })
    assert.equal(spoofGet.status, 403)
    assert.equal(spoofGet.json.code, 'cross_tenant_forbidden')

    const spoofSync = await invokeHandler(routeHandler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/app-settings/sync',
      ssoSession: ssoB,
      body: { spaceIds: [secretSpaceId] },
    })
    assert.equal(spoofSync.status, 403)
    assert.equal(spoofSync.json.code, 'cross_tenant_forbidden')

    const spoofBind = await invokeHandler(routeHandler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/scenarios/bind',
      ssoSession: ssoB,
      body: { scenarioId: 'sre-closed-loop', workspaceId: secretSpaceId },
    })
    assert.equal(spoofBind.status, 403)
    assert.equal(spoofBind.json.code, 'cross_tenant_forbidden')

    const spoofDelete = await invokeHandler(routeHandler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/delete',
      ssoSession: ssoB,
      body: { id: secretSpaceId },
    })
    assert.equal(spoofDelete.status, 403)
    assert.equal(spoofDelete.json.code, 'cross_tenant_forbidden')

    // 8. Fallback ensure-default after deleting user-b's default workspace recreates it cleanly
    const delB = await invokeHandler(routeHandler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/delete',
      ssoSession: ssoB,
      body: { id: 'default-workspace' },
    })
    assert.equal(delB.status, 200)

    const emptyB = await invokeHandler(routeHandler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/spaces?noAutoProvision=1',
      ssoSession: ssoB,
    })
    assert.equal(emptyB.status, 200)
    assert.equal(emptyB.json.spaces.length, 0)

    const recreatedB = await invokeHandler(routeHandler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/ensure-default',
      ssoSession: ssoB,
      body: {},
    })
    assert.equal(recreatedB.status, 200)
    assert.equal(recreatedB.json.created, true)
    assert.equal(recreatedB.json.workspace.id, 'default-workspace')
    assert.deepEqual(recreatedB.json.appSettingsSyncTargets, ['default-workspace'])

    // 9. Verify client.js renders the fallback button & auto-populate logic
    const clientSrc = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
    assert.ok(clientSrc.includes('data-dshws-auto-create-default'))
    assert.ok(clientSrc.includes('自动创建默认工作空间'))
    assert.ok(clientSrc.includes('/spaces/ensure-default'))
    assert.ok(clientSrc.includes('data-dshws-tenant-scope'))
  } finally {
    await dispose()
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    if (prevTenant === undefined) delete process.env.XWORKMATE_TENANT_ID
    else process.env.XWORKMATE_TENANT_ID = prevTenant
    if (prevAccount === undefined) delete process.env.XWORKMATE_ACCOUNT_ID
    else process.env.XWORKMATE_ACCOUNT_ID = prevAccount
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveRequestTenantSession verifies xc_session cookie on Cloud-Web via mock fetch and caches by SHA-256 hash', async () => {
  let calls = 0
  const env = {
    DSH_ACCOUNTS_SSO_ENABLED: 'true',
    DSH_ACCOUNTS_SSO_BASE_URL: 'https://accounts.example.test',
    DSH_ACCOUNTS_SSO_CACHE_TTL_MS: '60000',
    XWORKMATE_RUNTIME_EDITION: 'cloud-web',
    XWORKMATE_WORKSPACES_ROOT: '/mnt/xworkmate',
  }
  const fetchFn = async (url, init) => {
    calls += 1
    assert.equal(url, 'https://accounts.example.test/api/auth/session')
    assert.equal(init.headers.cookie, 'xc_session=tok-mt-test-1')
    return {
      status: 200,
      async json() {
        return { user: { id: 'acct-42', tenantId: 'org-seven', email: 'dev@example.test' } }
      },
    }
  }
  const req = { headers: { cookie: 'other=1; xc_session=tok-mt-test-1' } }
  const first = await resolveRequestTenantSession({}, req, env, { fetchFn })
  const second = await resolveRequestTenantSession({}, req, env, { fetchFn })
  assert.equal(calls, 1)
  assert.equal(first.authenticated, true)
  assert.equal(first.scopeKey, 'org-seven/acct-42')
  assert.equal(second.scopeKey, 'org-seven/acct-42')
})
