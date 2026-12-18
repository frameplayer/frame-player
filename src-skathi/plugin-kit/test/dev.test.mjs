// `fp-plugin dev`: what is made or replaced while it runs is built too.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { devLinkDir, removeDevLink, writeDevLink } from '../lib/dev-link.mjs';
import { png } from './png.mjs';
import { folder } from './run.mjs';

async function until(what) {
  for (let i = 0; i < 2400; i++) {
    if (what()) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  assert.fail(`never: ${what}`);
}

// Never the player's own folder: what a test's dev offers goes to a folder of its own.
const running = (dir, ...more) => running.in(mkdtempSync(join(tmpdir(), 'fp-dev-links-')), dir, ...more);
running.in = (links, dir, ...more) => {
  const env = { ...process.env, FPUI_PLUGIN_DEV_DIR: links };
  const dev = spawn(process.execPath, [fileURLToPath(new URL('../bin/fp-plugin.mjs', import.meta.url)), 'dev', dir, ...more], { env });
  const it = { said: '', ended: null, kill: () => dev.kill(), builds: () => it.said.split(' in ').length - 1 };
  for (const from of [dev.stdout, dev.stderr]) from.on('data', (data) => (it.said += data));
  dev.on('exit', (code) => (it.ended = code ?? 'killed'));
  return it;
};

/** Until it watches; one that ended first (a Node older than the kit takes, say) fails at once with what it said. */
async function watching(dev) {
  await until(() => dev.said.includes('watching') || dev.ended !== null);
  assert.ok(dev.said.includes('watching'), `fp-plugin dev ended (${dev.ended}) before watching: ${dev.said}`);
}

test('dev takes a new locales folder, a manifest replaced more than once, and one that was no object', async () => {
  const dir = folder({ 'src/Section.svelte': '<fp-text>hi</fp-text>' });
  const at = (...parts) => join(dir, ...parts);
  const built = (...parts) => (existsSync(at('dist', 'plugin', ...parts)) ? readFileSync(at('dist', 'plugin', ...parts), 'utf8') : '');
  const manifest = JSON.parse(readFileSync(at('plugin.json'), 'utf8'));
  const replace = (value) => {
    writeFileSync(at('plugin.json.new'), JSON.stringify(value));
    renameSync(at('plugin.json.new'), at('plugin.json'));
  };
  const dev = running(dir);
  try {
    await watching(dev);
    mkdirSync(at('locales'));
    writeFileSync(at('locales', 'en.json'), '{"a":"one"}');
    await until(() => built('locales', 'en.json').includes('one'));
    writeFileSync(at('locales', 'en.json'), '{"a":"two"}');
    await until(() => built('locales', 'en.json').includes('two'));
    for (const version of ['1.0.1', '1.0.2']) {
      replace({ ...manifest, version });
      await until(() => built('plugin.json').includes(version));
    }
    replace(null);
    await until(() => dev.said.includes('plugin.json is not an object'));
    replace({ ...manifest, version: '1.0.3' });
    await until(() => built('plugin.json').includes('1.0.3'));
  } finally {
    dev.kill();
  }
});

test('dev hears the icon: changed, put back, and in a folder of its own made while it runs', async () => {
  const pictures = [[34, 184, 201], [200, 40, 90], [250, 200, 60], [90, 90, 240]].map((colour) => png(64, 64, { colour }));
  const dir = folder({ 'src/Section.svelte': '<fp-text>hi</fp-text>', 'icon.png': pictures[0] }, { icon: 'icon.png' });
  const at = (...parts) => join(dir, ...parts);
  const shows = (picture) => existsSync(at('dist', 'plugin', 'plugin.json')) && readFileSync(at('dist', 'plugin', 'plugin.json'), 'utf8').includes(picture.toString('base64'));
  const dev = running(dir);
  try {
    await watching(dev);
    assert.ok(shows(pictures[0]), dev.said);
    writeFileSync(at('icon.png'), pictures[1]);
    await until(() => shows(pictures[1]));
    writeFileSync(at('icon.png'), 'not a picture');
    await until(() => dev.said.includes('the icon icon.png is not a PNG'));
    writeFileSync(at('icon.png'), pictures[0]);
    await until(() => shows(pictures[0]));
    const manifest = JSON.parse(readFileSync(at('plugin.json'), 'utf8'));
    writeFileSync(at('plugin.json'), JSON.stringify({ ...manifest, icon: 'assets/icon.png' }));
    await until(() => dev.said.includes('the icon assets/icon.png is not there'));
    mkdirSync(at('assets'));
    writeFileSync(at('assets', 'icon.png'), pictures[2]);
    await until(() => shows(pictures[2]));
    writeFileSync(at('assets', 'icon.png'), pictures[3]);
    await until(() => shows(pictures[3]));
    // A folder that leads round to itself is said, and the watch goes on.
    if (process.platform !== 'win32') symlinkSync('round', at('round'));
    writeFileSync(at('plugin.json'), JSON.stringify({ ...manifest, icon: 'round/icon.png' }));
    await until(() => /the icon round\/icon\.png is (behind a link|not there)/.test(dev.said));
    writeFileSync(at('plugin.json'), JSON.stringify(manifest));
    await until(() => shows(pictures[0]));
  } finally {
    dev.kill();
  }
});

test('dev follows what the code imports from beside the plugin, and not what it writes into the sources itself', async () => {
  const beside = folder({ 'words.js': "export const word = 'first';" });
  const dir = folder({ 'src/Section.svelte': `<script>import { word } from '../../${beside.split(/[\\/]/).at(-1)}/words.js';</script><fp-text>{word}</fp-text>` });
  const out = join(dir, 'src', 'output');
  const script = () => (existsSync(join(out, 'main.js')) ? readFileSync(join(out, 'main.js'), 'utf8') : '');
  const dev = running(dir, '--out', out);
  try {
    await watching(dev);
    writeFileSync(join(dir, 'src', 'extra.js'), '');
    await until(() => dev.builds() > 1);
    await new Promise((done) => setTimeout(done, 1500));
    assert.ok(dev.builds() < 4, dev.said);
    writeFileSync(join(beside, 'words.js'), "export const word = 'second';");
    await until(() => script().includes("'second'") || script().includes('"second"'));
    // Another file beside it, broken at first: the build that failed names none, and the mended one is built.
    writeFileSync(join(beside, 'more.js'), 'export const word = ;');
    writeFileSync(join(dir, 'src', 'Section.svelte'), readFileSync(join(dir, 'src', 'Section.svelte'), 'utf8').replace('words.js', 'more.js'));
    await until(() => dev.said.includes('more.js'));
    await new Promise((done) => setTimeout(done, 300));
    writeFileSync(join(beside, 'more.js'), "export const word = 'third';");
    await until(() => script().includes("'third'") || script().includes('"third"'));
  } finally {
    dev.kill();
  }
});

test('dev hears an imported file mended when no build has ended well yet', async () => {
  const beside = folder({ 'words.js': 'export const word = ;' });
  const dir = folder({ 'src/Section.svelte': `<script>import { word } from '../../${beside.split(/[\\/]/).at(-1)}/words.js';</script><fp-text>{word}</fp-text>` });
  const out = join(dir, 'dist', 'plugin');
  const script = () => (existsSync(join(out, 'main.js')) ? readFileSync(join(out, 'main.js'), 'utf8') : '');
  const dev = running(dir);
  try {
    await watching(dev);
    assert.ok(dev.said.includes('words.js'), dev.said);
    await new Promise((done) => setTimeout(done, 300));
    writeFileSync(join(beside, 'words.js'), "export const word = 'mended';");
    await until(() => script().includes("'mended'") || script().includes('"mended"'));
  } finally {
    dev.kill();
  }
});

test('dev offers each build to the player, and takes the offer back when it ends', async () => {
  const dir = folder({ 'src/Section.svelte': '<fp-text>hi</fp-text>' });
  const links = mkdtempSync(join(tmpdir(), 'fp-dev-links-'));
  const { id } = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
  const entry = join(links, `${id}.json`);
  const read = () => (existsSync(entry) ? JSON.parse(readFileSync(entry, 'utf8')) : null);
  const dev = running.in(links, dir);
  try {
    await watching(dev);
    await until(() => read() !== null);
    const first = read();
    assert.equal(first.id, id);
    assert.equal(first.path, join(dir, 'dist', 'plugin'));
    writeFileSync(join(dir, 'src', 'Section.svelte'), '<fp-text>there</fp-text>');
    await until(() => read()?.build !== first.build);
  } finally {
    dev.kill();
  }
  await until(() => dev.ended !== null);
  assert.equal(read(), null, 'the offer goes with dev');
});

test('dev with --no-link offers nothing', async () => {
  const dir = folder({ 'src/Section.svelte': '<fp-text>hi</fp-text>' });
  const links = mkdtempSync(join(tmpdir(), 'fp-dev-links-'));
  const dev = running.in(links, dir, '--no-link');
  try {
    await watching(dev);
    assert.ok(!existsSync(join(links, `${JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')).id}.json`)));
  } finally {
    dev.kill();
  }
});

test("the player's folder for the offers is the one the player reads", () => {
  assert.equal(devLinkDir({ FPUI_PLUGIN_DEV_DIR: '/x' }, 'darwin', '/Users/anna'), '/x');
  assert.equal(devLinkDir({}, 'darwin', '/Users/anna'), join('/Users/anna', 'Library', 'Application Support', 'app.frameplayer2', 'plugins-dev'));
  assert.equal(devLinkDir({ APPDATA: 'C:\\Users\\anna\\AppData\\Roaming' }, 'win32', ''), join('C:\\Users\\anna\\AppData\\Roaming', 'app.frameplayer2', 'plugins-dev'));
  assert.equal(devLinkDir({}, 'linux', '/home/anna'), null);
});

test("a run takes back only its own offer", () => {
  const links = mkdtempSync(join(tmpdir(), 'fp-dev-links-'));
  const file = writeDevLink(links, 'org.example.shelf', '/a', '1', 'first');
  writeDevLink(links, 'org.example.shelf', '/b', '2', 'second');
  removeDevLink(file, 'first');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).path, '/b', "the second checkout's offer stays");
  removeDevLink(file, 'second');
  assert.ok(!existsSync(file));
});
