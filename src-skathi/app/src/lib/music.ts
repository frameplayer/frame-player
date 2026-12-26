/**
 * The pure end of playing an audio file; the state is `audio-screen.svelte.ts`.
 *
 * An album plays in the natural order of its file names, unless the tags settle the whole order:
 * every file numbered, no two the same. Anything less (singles all tagged track 1, one file without
 * a tag) is a guess, and the names are a better one.
 */

/// `[disc, track]`, as `audio_track_numbers` answers; null where there is none.
export type TrackNumber = [number, number] | null;

/// Natural order, the way a file manager sorts: "ep2" before "ep10".
export const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function albumOrder(
  paths: readonly string[],
  numbers: readonly TrackNumber[],
  name: (path: string) => string,
): string[] {
  const byName = [...paths].sort((a, b) => naturalOrder.compare(name(a), name(b)));
  if (numbers.length !== paths.length) return byName;
  const keyed: { path: string; disc: number; track: number }[] = [];
  const seen = new Set<string>();
  for (const [i, path] of paths.entries()) {
    const n = numbers[i];
    if (!n) return byName;
    const key = `${n[0]}/${n[1]}`;
    if (seen.has(key)) return byName;
    seen.add(key);
    keyed.push({ path, disc: n[0], track: n[1] });
  }
  return keyed.sort((a, b) => a.disc - b.disc || a.track - b.track).map((k) => k.path);
}

/// The lyric line as the audio screen shows it. mpv can report an `.lrc` line twice over after a
/// seek right at the opening, so a repeated line is collapsed.
export function lyricLine(text: string): string {
  const lines = text.split('\n').map((l) => l.trim());
  return lines.filter((l, i) => l !== '' && l !== lines[i - 1]).join('\n');
}
