/**
 * When the start screen's poster is taken from the picture on screen: the pure half of
 * `frame-poster.ts`, fed one tick a second.
 *
 * A first frame early, then one every couple of minutes of playback, and one whenever the picture
 * stands paused at a new place. A refused frame (the host found it degenerate) is tried again early
 * a few times, then at the slow rate.
 */

/// Seconds of playback before the first frame, and between tries while none has been kept: a link
/// abandoned at once costs nothing.
export const FIRST_AFTER_S = 30;
/// Tries at the early rate: a picture that is black throughout is not worth a frame every half
/// minute.
export const FIRST_TRIES = 3;
/// Seconds of playback between refreshes once a frame is kept.
export const REFRESH_S = 120;
/// How long a pause must stand before its frame is taken: a seek still landing is not where the
/// film was left.
export const PAUSE_SETTLE_S = 2;
/// A paused frame closer than this to the last one taken is the same scene.
export const MOVED_S = 5;
/// The history's own floor (`persistPosition`): before it the film has no card.
export const MIN_POS_S = 15;

export class PosterClock {
  /// Seconds of playback since the last try.
  private sincePlay = 0;
  /// Where the last kept frame was taken; null until one is.
  private shotAt: number | null = null;
  private failures = 0;
  /// The paused position being waited on, and for how long it has stood.
  private pausedAt: number | null = null;
  private pausedFor = 0;

  /// One second of the file, paused or playing at `pos`: whether to take a frame now. `settled` is
  /// false while mpv is seeking or waiting for the network: the picture on screen is then not the
  /// one at `pos`, so the pause's wait starts again, and the second does not count as playback.
  tick(paused: boolean, pos: number, settled = true): boolean {
    if (!settled) {
      this.pausedAt = null;
      this.pausedFor = 0;
      return false;
    }
    if (paused) {
      // Moving the playhead while paused restarts the wait.
      if (this.pausedAt === null || Math.abs(pos - this.pausedAt) > 0.5) {
        this.pausedAt = pos;
        this.pausedFor = 0;
      }
      this.pausedFor += 1;
      if (this.pausedFor !== PAUSE_SETTLE_S || pos < MIN_POS_S) return false;
      if (this.shotAt !== null && Math.abs(pos - this.shotAt) < MOVED_S) return false;
      this.sincePlay = 0;
      return true;
    }
    this.pausedAt = null;
    this.pausedFor = 0;
    this.sincePlay += 1;
    const every = this.shotAt === null && this.failures < FIRST_TRIES ? FIRST_AFTER_S : REFRESH_S;
    if (this.sincePlay < every) return false;
    this.sincePlay = 0;
    return true;
  }

  /// The frame taken at `pos` was kept.
  kept(pos: number) {
    this.shotAt = pos;
    this.failures = 0;
  }

  /// Whether a frame at `pos` is worth taking as the file closes: not when the last kept one is
  /// this very place. Where the file starts counting is the history's to say (`positionKept`): a
  /// short clip starts before `MIN_POS_S`.
  worthAtClose(pos: number): boolean {
    return this.shotAt === null || Math.abs(pos - this.shotAt) >= 1;
  }

  /// The frame was refused as degenerate; the last kept one stays.
  refused() {
    this.failures += 1;
  }
}
