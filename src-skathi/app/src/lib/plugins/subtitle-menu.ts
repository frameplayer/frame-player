/**
 * The subtitle menu of a plugin's film that has subtitle variants (`Film.variants`, `kind: 'subtitle'`): two lists,
 * the streams and the tracks of the stream that plays, in which exactly one entry is chosen and none is there twice.
 *
 * - The variant that plays stands for the one track of its stream its plugin named (`Film.subtitle`), or for the
 *   first: that track has no row of its own. The rest of the stream's tracks are listed.
 * - A stream with no subtitle track of its own, or whose plugin said `subtitle: false`, has its subtitles in the
 *   picture: its variant stands for no track, and is what is chosen while no track is on.
 * - A track that is on is the choice, by its variant's row or its own; with none on it is the picture's, or Off.
 * - The stream that stands for Off (`off`) has no row but Off's.
 *
 * Pure.
 */
import type { FilmVariant } from './sources';

export interface MenuTrack {
  id: number;
  selected: boolean;
}

export interface SubtitleMenu<T extends MenuTrack> {
  /** The variants listed, the one that plays among them; none when there is nothing to choose or to say. */
  rows: readonly FilmVariant[];
  /** The tracks listed under them. */
  tracks: readonly T[];
  /** The one of `rows` that plays, and the track of its stream it stands for. */
  playing: FilmVariant | null;
  track: T | null;
  /** The subtitles of the one that plays are in its picture. */
  inPicture: boolean;
  /** The stream Off leads to from subtitles in the picture. */
  clean: FilmVariant | null;
  /** The one entry that is chosen. */
  chosen: { variant: FilmVariant } | { track: T } | 'off';
}

export function subtitleMenu<T extends MenuTrack>(
  film: { variants: readonly FilmVariant[]; now: string | null; subtitle: unknown; files: boolean },
  tracks: readonly T[],
  by: {
    /** A choice can be carried out here (`mayHandOver`). */
    may: boolean;
    /** The track came with the stream: it is no file of the viewer's. */
    own: (track: T) => boolean;
    /** The one of these the plugin named. */
    named: (own: readonly T[]) => T | undefined;
  },
): SubtitleMenu<T> {
  const listed = film.variants.filter((v) => v.kind === 'subtitle' && !v.off);
  const clean = film.variants.find((v) => v.off) ?? null;
  const at = listed.find((v) => v.id === film.now) ?? null;
  const own = at ? tracks.filter(by.own) : [];
  const burned = !!at && (film.subtitle === false || (!own.length && !film.files));
  // The only one, playing: nothing to choose, but subtitles in the picture are still what is on.
  const rows = by.may && listed.length && (listed.length > 1 || !at || clean || burned) ? listed : [];
  const playing = rows.length ? at : null;
  const inPicture = !!playing && burned;
  const track = playing && !inPicture ? (by.named(own) ?? own[0] ?? null) : null;
  const on = tracks.find((one) => one.selected);
  return {
    rows,
    tracks: track ? tracks.filter((one) => one !== track) : tracks,
    playing,
    track,
    inPicture,
    clean: rows.length ? clean : null,
    chosen: on ? (playing && on === track ? { variant: playing } : { track: on }) : playing && inPicture ? { variant: playing } : 'off',
  };
}
