#!/usr/bin/env node
/**
 * XWorkmate DSH Distribution Host Launcher.
 *
 * Invoked by Flutter's DshRuntimeSupervisor:
 *   node <runtimeDir>/dist/host.mjs --host 127.0.0.1 --port <port> --profile xworkmate-distro
 *
 * Responsibilities:
 * 1. Prepare $DSH_HOME/profiles/<profileName>/ from bundled profile assets,
 *    preserving user-edited cordis.patch.yml overrides on app upgrades.
 * 2. Link bundled profile/node_modules cleanly so DSH boots instantaneously
 *    without duplicating dependencies into $DSH_HOME.
 * 3. Spawn `@deepseek-ai/dsh` CLI with `--profile <name> --no-open --host <host> --port <port>`.
 */

import { spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const RUNTIME_DIR = resolve(__dirname, '..')
const UNDECIDED_BUILD = 'set this to true or false'
const RETIRED_BUNDLED_PLUGINS = new Set(['@deepseek-ai/dsh-cua-bundle', 'ds-harness-remote'])
export const SUPPORTED_EDITIONS = new Set(['desktop', 'cloud-web'])
export const ADMIN_OPERATOR_ROLES = new Set(['admin', 'operator'])

export function normalizeUserRole(rawRole, rawRoles = []) {
  const candidates = []
  if (typeof rawRole === 'string' && rawRole.trim()) {
    candidates.push(rawRole.trim().toLowerCase())
  }
  if (Array.isArray(rawRoles)) {
    for (const r of rawRoles) {
      if (typeof r === 'string' && r.trim()) {
        candidates.push(r.trim().toLowerCase())
      }
    }
  }
  if (candidates.includes('admin') || candidates.includes('superadmin') || candidates.includes('owner')) {
    return 'admin'
  }
  if (candidates.includes('operator') || candidates.includes('ops')) {
    return 'operator'
  }
  return 'tenant'
}

export function canViewPlugin(plugin, role = 'tenant', edition = 'cloud-web') {
  const normalizedRole = normalizeUserRole(role)
  if (!plugin || typeof plugin !== 'object') {
    return false
  }
  const normalizedEdition = String(edition || 'cloud-web').trim().toLowerCase()
  if (normalizedEdition === 'desktop' && plugin.editionModes?.desktop === 'local-user-and-admin') {
    return true
  }
  if (plugin.tenantReadOnly === true || plugin.visibility === 'tenant-readonly') {
    return true
  }
  if (Array.isArray(plugin.visibleToRoles) && plugin.visibleToRoles.length > 0) {
    return plugin.visibleToRoles.some((r) => String(r).trim().toLowerCase() === normalizedRole)
  }
  if (plugin.visibility === 'admin') {
    return ADMIN_OPERATOR_ROLES.has(normalizedRole)
  }
  return true
}

export function filterPluginsByRole(plugins, role = 'tenant', edition = 'cloud-web') {
  if (!Array.isArray(plugins)) {
    return []
  }
  return plugins.filter((plugin) => canViewPlugin(plugin, role, edition))
}

function isTruthyEnvFlag(value) {
  if (typeof value !== 'string') {
    return false
  }
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true'
}

export function resolveRuntimeEdition(rawValue = process.env.XWORKMATE_RUNTIME_EDITION) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return 'desktop'
  }
  const normalized = String(rawValue).trim().toLowerCase()
  if (!SUPPORTED_EDITIONS.has(normalized)) {
    throw new Error(
      `Invalid XWORKMATE_RUNTIME_EDITION: ${JSON.stringify(rawValue)} (expected 'desktop' or 'cloud-web')`,
    )
  }
  return normalized
}

export function loadEditionConfig(runtimeDir = RUNTIME_DIR, edition = resolveRuntimeEdition()) {
  const manifestPath = join(runtimeDir, 'distro.manifest.json')
  if (!existsSync(manifestPath)) {
    return {
      edition,
      excludedBundles: new Set(),
      disabledEntries: [],
      patchFile: null,
    }
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const rawEdition = manifest?.editions?.[edition]
  if (!rawEdition || typeof rawEdition !== 'object') {
    throw new Error(`distro.manifest.json is missing editions[${JSON.stringify(edition)}]`)
  }
  const excludedBundles = new Set(
    Array.isArray(rawEdition.excludedBundles)
      ? rawEdition.excludedBundles.filter((name) => typeof name === 'string' && name.trim().length > 0)
      : [],
  )
  // Also exclude any bundleLayer=false defaultPlugin explicitly excluded from this edition.
  for (const plugin of manifest.defaultPlugins ?? []) {
    if (
      plugin &&
      typeof plugin.name === 'string' &&
      Array.isArray(plugin.editions) &&
      !plugin.editions.includes(edition)
    ) {
      excludedBundles.add(plugin.name)
    }
  }
  return {
    edition,
    excludedBundles,
    disabledEntries: Array.isArray(rawEdition.disabledEntries) ? [...rawEdition.disabledEntries] : [],
    patchFile: typeof rawEdition.patchFile === 'string' && rawEdition.patchFile.trim().length > 0
      ? rawEdition.patchFile.trim()
      : null,
  }
}

export function parseArgs(argv = process.argv.slice(2)) {
  const opts = {
    host: process.env.DSH_HOST || '127.0.0.1',
    port: Number.parseInt(process.env.DSH_PORT || '19387', 10),
    profile: process.env.DSH_PROFILE || 'xworkmate-distro',
    home: process.env.DSH_HOME?.trim() || '',
    safeMode: isTruthyEnvFlag(process.env.DSH_SAFE_MODE),
    edition: resolveRuntimeEdition(process.env.XWORKMATE_RUNTIME_EDITION),
    publicUrl: process.env.DSH_PUBLIC_URL?.trim() || '',
    trustedHosts: [],
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--host' && next) {
      opts.host = next
      i += 1
    } else if (arg === '--port' && next) {
      opts.port = Number.parseInt(next, 10)
      i += 1
    } else if (arg === '--profile' && next) {
      opts.profile = next
      i += 1
    } else if (arg === '--home' && next) {
      opts.home = next
      i += 1
    } else if (arg === '--edition' && next) {
      opts.edition = resolveRuntimeEdition(next)
      i += 1
    } else if (arg === '--public-url' && next) {
      opts.publicUrl = next
      i += 1
    } else if (arg === '--trusted-host' && next) {
      opts.trustedHosts.push(next)
      i += 1
    } else if (arg === '--safe-mode') {
      opts.safeMode = true
    }
  }

  if (!Number.isInteger(opts.port) || opts.port <= 0 || opts.port > 65535) {
    throw new Error(`Invalid port: ${opts.port}`)
  }
  return opts
}

export function resolveEffectiveProfile(opts) {
  return opts.safeMode ? `${opts.profile}-safe` : opts.profile
}

export function buildDshSpawnEnv(opts, dshHome, baseEnv = process.env) {
  return {
    ...baseEnv,
    DSH_HOME: dshHome,
    DSH_PROFILE: resolveEffectiveProfile(opts),
    XWORKMATE_RUNTIME_EDITION: opts.edition,
  }
}

export function buildDshSpawnArgs(opts, dshBin, extra = {}) {
  const effectiveProfile = resolveEffectiveProfile(opts)
  const args = [
    '--max-http-header-size=131072',
    dshBin,
    '--profile',
    effectiveProfile,
  ]
  // DSH launcher flags (--patch) must precede app flags (--no-open, --host, --port, ...).
  const patchFiles = Array.isArray(extra.patchFiles) ? extra.patchFiles : []
  for (const patchFile of patchFiles) {
    if (typeof patchFile === 'string' && patchFile.trim().length > 0) {
      args.push('--patch', patchFile.trim())
    }
  }
  args.push(
    '--no-open',
    '--host',
    opts.host,
    '--port',
    String(opts.port),
  )
  const publicUrl = extra.publicUrl ?? opts.publicUrl
  if (typeof publicUrl === 'string' && publicUrl.trim().length > 0) {
    args.push('--public-url', publicUrl.trim())
  }
  const trustedHosts = Array.isArray(extra.trustedHosts)
    ? extra.trustedHosts
    : Array.isArray(opts.trustedHosts)
      ? opts.trustedHosts
      : []
  for (const host of trustedHosts) {
    if (typeof host === 'string' && host.trim().length > 0) {
      args.push('--trusted-host', host.trim())
    }
  }
  return args
}

function ensureSymlink(target, linkPath) {
  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink() && readlinkSync(linkPath) === target) {
      return
    }
    rmSync(linkPath, { recursive: true, force: true })
  } catch {
    // Missing path, create below.
  }
  symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
}

function resolveWorkspaceSpecifier(pkgName, spec, bundledNodeModules) {
  if (typeof spec !== 'string' || !spec.startsWith('workspace:') || !bundledNodeModules) {
    return spec
  }
  const candidate = join(bundledNodeModules, ...pkgName.split('/'))
  if (!existsSync(candidate)) {
    return spec
  }
  const resolvedTarget = realpathSync(candidate).replaceAll('\\', '/')
  return `link:${resolvedTarget}`
}

function resolveDependencyMap(deps, bundledNodeModules) {
  const resolved = {}
  if (!deps || typeof deps !== 'object') {
    return resolved
  }
  for (const [key, val] of Object.entries(deps)) {
    resolved[key] = resolveWorkspaceSpecifier(key, val, bundledNodeModules)
  }
  return resolved
}

function buildBundledProfilePackageJson(bundledPkgPath, bundledNodeModules, excludedBundles = new Set()) {
  const bundledPkg = JSON.parse(readFileSync(bundledPkgPath, 'utf8'))
  const rawDeps = resolveDependencyMap(bundledPkg.dependencies, bundledNodeModules)
  const bundledDeps = {}
  for (const [key, val] of Object.entries(rawDeps)) {
    if (!excludedBundles.has(key)) {
      bundledDeps[key] = val
    }
  }
  const bundledBundles = Array.isArray(bundledPkg?.dsh?.profile?.bundles)
    ? bundledPkg.dsh.profile.bundles.filter((name) => !excludedBundles.has(name))
    : []
  return { bundledPkg, bundledDeps, bundledBundles }
}

export function syncProfilePackageJson(
  bundledPkgPath,
  targetPkgPath,
  bundledNodeModules = join(dirname(bundledPkgPath), 'node_modules'),
  options = {},
) {
  const excludedBundles = options?.excludedBundles instanceof Set
    ? options.excludedBundles
    : new Set(Array.isArray(options?.excludedBundles) ? options.excludedBundles : [])
  const { bundledPkg, bundledDeps, bundledBundles } = buildBundledProfilePackageJson(
    bundledPkgPath,
    bundledNodeModules,
    excludedBundles,
  )

  let existingPkg = null
  if (existsSync(targetPkgPath)) {
    try {
      existingPkg = JSON.parse(readFileSync(targetPkgPath, 'utf8'))
    } catch {
      existingPkg = null
    }
  }

  const existingDeps = existingPkg?.dependencies && typeof existingPkg.dependencies === 'object'
    ? existingPkg.dependencies
    : {}
  const extraDeps = {}
  for (const [key, val] of Object.entries(existingDeps)) {
    if (RETIRED_BUNDLED_PLUGINS.has(key) || excludedBundles.has(key)) {
      continue
    }
    if (!Object.hasOwn(bundledDeps, key)) {
      extraDeps[key] = resolveWorkspaceSpecifier(key, val, bundledNodeModules)
    }
  }

  const existingBundles = Array.isArray(existingPkg?.dsh?.profile?.bundles)
    ? existingPkg.dsh.profile.bundles
    : []
  const mergedBundles = [...bundledBundles]
  for (const b of existingBundles) {
    if (
      typeof b === 'string' &&
      !RETIRED_BUNDLED_PLUGINS.has(b) &&
      !excludedBundles.has(b) &&
      !mergedBundles.includes(b)
    ) {
      mergedBundles.push(b)
    }
  }

  const mergedPkg = {
    ...bundledPkg,
    dependencies: {
      ...bundledDeps,
      ...extraDeps,
    },
    dsh: {
      ...(bundledPkg.dsh ?? {}),
      profile: {
        ...(bundledPkg.dsh?.profile ?? {}),
        bundles: mergedBundles,
      },
    },
  }
  writeFileSync(targetPkgPath, JSON.stringify(mergedPkg, null, 2) + '\n', 'utf8')
}

function parseYamlScalar(raw) {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('\\"', '"').replaceAll('\\\\', '\\')
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'")
  }
  return trimmed
}

function parseAllowBuildsEntry(line) {
  const match = /^([ \t]+)((?:"(?:[^"\\]|\\.)+"|'(?:[^']|'')+'|[^:\s][^:]*?))\s*:\s*(.*)$/.exec(line)
  if (!match) {
    return null
  }
  const indent = match[1]
  const key = parseYamlScalar(match[2])
  let rawValue = match[3].trim()
  if (!rawValue.startsWith('"') && !rawValue.startsWith("'")) {
    const commentIndex = rawValue.indexOf(' #')
    if (commentIndex !== -1) {
      rawValue = rawValue.slice(0, commentIndex).trim()
    }
  }
  const value = rawValue === 'true'
    ? true
    : rawValue === 'false'
      ? false
      : parseYamlScalar(rawValue)
  return { indent, key, value }
}

function formatAllowBuildsLine(key, value, indent = '  ') {
  const needsQuotes = /^[@!&#*?|>'"%@`\-]/.test(key) || /[:\s]/.test(key)
  const formattedKey = needsQuotes ? `'${key.replaceAll("'", "''")}'` : key
  return `${indent}${formattedKey}: ${value}`
}

function parseAllowBuildsBlock(text) {
  const lines = text.split(/\r?\n/)
  const entries = new Map()
  let inBlock = false
  for (const line of lines) {
    if (!inBlock) {
      if (/^allowBuilds:\s*(?:#.*)?$/.test(line)) {
        inBlock = true
      }
      continue
    }
    if (line.trim() === '' || /^\s+#/.test(line)) {
      continue
    }
    if (!/^[ \t]+/.test(line)) {
      break
    }
    const parsed = parseAllowBuildsEntry(line)
    if (parsed && typeof parsed.value === 'boolean') {
      entries.set(parsed.key, parsed.value)
    }
  }
  return entries
}

export function syncProfileAllowBuilds(sourceWorkspaceYamlPath, targetWorkspaceYamlPath) {
  if (!existsSync(sourceWorkspaceYamlPath)) {
    return
  }
  const bundledAllowBuilds = parseAllowBuildsBlock(readFileSync(sourceWorkspaceYamlPath, 'utf8'))
  if (bundledAllowBuilds.size === 0) {
    return
  }

  const renderBlock = () => [
    'allowBuilds:',
    ...[...bundledAllowBuilds.entries()].map(([key, val]) => formatAllowBuildsLine(key, val)),
  ]

  if (!existsSync(targetWorkspaceYamlPath)) {
    writeFileSync(targetWorkspaceYamlPath, renderBlock().join('\n') + '\n', 'utf8')
    return
  }

  const existingText = readFileSync(targetWorkspaceYamlPath, 'utf8')
  const trimmedExisting = existingText.trim()
  if (trimmedExisting === '' || trimmedExisting === '{}') {
    writeFileSync(targetWorkspaceYamlPath, renderBlock().join('\n') + '\n', 'utf8')
    return
  }

  const lines = existingText.replace(/\r?\n$/, '').split(/\r?\n/)
  const blockStart = lines.findIndex((line) => /^allowBuilds:\s*(?:#.*)?$/.test(line))

  if (blockStart === -1) {
    const nextText = `${lines.join('\n')}\n${renderBlock().join('\n')}\n`
    if (nextText !== existingText) {
      writeFileSync(targetWorkspaceYamlPath, nextText, 'utf8')
    }
    return
  }

  let blockEnd = blockStart + 1
  let blockIndent = '  '
  const existingKeys = new Map()
  while (blockEnd < lines.length) {
    const line = lines[blockEnd]
    if (line.trim() === '' || /^\s+#/.test(line)) {
      blockEnd += 1
      continue
    }
    if (!/^[ \t]+/.test(line)) {
      break
    }
    const parsed = parseAllowBuildsEntry(line)
    if (parsed) {
      blockIndent = parsed.indent
      existingKeys.set(parsed.key, { index: blockEnd, value: parsed.value })
    }
    blockEnd += 1
  }

  let insertPos = blockEnd
  while (insertPos > blockStart + 1 && lines[insertPos - 1].trim() === '') {
    insertPos -= 1
  }

  const additions = []
  for (const [key, allowed] of bundledAllowBuilds.entries()) {
    const existing = existingKeys.get(key)
    if (!existing) {
      additions.push(formatAllowBuildsLine(key, allowed, blockIndent))
    } else if (existing.value === UNDECIDED_BUILD) {
      lines[existing.index] = formatAllowBuildsLine(key, allowed, blockIndent)
    }
  }

  if (additions.length > 0) {
    lines.splice(insertPos, 0, ...additions)
  }

  const nextText = `${lines.join('\n')}\n`
  if (nextText !== existingText) {
    writeFileSync(targetWorkspaceYamlPath, nextText, 'utf8')
  }
}

export function syncProfileNodeModules(bundledNodeModules, targetNodeModules) {
  try {
    const st = lstatSync(targetNodeModules)
    if (st.isSymbolicLink()) {
      rmSync(targetNodeModules, { recursive: true, force: true })
    }
  } catch {
    // Missing directory, create below.
  }
  mkdirSync(targetNodeModules, { recursive: true })

  for (const entry of readdirSync(bundledNodeModules, { withFileTypes: true })) {
    const srcEntry = join(bundledNodeModules, entry.name)
    const dstEntry = join(targetNodeModules, entry.name)
    if (entry.name === '.bin' && entry.isDirectory()) {
      // Keep .bin as a real directory with copied shims so runtime installs
      // in $DSH_HOME never write back into the read-only bundled .app tree.
      try {
        const dstStat = lstatSync(dstEntry)
        if (dstStat.isSymbolicLink() || !dstStat.isDirectory()) {
          rmSync(dstEntry, { recursive: true, force: true })
        }
      } catch {
        // Missing .bin directory, create below.
      }
      mkdirSync(dstEntry, { recursive: true })
      for (const binEntry of readdirSync(srcEntry, { withFileTypes: true })) {
        if (binEntry.isDirectory()) {
          continue
        }
        const srcBin = join(srcEntry, binEntry.name)
        const dstBin = join(dstEntry, binEntry.name)
        let dstExists = false
        try {
          lstatSync(dstBin)
          dstExists = true
        } catch {
          dstExists = false
        }
        if (!dstExists && existsSync(srcBin)) {
          copyFileSync(srcBin, dstBin)
        }
      }
    } else if (entry.name.startsWith('@') && entry.isDirectory()) {
      try {
        const dstStat = lstatSync(dstEntry)
        if (dstStat.isSymbolicLink()) {
          rmSync(dstEntry, { recursive: true, force: true })
        }
      } catch {
        // Missing scope directory.
      }
      mkdirSync(dstEntry, { recursive: true })
      for (const scoped of readdirSync(srcEntry, { withFileTypes: true })) {
        ensureSymlink(join(srcEntry, scoped.name), join(dstEntry, scoped.name))
      }
    } else {
      ensureSymlink(srcEntry, dstEntry)
    }
  }
}

function resolveBundledProfilePaths(runtimeDir) {
  const bundledProfileDir = join(runtimeDir, 'profile')
  const bundledPkgJson = join(bundledProfileDir, 'package.json')
  const bundledCordisYml = join(bundledProfileDir, 'cordis.yml')
  const bundledPatchYml = join(bundledProfileDir, 'cordis.patch.yml')
  const bundledCompatJson = join(bundledProfileDir, 'compatibility.json')
  const bundledNodeModules = join(bundledProfileDir, 'node_modules')
  const bundledWorkspaceYaml = join(runtimeDir, 'pnpm-workspace.yaml')

  if (!existsSync(bundledPkgJson) || !existsSync(bundledNodeModules)) {
    throw new Error(`Bundled profile is incomplete under ${bundledProfileDir}`)
  }

  return {
    bundledProfileDir,
    bundledPkgJson,
    bundledCordisYml,
    bundledPatchYml,
    bundledCompatJson,
    bundledNodeModules,
    bundledWorkspaceYaml,
  }
}

export function resolveProfilePatchFiles(profileDir, editionConfig) {
  if (!editionConfig?.patchFile) {
    return []
  }
  const target = join(profileDir, editionConfig.patchFile)
  return existsSync(target) ? [target] : []
}

export function ensureProfileBootReady(dshHome, profileName, runtimeDir = RUNTIME_DIR, options = {}) {
  const {
    bundledProfileDir,
    bundledPkgJson,
    bundledCordisYml,
    bundledPatchYml,
    bundledCompatJson,
    bundledNodeModules,
    bundledWorkspaceYaml,
  } = resolveBundledProfilePaths(runtimeDir)

  const edition = options?.edition ? resolveRuntimeEdition(options.edition) : resolveRuntimeEdition()
  const editionConfig = loadEditionConfig(runtimeDir, edition)

  const targetProfileDir = join(dshHome, 'profiles', profileName)
  mkdirSync(targetProfileDir, { recursive: true })

  // Keep bundled dependency closure synchronized for the active edition while
  // preserving user-installed optional plugins in package.json, node_modules, and cordis.patch.yml.
  syncProfilePackageJson(
    bundledPkgJson,
    join(targetProfileDir, 'package.json'),
    bundledNodeModules,
    { excludedBundles: editionConfig.excludedBundles },
  )
  syncProfileAllowBuilds(
    bundledWorkspaceYaml,
    join(targetProfileDir, 'pnpm-workspace.yaml'),
  )
  if (existsSync(bundledCordisYml)) {
    copyFileSync(bundledCordisYml, join(targetProfileDir, 'cordis.yml'))
  }
  if (existsSync(bundledCompatJson)) {
    copyFileSync(bundledCompatJson, join(targetProfileDir, 'compatibility.json'))
  }
  const targetPatchYml = join(targetProfileDir, 'cordis.patch.yml')
  if (!existsSync(targetPatchYml) && existsSync(bundledPatchYml)) {
    copyFileSync(bundledPatchYml, targetPatchYml)
  }
  if (editionConfig.patchFile) {
    const bundledEditionPatch = join(bundledProfileDir, editionConfig.patchFile)
    if (existsSync(bundledEditionPatch)) {
      copyFileSync(bundledEditionPatch, join(targetProfileDir, editionConfig.patchFile))
    }
  }

  syncProfileNodeModules(bundledNodeModules, join(targetProfileDir, 'node_modules'))
  return targetProfileDir
}

export function ensureSafeModeProfile(dshHome, profileName, runtimeDir = RUNTIME_DIR) {
  const {
    bundledPkgJson,
    bundledCordisYml,
    bundledCompatJson,
    bundledNodeModules,
    bundledWorkspaceYaml,
  } = resolveBundledProfilePaths(runtimeDir)

  const safeProfileDir = join(dshHome, 'profiles', `${profileName}-safe`)
  mkdirSync(safeProfileDir, { recursive: true })

  const { bundledPkg, bundledDeps, bundledBundles } = buildBundledProfilePackageJson(
    bundledPkgJson,
    bundledNodeModules,
  )
  const safePkg = {
    ...bundledPkg,
    dependencies: bundledDeps,
    dsh: {
      ...(bundledPkg.dsh ?? {}),
      profile: {
        ...(bundledPkg.dsh?.profile ?? {}),
        bundles: bundledBundles,
      },
    },
  }
  writeFileSync(join(safeProfileDir, 'package.json'), JSON.stringify(safePkg, null, 2) + '\n', 'utf8')

  const safeWorkspaceYaml = join(safeProfileDir, 'pnpm-workspace.yaml')
  rmSync(safeWorkspaceYaml, { force: true })
  syncProfileAllowBuilds(bundledWorkspaceYaml, safeWorkspaceYaml)

  if (existsSync(bundledCordisYml)) {
    copyFileSync(bundledCordisYml, join(safeProfileDir, 'cordis.yml'))
  }
  if (existsSync(bundledCompatJson)) {
    copyFileSync(bundledCompatJson, join(safeProfileDir, 'compatibility.json'))
  }
  writeFileSync(join(safeProfileDir, 'cordis.patch.yml'), '[]\n', 'utf8')

  const safeNodeModules = join(safeProfileDir, 'node_modules')
  rmSync(safeNodeModules, { recursive: true, force: true })
  syncProfileNodeModules(bundledNodeModules, safeNodeModules)
  return safeProfileDir
}

function isDirectExecution() {
  if (!process.argv[1]) {
    return false
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))
  } catch {
    return false
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const dshHome = opts.home || join(homedir(), '.xworkmate')
  mkdirSync(dshHome, { recursive: true })

  const editionConfig = loadEditionConfig(RUNTIME_DIR, opts.edition)
  const profileDir = opts.safeMode
    ? ensureSafeModeProfile(dshHome, opts.profile)
    : ensureProfileBootReady(dshHome, opts.profile, RUNTIME_DIR, { edition: opts.edition })
  const dshBin = join(RUNTIME_DIR, 'profile', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (!existsSync(dshBin)) {
    throw new Error(`Bundled @deepseek-ai/dsh CLI not found at ${dshBin}`)
  }

  const patchFiles = opts.safeMode ? [] : resolveProfilePatchFiles(profileDir, editionConfig)

  const child = spawn(
    process.execPath,
    buildDshSpawnArgs(opts, dshBin, { patchFiles }),
    {
      cwd: profileDir,
      stdio: 'inherit',
      env: buildDshSpawnEnv(opts, dshHome),
    },
  )

  const forwardSignal = (signal) => {
    if (!child.killed) {
      child.kill(signal)
    }
  }
  process.on('SIGINT', () => forwardSignal('SIGINT'))
  process.on('SIGTERM', () => forwardSignal('SIGTERM'))

  child.on('error', (error) => {
    console.error(`[xworkmate-dsh-host] Failed to spawn dsh: ${error.message}`)
    process.exit(1)
  })
  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal)
      return
    }
    process.exit(code ?? 0)
  })
}

if (isDirectExecution()) {
  try {
    main()
  } catch (error) {
    console.error(`[xworkmate-dsh-host] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
