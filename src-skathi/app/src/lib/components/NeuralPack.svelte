<script lang="ts">
  /**
   * AnimeJaNai in the picture panel, under its row: while it is not here, a
   * card in one piece with the row (`.up-group` in ContextRows.svelte) that says so first, then the button, then whose it is; once it is, the
   * way to delete it. The license stands beside the button: it is the author's,
   * not the player's, and forbids commercial use.
   */
  import { openUrl } from '$host/app';
  import { t } from '$lib/i18n.svelte';
  import { cancelNeural, installNeural, neural, neuralMb, NEURAL_AUTHOR, NEURAL_LICENSE, NEURAL_PAGE } from '$lib/neural.svelte';
  import { deleteNeural } from '$lib/upscale.svelte';
  import Glyph from './start/Glyph.svelte';

  let { role }: { role?: 'menuitem' } = $props();

  const mb = $derived(neuralMb());
</script>

{#snippet whose()}
  <div class="small">
    {t('upscale.neural_about', { author: NEURAL_AUTHOR, license: NEURAL_LICENSE })}
    {#if neural.library}{t('upscale.neural_library')}{/if}
  </div>
{/snippet}

{#if neural.installed || neural.removing}
  {#if neural.undeleted}
    <div class="note">{t('upscale.neural_undeleted')}</div>
  {/if}
  <button {role} class="menu-item delete" disabled={neural.removing} onclick={() => void deleteNeural()}>{t('upscale.neural_delete', { mb })}</button>
{:else if neural.progress !== null}
  <div class="card">
    <!-- The percent is in the row above. -->
    <div>{t('upscale.neural_meanwhile')}</div>
    <div class="bar"><span style="width: {neural.progress}%"></span></div>
    {@render whose()}
    <button {role} class="pack-link own-fill" onclick={cancelNeural}>{t('upscale.neural_cancel')}</button>
  </div>
{:else}
  <div class="card">
    <div class="head">{t('upscale.neural_need')}</div>
    <div>{t(neural.error ? 'upscale.neural_error' : 'upscale.neural_why')}</div>
    <button {role} class="get own-fill" onclick={() => void installNeural()}>
      <Glyph name="download" size={15} />
      {t(neural.error ? 'upscale.neural_retry' : 'upscale.neural_download', { mb })}
    </button>
    {@render whose()}
    <button {role} class="pack-link own-fill" onclick={() => void openUrl(NEURAL_PAGE).catch((e) => console.warn('open the networks page failed:', e))}>
      {t('upscale.neural_page')}
    </button>
    {#if neural.undeleted}
      <div class="small">{t('upscale.neural_undeleted')}</div>
      <button {role} class="pack-link own-fill" onclick={() => void deleteNeural()}>{t('upscale.neural_delete', { mb })}</button>
    {/if}
  </div>
{/if}

<style>
  .card {
    /* On the line of the row's words, whose own 8px stand above. No wider than the menu's own least
       (300px less its 5px a side): the menu would grow as the row is chosen. */
    max-width: 290px;
    padding: 2px 11px 12px 37px;
    color: var(--fg2);
    font-size: 12.5px;
    /* Whole pixels, here and below: a level of the menu in a window of its own whose height ends in half a
       pixel is drawn empty (KNOWN-ISSUES 126). */
    line-height: 18px;
  }

  .head {
    margin-bottom: 4px;
    color: var(--fg);
    font-size: 13.5px;
    font-weight: 600;
  }

  .get {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    width: 100%;
    margin: 12px 0;
    padding: 8px;
    border: none;
    border-radius: var(--r1);
    background: var(--accent-rest);
    color: var(--on-accent);
    font-size: 13px;
    font-weight: 500;
    line-height: 18px;
    cursor: pointer;
  }

  .get:hover {
    background: var(--accent-hover);
  }

  .small {
    font-size: 12px;
    line-height: 17px;
  }

  .pack-link {
    display: block;
    margin-top: 8px;
    padding: 0;
    text-align: left;
    border: none;
    background: transparent;
    color: var(--accent-text);
    font-size: 12.5px;
    line-height: 18px;
    cursor: pointer;
  }

  .pack-link:hover {
    color: var(--fg);
  }

  .bar {
    height: 4px;
    margin: 12px 0;
    overflow: hidden;
    border-radius: 2px;
    background: var(--fill);
  }

  .bar span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }

  /* On the line of the row's words. */
  .note,
  .delete {
    padding-left: 37px;
  }

  .note {
    padding-right: 10px;
    max-width: 280px;
    color: var(--fg2);
    font-size: 12px;
    line-height: 17px;
  }

  .delete {
    padding-top: 5px;
    padding-bottom: 7px;
    color: var(--fg3);
    font-size: 12.5px;
  }
</style>
