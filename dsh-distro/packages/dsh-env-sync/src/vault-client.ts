import { EnvSyncError, redactSecrets } from './sanitizer.js'
import {
  ALLOWED_VAULT_CATEGORIES,
  ALLOWED_VAULT_ENVS,
  MAX_VAULT_TOKEN_TTL_SECONDS,
  type SvcPlusAccountLike,
  type VaultEnv,
  type VaultSecretCategory,
  type VaultSecretDeleteResponse,
  type VaultSecretGetResponse,
  type VaultSecretListResponse,
  type VaultSecretPutResponse,
  type VaultTokenExchangeResponse,
} from './types.js'

const VALID_ENV_SET = new Set<string>(ALLOWED_VAULT_ENVS)
const VALID_CATEGORY_SET = new Set<string>(ALLOWED_VAULT_CATEGORIES)
const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SAFE_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/
const VAULT_URI_RE =
  /^vault:\/\/kv\/([^/]+)\/users\/([^/]+)\/([^/]+)\/([^/#]+)(?:#([^/\s#]+))?$/

export interface ParsedVaultRef {
  readonly env: VaultEnv
  readonly tenantId: string
  readonly accountId: string
  readonly category: VaultSecretCategory
  readonly key?: string
  readonly vaultPath: string
}

export function assertValidVaultEnv(rawEnv: string | undefined): VaultEnv {
  const normalized = (rawEnv ?? '').trim().toLowerCase()
  if (!VALID_ENV_SET.has(normalized)) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'invalid_vault_env',
      message: `Vault environment must be one of ${ALLOWED_VAULT_ENVS.join('|')}; refusing unverified or cross-env access`,
    })
  }
  return normalized as VaultEnv
}

export function assertValidVaultCategory(rawCategory: string | undefined): VaultSecretCategory {
  const normalized = (rawCategory ?? '').trim().toLowerCase()
  if (!VALID_CATEGORY_SET.has(normalized)) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'invalid_vault_category',
      message: `Vault category must be one of ${ALLOWED_VAULT_CATEGORIES.join('|')}`,
    })
  }
  return normalized as VaultSecretCategory
}

export function assertValidVaultSecretKey(rawKey: string | undefined): string {
  const key = (rawKey ?? '').trim()
  if (!key || !SAFE_KEY_RE.test(key) || key.includes('..')) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_vault_key',
      message: 'Vault secret key name contains invalid characters',
    })
  }
  return key
}

export function buildScopedVaultPath(params: {
  readonly env: VaultEnv
  readonly tenantId: string
  readonly accountId: string
  readonly category: VaultSecretCategory
  readonly key?: string
}): string {
  const env = assertValidVaultEnv(params.env)
  const category = assertValidVaultCategory(params.category)
  const tenant = params.tenantId.trim()
  const account = params.accountId.trim()
  if (!SAFE_SEGMENT_RE.test(tenant) || !SAFE_SEGMENT_RE.test(account)) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'invalid_vault_scope',
      message: 'Valid tenantId and accountId are required for scoped Vault paths',
    })
  }
  const base = `vault://kv/${env}/users/${tenant}/${account}/${category}`
  if (!params.key) return base
  const key = assertValidVaultSecretKey(params.key)
  return `${base}#${key}`
}

/**
 * Strictly parses and validates a `vault://kv/<env>/users/<tenantId>/<accountId>/<category>#<KEY>` URI
 * against the active `(env, tenantId, accountId)` scope.
 * Rejects `kv/shared`, path traversal (`..`), cross-env, cross-tenant, cross-account, and invalid categories.
 */
export function parseAndValidateVaultRef(
  rawRef: string,
  scope: {
    readonly env: string
    readonly tenantId: string
    readonly accountId: string
  },
): ParsedVaultRef {
  const trimmed = rawRef.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('..') || trimmed.includes('\\')) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'forbidden_vault_path',
      message: 'Vault reference contains forbidden traversal or control characters',
    })
  }
  if (/vault:\/\/kv\/shared(?:\/|$)/i.test(trimmed)) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'forbidden_vault_path',
      message: 'Access to kv/shared is forbidden by ADR security policy',
    })
  }

  const match = VAULT_URI_RE.exec(trimmed)
  if (!match) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'invalid_vault_path',
      message: 'Vault reference must match vault://kv/<env>/users/<tenantId>/<accountId>/<category>#<KEY>',
    })
  }

  const expectedEnv = assertValidVaultEnv(scope.env)
  const refEnv = assertValidVaultEnv(match[1])
  if (refEnv !== expectedEnv) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'cross_env_forbidden',
      message: `Cross-environment Vault reference forbidden (expected "${expectedEnv}")`,
    })
  }

  const refTenant = match[2]!.trim()
  const refAccount = match[3]!.trim()
  if (!SAFE_SEGMENT_RE.test(refTenant) || !SAFE_SEGMENT_RE.test(refAccount)) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'invalid_vault_scope',
      message: 'Invalid tenantId or accountId segment in Vault reference',
    })
  }
  if (refTenant !== scope.tenantId.trim() || refAccount !== scope.accountId.trim()) {
    throw new EnvSyncError({
      statusCode: 403,
      errorCode: 'cross_account_forbidden',
      message: 'Cross-tenant or cross-account Vault reference is forbidden',
    })
  }

  const category = assertValidVaultCategory(match[4])
  const key = match[5] ? assertValidVaultSecretKey(match[5]) : undefined
  const vaultPath = buildScopedVaultPath({
    env: refEnv,
    tenantId: refTenant,
    accountId: refAccount,
    category,
    key,
  })
  return {
    env: refEnv,
    tenantId: refTenant,
    accountId: refAccount,
    category,
    ...(key ? { key } : {}),
    vaultPath,
  }
}

function normalizeVaultError(error: unknown, knownSecrets: readonly string[]): EnvSyncError {
  if (error instanceof EnvSyncError) return error
  const statusCode =
    typeof (error as { statusCode?: unknown })?.statusCode === 'number'
      ? (error as { statusCode: number }).statusCode
      : 502
  const errorCode =
    typeof (error as { errorCode?: unknown })?.errorCode === 'string'
      ? (error as { errorCode: string }).errorCode
      : 'vault_rpc_failed'
  const rawMessage = error instanceof Error ? error.message : String(error)
  return new EnvSyncError({
    statusCode,
    errorCode,
    message: redactSecrets(rawMessage, knownSecrets),
  })
}

export interface VaultBrokerScope {
  readonly env: string
  readonly tenantId: string
  readonly accountId: string
}

/**
 * Zero-disk in-memory Vault KV broker client over unified `/acp/rpc`.
 * Never persists secret values to disk, state, snapshots, or logs.
 */
export class EnvSyncVaultClient {
  readonly #account: SvcPlusAccountLike
  readonly #scope: VaultBrokerScope

  constructor(account: SvcPlusAccountLike, scope: VaultBrokerScope) {
    this.#account = account
    this.#scope = scope
  }

  #secrets(extra: readonly string[] = []): readonly string[] {
    return [...(this.#account.getKnownSecretsForRedaction?.() ?? []), ...extra]
  }

  #validatedEnv(): VaultEnv {
    return assertValidVaultEnv(this.#scope.env)
  }

  async exchangeScopedToken(ttlSeconds = MAX_VAULT_TOKEN_TTL_SECONDS): Promise<VaultTokenExchangeResponse> {
    const env = this.#validatedEnv()
    const clampedTtl = Math.max(1, Math.min(Math.trunc(ttlSeconds), MAX_VAULT_TOKEN_TTL_SECONDS))
    try {
      const res = await this.#account.invokeCloudSync<VaultTokenExchangeResponse>(
        'xworkmate.vault.token.exchange',
        { env, ttlSeconds: clampedTtl },
      )
      if (typeof res.ttlSeconds === 'number' && res.ttlSeconds > MAX_VAULT_TOKEN_TTL_SECONDS) {
        throw new EnvSyncError({
          statusCode: 502,
          errorCode: 'vault_ttl_exceeded',
          message: `Vault token TTL ${res.ttlSeconds}s exceeds maximum ${MAX_VAULT_TOKEN_TTL_SECONDS}s`,
        })
      }
      return res
    } catch (error) {
      throw normalizeVaultError(error, this.#secrets())
    }
  }

  async listKeys(categoryInput: string): Promise<VaultSecretListResponse> {
    const env = this.#validatedEnv()
    const category = assertValidVaultCategory(categoryInput)
    try {
      const res = await this.#account.invokeCloudSync<VaultSecretListResponse>(
        'xworkmate.vault.secret.list',
        { env, category },
      )
      const keys = Array.isArray(res.keys)
        ? res.keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        : Array.isArray(res.items)
          ? res.items
              .map((item) => item.key)
              .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          : []
      const itemMap = new Map(
        Array.isArray(res.items) ? res.items.map((item) => [item.key, item]) : [],
      )
      return {
        ok: true,
        env,
        category,
        ...(typeof res.vaultPath === 'string' ? { vaultPath: res.vaultPath } : {}),
        keys,
        metadata: keys.map((key) => {
          const item = itemMap.get(key)
          return {
            key,
            category,
            vaultPath:
              typeof item?.vaultPath === 'string' && item.vaultPath.trim()
                ? item.vaultPath
                : buildScopedVaultPath({
                    env,
                    tenantId: this.#scope.tenantId,
                    accountId: this.#scope.accountId,
                    category,
                    key,
                  }),
            configured: item?.configured !== false,
          }
        }),
      }
    } catch (error) {
      throw normalizeVaultError(error, this.#secrets())
    }
  }

  async putSecret(params: {
    readonly category: string
    readonly key: string
    readonly value: string
  }): Promise<VaultSecretPutResponse> {
    const env = this.#validatedEnv()
    const category = assertValidVaultCategory(params.category)
    const key = assertValidVaultSecretKey(params.key)
    const value = typeof params.value === 'string' ? params.value : ''
    if (!value.trim()) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'empty_secret_value',
        message: 'Secret value must be a non-empty string',
      })
    }
    const vaultPath = buildScopedVaultPath({
      env,
      tenantId: this.#scope.tenantId,
      accountId: this.#scope.accountId,
      category,
      key,
    })
    try {
      const res = await this.#account.invokeCloudSync<Partial<VaultSecretPutResponse>>(
        'xworkmate.vault.secret.put',
        { env, category, key, value },
      )
      // NEVER echo the raw secret value back in the response.
      return {
        ok: true,
        vaultPath: typeof res.vaultPath === 'string' && res.vaultPath.trim() ? res.vaultPath : vaultPath,
        category,
        key,
        configured: true,
        ...(typeof res.version === 'number' ? { version: res.version } : {}),
      }
    } catch (error) {
      throw normalizeVaultError(error, this.#secrets([value]))
    }
  }

  async getSecretForMemory(params: {
    readonly category: string
    readonly key: string
  }): Promise<VaultSecretGetResponse> {
    const env = this.#validatedEnv()
    const category = assertValidVaultCategory(params.category)
    const key = assertValidVaultSecretKey(params.key)
    try {
      return await this.#account.invokeCloudSync<VaultSecretGetResponse>(
        'xworkmate.vault.secret.get',
        { env, category, key },
      )
    } catch (error) {
      throw normalizeVaultError(error, this.#secrets())
    }
  }

  async deleteSecret(params: {
    readonly category: string
    readonly key: string
  }): Promise<VaultSecretDeleteResponse> {
    const env = this.#validatedEnv()
    const category = assertValidVaultCategory(params.category)
    const key = assertValidVaultSecretKey(params.key)
    const vaultPath = buildScopedVaultPath({
      env,
      tenantId: this.#scope.tenantId,
      accountId: this.#scope.accountId,
      category,
      key,
    })
    try {
      const res = await this.#account.invokeCloudSync<Partial<VaultSecretDeleteResponse>>(
        'xworkmate.vault.secret.delete',
        { env, category, key },
      )
      return {
        ok: true,
        vaultPath: typeof res.vaultPath === 'string' && res.vaultPath.trim() ? res.vaultPath : vaultPath,
        key,
        deleted: res.deleted !== false,
      }
    } catch (error) {
      throw normalizeVaultError(error, this.#secrets())
    }
  }

  /**
   * Resolves a list of `vault://` references strictly into an in-memory map for child-process `env`.
   * Validates scope before each RPC call; callers MUST redact all returned values from stdout/stderr.
   */
  async resolveRefsIntoMemory(
    refs: ReadonlyArray<{ readonly key: string; readonly vaultPath?: string }>,
  ): Promise<{ readonly envMap: Record<string, string>; readonly secretValues: readonly string[] }> {
    const envMap: Record<string, string> = {}
    const secretValues: string[] = []
    for (const ref of refs) {
      if (!ref.vaultPath) continue
      const parsed = parseAndValidateVaultRef(ref.vaultPath, this.#scope)
      const targetKey = parsed.key ?? assertValidVaultSecretKey(ref.key)
      const secretRes = await this.getSecretForMemory({
        category: parsed.category,
        key: targetKey,
      })
      if (typeof secretRes.value === 'string' && secretRes.value.length > 0) {
        envMap[targetKey] = secretRes.value
        secretValues.push(secretRes.value)
      }
    }
    return { envMap, secretValues }
  }
}
