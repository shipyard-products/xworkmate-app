import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { TenantSessionContext } from '@ai-workspace-lab/dsh-xworkmate-account'
import type { FeatureFlagsService } from './index.js'
import { FlagValidationError } from './overrides.js'

const MAX_ADMIN_BODY_BYTES = 16 * 1024

interface WebRouteLike {
  readonly kind: 'exact'
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void
}

interface WebServerLike {
  register?(route: WebRouteLike): () => void
}

export interface FeatureFlagsRouteOptions {
  readonly service: FeatureFlagsService
  readonly resolveRequestTenant?: (req: IncomingMessage) => Promise<TenantSessionContext | null> | TenantSessionContext | null
  readonly adminBearerToken?: string | null
  readonly env?: Readonly<Record<string, string | undefined>>
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store',
  })
  res.end(JSON.stringify(body))
}

function parseRequestedKeys(raw: string | null): string[] {
  if (!raw) return []
  return [...new Set(
    raw
      .split(',')
      .map((k) => k.trim())
      .filter((k) => k.length > 0 && k.length <= 128 && /^[a-zA-Z0-9._:/-]+$/.test(k)),
  )].slice(0, 64)
}

function safeTokenMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

function extractBearerToken(req: IncomingMessage): string | null {
  const raw = req.headers?.authorization
  if (typeof raw !== 'string') return null
  const match = raw.match(/^\s*Bearer\s+(\S+)\s*$/i)
  return match?.[1] ?? null
}

function readRoleFromRequestOrService(
  req: IncomingMessage,
  tenantCtx: TenantSessionContext | null,
  expectedAdminToken: string | null,
): { authenticated: boolean; isAdminOrOperator: boolean; role: string } {
  if (tenantCtx && tenantCtx.authenticated) {
    return {
      authenticated: true,
      isAdminOrOperator: tenantCtx.isAdminOrOperator,
      role: tenantCtx.role,
    }
  }
  const presentedBearer = extractBearerToken(req)
  if (presentedBearer && expectedAdminToken && safeTokenMatch(presentedBearer, expectedAdminToken)) {
    return {
      authenticated: true,
      isAdminOrOperator: true,
      role: 'operator',
    }
  }
  const roleHeader = typeof req.headers?.['x-xworkmate-role'] === 'string'
    ? req.headers['x-xworkmate-role'].trim().toLowerCase()
    : ''
  if (roleHeader) {
    return {
      authenticated: true,
      isAdminOrOperator: roleHeader === 'admin' || roleHeader === 'operator',
      role: roleHeader,
    }
  }
  return {
    authenticated: false,
    isAdminOrOperator: false,
    role: 'tenant',
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const preParsed = (req as unknown as { body?: unknown }).body
  if (preParsed !== undefined) {
    if (typeof preParsed === 'string') {
      if (!preParsed.trim()) return {}
      const parsed = JSON.parse(preParsed) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new FlagValidationError('INVALID_JSON_BODY', 'Request body must be a JSON object')
      }
      return parsed as Record<string, unknown>
    }
    if (preParsed && typeof preParsed === 'object' && !Array.isArray(preParsed)) {
      return preParsed as Record<string, unknown>
    }
    throw new FlagValidationError('INVALID_JSON_BODY', 'Request body must be a JSON object')
  }

  if (typeof (req as unknown as AsyncIterable<unknown>)[Symbol.asyncIterator] !== 'function') {
    return {}
  }

  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req as AsyncIterable<Buffer | string>) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_ADMIN_BODY_BYTES) {
      throw new FlagValidationError('BODY_TOO_LARGE', 'Request body exceeds 16KB limit')
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new FlagValidationError('INVALID_JSON_BODY', 'Request body is not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new FlagValidationError('INVALID_JSON_BODY', 'Request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

export function applyFeatureFlagsRoutes(
  ctx: Context,
  options: FeatureFlagsRouteOptions,
): () => void {
  const webServer = ((ctx as unknown as { webServer?: WebServerLike }).webServer
    ?? (ctx as unknown as { get?: (key: string) => unknown }).get?.('webServer')) as
    | WebServerLike
    | undefined

  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }

  const { service } = options
  const env = options.env ?? process.env
  const expectedAdminToken = (
    options.adminBearerToken
    ?? env.XWORKMATE_FLAGS_ADMIN_TOKEN
    ?? env.BRIDGE_AUTH_TOKEN
    ?? ''
  ).trim() || null

  const resolveTenant = async (req: IncomingMessage): Promise<TenantSessionContext | null> => {
    if (typeof options.resolveRequestTenant === 'function') {
      return await options.resolveRequestTenant(req)
    }
    return service.getAccountTenantContext()
  }

  const requireAdminOrOperator = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<{ tenantCtx: TenantSessionContext | null; role: string } | null> => {
    const tenantCtx = await resolveTenant(req)
    const auth = readRoleFromRequestOrService(req, tenantCtx, expectedAdminToken)
    if (!auth.authenticated) {
      sendJson(res, 401, { ok: false, error: 'authentication_required' })
      return null
    }
    if (!auth.isAdminOrOperator) {
      sendJson(res, 403, { ok: false, error: 'admin_or_operator_role_required', role: auth.role })
      return null
    }
    return { tenantCtx, role: auth.role }
  }

  const routes: WebRouteLike[] = [
    {
      kind: 'exact',
      path: '/api/xworkmate/flags',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
          return
        }
        const tenantCtx = await resolveTenant(req)
        const auth = readRoleFromRequestOrService(req, tenantCtx, expectedAdminToken)
        if (!auth.authenticated) {
          sendJson(res, 401, { ok: false, error: 'authentication_required' })
          return
        }
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'private, no-store',
          })
          res.end()
          return
        }

        const url = new URL(req.url ?? '/api/xworkmate/flags', 'http://127.0.0.1')
        const keys = parseRequestedKeys(url.searchParams.get('keys'))
        const fallbackParam = url.searchParams.get('fallback') === 'true'
        const flags: Record<string, boolean> = {}
        const details: Record<string, { value: boolean; reason: string; provider: string; variant?: string }> = {}
        for (const key of keys) {
          const result = await service.evaluateBooleanDetails(key, fallbackParam, tenantCtx ? {
            targetingKey: tenantCtx.userId ?? tenantCtx.tenantId ?? undefined,
            tenantId: tenantCtx.tenantId ?? undefined,
            role: tenantCtx.role,
            edition: tenantCtx.edition,
          } : undefined)
          flags[key] = result.value
          details[key] = {
            value: result.value,
            reason: result.reason,
            provider: result.provider,
            ...(result.variant ? { variant: result.variant } : {}),
          }
        }
        sendJson(res, 200, {
          ok: true,
          flags,
          details,
          edition: tenantCtx?.edition ?? 'desktop',
          role: auth.role,
        })
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/flags/diagnostics',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
          return
        }
        const auth = await requireAdminOrOperator(req, res)
        if (!auth) return
        sendJson(res, 200, {
          ok: true,
          diagnostics: service.diagnostics(),
        })
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/flags/list',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
          return
        }
        const auth = await requireAdminOrOperator(req, res)
        if (!auth) return
        const flags = await service.listFlags(auth.tenantCtx ? {
          targetingKey: auth.tenantCtx.userId ?? auth.tenantCtx.tenantId ?? undefined,
          tenantId: auth.tenantCtx.tenantId ?? undefined,
          role: auth.tenantCtx.role,
          edition: auth.tenantCtx.edition,
        } : undefined)
        const diag = service.diagnostics()
        sendJson(res, 200, {
          ok: true,
          flags,
          count: flags.length,
          backend: diag.backend,
          mode: diag.mode,
          providerStatus: diag.providerStatus,
          lastRefresh: diag.lastRefresh,
        })
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/flags/set',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
          return
        }
        const auth = await requireAdminOrOperator(req, res)
        if (!auth) return
        try {
          const body = await readJsonBody(req)
          const override = service.setOverride(
            body.key as string,
            body.value as boolean | string,
            body.reason as string | undefined,
          )
          sendJson(res, 200, {
            ok: true,
            flag: {
              key: override.key,
              value: override.value,
              valueType: typeof override.value === 'boolean' ? 'boolean' : 'string',
              source: 'override',
              lastUpdated: override.updatedAt,
              hasOverride: true,
              ...(override.reason ? { reason: override.reason } : {}),
            },
          })
        } catch (error) {
          if (error instanceof FlagValidationError) {
            sendJson(res, 400, { ok: false, error: error.code, message: error.message })
            return
          }
          sendJson(res, 400, { ok: false, error: 'invalid_request' })
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/flags/rollback',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
          return
        }
        const auth = await requireAdminOrOperator(req, res)
        if (!auth) return
        try {
          const body = await readJsonBody(req)
          const key = body.key === undefined || body.key === null || body.key === ''
            ? undefined
            : body.key
          if (key !== undefined && typeof key !== 'string') {
            throw new FlagValidationError('INVALID_FLAG_KEY', 'Flag key must be a non-empty string')
          }
          const rolledBackKeys = service.rollbackOverride(key)
          const flags = await service.listFlags()
          sendJson(res, 200, {
            ok: true,
            scope: key ? 'single' : 'all',
            rolledBackKeys,
            flags,
          })
        } catch (error) {
          if (error instanceof FlagValidationError) {
            sendJson(res, 400, { ok: false, error: error.code, message: error.message })
            return
          }
          sendJson(res, 400, { ok: false, error: 'invalid_request' })
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/flags/sync',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
          return
        }
        const auth = await requireAdminOrOperator(req, res)
        if (!auth) return
        const sync = await service.sync()
        sendJson(res, sync.ok ? 200 : 503, {
          ok: sync.ok,
          ...(sync.ok ? {} : { error: sync.errorCode ?? 'sync_failed' }),
          sync,
        })
      },
    },
  ]

  const disposers = routes.map((route) => webServer.register!(route))
  return () => {
    for (const dispose of disposers) {
      dispose()
    }
  }
}
