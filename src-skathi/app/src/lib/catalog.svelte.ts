/**
 * The catalog: finding something to watch, and the release that carries it.
 *
 * Two questions with two answers, and keeping them apart is the design. TMDB
 * says *what* — posters, localized titles, how many seasons — and a release
 * search server says *where from*: trackers, quality, seeders, a magnet. That
 * server is the viewer's own — a Jackett or a Prowlarr, spoken to in Torznab —
 * and **the player ships with none**: until one is named, the panel is a
 * catalog of descriptions that says where the releases would come from. Both calls are
 * made in Rust (`catalog.rs`), for the `User-Agent` and to keep an arbitrary
 * user-supplied host out of the webview's fetch surface.
 *
 * **Metadata goes through our own proxy** (`services/tmdb`), which holds the
 * TMDB key — the player carries none. Posters are the exception and go straight
 * to TMDB's CDN wherever that works, which is most places and is where the
 * bandwidth actually is; see `posterUrl`.
 *
 * **This module composes rather than reimplements.** A chosen release is a
 * magnet, and a magnet already has one road into the player — `openTorrent`,
 * with its resolve, its file picker, its history and its queue. Nothing here
 * touches the torrent client.
 *
 * Both addresses are settings. The metadata proxy's has a default, and
 * clearing it restores that default rather than turning the feature off —
 * there is a separate switch for that. The release server's has none.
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

/// No indexer is compiled in. Where the catalog looks when the viewer has named
/// nowhere is asked for at runtime — see `suggested` and `catalog_config`.
export const DEFAULT_INDEXER = '';

/// What the empty field shows: the shape of a Torznab address, on this machine.
/// An example of *where to paste from* — Jackett's own aggregate endpoint at its
/// default port — and deliberately not an address anybody runs for others.
export const INDEXER_EXAMPLE = 'http://localhost:9117/api/v2.0/indexers/all/results/torznab';

/**
 * The configuration document, beside `latest.json` on the update host.
 *
 * A static file rather than an endpoint on the metadata proxy, deliberately: it
 * is then independent of whether that service is up, deployed or reachable, and
 * it sits on infrastructure the updater already depends on — so the one thing
 * that has to be changeable quickly does not inherit the availability of the
 * one thing that does the most work.
 *
 * Not a setting. The other three addresses are, because somebody self-hosting
 * has a reason to point them elsewhere; this one only ever fills a gap for
 * viewers who have set nothing, and a self-hoster sets their own indexer
 * instead.
 */
const CONFIG_URL = 'https://updates.frameplayer.app/catalog.json';

/**
 * Our own TMDB proxy (`services/tmdb`), which is where the API key lives.
 *
 * The player carries no TMDB key at all — see the note at the top of
 * `catalog.rs` for why that is a reading of their terms rather than caution.
 * Self-hosting is a setting, so this is a default and not a constant.
 */
export const DEFAULT_TMDB = 'https://tmdb.frameplayer.app';

/**
 * TMDB's own image CDN, tried first for every poster.
 *
 * **The cheapest byte is the one that does not go through us.** Their CDN is
 * closer to the viewer than any server of ours, and a grid of twenty posters is
 * ~800 KB against ~25 KB of JSON — so proxying images by default would be
 * paying for the expensive nine tenths of the traffic in order to serve the
 * minority who need it.
 */
const TMDB_CDN = 'https://image.tmdb.org/t/p';

/// w342 covers the ~150px cards on a 2× display; w500 doubles the bytes for
/// nothing on screen.
const POSTER_SIZE = 'w342';

/**
 * The title's own page on TMDB, in the interface's language (the host's `tmdb_lang` mapping): what
 * the poster of a title's page opens in the browser. The browser asks TMDB directly, as a link the
 * viewer followed, whatever the catalog's choice between the CDN and the proxy.
 */
export function tmdbPageUrl(item: Pick<CatalogItem, 'kind' | 'id'>): string {
  const lang = ({ ru: 'ru-RU', zh: 'zh-CN', en: 'en-US' } as Record<string, string>)[locale()] ?? 'en-US';
  return `https://www.themoviedb.org/${item.kind}/${item.id}?language=${lang}`;
}

const INDEXER_KEY = 'frameplayer.indexer';
/// The Torznab server's API key. Beside the address rather than inside it,
/// because that is how both Jackett and Prowlarr show it: the feed link in one
/// place, the key at the top of the dashboard or in the settings.
const INDEXER_APIKEY = 'frameplayer.indexerApiKey';
const TMDB_KEY = 'frameplayer.tmdb';
const ENABLED_KEY = 'frameplayer.catalog';
/// Whether TMDB's CDN was reachable last time. Remembered so a viewer behind a
/// block pays the discovery once rather than on every launch.
const CDN_KEY = 'frameplayer.tmdbCdn';
/// The cover lookup's switch (`lib/covers/`): `on`, `off`, or absent while the viewer has not
/// answered the home screen's question. A preference, about no video.
const COVERS_KEY = 'frameplayer.coverLookup';
const SORT_KEY = 'frameplayer.releaseSort';
const FLOOR_KEY = 'frameplayer.releaseFloor';
const DEAD_KEY = 'frameplayer.releaseHideDead';

/// One title as the catalog knows it.
export interface CatalogItem {
  kind: 'movie' | 'tv';
  id: number;
  title: string;
  original_title: string;
  year: number | null;
  poster: string | null;
  /// A wide still of the title (TMDB's backdrop), the same kind of path as `poster`. Absent from
  /// what an older build cached.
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

/// What the service suggests at runtime. Never persisted — see `suggested`.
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
  /// A `.torrent` link from a Torznab server. May carry its key, so it is
  /// fetched once (`releaseSource`) and never stored.
  torrent: string;
  created: string;
  url: string;
}

/**
 * Where the panel is. Three states rather than a boolean, because "searching"
 * and "found nothing" are different things to a viewer and the panel has to say
 * which — an empty grid with no explanation reads as the feature being broken.
 */
export type CatalogPhase = 'idle' | 'loading' | 'ready' | 'failed';

/** What a row's "Tracks" shows under it: reading, the streams, or why there are none. */
export type ReleaseTracks =
  | { phase: 'loading' }
  | { phase: 'ready'; result: ProbeResult }
  | { phase: 'failed'; error: string };

/**
 * How the release list is ordered.
 *
 * Three questions, not one ranking with three tie-breaks. `quality` answers
 * "the best copy", `seeders` answers "the copy that will actually download",
 * and `size` answers the one a season makes you ask: **which of these is the
 * whole thing rather than one episode.**
 *
 * That last one is why size is a first-class order rather than a tie-break. A
 * series comes back as a mixture of single-episode releases and packs, and the
 * only signal separating them that every source fills in is how big they are —
 * the episode-range markers a title may carry are written by a minority (31 of
 * 768 rows in one measured response). Combined with a quality floor it is a
 * precise instrument: "1080p and above, biggest first" is the whole-season
 * query, and it needs no field the indexer does not have.
 */
export type ReleaseSort = 'quality' | 'seeders' | 'size';

/// A floor on quality. `0` is no floor; the rest are the values the indexer
/// reports, and a release whose quality it could not read (`0`) is only ever
/// shown when there is no floor at all — filtering it in would let an unknown
/// masquerade as whatever the viewer asked for.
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
    // not critical: the choice simply will not survive a restart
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
    // not critical
  }
}

export function setHideDead(on: boolean) {
  catalog.hideDead = on;
  try {
    if (on) localStorage.setItem(DEAD_KEY, 'on');
    else localStorage.removeItem(DEAD_KEY);
  } catch {
    // not critical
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
   * Whether the catalog is offered at all.
   *
   * **On by default, with the switch kept.** It started off by default, on the
   * argument that this is the only surface in the player that tells a third
   * party what somebody is *looking for* rather than acting on a file they
   * already hold. That argument is still true and it is why the switch exists —
   * but it is an argument for a way out, not for hiding the feature from
   * everybody who never opens the settings. A default is a guess about what
   * most people want; a switch is the answer for the rest.
   *
   * Reactive rather than a function reading localStorage at each call site: the
   * start screen's button appears and disappears with it, and a getter would
   * leave that button standing until something else happened to redraw.
   */
  enabled = $state(readEnabled());

  /// The panel is up. Here rather than in `overlays` for the same reason the
  /// link box is: this belongs to the flow that opens things, and `closeTopmost`
  /// reaches for it rather than owning it.
  open = $state(false);

  /// A metadata proxy answered, so there are posters and descriptions. Without
  /// one the panel falls back to searching the indexer by the typed text —
  /// degraded, not absent, exactly as subtitle search degrades without a key.
  hasMeta = $state(true);

  /// Posters load straight from TMDB's CDN. Flipped by the first image that
  /// fails, which is what a blocked CDN looks like from inside a webview.
  cdnDirect = $state(readCdn());

  /**
   * Where the metadata service suggests looking, when the viewer has not said.
   *
   * **In memory only, and deliberately.** The whole reason this is remote
   * configuration rather than a constant is that the instance's answer is the
   * current one; caching it on disk would pin whatever it happened to be the
   * first time somebody opened the panel, which is the per-build constant this
   * replaced, reintroduced by the client.
   */
  suggested = $state('');

  /// The viewer's own address, mirrored so the panel can tell "nothing to ask"
  /// apart from "asked and found nothing" without a request — and notice the
  /// moment the settings sheet above it fills the field in.
  ownIndexer = $state(indexerUrl());

  /// Whether there is anywhere to look for releases at all.
  hasIndexer = $derived(Boolean(this.ownIndexer || this.suggested));

  /// The service reports the catalog as unavailable, with an optional sentence
  /// saying why. One level above the address: an instance may need the panel to
  /// stop for reasons unrelated to which indexer it points at.
  suppressed = $state(false);
  suppressedNotice = $state('');
  /// The service's configuration (`suppressed` above) and `hasMeta` have been read this run, by
  /// the panel opening. Until then both are defaults, not answers, so nothing is asked of the
  /// metadata service in the background (`lookUpOriginArt`).
  configRead = $state(false);

  /// The cover lookup's switch: the start screen's cards look up which film or series a file or a
  /// torrent is by its name (`lib/covers/`). Off until the viewer says yes, and effective only while
  /// the catalog is on and not suppressed (`coversOn`). Null: not answered yet, which is what the
  /// home screen's one question waits for.
  coverLookup = $state<'on' | 'off' | null>(readCoverLookup());

  query = $state('');
  results = $state<CatalogItem[]>([]);
  /// What the grid is showing when the query is empty: the trending list, which
  /// is fetched once per session and then reused.
  trending = $state<CatalogItem[]>([]);
  phase = $state<CatalogPhase>('idle');
  error = $state<string | null>(null);

  /// The title whose page is open, or null while the grid is.
  picked = $state<CatalogDetails | null>(null);
  /// The panel was raised at this title from outside (`openNamedTitle`), not from its own grid:
  /// leaving the title's page leaves the panel, back to where the viewer came from.
  direct = $state(false);
  /// Which season the release list is filtered to. Null for a film, and for a
  /// series it starts at the first season rather than at "all": a season pack
  /// list mixed with nine per-episode lists is unreadable.
  season = $state<number | null>(null);

  releases = $state<Release[]>([]);
  releasePhase = $state<CatalogPhase>('idle');
  releaseError = $state<string | null>(null);

  /// A release is being handed to the torrent client. The panel stays up and
  /// says so — resolving a magnet is a DHT lookup and the row would otherwise
  /// look untouched for a second or more.
  starting = $state<string | null>(null);

  /// The torrent whose update is being looked for, so the row can say so and a
  /// second click cannot start a parallel lookup.
  checking = $state<string | null>(null);

  /// The releases whose tracks were asked for (the row's "Tracks"), by `releaseKey`: what each row
  /// shows under it. For this title only — `closeTitle` empties it — and never stored.
  tracks = $state<Record<string, ReleaseTracks>>({});

  /**
   * How the release list is ordered.
   *
   * `quality` is what Rust already sorted by and what the list arrives in — 4K
   * HDR first, seeders inside each group. `seeders` is the other legitimate
   * question ("what will actually download"), and it is a different one rather
   * than a worse one, which is why it is a control instead of a compromise
   * between the two.
   */
  sort = $state<ReleaseSort>(readSort());

  /// The lowest quality worth listing, and whether unseeded releases are shown
  /// at all. Remembered for the same reason the order is: these are preferences
  /// about how somebody chooses, not properties of one search.
  floor = $state<QualityFloor>(readFloor());
  hideDead = $state(readHideDead());

  /**
   * What survives the filters, before ordering.
   *
   * A quality floor deliberately drops releases whose quality the indexer could
   * not read, because keeping them would let an unknown pass as whatever was
   * asked for — but only when a floor is set at all, so the default view still
   * shows everything.
   */
  visibleReleases = $derived(
    this.releases.filter(
      (r) => (!this.floor || r.quality >= this.floor) && (!this.hideDead || r.seeders > 0),
    ),
  );

  /// How many releases the filters removed, so the panel can say so. An empty
  /// list under an active filter must not read the same as an empty answer from
  /// the indexer — one of those is the viewer's own doing and undoable.
  filteredOut = $derived(this.releases.length - this.visibleReleases.length);

  /// What the grid actually draws: the search results while there is a query,
  /// the trending list while there is not.
  shown = $derived(this.query.trim() ? this.results : this.trending);

  /**
   * The release list in the chosen order.
   *
   * A copy, never a sort in place: `sort()` mutates, and mutating the `$state`
   * array from inside a `$derived` is a write during a read — which is the
   * shape that made the ScrollFade effect re-run itself forever.
   *
   * It can only ever re-order what Rust sent, which is the top `MAX_RELEASES`
   * by the quality order — and **that cap does bind on a popular title**:
   * measured against the live indexer, `Dune` answered 1444 rows, 326 of which
   * survived the name and year filter, against a cap of 120. So "by seeders"
   * re-orders the best 120 by quality rather than the best 120 by seeders, and
   * a live 480p rip outside that window is not recoverable here. Raising the
   * cap is not the fix — a list nobody reads to the end is not more useful —
   * but if this ever matters, the honest answer is to make the cap a property
   * of the requested order rather than of the response.
   */
  sortedReleases = $derived.by(() => {
    const rows = this.visibleReleases;
    // Already in quality order from Rust, so the common case copies nothing.
    if (this.sort === 'quality') return rows;
    // A copy, never a sort in place: `sort()` mutates, and mutating the `$state`
    // array from inside a `$derived` is a write during a read — the shape that
    // made the ScrollFade effect re-run itself forever.
    if (this.sort === 'seeders') {
      return [...rows].sort(
        (a, b) => b.seeders - a.seeders || b.quality - a.quality || b.size - a.size,
      );
    }
    // Size, and **a dead release still sinks**. Otherwise the largest thing in
    // the list — which is exactly what somebody hunting a whole season is
    // reaching for — is routinely one nobody is seeding, and the order would
    // put the single most disappointing row first.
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
 * Whether the cover lookup may send anything now, as far as its switches go: the viewer's own, the
 * catalog's, and the operator's suppression. The privacy rules are asked per source on top of this,
 * here and again in the host (`covers.rs`).
 */
export function coversOn(): boolean {
  return catalog.enabled && !catalog.suppressed && catalog.coverLookup === 'on';
}

/**
 * Hand the host its copy of `coversOn`: the gate it checks at the point a request leaves
 * (`covers.rs`), which starts closed. Called whenever one of the three changes, and once at start.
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

/// Only the newest search may write — a slow first query landing after a
/// narrower second one would leave the grid permanently showing the wrong list.
const searches = latest();
/** A search of the viewer's was on its way when the panel closed. */
let searchCut = false;
const releaseReads = latest();

/// The words in the field are not the viewer's own: something else named a title
/// (`openNamedTitle`). The next opening of the panel by itself starts without them.
let foreignQuery = false;
/// What whoever raised the panel at a title wants done when a release of it is
/// handed to the torrent client: their own sheet under this one has to go too.
let onHandedOver: (() => void) | null = null;

// ---- The setting ----------------------------------------------------------

/// What the viewer has set, and nothing else. Empty when they have not.
export function indexerUrl(): string {
  try {
    return localStorage.getItem(INDEXER_KEY) ?? DEFAULT_INDEXER;
  } catch {
    return DEFAULT_INDEXER;
  }
}

/**
 * Where releases are actually looked for.
 *
 * The viewer's own setting always wins; the service's suggestion only fills a
 * gap. That order is what keeps a configuration change from affecting somebody
 * who chose their own indexer.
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
    // not critical: the address simply will not survive a restart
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
    // not critical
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
    // not critical
  }
}

// ---- Posters --------------------------------------------------------------

/**
 * Where a poster comes from, and how that gets decided.
 *
 * Direct from TMDB's CDN by default, because that is free for us and fastest
 * for the viewer. When an image fails to load — which is what a blocked CDN
 * looks like from inside a webview — the verdict flips to the proxy and the
 * grid re-renders against it.
 *
 * **Trying is the measurement; an IP address is only a guess about it.**
 * Geolocating the client would need a database, would be wrong for anyone on a
 * VPN or a corporate network, and would make the service derive somebody's
 * location from their address in order to infer a fact the browser can simply
 * report. What matters is not where you are, it is whether this webview loads
 * that URL.
 *
 * The verdict is remembered, so the discovery is paid once rather than on every
 * launch. It is re-examined on a `direct` verdict only: a block that has been
 * lifted costs one failed image to find out about, while re-testing a working
 * CDN on every launch costs nothing to nobody.
 */
function readCdn(): boolean {
  try {
    return localStorage.getItem(CDN_KEY) !== 'blocked';
  } catch {
    return true;
  }
}

/**
 * The proxy's name posters are fetched by, as the last call to it left the
 * choice (`viaProxy`); '' until there was one, or after the address changed.
 *
 * Reactive, which `mirror.ts`'s memory is not: cached trending is on screen
 * before the readiness check has answered, and when that check moves to the
 * other name the `<img>` tags already drawn must follow it — an image through
 * the proxy that fails is not retried by anything (`notePosterFailed`).
 */
let posterProxy = $state('');

/** A call to the metadata proxy by both its names (`mirror.ts`), after which the posters follow the one that goes first now. */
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
  // `path` is TMDB's own `/abc.jpg`, and the proxy validates both halves again
  // against a strict pattern before anything reaches its filesystem.
  return `${posterProxy || preferred(tmdbUrl())}/img/${POSTER_SIZE}${path}`;
}

/// TMDB's poster renderings, narrowest first: `posterAt` takes the first at least as wide as asked.
const POSTER_SIZES = [92, 154, 185, 342, 500] as const;

/**
 * A poster's URL for a picture `px` device pixels wide, by the same choice of base as `posterUrl`:
 * the corner of a card is a small fraction of a `w342`'s bytes.
 */
export function posterAt(path: string | null | undefined, px: number): string | null {
  if (!path) return null;
  const size = `w${POSTER_SIZES.find((w) => w >= px) ?? 500}`;
  if (catalog.cdnDirect) return `${TMDB_CDN}/${size}${path}`;
  return `${posterProxy || preferred(tmdbUrl())}/img/${size}${path}`;
}

/** A call to the metadata proxy for a background caller (the cover lookup), by both its names as the panel's are. */
export function askMetadata<T>(call: (proxy: string) => Promise<T>): Promise<T> {
  return viaProxy(call, networkFailure);
}

/// A backdrop's size: a torrent's card draws its picture about 380 px wide, twice that on a Retina screen.
const BACKDROP_SIZE = 'w780';

/** A backdrop's URL, by the same choice of base as `posterUrl`. */
export function backdropUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (catalog.cdnDirect) return `${TMDB_CDN}/${BACKDROP_SIZE}${path}`;
  return `${posterProxy || preferred(tmdbUrl())}/img/${BACKDROP_SIZE}${path}`;
}

/**
 * The same image through the proxy, for a CDN address that failed to load; null for one that was
 * not the CDN's. A single picture on screen (a torrent's card) would otherwise wait for
 * `CDN_STRIKES` failures before the verdict moved it.
 */
export function proxiedImage(src: string): string | null {
  if (!src.startsWith(`${TMDB_CDN}/`)) return null;
  return `${posterProxy || preferred(tmdbUrl())}/img${src.slice(TMDB_CDN.length)}`;
}

/**
 * Whether the metadata service may be asked in the background now: the catalog on, the service's
 * configuration read this run (the panel has opened) and saying neither "suppressed" nor "no
 * metadata service". A launch alone asks nothing, as the panel's own trending list does not.
 */
export function canLookUpArt(): boolean {
  return catalog.enabled && catalog.configRead && !catalog.suppressed && catalog.hasMeta;
}

/**
 * The catalog's pictures for a torrent opened from it before its origin kept them: the title
 * searched by its original name, as the release search does, and the first result of the same
 * kind and year (`pickCatalogArt`). Undefined when the catalog cannot be asked now
 * (`canLookUpArt`, a failed request), so the caller may ask again another time.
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
 * How many posters must fail before the CDN is declared unreachable.
 *
 * **One is not enough, and finding that out was worth the whole exercise.** An
 * `<img>` cannot tell a refused connection from a 404, and TMDB's CDN does
 * answer 404 for a path that has gone away — measured. So a single missing
 * poster would otherwise convict a perfectly reachable CDN and push every image
 * in the player through the proxy, permanently and silently. A blocked CDN
 * fails *every* image in a grid of twenty; a stale path fails one.
 */
const CDN_STRIKES = 3;
let cdnFailures = 0;

/**
 * A poster loaded. Resets the strike count, which is what keeps stray 404s from
 * accumulating into a false verdict over a long session — a blocked CDN never
 * gets here, so only a working one can clear the count.
 */
export function notePosterOk() {
  cdnFailures = 0;
}

/**
 * A poster failed to load.
 *
 * Once the verdict is `blocked` the `<img>` tags are rebuilt against the proxy,
 * so a failure after that is the proxy's problem and not the CDN's — flipping
 * back would put the two in a loop.
 */
export function notePosterFailed() {
  if (!catalog.cdnDirect) return;
  if (++cdnFailures < CDN_STRIKES) return;
  catalog.cdnDirect = false;
  try {
    localStorage.setItem(CDN_KEY, 'blocked');
  } catch {
    // not critical: the discovery is simply repeated next launch
  }
}

/**
 * **The stored value is the refusal, not the consent**, which is what makes the
 * default flip cost no migration: an absent key means on, and `off` is the only
 * thing ever written. Anyone who had turned the catalog on under the previous
 * default holds the string `on`, which is not `off` and therefore still reads
 * as enabled — so nobody's choice changes underneath them, in either direction.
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
    // not critical: the choice simply will not survive a restart
  }
  // A switch that leaves the panel it just disabled standing on screen has not
  // finished doing what it says.
  if (!on) catalog.open = false;
  syncCoverGate();
}

// ---- Browsing -------------------------------------------------------------

/**
 * Raise the panel.
 *
 * The trending list is fetched here rather than at startup, and that is the
 * start screen's own rule applied one level down: nothing may leave this
 * machine because the player was launched. It is also cached for the session,
 * so re-opening the panel is instant.
 */
export async function openCatalog() {
  catalog.open = true;
  catalog.picked = null;
  catalog.direct = false;
  onHandedOver = null;
  catalog.tracks = {};
  catalog.releases = [];
  catalog.releasePhase = 'idle';
  // A name that was looked up for the viewer is not a search of theirs to come back to.
  if (foreignQuery) {
    foreignQuery = false;
    catalog.query = '';
    catalog.results = [];
    catalog.phase = 'idle';
  }

  // **Set before the first `await`, not after it.** The panel is on screen the
  // moment `open` flips, and `idle` renders the "start typing" placeholder —
  // so with the phase left alone until the requests below have finished, the
  // first thing a viewer saw was an empty panel telling them to type,
  // replaced a moment later by the skeletons. Not a flicker either: the two
  // calls that follow are a network round trip and a reachability check with a
  // four-second timeout, so on a slow link that wrong answer stood for
  // seconds.
  //
  // Only when there is nothing to show yet. A reopened panel still holds its
  // trending list or its results, and those render immediately — announcing a
  // load in front of content that is already there would be its own flash.
  if (!catalog.trending.length && !catalog.query.trim()) catalog.phase = 'loading';

  // Before the first wait, on every branch: a title looked up for a plugin (`openNamedTitle`) and still on
  // its way does not replace the panel the viewer opened themselves, also when the trending list is in hand.
  const run = searches.begin();
  await readService();
  // A search closing the panel cut short is asked again for the query it left: its answer was dropped.
  if (searchCut) {
    searchCut = false;
    if (!run.stale && catalog.query.trim()) {
      void runSearch();
      return;
    }
  }
  // A search typed meanwhile makes this run stale, and the trending list is still wanted for when the
  // query is cleared: fetched whatever happened, only the phase is this run's to set.
  if (run.stale && (!catalog.hasMeta || catalog.trending.length)) return;
  if (!catalog.hasMeta || catalog.trending.length) {
    // Unconditionally, because the phase set above is now `loading` rather than
    // `idle` — the old guard tested for `idle` and would leave the skeletons up
    // for good on the path where there is nothing to fetch. Nothing is loading
    // on either branch here: the trending list is already in hand, or there is
    // no metadata service to ask.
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

/// What every opening of the panel asks before anything else: what the service
/// says about the catalog today, and whether it answers at all.
async function readService() {
  // Asked on **every** opening rather than once per session: a configuration
  // change has to reach a player that is already running, and somebody who
  // leaves the app open for a week would otherwise be on last week's answer.
  // The service caches its own reply, so this costs a round trip and nothing
  // else.
  await readCatalogConfig();
}

/**
 * Raise the panel at one title that something outside the catalog named — a
 * plugin's list, which knows a film by its names and its year and nothing else.
 *
 * The name is looked up as a typed query is, by the same service and under the
 * same switch, and the answer that *is* the named title (`matchNamed`: the name
 * and the year, never the first answer on trust) is opened as if it had been
 * pressed in the grid. The name the film was made under is asked first, being
 * the one fewest other films share, and the viewer's-language one after it.
 *
 * **The panel comes up only once the lookup has an answer, and on the title's
 * page.** Raised at once, it showed its search field and the grid of what was
 * found for a moment before the page replaced them: a step the viewer never
 * took, flashing past. Until then the caller shows the press as pending (the
 * plugin's call waits on this). When no answer is that title the panel comes up
 * on what was found, with the words in its field, for the viewer to pick from:
 * a wrong film's releases shown with confidence would be worse than a list to
 * choose from.
 *
 * `still` is asked before the panel comes up: the viewer may have left the place
 * they pressed in while the lookup ran. `played` is called when a release of it
 * is handed to the torrent client, so the caller's own sheet does not stand over
 * what that raises.
 */
export async function openNamedTitle(named: NamedTitle, arrival: { played?: () => void; still?: () => boolean } = {}) {
  const names = [...new Set([named.original.trim(), named.title.trim()].filter(Boolean))];
  if (!names.length) return;
  const run = searches.begin();
  // The catalog may be switched off in the settings meanwhile: nothing is asked or raised from then on.
  const wanted = () => !run.stale && catalog.enabled && (arrival.still?.() ?? true);

  /// The panel, as it comes up for this title: never with a page of the viewer's own behind it.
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
  // Without the metadata service there are no titles to match: the name goes to
  // the release search as typed words do. A catalog the service has stopped says
  // so itself.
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
      // What the viewer is left with when nothing matches: the first name's
      // answers, or the first that had any.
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
    // The title's page before the panel is up, so the first thing drawn is the
    // page: `pickTitle` puts the title in place before it asks for anything.
    void pickTitle(match);
  }
  catalog.open = true;
}

/// The configuration read under way, so that the panel and the cover lookup share one.
let configReading: Promise<void> | null = null;

/**
 * Read the service's configuration and whether the metadata proxy answers: `suppressed`,
 * `suggested`, `hasMeta`, then `configRead`. The panel does it on every opening; the cover lookup
 * once a run before its first request (`ensureCatalogConfig`), which a viewer's play started —
 * never a launch.
 */
function readCatalogConfig(): Promise<void> {
  configReading ??= readConfigNow().finally(() => (configReading = null));
  return configReading;
}

/** The configuration read once this run, for a caller in the background; whether it allows asking. */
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
  // Withdrawn before `suppressed` changes, and given back only once the readiness check below has
  // answered too: in between, the background lookups must not read a half-updated state.
  catalog.configRead = false;
  catalog.suggested = config?.indexer ?? '';
  catalog.suppressed = config?.disabled ?? false;
  catalog.suppressedNotice = config?.notice ?? '';

  // `/health` answers false rather than failing, so a false is what sends it to
  // the mirror (`mirror.ts`); the name that answered is the one every later call
  // and every poster through the proxy tries first.
  catalog.hasMeta = await viaProxy(async (proxy) => {
    if (!(await catalogReady<boolean>({ proxy }))) throw new Error('unreachable');
    return true;
  }).catch(() => false);
  // Only an answer counts: a failed configuration read leaves `suppressed` false, which is a
  // default, not the operator saying the catalog may run — and it withdraws an earlier answer.
  catalog.configRead = !!config?.read;
  // The host's copy of the gate follows the operator's word too.
  syncCoverGate();
}

/**
 * Run the typed query.
 *
 * Without TMDB there is nothing to search *for* — the panel goes straight to the
 * indexer with the raw text and shows releases, which is the whole of the
 * keyless fallback.
 */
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

/**
 * Open one title's page: its details, and the releases for it.
 *
 * The two are fetched together rather than the second on demand, because a page
 * whose only content is a button that fetches the content is a page with a step
 * in it — what the viewer came for is the release list.
 */
export async function pickTitle(item: CatalogItem) {
  const run = searches.begin();
  // The last title's releases, still on their way, are not this one's.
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
    // Details failing is survivable: the grid row already carries a title, a
    // year and a poster, which is everything the release lookup needs. Losing
    // the season list costs a series its picker and nothing else.
    catalog.season = null;
  }
  await loadReleases({
    title: catalog.picked?.title ?? item.title,
    original: catalog.picked?.original_title ?? item.original_title,
    year: catalog.picked?.year ?? item.year,
    season: catalog.season,
  });
}

/// Re-read the release list for another season of the same series.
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
  // Nowhere to ask is not a failed search: the panel says what to set instead
  // (`hasIndexer`), and a request that can only come back `no_indexer` would
  // put an error where an explanation belongs.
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
 * Ask again for the page that is open — after the release server's address
 * was set from the settings sheet the panel sent the viewer to.
 */
export async function reloadReleases() {
  const picked = catalog.picked;
  if (picked) {
    await chooseSeason(catalog.season);
    return;
  }
  // The no-metadata mode searches releases straight from the field.
  if (!catalog.hasMeta && catalog.query.trim()) await runSearch();
}

/**
 * Shut the panel.
 *
 * The query and the results are kept: a viewer who opened a title, found the
 * release list unconvincing and closed the sheet is one keystroke from being
 * back where they were, and re-running the search would be a second request for
 * an answer already in hand. The trending list is cached for the same reason.
 */
export function closeCatalog() {
  // A lookup still on its way (a title named for a plugin, a search) does not bring the panel back. A search
  // of the viewer's that this cuts short is run again at the next opening, for the query the panel keeps.
  if (catalog.phase === 'loading' && catalog.query.trim() && !foreignQuery) searchCut = true;
  searches.begin();
  catalog.open = false;
  catalog.direct = false;
  onHandedOver = null;
}

/// Back to the grid from a title's page — or, from a title the panel was raised
/// at (`direct`), out of the panel: there is no grid of the viewer's behind it.
export function closeTitle() {
  const direct = catalog.direct;
  catalog.picked = null;
  catalog.releases = [];
  catalog.releasePhase = 'idle';
  catalog.season = null;
  catalog.tracks = {};
  if (direct) closeCatalog();
}

/**
 * Play a chosen release.
 *
 * The magnet goes to the one road torrents already have. Everything downstream
 * — resolving, the file picker for a season, the watch history, the queue — is
 * `openTorrent`'s and is not reimplemented here.
 */
export async function playRelease(release: Release, close: () => void) {
  if (catalog.starting) return;
  catalog.starting = releaseKey(release);
  // Read before the await: Back or another pick can change `catalog` while the release resolves,
  // and the torrent would be remembered under the wrong title, season and pictures.
  const picked = catalog.picked;
  const query = catalog.query;
  const season = catalog.season;
  // Back forgets it, and the release opens all the same.
  const handedOver = onHandedOver;
  try {
    // Before the panel closes, so a link that fails leaves the viewer on the
    // list with the row still there to pick another.
    let source: string;
    try {
      source = await releaseSource(release);
    } catch (e) {
      showOsd(t('catalog.torrent_failed'), { sub: describe(e) });
      return;
    }
    close();
    handedOver?.();
    // **Raised before the magnet is handed over, not after.** Closing the panel
    // leaves the start screen with nothing happening on it, while resolving a
    // magnet is a DHT lookup — measured elsewhere in this project at 1.5 to 10
    // seconds on a cold torrent. Without this the player looked like it had
    // simply swallowed the click, which is the same silence `openRecent` fixes
    // for a history card and the torrent rows fix with their own spinner.
    //
    // The overlay is worth more here than a plain spinner would be: it prints
    // peers and rate from `torrentLabel`, so a swarm that is slow to answer
    // says so rather than looking like a hang.
    opening.busy = true;
    // What makes this torrent updatable later without anybody pasting a link.
    // Only the catalog can supply it, which is why it travels with the open
    // rather than being looked up afterwards.
    const newest = await openTorrent(source, {
      url: release.url,
      title: picked?.title ?? query,
      original: picked?.original_title ?? query,
      year: picked?.year ?? null,
      season,
      quality: release.quality,
      release: release.title,
      picked: !!picked,
      // The torrent's card shows these until a frame of the film is kept (`catalogArt`). Without a
      // title picked (the keyless search) there are none, said as nulls: an absent pair would read
      // as an older origin and send the viewer's typed text to the metadata service later.
      poster: picked?.poster ?? null,
      backdrop: picked?.backdrop ?? null,
      // The title's identity on TMDB: the start screen's cover takes it without a search.
      tmdb: picked ? { kind: picked.kind, id: picked.id } : null,
    });
    // `noteOpened` clears this when a file actually loads, and
    // `reportLoadFailure` clears it on the way to the error dialog. Neither
    // fires when the resolve itself throws — `openTorrent` catches that and
    // raises the link dialog — so without this the overlay would stand over a
    // start screen for the rest of the session. Over a film playing meanwhile
    // too, unless the torrent's own file is on its way (`attempting`). And never
    // once a newer open has begun: the plate is that one's.
    if (newest && (!player.hasFile || !opening.attempting)) opening.busy = false;
  } finally {
    catalog.starting = null;
  }
}

/**
 * Look for a newer release of a torrent already on disk, and hand it back.
 *
 * **A button rather than a background check, and the measurement is what
 * decided that.** The exact path — the same tracker page carrying a different
 * torrent — depends on the indexer having re-crawled that page, and it re-crawls
 * rarely: of 464 rows in one live response, 1 had been touched in the last 90
 * days and 6 in 180, with 456 sharing a single bulk-sweep date. A check that
 * usually finds nothing, run automatically, is a request per remembered torrent
 * to somebody else's service on every launch, and it teaches people to ignore
 * its answer. Asked for, it is one request when somebody actually wants to know.
 *
 * The fuzzy path — a *different* page, same release, published later — is the
 * one that pays, because new rows are indexed promptly. Both are tried in Rust;
 * this only carries the question and the answer.
 *
 * Returns null when there is nothing newer, and throws only when the lookup
 * itself failed — the caller has to tell those apart, since "no update" is an
 * answer and "could not ask" is not.
 */
export async function findTorrentUpdate(known: RememberedTorrent): Promise<Release | null> {
  const origin = known.origin;
  // A pasted magnet has no search to re-run. Not a failure: the manual dialog
  // is the honest answer for it, and the caller falls back to exactly that.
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
 * The update button on a torrent row: look first, ask second.
 *
 * The automatic lookup only works for a torrent that came from the catalog and
 * only when the indexer has something newer, so **every other outcome falls
 * through to the dialog that was there before** — which is not a consolation
 * prize but the correct answer for a pasted magnet, where there is no search to
 * re-run.
 *
 * What it never does is apply the update. `openUpdateDialog` is given the found
 * magnet pre-filled, so the viewer still confirms: replacing a season's torrent
 * re-checks every episode already on disk, and that is not a thing to do on a
 * guess about a name.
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
    // Told apart on purpose: a torrent with no catalog origin was never
    // searchable, while one that was searched and came back empty is a fact
    // about the indexer worth reporting.
    showOsd(known.origin ? t('torrent.update_none') : t('torrent.update_manual'));
  } catch {
    showOsd(t('torrent.update_check_failed'));
  } finally {
    catalog.checking = null;
  }
  openUpdateDialog(known);
}

/// The release can only be looked for through the DHT, so the seeders it counts may not be found: said
/// on its row. A server's own `.torrent` link brings the trackers with it.
export function hasNoTrackers(r: Release): boolean {
  return !r.torrent && isBareMagnet(r.magnet);
}

/// A release's identity in the list, whichever link it came with.
export function releaseKey(r: Release): string {
  return r.magnet || r.torrent;
}

/**
 * A row's "Tracks": read the release's audio and subtitles from its main file, or fold them away.
 *
 * Only on this click: it joins the release's swarm, which is the viewer's call to make, not the
 * list's — LAMPA asks TorrServer the same way, one release at a time. The torrent half is
 * `probeTorrentTracks`'s (the VPN question, the one session, the hold for the read); this is the
 * row's state around it. A second click folds the list away, and the answer is kept for the run,
 * so a third shows it again at once. A failed look is tried again by the next click.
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
  // Unfolding what was already read: no source to fetch, no question, no swarm.
  const kept = folded.get(key);
  if (kept) {
    catalog.tracks[key] = { phase: 'ready', result: kept };
    return;
  }
  catalog.tracks[key] = { phase: 'loading' };
  // Read back rather than kept from the assignment: `$state` stores its own proxy of the object.
  const attempt = catalog.tracks[key];
  // The title the row belongs to, by identity rather than by object (`pickTitle` replaces the
  // object when the details arrive): closed or swapped meanwhile, the answer has no row to go to,
  // and the row's state was cleared with it.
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
  // Only this attempt's own row state: one started after it (the title left and opened again)
  // is a different object, and an earlier failure must not overwrite it.
  if (titleKey(catalog.picked) === title && catalog.tracks[key] === attempt) catalog.tracks[key] = shown;
}

/// Answers folded away, by `releaseKey`, for the run: a third click shows them again at once.
const folded = new Map<string, ProbeResult>();

const titleKey = (picked: CatalogDetails | null) => (picked ? `${picked.kind}:${picked.id}` : null);

/// Why a release's tracks could not be read, as the row says it.
function tracksFailure(e: unknown, source: string): string {
  if (!(e instanceof ProbeError)) return t('catalog.torrent_failed');
  if (e.stage === 'add') return torrentFailureText(e.reason, source);
  if (e.reason === 'no_video') return t('torrent.no_video');
  if (e.reason === 'timeout') return t('catalog.tracks_timeout');
  return t('catalog.tracks_unreadable');
}

/**
 * The magnet a release opens with.
 *
 * A `.torrent` link is preferred even beside a magnet, for the reason
 * `resolveFeedItem` gives: fetching it puts the metadata where `torrent_add`
 * looks first, so the magnet built from its hash opens with no DHT lookup —
 * and for a private tracker, where the DHT is off, it is the only way in. The
 * link carries the server's key, which is why it is resolved here and the
 * magnet is what travels on.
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
      // With a magnet still in hand, a dead download link is not the end of it.
      if (!r.magnet) throw e;
      console.warn('[catalog] .torrent download failed, using the magnet:', e);
    }
  }
  if (!r.magnet) throw new Error('no_source');
  return r.magnet;
}

/**
 * Whether a failed call to the metadata proxy is the network's (worth the
 * mirror) rather than the proxy's own answer: an HTTP 4xx, or an address the
 * player refuses, would be the same through the other name.
 */
export function networkFailure(e: unknown): boolean {
  return !/http_4\d\d|no_proxy|bad_proxy|insecure_proxy/.test(String(e));
}

/**
 * Turn a Rust error into a sentence.
 *
 * The ones worth telling apart are the ones the viewer can act on: no release
 * server set, an address that is not one, a key it refused, a server that is
 * not answering — and the metadata proxy's own three. Everything else is the
 * network, and repeating a status code at somebody helps nobody.
 */
function describe(e: unknown): string {
  const raw = String(e);
  if (raw.includes('no_indexer')) return t('catalog.no_indexer');
  if (raw.includes('bad_indexer')) return t('catalog.bad_indexer');
  if (raw.includes('indexer_key')) return t('catalog.key_refused');
  if (raw.includes('indexer_not_found')) return t('catalog.indexer_not_found');
  // Before the bare `http_` below, which `indexer_http_` also contains.
  if (raw.includes('indexer_unreachable') || raw.includes('indexer_http_')) return t('catalog.indexer_down');
  if (raw.includes('no_proxy')) return t('catalog.no_proxy');
  // Two different mistakes in the same field, and telling them apart is the
  // difference between "fix the address" and "this address cannot be used".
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
