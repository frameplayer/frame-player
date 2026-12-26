/**
 * When the start screen gives mpv's memory back, and in which way: the pure half of
 * `mpv-idle.svelte.ts`. After a film mpv keeps its graphics device, window-sized drawables and the
 * last file's packets, so `unloadPlayer` (session.ts) ends it.
 */

export interface UnloadPlan {
  /// `mpv`: the render context and mpv itself. `context`: the render context alone, for measuring.
  what: 'mpv' | 'context';
  /// How long the start screen stands first.
  afterMs: number;
}

/// `FPUI_GLASS_MPV_UNLOAD`: `off`, `<seconds>` or `context:<seconds>`; anything else is the
/// default.
export function unloadPlan(spec: string, fallback: UnloadPlan | null): UnloadPlan | null {
  const s = spec.trim();
  if (s === 'off') return null;
  const context = s.startsWith('context:');
  const digits = context ? s.slice('context:'.length) : s;
  const seconds = Number(digits);
  if (digits.trim() === '' || !Number.isFinite(seconds) || seconds < 0) return fallback;
  return { what: context ? 'context' : 'mpv', afterMs: seconds * 1000 };
}

/// What keeps mpv on the start screen: something plays, is being opened, or is likely to be soon.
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

/// Somebody asked for mpv this recently: an open may be on its way with nothing yet to show in
/// `MpvUse`.
export const WANTED_MS = 5000;

/// How much longer to wait, 0 to unload now.
export function unloadIn(now: number, wantedAt: number): number {
  return Math.max(0, wantedAt + WANTED_MS - now);
}
