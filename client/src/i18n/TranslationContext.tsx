import { createContext, useContext, useEffect, useMemo, useState, ReactNode } from 'react'
import { useSettingsStore } from '../store/settingsStore'
import en from '@trek/shared/i18n/en'
import type { SupportedLanguageCode } from '@trek/shared'
import {
  SUPPORTED_LANGUAGES,
  getLocaleForLanguage,
  getIntlLanguage,
  isRtlLanguage,
  escapeHtml,
} from '@trek/shared'
import { sanitizeInlineHtml } from '@trek/shared/sanitize'
import type { TranslationStrings } from '@trek/shared/i18n'
import { importChunk } from '../utils/chunkReload'
import { resolveTemplate } from './resolveTemplate'

export { SUPPORTED_LANGUAGES }

const fallbackEn = () => Promise.resolve({ default: en })

// Primary locales are code-split into dedicated chunks; additional upstream
// locales fall back cleanly to English so the desktop managed-web package stays
// well within the 64 MiB unpacked budget.
const localeLoaders: Record<SupportedLanguageCode, () => Promise<{ default: TranslationStrings }>> = {
  en:      fallbackEn,
  de:      () => import('@trek/shared/i18n/de'),
  es:      () => import('@trek/shared/i18n/es'),
  et:      fallbackEn,
  fr:      () => import('@trek/shared/i18n/fr'),
  hu:      fallbackEn,
  it:      fallbackEn,
  tr:      fallbackEn,
  ru:      fallbackEn,
  zh:      () => import('@trek/shared/i18n/zh'),
  'zh-TW': () => import('@trek/shared/i18n/zh-TW'),
  nl:      fallbackEn,
  id:      fallbackEn,
  ar:      fallbackEn,
  az:      fallbackEn,
  he:      fallbackEn,
  br:      fallbackEn,
  cs:      fallbackEn,
  sk:      fallbackEn,
  pl:      fallbackEn,
  ja:      () => import('@trek/shared/i18n/ja'),
  ko:      () => import('@trek/shared/i18n/ko'),
  th:      fallbackEn,
  uk:      fallbackEn,
  gr:      fallbackEn,
  sv:      fallbackEn,
  vi:      fallbackEn,
  ca:      fallbackEn,
}

// Re-export pure helpers that live in shared so downstream consumers can import them
// through this module without changing their import path.
export { getLocaleForLanguage, getIntlLanguage, isRtlLanguage }

export { detectBrowserLanguage } from './detectBrowserLanguage'

interface TranslationContextValue {
  t: (key: string, params?: Record<string, string | number>) => string
  /**
   * HTML-aware variant of `t()`. Use ONLY when the translated template
   * legitimately contains markup (e.g. `'Turn <strong>{title}</strong> into a Journey'`).
   *
   * Defence in depth, two layers:
   *   1. Every interpolated param is HTML-escaped before substitution, so a
   *      user-controlled value like `<script>` cannot inject markup at all.
   *   2. The fully-substituted string is then passed through
   *      `sanitizeInlineHtml`, so even if a translator ships a malformed
   *      template the runtime output is still tag-restricted.
   *
   * Prefer the `<TransHtml>` component for the typical "translate + render"
   * pattern; reach for `tHtml()` directly only when you need the raw string
   * (e.g. constructing an `aria-label`).
   */
  tHtml: (key: string, params?: Record<string, string | number>) => string
  language: string
  locale: string
}

const TranslationContext = createContext<TranslationContextValue>({
  t: (k: string) => k,
  tHtml: (k: string) => k,
  language: 'en',
  locale: 'en-US',
})

interface TranslationProviderProps {
  children: ReactNode
}

export function TranslationProvider({ children }: TranslationProviderProps) {
  const language = useSettingsStore((s) => s.settings.language) || 'en'
  // The catalogue together with the language it belongs to: while another
  // language loads, or when its chunk fails, the strings on screen are still
  // the previous ones, and their plural forms follow that language's rule.
  const [catalogue, setCatalogue] = useState<{ language: string; strings: TranslationStrings }>({ language: 'en', strings: en })

  useEffect(() => {
    document.documentElement.lang = getIntlLanguage(language)
    document.documentElement.dir = isRtlLanguage(language) ? 'rtl' : 'ltr'
  }, [language])

  useEffect(() => {
    const loader = localeLoaders[language as SupportedLanguageCode]
    if (!loader) return

    let cancelled = false
    importChunk(loader).then(mod => {
      // The same table for the same language keeps the state, and with it t():
      // English arrives as the very table the provider started with.
      if (!cancelled) {
        setCatalogue(prev => (prev.language === language && prev.strings === mod.default ? prev : { language, strings: mod.default }))
      }
    }).catch(err => {
      // The locale chunk can be gone after a deploy. Keep the strings we have —
      // an untranslated UI beats an unhandled rejection and a blank screen.
      console.error('[i18n] locale chunk failed to load', err)
    })
    return () => { cancelled = true }
  }, [language])

  const value = useMemo((): TranslationContextValue => {
    const intlLanguage = getIntlLanguage(catalogue.language)
    const template = (key: string, params?: Record<string, string | number>): string =>
      resolveTemplate(catalogue.strings, intlLanguage, key, params)

    function t(key: string, params?: Record<string, string | number>): string {
      let val = template(key, params)
      if (params) {
        Object.entries(params).forEach(([k, v]) => {
          // Function replacement: a value carrying `$&` or `$1` (a trip named
          // "A$&B") would otherwise be expanded as a replacement pattern.
          val = val.replace(new RegExp(`\\{${k}\\}`, 'g'), () => String(v))
        })
      }
      return val
    }

    function tHtml(key: string, params?: Record<string, string | number>): string {
      let val = template(key, params)
      if (params) {
        Object.entries(params).forEach(([k, v]) => {
          // Escape BEFORE substitution so a user-controlled value with `<` or
          // `&` cannot break out of the surrounding template's markup.
          val = val.replace(new RegExp(`\\{${k}\\}`, 'g'), () => escapeHtml(String(v)))
        })
      }
      // Then re-sanitise the fully-built string: even if a translator ships a
      // template with stray `<script>` or `onclick`, the rendered output is
      // restricted to the inline tag allow-list.
      return sanitizeInlineHtml(val)
    }

    return { t, tHtml, language, locale: getLocaleForLanguage(language) }
  }, [catalogue, language])

  return <TranslationContext value={value}>{children}</TranslationContext>
}

export function useTranslation(): TranslationContextValue {
  return useContext(TranslationContext)
}
