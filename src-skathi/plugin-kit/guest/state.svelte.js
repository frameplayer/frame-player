// What the player told the plugin at its start, and tells it again when it changes.
export const world = $state({
  locale: 'en',
  /** @type {Record<string, string>} */
  strings: {},
  appVersion: '',
  api: 1,
  synced: false,
  /** The permissions the plugin has; nothing until its start. */
  /** @type {readonly string[] | undefined} */
  capabilities: undefined,
  /** @type {readonly string[]} */
  origins: [],
  /** @type {string | undefined} */
  granted: undefined,
  /** How long a list in a prop the player reads, as JSON; a player before such lists says nothing (one text's length). */
  /** @type {number | undefined} */
  jsonUnits: undefined,
  /** How many `episodes` a film may name; a player before long seasons says nothing (300). */
  /** @type {number | undefined} */
  episodes: undefined,
});

/** The words of a key in the viewer's language, `{name}` filled in from `params`. A key with no words is itself. */
export function t(key, params) {
  const text = Object.hasOwn(world.strings, key) ? world.strings[key] : key;
  return params ? text.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole)) : text;
}
