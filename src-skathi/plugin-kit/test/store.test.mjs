// What a plugin keeps: the order of its changes, and a permission the viewer withholds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folder, settle, start } from './run.mjs';

const manifest = { permissions: [{ name: 'storage' }, { name: 'secrets', optional: true }, { name: 'toast', optional: true }] };
const pressed = async (code, native) => {
  const p = await start(folder({ 'src/Section.svelte': `<script>import { log, secrets, storage, toast } from '@frameplayer/plugin';
    const said = (e) => log.info(e.message);
    ${code}</script><fp-button onpress={go}>go</fp-button>` }, manifest), { native });
  const s = p.mount();
  s.fire(s.find('fp-button'), 'press');
  return p;
};

test('changes are made in the order they were asked for, and one that failed holds up none', async () => {
  const waiting = [];
  const asked = [];
  const native = {
    storeAll: async () => ({}),
    storeSet: (_, key, value) => new Promise((go, fail) => (asked.push(value), waiting.push({ go, fail }))),
    storeRemove: async (_, key) => void asked.push(`no ${key}`),
  };
  const p = await pressed(`const go = () => { storage.set('a', 1).catch(said); storage.set('a', 2); storage.remove('a'); storage.set('a', 3).then(async () => log.info(String(await storage.get('a')))); };`, native);
  await settle();
  assert.deepEqual(asked, ['1']);
  waiting[0].fail(new Error('full'));
  await settle();
  assert.deepEqual(asked, ['1', '2']);
  waiting[1].go();
  await settle();
  assert.deepEqual(asked, ['1', '2', 'no a', '3']);
  waiting[2].go();
  await settle();
  assert.deepEqual(p.log, ['info: full', 'info: 3']);
});

test('a secret taken away right after it was kept stays away', async () => {
  const kept = {};
  let written;
  const native = {
    secretSet: (key, value) => new Promise((go) => (written = () => ((kept[key] = value), go()))),
    secretRemove: async (key) => void delete kept[key],
    secretGet: async (key) => kept[key],
  };
  const p = await pressed(`const go = async () => { secrets.set('token', 'a'); secrets.remove('token'); log.info(String(await secrets.get('token'))); };`, native);
  await settle();
  assert.deepEqual(p.log, []);
  written();
  await settle();
  assert.deepEqual([kept, p.log], [{}, ['info: undefined']]);
});

test('a plugin starts without an optional permission, and its calls are refused', async () => {
  // The player gives the module whenever it is declared and refuses the call, and leaves a function of its own out.
  const native = { secretGet: async () => Promise.reject(new Error('withheld')) };
  const p = await pressed(`const go = async () => { await secrets.get('token').catch(said); await toast('hello').catch(said); };`, native);
  await settle();
  assert.equal(p.log[0], 'info: withheld');
  assert.match(p.log[1], /"toast" is not among .* or the viewer has not allowed it/);
});
