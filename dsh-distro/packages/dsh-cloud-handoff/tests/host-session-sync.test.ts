import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  buildDesktopHandoffUrl,
  collectLocalSessionSnapshotAsync,
  convertSyncEventsToDshEvents,
  inspectLocalSessionLength,
  isSyntheticWorkspaceDir,
  materializePulledSession,
  sanitizeLosslessJson,
} from '../src/index.js'

interface FakeStoredSession {
  header: Record<string, unknown>
  events: Array<Record<string, unknown>>
}

function createFakeHost(options: {
  readonly liveSessions?: Map<string, {
    id: string
    seq: number
    header?: Record<string, unknown>
    events: Array<Record<string, unknown>>
    append: ReturnType<typeof vi.fn>
    readEvents: ReturnType<typeof vi.fn>
  }>
  readonly persisted?: Map<string, FakeStoredSession>
  readonly throwOwnedOnOpenWrite?: boolean
} = {}) {
  const persisted = options.persisted ?? new Map<string, FakeStoredSession>()
  const liveSessions = options.liveSessions ?? new Map()
  const flushSpy = vi.fn(async () => true)
  const createSpy = vi.fn(async (header: Record<string, unknown>) => {
    const id = String(header.id)
    const entry: FakeStoredSession = { header: { ...header }, events: [] }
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
  })

  const openSpy = vi.fn(async (id: string, access: 'read' | 'write') => {
    const entry = persisted.get(id)
    if (!entry) {
      throw new Error(`Session ${id} not found`)
    }
    if (access === 'write' && options.throwOwnedOnOpenWrite) {
      const err = new Error(`session "${id}" is already owned by an active write handle`)
      err.name = 'SessionAlreadyOwnedError'
      throw err
    }
    return {
      header: entry.header,
      read: async (offset = 0) => ({ events: entry.events.slice(offset) }),
      append: async (batch: Array<Record<string, unknown>>) => {
        entry.events.push(...batch)
      },
      flush: async () => undefined,
      close: async () => undefined,
    }
  })

  const ctx = new Context()
  const origGet = ctx.get.bind(ctx)
  ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) => {
    if (key === 'sessions') {
      return {
        get: (id: string) => liveSessions.get(id),
        flush: flushSpy,
      }
    }
    if (key === 'sessionPersistence') {
      return {
        formatVersion: 4,
        open: openSpy,
        create: createSpy,
        list: async () => [...persisted.values()].map((s) => ({ header: s.header })),
      }
    }
    return origGet(key as never)
  }

  return { ctx, persisted, liveSessions, flushSpy, createSpy, openSpy }
}

function makeNativeDshV4Events() {
  return [
    {
      type: 'user/message',
      seq: 0,
      time: 1_766_934_000_000,
      surfaceOp: 'append',
      data: {
        id: 'u-1',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'Inspect rollout status' }],
      },
    },
    {
      type: 'assistant/message',
      seq: 1,
      time: 1_766_934_001_000,
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        stream: [],
        message: {
          id: 'a-1',
          role: 'assistant',
          source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' },
          content: [{ type: 'text', text: 'Checking cluster health' }],
        },
      },
    },
    {
      type: 'tool/result',
      seq: 2,
      time: 1_766_934_002_000,
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: {
          id: 'tr-1',
          role: 'tool',
          toolCallId: 'call-1',
          source: { kind: 'tool', callId: 'call-1' },
          content: [{ type: 'text', text: 'all pods ready' }],
        },
      },
    },
  ]
}

describe('host-session-sync & lossless DSH 0.4.0 round-trip', () => {
  it('sanitizeLosslessJson strips undefined, normalizes -0/NaN/Infinity, and guards cycles', () => {
    const obj: Record<string, unknown> = {
      ok: 'yes',
      undef: undefined,
      negZero: -0,
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      arr: [1, undefined, -0],
    }
    obj.self = obj
    expect(sanitizeLosslessJson(obj)).toEqual({
      ok: 'yes',
      negZero: null,
      nan: null,
      inf: null,
      arr: [1, null, null],
    })
  })

  it('shifts 0-based DSH V4 events to 1-based bridge seq and round-trips losslessly with zero duplicates', async () => {
    const nativeEvents = makeNativeDshV4Events()
    const desktopPersisted = new Map<string, FakeStoredSession>([
      [
        'sess-rt-1',
        {
          header: {
            version: 4,
            id: 'sess-rt-1',
            createdAt: 1_766_934_000_000,
            isSeeded: false,
            delegationDepth: 0,
            cwd: '/Users/nonexistent-macos-path-for-cross-os-test/project',
            agentPreset: 'default',
          },
          events: nativeEvents,
        },
      ],
    ])
    const desktopHost = createFakeHost({ persisted: desktopPersisted })
    const snap = await collectLocalSessionSnapshotAsync(desktopHost.ctx, 'sess-rt-1')

    expect(snap.events.map((e) => e.seq)).toEqual([1, 2, 3])
    expect(snap.events[0]?.role).toBe('user')
    expect(snap.events[1]?.role).toBe('assistant')
    expect(snap.events[2]?.role).toBe('tool')
    expect((snap.events[0]?.payload as Record<string, unknown>).__dshSeq).toBe(0)
    expect((snap.events[0]?.payload as Record<string, unknown>).__dshNativeEvent).toEqual(nativeEvents[0])

    // Materialize on a fresh Cloud-Web host under the EXACT SAME sessionId.
    const cloudHost = createFakeHost()
    const created = await materializePulledSession(cloudHost.ctx, {
      sessionId: 'sess-rt-1',
      metadata: snap.metadata,
      events: snap.events,
    })

    expect(created).toEqual({
      action: 'created',
      target: 'persisted-session',
      sessionId: 'sess-rt-1',
      appendedCount: 3,
      totalSeq: 3,
    })
    // Only one session exists in cloud persistence with the exact same ID.
    expect([...cloudHost.persisted.keys()]).toEqual(['sess-rt-1'])
    const cloudEntry = cloudHost.persisted.get('sess-rt-1')!
    // Non-existent macOS cwd MUST be stripped for cross-OS safety.
    expect(cloudEntry.header.cwd).toBeUndefined()
    expect(cloudEntry.header.agentPreset).toBe('default')
    expect(cloudEntry.events).toEqual(nativeEvents)

    // Idempotent re-pull appends 0 duplicate events.
    const noop = await materializePulledSession(cloudHost.ctx, {
      sessionId: 'sess-rt-1',
      metadata: snap.metadata,
      events: snap.events,
    })
    expect(noop).toEqual({
      action: 'noop',
      target: 'persisted-session',
      sessionId: 'sess-rt-1',
      appendedCount: 0,
      totalSeq: 3,
    })
    expect(cloudEntry.events).toHaveLength(3)

    await desktopHost.ctx.fiber.dispose()
    await cloudHost.ctx.fiber.dispose()
  })

  it('appends incrementally to cold persisted session and live session (including SessionAlreadyOwnedError fallback)', async () => {
    const nativeEvents = makeNativeDshV4Events()
    const extraEvents = [
      {
        seq: 4,
        type: 'message',
        role: 'user',
        content: 'Follow-up turn from cloud',
        createdAt: '2026-12-31T06:00:00.000Z',
      },
      {
        seq: 5,
        type: 'message',
        role: 'assistant',
        content: 'Cloud relay response',
        createdAt: '2026-12-31T06:00:02.000Z',
      },
    ]

    // 1) Cold persisted append
    const coldPersisted = new Map<string, FakeStoredSession>([
      [
        'sess-cold-1',
        {
          header: { version: 4, id: 'sess-cold-1', createdAt: 1_766_934_000_000, isSeeded: false, delegationDepth: 0 },
          events: [...nativeEvents],
        },
      ],
    ])
    const coldHost = createFakeHost({ persisted: coldPersisted })
    const coldRes = await materializePulledSession(coldHost.ctx, {
      sessionId: 'sess-cold-1',
      events: extraEvents,
    })
    expect(coldRes).toEqual({
      action: 'appended',
      target: 'persisted-session',
      sessionId: 'sess-cold-1',
      appendedCount: 2,
      totalSeq: 5,
    })
    const coldStored = coldPersisted.get('sess-cold-1')!.events
    expect(coldStored).toHaveLength(5)
    expect(coldStored[3]?.type).toBe('user/message')
    expect(coldStored[3]?.seq).toBe(3)
    expect(coldStored[4]?.type).toBe('assistant/message')
    expect(coldStored[4]?.seq).toBe(4)

    // 2) Live session append via SessionAlreadyOwnedError fallback
    const liveEvents = [...nativeEvents]
    const liveObj = {
      id: 'sess-race-1',
      get seq() {
        return liveEvents.length
      },
      events: liveEvents,
      readEvents: vi.fn(async (from = 0) => liveEvents.slice(from)),
      append: vi.fn((inputs: Array<readonly [string, Record<string, unknown>, Record<string, unknown>?]>) => {
        for (const [type, data, opts] of inputs) {
          liveEvents.push({
            type,
            seq: liveEvents.length,
            time: Date.now(),
            data,
            ...(opts ? { surfaceOp: opts.surfaceOp } : {}),
          } as Record<string, unknown>)
        }
      }),
    }
    const racePersisted = new Map<string, FakeStoredSession>([
      [
        'sess-race-1',
        {
          header: { version: 4, id: 'sess-race-1', createdAt: 1_766_934_000_000, isSeeded: false, delegationDepth: 0 },
          events: [...nativeEvents],
        },
      ],
    ])
    const raceLiveMap = new Map<string, typeof liveObj>()
    const raceHost = createFakeHost({
      persisted: racePersisted,
      liveSessions: raceLiveMap,
      throwOwnedOnOpenWrite: true,
    })
    // Simulate race: not live during inspect, becomes live before open('write') throws SessionAlreadyOwnedError.
    const origOpen = raceHost.openSpy.getMockImplementation()!
    raceHost.openSpy.mockImplementation(async (id, access) => {
      if (access === 'write') {
        raceLiveMap.set(id, liveObj)
      }
      return origOpen(id, access)
    })

    const raceRes = await materializePulledSession(raceHost.ctx, {
      sessionId: 'sess-race-1',
      events: extraEvents,
    })
    expect(raceRes).toEqual({
      action: 'appended',
      target: 'live-session',
      sessionId: 'sess-race-1',
      appendedCount: 2,
      totalSeq: 5,
    })
    expect(liveEvents).toHaveLength(5)
    expect(raceHost.flushSpy).toHaveBeenCalledTimes(1)

    const inspection = await inspectLocalSessionLength(raceHost.ctx, 'sess-race-1')
    expect(inspection).toEqual({
      exists: true,
      storeAvailable: true,
      target: 'live-session',
      eventCount: 5,
    })

    await coldHost.ctx.fiber.dispose()
    await raceHost.ctx.fiber.dispose()
  })

  it('convertSyncEventsToDshEvents filters duplicates and keeps strict 1-to-1 sequence mapping', () => {
    const res = convertSyncEventsToDshEvents(
      [
        { seq: 2, type: 'message', role: 'assistant', content: 'old' },
        { seq: 5, type: 'message', role: 'assistant', content: 'latest' },
        { seq: 4, type: 'message', role: 'user', content: 'first new' },
        { seq: 4, type: 'message', role: 'user', content: 'deduped override' },
      ],
      3,
      1_766_934_010_000,
    )
    expect(res.appliedSourceCount).toBe(2)
    expect(res.envelopes.map((e) => e.seq)).toEqual([3, 4])
    expect(res.envelopes[0]?.type).toBe('user/message')
    expect(res.envelopes[1]?.type).toBe('assistant/message')
    expect(res.inputs).toHaveLength(2)
  })

  it('resolves DSH 0.4.0-rc.1 workspace path via defaultEnvironmentId before header.cwd and eliminates 3x native payload bloat', async () => {
    const bigText = 'x'.repeat(2000)
    const nativeEvents = [
      {
        type: 'user/message',
        seq: 0,
        time: 1_766_934_000_000,
        surfaceOp: 'append',
        data: {
          id: 'u-big',
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: bigText }],
        },
      },
    ]

    const ctx = new Context()
    const origGet = ctx.get.bind(ctx)
    ;(ctx as unknown as { get: (key: string) => unknown }).get = (key: string) => {
      if (key === 'sessions') {
        return {
          get: (id: string) =>
            id === 'sess-env-01'
              ? {
                  id,
                  header: { cwd: '/Users/dev/.dsh/dsh-chat-import-workspace' },
                  readEvents: async () => nativeEvents,
                }
              : undefined,
        }
      }
      if (key === 'workspaceRegistry') {
        return {
          resolveBySession: (id: string) =>
            id === 'sess-env-01' ? { id: 'ws-1', defaultEnvironmentId: 'env-main-1' } : undefined,
          environments: {
            mainDirectory: (envId: string) => (envId === 'env-main-1' ? '/Users/dev/real-project' : undefined),
          },
        }
      }
      return origGet(key as never)
    }

    const snap = await collectLocalSessionSnapshotAsync(ctx, 'sess-env-01')
    expect(snap.workspacePath).toBe('/Users/dev/real-project')

    const ev = snap.events[0]!
    // Payload holds ONLY __dshSeq + __dshNativeEvent (no duplicate spread of obj.data keys).
    expect(Object.keys(ev.payload ?? {}).sort()).toEqual(['__dshNativeEvent', '__dshSeq'])
    // Content preview is compactly capped instead of duplicating multi-KB native payloads.
    expect(typeof ev.content).toBe('string')
    expect((ev.content as string).length).toBeLessThanOrEqual(520)
    // Lossless native event still carries the entire 2000-char text.
    const restored = convertSyncEventsToDshEvents(snap.events, 0)
    expect(restored.envelopes[0]).toEqual(nativeEvents[0])

    expect(isSyntheticWorkspaceDir('/Users/dev/.dsh/dsh-chat-import-workspace')).toBe(true)
    expect(isSyntheticWorkspaceDir('/Users/dev/real-project')).toBe(false)
    await ctx.fiber.dispose()
  })

  it('buildDesktopHandoffUrl generates strictly zero-token xworkmate://handoff URIs and rejects invalid IDs', () => {
    expect(buildDesktopHandoffUrl('sess_01:abc-9')).toBe('xworkmate://handoff?handoffSession=sess_01%3Aabc-9')
    expect(buildDesktopHandoffUrl('import-08bb6622-0001')).toBe('xworkmate://handoff?handoffSession=import-08bb6622-0001')
    expect(buildDesktopHandoffUrl('sess-1')).not.toContain('token')

    expect(() => buildDesktopHandoffUrl('')).toThrow()
    expect(() => buildDesktopHandoffUrl('..')).toThrow()
    expect(() => buildDesktopHandoffUrl('sess-1&token=evil')).toThrow()
    expect(() => buildDesktopHandoffUrl('sess/slash')).toThrow()
    expect(buildDesktopHandoffUrl('sess-1', 'xworkmate-dev://handoff')).toBe('xworkmate-dev://handoff?handoffSession=sess-1')
    expect(() => buildDesktopHandoffUrl('sess-1', 'https://evil.example.com')).toThrow()
    expect(() => buildDesktopHandoffUrl('sess-1', 'javascript://alert(1)')).toThrow()
  })
})
