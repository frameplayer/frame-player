// The window, as the page uses it. Sizes and positions cross in physical pixels (a size in CSS px is a
// `LogicalSize`); Skathi's `appWindow` works in CSS px, and the conversion is here.
import { call, count } from './calls';
import { signal } from './events';
import { installFileDrop, type DragDropEvent } from './file-drop';
import { fsOwnsSize, fsTarget, isFullscreen, macPendingNow, setFullscreen } from './fullscreen';
import { glideEnd, type GlideSample } from './glide-end';
import { appFiles, appWindow, hostCall, mpv, optional } from './native';
import { IS_WINDOWS } from './platform';
import { notYet, refuse } from './unavailable';

export class PhysicalSize {
  readonly unit = 'physical';
  constructor(
    public width: number,
    public height: number,
  ) {}
}
export class LogicalSize {
  readonly unit = 'logical';
  constructor(
    public width: number,
    public height: number,
  ) {}
}
export class PhysicalPosition {
  readonly unit = 'physical';
  constructor(
    public x: number,
    public y: number,
  ) {}
}

export interface Monitor {
  name: string;
  size: PhysicalSize;
  position: PhysicalPosition;
  workArea: { size: PhysicalSize; position: PhysicalPosition };
  scaleFactor: number;
}

export type ResizeDirection = 'North' | 'NorthEast' | 'East' | 'SouthEast' | 'South' | 'SouthWest' | 'West' | 'NorthWest';

export const ProgressBarStatus = { None: 'none', Normal: 'normal', Paused: 'paused' } as const;
export type ProgressBarStatus = (typeof ProgressBarStatus)[keyof typeof ProgressBarStatus];

/** The page's 0..100 as Skathi's 0..1. */
function progressForSkathi(state: { status?: ProgressBarStatus; progress?: number }): {
  status?: ProgressBarStatus;
  progress?: number;
} {
  if (state.progress === undefined) return state;
  return { ...state, progress: Math.min(1, Math.max(0, state.progress / 100)) };
}

const physical = (r: { width: number; height: number }) =>
  new PhysicalSize(Math.round(r.width * appWindow.scaleFactor), Math.round(r.height * appWindow.scaleFactor));
const physicalAt = (r: { x: number; y: number }) =>
  new PhysicalPosition(Math.round(r.x * appWindow.scaleFactor), Math.round(r.y * appWindow.scaleFactor));
/**
 * The player's window's frame in CSS px. On a Mac the host's (`windowFrame`): Skathi's `getBounds()` answers
 * the window whose frame is being committed, and in a click on a menu's row that is the menu's (KNOWN-ISSUES
 * 76).
 */
function ownBounds(): { x: number; y: number; width: number; height: number } {
  const own = typeof optional.windowFrame === 'function' ? hostCall(() => optional.windowFrame?.() ?? null, null) : null;
  return own ?? appWindow.getBounds();
}
function logical(size: PhysicalSize | LogicalSize): { width: number; height: number } {
  const k = size.unit === 'physical' ? 1 / appWindow.scaleFactor : 1;
  return { width: size.width * k, height: size.height * k };
}

/** As `window.screen` describes it. TODO(skathi-api): the display's own name and origin (`main` at 0,0 whichever it is). */
export function currentMonitor(): Promise<Monitor | null> {
  return call('window.currentMonitor', () => {
    const k = appWindow.scaleFactor;
    const sc = window.screen as Screen & { availLeft?: number; availTop?: number };
    return {
      name: 'main',
      size: new PhysicalSize(Math.round(sc.width * k), Math.round(sc.height * k)),
      position: new PhysicalPosition(0, 0),
      workArea: {
        size: new PhysicalSize(Math.round(sc.availWidth * k), Math.round(sc.availHeight * k)),
        position: new PhysicalPosition(Math.round((sc.availLeft ?? 0) * k), Math.round((sc.availTop ?? 0) * k)),
      },
      scaleFactor: k,
    };
  });
}

/**
 * What the page asks of the window's size waits while fullscreen owns that size on macOS, from the page's
 * request to the end of the way out (KNOWN-ISSUES 40).
 *
 * Limits (`setMinSize`, `shapeLock`): Skathi fits the window to them whenever one changes, unless it is
 * fullscreen by its style mask, which fullscreen without a Space never is. The latest value of each is
 * applied once the window is its own again, and only if it is not what the window already has. A size or a
 * position waits the same way, in the order asked.
 *
 * A glide (`frameGlide`) is not carried out at all: it was worked out from a window that is still the
 * screen's. The new shape then reaches the window through its hold.
 */
type LimitKind = 'min' | 'max' | 'aspect';
const limitsNow: Partial<Record<LimitKind, string>> = {};
const sizeHeld: { limit?: LimitKind; value: string; run: () => void }[] = [];
let sizeTimer: ReturnType<typeof setInterval> | undefined;
let sizeFree = 0;
function whenWindowOwn(run: () => void, limit?: LimitKind, value = '') {
  if (!fsOwnsSize() && sizeHeld.length === 0) {
    if (limit) limitsNow[limit] = value;
    return run();
  }
  // At the place of the latest request for it.
  if (limit) for (let i = sizeHeld.length - 1; i >= 0; i--) if (sizeHeld[i].limit === limit) sizeHeld.splice(i, 1);
  sizeHeld.push({ limit, value, run });
  sizeFree = 0;
  // Skathi's viewport is then the window's too.
  sizeTimer ??= setInterval(() => {
    if (fsOwnsSize()) sizeFree = 0;
    else if (++sizeFree >= 2) {
      clearInterval(sizeTimer);
      sizeTimer = undefined;
      for (const h of sizeHeld.splice(0)) {
        if (h.limit && limitsNow[h.limit] === h.value) continue;
        if (h.limit) limitsNow[h.limit] = h.value;
        h.run();
      }
    }
  }, 50);
}
function setLimit(kind: LimitKind, value: unknown) {
  whenWindowOwn(
    () => {
      if (kind === 'aspect') appWindow.setAspectRatio(value as number | null);
      else if (kind === 'min') appWindow.setMinSize(value as { width: number; height: number } | null);
      else appWindow.setMaxSize(value as { width: number; height: number } | null);
    },
    kind,
    JSON.stringify(value),
  );
}

// FPUI_GLASS_WINLOG=1: every call of the page's that sizes the window or sets its limits, on the native
// clock. The measurement scripts read these names.
const winLog = hostCall(() => mpv.glassEnv('FPUI_GLASS_WINLOG') !== '', false);
function logWin(cmd: string, a: unknown) {
  if (!winLog) return;
  const b = appWindow.getBounds();
  console.log(`[win] ${cmd} ${JSON.stringify(a)} t=${mpv.glassMs().toFixed(1)} inner ${window.innerWidth}x${window.innerHeight} bounds ${b.x},${b.y} ${b.width}x${b.height} avail ${screen.availWidth}x${screen.availHeight} target ${fsTarget()} pending ${macPendingNow()} max ${appWindow.isMaximized()}`);
}
const logged = (v: PhysicalSize | LogicalSize | PhysicalPosition) => {
  const { unit, ...rest } = v;
  return { [unit === 'physical' ? 'Physical' : 'Logical']: rest };
};

const resized = signal<PhysicalSize>();
const moved = signal<PhysicalPosition>();
const focusChanged = signal<boolean>();
const closeRequested = signal<void>();

export const dragDrop = signal<DragDropEvent>();
export type { DragDropEvent };

/** Once, at start (`shell/start.ts`): from then on a request to close is the page's to carry out (`onCloseRequested`). */
export function connectWindowEvents(): void {
  appWindow.addEventListener('resize', () => resized.emit(physical({ width: window.innerWidth, height: window.innerHeight })));
  appWindow.addEventListener('move', () => moved.emit(physicalAt(appWindow.getBounds())));
  appWindow.addEventListener('focus', () => focusChanged.emit(true));
  appWindow.addEventListener('blur', () => focusChanged.emit(false));
  appWindow.addEventListener('close-requested', (e: Event) => {
    e.preventDefault();
    closeRequested.emit();
  });
  installFileDrop(document, dragDrop.emit, (f) => appFiles.getPathForFile(f), () => appWindow.scaleFactor);
}

export const mainWindow = {
  scaleFactor: () => call('window.scaleFactor', () => appWindow.scaleFactor),
  // On macOS `getContentBounds()` is the whole frame, title bar included.
  innerSize: () => call('window.innerSize', () => physical({ width: window.innerWidth, height: window.innerHeight })),
  outerSize: () => call('window.outerSize', () => physical(ownBounds())),
  outerPosition: () => call('window.outerPosition', () => physicalAt(ownBounds())),
  isFullscreen: () => call('window.isFullscreen', () => isFullscreen()),
  isMaximized: () => call('window.isMaximized', () => appWindow.isMaximized()),
  isMinimized: () => call('window.isMinimized', () => appWindow.isMinimized()),
  isFocused: () => call('window.isFocused', () => appWindow.isFocused()),
  isVisible: () => call('window.isVisible', () => appWindow.isVisible()),
  setTitle: (title: string) =>
    call('window.setTitle', () => {
      appWindow.title = String(title ?? '');
    }),
  toggleMaximize: () => call('window.toggleMaximize', () => appWindow.toggleMaximize()),
  minimize: () => call('window.minimize', () => appWindow.minimize()),
  /** Nothing under `FPUI_HIDDEN=1`: a test window that is never shown. */
  show: () =>
    call('window.show', () => {
      if (!mpv.hidden()) appWindow.show();
    }),
  setFocus: () =>
    call('window.setFocus', () => {
      if (!mpv.hidden()) appWindow.show();
    }),
  /** Closes the window without asking the page first. */
  destroy: () => call('window.destroy', () => appWindow.close()),
  setAlwaysOnTop: (on: boolean) =>
    call('window.setAlwaysOnTop', () => {
      appWindow.alwaysOnTop = !!on;
    }),
  setFullscreen: (on: boolean) => call('window.setFullscreen', () => setFullscreen(!!on) ?? undefined),
  /**
   * A drag asked for by an in-process pointer event (the `ptr:` step of the test hooks) has no system event
   * behind it: it is not started. True: the host follows the pointer itself, and the page gets the release
   * and none of the moves before it.
   */
  startDragging: () =>
    call('window.startDragging', () => {
      if ((globalThis as Record<string, unknown>).__fpDragDry) return false;
      // On a Mac the host moves the mini player: past the screen's edge the system's drag would tile it.
      const ours = hostCall(() => optional.miniDrag?.() ?? 0, 0);
      if (ours === 0) appWindow.startDragging();
      return ours === 2;
    }),
  /** From the page's 5 px strips inside the edge. macOS draws none: AppKit resizes from the frame. */
  startResizeDragging: (direction: ResizeDirection) =>
    call('window.startResizeDragging', () =>
      appWindow.startResizeDragging((String(direction ?? '') || undefined) as Parameters<typeof appWindow.startResizeDragging>[0]),
    ),
  setSize: (size: PhysicalSize | LogicalSize) =>
    call('window.setSize', () => {
      logWin('set_size', logged(size));
      const v = logical(size);
      whenWindowOwn(() => appWindow.setContentBounds({ width: v.width, height: v.height }));
    }),
  setPosition: (position: PhysicalPosition) =>
    call('window.setPosition', () => {
      logWin('set_position', logged(position));
      const k = 1 / appWindow.scaleFactor;
      const v = { x: position.x * k, y: position.y * k };
      whenWindowOwn(() => appWindow.setBounds({ x: v.x, y: v.y }));
    }),
  /** `null` lifts it. */
  setMinSize: (size: PhysicalSize | LogicalSize | null) =>
    call('window.setMinSize', () => {
      logWin('set_min_size', size ? logged(size) : size);
      const v = size ? logical(size) : null;
      setLimit('min', v && v.width && v.height ? { width: v.width, height: v.height } : null);
    }),
  /** On the taskbar button (the Cargo feature `badge` of the `skathi` crate). */
  setProgressBar: (state: { status?: ProgressBarStatus; progress?: number }) =>
    call('window.setProgressBar', () => {
      appWindow.setProgressBar(progressForSkathi(state));
    }),
  onResized: (handler: (size: PhysicalSize) => void) => resized.on(handler),
  onMoved: (handler: (position: PhysicalPosition) => void) => moved.on(handler),
  onFocusChanged: (handler: (focused: boolean) => void) => focusChanged.on(handler),
  /** The handler runs first, and the window closes when its promise ends. */
  onCloseRequested: (handler: () => void | Promise<void>) =>
    closeRequested.on(() => {
      void (async () => {
        await handler();
        await mainWindow.destroy();
      })();
    }),
  onDragDrop: (handler: (event: DragDropEvent) => void) => dragDrop.on(handler),
};
export type MainWindow = typeof mainWindow;

/** For `windowButtons` (CSS px, viewport). */
const pointer = { x: -1, y: -1 };

/**
 * A plain pinch resizes the window when `pinchMode` says so; ⌥+pinch, and a pinch the player keeps for the
 * zoom, go on to its `wheel` handler. Skathi delivers a pinch as a cancelable `wheel` with `ctrlKey` after a
 * `GestureEvent`; a physical Ctrl+wheel has no gesture, which tells the two apart.
 *
 * On macOS the host takes the gesture instead (`pinchMode` below): every step here scales bounds that are a
 * frame or more old (pinch.rs).
 */
const pinch = { resize: false, gestureAt: -1e9 };

/** Once, at start. */
export function connectWindowInput(): void {
  addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; }, { capture: true, passive: true });
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) {
    addEventListener(t, () => { pinch.gestureAt = performance.now(); }, { capture: true, passive: true });
  }
  addEventListener('wheel', (e: WheelEvent) => {
    if (!e.ctrlKey || e.altKey || !pinch.resize || performance.now() - pinch.gestureAt > 150) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const step = Math.exp(-e.deltaY / 100);
    const b = appWindow.getBounds();
    const cw = window.innerWidth, ch = window.innerHeight;
    // Whole points, and nothing when nothing changes: fractional frames trapped AppKit.
    const w = Math.round(cw * step), h = Math.round(ch * step);
    if (w === cw && h === ch) return;
    const x = Math.round(b.x - (w - cw) / 2), y = Math.round(b.y - (h - ch) / 2);
    appWindow.setBounds({ x, y, width: b.width + (w - cw), height: b.height + (h - ch) });
  }, { capture: true, passive: false });
}

/** Through a drag of any edge or corner (0 by 0 lifts it). */
export function windowShapeLock(shape: { width: number; height: number }): Promise<void> {
  return call('window.shapeLock', () => {
    logWin('window_shape_lock', shape);
    const w = Number(shape.width) || 0, h = Number(shape.height) || 0;
    setLimit('aspect', w > 0 && h > 0 ? w / h : null);
  });
}

/**
 * The keyboard across the mini player's way in and out (macOS, KNOWN-ISSUES 86): `begin` notes whether this
 * application has it, `end`, once the window is swapped, gives it to the window the player is in now. `begin`
 * answers whether there is anything to give at the end.
 */
export function windowPlayerKeys(what: 'begin' | 'end'): boolean {
  count('window.playerKeys');
  return hostCall(() => optional.playerKeys?.(what) ?? false, false);
}

/**
 * macOS: AppKit may put the arrow back over `cursor: none` with no move of the mouse, so the host hides it
 * "until the mouse moves", only where the pointer rests over the player's key window with nothing above it
 * (fullscreen.m `fpui_cursor_rest`, KNOWN-ISSUES 105). False where it did not.
 */
export function windowCursorRest(): boolean {
  count('window.cursorRest');
  return hostCall(() => optional.cursorRest?.() ?? false, false);
}

/** With `alwaysOnTop`, over other apps' fullscreen Spaces. */
export function windowFloatOverFullscreen(arg: { on: boolean }): Promise<void> {
  return call('window.floatOverFullscreen', () => {
    appWindow.visibleOnAllWorkspaces = !!arg.on;
  });
}

// FPUI_GLASS_GLIDE_END=timer: a glide answers when its duration is over, for measuring against (KNOWN-ISSUES
// 59).
const glideByTimer = hostCall(() => mpv.glassEnv('FPUI_GLASS_GLIDE_END') === 'timer', false);

// FPUI_GLASS_FIT_EXACT=0: the border read as the outer size less the viewport and a fit's two sides rounded
// each on its own, for measuring against (KNOWN-ISSUES 109).
const fitInexact = hostCall(() => mpv.glassEnv('FPUI_GLASS_FIT_EXACT') === '0', false);

/**
 * What the window's frame has outside its client area, physical px, as the host reads it (Windows: the
 * invisible border); null on macOS, or while minimized or maximized. The outer size less the viewport is a
 * pixel off at 150 %: the viewport is rounded from CSS px.
 */
export function windowBorder(): { w: number; h: number } | null {
  count('window.border');
  if (fitInexact || typeof optional.windowBorder !== 'function') return null;
  const b = hostCall(() => optional.windowBorder?.() ?? null, null);
  return b && b.width >= 0 && b.height >= 0 ? { w: b.width, h: b.height } : null;
}

/**
 * The sides of the window's screen it may stand past out of sight: no Dock, taskbar or other screen there. A
 * host without the call cannot tell.
 */
export function windowOpenEdges(): { left: boolean; right: boolean } {
  count('window.openEdges');
  return hostCall(() => optional.screenEdges?.() ?? null, null) ?? { left: false, right: false };
}

/** Past the screen's edge too: on Windows Skathi's `setBounds` keeps a window inside the work area. */
export function windowPlace(position: PhysicalPosition): void {
  count('window.place');
  const k = appWindow.scaleFactor;
  hostCall(() => optional.windowPlace?.(position.x / k, position.y / k), undefined);
}

/**
 * The mini player is not arranged by a drag to a screen's edge. Its tab may be narrower than Windows lets a
 * window with its menu be, and has no edges to resize by on a Mac.
 */
export function windowRole(role: 'window' | 'mini' | 'tab'): void {
  count('window.role');
  hostCall(() => optional.windowRole?.(role), undefined);
}

/** A fit's height follows its width as the shape's hold rounds it (KNOWN-ISSUES 109). */
export function windowFitLocked(): boolean {
  return !fitInexact;
}

/**
 * The window read every few ms from the end of the duration until it has the size asked for or rests
 * (`glideEnd`). Fullscreen taking the window ends the wait at once.
 */
function glideLanded(asked: { width: number; height: number }, ms: number): Promise<boolean> {
  const from = performance.now(), due = from + ms;
  const samples: GlideSample[] = [];
  return new Promise<boolean>((done) => {
    const look = () => {
      if (fsOwnsSize()) return done(true);
      const b = appWindow.getBounds();
      // A rest is read from its first and its last sample.
      const same = (g?: GlideSample) => !!g && g.width === b.width && g.height === b.height;
      if (same(samples[samples.length - 1]) && same(samples[samples.length - 2])) samples[samples.length - 1].at = performance.now();
      else samples.push({ at: performance.now(), width: b.width, height: b.height });
      const end = glideEnd(asked, due, samples);
      if (end === 'wait') return void setTimeout(look, 8);
      logWin('window_frame_glide_end', { end, after: Math.round(performance.now() - from), width: b.width, height: b.height });
      done(true);
    };
    setTimeout(look, ms);
  });
}

/**
 * The window's frame taken to a rectangle (physical px), over `ms`. Answers at the animation's real end,
 * later than `ms` (`glideLanded`): the shape's hold that comes next is fitted by Skathi to the window as it
 * is at that moment.
 */
export function windowFrameGlide(to: { x: number; y: number; width: number; height: number; ms: number }): Promise<boolean> {
  return call('window.frameGlide', () => {
    logWin('window_frame_glide', to);
    // The frame asked for was worked out from fullscreen's size (`whenWindowOwn`).
    if (fsOwnsSize()) return true;
    // The target is the content size with this window's chrome added back.
    const k = appWindow.scaleFactor, b = ownBounds();
    // Windows: no title bar, and `getBounds()` is larger than the viewport by the invisible border, which
    // `setBounds` does not take back: adding it would grow the window by 14.67 px on every file.
    const mac = !IS_WINDOWS;
    const chromeW = mac ? b.width - window.innerWidth : 0, chromeH = mac ? b.height - window.innerHeight : 0;
    const ms = Number(to.ms) || 0;
    const asked = { width: Number(to.width) / k + chromeW, height: Number(to.height) / k + chromeH };
    appWindow.setBounds(
      { x: Number(to.x) / k, y: Number(to.y) / k, ...asked },
      { animate: ms > 0 ? { duration: ms, easing: 'ease-in-out' } : false },
    );
    if (ms <= 0) return true;
    return glideByTimer ? new Promise<boolean>((done) => setTimeout(() => done(true), ms)) : glideLanded(asked, ms);
  });
}

/**
 * The mini player's way in or out as one animated change of the frame (morph.rs), with mpv's last picture
 * held and scaled and the page's views hidden. Physical px. `corner`: to the bottom right corner of the
 * screen's visible frame, `pad` CSS px in, `x` and `y` unused. `grow`: the picture is drawn at the size the
 * window ends at from the start (the way out).
 *
 * `ease`: `"out"` moves from the first step and settles (the fit to a picture's shape), `"past"` does too and
 * may end past the screen's edge (the mini player put away), `"back"` is the way back from there.
 *
 * `started` runs once the picture is held and the page hidden: what the page lays out from then on is first
 * seen at the end. Answers the frame, or null where the host does not take it or fullscreen has the window:
 * the caller takes the frame in one call.
 */
export function windowMorph(to: {
  x: number;
  y: number;
  width: number;
  height: number;
  ms: number;
  corner?: boolean;
  pad?: number;
  grow?: boolean;
  ease?: 'out' | 'past' | 'back';
  started?: () => void;
}): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return call('window.morph', () => {
    const morph = optional.miniMorph;
    if (typeof morph !== 'function' || fsOwnsSize()) return null;
    const { started, ...asked } = to;
    logWin('window_morph', asked);
    const k = appWindow.scaleFactor;
    const ms = Math.max(0, Number(to.ms) || 0);
    const r = hostCall(() => {
      optional.morphEase?.(to.ease ?? '');
      return morph(to.x / k, to.y / k, to.width / k, to.height / k, !!to.corner, Number(to.pad) || 0, ms, !!to.grow);
    }, null);
    if (!r) return null;
    const at = { x: Math.round(r.x * k), y: Math.round(r.y * k), width: Math.round(r.width * k), height: Math.round(r.height * k) };
    started?.();
    // On a timer: the page is hidden while the way runs, and has no frames.
    const from = performance.now();
    return new Promise<typeof at>((done) => {
      const look = () => {
        const busy = ms > 0 && hostCall(() => optional.miniMorphBusy?.() ?? false, false);
        if (busy && performance.now() - from < ms + 1000) return void setTimeout(look, 8);
        logWin('window_morph_end', { after: Math.round(performance.now() - from), ...at });
        done(at);
      };
      look();
    });
  });
}

/** In CSS px; 0 for square ones. macOS only: Windows rounds its windows itself. */
export function windowCorners(radius: number): Promise<void> {
  return call('window.corners', () => mpv.windowCorners?.(radius));
}

/**
 * The cursor chosen again after the page changed what a box under a resting pointer asks for
 * (Onboarding.svelte's shield). Windows only: the host repeats the pointer's last move.
 */
export function windowPointerRefresh(): Promise<void> {
  return call('window.pointerRefresh', () => optional.pointerRefresh?.());
}

/** Whether this host says when a loading picture is on screen (`windowPictureShown`). Not on macOS. */
export function windowPictureGate(): Promise<boolean> {
  return call('window.pictureGate', () => typeof optional.picturePresents === 'function' && IS_WINDOWS);
}

/** `gone` ends when it is off (`shell/start-cover.ts`). */
export const startCover: { gone: Promise<void> } = { gone: Promise.resolve() };

/** The start's cover gone and the first frame of the file presented, or 3 s. The demo's sound waits for it (demo.svelte.ts). */
export function windowPictureShown(): Promise<void> {
  return call('window.pictureShown', () => {
    const presents = () => hostCall(() => optional.picturePresents?.() ?? 1, 1);
    return startCover.gone.then(
      () =>
        new Promise<void>((done) => {
          const t0 = performance.now();
          const poll = () => (presents() >= 1 || performance.now() - t0 > 3000 ? done() : void requestAnimationFrame(poll));
          poll();
        }),
    );
  });
}

/**
 * The demo's backdrop is laid out in the window, so a fullscreen transition scales its held frame about the
 * middle (macOS, live_resize.rs `similar_hold`).
 */
export function windowPictureLaidOut(arg: { unit: number }): Promise<void> {
  return call('window.pictureLaidOut', () => optional.fsLaidOut?.(Number(arg.unit) || 0));
}

/**
 * Whether the picture may follow the window by itself through a live resize: a film filling the window does
 * (macOS, child.rs `live_follow`); the mini player keeps the page's placement.
 */
export function windowPictureFollows(arg: { on: boolean }): Promise<void> {
  return call('window.pictureFollows', () => optional.pictureFollows?.(!!arg.on));
}

/**
 * A cover over mpv's picture. macOS: a fullscreen transition hides the page's view and shows the video layer
 * alone (child.rs `set_covered`), so while a television plays the casting screen's ground is drawn there too:
 * `glow` is the accent (`#rrggbb`), `strength` its alpha at the middle. With `ground`, the start screen's
 * base color stands over the last film's frame.
 *
 * Windows takes only `ground`: through the one-step fullscreen change (`fsPicture`) the host covers the
 * window in it until the page has presented a frame at the new size (windows/mpv.rs `ground_show`).
 */
export function windowPictureCovered(arg: { on: boolean; glow: string; strength: number; ground?: string }): Promise<void> {
  return call('window.pictureCovered', () => optional.pictureCovered?.(!!arg.on, arg.glow, arg.strength, arg.ground ?? ''));
}

/**
 * macOS: what the next `windowPictureCovered` with a `ground` draws over that color: a picture `width`
 * across, stretched over the window, `rrggbb` after `rrggbb` (the audio screen's blurred cover). Empty: the
 * color alone.
 */
export function windowPictureWash(arg: { width: number; pixels: string }): Promise<void> {
  return call('window.pictureWash', () => optional.pictureWash?.(arg.width, arg.pixels));
}

/**
 * Refused, so `Curtain.svelte` draws the dark. The right path here: mpv draws into the page's own tree, so a
 * fill over it lands in the same frame as the window's size.
 */
export function windowVideoFade<R = void>(_fade: { to: number; ms: number }): Promise<R> {
  return notYet('nativeVideoWindow', 'window.videoFade', refuse('no native video view: the curtain draws the dark'));
}

/**
 * The traffic lights with the idle interface, over a 150 ms fade. Answers whether the pointer is on them now:
 * the last position the page saw, against the rectangle read before the change.
 */
export function windowButtons(arg: { visible: boolean }): Promise<boolean> {
  return call('window.buttons', () => {
    const r = appWindow.getWindowButtonsRect();
    const on = !!r && pointer.x >= r.x && pointer.x < r.x + r.width && pointer.y >= r.y && pointer.y < r.y + r.height;
    appWindow.setWindowButtonsVisible(!!arg.visible, { fade: 150 });
    return on;
  });
}

/** `true` says it is handled. */
export function windowEnterFullscreen(): Promise<boolean> {
  return call('window.enterFullscreen', () => {
    void setFullscreen(true);
    return true;
  });
}

export function windowFullscreenMask<R = void>(): Promise<R> {
  return notYet('fullscreenMask', 'window.fullscreenMask');
}

/**
 * Whether a plain pinch is the window's size; `maxShare`: the most of the screen's visible area it may grow
 * to each way; `holdEdges`: the edges a gesture begins at are kept on the way down too (both the mini
 * player's). macOS: the host takes the gesture before Skathi sees it (pinch.rs); where it does not
 * (`FPUI_PINCH=page`), the `wheel` listener above resizes the window.
 */
export function windowPinchMode(arg: { resize: boolean; maxShare?: number; holdEdges?: boolean }): Promise<void> {
  return call('window.pinchMode', () => {
    const native = hostCall(() => optional.pinchMode?.(!!arg.resize, arg.maxShare ?? 0, !!arg.holdEdges) ?? false, false);
    pinch.resize = !native && !!arg.resize;
  });
}

/** Version 1's. */
export interface Veil {
  setPosition(position: PhysicalPosition): Promise<void>;
  setSize(size: PhysicalSize): Promise<void>;
  setAlwaysOnTop(on: boolean): Promise<void>;
  show(): Promise<void>;
  hide(): Promise<void>;
}

/** None to find. */
export function veilWindow<R = Veil | null>(): Promise<R> {
  return notYet('veilWindow', 'window.veil');
}

export function setVeilColor(_color: string): Promise<void> {
  return notYet('veilWindow', 'window.veilColor');
}

/** macOS: the View menu's check marks, which the page owns (app_menu.rs). */
export function syncWindowMenu(checks: { remember: boolean; fitToVideo: boolean; videoSize: unknown; alwaysOnTop: boolean; snapMini: boolean }): Promise<void> {
  return call('window.syncMenu', () => {
    optional.appMenuChecks?.(!!checks.remember, !!checks.fitToVideo, !!checks.videoSize, !!checks.alwaysOnTop, !!checks.snapMini);
  });
}

/** macOS: by the pointer. */
export const windowResizing = signal<boolean>();
export function onWindowResizing(handler: (on: boolean) => void): () => void {
  return windowResizing.on(handler);
}

/**
 * macOS: through a trackpad scroll, whether the fingers are on it (scroll_phase.rs): no `wheel` arrives while
 * they rest, so a pause cannot be told from the end without it. A mouse wheel and the momentum report
 * nothing.
 */
export function onScrollPhase(handler: (fingersDown: boolean) => void): () => void {
  count('window.onScrollPhase');
  return mpv.on('scroll-phase', (p) => handler(!!p?.down));
}
