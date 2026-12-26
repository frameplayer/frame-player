// Feature `frameStep`. Only the probe of how far apart a file's keyframes are is ported (`frame_step.rs`):
// the stepper reads it before it lets mpv decode backward. The FFmpeg sidecar will not be: stepping uses
// mpv's own.
import { call } from './calls';
import { mpv } from './native';
import { notYet } from './unavailable';

export interface GopProbe {
  /** At or before the position, in seconds of the file. */
  start: number;
  next: number | null;
  prev: number | null;
  /** In seconds. */
  longest: number;
  /** Physical memory, in bytes; 0 when the system would not say. */
  ram: number;
}

export function stepPrewarm<R = void>(_arg: { path: string | null; pos: number }): Promise<R> {
  return notYet('frameStep', 'stepEngine.prewarm');
}
export function stepEnter<R>(_arg: { path: string | null; pos: number }): Promise<R> {
  return notYet('frameStep', 'stepEngine.enter');
}
export function stepMove<R>(_arg: { delta: number }): Promise<R> {
  return notYet('frameStep', 'stepEngine.move');
}
export function stepExit<R = void>(): Promise<R> {
  return notYet('frameStep', 'stepEngine.exit');
}
/**
 * Reads packets only, never a frame. Only for a file that is all there: a hole in a torrent still downloading
 * reads back as zeros.
 */
export function frameStepProbe(arg: { path: string; pos: number }): Promise<GopProbe> {
  return call('stepEngine.probe', () => mpv.frameStepProbe(String(arg.path ?? ''), Number(arg.pos) || 0));
}
