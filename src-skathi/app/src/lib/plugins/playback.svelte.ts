/**
 * A plugin's film in the player: opening it, and telling the plugin what it does.
 *
 * `open` is how a plugin plays something: it is checked (`film.ts`), given its place to begin
 * (`resume-decision.ts`), noted as that plugin's (`sources.ts`) and then opened by the player's own
 * verb, like a link the viewer gave. From then on the plugin that opened it is told when it starts,
 * where it is every few seconds and after a jump, when it is paused and resumed, when the viewer picks
 * another audio or subtitle track, when it ends (and then, as for any other end, that it is left) or is
 * left, with the place it was left at, and when its stream never started.
 *
 * **A plugin hears about its own films and no others**, and only one that declares `playback`. The
 * events go to the plugin named in the film's record, for a file that is in the record; what else
 * the viewer watches never reaches a plugin, by name, by position or by the fact of it.
 *
 * **One stream may take over from another of the same film** (`handOver`): the viewer chose another variant of it
 * in the audio or the subtitle menu, or its plugin replaced a stream (`player.replace`). The film goes on from where it is, with
 * its pause, its queue and the viewer's tracks; a replacement that does not open gives way to the stream before it,
 * once.
 *
 * **A plugin opens a film only in the wake of the viewer's press** in its interface or on its film's
 * card, or to follow a film of its own that has just ended; never by itself over what is watched.
 */
import { onBeforeQuit } from '$lib/before-quit';
import { holdAdvance } from '$lib/endscreen.svelte';
import { frameStep } from '$lib/frame-step.svelte';
import { ownRecordOf } from '$lib/history.svelte';
import { locale, t } from '$lib/i18n.svelte';
import { opening } from '$lib/open.svelte';
import { showOsd } from '$lib/osd.svelte';
import { latest, widest, type Attempt } from '$lib/latest';
import { beginOpen, loadFiles, player, watchOpens } from '$lib/player.svelte';
import { playlist, queuePluginFilms } from '$lib/playlist.svelte';
import { carryPlace } from '$lib/resume.svelte';
import { enterStartScreen, startScreen } from '$lib/start-screen.svelte';
import { tracksToCarry } from '$lib/tracks.svelte';
import { whereNow } from '$lib/undo-log';

import { capabilitiesCopy } from './capabilities';
import { addressesOf, asObject, loadOptions, loggedForms, mpvAddress, readOpen, seasonEntries, seasonOf, type FilmQueue, type OpenRequest } from './film';
import { accessOf, may } from './grants';
import { carriedPlace, pickedStill, replaceRefused, tracksAfter, variantsAfter, withPicked } from './handover';
import { logLine } from './log';
import { dropPluginNotice, showPluginNotice } from './notice.svelte';
import { readRefusal } from './refusal';
import { decideStart } from './resume-decision';
import { forgetGestures, keepPress, manager, mayRun, noteGesture, pluginById, pressStands, setCall } from './runtime.svelte';
import { leaveForAnotherFilm, parkPluginSection } from './section.svelte';
import { seam } from './seam';
import { addPluginSource, addressOfOpening, isPluginRef, setFilmReader, type FilmToRead, carriedSecrets, lastSeasonOf, noteCarried, noteQueuedTitle, queuedTitleOf, rememberSeason, onPluginTrackPicked, parsePluginRef, pluginRef, pluginSourceOf, setPluginOpener, type CarriedTracks, type PickedTrack, type PluginSource, type RefOpened, type TrackWords } from './sources';
import type { PluginRecord } from './types';
import { filmVariants, mayHandOver, setSwitchPending, showVariants, switchOver } from './variants.svelte';
import { pluginName } from './words';

/** How often the plugin is told where its film is while it plays. */
const PROGRESS_MS = 10_000;
/** A position this far from where playback would have got by itself is a jump, told at once. */
const JUMP_S = 5;
/** After its film ended, a plugin may open the next for this long without a new press. */
const FOLLOW_MS = 30_000;
/** How long leaving the player waits for a plugin to pass the film's last position on. Leaving a film for
 * anything else waits as long as any call (`CALL_MS`), and a late answer there is not held against the plugin. */
const LAST_WORD_MS = 1500;
/** How long a film may take to begin moving before the viewer and its plugin are told that it did not start. */
const STREAM_START_MS = 30_000;
/** How long "started" waits for mpv to say where the film is and how long it is. */
const START_WAIT_MS = 3000;

export type PlaybackEvent = 'started' | 'progress' | 'paused' | 'resumed' | 'track' | 'ended' | 'stopped' | 'failed';



/** The plugin's film mpv is playing now. */
let playing: PluginSource | null = null;
/** Where it was when mpv last said: the place a stop is told with (mpv's own is gone by then). */
let position = 0;
let duration = 0;
let told = 0;
let ended = false;
/**
 * When it was last paused, and whether that was its end's doing: mpv pauses there by itself (`keep-open`). Only what
 * was seen to happen counts: of an end that a paused film is taken to mpv says nothing (measured on 0.41; the mirror
 * learns of it by its sweep), and that pause is the viewer's.
 */
let pausedAt = -Infinity;
let endPaused = false;
/** The two reports of an end, the pause and the end itself, come together, in either order. */
const END_PAUSE_MS = 250;
/** The film stands at its end, where mpv paused it and not the viewer. */
const pausedByEnd = (): boolean => player.eofReached && endPaused && !frameStep.reverse;
/** The film is loaded and its plugin has not been told yet: it is told once mpv says where it is and how long. */
let starting = false;
let startTimer: ReturnType<typeof setTimeout> | undefined;
/** mpv has said where the starting film is. */
let seen = false;
/** A report of the place under way: the next is not sent on top of it. */
let reporting = false;
/** When a film of this plugin's last ended, by plugin, and whether anything was opened since. */
const endedAt = new Map<string, { at: number; opens: Attempt }>();
let opened = 0;
/** A film handed to mpv and not loaded yet: if it never is, its plugin still hears it end (`stopped`), once. */
let awaiting: PluginSource | null = null;

/** The opening that took over from this one, by its session: said with this one's `stopped`. */
const replacedBy = new WeakMap<PluginSource, number>();
const replacement = (source: PluginSource): Record<string, number> => {
  const by = replacedBy.get(source);
  return by === undefined ? {} : { replacedBy: by };
};

/** The film that was waited for will not load: failed, or replaced before it did. */
function neverLoaded(): void {
  const source = awaiting;
  awaiting = null;
  if (source) void send(source, 'stopped', undefined, { ...unloadedPlace(source), ...replacement(source) });
}

/** A film mpv never loaded has no place of its own (the last one's is not lent to it), but for one that took over: the place it was to go on from. */
const unloadedPlace = (source: PluginSource): { position: number; duration: number } => (source.replaces === undefined ? { position: 0, duration: 0 } : { position: source.start.pos, duration: source.start.dur });

/** mpv could not open what it was given (from the bridge): a plugin's film it was is over. */
export function pluginLoadFailed(): void {
  neverLoaded();
  showVariants(null);
}

/** A replacement handed to mpv and not loaded yet, and the stream to go back to when it never is, with the viewer's tracks of it: once. */
let trial: Trial | null = null;
/** `picked`: what they chose while that one was on its way and is not carried out yet. */
type Trial = { source: PluginSource; back: PluginSource; tracks: CarriedTracks | undefined; picked: PluginSource['picked']; season: Films | null };
/** Going back to the stream before, by its own open. */
let goingBack: Attempt | null = null;

type Films = { films: FilmQueue['films'] };

/** Between two streams of one film: the window is not to turn to the start screen. Over once anything else is opened, or the film is left. */
export const pluginStreamReturns = (): boolean => (!!goingBack && !goingBack.stale) || (!!trial && !runs.get(trial.source)?.stale);

/** mpv could not open a replacement (from the bridge): the film goes back to the stream it had, and nothing has failed. */
export function replacementFailed(): boolean {
  const failed = trial;
  trial = null;
  if (!failed || runs.get(failed.source)?.stale) {
    goingBack = null;
    return false;
  }
  void goBack(failed.source, failed);
  return true;
}

/** The stream `back` again, at the place and with the pause of the replacement that did not open. */
async function goBack(failed: PluginSource, { back, tracks, picked, season }: Trial): Promise<void> {
  const record = pluginById(back.plugin);
  logLine(back.plugin, 'warn', 'the stream that was to take over did not open: back to the one before');
  if (record) showOsd(t('plugin.switch_back', { name: pluginName(record, locale()) }));
  if (startWatch?.source === failed) stopWatchingStart();
  const source: PluginSource = {
    ...back,
    url: addressOfOpening(back.url),
    session: ++opened,
    start: failed.start,
    replaces: failed.session,
    carried: tracks,
    picked: picked || failed.picked ? { ...picked, ...failed.picked } : undefined,
  };
  replacedBy.set(failed, source.session);
  // Said here and not when the load is over: whichever of the two is first, the failed one ends before it.
  if (awaiting === failed) neverLoaded();
  else void send(failed, 'stopped', undefined, { ...unloadedPlace(failed), ...replacement(failed) });
  given.add(failed);
  const run = claimPlayer(back.plugin);
  goingBack = run;
  runs.set(source, run);
  addPluginSource(source);
  try {
    await load(source, run, () => carryPlace(source.start.pos, source.start.dur).then(() => false), season, false);
  } catch (e) {
    logLine(back.plugin, 'warn', `the stream before did not come back: ${e instanceof Error ? e.message : String(e)}`);
    if (!run.stale) {
      opening.busy = false;
      goingBack = null;
      // Held back for it (`pluginStreamReturns`), and no event of mpv's is to come.
      if (player.filename === null && !startScreen.showEmpty) startScreen.emptyTimer = setTimeout(enterStartScreen, 300);
    }
  }
}

/** The openings already told that they are over, though mpv's answer about them is still to come. */
const given = new WeakSet<PluginSource>();

/**
 * mpv moved onto a queued reference by itself (the entry playing was removed from the queue), which it cannot
 * open: its plugin is asked for the film instead, and the failure is nobody's to be told of. From the bridge.
 */
export function queuedRefFailed(): boolean {
  const path = player.filePath;
  if (!path || !isPluginRef(path)) return false;
  void openFilm(path);
  return true;
}

/** The opening each film came by: stale once something else is opened, loaded yet or not. */
const runs = new WeakMap<PluginSource, Attempt>();

/** Tells the film's plugin. One that went idle or fell is not started again for it: it is held while its film plays. */
function send(source: PluginSource, type: PlaybackEvent, ms?: number, more: Record<string, unknown> = {}): Promise<void> {
  const record = pluginById(source.plugin);
  const session = manager.live(source.plugin);
  if (source.orphan || !record || !mayRun(record) || !may(record, 'playback') || !session || session.has.playback === false) return Promise.resolve();
  const event = {
    type,
    session: source.session,
    key: source.key,
    ...(source.source ? { source: source.source } : {}),
    ...(source.group ? { group: source.group } : {}),
    position,
    duration,
    paused: player.paused,
    ...more,
  };
  // A goodbye is bounded and may be late: that is not the plugin falling silent.
  const counted = type !== 'stopped';
  return session.call('fpPlayback', [event], ms, counted).then(
    () => {},
    (e) => logLine(source.plugin, 'warn', `${type} was not taken: ${e instanceof Error ? e.message : String(e)}`),
  );
}

function tell(type: PlaybackEvent, more?: Record<string, unknown>): void {
  if (!playing) return;
  if (type === 'progress') {
    if (reporting) return;
    reporting = true;
  }
  told = performance.now();
  const sent = send(playing, type, undefined, more);
  if (type === 'progress') void sent.finally(() => (reporting = false));
}

/** How long after it was asked for a film is open or has failed: what mpv wrote of it on the way is blanked then. */
const OPENED_MS = 3000;

/** mpv writes to its log every option and every address it opens, this film's token with them. */
const blankLog = (source: PluginSource): Promise<void> =>
  Promise.resolve(seam.host?.blankLog(carriedSecrets(), source.url.split('#')[0])).catch((e) => console.warn('[plugins] mpv\'s log was not blanked:', e));

/** The films left and not yet said goodbye to: one may have been left a moment before the player is closed. */
const leaving = new Set<Promise<void>>();

/** The film is no longer mpv's: its plugin is told where it was left. Only a player that quits cuts it short. */
function leave(quitting = false): void {
  const source = playing;
  if (!source) return;
  // Left before it was said to have started: said now, so that the plugin never hears of an end without a beginning.
  sayStarted();
  playing = null;
  // A newer film's own wait (armed when its load was handed over, before mpv says it loaded) is not this one's.
  if (startWatch?.source === source) stopWatchingStart();
  // The time is for all of it: a plugin that is starting again is waited for no longer than one that runs.
  const more = replacement(source);
  // While another stream of it takes over, the menu keeps what it offers.
  if (!pluginStreamReturns()) showVariants(null);
  const told = quitting ? Promise.race([send(source, 'stopped', LAST_WORD_MS, more), sleep(LAST_WORD_MS)]) : send(source, 'stopped', undefined, more);
  const done = Promise.all([blankLog(source), told]).then(() => {
    manager.release(source.plugin, 'film');
    leaving.delete(done);
  });
  leaving.add(done);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The film whose stream is waited for to begin moving, and where mpv first said it was. */
let startWatch: { source: PluginSource; timer: ReturnType<typeof setTimeout>; first: number | null } | null = null;

function stopWatchingStart(): void {
  if (startWatch) clearTimeout(startWatch.timer);
  startWatch = null;
}

/**
 * A film that never begins (a server that failed to start a transcode, and answers a playlist with nothing in it)
 * left mpv waiting at no length and no picture, and the viewer with no word. After `STREAM_START_MS` they are told,
 * and so is the plugin (`failed`), unless something else was opened meanwhile.
 */
function watchStart(source: PluginSource): void {
  stopWatchingStart();
  const timer = setTimeout(() => {
    if (startWatch?.source !== source) return;
    startWatch = null;
    if (runs.get(source)?.stale) return;
    // It took over from a film that was paused: whether it would move is not known.
    if (playing === source && player.paused) return;
    // A replacement that mpv still has not loaded: the stream before it is gone back to.
    if (trial?.source === source && replacementFailed()) return;
    const record = pluginById(source.plugin);
    logLine(source.plugin, 'warn', `its film did not start within ${STREAM_START_MS / 1000} s`);
    // Over the film itself, or while it is still being opened (a playlist with nothing in it never loads): one
    // that failed to open at all has said so already (`sayLoadFailure`, which ends `opening.busy`).
    const waited = player.hasFile ? player.filePath === source.url : opening.busy;
    if (record && waited) showOsd(t('plugin.stream_failed', { name: pluginName(record, locale()) }));
    failedOnes.add(source);
    void send(source, 'failed', undefined, playing === source ? {} : unloadedPlace(source));
  }, STREAM_START_MS);
  startWatch = { source, timer, first: null };
}

/** The openings whose plugin was told `failed`: such a stream it may replace without a press (`player.replace`). */
const failedOnes = new WeakSet<PluginSource>();

/** The viewer picked a track of the film in the player (`tracks.svelte.ts`): its plugin hears which, to remember it. */
function trackPicked(track: PickedTrack, words: TrackWords): void {
  // Another stream of it is on its way, and opens with its own: this is newer, and is for that one.
  const next = incoming();
  if (next) next.picked = { ...next.picked, [track.kind === 'audio' ? 'audio' : 'sub']: words };
  if (playing) void send(playing, 'track', undefined, { track });
}

/** A file opened in mpv (`file-loaded`, from the bridge). */
export function pluginFileLoaded(): void {
  dropPluginNotice();
  const source = pluginSourceOf(player.filePath);
  if (awaiting === source) awaiting = null;
  else neverLoaded();
  if (playing && playing !== source) leave();
  trial = null;
  goingBack = null;
  showVariants(source);
  if (toQueue && toQueue.source === source) queueSeason(source, toQueue.season, toQueue.run);
  toQueue = null;
  if (!source) {
    // Something else plays now (a file dropped over a plugin's section, a link).
    if (player.filePath) {
      leaveForAnotherFilm();
      // The viewer went on to something else: a plugin still asking its server for what was pressed
      // before does not put its film over this one.
      endedAt.clear();
      forgetGestures();
    }
    return;
  }
  if (playing !== source) manager.hold(source.plugin, 'film');
  playing = source;
  ended = false;
  position = 0;
  duration = player.duration;
  // "Started" is said with the place it starts at, which mpv reports a moment after the file is
  // loaded (a film resumed mid-way is at 0 until then), and with its length when mpv has one.
  starting = true;
  seen = false;
  clearTimeout(startTimer);
  startTimer = setTimeout(sayStarted, START_WAIT_MS);
}

function sayStarted(): void {
  if (!starting) return;
  starting = false;
  clearTimeout(startTimer);
  tell('started', playing?.replaces === undefined ? {} : { replaces: playing.replaces });
}

/** A property of mpv's changed to `data` (from the bridge, after the mirrors). */
export function pluginPropertyChanged(name: string, data?: unknown): void {
  if (name === 'filename' && player.filename === null) {
    leave();
    return;
  }
  if (!playing) return;
  switch (name) {
    case 'path':
      if (pluginSourceOf(player.filePath) !== playing) leave();
      break;
    case 'duration':
      if (player.duration > 0) duration = player.duration;
      if (starting && seen && duration > 0) sayStarted();
      break;
    case 'time-pos': {
      // mpv has no place between files and while one opens, which the mirror has as 0.
      if (data === null) break;
      const now = player.timePos;
      // It moves: it started. Where mpv first says it is may be the place it was asked to begin at.
      if (startWatch?.source === playing) {
        if (startWatch.first === null) startWatch.first = now;
        else if (Math.abs(now - startWatch.first) >= 1) stopWatchingStart();
      }
      const jumped = Math.abs(now - position) > JUMP_S;
      position = now;
      if (starting) {
        seen = true;
        if (duration > 0) sayStarted();
        break;
      }
      if (jumped || performance.now() - told >= PROGRESS_MS) tell('progress');
      break;
    }
    case 'pause':
      if (player.paused) pausedAt = performance.now();
      endPaused = player.paused && player.eofReached;
      // Paused by the viewer before it moved: whether it would have is not known, and not theirs to be told.
      if (player.paused && startWatch?.source === playing) stopWatchingStart();
      if (!starting) tell(player.paused ? 'paused' : 'resumed');
      break;
    case 'eof-reached':
      endPaused = player.eofReached && (!player.paused || performance.now() - pausedAt <= END_PAUSE_MS);
      if (player.eofReached && !ended) {
        ended = true;
        if (duration > 0) position = duration;
        // With another film on its way there is nothing to follow.
        if (!runs.get(playing)?.stale) endedAt.set(playing.plugin, { at: Date.now(), opens: watchOpens() });
        sayStarted();
        tell('ended');
      } else if (!player.eofReached) {
        ended = false;
      }
      break;
  }
}

const followsItsOwn = (id: string): boolean => {
  const end = endedAt.get(id);
  return !!end && Date.now() - end.at <= FOLLOW_MS && !end.opens.stale;
};

/** Neither the press nor the end counts once something else was opened after it: a late plugin opens nothing over that. */
const allowed = (id: string): boolean => pressStands(id) || followsItsOwn(id);

/** An open on the film's own account, for a stream that takes over: a press that stood still stands. */
function claimPlayer(id: string): Attempt {
  const pressed = pressStands(id);
  const run = beginOpen();
  if (pressed) keepPress(id);
  return run;
}

/** This plugin's own opening takes neither from it: one that failed may be tried again. */
function ownOpen(id: string): Attempt {
  const followed = followsItsOwn(id);
  const pressed = pressStands(id);
  const run = beginOpen();
  if (pressed) keepPress(id);
  const end = endedAt.get(id);
  if (followed && end) end.opens = watchOpens();
  return run;
}

/**
 * The season an episode plays in when its plugin's answer names none: the queue as it stands, when it holds
 * the episode (the viewer's removals and moves kept, down to the episode alone), else the last season the plugin
 * put in it (`lastSeasonOf`), so the queue does not shrink to one film at the first plugin that answers with less.
 */
function queuedSeason(film: { plugin: string; source: string; key: string }): { plugin: string; source: string; films: FilmQueue['films'] } | null {
  // Still on its way into the queue, which has only a part of it.
  if (filling && filling.plugin === film.plugin && filling.source === film.source && filling.films.some((f) => f.key === film.key)) return filling;
  const films: FilmQueue['films'] = [];
  const seen = new Set<string>();
  for (const entry of playlist.all) {
    if (entry.path === playlist.dropped) continue;
    const queued = parsePluginRef(entry.path) ?? pluginSourceOf(entry.path);
    if (!queued || queued.plugin !== film.plugin || queued.source !== film.source) continue;
    if (!seen.has(queued.key) && !!seen.add(queued.key)) films.push({ key: queued.key, title: queuedTitleOf(entry.path) ?? pluginSourceOf(entry.path)?.title ?? queued.key });
  }
  return seen.has(film.key) ? { plugin: film.plugin, source: film.source, films } : null;
}

/** The season of the film being opened, until mpv's queue holds it. */
let filling: { plugin: string; source: string; films: FilmQueue['films'] } | null = null;

/** The season to queue once its film is loaded: a replacement may fail, and mpv would go on to the next entry. */
let toQueue: { source: PluginSource; season: FilmQueue; run: Attempt } | null = null;

/** The season around a film that is loading, in mpv's queue by reference (`queuePluginFilms`). */
function queueSeason(source: PluginSource, season: FilmQueue, run: Attempt): void {
  // A newer open owns the player: neither the queue nor the season kept for the next answer is this one's.
  if (run.stale) return;
  rememberSeason({ plugin: source.plugin, source: source.source, films: season.films });
  const entries = seasonEntries(source, source.url, season);
  entries.forEach((entry, i) => i !== season.at && noteQueuedTitle(entry.path, entry.title));
  const mine = filling;
  void queuePluginFilms(entries, season.at, run)
    .catch((e) => logLine(source.plugin, 'warn', `its season was not queued: ${e instanceof Error ? e.message : String(e)}`))
    .finally(() => {
      if (filling === mine) filling = null;
    });
}

/** The films asked for again from their cards, by reference: the plugin may open one itself before it answers. */
const asked = new Map<string, { run: Attempt; room: boolean }>();

/** Hands a film to mpv, with the season it plays in. False never comes back: what overtook it is thrown. */
async function load(source: PluginSource, run: Attempt, takeOver: (() => Promise<boolean>) | undefined, season: { films: FilmQueue['films'] } | null, mayStop = true): Promise<void> {
  setTimeout(() => void blankLog(source), OPENED_MS);
  // Switched off while the player prepared the load: not sent to mpv. One sent already plays on.
  let sent = false;
  const gated: Attempt = {
    of: run,
    get stale() {
      const record = pluginById(source.plugin);
      return run.stale || (mayStop && !sent && !(record && mayRun(record) && may(record, 'player.open')));
    },
  };
  const at = season ? season.films.findIndex((f) => f.key === source.key) : -1;
  const queue = season && at >= 0 ? { films: season.films, at } : null;
  const loaded = await (takeOver ? loadFiles([source.url], gated, false, takeOver) : loadFiles([source.url], gated));
  const off = !loaded && gated.stale;
  sent = true;
  if (!loaded) {
    if (run.stale) throw new Error('player.open: the viewer opened something else');
    if (off) throw new Error('player.open: the plugin is off');
  } else if (!given.has(source) && playing !== source) {
    if (awaiting !== source) neverLoaded();
    awaiting = source;
  }
  // mpv gave it up before this came back (`goBack`): nothing of it is waited for.
  if (given.has(source)) return;
  filling = loaded && queue ? { plugin: source.plugin, source: source.source, films: queue.films } : null;
  if (loaded && queue) {
    if (!takeOver || playing === source) queueSeason(source, queue, run);
    else toQueue = { source, season: queue, run };
  }
  watchStart(source);
}

/** What mpv needs of a film besides what its plugin said: read again at every opening, the plugin still on at the end. */
async function dressed(id: string, request: OpenRequest, still: () => void): Promise<Pick<PluginSource, 'url' | 'options' | 'subtitles' | 'fetch'>> {
  const plugin = pluginById(id);
  // Its own session with its servers, for mpv, which has none. Without one the film may still open.
  const own = Object.keys(request.headers).some((h) => h.toLowerCase() === 'cookie');
  const cookies = own || !plugin ? null : await Promise.resolve(seam.host?.filmCookies(id, request.url, addressesOf(accessOf(plugin)))).catch(() => null);
  // Without it nothing is opened: the film would be fetched from wherever its server says.
  const proxy = await seam.host?.filmProxy(id);
  if (!proxy) throw new Error('player.open: this build cannot play it');
  const now = pluginById(id);
  // Switched off while the jar was read.
  if (!now || !mayRun(now) || !may(now, 'player.open')) throw new Error('player.open: the plugin is off');
  still();
  noteCarried([proxy, ...Object.values(request.headers).flatMap(loggedForms), ...(cookies ? [cookies.file, ...cookies.values] : [])]);
  const pins = now.pins;
  return {
    url: addressOfOpening(mpvAddress(request.url, pins)),
    options: loadOptions(request, proxy, cookies?.file ?? null),
    ...(request.subtitles.length ? { subtitles: request.subtitles.map((file) => ({ ...file, url: mpvAddress(file.url, pins) })) } : {}),
    fetch: { address: request.url, headers: Object.entries(request.headers) },
  };
}

/** The parts of a film's record that its plugin's answer says as they are. */
const saidOf = (request: OpenRequest): Pick<PluginSource, 'title' | 'audio' | 'subtitle' | 'chapters' | 'skip' | 'ids' | 'shareable'> => ({
  title: request.title,
  audio: request.audio,
  subtitle: request.subtitle,
  ...(request.chapters.length ? { chapters: request.chapters } : {}),
  ...(request.skip.intro || request.skip.credits ? { skip: request.skip } : {}),
  ...(request.ids ? { ids: request.ids } : {}),
  ...(request.shareable ? { shareable: true } : {}),
});

/**
 * `player.open` of a plugin's: checked, given its beginning, and handed to the player. It claims the
 * player here, or at the press on a card (`asked`), so that what the viewer opens while the plugin and
 * mpv are waited for is not replaced by it.
 */
async function open(plugin: PluginRecord, args: unknown): Promise<{ session: number }> {
  const id = plugin.manifest.id;
  const request = readOpen(args, accessOf(plugin), pluginName(plugin, locale()));
  const film = { plugin: id, source: request.source, key: request.key };
  // The film asked for by a card or the queue, while it is asked: opened on that account, press or no press.
  const account = asked.get(pluginRef(film));
  // A key from somebody else in a room plays only where the plugin says its keys are for that, whichever way it opens the film.
  if (account?.room && !request.shareable) throw new Error('player.open: the film was asked for by a room, and is not marked as shareable');
  const begun = account?.run;
  if (!begun && !allowed(id)) throw new Error('player.open: a film is opened by the viewer’s press, not by the plugin itself');
  const run = begun ?? ownOpen(id);
  const still = () => {
    if (run.stale) throw new Error('player.open: the viewer opened something else');
  };
  try {
    still();
    const forMpv = await dressed(id, request, still);
    const season = seasonOf(film, request.queue, queuedSeason(film) ?? lastSeasonOf(film));
    const source: PluginSource = {
      ...film,
      ...saidOf(request),
      ...forMpv,
      by: pluginName(plugin, locale()),
      group: request.group,
      session: ++opened,
      start: decideStart(request, ownRecordOf(pluginRef(film)), Date.now()),
      ...(request.variants.length ? { variants: request.variants, variant: request.variant } : {}),
    };
    addPluginSource(source);
    runs.set(source, run);
    // A film's end is followed once.
    endedAt.delete(id);
    // The section steps aside for the film, and is come back to when the film is left.
    parkPluginSection();
    await load(source, run, undefined, season);
    return { session: source.session };
  } catch (e) {
    // The busy state is this open's to take down, unless a newer one has it.
    if (!widest(run).stale) opening.busy = false;
    throw e;
  }
}

/** The replacements of a stream, the viewer's and the plugins' own: the newest alone goes on. */
const switches = latest();

/** A replacement on its way through `loadFiles`, which is not turned round there, and what the viewer chose since. */
let handing: { to: string | null; source: PluginSource | null; next: { id: string; off: boolean; subtitles: boolean } | null } | null = null;

/** The replacement on its way from here to mpv, or in mpv and not loaded: nothing is known of its tracks yet. */
function incoming(): PluginSource | null {
  const source = handing?.source ?? (awaiting?.replaces !== undefined ? awaiting : null);
  return source === playing ? null : source;
}

/** The viewer's request for another variant, while its plugin is asked: stale once anything is opened. */
let asking: Attempt | null = null;

/** Whether another stream of the film is past calling off and not loaded yet. */
export const streamIncoming = (): boolean => incoming() !== null;

/** The replacement the viewer chose in the subtitle menu, while nothing newer has been chosen. */
let subtitleSwitch: Attempt | null = null;

/** Whether the film `from` is still the one to replace: nothing opened, nothing newer chosen, the film not left. */
function switching(from: PluginSource, subtitles = false): () => void {
  const mine = switches.begin();
  subtitleSwitch = subtitles ? mine : null;
  const opens = watchOpens();
  return () => {
    if (mine.stale || opens.stale || (awaiting ?? playing) !== from) throw new Overtaken();
    if (!mayHandOver()) throw new Error('player.replace: not while casting or watching together');
  };
}

/** Something newer of the viewer's took its place: nothing to say to them. */
class Overtaken extends Error {
  constructor() {
    super('player.replace: the viewer went on to something else');
  }
}

/**
 * Another stream in the place of `from`, the same film: it plays on until the new one is ready to be handed over,
 * and only then is the player claimed. The place, the pause and the tracks are read at that moment, and the place
 * the plugin named is not: the viewer is where they are.
 */
async function handOver(from: PluginSource, answer: OpenRequest, chosen: string | null, still: () => void, off = false): Promise<{ session: number }> {
  const id = from.plugin;
  still();
  const variants = variantsAfter(from, answer, chosen);
  const kind = off ? 'off' : (variants.variants.find((v) => v.id === variants.variant)?.kind ?? 'audio');
  // Chosen for its subtitles, it shows them: its first ones when its plugin named none. For Off it shows none.
  const subtitle = off ? false : (answer.subtitle ?? (chosen !== null && kind === 'subtitle' ? 1 : null));
  const request: OpenRequest = { ...answer, subtitle };
  const forMpv = await dressed(id, request, still);
  // What it plays in is the queue as the viewer has it, whatever the answer says.
  const season = queuedSeason(from) ?? lastSeasonOf(from);
  const mine: NonNullable<typeof handing> = { to: variants.variant, source: null, next: null };
  handing = mine;
  const run = claimPlayer(id);
  const source: PluginSource = {
    plugin: id,
    source: from.source,
    key: from.key,
    ...saidOf(request),
    ...forMpv,
    ...(from.by ? { by: from.by } : {}),
    group: request.group || from.group,
    session: ++opened,
    start: { ...from.start, resumed: false },
    ...(variants.variants.length ? variants : {}),
    replaces: from.session,
    ...(off && from.variant ? { left: from.variant } : {}),
  };
  mine.source = source;
  addPluginSource(source);
  runs.set(source, run);
  try {
    await load(source, run, async () => {
      // Nothing can overtake it from here to mpv. A film that has not loaded yet goes on from where it was to begin.
      const live = playing === from;
      const at = live ? { pos: whereNow()?.pos ?? position, dur: duration } : from.start;
      source.start = { pos: carriedPlace(at.pos, at.dur), dur: at.dur, resumed: false };
      if (live) position = source.start.pos;
      // The stream to go back to is the last one that played: not one that failed, nor one that never loaded.
      const before = trial?.source === from ? trial : null;
      const back = live ? from : (before?.back ?? null);
      const tracks = live ? tracksToCarry() : before ? before.tracks : from.carried;
      // The viewer's choice is newer than all of these, one of the stream they had before included. Without it, each is as
      // old as the stream it was made on, or for.
      const after = (over: PluginSource): Parameters<typeof tracksAfter>[1] => ({
        variantChanged: chosen !== null || variants.variant !== (over.variant ?? null),
        kind,
        audioNamed: request.audio !== null,
        subtitleNamed: subtitle !== null,
      });
      const picks = live || !from.picked ? undefined : tracksAfter({ files: [], ...from.picked }, after(from));
      const kept = tracks && tracksAfter(tracks, after(back ?? from));
      source.carried = picks ? { ...kept, ...picks, files: kept?.files ?? [] } : kept;
      if (!live && from.picked) source.picked = { ...pickedStill(from.picked, source.carried), ...source.picked };
      trial = back && !failedOnes.has(back) ? {
        source,
        back,
        tracks: live ? tracks : withPicked(tracks, from.picked),
        picked: live ? (filmVariants.offKept ? { sub: 'no' } : undefined) : before?.picked,
        season,
      } : null;
      replacedBy.set(from, source.session);
      await carryPlace(source.start.pos, source.start.dur);
      // Its end is to come again, with the new stream. One still on its way was let go on with its own loading.
      return live && pausedByEnd();
    }, season);
  } catch (e) {
    if (trial?.source === source) trial = null;
    if (!run.stale) {
      opening.busy = false;
      // Nothing reached mpv: the film it has is its own again.
      replacedBy.delete(from);
    }
    throw run.stale ? new Overtaken() : e;
  } finally {
    if (handing === mine) handing = null;
    // Chosen while this one was handed over: asked for now, from whichever of the two it has come to.
    if (mine.next !== null && !run.stale) void chooseVariant(mine.next.id, mine.next.off);
    if (!run.stale) switchOver();
  }
  return { session: source.session };
}

/** `player.replace` of a plugin's: its own film that plays (or is being opened) goes on from another stream. */
async function replace(plugin: PluginRecord, session: unknown, args: unknown): Promise<{ session: number }> {
  const id = plugin.manifest.id;
  const from = awaiting ?? playing;
  const request = readOpen(args, accessOf(plugin), from?.title || pluginName(plugin, locale()));
  const pressed = pressStands(id);
  // Not over what the viewer has opened since, which may still be on its way to mpv.
  const failed = !!from && failedOnes.has(from) && !byItself.has(from) && !runs.get(from)?.stale;
  const refused = replaceRefused(from, { plugin: id, source: request.source, key: request.key, session }, { pressed, failed, alone: mayHandOver() });
  if (refused || !from || from.orphan) throw new Error(`player.replace: ${refused ?? 'that session is not playing'}`);
  const done = await handOver(from, request, null, switching(from));
  const now = awaiting ?? playing;
  // Not a chain of them: one that replaced a failed stream with no press of the viewer's is the last such.
  if (!pressed && now?.session === done.session) byItself.add(now);
  return done;
}

/** The openings a plugin made by itself in the place of one that failed. */
const byItself = new WeakSet<PluginSource>();

/**
 * The plugin said why it does not play what the viewer asked for (`readRefusal`): said to them once, with the way
 * out when it named one. False when the answer is no refusal.
 */
function refusedBy(plugin: PluginRecord, answer: Record<string, unknown>, retry: () => void): boolean {
  const id = plugin.manifest.id;
  const refused = readRefusal(answer, (plugin.manifest.sections ?? []).map((s) => s.id));
  if (!refused) return false;
  if (refused.odd) logLine(id, 'warn', `its refusal of a film had ${refused.odd}`);
  const words = refused.words ?? 'plugin.card_failed';
  if (refused.action) showPluginNotice({ plugin: id, words, action: refused.action, retry });
  else showOsd(t(words, { name: pluginName(plugin, locale()) }));
  return true;
}

/**
 * The variant the film is of, or is about to be: the menus show the one before until the next is loaded.
 */
export const comingVariant = (): string | null => (handing ? handing.to : ((awaiting ?? playing)?.variant ?? null));

/** Whatever was asked for in the place of the stream that plays is not wanted any more. */
function callOff(): void {
  switches.begin();
  const request = asking;
  asking = null;
  if (request && !request.stale) switchOver();
}

/** The viewer chose something else in the subtitle menu: subtitles in another stream, still asked for, are not wanted. */
export function dropSubtitleSwitch(): void {
  // An Off kept from before is older than this choice.
  filmVariants.offKept = false;
  if (subtitleSwitch && !subtitleSwitch.stale && !handing) callOff();
  subtitleSwitch = null;
  if (handing?.next?.subtitles) handing.next = null;
}

/**
 * The viewer chose another variant of the film in the audio or the subtitle menu: its plugin is asked for that
 * stream, and it takes over from the one that plays. Whatever goes wrong, the one that plays goes on. `off`: it was
 * chosen as the subtitle menu's Off (`FilmVariant.off`).
 */
export async function chooseVariant(variant: string, off = false): Promise<void> {
  const from = awaiting ?? playing;
  const one = from?.variants?.find((v) => v.id === variant);
  const label = one?.label;
  // Another film is on its way, and the menu still shows the variants of the one before.
  if (!from || filmVariants.of !== pluginRef(from) || label === undefined || !mayHandOver()) return;
  const subtitles = off || one?.kind === 'subtitle';
  if (handing) return void (handing.next = { id: variant, off, subtitles });
  // The one that plays: whatever was on its way to take its place is not wanted any more.
  if (variant === from.variant) {
    // On its way still, and chosen again: over the track picked since.
    if (from === awaiting && from.picked) delete from.picked[subtitles ? 'sub' : 'audio'];
    if (subtitles) filmVariants.offKept = false;
    return callOff();
  }
  const plugin = from.orphan ? undefined : pluginById(from.plugin);
  if (!plugin) return void showOsd(t('plugin.card_gone'));
  const name = pluginName(plugin, locale());
  if (!mayRun(plugin)) return void showOsd(t('plugin.card_off', { name }));
  const still = switching(from, subtitles);
  dropPluginNotice();
  // The next episode is not to begin while the viewer waits for this one in another voice or with other subtitles.
  holdAdvance();
  const request = (asking = watchOpens());
  noteGesture(from.plugin);
  showOsd(t('plugin.switching'), { sub: off ? t('osd.subs_off') : label });
  try {
    const session = await manager.ensure(from.plugin);
    still();
    noteGesture(from.plugin);
    const answer = asObject(await session.call('fpOpen', [{ key: from.key, ...(from.source ? { source: from.source } : {}), resume: null, variant }]));
    still();
    const now = pluginById(from.plugin) ?? plugin;
    // The same choice again, while it is still this film that plays.
    if (refusedBy(now, answer, () => (awaiting ?? playing) === from && void chooseVariant(variant, off))) return;
    if (!answer.url) throw new Error('the plugin gave no film for this variant');
    await handOver(from, readOpen({ ...answer, key: from.key, source: from.source }, accessOf(now), from.title), variant, still, off);
  } catch (e) {
    if (e instanceof Overtaken) return;
    try {
      still();
    } catch {
      return;
    }
    logLine(from.plugin, 'error', `another variant of its film did not open: ${e instanceof Error ? e.message : String(e)}`);
    showOsd(t('plugin.switch_failed', { name }));
  } finally {
    if (asking === request) {
      asking = null;
      if (!request.stale) switchOver();
    }
  }
}

/**
 * A card of "continue watching" or "recently watched" that is a plugin's film: the plugin is asked
 * to play its key again (`fpOpen`), and answers with the film, at an address that is good today. The
 * answer is opened by the same rules as a `player.open` of its own, which it may have called instead.
 * The press on the card is the viewer's gesture. A plugin that is off is not started for it: the card
 * says to switch it on.
 */
async function openFilm(ref: string, begun?: Attempt, press = true, room = false): Promise<RefOpened> {
  const film = parsePluginRef(ref);
  const plugin = film ? pluginById(film.plugin) : undefined;
  if (!film || !plugin) {
    showOsd(t('plugin.card_gone'));
    return 'failed';
  }
  dropPluginNotice();
  const name = pluginName(plugin, locale());
  if (!mayRun(plugin)) {
    showOsd(t('plugin.card_off', { name }));
    return 'failed';
  }
  if (begun?.stale) return 'overtaken';
  const run = begun ?? beginOpen();
  if (press) noteGesture(film.plugin);
  const account = { run, room };
  asked.set(ref, account);
  // Said before it starts: the plugin asks its server before anything reaches mpv.
  opening.busy = true;
  const before = opened;
  try {
    const session = await manager.ensure(film.plugin);
    if (run.stale) return 'overtaken';
    const own = ownRecordOf(ref);
    // The start of it took its time: the press still counts from where the plugin hears of it.
    if (press) noteGesture(film.plugin);
    const answered = await session.call('fpOpen', [
      {
        key: film.key,
        ...(film.source ? { source: film.source } : {}),
        resume: own ? { position: own.done ? 0 : own.pos, updatedAt: own.ts, finished: own.done === true } : null,
        ...(room ? { room: true } : {}),
      },
    ]);
    const answer = asObject(answered);
    // Something else opened by the viewer (or another card) while the plugin answered: not this film's.
    if (run.stale) return 'overtaken';
    // Opened by the plugin itself, under this card's press (`asked`).
    if (opened !== before) return 'opened';
    if (refusedBy(pluginById(film.plugin) ?? plugin, answer, () => void openFilm(ref, undefined, true, room))) return 'failed';
    if (!answer.url) throw new Error('the plugin opened nothing');
    // The card is of this film, whatever the plugin calls the one it answers with.
    await open(pluginById(film.plugin) ?? plugin, { ...answer, key: film.key, source: film.source });
    return run.stale ? 'overtaken' : 'opened';
  } catch (e) {
    logLine(film.plugin, 'error', `its film did not open from a card: ${e instanceof Error ? e.message : String(e)}`);
    if (run.stale) return 'overtaken';
    showOsd(t('plugin.card_failed', { name }));
    return 'failed';
  } finally {
    if (asked.get(ref) === account) asked.delete(ref);
    // Nothing reached mpv (the plugin refused, or failed, or the room it was asked for went on): the busy
    // state is this open's to take down, unless a newer open has it.
    if (opened === before && !widest(run).stale) opening.busy = false;
  }
}

/**
 * Where a queued film is now, for the player to read its first and last minutes (`skip-detect.svelte.ts`): the
 * plugin's `open` is asked with `prepare: true`, which says that nothing will play. Only a plugin that runs
 * already (its film holds it) and may open films is asked; its answer is checked as any film's is, and the
 * film is read under the reference it was asked by, whatever key the answer names.
 */
async function readQueued(ref: string): Promise<FilmToRead | null> {
  const film = parsePluginRef(ref);
  const plugin = film ? pluginById(film.plugin) : undefined;
  if (!film || !plugin || !mayRun(plugin) || !may(plugin, 'player.open')) return null;
  const session = manager.live(film.plugin);
  if (!session) return null;
  try {
    const answer = asObject(await session.call('fpOpen', [{ key: film.key, ...(film.source ? { source: film.source } : {}), resume: null, prepare: true }]));
    if (!answer.url) return null;
    const request = readOpen({ ...answer, key: film.key, source: film.source }, accessOf(plugin), pluginName(plugin, locale()));
    // Marked by its service: nothing of it is read, as a comparison for another episode either.
    if (request.skip.intro || request.skip.credits) return null;
    return { plugin: film.plugin, reference: ref, address: request.url, headers: Object.entries(request.headers) };
  } catch (e) {
    logLine(film.plugin, 'warn', `the next film was not given for reading: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** The plugins' films: opened, and reported on. Call once, at start. */
export function initPluginPlayback(): void {
  setPluginOpener(openFilm);
  setFilmReader(readQueued);
  onPluginTrackPicked(trackPicked, dropSubtitleSwitch);
  setSwitchPending(() => (!!asking && !asking.stale) || streamIncoming() || (!!goingBack && !goingBack.stale));
  // The player is closing: the film's last position reaches its plugin before the window goes.
  onBeforeQuit(async () => {
    // An opening still on its way is overtaken: loaded during the wait below, it would end with no `stopped`.
    beginOpen();
    leave(true);
    const unloaded = awaiting;
    awaiting = null;
    if (unloaded) leaving.add(Promise.race([send(unloaded, 'stopped', LAST_WORD_MS, unloadedPlace(unloaded)), sleep(LAST_WORD_MS)]));
    // A film left a moment before is still being said goodbye to, with its own longer time: not waited for past this.
    await Promise.race([Promise.all(leaving), sleep(LAST_WORD_MS)]);
  });
  // The plugin's own arguments end here.
  setCall('open', (plugin, args) => open(plugin, args));
  setCall('replace', (plugin, session, args) => replace(plugin, session, args));
  setCall('capabilities', () => capabilitiesCopy());
}
