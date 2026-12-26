/**
 * What the audio and subtitle buttons say about the file before they are opened: one small tag in the button's
 * corner. The audio button exists only when there is a choice, so its tag says *which* track plays. The subtitle
 * button is always there, so its tag has three states: nothing, how many there are while they are off, the language
 * once one is on.
 *
 * `on` is the accent, in the tag's fill: the glyph's own accent marks the menu as open.
 */
import { LANG_ALIASES } from './languages';
import type { Track } from './player.svelte';

export interface TrackBadge {
  text: string;
  on: boolean;
}

/// Tags that name no language. `und` is what a muxer writes when nobody told it anything.
const NO_LANGUAGE = new Set(['und', 'zxx', 'mis', 'mul', 'qaa']);

/// A track's language in capitals, as short as the tables know it: `rus` is `RU`, `pt-BR` is `PT`. Null for
/// anything that is not a language code.
export function langTag(lang: string | null): string | null {
  if (!lang) return null;
  const code = lang.trim().toLowerCase().split(/[-_]/)[0];
  if (NO_LANGUAGE.has(code)) return null;
  const short = LANG_ALIASES[code] ?? code;
  return /^[a-z]{2,3}$/.test(short) ? short.toUpperCase() : null;
}

/// What a track is called in a tag. Closed captions carry no language.
function trackTag(track: Track): string | null {
  if (track.codec === 'eia_608' || track.codec === 'eia_708') return 'CC';
  return langTag(track.lang);
}

/// The track being heard, when there is exactly one. `heard` is the mix's own list (tracks.svelte.ts): mpv then
/// calls every track selected.
export function playingAudio(tracks: Track[], heard: number[] | null): Track | undefined {
  if (heard) return heard.length === 1 ? tracks.find((t) => t.id === heard[0]) : undefined;
  return tracks.find((t) => t.selected);
}

export function audioBadge(tracks: Track[], heard: number[] | null): TrackBadge | null {
  if (heard && heard.length > 1) return { text: `×${heard.length}`, on: true };
  const playing = playingAudio(tracks, heard);
  const tag = playing && trackTag(playing);
  return tag ? { text: tag, on: false } : null;
}

/// A subtitle that is on but names no language falls back to its place in the list, in the accent, which keeps it
/// apart from the count of an "off" tag. A second subtitle joins the first with a plus, `RU+EN`.
///
/// A plugin's film may have its subtitles in other streams too (`plugins/subtitle-menu.ts`): those count among what
/// there is, and the one that plays is tagged as a track is.
export function subBadge(tracks: Track[], streams: { total: number; on: { lang?: string; place: number } | null } = { total: tracks.length, on: null }): TrackBadge | null {
  const { total, on } = streams;
  if (!total) return null;
  const tag = (track: Track) => trackTag(track) ?? String(tracks.indexOf(track) + 1);
  const first = tracks.find((t) => t.selected);
  const second = tracks.find((t) => t.secondary);
  const shown = [on ? (langTag(on.lang ?? null) ?? String(on.place)) : first && tag(first), second && tag(second)].filter(Boolean);
  if (!shown.length) return { text: String(total), on: false };
  return { text: shown.join('+'), on: true };
}
