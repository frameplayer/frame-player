<script lang="ts">
  import { t, toast, view } from '@frameplayer/plugin';
  import { server, SignedOut, type Item } from '../server.svelte';
  import SignIn from '../SignIn.svelte';
  import Title from '../Title.svelte';

  // The same component is the search (`search: true` in plugin.json): the player has the field, and a new page
  // is made for each text typed there.
  let { query = '' }: { query?: string } = $props();

  const place = view();
  let shelves = $state.raw<{ id: string; title: string; items: Item[] }[] | null>(null);
  let found = $state.raw<Item[]>([]);
  let total = $state(0);
  let loading = $state(false);
  let failed = $state(false);
  let open = $state.raw<Item | null>(null);

  const shown = (items: Item[]) => (server.hideWatched ? items.filter((i) => i.position < i.minutes * 57) : items);

  // Each question has a number: an answer that is not the last one's is nobody's, as after a change of server.
  let asked = 0;
  async function ask<T>(path: string, take: (answer: T) => void) {
    const mine = ++asked;
    loading = true;
    failed = false;
    place.busy(true);
    try {
      const answer = await server.call<T>(path);
      if (mine === asked) take(answer);
    } catch (e) {
      if (mine !== asked) return;
      if (e instanceof SignedOut) await server.signOut();
      else failed = true;
    } finally {
      if (mine === asked) idle();
    }
  }
  function idle() {
    loading = false;
    place.busy(false);
  }

  const home = () =>
    ask<{ shelves: NonNullable<typeof shelves> }>('/api/home', (page) => {
      shelves = page.shelves;
      fresh(page.shelves.flatMap((shelf) => shelf.items));
    });

  const search = (from: number) =>
    ask<{ total: number; items: Item[] }>(`/api/items?q=${encodeURIComponent(query)}&from=${from}`, (page) => {
      total = page.total;
      found = from ? [...found, ...page.items] : page.items;
      fresh(page.items);
    });

  // The films read again where the server has a new place of one, the open one too; where the viewer was stays.
  const fresh = (items: Item[]) => {
    const now = open && items.find((i) => i.id === open?.id);
    if (now) open = now;
  };

  $effect(() => {
    void server.progress;
    if (server.signedIn) return void (query ? search(0) : home());
    // Nothing of the server they left is shown under the next one.
    asked++;
    open = shelves = null;
    found = [];
    idle();
  });
  $effect(() => place.title(open?.title ?? (server.name || t('library'))));
</script>

{#snippet card(item: Item)}
  <fp-card
    id={item.id}
    title={item.title}
    subtitle={String(item.year)}
    image={server.picture(item.art)}
    badge={item.series ? t('badge.series') : undefined}
    progress={item.series ? 0 : item.position / 60 / item.minutes}
    onpress={() => (open = item)}
  />
{/snippet}

{#if !server.ready}
  <fp-spinner label={t('loading')} />
{:else if !server.signedIn}
  <SignIn />
{:else if open}
  <Title item={open} onback={() => (open = null)} />
{:else}
  {#if failed}
    <fp-message kind="error" title={t('failed')} text={t('failed_text')}>
      <fp-button icon="refresh" onpress={() => (query ? search(0) : home())}>{t('again')}</fp-button>
    </fp-message>
  {:else if query}
    {#if found.length || loading}
      <fp-grid label={t('search')} busy={loading && found.length < Math.max(total, 1)} onend={() => !loading && found.length < total && search(found.length)}>
        {#each found as item (item.id)}{@render card(item)}{/each}
      </fp-grid>
    {:else}
      <fp-message icon="search" title={t('nothing')} text={t('nothing_text', { words: query })} />
    {/if}
  {:else if shelves}
    {#each shelves as shelf (shelf.id)}
      {@const items = shown(shelf.items)}
      {#if items.length}
        <fp-shelf title={t(`shelf.${shelf.title}`)} more={shelf.id === 'films' ? t('all') : undefined} onmore={() => toast(t('all_toast'))}>
          {#each items as item (item.id)}{@render card(item)}{/each}
        </fp-shelf>
      {/if}
    {/each}
  {:else}
    <fp-shelf title={t('loading')} busy />
  {/if}
{/if}
