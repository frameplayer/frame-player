/**
 * The plugins the viewer has, and the running of them: the page's state over `manager.ts`.
 *
 * The list is the host's; this module mirrors it, reads every manifest again (`manifest.ts`), asks the viewer
 * before anything new is agreed to, and gives each isolate exactly what `grants.ts` says. The parts that
 * carry out a plugin's calls (the film, the section) hand their functions over with `setCall`, so this module
 * imports neither.
 *
 * **Asked again at every call**: whether the plugin may run, and whether its manifest declares the call.
 * Plugins run in the player's first window alone: an additional window is a process of its own, and two of
 * them would write one partition.
 */
import { getVersion, openUrl } from '$host/app';
import { open as openDialog } from '$host/dialogs';
import { isGuestWindow } from '$host/new-window';

import { loadRecent, purgePluginHistory } from '$lib/history.svelte';
import { locale, onLocale, t } from '$lib/i18n.svelte';
import { opening } from '$lib/open.svelte';
import { showOsd } from '$lib/osd.svelte';
import type { Attempt } from '$lib/latest';
import { player, watchOpens } from '$lib/player.svelte';
import { backToStart } from '$lib/start-screen.svelte';
import type { PluginLink } from '$lib/sync/link.svelte';

import { cardOfIndex, type PluginCard } from './card';
import { failureOf, sayFailure, sayPluginError } from './failure';
import { cleanLine, MAX_EPISODES } from './film';
import { accessOf, grantsOf, may, originPattern, type Choice, type PlayerCall } from './grants';
import { logLine } from './log';
import { PluginManager, type State } from './manager';
import { PLUGIN_API, readManifest } from './manifest';
import { originOf, scriptFetches } from './origin';
import { consentChange, sameFile } from './permissions';
import { seam, type FetchedPackage, type HostFunctions, type NetworkEvent, type PluginHost } from './seam';
import type { Launch, Session } from './session';
import { noteGone, parsePluginRef, pluginsCameLate, refOf, setActivePlugins } from './sources';
import { PERMISSIONS, type Level, type Locales, type Manifest, type Permission, type PluginInspection, type PluginRecord } from './types';
import { LIMITS } from './ui/schema';
import { stringsOf } from './words';

/**
 * Where a package being installed was downloaded from, for the sheet's badge: `catalog` only when the host
 * found its files in the signed index, never on a link's word.
 */
export interface Downloaded {
  catalog: boolean;
  url: string;
  /** The catalog's category and picture, from the card of the first question; only when `catalog`. */
  from?: Pick<PluginCard, 'category' | 'avatar'>;
}

/** A question to the viewer that an installation, a switch or a plugin's request waits on. */
export type PluginAsk =
  | { kind: 'install'; inspection: PluginInspection; downloaded?: Downloaded }
  /** Files the viewer has not agreed to: put there by hand, changed, or a developer's. */
  | { kind: 'enable'; plugin: PluginRecord }
  /** `addresses`: for a name, the addresses of the viewer's network it leads to, in digits; they are agreed to with it. */
  | { kind: 'origin'; plugin: PluginRecord; origin: string; addresses: string[] }
  /** A granted server's certificate the system does not trust; `changed` when another one was accepted before. */
  | { kind: 'certificate'; plugin: PluginRecord; origin: string; fingerprint: string; changed: boolean }
  /** A link asks to install a plugin: nothing is downloaded until the viewer says yes. */
  | { kind: 'link'; link: PluginLink; card: PluginCard | null }
  /** `fp-plugin dev` offers a folder in developer mode: nothing of it runs until the viewer says yes. */
  | { kind: 'dev'; id: string; path: string }
  /** What became of a link the viewer said yes to, when it did not end in the sheet. One button. */
  | { kind: 'notice'; message: string };

class Plugins {
  list = $state<PluginRecord[]>([]);
  /** The list was read at least once. */
  loaded = $state(false);
  /** This build and this window can run plugins. */
  available = $state(false);
  /** Each plugin that runs, or ended by itself. */
  states = $state<Record<string, State>>({});
  ask = $state<PluginAsk | null>(null);
  busy = $state(false);
  /** An automatic update is being put in place, with nothing on screen: a link waits for it, not refused. */
  updating = $state(false);
  /** From the system's picker to the end of what was picked: a link or a package file from the system waits,
   *  or its question would take the slot of the picked file's sheet, which would end as declined with nothing
   *  said. */
  picking = $state(false);
  /** What the last installation, switch or removal failed with. */
  error = $state('');
  /** Why the host's list cannot be read (a later version's state): then nothing of any plugin runs. */
  unreadable = $state('');

  active = $derived(this.list.filter(mayRun));
}

export const plugins = new Plugins();

export const mayRun = (record: PluginRecord): boolean => record.on && record.approved && !record.problem;

/** Why a plugin that should run does not: how it ended, unless it is being started again. */
export function endOfRun(record: PluginRecord) {
  const state = plugins.states[record.manifest.id];
  return mayRun(record) && state?.phase === 'failed' && !state.again ? state.end : null;
}

export function pluginById(id: string): PluginRecord | undefined {
  return plugins.list.find((p) => p.manifest.id === id);
}

// ---- Reading what the host says ----

const asLocales = (v: unknown): Locales => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Locales) : {});

function readRecord(raw: unknown): PluginRecord {
  const r = raw as Partial<PluginRecord> | null;
  let manifest: Manifest;
  let problem = typeof r?.problem === 'string' ? cleanLine(r.problem, 300) : '';
  try {
    manifest = readManifest(r?.manifest, r?.dev === true);
  } catch (e) {
    // Listed all the same, so that the viewer can see it and remove it.
    const id = r?.manifest?.id;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,62}[a-z0-9]$/.test(id)) throw e;
    manifest = { id, name: id, version: '', api: PLUGIN_API, hosts: [], permissions: [] };
    problem ||= e instanceof Error ? e.message : String(e);
  }
  const refused = Array.isArray(r?.refused) ? PERMISSIONS.filter((p) => r.refused?.includes(p)) : [];
  return {
    manifest,
    locales: asLocales(r?.locales),
    hash: typeof r?.hash === 'string' ? r.hash : '',
    approved: r?.approved === true,
    on: r?.on === true,
    level: r?.level === 'process' ? 'process' : 'vm',
    origins: Array.isArray(r?.origins) ? r.origins.filter((o): o is string => typeof o === 'string' && originPattern(o) !== null) : [],
    ...readByOrigin(r?.addresses, (o) => originPattern(o) !== null, 'addresses'),
    ...readByOrigin(r?.pins, (f) => /^[0-9a-f]{64}$/.test(f), 'pins'),
    ...(refused.length ? { refused } : {}),
    ...(problem ? { problem } : {}),
    ...(typeof r?.from === 'string' && r.from ? { from: r.from } : {}),
    ...(r?.catalog === true ? { catalog: true } : {}),
    ...(r?.dev === true ? { dev: true } : {}),
  };
}

/** A map of origin to strings, as the host keeps the addresses of a name and the accepted certificates. */
function readByOrigin<K extends 'addresses' | 'pins'>(raw: unknown, good: (value: string) => boolean, key: K): Partial<Record<K, Record<string, string[]>>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [origin, values] of Object.entries(raw as Record<string, unknown>)) {
    const kept = Array.isArray(values) ? values.filter((v): v is string => typeof v === 'string' && good(v)) : [];
    if (originPattern(origin) !== null && kept.length) out[origin] = kept;
  }
  return Object.keys(out).length ? ({ [key]: out } as Partial<Record<K, Record<string, string[]>>>) : {};
}

function readInspection(raw: unknown): PluginInspection {
  const r = raw as Partial<PluginInspection> | null;
  const manifest: Manifest = readManifest(r?.manifest);
  return {
    manifest,
    locales: asLocales(r?.locales),
    hash: typeof r?.hash === 'string' ? r.hash : '',
    ...(typeof r?.from === 'string' && r.from ? { from: r.from } : {}),
    // The host's record from the same reading as `incumbent`, which the installation is held to: the sheet
    // shows exactly what a yes carries over. Where the host sent none, the list's own copy, never the
    // package's word.
    installed: r && 'installed' in r ? (r.installed ?? null) : (pluginById(manifest.id) ?? null),
    ...(typeof r?.incumbent === 'string' ? { incumbent: r.incumbent } : {}),
  };
}

let toldOn: string | null = null;

/** The history shows a plugin's films only while it is on, and is told when that changes. */
function tellActive(): void {
  const ids = plugins.list.filter(mayRun).map((p) => p.manifest.id);
  setActivePlugins(ids);
  const now = ids.join('\n');
  const first = toldOn === null;
  if (now === toldOn) return;
  toldOn = now;
  // The start screen's first read waits for the first answer, unless it took too long.
  if (!first || pluginsCameLate()) void loadRecent();
}

/** Moves on at every change of the list made here and at the end of every one the host wrote down: an older list is stale. */
let changes = 0;
/** The host's list was read in this run: otherwise no plugin can be said to be gone. */
let everRead = false;
const writing = new Set<Promise<unknown>>();

function put(record: PluginRecord): void {
  changes++;
  const id = record.manifest.id;
  const rest = plugins.list.filter((p) => p.manifest.id !== id);
  plugins.list = [...rest, record].sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  tellActive();
}

/** The plugins being removed, kept over a restart until what the player kept of their films is gone too. */
const LEAVING_KEY = 'frameplayer.pluginsLeaving';

function leaving(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(LEAVING_KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Whether it was written down. */
function setLeaving(ids: string[]): boolean {
  try {
    if (ids.length) localStorage.setItem(LEAVING_KEY, JSON.stringify(ids));
    else localStorage.removeItem(LEAVING_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ends a removal cut short, in this run or the last one: the host has let go of the plugin, the history had
 * not. One still listed was not removed. False while something is still kept: it is tried again.
 */
function finishRemovals(): boolean {
  const left = leaving().filter((id) => !pluginById(id) && !purgePluginHistory(id));
  setLeaving(left);
  return !left.length;
}

/**
 * Reads the list again, and ends whatever runs that may no longer, or is not what it was. When the list
 * cannot be read, the last one stands and what runs goes on.
 */
export async function refreshPlugins(): Promise<void> {
  if (!plugins.available || !seam.host) {
    tellActive();
    plugins.loaded = true;
    return;
  }
  try {
    let raws: unknown[];
    let asked: number;
    do {
      // A list asked for while the host writes a change down may be of before it.
      while (writing.size) await Promise.allSettled([...writing]);
      asked = changes;
      raws = await seam.host.list();
    } while (asked !== changes || writing.size);
    changes++;
    everRead = true;
    const read: PluginRecord[] = [];
    for (const raw of raws) {
      try {
        read.push(readRecord(raw));
      } catch (e) {
        console.warn(`[plugins] one is not listed: ${cleanLine(e instanceof Error ? e.message : String(e), 200)}`);
      }
    }
    plugins.list = read.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
    plugins.unreadable = '';
  } catch (e) {
    console.warn(`[plugins] list: ${String(e)}`);
    plugins.unreadable = explain(e);
    plugins.loaded = true;
    tellActive();
    return;
  }
  plugins.loaded = true;
  // Not while this run is removing one itself.
  if (!plugins.busy) finishRemovals();
  tellActive();
  for (const id of manager.ids()) {
    const record = pluginById(id);
    if (!record || !mayRun(record) || (running.has(id) && running.get(id) !== record.hash)) void stopPlugin(id);
  }
}

// ---- Questions ----

/** `on`: a new plugin is to be switched on once it is installed. */
interface Consent {
  choice: Choice;
  on: boolean;
}

let answerAsk: ((consent: Consent | null) => void) | null = null;

/** Puts a question and waits for the answer: null for "no". One already up answers the new one "no". */
function askConsent(ask: PluginAsk): Promise<Consent | null> {
  if (plugins.ask) return Promise.resolve(null);
  plugins.ask = ask;
  return new Promise((resolve) => (answerAsk = resolve));
}

const askViewer = async (ask: PluginAsk): Promise<boolean> => (await askConsent(ask)) !== null;

let installing = 0;

/**
 * Holds the questions a plugin's own work puts (a certificate, an address) while an installation is under
 * way: one would take the slot the installation's sheet needs, which would end as a silent no. A held
 * certificate question is put at the plugin's next press; an address is refused for now. Returns the release,
 * which counts once.
 */
export function holdQuestions(): () => void {
  installing += 1;
  let held = true;
  return () => {
    if (held) installing -= 1;
    held = false;
  };
}

/** The first of a link's two questions, before anything is fetched. */
export const askAboutLink = (link: PluginLink, card: PluginCard | null = null): Promise<boolean> => askViewer({ kind: 'link', link, card });

/** What the signed catalog index says of `id`. Throws what the host said. */
export async function catalogCardOf(id: string): Promise<PluginCard> {
  const host = seam.host;
  if (!host) throw new Error('plugins are not available');
  let answer: unknown;
  try {
    answer = await host.catalogCard(id);
  } catch (e) {
    throw new Error(sayPluginError(e instanceof Error ? e.message : String(e)));
  }
  const card = cardOfIndex(answer, locale());
  if (!card || card.id !== id) throw new Error(sayFailure({ kind: 'notListed', id }));
  return card;
}

export const askAboutDevFolder = (id: string, path: string): Promise<boolean> => askViewer({ kind: 'dev', id, path });

export const tellAboutLink = (message: string): Promise<boolean> => askViewer({ kind: 'notice', message });

/** The viewer's answer (Escape is "no"), with the switches of the sheet; `on`: "Install and switch on". */
export function answerPluginAsk(yes: boolean, choice: Choice = {}, on = false): void {
  const answer = answerAsk;
  answerAsk = null;
  plugins.ask = null;
  answer?.(yes ? { choice, on } : null);
}

/** When the viewer last pressed something of a plugin's. Kept over its restarts. */
const gestures = new Map<string, { at: number; opens: Attempt }>();
export const GESTURE_MS = 60_000;

export function noteGesture(id: string): void {
  gestures.set(id, { at: Date.now(), opens: watchOpens() });
  if (certificates.has(id)) void askCertificate(id);
}

export const forgetGestures = (): void => gestures.clear();

export function pressedLately(id: string): boolean {
  const press = gestures.get(id);
  return !!press && Date.now() - press.at <= GESTURE_MS;
}

/** Whether a film may still be opened for that press: not once something else was opened after it, loaded yet or not. */
export const pressStands = (id: string): boolean => pressedLately(id) && !gestures.get(id)?.opens.stale;

/** What was opened just now was this plugin's own: its press stands. */
export function keepPress(id: string): void {
  const press = gestures.get(id);
  if (press) press.opens = watchOpens();
}

// ---- Installing, switching, removing ----

/** A host's failure in the viewer's words (`failure.ts`); anything else as it came. */
const explain = (e: unknown): string => cleanLine(sayPluginError(e instanceof Error ? e.message : String(e)), 300);

async function guarded(work: () => Promise<void>): Promise<void> {
  plugins.error = '';
  plugins.busy = true;
  try {
    await work();
  } catch (e) {
    plugins.error = explain(e) || 'failed';
  } finally {
    plugins.busy = false;
  }
}

function written(work: Promise<unknown> | undefined): void {
  if (work && writing.delete(work)) changes++;
}

/** The host's answer to a change the page has made already; on a failure the page shows what the host has. */
async function settled<T>(work: Promise<T> | undefined): Promise<T | undefined> {
  if (work) writing.add(work);
  try {
    return await work;
  } catch (e) {
    written(work);
    await refreshPlugins();
    throw e;
  } finally {
    written(work);
  }
}

const runs = (id: string): boolean => manager.ids().includes(id);

/** What is on screen of it is drawn again; nothing else starts it. */
async function resume(id: string): Promise<void> {
  if (manager.held(id)) await manager.ensure(id).catch(() => {});
}

interface Offered {
  inspection: PluginInspection;
  downloaded?: Downloaded;
  /** By the hash shown, with the sheet's switches (`choice`) saved in the same change as the approval. */
  install(hash: string, choice: Choice, on: boolean): Promise<unknown>;
  drop?(): Promise<void>;
}

/** The package looked at, the viewer asked, then installed. One that was on stays on, with its new files. */
export function installPlugin(path: string): Promise<Installed> {
  return installOffered(async (host) => {
    const inspection = readInspection(await host.inspect(path));
    // `incumbent`: another player on the same data folder may have changed the record since the sheet was
    // shown.
    return { inspection, install: (hash, choice, on) => host.install(path, hash, choice, inspection.incumbent ?? '', on) };
  });
}

export type Installed = 'installed' | 'declined' | 'failed';

/**
 * `relisted`: the signed index lists another release than the card the viewer pressed on. Nothing was
 * downloaded, and the link's question is asked again with the new card.
 */
export type LinkInstalled = Installed | 'relisted';

/** Whether the index's `sha256:<hex>` names the files whose hash the host read (bare hex). */
const releaseIs = (listed: string, files: string): boolean => listed.trim().toLowerCase() === `sha256:${files.toLowerCase()}`;

/**
 * What a plugin link asks for, after the viewer's yes: the host downloads the package and checks it is the
 * one the link, the signed index or GitHub names; then the same sheet and installation as for a file. On
 * `failed`, `plugins.error` says what went wrong, whether or not the sheet was shown.
 */
export async function installFromLink(link: PluginLink, card: PluginCard | null = null): Promise<LinkInstalled> {
  let relisted = false;
  const ended = await installOffered(async (host) => {
    // The host has one download at a time: the viewer's waits for an automatic update's.
    await quiet;
    let fetched: FetchedPackage;
    if (link.kind === 'catalog') {
      // The press was on the card's release; without one there is nothing it agreed to download.
      const release = card?.id === link.id ? card.release : null;
      if (!release) throw new Error(sayFailure({ kind: 'catalogChanged', id: link.id }));
      try {
        fetched = await host.fetchCatalog(link.id, release);
      } catch (e) {
        relisted = failureOf(e instanceof Error ? e.message : String(e))?.kind === 'catalogChanged';
        throw e;
      }
    } else if (link.kind === 'github') fetched = await host.fetchGithub(link.repository);
    else fetched = await host.fetchLink(link.url, link.hash);
    let inspection: PluginInspection;
    try {
      inspection = readInspection(fetched.inspection);
    } catch (e) {
      await host.forgetFetched(fetched.ticket).catch(() => {});
      throw e;
    }
    return {
      inspection,
      downloaded: {
        catalog: fetched.catalog === true,
        url: fetched.url,
        // The index's picture and category belong only to the very files its card showed.
        ...(card?.release && fetched.catalog === true && card.id === inspection.manifest.id && releaseIs(card.release.hash, inspection.hash)
          ? { from: { category: card.category, avatar: card.avatar } }
          : {}),
      },
      install: (hash, choice, on) => host.installFetched(fetched.ticket, hash, choice, on),
      drop: () => host.forgetFetched(fetched.ticket),
    };
  });
  return relisted && ended === 'failed' ? 'relisted' : ended;
}

/** `asks`: it needs the viewer's answer; `later`: not now. */
export type QuietUpdate = 'installed' | 'asks' | 'later';

/** Never rejects. */
let quiet: Promise<unknown> | null = null;

/**
 * Installs the catalog's release over a plugin installed from the catalog, with no question, when it asks for
 * nothing the viewer has not agreed to (`consentChange`). Never while its page is open or its film plays, nor
 * over any question or installation. The host holds it to the signed index, to the release named here and to
 * the record compared against. `still`: whether the viewer's switch and the connection allow it yet, asked
 * again after the download. Throws what the download or the host failed with.
 */
export function updateQuietly(id: string, release: { package: string; hash: string }, still: () => boolean = () => true): Promise<QuietUpdate> {
  if (quiet) return Promise.resolve('later');
  const work = quietUpdate(id, release, still);
  quiet = work.catch(() => {}).finally(() => (quiet = null));
  return work;
}

async function quietUpdate(id: string, release: { package: string; hash: string }, still: () => boolean): Promise<QuietUpdate> {
  const host = seam.host;
  // Any film on its way counts: a plugin asked for one from a card holds nothing until mpv has it.
  const undisturbed = () => still() && !opening.busy && !plugins.ask && !plugins.busy && !plugins.picking && !installing && !manager.held(id) && !playsFilmOf(id);
  if (!host || !undisturbed()) return 'later';
  const fetched = await host.fetchCatalog(id, release);
  let handed = false;
  try {
    const inspection = readInspection(fetched.inspection);
    const was = inspection.installed;
    if (!fetched.catalog || inspection.manifest.id !== id || !was?.catalog || !was.approved || was.problem) return 'asks';
    if (consentChange(was.manifest, inspection.manifest, was.refused).added.length) return 'asks';
    // From another place than before, which the sheet warns of.
    if (was.from && !sameFile([was.from, was.manifest.version], [fetched.url, inspection.manifest.version])) return 'asks';
    if (!undisturbed()) return 'later';
    plugins.busy = true;
    plugins.updating = true;
    try {
      await stopPlugin(id);
      if (manager.stuck(id)) return 'later';
      handed = true;
      put(readRecord(await settled(host.installFetched(fetched.ticket, inspection.hash, {}, false))));
      // What started while it was replaced may be of the old files.
      if (runs(id) && running.get(id) !== inspection.hash) await again(id);
      logLine(id, 'info', `updated ${was.manifest.version} -> ${inspection.manifest.version}`);
      return 'installed';
    } finally {
      plugins.busy = false;
      plugins.updating = false;
      const now = pluginById(id);
      if (now && mayRun(now)) void resume(id);
    }
  } finally {
    if (!handed) await host.forgetFetched(fetched.ticket).catch(() => {});
  }
}

async function installOffered(offer: (host: PluginHost) => Promise<Offered>): Promise<Installed> {
  let ended: Installed = 'failed';
  const release = holdQuestions();
  await guarded(async () => {
    const host = seam.host;
    if (!host) return;
    await clearedOfRemoved();
    // Read against an empty list, an update would be asked about as a new plugin (a file opened as the player
    // starts). `loaded` says only that a read was tried.
    if (!everRead) await refreshPlugins();
    if (!everRead && plugins.unreadable) throw new Error(plugins.unreadable);
    const offered = await offer(host);
    // A download is the host's to delete unless it was handed to the installation, which takes it whatever
    // comes of it.
    let handed = false;
    try {
      const { inspection, downloaded } = offered;
      const consent = await askConsent({ kind: 'install', inspection, ...(downloaded ? { downloaded } : {}) });
      if (!consent) {
        ended = 'declined';
        return;
      }
      const { choice, on } = consent;
      const id = inspection.manifest.id;
      // From the host's reading the installation is held to (`incumbent`), never the list's copy, which
      // another player may have changed since. A new plugin stays off unless the answer was to switch it on
      // too.
      const was = inspection.installed;
      const held = manager.held(id);
      // The old code is gone before its files change.
      await stopPlugin(id);
      // The wait ends even when the old code does not: one still running keeps its files as they are.
      if (manager.stuck(id)) throw new Error(t('plugin.end_stuck'));
      try {
        // By the hash the viewer was shown: a file exchanged in between is another package.
        handed = true;
        // The sheet's switches are saved in the same change as the approval: the new files never hold what
        // the sheet withheld.
        let installed = readRecord(await settled(offered.install(inspection.hash, choice, on && !was)));
        // The host keeps the switch, but for a file in the place of a developer's folder that was on, which
        // the sheet said it replaces. Nothing else is a yes to switching anything on.
        if (was?.on && was.dev && !downloaded && !installed.on) {
          try {
            installed = readRecord(await settled(host.setEnabled(id, true, inspection.hash, {})));
          } catch {
            // The installation stands, off; the switch's own failure ("nothing was changed") would say
            // otherwise.
            ended = 'installed';
            throw new Error(t('plugin.installed_left_off', { id }));
          }
        }
        put(installed);
        ended = 'installed';
      } finally {
        const now = pluginById(id);
        if (held && now && mayRun(now)) void resume(id);
      }
    } finally {
      if (!handed) await offered.drop?.().catch(() => {});
    }
  }).finally(release);
  return ended;
}

/** Nothing comes in under an id whose last plugin has left cards and places behind: they would become its own. */
async function clearedOfRemoved(): Promise<void> {
  if (!leaving().length) return;
  if (!everRead) await refreshPlugins();
  if (!everRead || !finishRemovals()) throw new Error(t('plugin.history_kept'));
}

export function installPluginFromFile(): Promise<void> {
  return fromPicker({ filters: [{ name: 'Frame Player', extensions: ['fpplugin'] }] }, installPlugin);
}

/** The folder itself is read again at each start of the plugin. */
export function loadDevFolder(): Promise<void> {
  return fromPicker({ directory: true }, loadDevPlugin);
}

/**
 * The system's picker, then what is done with what was picked. `plugins.picking` is held until the picked
 * file's sheet ends, or a link let through in between would take the sheet's place.
 */
async function fromPicker(options: Parameters<typeof openDialog>[0], then: (path: string) => Promise<unknown>): Promise<void> {
  plugins.picking = true;
  try {
    const path = await openDialog(options).catch(() => null);
    if (typeof path === 'string' && path) await then(path);
  } finally {
    plugins.picking = false;
  }
}

export function loadDevPlugin(path: string): Promise<void> {
  return loadDev(() => seam.host?.devFolder(path));
}

/**
 * Developer mode's way in (`dev-mode.svelte.ts`): a registration's folder, bound to its id. `reload` is a new
 * build with no question, which the host refuses unless the record runs it from that folder, on.
 */
export function loadDevLink(id: string, path: string, reload: boolean): Promise<void> {
  return loadDev(() => seam.host?.devLink(id, path, reload));
}

function loadDev(ask: () => Promise<unknown> | undefined): Promise<void> {
  return guarded(async () => {
    await clearedOfRemoved();
    const record = readRecord(await settled(ask()));
    const id = record.manifest.id;
    const held = manager.held(id);
    await stopPlugin(id);
    put(record);
    if (held && mayRun(record)) void resume(id);
  });
}

/** Files the viewer has not agreed to are asked about first. */
export function setPluginEnabled(record: PluginRecord, on: boolean): Promise<void> {
  const id = record.manifest.id;
  return guarded(async () => {
    let choice: Choice = {};
    if (on) {
      if (!record.approved) {
        const answer = await askConsent({ kind: 'enable', plugin: record });
        if (!answer) return;
        choice = answer.choice;
      }
    } else {
      // Off before anything is awaited: from this line nothing of it starts, and nothing of it is answered.
      put({ ...record, on: false });
      void stopPlugin(id);
      gestures.delete(id);
    }
    // In one change with the approval: a plugin is never approved, here or after a restart, with a permission
    // the sheet withheld. Off takes no choice.
    put(readRecord(await settled(seam.host?.setEnabled(id, on, record.hash, choice))));
  });
}

const playsFilmOf = (id: string): boolean =>
  [player.filePath, opening.busy ? opening.attempting : null].some((path) => parsePluginRef(refOf(path) ?? '')?.plugin === id);

/** Removes it with everything it kept, and what the player kept of its films. */
export function removePlugin(record: PluginRecord): Promise<void> {
  const id = record.manifest.id;
  return guarded(async () => {
    put({ ...record, on: false });
    gestures.delete(id);
    // Nothing more is written of its films, and the one that is on goes: it would be the next plugin's under
    // this id.
    noteGone(id);
    if (playsFilmOf(id)) await backToStart();
    // Its partition is deleted with it, which nothing may hold.
    await settled(
      (async () => {
        await stopPlugin(id);
        // Code that does not stop still runs on its partition: nothing is deleted under it.
        if (manager.stuck(id)) throw new Error(t('plugin.end_stuck'));
        // Without the mark, a run ended after the host let go would leave the history with nothing to say
        // whose it was.
        if (!setLeaving([...leaving(), id])) throw new Error(t('plugin.remove_unmarked'));
        // When the host cannot remove it, the mark stays for the next list to judge by.
        await seam.host?.remove(id);
        // Its row goes too: if the next list cannot be read, `finishRemovals` would take it as still listed
        // and drop the mark with the history still kept.
        plugins.list = plugins.list.filter((p) => p.manifest.id !== id);
      })(),
    );
    const clean = purgePluginHistory(id);
    if (clean) setLeaving(leaving().filter((other) => other !== id));
    await refreshPlugins();
    if (!clean) throw new Error(t('plugin.history_kept'));
  });
}

export function setPluginLevel(record: PluginRecord, level: Level): Promise<void> {
  const id = record.manifest.id;
  return guarded(async () => {
    // Before the host is asked: a start from here on reads it.
    const now = pluginById(id);
    if (now) put({ ...now, level });
    const was = runs(id);
    let saved = false;
    try {
      await settled(seam.host?.setLevel(id, level));
      saved = true;
    } finally {
      // Not written down: one that started meanwhile runs at the wrong level.
      if (saved ? was : runs(id)) await again(id);
    }
  });
}

/** Gives or takes back an optional permission. Grants are fixed for an isolate's life: it starts again. */
export function setPluginPermission(record: PluginRecord, permission: Permission, on: boolean): Promise<void> {
  const id = record.manifest.id;
  return guarded(async () => {
    // Taken back here at once, whatever the host answers.
    const refuse = (now: PluginRecord, off: boolean) => put({ ...now, refused: [...(now.refused ?? []).filter((p) => p !== permission), ...(off ? [permission] : [])] });
    if (!on) {
      refuse(pluginById(id) ?? record, true);
      return endedFor(id, () => seam.host?.setPermission(id, permission, false));
    }
    await settled(seam.host?.setPermission(id, permission, true));
    const now = pluginById(id);
    if (now) refuse(now, false);
    if (runs(id)) await again(id);
  });
}

/** Takes back an address. Grants are fixed for an isolate's life, so it is ended, not asked to stop. */
export function revokePluginOrigin(record: PluginRecord, origin: string): Promise<void> {
  const id = record.manifest.id;
  return guarded(async () => {
    // Before anything is awaited: a start while the host is asked is made without it.
    const now = pluginById(id) ?? record;
    // As the host does: the addresses the name led to go with it, and every certificate accepted for either,
    // but one that another granted name still leads to.
    const origins = now.origins.filter((o) => o !== origin);
    const addresses = Object.fromEntries(Object.entries(now.addresses ?? {}).filter(([o]) => o !== origin));
    const granted = new Set([...origins, ...Object.values(addresses).flat()]);
    const pins = Object.fromEntries(Object.entries(now.pins ?? {}).filter(([o]) => granted.has(o)));
    put({ ...now, origins, addresses, pins });
    await endedFor(id, () => seam.host?.revokeOrigin(id, origin));
  });
}

/** Ends what runs with a right it has no more, has the host write that down, and starts it again if it is on screen. */
async function endedFor(id: string, write: () => Promise<unknown> | undefined): Promise<void> {
  const was = runs(id);
  let written = false;
  try {
    // The wait for the isolate counts as writing too: a list read meanwhile is of before it.
    await settled(stopPlugin(id).then(write));
    written = true;
  } finally {
    // The host refused, and the list gave the grants back: an isolate started meanwhile has the reduced ones
    // and starts again, whether or not it ran before (`resume` would leave it as it is).
    if (!written && runs(id)) await again(id);
    else if (was) await resume(id);
  }
}

async function again(id: string): Promise<void> {
  if (manager.held(id)) await manager.restart(id).catch(() => {});
  else await stopPlugin(id);
}

export function canIsolate(): boolean {
  return seam.isolator?.supports('process').available ?? false;
}

// ---- What a plugin may call ----

export type Call = (plugin: PluginRecord, ...args: unknown[]) => unknown;

const calls = new Map<PlayerCall, Call>();

/** Hands over what carries a call out. Once, at start. */
export function setCall(name: PlayerCall, call: Call): void {
  calls.set(name, call);
}

function exposed(record: PluginRecord, names: readonly PlayerCall[]): HostFunctions {
  const id = record.manifest.id;
  const functions: HostFunctions = {};
  for (const name of names) {
    functions[name] = async (...args: unknown[]) => {
      const now = pluginById(id);
      if (!now || !mayRun(now) || now.hash !== record.hash) throw new Error('the plugin is off');
      const call = calls.get(name);
      if (!call) throw new Error(`${name} is not in this version of the player`);
      return call(now, ...args);
    };
  }
  return functions;
}

setCall('log', (plugin, level, text) => {
  logLine(plugin.manifest.id, level === 'warn' || level === 'error' ? level : 'info', text);
});

/** The address a plugin's next start is told it was granted, by plugin. */
const granted = new Map<string, string>();
/** What the last launch of each plugin was told of `granted`, for its ready to take off. */
const toldGranted = new Map<string, string>();

const isDigits = (hostname: string): boolean => hostname.startsWith('[') || /^[0-9.]+$/.test(hostname);

/**
 * A name that only a home's own network answers for: a bare one (the router, a search domain), `.local`
 * (multicast DNS). Granted only while it leads to an address of this network: what a provider's catch-all DNS
 * answers for it is not the viewer's server.
 */
function homeName(hostname: string): boolean {
  const host = hostname.replace(/\.$/, '');
  return !isDigits(host) && (!host.includes('.') || /\.(local|lan|home|internal|home\.arpa)$/.test(host)) && host !== 'localhost';
}

/** An address in digits of the viewer's network as an origin of `origin`'s scheme and port, as the host writes it. */
export function privateOrigin(origin: string, address: string): string {
  const url = new URL(origin);
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${url.protocol}//${address.includes(':') ? `[${address}]` : address}:${port}`;
}

/** The newest `MAX_ADDRESSES` of what a name was allowed before and now, as the host keeps them. */
const MAX_ADDRESSES = 4;
const joined = (before: readonly string[], now: readonly string[]): string[] => [...before.filter((a) => !now.includes(a)), ...now].slice(-MAX_ADDRESSES);

/** The addresses of the viewer's network a granted name leads to now and was not allowed to. */
async function newAddresses(record: PluginRecord, origin: string): Promise<string[]> {
  if (isDigits(new URL(origin).hostname)) return [];
  const found = (await seam.host?.privateAddresses(origin)) ?? [];
  const allowed = record.addresses?.[origin] ?? [];
  return found.filter((a) => !allowed.includes(privateOrigin(origin, a)));
}

setCall('requestOrigin', async (plugin, address) => {
  const origin = originOf(String(address ?? '').slice(0, 2000));
  if (!origin || originPattern(origin) === null) throw new Error('requestOrigin: not an http or https address');
  const hostname = new URL(origin).hostname;
  const newHome = homeName(hostname) && !plugin.origins.includes(origin);
  // Looked up only when it can be asked about now: the answer tells a plugin which machines the network has.
  if (newHome && (!pressedLately(plugin.manifest.id) || plugins.ask || installing > 0 || plugins.picking)) return false;
  // What a name leads to on this network is what the viewer agrees to. An isolate and the gate reach a
  // private address by a name only when that address is granted in digits beside it (grants.ts).
  let addresses: string[];
  try {
    addresses = isDigits(hostname) ? [] : ((await seam.host?.privateAddresses(origin)) ?? []);
  } catch {
    throw new Error(`requestOrigin: ${hostname} was not found${newHome ? ' on this network; give the server’s address in digits (192.168.…)' : ''}`);
  }
  if (newHome && !addresses.length) throw new Error(`requestOrigin: ${hostname} leads to no address of this network; give the server’s address in digits (192.168.…)`);
  const allowed = plugin.addresses?.[origin] ?? [];
  const fresh = addresses.filter((a) => !allowed.includes(privateOrigin(origin, a)));
  // What its own requests reach, not what the player loads: a media host is asked about like any other.
  if (scriptFetches(accessOf(plugin), origin) && !fresh.length) return true;
  const id = plugin.manifest.id;
  if (!pressedLately(id)) return false;
  // This question would take the slot an installation's sheet needs (`holdQuestions`). Nothing is granted,
  // and the plugin asks again at the viewer's next press.
  if (installing > 0 || plugins.picking) return false;
  if (!(await askViewer({ kind: 'origin', plugin, origin, addresses }))) return false;
  const origins = (await seam.host?.grantOrigin(id, origin, addresses)) ?? [];
  const now = pluginById(id);
  if (!now || !mayRun(now)) return false;
  if (!origins.includes(origin)) return false;
  // Merged into the record as it is now: another origin may have been taken back while the host wrote.
  const led = addresses.map((a) => privateOrigin(origin, a));
  const grantedOrigins = [...new Set([...now.origins, origin])];
  const grantedAddresses = led.length ? { ...now.addresses, [origin]: joined(now.addresses?.[origin] ?? [], led) } : now.addresses;
  // As the host does (`prune_pins`): an address the name no longer keeps takes its accepted certificate with
  // it.
  const still = new Set([...grantedOrigins, ...Object.values(grantedAddresses ?? {}).flat()]);
  const pins = now.pins && Object.fromEntries(Object.entries(now.pins).filter(([o]) => still.has(o)));
  put({
    ...now,
    origins: grantedOrigins,
    ...(grantedAddresses ? { addresses: grantedAddresses } : {}),
    ...(pins ? { pins } : {}),
  });
  // The grant is of the next isolate. This one ends here, this call with it, and the new one is told at its
  // start which address it was (`init.granted`).
  granted.set(id, origin);
  void manager.restart(id, false).catch(() => {});
  return true;
});

// ---- What the host refused of a plugin's connections ----

/** A certificate question of each plugin's, waiting for a press of the viewer's in it. */
const certificates = new Map<string, { origin: string; fingerprint: string }>();

/** A fingerprint as the system shows one: pairs of large hex digits parted by colons. */
export const spacedFingerprint = (hex: string): string => hex.toUpperCase().replace(/(..)(?!$)/g, '$1:');

/**
 * The host's word about a connection of the plugin's that it refused, which the plugin itself only sees fail.
 * Neither the name nor the address goes to the log, which the viewer may send with a report.
 */
function heardNetwork(id: string, event: NetworkEvent): void {
  if (event.kind === 'reports-dropped') {
    logLine(id, 'warn', `${event.count} more refused connections were not reported`);
    return;
  }
  if (event.kind === 'address-refused') {
    logLine(id, 'warn', 'a connection was refused: the name of a server led to an address of this network that was not allowed for it. Call requestOrigin again from a press: the viewer is asked about the new address');
    return;
  }
  const record = pluginById(id);
  const origin = originOf(event.origin);
  const fingerprint = event.fingerprint.replace(/:/g, '').toLowerCase();
  // A server the author named is held to the system's trust: the viewer may vouch only for their own.
  if (!record || !origin?.startsWith('https:') || !accessOf(record).origins.includes(origin) || !/^[0-9a-f]{64}$/.test(fingerprint)) {
    logLine(id, 'warn', 'a server’s certificate was refused: it is not one the system trusts');
    return;
  }
  if (record.pins?.[origin]?.includes(fingerprint)) return;
  certificates.set(id, { origin, fingerprint });
  logLine(id, 'warn', 'the certificate of a server the viewer gave is not one the system trusts: they are asked whether to accept it, at once or at their next press in the plugin');
  void askCertificate(id);
}

async function askCertificate(id: string): Promise<void> {
  const asked = certificates.get(id);
  if (!asked || !pressedLately(id) || plugins.ask || installing > 0 || plugins.picking) return;
  certificates.delete(id);
  const record = pluginById(id);
  if (!record || !mayRun(record)) return;
  // Heard again while the viewer was answering about the same certificate.
  if (record.pins?.[asked.origin]?.includes(asked.fingerprint) || !accessOf(record).origins.includes(asked.origin)) return;
  const changed = !!record.pins?.[asked.origin]?.length;
  if (!(await askViewer({ kind: 'certificate', plugin: record, ...asked, changed }))) return;
  try {
    await seam.host?.pinOrigin(id, asked.origin, asked.fingerprint);
  } catch (e) {
    // Asked again at the next press, unless the host has heard of another certificate meanwhile.
    logLine(id, 'error', `the accepted certificate was not saved: ${explain(e)}`);
    if (!certificates.has(id)) certificates.set(id, asked);
    return;
  }
  const now = pluginById(id);
  if (!now || !mayRun(now)) return;
  put({ ...now, pins: { ...now.pins, [asked.origin]: [asked.fingerprint] } });
  const queued = certificates.get(id);
  if (queued?.origin === asked.origin && queued.fingerprint === asked.fingerprint) certificates.delete(id);
  // Grants are fixed for an isolate's life: the next one has the pin.
  granted.set(id, asked.origin);
  void manager.restart(id, false).catch(() => {});
}

/** At each start: a granted name that leads elsewhere on the viewer's network now is said in the log, without the name. */
async function checkNames(record: PluginRecord): Promise<void> {
  for (const origin of record.origins) {
    const moved = await newAddresses(record, origin).catch(() => []);
    if (moved.length) logLine(record.manifest.id, 'warn', 'a granted server’s name leads to another address of this network now: requests to it fail until requestOrigin is called again from a press and the viewer agrees');
  }
}

// ---- Opening a page in the browser ----

/** For each plugin. */
const OPENS = 3;
const OPEN_WINDOW_MS = 60_000;
const opens = new Map<string, number[]>();

setCall('openExternal', async (plugin, address) => {
  const id = plugin.manifest.id;
  let url: URL;
  try {
    url = new URL(String(address ?? '').slice(0, 4000));
  } catch {
    throw new Error('app.openExternal: not an address');
  }
  // `http` only at an address the viewer allowed this plugin (`userHosts`): their own server.
  const record = pluginById(id);
  // `originOf`, as a grant is kept: `url.origin` leaves port 80 out.
  const origin = url.protocol === 'http:' ? originOf(url.href) : null;
  const own = !!origin && !!record && accessOf(record).origins.includes(origin);
  if ((url.protocol !== 'https:' && !own) || url.username || url.password) {
    throw new Error('app.openExternal: an https address, or an http one of a server the viewer allowed, without a user name');
  }
  if (!pressStands(id)) throw new Error('app.openExternal: a page is opened in answer to the viewer’s press, not by the plugin itself');
  const now = Date.now();
  const recent = (opens.get(id) ?? []).filter((at) => now - at < OPEN_WINDOW_MS);
  if (recent.length >= OPENS) throw new Error(`app.openExternal: no more than ${OPENS} pages a minute`);
  opens.set(id, [...recent, now]);
  // By its server alone: the rest of an address (a sign-in code, a token) is nobody's to read in a log. Said
  // only once the system took it; the quota is taken before.
  await openUrl(url.href);
  logLine(id, 'info', `opened a page of ${url.hostname} in the browser`);
  showOsd(t('plugin.opened_external', { host: url.hostname }));
});

// ---- Running ----

/** Where each plugin's pictures are asked for, from its last start. */
const pictures = new Map<string, string>();

/** The address an `<img>` gets for a picture of a plugin's: the host's, which fetches it and checks every hop. */
export function pictureAt(id: string, url: string): string | null {
  const base = pictures.get(id);
  return base ? base + encodeURIComponent(url) : null;
}

export async function logRefusals(id: string): Promise<void> {
  for (const line of (await Promise.resolve(seam.host?.refusals(id)).catch(() => [])) ?? []) logLine(id, 'warn', line);
}

/** The hash of the files each running isolate was made from. */
const running = new Map<string, string>();
/** The plugin's words in every language, from its last start; the record has the manifest's alone. */
const words = new Map<string, Locales>();
let appVersion = '';

async function launch(id: string, apart: boolean): Promise<Launch> {
  const host = seam.host;
  const before = pluginById(id);
  if (!host || !before) throw new Error('this build cannot run plugins');
  const source = await host.source(id);
  appVersion ||= await getVersion().catch(() => '');
  let record = pluginById(id);
  // A developer's folder changes under its record, its manifest with it.
  if (record?.dev && source.hash !== record.hash) {
    await refreshPlugins();
    record = pluginById(id);
  }
  if (!record) throw new Error('the plugin is off');
  if (source.hash !== record.hash) throw new Error('its files are not the ones that were agreed to');
  if (may(record, 'net') || record.manifest.mediaHosts?.length) pictures.set(id, await host.pictures(id));
  running.set(id, record.hash);
  const { player, ...grants } = grantsOf(apart ? { ...record, level: 'process' } : record);
  words.set(id, asLocales(source.locales));
  // Taken off only once an isolate it was given to is ready: a launch the manager throws away leaves it for
  // the start that does run.
  const origin = granted.get(id);
  if (origin) toldGranted.set(id, origin);
  else toldGranted.delete(id);
  void checkNames(record);
  return {
    options: { ...grants, expose: { player: exposed(record, player) } },
    code: source.code,
    init: {
      locale: locale(),
      strings: stringsOf(asLocales(source.locales), locale()),
      appVersion,
      api: PLUGIN_API,
      synced: may(record, 'storage.synced'),
      capabilities: PERMISSIONS.filter((p) => may(record, p)),
      origins: [...record.origins],
      // The kit sends a longer list only to a player that says it reads one (`ui/wire.ts`).
      jsonUnits: LIMITS.jsonUnits,
      // Without it the kit sends only the part of the season around the film.
      episodes: MAX_EPISODES,
      ...(origin ? { granted: origin } : {}),
    },
  };
}

type Ready = (id: string, session: Session) => void;
type Heard = (id: string, message: Record<string, unknown>) => void;
const readyHooks: Ready[] = [];
const messageHooks: Heard[] = [];

/** At every start, a restart too: what is shown of the plugin is drawn. */
export const onPluginReady = (hook: Ready): void => void readyHooks.push(hook);
/** A message of a plugin's, known only to be an object. */
export const onPluginMessage = (hook: Heard): void => void messageHooks.push(hook);

export const manager = new PluginManager({
  isolator: () => (plugins.available ? seam.isolator : null),
  mayRun: (id) => {
    const record = pluginById(id);
    return !!record && mayRun(record);
  },
  launch,
  message: (id, data) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    for (const hook of messageHooks) hook(id, data as Record<string, unknown>);
  },
  log: logLine,
  network: heardNetwork,
  changed: (id, state) => {
    if (state) plugins.states[id] = state;
    else delete plugins.states[id];
    if (!state || state.phase === 'failed') running.delete(id);
  },
  ready: (id, session) => {
    const told = toldGranted.get(id);
    toldGranted.delete(id);
    if (told !== undefined && granted.get(id) === told) granted.delete(id);
    for (const hook of readyHooks) hook(id, session);
  },
});

export function stopPlugin(id: string): Promise<void> {
  return manager.stop(id);
}

export function stopAllPlugins(): void {
  void manager.stopAll();
}

/** Reads the list, and tells the running ones of a change of language. Starts no plugin. */
let localeHeard = false;

export function initPlugins(): void {
  plugins.available = !isGuestWindow && !!seam.host && !!seam.isolator;
  void refreshPlugins();
  // A second listener would tell every plugin of a change twice.
  if (localeHeard) return;
  localeHeard = true;
  onLocale((next) => {
    for (const id of manager.ids()) {
      const session = manager.live(id);
      if (session) void session.ready.then(() => (session.can('fpLocale') ? session.call('fpLocale', [next, stringsOf(words.get(id) ?? {}, next)]) : undefined)).catch(() => {});
    }
  });
}
