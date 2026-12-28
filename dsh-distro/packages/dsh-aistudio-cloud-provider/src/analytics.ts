import {
  createAnalytics,
  type AnalyticsReport,
  type AnalyticsSummary,
  type DayUsageRow,
  type ModelUsageRow,
  type SessionMetadata,
  type SessionTokens,
  type SessionUsageRow,
} from '@ai-workspace-lab/dsh-cloud-provider-core/analytics'
import { estimateCost } from './pricing.ts'
import { PLUGIN_AND_LEGACY_PROVIDERS } from './provider-ids.ts'

export type {
  AnalyticsReport,
  AnalyticsSummary,
  DayUsageRow,
  ModelUsageRow,
  SessionMetadata,
  SessionTokens,
  SessionUsageRow,
}

const analytics = createAnalytics({
  providerIds: PLUGIN_AND_LEGACY_PROVIDERS,
  estimateCost,
})

export const metadataOf = analytics.metadataOf
export const aggregateSessions = analytics.aggregateSessions
export const readModelAnalytics = analytics.readModelAnalytics
