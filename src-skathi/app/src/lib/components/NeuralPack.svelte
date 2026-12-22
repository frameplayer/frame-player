<script lang="ts">
  /**
   * AnimeJaNai in the picture panel, under the model row: whose it is and the
   * download while it is not here, whose it is and the way to delete it once it
   * is. The licence is said before the button: it is the author's, not the
   * player's, and forbids commercial use.
   */
  import { openUrl } from '$host/app';
  import { t } from '$lib/i18n.svelte';
  import { cancelNeural, installNeural, neural, NEURAL_AUTHOR, NEURAL_LICENCE, NEURAL_PAGE } from '$lib/neural.svelte';
  import { deleteNeural } from '$lib/upscale.svelte';

  let { role }: { role?: 'menuitem' } = $props();

  const mb = $derived(Math.max(1, Math.round(neural.bytes / 1e6)));
</script>

{#if neural.progress !== null}
  <div class="pack-note">{t('upscale.neural_loading', { percent: neural.progress })}</div>
  <div class="bar"><span style="width: {neural.progress}%"></span></div>
  <button {role} class="menu-item" onclick={cancelNeural}>{t('upscale.neural_cancel')}</button>
{:else if neural.installed || neural.removing}
  {#if neural.undeleted}
    <div class="pack-note failed">{t('upscale.neural_undeleted')}</div>
  {/if}
  <button {role} class="menu-item" disabled={neural.removing} onclick={() => void deleteNeural()}>{t('upscale.neural_delete', { mb })}</button>
{:else}
  <div class="pack-note">{t('upscale.neural_about', { author: NEURAL_AUTHOR, licence: NEURAL_LICENCE })}</div>
  {#if neural.library}
    <div class="pack-note">{t('upscale.neural_library')}</div>
  {/if}
  {#if neural.undeleted}
    <div class="pack-note failed">{t('upscale.neural_undeleted')}</div>
    <button {role} class="menu-item" onclick={() => void deleteNeural()}>{t('upscale.neural_delete', { mb })}</button>
  {:else if neural.error}
    <div class="pack-note failed">{t('upscale.neural_error')}</div>
  {/if}
  <button {role} class="menu-item get" onclick={() => void installNeural()}>
    {t(neural.error ? 'upscale.neural_retry' : 'upscale.neural_download', { mb })}
  </button>
  <button {role} class="menu-item" onclick={() => void openUrl(NEURAL_PAGE).catch((e) => console.warn('open the networks page failed:', e))}>
    {t('upscale.neural_page')}
  </button>
{/if}

<style>
  .pack-note {
    padding: 0 10px 6px;
    max-width: 280px;
    color: var(--fg3);
    font-size: 12px;
    line-height: 1.4;
  }

  .pack-note.failed {
    color: var(--fg2);
  }

  .get {
    color: var(--accent-text);
  }

  .bar {
    height: 4px;
    margin: 0 10px 8px;
    overflow: hidden;
    border-radius: 2px;
    background: var(--fill);
  }

  .bar span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }
</style>
