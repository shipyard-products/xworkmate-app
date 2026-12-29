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
    expect(html).toContain('data-testid="env-sync-select-tool-agy"')
    expect(html).toContain('data-testid="env-sync-select-skill-local-skill"')
    expect(html).toContain('data-testid="env-sync-plan-btn"')
    expect(html).toContain('预览对齐计划 (Dry-Run)')
  })

  it('renders Dry-Run reconcile plan with ADR-03 zero-sudo badge and gates apply behind flag + confirmation', () => {
    const plan = {
      schemaVersion: 1,
      dryRun: true,
      source: 'desired' as const,
      targetEdition: 'cloud-web' as const,
      platform: 'linux' as const,
      hasTargetSnapshot: true,
      desiredRevision: 2,
      inSync: false,
      sudoRequired: false,
      miseRoot: '/mnt/xworkmate/tenants/tenant-alpha/user-alpha/env/mise',
      recommendedCommand: 'ansible-pull -U https://github.com/shipyard-platform/playbooks.git local-linux.yml --check --diff',
      recommendedArgs: ['ansible-pull', 'local-linux.yml', '--check', '--diff'],
      missingTools: [{ id: 'jq', versionPolicy: 'latest-stable' as const }],
      versionMismatches: [],
      missingSkills: [{ id: 'harness-workflow', source: 'user-global' }],
      missingPlugins: [],
      missingSecretRefs: [{ key: 'OPENAI_API_KEY' }],
    }

    const flagOffHtml = renderToStaticMarkup(
      <EnvSyncPanel
        initialStatus={{
          ...INITIAL_ENV_SYNC_STATUS,
          edition: 'cloud-web',
          platform: 'linux',
          adr03ZeroSudo: true,
          enabled: true,
          reconcileEnabled: false,
          connected: true,
        }}
        initialPlan={plan}
      />,
    )
    expect(flagOffHtml).toContain('data-testid="env-sync-reconcile-plan"')
    expect(flagOffHtml).toContain('data-testid="env-sync-adr03-badge"')
    expect(flagOffHtml).toContain('ADR-03 Zero-Sudo')
    expect(flagOffHtml).toContain('data-testid="env-sync-plan-command"')
    expect(flagOffHtml).toContain('data-testid="env-sync-reconcile-disabled-note"')
    expect(flagOffHtml).not.toContain('data-testid="env-sync-apply-btn"')

    const flagOnHtml = renderToStaticMarkup(
      <EnvSyncPanel
        initialStatus={{
          ...INITIAL_ENV_SYNC_STATUS,
          edition: 'cloud-web',
          platform: 'linux',
          adr03ZeroSudo: true,
          enabled: true,
          reconcileEnabled: true,
          connected: true,
        }}
        initialPlan={plan}
      />,
    )
    expect(flagOnHtml).toContain('data-testid="env-sync-confirm-checkbox"')
    expect(flagOnHtml).toContain('data-testid="env-sync-apply-btn"')
    expect(flagOnHtml).toContain('执行对齐')
    expect(flagOnHtml).toMatch(/data-testid="env-sync-apply-btn"[^>]*disabled/)
  })

  it('renders Vault KV card gated by xworkmate_vault_user_kv_enabled with password-masked input and zero plaintext secrets', () => {
    const offHtml = renderToStaticMarkup(
      <EnvSyncPanel
        initialStatus={{
          ...INITIAL_ENV_SYNC_STATUS,
          enabled: true,
          vaultUserKvEnabled: false,
          vaultEnv: 'prod',
        }}
      />,
    )
    expect(offHtml).toContain('data-testid="env-sync-vault-card"')
    expect(offHtml).toContain('data-testid="env-sync-vault-disabled-note"')
    expect(offHtml).not.toContain('data-testid="env-sync-vault-put-btn"')

    const onHtml = renderToStaticMarkup(
      <EnvSyncPanel
        initialStatus={{
          ...INITIAL_ENV_SYNC_STATUS,
          enabled: true,
          connected: true,
          vaultUserKvEnabled: true,
          vaultEnv: 'prod',
        }}
        initialVaultKeys={[
          {
            key: 'OPENAI_API_KEY',
            category: 'cli',
            vaultPath: 'vault://kv/prod/users/t/u/cli#OPENAI_API_KEY',
            configured: true,
          },
        ]}
      />,
    )
    expect(onHtml).toContain('data-testid="env-sync-vault-key-list"')
    expect(onHtml).toContain('OPENAI_API_KEY')
    expect(onHtml).toContain('configured')
    expect(onHtml).toMatch(/type="password"[^>]*data-testid="env-sync-vault-value-input"/)
    expect(onHtml).toContain('写入 Vault KV')
  })

  it('renders Storage Quota card with tier, usage bars, retention days, and PQC/quota badges', () => {
    const html = renderToStaticMarkup(
      <EnvSyncPanel
        initialStatus={{
          ...INITIAL_ENV_SYNC_STATUS,
          enabled: true,
          connected: true,
          pqcArchiveV2Enabled: true,
          storageQuotaEnforceEnabled: true,
        }}
        initialQuota={{
          tier: 'pro',
          hotUsedBytes: 2 * 1024 ** 3,
          hotLimitBytes: 10 * 1024 ** 3,
          archiveUsedBytes: 25 * 1024 ** 3,
          archiveLimitBytes: 100 * 1024 ** 3,
          retentionDays: 90,
          enforce: true,
          prunableItems: ['old-snap-1'],
        }}
      />,
    )
    expect(html).toContain('data-testid="env-sync-quota-card"')
    expect(html).toContain('tier: pro')
    expect(html).toContain('Quota Enforced')
    expect(html).toContain('XWMBE2 PQC On')
    expect(html).toContain('2.0 GiB / 10 GiB (20%)')
    expect(html).toContain('25 GiB / 100 GiB (25%)')
    expect(html).toContain('90d')
    expect(html).toContain('1 prunable item(s)')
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
