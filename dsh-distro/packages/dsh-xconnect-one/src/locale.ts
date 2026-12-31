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
