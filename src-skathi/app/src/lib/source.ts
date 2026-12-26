/**
 * What a source *is*, as opposed to how the player currently reaches it: the key everything remembered
 * about a video is filed under. One YouTube video arrives as two different links, and a torrent stream is
 * served from a loopback port that **changes every run**. A local path is its own identity.
 */

import { isBareMagnet, isMagnet } from './magnet';
import { isShareSource } from './sync/share-source';
import { isPluginRef, refOf } from './plugins/sources';
import { isInfoHash, parseQueuedRef } from './queue-ref';
import { isNetworkSource } from './player.svelte';

export { isBareMagnet, isMagnet };

/**
 * Query parameters that identify the *visit* rather than the video. Only unambiguous tracking: `t`/`start`
 * and `list` stay, since dropping them would be a guess about what the viewer meant.
 */
const TRACKING_PARAMS = new Set([
  'si',
  'pp',
  'feature',
  'ab_channel',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'igshid',
]);

/**
 * A file on this machine's disk, addressed by an absolute path: something the player may act on. Narrower than
 * `!isNetworkSource`: every scheme mpv understands counts against it (`edl://`, `dvd://`, `memory://`).
 * `C:\…` is no scheme, which is why one is two letters or more.
 */
export function isLocalFile(path: string | null): boolean {
  if (!path || isNetworkSource(path)) return false;
  if (/^[a-z][a-z0-9+.-]+:/i.test(path)) return false;
  return path.startsWith('/') || /^[a-z]:[\\/]/i.test(path) || path.startsWith('\\\\');
}

/** Something to hand the torrent client rather than mpv: a magnet, or a link to a `.torrent` file. */
export function isTorrentLink(src: string): boolean {
  const s = src.trim();
  return isMagnet(s) || /\.torrent(?:[?#]|$)/i.test(s);
}

/**
 * How to find this torrent again: a `.torrent` file or page can go away, the info hash cannot, and the metadata
 * is cached beside the data (torrent/dirs.rs).
 *
 * **Trackers are for the magnet that leaves this machine** (`contentOf`): a guest with none has only the DHT,
 * which a network that filters UDP does not let through. Callers that store a magnet pass none, so the recents
 * list does not grow a second row for the same torrent.
 */
export function magnetFor(
  infoHash: string,
  name?: string | null,
  trackers?: readonly string[],
): string {
  const dn = name ? `&dn=${encodeURIComponent(name)}` : '';
  const tr = (trackers ?? []).map((t) => `&tr=${encodeURIComponent(t)}`).join('');
  return `magnet:?xt=urn:btih:${infoHash}${dn}${tr}`;
}

/**
 * Whether a tracker address carries somebody's own key: a private tracker puts each member's passkey in the
 * path (`/<key>/announce`) or in the query (`?passkey=`). That URL is an account, and must never travel to
 * anybody else's machine.
 *
 * Eager on purpose: a public tracker taken for a private one costs a guest one tracker out of several, the
 * other mistake gives somebody's account away.
 */
export function isPersonalTracker(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    // Nothing is known about what it carries, so it stays home.
    return true;
  }
  if (u.username || u.password) return true;
  for (const key of u.searchParams.keys()) {
    if (/^(pass_?key|pk|uk|auth(_?key)?|token|key|secret|uid|user(_?id)?|torrent_pass|api_?key|sid|session|jwt|sign(ature)?|hash)$/i.test(key)) {
      return true;
    }
  }
  // A long run of letters and digits as a path segment is a key: sixteen with a digit in it, or twenty-four of
  // anything. No public tracker's name runs that long.
  return u.pathname
    .split('/')
    .some((seg) => /^[A-Za-z0-9_-]{24,}$/.test(seg) || (/^[A-Za-z0-9_-]{16,}$/.test(seg) && /\d/.test(seg)));
}

/**
 * A magnet as it may be handed to somebody else: the info hash, the name and the trackers that are nobody's in
 * particular (`isPersonalTracker`). Everything else is dropped: `xs`, `as` and `ws` are URLs too, and may carry
 * the same key.
 */
export function shareableMagnet(magnet: string): string {
  const query = magnet.trim().replace(/^magnet:\?/i, '');
  const kept: string[] = [];
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const key = pair.slice(0, eq).toLowerCase();
    const raw = pair.slice(eq + 1);
    if (key === 'xt' || key === 'dn') {
      kept.push(pair);
    } else if (key === 'tr' || /^tr\.\d+$/.test(key)) {
      let url: string;
      try {
        url = decodeURIComponent(raw.replace(/\+/g, ' '));
      } catch {
        continue;
      }
      if (!isPersonalTracker(url)) kept.push(`tr=${encodeURIComponent(url)}`);
    }
  }
  return `magnet:?${kept.join('&')}`;
}

/**
 * Whether a SOCKS5 address can possibly work: a shape check, for the settings field. librqbit takes this one
 * scheme, not `http://…` or `socks5h://…`. Empty is valid and means no proxy.
 */
export function proxyLooksValid(url: string): boolean {
  const v = url.trim();
  if (!v) return true;
  // The port is required: librqbit has no default (`missing port`).
  const m = /^socks5:\/\/(?:[^@/]*@)?([^@/:]+):(\d{1,5})$/.exec(v);
  return !!m && Number(m[2]) > 0 && Number(m[2]) <= 65535;
}

/**
 * A torrent stream served by our own local server, taken apart: `http://127.0.0.1:<port>/t/<infohash>/<index>/<name>`
 * (`stream_url`, torrent/http.rs). The host check is narrow: every local development server lives on 127.0.0.1.
 */
export function parseTorrentUrl(src: string): { infoHash: string; index: number } | null {
  const match = /^https?:\/\/127\.0\.0\.1:\d+\/t\/([0-9a-f]{40})\/(\d+)(?:\/|$)/i.exec(src.trim());
  if (!match) return null;
  return { infoHash: match[1].toLowerCase(), index: Number(match[2]) };
}

/**
 * How much of what has already played mpv keeps in memory for seeking back (`demuxer-max-back-bytes`), by where
 * the bytes come from. Only a stream that really comes from elsewhere is worth it: a torrent's bytes, and those
 * of a film a room member is sending (`sync/share-source.ts`), are on disk, and 512 MiB for them cost ~580 MB.
 *
 * Applied on every `path` change: mpv takes a new value **live**.
 */
export function backBufferFor(path: string | null): string {
  return isNetworkSource(path) && !parseTorrentUrl(path ?? '') && !isShareSource(path) ? '512MiB' : '50MiB';
}

/** `torrent:<infohash>/<index>` — see `parseTorrentUrl`. */
export function torrentId(infoHash: string, index: number): string {
  return `torrent:${infoHash.toLowerCase()}/${index}`;
}

/**
 * The scope every episode of one torrent shares. It is both the folder key a season's dub is filed under
 * (`folderScopeKey`) and the prefix `purgeTorrentHistory` matches an episode id against: spelled apart, a
 * purge would silently miss one store.
 */
export function torrentFolderKey(infoHash: string): string {
  return `torrent:${infoHash.toLowerCase()}/`;
}

/**
 * A stable key for a source. Local paths pass through. A URL is canonicalized: the scheme and host are
 * lower-cased (the path is case-sensitive), the fragment and the tracking parameters go, the rest is sorted.
 */
export function sourceId(src: string): string {
  // A plugin's film is the plugin's key for it, whatever address it plays from (plugins/sources.ts).
  const own = refOf(src);
  if (own) return own;
  if (isPluginRef(src)) return src;
  // A torrent's file waiting in the queue is the film it will play (queue-ref.ts).
  const queued = parseQueuedRef(src);
  if (queued) return queued.file !== null && isInfoHash(queued.key) ? torrentId(queued.key, queued.file) : src;
  const torrent = parseTorrentUrl(src);
  if (torrent) return torrentId(torrent.infoHash, torrent.index);
  if (!isNetworkSource(src)) return src;
  try {
    const url = new URL(src.trim());
    url.hash = '';
    url.protocol = url.protocol.toLowerCase();
    url.hostname = url.hostname.toLowerCase();
    for (const name of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(name.toLowerCase())) url.searchParams.delete(name);
    }
    url.searchParams.sort();
    // A trailing "?" left by deleting the last parameter is noise in a key.
    return url.toString().replace(/\?$/, '');
  } catch {
    // Not parseable as a URL — better an imperfect key than none.
    return src.trim();
  }
}
