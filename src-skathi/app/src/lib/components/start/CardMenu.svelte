<script lang="ts" module>
  import type { GlyphName } from './Glyph.svelte';

  export interface MenuRow {
    /// The player's glyph, or `path`, somebody else's drawing in its place (a plugin's item). A row may have
    /// neither: its name then stands where the others' do.
    glyph?: GlyphName;
    path?: string | readonly { d: string; fill?: string }[];
    name: string;
    /// What tells it from the other rows, where two may have one name (a plugin's items); the name otherwise.
    key?: string;
    act: () => void;
    /// Colored under the pointer alone.
    danger?: boolean;
    /// Cannot be chosen now, and why.
    why?: string;
    /// Cannot be chosen now, and the row itself says why.
    off?: boolean;
    /// Starts a group.
    parted?: boolean;
  }

  export interface CardMenuState {
    title?: string;
    /// What a screen reader calls it, where no title is shown.
    label?: string;
    rows: MenuRow[];
    /// Where: a point (a right click), or the button it hangs from.
    point?: { x: number; y: number };
    anchor?: HTMLElement;
    /// What has the keyboard after it: the button it hangs from, or else what had it when it opened.
    opener?: HTMLElement;
    /// Opened by a key: the first row has it.
    keyboard: boolean;
    /// Where it is lifted to (`lifted`): the root of the window its card stands in. A window of its own (the settings',
    /// `.sk-window-root`) paints only what is under its root, in its own size; the player's is the document's body.
    root?: HTMLElement;
    /// The text field it is about, which keeps the keyboard and its selection: a field that lost them would save what
    /// is typed so far, or go. The menu's keys are taken on their way to it.
    field?: HTMLElement;
  }

  /// Closes the menu that is open: there is one at a time, whichever card it is of.
  let shut: (() => void) | null = null;
</script>

<script lang="ts">
  import { menuEnds } from '$lib/menu-ends';
  /// A card's menu, in the page: what the "…" and a right click on a card open, a plugin's card's too.
  ///
  /// Drawn outside `.overlay`, which scrolls, in the window's coordinates, and gone as soon as
  /// anything moves under it. `lifted`: at the document's root, for a card inside a sheet, where a fixed
  /// box is placed against the sheet and cut by the box that scrolls it (as `Choose`'s list).
  import { onMount, tick } from 'svelte';
  import { blockContextMenu, keepFocusInView } from '$lib/dom';
  import { pointAxis, shiftAxis, windowSize } from '$lib/floating';
  import { givesBack, menuKey } from '$lib/menu-keys';
  import Glyph from './Glyph.svelte';

  let { menu, onclose, lifted = false }: { menu: CardMenuState; onclose: () => void; lifted?: boolean } = $props();

  let el = $state<HTMLDivElement | undefined>();
  /// Rendered hidden, measured, shown.
  let place = $state<{ x: number; y: number; max: number } | null>(null);
  let opener: HTMLElement | null = null;
  /// Rows without a drawing keep the room of one where another row has it, so the names stand in a line.
  const drawn = $derived(menu.rows.some((row) => row.glyph || row.path));

  /// The row the keys are on, where the keyboard itself stays in a field (`menu.field`).
  let lit = $state(-1);

  const rowsOf = () => [...(el?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];

  /// The size of the window it stands in: a window of its own says its size on its root (`--win-w`, `--win-h`,
  /// `SettingsHost`), where `window` still has the player's.
  function viewport(): { width: number; height: number } {
    const style = menu.root ? getComputedStyle(menu.root) : null;
    const own = style ? { width: style.getPropertyValue('--win-w'), height: style.getPropertyValue('--win-h') } : null;
    return windowSize(own, { width: window.innerWidth, height: window.innerHeight });
  }

  $effect(() => {
    const { point, anchor, keyboard } = menu;
    void tick().then(async () => {
      // In a window of its own a box just put there has no size until that window's next frame (measured: 0 wide, and
      // the menu ran over the window's right edge). A timer beside the frame: a covered window may draw none.
      for (let i = 0; i < 10 && el && !el.offsetWidth; i++) await new Promise((next) => (requestAnimationFrame(next), setTimeout(next, 30)));
      if (!el) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const a = anchor?.getBoundingClientRect();
      const view = viewport();
      const x = a ? a.right - w : (point?.x ?? 0);
      let v = pointAxis(a ? a.bottom + 4 : (point?.y ?? 0), h, view.height);
      // Over its button, not on it.
      if (a && v.pos < a.bottom) v = pointAxis(a.top - 4, h, view.height);
      place = { x: shiftAxis(x, w, view.width), y: v.pos, max: v.room };
      // Shown first: nothing hidden takes the keyboard, which would stay on the card under the menu.
      await tick();
      if (!el) return;
      if (menu.field) lit = keyboard ? menu.rows.findIndex((row) => !row.why && !row.off) : -1;
      else if (keyboard) rowsOf()[0]?.focus();
      else el.focus({ preventScroll: true });
    });
  });

  onMount(() => {
    const box = el;
    const close = () => onclose();
    shut?.();
    shut = close;
    opener = menu.opener ?? menu.anchor ?? (document.activeElement as HTMLElement | null);
    const away = (e: Event) => {
      const at = e.target as Element | null;
      // The button it hangs from closes it by itself.
      if (at && (el?.contains(at) || menu.anchor?.contains(at))) return;
      if (menu.field && e.type === 'pointerdown' && (e as PointerEvent).button === 0) swallowClick(at);
      onclose();
    };
    const onkey = (e: KeyboardEvent) => {
      const rows = rowsOf();
      if (menu.field) return onFieldKey(e, rows);
      const does = menuKey(e.key, rows.length, rows.indexOf(document.activeElement as HTMLElement));
      // A row is pressed by its own key; the player's hotkeys are not for now.
      if (does === 'row') return;
      if (does === 'hold') return e.stopPropagation();
      if (does === 'close') onclose();
      else if (does !== 'drop') rows[does.focus]?.focus();
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', onkey, true);
    window.addEventListener('resize', onclose);
    window.addEventListener('blur', onclose);
    menu.field?.addEventListener('blur', onclose);
    // A scroll does not bubble, hence the capture.
    window.addEventListener('scroll', away, true);
    return () => {
      if (shut === close) shut = null;
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', onkey, true);
      window.removeEventListener('resize', onclose);
      window.removeEventListener('blur', onclose);
      menu.field?.removeEventListener('blur', onclose);
      window.removeEventListener('scroll', away, true);
      // Left with the keyboard nowhere, or on a row that has gone.
      if (givesBack(opener, document.activeElement, document, box)) opener?.focus({ preventScroll: true });
    };
  });

  /// The keys of a menu whose field has the keyboard: the menu's are not heard by the field, and any other puts the
  /// menu away and is typed.
  function onFieldKey(e: KeyboardEvent, rows: HTMLElement[]) {
    const all = [...(el?.querySelectorAll<HTMLElement>('button') ?? [])];
    const now = lit < 0 ? -1 : rows.indexOf(all[lit]);
    const does = menuKey(e.key, rows.length, now);
    if (does === 'hold') {
      if (!['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) onclose();
      return;
    }
    if (does === 'close') onclose();
    else if (does === 'row') rows[now]?.click();
    else if (does !== 'drop') lit = all.indexOf(rows[does.focus]);
    e.preventDefault();
    e.stopPropagation();
  }

  /// A press beside a field's menu only puts it away: its click does not close the dialog the field is in, nor pause
  /// the film. On a control the press is the control's.
  function swallowClick(at: Element | null) {
    if (at?.closest('button, a, input, textarea, label, [role="button"], [role="slider"]')) return;
    const eat = (e: Event) => {
      if (e.type === 'click') e.stopPropagation();
      window.removeEventListener('click', eat, true);
      window.removeEventListener('pointerdown', eat, true);
    };
    window.addEventListener('click', eat, true);
    // The next press, where this one had no click. Not this press itself, still on its way.
    setTimeout(() => window.addEventListener('pointerdown', eat, true));
  }

  /// The page's own key handler is on the window too and runs the player's actions: a key pressed on a
  /// row is the row's.
  const hold = (e: Event) => e.stopPropagation();

  /// The keyboard was taken elsewhere: a question of the player's came up under the menu, whose keys would still be
  /// the menu's. Its own button does with it what its press says.
  function onfocusout(e: FocusEvent) {
    const to = e.relatedTarget as Node | null;
    if (to && !el?.contains(to) && !menu.anchor?.contains(to)) onclose();
  }

  /// Moves the menu to the root of its card's window while it stands (`lifted`): a window of its own, or the document's.
  function toRoot(node: HTMLElement) {
    (menu.root ?? node.ownerDocument.body ?? node.ownerDocument.documentElement).append(node);
    return () => node.remove();
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="cardmenu scrollable"
  class:lifted
  use:menuEnds
  {@attach lifted && toRoot}
  role="menu"
  tabindex="-1"
  aria-label={menu.title ?? menu.label}
  bind:this={el}
  style="left: {place?.x ?? 0}px; top: {place?.y ?? 0}px; max-height: {place ? `${place.max}px` : 'none'}; visibility: {place ? 'visible' : 'hidden'}"
  onclick={hold}
  onmousedown={(e) => menu.field && e.preventDefault()}
  ondblclick={hold}
  onkeydown={hold}
  onfocusin={keepFocusInView}
  {onfocusout}
  oncontextmenu={blockContextMenu}
>
  {#if menu.title}<div class="menu-title">{menu.title}</div>{/if}
  {#each menu.rows as row, i (row.key ?? row.name)}
    {#if row.parted}<div class="menu-sep"></div>{/if}
    <button class="menu-item choice" class:danger={row.danger} class:lit={i === lit} role="menuitem" disabled={!!row.why || row.off} data-tip={row.why} onclick={row.act}>
      <!-- With a path the name is not drawn: any will do. -->
      {#if row.glyph || row.path}<Glyph name={row.glyph ?? 'dots'} path={row.path ?? null} />{:else if drawn}<span class="menu-blank"></span>{/if}
      <span class="choice-name">{row.name}</span>
    </button>
  {/each}
</div>

<style>
  .cardmenu {
    position: fixed;
    z-index: 60;
    min-width: 210px;
    max-width: calc(var(--win-w) - 16px);
    padding: 5px;
    overflow-x: hidden;
    overflow-y: auto;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
  }

  /* Over the sheet and everything else, at the document's root; outside the page's root, so its face is said
     again (`Choose`). */
  .cardmenu.lifted {
    z-index: 90;
    color: var(--fg);
    font-family:
      var(--face-digits), var(--face), 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI',
      'Microsoft YaHei', system-ui, sans-serif;
  }

  .cardmenu:focus-visible {
    outline: none;
  }

  /* As wide as a glyph (Glyph.svelte, 16 unless said). */
  .menu-blank {
    flex: none;
    width: 16px;
    height: 16px;
  }

  .menu-item.lit {
    background: var(--hover);
  }

  /* The glyph follows the row's color: app.css holds it at --fg2 otherwise. */
  .menu-item.danger:hover:not(:disabled),
  .menu-item.danger:hover:not(:disabled) > :global(.glyph) {
    color: var(--error);
  }
</style>
