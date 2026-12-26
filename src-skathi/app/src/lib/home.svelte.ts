/**
 * Which part of the home screen is up, and what the viewer chose of it: the layout and the tab.
 * State alone, so that the surface stack (overlays.svelte.ts) can unwind it on Escape.
 */

import { asLayout, asTab, type HomeLayout, type HomeTab } from './home-layout';
import { shownFrom, type RecentItem } from './recents';

/// Keys of their own: `frameplayer.home`, beta.63's switch of a large card, means nothing any more.
const LAYOUT_KEY = 'frameplayer.homeLayout';
const TAB_KEY = 'frameplayer.homeTab';
/// Not a field of `frameplayer.history`: what is kept there are the privacy rules, and this is none.
const FOLDERS_KEY = 'frameplayer.homeFolders';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not critical: the choice simply will not survive a restart
  }
}

function readFolders(): string[] {
  try {
    const list: unknown = JSON.parse(read(FOLDERS_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((dir): dir is string => typeof dir === 'string' && dir.trim() !== '') : [];
  } catch {
    return [];
  }
}

class Home {
  /// Every card instead of one row of them.
  all = $state(false);
  searching = $state(false);
  query = $state('');
  /// The key of the series whose episodes are listed over the screen.
  series = $state<string | null>(null);
  /// Files are being dragged over the window.
  dragging = $state(false);
  layout = $state<HomeLayout>(asLayout(read(LAYOUT_KEY)));
  /// The tab of the centered layout, as it was last chosen: it may have nothing to show (`tabIn`).
  tab = $state<HomeTab>(asTab(read(TAB_KEY)));
  /// The folders whose files the lists show; empty: every file. It hides, and nothing else (`shownFrom`).
  folders = $state<string[]>(readFolders());
}

export const home = new Home();

export function setHomeLayout(layout: HomeLayout) {
  home.layout = layout;
  write(LAYOUT_KEY, layout);
}

export function setHomeTab(tab: HomeTab) {
  home.tab = tab;
  write(TAB_KEY, tab);
}

/// Changed through `addHomeFolder` and `removeHomeFolder` (history.svelte.ts), which read the lists again.
export function setHomeFolders(folders: string[]) {
  home.folders = folders;
  write(FOLDERS_KEY, JSON.stringify(folders));
}

/** Of what the history holds, what the start screen shows. */
export function shownOnHome(items: readonly RecentItem[]): RecentItem[] {
  return items.filter(shownFrom(home.folders, items.filter((item) => item.pinned)));
}

/** Back to what the screen opens on. */
export function resetHome() {
  home.all = false;
  home.searching = false;
  home.query = '';
  home.series = null;
}

export function endSearch() {
  home.searching = false;
  home.query = '';
}

/** Escape: the innermost part of the screen goes. False when there is none. */
export function unwindHome(): boolean {
  if (home.series !== null) home.series = null;
  else if (home.searching) endSearch();
  else if (home.all) home.all = false;
  else return false;
  return true;
}
