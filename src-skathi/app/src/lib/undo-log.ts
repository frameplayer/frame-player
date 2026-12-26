/**
 * What undo can take back, written down as it happens (`undo.ts` carries it out).
 *
 * The gestures say so themselves, at the same places that tell a room: `playback`'s verbs, and the
 * seekbar and the wheel where they end (`seek.svelte.ts`). mpv's own events would not do: a seek
 * looks the same from there whether the viewer, the room's reconciler, an A–B loop or a resume made
 * it, and only the viewer's is theirs to take back. Films are noted from the loader's hooks
 * (`bridge.svelte.ts`), which every way of opening one passes through.
 *
 * In memory only, for the run. It sits below `seek` and `playback` in the import graph.
 */

import { isAnnouncementSource } from './announce/played';
import { cast } from './cast/state.svelte';
import { isDemoSource } from './demo.svelte';
import { displayName } from './format';
import type { Attempt } from './latest';
import { player, positionNow } from './player.svelte';
import { playlist, queueFrom, queueIsOwn, waitingPath } from './playlist.svelte';
import { isQueuedRef } from './queue-ref';
import { isPluginSource, refOf } from './plugins/sources';
import { isLocalFile, magnetFor, parseTorrentUrl, sourceId } from './source';
import { isShareSource } from './sync/share-source';
import { torrent } from './torrent.svelte';
import { SAME_PLACE_S, UndoStack, type FilmEntry, type Origin, type SeekRun, type UndoDir } from './undo-stack';

/** A film as it was left: where, and what it takes to open it again. */
export interface Film {
  id: string;
  /// For a plugin's film its reference (`plugin://…`), never its address: that was for one opening, and
  /// what opens it again is its plugin, which must still be on and may refuse (`reopenSource`).
  path: string;
  title: string;
  /// Null for a film that was not up yet when it was left: it opens as it would from the history.
  pos: number | null;
  dur: number;
  paused: boolean;
  /// The queue, when the viewer chose it file by file. A folder's and a torrent's are built again.
  queue: string[] | null;
  /// How to find its torrent again. The store of remembered ones holds nothing for a private one,
  /// a room guest's, or with the history off.
  magnet: string | null;
  /// An announcement's video, which the history must go on leaving out (announce/played.ts).
  announcement: boolean;
}

export const undoStack = new UndoStack<Film>();

// ---- Where playback is ------------------------------------------------------

/**
 * Where the last gesture is taking the playhead, until the position reports say it got there.
 *
 * mpv answers a seek tens of milliseconds later, on a slow file seconds later, and its mirror keeps
 * the old position meanwhile; a press in that time would be written down as having begun there.
 */
let heading: { id: string; was: number; to: number; at: number; landedAt: number; exact: boolean } | null = null;

/// A seek that never reports stops being believed after this.
const HEADING_MS = 4000;
/// How long after mpv says a seek landed its position report is surely in.
const REPORT_MS = 150;
/// How long after a landing an exact step that is not at its place is given up: the landing was the press before it.
const EARLIER_MS = 1500;

function reported(): number {
  return cast.remote ? cast.time : positionNow();
}

/** Where playback is, with a seek still on its way counted as done. Null with nothing to seek in. */
export function whereNow(): Origin | null {
  const path = player.filePath;
  if (!player.hasFile || !path || isDemoSource(path)) return null;
  // The queue moves on under a cast: mpv has the next film already and the television the last one.
  if (cast.remote && cast.following > 0) return null;
  if (!((cast.remote ? cast.duration : player.duration) > 0)) return null;
  const id = sourceId(path);
  const now = performance.now();
  let pos = reported();
  if (heading) {
    // Arrived once mpv has said so, or the report is nearer to the target than to the start. Not
    // "at the target": a keyframe seek lands up to a group of frames away from it.
    // An exact step does land at its target, and of two quick ones mpv lands the first while the second waits.
    const played = ((now - heading.at) / 1000) * Math.max(1, player.speed);
    // In an A–B loop playback leaves the place behind by itself.
    const arrived = heading.exact && player.loopA === null && player.loopB === null
      ? now - heading.landedAt > EARLIER_MS || (pos > heading.to - 0.3 && pos < heading.to + played + 0.5)
      : now - heading.landedAt > REPORT_MS || Math.abs(pos - heading.to) < Math.abs(pos - heading.was);
    if (heading.id !== id || arrived || now - heading.at > HEADING_MS) heading = null;
    else pos = heading.to;
  }
  return { id, pos, at: now };
}

/** The playhead was sent to `to`, by a gesture or by undo itself. */
export function headFor(id: string, to: number, exact = false) {
  const was = reported();
  // There already: a drag whose last preview was the place, or a television, whose position is
  // taken for granted as the command goes out.
  heading = Math.abs(was - to) < SAME_PLACE_S ? null : { id, was, to, at: performance.now(), landedAt: Infinity, exact };
}

/** mpv finished a seek (`playback-restart`). */
export function noteSeekLanded() {
  if (heading) heading.landedAt = performance.now();
}

/**
 * A gesture of the viewer's has sent the playhead from `origin` (`whereNow`, read before anything
 * moved) to `to`. A run's gestures in quick succession are one entry. `exact`: mpv lands on `to` itself.
 */
export function noteSeek(origin: Origin | null, to: number, run: SeekRun | null = null, exact = false) {
  // The file changed while the gesture ran: neither position says anything about the other.
  if (!origin || !player.filePath || sourceId(player.filePath) !== origin.id) return;
  const end = cast.remote ? cast.duration : player.duration;
  const target = Math.max(0, end > 0 ? Math.min(end, to) : to);
  undoStack.seek(origin, target, performance.now(), run);
  headFor(origin.id, target, exact);
}

/// Where playback was before the drag and before the wheel scrub under way (`seek.svelte.ts`): what
/// undo goes back to. Read as the gesture begins, since its previews move the position from then on.
export const began: { drag: Origin | null; scrub: Origin | null } = { drag: null, scrub: null };

// ---- Films ------------------------------------------------------------------

/// Files mpv has opened, counted: whether the film handed to it last ever came up.
let opened = 0;
/// The last one to come up, and its torrent's magnet. Taken then and not when it is left:
/// `torrent.info` is the next torrent's before the next film replaces this one.
let up: { path: string; magnet: string | null } | null = null;
/// A film was handed to mpv and has not come up.
let waiting = false;
/// Opens mpv gave up on, counted.
let failed = 0;
/// The film being replaced, as it was when the open `run` began. The newest open's alone: an older
/// one that is overtaken reaches mpv no more.
let leaving: { run: Attempt; film: Film | null; opened: number } | null = null;

/// Opens that are not the viewer's choice of a film: the room's.
const notViewers = new WeakSet<Attempt>();
/// Opens undo made: what the hand-over does instead of adding an entry.
const restoring = new WeakMap<Attempt, { dir: UndoDir; entry: FilmEntry<Film> }>();

export function notTheViewers(run: Attempt) {
  notViewers.add(run);
}

/// The room's open, or one narrower made of it (a plugin's film, gated on the room and on its plugin).
function roomsOwn(run: Attempt): boolean {
  for (let r: Attempt | undefined = run; r; r = r.of) if (notViewers.has(r)) return true;
  return false;
}

/// Opens that bring back the film another one was picked over in the queue, by the id of the one that did not open.
const comingBack = new WeakMap<Attempt, string>();

/** The open `run` puts things back as they were before `dead` was tried: nothing the viewer did is taken for it. */
export function comesBack(run: Attempt, dead: string) {
  comingBack.set(run, dead);
}

export function restoresFilm(run: Attempt, dir: UndoDir, entry: FilmEntry<Film>) {
  restoring.set(run, { dir, entry });
}

/**
 * What undo keeps of an address: a plugin's film by its reference, the way the history keeps it. Null for
 * a plugin's address whose reference is not known: there is nothing to open it again with. Nor is there
 * with a film a room member sent, whose address is good while the sharing lasts.
 */
function kept(path: string): string | null {
  if (isShareSource(path)) return null;
  return isPluginSource(path) ? refOf(path) : path;
}

function filmNow(): Film | null {
  const path = player.filePath;
  if (!player.hasFile || !path || isDemoSource(path) || waiting) return null;
  const stored = kept(path);
  if (!stored) return null;
  const here = up?.path === path ? whereNow() : null;
  const dur = cast.remote ? cast.duration : player.duration;
  // Left at its end, it comes back a second before it: opened on the end itself it would count
  // down to the next file.
  const pos = here && dur > 0 ? Math.max(0, Math.min(here.pos, dur - 1)) : null;
  // With torrents in it, the viewer's own queue is kept by what stands for them: their addresses may not outlive this
  // film. Asked of the queue and not of a reference still waiting in it: once every torrent has been opened none is.
  const entries = playlist.all;
  const mixed = entries.some((e) => isQueuedRef(e.path) || (queueIsOwn() && parseTorrentUrl(e.path)));
  return {
    id: sourceId(path),
    path: stored,
    title: entries.find((e) => e.path === path)?.title || player.mediaTitle || displayName(path, isLocalFile(path)),
    pos,
    dur,
    paused: cast.remote ? cast.paused : player.paused || player.eofReached,
    queue:
      queueFrom() === 'chosen' && entries.length > 1 && (mixed || !parseTorrentUrl(path)) && entries.some((e) => e.path === path) && !entries.some((e) => isPluginSource(e.path))
        ? entries.map((e) => (mixed ? waitingPath(e.path) : e.path))
        : null,
    magnet: up?.path === path ? up.magnet : null,
    announcement: isAnnouncementSource(path),
  };
}

/** A film is about to be replaced (`beforeLoad`): before the queue, the cast or the position go. */
export function noteFilmLeaving(run: Attempt) {
  leaving = { run, film: filmNow(), opened };
}

/**
 * The film of the open `run` is being handed to mpv (`handingOver`), so the one before it is gone.
 *
 * Opened over a film it is an entry. Opened over nothing, or by the room, it is a new beginning:
 * what came before is not "the film before this one" any more.
 */
export function noteFilmOpened(videos: string[], run: Attempt) {
  const was = leaving?.run === run ? leaving : null;
  leaving = null;
  const missed = waiting;
  waiting = was !== null && opened === was.opened;
  const dead = comingBack.get(run);
  if (dead !== undefined) {
    if (missed) undoStack.unopened((film) => film.id === dead);
    return;
  }
  // Undo's own run, or one narrower made of it (a plugin's film, gated on its plugin).
  const restored = restoring.get(run) ?? (run.of && restoring.get(run.of));
  if (restored) {
    undoStack.move(restored.dir, restored.entry, was?.film ?? null);
    return;
  }
  const path = videos[0];
  const stored = kept(path);
  // A plugin's opening nobody can name again: nothing before it is "the film before this one" any more.
  if (!stored) {
    undoStack.clear();
    return;
  }
  const to: Film = {
    id: sourceId(path),
    path: stored,
    title: displayName(path, isLocalFile(path)),
    pos: null,
    dur: 0,
    paused: false,
    queue: videos.length > 1 && !videos.some(isPluginSource) ? [...videos] : null,
    // Already known, and this film may be left before it comes up.
    magnet: magnetOf(path),
    announcement: isAnnouncementSource(path),
  };
  if (was?.film?.id === to.id) return;
  if (roomsOwn(run)) undoStack.clear();
  else if (was?.film) undoStack.film(was.film, to);
  // The film handed over before this one never came up: the one to go back to is still the one before it.
  else if (missed) undoStack.retarget(to);
  else undoStack.clear();
}

/** mpv has opened a file: the film just handed over, or the next one of the queue. */
export function noteFilmUp() {
  opened++;
  waiting = false;
  heading = null;
  const path = player.filePath;
  if (!path) return;
  up = { path, magnet: magnetOf(path) };
}

/// The magnet of the torrent open now, when `path` is a file of it.
function magnetOf(path: string): string | null {
  const ref = parseTorrentUrl(path);
  const info = torrent.info;
  return ref && info?.info_hash.toLowerCase() === ref.infoHash ? magnetFor(info.info_hash, info.name, info.trackers) : null;
}

/** mpv gave up on the file it was opening. */
export function noteFilmFailed() {
  failed++;
}

export const filmFailures = () => failed;

/**
 * The history forgot these sources, or everything (null): so does undo, a film on its way into the
 * list and a gesture still going included. A queue kept with another film loses them and stays.
 */
export function undoForgets(matches: ((id: string) => boolean) | null) {
  if (leaving?.film && (!matches || matches(leaving.film.id))) leaving.film = null;
  if (began.drag && (!matches || matches(began.drag.id))) began.drag = null;
  if (began.scrub && (!matches || matches(began.scrub.id))) began.scrub = null;
  if (!matches) {
    undoStack.clear();
    return;
  }
  undoStack.drop(matches);
  for (const film of [...undoStack.films(), leaving?.film]) {
    if (film?.queue) film.queue = film.queue.filter((path) => !matches(sourceId(path)));
  }
}

/** The viewer went back to the start screen: nothing plays for undo to take back. */
export function undoStartsOver() {
  undoStack.clear();
  leaving = null;
  waiting = false;
}
