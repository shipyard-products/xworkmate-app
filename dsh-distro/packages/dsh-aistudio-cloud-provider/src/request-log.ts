import {
  createRequestLog,
  type AccountRequestHeatmap,
  type ModelRequestHeatmap,
  type RequestHeatmap,
  type RequestOutcome,
  type RequestRecord,
} from '@ai-workspace-lab/dsh-cloud-provider-core/request-log'

export type { AccountRequestHeatmap, ModelRequestHeatmap, RequestHeatmap, RequestOutcome, RequestRecord }

const log = createRequestLog('dsh-aistudio')

export const requestLogPath = log.requestLogPath
export const recordRequest = log.recordRequest
export const flushRequestLog = log.flushRequestLog
export const compactRequestLog = log.compactRequestLog
export const readRequestHeatmap = log.readRequestHeatmap
