#!/usr/bin/env node
// Version 2's release: the player's beta and the plugin kit, from the changesets in `.changeset-v2/`.
//
//   node src-skathi/scripts/set-version.mjs            what is released now, and what the pending changesets call for
//   node src-skathi/scripts/set-version.mjs release    the release commit's files: the next beta and its notes, the kit's
//                                                      next version and its changelog, the changesets deleted
//   node src-skathi/scripts/set-version.mjs check      the gate: the changesets, the notes, and the kit's files against
//                                                      its last release
//
// A changeset names what it changes in its frontmatter: `"frameplayer"` the player, `"@frameplayer/plugin"` the kit
// its authors install, one or both. The player's lines go into `changelog-v2/<version>.md` and `src-skathi/VERSION`
// takes the next beta; the kit's into `plugin-kit/CHANGELOG.md`, and its version moves in the four places that
// carry it (the kit and the two create packages, which pin it). Pushing the commit to `main` with its tag releases
// them: `release-v2.yml` builds the `v<VERSION>` tag pushed, `plugin-kit.yml` publishes a kit version npm lacks.
//
// The kit is held to its changesets: `plugin-kit/release.json` keeps a hash of what its package carried at its
// last release, and `check` fails when the files differ and no pending changeset names the kit. A change to them
// that is not worth a version of its own says so with `"@frameplayer/plugin": none`: the next release records it.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bumpFor, checkRelease, readChangesets, renderRelease } from '../../scripts/changelog.mjs';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = dirname(here);
const KIT = '@frameplayer/plugin';
const CHANGESETS = join(repo, '.changeset-v2');
const NOTES = join(repo, 'changelog-v2');
const VERSION_FILE = join(here, 'VERSION');
const kit = join(here, 'plugin-kit');
const KIT_RELEASE = join(kit, 'release.json');
const KIT_CHANGELOG = join(kit, 'CHANGELOG.md');
/** The kit's package and the two create packages, which pin it. */
const KIT_PACKAGES = ['package.json', 'create/scoped/package.json', 'create/global/package.json'].map((f) => join(kit, f));
/** What `plugin-kit.yml` publishes from outside the kit's folder (`scripts/stage-package.mjs`). */
const STAGED = ['check.mjs', 'catalog.mjs', 'approval.mjs', 'icon.mjs', 'screenshot.mjs', 'index-file.mjs'].map((f) => `plugins/tools/${f}`).concat('plugins/schema/entry.schema.json');

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const json = (path) => JSON.parse(read(path));
const BETA = /^(\d+\.\d+\.\d+)-beta\.(\d+)$/;

/** The next version: a beta's number moves by one; a version out of beta by the bump. */
export function nextVersion(version, bump) {
  const beta = BETA.exec(version);
  if (beta) return `${beta[1]}-beta.${Number(beta[2]) + 1}`;
  const [major, minor, patch] = version.split('.').map(Number);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** The files the kit's package is made of, tracked, as the package lists them, and what is staged into it. */
function kitFiles() {
  const listed = json(join(kit, 'package.json')).files.filter((f) => f !== 'catalog');
  const created = ['scoped', 'global'].flatMap((kind) => {
    const dir = `create/${kind}`;
    return [...json(join(kit, dir, 'package.json')).files, 'package.json'].map((f) => `${dir}/${f}`);
  });
  const paths = [...listed, 'package.json', ...created].map((f) => `src-skathi/plugin-kit/${f}`).concat(STAGED);
  const out = execFileSync('git', ['-C', repo, 'ls-files', '-z', '--', ...paths], { encoding: 'utf8' });
  return out.split('\0').filter(Boolean).sort();
}

/** The kit's files that differ from the index, or are not in it: a hash of them would not be what is committed. */
function kitUncommitted() {
  const paths = ['src-skathi/plugin-kit', ...STAGED];
  const out = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all', '--', ...paths], { encoding: 'utf8' });
  return out.split('\n').filter((l) => l && !/plugin-kit\/(node_modules|catalog)\/|create\/[^/]+\/LICENSE$/.test(l));
}

/** A package file without the versions a release writes: what it says apart from them. */
function versionless(text) {
  const p = JSON.parse(text);
  delete p.version;
  if (p.dependencies?.[KIT]) delete p.dependencies[KIT];
  return JSON.stringify(p);
}

/** What the kit's package carries, as one hash: the files by path, the package files without their versions. */
export function kitContents() {
  const hash = createHash('sha256');
  for (const file of kitFiles()) {
    const path = join(repo, file);
    if (!existsSync(path)) continue;
    const text = read(path);
    const own = KIT_PACKAGES.includes(path);
    hash.update(`${file}\0${own ? versionless(text) : text}\0`);
  }
  return hash.digest('hex');
}

function pending() {
  try {
    return readChangesets({ dir: CHANGESETS, others: [KIT] });
  } catch (error) {
    console.error(`The changesets in .changeset-v2/ need fixing first:\n  ${error.message.split('\n').join('\n  ')}`);
    process.exit(1);
  }
}

const playerVersion = () => read(VERSION_FILE).trim();
const kitVersion = () => json(join(kit, 'package.json')).version;
const forPlayer = (changes) => changes.filter((c) => c.type);
const forKit = (changes) => changes.filter((c) => c.releases[KIT]);

function report() {
  const { changes } = pending();
  const record = json(KIT_RELEASE);
  console.log(`Frame Player 2 ${playerVersion()}, plugin kit ${kitVersion()}.`);
  const player = forPlayer(changes);
  const kitChanges = forKit(changes);
  console.log(player.length ? `${player.length} pending change(s) to the player: the next beta.` : 'No pending change to the player.');
  if (kitChanges.length) console.log(`${kitChanges.length} pending change(s) to the kit: ${bumpFor(kitChanges, KIT) ? `a ${bumpFor(kitChanges, KIT)} bump` : 'none worth a version'}.`);
  if (record.contents !== kitContents()) console.log(`The kit's files differ from its release ${record.version}.`);
}

function check() {
  const problems = [];
  let changes = [];
  try {
    changes = readChangesets({ dir: CHANGESETS, others: [KIT] }).changes;
  } catch (error) {
    problems.push(...error.message.split('\n').map((p) => `.changeset-v2/${p}`));
  }
  const version = playerVersion();
  if (!existsSync(join(NOTES, `${version}.md`))) problems.push(`changelog-v2/${version}.md is missing: the version was set without this script, which writes it`);
  else problems.push(...checkRelease(`${version}.md`, NOTES));
  const record = json(KIT_RELEASE);
  if (record.version !== kitVersion()) problems.push(`plugin-kit/release.json says ${record.version} and the kit's package ${kitVersion()}: the version was set without this script`);
  for (const path of KIT_PACKAGES.slice(1)) {
    const p = json(path);
    if (p.version !== kitVersion() || p.dependencies?.[KIT] !== kitVersion()) problems.push(`${path.slice(repo.length + 1)} does not carry the kit's version ${kitVersion()}`);
  }
  if (record.contents !== kitContents() && !forKit(changes).length) {
    problems.push(
      `the plugin kit's package changed since its release ${record.version}, and no changeset in .changeset-v2/ names "${KIT}". ` +
        `Add one ("${KIT}": patch, or minor for something new), or "${KIT}": none for a change not worth a version of its own.`,
    );
  }
  if (problems.length) {
    console.error(`Version 2's release:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`Version 2's release: ${version}, kit ${kitVersion()}, ${changes.length} pending changeset(s).`);
}

/** The kit's changelog with a release on top. */
function kitChangelog(version, date, changes) {
  const item = (c) => `- **${c.headline.replace(/[.!?…:]?$/, '.')}**${c.detail ? ` ${c.detail}` : ''}`;
  const fresh = changes.filter((c) => c.releases[KIT] === 'minor' || c.releases[KIT] === 'major');
  const fixes = changes.filter((c) => c.releases[KIT] === 'patch');
  const entry = [
    `## ${version} (${date})`,
    '',
    ...(fresh.length ? ['### New', '', ...fresh.map(item), ''] : []),
    ...(fixes.length ? ['### Improvements and fixes', '', ...fixes.map(item), ''] : []),
  ].join('\n');
  const text = read(KIT_CHANGELOG);
  const at = text.indexOf('\n## ');
  return at < 0 ? `${text.trimEnd()}\n\n${entry}` : `${text.slice(0, at + 1)}${entry}\n${text.slice(at + 1)}`;
}

function release() {
  const { changes, summary, files } = pending();
  const date = new Date().toISOString().slice(0, 10);
  const player = forPlayer(changes);
  const kitChanges = forKit(changes);
  const kitBump = bumpFor(kitChanges, KIT);
  const loose = kitUncommitted();
  if (loose.length) {
    console.error(`Commit or discard the kit's changes first: the release records a hash of what is committed.\n  ${loose.join('\n  ')}`);
    process.exit(1);
  }
  const contents = kitContents();
  const record = json(KIT_RELEASE);
  if (record.contents !== contents && !kitChanges.length) {
    console.error(`The plugin kit changed since ${record.version} and no changeset names "${KIT}": see \`check\`.`);
    process.exit(1);
  }
  if (!player.length && !kitChanges.length) {
    console.error('No pending changesets in .changeset-v2/: nothing to release.');
    process.exit(1);
  }

  // Everything is worked out and checked before anything is written, so a refusal leaves the tree as it was.
  let kitNow = kitVersion();
  const kitWrites = [];
  if (kitBump) {
    kitNow = nextVersion(kitNow, kitBump);
    for (const path of KIT_PACKAGES) {
      const out = read(path)
        .replace(/("version"\s*:\s*")[^"]+(")/, `$1${kitNow}$2`)
        .replace(new RegExp(`("${KIT.replace('/', '\\/')}"\\s*:\\s*")[^"]+(")`), `$1${kitNow}$2`);
      const p = JSON.parse(out);
      if (p.version !== kitNow || (path !== KIT_PACKAGES[0] && p.dependencies?.[KIT] !== kitNow)) {
        console.error(`Could not set the kit's version ${kitNow} in ${path.slice(repo.length + 1)}: nothing was written.`);
        process.exit(1);
      }
      kitWrites.push([path, out]);
    }
  }

  if (player.length) {
    const next = nextVersion(playerVersion(), bumpFor(player));
    const notes = join(NOTES, `${next}.md`);
    if (existsSync(notes)) {
      console.error(`changelog-v2/${next}.md already exists.`);
      process.exit(1);
    }
    writeFileSync(notes, renderRelease({ version: next, date, changes: player, summary }));
    const problems = checkRelease(`${next}.md`, NOTES);
    if (problems.length) {
      unlinkSync(notes);
      console.error(`The notes would not pass the check, so nothing was written:\n  ${problems.join('\n  ')}\nA summary changeset (empty frontmatter) gives the release a summary of its own.`);
      process.exit(1);
    }
    writeFileSync(VERSION_FILE, `${next}\n`);
    console.log(`Frame Player 2 ${next}: changelog-v2/${next}.md from ${player.length} changeset(s).`);
    if (!summary) console.log('No summary changeset was written, so the summary is the first change\'s first sentence: worth a look.');
  }

  if (kitBump) {
    for (const [path, out] of kitWrites) writeFileSync(path, out);
    writeFileSync(KIT_CHANGELOG, kitChangelog(kitNow, date, kitChanges));
    console.log(`Plugin kit ${kitNow}: plugin-kit/CHANGELOG.md from ${kitChanges.length} changeset(s).`);
  } else if (kitChanges.length) {
    console.log(`The kit's changes are not worth a version of their own: ${kitNow} stays, and they are recorded as its contents.`);
  }
  // Recorded after the bump: the versions are not part of the hash, so it is the same either way.
  writeFileSync(KIT_RELEASE, `${JSON.stringify({ version: kitNow, contents: kitContents() }, null, 2)}\n`);

  for (const file of files) unlinkSync(file);
  console.log(player.length
    ? `\nDone. Commit, tag it v${readFileSync(VERSION_FILE, 'utf8').trim()} and push both: git push --atomic origin main <tag>`
    : '\nDone. Pushing this commit to main releases the kit.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [cmd] = process.argv.slice(2);
  if (!cmd) report();
  else if (cmd === 'check') check();
  else if (cmd === 'release') release();
  else {
    console.error('usage: set-version.mjs [check | release]');
    process.exit(2);
  }
}
