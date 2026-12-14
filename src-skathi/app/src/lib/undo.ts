/**
 * Undo and redo: back to where playback was before the last seek, and back to the film that was
 * playing before another one was opened over it.
 *
 * What there is to take back is written down by `undo-log.ts` and ordered by `undo-stack.ts`. Here
 * an entry is carried out the way the viewer would have done it by hand: a seek through `playback`,
 * so that a television, a room and a room's host-only rule have their say, and a film through the
 * ordinary open, so that resuming, tracks, the queue and the privacy rules apply to it.
 */

import { setProperty } from '$host/mpv';

import { markAnnouncementSource } from './announce/played';
import { cast } from './cast/state.svelte';
import { sayOnceShown } from './endscreen.svelte';
import { formatTime } from './format';
import { onRecentCleared, onStoresDropped } from './history.svelte';
import { t } from './i18n.svelte';
import type { Attempt } from './latest';
import { reopenSource } from './open.svelte';
import { showOsd } from './osd.svelte';
import { playback, returnTo } from './playback.svelte';
import { beginOpen, player } from './player.svelte';
import { setPendingResume } from './resume.svelte';
import { endScrub, seek } from './seek.svelte';
import { sourceId } from './source';
import { type Film, filmFailures, restoresFilm, undoForgets, undoStack, whereNow } from './undo-log';
import type { FilmEntry, UndoDir } from './undo-stack';

// What the viewer had forgotten is not to be brought back by a key either: these fire for a card
// forgotten, a torrent deleted, a folder excluded and a history cleared.
onStoresDropped((matches) => forget(matches));
onRecentCleared(() => forget(null));

/// The film undo is bringing back, until it is up. A press meanwhile does nothing: the place it
/// would start from is neither film's.
let bringing: Attempt | null = null;
/// How long the keys wait for a film handed to mpv to come up. A stream may take longer.
const UP_WAIT_MS = 5000;
const UP_POLL_MS = 50;

/// The place of the film being brought back, until it is up.
let place: { id: string; drop: () => void } | null = null;

/** A film already on its way still opens, as one picked from a card would, but from its beginning. */
function forget(matches: ((id: string) => boolean) | null) {
  undoForgets(matches);
  if (place && (!matches || matches(place.id))) place.drop();
}

export function undo() {
  step('undo');
}

export function redo() {
  step('redo');
}

function step(dir: UndoDir) {
  if (bringing && !bringing.stale) return;
  // A held knob is a gesture not finished yet. A scrub has no end but a pause, so it ends here.
  if (seek.dragging) return;
  // Between two films of a cast's queue there is no one place to go back from.
  if (cast.remote && cast.following > 0) return;
  endScrub();
  const here = whereNow();
  const entry = undoStack.find(dir, here?.id ?? null);
  if (!entry) {
    showOsd(t(dir === 'undo' ? 'osd.undo_none' : 'osd.redo_none'));
    return;
  }
  if (entry.kind === 'film') {
    void bringBack(dir, entry);
    return;
  }
  const target = dir === 'undo' ? entry.from : entry.to;
  if (!here || !returnTo(target)) return;
  undoStack.move(dir, entry, here.pos);
  const time = formatTime(target);
  showOsd(t(dir === 'undo' ? 'osd.undo_seek' : 'osd.redo_seek', { time }), { progress: target / playback.duration });
}

async function bringBack(dir: UndoDir, entry: FilmEntry<Film>) {
  const film = dir === 'undo' ? entry.from : entry.to;
  const from = player.filePath;
  const failures = filmFailures();
  const run = beginOpen();
  bringing = run;
  // The entry moves when the film is handed to mpv (`noteFilmOpened`): until then the one playing
  // plays on, and a newer open leaves everything as it was.
  restoresFilm(run, dir, entry);
  if (film.announcement) markAnnouncementSource(film.path, run);
  let pos = film.pos;
  const letGo = pos === null ? null : setPendingResume(pos, film.paused, { id: film.id, dur: film.dur, run });
  const mine = { id: film.id, drop: () => (letGo?.(), (pos = null)) };
  place = mine;
  const isIt = (path: string) => sourceId(path) === film.id;
  try {
    const result = await reopenSource(film, run);
    if (result !== 'opened') {
      letGo?.();
      // Said already. Out of the way, so that the next press reaches what came before it.
      if (result === 'failed') undoStack.remove(entry);
      return;
    }
    // The loader starts playback once the whole queue is handed over, and a local film is up and
    // paused by `applyResume` before that.
    if (film.paused && !run.stale && player.filePath && isIt(player.filePath)) void setProperty('pause', true);
    const until = Date.now() + UP_WAIT_MS;
    while (!run.stale && filmFailures() === failures && Date.now() < until && whereNow()?.id !== film.id) await new Promise((r) => setTimeout(r, UP_POLL_MS));
  } finally {
    if (bringing === run) bringing = null;
    if (place === mine) place = null;
  }
  // A film mpv gave up on has been said. The one it replaced is a redo away, where it was left.
  if (run.stale || filmFailures() !== failures) return;
  void sayOnceShown(from, isIt, () =>
    showOsd(t(dir === 'undo' ? 'osd.undo_film' : 'osd.redo_film', { title: film.title }), pos === null ? {} : { sub: formatTime(pos) }),
  );
}
