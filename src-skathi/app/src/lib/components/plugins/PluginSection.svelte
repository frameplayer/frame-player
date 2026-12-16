<script lang="ts">
  /// A plugin's section, open over the start screen: a sheet of the catalog's shape with the plugin's
  /// surface in it.
  ///
  /// The sheet, its head, its search field and the strip that says whose page this is are the
  /// player's. The strip is always there, outside what scrolls: a page in the player's own look that
  /// asks for a password must not be taken for the player asking, and the title over it is the plugin's.
  import Dialog from '$lib/components/Dialog.svelte';
  import SurfaceSlot from '$lib/components/plugins/SurfaceSlot.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { locale, t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import { keepScroll } from '$lib/plugins/keep-scroll';
  import { pluginById } from '$lib/plugins/runtime.svelte';
  import { closePluginSection, leaveScroll, pluginSection, returnScroll, setQuery } from '$lib/plugins/section.svelte';
  import type { Surface } from '$lib/plugins/surfaces.svelte';
  import { pluginName, sectionTitle } from '$lib/plugins/words';

  const at = $derived(pluginSection.open);
  const plugin = $derived(at ? pluginById(at.plugin) : undefined);
  const shown = $derived(pluginSection.shown);
  const name = $derived(plugin ? pluginName(plugin, locale()) : '');
  const title = $derived(shown?.title || (plugin && at ? sectionTitle(plugin, locale(), at.section) : ''));
  const searchable = $derived(plugin?.manifest.sections?.some((s) => s.id === at?.section && s.search) ?? false);
  const busy = $derived(shown?.busy || pluginSection.next !== null);

  /// How long a page is waited for to say how wide it is before its sheet is shown anyway: a plugin that is slow
  /// to start, or draws nothing. A page's first batch usually comes well before.
  const SHAPE_WAIT_MS = 400;
  let late = $state<Surface | null>(null);
  $effect(() => {
    const surface = shown;
    if (!surface) return;
    const timer = setTimeout(() => (late = surface), SHAPE_WAIT_MS);
    return () => clearTimeout(timer);
  });
  /// The sheet is not shown at a width the first batch would change at once: a page of cards opened as an empty
  /// narrow sheet, then turned wide. Only as it opens: once shown, a search's new page turns it as it must.
  let shownFor = $state<object | null>(null);
  const shaping = $derived(!!shown && shownFor !== at && !shown.shaped && !shown.drawn && !shown.error && late !== shown);
  $effect(() => {
    if (at && shown && !shaping) shownFor = at;
  });

  /// Each page comes back scrolled to where it was left: the section behind a film, the section
  /// behind a search.
  function kept(surface: Surface) {
    return (node: HTMLElement) => {
      const box = node.closest<HTMLElement>('.settings-body');
      if (!box) return;
      const end = keepScroll(box, node, returnScroll(surface));
      return () => leaveScroll(surface, end());
    };
  }
</script>

{#snippet bar()}
  {#if plugin}
    <div class="ps-bar">
      <div class="ps-whose">
        <Glyph name="grid" size={14} path={plugin.manifest.glyph} />
        <span>{t('plugin.whose', { name })}</span>
        {#if busy}<span class="ps-turn" {@attach spin}><Glyph name="refresh" size={13} /></span>{/if}
      </div>
      {#if searchable}
        <div class="ps-search">
          <Glyph name="search" />
          <input
            type="text"
            spellcheck="false"
            autocapitalize="off"
            autocomplete="off"
            placeholder={t('plugin.search')}
            aria-label={t('plugin.search')}
            value={pluginSection.query}
            oninput={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#if at && plugin && shown}
  <!-- A page without cards or tabs (a sign-in) is a form: a narrow sheet as tall as it is (`needsWidth`). -->
  <Dialog {title} variant="catalog" compact={!shown.wide} pending={shaping} scrollable onclose={closePluginSection} {bar}>
    <!-- A floor under a wide page, so that the sheet does not jump between a short page and a long one. -->
    {#key shown}
      <div class="ps-page" class:floor={shown.wide} {@attach kept(shown)}><SurfaceSlot surface={shown} /></div>
    {/key}
  </Dialog>
{/if}

<style>
  .ps-page.floor {
    min-height: min(520px, calc(var(--win-h) - 300px));
  }

  .ps-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 16px;
    min-height: 34px;
  }

  .ps-whose {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    color: var(--fg3);
    font-size: 12.5px;
  }

  /* The start screen's search field, in the sheet. */
  .ps-search {
    display: flex;
    align-items: center;
    gap: 9px;
    flex: 1;
    min-width: 200px;
    height: 34px;
    padding: 0 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg3);
  }

  .ps-search:focus-within {
    border-color: var(--accent-hi);
  }

  .ps-search input {
    flex: 1;
    min-width: 0;
    height: 26px;
    color: var(--fg);
    font-size: 14px;
  }

  .ps-search input:focus-visible {
    outline: none;
  }

  .ps-turn {
    display: grid;
    place-items: center;
  }
</style>
