export const DEFAULT_ACCOUNTS_BASE_URL = 'https://accounts.svc.plus'

export type SvcPlusAccountStatus = 'signed-out' | 'mfa-required' | 'signed-in'

export type SvcPlusSyncStatus =
  | 'idle'
  | 'syncing'
  | 'ready'
  | 'missing-bridge-token'
  | 'error'

export interface SvcPlusUserProfile {
  readonly userId: string
  readonly email: string
  readonly name: string
  readonly role: string
  readonly mfaEnabled: boolean
  readonly totpEnabled: boolean
  readonly totpPending: boolean
}

export type XWorkmateRuntimeEdition = 'desktop' | 'cloud-web'

export type XWorkmateTenantRole = 'admin' | 'operator' | 'tenant'

/**
 * Non-sensitive tenant session context shared across DSH plugins on both Desktop
 * and Cloud Web. Never contains raw master keys, PG passwords, R2 root creds,
 * session tokens, or BRIDGE_AUTH_TOKEN.
 */
export interface TenantSessionContext {
  readonly authenticated: boolean
  readonly tenantId: string | null
  readonly userId: string | null
  readonly role: XWorkmateTenantRole
  readonly roles: readonly string[]
  readonly isAdminOrOperator: boolean
  readonly edition: XWorkmateRuntimeEdition
  readonly bridgeServerUrl: string | null
  readonly llmGatewayUrl: string | null
  readonly backupPrefix: string | null
  readonly memoryNamespace: string | null
  readonly mcpAllowlistVersion: string | null
}

export interface SvcPlusSyncedServices {
  readonly bridgeServerUrl: string | null
  readonly aiDesktopUrl: string | null
  readonly mausbotUrl: string | null
}

export interface SvcPlusTokenPresence {
  readonly session: boolean
  readonly bridge: boolean
}

/**
 * Safe public projection exposed to client UI, RPC, and state listeners.
 * Never carries session tokens, MFA tickets, or BRIDGE_AUTH_TOKEN.
 */
export interface SvcPlusAccountPublicState {
  readonly status: SvcPlusAccountStatus
  readonly authMode?: 'desktop-credentials' | 'cloud-sso'
  readonly accountsBaseUrl: string
  readonly user: SvcPlusUserProfile | null
  readonly mfaPending: boolean
  readonly syncStatus: SvcPlusSyncStatus
  readonly services: SvcPlusSyncedServices
  readonly tokenConfigured: SvcPlusTokenPresence
  readonly lastSyncAtMs: number | null
  readonly lastError: string | null
  readonly tenantId?: string | null
}

/** Host-only bridge credential bundle consumed strictly by host services. */
export interface ManagedBridgeAuth {
  readonly bridgeServerUrl: string
  readonly bridgeToken: string
}

export interface SvcPlusLoginInput {
  readonly identifier: string
  readonly password: string
  readonly accountsBaseUrl?: string
}

export interface SvcPlusVerifyMfaInput {
  readonly code: string
  readonly accountsBaseUrl?: string
}

export interface SvcPlusSyncedSessionContext {
  readonly tenantId?: string | null
  readonly userId?: string | null
  readonly role?: string | null
  readonly roles?: readonly string[]
  readonly bridgeServerUrl?: string | null
  readonly llmGatewayUrl?: string | null
  readonly backupPrefix?: string | null
  readonly memoryNamespace?: string | null
  readonly mcpAllowlistVersion?: string | null
}

export interface SvcPlusSyncedProfileResult {
  readonly bridgeServerUrl: string | null
  readonly bridgeToken: string | null
  readonly aiDesktopUrl: string | null
  readonly mausbotUrl: string | null
  readonly sessionContext?: SvcPlusSyncedSessionContext | null
  readonly syncedAtMs: number
}

export type SvcPlusLoginResult =
  | {
      readonly status: 'mfa_required'
      readonly mfaToken: string
      readonly methods: readonly string[]
    }
  | {
      readonly status: 'authenticated'
      readonly token: string
      readonly user: SvcPlusUserProfile
      readonly expiresAtMs: number | null
    }

export interface SvcPlusAuthenticatedResult {
  readonly status: 'authenticated'
  readonly token: string
  readonly user: SvcPlusUserProfile
  readonly expiresAtMs: number | null
}

export interface SvcPlusSessionPayload {
  readonly user: SvcPlusUserProfile
  readonly expiresAtMs: number | null
}

/**
 * Non-sensitive cloud sync capability state projected for host routes, UI, and
 * Cordis activity listeners. Never exposes session or bridge tokens.
 */
export interface CloudSyncCapabilityState {
  readonly enabled: boolean
  readonly edition: XWorkmateRuntimeEdition
  readonly tenantId: string | null
  readonly bridgeEndpointHost: string | null
  readonly lastSyncAtMs: number | null
  readonly lastError: string | null
}

export interface SyncSessionEvent {
  readonly seq: number
  readonly timestampMs?: number
  readonly kind?: string
  readonly payload: Readonly<Record<string, unknown>>
}

export interface SyncSessionEnvelope {
  readonly sessionId: string
  readonly revision: number
  readonly updatedAtMs: number
  readonly title?: string
  readonly events: readonly SyncSessionEvent[]
  readonly truncated?: boolean
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}

export interface SyncSessionSummary {
  readonly sessionId: string
  readonly revision: number
  readonly updatedAtMs: number
  readonly lastSeq: number
  readonly title?: string
}

export interface SyncWorkspaceFileEntry {
  readonly path: string
  readonly sha256: string
  readonly sizeBytes: number
  readonly updatedAtMs?: number
}

export interface SyncWorkspaceManifest {
  readonly workspaceId: string
  readonly revision: number
  readonly updatedAtMs: number
  readonly files: readonly SyncWorkspaceFileEntry[]
}

export interface SyncMemoryEntry {
  readonly id: string
  readonly updatedAtMs: number
  readonly deleted?: boolean
  readonly content?: string
  readonly tags?: readonly string[]
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}

export interface SyncMemoryPayload {
  readonly namespace: string
  readonly revision: number
  readonly updatedAtMs: number
  readonly entries: readonly SyncMemoryEntry[]
}
