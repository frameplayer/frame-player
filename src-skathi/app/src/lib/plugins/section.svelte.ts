/**
 * A plugin's section, open over the start screen: which page of it is shown, and the pages under
 * it that Back returns to.
 *
 * The player keeps the stack; a page is a `route` (the plugin's own word for it) and the view the
 * plugin answered for that route, cleaned (`views.ts`). The plugin is asked again whenever a page
 * is entered or refreshed, so what it shows is never older than the last look. A press on a card or
 * a button is the viewer's gesture in that plugin's interface (`noteGesture`), which is the only
 * moment the plugin may put a question to them.
 *
 * Nothing here draws anything: `PluginSection.svelte` reads `pluginSection`.
 */
import { catalog, openNamedTitle } from '$lib/catalog.svelte';
import { onLocale, t } from '$lib/i18n.svelte';
import { showOsd } from '$lib/osd.svelte';
import { latest } from '$lib/latest';

import { accessOf, ensureSession, lastGesture, noteGesture, pluginById, plugins, registerMethod, argsOf } from './runtime.svelte';
import { readNamedTitle } from './titles';
import { cleanResult, cleanView, initialValues, type ActionRef, type ActionResult, type Route, type View } from './views';

/** The route a section opens on. */
export const HOME_ROUTE: Route = 'home';
/** The page that holds what a search found; never asked of the plugin as a route. */
const SEARCH_ROUTE: Route = '@search';
const SEARCH_DELAY_MS = 350;
/** Cards a grid, or entries a list, may grow to by "more", so one that never ends does not either. */
const MAX_GRID = 2000;
/** How long after the viewer's press a plugin may still send them to the catalog. */
const GESTURE_MS = 60_000;
/**
 * How long a press that sends the viewer to the catalog stays pressed while the title is looked up.
 * The plugin's call is answered then at the latest, well inside the time a plugin's request has
 * (`REQUEST_TIMEOUT_MS`); the catalog still comes up when the lookup ends.
 */
const LOOKUP_WAIT_MS = 15_000;

/** How a list page is drawn: an entry a row with everything said of it, or a card with its picture and names. */
export type ListAs = 'rows' | 'cards';

/** The viewer's choice of `ListAs`, by `<plugin id>/<section id>`: the player's own, not the plugin's. */
const LIST_AS_KEY = 'frameplayer.pluginListAs';

function readListAs(): Record<string, ListAs> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(LIST_AS_KEY) ?? '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter(([, v]) => v === 'cards' || v === 'rows')) as Record<string, ListAs>;
  } catch {
    return {};
  }
}

export interface Page {
  route: Route;
  view: View | null;
  /** What the viewer set on this page: a form's fields, a title's pickers. Sent with every action. */
  values: Record<string, string>;
  loading: boolean;
  /** Why there is no view, in the plugin's or the player's words. */
  error: string;
  /** The next part of a grid is being asked for. */
  growing: boolean;
}

class PluginSection {
  /** The plugin and the section of it that is open. */
  open = $state<{ plugin: string; section: string } | null>(null);
  /** The pages, the shown one last. */
  stack = $state<Page[]>([]);
  query = $state('');
  /** The action in flight, by the pressed control's own key: it shows as busy, the rest wait. */
  busy = $state<string | null>(null);

  page = $derived(this.stack.at(-1) ?? null);
  canGoBack = $derived(this.stack.length > 1);
  /** How each section's lists are drawn (`setListAs`). */
  listAsBy = $state<Record<string, ListAs>>(readListAs());
  /** How the open section's lists are drawn: as rows until the viewer chose cards. */
  listAs = $derived<ListAs>(this.open && this.listAsBy[`${this.open.plugin}/${this.open.section}`] === 'cards' ? 'cards' : 'rows');
}

export const pluginSection = new PluginSection();

/** How far the shown page was scrolled when its sheet last left the screen (`leaveScroll`). */
let leftAt: { page: Page; top: number } | null = null;

/** The section's sheet is leaving the screen with its page scrolled this far. */
export function leaveScroll(top: number): void {
  const page = pluginSection.page;
  leftAt = page && top > 0 ? { page, top } : null;
}

/** The sheet is back: how far the page it shows was scrolled when it left, 0 for any other page. */
export function returnScroll(): number {
  const top = leftAt && leftAt.page === pluginSection.page ? leftAt.top : 0;
  leftAt = null;
  return top;
}

/** Kept while a film the section opened plays, to come back to. */
let parked: { open: { plugin: string; section: string }; stack: Page[] } | null = null;

const loads = latest();
const searches = latest();
let searchTimer: ReturnType<typeof setTimeout> | undefined;

const blank = (route: Route): Page => ({ route, view: null, values: {}, loading: true, error: '', growing: false });

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Asks the plugin for a page's view and puts it on that page, unless a newer ask began meanwhile.
 * `reload`: the viewer pressed Refresh, and the plugin is told so (`ctx.reload`): one that keeps what
 * it read asks its server again. The page shows what it had until the answer comes.
 */
async function load(page: Page, reload = false): Promise<void> {
  const at = pluginSection.open;
  if (!at) return;
  const run = loads.begin();
  page.loading = true;
  page.error = '';
  try {
    const session = await ensureSession(at.plugin);
    const again = reload ? { reload: true } : {};
    const raw =
      page.route === SEARCH_ROUTE
        ? await session.request('search', { section: at.section, query: pluginSection.query.trim(), ...again })
        : await session.request('view', { route: page.route, section: at.section, ...again });
    if (run.stale) return;
    const plugin = pluginById(at.plugin);
    const view = plugin ? cleanView(accessOf(plugin), raw) : null;
    if (!view) throw new Error('the plugin answered with nothing to show');
    // A refresh keeps what the viewer already typed or chose, where the field is still there.
    const start = initialValues(view);
    for (const key of Object.keys(start)) if (key in page.values && page.view) start[key] = page.values[key];
    page.view = view;
    page.values = start;
  } catch (e) {
    if (run.stale) return;
    page.error = words(e);
  } finally {
    if (!run.stale) page.loading = false;
  }
}

function show(stack: Page[]): void {
  pluginSection.stack = stack;
  const top = pluginSection.page;
  if (top) void load(top);
}

/** Opens a plugin's section on its first page. */
export function openPluginSection(plugin: string, section: string): void {
  parked = null;
  noteGesture(plugin);
  pluginSection.open = { plugin, section };
  pluginSection.query = '';
  pluginSection.busy = null;
  show([blank(HOME_ROUTE)]);
}

export function closePluginSection(): void {
  clearTimeout(searchTimer);
  pluginSection.open = null;
  pluginSection.stack = [];
  pluginSection.query = '';
  pluginSection.busy = null;
}

/** A film of the section's own is starting: the section steps aside and is come back to afterwards. */
export function parkPluginSection(): void {
  if (!pluginSection.open) return;
  parked = { open: pluginSection.open, stack: pluginSection.stack };
  closePluginSection();
}

/** Back on the start screen after such a film: the section as it was left, its page asked for again. */
export function unparkPluginSection(): void {
  const was = parked;
  parked = null;
  if (!was || pluginSection.open || !plugins.active.some((p) => p.id === was.open.plugin)) return;
  pluginSection.open = was.open;
  show(was.stack);
}

/** Forgets the section a film stepped over: something else was opened, there is nothing to come back to. */
export function forgetParkedSection(): void {
  parked = null;
}

/**
 * The viewer chose how the open section's lists are drawn. Kept by the player for that section, so
 * the list comes up the same way the next time; the plugin is not told, as nothing it says changes.
 */
export function setListAs(mode: ListAs): void {
  const at = pluginSection.open;
  if (!at) return;
  pluginSection.listAsBy = { ...pluginSection.listAsBy, [`${at.plugin}/${at.section}`]: mode };
  try {
    localStorage.setItem(LIST_AS_KEY, JSON.stringify(pluginSection.listAsBy));
  } catch {
    // not critical: the choice simply will not survive a restart
  }
}

export function goTo(route: Route): void {
  show([...pluginSection.stack, blank(route)]);
}

/** The shown page gives its place to another: a season for a season. */
export function replaceWith(route: Route): void {
  show([...pluginSection.stack.slice(0, -1), blank(route)]);
}

export function goBack(): void {
  if (pluginSection.stack.length < 2) return;
  if (pluginSection.page?.route === SEARCH_ROUTE) pluginSection.query = '';
  show(pluginSection.stack.slice(0, -1));
}

export function refreshPage(): void {
  const top = pluginSection.page;
  if (top) void load(top);
}

/** The viewer's Refresh: the shown page asked for again, the plugin told to ask its own source again. */
export function reloadPage(): void {
  const at = pluginSection.open;
  const top = pluginSection.page;
  if (!at || !top || top.loading) return;
  noteGesture(at.plugin);
  void load(top, true);
}

/** Escape: the search, then the page, then the section itself. False when no section is open. */
export function unwindPluginSection(): boolean {
  if (!pluginSection.open) return false;
  if (pluginSection.canGoBack) goBack();
  else closePluginSection();
  return true;
}

/** The viewer's words in the search field: what they find stands on a page of its own, asked for once they pause. */
export function setQuery(query: string): void {
  pluginSection.query = query;
  clearTimeout(searchTimer);
  const onSearch = pluginSection.page?.route === SEARCH_ROUTE;
  if (!query.trim()) {
    if (onSearch) show(pluginSection.stack.slice(0, -1));
    return;
  }
  const run = searches.begin();
  searchTimer = setTimeout(() => {
    if (run.stale || !pluginSection.open) return;
    noteGesture(pluginSection.open.plugin);
    if (pluginSection.page?.route === SEARCH_ROUTE) refreshPage();
    else goTo(SEARCH_ROUTE);
  }, SEARCH_DELAY_MS);
}

function apply(result: ActionResult): void {
  if (result.toast) showOsd(result.toast);
  const top = pluginSection.page;
  if (result.view && top) {
    top.view = result.view;
    top.values = initialValues(result.view);
    top.error = '';
  }
  if (result.back) goBack();
  if (result.replace) replaceWith(result.replace);
  else if (result.navigate) goTo(result.navigate);
  else if (result.refresh) refreshPage();
}

/**
 * A press on something of the plugin's: the plugin is told, with what the viewer set on the page,
 * and what it answers is carried out. `key` names the pressed control while the answer is awaited.
 */
export async function act(action: ActionRef, key: string): Promise<void> {
  const at = pluginSection.open;
  const page = pluginSection.page;
  if (!at || !page || pluginSection.busy) return;
  noteGesture(at.plugin);
  pluginSection.busy = key;
  try {
    const session = await ensureSession(at.plugin);
    const raw = await session.request('action', { id: action.id, data: action.data, values: { ...page.values }, route: page.route, section: at.section });
    const plugin = pluginById(at.plugin);
    // The section may have closed, or moved on, while the plugin thought.
    if (plugin && pluginSection.open === at) apply(cleanResult(accessOf(plugin), raw));
  } catch (e) {
    if (pluginSection.page === page) page.error = words(e);
  } finally {
    pluginSection.busy = null;
  }
}

/** A press on a card or a row: somewhere to go, or something to ask the plugin. */
export function follow(target: { route?: Route; action?: ActionRef }, key: string): void {
  const at = pluginSection.open;
  if (!at) return;
  noteGesture(at.plugin);
  if (target.route) goTo(target.route);
  else if (target.action) void act(target.action, key);
}

/** The rest of a grid or a list that says it has more: asked for, and added under what is shown. */
export async function growGrid(): Promise<void> {
  const at = pluginSection.open;
  const page = pluginSection.page;
  const grid = page?.view;
  if (!at || !page || page.growing || (grid?.kind !== 'grid' && grid?.kind !== 'list') || !grid.more) return;
  page.growing = true;
  try {
    const session = await ensureSession(at.plugin);
    const raw = await session.request('view', { route: grid.more, section: at.section });
    const plugin = pluginById(at.plugin);
    const next = plugin ? cleanView(accessOf(plugin), raw) : null;
    if (pluginSection.page !== page || page.view !== grid) return;
    // The next part is of the same kind as what it continues, or there is none.
    if (grid.kind === 'grid' && next?.kind === 'grid') grid.items = [...grid.items, ...next.items].slice(0, MAX_GRID);
    else if (grid.kind === 'list' && next?.kind === 'list') grid.items = [...grid.items, ...next.items].slice(0, MAX_GRID);
    else {
      grid.more = null;
      return;
    }
    grid.more = grid.items.length < MAX_GRID ? next.more : null;
  } catch (e) {
    console.warn(`[plugins] ${at.plugin}: the list did not grow: ${words(e)}`);
  } finally {
    page.growing = false;
  }
}

/** Whether `plugin` is the one whose section is on screen: only then may it drive the section. */
const shown = (plugin: string): boolean => pluginSection.open?.plugin === plugin;


/**
 * The section's standing rules, and its part of the plugin API. A plugin whose section is not on
 * screen moves nothing.
 */
export function initPluginSection(): void {
  // A plugin switched off or removed while its section is up: the section goes with it.
  $effect(() => {
    const at = pluginSection.open;
    if (at && !plugins.active.some((p) => p.id === at.plugin)) closePluginSection();
  });
  // The interface's language changed: the page is asked for again, in the plugin's words for it
  // (the plugin was told first, `runtime.svelte.ts`).
  onLocale(() => refreshPage());
  registerMethod('ui.refresh', (plugin) => {
    if (shown(plugin.id)) refreshPage();
    return null;
  });
  registerMethod('ui.navigate', (plugin, args) => {
    const route = argsOf(args).route;
    if (shown(plugin.id) && typeof route === 'string' && route && route.length <= 512) goTo(route);
    return null;
  });
  registerMethod('ui.back', (plugin) => {
    if (shown(plugin.id)) goBack();
    return null;
  });
  // The player's own catalog, raised at a title the plugin names: for a plugin that knows what
  // there is to watch and not where from. The name is looked up as the viewer's own words in the
  // catalog are, so it is the viewer's press that sends it, from the plugin's page on screen, and
  // the catalog's switch that decides whether it is sent at all. The plugin hears whether the
  // catalog came up, and nothing of what was found or chosen there. The call is answered once the
  // catalog is up (or after `LOOKUP_WAIT_MS`), so the press shows as pending until then.
  registerMethod('catalog.open', async (plugin, args) => {
    const named = readNamedTitle(args);
    if (!shown(plugin.id) || Date.now() - lastGesture(plugin.id) > GESTURE_MS) {
      throw new Error('the catalog is opened by the viewer’s press on the plugin’s page, not by the plugin itself');
    }
    if (!catalog.enabled) {
      showOsd(t('plugin.catalog_off'));
      return false;
    }
    // A release chosen there plays over the start screen: the section does not stand over it. A
    // section left while the title was looked up is not answered with a catalog.
    const opened = openNamedTitle(named, { played: closePluginSection, still: () => shown(plugin.id) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([opened, new Promise((done) => (timer = setTimeout(done, LOOKUP_WAIT_MS)))]).finally(() => clearTimeout(timer));
    return true;
  });
  registerMethod('ui.toast', (plugin, args) => {
    const text = argsOf(args).text;
    if (shown(plugin.id) && typeof text === 'string' && text) showOsd(text.replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, 200));
    return null;
  });
}
