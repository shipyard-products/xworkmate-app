import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { parseNativeStreamWithClassifier } from '@ai-workspace-lab/dsh-cloud-provider-core/transports/native'
import { classifyStreamError } from '../errors.ts'

export function parseNativeStream(
  response: Response,
  idleTimeoutMs: number,
  signal: AbortSignal | undefined,
): AsyncIterable<StreamChunk> {
  return parseNativeStreamWithClassifier(classifyStreamError, response, idleTimeoutMs, signal)
}
