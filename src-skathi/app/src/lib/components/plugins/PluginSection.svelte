<script lang="ts">
  /// A plugin's section, open over the start screen: a sheet of the catalog's shape, with the
  /// plugin's page in it, the way back and, where the plugin offers one, its search.
  ///
  /// The sheet, its head and its controls are the player's. What the plugin contributes is the
  /// page (`PluginViewBody`) and three words: its name, the section's title and the page's own.
  import { tick } from 'svelte';

  import Dialog from '$lib/components/Dialog.svelte';
  import PluginViewBody from '$lib/components/plugins/PluginViewBody.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { locale, t } from '$lib/i18n.svelte';
  import { wordsOf } from '$lib/plugins/api';
  import { columnsFor } from '$lib/plugins/layout';
  import { pluginById } from '$lib/plugins/runtime.svelte';
  import { spin } from '$lib/loop';
  import { act, closePluginSection, follow, goBack, growGrid, leaveScroll, pluginSection, refreshPage, reloadPage, replaceWith, returnScroll, setListAs, setQuery } from '$lib/plugins/section.svelte';

  let windowW = $state(window.innerWidth);

  const at = $derived(pluginSection.open);
  const plugin = $derived(at ? pluginById(at.plugin) : undefined);
  const words = $derived(plugin ? wordsOf(plugin, locale()) : null);
  const section = $derived(plugin?.sections.find((s) => s.id === at?.section));
  const page = $derived(pluginSection.page);
  /// The page's own title where it has one, the section's on its first page.
  const title = $derived((page?.view && 'title' in page.view && page.view.title) || (at && words ? words.section(at.section) : ''));
  const sub = $derived(words && title !== words.name ? words.name : '');
  /// The search stands over what can be searched: not over a form (signing in comes first) or a message.
  /// A list can be drawn as rows or as cards: the viewer's choice, at the bar's right.
  const listShown = $derived(page?.view?.kind === 'list' && page.view.items.length > 0);
  /// What a page shows can be asked for again from where the plugin has it: Refresh, at the bar's
  /// right end, on every page that shows something (not on a form or a message).
  const reloadable = $derived(['shelves', 'grid', 'list', 'detail'].includes(page?.view?.kind ?? ''));
  /// The page is being asked for again while it stays on screen: the button turns until the answer.
  const reloading = $derived(!!page?.view && page.loading);
  const searchable = $derived(
    !!section?.search && (page?.view?.kind === 'shelves' || page?.view?.kind === 'grid' || page?.view?.kind === 'list' || page?.view?.kind === 'detail' || pluginSection.query !== ''),
  );

  /// The sheet leaves the screen while the catalog stands in its place and comes back with the
  /// same page: scrolled to where the viewer was, not to the top of a list of two hundred. How far
  /// is noted as the page scrolls, since at the moment of leaving there is no box left to ask.
  function keepScroll(node: HTMLElement) {
    const box = node.closest<HTMLElement>('.settings-body');
    if (!box) return {};
    let top = 0;
    const note = () => (top = box.scrollTop);
    box.addEventListener('scroll', note, { passive: true });
    const back = returnScroll();
    if (back > 0) {
      void tick().then(() => {
        box.scrollTop = back;
        top = box.scrollTop;
      });
    }
    return {
      destroy() {
        box.removeEventListener('scroll', note);
        leaveScroll(top);
      },
    };
  }
</script>

<svelte:window onresize={() => (windowW = window.innerWidth)} />

{#if at && page}
  <Dialog {title} {sub} variant="catalog" scrollable onclose={closePluginSection}>
    {#if pluginSection.canGoBack || searchable || listShown || reloadable}
      <div class="ps-bar">
        {#if pluginSection.canGoBack}
          <button class="iconbtn" data-tip={t('plugin.back')} data-tip-below aria-label={t('plugin.back')} onclick={goBack}>
            <Glyph name="back" />
          </button>
        {/if}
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
        {#if listShown || reloadable}
          <div class="ps-tools">
            {#if listShown}
              <div class="segmented ps-as" role="group" aria-label={t('plugin.view_as')}>
                {#each [{ mode: 'rows', glyph: 'list', label: 'plugin.as_rows' }, { mode: 'cards', glyph: 'grid', label: 'plugin.as_cards' }] as const as choice (choice.mode)}
                  <button
                    class="segopt"
                    class:sel={pluginSection.listAs === choice.mode}
                    aria-pressed={pluginSection.listAs === choice.mode}
                    aria-label={t(choice.label)}
                    data-tip={t(choice.label)}
                    data-tip-below
                    onclick={() => setListAs(choice.mode)}
                  >
                    <Glyph name={choice.glyph} size={15} />
                  </button>
                {/each}
              </div>
            {/if}
            {#if reloadable}
              <button class="iconbtn" disabled={reloading} data-tip={t('plugin.reload')} data-tip-below aria-label={t('plugin.reload')} onclick={reloadPage}>
                {#if reloading}
                  <span class="ps-turn" {@attach spin}><Glyph name="refresh" /></span>
                {:else}
                  <Glyph name="refresh" />
                {/if}
              </button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
    <!-- A floor under the page, so that the sheet does not jump between a short page and a long one. -->
    <div class="ps-page" use:keepScroll>
    <PluginViewBody
      {page}
      busy={pluginSection.busy}
      columns={columnsFor(windowW)}
      listAs={pluginSection.listAs}
      onfollow={follow}
      onact={(action, key) => void act(action, key)}
      onreplace={replaceWith}
      ongrow={() => void growGrid()}
      onretry={refreshPage}
    />
    </div>
  </Dialog>
{/if}

<style>
  .ps-page {
    min-height: min(520px, calc(var(--win-h) - 300px));
  }

  .ps-bar {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 34px;
    margin-bottom: 14px;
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

  /* Rows or cards, and Refresh: at the bar's right end, the search field (when there is one) taking the rest. */
  .ps-tools {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    margin-left: auto;
  }

  .ps-turn {
    display: grid;
    place-items: center;
  }

  .ps-as .segopt {
    padding-left: 10px;
    padding-right: 10px;
  }
</style>
