import { describe, expect, it } from 'vitest';

import { accentOf, iconOf, iconOfPicture, tintOf } from './look';
import { readManifest } from './manifest';

const PNG = 'data:image/png;base64,';

describe('a plugin’s icon and colour', () => {
  it('an icon is a PNG’s data URL within the host’s size, and nothing else', () => {
    const largest = `${PNG}${'A'.repeat(43691)}=`;
    for (const good of [`${PNG}iVBORw0KGgo=`, largest]) expect(iconOf(good)).toBe(good);
    for (const bad of [
      'icon.png', 'https://example.com/icon.png', 'data:image/svg+xml;base64,PHN2Zz4=', PNG, `${PNG}iVB`, `${PNG}iVBORw0KGgo=\n`, `${PNG}iVB"onerror`,
      `${PNG}=AAA`, `${PNG}${'A'.repeat(43692)}`, 7, null, undefined,
    ]) expect(iconOf(bad)).toBeNull();
  });

  it('of a card is the same, from the bytes the host sent', () => {
    expect(iconOfPicture({ mime: 'image/png', data: 'iVBORw0KGgo=' })).toBe(`${PNG}iVBORw0KGgo=`);
    for (const bad of [null, 'iVBORw0KGgo=', { mime: 'image/webp', data: 'UklGRg==' }, { mime: 'image/png', data: '<svg>' }, { mime: 'image/png' }]) expect(iconOfPicture(bad)).toBeNull();
  });

  it('a colour is six digits, and tints what is under the icon', () => {
    expect(accentOf('#22B8C9')).toBe('#22b8c9');
    for (const bad of ['22b8c9', '#22b', '#22b8c9ff', 'red', '#22b8c9;color:red', '#22b8c9\n', null]) expect(accentOf(bad)).toBeNull();
    expect(tintOf('#22b8c9')).toBe('rgba(34, 184, 201, 0.18)');
    expect(tintOf(null)).toBeUndefined();
  });

  it('a manifest keeps the good ones and drops the rest, and is a manifest either way', () => {
    const base = { id: 'org.example.shelf', api: 1 };
    const icon = `${PNG}iVBORw0KGgo=`;
    expect(readManifest({ ...base, icon, accent: '#22B8C9' })).toMatchObject({ icon, accent: '#22b8c9' });
    const bad = readManifest({ ...base, icon: 'icon.png', accent: 'red' });
    expect(bad).not.toHaveProperty('icon');
    expect(bad).not.toHaveProperty('accent');
  });
});
