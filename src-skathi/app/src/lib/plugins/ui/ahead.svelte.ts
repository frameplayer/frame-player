/** The one queue of pictures fetched ahead (`ahead.ts`), and what the cards draw from it. */
import { Ahead } from './ahead';

let changes = $state(0);

export const ahead = new Ahead(
  (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  () => changes++,
);

/** The pictures under way that `card` draws, each in an element of its own until it has loaded or failed. */
export function fetchedIn(card: object): string[] {
  void changes;
  const mine: string[] = [];
  for (const [address, by] of ahead.running) if (by === card) mine.push(address);
  return mine;
}
