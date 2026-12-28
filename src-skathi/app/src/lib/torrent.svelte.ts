/**
 * Torrent streaming, player side: the name the rest of the player imports `torrent/` by. The host turns a magnet
 * into a list of files on our own loopback server, an ordinary network stream to mpv. What is ours: the reason for
 * a stall, which mpv does not know, and which file is playing. The polling stops with the torrent.
 */

// The order of these lines is the order the parts evaluate in. Inside `torrent/` it is free; what is not is the
// rest of `$lib`: the first part to reach it (`remembered`) imports `format` and then `history.svelte`.

export {
  type PortStatus,
  type TorrentFile,
  type TorrentInfo,
  type TorrentStatus,
  positionBuffered,
  spanBuffered,
  torrent,
} from './torrent/state.svelte';
export {
  type CatalogOrigin,
  type RememberedTorrent,
  expectFeed,
  forgetRememberedTorrent,
  markWatched,
  rememberTorrent,
  rememberedTorrent,
  rememberedTorrents,
  resolveTorrentFile,
  setTorrentFeed,
  torrentFileName,
  watchedFiles,
} from './torrent/remembered';
export {
  type Encryption,
  type NetIface,
  type NetView,
  type Route,
  answerVpnAsk,
  loadTorrentPrefs,
  net,
  refreshNet,
  refreshPortStatus,
  sameRoute,
  setEncryption,
  setPortForward,
  setProxy,
  setRoute,
  setSeeding,
  setVpnAsk,
  torrentPrefs,
} from './torrent/prefs.svelte';
export { attachTorrentSubtitles, torrentSubtitles, torrentVideos } from './torrent/files';
export { addTorrent, callOffLookup, forgetResolve, releaseTorrent, resolveOvertaken, torrentFailureText } from './torrent/session';
export { trackTorrentPlayback } from './torrent/poll.svelte';
export {
  type TorrentOnDisk,
  type TorrentRow,
  DELETE_STUCK,
  forgetTorrent,
  listTorrents,
  torrentIsPlaying,
  torrentPositions,
  torrentResume,
  withDeadline,
} from './torrent/disk';
export { findSupersededTorrent, looksLikeSameRelease, updateTorrent } from './torrent/replace';
export { readFeed, resolveFeedItem } from './torrent/feeds';
export { type ProbeResult, ProbeError, probeTorrentTracks, probes } from './torrent/probe.svelte';
export { type ProbedTrack, pictureParts, trackParts } from './torrent/tracks';
