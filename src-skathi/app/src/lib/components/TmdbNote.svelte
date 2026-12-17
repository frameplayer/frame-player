<script lang="ts">
  /// The attribution the TMDB terms ask for, outside the catalog's panel (which has its own): the
  /// logo, served as-is from `static/tmdb.svg`, and their sentence. Settings, About is its one
  /// standing place — TMDB's FAQ asks for an "About" or "Credits" section; the cover search and a
  /// series' episode list draw it too. Quiet and last, as the catalog's is.
  import { t } from '$lib/i18n.svelte';
</script>

<div class="tmdb-note">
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

  /* The ratio is the file's viewBox: it has no intrinsic size for `width: auto` to resolve
     (CatalogDialog has the measurement). */
  .tmdb-note-logo {
    display: block;
    height: 11px;
    aspect-ratio: 489.04 / 35.4;
    width: auto;
    margin-bottom: 6px;
  }
</style>
