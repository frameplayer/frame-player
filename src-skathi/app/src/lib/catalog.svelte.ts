/**
 * The catalog: finding something to watch, and the release that carries it. TMDB says *what*,
 * through our own proxy (`services/tmdb`), which holds the key; the viewer's own Torznab server (a
 * Jackett or a Prowlarr) says *where from*, and **the player ships with none**. Both calls are made
 * in the host (`catalog.rs`), for the `User-Agent` and to keep an arbitrary user-supplied host out
 * of the page's fetch surface.
 *
 * A chosen release is a magnet and goes through `openTorrent` like any other: nothing here touches
 * the torrent client. Clearing the proxy's address restores its default; the catalog has a switch
 * of its own. → docs/rules/catalog.md
 */

import { catalogConfig, catalogDetails, catalogFindUpdate, catalogReady, catalogReleases, catalogSearch, catalogTorrent, catalogTrending, coverAllow } from '$host/catalog';

import { locale, t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { latest } from './latest';
import { openUpdateDialog, opening, openTorrent } from './open.svelte';
import { type CatalogOrigin, type ProbeResult, ProbeError, probeTorrentTracks, torrentFailureText, type RememberedTorrent } from './torrent.svelte';
import { type CatalogArt, pickCatalogArt } from './torrent/catalog-art';
import { player } from './player.svelte';
import { magnetFor, isBareMagnet } from './source';
import { preferred, viaMirror } from './mirror';
import { matchNamed, type NamedTitle } from './catalog-match';

/// None is compiled in; see `suggested`.
export const DEFAULT_INDEXER = '';

/// What the empty field shows: Jackett's own aggregate endpoint at its default port on this
/// machine, deliberately not an address anybody runs for others.
export const INDEXER_EXAMPLE = 'http://localhost:9117/api/v2.0/indexers/all/results/torznab';

/**
 * The configuration document. A static file on the update host rather than an endpoint of the
 * metadata proxy, so that what has to be changeable quickly does not depend on that service being
 * up. Not a setting: it only fills a gap for viewers who have set nothing.
 */
const CONFIG_URL = 'https://updates.frameplayer.app/catalog.json';

/**
 * Our own TMDB proxy (`services/tmdb`), which holds the API key: the player carries none
 * (`catalog.rs` says why). A default, for self-hosting is a setting.
 */
export const DEFAULT_TMDB = 'https://tmdb.frameplayer.app';

/**
 * TMDB's own image CDN, tried first for every poster: it is closer to the viewer, and a grid of
 * twenty posters is ~800 KB against ~25 KB of JSON.
 */
const TMDB_CDN = 'https://image.tmdb.org/t/p';

/// Covers the ~150px cards on a 2× display.
const POSTER_SIZE = 'w342';

/**
 * The title's own page on TMDB, in the interface's language (the host's `tmdb_lang` mapping), for
 * the viewer's browser.
 */
export function tmdbPageUrl(item: Pick<CatalogItem, 'kind' | 'id'>): string {
  const lang = ({ ru: 'ru-RU', zh: 'zh-CN', en: 'en-US' } as Record<string, string>)[locale()] ?? 'en-US';
  return `https://www.themoviedb.org/${item.kind}/${item.id}?language=${lang}`;
}

const INDEXER_KEY = 'frameplayer.indexer';
/// The Torznab server's API key, beside the address rather than inside it, as Jackett and Prowlarr
/// show it.
const INDEXER_APIKEY = 'frameplayer.indexerApiKey';
const TMDB_KEY = 'frameplayer.tmdb';
const ENABLED_KEY = 'frameplayer.catalog';
/// Whether TMDB's CDN was reachable last time, so a viewer behind a block pays the discovery once.
const CDN_KEY = 'frameplayer.tmdbCdn';
/// The cover lookup's switch (`lib/covers/`): `on`, `off`, or absent while the viewer has not
/// answered.
const COVERS_KEY = 'frameplayer.coverLookup';
const SORT_KEY = 'frameplayer.releaseSort';
const FLOOR_KEY = 'frameplayer.releaseFloor';
const DEAD_KEY = 'frameplayer.releaseHideDead';

export interface CatalogItem {
  kind: 'movie' | 'tv';
  id: number;
  title: string;
  original_title: string;
  year: number | null;
  poster: string | null;
  /// A wide still of the title, the same kind of path as `poster`. Absent from older cached
  /// entries.
  backdrop?: string | null;
  overview: string;
  rating: number;
}

export interface CatalogDetails extends CatalogItem {
  seasons: number[];
  runtime: number | null;
  genres: string[];
  /// The age rating as written in the interface language's country, else the US ("16+", "R").
  certification?: string | null;
}

/// Never persisted: see `suggested`.
export interface CatalogConfig {
  indexer: string;
  disabled: boolean;
  notice: string;
  /// The document was read; false for the default every failure answers with.
  read?: boolean;
}

export interface Release {
  title: string;
  tracker: string;
  size: number;
  seeders: number;
  peers: number;
  quality: number;
  video_type: string;
  voices: string[];
  seasons: number[];
  /// Empty when the server named no hash; `torrent` is the way in then.
  magnet: string;
  /// A `.torrent` link from a Torznab server. May carry its key, so it is fetched once
  /// (`releaseSource`) and never stored.
  torrent: string;
  created: string;
  url: string;
}

/**
 * "Searching" and "found nothing" are different things to a viewer, and the panel has to say which.
 */
export type CatalogPhase = 'idle' | 'loading' | 'ready' | 'failed';

export type ReleaseTracks =
  | { phase: 'loading' }
  | { phase: 'ready'; result: ProbeResult }
  | { phase: 'failed'; error: string };

/**
 * How the release list is ordered: `quality` the best copy, `seeders` the copy that will actually
 * download, `size` the whole season rather than one episode. Size is the only sign of a pack that
 * every source fills in: few titles carry an episode range.
 */
export type ReleaseSort = 'quality' | 'seeders' | 'size';

/// `0` is no floor. A release whose quality could not be read (`0`) is shown only without a floor,
/// or an unknown would pass as what the viewer asked for.
export type QualityFloor = 0 | 720 | 1080 | 2160;

function readSort(): ReleaseSort {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return v === 'seeders' || v === 'size' ? v : 'quality';
  } catch {
    return 'quality';
  }
}

export function setReleaseSort(next: ReleaseSort) {
  catalog.sort = next;
  try {
    if (next === 'quality') localStorage.removeItem(SORT_KEY);
    else localStorage.setItem(SORT_KEY, next);
  } catch {
  }
}

function readFloor(): QualityFloor {
  try {
    const v = Number(localStorage.getItem(FLOOR_KEY));
    return v === 720 || v === 1080 || v === 2160 ? v : 0;
  } catch {
    return 0;
  }
}

export function setQualityFloor(next: QualityFloor) {
  catalog.floor = next;
  try {
    if (next === 0) localStorage.removeItem(FLOOR_KEY);
    else localStorage.setItem(FLOOR_KEY, String(next));
  } catch {
  }
}

export function setHideDead(on: boolean) {
  catalog.hideDead = on;
  try {
    if (on) localStorage.setItem(DEAD_KEY, 'on');
    else localStorage.removeItem(DEAD_KEY);
  } catch {
  }
}

function readHideDead(): boolean {
  try {
    return localStorage.getItem(DEAD_KEY) === 'on';
  } catch {
    return false;
  }
}

class Catalog {
  /**
   * Whether the catalog is offered at all. On by default; the switch is there because this is the
   * one surface that tells a third party what somebody is *looking for*. Reactive, since the start
   * screen's button comes and goes with it.
   */
  enabled = $state(readEnabled());

  /// Here rather than in `overlays`: it belongs to the flow that opens things, and `closeTopmost`
  /// reaches for it.
  open = $state(false);

  /// A metadata proxy answered, so there are posters and descriptions. Without one the panel
  /// searches the indexer by the typed text.
  hasMeta = $state(true);

  /// Posters load straight from TMDB's CDN. Flipped by the first image that fails.
  cdnDirect = $state(readCdn());

  /**
   * Where the metadata service suggests looking, when the viewer has not said. **In memory only**:
   * cached on disk it would pin whatever it happened to be the first time.
   */
  suggested = $state('');

  /// The viewer's own address, mirrored so that the panel can tell "nothing to ask" from "found
  /// nothing", and notices the settings sheet above it filling the field in.
  ownIndexer = $state(indexerUrl());

  hasIndexer = $derived(Boolean(this.ownIndexer || this.suggested));

  /// The service reports the catalog as unavailable, with an optional sentence saying why.
  suppressed = $state(false);
  suppressedNotice = $state('');
  /// The service's configuration and `hasMeta` have been read this run. Until then both are
  /// defaults, not answers, so nothing is asked of the metadata service in the background
  /// (`lookUpOriginArt`).
  configRead = $state(false);

  /// The cover lookup's switch: the start screen's cards look up which film or series a file or a
  /// torrent is by its name (`lib/covers/`). Off until the viewer says yes, and effective only
  /// through `coversOn`. Null: not answered yet, which the home screen's one question waits for.
  coverLookup = $state<'on' | 'off' | null>(readCoverLookup());

  query = $state('');
  results = $state<CatalogItem[]>([]);
  /// Shown while the query is empty: fetched once per session.
  trending = $state<CatalogItem[]>([]);
  phase = $state<CatalogPhase>('idle');
  error = $state<string | null>(null);

  picked = $state<CatalogDetails | null>(null);
  /// The panel was raised at this title from outside (`openNamedTitle`): leaving the title's page
  /// leaves the panel.
  direct = $state(false);
  /// Which season the release list is filtered to. Null for a film; a series starts at its first
  /// season, since packs mixed with nine per-episode lists are unreadable.
  season = $state<number | null>(null);

  releases = $state<Release[]>([]);
  releasePhase = $state<CatalogPhase>('idle');
  releaseError = $state<string | null>(null);

  /// A release is being handed to the torrent client: resolving a magnet is a DHT lookup, and the
  /// row would look untouched for a second or more.
  starting = $state<string | null>(null);

  /// The torrent whose update is being looked for: a second click cannot start a parallel lookup.
  checking = $state<string | null>(null);

  /// The releases whose tracks were asked for, by `releaseKey`. For this title only (`closeTitle`
  /// empties it), and never stored.
  tracks = $state<Record<string, ReleaseTracks>>({});

  sort = $state<ReleaseSort>(readSort());

  /// The lowest quality worth listing, and whether unseeded releases are shown at all.
  floor = $state<QualityFloor>(readFloor());
  hideDead = $state(readHideDead());

  /** What survives the filters, before ordering. */
  visibleReleases = $derived(
    this.releases.filter(
      (r) => (!this.floor || r.quality >= this.floor) && (!this.hideDead || r.seeders > 0),
    ),
  );

  /// How many releases the filters removed: an empty list under a filter must not read as an empty
  /// answer from the indexer.
  filteredOut = $derived(this.releases.length - this.visibleReleases.length);

  shown = $derived(this.query.trim() ? this.results : this.trending);

  /**
   * The release list in the chosen order. It can only re-order what the host sent, the top
   * `MAX_RELEASES` by quality, and that cap does bind on a popular title: "by seeders" is the best
   * of those, not of everything the indexer has.
   */
  sortedReleases = $derived.by(() => {
    const rows = this.visibleReleases;
    // Already in quality order from Rust, so the common case copies nothing.
    if (this.sort === 'quality') return rows;
    // A copy, never a sort in place: mutating the `$state` array from inside a `$derived` is a
    // write during a read, and re-runs forever.
    if (this.sort === 'seeders') {
      return [...rows].sort(
        (a, b) => b.seeders - a.seeders || b.quality - a.quality || b.size - a.size,
      );
    }
    // **A dead release still sinks**: the largest thing in the list is routinely one nobody is
    // seeding.
    return [...rows].sort(
      (a, b) =>
        Number(b.seeders > 0) - Number(a.seeders > 0) ||
        b.size - a.size ||
        b.seeders - a.seeders,
    );
  });
}

export const catalog = new Catalog();

function readCoverLookup(): 'on' | 'off' | null {
  try {
    const v = localStorage.getItem(COVERS_KEY);
    return v === 'on' || v === 'off' ? v : null;
  } catch {
    return null;
  }
}

/**
 * Whether the cover lookup may send anything now, as far as its switches go. The privacy rules are
 * asked per source on top of this, here and again in the host (`covers.rs`).
 */
export function coversOn(): boolean {
  return catalog.enabled && !catalog.suppressed && catalog.coverLookup === 'on';
}

/**
 * Hand the host its copy of `coversOn`, the gate it checks at the point a request leaves, which
 * starts closed. Called whenever one of the three changes, and once at start.
 */
export function syncCoverGate() {
  coverAllow({ on: coversOn() });
}

export function setCoverLookup(on: boolean) {
  catalog.coverLookup = on ? 'on' : 'off';
  try {
    localStorage.setItem(COVERS_KEY, catalog.coverLookup);
  } catch {
    // not critical: the question is asked again next launch
  }
  syncCoverGate();
}

syncCoverGate();

/// Only the newest search may write.
const searches = latest();
/** A search of the viewer's was on its way when the panel closed. */
let searchCut = false;
const releaseReads = latest();

/// The words in the field are not the viewer's own (`openNamedTitle`): the next opening of the
/// panel by itself starts without them.
let foreignQuery = false;
/// What whoever raised the panel at a title wants done when a release of it is handed to the
/// torrent client: their own sheet under this one has to go too.
let onHandedOver: (() => void) | null = null;

// ---- The setting ----------------------------------------------------------

export function indexerUrl(): string {
  try {
    return localStorage.getItem(INDEXER_KEY) ?? DEFAULT_INDEXER;
  } catch {
    return DEFAULT_INDEXER;
  }
}

/**
 * Where releases are actually looked for. The viewer's own setting always wins; the service's
 * suggestion only fills a gap.
 */
export function effectiveIndexer(): string {
  return catalog.ownIndexer || catalog.suggested;
}

export function setIndexerUrl(url: string) {
  const clean = url.trim().replace(/\/+$/, '');
  catalog.ownIndexer = clean;
  try {
    if (clean) localStorage.setItem(INDEXER_KEY, clean);
    else localStorage.removeItem(INDEXER_KEY);
  } catch {
  }
}

export function indexerApiKey(): string {
  try {
    return localStorage.getItem(INDEXER_APIKEY) ?? '';
  } catch {
    return '';
  }
}

export function setIndexerApiKey(key: string) {
  try {
    const clean = key.trim();
    if (clean) localStorage.setItem(INDEXER_APIKEY, clean);
    else localStorage.removeItem(INDEXER_APIKEY);
  } catch {
  }
}

export function tmdbUrl(): string {
  try {
    return localStorage.getItem(TMDB_KEY) ?? DEFAULT_TMDB;
  } catch {
    return DEFAULT_TMDB;
  }
}

export function setTmdbUrl(url: string) {
  posterProxy = '';
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) localStorage.setItem(TMDB_KEY, clean);
    else localStorage.removeItem(TMDB_KEY);
  } catch {
  }
}

// ---- Posters --------------------------------------------------------------

/**
 * Where a poster comes from: TMDB's CDN until an image fails to load, which is what a blocked CDN
 * looks like from here, and then the proxy. **Trying is the measurement; an IP address is only a
 * guess about it.** The verdict is remembered.
 */
function readCdn(): boolean {
  try {
    return localStorage.getItem(CDN_KEY) !== 'blocked';
  } catch {
    return true;
  }
}

/**
 * The proxy's name posters are fetched by, as the last call to it left the choice (`viaProxy`); ''
 * until there was one, or after the address changed. Reactive, which `mirror.ts`'s memory is not:
 * `<img>` tags already drawn must follow a move to the other name, since an image that fails
 * through the proxy is not retried (`notePosterFailed`).
 */
let posterProxy = $state('');

/** A call to the metadata proxy by both its names (`mirror.ts`); the posters follow the one that
 *  goes first now. */
async function viaProxy<T>(call: (proxy: string) => Promise<T>, retry?: (error: unknown) => boolean): Promise<T> {
  try {
    return await viaMirror(tmdbUrl(), call, retry);
  } finally {
    posterProxy = preferred(tmdbUrl());
  }
}

export function posterUrl(path: string | null): string | null {
  if (!path) return null;
  if (catalog.cdnDirect) return `${TMDB_CDN}/${POSTER_SIZE}${path}`;
  return `${posterProxy || preferred(tmdbUrl())}/img/${POSTER_SIZE}${path}`;
}

/// TMDB's poster renderings, narrowest first: `posterAt` takes the first at least as wide as asked.
const POSTER_SIZES = [92, 154, 185, 342, 500] as const;

/**
 * A poster's URL for a picture `px` device pixels wide, by the same choice of base as `posterUrl`.
 */
export function posterAt(path: string | null | undefined, px: number): string | null {
  if (!path) return null;
  const size = `w${POSTER_SIZES.find((w) => w >= px) ?? 500}`;
  if (catalog.cdnDirect) return `${TMDB_CDN}/${size}${path}`;
  return `${posterProxy || preferred(tmdbUrl())}/img/${size}${path}`;
}

/** For a background caller (the cover lookup), by both names as the panel's calls are. */
export function askMetadata<T>(call: (proxy: string) => Promise<T>): Promise<T> {
  return viaProxy(call, networkFailure);
}

/// A torrent's card draws its picture about 380 px wide, twice that on a 2× display.
const BACKDROP_SIZE = 'w780';

export function backdropUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (catalog.cdnDirect) return `${TMDB_CDN}/${BACKDROP_SIZE}${path}`;
  return `${posterProxy || preferred(tmdbUrl())}/img/${BACKDROP_SIZE}${path}`;
}

/**
 * The same image through the proxy, for a CDN address that failed to load; null for one that was
 * not the CDN's. A single picture on screen would otherwise wait for `CDN_STRIKES` failures.
 */
export function proxiedImage(src: string): string | null {
  if (!src.startsWith(`${TMDB_CDN}/`)) return null;
  return `${posterProxy || preferred(tmdbUrl())}/img${src.slice(TMDB_CDN.length)}`;
}

/**
 * Whether the metadata service may be asked in the background now. A launch alone asks nothing: the
 * service's configuration is read when the panel first opens.
 */
export function canLookUpArt(): boolean {
  return catalog.enabled && catalog.configRead && !catalog.suppressed && catalog.hasMeta;
}

/**
 * The catalog's pictures for a torrent whose remembered origin has none: the title searched by its
 * original name, and the first result of the same kind and year (`pickCatalogArt`). Undefined when
 * the catalog cannot be asked now, so the caller may ask again another time.
 */
export async function lookUpOriginArt(origin: CatalogOrigin): Promise<CatalogArt | undefined> {
  if (!canLookUpArt()) return undefined;
  const query = (origin.original || origin.title).trim();
  if (!query) return { poster: null, backdrop: null };
  try {
    const list = await viaProxy((proxy) => catalogSearch<CatalogItem[]>({ proxy, query, locale: locale() }), networkFailure);
    return pickCatalogArt(list, origin);
  } catch {
    return undefined;
  }
}

/**
 * How many posters must fail before the CDN is declared unreachable. An `<img>` cannot tell a
 * refused connection from a 404, which TMDB's CDN answers for a path that has gone away: a blocked
 * CDN fails every image in a grid of twenty, a stale path fails one.
 */
const CDN_STRIKES = 3;
let cdnFailures = 0;

/** Resets the strike count, so stray 404s do not add up to a false verdict over a long session. */
export function notePosterOk() {
  cdnFailures = 0;
}

/**
 * After the verdict a failure is the proxy's and not the CDN's: flipping back would put the two in
 * a loop.
 */
export function notePosterFailed() {
  if (!catalog.cdnDirect) return;
  if (++cdnFailures < CDN_STRIKES) return;
  catalog.cdnDirect = false;
  try {
    localStorage.setItem(CDN_KEY, 'blocked');
  } catch {
  }
}

/**
 * **The stored value is the refusal, not the consent**: an absent key means on, `off` is the only
 * thing written now, and an older profile's `on` still reads as enabled.
 */
function readEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setCatalogEnabled(on: boolean) {
  catalog.enabled = on;
  try {
    if (on) localStorage.removeItem(ENABLED_KEY);
    else localStorage.setItem(ENABLED_KEY, 'off');
  } catch {
  }
  if (!on) catalog.open = false;
  syncCoverGate();
}

// ---- Browsing -------------------------------------------------------------

/**
 * Raise the panel. The trending list is fetched here and not at startup: nothing may leave this
 * machine because the player was launched. It is cached for the session.
 */
export async function openCatalog() {
  catalog.open = true;
  catalog.picked = null;
  catalog.direct = false;
  onHandedOver = null;
  catalog.tracks = {};
  catalog.releases = [];
  catalog.releasePhase = 'idle';
  if (foreignQuery) {
    foreignQuery = false;
    catalog.query = '';
    catalog.results = [];
    catalog.phase = 'idle';
  }

  // **Set before the first `await`**: `idle` draws the "start typing" placeholder, and the requests
  // below can take seconds. Only when there is nothing to show yet: a reopened panel draws what it
  // has.
  if (!catalog.trending.length && !catalog.query.trim()) catalog.phase = 'loading';

  // Before the first wait, on every branch: a title looked up for a plugin (`openNamedTitle`) and
  // still on its way does not replace the panel the viewer opened themselves.
  const run = searches.begin();
  await readService();
  // A search that closing the panel cut short is asked again for the query it left.
  if (searchCut) {
    searchCut = false;
    if (!run.stale && catalog.query.trim()) {
      void runSearch();
      return;
    }
  }
  // A search typed meanwhile makes this run stale, and the trending list is still wanted for when
  // the query is cleared: only the phase is this run's to set.
  if (run.stale && (!catalog.hasMeta || catalog.trending.length)) return;
  if (!catalog.hasMeta || catalog.trending.length) {
    // Nothing is loading on either branch, and the phase set above would leave the skeletons up for
    // good.
    catalog.phase = 'ready';
    return;
  }
  if (!run.stale) catalog.phase = 'loading';
  try {
    const list = await viaProxy(
      (proxy) => catalogTrending<CatalogItem[]>({ proxy, locale: locale() }),
      networkFailure,
    );
    catalog.trending = list;
    if (run.stale) return;
    catalog.phase = 'ready';
  } catch (e) {
    if (run.stale) return;
    catalog.phase = 'failed';
    catalog.error = describe(e);
  }
}

async function readService() {
  // Asked on **every** opening: a configuration change has to reach a player that is already
  // running. The service caches its own reply.
  await readCatalogConfig();
}

/**
 * Raise the panel at one title that something outside the catalog named (a plugin's list). The name
 * is looked up as a typed query is, the name the film was made under first, being the one fewest
 * other films share, and the answer that *is* the named title (`matchNamed`) is opened.
 *
 * **The panel comes up only once the lookup has an answer**, on the title's page; until then the
 * caller shows the press as pending. When no answer is that title it comes up on what was found,
 * with the words in its field: a wrong film's releases shown with confidence would be worse.
 *
 * `still` is asked before the panel comes up: the viewer may have left the place they pressed in.
 * `played` is called when a release is handed to the torrent client, so that the caller's own sheet
 * goes.
 */
export async function openNamedTitle(named: NamedTitle, arrival: { played?: () => void; still?: () => boolean } = {}) {
  const names = [...new Set([named.original.trim(), named.title.trim()].filter(Boolean))];
  if (!names.length) return;
  const run = searches.begin();
  // The catalog may be switched off meanwhile: nothing is asked or raised from then on.
  const wanted = () => !run.stale && catalog.enabled && (arrival.still?.() ?? true);

  /// Never with a page of the viewer's own behind it.
  const raise = (query: string) => {
    catalog.picked = null;
    catalog.direct = false;
    catalog.season = null;
    catalog.tracks = {};
    catalog.releases = [];
    catalog.releasePhase = 'idle';
    catalog.query = query;
    catalog.results = [];
    catalog.error = null;
    foreignQuery = true;
    onHandedOver = arrival.played ?? null;
  };

  await readService();
  if (!wanted()) return;
  // Without the metadata service there are no titles to match: the name goes to the release search
  // as typed words do. A catalog the service has stopped says so itself.
  if (catalog.suppressed || !catalog.hasMeta) {
    raise(names[0]);
    catalog.phase = 'ready';
    catalog.open = true;
    if (!catalog.suppressed) await runSearch();
    return;
  }

  let shown: CatalogItem[] = [];
  let query = names[0];
  let match: CatalogItem | null = null;
  try {
    for (const name of names) {
      const list = await viaProxy(
        (proxy) => catalogSearch<CatalogItem[]>({ proxy, query: name, locale: locale() }),
        networkFailure,
      );
      if (!wanted()) return;
      match = matchNamed(list, named);
      // What the viewer is left with when nothing matches: the first name's answers, or the first
      // that had any.
      if (match || !shown.length) {
        shown = list;
        query = name;
      }
      if (match) break;
    }
  } catch (e) {
    if (!wanted()) return;
    raise(names[0]);
    catalog.phase = 'failed';
    catalog.error = describe(e);
    catalog.open = true;
    return;
  }
  if (!wanted()) return;
  raise(query);
  catalog.results = shown;
  catalog.phase = 'ready';
  if (match) {
    catalog.direct = true;
    // Before the panel is up, so the first thing drawn is the page: `pickTitle` puts the title in
    // place before it asks for anything.
    void pickTitle(match);
  }
  catalog.open = true;
}

/// Shared by the panel and the cover lookup.
let configReading: Promise<void> | null = null;

/**
 * Read the service's configuration and whether the metadata proxy answers: `suppressed`,
 * `suggested`, `hasMeta`, then `configRead`. On every opening of the panel, and once a run before
 * the cover lookup's first request (`ensureCatalogConfig`), which a viewer's play started, never a
 * launch.
 */
function readCatalogConfig(): Promise<void> {
  configReading ??= readConfigNow().finally(() => (configReading = null));
  return configReading;
}

/** For a caller in the background; answers whether asking is allowed. */
export async function ensureCatalogConfig(): Promise<boolean> {
  // A read that failed is tried again after a while, not before every lookup of a queue.
  if (!catalog.configRead && Date.now() - configTried > 10 * 60_000) {
    configTried = Date.now();
    await readCatalogConfig();
  }
  return canLookUpArt();
}
let configTried = 0;

async function readConfigNow() {
  const config = await catalogConfig<CatalogConfig>({ url: CONFIG_URL }).catch(
    () => null,
  );
  // Withdrawn before `suppressed` changes and given back only once the check below has answered:
  // the background lookups must not read a half-updated state.
  catalog.configRead = false;
  catalog.suggested = config?.indexer ?? '';
  catalog.suppressed = config?.disabled ?? false;
  catalog.suppressedNotice = config?.notice ?? '';

  // `/health` answers false rather than failing, so a false is what sends it to the mirror
  // (`mirror.ts`).
  catalog.hasMeta = await viaProxy(async (proxy) => {
    if (!(await catalogReady<boolean>({ proxy }))) throw new Error('unreachable');
    return true;
  }).catch(() => false);
  // Only an answer counts: a failed read leaves `suppressed` false, which is a default and not the
  // operator's word.
  catalog.configRead = !!config?.read;
  syncCoverGate();
}

/** Without the metadata service the raw text goes straight to the indexer. */
export async function runSearch() {
  const query = catalog.query.trim();
  if (!query) {
    catalog.results = [];
    catalog.phase = catalog.trending.length ? 'ready' : 'idle';
    return;
  }
  if (!catalog.hasMeta) {
    await loadReleases({ title: query, original: query, year: null, season: null });
    return;
  }
  const run = searches.begin();
  catalog.phase = 'loading';
  catalog.error = null;
  try {
    const list = await viaProxy(
      (proxy) => catalogSearch<CatalogItem[]>({ proxy, query, locale: locale() }),
      networkFailure,
    );
    if (run.stale) return;
    catalog.results = list;
    catalog.phase = 'ready';
  } catch (e) {
    if (run.stale) return;
    catalog.phase = 'failed';
    catalog.error = describe(e);
  }
}

/** Open one title's page: its details, and the releases for it. */
export async function pickTitle(item: CatalogItem) {
  const run = searches.begin();
  releaseReads.begin();
  catalog.picked = { ...item, seasons: [], runtime: null, genres: [] };
  catalog.tracks = {};
  catalog.releases = [];
  catalog.releasePhase = 'loading';
  try {
    const details = await viaProxy(
      (proxy) => catalogDetails<CatalogDetails>({ proxy, kind: item.kind, id: item.id, locale: locale() }),
      networkFailure,
    );
    if (run.stale) return;
    catalog.picked = details;
    catalog.season = details.seasons.length ? details.seasons[0] : null;
  } catch {
    if (run.stale) return;
    // Survivable: the grid row already carries everything the release lookup needs, and a series
    // only loses its season picker.
    catalog.season = null;
  }
  await loadReleases({
    title: catalog.picked?.title ?? item.title,
    original: catalog.picked?.original_title ?? item.original_title,
    year: catalog.picked?.year ?? item.year,
    season: catalog.season,
  });
}

export async function chooseSeason(season: number | null) {
  const picked = catalog.picked;
  if (!picked) return;
  catalog.season = season;
  await loadReleases({
    title: picked.title,
    original: picked.original_title,
    year: picked.year,
    season,
  });
}

async function loadReleases(args: {
  title: string;
  original: string;
  year: number | null;
  season: number | null;
}) {
  const run = releaseReads.begin();
  catalog.releaseError = null;
  // Nowhere to ask is not a failed search: the panel says what to set instead (`hasIndexer`).
  if (!catalog.hasIndexer) {
    catalog.releases = [];
    catalog.releasePhase = 'idle';
    return;
  }
  catalog.releasePhase = 'loading';
  try {
    const list = await catalogReleases<Release[]>({
      base: effectiveIndexer(),
      key: indexerApiKey(),
      title: args.title,
      originalTitle: args.original,
      year: args.year,
      season: args.season,
    });
    if (run.stale) return;
    catalog.releases = list;
    catalog.releasePhase = 'ready';
  } catch (e) {
    if (run.stale) return;
    catalog.releases = [];
    catalog.releasePhase = 'failed';
    catalog.releaseError = describe(e);
  }
}

/**
 * Ask again for the page that is open, after the release server's address was set from the settings
 * sheet.
 */
export async function reloadReleases() {
  const picked = catalog.picked;
  if (picked) {
    await chooseSeason(catalog.season);
    return;
  }
  if (!catalog.hasMeta && catalog.query.trim()) await runSearch();
}

/** The query and the results are kept, so that reopening is back where the viewer was. */
export function closeCatalog() {
  // A lookup still on its way does not bring the panel back. The viewer's own search that this cuts
  // short is run again at the next opening.
  if (catalog.phase === 'loading' && catalog.query.trim() && !foreignQuery) searchCut = true;
  searches.begin();
  catalog.open = false;
  catalog.direct = false;
  onHandedOver = null;
}

/// Back to the grid, or, from a title the panel was raised at (`direct`), out of the panel: there
/// is no grid of the viewer's behind it.
export function closeTitle() {
  const direct = catalog.direct;
  catalog.picked = null;
  catalog.releases = [];
  catalog.releasePhase = 'idle';
  catalog.season = null;
  catalog.tracks = {};
  if (direct) closeCatalog();
}

/** Play a chosen release: from the magnet on everything is `openTorrent`'s. */
export async function playRelease(release: Release, close: () => void) {
  if (catalog.starting) return;
  catalog.starting = releaseKey(release);
  // Read before the await: Back or another pick can change `catalog` while the release resolves,
  // and the torrent would be remembered under the wrong title.
  const picked = catalog.picked;
  const query = catalog.query;
  const season = catalog.season;
  const handedOver = onHandedOver;
  try {
    // Before the panel closes, so a link that fails leaves the viewer on the list.
    let source: string;
    try {
      source = await releaseSource(release);
    } catch (e) {
      showOsd(t('catalog.torrent_failed'), { sub: describe(e) });
      return;
    }
    close();
    handedOver?.();
    // **Raised before the magnet is handed over**: resolving one is a DHT lookup of 1.5 to 10
    // seconds on a cold torrent, over a start screen with nothing happening on it. The overlay also
    // prints peers and rate (`torrentLabel`).
    opening.busy = true;
    // What makes this torrent updatable later without anybody pasting a link.
    const newest = await openTorrent(source, {
      url: release.url,
      title: picked?.title ?? query,
      original: picked?.original_title ?? query,
      year: picked?.year ?? null,
      season,
      quality: release.quality,
      release: release.title,
      picked: !!picked,
      // Shown by the torrent's card until a frame of the film is kept (`catalogArt`). Without a
      // title picked they are nulls: an absent pair reads as an older origin and would send the
      // viewer's typed text to the metadata service later.
      poster: picked?.poster ?? null,
      backdrop: picked?.backdrop ?? null,
      // The start screen's cover takes the title by this, without a search.
      tmdb: picked ? { kind: picked.kind, id: picked.id } : null,
    });
    // A resolve that throws raises the link dialog, and neither `noteOpened` nor
    // `reportLoadFailure` clears this. Not while the torrent's own file is on its way
    // (`attempting`), and never once a newer open has begun: the plate is that one's.
    if (newest && (!player.hasFile || !opening.attempting)) opening.busy = false;
  } finally {
    catalog.starting = null;
  }
}

/**
 * Look for a newer release of a torrent already on disk. Asked for by a button, never in the
 * background: the indexer re-crawls a page rarely, and a check on every launch would be a request
 * per torrent to somebody else's service. The host tries the same page and the same release under
 * another. → docs/rules/catalog.md
 *
 * Null when there is nothing newer; throws only when the lookup itself failed: "no update" is an
 * answer and "could not ask" is not.
 */
export async function findTorrentUpdate(known: RememberedTorrent): Promise<Release | null> {
  const origin = known.origin;
  // A pasted magnet has no search to re-run: the caller falls back to the manual dialog.
  if (!origin) return null;
  return await catalogFindUpdate<Release | null>({
    base: effectiveIndexer(),
    key: indexerApiKey(),
    title: origin.title,
    originalTitle: origin.original,
    year: origin.year,
    season: origin.season,
    knownUrl: origin.url,
    knownHash: known.infoHash,
    knownName: origin.release,
    knownQuality: origin.quality,
  });
}

/**
 * The update button on a torrent row: look first, and on any other outcome than a find the manual
 * dialog. The update is never applied here: replacing a season's torrent re-checks every episode on
 * disk, so the viewer confirms in `openUpdateDialog`.
 */
export async function checkTorrentUpdate(known: RememberedTorrent) {
  if (catalog.checking) return;
  catalog.checking = known.infoHash;
  try {
    const found = await findTorrentUpdate(known);
    if (found) {
      showOsd(t('torrent.update_found'));
      openUpdateDialog(known, await releaseSource(found));
      return;
    }
    // Told apart: a torrent with no catalog origin was never searchable.
    showOsd(known.origin ? t('torrent.update_none') : t('torrent.update_manual'));
  } catch {
    showOsd(t('torrent.update_check_failed'));
  } finally {
    catalog.checking = null;
  }
  openUpdateDialog(known);
}

/// The release can only be looked for through the DHT, so the seeders it counts may not be found:
/// said on its row. A server's own `.torrent` link brings the trackers with it.
export function hasNoTrackers(r: Release): boolean {
  return !r.torrent && isBareMagnet(r.magnet);
}

export function releaseKey(r: Release): string {
  return r.magnet || r.torrent;
}

/**
 * A row's "Tracks": read the release's audio and subtitles from its main file, or fold them away.
 * Only on this click: it joins the release's swarm, which is the viewer's call to make. The torrent
 * half is `probeTorrentTracks`'s. A failed look is tried again by the next click.
 */
export async function toggleReleaseTracks(release: Release) {
  const key = releaseKey(release);
  const now = catalog.tracks[key];
  if (now?.phase === 'loading') return;
  if (now?.phase === 'ready') {
    folded.set(key, now.result);
    delete catalog.tracks[key];
    return;
  }
  const kept = folded.get(key);
  if (kept) {
    catalog.tracks[key] = { phase: 'ready', result: kept };
    return;
  }
  catalog.tracks[key] = { phase: 'loading' };
  const attempt = catalog.tracks[key];
  // The title the row belongs to, by identity: `pickTitle` replaces the object when the details
  // arrive. Closed or swapped meanwhile, the answer has no row to go to.
  const title = titleKey(catalog.picked);
  let shown: ReleaseTracks;
  // The link really asked: a release's download link can lead to another magnet than its own.
  let source = '';
  try {
    source = await releaseSource(release);
    shown = { phase: 'ready', result: await probeTorrentTracks(source) };
  } catch (e) {
    shown = { phase: 'failed', error: tracksFailure(e, source) };
  }
  // Only this attempt's own row state: `$state` keeps its own proxy of the object, and an attempt
  // started after this one (the title left and opened again) has another.
  if (titleKey(catalog.picked) === title && catalog.tracks[key] === attempt) catalog.tracks[key] = shown;
}

/// Answers folded away, by `releaseKey`, for the run: the next click shows them again at once.
const folded = new Map<string, ProbeResult>();

const titleKey = (picked: CatalogDetails | null) => (picked ? `${picked.kind}:${picked.id}` : null);

function tracksFailure(e: unknown, source: string): string {
  if (!(e instanceof ProbeError)) return t('catalog.torrent_failed');
  if (e.stage === 'add') return torrentFailureText(e.reason, source);
  if (e.reason === 'no_video') return t('torrent.no_video');
  if (e.reason === 'timeout') return t('catalog.tracks_timeout');
  return t('catalog.tracks_unreadable');
}

/**
 * The magnet a release opens with. A `.torrent` link is preferred even beside a magnet: fetching it
 * puts the metadata where `torrent_add` looks first, so there is no DHT lookup, and for a private
 * tracker it is the only way in. The link carries the server's key, so it is resolved here and only
 * the magnet travels on.
 */
async function releaseSource(r: Release): Promise<string> {
  if (r.torrent) {
    try {
      const got = await catalogTorrent<{
        magnet: string | null;
        info_hash: string | null;
        name: string | null;
      }>({ url: r.torrent });
      if (got.magnet) return got.magnet;
      if (got.info_hash) return magnetFor(got.info_hash, got.name ?? r.title);
    } catch (e) {
      if (!r.magnet) throw e;
      console.warn('[catalog] .torrent download failed, using the magnet:', e);
    }
  }
  if (!r.magnet) throw new Error('no_source');
  return r.magnet;
}

/**
 * Whether a failed call to the metadata proxy is the network's (worth the mirror) rather than the
 * proxy's own answer: an HTTP 4xx, or an address the player refuses, would be the same through the
 * other name.
 */
export function networkFailure(e: unknown): boolean {
  return !/http_4\d\d|no_proxy|bad_proxy|insecure_proxy/.test(String(e));
}

/** Turn a host error into a sentence: only those the viewer can act on are told apart. */
function describe(e: unknown): string {
  const raw = String(e);
  if (raw.includes('no_indexer')) return t('catalog.no_indexer');
  if (raw.includes('bad_indexer')) return t('catalog.bad_indexer');
  if (raw.includes('indexer_key')) return t('catalog.key_refused');
  if (raw.includes('indexer_not_found')) return t('catalog.indexer_not_found');
  // Before the bare `http_` below, which `indexer_http_` also contains.
  if (raw.includes('indexer_unreachable') || raw.includes('indexer_http_')) return t('catalog.indexer_down');
  if (raw.includes('no_proxy')) return t('catalog.no_proxy');
  // Two different mistakes in the same field: "this address cannot be used" and "fix the address".
  if (raw.includes('insecure_proxy')) return t('catalog.insecure_proxy');
  if (raw.includes('bad_proxy')) return t('catalog.bad_proxy');
  if (raw.includes('http_')) return t('catalog.unreachable');
  return t('catalog.failed');
}

/// A release's one-line summary: quality, dynamic range, size, dubs.
export function releaseTags(r: Release): string[] {
  const tags: string[] = [];
  if (r.quality > 0) tags.push(r.quality >= 2160 ? '4K' : `${r.quality}p`);
  const dynamic = r.video_type.toLowerCase();
  if (dynamic === 'hdr' || dynamic === 'dv') tags.push(dynamic.toUpperCase());
  return tags;
}
