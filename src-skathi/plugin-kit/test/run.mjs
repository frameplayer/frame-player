// Runs a built plugin in Node as its isolate would, and the player's own reader on the other end:
// `app/src/lib/plugins/ui/tree.svelte.ts`, compiled as the page compiles it.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { compileModule } from 'svelte/compiler';
import { build } from '../lib/build.mjs';

const ui = fileURLToPath(new URL('../../app/src/lib/plugins/ui', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'fp-plugin-test-'));
process.on('exit', () => rmSync(temp, { recursive: true, force: true }));
let count = 0;

async function pageSide() {
  const out = await esbuild.build({
    stdin: { contents: "export * from './schema'; export * from './wire'; export * from './tree.svelte'; export { flushSync } from 'svelte';", resolveDir: ui, loader: 'ts' },
    bundle: true, write: false, format: 'esm', platform: 'neutral', tsconfigRaw: '{}', target: 'esnext',
    conditions: ['browser', 'production'],
    plugins: [{
      name: 'runes',
      setup(b) {
        const kit = fileURLToPath(new URL('..', import.meta.url));
        b.onResolve({ filter: /^(svelte|esm-env|clsx)(\/|$)/ }, (a) => (a.pluginData ? undefined : b.resolve(a.path, { resolveDir: kit, kind: a.kind, pluginData: 1 })));
        b.onResolve({ filter: /\.svelte$/ }, (a) => ({ path: join(a.resolveDir, `${a.path}.ts`) }));
        b.onLoad({ filter: /\.svelte\.ts$/ }, async (a) => {
          const js = (await esbuild.transform(readFileSync(a.path, 'utf8'), { loader: 'ts', target: 'esnext', tsconfigRaw: '{}' })).code;
          return { contents: compileModule(js, { filename: 'tree.svelte.js', generate: 'client' }).js.code, loader: 'js' };
        });
      },
    }],
  });
  const file = join(temp, 'page.mjs');
  writeFileSync(file, out.outputFiles[0].contents);
  return import(pathToFileURL(file));
}
export const page = await pageSide();

/** Writes a plugin of these files (`src/Section.svelte`, …) and gives its folder. */
export function folder(files, manifest = {}) {
  const dir = join(temp, `p${++count}`);
  const all = {
    'plugin.json': JSON.stringify({ id: 'test-plugin', name: 'Test', version: '1.0.0', api: 1, permissions: [], sections: [{ id: 'main', title: 'Main' }], ...manifest }),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

/** A tree as text, one line a node: what the page draws, or what Svelte made in the isolate. */
export function outline(node, depth = 0) {
  let out = '';
  for (const kid of node.kids) {
    const pad = '  '.repeat(depth);
    if (kid.tag === null) {
      if (kid.text.trim()) out += `${pad}"${kid.text.trim()}"\n`;
      continue;
    }
    const props = { ...kid.props };
    if (kid.ownedName) props[kid.ownedName] = kid.owned.value;
    const listed = Object.entries(props).filter(([, v]) => v !== '' && v !== false).sort(([a], [b]) => (a < b ? -1 : 1));
    out += `${pad}${kid.tag}${listed.map(([k, v]) => ` ${k}=${JSON.stringify(v)}`).join('')}${kid.listens.size ? ` (${[...kid.listens].sort().join(' ')})` : ''}\n`;
    out += outline(kid, depth + 1);
  }
  return out;
}

/**
 * A plugin started in this process. `host`: what stands for `host:player` and `native:pluginapi`.
 * `surface()` mounts and gives the page's side of it.
 */
export async function start(dir, { host = {}, native = {}, init = {} } = {}) {
  const built = await build(dir, { dev: true });
  const n = ++count;
  // A folder of its own for each run's modules: Bun's resolver keeps what it read of a folder, and a
  // module written into one it has already read is not found there.
  const here = join(temp, `run${n}`);
  mkdirSync(here);
  const stub = (name, value) => {
    globalThis[`__fp_stub_${name}_${n}`] = value;
    const file = join(here, `${name}.mjs`);
    writeFileSync(file, Object.keys(value).map((k) => `export const ${k} = (...a) => globalThis.__fp_stub_${name}_${n}.${k}(...a);`).join('\n'));
    return pathToFileURL(file).href;
  };
  const log = [];
  const source = built.files['main.js'].toString()
    .replaceAll('"host:player"', JSON.stringify(stub('player', { log: (level, text) => void log.push(`${level}: ${text}`), ...host })))
    .replaceAll('"native:pluginapi"', JSON.stringify(stub('native', native)));
  const file = join(here, 'main.mjs');
  writeFileSync(file, source);

  const messages = [];
  const surfaces = new Map();
  const postMessage = (message) => {
    if (message.t === 'ops') surfaces.get(message.s)?.take(message.b);
    else messages.push(message);
  };
  const plugin = await import(pathToFileURL(file));
  const onmessage = globalThis.onmessage;
  // One process, several plugins: each posts through the one global.
  globalThis.postMessage = postMessage;
  const started = await plugin.fpStart({ locale: 'en', strings: {}, appVersion: '2.0.0', api: 1, synced: false, capabilities: [], jsonUnits: page.LIMITS.jsonUnits, ...init });

  return {
    plugin, built, log, messages, started,
    mount(id = 1, target = { kind: 'section', id: 'main' }, { record } = {}) {
      globalThis.postMessage = postMessage;
      const batches = [];
      let seq = 0;
      const send = (node, event, v, r) => onmessage({ data: { t: 'ev', s: id, n: node.id, e: event, v, ...(r === undefined ? {} : { r }) } });
      const tree = new page.UiTree(() => true, (node, value, revision) => {
        const event = node.tag === 'fp-input' ? 'input' : 'change';
        if (!node.listens.has(event)) return false;
        surface.sent.push([node, event, { [node.ownedName]: value }, revision]);
        return true;
      });
      const surface = {
        tree, batches, sent: [],
        take(buffer) {
          batches.push(buffer);
          record?.(buffer);
          page.readBatch(buffer, ++seq, tree);
          tree.commit();
        },
        get text() {
          return outline(tree.root);
        },
        /** The first node of a tag, or the one a test picks. */
        find(tag, test = () => true) {
          const walk = (node) => {
            for (const kid of node.kids) {
              if (kid.tag === tag && test(kid)) return kid;
              const inside = walk(kid);
              if (inside) return inside;
            }
            return null;
          };
          return walk(tree.root);
        },
        fire(node, event, v = {}) {
          globalThis.postMessage = postMessage;
          send(node, event, v);
        },
        /** Lets the isolate hear what the viewer changed. */
        deliver() {
          globalThis.postMessage = postMessage;
          for (const [node, event, v, r] of surface.sent.splice(0)) send(node, event, v, r);
        },
      };
      surfaces.set(id, surface);
      plugin.fpMount(id, target);
      return surface;
    },
    unmount(id = 1) {
      globalThis.postMessage = postMessage;
      plugin.fpUnmount(id);
      surfaces.delete(id);
    },
  };
}

export const settle = () => new Promise((done) => setTimeout(done, 5));
