/**
 * What this player plays as it is (`player.capabilities()`): so that a plugin of a media server can ask
 * for the file itself instead of a transcode the server would make for a player that needs one.
 *
 * **Coarse, and the same on every machine.** It is what the player's own libmpv and FFmpeg decode, not a
 * survey of the computer: no graphics card, no display, no system, nothing a plugin could tell one viewer
 * from another by. A film a slow machine cannot keep up with still plays from the same file; that is the
 * viewer's to judge, not the plugin's to be told. The names are FFmpeg's, which media servers use too.
 *
 * Given with `player.open` (`grants.ts`): it is a question asked on the way to opening a film, and says
 * nothing a plugin that may open films could not find out by opening one.
 *
 * Pure.
 */

export interface Capabilities {
  /** Video codecs, by FFmpeg's names. 8 and 10 bits. */
  video: readonly string[];
  audio: readonly string[];
  /** Containers, by their usual extension. */
  containers: readonly string[];
  /** Streams cut into segments that it follows, besides a plain file over HTTP. */
  streams: readonly string[];
  /** Kinds of HDR it shows, tone-mapped to the screen where the screen is not HDR. Dolby Vision: profiles 5 and 8. */
  hdr: readonly string[];
  /** Subtitles inside the film, and those a plugin hands over as files (`Film.subtitles`: text ones). */
  subtitles: readonly string[];
  /** The largest picture it decodes, in pixels. */
  maxResolution: { width: number; height: number };
}

export const CAPABILITIES: Capabilities = deepFreeze({
  video: ['h264', 'hevc', 'av1', 'vp9', 'vp8', 'mpeg2video', 'mpeg4', 'vc1', 'prores'],
  audio: ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'alac', 'ac3', 'eac3', 'dts', 'truehd', 'pcm'],
  containers: ['mkv', 'mp4', 'mov', 'webm', 'ts', 'm2ts', 'avi', 'ogg'],
  streams: ['hls'],
  hdr: ['hdr10', 'hdr10+', 'hlg', 'dolbyvision'],
  subtitles: ['srt', 'ass', 'ssa', 'vtt', 'pgs', 'vobsub', 'dvbsub'],
  maxResolution: { width: 7680, height: 4320 },
});

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') for (const inner of Object.values(value)) deepFreeze(inner);
  return Object.freeze(value);
}

/** A copy for one plugin: what crosses to an isolate is its own. */
export const capabilitiesCopy = (): Capabilities => JSON.parse(JSON.stringify(CAPABILITIES)) as Capabilities;
