import { describe, expect, it } from 'vitest';

import { addedHosts, canSwitch, languageOrder, mayRun, PLUGIN_API, PLUGIN_API_OLDEST, standingOf, wordsOf } from './api';

const base = { error: null, api: PLUGIN_API, approved: true, enabled: true };

describe('where a plugin stands', () => {
  it('runs only when it is readable, speaks this API, was agreed to and is on', () => {
    expect(standingOf(base)).toBe('on');
    expect(mayRun(base)).toBe(true);
    expect(standingOf({ ...base, enabled: false })).toBe('off');
    expect(standingOf({ ...base, approved: false })).toBe('unapproved');
    expect(standingOf({ ...base, error: 'no plugin.json' })).toBe('broken');
    for (const other of [{ ...base, enabled: false }, { ...base, approved: false }, { ...base, error: 'x' }]) expect(mayRun(other)).toBe(false);
  });

  it('is not started across a gap in the API, in either direction, and says which side is behind', () => {
    expect(standingOf({ ...base, api: PLUGIN_API + 1 })).toBe('player-old');
    expect(standingOf({ ...base, api: PLUGIN_API_OLDEST - 1 })).toBe('plugin-old');
    expect(mayRun({ ...base, api: PLUGIN_API + 1 })).toBe(false);
    expect(canSwitch({ ...base, api: PLUGIN_API + 1 })).toBe(false);
    expect(canSwitch({ ...base, error: 'x' })).toBe(false);
    for (const standing of [base, { ...base, enabled: false }, { ...base, approved: false }]) expect(canSwitch(standing)).toBe(true);
  });

  it('is broken before it is anything else', () => {
    expect(standingOf({ error: 'x', api: 99, approved: false, enabled: false })).toBe('broken');
  });
});

describe('a plugin’s own words', () => {
  const info = {
    name: 'Shelf',
    description: 'A library',
    sections: [{ id: 'library', title: 'Library', search: true }],
    labels: {
      en: { name: 'Shelf', description: 'A library of films', sections: { library: 'Library' } },
      ru: { name: 'Polka', description: null, sections: {} },
    },
  };

  it('are the interface’s language, then English, then the manifest’s', () => {
    expect(languageOrder('pt-BR')).toEqual(['pt-BR', 'pt', 'en']);
    expect(languageOrder('en')).toEqual(['en']);
    const ru = wordsOf(info, 'ru');
    expect([ru.name, ru.description, ru.section('library')]).toEqual(['Polka', 'A library of films', 'Library']);
    const zh = wordsOf(info, 'zh');
    expect([zh.name, zh.description]).toEqual(['Shelf', 'A library of films']);
    const bare = wordsOf({ ...info, labels: {} }, 'ru');
    expect([bare.name, bare.description, bare.section('library'), bare.section('gone')]).toEqual(['Shelf', 'A library', 'Library', 'gone']);
  });
});

describe('what an update adds', () => {
  it('is the hosts the installed version did not name', () => {
    expect(addedHosts(null, { hosts: ['a.example.com'], userHosts: true })).toEqual({ hosts: ['a.example.com'], userHosts: true });
    expect(addedHosts({ hosts: ['a.example.com'], userHosts: true }, { hosts: ['a.example.com', 'b.example.com'], userHosts: true })).toEqual({ hosts: ['b.example.com'], userHosts: false });
    expect(addedHosts({ hosts: ['a.example.com'], userHosts: false }, { hosts: [], userHosts: true })).toEqual({ hosts: [], userHosts: true });
  });
});
