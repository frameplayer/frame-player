/// What a menu in a window of its own is made of, per theme: the ONE place to change it.
///
/// `backdrop`: `acrylic` is the system's blur, which cannot be made weaker. `plate`: how much of the
/// theme's `--plate` covers it, so what decides how much of the film shows through. The worst case is a
/// white picture under the menu: there glass at 0.8 reads #434348 on macOS, and the text levels, a step
/// lighter in a menu (app.css, `.popmenu`), keep 6.8:1 and 5.9:1. Under 0.75 the third falls below
/// 4.5:1. The corner and the shadow are the system's.
import type { PopupBackdrop } from '$host/popup-menu';
import type { Theme } from '$lib/appearance';
import { IS_WINDOWS } from '$lib/platform';

export interface PopupMaterial {
  backdrop: PopupBackdrop;
  plate: number;
}

export const POPUP_MATERIAL: Record<Theme, PopupMaterial> = {
  glass: { backdrop: 'acrylic', plate: 0.8 },
  matte: { backdrop: 'transparent', plate: 1 },
  minimal: { backdrop: 'transparent', plate: 1 },
};

/// A run's material (the driver's `material:` step, dev/menu-drive.ts); null is the theme's.
let tried: PopupMaterial | null = null;
export function tryPopupMaterial(material: PopupMaterial | null): void {
  tried = material;
}

/// The glass plate on Windows, whose acrylic is darker by itself: over a white frame 0.63 reads
/// #434346, as macOS's 0.8 does, and the third level of text keeps the same 5.9:1.
export const WINDOWS_GLASS_PLATE = 0.63;

export function popupMaterial(theme: Theme, windows = IS_WINDOWS): PopupMaterial {
  if (tried) return tried;
  const m = POPUP_MATERIAL[theme] ?? POPUP_MATERIAL.glass;
  return windows && m.backdrop === 'acrylic' ? { ...m, plate: WINDOWS_GLASS_PLATE } : m;
}

/** The red, green and blue of a CSS color written as `#rgb`, `#rrggbb[aa]`, `rgb(…)` or `rgba(…)`. */
export function colorRgb(css: string): [number, number, number] | null {
  const v = css.trim();
  if (v.startsWith('#')) {
    const h = v.slice(1);
    if (!/^[0-9a-f]+$/i.test(h)) return null;
    if (h.length === 3 || h.length === 4) return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16)) as [number, number, number];
    if (h.length === 6 || h.length === 8) return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
    return null;
  }
  const m = /^rgba?\(([^)]*)\)$/i.exec(v);
  if (!m) return null;
  const n = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number);
  return n.length === 3 && n.every((x) => Number.isFinite(x)) ? (n as [number, number, number]) : null;
}

/** The theme's plate color filled to `plate`: the fill of a menu's window. Unreadable: the plate as it is. */
export function plateFill(themePlate: string, plate: number): string {
  const rgb = colorRgb(themePlate);
  if (!rgb) return themePlate.trim();
  return plate >= 1 ? `rgb(${rgb.join(', ')})` : `rgba(${rgb.join(', ')}, ${plate})`;
}

/// One press of an arrow on a picture slider's row, and with Shift.
export const SLIDER_STEP = 1;
export const SLIDER_STEP_BIG = 10;

/** A slider's value after an arrow: left and right by a step, inside the slider's range. */
export function arrowValue(value: number, key: 'ArrowLeft' | 'ArrowRight', big: boolean, min = -100, max = 100): number {
  const step = (big ? SLIDER_STEP_BIG : SLIDER_STEP) * (key === 'ArrowLeft' ? -1 : 1);
  return Math.max(min, Math.min(max, value + step));
}
