/**
 * The content-language table, which is not the interface language. The `alang`/`slang` line is
 * derived from mpv.conf, never stored beside it, so the round trip must be lossless for a value
 * typed by hand. The order is a priority list: a spelling out of place lets an English track beat a
 * Japanese one tagged `jpn`.
 */

import { describe, expect, it } from 'vitest';

import {
  languageName,
  mpvLangValue,
  openSubtitlesLanguages,
  parseLangList,
  searchLanguages,
} from './languages';

describe('openSubtitlesLanguages', () => {
  it('spells Chinese as both of the scripts OpenSubtitles splits it into', () => {
    // A bare `zh` finds nothing there.
    expect(openSubtitlesLanguages('zh')).toBe('zh-cn,zh-tw');
  });

  it('spells Portuguese as Portugal’s and leaves Brazil’s alone', () => {
    expect(openSubtitlesLanguages('pt')).toBe('pt-pt');
    expect(openSubtitlesLanguages('pt-br')).toBe('pt-br');
  });

  it('passes every other code, and “any”, through', () => {
    expect(openSubtitlesLanguages('ru')).toBe('ru');
    expect(openSubtitlesLanguages('')).toBe('');
  });
});

describe('mpvLangValue', () => {
  it('keeps a language’s spellings adjacent', () => {
    // `--alang` is ordered: grouped by spelling, an `eng` track would beat a `rus` one.
    expect(mpvLangValue(['ru', 'en'])).toBe('ru,rus,en,eng');
  });

  it('passes an unknown tag through rather than dropping it', () => {
    expect(mpvLangValue(['ru', 'zzz'])).toBe('ru,rus,zzz');
  });

  it('writes nothing for an empty list', () => {
    expect(mpvLangValue([])).toBe('');
  });
});

describe('parseLangList', () => {
  it('reads back exactly what this dialog writes', () => {
    // The two values version 1's older two-choice setting could produce.
    expect(parseLangList('rus,ru')).toEqual(['ru']);
    expect(parseLangList('eng,en')).toEqual(['en']);
  });

  it('round-trips through mpvLangValue', () => {
    for (const codes of [['ru'], ['ja', 'en'], ['ru', 'en', 'ja']]) {
      expect(parseLangList(mpvLangValue(codes))).toEqual(codes);
    }
  });

  it('collapses the bibliographic and terminological spellings', () => {
    // The same languages under ISO 639-2/B and /T; an mpv.conf may use either.
    expect(parseLangList('ger,deu,fre')).toEqual(['de', 'fr']);
  });

  it('keeps an unknown tag under its own name', () => {
    // The line belongs to the viewer: a dropped entry would change what mpv selects, silently.
    expect(parseLangList('ru,zzz,en')).toEqual(['ru', 'zzz', 'en']);
  });

  it('survives the shapes a hand-written line takes', () => {
    expect(parseLangList(' RU , , rus ,en ')).toEqual(['ru', 'en']);
    expect(parseLangList(null)).toEqual([]);
    expect(parseLangList('')).toEqual([]);
  });
});

describe('searchLanguages', () => {
  it('puts the exact code first', () => {
    // Romanian's own `rum` matches `ru` too, and sorts ahead of Russian.
    expect(searchLanguages('ru')[0].code).toBe('ru');
    expect(searchLanguages('jpn')[0].code).toBe('ja');
  });

  it('matches the endonym, which is how the list is read', () => {
    expect(searchLanguages('polski')[0].code).toBe('pl');
    expect(searchLanguages('рус')[0].code).toBe('ru');
  });

  it('excludes what is already chosen', () => {
    expect(searchLanguages('ru', ['ru']).some((l) => l.code === 'ru')).toBe(false);
  });

  it('returns the whole table for an empty query', () => {
    expect(searchLanguages('').length).toBeGreaterThan(20);
  });
});

describe('languageName', () => {
  it('names a language in itself', () => {
    // Which keeps sixty languages out of the t() dictionary.
    expect(languageName('ru')).toBe('Русский');
    expect(languageName('ja')).toBe('日本語');
  });

  it('falls back to the code it was given', () => {
    expect(languageName('zzz')).toBe('zzz');
  });
});
