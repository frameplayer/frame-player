/**
 * The films plugins opened, by the address mpv was handed: how the rest of the player tells that
 * what is playing is a plugin's.
 *
 * It matters in three ways. **Its address is never remembered.** The history's own question
 * (`isPrivatePath`) answers yes for the address, so nothing keyed by it or derived from it is
 * written: no title cache, track choice, folder scope or update snapshot, no room is told what it
 * is and a television is given no name for it. The address is a server of the viewer's own, often
 * with a key in it. What "continue watching" and "recently watched" keep of such a film is filed
 * under its **reference** instead (`pluginRef`: the plugin's id and the plugin's own key for the
 * film), with its title, its place and a frame, and a card made from it is opened by asking the
 * plugin to play that key again (`openPluginRef`), which gets a fresh address. **It is opened with
 * what the plugin gave**: the headers, the title and the place to start are mpv's options for that
 * one file (`optionsFor`). And **only its own plugin hears what it does** (`playback.svelte.ts`).
 *
 * A film stays its plugin's for the whole run, whatever becomes of the plugin: one switched off
 * mid-film must not turn the film into a link the history starts to record.
 *
 * A leaf: it imports nothing, so the history and the player's session can both ask it.
 */

export interface PluginSource {
  /** The plugin that opened it. */
  plugin: string;
  /** The plugin's own name for the film: what it is told back with every event. */
  key: string;
  url: string;
  title: string;
  /** Which opening this is, counted across the run: an event names it, so a late one is not taken for the next film's. */
  session: number;
  /** mpv's options for this one file, in `loadfile`'s form (`mpv-options.ts`). */
  options: string;
}

/** As many openings as are kept: the queue's entries may be played again. */
const KEPT = 64;
const sources = new Map<string, PluginSource>();

export function addPluginSource(source: PluginSource): void {
  sources.delete(source.url);
  sources.set(source.url, source);
  while (sources.size > KEPT) sources.delete(sources.keys().next().value as string);
}

export function pluginSourceOf(path: string | null | undefined): PluginSource | null {
  return (path && sources.get(path)) || null;
}

export function isPluginSource(path: string | null | undefined): boolean {
  return pluginSourceOf(path) !== null;
}

/** mpv's options for a file a plugin opened; null for any other file. */
export function optionsFor(path: string): string | null {
  return sources.get(path)?.options ?? null;
}

// ---- A film's reference: what is kept of it in place of its address ----

const REF = 'plugin://';

/** `plugin://<plugin id>/<key>`: which film of which plugin, and nothing about where it is. */
export function pluginRef(plugin: string, key: string): string {
  return `${REF}${plugin}/${encodeURIComponent(key)}`;
}

export function isPluginRef(text: string | null | undefined): boolean {
  return !!text && text.startsWith(REF);
}

export function parsePluginRef(ref: string): { plugin: string; key: string } | null {
  if (!isPluginRef(ref)) return null;
  const rest = ref.slice(REF.length);
  const cut = rest.indexOf('/');
  if (cut <= 0 || cut === rest.length - 1) return null;
  try {
    return { plugin: rest.slice(0, cut), key: decodeURIComponent(rest.slice(cut + 1)) };
  } catch {
    return null;
  }
}

/** The reference of the film at this address, when a plugin opened it; else null. */
export function refOf(path: string | null | undefined): string | null {
  const source = pluginSourceOf(path);
  return source ? pluginRef(source.plugin, source.key) : null;
}

/** Whether every reference with this prefix is one plugin's: for forgetting a removed plugin's films. */
export function refPrefixOf(plugin: string): string {
  return `${REF}${plugin}/`;
}

let opener: ((ref: string) => Promise<void>) | null = null;

/** Who plays a reference again: `playback.svelte.ts`, which this leaf cannot import. */
export function setPluginOpener(open: (ref: string) => Promise<void>): void {
  opener = open;
}

/** Plays the film a card's reference names, by asking its plugin. */
export function openPluginRef(ref: string): Promise<void> {
  return opener ? opener(ref) : Promise.resolve();
}

// ---- Which plugins are on: asked by the history, which cannot import the list itself ----

let on = new Set<string>();
let told: () => void = () => {};
const known = new Promise<void>((resolve) => {
  told = resolve;
});

/** The plugins whose code may run now (`runtime.svelte.ts` says so whenever its list changes). */
export function setActivePlugins(ids: readonly string[]): void {
  on = new Set(ids);
  told();
}

/** Whether this plugin is on: the cards of one that is not are not shown. */
export function pluginIsOn(id: string): boolean {
  return on.has(id);
}

/**
 * Resolves once the plugins have been listed for the first time, and after `ms` whatever happened:
 * the start screen waits this long for the answer rather than showing a plugin's cards and taking
 * them away, or the other way round.
 */
export function pluginsKnown(ms: number): Promise<void> {
  return Promise.race([known, new Promise<void>((resolve) => setTimeout(resolve, ms))]);
}
