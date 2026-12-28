import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { LocalFlagOverride } from './types.js'

const FLAG_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/
const MAX_REASON_LENGTH = 500
const MAX_STRING_VALUE_LENGTH = 512

const SECRET_OR_PII_PATTERNS: readonly RegExp[] = [
  /[^\s@]+@[^\s@]+\.[^\s@]+/,
  /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b(?:gf_tok|gf_live|sk-[A-Za-z0-9]|ghp_[A-Za-z0-9]|gho_[A-Za-z0-9]|glpat-[A-Za-z0-9]|xox[baprs]-[A-Za-z0-9]|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\S*/i,
  /\b(?:api[_-]?key|client[_-]?token|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|password|passwd|cookie|session[_-]?id|credential|private[_-]?key|token)\s*[:=]\s*\S+/i,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{3,4}[\s.-])\d{3,4}[\s.-]\d{4}\b/,
  /\b1[3-9]\d{9}\b/,
]

export class FlagValidationError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'FlagValidationError'
    this.code = code
  }
}

export function validateFlagKey(key: unknown): string {
  if (typeof key !== 'string') {
    throw new FlagValidationError('INVALID_FLAG_KEY', 'Flag key must be a non-empty string')
  }
  const trimmed = key.trim()
  if (!trimmed || !FLAG_KEY_PATTERN.test(trimmed)) {
    throw new FlagValidationError(
      'INVALID_FLAG_KEY',
      'Flag key must match ^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$ (hyphenated keys recommended)',
    )
  }
  return trimmed
}

export function validateFlagValue(value: unknown): boolean | string {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    if (value.length > MAX_STRING_VALUE_LENGTH) {
      throw new FlagValidationError(
        'INVALID_FLAG_VALUE',
        `String flag value must not exceed ${MAX_STRING_VALUE_LENGTH} characters`,
      )
    }
    return value
  }
  throw new FlagValidationError('INVALID_FLAG_VALUE', 'Flag value must be a boolean or string')
}

/**
 * Strictly rejects secrets, tokens, credentials, emails, phone numbers, and SSNs in override reasons.
 * Never echoes the rejected text in error messages.
 */
export function containsSecretOrPii(
  text: string,
  forbiddenSecrets: readonly (string | null | undefined)[] = [],
): boolean {
  for (const secret of forbiddenSecrets) {
    if (typeof secret === 'string' && secret.length >= 6 && text.includes(secret)) {
      return true
    }
  }
  return SECRET_OR_PII_PATTERNS.some((pattern) => pattern.test(text))
}

export function validateOverrideReason(
  reason: unknown,
  forbiddenSecrets: readonly (string | null | undefined)[] = [],
): string | undefined {
  if (reason === undefined || reason === null) return undefined
  if (typeof reason !== 'string') {
    throw new FlagValidationError('INVALID_REASON', 'Override reason must be a string')
  }
  const trimmed = reason.trim()
  if (!trimmed) return undefined
  if (trimmed.length > MAX_REASON_LENGTH) {
    throw new FlagValidationError(
      'REASON_TOO_LONG',
      `Override reason must not exceed ${MAX_REASON_LENGTH} characters`,
    )
  }
  if (containsSecretOrPii(trimmed, forbiddenSecrets)) {
    throw new FlagValidationError(
      'SECRET_OR_PII_IN_REASON',
      'Override reason must not contain secrets, tokens, credentials, or PII',
    )
  }
  return trimmed
}

interface PersistedOverridesFile {
  readonly version: 1
  readonly updatedAt: string
  readonly overrides: Record<string, { value: boolean | string; reason?: string; updatedAt: string }>
}

/**
 * In-memory local override store with optional atomic JSON persistence under
 * `GFEATURE_LOCAL_OVERRIDES_PATH`.
 */
export class LocalOverrideStore {
  readonly #filePath: string | null
  readonly #overrides = new Map<string, LocalFlagOverride>()

  constructor(
    filePath: string | null = null,
    forbiddenSecrets: readonly (string | null | undefined)[] = [],
  ) {
    this.#filePath = filePath
    if (filePath) {
      this.#loadFromDisk(filePath, forbiddenSecrets)
    }
  }

  get filePath(): string | null {
    return this.#filePath
  }

  get size(): number {
    return this.#overrides.size
  }

  get(key: string): LocalFlagOverride | undefined {
    return this.#overrides.get(key)
  }

  has(key: string): boolean {
    return this.#overrides.has(key)
  }

  keys(): string[] {
    return [...this.#overrides.keys()].sort()
  }

  entries(): LocalFlagOverride[] {
    return this.keys().map((key) => this.#overrides.get(key)!)
  }

  set(
    rawKey: string,
    rawValue: boolean | string,
    rawReason: string | undefined,
    updatedAt: string,
    forbiddenSecrets: readonly (string | null | undefined)[] = [],
  ): LocalFlagOverride {
    const key = validateFlagKey(rawKey)
    const value = validateFlagValue(rawValue)
    const reason = validateOverrideReason(rawReason, forbiddenSecrets)
    const entry: LocalFlagOverride = {
      key,
      value,
      ...(reason ? { reason } : {}),
      updatedAt,
    }
    this.#overrides.set(key, entry)
    this.#persist(updatedAt)
    return entry
  }

  rollback(rawKey: string | undefined, updatedAt: string): string[] {
    if (rawKey !== undefined && rawKey !== '') {
      const key = validateFlagKey(rawKey)
      const existed = this.#overrides.delete(key)
      if (existed) {
        this.#persist(updatedAt)
      }
      return existed ? [key] : []
    }
    const cleared = this.keys()
    if (cleared.length > 0) {
      this.#overrides.clear()
      this.#persist(updatedAt)
    }
    return cleared
  }

  #loadFromDisk(filePath: string, forbiddenSecrets: readonly (string | null | undefined)[]): void {
    if (!existsSync(filePath)) return
    try {
      const raw = readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PersistedOverridesFile> | null
      const overridesObj = parsed && typeof parsed === 'object' && parsed.overrides && typeof parsed.overrides === 'object'
        ? parsed.overrides
        : null
      if (!overridesObj) return
      for (const [k, rawEntry] of Object.entries(overridesObj)) {
        if (!rawEntry || typeof rawEntry !== 'object') continue
        try {
          const key = validateFlagKey(k)
          const value = validateFlagValue((rawEntry as { value?: unknown }).value)
          const reason = validateOverrideReason((rawEntry as { reason?: unknown }).reason, forbiddenSecrets)
          const updatedAt = typeof (rawEntry as { updatedAt?: unknown }).updatedAt === 'string'
            ? (rawEntry as { updatedAt: string }).updatedAt
            : new Date().toISOString()
          this.#overrides.set(key, {
            key,
            value,
            ...(reason ? { reason } : {}),
            updatedAt,
          })
        } catch {
          // Ignore malformed/unsafe persisted entries without crashing boot.
        }
      }
    } catch {
      // Ignore unreadable/corrupt override file without crashing boot.
    }
  }

  #persist(updatedAt: string): void {
    if (!this.#filePath) return
    const dir = dirname(this.#filePath)
    mkdirSync(dir, { recursive: true })
    const overrides: PersistedOverridesFile['overrides'] = {}
    for (const key of this.keys()) {
      const entry = this.#overrides.get(key)!
      overrides[key] = {
        value: entry.value,
        ...(entry.reason ? { reason: entry.reason } : {}),
        updatedAt: entry.updatedAt,
      }
    }
    const payload: PersistedOverridesFile = {
      version: 1,
      updatedAt,
      overrides,
    }
    const tmpPath = `${this.#filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmpPath, this.#filePath)
  }
}
