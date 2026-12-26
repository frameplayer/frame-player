/**
 * What a player can open, as its `hello` tells the room (`Member.caps`). The relay stores the words
 * unread. A member whose list lacks a word cannot open that kind of source; one with no list ran a
 * player that did not say, and is never warned about.
 *
 * - `torrent`: a magnet.
 * - `url`: a web page's video, through yt-dlp.
 * - `file`: one's own copy of a local file. Said for version 1's sake.
 * - `share`: a file sent by another member (`share.svelte.ts`), asked about by the sender's
 *   panel.
 *
 * The wire adds `resume`, the one word the relay reads.
 */
import { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from '../media-extensions';
import type { ContentRef } from './protocol';

export type ClientCap = 'torrent' | 'url' | 'file' | 'share';

/**
 * What this build can open right now. yt-dlp is not part of the player, so `url` is listed only
 * when one was found.
 */
export function clientCaps(ytdlp: boolean, shares = false): ClientCap[] {
  return ['torrent', ...(ytdlp ? (['url'] as const) : []), 'file', ...(shares ? (['share'] as const) : [])];
}

/// A link straight to a media file or a stream's playlist: mpv opens it with no yt-dlp. The media
/// files are the player's own lists, so nothing it opens is refused here.
const DIRECT = new Set([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, 'm3u8', 'mpd']);

/** The word a member needs to open this, or null when everybody can. */
export function capFor(ref: ContentRef | null): ClientCap | null {
  if (!ref) return null;
  if (ref.kind === 'torrent') return 'torrent';
  if (ref.kind === 'url') return isDirect(ref.url) ? null : 'url';
  return null;
}

/// Streaming protocols mpv speaks itself, with no page in between to read.
const NATIVE = /^(rtsps?|rtmp[es]?|rtmpt[es]?|srt|udp|rtp|mmsh?|mmst):$/i;

function isDirect(url: string): boolean {
  try {
    const u = new URL(url);
    if (NATIVE.test(u.protocol)) return true;
    const dot = u.pathname.lastIndexOf('.');
    return dot >= 0 && DIRECT.has(u.pathname.slice(dot + 1).toLowerCase());
  } catch {
    return false;
  }
}
