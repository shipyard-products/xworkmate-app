import { type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { installBrowserLocale } from '../src/brand/browser-locale.js'
import { apply as applyBrand } from '../src/brand/client.js'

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

it('renders an intuitive segmented 中文 | EN toggle in cloud-web sidebar footer', () => {
  let active = 'zh'
  const listeners = new Set<() => void>()
  const setLocale = vi.fn((next: string) => {
    active = next
    for (const fn of listeners) fn()
  })
  const registered: Array<{ options: Record<string, unknown>; component: (props: Record<string, unknown>) => ReactElement }> = []

  const docElement = { dataset: {} as Record<string, string | undefined>, getAttribute: () => null, lang: '' }
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { hostname: 'xworkmate-cloud.svc.plus', protocol: 'https:' },
  }))
  vi.stubGlobal('document', {
    documentElement: docElement,
    body: { getAttribute: () => null },
    head: { appendChild: () => {} },
    querySelector: () => null,
    createElement: () => ({ dataset: {}, textContent: '', setAttribute: () => {}, getAttribute: () => null, remove: () => {} }),
  })
  try {
    applyBrand({
      slots: {
        inject: (_name, factory) => factory(),
        register: (options, component) => {
          registered.push({ options, component })
          return () => {}
        },
      },
      locale: {
        getSnapshot: () => ({ active, locales: [{ id: 'zh' }, { id: 'en' }] }),
        setLocale,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      effect: (fn) => { fn() },
    })

    expect(docElement.lang).toBe('zh-CN')
    const langSlot = registered.find((item) => item.options.name === 'sidebar.footer.action' && item.options.id === 'xworkmate-language')
    expect(langSlot).toBeDefined()

    const zhEl = langSlot!.component({ wide: true })
    const zhHtml = renderToStaticMarkup(zhEl)
    expect(zhHtml).toContain('role="group"')
    expect(zhHtml).toContain('data-xw-lang-opt="zh"')
    expect(zhHtml).toContain('data-xw-lang-opt="en"')
    expect(zhHtml).toMatch(/data-xw-lang-opt="zh"[^>]*aria-pressed="true"/)
    expect(zhHtml).toMatch(/data-xw-lang-opt="en"[^>]*aria-pressed="false"/)

    const compactZhHtml = renderToStaticMarkup(langSlot!.component({ wide: false }))
    expect(compactZhHtml).toContain('data-compact')
    expect(compactZhHtml).toContain('data-lang="zh"')
    expect(compactZhHtml).toContain('>中</button>')

    setLocale('en')
    expect(docElement.lang).toBe('en')
    const enHtml = renderToStaticMarkup(langSlot!.component({ wide: true }))
    expect(enHtml).toMatch(/data-xw-lang-opt="zh"[^>]*aria-pressed="false"/)
    expect(enHtml).toMatch(/data-xw-lang-opt="en"[^>]*aria-pressed="true"/)

    const compactEnHtml = renderToStaticMarkup(langSlot!.component({ wide: false }))
    expect(compactEnHtml).toContain('data-lang="en"')
    expect(compactEnHtml).toContain('>EN</button>')
  } finally {
    vi.unstubAllGlobals()
  }
})
