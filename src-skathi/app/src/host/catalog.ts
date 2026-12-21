// Feature `catalog`: every call the page's catalog code makes, into the host's `native:catalog`
// (`src-skathi/src/catalog_module.rs`, over `catalog.rs`): the metadata proxy (trending, search, a
// title's details), the remote configuration, the release search and a release's `.torrent`. The
// answers are version 1's commands' results, field for field (snake_case, as version 1's page reads
// them), and an error is the same short string (`indexer_key`, `indexer_unreachable`, …), so
// `lib/catalog.svelte.ts` reads them unchanged.
//
// How a call is answered: as in `host/torrents.ts`. Each is a request to somebody else's server, so
// each is *started*: the module's function takes a number and returns at once, and the answer comes
// as the module's `done` event, `{id, ok, value | error}`; `job` below is that pair as a promise.
import { call } from './calls';
import { catalog } from './native';

type Module = NonNullable<typeof catalog>;

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (message: string) => void }>();
// From a random start, not 0: a call the page made before a reload (a release search can wait 45 s)
// answers into the new page's numbering.
let nextJob = Math.floor(Math.random() * 2 ** 40);
let listening = false;

function listen(module: Module): void {
  if (listening) return;
  listening = true;
  module.on('done', (answer) => {
    const asked = waiting.get(answer.id);
    if (!asked) return;
    waiting.delete(answer.id);
    if (answer.ok) asked.resolve(answer.value ?? null);
    else asked.reject(String(answer.error ?? 'failed'));
  });
}

/** What a host without the module (a stock workload) refuses a call that has to be answered with. */
const ABSENT = 'no catalog in this host';

/**
 * A call the host answers later. `neutral` is what a host without the module answers: a value, or
 * `ABSENT` as a refusal for the calls whose answer the page reads fields of.
 */
function job<R>(
  id: string,
  start: (module: Module, job: number) => void,
  neutral: unknown = null,
  /** How long the page waits for `done` before it gives up with `no_answer`; unset, it waits. */
  timeoutMs?: number,
): Promise<R> {
  return call(id, () => {
    const module = catalog;
    if (!module) return neutral === ABSENT ? Promise.reject(ABSENT) : (neutral as R);
    listen(module);
    const n = ++nextJob;
    return new Promise<R>((resolve, reject) => {
      let timer = 0;
      const settle = (f: () => void) => {
        clearTimeout(timer);
        waiting.delete(n);
        f();
      };
      waiting.set(n, {
        resolve: (value) => settle(() => resolve(value as R)),
        reject: (message) => settle(() => reject(message)),
      });
      // A late `done` finds nothing waiting and is dropped, as one for a page that reloaded.
      if (timeoutMs !== undefined) timer = setTimeout(() => settle(() => reject(NO_ANSWER)), timeoutMs);
      try {
        start(module, n);
      } catch (e) {
        settle(() => reject(e instanceof Error ? e.message : String(e)));
      }
    });
  });
}

/** What a call the host did not answer in time is refused with. */
export const NO_ANSWER = 'no_answer';

/**
 * The title of a web video from its own site's oEmbed endpoint (YouTube, Vimeo: `oembed.rs`), for the
 * watch history; null for any other site, a failed request, or a host without the module.
 */
export function oembedTitle(arg: { url: string }): Promise<string | null> {
  return job<string | null>('catalog.oembedTitle', (m, n) => m.oembedTitle(n, String(arg.url ?? '')));
}

// ---- Covers (covers.rs) ------------------------------------------------------
//
// The start screen's covers: which film or series a file or a torrent is, asked by its name. The host
// refuses each call itself unless the gate is open (`coverAllow`) and the source may be spoken of
// (a file or a torrent, not private): the tenth privacy enforcement point.

/** A search result or a title's details, as `catalog.rs` reads a TMDB row. */
export interface CoverItem {
  kind: 'movie' | 'tv';
  id: number;
  title: string;
  original_title: string;
  year: number | null;
  poster: string | null;
  backdrop?: string | null;
}

export interface CoverEpisode {
  number: number;
  name: string;
  air_date: string | null;
  runtime: number | null;
}

export interface CoverDetails extends CoverItem {
  runtime: number | null;
  episode_runtime: number | null;
  season: number | null;
  episodes: CoverEpisode[] | null;
  /** The title's id at IMDb; null when TMDB knows none. */
  imdb?: string | null;
}

/** The gate, as the page combines it: the switch on, the catalog on and not suppressed. */
export function coverAllow(arg: { on: boolean }): void {
  void call('catalog.coverAllow', () => catalog?.coverAllow(arg.on)).catch(() => {});
}
export function coverSearch(arg: { proxy: string; source: string; kind: 'movie' | 'tv'; query: string; locale: string }): Promise<CoverItem[]> {
  return job('catalog.coverSearch', (m, n) => m.coverSearch(n, arg), ABSENT);
}
export function coverDetails(arg: {
  proxy: string;
  source: string;
  kind: 'movie' | 'tv';
  id: number;
  season: number | null;
  locale: string;
}): Promise<CoverDetails> {
  return job('catalog.coverDetails', (m, n) => m.coverDetails(n, arg), ABSENT);
}
/** The TMDB id a `.nfo` beside a local file names; null for none (and on a host without the module). */
export function coverNfo(arg: { path: string }): Promise<{ kind: 'movie' | 'tv'; id: number } | null> {
  return job('catalog.coverNfo', (m, n) => m.coverNfo(n, arg.path));
}

// ---- Openings and credits marked by other people (skip_times.rs) -------------

/** One stretch, in seconds of the file, and the database that marked it. */
interface SkipMark {
  start: number;
  end: number;
  by: 'introdb' | 'aniskip';
}

/** Check the open databases when that is due (the host counts the hours): whether a copy here changed. */
export function skipTimesRefresh(): Promise<boolean> {
  return job('skipTimes.refresh', (m, n) => m.skipTimesRefresh(n), false);
}
/** What they mark for an episode or a film, out of the copies on this machine: nothing is sent. */
export function skipTimesFind(arg: {
  kind: 'movie' | 'tv';
  /** With an anime's entry named, `episode` is counted in that entry and the rest is not read. */
  mal?: number;
  anilist?: number;
  anidb?: number;
  tmdb?: number;
  imdb?: string | null;
  /** Null for an episode numbered through its series. */
  season: number | null;
  episode: number | null;
  duration: number;
}): Promise<{ intro: SkipMark | null; recap: SkipMark | null; credits: SkipMark | null } | null> {
  return job('skipTimes.find', (m, n) => m.skipTimesFind(n, arg));
}

/** What the release search is asked. */
interface ReleaseQuery {
  base: string;
  key: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  season: number | null;
}

/** `catalog.json` beside the update feed: `{indexer, disabled, notice}`; empty on any failure. */
export function catalogConfig<R>(arg: { url: string }): Promise<R> {
  return job('catalog.config', (m, n) => m.catalogConfig(n, arg.url));
}
/** Whether the metadata proxy answers. */
export function catalogReady<R = boolean>(arg: { proxy: string }): Promise<R> {
  return job('catalog.ready', (m, n) => m.catalogReady(n, arg.proxy), false);
}
export function catalogTrending<R>(arg: { proxy: string; locale: string }): Promise<R> {
  return job('catalog.trending', (m, n) => m.catalogTrending(n, arg.proxy, arg.locale), []);
}
export function catalogSearch<R>(arg: { proxy: string; query: string; locale: string }): Promise<R> {
  return job('catalog.search', (m, n) => m.catalogSearch(n, arg.proxy, arg.query, arg.locale), []);
}
export function catalogDetails<R>(arg: { proxy: string; kind: string; id: number; locale: string }): Promise<R> {
  return job('catalog.details', (m, n) => m.catalogDetails(n, arg.proxy, arg.kind, arg.id, arg.locale), ABSENT);
}
export function catalogReleases<R>(arg: ReleaseQuery): Promise<R> {
  return job('catalog.releases', (m, n) => m.catalogReleases(n, arg), []);
}
export function catalogFindUpdate<R>(
  arg: ReleaseQuery & {
    knownUrl: string | null;
    knownHash: string;
    knownName: string | null;
    knownQuality: number | null;
  },
): Promise<R> {
  const { knownUrl, knownHash, knownName, knownQuality, ...query } = arg;
  return job('catalog.findUpdate', (m, n) => m.catalogFindUpdate(n, query, { url: knownUrl, hash: knownHash, name: knownName, quality: knownQuality }));
}
/** A release's `.torrent` link fetched: `{magnet}`, or `{info_hash, name}` with the metadata cached. */
export function catalogTorrent<R>(arg: { url: string }): Promise<R> {
  return job('catalog.torrent', (m, n) => m.catalogTorrent(n, arg.url), ABSENT);
}

/**
 * The announcement feed (`announce.rs`, in `native:catalog` with the other requests to a server):
 * `{serial, base, entries, devOrigin, refused}`, the entries for this player out of a verified feed.
 * `version` is the payload's, which the host's own crate does not know. A host without the module
 * answers null: nothing is drawn.
 */
export interface Announcements {
  serial: number;
  base: string;
  entries: unknown[];
  devOrigin: string | null;
  refused?: boolean;
}
/** The verified copy on disk, without a request. */
export function announceCached(arg: { version: string }): Promise<Announcements | null> {
  return job('announce.cached', (m, n) => m.announceCached(n, arg.version));
}
/** The feed read from the host; called only while "News and invitations" is on. */
export function announceFetch(arg: { version: string }): Promise<Announcements | null> {
  return job('announce.fetch', (m, n) => m.announceFetch(n, arg.version));
}
/** An image, a poster or a subtitle file an entry names: its bytes, checked by the host. */
export async function announceMedia(arg: { url: string; sha256: string }): Promise<Uint8Array> {
  const b64 = await job<string>('announce.media', (m, n) => m.announceMedia(n, arg.url, arg.sha256), ABSENT);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** A daily activity report as it was sent (`activity.rs`): the settings show it whole. */
export type ActivityReport = Record<string, string | number | boolean>;
/**
 * The player is in use: the host reports the day if it has not (`activity.rs`), and answers the last
 * report as it was sent. Called only while the report is on.
 */
export function activitySeen(arg: { version: string }): Promise<ActivityReport | null> {
  return job('activity.seen', (m, n) => m.activitySeen(n, arg.version));
}
/**
 * Whether the daily report may be made, told at the start and at every change: the host holds back a
 * report it was already handed. `fresh`: this installation was first started by a version that counts.
 */
export function activityAllow(arg: { on: boolean; fresh: boolean }): Promise<void> {
  return call('activity.allow', () => catalog?.activityAllow(arg.on, arg.fresh));
}
/** The last activity report as it was sent, without a request. */
export function activityLast(): Promise<ActivityReport | null> {
  return job('activity.last', (m, n) => m.activityLast(n));
}

/**
 * Whether crash reports are written and sent (`crash.rs`). The host keeps this switch, not the page: a
 * player that panics as it starts never gets to ask.
 */
export function crashEnabled(): Promise<boolean> {
  return call('crash.enabled', () => catalog?.crashEnabled() ?? true);
}
/** The switch pressed. Answers what it is now, which is not `on` when it could not be written down. */
export function crashEnable(on: boolean): Promise<boolean> {
  return call('crash.enable', () => catalog?.crashEnable(on) ?? on);
}

/**
 * A problem report or a feature request, sent to the player's own intake (`feedback.rs`, in
 * `native:catalog` because that is the module whose calls are requests to a server). `body` is the
 * JSON the dialog built from what the viewer read; the answer is the short id they can quote, and an
 * error one of `too_many`, `too_large`, `refused`, `unreachable`, `unconfirmed`, or `no_answer` when
 * the host said nothing in `FEEDBACK_WAIT_MS`.
 */
export function feedbackSend(arg: { body: string }): Promise<{ id: string }> {
  return job('feedback.send', (m, n) => m.feedbackSend(n, arg.body), ABSENT, FEEDBACK_WAIT_MS);
}

/**
 * The host gives a report 45 s (`feedback.rs`, packing and the whole request) and answers with its
 * own word; the page waits a little longer, so that a send is never "Sending…" for ever even when
 * no answer comes at all.
 */
export const FEEDBACK_WAIT_MS = 60_000;
