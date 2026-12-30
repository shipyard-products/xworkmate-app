import { expect, it, vi } from 'vitest'
import { installBrowserLocale } from '../src/brand/browser-locale.js'

function browser(storage = new Map<string, string>()) {
  return Object.assign(new EventTarget(), {
    navigator: { language: 'zh-CN', languages: ['zh-CN'] },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  }) as unknown as Window
}

function mount(window: Window) {
  const writeHost = vi.fn(async () => true)
  const form = {
    set: writeHost,
    getSnapshot: () => ({ value: { preference: 'en' } }),
  }
  let active = 'en'
  const locale = {
    getSnapshot: () => ({ active, locales: [{ id: 'en' }, { id: 'zh' }] }),
    setLocale(id: string) {
      active = id
      void form.set('preference', id)
    },
  }
  return { dispose: installBrowserLocale(form, locale, window), locale, form, writeHost }
}

it('keeps a choice across reload and workspace frames without writing to the shared Host', () => {
  const storage = new Map<string, string>()
  const main = mount(browser(storage))
  const childWindow = browser(storage)
  const child = mount(childWindow)
  const otherTenant = mount(browser())

  expect(main.locale.getSnapshot().active).toBe('zh')
  main.locale.setLocale('en')
  childWindow.dispatchEvent(Object.assign(new Event('storage'), { key: 'xworkmate-cloud.language' }))
  expect(child.locale.getSnapshot().active).toBe('en')
  expect(otherTenant.locale.getSnapshot().active).toBe('zh')
  main.dispose()

  const reloaded = mount(browser(storage))
  expect(reloaded.locale.getSnapshot().active).toBe('en')
  expect(child.writeHost).not.toHaveBeenCalled()
  expect(main.writeHost).not.toHaveBeenCalled()
  expect(reloaded.writeHost).not.toHaveBeenCalled()
  child.dispose()
  otherTenant.dispose()
  reloaded.dispose()
})
