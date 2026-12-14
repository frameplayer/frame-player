/**
 * Whether the glass bar's rim takes the colour of the picture beside it (`rimTint` of
 * `shaders/liquid-plus.slang`), or stays white. Off unless the viewer turns it on in Settings →
 * Appearance, where the switch is shown only under the glass bar.
 *
 * The bar's rule is written by the host's side (`shell/glass-content.ts`), which reads
 * `glassRim.tinted` each time and is told of a change by the event.
 */
const KEY = 'fp.glassRimTint';

/** Sent on `window` when the choice changes. */
export const GLASS_RIM_EVENT = 'fp-glass-rim';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

class GlassRimState {
  tinted = $state(read());
}

export const glassRim = new GlassRimState();

export function setGlassRimTint(on: boolean) {
  glassRim.tinted = on;
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // not kept past this run
  }
  window.dispatchEvent(new Event(GLASS_RIM_EVENT));
}
