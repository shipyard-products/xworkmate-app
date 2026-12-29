import type { Context } from '@deepseek-ai/cordis'
import type {
  HandoffEnvPreflightResult,
  RuntimeEdition,
  SvcPlusAccountLike,
} from './types.js'

export interface EnvSyncPreflightLike {
  isEnabled?(): Promise<boolean>
  getDiff?(callOptions?: { readonly accountOverride?: SvcPlusAccountLike; readonly userScopeKey?: string }): Promise<{
    readonly diff?: {
      readonly tools?: { readonly onlyDesktop?: ReadonlyArray<{ readonly id?: string }> }
      readonly secretRefs?: {
        readonly onlyDesktop?: ReadonlyArray<{ readonly key?: string; readonly configured?: boolean }>
        readonly changed?: ReadonlyArray<{
          readonly key?: string
          readonly desktop?: { readonly configured?: boolean }
          readonly cloudWeb?: { readonly configured?: boolean }
        }>
      }
    }
  }>
  getReconcilePlan?(
    input: { readonly targetEdition?: RuntimeEdition; readonly platform?: 'darwin' | 'linux' | 'windows' },
    callOptions?: { readonly accountOverride?: SvcPlusAccountLike; readonly userScopeKey?: string },
  ): Promise<{
    readonly plan?: {
      readonly missingTools?: ReadonlyArray<{ readonly id?: string }>
      readonly missingSecretRefs?: ReadonlyArray<{ readonly key?: string }>
    }
  }>
}

function resolveEnvSyncService(ctx: Context): EnvSyncPreflightLike | undefined {
  try {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter === 'function') {
      const value = getter.call(ctx, 'envSync')
      if (value && typeof value === 'object') {
        return value as EnvSyncPreflightLike
      }
    }
  } catch {
    // Cordis 4.3 forbids un-injected property reads; handled gracefully.
  }
  return undefined
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function uniqueStrings(items: ReadonlyArray<string | undefined>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const trimmed = typeof item === 'string' ? item.trim() : ''
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * Optional, fail-open environment compatibility preflight before handing a session to Cloud-Web.
 * Never blocks handoff if `dsh-env-sync` is absent, disabled, throws, or times out.
 * Returns key names and tool IDs only (never raw secret values).
 */
export async function runHandoffEnvPreflight(params: {
  readonly ctx: Context
  readonly explicitEnvSync?: EnvSyncPreflightLike
  readonly account: SvcPlusAccountLike
  readonly userScopeKey?: string
  readonly timeoutMs: number
  readonly redactMessage: (msg: string) => string
}): Promise<HandoffEnvPreflightResult | undefined> {
  const envSync = params.explicitEnvSync ?? resolveEnvSyncService(params.ctx)
  if (!envSync) {
    return undefined
  }

  const callOptions = {
    accountOverride: params.account,
    ...(params.userScopeKey ? { userScopeKey: params.userScopeKey } : {}),
  }

  try {
    if (typeof envSync.isEnabled === 'function') {
      const enabled = await withTimeout(
        envSync.isEnabled(),
        params.timeoutMs,
        'envSync.isEnabled',
      )
      if (!enabled) {
        return { checked: false, missingTools: [], missingSecretRefs: [] }
      }
    }

    let missingTools: string[] = []
    let missingSecretRefs: string[] = []

    if (typeof envSync.getReconcilePlan === 'function') {
      const res = await withTimeout(
        envSync.getReconcilePlan({ targetEdition: 'cloud-web', platform: 'linux' }, callOptions),
        params.timeoutMs,
        'envSync.getReconcilePlan',
      )
      missingTools = uniqueStrings((res?.plan?.missingTools ?? []).map((t) => t.id))
      missingSecretRefs = uniqueStrings((res?.plan?.missingSecretRefs ?? []).map((r) => r.key))
    } else if (typeof envSync.getDiff === 'function') {
      const res = await withTimeout(
        envSync.getDiff(callOptions),
        params.timeoutMs,
        'envSync.getDiff',
      )
      missingTools = uniqueStrings((res?.diff?.tools?.onlyDesktop ?? []).map((t) => t.id))
      const missingFromOnlyDesktop = (res?.diff?.secretRefs?.onlyDesktop ?? [])
        .filter((r) => r.configured === true)
        .map((r) => r.key)
      const missingFromChanged = (res?.diff?.secretRefs?.changed ?? [])
        .filter((r) => r.desktop?.configured === true && r.cloudWeb?.configured !== true)
        .map((r) => r.key)
      missingSecretRefs = uniqueStrings([...missingFromOnlyDesktop, ...missingFromChanged])
    } else {
      return { checked: false, missingTools: [], missingSecretRefs: [] }
    }

    const parts: string[] = []
    if (missingTools.length > 0) parts.push(`missing tools on cloud-web: ${missingTools.join(', ')}`)
    if (missingSecretRefs.length > 0) parts.push(`missing secret refs on cloud-web: ${missingSecretRefs.join(', ')}`)
    return {
      checked: true,
      missingTools,
      missingSecretRefs,
      ...(parts.length > 0 ? { warning: parts.join('; ') } : {}),
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return {
      checked: false,
      missingTools: [],
      missingSecretRefs: [],
      warning: `Environment preflight skipped: ${params.redactMessage(msg)}`,
    }
  }
}
