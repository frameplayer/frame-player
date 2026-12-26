/**
 * How a source becomes a playing file: the link box, torrents, and the
 * indicator that says something slow is under way.
 *
 * One module because the two depend on each other both ways: `submitLink`
 * dispatches a magnet into the torrent flow, which reports its failures through
 * `opening.box.torrentError`. `loadFiles`, the queue and the position store are
 * composed here, not owned.
 */

import { isDemoSource } from './demo.svelte';
import { unstashMini } from './window-prefs.svelte';
import { isPluginRef, isPluginSource, openPluginRef, refOf } from './plugins/sources';
import { ytdlpInstall, ytdlpUpdate } from '$host/system';
import { torrentClearCache, torrentForgetFiles, torrentSetDir } from '$host/torrents';
import { open as pickPath } from '$host/dialogs';
import { pathsExist } from '$host/files';
import { tick } from 'svelte';

import { withFileDialog } from './chrome.svelte';
import { fmtSize, fmtSpeed } from './units';
import {
  forgetLink,
  purgeTorrentHistory,
  refreshTorrentRoot,
  recentLinks,
  rememberLink,
  rememberTitle,
  historyRemovals,
  resolveTitle,
  titleFor,
  type RecentItem,
} from './history.svelte';
import { stallReadout } from './buffering-readout';
import { baseName } from './format';
import { t } from './i18n.svelte';
import { latest, type Attempt, type Latest } from './latest';
import { showOsd } from './osd.svelte';
import {
  applyYtdlpPath,
  beginOpen,
  isNetworkSource,
  loadFiles,
  pickAndLoadFiles,
  player,
  refreshYtdlp,
  startPlayer,
  ytdlp,
} from './player.svelte';
import { queueChosen, queueTorrent } from './playlist.svelte';
import { isLocalFile, isMagnet, isTorrentLink, magnetFor, parseTorrentUrl, torrentId } from './source';
import { isShareSource } from './sync/share-source';
import { isStandInTitle } from './stand-in-title';
import {
  findFeedUpdate,
  isFeedLink,
  isOpenable,
  itemForHash,
  sortFeedItems,
  type Feed,
  type FeedItem,
} from './feed';
import {
  addTorrent,
  callOffLookup,
  forgetResolve,
  resolveOvertaken,
  releaseTorrent,
  DELETE_STUCK,
  expectFeed,
  findSupersededTorrent,
  forgetTorrent,
  listTorrents,
  readFeed,
  refreshPortStatus,
  rememberedTorrent,
  rememberedTorrents,
  rememberTorrent,
  resolveFeedItem,
  resolveTorrentFile,
  setTorrentFeed,
  setEncryption,
  setPortForward,
  setProxy,
  setRoute,
  setSeeding,
  torrent,
  torrentFailureText,
  torrentIsPlaying,
  torrentPrefs,
  torrentResume,
  torrentVideos,
  updateTorrent,
  watchedFiles,
  withDeadline,
  type CatalogOrigin,
  type Encryption,
  type Route,
  type RememberedTorrent,
  type TorrentFile,
  type TorrentInfo,
  type TorrentRow,
} from './torrent.svelte';

/**
 * An `end-file` error does not mean the attempt failed: mpv's ytdl hook raises
 * one on the way to succeeding, and a playlist transition can too. The verdict
 * waits this long, and `cancelLoadFailure` drops it if anything loads meanwhile.
 */
const LOAD_FAIL_GRACE = 2500;

/// How long a swarm may be empty before the readout explains it. Zero peers is
/// ordinary for the first seconds: a healthy public swarm takes about ten.
const PEERLESS_ADVICE_MS = 20000;

/// How long to wait before asking a site for a title mpv has not produced.
const TITLE_LOOKUP_DELAY = 1500;

/// How long a feed's answer stands before the start screen asks it again; the
/// update button ignores this.
const FEED_RECHECK_MS = 10 * 60 * 1000;

class Opening {
  linkOpen = $state(false);
  /// The link box's own state, grouped so `LinkDialog` can bind into it. It outlives the dialog:
  /// a failed link reopens it with the same text and what went wrong.
  box = $state({
    value: '',
    failed: false,
    /// A torrent failed to open. Kept until the next attempt.
    torrentError: null as string | null,
    /// The release's page, beside an error it is the way out of (`failTorrent`).
    torrentPage: null as string | null,
    /// Read when the dialog opens, not kept live.
    recent: [] as string[],
    /// Titles for the rows, by link. A row shows its id until one arrives.
    titles: {} as Record<string, string>,
    inputEl: undefined as HTMLInputElement | undefined,
  });
  /// The link that failed, so the fix can retry it without retyping.
  lastLink = $state('');
  /// What is being opened now, which a failure is judged by. NOT `lastLink`, which is never cleared:
  /// by that, a stray `end-file` error long afterwards raised the link dialog over the start screen.
  attempting = $state('');
  ytdlpBusy = $state(false);
  /// Percent, or null when unknown: an update runs inside yt-dlp, which does not report it.
  ytdlpPct = $state<number | null>(null);

  /// A network source is being opened and nothing is on screen yet. A local file never shows it:
  /// it opens faster than the indicator would fade in.
  busy = $state(false);

  /// A resolved torrent waiting for the viewer to choose a file from it.
  pick = $state<TorrentInfo | null>(null);

  /// The torrent being replaced, and the link for it. Null when the dialog is shut.
  updateFor = $state<RememberedTorrent | null>(null);
  updateValue = $state('');
  updateBusy = $state(false);
  updateError = $state<string | null>(null);
  /// Set when a link typed into the ordinary "Open link…" box looks like a newer
  /// release of something already in the list — see `submitLink`.
  updateSuggested = $state(false);
  /// The feed item the suggested link came from, when a feed found it; the dialog names it.
  updateFeedItem = $state<string | null>(null);
  /// Not an error: a feed pasted into the update dialog was attached, and had nothing newer yet.
  updateNote = $state<string | null>(null);

  /// A feed is being read, or one of its items turned into a torrent.
  feedBusy = $state(false);
  /// A feed holding more than one release, waiting for the viewer to choose.
  feedPick = $state<{ url: string; feed: Feed; items: FeedItem[] } | null>(null);
  /// The info hash of the torrent whose feed the update button is reading.
  feedChecking = $state<string | null>(null);

  rows = $state<TorrentRow[]>([]);
  /// The folder being deleted: 9 GB is not instant, and its row grays out against a second press.
  rowBusy = $state<string | null>(null);
  /// The folder being resolved (a DHT lookup, a second at best), so its row can say so.
  rowOpening = $state<string | null>(null);

  /// The name of the video being played, when mpv has none (`resolveTitleIfMissing`).
  resolvedTitle = $state<string | null>(null);

  total = $derived(this.rows.reduce((sum, r) => sum + r.size, 0));

  /// mpv reports the cache fill only while there is a cache: an absent figure is "still resolving",
  /// not "0%".
  label = $derived.by(() => {
    // First, because the resolve happens before mpv has been given anything: every other branch
    // would say "Opening the link…" for a DHT lookup that can run to a minute and a half.
    if (torrent.resolving) return t('torrent.resolving');
    if (player.stalled) return t('load.stalled');
    const pct = player.cacheBuffering;
    return pct !== null && pct < 100 ? t('load.buffering', { percent: pct }) : t('load.opening');
  });

  /// The same figure for the bar under the label, or null where there is none.
  progress = $derived.by((): number | null => {
    if (torrent.resolving || player.stalled) return null;
    const pct = player.cacheBuffering;
    return pct !== null && pct < 100 ? pct / 100 : null;
  });

  /// When the wait on screen began, or 0 for one not timed: only the resolve is, having no figure
  /// of its own.
  since = $derived(torrent.resolving ? torrent.resolvingSince : 0);

  /**
   * The live torrent readout, or null. `busy` is excluded because the loading
   * overlay says the same numbers.
   */
  chip = $derived.by(() => {
    const s = torrent.status;
    if (!s || !player.hasFile || this.busy) return null;
    if (s.state !== 'live' && s.state !== 'initializing') return null;
    // Nothing left to fetch for this file.
    if (s.file_size > 0 && s.file_done >= s.file_size) return null;
    return s;
  });

  /**
   * A stream that is not a torrent stopped mid-film to refill its cache: the
   * top-right chip's figures (TopBar), or null. A torrent's stall is `chip`'s;
   * before the first frame the loading overlay says it. See buffering-readout.ts.
   */
  streamStall = $derived(
    stallReadout({
      stalled: player.stalled,
      hasFile: player.hasFile,
      opening: this.busy,
      stream: isNetworkSource(player.filePath) && !parseTorrentUrl(player.filePath ?? ''),
      percent: player.cacheBuffering,
      speed: player.cacheSpeed,
    }),
  );

  /**
   * The sentence that names a likely cause, for the loading overlay; apart from
   * `torrentLabel`, which is also the top-right chip and has no room for it.
   *
   * Peers *seen* while none *connect* is the signature of BitTorrent being
   * filtered (a VPN that forbids it, an ISP that throttles it).
   */
  swarmAdvice = $derived.by(() => {
    const s = torrent.status;
    if (!s || s.state !== 'live' || s.peers > 0) return null;
    const since = torrent.peerlessSince;
    // Re-read every second with the status, so the threshold arrives on its own.
    if (!since || Date.now() - since < PEERLESS_ADVICE_MS) return null;
    return s.peers_seen > 0 ? t('torrent.connecting_hint') : t('torrent.no_peers_hint');
  });

  /**
   * Peers are known, none will connect, and port forwarding is off: a button
   * beside the advice turns it on (`turnOnPortForwarding`). Only ever by a
   * person, since it opens a port on their router.
   */
  portFix = $derived(
    this.swarmAdvice !== null && (torrent.status?.peers_seen ?? 0) > 0 && !torrentPrefs.portForward,
  );

  /**
   * The second line, when a torrent is what is slow: whether the swarm is empty
   * or only slow. The peer count and the rate are the parts of a line (`Parts`);
   * every other answer is one sentence.
   */
  torrentLabel = $derived.by((): string | string[] | null => {
    const s = torrent.status;
    if (!s || s.state === 'gone') return null;
    if (s.state === 'error') return s.error ?? t('torrent.error');
    // librqbit is hashing what is on disk (3.1 s for a season with 46 MB fetched), and `peers` is
    // legitimately zero: "no peers" would be wrong here.
    if (s.state === 'initializing') return t('torrent.verifying');
    if (s.peers === 0) {
      return s.peers_seen > 0 ? t('torrent.connecting') : t('torrent.no_peers');
    }
    return [t('torrent.rate_peers', { peers: s.peers }), fmtSpeed(s.down_bps)];
  });
}

export const opening = new Opening();

let loadFailTimer: ReturnType<typeof setTimeout> | undefined;

// ---- The link box ---------------------------------------------------------

/// Open answers an offer that replaced a draft (`offerLink`) only once the offer has been seen: not
/// within `OFFER_READ_MS` of it, and not while a press or key that was already down when it came is
/// still held. A pointer held then is the draft's press when it is released, whatever else was
/// pressed meanwhile (its click follows the release, so that release is remembered for one turn).
const OFFER_READ_MS = 1000;
let offerAt = -Infinity;
const held = new Set<string>();
let stale = new Set<string>();
let staleRelease = false;
if (typeof window !== 'undefined') {
  const release = (id: string) => {
    held.delete(id);
    if (!stale.delete(id) || !id.startsWith('p')) return;
    staleRelease = true;
    setTimeout(() => (staleRelease = false), 0);
  };
  window.addEventListener('pointerdown', (e) => held.add(`p${e.pointerId}`), true);
  window.addEventListener('pointerup', (e) => release(`p${e.pointerId}`), true);
  window.addEventListener('pointercancel', (e) => release(`p${e.pointerId}`), true);
  window.addEventListener('keydown', (e) => void (e.repeat || held.add(`k${e.code}`)), true);
  window.addEventListener('keyup', (e) => release(`k${e.code}`), true);
  // A release that happens elsewhere is never heard: nothing counts as held past a lost focus.
  window.addEventListener('blur', () => (held.clear(), stale.clear()));
}
function offerUnread(): boolean {
  return stale.size > 0 || staleRelease || performance.now() < offerAt + OFFER_READ_MS;
}

/**
 * Raise the link box with a link from outside, a browser's `magnet:`.
 * **Offered, not opened**: starting one stops what is playing and tells a swarm
 * where this machine is, and a page can fire the scheme without a click. "Open"
 * goes through `submitLink` like a pasted link.
 */
export async function offerLink(url: string) {
  // Over a draft of another link, a press already on its way was meant for that draft
  // (`offerUnread`).
  const draft = opening.box.value.trim();
  if (opening.linkOpen && draft && draft !== url.trim()) {
    offerAt = performance.now();
    stale = new Set(held);
  }
  opening.box.value = url;
  opening.box.failed = false;
  opening.box.torrentError = null;
  opening.box.recent = recentLinks();
  opening.linkOpen = true;
  await tick();
  opening.box.inputEl?.focus();
}

/**
 * Raise the link box, empty: somebody is choosing to open a link. Only a failure
 * keeps the text and its message, and those paths (`reportLoadFailure`,
 * `openTorrent`'s) raise the dialog themselves. While the field is not empty the
 * recents list below it is hidden.
 */
export async function openLinkDialog() {
  // mpv is created while the link is being pasted (as in `pickAndLoadFiles`).
  void startPlayer();
  opening.box.value = '';
  opening.box.failed = false;
  opening.box.torrentError = null;
  opening.box.recent = recentLinks();
  for (const url of opening.box.recent) {
    const known = titleFor(url);
    if (known) opening.box.titles = { ...opening.box.titles, [url]: known };
  }
  opening.linkOpen = true;
  void fillLinkTitles();
  await tick();
  opening.box.inputEl?.focus();
  opening.box.inputEl?.select();
}

/// One request at a time: a list of eight should not open eight connections at once.
async function fillLinkTitles() {
  // The list is the one read when the dialog opened: after a removal the run stops rather than ask
  // about a link that is gone.
  const before = historyRemovals();
  for (const url of opening.box.recent) {
    if (historyRemovals() !== before) return;
    // A row dropped meanwhile (`dropLink`) is not asked about.
    if (opening.box.titles[url] || !opening.box.recent.includes(url)) continue;
    const title = await resolveTitle(url);
    if (title) opening.box.titles = { ...opening.box.titles, [url]: title };
  }
}

/// Drop one row of the recent-links list, and only that: a magnet's episodes on
/// disk are the torrent list's to delete.
export function dropLink(url: string) {
  forgetLink(url);
  opening.box.recent = recentLinks();
}

export function submitLink(url = opening.box.value.trim()) {
  if (!url) return;
  if (url === opening.box.value.trim() && offerUnread()) return;
  // Dispatched by shape. A feed is asked first and handed on if it turns out not to be one: a wrong
  // guess costs one request.
  if (isFeedLink(url) && !isTorrentLink(url)) {
    void openFeed(url);
    return;
  }
  openOrdinaryLink(url);
}

function openOrdinaryLink(url: string) {
  if (isTorrentLink(url)) {
    // A re-upload often arrives here rather than through the update button, and opening it as a
    // separate torrent would download the season again and reset its history. Asked before
    // anything is added.
    const superseded = findSupersededTorrent(url);
    if (superseded) {
      opening.linkOpen = false;
      void openUpdateDialog(superseded, url);
      return;
    }
    void openTorrent(url);
    return;
  }
  opening.linkOpen = false;
  opening.box.failed = false;
  opening.lastLink = url;
  rememberLink(url);
  opening.box.recent = recentLinks();
  void loadFiles([url]);
}

/**
 * Install or update yt-dlp, then have another go at the link that failed. Only
 * our own copy is ever updated: one from Homebrew or pip is its package manager's.
 */
export async function fixYtdlp() {
  if (opening.ytdlpBusy) return;
  opening.ytdlpBusy = true;
  opening.ytdlpPct = null;
  try {
    const version = await (ytdlp.present ? ytdlpUpdate() : ytdlpInstall());
    await refreshYtdlp();
    // mpv learns the path without a restart.
    applyYtdlpPath();
    showOsd(t('link.ytdlp_ready', { version }));
    opening.box.failed = false;
    if (opening.lastLink) {
      opening.linkOpen = false;
      void loadFiles([opening.lastLink]);
    }
  } catch (e) {
    showOsd(t('link.ytdlp_failed'));
    console.warn('yt-dlp install/update failed:', e);
  } finally {
    opening.ytdlpBusy = false;
    opening.ytdlpPct = null;
  }
}

/**
 * Say, after the grace, that the last attempt failed. `then` runs after that,
 * only if nothing opened meanwhile: a room's way back to its film
 * (`syncNoteLoadFailed`), whose own `beforeLoad` would cancel a pending verdict.
 */
export function reportLoadFailure(then?: () => void) {
  clearTimeout(loadFailTimer);
  loadFailTimer = setTimeout(() => {
    sayLoadFailure();
    then?.();
  }, LOAD_FAIL_GRACE);
}

function sayLoadFailure() {
  opening.busy = false;
  // Judged by what was being opened, and only while nothing has opened since.
  // A plugin's film: its address is nobody's to see or to retry, and yt-dlp has no part in it.
  if (isPluginSource(opening.attempting)) {
    if (!player.hasFile) showOsd(t('plugin.film_failed'), { sub: t('plugin.film_failed_why') });
    return;
  }
  if (isNetworkSource(opening.attempting) && !player.hasFile) {
    // A torrent stream is our own loopback server: yt-dlp has no part in the failure, and the dead
    // URL must not become `lastLink`, which the retry button reloads.
    if (parseTorrentUrl(opening.attempting)) {
      const why = opening.swarmAdvice;
      failTorrent(why ? `${t('torrent.stream_failed')} ${why}` : t('torrent.stream_failed'));
      opening.box.failed = false;
      opening.linkOpen = true;
      return;
    }
    opening.lastLink = opening.attempting;
    opening.box.failed = true;
    opening.linkOpen = true;
    return;
  }
  if (opening.attempting && !isNetworkSource(opening.attempting)) {
    showOsd(t('osd.open_failed_file', { name: baseName(opening.attempting) }), {
      sub: t('osd.open_failed_file_why'),
    });
    return;
  }
  showOsd(t('osd.open_failed'));
}

/// Drop a pending verdict without declaring success: `beforeLoad` starts the next attempt.
export function cancelLoadFailure() {
  clearTimeout(loadFailTimer);
}

/// A file opened: whatever failed on the way was a step, not an outcome.
export function noteOpened() {
  settleOpening();
}

/**
 * The viewer left before anything opened. The indicator is raised in
 * `beforeLoad` and taken down on `file-loaded`, so **every way out of a load
 * that never lands has to say so**, or the flag stands for the rest of the
 * session: mpv answers the `stop` with an `end-file` whose reason is `stop`, and
 * only `error` reaches the failure path.
 */
export function abandonOpening() {
  settleOpening();
  // Every step of a torrent open still waiting must find itself stale, or the film would start over
  // the start screen.
  opens.begin();
  departures += 1;
  forgetResolve();
  opening.pick = null;
  opening.rowOpening = null;
}

/**
 * Call off the torrent being looked for: the viewer's own open, still waiting for the swarm to say
 * what is in it. A film playing stays (`abandonOpening` lets go of the rest). False when there is no
 * such wait.
 */
export function cancelOpening(): boolean {
  if (!torrent.resolvingOpen) return false;
  // A newer open has overtaken this one and is on its way to mpv: only the lookup is let go of, for
  // the indicator and the newest claim are that open's.
  if (!resolveOvertaken()) {
    settleOpening();
    // Before the lookup is given up on: the open must find itself stale when it is refused, or it
    // raises the link box with the refusal for a reason.
    opens.begin();
    opening.rowOpening = null;
  }
  callOffLookup();
  return true;
}

/**
 * Put the link box away, and with it a torrent opened from it and not found yet, one still waiting
 * for mpv or the VPN question included: the box was the only sign of that wait. One started elsewhere
 * goes on.
 */
export function closeLinkBox() {
  opening.linkOpen = false;
  if (!boxOpen || boxOpen.stale) return;
  opens.begin();
  callOffLookup();
}

/// The torrent open made from the link box, until its file list is here.
let boxOpen: Attempt | null = null;

function settleOpening() {
  clearTimeout(loadFailTimer);
  opening.attempting = '';
  opening.busy = false;
}

/// Begun by each open and by `abandonOpening`, so an open is stale once the
/// viewer has left or asked for something else. The one token every open shares
/// (`beginOpen`): a file, a link or a room's film overtakes a torrent too.
const opens: Latest = { begin: beginOpen };

/// How many times the viewer has left. Apart from `opens`: a step shared by
/// several opens (`playTorrentFile`) must ask "did they leave" without making
/// the open that called it stale.
let departures = 0;

/**
 * Whether a torrent open was overtaken while it waited, letting go of what it
 * brought back: a late resolve has still added the torrent to the session, where
 * it would stay connected with nothing playing it. Released only when nothing
 * else has a claim on the session, and only when `got` is the torrent the page
 * follows: an overtaken resolve never became `torrent.info`.
 */
export function overtaken(run: Attempt, got: { info_hash: string } | null | undefined): boolean {
  if (!run.stale) return false;
  const mine = !!got && torrent.info?.info_hash === got.info_hash;
  if (mine && !torrent.resolving && !player.hasFile && !opening.pick) {
    void releaseTorrent();
  }
  return true;
}

/**
 * Ask the site for a name when mpv came up without one: yt-dlp normally supplies
 * `media-title`, and a title that is going to appear has appeared by the delay.
 */
export function resolveTitleIfMissing() {
  opening.resolvedTitle = null;
  const src = player.filePath;
  if (!src || !isNetworkSource(src) || isDemoSource(src) || isShareSource(src)) return;
  // A clear or a forget during the delay is a removal the question must not follow.
  const removals = historyRemovals();
  setTimeout(() => {
    if (historyRemovals() !== removals) return;
    // `ownTitle`, not `mediaTitle`, which without a title is the file name: for a link, the video
    // id. And only a title that arrived for this file: the mirror can still hold the previous one's.
    if (player.filePath !== src || (player.mediaTitleOf === src && player.ownTitle)) return;
    // Storage may hold mpv's stand-in (the file name) as a link's title: not a title, and it must
    // not end the lookup.
    const name = player.filename;
    void resolveTitle(src, (title) => isStandInTitle(title, name)).then((title) => {
      if (title && player.filePath === src) opening.resolvedTitle = title;
    });
  }, TITLE_LOOKUP_DELAY);
}

// ---- Torrents -------------------------------------------------------------
//
// Resolving a magnet is a DHT lookup of ten seconds or more, so the dialog stays
// up saying so. What comes back is a *list*: one film plays, a season gets a
// picker, and either way every video becomes a queue entry, which costs nothing
// until it is played (see torrent/mod.rs).

/// `page`: the release's own page, where the catalog knows it. An indexer wrote it, so only a web
/// address is taken.
function failTorrent(text: string, page?: string | null) {
  opening.box.torrentError = text;
  opening.box.torrentPage = page && /^https?:\/\//i.test(page) ? page : null;
}

/**
 * Answers whether this open is still the newest: once overtaken or left, the plate is a newer
 * open's, or nobody's.
 */
export async function openTorrent(source: string, origin?: CatalogOrigin): Promise<boolean> {
  opening.box.torrentError = null;
  opening.pick = null;
  opening.lastLink = source;
  const run = opens.begin();
  boxOpen = opening.linkOpen && !opening.busy ? run : null;
  try {
    const info = await addTorrent(source, { claim: run });
    if (boxOpen === run) boxOpen = null;
    if (overtaken(run, info)) return false;
    // **What is remembered is a magnet, whatever was handed over**: a `.torrent` file or URL can go,
    // the info hash names the torrent for good, and the metadata cache (torrent/dirs.rs) makes
    // reopening from it cost no lookup.
    const key = isMagnet(source) ? source : magnetFor(info.info_hash, info.name);
    rememberLink(key);
    // The torrent's own name, not the magnet's `dn`, which whoever made the link chose.
    if (info.name) rememberTitle(key, info.name);
    // `origin`: the catalog's context, passed through because this module must not know the catalog.
    rememberTorrent(info, key, origin);
    opening.box.recent = recentLinks();
    const videos = torrentVideos(info);
    if (videos.length === 0) {
      failTorrent(t('torrent.no_video'));
      // A torrent that did not come from the box would otherwise end in silence.
      opening.linkOpen = true;
      opening.busy = false;
      return true;
    }
    if (videos.length === 1) {
      await playTorrentFile(info, videos[0], run);
      return !run.stale;
    }
    // Left open, the box sits under the file picker and comes back when the picker is dismissed.
    opening.linkOpen = false;
    opening.pick = info;
    // A plate may still be up, raised for this open or for one it overtook: nothing is loading.
    opening.busy = false;
    return true;
  } catch (e) {
    // Nobody is waiting for the reason any more.
    if (run.stale) return false;
    boxOpen = null;
    failTorrent(torrentFailureText(e, source), origin?.url);
    // A torrent that did not come from the box, a corrupt `.torrent` dropped, would otherwise fail in
    // silence.
    opening.linkOpen = true;
    opening.busy = false;
    return true;
  }
}

export async function openFileDialog() {
  // A mini player stashed past an edge is brought back, or the picker and the film are out of sight.
  void unstashMini();
  await withFileDialog(pickAndLoadFiles);
}

export async function pickTorrentFile() {
  const sel = await withFileDialog(() =>
    pickPath({
      multiple: false,
      filters: [{ name: t('dialog.torrent'), extensions: ['torrent'] }],
    }),
  );
  if (typeof sel === 'string') await openTorrent(sel);
}

export async function playTorrentFile(info: TorrentInfo, file: TorrentFile, run?: Attempt) {
  opening.pick = null;
  opening.linkOpen = false;
  opening.box.failed = false;
  opening.box.torrentError = null;
  const left = departures;
  // The torrent played is the one the page follows, whichever resolve brought it (an update's picker
  // can be older), or its bundled subtitles and the next-episode prefetch find another torrent.
  if (!run?.stale && torrent.info?.info_hash !== info.info_hash) torrent.info = info;
  // Overtaken by a newer open: the season belongs to whatever plays now.
  if (!(await loadFiles([file.url], run))) return;
  // Left meanwhile: the `stop` has emptied the playlist, and a season queued behind nothing would
  // start by itself at the next nudge.
  if (left !== departures) return;
  // After the load: the entry being played is already in the playlist and the rest go around it.
  await queueTorrent(torrentVideos(info), file.url, run);
}

/**
 * Turning seeding off takes effect now, not at the next magnet: a switch reading
 * "off" while pieces still go out would be a lie with legal weight. That costs
 * the running torrent, and the popup says so.
 */
export async function toggleSeeding() {
  const stopped = await setSeeding(!torrentPrefs.seeding);
  if (stopped) {
    torrent.info = null;
    torrent.status = null;
    showOsd(t('torrent.seed_restarted'));
  }
}

/**
 * As seeding: the port mapping is baked into the session, so turning it off
 * shuts the port now. The status is re-read because its answer has changed.
 */
export async function togglePortForward() {
  const stopped = await setPortForward(!torrentPrefs.portForward);
  if (stopped) {
    torrent.info = null;
    torrent.status = null;
    showOsd(t('torrent.port_restarted'));
  }
  await refreshPortStatus();
}

/**
 * The waiting plate's answer to "peers are seen, none connect": turn port
 * forwarding on, which ends the stream, and reopen the same film. From what is
 * in memory, not from the history: a room guest's torrent, or anybody's with
 * history off, has no record.
 */
export async function turnOnPortForwarding() {
  if (torrentPrefs.portForward) return;
  const src = player.filePath;
  const open = src ? parseTorrentUrl(src) : null;
  const info = torrent.info;
  const magnet =
    open && info?.info_hash.toLowerCase() === open.infoHash.toLowerCase()
      ? magnetFor(info.info_hash, info.name, info.trackers)
      : null;
  const run = opens.begin();
  const stopped = await setPortForward(true);
  // Only the stopped torrent's state: a newer open may have filled it in meanwhile.
  if (stopped && torrent.info === info) {
    torrent.info = null;
    torrent.status = null;
  }
  showOsd(t('torrent.port_turned_on'));
  void refreshPortStatus();
  // Another file on screen is newer too: a local one does not go through `opens`. The stopped
  // stream itself may leave none (`null`).
  const replaced = () => player.filePath !== null && player.filePath !== src;
  if (!stopped || !open || !magnet || run.stale || replaced()) return;
  try {
    const fresh = await addTorrent(magnet, { claim: run });
    if (overtaken(run, fresh) || replaced()) return;
    const file = fresh.files.find((f) => f.index === open.index);
    if (file) await playTorrentFile(fresh, file, run);
  } catch (e) {
    if (!run.stale) showOsd(t('torrent.error'), { sub: torrentFailureText(e) });
  }
}

/**
 * Choose how peer connections are encrypted, against a network that filters on
 * the protocol's first bytes. `only` is usable: with every other peer dropped,
 * the Sintel swarm resolved in 840 ms and streamed at 2.2 MB/s from 24 peers.
 */
export async function applyEncryption(mode: Encryption) {
  const stopped = await setEncryption(mode);
  if (stopped) {
    torrent.info = null;
    torrent.status = null;
    showOsd(t('torrent.enc_restarted'));
  }
}

/**
 * Point the torrent traffic at a SOCKS5 proxy, or take it off one. Baked into
 * the session, as the two above.
 *
 * Only the address's shape is checked: a proxy that is not running yet looks the
 * same as a typo, and the session refuses to start and says why.
 */
export async function applyProxy(url: string) {
  const stopped = await setProxy(url);
  if (stopped) {
    torrent.info = null;
    torrent.status = null;
    showOsd(t('torrent.proxy_restarted'));
  }
}


/**
 * Choose which interface the swarm traffic leaves by. Baked into the session: a
 * change *into* the VPN must not leave pieces arriving past it.
 */
export async function applyRoute(route: Route) {
  const stopped = await setRoute(route);
  if (stopped) {
    torrent.info = null;
    torrent.status = null;
    showOsd(t('torrent.route_restarted'));
  }
}

export async function clearTorrentCache() {
  // Reported, not swallowed: it can fail per folder, and "Freed 0 B" would be a lie.
  try {
    const freed = await withDeadline(torrentClearCache<number>());
    showOsd(t('torrent.cache_cleared', { size: fmtSize(freed) }));
  } catch (e) {
    reportDeleteFailure(e);
  }
}

/**
 * Choose where torrent files are written. **Nothing is moved**: the previous
 * root is remembered on the Rust side, so what it holds is still listed,
 * resumable and deletable. The folder is created now, so that one that cannot be
 * written to fails while somebody is looking at the setting.
 */
export async function pickTorrentDir(): Promise<boolean> {
  const dir = await withFileDialog(() =>
    pickPath({ directory: true, multiple: false }).catch(() => null),
  );
  if (typeof dir !== 'string') return false;
  try {
    await torrentSetDir({ path: dir });
    // A whitelist judges torrents by this folder (privacy.ts).
    await refreshTorrentRoot();
    return true;
  } catch (e) {
    showOsd(t('torrent.dir_failed', { detail: String(e) }));
    return false;
  }
}

export async function resetTorrentDir(): Promise<boolean> {
  await torrentSetDir({ path: null }).catch(() => {});
  await refreshTorrentRoot();
  return true;
}

/**
 * Open something from the watch history, **with its queue**. A torrent entry
 * holds a loopback URL whose port died with its session, so it is re-derived
 * from the remembered magnet, and the season is queued as from the torrent list.
 */
export async function openRecent(item: Pick<RecentItem, 'id' | 'path'>) {
  // A plugin's film: its plugin is asked to play it again, which gets it a fresh address.
  if (isPluginRef(item.id)) {
    await openPluginRef(item.id);
    return;
  }
  if (!item.id.startsWith('torrent:')) {
    await loadFiles([item.path]);
    return;
  }
  await openTorrentById(item.id);
}

/// Re-derive a torrent episode from its id and play it with its season queued. When false, the
/// viewer has already been told why.
async function openTorrentById(id: string): Promise<boolean> {
  opening.busy = true;
  const run = opens.begin();
  // `addTorrent` waits for mpv too, but `resolveTorrentFile` turns its refusal into "the torrent is
  // gone".
  if (!(await startPlayer())) {
    if (!run.stale) opening.busy = false;
    return false;
  }
  if (run.stale) return false;
  const resolved = await resolveTorrentFile(id, run);
  if (overtaken(run, resolved?.info)) return false;
  if (!resolved) {
    opening.busy = false;
    showOsd(t('start.torrent_lost'));
    return false;
  }
  try {
    if (!(await loadFiles([resolved.url], run))) return false;
  } catch {
    // Refused by mpv: the busy flag is this open's unless a newer one took it.
    if (!run.stale) opening.busy = false;
    return false;
  }
  await queueTorrent(torrentVideos(resolved.info), resolved.url, run);
  return true;
}

/**
 * Open a source again as it was left: undo bringing back the film another one replaced (`undo.ts`),
 * within the open `run`. Nothing is written to the history. `'failed'` has been said on screen, and
 * the film playing meanwhile plays on.
 */
export async function reopenSource(
  src: { path: string; queue: string[] | null; magnet: string | null },
  run: Attempt,
): Promise<'opened' | 'overtaken' | 'failed'> {
  // A plugin's film is opened again by its plugin, while it is on and may open films, at an address
  // it gives for this opening: one it gave before is never handed to mpv again.
  if (isPluginRef(src.path) || isPluginSource(src.path)) {
    const own = isPluginRef(src.path) ? src.path : refOf(src.path);
    if (own) return openPluginRef(own, run);
    showOsd(t('osd.open_failed'));
    return 'failed';
  }
  const ref = parseTorrentUrl(src.path);
  try {
    if (!ref) {
      if (isLocalFile(src.path)) {
        // Asked first: mpv lets go of the film it has before it finds that this one is gone.
        const [there] = await pathsExist({ paths: [src.path] }).catch(() => [true]);
        if (run.stale) return 'overtaken';
        if (!there) {
          showOsd(t('osd.open_failed_file', { name: baseName(src.path) }), { sub: t('start.gone') });
          return 'failed';
        }
      }
      if (!(await loadFiles([src.path], run, true))) return 'overtaken';
      if (src.queue && !run.stale) await queueChosen(src.queue, src.path, run);
      return 'opened';
    }
    const magnet = src.magnet ?? rememberedTorrent(ref.infoHash)?.magnet;
    if (!magnet) {
      showOsd(t('start.torrent_lost'));
      return 'failed';
    }
    const info = await addTorrent(magnet, { claim: run });
    if (overtaken(run, info)) return 'overtaken';
    const file = info.files.find((f) => f.index === ref.index);
    if (!file) {
      showOsd(t('start.torrent_lost'));
      return 'failed';
    }
    if (src.queue) {
      if (torrent.info?.info_hash !== info.info_hash) torrent.info = info;
      if (!(await loadFiles([file.url], run, true))) return 'overtaken';
      if (!run.stale) await queueChosen(src.queue, file.url, run);
    } else await playTorrentFile(info, file, run);
    return run.stale ? 'overtaken' : 'opened';
  } catch (e) {
    if (run.stale) return 'overtaken';
    showOsd(ref ? t('torrent.error') : t('osd.open_failed'), ref ? { sub: torrentFailureText(e) } : {});
    return 'failed';
  }
}

/**
 * Reopen what was playing before an update restart. A torrent's path in the
 * snapshot is a loopback URL whose port died with the old process, so it is
 * resolved again. False when nothing could be opened.
 */
export async function openResumeSnapshot(path: string): Promise<boolean> {
  const ref = parseTorrentUrl(path);
  if (!ref) {
    await loadFiles([path]);
    return true;
  }
  return openTorrentById(torrentId(ref.infoHash, ref.index));
}

// ---- The torrent list on the start screen ---------------------------------

const torrentReads = latest();

export async function refreshTorrents() {
  const run = torrentReads.begin();
  const rows = await listTorrents();
  // A newer read has the screen: this one may still hold a torrent deleted since.
  if (run.stale) return;
  opening.rows = rows;
  // Behind the list: an update line may arrive a moment after the rows.
  void checkFeedUpdates(opening.rows);
}

/// Opens from a torrent row, for the row's spinner (`opening.rowOpening`).
const rowOpens = latest();

/**
 * Reopen a torrent from the start screen, **straight to where the viewer left
 * off**, as the row says. The picker is for one with nothing to continue.
 * `row.magnet` is the remembered one, or one built from the folder's info hash
 * (`listTorrents`); opening records it, so the row has a name from then on.
 */
export async function openRememberedTorrent(row: TorrentRow) {
  if (!row.magnet || opening.rowOpening) return;
  const magnet = row.magnet;
  const resume = torrentResume(row);
  opening.rowOpening = row.folder;
  // Apart from the shared open: a file opened meanwhile overtakes the open but must not strand the
  // spinner, which refuses every other row while it is up.
  const spinner = rowOpens.begin();
  opening.box.torrentError = null;
  const run = opens.begin();
  try {
    const info = await addTorrent(magnet, { claim: run });
    if (overtaken(run, info)) return;
    rememberTorrent(info, magnet);
    const videos = torrentVideos(info);
    if (!videos.length) {
      failTorrent(t('torrent.no_video'));
      // A torrent that did not come from the box would otherwise end in silence.
      opening.linkOpen = true;
      return;
    }
    const wanted =
      (resume && videos.find((f) => f.index === resume.index)) ??
      (videos.length === 1 ? videos[0] : null);
    if (wanted) {
      await playTorrentFile(info, wanted, run);
      return;
    }
    opening.pick = info;
  } catch (e) {
    if (run.stale) return;
    failTorrent(torrentFailureText(e));
    opening.linkOpen = true;
  } finally {
    // Unless a newer row open owns the spinner now.
    if (!spinner.stale) opening.rowOpening = null;
  }
}

/**
 * Delete the episodes of a torrent that have been watched to the end. A finished
 * video's position record is deleted, so the torrent store keeps its own list.
 *
 * The folder, the metadata and the magnet stay. The next open costs one re-check:
 * removing files behind librqbit's back invalidates its resume data
 * (`forget_files`).
 */
export async function deleteWatchedFiles(row: TorrentRow) {
  if (torrentIsPlaying(row) || opening.rowBusy || !row.info_hash) return;
  const names = [...watchedFiles(row.info_hash)];
  if (!names.length) return;
  opening.rowBusy = row.folder;
  try {
    const freed = await withDeadline(
      torrentForgetFiles<number>({ path: row.path, names }),
    );
    showOsd(t('torrent.cache_cleared', { size: fmtSize(freed) }));
  } catch (e) {
    reportDeleteFailure(e);
  } finally {
    // In `finally`: a deletion that stopped halfway has changed the disk too.
    await refreshTorrents();
    opening.rowBusy = null;
  }
}

/// Say which deletion failed and why. The console line is for what the sentence
/// cannot carry: Rust's own error text is English and often a path.
function reportDeleteFailure(e: unknown) {
  console.error('[torrent] delete failed:', e);
  const reason = e === DELETE_STUCK ? t('torrent.delete_stuck') : String(e);
  showOsd(t('torrent.delete_failed', { reason }));
}

/// Data, history and magnet in one action: a half-deleted torrent is the confusing state.
export async function deleteTorrent(row: TorrentRow) {
  if (torrentIsPlaying(row) || opening.rowBusy) return;
  opening.rowBusy = row.folder;
  try {
    const freed = await forgetTorrent(row);
    if (row.info_hash) {
      purgeTorrentHistory(row.info_hash);
      if (row.known) forgetLink(row.known.magnet);
    }
    opening.box.recent = recentLinks();
    showOsd(t('torrent.cache_cleared', { size: fmtSize(freed) }));
  } catch (e) {
    // The history is kept: the data is still there.
    reportDeleteFailure(e);
  } finally {
    await refreshTorrents();
    opening.rowBusy = null;
  }
}

// ---- Replacing a torrent with its re-upload -------------------------------
//
// An uploader who adds an episode publishes a different torrent. Once the viewer
// brings its magnet, the episodes on disk and the watch history, keyed by the old
// info hash, are carried over.

/// The dialog focuses its own field: see TorrentUpdateDialog.svelte.
export function openUpdateDialog(known: RememberedTorrent, magnet = '', feedItem: string | null = null) {
  opening.updateFor = known;
  opening.updateValue = magnet;
  opening.updateError = null;
  opening.updateNote = null;
  opening.updateSuggested = !!magnet;
  opening.updateFeedItem = feedItem;
}

export async function submitUpdate() {
  const magnet = opening.updateValue.trim();
  const known = opening.updateFor;
  if (!magnet || !known || opening.updateBusy) return;
  if (isFeedLink(magnet) && !isTorrentLink(magnet)) {
    await attachFeedInUpdate(known, magnet);
    return;
  }
  if (!isTorrentLink(magnet)) {
    opening.updateError = t('torrent.update_not_magnet');
    return;
  }
  opening.updateBusy = true;
  opening.updateError = null;
  try {
    const { info, matched, added } = await updateTorrent(known, magnet);
    opening.updateFor = null;
    opening.box.recent = recentLinks();
    await refreshTorrents();
    showOsd(t('torrent.updated', { matched, added }));
    // Straight into the picker: the viewer came for the new episode.
    const videos = torrentVideos(info);
    if (videos.length) opening.pick = info;
  } catch (e) {
    const reason = String(e);
    opening.updateError = reason.includes('same_torrent')
      ? t('torrent.update_same')
      : reason.includes('no_hash')
        ? t('torrent.update_not_magnet')
        : t('torrent.failed', { reason });
  } finally {
    opening.updateBusy = false;
  }
}

// ---- RSS feeds ------------------------------------------------------------
//
// A feed names a *release* rather than one torrent, so it lets the player notice
// a re-upload. **Read on the viewer's own gestures and never on a timer**: when
// it is pasted, when the start screen lists its torrent, when the update button
// is pressed. An update found is only *offered*: replacing a season's torrent
// re-checks everything on disk.

function feedFailureText(e: unknown): string {
  const reason = String(e);
  if (reason.includes('not_torrent')) return t('feed.not_torrent');
  if (reason.includes('feed_item_empty')) return t('feed.empty');
  if (/http_\d+/.test(reason)) {
    return t('feed.http', { status: reason.replace(/.*http_(\d+).*/, '$1') });
  }
  return t('feed.failed', { reason });
}

export async function openFeed(url: string) {
  if (opening.feedBusy) return;
  opening.feedBusy = true;
  opening.box.torrentError = null;
  opening.box.failed = false;
  let feed: Feed;
  try {
    feed = await readFeed(url);
  } catch (e) {
    opening.feedBusy = false;
    // Not a feed after all: an ordinary link that happened to look like one.
    if (String(e).includes('not_feed')) {
      openOrdinaryLink(url);
      return;
    }
    failTorrent(feedFailureText(e));
    opening.linkOpen = true;
    return;
  }
  opening.feedBusy = false;
  const items = sortFeedItems(feed.items.filter(isOpenable));
  if (!items.length) {
    failTorrent(t('feed.empty'));
    opening.linkOpen = true;
    return;
  }
  if (items.length === 1) {
    await pickFeedItem(url, items[0]);
    return;
  }
  // Left open, the box would come back when the picker is dismissed.
  opening.linkOpen = false;
  opening.feedPick = { url, feed, items };
}

/**
 * Open one item of a feed as a torrent, remembering the feed with it. First it
 * asks whether this is the **next upload of a season already on disk**: a torrent
 * from this very feed with the same release stem is the one being replaced.
 */
export async function pickFeedItem(url: string, item: FeedItem) {
  opening.feedPick = null;
  opening.feedBusy = true;
  opening.box.torrentError = null;
  let resolved: { magnet: string; infoHash: string };
  try {
    resolved = await resolveFeedItem(item);
  } catch (e) {
    failTorrent(feedFailureText(e));
    opening.linkOpen = true;
    return;
  } finally {
    opening.feedBusy = false;
  }
  const { magnet, infoHash } = resolved;
  if (infoHash) expectFeed(infoHash, { url, item: item.title });

  const predecessor = rememberedTorrents().find(
    (known) =>
      known.feed?.url === url &&
      known.infoHash !== infoHash.toLowerCase() &&
      findFeedUpdate([item], known.infoHash, known.feed.item) === item,
  );
  // The name resemblance is for a season that arrived some other way. For a torrent from this same
  // feed the stem has given the exact answer, and a resemblance would only be the other codec.
  const lookalike = predecessor ? null : findSupersededTorrent(magnet);
  const superseded = predecessor ?? (lookalike?.feed?.url === url ? null : lookalike);
  if (superseded) {
    opening.linkOpen = false;
    openUpdateDialog(superseded, magnet, predecessor ? item.title : null);
    return;
  }
  await openTorrent(magnet);
}

/**
 * Whether the feeds of the torrents on the start screen hold anything newer: one
 * request per feed, sequential, at most once per `FEED_RECHECK_MS`.
 */
const feedReadAt = new Map<string, number>();
let feedSweep = false;

export async function checkFeedUpdates(rows: TorrentRow[]) {
  if (feedSweep) return;
  const byFeed = new Map<string, RememberedTorrent[]>();
  for (const row of rows) {
    const feed = row.known?.feed;
    if (!feed) continue;
    if (Date.now() - (feedReadAt.get(feed.url) ?? 0) < FEED_RECHECK_MS) continue;
    byFeed.set(feed.url, [...(byFeed.get(feed.url) ?? []), row.known!]);
  }
  if (!byFeed.size) return;
  feedSweep = true;
  try {
    for (const [url, knowns] of byFeed) {
      feedReadAt.set(url, Date.now());
      const feed = await readFeed(url).catch((e) => {
        // A feed that is down says nothing about the torrent: no update is offered.
        console.warn('[feed] check failed:', url, e);
        return null;
      });
      if (feed) noteFeedUpdates(feed, knowns);
    }
  } finally {
    feedSweep = false;
  }
}

function noteFeedUpdates(feed: Feed, knowns: RememberedTorrent[]) {
  for (const known of knowns) {
    if (!known.feed) continue;
    const found = findFeedUpdate(feed.items, known.infoHash, known.feed.item);
    if (found) torrent.feedUpdates[known.infoHash] = found;
    else delete torrent.feedUpdates[known.infoHash];
  }
}

/**
 * The update button on a torrent that came from a feed: read the feed now.
 * Without an update it falls through to the manual dialog, where a different
 * link can still be pasted.
 */
export async function checkFeedUpdate(known: RememberedTorrent) {
  const origin = known.feed;
  if (!origin || opening.feedChecking) return;
  opening.feedChecking = known.infoHash;
  try {
    const feed = await readFeed(origin.url);
    feedReadAt.set(origin.url, Date.now());
    noteFeedUpdates(feed, [known]);
    const found = torrent.feedUpdates[known.infoHash];
    if (found) {
      const { magnet, infoHash } = await resolveFeedItem(found);
      if (infoHash) expectFeed(infoHash, { url: origin.url, item: found.title });
      openUpdateDialog(known, magnet, found.title);
      return;
    }
    showOsd(t('feed.update_none'));
  } catch (e) {
    console.warn('[feed] update check failed:', e);
    showOsd(t('feed.check_failed'));
  } finally {
    opening.feedChecking = null;
  }
  openUpdateDialog(known);
}

/**
 * A feed pasted into the update dialog: attach it, and look for the upload. The
 * item the torrent came from is found **by hash**; where the feed names none,
 * the dialog says so rather than attaching a guess. Nothing is applied: a found
 * upload is put in the field, and the viewer presses the button again.
 */
async function attachFeedInUpdate(known: RememberedTorrent, url: string) {
  opening.updateBusy = true;
  opening.updateError = null;
  opening.updateNote = null;
  try {
    const feed = await readFeed(url);
    const own = itemForHash(feed.items, known.infoHash);
    const base = own?.title ?? known.feed?.item;
    if (!base) {
      opening.updateError = t('feed.not_this_torrent');
      return;
    }
    setTorrentFeed(known.infoHash, { url, item: base });
    const updated = { ...known, feed: { url, item: base } };
    opening.updateFor = updated;
    const found = findFeedUpdate(feed.items, known.infoHash, base);
    feedReadAt.set(url, Date.now());
    if (!found) {
      delete torrent.feedUpdates[known.infoHash];
      opening.updateValue = '';
      opening.updateNote = t('feed.attached');
      void refreshTorrents();
      return;
    }
    torrent.feedUpdates[known.infoHash] = found;
    const { magnet, infoHash } = await resolveFeedItem(found);
    if (infoHash) expectFeed(infoHash, { url, item: found.title });
    opening.updateValue = magnet;
    opening.updateSuggested = true;
    opening.updateFeedItem = found.title;
    void refreshTorrents();
  } catch (e) {
    opening.updateError = String(e).includes('not_feed')
      ? t('feed.not_feed')
      : feedFailureText(e);
  } finally {
    opening.updateBusy = false;
  }
}
