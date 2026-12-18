/**
 * A plugin's section, open over the start screen: which one, what is searched in it, and where it
 * goes while a film or the catalog stands in its place.
 *
 * What is in it is the plugin's (`surfaces.svelte.ts`); the sheet, its head and its search field are
 * the player's. The plugin keeps its own pages: leaving one for another happens inside its surface,
 * and the section knows no more of it than the title the plugin gives the page shown.
 *
 * Nothing here draws anything: `PluginSection.svelte` reads `pluginSection`.
 */
import { untrack } from 'svelte';

import { catalog, openNamedTitle } from '$lib/catalog.svelte';
import { locale, t } from '$lib/i18n.svelte';
import { showOsd } from '$lib/osd.svelte';
import { startScreen } from '$lib/start-screen.svelte';

import { cleanLine } from './film';
import { mayRun, noteGesture, pluginById, pressedLately, setCall } from './runtime.svelte';
import { closeSurface, goBackIn, openSurface, type Surface } from './surfaces.svelte';
import { readNamedTitle } from './titles';
import { pluginName } from './words';

/** A search begins once the viewer pauses. */
const SEARCH_DELAY_MS = 350;
const QUERY_MAX = 200;
/** At most one toast of a plugin's in this time. */
const TOAST_MS = 1500;

interface Open {
  plugin: string;
  section: string;
  surface: Surface;
}

class PluginSection {
  open = $state.raw<Open | null>(null);
  query = $state('');
  /** The page the search found stands on, over the section's own; the last one's, until the next has something to show. */
  found = $state.raw<Surface | null>(null);
  /** The next search's, drawing out of sight. */
  next = $state.raw<Surface | null>(null);
  /** What is on screen. */
  shown = $derived(this.found ?? this.open?.surface ?? null);
}

export const pluginSection = new PluginSection();

let searchTimer: ReturnType<typeof setTimeout> | undefined;
/** Kept, with its page as it stood, while a film the section opened plays. `unsearched`: the page found is not yet the words'. */
let parked: { open: Open; query: string; found: Surface | null; unsearched: boolean } | null = null;

function stopTimer(): void {
  clearTimeout(searchTimer);
  searchTimer = undefined;
}

/** How far each page was scrolled when it last left the screen. */
const scrolled = new WeakMap<Surface, number>();
export const leaveScroll = (surface: Surface, top: number): void => void scrolled.set(surface, top);
export const returnScroll = (surface: Surface): number => scrolled.get(surface) ?? 0;

/** Opens a plugin's section: the press on its way in is the viewer's gesture in it. `route`: where in it the plugin asked to begin (`refusal.ts`). */
export function openPluginSection(plugin: string, section: string, route?: string): void {
  const record = pluginById(plugin);
  if (!record || !mayRun(record)) return;
  forgetParkedSection();
  closePluginSection();
  noteGesture(plugin);
  pluginSection.open = { plugin, section, surface: openSurface(plugin, { kind: 'section', id: section, ...(route === undefined ? {} : { route }) }) };
}

function endSearch(): void {
  stopTimer();
  if (pluginSection.next) closeSurface(pluginSection.next);
  if (pluginSection.found) closeSurface(pluginSection.found);
  pluginSection.next = null;
  pluginSection.found = null;
}

export function closePluginSection(): void {
  endSearch();
  pluginSection.query = '';
  const was = pluginSection.open;
  pluginSection.open = null;
  if (was) closeSurface(was.surface);
}

/** A film of the section's own is starting: the section steps aside as it is, and is come back to. */
export function parkPluginSection(): void {
  const open = pluginSection.open;
  if (!open) return;
  const unsearched = searchTimer !== undefined || pluginSection.next !== null;
  stopTimer();
  if (pluginSection.next) closeSurface(pluginSection.next);
  forgetParkedSection();
  parked = { open, query: pluginSection.query, found: pluginSection.found, unsearched };
  pluginSection.next = null;
  pluginSection.found = null;
  pluginSection.query = '';
  pluginSection.open = null;
}

/** Back on the start screen after such a film: the section as it was left. */
export function unparkPluginSection(): void {
  const was = parked;
  if (!was || pluginSection.open) return;
  const record = pluginById(was.open.plugin);
  if (!record || !mayRun(record)) {
    forgetParkedSection();
    return;
  }
  parked = null;
  pluginSection.query = was.query;
  pluginSection.found = was.found;
  pluginSection.open = was.open;
  if (was.unsearched) search();
}

export function forgetParkedSection(): void {
  const was = parked;
  parked = null;
  if (!was) return;
  if (was.found) closeSurface(was.found);
  closeSurface(was.open.surface);
}

/** Something that is not a plugin's plays: the section does not stand over it, and there is no page to come back to. */
export function leaveForAnotherFilm(): void {
  forgetParkedSection();
  closePluginSection();
}

/** Escape: the way back of the plugin's page on screen, then the search, then the section itself. False when no section is open. */
export function unwindPluginSection(): boolean {
  if (!pluginSection.open) return false;
  if (pluginSection.shown && goBackIn(pluginSection.shown)) return true;
  if (pluginSection.query || pluginSection.found) setQuery('');
  else closePluginSection();
  return true;
}

/**
 * The viewer's words in the search field. Each search is a page of its own of the plugin's, drawn
 * out of sight until it has something to show: the last answer stays on screen between two letters.
 */
export function setQuery(typed: string): void {
  const query = typed.slice(0, QUERY_MAX);
  pluginSection.query = query;
  stopTimer();
  if (!query.trim()) {
    endSearch();
    return;
  }
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    if (!pluginSection.open) return;
    noteGesture(pluginSection.open.plugin);
    search();
  }, SEARCH_DELAY_MS);
}

/** A page for the words in the field. */
function search(): void {
  const open = pluginSection.open;
  if (!open) return;
  if (pluginSection.next) closeSurface(pluginSection.next);
  const page = openSurface(open.plugin, { kind: 'search', id: open.section, query: pluginSection.query.trim() });
  // The first answer has nothing to stand behind: it is shown as it comes.
  if (pluginSection.found) pluginSection.next = page;
  else pluginSection.found = page;
}

/** Whether this plugin's page is what the viewer is looking at. */
const onScreen = (plugin: string): boolean => pluginSection.open?.plugin === plugin && !catalog.open;

const toasted = new Map<string, number>();

/** The section's standing rules, and its part of what a plugin may call. Call during a component's initialization. */
export function initPluginSection(): void {
  // The player's own catalog, raised at a title the plugin names. The name is looked up as the
  // viewer's own words in the catalog are, so it is the viewer's press that sends it, from the
  // plugin's page on screen, and the catalog's switch that decides whether it is sent at all. The
  // plugin hears whether the lookup began, and nothing of what was found or chosen there.
  setCall('catalogOpen', (plugin, query) => {
    const id = plugin.manifest.id;
    const named = readNamedTitle(typeof query === 'string' ? { title: query } : query);
    if (!onScreen(id) || !pressedLately(id)) throw new Error('catalogOpen: the catalog is opened by the viewer’s press on the plugin’s page, not by the plugin itself');
    if (!catalog.enabled) {
      showOsd(t('plugin.catalog_off'));
      return false;
    }
    // A release chosen there plays over the start screen: the section does not stand over it. A
    // section left while the title was looked up is not answered with a catalog.
    const from = pluginSection.open;
    void openNamedTitle(named, { played: () => void (pluginSection.open === from && closePluginSection()), still: () => onScreen(id) && pluginSection.open === from });
    return true;
  });

  // A word of the plugin's over the player, under the plugin's name: in the wake of the viewer's
  // press or while its page is on screen, and not a stream of them.
  setCall('toast', (plugin, text) => {
    const id = plugin.manifest.id;
    const said = cleanLine(text, 200);
    const now = performance.now();
    if (!said || (!onScreen(id) && !pressedLately(id)) || now - (toasted.get(id) ?? -TOAST_MS) < TOAST_MS) return false;
    toasted.set(id, now);
    showOsd(said, { sub: pluginName(plugin, locale()) });
    return true;
  });

  // A plugin switched off or removed while its section is up, or waits behind a film: both go with it.
  $effect(() => {
    const runs = (id: string) => {
      const record = pluginById(id);
      return !!record && mayRun(record);
    };
    if (pluginSection.open && !runs(pluginSection.open.plugin)) closePluginSection();
    if (parked && !runs(parked.open.plugin)) forgetParkedSection();
  });
  // Back on the start screen after a plugin's film: the section it was opened from is put back.
  $effect(() => {
    // The start screen alone: the section parking itself is what happens before it goes.
    if (startScreen.showEmpty) untrack(unparkPluginSection);
  });
  // The next search has something to show (or a reason not to): it takes the last one's place.
  $effect(() => {
    const next = pluginSection.next;
    if (!next || (!next.drawn && !next.error)) return;
    if (pluginSection.found) closeSurface(pluginSection.found);
    pluginSection.found = next;
    pluginSection.next = null;
  });
}
