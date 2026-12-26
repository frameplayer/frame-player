/**
 * What this file needs in order to play the way the viewer wants: which audio
 * and subtitle track, and how far either has to be nudged in time.
 *
 * Those two are one concern rather than two, which is also why they share a
 * store: both answer "how does this source have to be played", both outlive
 * finishing it, and both are things mpv keeps across a file change and would
 * otherwise leak into the next episode.
 *
 * **A remembered track is a description, not an id.** Track ids are positions
 * inside one file — the Russian dub that is #2 in episode 1 is routinely #3 in
 * episode 2 — so a choice is stored as a descriptor and resolved by scoring
 * against whatever the next file turns out to have (`matchTrack`). Below the
 * matcher's floor nothing is applied at all and mpv's own `alang`/`slang`
 * stands, which is the right answer for an episode that simply has no Russian
 * dub.
 *
 * **And it cannot be applied once, on `file-loaded`.** External subtitles found
 * by `sub-auto` turn up a beat later, and setting `sid` to an id that does not
 * exist yet silently selects nothing. So the restore is a standing effect that
 * re-runs as tracks appear, holding the score it already acted on so a better
 * candidate can still displace it — with a deadline, so a track that never
 * arrives (the file was re-encoded, the external subtitle is gone) cannot
 * hijack a choice the viewer made by hand in the meantime.
 */

import { command, getProperty, setProperty } from '$host/mpv';

import { cast, castRefusesAudio, castSwitchAudio, castSwitchSub } from './cast.svelte';
import { isLocalFile } from './source';
import { publishTrack, wire } from './sync/wire.svelte';
import { withFileDialog } from './chrome.svelte';
import {
  delaysFor,
  rememberDelay,
  rememberSubSpeed,
  rememberTrack,
  subSpeedFor,
  trackChoiceFor,
  trackWishFor,
} from './history.svelte';
import { withPicked } from './plugins/handover';
import { pluginSourceOf, pluginTrackPicked, subtitleAttached, type CarriedTracks, type TrackChoice } from './plugins/sources';
import { onDeviceOffset, output } from './audio-output.svelte';
import { locale, t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { validPlace, type LinePlace } from './second-line';
import { SUB_SPEED_PRESETS, isPreset, isUnitSpeed, type SubSpeedPreset } from './sub-speed';
import {
  describeTrack,
  loadTracks,
  matchTrack,
  nudgeDelay,
  pickAndAttachTrack,
  pickSecondSub,
  player,
  readList,
  resetDelay,
  roundDelay,
  selectSecondSub,
  selectTrack as mpvSelectTrack,
  type Track,
  type TrackWish,
} from './player.svelte';
import type { TrackKind } from './sync/protocol';

/// How long a pending restore may wait for its track to appear.
const RESTORE_WINDOW_MS = 5000;

/// A delay is dialed in by repeated presses; only where it settles is worth
/// writing down.
const DELAY_WRITE_MS = 400;

/// Re-read the lists this long after acting: the `selected` flags are what the
/// track menu ticks and they are stale until mpv has processed the change.
const RELIST_MS = 200;

type PendingTracks = {
  path: string;
  audio?: TrackWish;
  sub?: TrackWish;
  /// The second subtitle. Never shared with a room and never legacy-shaped.
  sub2?: TrackWish;
  /// What to look for where nothing matches `audio` or `sub`: the plugin's words for its film, when a stream
  /// took over from another and the viewer's own track (`audio`, `sub`) is not in it.
  orAudio?: TrackWish;
  orSub?: TrackWish;
  /// The kinds `orAudio` and `orSub` stand in for now: the viewer's own track, once it is there, is taken over
  /// them whatever either scored.
  fell?: { audio: boolean; sub: boolean };
  /// Legacy ids, exact in the file they were stored for.
  aid?: string;
  sid?: string;
  /// How good the match already acted on was, per kind. A better one can still
  /// turn up: external subtitles arrive a beat after `file-loaded`, and an .srt
  /// named like the episode should win over a generic embedded track.
  applied: { audio: number; sub: number; sub2: number };
  until: number;
};

let pending: PendingTracks | null = null;
let delayWriteTimer: ReturnType<typeof setTimeout> | undefined;

/// A plugin's words for a track as the matcher takes them; null for a number.
export function wishOfPlugin(choice: TrackChoice): TrackWish | null {
  if (choice === false) return 'no';
  if (typeof choice === 'number') return null;
  return { lang: choice.lang ?? null, title: choice.title ?? null, codec: null, forced: null, index: -1 };
}

/**
 * The tracks as the viewer has them now, for the stream that takes over from this one (`plugins/handover.ts`).
 * By description, as a remembered choice: the numbers are this stream's. Nothing is said of a kind whose list is
 * not read yet, nor of a mix of several, which is this file's alone. Nothing is written down.
 */
export function tracksToCarry(): CarriedTracks {
  // What this stream was itself handed and has not got yet goes on to the next.
  const { path: _, ...due } = owed && owed.path === player.filePath ? owed : { path: '', files: [] };
  if (player.tracksOf !== player.filePath) return due;
  const files: CarriedTracks['files'] = [];
  const wish = (list: Track[], on: Track | undefined): TrackWish | undefined => (on ? describeTrack(on, list) : list.length ? 'no' : undefined);
  for (const [kind, list] of [['audio', player.audioTracks], ['sub', player.subTracks]] as const) {
    for (const track of list) if (track.external && track.path && isLocalFile(track.path)) files.push({ kind, path: track.path });
  }
  const late = due.files.filter((file) => !files.some((one) => one.path === file.path));
  files.push(...late);
  const second = player.subTracks.find((track) => track.secondary);
  const heard = player.audioTracks.find((track) => track.selected);
  return {
    files,
    ...(heard && !audioMix.multi ? { audio: describeTrack(heard, player.audioTracks) } : {}),
    sub: wish(player.subTracks, player.subTracks.find((track) => track.selected)),
    ...(second ? { sub2: describeTrack(second, player.subTracks) } : {}),
    // The one that is on stands in for theirs until their file is there.
    ...(due.audio && late.some((file) => file.kind === 'audio') ? { audio: due.audio } : {}),
    ...(due.sub && late.some((file) => file.kind === 'sub') ? { sub: due.sub } : {}),
    ...(due.sub2 && late.some((file) => file.kind === 'sub') ? { sub2: due.sub2 } : {}),
  };
}

/// What was carried to this file, its files until each is attached, its tracks as the viewer last chose them.
let owed: (CarriedTracks & { path: string }) | null = null;

/// How long one of a plugin's subtitle files is waited for before the next is added (one that failed adds no track).
const SUB_ADD_MS = 15_000;

/// The subtitle tracks mpv has now, the ones from a file with its address. Asked of mpv: the mirror's own read may
/// be overtaken by a newer one, and what is waited for here is one file and not a number of tracks.
async function subsInMpv(): Promise<{ id: number; url: string | null }[]> {
  return readList('track-list', async (base) => {
    if ((await getProperty(`${base}/type`, 'string').catch(() => null)) !== 'sub') return null;
    const id = await getProperty(`${base}/id`, 'int64').catch(() => null);
    return id === null ? null : { id: Number(id), url: await getProperty(`${base}/external-filename`, 'string').catch(() => null) };
  });
}

const timesIn = async (url: string): Promise<number> => (await subsInMpv()).filter((track) => track.url === url).length;

/// A plugin's subtitle files (`Film.subtitles`), after the film's own tracks and in its order. `sub-add` opens
/// them under the film's per-file options: through the gate, with its headers. A per-file option list keeps one
/// value of a name, so two `sub-files-append` there would leave the last alone (measured): hence `sub-add`, once
/// the film is loaded. A choice by number past the film's own tracks names one of these, so it is made again
/// once they are there; by words it is the restore's (`applyPending`), which sees them arrive.
async function addPluginSubtitles(path: string, files: readonly { url: string; title: string; lang: string }[], choice: TrackChoice | null, carried?: TrackWish) {
  // While they arrive a choice by words stays armed past its usual window (`applyPending`).
  const job: NonNullable<typeof arriving> = { path, choice, carried, stands: true };
  arriving = job;
  try {
    for (const file of files) {
      if (player.filePath !== path) return;
      // `async`: mpv_command waits for a `sub-add` until its file is read, a slow server's included, and the page's
      // thread with it. Each is waited for here instead, by the track it adds, so that they keep their order.
      const before = await timesIn(file.url);
      const added = command('async', ['sub-add', file.url, 'auto', file.title, file.lang]).then(
        () => true,
        (e) => (console.warn('[plugins] a subtitle file was not added:', e), false),
      );
      if (!(await added)) continue;
      const until = performance.now() + SUB_ADD_MS;
      while (player.filePath === path && performance.now() < until && (await timesIn(file.url)) <= before) await new Promise((r) => setTimeout(r, 100));
    }
    await pickNumbered(job, files);
  } finally {
    if (arriving === job) arriving = null;
  }
  // The list was read as the files arrived, before the choice: read again, so the menu ticks the track that plays.
  setTimeout(() => void loadTracks(), 200);
}

async function pickNumbered(job: NonNullable<typeof arriving>, files: readonly { url: string }[]) {
  const { path } = job;
  // The last file is in: a choice by words gets one more window from here, as it would from a file's start.
  if (pending?.path === path) pending.until = Math.max(pending.until, Date.now() + RESTORE_WINDOW_MS);
  // A subtitle the viewer picked meanwhile is theirs: the plugin's choice is not put back over it.
  const mine = () => player.filePath === path && job.stands;
  // The viewer's own subtitle of the stream before goes first, where this one has it; none is a choice too.
  if (typeof job.choice === 'number' && job.carried && mine()) {
    await loadTracks();
    if (job.carried === 'no' || (job.carried && matchTrack(player.subTracks, job.carried))) return;
  }
  if (typeof job.choice !== 'number' || !mine()) return;
  // Counted over the stream's own tracks and then its files; one that did not come leaves its number to nobody.
  const there = await subsInMpv();
  const inside = there.filter((track) => track.url === null).length;
  const id = job.choice <= inside ? job.choice : there.find((track) => track.url === files[(job.choice as number) - inside - 1]?.url)?.id;
  if (id === undefined) return;
  if (mine() && (await getProperty('sid', 'string').catch(() => null)) !== String(id) && mine()) {
    // The film's per-file option already says this number, which named no track when the film opened, and mpv
    // took another: setting the same value again changes nothing (measured), so the choice is let go of first.
    await command('set', ['sid', 'no']).catch(() => {});
    if (mine()) await command('set', ['sid', String(id)]).catch(() => {});
  }
}

/// The plugin's subtitle files still being added to a file, and what is to be on once they are there: its plugin's
/// choice, for as long as the viewer has not picked another (`stands`).
let arriving: { path: string; choice: TrackChoice | null; carried?: TrackWish; stands: boolean } | null = null;

/// The viewer picked a track, or attached one: what was to be put on over it is not theirs any more.
function pickedOver(kind: 'audio' | 'sub') {
  if (kind === 'sub' && arriving) arriving.stands = false;
  if (owed) delete owed[kind];
}

/**
 * The variant that plays was chosen again while its subtitle files are on their way: what its plugin named goes on
 * once it is there, over whatever was picked since. False when nothing is on its way.
 */
export function namedAgain(): boolean {
  if (!arriving || arriving.path !== player.filePath) return false;
  pickedOver('sub');
  arriving.choice ??= 1;
  arriving.carried = undefined;
  arriving.stands = true;
  const wish = wishOfPlugin(arriving.choice);
  if (wish) followRoomTrack('sub', wish);
  return true;
}

/// One of the viewer's own files, to the stream that took over. Owed to the film until it is in the list: one that
/// could not be added here is tried again with the next.
async function attachCarried(path: string, file: CarriedTracks['files'][number]) {
  const added = await command(file.kind === 'sub' ? 'sub-add' : 'audio-add', [file.path, 'auto']).then(() => true, () => false);
  if (!added) return;
  await loadTracks().catch(() => {});
  if (owed?.path === path) owed.files = owed.files.filter((one) => one !== file);
}

/// Arm the restore for the file that has just loaded.
export function restoreTrackChoice() {
  pending = null;
  // The graph went with the previous file (it is a file-local option); the
  // menu's mode goes with it, so every file opens on one track.
  audioMix.multi = false;
  audioMix.ticked = [];
  graphIds = [];
  if (!player.filePath) return;
  const legacy = trackChoiceFor(player.filePath);
  // A plugin that named a track for its film is followed, over what was picked here before: it may
  // be what the viewer chose on its own page a second ago. Named by its number it is already mpv's
  // option for the file (`plugins/film.ts`), and there is nothing to look for.
  const film = pluginSourceOf(player.filePath);
  // Another stream of the film that was playing: the viewer's own tracks go before both.
  const carried = withPicked(film?.carried, film?.picked);
  const path = player.filePath;
  owed = carried ? { ...carried, path, files: [...carried.files] } : null;
  const coming = film?.subtitles?.length ? addPluginSubtitles(path, film.subtitles, film.subtitle, carried?.sub) : null;
  const addCarried = (kind: 'audio' | 'sub') => {
    if (player.filePath !== path) return;
    for (const file of carried?.files ?? []) if (file.kind === kind) void attachCarried(path, file);
  };
  addCarried('audio');
  // A subtitle named by its number is counted before the viewer's files.
  if (coming && typeof film?.subtitle === 'number') void coming.finally(() => addCarried('sub'));
  else addCarried('sub');
  const audioHere = film?.audio != null ? wishOfPlugin(film.audio) : trackWishFor(player.filePath, 'audio');
  const subHere = film?.subtitle != null ? wishOfPlugin(film.subtitle) : trackWishFor(player.filePath, 'sub');
  const audio = carried?.audio ?? audioHere;
  const sub = carried?.sub ?? subHere;
  const sub2 = carried ? carried.sub2 : trackWishFor(player.filePath, 'sub2');
  // `secondary-sid` survives a `loadfile` as an id (measured on 0.41), and an id
  // means nothing in the next file — its #3 is whatever that file has as #3. So
  // every file starts with the second slot empty, and only a remembered choice
  // fills it again, by description, like the first.
  if (!sub2) void command('set', ['secondary-sid', 'no']).catch(() => {});
  // mpv's subtitle renderer never draws the second line — sublines.lua
  // does, on mpv's OSD (see second-line.ts). Per file rather than once, because an `initialOptions`
  // value is the one a viewer's mpv.conf overrides, and two copies of the line
  // would be the result.
  void command('set', ['secondary-sub-visibility', 'no']).catch(() => {});
  if (!legacy && !audio && !sub && !sub2) return;
  pending = {
    path: player.filePath,
    audio: audio ?? undefined,
    sub: sub ?? undefined,
    sub2: sub2 ?? undefined,
    orAudio: (carried?.audio && audioHere) || undefined,
    orSub: (carried?.sub && subHere) || undefined,
    // A kind the plugin chose for is its own: an id the player kept for the address from before is not put over it.
    aid: film?.audio != null ? undefined : legacy?.aid,
    sid: film?.subtitle != null ? undefined : legacy?.sid,
    applied: { audio: 0, sub: 0, sub2: 0 },
    until: Date.now() + RESTORE_WINDOW_MS,
  };
  // Immediately, as well as reactively, and for two reasons. The race: `pending`
  // is a plain `let`, so arming it triggers nothing — the effect below next runs
  // when a track list *changes*, and if this file's list finished loading before
  // `file-loaded` reached us, no further change is coming and the restore would
  // silently never apply. And the delay: mpv has already picked a track by its
  // own `alang` and is decoding it, so every millisecond before the switch is a
  // moment of the wrong dub. There is nothing to wait for when the list is
  // already here.
  applyPending(player.audioTracks, player.subTracks);
}

/**
 * Act on the pending restore against the lists as they stand right now.
 *
 * The lists are **arguments rather than reads**, so the effect below cannot
 * fail to depend on them: a bare `void player.audioTracks` to "register the
 * dependency" is the shape that has caught this project before, since an
 * expression statement is exactly what a compiler or a minifier is entitled to
 * drop. An argument is evaluated.
 *
 * Returns without doing anything while there is nothing to act on — the caller
 * keeps waiting, because the list is still filling up.
 */
function applyPending(audioList: Track[], subList: Track[]) {
  const want = pending;
  if (!want) return;
  // Not run out while the film's own subtitle files are still coming: the one it asked for may be the last.
  if (player.filePath !== want.path || (Date.now() > want.until && arriving?.path !== want.path)) {
    pending = null;
    return;
  }
  // The lists still describe the previous file until this one's are read, and
  // a match against them acts on that file's flags: its second subtitle reads
  // as "already in the slot", so the restore stood down and the next file
  // opened without it. Only this file's own list is worth acting on.
  if (player.tracksOf !== want.path) return;
  const audioWish = wishIn(audioList, want.audio, want.orAudio);
  const subWish = wishIn(subList, want.sub, want.orSub);
  const fell = { audio: audioWish !== want.audio, sub: subWish !== want.sub };
  if (want.fell?.audio && !fell.audio) want.applied.audio = 0;
  if (want.fell?.sub && !fell.sub) want.applied.sub = 0;
  want.fell = fell;
  const audioScore = applySavedTrack('aid', audioWish, want.aid, audioList, want.applied.audio);
  const subScore = applySavedTrack('sid', subWish, want.sid, subList, want.applied.sub);
  // The second slot may not take the track the first one is getting: mpv would
  // accept the id and show one subtitle where two were remembered. Which track
  // that is comes from the same match the first slot just acted on, not from
  // `selected`, which is stale until the list is read again.
  const firstWish = subWish && subWish !== 'no' ? matchTrack(subList, subWish)?.track : undefined;
  const first = firstWish ?? subList.find((track) => track.selected);
  const sub2Score = applySavedTrack(
    'secondary-sid',
    want.sub2,
    undefined,
    subList.filter((track) => track !== first),
    want.applied.sub2,
  );
  if (
    audioScore === want.applied.audio &&
    subScore === want.applied.sub &&
    sub2Score === want.applied.sub2
  ) {
    return;
  }
  want.applied = {
    audio: audioScore ?? want.applied.audio,
    sub: subScore ?? want.applied.sub,
    sub2: sub2Score ?? want.applied.sub2,
  };
  // The pending entry stays until its deadline: a better match can still arrive,
  // and a manual pick clears it in `selectTrack`.
  setTimeout(() => void loadTracks(), RELIST_MS);
}

/// The wish to look for in `list`: the first, or `or` where this file has no such track.
function wishIn(list: Track[], first: TrackWish | undefined, or: TrackWish | undefined): TrackWish | undefined {
  return or && first && first !== 'no' && !matchTrack(list, first) ? or : first;
}

/**
 * Resolve one remembered choice against the list this file actually has.
 *
 * Returns the score it acted on, or null while there is nothing to act on yet —
 * the caller keeps waiting, because the list is still filling up. A missing
 * track is not a failure: no candidate clears the matcher's floor, and mpv's own
 * choice stands.
 */
function applySavedTrack(
  prop: 'aid' | 'sid' | 'secondary-sid',
  wish: TrackWish | undefined,
  legacyId: string | undefined,
  list: Track[],
  already: number,
): number | null {
  if (wish === 'no') {
    if (already > 0) return already;
    void command('set', [prop, 'no']).catch(() => {});
    return Number.MAX_SAFE_INTEGER;
  }
  if (wish) {
    const found = matchTrack(list, wish);
    if (!found || found.score <= already) return already || null;
    const second = prop === 'secondary-sid';
    if (second ? !found.track.secondary : !found.track.selected) {
      void (async () => {
        // The main slot cannot take the second slot's track (mpv answers
        // success and changes nothing), so a remembered main choice that the
        // second slot is holding — a stale id from the previous file — frees it.
        if (prop === 'sid' && found.track.secondary) {
          await command('set', ['secondary-sid', 'no']).catch(() => {});
        }
        await command('set', [prop, String(found.track.id)]).catch(() => {});
      })();
    }
    return found.score;
  }
  // No descriptor: an entry written before choices described themselves.
  if (!legacyId) return Number.MAX_SAFE_INTEGER;
  if (legacyId !== 'no' && !list.some((track) => String(track.id) === legacyId)) return null;
  void command('set', [prop, legacyId]).catch(() => {});
  return Number.MAX_SAFE_INTEGER;
}

/**
 * Start the standing restore. Must be called from a component's initialization
 * — see the note on `initChrome` for what a top-level `$effect` costs.
 */
export function initTracks() {
  $effect(() => {
    // Reading both lists is what re-runs this as tracks appear — an external
    // subtitle found by `sub-auto` shows up a beat after `file-loaded`, and an
    // .srt named like the episode should displace a generic embedded track.
    applyPending(player.audioTracks, player.subTracks);
  });
}

/**
 * A deliberate choice. Worth remembering — and it cancels a restore still
 * waiting for its track to show up, which is the whole reason these two live in
 * one module.
 *
 * Closing the menu is the caller's: this is also reached from the hotkeys, where
 * there is no menu to close.
 */
export function selectTrack(kind: 'audio' | 'sub', track: Track | null, opts: { osd?: boolean } = {}) {
  pending = null;
  pickedOver(kind);
  // The local switch still happens (the handback and the folder go by it), but when the television
  // refuses the track the refusal is what stays on screen, not the label mpv's switch would show.
  const quiet = opts.osd === false || (kind === 'audio' && track !== null && castRefusesAudio(track));
  // A pick of one audio track ends a mix: mpv ignores `aid` for as long as a
  // graph is set (measured — the write succeeds and nothing changes).
  if (kind === 'audio' && mixing()) {
    audioMix.multi = false;
    audioMix.ticked = [];
    graphIds = [];
    void (async () => {
      await clearMixGraph();
      await mpvSelectTrack(kind, track, { osd: !quiet });
    })();
  } else {
    void mpvSelectTrack(kind, track, { osd: !quiet });
  }
  const wish = player.filePath
    ? track
      ? describeTrack(track, kind === 'audio' ? player.audioTracks : player.subTracks)
      : 'no'
    : null;
  if (player.filePath && wish) rememberTrack(player.filePath, kind, wish);
  // A stream that takes over before this one has all that was carried to it is handed the newer choice.
  if (owed && wish && owed.path === player.filePath) owed[kind] = wish;
  // A plugin's film: its service is told, to remember the choice where the viewer watches it next.
  if (player.filePath && pluginSourceOf(player.filePath)) {
    pluginTrackPicked(
      {
        kind: kind === 'audio' ? 'audio' : 'subtitle',
        place: track?.id ?? null,
        ...(track?.lang ? { lang: track.lang } : {}),
        ...(track?.title ? { title: track.title } : {}),
        ...(track?.external ? { external: true } : {}),
      },
      wish ?? 'no',
    );
  }
  // Moved from the second slot to the first: the second is empty now, and the
  // next episode should not bring the track back into both.
  if (kind === 'sub' && track?.secondary && player.filePath) rememberTrack(player.filePath, 'sub2', 'no');
  // Told to the room only for the kinds the *room* shares — a rule the host
  // sets beside "only the host controls playback", not a preference each viewer
  // keeps. `wire.shares` answers in both directions, which is what stops two
  // members disagreeing about what their own room does.
  //
  // A *description* goes over the wire, never the id: see `SharedTracks`.
  if (wish && wire.shares(kind)) publishTrack(kind, wish);
  // While the TV owns playback, an audio choice must reach it too: the prepared
  // file carries exactly one track, so the switch is a re-prepare (cached per
  // track — switching back is instant) plus a reload at the TV's position. The
  // local switch above still runs, so the handback and the menu's check mark
  // stay in agreement with what the TV plays.
  if (cast.remote && kind === 'audio' && track) void castSwitchAudio(track);
  // Over AirPlay a subtitle reaches the set inside its HLS rendition
  // (cast/airplay.ts, `airplaySwitch`); over Cast and DLNA the choice stays local.
  if (cast.remote && kind === 'sub') void castSwitchSub(track);
}

/// The subtitle track last shown, so the toggle has something to come back
/// to. An id, which is only good inside the file it came from — hence the
/// path beside it.
let lastSub: { path: string; id: number } | null = null;

/**
 * Subtitles on or off, from a key: off remembers what was showing, and on
 * brings that back — or the first track, in a file where nothing was on yet.
 * Through `selectTrack`, so it is remembered for the folder and told to a room
 * exactly as a pick from the menu is. The keys come through `subtitle-choice.svelte.ts`.
 */
export function toggleSubs() {
  const list = player.subTracks;
  const on = list.find((tr) => tr.selected);
  if (on) {
    if (player.filePath) lastSub = { path: player.filePath, id: on.id };
    selectTrack('sub', null);
    return;
  }
  const back = lastSub && lastSub.path === player.filePath ? list.find((tr) => tr.id === lastSub!.id) : undefined;
  const pick = back ?? list[0];
  if (pick) selectTrack('sub', pick);
  else showOsd(t('osd.no_subs'));
}

/// The next or previous subtitle track, with "off" as one step of the ring —
/// the way VLC's key goes round. `off` is what that step does.
export function cycleSubs(dir: 1 | -1, off: () => void = () => selectTrack('sub', null)) {
  const list = player.subTracks;
  if (!list.length) {
    showOsd(t('osd.no_subs'));
    return;
  }
  const ring: (Track | null)[] = [null, ...list];
  const at = Math.max(0, ring.findIndex((tr) => (tr ? tr.selected : !list.some((x) => x.selected))));
  const next = ring[(at + dir + ring.length) % ring.length];
  if (next) selectTrack('sub', next);
  else off();
}

// ---- The second subtitle --------------------------------------------------
//
// A second track on screen at once — for somebody learning a language, the one
// they know and the one they are learning. mpv selects and times it
// (`secondary-sid`) and sublines.lua draws it at the top of the frame as plain
// text; what is ours is the choice, remembered like the first one, its delay
// and where the line sits. It is this window's alone: a television is sent
// one subtitle, and a room shares the first one at most.

class SecondSub {
  /// The line is on screen. Ours, not mpv's `secondary-sub-visibility`: mpv's
  /// own drawing of the line is off for good (sublines.lua draws it, see
  /// second-line.ts), and the hotkey hides it without forgetting the track.
  shown = $state(true);
  /// sublines.lua is loaded into mpv, so a message to it lands. Until then
  /// (and for good if the build cannot load it) nothing draws the line.
  drawer = $state(false);
  /// This file's `secondary-sub-delay`. Ours rather than a mirror: nothing but
  /// this module writes it, and every file gets an explicit value.
  delay = $state(0);
  /// Where the viewer dragged the line, or null for the default place (the top,
  /// at mpv's subtitle margin). One for every file: where a second subtitle
  /// reads well is about the viewer and the screen, not the film.
  place = $state<LinePlace | null>(loadPlace());
}

const PLACE_KEY = 'frameplayer.sub2Place';

function loadPlace(): LinePlace | null {
  try {
    const raw = localStorage.getItem(PLACE_KEY);
    return raw ? validPlace(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export const secondSub = new SecondSub();

/// Keep the line where the viewer put it, or (null) send it back to the top.
export function setSecondPlace(place: LinePlace | null) {
  secondSub.place = place;
  try {
    if (place) localStorage.setItem(PLACE_KEY, JSON.stringify(place));
    else localStorage.removeItem(PLACE_KEY);
  } catch {
    // the place simply will not survive a restart
  }
}

/// The track in the second slot, if any.
export function secondTrack(): Track | undefined {
  return player.subTracks.find((track) => track.secondary);
}

/**
 * A deliberate choice of the second subtitle, or of none. Remembered for the
 * folder like the first, and cancels a restore still waiting — the same reason
 * `selectTrack` does.
 */
export function selectSecondTrack(track: Track | null) {
  pending = null;
  if (owed) delete owed.sub2;
  void selectSecondSub(track);
  if (track) secondSub.shown = true;
  if (player.filePath) {
    rememberTrack(player.filePath, 'sub2', track ? describeTrack(track, player.subTracks) : 'no');
  }
}

/// Remember a second subtitle that arrived by a route other than the menu's
/// list — a file added or downloaded straight into the slot.
export function rememberSecondTrack(track: Track) {
  pending = null;
  if (player.filePath) rememberTrack(player.filePath, 'sub2', describeTrack(track, player.subTracks));
}

/**
 * Show or hide the second line, from a key — the track stays chosen. A plain
 * flip rather than mpv's `cycle`: the flag is ours, no event of mpv's writes
 * it, so there is no stale mirror to guard against.
 */
export function toggleSecondSubs() {
  if (!secondTrack()) {
    showOsd(t('osd.sub2_none'));
    return;
  }
  secondSub.shown = !secondSub.shown;
  showOsd(secondSub.shown ? t('osd.sub2_shown') : t('osd.sub2_hidden'));
}

/// One step of the subtitle size, for this session: the settings sheet's
/// slider is where a size is kept. The same range as that slider.
export function nudgeSubScale(delta: number) {
  void (async () => {
    const now = (await getProperty('sub-scale', 'double').catch(() => null)) ?? 1;
    const next = Math.round(Math.min(2, Math.max(0.5, now + delta)) * 100) / 100;
    await setProperty('sub-scale', next).catch(() => {});
    showOsd(t('osd.sub_scale', { value: next }), { progress: (next - 0.5) / 1.5 });
  })();
}

/**
 * Take a track a shared room has chosen.
 *
 * Deliberately routed through the same pending-restore machinery as the
 * remembered per-folder choice rather than straight to `aid`/`sid`, and for the
 * same reasons that machinery exists: the descriptor has to be *matched*
 * against this copy's own track list (two people rarely have the same rip), and
 * the list is still filling up for a few hundred milliseconds after a file
 * loads.
 *
 * Only the kind being followed is displaced. A viewer who shares audio but not
 * subtitles keeps their own subtitle memory while taking the room's dub, and a
 * restore still in flight for the other kind carries on.
 */
export function followRoomTrack(kind: TrackKind, wish: TrackWish) {
  if (!player.filePath) return;
  const mine = pending?.path === player.filePath ? pending : null;
  pending = {
    path: player.filePath,
    audio: kind === 'audio' ? wish : mine?.audio,
    sub: kind === 'sub' ? wish : mine?.sub,
    sub2: mine?.sub2,
    aid: kind === 'audio' ? undefined : mine?.aid,
    sid: kind === 'sub' ? undefined : mine?.sid,
    applied: {
      audio: kind === 'audio' ? 0 : (mine?.applied.audio ?? 0),
      sub: kind === 'sub' ? 0 : (mine?.applied.sub ?? 0),
      sub2: mine?.applied.sub2 ?? 0,
    },
    until: Date.now() + RESTORE_WINDOW_MS,
  };
  applyPending(player.audioTracks, player.subTracks);
}

/// Attach a subtitle file straight into the second slot, and remember it there.
export async function addSecondSubFile() {
  const track = await withFileDialog(() => pickSecondSub());
  if (track) rememberSecondTrack(track);
}

/// Attach an external subtitle or audio file. The window dimming belongs to the
/// shell (`withFileDialog`); what is ours is that the result becomes a track of
/// this file.
export async function addTrackFile(kind: 'sub' | 'audio') {
  await withFileDialog(() => pickAndAttachTrack(kind, () => viewerAttaches(kind)));
}

/**
 * A track the viewer attached themselves (a file, a drop, a download) is selected by mpv as it comes: a choice
 * of theirs, which ends a restore still waiting, a plugin's subtitles included, as a pick from the menu does.
 * A subtitle also ends the wait for a stream with others.
 */
export function viewerAttaches(kind: 'sub' | 'audio') {
  pending = null;
  pickedOver(kind);
  if (kind === 'sub') subtitleAttached();
}

// ---- Delays ---------------------------------------------------------------
//
// mpv's `audio-delay` carries two things: this file's own delay, remembered
// per file, and the output device's offset (`audio-output.svelte.ts`), kept
// per speaker. This is the one writer of it, so the split is kept here:
// `deviceInForce` is the part of mpv's value that is the device's, and
// everything that reads the value back for the *file* takes that part out.

/// The device offset inside mpv's `audio-delay` right now.
let deviceInForce = 0;

onDeviceOffset((_, to) => {
  // `add`, not a write of the sum: the file's half may hold a nudge that has
  // not been read back yet, and this leaves it alone.
  if (player.hasFile && to !== deviceInForce) {
    void command('add', ['audio-delay', to - deviceInForce]).catch(() => {});
  }
  deviceInForce = to;
});

/// The file's own half of the audio delay, kept rather than derived. Taking
/// the device's part out of the mirror cannot be timed right: `output.offset`
/// moves the moment the offset is dialed, the mirror a frame or two later when
/// mpv reports the `add`, and in between the file's readout showed the
/// device's step as its own and jumped back.
const fileAudio = $state({ value: 0 });

/// The file's own half of what mpv holds — what the menu shows and the file
/// remembers.
export function fileDelay(kind: 'sub' | 'audio'): number {
  return kind === 'sub' ? player.subDelay : fileAudio.value;
}

/**
 * The value is read back rather than computed: `nudgeDelay` uses mpv's `add`
 * (for the same reason toggles use `cycle`), so what it lands on is mpv's
 * business and the mirror may be a beat behind.
 */
function rememberDelaySoon(kind: 'sub' | 'audio') {
  clearTimeout(delayWriteTimer);
  delayWriteTimer = setTimeout(async () => {
    if (!player.filePath) return;
    const value = await getProperty(kind === 'sub' ? 'sub-delay' : 'audio-delay', 'double').catch(
      () => null,
    );
    // Rounded before it is written: mpv hands back the raw float, and
    // `rememberDelay` only deletes the record on an exact zero (see
    // `DELAY_EPSILON`). The device's part is not the file's to keep.
    if (typeof value === 'number') {
      const own = roundDelay(kind === 'audio' ? value - deviceInForce : value);
      rememberDelay(player.filePath, kind, own);
      // What mpv landed on is the truth; the optimistic sum only bridges to it.
      if (kind === 'audio') fileAudio.value = own;
    }
  }, DELAY_WRITE_MS);
}

export function nudgeDelayHere(kind: 'sub' | 'audio', delta: number) {
  if (!player.hasFile) return;
  nudgeDelay(kind, delta, kind === 'audio' ? deviceInForce : 0);
  if (kind === 'audio') fileAudio.value = roundDelay(fileAudio.value + delta);
  rememberDelaySoon(kind);
}

/// The second subtitle's delay. Written as a value rather than through `add`:
/// it is ours alone (see `SecondSub.delay`), so there is no stale mirror to
/// add to.
export function nudgeSecondDelay(delta: number) {
  if (!player.hasFile) return;
  setSecondDelay(roundDelay(secondSub.delay + delta));
}

export function setSecondDelay(value: number) {
  secondSub.delay = value;
  void setProperty('secondary-sub-delay', value).catch(() => {});
  showOsd(t('osd.sub2_delay', { value: (value > 0 ? '+' : '') + value.toFixed(2) }));
  if (player.filePath) rememberDelay(player.filePath, 'sub2', value);
}

export function resetDelayHere(kind: 'sub' | 'audio') {
  resetDelay(kind, kind === 'audio' ? deviceInForce : 0);
  if (kind === 'audio') fileAudio.value = 0;
  if (player.filePath) rememberDelay(player.filePath, kind, 0);
}

/// mpv keeps `sub-delay`, `audio-delay`, `sub-speed` and `secondary-sub-delay`
/// across a file change (all four measured), so a correction dialed in for one
/// episode silently applies to the next. Every file therefore gets an explicit value for each —
/// its own, or the default — and the audio one has the device's offset added.
export function applyTiming() {
  if (!player.filePath) return;
  const saved = delaysFor(player.filePath);
  deviceInForce = output.offset;
  fileAudio.value = saved.audio;
  void setProperty('sub-delay', saved.sub).catch(() => {});
  secondSub.delay = saved.sub2;
  void setProperty('secondary-sub-delay', saved.sub2).catch(() => {});
  void setProperty('audio-delay', saved.audio + deviceInForce).catch(() => {});
  void setProperty('sub-speed', subSpeedFor(player.filePath)).catch(() => {});
}

// ---- Subtitle frame rate --------------------------------------------------

/**
 * Stretch the subtitles by `factor` (subtitle fps / video fps; see sub-speed.ts)
 * and remember it for this file.
 *
 * Written straight, not debounced like a delay: this is picked once from a
 * list, not dialed in. mpv applies it at render time, so a line already on
 * screen moves with it — measured, no seek or reload is needed.
 */
export function setSubSpeedHere(factor: number) {
  if (!player.hasFile) return;
  const value = isUnitSpeed(factor) ? 1 : factor;
  void setProperty('sub-speed', value).catch(() => {});
  if (player.filePath) rememberSubSpeed(player.filePath, value);
  showOsd(t('osc.sub_speed'), { sub: subSpeedLabel(value) });
}

/// A frame rate as a person writes it: 23.976 rather than 23.976023976…, with
/// the interface's own decimal separator.
export function formatFps(fps: number): string {
  return fps.toLocaleString(locale(), { maximumFractionDigits: 3 });
}

export function presetLabel(preset: SubSpeedPreset): string {
  return t('osc.sub_speed_pair', { from: formatFps(preset.from), to: formatFps(preset.to) });
}

/// What a factor mpv holds means, in the words the menu uses for it. A factor
/// that is none of the presets — fitted from a search result with an unusual
/// pair, or set in mpv.conf — is shown as the bare ratio.
export function subSpeedLabel(factor: number): string {
  if (isUnitSpeed(factor)) return t('osc.sub_speed_off');
  const preset = SUB_SPEED_PRESETS.find((p) => isPreset(factor, p));
  return preset
    ? presetLabel(preset)
    : t('osc.sub_speed_custom', {
        value: factor.toLocaleString(locale(), { maximumFractionDigits: 4 }),
      });
}

// ---- Several audio tracks at once ----------------------------------------
//
// A recording made for editing keeps the game, the microphone and the call in
// separate tracks, and a player that plays one of them at a time cannot be used
// to look through it. mpv can mix them: `lavfi-complex` takes the tracks by id
// and hands one stream to the output — measured on three test tones, each one
// arrives at its own level.
//
// What was measured, and what the code below does about each:
//
//   - **Every change of the graph is an exact seek to where playback is**
//     (`update_lavfi_complex` → `issue_refresh_seek`), and one that switches on
//     a stream the demuxer was not reading makes the picture jump forward;
//     one that does not, does not. So the graph takes **every** audio track of
//     the file from the moment the mode is switched on, and a tick only changes
//     `amix`'s weights — never which streams are read. What remains is one
//     jump, on the switch, rather than one per tick.
//   - With every track in the graph, every one reads `selected` and `aid`
//     reads `no`, so which tracks are *heard* is ours to keep (`ticked`).
//   - While a graph is set, `set aid` succeeds and does nothing. A single pick
//     has to clear the graph first (`selectTrack`).
//   - Clearing the graph leaves *no* audio at all — `aid` reads `no` — so going
//     back to one track always names it. And the option underneath still holds
//     the track picked before the mix, so naming that one again changes
//     nothing unless `aid` is set to `no` first (`clearMixGraph`).
//   - A graph left over from the previous file stops a file lacking one of its
//     tracks from opening at all. So it is written as a **file-local** option:
//     mpv drops it when the file changes, whichever way the next file arrives,
//     and there is no load path to remember.
//
// The mix is not remembered: it is a way of looking through one file, and the
// next file opens on its single track like any other.

class AudioMix {
  /// The menu is in "several tracks" mode: the graph is up, and a click on a
  /// track adds it to what is heard or takes it out.
  multi = $state(false);
  /// The tracks heard, by id, in the order they were ticked. Never empty while
  /// `multi` is on.
  ticked = $state<number[]>([]);
}

export const audioMix = new AudioMix();

/// The tracks the graph was built over. A track that turns up later (an
/// external file added while mixing) is not among them, and ticking it rebuilds
/// the graph — the one tick that costs a jump.
let graphIds: number[] = [];

/// `normalize=0` keeps every track at its own level — what was recorded is what
/// is heard — and the limiter is what makes that safe: three loud tracks summed
/// clip. `level=0` turns off the limiter's own make-up gain, which would
/// otherwise raise the whole mix. A weight of 0 is a track decoded and not
/// heard, which is the price of never changing the set of streams.
function mixGraph(ids: number[], heard: number[]): string {
  const weights = ids.map((id) => (heard.includes(id) ? 1 : 0)).join(' ');
  return `${ids.map((id) => `[aid${id}]`).join('')}amix=inputs=${ids.length}:normalize=0:weights=${weights},alimiter=limit=1:level=0[ao]`;
}

export function mixing(): boolean {
  return audioMix.multi;
}

async function clearMixGraph() {
  await command('set', ['file-local-options/lavfi-complex', '']);
  // `aid` still holds the track picked before the mix: the graph takes the
  // tracks over without writing the option, and a write of the value it
  // already holds is no change to mpv — `set aid 4` answers success and selects
  // nothing, so a viewer going back to the dub they had was left with no
  // track and no sound, every click on it included. Measured on mpv 0.41: a
  // track picked by hand, mixed, the graph cleared, the same id set → nothing;
  // any other id → selected. Through `no` first, the write that follows is
  // always a change.
  await command('set', ['aid', 'no']);
}

async function writeMix(heard: number[]) {
  // A restore still waiting for its track would otherwise land on top of this
  // as an `aid` write — ignored while the graph stands.
  pending = null;
  const all = player.audioTracks.map((track) => track.id);
  if (!heard.every((id) => graphIds.includes(id))) graphIds = all;
  await command('set', ['file-local-options/lavfi-complex', mixGraph(graphIds, heard)]);
  audioMix.ticked = heard;
}

/// Turn the menu's "several tracks" mode on or off. On keeps what is heard —
/// only the track that was playing is ticked. Off keeps the first track ticked.
export async function setAudioMulti(on: boolean) {
  if (!on) {
    if (!audioMix.multi) return;
    const keep = audioMix.ticked[0] ?? player.audioTracks[0]?.id;
    audioMix.multi = false;
    audioMix.ticked = [];
    graphIds = [];
    try {
      await clearMixGraph();
      if (keep !== undefined) await command('set', ['aid', String(keep)]);
      const track = player.audioTracks.find((candidate) => candidate.id === keep);
      if (track) showOsd(track.parts ?? track.label);
    } catch {
      showOsd(t('osd.track_failed'));
    }
    setTimeout(() => void loadTracks(), RELIST_MS);
    return;
  }
  // Bitstream hands the receiver an undecoded stream; there is nothing to mix.
  const spdif = await getProperty('audio-spdif', 'string').catch(() => '');
  if (spdif) {
    showOsd(t('osd.mix_spdif'));
    return;
  }
  const current = player.audioTracks.find((track) => track.selected) ?? player.audioTracks[0];
  if (!current) return;
  graphIds = [];
  try {
    await writeMix([current.id]);
    audioMix.multi = true;
  } catch (e) {
    showOsd(t('osd.track_failed'));
    console.warn('audio mix failed:', e);
  }
}

/// Add a track to what is heard, or take it out. The last one stays: a mix of
/// nothing is silence, which nobody asked for with a tick box.
export async function toggleMixTrack(track: Track) {
  if (!audioMix.multi) return;
  const ticked = audioMix.ticked;
  const next = ticked.includes(track.id) ? ticked.filter((id) => id !== track.id) : [...ticked, track.id];
  if (!next.length) return;
  try {
    await writeMix(next);
    const only = player.audioTracks.find((candidate) => candidate.id === next[0]);
    showOsd(next.length > 1 ? t('osd.mix_on', { n: next.length }) : (only?.label ?? ''));
  } catch (e) {
    showOsd(t('osd.track_failed'));
    console.warn('audio mix failed:', e);
  }
}
