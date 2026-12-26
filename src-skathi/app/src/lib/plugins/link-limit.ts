/**
 * How often a plugin link may put its question. A web page can fire `frameplayer2://` without a click once
 * the browser always allows it, so it must not be able to bury the player in questions until one is answered
 * yes by mistake: one at a time (a link while one is up is dropped, not queued), none for `QUIET_MS` after a
 * no, and at most `PER_MINUTE` a minute.
 */
export const QUIET_MS = 10_000;
export const PER_MINUTE = 3;
const MINUTE = 60_000;

export class LinkLimit {
  private asked: number[] = [];
  private quietUntil = 0;
  private open = false;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Whether a link's question may be put now; if so, it takes its place until `done`. */
  take(): boolean {
    const at = this.now();
    if (this.open || at < this.quietUntil) return false;
    this.asked = this.asked.filter((t) => at - t < MINUTE);
    if (this.asked.length >= PER_MINUTE) return false;
    this.asked.push(at);
    this.open = true;
    return true;
  }

  /** Its first question is on screen: the minute counts from here, not from the lookup before it, so more than
   *  `PER_MINUTE` questions are never put within one minute. */
  shown(): void {
    if (this.open && this.asked.length) this.asked[this.asked.length - 1] = this.now();
  }

  /** The link's questions are over; `declined`: the viewer said no to one of them. */
  done(declined: boolean): void {
    this.open = false;
    if (declined) this.quietUntil = this.now() + QUIET_MS;
  }

  /** The link put no question and waits to be offered again: its place is given back, so only its retry counts. */
  deferred(): void {
    if (this.open) this.asked.pop();
    this.open = false;
  }
}
