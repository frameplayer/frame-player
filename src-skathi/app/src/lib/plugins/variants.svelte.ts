/**
 * The variants of the plugin's film that plays (`Film.variants`), as the audio and the subtitle menu show them: a
 * translation or a cut its service keeps as a stream of its own. Choosing one is `chooseVariant`
 * (`playback.svelte.ts`); what the subtitle menu makes of its half is `subtitle-menu.ts`.
 *
 * A leaf: the control bar asks it whether there is an audio menu to offer.
 */
import { cast } from '../cast/state.svelte';
import { wire } from '../sync/wire.svelte';

import { pluginRef, type FilmId, type FilmVariant, type PluginSource, type TrackChoice } from './sources';

class FilmVariants {
  list = $state.raw<readonly FilmVariant[]>([]);
  /** The one that plays; null when its plugin did not say. */
  now = $state<string | null>(null);
  /** What its plugin says of the subtitles of the stream that plays: which is on, and whether it brings files. */
  subtitle = $state.raw<TrackChoice | null>(null);
  files = $state.raw<readonly string[]>([]);
  /** Off was chosen while the stream was on its way: carried out once its tracks are known (`subtitle-choice.svelte.ts`). */
  offKept = $state(false);
  /** The subtitle variant left for this stream by Off. */
  left: string | null = null;
  /** The film they are of, by its reference: another may be on its way to mpv while they are still shown. */
  of: string | null = null;
}

export const filmVariants = new FilmVariants();

export function showVariants(film: (FilmId & Partial<Pick<PluginSource, 'variants' | 'variant' | 'subtitle' | 'subtitles' | 'picked' | 'left'>>) | null): void {
  filmVariants.list = film?.variants ?? [];
  filmVariants.now = film?.variant ?? null;
  filmVariants.subtitle = film?.subtitle ?? null;
  filmVariants.files = film?.subtitles?.map((file) => file.url) ?? [];
  filmVariants.offKept = film?.picked?.sub === 'no';
  filmVariants.left = film?.left ?? null;
  filmVariants.of = film ? pluginRef(film) : null;
}

/** How `playback.svelte.ts` knows of a stream on its way; asked and never kept, so that nothing is held for good. */
let pending: () => boolean = () => false;
export const setSwitchPending = (ask: () => boolean): void => void (pending = ask);

/**
 * Another stream of the film was asked for and does not play yet. Whatever would act on the film by itself waits: the
 * countdown at its end, the credits that lead to the next one, a kept Off.
 */
export const switchPending = (): boolean => pending();

const waiting: (() => void)[] = [];
/** What waited hears that nothing is on its way any more and the film it had goes on. A stream that came loads as any file does. */
export const onSwitchOver = (hear: () => void): void => void waiting.push(hear);
export function switchOver(): void {
  if (!switchPending()) for (const hear of waiting) hear();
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
