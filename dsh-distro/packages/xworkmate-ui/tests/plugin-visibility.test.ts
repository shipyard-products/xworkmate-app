import { describe, expect, it } from 'vitest'
import {
  canRoleViewPlugin,
  filterVisiblePluginNames,
  getPluginVisibilityBadge,
} from '../src/brand/plugin-visibility.js'

describe('unified desktop & cloud-web plugin role visibility', () => {
  const ALL_FOUR = [
    'dsh-litellm-panel',
    'dsh-isolated-workspaces',
    'dsh-daily-backup',
    'dsh-butler-memory',
  ]

  it('keeps dsh-litellm-panel tenant-readonly and all four plugins visible to cloud-web tenants', () => {
    expect(filterVisiblePluginNames(ALL_FOUR, 'tenant', 'cloud-web')).toEqual(ALL_FOUR)
    expect(canRoleViewPlugin('dsh-litellm-panel', 'tenant', 'cloud-web')).toBe(true)
  })

  it('allows all four plugins locally on desktop for tenant users', () => {
    expect(filterVisiblePluginNames(ALL_FOUR, 'tenant', 'desktop')).toEqual(ALL_FOUR)
  })

  it('shows all four plugins to admin and operator users on cloud-web', () => {
    expect(filterVisiblePluginNames(ALL_FOUR, 'admin', 'cloud-web')).toEqual(ALL_FOUR)
    expect(filterVisiblePluginNames(ALL_FOUR, 'operator', 'cloud-web')).toEqual(ALL_FOUR)
  })

  it('returns localized visibility badges including tenant-readonly litellm-panel', () => {
    expect(getPluginVisibilityBadge('dsh-litellm-panel', 'zh')).toEqual({
      label: '租户只读用量 / 管理员治理',
      tone: 'tenant-readonly',
    })
    expect(getPluginVisibilityBadge('dsh-isolated-workspaces', 'zh')).toEqual({ label: '租户可见', tone: 'tenant' })
    expect(getPluginVisibilityBadge('dsh-daily-backup', 'en')).toEqual({ label: 'Tenant visible', tone: 'tenant' })
  })
})
