/** The interface language as a choice (the settings and onboarding). */
import { setMenuLocale } from '$host/system';

import { setLocale, type Locale } from './i18n.svelte';
import { IS_MAC } from './platform';
import { syncMenuChecks } from './window-prefs.svelte';

/// What a reader of the page is told each name is written in.
export const LANGUAGES: readonly { id: Locale; lang: string; name: string }[] = [
  { id: 'ru', lang: 'ru', name: 'Русский' },
  { id: 'en', lang: 'en', name: 'English' },
  { id: 'zh', lang: 'zh-CN', name: '中文' },
];

/// The macOS menu is built by the host and cannot reach the dictionary: the choice is pushed over
/// and it rebuilds.
export function chooseLocale(next: Locale) {
  setLocale(next);
  if (IS_MAC) {
    void setMenuLocale({ locale: next })
      .then(() => syncMenuChecks())
      .catch(() => {});
  }
}
