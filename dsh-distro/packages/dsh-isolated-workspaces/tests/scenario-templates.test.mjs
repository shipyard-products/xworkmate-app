import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { apply } from '../lib/index.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { DEFAULT_DOCS_SCENARIOS_DIR, loadCuratedScenarioDocs } from '../lib/scenario-catalog.js'
import {
  parseTemplateText,
  scenarioToWorkspaceTemplate,
  serializeTemplate,
} from '../lib/scenario-format.js'
import { CLOUD_SSO_SESSION_SYMBOL } from '../lib/tenant-workspace.js'

const EXPECTED_12_IDS = [
  'sre-closed-loop',
  'daily-briefing-cron',
  'multi-repo-pr-review',
  'indie-content-factory',
  'data-reconciliation-clean',
  'ecosystem-competitor-research',
  'multi-platform-release-loop',
  'finops-cost-governance',
  'web-growth-seo-ads-loop',
  'static-analysis-arch-governance',
  'pg-dba-audit-optimization',
  'chaos-mesh-resilience-drill',
]

function createTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-scenario-tpl-'))
  const workspacesRoot = join(root, 'mnt-xworkmate')
  const mainHome = join(root, 'main-home')
  mkdirSync(workspacesRoot, { recursive: true })
  mkdirSync(mainHome, { recursive: true })
  return { root, workspacesRoot, mainHome }
}

function createMockCtx(mainHome, { edition = 'desktop', authenticated = false, tenantId = null, userId = null } = {}) {
  let handler = null
  const ctx = {
    webServer: {
      register(spec) {
        handler = spec.handler
        return () => {}
      },
      getOrigin() { return 'http://127.0.0.1:4319' },
    },
    tools: { register() { return () => {} } },
    get(key) {
      if (key === 'profileContext') return { home: mainHome }
      if (key === 'svcplusAccount') {
        return {
          getTenantSessionContext: () => ({
            authenticated,
            tenantId,
            userId,
            edition,
            bridgeServerUrl: null,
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
  return { ctx, getHandler: () => handler }
}

async function invokeHandler(handler, { method = 'GET', url = '/', body = null, ssoSession = null }) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:4319', 'content-type': 'application/json' }
  req.socket = { localPort: 4319, encrypted: false }
  if (ssoSession) req[CLOUD_SSO_SESSION_SYMBOL] = ssoSession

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
  await new Promise((r) => setTimeout(r, 10))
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

test('all 12 curated YAML scenarios + existing JSON scenario exist and auto-seed into listTemplates()', () => {
  const { root, mainHome } = createTempEnv()
  try {
    assert.ok(existsSync(join(DEFAULT_DOCS_SCENARIOS_DIR, 'flutter-fastforge-distribution.scenario.json')))
    for (const id of EXPECTED_12_IDS) {
      const yamlPath = join(DEFAULT_DOCS_SCENARIOS_DIR, `${id}.scenario.yaml`)
      assert.ok(existsSync(yamlPath), `missing scenario yaml: ${yamlPath}`)
    }

    const docs = loadCuratedScenarioDocs(DEFAULT_DOCS_SCENARIOS_DIR)
    const docIds = docs.map((d) => d.id)
    assert.ok(docs.length >= 13, `expected >= 13 docs, got ${docs.length}`)
    for (const id of EXPECTED_12_IDS) {
      assert.ok(docIds.includes(id), `loadCuratedScenarioDocs missing ${id}`)
    }
    assert.ok(docIds.includes('flutter-fastforge-distribution'))

    const reg = new WorkspaceRegistry({ mainHome })
    const templates = reg.listTemplates()
    assert.ok(templates.length >= 13, `expected >= 13 seeded templates, got ${templates.length}`)
    for (const id of EXPECTED_12_IDS) {
      const tpl = reg.getTemplate(id)
      assert.ok(tpl, `getTemplate missing ${id}`)
      assert.equal(tpl.builtIn, true)
      assert.equal(tpl.source, 'curated')
      assert.equal(tpl.schemaVersion, 1)
      assert.ok(tpl.workspaceTemplate, `missing workspaceTemplate on ${id}`)
      assert.equal(tpl.workspaceTemplate.isolationOptions.credentialsPolicy, 'layered-ro')
      assert.equal(
        tpl.workspaceTemplate.isolationMode,
        tpl.hasHumanGate ? 'isolated' : 'standard',
        `isolationMode mismatch for ${id} (hasHumanGate=${tpl.hasHumanGate})`,
      )
      assert.equal(tpl.workspaceTemplate.experienceMode, 'standard')
      assert.equal(tpl.workspaceTemplate.keepAlive, false)
      assert.ok(tpl.workspaceTemplate.plugins.length > 0, `expected plugins on ${id}`)
      assert.ok(tpl.roles.length > 0, `expected roles on ${id}`)
      assert.ok(tpl.promptZh.length > 0, `expected promptZh on ${id}`)
      assert.ok(tpl.promptEn.length > 0, `expected promptEn on ${id}`)
      assert.deepEqual(tpl.secretRefs, [])
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('loadCuratedScenarioDocs loads .scenario.yaml, .scenario.yml, .scenario.md, and .scenario.json', () => {
  const { root } = createTempEnv()
  try {
    const dir = join(root, 'mixed-scenarios')
    mkdirSync(dir, { recursive: true })
    const base = {
      schemaVersion: 1,
      category: 'sre',
      badgeZh: '测试',
      badgeEn: 'Test',
      titleZh: '标题',
      titleEn: 'Title',
      summaryZh: '摘要',
      summaryEn: 'Summary',
      deliverableZh: '交付物',
      deliverableEn: 'Deliverable',
      hasHumanGate: true,
      roles: [{ id: 'lead', labelZh: '主责', labelEn: 'Lead' }],
      workspaces: [{ id: 'repo', labelZh: '仓库', labelEn: 'Repo', pathHint: 'repo', role: 'primary' }],
      workspaceTemplate: {
        plugins: ['@nanmicoder/dsh-agent-teams'],
        allowedSkills: ['owl-diagnostics'],
        models: { allowed: ['gpt-4o'], defaultModel: 'gpt-4o' },
      },
      promptZh: '中文提示词',
      promptEn: 'English prompt',
    }
    writeFileSync(join(dir, 'one.scenario.yaml'), serializeTemplate({ ...base, id: 'one-yaml' }, 'yaml').content)
    writeFileSync(join(dir, 'two.scenario.yml'), serializeTemplate({ ...base, id: 'two-yml' }, 'yaml').content)
    writeFileSync(join(dir, 'three.scenario.md'), serializeTemplate({ ...base, id: 'three-md' }, 'md').content)
    writeFileSync(join(dir, 'four.scenario.json'), serializeTemplate({ ...base, id: 'four-json' }, 'json').content)

    const loaded = loadCuratedScenarioDocs(dir)
    assert.deepEqual(loaded.map((d) => d.id), ['four-json', 'one-yaml', 'three-md', 'two-yml'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('JSON / YAML / Markdown-with-frontmatter lossless round-trip and MD body prompt extraction', () => {
  const original = scenarioToWorkspaceTemplate({
    id: 'roundtrip-demo',
    name: 'roundtrip-demo',
    category: 'sre',
    badgeZh: '4-Bot',
    badgeEn: '4-Bot',
    titleZh: '全格式往返测试',
    titleEn: 'Roundtrip Test',
    summaryZh: '验证 JSON / YAML / MD 无损往返。',
    summaryEn: 'Verify JSON / YAML / MD lossless round-trip.',
    deliverableZh: '验收报告',
    deliverableEn: 'Verification Report',
    hasHumanGate: true,
    workspaceTemplate: {
      isolationMode: 'isolated',
      isolationOptions: { credentialsPolicy: 'layered-ro' },
      experienceMode: 'standard',
      keepAlive: false,
      plugins: ['@nanmicoder/dsh-agent-teams', '@ai-workspace-lab/dsh-connector-owl'],
      allowedSkills: ['owl-diagnostics', 'harness-workflow'],
      allowedGroups: ['builtin:core', 'builtin:filesystem', 'builtin:skills'],
      allowedLocalTools: ['quick-check'],
      models: { allowed: ['model-a', 'model-b'], defaultModel: 'model-a' },
    },
    roles: [
      { id: 'inspector', labelZh: '观测', labelEn: 'Inspector' },
      { id: 'gate', labelZh: '闸门', labelEn: 'Gate' },
    ],
    workspaces: [
      { id: 'obs', labelZh: '观测仓', labelEn: 'Obs Repo', pathHint: 'observability.svc.plus', role: 'primary' },
    ],
    secretRefs: ['vault://kv/sre/owl-token', 'plaintext-should-be-dropped'],
    env: { SUPER_SECRET_API_KEY: 'sk-should-never-survive' },
    promptZh: '第一行\n## 子标题\n```\necho hi\n```',
    promptEn: 'Line 1\n## Subheading\nRun checks safely.',
  })

  assert.deepEqual(original.secretRefs, ['vault://kv/sre/owl-token'])

  for (const fmt of ['json', 'yaml', 'md']) {
    const exported = serializeTemplate(original, fmt)
    assert.equal(exported.format, fmt)
    assert.equal(exported.filename, `roundtrip-demo.${fmt}`)
    assert.ok(!exported.content.includes('sk-should-never-survive'))
    assert.ok(!exported.content.includes('plaintext-should-be-dropped'))
    assert.ok(!exported.content.includes('SUPER_SECRET_API_KEY'))

    const parsedAuto = parseTemplateText(exported.content, 'auto')
    assert.deepEqual(parsedAuto, original, `lossless round-trip failed for format=${fmt}`)
  }

  // Verify Markdown body fallback when promptZh/promptEn are omitted from frontmatter.
  const mdWithoutFmPrompts = [
    '---',
    'schemaVersion: 1',
    'id: md-body-prompts',
    'name: md-body-prompts',
    'category: automation',
    'titleZh: 仅正文提示词',
    'titleEn: Body Prompts Only',
    'hasHumanGate: false',
    '---',
    '',
    '# 仅正文提示词 (Body Prompts Only)',
    '',
    '## Prompt (ZH)',
    '',
    '```text',
    '来自 Markdown 正文的中文提示词',
    '```',
    '',
    '## Prompt (EN)',
    '',
    'English prompt from markdown body',
    '',
  ].join('\n')

  const parsedMd = parseTemplateText(mdWithoutFmPrompts, 'md')
  assert.equal(parsedMd.hasHumanGate, false)
  assert.equal(parsedMd.workspaceTemplate.isolationMode, 'standard')
  assert.equal(parsedMd.workspaceTemplate.isolationOptions.credentialsPolicy, 'layered-ro')
  assert.equal(parsedMd.promptZh, '来自 Markdown 正文的中文提示词')
  assert.equal(parsedMd.promptEn, 'English prompt from markdown body')

  // Regression: headings inside fenced code blocks + CRLF line endings must not truncate promptZh / promptEn.
  const mdFencedHeadingsCrlf = [
    '---',
    'schemaVersion: 1',
    'id: md-fenced-headings',
    'name: md-fenced-headings',
    'category: sre',
    'titleZh: 栅栏内标题回归',
    'titleEn: Fenced Headings Regression',
    'hasHumanGate: true',
    '---',
    '',
    '## Prompt (ZH)',
    '',
    '```text',
    '## 1. 内部标题',
    '正文内容',
    '```',
    '',
    '## Prompt (EN)',
    '',
    '~~~markdown',
    '## 1. Inner Heading',
    'Body content',
    '~~~',
    '',
  ].join('\r\n')

  const parsedFenced = parseTemplateText(mdFencedHeadingsCrlf, 'md')
  assert.equal(parsedFenced.promptZh, '## 1. 内部标题\n正文内容')
  assert.equal(parsedFenced.promptEn, '## 1. Inner Heading\nBody content')
})

test('hygiene and security: zero secrets/paths in 12 YAMLs, blocks prototype pollution and invalid IDs', () => {
  const secretPathRe = /(\/Users\/|\/home\/|[A-Za-z]:\\Users\\|sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|xox[baprs]-|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|AQ\.A[a-zA-Z0-9_-]{20,})/
  for (const id of EXPECTED_12_IDS) {
    const raw = readFileSync(join(DEFAULT_DOCS_SCENARIOS_DIR, `${id}.scenario.yaml`), 'utf8')
    assert.ok(!secretPathRe.test(raw), `hygiene scan failed on ${id}.scenario.yaml`)
  }

  // Prototype pollution blocked in JSON, YAML, and MD frontmatter.
  assert.throws(
    () => parseTemplateText('{"id":"evil","__proto__":{"polluted":true}}', 'json'),
    /prototype pollution|forbidden key/i,
  )
  assert.throws(
    () => parseTemplateText('{"id":"evil","constructor":{"prototype":{}}}', 'json'),
    /prototype pollution|forbidden key/i,
  )
  assert.throws(
    () => parseTemplateText('id: evil\n__proto__:\n  polluted: true\n', 'yaml'),
    /prototype pollution|forbidden key/i,
  )
  assert.throws(
    () => parseTemplateText('---\nid: evil\nprototype:\n  polluted: true\n---\n# Title\n', 'md'),
    /prototype pollution|forbidden key/i,
  )

  // Invalid IDs blocked.
  assert.throws(() => parseTemplateText('id: "../escape"\n', 'yaml'), /invalid scenario id/i)
  assert.throws(() => parseTemplateText('id: "a/b"\n', 'yaml'), /invalid scenario id/i)
  assert.throws(() => parseTemplateText('id: "__proto__"\n', 'yaml'), /invalid scenario id/i)

  // Local /Users/... paths sanitized on export.
  const sanitized = scenarioToWorkspaceTemplate({
    id: 'local-path-clean',
    titleZh: '路径清理 /Users/alice/secret-proj',
    promptZh: 'Read /Users/alice/private/key.pem',
    workspaces: [{ id: 'w1', labelZh: 'W', labelEn: 'W', pathHint: '/Users/alice/my-repo' }],
  })
  assert.ok(!sanitized.titleZh.includes('/Users/alice'))
  assert.ok(!sanitized.promptZh.includes('/Users/alice'))
  assert.equal(sanitized.workspaces[0].pathHint, 'my-repo')
})

test('user-saved templates override built-ins and built-ins cannot be deleted', () => {
  const { root, mainHome } = createTempEnv()
  try {
    const reg = new WorkspaceRegistry({ mainHome })
    const orig = reg.getTemplate('sre-closed-loop')
    assert.equal(orig.builtIn, true)

    assert.throws(
      () => reg.deleteTemplate('sre-closed-loop'),
      (err) => err.code === 'builtin_template_readonly' && err.statusCode === 400,
    )

    const saved = reg.saveTemplate('sre-closed-loop', {
      ...orig,
      titleZh: '自定义 SRE 覆盖',
    })
    assert.equal(saved.builtIn, false)
    const overridden = reg.getTemplate('sre-closed-loop')
    assert.equal(overridden.titleZh, '自定义 SRE 覆盖')
    assert.equal(overridden.builtIn, false)

    // Deleting override restores built-in.
    const delRes = reg.deleteTemplate('sre-closed-loop')
    assert.equal(delRes.deleted, true)
    const restored = reg.getTemplate('sre-closed-loop')
    assert.equal(restored.builtIn, true)
    assert.notEqual(restored.titleZh, '自定义 SRE 覆盖')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('HTTP API: export, import-template (object & raw YAML/MD), instantiate idempotency, and Cloud-Web 401/403 enforcement', async () => {
  const { root, workspacesRoot, mainHome } = createTempEnv()
  const prevRoot = process.env.XWORKMATE_WORKSPACES_ROOT
  const prevEdition = process.env.XWORKMATE_RUNTIME_EDITION
  process.env.XWORKMATE_WORKSPACES_ROOT = workspacesRoot
  process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'

  const { ctx, getHandler } = createMockCtx(mainHome, { edition: 'cloud-web', authenticated: false })
  const dispose = apply(ctx, { mainHome, autoStartKeepAlive: false })
  try {
    const handler = getHandler()
    assert.ok(handler, 'webServer route handler should be registered')

    // 1. Unauthenticated Cloud-Web must return 401.
    const unauth = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/instantiate',
      body: { scenarioId: 'sre-closed-loop' },
    })
    assert.equal(unauth.status, 401)

    const ssoA = { authenticated: true, tenantId: 'tenant-a', userId: 'user-a', edition: 'cloud-web' }

    // 2. Cross-tenant mismatch must return 403.
    const crossTenant = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/instantiate',
      ssoSession: ssoA,
      body: { scenarioId: 'sre-closed-loop', tenantId: 'tenant-b' },
    })
    assert.equal(crossTenant.status, 403)
    assert.equal(crossTenant.json.code, 'cross_tenant_forbidden')

    // 3. Path escape on Cloud-Web must return 403.
    const escapeDir = resolve(workspacesRoot, 'tenants', 'tenant-b', 'user-b', 'workspaces')
    const escaped = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/instantiate',
      ssoSession: ssoA,
      body: { scenarioId: 'sre-closed-loop', primaryDir: escapeDir },
    })
    assert.equal(escaped.status, 403)
    assert.equal(escaped.json.code, 'path_escape_forbidden')

    const importEscape = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/import-template',
      ssoSession: ssoA,
      body: {
        content: 'id: import-esc\nname: import-esc\ntitleZh: E\n',
        format: 'yaml',
        createOpts: { primaryDir: escapeDir },
      },
    })
    assert.equal(importEscape.status, 403)
    assert.equal(importEscape.json.code, 'path_escape_forbidden')

    // Regression: extraDirs escape on Cloud-Web import-template must also return 403.
    const validTenantDir = resolve(workspacesRoot, 'tenants', 'tenant-a', 'user-a', 'workspaces', 'ok-ws')
    mkdirSync(validTenantDir, { recursive: true })
    const importExtraEscape = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/import-template',
      ssoSession: ssoA,
      body: {
        content: 'id: import-extra-esc\nname: import-extra-esc\ntitleZh: E\n',
        format: 'yaml',
        createOpts: { primaryDir: validTenantDir, extraDirs: [escapeDir] },
      },
    })
    assert.equal(importExtraEscape.status, 403)
    assert.equal(importExtraEscape.json.code, 'path_escape_forbidden')

    // 4. GET /templates/export for json/yaml/md by name and scenarioId.
    for (const fmt of ['json', 'yaml', 'md']) {
      const exp = await invokeHandler(handler, {
        method: 'GET',
        url: `/dsh-isolated-workspaces/templates/export?scenarioId=sre-closed-loop&format=${fmt}`,
        ssoSession: ssoA,
      })
      assert.equal(exp.status, 200)
      assert.equal(exp.json.ok, true)
      assert.equal(exp.json.format, fmt)
      assert.equal(exp.json.filename, `sre-closed-loop.${fmt}`)
      assert.ok(exp.json.contentType)
      assert.ok(exp.json.content.length > 0)
      assert.equal(exp.json.template.id, 'sre-closed-loop')
      assert.equal(exp.json.template.hasHumanGate, true)
      assert.equal(exp.json.template.workspaceTemplate.isolationMode, 'isolated')
      assert.equal(exp.json.template.workspaceTemplate.isolationOptions.credentialsPolicy, 'layered-ro')
      assert.equal(exp.json.template.env, undefined)
    }

    // 5. POST /spaces/import-template accepts both raw YAML/MD content and object.
    const expMd = await invokeHandler(handler, {
      method: 'GET',
      url: '/dsh-isolated-workspaces/templates/export?name=daily-briefing-cron&format=md',
      ssoSession: ssoA,
    })
    assert.equal(expMd.status, 200)
    const impMd = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/import-template',
      ssoSession: ssoA,
      body: { content: expMd.json.content, format: 'md' },
    })
    assert.equal(impMd.status, 200)
    assert.equal(impMd.json.ok, true)
    assert.equal(impMd.json.template.id, 'daily-briefing-cron')

    const impObj = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/spaces/import-template',
      ssoSession: ssoA,
      body: {
        template: {
          schemaVersion: 1,
          id: 'custom-obj-tpl',
          name: 'custom-obj-tpl',
          titleZh: '对象导入模板',
          hasHumanGate: true,
          env: { LEAKED_TOKEN: 'secret-value' },
          workspaceTemplate: {
            plugins: ['@nanmicoder/dsh-agent-teams'],
            allowedSkills: ['owl-diagnostics'],
          },
          promptZh: '你好',
        },
      },
    })
    assert.equal(impObj.status, 200)
    assert.equal(impObj.json.ok, true)
    assert.deepEqual(impObj.json.template.env, {})
    assert.equal(impObj.json.template.workspaceTemplate.isolationMode, 'isolated')

    // 6. POST /templates/instantiate is idempotent by scenarioId and matches launchUrl contract.
    const first = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/instantiate',
      ssoSession: ssoA,
      body: { scenarioId: 'sre-closed-loop', autoStart: false },
    })
    assert.equal(first.status, 200)
    assert.equal(first.json.ok, true)
    assert.equal(first.json.created, true)
    assert.equal(first.json.started, false)
    assert.equal(first.json.space.scenarioId, 'sre-closed-loop')
    assert.equal(first.json.space.isolationMode, 'isolated')
    assert.equal(
      first.json.launchUrl,
      `/dsh-isolated-workspaces/space-proxy/${encodeURIComponent(first.json.space.id)}/`,
    )
    assert.ok(first.json.scenarioPrompt.length > 0)

    const second = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/instantiate',
      ssoSession: ssoA,
      body: { scenarioId: 'sre-closed-loop', autoStart: false },
    })
    assert.equal(second.status, 200)
    assert.equal(second.json.ok, true)
    assert.equal(second.json.created, false)
    assert.equal(second.json.space.id, first.json.space.id)

    // Tenant B does not see Tenant A's instantiated space.
    const ssoB = { authenticated: true, tenantId: 'tenant-b', userId: 'user-b', edition: 'cloud-web' }
    const bFirst = await invokeHandler(handler, {
      method: 'POST',
      url: '/dsh-isolated-workspaces/templates/instantiate',
      ssoSession: ssoB,
      body: { scenarioId: 'sre-closed-loop', autoStart: false },
    })
    assert.equal(bFirst.status, 200)
    assert.equal(bFirst.json.created, true)
    assert.ok(bFirst.json.space.primaryDir.includes(join('tenant-b', 'user-b')))
  } finally {
    await dispose()
    if (prevRoot === undefined) delete process.env.XWORKMATE_WORKSPACES_ROOT
    else process.env.XWORKMATE_WORKSPACES_ROOT = prevRoot
    if (prevEdition === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
    else process.env.XWORKMATE_RUNTIME_EDITION = prevEdition
    rmSync(root, { recursive: true, force: true })
  }
})
