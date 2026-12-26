import { beforeEach, describe, expect, it, vi } from 'vitest';

// What a room's message makes this player do about a plugin's film: whose key is asked of the plugin, and when.
// The plugin, the wire's socket and mpv are pretended; `$effect` does not run in a test,
// so what hangs on one (the verdict, the set-up's end, a changed answer) is not here.

type Handlers = { timeline: (next: Timeline, fromSelf: boolean) => void; room: (welcome: boolean) => void };
let handlers: Handlers;
const published: Timeline[] = [];
vi.mock('./wire.svelte', async (orig) => {
  const real = await orig<typeof import('./wire.svelte')>();
  return {
    ...real,
    initWire: (h: Handlers) => void (handlers = h),
    publish: vi.fn((next: Timeline) => void published.push(next)),
    publishContent: vi.fn((content: ContentRef) => void published.push({ content } as Timeline)),
  };
});
const properties: [string, unknown][] = [];
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => {}),
  setProperty: vi.fn(async (name: string, value: unknown) => void properties.push([name, value])),
}));
// It imports a component of Skathi's, which Node does not have.
vi.mock('../overlays.svelte', () => ({ overlays: { room: false } }));
vi.mock('../osd.svelte', async (orig) => ({ ...(await orig<typeof import('../osd.svelte')>()), showOsd: vi.fn() }));

import { demo } from '../demo.svelte';
import type { Attempt } from '../latest';
import { player } from '../player.svelte';
import { playlist } from '../playlist.svelte';
import { queuedRef } from '../queue-ref';
import { setRoomAnswer } from '../plugins/room-share.svelte';
import { addPluginSource, setActivePlugins, setPluginOpener, type PluginSource } from '../plugins/sources';
import { initSync, openRoomFilm, showOwnToRoom, sync, syncNoteFileLoaded, syncNoteLoadFailed } from './apply.svelte';
import { emptyTimeline, type ContentRef, type Timeline } from './protocol';
import { wire } from './wire.svelte';

const ID = 'org.example.shelf';
const shown = (key: string, duration = 1400): ContentRef => ({
  kind: 'hidden', film: { title: `Episode ${key}`, duration, by: 'Shelf', open: { plugin: ID, source: 's', key } },
});
const asks: { ref: string; run: Attempt; press: boolean; room: boolean; done: (how: 'opened' | 'failed' | 'overtaken') => void }[] = [];
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
let rev = 0;
async function says(content: ContentRef | null, over: Partial<Timeline> = {}) {
  wire.timeline = { ...emptyTimeline(), content, rev: ++rev, by: 'host', paused: true, ...over };
  handlers.timeline(wire.timeline, false);
  await settle();
}
async function leave() {
  wire.phase = 'off';
  wire.timeline = emptyTimeline();
  wire.elsewhere = false;
  wire.identifying = false;
  handlers.room(false);
  await settle();
}
/** A film of the plugin's, as mpv has it once it is loaded. */
function plays(key: string, duration = 1400) {
  const url = `https://media.example.org/${key}.mkv`;
  addPluginSource({ plugin: ID, source: 's', key, url, title: `Episode ${key}`, by: 'Shelf', group: '', shareable: true, session: 1, options: '', start: { pos: 0, dur: 0, resumed: false } } as unknown as PluginSource);
  player.filename = `${key}.mkv`;
  player.filePath = url;
  player.duration = duration;
  return url;
}
const member = (id: string) => ({ id, name: id, ready: true });

initSync();

beforeEach(async () => {
  demo.on = false;
  await leave();
  player.filename = null;
  player.filePath = null;
  player.duration = 0;
  player.paused = false;
  setActivePlugins([ID]);
  setRoomAnswer(ID, true);
  setPluginOpener((ref, run, press, room) => new Promise((done) => asks.push({ ref, run: run as Attempt, press: press ?? true, room: room ?? false, done })));
  wire.phase = 'joined';
  wire.me = 'me';
  wire.host = 'host';
  wire.hostOnly = false;
  wire.waiting = [];
  wire.members = [member('me'), member('host')];
  asks.length = published.length = properties.length = 0;
});

describe('a plugin’s film of the room', () => {
  it('is asked of the plugin at a press, and the next one by itself', async () => {
    await says(shown('1'));
    expect(asks).toEqual([]);
    expect(sync.unopenable).not.toBeNull();
    openRoomFilm();
    expect(asks).toMatchObject([{ ref: `plugin://${ID}/s/1`, press: true, room: true }]);
    asks[0].done('opened');
    await settle();
    await says(shown('2'));
    expect(asks[1]).toMatchObject({ ref: `plugin://${ID}/s/2`, press: false, room: true });
  });

  it('is not asked of the plugin because a file of the viewer’s own failed', async () => {
    await says(shown('1'));
    const back = syncNoteLoadFailed('/films/broken.mkv');
    expect(back).not.toBeNull();
    back?.();
    await settle();
    expect(asks).toEqual([]);
    expect(sync.unopenable).not.toBeNull();
  });

  it('is let go of when the room is left, or moves on, while the plugin answers', async () => {
    await says(shown('1'));
    openRoomFilm();
    expect(asks[0].run.stale).toBe(false);
    await says({ kind: 'file', title: 'A film', duration: 5400, size: 1, hash: 'h' });
    expect(asks[0].run.stale).toBe(true);
    await says(shown('1'));
    openRoomFilm();
    await leave();
    expect(asks[1].run.stale).toBe(true);
    // The answer that comes late is no leave for the plugin in the next room.
    asks[1].done('opened');
    await settle();
    wire.phase = 'joined';
    await says(shown('2'));
    expect(asks).toHaveLength(2);
  });

  it('does not take the film before it to its place, nor pass for it', async () => {
    await says(shown('1'));
    plays('1');
    await syncNoteFileLoaded();
    await settle();
    // As the page's effect has it, and a while after the load.
    sync.match = 'exact';
    const now = performance.now();
    const later = vi.spyOn(performance, 'now').mockReturnValue(now + 60_000);
    await says(shown('1'), { paused: true });
    expect(properties).toContainEqual(['pause', true]);
    // Another plugin's film, as long: nothing here is it, until the viewer presses.
    setActivePlugins([ID, 'org.example.other']);
    properties.length = 0;
    const other: ContentRef = { kind: 'hidden', film: { title: 'Other', duration: 1400, by: 'Other', open: { plugin: 'org.example.other', source: 's', key: '9' } } };
    player.paused = false;
    await says(other, { paused: true, position: 900 });
    later.mockRestore();
    expect(asks).toEqual([]);
    expect(properties).toEqual([]);
  });

  it('that was hidden and is shown again as another episode is opened', async () => {
    await says(shown('1'));
    plays('1');
    await syncNoteFileLoaded();
    await settle();
    await says({ kind: 'hidden' });
    await says(shown('2'));
    expect(asks).toMatchObject([{ ref: `plugin://${ID}/s/2`, press: false }]);
  });
});

describe('what the viewer lets a room be told', () => {
  it('is read again when a film kept to oneself is shown after all', async () => {
    await says({ kind: 'file', title: 'A film', duration: 5400, size: 1, hash: 'h' });
    sync.unopenable = null;
    const src = plays('1');
    sync.own = { ref: shown('1'), src };
    wire.elsewhere = true;
    setRoomAnswer(ID, false);
    await showOwnToRoom();
    expect(published.map((p) => p.content)).toEqual([{ kind: 'hidden' }]);
  });
});

describe('a queue of the driver’s, of two torrents', () => {
  const [A, B] = ['a'.repeat(40), 'b'.repeat(40)];
  const url = (hash: string) => `http://127.0.0.1:5000/t/${hash}/0/film.mkv`;
  const entry = (path: string, index: number) => ({ index, path, title: path, named: false });
  async function plays(hash: string, before: string[], after: string[]) {
    Object.assign(player, { filename: 'film.mkv', filePath: url(hash), duration: 1400 });
    playlist.before = before.map((h, i) => entry(queuedRef(h, 0), -2 - i));
    playlist.entries = [entry(url(hash), 0)];
    playlist.after = after.map((h, i) => entry(queuedRef(h, 0), -9 - i));
    await syncNoteFileLoaded();
    await settle();
  }
  const last = () => published.at(-1)?.content as { infoHash?: string } | undefined;

  it('takes the room along to the next one, and asks about one further on', async () => {
    const C = 'c'.repeat(40);
    await plays(A, [], [B, C]);
    expect(last()?.infoHash).toBe(A);
    await says(published.at(-1)!.content);
    await plays(B, [A], [C]);
    expect(last()?.infoHash).toBe(B);
    expect(sync.asking).toBe(false);
    await says(published.at(-1)!.content);
    await plays(A, [], [B, C]);
    await says(published.at(-1)!.content);
    published.length = 0;
    await plays(C, [A, B], []);
    expect(published).toEqual([]);
    expect(sync.asking).toBe(true);
  });
});
