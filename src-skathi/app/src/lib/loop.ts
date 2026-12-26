/**
 * Endless motion (a spinner, a pulse) as a Web Animation that is canceled when its element leaves,
 * never as an `animation: … infinite` rule: Skathi keeps a removed node until the garbage collector
 * lets it go, and its CSS animation has the window draw every frame until it quits. Only
 * `Animation.cancel()` stops it, and the attachment's teardown calls it.
 *
 * Easing goes per keyframe, as a CSS timing function applies per interval.
 */
import type { Attachment } from 'svelte/attachments';

interface LoopOptions {
  /** In milliseconds. */
  duration: number;
  direction?: PlaybackDirection;
  /** `true`: no motion at all under `prefers-reduced-motion: reduce`. A spinner leaves it off: its
   *  motion is the message. */
  calm?: boolean;
}

function reducedMotionQuery(): MediaQueryList | null {
  try {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
  } catch {
    return null;
  }
}

export function reducedMotion(): boolean {
  return reducedMotionQuery()?.matches === true;
}

/** An attachment that runs `keyframes` endlessly on its element and cancels them on teardown. A
 *  `calm` one follows the reduced-motion preference while the element is there. */
export function loop(keyframes: Keyframe[], { duration, direction = 'normal', calm = false }: LoopOptions): Attachment<Element> {
  return (node) => {
    const el = node as HTMLElement;
    if (typeof el.animate !== 'function') return;
    let animation: Animation | null = null;
    const start = () => {
      animation ??= el.animate(keyframes, { duration, direction, iterations: Infinity, easing: 'linear' });
    };
    const stop = () => {
      animation?.cancel();
      animation = null;
    };
    const query = calm ? reducedMotionQuery() : null;
    const follow = () => (query?.matches ? stop() : start());
    follow();
    query?.addEventListener?.('change', follow);
    return () => {
      query?.removeEventListener?.('change', follow);
      stop();
    };
  };
}

export const spin = loop([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 800 });

/** The watch-together panel's, slightly slower. */
export const roomSpin = loop([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 900 });

/** The corner chips' pulse while nothing arrives. */
export const chipPulse = loop(
  [
    { opacity: 0.35, easing: 'ease-in-out' },
    { opacity: 1, offset: 0.5, easing: 'ease-in-out' },
    { opacity: 0.35 },
  ],
  { duration: 1400 },
);

/** A fade to `to` and back: the cast screen's waiting dot and the catalog's skeletons. */
export function fadeTo(to: number, duration: number, calm = false): Attachment<Element> {
  return loop(
    [
      { opacity: 1, easing: 'ease-in-out' },
      { opacity: to, easing: 'ease-in-out' },
    ],
    { duration, direction: 'alternate', calm },
  );
}
