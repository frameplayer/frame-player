/**
 * The exact frame under a resting cursor: the viewer's choice of three.
 *
 * - `auto`: the host measures the first rests on each kind of file (the time to the exact frame,
 *   and dropped frames meanwhile) and keeps the verdict; where it is "off" the preview keeps the
 *   storyboard's frame.
 * - `always`: the exact frame on every file, whatever the verdict.
 * - `off`: the storyboard's frame only; the host's preview core is never opened.
 */

export type ExactMode = 'auto' | 'always' | 'off';

export const EXACT_MODES: readonly ExactMode[] = ['auto', 'always', 'off'];

/** What a viewer who never chose gets. */
export const EXACT_MODE_DEFAULT: ExactMode = 'off';

/** The host's answer to a rest over a kind of file whose verdict is "off" (preview_verdict.rs `AUTO_OFF`). */
export const AUTO_OFF = 'auto: the exact frame is off for this kind of file';
/** The start of the host's rejection that is one rest's failure, not the file's (preview_verdict.rs `TRANSIENT`). */
export const TRANSIENT = 'this hover: ';

/**
 * Auto's limit on the time to the exact frame, ms (preview_verdict.rs `DEFAULT_LIMIT_MS`,
 * `LIMIT_MS`). The host keeps the measured time, not the answer, so moving the limit needs no new
 * measurement.
 */
export const EXACT_LIMIT_DEFAULT = 200;
export const EXACT_LIMIT_MIN = 100;
export const EXACT_LIMIT_MAX = 1000;
export const EXACT_LIMIT_STEP = 50;

/** The stored limit, held to the setting's range and step; anything unreadable is the default. */
export function parseExactLimit(raw: string | null): number {
  try {
    const saved = raw ? (JSON.parse(raw) as { limitMs?: unknown } | null) : null;
    const ms = saved?.limitMs;
    if (typeof ms === 'number' && Number.isFinite(ms))
      return Math.min(EXACT_LIMIT_MAX, Math.max(EXACT_LIMIT_MIN, Math.round(ms / EXACT_LIMIT_STEP) * EXACT_LIMIT_STEP));
  } catch {
    // corrupt entry: the default
  }
  return EXACT_LIMIT_DEFAULT;
}

/**
 * The stored choice: `{ mode }`, or an older `{ exact: boolean }`, where `true` is `always` and
 * `false` was the default. The entry is written only by the setting's controls, so a stored `mode`,
 * `auto` included, is somebody's choice and is kept.
 */
export function parseExactPrefs(raw: string | null): ExactMode {
  if (!raw) return EXACT_MODE_DEFAULT;
  try {
    const saved = JSON.parse(raw) as { mode?: unknown; exact?: unknown } | null;
    if (typeof saved?.mode === 'string' && (EXACT_MODES as readonly string[]).includes(saved.mode)) return saved.mode as ExactMode;
    if (saved?.exact === true) return 'always';
  } catch {
    // corrupt entry: the default
  }
  return EXACT_MODE_DEFAULT;
}

/** Whether a rejection of the host's `previewFrame` is Auto's "off" rather than a failure. */
export function isAutoOff(e: unknown): boolean {
  const text = e instanceof Error ? e.message : String(e);
  return text.includes(AUTO_OFF);
}

/** Whether a rejection of the host's `previewFrame` fails this rest only: the next rest asks the core again. */
export function isTransient(e: unknown): boolean {
  const text = e instanceof Error ? e.message : String(e);
  return text.includes(TRANSIENT);
}
