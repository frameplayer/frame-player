// The application itself: its version, what the system opens for it, the links it is opened with,
// the menu's actions.
import { call, count } from './calls';
import { signal } from './events';
import { app, appLaunch, appShell, hostCall, mpv, optional, runtime } from './native';
import { isGuestWindow } from './new-window';
import { IS_WINDOWS } from './platform';

/**
 * The version the page shows and reports: the payload's own (Skathi's `app.getVersion()`). A build
 * writes its one number there, `FP_VERSION` (`scripts/payload-version.mjs`), the same one the package
 * is then given (`vpk pack -v`); without the variable it is `"version"` of `sk.config.json`.
 */
export function getVersion(): Promise<string> {
  return call('app.version', () => app.getVersion());
}

/**
 * Whether a mouse wheel's notch glides (Skathi's `app.smoothWheel`, 120 ms easing out) or moves the
 * page at once. Set from every window as it starts: the engine keeps it for the thread that draws.
 */
export function setSmoothWheel(on: boolean): void {
  count('app.setSmoothWheel');
  app.smoothWheel = on;
}

/**
 * The version of what draws the page, for the settings' "about" line: Skathi's own
 * (`runtime.version`). The name is version 1's, whose page is drawn by a web view.
 */
export function webviewVersion(): Promise<string | null> {
  return call('app.webviewVersion', () => runtime.version);
}

/**
 * A link in the system's browser, or whatever the system has for its scheme (`ms-settings:` on
 * Windows): Skathi's `appShell.openExternal`. It ends once the system has taken the link, and
 * refuses a `file:` URL, which is a path's business (`revealItemInDir`).
 */
export function openUrl(url: string): Promise<void> {
  return call('app.openUrl', () => appShell.openExternal(String(url ?? '')));
}

/**
 * A file shown in its folder, selected: Finder or Explorer, through Skathi's
 * `appShell.showItemInFolder`. The path is absolute; one that is not there any more is refused.
 */
export function revealItemInDir(path: string): Promise<void> {
  return call('app.revealItemInDir', () => appShell.showItemInFolder(String(path ?? '')));
}

/**
 * The player quits and starts again: the host's own (`relaunch.rs`), since Skathi's `app.restart`
 * refuses in an embedded host. What the page must have on disk before the next start is written
 * before this is called; a host without the call refuses.
 */
export function restartApp(): Promise<void> {
  return call('app.restart', () => {
    if (!optional.restart) throw 'this host cannot restart';
    optional.restart();
  });
}

/** macOS: a quit that asks no window to close (Cmd+Q, the menu's Quit, the Dock's, an update's restart); `connect.ts` feeds it. */
export const quitAsked = signal<void>();
/**
 * What is done before such a quit goes on. The host has hidden the player and paused mpv by then, and waits for
 * the handler's promise, two seconds at most (`quit.rs`). It asks once, and only while somebody listens here:
 * a page that is still loading does not hold a quit. The system's own quits (logging out, restarting, shutting
 * down) are not held either. Windows has no such way out: there every quit closes the window (`onCloseRequested`).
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

/** The scheme of a link to the player itself; version 1's `frameplayer://` is never declared by this one. */
const LINK_SCHEME = 'frameplayer2';

/**
 * Links to the player itself: `frameplayer2://join/<code>`, a room's invitation. macOS: the bundle's
 * Info.plist declares the scheme, the system hands a link to the host as it hands a file
 * (`on_open_urls`), and the host keeps it in a list of its own and sends `link`. Windows: an installed
 * copy registers the scheme for the user at its start (`registerLinkScheme`, Skathi's `appLaunch`); a
 * link that starts the player is `appLaunch.url`, and one that arrives while it runs is the `launch`
 * event's `url`. `connect.ts` feeds both in through `linksArrived`.
 *
 * The host's events are connected before the page is mounted, and the page listens later still
 * (`initDeepLinks`): a link that arrives in between waits in `early` and is among `launchUrls`.
 */
const arrived = signal<string[]>();
const early: string[] = [];
let listening = 0;

/** Links from the host, as they come: to the page when it listens, kept for `launchUrls` until then. */
export function linksArrived(urls: readonly string[]): void {
  const links = urls.filter((u) => typeof u === 'string' && u.length > 0);
  if (!links.length) return;
  if (listening > 0) arrived.emit(links);
  else early.push(...links);
}

/** Links that arrive while the player runs. */
export function onOpenUrl(handler: (urls: string[]) => void): () => void {
  listening++;
  const off = arrived.on(handler);
  return () => {
    listening--;
    off();
  };
}
/**
 * The links the process was started with and those that came before the page listened, once (the
 * lists are emptied); `null` for none.
 */
export function launchUrls(): Promise<string[] | null> {
  return call('app.launchUrls', () => {
    const urls = [...early.splice(0), ...(optional.takePendingLinks?.() ?? [])];
    if (appLaunch?.url) urls.push(appLaunch.url);
    return urls.length ? urls : null;
  });
}
/**
 * Windows: the scheme registered for the user, to open this copy. An installed copy only: a
 * portable one would leave the user's registry naming a folder that can be carried away, and a
 * development build would take the links of the installed player, and a window another player
 * opened leaves a registration to that player (`guest.rs`). Not in `"protocols"` of
 * sk.config.json for that reason: Skathi registers what is declared there for every packaged copy,
 * a portable one among them. A scheme another application holds is refused, and the refusal is the
 * caller's to ignore. macOS needs none of this: the bundle declares the scheme.
 */
export function registerLinkScheme(): Promise<void> {
  return call('app.registerLinkScheme', () => {
    if (!IS_WINDOWS || !appLaunch) return;
    // The host's own answer for "laid out as a release" (the payload beside the executable), which
    // is what gives a copy its single instance too; `portableState().installed` only means "not
    // portable" and is true of a development build.
    const copy = mpv.diagBuild();
    if (!copy.installed || copy.portable || isGuestWindow) return;
    appLaunch.registerProtocol(LINK_SCHEME);
  });
}
/** Whether an argument is a `magnet:` link: the scheme and nothing more; the torrent engine judges the rest. */
export function isMagnetArg(arg: unknown): arg is string {
  return typeof arg === 'string' && /^magnet:\?/i.test(arg.trim());
}

let launchMagnetTaken = false;
/**
 * Windows: the `magnet:` link the process was started with, once (null after the first ask, and on macOS, where
 * the bundle declares no such scheme). The player is one candidate for the scheme there, never its owner
 * (`windows/shell.rs`, `file_types::registry`): picked in "Open with" or Settings, the system starts it with the
 * link as its argument, which Skathi keeps in `appLaunch.argv` (its `paths` hold only files that exist). A magnet
 * handed to a running player arrives with the `launch` event instead (`connect.ts`).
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
 * An action of the system's menu or window buttons, by its name (macOS): `fullscreen` from the green
 * button and the View menu's item, and every item of the menu bar the host builds (`app_menu.rs`) by
 * its id (`settings`, `open`, `win_ontop`, …), which `runMenuAction` (app-menu.ts) runs.
 */
export const menuActions = signal<string>();
export function onMenuAction(handler: (action: string) => void): () => void {
  return menuActions.on(handler);
}

/**
 * macOS: the menu bar built in this language (`app_menu.rs` holds the three tables), "Settings…" with
 * Cmd+comma among its items. True once it is built; while it is, the chord is the menu's and the page
 * lets it go (`input.svelte.ts`). False on a host without the call (Windows, which has no menu bar)
 * and while the menu bar is not built yet.
 */
export function setAppMenuLanguage(lang: string): boolean {
  count('app.menuLanguage');
  return hostCall(() => optional.appMenu?.(lang) ?? false, false);
}
