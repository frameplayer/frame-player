/** The tracks of a plugin's film when another stream of it takes over: the viewer's own go along, by description. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const commands: unknown[][] = [];
/** The film's tracks as mpv lists them: a subtitle file added to it is one more. */
let inMpv: { type: string; id: number; lang: string }[] = [];
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (...args: unknown[]) => {
    commands.push(args);
    const [what, , , , lang] = (args[1] ?? []) as string[];
    if (args[0] === 'async' && what === 'sub-add') inMpv.push({ type: 'sub', id: inMpv.length + 1, lang });
  }),
  getProperty: vi.fn(async (name: string) => {
    if (name === 'track-list/count') return inMpv.length;
    const at = /^track-list\/(\d+)\/(type|id|lang)$/.exec(name);
    return at ? (inMpv[Number(at[1])]?.[at[2] as 'type'] ?? null) : null;
  }),
}));

import { player, type Track } from '$lib/player.svelte';

import { addPluginSource, type CarriedTracks, type PluginSource } from './plugins/sources';
import { restoreTrackChoice, tracksToCarry } from './tracks.svelte';

const URL = 'https://media.example.org/1.mkv#fp-film-x';
const track = (id: number, lang: string | null, over: Partial<Track> = {}): Track => ({ id, lang, title: null, codec: 'aac', forced: false, selected: false, secondary: false, label: `${id}`, external: false, path: null, channels: 2, ...over });
const film = (over: Partial<PluginSource>): PluginSource => ({
  plugin: 'org.example.shelf', source: '', key: '1', group: '', url: URL, title: 'A film', session: 2, options: '', start: { pos: 5, dur: 9, resumed: false }, audio: null, subtitle: null, ...over,
});
/** The film opened with what is carried to it; what was set of `prop`. */
function opens(over: Partial<PluginSource>, carried: CarriedTracks, audio: Track[], subs: Track[]) {
  addPluginSource(film({ ...over, carried }));
  player.filePath = player.tracksOf = URL;
  player.audioTracks = audio;
  player.subTracks = subs;
  restoreTrackChoice();
  return (prop: string) => commands.filter(([name, args]) => name === 'set' && (args as string[])[0] === prop).map(([, args]) => (args as string[])[1]);
}

beforeEach(() => {
  localStorage.clear();
  commands.length = 0;
  inMpv = [];
});

describe('the tracks a stream hands on', () => {
  it('are described, none of a kind counting as none, and the viewer’s own files with them', () => {
    player.filePath = player.tracksOf = URL;
    player.audioTracks = [track(1, 'en'), track(2, 'ru', { selected: true })];
    player.subTracks = [track(1, 'en'), track(2, null, { title: 'mine', external: true, path: '/films/mine.srt' }), track(3, 'fr', { external: true, path: 'https://media.example.org/fr.srt' })];
    expect(tracksToCarry()).toEqual({ audio: { lang: 'ru', title: null, codec: 'aac', forced: false, index: 1 }, sub: 'no', files: [{ kind: 'sub', path: '/films/mine.srt' }] });
    // A list that is still the last film's says nothing of this one.
    player.tracksOf = '/films/other.mkv';
    expect(tracksToCarry()).toEqual({ files: [] });
  });

  it('are found again under other numbers, over what the plugin names, and nothing is remembered of it', () => {
    const before = JSON.stringify(localStorage);
    const set = opens({ audio: { lang: 'en' }, subtitle: { lang: 'en' } }, { audio: { lang: 'ru', title: null, codec: 'aac', forced: false, index: 1 }, sub: 'no', files: [{ kind: 'sub', path: '/films/mine.srt' }] }, [track(1, 'ru'), track(2, 'en', { selected: true })], [track(1, 'en', { selected: true })]);
    expect(set('aid')).toEqual(['1']);
    expect(set('sid')).toEqual(['no']);
    expect(commands).toContainEqual(['sub-add', ['/films/mine.srt', 'auto']]);
    expect(JSON.stringify(localStorage)).toBe(before);
  });

  it('leave the plugin’s numbered subtitle for a stream that has none of the viewer’s', async () => {
    const files = [{ url: 'https://media.example.org/en.srt', title: 'English', lang: 'en' }, { url: 'https://media.example.org/fr.srt', title: 'French', lang: 'fr' }];
    const wish = (lang: string) => ({ lang, title: null, codec: null, forced: false, index: 0 });
    const picked = async (sub: CarriedTracks['sub']) => {
      inMpv = [];
      commands.length = 0;
      const set = opens({ subtitle: 2, subtitles: files }, { sub, files: [] }, [], []);
      await vi.waitFor(() => expect(inMpv).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 20));
      return set('sid').includes('2');
    };
    expect(await picked(wish('de'))).toBe(true);
    expect(await picked(wish('en'))).toBe(false);
    expect(await picked('no')).toBe(false);
  });

  it('leave the number of a stream chosen for its subtitles to its own files: the viewer’s come after them', async () => {
    const set = opens({ subtitle: 1, subtitles: [{ url: 'https://media.example.org/en.srt', title: 'English', lang: 'en' }] }, { files: [{ kind: 'sub', path: '/films/mine.srt' }] }, [], []);
    await vi.waitFor(() => expect(commands).toContainEqual(['sub-add', ['/films/mine.srt', 'auto']]));
    expect(commands.findIndex(([name]) => name === 'async')).toBeLessThan(commands.findIndex(([name]) => name === 'sub-add'));
    expect(set('sid')).toEqual(['no', '1']);
  });

  it('go back after the numbered files of the stream before too, and a file of sound waits for none', async () => {
    const mine = { lang: null, title: 'mine', codec: null, forced: false, index: 0 };
    opens({ subtitle: 1, subtitles: [{ url: 'https://media.example.org/en.srt', title: 'English', lang: 'en' }] }, { sub: mine, files: [{ kind: 'sub', path: '/films/mine.srt' }, { kind: 'audio', path: '/films/mine.mka' }] }, [], []);
    expect(commands).toContainEqual(['audio-add', ['/films/mine.mka', 'auto']]);
    expect(commands).not.toContainEqual(['sub-add', ['/films/mine.srt', 'auto']]);
    await vi.waitFor(() => expect(commands).toContainEqual(['sub-add', ['/films/mine.srt', 'auto']]));
    expect(commands.findIndex(([name]) => name === 'async')).toBeLessThan(commands.findIndex(([name]) => name === 'sub-add'));
  });

  it('give way to what was picked while the stream was on its way', () => {
    const set = opens({ subtitle: { lang: 'en' }, picked: { sub: 'no' } }, { files: [] }, [], [track(1, 'en', { selected: true })]);
    expect(set('sid')).toEqual(['no']);
  });

  it('give way to the plugin’s words where this stream has no such track', () => {
    const set = opens({ audio: { lang: 'en' } }, { audio: { lang: 'ru', title: null, codec: 'aac', forced: false, index: 1 }, files: [] }, [track(1, 'fr', { selected: true }), track(2, 'en')], []);
    expect(set('aid')).toEqual(['2']);
  });
});
