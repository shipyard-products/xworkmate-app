/**
 * Pure domain model, curated templates, custom JSON import/persistence helpers,
 * and DSH session launch dispatcher for the AgentTeams Scenario Catalog.
 */
import { CURATED_SCENARIO_ARTWORK, FALLBACK_CATEGORY_GRADIENTS } from './scenario-artwork.js'
import {
  CURATED_SCENARIO_CONFIG_DIMENSIONS,
  extractScenarioConfigSearchTerms,
  normalizeScenarioConfigDimensions,
  type AgentTeamScenarioConfigDimensions,
} from './scenario-config-dimensions.js'
import {
  parseScenarioImportText,
  type CanonicalWorkspaceTemplateSpec,
  type ScenarioImportFormatHint,
} from './scenario-format.js'

export type AgentTeamScenarioCategory =
  | 'sre'
  | 'finops'
  | 'automation'
  | 'engineering'
  | 'content'
  | 'data'
  | 'research'
  | 'growth'

export type AgentTeamScenarioFilterCategory = 'all' | 'pinned' | AgentTeamScenarioCategory

export interface AgentTeamRoleSpec {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
}

export interface AgentTeamPluginRef {
  readonly id: string
  readonly label: string
  readonly required?: boolean
}

export interface AgentTeamSkillRef {
  readonly id: string
  readonly label: string
  readonly required?: boolean
}

export interface AgentTeamWorkspaceRef {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
  readonly pathHint: string
  readonly role?: 'primary' | 'reference' | 'worktree'
  readonly readOnly?: boolean
}

export interface AgentTeamScenarioTemplate extends AgentTeamScenarioConfigDimensions {
  readonly id: string
  readonly category: AgentTeamScenarioCategory
  readonly badgeZh: string
  readonly badgeEn: string
  readonly titleZh: string
  readonly titleEn: string
  readonly summaryZh: string
  readonly summaryEn: string
  readonly deliverableZh: string
  readonly deliverableEn: string
  readonly hasHumanGate: boolean
  readonly roles: readonly AgentTeamRoleSpec[]
  readonly recommendedPlugins: readonly AgentTeamPluginRef[]
  readonly requiredSkills?: readonly AgentTeamSkillRef[]
  readonly workspaces?: readonly AgentTeamWorkspaceRef[]
  readonly promptZh: string
  readonly promptEn: string
  readonly coverImageUrl?: string
  readonly workspaceTemplate?: CanonicalWorkspaceTemplateSpec
  readonly secretRefs?: readonly string[]
  readonly source?: 'curated' | 'plugin' | 'custom'
  readonly ownerPluginId?: string
}

export interface AgentTeamScenarioLaunchHandlers {
  readonly startSessionWithPrompt?: (prompt: string) => void
  readonly setComposerDraft?: (prompt: string) => void
  readonly selectConversationPanel?: () => void
}

export interface AgentTeamScenarioLaunchOutcome {
  readonly templateId: string
  readonly prompt: string
  readonly method: 'start-session' | 'draft' | 'noop'
}

export interface AgentTeamScenarioFilter {
  readonly category?: AgentTeamScenarioFilterCategory
  readonly query?: string
  readonly pinnedIds?: readonly string[]
}

export interface ScenarioCategoryMeta {
  readonly id: AgentTeamScenarioFilterCategory
  readonly labelZh: string
  readonly labelEn: string
}

export const CUSTOM_AGENT_TEAM_SCENARIOS_STORAGE_KEY = 'xworkmate.agent-teams.custom-catalog.v1'
export const PINNED_AGENT_TEAM_SCENARIOS_STORAGE_KEY = 'xworkmate.agent-teams.pinned-ids.v1'

const VALID_CATEGORIES: ReadonlySet<AgentTeamScenarioCategory> = new Set([
  'sre',
  'finops',
  'automation',
  'engineering',
  'content',
  'data',
  'research',
  'growth',
])

export const AGENT_TEAM_SCENARIO_CATEGORIES: readonly ScenarioCategoryMeta[] = Object.freeze([
  { id: 'all', labelZh: '全部场景', labelEn: 'All' },
  { id: 'pinned', labelZh: '已置顶', labelEn: 'Pinned' },
  { id: 'sre', labelZh: 'SRE 闭环', labelEn: 'SRE Ops' },
  { id: 'finops', labelZh: 'FinOps 成本', labelEn: 'FinOps' },
  { id: 'automation', labelZh: '定时巡检', labelEn: 'Automation' },
  { id: 'engineering', labelZh: '工程协同', labelEn: 'Engineering' },
  { id: 'content', labelZh: '技术创作', labelEn: 'Content' },
  { id: 'data', labelZh: '数据对账', labelEn: 'Data' },
  { id: 'research', labelZh: '生态调研', labelEn: 'Research' },
  { id: 'growth', labelZh: '官网增长', labelEn: 'Growth & Web' },
])

export const CURATED_AGENT_TEAM_SCENARIOS: readonly AgentTeamScenarioTemplate[] = Object.freeze([
  {
    id: 'sre-closed-loop',
    category: 'sre',
    badgeZh: '4-Bot 闭环',
    badgeEn: '4-Bot Loop',
    titleZh: '观测驱动 SRE 自动闭环',
    titleEn: 'Observability-Driven SRE Closed-Loop',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['sre-closed-loop'],
    summaryZh: '联动观测云 Owl、OTel/Prometheus 与工作台分析，自动完成异常采集、根因归因、最小补丁修复与人工放行回归。',
    summaryEn: 'Coordinate Owl, OTel/Prometheus, and analytics to triage anomalies, isolate root cause, craft minimal PRs, and gate production rollout.',
    deliverableZh: '根因定位报告 + 最小修复 PR + 回归验证证据',
    deliverableEn: 'Root Cause Report + Minimal Fix PR + Regression Evidence',
    hasHumanGate: true,
    roles: [
      { id: 'inspector', labelZh: 'Inspector (观测采集)', labelEn: 'Inspector (Telemetry)' },
      { id: 'triage', labelZh: 'Triage (根因归因)', labelEn: 'Triage (RCA)' },
      { id: 'fixer', labelZh: 'Fixer (最小修复)', labelEn: 'Fixer (Patch PR)' },
      { id: 'gatekeeper', labelZh: 'Gatekeeper (人工闸门)', labelEn: 'Gatekeeper (Human Gate)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-sre-agent-loop', label: 'dsh-sre-agent-loop' },
      { id: '@ai-workspace-lab/dsh-workbench-analytics', label: 'dsh-workbench-analytics' },
      { id: '@ai-workspace-lab/dsh-connector-owl', label: 'dsh-connector-owl' },
      { id: '@ai-workspace-lab/dsh-connector-otel-prom', label: 'dsh-connector-otel-prom' },
    ],
    requiredSkills: [
      { id: 'owl-diagnostics', label: 'owl-diagnostics', required: true },
      { id: 'observability-slo-and-alerting', label: 'observability-slo-and-alerting' },
      { id: 'incident-response-and-change-management', label: 'incident-response-and-change-management' },
      { id: 'harness-workflow', label: 'harness-workflow' },
    ],
    workspaces: [
      { id: 'observability', labelZh: '可观测规则仓', labelEn: 'Observability Repo', pathHint: 'observability.svc.plus', role: 'primary', readOnly: true },
      { id: 'gitops', labelZh: 'GitOps 配置仓', labelEn: 'GitOps Config Repo', pathHint: 'gitops', role: 'reference', readOnly: true },
      { id: 'playbooks', labelZh: '修复 Playbooks', labelEn: 'Repair Playbooks', pathHint: 'playbooks', role: 'worktree', readOnly: false },
    ],
    promptZh:
      '请作为 AgentTeams Captain 启动「SRE 4-Bot 运维闭环」协同树，按严格 4-Bot DAG 执行：\n' +
      '1. Inspector（只读）：通过 dsh-connector-owl 与 dsh-connector-otel-prom 拉取最近 30 分钟错误率、P99 延迟与异常日志，结合 dsh-workbench-analytics 输出基线偏差；\n' +
      '2. Triage（只读）：基于 Inspector 证据定位根因文件、依赖变更与影响面，给出可验证的假设清单；\n' +
      '3. Fixer（worktree 隔离）：在独立 worktree 中完成最小补丁修复并补齐单元测试与回归验证；\n' +
      '4. Gatekeeper（人工审批闸门）：汇总测试结果、回滚步骤与风险等级，在任何合入主干或生产发布前停在人工确认闸门，等待确认后再做线上回归验收。',
    promptEn:
      'Act as AgentTeams Captain and launch the "SRE 4-Bot Closed-Loop" DAG:\n' +
      '1. Inspector (read-only): gather recent 30m error rates, P99 latency, and logs via dsh-connector-owl and dsh-connector-otel-prom, plus baseline variance from dsh-workbench-analytics;\n' +
      '2. Triage (read-only): pinpoint root cause files, commit regressions, and blast radius from Inspector evidence;\n' +
      '3. Fixer (isolated worktree): apply the minimal fix and run unit + regression tests;\n' +
      '4. Gatekeeper (Human Approval Gate): summarize verification results and rollback steps, pause for explicit human approval before any merge or production rollout, then verify recovery.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['sre-closed-loop'],
    source: 'curated',
  },
  {
    id: 'daily-briefing-cron',
    category: 'automation',
    badgeZh: '定时巡检',
    badgeEn: 'Daily Cron',
    titleZh: '每日值守巡检 & 晨报生成',
    titleEn: 'Daily Ops Inspection & Briefing',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['daily-briefing-cron'],
    summaryZh: '按定时任务巡检核心服务错误率、P99 延迟、昨夜发布变更与遗留待办，自动输出结构化晨报。',
    summaryEn: 'Inspect error rates, P99 latency, overnight deployments, and open tasks on schedule, then compile a crisp morning briefing.',
    deliverableZh: '每日服务健康 / 告警变化 / 待办优先级简报 (Markdown)',
    deliverableEn: 'Daily Health / Alert Delta / Priority Action Briefing (Markdown)',
    hasHumanGate: false,
    roles: [
      { id: 'collector', labelZh: 'Collector (指标采集)', labelEn: 'Collector (Metrics)' },
      { id: 'diff-analyst', labelZh: 'Diff-Analyst (趋势对比)', labelEn: 'Diff-Analyst (Trends)' },
      { id: 'briefer', labelZh: 'Briefer (简报汇总)', labelEn: 'Briefer (Summary)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-connector-owl', label: 'dsh-connector-owl' },
      { id: '@ai-workspace-lab/dsh-connector-otel-prom', label: 'dsh-connector-otel-prom' },
      { id: 'dsh-deja', label: 'dsh-deja' },
      { id: 'dsh-slack', label: 'dsh-slack' },
    ],
    requiredSkills: [
      { id: 'owl-diagnostics', label: 'owl-diagnostics', required: true },
      { id: 'observability-slo-and-alerting', label: 'observability-slo-and-alerting' },
      { id: 'automation', label: 'automation' },
    ],
    workspaces: [
      { id: 'observability', labelZh: '可观测指标仓', labelEn: 'Observability Repo', pathHint: 'observability.svc.plus', role: 'primary', readOnly: true },
      { id: 'xworkmate-app', labelZh: 'XWorkmate 主仓', labelEn: 'XWorkmate App', pathHint: 'xworkmate-app', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请启动「每日值守巡检 & 晨报生成」AgentTeams 团队（全只读巡检）：\n' +
      '1. Collector：汇总过去 24 小时核心服务的健康指标、新增告警与构建/发布流水线状态；\n' +
      '2. Diff-Analyst：对比前一日基线并结合 /deja 历史记录标出异常波动、慢查询及反复出现的抖动；\n' +
      '3. Briefer：输出《每日服务健康简报》Markdown（红黄绿健康摘要、TOP3 关注项、今日建议行动优先级）。',
    promptEn:
      'Launch the "Daily Ops Inspection & Briefing" AgentTeams workflow (read-only):\n' +
      '1. Collector: aggregate 24h service health metrics, new alerts, and overnight deployment status;\n' +
      '2. Diff-Analyst: compare against yesterday baseline and /deja history to surface anomalies and recurring flakiness;\n' +
      '3. Briefer: produce a structured Markdown Morning Briefing with RAG health status, top 3 risks, and prioritized next actions.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['daily-briefing-cron'],
    source: 'curated',
  },
  {
    id: 'multi-repo-pr-review',
    category: 'engineering',
    badgeZh: '多仓评审',
    badgeEn: 'Multi-Repo PR',
    titleZh: '多仓 PR 联合评审 & 安全门禁',
    titleEn: 'Multi-Repo PR Review & Security Gate',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['multi-repo-pr-review'],
    summaryZh: '并行评审关联仓库代码变更、依赖契约与安全红线，输出分级风险单并在合并前触发人工确认。',
    summaryEn: 'Review cross-repo diffs, contract alignment, and security baselines in parallel, producing severity-ranked findings before merge approval.',
    deliverableZh: '分级风险清单 (P0/P1/P2) + 安全基线检查单 + 可合并结论',
    deliverableEn: 'Severity Findings (P0/P1/P2) + Security Checklist + Merge Verdict',
    hasHumanGate: true,
    roles: [
      { id: 'diff-reviewer', labelZh: 'Diff-Reviewer (架构评审)', labelEn: 'Diff-Reviewer (Arch)' },
      { id: 'sec-auditor', labelZh: 'Sec-Auditor (安全审计)', labelEn: 'Sec-Auditor (Security)' },
      { id: 'test-verifier', labelZh: 'Test-Verifier (测试回归)', labelEn: 'Test-Verifier (Tests)' },
      { id: 'release-gate', labelZh: 'Release-Gate (人工放行)', labelEn: 'Release-Gate (Human Gate)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-connectors', label: 'dsh-connectors' },
      { id: 'dsh-deja', label: 'dsh-deja' },
    ],
    requiredSkills: [
      { id: 'project-development-standard', label: 'project-development-standard', required: true },
      { id: 'ai-agent-collaboration-standard', label: 'ai-agent-collaboration-standard', required: true },
      { id: 'issue-pr-traceability-standard', label: 'issue-pr-traceability-standard' },
    ],
    workspaces: [
      { id: 'xworkmate-app', labelZh: 'XWorkmate 主仓', labelEn: 'XWorkmate App', pathHint: 'xworkmate-app', role: 'primary', readOnly: true },
      { id: 'xworkmate-bridge', labelZh: 'Bridge 网关仓', labelEn: 'Bridge Repo', pathHint: 'xworkmate-bridge', role: 'reference', readOnly: true },
      { id: 'dsh-connectors', labelZh: '连接器核心仓', labelEn: 'Connectors Repo', pathHint: 'dsh-connectors', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请启动「多仓 PR 联合评审 & 安全门禁」AgentTeams 团队：\n' +
      '1. Diff-Reviewer：检查当前工作区及关联仓库变更的模块边界、接口契约兼容性与死代码/重复逻辑；\n' +
      '2. Sec-Auditor：核对密钥/Token 边界、权限控制、配置默认值与潜在越权风险；\n' +
      '3. Test-Verifier：运行静态分析与关键测试套件并核实覆盖率缺口；\n' +
      '4. Release-Gate（人工放行）：按 P0/P1/P2 汇总阻塞项与验证命令结果，等待人工确认后才执行合并操作。',
    promptEn:
      'Launch the "Multi-Repo PR Review & Security Gate" AgentTeams workflow:\n' +
      '1. Diff-Reviewer: inspect architecture boundaries, contract compatibility, and dead/duplicate code across touched repos;\n' +
      '2. Sec-Auditor: verify credential handling, auth boundaries, permissions, and config safety;\n' +
      '3. Test-Verifier: run static analysis and targeted test suites and identify coverage gaps;\n' +
      '4. Release-Gate (Human Approval): summarize P0/P1/P2 findings and verification output, requiring human sign-off before merge.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['multi-repo-pr-review'],
    source: 'curated',
  },
  {
    id: 'indie-content-factory',
    category: 'content',
    badgeZh: '内容工厂',
    badgeEn: 'Content Factory',
    titleZh: '技术内容多端创作工厂',
    titleEn: 'Multi-Channel Tech Content Factory',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['indie-content-factory'],
    summaryZh: '从真实工程排查日志与截图提炼素材，并行产出深度长文、小红书图文文案与可复现 C+V 提示词。',
    summaryEn: 'Distill real debugging logs and screenshots into long-form technical articles, social carousel copy, and reproducible prompts.',
    deliverableZh: '深度长文 (公众号/博客) + 小红书卡片文案 + C+V 提示词清单',
    deliverableEn: 'Deep-Dive Article + Social Card Copy + Copy-Paste Prompt Kit',
    hasHumanGate: true,
    roles: [
      { id: 'evidence-miner', labelZh: 'Evidence-Miner (事实采编)', labelEn: 'Evidence-Miner (Facts)' },
      { id: 'tech-writer', labelZh: 'Tech-Writer (深度长文)', labelEn: 'Tech-Writer (Article)' },
      { id: 'social-editor', labelZh: 'Social-Editor (社媒改写)', labelEn: 'Social-Editor (Social)' },
      { id: 'fact-checker', labelZh: 'Fact-Checker (终审校对)', labelEn: 'Fact-Checker (Review)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: 'dsh-deja', label: 'dsh-deja' },
      { id: '@ai-workspace-lab/dsh-workbench-analytics', label: 'dsh-workbench-analytics' },
    ],
    requiredSkills: [
      { id: 'wechat-topic-outline-planner', label: 'wechat-topic-outline-planner', required: true },
      { id: 'wechat-draft-writer', label: 'wechat-draft-writer' },
      { id: 'xhs-tech-cover-design', label: 'xhs-tech-cover-design' },
    ],
    workspaces: [
      { id: 'docs', labelZh: '内容文档目录', labelEn: 'Docs Workspace', pathHint: 'docs', role: 'primary', readOnly: false },
      { id: 'xworkmate-app', labelZh: '工程素材源仓', labelEn: 'Source Engineering Repo', pathHint: 'xworkmate-app', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请启动「技术内容多端创作工厂」AgentTeams 团队：\n' +
      '1. Evidence-Miner：从当前仓库记录、/deja 决策上下文与实验数据中提取 100% 可核验的技术细节（绝不虚构指标）；\n' +
      '2. Tech-Writer：撰写约 1500 字架构/实战深度长文（含问题背景、关键取舍、验证数据与可复现代码）；\n' +
      '3. Social-Editor：基于同一组真实数据拆分为 3 篇图文短文案，并为每篇附带一句可 C+V 直接执行的提示词；\n' +
      '4. Fact-Checker（人工审稿闸门）：逐条核对文件名、数据指标与链接完整性，确认后交付成稿。',
    promptEn:
      'Launch the "Multi-Channel Tech Content Factory" AgentTeams workflow:\n' +
      '1. Evidence-Miner: extract verified facts, metrics, and screenshots from workspace logs and /deja history (zero fabricated claims);\n' +
      '2. Tech-Writer: draft a ~1500-word technical deep-dive with reproducible steps and metrics;\n' +
      '3. Social-Editor: adapt the verified evidence into concise social card posts, each with a single copy-paste executable prompt;\n' +
      '4. Fact-Checker (Human Review Gate): cross-check every metric, path, and link against source evidence before final sign-off.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['indie-content-factory'],
    source: 'curated',
  },
  {
    id: 'data-reconciliation-clean',
    category: 'data',
    badgeZh: '数据对账',
    badgeEn: 'Data Clean',
    titleZh: '多格式文件清洗 & 账单/日志对账',
    titleEn: 'Multi-Format File Cleaning & Reconciliation',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['data-reconciliation-clean'],
    summaryZh: '批量解析 CSV/JSON/日志/报表，自动去重、统一字段口径、标出异常差异并生成可复现脚本。',
    summaryEn: 'Parse CSV/JSON/logs in batch, deduplicate and normalize schemas, flag discrepancies, and emit deterministic scripts.',
    deliverableZh: '标准化数据集 (CSV/JSON) + 异常差异对账单 + 可复现清洗脚本',
    deliverableEn: 'Normalized Dataset (CSV/JSON) + Discrepancy Report + Cleaning Script',
    hasHumanGate: false,
    roles: [
      { id: 'parser', labelZh: 'Parser (解析提取)', labelEn: 'Parser (Extract)' },
      { id: 'normalizer', labelZh: 'Normalizer (字段标准化)', labelEn: 'Normalizer (Schema)' },
      { id: 'reconciler', labelZh: 'Reconciler (异常核对)', labelEn: 'Reconciler (Audit)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@linxin666/dsh-client-ui-task-board', label: 'dsh-client-ui-task-board' },
    ],
    requiredSkills: [
      { id: 'python-shell', label: 'python-shell', required: true },
      { id: 'data-autocleaning', label: 'data-autocleaning' },
      { id: 'postgresql-development', label: 'postgresql-development' },
    ],
    workspaces: [
      { id: 'workspace-data', labelZh: '只读原始数据目录', labelEn: 'Read-Only Source Data', pathHint: 'workspace-data', role: 'primary', readOnly: true },
      { id: 'staging-output', labelZh: '清洗产物输出目录', labelEn: 'Normalized Output', pathHint: 'staging-output', role: 'worktree', readOnly: false },
    ],
    promptZh:
      '请启动「多格式文件清洗 & 账单/日志对账」AgentTeams 团队（非破坏性处理，禁止原地覆盖源文件）：\n' +
      '1. Parser：扫描用户指定目录中的 CSV/JSON/日志样本，归纳字段结构、编码与缺失模式；\n' +
      '2. Normalizer：编写幂等清洗脚本，统一时间戳/货币/ID 口径并输出标准化结果文件；\n' +
      '3. Reconciler：交叉核对来源与汇总口径，列出重复记录、金额/计数偏差与修复建议清单。',
    promptEn:
      'Launch the "Multi-Format File Cleaning & Reconciliation" AgentTeams workflow (non-destructive; never overwrite input files):\n' +
      '1. Parser: inspect target CSV/JSON/log samples and document schema variations and missing values;\n' +
      '2. Normalizer: produce an idempotent cleaning script and normalized output artifacts;\n' +
      '3. Reconciler: cross-check totals, flag duplicates and anomalies, and emit a structured reconciliation report.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['data-reconciliation-clean'],
    source: 'curated',
  },
  {
    id: 'ecosystem-competitor-research',
    category: 'research',
    badgeZh: '生态调研',
    badgeEn: 'Research',
    titleZh: '竞品与开源生态深度调研',
    titleEn: 'Competitor & Ecosystem Deep Research',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['ecosystem-competitor-research'],
    summaryZh: '多路并行调研目标产品交互、插件市场、扩展架构与用户痛点，沉淀可落地的产品对比矩阵。',
    summaryEn: 'Run parallel product UX and technical plugin architecture research to produce an actionable comparison matrix and roadmap.',
    deliverableZh: '多维对标矩阵 + 架构优缺点拆解 + 分阶段落地路线图',
    deliverableEn: 'Comparison Matrix + Architecture Breakdown + Phased Adoption Roadmap',
    hasHumanGate: false,
    roles: [
      { id: 'scout-product', labelZh: 'Scout-Product (产品体验)', labelEn: 'Scout-Product (UX)' },
      { id: 'scout-tech', labelZh: 'Scout-Tech (技术与插件)', labelEn: 'Scout-Tech (Architecture)' },
      { id: 'synthesizer', labelZh: 'Synthesizer (矩阵综合)', labelEn: 'Synthesizer (Synthesis)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-browser-use-bundle', label: 'dsh-browser-use-bundle' },
      { id: 'dsh-deja', label: 'dsh-deja' },
    ],
    requiredSkills: [
      { id: 'harness-workflow', label: 'harness-workflow', required: true },
      { id: 'programming-paradigms', label: 'programming-paradigms' },
    ],
    workspaces: [
      { id: 'docs', labelZh: '调研与架构文档仓', labelEn: 'Architecture Docs', pathHint: 'docs', role: 'primary', readOnly: false },
      { id: 'xworkmate-app', labelZh: 'XWorkmate 参考仓', labelEn: 'XWorkmate Repo', pathHint: 'xworkmate-app', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请启动「竞品与开源生态深度调研」AgentTeams 团队：\n' +
      '1. Scout-Product：调研目标竞品的首屏引导、场景模板广场、移动端协同体验与用户高频吐槽点；\n' +
      '2. Scout-Tech：拆解其插件开放性（Skill/MCP/市场安装/配置扩展）与可复用交互模式；\n' +
      '3. Synthesizer：结合当前仓库现有插槽与能力边界，输出《对标矩阵 + 最小插件化改造路线图》。',
    promptEn:
      'Launch the "Competitor & Ecosystem Deep Research" AgentTeams workflow:\n' +
      '1. Scout-Product: analyze onboarding flows, scenario plazas, mobile companion UX, and user pain points;\n' +
      '2. Scout-Tech: dissect plugin openness (Skills, MCP, marketplace installs, JSON extensibility);\n' +
      '3. Synthesizer: map findings onto current repository extension slots and produce a phased adoption roadmap.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['ecosystem-competitor-research'],
    source: 'curated',
  },
  {
    id: 'multi-platform-release-loop',
    category: 'engineering',
    badgeZh: '五端发版',
    badgeEn: '5-Platform Release',
    titleZh: '五端协同构建 & 合规发版闭环',
    titleEn: '5-Platform Build, Test & Release Loop',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['multi-platform-release-loop'],
    summaryZh:
      '基于 Fastforge 与 AgentTeams 协同调度本地 Mac 与远程 Linux/Win 节点，完成五端打包、全量回归测试、三端商店合规审查与 Distribution 目录对账。',
    summaryEn:
      'Coordinate local Mac and remote Linux/Windows nodes via Fastforge & AgentTeams for 5-platform packaging, full regression tests, 3-store compliance audits, and Distribution catalog sync.',
    deliverableZh: '五端构建产物 + SHA256 摘要台账 + 合规审查单 + Distribution PR',
    deliverableEn: '5-Platform Artifacts + SHA256 Ledger + Store Compliance Report + Distribution PR',
    hasHumanGate: true,
    roles: [
      { id: 'preflight-auditor', labelZh: 'Preflight (版本与环境预检)', labelEn: 'Preflight (Parity & Env)' },
      { id: 'platform-builder', labelZh: 'Builder (五端构建与测试)', labelEn: 'Builder (5-Platform Build)' },
      { id: 'qa-compliance', labelZh: 'QA-Compliance (合规与摘要核验)', labelEn: 'QA-Compliance (Store Audit)' },
      { id: 'release-publisher', labelZh: 'Publisher (人工闸门与分发)', labelEn: 'Publisher (Human Gate)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-release-orchestrator', label: 'dsh-release-orchestrator', required: true },
      { id: '@ai-workspace-lab/dsh-release-agent-loop', label: 'dsh-release-agent-loop' },
      { id: '@ai-workspace-lab/dsh-subagent-acp', label: 'dsh-subagent-acp' },
      { id: '@ai-workspace-lab/dsh-connectors', label: 'dsh-connectors' },
      { id: 'dsh-slack', label: 'dsh-slack' },
    ],
    requiredSkills: [
      { id: 'release-orchestrator', label: 'release-orchestrator', required: true },
      { id: 'app-store-release-playbook', label: 'app-store-release-playbook', required: true },
      { id: 'ci-cd-workflow-spec', label: 'ci-cd-workflow-spec' },
      { id: 'multi-environment-delivery-and-release', label: 'multi-environment-delivery-and-release' },
    ],
    workspaces: [
      { id: 'xworkmate-app', labelZh: 'XWorkmate 构建工作树', labelEn: 'XWorkmate Worktree', pathHint: 'shipyard-products/xworkmate-app', role: 'worktree', readOnly: false },
      { id: 'distribution', labelZh: 'Distribution 分发目录', labelEn: 'Distribution Catalog', pathHint: 'shipyard-kit/distribution', role: 'worktree', readOnly: false },
      { id: 'xworkmate-bridge', labelZh: 'Bridge 兼容校验仓', labelEn: 'Bridge Repo', pathHint: 'shipyard-products/xworkmate-bridge', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请作为 AgentTeams Captain 启动「五端协同构建 & 合规发版闭环」，严格遵循 shipyard-products / shipyard-kit / cloud-neutral-infra 组织边界并按 4 阶段 DAG 协同调度：\n' +
      '1. Preflight（只读）：核对 pubspec.yaml 版本号与 Build ID 在 macOS、iOS、Android、Windows、Linux 五端原生配置的一致性（严格排除鸿蒙），检查 Vault OIDC / Fastforge / Signing 就绪状态并阻断重复 Tag；\n' +
      '2. Builder（隔离 worktree + 混合节点）：并行调度本地 Mac 或 macos-15/macos-latest（避开已退役 macos-14，取消同 SHA 重复 main push，托管 macOS 队列超时用 gh run rerun --failed 恢复）、Linux（deb/rpm/tar.gz & Android apk/aab）与 Windows（WiX 5.0.2 msi/zip 并校验 $LASTEXITCODE），跑通回归测试并记录 64 位 SHA256；\n' +
      '3. QA-Compliance（只读）：审查 Apple App Store（2.1 / 3.1.1 / 5.4 / 5.1.1(v)，确保 ?product=xconnect 下载页纯净隔离）、Google Play Upload Key 与 Windows MSIX 清单，核验全量产物 SHA256 台账与 AGY/Codex/GPT Actions 原生插件清单（排除已归档包）；\n' +
      '4. Publisher（人工审批闸门）：停在 awaiting_human_approval 等待人工放行，确认后同步 R2/OSS stable release-matrix.json（双端登记 portal channels-types.ts 与 gitops download-channels-configmap.yaml）、触发 shipyard-kit/distribution 同步、等待新发 npm 包 0.0.0-stage 传播后校验公开下载链接 HTTP 200 与 SHA256 并输出脱敏发版报告。',
    promptEn:
      'Act as AgentTeams Captain and launch the "5-Platform Build, Test & Release Loop" 4-stage DAG across canonical shipyard-products / shipyard-kit / cloud-neutral-infra repos:\n' +
      '1. Preflight (read-only): verify pubspec.yaml version+build parity across macOS, iOS, Android, Windows, and Linux (strictly excluding HarmonyOS), validate Vault OIDC / Fastforge / signing readiness, and prevent immutable tag collisions;\n' +
      '2. Builder (isolated worktree + hybrid nodes): fan out builds on macos-15/macos-latest (never retired macos-14; cancel duplicate main-push runs on tagged SHAs and recover hosted macOS pool timeouts via gh run rerun --failed), Linux (deb/rpm/tar.gz & Android apk/aab), and Windows (WiX 5.0.2 msi/zip with $LASTEXITCODE checks), recording 64-char SHA256 digests;\n' +
      '3. QA-Compliance (read-only): audit Apple App Store (2.1, 3.1.1, 5.4, 5.1.1(v), keeping ?product=xconnect isolated from plugin tabs), Google Play Upload Key, Windows MSIX identity, SHA256 ledger, and verified native AGY/Codex/GPT Actions plugin manifests (excluding archived packages);\n' +
      '4. Publisher (Human Approval Gate): pause at awaiting_human_approval before syncing dual-mirror R2/OSS stable release-matrix.json (registered in both portal channels-types.ts and gitops download-channels-configmap.yaml), dispatching shipyard-kit/distribution, verifying npm 0.0.0-stage promotion + HTTP 200/SHA256 parity, and emitting a redacted release report.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['multi-platform-release-loop'],
    source: 'curated',
  },
  {
    id: 'finops-cost-governance',
    category: 'finops',
    badgeZh: 'FinOps 闭环',
    badgeEn: 'FinOps Loop',
    titleZh: 'FinOps 多云成本归因与协作闭环',
    titleEn: 'FinOps Multi-Cloud Cost Attribution & Agent Loop',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['finops-cost-governance'],
    summaryZh:
      '核心围绕 1) MCP 服务（OpenCost / Beakro obsyAgentTeams）、2) 本地 CLI 工具调用（vault / aws / kubectl / owl）、3) ACP 多 Agent 协同（可选接入 Slack #finops Thread 审批）。',
    summaryEn:
      'Built on three core pillars: 1) MCP services (OpenCost / Beakro obsyAgentTeams), 2) local CLI tools (vault / aws / kubectl / owl), and 3) ACP multi-agent calls, with Slack #finops channels optional.',
    deliverableZh: '多云成本归因报告 + CUR 2.0 对账单 + IaC/Lifecycle 草案 + 人工审批留痕',
    deliverableEn: 'Multi-Cloud Cost Report + CUR 2.0 Reconciliation + IaC/Lifecycle Draft + Approval Log',
    hasHumanGate: true,
    roles: [
      { id: 'finops-guance', labelZh: '@finops-guance (观测云账单/告警)', labelEn: '@finops-guance (Owl Telemetry)' },
      { id: 'finops-agy', labelZh: '@finops-agy (OpenCost / Athena / PR)', labelEn: '@finops-agy (OpenCost / CUR2)' },
      { id: 'finops-gpt', labelZh: '@finops-gpt (多云成本归因与决策)', labelEn: '@finops-gpt (Cost Attribution)' },
      { id: 'finops-grok-build', labelZh: '@finops-grok-build (IaC / Lifecycle 草案)', labelEn: '@finops-grok-build (IaC Drafts)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-connectors', label: 'dsh-connectors (MCP 核心)', required: true },
      { id: '@ai-workspace-lab/dsh-subagent-antigravity', label: 'ACP / Antigravity', required: true },
      { id: '@deepseek-ai/dsh-subagent-claude-code', label: 'ACP / Claude Code' },
      { id: '@ai-workspace-lab/dsh-connector-owl', label: 'dsh-connector-owl', required: true },
      { id: '@ai-workspace-lab/dsh-connector-otel-prom', label: 'dsh-connector-otel-prom' },
      { id: 'dsh-slack', label: 'dsh-slack (可选消息渠道)' },
    ],
    requiredSkills: [
      { id: 'aws-billing-and-cost-management', label: 'aws-billing-and-cost-management', required: true },
      { id: 'capacity-cost-and-resource-lifecycle', label: 'capacity-cost-and-resource-lifecycle', required: true },
      { id: 'owl-diagnostics', label: 'owl-diagnostics' },
      { id: 'secrets-identity-and-access-governance', label: 'secrets-identity-and-access-governance' },
    ],
    workspaces: [
      { id: 'gitops', labelZh: 'GitOps 声明仓', labelEn: 'GitOps Declarations', pathHint: 'gitops', role: 'primary', readOnly: false },
      { id: 'iac-modules', labelZh: 'IaC / Lifecycle 模块', labelEn: 'IaC / Lifecycle Modules', pathHint: 'iac_modules', role: 'worktree', readOnly: false },
      { id: 'observability', labelZh: '观测与成本规则仓', labelEn: 'Observability & Cost Rules', pathHint: 'observability.svc.plus', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请作为 AgentTeams Captain 启动「FinOps 多云成本归因与协作闭环」（三大核心：MCP + 本地 CLI + ACP 多智能体；Slack 频道为可选项，默认严格只读采集、写操作人工闸门）：\n' +
      '1. MCP 数据面（@finops-guance / @finops-agy）：优先调用 OpenCost MCP（https://opencost.svc.plus/mcp）与 Beakro obsyAgentTeams MCP（https://agent-api.guance.com/mcp）拉取 K8s 成本、观测云告警与账单口径；\n' +
      '2. 本地 CLI 工具调用：通过本地 bash/zsh 调用 `vault`、`aws`（Athena opencost.cur2）、`kubectl`、`owl` 等 CLI 核对实机资源与快照状态，严禁打印明文凭据；\n' +
      '3. ACP 调用其他 Agent（@finops-gpt / @finops-grok-build）：通过 ACP 协同 Antigravity / Codex / Claude Code 完成多云成本归因、ROI 排序与 IaC/Lifecycle 草案生成；\n' +
      '4. 人工审批闸门（Slack 可选）：所有修改 Lifecycle / 合 PR 的写操作先在 XWorkmate 发起人工确认（若已配置 dsh-slack 可选同步至 #finops 单 Thread 留痕）。',
    promptEn:
      'Act as AgentTeams Captain and launch the "FinOps Multi-Cloud Cost Attribution & Agent Loop" (3 core pillars: MCP + Local CLI + ACP Multi-Agent; Slack channels optional, read-only first, human-gated writes):\n' +
      '1. MCP Data Plane (@finops-guance / @finops-agy): query OpenCost MCP (https://opencost.svc.plus/mcp) and Beakro obsyAgentTeams MCP (https://agent-api.guance.com/mcp) for K8s cost, alerts, and billing telemetry;\n' +
      '2. Local CLI Execution: invoke local `vault`, `aws` (Athena opencost.cur2), `kubectl`, and `owl` CLIs cleanly in shell without echoing plaintext secrets;\n' +
      '3. ACP Multi-Agent Calls (@finops-gpt / @finops-grok-build): orchestrate Antigravity / Codex / Claude Code over ACP for multi-cloud attribution, savings ranking, and IaC/Lifecycle drafts;\n' +
      '4. Human Gate (Slack optional): wait for explicit XWorkmate human confirmation before any PR/lifecycle write (optionally mirror to Slack #finops when dsh-slack is configured).',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['finops-cost-governance'],
    source: 'curated',
  },
  {
    id: 'web-growth-seo-ads-loop',
    category: 'growth',
    badgeZh: '增长闭环',
    badgeEn: 'Growth Loop',
    titleZh: '官网增长、SEO/GEO 与投放交付闭环',
    titleEn: 'Web Growth, SEO/GEO & Ad-Ready Delivery Loop',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['web-growth-seo-ads-loop'],
    summaryZh:
      '将多域 SEO/AEO/GEO 与 AI 爬虫治理、向导式官网改版、多平台广告合规与转化归因、以及 GitOps 金丝雀发版串联为可复用的 4-Bot 增长工程闭环。',
    summaryEn:
      'Reusable 4-bot growth engineering loop combining multi-domain SEO/AEO/GEO & AI bot governance, guided website redesign, multi-platform ad compliance & attribution, and GitOps Canary delivery.',
    deliverableZh:
      '多域可见度基线报告、交互式改版原型、隔离 worktree PR 与合规/性能测试证据、广告追踪与边缘路由灰度验收清单。',
    deliverableEn:
      'Multi-domain visibility baseline report, interactive redesign prototype, isolated worktree PR with compliance & perf verification, and ad-tracking + Canary rollout checklist.',
    hasHumanGate: true,
    roles: [
      { id: 'visibility-ads-auditor', labelZh: '可见度与投放审计', labelEn: 'Visibility & Ads Auditor' },
      { id: 'web-product-architect', labelZh: '官网架构与向导设计', labelEn: 'Web Product Architect' },
      { id: 'frontend-seo-builder', labelZh: '前端与策略实现 (worktree)', labelEn: 'Frontend & SEO Builder (worktree)' },
      { id: 'release-gatekeeper', labelZh: '合规验收与灰度闸门', labelEn: 'Release Gatekeeper' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-connectors', label: 'dsh-connectors (MCP 核心)', required: true },
      { id: '@ai-workspace-lab/dsh-browser-use-bundle', label: 'Browser-Use Bundle', required: true },
      { id: 'chrome-devtools-mcp', label: 'Chrome DevTools MCP', required: true },
      { id: 'modern-web-guidance-plugin', label: 'Modern Web Guidance', required: true },
      { id: 'dsh-deja', label: 'dsh-deja', required: true },
      { id: 'dsh-slack', label: 'dsh-slack (可选消息渠道)' },
      { id: '@ai-workspace-lab/dsh-subagent-antigravity', label: 'ACP / Antigravity (可选)' },
      { id: 'whywontai', label: "Why Won't AI (可选 Freemium)" },
      { id: 'adspirer-analytics', label: 'Adspirer Analytics (可选 Freemium)' },
      { id: 'semrush', label: 'Semrush (可选商业订阅)' },
    ],
    requiredSkills: [
      { id: 'modern-web-guidance', label: 'modern-web-guidance', required: true },
      { id: 'store-and-startup-homepage-spec', label: 'store-and-startup-homepage-spec', required: true },
      { id: 'gitops-canonical-resource-delivery', label: 'gitops-canonical-resource-delivery', required: true },
      { id: 'network-dns-tls-edge-management', label: 'network-dns-tls-edge-management', required: true },
      { id: 'multi-domain-seo-geo-ai-bot-governance', label: 'multi-domain-seo-geo-ai-bot-governance', required: true },
      { id: 'paid-ads-platform-onboarding', label: 'paid-ads-platform-onboarding', required: true },
      { id: 'geo-seo-audit', label: 'geo-seo-audit' },
    ],
    workspaces: [
      { id: 'portal', labelZh: '官网与前端工程仓', labelEn: 'Web Portal Repo', pathHint: 'portal', role: 'worktree', readOnly: false },
      { id: 'knowledge', labelZh: '品牌文案与合规知识库', labelEn: 'Docs & Brand Repo', pathHint: 'knowledge', role: 'reference', readOnly: true },
      { id: 'gitops', labelZh: '边缘路由与灰度发布仓', labelEn: 'Edge & GitOps Repo', pathHint: 'gitops', role: 'worktree', readOnly: false },
    ],
    promptZh:
      '请作为 AgentTeams Captain 启动「官网增长、SEO/GEO 与投放交付闭环」4-Bot 协同 DAG（开源免费能力优先，可选远程 MCP 离线自动降级，写操作停在人工审批闸门）：\n' +
      '1. visibility-ads-auditor（只读基线审计）：优先用本地 curl / Googlebot User-Agent 探测、robots.txt/sitemap.xml/llms.txt 解析、Chrome DevTools LCP/A11y/Cookie 审计与 /deja 历史复盘建立多域可见度与广告追踪基线；若已配置 whywontai、adspirer-analytics 或 semrush 远程 MCP 则补充归因与关键词缺口，未鉴权或离线时自动降级为本地探测并标注缺口；\n' +
      '2. web-product-architect（向导式架构与原型）：基于基线与品牌合规知识库输出分域定位矩阵、交互式官网改版原型、结构化 Schema/OG/Meta 规范与多平台广告落地页/UTM 隔离方案；\n' +
      '3. frontend-seo-builder（worktree 隔离实现）：在独立 worktree 中完成前端改版、robots/sitemap/llms/JSON-LD、GA4/GTM 转化事件与边缘路由声明修改，并执行单测、Chrome DevTools 静态预览性能与合规校验；\n' +
      '4. release-gatekeeper（合规验收与灰度闸门）：汇总测试、LCP/A11y 指标、追踪验证与回滚预案，在合并 PR、发布 Cloudflare WAF / AI Bot 规则、切换 DNS 与推进生产 Flagger Canary 前停在人工审批闸门等待放行。',
    promptEn:
      'Act as AgentTeams Captain and launch the "Web Growth, SEO/GEO & Ad-Ready Delivery Loop" 4-bot DAG (open-source free tooling first, graceful local fallback when optional remote MCPs are offline, human-gated writes):\n' +
      '1. visibility-ads-auditor (read-only baseline): run local curl / Googlebot UA probes, robots.txt / sitemap.xml / llms.txt checks, Chrome DevTools LCP/A11y/cookie audits, and /deja recall to establish multi-domain visibility & tracking baselines; enrich with optional whywontai / adspirer-analytics / semrush MCPs when authenticated, or degrade cleanly to local probes and flag gaps;\n' +
      '2. web-product-architect (guided redesign & specs): produce domain positioning matrices, interactive redesign prototypes, Schema/OG/Meta contracts, and multi-platform ad landing/UTM isolation specs grounded in docs;\n' +
      '3. frontend-seo-builder (isolated worktree): implement frontend redesign, robots/sitemap/llms/JSON-LD, GA4/GTM conversion tracking, and edge routing declarations in isolated worktrees with unit, perf, and compliance checks;\n' +
      '4. release-gatekeeper (compliance & rollout gate): compile verification evidence, LCP/A11y metrics, tracking checks, and rollback steps, pausing at the human approval gate before PR merge, Cloudflare WAF/AI bot publish, DNS cutover, or prod Flagger Canary promotion.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['web-growth-seo-ads-loop'],
    source: 'curated',
  },
  {
    id: 'static-analysis-arch-governance',
    category: 'engineering',
    badgeZh: '静态治理',
    badgeEn: 'Static Arch',
    titleZh: '静态分析、代码质量与架构约束治理闭环',
    titleEn: 'Static Analysis, Code Quality & Architecture Governance Loop',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['static-analysis-arch-governance'],
    summaryZh:
      '基于纯开源 CLI 工具栈按「PR 质量门禁 / 架构约束棘轮 / 周度清理巡检」三层职责矩阵执行 4-Bot 静态治理，覆盖死代码清理、依赖边界、高危 SQL/GitOps、Ansible/IaC（ansible-lint / tflint / Checkov / Trivy）与跨仓目录布局契约（ls-lint / Conftest）及 90 天重构热点排序。',
    summaryEn:
      'Run a pure open-source CLI 4-bot governance loop across PR quality gates, architecture boundary ratchets, and weekly tech-debt audits covering dead code, dependency boundaries, risky SQL/GitOps, Ansible/IaC (ansible-lint / tflint / Checkov / Trivy), cross-repo directory-layout contracts (ls-lint / Conftest), and 90-day churn hotspots.',
    deliverableZh:
      '三层静态治理矩阵 + 统一周报 Issue（可删 Top 10 / 重构热点 Top 10 / 架构债） + 隔离 worktree 修复 PR + 人工放行检查单',
    deliverableEn:
      '3-Layer Governance Matrix + Unified Weekly Audit Issue (Deletable Top 10 / Refactor Hotspots / Arch Debt) + Isolated Worktree Fix PR + Human Sign-Off Checklist',
    hasHumanGate: true,
    roles: [
      { id: 'quality-auditor', labelZh: 'Quality-Auditor (质量与死代码审计)', labelEn: 'Quality-Auditor (Quality & Dead Code)' },
      { id: 'arch-guard', labelZh: 'Arch-Guard (架构边界与配置守卫)', labelEn: 'Arch-Guard (Arch & Config Guard)' },
      { id: 'cleanup-fixer', labelZh: 'Cleanup-Fixer (规则落地与清理 · worktree)', labelEn: 'Cleanup-Fixer (Cleanup PR · worktree)' },
      { id: 'governance-gatekeeper', labelZh: 'Governance-Gatekeeper (治理闸门)', labelEn: 'Governance-Gatekeeper (Human Gate)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-connectors', label: 'dsh-connectors (GitHub MCP)', required: true },
      { id: 'dsh-deja', label: 'dsh-deja', required: true },
      { id: 'dsh-slack', label: 'dsh-slack (可选审批播报)' },
    ],
    requiredSkills: [
      { id: 'ci-cd-workflow-spec', label: 'ci-cd-workflow-spec', required: true },
      { id: 'project-development-standard', label: 'project-development-standard', required: true },
      { id: 'programming-paradigms', label: 'programming-paradigms', required: true },
      { id: 'github-actions', label: 'github-actions' },
      { id: 'postgresql-development', label: 'postgresql-development' },
      { id: 'gitops-canonical-resource-delivery', label: 'gitops-canonical-resource-delivery' },
      { id: 'ansible-playbook', label: 'ansible-playbook' },
      { id: 'config-as-code-spec', label: 'config-as-code-spec' },
      { id: 'iac-hcl', label: 'iac-hcl' },
      { id: 'infrastructure-as-code-spec', label: 'infrastructure-as-code-spec' },
      { id: 'execution-ownership-migration', label: 'execution-ownership-migration' },
    ],
    workspaces: [
      { id: 'app-repo', labelZh: '应用业务主仓 (TS / Go)', labelEn: 'Application Repo (TS / Go)', pathHint: 'app-repo', role: 'worktree', readOnly: false },
      { id: 'gitops-repo', labelZh: 'GitOps 与基础设施声明仓', labelEn: 'GitOps Declarations Repo', pathHint: 'gitops', role: 'worktree', readOnly: false },
      { id: 'iac-playbooks', labelZh: 'IaC 与 Ansible Playbooks 仓', labelEn: 'IaC & Ansible Playbooks Repo', pathHint: 'iac-playbooks', role: 'worktree', readOnly: false },
      { id: 'shared-workflows', labelZh: '共享复用工作流与规则仓', labelEn: 'Shared Workflows & Rules Repo', pathHint: '.github', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请作为 AgentTeams Captain 启动「静态分析、代码质量与架构约束治理闭环」4-Bot 协同 DAG（零常驻服务、纯开源 CLI 优先、写操作与规则升级停在人工审批闸门）：\n' +
      '1. quality-auditor（只读质量与死代码审计）：盘点目标仓库既有 CI 与静态检查缺口，运行 Knip / deadcode / golangci-lint / jscpd / gitleaks / actionlint 以及 yamllint / ansible-lint / ansible-playbook --syntax-check / ansible-test / tofu fmt -check (validate) / ls-lint，并结合 90 天 git log Churn 输出「可立刻删除 Top 10」与「重构热点 Top 10」，显式标注 ok/skipped/failed 严禁假绿；\n' +
      '2. arch-guard（只读架构边界与配置/SQL 守卫）：运行 dependency-cruiser / golangci-lint depguard、Opengrep、SQLFluff / Squawk、kubeconform / KubeLinter / flux-local 以及 tflint / terraform-docs --output-check / Checkov / Trivy (trivy config) / Conftest (OPA/Rego) / molecule 与仓内目录布局契约测试，核查跨层依赖、历史遗留模式、高危 DDL、IaC/Ansible 安全规范与跨仓目录结构合规性（尊重 YAML-only 等仓库硬约束）；\n' +
      '3. cleanup-fixer（隔离 worktree 增量落地）：在独立 worktree 按 Phase 1->3 小步提交规则配置、目录布局契约（.ls-lint.yml、Conftest/布局契约测试）、Ansible/IaC lint 配置、共享复用工作流或高置信度死代码清理补丁，跑通 typecheck、单测与回归检查；\n' +
      '4. governance-gatekeeper（治理闸门与人工审批）：渲染统一周报 Issue 草案（含趋势、Top 10 与执行完整性），在合入清理 PR、升级规则为 PR Blocking 阻断、调整分支保护或发布 DB 只读索引清理建议前停在人工确认闸门。',
    promptEn:
      'Act as AgentTeams Captain and launch the "Static Analysis, Code Quality & Architecture Governance Loop" 4-bot DAG (zero always-on servers, pure open-source CLI stack, human-gated writes and blocking upgrades):\n' +
      '1. quality-auditor (read-only quality & dead-code audit): inventory existing CI and static check gaps, run Knip / deadcode / golangci-lint / jscpd / gitleaks / actionlint plus yamllint / ansible-lint / ansible-playbook --syntax-check / ansible-test / tofu fmt -check (validate) / ls-lint and 90-day git log churn scoring to emit Deletable Top 10 and Refactor Hotspots Top 10 with explicit ok/skipped/failed completeness (zero false greens);\n' +
      '2. arch-guard (read-only architecture, SQL, IaC & GitOps guard): run dependency-cruiser / golangci-lint depguard, Opengrep, SQLFluff / Squawk, kubeconform / KubeLinter / flux-local, plus tflint / terraform-docs --output-check / Checkov / Trivy (trivy config) / Conftest (OPA/Rego) / molecule and repository layout contract tests to verify layer boundaries, legacy patterns, risky DDL, IaC/Ansible posture, and directory-layout compliance (respecting repo constraints such as YAML-only);\n' +
      '3. cleanup-fixer (isolated worktree): apply minimal Phase 1-3 tool configs, directory-layout contracts (.ls-lint.yml, Conftest/layout contract tests), Ansible/IaC lint configs, reusable workflow wiring, or verified low-risk dead-code cleanup PRs inside an isolated worktree and pass typecheck, unit, and regression checks;\n' +
      '4. governance-gatekeeper (human approval gate): render the unified weekly audit Issue draft with execution completeness and pause at the human approval gate before merging cleanup PRs, promoting rules to PR blocking, changing branch protection, or recommending DB index drops.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['static-analysis-arch-governance'],
    source: 'curated',
  },
  {
    id: 'pg-dba-audit-optimization',
    category: 'data',
    badgeZh: 'PG DBA',
    badgeEn: 'PG DBA',
    titleZh: '开源 PG DBA 工具矩阵审计与优化',
    titleEn: 'Open-Source PG DBA Audit & Optimization',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['pg-dba-audit-optimization'],
    summaryZh:
      '面向标准 PostgreSQL（17/18/19，零 Supabase Cloud 锁定）的 4-Bot 只读诊断与优化闭环，联动 postgres-mcp（受限只读）、pg_stat_statements、pg_activity、PgHero、pgBadger、PEV2 与 Squawk/SQLFluff，覆盖锁等待止血、索引膨胀、外键缺索引与迁移防回归。',
    summaryEn:
      'Vendor-neutral 4-bot read-only audit & optimization loop for standard PostgreSQL (17/18/19, zero Supabase Cloud lock-in), pairing restricted postgres-mcp, pg_stat_statements, pg_activity, PgHero, pgBadger, PEV2, and Squawk/SQLFluff for locks, bloat, missing FK indexes, and migration safety.',
    deliverableZh:
      'PG 健康/容量审计快照 + 慢SQL/锁等待/虚拟索引清单 + 隔离 worktree 迁移修复 PR + 人工审批检查单',
    deliverableEn:
      'PG Health & Bloat Snapshot + Slow SQL/Lock/HypoPG Report + Isolated Worktree Migration PR + Human Sign-Off Checklist',
    hasHumanGate: true,
    roles: [
      { id: 'pg-health-auditor', labelZh: 'PG-Health-Auditor (健康/膨胀/外键审计)', labelEn: 'PG-Health-Auditor (Health/Bloat/FK)' },
      { id: 'query-lock-profiler', labelZh: 'Query-Lock-Profiler (慢SQL/锁/计划)', labelEn: 'Query-Lock-Profiler (Slow SQL/Locks)' },
      { id: 'migration-fixer', labelZh: 'Migration-Fixer (迁移修复 · worktree)', labelEn: 'Migration-Fixer (Migration PR · worktree)' },
      { id: 'dba-gatekeeper', labelZh: 'DBA-Gatekeeper (生产变更闸门)', labelEn: 'DBA-Gatekeeper (Human Gate)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-connectors', label: 'dsh-connectors (GitHub MCP)', required: true },
      { id: 'dsh-deja', label: 'dsh-deja', required: true },
      { id: 'dsh-slack', label: 'dsh-slack (可选审批播报)' },
    ],
    requiredSkills: [
      { id: 'postgresql-development', label: 'postgresql-development', required: true },
      { id: 'system-db-three-role-security', label: 'system-db-three-role-security', required: true },
      { id: 'observability-slo-and-alerting', label: 'observability-slo-and-alerting' },
      { id: 'backup-disaster-recovery-and-data-migration', label: 'backup-disaster-recovery-and-data-migration' },
    ],
    workspaces: [
      { id: 'db-service-repo', labelZh: '数据库服务与迁移仓', labelEn: 'Database Service & Migrations Repo', pathHint: 'accounts', role: 'worktree', readOnly: false },
      { id: 'knowledge-cases', labelZh: '复盘案例与 DBA 矩阵知识库', labelEn: 'Incident Cases & DBA Matrix Docs', pathHint: 'knowledge', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请作为 AgentTeams Captain 启动「开源 PG DBA 工具矩阵审计与优化」4-Bot 协同 DAG（标准 PostgreSQL 优先、零 Supabase Cloud 锁定、严禁超级用户与无审批写变更）：\n' +
      '1. pg-health-auditor（只读系统视图审计）：查询 pg_stat_statements / pg_stat_user_tables / pg_stat_user_indexes / pg_stat_checkpointer，输出高频顺序扫描、零扫描索引、膨胀比、无主键表、缺失外键索引与参数基线（绝不含业务行数据）；\n' +
      '2. query-lock-profiler（慢 SQL 与锁分析）：使用受限只读 postgres-mcp (--access-mode=restricted)、pg_activity、pg_locks / pg_blocking_pids()、PEV2 与 pgBadger 定位锁等待链、慢查询与虚拟索引收益；\n' +
      '3. migration-fixer（隔离 worktree 迁移修复）：按向前兼容规范编写新迁移（CONCURRENTLY / NOT VALID / lock_timeout / 短路前置），通过 Squawk 阻断门禁、SQLFluff 规范检查与本地 PG17 manifest SHA-256 复验；\n' +
      '4. dba-gatekeeper（人工审批闸门）：在执行 DROP INDEX CONCURRENTLY、历史备份表清理、分区归档或 ALTER SYSTEM 前停在人工确认闸门。',
    promptEn:
      'Act as AgentTeams Captain and launch the "Open-Source PG DBA Audit & Optimization" 4-bot DAG (standard PostgreSQL, zero Supabase Cloud lock-in, read-only audits only, human-gated mutations):\n' +
      '1. pg-health-auditor (read-only catalog audit): query pg_stat_statements / pg_stat_user_tables / pg_stat_user_indexes / pg_stat_checkpointer to report seq scans, unused indexes, bloat ratios, PK-less tables, missing FK indexes, and parameter baseline (zero business rows);\n' +
      '2. query-lock-profiler (slow SQL & lock profiler): use restricted postgres-mcp (--access-mode=restricted), pg_activity, pg_locks / pg_blocking_pids(), PEV2, and pgBadger to pinpoint blocking chains, slow queries, and hypothetical index gains;\n' +
      '3. migration-fixer (isolated worktree): author forward-only safe migrations (CONCURRENTLY / NOT VALID / lock_timeout / fast-path guards), pass blocking Squawk + advisory SQLFluff lints, and re-qualify PG17 manifest SHA-256;\n' +
      '4. dba-gatekeeper (human approval gate): pause for explicit human approval before DROP INDEX CONCURRENTLY, legacy table drops, partitioning cutovers, or ALTER SYSTEM changes.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['pg-dba-audit-optimization'],
    source: 'curated',
  },
  {
    id: 'chaos-mesh-resilience-drill',
    category: 'sre',
    badgeZh: '混沌演练',
    badgeEn: 'Chaos Mesh',
    titleZh: 'Chaos Mesh 混沌工程与韧性自愈闭环',
    titleEn: 'Chaos Mesh Resilience & Fault Injection Loop',
    coverImageUrl: CURATED_SCENARIO_ARTWORK['chaos-mesh-resilience-drill'],
    summaryZh:
      '基于 Chaos Mesh 2.8.10（helm + kubectl CRD，弃用已移除的 chaosctl）、k6 压力测试与 macOS OrbStack docker runtime 的 4-Bot 混沌演练闭环：以 chaos-lab / mode: one / 45s TTL 最小爆炸半径叠加 k6 阶梯负载模拟边缘代理 NetworkChaos 与 AI Workspace StressChaos (OOMKilled 137)，联动观测云 Owl/DataKit 验收并留存 GitOps 人工闸门。',
    summaryEn:
      '4-bot resilience & load-testing loop powered by Chaos Mesh 2.8.10 (helm + kubectl CRDs; chaosctl removed in 2.8.0), k6 load testing, and macOS OrbStack docker runtime: combine step-load k6 probes with minimum-blast-radius NetworkChaos and StressChaos (OOMKilled 137) in chaos-lab (mode: one, 45s TTL), verify via Guance Owl/DataKit, and gate GitOps changes on human approval.',
    deliverableZh:
      'GitOps Kustomize Chaos CRD 清单 + k6 压测报告 + dry-run/恢复证据链 + 观测云告警时间线验收单 + 自愈 PR 人工审批检查单',
    deliverableEn:
      'GitOps Kustomize Chaos CRD Pack + k6 Load Test Report + Dry-Run/Recovery Evidence + Guance Timeline Verification + Human-Gated Remediation PR Checklist',
    hasHumanGate: true,
    roles: [
      { id: 'chaos-designer', labelZh: 'Chaos-Designer (故障场景、CRD 与压测设计)', labelEn: 'Chaos-Designer (Scenario, CRD & k6 Design)' },
      { id: 'fault-injector', labelZh: 'Fault-Injector (隔离注错、k6 压测与回滚)', labelEn: 'Fault-Injector (Isolated Injection & k6 Load)' },
      { id: 'resilience-verifier', labelZh: 'Resilience-Verifier (观测核验与复盘)', labelEn: 'Resilience-Verifier (Telemetry Verify)' },
      { id: 'chaos-gatekeeper', labelZh: 'Chaos-Gatekeeper (暂停与发布闸门)', labelEn: 'Chaos-Gatekeeper (Human Gate)' },
    ],
    recommendedPlugins: [
      { id: '@nanmicoder/dsh-agent-teams', label: 'AgentTeams', required: true },
      { id: '@ai-workspace-lab/dsh-connector-owl', label: 'dsh-connector-owl', required: true },
      { id: '@ai-workspace-lab/dsh-connector-otel-prom', label: 'dsh-connector-otel-prom', required: true },
      { id: '@ai-workspace-lab/dsh-connectors', label: 'dsh-connectors (GitHub MCP)', required: true },
      { id: 'dsh-deja', label: 'dsh-deja' },
      { id: 'dsh-mobile-plugin', label: 'dsh-mobile-plugin (可选移动审批)' },
      { id: 'dsh-slack', label: 'dsh-slack (可选审批播报)' },
    ],
    requiredSkills: [
      { id: 'observability-slo-and-alerting', label: 'observability-slo-and-alerting', required: true },
      { id: 'incident-response-and-change-management', label: 'incident-response-and-change-management', required: true },
      { id: 'owl-diagnostics', label: 'owl-diagnostics', required: true },
      { id: 'gitops-canonical-resource-delivery', label: 'gitops-canonical-resource-delivery', required: true },
      { id: 'multi-environment-delivery-and-release', label: 'multi-environment-delivery-and-release' },
      { id: 'harness-workflow', label: 'harness-workflow' },
    ],
    workspaces: [
      { id: 'gitops-chaos', labelZh: 'GitOps 混沌演练声明仓', labelEn: 'GitOps Chaos Declarations Repo', pathHint: 'gitops', role: 'worktree', readOnly: false },
      { id: 'observability-runbooks', labelZh: '可观测性与 SLO Runbook 仓', labelEn: 'Observability & SLO Runbooks Repo', pathHint: 'observability.svc.plus', role: 'reference', readOnly: true },
      { id: 'knowledge-playbooks', labelZh: '演练复盘与案例知识库', labelEn: 'Drill Postmortems & Knowledge Repo', pathHint: 'knowledge', role: 'reference', readOnly: true },
    ],
    promptZh:
      '请作为 AgentTeams Captain 启动「Chaos Mesh 混沌工程与韧性自愈闭环」4-Bot 协同 DAG（将 k6 压力测试纳入混沌演练核心链路，严格遵循最小爆炸半径、GitOps 声明式与人工审批闸门）：\n' +
      '1. chaos-designer（场景、CRD 与压测设计）：使用 Chaos Mesh 2.8.10 声明式 CRD（helm 部署 + kubectl explain/apply -k；注意 chaosctl 自 2.8.0 起已移除）与 k6 阶梯负载脚本设计隔离演练，强制限定 namespace: chaos-lab、mode: one、duration <= 45s TTL，覆盖边缘代理 NetworkChaos 抖动、AI Workspace StressChaos 内存压力与并发压测基线；\n' +
      '2. fault-injector（OrbStack 干跑、k6 压测与隔离注错）：在 macOS OrbStack（docker runtime: /var/run/docker.sock）先执行 kubeconform / kustomize / kubectl apply --dry-run=server 与 k6 基线压测，确认无误后在 chaos-lab 叠加故障注入验证 StressChaos 触发 OOMKilled (exitCode=137) 并在 45s TTL 到期后 AllRecovered=True；StressChaos 暂停统一使用注解 experiment.chaos-mesh.org/pause: "true"；\n' +
      '3. resilience-verifier（观测核验与复盘）：联动观测云 Owl MCP / DataKit 与可选 VictoriaMetrics/PromQL（辅以 curl 拨测与 k6 P95/P99、错误率对比结果）对照故障注入、告警触发、重启与恢复时间线，归档 MTTR 证据与建议（写入 /deja）；\n' +
      '4. chaos-gatekeeper（人工闸门）：严禁未经审批对生产命名空间注错或压测；暂停演练、调整 resources.limits 或提交 GitOps/自愈 PR 前通过 dsh-mobile-plugin / Slack 发起人工确认。',
    promptEn:
      'Act as AgentTeams Captain and launch the "Chaos Mesh Resilience & Fault Injection Loop" 4-bot DAG (with k6 load testing built into the core chaos loop; minimum blast radius, declarative GitOps, human approval gate):\n' +
      '1. chaos-designer (scenario, CRD & k6 design): design isolated Chaos Mesh 2.8.10 CRDs (helm + kubectl explain/apply -k; chaosctl was removed in 2.8.0) alongside k6 step-load scripts scoped to namespace: chaos-lab, mode: one, and duration <= 45s TTL covering edge-proxy NetworkChaos jitter, AI Workspace StressChaos memory pressure, and concurrency baselines;\n' +
      '2. fault-injector (OrbStack dry-run, k6 load & injection): on macOS OrbStack (docker runtime: /var/run/docker.sock), validate with kubeconform / kustomize / kubectl apply --dry-run=server and a k6 baseline load run before layering fault injection to verify StressChaos OOMKilled (exitCode=137) and AllRecovered=True after 45s TTL; pause StressChaos via annotation experiment.chaos-mesh.org/pause: "true";\n' +
      '3. resilience-verifier (telemetry verify & postmortem): correlate fault injection, k6 P95/P99 & error-rate deltas (with curl probes), alerting, restarts, and recovery timelines via Guance Owl MCP / DataKit and optional VictoriaMetrics/PromQL, archiving MTTR evidence in /deja;\n' +
      '4. chaos-gatekeeper (human approval gate): block any unapproved production injection or load test and pause for confirmation via dsh-mobile-plugin / Slack before pausing active drills, changing resources.limits, or merging GitOps/remediation PRs.',
    ...CURATED_SCENARIO_CONFIG_DIMENSIONS['chaos-mesh-resilience-drill'],
    source: 'curated',
  },
])

export function normalizePinnedScenarioIds(pinnedIds: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const rawId of pinnedIds) {
    if (typeof rawId !== 'string') continue
    const id = rawId.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    normalized.push(id)
  }
  return normalized
}

export function togglePinnedScenarioId(pinnedIds: readonly string[], templateId: string): readonly string[] {
  const id = templateId.trim()
  const normalized = normalizePinnedScenarioIds(pinnedIds)
  if (!id) return normalized
  if (normalized.includes(id)) {
    return normalized.filter((item) => item !== id)
  }
  return [...normalized, id]
}

export function sortAgentTeamScenariosByPinned(
  scenarios: readonly AgentTeamScenarioTemplate[],
  pinnedIds: readonly string[],
): readonly AgentTeamScenarioTemplate[] {
  const normalizedPins = normalizePinnedScenarioIds(pinnedIds)
  if (normalizedPins.length === 0) return scenarios

  const pinRank = new Map<string, number>()
  normalizedPins.forEach((id, index) => {
    pinRank.set(id, index)
  })

  const pinnedItems: AgentTeamScenarioTemplate[] = []
  const unpinnedItems: AgentTeamScenarioTemplate[] = []
  for (const item of scenarios) {
    if (pinRank.has(item.id)) {
      pinnedItems.push(item)
    } else {
      unpinnedItems.push(item)
    }
  }
  pinnedItems.sort((a, b) => (pinRank.get(a.id) ?? 0) - (pinRank.get(b.id) ?? 0))
  return [...pinnedItems, ...unpinnedItems]
}

export function filterAgentTeamScenarios(
  scenarios: readonly AgentTeamScenarioTemplate[],
  filter: AgentTeamScenarioFilter,
): readonly AgentTeamScenarioTemplate[] {
  const category = filter.category ?? 'all'
  const query = (filter.query ?? '').trim().toLowerCase()
  const normalizedPins = normalizePinnedScenarioIds(filter.pinnedIds ?? [])
  const pinnedSet = new Set(normalizedPins)

  const matched = scenarios.filter((item) => {
    if (category === 'pinned') {
      if (!pinnedSet.has(item.id)) return false
    } else if (category !== 'all' && item.category !== category) {
      return false
    }
    if (!query) {
      return true
    }
    const searchableFields = [
      item.id,
      item.category,
      item.badgeZh,
      item.badgeEn,
      item.titleZh,
      item.titleEn,
      item.summaryZh,
      item.summaryEn,
      item.deliverableZh,
      item.deliverableEn,
      ...item.roles.flatMap((role) => [role.id, role.labelZh, role.labelEn]),
      ...item.recommendedPlugins.flatMap((plugin) => [plugin.id, plugin.label]),
      ...(item.requiredSkills ?? []).flatMap((skill) => [skill.id, skill.label]),
      ...(item.workspaces ?? []).flatMap((ws) => [ws.id, ws.labelZh, ws.labelEn, ws.pathHint]),
      ...extractScenarioConfigSearchTerms(item),
    ]
    return searchableFields.some((field) => field.toLowerCase().includes(query))
  })

  return sortAgentTeamScenariosByPinned(matched, normalizedPins)
}

/**
 * Merge curated, plugin-registered, and custom templates while keeping curated order stable.
 * Precedence order: custom > plugin > curated.
 */
export function mergeAgentTeamScenarios(
  curated: readonly AgentTeamScenarioTemplate[],
  custom: readonly AgentTeamScenarioTemplate[],
  pluginTemplates: readonly AgentTeamScenarioTemplate[] = [],
): readonly AgentTeamScenarioTemplate[] {
  const overrideById = new Map<string, AgentTeamScenarioTemplate>()
  for (const item of pluginTemplates) {
    overrideById.set(item.id, { ...item, source: 'plugin' })
  }
  for (const item of custom) {
    overrideById.set(item.id, { ...item, source: 'custom' })
  }

  const merged: AgentTeamScenarioTemplate[] = []
  const seenIds = new Set<string>()
  for (const item of curated) {
    seenIds.add(item.id)
    merged.push(overrideById.get(item.id) ?? item)
  }
  for (const item of pluginTemplates) {
    if (!seenIds.has(item.id)) {
      seenIds.add(item.id)
      merged.push(overrideById.get(item.id) ?? { ...item, source: 'plugin' })
    }
  }
  for (const item of custom) {
    if (!seenIds.has(item.id)) {
      seenIds.add(item.id)
      merged.push(overrideById.get(item.id) ?? { ...item, source: 'custom' })
    }
  }
  return merged
}

export interface AgentTeamScenarioCatalogRegistry {
  register(
    input: AgentTeamScenarioTemplate | readonly AgentTeamScenarioTemplate[],
    ownerPluginId?: string,
  ): () => void
  getCurated(): readonly AgentTeamScenarioTemplate[]
  getPluginTemplates(): readonly AgentTeamScenarioTemplate[]
  getSnapshot(): readonly AgentTeamScenarioTemplate[]
  subscribe(listener: () => void): () => void
}

/**
 * Create a reactive Cordis-friendly registry allowing external plugins to register
 * structured AgentTeamScenarioTemplate entries into the unified Catalog grid.
 */
export function createAgentTeamScenarioCatalogRegistry(
  curated: readonly AgentTeamScenarioTemplate[] = CURATED_AGENT_TEAM_SCENARIOS,
): AgentTeamScenarioCatalogRegistry {
  const entries = new Map<symbol, readonly AgentTeamScenarioTemplate[]>()
  const listeners = new Set<() => void>()
  let cachedPluginTemplates: readonly AgentTeamScenarioTemplate[] = Object.freeze([])
  let cachedSnapshot: readonly AgentTeamScenarioTemplate[] = Object.freeze([...curated])

  const rebuild = (): void => {
    const pluginList: AgentTeamScenarioTemplate[] = []
    for (const batch of entries.values()) {
      pluginList.push(...batch)
    }
    cachedPluginTemplates = Object.freeze(pluginList)
    cachedSnapshot = Object.freeze(mergeAgentTeamScenarios(curated, [], cachedPluginTemplates))
  }

  const notify = (): void => {
    for (const listener of Array.from(listeners)) {
      listener()
    }
  }

  return {
    register(input, ownerPluginId) {
      const token = Symbol('agent-teams-catalog-entry')
      const list = Array.isArray(input) ? input : [input]
      const stamped = Object.freeze(
        list.map((item) => ({
          ...item,
          source: 'plugin' as const,
          ...(ownerPluginId ? { ownerPluginId } : item.ownerPluginId ? { ownerPluginId: item.ownerPluginId } : {}),
        })),
      )
      entries.set(token, stamped)
      rebuild()
      notify()

      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        entries.delete(token)
        rebuild()
        notify()
      }
    },
    getCurated: () => curated,
    getPluginTemplates: () => cachedPluginTemplates,
    getSnapshot: () => cachedSnapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

function sanitizeCoverImageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('data:image/')) {
    // Prevent CSS url(...) quote/paren injection when interpolated into style backgroundImage.
    if (/[\r\n"()]/.test(trimmed)) return undefined
    return trimmed
  }
  return undefined
}

export function resolveScenarioCoverBackground(
  template: Pick<AgentTeamScenarioTemplate, 'category' | 'coverImageUrl'>,
): string {
  const safeUrl = sanitizeCoverImageUrl(template.coverImageUrl)
  if (safeUrl) {
    return `url("${safeUrl}")`
  }
  return FALLBACK_CATEGORY_GRADIENTS[template.category] ?? FALLBACK_CATEGORY_GRADIENTS.engineering
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeRoleSpec(raw: unknown, index: number): AgentTeamRoleSpec | null {
  if (typeof raw === 'string') {
    const label = raw.trim()
    if (!label) return null
    return { id: `role-${index + 1}`, labelZh: label, labelEn: label }
  }
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const labelZh = asTrimmedString(record.labelZh) || asTrimmedString(record.labelEn) || asTrimmedString(record.id)
  const labelEn = asTrimmedString(record.labelEn) || labelZh
  if (!labelZh) return null
  const id = asTrimmedString(record.id) || `role-${index + 1}`
  return { id, labelZh, labelEn }
}

function normalizePluginRef(raw: unknown): AgentTeamPluginRef | null {
  if (typeof raw === 'string') {
    const id = raw.trim()
    if (!id) return null
    return { id, label: id }
  }
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const id = asTrimmedString(record.id)
  if (!id) return null
  const label = asTrimmedString(record.label) || id
  return {
    id,
    label,
    ...(record.required === true ? { required: true } : {}),
  }
}

function normalizeSkillRef(raw: unknown): AgentTeamSkillRef | null {
  if (typeof raw === 'string') {
    const id = raw.trim()
    if (!id) return null
    return { id, label: id }
  }
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const id = asTrimmedString(record.id)
  if (!id) return null
  const label = asTrimmedString(record.label) || id
  return {
    id,
    label,
    ...(record.required === true ? { required: true } : {}),
  }
}

function normalizeWorkspaceRef(raw: unknown, index: number): AgentTeamWorkspaceRef | null {
  if (typeof raw === 'string') {
    const pathHint = raw.trim()
    if (!pathHint) return null
    return {
      id: `ws-${index + 1}`,
      labelZh: pathHint,
      labelEn: pathHint,
      pathHint,
    }
  }
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const pathHint = asTrimmedString(record.pathHint) || asTrimmedString(record.id)
  if (!pathHint) return null
  const id = asTrimmedString(record.id) || `ws-${index + 1}`
  const labelZh = asTrimmedString(record.labelZh) || asTrimmedString(record.labelEn) || pathHint
  const labelEn = asTrimmedString(record.labelEn) || labelZh
  const rawRole = asTrimmedString(record.role)
  const role: AgentTeamWorkspaceRef['role'] =
    rawRole === 'primary' || rawRole === 'reference' || rawRole === 'worktree' ? rawRole : undefined
  return {
    id,
    labelZh,
    labelEn,
    pathHint,
    ...(role ? { role } : {}),
    ...(typeof record.readOnly === 'boolean' ? { readOnly: record.readOnly } : {}),
  }
}

export type ParseCustomScenarioResult =
  | { readonly ok: true; readonly templates: readonly AgentTeamScenarioTemplate[] }
  | { readonly ok: false; readonly error: string }

/**
 * Parse and validate user-imported JSON scenario template(s).
 * Accepts either a single JSON template object or a non-empty array of templates.
 */
export function parseCustomScenarioTemplates(rawJson: string): ParseCustomScenarioResult {
  const trimmed = rawJson.trim()
  if (!trimmed) {
    return { ok: false, error: '请输入 JSON 模板定义（支持单个对象或数组）。' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    return {
      ok: false,
      error: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const items = Array.isArray(parsed) ? parsed : [parsed]
  if (items.length === 0) {
    return { ok: false, error: '模板数组不能为空。' }
  }

  const templates: AgentTeamScenarioTemplate[] = []
  const seenIds = new Set<string>()

  for (let i = 0; i < items.length; i += 1) {
    const entry = items[i]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `第 ${i + 1} 项必须是 JSON 对象。` }
    }
    const record = entry as Record<string, unknown>
    const id = asTrimmedString(record.id)
    const titleZh = asTrimmedString(record.titleZh) || asTrimmedString(record.titleEn)
    const titleEn = asTrimmedString(record.titleEn) || titleZh
    const promptZh = asTrimmedString(record.promptZh) || asTrimmedString(record.promptEn)
    const promptEn = asTrimmedString(record.promptEn) || promptZh

    if (!id) {
      return { ok: false, error: `第 ${i + 1} 项缺少非空字段 id。` }
    }
    if (!titleZh) {
      return { ok: false, error: `模板 "${id}" 缺少 titleZh 或 titleEn。` }
    }
    if (!promptZh) {
      return { ok: false, error: `模板 "${id}" 缺少 promptZh 或 promptEn。` }
    }
    if (seenIds.has(id)) {
      return { ok: false, error: `导入批次中存在重复 id："${id}"。` }
    }
    seenIds.add(id)

    const rawCategory = asTrimmedString(record.category) as AgentTeamScenarioCategory
    const category: AgentTeamScenarioCategory = VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'engineering'
    const badgeZh = asTrimmedString(record.badgeZh) || asTrimmedString(record.badgeEn) || '自定义模板'
    const badgeEn = asTrimmedString(record.badgeEn) || asTrimmedString(record.badgeZh) || 'Custom'
    const summaryZh = asTrimmedString(record.summaryZh) || asTrimmedString(record.summaryEn) || titleZh
    const summaryEn = asTrimmedString(record.summaryEn) || asTrimmedString(record.summaryZh) || titleEn
    const deliverableZh =
      asTrimmedString(record.deliverableZh) || asTrimmedString(record.deliverableEn) || '结构化交付报告与可执行产物'
    const deliverableEn =
      asTrimmedString(record.deliverableEn) || asTrimmedString(record.deliverableZh) || 'Structured Report & Artifacts'

    const rawRoles = Array.isArray(record.roles) ? record.roles : []
    const roles = rawRoles.map(normalizeRoleSpec).filter((item): item is AgentTeamRoleSpec => item !== null)
    const rawPlugins = Array.isArray(record.recommendedPlugins) ? record.recommendedPlugins : []
    const recommendedPlugins = rawPlugins
      .map(normalizePluginRef)
      .filter((item): item is AgentTeamPluginRef => item !== null)
    const rawSkills = Array.isArray(record.requiredSkills) ? record.requiredSkills : []
    const requiredSkills = rawSkills
      .map(normalizeSkillRef)
      .filter((item): item is AgentTeamSkillRef => item !== null)
    const rawWorkspaces = Array.isArray(record.workspaces) ? record.workspaces : []
    const workspaces = rawWorkspaces
      .map(normalizeWorkspaceRef)
      .filter((item): item is AgentTeamWorkspaceRef => item !== null)

    const rawCoverImageUrl = record.coverImageUrl
    const coverImageUrl = sanitizeCoverImageUrl(rawCoverImageUrl)
    if (typeof rawCoverImageUrl === 'string' && rawCoverImageUrl.trim().length > 0 && !coverImageUrl) {
      return {
        ok: false,
        error: `模板 "${id}" 的 coverImageUrl 仅允许安全的 https://、http:// 或 data:image/ 地址。`,
      }
    }

    templates.push({
      id,
      category,
      badgeZh,
      badgeEn,
      titleZh,
      titleEn,
      summaryZh,
      summaryEn,
      deliverableZh,
      deliverableEn,
      hasHumanGate: record.hasHumanGate === true,
      roles,
      recommendedPlugins,
      requiredSkills,
      workspaces,
      ...normalizeScenarioConfigDimensions(record),
      promptZh,
      promptEn,
      ...(coverImageUrl ? { coverImageUrl } : {}),
      source: 'custom',
    })
  }

  return { ok: true, templates }
}

/**
 * Parse user-imported scenario template(s) in JSON, YAML, or Markdown-with-frontmatter.
 * Protects against prototype pollution and strips `env` secrets.
 */
export function parseScenarioTemplatesWithFormat(
  rawText: string,
  formatHint: ScenarioImportFormatHint = 'auto',
): ParseCustomScenarioResult {
  try {
    const templates = parseScenarioImportText(rawText, formatHint)
    return { ok: true, templates }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function resolveBrowserStorage(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch (error) {
    console.warn('[xworkmate-ui] Unable to access localStorage for AgentTeams catalog:', error)
    return null
  }
}

export function readCustomScenarioTemplates(
  storage?: Pick<Storage, 'getItem'> | null,
): readonly AgentTeamScenarioTemplate[] {
  const target = storage !== undefined ? storage : resolveBrowserStorage(undefined)
  if (!target) return []
  try {
    const raw = target.getItem(CUSTOM_AGENT_TEAM_SCENARIOS_STORAGE_KEY)
    if (!raw || !raw.trim()) return []
    const parsed = parseCustomScenarioTemplates(raw)
    if (!parsed.ok) {
      console.warn('[xworkmate-ui] Ignoring malformed custom AgentTeams catalog JSON:', parsed.error)
      return []
    }
    return parsed.templates
  } catch (error) {
    console.warn('[xworkmate-ui] Failed reading custom AgentTeams catalog:', error)
    return []
  }
}

export function writeCustomScenarioTemplates(
  templates: readonly AgentTeamScenarioTemplate[],
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  const target = storage !== undefined ? storage : resolveBrowserStorage(undefined)
  if (!target) return false
  try {
    target.setItem(CUSTOM_AGENT_TEAM_SCENARIOS_STORAGE_KEY, JSON.stringify(templates))
    return true
  } catch (error) {
    console.warn('[xworkmate-ui] Failed saving custom AgentTeams catalog:', error)
    return false
  }
}

export function readPinnedScenarioIds(storage?: Pick<Storage, 'getItem'> | null): readonly string[] {
  const target = storage !== undefined ? storage : resolveBrowserStorage(undefined)
  if (!target) return []
  try {
    const raw = target.getItem(PINNED_AGENT_TEAM_SCENARIOS_STORAGE_KEY)
    if (!raw || !raw.trim()) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      console.warn('[xworkmate-ui] Ignoring malformed pinned AgentTeams ids (expected array).')
      return []
    }
    return normalizePinnedScenarioIds(parsed.filter((item): item is string => typeof item === 'string'))
  } catch (error) {
    console.warn('[xworkmate-ui] Failed reading pinned AgentTeams scenario ids:', error)
    return []
  }
}

export function writePinnedScenarioIds(
  pinnedIds: readonly string[],
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  const target = storage !== undefined ? storage : resolveBrowserStorage(undefined)
  if (!target) return false
  try {
    target.setItem(
      PINNED_AGENT_TEAM_SCENARIOS_STORAGE_KEY,
      JSON.stringify(normalizePinnedScenarioIds(pinnedIds)),
    )
    return true
  } catch (error) {
    console.warn('[xworkmate-ui] Failed saving pinned AgentTeams scenario ids:', error)
    return false
  }
}

/**
 * Launch an AgentTeams scenario into DSH using official `uiWorkspace.startSession`
 * when available, falling back to `uiConversation.setDraft` in minimal hosts.
 */
export function dispatchAgentTeamScenarioLaunch(
  template: Pick<AgentTeamScenarioTemplate, 'id' | 'promptZh' | 'promptEn'>,
  handlers: AgentTeamScenarioLaunchHandlers,
  locale: 'zh' | 'en' = 'zh',
): AgentTeamScenarioLaunchOutcome {
  const prompt = locale === 'zh' ? template.promptZh : template.promptEn
  let method: AgentTeamScenarioLaunchOutcome['method'] = 'noop'

  if (handlers.startSessionWithPrompt) {
    handlers.startSessionWithPrompt(prompt)
    method = 'start-session'
  } else if (handlers.setComposerDraft) {
    // Minimal hosts without workspace-session orchestration still accept a draft prompt.
    handlers.setComposerDraft(prompt)
    method = 'draft'
  }

  handlers.selectConversationPanel?.()
  return { templateId: template.id, prompt, method }
}
