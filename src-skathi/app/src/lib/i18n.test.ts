/**
 * The three dictionaries against each other. The types prove every key exists in each; they cannot
 * see a placeholder lost in translation.
 */

import { describe, expect, it } from 'vitest';

import { DICTS, joinList, setLocale } from './i18n.svelte';

const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');

describe('dictionaries', () => {
  it('carry the same placeholders in every language', () => {
    const drift: string[] = [];
    for (const [key, source] of Object.entries(DICTS.ru)) {
      for (const lang of ['en', 'zh'] as const) {
        const text = DICTS[lang][key as keyof typeof DICTS.ru];
        if (placeholders(text) !== placeholders(source)) drift.push(`${lang} ${key}`);
      }
    }
    expect(drift).toEqual([]);
  });

  it('have no Cyrillic outside Russian', () => {
    // A string pasted into the wrong dictionary is invisible to the type check.
    const stray = (['en', 'zh'] as const).flatMap((lang) =>
      Object.entries(DICTS[lang])
        .filter(([, text]) => /[А-яЁё]/.test(text))
        .map(([key]) => `${lang} ${key}`),
    );
    expect(stray).toEqual([]);
  });
});

describe('joinList', () => {
  it('joins with the language’s own separator', () => {
    setLocale('zh');
    expect(joinList(['亮度 +10', '对比度 −5'])).toBe('亮度 +10、对比度 −5');
    setLocale('en');
    expect(joinList(['Drama', 'Crime'])).toBe('Drama, Crime');
  });
});
