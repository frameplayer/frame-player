// The coloured icon and the accent: what is taken, and how the picture gets into the package.
import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { build, BuildError, pack } from '../lib/build.mjs';
import { contrast, pngProblem } from '../lib/icon.mjs';
import { PICTURES, png } from './png.mjs';
import { folder } from './run.mjs';

const Section = { 'src/Section.svelte': '<fp-text>hi</fp-text>' };
const withIcon = (bytes, icon = 'icon.png') => folder({ ...Section, [icon]: bytes }, { icon });
const refused = (dir, pattern) => assert.rejects(build(dir), (e) => e instanceof BuildError && pattern.test(e.message));
const listed = async (manifest) => build(folder(Section, manifest));

test('an icon is a whole, still, square PNG of 64 to 512 pixels, at most 32 KiB', () => {
  for (const [what, bytes, says] of PICTURES) {
    const problem = pngProblem(bytes);
    if (says) assert.match(String(problem), says, what);
    else assert.equal(problem, null, what);
  }
});

test('the picture goes into plugin.json, and the package keeps its three kinds of file', async () => {
  const picture = png(128);
  const built = await build(withIcon(picture));
  assert.deepEqual(Object.keys(built.files).sort(), ['main.js', 'plugin.json']);
  const manifest = JSON.parse(built.files['plugin.json'].toString());
  assert.equal(manifest.icon, `data:image/png;base64,${picture.toString('base64')}`);
  // The same sources in another folder are the same bytes, and another picture is another package.
  const hash = async (dir) => pack(await build(dir)).hash;
  assert.equal(await hash(withIcon(picture)), pack(built).hash);
  assert.notEqual(await hash(withIcon(png(128, 128, { colour: [200, 40, 90] }))), pack(built).hash);
  // The largest one fits.
  await build(withIcon(PICTURES.find(([what]) => what.startsWith('32 KiB'))[1]));
});

test('a picture the player refuses is refused by the build, by its name', async () => {
  await refused(withIcon(png(128, 64)), /the icon icon\.png is 128 by 64, and an icon is square/);
  await refused(withIcon(Buffer.from('GIF89a')), /the icon icon\.png is not a PNG/);
  await refused(folder(Section, { icon: 'icon.png' }), /the icon icon\.png is not there/);
  await refused(folder({ ...Section, 'icon.png/a': 'x' }, { icon: 'icon.png' }), /is not a file/);
  await refused(folder({ ...Section, assets: 'x' }, { icon: 'assets/icon.png' }), /the icon assets\/icon\.png is not there/);
});

test("an icon is a file of the plugin's own folder", async () => {
  await build(withIcon(png(), 'assets/icon.png'));
  const data = `data:image/png;base64,${png().toString('base64')}`;
  for (const icon of ['../icon.png', 'a/../../icon.png', './icon.png', '/icon.png', 'a//icon.png', 'a\\icon.png', 'C:/icon.png', 'https://example.com/icon.png', data, '', 7, null]) {
    await refused(folder(Section, { icon }), /"icon" must be the path of a PNG inside the plugin's folder/);
  }
});

test('an icon behind a link is refused, its folder included', { skip: process.platform === 'win32' }, async () => {
  const elsewhere = folder({ 'icon.png': png() });
  const file = folder(Section, { icon: 'icon.png' });
  symlinkSync(join(elsewhere, 'icon.png'), join(file, 'icon.png'));
  await refused(file, /behind a link/);
  const inside = folder(Section, { icon: 'assets/icon.png' });
  symlinkSync(elsewhere, join(inside, 'assets'), 'dir');
  await refused(inside, /behind a link/);
  // The plugin's folder may be reached through one.
  const real = withIcon(png());
  const linked = join(folder({}), 'plugin');
  symlinkSync(real, linked, 'dir');
  await build(linked);
});

test('an accent is # and six hex digits, kept in lower case', async () => {
  const built = await listed({ accent: '#22B8C9' });
  assert.equal(JSON.parse(built.files['plugin.json'].toString()).accent, '#22b8c9');
  for (const accent of ['22b8c9', '#22b', '#22b8c9ff', '#22b8cg', 'teal', '', 7, null]) await assert.rejects(listed({ accent }), /"accent" must be a colour/);
});

test("an accent that is hard to see on the player's sheet is a warning, and no more", async () => {
  const said = async (accent) => (await listed({ accent })).warnings.filter((w) => w.includes('accent'));
  assert.deepEqual(await said('#22b8c9'), []);
  assert.match((await said('#1a2b6d')).join(), /"accent" #1a2b6d is hard to see .* the catalog asks for 3/);
  assert.equal((await said('#1D1D23')).length, 1);
  assert.equal(contrast('#1d1d23', '#1d1d23'), 1);
  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
});
