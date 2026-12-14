/**
 * When the start screen gives mpv's memory back, and in which way: the pure
 * half of `mpv-idle.svelte.ts`.
 *
 * mpv that has played keeps what it needed for the film after the film is
 * closed: its graphics device and the memory the driver holds for it, the
 * window-sized drawables, the last file's packets. `unloadPlayer` (session.ts)
 * ends it, and the next open creates another, as the first open did.
 */

export interface UnloadPlan {
  /// `mpv`: the render context and mpv itself. `context`: the render context
  /// alone, a variant kept to measure the first against.
  what: 'mpv' | 'context';
  /// How long the start screen stands first.
  afterMs: number;
}

/// `FPUI_GLASS_MPV_UNLOAD`: `off`, `<seconds>` or `context:<seconds>`. Anything
/// else, nothing included, is the default.
export function unloadPlan(spec: string, fallback: UnloadPlan | null): UnloadPlan | null {
  const s = spec.trim();
  if (s === 'off') return null;
  const context = s.startsWith('context:');
  const digits = context ? s.slice('context:'.length) : s;
  const seconds = Number(digits);
  if (digits.trim() === '' || !Number.isFinite(seconds) || seconds < 0) return fallback;
  return { what: context ? 'context' : 'mpv', afterMs: seconds * 1000 };
}

/// What stands between the start screen and mpv having nothing to do. Every
/// field is a reason to keep it: something plays, is being opened, or is
/// likely to be in a moment.
export interface MpvUse {
  file: boolean;
  opening: boolean;
  torrent: boolean;
  choosing: boolean;
  onboarding: boolean;
  casting: boolean;
  settings: boolean;
  room: boolean;
}

export function mpvIdle(ready: boolean, startScreen: boolean, use: MpvUse): boolean {
  return ready && startScreen && !Object.values(use).some(Boolean);
}

/// Somebody asked for mpv this recently: an open may still be on its way to it
/// (the durations of a drop's audio, a look at the folder) with nothing yet to
/// show for it in `MpvUse`.
export const WANTED_MS = 5000;

/// How much longer to wait, 0 to unload now.
export function unloadIn(now: number, wantedAt: number): number {
  return Math.max(0, wantedAt + WANTED_MS - now);
}
