import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  EnvSyncService,
  applyEnvSyncRoutes,
  type SvcPlusAccountLike,
} from '../src/index.js'

type RouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void

function makeReq(options: { readonly method: string; readonly url: string; readonly host?: string }): IncomingMessage {
  const req = Readable.from([]) as unknown as IncomingMessage
  req.method = options.method
  req.url = options.url
  req.headers = { host: options.host ?? '127.0.0.1:13000' }
  return req
}

function makeRes() {
  let raw = ''
  const res = {
    statusCode: 200,
    setHeader() {},
    end(chunk?: string) {
      if (chunk) raw += chunk
    },
  } as unknown as ServerResponse
  return {
    res,
    getStatus: () => res.statusCode,
    getJson: () => JSON.parse(raw) as Record<string, unknown>,
  }
}

describe('GET /api/env-sync/quota', () => {
  it('fails closed with 403 when unauthenticated and returns normalized quota payload when authorized', async () => {
    const ctx = new Context()
    const routes = new Map<string, RouteHandler>()
    let allow = false
    const webServer = {
      verifyDesktop: vi.fn(async () => allow),
      register: (route: { kind: 'exact'; path: string; handler: RouteHandler }) => {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    }
    const origGet = ctx.get.bind(ctx)
    ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) =>
      key === 'webServer' ? webServer : origGet(key as never)

    const invokeSpy = vi.fn<SvcPlusAccountLike['invokeCloudSync']>(async <T,>(method: string) => {
      if (method === 'xworkmate.env.quota.get') {
        return {
          ok: true,
          tenantId: 'tenant-alpha',
          accountId: 'user-alpha',
          tier: 'pro',
          enforce: false,
          retentionDays: 90,
          hot: { usedBytes: 1024, limitBytes: 10 * 1024 ** 3, fileCount: 3 },
          archive: { usedBytes: 4096, limitBytes: 100 * 1024 ** 3, fileCount: 2 },
          prunableItems: [{ kind: 'archive', path: '2026-01-01/old.xwbak.enc', sizeBytes: 512, updatedAt: '2026-01-01T00:00:00Z' }],
        } as T
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })

    const account: SvcPlusAccountLike = {
      getCloudSyncStatus: () => ({
        enabled: true,
        edition: 'desktop',
        tenantId: 'tenant-alpha',
        bridgeEndpointHost: 'xworkmate-cloud.svc.plus',
        lastSyncAtMs: null,
        lastError: null,
      }),
      getTenantSessionContext: () => ({
        authenticated: true,
        tenantId: 'tenant-alpha',
        userId: 'user-alpha',
        role: 'tenant',
        edition: 'desktop',
        bridgeServerUrl: 'https://xworkmate-cloud.svc.plus',
        memoryNamespace: null,
      }),
      invokeCloudSync: invokeSpy,
    }

    const service = new EnvSyncService(
      ctx,
      { enabled: true, pqcArchiveV2Enabled: true, storageQuotaEnforceEnabled: false },
      { accountService: account, env: {} },
    )
    const dispose = applyEnvSyncRoutes(ctx, { service })

    const denied = makeRes()
    await routes.get('/api/env-sync/quota')!(
      makeReq({ method: 'GET', url: '/api/env-sync/quota', host: 'evil.example.com' }),
      denied.res,
    )
    expect(denied.getStatus()).toBe(403)
    expect(invokeSpy).not.toHaveBeenCalled()

    allow = true
    const okRes = makeRes()
    await routes.get('/api/env-sync/quota')!(makeReq({ method: 'GET', url: '/api/env-sync/quota' }), okRes.res)
    expect(okRes.getStatus()).toBe(200)
    expect(okRes.getJson()).toMatchObject({
      ok: true,
      tenantId: 'tenant-alpha',
      accountId: 'user-alpha',
      quota: {
        tier: 'pro',
        hotUsedBytes: 1024,
        retentionDays: 90,
        enforce: false,
      },
    })
    expect(invokeSpy).toHaveBeenCalledWith('xworkmate.env.quota.get', {})

    dispose()
    await ctx.fiber.dispose()
  })
})
