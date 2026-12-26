/**
 * A sound file sent to a receiver, apart from a film's ladder: its containers are not a film's and
 * a cover is not a picture to refuse. Three answers, pure: the file as it is; the track **copied**
 * into a container the receiver plays; or **re-encoded**, a lossless source to FLAC (Cast) or ALAC
 * (AirPlay), any other to AAC 256k. Never asked about: it is fast, and cached. A shape the host's
 * ffmpeg cannot write it writes as AAC or a copy in an MP4.
 */

import type { SoundOut } from '$host/cast';

export type SoundReceiver = 'cast' | 'airplay';

/// The shape of a sound copy: the container, and the track copied or re-encoded into it.
export type SoundShape = Pick<SoundOut, 'ext' | 'codec'>;

/// What a receiver plays as it is: codec (FFmpeg's name) → its containers. Cast is the Default
/// Media Receiver's list, AirPlay what AVFoundation opens.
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

/// A codec the receiver decodes, in a container it does not open: copied into this one. AirPlay
/// takes FLAC in an MP4.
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

/// The most a Cast receiver takes of a lossless track (a Nest speaker, a Chromecast Audio); above
/// it the track is re-encoded.
const CAST_MAX_RATE = 96_000;

/// Codecs that lose nothing, re-encoded into one that loses nothing either.
const LOSSLESS = ['alac', 'flac', 'ape', 'wavpack', 'tta', 'tak', 'truehd', 'mlp', 'shorten', 'mp4als'];

function lossless(codec: string): boolean {
  return LOSSLESS.includes(codec) || codec.startsWith('pcm_') || codec.startsWith('dsd_');
}

/// `null` when the receiver plays the file as it is, else the copy to make. An unknown codec
/// becomes AAC, which every receiver plays. `rate`: the sample rate, 0 when not known.
export function soundPlan(codec: string, ext: string, receiver: SoundReceiver, rate = 0): SoundShape | null {
  const c = codec.toLowerCase();
  if (DIRECT[receiver][c]?.includes(ext.toLowerCase()) && !tooFine(c, receiver, rate)) return null;
  return soundCopy(c, receiver, rate);
}

/// A lossless track finer than a Cast receiver takes, or of an unknown rate: re-encoded to FLAC,
/// whose filter holds it to 96 kHz and loses nothing below that.
function tooFine(codec: string, receiver: SoundReceiver, rate: number): boolean {
  return receiver === 'cast' && (rate <= 0 || rate > CAST_MAX_RATE) && lossless(codec);
}

/// The copy for this codec, even where the file would play as it is: a receiver given the file
/// plays its first track, so any other is cut out.
export function soundCopy(codec: string, receiver: SoundReceiver, rate = 0): SoundShape {
  const c = codec.toLowerCase();
  if (tooFine(c, receiver, rate)) return { ext: 'flac', codec: 'flac' };
  const into = COPY_INTO[receiver][c];
  if (into) return { ext: into, codec: 'copy' };
  if (c && lossless(c)) return receiver === 'cast' ? { ext: 'flac', codec: 'flac' } : { ext: 'm4a', codec: 'alac' };
  return { ext: 'm4a', codec: 'aac' };
}

/// A re-encode of a stream whose codec is only a guess: never a copy, which would carry whatever
/// the stream really is.
export function soundEncode(guess: string, receiver: SoundReceiver): SoundShape {
  const c = guess.toLowerCase();
  if (c && lossless(c)) return receiver === 'cast' ? { ext: 'flac', codec: 'flac' } : { ext: 'm4a', codec: 'alac' };
  return { ext: 'm4a', codec: 'aac' };
}

/// The shape as the issue report says it: "copied into FLAC", "AAC in M4A".
export function soundText(shape: SoundShape): string {
  return shape.codec === 'copy' ? `copied into ${shape.ext}` : `${shape.codec} in ${shape.ext}`;
}
