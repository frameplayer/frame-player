// `fp-plugin create`, and `bun create @frameplayer/plugin`: a new plugin from `template/`, the kit as its
// dependency, installed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMPLATE = join(KIT, 'template');
/** As `lib/manifest.mjs` holds a plugin's id. */
const ID = /^[a-z0-9](?:[a-z0-9]|[.-](?=[a-z0-9])){1,62}[a-z0-9]$/;
/** A file npm leaves out of every package under its own name: it travels as `gitignore`. */
const RENAMED = { gitignore: '.gitignore' };

export const USAGE = `bun create @frameplayer/plugin <folder> [--id <id>] [--name <name>] [--no-install] [--yes]

  --id <id>       the plugin's id, which never changes: example.my-plugin (asked when not given)
  --name <name>   its name, as a viewer reads it (asked when not given)
  --no-install    write the files and install nothing
  --yes, -y       ask nothing: what is not given is made from the folder's name
`;

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'plugin';
const title = (text) => text.replace(/[-_.]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase()).slice(0, 60) || 'My plugin';

function files(dir, at = '') {
  return readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir, join(at, e.name)) : [join(at, e.name)]));
}

/** The kit's own version, which the new plugin depends on. */
export const kitVersion = () => JSON.parse(readFileSync(join(KIT, 'package.json'), 'utf8')).version;

/**
 * Writes a new plugin into `dir`, which is not there or is empty. `id` and `name` as given; `kit`, the range of
 * `@frameplayer/plugin` it depends on. Gives the files written, relative to `dir`.
 */
export function scaffold(dir, { id, name, kit = `^${kitVersion()}` }) {
  if (!ID.test(id)) throw new Error(`"${id}" is not an id: 3 to 64 lower-case letters and digits, with single dots and hyphens between them`);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} is not empty`);
  const values = { id, name, package: slug(basename(dir)), kit };
  const written = [];
  for (const file of files(TEMPLATE)) {
    const json = file.endsWith('.json');
    // Into JSON as a string's inside, so that a name with a quote in it is still JSON.
    const text = readFileSync(join(TEMPLATE, file), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, key) => (json ? JSON.stringify(values[key]).slice(1, -1) : values[key]));
    const to = join(dirname(file), RENAMED[basename(file)] ?? basename(file));
    mkdirSync(join(dir, dirname(to)), { recursive: true });
    writeFileSync(join(dir, to), text);
    written.push(to);
  }
  return written;
}

async function ask(question, fallback) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(`${question} (${fallback}): `)).trim() || fallback;
  } finally {
    rl.close();
  }
}

/** The command: `args` as after `create`. Gives the exit code. */
export async function create(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { id: { type: 'string' }, name: { type: 'string' }, 'no-install': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help || positionals.length !== 1) {
    console.error(USAGE);
    return values.help ? 0 : 2;
  }
  const dir = resolve(positionals[0]);
  const base = basename(dir);
  const interactive = !values.yes && process.stdin.isTTY;
  let id = values.id ?? `example.${slug(base)}`;
  let name = values.name ?? title(base);
  if (interactive && !values.id) {
    for (;;) {
      id = await ask('The plugin\'s id, which never changes', id);
      if (ID.test(id)) break;
      console.error('  3 to 64 lower-case letters and digits, with single dots and hyphens between them');
    }
  }
  if (interactive && !values.name) name = await ask('Its name', name);
  try {
    scaffold(dir, { id, name });
  } catch (error) {
    console.error(`error: ${error.message}`);
    return 2;
  }
  const at = relative(process.cwd(), dir) || '.';
  console.log(`${id}: a new plugin in ${at}`);
  if (!values['no-install']) {
    // Bun runs this command, and installs with itself.
    const install = spawnSync(process.execPath, ['install'], { cwd: dir, stdio: 'inherit' });
    if (install.status !== 0) {
      console.error(`error: the install did not end well: run \`bun install\` in ${at}`);
      return 1;
    }
  }
  console.log(`\n  cd ${at}${values['no-install'] ? '\n  bun install' : ''}\n  bun run dev\n\nthen in the player, Settings → Plugins, point it at ${join(at, 'dist', 'plugin')}.`);
  return 0;
}
