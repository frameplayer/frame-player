// `@frameplayer/plugin/test`: a plugin run in a test, with a pretend player around it.
//
// The plugin is built as `fp-plugin build` builds it, and its module runs in this process as it runs in its
// isolate: what it draws comes out as the same batches the player reads, and is read here into a tree of
// nodes a test can look through and press. The player's half is pretended: its stores and keychain in
// memory, the films it is asked to play kept in a list, the network through a `fetch` the test gives and
// only to the hosts the plugin may reach. Nothing of it draws, and nothing of it is the player's own code:
// the layout, the drawing and the player's checks of each prop are not tested here, only the plugin.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GLYPH, SCHEMA, SHAPES_OF_GLYPH } from '../generated/schema.js';
import { JSON_UNITS, OP, ROOT_ID, VALUE, WIRE_MAGIC, WIRE_VERSION } from '../generated/wire.js';
import { build } from './build.mjs';

let temp = null;
let count = 0;

function folder() {
  if (!temp) {
    temp = mkdtempSync(join(tmpdir(), 'fp-plugin-test-'));
    process.on('exit', () => rmSync(temp, { recursive: true, force: true }));
  }
  // A folder of its own for each start: a module runtime keeps what it read of a folder.
  const dir = join(temp, `run${++count}`);
  mkdirSync(dir);
  return dir;
}

const { actions: ACTIONS } = SCHEMA['fp-detail'].props;
const { menu: MENU } = SCHEMA['fp-card'].props;
const ICONS = SCHEMA['fp-select'].props.icon.of;
const GLYPH_RE = new RegExp(GLYPH.pattern);
const FILL_RE = new RegExp(SHAPES_OF_GLYPH.fill);

/** Whether the player draws it: a line drawing, or a few filled shapes (`readDrawing` of the player's schema). */
function drawable(glyph) {
  if (typeof glyph === 'string') return glyph.length <= GLYPH.max && GLYPH_RE.test(glyph);
  if (!Array.isArray(glyph) || !glyph.length || glyph.length > SHAPES_OF_GLYPH.count) return false;
  if (!glyph.every((s) => typeof s?.d === 'string' && GLYPH_RE.test(s.d) && (s.fill == null || (typeof s.fill === 'string' && FILL_RE.test(s.fill))))) return false;
  return glyph.reduce((sum, s) => sum + s.d.length, 0) <= SHAPES_OF_GLYPH.max;
}

/** A text on one line as the player reads it: cut to `max` first, and only then trimmed (`oneLine` of the player's schema). */
const lineOf = (text, max) =>
  typeof text === 'string'
    ? text
        .replace(/[\t\n]+/g, ' ')
        .slice(0, max)
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
        .trim()
    : '';

/** The actions the player draws of those a page gives: the first few, each with an `id` of its own, a `label` and a drawing. */
function drawnActions(node) {
  const drawn = new Map();
  for (const a of Array.isArray(node.props.actions) ? node.props.actions.slice(0, ACTIONS.max) : []) {
    const named = typeof a?.id === 'string' && a.id && a.id.length <= 200 && lineOf(a.label, ACTIONS.each);
    if (named && (drawable(a.glyph) || ICONS.includes(a.icon)) && !drawn.has(a.id)) drawn.set(a.id, a);
  }
  return [...drawn.values()];
}

/** The items of a card's menu the player offers: the first few, each with an `id` of its own and a `label`; a drawing is theirs to have or not. */
function offeredMenu(node) {
  const offered = new Map();
  for (const item of Array.isArray(node.props.menu) ? node.props.menu.slice(0, MENU.max) : []) {
    const named = typeof item?.id === 'string' && item.id && item.id.length <= 200 && lineOf(item.label, MENU.each);
    if (named && !offered.has(item.id)) offered.set(item.id, item);
  }
  return [...offered.values()];
}

/** Waits for the next turn of the event loop, after what is due now. */
const turn = () => new Promise((done) => setTimeout(done, 0));

/** Every key in the viewer's language; for what that lacks, English, and then whatever language has it. */
function stringsOf(locales, locale) {
  const order = [...Object.keys(locales).filter((l) => l !== 'en' && l !== locale), 'en', locale];
  const out = {};
  for (const lang of order) Object.assign(out, locales[lang] ?? {});
  return out;
}

/** Whether the plugin's own `fetch` takes this address: the manifest's hosts, or an address the viewer allowed; never `mediaHosts`. */
function reachable(url, manifest, origins) {
  let at;
  try {
    at = new URL(url);
  } catch {
    return false;
  }
  if (origins.includes(at.origin)) return true;
  for (const host of manifest.hosts ?? []) {
    if (/^https?:\/\//.test(host)) {
      if (new URL(host).origin === at.origin) return true;
      continue;
    }
    if (at.protocol !== 'https:') continue;
    const [name, port = ''] = host.split(':');
    if (at.port !== port && !(port === '443' && at.port === '')) continue;
    if (name.startsWith('*.') ? at.hostname.endsWith(name.slice(1)) : at.hostname === name) return true;
  }
  return false;
}

/** One batch of the wire, read into `tree`. The format is the player's (`app/src/lib/plugins/ui/wire.ts`). */
function readBatch(buffer, tree) {
  const words = new Uint32Array(buffer);
  const view = new DataView(buffer);
  if (words[0] !== WIRE_MAGIC + WIRE_VERSION) throw new Error('a batch of another version of the wire');
  let at = 3;
  const string = () => {
    const length = words[at++];
    let out = '';
    for (let i = 0; i < length; i++) {
      const word = words[at + (i >>> 1)];
      out += String.fromCharCode(i & 1 ? word >>> 16 : word & 0xffff);
    }
    at += (length + 1) >>> 1;
    return out;
  };
  const names = Array.from({ length: words[2] }, string);
  while (at < words.length) {
    const head = words[at++];
    const code = head & 0xff;
    const arg = (head >>> 8) & 0xff;
    const name = names[head >>> 16];
    const id = words[at++];
    switch (code) {
      case OP.element:
      case OP.text: {
        const parent = words[at++];
        const before = words[at++];
        const node = code === OP.element ? tree.make(id, name) : tree.make(id, null, string());
        tree.put(node, parent, before);
        break;
      }
      case OP.setText:
        tree.nodes.get(id).text = string();
        break;
      case OP.prop: {
        let value;
        if (arg === VALUE.false || arg === VALUE.true) value = arg === VALUE.true;
        else if (arg === VALUE.number) {
          value = view.getFloat64(at * 4, true);
          at += 2;
        } else if (arg === VALUE.string) value = string();
        else value = JSON.parse(string());
        const node = tree.nodes.get(id);
        // An attribute with no value (`<fp-button submit>`) is an empty text on its way, and on to the player.
        if (value === '' && SCHEMA[node.tag]?.props[name]?.type === 'bool') value = true;
        node.props[name] = value;
        break;
      }
      case OP.unprop:
        delete tree.nodes.get(id).props[name];
        break;
      case OP.move:
        tree.put(tree.nodes.get(id), tree.nodes.get(id).parent.id, words[at++]);
        break;
      case OP.remove:
        tree.remove(tree.nodes.get(id));
        break;
      case OP.listen:
        tree.nodes.get(id).listens[arg === 1 ? 'add' : 'delete'](name);
        break;
      case OP.seen:
        at++;
        break;
      default:
        throw new Error(`an operation ${code} the wire does not have`);
    }
  }
}

class Tree {
  nodes = new Map();
  root = this.make(ROOT_ID, '#surface');

  make(id, tag, text) {
    const node = tag === null
      ? { id, tag: null, text, parent: null, kids: [] }
      : { id, tag, props: {}, listens: new Set(), parent: null, kids: [] };
    if (tag !== null) {
      // The words a button, a heading or a text shows: what is in it.
      Object.defineProperty(node, 'text', { get: () => node.kids.map((k) => k.text ?? '').join(''), enumerable: true });
    }
    this.nodes.set(id, node);
    return node;
  }

  put(node, parentId, beforeId) {
    if (node.parent) node.parent.kids.splice(node.parent.kids.indexOf(node), 1);
    const parent = this.nodes.get(parentId);
    node.parent = parent;
    const before = beforeId ? parent.kids.indexOf(this.nodes.get(beforeId)) : -1;
    parent.kids.splice(before < 0 ? parent.kids.length : before, 0, node);
  }

  remove(node) {
    if (node.parent) node.parent.kids.splice(node.parent.kids.indexOf(node), 1);
    const forget = (n) => {
      this.nodes.delete(n.id);
      for (const kid of n.kids) forget(kid);
    };
    forget(node);
  }
}

const tagOf = (tag) => (tag.startsWith('fp-') ? tag : `fp-${tag}`);

/** Whether a node is the one a test means: by its words (label, text, name, title, value), by props, or by a function. */
function matches(node, match) {
  if (match === undefined) return true;
  if (typeof match === 'function') return !!match(node);
  if (typeof match === 'string') {
    const p = node.props;
    return [p.label, p.title, p.name, p.value, p.alt, node.text].includes(match);
  }
  return Object.entries(match).every(([key, value]) => (key === 'text' ? node.text : node.props[key]) === value);
}

/** A tree as text, one line a node: for a failure's message, and for a test that prints what is drawn. */
export function outline(node, depth = 0) {
  let out = '';
  for (const kid of node.kids) {
    const pad = '  '.repeat(depth);
    if (kid.tag === null) {
      if (kid.text.trim()) out += `${pad}"${kid.text.trim()}"\n`;
      continue;
    }
    const listed = Object.entries(kid.props).filter(([, v]) => v !== '' && v !== false).sort(([a], [b]) => (a < b ? -1 : 1));
    out += `${pad}${kid.tag}${listed.map(([k, v]) => ` ${k}=${JSON.stringify(v)}`).join('')}${kid.listens.size ? ` (${[...kid.listens].sort().join(' ')})` : ''}\n`;
    out += outline(kid, depth + 1);
  }
  return out;
}

/** What `player.capabilities()` answers unless the test says otherwise: a likely player, not this one. */
const CAPABILITIES = Object.freeze({
  video: ['h264', 'hevc', 'av1', 'vp9'],
  audio: ['aac', 'opus', 'flac', 'ac3', 'eac3'],
  containers: ['mkv', 'mp4', 'webm', 'ts'],
  streams: ['hls'],
  hdr: [],
  subtitles: ['srt', 'ass', 'vtt'],
  maxResolution: { width: 3840, height: 2160 },
});

/** The functions of the player a permission gives. `log` needs none. */
const PLAYER = { open: 'player.open', replace: 'player.open', capabilities: 'player.open', catalogOpen: 'catalog.open', toast: 'toast', requestOrigin: 'net', openExternal: 'browser' };

/**
 * Builds the plugin in `dir` and starts it. See `types/test.d.ts` for the options and what it gives.
 */
export async function startPlugin(options = {}) {
  const {
    dir = process.cwd(),
    locale = 'en',
    fetch: net,
    storage = {},
    synced = {},
    secrets = {},
    origins = [],
    granted,
    withhold = [],
    capabilities = CAPABILITIES,
    requestOrigin = async () => false,
    openExternal,
    dev = true,
  } = options;

  const built = await build(dir, { dev });
  const manifest = built.manifest;
  const locales = Object.fromEntries(
    Object.entries(built.files).filter(([name]) => name.startsWith('locales/')).map(([name, bytes]) => [name.slice(8, -5), JSON.parse(bytes.toString())]),
  );
  const declared = new Set(manifest.permissions.map((p) => p.name).filter((name) => !withhold.includes(name)));

  const stores = { false: { ...storage }, true: { ...synced } };
  const kept = { ...secrets };
  const run = {
    manifest,
    opened: [],
    replaced: [],
    toasts: [],
    external: [],
    asked: [],
    catalog: [],
    log: [],
    errors: [],
    storage: stores.false,
    synced: stores.true,
    secrets: kept,
  };

  // What the player gives the isolate, by what is declared and not withheld: the kit's own refusal is what an
  // undeclared one meets, as in the player.
  let sessions = 0;
  const player = {
    log: (level, text) => void run.log.push({ level, text }),
    open: async (film) => {
      run.opened.push(film);
      return { session: ++sessions };
    },
    replace: async (session, film) => {
      run.replaced.push({ session, film });
      return { session: ++sessions };
    },
    capabilities: async () => capabilities,
    catalogOpen: async (query) => void run.catalog.push(query),
    toast: async (text) => void run.toasts.push(text),
    requestOrigin: async (url) => {
      run.asked.push(url);
      return requestOrigin(url);
    },
    openExternal: async (url) => {
      // As the player: `https`, or `http` at an address the viewer allowed (`origins`, `granted`), and never with a user name.
      const at = URL.canParse(url) ? new URL(url) : null;
      const own = at?.protocol === 'http:' && !!manifest.userHosts && declared.has('net') && allowed.includes(at.origin);
      if (!at || (at.protocol !== 'https:' && !own) || at.username || at.password) {
        throw new Error('only an https page is opened, or an http one of a server the viewer allowed, without a user name');
      }
      run.external.push(url);
      await openExternal?.(url);
    },
  };
  for (const [name, permission] of Object.entries(PLAYER)) if (!declared.has(permission)) delete player[name];
  const native = {};
  if (declared.has('storage') || declared.has('storage.synced')) {
    Object.assign(native, {
      // The player keeps each value as JSON text, and the module reads it so.
      storeAll: async (syncedOne) => Object.fromEntries(Object.entries(stores[!!syncedOne]).map(([k, v]) => [k, JSON.stringify(v)])),
      storeSet: async (syncedOne, key, text) => void (stores[!!syncedOne][key] = JSON.parse(text)),
      storeRemove: async (syncedOne, key) => void delete stores[!!syncedOne][key],
    });
  }
  if (declared.has('secrets')) {
    Object.assign(native, {
      secretGet: async (key) => kept[key] ?? null,
      secretSet: async (key, value) => void (kept[key] = value),
      secretRemove: async (key) => void delete kept[key],
    });
  }

  const here = folder();
  const n = count;
  const stub = (name, value) => {
    globalThis[`__fp_test_${name}_${n}`] = value;
    const file = join(here, `${name}.mjs`);
    writeFileSync(file, Object.keys(value).map((k) => `export const ${k} = (...a) => globalThis.__fp_test_${name}_${n}.${k}(...a);`).join('\n'));
    return pathToFileURL(file).href;
  };
  const source = built.files['main.js'].toString()
    .replaceAll('"host:player"', JSON.stringify(stub('player', player)))
    .replaceAll('"native:pluginapi"', JSON.stringify(stub('native', native)));
  const file = join(here, 'main.mjs');

  // The network, as the plugin may reach it. Its module is given a `fetch` of its own, which shadows the global
  // one, so the test's `fetch` may use the real network (a server of its own on loopback) while the plugin runs.
  const before = { postMessage: globalThis.postMessage, onmessage: globalThis.onmessage };
  const cookies = new Map();
  // In one spelling, a default port left out: `http://nas:80` and `http://nas` are one address, as in the player.
  const allowed = [...origins, ...(granted ? [granted] : [])].map((o) => (URL.canParse(o) ? new URL(o).origin : o));
  const fetching = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!declared.has('net') || !reachable(url, manifest, allowed)) {
      throw new TypeError(`the player refuses ${url}: not in "hosts" of plugin.json, nor an address the viewer allowed ("mediaHosts" are for the player to load from, not for fetch)`);
    }
    if (!net) throw new Error(`a request to ${url}, and the test gave no \`fetch\` to answer it`);
    // The plugin's partition keeps cookies, as a browser does: a simple jar by host, names and values only.
    const host = new URL(url).hostname;
    const jar = cookies.get(host);
    const headers = new Headers(init?.headers);
    if (jar?.size && !headers.has('cookie')) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const answer = await net(url, { ...init, headers });
    for (const line of answer.headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(';');
      const at = pair.indexOf('=');
      if (at <= 0) continue;
      if (!cookies.has(host)) cookies.set(host, new Map());
      cookies.get(host).set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
    return answer;
  };

  globalThis[`__fp_test_fetch_${n}`] = fetching;
  writeFileSync(file, `const fetch = globalThis.__fp_test_fetch_${n};\n${source}`);
  run.fetch = fetching;

  const surfaces = new Map();
  const post = (message) => {
    const surface = surfaces.get(message.s);
    if (message.t === 'ops') surface?.take(message.b);
    else if (message.t === 'title' && surface) surface.title = message.title;
    else if (message.t === 'busy' && surface) surface.busy = message.busy;
    else if (message.t === 'error') run.errors.push(message);
  };
  // Several plugins in one process each post through the one global: it is set before every call.
  const ours = () => {
    globalThis.postMessage = post;
  };
  ours();
  const module = await import(pathToFileURL(file).href);
  const listen = globalThis.onmessage;
  let revision = 0;

  /** Turns until nothing more comes from the plugin for a few of them. */
  async function settle() {
    let quiet = 0;
    for (let i = 0; i < 200 && quiet < 3; i++) {
      const seen = run.batches;
      await turn();
      quiet = run.batches === seen ? quiet + 1 : 0;
    }
  }
  run.batches = 0;

  async function until(test, { timeout = 2000 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      let last;
      try {
        last = await test();
      } catch (error) {
        if (Date.now() > end) throw error;
      }
      if (last) return last;
      if (Date.now() > end) throw new Error(`never: ${test}`);
      await new Promise((done) => setTimeout(done, 5));
    }
  }

  function surfaceOf(id, target) {
    const tree = new Tree();
    const surface = {
      id,
      target,
      root: tree.root,
      title: undefined,
      busy: false,
      take(buffer) {
        readBatch(buffer, tree);
        run.batches++;
      },
      get text() {
        return outline(tree.root);
      },
      all(tag, match) {
        const out = [];
        const walk = (node) => {
          for (const kid of node.kids) {
            if (kid.tag === tagOf(tag) && matches(kid, match)) out.push(kid);
            walk(kid);
          }
        };
        walk(tree.root);
        return out;
      },
      query(tag, match) {
        return surface.all(tag, match)[0] ?? null;
      },
      find(tag, match) {
        const found = surface.query(tag, match);
        if (!found) throw new Error(`no <${tagOf(tag)}>${match === undefined ? '' : ` for ${typeof match === 'function' ? 'that test' : JSON.stringify(match)}`} is drawn. What is:\n${outline(tree.root)}`);
        return found;
      },
      /** A node itself, or the first of a tag that matches. */
      node(of, match) {
        return typeof of === 'string' ? surface.find(of, match) : of;
      },
      async fire(of, event, fields = {}, { owned = false } = {}) {
        const node = surface.node(of);
        if (!tree.nodes.has(node.id)) throw new Error(`<${node.tag}> is not drawn any more`);
        ours();
        listen({ data: { t: 'ev', s: id, n: node.id, e: event, v: fields, ...(owned ? { r: ++revision } : {}) } });
        await settle();
      },
      async press(of, match) {
        const node = surface.node(of, match);
        if (node.props.disabled === true) throw new Error(`<${node.tag}> "${node.text || node.props.label || ''}" is disabled`);
        if (node.tag === 'fp-button' && node.props.busy === true) throw new Error(`<fp-button> "${node.text}" is busy`);
        await surface.fire(node, 'press');
        // A button that sends its form sends the values of what is in it after its own press, as the player does.
        if (node.tag === 'fp-button' && node.props.submit === true) {
          let form = node.parent;
          while (form && form.tag !== 'fp-form') form = form.parent;
          if (form) {
            if (form.props.busy !== true) await surface.fire(form, 'submit', { values: valuesIn(form) });
          }
        }
      },
      async type(of, text, match) {
        const node = typeof of === 'string' ? surface.find(of, match) : of;
        node.props.value = text;
        await surface.fire(node, 'input', { value: text }, { owned: true });
      },
      async choose(of, value, match) {
        const node = typeof of === 'string' ? surface.find(of, match) : of;
        const choices = node.props.choices ?? [];
        if (!choices.some((c) => c.value === value)) {
          throw new Error(`<${node.tag}> "${node.props.label ?? ''}" has no choice ${JSON.stringify(value)}: ${choices.map((c) => JSON.stringify(c.value)).join(', ')}`);
        }
        node.props.value = value;
        await surface.fire(node, 'change', { value }, { owned: true });
      },
      async action(of, id, match) {
        const node = surface.node(of, match);
        const actions = drawnActions(node);
        const action = actions.find((a) => a.id === id);
        if (!action) throw new Error(`<${node.tag}> "${node.props.title ?? ''}" has no action ${JSON.stringify(id)}: ${actions.map((a) => JSON.stringify(a.id)).join(', ')}`);
        if (action.disabled === true || action.busy === true) throw new Error(`the action ${JSON.stringify(id)} is ${action.busy === true ? 'busy' : 'disabled'}`);
        await surface.fire(node, 'action', { id });
      },
      async menu(of, id, match) {
        const node = surface.node(of, match);
        const name = `<${node.tag}> "${node.props.title ?? node.props.label ?? ''}"`;
        if (node.tag !== 'fp-card') throw new Error(`${name} has no menu: only a card has one`);
        if (node.props.disabled === true) throw new Error(`${name} is disabled: the player opens no menu on it`);
        if (!node.listens.has('menu')) throw new Error(`${name} has no \`onmenu\`: the player opens no menu on it`);
        const items = offeredMenu(node);
        if (!items.some((item) => item.id === id)) throw new Error(`${name} has no menu item ${JSON.stringify(id)}: ${items.map((item) => JSON.stringify(item.id)).join(', ')}`);
        await surface.fire(node, 'menu', { id });
      },
      async toggle(of, checked, match) {
        const node = typeof of === 'string' ? surface.find(of, match) : of;
        const next = checked ?? node.props.checked !== true;
        node.props.checked = next;
        await surface.fire(node, 'change', { checked: next }, { owned: true });
      },
      async submit(of, match) {
        const node = typeof of === 'string' ? surface.find(of, match) : of;
        if (node.tag === 'fp-form') return surface.fire(node, 'submit', { values: valuesIn(node) });
        let form = node.parent;
        while (form && form.tag !== 'fp-form') form = form.parent;
        if (form) return surface.fire(form, 'submit', { values: valuesIn(form) });
        await surface.fire(node, 'submit', { value: String(node.props.value ?? '') });
      },
      async unmount() {
        ours();
        surfaces.delete(id);
        await module.fpUnmount(id);
      },
    };
    return surface;
  }

  ours();
  const started = await module.fpStart({
    locale,
    strings: stringsOf(locales, locale),
    appVersion: '2.0.0',
    api: 1,
    synced: declared.has('storage.synced'),
    capabilities: [...declared],
    origins: [...origins],
    jsonUnits: JSON_UNITS,
    // `MAX_EPISODES` of the player (`app/src/lib/plugins/film.ts`).
    episodes: 5000,
    ...(granted ? { granted } : {}),
  });
  await settle();

  let next = 1;
  return Object.assign(run, {
    started,
    strings: stringsOf(locales, locale),
    async mount(target = { kind: 'section' }) {
      if (typeof target === 'string') target = { kind: 'section', id: target };
      if (target.kind === 'section' && !target.id) target = { ...target, id: manifest.sections?.[0]?.id };
      const id = next++;
      const surface = surfaceOf(id, target);
      surfaces.set(id, surface);
      ours();
      module.fpMount(id, target);
      await settle();
      return surface;
    },
    async open(request) {
      ours();
      const film = await module.fpOpen({ resume: null, ...request });
      await settle();
      return film;
    },
    async playback(event) {
      ours();
      await module.fpPlayback({ session: 1, position: 0, duration: 0, paused: false, ...event });
      await settle();
    },
    async setLocale(next) {
      ours();
      run.strings = stringsOf(locales, next);
      module.fpLocale(next, run.strings);
      await settle();
    },
    settle,
    until,
    async stop() {
      for (const surface of [...surfaces.values()]) await surface.unmount();
      globalThis.postMessage = before.postMessage;
      globalThis.onmessage = before.onmessage;
    },
  });
}

/** The values of the named fields in a form, as the player sends them with `submit`. */
function valuesIn(form) {
  const values = {};
  const walk = (node) => {
    for (const kid of node.kids) {
      if (kid.tag === null) continue;
      const name = kid.props.name;
      if (typeof name === 'string' && name) {
        if (kid.tag === 'fp-switch') values[name] = kid.props.checked === true;
        else if (kid.tag === 'fp-input' || kid.tag === 'fp-select') values[name] = String(kid.props.value ?? '');
      }
      walk(kid);
    }
  };
  walk(form);
  return values;
}
