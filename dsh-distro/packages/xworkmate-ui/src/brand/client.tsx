/**
 * Browser half of @ai-workspace-lab/xworkmate-ui.
 * Registers XWorkmate brand mark & wordmark into DSH sidebar/hero slots,
 * applies reactive 3-family Theme Style Template tokens onto ctx.theme,
 * mounts XWorkmate's 8 visual Theme Style Templates right below
 * Settings -> General -> Appearance (`order: 10.5`), and registers the About page.
 */
import { createElement, useSyncExternalStore, type ReactElement } from 'react'
import { type BrandThemeTokenPair } from './brand-tokens.js'
import { XWorkmateBrandMark, XWorkmateBrandName } from './brand-mark.js'
import { ABOUT_PAGE_CSS, AboutSectionIcon, AboutSettingsPage } from './about-page.js'
import {
  CURATED_THEME_STYLE_TEMPLATES,
  buildThemeStyleCssText,
  buildThemeStyleOverrides,
  createXWorkmateThemeStyleRegistry,
  detectHostPlatform,
  readCustomThemeStyleTemplates,
  readActiveThemeStyleId,
  type ThemeStyleRegistry,
} from './theme-templates.js'
import { ThemeStyleCatalogSection } from './theme-studio-view.js'
import { APPEARANCE_THEMES_CSS } from './theme-studio-styles.js'
import { installBrowserLocale, type BrowserLocaleService, type LocaleForm } from './browser-locale.js'
import { CLOUD_WEB_MOBILE_CSS } from './mobile-surface-styles.js'
import {
  applyXWorkmateSurfaceAttribute,
  detectXWorkmateSurface,
  ensureCloudWebViewportFitCover,
  installCloudWebTitleBrandGuard,
} from './surface.js'

export * from './index.js'

interface SlotRegistryLike {
  inject(slotName: string, factory: () => () => void): () => void
  register(options: { name: string } & Record<string, unknown>, component: (props: any) => ReactElement): () => void
}

interface ThemeServiceLike {
  overrideTokens(source: string, tokens: Record<string, BrandThemeTokenPair>): () => void
}

export interface BrandClientContext {
  slots: SlotRegistryLike
  theme?: ThemeServiceLike
  locale?: BrowserLocaleService & { subscribe(listener: () => void): () => void }
  configForms?: { get(id: string): LocaleForm }
  provide?(name: string, value: unknown): () => void
  effect(fn: () => (() => void) | void, label?: string): void
}

function useActiveLocale(locale?: BrandClientContext['locale']): 'zh' | 'en' {
  const active = useSyncExternalStore(
    (listener) => locale?.subscribe(listener) ?? (() => {}),
    () => locale?.getSnapshot().active ?? 'zh',
    () => locale?.getSnapshot().active ?? 'zh',
  )
  return active.startsWith('zh') ? 'zh' : 'en'
}

function SidebarLanguageButton({
  locale,
  wide,
}: {
  locale: NonNullable<BrandClientContext['locale']>
  wide: boolean
}): ReactElement {
  const language = useActiveLocale(locale)
  if (!wide) {
    const switchTo = language === 'zh' ? 'en' : 'zh'
    const label = language === 'zh' ? '当前语言：中文（点击切换为 English）' : 'Language: English (click to switch to 中文)'
    return (
      <button
        type="button"
        className="xw-sidebar-language-compact"
        data-xw-sidebar-language
        data-compact
        data-lang={language}
        title={label}
        aria-label={label}
        onClick={() => locale.setLocale(switchTo)}
      >
        {language === 'zh' ? '中' : 'EN'}
      </button>
    )
  }
  return (
    <div
      className="xw-sidebar-language"
      data-xw-sidebar-language
      role="group"
      aria-label={language === 'zh' ? '界面语言' : 'Interface language'}
    >
      <button
        type="button"
        className={`xw-sidebar-language-opt${language === 'zh' ? ' is-active' : ''}`}
        data-xw-lang-opt="zh"
        aria-pressed={language === 'zh'}
        onClick={() => { if (language !== 'zh') locale.setLocale('zh') }}
      >
        中文
      </button>
      <button
        type="button"
        className={`xw-sidebar-language-opt${language === 'en' ? ' is-active' : ''}`}
        data-xw-lang-opt="en"
        aria-pressed={language === 'en'}
        onClick={() => { if (language !== 'en') locale.setLocale('en') }}
      >
        EN
      </button>
    </div>
  )
}

function ConnectedAppearanceThemes({
  locale,
  registry,
}: {
  readonly locale?: BrandClientContext['locale']
  readonly registry: ThemeStyleRegistry
}): ReactElement {
  const activeLocale = useActiveLocale(locale)
  return createElement(ThemeStyleCatalogSection, {
    embedded: true,
    locale: activeLocale,
    registry,
  })
}

function HeroIdentity({
  locale,
  size,
  className,
}: {
  locale?: BrandClientContext['locale']
  size: number
  className?: string
}): ReactElement {
  const activeLocale = useActiveLocale(locale)
  return (
    <span className="xw-hero-identity">
      <XWorkmateBrandMark size={size} className={className} />
      <span>{activeLocale === 'zh' ? 'XWorkmate 智能协作空间' : 'What shall we build with XWorkmate?'}</span>
    </span>
  )
}

/** Required Cordis services for browser brand registration. */
export const inject = ['slots', 'locale', 'theme']

/**
 * Mount XWorkmate brand slots, 3-family theme templates, and Appearance theme catalog into DSH client.
 */
export function apply(ctx: BrandClientContext): void {
  const initialStyleId = readActiveThemeStyleId()
  const themeStyleRegistry = createXWorkmateThemeStyleRegistry(
    CURATED_THEME_STYLE_TEMPLATES,
    initialStyleId,
    detectHostPlatform(),
    readCustomThemeStyleTemplates(),
  )
  if (typeof ctx.provide === 'function') {
    ctx.provide('xworkmateThemes', themeStyleRegistry)
  }

  if (typeof document !== 'undefined') {
    ctx.effect(() => {
      const styleEl = document.createElement('style')
      styleEl.dataset.plugin = '@ai-workspace-lab/xworkmate-ui-about'
      styleEl.textContent = ABOUT_PAGE_CSS
      document.head.appendChild(styleEl)
      return () => {
        styleEl.remove()
      }
    }, 'xworkmate-ui: about stylesheet')

    ctx.effect(() => {
      const surface = applyXWorkmateSurfaceAttribute(document)
      if (surface !== 'cloud-web') {
        return undefined
      }
      const restoreLocale = ctx.locale && ctx.configForms
        ? installBrowserLocale(ctx.configForms.get('locale'), ctx.locale, window)
        : undefined
      const restoreViewport = ensureCloudWebViewportFitCover(document)
      const restoreTitleGuard = installCloudWebTitleBrandGuard(document)
      const mobileStyleEl = document.createElement('style')
      mobileStyleEl.dataset.plugin = '@ai-workspace-lab/xworkmate-ui-cloud-mobile'
      mobileStyleEl.textContent = CLOUD_WEB_MOBILE_CSS + `
        .xw-sidebar-language {
          display: inline-flex;
          align-items: center;
          gap: 2px;
          flex: none;
          padding: 2px;
          border-radius: 8px;
          background: var(--dsw-alias-bg-layer-2, rgba(15, 23, 42, 0.06));
          border: 1px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.1));
        }
        .xw-sidebar-language-opt {
          min-width: 34px;
          min-height: 26px;
          padding: 0 7px;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--dsw-alias-label-secondary, #667085);
          font: inherit;
          font-size: 11px;
          font-weight: 500;
          line-height: 1;
          cursor: pointer;
          transition: background-color 120ms ease, color 120ms ease;
        }
        .xw-sidebar-language-opt:hover {
          color: var(--dsw-alias-label-primary, inherit);
        }
        .xw-sidebar-language-opt.is-active {
          background: var(--dsw-alias-bg-base, #fff);
          color: var(--dsw-alias-label-primary, #101828);
          font-weight: 600;
          box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
        }
        .xw-sidebar-language-compact {
          min-width: 32px;
          min-height: 32px;
          flex: none;
          padding: 0 4px;
          border: 1px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.1));
          border-radius: 7px;
          background: var(--dsw-alias-bg-layer-2, rgba(15, 23, 42, 0.06));
          color: var(--dsw-alias-label-primary, inherit);
          font: inherit;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
        }
        :has(> .xw-sidebar-language-compact[data-compact]) {
          flex-direction: column;
          align-items: center;
        }
        .xw-sidebar-language-compact:hover {
          background: var(--dsw-alias-interactive-bg-hover, transparent);
        }
        .xw-sidebar-language-opt:focus-visible,
        .xw-sidebar-language-compact:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, currentColor);
          outline-offset: -2px;
        }
        .xw-lang-seg {
          display: inline-flex;
          align-items: center;
          gap: 2px;
          padding: 2px;
          border-radius: 8px;
          background: var(--dsw-alias-bg-layer-2, rgba(15, 23, 42, 0.06));
          border: 1px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.1));
        }
        .xw-lang-seg-opt {
          min-width: 32px;
          min-height: 24px;
          padding: 0 7px;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--dsw-alias-label-secondary, #667085);
          font: inherit;
          font-size: 11px;
          font-weight: 500;
          line-height: 1;
          cursor: pointer;
        }
        .xw-lang-seg-opt.is-active {
          background: var(--dsw-alias-bg-base, #fff);
          color: var(--dsw-alias-label-primary, #101828);
          font-weight: 600;
          box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
        }
        @media (max-width: 768px) {
          .xw-sidebar-language-opt,
          .xw-lang-seg-opt {
            min-width: 40px;
            min-height: 36px;
            font-size: 12px;
          }
          .xw-sidebar-language-compact {
            min-width: 40px;
            min-height: 40px;
          }
        }
      `
      document.head.appendChild(mobileStyleEl)
      const syncHtmlLang = (): void => {
        if (!ctx.locale || typeof document === 'undefined') return
        const active = ctx.locale.getSnapshot().active
        document.documentElement.lang = active.startsWith('zh') ? 'zh-CN' : 'en'
      }
      syncHtmlLang()
      const unsubHtmlLang = ctx.locale?.subscribe(syncHtmlLang)
      return () => {
        unsubHtmlLang?.()
        mobileStyleEl.remove()
        restoreLocale?.()
        restoreTitleGuard()
        restoreViewport()
        if (document.documentElement?.dataset.xwSurface === 'cloud-web') {
          delete document.documentElement.dataset.xwSurface
        }
      }
    }, 'xworkmate-ui: cloud-web mobile surface')
  }

  ctx.effect(() => {
    let styleEl: HTMLStyleElement | null = null
    let disposeThemeTokens: (() => void) | undefined

    const syncThemePresentation = (): void => {
      const { selected, effective } = themeStyleRegistry.getEffectiveStyle()
      if (typeof document !== 'undefined') {
        if (!styleEl) {
          styleEl = document.createElement('style')
          styleEl.dataset.plugin = '@ai-workspace-lab/xworkmate-ui-brand'
          document.head.appendChild(styleEl)
        }
        styleEl.textContent = `${buildThemeStyleCssText(effective)}\n${APPEARANCE_THEMES_CSS}`
        document.documentElement.dataset.xwThemeStyle = effective.id
        document.documentElement.dataset.xwThemePreference = selected.id
      }

      if (disposeThemeTokens) {
        disposeThemeTokens()
        disposeThemeTokens = undefined
      }
      try {
        disposeThemeTokens = ctx.theme?.overrideTokens(
          '@ai-workspace-lab/xworkmate-ui-brand',
          buildThemeStyleOverrides(effective),
        )
      } catch {
        console.debug('XWorkmate theme overrides were rejected')
      }
    }

    syncThemePresentation()
    const unsubscribe = themeStyleRegistry.subscribe(syncThemePresentation)
    return () => {
      unsubscribe()
      disposeThemeTokens?.()
      styleEl?.remove()
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset.xwThemeStyle
        delete document.documentElement.dataset.xwThemePreference
      }
    }
  }, 'xworkmate-ui-brand: theme template presentation')

  const locale = ctx.locale
  if (locale && detectXWorkmateSurface() === 'cloud-web') {
    ctx.slots.inject('sidebar.footer.action', () =>
      ctx.slots.register(
        { name: 'sidebar.footer.action', id: 'xworkmate-language', order: 10 },
        ({ wide }: { wide: boolean }) => <SidebarLanguageButton locale={locale} wide={wide} />,
      ),
    )
  }

  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark' }, ({ size }: { size?: number }) => (
      <XWorkmateBrandMark size={size ?? 20} />
    )),
  )

  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name' }, () => <XWorkmateBrandName />),
  )

  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' }, ({ size, className }: { size?: number; className?: string }) => (
      <HeroIdentity locale={ctx.locale} size={size ?? 34} className={className} />
    )),
  )

  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'about',
        order: 999,
        label: () => ((ctx.locale?.getSnapshot().active ?? 'zh').startsWith('zh') ? '关于' : 'About'),
      },
      () => <ConnectedAboutSettingsPage locale={ctx.locale} />,
    ),
  )

  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register(
      { name: 'settings.section.icon', id: 'about' },
      ({ size }: { size?: number }) => <AboutSectionIcon size={size ?? 16} />,
    ),
  )

  // Mount XWorkmate 8-card visual theme gallery directly below upstream Appearance (`order: 10`)
  // and before Font Settings (`order: 11`) without shadowing upstream's Light/Dark/System selector.
  ctx.slots.inject('settings.general.item', () =>
    ctx.slots.register(
      { name: 'settings.general.item', id: 'xworkmate-appearance-themes', order: 10.5 },
      () => createElement(ConnectedAppearanceThemes, { locale: ctx.locale, registry: themeStyleRegistry }),
    ),
  )
}

function ConnectedAboutSettingsPage({
  locale,
}: {
  locale?: BrandClientContext['locale']
}): ReactElement {
  const active = useSyncExternalStore(
    (listener) => locale?.subscribe(listener) ?? (() => {}),
    () => locale?.getSnapshot().active ?? 'zh',
    () => locale?.getSnapshot().active ?? 'zh',
  )
  return <AboutSettingsPage locale={active.startsWith('zh') ? 'zh' : 'en'} />
}
