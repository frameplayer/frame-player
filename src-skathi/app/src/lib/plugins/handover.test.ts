import { describe, expect, it } from 'vitest';

import { carriedPlace, replaceRefused, tracksAfter, variantsAfter } from './handover';

describe('a stream that takes over', () => {
  it('begins where the film is, and a second before its end at the end', () => {
    expect(carriedPlace(503.25, 3600)).toBe(503.25);
    expect(carriedPlace(3600, 3600)).toBe(3599);
    expect(carriedPlace(0.4, 0.5)).toBe(0);
    // A length nobody knows bounds nothing.
    expect(carriedPlace(90, 0)).toBe(90);
    expect(carriedPlace(-1, 100)).toBe(0);
    expect(carriedPlace(NaN, 100)).toBe(0);
  });

  it('keeps the variants its answer leaves out, and is the one that was asked for', () => {
    const from = { variants: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], variant: 'a' };
    expect(variantsAfter(from, { variants: [], variant: null }, 'b')).toEqual({ variants: from.variants, variant: 'b' });
    expect(variantsAfter(from, { variants: [], variant: null }, null)).toEqual({ variants: from.variants, variant: 'a' });
    expect(variantsAfter(from, { variants: [{ id: 'c', label: 'C' }], variant: 'c' }, 'b')).toEqual({ variants: [{ id: 'c', label: 'C' }], variant: 'c' });
  });

  it('keeps the viewer’s tracks, but for what another variant is of and names', () => {
    const track = { lang: 'en', title: null, codec: 'aac', forced: false, index: 0 };
    const carried = { audio: track, sub: track, files: [] };
    const over = { variantChanged: true, kind: 'audio' as const, audioNamed: true, subtitleNamed: true };
    expect(tracksAfter(carried, over)).toEqual({ sub: track, files: [] });
    expect(tracksAfter(carried, { ...over, audioNamed: false })).toEqual(carried);
    expect(tracksAfter(carried, { ...over, variantChanged: false })).toEqual(carried);
    expect(tracksAfter(carried, { ...over, kind: 'subtitle' })).toEqual({ audio: track, files: [] });
    expect(tracksAfter(carried, { ...over, kind: 'subtitle', subtitleNamed: false })).toEqual(carried);
    // Off is a choice too, also from a stream that had no track to say so by.
    expect(tracksAfter({ files: [] }, { ...over, kind: 'off' })).toEqual({ sub: 'no', files: [] });
  });

  it('is the plugin’s to ask for only of its own film, as it plays', () => {
    const active = { plugin: 'p', source: 's', key: 'k', session: 3 };
    const may = { pressed: true, failed: false, alone: true };
    expect(replaceRefused(active, active, may)).toBeNull();
    expect(replaceRefused(null, active, may)).not.toBeNull();
    expect(replaceRefused(active, { ...active, plugin: 'q' }, may)).not.toBeNull();
    expect(replaceRefused(active, { ...active, session: '3' }, may)).not.toBeNull();
    expect(replaceRefused(active, active, { ...may, alone: false })).not.toBeNull();
    expect(replaceRefused(active, active, { ...may, pressed: false })).not.toBeNull();
    expect(replaceRefused(active, active, { ...may, pressed: false, failed: true })).toBeNull();
  });
});
