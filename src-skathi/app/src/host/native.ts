// The host's own modules, and the one file that imports them; typed in `native-modules.d.ts`. The page goes
// through the typed modules of `host/`: only the shell and the developer drivers (`src/shell`, `src/dev`) may
// read this file directly.
import * as nativeCast from 'native:cast';
import * as nativeCatalog from 'native:catalog';
import * as nativeImportV1 from 'native:importv1';
import * as nativeMpv from 'native:mpv';
import * as nativeNeural from 'native:neural';
import * as nativePlugins from 'native:plugins';
import * as nativeShare from 'native:share';
import * as nativeSubtitles from 'native:subtitles';
import * as nativeTorrents from 'native:torrents';
import * as nativeYtdlp from 'native:ytdlp';

import { fake } from './mpv-fake';

export { app, appFiles, appLaunch, appShell, appWindow } from 'skathi:app';
export { runtime } from 'skathi:runtime';

// On a stock workload (no embedder) the stand-ins for `native:*` throw: mpv is the JS fake there and the
// other modules are null.
const embedded = typeof (globalThis as Record<string, unknown>).__sk_native_module === 'function';

export const mpv = (embedded ? nativeMpv : fake) as typeof nativeMpv;
export const cast: typeof nativeCast | null = embedded ? nativeCast : null;
export const torrents: typeof nativeTorrents | null = embedded ? nativeTorrents : null;
export const catalog: typeof nativeCatalog | null = embedded ? nativeCatalog : null;
export const share: typeof nativeShare | null = embedded ? nativeShare : null;
export const subtitles: typeof nativeSubtitles | null = embedded ? nativeSubtitles : null;
export const plugins: typeof nativePlugins | null = embedded ? nativePlugins : null;
export const ytdlp: typeof nativeYtdlp | null = embedded ? nativeYtdlp : null;
export const neural: typeof nativeNeural | null = embedded ? nativeNeural : null;
export const importV1: typeof nativeImportV1 | null = embedded ? nativeImportV1 : null;

/** Calls a host may not have: an older build, or the other system's. */
export interface OptionalCalls {
  /** As mpv names it (audio_output.rs), null before the watcher's first look; from the first call on, `audio-output` reports changes. */
  audioOutputDefault(): { id: string; name: string } | null;
  /** macOS: the links the system opened the player with since the last ask, once. */
  takePendingLinks(): string[];
  /** Windows (priority.rs). */
  raisePriority(on: boolean): void;
  /** Windows (gpu_choice.rs `state`). */
  gpuState(): Promise<unknown>;
  /** Windows: a key of the list or empty for Automatic; the state after it. */
  gpuChoose(key: string): Promise<unknown>;
  /** Windows: how many frames of the picture the host has presented since the file began to load. */
  picturePresents(): number;
  startedWithFile(): boolean;
  /** Windows: whether the main window draws in half float now. DWM composes such a window over the picture in
   *  linear light, so the page's translucent shades let more through (shell/hdr-text.svelte.ts). */
  windowHdr(): boolean;
  /** Windows: mpv draws into a native layer under the page, which then asks for a transparent backdrop. */
  layerRoute(): boolean;
  /** Windows: the pointer's last move, sent to the window again. */
  pointerRefresh(): void;
  /** macOS: the demo's backdrop is laid out in the window, in units of `unit` CSS px (0: not). */
  fsLaidOut(unit: number): void;
  /** macOS: the picture may follow the window by itself through a live resize (a film), or keeps the page's place (the mini player). */
  pictureFollows(on: boolean): void;
  /**
   * macOS: a cover over the picture, under the page: the casting screen's ground, the accent `#rrggbb` and
   * its strength; or, with `ground`, a plain color, the start screen's (child.rs `set_covered`). Windows
   * takes only `ground`, for a fullscreen change (windows/mpv.rs `ground_show`).
   */
  pictureCovered(on: boolean, glow: string, strength: number, ground: string): void;
  /** macOS: a picture over `pictureCovered`'s plain color, `width` across, as `rrggbb` after `rrggbb`; empty for none (child.rs `set_wash`). */
  pictureWash(width: number, pixels: string): void;
  /** macOS: the system material behind every menu window of the engine's. */
  popupMaterial(shown: boolean): void;
  /** macOS: the verbose log's view of AppKit while a context menu is open: `true` as its first level opens,
   *  `false` as its last closes. */
  menuWatch(open: boolean): void;
  /** macOS, a run's step (`npress`, dev/menu-drive.ts): a left press or release posted to the app's own event
   *  queue, for the player (`window` -1) or the N-th visible menu level, in points from its top left. */
  menuPost(up: boolean, window: number, x: number, y: number): boolean;
  /**
   * The exact frame at `pos` of a local file, drawn by the host's second mpv core onto `<sk-layer
   * name="preview">`, `width` device px wide. Refused where the host cannot, or, unless `always`, where its
   * measurements turned the exact frame off for the file's kind (Auto): its median time is over `limitMs`, or
   * playback dropped frames for it. `source`: what playback opened, whose kind Auto reads. Answered with the
   * `preview` event under `id`.
   */
  previewFrame(id: number, path: string, source: string, pos: number, width: number, always: boolean, limitMs: number): void;
  /** macOS, the scrub engine (`host/scrub.ts`): whether it takes the film, answered with the `scrub` event under `id`. */
  scrubOpen(id: number, path: string): void;
  scrubGo(pos: number, from: number, only: boolean): void;
  scrubEnd(sent: boolean): void;
  /** Whether a hover over `path` shows its storyboard frame as an HDR picture (`thumbShow`) rather than as the
   *  page's JPEG: the file is HDR and plays as HDR. */
  thumbLayered(path: string): boolean;
  /** The page is about to ask for a picture on `<sk-layer name="preview">`: told first, on the page's thread,
   *  so the layer keeps the order of requests whatever order their answers come in. */
  previewAsked(seq: number, exact: boolean): void;
  /** `thumbGet`'s frame drawn onto `<sk-layer name="preview">` as its HDR picture. An older `seq` is not drawn
   *  over a newer one; `crop` is the part the popup shows, `[x, y, w, h]` as fractions. */
  thumbShow(path: string, pos: number, exact: boolean, seq: number, crop: number[]): Promise<number>;
  /** macOS: "Settings…" with Cmd+comma, titled in this language; false while there is no menu bar. */
  appMenu(lang: string): boolean;
  /** macOS: the View menu's check marks (app_menu.rs), kept across a rebuild in another language. */
  appMenuChecks(remember: boolean, fitToVideo: boolean, videoSize: boolean, alwaysOnTop: boolean, snapMini: boolean): void;
  /**
   * The mini player's way in or out, animated with the picture held (morph.rs). CSS px, `y` down from the
   * primary screen's top (Windows: of the virtual screen, the outer frame); `corner`: the bottom right corner
   * of the window's screen, `pad` in. The frame it goes to, or null.
   */
  miniMorph(x: number, y: number, w: number, h: number, corner: boolean, pad: number, ms: number, grow: boolean): { x: number; y: number; width: number; height: number } | null;
  /** Windows: the frame outside the client area (the invisible border), physical px. */
  windowBorder(): { width: number; height: number } | null;
  /** The sides of the window's screen with no Dock, taskbar or other screen beyond them. Null with no window. */
  screenEdges(): { left: boolean; right: boolean } | null;
  /** Past the screen's edge too (`setBounds` keeps it inside on Windows). CSS px. */
  windowPlace(x: number, y: number): void;
  /** macOS (mini_drag.m): 2 when the host moves the mini player until the release, 0 for the system's own drag, 1 for none. */
  miniDrag(): number;
  /** In the system's own units, whichever window it is over. */
  pointerPlace(): { x: number; y: number } | null;
  /** For what the system does with it by itself (windows/morph.rs `set_role`, mini_drag.m). */
  windowRole(role: 'window' | 'mini' | 'tab'): void;
  miniMorphBusy(): boolean;
  /**
   * macOS: the easing of the next `miniMorph` alone, told in the same turn (`miniMorph` already takes the
   * most parameters a host method may): `"out"` moves from the first frame and settles, `"past"` does too and
   * may end past the screen's edge, anything else eases in and out.
   */
  morphEase(ease: string): void;
  /**
   * macOS: the frame of the window the picture is in (CSS px, `y` down from the primary screen's top) and its
   * screen's scale. `appWindow.getBounds()` answers the window whose frame is being committed, which in a
   * click on a menu's row is the menu's.
   */
  windowFrame(): { x: number; y: number; width: number; height: number; scale: number } | null;
  /**
   * macOS: whether the host itself takes a plain pinch for the window's size; `maxShare`: the most of the
   * screen's visible area each way (0: no limit), `hold`: the edges a gesture begins at are kept on the way
   * down too.
   */
  pinchMode(resize: boolean, maxShare: number, hold: boolean): boolean;
  /** macOS: the settings' window brought to the front with the keyboard (`front`), or in front of its level without it (`raise`). */
  ownWindow(what: 'front' | 'raise'): boolean;
  /** macOS: the cursor hidden until the mouse moves, where it rests over the player's key window; whether it
   *  was. AppKit may undo `cursor: none`. */
  cursorRest(): boolean;
  /** macOS (scroll_phase.rs): null before the first one. */
  scrollSource(): string | null;
  /** macOS: `begin` notes whether the app has the keyboard, `end` gives it to the window the player is in now. */
  playerKeys(what: 'begin' | 'end'): boolean;
  fsQueued(): boolean;
  fsTarget(): boolean | null;
  fsRequest(on: boolean, actual: boolean): 'enter' | 'exit' | 'queued' | 'none';
  fsNext(actual: boolean): 'enter' | 'exit' | 'none';
  fsWanted(on: boolean): boolean;
  fsAnimBusy(): boolean;
  /** Windows: a fullscreen change without the animation is about to switch the window (`switchDirect`, fullscreen.ts). */
  fsDirect(on: boolean): void;
  /** macOS. `fsTarget` is not null at rest in fullscreen without a Space. */
  fsBusy(): boolean;
  fsSpaceSetting(): boolean;
  fsSpace(on: boolean): void;
  fsOwnsSize(): boolean;
  /** macOS (default_app.rs). */
  defaultAppState(): Promise<unknown>;
  defaultAppSet(audio: boolean): Promise<unknown>;
  defaultAppRestore(): Promise<unknown>;
  /** Onboarding's (players.rs): `{ players: [{ id, installed, opensVideo, icon }] }`. */
  detectPlayers(): Promise<unknown>;
  /** Windows (commands.rs `portable_state`). */
  portableState(): { portable: boolean; installed: boolean; location: string };
  /** Windows (shell.rs `ownership`): all, some (a registration that went part of the way), none. */
  shellHandlerState(): Promise<string>;
  /** Windows, a portable copy only; the state afterwards. */
  shellHandlerSet(on: boolean): Promise<string>;
  /** One check of the signed update feed (update.rs); the state after it. */
  updateCheck(): Promise<unknown>;
  /** The state at once (`downloading`). */
  updateDownload(): unknown;
  /** `{ version, notes, restarted }`. */
  updateInstalledNotes(): Promise<unknown>;
  updateState(): unknown;
  /** The window closes and the new version starts. */
  updateApply(): void;
  /** macOS: whether a quit the viewer asks for may wait for the page (quit.rs). */
  quitListen(on: boolean): void;
  quitReady(): void;
  /** relaunch.rs. */
  restart(): void;
  /** A window another player opened: its settings are a copy that ends with it (guest.rs). */
  isGuest(): boolean;
  /** Among those open when it started: 0 the first player. */
  guestIndex(): number;
  /** A process of its own, playing `paths` (none: its start screen). Answered when it is started. */
  openWindow(paths: string[]): Promise<void>;
  /** Once each (guest_ask.rs). */
  takeWindowRequests(): { id: number; paths: string[] }[];
  /** `error` empty when the window was started. */
  answerWindowRequest(id: number, error: string): void;
  /** macOS, in a guest: what changed in its storage (a JSON batch, `lib/guest-save.ts`), handed to the first player. Refused when it was not taken. */
  saveGuestChanges(changes: string): Promise<void>;
  /** As the window closes: on the page's thread, half a second at most. Throws when it was not taken. */
  saveGuestChangesNow(changes: string): void;
  /** macOS: a batch to a string, once each. */
  takeGuestChanges(): string[];
}
export const optional = mpv as unknown as Partial<OptionalCalls>;

export function hostCall<T>(f: () => T, fallback: T): T {
  try {
    return f();
  } catch {
    return fallback;
  }
}

export { IS_WINDOWS } from './platform';
