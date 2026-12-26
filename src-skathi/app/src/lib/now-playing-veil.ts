/**
 * Whether Now Playing may name what plays: the pure half of the veil in
 * `now-playing.svelte.ts`. Over AirPlay the system can show it on the receiver,
 * and a private file's title never goes to a television. Local playback is not
 * veiled.
 *
 * `casting` holds until the session's transport has been let go: an AirPlay
 * route still attached can show what Now Playing says.
 *
 * `paths` is mpv's path and every one the session knows the file by on disk
 * (`castPrivacy`): a torrent's first is a loopback URL, and only the others say
 * where the data lies.
 *
 * `unknown`, private until proven otherwise: the session is moving to another
 * queue entry (mpv names the next file, the session's paths still the previous
 * one), or a torrent's folder could not be learned.
 */
export function nowPlayingVeiled(
  casting: boolean,
  paths: readonly (string | null | undefined)[],
  isPrivate: (path: string) => boolean,
  unknown = false,
): boolean {
  return casting && (unknown || paths.some((p) => !!p && isPrivate(p)));
}
