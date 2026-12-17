<script lang="ts">
  import { player, t } from '@frameplayer/plugin';
  import { server, type Episode, type Item } from './server.svelte';

  let { item, onback }: { item: Item; onback: () => void } = $props();

  let season = $state('1');
  const episodes = $derived(item.series ? server.call<{ items: Episode[] }>(`/api/items/${item.id}/seasons/${season}`) : null);
  const choices = $derived(Array.from({ length: item.seasons ?? 0 }, (_, i) => ({ value: String(i + 1), label: t('title.season', { number: i + 1 }) })));
  const left = $derived(item.minutes - Math.round(item.position / 60));

  function play({ id, position, watched }: Item | Episode, title: string, group?: string, season?: Episode[]) {
    // An episode goes with its season by keys: the queue's other films are asked of `open` when they play.
    const episodes = season?.map((e) => ({ key: e.id, title: `${e.number}. ${e.title}` }));
    return player.open({ key: id, title, group, episodes, ...server.film(id), resume: { position, updatedAt: watched } });
  }
</script>

<fp-detail
  title={item.title}
  facts={[String(item.year), item.genre, ...(item.series ? [] : [t('title.minutes', { minutes: item.minutes })])]}
  text={item.about}
  image={server.picture(item.art)}
  back={t('title.back')}
  onback={onback}
>
  {#if episodes}
    <fp-select label={t('title.seasons')} hidelabel value={season} {choices} onchange={(e) => (season = e.value)} />
    {#await episodes}
      <fp-spinner label={t('loading')} />
    {:then { items }}
      <fp-list label={t('title.episodes')}>
        {#each items as e (e.id)}
          <fp-card
            title="{e.number}. {e.title}"
            subtitle={t('title.minutes', { minutes: e.minutes })}
            text={e.about}
            image={server.picture(e.still)}
            progress={e.position / 60 / e.minutes}
            onpress={() => play(e, `${item.title}, ${e.number}`, item.id, items)}
          />
        {/each}
      </fp-list>
    {:catch}
      <fp-message kind="error" title={t('failed')} />
    {/await}
  {:else}
    {#if item.position > 0}
      <fp-progress value={item.position / 60 / item.minutes} label={t('title.left', { minutes: left })} />
    {/if}
    <fp-row gap="s">
      <fp-button kind="primary" icon="play" onpress={() => play(item, item.title)}>
        {item.position > 0 ? t('title.resume') : t('title.play')}
      </fp-button>
      {#if item.position > 0}
        <fp-button onpress={() => player.open({ key: item.id, title: item.title, ...server.film(item.id), startAt: 0 })}>{t('title.restart')}</fp-button>
      {/if}
    </fp-row>
  {/if}
</fp-detail>
