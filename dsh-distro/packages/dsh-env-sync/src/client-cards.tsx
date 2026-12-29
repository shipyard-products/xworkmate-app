import {
  ALLOWED_VAULT_CATEGORIES,
  type EnvDiffResult,
  type EnvReconcilePlan,
  type EnvSyncStatusPayload,
  type StorageQuotaSnapshot,
  type VaultSecretCategory,
  type VaultSecretMetadata,
} from './types.js'

export function StatusBadge({
  label,
  tone,
  testId,
}: {
  readonly label: string
  readonly tone: 'ok' | 'warn' | 'muted' | 'danger' | 'info'
  readonly testId?: string
}) {
  const color =
    tone === 'ok'
      ? '#16a34a'
      : tone === 'warn'
        ? '#d97706'
        : tone === 'danger'
          ? '#dc2626'
          : tone === 'info'
            ? '#2563eb'
            : '#6b7280'
  return (
    <span
      data-testid={testId}
      style={{
        fontSize: 11,
        fontWeight: 600,
        color,
        padding: '2px 6px',
        borderRadius: 4,
        border: `1px solid ${color}40`,
      }}
    >
      {label}
    </span>
  )
}

export function EnvSyncComparisonTable({
  diff,
  selectedToolIds,
  selectedSkillIds,
  onToggleTool,
  onToggleSkill,
}: {
  readonly diff: EnvDiffResult
  readonly selectedToolIds?: ReadonlySet<string>
  readonly selectedSkillIds?: ReadonlySet<string>
  readonly onToggleTool?: (id: string, version?: string) => void
  readonly onToggleSkill?: (id: string, source?: string, version?: string) => void
}) {
  const missingOnCloudSecrets = diff.secretRefs.onlyDesktop.filter((s) => s.configured)
  const missingSecretKeys = [
    ...missingOnCloudSecrets,
    ...diff.secretRefs.changed.filter((c) => c.desktop.configured && !c.cloudWeb.configured).map((c) => c.desktop),
    ...diff.secretRefs.onlyCloudWeb.filter((s) => !s.configured),
  ]

  const selectable = Boolean(onToggleTool && onToggleSkill)

  return (
    <div data-testid="env-sync-diff-view" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        data-testid="env-sync-os-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>Operating System</strong>
          <StatusBadge
            label={diff.inSync ? 'In Sync' : 'Drift Detected'}
            tone={diff.inSync ? 'ok' : 'warn'}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 6, fontSize: 12 }}>
          <div>
            <div style={{ opacity: 0.65 }}>Local Desktop</div>
            <code>{diff.os.desktop ?? (diff.hasDesktop ? diff.desktop?.platform : 'Not pushed')}</code>
          </div>
          <div>
            <div style={{ opacity: 0.65 }}>Cloud-Web</div>
            <code>{diff.os.cloudWeb ?? (diff.hasCloudWeb ? diff.cloudWeb?.platform : 'Not pushed')}</code>
          </div>
        </div>
      </div>

      <div
        data-testid="env-sync-tools-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          CLI Versions ({diff.tools.matching.length} matching · {diff.tools.changed.length} changed ·{' '}
          {diff.tools.onlyDesktop.length} desktop-only · {diff.tools.onlyCloudWeb.length} cloud-only)
        </strong>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12, listStyle: selectable ? 'none' : 'disc' }}>
          {diff.tools.changed.map((t) => (
            <li key={`tool-chg-${t.id}`}>
              {selectable ? (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid={`env-sync-select-tool-${t.id}`}
                    checked={selectedToolIds?.has(t.id) ?? false}
                    onChange={() => onToggleTool?.(t.id, t.desktop.version)}
                  />
                  <span>
                    <code>{t.id}</code>: Local <code>{t.desktop.version}</code> ⇄ Cloud{' '}
                    <code>{t.cloudWeb.version}</code>
                  </span>
                </label>
              ) : (
                <>
                  <code>{t.id}</code>: Local <code>{t.desktop.version}</code> ⇄ Cloud{' '}
                  <code>{t.cloudWeb.version}</code>
                </>
              )}
            </li>
          ))}
          {diff.tools.onlyDesktop.map((t) => (
            <li key={`tool-d-${t.id}`}>
              {selectable ? (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid={`env-sync-select-tool-${t.id}`}
                    checked={selectedToolIds?.has(t.id) ?? false}
                    onChange={() => onToggleTool?.(t.id, t.version)}
                  />
                  <span>
                    <code>{t.id}</code>: Local <code>{t.version}</code> ⇄ Cloud <em>missing</em>
                  </span>
                </label>
              ) : (
                <>
                  <code>{t.id}</code>: Local <code>{t.version}</code> ⇄ Cloud <em>missing</em>
                </>
              )}
            </li>
          ))}
          {diff.tools.onlyCloudWeb.map((t) => (
            <li key={`tool-c-${t.id}`}>
              <code>{t.id}</code>: Local <em>missing</em> ⇄ Cloud <code>{t.version}</code>
            </li>
          ))}
          {diff.tools.matching.map((t) => (
            <li key={`tool-m-${t.id}`} style={{ opacity: 0.75 }}>
              <code>{t.id}</code>: <code>{t.version}</code> (matching)
            </li>
          ))}
        </ul>
      </div>

      <div
        data-testid="env-sync-skills-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          Skills ({diff.skills.matching.length} matching · {diff.skills.changed.length} changed ·{' '}
          {diff.skills.onlyDesktop.length} desktop-only · {diff.skills.onlyCloudWeb.length} cloud-only)
        </strong>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12, listStyle: selectable ? 'none' : 'disc' }}>
          {diff.skills.changed.map((s) => (
            <li key={`skill-chg-${s.id}`}>
              {selectable ? (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid={`env-sync-select-skill-${s.id}`}
                    checked={selectedSkillIds?.has(s.id) ?? false}
                    onChange={() => onToggleSkill?.(s.id, s.desktop.source, s.desktop.version)}
                  />
                  <span>
                    <code>{s.id}</code>: Local <code>{s.desktop.sha256?.slice(0, 8) ?? s.desktop.version ?? '—'}</code>{' '}
                    ⇄ Cloud <code>{s.cloudWeb.sha256?.slice(0, 8) ?? s.cloudWeb.version ?? '—'}</code>
                  </span>
                </label>
              ) : (
                <>
                  <code>{s.id}</code>: Local <code>{s.desktop.sha256?.slice(0, 8) ?? s.desktop.version ?? '—'}</code> ⇄
                  Cloud <code>{s.cloudWeb.sha256?.slice(0, 8) ?? s.cloudWeb.version ?? '—'}</code>
                </>
              )}
            </li>
          ))}
          {diff.skills.onlyDesktop.map((s) => (
            <li key={`skill-d-${s.id}`}>
              {selectable ? (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    data-testid={`env-sync-select-skill-${s.id}`}
                    checked={selectedSkillIds?.has(s.id) ?? false}
                    onChange={() => onToggleSkill?.(s.id, s.source, s.version)}
                  />
                  <span>
                    <code>{s.id}</code> (desktop only · {s.source ?? 'local'})
                  </span>
                </label>
              ) : (
                <>
                  <code>{s.id}</code> (desktop only · {s.source ?? 'local'})
                </>
              )}
            </li>
          ))}
          {diff.skills.onlyCloudWeb.map((s) => (
            <li key={`skill-c-${s.id}`}>
              <code>{s.id}</code> (cloud only · {s.source ?? 'cloud-web'})
            </li>
          ))}
          {diff.skills.matching.map((s) => (
            <li key={`skill-m-${s.id}`} style={{ opacity: 0.75 }}>
              <code>{s.id}</code> (matching)
            </li>
          ))}
        </ul>
      </div>

      <div
        data-testid="env-sync-workspaces-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          Workspaces ({diff.workspaces.matching.length} matching · {diff.workspaces.changed.length} changed ·{' '}
          {diff.workspaces.onlyDesktop.length} desktop-only · {diff.workspaces.onlyCloudWeb.length} cloud-only)
        </strong>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {diff.workspaces.changed.map((w) => (
            <li key={`ws-chg-${w.id}`}>
              <code>{w.id}</code>: <code>{w.desktop.logicalPath}</code> ⇄ <code>{w.cloudWeb.logicalPath}</code>
            </li>
          ))}
          {diff.workspaces.onlyDesktop.map((w) => (
            <li key={`ws-d-${w.id}`}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> (desktop only)
            </li>
          ))}
          {diff.workspaces.onlyCloudWeb.map((w) => (
            <li key={`ws-c-${w.id}`}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> (cloud only)
            </li>
          ))}
          {diff.workspaces.matching.map((w) => (
            <li key={`ws-m-${w.id}`} style={{ opacity: 0.75 }}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> (matching)
            </li>
          ))}
        </ul>
      </div>

      <div
        data-testid="env-sync-secrets-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>Secret Key Refs (Presence Only)</strong>
          <StatusBadge
            label={missingSecretKeys.length === 0 ? 'All Present' : `${missingSecretKeys.length} Missing`}
            tone={missingSecretKeys.length === 0 ? 'ok' : 'danger'}
          />
        </div>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {diff.secretRefs.changed.map((ref) => (
            <li key={`sec-chg-${ref.key}`}>
              <code>{ref.key}</code>: Local {ref.desktop.configured ? 'configured' : 'missing'} ⇄ Cloud{' '}
              {ref.cloudWeb.configured ? 'configured' : 'missing'}
            </li>
          ))}
          {diff.secretRefs.onlyDesktop.map((ref) => (
            <li key={`sec-d-${ref.key}`}>
              <code>{ref.key}</code>: Local {ref.configured ? 'configured' : 'missing'} ⇄ Cloud missing
            </li>
          ))}
          {diff.secretRefs.onlyCloudWeb.map((ref) => (
            <li key={`sec-c-${ref.key}`}>
              <code>{ref.key}</code>: Local missing ⇄ Cloud {ref.configured ? 'configured' : 'missing'}
            </li>
          ))}
          {diff.secretRefs.matching.map((ref) => (
            <li key={`sec-m-${ref.key}`} style={{ opacity: 0.75 }}>
              <code>{ref.key}</code>: {ref.configured ? 'configured' : 'missing'} (both)
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

export function EnvSyncReconcilePlanCard({
  plan,
  status,
  confirmed,
  busy,
  onConfirmChange,
  onApply,
}: {
  readonly plan: EnvReconcilePlan
  readonly status: EnvSyncStatusPayload
  readonly confirmed: boolean
  readonly busy: boolean
  readonly onConfirmChange: (next: boolean) => void
  readonly onApply: () => void
}) {
  const showZeroSudo = !plan.sudoRequired && (plan.platform === 'linux' || plan.targetEdition === 'cloud-web')

  return (
    <div
      data-testid="env-sync-reconcile-plan"
      style={{
        padding: 10,
        borderRadius: 8,
        border: '1px solid rgba(37,99,235,0.35)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        fontSize: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <strong>对齐计划预览 (Dry-Run) · {plan.targetEdition} / {plan.platform}</strong>
        <div style={{ display: 'flex', gap: 6 }}>
          {showZeroSudo ? (
            <StatusBadge testId="env-sync-adr03-badge" label="ADR-03 Zero-Sudo" tone="info" />
          ) : null}
          <StatusBadge
            label={plan.inSync ? 'In Sync' : 'Changes Planned'}
            tone={plan.inSync ? 'ok' : 'warn'}
          />
        </div>
      </div>

      <div style={{ opacity: 0.8 }}>
        Source: <code>{plan.source}</code> (rev {plan.desiredRevision}) · Missing tools:{' '}
        <strong>{plan.missingTools.length}</strong> · Version mismatches:{' '}
        <strong>{plan.versionMismatches.length}</strong> · Missing skills:{' '}
        <strong>{plan.missingSkills.length}</strong> · Missing plugins:{' '}
        <strong>{plan.missingPlugins.length}</strong> · Missing secret refs:{' '}
        <strong>{plan.missingSecretRefs.length}</strong>
      </div>

      {plan.miseRoot ? (
        <div>
          User-scoped <code>miseRoot</code>: <code>{plan.miseRoot}</code>
        </div>
      ) : null}

      {plan.missingTools.length > 0 || plan.versionMismatches.length > 0 || plan.missingSkills.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 16 }}>
          {plan.missingTools.map((t) => (
            <li key={`plan-mt-${t.id}`}>
              Install tool <code>{t.id}</code> ({t.versionPolicy}{t.desiredVersion ? ` ${t.desiredVersion}` : ''})
            </li>
          ))}
          {plan.versionMismatches.map((m) => (
            <li key={`plan-vm-${m.id}`}>
              Update tool <code>{m.id}</code>: <code>{m.currentVersion}</code> → <code>{m.desiredVersion}</code> ({m.versionPolicy})
            </li>
          ))}
          {plan.missingSkills.map((s) => (
            <li key={`plan-ms-${s.id}`}>
              Sync skill <code>{s.id}</code>{s.source ? ` (${s.source})` : ''}
            </li>
          ))}
        </ul>
      ) : null}

      <div>
        <div style={{ opacity: 0.7, marginBottom: 2 }}>Recommended Command (allowlisted argv, zero shell interpolation):</div>
        <pre
          data-testid="env-sync-plan-command"
          style={{
            margin: 0,
            padding: 8,
            borderRadius: 6,
            background: 'rgba(128,128,128,0.12)',
            overflowX: 'auto',
            fontSize: 11,
          }}
        >
          {plan.recommendedCommand}
        </pre>
      </div>

      {!status.reconcileEnabled ? (
        <div data-testid="env-sync-reconcile-disabled-note" style={{ opacity: 0.8 }}>
          只读 Dry-Run 已就绪。要执行本地对齐，请先启用功能开关 <code>{status.reconcileFlagKey}</code>。
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              data-testid="env-sync-confirm-checkbox"
              checked={confirmed}
              onChange={(event) => onConfirmChange(event.currentTarget.checked)}
            />
            <span>我已确认上述变更范围（执行前将自动记录 LKG 快照，且 Cloud-Web 严禁 sudo）</span>
          </label>
          <div>
            <button
              type="button"
              data-testid="env-sync-apply-btn"
              disabled={busy || !confirmed || !status.connected}
              onClick={onApply}
            >
              执行对齐
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function EnvSyncVaultCard({
  status,
  vaultKeys,
  category,
  keyName,
  secretValue,
  busy,
  onCategoryChange,
  onKeyNameChange,
  onSecretValueChange,
  onRefreshKeys,
  onWriteSecret,
  onDeleteKey,
}: {
  readonly status: EnvSyncStatusPayload
  readonly vaultKeys: readonly VaultSecretMetadata[]
  readonly category: VaultSecretCategory
  readonly keyName: string
  readonly secretValue: string
  readonly busy: boolean
  readonly onCategoryChange: (next: VaultSecretCategory) => void
  readonly onKeyNameChange: (next: string) => void
  readonly onSecretValueChange: (next: string) => void
  readonly onRefreshKeys: () => void
  readonly onWriteSecret: () => void
  readonly onDeleteKey: (category: VaultSecretCategory, key: string) => void
}) {
  return (
    <div
      data-testid="env-sync-vault-card"
      style={{
        padding: 10,
        borderRadius: 8,
        border: '1px solid rgba(128,128,128,0.25)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        fontSize: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <strong>Vault KV (Zero-Disk · Per-Account)</strong>
        <div style={{ display: 'flex', gap: 6 }}>
          <StatusBadge label={`env: ${status.vaultEnv}`} tone="info" />
          <StatusBadge
            testId="env-sync-vault-flag-badge"
            label={status.vaultUserKvEnabled ? 'KV Enabled' : 'KV Disabled'}
            tone={status.vaultUserKvEnabled ? 'ok' : 'muted'}
          />
        </div>
      </div>

      {!status.vaultUserKvEnabled ? (
        <div data-testid="env-sync-vault-disabled-note" style={{ opacity: 0.8 }}>
          个人 Vault KV 凭据托管已关闭。启用功能开关 <code>{status.vaultUserKvFlagKey}</code> 后可查看键名状态并写入（严禁回显明文或落盘）。
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              data-testid="env-sync-vault-category-select"
              value={category}
              onChange={(event) => onCategoryChange(event.currentTarget.value as VaultSecretCategory)}
            >
              {ALLOWED_VAULT_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
            <button
              type="button"
              data-testid="env-sync-vault-refresh-btn"
              disabled={busy || !status.connected}
              onClick={onRefreshKeys}
            >
              刷新键列表
            </button>
          </div>

          {vaultKeys.length > 0 ? (
            <ul data-testid="env-sync-vault-key-list" style={{ margin: 0, paddingLeft: 16 }}>
              {vaultKeys.map((item) => (
                <li
                  key={`${item.category}:${item.key}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}
                >
                  <code>{item.key}</code>
                  <StatusBadge
                    label={item.configured ? 'configured' : 'missing'}
                    tone={item.configured ? 'ok' : 'warn'}
                  />
                  <button
                    type="button"
                    data-testid={`env-sync-vault-delete-${item.key}`}
                    disabled={busy || !status.connected}
                    onClick={() => onDeleteKey(item.category, item.key)}
                    style={{ fontSize: 11 }}
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div style={{ opacity: 0.7 }}>当前分类暂无已托管键名。</div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 6, alignItems: 'center' }}>
            <input
              type="text"
              data-testid="env-sync-vault-key-input"
              placeholder="KEY_NAME (如 OPENAI_API_KEY)"
              value={keyName}
              onChange={(event) => onKeyNameChange(event.currentTarget.value)}
            />
            <input
              type="password"
              data-testid="env-sync-vault-value-input"
              autoComplete="new-password"
              placeholder="Secret value (写入后立即清空)"
              value={secretValue}
              onChange={(event) => onSecretValueChange(event.currentTarget.value)}
            />
            <button
              type="button"
              data-testid="env-sync-vault-put-btn"
              disabled={busy || !status.connected || !keyName.trim() || !secretValue.trim()}
              onClick={onWriteSecret}
            >
              写入 Vault KV
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const val = bytes / 1024 ** exp
  return `${val >= 10 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`
}

function usagePercent(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)))
}

export function EnvSyncQuotaCard({
  status,
  quota,
  busy,
  onRefresh,
}: {
  readonly status: EnvSyncStatusPayload
  readonly quota: StorageQuotaSnapshot | null
  readonly busy: boolean
  readonly onRefresh: () => void
}) {
  const hotPct = quota ? usagePercent(quota.hotUsedBytes, quota.hotLimitBytes) : 0
  const archivePct = quota ? usagePercent(quota.archiveUsedBytes, quota.archiveLimitBytes) : 0
  const barColor = (pct: number) => (pct >= 90 ? '#dc2626' : pct >= 75 ? '#d97706' : '#16a34a')

  return (
    <div
      data-testid="env-sync-quota-card"
      style={{
        padding: 10,
        borderRadius: 8,
        border: '1px solid rgba(128,128,128,0.25)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        fontSize: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <strong>Storage Quota &amp; PQC Archive</strong>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {quota ? <StatusBadge testId="env-sync-quota-tier-badge" label={`tier: ${quota.tier}`} tone="info" /> : null}
          <StatusBadge
            testId="env-sync-quota-enforce-badge"
            label={status.storageQuotaEnforceEnabled ? 'Quota Enforced' : 'Quota Monitor'}
            tone={status.storageQuotaEnforceEnabled ? 'warn' : 'muted'}
          />
          <StatusBadge
            testId="env-sync-pqc-badge"
            label={status.pqcArchiveV2Enabled ? 'XWMBE2 PQC On' : 'XWMBE2 PQC Off'}
            tone={status.pqcArchiveV2Enabled ? 'ok' : 'muted'}
          />
        </div>
      </div>

      {quota ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Hot Storage</span>
              <span data-testid="env-sync-quota-hot-label">
                {formatBytes(quota.hotUsedBytes)} / {formatBytes(quota.hotLimitBytes)} ({hotPct}%)
              </span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: 'rgba(128,128,128,0.2)', overflow: 'hidden', marginTop: 2 }}>
              <div style={{ width: `${hotPct}%`, height: '100%', background: barColor(hotPct) }} />
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Archive Storage</span>
              <span data-testid="env-sync-quota-archive-label">
                {formatBytes(quota.archiveUsedBytes)} / {formatBytes(quota.archiveLimitBytes)} ({archivePct}%)
              </span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: 'rgba(128,128,128,0.2)', overflow: 'hidden', marginTop: 2 }}>
              <div style={{ width: `${archivePct}%`, height: '100%', background: barColor(archivePct) }} />
            </div>
          </div>

          <div style={{ opacity: 0.78 }}>
            Retention: <strong>{quota.retentionDays}d</strong>
            {quota.byosEnabled ? ' · BYOS enabled' : ''}
            {quota.prunableItems && quota.prunableItems.length > 0
              ? ` · ${quota.prunableItems.length} prunable item(s)`
              : ''}
          </div>
        </div>
      ) : (
        <div style={{ opacity: 0.7 }}>点击刷新以获取当前账号存储配额与保留周期。</div>
      )}

      <div>
        <button
          type="button"
          data-testid="env-sync-quota-refresh-btn"
          disabled={busy || !status.connected}
          onClick={onRefresh}
        >
          刷新配额
        </button>
      </div>
    </div>
  )
}
