import { useSyncExternalStore } from 'react'

interface HostLocale {
  getLocale(): { active: string }
  subscribe(listener: () => void): () => void
}

let locale: HostLocale | undefined

export function bindLocale(ctx: unknown) {
  locale = (ctx as { locale?: HostLocale }).locale
}

export function isChinese() {
  return /^zh(?:-|$)/i.test(locale?.getLocale().active ?? 'zh')
}

function subscribe(listener: () => void) {
  return locale?.subscribe(listener) ?? (() => {})
}

export function useChinese() {
  return useSyncExternalStore(subscribe, isChinese, isChinese)
}

const errors: Record<string, readonly [string, string]> = {
  "bridge_unauthorized": [
    "请先登录。",
    "Sign in first."
  ],
  "bridge_forbidden": [
    "没有访问权限。",
    "Access denied."
  ],
  "bridge_disconnected": [
    "桥接服务未连接。",
    "The bridge is disconnected."
  ],
  "bridge_sync_timeout": [
    "同步超时。",
    "Sync timed out."
  ],
  "bridge_sync_network_error": [
    "无法连接同步服务。",
    "Cannot reach the sync service."
  ],
  "feature_disabled": [
    "此功能已停用。",
    "This feature is disabled."
  ],
  "vault_user_kv_disabled": [
    "个人 Vault KV 已停用。",
    "Personal Vault KV is disabled."
  ],
  "confirmation_required": [
    "请先确认变更范围。",
    "Confirm the changes first."
  ],
  "reconcile_disabled": [
    "当前环境未开启对齐。",
    "Reconciliation is disabled."
  ],
  "reconcile_timeout": [
    "对齐操作超时。",
    "Reconciliation timed out."
  ],
  "empty_secret_value": [
    "请输入密钥值。",
    "Enter a secret value."
  ],
  "payload_too_large": [
    "请求内容过大。",
    "The request is too large."
  ],
  "Forbidden": [
    "没有访问权限。",
    "Access denied."
  ],
  "Method Not Allowed": [
    "不支持该请求方法。",
    "Unsupported request method."
  ],
  "Failed to fetch": [
    "连接失败，请检查网络。",
    "Connection failed. Check your network."
  ]
}

export function errorText(code: string, zh: boolean): string {
  return Object.hasOwn(errors, code) ? errors[code]![zh ? 0 : 1] : code
}

export function isKnownError(code: string) {
  return Object.hasOwn(errors, code)
}
