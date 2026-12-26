/** What a mark and a title's picture show, decided apart from the drawing (`MarkFace`, `Card`, `Poster`). Pure. */
import type { Action, Mark, Tone } from './schema';

const INK: Record<Exclude<Tone, 'normal'>, string> = {
  muted: 'var(--fg3)',
  accent: 'var(--accent-text)',
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  error: 'var(--error)',
};

/** `plain` is the color of an ordinary fact, which depends on what it stands on. */
export const inkOf = (tone: Tone | undefined, plain: string): string => (tone && tone !== 'normal' ? INK[tone] : plain);

/** A star is yellow where the plugin gave no tone. Its text stays ordinary. */
export const yellowStar = (mark: Mark): boolean => mark.icon === 'star' && mark.tone === undefined;

/** The least of a progress line that is seen, in percent. */
const LEAST = 2;

/** The tick of one seen to the end, else how far it was watched, in percent. */
export function seenOf(progress: number | undefined, watched: boolean | undefined): { tick: boolean; line: number | null } {
  if (watched) return { tick: true, line: null };
  return { tick: false, line: progress ? Math.max(LEAST, progress * 100) : null };
}

export const pressable = (action: Action): boolean => !action.busy && !action.disabled;
