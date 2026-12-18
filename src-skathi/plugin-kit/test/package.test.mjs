// The package: what goes in, that it is the same bytes each time, and what is refused.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, BuildError, pack, writeBuild } from '../lib/build.mjs';
import { checkManifest } from '../lib/manifest.mjs';
import { folder } from './run.mjs';

const Section = { 'src/Section.svelte': '<fp-text>hi</fp-text>' };
const refused = async (files, manifest, pattern) => {
  await assert.rejects(build(folder(files, manifest)), (e) => e instanceof BuildError && pattern.test(String(e.message)));
};

test('two builds of the same sources in two folders are the same bytes', async () => {
  const files = { ...Section, 'locales/ru.json': '{"a":"б"}', 'locales/en.json': '{"a":"b"}' };
  const sums = [];
  for (let i = 0; i < 2; i++) {
    const dir = folder(files);
    const { name, bytes } = pack(await build(dir));
    assert.equal(name, 'test-plugin-1.0.0.fpplugin');
    sums.push(createHash('sha256').update(bytes).digest('hex'));
  }
  assert.equal(sums[0], sums[1]);
});

test('a manifest that is not right is refused with what is wrong', async () => {
  await refused(Section, { id: 'Bad Id' }, /id/);
  await refused(Section, { api: 2 }, /api/);
  await refused(Section, { hosts: ['http://films.example'] }, /hosts/);
  await refused(Section, { hosts: ['*'] }, /hosts/);
  await refused(Section, { permissions: [{ name: 'everything' }] }, /everything/);
  await refused(Section, { sections: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, title: id })) }, /sections/);
});

test('a media host is a host, goes with something to load for, and needs no net', async () => {
  const open = [{ name: 'player.open' }];
  await build(folder(Section, { mediaHosts: ['video.example.com', '*.cdn.example.com', 'v.example.com:8443'], permissions: open }));
  await build(folder(Section, { mediaHosts: ['video.example.com'] }));
  for (const host of ['http://video.example.com', 'https://video.example.com', 'video.example.com/a', '*', 'localhost', '192.168.1.2']) await refused(Section, { mediaHosts: [host], permissions: open }, /host/);
  await refused(Section, { mediaHosts: null }, /"mediaHosts" must be a list/);
  await refused(Section, { mediaHosts: Array.from({ length: 17 }, (_, i) => `v${i}.example.com`) }, /more than 16 media hosts/);
  await refused(Section, { mediaHosts: ['video.example.com'], permissions: [{ name: 'net' }] }, /"net" goes with/);
  assert.deepEqual(checkManifest({ id: 'test-plugin', name: 'T', version: '1.0.0', api: 1, permissions: [{ name: 'toast' }], mediaHosts: ['video.example.com'] }).errors, ['"mediaHosts" goes with the permission "player.open", a section or "settings": true']);
  assert.deepEqual(checkManifest({ id: 'test-plugin', name: 'T', version: '1.0.0', api: 1, permissions: [], settings: true, mediaHosts: ['video.example.com'] }), { errors: [], warnings: [] });
});

test('what the player would refuse at the install is refused here', async () => {
  for (const id of ['state.json', 'state.json.backup']) await refused(Section, { id }, /"id"/);
  await build(folder(Section, { id: 'state.jsonx' }));
  // The glyph as the player reads it (`valid_glyph`): spaces before the first move and nothing else, 2048 characters.
  for (const glyph of ['\tM0 0', '\nM0 0', 'M0\t0', 'L0 0', 'M' + '0'.repeat(2048)]) await refused(Section, { glyph }, /"glyph"/);
  await build(folder(Section, { glyph: '  M0 0L24 24' }));
  await build(folder(Section, { glyph: 'M' + '0'.repeat(2047) }));
  await refused(Section, { permissions: [{ name: 'image', optional: true }] }, /"image" cannot be optional/);
  // The JSON as the player's parser reads it: a type that is not the field's is no default.
  await refused(Section, { hosts: null }, /"hosts" must be a list/);
  await refused(Section, { sections: [{ id: 7, title: 'x' }] }, /section 1: "id"/);
  await refused({ ...Section, 'locales/en.json': '{"7":"why"}' }, { permissions: [{ name: 'toast', reason: 7 }] }, /reason of "toast"/);
  for (const version of ['1.0.0-01', '1.0.0+.', '1.0.0+a..b', '1.0.0-']) await refused(Section, { version }, /"version"/);
  for (const version of ['1.0.0-beta.1', '1.0.0-0.3.7', '1.0.0-x-1', '1.0.0+001.sha-5']) await build(folder(Section, { version }));
  // Each number up to u64::MAX, as the player's parser takes it.
  await build(folder(Section, { version: '18446744073709551615.0.0' }));
  for (const version of ['18446744073709551616.0.0', '1.99999999999999999999.0']) await refused(Section, { version }, /"version"/);
  await refused(Section, { permissions: [{ name: ['toast'] }] }, /there is no permission/);
  await refused({ ...Section, locales: 'not a folder' }, {}, /locales: is a file/);
  await refused({ 'src/Section.svelte': '<fp-text lines={1.5}>hi</fp-text>' }, {}, /whole number/);
  // A key is held to 100 bytes, as the player counts it.
  const key = 'ключ'.repeat(13);
  await refused({ ...Section, 'locales/en.json': JSON.stringify({ [key]: 'a' }) }, {}, /is too long/);
  const langs = (n) => Object.fromEntries(['en', ...Array.from({ length: n - 1 }, (_, i) => `x${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))}`)].map((l) => [`locales/${l}.json`, '{}']));
  await build(folder({ ...Section, ...langs(32) }));
  await refused({ ...Section, ...langs(33) }, {}, /more than 32 languages/);
});

test('one language in two files is refused, where a disk can hold both', async (t) => {
  const dir = folder({ ...Section, 'locales/en.json': '{}', 'locales/pt-BR.json': '{}', 'locales/pt-br.json': '{}' });
  if (readdirSync(join(dir, 'locales')).length < 3) return t.skip('this disk ignores case');
  await assert.rejects(build(dir), /pt-br\.json and locales\/pt-BR\.json are the same language/);
});

test('the types take an import of a module by its whole name', () => {
  const kit = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
  const dir = folder({
    'tsconfig.json': JSON.stringify({ extends: kit('tsconfig.plugin.json'), include: ['src'] }),
    'src/value.svelte.ts': 'export const value = 1;',
    'src/plugin.ts': "import { value } from './value.svelte.ts';\nexport default value;",
  });
  execFileSync(process.execPath, [kit('node_modules/typescript/bin/tsc'), '-p', dir], { encoding: 'utf8' });
});

test('a manifest that is no object is said to be wrong, as every other', async () => {
  const dir = folder(Section);
  writeFileSync(join(dir, 'plugin.json'), 'null');
  await assert.rejects(build(dir), (e) => e instanceof BuildError && /not an object/.test(e.message));
});

test('a file the player would not read for its length is refused, measured as it is written', async () => {
  const texts = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, 'x'.repeat(1500)]));
  await refused({ ...Section, 'locales/en.json': JSON.stringify(texts) }, {}, /locales\/en\.json is \d+ KiB, and the player takes 256/);
  const sized = (n) => ({ 'src/Section.svelte': `<script>const big = '${'x'.repeat(n)}';</script><fp-text>{big.length}</fp-text>` });
  const empty = (await build(folder(sized(1)), { minify: false })).files['main.js'].length;
  // Four MiB with the notices at its end, and less without them.
  await build(folder(sized(4096 * 1024 - empty)));
  await refused(sized(4096 * 1024 - empty + 100), {}, /main\.js is 4097 KiB, and the player takes 4096/);
});

test('the script carries the notices of the kit and of Svelte, and the kit ships its own', async () => {
  const { files } = await build(folder(Section));
  const text = files['main.js'].toString();
  const end = text.slice(text.lastIndexOf('/*!'));
  for (const notice of ['Copyright (c) 2026 the Frame Player authors', 'Svelte Contributors', 'The above copyright notice and this permission notice']) assert.ok(end.includes(notice), notice);
  assert.equal(end.split('*/').length, 2);
  const kit = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(kit.license, 'MIT');
  assert.ok(kit.files.includes('LICENSE') && !kit.files.includes('harness'));
});

test('a build takes out the languages its last build wrote, and nothing of a folder no build wrote', async () => {
  const out = folder({ 'locales/de.json': '{}', 'locales/notes.txt': 'mine' });
  const built = await build(folder({ ...Section, 'locales/en.json': '{"a":"b"}' }));
  writeBuild(built, out);
  // No build stood there: the author's files stay.
  assert.ok(existsSync(join(out, 'locales/de.json')));
  writeFileSync(join(out, 'locales/fr.json'), '{}');
  writeBuild(built, out);
  assert.deepEqual(readdirSync(join(out, 'locales')).sort(), ['en.json', 'notes.txt']);
  mkdirSync(join(out, 'locales', 'sub'));
  writeBuild(built, out);
  assert.ok(existsSync(join(out, 'locales', 'sub')));
});

test('a build refuses to write through a link in its folder', async () => {
  const elsewhere = folder({ 'en.json': '{"mine":"kept"}' });
  const out = folder({ 'main.js.map': '{}' });
  symlinkSync(elsewhere, join(out, 'locales'), 'dir');
  const built = await build(folder({ ...Section, 'locales/en.json': '{"a":"b"}' }));
  assert.throws(() => writeBuild(built, out), (e) => e instanceof BuildError && /is a link/.test(String(e.message)));
  assert.equal(readFileSync(join(elsewhere, 'en.json'), 'utf8'), '{"mine":"kept"}');
});
