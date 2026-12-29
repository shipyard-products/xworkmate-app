import { spawn } from 'node:child_process'
import { isAbsolute, normalize } from 'node:path'
import { EnvSyncError, redactSecrets, resolveUserScopedMiseRoot } from './sanitizer.js'
import {
  DEFAULT_PLAYBOOKS_REPO_URL,
  DEFAULT_WINDOWS_RECONCILE_SCRIPT,
  type EnvPlatform,
  type RuntimeEdition,
} from './types.js'

const DEFAULT_RECONCILE_TIMEOUT_MS = 180_000
const MAX_CAPTURE_BYTES = 128 * 1024
const SAFE_SCRIPT_PATH_RE = /^[A-Za-z0-9._/\\-]+$/
const FORBIDDEN_ARGS = new Set([
  'sudo',
  '--become',
  '-b',
  '--ask-become-pass',
  '-K',
  'apt',
  'apt-get',
  'dnf',
  'yum',
  'sh',
  '-c',
  'bash',
  'cmd',
  'cmd.exe',
  'powershell',
  'eval',
])
const SAFE_TOOL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const SAFE_SKILL_ID_RE = /^[a-z0-9@][a-z0-9._/-]{0,127}$/i

export interface ReconcileInvocation {
  readonly bin: 'ansible-pull' | 'pwsh'
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly displayCommand: string
  readonly platform: EnvPlatform
  readonly edition: RuntimeEdition
  readonly dryRun: boolean
  readonly sudoRequired: false
  readonly miseRoot?: string
}

export interface ReconcileSpawnInput {
  readonly bin: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly timeoutMs: number
}

export interface ReconcileSpawnOutput {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export type ReconcileSpawnFn = (input: ReconcileSpawnInput) => Promise<ReconcileSpawnOutput>

export function normalizePlatform(raw: string | undefined = process.platform): EnvPlatform {
  const lower = (raw ?? '').trim().toLowerCase()
  if (lower === 'darwin' || lower === 'macos') return 'darwin'
  if (lower === 'win32' || lower === 'windows') return 'windows'
  return 'linux'
}

function assertValidPlaybooksRepoUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed || /[\s\0;&|`$<>]/.test(trimmed)) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_reconcile_repo',
      message: 'Playbooks repository URL contains invalid characters',
    })
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_reconcile_repo',
      message: 'Playbooks repository URL must be a valid HTTPS URL',
    })
  }
  if (parsed.protocol !== 'https:') {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'insecure_reconcile_repo',
      message: 'Playbooks repository URL must use https://',
    })
  }
  if (parsed.username || parsed.password) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'credentialed_git_remote',
      message: 'Playbooks repository URL must not embed credentials',
    })
  }
  return parsed.toString()
}

function assertValidWindowsScriptPath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes('\0') || !SAFE_SCRIPT_PATH_RE.test(trimmed)) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_reconcile_script',
      message: 'Windows reconcile script path contains invalid characters',
    })
  }
  const normalized = normalize(trimmed).replace(/\\/g, '/')
  if (normalized.split('/').some((seg) => seg === '..')) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_reconcile_script',
      message: 'Windows reconcile script path must not contain ".." segments',
    })
  }
  if (!normalized.toLowerCase().endsWith('.ps1')) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_reconcile_script',
      message: 'Windows reconcile script must end with .ps1',
    })
  }
  return trimmed
}

function sanitizeIdList(raw: readonly string[] | undefined, pattern: RegExp): string[] {
  if (!raw || raw.length === 0) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const trimmed = item.trim()
    if (!trimmed || !pattern.test(trimmed) || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out.sort((a, b) => a.localeCompare(b))
}

/**
 * Ensures only allowlisted reconciler binaries and zero privilege-escalation /
 * shell-interpreter flags ever reach `spawn(..., { shell: false })`.
 */
export function assertSafeReconcileArgs(bin: string, args: readonly string[]): void {
  if (bin !== 'ansible-pull' && bin !== 'pwsh') {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'forbidden_reconcile_binary',
      message: `Disallowed reconciler binary "${bin}"`,
    })
  }
  for (const arg of args) {
    if (arg.includes('\0')) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'forbidden_reconcile_arg',
        message: 'Reconciler arguments must not contain null bytes',
      })
    }
    const lower = arg.trim().toLowerCase()
    if (
      lower === 'sudo'
      || lower === '-b'
      || lower === '-k'
      || lower.startsWith('--become')
      || lower.startsWith('--ask-become')
    ) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'adr03_sudo_forbidden',
        message: 'ADR-03 forbids privilege escalation flags in env reconciliation',
      })
    }
    if (FORBIDDEN_ARGS.has(lower)) {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'forbidden_reconcile_arg',
        message: `Forbidden reconciler argument "${arg}" blocked by security policy`,
      })
    }
  }
}

export interface BuildReconcileInvocationParams {
  readonly platform: EnvPlatform
  readonly edition: RuntimeEdition
  readonly dryRun: boolean
  readonly tenantId?: string | null
  readonly accountId?: string | null
  readonly miseRootOverride?: string | null
  readonly playbooksRepoUrl?: string
  readonly windowsScriptPath?: string
  readonly toolIds?: readonly string[]
  readonly skillIds?: readonly string[]
  readonly pluginIds?: readonly string[]
}

/**
 * Pure builder producing an allowlisted argv array for local environment reconciliation.
 * Never constructs a shell command string for execution; on Linux / Cloud-Web enforces
 * ADR-03 zero-`sudo` and tenant-scoped `miseRoot`.
 */
export function buildAllowlistedReconcileInvocation(
  params: BuildReconcileInvocationParams,
): ReconcileInvocation {
  const safeTools = sanitizeIdList(params.toolIds, SAFE_TOOL_ID_RE)
  const safeSkills = sanitizeIdList(params.skillIds, SAFE_SKILL_ID_RE)
  const safePlugins = sanitizeIdList(params.pluginIds, SAFE_SKILL_ID_RE)

  if (params.platform === 'windows') {
    if (params.edition === 'cloud-web') {
      throw new EnvSyncError({
        statusCode: 400,
        errorCode: 'unsupported_platform_edition',
        message: 'Cloud-Web edition only supports Linux user-scoped reconciliation',
      })
    }
    const scriptPath = assertValidWindowsScriptPath(
      params.windowsScriptPath ?? DEFAULT_WINDOWS_RECONCILE_SCRIPT,
    )
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      scriptPath,
      params.dryRun ? '-DryRun' : '-AllowApply',
    ]
    assertSafeReconcileArgs('pwsh', args)
    return {
      bin: 'pwsh',
      args,
      env: {},
      displayCommand: `pwsh ${args.join(' ')}`,
      platform: 'windows',
      edition: params.edition,
      dryRun: params.dryRun,
      sudoRequired: false,
    }
  }

  const repoUrl = assertValidPlaybooksRepoUrl(params.playbooksRepoUrl ?? DEFAULT_PLAYBOOKS_REPO_URL)
  const playbookFile = params.platform === 'darwin' ? 'local-darwin.yml' : 'local-linux.yml'
  const extraVars: Record<string, unknown> = {
    xworkmate_dev_env_mode: params.platform === 'linux' || params.edition === 'cloud-web'
      ? 'user_scoped'
      : 'local_workstation',
    xworkmate_dev_env_dry_run: params.dryRun,
    xworkmate_dev_env_desired: {
      tools: safeTools,
      skills: safeSkills,
      plugins: safePlugins,
    },
  }

  let miseRoot: string | undefined
  const env: Record<string, string> = {}

  if (params.platform === 'linux' || params.edition === 'cloud-web') {
    miseRoot = resolveUserScopedMiseRoot({
      tenantId: params.tenantId,
      accountId: params.accountId,
      override: params.miseRootOverride,
    })
    extraVars.xworkmate_dev_env_mise_root = miseRoot
    env.MISE_DATA_DIR = miseRoot
    env.XDG_DATA_HOME = miseRoot
  } else if (params.miseRootOverride && isAbsolute(params.miseRootOverride)) {
    miseRoot = params.miseRootOverride.trim()
    extraVars.xworkmate_dev_env_mise_root = miseRoot
    env.MISE_DATA_DIR = miseRoot
  }

  const args: string[] = [
    '-U',
    repoUrl,
    '-i',
    'localhost,',
    '--connection=local',
    playbookFile,
    '-e',
    JSON.stringify(extraVars),
    ...(params.dryRun ? ['--check', '--diff'] : []),
  ]

  assertSafeReconcileArgs('ansible-pull', args)

  const displayArgs = args.map((a) => (a.startsWith('{') ? '<desired-vars-json>' : a))
  return {
    bin: 'ansible-pull',
    args,
    env,
    displayCommand: `ansible-pull ${displayArgs.join(' ')}`,
    platform: params.platform,
    edition: params.edition,
    dryRun: params.dryRun,
    sudoRequired: false,
    ...(miseRoot ? { miseRoot } : {}),
  }
}

export const defaultReconcileSpawnFn: ReconcileSpawnFn = (input) =>
  new Promise<ReconcileSpawnOutput>((resolve, reject) => {
    assertSafeReconcileArgs(input.bin, input.args)

    const child = spawn(input.bin, [...input.args], {
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        ...input.env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGTERM')
      reject(
        new EnvSyncError({
          statusCode: 504,
          errorCode: 'reconcile_timeout',
          message: `Reconciler "${input.bin}" timed out after ${input.timeoutMs}ms`,
        }),
      )
    }, input.timeoutMs || DEFAULT_RECONCILE_TIMEOUT_MS)

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURE_BYTES) {
        stdout += chunk.toString('utf8').slice(0, MAX_CAPTURE_BYTES - stdout.length)
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURE_BYTES) {
        stderr += chunk.toString('utf8').slice(0, MAX_CAPTURE_BYTES - stderr.length)
      }
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        stdout,
        stderr,
      })
    })
  })

export function summarizeReconcileOutput(
  raw: string,
  knownSecrets: readonly string[] = [],
  maxLength = 2_000,
): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const redacted = redactSecrets(trimmed, knownSecrets)
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted
}
