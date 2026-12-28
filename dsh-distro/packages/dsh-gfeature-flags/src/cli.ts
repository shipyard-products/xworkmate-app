import { loadGFeatureEnvConfig } from './config.js'
import { FlagValidationError, LocalOverrideStore, validateFlagKey, validateOverrideReason } from './overrides.js'
import { OTEL_DELTA_ENV_CONTRACT } from './types.js'

const DEFAULT_DSH_BASE_URL = 'http://127.0.0.1:3000'

export interface GFeatureCliOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchFn?: typeof fetch
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
  readonly now?: () => Date
}

export function parseCliFlagValue(raw: string, forceString = false): boolean | string {
  if (forceString) return raw
  if (raw === 'true') return true
  if (raw === 'false') return false
  return raw
}

function redactSecrets(text: string, secrets: readonly (string | null | undefined)[]): string {
  let out = text
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

interface ParsedArgs {
  readonly command: string | null
  readonly positionals: string[]
  readonly reason: string | undefined
  readonly baseUrl: string | undefined
  readonly forceLocal: boolean
  readonly forceHttp: boolean
  readonly forceString: boolean
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = []
  let reason: string | undefined
  let baseUrl: string | undefined
  let forceLocal = false
  let forceHttp = false
  let forceString = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--reason' && i + 1 < argv.length) {
      reason = argv[++i]
    } else if (arg.startsWith('--reason=')) {
      reason = arg.slice('--reason='.length)
    } else if (arg === '--url' && i + 1 < argv.length) {
      baseUrl = argv[++i]
    } else if (arg.startsWith('--url=')) {
      baseUrl = arg.slice('--url='.length)
    } else if (arg === '--local') {
      forceLocal = true
    } else if (arg === '--http') {
      forceHttp = true
    } else if (arg === '--string') {
      forceString = true
    } else {
      positionals.push(arg)
    }
  }

  return {
    command: positionals[0] ?? null,
    positionals: positionals.slice(1),
    reason,
    baseUrl,
    forceLocal,
    forceHttp,
    forceString,
  }
}

function usage(): string {
  return [
    'Usage: gfeature-cli <command> [args] [options]',
    '',
    'Commands:',
    '  list                                    List registered flags (override/remote/fallback)',
    '  get <key>                               Get effective flag value',
    '  set <key> <true|false|string> [--reason <note>]',
    '                                          Set immediate local override (no secrets/PII in reason)',
    '  rollback [key]                          Clear one override or all overrides',
    '  sync                                    Trigger remote Guance GFeature refresh via DSH API',
    '  diagnostics                             Show non-sensitive provider diagnostics',
    '',
    'Environment:',
    '  GFEATURE_LOCAL_OVERRIDES_PATH           Optional local JSON overrides file',
    '  GFEATURE_DSH_BASE_URL                   DSH API base URL (default: http://127.0.0.1:3000)',
    '  XWORKMATE_FLAGS_ADMIN_TOKEN             Bearer token for local DSH admin API (never printed)',
  ].join('\n')
}

export async function runGFeatureCli(
  argv: readonly string[],
  options: GFeatureCliOptions = {},
): Promise<number> {
  const env = options.env ?? process.env
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const stdout = options.stdout ?? ((line: string) => process.stdout.write(`${line}\n`))
  const stderr = options.stderr ?? ((line: string) => process.stderr.write(`${line}\n`))
  const now = options.now ?? (() => new Date())

  const parsed = parseArgs(argv)
  const cmd = parsed.command
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    stdout(usage())
    return cmd ? 0 : 1
  }

  const bearerToken = (
    env.XWORKMATE_FLAGS_ADMIN_TOKEN
    ?? env.DSH_AUTH_TOKEN
    ?? env.BRIDGE_AUTH_TOKEN
    ?? ''
  ).trim() || null
  const forbiddenSecrets = [
    bearerToken,
    env.GFEATURE_CLIENT_TOKEN ?? null,
    env.OFREP_AUTH_TOKEN ?? null,
    env.FLAGSHIP_API_TOKEN ?? null,
    env.XWORKMATE_FLAGS_ADMIN_TOKEN ?? null,
    env.DSH_AUTH_TOKEN ?? null,
    env.BRIDGE_AUTH_TOKEN ?? null,
  ]
  const overridesPath = (env.GFEATURE_LOCAL_OVERRIDES_PATH ?? '').trim() || null
  const explicitUrl = parsed.baseUrl ?? ((env.GFEATURE_DSH_BASE_URL ?? '').trim() || undefined)
  const useLocalFile = parsed.forceLocal
    || (!parsed.forceHttp && Boolean(overridesPath) && !bearerToken && !explicitUrl)

  const emitJson = (payload: unknown): void => {
    stdout(redactSecrets(JSON.stringify(payload, null, 2), forbiddenSecrets))
  }

  try {
    if (useLocalFile) {
      if (!overridesPath) {
        stderr('GFEATURE_LOCAL_OVERRIDES_PATH is required in --local mode')
        return 1
      }
      const store = new LocalOverrideStore(overridesPath, forbiddenSecrets)
      const envCfg = loadGFeatureEnvConfig(env)

      if (cmd === 'list') {
        const flags = store.entries().map((entry) => ({
          key: entry.key,
          value: entry.value,
          valueType: typeof entry.value === 'boolean' ? 'boolean' : 'string',
          source: 'override' as const,
          lastUpdated: entry.updatedAt,
          hasOverride: true,
          ...(entry.reason ? { reason: entry.reason } : {}),
        }))
        emitJson({ ok: true, mode: 'local-file', count: flags.length, flags })
        return 0
      }

      if (cmd === 'get') {
        const key = validateFlagKey(parsed.positionals[0])
        const entry = store.get(key)
        if (!entry) {
          emitJson({ ok: true, mode: 'local-file', key, found: false, source: 'unset' })
          return 0
        }
        emitJson({
          ok: true,
          mode: 'local-file',
          key: entry.key,
          found: true,
          value: entry.value,
          source: 'override',
          lastUpdated: entry.updatedAt,
          ...(entry.reason ? { reason: entry.reason } : {}),
        })
        return 0
      }

      if (cmd === 'set') {
        const key = parsed.positionals[0]
        const rawVal = parsed.positionals[1]
        if (!key || rawVal === undefined) {
          stderr('Usage: gfeature-cli set <key> <true|false|string> [--reason <note>]')
          return 1
        }
        const value = parseCliFlagValue(rawVal, parsed.forceString)
        const entry = store.set(key, value, parsed.reason, now().toISOString(), forbiddenSecrets)
        emitJson({ ok: true, mode: 'local-file', flag: entry })
        return 0
      }

      if (cmd === 'rollback') {
        const key = parsed.positionals[0]
        const rolledBackKeys = store.rollback(key, now().toISOString())
        emitJson({
          ok: true,
          mode: 'local-file',
          scope: key ? 'single' : 'all',
          rolledBackKeys,
        })
        return 0
      }

      if (cmd === 'diagnostics') {
        emitJson({
          ok: true,
          mode: 'local-file',
          diagnostics: {
            backend: envCfg.backend,
            mode: envCfg.mode,
            configured: envCfg.configured,
            environment: envCfg.environment,
            project: envCfg.project,
            workspaceId: envCfg.workspaceId,
            localOverridesCount: store.size,
            localOverridesPersisted: true,
            otelContract: OTEL_DELTA_ENV_CONTRACT,
          },
        })
        return 0
      }

      if (cmd === 'sync') {
        stderr('sync requires a live DSH HTTP server; pass --http or set GFEATURE_DSH_BASE_URL / XWORKMATE_FLAGS_ADMIN_TOKEN')
        return 1
      }

      stderr(`Unknown command: ${cmd}`)
      return 1
    }

    // HTTP mode against local DSH admin API
    const baseUrl = (explicitUrl ?? DEFAULT_DSH_BASE_URL).replace(/\/+$/, '')
    const callApi = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<number> => {
      const headers: Record<string, string> = {
        accept: 'application/json',
      }
      if (bearerToken) {
        headers.authorization = `Bearer ${bearerToken}`
      }
      if (body !== undefined) {
        headers['content-type'] = 'application/json'
      }
      const resp = await fetchFn(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const text = await resp.text()
      let payload: unknown
      try {
        payload = text ? JSON.parse(text) : { ok: resp.ok }
      } catch {
        payload = { ok: resp.ok, status: resp.status }
      }
      emitJson(payload)
      return resp.ok ? 0 : 1
    }

    if (cmd === 'list') {
      return await callApi('GET', '/api/xworkmate/flags/list')
    }

    if (cmd === 'get') {
      const key = validateFlagKey(parsed.positionals[0])
      const headers: Record<string, string> = { accept: 'application/json' }
      if (bearerToken) headers.authorization = `Bearer ${bearerToken}`
      const resp = await fetchFn(`${baseUrl}/api/xworkmate/flags/list`, { method: 'GET', headers })
      const text = await resp.text()
      let payload: { ok?: boolean; flags?: Array<{ key: string; value: boolean | string; source: string; lastUpdated: string | null }> }
      try {
        payload = text ? JSON.parse(text) : {}
      } catch {
        payload = {}
      }
      if (!resp.ok) {
        emitJson(payload)
        return 1
      }
      const found = Array.isArray(payload.flags) ? payload.flags.find((item) => item.key === key) : undefined
      if (!found) {
        emitJson({ ok: true, key, found: false })
        return 0
      }
      emitJson({ ok: true, key: found.key, found: true, flag: found })
      return 0
    }

    if (cmd === 'set') {
      const key = validateFlagKey(parsed.positionals[0])
      const rawVal = parsed.positionals[1]
      if (rawVal === undefined) {
        stderr('Usage: gfeature-cli set <key> <true|false|string> [--reason <note>]')
        return 1
      }
      const value = parseCliFlagValue(rawVal, parsed.forceString)
      const reason = validateOverrideReason(parsed.reason, forbiddenSecrets)
      return await callApi('POST', '/api/xworkmate/flags/set', {
        key,
        value,
        ...(reason !== undefined ? { reason } : {}),
      })
    }

    if (cmd === 'rollback') {
      const key = parsed.positionals[0]
      if (key !== undefined) validateFlagKey(key)
      return await callApi('POST', '/api/xworkmate/flags/rollback', key ? { key } : {})
    }

    if (cmd === 'sync') {
      return await callApi('POST', '/api/xworkmate/flags/sync', {})
    }

    if (cmd === 'diagnostics') {
      return await callApi('GET', '/api/xworkmate/flags/diagnostics')
    }

    stderr(`Unknown command: ${cmd}`)
    return 1
  } catch (error) {
    if (error instanceof FlagValidationError) {
      stderr(`${error.code}: ${error.message}`)
      return 1
    }
    const msg = error instanceof Error ? error.message : 'CLI execution failed'
    stderr(redactSecrets(msg, forbiddenSecrets))
    return 1
  }
}
