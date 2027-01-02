import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { applyCloudHandoffRoutes } from './routes.js'
import { CloudHandoffService } from './service.js'
import type { CloudHandoffConfigInput } from './types.js'

export const name = 'cloud-handoff'

/**
 * Plugin configuration schema.
 *
 * All edition-dependent fields are intentionally optional (no hardcoded `true`
 * defaults) so `CloudHandoffService` resolves omitted values against
 * `CLOUD_HANDOFF_EDITION_DEFAULTS[effectiveEdition]` while allowing explicit
 * patch/user overrides on any property.
 */
export const Config = Schema.object({
  edition: Schema.union([
    Schema.const('auto' as const),
    Schema.const('desktop' as const),
    Schema.const('cloud-web' as const),
  ]).default('auto'),
  defaultMode: Schema.union([
    Schema.const('push' as const),
    Schema.const('pull' as const),
  ]),
  defaultCloudUrl: Schema.string(),
  desktopAppScheme: Schema.string(),
  syncWorkspaceOnHandoff: Schema.boolean(),
  syncMemoryOnHandoff: Schema.boolean(),
  allowPushToCloud: Schema.boolean(),
  allowOpenInLocalApp: Schema.boolean(),
  agentTeamsMode: Schema.union([
    Schema.const('planned' as const),
    Schema.const('preview' as const),
    Schema.const('enabled' as const),
  ]),
})

export function apply(ctx: Context, config: CloudHandoffConfigInput = {}): void {
  const service = new CloudHandoffService(ctx, config)

  // Mount HTTP routes once webServer is present (Cordis 4.3-safe optional injection).
  const tryRegisterRoutes = () => {
    const dispose = applyCloudHandoffRoutes(ctx, { service })
    ctx.effect(() => dispose, 'dsh-cloud-handoff: routes')
  }

  let registeredImmediately = false
  try {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter === 'function' && getter.call(ctx, 'webServer')) {
      tryRegisterRoutes()
      registeredImmediately = true
    }
  } catch {
    // webServer is not yet available; wait via ctx.inject.
  }

  if (!registeredImmediately) {
    const injectFn = (ctx as unknown as { inject?: (deps: string[], cb: (c: Context) => void) => void }).inject
    if (typeof injectFn === 'function') {
      injectFn.call(ctx, ['webServer'], (scopedCtx) => {
        const dispose = applyCloudHandoffRoutes(scopedCtx, { service })
        scopedCtx.effect(() => dispose, 'dsh-cloud-handoff: routes')
      })
    }
  }
}

export {
  CloudHandoffService,
  DEFAULT_HANDOFF_CAPABILITIES,
  resolveAccountService,
  resolveCloudHandoffConfig,
  type HandoffCallOptions,
} from './service.js'
export { applyCloudHandoffRoutes } from './routes.js'
export {
  createCloudWebAccountResolver,
  getVerifiedCloudSsoSession,
  CLOUD_SSO_SESSION_SYMBOL,
  type CloudWebAccountResolver,
  type CloudWebResolvedAccount,
} from './cloud-web-bridge.js'
export { normalizeDesktopAppScheme } from './handoff-url.js'
export {
  CloudHandoffError,
  buildCloudHandoffUrl,
  buildDesktopHandoffUrl,
  collectLocalSessionSnapshot,
  collectLocalSessionSnapshotAsync,
  isSyntheticWorkspaceDir,
  sanitizeDshHeader,
  sanitizeLosslessJson,
  validateSessionId,
} from './session-collector.js'
export {
  convertSyncEventsToDshEvents,
  inspectLocalSessionLength,
  materializePulledSession,
  type DshEventEnvelope,
  type DshEventInputTuple,
  type LocalSessionInspection,
  type MaterializePulledSessionParams,
} from './host-session-sync.js'
export * from './types.js'
