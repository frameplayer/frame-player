import { IS_MAC } from '$lib/platform';

/**
 * A mouse wheel's step paid to a box by the page, at the engine's own pace.
 *
 * Skathi (since 0.14.1) glides a notch: 120 ms, easing out, a notch that comes meanwhile added to where the last one was
 * going; a trackpad it moves at once. Where the page moves the box itself (a rail's vertical wheel, the report's
 * log), the engine does nothing, and a notch written whole jumped beside a page that glides.
 */
const GLIDE_MS = 120;

/**
 * Whether a notch glides at all: on Windows. On macOS the glide made a mouse's wheel worse to scroll with (the
 * system's own acceleration already spaces its notches), so there a notch is paid at once, here and in the engine
 * (`setSmoothWheel`, set from the same constant in `routes/+layout.ts`).
 */
export const GLIDES = !IS_MAC;

/**
 * Whether a vertical wheel event is a notch. macOS says (`scrollSource`). Windows does not: there a notch is whole
 * lines of 100/3 px, straight up or down, which what a precision touchpad sends practically never is.
 */
export function isNotch(source: string | null, deltaX: number, deltaY: number): boolean {
  if (source !== null) return source === 'notch';
  const lines = Math.abs(deltaY) * 0.03;
  return deltaX === 0 && lines > 0.9 && Math.abs(lines - Math.round(lines)) < 0.01;
}

type Box = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>;

const calm = () => !GLIDES || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

export class StepGlide<T extends Box = HTMLElement> {
  /// The box on its way, null when none is.
  box: T | null = null;
  private from = 0;
  private to = 0;
  private start = 0;
  /// The last frame's time: a notch between two frames goes on from there, so a burst does not hold the box still.
  private sampled = 0;
  private wrote = 0;
  private frame = 0;

  by(box: T, dy: number): void {
    const now = performance.now();
    const at = box.scrollTop;
    const going = this.box === box && Math.abs(at - this.wrote) <= 1;
    const end = Math.max(0, box.scrollHeight - box.clientHeight);
    this.to = Math.min(end, Math.max(0, (going ? Math.min(this.to, end) : at) + dy));
    this.from = this.wrote = at;
    this.start = going ? this.sampled : now;
    if (!going) this.sampled = now;
    this.box = box;
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  /// Where the box will stand once its notches are paid: asked by what decides on a box being at its end.
  heading(box: T): number {
    return this.box === box && Math.abs(box.scrollTop - this.wrote) <= 1 ? this.to : box.scrollTop;
  }

  stop(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.box = null;
  }

  private tick = () => {
    this.frame = 0;
    const box = this.box;
    if (!box) return;
    // Something else moved it (a trackpad, the keyboard, its scrollbar): it is let go of where it is.
    if (Math.abs(box.scrollTop - this.wrote) > 1) return this.stop();
    const now = performance.now();
    const t = calm() ? 1 : Math.min(1, (now - this.start) / GLIDE_MS);
    this.sampled = now;
    box.scrollTop = t < 1 ? this.from + (this.to - this.from) * t * (2 - t) : this.to;
    this.wrote = box.scrollTop;
    if (t < 1) this.frame = requestAnimationFrame(this.tick);
    else this.box = null;
  };
}
