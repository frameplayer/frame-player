// `fp-plugin create` and the two packages `bun create` runs: what a new plugin is, and that the three
// packages are published at one version (.github/workflows/plugin-kit.yml).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { build } from '../lib/build.mjs';
import { startPlugin } from '../lib/testing.mjs';
import { defaults, dialog, kitVersion, problemOf, scaffold } from '../lib/create.mjs';

const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('a new plugin builds as it is written, in every language', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'fp-create-')), 'My "quoted" shelf');
  try {
    const written = scaffold(dir, { id: 'example.my-shelf', name: 'My "quoted" shelf' });
    assert.ok(written.includes('.gitignore'), 'gitignore travels under another name');
    assert.ok(!written.includes('gitignore'));
    const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
    assert.equal(manifest.id, 'example.my-shelf');
    assert.equal(manifest.name, 'My "quoted" shelf');
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    assert.equal(pkg.name, 'my-quoted-shelf');
    assert.equal(pkg.devDependencies['@frameplayer/plugin'], `^${kitVersion()}`);
    for (const lang of ['en', 'ru', 'zh']) assert.equal(JSON.parse(readFileSync(join(dir, 'locales', `${lang}.json`), 'utf8'))['manifest.name'], 'My "quoted" shelf');
    const { files, warnings } = await build(dir);
    assert.deepEqual(warnings, []);
    assert.ok(files['main.js'].length > 0);
    assert.equal(JSON.parse(files['plugin.json'].toString()).id, 'example.my-shelf');
  } finally {
    rmSync(join(dir, '..'), { recursive: true, force: true });
  }
});

test('create refuses an id the player would, and a folder with something in it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-create-'));
  try {
    assert.throws(() => scaffold(join(dir, 'a'), { id: 'Bad Id', name: 'x' }), /"id" must be/);
    writeFileSync(join(dir, 'kept.txt'), 'mine');
    assert.throws(() => scaffold(dir, { id: 'example.x', name: 'x' }), /not empty/);
    assert.ok(!existsSync(join(dir, 'plugin.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the folder\'s prefix is in neither the name nor the id', () => {
  const of = (base, given) => { const { id, name } = defaults(base, given); return [id, name]; };
  assert.deepEqual(of('frameplayer-plugin-film-archive'), ['example.film-archive', 'Film archive']);
  assert.deepEqual(of('frame-player-plugin-archive', { author: 'Anna K.' }), ['anna-k.archive', 'Archive']);
  assert.deepEqual(of('my-plugin'), ['example.my-plugin', 'My plugin']);
  for (const base of ['frameplayer-plugin-', 'frameplayer-plugin', 'архив', 'a'.repeat(100), `${'b'.repeat(31)}-c`]) {
    for (const author of [undefined, 'Анна', 'a'.repeat(80), 'aux', 'COM1']) assert.equal(problemOf('id', defaults(base, { author }).id), null, base);
  }
});

test('the author, the sentence and the host stand where the template had its own', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-create-'));
  try {
    scaffold(dir, { id: 'anna.archive', name: 'Archive', author: 'Anna "A"', description: 'Old $& films, "free"', host: 'films.example.org' });
    const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
    assert.equal(manifest.author, 'Anna "A"');
    assert.equal(manifest.description, 'Old $& films, "free"');
    assert.deepEqual(manifest.hosts, ['films.example.org']);
    for (const lang of ['en', 'ru', 'zh']) assert.equal(JSON.parse(readFileSync(join(dir, 'locales', `${lang}.json`), 'utf8'))['manifest.description'], 'Old $& films, "free"');
    assert.match(readFileSync(join(dir, 'src/sections/films.svelte'), 'utf8'), /https:\/\/films\.example\.org\/films\.json/);
    assert.deepEqual((await build(dir)).warnings, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The dialog answered by `answers`, one a question; gives what it made and what it asked and said. */
async function answered(given, answers, author) {
  const asked = [];
  const said = [];
  const left = [...answers];
  const ask = async (text) => {
    asked.push(text);
    assert.ok(left.length, `nothing to answer "${text}" with`);
    return left.shift();
  };
  const plugin = await dialog(given, { ask, say: (text) => said.push(text), author });
  assert.deepEqual(left, [], 'every answer was asked for');
  return { plugin, asked, said };
}

test('the dialog offers the next answer from the ones before it', async () => {
  const { plugin, asked } = await answered({}, ['Film archive', '', '', '', '', '', '', '', ''], 'Anna K');
  assert.match(asked[1], /\(frameplayer-plugin-film-archive\)/);
  assert.deepEqual({ ...plugin, dir: basename(plugin.dir) }, {
    dir: 'frameplayer-plugin-film-archive', id: 'anna-k.film-archive', name: 'Film archive', author: 'Anna K', description: undefined, repository: undefined, host: 'archive.example.com',
  });
});

test('the dialog asks again after a wrong answer, skips what was given, and takes a no', async () => {
  const { plugin, asked, said } = await answered({ folder: 'frameplayer-plugin-x', name: 'X', author: 'Anna', description: 'Films' }, ['Bad Id', 'anna.x', '3', '1', 'https://a.org/', 'a.org', 'github.com/anna/x', 'anna/frameplayer-plugin-x', 'maybe', 'no']);
  assert.equal(plugin, null);
  assert.equal(asked.length, 10);
  assert.match(said.find((s) => s.includes('repository')), /<owner>\/<repository>/);
  assert.match(said[0], /"id" must be/);
  assert.match(said.find((s) => s.includes('https')), /without https/);
});

test('a host with spaces around it, and a sentence too long for the manifest, still make a plugin that builds', async () => {
  for (const [name, host] of [['Archive', ' films.example.org\n'], ['n'.repeat(60), `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.org`]]) {
    const dir = mkdtempSync(join(tmpdir(), 'fp-create-'));
    try {
      scaffold(dir, { id: 'anna.archive', name, host });
      assert.ok(readFileSync(join(dir, 'src/sections/films.svelte'), 'utf8').includes(`'https://${host.trim()}/films.json'`));
      await build(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('a plugin for the viewer\'s own server asks for the address, and plays with the key', async () => {
  const { plugin, asked } = await answered({ folder: 'frameplayer-plugin-home', name: 'Home', author: 'Anna', description: 'Films' }, ['', '2', '', '']);
  assert.equal(asked.length, 4, 'no site to ask for');
  assert.equal(plugin.server, true);
  const dir = mkdtempSync(join(tmpdir(), 'fp-create-'));
  try {
    scaffold(dir, { ...plugin, dir: undefined });
    const { files, warnings } = await build(dir);
    assert.deepEqual(warnings, []);
    const manifest = JSON.parse(files['plugin.json'].toString());
    assert.equal(manifest.userHosts, true);
    assert.equal(manifest.hosts, undefined);

    let answer;
    const fresh = await startPlugin({ dir, requestOrigin: () => new Promise((done) => (answer = done)) });
    const page = await fresh.mount();
    await fresh.until(() => page.query('form'));
    await page.type('input', 'http://192.168.1.10:8080/web', { name: 'address' });
    await page.type('input', 'k1', { name: 'key' });
    await page.press('button', fresh.strings.next);
    await fresh.until(() => fresh.asked.length);
    assert.deepEqual(fresh.asked, ['http://192.168.1.10:8080']);
    await assert.rejects(page.press('button', fresh.strings.next), /is busy/);
    answer(false);
    await fresh.until(() => !('address' in fresh.storage));
    assert.ok(!('key' in fresh.secrets), 'nothing is kept after a no');
    await fresh.stop();

    const sent = [];
    const run = await startPlugin({
      dir, origins: ['http://192.168.1.10:8080'], storage: { address: 'http://192.168.1.10:8080' }, secrets: { key: 'k1' },
      fetch: async (url, init) => { sent.push([url, new Headers(init.headers).get('authorization')]); return Response.json([{ id: 'f1', title: 'The General', url: '/f1.mp4' }, { id: 'f2', title: 'Elsewhere', url: 'https://other.example.org/f2.mp4' }]); },
    });
    const films = await run.mount();
    await run.until(() => films.query('card'));
    await films.press('card', 'The General');
    assert.deepEqual(sent, [['http://192.168.1.10:8080/films.json', 'Bearer k1']]);
    assert.equal(run.opened[0].url, 'http://192.168.1.10:8080/f1.mp4');
    assert.equal(run.opened[0].headers.authorization, 'Bearer k1');
    await films.press('card', 'Elsewhere');
    assert.equal(run.opened[1].headers, undefined, 'the key is not for another server');

    // From the history, and only of the server it was played from.
    const { key, source } = run.opened[0];
    assert.ok(!source.includes('192.168'));
    const again = await run.open({ key, source });
    assert.equal(again.url, 'http://192.168.1.10:8080/f1.mp4');
    assert.equal(await run.open({ key, source: 'server-9' }), undefined);
    assert.deepEqual(run.errors, []);
    await run.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README offers the plugin from its repository, and the release workflow is the template\'s own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-create-'));
  try {
    const named = join(dir, 'named');
    const written = scaffold(named, { id: 'anna.archive', name: 'Archive', repository: 'anna/frameplayer-plugin-archive' });
    assert.ok(written.includes(join('.github', 'workflows', 'release.yml')));
    const readme = readFileSync(join(named, 'README.md'), 'utf8');
    assert.ok(readme.includes('https://frameplayer.app/plugins/install#anna/frameplayer-plugin-archive'));
    assert.ok(readme.includes('https://github.com/anna/frameplayer-plugin-archive/releases/latest'));
    assert.ok(!/OWNER|\{\{|undefined/.test(readme), readme);
    // The button stands before anything about building.
    assert.ok(readme.indexOf('install-button.svg') < readme.indexOf('bun install'));
    // GitHub's own expressions are not the template's.
    const workflow = readFileSync(join(named, '.github/workflows/release.yml'), 'utf8');
    assert.equal(workflow, readFileSync(new URL('../template/common/.github/workflows/release.yml', import.meta.url), 'utf8'));
    assert.ok(workflow.includes('${{ github.token }}'));

    const unnamed = join(dir, 'unnamed');
    scaffold(unnamed, { id: 'anna.archive', name: 'Archive' });
    const plain = readFileSync(join(unnamed, 'README.md'), 'utf8');
    assert.ok(plain.includes('install#OWNER/REPOSITORY') && plain.includes('Replace OWNER/REPOSITORY'));
    assert.throws(() => scaffold(join(dir, 'bad'), { id: 'anna.archive', name: 'Archive', repository: 'https://github.com/anna/x' }), /"repository" must be/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the kit and the two create packages are one version, and each create package depends on exactly it', () => {
  const kit = json('../package.json');
  for (const kind of ['scoped', 'global']) {
    const pkg = json(`../create/${kind}/package.json`);
    assert.equal(pkg.version, kit.version, kind);
    assert.equal(pkg.dependencies[kit.name], kit.version, kind);
    assert.equal(pkg.repository.url, kit.repository.url, kind);
  }
  assert.equal(json('../create/scoped/package.json').name, '@frameplayer/create-plugin');
  assert.equal(json('../create/global/package.json').name, 'create-frameplayer-plugin');
  assert.equal(kit.exports['./create'], './lib/create.mjs');
  for (const dir of ['template', 'catalog']) assert.ok(kit.files.includes(dir), dir);
});
