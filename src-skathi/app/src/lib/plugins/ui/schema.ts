// SPDX-License-Identifier: MIT
// The plugin authors' kit (`plugin-kit/`, MIT) is generated from this file; the rest of `app/` is GPL-3.0-or-later.
/**
 * The interface a plugin may draw, as data: every tag, its props with their types and limits, its
 * events, and what may stand inside it.
 *
 * One description, four readers: the decoder (`tree.ts`) coerces every value that arrives from an
 * isolate by it, the components read their props through its types, and the kit generates from it the
 * author's types, the build's checks and the reference page (`plugin-kit/scripts/generate.mjs`, run in
 * Node: nothing of the page may be imported here).
 *
 * **Adding is free, changing is not.** A plugin is compiled against one state of this file and drawn by
 * another. A tag or prop a player does not know is dropped and counted, so a new one needs no new `api`;
 * a tag, prop or event that goes, or means something else, does.
 */

/** Limits of one surface and one batch. The decoder stops a surface that goes over one. */
export const LIMITS = {
  /** Live nodes of a surface, text included. */
  nodes: 10_000,
  /** Depth of a node, the surface itself being 0. */
  depth: 64,
  /** One string: 64 KB of UTF-16. */
  stringUnits: 32_768,
  /** One list in a prop, as JSON: 1 MB of UTF-16, an `fp-select` of a few thousand episodes. */
  jsonUnits: 524_288,
  /** All the texts a surface holds, its props' included, in UTF-16 units. */
  textUnits: 4 * 1024 * 1024,
  /** One batch. */
  batchBytes: 2 * 1024 * 1024,
} as const;

/** The player's line icons a plugin may name. */
export const ICONS = [
  'audio', 'back', 'check', 'clock', 'cross', 'external', 'film', 'folder', 'gear', 'grid', 'heart', 'info', 'link', 'list',
  'next', 'people', 'pin', 'play', 'plus', 'refresh', 'repeat', 'search', 'star', 'start', 'subs', 'trash', 'tv', 'warn',
] as const;

export type Icon = (typeof ICONS)[number];

/** How a picture is cut: 2:3, 16:9, 1:1. */
export const SHAPES = ['poster', 'wide', 'square'] as const;

/**
 * The colour of a short fact, by what it means: a rating that is good, middling or poor is `ok`, `warn`,
 * `error`, as rating sites colour theirs. Each is a colour of the player's theme, never the plugin's.
 */
export const TONES = ['normal', 'muted', 'accent', 'ok', 'warn', 'error'] as const;
export type Tone = (typeof TONES)[number];

/**
 * A plugin's own line icon: the path data (`d`) of a drawing in a 24 by 24 box, beginning with a move. The
 * same rule as the manifest's `glyph` (`valid_glyph`, `src/plugins/manifest.rs`): letters of a path's
 * commands, digits and what stands between numbers, so whatever it draws is lines in the player's box.
 */
export const GLYPH = { max: 2048, pattern: '^ *[Mm][0-9 .,+eEMmLlHhVvCcSsQqTtAaZz-]*$' } as const;
const GLYPH_RE = new RegExp(GLYPH.pattern);

export const validGlyph = (d: unknown): d is string => typeof d === 'string' && d.length <= GLYPH.max && GLYPH_RE.test(d);

/**
 * A drawing in colours of its own (a rating service's mark): filled shapes in the same box, the first at the back.
 * Path data and six digits of a colour are all there is to it, so it is nothing but shapes in the player's box:
 * an SVG as it is could carry styles, scripts and addresses. `max` is of all its path data together.
 */
export const SHAPES_OF_GLYPH = { count: 16, max: 8192, fill: '^#[0-9a-fA-F]{6}$' } as const;
const FILL_RE = new RegExp(SHAPES_OF_GLYPH.fill);

export interface GlyphShape {
  d: string;
  /// `#rrggbb`; without one the colour of the text beside it.
  fill?: string;
}

/** A plugin's own drawing: one line, in the colour of the text beside it, or filled shapes. */
export type Drawing = string | readonly GlyphShape[];

/** A drawing as the player draws it, or `null`. One shape that is wrong spoils it whole: half a mark is another mark. */
export function readDrawing(value: unknown): Drawing | null {
  if (validGlyph(value)) return value;
  if (!Array.isArray(value) || !value.length || value.length > SHAPES_OF_GLYPH.count) return null;
  const shapes: GlyphShape[] = [];
  let length = 0;
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { d, fill } = entry as Record<string, unknown>;
    if (typeof d !== 'string' || (length += d.length) > SHAPES_OF_GLYPH.max || !GLYPH_RE.test(d)) return null;
    if (fill === undefined || fill === null) shapes.push({ d });
    else if (typeof fill === 'string' && FILL_RE.test(fill)) shapes.push({ d, fill });
    else return null;
  }
  return shapes;
}

export interface Choice {
  value: string;
  label: string;
}

/** A short fact on a card or a title's page: a rating, a year, a mark of quality. */
export interface Mark {
  text: string;
  /// Missing when the plugin gave none this player knows: an ordinary fact, whose `star` is yellow.
  tone?: Tone;
  /// An icon of the player before the text, in its colour. `glyph` stands in its place.
  icon?: Icon;
  /// A drawing of the plugin's before the text, as a button's: whose rating it is, said by a mark.
  glyph?: Drawing;
  /// The drawing is 36 by 24 rather than 24 by 24, as tall and half as wide again: a mark wider than high (a plaque).
  wide?: boolean;
  /// What the drawing stands for, in words, for a screen reader ("IMDb"): the text alone is read without it.
  label?: string;
}

/** What is known of a title, in a line: words alone, or a mark. */
export type Fact = string | Mark;

/** A secondary action of a title, an icon button: watched, a favourite, a list. */
export interface Action {
  id: string;
  label: string;
  icon?: Icon;
  glyph?: Drawing;
  /// Pressed or not; missing for an action that has no state.
  on?: boolean;
  busy?: boolean;
  disabled?: boolean;
}

/** What else can be done with a card's film, a row of the menu its “…” opens: open it on the service's site. */
export interface MenuItem {
  id: string;
  label: string;
  icon?: Icon;
  glyph?: Drawing;
}

/** The type of a prop. `doc` is what the author reads. */
export type PropSpec = (
  /** `line`: one line, and a value with a line break or a tab is refused rather than changed. */
  | { type: 'string'; max: number; line?: boolean }
  | { type: 'number'; min: number; max: number; int?: boolean }
  | { type: 'bool' }
  | { type: 'enum'; of: readonly string[] }
  /** An address of a picture. It is drawn only when the plugin may connect to its host. */
  | { type: 'image' }
  /** Addresses of pictures, each as `image` takes one. */
  | { type: 'images'; max: number }
  | { type: 'choices'; max: number }
  /** `{ text, tone?, icon?, glyph?, wide?, label? }` each, one line of up to `each` characters; `tone` one of `TONES`. */
  | { type: 'marks'; max: number; each: number }
  /** A string of up to `each` characters, or a mark as of `marks`. */
  | { type: 'facts'; max: number; each: number }
  /** `{ id, label, icon | glyph, on?, busy?, disabled? }` each, `label` up to `each` characters, no `id` twice. */
  | { type: 'actions'; max: number; each: number }
  /** `{ id, label, icon?, glyph? }` each, `label` one line of up to `each` characters, no `id` twice; a drawing is the item's to have or not. */
  | { type: 'menu'; max: number; each: number }
  /** A drawing of the plugin's own: path data of a line icon (`GLYPH`), or filled shapes (`SHAPES_OF_GLYPH`). */
  | { type: 'glyph' }
) & {
  doc: string;
  /** The tag cannot do without it: the build refuses a tag that lacks it. */
  required?: boolean;
  /**
   * The viewer changes this too, so the page owns it: what the plugin sets is taken only once the
   * plugin has seen every change made so far ("Values the viewer changes" in `wire.ts`).
   */
  owned?: boolean;
};

/** An event and the fields its handler's argument carries. */
export interface EventSpec {
  doc: string;
  fields: Record<string, 'string' | 'boolean' | 'Record<string, string | boolean>'>;
}

export interface TagSpec {
  doc: string;
  props: Record<string, PropSpec>;
  events: Record<string, EventSpec>;
  /** 'any' tag, 'text' alone, nothing, or the tags listed. What else arrives is not drawn. */
  children: 'any' | 'text' | 'none' | readonly string[];
}

const GAP = ['none', 's', 'm', 'l'] as const;
const label = { type: 'string', max: 200 } as const;
const grow = {
  type: 'bool',
  doc: 'In an `fp-row`: takes the width its neighbours leave, so a button stands beside a long line; it goes under them only when less than a short line is left.',
} as const;
const busy = { type: 'bool', doc: 'More is on its way: placeholders after the last card. `onend` comes all the same.' } as const;
const page = {
  type: 'string',
  max: 1000,
  doc: 'What you have read so far, by a name of your own: the number of the last page, the cursor for the next. When it changes and the viewer is still near the end, `onend` comes again, though no card was added (a page of films already here, or all of them filtered out): once for each value while the number of cards is the same, and for 1000 of them at most. Change it when a page has been read, leave it when the request failed, and take it away when there is nothing more. Without it `onend` comes once for each length.',
} as const;
const PRESS = { doc: 'It was pressed, by the pointer or the keyboard.', fields: {} } as const;
const END = {
  doc: 'The viewer is near the last card: load the next page here. Comes once for each length, and for each `page` where that is set.',
  fields: {},
} as const;

export const SCHEMA = {
  'fp-stack': {
    doc: 'Children one under another.',
    props: {
      gap: { type: 'enum', of: GAP, doc: 'Space between the children; `m` unless said.' },
      align: { type: 'enum', of: ['stretch', 'start', 'center', 'end'], doc: 'Where children stand across.' },
      narrow: { type: 'bool', doc: 'No wider than a comfortable line of text or a form.' },
      grow,
    },
    events: {},
    children: 'any',
  },
  'fp-row': {
    doc: 'Children side by side, wrapping when they do not fit.',
    props: {
      gap: { type: 'enum', of: GAP, doc: 'Space between the children; `m` unless said.' },
      align: { type: 'enum', of: ['center', 'start', 'end', 'stretch'], doc: 'Where children stand across.' },
      justify: { type: 'enum', of: ['start', 'center', 'end', 'between'], doc: 'Where the children stand along the row.' },
    },
    events: {},
    children: 'any',
  },
  'fp-text': {
    doc: 'A paragraph. Line breaks in the text are kept.',
    props: {
      tone: { type: 'enum', of: ['normal', 'muted', 'faint', 'ok', 'warn', 'error'], doc: 'The colour, by meaning.' },
      size: { type: 'enum', of: ['s', 'm', 'l'], doc: '`m` unless said.' },
      strong: { type: 'bool', doc: 'Heavier than its neighbours.' },
      lines: { type: 'number', min: 1, max: 20, int: true, doc: 'Cut after this many lines.' },
      grow,
    },
    events: {},
    children: 'text',
  },
  'fp-heading': {
    doc: 'A heading.',
    props: { level: { type: 'number', min: 1, max: 3, int: true, doc: '1 is the largest; 2 unless said.' }, grow },
    events: {},
    children: 'text',
  },
  'fp-button': {
    doc: 'A button. Its text is what stands inside it.',
    props: {
      kind: { type: 'enum', of: ['normal', 'primary', 'quiet', 'danger'], doc: 'One `primary` at most on a screen, besides a large icon alone that stands beside it (`size`).' },
      icon: { type: 'enum', of: ICONS, doc: 'An icon of the player before the text.' },
      glyph: { type: 'glyph', doc: 'The plugin’s own line icon in the place of `icon`: the path data of a drawing in a 24 by 24 box, as the manifest’s `glyph`, or filled shapes with colours of their own, `[{ d, fill }]` (`Drawing`). A player that knows no shapes draws the `icon`, so name one too.' },
      label: { ...label, doc: 'What a screen reader says; needed when there is only an icon.' },
      disabled: { type: 'bool', doc: 'Cannot be pressed.' },
      busy: { type: 'bool', doc: 'What it started is running: a spinner, and no second press.' },
      submit: { type: 'bool', doc: 'Sends the form it stands in.' },
      tip: { type: 'string', max: 120, line: true, doc: 'A few words shown under the pointer: what a button with words leaves unsaid (how much is left of what it resumes). A button with an icon alone shows its `label` there unless this says otherwise.' },
      size: { type: 'enum', of: ['m', 'l'], doc: '`l`: an icon alone drawn large (22 px in a 36 px box, as tall as the buttons with words beside it) and with no plate under it, for the one icon of a row of them; with `kind="primary"` it is round and filled as what is left of a resume button beside it (starting over, beside going on). `m` unless said.' },
      progress: { type: 'number', min: 0, max: 1, doc: 'How far what it goes on with was watched, from 0 to 1: the button fills with it from the left, the rest of it dimmer (a button that resumes). Nothing at 0, or on a button of an icon alone.' },
    },
    events: { press: PRESS },
    children: 'text',
  },
  'fp-input': {
    doc: 'A line of text the viewer types. The player keeps the text; `value` sets it.',
    props: {
      value: { type: 'string', max: 4096, owned: true, doc: 'The text. Keep it in step with `oninput` to be able to clear it.' },
      name: { type: 'string', max: 64, doc: 'Its name among the `values` of the form around it.' },
      label: { ...label, required: true, doc: 'Above the field, and what a screen reader says.' },
      hidelabel: { type: 'bool', doc: 'The label is for screen readers alone.' },
      hint: { type: 'string', max: 500, doc: 'A line of help under the field.' },
      error: { type: 'string', max: 500, doc: 'What is wrong with it, under the field, in place of the hint.' },
      placeholder: { type: 'string', max: 200, doc: 'Shown while it is empty.' },
      kind: { type: 'enum', of: ['text', 'search', 'password', 'url'], doc: '`password` hides what is typed.' },
      maxlength: { type: 'number', min: 1, max: 4096, int: true, doc: 'No more characters than this.' },
      disabled: { type: 'bool', doc: 'Cannot be typed in.' },
      autofocus: { type: 'bool', doc: 'Takes the keyboard when it appears.' },
    },
    events: {
      input: { doc: 'The text changed. Fast typing may come as one event with the latest text.', fields: { value: 'string' } },
      change: { doc: 'The viewer left the field after changing it.', fields: { value: 'string' } },
      submit: { doc: 'Enter was pressed in it, outside a form.', fields: { value: 'string' } },
    },
    children: 'none',
  },
  'fp-select': {
    doc: 'One of several values.',
    props: {
      value: { type: 'string', max: 200, owned: true, doc: 'The `value` of the chosen one.' },
      choices: { type: 'choices', max: 5000, required: true, doc: 'What can be chosen: `{ value, label }` each. A list longer than 30 unfolds with a field to filter it: an episode list goes in whole.' },
      name: { type: 'string', max: 64, doc: 'Its name among the `values` of the form around it.' },
      label: { ...label, required: true, doc: 'What is being chosen.' },
      hidelabel: { type: 'bool', doc: 'The label is for screen readers alone.' },
      disabled: { type: 'bool', doc: 'Cannot be changed.' },
      compact: { type: 'bool', doc: 'A small rounded button as wide as its value (200 px at the most) that unfolds the choices, however few; the label is for screen readers alone. For a choice that stands beside buttons: a film’s sound or subtitles.' },
      icon: { type: 'enum', of: ICONS, doc: 'An icon of the player before the value, when `compact`.' },
    },
    events: { change: { doc: 'Another value was chosen.', fields: { value: 'string' } } },
    children: 'none',
  },
  'fp-switch': {
    doc: 'Something that is on or off.',
    props: {
      checked: { type: 'bool', owned: true, doc: 'It is on.' },
      name: { type: 'string', max: 64, doc: 'Its name among the `values` of the form around it.' },
      label: { ...label, required: true, doc: 'What it turns on.' },
      hint: { type: 'string', max: 500, doc: 'A line of help under the label.' },
      disabled: { type: 'bool', doc: 'Cannot be changed.' },
    },
    events: { change: { doc: 'It was turned on or off.', fields: { checked: 'boolean' } } },
    children: 'none',
  },
  'fp-image': {
    doc: 'A picture from a host the plugin may connect to.',
    props: {
      src: { type: 'image', required: true, doc: 'Its address.' },
      alt: { ...label, doc: 'What it shows, for a screen reader. Leave it out for decoration.' },
      shape: { type: 'enum', of: SHAPES, doc: 'How it is cut; `wide` unless said.' },
      size: { type: 'enum', of: ['s', 'm', 'l', 'full'], doc: 'Its width; `m` unless said.' },
    },
    events: {},
    children: 'none',
  },
  'fp-progress': {
    doc: 'How much of something is done.',
    props: {
      value: { type: 'number', min: 0, max: 1, required: true, doc: 'From 0 to 1.' },
      label: { ...label, doc: 'What is being done, above the bar.' },
    },
    events: {},
    children: 'none',
  },
  'fp-spinner': {
    doc: 'Something is loading and its length is not known.',
    props: { label: { ...label, doc: 'What is loading, beside the ring.' } },
    events: {},
    children: 'none',
  },
  'fp-divider': { doc: 'A line between two parts.', props: {}, events: {}, children: 'none' },
  'fp-code': {
    doc: 'A short code shown large, to be typed elsewhere: a sign-in or pairing code (a link or a key is an `fp-copy`). The player draws a Copy button beside it, which copies exactly the code when the viewer presses it; the plugin itself never reaches the clipboard.',
    props: {
      value: { type: 'string', max: 64, line: true, required: true, doc: 'The code. One line: a value with a line break or a tab is not drawn.' },
      label: { ...label, required: true, doc: 'What the code is for, over it and for a screen reader.' },
    },
    events: {},
    children: 'none',
  },
  'fp-copy': {
    doc: 'A link, a key or another long value to be copied, in a box like a field’s. It wraps, and a long one scrolls. The player draws a Copy button beside it, which copies exactly the value when the viewer presses it; the plugin itself never reaches the clipboard. A player from before this tag draws nothing in its place.',
    props: {
      value: { type: 'string', max: 8192, line: true, required: true, doc: 'What is copied. A value with a line break or a tab is not drawn, and a longer one is cut.' },
      label: { ...label, required: true, doc: 'What the value is, over it and for a screen reader.' },
    },
    events: {},
    children: 'none',
  },
  'fp-tabs': {
    doc: 'A row of tabs. The plugin draws what belongs to the chosen one, inside the tag or under it.',
    props: {
      value: { type: 'string', max: 200, owned: true, doc: 'The `value` of the chosen tab.' },
      choices: { type: 'choices', max: 100, required: true, doc: 'The tabs: `{ value, label }` each.' },
      label: { ...label, required: true, doc: 'What the tabs divide, for a screen reader.' },
    },
    events: { change: { doc: 'Another tab was chosen.', fields: { value: 'string' } } },
    children: 'any',
  },
  'fp-shelf': {
    doc: 'A titled row of cards that scrolls sideways. Only the cards in view are drawn.',
    props: {
      title: { ...label, required: true, doc: 'Above the row.' },
      shape: { type: 'enum', of: SHAPES, doc: 'The shape of its cards; `poster` unless said.' },
      more: { ...label, doc: 'A button at the title’s end with this text; `onmore` hears it.' },
      busy,
      page,
    },
    events: { more: { doc: 'The button at the title’s end was pressed.', fields: {} }, end: END },
    children: ['fp-card'],
  },
  'fp-grid': {
    doc: 'Cards in as many columns as fit. Only the cards in view are drawn.',
    props: {
      label: { ...label, required: true, doc: 'What these cards are, for a screen reader.' },
      shape: { type: 'enum', of: SHAPES, doc: 'The shape of its cards; `poster` unless said.' },
      busy,
      page,
    },
    events: { end: END },
    children: ['fp-card'],
  },
  'fp-list': {
    doc: 'Cards as rows, the picture at the left: episodes, files. Only the rows in view are drawn.',
    props: {
      label: { ...label, required: true, doc: 'What these rows are, for a screen reader.' },
      shape: { type: 'enum', of: SHAPES, doc: 'The shape of their pictures; `wide` unless said.' },
      size: { type: 'enum', of: ['m', 'l'], doc: '`l`: large rows, a poster 116 px wide (174 high), as on a title\'s page in the catalog, and larger words, for a list that is the page itself. `m` unless said.' },
      numbered: { type: 'bool', doc: 'Each row’s place in the list, from 1, left of its picture.' },
      busy,
      page,
    },
    events: { end: END },
    children: ['fp-card'],
  },
  'fp-card': {
    doc: 'A film, a series, an episode. In a shelf or a grid it is a picture over two lines, in a list a row.',
    props: {
      id: { type: 'string', max: 200, doc: 'Which film this is, by your own name for it: the same each time the card is drawn, and no other card’s in its list. Never shown. The player brings the viewer back to the card by it, when they return from the `fp-detail` it opened: the list is scrolled to where it was and the card has the keyboard.' },
      title: { type: 'string', max: 300, required: true, doc: 'The first line.' },
      subtitle: { type: 'string', max: 300, doc: 'The second line.' },
      text: { type: 'string', max: 600, doc: 'In a list: two more lines of description. Its line breaks are kept.' },
      image: { type: 'image', doc: 'The picture. Without one the title stands in its place.' },
      badge: { type: 'string', max: 24, doc: 'A few letters over the picture’s corner.' },
      corner: { type: 'string', max: 12, line: true, doc: 'A value over the picture’s other top corner, opposite `badge`: a rating. Say it here or in `marks`, not in both: the corner is where ratings are compared across a grid or a list, so a rating goes here and `marks` keep the other facts.' },
      cornertone: { type: 'enum', of: TONES, doc: 'The colour of `corner`, by meaning; `normal` unless said.' },
      marks: {
        type: 'marks',
        max: 4,
        each: 24,
        doc: 'A few short facts, `{ text, tone, icon, glyph, wide, label }` each, `tone` coloured by meaning (`ok`, `warn`, `error` for a good, middling and poor rating); `icon` an icon of the player before the text in its colour (a `star` with no `tone` is yellow), `glyph` a drawing of your own in its place, a line or shapes in their own colours (in a 24 by 24 box, as a button\'s; 36 by 24 with `wide: true`), `label` what the drawing stands for, shown under the pointer and read to a screen reader. At the start of the second line; in a large list (`size="l"`) a line of their own, under the description. What `corner` or `watched` already says is not repeated here.',
      },
      progress: { type: 'number', min: 0, max: 1, doc: 'How much was watched, as a line under the picture (in a list, along the picture’s bottom edge). Not drawn when `watched`.' },
      watched: { type: 'bool', doc: 'A tick over the picture: seen to the end.' },
      disabled: { type: 'bool', doc: 'Cannot be opened.' },
      prefetch: { type: 'images', max: 3, doc: 'Pictures of the page the card opens (its poster, its backdrop), by the addresses that page uses. While the card is in sight and nothing on screen is loading, the player fetches them in the background, a few at a time for all cards; a help that may be there when the page opens, not a promise.' },
      menu: {
        type: 'menu',
        max: 8,
        each: 80,
        doc: 'What else can be done with the film, as rows of the player’s own menu: open it on your service’s site, add it to a list. A card that offers it has a “…” button, which opens it, as do a right click on the card, a Control-click on a Mac, and the menu key or Shift+F10 while the card has the keyboard; Escape closes it, and so does a change of the film or of its items. `{ id, label, icon, glyph }` each: `id` your own name for it (up to 200 characters, no two the same), which `onmenu` is given; `label` what the viewer reads, required; `icon`, or `glyph` as a button’s in its place, before the label if you give one. A card without `onmenu`, or a `disabled` one, has no button and no menu. A player from before this opens no menu.',
      },
    },
    events: {
      press: PRESS,
      play: {
        doc: 'Its play button was pressed. Listening for it puts a round see-through button in the middle of the picture (in a shelf or a grid, not in a list); a press anywhere else is still `press`, so the card can open a page and the button play.',
        fields: {},
      },
      menu: {
        doc: 'An item of `menu` was chosen. It is the viewer’s press as any other: `app.openExternal` and `player.open` may follow it.',
        fields: { id: 'string' },
      },
    },
    children: 'none',
  },
  'fp-detail': {
    doc: 'The page of one title: the poster, the name, what is known of it. Its children stand under them.',
    props: {
      title: { type: 'string', max: 300, required: true, doc: 'The name.' },
      subtitle: { type: 'string', max: 300, doc: 'A second name, the original one.' },
      facts: { type: 'facts', max: 12, each: 80, doc: 'The year, the length, the genres: one line, divided by dots. A text alone, or a `Mark` as a card’s: `{ text: \'7.7\', icon: \'star\', label: \'Rating\' }`, `{ text: \'95%\', tone: \'ok\' }`. A player from before marks leaves them out and shows the texts.' },
      text: { type: 'string', max: 4000, doc: 'The description. Its line breaks are kept, and an empty line parts two paragraphs. A long one is cut to five lines, with a button to read the rest.' },
      image: { type: 'image', doc: 'The picture at the left.' },
      progress: { type: 'number', min: 0, max: 1, doc: 'How much was watched, from 0 to 1: a line along the bottom edge of `image`. Nothing without an `image`.' },
      watched: { type: 'bool', doc: 'A tick over `image`, as a card’s: seen to the end. The line of `progress` is not drawn then.' },
      actions: {
        type: 'actions',
        max: 5,
        each: 80,
        doc: 'What else can be done with the title: round icon buttons at the end of its line (watched, a favourite, a list). `{ id, icon, label, on, busy, disabled }` each: `id` your own name for it (up to 200 characters, no two the same), which `onaction` is given; `icon`, or `glyph` as a button’s in its place, one of them has to be there; `label` what it is, shown under the pointer and read to a screen reader, required; `on` draws it pressed (leave it out for an action that is not on or off, and keep the `label` the same for both); `busy` a spinner, and no second press. The main action is an `fp-button` inside the page.',
      },
      backdrop: { type: 'image', doc: 'A wide picture across the top of the page, from edge to edge of the sheet: the name and the facts stand on its lower edge, the poster overlaps it, and the description and what the page holds stand beside the poster. A film’s backdrop, 16:9.' },
      shape: { type: 'enum', of: SHAPES, doc: 'Its shape; `poster` unless said.' },
      back: { ...label, doc: 'A way back, with this text: a round button in the head of the section’s window, left of the title, with the text as its tooltip and its name for a screen reader. It stays in view as the page scrolls. On a settings page, a button over the name. `onback` hears it, from the button and from Escape.' },
    },
    events: {
      back: { doc: 'The way back was pressed, or Escape: show the page before this one. Escape on a page that stays as it was leaves the section.', fields: {} },
      action: { doc: 'One of `actions` was pressed.', fields: { id: 'string' } },
    },
    children: 'any',
  },
  'fp-form': {
    doc: 'Fields that are sent together: Enter in any of them, or a button with `submit`.',
    props: {
      label: { ...label, doc: 'What the form is for, for a screen reader.' },
      busy: { type: 'bool', doc: 'What was sent is being handled: it cannot be sent again.' },
      error: { type: 'string', max: 500, doc: 'Why it was not accepted, under the fields.' },
    },
    events: {
      submit: {
        doc: 'The form was sent. `values` holds every field in it that has a `name`.',
        fields: { values: 'Record<string, string | boolean>' },
      },
    },
    children: 'any',
  },
  'fp-message': {
    doc: 'A state instead of content: nothing found, not connected, an error. Its children are what can be done about it.',
    props: {
      title: { ...label, required: true, doc: 'What it is.' },
      text: { type: 'string', max: 1000, doc: 'A sentence or two more. Its line breaks are kept, and an empty line parts two paragraphs.' },
      kind: { type: 'enum', of: ['info', 'warn', 'error'], doc: '`info` unless said.' },
      icon: { type: 'enum', of: ICONS, doc: 'An icon over the title.' },
    },
    events: {},
    children: 'any',
  },
} as const satisfies Record<string, TagSpec>;

export type Tag = keyof typeof SCHEMA;

type Value<P> = P extends { type: 'string' | 'image' }
  ? string
  : P extends { type: 'number' }
    ? number
    : P extends { type: 'bool' }
      ? boolean
      : P extends { type: 'enum'; of: readonly (infer E)[] }
        ? E
        : P extends { type: 'choices' }
          ? readonly Choice[]
          : P extends { type: 'images' }
            ? readonly string[]
            : P extends { type: 'facts' }
              ? readonly Fact[]
              : P extends { type: 'glyph' }
                ? Drawing
                : P extends { type: 'marks' }
                  ? readonly Mark[]
                  : P extends { type: 'actions' }
                    ? readonly Action[]
                    : P extends { type: 'menu' }
                      ? readonly MenuItem[]
                      : never;

/** A tag's props as the page reads them: any may be missing, `required` is the build's word, not the wire's. */
export type TagProps<T extends Tag> = { readonly [K in keyof (typeof SCHEMA)[T]['props']]?: Value<(typeof SCHEMA)[T]['props'][K]> };
export type TagEvents<T extends Tag> = keyof (typeof SCHEMA)[T]['events'];

/** A prop's value after the decoder: one of the types above. */
export type PropValue = string | number | boolean | readonly string[] | readonly Choice[] | readonly Fact[] | readonly Action[] | readonly MenuItem[] | readonly GlyphShape[];

const TAGS: ReadonlyMap<string, TagSpec> = new Map(Object.entries(SCHEMA));

/** By name, and only an own one: `constructor` is not a tag. */
export function tagSpec(name: string): TagSpec | undefined {
  return TAGS.get(name);
}

export function propSpec(tag: TagSpec, name: string): PropSpec | undefined {
  return Object.hasOwn(tag.props, name) ? tag.props[name] : undefined;
}

/** `parent` undefined: the surface itself. `child` null: a text. */
export function mayHold(parent: TagSpec | undefined, child: string | null): boolean {
  if (!parent) return child !== null && child !== 'fp-card';
  if (child === null) return parent.children === 'text';
  if (parent.children === 'any') return child !== 'fp-card';
  return Array.isArray(parent.children) && parent.children.includes(child);
}

/** What a viewer must never be shown by a plugin's text: control characters, and marks that turn the order of a line. */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;

/** A text fit to draw: cut to `max`, its broken surrogates and unsafe characters gone. */
export function cleanText(text: string, max: number): string {
  const cut = text.length > max ? text.slice(0, max) : text;
  return cut.toWellFormed().replace(UNSAFE, '');
}

const oneLine = (value: unknown, max: number): string => (typeof value === 'string' ? cleanText(value.replace(/[\t\n]+/g, ' '), max).trim() : '');

/** What is drawn before a mark's text or on an action: the plugin's own drawing, or else an icon this player has. */
function drawingOf({ glyph, icon }: Record<string, unknown>): { glyph: Drawing } | { icon: Icon } | null {
  const own = readDrawing(glyph);
  if (own) return { glyph: own };
  return ICONS.includes(icon as Icon) ? { icon: icon as Icon } : null;
}

/** One mark of a card or a title's page, or `null`: it has no text. */
function markOf(entry: unknown, each: number): Mark | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const raw = entry as Record<string, unknown>;
  const text = oneLine(raw.text, each);
  if (!text) return null;
  const drawing = drawingOf(raw);
  // The words are the drawing's: without it there is nothing for them to stand for.
  const label = drawing ? oneLine(raw.label, each) : '';
  return {
    text,
    // A tone this player does not know (a later one) is drawn as an ordinary fact, not left out.
    ...(TONES.includes(raw.tone as Tone) ? { tone: raw.tone as Tone } : {}),
    ...drawing,
    ...(drawing && 'glyph' in drawing && raw.wide === true ? { wide: true } : {}),
    ...(label ? { label } : {}),
  };
}

/** The plugin's own name for an action or an item of a menu, which comes back to it with the press: never shown. */
const ownName = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200;

/** One action, or `null`: nothing to call it by, nothing to say of it, or nothing this player can draw. */
function actionOf(entry: unknown, each: number): Action | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const raw = entry as Record<string, unknown>;
  const { id } = raw;
  const label = oneLine(raw.label, each);
  const drawing = drawingOf(raw);
  if (!ownName(id) || !label || !drawing) return null;
  return {
    id,
    label,
    ...drawing,
    ...(typeof raw.on === 'boolean' ? { on: raw.on } : {}),
    ...(raw.busy === true ? { busy: true } : {}),
    ...(raw.disabled === true ? { disabled: true } : {}),
  };
}

/** One item of a card's menu, or `null`: nothing to call it by, or nothing to say of it. A row reads without a drawing. */
function menuItemOf(entry: unknown, each: number): MenuItem | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const raw = entry as Record<string, unknown>;
  const { id } = raw;
  const label = oneLine(raw.label, each);
  if (!ownName(id) || !label) return null;
  return { id, label, ...drawingOf(raw) };
}

/** The first `max` entries that `read` keeps, each `id` once: the first of two. */
function byId<T extends { id: string }>(value: readonly unknown[], max: number, read: (entry: unknown) => T | null): T[] {
  const out = new Map<string, T>();
  for (const entry of value.slice(0, max)) {
    const kept = read(entry);
    if (kept && !out.has(kept.id)) out.set(kept.id, kept);
  }
  return [...out.values()];
}

/** An address of a picture the player may load. One with a broken surrogate cannot be encoded for the gate (`pictureAt`). */
const validImage = (value: unknown, allowed: (url: string) => boolean): value is string =>
  typeof value === 'string' && value.length <= 4096 && value.isWellFormed() && allowed(value);

/**
 * A value as its prop allows it, or `undefined`: the wrong type, an unknown name of an enum, a picture
 * from a host the plugin has no right to. Numbers are brought within their range and strings cut; nothing
 * here throws, whatever it is given.
 */
export function coerce(spec: PropSpec, value: unknown, allowedImage: (url: string) => boolean): PropValue | undefined {
  switch (spec.type) {
    case 'string':
      if (typeof value === 'number' && Number.isFinite(value)) return cleanText(String(value), spec.max);
      if (typeof value !== 'string' || (spec.line && /[\t\n\v\f\r\u0085\u2028\u2029]/.test(value))) return undefined;
      return cleanText(value, spec.max);
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
      const n = Math.min(spec.max, Math.max(spec.min, value));
      return spec.int ? Math.round(n) : n;
    }
    case 'bool':
      // A bare attribute (`<fp-button disabled>`) is `true` after the compiler, or an empty string.
      return typeof value === 'boolean' ? value : value === '' ? true : undefined;
    case 'enum':
      return typeof value === 'string' && spec.of.includes(value) ? value : undefined;
    case 'image':
      return validImage(value, allowedImage) ? value : undefined;
    case 'images':
      if (!Array.isArray(value)) return undefined;
      return [...new Set(value.slice(0, spec.max).filter((s): s is string => validImage(s, allowedImage)))];
    case 'choices': {
      if (!Array.isArray(value)) return undefined;
      const out: Choice[] = [];
      const seen = new Set<string>();
      for (const entry of value.slice(0, spec.max)) {
        if (typeof entry !== 'object' || entry === null) continue;
        const { value: v, label: l } = entry as Record<string, unknown>;
        if (typeof v !== 'string' || typeof l !== 'string' || v.length > 200 || seen.has(v)) continue;
        seen.add(v);
        out.push({ value: v, label: cleanText(l, 200) });
      }
      return out;
    }
    case 'marks':
      if (!Array.isArray(value)) return undefined;
      return value
        .slice(0, spec.max)
        .map((entry) => markOf(entry, spec.each))
        .filter((m) => m !== null);
    case 'facts':
      if (!Array.isArray(value)) return undefined;
      return value
        .slice(0, spec.max)
        .map((entry): Fact | null => (typeof entry === 'string' ? cleanText(entry, spec.each) || null : markOf(entry, spec.each)))
        .filter((f) => f !== null);
    case 'actions':
      return Array.isArray(value) ? byId(value, spec.max, (entry) => actionOf(entry, spec.each)) : undefined;
    case 'menu':
      return Array.isArray(value) ? byId(value, spec.max, (entry) => menuItemOf(entry, spec.each)) : undefined;
    case 'glyph':
      return readDrawing(value) ?? undefined;
  }
}
