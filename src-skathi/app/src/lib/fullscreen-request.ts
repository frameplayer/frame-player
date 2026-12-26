/**
 * The fullscreen state the page asked for last, until the window has it.
 *
 * The page's mirror lags the request (what `prepare` waits for comes first), and the window's own
 * answer rewrites it on every resize (`boot.ts`), which in a transition is the state on screen. So
 * a request sets `wanted` before anything waits, a toggle is decided against it, one overtaken by a
 * later one sends nothing, and the resize handler leaves the mirror alone while anything is
 * `pending`.
 *
 * Its I/O is handed in, so the sequence is testable without a window.
 */
export interface FullscreenIo {
  /** The page's mirror (`chrome.fullscreen`). */
  mirror(): boolean;
  setMirror(on: boolean): void;
  /** What has to happen before the window is asked; `null` when nothing does. */
  prepare(): Promise<void> | null;
  /** Ask the window (or the host) for the state. */
  send(on: boolean): Promise<unknown>;
}

export class FullscreenRequests {
  wanted: boolean | null = null;
  private seq = 0;

  constructor(private io: FullscreenIo) {}

  current(): boolean {
    return this.wanted ?? this.io.mirror();
  }

  /** A request has not reached the window yet, or has not been answered. */
  pending(): boolean {
    return this.wanted !== null;
  }

  async request(on: boolean): Promise<void> {
    const seq = ++this.seq;
    this.wanted = on;
    try {
      const waiting = this.io.prepare();
      if (waiting) await waiting;
      if (seq !== this.seq) return;
      this.io.setMirror(on);
      await this.io.send(on);
    } finally {
      if (seq === this.seq) this.wanted = null;
    }
  }
}
