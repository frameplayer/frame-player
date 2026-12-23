// `fp-plugin create`, and `bun create @frameplayer/plugin`: a new plugin from `template/`, the kit as its
// dependency, installed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { API, checkManifest } from './manifest.mjs';

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMPLATE = join(KIT, 'template');
/** A file npm leaves out of every package under its own name: it travels as `gitignore`. */
const RENAMED = { gitignore: '.gitignore' };
/** What a plugin's repository is called before its own name (docs/publishing.md), and the GitHub topic it carries. */
const PREFIX = 'frameplayer-plugin-';
const TOPIC = 'frameplayer2-plugin';
/** The host of the template's sample, which answers nobody: what stands there until the author names theirs. */
const SAMPLE_HOST = 'archive.example.com';
/** What the README's install button names until the author says which repository the plugin is in. */
const NO_REPOSITORY = 'OWNER/REPOSITORY';
/** `<owner>/<repository>` as GitHub allows them, and as the install page reads them (site/src/plugin-from.ts). */
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

export const USAGE = `bun create @frameplayer/plugin [folder] [options]

In a terminal it asks for what is not given, shows it all and writes nothing before you agree.
A folder is best named as its repository will be: ${PREFIX}my-archive.

  --name <name>          its name, as a viewer reads it
  --author <author>      who makes it, as a viewer reads it
  --id <id>              the plugin's id, which never changes: your-name.my-archive
  --description <text>   one sentence about it
  --host <host>          the site its films come from: api.example.com
  --repository <o/name>  its repository on GitHub, for the README's install button: anna/${PREFIX}archive
  --server               its films come from the viewer's own server, at an address they give
  --no-install           write the files and install nothing
  --yes, -y              ask nothing: what is not given is made from the folder's name
`;

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '');
const title = (text) => text.replace(/[-_.]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase()).slice(0, 60) || 'My plugin';
/** A folder's own name, without what says that it is a plugin of the player's: `frameplayer-plugin-archive` is `archive`. */
const ownName = (base) => base.replace(/^frame-?player2?-plugin-(?=.)/i, '');
/** The id offered: the author's part, then the plugin's. A name in another script gives no letters for it. */
function idOf(author, own) {
  const plugin = slug(own).slice(0, 32).replace(/-+$/, '') || 'plugin';
  const id = `${slug(author ?? '').slice(0, 30).replace(/-+$/, '') || 'example'}.${plugin}`;
  // Some beginnings are a name Windows keeps for itself (`aux.archive`).
  return problemOf('id', id) ? `example.${plugin}` : id;
}

/** What is wrong with one field of a new plugin, as the kit's own check of `plugin.json` says it; null when nothing is. */
export function problemOf(field, value) {
  if (field === 'repository') return REPOSITORY.test(value) ? null : '"repository" must be <owner>/<repository>, as on GitHub';
  const manifest = { id: 'example.plugin', name: 'x', version: '0.1.0', api: API, permissions: [] };
  if (field === 'host') Object.assign(manifest, { hosts: [value], permissions: [{ name: 'net' }] });
  else manifest[field] = value;
  return checkManifest(manifest).errors[0] ?? null;
}

function files(dir, at = '') {
  return readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir, join(at, e.name)) : [join(at, e.name)]));
}

/** The kit's own version, which the new plugin depends on. */
export const kitVersion = () => JSON.parse(readFileSync(join(KIT, 'package.json'), 'utf8')).version;

/**
 * What the new plugin is, from what was given and the folder's name. `author` and `description` stay
 * undefined when nobody gave them: the template then has no author, and its own sentence in every language.
 */
export function defaults(base, { id, name, author, description, host, server = false, repository } = {}) {
  const own = ownName(base);
  return { id: id ?? idOf(author, own), name: name ?? title(own), author, description, repository, ...(server ? { server } : { host: host ?? SAMPLE_HOST }) };
}

function folderProblem(dir) {
  if (!existsSync(dir)) return null;
  if (!statSync(dir).isDirectory()) return `${dir} is a file`;
  return readdirSync(dir).length ? `${dir} is not empty` : null;
}

/**
 * Writes a new plugin into `dir`, which is not there or is empty. `id` and `name` as given, `author`,
 * `description` and `host` where they are; `server`, that the films are on the viewer's own server, whose address
 * they give, and not on `host`; `repository`, `<owner>/<name>` on GitHub, which the README's install button names; `kit`, the range of `@frameplayer/plugin` it depends on. Gives the
 * files written, relative to `dir`.
 */
export function scaffold(dir, { id, name, author, description, host = SAMPLE_HOST, server = false, repository, kit = `^${kitVersion()}` }) {
  for (const [field, value] of Object.entries({ id, name, author, description, host, repository })) {
    const problem = value === undefined ? null : problemOf(field, value);
    if (problem) throw new Error(problem);
  }
  const taken = folderProblem(dir);
  if (taken) throw new Error(taken);
  // The check of a host forgives the spaces around it; an address in the code does not.
  host = host.trim();
  // The template's sentence holds both, and a manifest's has 300 characters.
  if (name.length + host.length > 250) description ??= name;
  const values = {
    id,
    name,
    host,
    package: slug(basename(dir)) || 'plugin',
    kit,
    repository: repository ?? NO_REPOSITORY,
    repositoryNote: repository ? '' : ` Replace ${NO_REPOSITORY} with this repository's, in both links.`,
  };
  const written = [];
  const parts = ['common', server ? 'server' : 'site'].map((part) => join(TEMPLATE, part));
  for (const [part, file] of parts.flatMap((from) => files(from).map((name) => [from, name]))) {
    const json = file.endsWith('.json');
    // Into JSON as a string's inside, so that a name with a quote in it is still JSON.
    let text = readFileSync(join(part, file), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, key) => (json ? JSON.stringify(values[key]).slice(1, -1) : values[key]));
    // The author's sentence stands in every language until it is translated, as the name does.
    if (json && description) text = text.replace(/^( *"(?:manifest\.)?description": ).*(?=,$)/m, (_, key) => key + JSON.stringify(description));
    if (file === 'plugin.json' && author) text = text.replace(/^ *"description": .*\n/m, (line) => `  "author": ${JSON.stringify(author)},\n${line}`);
    const to = join(dirname(file), RENAMED[basename(file)] ?? basename(file));
    mkdirSync(join(dir, dirname(to)), { recursive: true });
    writeFileSync(join(dir, to), text);
    written.push(to);
  }
  return written;
}

/** The name git signs this person's commits with, offered as the author; nothing when there is none. */
function gitName() {
  const { status, stdout } = spawnSync('git', ['config', 'user.name'], { encoding: 'utf8' });
  const name = status === 0 ? stdout.trim() : '';
  return name && !problemOf('author', name) ? name : '';
}

/**
 * The questions, through `ask(text)`, which gives one line typed, and `say(text)`. What `given` holds is not asked. Gives
 * `{ dir, ...fields }`, or null when the person said no at the end.
 */
export async function dialog(given, { ask, say, author: guess = '' }) {
  const question = async (text, fallback, problem) => {
    for (;;) {
      const answer = (await ask(fallback ? `${text} (${fallback}): ` : `${text}: `)).trim() || fallback;
      const wrong = problem(answer);
      if (!wrong) return answer;
      say(`  ${wrong}`);
    }
  };
  const field = (name, text, fallback) => given[name] ?? question(text, fallback, (v) => (v ? problemOf(name, v) : null));

  let { folder } = given;
  const name = await field('name', 'Name, as a viewer reads it', folder ? defaults(basename(resolve(folder))).name : 'My plugin');
  folder ??= await question('Folder, named as its repository will be', PREFIX + (slug(name) || 'my-plugin'), (v) => folderProblem(resolve(v)));
  const dir = resolve(folder);
  const author = (await field('author', 'Author, as a viewer reads it', guess)) || undefined;
  // The name's own letters first: the folder may be called anything.
  const id = await field('id', 'Id, which never changes', idOf(author, slug(name) ? name : ownName(basename(dir))));
  const description = (await field('description', 'One sentence about it (may wait)', '')) || undefined;
  let { server, host } = given;
  if (!server && host === undefined) {
    say('Its films come from\n  1  a site\n  2  the viewer\'s own server, at an address they give');
    server = (await question('1 or 2', '1', (v) => (/^[12]$/.test(v) ? null : '1 or 2'))) === '2';
  }
  if (!server) host = await field('host', 'The site\'s host', SAMPLE_HOST);
  const repository = (await field('repository', 'Its repository on GitHub, owner/name (may wait)', '')) || undefined;

  const rows = { Folder: dir, Name: name, Author: author ?? 'none', Id: id, Description: description ?? 'the sample\'s', Films: server ? 'the viewer\'s own server' : host, Repository: repository ?? 'not yet' };
  say(`\n${Object.entries(rows).map(([key, value]) => `  ${key.padEnd(13)}${value}`).join('\n')}\n`);
  const yes = await question('Write it? yes or no', 'yes', (v) => (/^(y|yes|n|no)$/i.test(v) ? null : 'yes or no'));
  return /^y/i.test(yes) ? { dir, id, name, author, description, repository, ...(server ? { server } : { host }) } : null;
}

/** The dialog in this terminal; null when it was left, by an answer or by Ctrl+C or Ctrl+D. */
async function inTerminal(given) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // A question to a closed interface is never answered.
  const left = new Promise((done) => rl.once('close', () => done(null)));
  rl.once('SIGINT', () => rl.close());
  try {
    return await Promise.race([left, dialog(given, { ask: (text) => rl.question(text), say: (text) => console.log(text), author: gitName() })]);
  } finally {
    rl.close();
  }
}

/** The command: `args` as after `create`. Gives the exit code. */
export async function create(args) {
  const text = { type: 'string' };
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { id: text, name: text, author: text, description: text, host: text, repository: text, server: { type: 'boolean' }, 'no-install': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, help: { type: 'boolean', short: 'h' } },
    }));
  } catch (error) {
    console.error(`error: ${error.message}\n\n${USAGE}`);
    return 2;
  }
  const interactive = !values.yes && process.stdin.isTTY && process.stdout.isTTY;
  if (values.help || positionals.length > 1 || (!positionals.length && !interactive)) {
    console.error(USAGE);
    return values.help ? 0 : 2;
  }
  const { id, name, author, description, host, server, repository } = values;
  if (server && host !== undefined) {
    console.error('error: --host is a site\'s, and --server has no site: give one of them');
    return 2;
  }
  const given = { folder: positionals[0], id, name, author, description, host, server, repository };
  // What was given is checked before the first question, not after the last.
  for (const [field, value] of Object.entries({ id, name, author, description, host, repository })) {
    const problem = value === undefined ? null : problemOf(field, value);
    if (problem) {
      console.error(`error: ${problem}`);
      return 2;
    }
  }
  const taken = given.folder === undefined ? null : folderProblem(resolve(given.folder));
  if (taken) {
    console.error(`error: ${taken}`);
    return 2;
  }
  let plugin;
  if (interactive) {
    plugin = await inTerminal(given);
    if (!plugin) {
      console.log('\nNothing was written.');
      return 1;
    }
  } else {
    const dir = resolve(given.folder);
    plugin = { dir, ...defaults(basename(dir), given) };
  }
  const { dir, ...fields } = plugin;
  try {
    scaffold(dir, fields);
  } catch (error) {
    console.error(`error: ${error.message}`);
    return 2;
  }
  const at = relative(process.cwd(), dir) || '.';
  console.log(`${fields.id}: a new plugin in ${at}`);
  if (!values['no-install']) {
    // Bun runs this command, and installs with itself.
    const install = spawnSync(process.execPath, ['install'], { cwd: dir, stdio: 'inherit' });
    if (install.status !== 0) {
      console.error(`error: the install did not end well: run \`bun install\` in ${at}`);
      return 1;
    }
  }
  console.log(`\n  cd ${at}${values['no-install'] ? '\n  bun install' : ''}\n  bun run dev\n\nwith Settings → Plugins → Developer mode on in the player.\nOn GitHub, give the repository the topic ${TOPIC}: that is where people look for plugins.\nThe README's install button works from the first release: git tag v0.1.0 && git push origin v0.1.0${fields.repository ? '' : `\n(and put the repository in the README in place of ${NO_REPOSITORY})`}.`);
  return 0;
}
