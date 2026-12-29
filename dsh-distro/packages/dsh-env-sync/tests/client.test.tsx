import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  ENV_SYNC_TAB_ID,
  ENV_SYNC_TAB_KEY,
  EnvSyncPanel,
  INITIAL_ENV_SYNC_STATUS,
  apply,
} from '../src/client.js'
import type { EnvDiffResult, EnvSyncStatusPayload } from '../src/types.js'

const sampleDiff: EnvDiffResult = {
  schemaVersion: 1,
  hasDesktop: true,
  hasCloudWeb: true,
  inSync: false,
  desktop: {
    snapshotId: 'snap-d',
    deviceId: 'mac-1',
    edition: 'desktop',
    platform: 'darwin',
    arch: 'arm64',
    osVersion: '24.3.0',
    reportedAt: '2026-12-29T06:00:00.000Z',
    checksumSha256: 'a'.repeat(64),
  },
  cloudWeb: {
    snapshotId: 'snap-c',
    deviceId: 'vm-1',
    edition: 'cloud-web',
    platform: 'linux',
    arch: 'x64',
    osVersion: '6.8.0',
    reportedAt: '2026-12-29T06:01:00.000Z',
    checksumSha256: 'b'.repeat(64),
  },
  os: {
    platformDiff: true,
    archDiff: true,
    osVersionDiff: true,
    desktop: 'darwin/arm64 (24.3.0)',
    cloudWeb: 'linux/x64 (6.8.0)',
  },
  tools: {
    onlyDesktop: [{ id: 'agy', version: '1.0.0', manager: 'xworkmate' }],
    onlyCloudWeb: [],
    changed: [
      {
        id: 'node',
        desktop: { id: 'node', version: '24.20.0', manager: 'system' },
        cloudWeb: { id: 'node', version: '22.15.0', manager: 'system' },
      },
    ],
    matching: [{ id: 'git', version: '2.47.1', manager: 'system' }],
  },
  skills: {
    onlyDesktop: [{ id: 'local-skill', source: 'user-global', sha256: '1'.repeat(64) }],
    onlyCloudWeb: [],
    changed: [],
    matching: [{ id: 'shared-skill', source: 'dsh-plugin', sha256: '2'.repeat(64) }],
  },
  workspaces: {
    onlyDesktop: [{ id: 'xworkmate-app', logicalPath: '~/workspaces/xworkmate-app' }],
    onlyCloudWeb: [],
    changed: [],
    matching: [],
  },
  secretRefs: {
    onlyDesktop: [{ key: 'OPENAI_API_KEY', configured: true }],
    onlyCloudWeb: [],
    changed: [],
    matching: [{ key: 'GITHUB_TOKEN', configured: true }],
  },
}

describe('dsh-env-sync client UI & DSH 0.4.0-rc.1 slots', () => {
  it('renders disabled banner when xworkmate_env_sync_enabled is false', () => {
    const html = renderToStaticMarkup(
      <EnvSyncPanel initialStatus={INITIAL_ENV_SYNC_STATUS} />,
    )
    expect(html).toContain('data-testid="env-sync-disabled-banner"')
    expect(html).toContain('xworkmate_env_sync_enabled')
  })

  it('renders read-only Local <-> Cloud-Web comparison view across OS, CLIs, Skills, Workspaces, and Secret Refs with zero tokens', () => {
    const status: EnvSyncStatusPayload = {
      ...INITIAL_ENV_SYNC_STATUS,
      enabled: true,
      connected: true,
      tenantId: 'tenant-alpha',
      accountId: 'user-alpha',
    }
    const html = renderToStaticMarkup(
      <EnvSyncPanel initialStatus={status} initialDiff={sampleDiff} />,
    )
    expect(html).toContain('data-testid="env-sync-diff-view"')
    expect(html).toContain('darwin/arm64 (24.3.0)')
    expect(html).toContain('linux/x64 (6.8.0)')
    expect(html).toContain('24.20.0')
    expect(html).toContain('22.15.0')
    expect(html).toContain('agy')
    expect(html).toContain('local-skill')
    expect(html).toContain('~/workspaces/xworkmate-app')
    expect(html).toContain('OPENAI_API_KEY')
    expect(html).toContain('1 Missing')
    expect(html).not.toContain('sk-')
    expect(html).not.toContain('Bearer')
  })

  it('registers sidebarRightTabs and DSH 0.4.0-rc.1 slots cleanly', () => {
    const registeredTabs: Array<{ id: string; kind: string }> = []
    const registeredSlots: string[] = []
    const fakeCtx = {
      slots: {
        inject: (_name: string, mount: () => () => void) => mount(),
        register: (opts: { name: string }) => {
          registeredSlots.push(opts.name)
          return () => {}
        },
      },
      get: (key: string) =>
        key === 'sidebarRightTabs'
          ? {
              register: (def: { id: string; kind: string }) => {
                registeredTabs.push({ id: def.id, kind: def.kind })
                return () => {}
              },
            }
          : undefined,
      effect: () => {},
    }

    apply(fakeCtx as never)
    expect(registeredTabs).toEqual([{ id: ENV_SYNC_TAB_ID, kind: ENV_SYNC_TAB_KEY }])
    expect(registeredSlots).toEqual([
      'sidebar.right.pane.tab',
      'sidebar.right.pane.tab.title',
      'sidebar.footer.action',
      'settings.connectors.option',
    ])
  })
})
