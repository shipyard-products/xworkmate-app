import { useChinese } from './locale.js'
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
  const zh = useChinese()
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
          <strong style={{ fontSize: 13 }}>{(zh ? "操作系统" : "Operating System")}</strong>
          <StatusBadge
            label={diff.inSync ? (zh ? "已同步" : "In Sync") : (zh ? "存在差异" : "Drift Detected")}
            tone={diff.inSync ? 'ok' : 'warn'}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 6, fontSize: 12 }}>
          <div>
            <div style={{ opacity: 0.65 }}>{(zh ? "本地桌面端" : "Local Desktop")}</div>
            <code>{diff.os.desktop ?? (diff.hasDesktop ? diff.desktop?.platform : (zh ? "尚未推送" : "Not pushed"))}</code>
          </div>
          <div>
            <div style={{ opacity: 0.65 }}>Cloud-Web</div>
            <code>{diff.os.cloudWeb ?? (diff.hasCloudWeb ? diff.cloudWeb?.platform : (zh ? "尚未推送" : "Not pushed"))}</code>
          </div>
        </div>
      </div>

      <div
        data-testid="env-sync-tools-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          {(zh ? "命令行工具版本 (" : "CLI Versions (")}{diff.tools.matching.length} {(zh ? "项匹配 ·" : "matching ·")} {diff.tools.changed.length} {(zh ? "项变更 ·" : "changed ·")}{' '}
          {diff.tools.onlyDesktop.length} {(zh ? "项仅本地存在 ·" : "desktop-only ·")} {diff.tools.onlyCloudWeb.length} {(zh ? "项仅云端存在)" : "cloud-only)")}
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
                    <code>{t.id}</code>{(zh ? "：本地" : ": Local")} <code>{t.desktop.version}</code> {(zh ? "⇄ 云端" : "⇄ Cloud")}{' '}
                    <code>{t.cloudWeb.version}</code>
                  </span>
                </label>
              ) : (
                <>
                  <code>{t.id}</code>{(zh ? "：本地" : ": Local")} <code>{t.desktop.version}</code> {(zh ? "⇄ 云端" : "⇄ Cloud")}{' '}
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
                    <code>{t.id}</code>{(zh ? "：本地" : ": Local")} <code>{t.version}</code> {(zh ? "⇄ 云端" : "⇄ Cloud")} <em>{(zh ? "缺失" : "missing")}</em>
                  </span>
                </label>
              ) : (
                <>
                  <code>{t.id}</code>{(zh ? "：本地" : ": Local")} <code>{t.version}</code> {(zh ? "⇄ 云端" : "⇄ Cloud")} <em>{(zh ? "缺失" : "missing")}</em>
                </>
              )}
            </li>
          ))}
          {diff.tools.onlyCloudWeb.map((t) => (
            <li key={`tool-c-${t.id}`}>
              <code>{t.id}</code>{(zh ? "：本地" : ": Local")} <em>{(zh ? "缺失" : "missing")}</em> {(zh ? "⇄ 云端" : "⇄ Cloud")} <code>{t.version}</code>
            </li>
          ))}
          {diff.tools.matching.map((t) => (
            <li key={`tool-m-${t.id}`} style={{ opacity: 0.75 }}>
              <code>{t.id}</code>: <code>{t.version}</code> {(zh ? "（匹配）" : "(matching)")}
            </li>
          ))}
        </ul>
      </div>

      <div
        data-testid="env-sync-skills-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          {(zh ? "技能 (" : "Skills (")}{diff.skills.matching.length} {(zh ? "项匹配 ·" : "matching ·")} {diff.skills.changed.length} {(zh ? "项变更 ·" : "changed ·")}{' '}
          {diff.skills.onlyDesktop.length} {(zh ? "项仅本地存在 ·" : "desktop-only ·")} {diff.skills.onlyCloudWeb.length} {(zh ? "项仅云端存在)" : "cloud-only)")}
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
                    <code>{s.id}</code>{(zh ? "：本地" : ": Local")} <code>{s.desktop.sha256?.slice(0, 8) ?? s.desktop.version ?? '—'}</code>{' '}
                    {(zh ? "⇄ 云端" : "⇄ Cloud")} <code>{s.cloudWeb.sha256?.slice(0, 8) ?? s.cloudWeb.version ?? '—'}</code>
                  </span>
                </label>
              ) : (
                <>
                  <code>{s.id}</code>{(zh ? "：本地" : ": Local")} <code>{s.desktop.sha256?.slice(0, 8) ?? s.desktop.version ?? '—'}</code> ⇄
                  {(zh ? "云端" : "Cloud")} <code>{s.cloudWeb.sha256?.slice(0, 8) ?? s.cloudWeb.version ?? '—'}</code>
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
                    <code>{s.id}</code> {(zh ? "（仅本地 ·" : "(desktop only ·")} {s.source ?? 'local'})
                  </span>
                </label>
              ) : (
                <>
                  <code>{s.id}</code> {(zh ? "（仅本地 ·" : "(desktop only ·")} {s.source ?? 'local'})
                </>
              )}
            </li>
          ))}
          {diff.skills.onlyCloudWeb.map((s) => (
            <li key={`skill-c-${s.id}`}>
              <code>{s.id}</code> {(zh ? "（仅云端 ·" : "(cloud only ·")} {s.source ?? 'cloud-web'})
            </li>
          ))}
          {diff.skills.matching.map((s) => (
            <li key={`skill-m-${s.id}`} style={{ opacity: 0.75 }}>
              <code>{s.id}</code> {(zh ? "（匹配）" : "(matching)")}
            </li>
          ))}
        </ul>
      </div>

      <div
        data-testid="env-sync-workspaces-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <strong style={{ fontSize: 13 }}>
          {(zh ? "工作区 (" : "Workspaces (")}{diff.workspaces.matching.length} {(zh ? "项匹配 ·" : "matching ·")} {diff.workspaces.changed.length} {(zh ? "项变更 ·" : "changed ·")}{' '}
          {diff.workspaces.onlyDesktop.length} {(zh ? "项仅本地存在 ·" : "desktop-only ·")} {diff.workspaces.onlyCloudWeb.length} {(zh ? "项仅云端存在)" : "cloud-only)")}
        </strong>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {diff.workspaces.changed.map((w) => (
            <li key={`ws-chg-${w.id}`}>
              <code>{w.id}</code>: <code>{w.desktop.logicalPath}</code> ⇄ <code>{w.cloudWeb.logicalPath}</code>
            </li>
          ))}
          {diff.workspaces.onlyDesktop.map((w) => (
            <li key={`ws-d-${w.id}`}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> {(zh ? "（仅本地）" : "(desktop only)")}
            </li>
          ))}
          {diff.workspaces.onlyCloudWeb.map((w) => (
            <li key={`ws-c-${w.id}`}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> {(zh ? "（仅云端）" : "(cloud only)")}
            </li>
          ))}
          {diff.workspaces.matching.map((w) => (
            <li key={`ws-m-${w.id}`} style={{ opacity: 0.75 }}>
              <code>{w.id}</code>: <code>{w.logicalPath}</code> {(zh ? "（匹配）" : "(matching)")}
            </li>
          ))}
        </ul>
      </div>

      <div
        data-testid="env-sync-secrets-card"
        style={{ padding: 10, borderRadius: 8, border: '1px solid rgba(128,128,128,0.25)' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>{(zh ? "密钥引用（仅检查是否存在）" : "Secret Key Refs (Presence Only)")}</strong>
          <StatusBadge
            label={missingSecretKeys.length === 0 ? (zh ? "全部存在" : "All Present") : zh ? `缺少 ${missingSecretKeys.length} 项` : `${missingSecretKeys.length} missing`}
            tone={missingSecretKeys.length === 0 ? 'ok' : 'danger'}
          />
        </div>
        <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 12 }}>
          {diff.secretRefs.changed.map((ref) => (
            <li key={`sec-chg-${ref.key}`}>
              <code>{ref.key}</code>{(zh ? "：本地" : ": Local")} {ref.desktop.configured ? (zh ? "已配置" : "configured") : (zh ? "缺失" : "missing")} {(zh ? "⇄ 云端" : "⇄ Cloud")}{' '}
              {ref.cloudWeb.configured ? (zh ? "已配置" : "configured") : (zh ? "缺失" : "missing")}
            </li>
          ))}
          {diff.secretRefs.onlyDesktop.map((ref) => (
            <li key={`sec-d-${ref.key}`}>
              <code>{ref.key}</code>{(zh ? "：本地" : ": Local")} {ref.configured ? (zh ? "已配置" : "configured") : (zh ? "缺失" : "missing")} {(zh ? "⇄ 云端缺失" : "⇄ Cloud missing")}
            </li>
          ))}
          {diff.secretRefs.onlyCloudWeb.map((ref) => (
            <li key={`sec-c-${ref.key}`}>
              <code>{ref.key}</code>{(zh ? "：本地缺失 ⇄ 云端" : ": Local missing ⇄ Cloud")} {ref.configured ? (zh ? "已配置" : "configured") : (zh ? "缺失" : "missing")}
            </li>
          ))}
          {diff.secretRefs.matching.map((ref) => (
            <li key={`sec-m-${ref.key}`} style={{ opacity: 0.75 }}>
              <code>{ref.key}</code>: {ref.configured ? (zh ? "已配置" : "configured") : (zh ? "缺失" : "missing")} {(zh ? "（两端均有）" : "(both)")}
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
  const zh = useChinese()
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
        <strong>{(zh ? "对齐计划预览 (Dry-Run) ·" : "Reconciliation preview (dry run) ·")} {plan.targetEdition} / {plan.platform}</strong>
        <div style={{ display: 'flex', gap: 6 }}>
          {showZeroSudo ? (
            <StatusBadge testId="env-sync-adr03-badge" label="ADR-03 Zero-Sudo" tone="info" />
          ) : null}
          <StatusBadge
            label={plan.inSync ? (zh ? "已同步" : "In Sync") : (zh ? "有待应用的变更" : "Changes Planned")}
            tone={plan.inSync ? 'ok' : 'warn'}
          />
        </div>
      </div>

      <div style={{ opacity: 0.8 }}>
        {(zh ? "来源：" : "Source:")} <code>{plan.source}</code> (rev {plan.desiredRevision}{(zh ? ") · 缺失工具：" : ") · Missing tools:")}{' '}
        <strong>{plan.missingTools.length}</strong> {(zh ? "· 版本不匹配：" : "· Version mismatches:")}{' '}
        <strong>{plan.versionMismatches.length}</strong> {(zh ? "· 缺失技能：" : "· Missing skills:")}{' '}
        <strong>{plan.missingSkills.length}</strong> {(zh ? "· 缺失插件：" : "· Missing plugins:")}{' '}
        <strong>{plan.missingPlugins.length}</strong> {(zh ? "· 缺失密钥引用：" : "· Missing secret refs:")}{' '}
        <strong>{plan.missingSecretRefs.length}</strong>
      </div>

      {plan.miseRoot ? (
        <div>
          {(zh ? "仅当前用户" : "User-scoped")} <code>miseRoot</code>: <code>{plan.miseRoot}</code>
        </div>
      ) : null}

      {plan.missingTools.length > 0 || plan.versionMismatches.length > 0 || plan.missingSkills.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 16 }}>
          {plan.missingTools.map((t) => (
            <li key={`plan-mt-${t.id}`}>
              {(zh ? "安装工具" : "Install tool")} <code>{t.id}</code> ({t.versionPolicy}{t.desiredVersion ? ` ${t.desiredVersion}` : ''})
            </li>
          ))}
          {plan.versionMismatches.map((m) => (
            <li key={`plan-vm-${m.id}`}>
              {(zh ? "更新工具" : "Update tool")} <code>{m.id}</code>: <code>{m.currentVersion}</code> → <code>{m.desiredVersion}</code> ({m.versionPolicy})
            </li>
          ))}
          {plan.missingSkills.map((s) => (
            <li key={`plan-ms-${s.id}`}>
              {(zh ? "同步技能" : "Sync skill")} <code>{s.id}</code>{s.source ? ` (${s.source})` : ''}
            </li>
          ))}
        </ul>
      ) : null}

      <div>
        <div style={{ opacity: 0.7, marginBottom: 2 }}>{(zh ? "推荐命令（仅允许列表中的参数，禁止 Shell 插值）：" : "Recommended Command (allowlisted argv, zero shell interpolation):")}</div>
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
          {(zh ? "只读 Dry-Run 已就绪。要执行本地对齐，请先启用功能开关" : "The preview is ready. To apply local changes, enable")} <code>{status.reconcileFlagKey}</code>。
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
            <span>{(zh ? "我已确认上述变更范围（执行前将自动记录 LKG 快照，且 Cloud-Web 严禁 sudo）" : "I confirm these changes. A recovery snapshot will be saved first. Cloud-Web prohibits sudo.")}</span>
          </label>
          <div>
            <button
              type="button"
              data-testid="env-sync-apply-btn"
              disabled={busy || !confirmed || !status.connected}
              onClick={onApply}
            >
              {(zh ? "执行对齐" : "Apply changes")}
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
  const zh = useChinese()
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
        <strong>{(zh ? "Vault KV（按账号隔离，不写入磁盘）" : "Vault KV (Zero-Disk · Per-Account)")}</strong>
        <div style={{ display: 'flex', gap: 6 }}>
          <StatusBadge label={zh ? `环境：${status.vaultEnv}` : `env: ${status.vaultEnv}`} tone="info" />
          <StatusBadge
            testId="env-sync-vault-flag-badge"
            label={status.vaultUserKvEnabled ? (zh ? "已启用 KV" : "KV Enabled") : (zh ? "已停用 KV" : "KV Disabled")}
            tone={status.vaultUserKvEnabled ? 'ok' : 'muted'}
          />
        </div>
      </div>

      {!status.vaultUserKvEnabled ? (
        <div data-testid="env-sync-vault-disabled-note" style={{ opacity: 0.8 }}>
          {(zh ? "个人 Vault KV 凭据托管已关闭。启用功能开关" : "Personal Vault KV storage is off. Enable")} <code>{status.vaultUserKvFlagKey}</code> {(zh ? "后可查看键名状态并写入（严禁回显明文或落盘）。" : "to view key status and store values without displaying or saving plaintext to disk.")}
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
              {(zh ? "刷新键列表" : "Refresh keys")}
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
                    label={item.configured ? (zh ? "已配置" : "configured") : (zh ? "缺失" : "missing")}
                    tone={item.configured ? 'ok' : 'warn'}
                  />
                  <button
                    type="button"
                    data-testid={`env-sync-vault-delete-${item.key}`}
                    disabled={busy || !status.connected}
                    onClick={() => onDeleteKey(item.category, item.key)}
                    style={{ fontSize: 11 }}
                  >
                    {(zh ? "删除" : "Delete")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div style={{ opacity: 0.7 }}>{(zh ? "当前分类暂无已托管键名。" : "No stored keys in this category.")}</div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 6, alignItems: 'center' }}>
            <input
              type="text"
              data-testid="env-sync-vault-key-input"
              placeholder={(zh ? "KEY_NAME (如 OPENAI_API_KEY)" : "Key name (e.g. OPENAI_API_KEY)")}
              value={keyName}
              onChange={(event) => onKeyNameChange(event.currentTarget.value)}
            />
            <input
              type="password"
              data-testid="env-sync-vault-value-input"
              autoComplete="new-password"
              placeholder={(zh ? "Secret value (写入后立即清空)" : "Secret value (cleared after saving)")}
              value={secretValue}
              onChange={(event) => onSecretValueChange(event.currentTarget.value)}
            />
            <button
              type="button"
              data-testid="env-sync-vault-put-btn"
              disabled={busy || !status.connected || !keyName.trim() || !secretValue.trim()}
              onClick={onWriteSecret}
            >
              {(zh ? "写入 Vault KV" : "Save to Vault KV")}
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
  const zh = useChinese()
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
        <strong>{(zh ? "存储配额与后量子加密归档" : "Storage Quota & PQC Archive")}</strong>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {quota ? <StatusBadge testId="env-sync-quota-tier-badge" label={zh ? `套餐：${quota.tier}` : `tier: ${quota.tier}`} tone="info" /> : null}
          <StatusBadge
            testId="env-sync-quota-enforce-badge"
            label={status.storageQuotaEnforceEnabled ? (zh ? "强制执行配额" : "Quota Enforced") : (zh ? "监测配额" : "Quota Monitor")}
            tone={status.storageQuotaEnforceEnabled ? 'warn' : 'muted'}
          />
          <StatusBadge
            testId="env-sync-pqc-badge"
            label={status.pqcArchiveV2Enabled ? (zh ? "已开启 XWMBE2 PQC" : "XWMBE2 PQC On") : (zh ? "已关闭 XWMBE2 PQC" : "XWMBE2 PQC Off")}
            tone={status.pqcArchiveV2Enabled ? 'ok' : 'muted'}
          />
        </div>
      </div>

      {quota ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>{(zh ? "热存储" : "Hot Storage")}</span>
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
              <span>{(zh ? "归档存储" : "Archive Storage")}</span>
              <span data-testid="env-sync-quota-archive-label">
                {formatBytes(quota.archiveUsedBytes)} / {formatBytes(quota.archiveLimitBytes)} ({archivePct}%)
              </span>
            </div>
            <div style={{ height: 6, borderRadius: 3, background: 'rgba(128,128,128,0.2)', overflow: 'hidden', marginTop: 2 }}>
              <div style={{ width: `${archivePct}%`, height: '100%', background: barColor(archivePct) }} />
            </div>
          </div>

          <div style={{ opacity: 0.78 }}>
            {(zh ? "保留期限：" : "Retention:")} <strong>{quota.retentionDays}{zh ? ' 天' : 'd'}</strong>
            {quota.byosEnabled ? ' · BYOS enabled' : ''}
            {quota.prunableItems && quota.prunableItems.length > 0
              ? (zh ? ` · 可清理 ${quota.prunableItems.length} 项` : ` · ${quota.prunableItems.length} prunable item(s)`)
              : ''}
          </div>
        </div>
      ) : (
        <div style={{ opacity: 0.7 }}>{(zh ? "点击刷新以获取当前账号存储配额与保留周期。" : "Refresh to view your storage quota and retention period.")}</div>
      )}

      <div>
        <button
          type="button"
          data-testid="env-sync-quota-refresh-btn"
          disabled={busy || !status.connected}
          onClick={onRefresh}
        >
          {(zh ? "刷新配额" : "Refresh quota")}
        </button>
      </div>
    </div>
  )
}
