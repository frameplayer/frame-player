/**
 * A sound file is never refused, and every answer it gets is one the receiver plays: a wrong
 * "as it is" is a speaker that stays silent, a wrong copy a container it cannot open.
 */

import { describe, expect, it } from 'vitest';

import { soundCopy, soundEncode, soundPlan } from './sound';

describe('soundPlan', () => {
  it('sends what the receiver plays as it is', () => {
    expect(soundPlan('aac', 'm4a', 'cast')).toBeNull();
    expect(soundPlan('mp3', 'MP3', 'cast')).toBeNull();
    expect(soundPlan('flac', 'flac', 'cast', 44_100)).toBeNull();
    expect(soundPlan('opus', 'opus', 'cast')).toBeNull();
    expect(soundPlan('pcm_s16le', 'wav', 'cast', 48_000)).toBeNull();
    expect(soundPlan('alac', 'm4a', 'airplay')).toBeNull();
    expect(soundPlan('pcm_s16be', 'aiff', 'airplay')).toBeNull();
  });

  it('copies a codec the receiver plays out of a container it does not open', () => {
    expect(soundPlan('aac', 'aac', 'cast')).toEqual({ ext: 'm4a', codec: 'copy' });
    expect(soundPlan('flac', 'mka', 'cast', 96_000)).toEqual({ ext: 'flac', codec: 'copy' });
    expect(soundPlan('opus', 'mka', 'cast')).toEqual({ ext: 'ogg', codec: 'copy' });
    // A lossless track of an unknown rate is re-encoded for Cast, whose filter holds it to 96 kHz.
    expect(soundPlan('flac', 'mka', 'cast')).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundPlan('flac', 'flac', 'cast')).toEqual({ ext: 'flac', codec: 'flac' });
    // AirPlay takes FLAC in an MP4, not in its own container.
    expect(soundPlan('flac', 'flac', 'airplay')).toEqual({ ext: 'm4a', codec: 'copy' });
  });

  it('re-encodes the rest: lossless to lossless, anything else to AAC', () => {
    expect(soundPlan('alac', 'm4a', 'cast')).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundPlan('ape', 'ape', 'cast')).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundPlan('pcm_f32le', 'wav', 'cast')).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundPlan('dsd_lsbf_planar', 'dsf', 'cast')).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundPlan('wavpack', 'wv', 'airplay')).toEqual({ ext: 'm4a', codec: 'alac' });
    expect(soundPlan('wmav2', 'wma', 'cast')).toEqual({ ext: 'm4a', codec: 'aac' });
    expect(soundPlan('opus', 'opus', 'airplay')).toEqual({ ext: 'm4a', codec: 'aac' });
    expect(soundPlan('', 'xyz', 'cast')).toEqual({ ext: 'm4a', codec: 'aac' });
  });
});

describe('a lossless track above 96 kHz', () => {
  it('is re-encoded for Cast, which takes FLAC up to 96 kHz, and goes as it is to AirPlay', () => {
    expect(soundPlan('flac', 'flac', 'cast', 192_000)).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundPlan('flac', 'flac', 'cast', 96_000)).toBeNull();
    expect(soundPlan('pcm_s24le', 'wav', 'cast', 192_000)).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundCopy('flac', 'cast', 176_400)).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundPlan('alac', 'm4a', 'airplay', 192_000)).toBeNull();
    // Lossy codecs are not held to it: none of them goes above 96 kHz.
    expect(soundPlan('aac', 'm4a', 'cast', 192_000)).toBeNull();
  });
});

describe('soundCopy', () => {
  it('makes a copy even of a file that would play as it is', () => {
    expect(soundCopy('aac', 'cast')).toEqual({ ext: 'm4a', codec: 'copy' });
    expect(soundCopy('mp3', 'airplay')).toEqual({ ext: 'mp3', codec: 'copy' });
  });
});

describe('soundEncode', () => {
  it('never copies on a guess: lossless to lossless, anything else to AAC', () => {
    expect(soundEncode('flac', 'cast')).toEqual({ ext: 'flac', codec: 'flac' });
    expect(soundEncode('alac', 'airplay')).toEqual({ ext: 'm4a', codec: 'alac' });
    expect(soundEncode('aac', 'cast')).toEqual({ ext: 'm4a', codec: 'aac' });
    expect(soundEncode('', 'airplay')).toEqual({ ext: 'm4a', codec: 'aac' });
  });
});
