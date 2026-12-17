/**
 * Panel language: Chinese or English, following Orca's own UI language.
 *
 * Orca's frame shell defines `window.orca` (with `locale`, a BCP-47 tag) before any plugin script
 * runs, so the language is known when this module is first evaluated and module-level constants
 * built with `L()` already come out in the right language. Orca gives no event for a language change;
 * the panel picks up a new language the next time it is opened.
 *
 * Without `window.orca` (unit tests, scripts) the panel stays Chinese, its original language.
 */

export type Lang = 'zh' | 'en'

/** Any Chinese variant (zh, zh-CN, zh-Hans, zh-TW …) shows Chinese; every other language shows English. */
export function langFromLocale(locale: string | undefined | null): Lang {
  if (!locale) return 'zh'
  return /^zh(?:[-_]|$)/i.test(locale.trim()) ? 'zh' : 'en'
}

function detectLang(): Lang {
  const orca = (globalThis as { orca?: { locale?: unknown } }).orca
  return langFromLocale(typeof orca?.locale === 'string' ? orca.locale : undefined)
}

let current: Lang = detectLang()

export function getLang(): Lang {
  return current
}

/** For tests and previews: switch the language of every string built from now on. */
export function setLang(lang: Lang): void {
  current = lang
}

/** Picks the string for the current language. */
export function L(zh: string, en: string): string {
  return current === 'zh' ? zh : en
}

/** A list of names: 「a、b、c」 in Chinese, "a, b, c" in English. */
export function joinNames(items: readonly string[]): string {
  return items.join(current === 'zh' ? '、' : ', ')
}

/** Several independent clauses: separated by "；" in Chinese, "; " in English. */
export function joinClauses(items: readonly string[]): string {
  return items.join(current === 'zh' ? '；' : '; ')
}

/** Quotes a name the user typed: 「name」 in Chinese, "name" in English (curly quotes render full-width in CJK fonts). */
export function q(name: string): string {
  return current === 'zh' ? `「${name}」` : `"${name}"`
}
