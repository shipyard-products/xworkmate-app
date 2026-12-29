import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { AccountsSvcPlusError } from './accounts-client.js'
import type { SvcPlusAccountService } from './index.js'
import {
  getVerifiedCloudSsoSession,
  verifyDesktopOrCloudSso,
  type CloudSsoVerifiedSession,
} from './reverse-sso.js'
import type { SvcPlusAccountPublicState } from './types.js'
import { redactSecrets } from './url-policy.js'

const MAX_BODY_BYTES = 64 * 1024
const MAX_SYNC_BODY_BYTES = 2 * 1024 * 1024

interface WebRouteLike {
  readonly kind: 'exact'
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void
}

interface WebServerLike {
  register?(route: WebRouteLike): () => void
  verifyDesktop?(req: IncomingMessage): Promise<boolean>
}

export interface AccountRouteOptions {
  readonly service: SvcPlusAccountService
  readonly verifyHost?: (req: IncomingMessage) => Promise<boolean>
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += buf.byteLength
    if (total > maxBytes) {
      throw new Error('Request body too large')
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  const parsed = JSON.parse(text) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Expected JSON object body')
  }
  return parsed as Record<string, unknown>
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

function sendError(
  res: ServerResponse,
  status: number,
  message: string,
  knownSecrets: readonly string[],
): void {
  sendJson(res, status, {
    error: redactSecrets(message, knownSecrets),
  })
}

function isCloudWebEdition(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (env.XWORKMATE_RUNTIME_EDITION ?? '').trim().toLowerCase() === 'cloud-web'
}

function projectCloudSsoAccountState(
  baseState: SvcPlusAccountPublicState,
  sso: CloudSsoVerifiedSession,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SvcPlusAccountPublicState {
  const bridgeServerUrl =
    (env.XWORKMATE_BRIDGE_URL ?? '').trim() || 'https://xworkmate-cloud.svc.plus'
  return {
    status: 'signed-in',
    authMode: 'cloud-sso',
    accountsBaseUrl: baseState.accountsBaseUrl,
    user: {
      userId: sso.userId ?? sso.email ?? 'cloud-sso-user',
      email: sso.email ?? '',
      name: sso.name ?? sso.email ?? 'Cloud SSO User',
      role: sso.role,
      mfaEnabled: false,
      totpEnabled: false,
      totpPending: false,
    },
    tenantId: sso.tenantId,
    mfaPending: false,
    syncStatus: 'ready',
    services: {
      bridgeServerUrl,
    },
    tokenConfigured: {
      session: true,
      bridge: true,
    },
    lastSyncAtMs: baseState.lastSyncAtMs,
    lastError: null,
  }
}

function sendHostVerificationFailed(res: ServerResponse): void {
  if (isCloudWebEdition()) {
    sendError(
      res,
      401,
      'Cloud SSO session expired or missing. Please refresh or sign in at accounts.svc.plus.',
      [],
    )
    return
  }
  sendError(res, 403, 'Forbidden', [])
}

export function applyAccountRoutes(ctx: Context, options: AccountRouteOptions): () => void {
  const webServer = ((ctx as unknown as { webServer?: WebServerLike }).webServer
    ?? (ctx as unknown as { get?: (key: string) => unknown }).get?.('webServer')) as
    | WebServerLike
    | undefined

  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }

  const verifyHost = options.verifyHost ?? ((req: IncomingMessage) => verifyDesktopOrCloudSso(ctx, req))
  const { service } = options

  const routes: WebRouteLike[] = [
    {
      kind: 'exact',
      path: '/plugins/svcplus-account/state',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendHostVerificationFailed(res)
          return
        }
        const current = service.getState()
        const cloudSso = getVerifiedCloudSsoSession(req)
        if (isCloudWebEdition() && cloudSso && current.status === 'signed-out') {
          sendJson(res, 200, {
            state: projectCloudSsoAccountState(current, cloudSso),
          })
          return
        }
        sendJson(res, 200, { state: current })
      },
    },
    {
      kind: 'exact',
      path: '/plugins/svcplus-account/login',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendHostVerificationFailed(res)
          return
        }
        try {
          const body = await readJsonBody(req)
          const identifier = typeof body.identifier === 'string' ? body.identifier : ''
          const password = typeof body.password === 'string' ? body.password : ''
          const accountsBaseUrl = typeof body.accountsBaseUrl === 'string'
            ? body.accountsBaseUrl
            : undefined
          const state = await service.login({
            identifier,
            password,
            ...(accountsBaseUrl !== undefined ? { accountsBaseUrl } : {}),
          })
          sendJson(res, 200, { state })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          sendError(res, 400, message, service.getKnownSecretsForRedaction())
        }
      },
    },
    {
      kind: 'exact',
      path: '/plugins/svcplus-account/mfa',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendError(res, 403, 'Forbidden', [])
          return
        }
        try {
          const body = await readJsonBody(req)
          const code = typeof body.code === 'string' ? body.code : ''
          const state = await service.verifyMfa({ code })
          sendJson(res, 200, { state })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          sendError(res, 400, message, service.getKnownSecretsForRedaction())
        }
      },
    },
    {
      kind: 'exact',
      path: '/plugins/svcplus-account/mfa/cancel',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendError(res, 403, 'Forbidden', [])
          return
        }
        const state = service.cancelMfa()
        sendJson(res, 200, { state })
      },
    },
    {
      kind: 'exact',
      path: '/plugins/svcplus-account/sync',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendError(res, 403, 'Forbidden', [])
          return
        }
        try {
          const state = await service.syncProfile()
          sendJson(res, 200, { state })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          sendError(res, 400, message, service.getKnownSecretsForRedaction())
        }
      },
    },
    {
      kind: 'exact',
      path: '/plugins/svcplus-account/signout',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendError(res, 403, 'Forbidden', [])
          return
        }
        const state = await service.signOut()
        sendJson(res, 200, { state })
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/sync/status',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendError(res, 403, 'Forbidden', [])
          return
        }
        sendJson(res, 200, {
          ok: true,
          sync: service.getCloudSyncStatus(),
          tenant: service.getTenantSessionContext(),
        })
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/sync/sessions',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendError(res, 403, 'Forbidden', [])
          return
        }
        try {
          const result = await service.invokeCloudSync('xworkmate.sync.session.list', {})
          sendJson(res, 200, { ok: true, result })
        } catch (error) {
          const status = error instanceof AccountsSvcPlusError ? error.statusCode : 400
          const message = error instanceof Error ? error.message : String(error)
          sendError(res, status, message, service.getKnownSecretsForRedaction())
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/sync/sessions/push',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendError(res, 403, 'Forbidden', [])
          return
        }
        try {
          const body = await readJsonBody(req, MAX_SYNC_BODY_BYTES)
          const result = await service.invokeCloudSync('xworkmate.sync.session.push', body)
          sendJson(res, 200, { ok: true, result })
        } catch (error) {
          const status = error instanceof AccountsSvcPlusError ? error.statusCode : 400
          const message = error instanceof Error ? error.message : String(error)
          sendError(res, status, message, service.getKnownSecretsForRedaction())
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/xworkmate/sync/sessions/pull',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method Not Allowed', [])
          return
        }
        if (!(await verifyHost(req))) {
          sendError(res, 403, 'Forbidden', [])
          return
        }
        try {
          const body = await readJsonBody(req)
          const result = await service.invokeCloudSync('xworkmate.sync.session.pull', body)
          sendJson(res, 200, { ok: true, result })
        } catch (error) {
          const status = error instanceof AccountsSvcPlusError ? error.statusCode : 400
          const message = error instanceof Error ? error.message : String(error)
          sendError(res, status, message, service.getKnownSecretsForRedaction())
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
