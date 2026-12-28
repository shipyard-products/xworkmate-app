import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { applyProfileBackupRoutes } from './routes.js'
import {
  CloudSyncDisconnectedError,
  SnapshotChecksumError,
  SvcPlusCloudSyncProvider,
  type SvcPlusCloudSyncAccountLike,
} from './svcplus-cloud-provider.js'
import {
  SnapshotManager,
  StagingValidationError,
  compareVersions,
  computeSnapshotChecksum,
  verifySnapshotChecksum,
  type ApplyImportOptions,
  type CreateSnapshotInput,
  type PreviewImportOptions,
  type SnapshotManagerOptions,
  type ValidateStagingOptions,
} from './snapshot-manager.js'
import type {
  ApplyImportResult,
  CloudSyncEdition,
  CloudSyncProvider,
  CloudSyncProviderId,
  CloudSyncProviderStatus,
  ImportDiffReport,
  ProfileBackupStatus,
  RollbackResult,
  SnapshotIndex,
  SnapshotSummary,
  StagingValidationReport,
  XWorkmateProfileSnapshotV1,
} from './types.js'

export {
  FORBIDDEN_SECRET_KEY_NAMES,
  REDACTED_VALUE,
  SnapshotSecretGateError,
  assertNoSecretsInSnapshot,
  containsHighEntropySecret,
  isForbiddenSecretKey,
  isForbiddenSnapshotPath,
  redactSecretsInText,
  redactSnapshot,
  redactSnapshotFiles,
  redactValue,
} from './redaction.js'
export { applyProfileBackupRoutes, type ProfileBackupRouteOptions } from './routes.js'
export {
  CloudSyncDisconnectedError,
  SnapshotChecksumError,
  SvcPlusCloudSyncProvider,
  type SvcPlusCloudSyncAccountLike,
} from './svcplus-cloud-provider.js'
export {
  SnapshotManager,
  StagingValidationError,
  compareVersions,
  computeSnapshotChecksum,
  verifySnapshotChecksum,
  type ApplyImportOptions,
  type CreateSnapshotInput,
  type PreviewImportOptions,
  type SnapshotManagerOptions,
  type ValidateStagingOptions,
} from './snapshot-manager.js'
export { createZipArchive, crc32, readZipArchive, type ZipArchiveEntry, type ZipArchiveEntryInput } from './zip.js'
export * from './types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    profileBackup: ProfileBackupService
  }

  interface Events {
    'profile-backup/snapshot-created'(summary: SnapshotSummary): void
    'profile-backup/rolled-back'(result: RollbackResult): void
    'profile-backup/imported'(result: ApplyImportResult): void
  }
}

export interface ProfileBackupConfig {
  readonly edition: CloudSyncEdition
  readonly maxAutoSnapshots: number
  readonly dshHome?: string
  readonly profileName?: string
}

export const Config = z.object({
  edition: z.union([z.const('global'), z.const('cn')]).default('global'),
  maxAutoSnapshots: z.number().default(10),
  dshHome: z.string(),
  profileName: z.string(),
})

export interface ProfileBackupServiceDeps {
  readonly manager?: SnapshotManager
  readonly providers?: readonly CloudSyncProvider[]
  readonly fetchFn?: typeof fetch
}

export const name = '@ai-workspace-lab/dsh-profile-backup-rollback-and-cloud-sync'
export const inject: string[] = []

function onServiceAvailable(
  ctx: Context,
  serviceName: string,
  callback: (serviceCtx: Context) => () => void,
): void {
  const injectFn = (ctx as unknown as {
    inject?: (deps: string[], cb: (c: Context) => void) => void
  }).inject
  if (typeof injectFn === 'function') {
    injectFn.call(ctx, [serviceName], (serviceCtx: Context) => {
      const dispose = callback(serviceCtx)
      serviceCtx.effect(() => dispose, `dsh-profile-backup-sync: ${serviceName}`)
    })
  }
}

export function createDefaultCloudSyncProviders(): CloudSyncProvider[] {
  return [
    {
      id: 'apple',
      label: 'Apple iCloud Drive',
      supportedEditions: ['global'],
      async getStatus() {
        return {
          id: 'apple',
          label: 'Apple iCloud Drive',
          edition: 'global',
          available: false,
          connected: false,
          phase: 'planned',
          note: 'Planned roadmap provider — use accounts.svc.plus Cloud Sync',
        }
      },
    },
    {
      id: 'google',
      label: 'Google Drive AppData',
      supportedEditions: ['global'],
      async getStatus() {
        return {
          id: 'google',
          label: 'Google Drive AppData',
          edition: 'global',
          available: false,
          connected: false,
          phase: 'planned',
          note: 'Planned roadmap provider — use accounts.svc.plus Cloud Sync',
        }
      },
    },
    {
      id: 'microsoft',
      label: 'Microsoft OneDrive AppRoot',
      supportedEditions: ['global'],
      async getStatus() {
        return {
          id: 'microsoft',
          label: 'Microsoft OneDrive AppRoot',
          edition: 'global',
          available: false,
          connected: false,
          phase: 'planned',
          note: 'Planned roadmap provider — use accounts.svc.plus Cloud Sync',
        }
      },
    },
    {
      id: 'svcplus',
      label: 'accounts.svc.plus Cloud Sync',
      supportedEditions: ['global', 'cn'],
      async getStatus(edition) {
        return {
          id: 'svcplus',
          label: 'accounts.svc.plus Cloud Sync',
          edition: edition === 'cn' ? 'cn' : 'both',
          available: true,
          connected: false,
          phase: 'phase-4',
          note: edition === 'cn'
            ? 'Primary CN edition zero-secret encrypted profile sync contract'
            : 'Sign in via accounts.svc.plus to enable zero-secret profile cloud sync',
        }
      },
    },
  ]
}

interface ProfileBackupServiceInternals {
  readonly manager: SnapshotManager
  readonly providers: Map<CloudSyncProviderId, CloudSyncProvider>
  readonly fetchFn: typeof fetch | undefined
}

// Stored in a module-private WeakMap keyed by the real service instance so
// Cordis service Proxies cannot break private state access.
const kSelf = Symbol('profileBackupSelf')
const serviceInternals = new WeakMap<object, ProfileBackupServiceInternals>()

function getInternals(instance: ProfileBackupService): ProfileBackupServiceInternals {
  const target = (instance as unknown as { [kSelf]?: object })[kSelf] ?? instance
  const state = serviceInternals.get(target)
  if (!state) {
    throw new Error('ProfileBackupService internal state is uninitialized')
  }
  return state
}

export class ProfileBackupService extends Service {
  readonly manager: SnapshotManager

  constructor(
    ctx: Context,
    config: Partial<ProfileBackupConfig> = {},
    deps: ProfileBackupServiceDeps = {},
  ) {
    super(ctx, 'profileBackup')
    Object.defineProperty(this, kSelf, {
      value: this,
      enumerable: false,
      configurable: false,
      writable: false,
    })

    const edition: CloudSyncEdition = config.edition === 'cn' ? 'cn' : 'global'
    const managerOptions: SnapshotManagerOptions = {
      edition,
      maxAutoSnapshots: config.maxAutoSnapshots ?? 10,
      ...(config.dshHome?.trim() ? { dshHome: config.dshHome.trim() } : {}),
      ...(config.profileName?.trim() ? { profileName: config.profileName.trim() } : {}),
    }
    this.manager = deps.manager ?? new SnapshotManager(managerOptions)

    const providersMap = new Map<CloudSyncProviderId, CloudSyncProvider>()
    const providers = deps.providers ?? createDefaultCloudSyncProviders()
    for (const provider of providers) {
      providersMap.set(provider.id, provider)
    }

    serviceInternals.set(this, {
      manager: this.manager,
      providers: providersMap,
      fetchFn: deps.fetchFn,
    })
  }

  registerCloudProvider(provider: CloudSyncProvider): void {
    getInternals(this).providers.set(provider.id, provider)
  }

  getCloudProviders(): readonly CloudSyncProvider[] {
    return Array.from(getInternals(this).providers.values())
  }

  getCloudProvider(id: CloudSyncProviderId): CloudSyncProvider | undefined {
    return getInternals(this).providers.get(id)
  }

  async getCloudProviderStatuses(): Promise<CloudSyncProviderStatus[]> {
    const s = getInternals(this)
    const statuses: CloudSyncProviderStatus[] = []
    for (const provider of s.providers.values()) {
      statuses.push(await provider.getStatus(s.manager.edition))
    }
    return statuses
  }

  async getStatus(): Promise<ProfileBackupStatus> {
    const s = getInternals(this)
    const index = await s.manager.listSnapshots()
    const live = await s.manager.exportPluginsManifest()
    const providers = await this.getCloudProviderStatuses()
    return {
      dshHome: s.manager.dshHome,
      snapshotsDir: s.manager.snapshotsDir,
      profileDir: s.manager.profileDir,
      profileName: s.manager.profileName,
      edition: s.manager.edition,
      maxAutoSnapshots: s.manager.maxAutoSnapshots,
      lkgSnapshotId: index.lkgSnapshotId,
      snapshotCount: index.snapshots.length,
      currentPluginsCount: live.plugins.length,
      providers,
    }
  }

  async listSnapshots(): Promise<SnapshotIndex> {
    return getInternals(this).manager.listSnapshots()
  }

  async getSnapshot(snapshotId: string): Promise<XWorkmateProfileSnapshotV1> {
    return getInternals(this).manager.getSnapshot(snapshotId)
  }

  async createSnapshot(input: CreateSnapshotInput = {}): Promise<SnapshotSummary> {
    const summary = await getInternals(this).manager.createSnapshot(input)
    this.ctx.emit('profile-backup/snapshot-created', summary)
    return summary
  }

  async markLkg(snapshotId: string): Promise<SnapshotIndex> {
    return getInternals(this).manager.markLkg(snapshotId)
  }

  async deleteSnapshot(snapshotId: string): Promise<SnapshotIndex> {
    return getInternals(this).manager.deleteSnapshot(snapshotId)
  }

  async exportPluginsManifest(): Promise<XWorkmateProfileSnapshotV1> {
    return getInternals(this).manager.exportPluginsManifest()
  }

  async exportOfflineArchive(snapshotId?: string): Promise<Buffer> {
    return getInternals(this).manager.exportOfflineArchive(snapshotId)
  }

  parseOfflineArchive(archiveBuffer: Buffer): XWorkmateProfileSnapshotV1 {
    return getInternals(this).manager.parseOfflineArchive(archiveBuffer)
  }

  async previewImport(
    snapshot: XWorkmateProfileSnapshotV1,
    options: PreviewImportOptions,
  ): Promise<ImportDiffReport> {
    return getInternals(this).manager.previewImport(snapshot, options)
  }

  async validateStagingDependencies(
    snapshot: XWorkmateProfileSnapshotV1,
    options: ValidateStagingOptions = {},
  ): Promise<StagingValidationReport> {
    const s = getInternals(this)
    return s.manager.validateStagingDependencies(snapshot, {
      ...(s.fetchFn ? { fetchFn: s.fetchFn } : {}),
      ...options,
    })
  }

  async applyImport(
    snapshot: XWorkmateProfileSnapshotV1,
    options: ApplyImportOptions,
  ): Promise<ApplyImportResult> {
    const s = getInternals(this)
    const result = await s.manager.applyImport(snapshot, {
      ...(s.fetchFn ? { fetchFn: s.fetchFn } : {}),
      ...options,
    })
    this.ctx.emit('profile-backup/imported', result)
    return result
  }

  async rollbackToSnapshot(snapshotId: string): Promise<RollbackResult> {
    const result = await getInternals(this).manager.rollbackToSnapshot(snapshotId)
    this.ctx.emit('profile-backup/rolled-back', result)
    return result
  }
}

function resolveSvcPlusAccountFromContext(targetCtx: Context): SvcPlusCloudSyncAccountLike | undefined {
  let account: SvcPlusCloudSyncAccountLike | undefined
  try {
    account = (targetCtx as unknown as { get?: (key: string) => unknown }).get?.('svcplusAccount') as
      | SvcPlusCloudSyncAccountLike
      | undefined
  } catch {
    return undefined
  }
  if (
    account
    && typeof account.getCloudSyncStatus === 'function'
    && typeof account.invokeCloudSync === 'function'
  ) {
    return account
  }
  return undefined
}

export function apply(ctx: Context, config: Partial<ProfileBackupConfig> = {}): void {
  const service = new ProfileBackupService(ctx, config)

  // Register synchronously when svcplusAccount is already loaded before this plugin
  const existingAccount = resolveSvcPlusAccountFromContext(ctx)
  if (existingAccount) {
    service.registerCloudProvider(new SvcPlusCloudSyncProvider(existingAccount))
  }

  // Also subscribe asynchronously when svcplusAccount loads after this plugin
  onServiceAvailable(ctx, 'svcplusAccount', (accountCtx) => {
    const account = resolveSvcPlusAccountFromContext(accountCtx)
    if (account) {
      service.registerCloudProvider(new SvcPlusCloudSyncProvider(account))
    }
    return () => {
      const defaultSvcPlus = createDefaultCloudSyncProviders().find((p) => p.id === 'svcplus')
      if (defaultSvcPlus) {
        service.registerCloudProvider(defaultSvcPlus)
      }
    }
  })
  onServiceAvailable(ctx, 'webServer', (webCtx) =>
    applyProfileBackupRoutes(webCtx, { service }),
  )
}
