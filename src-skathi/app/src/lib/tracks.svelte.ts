/**
 * What this file needs in order to play the way the viewer wants: its tracks, and how far each is nudged in time
 * (docs/rules/tracks-and-subtitles.md).
 *
 * **A remembered track is a description, not an id**: ids are positions inside one file, so a choice is matched
 * against what the next file has (`matchTrack`). **And it cannot be applied once, on `file-loaded`**: external
 * subtitles turn up a beat later, so the restore is a standing effect with a deadline.
 */

import { command, getProperty, setProperty } from '$host/mpv';

import { cast, castRefusesAudio, castSwitchAudio, castSwitchSub } from './cast.svelte';
import { isLocalFile } from './source';
import { publishTrack, wire } from './sync/wire.svelte';
import { withFileDialog } from './chrome.svelte';
import {
  delaysFor,
  pickedHere,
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
import { frameStepBeforeAudio } from './frame-step.svelte';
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

/// A delay is dialed in by repeated presses; only where it settles is written down.
const DELAY_WRITE_MS = 400;

/// Re-read the lists this long after acting: `selected` is stale until mpv has processed the change.
const RELIST_MS = 200;

type PendingTracks = {
  path: string;
  audio?: TrackWish;
  sub?: TrackWish;
  /// The second subtitle.
  sub2?: TrackWish;
  /// What to look for where nothing matches `audio` or `sub`: the plugin's words for its film, when a stream took
  /// over from another.
  orAudio?: TrackWish;
  orSub?: TrackWish;
  /// The kinds `orAudio` and `orSub` stand in for now: the viewer's own track, once there, is taken over them
  /// whatever it scored.
  fell?: { audio: boolean; sub: boolean };
  /// The wish was made in this very file (`matchTrack`); never for a plugin's film, whose streams share one record.
  same: { audio: boolean; sub: boolean; sub2: boolean };
  /// Legacy ids, exact in the file they were stored for.
  aid?: string;
  sid?: string;
  /// How good the match already acted on was, per kind: an .srt that arrives later may be a better one.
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
 * The tracks as the viewer has them now, for the stream that takes over from this one (`plugins/handover.ts`): by
 * description, the ids being this stream's. Nothing is said of a kind whose list is not read yet, nor of a mix.
 * Nothing is written down.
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

/// The subtitle tracks mpv has now. Asked of mpv: the mirror's own read may be overtaken by a newer one.
async function subsInMpv(): Promise<{ id: number; url: string | null }[]> {
  return readList('track-list', async (base) => {
    if ((await getProperty(`${base}/type`, 'string').catch(() => null)) !== 'sub') return null;
    const id = await getProperty(`${base}/id`, 'int64').catch(() => null);
    return id === null ? null : { id: Number(id), url: await getProperty(`${base}/external-filename`, 'string').catch(() => null) };
  });
}

const timesIn = async (url: string): Promise<number> => (await subsInMpv()).filter((track) => track.url === url).length;

/// A plugin's subtitle files (`Film.subtitles`), after the film's own tracks and in its order. By `sub-add`, once
/// the film is loaded: a per-file option list keeps one value of a name, so of two `sub-files-append` only the last
/// would stay. A choice by number past the film's own tracks names one of these, so it is made again once they are
/// there.
async function addPluginSubtitles(path: string, files: readonly { url: string; title: string; lang: string }[], choice: TrackChoice | null, carried?: TrackWish) {
  // Keeps a choice by words armed past its usual window (`applyPending`).
  const job: NonNullable<typeof arriving> = { path, choice, carried, stands: true };
  arriving = job;
  try {
    for (const file of files) {
      if (player.filePath !== path) return;
      // `async`: mpv_command would hold the page's thread until the file is read. Each is waited for here instead,
      // by the track it adds, so that they keep their order.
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
  // Read again after the choice, so the menu ticks the track that plays.
  setTimeout(() => void loadTracks(), 200);
}

async function pickNumbered(job: NonNullable<typeof arriving>, files: readonly { url: string }[]) {
  const { path } = job;
  // The last file is in: a choice by words gets one more window from here.
  if (pending?.path === path) pending.until = Math.max(pending.until, Date.now() + RESTORE_WINDOW_MS);
  // A subtitle the viewer picked meanwhile is theirs.
  const mine = () => player.filePath === path && job.stands;
  // The viewer's own subtitle of the stream before goes first; none is a choice too.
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
    // The film's per-file option already says this number, and setting the same value again changes nothing.
    await command('set', ['sid', 'no']).catch(() => {});
    if (mine()) await command('set', ['sid', String(id)]).catch(() => {});
  }
}

/// The plugin's subtitle files still being added to a file, and its choice, while the viewer has not picked another
/// (`stands`).
let arriving: { path: string; choice: TrackChoice | null; carried?: TrackWish; stands: boolean } | null = null;

/// The viewer picked a track, or attached one: what was to be put on over it is not theirs any more.
function pickedOver(kind: 'audio' | 'sub') {
  if (kind === 'sub' && arriving) arriving.stands = false;
  if (owed) delete owed[kind];
}

/**
 * The variant that plays was chosen again while its subtitle files are on their way: what its plugin named goes on
 * once it is there. False when nothing is on its way.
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

/// One of the viewer's own files, to the stream that took over. Owed until it is in the list: one that could not be
/// added is tried again with the next stream.
async function attachCarried(path: string, file: CarriedTracks['files'][number]) {
  const added = await command(file.kind === 'sub' ? 'sub-add' : 'audio-add', [file.path, 'auto']).then(() => true, () => false);
  if (!added) return;
  await loadTracks().catch(() => {});
  if (owed?.path === path) owed.files = owed.files.filter((one) => one !== file);
}

/// Arm the restore for the file that has just loaded.
export function restoreTrackChoice() {
  pending = null;
  // The graph went with the previous file (it is a file-local option), and the menu's mode goes with it.
  audioMix.multi = false;
  audioMix.ticked = [];
  graphIds = [];
  if (!player.filePath) return;
  const legacy = trackChoiceFor(player.filePath);
  // A plugin that named a track is followed over what was picked here before: it may be what the viewer chose on
  // its page. Named by its number it is already mpv's option for the file (`plugins/film.ts`).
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
  // `secondary-sid` survives a `loadfile` as an id, which means nothing in the next file.
  if (!sub2) void command('set', ['secondary-sid', 'no']).catch(() => {});
  // sublines.lua draws the second line, not mpv. Per file, because a viewer's mpv.conf overrides `initialOptions`,
  // and two copies of the line would be the result.
  void command('set', ['secondary-sub-visibility', 'no']).catch(() => {});
  if (!legacy && !audio && !sub && !sub2) return;
  pending = {
    path: player.filePath,
    audio: audio ?? undefined,
    sub: sub ?? undefined,
    sub2: sub2 ?? undefined,
    orAudio: (carried?.audio && audioHere) || undefined,
    orSub: (carried?.sub && subHere) || undefined,
    same: {
      audio: !film && pickedHere(path, 'audio'),
      sub: !film && pickedHere(path, 'sub'),
      sub2: !film && pickedHere(path, 'sub2'),
    },
    // An id kept for the address from before is not put over the plugin's choice.
    aid: film?.audio != null ? undefined : legacy?.aid,
    sid: film?.subtitle != null ? undefined : legacy?.sid,
    applied: { audio: 0, sub: 0, sub2: 0 },
    until: Date.now() + RESTORE_WINDOW_MS,
  };
  // Immediately, as well as reactively: `pending` is a plain `let`, and if this file's list loaded before
  // `file-loaded` no further change is coming.
  applyPending(player.audioTracks, player.subTracks);
}

/**
 * Act on the pending restore against the lists as they stand right now. The lists are **arguments rather than
 * reads**, so the effect below cannot fail to depend on them: a bare `void player.audioTracks` may be dropped.
 */
function applyPending(audioList: Track[], subList: Track[]) {
  const want = pending;
  if (!want) return;
  // Not run out while the film's own subtitle files are still coming.
  if (player.filePath !== want.path || (Date.now() > want.until && arriving?.path !== want.path)) {
    pending = null;
    return;
  }
  // Until this file's lists are read they describe the previous one, and a match would act on its flags.
  if (player.tracksOf !== want.path) return;
  const audioWish = wishIn(audioList, want.audio, want.orAudio);
  const subWish = wishIn(subList, want.sub, want.orSub);
  const fell = { audio: audioWish !== want.audio, sub: subWish !== want.sub };
  if (want.fell?.audio && !fell.audio) want.applied.audio = 0;
  if (want.fell?.sub && !fell.sub) want.applied.sub = 0;
  want.fell = fell;
  const audioScore = applySavedTrack('aid', audioWish, want.aid, audioList, want.applied.audio, want.same.audio);
  const subScore = applySavedTrack('sid', subWish, want.sid, subList, want.applied.sub, want.same.sub);
  // The second slot may not take the track the first one is getting: mpv would show one subtitle. Which that is
  // comes from the same match and not from `selected`, which is stale until the list is read again.
  const firstWish = subWish && subWish !== 'no' ? matchTrack(subList, subWish, want.same.sub)?.track : undefined;
  const first = firstWish ?? subList.find((track) => track.selected);
  // Its place is counted in the whole list, and it is looked for in one without the first.
  const before = first ? subList.indexOf(first) : -1;
  const second = want.sub2 && want.sub2 !== 'no' && before >= 0 && before < want.sub2.index ? { ...want.sub2, index: want.sub2.index - 1 } : want.sub2;
  const sub2Score = applySavedTrack(
    'secondary-sid',
    second,
    undefined,
    subList.filter((track) => track !== first),
    want.applied.sub2,
    want.same.sub2,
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
  // The pending entry stays until its deadline: a better match can still arrive.
  setTimeout(() => void loadTracks(), RELIST_MS);
}

/// The wish to look for in `list`: the first, or `or` where this file has no such track.
function wishIn(list: Track[], first: TrackWish | undefined, or: TrackWish | undefined): TrackWish | undefined {
  return or && first && first !== 'no' && !matchTrack(list, first) ? or : first;
}

/**
 * Resolve one remembered choice against the list this file has. Returns the score it acted on, or null while there
 * is nothing to act on yet. With no candidate over the matcher's floor mpv's own choice stands.
 */
function applySavedTrack(
  prop: 'aid' | 'sid' | 'secondary-sid',
  wish: TrackWish | undefined,
  legacyId: string | undefined,
  list: Track[],
  already: number,
  same = false,
): number | null {
  if (wish === 'no') {
    if (already > 0) return already;
    void command('set', [prop, 'no']).catch(() => {});
    return Number.MAX_SAFE_INTEGER;
  }
  if (wish) {
    const found = matchTrack(list, wish, same);
    if (!found || found.score <= already) return already || null;
    const second = prop === 'secondary-sid';
    if (second ? !found.track.secondary : !found.track.selected) {
      void (async () => {
        // The main slot cannot take the second slot's track: mpv answers success and changes nothing.
        if (prop === 'sid' && found.track.secondary) {
          await command('set', ['secondary-sid', 'no']).catch(() => {});
        }
        const turned = prop === 'aid' ? frameStepBeforeAudio() : null;
        const path = player.filePath;
        const giveBack = turned && (await turned);
        if (player.filePath !== path) return;
        await command('set', [prop, String(found.track.id)]).catch(() => giveBack?.());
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

/** Start the standing restore. Must be called from a component's initialization, as `initChrome`. */
export function initTracks() {
  $effect(() => {
    applyPending(player.audioTracks, player.subTracks);
  });
}

/**
 * A deliberate choice: remembered, and it cancels a restore still waiting for its track. Closing the menu is the
 * caller's.
 */
export function selectTrack(kind: 'audio' | 'sub', track: Track | null, opts: { osd?: boolean } = {}) {
  pending = null;
  pickedOver(kind);
  // The local switch still happens (the handback goes by it), but when the television refuses the track the refusal
  // is what stays on screen.
  const quiet = opts.osd === false || (kind === 'audio' && track !== null && castRefusesAudio(track));
  // mpv ignores `aid` for as long as a graph is set, and answers success.
  const unmix = kind === 'audio' && mixing();
  if (unmix) {
    audioMix.multi = false;
    audioMix.ticked = [];
    graphIds = [];
  }
  const path = player.filePath;
  const turned = kind === 'audio' ? frameStepBeforeAudio() : null;
  void (async () => {
    const giveBack = turned && (await turned);
    // The id is of the file it was chosen in.
    if (player.filePath !== path) return;
    if (unmix) await clearMixGraph();
    if (!(await mpvSelectTrack(kind, track, { osd: !quiet }))) await giveBack?.();
  })();
  const wish = player.filePath
    ? track
      ? describeTrack(track, kind === 'audio' ? player.audioTracks : player.subTracks)
      : 'no'
    : null;
  if (player.filePath && wish) rememberTrack(player.filePath, kind, wish);
  // A stream that takes over before this one has all that was carried to it is handed the newer choice.
  if (owed && wish && owed.path === player.filePath) owed[kind] = wish;
  // A plugin's film: its service is told.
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
  // Moved from the second slot to the first: the next episode should not bring the track back into both.
  if (kind === 'sub' && track?.secondary && player.filePath) rememberTrack(player.filePath, 'sub2', 'no');
  // Only the kinds the *room* shares, which its host sets. A *description* goes over the wire, never the id
  // (`SharedTracks`).
  if (wish && wire.shares(kind)) publishTrack(kind, wish);
  // The prepared file carries exactly one audio track, so the television's switch is a re-prepare plus a reload at
  // its position.
  if (cast.remote && kind === 'audio' && track) void castSwitchAudio(track);
  // Over AirPlay a subtitle reaches the set (cast/airplay.ts, `airplaySwitch`); over Cast and DLNA the choice stays
  // local.
  if (cast.remote && kind === 'sub') void castSwitchSub(track);
}

/// The subtitle track last shown, for the toggle. The id is only good inside its file, hence the path.
let lastSub: { path: string; id: number } | null = null;

/** Subtitles on or off, from a key: on brings back what was showing, or the first track. */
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

/// The next or previous subtitle track, with "off" as one step of the ring; `off` is what that step does.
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
// mpv selects and times it (`secondary-sid`) and sublines.lua draws it. It is this window's alone: a television is
// sent one subtitle, and a room shares the first one at most.

class SecondSub {
  /// The line is on screen. Not mpv's `secondary-sub-visibility`, which is off for good.
  shown = $state(true);
  /// sublines.lua is loaded into mpv, so a message to it lands.
  drawer = $state(false);
  /// This file's `secondary-sub-delay`. Not a mirror: only this module writes it.
  delay = $state(0);
  /// Where the viewer dragged the line, or null for the default place. One for every file.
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

export function setSecondPlace(place: LinePlace | null) {
  secondSub.place = place;
  try {
    if (place) localStorage.setItem(PLACE_KEY, JSON.stringify(place));
    else localStorage.removeItem(PLACE_KEY);
  } catch {
    // the place simply will not survive a restart
  }
}

export function secondTrack(): Track | undefined {
  return player.subTracks.find((track) => track.secondary);
}

/** A deliberate choice of the second subtitle, or of none, as `selectTrack`. */
export function selectSecondTrack(track: Track | null) {
  pending = null;
  if (owed) delete owed.sub2;
  void selectSecondSub(track);
  if (track) secondSub.shown = true;
  if (player.filePath) {
    rememberTrack(player.filePath, 'sub2', track ? describeTrack(track, player.subTracks) : 'no');
  }
}

/// Remember a second subtitle that arrived by a route other than the menu's list.
export function rememberSecondTrack(track: Track) {
  pending = null;
  if (player.filePath) rememberTrack(player.filePath, 'sub2', describeTrack(track, player.subTracks));
}

/**
 * Show or hide the second line, from a key; the track stays chosen. A plain flip: the flag is ours, so no mirror
 * can be stale.
 */
export function toggleSecondSubs() {
  if (!secondTrack()) {
    showOsd(t('osd.sub2_none'));
    return;
  }
  secondSub.shown = !secondSub.shown;
  showOsd(secondSub.shown ? t('osd.sub2_shown') : t('osd.sub2_hidden'));
}

/// One step of the subtitle size, for this session, in the range of the settings sheet's slider.
export function nudgeSubScale(delta: number) {
  void (async () => {
    const now = (await getProperty('sub-scale', 'double').catch(() => null)) ?? 1;
    const next = Math.round(Math.min(2, Math.max(0.5, now + delta)) * 100) / 100;
    await setProperty('sub-scale', next).catch(() => {});
    showOsd(t('osd.sub_scale', { value: next }), { progress: (next - 0.5) / 1.5 });
  })();
}

/**
 * Take a track a shared room has chosen, through the pending restore: the descriptor has to be *matched* against
 * this copy's own list, which may still be filling up. Only the kind being followed is displaced.
 */
export function followRoomTrack(kind: TrackKind, wish: TrackWish) {
  if (!player.filePath) return;
  const mine = pending?.path === player.filePath ? pending : null;
  pending = {
    path: player.filePath,
    audio: kind === 'audio' ? wish : mine?.audio,
    sub: kind === 'sub' ? wish : mine?.sub,
    sub2: mine?.sub2,
    same: { audio: kind !== 'audio' && !!mine?.same.audio, sub: kind !== 'sub' && !!mine?.same.sub, sub2: !!mine?.same.sub2 },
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

export async function addSecondSubFile() {
  const track = await withFileDialog(() => pickSecondSub());
  if (track) rememberSecondTrack(track);
}

export async function addTrackFile(kind: 'sub' | 'audio') {
  await withFileDialog(() => pickAndAttachTrack(kind, () => viewerAttaches(kind)));
}

/**
 * A track the viewer attached themselves is selected by mpv as it comes: a choice of theirs, which ends a restore
 * still waiting. A subtitle also ends the wait for a stream with others.
 */
export function viewerAttaches(kind: 'sub' | 'audio') {
  pending = null;
  pickedOver(kind);
  if (kind === 'sub') subtitleAttached();
}

// ---- Delays ---------------------------------------------------------------
//
// mpv's `audio-delay` carries two things: this file's own delay and the output device's offset
// (`audio-output.svelte.ts`). This is the one writer of it, and whatever reads the value back for the *file* takes
// `deviceInForce` out.

/// The device offset inside mpv's `audio-delay` right now.
let deviceInForce = 0;

onDeviceOffset((_, to) => {
  // `add`, not a write of the sum: the file's half may hold a nudge that has not been read back yet.
  if (player.hasFile && to !== deviceInForce) {
    void command('add', ['audio-delay', to - deviceInForce]).catch(() => {});
  }
  deviceInForce = to;
});

/// The file's own half of the audio delay. Kept rather than derived: `output.offset` moves a frame or two before
/// the mirror does, and in between the readout would show the device's step as the file's.
const fileAudio = $state({ value: 0 });

/// The file's own half of what mpv holds.
export function fileDelay(kind: 'sub' | 'audio'): number {
  return kind === 'sub' ? player.subDelay : fileAudio.value;
}

/**
 * The value is read back rather than computed: `nudgeDelay` uses mpv's `add`, and the mirror may be a beat behind.
 */
function rememberDelaySoon(kind: 'sub' | 'audio') {
  clearTimeout(delayWriteTimer);
  delayWriteTimer = setTimeout(async () => {
    if (!player.filePath) return;
    const value = await getProperty(kind === 'sub' ? 'sub-delay' : 'audio-delay', 'double').catch(
      () => null,
    );
    // Rounded before it is written: `rememberDelay` only deletes the record on an exact zero (`DELAY_EPSILON`).
    if (typeof value === 'number') {
      const own = roundDelay(kind === 'audio' ? value - deviceInForce : value);
      rememberDelay(player.filePath, kind, own);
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

/// Written as a value rather than through `add`: it is ours alone (`SecondSub.delay`).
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

/// mpv keeps `sub-delay`, `audio-delay`, `sub-speed` and `secondary-sub-delay` across a file change, so every file
/// gets an explicit value for each.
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
 * Stretch the subtitles by `factor` (subtitle fps / video fps; see sub-speed.ts) and remember it for this file. mpv
 * applies it at render time: no seek or reload is needed.
 */
export function setSubSpeedHere(factor: number) {
  if (!player.hasFile) return;
  const value = isUnitSpeed(factor) ? 1 : factor;
  void setProperty('sub-speed', value).catch(() => {});
  if (player.filePath) rememberSubSpeed(player.filePath, value);
  showOsd(t('osc.sub_speed'), { sub: subSpeedLabel(value) });
}

/// A frame rate as a person writes it: 23.976 rather than 23.976023976….
export function formatFps(fps: number): string {
  return fps.toLocaleString(locale(), { maximumFractionDigits: 3 });
}

export function presetLabel(preset: SubSpeedPreset): string {
  return t('osc.sub_speed_pair', { from: formatFps(preset.from), to: formatFps(preset.to) });
}

/// What a factor mpv holds means, in the menu's words; one that is none of the presets is shown as the bare ratio.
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
// mpv mixes tracks with `lavfi-complex`, for a recording that keeps the game, the microphone and the call apart.
// What was measured:
//
//   - **Every change of the graph is an exact seek to where playback is**, and one that switches on a stream the
//     demuxer was not reading makes the picture jump. So the graph takes **every** audio track from the start, and
//     a tick only changes `amix`'s weights.
//   - Every track then reads `selected` and `aid` reads `no`, so which are *heard* is ours to keep (`ticked`).
//   - While a graph is set, `set aid` succeeds and does nothing; clearing it leaves *no* audio (`clearMixGraph`).
//   - A graph left over from the previous file stops one lacking its tracks from opening, so it is a **file-local**
//     option.
//
// The mix is not remembered.

class AudioMix {
  /// The menu is in "several tracks" mode: the graph is up, and a click on a track ticks it.
  multi = $state(false);
  /// The tracks heard, by id, in the order they were ticked. Never empty while `multi` is on.
  ticked = $state<number[]>([]);
}

export const audioMix = new AudioMix();

/// The tracks the graph was built over. Ticking one that turned up later rebuilds the graph, at the price of a jump.
let graphIds: number[] = [];

/// `normalize=0` keeps every track at its own level, and the limiter keeps their sum from clipping; `level=0` turns
/// off its make-up gain, which would raise the whole mix.
function mixGraph(ids: number[], heard: number[]): string {
  const weights = ids.map((id) => (heard.includes(id) ? 1 : 0)).join(' ');
  return `${ids.map((id) => `[aid${id}]`).join('')}amix=inputs=${ids.length}:normalize=0:weights=${weights},alimiter=limit=1:level=0[ao]`;
}

export function mixing(): boolean {
  return audioMix.multi;
}

async function clearMixGraph() {
  await command('set', ['file-local-options/lavfi-complex', '']);
  // `aid` still holds the track picked before the mix, and a write of the value it already holds selects nothing.
  // Through `no` first, the write that follows is always a change.
  await command('set', ['aid', 'no']);
}

async function writeMix(heard: number[]) {
  // A restore still waiting would land on top of this as an `aid` write, ignored while the graph stands.
  pending = null;
  const all = player.audioTracks.map((track) => track.id);
  if (!heard.every((id) => graphIds.includes(id))) graphIds = all;
  await command('set', ['file-local-options/lavfi-complex', mixGraph(graphIds, heard)]);
  audioMix.ticked = heard;
}

/// Turn the menu's "several tracks" mode on, with the track that was playing ticked, or off, keeping the first
/// ticked.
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

/// Add a track to what is heard, or take it out. The last one stays.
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
