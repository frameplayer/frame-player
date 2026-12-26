/**
 * What the seekbar draws over the track besides the playhead: the chapter notches,
 * the A–B band, the chapter under the hover, and the hover preview's shape.
 */

import { PREVIEW_PLACES, type PreviewPlace } from './appearance';
import { loadDragPreview, previewShown } from './drag-preview';
import { HoverRest } from './hover-rest';
import { appearance, setAppearance } from './appearance.svelte';
import { player } from './player.svelte';
import { chapterIndexAt } from './seek-segments';
import { demo } from './demo.svelte';
import { DEMO_FRAME_ASPECT } from './demo-frame';
import { resume } from './resume.svelte';
import { refitHover, seek } from './seek.svelte';
import { thumbs } from './thumbs.svelte';

class SeekbarMarks {
  /// Chapter boundaries as percentages of the bar, without the one at zero, which containers write almost
  /// every time.
  chapterMarks = $derived(
    resume.barDuration > 0
      ? player.chapters
          .filter((c) => c.time > 0 && c.time < resume.barDuration)
          .map((c) => (c.time / resume.barDuration) * 100)
      : [],
  );
  /// The looping segment as a band on the bar. Drawn while only A is set too, growing with the playhead.
  abRegion = $derived.by(() => {
    if (player.loopA === null || resume.barDuration <= 0) return null;
    const from = Math.max(0, Math.min(player.loopA, resume.barDuration));
    const to = Math.max(from, Math.min(player.loopB ?? player.timePos, resume.barDuration));
    // Past B mpv keeps the marks but stops acting on them, and re-arms when playback returns.
    const armed = player.loopB === null || player.timePos < player.loopB;
    return {
      left: (from / resume.barDuration) * 100,
      width: ((to - from) / resume.barDuration) * 100,
      armed,
    };
  });

  /// The preview box's shape, which **only ever moves to a real value**: `dwidth`/`dheight` are *unavailable*
  /// whenever the VO reconfigures (on a torrent, every stall), and falling back to 16:9 made the box blink.
  lastAspect = $state('16 / 9');
  thumbAspect = $derived(this.lastAspect);

  /// Read from the thumbnail module and not from the source's kind: a torrent earns previews part-way through.
  hasThumbs = $derived(thumbs.available);

  /// The chapter under the pointer, and none before the first chapter's start when that is later than the
  /// film's.
  hoverChapter = $derived(
    seek.hoverTime !== null && player.hasChapters
      ? (player.chapters[chapterIndexAt(player.chapters.map((c) => c.time), seek.hoverTime)] ?? null)
      : null,
  );
}

export const seekbar = new SeekbarMarks();

/// How long a hover must rest on the bar before its preview opens: enough to skip a pass across the bar.
/// Chosen by hand: 120 felt slow.
export const HOVER_REST_MS = 60;
/// A return to the bar within this long of an open preview's closing opens it at once.
export const HOVER_GRACE_MS = 300;

/// The gate in front of the hover preview (`hover-rest.ts`), fed by `SeekBar.svelte` from `seek.hoverTime`
/// and `seek.dragging`.
export const hoverRest = new HoverRest(HOVER_REST_MS, HOVER_GRACE_MS, (open) => {
  seek.rested = open;
  if (open) refitHover();
});

/// Call during a component's initialization: the `$effect` rule in docs/rules/frontend.md.
export function initThumbAspect() {
  $effect(() => {
    // The demo's preview is one still (`DEMO_FRAME`): the box takes its shape.
    if (demo.on) {
      seekbar.lastAspect = DEMO_FRAME_ASPECT;
    } else if (player.videoW > 0 && player.videoH > 0) {
      seekbar.lastAspect = `${player.videoW} / ${player.videoH}`;
    }
  });
}

// ---- The time readout on the right ------------------------------------------

const REMAINING_KEY = 'frameplayer.timeRemaining';

function loadRemaining(): boolean {
  try {
    return localStorage.getItem(REMAINING_KEY) === '1';
  } catch {
    return false;
  }
}

/// Whether the readout at the right end of the bar shows what is left of the file rather than its length.
class TimeReadout {
  remaining = $state(loadRemaining());
}

export const timeReadout = new TimeReadout();

export function toggleRemaining() {
  timeReadout.remaining = !timeReadout.remaining;
  try {
    localStorage.setItem(REMAINING_KEY, timeReadout.remaining ? '1' : '0');
  } catch {
    // the choice simply will not survive a restart
  }
}

/// What is left in *real* time: at 2× a minute of film takes thirty seconds.
export function remainingSeconds(duration: number, position: number, speed: number): number {
  const left = Math.max(0, duration - position);
  return speed > 0 ? left / speed : left;
}

// ---- How thick the bar is ----------------------------------------------------

const THICKNESS_KEY = 'frameplayer.seekbarThickness';

/// The track, the knob and the band around them that takes the pointer, all three together.
export const SEEKBAR_THICKNESS = ['normal', 'thick', 'thicker'] as const;
export type SeekbarThickness = (typeof SEEKBAR_THICKNESS)[number];

/// Pixels: the track, the knob's diameter, and the hit band above and below.
export const THICKNESS_PX: Record<SeekbarThickness, { track: number; knob: number; pad: number }> = {
  normal: { track: 4, knob: 12, pad: 6 },
  thick: { track: 7, knob: 16, pad: 8 },
  thicker: { track: 10, knob: 20, pad: 10 },
};

function loadThickness(): SeekbarThickness {
  try {
    const v = localStorage.getItem(THICKNESS_KEY);
    return SEEKBAR_THICKNESS.find((t) => t === v) ?? 'normal';
  } catch {
    return 'normal';
  }
}

// ---- How the hover preview's text stands ---------------------------------------

const PREVIEW_TEXT_KEY = 'frameplayer.previewText';

/// The time and the chapter's title under the preview's frame: `stacked`, the title under the time; `row`,
/// side by side. Not one of the linked choices of the look (`appearance.ts`); the mini player is always `row`.
export const PREVIEW_TEXTS = ['stacked', 'row'] as const;
export type PreviewText = (typeof PREVIEW_TEXTS)[number];

function loadPreviewText(): PreviewText {
  try {
    const v = localStorage.getItem(PREVIEW_TEXT_KEY);
    return PREVIEW_TEXTS.find((t) => t === v) ?? 'row';
  } catch {
    return 'row';
  }
}

// ---- The preview while the bar is held ----------------------------------------

const DRAG_PREVIEW_KEY = 'frameplayer.dragPreview';

/// Whether the hover preview stays up while the knob is dragged (`drag-preview.ts`).
export { loadDragPreview, previewShown };

function readDragPreview(): boolean {
  try {
    return loadDragPreview(localStorage.getItem(DRAG_PREVIEW_KEY));
  } catch {
    return true;
  }
}

// ---- Where the hover preview sits ---------------------------------------------

/// Where the hover preview sits against a control bar that is a panel with an edge:
/// - `above`: all of it over the picture, clear of the bar's top edge;
/// - `near`: on a plate of its own, down by the track, over the bar's edge;
/// - `overlap`: the frame resting on the bar's top edge and the text under that edge, on its glass.
/// The bar's edge must not run through a line of text in any of them.
///
/// One of the linked choices of the look (`appearance.ts`): until the viewer picks a place it follows the
/// bar's style, and only a pick is stored.
export { PREVIEW_PLACES, type PreviewPlace };

/// Whether the control bar is a panel (version 2's glass or matte bar).
export function barIsPanel(): boolean {
  return appearance.panel;
}

class SeekbarLook {
  thickness = $state<SeekbarThickness>(loadThickness());
  previewText = $state<PreviewText>(loadPreviewText());
  dragPreview = $state(readDragPreview());
  get previewPlace(): PreviewPlace {
    return appearance.look.preview;
  }
}

export const seekbarLook = new SeekbarLook();

export function setPreviewPlace(v: PreviewPlace) {
  setAppearance('preview', v);
}

export function setSeekbarThickness(v: SeekbarThickness) {
  seekbarLook.thickness = v;
  try {
    localStorage.setItem(THICKNESS_KEY, v);
  } catch {
    // the choice simply will not survive a restart
  }
}

export function setPreviewText(v: PreviewText) {
  seekbarLook.previewText = v;
  try {
    localStorage.setItem(PREVIEW_TEXT_KEY, v);
  } catch {
    // the choice simply will not survive a restart
  }
}

export function setDragPreview(v: boolean) {
  seekbarLook.dragPreview = v;
  try {
    localStorage.setItem(DRAG_PREVIEW_KEY, v ? '1' : '0');
  } catch {
    // the choice simply will not survive a restart
  }
}
