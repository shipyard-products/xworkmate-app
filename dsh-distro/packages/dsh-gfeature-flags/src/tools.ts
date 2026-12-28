import type { TenantSessionContext } from '@ai-workspace-lab/dsh-xworkmate-account'
import type { FeatureFlagsService } from './index.js'
import { FlagValidationError } from './overrides.js'

export type DshFeatureFlagToolName =
  | 'feature_flags_list'
  | 'feature_flags_set'
  | 'feature_flags_rollback'
  | 'feature_flags_sync'
  | 'feature_flags_diagnostics'

export interface FeatureFlagToolExecutionContext {
  readonly tenant?: TenantSessionContext | null
}

export interface FeatureFlagToolResult<T = unknown> {
  readonly ok: boolean
  readonly status: number
  readonly data?: T
  readonly error?: string
  readonly message?: string
  readonly role?: string
}

export interface FeatureFlagToolSchema {
  readonly name: DshFeatureFlagToolName
  readonly description: string
  readonly mutating: boolean
  readonly requiredRole: 'admin_or_operator'
  readonly inputSchema: Readonly<Record<string, unknown>>
}

export interface FeatureFlagToolDescriptor extends FeatureFlagToolSchema {
  execute(
    input?: Readonly<Record<string, unknown>>,
    execCtx?: FeatureFlagToolExecutionContext,
  ): Promise<FeatureFlagToolResult>
}

export interface CreateFeatureFlagToolsOptions {
  readonly resolveTenant?: () => Promise<TenantSessionContext | null> | TenantSessionContext | null
}

export const FEATURE_FLAG_TOOL_SCHEMAS: Readonly<Record<DshFeatureFlagToolName, FeatureFlagToolSchema>> = Object.freeze({
  feature_flags_list: {
    name: 'feature_flags_list',
    description: 'List all registered XWorkmate feature flags with effective value, source (override/remote/fallback), and lastUpdated timestamp.',
    mutating: false,
    requiredRole: 'admin_or_operator',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  feature_flags_set: {
    name: 'feature_flags_set',
    description: 'Immediately set a local runtime override for a hyphenated feature flag (e.g. panel-ai-workspace-cloud-web or xworkmate-web-canary-cohort). Admin/operator only; reason must not contain secrets or PII.',
    mutating: true,
    requiredRole: 'admin_or_operator',
    inputSchema: {
      type: 'object',
      required: ['key', 'value'],
      properties: {
        key: {
          type: 'string',
          description: 'Hyphenated feature flag key (e.g. panel-ai-workspace-cloud-web, xworkmate-web-canary-cohort).',
        },
        value: {
          oneOf: [{ type: 'boolean' }, { type: 'string' }],
          description: 'Override value (boolean or string).',
        },
        reason: {
          type: 'string',
          description: 'Optional non-sensitive release or incident note (no emails, tokens, or secrets).',
        },
      },
      additionalProperties: false,
    },
  },
  feature_flags_rollback: {
    name: 'feature_flags_rollback',
    description: 'Clear a local runtime override for one flag (or all flags when key is omitted), immediately restoring the remote or fallback value. Admin/operator only.',
    mutating: true,
    requiredRole: 'admin_or_operator',
    inputSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Optional flag key to roll back. Omit to roll back all local overrides.',
        },
      },
      additionalProperties: false,
    },
  },
  feature_flags_sync: {
    name: 'feature_flags_sync',
    description: 'Force a refresh against Guance GFeature DataWay/OFREP and return revision and delta summary. Admin/operator only.',
    mutating: true,
    requiredRole: 'admin_or_operator',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  feature_flags_diagnostics: {
    name: 'feature_flags_diagnostics',
    description: 'Read non-sensitive GFeature provider diagnostics (mode, status, snapshot SHA-256, workspaceId, OTel delta contract). Admin/operator only.',
    mutating: false,
    requiredRole: 'admin_or_operator',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
})

async function authorizeAdminOrOperator(
  service: FeatureFlagsService,
  options: CreateFeatureFlagToolsOptions,
  execCtx?: FeatureFlagToolExecutionContext,
): Promise<{ ok: true; tenant: TenantSessionContext } | FeatureFlagToolResult> {
  const tenant = execCtx && 'tenant' in execCtx
    ? (execCtx.tenant ?? null)
    : typeof options.resolveTenant === 'function'
      ? await options.resolveTenant()
      : service.getAccountTenantContext()

  if (!tenant || !tenant.authenticated) {
    return {
      ok: false,
      status: 401,
      error: 'authentication_required',
      message: 'Authenticated admin or operator session is required',
    }
  }
  if (!tenant.isAdminOrOperator) {
    return {
      ok: false,
      status: 403,
      error: 'admin_or_operator_role_required',
      message: 'Only admin or operator roles may invoke feature flag control tools',
      role: tenant.role,
    }
  }
  return { ok: true, tenant }
}

/**
 * Builds executable declarative DSH tool descriptors for daily feature-flag operations.
 * Every mutating and admin tool enforces `isAdminOrOperator` before execution.
 */
export function createFeatureFlagToolMap(
  service: FeatureFlagsService,
  options: CreateFeatureFlagToolsOptions = {},
): Readonly<Record<DshFeatureFlagToolName, FeatureFlagToolDescriptor>> {
  const listTool: FeatureFlagToolDescriptor = {
    ...FEATURE_FLAG_TOOL_SCHEMAS.feature_flags_list,
    async execute(_input, execCtx) {
      const auth = await authorizeAdminOrOperator(service, options, execCtx)
      if (!('tenant' in auth)) return auth
      const flags = await service.listFlags({
        targetingKey: auth.tenant.userId ?? auth.tenant.tenantId ?? undefined,
        tenantId: auth.tenant.tenantId ?? undefined,
        role: auth.tenant.role,
        edition: auth.tenant.edition,
      })
      return {
        ok: true,
        status: 200,
        data: { flags, count: flags.length },
      }
    },
  }

  const setTool: FeatureFlagToolDescriptor = {
    ...FEATURE_FLAG_TOOL_SCHEMAS.feature_flags_set,
    async execute(input = {}, execCtx) {
      const auth = await authorizeAdminOrOperator(service, options, execCtx)
      if (!('tenant' in auth)) return auth
      try {
        const override = service.setOverride(
          input.key as string,
          input.value as boolean | string,
          input.reason as string | undefined,
        )
        return {
          ok: true,
          status: 200,
          data: {
            flag: {
              key: override.key,
              value: override.value,
              valueType: typeof override.value === 'boolean' ? 'boolean' : 'string',
              source: 'override',
              lastUpdated: override.updatedAt,
              hasOverride: true,
              ...(override.reason ? { reason: override.reason } : {}),
            },
          },
        }
      } catch (error) {
        if (error instanceof FlagValidationError) {
          return {
            ok: false,
            status: 400,
            error: error.code,
            message: error.message,
          }
        }
        return {
          ok: false,
          status: 400,
          error: 'invalid_request',
        }
      }
    },
  }

  const rollbackTool: FeatureFlagToolDescriptor = {
    ...FEATURE_FLAG_TOOL_SCHEMAS.feature_flags_rollback,
    async execute(input = {}, execCtx) {
      const auth = await authorizeAdminOrOperator(service, options, execCtx)
      if (!('tenant' in auth)) return auth
      try {
        const key = input.key === undefined || input.key === null || input.key === ''
          ? undefined
          : input.key
        if (key !== undefined && typeof key !== 'string') {
          throw new FlagValidationError('INVALID_FLAG_KEY', 'Flag key must be a non-empty string')
        }
        const rolledBackKeys = service.rollbackOverride(key)
        const flags = await service.listFlags()
        return {
          ok: true,
          status: 200,
          data: {
            scope: key ? 'single' : 'all',
            rolledBackKeys,
            flags,
          },
        }
      } catch (error) {
        if (error instanceof FlagValidationError) {
          return {
            ok: false,
            status: 400,
            error: error.code,
            message: error.message,
          }
        }
        return {
          ok: false,
          status: 400,
          error: 'invalid_request',
        }
      }
    },
  }

  const syncTool: FeatureFlagToolDescriptor = {
    ...FEATURE_FLAG_TOOL_SCHEMAS.feature_flags_sync,
    async execute(_input, execCtx) {
      const auth = await authorizeAdminOrOperator(service, options, execCtx)
      if (!('tenant' in auth)) return auth
      const sync = await service.sync()
      return {
        ok: sync.ok,
        status: sync.ok ? 200 : 503,
        ...(sync.ok ? {} : { error: sync.errorCode ?? 'sync_failed' }),
        data: { sync },
      }
    },
  }

  const diagnosticsTool: FeatureFlagToolDescriptor = {
    ...FEATURE_FLAG_TOOL_SCHEMAS.feature_flags_diagnostics,
    async execute(_input, execCtx) {
      const auth = await authorizeAdminOrOperator(service, options, execCtx)
      if (!('tenant' in auth)) return auth
      return {
        ok: true,
        status: 200,
        data: { diagnostics: service.diagnostics() },
      }
    },
  }

  return Object.freeze({
    feature_flags_list: listTool,
    feature_flags_set: setTool,
    feature_flags_rollback: rollbackTool,
    feature_flags_sync: syncTool,
    feature_flags_diagnostics: diagnosticsTool,
  })
}

export function createFeatureFlagTools(
  service: FeatureFlagsService,
  options: CreateFeatureFlagToolsOptions = {},
): readonly FeatureFlagToolDescriptor[] {
  const map = createFeatureFlagToolMap(service, options)
  return [
    map.feature_flags_list,
    map.feature_flags_set,
    map.feature_flags_rollback,
    map.feature_flags_sync,
    map.feature_flags_diagnostics,
  ]
}
