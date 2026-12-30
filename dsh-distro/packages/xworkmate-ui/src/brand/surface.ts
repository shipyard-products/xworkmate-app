/**
 * Deterministic runtime surface detection to isolate Cloud-Web mobile UX
 * enhancements from Desktop shells (XWorkmate.app, loopback browsers, and
 * native WKWebView / Flutter hosts).
 */

export type XWorkmateSurface = 'cloud-web' | 'desktop'

export interface SurfaceDetectionEnv {
  readonly hostname?: string
  readonly protocol?: string
  readonly dataPlatform?: string | null
  readonly hasWebkitMessageHandlers?: boolean
  readonly hasNativeBridge?: boolean
}

const NATIVE_PLATFORMS: ReadonlySet<string> = new Set(['darwin', 'win32', 'linux'])

function isLoopbackHostname(rawHostname: string): boolean {
  const normalized = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!normalized) return true
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return true
  if (normalized === '127.0.0.1' || /^127\./.test(normalized)) return true
  if (normalized === '0.0.0.0') return true
  if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') return true
  return false
}

function readBrowserSurfaceEnv(): SurfaceDetectionEnv | undefined {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return undefined
  }
  const win = window as unknown as {
    location?: { hostname?: string; protocol?: string }
    webkit?: { messageHandlers?: unknown }
    xworkmateNative?: unknown
  }
  const root = document.documentElement
  const dataPlatform =
    root?.getAttribute?.('data-platform') ??
    root?.dataset?.platform ??
    document.body?.getAttribute?.('data-platform') ??
    null
  const handlers = win.webkit?.messageHandlers
  const hasWebkitMessageHandlers = Boolean(handlers && typeof handlers === 'object')
  const hasNativeBridge = win.xworkmateNative !== undefined && win.xworkmateNative !== null
  return {
    hostname: win.location?.hostname ?? '',
    protocol: win.location?.protocol ?? '',
    dataPlatform,
    hasWebkitMessageHandlers,
    hasNativeBridge,
  }
}

/**
 * Return `'cloud-web'` ONLY on a non-loopback `http:`/`https:` browser origin
 * without a native desktop `data-platform` (`darwin`/`win32`/`linux`) and
 * without a native WKWebView / Flutter bridge. Otherwise return `'desktop'`.
 */
export function detectXWorkmateSurface(env?: SurfaceDetectionEnv): XWorkmateSurface {
  const resolved = env ?? readBrowserSurfaceEnv()
  if (!resolved) return 'desktop'

  const protocol = (resolved.protocol ?? '').trim().toLowerCase()
  if (protocol && protocol !== 'http:' && protocol !== 'https:') {
    return 'desktop'
  }

  const platform = (resolved.dataPlatform ?? '').trim().toLowerCase()
  if (NATIVE_PLATFORMS.has(platform)) {
    return 'desktop'
  }

  if (resolved.hasWebkitMessageHandlers || resolved.hasNativeBridge) {
    return 'desktop'
  }

  if (isLoopbackHostname(resolved.hostname ?? '')) {
    return 'desktop'
  }

  return 'cloud-web'
}

/**
 * Apply `document.documentElement.dataset.xwSurface = 'cloud-web'` ONLY when
 * running on Cloud-Web. Ensures Desktop leaves the attribute unset.
 */
export function applyXWorkmateSurfaceAttribute(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  env?: SurfaceDetectionEnv,
): XWorkmateSurface {
  const surface = detectXWorkmateSurface(env)
  if (!doc?.documentElement) return surface
  if (surface === 'cloud-web') {
    doc.documentElement.dataset.xwSurface = 'cloud-web'
  } else if (doc.documentElement.dataset.xwSurface === 'cloud-web') {
    delete doc.documentElement.dataset.xwSurface
  }
  return surface
}

/**
 * Ensure `<meta name="viewport">` contains `viewport-fit=cover` when running
 * on Cloud-Web. Returns a restore callback for clean effect teardown.
 */
export function ensureCloudWebViewportFitCover(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): () => void {
  if (!doc?.head || typeof doc.querySelector !== 'function') {
    return () => {}
  }

  const existing = doc.querySelector('meta[name="viewport"]') as HTMLMetaElement | null
  if (existing) {
    const previousContent = existing.getAttribute('content') ?? ''
    if (/\bviewport-fit\s*=\s*cover\b/i.test(previousContent)) {
      return () => {}
    }
    const nextContent = /\bviewport-fit\s*=/i.test(previousContent)
      ? previousContent.replace(/\bviewport-fit\s*=\s*[^,\s]+/i, 'viewport-fit=cover')
      : previousContent.trim().length > 0
        ? `${previousContent.trim()}, viewport-fit=cover`
        : 'width=device-width, initial-scale=1, viewport-fit=cover'
    existing.setAttribute('content', nextContent)
    return () => {
      if (existing.isConnected !== false) {
        existing.setAttribute('content', previousContent)
      }
    }
  }

  const meta = doc.createElement('meta')
  meta.setAttribute('name', 'viewport')
  meta.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover')
  doc.head.appendChild(meta)
  return () => {
    meta.remove()
  }
}

function rewriteCloudWebTitle(rawTitle: string): string {
  if (!/DeepSeek Harness/i.test(rawTitle)) return rawTitle
  return rawTitle.replace(/DeepSeek Harness/gi, 'XWorkmate')
}

/**
 * Keep `document.title` branded to `XWorkmate` on Cloud-Web even when upstream
 * client modules or workspace hall scripts overwrite it with "DeepSeek Harness".
 * Returns a cleanup callback restoring the original title when disposed.
 */
export function installCloudWebTitleBrandGuard(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): () => void {
  if (!doc) return () => {}

  const originalTitle = doc.title ?? ''
  const syncTitle = (): void => {
    const current = doc.title ?? ''
    const next = rewriteCloudWebTitle(current)
    if (next !== current) {
      doc.title = next
    }
  }

  syncTitle()

  if (typeof MutationObserver !== 'function' || !doc.head) {
    return () => {
      if (originalTitle && doc.title !== originalTitle) {
        doc.title = originalTitle
      }
    }
  }

  const observer = new MutationObserver(syncTitle)
  observer.observe(doc.head, { childList: true, subtree: true, characterData: true })
  return () => {
    observer.disconnect()
    if (originalTitle && doc.title !== originalTitle) {
      doc.title = originalTitle
    }
  }
}
