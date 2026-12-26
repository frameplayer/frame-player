// What version 2's host does not do yet, in one table. The page still carries every feature's code; each call
// of it into the host names its feature and answers through `notYet`. Porting one means replacing those
// functions' bodies and taking its row out.
import { count } from './calls';

/**
 * `missing`: version 1 has it, version 2's host does not yet. `partial`: the row says which part is ported.
 * `never`: a mechanism of version 1's window or runtime that version 2 has no use for.
 */
export type Status = 'missing' | 'partial' | 'never';

export const FEATURES = {
  frameStep: { status: 'partial', what: "the frame-step engine (the FFmpeg sidecar), which version 1 no longer starts either; the GOP probe that lets mpv decode backward is ported" },
  libmpvLoadError: { status: 'never', what: 'why libmpv failed to load: the host loads it before the page exists and does not start without it' },
  nativeVideoWindow: { status: 'never', what: "version 1's native video window under the web view: its handle (`wid`) and its fade. mpv draws into the page here, and the page's curtain draws the dark" },
  fullscreenMask: { status: 'never', what: "version 1's native mask over a fullscreen transition (macOS). The host's own transition needs none" },
  veilWindow: { status: 'never', what: "version 1's second, black window that covers a fullscreen switch on Windows. There is one window here" },
} as const satisfies Record<string, { status: Status; what: string }>;

export type Feature = keyof typeof FEATURES;

class Refusal {
  constructor(readonly message: string) {}
}
export const refuse = (message: string) => new Refusal(message);

/**
 * The neutral value (nothing found, nothing done), or a refusal. `R` is the type the page's code was written
 * against: the host has no answer of that type.
 */
export function notYet<R>(feature: Feature, id: string, neutral: unknown = null): Promise<R> {
  void feature;
  count(id);
  return neutral instanceof Refusal ? Promise.reject(neutral.message) : Promise.resolve(neutral as R);
}

export function neverReports(feature: Feature): () => void {
  void feature;
  return () => {};
}
