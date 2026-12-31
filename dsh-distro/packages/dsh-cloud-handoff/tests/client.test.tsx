import type React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  CloudHandoffEnvironmentRow,
  CloudHandoffHeaderAction,
  CloudHandoffPanel,
  HANDOFF_TAB_ID,
  HANDOFF_TAB_KEY,
  INITIAL_HANDOFF_STATUS,
  apply,
  createHandoffStore,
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
    expect(cloudWebHtml).toContain('sess-ui-1')
    expect(cloudWebHtml).toContain('云端接力 (cloud-relay)')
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
    expect(panelHtml).toContain('Pull Local')
    expect(panelHtml).toContain('Open Cloud')
    expect(panelHtml).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
