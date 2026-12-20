// What `@frameplayer/plugin/test` gives: a plugin run in a test, with a pretend player around it.
import type { Capabilities, Film, PlaybackEvent, Refusal, ViewProps } from './index';

/** One node of what the plugin drew: an element of the kit (`fp-button`…) or a text (`tag` is `null`). */
export interface TestNode {
  readonly id: number;
  /** `fp-button`, `fp-card`…; `null` for a text. */
  readonly tag: string | null;
  /** Its props as the player was sent them: `label`, `value`, `choices`… */
  readonly props: Record<string, any>;
  /** The events the plugin listens to on it: `press`, `change`… */
  readonly listens: ReadonlySet<string>;
  /** The words in it: a button's, a heading's, a text's. */
  readonly text: string;
  readonly parent: TestNode | null;
  readonly kids: readonly TestNode[];
}

/**
 * Which node of a tag: its words (`label`, `title`, `name`, `value`, `alt` or the text in it), props it must have
 * (`{ icon: 'play' }`, `text` among them), or a test.
 */
export type Match = string | Record<string, unknown> | ((node: TestNode) => boolean);

/** A tag with or without `fp-`: `'button'` is `'fp-button'`. */
export type Tag = string;

/**
 * One section, the settings or the search, drawn. Every action sends what the player would send and settles when
 * the plugin has drawn its answer; what it then asks of the network may take longer, which `until` waits for.
 */
export interface TestSurface {
  readonly id: number;
  readonly root: TestNode;
  /** What the plugin last said with `view().title()`, and `view().busy()`. */
  readonly title: string | undefined;
  readonly busy: boolean;
  /** What is drawn, one line a node: print it to see what a test can find. */
  readonly text: string;
  /** Every node of a tag that matches, in order. */
  all(tag: Tag, match?: Match): TestNode[];
  /** The first, or `null`. */
  query(tag: Tag, match?: Match): TestNode | null;
  /** The first, or it throws with what is drawn. */
  find(tag: Tag, match?: Match): TestNode;
  /** Presses a button or a card. A button with `submit` sends its form's values, as the player does. Throws on a disabled or busy one. */
  press(node: TestNode | Tag, match?: Match): Promise<void>;
  /** Types into an `fp-input`: its `input` event with the whole text. */
  type(node: TestNode | Tag, text: string, match?: Match): Promise<void>;
  /** Chooses in an `fp-select` or `fp-tabs`. Throws for a value that is not among its choices. */
  choose(node: TestNode | Tag, value: string, match?: Match): Promise<void>;
  /** Presses one of the `actions` of an `fp-detail` by its `id`. Throws for one that is not there, disabled or busy. */
  action(node: TestNode | Tag, id: string, match?: Match): Promise<void>;
  /**
   * Chooses an item of an `fp-card`'s `menu` by its `id`, as the viewer does in the menu a right click opens; the card's `onmenu` hears it.
   * Throws for an item that is not there, a disabled card, or one without `onmenu`, where the player opens no menu.
   */
  menu(node: TestNode | Tag, id: string, match?: Match): Promise<void>;
  /** Turns an `fp-switch` on or off; the other way round without `checked`. */
  toggle(node: TestNode | Tag, checked?: boolean, match?: Match): Promise<void>;
  /** Sends a form with its fields' values, or Enter in an `fp-input` outside one. */
  submit(node: TestNode | Tag, match?: Match): Promise<void>;
  /** Any event of a node with its fields: `fire(grid, 'end')`, `fire(detail, 'back')`. */
  fire(node: TestNode | Tag, event: string, fields?: Record<string, unknown>): Promise<void>;
  unmount(): Promise<void>;
}

export interface TestOptions {
  /** The plugin's folder; the current one unless said. It is built as `fp-plugin build` builds it. */
  dir?: string;
  /** The viewer's language: `t()` gives its words, English for what it lacks. `en` unless said. */
  locale?: string;
  /**
   * Answers the plugin's requests. Only those to a host of `plugin.json` (or of `origins`) reach it; the rest are
   * refused, as the player refuses them. A request with no `fetch` given fails. The plugin's module has a `fetch`
   * of its own, so this one may call the global `fetch` (a test server on loopback). Cookies a server sets are kept
   * by host and sent back, as the plugin's own partition does.
   */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** What `storage` holds at the start, as values. Kept in `run.storage` as the plugin changes it. */
  storage?: Record<string, unknown>;
  /** The same of `storage.synced`. */
  synced?: Record<string, unknown>;
  /** What the keychain holds at the start. Kept in `run.secrets`. */
  secrets?: Record<string, string>;
  /** Addresses the viewer has let the plugin reach (`app.origins`): `https://media.example.net:8096`. */
  origins?: string[];
  /** The one just allowed, when that is why the plugin starts (`app.granted`). */
  granted?: string;
  /** Permissions of `plugin.json` the viewer did not allow: the plugin meets the refusal it would, and `app.allowed` says so. */
  withhold?: string[];
  /** What `player.capabilities()` answers. */
  capabilities?: Capabilities;
  /** The viewer's answer to `requestOrigin`; `false` unless said. Every address asked is in `run.asked`. */
  requestOrigin?: (url: string) => Promise<boolean> | boolean;
  /** Called for `app.openExternal`, after it is recorded in `run.external`. */
  openExternal?: (url: string) => void | Promise<void>;
  /** Built as `fp-plugin dev` builds (`localhost` hosts allowed). `true` unless said. */
  dev?: boolean;
}

/** A plugin started in this process. */
export interface TestPlugin {
  /** The manifest as built. */
  readonly manifest: Record<string, any>;
  /** What its start answered: which of sections, settings, search, open and playback it has. */
  readonly started: Record<string, boolean>;
  /** Its words in the language of the run, the keys of `locales/`: `strings.play`. */
  readonly strings: Record<string, string>;
  /** Every film given to `player.open`, in order. The first is answered with `session` 1, the next opening or replacement with 2. */
  readonly opened: Film[];
  /** Every film given to `player.replace`, with the session it was to replace. The player's checks are not made here. */
  readonly replaced: { session: number; film: Film }[];
  readonly toasts: string[];
  /** Pages given to `app.openExternal`. */
  readonly external: string[];
  /** Addresses given to `requestOrigin`. */
  readonly asked: string[];
  /** Searches given to `catalog.open`. */
  readonly catalog: string[];
  /** Its log, and the errors of its components the player would show. */
  readonly log: { level: string; text: string }[];
  readonly errors: { s?: number; message: string; stack: string; fatal?: boolean }[];
  /** Its stores and keychain as they stand: change them between steps as a test needs. */
  readonly storage: Record<string, unknown>;
  readonly synced: Record<string, unknown>;
  readonly secrets: Record<string, string>;
  /** Draws a section (by its id, or the first of the manifest), the settings or the search. */
  mount(target?: string | ({ kind: ViewProps['kind'] } & Omit<ViewProps, 'kind' | 'section'> & { id?: string })): Promise<TestSurface>;
  /** Asks `open` for a film by its key, as the history and the queue do. */
  open(request: { key: string; source?: string; prepare?: true; variant?: string; room?: true; resume?: { position: number; updatedAt: number; finished: boolean } | null }): Promise<(Film & { refused?: undefined }) | (Refusal & { [K in keyof Film]?: undefined }) | undefined>;
  /** Tells `playback` of its film; `session`, `position`, `duration` and `paused` have defaults. */
  playback(event: Partial<PlaybackEvent> & Pick<PlaybackEvent, 'type' | 'key'>): Promise<void>;
  /** The viewer changed the player's language. */
  setLocale(locale: string): Promise<void>;
  /** Waits until nothing more is drawn for a few turns. */
  settle(): Promise<void>;
  /** Waits until `test` answers something true (and gives it), or fails after `timeout` ms (2000). A throw is a no. */
  until<T>(test: () => T | Promise<T>, options?: { timeout?: number }): Promise<T>;
  /** The `fetch` the plugin is given: the hosts it may reach, then the test's `fetch`. */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** Unmounts what is drawn and gives back the globals it took. */
  stop(): Promise<void>;
}

/** Builds the plugin and starts it, the player pretended. */
export function startPlugin(options?: TestOptions): Promise<TestPlugin>;

/** A tree as text, one line a node. */
export function outline(node: TestNode): string;
