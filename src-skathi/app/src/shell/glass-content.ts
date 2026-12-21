// The glass bar's effect string, with the video's picture rectangle in it.
//
// `liquid-plus` (app/shaders/liquid-plus.slang) takes, as its last four arguments, where the video's
// picture lies on screen, in the bar's own coordinates: glass over the letterbox or pillarbox bars
// then does not bend the picture's edge rows into its rim (a coloured line along the bottom of the
// bar over the black bars, 2026-11-26). The rectangle comes from mpv's own margins
// (`osd-dimensions/w, h, ml, mr, mt, mb`, in the video element's pixels; the element is the whole
// window), observed, so a resize or a fullscreen change updates it as soon as mpv has laid the
// picture out. With no margins (the window fits the video) it covers the whole bar and the
// refraction is the plain one. A window resize, a new bar layout or a floating bar's move re-reads the
// bar's box, and a floating bar above the host's strip of the picture asks for a taller one (`stripFor`).
//
// On Windows mpv draws through its render API (the libmpv VO), which does not announce a new target
// size: the margins arrive as events only when the video itself is (re)configured, and a resize or a
// fullscreen change left the old ones in place until the backstop (up to a second, measured). So a
// resize also re-reads them every 50 ms for a second after the last resize event.
//
// On macOS they are not read again after the start: every size mpv draws at is followed by their
// events (measured: within a frame of each new drawable size through a whole resize, playing and
// paused, and the rule written at the same moments with and without the reads), and a read is a call
// into mpv's core from the main thread, which waits for whatever the core is doing (KNOWN-ISSUES 38:
// with the core's own stall gone, the 116 re-reads of a six-second resize at 2160p60 still took 240 ms
// of it).
//
// FPUI_GLASS_SHADING (measurements) still replaces the string; `@content` in it stands for the four
// rectangle arguments, `@isolate` for the argument after them, `@tint` for the rim's colour.
//
// FPUI_GLASS_ISOLATE=0|1|2 is that argument, the shader's `isolate`: whether a lone bright blob
// behind a control keeps a darkening of its own. 0 not at all (a white control over a lone white
// disc is then 1.0-1.1:1); 1 as it was until 2026-11-28 (it put dark holes into white subtitles
// under the bar); 2 (default) decided by the blurred picture, which leaves a line of text alone and
// dims a lone blob evenly.
//
// FPUI_GLASS_QUALITY=full|reduced|minimal fixes the effect's quality tier for a run (measurements); unset
// it is `auto`, Skathi's choice from the power scheme, the battery and the CPU's pressure, which the
// shader reads through its `[SkQuality]` slot (fewer taps in the lower tiers).

import { IS_WINDOWS } from '$host/platform';
import { BAR_DRAG_EVENT, BAR_MOVED_EVENT, BAR_MOVING_EVENT } from '$lib/bar-place';
import { GLASS_RIM_EVENT, glassRim } from '$lib/glass-rim.svelte';

/** The default glass, without the rectangle. The last argument, `limit` (2026-12-14), darkens only what is
 *  bright under the bar; with 0 there it is the "N8r0" of 2026-11-26, which the arguments before it describe. */
export const GLASS_BASE = 'liquid-plus(40px, 14px, 0.08, 3px, 0.6, 2px, 0.6, 24px, 1.25, 0.25, 1, 0, 3, 1, 0.75, 1, @content, @isolate, 24px, 26px, @tint, 0.2)';
/** `lens`, `lensPull`, `rimTint`, `limit`: the rim and the darkening before they existed. */
const OLD_LOOK = '0px, 26px, 0, 0';
/** The rectangle that covers any bar: no clamp at all. */
export const CONTENT_ALL = '-100000px, -100000px, 100000px, 100000px';

/** OSD margins and size as mpv reports them, in the video element's pixels. */
export interface Osd {
  w: number;
  h: number;
  ml: number;
  mr: number;
  mt: number;
  mb: number;
}

/** The picture's rectangle in the bar's CSS px, as the effect's four length arguments. */
export function contentArgs(osd: Osd | null, bar: { left: number; top: number }, view: { width: number; height: number }): string {
  if (!osd || osd.w <= 0 || osd.h <= 0) return CONTENT_ALL;
  // Margins laid out for another window shape (mid-resize: mpv has not drawn the new size yet) would
  // put the picture's edge inside the bar; the plain refraction is the lesser error until they come.
  if (Math.abs(osd.w * view.height - osd.h * view.width) > 0.01 * osd.w * view.height) return CONTENT_ALL;
  const sx = view.width / osd.w;
  const sy = view.height / osd.h;
  const rect = [osd.ml * sx - bar.left, osd.mt * sy - bar.top, (osd.w - osd.mr) * sx - bar.left, (osd.h - osd.mb) * sy - bar.top];
  return rect.map((v) => `${v.toFixed(1)}px`).join(', ');
}

/** FPUI_GLASS_ISOLATE as the effect's argument: 0, 1 or 2; unset or anything else is 2, the default. */
export function isolateArg(env: string): string {
  return env === '0' || env === '1' ? env : '2';
}

/** A `liquid-plus(...)` string from before its last arguments existed (the measurement scripts' twenty
 *  arguments, `@content` standing for four of them, or twenty-one with `isolate`) with their places added,
 *  the rim's and the darkening's as they were before `lens` and `limit`: Skathi takes no effect with an argument missing, and the bar would
 *  be drawn without its glass. Anything else as it is. */
export function withIsolate(template: string): string {
  const m = /^\s*liquid-plus\(([^()]*)\)\s*$/.exec(template);
  if (!m) return template;
  const count = m[1].split(',').reduce((n, a) => n + (a.trim() === '@content' ? 4 : 1), 0);
  if (count !== 20 && count !== 21) return template;
  return `liquid-plus(${m[1].trimEnd()}${count === 20 ? ', @isolate' : ''}, ${OLD_LOOK})`;
}

/** The rim's light as the effect's `rimTint`: how much of the neighbouring colour it takes. */
export function tintArg(tinted: boolean): string {
  return tinted ? '0.8' : '0';
}

/** FPUI_GLASS_QUALITY as the `effect-quality` value: `full`, `reduced` or `minimal`; anything else is `auto`. */
export function qualityArg(env: string): string {
  return env === 'full' || env === 'reduced' || env === 'minimal' ? env : 'auto';
}

interface MpvLike {
  getProperty(name: string, format: string): unknown;
  glassStrip?: (css: number) => void;
  on(event: 'event', f: (payload: { event?: string; name?: string; data?: unknown }) => void): unknown;
}

const KEYS = ['w', 'h', 'ml', 'mr', 'mt', 'mb'] as const;
/** The mpv properties to observe (int64), beside the page's own (`alsoObserve`). */
export const OSD_PROPERTIES: [string, 'int64'][] = KEYS.map((k) => [`osd-dimensions/${k}`, 'int64']);

/** The bar's resting box: its layout position without the hide's `translate(0, 10px)`. The
 *  transformed box changed the rule at every hide and show, and each rewrite of it restyles the
 *  page (on Windows ~15 take-waits a 45 s hide run ran out, measured); while the bar fades the
 *  10 px do not show. */
function barBox(el: Element | null): { left: number; top: number } | undefined {
  if (!el) return undefined;
  const h = el as HTMLElement;
  if (Number.isFinite(h.offsetLeft) && Number.isFinite(h.offsetTop) && h.offsetWidth > 0) return { left: h.offsetLeft, top: h.offsetTop };
  return el.getBoundingClientRect();
}

/// What the effect reads around the bar beyond its box: its reach (40px) and the local darkening's radius
/// (24px). The host hands the glass only the picture's bottom strip (backdrop.rs, 320 CSS px); a floating
/// bar dragged above it asks for a strip up to its top and this much over it.
const READS_BEYOND = 64;
/** That strip of the host's own. */
const HOST_STRIP = 320;

/** The strip a bar standing `top` px down a window `height` px tall needs: 0 (the host's own) for a bar
 *  across the window, which the strip was made for; steps of 32 px, so a small move asks for nothing new. */
export function stripFor(floating: boolean, top: number, height: number): number {
  if (!floating) return 0;
  return Math.ceil(Math.max(0, height - top + READS_BEYOND) / 32) * 32;
}

/** Keeps the bar's `--shading` in step with the picture. `selector` picks the rule's elements. */
export function startGlassContent(mpv: MpvLike, override: string, selector: string, isolate = '', quality = ''): void {
  const tier = qualityArg(quality);
  const template = withIsolate(override || GLASS_BASE).replace('@isolate', isolateArg(isolate));
  const style = document.createElement('style');
  document.head.appendChild(style);
  const osd: Record<string, number> = {};
  let last = '';
  let lastStrip = -1;
  let pending = false;
  // While the window's size is changing the rule is left as it is (both systems; Windows since
  // 2026-12-03: a film's live resize went from 34 to 63 visible steps a second, settings open 22 to 38,
  // KNOWN-ISSUES 72), and written once the size has
  // stood still for QUIET_MS. Every rewrite of a style sheet makes Skathi compile all of them again, and a
  // rewrite per resize event (the bar's box is in every one) was two fifths of the main thread's work in a
  // resize, which then ran at 39 window frames a second instead of the display's 120 (measured, pinch-resize
  // notes). A drag or a pinch has the bar away meanwhile; over a glide the rectangle is a moment old.
  const QUIET_MS = 100;
  let resizedAt = -1e9;
  let held = false;
  // The islands of the title bar (TopBar.svelte) are glass of the bar's kind at the other end of the
  // window, each with a rectangle of its own; the host's strip is the bottom of the picture, so while
  // they are in the page the glass gets all of it. It is handed over only while something reads it.
  const islands = () => [...document.querySelectorAll<HTMLElement>('.topbar.isles:not(.bare):not(.mini) .isle, .topbar.isles:not(.bare):not(.mini) .winbtns.round .isle-disc')];
  const apply = () => {
    const wait = resizedAt + QUIET_MS - performance.now();
    if (wait > 0) {
      if (!held) {
        held = true;
        setTimeout(() => {
          held = false;
          apply();
        }, wait + 1);
      }
      return;
    }
    // On its way to another layout the bar is drawn elsewhere than it is laid out, and a style sheet
    // compiled then costs the move a frame: BAR_MOVED_EVENT comes at its end.
    if (document.querySelector('.osc[data-moving]')) return;
    const have = KEYS.every((k) => Number.isFinite(osd[k]));
    const box = barBox(document.querySelector('.osc'));
    const args = have && box
      ? contentArgs(osd as unknown as Osd, box, { width: window.innerWidth, height: window.innerHeight })
      : CONTENT_ALL;
    // not mid-drag: the backstop would shrink the drag's whole picture to where the bar happens to be
    // with no bar (the start screen) the host's own strip again, not the last bar's
    const isles = 'glass' in document.documentElement.dataset ? islands() : [];
    if (mpv.glassStrip && !document.querySelector('.osc.dragging')) {
      const floating = !!box && document.documentElement.dataset.width === 'floating';
      const strip = isles.length ? stripFor(true, 0, window.innerHeight) : stripFor(floating, box?.top ?? 0, window.innerHeight);
      if (strip !== lastStrip) {
        lastStrip = strip;
        mpv.glassStrip(strip);
      }
    }
    const rule = (on: string, content: string) =>
      `${on} { --shading: ${template.replace('@content', content).replace('@tint', tintArg(glassRim.tinted))}; effect-quality: ${tier}; }`;
    const view = { width: window.innerWidth, height: window.innerHeight };
    const text = [
      rule(selector, args),
      ...isles.map((el) =>
        rule(
          `html[data-glass='slang'] .topbar.isles:not(.bare) [data-isle='${el.dataset.isle}']`,
          have ? contentArgs(osd as unknown as Osd, el.getBoundingClientRect(), view) : CONTENT_ALL,
        ),
      ),
    ].join('\n');
    if (text === last) return;
    last = text;
    style.textContent = text;
    console.log(`[glass] content ${args} (osd ${osd.w}x${osd.h} l${osd.ml} r${osd.mr} t${osd.mt} b${osd.mb}, window ${window.innerWidth}x${window.innerHeight}) t=${Math.round(performance.now())}`);
  };
  // The properties are re-read on Windows only (above).
  const POLLS = IS_WINDOWS;
  const read = () => {
    for (const k of KEYS) {
      try {
        const v = Number(mpv.getProperty(`osd-dimensions/${k}`, 'int64'));
        if (Number.isFinite(v)) osd[k] = v;
      } catch {
        /* no file yet */
      }
    }
  };
  mpv.on('event', (p) => {
    if (p?.event !== 'property-change' || !p.name?.startsWith('osd-dimensions/')) return;
    const v = Number(p.data);
    if (Number.isFinite(v)) osd[p.name.slice('osd-dimensions/'.length)] = v;
    // One layout change arrives as up to six events; the rule is written once, for the frame.
    if (!pending) {
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        apply();
      });
    }
  });
  // The bar's own box moves with the window and with the bar's layout.
  // mpv lays the picture out for the new size a render later, and on Windows says nothing about it.
  let settleUntil = 0;
  let settling = false;
  const settle = () => {
    read();
    apply();
    if (performance.now() < settleUntil) setTimeout(settle, 50);
    else settling = false;
  };
  window.addEventListener('resize', () => {
    resizedAt = performance.now();
    requestAnimationFrame(apply);
    if (!POLLS) return;
    settleUntil = performance.now() + 1000;
    if (!settling) {
      settling = true;
      setTimeout(settle, 50);
    }
  });
  // A floating bar put somewhere new (lib/bar-place.svelte.ts, at the end of a drag): its box moved
  // and nothing was resized.
  window.addEventListener(BAR_MOVED_EVENT, () => requestAnimationFrame(apply));
  window.addEventListener(GLASS_RIM_EVENT, () => requestAnimationFrame(apply));
  // Another style of bar: the islands it brings are drawn after the new look's own event, and had no glass
  // until the backstop below measured them, up to a second later (their text stood on the bare picture,
  // seen on Windows 2026-12-21). The mark goes when the new look is laid out (appearance.svelte.ts).
  new MutationObserver(() => requestAnimationFrame(apply)).observe(document.documentElement, { attributeFilter: ['data-look-switch'] });
  // Over the drag the bar outruns any strip measured for it: the glass has the whole picture until the
  // release (BAR_MOVED_EVENT, which every end of a drag sends) measures it again.
  window.addEventListener(BAR_DRAG_EVENT, () => {
    if (!mpv.glassStrip) return;
    lastStrip = stripFor(true, 0, window.innerHeight);
    mpv.glassStrip(lastStrip);
  });
  window.addEventListener(BAR_MOVING_EVENT, (e) => {
    const strip = stripFor(true, Number((e as CustomEvent<number>).detail) || 0, window.innerHeight);
    if (!mpv.glassStrip || strip <= Math.max(lastStrip, HOST_STRIP)) return;
    lastStrip = strip;
    mpv.glassStrip(strip);
  });
  read();
  apply();
  // A backstop for a layout change no event announces (the mini player's bar, a font load).
  setInterval(() => {
    if (POLLS) read();
    apply();
  }, 1000);
}
