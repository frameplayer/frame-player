/** The tracks of a plugin's film when another stream of it takes over: the viewer's own go along, by description. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const commands: unknown[][] = [];
/** The film's tracks as mpv lists them: a file added to it is one more, a slow server's once it has answered. */
let inMpv: { type: string; id: number; lang: string | null; external: boolean; 'external-filename': string | null }[] = [];
const inside = (type: string, id: number, lang: string) => ({ type, id, lang, external: false, 'external-filename': null });
/** What a slow server is waited for by; none answers at once. */
let slow: ((url: string) => Promise<void>) | null = null;
/** A film's file is not opened any more once the next is. */
let load = 0;
/** The file mpv cannot add. */
let refuses: string | null = null;
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async (...args: unknown[]) => {
    commands.push(args);
    const [name, given] = args as [string, string[]];
    const [url, , , lang] = name === 'async' ? given.slice(1) : (given ?? []);
    const what = name === 'async' ? given[0] : name;
    if (what !== 'sub-add' && what !== 'audio-add') return;
    if (url === refuses) throw new Error('not added');
    const type = what === 'sub-add' ? 'sub' : 'audio';
    const mine = load;
    const add = () => void (mine === load && inMpv.push({ type, id: inMpv.filter((one) => one.type === type).length + 1, lang: lang ?? null, external: true, 'external-filename': url }));
    // `async` comes back at once, and the file when it is read.
    if (name === 'async' && slow) void slow(url).then(add);
    else add();
  }),
  getProperty: vi.fn(async (name: string) => {
    if (name === 'path') return player.filePath;
    if (name === 'track-list/count') return inMpv.length;
    const at = /^track-list\/(\d+)\/(type|id|lang|external|external-filename)$/.exec(name);
    return at ? (inMpv[Number(at[1])]?.[at[2] as 'type'] ?? null) : null;
  }),
}));

import { player, type Track } from '$lib/player.svelte';

import { addPluginSource, type CarriedTracks, type PluginSource } from './plugins/sources';
import { namedAgain, restoreTrackChoice, selectSecondTrack, selectTrack, tracksToCarry, viewerAttaches } from './tracks.svelte';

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
  slow = null;
  refuses = null;
  load++;
});

describe('a file opened again', () => {
  it('plays the nameless track picked in it, and its neighbor in the folder does not', () => {
    const list = [track(1, null, { selected: true }), track(2, null)];
    const open = (path: string) => {
      commands.length = 0;
      player.filePath = player.tracksOf = path;
      player.audioTracks = list;
      player.subTracks = [];
      restoreTrackChoice();
      return commands.filter(([name, args]) => name === 'set' && (args as string[])[0] === 'aid').map(([, args]) => (args as string[])[1]);
    };
    expect(open('/films/one.mkv')).toEqual([]);
    selectTrack('audio', list[1]);
    expect(open('/films/one.mkv')).toEqual(['2']);
    expect(open('/films/two.mkv')).toEqual([]);
  });
});

describe('a second subtitle with no name', () => {
  it('goes back into its slot in the file it was picked in, beside the first', () => {
    const list = [track(1, null), track(2, null), track(3, null)];
    player.filePath = player.tracksOf = '/films/two-lines.mkv';
    player.audioTracks = [];
    player.subTracks = list;
    selectTrack('sub', list[0]);
    selectSecondTrack(list[2]);
    commands.length = 0;
    restoreTrackChoice();
    expect(commands).toContainEqual(['set', ['sid', '1']]);
    expect(commands.filter(([, args]) => (args as string[])[0] === 'secondary-sid')).toEqual([['set', ['secondary-sid', '3']]]);
  });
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

  it('take a file that could not be added here on to the next stream', async () => {
    const mine = { kind: 'sub' as const, path: '/films/mine.srt' };
    const sub = { lang: null, title: 'mine', codec: null, forced: false, index: 0 };
    refuses = mine.path;
    opens({}, { sub, files: [mine] }, [], [track(1, 'de', { selected: true })]);
    await vi.waitFor(() => expect(commands).toContainEqual(['sub-add', [mine.path, 'auto']]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tracksToCarry()).toMatchObject({ sub, files: [mine] });
  });

  it('give way to what was picked while the stream was on its way', () => {
    const set = opens({ subtitle: { lang: 'en' }, picked: { sub: 'no' } }, { files: [] }, [], [track(1, 'en', { selected: true })]);
    expect(set('sid')).toEqual(['no']);
  });

  it('give way to the plugin’s words where this stream has no such track', () => {
    const set = opens({ audio: { lang: 'en' } }, { audio: { lang: 'ru', title: null, codec: 'aac', forced: false, index: 1 }, files: [] }, [track(1, 'fr', { selected: true }), track(2, 'en')], []);
    expect(set('aid')).toEqual(['2']);
  });

  describe('while the stream’s own files are read from a slow server', () => {
    const EN = 'https://media.example.org/en.srt';
    const FR = 'https://media.example.org/fr.srt';
    const files = [{ url: EN, title: 'English', lang: 'en' }, { url: FR, title: 'French', lang: 'fr' }];
    const mine = { kind: 'sub' as const, path: '/films/mine.srt' };
    const words = (title: string) => ({ lang: null, title, codec: null, forced: false, index: 0 });
    const read = new Map<string, () => void>();
    const quiet = () => new Promise((resolve) => setTimeout(resolve, 250));
    const urls = () => inMpv.filter((one) => one.type === 'sub').map((one) => one['external-filename']);
    const sid = () => commands.filter(([name, args]) => name === 'set' && (args as string[])[0] === 'sid').map(([, args]) => (args as string[])[1]);
    beforeEach(() => {
      read.clear();
      slow = (url) => new Promise((resolve) => read.set(url, resolve));
    });

    it('a sound file of theirs that arrives first is not taken for one of them: each number stays the stream’s', async () => {
      opens({ subtitle: 2, subtitles: files }, { files: [{ kind: 'audio', path: '/films/mine.mka' }, mine] }, [], []);
      await quiet();
      expect(inMpv.map((one) => one.type)).toEqual(['audio']);
      expect([...read.keys()]).toEqual([EN]);
      read.get(EN)!();
      await vi.waitFor(() => expect(read.has(FR)).toBe(true));
      expect(urls()).toEqual([EN]);
      read.get(FR)!();
      await vi.waitFor(() => expect(urls()).toEqual([EN, FR, mine.path]));
      expect(sid()).toEqual(['no', '2']);
    });

    it('go on to the next stream with the choice made for them, though this one never got them', async () => {
      const wish = words('mine');
      opens({ subtitle: 1, subtitles: files }, { sub: wish, files: [mine] }, [], [track(1, 'de', { selected: true })]);
      await quiet();
      expect(urls()).toEqual([]);
      expect(tracksToCarry()).toMatchObject({ sub: wish, files: [mine] });
      // Before its tracks are read too.
      player.tracksOf = null;
      expect(tracksToCarry()).toEqual({ sub: wish, files: [mine] });
      player.tracksOf = URL;
      // Until something newer is picked; the file goes along all the same.
      selectTrack('sub', null);
      // The list still ticks the one before.
      expect(tracksToCarry()).toMatchObject({ sub: 'no', files: [mine] });
      player.subTracks = [track(1, 'de')];
      expect(tracksToCarry()).toMatchObject({ sub: 'no', files: [mine] });
      read.get(EN)!();
      await vi.waitFor(() => expect(read.has(FR)).toBe(true));
      read.get(FR)!();
      await vi.waitFor(() => expect(urls()).toContain(mine.path));
      await quiet();
      // There, and taken off by the viewer: not brought back.
      player.subTracks = [track(1, 'de')];
      expect(tracksToCarry().files).toEqual([]);
    });

    it('a variant chosen again shows what it named once that is there, over a track picked meanwhile', async () => {
      for (const [between, set] of [[() => {}, false], [() => namedAgain(), true]] as const) {
        inMpv = [inside('sub', 1, 'de')];
        commands.length = 0;
        load++;
        opens({ subtitle: 2, subtitles: files.slice(0, 1) }, { files: [] }, [], [track(1, 'de', { selected: true })]);
        await quiet();
        selectTrack('sub', null);
        between();
        read.get(EN)!();
        await vi.waitFor(() => expect(urls()).toContain(EN));
        await quiet();
        expect(sid().includes('2')).toBe(set);
      }
      expect(namedAgain()).toBe(false);
    });

    it('a file of sound the viewer attaches leaves the numbered subtitle to come', async () => {
      opens({ subtitle: 1, subtitles: files.slice(0, 1) }, { files: [] }, [], []);
      await quiet();
      viewerAttaches('audio');
      read.get(EN)!();
      await vi.waitFor(() => expect(sid()).toContain('1'));
    });
  });
});
