<script lang="ts">
  /// A plugin's section, open over the start screen: a sheet of the catalog's shape with the plugin's
  /// surface in it.
  ///
  /// The sheet and its head are the player's: the title, under it the line that says whose page this
  /// is, and beside it the search field. The line is always there, outside what scrolls: a page in the
  /// player's own look that asks for a password must not be taken for the player asking, and the title
  /// over it is the plugin's.
  import { untrack } from 'svelte';
  import Dialog from '$lib/components/Dialog.svelte';
  import SurfaceSlot from '$lib/components/plugins/SurfaceSlot.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { locale, t } from '$lib/i18n.svelte';
  import { reducedMotion, spin } from '$lib/loop';
  import { CLOSED, frameOf, type Frame } from '$lib/plugins/frame';
  import { keepScroll } from '$lib/plugins/keep-scroll';
  import { pluginById, plugins } from '$lib/plugins/runtime.svelte';
  import { closePluginSection, leaveScroll, pluginSection, returnScroll, setQuery } from '$lib/plugins/section.svelte';
  import { goBackIn, type Surface } from '$lib/plugins/surfaces.svelte';
  import { pluginName, sectionTitle } from '$lib/plugins/words';

  const at = $derived(pluginSection.open);
  const plugin = $derived(at ? pluginById(at.plugin) : undefined);
  const shown = $derived(pluginSection.shown);
  const name = $derived(plugin ? pluginName(plugin, locale()) : '');

  /// The sheet through the time between two pages. It stands on what it was, so it is kept beside the derived
  /// value, per opening: a page found by the search, or drawn by another isolate, comes into the same sheet.
  let last: { at: typeof at; frame: Frame } = { at: null, frame: CLOSED };
  const frame = $derived.by(() => {
    const from = last.at === at ? last.frame : CLOSED;
    last = { at, frame: shown ? frameOf(from, seenOf(shown)) : CLOSED };
    return last.frame;
  });
  function seenOf(surface: Surface) {
    const state = plugins.states[surface.plugin];
    const failed = state?.phase === 'failed';
    const page = failed ? null : surface.page;
    return {
      shape: page?.shape ?? ('empty' as const),
      key: `${surface.n}/${page?.key ?? ''}`,
      title: surface.title,
      back: page?.back ?? '',
      busy: surface.busy,
      // One that starts again by itself is on its way, as a page is.
      stopped: !!surface.error || (failed && !state.again),
      wide: surface.wide,
    };
  }
  const title = $derived(frame.title || (plugin && at ? sectionTitle(plugin, locale(), at.section) : ''));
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
      // Another title's page is read from its top. Before the card come back to is put in its place, which
      // waits for the list to be drawn (`Cards`, `Shelf`).
      let turns = untrack(() => surface.turns);
      $effect(() => {
        if (surface.turns === turns) return;
        turns = surface.turns;
        box.scrollTop = 0;
      });
      const end = keepScroll(box, node, returnScroll(surface));
      return () => leaveScroll(surface, end());
    };
  }

  /// Space on the way back is its press, and not the player's pause (as on the page itself, `SurfaceView`).
  function keepKeys(e: KeyboardEvent) {
    if (e.key === ' ' || e.key === 'Enter') e.stopPropagation();
  }

  /// The page that was waited for comes in by its opacity alone; the sheet stands.
  const arrived = $derived(frame.arrived);
  let pageEl = $state<HTMLElement | undefined>();
  $effect(() => {
    if (arrived && !reducedMotion()) untrack(() => pageEl)?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
  });
</script>

{#snippet wayBack()}
  <!-- Between two pages it keeps its place, so that the title keeps its own, and has nothing to go back from. -->
  <button class="ps-back" data-tip={frame.back} aria-label={frame.back} aria-disabled={frame.waiting}
    onclick={() => shown && goBackIn(shown, true)} onkeydown={keepKeys}>
    <Glyph name="back" size={18} />
  </button>
{/snippet}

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
  <Dialog {title} variant="catalog" compact={!frame.wide} held={frame.held} pending={shaping} scrollable onclose={closePluginSection}
    lead={frame.back ? wayBack : undefined} sub={whose} tools={searchable ? search : undefined}>
    <!-- A floor under a wide page, so that the sheet does not jump between a short page and a long one. -->
    {#key shown}
      <div class="ps-page" class:floor={frame.wide} bind:this={pageEl} {@attach kept(shown)}><SurfaceSlot surface={shown} /></div>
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

  /* A round button, as a title's own (`TitleActions`) and larger: a bare arrow is narrow to hit and does not read
     as a press. Its edge, not its arrow, stands on the text's edge. */
  .ps-back {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    margin-right: 2px;
    border: 1px solid var(--line-hi);
    border-radius: 50%;
    background: var(--fill);
    color: var(--fg2);
    cursor: pointer;
  }

  .ps-back:hover {
    background: var(--fill-hover);
    color: var(--fg);
  }

  .ps-back:active {
    background: var(--fill-press);
  }

  .ps-back[aria-disabled='true'] {
    background: var(--fill);
    color: var(--fg3);
    cursor: default;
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
