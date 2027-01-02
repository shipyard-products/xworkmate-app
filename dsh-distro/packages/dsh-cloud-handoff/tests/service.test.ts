import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_HANDOFF_EDITION_DEFAULTS,
  CloudHandoffError,
  CloudHandoffService,
  Config,
  resolveCloudHandoffConfig,
  type MemorySyncAdapter,
  type SvcPlusAccountLike,
  type WorkspaceSyncAdapter,
} from '../src/index.js'

const tempDirs: string[] = []

function makeTempStateFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cloud-handoff-svc-'))
  tempDirs.push(dir)
  return join(dir, 'state.json')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function createMockAccount(options: {
  readonly enabled?: boolean
  readonly edition?: 'desktop' | 'cloud-web'
  readonly tenantId?: string | null
  readonly bridgeServerUrl?: string | null
  readonly secrets?: readonly string[]
  readonly invokeCloudSync?: SvcPlusAccountLike['invokeCloudSync']
} = {}): {
  readonly account: SvcPlusAccountLike
  readonly invokeSpy: ReturnType<typeof vi.fn<SvcPlusAccountLike['invokeCloudSync']>>
} {
  const enabled = options.enabled ?? true
  const edition = options.edition ?? 'desktop'
  const tenantId = options.tenantId === undefined ? 'tenant-alpha' : options.tenantId
  const bridgeServerUrl =
    options.bridgeServerUrl === undefined ? 'https://xworkmate-cloud.svc.plus' : options.bridgeServerUrl

  const invokeSpy = vi.fn<SvcPlusAccountLike['invokeCloudSync']>(
    options.invokeCloudSync ?? (async () => ({ ok: true }) as never),
  )

  const account: SvcPlusAccountLike = {
    getCloudSyncStatus: () => ({
      enabled,
      edition,
      tenantId,
      bridgeEndpointHost: bridgeServerUrl ? new URL(bridgeServerUrl).host : null,
      lastSyncAtMs: enabled ? 1_766_900_000_000 : null,
      lastError: null,
    }),
    getTenantSessionContext: () => ({
      authenticated: enabled,
      tenantId,
      userId: enabled ? 'user-alpha' : null,
      role: 'tenant',
      edition,
      bridgeServerUrl,
      memoryNamespace: tenantId ? `tenant:${tenantId}:user:user-alpha` : null,
    }),
    invokeCloudSync: invokeSpy,
    getKnownSecretsForRedaction: () => options.secrets ?? ['bridge_tok_super_secret_xyz'],
  }

  return { account, invokeSpy }
}

function createLiveSessionCtx(sessionId: string, events: unknown[], workspaceDir?: string): Context {
  const ctx = new Context()
  const origGet = ctx.get.bind(ctx)
  ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) => {
    if (key === 'sessions') {
      return {
        get: (id: string) =>
          id === sessionId
            ? {
                id: sessionId,
                title: 'Live Desktop Investigation',
                ownEvents: () => events,
                snapshot: () => ({ metadata: { model: 'deepseek-r1' } }),
              }
            : undefined,
      }
    }
    if (key === 'workspaceRegistry' && workspaceDir) {
      return {
        resolveBySession: (id: string) => (id === sessionId ? { directory: workspaceDir } : undefined),
      }
    }
    return origGet(key as never)
  }
  return ctx
}

describe('CloudHandoffService', () => {
  it('handoffToCloud collects live DSH events, pushes cloud-relay, orchestrates workspace & memory sync, persists 0600 state with zero secrets, and returns zero-token URL', async () => {
    const stateFilePath = makeTempStateFile()
    const secretToken = 'bridge_tok_super_secret_xyz'
    const ctx = createLiveSessionCtx(
      'sess-live-01',
      [
        { seq: 1, type: 'message', role: 'user', content: 'Inspect prod rollout' },
        { seq: 2, type: 'message', role: 'assistant', content: 'Checking pods now' },
      ],
      '/tmp/fake-workspace',
    )

    const { account, invokeSpy } = createMockAccount({
      secrets: [secretToken],
      invokeCloudSync: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.sync.session.push') {
          expect(params?.sessionId).toBe('sess-live-01')
          expect((params?.metadata as Record<string, unknown>)?.executionMode).toBe('cloud-relay')
          expect((params?.metadata as Record<string, unknown>)?.model).toBe('deepseek-r1')
          expect(Array.isArray(params?.events)).toBe(true)
          expect((params?.events as unknown[]).length).toBe(2)
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: 'sess-live-01',
            revision: 1,
            lastSeq: 2,
            updatedAt: '2026-12-28T15:00:00.000Z',
          } as T
        }
        throw new Error(`Unexpected RPC call: ${method}`)
      },
    })

    const workspaceSync: WorkspaceSyncAdapter = {
      pushWorkspaceToCloud: vi.fn(async (_adapterCtx, input) => ({
        workspaceId: input.workspaceId,
        revision: 4,
        uploaded: ['src/index.ts'],
        unchanged: ['README.md'],
        skipped: [],
      })),
      pullWorkspaceFromCloud: vi.fn(),
    }

    const memorySync: MemorySyncAdapter = {
      syncDesktopMemoryWithCloud: vi.fn(async () => ({
        namespace: 'tenant:tenant-alpha:user:user-alpha',
        revision: 3,
        mergedCount: 2,
        tombstoneCount: 0,
      })),
    }

    const service = new CloudHandoffService(
      ctx,
      {},
      {
        accountService: account,
        workspaceSync,
        memorySync,
        stateFilePath,
        now: () => 1_766_934_000_000,
      },
    )

    const result = await service.handoffToCloud({
      sessionId: 'sess-live-01',
      workspaceId: 'ws-alpha',
      memoryEntries: [{ id: 'mem-1', content: 'remember zero-secret sync', updatedAt: '2026-12-28T14:59:00.000Z' }],
    })

    expect(result.ok).toBe(true)
    expect(result.cloudUrl).toBe('https://xworkmate-cloud.svc.plus/?handoffSession=sess-live-01')
    expect(result.cloudUrl).not.toContain('token')
    expect(result.cloudUrl).not.toContain(secretToken)
    expect(result.record).toMatchObject({
      sessionId: 'sess-live-01',
      title: 'Live Desktop Investigation',
      mode: 'cloud-relay',
      revision: 1,
      lastSeq: 2,
      workspaceId: 'ws-alpha',
      workspaceRevision: 4,
      memoryRevision: 3,
      cloudUrl: 'https://xworkmate-cloud.svc.plus/?handoffSession=sess-live-01',
    })
    expect(workspaceSync.pushWorkspaceToCloud).toHaveBeenCalledWith(
      expect.anything(),
      { workspaceId: 'ws-alpha', localDir: '/tmp/fake-workspace' },
    )
    expect(memorySync.syncDesktopMemoryWithCloud).toHaveBeenCalledTimes(1)
    expect(invokeSpy).toHaveBeenCalledTimes(1)

    // Verify 0600 file permissions and zero secrets persisted on disk.
    const mode = statSync(stateFilePath).mode & 0o777
    expect(mode).toBe(0o600)
    const rawDisk = readFileSync(stateFilePath, 'utf8')
    expect(rawDisk).not.toContain(secretToken)
    const parsedDisk = JSON.parse(rawDisk) as { v: number; sessions: Array<{ sessionId: string }> }
    expect(parsedDisk.v).toBe(1)
    expect(parsedDisk.sessions[0]?.sessionId).toBe('sess-live-01')
  })

  it('sendRelayTurn pulls and pushes incremented revision and seq', async () => {
    const ctx = new Context()
    let storedRevision = 2
    let storedEvents = [
      { seq: 1, type: 'message', role: 'user', content: 'first' },
      { seq: 2, type: 'message', role: 'assistant', content: 'second' },
    ]

    const { account, invokeSpy } = createMockAccount({
      invokeCloudSync: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.sync.session.pull') {
          expect(params).toEqual({ sessionId: 'sess-relay-1', afterSeq: 0 })
          return {
            ok: true,
            sessionId: 'sess-relay-1',
            title: 'Relay Session',
            revision: storedRevision,
            lastSeq: 2,
            events: storedEvents,
            metadata: { executionMode: 'cloud-relay' },
          } as T
        }
        if (method === 'xworkmate.sync.session.push') {
          expect(params?.expectedRevision).toBe(2)
          const events = params?.events as Array<{ seq: number; content: string }>
          expect(events).toHaveLength(3)
          expect(events[2]).toMatchObject({ seq: 3, content: 'continue on cloud' })
          storedRevision = 3
          storedEvents = events as typeof storedEvents
          return {
            ok: true,
            sessionId: 'sess-relay-1',
            revision: 3,
            lastSeq: 3,
            updatedAt: '2026-12-28T15:05:00.000Z',
          } as T
        }
        throw new Error(`Unexpected RPC call: ${method}`)
      },
    })

    const service = new CloudHandoffService(ctx, {}, { accountService: account, inMemoryOnly: true })
    const relayRes = await service.sendRelayTurn({
      sessionId: 'sess-relay-1',
      content: 'continue on cloud',
    })

    expect(relayRes.ok).toBe(true)
    expect(relayRes.appendedSeq).toBe(3)
    expect(relayRes.record).toMatchObject({
      sessionId: 'sess-relay-1',
      mode: 'cloud-relay',
      revision: 3,
      lastSeq: 3,
    })
    expect(invokeSpy).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('resumeLocal pulls incremental afterSeq events, orchestrates workspaceSync.pullWorkspaceFromCloud, and switches mode back to local', async () => {
    const ctx = new Context()
    const { account } = createMockAccount({
      invokeCloudSync: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.sync.session.push') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: 'sess-resume-1',
            revision: 1,
            lastSeq: 2,
            updatedAt: '2026-12-28T15:00:00.000Z',
          } as T
        }
        if (method === 'xworkmate.sync.session.pull') {
          expect(params).toEqual({ sessionId: 'sess-resume-1', afterSeq: 2 })
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: 'sess-resume-1',
            title: 'Resumed Session',
            revision: 4,
            lastSeq: 5,
            updatedAt: '2026-12-28T15:10:00.000Z',
            truncated: false,
            metadata: { executionMode: 'cloud-relay' },
            events: [
              { seq: 3, type: 'message', role: 'user', content: 'cloud prompt' },
              { seq: 4, type: 'tool', content: 'patched file' },
              { seq: 5, type: 'message', role: 'assistant', content: 'done' },
            ],
          } as T
        }
        throw new Error(`Unexpected RPC call: ${method}`)
      },
    })

    const workspaceSync: WorkspaceSyncAdapter = {
      pushWorkspaceToCloud: vi.fn(async (_ctx, input) => ({
        workspaceId: input.workspaceId,
        revision: 1,
        uploaded: ['a.ts'],
        unchanged: [],
        skipped: [],
      })),
      pullWorkspaceFromCloud: vi.fn(async (_ctx, input) => ({
        workspaceId: input.workspaceId,
        found: true,
        revision: 2,
        downloaded: ['a.ts', 'b.ts'],
        unchanged: [],
        skipped: [],
      })),
    }

    const service = new CloudHandoffService(
      ctx,
      {},
      { accountService: account, workspaceSync, inMemoryOnly: true },
    )

    await service.handoffToCloud({
      sessionId: 'sess-resume-1',
      events: [
        { seq: 1, content: 'one' },
        { seq: 2, content: 'two' },
      ],
      workspaceId: 'ws-resume',
      workspaceDir: '/tmp/resume-ws',
      includeMemory: false,
    })

    const resumed = await service.resumeLocal({
      sessionId: 'sess-resume-1',
      workspaceDir: '/tmp/resume-ws',
    })

    expect(resumed.ok).toBe(true)
    expect(resumed.revision).toBe(4)
    expect(resumed.lastSeq).toBe(5)
    expect(resumed.events.map((e) => e.seq)).toEqual([3, 4, 5])
    expect(resumed.record.mode).toBe('local')
    expect(resumed.record.workspaceRevision).toBe(2)
    expect(resumed.workspacePull).toEqual({
      workspaceId: 'ws-resume',
      found: true,
      revision: 2,
      downloaded: ['a.ts', 'b.ts'],
      unchanged: [],
      skipped: [],
    })
    expect(workspaceSync.pullWorkspaceFromCloud).toHaveBeenCalledWith(
      expect.anything(),
      { workspaceId: 'ws-resume', localDir: '/tmp/resume-ws' },
    )
    await ctx.fiber.dispose()
  })

  it('surfaces 409 sync_conflict with serverRevision while preserving local tracked state', async () => {
    const ctx = new Context()
    let pushCount = 0
    const { account } = createMockAccount({
      invokeCloudSync: async <T,>(method: string): Promise<T> => {
        if (method === 'xworkmate.sync.session.push') {
          pushCount += 1
          if (pushCount === 1) {
            return {
              ok: true,
              tenantId: 'tenant-alpha',
              sessionId: 'sess-conflict-1',
              revision: 2,
              lastSeq: 1,
              updatedAt: '2026-12-28T15:00:00.000Z',
            } as T
          }
          const conflictErr = Object.assign(
            new Error('sync_conflict: expected revision 2, server revision is 5'),
            { statusCode: 409, errorCode: 'sync_conflict' },
          )
          throw conflictErr
        }
        throw new Error(`Unexpected RPC call: ${method}`)
      },
    })

    const service = new CloudHandoffService(ctx, {}, { accountService: account, inMemoryOnly: true })
    await service.handoffToCloud({
      sessionId: 'sess-conflict-1',
      events: [{ seq: 1, content: 'initial' }],
      includeWorkspace: false,
      includeMemory: false,
    })

    let caught: unknown
    try {
      await service.handoffToCloud({
        sessionId: 'sess-conflict-1',
        events: [{ seq: 1, content: 'stale overwrite' }],
        includeWorkspace: false,
        includeMemory: false,
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(CloudHandoffError)
    const handoffErr = caught as CloudHandoffError
    expect(handoffErr.statusCode).toBe(409)
    expect(handoffErr.errorCode).toBe('sync_conflict')
    expect(handoffErr.details).toEqual({ serverRevision: 5 })

    // Local tracked record remains intact at revision 2.
    expect(service.getSessionRecord('sess-conflict-1')).toMatchObject({
      sessionId: 'sess-conflict-1',
      revision: 2,
      lastSeq: 1,
    })
    await ctx.fiber.dispose()
  })

  it('fails closed with 401 when svcplusAccount is disconnected or signed out', async () => {
    const ctx = new Context()
    const { account, invokeSpy } = createMockAccount({ enabled: false, tenantId: null })
    const service = new CloudHandoffService(ctx, {}, { accountService: account, inMemoryOnly: true })

    await expect(
      service.handoffToCloud({ sessionId: 'sess-unauth-1' }),
    ).rejects.toMatchObject({
      name: 'CloudHandoffError',
      statusCode: 401,
      errorCode: 'bridge_disconnected',
    })

    await expect(
      service.resumeLocal({ sessionId: 'sess-unauth-1' }),
    ).rejects.toMatchObject({
      statusCode: 401,
      errorCode: 'bridge_disconnected',
    })

    await expect(
      service.sendRelayTurn({ sessionId: 'sess-unauth-1', content: 'hello' }),
    ).rejects.toMatchObject({
      statusCode: 401,
      errorCode: 'bridge_disconnected',
    })

    expect(invokeSpy).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('runs optional dsh-env-sync preflight returning missing tools/secretRefs and fails open on error or timeout', async () => {
    const { account } = createMockAccount({
      invokeCloudSync: async <T,>() =>
        ({
          ok: true,
          tenantId: 'tenant-alpha',
          sessionId: 'sess-preflight-1',
          revision: 1,
          lastSeq: 1,
          updatedAt: '2026-12-29T07:45:00.000Z',
        }) as T,
    })

    // 1) Enabled dsh-env-sync returns structured missingTools & missingSecretRefs (key names only)
    const ctx1 = new Context()
    const activeService = new CloudHandoffService(
      ctx1,
      {},
      {
        accountService: account,
        inMemoryOnly: true,
        envSync: {
          isEnabled: async () => true,
          getReconcilePlan: async () => ({
            plan: {
              missingTools: [{ id: 'flutter' }, { id: 'jq' }],
              missingSecretRefs: [{ key: 'OPENAI_API_KEY' }],
            },
          }),
        },
      },
    )
    const okRes = await activeService.handoffToCloud({
      sessionId: 'sess-preflight-1',
      events: [{ seq: 1, content: 'hi' }],
      includeWorkspace: false,
      includeMemory: false,
    })
    expect(okRes.envPreflight).toEqual({
      checked: true,
      missingTools: ['flutter', 'jq'],
      missingSecretRefs: ['OPENAI_API_KEY'],
      warning: 'missing tools on cloud-web: flutter, jq; missing secret refs on cloud-web: OPENAI_API_KEY',
    })
    await ctx1.fiber.dispose()

    // 2) Disabled dsh-env-sync skips cleanly without warning
    const ctx2 = new Context()
    const disabledService = new CloudHandoffService(
      ctx2,
      {},
      {
        accountService: account,
        inMemoryOnly: true,
        envSync: {
          isEnabled: async () => false,
          getDiff: vi.fn(),
        },
      },
    )
    const disabledRes = await disabledService.handoffToCloud({
      sessionId: 'sess-preflight-2',
      events: [{ seq: 1, content: 'hi' }],
      includeWorkspace: false,
      includeMemory: false,
    })
    expect(disabledRes.envPreflight).toEqual({
      checked: false,
      missingTools: [],
      missingSecretRefs: [],
    })
    await ctx2.fiber.dispose()

    // 3) Failing / timing-out dsh-env-sync fails open so handoff still succeeds with redacted warning
    const ctx3 = new Context()
    const flakyService = new CloudHandoffService(
      ctx3,
      {},
      {
        accountService: account,
        inMemoryOnly: true,
        envPreflightTimeoutMs: 25,
        envSync: {
          isEnabled: async () => true,
          getDiff: async () => new Promise(() => {}),
        },
      },
    )
    const timeoutRes = await flakyService.handoffToCloud({
      sessionId: 'sess-preflight-3',
      events: [{ seq: 1, content: 'hi' }],
      includeWorkspace: false,
      includeMemory: false,
    })
    expect(timeoutRes.ok).toBe(true)
    expect(timeoutRes.envPreflight?.checked).toBe(false)
    expect(timeoutRes.envPreflight?.warning).toMatch(/timed out/)
    await ctx3.fiber.dispose()

    const ctx4 = new Context()
    const errorService = new CloudHandoffService(
      ctx4,
      {},
      {
        accountService: account,
        inMemoryOnly: true,
        envSync: {
          isEnabled: async () => true,
          getDiff: async () => {
            throw new Error('upstream boom bridge_tok_super_secret_xyz')
          },
        },
      },
    )
    const errRes = await errorService.handoffToCloud({
      sessionId: 'sess-preflight-4',
      events: [{ seq: 1, content: 'hi' }],
      includeWorkspace: false,
      includeMemory: false,
    })
    expect(errRes.ok).toBe(true)
    expect(errRes.envPreflight?.checked).toBe(false)
    expect(errRes.envPreflight?.warning).toContain('[REDACTED]')
    expect(errRes.envPreflight?.warning).not.toContain('bridge_tok_super_secret_xyz')
    await ctx4.fiber.dispose()
  })

  it('supports alternating Desktop <-> Cloud-Web relay on exact same sessionId with zero duplicates', async () => {
    // Shared in-memory mock xworkmate-bridge store
    const bridgeStore = new Map<string, {
      sessionId: string
      title: string
      revision: number
      lastSeq: number
      metadata: Record<string, unknown>
      events: Array<{ seq: number; type?: string; role?: string; content?: unknown; payload?: Record<string, unknown>; createdAt?: string }>
    }>()

    const makeBridgeAccount = (edition: 'desktop' | 'cloud-web') => createMockAccount({
      edition,
      invokeCloudSync: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.sync.session.push') {
          const sessionId = String(params?.sessionId)
          const existing = bridgeStore.get(sessionId)
          const expected = params?.expectedRevision as number | undefined
          if (expected !== undefined && (existing?.revision ?? 0) !== expected) {
            throw Object.assign(
              new Error(`sync_conflict: server revision is ${existing?.revision ?? 0}`),
              { statusCode: 409, errorCode: 'sync_conflict' },
            )
          }
          const events = (params?.events as typeof bridgeStore extends Map<string, infer V> ? V['events'] : never) ?? []
          const next = {
            sessionId,
            title: String(params?.title ?? sessionId),
            revision: (existing?.revision ?? 0) + 1,
            lastSeq: events.length,
            metadata: (params?.metadata as Record<string, unknown>) ?? {},
            events: [...events],
          }
          bridgeStore.set(sessionId, next)
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId,
            revision: next.revision,
            lastSeq: next.lastSeq,
            updatedAt: '2026-12-31T06:30:00.000Z',
          } as T
        }
        if (method === 'xworkmate.sync.session.pull') {
          const sessionId = String(params?.sessionId)
          const afterSeq = Number(params?.afterSeq ?? 0)
          const stored = bridgeStore.get(sessionId)
          if (!stored) {
            throw Object.assign(new Error('not found'), { statusCode: 404, errorCode: 'not_found' })
          }
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId,
            title: stored.title,
            revision: stored.revision,
            lastSeq: stored.lastSeq,
            updatedAt: '2026-12-31T06:30:00.000Z',
            truncated: false,
            metadata: stored.metadata,
            events: stored.events.filter((ev) => ev.seq > afterSeq),
          } as T
        }
        throw new Error(`Unexpected RPC: ${method}`)
      },
    })

    const makePersistHost = (initial?: Map<string, { header: Record<string, unknown>; events: Array<Record<string, unknown>> }>) => {
      const persisted = initial ?? new Map<string, { header: Record<string, unknown>; events: Array<Record<string, unknown>> }>()
      const ctx = new Context()
      const origGet = ctx.get.bind(ctx)
      ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) => {
        if (key === 'sessionPersistence') {
          return {
            formatVersion: 4,
            open: async (id: string) => {
              const entry = persisted.get(id)
              if (!entry) throw new Error('not found')
              return {
                header: entry.header,
                read: async (offset = 0) => ({ events: entry.events.slice(offset) }),
                append: async (batch: Array<Record<string, unknown>>) => {
                  entry.events.push(...batch)
                },
                flush: async () => undefined,
                close: async () => undefined,
              }
            },
            create: async (header: Record<string, unknown>) => {
              const id = String(header.id)
              const entry = { header: { ...header }, events: [] as Array<Record<string, unknown>> }
              persisted.set(id, entry)
              return {
                header: entry.header,
                read: async (offset = 0) => ({ events: entry.events.slice(offset) }),
                append: async (batch: Array<Record<string, unknown>>) => {
                  entry.events.push(...batch)
                },
                flush: async () => undefined,
                close: async () => undefined,
              }
            },
          }
        }
        return origGet(key as never)
      }
      return { ctx, persisted }
    }

    const mkUser = (seq: number, text: string) => ({
      type: 'user/message',
      seq,
      time: 1_766_934_000_000 + seq * 1000,
      surfaceOp: 'append',
      data: { id: `u-${seq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
    })
    const mkAsst = (seq: number, text: string) => ({
      type: 'assistant/message',
      seq,
      time: 1_766_934_000_000 + seq * 1000,
      surfaceOp: 'append',
      data: {
        turn: seq,
        step: 1,
        stream: [],
        message: {
          id: `a-${seq}`,
          role: 'assistant',
          source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' },
          content: [{ type: 'text', text }],
        },
      },
    })

    const sessionId = 'sess-alt-01'
    const desktop = makePersistHost(new Map([
      [sessionId, {
        header: { version: 4, id: sessionId, createdAt: 1_766_934_000_000, isSeeded: false, delegationDepth: 0 },
        events: [mkUser(0, 'd1'), mkAsst(1, 'd2'), mkUser(2, 'd3')],
      }],
    ]))
    const cloud = makePersistHost()
    const desktopSvc = new CloudHandoffService(desktop.ctx, {}, { accountService: makeBridgeAccount('desktop').account, inMemoryOnly: true })
    // Explicitly opt into allowPushToCloud: true on cloudSvc to exercise bidirectional push/pull sync.
    const cloudSvc = new CloudHandoffService(cloud.ctx, { allowPushToCloud: true }, { accountService: makeBridgeAccount('cloud-web').account, inMemoryOnly: true })

    // 1) Desktop -> Cloud (rev 1, 3 events)
    const p1 = await desktopSvc.handoffToCloud({ sessionId, includeWorkspace: false, includeMemory: false, skipEnvPreflight: true })
    expect(p1.record.revision).toBe(1)
    expect(p1.record.lastSeq).toBe(3)

    // 2) Cloud pulls & creates exact same sessionId (3 events)
    const cPull1 = await cloudSvc.pullSession({ sessionId })
    expect(cPull1.materialized).toMatchObject({ action: 'created', sessionId, appendedCount: 3, totalSeq: 3 })
    expect([...cloud.persisted.keys()]).toEqual([sessionId])

    // 3) Cloud appends 2 turns and pushes (rev 2, 5 events)
    cloud.persisted.get(sessionId)!.events.push(mkAsst(3, 'c4'), mkUser(4, 'c5'))
    const p2 = await cloudSvc.handoffToCloud({ sessionId, includeWorkspace: false, includeMemory: false, skipEnvPreflight: true })
    expect(p2.record.revision).toBe(2)
    expect(p2.record.lastSeq).toBe(5)

    // 4) Desktop resumes locally: pulls ONLY the 2 new turns and appends in place (5 total, 0 duplicates!)
    const dResume1 = await desktopSvc.resumeLocal({ sessionId })
    expect(dResume1.events.map((e) => e.seq)).toEqual([4, 5])
    expect(dResume1.materialized).toMatchObject({ action: 'appended', sessionId, appendedCount: 2, totalSeq: 5 })
    expect([...desktop.persisted.keys()]).toEqual([sessionId])
    expect(desktop.persisted.get(sessionId)!.events).toHaveLength(5)

    // 5) Desktop appends 2 more turns and pushes (rev 3, 7 events)
    desktop.persisted.get(sessionId)!.events.push(mkAsst(5, 'd6'), mkUser(6, 'd7'))
    const p3 = await desktopSvc.handoffToCloud({ sessionId, includeWorkspace: false, includeMemory: false, skipEnvPreflight: true })
    expect(p3.record.revision).toBe(3)
    expect(p3.record.lastSeq).toBe(7)

    // 6) Cloud pulls ONLY the 2 new turns and appends in place (7 total, 0 duplicates!)
    const cPull2 = await cloudSvc.pullSession({ sessionId })
    expect(cPull2.events.map((e) => e.seq)).toEqual([6, 7])
    expect(cPull2.materialized).toMatchObject({ action: 'appended', sessionId, appendedCount: 2, totalSeq: 7 })
    expect([...cloud.persisted.keys()]).toEqual([sessionId])
    expect(cloud.persisted.get(sessionId)!.events).toHaveLength(7)

    await desktop.ctx.fiber.dispose()
    await cloud.ctx.fiber.dispose()
  })

  it('handoffToCloud with mergeStrategy pull-and-push recovers cleanly from 409 sync_conflict', async () => {
    const bridgeEvents = [
      { seq: 1, type: 'message', role: 'user', content: 'base' },
      { seq: 2, type: 'message', role: 'assistant', content: 'cloud update' },
    ]
    let pushAttempt = 0
    const { account } = createMockAccount({
      invokeCloudSync: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        if (method === 'xworkmate.sync.session.push') {
          pushAttempt += 1
          if (pushAttempt === 1) {
            return { ok: true, tenantId: 'tenant-alpha', sessionId: 'sess-merge-1', revision: 1, lastSeq: 1, updatedAt: '2026-12-31T06:00:00Z' } as T
          }
          if (pushAttempt === 2) {
            throw Object.assign(new Error('sync_conflict: server revision is 2'), { statusCode: 409, errorCode: 'sync_conflict' })
          }
          expect(params?.expectedRevision).toBe(2)
          expect((params?.events as Array<{ seq: number }>).map((e) => e.seq)).toEqual([1, 2, 3])
          return { ok: true, tenantId: 'tenant-alpha', sessionId: 'sess-merge-1', revision: 3, lastSeq: 3, updatedAt: '2026-12-31T06:05:00Z' } as T
        }
        if (method === 'xworkmate.sync.session.pull') {
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: 'sess-merge-1',
            title: 'Merge Session',
            revision: 2,
            lastSeq: 2,
            updatedAt: '2026-12-31T06:02:00Z',
            truncated: false,
            metadata: {},
            events: bridgeEvents,
          } as T
        }
        throw new Error(`Unexpected RPC: ${method}`)
      },
    })

    const ctx = new Context()
    const svc = new CloudHandoffService(ctx, {}, { accountService: account, inMemoryOnly: true })
    await svc.handoffToCloud({
      sessionId: 'sess-merge-1',
      events: [{ seq: 1, type: 'message', role: 'user', content: 'base' }],
      includeWorkspace: false,
      includeMemory: false,
      skipEnvPreflight: true,
    })

    const merged = await svc.handoffToCloud({
      sessionId: 'sess-merge-1',
      events: [
        { seq: 1, type: 'message', role: 'user', content: 'base' },
        { seq: 3, type: 'message', role: 'user', content: 'local extra' },
      ],
      mergeStrategy: 'pull-and-push',
      includeWorkspace: false,
      includeMemory: false,
      skipEnvPreflight: true,
    })

    expect(merged.ok).toBe(true)
    expect(merged.mergedFromCloud).toBe(true)
    expect(merged.record.revision).toBe(3)
    expect(merged.record.lastSeq).toBe(3)
    await ctx.fiber.dispose()
  })

  it('resolves runtime edition with strict precedence: config > env > account > desktop', async () => {
    const originalEnv = process.env.XWORKMATE_RUNTIME_EDITION
    const contexts: Context[] = []
    const nextCtx = () => {
      const c = new Context()
      contexts.push(c)
      return c
    }
    try {
      const { account: cloudAccount } = createMockAccount({ edition: 'cloud-web' })
      const { account: desktopAccount } = createMockAccount({ edition: 'desktop' })

      // 1) Explicit config overrides env and account.
      process.env.XWORKMATE_RUNTIME_EDITION = 'desktop'
      const cfgCloud = new CloudHandoffService(nextCtx(), { edition: 'cloud-web' }, { accountService: desktopAccount, inMemoryOnly: true })
      expect(cfgCloud.getEffectiveEdition()).toBe('cloud-web')
      expect((await cfgCloud.getStatus()).edition).toBe('cloud-web')

      process.env.XWORKMATE_RUNTIME_EDITION = 'cloud-web'
      const cfgDesktop = new CloudHandoffService(nextCtx(), { edition: 'desktop' }, { accountService: cloudAccount, inMemoryOnly: true })
      expect(cfgDesktop.getEffectiveEdition()).toBe('desktop')

      // 2) Auto config defers to XWORKMATE_RUNTIME_EDITION over account.
      const autoEnv = new CloudHandoffService(nextCtx(), { edition: 'auto' }, { accountService: desktopAccount, inMemoryOnly: true })
      expect(autoEnv.getEffectiveEdition()).toBe('cloud-web')

      // 3) Unset env defers to svcplusAccount.edition.
      delete process.env.XWORKMATE_RUNTIME_EDITION
      const autoAcct = new CloudHandoffService(nextCtx(), {}, { accountService: cloudAccount, inMemoryOnly: true })
      expect(autoAcct.getEffectiveEdition()).toBe('cloud-web')

      // 4) No account defaults to desktop.
      const fallbackSvc = new CloudHandoffService(nextCtx(), {}, { inMemoryOnly: true })
      expect(fallbackSvc.getEffectiveEdition()).toBe('desktop')
    } finally {
      for (const c of contexts) {
        await c.fiber.dispose()
      }
      if (originalEnv === undefined) delete process.env.XWORKMATE_RUNTIME_EDITION
      else process.env.XWORKMATE_RUNTIME_EDITION = originalEnv
    }
  })

  it('skips synthetic dsh-chat-import-workspace dirs and treats pushWorkspaceToCloud errors as non-fatal workspaceSyncWarning', async () => {
    const secretToken = 'bridge_tok_super_secret_ws'
    const ctx1 = new Context()
    const { account, invokeSpy } = createMockAccount({
      secrets: [secretToken],
      invokeCloudSync: async <T,>(method: string, _params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T> => {
        if (method === 'xworkmate.sync.session.push') {
          expect(opts?.timeoutMs).toBe(30_000)
          return {
            ok: true,
            tenantId: 'tenant-alpha',
            sessionId: 'import-08bb6622-0001',
            revision: 1,
            lastSeq: 1,
            updatedAt: '2026-12-31T07:00:00Z',
          } as T
        }
        throw new Error(`Unexpected RPC: ${method}`)
      },
    })

    const workspaceSync: WorkspaceSyncAdapter = {
      pushWorkspaceToCloud: vi.fn(async () => {
        throw new Error(`ENOENT while syncing ${secretToken}`)
      }),
      pullWorkspaceFromCloud: vi.fn(),
    }

    const svc = new CloudHandoffService(ctx1, {}, { accountService: account, workspaceSync, inMemoryOnly: true })

    // 1) Synthetic dsh-chat-import-workspace skips pushWorkspaceToCloud entirely.
    const syntheticRes = await svc.handoffToCloud({
      sessionId: 'import-08bb6622-0001',
      events: [{ seq: 1, type: 'message', role: 'user', content: 'imported chat' }],
      workspaceDir: '/Users/dev/.dsh/dsh-chat-import-workspace',
      includeMemory: false,
      skipEnvPreflight: true,
    })
    expect(syntheticRes.ok).toBe(true)
    expect(syntheticRes.record.revision).toBe(1)
    expect(syntheticRes.workspaceSync).toBeUndefined()
    expect(syntheticRes.workspaceSyncWarning).toContain('synthetic directory')
    expect(workspaceSync.pushWorkspaceToCloud).not.toHaveBeenCalled()
    expect(svc.getSessionRecord('import-08bb6622-0001')?.revision).toBe(1)

    // 2) Real project workspace error is caught, redacted, and NEVER fails session push.
    const failedWsRes = await svc.handoffToCloud({
      sessionId: 'import-08bb6622-0001',
      events: [{ seq: 1, type: 'message', role: 'user', content: 'imported chat' }],
      workspaceDir: '/Users/dev/project-alpha',
      includeMemory: false,
      skipEnvPreflight: true,
    })
    expect(failedWsRes.ok).toBe(true)
    expect(workspaceSync.pushWorkspaceToCloud).toHaveBeenCalledTimes(1)
    expect(failedWsRes.workspaceSync).toBeUndefined()
    expect(failedWsRes.workspaceSyncWarning).toContain('[REDACTED]')
    expect(failedWsRes.workspaceSyncWarning).not.toContain(secretToken)
    expect(invokeSpy).toHaveBeenCalledTimes(2)
    await ctx1.fiber.dispose()
  })

  it('exposes planned agentTeams capabilities and rejects cloud-agent-teams targetMode with 501', async () => {
    const ctx = new Context()
    const { account, invokeSpy } = createMockAccount()
    const svc = new CloudHandoffService(ctx, {}, { accountService: account, inMemoryOnly: true })

    const status = await svc.getStatus()
    expect(status.capabilities).toEqual({
      supportedTargetModes: ['cloud-relay'],
      agentTeams: {
        status: 'planned',
        pluginId: '@nanmicoder/dsh-agent-teams',
      },
    })

    await expect(
      svc.handoffToCloud({
        sessionId: 'sess-team-1',
        targetMode: 'cloud-agent-teams',
        agentTeamContext: { scenarioId: 'sc-1', teamId: 'team-ops', roleHint: 'lead' },
      }),
    ).rejects.toMatchObject({
      name: 'CloudHandoffError',
      statusCode: 501,
      errorCode: 'target_mode_not_enabled',
    })

    await expect(
      svc.handoffToCloud({
        sessionId: 'sess-team-1',
        targetMode: 'invalid-mode' as never,
      }),
    ).rejects.toMatchObject({
      name: 'CloudHandoffError',
      statusCode: 400,
      errorCode: 'invalid_target_mode',
    })

    expect(invokeSpy).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('resolves distinct per-edition default config presets for desktop vs cloud-web, honors explicit overrides, and enforces allowPushToCloud=false on cloud-web', async () => {
    // 1) Schema keeps edition-dependent fields undefined when omitted so Cloud-Web false defaults are never masked.
    const parsedEmpty = Config({})
    expect(parsedEmpty.edition).toBe('auto')
    expect(parsedEmpty.syncWorkspaceOnHandoff).toBeUndefined()
    expect(parsedEmpty.syncMemoryOnHandoff).toBeUndefined()
    expect(parsedEmpty.allowPushToCloud).toBeUndefined()
    expect(parsedEmpty.allowOpenInLocalApp).toBeUndefined()
    expect(parsedEmpty.defaultMode).toBeUndefined()

    // 2) Pure preset resolution produces distinct objects for desktop vs cloud-web.
    const desktopDefaults = resolveCloudHandoffConfig('desktop', parsedEmpty)
    const cloudDefaults = resolveCloudHandoffConfig('cloud-web', parsedEmpty)
    expect(desktopDefaults).toEqual(CLOUD_HANDOFF_EDITION_DEFAULTS.desktop)
    expect(cloudDefaults).toEqual(CLOUD_HANDOFF_EDITION_DEFAULTS['cloud-web'])
    expect(desktopDefaults).toEqual({
      edition: 'desktop',
      defaultMode: 'push',
      defaultCloudUrl: 'https://xworkmate-cloud.svc.plus',
      desktopAppScheme: 'xworkmate://handoff',
      syncWorkspaceOnHandoff: true,
      syncMemoryOnHandoff: true,
      allowPushToCloud: true,
      allowOpenInLocalApp: false,
      agentTeamsMode: 'planned',
    })
    expect(cloudDefaults).toEqual({
      edition: 'cloud-web',
      defaultMode: 'pull',
      defaultCloudUrl: 'https://xworkmate-cloud.svc.plus',
      desktopAppScheme: 'xworkmate://handoff',
      syncWorkspaceOnHandoff: false,
      syncMemoryOnHandoff: false,
      allowPushToCloud: false,
      allowOpenInLocalApp: true,
      agentTeamsMode: 'planned',
    })

    // 3) Explicit overrides win over edition defaults.
    const overriddenCloud = resolveCloudHandoffConfig('cloud-web', {
      allowPushToCloud: true,
      syncWorkspaceOnHandoff: true,
      desktopAppScheme: 'xworkmate-dev://handoff',
    })
    expect(overriddenCloud.allowPushToCloud).toBe(true)
    expect(overriddenCloud.syncWorkspaceOnHandoff).toBe(true)
    expect(overriddenCloud.syncMemoryOnHandoff).toBe(false)
    expect(overriddenCloud.allowOpenInLocalApp).toBe(true)
    expect(overriddenCloud.desktopAppScheme).toBe('xworkmate-dev://handoff')

    // 4) Service exposes resolved flags in getStatus() and rejects push on default cloud-web with 403.
    const ctxDesktop = new Context()
    const ctxCloud = new Context()
    try {
      const { account: desktopAcct } = createMockAccount({ edition: 'desktop' })
      const { account: cloudAcct, invokeSpy: cloudInvokeSpy } = createMockAccount({ edition: 'cloud-web' })

      const desktopSvc = new CloudHandoffService(ctxDesktop, {}, { accountService: desktopAcct, inMemoryOnly: true })
      const cloudSvc = new CloudHandoffService(ctxCloud, {}, { accountService: cloudAcct, inMemoryOnly: true })

      expect(await desktopSvc.getStatus()).toMatchObject({
        edition: 'desktop',
        defaultMode: 'push',
        syncWorkspaceOnHandoff: true,
        syncMemoryOnHandoff: true,
        allowPushToCloud: true,
        allowOpenInLocalApp: false,
        desktopAppScheme: 'xworkmate://handoff',
      })
      expect(await cloudSvc.getStatus()).toMatchObject({
        edition: 'cloud-web',
        defaultMode: 'pull',
        syncWorkspaceOnHandoff: false,
        syncMemoryOnHandoff: false,
        allowPushToCloud: false,
        allowOpenInLocalApp: true,
        desktopAppScheme: 'xworkmate://handoff',
      })

      await expect(
        cloudSvc.handoffToCloud({ sessionId: 'sess-cloud-push-blocked' }),
      ).rejects.toMatchObject({
        name: 'CloudHandoffError',
        statusCode: 403,
        errorCode: 'push_disabled_on_edition',
      })
      expect(cloudInvokeSpy).not.toHaveBeenCalled()
    } finally {
      await ctxDesktop.fiber.dispose()
      await ctxCloud.fiber.dispose()
    }
  })
})
