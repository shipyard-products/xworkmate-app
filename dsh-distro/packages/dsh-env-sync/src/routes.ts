import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import {
  createCloudWebAccountResolver,
  getVerifiedCloudSsoSession,
  type CloudWebAccountResolver,
} from './cloud-web-bridge.js'
import { EnvSyncError } from './sanitizer.js'
import type { EnvSyncCallOptions, EnvSyncService } from './service.js'
import type {
  DesiredEnvPayloadV1,
  EnvInventoryV1,
  EnvPlatform,
  RuntimeEdition,
  VaultSecretCategory,
} from './types.js'

const MAX_BODY_BYTES = 1024 * 1024 // 1 MiB matching xworkmate-bridge DefaultEnvSnapshotMaxBytes

interface WebRouteLike {
  readonly kind: 'exact'
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void
}

interface WebServerLike {
  register?(route: WebRouteLike): () => void
  verifyDesktop?(req: IncomingMessage): Promise<boolean>
}

export interface EnvSyncRouteOptions {
  readonly service: EnvSyncService
  readonly verifyHost?: (req: IncomingMessage) => Promise<boolean>
  readonly cloudWebAccountResolver?: CloudWebAccountResolver
}

function isCloudWebEdition(): boolean {
  return (process.env.XWORKMATE_RUNTIME_EDITION ?? '').trim().toLowerCase() === 'cloud-web'
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'private, no-store')
  res.end(JSON.stringify(body))
}

function sendError(
  res: ServerResponse,
  service: EnvSyncService,
  error: unknown,
  extraSecrets: readonly string[] = [],
): void {
  if (error instanceof EnvSyncError) {
    sendJson(res, error.statusCode, {
      ok: false,
      error: service.redactMessage(error.message, extraSecrets),
      errorCode: error.errorCode,
      ...(error.details ? { details: error.details } : {}),
    })
    return
  }
  const message = error instanceof Error ? error.message : String(error)
  sendJson(res, 400, {
    ok: false,
    error: service.redactMessage(message, extraSecrets),
    errorCode: 'bad_request',
  })
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += buf.byteLength
    if (total > MAX_BODY_BYTES) {
      throw new EnvSyncError({
        statusCode: 413,
        errorCode: 'payload_too_large',
        message: 'Request body exceeds 1 MiB limit',
      })
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_json',
      message: 'Invalid JSON request body',
    })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new EnvSyncError({
      statusCode: 400,
      errorCode: 'invalid_body',
      message: 'Expected JSON object body',
    })
  }
  return parsed as Record<string, unknown>
}

export function applyEnvSyncRoutes(ctx: Context, options: EnvSyncRouteOptions): () => void {
  const webServer = (() => {
    try {
      const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
      if (typeof getter === 'function') {
        const svc = getter.call(ctx, 'webServer')
        if (svc) return svc as WebServerLike
      }
    } catch {
      // Ignore Cordis 4.3 un-injected read error.
    }
    return (ctx as unknown as { webServer?: WebServerLike }).webServer
  })()

  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }

  const { service } = options
  const cloudWebAccountResolver = options.cloudWebAccountResolver ?? createCloudWebAccountResolver()

  const resolveCallOptions = async (
    req: IncomingMessage,
  ): Promise<{ readonly callOptions: EnvSyncCallOptions; readonly extraSecrets: readonly string[] }> => {
    const sso = getVerifiedCloudSsoSession(req)
    if (!sso || !isCloudWebEdition()) {
      return { callOptions: {}, extraSecrets: [] }
    }
    const fallbackScopeKey = `${sso.tenantId ?? 'default'}:${sso.userId ?? 'anon'}`
    const resolved = await cloudWebAccountResolver(req)
    if (!resolved) {
      return { callOptions: { userScopeKey: fallbackScopeKey }, extraSecrets: [] }
    }
    return {
      callOptions: {
        accountOverride: resolved.account,
        userScopeKey: resolved.userScopeKey,
      },
      extraSecrets: resolved.account.getKnownSecretsForRedaction?.() ?? [],
    }
  }

  const verifyHost =
    options.verifyHost ??
    (async (req: IncomingMessage) => {
      if (getVerifiedCloudSsoSession(req) !== null) return true
      if (isCloudWebEdition()) return false
      if (typeof webServer.verifyDesktop === 'function') {
        return webServer.verifyDesktop(req)
      }
      const host = (req.headers.host ?? '').toLowerCase()
      return host.startsWith('127.0.0.1') || host.startsWith('localhost')
    })

  const routes: WebRouteLike[] = [
    {
      kind: 'exact',
      path: '/api/env-sync/status',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          const status = await service.getStatus(callOptions)
          sendJson(res, 200, { ok: true, status })
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/scan',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          const body = await readJsonBody(req)
          const inventory = await service.scanLocal({
            ...(Array.isArray(body.workspaces)
              ? { workspaces: body.workspaces as Array<{ id?: string; name?: string; path: string; gitRemote?: string; branch?: string }> }
              : {}),
            callOptions,
          })
          sendJson(res, 200, { ok: true, inventory })
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/push',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          const body = await readJsonBody(req)
          const result = await service.pushSnapshot(
            {
              ...(body.inventory && typeof body.inventory === 'object' && !Array.isArray(body.inventory)
                ? { inventory: body.inventory as EnvInventoryV1 }
                : {}),
              ...(typeof body.snapshotId === 'string' && body.snapshotId.trim()
                ? { snapshotId: body.snapshotId.trim() }
                : {}),
              ...(Array.isArray(body.workspaces)
                ? { workspaces: body.workspaces as Array<{ id?: string; name?: string; path: string; gitRemote?: string; branch?: string }> }
                : {}),
            },
            callOptions,
          )
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/diff',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          const result = await service.getDiff(callOptions)
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/desired',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          if (req.method === 'GET') {
            const result = await service.getDesiredProfile(callOptions)
            sendJson(res, 200, result)
            return
          }
          const body = await readJsonBody(req)
          const rawDesired = body.desired && typeof body.desired === 'object' && !Array.isArray(body.desired)
            ? (body.desired as Record<string, unknown>)
            : null
          if (!rawDesired) {
            throw new EnvSyncError({
              statusCode: 400,
              errorCode: 'invalid_desired_env',
              message: 'Request body must include a "desired" object',
            })
          }
          const result = await service.upsertDesiredProfile(
            {
              desired: rawDesired as unknown as DesiredEnvPayloadV1,
              ...(typeof body.expectedRevision === 'number' ? { expectedRevision: body.expectedRevision } : {}),
              ...(typeof body.deviceId === 'string' ? { deviceId: body.deviceId } : {}),
            },
            callOptions,
          )
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/reconcile/plan',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          const body = await readJsonBody(req)
          const targetEdition =
            body.targetEdition === 'desktop' || body.targetEdition === 'cloud-web'
              ? (body.targetEdition as RuntimeEdition)
              : undefined
          const platform =
            body.platform === 'darwin' || body.platform === 'linux' || body.platform === 'windows'
              ? (body.platform as EnvPlatform)
              : undefined
          const result = await service.getReconcilePlan(
            {
              ...(targetEdition ? { targetEdition } : {}),
              ...(platform ? { platform } : {}),
            },
            callOptions,
          )
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/reconcile/apply',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          const body = await readJsonBody(req)
          const targetEdition =
            body.targetEdition === 'desktop' || body.targetEdition === 'cloud-web'
              ? (body.targetEdition as RuntimeEdition)
              : undefined
          const platform =
            body.platform === 'darwin' || body.platform === 'linux' || body.platform === 'windows'
              ? (body.platform as EnvPlatform)
              : undefined
          const result = await service.applyReconcile(
            {
              confirmed: body.confirmed === true,
              ...(targetEdition ? { targetEdition } : {}),
              ...(platform ? { platform } : {}),
            },
            callOptions,
          )
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/vault/keys',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          const parsedUrl = new URL(req.url ?? '/api/env-sync/vault/keys', 'http://localhost')
          const category = parsedUrl.searchParams.get('category') ?? 'cli'
          const result = await service.listVaultKeys(category, callOptions)
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/vault/secret',
      handler: async (req, res) => {
        if (req.method !== 'POST' && req.method !== 'DELETE') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        let pendingValueSecret: readonly string[] = []
        try {
          const body = await readJsonBody(req)
          const category = typeof body.category === 'string' ? body.category : ''
          const key = typeof body.key === 'string' ? body.key : ''
          if (req.method === 'DELETE') {
            const result = await service.deleteVaultSecret(
              { category: category as VaultSecretCategory, key },
              callOptions,
            )
            sendJson(res, 200, result)
            return
          }
          const value = typeof body.value === 'string' ? body.value : ''
          if (value) pendingValueSecret = [value]
          const result = await service.putVaultSecret(
            { category: category as VaultSecretCategory, key, value },
            callOptions,
          )
          // Guaranteed zero echo of `value`.
          sendJson(res, 200, {
            ok: result.ok,
            vaultPath: result.vaultPath,
            category: result.category,
            key: result.key,
            configured: true,
            ...(typeof result.version === 'number' ? { version: result.version } : {}),
          })
        } catch (error) {
          sendError(res, service, error, [...extraSecrets, ...pendingValueSecret])
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/env-sync/quota',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
          return
        }
        if (!(await verifyHost(req))) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        const { callOptions, extraSecrets } = await resolveCallOptions(req)
        try {
          const result = await service.getQuota(callOptions)
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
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
