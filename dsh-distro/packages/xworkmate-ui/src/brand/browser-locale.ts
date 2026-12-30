export interface BrowserLocaleService {
  getSnapshot(): { active: string; locales: readonly { id: string }[] }
  setLocale(id: string): void
}

export interface LocaleForm {
  getSnapshot(): { value?: { preference?: string } }
  set(field: string, value: unknown): Promise<boolean>
}

const STORAGE_KEY = 'xworkmate-cloud.language'

/**
 * Keep DSH's locale service and its General settings control. On Cloud-Web,
 * scope their locale form to the browser, since the Host form is shared by
 * every tenant. Proxied workspace frames share the same browser origin.
 */
export function installBrowserLocale(form: LocaleForm, locale: BrowserLocaleService, win: Window): () => void {
  const originalGetSnapshot = form.getSnapshot
  const originalSet = form.set
  let preference: string | undefined
  let applyingPreference = false

  function supports(id: unknown): id is string {
    return locale.getSnapshot().locales.some((item) => item.id === id)
  }

  function readPreference(): string | undefined {
    try {
      const stored = win.localStorage.getItem(STORAGE_KEY)
      return supports(stored) ? stored : undefined
    } catch {
      // Browsers can disable local storage. The choice still applies in this page.
      return preference
    }
  }

  function applyPreference(): void {
    preference = readPreference()
    const supported = locale.getSnapshot().locales.map((item) => item.id)
    const languages = [...(win.navigator.languages ?? []), win.navigator.language]
    const browserLocale = languages
      .flatMap((tag) => [tag.toLowerCase(), tag.toLowerCase().split('-')[0]])
      .map((tag) => supported.find((id) => id.toLowerCase() === tag))
      .find((id) => id !== undefined)
    preference ??= browserLocale ?? 'en'
    if (locale.getSnapshot().active === preference) return
    applyingPreference = true
    try {
      locale.setLocale(preference)
    } finally {
      applyingPreference = false
    }
  }

  form.getSnapshot = function () {
    return { ...originalGetSnapshot.call(form), value: { preference } }
  }
  form.set = function (field, value) {
    if (field !== 'preference' || !supports(value)) return Promise.resolve(false)
    preference = value
    if (applyingPreference) return Promise.resolve(true)
    try {
      win.localStorage.setItem(STORAGE_KEY, value)
    } catch {
      // Retain the in-page choice when storage is blocked.
    }
    return Promise.resolve(true)
  }

  function onStorage(event: StorageEvent): void {
    if (event.key === STORAGE_KEY || event.key === null) applyPreference()
  }

  win.addEventListener('storage', onStorage)
  applyPreference()
  return () => {
    win.removeEventListener('storage', onStorage)
    form.getSnapshot = originalGetSnapshot
    form.set = originalSet
  }
}
