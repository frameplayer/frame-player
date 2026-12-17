<script lang="ts">
  /// A plugin's section, open over the start screen: a sheet of the catalog's shape with the plugin's
  /// surface in it.
  ///
  /// The sheet and its head are the player's: the title, under it the line that says whose page this
  /// is, and beside it the search field. The line is always there, outside what scrolls: a page in the
  /// player's own look that asks for a password must not be taken for the player asking, and the title
  /// over it is the plugin's.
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

{#snippet whose()}
  {#if plugin}
    <span class="ps-whose">
      <Glyph name="grid" size={13} path={plugin.manifest.glyph} />
      <span class="ps-name">{t('plugin.whose', { name })}</span>
      {#if busy}<span class="ps-turn" {@attach spin}><Glyph name="refresh" size={12} /></span>{/if}
    </span>
  {/if}
{/snippet}

{#snippet search()}
  <label class="ps-search">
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
  </label>
{/snippet}

{#if at && plugin && shown}
  <!-- A page without cards or tabs (a sign-in) is a form: a narrow sheet as tall as it is (`needsWidth`). -->
  <Dialog {title} variant="catalog" compact={!shown.wide} pending={shaping} scrollable onclose={closePluginSection}
    sub={whose} tools={searchable ? search : undefined}>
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

  /* A tall window: the floor is six tenths of it, so that a sheet in full screen is a page, not a strip. */
  @media (min-height: 868px) {
    .ps-page.floor {
      min-height: calc(var(--win-h) * 0.6);
    }
  }

  /* The name is never cut: it is what tells the viewer whose page this is, so a long one wraps instead. */
  .ps-whose {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
  }

  .ps-whose > :global(svg),
  .ps-turn {
    flex: none;
    margin-top: 2px;
  }

  .ps-name {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* The start screen's search field, in the sheet. */
  .ps-search {
    display: flex;
    align-items: center;
    gap: 9px;
    flex: 1;
    min-width: 0;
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
