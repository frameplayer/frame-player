<script lang="ts">
  import { player, t } from '@frameplayer/plugin';

  interface Film {
    id: string;
    title: string;
    poster?: string;
    url: string;
  }

  // Replace the address with your source's, and name its host in plugin.json's "hosts".
  const films: Promise<Film[]> = fetch('https://archive.example.com/films.json').then((r) => r.json());
</script>

{#await films}
  <fp-spinner />
{:then list}
  <fp-grid label={t('films')}>
    {#each list as film (film.id)}
      <fp-card title={film.title} image={film.poster}
        onpress={() => player.open({ key: film.id, url: film.url, title: film.title })} />
    {/each}
  </fp-grid>
{:catch}
  <fp-text>{t('failed')}</fp-text>
{/await}
