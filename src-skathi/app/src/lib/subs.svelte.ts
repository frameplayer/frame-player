/**
 * Subtitle search and download (OpenSubtitles).
 *
 * A hash match is the same release and already in sync, a title match a guess, so the panel says which one produced
 * the list. The hash is only sent for a file outside the private folders: it names what is being watched as surely as
 * a stored position does.
 */

import {
  SUB_CHANGED,
  subsAccount,
  subsDeleteFile,
  subsDownload,
  subsLogin,
  subsLogout,
  subsSearch,
  type SubHit,
  type SubsAccount,
} from '$host/subtitle-search';
import { tick } from 'svelte';
import { getProperty } from '$host/mpv';

import { displayName, parseEpisode, type EpisodeRef } from '$lib/format';
import { downloadedSubIdentity, forgetDownloadedSub, isPrivatePath, rememberDownloadedSub } from '$lib/history.svelte';
import { locale, t } from '$lib/i18n.svelte';
import { languageName, openSubtitlesLanguages, parseLangList } from '$lib/languages';
import { showOsd } from '$lib/osd.svelte';
import { attachSecondSub, attachTrack, player, removeSubTrack, type Track } from '$lib/player.svelte';
import { subSpeedFactor } from '$lib/sub-speed';
import { rememberSecondTrack, setSubSpeedHere, viewerAttaches } from '$lib/tracks.svelte';

/// Told of a search answered by a hash match: covers.svelte.ts registers itself, so this module does not import it.
type ExactHook = (path: string, dur: number, hit: SubHit) => void;
const exactHooks: ExactHook[] = [];
export function onExactSubtitle(hook: ExactHook) {
  exactHooks.push(hook);
}

export type { SubHit, SubsAccount };

/** Registration. Not verified: the site answers programmatic requests with 403, for pages known to exist too. */
export const OPENSUBTITLES_SIGNUP = 'https://www.opensubtitles.com/en/users/sign_up';

class Subs {
  open = $state(false);
  query = $state('');
  lang = $state('');
  busy = $state(false);
  error = $state<string | null>(null);
  hits = $state<SubHit[] | null>(null);
  matchKind = $state<'hash' | 'title'>('title');
  /// The file's hash was looked up and matched nothing.
  hashTried = $state(false);
  hashBlocked = $state(false);
  quota = $state<{ remaining: number | null; reset: string | null } | null>(null);
  busyId = $state<number | null>(null);

  /// The subtitle languages this viewer has asked for, read from mpv (`openSubsDialog`).
  langPrefs = $state<string[]>([]);

  /// Which slot a download goes into.
  slot = $state<'main' | 'second'>('main');

  /// The video's own frame rate, read once when the panel opens. OpenSubtitles carries **no duration** for a
  /// subtitle, so the rate is what says whether one will fit: a 25 fps subtitle on a 23.976 fps file drifts.
  videoFps = $state<number | null>(null);

  /// Season and episode read off the file name. Sent with a title search, and so shown in the panel.
  episode = $state<EpisodeRef | null>(null);

  /// A subtitle just downloaded for another frame rate, and the stretch that would fit it. **Asked, never applied**:
  /// the fps on OpenSubtitles is what the uploader typed.
  fpsOffer = $state<{ subFps: number; videoFps: number; factor: number } | null>(null);

  // ---- The OpenSubtitles account ----------------------------------------
  //
  // Signing in is an upgrade, not a gate: signed out it is 5 downloads a day per IP, with an account 10–1000.

  account = $state<SubsAccount | null>(null);
  authOpen = $state(false);
  user = $state('');
  pass = $state('');
  remember = $state(false);
  authBusy = $state(false);
  authError = $state<string | null>(null);

  /// DOM handles the panel binds with `bind:this`. Not `$state`: nothing renders from them.
  inputEl: HTMLInputElement | null = null;
  authEl: HTMLDivElement | null = null;
  authUserEl: HTMLInputElement | null = null;

  /** The language filter: the viewer's preferences, else the interface language, and "any" always last. */
  languages = $derived([
    ...(this.langPrefs.length ? this.langPrefs : [locale()]).map((code) => ({
      value: code,
      label: languageName(code),
    })),
    { value: '', label: t('subs.lang_any') },
  ]);

  /// A tenth of a frame survives mpv reporting 23.976024, and is far tighter than any real pair.
  fpsOff(fps: number | null): boolean {
    return fps !== null && this.videoFps !== null && Math.abs(fps - this.videoFps) > 0.1;
  }
}

export const subs = new Subs();

/**
 * Bring the sign-in form fully into view, buttons included. Instant: a `focus()` nearby trims a *smooth* scroll short
 * of the bottom, `preventScroll` or not. Done twice by its caller, the second time on the next frame, for the box
 * still settling as the form unfolds.
 */
export function revealSubsAuth() {
  subs.authEl?.scrollIntoView({ block: 'end' });
}

export async function openSubsAuth() {
  subs.authOpen = true;
  subs.authError = null;
  await tick();
  // Focusing an input scrolls it into view by itself, which leaves the buttons under the fold.
  subs.authUserEl?.focus({ preventScroll: true });
  revealSubsAuth();
  requestAnimationFrame(revealSubsAuth);
}

/// Bumped when a sign-in or a sign-out starts: an account read begun before it is dropped.
let accountEpoch = 0;

export async function loadSubsAccount(refresh: boolean) {
  const mine = accountEpoch;
  try {
    const account = await subsAccount({ refresh });
    if (mine === accountEpoch) subs.account = account;
  } catch (e) {
    console.warn('account state failed:', e);
  }
}

export async function subsSignIn() {
  if (subs.authBusy || !subs.user.trim() || !subs.pass) return;
  accountEpoch++;
  subs.authBusy = true;
  subs.authError = null;
  try {
    subs.account = await subsLogin({
      username: subs.user.trim(),
      password: subs.pass,
      rememberPassword: subs.remember,
    });
    subs.authOpen = false;
    // The password's only home is the keychain, and only when it was asked for.
    subs.pass = '';
  } catch (e) {
    subs.authError = t('subs.sign_in_failed', { reason: String(e) });
  } finally {
    // Reads begun while it ran answer for the account before it.
    accountEpoch++;
    subs.authBusy = false;
  }
  // `/login` reports the account's allowance but not what is left of it today; `/infos/user` does.
  if (subs.account?.signed_in) void loadSubsAccount(true);
}

export async function subsSignOut() {
  accountEpoch++;
  subs.authBusy = true;
  subs.authError = null;
  try {
    subs.account = await subsLogout();
    subs.pass = '';
  } catch (e) {
    // The store kept the sign-in: the account stays on screen, and so does the way to retry.
    console.warn('sign out failed:', e);
    subs.authError = t('subs.sign_out_failed');
  } finally {
    // Reads begun while it ran answer for the account before it.
    accountEpoch++;
    subs.authBusy = false;
  }
}

/**
 * Take an external subtitle out of the session, and off the disk when it is one we downloaded: it is named after the
 * video, so `sub-auto=fuzzy` would bring it back at the next launch. A file we did not create is only detached.
 */
export async function removeSubtitle(track: Track) {
  const path = track.path;
  if (!(await removeSubTrack(track))) return;
  // Without the download's identity nothing says it is still the file this player wrote.
  const identity = path ? downloadedSubIdentity(path) : null;
  if (path && identity) {
    try {
      await subsDeleteFile({ path, sha256: identity });
      forgetDownloadedSub(path);
      showOsd(t('osd.sub_deleted'));
      return;
    } catch (e) {
      // Only the cleanup failed. A file that changed since is the viewer's now: no longer recorded as ours.
      if (e === SUB_CHANGED) forgetDownloadedSub(path);
      console.warn('deleting the subtitle file failed:', e);
    }
  }
  showOsd(t('osd.sub_removed'));
}

/// Bumped by every opening of the dialog: a search or a download begun for the one before is not shown in, or
/// attached through, this one.
let dialogEpoch = 0;

/// Whether a search or download begun in dialog `epoch` for `path` no longer belongs on screen.
const staleFor = (epoch: number, path: string | null) => epoch !== dialogEpoch || (player.filePath ?? null) !== path;

export async function openSubsDialog(slot: 'main' | 'second' = 'main') {
  const epoch = ++dialogEpoch;
  // Read before any wait: the query, the privacy check and the automatic search all answer for this one file. mpv's
  // `media-title` only when it was reported for this path: until then it can still be the last file's.
  const path = player.filePath ?? null;
  const own = player.mediaTitleOf === path ? player.ownTitle : null;
  const title = path ? (own ?? displayName(path, !/^[a-z][a-z0-9+.-]*:\/\//i.test(path.trim()))) : '';
  // A search still running for the last dialog no longer holds this one's back.
  subs.busy = false;
  subs.slot = slot;
  subs.fpsOffer = null;
  subs.error = null;
  subs.hits = null;
  subs.busyId = null;
  // **Asked of mpv, not of `settingsValues`**, which is empty until the settings dialog has been opened.
  subs.langPrefs = parseLangList(await getProperty('slang', 'string').catch(() => null));
  subs.lang = subs.langPrefs[0] ?? locale();
  // Prefilled with the title the player is showing. A release name carries the show and the episode in one string:
  // the title without the numbers is a far better query, and the numbers reach the right work.
  subs.episode = path ? parseEpisode(path) : null;
  subs.query = subs.episode?.title || title;
  subs.videoFps = player.hasFile
    ? await getProperty('container-fps', 'double').catch(() => null)
    : null;
  subs.open = true;
  subs.authOpen = false;
  subs.authError = null;
  // The live quota. Not while a sign-in or a sign-out is under way: its own answer is the account then.
  if (!subs.authBusy) void loadSubsAccount(true);
  await tick();
  subs.inputEl?.focus();
  subs.inputEl?.select();
  // A local file can be searched by hash with nothing typed. Not under an excluded folder: the host withholds the
  // hash there, and an automatic search would send the title. Nor once another file, or another opening of the
  // dialog, has taken over during the waits above.
  if (!path || path.includes('://') || isPrivatePath(path) || staleFor(epoch, path)) return;
  void runSubsSearch();
}

export async function runSubsSearch() {
  if (subs.busy) return;
  const epoch = dialogEpoch;
  const path = player.filePath ?? null;
  subs.busy = true;
  subs.error = null;
  try {
    const result = await subsSearch({
      path,
      query: subs.query.trim() || null,
      languages: openSubtitlesLanguages(subs.lang),
      season: subs.episode?.season ?? null,
      episode: subs.episode?.episode ?? null,
    });
    if (staleFor(epoch, path)) return;
    subs.hits = result.items;
    // A hash match names what the file is (`onExactSubtitle`).
    const exact = result.items.find((h) => h.hash_match && (h.tmdb_id || h.parent_tmdb_id));
    if (exact && path) for (const hook of exactHooks) hook(path, player.duration, exact);
    subs.matchKind = result.match_kind;
    subs.hashTried = result.hash_tried;
    subs.hashBlocked = result.hash_blocked;
  } catch (e) {
    console.warn('subtitle search failed:', e);
    if (staleFor(epoch, path)) return;
    subs.hits = null;
    subs.error = String(e).includes('no API key') ? t('subs.no_key') : t('subs.failed');
  } finally {
    if (epoch === dialogEpoch) subs.busy = false;
  }
}

export async function downloadSub(hit: SubHit) {
  if (subs.busyId !== null) return;
  const epoch = dialogEpoch;
  const path = player.filePath ?? null;
  subs.busyId = hit.file_id;
  subs.error = null;
  try {
    const result = await subsDownload({
      fileId: hit.file_id,
      videoPath: path,
      language: hit.language || 'sub',
    });
    // Recorded as ours before it is attached: only this later tells it from a subtitle the viewer made.
    rememberDownloadedSub(result.path, result.sha256);
    // For a file, or a dialog, that is no longer the one open: it stays where it was saved, not attached to this one.
    if (staleFor(epoch, path)) return;
    subs.quota = { remaining: result.remaining, reset: result.reset };
    // The same path a dropped .srt takes, which selects it and refreshes the track list.
    if (subs.slot === 'second') {
      if (await attachSecondSub(result.path)) {
        const added = [...player.subTracks].reverse().find((track) => track.path === result.path);
        if (added) rememberSecondTrack(added);
      }
    } else {
      viewerAttaches('sub');
      await attachTrack('sub', result.path);
    }
    // Not offered for the second slot: `sub-speed` is one option for both subtitles.
    subs.fpsOffer = subs.slot === 'second' ? null : fpsOfferFor(hit.fps);
    if (!subs.fpsOffer) subs.open = false;
  } catch (e) {
    console.warn('subtitle download failed:', e);
    if (staleFor(epoch, path)) return;
    // A spent quota (HTTP 406, with the time it renews) has a way out, signing in, so the form is opened here.
    const failure = e as { kind?: string; message?: string; reset?: string | null };
    if (failure?.kind === 'quota') {
      subs.error = failure.reset
        ? t('subs.quota_spent_reset', { time: failure.reset })
        : t('subs.quota_spent');
      if (!subs.account?.signed_in) void openSubsAuth();
    } else {
      subs.error = t('subs.download_failed_hint', {
        reason: failure?.message ?? String(e),
      });
    }
  } finally {
    if (epoch === dialogEpoch) subs.busyId = null;
  }
}

/// The question worth asking about a subtitle just downloaded, or null: nothing when the stretch is already in force.
function fpsOfferFor(subFps: number | null): typeof subs.fpsOffer {
  if (subFps === null || subs.videoFps === null || !subs.fpsOff(subFps)) return null;
  const factor = subSpeedFactor(subFps, subs.videoFps);
  if (Math.abs(factor - player.subSpeed) < 1e-4) return null;
  return { subFps, videoFps: subs.videoFps, factor };
}

export function answerFpsOffer(fit: boolean) {
  if (fit && subs.fpsOffer) setSubSpeedHere(subs.fpsOffer.factor);
  subs.fpsOffer = null;
  subs.open = false;
}
