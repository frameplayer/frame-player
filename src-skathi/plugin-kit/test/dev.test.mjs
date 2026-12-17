// `fp-plugin dev`: what is made or replaced while it runs is built too.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { folder } from './run.mjs';

async function until(what) {
  for (let i = 0; i < 2400; i++) {
    if (what()) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  assert.fail(`never: ${what}`);
}

const running = (dir, ...more) => {
  const dev = spawn(process.execPath, [fileURLToPath(new URL('../bin/fp-plugin.mjs', import.meta.url)), 'dev', dir, ...more]);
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
