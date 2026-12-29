import { homedir } from 'node:os'
import type { EnvInventoryV1 } from './types.js'

const WINDOWS_ABS_USER_PATH_RE = /^[a-z]:[\\/]+users[\\/]+[^\\/]+/i
const WINDOWS_DRIVE_PATH_RE = /^[a-z]:[\\/]/i
const UNIX_USER_HOME_RE = /^\/(?:Users|home)\/[^/]+/
const UNNORMALIZED_PATH_ANY_RE = /(?:^\/(?:Users|home)\/|[a-z]:[\\/]+users[\\/]+|^[a-z]:[\\/])/i
const CREDENTIALED_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i
const CREDENTIALED_SCHEME_ANY_RE = /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i
const DOTENV_SECRET_ASSIGN_RE =
  /(?:^|[\s;])(?:[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]*|DATABASE_URL|PGPASSWORD)\s*=\s*\S+/im
const COMMON_SECRET_TOKEN_RE =
  /(?:\bghp_[A-Za-z0-9]{20,}|\bgho_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bsk-[A-Za-z0-9_-]{20,}|\bxox[baprs]-[A-Za-z0-9-]{10,}|\bAIza[0-9A-Za-z_-]{20,}|\bAKIA[0-9A-Z]{16}|\bBearer\s+[A-Za-z0-9._-]{16,})/i
const VALID_SECRET_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/
const VALID_SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/
const CANONICAL_VAULT_PREFIX = 'vault://kv/'

const FORBIDDEN_FIELD_NAMES = new Set([
  'value',
  'secret',
  'secretvalue',
  'token',
  'accesstoken',
  'refreshtoken',
  'apikey',
  'password',
  'passwd',
  'privatekey',
  'envcontent',
  'envfile',
  'envvalues',
  'envvars',
  'dotenv',
  'rawenv',
  '.env',
  'shellhistory',
  'fullpath',
  'rawpath',
  'credential',
  'credentials',
  'authorization',
])

const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'key',
  'apikey',
  'secret',
  'password',
  'sig',
  'auth',
])

export class EnvSyncError extends Error {
  readonly statusCode: number
  readonly errorCode: string
  readonly details?: Readonly<Record<string, unknown>>

  constructor(params: {
    readonly statusCode: number
    readonly errorCode: string
    readonly message: string
    readonly details?: Readonly<Record<string, unknown>>
  }) {
    super(params.message)
    this.name = 'EnvSyncError'
    this.statusCode = params.statusCode
    this.errorCode = params.errorCode
    this.details = params.details
  }
}

export function redactSecrets(message: string, knownSecrets: readonly string[] = []): string {
  let out = message
  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  out = out.replace(CREDENTIALED_SCHEME_ANY_RE, (match) => {
    const schemeEnd = match.indexOf('://')
    return schemeEnd >= 0 ? `${match.slice(0, schemeEnd)}://[REDACTED]@` : '[REDACTED]@'
  })
  out = out.replace(COMMON_SECRET_TOKEN_RE, '[REDACTED]')
  return out
}

export function isUnnormalizedAbsolutePath(rawPath: string): boolean {
  const trimmed = rawPath.trim()
  if (!trimmed) return false
  if (trimmed.startsWith(CANONICAL_VAULT_PREFIX)) return false
  if (UNNORMALIZED_PATH_ANY_RE.test(trimmed)) return true
  if (trimmed.startsWith('/Users/') || trimmed.startsWith('/home/')) return true
  if (WINDOWS_DRIVE_PATH_RE.test(trimmed)) return true
  return false
}

/**
 * Normalizes a local filesystem path to a portable logical path (`~/...`).
 * Strips `/Users/<name>/`, `/home/<name>/`, `C:\Users\<name>\`, and rejects
 * null bytes, `..` traversal, or remaining unnormalized absolute user paths.
 */
export function normalizeLogicalPath(
  rawPath: string,
  userHome: string = homedir(),
): string {
  const input = rawPath.trim()
  if (!input || input.includes('\0')) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'unnormalized_path',
      message: 'Workspace or skill path must be a non-empty string without null bytes',
    })
  }

  let normalized = input.replace(/\\/g, '/')
  const cleanHome = userHome.replace(/\\/g, '/').replace(/\/+$/, '')

  if (cleanHome && (normalized === cleanHome || normalized.startsWith(`${cleanHome}/`))) {
    const suffix = normalized.slice(cleanHome.length).replace(/^\/+/, '')
    normalized = suffix ? `~/${suffix}` : '~'
  } else if (UNIX_USER_HOME_RE.test(normalized)) {
    const suffix = normalized.replace(UNIX_USER_HOME_RE, '').replace(/^\/+/, '')
    normalized = suffix ? `~/${suffix}` : '~'
  } else if (WINDOWS_ABS_USER_PATH_RE.test(normalized)) {
    const suffix = normalized.replace(WINDOWS_ABS_USER_PATH_RE, '').replace(/^\/+/, '')
    normalized = suffix ? `~/${suffix}` : '~'
  }

  normalized = normalized.replace(/\/+/g, '/').replace(/\/+$/, '') || '~'

  if (normalized.split('/').some((seg) => seg === '..')) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'unnormalized_path',
      message: 'Logical path must not contain ".." traversal segments',
    })
  }

  if (isUnnormalizedAbsolutePath(normalized)) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'unnormalized_path',
      message: 'Unnormalized absolute user path is not allowed in EnvInventoryV1',
    })
  }

  return normalized
}

/**
 * Strips `user:token@` / `user@` credentials and sensitive query parameters from Git remotes.
 * Preserves clean `https://host/org/repo.git` and SCP `git@host:org/repo.git` remotes.
 */
export function sanitizeGitRemote(rawRemote: string | undefined): string | undefined {
  if (typeof rawRemote !== 'string') return undefined
  const trimmed = rawRemote.trim()
  if (!trimmed) return undefined

  // Standard SCP-style SSH remote (e.g. git@github.com:org/repo.git) has no password or scheme.
  const scpMatch = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+):([^\s?#]+)$/.exec(trimmed)
  if (scpMatch && !trimmed.includes('://')) {
    if (scpMatch[1]!.includes(':')) {
      return undefined
    }
    return `${scpMatch[1]}@${scpMatch[2]}:${scpMatch[3]}`
  }

  // Scheme URLs: strip username/password and sensitive query params.
  if (trimmed.includes('://')) {
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      return undefined
    }
    const protocol = parsed.protocol.toLowerCase()
    if (protocol !== 'https:' && protocol !== 'http:' && protocol !== 'ssh:' && protocol !== 'git:') {
      return undefined
    }
    if (protocol === 'http:' || protocol === 'https:') {
      parsed.username = ''
      parsed.password = ''
    } else if (parsed.password) {
      // Strip password from ssh://user:pass@host/... while keeping non-secret ssh username.
      parsed.password = ''
    }
    parsed.hash = ''
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key)
      }
    }
    return parsed.toString().replace(/\/+$/, '')
  }

  return undefined
}

export function isCredentialedGitRemote(rawRemote: string): boolean {
  const trimmed = rawRemote.trim()
  if (!trimmed) return false
  if (CREDENTIALED_SCHEME_RE.test(trimmed)) return true
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.password) return true
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.username) {
        return true
      }
      for (const key of parsed.searchParams.keys()) {
        if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) return true
      }
    } catch {
      return true
    }
  }
  return false
}

export function buildVaultSecretPath(params: {
  readonly vaultEnv: string
  readonly tenantId: string
  readonly accountId: string
  readonly key: string
}): string {
  const env = params.vaultEnv.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'prod'
  const tenant = params.tenantId.trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'default'
  const account = params.accountId.trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'default'
  const key = params.key.trim()
  return `${CANONICAL_VAULT_PREFIX}${env}/users/${tenant}/${account}/${key}`
}

function assertNoForbiddenValue(value: unknown, path: string, knownSecrets: readonly string[]): void {
  if (typeof value === 'string') {
    for (const secret of knownSecrets) {
      if (secret && secret.length >= 6 && value.includes(secret)) {
        throw new EnvSyncError({
          statusCode: 400,
          errorCode: 'forbidden_secret_field',
          message: `Known secret value detected in EnvInventoryV1 at ${path}`,
        })
      }
    }
    if (DOTENV_SECRET_ASSIGN_RE.test(value) || COMMON_SECRET_TOKEN_RE.test(value)) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'forbidden_secret_field',
        message: `Secret or .env assignment pattern detected in EnvInventoryV1 at ${path}`,
      })
    }
    return
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenValue(item, `${path}[${index}]`, knownSecrets))
    return
  }

  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9.]/g, '')
      if (FORBIDDEN_FIELD_NAMES.has(normalizedKey)) {
        throw new EnvSyncError({
          statusCode: 400,
          errorCode: 'forbidden_secret_field',
          message: `Forbidden secret/env field "${key}" rejected at ${path}`,
        })
      }
      assertNoForbiddenValue(nested, `${path}.${key}`, knownSecrets)
    }
  }
}

/**
 * Strict fail-closed validator run before emitting or pushing any EnvInventoryV1 payload.
 * Guarantees zero secrets, zero forbidden fields, zero credentialed Git remotes,
 * and zero unnormalized absolute user paths (`/Users/`, `/home/`, `C:\Users\`).
 */
export function assertZeroSecretsInInventory(
  inventory: EnvInventoryV1,
  knownSecrets: readonly string[] = [],
): EnvInventoryV1 {
  assertNoForbiddenValue(inventory, 'inventory', knownSecrets)

  if (inventory.schemaVersion !== 1) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_inventory',
      message: 'EnvInventoryV1 schemaVersion must be 1',
    })
  }
  if (inventory.edition !== 'desktop' && inventory.edition !== 'cloud-web') {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_inventory',
      message: 'EnvInventoryV1 edition must be "desktop" or "cloud-web"',
    })
  }

  for (const skill of inventory.skills) {
    if (skill.logicalPath && isUnnormalizedAbsolutePath(skill.logicalPath)) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'unnormalized_path',
        message: `Unnormalized skill path rejected for "${skill.id}"`,
      })
    }
    if (skill.sha256 && !VALID_SHA256_HEX_RE.test(skill.sha256)) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'invalid_inventory',
        message: `Invalid sha256 digest for skill "${skill.id}"`,
      })
    }
  }

  for (const ws of inventory.workspaces) {
    if (isUnnormalizedAbsolutePath(ws.logicalPath)) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'unnormalized_path',
        message: `Unnormalized workspace path rejected for "${ws.id}"`,
      })
    }
    if (ws.gitRemote && isCredentialedGitRemote(ws.gitRemote)) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'credentialed_git_remote',
        message: `Credentialed git remote rejected for workspace "${ws.id}"`,
      })
    }
  }

  for (const ref of inventory.secretRefs) {
    if (!VALID_SECRET_KEY_RE.test(ref.key)) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'invalid_inventory',
        message: `Invalid secret reference key "${ref.key}"`,
      })
    }
    if (typeof ref.configured !== 'boolean') {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'invalid_inventory',
        message: `Secret reference "${ref.key}" configured flag must be boolean`,
      })
    }
    if (ref.vaultPath && !ref.vaultPath.startsWith(CANONICAL_VAULT_PREFIX)) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'unnormalized_path',
        message: `Secret reference "${ref.key}" vaultPath must start with "${CANONICAL_VAULT_PREFIX}"`,
      })
    }
  }

  return inventory
}
