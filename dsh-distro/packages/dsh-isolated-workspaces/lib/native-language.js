// The tray has an app locale. Node-only dialogs and CLI tools use the system
// locale instead. Never cache the choice: the desktop can relabel in place.
export function nativeLanguage(locale) {
  try {
    const id = locale || Intl.DateTimeFormat().resolvedOptions().locale
    return /^en(?:[-_]|$)/i.test(id) ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
}

export function nativeText(zh, en, locale) {
  return nativeLanguage(locale) === 'en' ? en : zh
}
