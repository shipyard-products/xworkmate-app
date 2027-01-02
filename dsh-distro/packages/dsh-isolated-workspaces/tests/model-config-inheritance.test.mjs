import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import yaml from 'yaml'

import { WorkspaceCredentialsProvider } from '../lib/credentials-ro.js'
import { finishCreation } from '../lib/creation.js'
import {
  generateSpaceProfile,
  listSyncableMainPluginConfigs,
  readMainLlmConfigs,
  readMainProfileManifest,
  syncAppSettingsFromMain,
  syncPluginConfigsFromMain,
} from '../lib/generator.js'
import { resolveChildLitellmKey } from '../lib/host-manager.js'
import { apply } from '../lib/index.js'
import { resolveMainProfileDir, resolveMainProfileName, resolveSpaceHome } from '../lib/paths.js'
import { sanitizeProviderPluginConfig } from '../lib/plugin-settings.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { CLOUD_SSO_SESSION_SYMBOL } from '../lib/tenant-workspace.js'

function createFakeBundleInMain(mainProfileDir, pkgName, cordisId, extraDeps = {}) {
  const pkgDir = join(mainProfileDir, 'node_modules', ...pkgName.split('/'))
  mkdirSync(join(pkgDir, 'lib'), { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: pkgName,
    version: '1.0.0',
    type: 'module',
    main: './lib/index.js',
    dependencies: extraDeps,
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 2))
  writeFileSync(join(pkgDir, 'lib', 'index.js'), 'export function apply() {}\n')
  if (cordisId) {
    writeFileSync(
      join(pkgDir, 'cordis.patch.yml'),
      `- insert:\n    - id: ${cordisId}\n      name: ${JSON.stringify(pkgName)}\n`,
    )
  }
  return pkgDir
}

function seedDesktopMainProfile(mainHome, { profileName = 'xworkmate-distro', extraBundles = [], cordisPatchYml = '' } = {}) {
  const profileDir = join(mainHome, 'profiles', profileName)
  mkdirSync(join(profileDir, 'node_modules'), { recursive: true })

  const providerBundles = [
    ['@ai-workspace-lab/dsh-aistudio-cloud-provider', 'llm-google-aistudio'],
    ['@ai-workspace-lab/dsh-nvidia-cloud-provider', 'llm-nvidia-nim'],
    ['@goodandready/dsh-ollama-cloud-provider', 'llm-ollama-cloud'],
    ['dsh-litellm-panel', 'dsh-litellm-panel'],
  ]
  const dependencies = {}
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-isolated-workspaces']

  for (const [pkgName, cordisId] of providerBundles) {
    const dir = createFakeBundleInMain(profileDir, pkgName, cordisId)
    dependencies[pkgName] = `link:${dir.replace(/\\/g, '/')}`
    bundles.push(pkgName)
  }
  for (const pkgName of extraBundles) {
    const dir = createFakeBundleInMain(profileDir, pkgName, null)
    dependencies[pkgName] = `link:${dir.replace(/\\/g, '/')}`
    bundles.push(pkgName)
  }

  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    name: `${profileName}-profile`,
    private: true,
    dependencies,
    dsh: { profile: { bundles } },
  }, null, 2))
  if (cordisPatchYml) {
    writeFileSync(join(profileDir, 'cordis.patch.yml'), cordisPatchYml)
  }
  return profileDir
}

function createMockHttpCtx(mainHome) {
  let routeHandler = null
  const ctx = {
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
  return { ctx, getHandler: () => routeHandler }
}

async function invokeHttp(handler, { method = 'GET', url, body = null, ssoSession = null }) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = {
    host: '127.0.0.1:19387',
    'content-type': 'application/json',
  }
  req.socket = { localPort: 19387, encrypted: false }
  if (ssoSession) req[CLOUD_SSO_SESSION_SYMBOL] = ssoSession

  let statusCode = 200
  const chunks = []
  let ended = false
  let doneResolve
  const donePromise = new Promise((resolve) => { doneResolve = resolve })
  const res = {
    writeHead(code) { statusCode = code },
    write(chunk) { if (chunk !== undefined) chunks.push(Buffer.from(chunk)); return true },
    end(payload) {
      if (payload !== undefined) chunks.push(Buffer.from(payload))
      if (!ended) { ended = true; doneResolve() }
    },
  }
  const pending = handler(req, res)
  await new Promise((r) => setTimeout(r, 10))
  if (body !== null) req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
  await Promise.all([pending, donePromise])
  const text = Buffer.concat(chunks).toString('utf8')
  return { status: statusCode, json: text ? JSON.parse(text) : null, text }
}

function parsePatchRows(patchText) {
  const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: (v) => v }
  const doc = yaml.parseDocument(patchText, { customTags: [JS_TAG], logLevel: 'silent' })
  return doc.toJS() || []
}

test('resolveMainProfileName & resolveMainProfileDir follow precedence and detect profiles/xworkmate-distro', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-profile-resolve-'))
  const prevProfileEnv = process.env.DSH_PROFILE
  delete process.env.DSH_PROFILE
  try {
    const mainHome = join(root, 'dsh-home')
    mkdirSync(mainHome, { recursive: true })

    // Default fallback when neither xworkmate-distro nor desktop exists
    assert.equal(resolveMainProfileName(mainHome), 'desktop')

    // Auto-detects profiles/desktop when present
    mkdirSync(join(mainHome, 'profiles', 'desktop'), { recursive: true })
    assert.equal(resolveMainProfileName(mainHome), 'desktop')

    // Prefers profiles/xworkmate-distro when present
    mkdirSync(join(mainHome, 'profiles', 'xworkmate-distro'), { recursive: true })
    assert.equal(resolveMainProfileName(mainHome), 'xworkmate-distro')
    assert.equal(resolveMainProfileDir(mainHome), join(mainHome, 'profiles', 'xworkmate-distro'))

    // DSH_PROFILE overrides auto-detection (and rejects traversal)
    process.env.DSH_PROFILE = 'custom-env-profile'
    assert.equal(resolveMainProfileName(mainHome), 'custom-env-profile')
    process.env.DSH_PROFILE = '../escape'
    assert.equal(resolveMainProfileName(mainHome), 'xworkmate-distro')
    process.env.DSH_PROFILE = 'env-profile'

    // ctx.profileContext overrides DSH_PROFILE
    const mockCtx = { get: (k) => (k === 'profileContext' ? { profile: 'ctx-profile' } : undefined) }
    assert.equal(resolveMainProfileName(mainHome, { ctx: mockCtx }), 'ctx-profile')

    // Explicit opts.profile overrides everything
    assert.equal(resolveMainProfileName(mainHome, { ctx: mockCtx, profile: 'explicit-profile' }), 'explicit-profile')
  } finally {
    if (prevProfileEnv === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = prevProfileEnv
    rmSync(root, { recursive: true, force: true })
  }
})

test('sanitizeProviderPluginConfig preserves non-secret provider metadata and strips all literal keys', () => {
  const cleaned = sanitizeProviderPluginConfig({
    apiKeyEnv: 'GEMINI_API_KEY',
    apiKey: 'sk-literal-super-secret-value-1234567890',
    transport: 'openai-chat',
    showAllModels: true,
    apiBase: 'https://generativelanguage.googleapis.com',
    headers: { Authorization: 'Bearer sk-should-be-stripped-1234567890' },
    accounts: [
      {
        label: 'primary',
        apiKeyEnv: 'GEMINI_API_KEY_2',
        apiKey: 'AIza-literal-nested-secret-value-99999',
        enabled: true,
        tier: 'paid',
        priority: 1,
        quota: { monthlyUsd: 50 },
      },
      {
        label: 'bad-env',
        apiKeyEnv: 'Bearer sk-not-an-env-ref-1234567890',
        apiKey: 'sk-another-secret-1234567890',
      },
    ],
  })

  assert.equal(cleaned.apiKeyEnv, 'GEMINI_API_KEY')
  assert.equal(cleaned.apiKey, undefined)
  assert.equal(cleaned.headers, undefined)
  assert.equal(cleaned.transport, 'openai-chat')
  assert.equal(cleaned.showAllModels, true)
  assert.deepEqual(cleaned.accounts, [
    {
      label: 'primary',
      apiKeyEnv: 'GEMINI_API_KEY_2',
      enabled: true,
      tier: 'paid',
      priority: 1,
      quota: { monthlyUsd: 50 },
    },
    {
      label: 'bad-env',
    },
  ])
  const serialized = JSON.stringify(cleaned)
  assert.equal(serialized.includes('sk-literal'), false)
  assert.equal(serialized.includes('AIza-literal'), false)
  assert.equal(serialized.includes('sk-should-be-stripped'), false)
  assert.equal(serialized.includes('sk-another-secret'), false)
})

test('Desktop scenario-finops-cost-governance instantiation inherits xworkmate-distro cloud providers, default model, and subagent selection without leaking secrets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-finops-inherit-'))
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevProfile = process.env.DSH_PROFILE
  process.env.XWORKMATE_RUNTIME_EDITION = 'desktop'
  delete process.env.DSH_PROFILE

  const mainHome = join(root, 'dsh-home')
  mkdirSync(mainHome, { recursive: true })
  const mainPatch = [
    '- id: llm-google-aistudio',
    '  config:',
    '    apiKeyEnv: GEMINI_API_KEY',
    '    apiKey: sk-must-never-leak-aistudio-1234567890',
    '    transport: openai-chat',
    '    showAllModels: true',
    '    accounts:',
    '      - label: backup',
    '        apiKeyEnv: GEMINI_API_KEY_BACKUP',
    '        apiKey: sk-must-never-leak-account-1234567890',
    '        enabled: true',
    '- id: llm-nvidia-nim',
    '  config:',
    '    apiKeyEnv: NVIDIA_API_KEY',
    '    showAllModels: true',
    '- id: agent-default-model',
    '  config:',
    '    provider: google-aistudio',
    '    model: gemini-helium',
    '- id: subagent-model-selection-settings',
    '  config:',
    '    enabled: true',
    '    allowedModels:',
    '      - provider: nvidia-nim',
    '        model: moonshotai/kimi-k2',
    '      - provider: google-aistudio',
    '        model: gemini-helium',
    '',
  ].join('\n')

  seedDesktopMainProfile(mainHome, {
    profileName: 'xworkmate-distro',
    extraBundles: [
      '@nanmicoder/dsh-agent-teams',
      '@ai-workspace-lab/dsh-connectors',
      '@ai-workspace-lab/dsh-subagent-antigravity',
      '@deepseek-ai/dsh-subagent-claude-code',
      '@ai-workspace-lab/dsh-connector-owl',
      '@ai-workspace-lab/dsh-connector-otel-prom',
      'dsh-slack',
    ],
    cordisPatchYml: mainPatch,
  })

  const { ctx, getHandler } = createMockHttpCtx(mainHome)
  const dispose = apply(ctx, { mainHome, autoStartKeepAlive: false })
  try {
    const mainManifest = readMainProfileManifest(mainHome)
    assert.equal(mainManifest.exists, true)
    assert.notEqual(mainManifest.fingerprint, 'missing')

    const handler = getHandler()
    const res = await invokeHttp(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/instantiate',
      body: { scenarioId: 'finops-cost-governance' },
    })
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.created, true)

    const space = res.json.space
    assert.equal(space.models.defaultModel, 'google-aistudio/gemini-helium')
    assert.equal(space.models.allowSubagentOtherModels, true)
    assert.deepEqual(space.models.subagentAllowedModels, [
      'nvidia-nim/moonshotai/kimi-k2',
      'google-aistudio/gemini-helium',
    ])

    const spaceHome = resolveSpaceHome(mainHome, space.id)
    const manifest = JSON.parse(readFileSync(join(spaceHome, 'profiles', 'web', 'manifest.json'), 'utf8'))
    assert.notEqual(manifest.mainProfileFingerprint, 'missing')
    assert.equal(manifest.skippedPlugins.length, 0, `expected 0 skipped scenario plugins, got ${JSON.stringify(manifest.skippedPlugins)}`)
    assert.deepEqual(manifest.officialManagedSnapshot.defaultModel, {
      provider: 'google-aistudio',
      model: 'gemini-helium',
    })

    const pkg = JSON.parse(readFileSync(join(spaceHome, 'profiles', 'web', 'package.json'), 'utf8'))
    for (const providerPkg of [
      '@ai-workspace-lab/dsh-aistudio-cloud-provider',
      '@ai-workspace-lab/dsh-nvidia-cloud-provider',
      '@goodandready/dsh-ollama-cloud-provider',
    ]) {
      assert.ok(pkg.dsh.profile.bundles.includes(providerPkg), `expected ${providerPkg} mounted in bundles`)
    }
    assert.equal(pkg.dsh.profile.bundles.includes('dsh-litellm-panel'), false, 'admin UI panel dsh-litellm-panel must not auto-mount in child spaces')

    const patchText = readFileSync(join(spaceHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.equal(patchText.includes('sk-must-never-leak'), false, 'literal API keys must never be written to child cordis.patch.yml')

    const rows = parsePatchRows(patchText)
    const defRow = rows.find((r) => r?.id === 'agent-default-model')
    assert.deepEqual(defRow?.config, { provider: 'google-aistudio', model: 'gemini-helium' })

    const subRow = rows.find((r) => r?.id === 'subagent-model-selection-settings')
    assert.equal(subRow?.config?.enabled, true)
    assert.deepEqual(subRow?.config?.allowedModels, [
      { provider: 'nvidia-nim', model: 'moonshotai/kimi-k2' },
      { provider: 'google-aistudio', model: 'gemini-helium' },
    ])

    const aiStudioRow = rows.find((r) => r?.id === 'llm-google-aistudio')
    assert.equal(aiStudioRow?.config?.apiKeyEnv, 'GEMINI_API_KEY')
    assert.equal(aiStudioRow?.config?.transport, 'openai-chat')
    assert.equal(aiStudioRow?.config?.showAllModels, true)
    assert.equal(aiStudioRow?.config?.apiKey, undefined)
    assert.deepEqual(aiStudioRow?.config?.accounts, [
      { label: 'backup', apiKeyEnv: 'GEMINI_API_KEY_BACKUP', enabled: true },
    ])

    const nvidiaRow = rows.find((r) => r?.id === 'llm-nvidia-nim')
    assert.equal(nvidiaRow?.config?.apiKeyEnv, 'NVIDIA_API_KEY')
    assert.equal(nvidiaRow?.config?.showAllModels, true)

    // Subsequent regeneration preserves explicit user override in child space
    const userOverridePatch = `${patchText}\n- id: agent-default-model\n  config:\n    provider: nvidia-nim\n    model: moonshotai/kimi-k2\n`
    writeFileSync(join(spaceHome, 'profiles', 'web', 'cordis.patch.yml'), userOverridePatch)
    const regen = generateSpaceProfile({ space, mainHome, createSnapshot: false })
    assert.equal(regen.officialProvidersSynced?.changed, true)
    assert.equal(regen.officialProvidersSynced.nextModels.defaultModel, 'nvidia-nim/moonshotai/kimi-k2')
    const afterRows = parsePatchRows(readFileSync(join(spaceHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8'))
    const afterDef = afterRows.filter((r) => r?.id === 'agent-default-model').at(-1)
    assert.deepEqual(afterDef?.config, { provider: 'nvidia-nim', model: 'moonshotai/kimi-k2' })
  } finally {
    await dispose()
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = prevProfile
    rmSync(root, { recursive: true, force: true })
  }
})

test('generateSpaceProfile self-heals existing spaces generated when mainProfileFingerprint was missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-self-heal-'))
  const prevProfile = process.env.DSH_PROFILE
  delete process.env.DSH_PROFILE
  try {
    const mainHome = join(root, 'dsh-home')
    const primaryDir = join(root, 'finops-dir')
    mkdirSync(mainHome, { recursive: true })
    mkdirSync(primaryDir, { recursive: true })

    seedDesktopMainProfile(mainHome, {
      profileName: 'xworkmate-distro',
      cordisPatchYml: [
        '- id: llm-google-aistudio',
        '  config:',
        '    apiKeyEnv: GEMINI_API_KEY',
        '    transport: openai-chat',
        '    showAllModels: true',
        '- id: agent-default-model',
        '  config:',
        '    provider: google-aistudio',
        '    model: gemini-helium',
        '',
      ].join('\n'),
    })

    const space = {
      id: 'finops-cost-governance',
      name: 'FinOps',
      primaryDir,
      creationMode: 'template',
      isolationMode: 'isolated',
      isolationOptions: { credentialsPolicy: 'layered-ro', inheritPluginConfigsOnCreate: false },
      plugins: [],
      models: { allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [] },
    }
    // Simulate a broken pre-fix space on disk (mainProfileFingerprint: "missing")
    const spaceHome = resolveSpaceHome(mainHome, space.id)
    const webDir = join(spaceHome, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(join(webDir, 'package.json'), JSON.stringify({
      name: 'dsh-workspace-profile-finops-cost-governance',
      private: true,
      type: 'module',
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-isolated-workspaces'] } },
    }, null, 2))
    writeFileSync(join(webDir, 'manifest.json'), JSON.stringify({
      version: 3,
      spaceId: space.id,
      mainProfileFingerprint: 'missing',
      bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-isolated-workspaces'],
      managedBundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-isolated-workspaces'],
      disabledDefaultBundles: [],
      disabledSelectedBundles: [],
      managedWhitelistMcpServers: [],
      syncedMainPiAiProviders: [],
      syncedCustomPiAiProviders: [],
      officialManagedSnapshot: { defaultModel: null },
    }, null, 2))
    writeFileSync(join(webDir, 'cordis.patch.yml'), '[]\n')

    const healed = generateSpaceProfile({ space, mainHome, createSnapshot: false })
    assert.notEqual(healed.manifest.mainProfileFingerprint, 'missing')
    assert.ok(healed.bundles.includes('@ai-workspace-lab/dsh-aistudio-cloud-provider'))
    assert.equal(healed.officialProvidersSynced?.changed, true)
    assert.equal(healed.officialProvidersSynced.nextModels.defaultModel, 'google-aistudio/gemini-helium')

    const rows = parsePatchRows(readFileSync(join(webDir, 'cordis.patch.yml'), 'utf8'))
    assert.deepEqual(rows.find((r) => r?.id === 'agent-default-model')?.config, {
      provider: 'google-aistudio',
      model: 'gemini-helium',
    })
    assert.equal(rows.find((r) => r?.id === 'llm-google-aistudio')?.config?.transport, 'openai-chat')
  } finally {
    if (prevProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = prevProfile
    rmSync(root, { recursive: true, force: true })
  }
})

test('models.allowed: [] seeds all sanitized llm-pi-ai providers (including LiteLLM), respects non-empty allowlist, and keeps explicit quick blank', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-piai-seed-'))
  const prevProfile = process.env.DSH_PROFILE
  delete process.env.DSH_PROFILE
  try {
    const mainHome = join(root, 'dsh-home')
    const dirAll = join(root, 'dir-all')
    const dirRestricted = join(root, 'dir-restricted')
    const dirQuick = join(root, 'dir-quick')
    mkdirSync(mainHome, { recursive: true })
    mkdirSync(dirAll, { recursive: true })
    mkdirSync(dirRestricted, { recursive: true })
    mkdirSync(dirQuick, { recursive: true })

    seedDesktopMainProfile(mainHome, {
      profileName: 'xworkmate-distro',
      cordisPatchYml: [
        '- id: llm-pi-ai',
        '  config:',
        '    providers:',
        '      litellm:',
        '        displayName: LiteLLM Gateway',
        '        api: openai-completions',
        '        baseURL: https://litellm.svc.plus/v1',
        '        apiKeyEnv: DSH_LITELLM_KEY',
        '        models:',
        '          - id: gpt-5',
        '            name: GPT-5',
        '          - id: claude-sonnet-4',
        '            name: Claude Sonnet 4',
        '      custom-gw:',
        '        displayName: Custom GW',
        '        api: openai-completions',
        '        baseURL: https://gw.example.com/v1',
        '        apiKeyEnv: CUSTOM_GW_KEY',
        '        models:',
        '          - id: qwen-max',
        '            name: Qwen Max',
        '- id: agent-default-model',
        '  config:',
        '    provider: custom-gw',
        '    model: qwen-max',
        '',
      ].join('\n'),
    })

    const registry = new WorkspaceRegistry({ mainHome })

    // 1. Default workspace is NOT blank quick; inherits all llm-pi-ai providers & default model
    const ensured = registry.ensureDefaultWorkspace()
    assert.equal(ensured.workspace.creationMode, 'custom')
    const genDefault = generateSpaceProfile({ space: ensured.workspace, mainHome, createSnapshot: false })
    assert.equal(genDefault.officialProvidersSynced?.nextModels?.defaultModel, 'custom-gw/qwen-max')
    const defaultRows = parsePatchRows(readFileSync(join(genDefault.profileDir, 'cordis.patch.yml'), 'utf8'))
    const defaultProviders = defaultRows.find((r) => r?.id === 'llm-pi-ai')?.config?.providers || {}
    assert.deepEqual(Object.keys(defaultProviders).sort(), ['custom-gw', 'litellm'])

    // 2. finishCreation with models.allowed: [] also copies all providers when space starts without them
    const spaceAll = registry.create({
      id: 'space-all',
      name: 'All Models',
      primaryDir: dirAll,
      creationMode: 'custom',
      models: { allowed: [], defaultModel: null },
    })
    generateSpaceProfile({ space: spaceAll, mainHome, createSnapshot: false })
    // Remove llm-pi-ai to directly exercise finishCreation's seedInitialModelProviders
    const spaceAllHome = resolveSpaceHome(mainHome, spaceAll.id)
    writeFileSync(join(spaceAllHome, 'profiles', 'web', 'cordis.patch.yml'), '[]\n')
    const finRes = finishCreation({ registry, mainHome, space: spaceAll, input: { creationMode: 'custom' } })
    assert.deepEqual(finRes.initialProvidersCopied.sort(), ['custom-gw', 'litellm'])

    // 3. Non-empty models.allowed filters both providers and inherited defaultModel
    const spaceRestricted = registry.create({
      id: 'space-restricted',
      name: 'Restricted',
      primaryDir: dirRestricted,
      creationMode: 'template',
      models: { allowed: ['litellm/gpt-5'], defaultModel: null },
    })
    const genRestr = generateSpaceProfile({ space: spaceRestricted, mainHome, createSnapshot: false })
    const restrRows = parsePatchRows(readFileSync(join(genRestr.profileDir, 'cordis.patch.yml'), 'utf8'))
    const restrProviders = restrRows.find((r) => r?.id === 'llm-pi-ai')?.config?.providers || {}
    assert.deepEqual(Object.keys(restrProviders), ['litellm'])
    assert.deepEqual(restrProviders.litellm.models.map((m) => m.id), ['gpt-5'])
    // defaultModel falls back to allowed[0] (litellm/gpt-5), NOT unallowed custom-gw/qwen-max
    assert.deepEqual(restrRows.find((r) => r?.id === 'agent-default-model')?.config, {
      provider: 'litellm',
      model: 'gpt-5',
    })

    // 4. Explicit creationMode: 'quick' remains strictly blank-account isolated
    const spaceQuick = registry.create({
      id: 'space-quick',
      name: 'Quick Scratch',
      primaryDir: dirQuick,
      creationMode: 'quick',
      models: { allowed: [], defaultModel: null },
    })
    const genQuick = generateSpaceProfile({ space: spaceQuick, mainHome, createSnapshot: false })
    assert.equal(genQuick.bundles.includes('@ai-workspace-lab/dsh-aistudio-cloud-provider'), false)
    assert.equal(genQuick.bundles.includes('dsh-litellm-panel'), false)
    const quickRows = parsePatchRows(readFileSync(join(genQuick.profileDir, 'cordis.patch.yml'), 'utf8'))
    assert.equal(quickRows.find((r) => r?.id === 'llm-pi-ai'), undefined)
    assert.equal(quickRows.find((r) => r?.id === 'agent-default-model'), undefined)
    const credRow = quickRows.find((r) => Array.isArray(r?.insert) && r.insert.some((e) => e.id === 'workspaces-credentials'))
    const credCfg = credRow.insert.find((e) => e.id === 'workspaces-credentials').config
    assert.equal(credCfg.isolatedLocalOnly, true)
    assert.equal(credCfg.mainPath, '')
  } finally {
    if (prevProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = prevProfile
    rmSync(root, { recursive: true, force: true })
  }
})

test('Cloud-Web decouples hostMainHome from tenantStorageRoot and enforces strict tenant credential boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cloudweb-hosthome-'))
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  const prevProfile = process.env.DSH_PROFILE
  process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
  const workspacesRoot = join(root, 'mnt-xworkmate')
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot
  delete process.env.DSH_PROFILE

  const hostMainHome = join(root, 'host-dsh-home')
  mkdirSync(workspacesRoot, { recursive: true })
  mkdirSync(hostMainHome, { recursive: true })

  // Seed Cloud-Web hostMainHome: ONLY dsh-litellm-panel + LiteLLM llm-pi-ai (desktop cloud providers excluded on cloud-web!)
  const hostProfileDir = join(hostMainHome, 'profiles', 'xworkmate-distro')
  mkdirSync(join(hostProfileDir, 'node_modules'), { recursive: true })
  const litellmDir = createFakeBundleInMain(hostProfileDir, 'dsh-litellm-panel', 'dsh-litellm-panel')
  writeFileSync(join(hostProfileDir, 'package.json'), JSON.stringify({
    name: 'xworkmate-distro-cloud-web',
    private: true,
    dependencies: {
      'dsh-litellm-panel': `link:${litellmDir.replace(/\\/g, '/')}`,
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-isolated-workspaces', 'dsh-litellm-panel'],
      },
    },
  }, null, 2))
  writeFileSync(join(hostProfileDir, 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      litellm:',
    '        displayName: Cloud LiteLLM',
    '        api: openai-completions',
    '        baseURL: https://litellm.internal/v1',
    '        apiKeyEnv: DSH_LITELLM_KEY',
    '        models:',
    '          - id: gpt-5',
    '            name: GPT-5',
    '- id: agent-default-model',
    '  config:',
    '    provider: litellm',
    '    model: gpt-5',
    '',
  ].join('\n'))
  // Host-level secret file: DSH_LITELLM_KEY may be allowlisted for child inference, while HOST_ADMIN_SECRET MUST NEVER leak
  writeFileSync(
    join(hostMainHome, '.credentials.yaml'),
    'version: 1\nrefs:\n  DSH_LITELLM_KEY: sk-litellm-gateway-allowlisted-123456\n  HOST_ADMIN_SECRET: sk-host-admin-do-not-expose-1234567890\n',
  )

  const { ctx, getHandler } = createMockHttpCtx(hostMainHome)
  const dispose = apply(ctx, { mainHome: hostMainHome, autoStartKeepAlive: false })
  try {
    const handler = getHandler()
    const ssoA = { authenticated: true, tenantId: 'org-cloud', userId: 'user-a', edition: 'cloud-web' }
    const ssoB = { authenticated: true, tenantId: 'org-cloud', userId: 'user-b', edition: 'cloud-web' }

    // Seed a secret in Tenant B's .dsh-home to ensure Tenant A never sees it
    const tenantBHome = join(workspacesRoot, 'tenants', 'org-cloud', 'user-b', 'workspaces', '.dsh-home')
    mkdirSync(tenantBHome, { recursive: true })
    writeFileSync(join(tenantBHome, '.credentials.yaml'), 'version: 1\nrefs:\n  TENANT_B_SECRET: sk-tenant-b-secret-9876543210\n')

    const resA = await invokeHttp(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/instantiate',
      ssoSession: ssoA,
      body: { scenarioId: 'finops-cost-governance' },
    })
    assert.equal(resA.status, 200)
    assert.equal(resA.json.ok, true)
    const spaceA = resA.json.space
    assert.equal(spaceA.models.defaultModel, 'litellm/gpt-5')

    const tenantAHome = join(workspacesRoot, 'tenants', 'org-cloud', 'user-a', 'workspaces', '.dsh-home')
    const spaceAHome = resolveSpaceHome(tenantAHome, spaceA.id)
    assert.ok(existsSync(join(spaceAHome, 'profiles', 'web', 'manifest.json')), 'space profile must reside inside tenant A storage root')
    assert.equal(existsSync(join(hostMainHome, 'workspaces', spaceA.id)), false, 'tenant space must NEVER be created inside hostMainHome')

    const manifestA = JSON.parse(readFileSync(join(spaceAHome, 'profiles', 'web', 'manifest.json'), 'utf8'))
    assert.notEqual(manifestA.mainProfileFingerprint, 'missing')
    assert.equal(manifestA.bundles.includes('dsh-litellm-panel'), false, 'dsh-litellm-panel admin UI must NEVER auto-mount in Cloud-Web tenant spaces')
    assert.equal(manifestA.bundles.includes('@ai-workspace-lab/dsh-aistudio-cloud-provider'), false)

    // Defense-in-depth: /space-proxy/<id>/litellm-panel is blocked for non-admin Cloud-Web tenants (including URL-encoded bypass)
    for (const blockedPath of [
      `/dsh-isolated-workspaces/space-proxy/${spaceA.id}/litellm-panel`,
      `/dsh-isolated-workspaces/space-proxy/${spaceA.id}/litellm-panel/api/status`,
      `/dsh-isolated-workspaces/space-proxy/${spaceA.id}/%6citellm-panel`,
    ]) {
      const blocked = await invokeHttp(handler, {
        method: 'GET',
        url: blockedPath,
        ssoSession: ssoA,
      })
      assert.equal(blocked.status, 403, `expected 403 for ${blockedPath}, got ${blocked.status}`)
      assert.equal(blocked.json?.code, 'forbidden_in_tenant_mode')
    }

    // Verify allowlist-only DSH_LITELLM_KEY resolution + WorkspaceCredentialsProvider isolation
    const resolvedFromCredFile = resolveChildLitellmKey({ hostMainHome, env: {} })
    assert.equal(resolvedFromCredFile, 'sk-litellm-gateway-allowlisted-123456')
    const resolvedFromVirtualKey = resolveChildLitellmKey({
      hostMainHome,
      env: { XWORKMATE_TENANT_VIRTUAL_KEY: 'sk-tenant-virtual-key-7890' },
    })
    assert.equal(resolvedFromVirtualKey, 'sk-tenant-virtual-key-7890')

    // Fallback to resource-center/litellm.key when .credentials.yaml has no DSH_LITELLM_KEY
    const hostKeyOnlyHome = join(root, 'host-key-file-only')
    mkdirSync(join(hostKeyOnlyHome, 'resource-center'), { recursive: true })
    writeFileSync(join(hostKeyOnlyHome, 'resource-center', 'litellm.key'), 'sk-litellm-resource-center-file\n')
    assert.equal(resolveChildLitellmKey({ hostMainHome: hostKeyOnlyHome, env: {} }), 'sk-litellm-resource-center-file')

    const patchA = readFileSync(join(spaceAHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.equal(patchA.includes('HOST_ADMIN_SECRET'), false)
    assert.equal(patchA.includes('TENANT_B_SECRET'), false)
    assert.equal(patchA.includes('sk-litellm-gateway-allowlisted'), false, 'literal DSH_LITELLM_KEY must never be written into cordis.patch.yml')
    assert.equal(patchA.includes(hostMainHome), false, 'child cordis.patch.yml must not reference hostMainHome paths directly')

    const rowsA = parsePatchRows(patchA)
    const piAiA = rowsA.find((r) => r?.id === 'llm-pi-ai')?.config?.providers || {}
    assert.ok(piAiA.litellm, 'expected host LiteLLM provider inherited into Cloud-Web tenant space')
    assert.equal(piAiA.litellm.apiKeyEnv, 'DSH_LITELLM_KEY')
    assert.deepEqual(rowsA.find((r) => r?.id === 'agent-default-model')?.config, {
      provider: 'litellm',
      model: 'gpt-5',
    })

    // Verify workspaces-credentials mainPath is strictly confined to tenant A's own .dsh-home
    const credRowA = rowsA.find((r) => Array.isArray(r?.insert) && r.insert.some((e) => e.id === 'workspaces-credentials'))
    const credCfgA = credRowA.insert.find((e) => e.id === 'workspaces-credentials').config
    const realTenantAHome = realpathSync.native(tenantAHome)
    const realHostMainHome = realpathSync.native(hostMainHome)
    assert.ok(credCfgA.mainPath.startsWith(realTenantAHome), `expected tenant-scoped mainPath, got ${credCfgA.mainPath}`)
    assert.equal(credCfgA.mainPath.includes(realHostMainHome), false)
    assert.equal(credCfgA.mainPath.includes('user-b'), false)

    // Verify live WorkspaceCredentialsProvider in child space resolves DSH_LITELLM_KEY (injected via childEnv)
    // while strictly returning undefined for HOST_ADMIN_SECRET and TENANT_B_SECRET
    const prevLitellmEnv = process.env.DSH_LITELLM_KEY
    process.env.DSH_LITELLM_KEY = resolvedFromCredFile
    const childCredProvider = new WorkspaceCredentialsProvider(ctx, {
      mainPath: credCfgA.mainPath,
      localPath: credCfgA.localPath,
      isolatedLocalOnly: credCfgA.isolatedLocalOnly,
      watch: false,
      installAnchor: null,
    })
    try {
      assert.deepEqual(await childCredProvider.resolve('DSH_LITELLM_KEY'), {
        value: 'sk-litellm-gateway-allowlisted-123456',
        source: 'env',
      })
      assert.equal(await childCredProvider.resolve('HOST_ADMIN_SECRET'), undefined)
      assert.equal(await childCredProvider.resolve('TENANT_B_SECRET'), undefined)
    } finally {
      childCredProvider.dispose?.()
      if (prevLitellmEnv === undefined) delete process.env.DSH_LITELLM_KEY
      else process.env.DSH_LITELLM_KEY = prevLitellmEnv
    }

    // Verify Cloud-Web /spaces/refresh-isolated-assets and /spaces/sync-app-settings propagate hostMainHome
    const refreshRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/refresh-isolated-assets',
      ssoSession: ssoA,
      body: { id: spaceA.id },
    })
    assert.equal(refreshRes.status, 200)
    assert.equal(refreshRes.json?.ok, true)
    const manifestAfterRefresh = JSON.parse(readFileSync(join(spaceAHome, 'profiles', 'web', 'manifest.json'), 'utf8'))
    assert.notEqual(manifestAfterRefresh.mainProfileFingerprint, 'missing')

    // Add an inheritable App setting (locale) to hostMainHome and sync via syncAppSettingsFromMain with hostMainHome
    writeFileSync(
      join(hostProfileDir, 'cordis.patch.yml'),
      `${readFileSync(join(hostProfileDir, 'cordis.patch.yml'), 'utf8')}\n- id: locale\n  config:\n    preference: en\n`,
    )
    const syncAppRes = syncAppSettingsFromMain({
      space: spaceA,
      mainHome: tenantAHome,
      hostMainHome,
    })
    assert.equal(syncAppRes.ok, true)
    assert.ok(syncAppRes.ids.includes('locale'))

    // Verify Tenant B cannot access Tenant A's space
    const crossUpdate = await invokeHttp(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/update',
      ssoSession: ssoB,
      body: { id: spaceA.id, patch: { name: 'hijack' } },
    })
    assert.equal(crossUpdate.status, 403)
    assert.equal(crossUpdate.json?.code, 'cross_tenant_forbidden')
  } finally {
    await dispose()
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    if (prevProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = prevProfile
    rmSync(root, { recursive: true, force: true })
  }
})

test('listSyncableMainPluginConfigs & syncPluginConfigsFromMain map Cordis entry id to package name and sanitize multi-account configs', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-plugin-plan-'))
  const prevProfile = process.env.DSH_PROFILE
  delete process.env.DSH_PROFILE
  try {
    const mainHome = join(root, 'dsh-home')
    const primaryDir = join(root, 'proj')
    mkdirSync(mainHome, { recursive: true })
    mkdirSync(primaryDir, { recursive: true })

    seedDesktopMainProfile(mainHome, {
      profileName: 'xworkmate-distro',
      cordisPatchYml: [
        '- id: llm-google-aistudio',
        '  config:',
        '    apiKeyEnv: GEMINI_API_KEY',
        '    apiKey: sk-secret-must-strip-1234567890',
        '    transport: native',
        '    accounts:',
        '      - label: acct2',
        '        apiKeyEnv: GEMINI_API_KEY_2',
        '        apiKey: sk-nested-secret-strip-1234567890',
        '',
      ].join('\n'),
    })

    const registry = new WorkspaceRegistry({ mainHome })
    const space = registry.create({
      id: 'sync-test',
      name: 'Sync Test',
      primaryDir,
      creationMode: 'custom',
      plugins: ['@ai-workspace-lab/dsh-aistudio-cloud-provider'],
    })
    generateSpaceProfile({ space, mainHome, createSnapshot: false })

    // Clear child llm-google-aistudio row and re-sync manually via syncPluginConfigsFromMain
    const spaceHome = resolveSpaceHome(mainHome, space.id)
    writeFileSync(join(spaceHome, 'profiles', 'web', 'cordis.patch.yml'), '[]\n')

    const syncable = listSyncableMainPluginConfigs({ mainHome, space })
    const aistudio = syncable.find((item) => item.id === '@ai-workspace-lab/dsh-aistudio-cloud-provider')
    assert.ok(aistudio, 'expected aistudio bundle in syncable list')
    assert.equal(aistudio.hasCordisConfig, true)
    assert.equal(aistudio.cordisEntryId, 'llm-google-aistudio')
    assert.deepEqual(aistudio.skipped, [])

    const res = syncPluginConfigsFromMain({
      mainHome,
      space,
      pluginIds: ['@ai-workspace-lab/dsh-aistudio-cloud-provider'],
      syncCordisConfig: true,
      syncPluginData: false,
    })
    assert.equal(res.changed, true)
    assert.deepEqual(res.syncedCordisIds, ['llm-google-aistudio'])

    const patchText = readFileSync(join(spaceHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.equal(patchText.includes('sk-secret-must-strip'), false)
    assert.equal(patchText.includes('sk-nested-secret-strip'), false)
    const rows = parsePatchRows(patchText)
    const row = rows.find((r) => r?.id === 'llm-google-aistudio')
    assert.equal(row?.config?.transport, 'native')
    assert.deepEqual(row?.config?.accounts, [{ label: 'acct2', apiKeyEnv: 'GEMINI_API_KEY_2' }])

    // readMainLlmConfigs exposes defaultModel / providerPluginConfigs cleanly
    const llm = readMainLlmConfigs(mainHome, null)
    assert.equal(llm.providerPluginConfigs['llm-google-aistudio']?.transport, 'native')
    assert.equal(llm.providerPluginConfigs['llm-google-aistudio']?.apiKey, undefined)
  } finally {
    if (prevProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = prevProfile
    rmSync(root, { recursive: true, force: true })
  }
})
