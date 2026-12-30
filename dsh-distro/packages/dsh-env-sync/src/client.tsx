import { isKnownError, errorText, bindLocale, isChinese, useChinese } from './locale.js'
import { useCallback, useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import {
  EnvSyncComparisonTable,
  EnvSyncQuotaCard,
  EnvSyncReconcilePlanCard,
  EnvSyncVaultCard,
  StatusBadge,
} from './client-cards.js'
import {
  DEFAULT_FEATURE_FLAG_KEY,
  DEFAULT_PQC_ARCHIVE_V2_FLAG_KEY,
  DEFAULT_RECONCILE_FLAG_KEY,
  DEFAULT_STORAGE_QUOTA_ENFORCE_FLAG_KEY,
  DEFAULT_VAULT_ENV,
  DEFAULT_VAULT_USER_KV_FLAG_KEY,
  type DesiredEnvGetResponse,
  type DesiredEnvPayloadV1,
  type DesiredEnvSkillV1,
  type DesiredEnvToolV1,
  type DesiredEnvUpsertRequest,
  type DesiredEnvUpsertResponse,
  type EnvDiffResponse,
  type EnvDiffResult,
  type EnvInventoryV1,
  type EnvPushResponse,
  type EnvQuotaGetResponse,
  type EnvReconcileApplyRequest,
  type EnvReconcileApplyResult,
  type EnvReconcilePlan,
  type EnvReconcilePlanRequest,
  type EnvReconcilePlanResponse,
  type EnvSyncStatusPayload,
  type StorageQuotaSnapshot,
  type VaultSecretCategory,
  type VaultSecretDeleteRequest,
  type VaultSecretDeleteResponse,
  type VaultSecretListResponse,
  type VaultSecretMetadata,
  type VaultSecretPutRequest,
  type VaultSecretPutResponse,
} from './types.js'

export { EnvSyncComparisonTable, EnvSyncQuotaCard, EnvSyncReconcilePlanCard, EnvSyncVaultCard }

export const ENV_SYNC_TAB_ID = '@ai-workspace-lab/dsh-env-sync'
export const ENV_SYNC_TAB_KEY = 'env-sync'

export interface EnvSyncClientTransport {
  getStatus(): Promise<EnvSyncStatusPayload>
  scan(): Promise<EnvInventoryV1>
  push(inventory?: EnvInventoryV1): Promise<EnvPushResponse>
  getDiff(): Promise<EnvDiffResponse>
  getDesired(): Promise<DesiredEnvGetResponse>
  upsertDesired(input: DesiredEnvUpsertRequest): Promise<DesiredEnvUpsertResponse>
  planReconcile(input?: EnvReconcilePlanRequest): Promise<EnvReconcilePlanResponse>
  applyReconcile(input: EnvReconcileApplyRequest): Promise<EnvReconcileApplyResult>
  listVaultKeys(category: VaultSecretCategory): Promise<VaultSecretListResponse>
  putVaultSecret(input: VaultSecretPutRequest): Promise<VaultSecretPutResponse>
  deleteVaultSecret(input: VaultSecretDeleteRequest): Promise<VaultSecretDeleteResponse>
  getQuota(): Promise<EnvQuotaGetResponse>
}

interface LooseSlots {
  inject(name: string, mount: () => () => void): unknown
  register(options: Record<string, unknown>, Component: unknown): () => void
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  })
  const text = await response.text()
  let parsed: (T & { error?: string; errorCode?: string }) | undefined
  if (text.trim()) {
    try {
      parsed = JSON.parse(text) as T & { error?: string; errorCode?: string }
    } catch {
      throw new Error(`Invalid JSON from host (HTTP ${response.status})`)
    }
  }
  if (!response.ok) {
    const err = new Error(parsed?.errorCode && isKnownError(parsed.errorCode) ? parsed.errorCode : parsed?.error || `Request failed (HTTP ${response.status})`) as Error & {
      statusCode?: number
      errorCode?: string
    }
    err.statusCode = response.status
    err.errorCode = parsed?.errorCode
    throw err
  }
  return (parsed ?? {}) as T
}

export function createHttpEnvSyncTransport(): EnvSyncClientTransport {
  return {
    async getStatus() {
      const data = await requestJson<{ status: EnvSyncStatusPayload }>('/api/env-sync/status', {
        method: 'GET',
      })
      return data.status
    },
    async scan() {
      const data = await requestJson<{ inventory: EnvInventoryV1 }>('/api/env-sync/scan', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      return data.inventory
    },
    async push(inventory) {
      return requestJson<EnvPushResponse>('/api/env-sync/push', {
        method: 'POST',
        body: JSON.stringify(inventory ? { inventory } : {}),
      })
    },
    async getDiff() {
      return requestJson<EnvDiffResponse>('/api/env-sync/diff', { method: 'GET' })
    },
    async getDesired() {
      return requestJson<DesiredEnvGetResponse>('/api/env-sync/desired', { method: 'GET' })
    },
    async upsertDesired(input) {
      return requestJson<DesiredEnvUpsertResponse>('/api/env-sync/desired', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
    async planReconcile(input) {
      return requestJson<EnvReconcilePlanResponse>('/api/env-sync/reconcile/plan', {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      })
    },
    async applyReconcile(input) {
      return requestJson<EnvReconcileApplyResult>('/api/env-sync/reconcile/apply', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
    async listVaultKeys(category) {
      return requestJson<VaultSecretListResponse>(
        `/api/env-sync/vault/keys?category=${encodeURIComponent(category)}`,
        { method: 'GET' },
      )
    },
    async putVaultSecret(input) {
      return requestJson<VaultSecretPutResponse>('/api/env-sync/vault/secret', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    },
    async deleteVaultSecret(input) {
      return requestJson<VaultSecretDeleteResponse>('/api/env-sync/vault/secret', {
        method: 'DELETE',
        body: JSON.stringify(input),
      })
    },
    async getQuota() {
      return requestJson<EnvQuotaGetResponse>('/api/env-sync/quota', { method: 'GET' })
    },
  }
}

export const INITIAL_ENV_SYNC_STATUS: EnvSyncStatusPayload = {
  edition: 'desktop',
  platform: 'darwin',
  enabled: false,
  featureFlagKey: DEFAULT_FEATURE_FLAG_KEY,
  reconcileEnabled: false,
  reconcileFlagKey: DEFAULT_RECONCILE_FLAG_KEY,
  vaultUserKvEnabled: false,
  vaultUserKvFlagKey: DEFAULT_VAULT_USER_KV_FLAG_KEY,
  pqcArchiveV2Enabled: false,
  pqcArchiveV2FlagKey: DEFAULT_PQC_ARCHIVE_V2_FLAG_KEY,
  storageQuotaEnforceEnabled: false,
  storageQuotaEnforceFlagKey: DEFAULT_STORAGE_QUOTA_ENFORCE_FLAG_KEY,
  vaultEnv: DEFAULT_VAULT_ENV,
  adr03ZeroSudo: false,
  connected: false,
  tenantId: null,
  accountId: null,
  bridgeEndpointHost: null,
  miseDir: null,
  lastScanAt: null,
  lastPushAt: null,
  lastSnapshotId: null,
  lastApplyAt: null,
  lastLkgSnapshotId: null,
}

export interface EnvSyncPanelProps {
  readonly transport?: EnvSyncClientTransport
  readonly initialStatus?: EnvSyncStatusPayload
  readonly initialDiff?: EnvDiffResult | null
  readonly initialInventory?: EnvInventoryV1 | null
  readonly initialPlan?: EnvReconcilePlan | null
  readonly initialApplyResult?: EnvReconcileApplyResult | null
  readonly initialDesiredRevision?: number
  readonly initialVaultKeys?: readonly VaultSecretMetadata[]
  readonly initialQuota?: StorageQuotaSnapshot | null
}

export function EnvSyncPanel(props: EnvSyncPanelProps) {
  const zh = useChinese()
  const [transport] = useState<EnvSyncClientTransport>(
    () => props.transport ?? createHttpEnvSyncTransport(),
  )
  const [status, setStatus] = useState<EnvSyncStatusPayload>(
    () => props.initialStatus ?? INITIAL_ENV_SYNC_STATUS,
  )
  const [inventory, setInventory] = useState<EnvInventoryV1 | null>(
    () => props.initialInventory ?? null,
  )
  const [diff, setDiff] = useState<EnvDiffResult | null>(
    () => props.initialDiff ?? null,
  )
  const [plan, setPlan] = useState<EnvReconcilePlan | null>(
    () => props.initialPlan ?? null,
  )
  const [applyResult, setApplyResult] = useState<EnvReconcileApplyResult | null>(
    () => props.initialApplyResult ?? null,
  )
  const [desiredRevision, setDesiredRevision] = useState<number>(props.initialDesiredRevision ?? 0)
  const [vaultCategory, setVaultCategory] = useState<VaultSecretCategory>('cli')
  const [vaultKeys, setVaultKeys] = useState<readonly VaultSecretMetadata[]>(() => props.initialVaultKeys ?? [])
  const [vaultKeyName, setVaultKeyName] = useState('')
  const [vaultSecretValue, setVaultSecretValue] = useState('')
  const [quota, setQuota] = useState<StorageQuotaSnapshot | null>(() => props.initialQuota ?? null)
  const [selectedTools, setSelectedTools] = useState<Map<string, DesiredEnvToolV1>>(() => new Map())
  const [selectedSkills, setSelectedSkills] = useState<Map<string, DesiredEnvSkillV1>>(() => new Map())
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | readonly [string, string] | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const refreshStatus = useCallback(async () => {
    const next = await transport.getStatus()
    setStatus(next)
    return next
  }, [transport])

  useEffect(() => {
    if (props.initialStatus) return
    let cancelled = false
    void refreshStatus().catch((err) => {
      if (cancelled) return
      setErrorMessage(err instanceof Error ? err.message : String(err))
    })
    return () => {
      cancelled = true
    }
  }, [props.initialStatus, refreshStatus])

  const handleToggleTool = (id: string, version?: string) => {
    setSelectedTools((prev) => {
      const next = new Map(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.set(id, {
          id,
          versionPolicy: version ? 'exact' : 'latest-stable',
          ...(version ? { version } : {}),
        })
      }
      return next
    })
  }

  const handleToggleSkill = (id: string, source?: string, version?: string) => {
    setSelectedSkills((prev) => {
      const next = new Map(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.set(id, {
          id,
          ...(source ? { source } : {}),
          ...(version ? { version } : {}),
        })
      }
      return next
    })
  }

  const handleScan = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const scanned = await transport.scan()
      setInventory(scanned)
      await refreshStatus()
      setNotice([`已扫描 ${scanned.tools.length} 个工具、${scanned.skills.length} 项技能、${scanned.workspaces.length} 个工作区`, `Scanned ${scanned.tools.length} CLIs, ${scanned.skills.length} skills, ${scanned.workspaces.length} workspaces`])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePushAndDiff = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const pushed = await transport.push(inventory ?? undefined)
      const diffRes = await transport.getDiff()
      setDiff(diffRes.diff)
      await refreshStatus()
      setNotice([`已推送快照 ${pushed.snapshotId}`, `Pushed snapshot ${pushed.snapshotId}`])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshDiff = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const diffRes = await transport.getDiff()
      setDiff(diffRes.diff)
      await refreshStatus()
      setNotice(["已刷新本地与云端对比", "Refreshed Local ⇄ Cloud-Web comparison"])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveDesired = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const desired: DesiredEnvPayloadV1 = {
        schemaVersion: 1,
        tools: [...selectedTools.values()],
        skills: [...selectedSkills.values()],
        plugins: [],
        secretRefs: [],
      }
      const saved = await transport.upsertDesired({
        desired,
        expectedRevision: desiredRevision,
      })
      setDesiredRevision(saved.revision)
      setNotice([`已保存期望环境（版本 ${saved.revision}）`, `Saved desired-env profile (rev ${saved.revision})`])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePreviewPlan = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    setConfirmed(false)
    setApplyResult(null)
    try {
      if (selectedTools.size > 0 || selectedSkills.size > 0) {
        const saved = await transport.upsertDesired({
          desired: {
            schemaVersion: 1,
            tools: [...selectedTools.values()],
            skills: [...selectedSkills.values()],
            plugins: [],
            secretRefs: [],
          },
          expectedRevision: desiredRevision,
        })
        setDesiredRevision(saved.revision)
      }
      const planRes = await transport.planReconcile({
        targetEdition: status.edition,
        platform: status.platform,
      })
      setPlan(planRes.plan)
      setNotice(["已生成只读对齐计划", "Generated read-only Dry-Run reconcile plan"])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleApplyReconcile = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const result = await transport.applyReconcile({
        confirmed: true,
        targetEdition: plan?.targetEdition ?? status.edition,
        platform: plan?.platform ?? status.platform,
      })
      setApplyResult(result)
      if (result.diff) setDiff(result.diff)
      setConfirmed(false)
      await refreshStatus()
      setNotice(result.converged ? ["对齐已收敛", "Reconciliation converged"] : ["对齐完成，请复核差异", "Reconciliation finished; review diff"])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshQuota = async () => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const res = await transport.getQuota()
      setQuota(res.quota)
      setNotice([`已加载存储配额（套餐：${res.quota.tier}）`, `Loaded storage quota (tier: ${res.quota.tier})`])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshVaultKeys = async (targetCat: VaultSecretCategory = vaultCategory) => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      const res = await transport.listVaultKeys(targetCat)
      setVaultKeys(res.metadata ?? res.keys.map((key) => ({
        key,
        category: targetCat,
        vaultPath: `vault://kv/${status.vaultEnv}/users/${status.tenantId ?? 'default'}/${status.accountId ?? 'default'}/${targetCat}#${key}`,
        configured: true,
      })))
      setNotice([`已加载 ${targetCat} 中的 ${res.keys.length} 个 Vault 键`, `Loaded ${res.keys.length} Vault key(s) in "${targetCat}"`])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleWriteVaultSecret = async () => {
    const key = vaultKeyName.trim()
    const value = vaultSecretValue
    if (!key || !value.trim()) return
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    // Clear password field immediately so raw value never lingers in UI state.
    setVaultSecretValue('')
    try {
      const res = await transport.putVaultSecret({ category: vaultCategory, key, value })
      setVaultKeyName('')
      await handleRefreshVaultKeys(vaultCategory)
      setNotice([`已保存 ${res.key} 至 Vault KV（${res.vaultPath}）`, `Stored "${res.key}" in Vault KV (${res.vaultPath})`])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteVaultKey = async (category: VaultSecretCategory, key: string) => {
    setBusy(true)
    setErrorMessage(null)
    setNotice(null)
    try {
      await transport.deleteVaultSecret({ category, key })
      await handleRefreshVaultKeys(category)
      setNotice([`已从 Vault KV 的 ${category} 删除 ${key}`, `Deleted "${key}" from Vault KV "${category}"`])
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const selectedCount = selectedTools.size + selectedSkills.size

  return (
    <section
      data-testid="env-sync-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12 }}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15 }}>{(zh ? "环境同步（本地 ⇄ Cloud-Web）" : "Env Sync (Local ⇄ Cloud-Web)")}</h3>
          <div style={{ fontSize: 11, opacity: 0.75 }}>
            {(zh ? "版本：" : "Edition:")} <code>{status.edition}</code> {(zh ? "· 功能开关：" : "· Flag:")} <code>{status.featureFlagKey}</code>
            {status.tenantId ? ` · Tenant: ${status.tenantId}` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {status.adr03ZeroSudo ? (
            <StatusBadge testId="env-sync-adr03-badge" label="ADR-03 Zero-Sudo" tone="info" />
          ) : null}
          <StatusBadge
            label={status.enabled ? (zh ? "已启用" : "Enabled") : (zh ? "已停用" : "Disabled")}
            tone={status.enabled ? 'ok' : 'muted'}
          />
          <StatusBadge
            label={status.connected ? (zh ? "已连接" : "Connected") : (zh ? "未登录" : "Signed Out")}
            tone={status.connected ? 'ok' : 'muted'}
          />
        </div>
      </header>

      {!status.enabled ? (
        <div
          data-testid="env-sync-disabled-banner"
          style={{
            padding: 10,
            borderRadius: 6,
            border: '1px solid rgba(128,128,128,0.25)',
            fontSize: 12,
            opacity: 0.85,
          }}
        >
          {(zh ? "环境同步已关闭。请启用功能开关" : "Environment sync is disabled. Enable feature flag")}{' '}
          <code>{status.featureFlagKey}</code> {(zh ? "以扫描、推送、对比桌面端与云端环境并预览对齐计划。" : "to scan, push, compare, and preview reconcile plans for Desktop vs Cloud-Web environments.")}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          style={{
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(220,38,38,0.12)',
            color: '#dc2626',
            fontSize: 12,
          }}
        >
          {errorText(errorMessage, zh)}
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          style={{
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(22,163,74,0.12)',
            color: '#16a34a',
            fontSize: 12,
          }}
        >
          {typeof notice === 'string' ? notice : notice[zh ? 0 : 1]}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          data-testid="env-sync-scan-btn"
          disabled={busy || !status.enabled}
          onClick={handleScan}
        >
          {(zh ? "扫描本地" : "Scan Local")}
        </button>
        <button
          type="button"
          data-testid="env-sync-push-btn"
          disabled={busy || !status.enabled || !status.connected}
          onClick={handlePushAndDiff}
        >
          {(zh ? "推送并对比" : "Push & Compare")}
        </button>
        <button
          type="button"
          data-testid="env-sync-diff-btn"
          disabled={busy || !status.enabled || !status.connected}
          onClick={handleRefreshDiff}
        >
          {(zh ? "刷新差异" : "Refresh Diff")}
        </button>
        <button
          type="button"
          data-testid="env-sync-save-desired-btn"
          disabled={busy || !status.enabled || !status.connected || selectedCount === 0}
          onClick={handleSaveDesired}
        >
          {(zh ? "保存期望清单 (" : "Save desired profile (")}{selectedCount})
        </button>
        <button
          type="button"
          data-testid="env-sync-plan-btn"
          disabled={busy || !status.enabled || !status.connected}
          onClick={handlePreviewPlan}
        >
          {(zh ? "预览对齐计划 (Dry-Run)" : "Preview changes (dry run)")}
        </button>
      </div>

      {inventory ? (
        <div
          data-testid="env-sync-local-summary"
          style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.2)', fontSize: 12 }}
        >
          <strong>{(zh ? "最近一次本地扫描" : "Latest Local Scan")}</strong> · {inventory.platform}/{inventory.arch} ({inventory.osVersion}) ·{' '}
          {inventory.tools.length} {(zh ? "个命令行工具 ·" : "CLIs ·")} {inventory.skills.length} {(zh ? "项技能 ·" : "skills ·")}{' '}
          {inventory.workspaces.length} {(zh ? "个工作区 ·" : "workspaces ·")}{' '}
          {inventory.secretRefs.filter((r) => r.configured).length}/{inventory.secretRefs.length} {(zh ? "个已配置的密钥引用" : "secret refs configured")}
        </div>
      ) : null}

      {plan ? (
        <EnvSyncReconcilePlanCard
          plan={plan}
          status={status}
          confirmed={confirmed}
          busy={busy}
          onConfirmChange={setConfirmed}
          onApply={handleApplyReconcile}
        />
      ) : null}

      {applyResult ? (
        <div
          data-testid="env-sync-apply-result"
          style={{
            padding: 10,
            borderRadius: 8,
            border: `1px solid ${applyResult.ok ? 'rgba(22,163,74,0.4)' : 'rgba(220,38,38,0.4)'}`,
            fontSize: 12,
          }}
        >
          <strong>
            {(zh ? "对齐结果:" : "Result:")} {applyResult.ok ? (zh ? "成功" : "Succeeded") : (zh ? `退出码 ${applyResult.exitCode}` : `Exit code ${applyResult.exitCode}`)} ·{' '}
            {applyResult.converged ? (zh ? "已收敛" : "Converged") : (zh ? "待复核" : "Review required")}
          </strong>
          {applyResult.lkgSnapshot ? (
            <div>{(zh ? "最近可用快照：" : "LKG Snapshot:")} <code>{applyResult.lkgSnapshot.snapshotId}</code></div>
          ) : null}
          {applyResult.postPushSnapshotId ? (
            <div>{(zh ? "应用后快照：" : "Post-Apply Snapshot:")} <code>{applyResult.postPushSnapshotId}</code></div>
          ) : null}
        </div>
      ) : null}

      {diff ? (
        <EnvSyncComparisonTable
          diff={diff}
          selectedToolIds={new Set(selectedTools.keys())}
          selectedSkillIds={new Set(selectedSkills.keys())}
          onToggleTool={handleToggleTool}
          onToggleSkill={handleToggleSkill}
        />
      ) : null}

      <EnvSyncQuotaCard
        status={status}
        quota={quota}
        busy={busy}
        onRefresh={() => void handleRefreshQuota()}
      />

      <EnvSyncVaultCard
        status={status}
        vaultKeys={vaultKeys}
        category={vaultCategory}
        keyName={vaultKeyName}
        secretValue={vaultSecretValue}
        busy={busy}
        onCategoryChange={setVaultCategory}
        onKeyNameChange={setVaultKeyName}
        onSecretValueChange={setVaultSecretValue}
        onRefreshKeys={() => void handleRefreshVaultKeys()}
        onWriteSecret={() => void handleWriteVaultSecret()}
        onDeleteKey={(cat, key) => void handleDeleteVaultKey(cat, key)}
      />
    </section>
  )
}

function EnvSyncFooterButton({ onOpen }: { readonly onOpen: () => void }) {
  const zh = useChinese()
  return (
    <button
      type="button"
      data-testid="env-sync-footer-action"
      onClick={onOpen}
      title={(zh ? "打开环境同步（本地 ⇄ Cloud-Web）" : "Open Env Sync (Local ⇄ Cloud-Web)")}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        minHeight: 44,
        minWidth: 44,
        padding: '4px 8px',
        borderRadius: 6,
        fontSize: 12,
        cursor: 'pointer',
        border: 'none',
        background: 'transparent',
        color: 'inherit',
      }}
    >
      <span aria-hidden="true">⇄</span>
      <span>{(zh ? "环境同步" : "Environment sync")}</span>
    </button>
  )
}

function EnvSyncConnectorOption() {
  const zh = useChinese()
  const [open, setOpen] = useState(false)
  return (
    <details
      className="xw-connector-option"
      name="xworkmate-connectors"
      data-xw-env-sync-connector
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        {(zh ? "环境同步（本地 ⇄ Cloud-Web）" : "Env Sync (Local ⇄ Cloud-Web)")} <span>{(zh ? "环境对比" : "Compare environments")}</span>
      </summary>
      {open && <EnvSyncPanel />}
    </details>
  )
}

interface SidebarRightTabsLike {
  register(definition: {
    readonly id: string
    readonly kind: string
    readonly multiple?: boolean
    readonly priority?: 'extension' | 'builtin' | 'fallback'
    readonly title: (address: string) => string
  }): () => void
}

interface SidebarRightLike {
  openTab?(kind: string): void
}

export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  bindLocale(ctx)
  const slots = (ctx as unknown as { slots?: LooseSlots }).slots
  if (!slots) return

  const getOptional = <T,>(key: string): T | undefined => {
    try {
      const getter = (ctx as unknown as { get?: (k: string) => unknown }).get
      if (typeof getter === 'function') {
        return getter.call(ctx, key) as T | undefined
      }
    } catch {
      // Optional service unavailable in minimal hosts.
    }
    return undefined
  }

  const registerTabType = (tabs: SidebarRightTabsLike) =>
    tabs.register({
      id: ENV_SYNC_TAB_ID,
      kind: ENV_SYNC_TAB_KEY,
      multiple: false,
      priority: 'extension',
      title: () => isChinese() ? '环境同步' : 'Environment sync',
    })

  const immediateTabs = getOptional<SidebarRightTabsLike>('sidebarRightTabs')
  if (immediateTabs && typeof immediateTabs.register === 'function') {
    const dispose = registerTabType(immediateTabs)
    ctx.effect?.(() => dispose, 'dsh-env-sync:tab-type')
  } else {
    const injectFn = (ctx as unknown as { inject?: (deps: string[], cb: (c: Context) => void) => void }).inject
    if (typeof injectFn === 'function') {
      injectFn.call(ctx, ['sidebarRightTabs'], (scopedCtx) => {
        const tabs = (scopedCtx as unknown as { sidebarRightTabs?: SidebarRightTabsLike }).sidebarRightTabs
        if (!tabs || typeof tabs.register !== 'function') return
        const dispose = registerTabType(tabs)
        scopedCtx.effect?.(() => dispose, 'dsh-env-sync:tab-type')
      })
    }
  }

  const openDrawer = () => {
    const sidebarRight = getOptional<SidebarRightLike>('sidebarRight')
    sidebarRight?.openTab?.(ENV_SYNC_TAB_KEY)
  }

  slots.inject('sidebar.right.pane.tab', () =>
    slots.register(
      { name: 'sidebar.right.pane.tab', key: ENV_SYNC_TAB_ID },
      () => <EnvSyncPanel />,
    ),
  )

  slots.inject('sidebar.right.pane.tab.title', () =>
    slots.register(
      { name: 'sidebar.right.pane.tab.title', key: ENV_SYNC_TAB_ID },
      () => <span>⇄ {useChinese() ? '环境同步' : 'Environment sync'}</span>,
    ),
  )

  slots.inject('sidebar.footer.action', () =>
    slots.register(
      { name: 'sidebar.footer.action', id: 'env-sync', order: 28 },
      () => <EnvSyncFooterButton onOpen={openDrawer} />,
    ),
  )

  slots.inject('settings.connectors.option', () =>
    slots.register(
      { name: 'settings.connectors.option', id: 'env-sync', order: 25 },
      EnvSyncConnectorOption,
    ),
  )
}
