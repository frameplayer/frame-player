/**
 * The announcement feed in the interface: which surface shows which entry, and when
 * (`shared/announce/README.md` is the contract). The host fetches, verifies and selects
 * (`announce.rs`); what was shown and dismissed is remembered on this device and never leaves it.
 *
 * - **"News and invitations" off means no request**: turning it off cancels the timers and forgets
 *   the entries, and `announceFetch` is the only path to the network.
 * - **The start screen is complete in its first frame**: `loadAnnouncements` reads the verified
 *   cache before the window is shown, and a fresher feed waits for the next time that screen is
 *   entered.
 * - **An announcement never interrupts** (`announce/pick.ts` has the conditions).
 */
import { untrack } from 'svelte';

import { getVersion, openUrl } from '$host/app';
import { announceCached, announceFetch, announceMedia, type Announcements } from '$host/catalog';

import { localize, readEntries, type Action, type Block, type Entry } from './announce/feed';
import { markAnnouncementSource, notePlaying } from './announce/played';
import { closePost, closeToast, surfaces, type Shown } from './announce/shown.svelte';
import { forAuto, forStart, forTitlebar, launchTriggers, type Memory, type Moment, type Trigger } from './announce/pick';
import { cast } from './cast.svelte';
import { chrome } from './chrome.svelte';
import { locale } from './i18n.svelte';
import { opening } from './open.svelte';
import { beginOpen, player } from './player.svelte';
import type { Attempt } from './latest';
import { overlays } from './overlays.svelte';
import { startScreen } from './start-screen.svelte';
import { wire } from './sync/wire.svelte';
import { whatsNew } from './whats-new.svelte';
import { mini } from './window-prefs.svelte';

export const STORE_KEY = 'frameplayer.announce';
const FIRST_FETCH_MS = 5000;
const FETCH_EVERY_MS = 6 * 3600 * 1000;
/// One more read after a refused pair: publishing writes the signature and then the feed, so a read
/// in between is refused for a few seconds.
const RETRY_REFUSED_MS = 5 * 60 * 1000;

interface Stored extends Memory {
  enabled: boolean;
  lastVersion: string | null;
}

class Announce {
  /// On by default.
  enabled = $state(true);
  /// The entries for this player, from the last verified feed.
  entries = $state.raw<Entry[]>([]);
  /// What the start screen shows, frozen while it is on screen.
  startEntries = $state.raw<Entry[]>([]);
  /// Media of a debug build pointed at a local server; null otherwise.
  devOrigin = $state<string | null>(null);
  memory = $state<Memory>({ shown: {}, dismissed: [] });
  /// This launch opened onboarding (a first start, or a repeated set-up): nothing is drawn in it.
  firstStart = $state(false);
  /// This launch has asked the host once, whatever it answered. The cache is enough for the button
  /// and the badge, never for the automatic surface: an entry taken down since would show itself
  /// once more and count a showing.
  checked = $state(false);
  /// What is open on screen (`announce/shown.svelte.ts`).
  get toast(): Shown | null {
    return surfaces.toast;
  }
  set toast(v: Shown | null) {
    surfaces.toast = v;
  }
  get post(): Shown | null {
    return surfaces.post;
  }
}

export const announce = new Announce();

let lastVersion: string | null = null;
let version = '';
let seq = 0;
/// Shown in this launch already (the automatic surface, at most once each).
const shownThisLaunch: string[] = [];
let triggers: Trigger[] = [];
let launchAnswered = false;

function loadStored() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<Stored> | null;
    if (!raw) return;
    announce.enabled = raw.enabled !== false;
    announce.memory = {
      shown: typeof raw.shown === 'object' && raw.shown ? raw.shown : {},
      dismissed: Array.isArray(raw.dismissed) ? raw.dismissed.filter((d) => typeof d === 'string') : [],
    };
    lastVersion = typeof raw.lastVersion === 'string' ? raw.lastVersion : null;
  } catch {
    /* a broken record is an empty one */
  }
}

function save() {
  const stored: Stored = { enabled: announce.enabled, ...$state.snapshot(announce.memory), lastVersion: version || lastVersion };
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(stored));
  } catch {
    /* nothing to do: the worst case is a notification shown once more */
  }
}

function take(answer: Announcements | null) {
  if (!answer) return;
  announce.devOrigin = answer.devOrigin;
  announce.entries = readEntries(answer.entries ?? [], { base: answer.base, devOrigin: answer.devOrigin });
  withdraw();
}

function isLive(entry: Entry): boolean {
  return liveOf(entry) !== null;
}

/// The entry as the last answer has it, null once it is withdrawn. A feed may correct an entry
/// under the same id, and what is drawn or acted on is the correction.
function liveOf(entry: Entry): Entry | null {
  return announce.entries.find((e) => e.id === entry.id) ?? null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What the last answer no longer carries goes from every surface now, the frozen start screen
 * included: a withdrawn entry's post and actions must not outlive it. What is still there stays as
 * it was on the start screen, for that must not change under the viewer.
 */
function withdraw() {
  announce.startEntries = announce.startEntries.filter(isLive);
  if (surfaces.toast) {
    const live = liveOf(surfaces.toast.entry);
    if (!live) surfaces.toast = null;
    else if (!same(live, surfaces.toast.entry)) surfaces.toast = { ...surfaces.toast, entry: live };
  }
  if (surfaces.post) {
    const live = liveOf(surfaces.post.entry);
    if (!live) closePost();
    else if (!same(live, surfaces.post.entry)) surfaces.post = { ...surfaces.post, entry: live };
  }
}

/// How long the window waits for the cached copy: the badge belongs to the first frame, but an
/// optional feature must not hold the window.
const CACHE_WAIT_MS = 1500;

/** Before the window is shown: the switch, the memory and the verified cache. No request. */
export async function loadAnnouncements(onboarding: boolean) {
  loadStored();
  version = await getVersion().catch(() => '');
  triggers = launchTriggers(lastVersion, version);
  announce.firstStart = onboarding;
  if (announce.enabled && version) {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), CACHE_WAIT_MS));
    take(await Promise.race([announceCached({ version }).catch(() => null), timeout]));
  }
  announce.startEntries = announce.entries;
  save();
}

let retry: ReturnType<typeof setTimeout> | undefined;
/// Reads asked and the newest one applied: a late answer is not drawn over a newer one, or an entry
/// withdrawn meanwhile would come back.
let asked = 0;
let applied = 0;

async function fetchNow(again = true) {
  if (!announce.enabled || !version) return;
  const mine = ++asked;
  const answer = await announceFetch({ version }).catch(() => null);
  if (!announce.enabled) return;
  if (mine < applied) return;
  applied = mine;
  take(answer);
  announce.checked = true;
  clearTimeout(retry);
  if (answer?.refused && again) retry = setTimeout(() => void fetchNow(false), RETRY_REFUSED_MS);
  // Never while somebody is looking at the start screen: it takes the fresh list when entered next
  // (`initAnnounce`).
  if (!startScreen.showEmpty) announce.startEntries = announce.entries;
}

/** "News and invitations": off forgets everything drawn and stops the requests. */
export function setNewsEnabled(on: boolean) {
  announce.enabled = on;
  if (!on) {
    // Whatever is still in flight was asked before the switch: never drawn, even if it is turned
    // back on.
    applied = ++asked;
    announce.entries = [];
    announce.startEntries = [];
    announce.toast = null;
    closePost();
  }
  save();
}

function moment(): Moment {
  return {
    firstStart: announce.firstStart || overlays.onboarding,
    fullscreen: chrome.fullscreen,
    mini: mini.on,
    casting: cast.active,
    inRoom: wire.on,
    startScreen: startScreen.showEmpty,
    covered: overlays.any || overlays.room || opening.linkOpen || whatsNew.open,
  };
}

export const titlebarEntry = (): Entry | null => (announce.enabled ? forTitlebar(announce.entries, moment()) : null);
export const startEntry = (): Entry | null =>
  announce.enabled ? forStart(announce.startEntries, announce.memory, moment()) : null;

export function openPost(entry: Entry, autoClose = 0) {
  const live = liveOf(entry);
  if (!live) return;
  surfaces.toast = null;
  surfaces.post = { entry: live, autoClose, seq: ++seq };
}

export { closePost, closeToast, type Shown };

/** The badge and the automatic surface go; the title-bar button stays as the quiet way back. */
export function dismiss(entry: Entry) {
  if (!announce.memory.dismissed.includes(entry.id)) announce.memory.dismissed.push(entry.id);
  if (announce.toast?.entry.id === entry.id) announce.toast = null;
  if (announce.post?.entry.id === entry.id) closePost();
  save();
}

/** `open` goes to the browser: the player never downloads or runs what a feed names. */
export function runAction(entry: Entry, action: Action) {
  // A post left open across a withdrawal or a correction acts on nothing: the id remembers an
  // entry, it does not authorize its links.
  const live = liveOf(entry);
  if (!live || !live.post.actions.some((a) => same(a, action))) {
    closePost();
    return;
  }
  if (action.kind === 'dismiss') {
    dismiss(entry);
    return;
  }
  void openUrl(localize(action.url, locale())).catch(() => {});
}

/** The site's page that plays a YouTube video by id, without cookies (`shared/announce/README.md`). */
export function embedUrl(id: string): string {
  return `https://frameplayer.app/embed?v=${encodeURIComponent(id)}`;
}

/**
 * A video block's poster pressed; there is no web view to play it in the post. The first source
 * this player can play wins: a file plays in the player, a YouTube id opens the site's page in the
 * browser. `play` is passed in so this module does not depend on the opening code.
 */
export function playVideo(
  block: Extract<Block, { type: 'video' }>,
  play: (url: string, subtitle: string | null, run: Attempt) => void,
) {
  for (const source of block.sources) {
    if (source.type === 'file') {
      const lang = locale();
      closePost();
      // The open is begun here so that its own attempt is what the history leaves out (played.ts).
      const run = beginOpen();
      markAnnouncementSource(source.src, run);
      play(source.src, source.subtitles[lang] ?? null, run);
      return;
    }
    if (source.type === 'youtube') {
      void openUrl(embedUrl(source.id)).catch(() => {});
      return;
    }
  }
}

function showAuto(entry: Entry) {
  const a = entry.show.auto;
  if (!a) return;
  shownThisLaunch.push(entry.id);
  announce.memory.shown[entry.id] = (announce.memory.shown[entry.id] ?? 0) + 1;
  save();
  if (a.as === 'post') openPost(entry, a.autoClose);
  else announce.toast = { entry, autoClose: a.autoClose, seq: ++seq };
}

// ---- media ------------------------------------------------------------------

const media = new Map<string, Promise<string | null>>();

/**
 * An image or a poster as a blob URL, fetched by the host (allowed hosts only, only what the
 * verified feed names, checked against its digest). One fetch per address for the life of the page.
 */
export function mediaUrl(src: string, sha256: string): Promise<string | null> {
  const key = `${src}#${sha256}`;
  let p = media.get(key);
  if (!p) {
    p = announceMedia({ url: src, sha256 })
      .then((bytes) => URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>])))
      .catch((e) => {
        console.info('announcement media not loaded:', e);
        media.delete(key);
        return null;
      });
    media.set(key, p);
  }
  return p;
}

// ---- standing effects --------------------------------------------------------

function fullscreenOrMini() {
  return chrome.fullscreen || mini.on;
}

/** **Must be called from a component's initialization** (`$effect`). */
export function initAnnounce() {
  // An announcement's video is kept out of the history for its own playback only (played.ts).
  $effect(() => notePlaying(player.filePath));

  $effect(() => {
    if (!announce.enabled) return;
    const first = setTimeout(() => void fetchNow(), FIRST_FETCH_MS);
    const every = setInterval(() => void fetchNow(), FETCH_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
      clearTimeout(retry);
    };
  });

  // `untrack`: a fetch that lands while the start screen is up must not change the badge under the
  // viewer.
  $effect(() => {
    if (startScreen.showEmpty) untrack(() => (announce.startEntries = announce.entries));
  });

  // A notification over the start screen goes when the start screen does.
  $effect(() => {
    if (!startScreen.showEmpty || fullscreenOrMini()) announce.toast = null;
  });

  // `launch`/`after-update` are answered at the first start screen of this launch (a launch with a
  // file defers them there), `start-screen` at any. The delay is waited out and the rules asked
  // again.
  $effect(() => {
    if (!announce.enabled || !announce.checked || announce.toast || announce.post) return;
    const now = launchAnswered ? (['start-screen'] as Trigger[]) : triggers;
    const entry = forAuto(announce.entries, announce.memory, moment(), now, shownThisLaunch);
    if (!entry) return;
    const timer = setTimeout(
      () => {
        launchAnswered = true;
        const still = forAuto(announce.entries, announce.memory, moment(), now, shownThisLaunch);
        if (still?.id === entry.id) showAuto(entry);
      },
      (entry.show.auto?.delay ?? 0) * 1000,
    );
    return () => clearTimeout(timer);
  });
}
