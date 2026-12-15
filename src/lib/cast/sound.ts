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
 * loses nothing, and the copy is cached like the film rung's.
 */

/// A sound file's copy as `cast_prepare` takes it (`SoundOut` in src-tauri/src/cast/prepare.rs):
/// the container, and the track copied or re-encoded.
export interface SoundOut {
  ext: 'm4a' | 'mp3' | 'flac' | 'ogg' | 'wav';
  codec: 'copy' | 'aac' | 'flac' | 'alac';
  sampleRate?: number;
}

export type SoundReceiver = 'cast' | 'airplay';

/// The shape of a sound copy, before the source's rate is known.
export type SoundShape = Omit<SoundOut, 'sampleRate'>;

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

/// Codecs that lose nothing, re-encoded into one that loses nothing either.
const LOSSLESS = ['alac', 'flac', 'ape', 'wavpack', 'tta', 'tak', 'truehd', 'mlp', 'shorten', 'mp4als'];

function lossless(codec: string): boolean {
  return LOSSLESS.includes(codec) || codec.startsWith('pcm_') || codec.startsWith('dsd_');
}

/// The answer for a sound file: `null` when the receiver plays it as it is, else the copy to make.
/// An unknown codec is re-encoded to AAC, which every receiver plays.
export function soundPlan(codec: string, ext: string, receiver: SoundReceiver): SoundShape | null {
  const c = codec.toLowerCase();
  if (DIRECT[receiver][c]?.includes(ext.toLowerCase())) return null;
  return soundCopy(c, receiver);
}

/// The copy for this codec, even where the file would play as it is: a track other than the file's
/// first has to be cut out of it, since a receiver given the file plays the first.
export function soundCopy(codec: string, receiver: SoundReceiver): SoundShape {
  const c = codec.toLowerCase();
  const into = COPY_INTO[receiver][c];
  if (into) return { ext: into, codec: 'copy' };
  if (c && lossless(c)) return receiver === 'cast' ? { ext: 'flac', codec: 'flac' } : { ext: 'm4a', codec: 'alac' };
  return { ext: 'm4a', codec: 'aac' };
}

/// The shape as the issue report says it: "copied into FLAC", "AAC in M4A".
export function soundText(shape: SoundShape): string {
  return shape.codec === 'copy' ? `copied into ${shape.ext}` : `${shape.codec} in ${shape.ext}`;
}
