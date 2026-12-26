/**
 * The start screen's covers: which film or series a card is, looked up by its name in the metadata
 * service, and what the card shows of it — the poster in the frame's corner, the title as the card's
 * name, a season's episodes as the segments of its bar.
 *
 * **When a lookup is made.** When a file enters the history (`onEntered`), when a torrent is added
 * (`coverRowsEntered`), when the viewer says yes to the lookup (`backfillCovers`), and when they ask
 * for one by hand. Never because the player was launched, never for a render: what was looked up is
 * kept (`store.ts`), a "nothing found" for 30 days, and a series or a torrent is looked up once for
 * all its episodes.
 *
 * **What leaves.** The name of a file or a torrent, parsed (`parse.ts`), to the metadata service,
 * through the host, which refuses it itself unless the switch is on, the catalog on and the source
 * neither a link nor private (`covers.rs`, the tenth privacy enforcement point). The page asks the
 * same before it asks, and asks nothing for a sample, a trailer, a camera's clip or a name with too
 * little left in it. An exact id comes first and needs no search at all: the catalog release a
 * torrent was opened from, a `.nfo` beside the file, a subtitle hash match.
 */

import { coverDetails, coverNfo, coverSearch, type CoverDetails, type CoverItem } from '$host/catalog';
import { torrentFolder } from '$host/torrents';
import { askMetadata, coversOn, ensureCatalogConfig } from '../catalog.svelte';
import { forgetUndo, history, isPrivatePath, onCardsForgotten, onEntered, onStoresDropped, torrentRootExcluded, whitelistOn } from '../history.svelte';
import { shownOnHome } from '../home.svelte';
import { locale } from '../i18n.svelte';
import { onExactSubtitle } from '../subs.svelte';
import { isAudioPath, isNetworkSource } from '../player/files';
import { isPluginRef } from '../plugins/sources';
import { seriesOf, type RecentGroup, type RecentItem } from '../recents';
import { parseTorrentUrl, sourceId, torrentFolderKey } from '../source';
import type { TorrentRow } from '../torrent/disk';
import { rememberedTorrent, rememberedTorrents, watchedFiles, type CatalogOrigin } from '../torrent/remembered';
import { foldersOf, PARSE_VERSION, parseName, skipReason, type ParsedName } from './parse';
import { torrentFileScope, torrentOrigin } from './torrent-scope';
import { candidateKey, decide, titleSimilarity, type Candidate } from './score';
import { dropOldContent, dueRenewal, identityOf, readCovers, scopeOf, settled, writeCover, type CoverEntry, type KeptEpisode } from './store';

class Covers {
  /// Bumped by every write of this module, so what reads the store is read again.
  rev = $state(0);
  /// Scopes being looked up now.
  busy = $state<Record<string, true>>({});
  /// The way back from "Wrong cover", for a few seconds: what the card was called, what to put back,
  /// and when the rejection was written (`written`, its entry's `ts`): put back only over that entry.
  undo = $state<{ name: string; scope: string; entry: CoverEntry; written: number } | null>(null);
}

export const covers = new Covers();

// ---- What a card is looked up as ------------------------------------------

/** One thing to look up: what it is filed under, what the gate is asked about, and its name. */
export interface Subject {
  scope: string;
  /// The file or torrent the name comes from: what the host's gate is asked about.
  source: string;
  name: string;
  folders: string[];
  /// The name has no extension (a torrent's own name).
  bare: boolean;
  /// Seconds; 0 when not known.
  dur: number;
  origin?: CatalogOrigin;
  parsed: ParsedName | null;
  /// Where an older reading of the name filed it (`PARSE_VERSION`), when that differs: a "Don't look
  /// up" and rejections may still be filed there (`formerOff`, `rejectedFor`), a sibling season's
  /// "Don't look up" too (`seriesOff`). Read, never moved: another card may own that place.
  former?: string;
}

function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function torrentHashOf(id: string): string | null {
  return /^torrent:([0-9a-f]{40})\//i.exec(id)?.[1].toLowerCase() ?? null;
}

/** A file of the history as a subject: a local path, or a torrent's file inside its torrent. */
export function subjectOfItem(item: Pick<RecentItem, 'id' | 'path' | 'dur'>): Subject {
  const hash = torrentHashOf(item.id);
  const known = hash ? rememberedTorrent(hash) : null;
  const folders = hash ? (known?.name ? [known.name] : []) : foldersOf(item.path);
  const name = hash ? decoded(item.path.split(/[?#]/)[0].split('/').pop() ?? '') : item.path;
  const parsed = parseName(name, folders);
  // A torrent's file is the whole torrent's title only where its release speaks for every file
  // (`torrentFileScope`): a pack's files are looked up one by one, by their own names.
  const inTorrent = hash ? torrentFileScope(item.id, known, parsed) : null;
  const scopeFor = (p: ParsedName | null, t: typeof inTorrent) =>
    t ? (t.whole ? torrentFolderKey(hash!) + (t.series ? `\n${t.series}` : '') : item.id) : scopeOf(item, p, folders);
  const scope = scopeFor(parsed, inTorrent);
  // Where an older reading of the name filed it: what the viewer said there still holds, read and
  // never moved (`formerOff`, `rejectedFor`, `seriesOff`).
  const was = parseName(name, folders, { formerYears: true });
  const former = scopeFor(was, hash ? torrentFileScope(item.id, known, was, true) : null);
  return {
    scope,
    ...(former !== scope && { former }),
    source: hash ? item.id : item.path,
    name,
    folders,
    bare: false,
    dur: item.dur,
    origin: inTorrent?.origin,
    parsed,
  };
}

/** A torrent as a subject: its own name, the whole torrent one title. */
export function subjectOfTorrent(infoHash: string, name: string | null, dur = 0): Subject {
  const hash = infoHash.toLowerCase();
  const known = rememberedTorrent(hash);
  const own = name ?? known?.name ?? '';
  return {
    scope: torrentFolderKey(hash),
    source: torrentFolderKey(hash),
    name: own,
    folders: [],
    bare: true,
    dur,
    origin: torrentOrigin(known),
    parsed: parseName(own, [], { bare: true }),
  };
}

// ---- Reading what was found ------------------------------------------------

function entryAt(scope: string): CoverEntry | undefined {
  void covers.rev;
  // Read again whenever the stores are written, purged or cleared, here or in another window
  // (`history.stores`), as the torrents' record is on the start screen.
  void history.stores;
  // Hidden by the folder rules as soon as they change, before any purge has run.
  if (isPrivatePath(identityOf(scope))) return undefined;
  return readCovers()[scope];
}

export interface CoverView {
  scope: string;
  title: string;
  year: number | null;
  kind: 'movie' | 'tv';
  poster: string | null;
  backdrop: string | null;
  /// Offered as a question, not shown as a fact.
  ask: boolean;
  entry: CoverEntry;
}

function viewOf(scope: string): CoverView | null {
  if (!coversOn()) return null;
  const entry = entryAt(scope);
  if (!entry || (entry.state !== 'match' && entry.state !== 'ask') || !entry.kind || !entry.title) return null;
  return {
    scope,
    title: entry.title,
    year: entry.year ?? null,
    kind: entry.kind,
    poster: entry.poster ?? null,
    backdrop: entry.backdrop ?? null,
    ask: entry.state === 'ask',
    entry,
  };
}

/** What was found for a card of the history; null when nothing is to be shown. */
export function coverOfItem(item: Pick<RecentItem, 'id' | 'path' | 'dur'>): CoverView | null {
  if (!coversOn()) return null;
  return viewOf(subjectOfItem(item).scope);
}

/** Which title a file is, for what is looked up by its ids (`skip-databases.svelte.ts`). */
export interface FileTitle {
  kind: 'movie' | 'tv';
  id: number;
  title: string;
  /// What the file's name says: its episode.
  parsed: ParsedName | null;
  /// The season of the release it came from, for a name without one.
  season: number | null;
  /// As `CoverEntry.imdb`: undefined until it is asked for (`imdbOf`).
  imdb: string | null | undefined;
}

/** The title a file was found to be; null for one only offered as a question, not found, or not to be named. */
export function titleOfFile(path: string, dur: number): FileTitle | null {
  if (!coversOn()) return null;
  const s = subjectOfItem({ id: sourceId(path), path, dur });
  if (torrentHashOf(s.source) && torrentRootExcluded()) return null;
  const view = viewOf(s.scope);
  if (!view || view.ask || !view.entry.id) return null;
  return { kind: view.kind, id: view.entry.id, title: view.title, parsed: s.parsed, season: s.origin?.season ?? null, imdb: view.entry.imdb };
}

/**
 * The IMDb id of the title a file was found to be: kept with the cover, and asked of the metadata service
 * by the title's own id for an entry from before it was kept. Null when there is none, or no answer.
 */
export async function imdbOf(path: string, dur: number): Promise<string | null> {
  if (!coversOn()) return null;
  const s = subjectOfItem({ id: sourceId(path), path, dur });
  const entry = readCovers()[s.scope];
  if (!entry?.id || !entry.kind || entry.state !== 'match') return null;
  if (entry.imdb !== undefined) return entry.imdb;
  const t = ticket();
  // "Don't look up", said on a card of another season too, holds for this request as for a lookup.
  const refused = () => stale(s.scope, t) || readCovers()[s.scope]?.state === 'off' || formerOff(s) || seriesOff(s.scope, s.former);
  if (!speakable(s) || refused() || (await torrentFolderExcluded(s)) || !(await ensureCatalogConfig()) || refused()) return null;
  const { kind, id } = entry;
  const imdb = await details(s, kind, id, null).then((d) => d.imdb ?? null, () => undefined);
  if (imdb === undefined) return null;
  commit(s.scope, t, (now) => (now?.id === id && now.kind === kind ? { ...now, imdb } : (now ?? null)));
  return imdb;
}

/** What was found for a torrent's card; null when nothing is to be shown. */
export function coverOfTorrent(row: Pick<TorrentRow, 'info_hash'>): CoverView | null {
  if (!coversOn() || !row.info_hash) return null;
  return viewOf(torrentFolderKey(row.info_hash));
}

/** What a card's menu needs about a subject: what is kept for it, and whether its name may be sent at all. */
export function coverMenuOf(s: Subject): { entry: CoverEntry | undefined; speakable: boolean } {
  const entry = entryAt(s.scope);
  if (entry?.state === 'off' || !s.former) return { entry, speakable: speakable(s) };
  const formerEntry = entryAt(s.former);
  if (formerEntry?.state !== 'off') return { entry, speakable: speakable(s) };
  // A "Don't look up" an older reading filed for this card alone holds, so the menu offers its way
  // back; one its torrent's card made is that card's to take back, and this one offers nothing.
  return ownFormer(s) ? { entry: formerEntry, speakable: speakable(s) } : { entry, speakable: false };
}

/** The episodes of one season of what a scope was found to be, when they were read. */
export function seasonOf(scope: string, season: number): KeptEpisode[] | null {
  const view = viewOf(scope);
  if (!view || view.kind !== 'tv' || view.entry.posterOnly) return null;
  return view.entry.seasons?.[String(season)] ?? null;
}

/** One segment of a card's bar: how much of it is filled, and whether it has not aired yet. */
export interface Segment {
  fill: number;
  dim: boolean;
}

/// More episodes than this, and the bar is one bar again: segments of a couple of pixels say nothing.
export const MAX_SEGMENTS = 16;

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The bar of a series' card, one segment per episode of the season it is in: a finished episode
 * full (the "Recently watched" record, a torrent's watched list), one under way to where it
 * stopped, one not aired yet dimmer. Only with the season's episodes from the metadata service: the
 * files the history knows do not say how many episodes there are, so without them the card keeps
 * its one bar (null).
 */
export function segmentsOf(group: Pick<RecentGroup, 'head' | 'episode' | 'items'>): Segment[] | null {
  const ep = group.episode;
  if (!ep) return null;
  const scope = subjectOfItem(group.head).scope;
  const list = seasonOf(scope, ep.season);
  if (!list || list.length < 2 || list.length > MAX_SEGMENTS) return null;
  const series = seriesOf(group.head);
  const fills = new Map<number, number>();
  const note = (n: number, fill: number) => fills.set(n, Math.max(fills.get(n) ?? 0, Math.min(1, Math.max(0, fill))));
  // Every record of the series the history holds, "Recently watched" too: a finished one is full.
  for (const item of history.recent) {
    const other = seriesOf(item);
    if (!other || !series || other.key !== series.key || other.episode.season !== ep.season) continue;
    note(other.episode.episode, item.done ? 1 : item.dur > 0 ? item.pos / item.dur : 0);
  }
  for (const item of group.items) {
    const other = seriesOf(item);
    if (other && other.episode.season === ep.season) note(other.episode.episode, item.dur > 0 ? item.pos / item.dur : 0);
  }
  const hash = torrentHashOf(group.head.id);
  if (hash) {
    for (const name of watchedFiles(hash)) {
      // Only the card's own series: a torrent can carry two, numbered alike.
      if (series && seriesOf({ id: group.head.id, path: name })?.key !== series.key) continue;
      const other = parseName(name);
      if (other?.episode && (other.season ?? ep.season) === ep.season) note(other.episode, 1);
    }
  }
  const now = today();
  return list.map((e) => ({ fill: fills.get(e.n) ?? 0, dim: !!e.air && e.air > now && !fills.get(e.n) }));
}

// ---- Looking up ------------------------------------------------------------

/** Whether anything may be sent about a subject: the switches, the history on, the source neither a link nor private. */
function speakable(s: Subject): boolean {
  if (!coversOn() || !history.prefs.enabled) return false;
  // A link, or a plugin's film: what somebody's own server calls it is not sent anywhere.
  if ((isNetworkSource(s.source) && !parseTorrentUrl(s.source)) || isPluginRef(s.source)) return false;
  // Stricter than the shared decision for a torrent: its folder inside an excluded one refuses it
  // without a whitelist too, as the question on the home screen promises.
  const torrent = /^torrent:/i.test(s.source) || !!parseTorrentUrl(s.source);
  if (torrent && torrentRootExcluded()) return false;
  return !isPrivatePath(s.source) && !isPrivatePath(identityOf(s.scope));
}

/**
 * Whether the folder rules refuse a torrent's own folder: inside an excluded folder, outside every
 * allowed one, or not found while there is either. A torrent stays in the download folder it was added to, which may be an older one than
 * the torrents' folder `torrentRootExcluded` judges. The host asks the same (`torrent_excluded`).
 */
async function torrentFolderExcluded(s: Subject): Promise<boolean> {
  const hash = /^torrent:([0-9a-f]{40})\//i.exec(s.source)?.[1] ?? parseTorrentUrl(s.source)?.infoHash;
  if (!hash) return false;
  if (!whitelistOn() && !history.prefs.excluded.some((root) => root.trim() !== '')) return false;
  const folder = await torrentFolder({ infoHash: hash }).catch(() => null);
  return !folder || isPrivatePath(folder);
}

/** Nothing is sent for "Find a cover…" before the gate and the catalog's configuration say yes. */
async function manualAllowed(s: Subject): Promise<void> {
  if (!speakable(s) || (await torrentFolderExcluded(s)) || !(await ensureCatalogConfig())) throw new Error('cover_refused');
}

/** Whether a subject is worth asking about: `speakable`, and its name passes the filters. */
function lookable(s: Subject): boolean {
  if (!speakable(s)) return false;
  return !skipReason({
    path: s.name,
    bare: s.bare,
    folders: s.folders,
    dur: s.dur,
    parsed: s.parsed,
    link: false,
    audio: isAudioPath(s.name),
    private: false,
  });
}

/// Exact ids a subtitle hash match named this run, by scope: taken without a search.
const exact = new Map<string, { kind: 'movie' | 'tv'; id: number }>();
/// Scopes that failed this run (the network, the gate): not tried again until the next.
const failed = new Set<string>();

/**
 * When each piece of work began, as a count (`ticket`), and when a removal from the stores last
 * covered a scope (`droppedAt`): work that began before its scope was erased — the history cleared,
 * a folder excluded, a torrent or a card forgotten — writes nothing, or the answer on its way would
 * put the erased entry back.
 */
let tick = 0;
const droppedAt = new Map<string, number>();

function ticket(): number {
  return ++tick;
}

function stale(scope: string, t: number): boolean {
  return (droppedAt.get(scope) ?? 0) > t;
}

/** The work for a scope was let go: a removal or the viewer's "Don't look up" since it began. */
class Dropped extends Error {}

const queue: { subject: Subject; force: boolean; t: number }[] = [];
/// A forced lookup (a subtitle hash match) that arrived while its scope was busy: run after it.
const followUps = new Map<string, { subject: Subject; t: number }>();
/// Scopes a "Find manually…" choice is being read for.
const picking = new Set<string>();
/// Scopes whose lookup waits for the catalog's configuration, before it is busy.
const waiting = new Set<string>();
let pumping = false;
/// The pause between two lookups: a queue of forty is spread over seconds, not sent at once.
const GAP_MS = 250;

function enqueue(subject: Subject, force = false, t = ticket()) {
  const queued = queue.find((q) => q.subject.scope === subject.scope);
  if (queued) {
    queued.force ||= force;
    return;
  }
  if (covers.busy[subject.scope]) {
    // What is under way may already have passed the exact id: the forced one runs after it.
    if (force && !followUps.has(subject.scope)) followUps.set(subject.scope, { subject, t });
    return;
  }
  queue.push({ subject, force, t });
  void pump();
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      const next = queue.shift()!;
      await lookUp(next.subject, next.force, next.t).catch((e) => console.warn('cover lookup failed:', e));
      await new Promise((r) => setTimeout(r, GAP_MS));
    }
  } finally {
    pumping = false;
  }
}

// What a removal erased takes the work under way for it, and the way back from "Wrong cover", with it.
onStoresDropped((matches) => {
  const now = ticket();
  const scopes = [...queue.map((q) => q.subject.scope), ...followUps.keys(), ...Object.keys(covers.busy), ...picking, ...waiting];
  for (const scope of scopes) if (matches(identityOf(scope))) droppedAt.set(scope, now);
  if (covers.undo && matches(identityOf(covers.undo.scope))) forgetCoverUndo();
});

/// Requests are spaced so a long queue stays under the service's rate (8 a second per address,
/// `services/tmdb/ratelimit.go`), and one it throttled anyway (`http_429`) is tried again a few
/// times, each wait longer.
const REQUEST_GAP_MS = 150;
const THROTTLE_RETRIES = 3;
let nextRequest = 0;

function throttled(e: unknown): boolean {
  return /http_429/.test(String(e));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function paced<T>(f: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const at = Math.max(Date.now(), nextRequest);
    nextRequest = at + REQUEST_GAP_MS;
    if (at > Date.now()) await sleep(at - Date.now());
    try {
      return await f();
    } catch (e) {
      if (!throttled(e) || attempt >= THROTTLE_RETRIES) throw e;
      await sleep(1000 * 2 ** attempt);
    }
  }
}

function proxyCall<T>(f: (proxy: string) => Promise<T>): Promise<T> {
  return paced(() => askMetadata(f));
}

function search(s: Subject, kind: 'movie' | 'tv', query: string): Promise<CoverItem[]> {
  return proxyCall((proxy) => coverSearch({ proxy, source: s.source, kind, query, locale: locale() }));
}

function details(s: Subject, kind: 'movie' | 'tv', id: number, season: number | null): Promise<CoverDetails> {
  return proxyCall((proxy) => coverDetails({ proxy, source: s.source, kind, id, season, locale: locale() }));
}

function keptEpisodes(d: CoverDetails): KeptEpisode[] | null {
  return d.episodes?.map((e) => ({ n: e.number, name: e.name, air: e.air_date, rt: e.runtime })) ?? null;
}

/** An entry for a title taken, its season's episodes with it when they were read. */
function matchEntry(d: CoverDetails | CoverItem, extra: Partial<CoverEntry>, old?: CoverEntry): CoverEntry {
  const seasons = { ...(old?.kind === d.kind && old?.id === d.id ? old.seasons : {}) };
  if ('episodes' in d && d.season !== null) {
    const list = keptEpisodes(d);
    if (list) seasons[String(d.season)] = list;
  }
  return {
    ts: Date.now(),
    state: 'match',
    kind: d.kind,
    id: d.id,
    title: d.title || d.original_title,
    year: d.year,
    poster: d.poster,
    backdrop: d.backdrop ?? null,
    rejected: old?.rejected,
    seasons,
    ...('imdb' in d && d.imdb !== undefined ? { imdb: d.imdb } : {}),
    ...extra,
  };
}

/** The season a subject's file is in, for its series' episode list. */
function seasonWanted(s: Subject): number | null {
  if (!s.parsed?.tv || s.parsed.absolute !== null) return null;
  return s.parsed.season ?? s.origin?.season ?? null;
}

/** What the name gives the search, or what the catalog release it came from said. */
function query(s: Subject): ParsedName | null {
  const o = s.origin;
  if (o && (o.original || o.title)) {
    return {
      title: (o.original || o.title).trim(),
      year: o.year,
      season: s.parsed?.season ?? o.season,
      episode: s.parsed?.episode ?? null,
      absolute: s.parsed?.absolute ?? null,
      tv: o.season !== null || !!s.parsed?.tv,
    };
  }
  return s.parsed;
}

/** Write an answer, unless its scope was erased or the viewer said "Don't look up" since the work began. */
function commit(scope: string, t: number, change: (old: CoverEntry | undefined) => CoverEntry | null): void {
  if (stale(scope, t)) return;
  writeCover(scope, (now) => (now?.state === 'off' ? now : change(now)));
}

async function lookUp(s: Subject, force: boolean, t: number): Promise<void> {
  if (stale(s.scope, t)) return;
  // A forced lookup (an exact id, the viewer's own ask) skips the name's filters, never the privacy rules.
  if (force ? !speakable(s) : !lookable(s)) return;
  const old = readCovers()[s.scope];
  // "Don't look up for this" holds for a forced lookup too: it was queued before the viewer said so.
  if (old?.state === 'off' || formerOff(s) || seriesOff(s.scope, s.former)) return;
  const season = seasonWanted(s);
  // Found long enough ago to be read again: by the id it was found to be.
  const renew = !force && dueRenewal(old) ? { kind: old!.kind!, id: old!.id! } : null;
  // A series already found, missing only this season's episodes: one request for them.
  const missing =
    !force && !renew && old?.state === 'match' && old.kind === 'tv' && old.id && season !== null && !old.posterOnly && !old.seasons?.[String(season)] ? old.id : null;
  if (!force && (failed.has(s.scope) || (missing === null && settled(old)))) return;
  // Known to a clear while it waits, which can be long: the configuration is read when the panel opens.
  waiting.add(s.scope);
  let ready: boolean;
  try {
    ready = (await ensureCatalogConfig()) && !(await torrentFolderExcluded(s));
  } finally {
    waiting.delete(s.scope);
  }
  if (!ready) return;
  // Before every request: the work is let go once its scope is erased or turned off.
  const check = () => {
    if (stale(s.scope, t) || readCovers()[s.scope]?.state === 'off' || formerOff(s) || seriesOff(s.scope, s.former)) throw new Dropped();
  };
  if (missing !== null) {
    return await withBusy(s, async () => {
      check();
      const list = keptEpisodes(await details(s, 'tv', missing, season)) ?? [];
      commit(s.scope, t, (now) => (now?.id === missing ? { ...now, seasons: { ...now.seasons, [String(season)]: list } } : (now ?? null)));
    });
  }
  if (renew) {
    return await withBusy(s, async () => {
      check();
      const d = await details(s, renew.kind, renew.id, renew.kind === 'tv' ? season : null);
      commit(s.scope, t, (now) =>
        // Still the same answer, and still as certain; the seasons read long ago go, and are asked for again when shown.
        now?.id === renew.id && now.kind === renew.kind && dueRenewal(now)
          ? matchEntry(d, { state: now.state, sure: now.sure, posterOnly: now.posterOnly }, { ...now, seasons: {} })
          : (now ?? null),
      );
    });
  }
  await withBusy(s, async () => {
    check();
    const rejected = rejectedFor(s, old);
    const certain = await exactId(s, rejected);
    if (certain) {
      check();
      const d = await details(s, certain.kind, certain.id, certain.kind === 'tv' ? season : null);
      commit(s.scope, t, (now) =>
        // Picked, confirmed or rejected meanwhile: an exact id is not taken over the viewer's word.
        now?.sure || now?.rejected?.includes(candidateKey(certain))
          ? now
          : matchEntry(d, { sure: true, posterOnly: certain.kind === 'tv' && s.parsed?.absolute !== null }, now),
      );
      return;
    }
    const q = query(s);
    if (!q) return;
    const verdict = await resolve(s, q, rejected, check);
    commit(s.scope, t, (now) => {
      if (now?.sure) return now;
      if (verdict.state === 'none') return { ts: Date.now(), state: 'none', rejected: now?.rejected, pv: PARSE_VERSION };
      return { ...matchEntry(verdict.details, { posterOnly: verdict.state === 'match' && verdict.posterOnly }, now), state: verdict.state };
    });
  });
}

/**
 * Where an older reading filed this card alone: its own file's key, or a local series' title in its
 * folder; not a torrent's own place, which the torrent's card owns and this card may not take back.
 */
function ownFormer(s: Subject): string | null {
  return s.former && (s.former === s.source || !s.former.startsWith('torrent:')) ? s.former : null;
}

/**
 * "Don't look up", said where an older reading filed this card, its torrent's own place included
 * (read, never cleared from here).
 */
function formerOff(s: Subject): boolean {
  return !!s.former && readCovers()[s.former]?.state === 'off';
}

/** What the viewer said is not this title, here and where an older reading filed this card alone. */
function rejectedFor(s: Subject, now: CoverEntry | undefined): Set<string> {
  const former = ownFormer(s);
  return new Set([...(now?.rejected ?? []), ...((former && readCovers()[former]?.rejected) || [])]);
}

/**
 * "Don't look up for this series", said on a card of another season: a local series' scope is its
 * season's folder, so the mark is found on a sibling folder's entry of the same title, or of the
 * title an older reading gave it (`former`): that sibling's entry moves only when its own card is read.
 */
function seriesOff(scope: string, former?: string): boolean {
  if (!scope.includes('\n') || scope.startsWith('torrent:')) return false;
  const parentOf = (k: string) => {
    const folder = identityOf(k);
    return folder.slice(0, folder.lastIndexOf('/'));
  };
  const titleOf = (k: string) => k.slice(k.indexOf('\n') + 1);
  const parent = parentOf(scope);
  if (!parent) return false;
  const titles = new Set([titleOf(scope)]);
  if (former?.includes('\n') && parentOf(former) === parent) titles.add(titleOf(former));
  return Object.entries(readCovers()).some(([k, e]) => e.state === 'off' && k.includes('\n') && titles.has(titleOf(k)) && parentOf(k) === parent);
}

async function withBusy(s: Subject, work: () => Promise<void>) {
  const scope = s.scope;
  covers.busy[scope] = true;
  try {
    await work();
    covers.rev++;
  } catch (e) {
    // Let go, or throttled past the retries: nothing decided, and the next occasion asks again.
    // Otherwise the gate refused or the network failed: not a "nothing found", and not tried
    // again this run.
    if (!(e instanceof Dropped) && !throttled(e)) failed.add(scope);
    if (!(e instanceof Dropped)) console.warn('cover lookup:', e);
  } finally {
    delete covers.busy[scope];
    const next = followUps.get(scope);
    followUps.delete(scope);
    if (next) enqueue(next.subject, true, next.t);
    else if (!queue.some((q) => q.subject.scope === scope) && !picking.has(scope)) droppedAt.delete(scope);
  }
}

/** An id that needs no search: the catalog release's, a subtitle hash match's, a `.nfo`'s — none the viewer rejected. */
async function exactId(s: Subject, rejected: ReadonlySet<string>): Promise<{ kind: 'movie' | 'tv'; id: number } | null> {
  const ok = (x: { kind: 'movie' | 'tv'; id: number } | null | undefined) => (x && !rejected.has(candidateKey(x)) ? x : null);
  // Only an origin that speaks for this subject reaches here (`torrentFileScope`, `torrentOrigin`).
  if (s.origin?.tmdb && s.origin.picked !== false && ok(s.origin.tmdb)) return s.origin.tmdb;
  const hinted = ok(exact.get(s.scope));
  if (hinted) return hinted;
  if (!parseTorrentUrl(s.source) && !/^torrent:/i.test(s.source) && !isNetworkSource(s.source)) {
    return ok(await coverNfo({ path: s.source }).catch(() => null));
  }
  return null;
}

type Resolved =
  | { state: 'match'; details: CoverDetails | CoverItem; posterOnly: boolean }
  | { state: 'ask'; details: CoverDetails | CoverItem }
  | { state: 'none' };

/// How many of the search's answers are read in detail: the length decides between them.
const DETAILED = 3;

/**
 * Search, read the likeliest few in detail (a film's runtime, a series' season), and decide. An
 * episode numbered through its series needs no details: its season is not known anyway. A details
 * request the service throttled past the retries ends the lookup undecided: a candidate without its
 * runtime would skip the length's veto.
 */
async function resolve(s: Subject, q: ParsedName, rejected: ReadonlySet<string>, check: () => void): Promise<Resolved> {
  const kind = q.tv ? 'tv' : 'movie';
  const found = await search(s, kind, q.title);
  const likely = found
    .filter((c) => !rejected.has(candidateKey(c)))
    .map((c) => ({ c, t: Math.max(titleSimilarity(q.title, c.title), titleSimilarity(q.title, c.original_title)) }))
    .filter((x) => x.t >= 0.5)
    .slice(0, DETAILED)
    .map((x) => x.c);
  if (!likely.length) return { state: 'none' };
  const season = kind === 'tv' && q.absolute === null ? q.season : null;
  const read: (CoverDetails | CoverItem)[] = [];
  /// Candidates whose details failed: their length was not compared, so they are never taken unasked.
  const unread = new Set<string>();
  for (const c of likely) {
    if (kind === 'tv' && q.absolute !== null) {
      read.push(c);
      continue;
    }
    check();
    read.push(
      await details(s, c.kind, c.id, season).catch((e) => {
        if (throttled(e)) throw e;
        unread.add(candidateKey(c));
        return c;
      }),
    );
  }
  const candidates: Candidate[] = read.map((d) => ({
    kind: d.kind,
    id: d.id,
    title: d.title,
    original_title: d.original_title,
    year: d.year,
    runtime: 'runtime' in d ? d.runtime : null,
    episode_runtime: 'episode_runtime' in d ? d.episode_runtime : null,
    episodes: 'episodes' in d && d.episodes ? d.episodes.map((e) => ({ number: e.number, runtime: e.runtime })) : 'episodes' in d && season !== null ? [] : null,
  }));
  const verdict = decide(q, s.dur, candidates, rejected);
  if (verdict.state === 'none') return verdict;
  const picked = read.find((d) => d.kind === verdict.pick.kind && d.id === verdict.pick.id)!;
  // A file whose length could not be compared with the answer's is asked about, not matched.
  if (verdict.state === 'match' && s.dur > 0 && unread.has(candidateKey(picked))) return { state: 'ask', details: picked };
  return verdict.state === 'match' ? { state: 'match', details: picked, posterOnly: verdict.posterOnly } : { state: 'ask', details: picked };
}

// ---- When lookups are made -------------------------------------------------

/// When this run began: a torrent remembered after it was added in this run.
const RUN_START = Date.now();

/** A file entered the history: look it up, unless what it belongs to already was. */
function entered(path: string, dur: number) {
  if (!coversOn()) return;
  const item = { id: sourceId(path), path, dur };
  enqueue(subjectOfItem(item));
}

/** The torrents on the start screen that were added in this run: each looked up once, by its name. */
export function coverRowsEntered(rows: readonly TorrentRow[]) {
  if (!coversOn()) return;
  for (const row of rows) {
    if (!row.info_hash || !row.known || row.known.at < RUN_START) continue;
    enqueue(subjectOfTorrent(row.info_hash, row.name));
  }
}

/// How many cards a yes looks up at once: the newest of the list, which is what the screen shows.
const BACKFILL_FILES = 40;
const BACKFILL_TORRENTS = 20;

/**
 * Look up what the start screen already holds: when the viewer has just said yes, here or in the
 * settings. The newest files first, each series and each torrent once. Not what the folders chosen for
 * the screen hide: a name is sent for a card, and those have none.
 */
export function backfillCovers() {
  if (!coversOn() || !history.prefs.enabled) return;
  const seen = new Set<string>();
  let files = 0;
  for (const item of shownOnHome(history.recent).sort((a, b) => (b.seen ?? b.ts) - (a.seen ?? a.ts))) {
    const s = subjectOfItem(item);
    if (seen.has(s.scope)) continue;
    seen.add(s.scope);
    enqueue(s);
    if (++files >= BACKFILL_FILES) break;
  }
  for (const t of rememberedTorrents()
    .sort((a, b) => b.at - a.at)
    .slice(0, BACKFILL_TORRENTS)) {
    const s = subjectOfTorrent(t.infoHash, t.name);
    if (!seen.has(s.scope)) enqueue(s);
  }
}

/**
 * What was kept from TMDB long ago, read again for the cards the start screen has: only entries
 * already found (`dueRenewal`), so nothing new is looked up because the player started, and by their
 * id, so no name is sent. What is too old to keep goes first, the lookup switched off or not.
 */
export function renewCovers() {
  dropOldContent();
  if (!coversOn() || !history.prefs.enabled) return;
  const kept = readCovers();
  if (!Object.values(kept).some((e) => dueRenewal(e))) return;
  const seen = new Set<string>();
  const subjects = [...history.recent.map(subjectOfItem), ...rememberedTorrents().map((r) => subjectOfTorrent(r.infoHash, r.name))];
  for (const s of subjects) {
    if (seen.has(s.scope) || !dueRenewal(kept[s.scope])) continue;
    seen.add(s.scope);
    enqueue(s);
  }
}

/**
 * A subtitle search matched the playing file by its hash, and OpenSubtitles names its TMDB title:
 * the cover takes it without a search of its own. Only a hash match counts — a title match says what
 * was searched for, not what the file is.
 */
export function noteSubtitleMatch(path: string, dur: number, hit: { hash_match: boolean; tmdb_id?: number | null; parent_tmdb_id?: number | null; feature_type?: string }) {
  if (!hit.hash_match) return;
  const series = hit.feature_type === 'Episode' || hit.feature_type === 'Tvshow';
  const id = series ? hit.parent_tmdb_id || (hit.feature_type === 'Tvshow' ? hit.tmdb_id : null) : hit.tmdb_id;
  if (!id) return;
  const subject = subjectOfItem({ id: sourceId(path), path, dur });
  const old = readCovers()[subject.scope];
  const named = { kind: series ? ('tv' as const) : ('movie' as const), id };
  // What the viewer said: sure already, not to be looked up, or not this title ("Wrong cover").
  if (old?.sure || old?.state === 'off' || formerOff(subject) || seriesOff(subject.scope, subject.former) || rejectedFor(subject, old).has(candidateKey(named))) return;
  exact.set(subject.scope, named);
  if (coversOn()) enqueue(subject, true);
}

// ---- What the viewer says --------------------------------------------------

/** "Wrong cover": what it was is remembered as what it is not, and the card loses its cover. */
export function rejectCover(scope: string, name: string) {
  const old = readCovers()[scope];
  if (!old?.kind || !old.id) return;
  const key = candidateKey({ kind: old.kind, id: old.id });
  const written = Date.now();
  if (!writeCover(scope, () => ({ ts: written, state: 'none', rejected: [...new Set([...(old.rejected ?? []), key])] }))) return;
  covers.rev++;
  offerUndo(name, scope, old, written);
}

let undoTimer: ReturnType<typeof setTimeout> | undefined;
/// As long as a removal from the history can be taken back.
const UNDO_MS = 8000;

function offerUndo(name: string, scope: string, entry: CoverEntry, written: number) {
  // One offer at a time, the last one's: both plates stand in the same place.
  forgetUndo();
  clearTimeout(undoTimer);
  covers.undo = { name, scope, entry, written };
  undoTimer = setTimeout(() => (covers.undo = null), UNDO_MS);
}

function forgetCoverUndo() {
  clearTimeout(undoTimer);
  covers.undo = null;
}

/**
 * Put back what "Wrong cover" took, only over the entry it wrote: a clear, a purge or a forget since
 * then took that entry (and, through `onStoresDropped`, this offer), and what it erased stays erased.
 */
export function undoCover() {
  const u = covers.undo;
  if (!u) return;
  forgetCoverUndo();
  writeCover(u.scope, (now) => (now?.ts === u.written ? u.entry : (now ?? null)));
  covers.rev++;
}

/** "Yes" to the question on a card: the cover stays, and is not asked about again. */
export function confirmCover(scope: string) {
  writeCover(scope, (old) => (old && old.state === 'ask' ? { ...old, state: 'match', sure: true, ts: Date.now() } : old ?? null));
  covers.rev++;
}

/** "No" to the question on a card: remembered as a rejection, with no way back needed. */
export function declineCover(scope: string) {
  const old = readCovers()[scope];
  if (!old?.kind || !old.id) return;
  const key = candidateKey({ kind: old.kind, id: old.id });
  writeCover(scope, () => ({ ts: Date.now(), state: 'none', rejected: [...new Set([...(old.rejected ?? []), key])] }));
  covers.rev++;
}

/** "Don't look up for this": nothing is asked about it again until the viewer takes it back. */
export function stopLookingUp(scope: string, off: boolean) {
  writeCover(scope, (old) => (off ? { ts: Date.now(), state: 'off', rejected: old?.rejected } : null));
  covers.rev++;
}

/** "Look up a cover again", after "Don't look up": the mark goes and the subject is looked up as new. */
export function lookAgain(s: Subject) {
  // The mark is here, or only where an older reading filed this card (`coverMenuOf`): what is here
  // then is a cover or a miss, and stays.
  if (readCovers()[s.scope]?.state === 'off') writeCover(s.scope, (old) => (old?.rejected?.length ? { ts: 0, state: 'none', rejected: old.rejected } : null));
  // And where an older reading filed the same mark for this card alone, or it would still hold;
  // its rejections stay, as they do here.
  const former = ownFormer(s);
  if (former) writeCover(former, (old) => (old?.state !== 'off' ? (old ?? null) : old.rejected?.length ? { ts: 0, state: 'none', rejected: old.rejected } : null));
  failed.delete(s.scope);
  covers.rev++;
  enqueue(s, false);
}

/** A title the viewer chose in "Find manually…": certain, with its season's episodes when it is a series. */
export async function pickCover(item: Pick<RecentItem, 'id' | 'path' | 'dur'> | null, scope: string, source: string, c: CoverItem, season: number | null) {
  const s: Subject = item ? subjectOfItem(item) : { scope, source, name: '', folders: [], bare: true, dur: 0, parsed: null };
  // The choice is made now: a clear while the gate is asked takes it too.
  const t = ticket();
  picking.add(scope);
  let d: CoverDetails | CoverItem;
  try {
    await manualAllowed(s);
    if (stale(scope, t)) return;
    d = await details(s, c.kind, c.id, c.kind === 'tv' ? season : null).catch(() => c);
  } finally {
    picking.delete(scope);
  }
  // The viewer's own choice, over a "Don't look up" too, and no longer among what it is not; but not
  // over a clear or a purge that came while its details were read.
  const key = candidateKey(c);
  if (!stale(scope, t)) writeCover(scope, (old) => matchEntry(d, { sure: true, posterOnly: false, rejected: old?.rejected?.filter((k) => k !== key) }, old));
  if (!covers.busy[scope] && !queue.some((q) => q.subject.scope === scope)) droppedAt.delete(scope);
  covers.rev++;
}

/**
 * A card was forgotten: the cover of a series it was, filed under its folder rather than under any
 * of its files, goes too when no card left is of that series. What the removal's undo puts back.
 */
function cardsForgotten(items: readonly RecentItem[]): (() => void) | void {
  // The removal's own offer takes the place of this one.
  forgetCoverUndo();
  const gone = new Set(items.map((i) => i.id));
  const scopes = new Set(items.map((i) => subjectOfItem(i).scope).filter((scope) => scope.includes('\n')));
  for (const other of history.recent) if (!gone.has(other.id)) scopes.delete(subjectOfItem(other).scope);
  if (!scopes.size) return;
  const now = ticket();
  const taken: [string, CoverEntry][] = [];
  for (const scope of scopes) {
    droppedAt.set(scope, now);
    const entry = readCovers()[scope];
    if (entry && writeCover(scope, () => null)) taken.push([scope, entry]);
  }
  if (!taken.length) return;
  covers.rev++;
  return () => {
    for (const [scope, entry] of taken) writeCover(scope, (now) => now ?? entry);
    covers.rev++;
  };
}

/** "Find manually…": the search, and each answer's length read for the comparison with the file. */
export async function searchManually(subject: Subject, kind: 'movie' | 'tv', text: string): Promise<CoverDetails[]> {
  await manualAllowed(subject);
  const found = await search(subject, kind, text);
  const season = kind === 'tv' ? seasonWanted(subject) : null;
  const out: CoverDetails[] = [];
  for (const c of found.slice(0, 6)) {
    out.push(
      await details(subject, c.kind, c.id, season).catch(() => ({ ...c, runtime: null, episode_runtime: null, season: null, episodes: null })),
    );
  }
  return out;
}

/** Whether the cover lookup is busy with this scope (for a card that wants to say so). */
export function coverBusy(scope: string): boolean {
  return !!covers.busy[scope];
}

onEntered(entered);
onExactSubtitle(noteSubtitleMatch);
onCardsForgotten(cardsForgotten);
