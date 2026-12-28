import {
  createPluginUpdateCard,
  PluginUpdateCardView,
} from '@ai-workspace-lab/dsh-cloud-provider-core/client/update-card'
import { fetchUpdate, installUpdate } from './api.ts'

export { PluginUpdateCardView }
export const PluginUpdateCard = createPluginUpdateCard({ fetchUpdate, installUpdate })
