/**
 * The variants of the plugin's film that plays (`Film.variants`), as the audio and the subtitle menu show them: a
 * translation or a cut its service keeps as a stream of its own. Choosing one is `chooseVariant`
 * (`playback.svelte.ts`); what the subtitle menu makes of its half is `subtitle-menu.ts`.
 *
 * A leaf: the control bar asks it whether there is an audio menu to offer.
 */
import { cast } from '../cast/state.svelte';
import { wire } from '../sync/wire.svelte';

import { pluginRef, type FilmId, type FilmVariant, type TrackChoice } from './sources';

class FilmVariants {
  list = $state.raw<readonly FilmVariant[]>([]);
  /** The one that plays; null when its plugin did not say. */
  now = $state<string | null>(null);
  /** What its plugin says of the subtitles of the stream that plays: which is on, and whether it brings files. */
  subtitle = $state.raw<TrackChoice | null>(null);
  files = $state(false);
  /** The film they are of, by its reference: another may be on its way to mpv while they are still shown. */
  of: string | null = null;
}

export const filmVariants = new FilmVariants();

export function showVariants(film: (FilmId & { variants?: FilmVariant[]; variant?: string | null; subtitle?: TrackChoice | null; subtitles?: readonly unknown[] }) | null): void {
  filmVariants.list = film?.variants ?? [];
  filmVariants.now = film?.variant ?? null;
  filmVariants.subtitle = film?.subtitle ?? null;
  filmVariants.files = !!film?.subtitles?.length;
  filmVariants.of = film ? pluginRef(film) : null;
}

/**
 * Whether one stream may take over from another here: not while a television plays, which is given its film once,
 * nor in a room, where a film opened again is a question put to everybody in it.
 */
export const mayHandOver = (): boolean => !cast.active && wire.phase === 'off';

/** What the audio menu offers now: something other than what plays, where a choice can be carried out. */
export function offeredVariants(): readonly FilmVariant[] {
  const list = filmVariants.list.filter((v) => v.kind !== 'subtitle');
  return list.some((v) => v.id !== filmVariants.now) && mayHandOver() ? list : [];
}
