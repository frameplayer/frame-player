/**
 * The skip that takes itself: a countdown on the skip button, in seconds of
 * playback, after which the offer is taken without a hand on the mouse.
 *
 * In playback time rather than on a wall clock, for the reasons the skip
 * button's bar is: a paused film freezes the countdown with nobody arranging
 * it, and the countdown cannot run out over a frame that is not moving.
 *
 * **Only an offer the film played into.** The countdown starts when playback
 * reached what is offered by playing: the place it last landed (the start of
 * the file, a seek, a resumed position) is before the offer begins. A viewer
 * who seeks into the middle of an opening or the credits went there to watch
 * it, and gets the plain button.
 *
 * **Whenever the offer appears.** It used to start only when the position was
 * first met inside the offer's first two seconds, and an offer that came later
 * than that never took itself: an opening found by its sound is known a few
 * seconds after the file opens, credits after a torrent's file is complete, a
 * next episode once the folder has it, and a menu closed over an opening
 * brings its button back in the middle of it. What the rule was written for is
 * a seek, so a seek is what is asked about (`Travel`).
 */

/// The length of the countdown unless the viewer chose another (`skip-rules.ts`), in seconds of playback.
export const AUTO_SKIP_SECONDS = 5;

/// How far past the start of an offer a landing still counts as before it.
/// A file that opens on its opening lands at 0 or a frame later.
export const AUTO_ARM_SECONDS = 2;

/// An offer with no countdown asks for more: nothing can be stopped, so a landing this close before it, or
/// anywhere in it, is a viewer who went to see it. The start of the file is not such a landing.
export const AUTO_AT_ONCE_SECONDS = 0.5;

/// Two readings of one mark differ by less than this; a mark moved by more is another place.
const SAME_MARK_SECONDS = 1;

/// A move forward between two position reports larger than what could have
/// played in between by this much is a seek, not playback.
export const AUTO_JUMP_SECONDS = 1.5;

/// A move back larger than this is a seek. Reports of playback do not go back,
/// but one that follows a seek's landing may by a frame or two.
export const AUTO_BACK_SECONDS = 0.5;

/// With less than this left of what is offered when the countdown would end,
/// it does not start: there is nothing left to skip.
export const AUTO_WORTH_SECONDS = 1;

/// How playback got where it is: the place it last landed, and the last
/// position it reported.
export interface Travel {
  landed: number;
  last: number;
  /// It landed where the player's own skip put it, so nobody chose the place.
  carried?: boolean;
}

/// One position report into the travel. `played` is the most the film could
/// have played since the last report, in its own seconds (the wall clock since
/// then, while not paused, at the playback speed): a report late by a second
/// because the interface was busy is a second of playback, not a seek.
/// `landing` is true for the first report after mpv restarted playback (a
/// file's start, a seek's end).
export function travelStep(travel: Travel | null, pos: number, played: number, landing: boolean): Travel {
  if (!travel || landing) return { landed: pos, last: pos };
  const moved = pos - travel.last;
  if (moved < -AUTO_BACK_SECONDS || moved > played + AUTO_JUMP_SECONDS) return { landed: pos, last: pos };
  return { landed: travel.landed, last: pos };
}

/// A running countdown: the offer it belongs to (`SkipHint.from`), the
/// position it started from, and the last position it was told.
export interface AutoSkip {
  from: number;
  start: number;
  last: number;
  /// The whole of it: a setting changed meanwhile is for the next one.
  seconds: number;
  /// Of a mark other viewers made (`AutoOffer.listed`), and where that mark is: a newer copy of the
  /// databases may move it under the countdown.
  listed?: { start: number; end: number };
}

/// The offer as the countdown needs it: which one, where what it skips
/// begins, and where it ends (the place the skip leads, or the file's end).
export interface AutoOffer {
  from: number;
  start: number;
  end: number;
  /// How long it counts down; 0 is taken on the report that meets it.
  seconds: number;
  /// Marked by other viewers. Such an offer may take the place of the file's own under the same `from`,
  /// and the other way round: a countdown is for the one it began with.
  listed?: boolean;
}

/// Whether a running countdown is for this offer and not for another in its place.
function sameOffer(current: AutoSkip, offer: AutoOffer): boolean {
  if (current.from !== offer.from || !!current.listed !== !!offer.listed) return false;
  const was = current.listed;
  return !was || (Math.abs(was.start - offer.start) < SAME_MARK_SECONDS && Math.abs(was.end - offer.end) < SAME_MARK_SECONDS);
}

/// Why a countdown is not running, for the log: `sought` the viewer went into
/// the offer by a seek, `late` too little of it is left, `seek` a seek stopped
/// one that ran.
export type AutoWhy = 'sought' | 'late' | 'seek';

/// One position report: the countdown afterwards, whether to take the offer
/// now, and whether it was stopped for good (`stopped`: a seek, which the
/// caller keeps as a refusal so it does not start again).
///
/// Every seek a viewer makes is a key or a press, and those stop the countdown
/// before any report arrives (`refuseAutoSkip`); this is the net under them,
/// for a seek from elsewhere (a room's host, a chapter list). `offer` is null
/// when nothing is offered or it is not to be taken by itself (switched off,
/// refused, a room or a television in charge). `travel` is the travel after
/// this report. `atOnce` marks an offer taken with no countdown before it.
export function autoStep(
  current: AutoSkip | null,
  offer: AutoOffer | null,
  pos: number,
  travel: Travel,
): { auto: AutoSkip | null; fire: boolean; atOnce?: boolean; stopped?: boolean; why?: AutoWhy } {
  if (!offer) return { auto: null, fire: false };
  if (!current || !sameOffer(current, offer)) {
    if (pos < offer.start) return { auto: null, fire: false };
    if (travel.landed > offer.start + AUTO_ARM_SECONDS) return { auto: null, fire: false, why: 'sought' };
    if (pos + offer.seconds + AUTO_WORTH_SECONDS > offer.end) return { auto: null, fire: false, why: 'late' };
    if (offer.seconds <= 0) {
      const chosen = !travel.carried && travel.landed > AUTO_ARM_SECONDS && travel.landed > offer.start - AUTO_AT_ONCE_SECONDS;
      return chosen ? { auto: null, fire: false, why: 'sought' } : { auto: null, fire: true, atOnce: true };
    }
    return { auto: { from: offer.from, start: pos, last: pos, seconds: offer.seconds, ...(offer.listed ? { listed: { start: offer.start, end: offer.end } } : {}) }, fire: false };
  }
  // A seek forward inside the offer is the viewer choosing a place in it: the
  // countdown stops, as it would not have started for a seek into it.
  if (travel.landed === pos && pos > current.last + AUTO_JUMP_SECONDS) return { auto: null, fire: false, stopped: true, why: 'seek' };
  // A step back inside the offer starts the countdown again from there.
  if (pos < current.start) return { auto: { ...current, start: pos, last: pos }, fire: false };
  if (pos >= current.start + current.seconds) return { auto: null, fire: true };
  return { auto: { ...current, last: pos }, fire: false };
}

/// What is left of a running countdown at `pos`: a share for the button's
/// fill (1 at the start, 0 when it is taken) and whole seconds for its label.
export function autoLeft(current: AutoSkip, pos: number): { share: number; seconds: number } {
  const left = Math.min(current.seconds, Math.max(0, current.start + current.seconds - pos));
  return { share: left / current.seconds, seconds: Math.max(1, Math.ceil(left)) };
}
