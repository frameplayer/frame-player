/**
 * The installation count in the hero, shared by the page, the site's worker and
 * the counter behind it (`installs/`).
 *
 * The player reports its first launch once (`src-tauri/src/install_count.rs`);
 * the counter adds those to `INSTALLS_BASE`. The base stands for every
 * installation made before the player could report, and those installations
 * never report — they recognise themselves and stay quiet. It was set by hand
 * from the download numbers the day counting began, which is the one thing
 * here that is an estimate rather than a count.
 */
export const INSTALLS_BASE = 870

import { LOCALE_META, type Locale } from './i18n/locales.ts'

/** Where the page asks for the current count: `{"installs": 1234}` (worker/index.ts). */
export const INSTALLS_PATH = '/api/installs'

/** The count, grouped the way the page's language groups digits. */
export const installsCount = (count: number, lang: Locale): string =>
  count.toLocaleString(lang === 'en' ? 'en-US' : LOCALE_META[lang].intl)

/** The count out of an answer, or null when it is not one. */
export function readInstalls(answer: unknown): number | null {
  const n = (answer as { installs?: unknown } | null)?.installs
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= INSTALLS_BASE ? n : null
}

/**
 * The count as the site is built: what a reader without scripts sees, what
 * everybody sees when the counter does not answer, and how wide the placeholder
 * is. The production site is asked, so it is as old as the last deploy; a
 * build that cannot reach it has the starting number.
 */
export async function installsAtBuild(): Promise<number> {
  if (import.meta.env?.DEV) return INSTALLS_BASE
  asked ??= fetch(`https://frameplayer.app${INSTALLS_PATH}`, { signal: AbortSignal.timeout(5000) })
    .then(async (r) => (r.ok ? readInstalls(await r.json()) : null))
    .catch(() => null)
  return (await asked) ?? INSTALLS_BASE
}
let asked: Promise<number | null> | null = null
