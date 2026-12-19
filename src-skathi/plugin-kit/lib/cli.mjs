import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, watch, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build, BuildError, pack, writeBuild } from './build.mjs';
import { create } from './create.mjs';
import { devLinkDir, removeDevLink, writeDevLink } from './dev-link.mjs';
import { iconPath } from './icon.mjs';
import { trace } from './trace.mjs';

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));

const USAGE = `fp-plugin <command> [folder]

  create     a new plugin, asked about in the terminal: the files, and the kit installed (bun create @frameplayer/plugin does the same)
  build      builds the plugin into <folder>/dist/plugin, which the player can be pointed at
  dev        builds a copy named "… (Dev)", with the id <id>.dev, into <folder>/dist/dev, and again at
             every change; hosts like localhost are allowed. A player with developer mode on
             (Settings → Plugins) runs it beside the installed plugin and loads each build by itself
  check      checks the types of the plugin's code and components
  validate   says what is wrong and writes nothing
  trace      reads an error from the player's log on its input and says it in your own files
  pack       builds <id>-<version>.fpplugin, the file a viewer installs
  catalog    a catalog entry: \`catalog fill <entry.json>\` writes what it takes from its package,
             \`catalog check <entry.json>\` checks it as the catalog's pull request will

  --out <path>   where to write instead: a folder, or for pack the folder the file goes to
  --minify       a smaller main.js that nobody can read
  --dev          allow localhost and http:// hosts (build and validate; dev has it by itself)
  --same-id      dev only: build under the plugin's own id and name, into <folder>/dist/plugin
  --no-link      dev only: do not offer the build to the player's developer mode

\`fp-plugin <command> --help\` for create and catalog.
`;

/** `fp-plugin check`: svelte-check, as the kit has it, over the plugin's tsconfig.json. */
async function check(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { watch: { type: 'boolean' } } });
  const dir = resolve(positionals[0] ?? '.');
  if (!existsSync(join(dir, 'tsconfig.json'))) {
    console.error(`error: there is no ${join(relative(process.cwd(), dir) || '.', 'tsconfig.json')}: it is { "extends": "@frameplayer/plugin/tsconfig.plugin.json", "include": ["src"] }`);
    return 2;
  }
  const require = createRequire(join(KIT, 'package.json'));
  const root = dirname(require.resolve('svelte-check/package.json'));
  const bin = join(root, JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).bin);
  // Svelte takes `<fp-spinner />` for an HTML tag left open. It is not, and the build does not warn of it.
  const run = spawnSync(process.execPath, [bin, '--workspace', dir, '--tsconfig', join(dir, 'tsconfig.json'),
    '--compiler-warnings', 'element_invalid_self_closing_tag:ignore', ...(values.watch ? ['--watch'] : [])], { stdio: 'inherit' });
  return run.status ?? 1;
}

/**
 * `fp-plugin catalog fill|check`: the catalog's own tool. In the player's repository it is
 * `plugins/tools/check.mjs`; in the published kit, the copy `scripts/stage-package.mjs` put beside it.
 * Its own checks are the pull request's (`.github/workflows/plugins.yml` runs the base branch's file,
 * never this command, whose code a pull request could change).
 */
async function catalog(args) {
  const [what, ...rest] = args;
  const help = args.includes('--help') || args.includes('-h');
  if (help || !['fill', 'check'].includes(what) || !rest.some((a) => !a.startsWith('-'))) {
    console.error(`fp-plugin catalog fill <entry.json>...    writes the fields the entry takes from the package at its "package"
fp-plugin catalog check <entry.json>...   checks it as the catalog's pull request will: the schema, the package, and
                                          a rebuild from the entry's commit (--no-rebuild leaves that out)`);
    return help ? 0 : 2;
  }
  // The repository's own first: a staged copy left beside the kit after packing is older than it.
  const repository = resolve(KIT, '..', '..', 'plugins', 'tools', 'check.mjs');
  const tool = existsSync(repository) ? repository : join(KIT, 'catalog', 'tools', 'check.mjs');
  const { run } = await import(tool);
  return run(what === 'fill' ? ['--fill', ...rest] : rest);
}

const OTHER = { create, check, catalog };
const [first, ...rest] = process.argv.slice(2);
if (Object.hasOwn(OTHER, first)) {
  process.exit(
    await OTHER[first](rest).catch((error) => {
      console.error(`error: ${error?.message ?? error}`);
      return 1;
    }),
  );
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, minify: { type: 'boolean' }, dev: { type: 'boolean' }, 'no-link': { type: 'boolean' }, 'same-id': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
});
const [command, folder = '.'] = positionals;
if (values.help || !['build', 'dev', 'validate', 'pack', 'trace'].includes(command)) {
  console.error(USAGE);
  process.exit(values.help ? 0 : 2);
}
const dir = resolve(folder);
const here = (path) => relative(process.cwd(), path) || '.';
const size = (n) => (n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KiB` : `${(n / 1048576).toFixed(1)} MiB`);

function problems(error) {
  if (!(error instanceof BuildError)) throw error;
  for (const problem of error.problems) console.error(`error: ${problem}`);
}

async function once(dev) {
  const built = await build(dir, { dev, minify: values.minify, copy: COPY });
  for (const warning of built.warnings) console.error(`warning: ${warning}`);
  return built;
}

/** `dev`'s copy has a folder of its own: a `build` there would leave the player another plugin than the one it runs. */
const COPY = command === 'dev' && !values['same-id'];
const outFolder = (copy = COPY) => (values.out ? resolve(values.out) : join(dir, 'dist', copy ? 'dev' : 'plugin'));
const within = (folder, path) => path === folder || path.startsWith(folder + sep);

async function intoFolder(dev) {
  const started = performance.now();
  const built = await once(dev);
  const out = outFolder();
  writeBuild(built, out);
  console.log(`${built.manifest.id} ${built.manifest.version}: main.js ${size(built.files['main.js'].length)} in ${here(out)} (${Math.round(performance.now() - started)} ms)`);
  return built;
}

try {
  if (command === 'trace') {
    // Of the last build, whichever command made it.
    const time = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const [map] = [false, true].map((copy) => join(outFolder(copy), 'main.js.map')).sort((a, b) => time(b) - time(a));
    if (!existsSync(map)) throw new BuildError([`there is no ${here(map)}: build the plugin first, from the sources the error came from`]);
    process.stdout.write(trace(readFileSync(0, 'utf8'), readFileSync(map, 'utf8')));
  } else if (command === 'validate') {
    const built = await once(values.dev);
    console.log(`${built.manifest.id} ${built.manifest.version} is in order`);
  } else if (command === 'build') {
    await intoFolder(values.dev);
  } else if (command === 'pack') {
    const { name, bytes, hash } = pack(await once(false));
    const out = values.out ? resolve(values.out) : join(dir, 'dist');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, name), bytes);
    // `sha256:<hex>`: the form a catalog entry and an install link carry (README, "Publishing").
    console.log(`${here(join(out, name))}  ${size(bytes.length)}\nthe hash of its files, as the player checks it: sha256:${hash}`);
  } else {
    const out = outFolder();
    let timer;
    let running = Promise.resolve();
    const again = () => {
      clearTimeout(timer);
      // An editor writes a file in several steps: after the last of them.
      timer = setTimeout(() => (running = running.then(make)), 60);
    };
    const SOURCES = ['src', 'locales'];
    const folders = new Map();
    const follow = (name) => {
      folders.get(name)?.close();
      folders.delete(name);
      // An error is a folder that went: the plugin's own folder tells when there is another.
      if (!existsSync(join(dir, name))) return;
      const watcher = watch(join(dir, name), { recursive: true }, (_, file) => {
        // Not for what the build itself writes there.
        if (!file || !within(out, join(dir, name, file))) again();
      });
      folders.set(name, watcher.on('error', () => {}));
    };
    // What stands in the plugin's folder that the icon is, or is in.
    let picture = null;
    const followIcon = () => {
      let name = null;
      try {
        name = iconPath(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')).icon)?.[0] ?? null;
      } catch {
        // The build says what is wrong with plugin.json; until it reads again the picture is the last one's.
        return;
      }
      if (name === picture) return;
      if (picture && !SOURCES.includes(picture)) {
        folders.get(picture)?.close();
        folders.delete(picture);
      }
      picture = name;
      if (picture && !SOURCES.includes(picture)) followFolder(picture);
    };
    // A picture in the plugin's folder itself is heard of by the watch on that.
    const followFolder = (name) => {
      // Never through a link, which the build refuses and which may lead round in a circle.
      if (lstatSync(join(dir, name), { throwIfNoEntry: false })?.isDirectory()) follow(name);
    };
    // What the code imports from elsewhere, and the folders it is in.
    let used = new Set();
    const outside = new Set();
    // A build that failed does not say what it read: until one ends well, everything beside those files counts.
    let failed = false;
    const follows = (files) => {
      let added = false;
      for (const folder of new Set(files.filter((file) => !within(join(dir, 'src'), file)).map(dirname))) {
        if (outside.has(folder)) continue;
        outside.add(folder);
        added = true;
        watch(folder, (_, name) => (failed || used.has(join(folder, name ?? ''))) && again()).on('error', () => outside.delete(folder));
      }
      // The build read these files before they were watched: a save in between was heard by nobody, so once more.
      if (added) again();
    };
    // The player's developer mode: each build that ended well is offered to it (`dev-link.mjs`).
    const links = values['no-link'] ? null : devLinkDir();
    let linked = null;
    const offer = (id) => {
      if (!links) return;
      try {
        const file = writeDevLink(links, id, out);
        if (linked && linked !== file) removeDevLink(linked);
        if (!linked || linked !== file) console.log(`offered to the player: switch on Settings → Plugins → Developer mode`);
        linked = file;
      } catch (error) {
        console.error(`warning: the player was not told of the build (${error?.message ?? error}): point it at ${here(out)} by hand`);
      }
    };
    const unlink = () => linked && removeDevLink(linked);
    process.on('exit', unlink);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));
    const make = async () => {
      followIcon();
      let broken = [];
      const built = await intoFolder(true).catch((error) => {
        broken = error?.files ?? [];
        if (error instanceof BuildError) return problems(error);
        // Not the plugin's fault (an output folder in the way, a file being replaced): said, and the next save tries again.
        console.error(`error: ${error?.message ?? error}`);
      });
      failed = !built;
      if (built) offer(built.manifest.id);
      // The file a failed build stopped at is followed too, or mending it, before any build ended well, is not heard.
      if (!built) return follows(broken);
      used = new Set(built.inputs.filter((file) => !within(join(dir, 'src'), file)));
      follows([...used]);
    };
    // Before the first build, and before it is said: what was saved ahead of a watch is not heard of.
    // The plugin's folder itself, for what is made or replaced in it: a watch on a file ends with that file.
    watch(dir, (_, name) => {
      if (SOURCES.includes(name)) follow(name);
      else if (name !== null && name === picture) followFolder(name);
      else if (name !== 'plugin.json') return;
      again();
    });
    for (const name of SOURCES) follow(name);
    await (running = make());
    console.log('watching for changes');
  }
} catch (error) {
  problems(error);
  process.exit(1);
}
