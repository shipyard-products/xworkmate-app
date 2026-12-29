import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { applyEnvSyncRoutes } from './routes.js'
import { EnvSyncService } from './service.js'
import {
  DEFAULT_FEATURE_FLAG_KEY,
  DEFAULT_PLAYBOOKS_REPO_URL,
  DEFAULT_PQC_ARCHIVE_V2_FLAG_KEY,
  DEFAULT_RECONCILE_FLAG_KEY,
  DEFAULT_STORAGE_QUOTA_ENFORCE_FLAG_KEY,
  DEFAULT_VAULT_ENV,
  DEFAULT_VAULT_USER_KV_FLAG_KEY,
  DEFAULT_WINDOWS_RECONCILE_SCRIPT,
  type EnvSyncConfig,
} from './types.js'

export const name = '@ai-workspace-lab/dsh-env-sync'

export const Config = Schema.object({
  enabled: Schema.boolean().default(false),
  featureFlagKey: Schema.string().default(DEFAULT_FEATURE_FLAG_KEY),
  reconcileEnabled: Schema.boolean().default(false),
  reconcileFlagKey: Schema.string().default(DEFAULT_RECONCILE_FLAG_KEY),
  vaultUserKvEnabled: Schema.boolean().default(false),
  vaultUserKvFlagKey: Schema.string().default(DEFAULT_VAULT_USER_KV_FLAG_KEY),
  pqcArchiveV2Enabled: Schema.boolean().default(false),
  pqcArchiveV2FlagKey: Schema.string().default(DEFAULT_PQC_ARCHIVE_V2_FLAG_KEY),
  storageQuotaEnforceEnabled: Schema.boolean().default(false),
  storageQuotaEnforceFlagKey: Schema.string().default(DEFAULT_STORAGE_QUOTA_ENFORCE_FLAG_KEY),
  vaultEnv: Schema.string().default(DEFAULT_VAULT_ENV),
  deviceId: Schema.string(),
  secretKeys: Schema.array(Schema.string()),
  playbooksRepoUrl: Schema.string().default(DEFAULT_PLAYBOOKS_REPO_URL),
  windowsReconcileScriptPath: Schema.string().default(DEFAULT_WINDOWS_RECONCILE_SCRIPT),
  miseRoot: Schema.string(),
})

export function apply(ctx: Context, config: Partial<EnvSyncConfig> = {}): void {
  const service = new EnvSyncService(ctx, config)

  const tryRegisterRoutes = () => {
    const dispose = applyEnvSyncRoutes(ctx, { service })
    ctx.effect(() => dispose, 'dsh-env-sync: routes')
  }

  let registeredImmediately = false
  try {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter === 'function' && getter.call(ctx, 'webServer')) {
      tryRegisterRoutes()
      registeredImmediately = true
    }
  } catch {
    // webServer not yet available; wait via ctx.inject.
  }

  if (!registeredImmediately) {
    const injectFn = (ctx as unknown as { inject?: (deps: string[], cb: (c: Context) => void) => void }).inject
    if (typeof injectFn === 'function') {
      injectFn.call(ctx, ['webServer'], (scopedCtx) => {
        const dispose = applyEnvSyncRoutes(scopedCtx, { service })
        scopedCtx.effect(() => dispose, 'dsh-env-sync: routes')
      })
    }
  }
}

export { EnvSyncService, resolveAccountService, type EnvSyncCallOptions, type EnvSyncServiceDeps } from './service.js'
export { applyEnvSyncRoutes, type EnvSyncRouteOptions } from './routes.js'
export {
  CLOUD_SSO_SESSION_SYMBOL,
  createCloudWebAccountResolver,
  getVerifiedCloudSsoSession,
  parseCookieValue,
  type CloudWebAccountResolver,
  type CloudWebAccountResolverOptions,
  type CloudWebResolvedAccount,
} from './cloud-web-bridge.js'
export {
  EnvSyncError,
  assertZeroSecretsInDesiredProfile,
  assertZeroSecretsInInventory,
  buildVaultSecretPath,
  isCredentialedGitRemote,
  isUnnormalizedAbsolutePath,
  normalizeLogicalPath,
  redactSecrets,
  resolveUserScopedMiseRoot,
  sanitizeGitRemote,
} from './sanitizer.js'
export {
  assertSafeReconcileArgs,
  buildAllowlistedReconcileInvocation,
  defaultReconcileSpawnFn,
  normalizePlatform,
  summarizeReconcileOutput,
  type BuildReconcileInvocationParams,
  type ReconcileInvocation,
  type ReconcileSpawnFn,
  type ReconcileSpawnInput,
  type ReconcileSpawnOutput,
} from './reconciler.js'
export {
  DEFAULT_CLI_ALLOWLIST,
  DEFAULT_SECRET_REF_KEYS,
  extractVersionString,
  scanAllowlistedClis,
  scanInstalledSkills,
  scanLocalEnvInventory,
  scanRegisteredWorkspaces,
  scanSecretKeyPresenceRefs,
  type CliToolSpec,
  type EnvScanOptions,
  type ExecCommandFn,
  type RegisteredWorkspaceInput,
} from './scanner.js'
export {
  EnvSyncVaultClient,
  assertValidVaultCategory,
  assertValidVaultEnv,
  assertValidVaultSecretKey,
  buildScopedVaultPath,
  parseAndValidateVaultRef,
  type ParsedVaultRef,
  type VaultBrokerScope,
} from './vault-client.js'
export * from './types.js'
