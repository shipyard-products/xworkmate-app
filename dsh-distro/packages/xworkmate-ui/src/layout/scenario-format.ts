/**
 * Browser-safe lossless JSON / YAML / Markdown-with-frontmatter serializer & parser
 * for XWorkmate AgentTeams scenarios and DSH Isolated Workspace templates.
 * Zero external npm dependencies; matches the canonical portable format shared with
 * @ai-workspace-lab/dsh-isolated-workspaces.
 */
import {
  type AgentTeamPluginRef,
  type AgentTeamRoleSpec,
  type AgentTeamScenarioCategory,
  type AgentTeamScenarioTemplate,
  type AgentTeamSkillRef,
  type AgentTeamWorkspaceRef,
} from './agent-teams-catalog.js'
import { normalizeScenarioConfigDimensions } from './scenario-config-dimensions.js'

export type ScenarioExportFormat = 'json' | 'yaml' | 'md'
export type ScenarioImportFormatHint = 'auto' | ScenarioExportFormat

export const WORKSPACE_INSTANTIATE_ENDPOINT = '/dsh-isolated-workspaces/templates/instantiate'
export const WORKSPACE_TEMPLATE_EXPORT_ENDPOINT = '/dsh-isolated-workspaces/templates/export'
export const WORKSPACE_IMPORT_TEMPLATE_ENDPOINT = '/dsh-isolated-workspaces/spaces/import-template'
export const WORKSPACE_INSTANTIATE_TIMEOUT_MS = 30_000

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])
const STRIPPED_SECRET_KEYS: ReadonlySet<string> = new Set(['env'])

const VALID_CATEGORIES: ReadonlySet<AgentTeamScenarioCategory> = new Set([
  'sre',
  'finops',
  'automation',
  'engineering',
  'content',
  'data',
  'research',
  'growth',
])

const YAML_RESERVED_WORDS: ReadonlySet<string> = new Set([
  'null',
  '~',
  'true',
  'false',
  'yes',
  'no',
  'on',
  'off',
  'y',
  'n',
  '.nan',
  '.inf',
  '-.inf',
  '+.inf',
])

const LOCAL_HOME_PATH_RE = /^\/(?:Users|home)\/[^/]+(\/.*)?$/

export interface CanonicalWorkspaceTemplateSpec {
  readonly isolationMode: 'isolated' | 'standard' | 'normal'
  readonly isolationOptions: {
    readonly credentialsPolicy: 'layered-ro' | 'isolated-snapshot'
  }
  readonly experienceMode: 'standard' | 'studio' | 'classic'
  readonly keepAlive: boolean
  readonly plugins: readonly string[]
  readonly allowedSkills: readonly string[]
  readonly allowedGroups: readonly string[]
  readonly allowedLocalTools: readonly string[]
  readonly models: {
    readonly allowed: readonly string[]
    readonly defaultModel: string | null
  }
}

export interface CanonicalPortableScenarioRole {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
}

export interface CanonicalPortableScenarioWorkspace {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
  readonly pathHint: string
  readonly role?: 'primary' | 'reference' | 'worktree'
}

export interface CanonicalPortableScenarioTemplate {
  readonly schemaVersion: 1
  readonly id: string
  readonly name: string
  readonly category: AgentTeamScenarioCategory
  readonly badgeZh: string
  readonly badgeEn: string
  readonly titleZh: string
  readonly titleEn: string
  readonly summaryZh: string
  readonly summaryEn: string
  readonly deliverableZh: string
  readonly deliverableEn: string
  readonly hasHumanGate: boolean
  readonly workspaceTemplate: CanonicalWorkspaceTemplateSpec
  readonly roles: readonly CanonicalPortableScenarioRole[]
  readonly workspaces: readonly CanonicalPortableScenarioWorkspace[]
  readonly secretRefs: readonly string[]
  readonly promptZh: string
  readonly promptEn: string
}

export interface ExportedScenarioArtifact {
  readonly format: ScenarioExportFormat
  readonly filename: string
  readonly contentType: string
  readonly content: string
}

export interface InstantiateScenarioWorkspaceOptions {
  readonly scenario: AgentTeamScenarioTemplate
  readonly templateName?: string
  readonly name?: string
  readonly autoStart?: boolean
  readonly format?: ScenarioExportFormat
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
  readonly endpoint?: string
}

export interface InstantiateScenarioWorkspaceResult {
  readonly ok: true
  readonly created: boolean
  readonly space: Record<string, unknown>
  readonly template: Record<string, unknown>
  readonly started: boolean
  readonly launchUrl: string
  readonly scenarioPrompt: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sanitizePathHint(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const match = LOCAL_HOME_PATH_RE.exec(trimmed)
  if (!match) return trimmed
  const suffix = match[1] ?? ''
  return suffix ? `~${suffix}` : '~'
}

function uniqueNonEmptyStrings(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return uniqueNonEmptyStrings(raw.filter((item): item is string => typeof item === 'string'))
}

function normalizeVaultSecretRefs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return uniqueNonEmptyStrings(
    raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.startsWith('vault://')),
  )
}

function collectVaultSecretRefs(scenario: AgentTeamScenarioTemplate): string[] {
  const refs: string[] = [...normalizeVaultSecretRefs(scenario.secretRefs)]
  const maybeAdd = (value: unknown): void => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (trimmed.startsWith('vault://')) {
      refs.push(trimmed)
    }
  }
  for (const mcp of scenario.mcpServices ?? []) {
    maybeAdd(mcp.authRef)
  }
  for (const channel of scenario.messageChannels ?? []) {
    maybeAdd(channel.authRef)
  }
  return uniqueNonEmptyStrings(refs)
}

function normalizeWorkspaceTemplateSpec(
  raw: unknown,
  hasHumanGate: boolean,
  plugins: readonly string[],
  allowedSkills: readonly string[],
): CanonicalWorkspaceTemplateSpec {
  const ws = isPlainRecord(raw) ? raw : undefined
  const rawIsolationMode = ws?.isolationMode
  const isolationMode: CanonicalWorkspaceTemplateSpec['isolationMode'] =
    rawIsolationMode === 'isolated' || rawIsolationMode === 'standard' || rawIsolationMode === 'normal'
      ? rawIsolationMode
      : hasHumanGate
        ? 'isolated'
        : 'standard'

  const rawIsoOpts = isPlainRecord(ws?.isolationOptions) ? ws.isolationOptions : undefined
  const rawCredPolicy = rawIsoOpts?.credentialsPolicy
  const credentialsPolicy: CanonicalWorkspaceTemplateSpec['isolationOptions']['credentialsPolicy'] =
    rawCredPolicy === 'isolated-snapshot' || rawCredPolicy === 'layered-ro'
      ? rawCredPolicy
      : 'layered-ro'

  const rawExperience = ws?.experienceMode
  const experienceMode: CanonicalWorkspaceTemplateSpec['experienceMode'] =
    rawExperience === 'studio' || rawExperience === 'classic' || rawExperience === 'standard'
      ? rawExperience
      : 'standard'

  const keepAlive = typeof ws?.keepAlive === 'boolean' ? ws.keepAlive : false
  const allowedGroups = normalizeStringList(ws?.allowedGroups)
  const allowedLocalTools = normalizeStringList(ws?.allowedLocalTools)

  const rawModels = isPlainRecord(ws?.models) ? ws.models : undefined
  const allowedModels = normalizeStringList(rawModels?.allowed)
  const defaultModel =
    typeof rawModels?.defaultModel === 'string' && rawModels.defaultModel.trim()
      ? rawModels.defaultModel.trim()
      : null

  return {
    isolationMode,
    isolationOptions: {
      credentialsPolicy,
    },
    experienceMode,
    keepAlive,
    plugins: uniqueNonEmptyStrings(plugins),
    allowedSkills: uniqueNonEmptyStrings(allowedSkills),
    allowedGroups,
    allowedLocalTools,
    models: {
      allowed: allowedModels,
      defaultModel,
    },
  }
}

function sanitizeSafeSegment(id: string): string {
  const cleaned = id.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'scenario'
}

/**
 * Strip prototype-pollution keys and any `env` secret bags recursively.
 */
function sanitizeImportedValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeImportedValue(item))
  }
  if (!isPlainRecord(value)) {
    return value
  }
  const out: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key) || STRIPPED_SECRET_KEYS.has(key)) {
      continue
    }
    out[key] = sanitizeImportedValue(value[key])
  }
  return { ...out }
}

/**
 * Convert any curated, plugin-contributed, or custom AgentTeamScenarioTemplate
 * into the canonical portable workspace template payload shared with
 * @ai-workspace-lab/dsh-isolated-workspaces.
 */
export function scenarioToWorkspaceTemplatePayload(
  scenario: AgentTeamScenarioTemplate,
): CanonicalPortableScenarioTemplate {
  const id = scenario.id.trim()
  const hasHumanGate = scenario.hasHumanGate === true
  const plugins = uniqueNonEmptyStrings((scenario.recommendedPlugins ?? []).map((p) => p.id))
  const allowedSkills = uniqueNonEmptyStrings((scenario.requiredSkills ?? []).map((s) => s.id))
  const roles: CanonicalPortableScenarioRole[] = (scenario.roles ?? []).map((role) => ({
    id: role.id,
    labelZh: role.labelZh,
    labelEn: role.labelEn,
  }))
  const workspaces: CanonicalPortableScenarioWorkspace[] = (scenario.workspaces ?? []).map((ws) => ({
    id: ws.id,
    labelZh: ws.labelZh,
    labelEn: ws.labelEn,
    pathHint: sanitizePathHint(ws.pathHint),
    ...(ws.role === 'primary' || ws.role === 'reference' || ws.role === 'worktree' ? { role: ws.role } : {}),
  }))

  const workspaceTemplate = normalizeWorkspaceTemplateSpec(
    scenario.workspaceTemplate,
    hasHumanGate,
    plugins,
    allowedSkills,
  )

  return {
    schemaVersion: 1,
    id,
    name: id,
    category: VALID_CATEGORIES.has(scenario.category) ? scenario.category : 'engineering',
    badgeZh: scenario.badgeZh,
    badgeEn: scenario.badgeEn,
    titleZh: scenario.titleZh,
    titleEn: scenario.titleEn,
    summaryZh: scenario.summaryZh,
    summaryEn: scenario.summaryEn,
    deliverableZh: scenario.deliverableZh,
    deliverableEn: scenario.deliverableEn,
    hasHumanGate,
    workspaceTemplate,
    roles,
    workspaces,
    secretRefs: collectVaultSecretRefs(scenario),
    promptZh: scenario.promptZh,
    promptEn: scenario.promptEn,
  }
}

/* -------------------------------------------------------------------------- */
/* Pure TS YAML serializer (lossless for JSON-compatible data structures)     */
/* -------------------------------------------------------------------------- */

function needsYamlQuotes(str: string): boolean {
  if (str.length === 0) return true
  if (str.trim() !== str) return true
  if (YAML_RESERVED_WORDS.has(str.toLowerCase())) return true
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(str)) return true
  if (/^0[xXoObB][0-9a-fA-F_]+$/.test(str)) return true
  if (/^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2})?)?/.test(str)) return true
  if (str === '---' || str === '...') return true
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(str)) return true
  if (str.endsWith(':')) return true
  if (/:(?:\s|$)/.test(str)) return true
  if (/\s#/.test(str)) return true
  if (/[\t\r\n\x00-\x1f\x7f]/.test(str)) return true
  return false
}

function formatYamlKey(key: string): string {
  return needsYamlQuotes(key) || /[:[\]{},\s]/.test(key) ? JSON.stringify(key) : key
}

function canUseBlockScalar(str: string): boolean {
  if (!str.includes('\n')) return false
  if (/[\r\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(str)) return false
  const lines = str.split('\n')
  const firstNonEmpty = lines.find((line) => line.length > 0)
  if (!firstNonEmpty) return false
  if (firstNonEmpty.startsWith(' ') || firstNonEmpty.startsWith('\t')) return false
  return true
}

function formatYamlBlockScalar(str: string, indent: number): string {
  const pad = ' '.repeat(indent)
  let indicator = '|-'
  let body = str
  if (str.endsWith('\n\n')) {
    indicator = '|+'
    body = str.slice(0, -1)
  } else if (str.endsWith('\n')) {
    indicator = '|'
    body = str.slice(0, -1)
  }
  const lines = body.split('\n').map((line) => (line.length === 0 ? '' : `${pad}${line}`))
  return `${indicator}\n${lines.join('\n')}`
}

function stringifyYamlValue(value: unknown, indent: number): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'string') {
    if (canUseBlockScalar(value)) {
      return formatYamlBlockScalar(value, indent + 2)
    }
    return needsYamlQuotes(value) ? JSON.stringify(value) : value
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    const pad = ' '.repeat(indent)
    const lines: string[] = []
    for (const item of value) {
      if (isPlainRecord(item)) {
        const keys = Object.keys(item).filter(
          (k) => !FORBIDDEN_KEYS.has(k) && !STRIPPED_SECRET_KEYS.has(k) && item[k] !== undefined,
        )
        if (keys.length === 0) {
          lines.push(`${pad}- {}`)
          continue
        }
        const firstKey = keys[0]
        const firstVal = item[firstKey]
        const firstRendered = formatObjectEntry(firstKey, firstVal, indent + 2)
        lines.push(`${pad}- ${firstRendered}`)
        for (let i = 1; i < keys.length; i += 1) {
          const k = keys[i]
          lines.push(`${' '.repeat(indent + 2)}${formatObjectEntry(k, item[k], indent + 2)}`)
        }
      } else if (Array.isArray(item)) {
        if (item.length === 0) {
          lines.push(`${pad}- []`)
        } else {
          lines.push(`${pad}-\n${stringifyYamlValue(item, indent + 2)}`)
        }
      } else if (typeof item === 'string' && canUseBlockScalar(item)) {
        lines.push(`${pad}- ${formatYamlBlockScalar(item, indent + 2)}`)
      } else {
        lines.push(`${pad}- ${stringifyYamlValue(item, indent + 2)}`)
      }
    }
    return lines.join('\n')
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).filter(
      (k) => !FORBIDDEN_KEYS.has(k) && !STRIPPED_SECRET_KEYS.has(k) && value[k] !== undefined,
    )
    if (keys.length === 0) return '{}'
    const pad = ' '.repeat(indent)
    return keys.map((k) => `${pad}${formatObjectEntry(k, value[k], indent)}`).join('\n')
  }
  return 'null'
}

function formatObjectEntry(key: string, value: unknown, indent: number): string {
  const safeKey = formatYamlKey(key)
  if (typeof value === 'string' && canUseBlockScalar(value)) {
    return `${safeKey}: ${formatYamlBlockScalar(value, indent + 2)}`
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${safeKey}: []`
    return `${safeKey}:\n${stringifyYamlValue(value, indent + 2)}`
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).filter(
      (k) => !FORBIDDEN_KEYS.has(k) && !STRIPPED_SECRET_KEYS.has(k) && value[k] !== undefined,
    )
    if (keys.length === 0) return `${safeKey}: {}`
    return `${safeKey}:\n${stringifyYamlValue(value, indent + 2)}`
  }
  return `${safeKey}: ${stringifyYamlValue(value, indent)}`
}

export function serializeYaml(value: unknown): string {
  return `${stringifyYamlValue(value, 0)}\n`
}

/* -------------------------------------------------------------------------- */
/* Pure TS YAML parser (single or multi-document, prototype-pollution safe)   */
/* -------------------------------------------------------------------------- */

function stripYamlComment(line: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (inSingle) {
      if (ch === "'" && line[i + 1] === "'") {
        i += 1
      } else if (ch === "'") {
        inSingle = false
      }
    } else if (inDouble) {
      if (ch === '\\') {
        i += 1
      } else if (ch === '"') {
        inDouble = false
      }
    } else if (ch === "'") {
      inSingle = true
    } else if (ch === '"') {
      inDouble = true
    } else if (ch === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) {
      return line.slice(0, i).trimEnd()
    }
  }
  return line
}

function countIndent(line: string): number {
  let count = 0
  while (count < line.length && line[count] === ' ') {
    count += 1
  }
  return count
}

function unescapeDoubleQuoted(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    i += 1
    if (i >= raw.length) break
    const esc = raw[i]
    switch (esc) {
      case 'n':
        out += '\n'
        break
      case 'r':
        out += '\r'
        break
      case 't':
        out += '\t'
        break
      case '\\':
        out += '\\'
        break
      case '"':
        out += '"'
        break
      case '/':
        out += '/'
        break
      case 'b':
        out += '\b'
        break
      case 'f':
        out += '\f'
        break
      case '0':
        out += '\0'
        break
      case 'u': {
        const hex = raw.slice(i + 1, i + 5)
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16))
          i += 4
        } else {
          out += '\\u'
        }
        break
      }
      case 'U': {
        const hex = raw.slice(i + 1, i + 9)
        if (/^[0-9a-fA-F]{8}$/.test(hex)) {
          out += String.fromCodePoint(parseInt(hex, 16))
          i += 8
        } else {
          out += '\\U'
        }
        break
      }
      case '\n':
        break
      default:
        out += esc
        break
    }
  }
  return out
}

function parseFlowTokens(src: string): unknown {
  let pos = 0

  const skipWs = (): void => {
    while (pos < src.length && (src[pos] === ' ' || src[pos] === '\t' || src[pos] === '\n' || src[pos] === '\r')) {
      pos += 1
    }
  }

  const parseString = (quote: '"' | "'"): string => {
    pos += 1
    let buf = ''
    while (pos < src.length) {
      const ch = src[pos]
      if (quote === '"') {
        if (ch === '\\' && pos + 1 < src.length) {
          buf += ch + src[pos + 1]
          pos += 2
          continue
        }
        if (ch === '"') {
          pos += 1
          return unescapeDoubleQuoted(buf)
        }
      } else if (ch === "'") {
        if (src[pos + 1] === "'") {
          buf += "'"
          pos += 2
          continue
        }
        pos += 1
        return buf
      }
      buf += ch
      pos += 1
    }
    throw new Error('Unterminated quoted string in YAML flow collection.')
  }

  const parsePlainFlow = (stopChars: string): unknown => {
    const start = pos
    while (pos < src.length && !stopChars.includes(src[pos])) {
      pos += 1
    }
    return parseScalar(src.slice(start, pos).trim())
  }

  const parseValue = (stopChars: string): unknown => {
    skipWs()
    const ch = src[pos]
    if (ch === '[') {
      pos += 1
      const arr: unknown[] = []
      skipWs()
      if (src[pos] === ']') {
        pos += 1
        return arr
      }
      while (pos < src.length) {
        arr.push(parseValue(',]'))
        skipWs()
        if (src[pos] === ',') {
          pos += 1
          skipWs()
          if (src[pos] === ']') {
            pos += 1
            return arr
          }
          continue
        }
        if (src[pos] === ']') {
          pos += 1
          return arr
        }
        throw new Error('Expected "," or "]" in YAML flow array.')
      }
      throw new Error('Unterminated YAML flow array.')
    }
    if (ch === '{') {
      pos += 1
      const obj: Record<string, unknown> = Object.create(null)
      skipWs()
      if (src[pos] === '}') {
        pos += 1
        return { ...obj }
      }
      while (pos < src.length) {
        skipWs()
        let key: string
        if (src[pos] === '"' || src[pos] === "'") {
          key = parseString(src[pos] as '"' | "'")
        } else {
          const kStart = pos
          while (pos < src.length && src[pos] !== ':' && src[pos] !== '}' && src[pos] !== ',') {
            pos += 1
          }
          key = src.slice(kStart, pos).trim()
        }
        skipWs()
        if (src[pos] !== ':') {
          throw new Error(`Expected ":" after key "${key}" in YAML flow mapping.`)
        }
        pos += 1
        const val = parseValue(',}')
        if (!FORBIDDEN_KEYS.has(key) && !STRIPPED_SECRET_KEYS.has(key)) {
          obj[key] = val
        }
        skipWs()
        if (src[pos] === ',') {
          pos += 1
          skipWs()
          if (src[pos] === '}') {
            pos += 1
            return { ...obj }
          }
          continue
        }
        if (src[pos] === '}') {
          pos += 1
          return { ...obj }
        }
        throw new Error('Expected "," or "}" in YAML flow mapping.')
      }
      throw new Error('Unterminated YAML flow mapping.')
    }
    if (ch === '"' || ch === "'") {
      return parseString(ch)
    }
    return parsePlainFlow(stopChars)
  }

  return parseValue('')
}

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') {
    return null
  }
  if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') return true
  if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') return false
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeDoubleQuoted(trimmed.slice(1, -1))
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  if (
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}'))
  ) {
    return parseFlowTokens(trimmed)
  }
  if (/^[+-]?\d+$/.test(trimmed)) {
    const n = Number(trimmed)
    if (Number.isSafeInteger(n)) return n
  }
  if (/^[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const n = Number(trimmed)
    if (Number.isFinite(n)) return n
  }
  if (/^0x[0-9a-fA-F]+$/i.test(trimmed)) return parseInt(trimmed, 16)
  return trimmed
}

function splitYamlKeyValue(content: string): { key: string; rest: string } | null {
  const trimmed = content.trimStart()
  if (!trimmed || trimmed.startsWith('- ') || trimmed === '-') return null
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0]
    let i = 1
    while (i < trimmed.length) {
      const ch = trimmed[i]
      if (quote === '"' && ch === '\\') {
        i += 2
        continue
      }
      if (quote === "'" && ch === "'" && trimmed[i + 1] === "'") {
        i += 2
        continue
      }
      if (ch === quote) {
        const keyRaw = trimmed.slice(0, i + 1)
        const after = trimmed.slice(i + 1).trimStart()
        if (after.startsWith(':') && (after.length === 1 || after[1] === ' ' || after[1] === '\t')) {
          const key = quote === '"' ? unescapeDoubleQuoted(keyRaw.slice(1, -1)) : keyRaw.slice(1, -1).replace(/''/g, "'")
          return { key, rest: after.slice(1).trimStart() }
        }
        return null
      }
      i += 1
    }
    return null
  }

  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === ':' && (i + 1 === trimmed.length || trimmed[i + 1] === ' ' || trimmed[i + 1] === '\t')) {
      const key = trimmed.slice(0, i).trim()
      if (!key) return null
      return { key, rest: trimmed.slice(i + 1).trimStart() }
    }
  }
  return null
}

function isBlockScalarHeader(rest: string): { style: '|' | '>'; chomp: 'strip' | 'clip' | 'keep'; explicitIndent: number | null } | null {
  const match = /^([|>])([+-]?)(\d*)$/.exec(rest.trim())
  if (!match) return null
  const style = match[1] as '|' | '>'
  const chompChar = match[2]
  const chomp = chompChar === '-' ? 'strip' : chompChar === '+' ? 'keep' : 'clip'
  const explicitIndent = match[3] ? parseInt(match[3], 10) : null
  return { style, chomp, explicitIndent }
}

function foldBlockLines(lines: readonly string[]): string {
  const out: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (i === 0) {
      out.push(line)
      continue
    }
    const prev = lines[i - 1]
    if (line === '' || prev === '') {
      out.push(`\n${line}`)
    } else {
      out.push(` ${line}`)
    }
  }
  return out.join('')
}

function splitYamlDocuments(raw: string): string[] {
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  const docs: string[] = []
  let current: string[] = []
  let seenContent = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '---') {
      if (seenContent) {
        docs.push(current.join('\n'))
        current = []
        seenContent = false
      }
      continue
    }
    if (trimmed === '...') {
      if (seenContent) {
        docs.push(current.join('\n'))
        current = []
        seenContent = false
      }
      continue
    }
    if (trimmed !== '' && !trimmed.startsWith('#')) {
      seenContent = true
    }
    current.push(line)
  }
  if (seenContent) {
    docs.push(current.join('\n'))
  }
  return docs
}

function parseSingleYamlDocument(docText: string): unknown {
  const lines = docText.replace(/\r\n?/g, '\n').split('\n')
  let index = 0

  const skipBlankAndComments = (): void => {
    while (index < lines.length) {
      const trimmed = lines[index].trim()
      if (trimmed === '' || trimmed.startsWith('#')) {
        index += 1
        continue
      }
      break
    }
  }

  const readBlockScalar = (parentIndent: number, header: { style: '|' | '>'; chomp: 'strip' | 'clip' | 'keep'; explicitIndent: number | null }): string => {
    const rawLines: string[] = []
    let contentIndent: number | null = header.explicitIndent !== null ? parentIndent + header.explicitIndent : null

    while (index < lines.length) {
      const line = lines[index]
      if (line.trim() === '') {
        rawLines.push('')
        index += 1
        continue
      }
      const lineIndent = countIndent(line)
      if (contentIndent === null) {
        if (lineIndent <= parentIndent) break
        contentIndent = lineIndent
      }
      if (lineIndent < contentIndent) break
      rawLines.push(line.slice(contentIndent))
      index += 1
    }

    // Separate trailing blank lines for chomp handling.
    let trailingBlanks = 0
    while (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop()
      trailingBlanks += 1
    }

    if (rawLines.length === 0) {
      return header.chomp === 'keep' ? '\n'.repeat(trailingBlanks) : ''
    }

    const joined = header.style === '>' ? foldBlockLines(rawLines) : rawLines.join('\n')
    if (header.chomp === 'strip') return joined
    if (header.chomp === 'keep') return `${joined}\n${'\n'.repeat(trailingBlanks)}`
    return `${joined}\n`
  }

  const readInlineOrBlockValue = (rest: string, parentIndent: number): unknown => {
    const cleanedRest = stripYamlComment(rest).trim()
    const blockHeader = isBlockScalarHeader(cleanedRest)
    if (blockHeader) {
      return readBlockScalar(parentIndent, blockHeader)
    }
    if (cleanedRest === '') {
      skipBlankAndComments()
      if (index >= lines.length) return null
      const nextIndent = countIndent(lines[index])
      const nextStripped = stripYamlComment(lines[index]).trimStart()
      const isSeq = nextStripped === '-' || nextStripped.startsWith('- ')
      if (nextIndent > parentIndent || (isSeq && nextIndent === parentIndent)) {
        return parseNode(nextIndent)
      }
      return null
    }
    return parseScalar(cleanedRest)
  }

  const parseSequence = (seqIndent: number): unknown[] => {
    const arr: unknown[] = []
    while (index < lines.length) {
      skipBlankAndComments()
      if (index >= lines.length) break
      const rawLine = lines[index]
      const indent = countIndent(rawLine)
      if (indent < seqIndent) break
      if (indent > seqIndent) break
      const stripped = stripYamlComment(rawLine).slice(indent)
      if (stripped !== '-' && !stripped.startsWith('- ')) break
      index += 1
      const afterDash = stripped === '-' ? '' : stripped.slice(2)
      const afterDashIndent = indent + 2

      if (afterDash.trim() === '') {
        skipBlankAndComments()
        if (index >= lines.length || countIndent(lines[index]) <= indent) {
          arr.push(null)
        } else {
          arr.push(parseNode(countIndent(lines[index])))
        }
        continue
      }

      const blockHeader = isBlockScalarHeader(afterDash.trim())
      if (blockHeader) {
        arr.push(readBlockScalar(indent, blockHeader))
        continue
      }

      const kv = splitYamlKeyValue(afterDash)
      if (kv) {
        const obj: Record<string, unknown> = Object.create(null)
        const val = readInlineOrBlockValue(kv.rest, afterDashIndent)
        if (!FORBIDDEN_KEYS.has(kv.key) && !STRIPPED_SECRET_KEYS.has(kv.key)) {
          obj[kv.key] = val
        }
        // Read any sibling keys belonging to this inline mapping item.
        while (index < lines.length) {
          skipBlankAndComments()
          if (index >= lines.length) break
          const nextRaw = lines[index]
          const nextIndent = countIndent(nextRaw)
          if (nextIndent < afterDashIndent) break
          if (nextIndent !== afterDashIndent) break
          const nextStripped = stripYamlComment(nextRaw).slice(nextIndent)
          const nextKv = splitYamlKeyValue(nextStripped)
          if (!nextKv) break
          index += 1
          const nextVal = readInlineOrBlockValue(nextKv.rest, nextIndent)
          if (!FORBIDDEN_KEYS.has(nextKv.key) && !STRIPPED_SECRET_KEYS.has(nextKv.key)) {
            obj[nextKv.key] = nextVal
          }
        }
        arr.push({ ...obj })
        continue
      }

      arr.push(parseScalar(afterDash))
    }
    return arr
  }

  const parseMapping = (mapIndent: number): Record<string, unknown> => {
    const obj: Record<string, unknown> = Object.create(null)
    while (index < lines.length) {
      skipBlankAndComments()
      if (index >= lines.length) break
      const rawLine = lines[index]
      const indent = countIndent(rawLine)
      if (indent < mapIndent) break
      if (indent > mapIndent) {
        throw new Error(`Unexpected indentation in YAML at line ${index + 1}.`)
      }
      const stripped = stripYamlComment(rawLine).slice(indent)
      if (stripped === '-' || stripped.startsWith('- ')) break
      const kv = splitYamlKeyValue(stripped)
      if (!kv) {
        throw new Error(`Invalid YAML mapping entry at line ${index + 1}: "${stripped}".`)
      }
      index += 1
      const val = readInlineOrBlockValue(kv.rest, indent)
      if (!FORBIDDEN_KEYS.has(kv.key) && !STRIPPED_SECRET_KEYS.has(kv.key)) {
        obj[kv.key] = val
      }
    }
    return { ...obj }
  }

  const parseNode = (expectedIndent: number): unknown => {
    skipBlankAndComments()
    if (index >= lines.length) return null
    const rawLine = lines[index]
    const indent = countIndent(rawLine)
    const stripped = stripYamlComment(rawLine).slice(indent)
    if (stripped === '-' || stripped.startsWith('- ')) {
      return parseSequence(indent)
    }
    if (splitYamlKeyValue(stripped)) {
      return parseMapping(Math.max(expectedIndent, indent))
    }
    index += 1
    return parseScalar(stripped)
  }

  skipBlankAndComments()
  if (index >= lines.length) return null
  return parseNode(countIndent(lines[index]))
}

export function parseYaml(rawText: string): unknown {
  const docs = splitYamlDocuments(rawText)
  if (docs.length === 0) return null
  if (docs.length === 1) return parseSingleYamlDocument(docs[0])
  return docs.map((doc) => parseSingleYamlDocument(doc))
}

/* -------------------------------------------------------------------------- */
/* Markdown with YAML frontmatter serializer & parser                         */
/* -------------------------------------------------------------------------- */

function pickFence(content: string): string {
  let maxRun = 2
  const matches = content.match(/`+/g) ?? []
  for (const run of matches) {
    if (run.length > maxRun) {
      maxRun = run.length
    }
  }
  return '`'.repeat(maxRun + 1)
}

function serializeMarkdown(payload: CanonicalPortableScenarioTemplate): string {
  const frontmatter = serializeYaml(payload).trimEnd()
  const zhFence = pickFence(payload.promptZh)
  const enFence = pickFence(payload.promptEn)

  const rolesLines =
    payload.roles.length > 0
      ? payload.roles.map((r) => `- **${r.id}**: ${r.labelZh} / ${r.labelEn}`).join('\n')
      : '- (none)'
  const pluginLines =
    payload.workspaceTemplate.plugins.length > 0
      ? payload.workspaceTemplate.plugins.map((p) => `- \`${p}\``).join('\n')
      : '- (none)'
  const skillLines =
    payload.workspaceTemplate.allowedSkills.length > 0
      ? payload.workspaceTemplate.allowedSkills.map((s) => `- \`${s}\``).join('\n')
      : '- (none)'

  return [
    '---',
    frontmatter,
    '---',
    '',
    `# ${payload.titleZh} (${payload.titleEn})`,
    '',
    '## 场景说明 / Summary',
    '',
    payload.summaryZh,
    '',
    payload.summaryEn,
    '',
    '## 角色分工 / Roles',
    '',
    rolesLines,
    '',
    '## 依赖插件 / Plugins',
    '',
    pluginLines,
    '',
    '## 依赖技能 / Skills',
    '',
    skillLines,
    '',
    '## 交付物 / Deliverable',
    '',
    `- ZH: ${payload.deliverableZh}`,
    `- EN: ${payload.deliverableEn}`,
    '',
    '## Prompt (ZH)',
    '',
    `${zhFence}text`,
    payload.promptZh,
    zhFence,
    '',
    '## Prompt (EN)',
    '',
    `${enFence}text`,
    payload.promptEn,
    enFence,
    '',
  ].join('\n')
}

function extractMarkdownSectionBody(markdownBody: string, headingPattern: RegExp): string {
  const lines = markdownBody.replace(/\r\n?/g, '\n').split('\n')
  let startLine = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (headingPattern.test(lines[i].trim())) {
      startLine = i + 1
      break
    }
  }
  if (startLine === -1) return ''
  let endLine = lines.length
  let activeFenceChar: string | null = null
  let activeFenceLen = 0
  for (let i = startLine; i < lines.length; i += 1) {
    const trimmedLine = lines[i].trim()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmedLine)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      if (activeFenceChar === null) {
        activeFenceChar = marker[0]
        activeFenceLen = marker.length
        continue
      }
      if (
        marker[0] === activeFenceChar &&
        marker.length >= activeFenceLen &&
        trimmedLine === marker
      ) {
        activeFenceChar = null
        activeFenceLen = 0
        continue
      }
    }
    if (activeFenceChar === null && /^#{1,2}\s+/.test(trimmedLine)) {
      endLine = i
      break
    }
  }
  const sectionLines = lines.slice(startLine, endLine)
  while (sectionLines.length > 0 && sectionLines[0].trim() === '') sectionLines.shift()
  while (sectionLines.length > 0 && sectionLines[sectionLines.length - 1].trim() === '') sectionLines.pop()
  if (sectionLines.length === 0) return ''

  const openMatch = /^(`{3,}|~{3,})/.exec(sectionLines[0].trim())
  if (openMatch && sectionLines.length >= 2) {
    const fence = openMatch[1]
    const fenceChar = fence[0]
    const minLen = fence.length
    const closeRe = new RegExp(`^${fenceChar}{${minLen},}\\s*$`)
    if (closeRe.test(sectionLines[sectionLines.length - 1].trim())) {
      return sectionLines.slice(1, -1).join('\n')
    }
  }
  return sectionLines.join('\n').trim()
}

function parseMarkdownWithFrontmatter(rawText: string): Record<string, unknown> {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const match = /^---\n([\s\S]*?)\n(?:---|\.\.\.)(?:\n([\s\S]*))?$/.exec(normalized)
  if (!match) {
    throw new Error('Markdown 模板缺少 YAML frontmatter（需要 --- ... --- 包裹）。')
  }
  const frontmatterRaw = match[1]
  const body = match[2] ?? ''
  const parsed = parseSingleYamlDocument(frontmatterRaw)
  if (!isPlainRecord(parsed)) {
    throw new Error('Markdown frontmatter 必须是 YAML 对象。')
  }
  const record = sanitizeImportedValue(parsed) as Record<string, unknown>

  const promptZhFromBody = extractMarkdownSectionBody(body, /^##\s+Prompt\s*[(（]ZH[)）]\s*$/i)
  const promptEnFromBody = extractMarkdownSectionBody(body, /^##\s+Prompt\s*[(（]EN[)）]\s*$/i)

  if (typeof record.promptZh !== 'string' || !record.promptZh.trim()) {
    if (promptZhFromBody) {
      record.promptZh = promptZhFromBody
    }
  }
  if (typeof record.promptEn !== 'string' || !record.promptEn.trim()) {
    if (promptEnFromBody) {
      record.promptEn = promptEnFromBody
    }
  }

  return record
}

/* -------------------------------------------------------------------------- */
/* Public Export / Import API                                                 */
/* -------------------------------------------------------------------------- */

export function exportScenarioTemplate(
  scenario: AgentTeamScenarioTemplate,
  format: ScenarioExportFormat,
): ExportedScenarioArtifact {
  const payload = scenarioToWorkspaceTemplatePayload(scenario)
  const baseName = sanitizeSafeSegment(payload.id)

  if (format === 'json') {
    return {
      format: 'json',
      filename: `${baseName}.scenario.json`,
      contentType: 'application/json; charset=utf-8',
      content: `${JSON.stringify(payload, null, 2)}\n`,
    }
  }
  if (format === 'yaml') {
    return {
      format: 'yaml',
      filename: `${baseName}.scenario.yaml`,
      contentType: 'application/yaml; charset=utf-8',
      content: serializeYaml(payload),
    }
  }
  return {
    format: 'md',
    filename: `${baseName}.scenario.md`,
    contentType: 'text/markdown; charset=utf-8',
    content: serializeMarkdown(payload),
  }
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeImportedRoles(raw: unknown): AgentTeamRoleSpec[] {
  if (!Array.isArray(raw)) return []
  const out: AgentTeamRoleSpec[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (typeof entry === 'string') {
      const label = entry.trim()
      if (label) out.push({ id: `role-${i + 1}`, labelZh: label, labelEn: label })
      continue
    }
    if (!isPlainRecord(entry)) continue
    const labelZh = asTrimmedString(entry.labelZh) || asTrimmedString(entry.labelEn) || asTrimmedString(entry.id)
    const labelEn = asTrimmedString(entry.labelEn) || labelZh
    if (!labelZh) continue
    out.push({ id: asTrimmedString(entry.id) || `role-${i + 1}`, labelZh, labelEn })
  }
  return out
}

function normalizeImportedPlugins(rawPlugins: unknown, workspacePlugins: unknown): AgentTeamPluginRef[] {
  const source = Array.isArray(rawPlugins) && rawPlugins.length > 0 ? rawPlugins : Array.isArray(workspacePlugins) ? workspacePlugins : []
  const seen = new Set<string>()
  const out: AgentTeamPluginRef[] = []
  for (const entry of source) {
    if (typeof entry === 'string') {
      const id = entry.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({
        id,
        label: id,
        ...(id === '@nanmicoder/dsh-agent-teams' ? { required: true } : {}),
      })
      continue
    }
    if (!isPlainRecord(entry)) continue
    const id = asTrimmedString(entry.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      label: asTrimmedString(entry.label) || id,
      ...(entry.required === true ? { required: true } : {}),
    })
  }
  return out
}

function normalizeImportedSkills(rawSkills: unknown, workspaceSkills: unknown): AgentTeamSkillRef[] {
  const source = Array.isArray(rawSkills) && rawSkills.length > 0 ? rawSkills : Array.isArray(workspaceSkills) ? workspaceSkills : []
  const seen = new Set<string>()
  const out: AgentTeamSkillRef[] = []
  for (const entry of source) {
    if (typeof entry === 'string') {
      const id = entry.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ id, label: id })
      continue
    }
    if (!isPlainRecord(entry)) continue
    const id = asTrimmedString(entry.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      label: asTrimmedString(entry.label) || id,
      ...(entry.required === true ? { required: true } : {}),
    })
  }
  return out
}

function normalizeImportedWorkspaces(raw: unknown): AgentTeamWorkspaceRef[] {
  if (!Array.isArray(raw)) return []
  const out: AgentTeamWorkspaceRef[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (typeof entry === 'string') {
      const pathHint = sanitizePathHint(entry)
      if (!pathHint) continue
      out.push({ id: `ws-${i + 1}`, labelZh: pathHint, labelEn: pathHint, pathHint })
      continue
    }
    if (!isPlainRecord(entry)) continue
    const pathHint = sanitizePathHint(asTrimmedString(entry.pathHint) || asTrimmedString(entry.id))
    if (!pathHint) continue
    const labelZh = asTrimmedString(entry.labelZh) || asTrimmedString(entry.labelEn) || pathHint
    const labelEn = asTrimmedString(entry.labelEn) || labelZh
    const rawRole = asTrimmedString(entry.role)
    const role: AgentTeamWorkspaceRef['role'] =
      rawRole === 'primary' || rawRole === 'reference' || rawRole === 'worktree' ? rawRole : undefined
    out.push({
      id: asTrimmedString(entry.id) || `ws-${i + 1}`,
      labelZh,
      labelEn,
      pathHint,
      ...(role ? { role } : {}),
      ...(typeof entry.readOnly === 'boolean' ? { readOnly: entry.readOnly } : {}),
    })
  }
  return out
}

function sanitizeCoverImageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('data:image/')) {
    if (/[\r\n"()]/.test(trimmed)) return undefined
    return trimmed
  }
  return undefined
}

function normalizeImportedTemplateRecord(rawEntry: unknown, index: number): AgentTeamScenarioTemplate {
  const sanitized = sanitizeImportedValue(rawEntry)
  if (!isPlainRecord(sanitized)) {
    throw new Error(`第 ${index + 1} 项必须是对象。`)
  }
  const id = asTrimmedString(sanitized.id) || asTrimmedString(sanitized.name)
  if (!id) {
    throw new Error(`第 ${index + 1} 项缺少非空字段 id。`)
  }
  const titleZh = asTrimmedString(sanitized.titleZh) || asTrimmedString(sanitized.titleEn)
  const titleEn = asTrimmedString(sanitized.titleEn) || titleZh
  if (!titleZh) {
    throw new Error(`模板 "${id}" 缺少 titleZh 或 titleEn。`)
  }
  const promptZh =
    typeof sanitized.promptZh === 'string' && sanitized.promptZh.trim()
      ? sanitized.promptZh
      : typeof sanitized.promptEn === 'string' && sanitized.promptEn.trim()
        ? sanitized.promptEn
        : ''
  const promptEn =
    typeof sanitized.promptEn === 'string' && sanitized.promptEn.trim() ? sanitized.promptEn : promptZh
  if (!promptZh.trim()) {
    throw new Error(`模板 "${id}" 缺少 promptZh 或 promptEn。`)
  }

  const wsTemplate = isPlainRecord(sanitized.workspaceTemplate) ? sanitized.workspaceTemplate : undefined
  const rawCategory = asTrimmedString(sanitized.category) as AgentTeamScenarioCategory
  const category: AgentTeamScenarioCategory = VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'engineering'
  const badgeZh = asTrimmedString(sanitized.badgeZh) || asTrimmedString(sanitized.badgeEn) || '自定义模板'
  const badgeEn = asTrimmedString(sanitized.badgeEn) || asTrimmedString(sanitized.badgeZh) || 'Custom'
  const summaryZh = asTrimmedString(sanitized.summaryZh) || asTrimmedString(sanitized.summaryEn) || titleZh
  const summaryEn = asTrimmedString(sanitized.summaryEn) || asTrimmedString(sanitized.summaryZh) || titleEn
  const deliverableZh =
    asTrimmedString(sanitized.deliverableZh) || asTrimmedString(sanitized.deliverableEn) || '结构化交付报告与可执行产物'
  const deliverableEn =
    asTrimmedString(sanitized.deliverableEn) || asTrimmedString(sanitized.deliverableZh) || 'Structured Report & Artifacts'

  const hasHumanGate =
    typeof sanitized.hasHumanGate === 'boolean'
      ? sanitized.hasHumanGate
      : wsTemplate?.isolationMode === 'isolated'

  const coverImageUrl = sanitizeCoverImageUrl(sanitized.coverImageUrl)
  if (typeof sanitized.coverImageUrl === 'string' && sanitized.coverImageUrl.trim().length > 0 && !coverImageUrl) {
    throw new Error(`模板 "${id}" 的 coverImageUrl 仅允许安全的 https://、http:// 或 data:image/ 地址。`)
  }

  const recommendedPlugins = normalizeImportedPlugins(sanitized.recommendedPlugins, wsTemplate?.plugins)
  const requiredSkills = normalizeImportedSkills(sanitized.requiredSkills, wsTemplate?.allowedSkills)
  const normalizedWorkspaceTemplate = wsTemplate
    ? normalizeWorkspaceTemplateSpec(
        wsTemplate,
        hasHumanGate,
        recommendedPlugins.map((p) => p.id),
        requiredSkills.map((s) => s.id),
      )
    : undefined
  const secretRefs = normalizeVaultSecretRefs(sanitized.secretRefs)

  return {
    id,
    category,
    badgeZh,
    badgeEn,
    titleZh,
    titleEn,
    summaryZh,
    summaryEn,
    deliverableZh,
    deliverableEn,
    hasHumanGate,
    roles: normalizeImportedRoles(sanitized.roles),
    recommendedPlugins,
    requiredSkills,
    workspaces: normalizeImportedWorkspaces(sanitized.workspaces),
    ...normalizeScenarioConfigDimensions(sanitized),
    promptZh,
    promptEn,
    ...(coverImageUrl ? { coverImageUrl } : {}),
    ...(normalizedWorkspaceTemplate ? { workspaceTemplate: normalizedWorkspaceTemplate } : {}),
    ...(secretRefs.length > 0 ? { secretRefs } : {}),
    source: 'custom',
  }
}

function detectFormat(rawText: string, formatHint: ScenarioImportFormatHint): ScenarioExportFormat {
  if (formatHint === 'json' || formatHint === 'yaml' || formatHint === 'md') {
    return formatHint
  }
  const normalized = rawText.replace(/^\uFEFF/, '').trimStart()
  if (normalized.startsWith('{') || normalized.startsWith('[')) {
    return 'json'
  }
  const fmMatch = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n([\s\S]*))?$/.exec(normalized)
  if (fmMatch) {
    const body = (fmMatch[1] ?? '').trim()
    if (
      body === '' ||
      /^#\s+/.test(body) ||
      /^##\s+Prompt\s*[(（](?:ZH|EN)[)）]/im.test(body)
    ) {
      return 'md'
    }
    return 'yaml'
  }
  return 'yaml'
}

/**
 * Parse single or multi-template scenario imports in JSON, YAML, or Markdown-with-frontmatter.
 * Protects against prototype pollution, strips `env` secrets, and rejects duplicate IDs.
 */
export function parseScenarioImportText(
  rawText: string,
  formatHint: ScenarioImportFormatHint = 'auto',
): AgentTeamScenarioTemplate[] {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim()
  if (!trimmed) {
    throw new Error('请输入模板内容（支持 JSON、YAML 或 Markdown frontmatter）。')
  }

  const format = detectFormat(trimmed, formatHint)
  let parsed: unknown

  if (format === 'json') {
    parsed = JSON.parse(trimmed, (key, value) => {
      if (FORBIDDEN_KEYS.has(key) || STRIPPED_SECRET_KEYS.has(key)) return undefined
      return value
    })
  } else if (format === 'md') {
    parsed = parseMarkdownWithFrontmatter(trimmed)
  } else {
    parsed = parseYaml(trimmed)
  }

  const items = Array.isArray(parsed) ? parsed : [parsed]
  if (items.length === 0 || (items.length === 1 && items[0] === null)) {
    throw new Error('模板内容不能为空。')
  }

  const seenIds = new Set<string>()
  const templates: AgentTeamScenarioTemplate[] = []
  for (let i = 0; i < items.length; i += 1) {
    const template = normalizeImportedTemplateRecord(items[i], i)
    if (seenIds.has(template.id)) {
      throw new Error(`导入批次中存在重复 id："${template.id}"。`)
    }
    seenIds.add(template.id)
    templates.push(template)
  }
  return templates
}

/* -------------------------------------------------------------------------- */
/* Workspace Instantiation Client (30s AbortController + safe launchUrl)      */
/* -------------------------------------------------------------------------- */

function isSafeProxyLaunchUrl(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/dsh-isolated-workspaces/space-proxy/')
}

export async function instantiateScenarioWorkspace(
  options: InstantiateScenarioWorkspaceOptions,
): Promise<InstantiateScenarioWorkspaceResult> {
  const {
    scenario,
    templateName,
    name,
    autoStart = true,
    format = 'json',
    timeoutMs = WORKSPACE_INSTANTIATE_TIMEOUT_MS,
    endpoint = WORKSPACE_INSTANTIATE_ENDPOINT,
  } = options
  const fetchFn = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
  if (!fetchFn) {
    throw new Error('当前运行环境不支持 fetch，无法创建隔离工作空间。')
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`创建隔离工作空间超时（${Math.round(timeoutMs / 1000)}s）。`))
  }, timeoutMs)

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        scenarioId: scenario.id,
        templateName: templateName ?? scenario.id,
        ...(name?.trim() ? { name: name.trim() } : {}),
        autoStart,
        template: scenarioToWorkspaceTemplatePayload(scenario),
        format,
      }),
    })

    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }

    if (!response.ok) {
      const serverMsg =
        isPlainRecord(body) && typeof body.error === 'string' && body.error.trim()
          ? body.error.trim()
          : `HTTP ${response.status}`
      throw new Error(`创建隔离工作空间失败：${serverMsg}`)
    }

    if (!isPlainRecord(body) || body.ok !== true) {
      const serverMsg =
        isPlainRecord(body) && typeof body.error === 'string' && body.error.trim()
          ? body.error.trim()
          : '响应格式无效（缺少 ok: true）'
      throw new Error(`创建隔离工作空间失败：${serverMsg}`)
    }

    const space = isPlainRecord(body.space) ? body.space : {}
    const template = isPlainRecord(body.template) ? body.template : {}
    const rawSpaceId = typeof space.id === 'string' ? space.id.trim() : ''
    const fallbackLaunchUrl = rawSpaceId
      ? `/dsh-isolated-workspaces/space-proxy/${encodeURIComponent(rawSpaceId)}/`
      : ''
    const launchUrl = isSafeProxyLaunchUrl(body.launchUrl) ? body.launchUrl : fallbackLaunchUrl

    return {
      ok: true,
      created: body.created === true,
      space,
      template,
      started: body.started === true,
      launchUrl,
      scenarioPrompt: typeof body.scenarioPrompt === 'string' ? body.scenarioPrompt : scenario.promptZh,
    }
  } catch (error) {
    if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
      throw new Error(`创建隔离工作空间超时（${Math.round(timeoutMs / 1000)}s），请重试或在当前空间直接运行。`)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}
