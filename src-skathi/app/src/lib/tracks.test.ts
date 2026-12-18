/** The tracks of a plugin's film when another stream of it takes over: the viewer's own go along, by description. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const commands: unknown[][] = [];
vi.mock('$host/mpv', async (orig) => ({ ...(await orig<typeof import('$host/mpv')>()), command: vi.fn(async (...args: unknown[]) => void commands.push(args)) }));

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

  it('give way to the plugin’s words where this stream has no such track', () => {
    const set = opens({ audio: { lang: 'en' } }, { audio: { lang: 'ru', title: null, codec: 'aac', forced: false, index: 1 }, files: [] }, [track(1, 'fr', { selected: true }), track(2, 'en')], []);
    expect(set('aid')).toEqual(['2']);
  });
});
