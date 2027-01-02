import type React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  CloudHandoffEnvironmentRow,
  CloudHandoffFooterButton,
  CloudHandoffHeaderAction,
  CloudHandoffPanel,
  HANDOFF_TAB_ID,
  HANDOFF_TAB_KEY,
  INITIAL_HANDOFF_STATUS,
  apply,
  createHandoffStore,
  detectClientEditionFallback,
  formatMaterializationHint,
  maybeAutoHydrateFromUrl,
  resolveClientEffectiveConfig,
  type CloudHandoffClientTransport,
} from '../src/client.js'
import type {
  HandoffCloudSessionSummary,
  HandoffStatusPayload,
} from '../src/types.js'

const noopTransport: CloudHandoffClientTransport = {
  async getStatus() {
    return INITIAL_HANDOFF_STATUS
  },
  async listSessions() {
    return { tenantId: null, sessions: [] }
  },
  async handoff() {
    throw new Error('noop')
  },
  async resumeLocal() {
    throw new Error('noop')
  },
  async pull() {
    throw new Error('noop')
  },
  async relay() {
    throw new Error('noop')
  },
}

const RELAY_STATUS: HandoffStatusPayload = {
  edition: 'desktop',
  connected: true,
  bridgeEndpointHost: 'xworkmate-cloud.svc.plus',
  tenantId: 'tenant-alpha',
  cloudBaseUrl: 'https://xworkmate-cloud.svc.plus',
  activeRelayCount: 1,
  sessions: [
    {
      sessionId: 'sess-ui-1',
      title: 'UI Handoff Session',
      mode: 'cloud-relay',
      revision: 3,
      lastSeq: 7,
      updatedAt: '2026-12-28T15:00:00.000Z',
      sourceEdition: 'desktop',
      cloudUrl: 'https://xworkmate-cloud.svc.plus/?handoffSession=sess-ui-1',
      lastSyncedAtMs: 1_766_934_000_000,
    },
  ],
}

const LOCAL_STATUS: HandoffStatusPayload = {
  ...RELAY_STATUS,
  activeRelayCount: 0,
  sessions: [
    {
      ...RELAY_STATUS.sessions[0]!,
      mode: 'local',
    },
  ],
}

const CLOUD_WEB_STATUS: HandoffStatusPayload = {
  ...RELAY_STATUS,
  edition: 'cloud-web',
}

const REMOTE_SESSIONS: readonly HandoffCloudSessionSummary[] = [
  {
    sessionId: 'sess-ui-1',
    title: 'UI Handoff Session',
    revision: 3,
    lastSeq: 7,
    updatedAt: '2026-12-28T15:00:00.000Z',
    mode: 'cloud-relay',
    cloudUrl: 'https://xworkmate-cloud.svc.plus/?handoffSession=sess-ui-1',
    trackedLocally: true,
    localRevision: 3,
    localLastSeq: 7,
  },
]

describe('dsh-cloud-handoff client UI & slots', () => {
  it('renders CloudHandoffHeaderAction in local and cloud-relay modes without raw tokens', () => {
    const localHtml = renderToStaticMarkup(
      <CloudHandoffHeaderAction
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={LOCAL_STATUS}
      />,
    )
    expect(localHtml).toContain('cloud-handoff-header-action')
    expect(localHtml).toContain('同步到云端')
    expect(localHtml).not.toContain('BRIDGE_AUTH_TOKEN')
    expect(localHtml).not.toContain('Bearer ')

    const relayHtml = renderToStaticMarkup(
      <CloudHandoffHeaderAction
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={RELAY_STATUS}
      />,
    )
    expect(relayHtml).toContain('云端接力中 · rev 3')
    expect(relayHtml).not.toContain('BRIDGE_AUTH_TOKEN')
  })

  it('renders CloudHandoffEnvironmentRow in 本地执行 vs 云端接力 modes', () => {
    const localHtml = renderToStaticMarkup(
      <CloudHandoffEnvironmentRow
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={LOCAL_STATUS}
      />,
    )
    expect(localHtml).toContain('cloud-handoff-env-row')
    expect(localHtml).toContain('本地执行')
    expect(localHtml).toContain('切云端接力')

    const relayHtml = renderToStaticMarkup(
      <CloudHandoffEnvironmentRow
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={RELAY_STATUS}
      />,
    )
    expect(relayHtml).toContain('云端接力 (xworkmate-cloud.svc.plus)')
    expect(relayHtml).toContain('rev 3 · seq 7')
    expect(relayHtml).toContain('切回本地')
  })

  it('renders CloudHandoffPanel for both desktop and cloud-web editions with zero token exposure', () => {
    const desktopHtml = renderToStaticMarkup(
      <CloudHandoffPanel
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={RELAY_STATUS}
        initialSessions={REMOTE_SESSIONS}
      />,
    )
    expect(desktopHtml).toContain('cloud-handoff-panel')
    expect(desktopHtml).toContain('云端接力 (Cloud Handoff)')
    expect(desktopHtml).toContain('desktop')
    expect(desktopHtml).toContain('tenant-alpha')
    expect(desktopHtml).toContain('已连接')
    expect(desktopHtml).toContain('UI Handoff Session')
    expect(desktopHtml).toContain('原位向云端接力会话追加指令...')
    expect(desktopHtml).not.toContain('BRIDGE_AUTH_TOKEN')
    expect(desktopHtml).not.toContain('xc_session')

    const cloudWebHtml = renderToStaticMarkup(
      <CloudHandoffPanel
        transport={noopTransport}
        initialStatus={CLOUD_WEB_STATUS}
        initialSessions={REMOTE_SESSIONS}
        initialHandoffParam="sess-ui-1"
      />,
    )
    expect(cloudWebHtml).toContain('cloud-web')
    expect(cloudWebHtml).toContain('云端同步 (Cloud Sync)')
    expect(cloudWebHtml).toContain('sess-ui-1')
    expect(cloudWebHtml).toContain('云端工作台 (cloud-web)')
    expect(cloudWebHtml).toContain('拉取云端最新')
    expect(cloudWebHtml).toContain('在本地 App 打开')
    expect(cloudWebHtml).toContain('Cloud-Web Agent Teams (即将支持)')
    expect(cloudWebHtml).not.toContain('同步到云端')
    expect(cloudWebHtml).not.toContain('一键同步并切云端接力')
    expect(cloudWebHtml).not.toContain('切云端接力')
    expect(cloudWebHtml).not.toContain('在云端打开')
    expect(cloudWebHtml).not.toContain('云端接力')
    expect(cloudWebHtml).not.toContain('BRIDGE_AUTH_TOKEN')
    expect(cloudWebHtml).not.toContain('xc_session')
  })

  it('synchronizes CloudHandoffHeaderAction and CloudHandoffEnvironmentRow via shared store', () => {
    const store = createHandoffStore(RELAY_STATUS)
    expect(store.getSnapshot().status.activeRelayCount).toBe(1)

    const relayHeader = renderToStaticMarkup(
      <CloudHandoffHeaderAction sessionId="sess-ui-1" transport={noopTransport} store={store} />,
    )
    const relayEnv = renderToStaticMarkup(
      <CloudHandoffEnvironmentRow sessionId="sess-ui-1" transport={noopTransport} store={store} />,
    )
    expect(relayHeader).toContain('云端接力中 · rev 3')
    expect(relayEnv).toContain('切回本地')

    // Simulate clicking 切回本地 in Environment Row updating the shared store.
    store.upsertRecord({
      ...RELAY_STATUS.sessions[0]!,
      mode: 'local',
    })
    expect(store.getSnapshot().status.activeRelayCount).toBe(0)

    const localHeader = renderToStaticMarkup(
      <CloudHandoffHeaderAction sessionId="sess-ui-1" transport={noopTransport} store={store} />,
    )
    const localEnv = renderToStaticMarkup(
      <CloudHandoffEnvironmentRow sessionId="sess-ui-1" transport={noopTransport} store={store} />,
    )
    expect(localHeader).toContain('同步到云端')
    expect(localHeader).not.toContain('云端接力中')
    expect(localEnv).toContain('本地执行')
    expect(localEnv).toContain('切云端接力')
  })

  it('apply(ctx) registers sidebarRightTabs entry and all 5 required DSH client slots', () => {
    const injectedSlots: string[] = []
    const registered = new Map<string, { options: Record<string, unknown>; Component: (props: Record<string, unknown>) => React.ReactElement }>()
    const registeredTabs: Array<Record<string, unknown>> = []
    const effects: Array<() => unknown> = []

    apply({
      slots: {
        inject: (slotName: string, mount: () => () => void) => {
          injectedSlots.push(slotName)
          return mount()
        },
        register: (
          options: Record<string, unknown>,
          Component: (props: Record<string, unknown>) => React.ReactElement,
        ) => {
          registered.set(String(options.name), { options, Component })
          return () => undefined
        },
      },
      effect: (fn: () => unknown) => {
        effects.push(fn)
        return fn()
      },
      get: (key: string) => {
        if (key === 'sidebarRightTabs') {
          return {
            register: (def: Record<string, unknown>) => {
              registeredTabs.push(def)
              return () => undefined
            },
          }
        }
        return undefined
      },
    } as unknown as Parameters<typeof apply>[0])

    expect(registeredTabs).toHaveLength(1)
    expect(registeredTabs[0]).toMatchObject({
      id: HANDOFF_TAB_ID,
      kind: HANDOFF_TAB_KEY,
      multiple: false,
      priority: 'extension',
    })
    expect((registeredTabs[0]!.title as () => string)()).toBe('云端接力')

    expect(injectedSlots).toEqual([
      'conversation.session.header.actions',
      'conversation.session.panel.environment.row',
      'sidebar.right.pane.tab',
      'sidebar.right.pane.tab.title',
      'sidebar.footer.action',
    ])
    expect(registered.has('conversation.session.header.actions')).toBe(true)
    expect(registered.has('conversation.session.panel.environment.row')).toBe(true)
    expect(registered.get('sidebar.right.pane.tab')?.options.key).toBe(HANDOFF_TAB_ID)
    expect(registered.get('sidebar.right.pane.tab.title')?.options.key).toBe(HANDOFF_TAB_ID)
    expect(registered.has('sidebar.footer.action')).toBe(true)

    const TitleComp = registered.get('sidebar.right.pane.tab.title')!.Component
    expect(renderToStaticMarkup(<TitleComp />)).toContain('云端接力')

    const FooterBtn = registered.get('sidebar.footer.action')!.Component
    expect(renderToStaticMarkup(<FooterBtn />)).toContain('cloud-handoff-footer-action')
  })

  it('localizes CloudHandoff UI components to English when locale is en', () => {
    const enLocale = {
      getSnapshot: () => ({ active: 'en' }),
      subscribe: () => () => undefined,
    }
    const headerHtml = renderToStaticMarkup(
      <CloudHandoffHeaderAction
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={LOCAL_STATUS}
        locale={enLocale}
      />,
    )
    expect(headerHtml).toContain('Sync to Cloud')

    const relayHeaderHtml = renderToStaticMarkup(
      <CloudHandoffHeaderAction
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={RELAY_STATUS}
        locale={enLocale}
      />,
    )
    expect(relayHeaderHtml).toContain('Cloud Relay · rev 3')

    const envHtml = renderToStaticMarkup(
      <CloudHandoffEnvironmentRow
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={LOCAL_STATUS}
        locale={enLocale}
      />,
    )
    expect(envHtml).toContain('Local')
    expect(envHtml).toContain('rev 3 · seq 7')
    expect(envHtml).toContain('Cloud Relay')

    const unsyncedEnvHtml = renderToStaticMarkup(
      <CloudHandoffEnvironmentRow
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={{ ...LOCAL_STATUS, sessions: [] }}
        locale={enLocale}
      />,
    )
    expect(unsyncedEnvHtml).toContain('Local')
    expect(unsyncedEnvHtml).toContain('Not synced')

    const panelHtml = renderToStaticMarkup(
      <CloudHandoffPanel
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={RELAY_STATUS}
        initialSessions={REMOTE_SESSIONS}
        locale={enLocale}
      />,
    )
    expect(panelHtml).toContain('Cloud Handoff')
    expect(panelHtml).toContain('Connected')
    expect(panelHtml).toContain('Send follow-up to cloud relay session...')
    expect(panelHtml).toContain('Pull / Resume')
    expect(panelHtml).toContain('Open Cloud')
    expect(panelHtml).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('shows compact signed-out header pill without error overflow and exposes merge + force buttons on conflict', () => {
    const disconnectedHtml = renderToStaticMarkup(
      <CloudHandoffHeaderAction
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={{ ...LOCAL_STATUS, connected: false }}
      />,
    )
    expect(disconnectedHtml).toContain('未登录账号')
    expect(disconnectedHtml).not.toContain('Managed bridge is disconnected')

    const enLocale = {
      getSnapshot: () => ({ active: 'en' }),
      subscribe: () => () => undefined,
    }
    const enDisconnectedHtml = renderToStaticMarkup(
      <CloudHandoffHeaderAction
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={{ ...LOCAL_STATUS, connected: false }}
        locale={enLocale}
      />,
    )
    expect(enDisconnectedHtml).toContain('Sign in')

    const conflictHtml = renderToStaticMarkup(
      <CloudHandoffPanel
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={RELAY_STATUS}
        initialSessions={REMOTE_SESSIONS}
        initialError="sync_conflict: server revision is 5"
        initialConflictRevision={5}
      />,
    )
    expect(conflictHtml).toContain('cloud-handoff-merge-btn')
    expect(conflictHtml).toContain('拉取云端增量并同步')
    expect(conflictHtml).toContain('cloud-handoff-force-btn')
    expect(conflictHtml).toContain('强制覆盖云端版本')
  })

  it('maybeAutoHydrateFromUrl pulls full session once, updates store, refreshes sessions, and opens drawer', async () => {
    const store = createHandoffStore(LOCAL_STATUS)
    const pullSpy = vi.fn(async () => ({
      ok: true as const,
      sessionId: 'sess-url-1',
      title: 'URL Session',
      tenantId: 'tenant-alpha',
      revision: 2,
      lastSeq: 4,
      updatedAt: '2026-12-31T06:50:00Z',
      truncated: false,
      metadata: {},
      events: [],
      record: {
        sessionId: 'sess-url-1',
        title: 'URL Session',
        mode: 'cloud-relay' as const,
        revision: 2,
        lastSeq: 4,
        updatedAt: '2026-12-31T06:50:00Z',
        sourceEdition: 'cloud-web' as const,
        cloudUrl: 'https://xworkmate-cloud.svc.plus/?handoffSession=sess-url-1',
        lastSyncedAtMs: 1_766_934_000_000,
      },
      materialized: {
        action: 'created' as const,
        target: 'persisted-session' as const,
        sessionId: 'sess-url-1',
        appendedCount: 4,
        totalSeq: 4,
      },
    }))
    const onOpenDrawer = vi.fn()
    const onSessionsMutated = vi.fn()
    const handledSet = new Set<string>()
    const transport: CloudHandoffClientTransport = { ...noopTransport, pull: pullSpy }

    const first = await maybeAutoHydrateFromUrl({
      transport,
      store,
      onOpenDrawer,
      onSessionsMutated,
      handoffParam: 'sess-url-1',
      handledSet,
    })
    const second = await maybeAutoHydrateFromUrl({
      transport,
      store,
      onOpenDrawer,
      onSessionsMutated,
      handoffParam: 'sess-url-1',
      handledSet,
    })

    expect(first?.sessionId).toBe('sess-url-1')
    expect(second).toBeNull()
    expect(pullSpy).toHaveBeenCalledTimes(1)
    expect(pullSpy).toHaveBeenCalledWith({ sessionId: 'sess-url-1', full: true, hydrateLocal: true })
    expect(onSessionsMutated).toHaveBeenCalledTimes(1)
    expect(onOpenDrawer).toHaveBeenCalledWith('sess-url-1')
    expect(store.getSnapshot().status.sessions.some((s) => s.sessionId === 'sess-url-1')).toBe(true)

    expect(formatMaterializationHint(first?.materialized, true)).toContain('无重复会话')
    expect(formatMaterializationHint(first?.materialized, false)).toContain('no duplicate')
  })

  it('detectClientEditionFallback distinguishes Cloud-Web browser origins from Desktop loopback/native hosts', () => {
    expect(
      detectClientEditionFallback({
        hostname: 'xworkmate-cloud.svc.plus',
        protocol: 'https:',
        hasNativeBridge: false,
        hasWebkitMessageHandlers: false,
      }),
    ).toBe('cloud-web')

    expect(
      detectClientEditionFallback({
        hostname: '127.0.0.1',
        protocol: 'http:',
        hasNativeBridge: false,
      }),
    ).toBe('desktop')

    expect(
      detectClientEditionFallback({
        hostname: 'xworkmate-cloud.svc.plus',
        protocol: 'https:',
        hasNativeBridge: true,
      }),
    ).toBe('desktop')

    expect(
      detectClientEditionFallback({
        hostname: 'xworkmate-cloud.svc.plus',
        protocol: 'https:',
        hasWebkitMessageHandlers: true,
      }),
    ).toBe('desktop')

    expect(
      detectClientEditionFallback({
        hostname: 'xworkmate-cloud.svc.plus',
        protocol: 'https:',
        dataPlatform: 'darwin',
      }),
    ).toBe('desktop')
  })

  it('renders Cloud-Web Pull-first + Switch-to-Local-App UI across header, env row, panel, and footer with zero push/relay labels', () => {
    const enLocale = {
      getSnapshot: () => ({ active: 'en' }),
      subscribe: () => () => undefined,
    }
    const cloudUnsynced: HandoffStatusPayload = {
      ...CLOUD_WEB_STATUS,
      sessions: [],
    }

    const headerIdleZh = renderToStaticMarkup(
      <CloudHandoffHeaderAction sessionId="sess-ui-1" transport={noopTransport} initialStatus={cloudUnsynced} />,
    )
    const headerSyncedZh = renderToStaticMarkup(
      <CloudHandoffHeaderAction sessionId="sess-ui-1" transport={noopTransport} initialStatus={CLOUD_WEB_STATUS} />,
    )
    const headerIdleEn = renderToStaticMarkup(
      <CloudHandoffHeaderAction sessionId="sess-ui-1" transport={noopTransport} initialStatus={cloudUnsynced} locale={enLocale} />,
    )
    const headerSyncedEn = renderToStaticMarkup(
      <CloudHandoffHeaderAction sessionId="sess-ui-1" transport={noopTransport} initialStatus={CLOUD_WEB_STATUS} locale={enLocale} />,
    )
    const envZh = renderToStaticMarkup(
      <CloudHandoffEnvironmentRow sessionId="sess-ui-1" transport={noopTransport} initialStatus={CLOUD_WEB_STATUS} />,
    )
    const envEn = renderToStaticMarkup(
      <CloudHandoffEnvironmentRow sessionId="sess-ui-1" transport={noopTransport} initialStatus={CLOUD_WEB_STATUS} locale={enLocale} />,
    )
    const footerZh = renderToStaticMarkup(
      <CloudHandoffFooterButton onOpen={() => {}} initialStatus={CLOUD_WEB_STATUS} />,
    )
    const footerEn = renderToStaticMarkup(
      <CloudHandoffFooterButton onOpen={() => {}} initialStatus={CLOUD_WEB_STATUS} locale={enLocale} />,
    )
    const panelEn = renderToStaticMarkup(
      <CloudHandoffPanel
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={CLOUD_WEB_STATUS}
        initialSessions={REMOTE_SESSIONS}
        locale={enLocale}
      />,
    )

    expect(headerIdleZh).toContain('拉取同步')
    expect(headerSyncedZh).toContain('云端会话 · rev 3')
    expect(headerIdleEn).toContain('Pull Sync')
    expect(headerSyncedEn).toContain('Cloud Session · rev 3')

    expect(envZh).toContain('云端工作台 (xworkmate-cloud.svc.plus)')
    expect(envZh).toContain('拉取最新')
    expect(envZh).toContain('在本地 App 打开')
    expect(envEn).toContain('Cloud Workbench (xworkmate-cloud.svc.plus)')
    expect(envEn).toContain('Pull Latest')
    expect(envEn).toContain('Open in Local App')

    expect(footerZh).toContain('云端同步')
    expect(footerEn).toContain('Cloud Sync')

    expect(panelEn).toContain('Cloud Sync')
    expect(panelEn).toContain('Pull Latest from Cloud')
    expect(panelEn).toContain('Open in Local App')
    expect(panelEn).toContain('Copy App Link')
    expect(panelEn).toContain('Cloud-Web Agent Teams (Coming Soon)')
    expect(panelEn).not.toMatch(/[\u4e00-\u9fff]/)

    const allCloudZh = [headerIdleZh, headerSyncedZh, envZh, footerZh].join('\n')
    for (const forbidden of ['同步到云端', '一键同步并切云端接力', '切云端接力', '在云端打开', '>打开云端<', '云端接力']) {
      expect(allCloudZh).not.toContain(forbidden)
    }
  })

  it('propagates header sync failures via HandoffStore.lastError, renders concise 同步失败 without 同步: prefix, and surfaces conflict controls in panel', () => {
    const store = createHandoffStore(LOCAL_STATUS)
    store.setError({
      sessionId: 'sess-ui-1',
      message: 'sync_conflict: expected revision 1, server revision is 4',
      errorCode: 'sync_conflict',
      statusCode: 409,
      conflictRevision: 4,
      occurredAtMs: Date.now(),
    })

    const headerZh = renderToStaticMarkup(
      <CloudHandoffHeaderAction sessionId="sess-ui-1" transport={noopTransport} store={store} />,
    )
    expect(headerZh).toContain('data-error="true"')
    expect(headerZh).toContain('同步失败')
    expect(headerZh).not.toContain('同步: 同步失败')
    expect(headerZh).toContain('sync_conflict: expected revision 1, server revision is 4')

    const enLocale = {
      getSnapshot: () => ({ active: 'en' }),
      subscribe: () => () => undefined,
    }
    const headerEn = renderToStaticMarkup(
      <CloudHandoffHeaderAction sessionId="sess-ui-1" transport={noopTransport} store={store} locale={enLocale} />,
    )
    expect(headerEn).toContain('Sync failed')
    expect(headerEn).not.toContain('Synced: Sync failed')

    const panelZh = renderToStaticMarkup(
      <CloudHandoffPanel sessionId="sess-ui-1" transport={noopTransport} store={store} />,
    )
    expect(panelZh).toContain('cloud-handoff-error')
    expect(panelZh).toContain('sync_conflict: expected revision 1, server revision is 4')
    expect(panelZh).toContain('cloud-handoff-merge-btn')
    expect(panelZh).toContain('cloud-handoff-force-btn')
    expect(panelZh).toContain('cloud-handoff-agent-teams-badge')
    expect(panelZh).toContain('Cloud-Web Agent Teams (即将支持)')
  })

  it('drives client UI mode and buttons from resolved per-edition config flags in HandoffStatusPayload', () => {
    const desktopCfg = resolveClientEffectiveConfig(LOCAL_STATUS)
    const cloudCfg = resolveClientEffectiveConfig(CLOUD_WEB_STATUS)
    expect(desktopCfg.defaultMode).toBe('push')
    expect(desktopCfg.allowPushToCloud).toBe(true)
    expect(desktopCfg.allowOpenInLocalApp).toBe(false)
    expect(cloudCfg.defaultMode).toBe('pull')
    expect(cloudCfg.allowPushToCloud).toBe(false)
    expect(cloudCfg.allowOpenInLocalApp).toBe(true)

    // Explicit status flags override edition fallback cleanly (e.g. pull-only with open-in-local-app disabled).
    const pullOnlyNoLocalApp: HandoffStatusPayload = {
      ...CLOUD_WEB_STATUS,
      defaultMode: 'pull',
      allowPushToCloud: false,
      allowOpenInLocalApp: false,
    }
    const panelHtml = renderToStaticMarkup(
      <CloudHandoffPanel
        sessionId="sess-ui-1"
        transport={noopTransport}
        initialStatus={pullOnlyNoLocalApp}
        initialSessions={REMOTE_SESSIONS}
      />,
    )
    expect(panelHtml).toContain('cloud-handoff-pull-latest-btn')
    expect(panelHtml).not.toContain('cloud-handoff-open-desktop-btn')
    expect(panelHtml).not.toContain('一键同步并切云端接力')
  })
})
