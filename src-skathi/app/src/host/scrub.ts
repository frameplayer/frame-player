// The scrub engine (scrub.rs): the pictures under a moving playhead, in the place of mpv's while a seek
// gesture runs. macOS; elsewhere `scrubOpen` answers no.
import { call, count } from './calls';
import { mpv, optional } from './native';

let jobs = 0;
const waiting = new Map<number, (ok: boolean) => void>();

/** `path` is the film mpv has open. The first answer for a film takes tens of milliseconds. */
export function scrubOpen(path: string): Promise<boolean> {
  return call('scrub.open', () => {
    const ask = optional.scrubOpen;
    if (!ask) return Promise.resolve(false);
    if (jobs === 0) {
      mpv.on('scrub', ({ id, ok }) => {
        waiting.get(id)?.(ok);
        waiting.delete(id);
      });
    }
    const id = ++jobs;
    return new Promise<boolean>((resolve) => {
      waiting.set(id, resolve);
      ask(id, path);
    });
  });
}

/**
 * mpv is not told. `from`: where the gesture begins, so that nothing farther off is shown first. `only`: a
 * key's step, the picture of the place and none on the way.
 */
export function scrubGo(pos: number, from: number | null = null, only = false): void {
  count('scrub.go');
  optional.scrubGo?.(pos, from ?? -1, only);
}

/**
 * mpv's own frame takes the picture's place: when the seek the page sends next has landed (`sent`), or as
 * soon as the last one has.
 */
export function scrubEnd(sent: boolean): void {
  count('scrub.end');
  optional.scrubEnd?.(sent);
}
