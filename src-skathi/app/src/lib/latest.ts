/**
 * "Only the newest attempt may write": a slower earlier attempt that finishes last must not
 * overwrite what a newer one wrote.
 *
 * ```ts const run = reads.begin(); const count = await getProperty(…); if (run.stale) return;   //
 * after every await, not only the last ```
 *
 * The loser is not canceled; it only does not publish.
 */

export interface Attempt {
  /** A newer attempt has begun: this one must not write anything. */
  readonly stale: boolean;
  /** The attempt this one narrows, stale whenever it is (a plugin's film, gated on its plugin
   *  staying on). */
  readonly of?: Attempt;
}

/** Whether `run` is `attempt` itself or narrows it. */
export function isOrNarrows(run: Attempt | undefined, attempt: Attempt): boolean {
  for (let r = run; r; r = r.of) if (r === attempt) return true;
  return false;
}

/** The attempt `run` narrows in the end, or itself. */
export function widest(run: Attempt): Attempt {
  let r = run;
  while (r.of) r = r.of;
  return r;
}

/** A family of attempts at one job. Usually a module-level constant. */
export interface Latest {
  begin(): Attempt;
}

export interface Watched extends Latest {
  /**
   * A look at the family without joining it: stale once any attempt begins after this, and it makes
   * none stale. For a wait that decides whether to begin at all.
   */
  watch(): Attempt;
}

export function latest(): Watched {
  let newest = 0;
  return {
    begin(): Attempt {
      const mine = ++newest;
      // A getter: it is read again after each await.
      return {
        get stale() {
          return mine !== newest;
        },
      };
    },
    watch(): Attempt {
      const seen = newest;
      return {
        get stale() {
          return seen !== newest;
        },
      };
    },
  };
}
