/**
 * Openings, recaps and credits from two open databases, IntroDB and AniSkip (ROADMAP 47): for a file
 * the player's own search has nothing on. An episode with no neighbour to compare with, an ending heard
 * once in a season, a recap, which no search here looks for.
 *
 * **Nobody is told what is watched.** The databases are downloaded whole by the host and searched on
 * this machine (`src/skip_times.rs`): the request is the same for everybody. They are checked at launch
 * and when a file opens, at most every four hours, which the host counts; never on a metered connection,
 * and not while they could not be used (no cover lookup, so no way to tell which title a file is).
 *
 * **Which title a file is comes from the cover lookup** (`covers/`), under its switch and its privacy
 * rules: a private file, a link and a plugin's film have none, and are not looked up here either. The
 * one thing asked besides is the title's IMDb id, of the same metadata service by the id it gave
 * (`imdbOf`), once per title.
 */

import { untrack } from 'svelte';

import { costlyConnection } from '$host/network';
import { skipTimesFind, skipTimesRefresh } from '$host/catalog';
import { coversOn } from './catalog.svelte';
import { imdbOf, titleOfFile, type FileTitle } from './covers/covers.svelte';
import { latest } from './latest';
import { player, soundOnly } from './player.svelte';
import { playlist } from './playlist.svelte';
import { pluginSourceOf } from './plugins/sources';
import { askedOf } from './skip-asked';
import { setListed, type ListedMarks } from './skip-listed.svelte';
import { skipLog } from './skip-log';

/// After the launch's own work; a file opened before then asks sooner.
const LAUNCH_DELAY_MS = 20_000;

function wanted(): boolean {
  return playlist.skipDatabases && coversOn();
}

async function refresh(): Promise<boolean> {
  if (!wanted() || costlyConnection()) return false;
  return skipTimesRefresh().catch(() => false);
}

const lookups = latest();

async function lookUp(path: string, title: FileTitle, duration: number) {
  const run = lookups.begin();
  const at = askedOf(title);
  if (!at) return setListed(path, null);
  let imdb = title.imdb;
  let said = '';
  const find = async () => {
    const marks: ListedMarks | null = await skipTimesFind({ kind: title.kind, tmdb: title.id, imdb: imdb ?? null, ...at, duration }).catch(() => null);
    if (run.stale) return;
    setListed(path, marks);
    const found = (['intro', 'recap', 'credits'] as const).flatMap((s) => (marks?.[s] ? [`${s} ${marks[s].start.toFixed(1)}-${marks[s].end.toFixed(1)}`] : []));
    const line = found.length ? `marked by other viewers: ${found.join(', ')}` : 'other viewers marked nothing for this file';
    if (line !== said) skipLog((said = line));
  };
  // At once with what is known: an anime's marks need no IMDb id, and asking for one is a request.
  await find();
  if (!run.stale && imdb === undefined) {
    imdb = await imdbOf(path, duration);
    if (imdb && !run.stale) await find();
  }
  // The copies may be hours old, or not there yet: looked up again once they changed.
  if (!run.stale && (await refresh()) && !run.stale) await find();
}

/** Started from the page, as `initSkipDetect` is. */
export function initSkipDatabases() {
  $effect(() => {
    if (!wanted()) return;
    const timer = setTimeout(() => void refresh(), LAUNCH_DELAY_MS);
    return () => clearTimeout(timer);
  });
  const file = $derived.by(() => {
    const path = player.filePath;
    if (!wanted() || !path || !player.hasFile || player.duration <= 0 || soundOnly(player) || pluginSourceOf(path)) return null;
    // The length settles in the first moments of some files: to the tenth, or every one would be a lookup.
    const duration = Math.round(player.duration * 10) / 10;
    const title = titleOfFile(path, duration);
    return title && { path, title, duration };
  });
  // The title is read again whenever the covers' store is written: the same answer is not looked up twice.
  const key = $derived(file && JSON.stringify([file.path, file.duration, file.title.kind, file.title.id, askedOf(file.title)]));
  $effect(() => {
    if (!key) {
      lookups.begin();
      setListed('', null);
      return;
    }
    const asked = untrack(() => file);
    if (asked) void lookUp(asked.path, asked.title, asked.duration);
  });
}
