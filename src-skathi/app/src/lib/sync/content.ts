/**
 * What the room is watching, and whether this machine can watch the same thing. The kinds are
 * described at `ContentRef` (`protocol.ts`).
 *
 * A plugin's film publishes `hidden`, with its title once the viewer agreed to that for the plugin.
 * Its address never travels: it is often a server of the viewer's own, with a key in it. Where the
 * plugin marked the film shareable its key does, and each member's own copy of the plugin opens it.
 *
 * **The only place a `ContentRef` is built**, so that the privacy check has one entry point.
 */

import { releaseHash } from '$host/files';

import { isDemoSource } from '../demo.svelte';
import { displayName } from '../format';
import { isPrivatePath } from '../history.svelte';
import { roomAnswer } from '../plugins/room-share.svelte';
import { isPluginSource, parsePluginRef, pluginRef, pluginSourceOf, refOf } from '../plugins/sources';
import { isNetworkSource } from '../player.svelte';
import { magnetFor, parseTorrentUrl, shareableMagnet, sourceId } from '../source';
import { rememberedTorrent, type TorrentInfo } from '../torrent.svelte';
import type { ContentRef } from './protocol';
import { isShareSource, sharedFilm } from './share-source';
import { roomFilmOf } from './room-film';

/**
 * How far two durations may differ and still be the same film: above what containers and re-muxes
 * disagree by, below what another cut differs by.
 */
export const DURATION_TOLERANCE = 2;

/** What a local file has to offer when checking it against the room's. */
export interface LocalFile {
  src: string;
  duration: number;
  size?: number;
  hash?: string;
}

/**
 * Whether two references name the same thing to watch. Identity, not equality: a late title, a
 * duration that firmed up or a rebuilt magnet would otherwise restart playback for everybody.
 */
export function sameContent(a: ContentRef | null, b: ContentRef | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'torrent':
      return (
        a.infoHash.toLowerCase() === (b as typeof a).infoHash.toLowerCase() &&
        a.index === (b as typeof a).index
      );
    case 'url':
      // Through `sourceId`: `youtu.be/ID?si=…` and `youtube.com/watch?v=ID` are one film.
      return sourceId(a.url) === sourceId((b as typeof a).url);
    case 'file': {
      const other = b as typeof a;
      // Without a hash on both ends nothing can be said; `compareLocal` goes further.
      if (a.hash && other.hash) return a.hash === other.hash;
      return false;
    }
    case 'hidden': {
      // Two hidden files are indistinguishable by construction; as one, a restatement does not
      // restart them.
      const one = roomFilmOf(a);
      const two = roomFilmOf(b);
      if (!one || !two) return one === two;
      // A shown one is told apart as far as it says what it is.
      if (one.open && two.open) return pluginRef(one.open) === pluginRef(two.open);
      return one.title === two.title && (!one.duration || !two.duration || Math.abs(one.duration - two.duration) <= DURATION_TOLERANCE);
    }
  }
}

/**
 * Whether one reference is the other said again, field for field. The room states its content with
 * every pause and seek, and a local file without a hash is not `sameContent` with itself.
 */
export function restated(a: ContentRef | null, b: ContentRef | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind !== 'file') return sameContent(a, b);
  const o = b as typeof a;
  return a.title === o.title && a.duration === o.duration && a.size === o.size && a.hash === o.hash;
}

/** How well the file this viewer has open matches what the room is watching. */
export type MatchVerdict =
  /// The same release, by hash. A shared timeline means exactly what it says.
  | 'exact'
  /// The same film, near enough: the durations agree but the hashes do not.
  | 'rip'
  /// Durations disagree: a different cut, or a different film.
  | 'mismatch'
  /// Nothing open, or nothing to compare with.
  | 'unknown';

/**
 * Judge the open file against the room's. Only ever advisory: a viewer may mean to open another
 * cut.
 */
export function compareLocal(ref: ContentRef | null, local: LocalFile | null): MatchVerdict {
  if (!ref || !local) return 'unknown';
  if (ref.kind === 'hidden') {
    const film = roomFilmOf(ref);
    if (!film) return 'unknown';
    // The same film of the same plugin, each opened through their own copy of it.
    const here = film.open ? parsePluginRef(refOf(local.src) ?? '') : null;
    if (film.open && here && here.plugin === film.open.plugin && here.source === film.open.source) {
      // Another key of the same source is another film, however alike their lengths: episodes mostly are.
      return here.key === film.open.key ? 'exact' : 'mismatch';
    }
    return durationVerdict(film, local);
  }
  if (ref.kind === 'torrent' || ref.kind === 'url') {
    // These identify the file itself, so being on it is the whole check.
    const here = contentIdOf(ref);
    return here && here === sourceId(local.src) ? 'exact' : 'mismatch';
  }
  // Sent by somebody in the room: the very file, or another film of theirs, whatever its length.
  const sent = sharedFilm(local.src);
  if (sent) return sameContent(sent, ref) || restated(sent, ref) ? 'exact' : 'mismatch';
  if (local.hash && ref.hash) return local.hash === ref.hash ? 'exact' : durationVerdict(ref, local);
  return durationVerdict(ref, local);
}

function durationVerdict(ref: { duration: number }, local: LocalFile): MatchVerdict {
  if (!ref.duration || !local.duration) return 'unknown';
  return Math.abs(ref.duration - local.duration) <= DURATION_TOLERANCE ? 'rip' : 'mismatch';
}

/** What opening a local file says to a room. */
export type LocalOpen =
  /// The viewer's own copy of what the room is watching. Says nothing to the room.
  | 'copy'
  /// Another film. Published, if this viewer may drive.
  | 'change';

/**
 * Whether a local file just opened is this viewer's copy of the room's film, or a new film for it:
 * every guest of a local file opens a copy of their own, which for one who may drive is the same
 * gesture as changing the film.
 *
 * `waiting`: the room's film is a local or hidden file that somebody else opened. `had`: the
 * closest this viewer's files have come to it so far. The first file opened is always an answer, a
 * mistaken one included: the panel says so. After a copy, a file that cannot be one is a change:
 * another length, or, once the very release was open here, any other file.
 */
export function localOpen(
  room: ContentRef | null,
  opened: ContentRef | null,
  duration: number,
  s: { waiting: boolean; had: MatchVerdict },
): LocalOpen {
  if (!s.waiting || !room || !opened) return 'change';
  if (room.kind !== 'file' && room.kind !== 'hidden') return 'change';
  if (opened.kind !== 'file' && opened.kind !== 'hidden') return 'change';
  if (s.had === 'exact') return 'change';
  if (s.had === 'rip') {
    const known = room.kind === 'file' ? room : roomFilmOf(room);
    return known && durationVerdict(known, { src: '', duration }) === 'mismatch' ? 'change' : 'copy';
  }
  return 'copy';
}

/**
 * The stable id of what a reference names, in the watch history's vocabulary (`sourceId`). Empty
 * for a local file and a hidden one, which cannot be addressed from another machine.
 */
export function contentIdOf(ref: ContentRef): string {
  switch (ref.kind) {
    case 'torrent':
      return `torrent:${ref.infoHash.toLowerCase()}/${ref.index}`;
    case 'url':
      return sourceId(ref.url);
    default:
      return '';
  }
}

/** What to show for a reference. Empty for a hidden one nothing is said of, which the UI names itself. */
export function contentTitle(ref: ContentRef | null): string {
  if (!ref) return '';
  if (ref.kind === 'hidden') return roomFilmOf(ref)?.title ?? '';
  return ref.title;
}

/**
 * Whether a room's link is one this player opens for it: an address on the network. mpv also takes
 * addresses that run a filter graph or read this machine's files (`av://`, `file://`, a bare path),
 * and a link here is whatever another member's player sent.
 */
export function isStreamAddress(url: string): boolean {
  return isNetworkSource(url) && !/^\s*magnet:/i.test(url);
}

// ---- building one -----------------------------------------------------------

/**
 * Describe what this player has open, for the room. Null means no file, `hidden` a file the room is
 * not told about.
 */
export async function contentOf(
  src: string | null,
  info: { title: string | null; duration: number; torrent: TorrentInfo | null },
): Promise<ContentRef | null> {
  // The set-up's backdrop is something mpv plays, and nothing anybody watches.
  if (!src || isDemoSource(src)) return null;

  // Asked first: what is private is so however it is reached.
  if (isPluginSource(src)) {
    const film = parsePluginRef(refOf(src) ?? '');
    // Not without the viewer's yes for this plugin.
    if (!film || roomAnswer(film.plugin) !== true) return { kind: 'hidden' };
    const source = pluginSourceOf(src);
    return {
      kind: 'hidden',
      film: {
        title: source?.title || info.title || '',
        duration: info.duration,
        by: source?.by ?? '',
        ...(source?.shareable ? { open: film } : {}),
      },
    };
  }

  // A film this room sent is named as the room named it. Its address is this machine's and nobody else's.
  if (isShareSource(src)) return sharedFilm(src) ?? { kind: 'hidden' };

  const torrent = parseTorrentUrl(src);
  if (torrent) {
    // The identity is the info hash; the magnet, remembered or built from the hash, is only the way
    // back to it.
    const known = rememberedTorrent(torrent.infoHash);
    const live = info.torrent?.info_hash === torrent.infoHash ? info.torrent : null;
    const file = info.torrent?.files.find((f) => f.index === torrent.index);
    const name = info.torrent?.name ?? known?.name ?? null;
    return {
      kind: 'torrent',
      // **The trackers matter here**: whoever opens this magnet has no cached metadata, and a bare
      // hash is DHT alone, which a network that filters UDP never answers. **But not a tracker that
      // carries somebody's key**: the others would announce as the member who pasted it
      // (`shareableMagnet`).
      magnet: shareableMagnet(known?.magnet ?? magnetFor(torrent.infoHash, name, live?.trackers)),
      infoHash: torrent.infoHash.toLowerCase(),
      index: torrent.index,
      file: file?.path ?? '',
      title: info.title || displayName(file?.path ?? src),
      duration: info.duration,
    };
  }

  if (isNetworkSource(src)) {
    return { kind: 'url', url: src, title: info.title || displayName(src), duration: info.duration };
  }

  // A local file. The privacy check comes first, so an excluded folder is not even hashed.
  if (isPrivatePath(src)) return { kind: 'hidden' };

  const id = await releaseId(src);
  return {
    kind: 'file',
    title: info.title || displayName(src),
    duration: info.duration,
    size: id?.size ?? 0,
    hash: id?.hash ?? '',
  };
}

/**
 * The release hash of a local file, or null: a file under 128 KiB has none, and one on a
 * disconnected drive cannot be read. It costs only the precision of the others' answer.
 */
async function releaseId(path: string): Promise<{ hash: string; size: number } | null> {
  try {
    return await releaseHash({ path });
  } catch {
    return null;
  }
}
