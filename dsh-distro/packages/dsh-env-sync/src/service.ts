import { type Context, Service } from '@deepseek-ai/cordis'
import { EnvSyncError, assertZeroSecretsInInventory, redactSecrets } from './sanitizer.js'
import {
  DEFAULT_CLI_ALLOWLIST,
  DEFAULT_SECRET_REF_KEYS,
  scanLocalEnvInventory,
  type CliToolSpec,
  type ExecCommandFn,
  type RegisteredWorkspaceInput,
} from './scanner.js'
import {
  DEFAULT_FEATURE_FLAG_KEY,
  DEFAULT_VAULT_ENV,
  type EnvDiffResponse,
  type EnvInventoryV1,
  type EnvListResponse,
  type EnvPushResponse,
  type EnvSyncConfig,
  type EnvSyncStatusPayload,
  type RuntimeEdition,
  type SvcPlusAccountLike,
} from './types.js'

export interface EnvSyncServiceDeps {
  readonly accountService?: SvcPlusAccountLike
  readonly execFn?: ExecCommandFn
  readonly cliAllowlist?: readonly CliToolSpec[]
  readonly secretKeys?: readonly string[]
  readonly homeDir?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly now?: () => Date
  readonly resolveWorkspaces?: () => readonly RegisteredWorkspaceInput[]
}

export interface EnvSyncCallOptions {
  readonly accountOverride?: SvcPlusAccountLike
  readonly userScopeKey?: string
}

interface FeatureFlagsServiceLike {
  evaluateBoolean?(flagKey: string, fallback: boolean): Promise<boolean>
}

interface WorkspaceRegistryEntryLike {
  readonly id?: string
  readonly name?: string
  readonly directory?: string
  readonly path?: string
  readonly gitRemote?: string
  readonly branch?: string
}

interface WorkspaceRegistryLike {
  list?(): readonly WorkspaceRegistryEntryLike[]
}

function resolveRuntimeEdition(env: Readonly<Record<string, string | undefined>> = process.env): RuntimeEdition {
  return (env.XWORKMATE_RUNTIME_EDITION ?? '').trim().toLowerCase() === 'cloud-web'
    ? 'cloud-web'
    : 'desktop'
}

export function resolveAccountService(ctx: Context): SvcPlusAccountLike | undefined {
  try {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter === 'function') {
      const value = getter.call(ctx, 'svcplusAccount')
      if (value && typeof (value as SvcPlusAccountLike).invokeCloudSync === 'function') {
        return value as SvcPlusAccountLike
      }
    }
  } catch {
    // Cordis 4.3 forbids un-injected property reads; handled gracefully.
  }
  return undefined
}

function resolveWorkspaceRegistry(ctx: Context): WorkspaceRegistryLike | undefined {
  try {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter === 'function') {
      return getter.call(ctx, 'workspaceRegistry') as WorkspaceRegistryLike | undefined
    }
  } catch {
    // Optional service unavailable.
  }
  return undefined
}

function resolveFeatureFlagsService(ctx: Context): FeatureFlagsServiceLike | undefined {
  try {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter === 'function') {
      return getter.call(ctx, 'featureFlags') as FeatureFlagsServiceLike | undefined
    }
  } catch {
    // Optional service unavailable.
  }
  return undefined
}

function normalizeBridgeError(error: unknown, knownSecrets: readonly string[]): EnvSyncError {
  if (error instanceof EnvSyncError) return error
  const statusCode =
    typeof (error as { statusCode?: unknown })?.statusCode === 'number'
      ? (error as { statusCode: number }).statusCode
      : 502
  const errorCode =
    typeof (error as { errorCode?: unknown })?.errorCode === 'string'
      ? (error as { errorCode: string }).errorCode
      : 'env_sync_failed'
  const rawMessage = error instanceof Error ? error.message : String(error)
  return new EnvSyncError({
    statusCode,
    errorCode,
    message: redactSecrets(rawMessage, knownSecrets),
  })
}

export class EnvSyncService extends Service {
  readonly #config: Required<Pick<EnvSyncConfig, 'featureFlagKey' | 'vaultEnv'>> & EnvSyncConfig
  readonly #deps: EnvSyncServiceDeps
  readonly #env: Readonly<Record<string, string | undefined>>
  #lastScanAt: string | null = null
  #lastPushAt: string | null = null
  #lastSnapshotId: string | null = null
  #lastMiseDir: string | null = null
  #lastInventory: EnvInventoryV1 | null = null

  constructor(
    ctx: Context,
    config: Partial<EnvSyncConfig> = {},
    deps: EnvSyncServiceDeps = {},
  ) {
    super(ctx, 'envSync')
    this.#config = {
      ...config,
      featureFlagKey: (config.featureFlagKey ?? '').trim() || DEFAULT_FEATURE_FLAG_KEY,
      vaultEnv: (config.vaultEnv ?? '').trim() || DEFAULT_VAULT_ENV,
    }
    this.#deps = deps
    this.#env = deps.env ?? process.env
  }

  get featureFlagKey(): string {
    return this.#config.featureFlagKey
  }

  getKnownSecrets(callOptions: EnvSyncCallOptions = {}): readonly string[] {
    const account = callOptions.accountOverride ?? this.#deps.accountService ?? resolveAccountService(this.ctx)
    return account?.getKnownSecretsForRedaction?.() ?? []
  }

  redactMessage(message: string, extraSecrets: readonly string[] = []): string {
    return redactSecrets(message, [...this.getKnownSecrets(), ...extraSecrets])
  }

  async isEnabled(): Promise<boolean> {
    const envRaw = (this.#env.XWORKMATE_ENV_SYNC_ENABLED ?? '').trim().toLowerCase()
    if (envRaw === 'true' || envRaw === '1') return true
    if (envRaw === 'false' || envRaw === '0') return false

    const flagsSvc = resolveFeatureFlagsService(this.ctx)
    if (flagsSvc && typeof flagsSvc.evaluateBoolean === 'function') {
      const defaultVal = this.#config.enabled === true
      try {
        // Check configured key (underscore) and hyphenated Guance key fallback.
        const val = await flagsSvc.evaluateBoolean(this.#config.featureFlagKey, defaultVal)
        if (val) return true
        const hyphenKey = this.#config.featureFlagKey.replace(/_/g, '-')
        if (hyphenKey !== this.#config.featureFlagKey) {
          return await flagsSvc.evaluateBoolean(hyphenKey, defaultVal)
        }
        return val
      } catch {
        return defaultVal
      }
    }

    return this.#config.enabled === true
  }

  async assertEnabled(): Promise<void> {
    if (!(await this.isEnabled())) {
      throw new EnvSyncError({
        statusCode: 403,
        errorCode: 'feature_disabled',
        message: `Env sync is disabled by feature flag "${this.#config.featureFlagKey}"`,
      })
    }
  }

  #requireConnectedAccount(callOptions: EnvSyncCallOptions = {}): SvcPlusAccountLike {
    const account = callOptions.accountOverride ?? this.#deps.accountService ?? resolveAccountService(this.ctx)
    if (!account) {
      throw new EnvSyncError({
        statusCode: 401,
        errorCode: 'bridge_disconnected',
        message: 'Sign in via accounts.svc.plus to sync environment snapshots',
      })
    }
    const status = account.getCloudSyncStatus()
    if (!status || !status.enabled) {
      throw new EnvSyncError({
        statusCode: 401,
        errorCode: 'bridge_disconnected',
        message: 'Cloud sync is disconnected; missing managed BRIDGE_AUTH_TOKEN',
      })
    }
    return account
  }

  #collectRegisteredWorkspaces(explicit?: readonly RegisteredWorkspaceInput[]): readonly RegisteredWorkspaceInput[] {
    if (explicit) return explicit
    if (typeof this.#deps.resolveWorkspaces === 'function') {
      return this.#deps.resolveWorkspaces()
    }
    const registry = resolveWorkspaceRegistry(this.ctx)
    if (!registry || typeof registry.list !== 'function') return []
    const listed = registry.list()
    const out: RegisteredWorkspaceInput[] = []
    for (const entry of listed) {
      const path = (entry.directory ?? entry.path ?? '').trim()
      if (!path) continue
      out.push({
        ...(entry.id ? { id: entry.id } : {}),
        ...(entry.name ? { name: entry.name } : {}),
        path,
        ...(entry.gitRemote ? { gitRemote: entry.gitRemote } : {}),
        ...(entry.branch ? { branch: entry.branch } : {}),
      })
    }
    return out
  }

  async getStatus(callOptions: EnvSyncCallOptions = {}): Promise<EnvSyncStatusPayload> {
    const edition = resolveRuntimeEdition(this.#env)
    const enabled = await this.isEnabled()
    const account = callOptions.accountOverride ?? this.#deps.accountService ?? resolveAccountService(this.ctx)
    const syncStatus = account?.getCloudSyncStatus()
    const tenantCtx = account?.getTenantSessionContext()

    return {
      edition,
      enabled,
      featureFlagKey: this.#config.featureFlagKey,
      connected: Boolean(syncStatus?.enabled),
      tenantId: syncStatus?.tenantId ?? tenantCtx?.tenantId ?? null,
      accountId: tenantCtx?.userId ?? null,
      bridgeEndpointHost: syncStatus?.bridgeEndpointHost ?? null,
      miseDir: this.#lastMiseDir,
      lastScanAt: this.#lastScanAt,
      lastPushAt: this.#lastPushAt,
      lastSnapshotId: this.#lastSnapshotId,
    }
  }

  async scanLocal(
    input: {
      readonly workspaces?: readonly RegisteredWorkspaceInput[]
      readonly pluginSkillRoots?: readonly string[]
      readonly callOptions?: EnvSyncCallOptions
    } = {},
  ): Promise<EnvInventoryV1> {
    await this.assertEnabled()
    const callOptions = input.callOptions ?? {}
    const account = callOptions.accountOverride ?? this.#deps.accountService ?? resolveAccountService(this.ctx)
    const tenantCtx = account?.getTenantSessionContext()
    const edition = resolveRuntimeEdition(this.#env)

    const inventory = await scanLocalEnvInventory({
      edition,
      deviceId: this.#config.deviceId,
      homeDir: this.#deps.homeDir,
      vaultEnv: this.#config.vaultEnv,
      tenantId: tenantCtx?.tenantId ?? null,
      accountId: tenantCtx?.userId ?? null,
      cliAllowlist: this.#deps.cliAllowlist ?? DEFAULT_CLI_ALLOWLIST,
      secretKeys: this.#deps.secretKeys ?? this.#config.secretKeys ?? DEFAULT_SECRET_REF_KEYS,
      workspaces: this.#collectRegisteredWorkspaces(input.workspaces),
      pluginSkillRoots: input.pluginSkillRoots,
      env: this.#env,
      execFn: this.#deps.execFn,
      now: this.#deps.now,
      knownSecrets: this.getKnownSecrets(callOptions),
    })

    this.#lastScanAt = inventory.reportedAt
    this.#lastInventory = inventory
    return inventory
  }

  async pushSnapshot(
    input: {
      readonly inventory?: EnvInventoryV1
      readonly snapshotId?: string
      readonly workspaces?: readonly RegisteredWorkspaceInput[]
      readonly pluginSkillRoots?: readonly string[]
    } = {},
    callOptions: EnvSyncCallOptions = {},
  ): Promise<EnvPushResponse> {
    await this.assertEnabled()
    const account = this.#requireConnectedAccount(callOptions)
    const secrets = this.getKnownSecrets(callOptions)

    const inventory = input.inventory
      ? assertZeroSecretsInInventory(input.inventory, secrets)
      : await this.scanLocal({
          workspaces: input.workspaces,
          pluginSkillRoots: input.pluginSkillRoots,
          callOptions,
        })

    try {
      const response = await account.invokeCloudSync<EnvPushResponse>('xworkmate.env.snapshot.push', {
        inventory,
        ...(input.snapshotId ? { snapshotId: input.snapshotId } : {}),
      })
      this.#lastPushAt = response.createdAt || new Date().toISOString()
      this.#lastSnapshotId = response.snapshotId
      if (response.miseDir) this.#lastMiseDir = response.miseDir
      return response
    } catch (error) {
      throw normalizeBridgeError(error, secrets)
    }
  }

  async listSnapshots(
    input: { readonly edition?: RuntimeEdition; readonly limit?: number } = {},
    callOptions: EnvSyncCallOptions = {},
  ): Promise<EnvListResponse> {
    await this.assertEnabled()
    const account = this.#requireConnectedAccount(callOptions)
    const secrets = this.getKnownSecrets(callOptions)
    try {
      return await account.invokeCloudSync<EnvListResponse>('xworkmate.env.snapshot.list', {
        ...(input.edition ? { edition: input.edition } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
      })
    } catch (error) {
      throw normalizeBridgeError(error, secrets)
    }
  }

  async getDiff(callOptions: EnvSyncCallOptions = {}): Promise<EnvDiffResponse> {
    await this.assertEnabled()
    const account = this.#requireConnectedAccount(callOptions)
    const secrets = this.getKnownSecrets(callOptions)
    try {
      const response = await account.invokeCloudSync<EnvDiffResponse>('xworkmate.env.diff.get', {})
      if (response.miseDir) this.#lastMiseDir = response.miseDir
      return response
    } catch (error) {
      throw normalizeBridgeError(error, secrets)
    }
  }

  getLastInventory(): EnvInventoryV1 | null {
    return this.#lastInventory
  }
}
