/**
 * The variants of the plugin's film that plays (`Film.variants`), as the audio menu shows them: a translation or a
 * cut its service keeps as a stream of its own. Choosing one is `chooseVariant` (`playback.svelte.ts`).
 *
 * A leaf: the control bar asks it whether there is an audio menu to offer.
 */
import { cast } from '../cast/state.svelte';
import { wire } from '../sync/wire.svelte';

import type { FilmVariant } from './sources';

class FilmVariants {
  list = $state.raw<readonly FilmVariant[]>([]);
  /** The one that plays; null when its plugin did not say. */
  now = $state<string | null>(null);
}

export const filmVariants = new FilmVariants();

export function showVariants(list: readonly FilmVariant[] | undefined, now: string | null | undefined): void {
  filmVariants.list = list ?? [];
  filmVariants.now = now ?? null;
}

/**
 * Whether one stream may take over from another here: not while a television plays, which is given its film once,
 * nor in a room, where a film opened again is a question put to everybody in it.
 */
export const mayHandOver = (): boolean => !cast.active && wire.phase === 'off';

/** What the audio menu offers now: something to choose between, where a choice can be carried out. */
export const offeredVariants = (): readonly FilmVariant[] => (filmVariants.list.length > 1 && mayHandOver() ? filmVariants.list : []);
