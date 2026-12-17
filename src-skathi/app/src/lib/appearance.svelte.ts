/**
 * The look in force: the viewer's picks, what they resolve to, and the
 * attributes on the root element that the stylesheets read.
 *
 * The rules are `appearance.ts` (pure, tested); this is their state. Readers
 * take `appearance.look` (the six values in force) and never the picks, so
 * a choice that follows and one that was picked look the same to them.
 *
 * What draws a look is the host's stylesheet, keyed on the root element:
 * - `data-theme`: the theme;
 * - `data-bar-style`: the control bar's style, and `data-glass` with it, the
 *   attribute the panel bar's rules have been keyed on since the prototype
 *   (`slang` the glass, `css` a blurred plate, absent the classic bar);
 * - `data-bar`: the panel bar's set of rules; `data-transport` (`center`,
 *   `left`) and `data-density` (`regular`, `compact`): the layout of any bar;
 *   `data-width="floating"`: a panel of its own width (bar-place.svelte.ts
 *   says where it stands), absent for a panel across the window.
 * The seek preview's place has no attribute: `SeekBar.svelte` writes it on the
 * preview itself.
 *
 * Version 1's window has no panel bar. Nothing calls `setAppearanceHost`
 * there, everything resolves to the classic look and no attribute is written.
 */

import { tick, untrack } from 'svelte';
import {
  APPEARANCE_KEY,
  LEGACY_PREVIEW_KEY,
  followed,
  follows,
  migrate,
  parsePicks,
  resolve,
  serializePicks,
  withPick,
  withoutPick,
  type Appearance,
  type AppearanceKey,
  type Caps,
  type Picks,
} from './appearance';
import { barOnScreen, moveBar, seekHeld, stopBarMotion } from './bar-motion';
import { reducedMotion } from './loop';

/// What the host says about itself, once, at start.
export interface AppearanceHost {
  /// Whether it can draw a panel bar over the picture.
  panel: boolean;
  /// A developer's switches, which outrank the viewer's picks for the run:
  /// the glass mode as the host was started with it (`''` is off), a bar
  /// layout and a transport place by their attribute values.
  env?: { glass?: string; bar?: string; transport?: string };
}

function load(): Picks {
  try {
    const stored = localStorage.getItem(APPEARANCE_KEY);
    if (stored !== null) {
      const picks = parsePicks(stored);
      // A profile stored with the one layout choice: written back as the two.
      const text = serializePicks(picks);
      if (text !== stored) localStorage.setItem(APPEARANCE_KEY, text);
      return picks;
    }
    // A profile from before the linked choices: what it shows stays as it is.
    const picks = migrate({ preview: localStorage.getItem(LEGACY_PREVIEW_KEY) });
    localStorage.setItem(APPEARANCE_KEY, serializePicks(picks));
    return picks;
  } catch {
    return {};
  }
}

class AppearanceState {
  picks = $state<Picks>(load());
  host = $state<AppearanceHost>({ panel: false });

  caps = $derived<Caps>({ panel: this.host.panel && this.host.env?.glass !== '' });
  /// The six values in force.
  look = $derived<Appearance>(resolve(this.picks, this.caps));
  /// The look the bar is drawn in: `look`, but for the moment a fade takes to reach it (`apply`). What
  /// sets the bar's own box and parts from script reads this one, or the bar would jump to its new width
  /// before it has faded.
  drawn = $state.raw<Appearance>(resolve({}, { panel: false }));

  /// Whether the control bar is a panel with an edge. Under a developer's
  /// glass switch it is whatever that switch drew.
  get panel(): boolean {
    const forced = this.host.env?.glass;
    return forced !== undefined ? forced !== '' : this.drawn.bar !== 'minimal';
  }

  /// A switch of look under way: the bar is faded out while its attributes
  /// change (see `apply`).
  switching = $state(false);
}

export const appearance = new AppearanceState();

function store() {
  try {
    localStorage.setItem(APPEARANCE_KEY, serializePicks(appearance.picks));
  } catch {
    // the pick simply will not survive a restart
  }
}

/** The viewer picked a value: it stays until they reset it. */
export function setAppearance<K extends AppearanceKey>(key: K, value: Appearance[K]) {
  appearance.picks = withPick(appearance.picks, key, value);
  store();
}

/** Back to following. */
export function resetAppearance(key: AppearanceKey) {
  appearance.picks = withoutPick(appearance.picks, key);
  store();
}

export function appearanceFollows(key: AppearanceKey): boolean {
  return follows(appearance.picks, key);
}

/** Where a reset of this choice would land. */
export function appearanceFollowed<K extends AppearanceKey>(key: K): Appearance[K] {
  return followed(appearance.picks, key, appearance.caps);
}

export function setAppearanceHost(host: AppearanceHost) {
  appearance.host = host;
}

/// The root attributes of a look. Null removes one; an attribute a developer's
/// switch owns is not in the list at all.
function attributes(look: Appearance, host: AppearanceHost): Record<string, string | null> {
  const env = host.env ?? {};
  const out: Record<string, string | null> = { 'data-theme': look.theme };
  let panel = look.bar !== 'minimal';
  if (env.glass === undefined) {
    out['data-glass'] = look.bar === 'glass' ? 'slang' : look.bar === 'matte' ? 'css' : null;
    out['data-bar-style'] = look.bar;
    // The panel bar's controls without shadows, a disabled one at 45 %.
    out['data-glass-ctl'] = panel ? 'clean45' : null;
  } else {
    panel = env.glass !== '';
  }
  if (env.bar === undefined) {
    out['data-bar'] = panel ? 'v1' : null;
    out['data-density'] = look.density;
    out['data-width'] = panel && look.width === 'floating' ? 'floating' : null;
  }
  if (env.transport === undefined) out['data-transport'] = look.transport === 'left' ? 'left' : 'center';
  return out;
}

/// How long the bar takes to fade out before its attributes change, and the
/// stylesheet's `[data-look-switch]` rule says the same.
const SWITCH_MS = 140;

/// The attributes a move takes the bar between (bar-motion.ts).
const LAYOUT = new Set(['data-transport', 'data-density', 'data-width']);

/**
 * Write a look's attributes. The first time at once, and so while the bar is
 * away. After that a change of the bar's layout moves it there
 * (bar-motion.ts); a change of its material, and any under reduced motion,
 * fades the bar out, changes it while it cannot be seen and fades it back in.
 */
function apply() {
  let first = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const look = appearance.look;
    if (!appearance.host.panel) {
      appearance.drawn = look;
      return;
    }
    const next = attributes(look, appearance.host);
    const root = document.documentElement;
    const write = () => {
      // Whoever reads the bar's boxes is called from here, and what they read is not this effect's.
      untrack(stopBarMotion);
      appearance.drawn = look;
      for (const [name, value] of Object.entries(next)) {
        if (value === null) root.removeAttribute(name);
        else if (root.getAttribute(name) !== value) root.setAttribute(name, value);
      }
    };
    // The theme alone changes nothing of the bar.
    const changed = Object.keys(next).filter((name) => name !== 'data-theme' && root.getAttribute(name) !== next[name]);
    const bar = barOnScreen();
    // A fade under way has the bar half gone: it is the fade that ends in the new look then.
    const fading = root.hasAttribute('data-look-switch');
    clearTimeout(timer);
    if (first || !changed.length || (!bar && !fading)) {
      first = false;
      write();
      root.removeAttribute('data-look-switch');
      appearance.switching = false;
      return;
    }
    if (bar && !fading && changed.every((name) => LAYOUT.has(name)) && !reducedMotion() && !seekHeld(bar)) {
      void untrack(() => moveBar(bar, write, tick));
      return;
    }
    appearance.switching = true;
    root.setAttribute('data-look-switch', '');
    timer = setTimeout(() => {
      write();
      requestAnimationFrame(() => {
        root.removeAttribute('data-look-switch');
        appearance.switching = false;
      });
    }, SWITCH_MS);
  });
}

/**
 * Start the standing effect. **Must be called from a component's
 * initialization** — see the `$effect` rule in docs/rules/frontend.md.
 */
export function initAppearance() {
  apply();
}
