/**
 * The arithmetic behind "match video aspect ratio": which shape the picture is drawn in, the smallest window of
 * that shape, and the size a fit comes to. Pure. One unit throughout a call; the callers work in physical pixels.
 */

export interface Size {
  w: number;
  h: number;
}

/**
 * The picture as it is *drawn*: mpv reports `dwidth`×`dheight` before rotation, so a phone clip with a 90° display
 * matrix reads 1280×720.
 */
export function pictureShape(w: number, h: number, rotate: number): Size | null {
  if (!(w > 0) || !(h > 0)) return null;
  return Math.abs(rotate) % 180 === 90 ? { w: h, h: w } : { w, h };
}

/** What the decoder says about the frame: `video-params/{w,h,dw,dh,rotate}`. */
export interface DecodedPicture {
  /** The frame in its own pixels. */
  w: number;
  h: number;
  /** The frame at its display aspect; zero until a frame is decoded. */
  dw: number;
  dh: number;
  rotate: number;
}

/** A `video-crop` rectangle, in the frame's own pixels. */
export interface CropRect extends Size {
  x: number;
  y: number;
}

/**
 * The picture as it will be drawn, worked out from the decoder: until the VO has its first frame it reports the
 * 960×540 field `force-window` paints, and a file opened at a remembered position takes a while to give it one.
 *
 * `video-crop` is not in the decoder's numbers. It is applied as mpv does (`mp_image_params_get_dsize`): stretched
 * by the frame's pixel aspect, and ignored where it does not fit inside the frame.
 */
export function decodedShape(d: DecodedPicture, crop: CropRect | null): Size | null {
  if (!(d.dw > 0) || !(d.dh > 0)) return null;
  let w = d.dw;
  let h = d.dh;
  const fits =
    crop !== null &&
    d.w > 0 &&
    d.h > 0 &&
    crop.w > 0 &&
    crop.h > 0 &&
    crop.x + crop.w <= d.w &&
    crop.y + crop.h <= d.h;
  if (fits) {
    w = Math.max(1, Math.round((crop.w * d.dw) / d.w));
    h = Math.max(1, Math.round((crop.h * d.dh) / d.h));
  }
  return pictureShape(w, h, d.rotate);
}

/**
 * How many physical pixels one pixel of video takes at "100 %", as the platform's own players have it: on macOS a
 * point (QuickTime, mpv's `hidpi-window-scale`), on Windows a device pixel, the only size at which the picture is
 * not resampled at a fractional scale.
 */
export function videoPixel(dpr: number, mac: boolean): number {
  return mac ? dpr : 1;
}

/** A shape as a key: two files of one shape are the same window. */
export function shapeKey(shape: Size): string {
  return `${shape.w}x${shape.h}`;
}

/**
 * The smallest size of this shape that still covers both minimums. Clamping a fitted size one axis at a time would
 * bend the shape, and a system resize constraint does worse: on macOS the ratio outranks the minimum, and a 16:9
 * window could be dragged down to 480×270.
 */
export function floorForShape(shape: Size, min: Size): Size {
  const ratio = shape.w / shape.h;
  const w = Math.ceil(Math.max(min.w, min.h * ratio));
  return { w, h: Math.max(Math.ceil(min.h), Math.round(w / ratio)) };
}

/** Whether a window of this size fits the screen. `room` is null when the screen is unknown. */
export function shapeFits(floor: Size, room: Size | null): boolean {
  return !room || (floor.w <= room.w && floor.h <= room.h);
}

/**
 * The window's minimum for a picture of `shape`: `min`, or one as narrow as `narrow` where that alone lets the shape
 * fit the screen. An upright 9:16 clip at 480 wide is 853 tall, more than a laptop's screen has.
 */
export function minForShape(shape: Size, min: Size, narrow: number, room: Size | null): Size {
  const less = { w: Math.min(min.w, narrow), h: min.h };
  return !shapeFits(floorForShape(shape, min), room) && shapeFits(floorForShape(shape, less), room) ? less : min;
}

export interface FitInput {
  shape: Size;
  /** How much picture the window should hold, as an area. */
  area: number;
  /** The window's own minimum, per axis. */
  min: Size;
  /** The largest content size the screen leaves, or null when unknown. */
  room: Size | null;
  /**
   * The height rounded from the rounded width, as the shape's hold does; false: each side on its own
   * (`FPUI_GLASS_FIT_EXACT=0`).
   */
  heldRounding?: boolean;
}

export interface Fit extends Size {
  /** The screen took some of the size away; the old position means nothing. */
  shrunk: boolean;
  /** The result has the picture's shape. False only where no size could. */
  held: boolean;
}

/**
 * The content size for a picture of `shape` given `area` to fill. Where the shape cannot be had it is shrunk into
 * the screen, then clamped per axis (`held` false): bars beside a picture are better than a window that does not
 * fit its screen.
 *
 * A held size has its height rounded from its rounded width, as Skathi's `update_constraints` does, or the window
 * would be trimmed by a pixel or two right after (KNOWN-ISSUES 109).
 */
export function fitWindow({ shape, area, min, room, heldRounding = true }: FitInput): Fit {
  const ratio = shape.w / shape.h;
  let w = Math.sqrt(Math.max(area, 1) * ratio);
  let h = w / ratio;

  let shrunk = false;
  if (room) {
    const k = Math.min(1, room.w / w, room.h / h);
    shrunk = k < 1;
    w *= k;
    h *= k;
  }

  const floor = floorForShape(shape, min);
  if (!shapeFits(floor, room)) {
    return {
      w: Math.max(Math.ceil(min.w), Math.round(w)),
      h: Math.max(Math.ceil(min.h), Math.round(h)),
      shrunk,
      held: false,
    };
  }
  if (w < floor.w || h < floor.h) return { ...floor, shrunk, held: true };
  if (!heldRounding) return { w: Math.round(w), h: Math.round(h), shrunk, held: true };
  let fw = Math.round(w);
  // Rounding up may take a side a pixel past the room the screen leaves.
  while (room && fw > floor.w && (fw > room.w || Math.round(fw / ratio) > room.h)) fw--;
  return { w: fw, h: Math.max(floor.h, Math.round(fw / ratio)), shrunk, held: true };
}

export interface Rect extends Size {
  x: number;
  y: number;
}

/**
 * Where a window of `size` goes when it takes the place of `from`: around the same center, where the picture is,
 * and inside the screen. `area` is the screen's work area and `pad` the margin kept from its edges; each axis is
 * settled on its own.
 */
export function placeAround(from: Rect, size: Size, area: Rect | null, pad: number): Rect {
  let x = Math.round(from.x + (from.w - size.w) / 2);
  let y = Math.round(from.y + (from.h - size.h) / 2);
  if (area) {
    x = keepInside(x, size.w, area.x, area.w, pad);
    y = keepInside(y, size.h, area.y, area.h, pad);
  }
  return { x, y, w: size.w, h: size.h };
}

function keepInside(at: number, length: number, start: number, extent: number, pad: number): number {
  const first = start + pad;
  const last = start + extent - pad - length;
  if (last < first) return start + Math.round((extent - length) / 2);
  return Math.min(Math.max(at, first), last);
}

// ---- What a pinch does -----------------------------------------------------

/**
 * What a trackpad pinch does, as the viewer has set it (`pinchResizes` is the answer for a moment). `resize` is the
 * default: it loses nothing of the frame, and the zoom keeps ⌥+pinch and Ctrl+wheel whatever the setting.
 */
export type PinchAction = 'resize' | 'zoom';
export const PINCH_CHOICES: PinchAction[] = ['resize', 'zoom'];

export interface PinchMoment {
  setting: PinchAction;
  /**
   * Fullscreen: the window cannot grow. Not "or maximized": on macOS that is a frame (`isZoomed`), which a pinch
   * reaches by itself and may leave again.
   */
  fullscreen: boolean;
  /** The start screen is up, and the window is nobody's. */
  resting: boolean;
  /**
   * The mini player. Read nowhere here: a pinch is its size as it is the window's, up to the host's own limit
   * (`MINI_MAX_SHARE`).
   */
  mini: boolean;
  /**
   * Something fills the window that a resize around the center would draw twice: a dialog with its backdrop, the
   * casting screen. The web content is pinned to the window's top-left corner and a frame or two behind it.
   */
  covered: boolean;
}

/**
 * Whether a pinch, right now, is the window's size rather than the picture's zoom. The native side is told this
 * once per change and reads ⌥ off the event itself. False on the start screen and under a dialog, where the zoom
 * has nothing to act on either and the gesture does nothing.
 */
export function pinchResizes(now: PinchMoment): boolean {
  return now.setting === 'resize' && !now.fullscreen && !now.resting && !now.covered;
}

/**
 * "The window keeps the video's shape" as one switch over the three choices of `WindowFit`: off from either that
 * holds the shape, and back on as `shape`. The context menu's row, the `win_fit` action and the macOS menu's check
 * mark go through it.
 */
export function shapeToggled(fit: 'free' | 'shape' | 'size'): 'free' | 'shape' {
  return fit === 'free' ? 'shape' : 'free';
}
