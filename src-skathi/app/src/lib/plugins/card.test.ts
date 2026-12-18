import { describe, expect, it } from 'vitest';

import { cardOfIndex, cardOfPackage } from './card';
import type { Manifest } from './types';

const raw = {
  id: 'org.example.shelf',
  version: '1.2.0',
  name: 'Shelf',
  names: { en: 'Shelf', ru: 'Полка' },
  description: { en: 'Films from a server at home.', ru: 'Фильмы с домашнего сервера.' },
  author: 'Example Author',
  glyph: 'M4 4h16v16H4z',
  category: 'own-server',
  hosts: ['api.example.com'],
  userHosts: true,
  avatar: { mime: 'image/webp', data: 'UklGRg==' },
};

describe('a card', () => {
  it('is the index entry in the viewer’s language, English where it has none', () => {
    expect(cardOfIndex(raw, 'ru')).toMatchObject({ name: 'Полка', description: 'Фильмы с домашнего сервера.', category: 'own-server', userHosts: true });
    expect(cardOfIndex(raw, 'zh')).toMatchObject({ name: 'Shelf', description: 'Films from a server at home.' });
  });

  it('names what the player alone loads from, and an entry without the field has none', () => {
    expect(cardOfIndex({ ...raw, mediaHosts: ['cdn.example.com', 7] }, 'en')?.mediaHosts).toEqual(['cdn.example.com']);
    expect(cardOfIndex(raw, 'en')?.mediaHosts).toEqual([]);
  });

  it('carries the release it shows, which a press is bound to', () => {
    const release = { package: 'https://plugins.example.com/shelf-1.2.0.fpplugin', hash: 'sha256:aa' };
    expect(cardOfIndex({ ...raw, ...release }, 'en')?.release).toEqual(release);
    expect(cardOfIndex({ ...raw, package: release.package }, 'en')?.release).toBeNull();
  });

  it('keeps nothing of an entry that cannot be drawn safely', () => {
    const bad = cardOfIndex({ ...raw, glyph: '<script>', category: 'piracy', avatar: { mime: 'image/svg+xml', data: 'PHN2Zz4=' }, author: 'A‮B' }, 'en');
    expect(bad).toMatchObject({ glyph: null, category: null, avatar: null });
    expect(bad?.author).not.toContain('‮');
    expect(cardOfIndex('nothing', 'en')).toBeNull();
    expect(cardOfIndex({ name: 'no id' }, 'en')).toBeNull();
  });

  it('shows the icon and the colour, the index’s before the download and the package’s own after it', () => {
    const icon = 'data:image/png;base64,iVBORw0KGgo=';
    const listed = { ...raw, icon: { mime: 'image/png', data: 'iVBORw0KGgo=' }, accent: '#22B8C9' };
    expect(cardOfIndex(listed, 'en')).toMatchObject({ icon, accent: '#22b8c9' });
    expect(cardOfIndex(raw, 'en')).toMatchObject({ icon: null, accent: null });
    expect(cardOfIndex({ ...raw, icon: { mime: 'image/webp', data: 'UklGRg==' }, accent: 'red' }, 'en')).toMatchObject({ icon: null, accent: null });
    const manifest: Manifest = { id: 'org.example.shelf', name: 'Shelf', version: '1.2.0', api: 1, hosts: [], permissions: [] };
    expect(cardOfPackage({ manifest: { ...manifest, icon, accent: '#ff8800' }, locales: {} }, 'en', cardOfIndex(listed, 'en'))).toMatchObject({ icon, accent: '#ff8800' });
    expect(cardOfPackage({ manifest, locales: {} }, 'en', cardOfIndex(listed, 'en'))).toMatchObject({ icon: null, accent: null });
    expect(cardOfPackage({ manifest: { ...manifest, icon: 'icon.png', accent: 'red' }, locales: {} }, 'en')).toMatchObject({ icon: null, accent: null });
  });

  it('of a package is its manifest’s, with the catalog’s category and picture only when given', () => {
    const manifest: Manifest = { id: 'org.example.shelf', name: 'Shelf', version: '1.2.0', api: 1, hosts: ['api.example.com'], mediaHosts: ['cdn.example.com'], permissions: [], description: 'manifest.description', author: 'Example Author' };
    const locales = { en: { 'manifest.description': 'From home.' }, ru: { 'manifest.name': 'Полка' } };
    expect(cardOfPackage({ manifest, locales }, 'ru')).toMatchObject({ name: 'Полка', description: 'From home.', category: null, avatar: null, mediaHosts: ['cdn.example.com'] });
    const from = cardOfIndex(raw, 'en')!;
    expect(cardOfPackage({ manifest, locales }, 'en', from)).toMatchObject({ category: 'own-server', avatar: from.avatar });
  });
});
