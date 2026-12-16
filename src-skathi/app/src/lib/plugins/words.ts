/**
 * A plugin's own words: its name, its sections' titles, its reasons, in the viewer's language.
 *
 * A text of the manifest may be a key of the package's locales or the words themselves; a key with
 * no words in any language is shown as it is, which is what its author then sees and mends.
 *
 * Pure.
 */
import { cleanLine } from './film';
import type { Locales, Manifest } from './types';

const languages = (locales: Locales): string[] => Object.keys(locales ?? {}).sort().reverse();

/** Every key in the viewer's language; for what that lacks, English, and then whatever language has it. */
export const stringsOf = (locales: Locales, locale: string): Record<string, string> => merged(locales, [...languages(locales).filter((l) => l !== 'en' && l !== locale), 'en', locale]);

/** The same without the last step: what is asked where the manifest has words of its own to fall back on. */
const knownOf = (locales: Locales, locale: string): Record<string, string> => merged(locales, ['en', locale]);

function merged(locales: Locales, order: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const lang of order) {
    const words = Object.prototype.hasOwnProperty.call(locales ?? {}, lang) ? locales[lang] : null;
    if (!words || typeof words !== 'object') continue;
    for (const [key, text] of Object.entries(words)) {
      // Defined, not assigned: a key called `__proto__` is a key like another.
      if (typeof text === 'string') Object.defineProperty(out, key, { value: text, enumerable: true, configurable: true, writable: true });
    }
  }
  return out;
}

interface Package {
  manifest: Manifest;
  locales: Locales;
}

const own = (strings: Record<string, string>, key: string): string | undefined => (Object.prototype.hasOwnProperty.call(strings, key) ? strings[key] : undefined);

/** The package's word kept under `key`, else what the manifest says in its place (words, or a key of its own). */
function word(of: Package, locale: string, key: string, text: string, max: number): string {
  const strings = knownOf(of.locales, locale);
  return cleanLine(own(strings, key) ?? own(stringsOf(of.locales, locale), text) ?? text, max);
}

export const pluginName = (of: Package, locale: string): string => word(of, locale, 'manifest.name', of.manifest.name, 60) || of.manifest.id;

export const pluginDescription = (of: Package, locale: string): string => word(of, locale, 'manifest.description', of.manifest.description ?? '', 300);

export function sectionTitle(of: Package, locale: string, section: string): string {
  const found = of.manifest.sections?.find((s) => s.id === section);
  return found ? word(of, locale, `section.${section}`, found.title, 60) || pluginName(of, locale) : pluginName(of, locale);
}

/** The author's reason for a permission, or nothing: one without words is not shown as its key. */
export function reasonWords(of: Package, locale: string, key: string | null): string {
  if (!key) return '';
  const said = own(stringsOf(of.locales, locale), key);
  return cleanLine(said ?? (/\s/.test(key) ? key : ''), 200);
}
