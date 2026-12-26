/** The on-screen popup: a "label: value" line, an optional bar under it and an optional smaller line. */

/** `text` as a list is the parts of a line (a track's title and language), drawn with `Parts`. */
export type OsdState = { text: string | readonly string[]; sub?: string; progress?: number };

class Osd {
  current = $state<OsdState | null>(null);
  /**
   * Bumped by every popup. An asynchronous refinement (the position after a
   * keyframe seek) checks it, so it cannot overwrite a newer popup.
   */
  seq = $state(0);
  /**
   * The popup fading out (`.osd.leaving`, Osd.svelte), mounted for `LEAVE_MS`
   * more. Not `current`: what waits for the screen to be free of a popup does
   * not wait for the fade. A `showOsd` meanwhile takes the plate back.
   */
  leaving = $state<OsdState | null>(null);
  /** The plate as laid out, for what has to stand clear of it (SpeedPill.svelte). Null with none mounted. */
  box = $state.raw<OsdPlateBox | null>(null);
}

/** The fade-out's length: the transition of `.osd.leaving` in Osd.svelte. */
export const LEAVE_MS = 150;

const state = new Osd();
let timer: ReturnType<typeof setTimeout> | undefined;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;

/** Retire the current popup into its fade-out. */
function leave() {
  clearTimeout(timer);
  if (!state.current) return;
  state.leaving = state.current;
  state.current = null;
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => (state.leaving = null), LEAVE_MS);
}

/** Current popup, or null. Read from markup. */
export function osd(): OsdState | null {
  return state.current;
}

export interface OsdPlateBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where the popup's plate is, or null. */
export const osdBox = (): OsdPlateBox | null => state.box;

/** An attachment of the plate: keeps `osdBox` while it is mounted. The layout's box, not the scaled one. */
export function measureOsd(el: HTMLElement) {
  const measure = () => {
    state.box = { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
  };
  const resized = new ResizeObserver(measure);
  resized.observe(el);
  return () => {
    resized.disconnect();
    state.box = null;
  };
}

/** The popup on screen, fading out included, and whether it is fading. Read from markup. */
export function osdPlate(): { state: OsdState; leaving: boolean } | null {
  if (state.current) return { state: state.current, leaving: false };
  return state.leaving ? { state: state.leaving, leaving: true } : null;
}

/** Sequence number of the popup on screen right now. */
export function osdSeq(): number {
  return state.seq;
}

/** Take down the popup raised as `seq`, a sticky one with nothing to report, unless it was replaced. */
export function dismissOsd(seq: number) {
  if (state.seq !== seq) return;
  leave();
}

/**
 * Raise a popup, which clears itself after a moment. A `sticky` one, for an
 * operation of unknown length, waits for the next `showOsd`: the caller must
 * always follow it with one, in a `finally` if need be.
 */
export function showOsd(
  text: string | readonly string[],
  opts: { sub?: string; progress?: number; sticky?: boolean } = {},
) {
  clearTimeout(leaveTimer);
  state.leaving = null;
  state.current = { text, sub: opts.sub, progress: opts.progress };
  state.seq++;
  clearTimeout(timer);
  if (!opts.sticky) timer = setTimeout(leave, 1200);
}
