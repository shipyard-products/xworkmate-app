import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { arch as osArch, homedir, hostname, platform as osPlatform, release as osRelease } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import {
  assertZeroSecretsInInventory,
  buildVaultSecretPath,
  normalizeLogicalPath,
  sanitizeGitRemote,
} from './sanitizer.js'
import {
  DEFAULT_VAULT_ENV,
  ENV_INVENTORY_SCHEMA_VERSION,
  type EnvInventoryV1,
  type EnvSecretRefV1,
  type EnvSkillV1,
  type EnvToolV1,
  type EnvWorkspaceV1,
  type RuntimeEdition,
} from './types.js'

const execFileAsync = promisify(execFile)
const EXEC_TIMEOUT_MS = 2_000
const SEMVER_RE = /(\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.]+)?)/

export interface CliToolSpec {
  readonly id: string
  readonly bin: string
  readonly args: readonly string[]
  readonly manager: string
}

/**
 * Strictly allowlisted read-only CLI probes (`id`, `version`, `manager`, `detectedAt` ONLY).
 * Never reads env values, full `$PATH`, or shell history.
 */
export const DEFAULT_CLI_ALLOWLIST: readonly CliToolSpec[] = Object.freeze([
  { id: 'node', bin: 'node', args: ['--version'], manager: 'system' },
  { id: 'pnpm', bin: 'pnpm', args: ['--version'], manager: 'corepack' },
  { id: 'npm', bin: 'npm', args: ['--version'], manager: 'node' },
  { id: 'python3', bin: 'python3', args: ['--version'], manager: 'system' },
  { id: 'go', bin: 'go', args: ['version'], manager: 'system' },
  { id: 'rustc', bin: 'rustc', args: ['--version'], manager: 'rustup' },
  { id: 'cargo', bin: 'cargo', args: ['--version'], manager: 'rustup' },
  { id: 'git', bin: 'git', args: ['--version'], manager: 'system' },
  { id: 'gh', bin: 'gh', args: ['--version'], manager: 'brew' },
  { id: 'docker', bin: 'docker', args: ['--version'], manager: 'system' },
  { id: 'kubectl', bin: 'kubectl', args: ['version', '--client', '--short'], manager: 'system' },
  { id: 'helm', bin: 'helm', args: ['version', '--short'], manager: 'brew' },
  { id: 'mise', bin: 'mise', args: ['--version'], manager: 'mise' },
  { id: 'jq', bin: 'jq', args: ['--version'], manager: 'brew' },
  { id: 'rg', bin: 'rg', args: ['--version'], manager: 'brew' },
  { id: 'uv', bin: 'uv', args: ['--version'], manager: 'uv' },
  { id: 'agy', bin: 'agy', args: ['--version'], manager: 'xworkmate' },
  { id: 'dsh', bin: 'dsh', args: ['--version'], manager: 'xworkmate' },
])

/**
 * Default allowlisted secret key names checked for boolean presence ONLY (never raw values).
 */
export const DEFAULT_SECRET_REF_KEYS: readonly string[] = Object.freeze([
  'OPENAI_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
  'GITHUB_TOKEN',
  'GFEATURE_CLIENT_TOKEN',
  'XWORKMATE_BACKUP_ENCRYPTION_KEY',
  'XWORKMATE_FLAGS_ADMIN_TOKEN',
])

export interface RegisteredWorkspaceInput {
  readonly id?: string
  readonly name?: string
  readonly path: string
  readonly gitRemote?: string
  readonly branch?: string
}

export type ExecCommandFn = (
  bin: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly timeout: number },
) => Promise<{ readonly stdout: string; readonly stderr: string }>

export interface EnvScanOptions {
  readonly edition: RuntimeEdition
  readonly deviceId?: string
  readonly homeDir?: string
  readonly vaultEnv?: string
  readonly tenantId?: string | null
  readonly accountId?: string | null
  readonly cliAllowlist?: readonly CliToolSpec[]
  readonly secretKeys?: readonly string[]
  readonly workspaces?: readonly RegisteredWorkspaceInput[]
  readonly pluginSkillRoots?: readonly string[]
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly execFn?: ExecCommandFn
  readonly now?: () => Date
  readonly knownSecrets?: readonly string[]
}

const defaultExecFn: ExecCommandFn = async (bin, args, options) => {
  const res = await execFileAsync(bin, [...args], {
    cwd: options.cwd,
    timeout: options.timeout,
    maxBuffer: 64 * 1024,
    windowsHide: true,
  })
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  }
}

export function extractVersionString(rawOutput: string): string | null {
  const firstLine = rawOutput.split(/\r?\n/)[0]?.trim() ?? ''
  if (!firstLine) return null
  const match = SEMVER_RE.exec(firstLine)
  return match ? match[1]! : null
}

function parseSkillFrontmatter(content: string): { name?: string; version?: string } {
  if (!content.startsWith('---')) return {}
  const endIdx = content.indexOf('\n---', 3)
  if (endIdx === -1) return {}
  const block = content.slice(3, endIdx)
  let name: string | undefined
  let version: string | undefined
  for (const line of block.split(/\r?\n/)) {
    const m = /^\s*(name|version)\s*:\s*["']?([^"'\r\n#]+)["']?/.exec(line)
    if (!m) continue
    const k = m[1]
    const v = m[2]?.trim()
    if (!v) continue
    if (k === 'name') name = v
    if (k === 'version') version = v
  }
  return { name, version }
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

export async function scanAllowlistedClis(
  specs: readonly CliToolSpec[] = DEFAULT_CLI_ALLOWLIST,
  execFn: ExecCommandFn = defaultExecFn,
  detectedAt: string = new Date().toISOString(),
): Promise<EnvToolV1[]> {
  const tools: EnvToolV1[] = []
  for (const spec of specs) {
    try {
      const { stdout, stderr } = await execFn(spec.bin, spec.args, { timeout: EXEC_TIMEOUT_MS })
      const version = extractVersionString(stdout || stderr)
      if (!version) continue
      tools.push({
        id: spec.id,
        version,
        manager: spec.manager,
        detectedAt,
      })
    } catch {
      // Tool not installed or timed out — skip silently without recording errors/paths.
    }
  }
  return tools.sort((a, b) => a.id.localeCompare(b.id))
}

async function scanSkillsDirectory(
  rootDir: string,
  source: string,
  homeDir: string,
  out: Map<string, EnvSkillV1>,
): Promise<void> {
  if (!existsSync(rootDir)) return
  let entries: import('node:fs').Dirent[]
  try {
    entries = await readdir(rootDir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const skillDir = join(rootDir, entry.name)
    const skillFile = join(skillDir, 'SKILL.md')
    if (!existsSync(skillFile)) continue
    try {
      const content = await readFile(skillFile, 'utf8')
      const meta = parseSkillFrontmatter(content)
      const id = (meta.name || entry.name).trim()
      const logicalPath = normalizeLogicalPath(skillFile, homeDir)
      const sha256 = sha256Hex(content)
      const key = `${source}:${id}`
      if (!out.has(key)) {
        out.set(key, {
          id,
          ...(meta.name ? { name: meta.name } : {}),
          ...(meta.version ? { version: meta.version } : {}),
          source,
          logicalPath,
          sha256,
        })
      }
    } catch {
      // Skip unreadable skill files without leaking contents or paths.
    }
  }
}

export async function scanInstalledSkills(params: {
  readonly homeDir: string
  readonly workspaces: readonly RegisteredWorkspaceInput[]
  readonly pluginSkillRoots?: readonly string[]
}): Promise<EnvSkillV1[]> {
  const skills = new Map<string, EnvSkillV1>()

  // 1. User global skills (`~/.agents/skills/*/SKILL.md`)
  await scanSkillsDirectory(join(params.homeDir, '.agents', 'skills'), 'user-global', params.homeDir, skills)

  // 2. Registered workspace skills (`<workspace>/.agents/skills/*/SKILL.md`)
  for (const ws of params.workspaces) {
    if (!ws.path) continue
    await scanSkillsDirectory(join(ws.path, '.agents', 'skills'), 'workspace', params.homeDir, skills)
  }

  // 3. Installed DSH plugin skills (when supplied)
  for (const pluginRoot of params.pluginSkillRoots ?? []) {
    if (!pluginRoot) continue
    await scanSkillsDirectory(pluginRoot, 'dsh-plugin', params.homeDir, skills)
  }

  return [...skills.values()].sort((a, b) => a.id.localeCompare(b.id) || (a.source ?? '').localeCompare(b.source ?? ''))
}

export async function scanRegisteredWorkspaces(params: {
  readonly workspaces: readonly RegisteredWorkspaceInput[]
  readonly homeDir: string
  readonly execFn: ExecCommandFn
}): Promise<EnvWorkspaceV1[]> {
  const result: EnvWorkspaceV1[] = []
  const seenIds = new Set<string>()

  for (const ws of params.workspaces) {
    if (!ws.path || !ws.path.trim()) continue
    const logicalPath = normalizeLogicalPath(ws.path, params.homeDir)
    const fallbackName = basename(logicalPath) || 'workspace'
    const rawId = (ws.id || ws.name || fallbackName).trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-') || 'workspace'
    const id = seenIds.has(rawId) ? `${rawId}-${seenIds.size + 1}` : rawId
    seenIds.add(id)

    let rawRemote = ws.gitRemote
    let branch = ws.branch

    if (!rawRemote && existsSync(join(ws.path, '.git'))) {
      try {
        const res = await params.execFn('git', ['remote', 'get-url', 'origin'], {
          cwd: ws.path,
          timeout: EXEC_TIMEOUT_MS,
        })
        rawRemote = res.stdout.trim() || undefined
      } catch {
        rawRemote = undefined
      }
    }

    if (!branch && existsSync(join(ws.path, '.git'))) {
      try {
        const res = await params.execFn('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
          cwd: ws.path,
          timeout: EXEC_TIMEOUT_MS,
        })
        const detected = res.stdout.trim()
        branch = detected && detected !== 'HEAD' ? detected : undefined
      } catch {
        branch = undefined
      }
    }

    const sanitizedRemote = sanitizeGitRemote(rawRemote)
    result.push({
      id,
      name: ws.name?.trim() || fallbackName,
      logicalPath,
      ...(sanitizedRemote ? { gitRemote: sanitizedRemote } : {}),
      ...(branch ? { branch } : {}),
    })
  }

  return result.sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * Checks presence of allowlisted secret key names ONLY (boolean `configured`).
 * Raw values are never returned, logged, hashed, or stored.
 */
export function scanSecretKeyPresenceRefs(params: {
  readonly keys?: readonly string[]
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly vaultEnv?: string
  readonly tenantId?: string | null
  readonly accountId?: string | null
}): EnvSecretRefV1[] {
  const keys = params.keys ?? DEFAULT_SECRET_REF_KEYS
  const env = params.env ?? process.env
  const vaultEnv = params.vaultEnv ?? DEFAULT_VAULT_ENV
  const tenantId = params.tenantId ?? 'default'
  const accountId = params.accountId ?? 'default'

  const refs: EnvSecretRefV1[] = []
  const seen = new Set<string>()
  for (const rawKey of keys) {
    const key = rawKey.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const configured = typeof env[key] === 'string' && env[key]!.trim().length > 0
    refs.push({
      key,
      vaultPath: buildVaultSecretPath({
        vaultEnv,
        tenantId,
        accountId,
        key,
      }),
      configured,
    })
  }

  return refs.sort((a, b) => a.key.localeCompare(b.key))
}

function defaultDeviceId(edition: RuntimeEdition): string {
  const digest = createHash('sha256')
    .update(`${edition}:${hostname()}:${osPlatform()}:${osArch()}`)
    .digest('hex')
    .slice(0, 12)
  return `${edition}-${digest}`
}

export async function scanLocalEnvInventory(options: EnvScanOptions): Promise<EnvInventoryV1> {
  const homeDir = options.homeDir ?? homedir()
  const nowIso = (options.now ?? (() => new Date()))().toISOString()
  const execFn = options.execFn ?? defaultExecFn
  const workspaces = options.workspaces ?? []

  const [tools, skills, normalizedWorkspaces] = await Promise.all([
    scanAllowlistedClis(options.cliAllowlist ?? DEFAULT_CLI_ALLOWLIST, execFn, nowIso),
    scanInstalledSkills({
      homeDir,
      workspaces,
      pluginSkillRoots: options.pluginSkillRoots,
    }),
    scanRegisteredWorkspaces({
      workspaces,
      homeDir,
      execFn,
    }),
  ])

  const secretRefs = scanSecretKeyPresenceRefs({
    keys: options.secretKeys ?? DEFAULT_SECRET_REF_KEYS,
    env: options.env ?? process.env,
    vaultEnv: options.vaultEnv ?? DEFAULT_VAULT_ENV,
    tenantId: options.tenantId,
    accountId: options.accountId,
  })

  const inventory: EnvInventoryV1 = {
    schemaVersion: ENV_INVENTORY_SCHEMA_VERSION,
    deviceId: options.deviceId?.trim() || defaultDeviceId(options.edition),
    edition: options.edition,
    platform: osPlatform(),
    arch: osArch(),
    osVersion: osRelease(),
    reportedAt: nowIso,
    tools,
    skills,
    workspaces: normalizedWorkspaces,
    secretRefs,
  }

  return assertZeroSecretsInInventory(inventory, options.knownSecrets ?? [])
}
