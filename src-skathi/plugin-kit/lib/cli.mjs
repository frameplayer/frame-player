import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { build, BuildError, pack, writeBuild } from './build.mjs';
import { trace } from './trace.mjs';

const USAGE = `fp-plugin <command> [folder]

  build      builds the plugin into <folder>/dist/plugin, which the player can be pointed at
  dev        the same, and again at every change; hosts like localhost are allowed
  validate   says what is wrong and writes nothing
  trace      reads an error from the player's log on its input and says it in your own files
  pack       builds <id>-<version>.fpplugin, the file a viewer installs

  --out <path>   where to write instead: a folder, or for pack the folder the file goes to
  --minify       a smaller main.js that nobody can read
  --dev          allow localhost and http:// hosts (build and validate; dev has it by itself)
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, minify: { type: 'boolean' }, dev: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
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
  const built = await build(dir, { dev, minify: values.minify });
  for (const warning of built.warnings) console.error(`warning: ${warning}`);
  return built;
}

const outFolder = () => (values.out ? resolve(values.out) : join(dir, 'dist', 'plugin'));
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
    const map = join(outFolder(), 'main.js.map');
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
    // What the code imports from elsewhere, and the folders it is in.
    let used = new Set();
    const outside = new Set();
    // A build that failed does not say what it read: until one ends well, everything beside those files counts.
    let failed = false;
    const follows = (files) => {
      for (const folder of new Set(files.filter((file) => !within(join(dir, 'src'), file)).map(dirname))) {
        if (outside.has(folder)) continue;
        outside.add(folder);
        watch(folder, (_, name) => (failed || used.has(join(folder, name ?? ''))) && again()).on('error', () => outside.delete(folder));
      }
    };
    const make = async () => {
      let broken = [];
      const built = await intoFolder(true).catch((error) => {
        broken = error?.files ?? [];
        return problems(error);
      });
      failed = !built;
      // The file a failed build stopped at is followed too, or mending it, before any build ended well, is not heard.
      if (!built) return follows(broken);
      used = new Set(built.inputs.filter((file) => !within(join(dir, 'src'), file)));
      follows([...used]);
    };
    // Before the first build, and before it is said: what was saved ahead of a watch is not heard of.
    // The plugin's folder itself, for what is made or replaced in it: a watch on a file ends with that file.
    watch(dir, (_, name) => {
      if (name === 'src' || name === 'locales') follow(name);
      else if (name !== 'plugin.json') return;
      again();
    });
    for (const name of ['src', 'locales']) follow(name);
    await (running = make());
    console.log('watching for changes');
  }
} catch (error) {
  problems(error);
  process.exit(1);
}
