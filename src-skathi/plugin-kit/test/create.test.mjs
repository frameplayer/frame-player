// `fp-plugin create` and the two packages `bun create` runs: what a new plugin is, and that the three
// packages are published at one version (.github/workflows/plugin-kit.yml).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from '../lib/build.mjs';
import { kitVersion, scaffold } from '../lib/create.mjs';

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
    assert.throws(() => scaffold(join(dir, 'a'), { id: 'Bad Id', name: 'x' }), /not an id/);
    writeFileSync(join(dir, 'kept.txt'), 'mine');
    assert.throws(() => scaffold(dir, { id: 'example.x', name: 'x' }), /not empty/);
    assert.ok(!existsSync(join(dir, 'plugin.json')));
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
