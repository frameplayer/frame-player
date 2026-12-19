import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MediaListing, type NowPlaying, type RemoteCommand } from './media-listing';

/// `navigator.mediaSession` as Skathi answers it: a rate of zero and a position past the end are refused.
class Session {
  metadata: { title: string; artist: string; album: string; artwork: { src: string }[] } | null = null;
  playbackState = 'none';
  position: MediaPositionState | undefined;
  handlers = new Map<string, (d: { seekTime?: number }) => void>();
  setActionHandler(action: string, handler: ((d: { seekTime?: number }) => void) | null) {
    if (handler) this.handlers.set(action, handler);
    else this.handlers.delete(action);
  }
  setPositionState(state?: MediaPositionState) {
    if (state && (state.playbackRate === 0 || state.position! > state.duration!)) throw new TypeError();
    this.position = state;
  }
}

const film: NowPlaying = {
  playing: true, title: 'Film', duration: 100, position: 10, rate: 1, paused: false, next: false,
  previous: false, audio: false, artist: null, album: null, artwork: null,
};
const song: NowPlaying = { ...film, title: 'Song', audio: true, artist: 'Band', album: 'LP', artwork: '/music/a.mp3' };
const nothing: NowPlaying = { ...film, playing: false, title: '', duration: 0, position: 0, rate: 0, paused: true };

let session: Session;
let heard: RemoteCommand[];
let turns: { then: () => void; at: number }[];
let clock: number;
let covers: { path: string; answer: (bytes: ArrayBuffer) => void }[];
let listing: MediaListing;

/// Everything due by now runs.
const turn = () => {
  const due = turns.filter((t) => t.at <= clock);
  turns = turns.filter((t) => t.at > clock);
  for (const t of due) t.then();
};
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  vi.stubGlobal('MediaMetadata', class {
    constructor(init: object) {
      Object.assign(this, init);
    }
  });
  session = new Session();
  heard = [];
  turns = [];
  clock = 0;
  covers = [];
  listing = new MediaListing({
    session: session as unknown as MediaSession,
    emit: (c) => heard.push(c),
    readCover: (path) => new Promise((answer) => covers.push({ path, answer })),
    later: (then, ms) => {
      const t = { then, at: clock + ms };
      turns.push(t);
      return () => void (turns = turns.filter((o) => o !== t));
    },
    now: () => clock,
  });
});

describe('the listing in the system media controls', () => {
  it('asks nothing of the system before there is something to list', () => {
    listing.report(nothing);
    expect(turns).toHaveLength(0);
  });

  it('writes in a turn of its own, the last report only', () => {
    listing.report(film);
    listing.report({ ...film, title: 'Next film' });
    expect(session.metadata).toBeNull();
    expect(turns).toHaveLength(1);
    turn();
    expect(session.metadata?.title).toBe('Next film');
    expect(session.playbackState).toBe('playing');
    expect(session.position).toEqual({ duration: 100, position: 10, playbackRate: 1 });
  });

  it('offers next and previous only where the queue has them, and a seek only with a length', () => {
    listing.report({ ...film, next: true });
    turn();
    expect([...session.handlers.keys()].sort()).toEqual(['nexttrack', 'pause', 'play', 'seekto', 'stop']);
    listing.report({ ...film, previous: true, duration: 0 });
    turn();
    expect([...session.handlers.keys()].sort()).toEqual(['pause', 'play', 'previoustrack', 'stop']);
    expect(session.position).toBeUndefined();
  });

  it('hands the commands to the page', () => {
    listing.report({ ...film, next: true, previous: true });
    turn();
    for (const action of ['play', 'pause', 'stop', 'nexttrack', 'previoustrack']) session.handlers.get(action)!({});
    session.handlers.get('seekto')!({ seekTime: 42 });
    expect(heard).toEqual([
      { command: 'play' }, { command: 'pause' }, { command: 'pause' }, { command: 'next' }, { command: 'previous' },
      { command: 'seek', position: 42 },
    ]);
  });

  it('keeps a paused position still, at a rate the system takes', () => {
    listing.report({ ...film, paused: true, rate: 0 });
    clock = 60_000;
    turn();
    expect(session.playbackState).toBe('paused');
    expect(session.position).toEqual({ duration: 100, position: 10, playbackRate: 1 });
  });

  it('stands still, not paused, while playback waits for data', () => {
    listing.report({ ...film, rate: 0 });
    clock = 60_000;
    turn();
    expect(session.playbackState).toBe('playing');
    expect(session.position?.position).toBe(10);
    expect(session.position?.playbackRate).toBeLessThan(0.01);
  });

  it('adds the cover when it is read, where playback is by then', async () => {
    listing.report({ ...song, rate: 2 });
    turn();
    expect(session.metadata).toMatchObject({ title: 'Song', artist: 'Band', album: 'LP', artwork: [] });
    clock = 5000;
    covers[0].answer(new ArrayBuffer(4));
    await settle();
    turn();
    expect(session.metadata?.artwork[0].src).toMatch(/^blob:/);
    expect(session.position?.position).toBe(20);
    // The same file reported again reads nothing.
    listing.report(song);
    turn();
    expect(covers).toHaveLength(1);
    expect(session.metadata?.artwork).toHaveLength(1);
    // Never past the end.
    listing.report({ ...song, position: 99 });
    clock += 5000;
    turn();
    expect(session.position?.position).toBe(100);
  });

  it('drops a cover that came after the listing stopped naming its file', async () => {
    listing.report(song);
    turn();
    listing.report({ ...film, title: 'Frame Player' });
    covers[0].answer(new ArrayBuffer(4));
    await settle();
    turn();
    expect(session.metadata).toMatchObject({ title: 'Frame Player', artist: '', album: '', artwork: [] });
  });

  it('writes a drag along the seekbar twice a second, and its end', () => {
    const written: (number | undefined)[] = [];
    const set = session.setPositionState.bind(session);
    session.setPositionState = (state) => {
      set(state);
      written.push(state?.position);
    };
    const paused = { ...film, paused: true, rate: 0 };
    listing.report(paused);
    turn();
    // The first step after a rest goes out at once.
    clock = 1000;
    for (let step = 0; step <= 30; step++) {
      listing.report({ ...paused, position: 20 + step });
      turn();
      clock += 33;
    }
    clock += 500;
    turn();
    expect(written).toHaveLength(4);
    expect(written[1]).toBe(20);
    expect(written.at(-1)).toBe(50);
  });

  it('does not hold back a pause for a position that waits', () => {
    listing.report(film);
    turn();
    clock = 100;
    listing.report({ ...film, position: 50 });
    turn();
    expect(session.position?.position).toBe(10);
    listing.report({ ...film, position: 50, paused: true, rate: 0 });
    turn();
    expect(session.playbackState).toBe('paused');
    expect(session.position?.position).toBe(50);
    expect(turns).toHaveLength(0);
  });

  it('is taken down with the file', () => {
    listing.report(film);
    turn();
    listing.report(nothing);
    turn();
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe('none');
    expect(session.position).toBeUndefined();
  });
});
