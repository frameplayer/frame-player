<script lang="ts">
  import { player, t } from '@frameplayer/plugin';
  import { connect, film, films, forget, load } from '../server';

  let server = $state.raw(load());
  let error = $state('');
  let busy = $state(false);

  async function submit({ values }: { values: Record<string, string | boolean> }) {
    if (busy) return;
    error = '';
    busy = true;
    try {
      await connect(String(values.address).trim(), String(values.key).trim());
      server = load();
    } catch {
      error = t('address_wrong');
    } finally {
      busy = false;
    }
  }

  async function another() {
    await forget();
    server = load();
  }
</script>

{#await server}
  <fp-spinner />
{:then from}
  {#if from}
    {#await films(from)}
      <fp-spinner />
    {:then list}
      <fp-grid label={t('films')}>
        {#each list as item (item.id)}
          <fp-card title={item.title} image={item.poster && new URL(item.poster, from.address).href}
            onpress={() => player.open(film(from, item))} />
        {/each}
      </fp-grid>
    {:catch}
      <fp-message kind="error" title={t('failed')} />
    {/await}
    <fp-row><fp-button kind="quiet" onpress={another}>{t('another')}</fp-button></fp-row>
  {:else}
    <fp-stack narrow>
      <fp-heading>{t('connect')}</fp-heading>
      <fp-text tone="muted">{t('connect_text')}</fp-text>
      <fp-form label={t('connect')} {busy} {error} onsubmit={submit}>
        <fp-input name="address" label={t('address')} kind="url" placeholder="http://192.168.1.10:8080" />
        <fp-input name="key" label={t('key')} kind="password" />
        <fp-row><fp-button submit kind="primary" {busy}>{t('next')}</fp-button></fp-row>
      </fp-form>
    </fp-stack>
  {/if}
{/await}
