/// The window height onboarding is opened at, so that nothing is resized in view.
///
/// The panel's own measure (`heights` in Onboarding.svelte) comes only with the first layout, so the
/// tallest step is measured beforehand and kept here: per system, per language, and on Windows per
/// scale of the display. `makeRoom` still asks for what a number here is short of. To measure again:
/// the `room` step of FPUI_GLASS_SEQ prints the panel's box.
import type { Locale } from './i18n.svelte';

export type System = 'macos' | 'windows';

/// The panel, border to border, CSS px: `other` (the tallest, for a scale not measured), and by the
/// display's scale where one was measured. macOS at 2x: the done step with its switch for the default
/// app is the tallest in Russian and English, the look step in Chinese. Windows at 100 to 300 %: the
/// look step; the height is the scale's, since boxes land on device pixels.
type Row = { other: number } & Record<number, number>;
const MACOS: Record<Locale, Row> = { ru: { other: 619 }, en: { other: 565 }, zh: { other: 539 } };
const WINDOWS: Row = { other: 539, 1.25: 536.8, 1.5: 536.7, 1.75: 536, 2.25: 537.3, 2.5: 538 };
/// Russian on Windows: the look step's "Size" row wraps, 23.3 px more at 150 % (measured). The other
/// scales as theirs plus 24: a fraction left over makes the panel a little short of the window
/// rather than resized in view.
const WINDOWS_RU: Row = Object.fromEntries(Object.entries(WINDOWS).map(([k, v]) => [k, v + 24])) as Row;
WINDOWS_RU[1.5] = 560;
const PANEL: Record<System, Record<Locale, Row>> = {
  macos: MACOS,
  windows: { ru: WINDOWS_RU, en: WINDOWS, zh: WINDOWS },
};

/// Above the panel: the title bar and its gap. Under it: the gap, and the tallest control bar's reach
/// (the bar's style is chosen here, and must not need another height). Both hold on either system:
/// on Windows the panel begins at 49.6 to 50, the tallest bar reaches 119 (125 %) to 122 (100 %).
const ABOVE = 50;
const GAP = 10;
const BAR = 122;
/// A fraction of a device pixel at 125 % or 150 % must not become a scrollbar.
const SLACK = 2;

/// The inner height that shows every step whole, in CSS px.
export function onboardingHeight(system: System, locale: Locale, scale: number): number {
  const row = PANEL[system][locale];
  return ABOVE + (row[Math.round(scale * 100) / 100] ?? row.other) + GAP + BAR + SLACK;
}

/**
 * The frame to open at: the window's own, taller if it is short of `inner` and no taller than the work
 * area, about its own middle and inside that area. `null` when there is nothing to change. Physical px.
 */
export function openingFrame(
  now: { x: number; y: number; w: number; h: number },
  innerH: number,
  inner: number,
  area: { x: number; y: number; w: number; h: number } | null,
): { x: number; y: number; w: number; h: number } | null {
  const short = Math.ceil(inner - innerH);
  if (short <= 0) return null;
  const h = area ? Math.min(now.h + short, area.h) : now.h + short;
  if (h <= now.h) return null;
  let y = now.y - Math.round((h - now.h) / 2);
  if (area) y = Math.max(area.y, Math.min(y, area.y + area.h - h));
  return { x: now.x, y, w: now.w, h };
}
