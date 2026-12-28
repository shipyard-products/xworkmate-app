/**
 * Unified Desktop & Cloud Web plugin role-based visibility rules & UI badge helpers.
 * Mirrors distro.manifest.json visibility / visibleToRoles / editionModes / tenantReadOnly policy.
 */

export type CloudWebRole = 'admin' | 'operator' | 'tenant'
export type RuntimeEdition = 'desktop' | 'cloud-web'
export type PluginVisibility = 'admin' | 'tenant' | 'tenant-readonly'

export interface PluginVisibilityDescriptor {
  readonly name: string
  readonly visibility: PluginVisibility
  readonly visibleToRoles: readonly CloudWebRole[]
  readonly tenantReadOnly?: boolean
  readonly desktopTenantUsable?: boolean
  readonly editionModes?: Readonly<Record<RuntimeEdition, string>>
}

export const CLOUD_WEB_PLUGIN_VISIBILITY: Readonly<Record<string, PluginVisibilityDescriptor>> = {
  'dsh-litellm-panel': {
    name: 'dsh-litellm-panel',
    visibility: 'tenant-readonly',
    tenantReadOnly: true,
    visibleToRoles: ['tenant', 'admin', 'operator'],
    editionModes: {
      desktop: 'tenant-readonly-or-admin',
      'cloud-web': 'tenant-readonly-or-admin',
    },
  },
  '@wingsky-1/dsh-mcp-manager': {
    name: '@wingsky-1/dsh-mcp-manager',
    visibility: 'admin',
    desktopTenantUsable: true,
    visibleToRoles: ['admin', 'operator'],
    editionModes: {
      desktop: 'local-user-and-admin',
      'cloud-web': 'admin-only-central-registry',
    },
  },
  'dsh-isolated-workspaces': {
    name: 'dsh-isolated-workspaces',
    visibility: 'tenant',
    visibleToRoles: ['tenant', 'admin', 'operator'],
    editionModes: {
      desktop: 'cloud-workspace-sync',
      'cloud-web': 'enforced-tenant-root',
    },
  },
  'dsh-daily-backup': {
    name: 'dsh-daily-backup',
    visibility: 'tenant',
    visibleToRoles: ['tenant', 'admin', 'operator'],
    editionModes: {
      desktop: 'tenant-r2-sync',
      'cloud-web': 'tenant-r2-sync',
    },
  },
  'dsh-butler-memory': {
    name: 'dsh-butler-memory',
    visibility: 'tenant',
    visibleToRoles: ['tenant', 'admin', 'operator'],
    editionModes: {
      desktop: 'tenant-memory-namespace',
      'cloud-web': 'tenant-memory-namespace',
    },
  },
}

export function canRoleViewPlugin(
  pluginName: string,
  role: CloudWebRole,
  edition: RuntimeEdition = 'cloud-web',
): boolean {
  const rule = CLOUD_WEB_PLUGIN_VISIBILITY[pluginName]
  if (!rule) return true
  if (edition === 'desktop' && rule.desktopTenantUsable === true) {
    return true
  }
  return rule.visibleToRoles.includes(role)
}

export function filterVisiblePluginNames(
  pluginNames: readonly string[],
  role: CloudWebRole,
  edition: RuntimeEdition = 'cloud-web',
): string[] {
  return pluginNames.filter((name) => canRoleViewPlugin(name, role, edition))
}

export function getPluginVisibilityBadge(
  pluginName: string,
  locale: 'zh' | 'en' = 'zh',
  edition: RuntimeEdition = 'cloud-web',
): { readonly label: string; readonly tone: 'admin' | 'tenant' | 'tenant-readonly' } | null {
  const rule = CLOUD_WEB_PLUGIN_VISIBILITY[pluginName]
  if (!rule) return null
  if (rule.tenantReadOnly === true || rule.visibility === 'tenant-readonly') {
    return {
      label: locale === 'zh' ? '租户只读用量 / 管理员治理' : 'Tenant read-only usage / Admin governance',
      tone: 'tenant-readonly',
    }
  }
  if (rule.visibility === 'admin') {
    if (edition === 'desktop' && rule.desktopTenantUsable === true) {
      return {
        label: locale === 'zh' ? '桌面本地可用 / 云端管理员可见' : 'Local on Desktop / Admin only on Cloud',
        tone: 'tenant',
      }
    }
    return {
      label: locale === 'zh' ? '管理员可见' : 'Admin only',
      tone: 'admin',
    }
  }
  return {
    label: locale === 'zh' ? '租户可见' : 'Tenant visible',
    tone: 'tenant',
  }
}
