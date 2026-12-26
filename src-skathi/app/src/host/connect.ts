// The host's own events into the subscriptions of the page and the shell. Called once, at start
// (`shell/start.ts`), in two parts whose order matters.
import { isMagnetArg, linksArrived, menuActions, quitAsked } from './app';
import { signal } from './events';
import { fileArrived, fileLaunched } from './files';
import { mpvEvents, renderBusy, type MpvEvent } from './mpv';
import { appLaunch, mpv, optional } from './native';
import { windowAsked } from './new-window';
import { remoteCommands, type RemoteCommand } from './now-playing';
import { systemAccentChanged } from './system';
import { windowResizing } from './window';

/**
 * macOS, fullscreen without a Space: `true` while the title bar is shown because the pointer is at the top
 * edge, also in the strip beside a camera housing, where the page sees no pointer (fullscreen.m, "The title
 * bar").
 */
export const titleBarAtTop = signal<boolean>();
/** Windows: subtitles or the OSD reach above the overlay band, so the overlay takes the whole video. */
export const overlayFull = signal<boolean>();
/** macOS, FPUI_OVL_BAND=auto: the fraction of the window's height the overlay band should take. */
export const overlayBand = signal<number>();

export function connectHostEvents(): void {
  mpv.on('event', (payload) => mpvEvents.emit(payload as unknown as MpvEvent));
  // Its beginning, once it runs long, and its end (render_watch.rs).
  mpv.on('render-busy', (p) => renderBusy.emit(p?.done ? 0 : Number(p?.since ?? 0)));
  // Now Playing's commands (media keys, Control Center, AirPods).
  mpv.on('remote', (command) => remoteCommands.emit(command as RemoteCommand));
  // macOS: the green button and AppKit's menu item (fullscreen.rs), through the page's own command so that
  // every way into fullscreen takes one path.
  mpv.on('fullscreen', () => menuActions.emit('fullscreen'));
  // macOS: an item of the menu bar by its id (app_menu.rs).
  mpv.on('menu', (p) => menuActions.emit(String(p?.id ?? '')));
  // The host waits for `quitReady` (quit.rs).
  mpv.on('quit', () => quitAsked.emit());
  mpv.on('topbar', (payload) => titleBarAtTop.emit(!!payload?.on));
  // macOS: hides the bars for its length (live_resize.rs).
  mpv.on('resizing', (p) => windowResizing.emit(!!p?.on));
  mpv.on('accent', (p) => systemAccentChanged.emit(String(p?.color ?? '')));
  // macOS: from Finder, Open With or the Dock while running.
  mpv.on('open', () => fileArrived.emit());
  // Windows: a second launch handed to this instance (`"singleInstance"`): files from Explorer, a link to the
  // player as its `url`, or a `magnet:` as an argument, since it is no path. macOS sends none.
  appLaunch?.addEventListener('launch', (e) => {
    const launch = e as Event & { paths?: readonly string[]; url?: string | null; argv?: readonly string[] };
    fileLaunched(launch.paths ?? []);
    const links = [...(launch.url ? [launch.url] : []), ...(launch.argv ?? []).filter(isMagnetArg).map((a) => a.trim())];
    if (links.length) linksArrived(links);
  });
  // A guest asks for another window (guest_ask.rs).
  mpv.on('window', () => windowAsked.emit());
  // macOS: the host keeps the links in its list (app.rs).
  mpv.on('link', () => {
    linksArrived(optional.takePendingLinks?.() ?? []);
  });
}

export function connectOverlayEvents(): void {
  mpv.on('overlay', (payload) => overlayFull.emit(!!payload?.full));
  mpv.on('band', (p) => overlayBand.emit(Number(p?.f ?? 1)));
}
