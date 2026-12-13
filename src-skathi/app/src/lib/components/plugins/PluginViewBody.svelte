<script lang="ts">
  /// One page of a plugin's, drawn: shelves of cards, a grid, a list, a title's page, a form, a message.
  ///
  /// The plugin said what is on the page (`views.ts` checked it); everything about how it looks is
  /// here, in the player's own words and measures, the same for every plugin. A press is reported
  /// to the caller, which knows whose page this is: nothing here talks to a plugin.
  import ErrorLine from '$lib/components/ErrorLine.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { flipAxis } from '$lib/floating';
  import { t } from '$lib/i18n.svelte';
  import { shelfShown } from '$lib/plugins/layout';
  import type { ListAs, Page } from '$lib/plugins/section.svelte';
  import type { ActionRef, Button, Card, Choice, Corner, Entry, Field, Picker, Route, Row, Shape, Shelf, Target } from '$lib/plugins/views';

  interface Props {
    page: Page;
    /// How a list is drawn: its entries as rows (everything said of each) or as cards (the picture
    /// and the names). The viewer's choice, kept by the section.
    listAs?: ListAs;
    /// The control whose action is awaited (its key), or null.
    busy: string | null;
    /// How many cards stand in a row, by shape: the caller's arithmetic over the window's width.
    columns: Record<Shape, number>;
    onfollow: (target: Target, key: string) => void;
    onact: (action: ActionRef, key: string) => void;
    onreplace: (route: Route) => void;
    ongrow: () => void;
    onretry: () => void;
  }

  let { page, listAs = 'rows', busy, columns, onfollow, onact, onreplace, ongrow, onretry }: Props = $props();

  /// Shelves the viewer asked to see whole, by their place on the page.
  const whole = $state<Record<string, boolean>>({});
  /// The picker or select whose choices are listed.
  let listed = $state<string | null>(null);
  /// The code field whose value has just been copied.
  let copied = $state<string | null>(null);

  /// A code the viewer has to carry to another place (a sign-in code): one press puts it on the
  /// clipboard. The player's own button, pressed by the viewer: a plugin cannot write there.
  async function copyCode(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      copied = id;
      setTimeout(() => {
        if (copied === id) copied = null;
      }, 1500);
    } catch (e) {
      console.warn('clipboard write failed:', e);
    }
  }

  const pressable = (target: Target) => target.route !== undefined || target.action !== undefined;

  /// Enter in a field presses the page's first button: the primary one where there is one.
  function submit(buttons: Button[]) {
    const first = buttons.find((b) => b.style === 'primary') ?? buttons[0];
    if (first) onact(first.action, `button:${buttons.indexOf(first)}`);
  }

  function choose(id: string, value: string) {
    page.values[id] = value;
    listed = null;
  }

  /// A row of the open list, and the tallest the list is before it scrolls.
  const LIST_ROW = 35;
  const LIST_MAX = 320;
  /// Where the open list stands against its button: over it where there is no room under, and how
  /// tall it may be there.
  let drop = $state({ up: false, room: LIST_MAX });

  /// A picker's choices open as a menu over the page, hung from the button: nothing under it moves.
  /// The side and the height are decided once, at the press, from the room the scrolling page has
  /// on each side of the button (`flipAxis`, the page's one rule for a floating box).
  function toggleList(id: string, button: HTMLElement, count: number) {
    if (listed === id) {
      listed = null;
      return;
    }
    const r = button.getBoundingClientRect();
    const box = button.closest('.scrollable')?.getBoundingClientRect();
    const top = box?.top ?? 0;
    const v = flipAxis({
      near: r.top - top,
      far: r.bottom - top,
      size: Math.min(LIST_MAX, count * LIST_ROW + 12),
      limit: box?.height ?? window.innerHeight,
      gap: 4,
      preferBefore: false,
    });
    drop = { up: v.before, room: Math.max(2 * LIST_ROW + 12, Math.min(LIST_MAX, v.room)) };
    listed = id;
  }

  /// The open list holds the keyboard and goes at a press elsewhere, as the page's menus do
  /// (`start/CardMenu.svelte`): arrows walk the rows, Escape and Tab close it, and no other key
  /// reaches the player's own shortcuts or the dialog under it while it is up.
  function listUp(node: HTMLElement) {
    const opener = node.parentElement?.querySelector<HTMLElement>('.pv-chosen') ?? null;
    const rowsOf = () => [...node.querySelectorAll<HTMLElement>('button')];
    const chosen = node.querySelector<HTMLElement>('.sel') ?? rowsOf()[0];
    if (chosen) {
      // The chosen row in view inside the list, without moving the page under it.
      node.scrollTop = Math.max(0, chosen.offsetTop - (node.clientHeight - chosen.offsetHeight) / 2);
      chosen.focus({ preventScroll: true });
    }
    const close = () => (listed = null);
    const away = (e: Event) => {
      const at = e.target as Element | null;
      // The button it hangs from closes it by itself.
      if (at && (node.contains(at) || opener?.contains(at))) return;
      close();
    };
    const onkey = (e: KeyboardEvent) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      const rows = rowsOf();
      const now = rows.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape' || e.key === 'Tab') close();
      else if (step) rows[now < 0 ? (step > 0 ? 0 : rows.length - 1) : (now + step + rows.length) % rows.length]?.focus();
      else if (e.key === 'Home') rows[0]?.focus();
      else if (e.key === 'End') rows[rows.length - 1]?.focus();
      // A row is pressed by its own key; the player's hotkeys are not for now.
      else if (e.key !== 'Enter' && e.key !== ' ') return e.stopPropagation();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', onkey, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return {
      destroy() {
        window.removeEventListener('pointerdown', away, true);
        window.removeEventListener('keydown', onkey, true);
        window.removeEventListener('resize', close);
        window.removeEventListener('blur', close);
        const at = document.activeElement;
        // Left with the keyboard nowhere, or on a row that has gone.
        if (opener?.isConnected && (!at || at === document.body || at === document.documentElement || node.contains(at))) {
          opener.focus({ preventScroll: true });
        }
      },
    };
  }

  const labelOf = (options: Choice[], value: string) => options.find((o) => o.value === value)?.label ?? value;
</script>

<!-- A picture with what stands over it: the badge in its top-left corner, the corner's value (a
     score, in the colour of how it reads) and the watched mark in its top-right one, the progress
     along its foot. -->
{#snippet picture(image: string | null, shape: Shape | 'row', progress: number | null, badge: string, watched: boolean, corner: Corner | undefined = undefined)}
  <span class="pv-picture {shape}" class:empty={!image}>
    {#if image}<img src={image} alt="" loading="lazy" />{/if}
    {#if badge}<span class="pv-badge">{badge}</span>{/if}
    {#if corner || watched}
      <span class="pv-corner">
        {#if corner}
          <span class="pv-score" class:good={corner.tone === 'good'} class:fair={corner.tone === 'fair'} class:poor={corner.tone === 'poor'}>{corner.text}</span>
        {/if}
        {#if watched}
          <span class="pv-watched" aria-label={t('plugin.watched')}>
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.6l4.5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </span>
        {/if}
      </span>
    {/if}
    {#if progress !== null && progress > 0}
      <span class="pv-progress"><span class="pv-progress-fill" style="width: {Math.round(progress * 1000) / 10}%"></span></span>
    {/if}
  </span>
{/snippet}

{#snippet cardOf(card: Card, shape: Shape, key: string)}
  <button class="pv-card" disabled={!pressable(card) || busy !== null} class:waiting={busy === key} onclick={() => onfollow(card, key)}>
    {@render picture(card.image, shape, card.progress, card.badge, card.watched, card.corner)}
    <span class="card-name">{card.title}</span>
    <span class="card-left">{card.subtitle}</span>
  </button>
{/snippet}

{#snippet shelfOf(shelf: Shelf, key: string)}
  {@const fits = columns[shelf.shape]}
  {@const all = whole[key] === true}
  {@const shown = all ? shelf.items.length : shelfShown(shelf.items.length, shelf.limit, fits)}
  <section class="pv-shelf">
    <div class="pv-shelf-head">
      <h3 class="pv-shelf-name">{shelf.title}</h3>
      {#if shelf.more}
        <button class="btn-quiet" onclick={() => onfollow({ route: shelf.more ?? undefined }, `${key}:more`)}>{t('plugin.all')}</button>
      {:else if shown < shelf.items.length}
        <button class="btn-quiet" onclick={() => (whole[key] = true)}>{t('plugin.all_n', { n: shelf.items.length })}</button>
      {/if}
    </div>
    <div class="pv-grid {shelf.shape}" style="grid-template-columns: repeat({fits}, minmax(0, 1fr))">
      {#each shelf.items.slice(0, shown) as card, i (i)}
        {@render cardOf(card, shelf.shape, `${key}:${i}`)}
      {/each}
    </div>
  </section>
{/snippet}

{#snippet buttonsOf(buttons: Button[])}
  {#if buttons.length}
    <div class="pv-buttons">
      {#each buttons as button, i (i)}
        <button
          class={button.style === 'primary' ? 'primary' : button.style === 'danger' ? 'btn-danger' : 'btn-outline'}
          disabled={busy !== null}
          class:waiting={busy === `button:${i}`}
          onclick={() => onact(button.action, `button:${i}`)}
        >
          {button.label}
        </button>
      {/each}
    </div>
  {/if}
{/snippet}

<!-- One of several named values, chosen from a list that opens in place: the page has no drop-down
     of the system's, and a list in the page's own flow needs no placing. -->
{#snippet chooser(id: string, label: string, options: Choice[])}
  {@const value = page.values[id] ?? ''}
  <div class="pv-chooser">
    {#if label}<span class="pv-label">{label}</span>{/if}
    <!-- The button and the list that hangs from it: the list is placed against this box, over
         whatever follows on the page. -->
    <div class="pv-pick">
      <button
        class="pv-chosen"
        class:open={listed === id}
        aria-haspopup="listbox"
        aria-expanded={listed === id}
        onclick={(e) => toggleList(id, e.currentTarget, options.length)}
      >
        <span class="pv-chosen-text">{labelOf(options, value)}</span>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.25 8 10.25l4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
      {#if listed === id}
        <div class="pv-options scrollable" class:up={drop.up} role="listbox" aria-label={label} style="max-height: {drop.room}px" use:listUp>
          {#each options as option (option.value)}
            <button class="menu-item choice" class:sel={option.value === value} role="option" aria-selected={option.value === value} onclick={() => choose(id, option.value)}>
              <span class="choice-name">{option.label}</span>
              {#if option.value === value}<Glyph name="check" size={15} />{/if}
            </button>
          {/each}
        </div>
      {/if}
    </div>
  </div>
{/snippet}

{#snippet pickerOf(picker: Picker)}
  {@render chooser(picker.id, picker.label, picker.options)}
{/snippet}

{#snippet fieldOf(field: Field, buttons: Button[])}
  {#if field.type === 'note'}
    <p class="pv-text">{field.value}</p>
  {:else if field.type === 'code'}
    <div class="pv-code">
      {#if field.label}<span class="pv-label">{field.label}</span>{/if}
      <span class="pv-code-value" data-selectable>{field.value}</span>
      <button class="btn-outline btn-sm" onclick={() => void copyCode(field.id, field.value)}>
        {t(copied === field.id ? 'plugin.code_copied' : 'plugin.code_copy')}
      </button>
    </div>
  {:else if field.type === 'switch'}
    <div class="pv-switch">
      <span class="pv-switch-text">
        <span>{field.label}</span>
        {#if field.hint}<span class="pv-hint">{field.hint}</span>{/if}
      </span>
      <button
        class="switch"
        class:on={page.values[field.id] === 'true'}
        role="switch"
        aria-checked={page.values[field.id] === 'true'}
        aria-label={field.label}
        onclick={() => (page.values[field.id] = page.values[field.id] === 'true' ? 'false' : 'true')}
      >
        <span class="switch-knob"></span>
      </button>
    </div>
  {:else if field.type === 'select'}
    {@render chooser(field.id, field.label, field.options)}
    {#if field.hint}<span class="pv-hint">{field.hint}</span>{/if}
  {:else}
    <label class="pv-field">
      {#if field.label}<span class="pv-label">{field.label}</span>{/if}
      <input
        class="link-input"
        type={field.type === 'password' ? 'password' : 'text'}
        value={page.values[field.id] ?? ''}
        placeholder={field.placeholder}
        spellcheck="false"
        autocapitalize="off"
        autocorrect="off"
        autocomplete="off"
        oninput={(e) => (page.values[field.id] = e.currentTarget.value)}
        onkeydown={(e) => {
          if (e.key === 'Enter' && busy === null) submit(buttons);
        }}
      />
      {#if field.hint}<span class="pv-hint">{field.hint}</span>{/if}
    </label>
  {/if}
{/snippet}

{#snippet rowOf(row: Row, i: number)}
  <button class="pv-row" disabled={!pressable(row) || busy !== null} class:waiting={busy === `row:${i}`} onclick={() => onfollow(row, `row:${i}`)}>
    {@render picture(row.image, 'row', row.progress, '', row.watched)}
    <span class="pv-row-text">
      <span class="pv-row-name">{row.title}</span>
      {#if row.subtitle}<span class="pv-row-sub">{row.subtitle}</span>{/if}
      {#if row.text}<span class="pv-row-about">{row.text}</span>{/if}
    </span>
  </button>
{/snippet}

<!-- An entry of a list: the picture at the left, and beside it everything said of the title, a line
     each. The named facts stand in one line under it, each its name and its value side by side at
     their own width, the value in the colour of how it reads; a fact that is not known is not one
     (`views.ts`), so nothing stands in its place. -->
{#snippet entryOf(entry: Entry, i: number, numbered: boolean)}
  <button class="pv-entry" disabled={!pressable(entry) || busy !== null} class:waiting={busy === `entry:${i}`} onclick={() => onfollow(entry, `entry:${i}`)}>
    {#if numbered}<span class="pv-entry-n">{i + 1}</span>{/if}
    {@render picture(entry.image, 'poster', entry.progress, entry.badge, entry.watched)}
    <span class="pv-entry-text">
      <span class="pv-entry-name">{entry.title}</span>
      {#if entry.subtitle}<span class="pv-entry-sub">{entry.subtitle}</span>{/if}
      {#if entry.lines.length}
        <span class="pv-entry-lines">
          {#each entry.lines as line, n (n)}
            <span>{line}</span>
          {/each}
        </span>
      {/if}
      {#if entry.facts.length}
        <span class="pv-facts">
          {#each entry.facts as fact, n (n)}
            <span class="pv-fact">
              <span>{fact.label}</span>
              <span class="pv-fact-value" class:good={fact.tone === 'good'} class:fair={fact.tone === 'fair'} class:poor={fact.tone === 'poor'}>{fact.value}</span>
            </span>
          {/each}
        </span>
      {/if}
    </span>
  </button>
{/snippet}

<div class="pv">
  {#if page.error}
    <div class="pv-failed">
      <div class="pv-failed-title">{t('plugin.failed')}</div>
      <ErrorLine text={page.error} />
      <div class="pv-buttons"><button class="btn-outline" onclick={onretry}>{t('plugin.retry')}</button></div>
    </div>
  {/if}

  {#if !page.view}
    {#if page.loading}<div class="pv-wait" role="status">{t('plugin.loading')}</div>{/if}
  {:else if page.view.kind === 'shelves'}
    {#each page.view.shelves as shelf, i (i)}
      {@render shelfOf(shelf, `shelf:${i}`)}
    {:else}
      <div class="pv-wait">{t('plugin.nothing')}</div>
    {/each}
  {:else if page.view.kind === 'grid'}
    {@const grid = page.view}
    {#if grid.items.length}
      <div class="pv-grid {grid.shape}" style="grid-template-columns: repeat({columns[grid.shape]}, minmax(0, 1fr))">
        {#each grid.items as card, i (i)}
          {@render cardOf(card, grid.shape, `card:${i}`)}
        {/each}
      </div>
      {#if grid.more}
        <div class="pv-buttons centered">
          <button class="btn-outline" disabled={page.growing} onclick={ongrow}>{t(page.growing ? 'plugin.loading' : 'plugin.more')}</button>
        </div>
      {/if}
    {:else}
      <div class="pv-wait">{t('plugin.nothing')}</div>
    {/if}
  {:else if page.view.kind === 'list'}
    {@const listing = page.view}
    {#if listing.items.length}
      {#if listAs === 'cards'}
        <!-- The same entries as cards: the picture, the name and the line under it, as a grid of
             posters is drawn. Pressed, a card does what its row does. -->
        <div class="pv-grid poster" style="grid-template-columns: repeat({columns.poster}, minmax(0, 1fr))">
          {#each listing.items as entry, i (i)}
            {@render cardOf(entry, 'poster', `entry:${i}`)}
          {/each}
        </div>
      {:else}
        <div class="pv-list">
          {#each listing.items as entry, i (i)}
            {@render entryOf(entry, i, listing.numbered)}
          {/each}
        </div>
      {/if}
      {#if listing.more}
        <div class="pv-buttons centered">
          <button class="btn-outline" disabled={page.growing} onclick={ongrow}>{t(page.growing ? 'plugin.loading' : 'plugin.more')}</button>
        </div>
      {/if}
    {:else}
      <div class="pv-wait">{t('plugin.nothing')}</div>
    {/if}
  {:else if page.view.kind === 'detail'}
    {@const d = page.view}
    <div class="pv-detail">
      {#if d.poster}
        {@render picture(d.poster, 'poster', d.progress, '', false)}
      {/if}
      <div class="pv-detail-text">
        {#if d.subtitle}<div class="pv-detail-sub">{d.subtitle}</div>{/if}
        {#if d.meta.length}
          <!-- The facts of a title as the catalog's own page has them: one line, a dot between. -->
          <div class="pv-meta"><Parts line={d.meta} wrap /></div>
        {/if}
        {#if d.overview}<p class="pv-overview">{d.overview}</p>{/if}
        {#each d.pickers as picker (picker.id)}
          {@render pickerOf(picker)}
        {/each}
        {@render buttonsOf(d.buttons)}
      </div>
    </div>
    {#if d.tabs.length}
      <div class="pv-tabs">
        <div class="segmented">
          {#each d.tabs as tab (tab.route)}
            <button class="segopt" class:sel={tab.selected} onclick={() => !tab.selected && onreplace(tab.route)}>{tab.label}</button>
          {/each}
        </div>
      </div>
    {/if}
    {#if d.rows.length}
      {#if d.rowsTitle}<h3 class="pv-shelf-name rows">{d.rowsTitle}</h3>{/if}
      <div class="pv-rows">
        {#each d.rows as row, i (i)}
          {@render rowOf(row, i)}
        {/each}
      </div>
    {/if}
    {#each d.shelves as shelf, i (i)}
      {@render shelfOf(shelf, `shelf:${i}`)}
    {/each}
  {:else if page.view.kind === 'form'}
    {@const form = page.view}
    <div class="pv-form">
      {#if form.text}<p class="pv-text">{form.text}</p>{/if}
      {#each form.fields as field (field.id)}
        {@render fieldOf(field, form.buttons)}
      {/each}
      {#if form.error}<div class="link-error" role="alert">{form.error}</div>{/if}
      {@render buttonsOf(form.buttons)}
    </div>
  {:else if page.view.kind === 'message'}
    <div class="pv-message">
      {#if page.view.text}<p class="pv-text">{page.view.text}</p>{/if}
      {@render buttonsOf(page.view.buttons)}
    </div>
  {:else}
    <div class="pv-wait">{t('plugin.unsupported')}</div>
  {/if}
</div>

<style>
  .pv {
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding-bottom: 20px;
  }

  .pv-wait {
    padding: 26px 2px;
    color: var(--fg3);
    font-size: 13px;
    text-align: center;
  }

  .pv-failed {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border-radius: var(--r2);
    background: rgba(var(--error-rgb), 0.1);
  }

  .pv-failed-title {
    color: var(--fg);
    font-size: 13.5px;
  }

  /* ---- Cards ---- */

  .pv-shelf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 28px;
    margin-bottom: 8px;
  }

  .pv-shelf-name {
    margin: 0;
    color: var(--fg);
    font-size: 15px;
    line-height: 22px;
    font-weight: 500;
  }

  .pv-shelf-name.rows {
    margin-bottom: -8px;
  }

  .pv-grid {
    display: grid;
    gap: 16px;
  }

  .pv-card {
    display: block;
    min-width: 0;
    padding: 0;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .pv-card:disabled,
  .pv-row:disabled,
  .pv-entry:disabled {
    cursor: default;
  }

  .pv-card.waiting,
  .pv-row.waiting,
  .pv-entry.waiting,
  .pv-buttons .waiting {
    opacity: 0.6;
  }

  .pv-card .card-name,
  .pv-card .card-left {
    min-width: 0;
    max-width: 100%;
  }

  .pv-card .card-left {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-height: 16px;
  }

  /* A picture's place has its shape before the picture comes, so nothing moves when it does. */
  .pv-picture {
    position: relative;
    display: block;
    border-radius: 8px;
    overflow: hidden;
    background: rgba(0, 0, 0, 0.35);
  }

  .pv-picture.poster {
    aspect-ratio: 2 / 3;
  }

  .pv-picture.wide,
  .pv-picture.row {
    aspect-ratio: 16 / 9;
  }

  .pv-picture.empty {
    box-shadow: inset 0 0 0 1px var(--line);
  }

  .pv-picture img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .pv-card:hover:not(:disabled) .pv-picture,
  .pv-card:focus-visible .pv-picture {
    outline: 2px solid var(--accent-hi);
    outline-offset: 1px;
  }

  .pv-badge {
    position: absolute;
    left: 6px;
    top: 6px;
    padding: 2px 6px;
    border-radius: 5px;
    background: rgba(0, 0, 0, 0.72);
    color: #d6d6de;
    font-size: 10.5px;
  }

  /* The top-right corner: a score and the watched mark, side by side. */
  .pv-corner {
    position: absolute;
    right: 6px;
    top: 6px;
    display: flex;
    align-items: center;
    gap: 4px;
  }

  /* As the badge opposite it, the value in the colour of how it reads (a list's facts' colours). */
  .pv-score {
    padding: 2px 6px;
    border-radius: 5px;
    background: rgba(0, 0, 0, 0.72);
    color: #d6d6de;
    font-size: 11.5px;
    font-weight: 600;
  }

  .pv-score.good {
    color: var(--ok);
  }

  .pv-score.fair {
    color: var(--warn);
  }

  .pv-score.poor {
    color: var(--error);
  }

  .pv-watched {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 9px;
    background: rgba(0, 0, 0, 0.72);
    color: #d6d6de;
  }

  .pv-watched svg {
    width: 12px;
    height: 12px;
  }

  /* Progress over a picture: a track every accent is 3:1 on. */
  .pv-progress {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 4px;
    background: rgba(0, 0, 0, 0.8);
  }

  .pv-progress-fill {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }

  /* ---- A list ---- */

  .pv-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .pv-entry {
    display: flex;
    align-items: flex-start;
    gap: 16px;
    padding: 10px 8px;
    border-radius: var(--r1);
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .pv-entry:hover:not(:disabled) {
    background: var(--hover);
  }

  .pv-entry:focus-visible {
    outline: 2px solid var(--accent-hi);
    outline-offset: -2px;
  }

  /* The entry's place in the list: a column of its own, wide enough for four digits, so that the
     pictures stand in one line down the whole list. */
  .pv-entry-n {
    flex: 0 0 30px;
    padding-top: 2px;
    color: var(--fg3);
    font-size: 12.5px;
    text-align: right;
  }

  .pv-entry > .pv-picture {
    flex: 0 0 96px;
  }

  .pv-entry-text {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
    /* Or a long name refuses to wrap inside the row. */
    min-width: 0;
  }

  .pv-entry-name {
    color: var(--fg);
    font-size: 16px;
    line-height: 22px;
    font-weight: 500;
  }

  .pv-entry-sub {
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
  }

  .pv-entry-lines {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-top: 4px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
  }

  /* The named facts in one line, each at its own width; a narrow window wraps them. */
  .pv-facts {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 16px;
    margin-top: 6px;
  }

  .pv-fact {
    display: flex;
    align-items: baseline;
    gap: 5px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 18px;
  }

  .pv-fact-value {
    color: var(--fg);
    font-size: 13.5px;
    font-weight: 500;
  }

  .pv-fact-value.good {
    color: var(--ok);
  }

  .pv-fact-value.fair {
    color: var(--warn);
  }

  .pv-fact-value.poor {
    color: var(--error);
  }

  /* ---- A title's page ---- */

  .pv-detail {
    display: flex;
    align-items: flex-start;
    gap: 18px;
  }

  .pv-detail > .pv-picture {
    flex: 0 0 150px;
  }

  .pv-detail-text {
    display: flex;
    flex-direction: column;
    gap: 10px;
    flex: 1;
    /* Or the description refuses to wrap inside the row. */
    min-width: 0;
  }

  .pv-detail-sub {
    color: var(--fg2);
    font-size: 13.5px;
  }

  /* Under the line over it by the catalog's 4px, not the column's 10: the two lines are one head. */
  .pv-meta {
    margin-top: -6px;
    color: var(--fg3);
    font-size: 11.5px;
  }

  .pv-detail-text > .pv-meta:first-child {
    margin-top: 0;
  }

  .pv-overview,
  .pv-text {
    margin: 0;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.5;
    white-space: pre-line;
  }

  .pv-buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }

  .pv-buttons.centered {
    justify-content: center;
  }

  .pv-tabs {
    overflow-x: auto;
    scrollbar-width: none;
  }

  .pv-tabs .segmented {
    width: max-content;
  }

  .pv-tabs .segopt {
    flex: 0 0 auto;
    padding-left: 12px;
    padding-right: 12px;
  }

  .pv-rows {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .pv-row {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    padding: 8px;
    border-radius: var(--r1);
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .pv-row:hover:not(:disabled) {
    background: var(--hover);
  }

  .pv-row > .pv-picture {
    flex: 0 0 152px;
  }

  .pv-row-text {
    display: flex;
    flex-direction: column;
    gap: 3px;
    flex: 1;
    min-width: 0;
  }

  .pv-row-name {
    color: var(--fg);
    font-size: 13.5px;
    line-height: 19px;
  }

  .pv-row-sub {
    color: var(--fg3);
    font-size: 12px;
  }

  .pv-row-about {
    display: -webkit-box;
    overflow: hidden;
    color: var(--fg2);
    font-size: 12.5px;
    line-height: 1.45;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
  }

  /* ---- A form ---- */

  .pv-form,
  .pv-message {
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: min(420px, 100%);
    margin: 0 auto;
  }

  .pv-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .pv-field .link-input {
    margin: 0;
  }

  .pv-label {
    color: var(--fg2);
    font-size: 12.5px;
  }

  .pv-hint {
    color: var(--fg3);
    font-size: 12px;
    line-height: 1.4;
  }

  .pv-switch {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    color: var(--fg);
    font-size: 13.5px;
  }

  .pv-switch-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .pv-code {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 14px;
    border-radius: var(--r2);
    background: var(--card);
  }

  .pv-code-value {
    color: var(--fg);
    font-size: 30px;
    line-height: 36px;
    font-weight: 600;
    letter-spacing: 0.12em;
  }

  .pv-chooser {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .pv-chooser .pv-label {
    flex: none;
    min-width: 84px;
  }

  /* The rest of the row: the button at its own width at the row's start, and room for a list
     wider than the button. */
  .pv-pick {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 0;
  }

  .pv-chosen {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    max-width: 320px;
    min-height: 32px;
    padding: 0 8px 0 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    color: var(--fg);
    font-size: 13px;
    cursor: pointer;
  }

  .pv-chosen:hover {
    background: var(--hover);
  }

  .pv-chosen-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pv-chosen svg {
    flex: none;
    width: 16px;
    height: 16px;
    color: var(--fg3);
    transition: transform 0.15s;
  }

  .pv-chosen.open svg {
    transform: rotate(180deg);
  }

  /* A menu hung from its button, over the page: under the button, or over it (`up`) where the
     page has no room below. A solid plate of the sheet's own colour: the sheet behind it is
     blurred already, and a second blur inside it is drawn again with every frame. */
  .pv-options {
    position: absolute;
    z-index: 20;
    top: calc(100% + 4px);
    left: 0;
    min-width: 200px;
    max-width: 100%;
    padding: 5px;
    overflow-x: hidden;
    overflow-y: auto;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    background: rgb(var(--sheet-rgb));
    box-shadow: var(--shade);
  }

  .pv-options.up {
    top: auto;
    bottom: calc(100% + 4px);
  }

  /* The mark of the chosen row follows the row's colour, as in the track menus. */
  .pv-options > .menu-item > :global(.glyph) {
    flex: none;
    color: inherit;
  }

  @media (max-width: 571px) {
    .pv-detail > .pv-picture {
      flex-basis: 104px;
    }

    .pv-row > .pv-picture {
      flex-basis: 112px;
    }
  }
</style>
