// From a plugin's folder to its package's files: `plugin.json`, `main.js` (one ES module with the
// plugin, Svelte and the kit in it) and `locales/`.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import remapping from '@jridgewell/remapping';
import * as esbuild from 'esbuild';
import { compile, compileModule, parse } from 'svelte/compiler';
import { devCopy } from './dev-copy.mjs';
import { accentOf, iconPath, readIcon } from './icon.mjs';
import { checkManifest, readLocales } from './manifest.mjs';
import { checkSvelte, EXPLAINED, textKeys } from './check-svelte.mjs';
import { zip } from './zip.mjs';

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
const guest = (file) => join(KIT, 'guest', file);
const OWN = {
  '@frameplayer/plugin': guest('index.js'),
  '@frameplayer/plugin/host': guest('host.js'),
  '@frameplayer/plugin/renderer': guest('renderer.js'),
};
/** What the player reads of each file of a package, in KiB (`src/plugins/package.rs`); of any other, a locale's. */
const MAX_KIB = { 'main.js': 4096, 'plugin.json': 64 };
const MAX_LOCALE_KIB = 256;
/**
 * The notices of everybody's code in the bundle that is not the author's: the kit's and each package's, Svelte's
 * first among them. Their licenses ask for it in every copy. At the end, so that no line of the map moves.
 */
function notices(dir, inputs) {
  const found = new Map([['@frameplayer/plugin', readFileSync(join(KIT, 'LICENSE'), 'utf8')]]);
  for (const input of inputs) {
    const path = resolve(dir, input);
    const at = path.lastIndexOf(`${sep}node_modules${sep}`);
    if (at < 0) continue;
    const parts = path.slice(at + 14).split(sep);
    const name = parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
    if (found.has(name)) continue;
    const root = join(path.slice(0, at + 14), name);
    const file = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'license.md', 'LICENCE'].find((f) => existsSync(join(root, f)));
    const { license = 'no license named' } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    found.set(name, file ? readFileSync(join(root, file), 'utf8') : `License: ${license}`);
  }
  const text = [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, license]) => `${name}\n\n${license.trim().replace(/\r/g, '').replace(/\*\//g, '* /')}`);
  return `/*!\nThis file contains code of these packages, each under its own license.\n\n${text.join('\n\n----\n\n')}\n*/\n`;
}

const posix = (path) => path.split(sep).join('/');

/** What stops a build: `problems` are lines for the author, each with its place; `files`, the files they are in. */
export class BuildError extends Error {
  constructor(problems, files = []) {
    super(problems.join('\n'));
    this.name = 'BuildError';
    this.problems = problems;
    this.files = files;
  }
}

function lineOf(source, offset) {
  const before = source.slice(0, offset);
  const line = before.split('\n').length;
  return { line, column: offset - before.lastIndexOf('\n') - 1, lineText: source.split('\n')[line - 1] };
}

/** The plugin's module: `src/plugin.ts` (or `.js`), or the components by their names when there is none. */
function entryOf(dir, manifest) {
  const at = (name) => ['ts', 'js', 'svelte.ts', 'svelte.js'].map((e) => `src/${name}.${e}`).find((f) => existsSync(join(dir, f)));
  const component = (name) => (existsSync(join(dir, `src/${name}.svelte`)) ? `./src/${name}.svelte` : null);
  const own = at('plugin');
  const problems = [];
  const lines = ["import { attach } from '@frameplayer/plugin/host';"];
  if (own) {
    lines.push(`import plugin from ${JSON.stringify(`./${own}`)};`);
  } else {
    const parts = [];
    const sections = [];
    (manifest.sections ?? []).forEach((s, i) => {
      const file = component(`sections/${s.id}`) ?? component('Section');
      if (!file) return problems.push(`section "${s.id}": neither src/sections/${s.id}.svelte nor src/Section.svelte is there (nor src/plugin.ts, which could say what it is)`);
      lines.push(`import S${i} from ${JSON.stringify(file)};`);
      sections.push(`${JSON.stringify(s.id)}: S${i}`);
    });
    if (sections.length) parts.push(`sections: { ${sections.join(', ')} }`);
    for (const [key, name] of [['settings', 'Settings'], ['search', 'Search']]) {
      const file = component(name);
      if (file) {
        lines.push(`import ${name} from ${JSON.stringify(file)};`);
        parts.push(`${key}: ${name}`);
      } else if (key === 'settings' && manifest.settings) {
        problems.push('"settings" is true in plugin.json, and src/Settings.svelte is not there');
      }
    }
    if (!parts.length && !problems.length) problems.push('nothing to build: neither src/plugin.ts nor src/Section.svelte, src/sections/<id>.svelte or src/Settings.svelte is there');
    lines.push(`const plugin = { ${parts.join(', ')} };`);
  }
  lines.push('export const { fpStart, fpMount, fpUnmount, fpOpen, fpPlayback, fpLocale } = attach(plugin);', '');
  return { source: lines.join('\n'), problems };
}

function sveltePlugin(dir, manifest, seen) {
  const asked = new Set((manifest.permissions ?? []).map((p) => p.name));
  // An import the isolate was not granted does not link, so the module is named only when it is declared.
  const native = ['storage', 'storage.synced', 'secrets'].some((p) => asked.has(p));
  const host = ["export * as player from 'host:player';", native ? "export * as native from 'native:pluginapi';" : 'export const native = {};', ''].join('\n');
  const message = (text, path, source, start) => ({ text, location: { file: posix(relative(dir, path)), ...lineOf(source, start) } });

  function failure(error, path, source) {
    const why = EXPLAINED.find(([match]) => error.code === 'incompatible_with_custom_renderer' && match.test(error.message))?.[1];
    const first = error.message.split('\n')[0].replace(' is not compatible with `customRenderer`', ' does not work in a plugin');
    return { errors: [message(`${first}${why ? `. ${why}` : ''}`, path, source, error.position?.[0] ?? 0)] };
  }

  return {
    name: 'frameplayer',
    setup(build) {
      build.onResolve({ filter: /^virtual:fp-host$/ }, () => ({ path: 'host', namespace: 'fp' }));
      build.onLoad({ filter: /.*/, namespace: 'fp' }, () => ({ contents: host, loader: 'js' }));
      // What the isolate gives: `host:` the player's functions, `native:` and `skathi:` modules by grant.
      build.onResolve({ filter: /^(host|native|skathi):/ }, (args) => {
        if (args.namespace !== 'fp' && /^(host|native):/.test(args.path)) return { errors: [{ text: `"${args.path}" is the player's own: import what you need from '@frameplayer/plugin'` }] };
        if (args.path === 'skathi:image' && !asked.has('image')) return { errors: [{ text: 'skathi:image needs the permission "image" in plugin.json' }] };
        return { path: args.path, external: true };
      });
      build.onResolve({ filter: /^@frameplayer\/plugin(\/|$)/ }, (args) =>
        OWN[args.path] ? { path: OWN[args.path] } : { errors: [{ text: `there is no ${args.path}` }] },
      );
      // One Svelte, the kit's: the author's folder need not have one, and may have another version.
      build.onResolve({ filter: /^(svelte|esm-env|clsx)(\/|$)/ }, (args) =>
        args.pluginData === 'kit' ? undefined : build.resolve(args.path, { resolveDir: KIT, kind: args.kind, pluginData: 'kit' }),
      );
      build.onResolve({ filter: /^node:|^(fs|path|http|https|crypto|os|url|net)$/ }, (args) => ({
        errors: [{ text: `"${args.path}" is Node's, and a plugin does not run in Node. It has JavaScript itself, fetch, URL, timers and what '@frameplayer/plugin' gives.` }],
      }));
      build.onLoad({ filter: /\.svelte$/ }, (args) => {
        const source = readFileSync(args.path, 'utf8');
        const errors = [];
        const ours = !args.path.startsWith(KIT + sep + 'guest');
        try {
          if (ours) {
            for (const p of checkSvelte(parse(source, { modern: true, filename: args.path }))) errors.push(message(p.message, args.path, source, p.start));
            if (errors.length) return { errors };
            seen.sources.push(source);
          }
          const out = compile(source, {
            filename: posix(relative(dir, args.path)),
            rootDir: undefined,
            generate: 'client',
            css: 'external',
            dev: false,
            runes: true,
            experimental: { customRenderer: '@frameplayer/plugin/renderer' },
          });
          const warnings = out.warnings
            // About a browser's elements, and a plugin has none.
            .filter((w) => ours && !/^(a11y_|css_|element_|attribute_|custom_element_|node_)/.test(w.code))
            .map((w) => message(w.message.split('\n')[0], args.path, source, w.position?.[0] ?? 0));
          return { contents: withMap(out.js), loader: 'js', warnings };
        } catch (error) {
          if (!error.code) throw error;
          return failure(error, args.path, source);
        }
      });
      build.onLoad({ filter: /\.svelte\.[jt]s$/ }, async (args) => {
        const source = readFileSync(args.path, 'utf8');
        seen.sources.push(source);
        try {
          const options = { filename: posix(relative(dir, args.path)), generate: 'client', dev: false };
          if (!args.path.endsWith('.ts')) return { contents: withMap(compileModule(source, options).js), loader: 'js' };
          const plain = await esbuild.transform(source, { loader: 'ts', target: 'esnext', sourcemap: 'external', sourcefile: basename(args.path) });
          const { code, map } = compileModule(plain.code, options).js;
          // The types are gone before Svelte reads it, and its map is of what was left.
          return { contents: withMap({ code, map: remapping([map, plain.map], () => null) }), loader: 'js' };
        } catch (error) {
          if (error.errors) return { errors: error.errors };
          if (!error.code) throw error;
          return failure(error, args.path, source);
        }
      });
      build.onLoad({ filter: /\.[jt]s$/ }, (args) => {
        if (args.path.startsWith(KIT) || args.path.includes(`${sep}node_modules${sep}`)) return undefined;
        const source = readFileSync(args.path, 'utf8');
        seen.sources.push(source);
        return { contents: source, loader: args.path.endsWith('.ts') ? 'ts' : 'js' };
      });
    },
  };
}

const withMap = ({ code, map }) => `${code}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`;

function line(m) {
  const at = m.location ? `${m.location.file}:${m.location.line}:${m.location.column + 1}: ` : '';
  return `${at}${m.text}`;
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function readManifest(dir, dev) {
  const file = join(dir, 'plugin.json');
  if (!existsSync(file)) throw new BuildError([`there is no plugin.json in ${dir}`]);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new BuildError([`plugin.json: ${error.message}`]);
  }
  const { errors, warnings } = checkManifest(manifest, { dev });
  if (isObject(manifest)) {
    // Into plugin.json itself: an older player hashes only the three kinds of file, and would refuse a fourth.
    if (iconPath(manifest.icon)) {
      const { data, problem } = readIcon(dir, manifest.icon);
      if (problem) errors.push(problem);
      else manifest.icon = data;
    }
    if (accentOf(manifest.accent)) manifest.accent = accentOf(manifest.accent);
  }
  const texts = readLocales(dir);
  for (const ask of Array.isArray(manifest?.permissions) ? manifest.permissions : []) {
    if (ask?.reason && !Object.hasOwn(texts.locales.en ?? {}, ask.reason)) errors.push(`the reason of "${ask.name}" is the key "${ask.reason}", which locales/en.json does not have`);
  }
  return { manifest, locales: texts.locales, errors: [...errors, ...texts.errors], warnings: [...warnings, ...texts.warnings] };
}

/**
 * Builds the plugin in `dir`: `{ manifest, files, map, warnings, inputs }`, `files` being the package's, in
 * memory, and `inputs` the author's own that are in the script.
 * Throws a `BuildError` with everything that is wrong. `dev`: hosts that only a folder may name (`localhost`).
 * `copy`: under an id and a name of its own (`dev-copy.mjs`).
 */
export async function build(dir, { dev = false, minify = false, copy = false } = {}) {
  const asked = resolve(dir);
  // As esbuild names what it reads, whatever link the folder was reached through: `notices` looks beside those
  // names. The caller hears of its files by the way it came.
  dir = existsSync(asked) ? realpathSync(asked) : asked;
  const named = (file) => (file.startsWith(dir + sep) ? asked + file.slice(dir.length) : file);
  const { errors, warnings, ...read } = readManifest(dir, dev);
  if (errors.length) throw new BuildError(errors);
  const { manifest, locales } = copy ? devCopy(read.manifest, read.locales) : read;
  const entry = entryOf(dir, manifest);
  if (entry.problems.length) throw new BuildError(entry.problems);
  const seen = { sources: [] };
  let result;
  try {
    result = await esbuild.build({
      stdin: { contents: entry.source, resolveDir: dir, sourcefile: 'entry.js', loader: 'js' },
      absWorkingDir: dir,
      bundle: true,
      write: false,
      outfile: 'main.js',
      format: 'esm',
      target: 'esnext',
      // Nothing of the folders around the plugin has a say in it.
      tsconfigRaw: '{}',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      conditions: ['svelte-custom-renderer', 'browser', 'import', 'production'],
      legalComments: 'none',
      charset: 'utf8',
      minify,
      metafile: true,
      sourcemap: 'external',
      sourcesContent: true,
      logLevel: 'silent',
      plugins: [sveltePlugin(dir, manifest, seen)],
    });
  } catch (error) {
    if (!error.errors) throw error;
    const files = error.errors.map((e) => e.location?.file).filter(Boolean).map((file) => named(resolve(dir, file)));
    throw new BuildError([...new Set(error.errors.map(line))], [...new Set(files)]);
  }
  warnings.push(...result.warnings.map(line));
  const script = result.outputFiles.find((f) => f.path.endsWith('main.js'));
  const map = result.outputFiles.find((f) => f.path.endsWith('main.js.map'));

  // esbuild names each file over its code, by its way from the plugin's folder: a package would tell where
  // on its author's disk the kit lies, and be other bytes from another folder. The lines stay, for the map.
  const inputs = new Set(Object.keys(result.metafile.inputs));
  const code = script.text.replace(/^\/\/ (.*)$/gm, (whole, name) => (inputs.has(name) ? '//' : whole)) + notices(dir, inputs);

  const used = new Set(seen.sources.flatMap((s) => [...textKeys(s)]));
  for (const key of used) {
    if (Object.keys(read.locales).length && !Object.hasOwn(read.locales.en ?? {}, key)) throw new BuildError([`t('${key}') is in the code and not in locales/en.json`]);
  }
  for (const [name, call] of [['storage', /\bstorage\s*\.\s*(get|set|remove|all)\b/], ['secrets', /\bsecrets\s*\.\s*(get|set|remove)\b/], ['player.open', /\bplayer\s*\.\s*(open|capabilities)\b/], ['toast', /\btoast\s*\(/], ['net', /\bfetch\s*\(/]]) {
    if (seen.sources.some((s) => call.test(s)) && !manifest.permissions.some((p) => p.name === name)) warnings.push(`the code seems to use "${name}", which plugin.json does not ask for`);
  }
  const files = { 'plugin.json': Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`), 'main.js': Buffer.from(code) };
  for (const [lang, texts] of Object.entries(locales)) files[`locales/${lang}.json`] = Buffer.from(`${JSON.stringify(texts, null, 2)}\n`);
  const over = Object.entries(files).flatMap(([name, { length }]) => {
    const max = MAX_KIB[name] ?? MAX_LOCALE_KIB;
    return length > max * 1024 ? [`${name} is ${Math.ceil(length / 1024)} KiB, and the player takes ${max}`] : [];
  });
  if (over.length) throw new BuildError(over);
  const own = [...inputs].map((i) => resolve(dir, i)).filter((i) => existsSync(i) && !i.startsWith(KIT + sep + 'guest') && !i.includes(`${sep}node_modules${sep}`)).map(named);
  return { manifest, files, map: Buffer.from(map.contents), warnings, inputs: own };
}

const lstatOr = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

/** Writes a build into a folder the player can be pointed at. The map stands beside it and is never packed. */
export function writeBuild(built, out) {
  // A link would have the build delete and overwrite files of wherever it points.
  for (const name of ['locales', ...Object.keys(built.files), 'main.js.map']) {
    const at = join(out, name);
    if (lstatOr(at)?.isSymbolicLink()) throw new BuildError([`${at} is a link: the build writes into a folder of its own`]);
  }
  // A language the plugin dropped would stay behind in the folder, so the last build's are taken out first —
  // but only where a build stands (its map, which nobody writes by hand), and only its own `*.json`: `--out`
  // may name a folder of the author's.
  const locales = join(out, 'locales');
  if (existsSync(join(out, 'main.js.map')) && existsSync(locales)) {
    for (const name of readdirSync(locales)) {
      if (name.endsWith('.json') && !Object.hasOwn(built.files, `locales/${name}`)) rmSync(join(locales, name), { force: true });
    }
  }
  // Each file written beside itself and renamed over the last build's, the manifest last: a player loading
  // the folder meanwhile (`fp-plugin dev` offers it to developer mode) reads whole files, never half of one.
  const files = Object.entries({ ...built.files, 'main.js.map': built.map }).sort(([a], [b]) => (a === 'plugin.json') - (b === 'plugin.json'));
  for (const [name, bytes] of files) {
    const file = join(out, name);
    mkdirSync(dirname(file), { recursive: true });
    const part = `${file}.${process.pid}.part`;
    try {
      writeFileSync(part, bytes);
      replaceFile(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      throw error;
    }
  }
}

/** Renames `part` over `file`. On Windows a file somebody is reading that moment cannot be replaced: a few tries, 20 ms apart. */
export function replaceFile(part, file) {
  for (let tries = 1; ; tries++) {
    try {
      renameSync(part, file);
      return;
    } catch (error) {
      if (tries >= 5) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/** The package: `{ name, bytes, hash }`, the hash being the one the player shows and keeps (`Package::hash`). */
export function pack({ manifest, files }) {
  const hash = createHash('sha256');
  for (const name of Object.keys(files).sort()) {
    const length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(files[name].length));
    hash.update(name).update(Buffer.from([0])).update(length).update(files[name]);
  }
  return { name: `${manifest.id}-${manifest.version}.fpplugin`, bytes: zip(files), hash: hash.digest('hex') };
}
