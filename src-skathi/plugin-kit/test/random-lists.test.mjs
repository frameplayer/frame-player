// What the page draws against what the data says, over random changes of keyed lists: the one oracle that is
// neither the renderer nor the reader.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folder, start } from './run.mjs';

test('keyed lists in keyed lists, changed at random, are drawn as the data says', async () => {
  const plugin = await start(folder({
    'src/Section.svelte': `<script>let groups = $state.raw([]);</script>
      <fp-input label="x" oninput={(e) => (groups = JSON.parse(e.value))} />
      {#each groups as g (g.id)}
        {#if g.wide}<fp-heading>{g.id}</fp-heading>{/if}
        <fp-shelf title={g.id}>{#each g.cards as c (c)}<fp-card title={c} />{/each}</fp-shelf>
      {/each}`,
  }));
  let x = 7;
  const n = (max) => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) >>> 8) % max;
  const some = (names) => names.map((v) => [n(1000), v]).filter(([k]) => k < 650).sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const cards = Array.from({ length: 12 }, (_, i) => `k${i}`);

  const s = plugin.mount();
  const field = s.find('fp-input');
  for (let round = 0; round < 600; round++) {
    const groups = some(ids).map((id) => ({ id, wide: n(2) === 1, cards: some(cards) }));
    field.owned.edit(JSON.stringify(groups));
    s.deliver();
    const shown = s.tree.root.kids.slice(1).map((k) => (k.tag === 'fp-heading' ? `#${k.kids[0].text}` : `${k.props.title}: ${k.kids.map((c) => c.props.title).join(' ')}`));
    const meant = groups.flatMap((g) => [...(g.wide ? [`#${g.id}`] : []), `${g.id}: ${g.cards.join(' ')}`]);
    assert.deepEqual(shown, meant, `round ${round}`);
  }
  assert.equal(s.tree.dropped.size, 0);
});
