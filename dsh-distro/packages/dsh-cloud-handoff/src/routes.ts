import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import {
  createCloudWebAccountResolver,
  getVerifiedCloudSsoSession,
  type CloudWebAccountResolver,
} from './cloud-web-bridge.js'
import { CloudHandoffError } from './session-collector.js'
import type { CloudHandoffService, HandoffCallOptions } from './service.js'
import type {
  HandoffAgentTeamContext,
  HandoffMergeStrategy,
  HandoffPullInput,
  HandoffPushInput,
  HandoffRelayTurnInput,
  HandoffTargetMode,
} from './types.js'

const MAX_BODY_BYTES = 2 * 1024 * 1024

interface WebRouteLike {
  readonly kind: 'exact'
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void
}

interface WebServerLike {
  register?(route: WebRouteLike): () => void
  verifyDesktop?(req: IncomingMessage): Promise<boolean>
}

export interface CloudHandoffRouteOptions {
  readonly service: CloudHandoffService
  readonly verifyHost?: (req: IncomingMessage) => Promise<boolean>
  readonly cloudWebAccountResolver?: CloudWebAccountResolver
}

function hasVerifiedCloudSsoSession(req: IncomingMessage): boolean {
  return getVerifiedCloudSsoSession(req) !== null
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

function sendError(
  res: ServerResponse,
  service: CloudHandoffService,
  error: unknown,
  extraSecrets: readonly string[] = [],
): void {
  if (error instanceof CloudHandoffError) {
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
      throw new CloudHandoffError({
        statusCode: 413,
        errorCode: 'payload_too_large',
        message: 'Request body exceeds 2 MiB limit',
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
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'invalid_json',
      message: 'Invalid JSON request body',
    })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CloudHandoffError({
      statusCode: 400,
      errorCode: 'invalid_body',
      message: 'Expected JSON object body',
    })
  }
  return parsed as Record<string, unknown>
}

export function applyCloudHandoffRoutes(ctx: Context, options: CloudHandoffRouteOptions): () => void {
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

  const isCloudWebEdition = (): boolean => service.getEffectiveEdition() === 'cloud-web'

  const resolveCallOptions = async (req: IncomingMessage): Promise<{
    readonly callOptions: HandoffCallOptions
    readonly extraSecrets: readonly string[]
  }> => {
    const sso = getVerifiedCloudSsoSession(req)
    if (!sso || !isCloudWebEdition()) {
      return { callOptions: {}, extraSecrets: [] }
    }
    const fallbackScopeKey = `${sso.tenantId ?? 'default'}:${sso.userId ?? 'anon'}`
    const resolved = await cloudWebAccountResolver(req)
    if (!resolved) {
      return {
        callOptions: { userScopeKey: fallbackScopeKey },
        extraSecrets: [],
      }
    }
    return {
      callOptions: {
        accountOverride: resolved.account,
        userScopeKey: resolved.userScopeKey,
      },
      extraSecrets: resolved.account.getKnownSecretsForRedaction?.() ?? [],
    }
  }

  const verifyHost = options.verifyHost ?? (async (req: IncomingMessage) => {
    if (hasVerifiedCloudSsoSession(req)) return true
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
      path: '/api/cloud-handoff/status',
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
      path: '/api/cloud-handoff/sessions',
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
          const url = new URL(req.url ?? '/api/cloud-handoff/sessions', 'http://localhost')
          const rawLimit = Number(url.searchParams.get('limit') ?? '50')
          const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.trunc(rawLimit), 200) : 50
          const result = await service.listCloudSessions(limit, callOptions)
          sendJson(res, 200, { ok: true, ...result })
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/cloud-handoff/handoff',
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
          if (body.targetMode !== undefined && typeof body.targetMode !== 'string') {
            throw new CloudHandoffError({
              statusCode: 400,
              errorCode: 'invalid_target_mode',
              message: 'targetMode must be "cloud-relay" or "cloud-agent-teams"',
            })
          }
          const input: HandoffPushInput = {
            sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
            ...(typeof body.title === 'string' ? { title: body.title } : {}),
            ...(body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
              ? { metadata: body.metadata as Record<string, unknown> }
              : {}),
            ...(Array.isArray(body.events) ? { events: body.events as HandoffPushInput['events'] } : {}),
            ...(typeof body.targetMode === 'string' ? { targetMode: body.targetMode as HandoffTargetMode } : {}),
            ...(body.agentTeamContext && typeof body.agentTeamContext === 'object' && !Array.isArray(body.agentTeamContext)
              ? { agentTeamContext: body.agentTeamContext as HandoffAgentTeamContext }
              : {}),
            ...(typeof body.force === 'boolean' ? { force: body.force } : {}),
            ...(body.mergeStrategy === 'fail' || body.mergeStrategy === 'pull-and-push' || body.mergeStrategy === 'force'
              ? { mergeStrategy: body.mergeStrategy as HandoffMergeStrategy }
              : {}),
            ...(typeof body.expectedRevision === 'number' ? { expectedRevision: body.expectedRevision } : {}),
            ...(typeof body.includeWorkspace === 'boolean' ? { includeWorkspace: body.includeWorkspace } : {}),
            ...(typeof body.workspaceId === 'string' ? { workspaceId: body.workspaceId } : {}),
            ...(typeof body.workspaceDir === 'string' ? { workspaceDir: body.workspaceDir } : {}),
            ...(Array.isArray(body.workspaceFiles) ? { workspaceFiles: body.workspaceFiles as Record<string, unknown>[] } : {}),
            ...(typeof body.includeMemory === 'boolean' ? { includeMemory: body.includeMemory } : {}),
            ...(Array.isArray(body.memoryEntries) ? { memoryEntries: body.memoryEntries as Record<string, unknown>[] } : {}),
            ...(typeof body.skipEnvPreflight === 'boolean' ? { skipEnvPreflight: body.skipEnvPreflight } : {}),
          }
          const result = await service.handoffToCloud(input, callOptions)
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/cloud-handoff/resume-local',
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
          const input: HandoffPullInput = {
            sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
            ...(typeof body.afterSeq === 'number' ? { afterSeq: body.afterSeq } : {}),
            ...(typeof body.full === 'boolean' ? { full: body.full } : {}),
            ...(typeof body.hydrateLocal === 'boolean' ? { hydrateLocal: body.hydrateLocal } : {}),
            ...(typeof body.pullWorkspace === 'boolean' ? { pullWorkspace: body.pullWorkspace } : {}),
            ...(typeof body.workspaceId === 'string' ? { workspaceId: body.workspaceId } : {}),
            ...(typeof body.workspaceDir === 'string' ? { workspaceDir: body.workspaceDir } : {}),
          }
          const result = await service.resumeLocal(input, callOptions)
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/cloud-handoff/pull',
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
          const input: HandoffPullInput = {
            sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
            ...(typeof body.afterSeq === 'number' ? { afterSeq: body.afterSeq } : {}),
            ...(typeof body.full === 'boolean' ? { full: body.full } : {}),
            ...(typeof body.hydrateLocal === 'boolean' ? { hydrateLocal: body.hydrateLocal } : {}),
          }
          const result = await service.pullSession(input, undefined, callOptions)
          sendJson(res, 200, result)
        } catch (error) {
          sendError(res, service, error, extraSecrets)
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/cloud-handoff/relay',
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
          const input: HandoffRelayTurnInput = {
            sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
            content: typeof body.content === 'string' ? body.content : '',
            ...(typeof body.role === 'string' ? { role: body.role } : {}),
            ...(typeof body.type === 'string' ? { type: body.type } : {}),
            ...(body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
              ? { payload: body.payload as Record<string, unknown> }
              : {}),
          }
          const result = await service.sendRelayTurn(input, callOptions)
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
