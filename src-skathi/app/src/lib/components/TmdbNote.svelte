<script lang="ts">
  /// The attribution the TMDB terms ask for wherever their data is shown, outside the catalog's panel
  /// (which has its own): the logo, served as-is from `static/tmdb.svg`, and their sentence. The
  /// cover search and a series' episode list draw it. Quiet and last, as the catalog's is.
  ///
  /// `label`: the start screen's one line under its cards, while one of them shows a cover or a title
  /// from TMDB — what the data is, the logo and the sentence on one line, without the rule above.
  import { t } from '$lib/i18n.svelte';

  let { label }: { label?: string } = $props();
</script>

<div class="tmdb-note" class:inline={!!label}>
  {#if label}<span class="tmdb-note-label">{label}</span>{/if}
  <img class="tmdb-note-logo" src="/tmdb.svg" alt="TMDB" />
  <span>{t('catalog.tmdb_notice')}</span>
</div>

<style>
  .tmdb-note {
    margin-top: 14px;
    padding-top: 10px;
    border-top: 1px solid var(--line);
    color: var(--fg3);
    font-size: 11px;
    line-height: 1.45;
  }

  .tmdb-note.inline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 4px 8px;
    margin-top: 0;
    padding: 0 20px;
    border-top: 0;
    text-align: center;
  }

  /* The ratio is the file's viewBox: it has no intrinsic size for `width: auto` to resolve
     (CatalogDialog has the measurement). */
  .tmdb-note-logo {
    display: block;
    height: 11px;
    aspect-ratio: 489.04 / 35.4;
    width: auto;
    margin-bottom: 6px;
  }

  .tmdb-note.inline .tmdb-note-logo {
    height: 9px;
    margin-bottom: 0;
  }
</style>
