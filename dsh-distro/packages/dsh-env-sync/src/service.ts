import { type Context, Service } from '@deepseek-ai/cordis'
import {
  EnvSyncError,
  assertZeroSecretsInDesiredProfile,
  assertZeroSecretsInInventory,
  redactSecrets,
  resolveUserScopedMiseRoot,
} from './sanitizer.js'
import {
  buildAllowlistedReconcileInvocation,
  defaultReconcileSpawnFn,
  normalizePlatform,
  summarizeReconcileOutput,
  type ReconcileSpawnFn,
} from './reconciler.js'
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
  DEFAULT_PQC_ARCHIVE_V2_FLAG_KEY,
  DEFAULT_RECONCILE_FLAG_KEY,
  DEFAULT_STORAGE_QUOTA_ENFORCE_FLAG_KEY,
  DEFAULT_VAULT_ENV,
  DEFAULT_VAULT_USER_KV_FLAG_KEY,
  type DesiredEnvGetResponse,
  type DesiredEnvUpsertRequest,
  type DesiredEnvUpsertResponse,
  type EnvDiffResponse,
  type EnvInventoryV1,
  type EnvListResponse,
  type EnvPushResponse,
  type EnvQuotaGetResponse,
  type EnvReconcileApplyRequest,
  type EnvReconcileApplyResult,
  type EnvReconcileLkgSnapshot,
  type EnvReconcilePlanRequest,
  type EnvReconcilePlanResponse,
  type EnvSyncConfig,
  type EnvSyncStatusPayload,
  type RuntimeEdition,
  type SvcPlusAccountLike,
  type VaultSecretDeleteRequest,
  type VaultSecretDeleteResponse,
  type VaultSecretListResponse,
  type VaultSecretPutRequest,
  type VaultSecretPutResponse,
  type VaultTokenExchangeResponse,
} from './types.js'
import { EnvSyncVaultClient, assertValidVaultEnv } from './vault-client.js'

const DEFAULT_RECONCILE_TIMEOUT_MS = 180_000

export interface EnvSyncServiceDeps {
  readonly accountService?: SvcPlusAccountLike
  readonly execFn?: ExecCommandFn
  readonly spawnReconcileFn?: ReconcileSpawnFn
  readonly reconcileTimeoutMs?: number
  readonly takeLkgSnapshot?: (params: {
    readonly reason: string
    readonly edition: RuntimeEdition
    readonly tenantId: string | null
    readonly accountId: string | null
  }) => Promise<EnvReconcileLkgSnapshot | null>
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
  readonly #config: Required<
    Pick<
      EnvSyncConfig,
      | 'featureFlagKey'
      | 'reconcileFlagKey'
      | 'vaultUserKvFlagKey'
      | 'pqcArchiveV2FlagKey'
      | 'storageQuotaEnforceFlagKey'
      | 'vaultEnv'
    >
  > & EnvSyncConfig
  readonly #deps: EnvSyncServiceDeps
  readonly #env: Readonly<Record<string, string | undefined>>
  #lastScanAt: string | null = null
  #lastPushAt: string | null = null
  #lastSnapshotId: string | null = null
  #lastMiseDir: string | null = null
  #lastInventory: EnvInventoryV1 | null = null
  #lastApplyAt: string | null = null
  #lastLkgSnapshotId: string | null = null

  constructor(
    ctx: Context,
    config: Partial<EnvSyncConfig> = {},
    deps: EnvSyncServiceDeps = {},
  ) {
    super(ctx, 'envSync')
    this.#config = {
      ...config,
      featureFlagKey: (config.featureFlagKey ?? '').trim() || DEFAULT_FEATURE_FLAG_KEY,
      reconcileFlagKey: (config.reconcileFlagKey ?? '').trim() || DEFAULT_RECONCILE_FLAG_KEY,
      vaultUserKvFlagKey: (config.vaultUserKvFlagKey ?? '').trim() || DEFAULT_VAULT_USER_KV_FLAG_KEY,
      pqcArchiveV2FlagKey: (config.pqcArchiveV2FlagKey ?? '').trim() || DEFAULT_PQC_ARCHIVE_V2_FLAG_KEY,
      storageQuotaEnforceFlagKey:
        (config.storageQuotaEnforceFlagKey ?? '').trim() || DEFAULT_STORAGE_QUOTA_ENFORCE_FLAG_KEY,
      vaultEnv: (config.vaultEnv ?? '').trim() || DEFAULT_VAULT_ENV,
    }
    this.#deps = deps
    this.#env = deps.env ?? process.env
  }

  get featureFlagKey(): string {
    return this.#config.featureFlagKey
  }

  get reconcileFlagKey(): string {
    return this.#config.reconcileFlagKey
  }

  get vaultUserKvFlagKey(): string {
    return this.#config.vaultUserKvFlagKey
  }

  get vaultEnv(): string {
    return (this.#env.XWORKMATE_VAULT_ENV ?? this.#config.vaultEnv).trim().toLowerCase()
  }

  getKnownSecrets(callOptions: EnvSyncCallOptions = {}): readonly string[] {
    const account = callOptions.accountOverride ?? this.#deps.accountService ?? resolveAccountService(this.ctx)
    return account?.getKnownSecretsForRedaction?.() ?? []
  }

  redactMessage(message: string, extraSecrets: readonly string[] = []): string {
    return redactSecrets(message, [...this.getKnownSecrets(), ...extraSecrets])
  }

  async #evaluateFlag(
    envVarName: string,
    flagKey: string,
    defaultVal: boolean,
  ): Promise<boolean> {
    const envRaw = (this.#env[envVarName] ?? '').trim().toLowerCase()
    if (envRaw === 'true' || envRaw === '1') return true
    if (envRaw === 'false' || envRaw === '0') return false

    const flagsSvc = resolveFeatureFlagsService(this.ctx)
    if (flagsSvc && typeof flagsSvc.evaluateBoolean === 'function') {
      try {
        // Check configured key (underscore) and hyphenated Guance key fallback.
        const val = await flagsSvc.evaluateBoolean(flagKey, defaultVal)
        if (val) return true
        const hyphenKey = flagKey.replace(/_/g, '-')
        if (hyphenKey !== flagKey) {
          return await flagsSvc.evaluateBoolean(hyphenKey, defaultVal)
        }
        return val
      } catch {
        return defaultVal
      }
    }

    return defaultVal
  }

  async isEnabled(): Promise<boolean> {
    return this.#evaluateFlag(
      'XWORKMATE_ENV_SYNC_ENABLED',
      this.#config.featureFlagKey,
      this.#config.enabled === true,
    )
  }

  async isReconcileEnabled(): Promise<boolean> {
    return this.#evaluateFlag(
      'XWORKMATE_ENV_RECONCILE_ENABLED',
      this.#config.reconcileFlagKey,
      this.#config.reconcileEnabled === true,
    )
  }

  async isVaultUserKvEnabled(): Promise<boolean> {
    return this.#evaluateFlag(
      'XWORKMATE_VAULT_USER_KV_ENABLED',
      this.#config.vaultUserKvFlagKey,
      this.#config.vaultUserKvEnabled === true,
    )
  }

  async isPqcArchiveV2Enabled(): Promise<boolean> {
    return this.#evaluateFlag(
      'XWORKMATE_PQC_ARCHIVE_V2',
      this.#config.pqcArchiveV2FlagKey,
      this.#config.pqcArchiveV2Enabled === true,
    )
  }

  async isStorageQuotaEnforceEnabled(): Promise<boolean> {
    return this.#evaluateFlag(
      'XWORKMATE_STORAGE_QUOTA_ENFORCE',
      this.#config.storageQuotaEnforceFlagKey,
      this.#config.storageQuotaEnforceEnabled === true,
    )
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

  async assertReconcileEnabled(): Promise<void> {
    if (!(await this.isReconcileEnabled())) {
      throw new EnvSyncError({
        statusCode: 403,
        errorCode: 'reconcile_disabled',
        message: `Env reconciliation is disabled by feature flag "${this.#config.reconcileFlagKey}"`,
      })
    }
  }

  async assertVaultUserKvEnabled(): Promise<void> {
    if (!(await this.isVaultUserKvEnabled())) {
      throw new EnvSyncError({
        statusCode: 403,
        errorCode: 'vault_user_kv_disabled',
        message: `Per-account Vault KV is disabled by feature flag "${this.#config.vaultUserKvFlagKey}"`,
      })
    }
  }

  #createVaultClient(callOptions: EnvSyncCallOptions = {}): EnvSyncVaultClient {
    const account = this.#requireConnectedAccount(callOptions)
    const status = account.getCloudSyncStatus()
    const tenantCtx = account.getTenantSessionContext()
    const env = assertValidVaultEnv(this.vaultEnv)
    const tenantId = (status.tenantId ?? tenantCtx.tenantId ?? '').trim()
    const accountId = (tenantCtx.userId ?? '').trim()
    if (!tenantId || !accountId) {
      throw new EnvSyncError({
        statusCode: 403,
        errorCode: 'invalid_vault_scope',
        message: 'Authenticated tenantId and accountId are required for Vault KV access',
      })
    }
    return new EnvSyncVaultClient(account, { env, tenantId, accountId })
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
    const platform = normalizePlatform(edition === 'cloud-web' ? 'linux' : process.platform)
    const enabled = await this.isEnabled()
    const reconcileEnabled = await this.isReconcileEnabled()
    const vaultUserKvEnabled = await this.isVaultUserKvEnabled()
    const pqcArchiveV2Enabled = await this.isPqcArchiveV2Enabled()
    const storageQuotaEnforceEnabled = await this.isStorageQuotaEnforceEnabled()
    const account = callOptions.accountOverride ?? this.#deps.accountService ?? resolveAccountService(this.ctx)
    const syncStatus = account?.getCloudSyncStatus()
    const tenantCtx = account?.getTenantSessionContext()

    return {
      edition,
      platform,
      enabled,
      featureFlagKey: this.#config.featureFlagKey,
      reconcileEnabled,
      reconcileFlagKey: this.#config.reconcileFlagKey,
      vaultUserKvEnabled,
      vaultUserKvFlagKey: this.#config.vaultUserKvFlagKey,
      pqcArchiveV2Enabled,
      pqcArchiveV2FlagKey: this.#config.pqcArchiveV2FlagKey,
      storageQuotaEnforceEnabled,
      storageQuotaEnforceFlagKey: this.#config.storageQuotaEnforceFlagKey,
      vaultEnv: this.vaultEnv,
      adr03ZeroSudo: edition === 'cloud-web' || platform === 'linux',
      connected: Boolean(syncStatus?.enabled),
      tenantId: syncStatus?.tenantId ?? tenantCtx?.tenantId ?? null,
      accountId: tenantCtx?.userId ?? null,
      bridgeEndpointHost: syncStatus?.bridgeEndpointHost ?? null,
      miseDir: this.#lastMiseDir,
      lastScanAt: this.#lastScanAt,
      lastPushAt: this.#lastPushAt,
      lastSnapshotId: this.#lastSnapshotId,
      lastApplyAt: this.#lastApplyAt,
      lastLkgSnapshotId: this.#lastLkgSnapshotId,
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

  async getDesiredProfile(callOptions: EnvSyncCallOptions = {}): Promise<DesiredEnvGetResponse> {
    await this.assertEnabled()
    const account = this.#requireConnectedAccount(callOptions)
    const secrets = this.getKnownSecrets(callOptions)
    try {
      return await account.invokeCloudSync<DesiredEnvGetResponse>('xworkmate.env.desired.get', {})
    } catch (error) {
      throw normalizeBridgeError(error, secrets)
    }
  }

  async upsertDesiredProfile(
    input: DesiredEnvUpsertRequest,
    callOptions: EnvSyncCallOptions = {},
  ): Promise<DesiredEnvUpsertResponse> {
    await this.assertEnabled()
    const account = this.#requireConnectedAccount(callOptions)
    const secrets = this.getKnownSecrets(callOptions)
    assertZeroSecretsInDesiredProfile(input.desired, secrets)

    const params: Record<string, unknown> = {
      desired: {
        schemaVersion: 1,
        tools: input.desired.tools ?? [],
        skills: input.desired.skills ?? [],
        plugins: input.desired.plugins ?? [],
        secretRefs: input.desired.secretRefs ?? [],
      },
      ...(typeof input.expectedRevision === 'number' ? { expectedRevision: input.expectedRevision } : {}),
      ...(input.deviceId?.trim() || this.#config.deviceId?.trim()
        ? { deviceId: (input.deviceId ?? this.#config.deviceId)!.trim() }
        : {}),
    }

    try {
      return await account.invokeCloudSync<DesiredEnvUpsertResponse>('xworkmate.env.desired.upsert', params)
    } catch (error) {
      throw normalizeBridgeError(error, secrets)
    }
  }

  async getReconcilePlan(
    input: EnvReconcilePlanRequest = {},
    callOptions: EnvSyncCallOptions = {},
  ): Promise<EnvReconcilePlanResponse> {
    await this.assertEnabled()
    const account = this.#requireConnectedAccount(callOptions)
    const secrets = this.getKnownSecrets(callOptions)
    const edition = resolveRuntimeEdition(this.#env)
    const targetEdition: RuntimeEdition = input.targetEdition ?? edition
    const platform = input.platform ?? normalizePlatform(targetEdition === 'cloud-web' ? 'linux' : process.platform)

    try {
      const response = await account.invokeCloudSync<EnvReconcilePlanResponse>('xworkmate.env.reconcile.plan', {
        targetEdition,
        platform,
      })
      if (response.plan?.miseRoot) {
        this.#lastMiseDir = response.plan.miseRoot
      }
      return response
    } catch (error) {
      throw normalizeBridgeError(error, secrets)
    }
  }

  async applyReconcile(
    input: EnvReconcileApplyRequest,
    callOptions: EnvSyncCallOptions = {},
  ): Promise<EnvReconcileApplyResult> {
    await this.assertEnabled()
    await this.assertReconcileEnabled()
    if (input.confirmed !== true) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'confirmation_required',
        message: 'Explicit confirmation (confirmed: true) is required before applying environment reconciliation',
      })
    }

    const account = this.#requireConnectedAccount(callOptions)
    const secrets = this.getKnownSecrets(callOptions)
    const tenantCtx = account.getTenantSessionContext()
    const syncStatus = account.getCloudSyncStatus()
    const edition = resolveRuntimeEdition(this.#env)
    const targetEdition: RuntimeEdition = input.targetEdition ?? edition
    const platform = input.platform ?? normalizePlatform(targetEdition === 'cloud-web' ? 'linux' : process.platform)
    const nowIso = (this.#deps.now ?? (() => new Date()))().toISOString()

    // Fetch authoritative dry-run plan before taking snapshot or executing reconciler.
    const planRes = await this.getReconcilePlan({ targetEdition, platform }, callOptions)
    const plan = planRes.plan

    // Enforce ADR-03 zero-sudo user-scoped miseRoot on Linux / Cloud-Web before execution.
    const miseRootOverride = plan.miseRoot ?? this.#config.miseRoot ?? null
    if (platform === 'linux' || targetEdition === 'cloud-web') {
      resolveUserScopedMiseRoot({
        tenantId: syncStatus.tenantId ?? tenantCtx.tenantId,
        accountId: tenantCtx.userId,
        override: miseRootOverride,
      })
    }

    // Take pre-apply LKG snapshot metadata record (zero secrets).
    let lkgSnapshot: EnvReconcileLkgSnapshot | null = null
    if (typeof this.#deps.takeLkgSnapshot === 'function') {
      lkgSnapshot = await this.#deps.takeLkgSnapshot({
        reason: 'pre-env-reconcile',
        edition: targetEdition,
        tenantId: syncStatus.tenantId ?? tenantCtx.tenantId ?? null,
        accountId: tenantCtx.userId ?? null,
      })
    } else {
      const preScan = await this.scanLocal({ callOptions })
      lkgSnapshot = {
        snapshotId: `lkg-env-${nowIso.replace(/[^0-9]/g, '').slice(0, 14)}`,
        createdAt: preScan.reportedAt,
        reason: 'pre-env-reconcile',
        source: 'inventory-metadata',
      }
    }
    if (lkgSnapshot) {
      this.#lastLkgSnapshotId = lkgSnapshot.snapshotId
    }

    const toolIds = [
      ...plan.missingTools.map((t) => t.id),
      ...plan.versionMismatches.map((m) => m.id),
    ]
    const skillIds = plan.missingSkills.map((s) => s.id)
    const pluginIds = plan.missingPlugins.map((p) => p.id)

    const invocation = buildAllowlistedReconcileInvocation({
      platform,
      edition: targetEdition,
      dryRun: false,
      tenantId: syncStatus.tenantId ?? tenantCtx.tenantId,
      accountId: tenantCtx.userId,
      miseRootOverride,
      playbooksRepoUrl: this.#config.playbooksRepoUrl,
      windowsScriptPath: this.#config.windowsReconcileScriptPath,
      toolIds,
      skillIds,
      pluginIds,
    })

    const spawnFn = this.#deps.spawnReconcileFn ?? defaultReconcileSpawnFn
    const timeoutMs =
      typeof this.#deps.reconcileTimeoutMs === 'number' && this.#deps.reconcileTimeoutMs > 0
        ? this.#deps.reconcileTimeoutMs
        : DEFAULT_RECONCILE_TIMEOUT_MS

    // Zero-disk runtime Vault KV injection strictly into child-process env map (never argv, never disk).
    let injectedEnv: Record<string, string> = {}
    let injectedSecrets: readonly string[] = []
    if (plan.missingSecretRefs.length > 0 && (await this.isVaultUserKvEnabled())) {
      const vaultClient = this.#createVaultClient(callOptions)
      const resolved = await vaultClient.resolveRefsIntoMemory(plan.missingSecretRefs)
      injectedEnv = resolved.envMap
      injectedSecrets = resolved.secretValues
    }
    const allRedactionSecrets = [...secrets, ...injectedSecrets]

    let execResult: { readonly exitCode: number; readonly stdout: string; readonly stderr: string }
    try {
      execResult = await spawnFn({
        bin: invocation.bin,
        args: invocation.args,
        env: {
          ...invocation.env,
          ...injectedEnv,
        },
        timeoutMs,
      })
    } catch (error) {
      throw normalizeBridgeError(error, allRedactionSecrets)
    } finally {
      // Clear in-memory reference map promptly after child exit.
      for (const key of Object.keys(injectedEnv)) {
        delete injectedEnv[key]
      }
    }

    const stdoutSummary = summarizeReconcileOutput(execResult.stdout, allRedactionSecrets)
    const stderrSummary = summarizeReconcileOutput(execResult.stderr, allRedactionSecrets)

    // Re-scan + snapshot.push + diff loop to verify convergence.
    let postPushSnapshotId: string | null = null
    let postDiff: EnvDiffResponse['diff'] | null = null
    let converged = false

    if (execResult.exitCode === 0) {
      try {
        const pushed = await this.pushSnapshot({}, callOptions)
        postPushSnapshotId = pushed.snapshotId
        const diffRes = await this.getDiff(callOptions)
        postDiff = diffRes.diff
        converged = Boolean(diffRes.diff.inSync)
      } catch (error) {
        throw normalizeBridgeError(error, secrets)
      }
    }

    this.#lastApplyAt = nowIso
    if (invocation.miseRoot) {
      this.#lastMiseDir = invocation.miseRoot
    }

    return {
      ok: execResult.exitCode === 0,
      platform: invocation.platform,
      edition: invocation.edition,
      sudoRequired: false,
      ...(invocation.miseRoot ? { miseRoot: invocation.miseRoot } : {}),
      command: invocation.displayCommand,
      exitCode: execResult.exitCode,
      stdoutSummary,
      stderrSummary,
      lkgSnapshot,
      postPushSnapshotId,
      converged,
      diff: postDiff,
      appliedAt: nowIso,
    }
  }

  async exchangeVaultToken(
    ttlSeconds?: number,
    callOptions: EnvSyncCallOptions = {},
  ): Promise<VaultTokenExchangeResponse> {
    await this.assertVaultUserKvEnabled()
    return this.#createVaultClient(callOptions).exchangeScopedToken(ttlSeconds)
  }

  async listVaultKeys(
    category: string,
    callOptions: EnvSyncCallOptions = {},
  ): Promise<VaultSecretListResponse> {
    await this.assertVaultUserKvEnabled()
    return this.#createVaultClient(callOptions).listKeys(category)
  }

  async putVaultSecret(
    input: VaultSecretPutRequest,
    callOptions: EnvSyncCallOptions = {},
  ): Promise<VaultSecretPutResponse> {
    await this.assertVaultUserKvEnabled()
    return this.#createVaultClient(callOptions).putSecret(input)
  }

  async deleteVaultSecret(
    input: VaultSecretDeleteRequest,
    callOptions: EnvSyncCallOptions = {},
  ): Promise<VaultSecretDeleteResponse> {
    await this.assertVaultUserKvEnabled()
    return this.#createVaultClient(callOptions).deleteSecret(input)
  }

  async getQuota(callOptions: EnvSyncCallOptions = {}): Promise<EnvQuotaGetResponse> {
    const account = this.#requireConnectedAccount(callOptions)
    const secrets = this.getKnownSecrets(callOptions)
    try {
      const raw = await account.invokeCloudSync<Record<string, unknown>>('xworkmate.env.quota.get', {})
      const nested = raw.quota && typeof raw.quota === 'object' && !Array.isArray(raw.quota)
        ? (raw.quota as Record<string, unknown>)
        : raw
      const hotObj = nested.hot && typeof nested.hot === 'object' && !Array.isArray(nested.hot)
        ? (nested.hot as Record<string, unknown>)
        : {}
      const archiveObj = nested.archive && typeof nested.archive === 'object' && !Array.isArray(nested.archive)
        ? (nested.archive as Record<string, unknown>)
        : {}
      const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
      const hotUsedBytes = num(hotObj.usedBytes ?? nested.hotUsedBytes ?? nested.usedBytes)
      const hotLimitBytes = num(hotObj.limitBytes ?? nested.hotLimitBytes ?? nested.limitBytes)
      const archiveUsedBytes = num(archiveObj.usedBytes ?? nested.archiveUsedBytes)
      const archiveLimitBytes = num(archiveObj.limitBytes ?? nested.archiveLimitBytes)
      const retentionDays = num(nested.retentionDays, 7)
      const prunableItems = Array.isArray(nested.prunableItems)
        ? nested.prunableItems
            .map((x) => {
              if (typeof x === 'string') return x
              if (x && typeof x === 'object' && typeof (x as { path?: unknown }).path === 'string') {
                return (x as { path: string }).path
              }
              return ''
            })
            .filter(Boolean)
        : undefined
      return {
        ok: raw.ok !== false,
        tenantId: typeof raw.tenantId === 'string' ? raw.tenantId : (account.getCloudSyncStatus().tenantId ?? ''),
        accountId: typeof raw.accountId === 'string' ? raw.accountId : (account.getTenantSessionContext().userId ?? ''),
        quota: {
          tier: typeof nested.tier === 'string' && nested.tier.trim() ? nested.tier.trim() : 'free',
          hotUsedBytes,
          hotLimitBytes,
          archiveUsedBytes,
          archiveLimitBytes,
          retentionDays,
          enforce: nested.enforce === true,
          ...(typeof nested.byosEnabled === 'boolean' ? { byosEnabled: nested.byosEnabled } : {}),
          ...(prunableItems ? { prunableItems } : {}),
        },
      }
    } catch (error) {
      throw normalizeBridgeError(error, secrets)
    }
  }

  getLastInventory(): EnvInventoryV1 | null {
    return this.#lastInventory
  }
}
