import { createQuotaCardComponents } from '@ai-workspace-lab/dsh-cloud-provider-core/client/quota-card'
import { fetchAnalytics, fetchState, fetchUsage, refreshState } from './api.ts'
import { CONFIG_CHANGED_EVENT } from './events.ts'

export const { QuotaCard, QuotaPanel } = createQuotaCardComponents({
  panelEvent: 'dsh-aistudio-panel-state',
  configChangedEvent: CONFIG_CHANGED_EVENT,
  fetchState,
  refreshState,
  fetchUsage,
  fetchAnalytics,
})
