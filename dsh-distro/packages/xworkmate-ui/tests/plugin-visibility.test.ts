import { describe, expect, it } from 'vitest'
import {
  canRoleViewPlugin,
  filterVisiblePluginNames,
  getPluginVisibilityBadge,
} from '../src/brand/plugin-visibility.js'

describe('unified desktop & cloud-web plugin role visibility', () => {
  const ALL_FIVE = [
    'dsh-litellm-panel',
    '@wingsky-1/dsh-mcp-manager',
    'dsh-isolated-workspaces',
    'dsh-daily-backup',
    'dsh-butler-memory',
  ]

  it('keeps dsh-litellm-panel tenant-readonly and hides @wingsky-1/dsh-mcp-manager from cloud-web tenants', () => {
    expect(filterVisiblePluginNames(ALL_FIVE, 'tenant', 'cloud-web')).toEqual([
      'dsh-litellm-panel',
      'dsh-isolated-workspaces',
      'dsh-daily-backup',
      'dsh-butler-memory',
    ])
    expect(canRoleViewPlugin('dsh-litellm-panel', 'tenant', 'cloud-web')).toBe(true)
    expect(canRoleViewPlugin('@wingsky-1/dsh-mcp-manager', 'tenant', 'cloud-web')).toBe(false)
  })

  it('allows all five plugins locally on desktop for tenant users', () => {
    expect(filterVisiblePluginNames(ALL_FIVE, 'tenant', 'desktop')).toEqual(ALL_FIVE)
    expect(canRoleViewPlugin('@wingsky-1/dsh-mcp-manager', 'tenant', 'desktop')).toBe(true)
  })

  it('shows all five plugins to admin and operator users on cloud-web', () => {
    expect(filterVisiblePluginNames(ALL_FIVE, 'admin', 'cloud-web')).toEqual(ALL_FIVE)
    expect(filterVisiblePluginNames(ALL_FIVE, 'operator', 'cloud-web')).toEqual(ALL_FIVE)
  })

  it('returns localized visibility badges including tenant-readonly litellm-panel', () => {
    expect(getPluginVisibilityBadge('dsh-litellm-panel', 'zh')).toEqual({
      label: '租户只读用量 / 管理员治理',
      tone: 'tenant-readonly',
    })
    expect(getPluginVisibilityBadge('@wingsky-1/dsh-mcp-manager', 'en', 'cloud-web')).toEqual({
      label: 'Admin only',
      tone: 'admin',
    })
    expect(getPluginVisibilityBadge('@wingsky-1/dsh-mcp-manager', 'zh', 'desktop')).toEqual({
      label: '桌面本地可用 / 云端管理员可见',
      tone: 'tenant',
    })
    expect(getPluginVisibilityBadge('dsh-isolated-workspaces', 'zh')).toEqual({ label: '租户可见', tone: 'tenant' })
    expect(getPluginVisibilityBadge('dsh-daily-backup', 'en')).toEqual({ label: 'Tenant visible', tone: 'tenant' })
  })
})
