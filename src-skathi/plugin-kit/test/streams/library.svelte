<script>
  let words = $state('');
  let page = $state(1);
  let shelves = $state(['New', 'Films', 'Series']);
  let open = $state(null);
  const films = $derived(Array.from({ length: page * 24 }, (_, i) => ({ id: i, title: `Film ${i}`, seen: i % 5 === 0 })).filter((f) => f.title.includes(words)));
</script>

{#if open}
  <fp-detail title={open.title} facts={['1931', '88 min', 'Drama']} text={'Two lines.\nOf a story, “quoted” — 映画 🎞'} image="https://films.example/{open.id}.jpg" back="Library" onback={() => (open = null)}>
    <fp-row gap="s"><fp-button kind="primary" icon="play">Play</fp-button><fp-button kind="quiet">Later</fp-button></fp-row>
  </fp-detail>
{:else}
  <fp-input label="Search" hidelabel kind="search" value={words} oninput={(e) => (words = e.value)} />
  {#each shelves as name (name)}
    <fp-shelf title={name} more="All" onmore={() => (shelves = [name, ...shelves.filter((s) => s !== name)])}>
      {#each films.slice(0, 8) as f (f.id)}<fp-card title={f.title} subtitle="19{10 + f.id}" progress={f.id / 10} onpress={() => (open = f)} />{/each}
    </fp-shelf>
  {/each}
  <fp-grid label="All" onend={() => page++}>
    {#each films as f (f.id)}<fp-card title={f.title} watched={f.seen} image="https://films.example/{f.id}.jpg" onpress={() => (open = f)} />{/each}
  </fp-grid>
  {#if films.length === 0}<fp-message title="Nothing found" icon="search" text="Try another word." />{/if}
{/if}
