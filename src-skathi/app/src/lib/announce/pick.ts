/**
 * Which entry each surface shows right now. Pure. The feed says whom and how; this says *when*, from what the
 * player is doing (`quiet` first, for every surface). The title-bar button stays as the quiet way back even
 * after a dismissal; the start-screen badge and the automatic surface go for good once dismissed.
 */
import type { Entry } from './feed';

/** Device-local. */
export interface Memory {
  /** Of the automatic surface, per entry id. */
  shown: Record<string, number>;
  dismissed: string[];
}

export interface Moment {
  firstStart: boolean;
  fullscreen: boolean;
  mini: boolean;
  casting: boolean;
  inRoom: boolean;
  startScreen: boolean;
  covered: boolean;
}

export function quiet(m: Moment): boolean {
  return m.firstStart || m.fullscreen || m.mini || m.casting || m.inRoom;
}

/** The entries come highest priority first. */
export function forTitlebar(entries: Entry[], m: Moment): Entry | null {
  if (quiet(m)) return null;
  return entries.find((e) => e.show.titlebar) ?? null;
}

export function forStart(entries: Entry[], memory: Memory, m: Moment): Entry | null {
  if (quiet(m)) return null;
  return entries.find((e) => e.show.start && !memory.dismissed.includes(e.id)) ?? null;
}

export type Trigger = 'launch' | 'after-update' | 'start-screen';

/**
 * The automatic surface, only over the start screen: a launch with a file defers `launch` and `after-update`
 * there rather than putting them over the film. `already`: the ids shown in this launch.
 */
export function forAuto(
  entries: Entry[],
  memory: Memory,
  m: Moment,
  triggers: Trigger[],
  already: string[],
): Entry | null {
  if (quiet(m) || !m.startScreen || m.covered) return null;
  return (
    entries.find((e) => {
      const a = e.show.auto;
      if (!a || !triggers.includes(a.when)) return false;
      if (memory.dismissed.includes(e.id) || already.includes(e.id)) return false;
      return (memory.shown[e.id] ?? 0) < a.times;
    }) ?? null
  );
}

/** `lastVersion`: the version it last ran. */
export function launchTriggers(lastVersion: string | null, version: string): Trigger[] {
  const t: Trigger[] = ['launch', 'start-screen'];
  if (lastVersion !== null && lastVersion !== version) t.push('after-update');
  return t;
}
