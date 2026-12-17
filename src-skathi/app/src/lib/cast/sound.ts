/**
 * A sound file sent to a receiver — a song, an album, an audiobook — decided apart from a film's
 * ladder, because nothing in that ladder fits it: the containers are not a film's, a cover is not a
 * picture to refuse, and the film's sound rung (E-AC-3 in an MP4 with a video stream) is a
 * television's format, not a speaker's.
 *
 * Three answers, pure, so tested: the file as it is, when the receiver plays its codec in its
 * container; the track **copied** into a container the receiver does play (seconds, nothing lost);
 * or **re-encoded** — a lossless source to a lossless format (FLAC for Cast, ALAC for AirPlay), any
 * other to AAC 256k. Never asked: encoding sound runs far faster than it plays, a lossless source
 * loses nothing, and the copy is cached like the film rung's. A shape the host's ffmpeg cannot write
 * (version 2's Windows build lists its encoders and muxers) it writes as AAC or a copy in an MP4.
 */

import type { SoundOut } from '$host/cast';

export type SoundReceiver = 'cast' | 'airplay';

/// The shape of a sound copy: the container, and the track copied or re-encoded into it.
export type SoundShape = Pick<SoundOut, 'ext' | 'codec'>;

/// What a receiver plays as it is: codec (mpv's / FFmpeg's name) → the containers it takes it in.
/// Cast is the Default Media Receiver's list (a Nest speaker's included); AirPlay is what
/// AVFoundation opens, the set every Apple receiver shares.
const DIRECT: Record<SoundReceiver, Record<string, readonly string[]>> = {
  cast: {
    aac: ['m4a', 'm4b', 'mp4'],
    mp3: ['mp3'],
    flac: ['flac'],
    opus: ['ogg', 'oga', 'opus', 'webm', 'weba'],
    vorbis: ['ogg', 'oga', 'webm', 'weba'],
    pcm_s16le: ['wav'],
    pcm_s24le: ['wav'],
    pcm_u8: ['wav'],
  },
  airplay: {
    aac: ['m4a', 'm4b', 'mp4'],
    alac: ['m4a', 'm4b', 'mp4'],
    mp3: ['mp3'],
    pcm_s16le: ['wav'],
    pcm_s24le: ['wav'],
    pcm_s16be: ['aif', 'aiff'],
    pcm_s24be: ['aif', 'aiff'],
  },
};

/// A codec the receiver decodes, in a container it does not open (an MKA, a raw ADTS stream, an
/// MP4 named otherwise): the track copied into its own container. AirPlay takes FLAC in an MP4,
/// as the film's copy already gives it (`AIRPLAY_AUDIO_COPY`).
const COPY_INTO: Record<SoundReceiver, Record<string, SoundOut['ext']>> = {
  cast: {
    aac: 'm4a',
    mp3: 'mp3',
    flac: 'flac',
    opus: 'ogg',
    vorbis: 'ogg',
    pcm_s16le: 'wav',
    pcm_s24le: 'wav',
    pcm_u8: 'wav',
  },
  airplay: {
    aac: 'm4a',
    alac: 'm4a',
    flac: 'm4a',
    mp3: 'mp3',
    pcm_s16le: 'wav',
    pcm_s24le: 'wav',
  },
};

/// The most a Cast receiver takes of a lossless track (FLAC up to 96 kHz on a Nest speaker or a
/// Chromecast Audio): above it the track is re-encoded, which brings it down (the host's `aformat`).
const CAST_MAX_RATE = 96_000;

/// Codecs that lose nothing, re-encoded into one that loses nothing either.
const LOSSLESS = ['alac', 'flac', 'ape', 'wavpack', 'tta', 'tak', 'truehd', 'mlp', 'shorten', 'mp4als'];

function lossless(codec: string): boolean {
  return LOSSLESS.includes(codec) || codec.startsWith('pcm_') || codec.startsWith('dsd_');
}

/// The answer for a sound file: `null` when the receiver plays it as it is, else the copy to make.
/// An unknown codec is re-encoded to AAC, which every receiver plays. `rate`: the track's sample rate
/// (0 when not known).
export function soundPlan(codec: string, ext: string, receiver: SoundReceiver, rate = 0): SoundShape | null {
  const c = codec.toLowerCase();
  if (DIRECT[receiver][c]?.includes(ext.toLowerCase()) && !tooFine(c, receiver, rate)) return null;
  return soundCopy(c, receiver, rate);
}

/// A lossless track finer than a Cast receiver takes, or one whose rate is not known (`0`): neither
/// sent as it is nor copied, but re-encoded to FLAC, whose filter holds it to 96 kHz — losing
/// nothing at or below that, where a copy of an unknown rate could cache a 192 kHz track as it is.
function tooFine(codec: string, receiver: SoundReceiver, rate: number): boolean {
  return receiver === 'cast' && (rate <= 0 || rate > CAST_MAX_RATE) && lossless(codec);
}

/// The copy for this codec, even where the file would play as it is: a track other than the file's
/// first has to be cut out of it, since a receiver given the file plays the first.
export function soundCopy(codec: string, receiver: SoundReceiver, rate = 0): SoundShape {
  const c = codec.toLowerCase();
  if (tooFine(c, receiver, rate)) return { ext: 'flac', codec: 'flac' };
  const into = COPY_INTO[receiver][c];
  if (into) return { ext: into, codec: 'copy' };
  if (c && lossless(c)) return receiver === 'cast' ? { ext: 'flac', codec: 'flac' } : { ext: 'm4a', codec: 'alac' };
  return { ext: 'm4a', codec: 'aac' };
}

/// A re-encode of a stream whose codec is only a guess (the decoder's, with no track list to say
/// which stream it is): never a copy, which would carry whatever the stream really is; lossless
/// to lossless when the guess is, AAC otherwise — under the rate filter either way.
export function soundEncode(guess: string, receiver: SoundReceiver): SoundShape {
  const c = guess.toLowerCase();
  if (c && lossless(c)) return receiver === 'cast' ? { ext: 'flac', codec: 'flac' } : { ext: 'm4a', codec: 'alac' };
  return { ext: 'm4a', codec: 'aac' };
}

/// The shape as the issue report says it: "copied into FLAC", "AAC in M4A".
export function soundText(shape: SoundShape): string {
  return shape.codec === 'copy' ? `copied into ${shape.ext}` : `${shape.codec} in ${shape.ext}`;
}
