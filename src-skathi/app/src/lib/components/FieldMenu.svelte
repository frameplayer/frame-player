<script lang="ts">
  /// The menu of every text field: a right click on one, or the menu key in it, offers Cut, Copy, Paste and Select
  /// all. Skathi has no menu of its own there. One for the page, mounted once, so a new field has it by being a
  /// text field; what a field offers besides is `pasteAnd` (`field-edit.ts`).
  import { onMount } from 'svelte';
  import CardMenu, { type CardMenuState, type MenuRow } from '$lib/components/start/CardMenu.svelte';
  import { cleanText, editField, isSecret, pasteOffer, selectionOf, textFieldAt, undoKey, type TextField } from '$lib/field-edit';
  import { t } from '$lib/i18n.svelte';
  import { IS_MAC } from '$lib/platform';
  import { menuAsked } from '$lib/plugins/ui/card-menu';

  let menu = $state.raw<CardMenuState | null>(null);
  /// The last asking: a clipboard slow to answer opens nothing for a click that is over.
  let asked = 0;

  /// How long the clipboard is waited for. Not answered by then, or refused: Paste is offered all the same.
  const CLIPBOARD_MS = 200;
  const hasText = () =>
    Promise.race([
      navigator.clipboard.readText().then((text) => text !== '', () => true),
      new Promise<boolean>((done) => setTimeout(done, CLIPBOARD_MS, true)),
    ]);

  async function paste(el: TextField, at: { start: number; end: number }, then?: () => void) {
    const { value } = el;
    const text = await navigator.clipboard.readText().catch(() => '');
    if (!text || !el.isConnected || el.value !== value) return;
    // The same text again changes nothing, and is still what was asked to be opened.
    if (editField(el, text, at, 'insertFromPaste') || el.value === cleanText(text, false)) then?.();
  }

  /// Out of the field only once it is on the clipboard.
  async function cut(el: TextField, at: { start: number; end: number }) {
    const { value } = el;
    try {
      await navigator.clipboard.writeText(value.slice(at.start, at.end));
    } catch {
      return;
    }
    if (el.isConnected && el.value === value) editField(el, '', at, 'deleteByCut');
  }

  function rowsFor(el: TextField, pastes: boolean): MenuRow[] {
    const at = selectionOf(el);
    const { value } = el;
    /// `at` is a place in this text: a field written to under the open menu (a plugin's) has another one there.
    const ifSame = (act: () => void) => () => void (el.value === value && act());
    const none = at.start === at.end;
    const whole = () => ({ start: 0, end: el.value.length });
    const offer = pasteOffer(el);
    const rows: MenuRow[] = [];
    if (!isSecret(el)) {
      rows.push(
        { name: t('field.cut'), off: none || el.readOnly, act: ifSame(() => void cut(el, at)) },
        { name: t('field.copy'), off: none, act: ifSame(() => void navigator.clipboard.writeText(value.slice(at.start, at.end)).catch(() => {})) },
      );
    }
    rows.push({ name: t('field.paste'), off: !pastes || el.readOnly, act: ifSame(() => void paste(el, at)) });
    if (offer) rows.push({ name: offer.label, off: !pastes || offer.off, act: () => void paste(el, whole(), offer.run) });
    rows.push({ name: t('field.select_all'), parted: true, off: !el.value, act: () => el.select() });
    return rows.map((row) => ({ ...row, act: () => (close(), row.act()) }));
  }

  const close = () => (menu = null);

  async function onMenu(e: MouseEvent) {
    const ask = menuAsked(e);
    const el = ask && textFieldAt(e.target);
    if (!ask || !el) return;
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    const mine = ++asked;
    const pastes = await hasText();
    if (mine !== asked || document.activeElement !== el) return;
    const box = el.getBoundingClientRect();
    menu = {
      label: t('field.menu'),
      rows: rowsFor(el, pastes),
      point: ask.by === 'pointer' ? { x: ask.x, y: ask.y } : { x: Math.round(box.left), y: Math.round(box.bottom + 4) },
      keyboard: ask.by === 'keyboard',
      field: el,
      root: el.closest<HTMLElement>('.sk-window-root') ?? undefined,
    };
  }

  onMount(() => {
    const onkey = (e: KeyboardEvent) => {
      asked++;
      const el = textFieldAt(e.target);
      if (!el || !undoKey(el, e, IS_MAC)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onpress = () => void asked++;
    // Capture: a dialog stops the menu's event at its sheet, and a field its own keys.
    window.addEventListener('contextmenu', onMenu, true);
    window.addEventListener('keydown', onkey, true);
    window.addEventListener('pointerdown', onpress, true);
    return () => {
      window.removeEventListener('contextmenu', onMenu, true);
      window.removeEventListener('keydown', onkey, true);
      window.removeEventListener('pointerdown', onpress, true);
    };
  });
</script>

{#if menu}
  {#key menu}<CardMenu {menu} onclose={close} lifted />{/key}
{/if}
