/**
 * Player key bindings: an action is a row in `ACTIONS`, and everything that shows a hotkey reads
 * the same table (docs/rules/frontend.md).
 *
 * Bindings are on `e.code`, the physical key, so they work in any keyboard layout. Labels are
 * US-QWERTY on both platforms: `navigator.keyboard.getLayoutMap()` has no WebKit implementation. A
 * modifier makes another action, not a flag of the same one, or neither the editor nor the conflict
 * check could tell them apart.
 */

import { t, type MessageKey } from './i18n.svelte';
import { IS_MAC } from './platform';
import { storedPreset } from './preset-choice';
import { presetKeys, resolveKeys, type Keymap, type PresetId } from './presets';
import { seekSteps } from './seek-steps.svelte';

export type ActionId =
  | 'pause'
  | 'seek_back'
  | 'seek_fwd'
  | 'seek_back_precise'
  | 'seek_fwd_precise'
  | 'seek_back_10'
  | 'seek_fwd_10'
  | 'seek_start'
  | 'seek_end'
  | 'undo'
  | 'redo'
  | 'frame_prev'
  | 'frame_next'
  | 'chapter_prev'
  | 'chapter_next'
  | 'playlist_prev'
  | 'playlist_next'
  | 'speed_down'
  | 'speed_up'
  | 'speed_reset'
  | 'speed_hold'
  | 'loop'
  | 'ab_loop'
  | 'ab_clear'
  | 'volume_up'
  | 'volume_down'
  | 'mute'
  | 'normalize'
  | 'audio_delay_down'
  | 'audio_delay_up'
  | 'sub_delay_down'
  | 'sub_delay_up'
  | 'subs_toggle'
  | 'subs_next'
  | 'subs_prev'
  | 'subs2_toggle'
  | 'sub_scale_up'
  | 'sub_scale_down'
  | 'fullscreen'
  | 'mini'
  | 'info'
  | 'show_time'
  | 'open_settings'
  | 'reset_zoom'
  | 'win_fit'
  | 'picture_menu'
  | 'brightness_down'
  | 'brightness_up'
  | 'contrast_down'
  | 'contrast_up'
  | 'saturation_down'
  | 'saturation_up'
  | 'gamma_down'
  | 'gamma_up'
  | 'hue_down'
  | 'hue_up'
  | 'adjust_reset'
  | 'upscale_cycle'
  | 'open_file'
  | 'back_to_start'
  | 'quit'
  | 'open_link'
  | 'screenshot'
  | 'screenshot_subs'
  | 'copy_frame'
  | 'trash_file';

export type ActionGroup = 'playback' | 'seek' | 'audio' | 'subs' | 'view' | 'picture' | 'file';

export interface ActionDef {
  id: ActionId;
  group: ActionGroup;
  /** More than one only where a second is idiomatic (J/K/L). */
  def: string[];
  /** Replaces `def` on macOS. */
  defMac?: string[];
  /** Holding the key must not re-fire this. */
  noRepeat?: boolean;
  /** Raises a popup of its own: do not also wake the OSC. */
  quiet?: boolean;
  /**
   * The chord the macOS menu bar has for this action (`app_menu.m`). Not editable here; listed so
   * the editor does not look as though it is missing.
   */
  menuMac?: string;
  /** A line the editor prints under the row. */
  note?: MessageKey;
}

/**
 * In the editor's order, which is also the tie-break when two actions claim one chord (a
 * hand-edited localStorage entry).
 */
export const ACTIONS: ActionDef[] = [
  // Playback
  { id: 'pause', group: 'playback', def: ['Space', 'KeyK'], noRepeat: true },
  { id: 'speed_down', group: 'playback', def: ['BracketLeft'] },
  { id: 'speed_up', group: 'playback', def: ['BracketRight'] },
  // VLC's key for it.
  { id: 'speed_reset', group: 'playback', def: ['Equal'], noRepeat: true },
  // The one action with a release: `onKeyup` ends it.
  { id: 'speed_hold', group: 'playback', def: ['Backslash'], noRepeat: true, quiet: true },
  { id: 'loop', group: 'playback', def: ['shift+KeyL'], noRepeat: true, quiet: true },
  { id: 'ab_loop', group: 'playback', def: ['KeyA'], noRepeat: true },
  { id: 'ab_clear', group: 'playback', def: ['shift+KeyA'], noRepeat: true },
  { id: 'playlist_prev', group: 'playback', def: ['PageUp'], noRepeat: true },
  { id: 'playlist_next', group: 'playback', def: ['PageDown'], noRepeat: true },

  // Seeking
  { id: 'seek_back', group: 'seek', def: ['ArrowLeft'], quiet: true },
  { id: 'seek_fwd', group: 'seek', def: ['ArrowRight'], quiet: true },
  { id: 'seek_back_precise', group: 'seek', def: ['shift+ArrowLeft'], quiet: true },
  { id: 'seek_fwd_precise', group: 'seek', def: ['shift+ArrowRight'], quiet: true },
  { id: 'seek_back_10', group: 'seek', def: ['KeyJ'], quiet: true },
  { id: 'seek_fwd_10', group: 'seek', def: ['KeyL'], quiet: true },
  { id: 'seek_start', group: 'seek', def: ['Home'], quiet: true },
  { id: 'seek_end', group: 'seek', def: ['End'], quiet: true },
  // One press, one step: a held key would run through films.
  { id: 'undo', group: 'seek', def: ['ctrl+KeyZ'], defMac: ['meta+KeyZ'], noRepeat: true, quiet: true },
  {
    id: 'redo',
    group: 'seek',
    def: ['ctrl+shift+KeyZ', 'ctrl+KeyY'],
    defMac: ['shift+meta+KeyZ'],
    noRepeat: true,
    quiet: true,
  },
  { id: 'frame_prev', group: 'seek', def: ['Comma'], quiet: true },
  { id: 'frame_next', group: 'seek', def: ['Period'], quiet: true },
  {
    id: 'chapter_prev',
    group: 'seek',
    def: ['ctrl+ArrowLeft'],
    defMac: ['ctrl+meta+ArrowLeft'],
    noRepeat: true,
    quiet: true,
  },
  {
    id: 'chapter_next',
    group: 'seek',
    def: ['ctrl+ArrowRight'],
    defMac: ['ctrl+meta+ArrowRight'],
    noRepeat: true,
    quiet: true,
  },

  // Audio
  { id: 'volume_up', group: 'audio', def: ['ArrowUp'], quiet: true },
  { id: 'volume_down', group: 'audio', def: ['ArrowDown'], quiet: true },
  { id: 'mute', group: 'audio', def: ['KeyM'], noRepeat: true },
  { id: 'normalize', group: 'audio', def: ['KeyN'], noRepeat: true, quiet: true },
  { id: 'audio_delay_down', group: 'audio', def: ['ctrl+Minus'], quiet: true },
  { id: 'audio_delay_up', group: 'audio', def: ['ctrl+Equal'], quiet: true },

  // Subtitles
  { id: 'sub_delay_down', group: 'subs', def: ['KeyZ'], quiet: true },
  { id: 'sub_delay_up', group: 'subs', def: ['shift+KeyZ'], quiet: true },
  // V and Shift+V as in VLC: on/off, and round the tracks with "off" as one step.
  { id: 'subs_toggle', group: 'subs', def: ['KeyV'], noRepeat: true, quiet: true },
  { id: 'subs_next', group: 'subs', def: ['shift+KeyV'], quiet: true },
  { id: 'subs_prev', group: 'subs', def: [], quiet: true },
  // The second line hidden without forgetting its track.
  { id: 'subs2_toggle', group: 'subs', def: ['alt+KeyV'], noRepeat: true, quiet: true },
  { id: 'sub_scale_up', group: 'subs', def: [], quiet: true },
  { id: 'sub_scale_down', group: 'subs', def: [], quiet: true },

  // View
  { id: 'fullscreen', group: 'view', def: ['KeyF'], noRepeat: true, menuMac: 'ctrl+meta+KeyF' },
  { id: 'mini', group: 'view', def: ['KeyP'], noRepeat: true, menuMac: 'shift+meta+KeyM' },
  { id: 'info', group: 'view', def: ['KeyI'], noRepeat: true, menuMac: 'meta+KeyI' },
  // The position and what is left, in real time at the current speed. T as in VLC.
  { id: 'show_time', group: 'view', def: ['KeyT'], noRepeat: true, quiet: true },
  { id: 'open_settings', group: 'view', def: ['ctrl+Comma'], defMac: [], noRepeat: true, menuMac: 'meta+Comma' },
  { id: 'reset_zoom', group: 'view', def: ['ctrl+Digit0'], quiet: true },
  // The window keeps the video's shape, on or off.
  { id: 'win_fit', group: 'view', def: [], noRepeat: true, quiet: true },
  // Of the picture's keys only the panel has a default: mpv's own (1–8) are the digit jumps here.
  { id: 'picture_menu', group: 'picture', def: ['KeyC'], noRepeat: true },
  { id: 'brightness_down', group: 'picture', def: [], quiet: true },
  { id: 'brightness_up', group: 'picture', def: [], quiet: true },
  { id: 'contrast_down', group: 'picture', def: [], quiet: true },
  { id: 'contrast_up', group: 'picture', def: [], quiet: true },
  { id: 'saturation_down', group: 'picture', def: [], quiet: true },
  { id: 'saturation_up', group: 'picture', def: [], quiet: true },
  { id: 'gamma_down', group: 'picture', def: [], quiet: true },
  { id: 'gamma_up', group: 'picture', def: [], quiet: true },
  { id: 'hue_down', group: 'picture', def: [], quiet: true },
  { id: 'hue_up', group: 'picture', def: [], quiet: true },
  { id: 'adjust_reset', group: 'picture', def: [], noRepeat: true, quiet: true },
  { id: 'upscale_cycle', group: 'picture', def: [], noRepeat: true, quiet: true },

  // File and frames
  { id: 'open_file', group: 'file', def: ['KeyO'], noRepeat: true, menuMac: 'meta+KeyO' },
  // On macOS ⌘W is the menu's Close Window.
  { id: 'back_to_start', group: 'file', def: ['ctrl+KeyW'], defMac: [], noRepeat: true },
  { id: 'quit', group: 'file', def: ['ctrl+KeyQ'], defMac: [], noRepeat: true, menuMac: 'meta+KeyQ' },
  {
    id: 'open_link',
    group: 'file',
    def: ['ctrl+KeyL'],
    // ⌘L is the menu's, which delivers it; the default is there so the hint reads what works.
    defMac: ['meta+KeyL'],
    quiet: true,
  },
  { id: 'screenshot', group: 'file', def: ['KeyS'], noRepeat: true },
  { id: 'screenshot_subs', group: 'file', def: ['shift+KeyS'], noRepeat: true },
  // Deliberately absent from the menu, which would swallow it.
  { id: 'copy_frame', group: 'file', def: ['ctrl+KeyC'], defMac: ['meta+KeyC'], noRepeat: true },
  // Unbound on purpose: nobody should remove a file by a stray press. Not `quiet`: the OSD that
  // names the file is the only receipt.
  {
    id: 'trash_file',
    group: 'file',
    def: [],
    noRepeat: true,
    note: IS_MAC ? 'keys.trash_file_note_mac' : 'keys.trash_file_note_win',
  },
];

export const GROUP_ORDER: ActionGroup[] = ['playback', 'seek', 'audio', 'subs', 'view', 'picture', 'file'];

const BY_ID = new Map(ACTIONS.map((a) => [a.id, a]));

const BUILT_IN_CHORDS = ACTIONS.map((def) => [def.id, IS_MAC && def.defMac ? def.defMac : def.def] as const);

// ---------------------------------------------------------------------------
// Chords
// ---------------------------------------------------------------------------

/**
 * A chord is `ctrl+alt+shift+meta+<code>`, only the modifiers held, always in that order, so it can
 * be compared and used as a map key.
 */
export function chordOf(e: KeyboardEvent): string {
  let mods = '';
  if (e.ctrlKey) mods += 'ctrl+';
  if (e.altKey) mods += 'alt+';
  if (e.shiftKey) mods += 'shift+';
  if (e.metaKey) mods += 'meta+';
  return mods + e.code;
}

export function codeOf(chord: string): string {
  return chord.slice(chord.lastIndexOf('+') + 1);
}

/** Pressing a modifier on its own is not a chord: the recorder waits. */
export function isModifierCode(code: string): boolean {
  return (
    code === 'ShiftLeft' ||
    code === 'ShiftRight' ||
    code === 'ControlLeft' ||
    code === 'ControlRight' ||
    code === 'AltLeft' ||
    code === 'AltRight' ||
    code === 'MetaLeft' ||
    code === 'MetaRight' ||
    code === 'CapsLock'
  );
}

/** US-QWERTY labels for the keys that are not simply their own letter or digit. */
const LABELS: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  IntlBackslash: '\\',
  IntlRo: '\\',
  IntlYen: '¥',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num −',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
  NumpadEnter: IS_MAC ? '⌤' : 'Num Enter',
};

/** Keys Apple prints as a glyph and Windows prints as a word. */
const PLATFORM_LABELS: Record<string, [mac: string, win: string]> = {
  Enter: ['⏎', 'Enter'],
  Escape: ['⎋', 'Esc'],
  Backspace: ['⌫', 'Backspace'],
  Delete: ['⌦', 'Del'],
  Tab: ['⇥', 'Tab'],
  Home: ['↖', 'Home'],
  End: ['↘', 'End'],
  PageUp: ['⇞', 'PgUp'],
  PageDown: ['⇟', 'PgDn'],
};

export function keyLabel(code: string): string {
  if (code === 'Space') return t('key.space');
  const platform = PLATFORM_LABELS[code];
  if (platform) return IS_MAC ? platform[0] : platform[1];
  const label = LABELS[code];
  if (label) return label;
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

/**
 * A chord as the user reads it: Apple's glyphs in Apple's order (⌃⌥⇧⌘) on macOS, `+`-joined words
 * elsewhere.
 */
export function chordLabel(chord: string): string {
  const code = codeOf(chord);
  const has = (m: string) => chord.includes(`${m}+`);
  if (IS_MAC) {
    let out = '';
    if (has('ctrl')) out += '⌃';
    if (has('alt')) out += '⌥';
    if (has('shift')) out += '⇧';
    if (has('meta')) out += '⌘';
    return out + keyLabel(code);
  }
  const parts: string[] = [];
  if (has('ctrl')) parts.push('Ctrl');
  if (has('alt')) parts.push('Alt');
  if (has('shift')) parts.push('Shift');
  if (has('meta')) parts.push('Win');
  parts.push(keyLabel(code));
  return parts.join('+');
}

// ---------------------------------------------------------------------------
// What the editor may not take
// ---------------------------------------------------------------------------

/**
 * Chords the macOS menu bar owns: the host's items (`app_menu.m`, keep in sync), the engine's own,
 * and the editing chords text fields take. A binding here would leave the menu's item without its
 * shortcut. Cmd+Z is not among them: there is no Edit menu.
 */
const MAC_MENU_ACCELERATORS = new Set([
  'meta+Comma',
  'meta+KeyH',
  'alt+meta+KeyH',
  'meta+KeyQ',
  'meta+KeyO',
  'meta+KeyL',
  'meta+KeyI',
  'meta+KeyW',
  'meta+KeyM',
  'meta+KeyX',
  'meta+KeyV',
  'meta+KeyA',
  'ctrl+meta+KeyF',
  'shift+meta+KeyM',
  'meta+Digit1',
  'meta+Digit2',
  'meta+Digit3',
]);

export function isMenuAccelerator(chord: string): boolean {
  return IS_MAC && MAC_MENU_ACCELERATORS.has(chord);
}

/**
 * Chords the player will not hand over.
 * - `digits`: a bare 0–9 jumps to that tenth of the file, one action over ten keys.
 * - `contextual`: Escape unwinds whatever is open, Enter takes what is offered.
 * - `menu`: see `MAC_MENU_ACCELERATORS`.
 */
export type ReservedReason = 'digits' | 'contextual' | 'menu';

export function reservedReason(chord: string): ReservedReason | null {
  const code = codeOf(chord);
  if (chord === code && /^Digit[0-9]$/.test(code)) return 'digits';
  if (chord === code && (code === 'Escape' || code === 'Enter' || code === 'NumpadEnter'))
    return 'contextual';
  if (code === 'Tab') return 'contextual';
  if (isMenuAccelerator(chord)) return 'menu';
  return null;
}

export function isDigitJump(e: KeyboardEvent): boolean {
  return (
    !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && /^Digit[0-9]$/.test(e.code)
  );
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'frameplayer.keys';

/**
 * Only what the user changed: a full snapshot would freeze this build's defaults into every
 * profile.
 */
type Overrides = Partial<Record<ActionId, string[]>>;

function load(): Overrides {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Overrides = {};
    for (const [id, chords] of Object.entries(parsed as Record<string, unknown>)) {
      if (!BY_ID.has(id as ActionId)) continue;
      if (!Array.isArray(chords)) continue;
      // Deduplicated: the editor keys its badges by the chord, and Svelte throws on a duplicate
      // key.
      const clean = new Set(
        chords.filter((c): c is string => typeof c === 'string' && c.length > 0),
      );
      out[id as ActionId] = [...clean];
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * The defaults with the chosen preset over them (`presets.ts`, `resolveKeys`). A chord this system
 * cannot deliver (a macOS menu's, a bare digit) is not taken from a preset.
 */
function presetBase(id: PresetId): Keymap {
  return resolveKeys(BUILT_IN_CHORDS, presetKeys(id, IS_MAC ? 'mac' : 'win'), (chord) => !reservedReason(chord));
}

class KeyBindings {
  overrides = $state<Overrides>(load());
  base = $state<Keymap>(presetBase(storedPreset()));

  /**
   * Every action's chords now: the viewer's own, else the default less the chords the viewer gave
   * to another action. A default can change under an override (a preset chosen later), and the
   * viewer's choice wins the chord.
   */
  chords = $derived.by(() => {
    const held = new Set(Object.values(this.overrides).flat());
    const out = {} as Record<ActionId, string[]>;
    for (const def of ACTIONS) {
      out[def.id] = this.overrides[def.id] ?? (this.base[def.id] ?? []).filter((c) => !held.has(c));
    }
    return out;
  });

  /**
   * chord → action, built once per change. Table order wins a duplicate, which only a hand-edited
   * store has.
   */
  map = $derived.by(() => {
    const out = new Map<string, ActionId>();
    for (const def of ACTIONS) {
      for (const chord of this.chords[def.id]) {
        if (!out.has(chord)) out.set(chord, def.id);
      }
    }
    return out;
  });
}

const state = new KeyBindings();

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.overrides));
  } catch {
    // not kept past this run
  }
}

export function chordsOf(id: ActionId): string[] {
  return state.chords[id] ?? [];
}

/**
 * The defaults become the preset's (`presets.svelte.ts`). The viewer's own bindings stay on top.
 */
export function setKeyPreset(id: PresetId) {
  state.base = presetBase(id);
}

/** The default is this build's, or the chosen preset's. */
export function isCustom(id: ActionId): boolean {
  return id in state.overrides;
}

/** Which action a chord runs, if any. */
export function actionFor(chord: string): ActionDef | null {
  const id = state.map.get(chord);
  return id ? (BY_ID.get(id) ?? null) : null;
}

/** For the editor's conflict line. */
export function holderOf(chord: string): ActionId | null {
  return state.map.get(chord) ?? null;
}

/**
 * Typed rather than cast: `keys.${ActionId}` compiles only while the dictionary names every action.
 */
export function actionLabel(id: ActionId): string {
  // The Trash is the Recycle Bin on Windows.
  if (id === 'trash_file' && !IS_MAC) return t('keys.trash_file_win');
  // The two seek pairs jump as far as the settings say.
  if (id === 'seek_back' || id === 'seek_fwd') return t(`keys.${id}`, { s: seekSteps.short });
  if (id === 'seek_back_10' || id === 'seek_fwd_10') return t(`keys.${id}`, { s: seekSteps.long });
  const key: MessageKey = `keys.${id}`;
  return t(key);
}

/**
 * Whether a row of the editor answers the search field: by its name, its group's name or a key it
 * is on. An empty query matches everything.
 */
export function actionMatches(id: ActionId, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const def = BY_ID.get(id);
  if (!def) return false;
  if (actionLabel(id).toLowerCase().includes(q)) return true;
  if (t(`kgroup.${def.group}`).toLowerCase().includes(q)) return true;
  const chords = [...chordsOf(id), ...(IS_MAC && def.menuMac ? [def.menuMac] : [])];
  return chords.some((c) => chordLabel(c).toLowerCase().includes(q));
}

/**
 * Give a chord to an action, taking it off whoever had it. Returns the action it was taken from, so
 * the editor can say so.
 */
export function assign(id: ActionId, chord: string): ActionId | null {
  const previous = state.map.get(chord) ?? null;
  const next: Overrides = { ...state.overrides };
  // From every other action, not only the one `map` names: in a hand-edited store two can hold one
  // chord, and the other row would go on showing it.
  for (const def of ACTIONS) {
    if (def.id === id) continue;
    const held = chordsOf(def.id);
    if (held.includes(chord)) next[def.id] = held.filter((c) => c !== chord);
  }
  const own = chordsOf(id);
  next[id] = own.includes(chord) ? own : [...own, chord];
  state.overrides = next;
  persist();
  return previous === id ? null : previous;
}

export function unassign(id: ActionId, chord: string) {
  state.overrides = { ...state.overrides, [id]: chordsOf(id).filter((c) => c !== chord) };
  persist();
}

export function resetAction(id: ActionId) {
  const next: Overrides = { ...state.overrides };
  delete next[id];
  state.overrides = next;
  persist();
}

export function resetAll() {
  state.overrides = {};
  persist();
}

export function customCount(): number {
  return Object.keys(state.overrides).length;
}

export function hasCustomBindings(): boolean {
  return Object.keys(state.overrides).length > 0;
}

/** The hotkey to advertise for an action: its first chord, or an empty string. */
export function hint(id: ActionId): string {
  const [first] = chordsOf(id);
  return first ? chordLabel(first) : '';
}

/**
 * Two opposite actions as one badge: `⌃⌘←/→`. Only while the two chords share their modifiers;
 * otherwise both are spelled out.
 */
export function hintPair(a: ActionId, b: ActionId): string {
  const [first] = chordsOf(a);
  const [second] = chordsOf(b);
  if (!first || !second) return hint(a) || hint(b);
  const modsA = first.slice(0, first.lastIndexOf('+') + 1);
  const modsB = second.slice(0, second.lastIndexOf('+') + 1);
  if (modsA !== modsB) return `${chordLabel(first)} / ${chordLabel(second)}`;
  return `${chordLabel(first)}/${keyLabel(codeOf(second))}`;
}

/**
 * A label with its current hotkey after it, for tooltips; the bare label when the action is
 * unbound.
 */
export function withKey(label: string, id: ActionId): string {
  const key = hint(id);
  return key ? t('osc.with_key', { label, key }) : label;
}
