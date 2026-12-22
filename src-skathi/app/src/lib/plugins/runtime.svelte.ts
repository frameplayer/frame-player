/**
 * The plugins the viewer has, and the running of them: the page's state over `manager.ts`.
 *
 * The list is the host's. This module mirrors it, reads every manifest again (`manifest.ts`), asks
 * the viewer before anything new is agreed to, and gives each isolate exactly what `grants.ts`
 * says. What a plugin may call in the player arrives here too: `setCall` is how the parts that
 * carry a call out (the film, the section) hand their function over, so this module imports neither.
 *
 * **Asked again at every call**: whether the plugin may run, and whether its manifest declares the
 * call. The isolate does not have what it was not given; this is the second lock.
 *
 * Plugins run in the player's first window alone. An additional window is a process of its own, and
 * two of them would write one partition; it shows no sections, and no cards of plugins' films.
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
 * Where a package being installed was downloaded from, for the sheet's badge: the catalog only when the
 * host found its files in the signed index (`catalog`), never on a link's word.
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
  /** An automatic update is being put in place, with nothing on screen about it: a link waits for it, not refused. */
  updating = $state(false);
  /** From the system's picker for "Install from a file…" or a developer's folder to the end of what was
   *  picked: a link or a package file from the system waits, or its question would take the slot the
   *  picked file's sheet needs, and the file would be taken for declined with nothing said. */
  picking = $state(false);
  /** What the last installation, switch or removal failed with. */
  error = $state('');
  /** Why the host's list cannot be read, when it cannot: then nothing of any plugin runs (a later version's state). */
  unreadable = $state('');

  /** The plugins whose code may run. */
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
    // Listed all the same, so that the viewer can see it is there and remove it.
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

/** A map of origin to strings, as the host keeps the addresses of a name and the accepted certificates; only what reads well. */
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
    // shows exactly what a yes carries over. The list's own copy where the host sent none, never the
    // package's word about what is installed.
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
  // The first answer is the one the start screen's first read waits for, unless it took too long; later ones change it.
  if (!first || pluginsCameLate()) void loadRecent();
}

/** Moves on at every change of the list made here and at the end of every one the host wrote down: a list asked for before is of before. */
let changes = 0;
/** The host's list was read in this run: one that never was says of no plugin that it is gone. */
let everRead = false;
const writing = new Set<Promise<unknown>>();

function put(record: PluginRecord): void {
  changes++;
  const id = record.manifest.id;
  const rest = plugins.list.filter((p) => p.manifest.id !== id);
  plugins.list = [...rest, record].sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  tellActive();
}

/** The plugins being removed, until what the player kept of their films is gone too: over a run that ended in between. */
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
 * A removal that did not get to its end, in this run or the last one: the host has let go of the plugin, the
 * history had not. One that is listed was not removed. False while something is kept still: it is tried again.
 */
function finishRemovals(): boolean {
  const left = leaving().filter((id) => !pluginById(id) && !purgePluginHistory(id));
  setLeaving(left);
  return !left.length;
}

/**
 * Reads the list again, and ends whatever runs that may no longer, or is not what it was. A list that
 * cannot be read says nothing of any plugin: the last one stands, and what runs goes on.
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
      // One asked for while the host writes a change down may be of before it.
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

/** A yes: the sheet's switches, and whether a new plugin is to be switched on once it is installed. */
interface Consent {
  choice: Choice;
  on: boolean;
}

let answerAsk: ((consent: Consent | null) => void) | null = null;

/**
 * Puts a question and waits for the answer: null for "no", else where the sheet's switches of optional
 * permissions stood and what else the yes said. One already up answers the new one "no".
 */
function askConsent(ask: PluginAsk): Promise<Consent | null> {
  if (plugins.ask) return Promise.resolve(null);
  plugins.ask = ask;
  return new Promise((resolve) => (answerAsk = resolve));
}

const askViewer = async (ask: PluginAsk): Promise<boolean> => (await askConsent(ask)) !== null;

let installing = 0;

/**
 * Holds the questions a plugin's own work puts (a certificate, an address it asks for) from an
 * installation's start to its end: a link's first question, its download, a picked file's look. One put
 * meanwhile would take the slot the installation's sheet needs, and the installation would end as a silent
 * no. A held question is not lost: a certificate's is put at the plugin's next press, and an address is
 * refused for now, which the plugin asks for again. Returns the release, which counts once.
 */
export function holdQuestions(): () => void {
  installing += 1;
  let held = true;
  return () => {
    if (held) installing -= 1;
    held = false;
  };
}

/** "A link asks to install a plugin": the first of a link's two questions, before anything is fetched. */
export const askAboutLink = (link: PluginLink, card: PluginCard | null = null): Promise<boolean> => askViewer({ kind: 'link', link, card });

/** What the signed catalog index says of `id`, for the first question of its link. Throws what the host said. */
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

/** Developer mode's question about a folder `fp-plugin dev` offers (`dev-mode.svelte.ts`). */
export const askAboutDevFolder = (id: string, path: string): Promise<boolean> => askViewer({ kind: 'dev', id, path });

/** What became of a link, in one sentence and one button. */
export const tellAboutLink = (message: string): Promise<boolean> => askViewer({ kind: 'notice', message });

/** The viewer's answer (the dialog's buttons; Escape is "no"), with the switches of the sheet; `on`: "Install and switch on". */
export function answerPluginAsk(yes: boolean, choice: Choice = {}, on = false): void {
  const answer = answerAsk;
  answerAsk = null;
  plugins.ask = null;
  answer?.(yes ? { choice, on } : null);
}

/** When the viewer last pressed something of a plugin's. Over a new start of it too: it is the same viewer. */
const gestures = new Map<string, { at: number; opens: Attempt }>();
export const GESTURE_MS = 60_000;

/** The viewer pressed something of this plugin's: a button of its page, its section, a card of its film. */
export function noteGesture(id: string): void {
  gestures.set(id, { at: Date.now(), opens: watchOpens() });
  // A certificate question that came without a press is put at the next one.
  if (certificates.has(id)) void askCertificate(id);
}

/** The viewer turned to something else. */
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

/** The host's answer to a change the page has made already. When it could not, the page shows what the host has. */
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

/** It runs, or is on its way to: a start has read its record already. */
const runs = (id: string): boolean => manager.ids().includes(id);

/** What is on screen of it is drawn again; nothing else starts it. */
async function resume(id: string): Promise<void> {
  if (manager.held(id)) await manager.ensure(id).catch(() => {});
}

/** A package to be installed: looked at, perhaps downloaded, and how to install or let go of it. */
interface Offered {
  inspection: PluginInspection;
  downloaded?: Downloaded;
  /** By the hash shown, with the sheet's switches (`choice`) saved in the same change as the approval. */
  install(hash: string, choice: Choice, on: boolean): Promise<unknown>;
  /** The viewer said no. */
  drop?(): Promise<void>;
}

/** The package looked at, the viewer asked, then installed. One that was on stays on, with its new files. */
export function installPlugin(path: string): Promise<Installed> {
  return installOffered(async (host) => {
    const inspection = readInspection(await host.inspect(path));
    // Over the record the sheet shows: another player on the same data folder may change it meanwhile.
    return { inspection, install: (hash, choice, on) => host.install(path, hash, choice, inspection.incumbent ?? '', on) };
  });
}

/** How an installation the viewer was asked about ended. */
export type Installed = 'installed' | 'declined' | 'failed';

/**
 * What a link's installation came to: `relisted` when the signed index lists another release of a catalog
 * plugin than the card the viewer pressed on showed — nothing was downloaded, and the link's question is
 * asked again with the new card (`plugins.error` says so, should it not be).
 */
export type LinkInstalled = Installed | 'relisted';

/** Whether the index's `sha256:<hex>` names the files whose hash the host read (bare hex). */
const releaseIs = (listed: string, files: string): boolean => listed.trim().toLowerCase() === `sha256:${files.toLowerCase()}`;

/**
 * What a plugin link asks for, after the viewer said yes to looking at it: the host downloads it and
 * checks it is the package the link (or the signed index, or GitHub for a repository's release) names; then the same sheet as for a file, with
 * where it came from, and the same installation by the hash shown. `failed` says nothing of whether the
 * sheet was shown: `plugins.error` says what went wrong.
 */
export async function installFromLink(link: PluginLink, card: PluginCard | null = null): Promise<LinkInstalled> {
  let relisted = false;
  const ended = await installOffered(async (host) => {
    // The host has one download at a time: the viewer's waits for an automatic update's, not refused for it.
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
        // The index's picture and category belong on the sheet only of the very files its card showed.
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

/** What an automatic update came to; `asks`: it needs the viewer's answer, so it is theirs to start; `later`: not now. */
export type QuietUpdate = 'installed' | 'asks' | 'later';

/** The automatic update under way, if there is one. Never rejects. */
let quiet: Promise<unknown> | null = null;

/**
 * Installs the catalog's listed release over a plugin installed from the catalog, with no question, when it
 * asks for nothing the viewer has not agreed to (`consentChange`, the sheet's own comparison). Never under the
 * viewer's hands: not while its page is open or its film plays, nor over any question or installation.
 * The host holds it to the signed index, to the release named here and to the record compared against, so
 * one changed meanwhile is refused. `still`: whether the viewer's switch and the connection allow it yet, asked
 * again once it is downloaded. Throws what the download or the host failed with; says nothing itself.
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
    // Opened, or asked about something, while it downloaded.
    if (!undisturbed()) return 'later';
    plugins.busy = true;
    plugins.updating = true;
    try {
      await stopPlugin(id);
      if (manager.stuck(id)) return 'later';
      handed = true;
      put(readRecord(await settled(host.installFetched(fetched.ticket, inspection.hash, {}, false))));
      // Opened while it was replaced: what started then may be of the old files.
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
    // What is installed is known before the package is looked at: read against an empty list, an update
    // would be asked about as a new plugin (a file opened as the player starts). A list that could not be
    // read is not one: `loaded` says only that it was tried, so it is read again, and not asked about
    // without it.
    if (!everRead) await refreshPlugins();
    if (!everRead && plugins.unreadable) throw new Error(plugins.unreadable);
    const offered = await offer(host);
    // A download is the host's to delete unless it was handed to the installation, which takes it
    // whatever comes of it: a no, and a stop before the installation (an old isolate that does not end).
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
      // The record the sheet showed as replaced, from the host's reading the installation is held to
      // (`incumbent`) — never the list's copy, which another player may have changed since: none is a
      // new plugin, which stays off unless the answer was to switch it on too (the host's, in the installation's own change).
      const was = inspection.installed;
      const held = manager.held(id);
      // The files that ran until now are not the ones that will: the old code is gone before they change.
      await stopPlugin(id);
      // The wait has an end, which is not the old code's: one still running keeps its files as they are.
      if (manager.stuck(id)) throw new Error(t('plugin.end_stuck'));
      try {
        // By the hash the viewer was shown: a file exchanged in between is another package.
        handed = true;
        // The sheet's switches are saved with the approval, in the same change, whichever way the package
        // came: the new files never hold what the sheet withheld.
        let installed = readRecord(await settled(offered.install(inspection.hash, choice, on && !was)));
        // The switch is kept by the host, but for a file in the place of a developer's folder that was on,
        // which the sheet said it replaces: no other disagreement is a yes to switching anything on.
        if (was?.on && was.dev && !downloaded && !installed.on) {
          try {
            installed = readRecord(await settled(host.setEnabled(id, true, inspection.hash, {})));
          } catch {
            // The installation stands, off: the switch's own failure ("nothing was changed") would say
            // otherwise. The list was read again by `settled`.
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

/** Nothing comes in under an id whose last plugin has left cards and places behind: they would be its own. */
async function clearedOfRemoved(): Promise<void> {
  if (!leaving().length) return;
  if (!everRead) await refreshPlugins();
  if (!everRead || !finishRemovals()) throw new Error(t('plugin.history_kept'));
}

/** "Install from a file…" */
export function installPluginFromFile(): Promise<void> {
  return fromPicker({ filters: [{ name: 'Frame Player', extensions: ['fpplugin'] }] }, installPlugin);
}

/** "Load a developer's folder…": the folder itself, read again at each start of the plugin. */
export function loadDevFolder(): Promise<void> {
  return fromPicker({ directory: true }, loadDevPlugin);
}

/**
 * The system's picker, then what is done with what was picked, `plugins.picking` held over both: the
 * hold ends after the picked file's sheet, not when the picker closes, or a link let through in between
 * would take the sheet's place.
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
 * Developer mode's way in (`dev-mode.svelte.ts`): a registration's folder, bound to its id. `reload` is a
 * new build with no question, which the host refuses unless the record runs it from that folder, on.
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
    // Loaded over itself while its page is open: the page is the new code's, not a picture of the old.
    if (held && mayRun(record)) void resume(id);
  });
}

/** The switch. Files the viewer has not agreed to are asked about first. */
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
      // Off here before anything is awaited: from this line nothing of it starts, and nothing of it is answered.
      put({ ...record, on: false });
      void stopPlugin(id);
      gestures.delete(id);
    }
    // The sheet's switches go with the approval, in one change of the host's: a plugin is never approved, here
    // or after a restart, with a permission the sheet withheld. Off takes no choice.
    put(readRecord(await settled(seam.host?.setEnabled(id, on, record.hash, choice))));
  });
}

/** Its film is on, or on its way to mpv. */
const playsFilmOf = (id: string): boolean =>
  [player.filePath, opening.busy ? opening.attempting : null].some((path) => parsePluginRef(refOf(path) ?? '')?.plugin === id);

/** Removes it with everything it kept, and what the player kept of its films. */
export function removePlugin(record: PluginRecord): Promise<void> {
  const id = record.manifest.id;
  return guarded(async () => {
    put({ ...record, on: false });
    gestures.delete(id);
    // Nothing more is written of its films, and the one that is on goes: it would be the next plugin's under this id.
    noteGone(id);
    if (playsFilmOf(id)) await backToStart();
    // Its partition is deleted with it, which nothing may hold.
    await settled(
      (async () => {
        await stopPlugin(id);
        // Code that does not stop still runs on its partition: nothing is deleted under it, as an installation refuses too.
        if (manager.stuck(id)) throw new Error(t('plugin.end_stuck'));
        // Nowhere to keep it: a run ended after the host let go would leave the history with nothing to say whose it was.
        if (!setLeaving([...leaving(), id])) throw new Error(t('plugin.remove_unmarked'));
        // When the host could not, the mark stays for the next list to judge by: one still listed was not removed.
        await seam.host?.remove(id);
        // The host let go of it: its row goes too, so a list that cannot be read next does not keep it standing
        // as "still listed" for `finishRemovals`, which would drop the mark with the history still kept.
        plugins.list = plugins.list.filter((p) => p.manifest.id !== id);
      })(),
    );
    const clean = purgePluginHistory(id);
    if (clean) setLeaving(leaving().filter((other) => other !== id));
    await refreshPlugins();
    if (!clean) throw new Error(t('plugin.history_kept'));
  });
}

/** In the player's process, or in one of its own. */
export function setPluginLevel(record: PluginRecord, level: Level): Promise<void> {
  const id = record.manifest.id;
  return guarded(async () => {
    // Before the host is asked: a start from here on reads it. One before it is ended below.
    const now = pluginById(id);
    if (now) put({ ...now, level });
    const was = runs(id);
    let saved = false;
    try {
      await settled(seam.host?.setLevel(id, level));
      saved = true;
    } finally {
      // Not written down: one that started meanwhile did so at the level that is not to be.
      if (saved ? was : runs(id)) await again(id);
    }
  });
}

/** Gives or takes back a permission the plugin can do without. Grants are fixed for an isolate's life: it starts again. */
export function setPluginPermission(record: PluginRecord, permission: Permission, on: boolean): Promise<void> {
  const id = record.manifest.id;
  return guarded(async () => {
    // Taken back here at once, whatever the host has to do for it.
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
    // Gone from the record before anything is awaited: a start while the host is asked is made without it.
    const now = pluginById(id) ?? record;
    // As the host does: the addresses the name led to go with it, and every certificate accepted for either.
    // A certificate stays while what it is for is still granted (another name may lead to the same address).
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
    // Under way from here on, the wait for the isolate too: a list read meanwhile is of before it.
    await settled(stopPlugin(id).then(write));
    written = true;
  } finally {
    // One started while the host was asked has the reduced grants; the host refused, the list gave them back,
    // and an isolate's grants are fixed for its life: it starts again with what the record has now. Whether
    // or not it ran before: `resume` would find that replacement running and leave it as it is.
    if (!written && runs(id)) await again(id);
    else if (was) await resume(id);
  }
}

async function again(id: string): Promise<void> {
  if (manager.held(id)) await manager.restart(id).catch(() => {});
  else await stopPlugin(id);
}

/** Whether this machine runs a plugin in a process of its own. */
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
      // Switched off, updated or removed while the call was on its way.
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

/** Digits, not a name: nothing to resolve. */
const isDigits = (hostname: string): boolean => hostname.startsWith('[') || /^[0-9.]+$/.test(hostname);

/**
 * A name that only a home's own network answers for: a bare one (the router, a search domain), `.local`
 * (multicast DNS). The isolate's `fetch`, the gate and `privateAddresses` all ask the system's resolver, so it is
 * granted as a full name is, but only while it leads to an address of this network: what a search domain or a
 * provider's catch-all DNS answers for it is not the viewer's server.
 */
function homeName(hostname: string): boolean {
  // `media.local.` is the same name.
  const host = hostname.replace(/\.$/, '');
  return !isDigits(host) && (!host.includes('.') || /\.(local|lan|home|internal|home\.arpa)$/.test(host)) && host !== 'localhost';
}

/** An address in digits of the viewer's network as an origin of `origin`'s scheme and port, as the host writes it. */
export function privateOrigin(origin: string, address: string): string {
  const url = new URL(origin);
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${url.protocol}//${address.includes(':') ? `[${address}]` : address}:${port}`;
}

/** The newest `MAX_ADDRESSES` of what a name was allowed before and what it is allowed now, as the host keeps them. */
const MAX_ADDRESSES = 4;
const joined = (before: readonly string[], now: readonly string[]): string[] => [...before.filter((a) => !now.includes(a)), ...now].slice(-MAX_ADDRESSES);

/** The addresses of the viewer's network a granted name leads to now and was not allowed to: asked about again at a press. */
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
  // A name is asked of this network first: what it leads to here is what the viewer agrees to. An isolate and the
  // gate reach a private address by a name only when that address is granted in digits beside it (grants.ts).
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
  // Not while an installation holds the questions (`holdQuestions`): this one would take the slot its sheet
  // needs. Nothing is granted, and the plugin asks again at the viewer's next press.
  if (installing > 0 || plugins.picking) return false;
  if (!(await askViewer({ kind: 'origin', plugin, origin, addresses }))) return false;
  const origins = (await seam.host?.grantOrigin(id, origin, addresses)) ?? [];
  const now = pluginById(id);
  if (!now || !mayRun(now)) return false;
  if (!origins.includes(origin)) return false;
  // This one alone: another may have been taken back while the host wrote.
  const led = addresses.map((a) => privateOrigin(origin, a));
  const grantedOrigins = [...new Set([...now.origins, origin])];
  const grantedAddresses = led.length ? { ...now.addresses, [origin]: joined(now.addresses?.[origin] ?? [], led) } : now.addresses;
  // As the host does (`prune_pins`): an address the name no longer keeps takes its accepted certificate with it,
  // so the next isolate is not handed one the host has let go of.
  const still = new Set([...grantedOrigins, ...Object.values(grantedAddresses ?? {}).flat()]);
  const pins = now.pins && Object.fromEntries(Object.entries(now.pins).filter(([o]) => still.has(o)));
  put({
    ...now,
    origins: grantedOrigins,
    ...(grantedAddresses ? { addresses: grantedAddresses } : {}),
    ...(pins ? { pins } : {}),
  });
  // The grant is of the next isolate. This one ends here, this call with it, and the new one is told
  // at its start which address it was (`init.granted`), with its surfaces drawn again.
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
  // A server the author named is held to the system's trust: only the viewer's own may be one they vouch for.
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
  // Heard again while the viewer was answering about the same certificate: answered already.
  if (record.pins?.[asked.origin]?.includes(asked.fingerprint) || !accessOf(record).origins.includes(asked.origin)) return;
  const changed = !!record.pins?.[asked.origin]?.length;
  if (!(await askViewer({ kind: 'certificate', plugin: record, ...asked, changed }))) return;
  try {
    await seam.host?.pinOrigin(id, asked.origin, asked.fingerprint);
  } catch (e) {
    // Not written down: asked again at the next press, unless the host has heard of another certificate meanwhile.
    logLine(id, 'error', `the accepted certificate was not saved: ${explain(e)}`);
    if (!certificates.has(id)) certificates.set(id, asked);
    return;
  }
  const now = pluginById(id);
  if (!now || !mayRun(now)) return;
  put({ ...now, pins: { ...now.pins, [asked.origin]: [asked.fingerprint] } });
  const queued = certificates.get(id);
  if (queued?.origin === asked.origin && queued.fingerprint === asked.fingerprint) certificates.delete(id);
  // Grants are fixed for an isolate's life: the next one has the pin, and is told which address it was for.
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

/** At most this many pages in `OPEN_WINDOW_MS`, for each plugin. */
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
  // `http` only at an address the viewer allowed this plugin (`userHosts`): their own server, which the plugin reaches that way already.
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
  // By its server alone: the rest of an address (a sign-in code, a token) is nobody's to read in a log.
  // Said only once the system took it: a refused one is the plugin's error alone. The quota is taken before.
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

/** What the host refused this plugin goes to its log, where its author looks. */
export async function logRefusals(id: string): Promise<void> {
  for (const line of (await Promise.resolve(seam.host?.refusals(id)).catch(() => [])) ?? []) logLine(id, 'warn', line);
}

/** The hash of the files each running isolate was made from. */
const running = new Map<string, string>();
/** The plugin's own words in every language it has, from its last start; the record has the manifest's alone. */
const words = new Map<string, Locales>();
let appVersion = '';

async function launch(id: string, apart: boolean): Promise<Launch> {
  const host = seam.host;
  const before = pluginById(id);
  if (!host || !before) throw new Error('this build cannot run plugins');
  const source = await host.source(id);
  appVersion ||= await getVersion().catch(() => '');
  let record = pluginById(id);
  // A developer's folder changes under its record, its manifest with it: the record is the one of these files.
  if (record?.dev && source.hash !== record.hash) {
    await refreshPlugins();
    record = pluginById(id);
  }
  if (!record) throw new Error('the plugin is off');
  // For anything else the code is the code agreed to.
  if (source.hash !== record.hash) throw new Error('its files are not the ones that were agreed to');
  if (may(record, 'net') || record.manifest.mediaHosts?.length) pictures.set(id, await host.pictures(id));
  running.set(id, record.hash);
  const { player, ...grants } = grantsOf(apart ? { ...record, level: 'process' } : record);
  words.set(id, asLocales(source.locales));
  // Taken off only once an isolate it was given to is ready: a launch the manager then throws away (another
  // start overtook it) leaves it for the start that does run.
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
      // How long a `Film.episodes` is taken: without it the kit sends the part of the season around the film.
      episodes: MAX_EPISODES,
      ...(origin ? { granted: origin } : {}),
    },
  };
}

type Ready = (id: string, session: Session) => void;
type Heard = (id: string, message: Record<string, unknown>) => void;
const readyHooks: Ready[] = [];
const messageHooks: Heard[] = [];

/** A plugin is through its start (a first one, or a new one after an end): what is shown of it is drawn. */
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

/** Ends every plugin: the player is closing, or the page is going. */
export function stopAllPlugins(): void {
  void manager.stopAll();
}

/**
 * Reads the list, and keeps the running ones told of the interface's language. Nothing of a plugin
 * is started here.
 */
let localeHeard = false;

export function initPlugins(): void {
  plugins.available = !isGuestWindow && !!seam.host && !!seam.isolator;
  void refreshPlugins();
  // Once, however often it is started: a second listener would tell every plugin of a change twice.
  if (localeHeard) return;
  localeHeard = true;
  onLocale((next) => {
    for (const id of manager.ids()) {
      const session = manager.live(id);
      if (session) void session.ready.then(() => (session.can('fpLocale') ? session.call('fpLocale', [next, stringsOf(words.get(id) ?? {}, next)]) : undefined)).catch(() => {});
    }
  });
}
