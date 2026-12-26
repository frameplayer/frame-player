/**
 * Which sound a DLNA renderer is given re-encoded (pure). A renderer takes a container it lists
 * without looking at the sound inside, so DTS on a set with no decoder plays in silence and nothing
 * is reported. These are the codecs (FFmpeg's names) a television commonly lacks, each with the
 * words its Sink list would carry if it had them; one that lists none gets the track as AC-3
 * (`castDlnaSoundCopy`).
 */
const UNSURE: Record<string, RegExp | null> = {
  dts: subtype(['dts']),
  truehd: subtype(['mlp', 'truehd']),
  mlp: subtype(['mlp', 'truehd']),
  pcm_bluray: null,
  pcm_dvd: null,
};

/// A word as a whole token of a MIME subtype (`audio/vnd.dts.hd`), never inside another: AAC's
/// `audio/x-adts` is not DTS. Anchored, each part bounded by the next `/`: the field is the
/// renderer's, of any length, and is scanned once.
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

/// The film's own sound tracks the renderer would play in silence. An external track never goes to
/// a renderer. Empty: the file goes as it is.
export function dlnaSoundCodecs(tracks: readonly { codec: string | null; external?: boolean }[], mimes: readonly string[]): string[] {
  const encode = codecsToEncode(mimes);
  const found = tracks.filter((tr) => !tr.external && tr.codec && encode.includes(tr.codec)).map((tr) => tr.codec as string);
  return [...new Set(found)];
}
