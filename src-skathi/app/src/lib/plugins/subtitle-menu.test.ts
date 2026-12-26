import { describe, expect, it } from 'vitest';

import type { FilmVariant } from './sources';
import { subtitleMenu } from './subtitle-menu';

interface T {
  id: number;
  selected: boolean;
  mine?: boolean;
}
const raw: FilmVariant = { id: 'raw', label: 'None', kind: 'subtitle', off: true };
const tv: FilmVariant = { id: 'tv', label: 'TV', kind: 'subtitle' };
const bd: FilmVariant = { id: 'bd', label: 'Disc', kind: 'subtitle' };
const dub: FilmVariant = { id: 'dub', label: 'Dub' };
const track = (id: number, selected = false, mine = false): T => ({ id, selected, mine });

function menu(now: string | null, tracks: T[], over: { variants?: FilmVariant[]; subtitle?: number | false | null; files?: boolean; may?: boolean } = {}) {
  const m = subtitleMenu({ variants: over.variants ?? [dub, raw, tv, bd], now, subtitle: over.subtitle ?? null, files: over.files ?? false }, tracks, {
    may: over.may ?? true,
    own: (one) => !one.mine,
    named: (own) => own.find((one) => one.id === over.subtitle),
  });
  const chosen = m.chosen === 'off' ? 'off' : 'variant' in m.chosen ? m.chosen.variant.id : m.chosen.track.id;
  return { rows: m.rows.map((v) => v.id), tracks: m.tracks.map((one) => one.id), chosen, inPicture: m.inPicture, clean: m.clean?.id ?? null };
}

describe('the subtitle menu of a film with subtitle variants', () => {
  it('is the tracks alone without any, or where none may be chosen', () => {
    expect(menu('dub', [track(1, true)], { variants: [dub] })).toEqual({ rows: [], tracks: [1], chosen: 1, inPicture: false, clean: null });
    expect(menu('tv', [track(1, true)], { may: false })).toEqual({ rows: [], tracks: [1], chosen: 1, inPicture: false, clean: null });
    // The one that plays, and nothing else to choose.
    expect(menu('tv', [track(1, true)], { variants: [dub, tv] })).toMatchObject({ rows: [], tracks: [1], chosen: 1 });
    // Its subtitles in the picture are still what is on.
    expect(menu('tv', [], { variants: [dub, tv] })).toMatchObject({ rows: ['tv'], chosen: 'tv', inPicture: true, clean: null });
    // Off is something else to choose.
    expect(menu('tv', [], { variants: [raw, tv] }).rows).toEqual(['tv']);
    expect(menu('dub', [], { variants: [dub, tv] }).rows).toEqual(['tv']);
  });

  it('lists a track of a stream that is none of them, and ticks it or Off', () => {
    for (const now of ['dub', 'raw', null]) {
      expect(menu(now, [track(1, true)])).toEqual({ rows: ['tv', 'bd'], tracks: [1], chosen: 1, inPicture: false, clean: 'raw' });
      expect(menu(now, [track(1)]).chosen).toBe('off');
    }
  });

  it('has the one that plays stand for the track its plugin named, or the first', () => {
    expect(menu('tv', [track(1, true), track(2)])).toMatchObject({ tracks: [2], chosen: 'tv' });
    expect(menu('tv', [track(1), track(2, true)], { subtitle: 2 })).toMatchObject({ tracks: [1], chosen: 'tv' });
    // Another track of the stream, or none: one entry still.
    expect(menu('tv', [track(1), track(2, true)])).toMatchObject({ tracks: [2], chosen: 2 });
    expect(menu('tv', [track(1), track(2)])).toMatchObject({ tracks: [2], chosen: 'off', inPicture: false });
  });

  it('takes a stream with no track of its own for one with subtitles in the picture', () => {
    expect(menu('tv', [])).toMatchObject({ chosen: 'tv', inPicture: true });
    // Files of the viewer's do not make it another.
    expect(menu('tv', [track(1, false, true)])).toMatchObject({ tracks: [1], chosen: 'tv', inPicture: true });
    expect(menu('tv', [track(1, true, true)])).toMatchObject({ tracks: [1], chosen: 1, inPicture: true });
    // Its files are on their way.
    expect(menu('tv', [], { files: true })).toMatchObject({ chosen: 'off', inPicture: false });
    // Said so, with tracks beside.
    expect(menu('tv', [track(1)], { subtitle: false })).toMatchObject({ tracks: [1], chosen: 'tv', inPicture: true });
  });
});
