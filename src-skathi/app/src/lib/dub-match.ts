/**
 * Audio dropped onto a playing film: a dub to attach, or something to play. The extension cannot
 * say, so the length does: a dub runs as long as its picture, give or take a trimmed logo or
 * credits. A file named after the video is a dub whatever its length, as for mpv's
 * `audio-file-auto`.
 */

/// 5 % of the film, and never less than ten seconds, so a short clip's dub with some silence on the
/// end still counts.
export function dubTolerance(videoSec: number): number {
  return Math.max(videoSec * 0.05, 10);
}

function stem(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name).toLowerCase();
}

export function looksLikeDub(
  audioPath: string,
  audioSec: number | null,
  videoPath: string | null,
  videoSec: number,
): boolean {
  if (videoPath) {
    const video = stem(videoPath);
    if (video && stem(audioPath).startsWith(video)) return true;
  }
  // Nothing to compare (a stream still opening, an unreadable file): attached, for the track can be
  // switched back.
  if (!(videoSec > 0) || audioSec == null || !(audioSec > 0)) return true;
  return Math.abs(audioSec - videoSec) <= dubTolerance(videoSec);
}
