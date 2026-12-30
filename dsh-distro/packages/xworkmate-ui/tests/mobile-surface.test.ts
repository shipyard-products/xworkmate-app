import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  CLOUD_WEB_MOBILE_CSS,
  applyXWorkmateSurfaceAttribute,
  detectXWorkmateSurface,
  ensureCloudWebViewportFitCover,
  installCloudWebTitleBrandGuard,
} from '../src/index.js'
import { apply as applyBrand } from '../src/brand/client.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Cloud-Web surface isolation & mobile CSS', () => {
  it('returns cloud-web ONLY for non-loopback http/https origins without native desktop flags', () => {
    expect(
      detectXWorkmateSurface({
        hostname: 'xworkmate-cloud.svc.plus',
        protocol: 'https:',
        dataPlatform: null,
        hasWebkitMessageHandlers: false,
        hasNativeBridge: false,
      }),
    ).toBe('cloud-web')

    expect(
      detectXWorkmateSurface({
        hostname: 'workspace.example.org',
        protocol: 'http:',
        dataPlatform: '',
      }),
    ).toBe('cloud-web')
  })

  it.each([
    ['localhost', { hostname: 'localhost', protocol: 'http:' }],
    ['subdomain localhost', { hostname: 'app.localhost', protocol: 'http:' }],
    ['127.0.0.1', { hostname: '127.0.0.1', protocol: 'http:' }],
    ['127.1.2.3', { hostname: '127.1.2.3', protocol: 'http:' }],
    ['0.0.0.0', { hostname: '0.0.0.0', protocol: 'http:' }],
    ['[::1]', { hostname: '[::1]', protocol: 'http:' }],
    ['::1', { hostname: '::1', protocol: 'https:' }],
    ['empty host', { hostname: '', protocol: 'https:' }],
    ['file protocol', { hostname: 'xworkmate-cloud.svc.plus', protocol: 'file:' }],
    ['darwin data-platform', { hostname: 'xworkmate-cloud.svc.plus', protocol: 'https:', dataPlatform: 'darwin' }],
    ['win32 data-platform', { hostname: 'xworkmate-cloud.svc.plus', protocol: 'https:', dataPlatform: 'win32' }],
    ['linux data-platform', { hostname: 'xworkmate-cloud.svc.plus', protocol: 'https:', dataPlatform: 'linux' }],
    ['WKWebView bridge', { hostname: 'xworkmate-cloud.svc.plus', protocol: 'https:', hasWebkitMessageHandlers: true }],
    ['Flutter native bridge', { hostname: 'xworkmate-cloud.svc.plus', protocol: 'https:', hasNativeBridge: true }],
  ])('returns desktop for %s', (_label, env) => {
    expect(detectXWorkmateSurface(env)).toBe('desktop')
  })

  it('sets dataset.xwSurface only on cloud-web and clears stale value on desktop', () => {
    const fakeDoc = {
      documentElement: { dataset: {} as Record<string, string | undefined> },
    } as unknown as Document

    expect(
      applyXWorkmateSurfaceAttribute(fakeDoc, { hostname: 'xworkmate-cloud.svc.plus', protocol: 'https:' }),
    ).toBe('cloud-web')
    expect(fakeDoc.documentElement.dataset.xwSurface).toBe('cloud-web')

    expect(
      applyXWorkmateSurfaceAttribute(fakeDoc, { hostname: '127.0.0.1', protocol: 'http:' }),
    ).toBe('desktop')
    expect(fakeDoc.documentElement.dataset.xwSurface).toBeUndefined()
  })

  it('adds viewport-fit=cover idempotently and restores original content on dispose', () => {
    let content = 'width=device-width, initial-scale=1'
    const meta = {
      isConnected: true,
      getAttribute: (name: string) => (name === 'content' ? content : null),
      setAttribute: (name: string, val: string) => {
        if (name === 'content') content = val
      },
      remove: vi.fn(),
    }
    const fakeDoc = {
      head: { appendChild: vi.fn() },
      querySelector: (selector: string) => (selector === 'meta[name="viewport"]' ? meta : null),
      createElement: vi.fn(),
    } as unknown as Document

    const restore = ensureCloudWebViewportFitCover(fakeDoc)
    expect(content).toBe('width=device-width, initial-scale=1, viewport-fit=cover')

    const noopRestore = ensureCloudWebViewportFitCover(fakeDoc)
    expect(content).toBe('width=device-width, initial-scale=1, viewport-fit=cover')
    noopRestore()
    expect(content).toBe('width=device-width, initial-scale=1, viewport-fit=cover')

    restore()
    expect(content).toBe('width=device-width, initial-scale=1')
  })

  it('creates viewport meta when missing and removes it on dispose', () => {
    const attrs = new Map<string, string>()
    const createdMeta = {
      setAttribute: (name: string, val: string) => { attrs.set(name, val) },
      getAttribute: (name: string) => attrs.get(name) ?? null,
      remove: vi.fn(),
    }
    const appendChild = vi.fn()
    const fakeDoc = {
      head: { appendChild },
      querySelector: () => null,
      createElement: () => createdMeta,
    } as unknown as Document

    const restore = ensureCloudWebViewportFitCover(fakeDoc)
    expect(appendChild).toHaveBeenCalledWith(createdMeta)
    expect(attrs.get('name')).toBe('viewport')
    expect(attrs.get('content')).toContain('viewport-fit=cover')

    restore()
    expect(createdMeta.remove).toHaveBeenCalledTimes(1)
  })

  it('rewrites DeepSeek Harness in document.title to XWorkmate on cloud-web and restores on dispose', () => {
    let observerCallback: (() => void) | null = null
    const disconnect = vi.fn()
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(cb: () => void) {
          observerCallback = cb
        }
        observe() {}
        disconnect = disconnect
      },
    )
    const fakeDoc = {
      title: '多云巡检 — DeepSeek Harness',
      head: {},
    } as unknown as Document

    const restore = installCloudWebTitleBrandGuard(fakeDoc)
    expect(fakeDoc.title).toBe('多云巡检 — XWorkmate')

    fakeDoc.title = 'DeepSeek Harness'
    observerCallback?.()
    expect(fakeDoc.title).toBe('XWorkmate')

    restore()
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(fakeDoc.title).toBe('多云巡检 — DeepSeek Harness')
  })

  it('scopes every selector in CLOUD_WEB_MOBILE_CSS under html[data-xw-surface="cloud-web"]', () => {
    expect(CLOUD_WEB_MOBILE_CSS).toContain('@media (max-width: 768px)')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('@media (pointer: coarse)')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('100dvh')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('safe-area-inset-bottom')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('min(85vw, 320px)')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('calc(100vw - 24px)')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('max(16px, 1rem)')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('flex: 0 0 auto;')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('height: 40px;')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('[data-sidebar-drawer][data-sidebar-collapsed] [class*="_leadingSeat"]')
    expect(CLOUD_WEB_MOBILE_CSS).toContain('.xw-inspiration-header-right')

    const stripped = CLOUD_WEB_MOBILE_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
    // Every selector block inside @media must contain html[data-xw-surface="cloud-web"],
    // and no rules may exist outside an @media block.
    const unscoped: string[] = []
    let depth = 0
    let inMedia = false
    let buffer = ''
    for (let i = 0; i < stripped.length; i += 1) {
      const ch = stripped[i]
      if (ch === '{') {
        const header = buffer.trim()
        buffer = ''
        if (depth === 0) {
          if (!/^@media\s*\(/.test(header)) {
            unscoped.push(`OUTSIDE_MEDIA:${header}`)
          } else {
            inMedia = true
          }
        } else if (depth === 1 && inMedia) {
          const parts = header
            .split(/,(?![^(]*\))/)
            .map((p) => p.trim())
            .filter(Boolean)
          for (const part of parts) {
            if (!part.includes('html[data-xw-surface="cloud-web"]')) {
              unscoped.push(part)
            }
          }
        }
        depth += 1
      } else if (ch === '}') {
        buffer = ''
        depth = Math.max(0, depth - 1)
        if (depth === 0) inMedia = false
      } else {
        buffer += ch
      }
    }
    expect(depth).toBe(0)
    expect(unscoped).toEqual([])
  })

  it('injects mobile stylesheet and surface attribute in brand apply() only on cloud-web', () => {
    const createMockEnv = (hostname: string, protocol: string) => {
      const appended: Array<{ dataset: Record<string, string>; textContent: string; remove: ReturnType<typeof vi.fn> }> = []
      const dataset: Record<string, string | undefined> = {}
      const viewportAttrs = new Map<string, string>([['content', 'width=device-width, initial-scale=1']])
      const viewportMeta = {
        isConnected: true,
        getAttribute: (k: string) => viewportAttrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => { viewportAttrs.set(k, v) },
        remove: vi.fn(),
      }
      const cleanups: Array<() => void> = []
      vi.stubGlobal('window', { location: { hostname, protocol } })
      vi.stubGlobal('document', {
        documentElement: {
          dataset,
          getAttribute: () => null,
        },
        body: { getAttribute: () => null },
        head: { appendChild: (el: (typeof appended)[number]) => { appended.push(el) } },
        querySelector: (s: string) => (s === 'meta[name="viewport"]' ? viewportMeta : null),
        createElement: () => ({ dataset: {}, textContent: '', remove: vi.fn() }),
      })
      applyBrand({
        slots: { inject: () => () => undefined, register: () => () => undefined },
        effect: (mount) => {
          const cleanup = mount()
          if (typeof cleanup === 'function') cleanups.push(cleanup)
        },
      })
      return { appended, dataset, viewportAttrs, cleanups }
    }

    const desktop = createMockEnv('127.0.0.1', 'http:')
    expect(desktop.dataset.xwSurface).toBeUndefined()
    expect(desktop.appended.some((el) => el.dataset.plugin === '@ai-workspace-lab/xworkmate-ui-cloud-mobile')).toBe(false)
    expect(desktop.viewportAttrs.get('content')).toBe('width=device-width, initial-scale=1')

    vi.unstubAllGlobals()

    const cloudWeb = createMockEnv('xworkmate-cloud.svc.plus', 'https:')
    expect(cloudWeb.dataset.xwSurface).toBe('cloud-web')
    expect(cloudWeb.appended.some((el) => el.dataset.plugin === '@ai-workspace-lab/xworkmate-ui-cloud-mobile')).toBe(true)
    expect(cloudWeb.viewportAttrs.get('content')).toContain('viewport-fit=cover')

    for (const fn of cloudWeb.cleanups) fn()
    expect(cloudWeb.dataset.xwSurface).toBeUndefined()
    expect(cloudWeb.viewportAttrs.get('content')).toBe('width=device-width, initial-scale=1')
  })
})
