// What of Svelte 5 works in a plugin, one feature at a time, each through the build, the isolate's
// renderer and the player's reader. docs/svelte.md, "What of Svelte works", is the list of these.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build, BuildError } from '../lib/build.mjs';
import { folder, outline, page, settle, start } from './run.mjs';

const section = (source, more = {}) => folder({ 'src/Section.svelte': source, ...more });
async function drawn(source, more, options) {
  const plugin = await start(section(source, more), options);
  const s = plugin.mount();
  return { plugin, s };
}
const press = (s, label) => s.fire(s.find('fp-button', (b) => outline(b).includes(label)), 'press');

test('$state, $derived, $props, text and an event', async () => {
  const { s } = await drawn(`<script>
    let { section, kind } = $props();
    let n = $state(0);
    let twice = $derived(n * 2);
  </script>
  <fp-text>{kind} {section}: {n}, {twice}</fp-text><fp-button onpress={() => n++}>more</fp-button>`);
  press(s, 'more');
  press(s, 'more');
  assert.match(s.text, /"section main: 2, 4"/);
  assert.equal(s.batches.length, 3);
});

test('a $state list and object are followed into their entries, in a prop as well', async () => {
  const { s } = await drawn(`<script>
    const choices = $state([{ value: 'a', label: 'A' }]);
    let film = $state({ name: 'One' });
  </script>
  <fp-tabs label="x" {choices} value="a" /><fp-text>{film.name}</fp-text>
  <fp-button onpress={() => { choices.push({ value: 'b', label: 'B' }); film.name = 'Two'; choices[0].label = 'AA'; }}>go</fp-button>`);
  press(s, 'go');
  assert.match(s.text, /choices=\[\{"value":"a","label":"AA"\},\{"value":"b","label":"B"\}\]/);
  assert.match(s.text, /"Two"/);
  // Followed while it is drawn, and by one watcher.
  const batches = s.batches.length;
  press(s, 'go');
  assert.equal(s.batches.length, batches + 1);
});

test('{#if}, {:else}, {#key}', async () => {
  const { s } = await drawn(`<script>let on = $state(false); let k = $state(0);</script>
  {#if on}<fp-text>yes</fp-text>{:else}<fp-heading>no</fp-heading>{/if}
  {#key k}<fp-text>key {k}</fp-text>{/key}
  <fp-button onpress={() => { on = !on; k++; }}>go</fp-button>`);
  assert.match(s.text, /fp-heading\n  "no"/);
  press(s, 'go');
  assert.match(s.text, /fp-text\n  "yes"\nfp-text\n  "key 1"/);
  press(s, 'go');
  assert.match(s.text, /^fp-heading\n  "no"\nfp-text\n  "key 2"/);
  assert.equal(s.tree.size, 6);
});

test('{#each}: keyed, reordered, emptied, with an index and {:else}; the nodes that stay are moved, not made again', async () => {
  const { s } = await drawn(`<script>let list = $state([1, 2, 3, 4]); const sets = [[4, 2, 9, 1], [], [1, 2]]; let i = 0;</script>
  <fp-list label="x">{#each list as n, at (n)}<fp-card title="{at}:{n}" />{/each}</fp-list>
  {#each list as n}<fp-text>{n}</fp-text>{:else}<fp-text>none</fp-text>{/each}
  <fp-button onpress={() => (list = sets[i++])}>go</fp-button>`);
  const cards = () => s.find('fp-list').kids.map((c) => [c.id, c.props.title]);
  const ids = new Map(cards().map(([id, title]) => [title.split(':')[1], id]));
  press(s, 'go');
  assert.deepEqual(cards().map(([, t]) => t), ['0:4', '1:2', '2:9', '3:1']);
  for (const [id, title] of cards()) if (!title.endsWith('9')) assert.equal(id, ids.get(title.split(':')[1]));
  press(s, 'go');
  assert.match(s.text, /fp-list label="x"\nfp-text\n  "none"/);
  press(s, 'go');
  assert.deepEqual(cards().map(([, t]) => t), ['0:1', '1:2']);
});

test('components, snippets, {@render}, {@const}, children, bind: between components', async () => {
  const { s } = await drawn(
    `<script>import Field from './Field.svelte'; let text = $state('a');</script>
    {#snippet row(a)}{@const b = a + '!'}<fp-text>{b}</fp-text>{/snippet}
    <Field bind:text>{#snippet head()}<fp-heading>H {text}</fp-heading>{/snippet}{@render row(text)}</Field>`,
    { 'src/Field.svelte': `<script>let { text = $bindable(), head, children } = $props();</script>
      {@render head()}<fp-input label="f" value={text} oninput={(e) => (text = e.value)} />{@render children()}` },
  );
  s.find('fp-input').owned.edit('ab');
  s.deliver();
  assert.match(s.text, /"H ab"[\s\S]*value="ab"[\s\S]*"ab!"/);
});

test('context, a component by a variable, <svelte:element>, an attribute spread', async () => {
  const { s } = await drawn(
    `<script>import { setContext } from 'svelte'; import A from './A.svelte'; import B from './B.svelte';
      let tone = $state('muted'); setContext('tone', () => tone); let One = $state.raw(A);</script>
    <One /><svelte:element this={'fp-heading'} level={1}>dynamic</svelte:element>
    <svelte:element this={'fp-button'} disabled>off</svelte:element>
    <fp-button onpress={() => { One = B; tone = 'warn'; }}>go</fp-button>`,
    { 'src/A.svelte': `<fp-text>A</fp-text>`,
      'src/B.svelte': `<script>import { getContext } from 'svelte'; const tone = getContext('tone'); let more = $derived({ tone: tone(), size: 'l' });</script><fp-text {...more}>B</fp-text>` },
  );
  assert.match(s.text, /^fp-text\n  "A"\nfp-heading level=1\n  "dynamic"\nfp-button disabled=true\n  "off"/);
  press(s, 'go');
  assert.match(s.text, /^fp-text size="l" tone="warn"\n  "B"/);
});

test('{#await} with pending, then and catch', async () => {
  const { s } = await drawn(`<script>
    let wait = $state.raw(new Promise((r) => setTimeout(() => r('film'), 2)));
  </script>
  {#await wait}<fp-spinner label="wait" />{:then name}<fp-text>{name}</fp-text>{:catch e}<fp-text tone="error">{e.message}</fp-text>{/await}
  <fp-button onpress={() => (wait = Promise.reject(new Error('refused')))}>go</fp-button>`);
  assert.match(s.text, /^fp-spinner/);
  await settle();
  assert.match(s.text, /^fp-text\n  "film"/);
  press(s, 'go');
  await settle();
  assert.match(s.text, /^fp-text tone="error"\n  "refused"/);
});

test('stores, $effect with its teardown, onMount, tick', async () => {
  const { plugin, s } = await drawn(`<script>
    import { onMount, tick } from 'svelte'; import { writable, derived } from 'svelte/store'; import { log } from '@frameplayer/plugin';
    const n = writable(1); const twice = derived(n, (v) => v * 2);
    $effect(() => { log.info('effect ' + $n); return () => log.info('undo ' + $n); });
    onMount(() => { log.info('mounted'); return () => log.info('gone'); });
    async function go() { n.update((v) => v + 1); await tick(); log.info('ticked'); }
  </script><fp-text>{$n} {$twice}</fp-text><fp-button onpress={go}>go</fp-button>`);
  press(s, 'go');
  await settle();
  assert.match(s.text, /"2 4"/);
  plugin.unmount();
  assert.deepEqual(plugin.log, ['info: effect 1', 'info: mounted', 'info: undo 1', 'info: effect 2', 'info: ticked', 'info: undo 2', 'info: gone']);
});

test('classes with $state fields, a .svelte.js and a .svelte.ts module, TypeScript', async () => {
  const { s } = await drawn(
    `<script lang="ts">import { Shelf } from './shelf.svelte.ts'; import { total } from './total.svelte.js'; import type { X } from './types';
      const shelf: Shelf = new Shelf(); let x: X | null = null;</script>
    <fp-text>{shelf.films.length} {shelf.first} {total()}</fp-text><fp-button onpress={() => shelf.add('b' as string)}>go</fp-button>`,
    { 'src/shelf.svelte.ts': `export class Shelf { films: string[] = $state(['a']); first = $derived(this.films.at(-1)); constructor(private readonly max = 9) {} add(f: string): void { if (this.films.length < this.max) { this.films.push(f); bump(); } } }
       import { bump } from './total.svelte.js';`,
      'src/total.svelte.js': `let n = $state(0); export const total = () => n; export const bump = () => n++;`,
      'src/types.ts': `export interface X { a: string }` },
  );
  press(s, 'go');
  assert.match(s.text, /"2 b 1"/);
});

test('<svelte:boundary> with a failed snippet; without one the surface ends and the player is told', async () => {
  const { s, plugin } = await drawn(`<script>let bad = $state(false); let worse = $state(false); const boom = () => { throw new Error('boom'); };</script>
  <svelte:boundary><fp-text>{bad ? boom() : 'fine'}</fp-text>{#snippet failed(e)}<fp-text tone="error">caught {e.message}</fp-text>{/snippet}</svelte:boundary>
  {worse ? boom() : ''}
  <fp-button onpress={() => (bad = true)}>go</fp-button><fp-button onpress={() => (worse = true)}>worse</fp-button>`.replace('{worse ? boom() : \'\'}', "<fp-text>{worse ? boom() : 'ok'}</fp-text>"));
  press(s, 'go');
  assert.match(s.text, /"caught boom"/);
  assert.equal(plugin.messages.length, 0);
  press(s, 'worse');
  await settle();
  assert.equal(s.text, '');
  assert.deepEqual(plugin.messages.map((m) => [m.t, m.s, m.message, m.fatal]), [['error', 1, 'boom', true]]);
});

test('an error in a handler, plain or async, is told and leaves the surface as it was', async () => {
  const { s, plugin } = await drawn(`<fp-text>here</fp-text>
    <fp-button onpress={() => { throw new Error('one'); }}>a</fp-button><fp-button onpress={async () => { await null; throw new Error('two'); }}>b</fp-button>`);
  press(s, '"a"');
  press(s, '"b"');
  await settle();
  assert.deepEqual(plugin.messages.map((m) => [m.message, m.fatal]), [['one', false], ['two', false]]);
  assert.match(s.text, /"here"/);
});

test('a log takes anything, and never stops what it is called from', async () => {
  const { s, plugin } = await drawn(`<script>import { log } from '@frameplayer/plugin'; let n = $state(0); const ring = {}; ring.ring = ring;</script>
    <fp-button onpress={() => { log.info('a', 1n, ring, undefined, { b: 1 }, Object.create(null, { toJSON: { value: () => { throw 1; } } })); log.info('c', 1n, ring, undefined, { b: 1 }); n++; }}>{n}</fp-button>`);
  press(s, '"0"');
  assert.match(s.text, /"1"/);
  assert.deepEqual(plugin.log, ['info: c 1 [object Object] undefined {"b":1}']);
});

test('choices too long for the stream are left out whole, and the log says so', async () => {
  const { s, plugin } = await drawn(`<script>let each = $state(200); const choices = $derived(Array.from({ length: 2000 }, (_, i) => ({ value: String(i).padStart(each, 'v'), label: 'l'.repeat(each) })));</script>
    <fp-select label="x" value="" {choices} /><fp-button onpress={() => (each = 100)}>go</fp-button>`);
  assert.deepEqual(s.find('fp-select').props.choices, []);
  assert.match(plugin.log.join(), /error: `choices` of <fp-select> is left out: \d+ characters as JSON, and the player takes 524288/);
  press(s, 'go');
  assert.equal(s.find('fp-select').props.choices.length, 2000);
});

test('a player that does not say how long a list it reads is sent no list longer than one text', async () => {
  const { s, plugin } = await drawn(`<script>const choices = Array.from({ length: 1000 }, (_, i) => ({ value: String(i), label: 'Episode ' + i }));</script>
    <fp-select label="x" value="" {choices} />`, undefined, { init: { jsonUnits: undefined } });
  assert.deepEqual(s.find('fp-select').props.choices, []);
  assert.match(plugin.log.join(), /and the player takes 32768/);
});

test('a branch taken out and put back is new nodes, and nothing of the old is left', async () => {
  const { s } = await drawn(`<script>let on = $state(true);</script>
    {#if on}<fp-stack><fp-input label="x" /><fp-text>a</fp-text></fp-stack>{/if}<fp-button onpress={() => (on = !on)}>go</fp-button>`);
  const size = s.tree.size;
  for (let i = 0; i < 20; i++) press(s, 'go');
  assert.equal(s.tree.size, size);
});

const refused = [
  ['bind: on a tag', `<script>let v = $state('');</script><fp-input label="x" bind:value={v} />`, /src\/Section\.svelte:1:\d+: `bind:` does not work in a plugin\. A field keeps its own text/],
  ['bind:this', `<script>let el = $state();</script><fp-text bind:this={el}>x</fp-text>`, /`bind:` does not work/],
  ['transition:', `<script>import { fade } from 'svelte/transition';</script><fp-text transition:fade>x</fp-text>`, /`transition:` does not work.*no animations/],
  ['in: and out:', `<script>import { fade } from 'svelte/transition';</script><fp-text in:fade>x</fp-text>`, /`in:` does not work.*no animations/],
  ['animate:', `<script>import { flip } from 'svelte/animate';</script><fp-list label="l">{#each [1] as a (a)}<fp-card animate:flip title="x" />{/each}</fp-list>`, /`animate:` does not work.*no animations/],
  ['use:', `<script>const a = () => {};</script><fp-text use:a>x</fp-text>`, /`use:a` is given an element, and a plugin has none/],
  ['{@attach}', `<fp-text {@attach () => {}}>x</fp-text>`, /`\{@attach\}` is given an element/],
  ['<svelte:window>', `<svelte:window onkeydown={() => {}} /><fp-text>x</fp-text>`, /`<svelte:window>` does not work.*no page around/],
  ['<svelte:document>', `<svelte:document onkeydown={() => {}} />`, /`<svelte:document>` does not work/],
  ['<svelte:body>', `<svelte:body onkeydown={() => {}} />`, /`<svelte:body>` does not work/],
  ['<svelte:head>', `<svelte:head><title>x</title></svelte:head>`, /<svelte:head>` does not work/],
  ['{@html}', `<fp-text>{@html '<b>x</b>'}</fp-text>`, /`@html` does not work.*There is no HTML/],
  ['<style>', `<fp-text>x</fp-text><style>fp-text { color: red }</style>`, /no styles in a plugin/],
  ['class', `<fp-text class="x">x</fp-text>`, /There is no `class`/],
  ['class:', `<fp-text class:x={true}>x</fp-text>`, /There is no `class:`/],
  ['style', `<fp-text style="color: red">x</fp-text>`, /There is no `style`/],
  ['style:', `<fp-text style:color="red">x</fp-text>`, /There is no `style:`/],
  ['on:', `<script>let { a } = $props();</script><fp-button on:press={a}>x</fp-button>`, /`on:` does not work.*onpress/],
  ['an HTML tag', `<div><fp-text>x</fp-text></div>`, /There is no <div>\. Use <fp-stack>/],
  ['a tag with a slip', `<fp-buton>x</fp-buton>`, /There is no <fp-buton>\. Did you mean `fp-button`/],
  ['an unknown prop', `<fp-text colour="red">x</fp-text>`, /no prop `colour`\. It has: tone/],
  ['a value that is not one of them', `<fp-text tone="red">x</fp-text>`, /`tone` of <fp-text> must be one of "normal"/],
  ['a number in quotes', `<fp-heading level="1">x</fp-heading>`, /`level` of <fp-heading> is a number: write \{1\}/],
  ['onclick', `<fp-button onclick={() => {}}>x</fp-button>`, /no event `onclick`\. Did you mean `onpress`/],
  ['a prop that has to be there', `<fp-input />`, /<fp-input> needs `label`/],
  ['text by itself', `<fp-stack>hello</fp-stack>`, /Text \("hello"\) does not stand in <fp-stack>: put it in <fp-text>/],
  ['a card outside a list', `<fp-stack><fp-card title="x" /></fp-stack>`, /<fp-card> stands in <fp-shelf>/],
  ['a tag in a shelf', `<fp-shelf title="x">{#if true}<fp-text>x</fp-text>{/if}</fp-shelf>`, /<fp-text> does not stand in <fp-shelf>, which holds <fp-card> alone/],
  ['Node', `<script>import fs from 'node:fs'; fs.x();</script>`, /Section\.svelte:\d+:\d+: "node:fs" is Node's, and a plugin does not run in Node/],
  ['the player’s modules', `<script>import { log } from 'host:player'; log();</script>`, /"host:player" is the player's own/],
  ['legacy export let', `<script>export let a = 1;</script><fp-text>{a}</fp-text>`, /Cannot use `export let` in runes mode/],
  ['a syntax error', `<fp-text>{a</fp-text>`, /src\/Section\.svelte:1:\d+: /],
];
for (const [name, source, expected] of refused) {
  test(`refused: ${name}`, async () => {
    await assert.rejects(build(section(source), {}), (error) => {
      assert.ok(error instanceof BuildError, error.stack);
      assert.match(error.message, expected);
      return true;
    });
  });
}

test('what comes past the build is dropped and counted by the player', async () => {
  const { s } = await drawn(`<script>let more = { class: 'x', style: 'color: red', onclick: () => {}, color: 'red', tone: 'red' }; const tag = 'script';</script>
    <fp-text {...more}>x</fp-text><svelte:element this={tag}>alert(1)</svelte:element><svelte:element this={'fp-card'} title="y" />`);
  assert.equal(s.text, 'fp-text\n  "x"\n');
  assert.deepEqual([...s.tree.dropped.keys()].sort(), ['event fp-text.click', 'fp-card in the surface', 'prop fp-text.class', 'prop fp-text.color', 'prop fp-text.style', 'tag script', 'value of fp-text.tone']);
  void page;
});
