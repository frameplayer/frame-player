import { expect, it } from 'vitest';

import { grantsOf } from './grants';
import { recordOf, type HostInfo } from './host-shape';
import { readManifest } from './manifest';
import { pluginDescription, pluginName, reasonWords, sectionTitle, stringsOf } from './words';

const info = (over: Partial<HostInfo> = {}): HostInfo => ({
  id: 'org.example.shelf', name: 'Shelf', version: '1.0.0', api: 1, author: 'An author', description: 'Films', hosts: ['media.example.org'], userHosts: true,
  permissions: [{ name: 'net', reason: 'why.net', optional: false, granted: true }, { name: 'secrets', optional: true, granted: false }],
  sections: [{ id: 'home', title: 'Films', search: true }], settings: true, glyph: 'M0 0h4', icon: null, accent: null,
  labels: { ru: { name: 'Полка', description: null, sections: { home: 'Фильмы' }, reasons: { 'why.net': 'Списки фильмов' } } },
  hash: 'h', enabled: true, approved: true, origins: ['http://192.168.1.20:8420'], level: 'vm', source: { kind: 'file', name: 'shelf.fpplugin' }, error: null, ...over,
});

it('reads the host’s record as the page’s, its words and what the viewer withholds with it', () => {
  const record = recordOf(info());
  expect(readManifest(record.manifest).id).toBe('org.example.shelf');
  expect(record).toMatchObject({ on: true, approved: true, refused: ['secrets'], from: 'shelf.fpplugin' });
  expect([pluginName(record, 'ru'), pluginDescription(record, 'ru'), sectionTitle(record, 'ru', 'home'), reasonWords(record, 'ru', 'why.net')]).toEqual(['Полка', 'Films', 'Фильмы', 'Списки фильмов']);
  expect([pluginName(record, 'zh'), reasonWords(record, 'zh', 'why.net')]).toEqual(['Shelf', 'Списки фильмов']);
  // Withheld, and the module is there all the same: its import would not link without it.
  expect(grantsOf(record).modules).toContain('native:pluginapi');
});

it('carries the media hosts, and a host that sends none leaves none', () => {
  expect(recordOf(info({ mediaHosts: ['cdn.example.org'] })).manifest.mediaHosts).toEqual(['cdn.example.org']);
  expect(recordOf(info()).manifest).not.toHaveProperty('mediaHosts');
});

it('carries the icon and the colour, and leaves neither where there is none', () => {
  const icon = 'data:image/png;base64,iVBORw0KGgo=';
  expect(recordOf(info({ icon, accent: '#22b8c9' })).manifest).toMatchObject({ icon, accent: '#22b8c9' });
  expect(recordOf(info()).manifest).not.toHaveProperty('icon');
  expect(recordOf(info()).manifest).not.toHaveProperty('accent');
});

it('says what is wrong with a folder that is no plugin, and which is a developer’s', () => {
  expect(recordOf(info({ error: 'no plugin.json', permissions: [], sections: [] })).problem).toBe('no plugin.json');
  expect(recordOf(info({ source: { kind: 'dev', path: '/work/shelf' } }))).toMatchObject({ dev: true, from: '/work/shelf' });
});

it('says a word in the viewer’s language, then in English, then in whatever the package has', () => {
  const locales = { en: { a: 'A', b: 'B' }, de: { a: 'Ä', c: 'C' }, ru: { a: 'А' } };
  expect(stringsOf(locales, 'ru')).toEqual({ a: 'А', b: 'B', c: 'C' });
  expect(stringsOf({ zh: { a: '甲' } }, 'ru')).toEqual({ a: '甲' });
});
