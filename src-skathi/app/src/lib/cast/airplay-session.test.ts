/**
 * An AirPlay start against a host whose loads the test holds back: a load that belongs to a
 * session already replaced neither ends the newer one when it fails nor starts a poll of its own
 * when it succeeds. A file of its own because the start runs only on a Mac.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/platform', () => ({ platform: 'darwin', IS_MAC: true, IS_WINDOWS: false }));

let props: Record<string, string> = {};

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async () => undefined),
}));

type Held = { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void };

const host = vi.hoisted(() => ({ opens: [] as Held[], copies: [] as { resolve: (path: string) => void }[] }));

vi.mock('$host/cast', async (orig) => ({
  ...(await orig<typeof import('$host/cast')>()),
  airplayOpen: vi.fn(() => {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    host.opens.push({ promise, resolve, reject });
    return promise;
  }),
  airplayReplace: vi.fn(async () => undefined),
  castPrepareTracks: vi.fn((args: { probe: boolean }) =>
    args.probe ? Promise.resolve(null) : new Promise<string>((resolve) => host.copies.push({ resolve })),
  ),
  airplaySelect: vi.fn(async () => undefined),
  castPrepareCancel: vi.fn(async () => undefined),
  castConvertStop: vi.fn(async () => undefined),
  castForgetPrepared: vi.fn(async () => undefined),
  transportStatus: vi.fn(async () => null),
  transportControl: vi.fn(async () => undefined),
  transportDisconnect: vi.fn(async () => 0),
}));

import * as hostCast from '$host/cast';

import { history } from '../history.svelte';
import { setLocale } from '../i18n.svelte';
import { player } from '../player.svelte';
import type { Track } from '../player.svelte';
import { airplayFallback, airplaySwitch } from './airplay';
import { endCast } from './handback';
import { castOverAirPlay } from './session';
import { cast, session } from './state.svelte';

const flush = () => new Promise((r) => setTimeout(r, 0));
async function settle() {
  for (let i = 0; i < 20; i++) await flush();
}

beforeEach(async () => {
  setLocale('en');
  props = { 'video-format': 'h264', 'audio-codec-name': 'aac' };
  host.opens.length = 0;
  host.copies.length = 0;
  player.audioTracks = [];
  player.subTracks = [];
  player.filePath = '/f/film.mp4';
  player.timePos = 30;
  player.duration = 600;
  if (cast.active) await endCast({ osd: '', resumeLocal: false });
  vi.clearAllMocks();
});

afterEach(async () => {
  if (cast.active) await endCast({ osd: '', resumeLocal: false });
});

/// Two starts, the second while the first one's load is still held; the second's load is answered.
async function replaced(): Promise<{ first: Promise<boolean>; second: Promise<boolean> }> {
  const first = castOverAirPlay(null);
  await settle();
  expect(host.opens).toHaveLength(1);
  const second = castOverAirPlay(null);
  await settle();
  expect(host.opens).toHaveLength(2);
  host.opens[1].resolve();
  expect(await second).toBe(true);
  return { first, second };
}

describe('an AirPlay load that was superseded', () => {
  it('fails without ending the session that replaced it', async () => {
    const { first } = await replaced();
    const attempt = session.attempt;
    host.opens[0].reject('timed out');
    expect(await first).toBe(false);
    expect(cast.active).toBe(true);
    expect(cast.transport).toBe('airplay');
    expect(session.attempt).toBe(attempt);
    expect(hostCast.transportDisconnect).not.toHaveBeenCalled();
  });

  it('succeeds without taking over the session that replaced it', async () => {
    const { first } = await replaced();
    const poll = session.pollTimer;
    host.opens[0].resolve();
    expect(await first).toBe(false);
    expect(cast.active).toBe(true);
    // The poll is still the replacement's: the old start did not stop it and start one of its own.
    expect(session.pollTimer).toBe(poll);
  });
});

describe('the fallback to the copy and a track switch', () => {
  it('a switch picked while the fallback prepares goes over it: the fallback lets its copy go', async () => {
    history.prefs = { enabled: true, excluded: ['/f'] };
    player.audioTracks = [{ id: 1, label: 'English', selected: true } as unknown as Track, { id: 2, label: 'Russian', selected: false } as unknown as Track];
    const started = castOverAirPlay(null);
    await settle();
    host.opens[0].resolve();
    expect(await started).toBe(true);
    // The receiver reported playing: the window is its remote.
    cast.state = 'playing';
    // The receiver refused the rendition with Russian selected: its copy (the copy carries one track) is being made.
    player.audioTracks = [{ ...player.audioTracks[0], selected: false }, { ...player.audioTracks[1], selected: true }];
    const fallback = airplayFallback(true);
    await settle();
    expect(host.copies).toHaveLength(1);
    // The viewer goes back to English meanwhile, and that copy reaches the receiver first.
    const switched = airplaySwitch({ audio: player.audioTracks[0] });
    await settle();
    host.copies[1].resolve('/c/film-english.mp4');
    await switched;
    expect(session.preparedPath).toBe('/c/film-english.mp4');
    vi.mocked(hostCast.airplayReplace).mockClear();
    host.copies[0].resolve('/c/film-russian.mp4');
    await fallback;
    // The fallback's copy never replaced the switch's, and the switch's is still there.
    expect(hostCast.airplayReplace).not.toHaveBeenCalled();
    expect(session.preparedPath).toBe('/c/film-english.mp4');
    expect(hostCast.castForgetPrepared).not.toHaveBeenCalledWith({ path: '/c/film-english.mp4' });
    expect(hostCast.castForgetPrepared).toHaveBeenCalledWith({ path: '/c/film-russian.mp4' });
    history.prefs = { enabled: true, excluded: [] };
  });

  it('a switch picked while the fallback replaces waits for it, then goes over it', async () => {
    history.prefs = { enabled: true, excluded: ['/f'] };
    player.audioTracks = [{ id: 1, label: 'English', selected: false } as unknown as Track, { id: 2, label: 'Russian', selected: true } as unknown as Track];
    const started = castOverAirPlay(null);
    await settle();
    host.opens[0].resolve();
    expect(await started).toBe(true);
    cast.state = 'playing';
    let replacedF!: () => void;
    vi.mocked(hostCast.airplayReplace).mockClear();
    vi.mocked(hostCast.airplayReplace).mockImplementationOnce(() => new Promise<void>((r) => (replacedF = () => r())));
    const fallback = airplayFallback(true);
    await settle();
    host.copies[0].resolve('/c/film-russian.mp4');
    await settle();
    // The fallback's replace is out; the viewer goes back to English and that copy is ready at once.
    expect(hostCast.airplayReplace).toHaveBeenCalledTimes(1);
    const switched = airplaySwitch({ audio: player.audioTracks[0] });
    await settle();
    host.copies[1].resolve('/c/film-english.mp4');
    await settle();
    // Its replace waits for the fallback's: the host would not keep their order.
    expect(hostCast.airplayReplace).toHaveBeenCalledTimes(1);
    replacedF();
    await fallback;
    await switched;
    expect(hostCast.airplayReplace).toHaveBeenCalledTimes(2);
    expect(session.preparedPath).toBe('/c/film-english.mp4');
    expect(hostCast.castForgetPrepared).not.toHaveBeenCalledWith({ path: '/c/film-english.mp4' });
    expect(hostCast.castForgetPrepared).toHaveBeenCalledWith({ path: '/c/film-russian.mp4' });
    history.prefs = { enabled: true, excluded: [] };
  });
});
