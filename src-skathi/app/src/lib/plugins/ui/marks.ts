/**
 * What a mark and a title's picture show, decided apart from the drawing (`MarkFace`, `Card`, `Poster`).
 *
 * Pure.
 */
import type { Action, Mark, Tone } from './schema';

/** A fact's colour is its meaning, in the theme's words for it. */
const INK: Record<Exclude<Tone, 'normal'>, string> = {
  muted: 'var(--fg3)',
  accent: 'var(--accent-text)',
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  error: 'var(--error)',
};

/** The colour of a tone; `plain` is an ordinary fact's, which depends on what it stands on. */
export const inkOf = (tone: Tone | undefined, plain: string): string => (tone && tone !== 'normal' ? INK[tone] : plain);

/** A star is yellow where the plugin gave no tone: what a viewer expects of a rating. Its text stays ordinary. */
export const yellowStar = (mark: Mark): boolean => mark.icon === 'star' && mark.tone === undefined;

/** The least of a progress line that is seen, in per cent, as on a card. */
const LEAST = 2;

/** Over a title's picture: the tick of one seen to the end, else how far it was watched, in per cent. */
export function seenOf(progress: number | undefined, watched: boolean | undefined): { tick: boolean; line: number | null } {
  if (watched) return { tick: true, line: null };
  return { tick: false, line: progress ? Math.max(LEAST, progress * 100) : null };
}

/** Whether a press of it is sent. */
export const pressable = (action: Action): boolean => !action.busy && !action.disabled;
