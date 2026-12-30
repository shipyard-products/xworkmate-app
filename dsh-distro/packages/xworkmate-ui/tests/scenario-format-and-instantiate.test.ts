import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  AgentTeamScenarioDetailView,
  AgentTeamsCatalogSection,
  CURATED_AGENT_TEAM_SCENARIOS,
  WORKSPACE_INSTANTIATE_ENDPOINT,
  WORKSPACE_INSTANTIATE_TIMEOUT_MS,
  createAgentTeamScenarioCatalogRegistry,
  exportScenarioTemplate,
  instantiateScenarioWorkspace,
  parseScenarioImportText,
  parseScenarioTemplatesWithFormat,
  scenarioToWorkspaceTemplatePayload,
  type AgentTeamScenarioTemplate,
} from '../src/index.js'
import { BotTeamPanel } from '../src/layout/client.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('scenario-format canonical export/import & workspace instantiation', () => {
  it('converts all 12 curated scenarios to canonical portable payloads with hasHumanGate isolation defaults and zero secrets', () => {
    expect(CURATED_AGENT_TEAM_SCENARIOS).toHaveLength(12)

    for (const scenario of CURATED_AGENT_TEAM_SCENARIOS) {
      const payload = scenarioToWorkspaceTemplatePayload(scenario)
      expect(payload.schemaVersion).toBe(1)
      expect(payload.id).toBe(scenario.id)
      expect(payload.name).toBe(scenario.id)
      expect(payload.category).toBe(scenario.category)
      expect(payload.badgeZh).toBe(scenario.badgeZh)
      expect(payload.badgeEn).toBe(scenario.badgeEn)
      expect(payload.titleZh).toBe(scenario.titleZh)
      expect(payload.titleEn).toBe(scenario.titleEn)
      expect(payload.summaryZh).toBe(scenario.summaryZh)
      expect(payload.summaryEn).toBe(scenario.summaryEn)
      expect(payload.deliverableZh).toBe(scenario.deliverableZh)
      expect(payload.deliverableEn).toBe(scenario.deliverableEn)
      expect(payload.hasHumanGate).toBe(scenario.hasHumanGate)

      expect(payload.workspaceTemplate.isolationMode).toBe(
        scenario.hasHumanGate ? 'isolated' : 'standard',
      )
      expect(payload.workspaceTemplate.isolationOptions).toEqual({
        credentialsPolicy: 'layered-ro',
      })
      expect(payload.workspaceTemplate.experienceMode).toBe('standard')
      expect(payload.workspaceTemplate.keepAlive).toBe(false)
      expect(payload.workspaceTemplate.plugins).toEqual(
        scenario.recommendedPlugins.map((p) => p.id),
      )
      expect(payload.workspaceTemplate.allowedSkills).toEqual(
        (scenario.requiredSkills ?? []).map((s) => s.id),
      )
      expect(payload.workspaceTemplate.allowedGroups).toEqual([])
      expect(payload.workspaceTemplate.allowedLocalTools).toEqual([])
      expect(payload.workspaceTemplate.models).toEqual({
        allowed: [],
        defaultModel: null,
      })

      expect(payload.roles).toEqual(
        scenario.roles.map((r) => ({ id: r.id, labelZh: r.labelZh, labelEn: r.labelEn })),
      )
      expect(payload.workspaces.every((ws) => !ws.pathHint.startsWith('/Users/'))).toBe(true)
      expect(payload.secretRefs.every((ref) => ref.startsWith('vault://'))).toBe(true)
      expect(payload.promptZh).toBe(scenario.promptZh)
      expect(payload.promptEn).toBe(scenario.promptEn)
      expect('env' in (payload as unknown as Record<string, unknown>)).toBe(false)
    }

    // Explicitly verify both hasHumanGate: true and hasHumanGate: false cases
    const sre = CURATED_AGENT_TEAM_SCENARIOS.find((s) => s.id === 'sre-closed-loop')!
    expect(sre.hasHumanGate).toBe(true)
    expect(scenarioToWorkspaceTemplatePayload(sre).workspaceTemplate.isolationMode).toBe('isolated')

    const daily = CURATED_AGENT_TEAM_SCENARIOS.find((s) => s.id === 'daily-briefing-cron')!
    expect(daily.hasHumanGate).toBe(false)
    expect(scenarioToWorkspaceTemplatePayload(daily).workspaceTemplate.isolationMode).toBe('standard')
  })

  it('round-trips curated scenarios losslessly across JSON, YAML, and Markdown-with-frontmatter', () => {
    const complexScenario: AgentTeamScenarioTemplate = {
      ...CURATED_AGENT_TEAM_SCENARIOS[0],
      promptZh:
        '步骤 1: 检查告警 #P1\n\n```bash\nkubectl get pods -n prod\n```\n\n步骤 2: 确认 "回滚策略" 并等待审批。',
      promptEn:
        'Step 1: Inspect alert #P1\n\n```bash\nkubectl get pods -n prod\n```\n\nStep 2: Verify "rollback plan" and wait for approval.',
    }

    for (const format of ['json', 'yaml', 'md'] as const) {
      const artifact = exportScenarioTemplate(complexScenario, format)
      expect(artifact.format).toBe(format)
      expect(artifact.filename).toBe(`sre-closed-loop.scenario.${format}`)

      if (format === 'md') {
        expect(artifact.content).toContain(`# ${complexScenario.titleZh} (${complexScenario.titleEn})`)
        expect(artifact.content).toContain('## 场景说明 / Summary')
        expect(artifact.content).toContain('## 角色分工 / Roles')
        expect(artifact.content).toContain('## 依赖插件 / Plugins')
        expect(artifact.content).toContain('## 依赖技能 / Skills')
        expect(artifact.content).toContain('## 交付物 / Deliverable')
        expect(artifact.content).toContain('## Prompt (ZH)')
        expect(artifact.content).toContain('## Prompt (EN)')
        expect(artifact.content).toContain('````text')
      }

      const parsedAuto = parseScenarioImportText(artifact.content, 'auto')
      const parsedExplicit = parseScenarioImportText(artifact.content, format)
      expect(parsedAuto).toHaveLength(1)
      expect(parsedExplicit).toHaveLength(1)

      const roundTripped = parsedAuto[0]
      expect(roundTripped.id).toBe(complexScenario.id)
      expect(roundTripped.category).toBe(complexScenario.category)
      expect(roundTripped.badgeZh).toBe(complexScenario.badgeZh)
      expect(roundTripped.badgeEn).toBe(complexScenario.badgeEn)
      expect(roundTripped.titleZh).toBe(complexScenario.titleZh)
      expect(roundTripped.titleEn).toBe(complexScenario.titleEn)
      expect(roundTripped.summaryZh).toBe(complexScenario.summaryZh)
      expect(roundTripped.summaryEn).toBe(complexScenario.summaryEn)
      expect(roundTripped.deliverableZh).toBe(complexScenario.deliverableZh)
      expect(roundTripped.deliverableEn).toBe(complexScenario.deliverableEn)
      expect(roundTripped.hasHumanGate).toBe(complexScenario.hasHumanGate)
      expect(roundTripped.roles).toEqual(complexScenario.roles)
      expect(roundTripped.recommendedPlugins.map((p) => p.id)).toEqual(
        complexScenario.recommendedPlugins.map((p) => p.id),
      )
      expect((roundTripped.requiredSkills ?? []).map((s) => s.id)).toEqual(
        (complexScenario.requiredSkills ?? []).map((s) => s.id),
      )
      expect(roundTripped.workspaces?.map(({ id, labelZh, labelEn, pathHint, role }) => ({
        id, labelZh, labelEn, pathHint, ...(role ? { role } : {}),
      }))).toEqual(
        complexScenario.workspaces?.map(({ id, labelZh, labelEn, pathHint, role }) => ({
          id, labelZh, labelEn, pathHint, ...(role ? { role } : {}),
        })),
      )
      expect(roundTripped.promptZh).toBe(complexScenario.promptZh)
      expect(roundTripped.promptEn).toBe(complexScenario.promptEn)

      // Re-exporting produces identical canonical payload object
      expect(scenarioToWorkspaceTemplatePayload(roundTripped)).toEqual(
        scenarioToWorkspaceTemplatePayload(complexScenario),
      )
    }
  })

  it('populates promptZh and promptEn from Markdown body sections when omitted from frontmatter', () => {
    const md = [
      '---',
      'schemaVersion: 1',
      'id: md-body-prompts',
      'name: md-body-prompts',
      'category: automation',
      'badgeZh: "巡检"',
      'badgeEn: "Cron"',
      'titleZh: "正文提示词测试"',
      'titleEn: "Body Prompt Test"',
      'summaryZh: "测试从正文提取提示词"',
      'summaryEn: "Test prompt extraction from body"',
      'deliverableZh: "报告"',
      'deliverableEn: "Report"',
      'hasHumanGate: false',
      'workspaceTemplate:',
      '  isolationMode: standard',
      '  isolationOptions:',
      '    credentialsPolicy: layered-ro',
      '  plugins:',
      '    - "@nanmicoder/dsh-agent-teams"',
      '    - dsh-deja',
      '  allowedSkills:',
      '    - automation',
      'roles:',
      '  - id: runner',
      '    labelZh: "执行者"',
      '    labelEn: "Runner"',
      'workspaces: []',
      'secretRefs: []',
      '---',
      '',
      '# 正文提示词测试 (Body Prompt Test)',
      '',
      '## Prompt (ZH)',
      '',
      '```text',
      '## 1. 角色与目标',
      '执行每日巡检并输出摘要。',
      '```',
      '',
      '## Prompt (EN)',
      '',
      'Run the daily check and summarize findings.',
      '',
    ].join('\n')

    const parsed = parseScenarioImportText(md, 'auto')
    expect(parsed).toHaveLength(1)
    expect(parsed[0].id).toBe('md-body-prompts')
    expect(parsed[0].hasHumanGate).toBe(false)
    expect(parsed[0].recommendedPlugins.map((p) => p.id)).toEqual([
      '@nanmicoder/dsh-agent-teams',
      'dsh-deja',
    ])
    expect((parsed[0].requiredSkills ?? []).map((s) => s.id)).toEqual(['automation'])
    expect(parsed[0].promptZh).toBe('## 1. 角色与目标\n执行每日巡检并输出摘要。')
    expect(parsed[0].promptEn).toBe('Run the daily check and summarize findings.')
  })

  it('supports multi-template JSON array and multi-document YAML imports', () => {
    const first = scenarioToWorkspaceTemplatePayload(CURATED_AGENT_TEAM_SCENARIOS[0])
    const second = scenarioToWorkspaceTemplatePayload(CURATED_AGENT_TEAM_SCENARIOS[1])

    const jsonArray = JSON.stringify([first, second])
    expect(parseScenarioImportText(jsonArray, 'auto').map((t) => t.id)).toEqual([
      first.id,
      second.id,
    ])

    const multiDocYaml = [
      '---',
      exportScenarioTemplate(CURATED_AGENT_TEAM_SCENARIOS[0], 'yaml').content.trim(),
      '---',
      exportScenarioTemplate(CURATED_AGENT_TEAM_SCENARIOS[1], 'yaml').content.trim(),
    ].join('\n')
    const yamlParsed = parseScenarioTemplatesWithFormat(multiDocYaml, 'auto')
    expect(yamlParsed.ok).toBe(true)
    if (yamlParsed.ok) {
      expect(yamlParsed.templates.map((t) => t.id)).toEqual([first.id, second.id])
    }
  })

  it('guards against prototype pollution and strips env secrets and local /Users paths', () => {
    const rawJson = `{
      "id": "safe-check",
      "titleZh": "安全测试模板",
      "promptZh": "运行安全检查任务。",
      "env": { "OPENAI_API_KEY": "sk-plaintext-must-strip" },
      "__proto__": { "pollutedJson": true },
      "constructor": { "prototype": { "pollutedCtor": true } },
      "workspaces": [{ "id": "local", "labelZh": "本地仓", "pathHint": "/Users/alice/work/repo" }]
    }`
    const parsedJson = parseScenarioImportText(rawJson, 'json')
    expect(({} as Record<string, unknown>).pollutedJson).toBeUndefined()
    expect(({} as Record<string, unknown>).pollutedCtor).toBeUndefined()
    expect('env' in (parsedJson[0] as unknown as Record<string, unknown>)).toBe(false)
    expect(parsedJson[0].workspaces?.[0]?.pathHint).toBe('~/work/repo')

    const rawYaml = [
      'id: safe-yaml',
      'titleZh: YAML 安全测试',
      'promptZh: 检查 YAML 原型污染防护与 env 剥离。',
      'env:',
      '  SECRET_TOKEN: top-secret',
      '__proto__:',
      '  pollutedYaml: true',
      'constructor:',
      '  pollutedYamlCtor: true',
    ].join('\n')
    const parsedYaml = parseScenarioImportText(rawYaml, 'yaml')
    expect(({} as Record<string, unknown>).pollutedYaml).toBeUndefined()
    expect(({} as Record<string, unknown>).pollutedYamlCtor).toBeUndefined()
    expect('env' in (parsedYaml[0] as unknown as Record<string, unknown>)).toBe(false)
    expect(parsedYaml[0].id).toBe('safe-yaml')
  })

  it('converts plugin-contributed scenarios from catalog registry into valid canonical payloads', () => {
    const registry = createAgentTeamScenarioCatalogRegistry()
    const dispose = registry.register(
      {
        id: 'plugin-db-migrate-guard',
        category: 'data',
        badgeZh: '迁移护栏',
        badgeEn: 'Migration Guard',
        titleZh: '数据库灰度迁移护栏',
        titleEn: 'Database Canary Migration Guard',
        summaryZh: '插件注册的双人复核数据库迁移场景。',
        summaryEn: 'Plugin-contributed dual-review database migration scenario.',
        deliverableZh: '迁移验证单 + 回滚 SQL',
        deliverableEn: 'Migration Checklist + Rollback SQL',
        hasHumanGate: true,
        roles: [
          { id: 'planner', labelZh: 'Planner', labelEn: 'Planner' },
          { id: 'verifier', labelZh: 'Verifier', labelEn: 'Verifier' },
        ],
        recommendedPlugins: [
          { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
          { id: '@community/dsh-pg-guard', label: 'dsh-pg-guard' },
        ],
        requiredSkills: [{ id: 'postgresql-development', label: 'postgresql-development' }],
        workspaces: [
          { id: 'db', labelZh: '数据库仓', labelEn: 'DB Repo', pathHint: 'db-migrations', role: 'primary' },
        ],
        mcpServices: [
          {
            id: 'pg-mcp',
            label: 'pg-mcp',
            endpoint: 'https://pg-mcp.internal/mcp',
            authRef: 'vault://secret/data/pg-mcp',
            readOnly: true,
          },
          {
            id: 'ignored-plain',
            label: 'plain',
            endpoint: 'https://example.com/mcp',
            authRef: 'NOT_A_VAULT_REF',
          },
        ],
        promptZh: '在只读预检后执行数据库迁移评估并在人工闸门等待放行。',
        promptEn: 'Run read-only preflight before migration review and pause at the human gate.',
      },
      '@community/dsh-pg-guard',
    )

    try {
      const pluginTemplate = registry.getPluginTemplates()[0]
      const payload = scenarioToWorkspaceTemplatePayload(pluginTemplate)
      expect(payload.id).toBe('plugin-db-migrate-guard')
      expect(payload.workspaceTemplate.isolationMode).toBe('isolated')
      expect(payload.workspaceTemplate.isolationOptions).toEqual({ credentialsPolicy: 'layered-ro' })
      expect(payload.workspaceTemplate.plugins).toEqual([
        '@nanmicoder/dsh-agent-teams',
        '@community/dsh-pg-guard',
      ])
      expect(payload.workspaceTemplate.allowedSkills).toEqual(['postgresql-development'])
      expect(payload.secretRefs).toEqual(['vault://secret/data/pg-mcp'])
    } finally {
      dispose()
    }
  })

  it('calls POST /dsh-isolated-workspaces/templates/instantiate and handles success, server errors, and 30s AbortController timeout', async () => {
    const scenario = CURATED_AGENT_TEAM_SCENARIOS[0]
    let capturedUrl = ''
    let capturedInit: RequestInit | undefined

    const okFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input)
      capturedInit = init
      return new Response(
        JSON.stringify({
          ok: true,
          created: true,
          space: { id: 'ws-abc123', name: 'sre-closed-loop' },
          template: { name: 'sre-closed-loop' },
          started: true,
          launchUrl: '/dsh-isolated-workspaces/space-proxy/ws-abc123/',
          scenarioPrompt: scenario.promptZh,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    const result = await instantiateScenarioWorkspace({
      scenario,
      autoStart: true,
      fetchImpl: okFetch as typeof fetch,
    })

    expect(capturedUrl).toBe(WORKSPACE_INSTANTIATE_ENDPOINT)
    expect(capturedInit?.method).toBe('POST')
    expect(capturedInit?.credentials).toBe('same-origin')
    expect(capturedInit?.signal).toBeInstanceOf(AbortSignal)
    const sentBody = JSON.parse(String(capturedInit?.body))
    expect(sentBody.scenarioId).toBe('sre-closed-loop')
    expect(sentBody.templateName).toBe('sre-closed-loop')
    expect(sentBody.autoStart).toBe(true)
    expect(sentBody.format).toBe('json')
    expect(sentBody.template.workspaceTemplate.isolationMode).toBe('isolated')
    expect(result).toMatchObject({
      ok: true,
      created: true,
      started: true,
      launchUrl: '/dsh-isolated-workspaces/space-proxy/ws-abc123/',
    })

    // Server error path
    const errFetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, error: 'quota exceeded' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await expect(
      instantiateScenarioWorkspace({ scenario, fetchImpl: errFetch as typeof fetch }),
    ).rejects.toThrow('quota exceeded')

    // 30s AbortController timeout path
    vi.useFakeTimers()
    const hangingFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('aborted')
          abortErr.name = 'AbortError'
          reject(abortErr)
        })
      })
    })

    const pendingPromise = instantiateScenarioWorkspace({
      scenario,
      fetchImpl: hangingFetch as typeof fetch,
    })
    const expectation = expect(pendingPromise).rejects.toThrow('30s')
    await vi.advanceTimersByTimeAsync(WORKSPACE_INSTANTIATE_TIMEOUT_MS + 10)
    await expectation
  })

  it('renders dual launch buttons, export JSON/YAML/MD buttons, status/error banners, and preserves extension slots', () => {
    const detailHtml = renderToStaticMarkup(
      createElement(AgentTeamScenarioDetailView, {
        template: CURATED_AGENT_TEAM_SCENARIOS[0],
        locale: 'zh',
        onBack: () => undefined,
        initialInstantiateState: {
          status: '已创建并启动专属隔离工作空间：sre-closed-loop',
          launchUrl: '/dsh-isolated-workspaces/space-proxy/ws-abc123/',
        },
        detailSlot: createElement('div', { 'data-slot': 'bot-team.scenario-detail' }, 'Slot'),
      }),
    )
    expect(detailHtml).toContain('data-xw-scenario-instantiate="sre-closed-loop"')
    expect(detailHtml).toContain('创建专属隔离工作空间并启动（推荐）')
    expect(detailHtml).toContain('data-xw-scenario-launch="sre-closed-loop"')
    expect(detailHtml).toContain('在当前空间直接运行')
    expect(detailHtml).toContain('data-xw-scenario-export-download="json"')
    expect(detailHtml).toContain('data-xw-scenario-export-download="yaml"')
    expect(detailHtml).toContain('data-xw-scenario-export-download="md"')
    expect(detailHtml).toContain('data-xw-scenario-export-copy="json"')
    expect(detailHtml).toContain('data-xw-scenario-export-copy="yaml"')
    expect(detailHtml).toContain('data-xw-scenario-export-copy="md"')
    expect(detailHtml).toContain('data-xw-scenario-instantiate-status="sre-closed-loop"')
    expect(detailHtml).toContain('href="/dsh-isolated-workspaces/space-proxy/ws-abc123/"')
    expect(detailHtml).toContain('data-slot="bot-team.scenario-detail"')

    const errorHtml = renderToStaticMarkup(
      createElement(AgentTeamScenarioDetailView, {
        template: CURATED_AGENT_TEAM_SCENARIOS[0],
        locale: 'zh',
        onBack: () => undefined,
        initialInstantiateState: {
          busy: false,
          error: '创建隔离工作空间超时（30s）',
        },
      }),
    )
    expect(errorHtml).toContain('data-xw-scenario-instantiate-error="sre-closed-loop"')
    expect(errorHtml).toContain('创建隔离工作空间超时（30s）')
    expect(errorHtml).not.toContain('disabled=""')

    const busyHtml = renderToStaticMarkup(
      createElement(AgentTeamScenarioDetailView, {
        template: CURATED_AGENT_TEAM_SCENARIOS[0],
        locale: 'zh',
        onBack: () => undefined,
        initialInstantiateState: { busy: true },
      }),
    )
    expect(busyHtml).toContain('aria-busy="true"')
    expect(busyHtml).toContain('正在创建并启动工作空间…')

    const catalogHtml = renderToStaticMarkup(
      createElement(BotTeamPanel, {
        locale: 'zh',
        onOpenAgentTeams: () => undefined,
        renderSlot: (slotName) =>
          slotName === 'bot-team.catalog'
            ? createElement('div', { 'data-slot': 'bot-team.catalog' }, 'Catalog Ext')
            : null,
      }),
    )
    expect(catalogHtml).toContain('data-slot="bot-team.catalog"')
    expect(catalogHtml).toContain('导入模板 (JSON/YAML/MD)')
  })

  it('preserves full workspaceTemplate fields and vault:// secretRefs across core -> ui -> core round-trips', () => {
    const corePayload = {
      schemaVersion: 1,
      id: 'core-parity-check',
      name: 'core-parity-check',
      category: 'sre',
      badgeZh: '核心往返',
      badgeEn: 'Core Parity',
      titleZh: 'Core 往返保真验证',
      titleEn: 'Core Round-Trip Parity',
      summaryZh: '验证 allowedGroups / allowedLocalTools / models / keepAlive / experienceMode / secretRefs 不丢失。',
      summaryEn: 'Verify workspaceTemplate fields and vault refs survive round-trip.',
      deliverableZh: '验收单',
      deliverableEn: 'Report',
      hasHumanGate: true,
      workspaceTemplate: {
        isolationMode: 'isolated',
        isolationOptions: { credentialsPolicy: 'layered-ro' },
        experienceMode: 'studio',
        keepAlive: true,
        plugins: ['@nanmicoder/dsh-agent-teams', 'dsh-deja'],
        allowedSkills: ['owl-diagnostics'],
        allowedGroups: ['core', 'ops', 'analytics', 'memory', 'connectors', 'ui', 'safety'],
        allowedLocalTools: ['kubectl', 'rg'],
        models: {
          allowed: ['gemini-2.5-pro', 'gpt-5'],
          defaultModel: 'gemini-2.5-pro',
        },
      },
      roles: [{ id: 'lead', labelZh: '负责人', labelEn: 'Lead' }],
      workspaces: [{ id: 'obs', labelZh: '观测仓', labelEn: 'Obs', pathHint: 'observability.svc.plus', role: 'primary' }],
      secretRefs: ['vault://secret/data/sre-token', 'sk-not-a-vault-ref'],
      promptZh: '执行往返保真校验。',
      promptEn: 'Run round-trip parity verification.',
    }

    const fromJson = parseScenarioImportText(JSON.stringify(corePayload), 'json')[0]
    expect(fromJson.workspaceTemplate).toEqual(corePayload.workspaceTemplate)
    expect(fromJson.secretRefs).toEqual(['vault://secret/data/sre-token'])

    for (const fmt of ['json', 'yaml', 'md'] as const) {
      const exported = exportScenarioTemplate(fromJson, fmt)
      const reimported = parseScenarioImportText(exported.content, fmt)[0]
      expect(reimported.workspaceTemplate).toEqual(corePayload.workspaceTemplate)
      expect(reimported.secretRefs).toEqual(['vault://secret/data/sre-token'])
      expect(scenarioToWorkspaceTemplatePayload(reimported)).toEqual({
        ...corePayload,
        secretRefs: ['vault://secret/data/sre-token'],
      })
    }
  })
})
