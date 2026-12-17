/**
 * Presets: the tables have to be right against our own action list (a misspelt action id is a key
 * that silently does nothing), and the three rules have to hold — the viewer's own changes survive a
 * switch, our actions keep their keys only where a preset left them free, and the card suggested is
 * the habit most likely to be the viewer's.
 *
 * Windows: the keys tested under a preset are its Windows map (VLC's differs on macOS).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./platform', () => ({ IS_MAC: false, IS_WINDOWS: true }));

import { ACTIONS, actionFor, assign, chordsOf, isCustom, resetAll, resetAction, setKeyPreset } from './keys.svelte';
import {
  BUILT_IN,
  PRESETS,
  PLAYER_NAMES,
  behaviourFromV1,
  withoutBehaviour,
  behaviourOf,
  cardOrder,
  ownSettings,
  presetKeys,
  presetsFor,
  resolveKeys,
  suggest,
  switchBehaviour,
} from './presets';
import { DICTS } from './i18n.svelte';

const IDS = new Set<string>(ACTIONS.map((a) => a.id));
const CHORD = /^(ctrl\+)?(alt\+)?(shift\+)?(meta\+)?[A-Z][A-Za-z0-9]+$/;

describe('the tables', () => {
  for (const preset of PRESETS) {
    for (const [system, keys] of [['win', preset.keys], ['mac', preset.keysMac]] as const) {
      if (!keys) continue;
      it(`${preset.id} (${system}) names only our actions, with well-formed chords, each chord once`, () => {
        const seen = new Map<string, string>();
        for (const [id, chords] of Object.entries(keys)) {
          expect(IDS.has(id), id).toBe(true);
          expect(chords.length, id).toBeGreaterThan(0);
          for (const c of chords) {
            expect(c, `${id}: ${c}`).toMatch(CHORD);
            // A bare digit is the percent jump here, never a preset's.
            expect(/^Digit\d$/.test(c), `${id}: ${c}`).toBe(false);
            expect(seen.get(c), `${c} given to ${id} and ${seen.get(c)}`).toBeUndefined();
            seen.set(c, id);
          }
        }
      });
    }
  }

  it('offer only what a system has: no MPC-HC on a Mac, no IINA on Windows', () => {
    const mac = presetsFor('mac').map((p) => p.id);
    const win = presetsFor('win').map((p) => p.id);
    expect(mac).toEqual(['frameplayer', 'mpv', 'vlc', 'iina', 'youtube']);
    expect(win).toEqual(['frameplayer', 'mpv', 'vlc', 'mpc', 'youtube']);
  });

  it('each have a name and, in every language, a line for their card', () => {
    for (const p of [...presetsFor('mac'), ...presetsFor('win')]) {
      expect(PLAYER_NAMES[p.id]).toBeTruthy();
      for (const dict of Object.values(DICTS)) expect(dict, p.id).toHaveProperty([`onb.from_trait_${p.id}`]);
    }
  });

  it('give VLC its own macOS keys, and Frame Player none', () => {
    expect(presetKeys('vlc', 'mac')?.fullscreen).toEqual(['meta+KeyF']);
    expect(presetKeys('vlc', 'win')?.fullscreen).toEqual(['KeyF']);
    expect(presetKeys('frameplayer', 'win')).toBeNull();
  });

  it('keep the long step as the player has it: a minute in mpv and VLC, MPC-HC’s 20 s', () => {
    expect(behaviourOf('mpv').long).toBe(60);
    expect(behaviourOf('vlc')).toMatchObject({ short: 10, long: 60, clickOne: 'none' });
    expect(behaviourOf('mpc')).toMatchObject({ long: 20, clickOne: 'pause', amplify: false });
    expect(behaviourOf('iina').long).toBe(BUILT_IN.long);
    expect(behaviourOf('nonsense')).toEqual(BUILT_IN);
  });
});

describe('resolveKeys', () => {
  const builtIn = [
    ['pause', ['Space', 'KeyK']],
    ['mini', ['KeyP']],
    ['open_file', ['KeyO']],
    ['trash_file', []],
  ] as const;

  it('is our table without a preset', () => {
    expect(resolveKeys(builtIn, null)).toEqual({ pause: ['Space', 'KeyK'], mini: ['KeyP'], open_file: ['KeyO'], trash_file: [] });
  });

  it('gives an action the preset’s chords, and ours only where the preset left them free', () => {
    const out = resolveKeys(builtIn, { pause: ['Space', 'KeyP'], show_time: ['KeyO'] });
    expect(out.pause).toEqual(['Space', 'KeyP']);
    // KeyP went to the pause, KeyO to an action of the preset's that this table does not list.
    expect(out.mini).toEqual([]);
    expect(out.open_file).toEqual(['KeyO']);
  });

  it('does not take a chord the system cannot deliver', () => {
    const out = resolveKeys(builtIn, { open_file: ['meta+KeyO', 'ctrl+KeyO'] }, (c) => c !== 'meta+KeyO');
    expect(out.open_file).toEqual(['ctrl+KeyO']);
  });
});

describe('switching presets', () => {
  it('moves what still has the old preset’s value and keeps what the viewer changed', () => {
    const current = { ...behaviourOf('frameplayer'), wheel: 'seek' as const };
    const change = switchBehaviour(current, behaviourOf('frameplayer'), behaviourOf('vlc'));
    expect(change).toEqual({ clickOne: 'none', short: 10, long: 60 });
    expect(change).not.toHaveProperty('wheel');
  });

  it('names the settings that are the viewer’s own', () => {
    expect(ownSettings({ ...behaviourOf('mpc'), short: 2 }, behaviourOf('mpc'))).toEqual(['short']);
  });
});

describe('the keys under a preset (Windows)', () => {
  beforeEach(() => {
    localStorage.clear();
    setKeyPreset('frameplayer');
    resetAll();
  });

  it('become the preset’s, and our actions keep theirs where it left them free', () => {
    setKeyPreset('vlc');
    // VLC's stop is S, and its single snapshot key Shift+S.
    expect(actionFor('KeyS')?.id).toBe('back_to_start');
    expect(actionFor('shift+KeyS')?.id).toBe('screenshot');
    expect(chordsOf('screenshot_subs')).toEqual([]);
    // VLC binds no A-B loop: ours stays on A.
    expect(actionFor('KeyA')?.id).toBe('ab_loop');
  });

  it('keep the viewer’s own binding on top, through a change of preset', () => {
    assign('fullscreen', 'KeyG');
    setKeyPreset('vlc');
    // VLC's G is the subtitle delay: the viewer's choice wins the key.
    expect(actionFor('KeyG')?.id).toBe('fullscreen');
    expect(chordsOf('sub_delay_down')).toEqual([]);
    expect(isCustom('fullscreen')).toBe(true);
    resetAction('fullscreen');
    expect(chordsOf('fullscreen')).toEqual(['KeyF']);
    expect(chordsOf('sub_delay_down')).toEqual(['KeyG']);
  });
});

describe('the card suggested', () => {
  const found = (id: string, opensVideo = false, installed = true) => ({ id, installed, opensVideo });

  it('is version 1 wherever its data was found', () => {
    expect(suggest([found('vlc', true)], 'win', true)).toBe('v1');
  });

  it('is the player that opens video now, before any merely installed', () => {
    expect(suggest([found('mpv'), found('vlc', true)], 'win', false)).toBe('vlc');
  });

  it('is the more particular of those installed', () => {
    expect(suggest([found('vlc'), found('mpv')], 'win', false)).toBe('mpv');
    expect(suggest([found('vlc'), found('iina')], 'mac', false)).toBe('iina');
  });

  it('is never a preset the system does not offer, nor one the page has not got', () => {
    expect(suggest([found('mpc', true)], 'mac', false)).toBe('frameplayer');
    expect(suggest([found('potplayer', true)], 'win', false)).toBe('frameplayer');
    expect(suggest([], 'win', false)).toBe('frameplayer');
  });

  it('stands first among the cards with whatever else was found, and Frame Player last', () => {
    expect(cardOrder([found('vlc'), found('mpv', true)], 'win', true)).toEqual(['v1', 'mpv', 'vlc', 'mpc', 'youtube', 'frameplayer']);
    expect(cardOrder([], 'mac', false)).toEqual(['mpv', 'vlc', 'iina', 'youtube', 'frameplayer']);
  });
});

describe('version 1’s values', () => {
  it('are read for the settings a preset sets, and nothing invalid', () => {
    const entries = {
      'frameplayer.window': JSON.stringify({ clickOne: 'none', clickTwo: 'bogus' }),
      'frameplayer.seek': JSON.stringify({ wheel: 'seek', short: 3, long: 'x' }),
      'frameplayer.amplify': 'off',
      'frameplayer.history': '{}',
    };
    expect(behaviourFromV1(entries)).toEqual({ clickOne: 'none', wheel: 'seek', short: 3, amplify: false });
    expect(behaviourFromV1({ 'frameplayer.window': 'not json' })).toEqual({});
  });

  it('read an older record’s single click as the import does', () => {
    const win = (v: object) => ({ 'frameplayer.window': JSON.stringify(v) });
    expect(behaviourFromV1(win({ videoClick: 'pause' }))).toEqual({ clickOne: 'pause', clickTwo: 'none' });
    expect(behaviourFromV1(win({ videoClick: 'fullscreen' }))).toEqual({ clickOne: 'none', clickTwo: 'none' });
    expect(behaviourFromV1(win({ videoClick: 'pause', clickOne: 'fullscreen' }))).toEqual({ clickOne: 'fullscreen' });
  });

  it('are left out of the import, which would put them back over the Habits step', () => {
    const entries = {
      'frameplayer.window': JSON.stringify({ clickOne: 'none', videoClick: 'pause', fitToVideo: true }),
      'frameplayer.seek': JSON.stringify({ wheel: 'seek', short: 3, long: 30, other: 1 }),
      'frameplayer.amplify': 'on',
      'frameplayer.history': '{}',
    };
    const out = withoutBehaviour(entries);
    expect(JSON.parse(out['frameplayer.window'])).toEqual({ fitToVideo: true });
    expect(JSON.parse(out['frameplayer.seek'])).toEqual({ other: 1 });
    expect(out['frameplayer.amplify']).toBeUndefined();
    expect(out['frameplayer.history']).toBe('{}');
    expect(entries['frameplayer.amplify']).toBe('on');
  });
});
