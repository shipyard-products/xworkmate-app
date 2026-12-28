import type { Context } from '@deepseek-ai/cordis'
import {
  isNewerVersion,
  isTrustedReadRequest,
  isTrustedUpdateRequest,
  registerPluginUpdater as registerCorePluginUpdater,
  type PluginUpdaterOptions,
} from '@ai-workspace-lab/dsh-cloud-provider-core/plugin-updater'

export { isNewerVersion, isTrustedReadRequest, isTrustedUpdateRequest, type PluginUpdaterOptions }

export function registerPluginUpdater(ctx: Context, options: PluginUpdaterOptions): () => void {
  return registerCorePluginUpdater(ctx, { loggerName: 'llm-google-aistudio', ...options })
}
