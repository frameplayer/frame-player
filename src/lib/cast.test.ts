/**
 * AirPlay's ladder is the Cast one with AVFoundation's edits, and every edit is
 * a way for the wrong answer to be silent: WebM offered as playable is a black
 * screen, an HEVC MP4 sent as it is plays only if its tag happens to be `hvc1`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

let props: Record<string, string> = {};

vi.mock('tauri-plugin-libmpv-api', () => ({
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async () => undefined),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));

import {
  airplayAudioSource,
  airplayVerdict,
  castVerdict,
  deviceIsVideoCapable,
  deviceKind,
  type TvDevice,
} from './cast.svelte';
import { player, type Track } from './player.svelte';
import { prepareSound } from './cast/prepare';
import { prepareAirPlayCopy } from './cast/airplay';
import { copyIsPrivate, markPrivateCopy, recordPrepared, session } from './cast/state.svelte';
import { invoke } from '@tauri-apps/api/core';

function file(video: string, audio: string) {
  props = { 'video-format': video, 'audio-codec-name': audio };
}

beforeEach(() => {
  props = {};
  player.filePath = null;
  player.tracksOf = null;
  player.audioTracks = [];
  player.pictureTracks = 0;
});

/// A sound file open in the player: its tracks read, with a cover or without.
function song(path: string, codec: string, cover: string | null) {
  props = { 'video-format': cover ?? '', 'audio-codec-name': codec };
  player.filePath = path;
  player.tracksOf = path;
  player.pictureTracks = 0;
  player.audioTracks = [{ id: 1, selected: true, secondary: false, label: '', lang: null, title: null, codec, forced: false, external: false, sampleRate: 44_100 } as unknown as Track];
}

describe('a sound file', () => {
  it('plays an AAC M4A as it is, the cover no picture to refuse', async () => {
    song('/m/loop.m4a', 'aac', 'mjpeg');
    expect(await castVerdict('/m/loop.m4a')).toEqual({ kind: 'direct', transcodeAudio: false });
    expect(await airplayVerdict('/m/loop.m4a')).toEqual({ kind: 'direct', transcodeAudio: false });
  });

  it('is copied or re-encoded, never refused', async () => {
    song('/m/a.mka', 'flac', null);
    expect(await castVerdict('/m/a.mka')).toMatchObject({ kind: 'prepare', transcodeAudio: false, sound: { ext: 'flac', codec: 'copy' } });
    song('/m/a.wma', 'wmav2', null);
    expect(await castVerdict('/m/a.wma')).toMatchObject({ kind: 'prepare', transcodeAudio: true, sound: { ext: 'm4a', codec: 'aac' } });
    song('/m/a.m4a', 'alac', null);
    expect(await castVerdict('/m/a.m4a')).toMatchObject({ kind: 'prepare', transcodeAudio: true, sound: { ext: 'flac', codec: 'flac' } });
  });

  it('cuts out a track other than the first, which the receiver would not pick', async () => {
    song('/m/book.m4b', 'aac', null);
    player.audioTracks = [
      { ...player.audioTracks[0], id: 1, selected: false },
      { ...player.audioTracks[0], id: 2, selected: true },
    ];
    expect(await castVerdict('/m/book.m4b')).toMatchObject({ kind: 'prepare', transcodeAudio: false, sound: { ext: 'm4a', codec: 'copy' }, track: { id: 2 } });
  });

  it('plans from the codec of the track it carries, not the decoder that has not followed yet', async () => {
    song('/m/two.mka', 'flac', null);
    player.audioTracks = [
      { ...player.audioTracks[0], id: 1, selected: false },
      { ...player.audioTracks[0], id: 2, selected: true, codec: 'aac' },
    ];
    expect(await castVerdict('/m/two.mka')).toMatchObject({ kind: 'prepare', sound: { ext: 'm4a', codec: 'copy' }, track: { id: 2 } });
  });

  it('copies the track its plan was made for, though another is picked before the copy starts', async () => {
    song('/m/book.m4b', 'aac', null);
    player.audioTracks = [
      { ...player.audioTracks[0], id: 1, selected: false },
      { ...player.audioTracks[0], id: 2, selected: true },
    ];
    const plan = await castVerdict('/m/book.m4b');
    player.audioTracks = player.audioTracks.map((tr) => ({ ...tr, selected: tr.id === 1 }));
    if (plan.kind !== 'prepare' || !plan.sound) throw new Error('a sound copy was planned');
    const called = vi.mocked(invoke);
    called.mockClear();
    called.mockImplementationOnce(async () => '/cache/copy');
    expect(await prepareSound('/m/book.m4b', plan.sound, plan.track)).toBe('/cache/copy');
    expect(called).toHaveBeenCalledWith('cast_prepare_cached', expect.objectContaining({ path: '/m/book.m4b', audioIndex: 1 }));
  });

  it('copies an external track, which the receiver could not find in the file', async () => {
    song('/m/book.m4a', 'aac', null);
    player.audioTracks = [
      { ...player.audioTracks[0], id: 1, selected: false },
      { ...player.audioTracks[0], id: 2, selected: true, external: true, path: '/m/book.ru.m4a' } as unknown as Track,
    ];
    expect(await castVerdict('/m/book.m4a')).toMatchObject({ kind: 'prepare', transcodeAudio: false, sound: { ext: 'm4a', codec: 'copy' }, track: { external: true } });
  });
  it('keeps a copy of a private external track private, and lets it go when another replaces it', () => {
    markPrivateCopy('/cache/private-ru');
    expect(copyIsPrivate('/cache/private-ru', false)).toBe(true);
    expect(copyIsPrivate('/cache/public', false)).toBe(false);
    session.preparedPath = null;
    session.preparedHidden = false;
    session.discarded = [];
    recordPrepared('/cache/private-ru', false);
    expect(session.preparedHidden).toBe(true);
    // No session is active here, so the copy replaced is forgotten at once rather than queued.
    const called = vi.mocked(invoke);
    called.mockClear();
    recordPrepared('/cache/public', false);
    expect(session.preparedHidden).toBe(false);
    expect(called).toHaveBeenCalledWith('cast_forget_prepared', { path: '/cache/private-ru' });
  });

  it('takes nothing from a track list still left from the previous file', async () => {
    song('/m/new.flac', 'flac', null);
    player.tracksOf = '/m/old.m4a';
    player.audioTracks = [{ ...player.audioTracks[0], id: 2, selected: true, external: true, path: '/m/old.ru.m4a' } as unknown as Track];
    const called = vi.mocked(invoke);
    called.mockClear();
    called.mockImplementationOnce(async () => '/cache/new');
    expect(await prepareAirPlayCopy('/m/new.flac')).toBe('/cache/new');
    expect(called).toHaveBeenCalledWith('cast_prepare_cached', expect.objectContaining({ path: '/m/new.flac', audioIndex: 0 }));
    called.mockClear();
    called.mockImplementationOnce(async () => '/cache/new2');
    expect(await prepareSound('/m/new.flac', { ext: 'flac', codec: 'flac' })).toBe('/cache/new2');
    expect(called).toHaveBeenCalledWith('cast_prepare_cached', expect.objectContaining({ path: '/m/new.flac', audioIndex: 0 }));
  });

  it('prepares an external track from its own file, and refuses one without a file', async () => {
    song('/m/book.m4a', 'aac', null);
    const ext = { ...player.audioTracks[0], id: 2, selected: true, external: true, path: '/m/book.ru.m4a' } as unknown as Track;
    const called = vi.mocked(invoke);
    called.mockClear();
    called.mockImplementationOnce(async () => '/cache/ru');
    expect(await prepareSound('/m/book.m4a', { ext: 'm4a', codec: 'copy' }, ext)).toBe('/cache/ru');
    expect(called).toHaveBeenCalledWith('cast_prepare_cached', expect.objectContaining({ path: '/m/book.ru.m4a', audioIndex: 0 }));
    await expect(prepareSound('/m/book.m4a', { ext: 'm4a', codec: 'copy' }, { ...ext, path: null } as unknown as Track)).rejects.toThrow();
  });
});

describe('airplayVerdict', () => {
  it('plays an H.264/AAC MP4 as it is', async () => {
    file('h264', 'aac');
    expect(await airplayVerdict('/f/a.mp4')).toEqual({ kind: 'direct', transcodeAudio: false });
    expect(await airplayVerdict('/f/a.MOV')).toEqual({ kind: 'direct', transcodeAudio: false });
  });

  it('always prepares HEVC, even in an MP4, for the hvc1 tag', async () => {
    file('hevc', 'eac3');
    expect(await airplayVerdict('/f/a.mp4')).toMatchObject({ kind: 'prepare', transcodeAudio: false });
  });

  it('refuses VP9 where the Cast ladder takes it', async () => {
    file('vp9', 'opus');
    expect((await airplayVerdict('/f/a.webm')).kind).toBe('refuse');
    expect((await castVerdict('/f/a.webm')).kind).toBe('direct');
  });

  it('transcodes audio AVFoundation lacks, keeps FLAC', async () => {
    file('h264', 'dts');
    expect(await airplayVerdict('/f/a.mkv')).toMatchObject({ kind: 'prepare', transcodeAudio: true });
    file('h264', 'opus');
    expect(await airplayVerdict('/f/a.mp4')).toMatchObject({ kind: 'prepare', transcodeAudio: true });
    file('h264', 'flac');
    expect(await airplayVerdict('/f/a.mp4')).toEqual({ kind: 'direct', transcodeAudio: false });
  });

  it('repacks MKV and refuses what nothing can repack', async () => {
    file('h264', 'aac');
    expect(await airplayVerdict('/f/a.mkv')).toMatchObject({ kind: 'prepare', transcodeAudio: false });
    expect((await airplayVerdict('/f/a.rmvb')).kind).toBe('refuse');
  });

  it('takes the extension from the basename, not a dotted folder', async () => {
    file('h264', 'aac');
    expect((await airplayVerdict('/f/Season.1/episode')).kind).toBe('refuse');
  });
});

describe('deviceKind', () => {
  const base = { key: 'k', name: 'n', model: '', ip: '10.0.0.2' };
  const castHalf = (model: string, video: boolean | null) => ({
    id: 'c', name: 'n', model, ip: '10.0.0.2', port: 8009, video,
  });
  const dlnaHalf = (mimes: string[]) => ({
    id: 'd', name: 'n', model: '', ip: '10.0.0.2', control_url: '', rendering_url: null, mimes,
  });
  const tv = (d: Partial<TvDevice>): TvDevice => ({ ...base, ...d });

  it('calls a Cast receiver without video out a speaker', () => {
    const nest = tv({ cast: castHalf('Google Nest Mini', false) });
    expect(deviceIsVideoCapable(nest)).toBe(false);
    expect(deviceKind(nest)).toBe('speaker');
  });

  it('keeps a sweep-found receiver, which said nothing, a screen', () => {
    expect(deviceKind(tv({ cast: castHalf('', null) }))).toBe('tv');
  });

  it('knows a Chromecast or Google TV by its own name', () => {
    expect(deviceKind(tv({ cast: castHalf('Chromecast', true) }))).toBe('box');
    expect(deviceKind(tv({ cast: castHalf('Google TV Streamer', true) }))).toBe('box');
    expect(deviceKind(tv({ cast: castHalf('BRAVIA 4K VH2', true) }))).toBe('tv');
  });

  it('reads a renderer by what it accepts', () => {
    expect(deviceKind(tv({ dlna: dlnaHalf(['audio/mpeg', 'audio/flac']) }))).toBe('speaker');
    expect(deviceKind(tv({ dlna: dlnaHalf(['video/mp4']) }))).toBe('tv');
  });

  it('lets a renderer with video outvote a Cast half without it', () => {
    const both = tv({ cast: castHalf('', false), dlna: dlnaHalf(['video/mp4']) });
    expect(deviceKind(both)).toBe('tv');
  });
});

describe('airplayAudioSource', () => {
  const tr = (id: number, codec: string, extra: Partial<Track> = {}): Track => ({
    id,
    selected: false,
    secondary: false,
    label: `t${id}`,
    lang: null,
    title: null,
    codec,
    forced: false,
    external: false,
    path: null,
    channels: 2,
    ...extra,
  });

  it('addresses an embedded track among the embedded ones only', () => {
    const dub = tr(1, 'aac', { external: true, path: '/r/dub.mka', lang: 'rus' });
    const list = [dub, tr(2, 'eac3', { channels: 6 }), tr(3, 'dts', { channels: 8 })];
    // The external dub sits first in mpv's list but is no stream of the film.
    expect(airplayAudioSource(list[2], list)).toMatchObject({ file: null, index: 1, transcode: true, channels: 8 });
    expect(airplayAudioSource(list[1], list)).toMatchObject({ file: null, index: 0, transcode: false });
  });

  it('takes a dub from its own file, with its language', () => {
    const dub = tr(1, 'aac', { external: true, path: '/r/dub.mka', lang: 'rus' });
    expect(airplayAudioSource(dub, [dub])).toMatchObject({ file: '/r/dub.mka', index: 0, lang: 'rus', transcode: false });
  });

  it('refuses an external track with no file behind it', () => {
    const lost = tr(1, 'aac', { external: true, path: null });
    expect(airplayAudioSource(lost, [lost])).toBeNull();
  });
});
