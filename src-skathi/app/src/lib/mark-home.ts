/**
 * The title bar's mark turning into a house while the pointer is on it: with a file open the mark is
 * the way back to the start screen, and the shape says so.
 *
 * Nothing is swapped. The two upper corners of the frame meet as the roof, the two lower ones move in
 * as the walls, gaps between them left as the mark has them, and the triangle stays inside, a little
 * smaller. Each corner is the same run of points in both shapes (a line, a curve, a line), so every
 * step between them is a drawing too.
 *
 * Two springs, the frame's a little ahead of the triangle's: a pointer that leaves half-way turns the
 * shape around from where it is, with the speed it has.
 */
type Point = readonly [number, number];

/** The mark's drawing at one step, for the paths of `AppMark.svelte` (its 24 by 24 box). */
export interface MarkShape {
  corners: string;
  triangle: string;
}

const mirror = (points: readonly Point[], x: boolean, y: boolean): Point[] =>
  points.map(([a, b]) => [x ? 24 - a : a, y ? 24 - b : b]);

/** A corner's points: where it starts, the curve's start, two controls and end, where it ends. */
const CORNER: readonly Point[] = [[3.2, 7.6], [3.2, 5.9], [3.2, 4.4], [4.4, 3.2], [5.9, 3.2], [7.6, 3.2]];
const ROOF: readonly Point[] = [0, 0.28, 0.42, 0.58, 0.72, 1].map((k) => [3 + 9 * k, 10.9 - 7.5 * k]);
const WALL: readonly Point[] = [[5, 15], [5, 18.2], [5, 19.7], [6.1, 20.8], [7.6, 20.8], [9.8, 20.8]];

const FRAME = [CORNER, mirror(CORNER, true, false), mirror(CORNER, false, true), mirror(CORNER, true, true)];
const HOUSE = [ROOF, mirror(ROOF, true, false), WALL, mirror(WALL, true, false)];

const PLAY: readonly Point[] = [[10, 9], [10, 15], [15.4, 12]];
const PLAY_INSIDE: readonly Point[] = [[10.3, 11.2], [10.3, 16], [14.6, 13.6]];

const between = (from: readonly Point[], to: readonly Point[], k: number): string[] =>
  from.map(([x, y], i) => `${(x + (to[i][0] - x) * k).toFixed(2)} ${(y + (to[i][1] - y) * k).toFixed(2)}`);

/** The drawing with the frame at `frame` and the triangle at `play`, 0 the mark and 1 the house. */
export function markShape(frame: number, play: number): MarkShape {
  const corners = FRAME.map((corner, i) => {
    const p = between(corner, HOUSE[i], frame);
    return `M${p[0]}L${p[1]}C${p[2]} ${p[3]} ${p[4]}L${p[5]}`;
  });
  return { corners: corners.join(''), triangle: `M${between(PLAY, PLAY_INSIDE, play).join('L')}Z` };
}

interface Spring {
  at: number;
  speed: number;
  readonly stiffness: number;
  readonly damping: number;
}

/** The longest step the springs are advanced by at once, in seconds. */
const STEP = 1 / 240;
/** A frame that came later than this (the window was covered) counts as this long. */
const LONGEST_FRAME = 0.032;

function advance(s: Spring, to: number, seconds: number): void {
  for (let left = seconds; left > 1e-6; left -= STEP) {
    const dt = Math.min(left, STEP);
    s.speed += ((to - s.at) * s.stiffness - s.speed * s.damping) * dt;
    s.at += s.speed * dt;
  }
}

const settled = (s: Spring, to: number): boolean => Math.abs(to - s.at) < 0.002 && Math.abs(s.speed) < 0.05;

/**
 * Runs the change and hands every step to `draw`; `null` is the mark at rest, which `AppMark` draws
 * from its own paths. No frame is asked for once the shape stands still. `calm` (the system's reduced
 * motion, asked at each change) goes to the other shape at once.
 */
export function markMorph(draw: (shape: MarkShape | null) => void, calm: () => boolean) {
  const frame: Spring = { at: 0, speed: 0, stiffness: 420, damping: 34 };
  const play: Spring = { at: 0, speed: 0, stiffness: 300, damping: 29 };
  let target = 0;
  let request = 0;
  let last = 0;

  function land(): void {
    frame.at = play.at = target;
    frame.speed = play.speed = 0;
    draw(target ? markShape(1, 1) : null);
  }

  function step(now: number): void {
    request = 0;
    const seconds = Math.min(Math.max((now - last) / 1000, 0), LONGEST_FRAME);
    last = now;
    advance(frame, target, seconds);
    advance(play, target, seconds);
    if (settled(frame, target) && settled(play, target)) {
      land();
      return;
    }
    draw(markShape(frame.at, play.at));
    request = requestAnimationFrame(step);
  }

  function stop(): void {
    if (request) cancelAnimationFrame(request);
    request = 0;
  }

  return {
    to(house: boolean): void {
      const next = house ? 1 : 0;
      if (next === target) return;
      target = next;
      if (calm()) {
        stop();
        land();
      } else if (!request) {
        last = performance.now();
        request = requestAnimationFrame(step);
      }
    },
    stop,
  };
}
