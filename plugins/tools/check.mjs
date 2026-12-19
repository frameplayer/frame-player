#!/usr/bin/env bun
// Checks catalog entries the way the pull request's workflow does (.github/workflows/plugins.yml):
//
//   fp-plugin catalog check plugins/org.example.shelf.json   # an author, before opening the PR
//   fp-plugin catalog fill plugins/org.example.shelf.json    # writes what the entry takes from its package
//   bun plugins/tools/check.mjs --changed BASE_SHA           # CI: every entry the PR adds or changes
//
// The kit's command runs this file: from the player's repository when it is there, and otherwise from the copy
// the published kit carries (`scripts/stage-package.mjs`). The copy has no player's repository around it: it
// rebuilds with the kit it came with, and `fill` writes that kit's commit into the entry.
//
// For each entry: its schema and file name; then the package is downloaded (HTTPS at every hop, at most
// 16 MiB), its size and the player's hash of its files compared, its plugin.json compared with the
// entry; then the release is rebuilt from `commit` with the plugin kit (`fp-plugin pack`) and must give
// the same hash. In CI it also checks who may open the PR (plugins/README.md, "Getting listed"). It
// writes what a reviewer reads to `--comment <file>` and exits 1 if anything is wrong.
//
// What it runs of the author's: their sources go through the kit's bundler, and `bun install
// --frozen-lockfile --ignore-scripts` installs their dependencies from their bun.lock with no install
// scripts and none of their bunfig.toml. CI runs it on `pull_request`, with a token that can read and
// nothing else, and no secrets.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { afterEdit } from './approval.mjs';
import { CARD, MAX_PACKAGE, cardOf, commentFor, entryProblems, manifestProblems, pictureProblems, readPackage, screenshotProblems } from './catalog.mjs';
import { MAX_ICON, iconOf } from './icon.mjs';
import { MAX_SCREENSHOT, MAX_SCREENSHOTS } from './screenshot.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/**
 * Whether this is the player's repository, or the published kit's copy (`catalog/tools/`, two folders
 * under the kit's root): that copy's kit is the one it came with, and `catalog/kit.json` says its commit.
 */
const ownKit = existsSync(join(repo, 'src-skathi', 'plugin-kit', 'package.json')) ? null : repo;
const APPROVED = 'plugin-approved';
const MAX_HOPS = 5;

const git = (args, opts = {}) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();

/** SemVer precedence (semver.org, 11), build metadata ignored: which of two versions is later. */
export function compareVersions(a, b) {
  const split = (v) => {
    const core = v.split('+', 1)[0];
    const dash = core.indexOf('-');
    return dash < 0 ? [core, null] : [core.slice(0, dash), core.slice(dash + 1)];
  };
  const [ma, pa] = split(a);
  const [mb, pb] = split(b);
  // As BigInt: a Number takes 1.0.9007199254740992 and 1.0.9007199254740993 for one version.
  const na = ma.split('.').map(BigInt);
  const nb = mb.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (na[i] !== nb[i]) return na[i] < nb[i] ? -1 : 1;
  if (pa === null || pb === null) return pa !== null ? -1 : pb !== null ? 1 : 0;
  const ia = pa.split('.');
  const ib = pb.split('.');
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    if (ia[i] === undefined) return -1;
    if (ib[i] === undefined) return 1;
    const da = /^\d+$/.test(ia[i]);
    const db = /^\d+$/.test(ib[i]);
    if (da && db) {
      const d = BigInt(ia[i]) - BigInt(ib[i]);
      if (d !== 0n) return d < 0n ? -1 : 1;
    } else if (da !== db) {
      return da ? -1 : 1;
    } else if (ia[i] !== ib[i]) {
      return ia[i] < ib[i] ? -1 : 1;
    }
  }
  return 0;
}

/** The bytes at `url`: HTTPS at every hop, at most `cap`. */
async function download(url, cap) {
  let at = new URL(url);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (at.protocol !== 'https:' || at.username || at.password) throw new Error(`${at.host}: only HTTPS, with no name or password in the address`);
    const answer = await fetch(at, { redirect: 'manual', signal: AbortSignal.timeout(60_000), headers: { 'user-agent': 'frameplayer-catalog-check' } });
    if (answer.status >= 300 && answer.status < 400) {
      const next = answer.headers.get('location');
      if (!next) throw new Error(`${at.host} leads nowhere`);
      at = new URL(next, at);
      continue;
    }
    if (!answer.ok) throw new Error(`${at.host} answered ${answer.status}`);
    if (Number(answer.headers.get('content-length') ?? 0) > cap) throw new Error(`the file is larger than ${cap} bytes`);
    const chunks = [];
    let size = 0;
    for await (const chunk of answer.body) {
      size += chunk.length;
      if (size > cap) throw new Error(`the file is larger than ${cap} bytes`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw new Error(`${at.host} leads on and on`);
}

/** The GitHub REST API, read-only, with the workflow's token when there is one. */
async function github(path) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'frameplayer-catalog-check' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const answer = await fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(30_000) });
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status} for ${path}`);
  return answer.json();
}

/** The GitHub GraphQL API, which alone says when an issue's description was last edited. It needs a token. */
async function githubGraph(query, variables) {
  if (!process.env.GITHUB_TOKEN) throw new Error('no token to ask GitHub with');
  const headers = { 'content-type': 'application/json', 'user-agent': 'frameplayer-catalog-check', authorization: `Bearer ${process.env.GITHUB_TOKEN}` };
  const answer = await fetch('https://api.github.com/graphql', { method: 'POST', headers, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30_000) });
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status} to a query`);
  const { data, errors } = await answer.json();
  if (errors?.length) throw new Error(errors.map((e) => e.message).join('; '));
  return data;
}

/** When the description of issue `number` was last edited (ISO 8601), or null where it never was. */
async function lastEditedAt(repository, number) {
  const [owner, name] = repository.split('/');
  const data = await githubGraph('query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){lastEditedAt}}}', { owner, name, number });
  const issue = data?.repository?.issue;
  if (!issue) throw new Error(`no issue #${number}`);
  return issue.lastEditedAt ?? null;
}

/** Every time `plugin-approved` was put on issue `number`, from its events, all their pages. */
async function labeledTimes(repository, number) {
  const times = [];
  for (let page = 1; ; page++) {
    const events = await github(`/repos/${repository}/issues/${number}/events?per_page=100&page=${page}`);
    times.push(...events.filter((e) => e.event === 'labeled' && e.label?.name === APPROVED).map((e) => e.created_at));
    if (events.length < 100) return times;
  }
}

/**
 * Whether the approval an issue carries is of its description as it stands: never edited, or the label
 * last put on after the last edit (`afterEdit`, the same reading as the edit's own late job). The
 * workflow that takes the label off after an edit runs late; until it has, the label still stands over
 * words nobody approved, and this check must not pass them.
 */
export function approvalOfText(labeledAt, editedAt) {
  return editedAt == null || afterEdit(labeledAt, editedAt) === 'keep';
}

/**
 * Whether the rebuild installs dependencies first: any kind an install brings, optional and peer ones
 * included, since a plugin may import a package it lists only there.
 */
export function hasDependencies(manifest) {
  if (!manifest || typeof manifest !== 'object') return false;
  return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some((kind) => Object.keys(manifest[kind] ?? {}).length > 0);
}

/** The listing issue a pull request names in its description: `Listing: #12`. */
export function listingOf(body) {
  const found = [...String(body ?? '').matchAll(/^\s*Listing:\s*#(\d{1,7})\s*$/gim)].map((m) => Number(m[1]));
  return new Set(found).size === 1 ? found[0] : null;
}

/**
 * The answers of a "List a plugin" issue (.github/ISSUE_TEMPLATE/list-a-plugin.yml) by their labels, as
 * GitHub writes a form into the issue: `### <label>`, a blank line, the answer.
 */
export function issueFields(body) {
  const fields = {};
  let label = null;
  let lines = [];
  const end = () => {
    if (label !== null && !Object.hasOwn(fields, label)) fields[label] = lines.join('\n').trim();
  };
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      end();
      label = heading[1];
      lines = [];
    } else lines.push(line);
  }
  end();
  return fields;
}

/** Whether the approved issue's form names exactly this id and this repository (any case, one slash after it at most). */
export function issueNames(body, entry) {
  const fields = issueFields(body);
  const repository = (fields.Repository ?? '').replace(/\/$/, '').toLowerCase();
  return { id: fields['Plugin id'] === entry.id, repository: repository === entry.repository.toLowerCase() };
}

/** Who may open this PR for this entry (plugins/README.md). Problems as lines. */
async function approvalProblems(entry, was) {
  const author = process.env.PR_AUTHOR;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!author || !repository) return { problems: [], notes: ['Not a pull request: who may list it was not checked.'] };
  const problems = [];
  const notes = [];
  if (was) {
    if (!(was.maintainers ?? []).some((m) => m.toLowerCase() === author.toLowerCase())) {
      problems.push(`@${author} is not among the listed maintainers of ${entry.id}: a maintainer of the catalog decides`);
    }
    if (was.repository !== entry.repository) problems.push('the repository changed: a maintainer of the catalog decides');
    if (JSON.stringify(was.maintainers) !== JSON.stringify(entry.maintainers)) notes.push('⚠️ The maintainers change.');
    if (compareVersions(entry.version, was.version) <= 0 && entry.hash !== was.hash) problems.push(`version ${entry.version} is not later than the listed ${was.version}`);
    return { problems, notes };
  }
  const number = listingOf(process.env.PR_BODY);
  if (!number) return { problems: ['a new entry names its approved issue in the description, on a line of its own: `Listing: #<number>`'], notes };
  if (entry.listing !== number) problems.push(`the entry's \`listing\` is ${entry.listing ?? 'missing'}, the description names #${number}`);
  let issue;
  try {
    issue = await github(`/repos/${repository}/issues/${number}`);
  } catch (e) {
    return { problems: [...problems, `issue #${number} cannot be read: ${e.message}`], notes };
  }
  if (issue.pull_request) problems.push(`#${number} is a pull request, not a "List a plugin" issue`);
  if (!(issue.labels ?? []).some((l) => (typeof l === 'string' ? l : l.name) === APPROVED)) problems.push(`issue #${number} is not approved (no \`${APPROVED}\` label)`);
  else {
    // The approval is of the text it was given to: an edit after it is not approved by it.
    try {
      const [editedAt, labeledAt] = await Promise.all([lastEditedAt(repository, number), labeledTimes(repository, number)]);
      if (!approvalOfText(labeledAt, editedAt)) problems.push(`issue #${number}'s description was edited at ${editedAt}, after \`${APPROVED}\` was last put on: a maintainer reads it and approves it again`);
    } catch (e) {
      problems.push(`when issue #${number} was approved and last edited cannot be read: ${e.message}`);
    }
  }
  if (issue.user?.login?.toLowerCase() !== author.toLowerCase()) problems.push(`issue #${number} was opened by @${issue.user?.login}, the pull request by @${author}`);
  // The form's own answers, compared whole: a longer id or repository that begins with this one is another.
  const named = issueNames(issue.body, entry);
  if (!named.id) problems.push(`issue #${number} does not name the id ${entry.id} under "Plugin id"`);
  if (!named.repository) problems.push(`issue #${number} does not name the repository ${entry.repository} under "Repository"`);
  if (!(entry.maintainers ?? []).some((m) => m.toLowerCase() === author.toLowerCase())) problems.push(`@${author} is not among the entry's maintainers`);
  return { problems, notes };
}

/** Whether `commit` is `of` or comes before it. */
function isAncestor(commit, of) {
  try {
    execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', commit, of], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The kit at `commit` of this repository, its dependencies installed, in a folder of its own. */
function kitAt(commit, work) {
  const dir = join(work, `kit-${commit.slice(0, 12)}`);
  if (existsSync(dir)) return dir;
  git(['-C', repo, 'cat-file', '-e', `${commit}^{commit}`]);
  execFileSync('sh', ['-c', `git -C "$0" archive "$1" src-skathi/plugin-kit | tar -x -C "$2"`, repo, commit, work], { stdio: 'inherit' });
  const unpacked = join(work, 'src-skathi', 'plugin-kit');
  try {
    execFileSync('bun', ['install', '--frozen-lockfile', '--ignore-scripts'], { cwd: unpacked, stdio: 'inherit' });
  } catch (error) {
    // Nothing is left under the name the next entry would take for a kit ready to use: it tries again.
    rmSync(join(work, 'src-skathi'), { recursive: true, force: true });
    throw error;
  }
  execFileSync('mv', [unpacked, dir]);
  return dir;
}

/** The package rebuilt from the entry's commit with the kit; its hash. */
function rebuilt(entry, kit, work) {
  const tags = git(['ls-remote', entry.repository, `refs/tags/${entry.tag}`, `refs/tags/${entry.tag}^{}`]);
  // A pattern of ls-remote also matches a ref that only ends in it (refs/tags/x/refs/tags/v1): the exact names only.
  const lines = tags.split('\n').filter(Boolean).map((l) => l.split('\t'));
  const peeled = lines.find(([, ref]) => ref === `refs/tags/${entry.tag}^{}`) ?? lines.find(([, ref]) => ref === `refs/tags/${entry.tag}`);
  if (!peeled) throw new Error(`the repository has no tag ${entry.tag}`);
  if (peeled[0] !== entry.commit) throw new Error(`the tag ${entry.tag} is at ${peeled[0].slice(0, 12)}, the entry says ${entry.commit.slice(0, 12)}`);
  const src = join(work, `src-${entry.id}`);
  git(['init', '-q', src]);
  git(['-C', src, 'fetch', '-q', '--depth', '1', entry.repository, entry.commit]);
  git(['-C', src, 'checkout', '-q', 'FETCH_HEAD']);
  // The folder is inside this checkout, links resolved: not another entry's checkout beside it, whose
  // files are not at this entry's commit.
  const root = realpathSync(src);
  const folder = realpathSync(resolve(root, entry.folder ?? '.'));
  if (folder !== root && !folder.startsWith(root + sep)) throw new Error('the folder is outside the repository at the commit');
  const manifest = existsSync(join(folder, 'package.json')) ? JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) : null;
  if (hasDependencies(manifest)) {
    if (!existsSync(join(folder, 'bun.lock'))) throw new Error('the plugin has dependencies and no bun.lock: a rebuild cannot be the same bytes without it');
    // The author's bunfig.toml is theirs to say where packages come from, not this check's: an empty one.
    const config = join(work, 'bunfig.toml');
    writeFileSync(config, '');
    execFileSync('bun', ['install', '--frozen-lockfile', '--ignore-scripts', `--config=${config}`], { cwd: folder, stdio: 'inherit' });
  }
  const out = join(work, `out-${entry.id}`);
  // From the work folder, so that no bunfig.toml of the author's is read when Bun starts the kit.
  execFileSync('bun', [join(kit, 'bin', 'fp-plugin.mjs'), 'pack', folder, '--out', out], { cwd: work, stdio: 'inherit' });
  const file = readdirSync(out).find((f) => f.endsWith('.fpplugin'));
  return readPackage(readFileSync(join(out, file))).hash;
}

/** The picture of the entry at `path`, beside it: where it is, and its bytes or null. A problem is thrown. */
const pictureAt = (path) => join(dirname(path), 'icons', `${basename(path, '.json')}.png`);
function pictureOf(path) {
  const at = pictureAt(path);
  const stat = lstatSync(at, { throwIfNoEntry: false });
  if (!stat) return null;
  // Not a link, as an entry is not; and nothing larger than a package could have brought is read.
  if (!stat.isFile()) throw new Error(`icons/${basename(at)} is not a regular file`);
  if (stat.size > MAX_ICON) throw new Error(`icons/${basename(at)} is larger than ${MAX_ICON / 1024} KiB`);
  return readFileSync(at);
}

/** The files of `screenshots/<id>/` beside the entry at `path`, by name. A problem is thrown. */
function screenshotsOf(path) {
  const id = basename(path, '.json');
  const all = join(dirname(path), 'screenshots');
  const folder = join(all, id);
  // Without a prototype: a file called `__proto__` is a file like another.
  const files = Object.create(null);
  // Neither folder is a link: one leads to files no review of this entry sees.
  for (const [at, name] of [[all, 'screenshots'], [folder, `screenshots/${id}`]]) {
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (!stat) return files;
    if (!stat.isDirectory()) throw new Error(`${name} is not a folder of its own`);
  }
  const names = readdirSync(folder);
  if (names.length > MAX_SCREENSHOTS) throw new Error(`screenshots/${id} holds ${names.length} files, and an entry has at most ${MAX_SCREENSHOTS}`);
  for (const name of names) {
    const stat = lstatSync(join(folder, name));
    if (!stat.isFile()) throw new Error(`screenshots/${id}/${name} is not a regular file`);
    if (stat.size > MAX_SCREENSHOT) throw new Error(`screenshots/${id}/${name} is larger than ${MAX_SCREENSHOT / 1024} KiB`);
    files[name] = readFileSync(join(folder, name));
  }
  return files;
}

/**
 * What the change between `base` and the checkout asks to check: `entries`, each entry it adds or changes and
 * each whose picture it touches, its icon or a screenshot, one taken away included; `strays`, what it leaves
 * in `plugins/icons` and `plugins/screenshots` that no entry there is the owner of.
 */
export function changedIn(root, base) {
  // Every path the change names, whatever git would call it: with rename detection a renamed entry is
  // an `R`, and a filter of `AM` passes it unchecked. NUL-separated: a name with a character outside
  // ASCII is otherwise quoted, and the quoted name is in no folder.
  const changed = git(['-C', root, 'diff', '-z', '--name-only', '--no-renames', `${base}...HEAD`, '--', 'plugins/*.json', 'plugins/icons', 'plugins/screenshots']).split('\0').filter(Boolean);
  const there = (p) => lstatSync(join(root, p), { throwIfNoEntry: false }) !== undefined;
  const entries = new Set();
  const strays = new Set();
  for (const path of changed) {
    const id = /^plugins\/(?:([^/]*)\.json|icons\/([^/]+)\.png)$/.exec(path)?.slice(1).find((part) => part !== undefined);
    if (id !== undefined) {
      const entry = `plugins/${id}.json`;
      const picture = `plugins/icons/${id}.png`;
      if (there(entry)) entries.add(entry);
      // Its entry was deleted, or never came.
      else {
        if (there(picture)) strays.add(picture);
        if (there(`plugins/screenshots/${id}`)) strays.add(`plugins/screenshots/${id}`);
      }
      continue;
    }
    const shot = /^plugins\/screenshots\/([^/]+)\/[^/]+$/.exec(path)?.[1];
    const owner = shot === undefined ? null : `plugins/${shot}.json`;
    if (owner && there(owner)) entries.add(owner);
    else if (path.startsWith('plugins/screenshots') && there(path)) strays.add(path);
    else if ((path === 'plugins/icons' || path.startsWith('plugins/icons/')) && there(path)) strays.add(path);
  }
  return { entries: [...entries].sort().map((p) => join(root, p)), strays: [...strays].sort() };
}

async function checkEntry(path, base, work, values) {
  const fileName = basename(path);
  const problems = [];
  const notes = [];
  // A file of its own, not a link: what a link leads to can change in a commit that touches no entry,
  // which this check never sees and the site would publish.
  if (!lstatSync(path).isFile()) return { entry: { id: fileName, version: '?' }, was: null, problems: ['not a regular file: an entry is never a link'], notes };
  let entry;
  try {
    entry = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return { entry: { id: fileName, version: '?' }, was: null, problems: [`not JSON: ${e.message}`], notes };
  }
  problems.push(...entryProblems(entry, fileName));
  let was = null;
  if (base) {
    try {
      was = JSON.parse(git(['-C', repo, 'show', `${base}:plugins/${fileName}`]));
    } catch {
      was = null;
    }
  }
  if (problems.length) return { entry, was, problems, notes };
  try {
    problems.push(...pictureProblems(entry, pictureOf(path)));
  } catch (e) {
    problems.push(e.message);
  }
  try {
    problems.push(...screenshotProblems(entry, screenshotsOf(path)));
  } catch (e) {
    problems.push(e.message);
  }
  const approval = await approvalProblems(entry, was);
  problems.push(...approval.problems);
  notes.push(...approval.notes);
  try {
    const bytes = await download(entry.package, Math.min(entry.size, MAX_PACKAGE));
    if (bytes.length !== entry.size) problems.push(`the package is ${bytes.length} bytes, the entry says ${entry.size}`);
    const pack = readPackage(bytes);
    if (pack.hash !== entry.hash) problems.push(`the package's files hash to ${pack.hash}, the entry says ${entry.hash}`);
    problems.push(...manifestProblems(entry, pack.manifest, pack.files));
  } catch (e) {
    problems.push(`the package: ${e.message}`);
  }
  if (values['no-rebuild']) {
    notes.push('The package was not rebuilt (`--no-rebuild`).');
  } else {
    try {
      if (ownKit) {
        // Outside the player's repository: the kit this copy came with. The pull request's check uses the
        // kit at the entry's `kit` commit, which `fill` wrote from this same kit.
        const hash = rebuilt(entry, ownKit, work);
        const which = `the kit installed here (${kitOf().version})`;
        if (entry.kit && entry.kit !== kitOf().commit) notes.push(`⚠️ The entry names the kit at ${entry.kit.slice(0, 12)}; this is ${which}, from ${String(kitOf().commit).slice(0, 12)}.`);
        if (hash === entry.hash) notes.push(`✅ Rebuilt from ${entry.commit.slice(0, 12)} with ${which}: the same files.`);
        else problems.push(`rebuilt from ${entry.commit.slice(0, 12)} with ${which}, the files hash to ${hash}: the release is not that source`);
        return { entry, was, problems, notes };
      }
      const kitCommit = entry.kit ?? base ?? git(['-C', repo, 'rev-parse', 'HEAD']);
      // The kit that rebuilds is a merged one: a commit only the pull request has would be its own
      // judge of what the release is.
      if (entry.kit && base && !isAncestor(entry.kit, base)) throw new Error(`the kit commit ${entry.kit.slice(0, 12)} is not on the base branch`);
      const hash = rebuilt(entry, kitAt(kitCommit, work), work);
      if (hash === entry.hash) notes.push(`✅ Rebuilt from ${entry.commit.slice(0, 12)} with the kit at ${kitCommit.slice(0, 12)}: the same files.`);
      else problems.push(`rebuilt from ${entry.commit.slice(0, 12)} with the kit at ${kitCommit.slice(0, 12)}, the files hash to ${hash}: the release is not that source`);
    } catch (e) {
      problems.push(`the rebuild: ${e.message.split('\n')[0]}`);
    }
  }
  return { entry, was, problems, notes };
}

/**
 * `--fill`: the entry's fields that are its package's — the version, the API, the hosts, the media hosts and
 * permissions, the size, the hash and the card's words and look — written from the package at `package`, so an
 * author does not copy them by hand. What only a person can say (the summary, the category, what the
 * source is, the release's tag and commit) is left as it is. The published kit's copy also writes `kit`,
 * the commit that kit was published from, which the pull request's check rebuilds with. The icon itself is
 * written beside the entry, `icons/<id>.png`, where a reviewer sees it.
 */
async function fill(path) {
  const entry = JSON.parse(readFileSync(path, 'utf8'));
  const bytes = await download(entry.package, MAX_PACKAGE);
  const pack = readPackage(bytes);
  const m = pack.manifest;
  const card = cardOf(m, pack.files);
  const out = { ...entry, version: m.version, api: m.api ?? 1, size: bytes.length, hash: pack.hash, hosts: m.hosts ?? [], userHosts: !!m.userHosts };
  if (m.mediaHosts?.length) out.mediaHosts = m.mediaHosts;
  else delete out.mediaHosts;
  out.permissions = (m.permissions ?? []).map((p) => (typeof p === 'string' ? p : p?.name));
  if (ownKit && kitOf().commit) out.kit = kitOf().commit;
  for (const key of CARD) {
    if (card[key] === undefined) delete out[key];
    else out[key] = card[key];
  }
  writePicture(pictureAt(path), out.icon === undefined ? null : iconOf(m.icon).bytes);
  writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`${path}: written from ${entry.package}`);
}

/** The picture written, or taken away (`null`). Never through a link, which would change a file of somewhere else. */
export function writePicture(picture, bytes) {
  const folder = dirname(picture);
  const [beside, there] = [folder, picture].map((path) => lstatSync(path, { throwIfNoEntry: false }));
  if (beside && !beside.isDirectory()) throw new Error(`${folder} is not a folder of its own`);
  if (beside && there && !there.isFile()) throw new Error(`${picture} is not a regular file`);
  if (!bytes) return rmSync(picture, { force: true });
  mkdirSync(folder, { recursive: true });
  const part = `${picture}.${randomUUID()}.part`;
  try {
    writeFileSync(part, bytes, { flag: 'wx' });
    renameSync(part, picture);
  } catch (error) {
    // What went wrong is the error to show, also when the leftover cannot be removed.
    try {
      rmSync(part, { force: true });
    } catch {}
    throw error;
  }
}

/** The published kit's version and the commit it was published from (`catalog/kit.json`). */
function kitOf() {
  const at = join(repo, 'catalog', 'kit.json');
  return existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) : { version: '?', commit: null };
}

/** The command, `args` as after `check.mjs` on its command line. Gives the exit code. */
export async function run(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { changed: { type: 'string' }, comment: { type: 'string' }, 'no-rebuild': { type: 'boolean' }, fill: { type: 'boolean' } },
  });
  if (values.fill) {
    for (const path of positionals) await fill(resolve(path));
    return 0;
  }
  if (values.changed && ownKit) throw new Error('--changed is the pull request\'s: it needs the player\'s repository');
  let paths = positionals;
  let strays = [];
  const base = values.changed ?? null;
  if (base) {
    const changed = changedIn(repo, base);
    paths = changed.entries;
    strays = changed.strays;
  }
  const work = mkdtempSync(join(tmpdir(), 'fp-catalog-'));
  const results = [];
  try {
    for (const path of paths) results.push(await checkEntry(path, base, work, values));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  // A picture no entry names is nobody's: the site does not publish it, and it is not left behind a delisted plugin.
  for (const path of strays) results.push({ entry: { id: path, version: '' }, was: null, problems: ['a picture with no entry that names it: `plugins/icons/` holds `<id>.png` of listed plugins and `plugins/screenshots/<id>/` their screenshots, and nothing else'], notes: [] });
  const failed = results.some((r) => r.problems.length);
  const comment = [
    '<!-- plugin-catalog-check -->',
    results.length ? results.map(commentFor).join('\n\n---\n\n') : 'No catalog entry is added or changed here.',
    '',
    '_This comment is written by the catalog check; the review is a person’s. Nothing reaches viewers before a merge._',
  ].join('\n');
  if (values.comment) writeFileSync(values.comment, comment);
  console.log(comment);
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`check: ${e.message}`);
      process.exit(1);
    },
  );
}
