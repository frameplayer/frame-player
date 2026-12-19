/**
 * What the player asks after a skip, where the skip button stood: after a second opening skipped by hand in
 * a series, whether to always do it there.
 *
 * And what is kept for a series behind that offer (`seriesSkip`, history.svelte.ts): a season's folder, a
 * torrent or what a plugin says its films belong to, and the title in their names, since one folder may
 * hold several shows. It obeys the history's rules like the dub chosen for the same folder.
 */

import { foldersOf, foldName, parseName, type ParsedName } from './covers/parse';
import { onStoresDropped, rememberSeriesSkip, seriesSkip } from './history.svelte';
import { playlist } from './playlist.svelte';
import { groupOf, isPluginSource, pluginSourceOf } from './plugins/sources';
import { isFirstEpisode, offersAlways, type SeriesSkip } from './skip-rules';
import { parseTorrentUrl } from './source';
import { rememberedTorrent } from './torrent/remembered';

/// How long the notice stays: long enough to read it and to reach its button.
const NOTICE_MS = 8000;

export interface SkipNotice {
  /// `offer` proposes to always skip in this series; `always`, for a viewer who has just stopped one of a
  /// series it was chosen for, to no longer do it.
  says: 'offer' | 'always';
  kind: 'intro' | 'recap';
}

class Notice {
  on = $state.raw<SkipNotice | null>(null);
}

export const skipNotice = new Notice();

let timer: ReturnType<typeof setTimeout> | undefined;

export function raiseSkipNotice(notice: SkipNotice) {
  clearTimeout(timer);
  skipNotice.on = notice;
  timer = setTimeout(dropSkipNotice, NOTICE_MS);
}

export function dropSkipNotice() {
  clearTimeout(timer);
  skipNotice.on = null;
}

// ---- The file and its series -------------------------------------------------

interface Known {
  path: string;
  parsed: ParsedName | null;
  /// The title its series is kept under; null for a file that is no episode of one.
  series: string | null;
  kept: SeriesSkip;
  /// This file's opening has been counted.
  counted: boolean;
}

/// Read once per file: the countdown asks on every position report.
let known: Known | null = null;

function nameOf(path: string): ParsedName | null {
  const torrent = parseTorrentUrl(path);
  if (!torrent) return parseName(path, foldersOf(path));
  const name = rememberedTorrent(torrent.infoHash)?.name;
  return parseName(path, name ? [name] : []);
}

function fileOf(path: string): Known {
  if (known?.path === path) return known;
  const plugin = isPluginSource(path);
  const parsed = plugin ? null : nameOf(path);
  // What a plugin puts together is a series by its own word.
  const series = plugin ? (groupOf(path) ? '' : null) : parsed?.tv ? foldName(parsed.title) : null;
  return (known = { path, parsed, series, kept: (series !== null && seriesSkip(path, series)) || { n: 0 }, counted: false });
}

// What was counted for this series may have just been erased, and must not come back with the next skip.
onStoresDropped(() => forgetSkipFile());

/** Another file, or the same one opened again: what is kept for its series is read anew. */
export function forgetSkipFile() {
  known = null;
  dropSkipNotice();
}

export function firstEpisode(path: string): boolean {
  const told = pluginSourceOf(path)?.ids?.episode ?? null;
  return isFirstEpisode(fileOf(path).parsed, told, playlist.hasQueue && !playlist.hasPrevious);
}

export function alwaysSkips(path: string): boolean {
  return fileOf(path).kept.auto === true;
}

/** An opening skipped by hand where the setting leaves the button: counted once a file, and at the second one asked about. */
export function noteSkippedByHand(path: string, kind: 'intro' | 'recap') {
  const file = fileOf(path);
  if (file.series === null || file.counted || file.kept.auto) return;
  file.counted = true;
  file.kept = { n: file.kept.n + 1 };
  // Nothing may be kept about this file, so nothing can be promised about the next one.
  if (!rememberSeriesSkip(path, file.series, file.kept)) return;
  if (offersAlways(file.kept.n)) raiseSkipNotice({ says: 'offer', kind });
}

/** The notice's answer: always in this series, or no longer. */
export function setAlwaysSkips(path: string, on: boolean) {
  const file = fileOf(path);
  if (file.series === null) return;
  file.kept = { n: file.kept.n, ...(on ? { auto: true as const } : {}) };
  // Not kept, the choice would end with this file: the button stays to be pressed again.
  if (rememberSeriesSkip(path, file.series, file.kept)) dropSkipNotice();
}
