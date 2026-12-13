/**
 * What a plugin shows: it describes, the player draws.
 *
 * A plugin has no element, no style and no pixel of the page. It answers a request for a view with
 * data in one of a few shapes (shelves of cards, a grid, a list, a title's page, a form, a message), and
 * the player draws that with its own components, in its own look and language. `cleanView` is the
 * only way such data reaches a component: it copies out the fields it knows, each cut to a length
 * and a count, drops a picture whose address the plugin may not reach, and turns a kind it does not
 * know into `unsupported` (a view from a newer plugin, said as such rather than drawn wrong).
 * Nothing of the plugin's own object survives it, so a component never reads a field nobody checked.
 *
 * Pure.
 */
import { mayReach, type Access } from './origin';

/** Where a view lives, in the plugin's own words: the player keeps the stack and hands them back. */
export type Route = string;

/** What a press asks of the plugin: `fp.register({ action })` is called with it. */
export interface ActionRef {
  id: string;
  data: unknown;
}

/** A press goes somewhere (`route`) or asks the plugin for something (`action`); neither: it is not pressable. */
export interface Target {
  route?: Route;
  action?: ActionRef;
}

export type Shape = 'poster' | 'wide';

/** How a value reads on its own scale: the player's colour for it. */
export type Tone = 'good' | 'fair' | 'poor';

/** A short value over a picture's top-right corner: a score. */
export interface Corner {
  text: string;
  tone: Tone | null;
}

export interface Card extends Target {
  title: string;
  subtitle: string;
  image: string | null;
  /** How far it is watched, 0 to 1; null for no line. */
  progress: number | null;
  /** A few characters over the picture's corner: an unwatched count, a year. */
  badge: string;
  /** Over the picture's top-right corner, where the plugin gives one. */
  corner?: Corner;
  watched: boolean;
}

export interface Shelf {
  title: string;
  shape: Shape;
  items: Card[];
  /** The whole list this shelf is the start of. */
  more: Route | null;
  /** How many cards it shows before "All" (in whole rows); null for one row. */
  limit: number | null;
}

export interface Button {
  label: string;
  action: ActionRef;
  style: 'primary' | 'plain' | 'danger';
}

export interface Choice {
  value: string;
  label: string;
}

/** A choice the viewer makes on a page (a soundtrack, subtitles); its value goes with every action of the view. */
export interface Picker {
  id: string;
  label: string;
  value: string;
  options: Choice[];
}

/** A way to another page of the same thing (a series' seasons): pressed, it takes the page's place. */
export interface TabLink {
  label: string;
  route: Route;
  selected: boolean;
}

/** A row of a list under a title (an episode). */
export interface Row extends Target {
  title: string;
  subtitle: string;
  text: string;
  image: string | null;
  progress: number | null;
  watched: boolean;
}

/** Something known of a list's entry that has a name: a score somewhere, a count. */
export interface Fact {
  label: string;
  /** Never empty: a fact whose value is not known is not drawn at all. */
  value: string;
  /** How the value reads on its own scale, where the plugin says: the player's colour for it. */
  tone: Tone | null;
}

/** An entry of a list: a title with its picture and what is known of it, one under another. */
export interface Entry extends Target {
  title: string;
  subtitle: string;
  /** Lines of plain facts under the title (the genres and the length; where it is from and by whom). */
  lines: string[];
  facts: Fact[];
  image: string | null;
  progress: number | null;
  badge: string;
  /** Drawn only when the list is drawn as cards: a row says it among its facts. */
  corner?: Corner;
  watched: boolean;
}

export type FieldType = 'text' | 'password' | 'address' | 'switch' | 'select' | 'note' | 'code';

export interface Field {
  id: string;
  type: FieldType;
  label: string;
  /** A switch's is `'true'` or `'false'`. */
  value: string;
  placeholder: string;
  hint: string;
  options: Choice[];
}

export type View =
  | { kind: 'shelves'; title: string; shelves: Shelf[] }
  | { kind: 'grid'; title: string; shape: Shape; items: Card[]; more: Route | null }
  /** Entries one under another, each with more said of it than a card holds. `numbered`: each shows its place. */
  | { kind: 'list'; title: string; numbered: boolean; items: Entry[]; more: Route | null }
  | {
      kind: 'detail';
      title: string;
      subtitle: string;
      meta: string[];
      overview: string;
      poster: string | null;
      backdrop: string | null;
      progress: number | null;
      buttons: Button[];
      pickers: Picker[];
      tabs: TabLink[];
      rowsTitle: string;
      rows: Row[];
      shelves: Shelf[];
    }
  | { kind: 'form'; title: string; text: string; fields: Field[]; buttons: Button[]; error: string }
  | { kind: 'message'; title: string; text: string; buttons: Button[] }
  /** A kind this player does not draw: a plugin written for a later one. */
  | { kind: 'unsupported'; was: string };

/** What the plugin answers an action with: where to go, or what to show instead. */
export interface ActionResult {
  navigate: Route | null;
  replace: Route | null;
  back: boolean;
  refresh: boolean;
  view: View | null;
  toast: string;
}

const MAX = {
  route: 512,
  title: 200,
  text: 2000,
  overview: 4000,
  badge: 12,
  url: 2000,
  shelves: 30,
  cards: 200,
  rows: 500,
  buttons: 6,
  fields: 20,
  options: 200,
  meta: 8,
  lines: 4,
  facts: 6,
  tabs: 60,
  pickers: 6,
  data: 4096,
} as const;

type Raw = Record<string, unknown>;

const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Text without what a line of the interface cannot carry: control characters, and anything past `max`. */
function str(v: unknown, max: number, multiline = false): string {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const strip = multiline ? /[\u0000-\u0009\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g;
  return String(v).replace(strip, multiline ? '' : ' ').slice(0, max);
}

function list<T>(v: unknown, max: number, each: (item: unknown) => T | null): T[] {
  if (!Array.isArray(v)) return [];
  const out: T[] = [];
  for (const item of v) {
    if (out.length >= max) break;
    const cleaned = each(item);
    if (cleaned !== null) out.push(cleaned);
  }
  return out;
}

function route(v: unknown): Route | null {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX.route ? v : null;
}

function action(v: unknown): ActionRef | null {
  if (!isObject(v)) return null;
  const id = str(v.id, 64);
  if (!id) return null;
  // The data is the plugin's own and goes back to it as it came: only its size is the player's concern.
  let data: unknown = v.data ?? null;
  try {
    if (JSON.stringify(data).length > MAX.data) data = null;
  } catch {
    data = null;
  }
  return { id, data };
}

function target(v: Raw): Target {
  const r = route(v.route);
  if (r) return { route: r };
  const a = action(v.action);
  return a ? { action: a } : {};
}

const tone = (v: unknown): Tone | null => (v === 'good' || v === 'fair' || v === 'poor' ? v : null);

/** A corner's value, or nothing to put in the object: a few characters, with how they read. */
function corner(v: unknown): { corner: Corner } | Record<string, never> {
  if (!isObject(v)) return {};
  const text = str(v.text, 8).trim();
  return text ? { corner: { text, tone: tone(v.tone) } } : {};
}

const progress = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
const shape = (v: unknown): Shape => (v === 'wide' ? 'wide' : 'poster');

function choice(v: unknown): Choice | null {
  if (!isObject(v)) return null;
  const label = str(v.label, MAX.title);
  return label ? { value: str(v.value, 200), label } : null;
}

export function cleanerFor(access: Access) {
  const image = (v: unknown): string | null => (typeof v === 'string' && v.length <= MAX.url && mayReach(access, v) ? v : null);

  const card = (v: unknown): Card | null => {
    if (!isObject(v)) return null;
    const title = str(v.title, MAX.title);
    if (!title) return null;
    return {
      title,
      subtitle: str(v.subtitle, MAX.title),
      image: image(v.image),
      progress: progress(v.progress),
      badge: str(v.badge, MAX.badge),
      ...corner(v.corner),
      watched: v.watched === true,
      ...target(v),
    };
  };

  const shelf = (v: unknown): Shelf | null => {
    if (!isObject(v)) return null;
    const items = list(v.items, MAX.cards, card);
    if (!items.length) return null;
    const limit = typeof v.limit === 'number' && Number.isInteger(v.limit) && v.limit >= 1 ? Math.min(v.limit, MAX.cards) : null;
    return { title: str(v.title, MAX.title), shape: shape(v.shape), items, more: route(v.more), limit };
  };

  const button = (v: unknown): Button | null => {
    if (!isObject(v)) return null;
    const label = str(v.label, 60);
    const act = action(v.action);
    if (!label || !act) return null;
    return { label, action: act, style: v.style === 'primary' || v.style === 'danger' ? v.style : 'plain' };
  };

  const row = (v: unknown): Row | null => {
    if (!isObject(v)) return null;
    const title = str(v.title, MAX.title);
    if (!title) return null;
    return {
      title,
      subtitle: str(v.subtitle, MAX.title),
      text: str(v.text, MAX.text, true),
      image: image(v.image),
      progress: progress(v.progress),
      watched: v.watched === true,
      ...target(v),
    };
  };

  const fact = (v: unknown): Fact | null => {
    if (!isObject(v)) return null;
    const label = str(v.label, 40);
    const value = str(v.value, 24).trim();
    if (!label || !value) return null;
    return { label, value, tone: tone(v.tone) };
  };

  const entry = (v: unknown): Entry | null => {
    if (!isObject(v)) return null;
    const title = str(v.title, MAX.title);
    if (!title) return null;
    return {
      title,
      subtitle: str(v.subtitle, MAX.title),
      lines: list(v.lines, MAX.lines, (l) => str(l, MAX.title) || null),
      facts: list(v.facts, MAX.facts, fact),
      image: image(v.image),
      progress: progress(v.progress),
      badge: str(v.badge, MAX.badge),
      ...corner(v.corner),
      watched: v.watched === true,
      ...target(v),
    };
  };

  const picker = (v: unknown): Picker | null => {
    if (!isObject(v)) return null;
    const id = str(v.id, 64);
    const options = list(v.options, MAX.options, choice);
    if (!id || !options.length) return null;
    const value = str(v.value, 200);
    return { id, label: str(v.label, MAX.title), value: options.some((o) => o.value === value) ? value : options[0].value, options };
  };

  const tab = (v: unknown): TabLink | null => {
    if (!isObject(v)) return null;
    const label = str(v.label, 60);
    const r = route(v.route);
    return label && r ? { label, route: r, selected: v.selected === true } : null;
  };

  const FIELD_TYPES: readonly FieldType[] = ['text', 'password', 'address', 'switch', 'select', 'note', 'code'];
  const field = (v: unknown): Field | null => {
    if (!isObject(v)) return null;
    const type = FIELD_TYPES.find((t) => t === v.type);
    const id = str(v.id, 64);
    if (!type || !id) return null;
    const options = type === 'select' ? list(v.options, MAX.options, choice) : [];
    if (type === 'select' && !options.length) return null;
    const value = type === 'switch' ? String(v.value === true || v.value === 'true') : str(v.value, MAX.text, type === 'note');
    return { id, type, label: str(v.label, MAX.title), value, placeholder: str(v.placeholder, MAX.title), hint: str(v.hint, MAX.text), options };
  };

  const view = (v: unknown): View | null => {
    if (!isObject(v) || typeof v.kind !== 'string') return null;
    const title = str(v.title, MAX.title);
    switch (v.kind) {
      case 'shelves':
        return { kind: 'shelves', title, shelves: list(v.shelves, MAX.shelves, shelf) };
      case 'grid':
        return { kind: 'grid', title, shape: shape(v.shape), items: list(v.items, MAX.cards, card), more: route(v.more) };
      case 'list':
        return { kind: 'list', title, numbered: v.numbered === true, items: list(v.items, MAX.cards, entry), more: route(v.more) };
      case 'detail':
        return {
          kind: 'detail',
          title,
          subtitle: str(v.subtitle, MAX.title),
          meta: list(v.meta, MAX.meta, (m) => str(m, 60) || null),
          overview: str(v.overview, MAX.overview, true),
          poster: image(v.poster),
          backdrop: image(v.backdrop),
          progress: progress(v.progress),
          buttons: list(v.buttons, MAX.buttons, button),
          pickers: list(v.pickers, MAX.pickers, picker),
          tabs: list(v.tabs, MAX.tabs, tab),
          rowsTitle: str(v.rowsTitle, MAX.title),
          rows: list(v.rows, MAX.rows, row),
          shelves: list(v.shelves, MAX.shelves, shelf),
        };
      case 'form':
        return {
          kind: 'form',
          title,
          text: str(v.text, MAX.text, true),
          fields: list(v.fields, MAX.fields, field),
          buttons: list(v.buttons, MAX.buttons, button),
          error: str(v.error, MAX.text, true),
        };
      case 'message':
        return { kind: 'message', title, text: str(v.text, MAX.text, true), buttons: list(v.buttons, MAX.buttons, button) };
      default:
        return { kind: 'unsupported', was: str(v.kind, 40) };
    }
  };

  const result = (v: unknown): ActionResult => {
    const raw = isObject(v) ? v : {};
    return {
      navigate: route(raw.navigate),
      replace: route(raw.replace),
      back: raw.back === true,
      refresh: raw.refresh === true,
      view: raw.view === undefined || raw.view === null ? null : view(raw.view),
      toast: str(raw.toast, 200),
    };
  };

  return { view, result };
}

/** A plugin's answer to a request for a view, made safe to draw; null when it is no view at all. */
export function cleanView(access: Access, raw: unknown): View | null {
  return cleanerFor(access).view(raw);
}

/** A plugin's answer to an action. */
export function cleanResult(access: Access, raw: unknown): ActionResult {
  return cleanerFor(access).result(raw);
}

/** The values a view's fields and pickers start with, by id: what goes back with an action. */
export function initialValues(view: View): Record<string, string> {
  const out: Record<string, string> = {};
  if (view.kind === 'form') for (const f of view.fields) if (f.type !== 'note' && f.type !== 'code') out[f.id] = f.value;
  if (view.kind === 'detail') for (const p of view.pickers) out[p.id] = p.value;
  return out;
}
