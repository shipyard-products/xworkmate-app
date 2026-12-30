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
  sync_failed: ['同步失败。', 'Sync failed.'],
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
  "sync_conflict": [
    "云端版本已更新，请先拉取最新版本。",
    "The cloud version changed. Pull the latest revision first."
  ],
  "account_service_unavailable": [
    "账号服务暂不可用。",
    "Account service unavailable."
  ],
  "empty_relay_content": [
    "请输入接力内容。",
    "Enter a relay message."
  ],
  "invalid_session_id": [
    "会话 ID 无效。",
    "Invalid session ID."
  ],
  "payload_too_large": [
    "请求内容过大。",
    "The request is too large."
  ],
  "no_session": [
    "请先打开一个会话再执行云端接力。",
    "Open a session before using Cloud Handoff."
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
