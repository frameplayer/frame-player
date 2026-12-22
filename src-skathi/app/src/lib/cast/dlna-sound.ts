/**
 * Which sound a DLNA renderer is given re-encoded (pure).
 *
 * A renderer takes a container it lists without looking at the sound inside, so a film with DTS on a
 * set that has no DTS decoder plays its picture in silence and reports nothing. These are the codecs
 * (FFmpeg's names, which mpv's track list reports) a television's own player commonly lacks — many
 * sets have dropped DTS, few have ever had TrueHD or Blu-ray/DVD PCM — each with the words a
 * renderer's Sink list would carry if it did decode them. A renderer that lists one is believed;
 * one that does not is given the track as AC-3 (`castDlnaSoundCopy`).
 */
const UNSURE: Record<string, RegExp | null> = {
  dts: subtype(['dts']),
  truehd: subtype(['mlp', 'truehd']),
  mlp: subtype(['mlp', 'truehd']),
  pcm_bluray: null,
  pcm_dvd: null,
};

/// A word as a whole token of a MIME subtype (`audio/vnd.dts`, `audio/x-dts`, `audio/vnd.dts.hd`,
/// `audio/vnd.dolby.mlp`) — never inside another word: AAC's `audio/x-adts` is not DTS. Anchored, and
/// each part bounded by the next `/`: the field is the renderer's, of any length, and is scanned once.
function subtype(words: string[]): RegExp {
  return new RegExp(`^[^/]*/(?:[^/]*[.+-])?(?:${words.join('|')})(?:[.+;-]|$)`);
}

/// The codecs of `UNSURE` this renderer does not list (`mimes`: its Sink list's MIME types).
export function codecsToEncode(mimes: readonly string[]): string[] {
  const listed = mimes.map((m) => m.toLowerCase());
  return Object.keys(UNSURE).filter((codec) => {
    const words = UNSURE[codec];
    return !words || !listed.some((m) => words.test(m));
  });
}

/// The film's own sound tracks that the renderer would play in silence: the codecs of `tracks` (an
/// external track never goes to a renderer) among `codecsToEncode`. Empty: the file goes as it is.
export function dlnaSoundCodecs(tracks: readonly { codec: string | null; external?: boolean }[], mimes: readonly string[]): string[] {
  const encode = codecsToEncode(mimes);
  const found = tracks.filter((tr) => !tr.external && tr.codec && encode.includes(tr.codec)).map((tr) => tr.codec as string);
  return [...new Set(found)];
}
