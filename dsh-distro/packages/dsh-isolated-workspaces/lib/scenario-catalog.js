/**
 * Per-tenant Scenario Catalog persistence and automatic seeding.
 *
 * - Seeds curated scenarios from `dsh-distro/docs/scenarios/*.scenario.json` (plus any
 *   caller-supplied `seedTemplates`) automatically and idempotently without manual import.
 * - On Cloud Web (`tenantScope.enforceRoot === true`), persists strictly under
 *   `<tenantRoot>/scenarios/catalog.json` (i.e. `/mnt/xworkmate/tenants/<tenantId>/<accountId>/scenarios/catalog.json`).
 * - On Desktop without tenantScope, persists under `<mainHome>/plugin-data/dsh-isolated-workspaces/scenarios.json`.
 * - Every scenario click/launch can auto-bind to the tenant's active/default workspace.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDir, lossless, writeJsonAtomic } from './fs-utils.js'
import { workspacesDataRoot } from './paths.js'
import { parseTemplateText, scenarioToWorkspaceTemplate } from './scenario-format.js'
import { assertPathWithinTenant } from './tenant-workspace.js'

const CATALOG_VERSION = 1
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/** Default directory containing bundled `*.scenario.json` definitions. */
export const DEFAULT_DOCS_SCENARIOS_DIR = path.resolve(__dirname, '../../../docs/scenarios')

function assertSafeLocalFile(root, filePath) {
  let cur = path.resolve(root)
  const rel = path.relative(cur, path.resolve(filePath))
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('scenario catalog path escape blocked')
  }
  const parts = rel ? rel.split(path.sep) : []
  for (const part of ['', ...parts]) {
    cur = part ? path.join(cur, part) : cur
    const st = fs.lstatSync(cur, { throwIfNoEntry: false })
    if (st?.isSymbolicLink() || (st?.isFile() && st.nlink !== 1)) {
      throw new Error('scenario catalog path contains unsafe link')
    }
  }
}

export function scenarioCatalogFilePath(mainHome, tenantScope = null) {
  if (tenantScope && tenantScope.scenariosRoot) {
    const scenariosRoot = path.resolve(tenantScope.scenariosRoot)
    return assertPathWithinTenant(scenariosRoot, path.join(scenariosRoot, 'catalog.json'))
  }
  return path.join(workspacesDataRoot(mainHome), 'scenarios.json')
}

const SCENARIO_DOC_SUFFIXES = ['.scenario.yaml', '.scenario.yml', '.scenario.md', '.scenario.json']

function scenarioDocFormatPriority(filename) {
  for (let i = 0; i < SCENARIO_DOC_SUFFIXES.length; i++) {
    if (filename.endsWith(SCENARIO_DOC_SUFFIXES[i])) return i
  }
  return -1
}

export function loadCuratedScenarioDocs(docsDir = DEFAULT_DOCS_SCENARIOS_DIR) {
  const resolved = path.resolve(docsDir)
  if (!fs.existsSync(resolved)) return []
  let entries = []
  try {
    entries = fs.readdirSync(resolved, { withFileTypes: true })
  } catch {
    return []
  }
  const candidates = entries
    .filter((entry) => entry.isFile() && scenarioDocFormatPriority(entry.name) >= 0)
    .sort((a, b) => {
      const pa = scenarioDocFormatPriority(a.name)
      const pb = scenarioDocFormatPriority(b.name)
      return pa !== pb ? pa - pb : a.name.localeCompare(b.name)
    })
  const byId = new Map()
  for (const entry of candidates) {
    const full = path.join(resolved, entry.name)
    try {
      const rawText = fs.readFileSync(full, 'utf8')
      const formatHint = entry.name.endsWith('.json')
        ? 'json'
        : (entry.name.endsWith('.md') ? 'md' : 'yaml')
      const parsed = parseTemplateText(rawText, formatHint)
      if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string' || !parsed.id.trim()) {
        continue
      }
      const id = parsed.id.trim()
      if (byId.has(id)) continue
      const recommendedPlugins = parsed.workspaceTemplate.plugins.map((pid) => ({ id: pid, label: pid }))
      const requiredSkills = parsed.workspaceTemplate.allowedSkills.map((sid) => ({ id: sid, label: sid }))
      byId.set(id, {
        ...parsed,
        id,
        recommendedPlugins,
        requiredSkills,
        source: 'curated',
      })
    } catch {
      // Skip malformed doc file instead of breaking tenant startup.
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

function normalizeScenarioRecord(raw, tenantScope, sourceFallback = 'custom') {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid scenario record')
  }
  const id = String(raw.id || '').trim()
  if (!id || id === '__proto__' || id.length > 128 || /[\u0000-\u001f/\\]/.test(id)) {
    throw new Error(`invalid scenario id: ${String(raw.id || '')}`)
  }
  const now = new Date().toISOString()
  const canonical = (raw.workspaceTemplate || raw.schemaVersion === 1)
    ? scenarioToWorkspaceTemplate({ ...raw, id })
    : null
  const recommendedPlugins = Array.isArray(raw.recommendedPlugins)
    ? raw.recommendedPlugins
    : (canonical ? canonical.workspaceTemplate.plugins.map((pid) => ({ id: pid, label: pid })) : [])
  const requiredSkills = Array.isArray(raw.requiredSkills)
    ? raw.requiredSkills
    : (canonical ? canonical.workspaceTemplate.allowedSkills.map((sid) => ({ id: sid, label: sid })) : [])
  return lossless({
    id,
    category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : 'engineering',
    badgeZh: typeof raw.badgeZh === 'string' ? raw.badgeZh : '',
    badgeEn: typeof raw.badgeEn === 'string' ? raw.badgeEn : '',
    titleZh: typeof raw.titleZh === 'string' && raw.titleZh.trim() ? raw.titleZh.trim() : id,
    titleEn: typeof raw.titleEn === 'string' && raw.titleEn.trim() ? raw.titleEn.trim() : (typeof raw.titleZh === 'string' ? raw.titleZh : id),
    summaryZh: typeof raw.summaryZh === 'string' ? raw.summaryZh : '',
    summaryEn: typeof raw.summaryEn === 'string' ? raw.summaryEn : '',
    deliverableZh: typeof raw.deliverableZh === 'string' ? raw.deliverableZh : '',
    deliverableEn: typeof raw.deliverableEn === 'string' ? raw.deliverableEn : '',
    hasHumanGate: raw.hasHumanGate === true,
    ...(canonical ? {
      schemaVersion: canonical.schemaVersion,
      workspaceTemplate: canonical.workspaceTemplate,
      secretRefs: canonical.secretRefs,
    } : {}),
    roles: Array.isArray(raw.roles) ? raw.roles : [],
    recommendedPlugins,
    requiredSkills,
    workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
    promptZh: typeof raw.promptZh === 'string' ? raw.promptZh : '',
    promptEn: typeof raw.promptEn === 'string' ? raw.promptEn : '',
    source: raw.source === 'curated' || raw.source === 'plugin' ? raw.source : sourceFallback,
    boundWorkspaceId: typeof raw.boundWorkspaceId === 'string' && raw.boundWorkspaceId.trim()
      ? raw.boundWorkspaceId.trim()
      : null,
    boundWorkspaceName: typeof raw.boundWorkspaceName === 'string' && raw.boundWorkspaceName.trim()
      ? raw.boundWorkspaceName.trim()
      : null,
    boundWorkspaceDir: typeof raw.boundWorkspaceDir === 'string' && raw.boundWorkspaceDir.trim()
      ? raw.boundWorkspaceDir.trim()
      : null,
    ...(tenantScope?.tenantId ? { tenantId: tenantScope.tenantId } : {}),
    ...(tenantScope?.accountId ? { accountId: tenantScope.accountId } : {}),
    seededAt: typeof raw.seededAt === 'string' ? raw.seededAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
  })
}

export class ScenarioCatalogStore {
  /**
   * @param {object} opts
   * @param {string} opts.mainHome
   * @param {object | null} [opts.tenantScope]
   * @param {string} [opts.docsDir]
   * @param {object[]} [opts.seedTemplates]
   */
  constructor(opts = {}) {
    this.tenantScope = opts.tenantScope || null
    this.mainHome = path.resolve(opts.mainHome || opts.tenantScope?.scenariosRoot || process.cwd())
    this.docsDir = opts.docsDir || DEFAULT_DOCS_SCENARIOS_DIR
    this.extraSeeds = Array.isArray(opts.seedTemplates) ? opts.seedTemplates : []
    this.filePath = scenarioCatalogFilePath(this.mainHome, this.tenantScope)
    this.storageRoot = this.tenantScope?.scenariosRoot ? path.dirname(this.filePath) : this.mainHome
  }

  _matchesScope(rec) {
    if (!this.tenantScope) return true
    if (rec.tenantId && rec.tenantId !== this.tenantScope.tenantId) return false
    if (rec.accountId && rec.accountId !== this.tenantScope.accountId) return false
    return true
  }

  load() {
    assertSafeLocalFile(this.storageRoot, this.filePath)
    if (!fs.lstatSync(this.filePath, { throwIfNoEntry: false })) {
      return {
        version: CATALOG_VERSION,
        tenantId: this.tenantScope?.tenantId || null,
        accountId: this.tenantScope?.accountId || null,
        seededAt: null,
        updatedAt: null,
        scenarios: {},
      }
    }
    const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid scenario catalog JSON')
    }
    const scenarios = {}
    if (raw.scenarios && typeof raw.scenarios === 'object' && !Array.isArray(raw.scenarios)) {
      for (const [id, rec] of Object.entries(raw.scenarios)) {
        if (!rec || typeof rec !== 'object') continue
        if (!this._matchesScope(rec)) continue
        scenarios[id] = normalizeScenarioRecord({ ...rec, id }, this.tenantScope, rec.source || 'custom')
      }
    }
    return {
      version: CATALOG_VERSION,
      tenantId: this.tenantScope?.tenantId || raw.tenantId || null,
      accountId: this.tenantScope?.accountId || raw.accountId || null,
      seededAt: raw.seededAt || null,
      updatedAt: raw.updatedAt || null,
      scenarios,
    }
  }

  save(doc) {
    assertSafeLocalFile(this.storageRoot, this.filePath)
    ensureDir(path.dirname(this.filePath))
    const payload = lossless({
      version: CATALOG_VERSION,
      tenantId: this.tenantScope?.tenantId || null,
      accountId: this.tenantScope?.accountId || null,
      seededAt: doc.seededAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      scenarios: doc.scenarios || {},
    })
    writeJsonAtomic(this.filePath, payload)
    return payload
  }

  /**
   * Idempotently seeds bundled `*.scenario.json` docs into this tenant's catalog
   * without overwriting customized entries or bindings.
   */
  ensureSeeded({ defaultWorkspace = null } = {}) {
    const doc = this.load()
    const seeds = [...loadCuratedScenarioDocs(this.docsDir), ...this.extraSeeds]
    let changed = false
    let seededCount = 0
    const now = new Date().toISOString()

    for (const seed of seeds) {
      if (!seed || typeof seed.id !== 'string' || !seed.id.trim()) continue
      const id = seed.id.trim()
      if (!Object.hasOwn(doc.scenarios, id)) {
        doc.scenarios[id] = normalizeScenarioRecord(
          {
            ...seed,
            id,
            source: 'curated',
            boundWorkspaceId: defaultWorkspace?.id || null,
            boundWorkspaceName: defaultWorkspace?.name || null,
            boundWorkspaceDir: defaultWorkspace?.primaryDir || null,
            seededAt: now,
            updatedAt: now,
          },
          this.tenantScope,
          'curated',
        )
        changed = true
        seededCount += 1
      } else if (defaultWorkspace && !doc.scenarios[id].boundWorkspaceId) {
        doc.scenarios[id].boundWorkspaceId = defaultWorkspace.id
        doc.scenarios[id].boundWorkspaceName = defaultWorkspace.name || defaultWorkspace.id
        doc.scenarios[id].boundWorkspaceDir = defaultWorkspace.primaryDir || null
        doc.scenarios[id].updatedAt = now
        changed = true
      }
    }

    if (!doc.seededAt && (changed || seeds.length === 0)) {
      doc.seededAt = now
      changed = true
    }

    if (changed) {
      this.save(doc)
    }

    return {
      seeded: seededCount > 0,
      seededCount,
      scenarios: this.list(),
    }
  }

  list() {
    const doc = this.load()
    return Object.values(doc.scenarios)
      .filter((rec) => this._matchesScope(rec))
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  get(scenarioId) {
    const id = String(scenarioId || '').trim()
    if (!id) return null
    const doc = this.load()
    const rec = Object.hasOwn(doc.scenarios, id) ? doc.scenarios[id] : null
    if (!rec || !this._matchesScope(rec)) return null
    return rec
  }

  upsertCustom(input) {
    const doc = this.load()
    const normalized = normalizeScenarioRecord(
      { ...input, source: 'custom', updatedAt: new Date().toISOString() },
      this.tenantScope,
      'custom',
    )
    doc.scenarios[normalized.id] = normalized
    this.save(doc)
    return normalized
  }

  /**
   * Binds a scenario template to the caller's active/default workspace.
   * Rejects cross-tenant workspace objects with 403 `cross_tenant_forbidden`.
   */
  bindToWorkspace(scenarioId, workspace) {
    const id = String(scenarioId || '').trim()
    if (!id) throw new Error('missing scenarioId')
    if (!workspace || typeof workspace.id !== 'string' || !workspace.id.trim()) {
      throw new Error('missing workspace to bind scenario')
    }
    if (this.tenantScope) {
      if (
        (workspace.tenantId && workspace.tenantId !== this.tenantScope.tenantId)
        || (workspace.accountId && workspace.accountId !== this.tenantScope.accountId)
      ) {
        const err = new Error('cross_tenant_forbidden: cannot bind scenario to another tenant workspace')
        err.statusCode = 403
        err.code = 'cross_tenant_forbidden'
        throw err
      }
    }

    const doc = this.load()
    let rec = Object.hasOwn(doc.scenarios, id) ? doc.scenarios[id] : null
    if (!rec) {
      // Allow binding a built-in UI curated scenario ID even before it exists in docsDir.
      rec = normalizeScenarioRecord(
        { id, titleZh: id, titleEn: id, source: 'curated' },
        this.tenantScope,
        'curated',
      )
    }
    const updated = normalizeScenarioRecord(
      {
        ...rec,
        boundWorkspaceId: workspace.id,
        boundWorkspaceName: workspace.name || workspace.id,
        boundWorkspaceDir: workspace.primaryDir || null,
        updatedAt: new Date().toISOString(),
      },
      this.tenantScope,
      rec.source || 'curated',
    )
    doc.scenarios[id] = updated
    this.save(doc)
    return updated
  }
}
