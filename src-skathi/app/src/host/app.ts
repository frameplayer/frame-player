import { call, count } from './calls';
import { signal } from './events';
import { app, appLaunch, appShell, hostCall, mpv, optional, runtime } from './native';
import { isGuestWindow } from './new-window';
import { IS_WINDOWS } from './platform';

/**
 * The version the page shows and reports: the payload's own. A build writes its one number there
 * (`FP_VERSION`, `scripts/payload-version.mjs`), the same one the package is given; without the variable it
 * is `"version"` of `sk.config.json`.
 */
export function getVersion(): Promise<string> {
  return call('app.version', () => app.getVersion());
}

/**
 * Whether a mouse wheel's notch glides or moves the page at once. Set from every window as it starts: the
 * engine keeps it for the thread that draws.
 */
export function setSmoothWheel(on: boolean): void {
  count('app.setSmoothWheel');
  app.smoothWheel = on;
}

/** Skathi's version. The name is version 1's, whose page is drawn by a web view. */
export function webviewVersion(): Promise<string | null> {
  return call('app.webviewVersion', () => runtime.version);
}

/**
 * A link in the system's browser, or whatever the system has for its scheme (`ms-settings:` on Windows).
 * Refuses a `file:` URL (`revealItemInDir`).
 */
export function openUrl(url: string): Promise<void> {
  return call('app.openUrl', () => appShell.openExternal(String(url ?? '')));
}

/** A file shown selected in its folder. The path is absolute; one that is not there any more is refused. */
export function revealItemInDir(path: string): Promise<void> {
  return call('app.revealItemInDir', () => appShell.showItemInFolder(String(path ?? '')));
}

/**
 * The player quits and starts again: the host's own (`relaunch.rs`), since Skathi's `app.restart` refuses in
 * an embedded host. What must be on disk before the next start is written before this is called.
 */
export function restartApp(): Promise<void> {
  return call('app.restart', () => {
    if (!optional.restart) throw 'this host cannot restart';
    optional.restart();
  });
}

/** macOS: a quit that asks no window to close (Cmd+Q, the menu's, the Dock's, an update's restart). */
export const quitAsked = signal<void>();
/**
 * What is done before such a quit goes on: the host has hidden the player and paused mpv, and waits for the
 * handler's promise, two seconds at most (`quit.rs`). It asks once, and only while somebody listens here. The
 * system's own quits (logging out, shutting down) are not held. On Windows every quit closes the window
 * (`onCloseRequested`).
 */
export function onQuitAsked(handler: () => void | Promise<void>): () => void {
  const off = quitAsked.on(() => {
    void (async () => {
      try {
        await handler();
      } finally {
        count('app.quitReady');
        optional.quitReady?.();
      }
    })();
  });
  count('app.quitListen');
  optional.quitListen?.(true);
  return () => {
    off();
    count('app.quitListen');
    optional.quitListen?.(false);
  };
}

/** Version 1's `frameplayer://` is never declared by this one. */
const LINK_SCHEME = 'frameplayer2';

/**
 * Links to the player itself: `frameplayer2://join/<code>`. macOS: the bundle's Info.plist declares the
 * scheme, and the host keeps a link in a list of its own and sends `link`. Windows: an installed copy
 * registers the scheme at its start (`registerLinkScheme`); a link that starts the player is `appLaunch.url`,
 * a later one the `launch` event's `url`.
 *
 * The host's events are connected before the page listens (`initDeepLinks`): a link that arrives in between
 * waits in `early` and is among `launchUrls`.
 */
const arrived = signal<string[]>();
const early: string[] = [];
let listening = 0;

export function linksArrived(urls: readonly string[]): void {
  const links = urls.filter((u) => typeof u === 'string' && u.length > 0);
  if (!links.length) return;
  if (listening > 0) arrived.emit(links);
  else early.push(...links);
}

export function onOpenUrl(handler: (urls: string[]) => void): () => void {
  listening++;
  const off = arrived.on(handler);
  return () => {
    listening--;
    off();
  };
}
/** The links the process was started with and those that came before the page listened, once; `null` for none. */
export function launchUrls(): Promise<string[] | null> {
  return call('app.launchUrls', () => {
    const urls = [...early.splice(0), ...(optional.takePendingLinks?.() ?? [])];
    if (appLaunch?.url) urls.push(appLaunch.url);
    return urls.length ? urls : null;
  });
}
/**
 * Windows: the scheme registered for the user, to open this copy. An installed copy only: a portable one
 * would leave the registry naming a folder that can be carried away, a development build would take the
 * installed player's links, and a guest window leaves it to the player that opened it. So it is not in
 * `"protocols"` of sk.config.json, which Skathi registers for every packaged copy. A scheme another
 * application holds is refused, which the caller ignores.
 */
export function registerLinkScheme(): Promise<void> {
  return call('app.registerLinkScheme', () => {
    if (!IS_WINDOWS || !appLaunch) return;
    // The host's own answer for "laid out as a release" (the payload beside the executable);
    // `portableState().installed` only means "not portable" and is true of a development build.
    const copy = mpv.diagBuild();
    if (!copy.installed || copy.portable || isGuestWindow) return;
    appLaunch.registerProtocol(LINK_SCHEME);
  });
}
/** The torrent engine judges the rest. */
export function isMagnetArg(arg: unknown): arg is string {
  return typeof arg === 'string' && /^magnet:\?/i.test(arg.trim());
}

let launchMagnetTaken = false;
/**
 * Windows: the `magnet:` link the process was started with, once. The player is one candidate for the scheme
 * there, never its owner (`file_types::registry`), and the system passes the link as an argument
 * (`appLaunch.argv`; its `paths` hold only files that exist). A running player gets one with the `launch`
 * event (`connect.ts`).
 */
export function takeLaunchMagnet(): Promise<string | null> {
  return call('app.takeLaunchMagnet', () => {
    if (launchMagnetTaken) return null;
    launchMagnetTaken = true;
    const magnet = (appLaunch?.argv ?? []).find(isMagnetArg);
    return magnet ? magnet.trim() : null;
  });
}

/**
 * An action of the system's menu or window buttons, by its name (macOS): `fullscreen` from the green button,
 * and every item of the menu bar by its id (`app_menu.rs`), which `runMenuAction` (app-menu.ts) runs.
 */
export const menuActions = signal<string>();
export function onMenuAction(handler: (action: string) => void): () => void {
  return menuActions.on(handler);
}

/**
 * macOS: the menu bar built in this language, "Settings…" with Cmd+comma among its items. While it is built
 * (true), the chord is the menu's and the page lets it go (`input.svelte.ts`).
 */
export function setAppMenuLanguage(lang: string): boolean {
  count('app.menuLanguage');
  return hostCall(() => optional.appMenu?.(lang) ?? false, false);
}
