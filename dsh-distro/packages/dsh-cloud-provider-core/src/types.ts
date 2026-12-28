export type TransportId = 'native' | 'openai-chat'

export type UsageRange = '24h' | '7d' | '30d'

export interface ModelPriceOverride {
  input?: number
  output?: number
  cacheRead?: number
}

export interface UsageTotals {
  requests: number
  usd: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
}

export interface UsageWindow {
  percentUsed: number
  resetsAt?: string
  status?: string
}

export interface CreditBalance {
  includedRemaining: number
  includedAllowance: number
  purchased: number
  periodFrom?: string
  periodUntil?: string
}

export interface UsageReport {
  kind: 'credits' | 'legacy'
  credits?: CreditBalance
  legacy?: { fiveHour?: UsageWindow; weekly?: UsageWindow }
  windows: {
    d24?: UsageTotals
    d7?: UsageTotals
    d30?: UsageTotals
    session?: UsageTotals
    weekly?: UsageTotals
    monthly?: UsageTotals
  }
  byModel: Array<{ model: string } & UsageTotals>
  byWindow?: Partial<Record<UsageRange, Array<{ model: string } & UsageTotals>>>
  range: UsageRange
}

export interface UsageState {
  report?: UsageReport
  error?: string
  checkedAt: number
  stale?: boolean
}

export interface AccountRow {
  label: string
  ref: string
  default: boolean
  enabled?: boolean
  configured: boolean
  source: string
  active: boolean
  coolingUntil: number
  mark: string
  usage: UsageState | null
}

export interface RoutingTraceRow {
  at: number
  provider: string
  model: string
  account: string
  reason: 'rule' | 'sticky' | 'pinned' | 'default' | 'rotation'
  ok: boolean
  error?: string
}

export interface HostState {
  config: {
    showSidebarQuota: boolean
    planLabel: string
    refreshMinutes: number
  }
  key: { configured: boolean; writable: boolean; source?: string }
  accounts: AccountRow[]
  models: ModelRow[]
  usage: UsageState | null
  routing: readonly RoutingTraceRow[]
  revision?: number
}

export interface ModelRow {
  id: string
  name: string
  description: string
  transport: TransportId
  contextWindow: number
  maxTokens: number
  free: boolean
  cost: { input: number; output: number; cacheRead: number; free: boolean; priced: boolean }
  available: boolean
  input: readonly string[]
  reasoning: readonly string[]
  defaultReasoning: string | null
  tools: boolean
  visible: boolean
}

export interface UpdateStatus {
  packageName: string
  currentVersion: string
  latestVersion?: string
  latestCheckFailed: boolean
  updateAvailable: boolean
  profileName: string
  canAutoUpdate: boolean
  updatedVersion?: string
  restartRequired?: boolean
}

export interface RequestOutcome {
  ok: boolean
  latencyMs: number
  ttftMs?: number
  error?: string
}

export interface RequestRecord {
  at: number
  provider: string
  model: string
  purpose?: string
  account?: string
  reason?: string
  ok?: boolean
  latencyMs?: number
  ttftMs?: number
  error?: string
}

export interface ModelRequestHeatmap {
  provider: string
  model: string
  total: number
  hours: number[]
  grid: number[][]
}

export interface AccountRequestHeatmap {
  account: string
  total: number
  errors: number
  avgLatencyMs: number | null
  avgTtftMs: number | null
  hours: number[]
  grid: number[][]
}

export interface RequestHeatmap {
  since: number
  total: number
  hours: number[]
  grid: number[][]
  firstAt: number | null
  lastAt: number | null
  models: ModelRequestHeatmap[]
  accounts: AccountRequestHeatmap[]
}

export interface ModelUsageRow {
  provider: string
  model: string
  sessions: number
  turns: number
  steps: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  llmMs: number
  ttftMs: number
  ttftSteps: number
  decodeMs: number
}

export interface AnalyticsSummary {
  sessions: number
  requests: number
  tokens: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number | null
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
  avgLatencyMs: number | null
  errors: number | null
  successRate: number | null
}

export interface DayUsageRow {
  date: string
  sessions: number
  requests: number
  tokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
}

export interface SessionUsageRow {
  id: string
  provider: string
  model: string
  at: number
  requests: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
  avgLatencyMs: number | null
}

export interface AnalyticsReport {
  since: number
  scannedSessions: number
  matchedSessions: number
  models: ModelUsageRow[]
  summary: AnalyticsSummary
  days: DayUsageRow[]
  sessions: SessionUsageRow[]
  truncated?: boolean
  totalFiles?: number
  heatmap?: RequestHeatmap
}

export interface CatalogModelMeta {
  readonly id: string
  readonly transport: string
  readonly contextWindow: number
  readonly input: readonly string[]
  readonly reasoning: readonly string[]
}

export interface CostEstimateLike {
  readonly usd: number
  readonly priced: boolean
  readonly free: boolean
  readonly offPeak?: boolean
}
