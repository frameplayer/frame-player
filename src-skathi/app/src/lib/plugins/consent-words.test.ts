import { afterEach, describe, expect, it } from 'vitest';

import { setLocale } from '$lib/i18n.svelte';
import { alsoCan } from './consent-words';
import { readManifest } from './manifest';
import { consentLines, sheetLines } from './permissions';

const quiet = (permissions: string[], sections = 0) =>
  sheetLines(
    consentLines(
      readManifest({
        id: 'org.example.shelf',
        name: 'Shelf',
        version: '1.0.0',
        api: 1,
        hosts: [],
        permissions: permissions.map((name) => ({ name })),
        sections: Array.from({ length: sections }, (_, i) => ({ id: `s${i}`, title: 'Films' })),
      }),
    ),
    new Map(),
  ).quiet;

describe('the sentence for what costs nothing', () => {
  afterEach(() => setLocale('en'));

  it('is one sentence of the player’s phrases, joined as the language joins a list', () => {
    setLocale('en');
    expect(alsoCan(quiet(['storage', 'toast'], 1))).toBe('It can also keep its own settings on this computer, add its sections to the start screen, show short notices.');
    setLocale('ru');
    expect(alsoCan(quiet(['storage', 'toast']))).toBe('Ещё он может: хранить свои настройки на этом компьютере, показывать короткие сообщения.');
    setLocale('zh');
    expect(alsoCan(quiet(['toast', 'image']))).toBe('它还可以：显示简短提示、处理它已加载的图片。');
  });

  it('is nothing when nothing is quiet', () => {
    expect(alsoCan([])).toBe('');
  });
});
