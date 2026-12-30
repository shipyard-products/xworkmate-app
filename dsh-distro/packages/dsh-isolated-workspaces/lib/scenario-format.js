/**
 * Canonical portable Scenario / Workspace Template serialization & parsing.
 *
 * Supports lossless round-trip across:
 * - JSON (`.json`)
 * - YAML (`.yaml` / `.yml`)
 * - Markdown with YAML frontmatter (`.md`)
 *
 * Security guarantees:
 * - Blocks prototype-pollution keys (`__proto__`, `constructor`, `prototype`) in parsed JSON/YAML.
 * - Always strips `env` plaintext secrets; `secretRefs` accepts only `vault://` URIs.
 * - Redacts/strips local host paths (`/Users/...`, `/home/...`, `C:\Users\...`) on export & parse.
 * - Validates scenario IDs against path traversal and control characters.
 */

import YAML from 'yaml'

export const SCENARIO_TEMPLATE_SCHEMA_VERSION = 1

export const DEFAULT_ALLOWED_GROUPS = Object.freeze([
  'builtin:core',
  'builtin:filesystem',
  'builtin:shell',
  'builtin:subagent',
  'builtin:skills',
  'plugin:dsh-isolated-workspaces',
  'plugin:dsh-ledger-memory',
])

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_CATEGORIES = new Set([
  'sre',
  'finops',
  'automation',
  'engineering',
  'content',
  'data',
  'research',
  'growth',
])
const LOCAL_USER_PATH_RE = /(?:^|[\s"'`(:])(?:\/Users\/[^\s"'`),;]+|\/home\/[^\s"'`),;]+|[A-Za-z]:\\Users\\[^\s"'`),;]+)/g
const LOCAL_USER_PATH_EXACT_RE = /^(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/i

const FORMAT_META = Object.freeze({
  json: { ext: 'json', contentType: 'application/json; charset=utf-8' },
  yaml: { ext: 'yaml', contentType: 'application/yaml; charset=utf-8' },
  md: { ext: 'md', contentType: 'text/markdown; charset=utf-8' },
})

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function asString(value) {
  return typeof value === 'string' ? value : ''
}

function uniqueStrings(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    const val = typeof item === 'string'
      ? item.trim()
      : (isPlainRecord(item) && typeof item.id === 'string' ? item.id.trim() : '')
    if (!val || seen.has(val)) continue
    seen.add(val)
    out.push(val)
  }
  return out
}

export function assertNoPrototypePollution(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoPrototypePollution(item, seen)
    }
    return value
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      const err = new Error(`forbidden key blocked (prototype pollution guard): ${key}`)
      err.statusCode = 400
      err.code = 'forbidden_key'
      throw err
    }
    assertNoPrototypePollution(value[key], seen)
  }
  return value
}

export function sanitizeRawObject(value) {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(sanitizeRawObject)
  const out = {}
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      const err = new Error(`forbidden key blocked (prototype pollution guard): ${key}`)
      err.statusCode = 400
      err.code = 'forbidden_key'
      throw err
    }
    out[key] = sanitizeRawObject(val)
  }
  return out
}

export function validateScenarioId(rawId) {
  const id = asTrimmedString(rawId)
  if (!id) {
    const err = new Error('invalid scenario id: id is required')
    err.statusCode = 400
    err.code = 'invalid_scenario_id'
    throw err
  }
  if (
    FORBIDDEN_KEYS.has(id)
    || id === '.'
    || id === '..'
    || id.length > 128
    || /[\u0000-\u001f/\\]/.test(id)
    || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)
  ) {
    const err = new Error(`invalid scenario id: ${id}`)
    err.statusCode = 400
    err.code = 'invalid_scenario_id'
    throw err
  }
  return id
}

export function slugifyTemplateId(rawName) {
  const base = asTrimmedString(rawName)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64)
  return base || 'workspace-template'
}

export function stripLocalUserPaths(text) {
  if (typeof text !== 'string' || !text) return ''
  return text.replace(LOCAL_USER_PATH_RE, (match) => {
    const lead = match[0]
    const hasLead = lead && lead !== '/' && !/[A-Za-z]/.test(lead)
    return hasLead ? `${lead}<local-path>` : '<local-path>'
  })
}

function sanitizePathHint(rawHint, fallbackId) {
  const hint = asTrimmedString(rawHint)
  if (!hint) return fallbackId || 'workspace'
  if (LOCAL_USER_PATH_EXACT_RE.test(hint)) {
    const normalized = hint.replace(/\\/g, '/')
    const segs = normalized.split('/').filter(Boolean)
    return segs[segs.length - 1] || 'workspace'
  }
  return hint
}

export function sanitizeSecretRefs(refs) {
  if (!Array.isArray(refs)) return []
  const seen = new Set()
  const out = []
  for (const item of refs) {
    if (typeof item !== 'string') continue
    const ref = item.trim()
    if (!ref.startsWith('vault://') || ref.length <= 'vault://'.length) continue
    if (/\s/.test(ref)) continue
    if (!seen.has(ref)) {
      seen.add(ref)
      out.push(ref)
    }
  }
  return out
}

function normalizeRoles(rawRoles) {
  if (!Array.isArray(rawRoles)) return []
  const out = []
  for (let i = 0; i < rawRoles.length; i++) {
    const raw = rawRoles[i]
    if (typeof raw === 'string') {
      const label = raw.trim()
      if (!label) continue
      out.push({ id: `role-${i + 1}`, labelZh: label, labelEn: label })
      continue
    }
    if (!isPlainRecord(raw)) continue
    const labelZh = asTrimmedString(raw.labelZh) || asTrimmedString(raw.labelEn) || asTrimmedString(raw.id)
    const labelEn = asTrimmedString(raw.labelEn) || labelZh
    const id = asTrimmedString(raw.id) || `role-${i + 1}`
    if (!labelZh || FORBIDDEN_KEYS.has(id)) continue
    out.push({ id, labelZh, labelEn })
  }
  return out
}

function normalizeWorkspaces(rawWorkspaces) {
  if (!Array.isArray(rawWorkspaces)) return []
  const out = []
  for (let i = 0; i < rawWorkspaces.length; i++) {
    const raw = rawWorkspaces[i]
    if (typeof raw === 'string') {
      const pathHint = sanitizePathHint(raw, `ws-${i + 1}`)
      out.push({ id: `ws-${i + 1}`, labelZh: pathHint, labelEn: pathHint, pathHint })
      continue
    }
    if (!isPlainRecord(raw)) continue
    const rawId = asTrimmedString(raw.id) || `ws-${i + 1}`
    if (FORBIDDEN_KEYS.has(rawId)) continue
    const pathHint = sanitizePathHint(raw.pathHint || rawId, rawId)
    const labelZh = asTrimmedString(raw.labelZh) || asTrimmedString(raw.labelEn) || pathHint
    const labelEn = asTrimmedString(raw.labelEn) || labelZh
    const role = asTrimmedString(raw.role)
    const entry = { id: rawId, labelZh, labelEn, pathHint }
    if (role) entry.role = role
    out.push(entry)
  }
  return out
}

function normalizePortableIsolationMode(rawMode, hasHumanGate) {
  if (rawMode === 'isolated') return 'isolated'
  if (rawMode === 'standard' || rawMode === 'normal') return 'standard'
  return hasHumanGate ? 'isolated' : 'standard'
}

/**
 * Convert a curated/plugin/custom scenario OR an existing WorkspaceRegistry template
 * into the Canonical Portable Workspace Template Format (schemaVersion: 1).
 * Never emits plaintext `env` secrets or local `/Users/...` paths.
 */
export function scenarioToWorkspaceTemplate(input) {
  if (!isPlainRecord(input)) {
    const err = new Error('invalid template object')
    err.statusCode = 400
    throw err
  }
  assertNoPrototypePollution(input)

  const rawId = asTrimmedString(input.id)
    || asTrimmedString(input.scenarioId)
    || slugifyTemplateId(input.name || input.titleEn || input.titleZh)
  const id = validateScenarioId(rawId)
  const name = asTrimmedString(input.name) || id
  const rawCategory = asTrimmedString(input.category).toLowerCase()
  const category = VALID_CATEGORIES.has(rawCategory) ? rawCategory : (rawCategory || 'engineering')
  const hasHumanGate = input.hasHumanGate === true
  const wtIn = isPlainRecord(input.workspaceTemplate) ? input.workspaceTemplate : {}
  const modelsIn = isPlainRecord(wtIn.models)
    ? wtIn.models
    : (isPlainRecord(input.models) ? input.models : {})
  const isoOptsIn = isPlainRecord(wtIn.isolationOptions)
    ? wtIn.isolationOptions
    : (isPlainRecord(input.isolationOptions) ? input.isolationOptions : {})

  const rawIsolationMode = wtIn.isolationMode ?? input.isolationMode
  const isolationMode = normalizePortableIsolationMode(rawIsolationMode, hasHumanGate)
  const credentialsPolicy = asTrimmedString(isoOptsIn.credentialsPolicy) || 'layered-ro'
  const rawExpMode = wtIn.experienceMode ?? input.experienceMode
  const experienceMode = rawExpMode === 'studio' ? 'studio' : 'standard'
  const keepAlive = Boolean(wtIn.keepAlive ?? input.keepAlive ?? false)

  const plugins = uniqueStrings(
    Array.isArray(wtIn.plugins)
      ? wtIn.plugins
      : (Array.isArray(input.plugins) ? input.plugins : input.recommendedPlugins),
  )
  const allowedSkills = uniqueStrings(
    Array.isArray(wtIn.allowedSkills)
      ? wtIn.allowedSkills
      : (Array.isArray(input.allowedSkills) ? input.allowedSkills : input.requiredSkills),
  )
  const allowedGroups = uniqueStrings(
    Array.isArray(wtIn.allowedGroups)
      ? wtIn.allowedGroups
      : (Array.isArray(input.allowedGroups) ? input.allowedGroups : DEFAULT_ALLOWED_GROUPS),
  )
  const allowedLocalTools = uniqueStrings(
    Array.isArray(wtIn.allowedLocalTools)
      ? wtIn.allowedLocalTools
      : input.allowedLocalTools,
  )
  const allowedModels = uniqueStrings(modelsIn.allowed)
  const defaultModel = asTrimmedString(modelsIn.defaultModel) || null

  const titleZh = stripLocalUserPaths(asTrimmedString(input.titleZh) || asTrimmedString(input.name) || id)
  const titleEn = stripLocalUserPaths(asTrimmedString(input.titleEn) || titleZh)
  const summaryZh = stripLocalUserPaths(asTrimmedString(input.summaryZh) || asTrimmedString(input.description))
  const summaryEn = stripLocalUserPaths(asTrimmedString(input.summaryEn) || summaryZh)
  const deliverableZh = stripLocalUserPaths(asTrimmedString(input.deliverableZh))
  const deliverableEn = stripLocalUserPaths(asTrimmedString(input.deliverableEn) || deliverableZh)
  const promptZh = stripLocalUserPaths(
    asString(input.promptZh) || (isPlainRecord(input.context) ? asString(input.context.spacePrompt) : ''),
  )
  const promptEn = stripLocalUserPaths(asString(input.promptEn))

  return {
    schemaVersion: SCENARIO_TEMPLATE_SCHEMA_VERSION,
    id,
    name: stripLocalUserPaths(name),
    category,
    badgeZh: stripLocalUserPaths(asTrimmedString(input.badgeZh)),
    badgeEn: stripLocalUserPaths(asTrimmedString(input.badgeEn)),
    titleZh,
    titleEn,
    summaryZh,
    summaryEn,
    deliverableZh,
    deliverableEn,
    hasHumanGate,
    workspaceTemplate: {
      isolationMode,
      isolationOptions: {
        credentialsPolicy,
      },
      experienceMode,
      keepAlive,
      plugins,
      allowedSkills,
      allowedGroups,
      allowedLocalTools,
      models: {
        allowed: allowedModels,
        defaultModel,
      },
    },
    roles: normalizeRoles(input.roles),
    workspaces: normalizeWorkspaces(input.workspaces),
    secretRefs: sanitizeSecretRefs(input.secretRefs),
    promptZh,
    promptEn,
  }
}

/**
 * Convert a canonical portable template into the object passed to
 * `WorkspaceRegistry.normalizeTemplatePayload` while keeping full scenario metadata.
 */
export function portableTemplateToRegistryPayload(portableInput, extra = {}) {
  const canonical = scenarioToWorkspaceTemplate(portableInput)
  const wt = canonical.workspaceTemplate
  return {
    ...canonical,
    scenarioId: canonical.id,
    description: canonical.summaryZh || canonical.summaryEn || '',
    experienceMode: wt.experienceMode === 'studio' ? 'studio' : 'classic',
    isolationMode: wt.isolationMode === 'isolated' ? 'isolated' : 'normal',
    isolationOptions: {
      credentialsPolicy: wt.isolationOptions?.credentialsPolicy === 'isolated-snapshot'
        ? 'isolated-snapshot'
        : 'layered-ro',
    },
    keepAlive: Boolean(wt.keepAlive),
    plugins: [...wt.plugins],
    allowedSkills: [...wt.allowedSkills],
    allowedGroups: [...wt.allowedGroups],
    allowedLocalTools: [...wt.allowedLocalTools],
    models: {
      allowed: [...wt.models.allowed],
      defaultModel: wt.models.defaultModel,
      allowSubagentOtherModels: false,
      subagentAllowedModels: [],
      defaultParams: {},
    },
    context: {
      spacePrompt: canonical.promptZh || canonical.promptEn || '',
      mandatoryBlocks: [],
      sourceOverrides: {},
    },
    env: {},
    ...extra,
  }
}

function chooseFence(content) {
  let longest = 2
  const matches = String(content || '').match(/`+/g)
  if (matches) {
    for (const m of matches) {
      if (m.length > longest) longest = m.length
    }
  }
  return '`'.repeat(longest + 1)
}

function renderMarkdownTemplate(canonical) {
  const frontmatter = YAML.stringify(canonical, { lineWidth: 0 }).trimEnd()
  const lines = [
    '---',
    frontmatter,
    '---',
    '',
    `# ${canonical.titleZh} (${canonical.titleEn})`,
    '',
    '## 场景说明 / Summary',
    '',
  ]
  if (canonical.summaryZh) lines.push(canonical.summaryZh)
  if (canonical.summaryEn && canonical.summaryEn !== canonical.summaryZh) {
    if (canonical.summaryZh) lines.push('')
    lines.push(canonical.summaryEn)
  }
  lines.push('', '## 角色分工 / Roles', '')
  if (canonical.roles.length === 0) {
    lines.push('- (none)')
  } else {
    for (const role of canonical.roles) {
      lines.push(`- \`${role.id}\`: ${role.labelZh} / ${role.labelEn}`)
    }
  }
  lines.push('', '## 依赖插件 / Plugins', '')
  if (canonical.workspaceTemplate.plugins.length === 0) {
    lines.push('- (none)')
  } else {
    for (const plugin of canonical.workspaceTemplate.plugins) {
      lines.push(`- \`${plugin}\``)
    }
  }
  lines.push('', '## 依赖技能 / Skills', '')
  if (canonical.workspaceTemplate.allowedSkills.length === 0) {
    lines.push('- (none)')
  } else {
    for (const skill of canonical.workspaceTemplate.allowedSkills) {
      lines.push(`- \`${skill}\``)
    }
  }
  lines.push('', '## 交付物 / Deliverable', '')
  if (canonical.deliverableZh) lines.push(canonical.deliverableZh)
  if (canonical.deliverableEn && canonical.deliverableEn !== canonical.deliverableZh) {
    if (canonical.deliverableZh) lines.push('')
    lines.push(canonical.deliverableEn)
  }

  const zhFence = chooseFence(canonical.promptZh)
  lines.push('', '## Prompt (ZH)', '', `${zhFence}text`, canonical.promptZh || '', zhFence)

  const enFence = chooseFence(canonical.promptEn)
  lines.push('', '## Prompt (EN)', '', `${enFence}text`, canonical.promptEn || '', enFence, '')

  return lines.join('\n')
}

export function normalizeExportFormat(rawFormat) {
  const fmt = asTrimmedString(rawFormat).toLowerCase()
  if (!fmt || fmt === 'json') return 'json'
  if (fmt === 'yaml' || fmt === 'yml') return 'yaml'
  if (fmt === 'md' || fmt === 'markdown') return 'md'
  const err = new Error(`unsupported template format: ${rawFormat}`)
  err.statusCode = 400
  err.code = 'unsupported_format'
  throw err
}

/**
 * Serialize any scenario or WorkspaceRegistry template into JSON, YAML, or Markdown with frontmatter.
 */
export function serializeTemplate(template, format = 'json') {
  const fmt = normalizeExportFormat(format)
  const canonical = scenarioToWorkspaceTemplate(template)
  const meta = FORMAT_META[fmt]
  let content
  if (fmt === 'json') {
    content = `${JSON.stringify(canonical, null, 2)}\n`
  } else if (fmt === 'yaml') {
    content = YAML.stringify(canonical, { lineWidth: 0 })
  } else {
    content = renderMarkdownTemplate(canonical)
  }
  return {
    format: fmt,
    filename: `${canonical.id}.${meta.ext}`,
    contentType: meta.contentType,
    content,
    template: canonical,
  }
}

function extractMarkdownSection(body, headingLabel) {
  const normalized = String(body || '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const targetLower = headingLabel.trim().toLowerCase()
  const sectionLines = []
  let inTarget = false
  let fenceChar = ''
  let fenceLen = 0

  for (const line of lines) {
    const fenceMatch = line.match(/^(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const rest = fenceMatch[2]
      if (!fenceChar) {
        fenceChar = marker[0]
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && rest.trim() === '') {
        fenceChar = ''
        fenceLen = 0
      }
      if (inTarget) sectionLines.push(line)
      continue
    }

    if (!fenceChar) {
      const headingMatch = line.match(/^##\s+(.*?)\s*$/)
      if (headingMatch) {
        if (inTarget) break
        if (headingMatch[1].trim().toLowerCase() === targetLower) {
          inTarget = true
          continue
        }
      }
    }

    if (inTarget) sectionLines.push(line)
  }

  if (!inTarget) return ''
  const section = sectionLines.join('\n').trim()
  if (!section) return ''
  const fenced = section.match(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1$/)
  if (fenced) {
    return fenced[2]
  }
  const emptyFenced = section.match(/^(`{3,}|~{3,})[^\n]*\n\1$/)
  if (emptyFenced) {
    return ''
  }
  return section
}

function splitFrontmatter(rawText) {
  const text = rawText.replace(/^\uFEFF/, '')
  const match = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/)
  if (!match) return null
  return { frontmatter: match[1], body: match[2] || '' }
}

function parseJsonStrict(rawText) {
  const parsed = JSON.parse(rawText, (key, val) => {
    if (FORBIDDEN_KEYS.has(key)) {
      const err = new Error(`forbidden key blocked (prototype pollution guard): ${key}`)
      err.statusCode = 400
      err.code = 'forbidden_key'
      throw err
    }
    return val
  })
  return sanitizeRawObject(parsed)
}

function parseYamlStrict(rawText) {
  const doc = YAML.parseDocument(rawText, { uniqueKeys: true })
  if (doc.errors && doc.errors.length > 0) {
    const err = new Error(`invalid YAML template: ${doc.errors[0].message}`)
    err.statusCode = 400
    err.code = 'invalid_yaml'
    throw err
  }
  const checkNode = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node.items)) {
      for (const item of node.items) {
        if (item && item.key !== undefined) {
          const k = typeof item.key.value === 'string' ? item.key.value : String(item.key)
          if (FORBIDDEN_KEYS.has(k)) {
            const err = new Error(`forbidden key blocked (prototype pollution guard): ${k}`)
            err.statusCode = 400
            err.code = 'forbidden_key'
            throw err
          }
          checkNode(item.value)
        } else {
          checkNode(item)
        }
      }
    }
  }
  checkNode(doc.contents)
  return sanitizeRawObject(doc.toJSON())
}

export function detectTemplateFormat(rawText, formatHint = 'auto') {
  const hint = asTrimmedString(formatHint).toLowerCase()
  if (hint && hint !== 'auto') {
    return normalizeExportFormat(hint)
  }
  const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trimStart()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json'
  if (/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.test(trimmed)) {
    const fm = splitFrontmatter(trimmed)
    if (fm && /\n#{1,2}\s+/.test(`\n${fm.body}`)) return 'md'
    if (fm && fm.body.trim().length === 0) return 'yaml'
    return 'md'
  }
  return 'yaml'
}

/**
 * Parse raw JSON / YAML / Markdown-with-frontmatter template text into a
 * validated, sanitized canonical portable template object.
 */
export function parseTemplateText(rawText, formatHint = 'auto') {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    const err = new Error('template content is empty')
    err.statusCode = 400
    err.code = 'empty_template'
    throw err
  }
  const fmt = detectTemplateFormat(rawText, formatHint)
  let rawObj
  if (fmt === 'json') {
    rawObj = parseJsonStrict(rawText)
  } else if (fmt === 'md') {
    const split = splitFrontmatter(rawText)
    if (!split) {
      const err = new Error('markdown template must include YAML frontmatter between --- fences')
      err.statusCode = 400
      err.code = 'invalid_frontmatter'
      throw err
    }
    rawObj = parseYamlStrict(split.frontmatter)
    if (!isPlainRecord(rawObj)) {
      const err = new Error('markdown frontmatter must parse to a YAML object')
      err.statusCode = 400
      err.code = 'invalid_frontmatter'
      throw err
    }
    if (!asString(rawObj.promptZh).trim()) {
      const bodyPromptZh = extractMarkdownSection(split.body, 'Prompt (ZH)')
      if (bodyPromptZh) rawObj.promptZh = bodyPromptZh
    }
    if (!asString(rawObj.promptEn).trim()) {
      const bodyPromptEn = extractMarkdownSection(split.body, 'Prompt (EN)')
      if (bodyPromptEn) rawObj.promptEn = bodyPromptEn
    }
  } else {
    const cleanedYaml = splitFrontmatter(rawText)?.frontmatter ?? rawText
    rawObj = parseYamlStrict(cleanedYaml)
  }

  if (Array.isArray(rawObj)) {
    if (rawObj.length !== 1) {
      const err = new Error('expected a single template object')
      err.statusCode = 400
      err.code = 'invalid_template'
      throw err
    }
    rawObj = rawObj[0]
  }
  if (!isPlainRecord(rawObj)) {
    const err = new Error('parsed template must be an object')
    err.statusCode = 400
    err.code = 'invalid_template'
    throw err
  }
  // Explicitly strip any plaintext env block before normalizing.
  if (Object.hasOwn(rawObj, 'env')) {
    delete rawObj.env
  }
  return scenarioToWorkspaceTemplate(rawObj)
}
