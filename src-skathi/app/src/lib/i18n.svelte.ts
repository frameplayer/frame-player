/**
 * UI localization: Russian, English and Simplified Chinese, stored in localStorage. `t()` reads
 * reactive state, so every call site follows a change of language.
 *
 * `ru.ts` defines the key set and the other two are held to it by `satisfies`, so a missing string
 * is a type error. The Chinese follows docs/zh-glossary.md. Platform-dependent wording (Explorer
 * and Finder) gets separate keys, not a branch inside a string.
 */

import { en } from './i18n/en';
import { ru, type MessageKey } from './i18n/ru';
import { zh } from './i18n/zh';

export type { MessageKey };

export type Locale = 'ru' | 'en' | 'zh';

/** Exported for the tests. */
export const DICTS: Record<Locale, Record<MessageKey, string>> = { ru, en, zh };

/// What `<html lang>` says. `zh` alone leaves the engine to guess the script,
/// and Han characters shared with Japanese are then drawn in Japanese forms.
const HTML_LANG: Record<Locale, string> = { ru: 'ru', en: 'en', zh: 'zh-CN' };

const STORAGE_KEY = 'frameplayer.locale';

function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'ru' || saved === 'en' || saved === 'zh') return saved;
  } catch {
    // localStorage unavailable: the system language
  }
  const system = navigator.language ?? '';
  if (/^ru\b/i.test(system)) return 'ru';
  // Simplified only: a Traditional-script system (Taiwan, Hong Kong, Macau) gets English.
  if (/^zh\b/i.test(system) && !/-(tw|hk|mo|hant)\b/i.test(system)) return 'zh';
  return 'en';
}

class I18nState {
  current = $state<Locale>(detectLocale());
}

const state = new I18nState();

export function locale(): Locale {
  return state.current;
}

/// `data-lang` is what the stylesheet reads: Skathi drops `:lang()`.
function tell(next: Locale) {
  document.documentElement.lang = HTML_LANG[next];
  document.documentElement.setAttribute('data-lang', next);
}

const changed = new Set<(next: Locale) => void>();
/// For what is not `t()`: the host's own menu titles.
export function onLocale(f: (next: Locale) => void): () => void {
  changed.add(f);
  return () => changed.delete(f);
}

export function setLocale(next: Locale) {
  if (state.current === next) return;
  state.current = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // not kept past this run
  }
  tell(next);
  for (const f of changed) f(next);
}

/** Translate a key, substituting `{name}` placeholders from `params`. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const text = DICTS[state.current][key];
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

/**
 * A list as this language writes one: `a, b, c`, or `a、b、c` in Chinese. For lists built at runtime;
 * a fixed one belongs inside the string.
 */
export function joinList(items: readonly string[]): string {
  return items.join(t('list.sep'));
}

tell(state.current);
