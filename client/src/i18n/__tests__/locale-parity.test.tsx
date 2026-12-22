import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nProvider, useI18n, SUPPORTED_LOCALES } from '@/i18n'
import en from '@/i18n/locales/en.json'
import ar from '@/i18n/locales/ar.json'
import zhCN from '@/i18n/locales/zh-CN.json'
import fr from '@/i18n/locales/fr.json'
import es from '@/i18n/locales/es.json'
import ptBR from '@/i18n/locales/pt-BR.json'

afterEach(() => {
  cleanup()
  document.documentElement.dir = 'ltr'
  document.documentElement.lang = 'en'
  window.localStorage.clear()
})

function flatten(obj: Record<string, unknown>, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, v] of Object.entries(obj)) {
    const np = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v as Record<string, unknown>, np, out)
    else out[np] = v
  }
  return out
}

const LOCALE_MAPS: Record<string, Record<string, unknown>> = {
  en: flatten(en as Record<string, unknown>),
  ar: flatten(ar as Record<string, unknown>),
  'zh-CN': flatten(zhCN as Record<string, unknown>),
  fr: flatten(fr as Record<string, unknown>),
  es: flatten(es as Record<string, unknown>),
  'pt-BR': flatten(ptBR as Record<string, unknown>),
}

function placeholders(str: string): string {
  return (str.match(/\{\w+\}/g) ?? []).sort().join(',')
}

function LocaleProbe() {
  const { locale, setLocale, t } = useI18n()
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="nav-rag">{t('nav.rag')}</span>
      <button onClick={() => setLocale('en')}>switch-en</button>
    </div>
  )
}

describe('i18n locale parity & RTL', () => {
  it('has identical flattened key sets, non-empty values, and matching placeholders across all 6 locales', () => {
    const enMap = LOCALE_MAPS.en
    const enKeys = Object.keys(enMap).sort()

    for (const code of SUPPORTED_LOCALES) {
      const map = LOCALE_MAPS[code]
      expect(map, `missing locale ${code}`).toBeDefined()
      const keys = Object.keys(map).sort()
      expect(keys, `key mismatch in ${code}`).toEqual(enKeys)

      for (const k of enKeys) {
        const enVal = enMap[k]
        const val = map[k]
        expect(typeof val, `${code}.${k} should be a string`).toBe('string')
        if (typeof enVal === 'string' && enVal.trim() !== '') {
          expect((val as string).trim().length, `${code}.${k} should be non-empty`).toBeGreaterThan(0)
          expect(placeholders(val as string), `placeholder mismatch in ${code}.${k}`).toBe(placeholders(enVal))
        }
      }
    }
  })

  it('sets document dir="rtl" and lang="ar" for Arabic and resets to ltr for English', async () => {
    const user = userEvent.setup()
    render(
      <I18nProvider initialLocale="ar">
        <LocaleProbe />
      </I18nProvider>,
    )

    await waitFor(() => {
      expect(document.documentElement.dir).toBe('rtl')
      expect(document.documentElement.lang).toBe('ar')
    })
    expect(screen.getByTestId('nav-rag').textContent).toBe('البحث والمعرفة')

    await user.click(screen.getByRole('button', { name: 'switch-en' }))

    await waitFor(() => {
      expect(document.documentElement.dir).toBe('ltr')
      expect(document.documentElement.lang).toBe('en')
    })
  })
})
