/**
 * The extensions the player counts as video and as audio: a leaf, so `sync/caps.ts` can use it
 * without importing the host.
 */

/// One list of each for a folder queue, a torrent's files, a drop and the open dialog: what FFmpeg
/// demuxes, not every extension mpv will try.
export const VIDEO_EXTENSIONS = [
  'mp4', 'm4v', 'mkv', 'mk3d', 'webm', 'avi', 'divx', 'mov', 'wmv', 'asf', 'flv', 'f4v',
  'ts', 'm2ts', 'mts', 'm2t', 'mpg', 'mpeg', 'm2v', 'vob', 'evo', 'ogv', 'ogm', '3gp', '3g2',
  'rm', 'rmvb', 'mxf', 'dv', 'wtv', 'y4m',
];
export const AUDIO_EXTENSIONS = [
  'mp3', 'm4a', 'm4b', 'aac', 'flac', 'wav', 'w64', 'ogg', 'oga', 'opus', 'wma', 'aif', 'aiff',
  'mka', 'ac3', 'eac3', 'dts', 'wv', 'ape', 'mp2', 'mpc', 'tta', 'tak', 'amr', 'au', 'caf',
  'dsf', 'dff', 'ra', 'weba',
];
