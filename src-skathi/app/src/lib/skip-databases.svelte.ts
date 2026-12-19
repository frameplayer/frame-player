/**
 * Openings, recaps and credits from two open databases, IntroDB and AniSkip (ROADMAP 47): for a file
 * the player's own search has nothing on. An episode with no neighbour to compare with, an ending heard
 * once in a season, a recap, which no search here looks for.
 *
 * **The databases are not told what is watched.** The databases are downloaded whole by the host and searched on
 * this machine (`src/skip_times.rs`): the request is the same for everybody. They are checked at launch
 * (with the cover lookup on) and when a file they can be used for opens, at most every four hours, which
 * the host counts; a check does not begin on a metered connection.
 *
 * **Which title a file is comes from the cover lookup** (`covers/`), under its switch and its privacy
 * rules: a private file and a link have none, and are not looked up here either. A plugin's film is the
 * title its plugin says it is (`Film.ids`), and no name of it is guessed from. The one thing asked besides is the title's IMDb id, of the same metadata service by the id it gave
 * (`imdbOf`), once per title.
 */

import { untrack } from 'svelte';

import { costlyConnection } from '$host/network';
import { skipTimesFind, skipTimesRefresh } from '$host/catalog';
import { coversOn } from './catalog.svelte';
import { imdbOf, titleOfFile } from './covers/covers.svelte';
import { latest } from './latest';
import { playback } from './playback.svelte';
import { player, soundOnly } from './player.svelte';
import { playlist } from './playlist.svelte';
import { pluginSourceOf } from './plugins/sources';
import { askedOf, askedOfIds } from './skip-asked';
import { setListed, type ListedMarks } from './skip-listed.svelte';
import { skipLog } from './skip-log';

/// After the launch's own work; a file opened before then asks sooner.
const LAUNCH_DELAY_MS = 20_000;

/// Counts the times a copy of a database here changed, whoever asked: the file playing is looked up again.
const copies = $state({ version: 0 });

async function refresh(): Promise<void> {
  if (!playlist.skipDatabases || costlyConnection()) return;
  if (await skipTimesRefresh().catch(() => false)) copies.version += 1;
}

const lookups = latest();

type Asked = Parameters<typeof skipTimesFind>[0];

/** What the host is asked about the file playing, or null when nothing says which title it is. */
function askedNow(): { path: string; asked: Asked; imdbKnown: boolean } | null {
  const path = player.filePath;
  if (!playlist.skipDatabases || !path || !player.hasFile || player.duration <= 0 || soundOnly(player)) return null;
  // The length settles in the first moments of some files: to the tenth, or every one would be a lookup.
  const duration = Math.round(player.duration * 10) / 10;
  const source = pluginSourceOf(path);
  if (source) {
    const asked = source.ids ? askedOfIds(source.ids) : null;
    return asked && { path, asked: { ...asked, duration }, imdbKnown: true };
  }
  const title = titleOfFile(path, duration);
  const at = title && askedOf(title);
  return at ? { path, asked: { kind: title.kind, tmdb: title.id, imdb: title.imdb ?? null, ...at, duration }, imdbKnown: title.imdb !== undefined } : null;
}

async function lookUp(path: string, asked: Asked, imdbKnown: boolean) {
  const run = lookups.begin();
  let imdb = asked.imdb ?? null;
  let said = '';
  const find = async () => {
    const marks: ListedMarks | null = await skipTimesFind({ ...asked, imdb }).catch(() => null);
    if (run.stale) return;
    setListed(path, marks, playback.position);
    const found = (['intro', 'recap', 'credits'] as const).flatMap((s) => (marks?.[s] ? [`${s} ${marks[s].start.toFixed(1)}-${marks[s].end.toFixed(1)}`] : []));
    const line = found.length ? `marked by other viewers: ${found.join(', ')}` : 'other viewers marked nothing for this file';
    if (line !== said) skipLog((said = line));
  };
  // At once with what is known: an anime's marks need no IMDb id, and asking for one is a request.
  await find();
  if (!run.stale && !imdbKnown) {
    imdb = await imdbOf(path, asked.duration);
    if (imdb && !run.stale) await find();
  }
  // The copies may be hours old, or not there yet. A change starts another lookup (`copies`).
  if (!run.stale) await refresh();
}

/** Started from the page, as `initSkipDetect` is. */
export function initSkipDatabases() {
  $effect(() => {
    if (!playlist.skipDatabases || !coversOn()) return;
    const timer = setTimeout(() => void refresh(), LAUNCH_DELAY_MS);
    return () => clearTimeout(timer);
  });
  const file = $derived.by(askedNow);
  // The title is read again whenever the covers' store is written: the same answer is not looked up twice, and
  // the IMDb id that the lookup itself had stored is no new question.
  const key = $derived(file && JSON.stringify([copies.version, file.path, { ...file.asked, imdb: null }]));
  $effect(() => {
    if (!key) {
      lookups.begin();
      setListed('', null);
      return;
    }
    const now = untrack(() => file);
    if (now) void lookUp(now.path, now.asked, now.imdbKnown);
  });
}
