<script lang="ts">
  /// `fp-input`. The text is the page's (`OwnedValue`): a key pressed is on the screen before the plugin
  /// hears of it, and what the plugin sets is put in only once it has heard everything.
  import { onMount } from 'svelte';
  import { Glyph } from './glyph';
  import type { TagProps } from './schema';
  import type { Surface } from './surface.svelte';
  import type { UiNode } from './tree.svelte';

  let { node, surface }: { node: UiNode; surface: Surface } = $props();

  const p = $derived(node.props as TagProps<'fp-input'>);
  const id = $derived(`fp-${surface.id}-${node.id}`);
  const note = $derived(p.error || p.hint);

  let el = $state<HTMLInputElement | undefined>();
  let composing = $state(false);

  const text = () => String(node.owned?.value ?? '');

  // The field is written only when it says something else, and its caret stays where it can.
  $effect(() => {
    const value = text();
    if (!el || composing || el.value === value) return;
    const at = document.activeElement === el ? el.selectionStart : null;
    el.value = value;
    if (at !== null) el.setSelectionRange(Math.min(at, value.length), Math.min(at, value.length));
  });

  onMount(() => {
    // Only from nobody, or from this plugin: an answer that comes late must not take the keyboard from
    // a field the viewer has gone on to.
    const now = document.activeElement;
    if (p.autofocus && (!now || now === document.body || now === document.documentElement || surface.host?.contains(now))) el?.focus({ preventScroll: true });
  });

  function settle() {
    if (node.owned?.left()) surface.fire(node, 'change', { value: text() });
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.isComposing || composing) return;
    e.preventDefault();
    settle();
    if (!surface.submit(node)) surface.fire(node, 'submit', { value: text() });
  }
</script>

<div class="pfield">
  {#if p.label && !p.hidelabel}<label class="pfield-label" for={id}>{p.label}</label>{/if}
  <div class="pfield-box" class:bad={!!p.error} class:off={p.disabled}>
    {#if p.kind === 'search'}<Glyph name="search" />{/if}
    <input
      bind:this={el}
      {id}
      type={p.kind === 'password' ? 'password' : 'text'}
      spellcheck="false"
      autocomplete="off"
      maxlength={p.maxlength ?? 4096}
      placeholder={p.placeholder}
      disabled={p.disabled}
      aria-label={p.label}
      aria-invalid={!!p.error}
      aria-describedby={note ? `${id}-note` : undefined}
      oninput={(e) => node.owned?.edit(e.currentTarget.value)}
      oncompositionstart={() => (composing = true)}
      oncompositionend={() => (composing = false)}
      onblur={settle}
      {onkeydown}
    />
  </div>
  {#if note}<div class={p.error ? 'link-error' : 'setting-hint'} id="{id}-note" role={p.error ? 'alert' : undefined}>{note}</div>{/if}
</div>

<style>
  .pfield {
    flex: none;
    min-width: 0;
  }

  /* Beside others it grows; in a column the same basis would be its height. */
  :global(.prow) > .pfield {
    flex: 1 1 200px;
  }

  .pfield-label {
    display: block;
    margin-bottom: 6px;
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
  }

  .pfield-box {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 36px;
    padding: 0 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg3);
  }

  .pfield-box:focus-within {
    border-color: var(--accent-hi);
  }

  .pfield-box.bad {
    border-color: var(--error);
  }

  .pfield-box.off {
    opacity: 0.5;
  }

  .pfield-box input {
    flex: 1;
    min-width: 0;
    height: 28px;
    color: var(--fg);
    font-size: 14px;
  }

  .pfield-box input:focus-visible {
    outline: none;
  }

  .pfield .link-error,
  .pfield .setting-hint {
    margin-top: 5px;
    overflow-wrap: anywhere;
  }
</style>
