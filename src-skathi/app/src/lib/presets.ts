/**
 * Presets: "close to mpv", "close to VLC", … (ROADMAP-v2, V2-7), pure: what each one sets, on which
 * system it is offered, how its keys meet ours, and which one onboarding suggests.
 *
 * **A preset is the middle layer** of `built-in < preset < the viewer's own`, and it is kept as
 * that without a store of its own per setting:
 * - the keys are the hotkey table's defaults while the preset is chosen (`resolveKeys`), so the
 *   viewer's overrides (`frameplayer.keys`) stay on top of whichever preset is under them, and
 *   "changed" in the editor means "changed from the preset";
 * - a behaviour (the click, the wheel, the steps, the ceiling) is the viewer's own where it differs
 *   from the preset's value: switching presets moves only what still has the old preset's value
 *   (`switchBehaviour`), and "reset" puts the preset's back.
 *
 * **A preset changes behaviour only, never the layout** (the owner, 2026-12-07): nothing here moves
 * a control on the bar.
 *
 * Every value was read from the player's own source on 2026-12-12, not from memory: mpv's
 * `etc/input.conf` (master), VLC 3.0.x `src/libvlc-module.c` (separate macOS defaults),
 * MPC-HC's `src/mpc-hc/AppSettings.cpp` (clsid2), IINA's `iina/config/iina-default-input.conf` and
 * `Preference.swift`, and YouTube's help page on keyboard shortcuts. What YouTube's page does not
 * say (its click and wheel) is the common knowledge every viewer of it has. mpv's chords are
 * characters there and physical keys here: `<` is Shift+Comma on a US layout, as every badge of
 * ours names a key.
 *
 * A leaf: the hotkey table and the stores read it, it reads none of them.
 */

import type { ClickAction, DoubleAction } from './video-click';
import type { WheelMode } from './wheel';

export type PresetId = 'frameplayer' | 'mpv' | 'vlc' | 'iina' | 'mpc' | 'youtube';
export type System = 'mac' | 'win';

/** What a preset sets besides the keys. */
export interface Behaviour {
  clickOne: ClickAction;
  clickTwo: DoubleAction;
  wheel: WheelMode;
  /** The arrows' seek, in seconds (`seekSteps.short`). */
  short: number;
  /** The long seek's, in seconds (`seekSteps.long`). */
  long: number;
  /** The keys and the wheel may take the volume past 100 %. */
  amplify: boolean;
}

export const BEHAVIOUR_KEYS = ['clickOne', 'clickTwo', 'wheel', 'short', 'long', 'amplify'] as const satisfies readonly (keyof Behaviour)[];

/** This player's own defaults: the "Frame Player" preset, and what an absent field of another means. */
export const BUILT_IN: Behaviour = { clickOne: 'pause', clickTwo: 'fullscreen', wheel: 'volume', short: 5, long: 10, amplify: true };

/** Chords per action id (`keys.svelte.ts`'s `ActionId`, as strings: this file imports nothing of it). */
export type Keymap = Record<string, string[]>;

export interface Preset {
  id: PresetId;
  systems: readonly System[];
  behaviour: Partial<Behaviour>;
  /** The keys on Windows, and on macOS where `keysMac` is absent. */
  keys: Keymap;
  /** The keys on macOS, whole, where the player's own macOS defaults differ. */
  keysMac?: Keymap;
}

const BOTH: readonly System[] = ['mac', 'win'];

/// In the order the cards stand in when nothing is found.
export const PRESETS: readonly Preset[] = [
  {
    id: 'mpv',
    systems: BOTH,
    // mpv 0.37 and later: the vertical wheel is the volume (the horizontal one seeks). Up and Down
    // seek a minute, so the long step is 60 s and the volume is `*` and `/`.
    behaviour: { clickOne: 'none', clickTwo: 'fullscreen', wheel: 'volume', short: 5, long: 60, amplify: true },
    keys: {
      pause: ['Space', 'KeyP'],
      seek_back: ['ArrowLeft'],
      seek_fwd: ['ArrowRight'],
      seek_back_precise: ['shift+ArrowLeft'],
      seek_fwd_precise: ['shift+ArrowRight'],
      seek_back_10: ['ArrowDown'],
      seek_fwd_10: ['ArrowUp'],
      seek_start: ['Home'],
      frame_prev: ['Comma'],
      frame_next: ['Period'],
      chapter_prev: ['PageDown'],
      chapter_next: ['PageUp'],
      playlist_prev: ['shift+Comma'],
      playlist_next: ['shift+Period'],
      speed_down: ['BracketLeft'],
      speed_up: ['BracketRight'],
      speed_reset: ['Backspace'],
      loop: ['shift+KeyL'],
      ab_loop: ['KeyL'],
      volume_up: ['shift+Digit8', 'NumpadMultiply'],
      volume_down: ['Slash', 'NumpadDivide'],
      mute: ['KeyM'],
      audio_delay_down: ['ctrl+Minus'],
      audio_delay_up: ['ctrl+shift+Equal'],
      sub_delay_down: ['KeyZ'],
      sub_delay_up: ['shift+KeyZ', 'KeyX'],
      subs_toggle: ['KeyV'],
      subs_next: ['KeyJ'],
      subs_prev: ['shift+KeyJ'],
      subs2_toggle: ['alt+KeyV'],
      sub_scale_up: ['shift+KeyG'],
      sub_scale_down: ['shift+KeyF'],
      fullscreen: ['KeyF'],
      info: ['KeyI'],
      show_time: ['KeyO', 'shift+KeyP'],
      reset_zoom: ['alt+Backspace'],
      quit: ['KeyQ'],
      open_link: ['ctrl+KeyV'],
      screenshot: ['shift+KeyS'],
      screenshot_subs: ['KeyS'],
    },
  },
  {
    id: 'vlc',
    systems: BOTH,
    // The arrows jump VLC's "short" 10 s, Ctrl (macOS: Cmd+Shift) with them its "medium" minute, and
    // Shift (macOS: Cmd+Ctrl) its "extra short" 3 s, which is our precise pair's place.
    behaviour: { clickOne: 'none', clickTwo: 'fullscreen', wheel: 'volume', short: 10, long: 60, amplify: true },
    keys: {
      pause: ['Space'],
      seek_back: ['ArrowLeft'],
      seek_fwd: ['ArrowRight'],
      seek_back_precise: ['shift+ArrowLeft'],
      seek_fwd_precise: ['shift+ArrowRight'],
      seek_back_10: ['ctrl+ArrowLeft'],
      seek_fwd_10: ['ctrl+ArrowRight'],
      frame_next: ['KeyE'],
      chapter_prev: ['shift+KeyP'],
      chapter_next: ['shift+KeyN'],
      playlist_prev: ['KeyP'],
      playlist_next: ['KeyN'],
      speed_down: ['Minus', 'BracketLeft'],
      speed_up: ['shift+Equal', 'BracketRight'],
      speed_reset: ['Equal'],
      loop: ['KeyL'],
      volume_up: ['ArrowUp', 'ctrl+ArrowUp'],
      volume_down: ['ArrowDown', 'ctrl+ArrowDown'],
      mute: ['KeyM'],
      audio_delay_down: ['KeyJ'],
      audio_delay_up: ['KeyK'],
      sub_delay_down: ['KeyG'],
      sub_delay_up: ['KeyH'],
      subs_toggle: ['shift+KeyV'],
      subs_next: ['KeyV'],
      subs_prev: ['alt+KeyV'],
      fullscreen: ['KeyF'],
      mini: ['ctrl+KeyH'],
      info: ['ctrl+KeyI'],
      show_time: ['KeyT'],
      open_settings: ['ctrl+KeyP'],
      picture_menu: ['ctrl+KeyE'],
      open_file: ['ctrl+KeyO'],
      back_to_start: ['KeyS'],
      quit: ['ctrl+KeyQ'],
      open_link: ['ctrl+KeyN'],
      screenshot: ['shift+KeyS'],
    },
    keysMac: {
      pause: ['Space'],
      seek_back: ['ArrowLeft'],
      seek_fwd: ['ArrowRight'],
      seek_back_precise: ['ctrl+meta+ArrowLeft'],
      seek_fwd_precise: ['ctrl+meta+ArrowRight'],
      seek_back_10: ['shift+meta+ArrowLeft'],
      seek_fwd_10: ['shift+meta+ArrowRight'],
      frame_next: ['KeyE'],
      chapter_prev: ['ctrl+KeyU'],
      chapter_next: ['ctrl+KeyD'],
      playlist_prev: ['meta+ArrowLeft'],
      playlist_next: ['meta+ArrowRight'],
      speed_down: ['meta+Minus'],
      speed_up: ['meta+Equal'],
      loop: ['shift+KeyL'],
      volume_up: ['ArrowUp', 'meta+ArrowUp'],
      volume_down: ['ArrowDown', 'meta+ArrowDown'],
      mute: ['alt+meta+ArrowDown'],
      audio_delay_down: ['KeyF'],
      audio_delay_up: ['KeyG'],
      sub_delay_down: ['KeyH'],
      sub_delay_up: ['KeyJ'],
      subs_toggle: ['shift+KeyS'],
      subs_next: ['KeyS'],
      subs_prev: ['alt+KeyS'],
      fullscreen: ['meta+KeyF'],
      show_time: ['KeyT'],
      picture_menu: ['meta+KeyE'],
      back_to_start: ['meta+Period'],
      open_link: ['meta+KeyN'],
      screenshot: ['alt+meta+KeyS'],
    },
  },
  {
    id: 'iina',
    systems: ['mac'],
    // A click shows or hides IINA's controls, which is nothing here: ours come with the pointer.
    behaviour: { clickOne: 'none', clickTwo: 'fullscreen', wheel: 'volume', short: 5, amplify: false },
    keys: {
      pause: ['Space', 'KeyP'],
      seek_back: ['ArrowLeft'],
      seek_fwd: ['ArrowRight'],
      frame_prev: ['alt+ArrowLeft', 'Comma'],
      frame_next: ['alt+ArrowRight', 'Period'],
      chapter_prev: ['shift+meta+Comma'],
      chapter_next: ['shift+meta+Period'],
      playlist_prev: ['meta+ArrowLeft'],
      playlist_next: ['meta+ArrowRight'],
      speed_down: ['meta+BracketLeft'],
      speed_up: ['meta+BracketRight'],
      speed_reset: ['meta+Backslash'],
      loop: ['shift+meta+KeyL'],
      volume_up: ['ArrowUp'],
      volume_down: ['ArrowDown'],
      mute: ['KeyM', 'meta+Slash'],
      audio_delay_down: ['shift+Digit0'],
      audio_delay_up: ['shift+Digit9'],
      sub_delay_down: ['shift+KeyZ'],
      sub_delay_up: ['shift+KeyX'],
      subs_toggle: ['KeyV'],
      subs_next: ['ctrl+meta+KeyS'],
      subs2_toggle: ['alt+KeyV'],
      sub_scale_up: ['shift+KeyG'],
      sub_scale_down: ['shift+KeyF'],
      fullscreen: ['KeyF'],
      mini: ['ctrl+meta+KeyP'],
      show_time: ['KeyO', 'shift+KeyP'],
      picture_menu: ['shift+meta+KeyV'],
      back_to_start: ['meta+Period'],
      open_link: ['shift+meta+KeyO'],
      screenshot_subs: ['meta+KeyS'],
    },
  },
  {
    id: 'mpc',
    systems: ['win'],
    // The arrows jump MPC-HC's "medium" 5 s; its "large" 20 s has no key there, so it is our long
    // pair's length on our own J and L.
    behaviour: { clickOne: 'pause', clickTwo: 'fullscreen', wheel: 'volume', short: 5, long: 20, amplify: false },
    keys: {
      pause: ['Space'],
      seek_back: ['ArrowLeft'],
      seek_fwd: ['ArrowRight'],
      seek_start: ['Home'],
      frame_prev: ['ctrl+ArrowLeft'],
      frame_next: ['ctrl+ArrowRight'],
      chapter_prev: ['PageUp'],
      chapter_next: ['PageDown'],
      playlist_prev: ['ctrl+PageUp'],
      playlist_next: ['ctrl+PageDown'],
      speed_down: ['ctrl+ArrowDown'],
      speed_up: ['ctrl+ArrowUp'],
      speed_reset: ['ctrl+KeyR'],
      volume_up: ['ArrowUp'],
      volume_down: ['ArrowDown'],
      mute: ['ctrl+KeyM'],
      audio_delay_down: ['NumpadSubtract'],
      audio_delay_up: ['NumpadAdd'],
      sub_delay_down: ['F1'],
      sub_delay_up: ['F2'],
      subs_toggle: ['KeyW'],
      subs_next: ['KeyS'],
      subs_prev: ['shift+KeyS'],
      sub_scale_up: ['ctrl+NumpadAdd'],
      sub_scale_down: ['ctrl+NumpadSubtract'],
      fullscreen: ['alt+Enter'],
      info: ['ctrl+Digit3'],
      show_time: ['ctrl+KeyI'],
      open_settings: ['KeyO'],
      reset_zoom: ['Numpad5'],
      open_file: ['ctrl+KeyO'],
      back_to_start: ['Period', 'ctrl+KeyC'],
      quit: ['alt+KeyX'],
      screenshot: ['alt+KeyI'],
      // MPC-HC's Delete (moving the file to the bin) is left unbound like every preset's: removing
      // a file is a key the viewer binds on purpose (`keys.svelte.ts`), never one a preset brings.
    },
  },
  {
    id: 'youtube',
    systems: BOTH,
    behaviour: { clickOne: 'pause', clickTwo: 'fullscreen', wheel: 'volume', short: 5, long: 10, amplify: false },
    keys: {
      pause: ['KeyK', 'Space'],
      seek_back: ['ArrowLeft'],
      seek_fwd: ['ArrowRight'],
      seek_back_10: ['KeyJ'],
      seek_fwd_10: ['KeyL'],
      seek_start: ['Home'],
      seek_end: ['End'],
      frame_prev: ['Comma'],
      frame_next: ['Period'],
      chapter_prev: ['ctrl+ArrowLeft'],
      chapter_next: ['ctrl+ArrowRight'],
      playlist_prev: ['shift+KeyP'],
      playlist_next: ['shift+KeyN'],
      speed_down: ['shift+Comma'],
      speed_up: ['shift+Period'],
      volume_up: ['ArrowUp'],
      volume_down: ['ArrowDown'],
      mute: ['KeyM'],
      subs_toggle: ['KeyC'],
      fullscreen: ['KeyF'],
      mini: ['KeyI'],
    },
    keysMac: {
      pause: ['KeyK', 'Space'],
      seek_back: ['ArrowLeft'],
      seek_fwd: ['ArrowRight'],
      seek_back_10: ['KeyJ'],
      seek_fwd_10: ['KeyL'],
      seek_start: ['Home'],
      seek_end: ['End'],
      frame_prev: ['Comma'],
      frame_next: ['Period'],
      chapter_prev: ['alt+ArrowLeft'],
      chapter_next: ['alt+ArrowRight'],
      playlist_prev: ['shift+KeyP'],
      playlist_next: ['shift+KeyN'],
      speed_down: ['shift+Comma'],
      speed_up: ['shift+Period'],
      volume_up: ['ArrowUp'],
      volume_down: ['ArrowDown'],
      mute: ['KeyM'],
      subs_toggle: ['KeyC'],
      fullscreen: ['KeyF'],
      mini: ['KeyI'],
    },
  },
];

/** The built-in preset: no keys of its own, the built-in behaviour. */
const FRAME_PLAYER: Preset = { id: 'frameplayer', systems: BOTH, behaviour: {}, keys: {} };

export function presetById(id: string | null | undefined): Preset {
  return PRESETS.find((p) => p.id === id) ?? FRAME_PLAYER;
}

export function isPresetId(id: unknown): id is PresetId {
  return id === 'frameplayer' || PRESETS.some((p) => p.id === id);
}

/** The presets this system offers, Frame Player's own first. */
export function presetsFor(system: System): Preset[] {
  return [FRAME_PLAYER, ...PRESETS.filter((p) => p.systems.includes(system))];
}

/** Whether a preset is offered on this system (a stored one from the other system is not). */
export function offeredOn(id: string, system: System): boolean {
  return presetsFor(system).some((p) => p.id === id);
}

export function behaviourOf(id: string | null | undefined): Behaviour {
  return { ...BUILT_IN, ...presetById(id).behaviour };
}

/** The preset's own keys on this system; null for the built-in one. */
export function presetKeys(id: string | null | undefined, system: System): Keymap | null {
  const p = presetById(id);
  if (p.id === 'frameplayer') return null;
  return system === 'mac' && p.keysMac ? p.keysMac : p.keys;
}

/**
 * The defaults with a preset under them, in the table's order: an action the preset names gets the
 * preset's chords (those this system can deliver: `usable`), and every other keeps ours less the
 * chords the preset gave to something else. So our own actions keep their keys where the preset
 * leaves them free and are unbound where it does not — never silently dropped from the editor, which
 * lists every action whatever it holds.
 */
export function resolveKeys(
  builtIn: readonly (readonly [string, readonly string[]])[],
  preset: Keymap | null,
  usable: (chord: string) => boolean = () => true,
): Keymap {
  const out: Keymap = {};
  if (!preset) {
    for (const [id, chords] of builtIn) out[id] = [...chords];
    return out;
  }
  const taken = new Set<string>();
  for (const [id] of builtIn) {
    for (const c of preset[id] ?? []) if (usable(c)) taken.add(c);
  }
  for (const [id, chords] of builtIn) {
    const own = preset[id];
    out[id] = own ? [...new Set(own.filter(usable))] : chords.filter((c) => !taken.has(c));
  }
  return out;
}

/**
 * The behaviour after switching from one preset to another: a setting that still has the old
 * preset's value takes the new one's; one the viewer changed stays. Only the changes are returned.
 */
export function switchBehaviour(current: Behaviour, from: Behaviour, to: Behaviour): Partial<Behaviour> {
  const out: Partial<Behaviour> = {};
  for (const key of BEHAVIOUR_KEYS) {
    if (current[key] === from[key] && current[key] !== to[key]) (out as Record<string, unknown>)[key] = to[key];
  }
  return out;
}

/** The settings that differ from the preset's: the viewer's own. */
export function ownSettings(current: Behaviour, preset: Behaviour): (keyof Behaviour)[] {
  return BEHAVIOUR_KEYS.filter((key) => current[key] !== preset[key]);
}

/** A player found on this machine, as the host reports it (`$host/players`). */
export interface Found {
  id: string;
  installed: boolean;
  opensVideo: boolean;
}

/// Among installed players none of which opens video: the more particular choice first. IINA and mpv
/// are seldom installed by chance; VLC often is, "just in case".
const INSTALLED_ORDER: readonly PresetId[] = ['iina', 'mpv', 'mpc', 'vlc'];

/**
 * Which card onboarding selects first. Version 1's data found: version 1 (`'v1'`, the built-in preset
 * with the import). Else the player that opens video now, else the most particular one installed,
 * else this player's own. Only a preset offered on this system is ever suggested.
 */
export function suggest(found: readonly Found[], system: System, hasV1: boolean): PresetId | 'v1' {
  if (hasV1) return 'v1';
  const offered = (id: string): id is PresetId => id !== 'frameplayer' && offeredOn(id, system);
  const opening = found.find((f) => f.opensVideo && offered(f.id));
  if (opening) return opening.id as PresetId;
  for (const id of INSTALLED_ORDER) {
    if (offered(id) && found.some((f) => f.id === id && f.installed)) return id;
  }
  return 'frameplayer';
}

/**
 * The cards in their order: version 1 first where it is found, then the players found (the one
 * opening video first), then the rest as `PRESETS` lists them, and this player's own last — the
 * answer of somebody who has no habit to keep.
 */
export function cardOrder(found: readonly Found[], system: System, hasV1: boolean): (PresetId | 'v1')[] {
  const offered = presetsFor(system)
    .map((p) => p.id)
    .filter((id) => id !== 'frameplayer');
  const rank = (id: string) => {
    const f = found.find((x) => x.id === id);
    if (!f) return 2;
    return f.opensVideo ? 0 : 1;
  };
  const players = [...offered].sort((a, b) => rank(a) - rank(b));
  return [...(hasV1 ? (['v1'] as const) : []), ...players, 'frameplayer'];
}

/**
 * Version 1's values for the settings a preset sets, from its stored entries (`importV1.data`): the
 * card for version 1 is this player's own preset with these on top, so the Habits step after it
 * shows what the import will bring. Only what is valid is taken; the import itself (`merge.ts`)
 * decides what is written.
 */
export function behaviourFromV1(entries: Readonly<Record<string, string>>): Partial<Behaviour> {
  const out: Partial<Behaviour> = {};
  const json = (key: string): Record<string, unknown> => {
    try {
      const v: unknown = JSON.parse(entries[`frameplayer.${key}`] ?? 'null');
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const win = json('window');
  if (win.clickOne === 'pause' || win.clickOne === 'fullscreen' || win.clickOne === 'none') out.clickOne = win.clickOne;
  if (win.clickTwo === 'fullscreen' || win.clickTwo === 'none') out.clickTwo = win.clickTwo;
  // Older version 1 records keep one `videoClick`: read as the import reads it (`merge.ts`).
  if (win.clickOne === undefined && win.clickTwo === undefined) {
    if (win.videoClick === 'pause') Object.assign(out, { clickOne: 'pause', clickTwo: 'none' });
    else if (win.videoClick === 'fullscreen') Object.assign(out, { clickOne: 'none', clickTwo: 'none' });
  }
  const seek = json('seek');
  if (seek.wheel === 'volume' || seek.wheel === 'seek' || seek.wheel === 'zoom') out.wheel = seek.wheel;
  const step = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 600 ? v : undefined);
  if (step(seek.short)) out.short = step(seek.short);
  if (step(seek.long)) out.long = step(seek.long);
  const amplify = entries['frameplayer.amplify'];
  if (amplify === 'on' || amplify === 'off') out.amplify = amplify === 'on';
  return out;
}

/**
 * Version 1's entries without the settings a preset sets: by the time the import runs they are
 * already on screen (the version 1 card wrote them) and the viewer may have changed them in Habits
 * since. The import would take a value equal to this player's default for one not chosen and put
 * version 1's back (`merge.ts`, `takeFields`), so they do not go to it.
 */
export function withoutBehaviour(entries: Readonly<Record<string, string>>): Record<string, string> {
  const out = { ...entries };
  const strip = (key: string, fields: string[]) => {
    const raw = out[`frameplayer.${key}`];
    if (raw === undefined) return;
    try {
      const v: unknown = JSON.parse(raw);
      if (!v || typeof v !== 'object' || Array.isArray(v)) return;
      const rest = { ...(v as Record<string, unknown>) };
      for (const f of fields) delete rest[f];
      out[`frameplayer.${key}`] = JSON.stringify(rest);
    } catch {
      // Not something the import can read either.
    }
  };
  strip('window', ['clickOne', 'clickTwo', 'videoClick']);
  strip('seek', ['wheel', 'short', 'long']);
  delete out['frameplayer.amplify'];
  return out;
}

/** The players' own names, which no language translates. Version 1's card is `v1`. */
export const PLAYER_NAMES: Record<PresetId | 'v1', string> = {
  v1: 'Frame Player 1',
  frameplayer: 'Frame Player',
  mpv: 'mpv',
  vlc: 'VLC',
  iina: 'IINA',
  mpc: 'MPC-HC',
  youtube: 'YouTube',
};
