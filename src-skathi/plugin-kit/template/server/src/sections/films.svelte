<script lang="ts">
  import { player, t } from '@frameplayer/plugin';
  import { connect, films, forget, headers, load, type Film, type Server } from '../server';

  let server = $state.raw(load());
  let error = $state('');

  async function submit({ values }: { values: Record<string, string | boolean> }) {
    error = '';
    try {
      await connect(String(values.address).trim(), String(values.key).trim());
      server = load();
    } catch {
      error = t('address_wrong');
    }
  }

  async function another() {
    await forget();
    server = load();
  }

  const at = (from: Server, path: string) => new URL(path, from.address).href;
  const play = (from: Server, film: Film) => player.open({ key: film.id, url: at(from, film.url), title: film.title, headers: headers(from) });
</script>

{#await server}
  <fp-spinner />
{:then from}
  {#if from}
    {#await films(from)}
      <fp-spinner />
    {:then list}
      <fp-grid label={t('films')}>
        {#each list as film (film.id)}
          <fp-card title={film.title} image={film.poster && at(from, film.poster)} onpress={() => play(from, film)} />
        {/each}
      </fp-grid>
    {:catch}
      <fp-message kind="error" title={t('failed')} />
    {/await}
    <fp-row><fp-button kind="quiet" onpress={another}>{t('another')}</fp-button></fp-row>
  {:else}
    <fp-stack narrow>
      <fp-heading>{t('connect')}</fp-heading>
      <fp-form label={t('connect')} {error} onsubmit={submit}>
        <fp-input name="address" label={t('address')} kind="url" placeholder="http://192.168.1.10:8080" />
        <fp-input name="key" label={t('key')} kind="password" />
        <fp-row><fp-button submit kind="primary">{t('next')}</fp-button></fp-row>
      </fp-form>
    </fp-stack>
  {/if}
{/await}
