// What a plugin imports: `import { definePlugin, t, player, storage, secrets, toast } from '@frameplayer/plugin'`.
import { getContext } from 'svelte';
// Written by the build from the manifest: the player's functions, and its native module when one is declared.
import * as host from 'virtual:fp-host';
import { fitted } from './season.js';
import { world, t } from './state.svelte.js';

export { t };

/** Says what the module is. It returns what it is given: it is there for the types. */
export function definePlugin(plugin) {
  return plugin;
}

/** The viewer's language, the player's version. Read it in a component and it follows the change. */
export const app = {
  get locale() {
    return world.locale;
  },
  get version() {
    return world.appVersion;
  },
  /** The addresses the viewer has let the plugin reach. */
  get origins() {
    return world.origins;
  },
  /** The one they have just allowed, when that is why the plugin started. */
  get granted() {
    return world.granted;
  },
  /** Whether a permission of plugin.json is the plugin's at this start. */
  allowed(permission) {
    // A module is read before the player has said anything: "no" there would be kept, and be wrong.
    if (!world.capabilities) throw new Error('app.allowed: not known before the plugin starts; ask in start() or in a component');
    return world.capabilities.includes(permission);
  },
  /** Opens an https page in the viewer's browser, in answer to their press. */
  openExternal: async (url) => granted('openExternal', 'browser')(String(url)),
};

const refusal = (permission) => new Error(`Not permitted: "${permission}" is not among the "permissions" of plugin.json, or the viewer has not allowed it`);

function granted(name, permission) {
  const call = host.player[name];
  if (typeof call !== 'function') throw refusal(permission);
  return call;
}

export const player = {
  /** Plays a film. Only after the viewer pressed something of the plugin's, or as its last film ended. Answers `{ session }`. */
  open: async (film) => granted('open', 'player.open')(fitted(film)),
  /** Another stream of the film that plays, in its place: the same key and source. Answers `{ session }`. */
  replace: async (session, film) => {
    if (typeof host.player.open === 'function' && typeof host.player.replace !== 'function') throw new Error('This version of the player cannot replace a stream: open the film again');
    return granted('replace', 'player.open')(session, fitted(film));
  },
  /** What it plays as it is: codecs, containers, HDR, subtitles. Same permission as `open`. */
  capabilities: async () => granted('capabilities', 'player.open')(),
};

export const catalog = {
  /** Opens the player's own catalog at a search. */
  open: async (query) => granted('catalogOpen', 'catalog.open')(query),
};

/** A short notice over the player. */
export function toast(text) {
  // Async, so that what is not permitted is a rejected promise like every other refusal.
  return (async () => granted('toast', 'toast')(String(text)))();
}

/**
 * Asks the viewer to let the plugin connect to an address they gave. `true` when it already may, `false` when
 * they refuse. When they agree the plugin starts again with the new right and this never answers: keep what
 * must last before you ask, and read `app.granted` in the new start.
 */
export async function requestOrigin(url) {
  return granted('requestOrigin', 'net')(String(url));
}

/** A line of the plugin's log in the player. */
export const log = {
  info: (...parts) => write('info', parts),
  warn: (...parts) => write('warn', parts),
  error: (...parts) => write('error', parts),
};

function words(part) {
  if (typeof part === 'string') return part;
  if (part instanceof Error) return part.stack ?? String(part);
  try {
    return JSON.stringify(part) ?? String(part);
  } catch {
    // A list in itself, a BigInt.
    return String(part);
  }
}

function write(level, parts) {
  try {
    const text = parts.map(words).join(' ');
    void Promise.resolve(host.player.log?.(level, text)).catch(() => {});
  } catch {
    // A log that cannot be written is not the plugin's trouble.
  }
}

/** One at a time, in the order they were asked for: the player works on several at once, and may end them in another. */
function queue() {
  let last = Promise.resolve();
  return (work) => {
    const mine = last.then(work);
    last = mine.catch(() => {});
    return mine;
  };
}

function store(synced, permission) {
  // Every call to the player waits for its next frame, so the whole store is read once and kept.
  let all;
  const read = () =>
    (all ??= (async () => {
      const entries = await native('storeAll', permission)(synced);
      return new Map(Object.entries(entries ?? {}).map(([key, text]) => [key, JSON.parse(text)]));
    })().catch((error) => {
      all = undefined;
      throw error;
    }));
  const inTurn = queue();
  return {
    async get(key) {
      return (await read()).get(key);
    },
    async all() {
      return Object.fromEntries(await read());
    },
    async set(key, value) {
      const text = JSON.stringify(value);
      if (text === undefined) return this.remove(key);
      return inTurn(async () => {
        const kept = await read();
        await native('storeSet', permission)(synced, key, text);
        kept.set(key, JSON.parse(text));
      });
    },
    async remove(key) {
      return inTurn(async () => {
        const kept = await read();
        await native('storeRemove', permission)(synced, key);
        kept.delete(key);
      });
    },
  };
}

function native(name, permission) {
  const call = host.native?.[name];
  // There whenever one of its permissions is declared: what the viewer withholds, the player itself refuses.
  if (typeof call !== 'function') throw refusal(permission);
  return call;
}

/** Kept on this computer. A value is anything JSON can hold. `storage.synced` is for what may follow the viewer to another one. */
export const storage = { ...store(false, 'storage'), synced: store(true, 'storage.synced') };

const secretsInTurn = queue();
/** Kept in the system's own keychain: a password, a token. */
export const secrets = {
  get: (key) => secretsInTurn(async () => (await native('secretGet', 'secrets')(key)) ?? undefined),
  set: (key, value) => secretsInTurn(async () => void (await native('secretSet', 'secrets')(key, String(value)))),
  remove: (key) => secretsInTurn(async () => void (await native('secretRemove', 'secrets')(key))),
};

export const VIEW = Symbol('view');

/** The place this component is drawn in. Call it while the component is set up, as `getContext`. */
export function view() {
  const found = getContext(VIEW);
  if (!found) throw new Error('view() is called while a component is set up, not later');
  return found;
}
