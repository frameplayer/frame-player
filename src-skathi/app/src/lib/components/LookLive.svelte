<script lang="ts">
  /// The look's live editor over a film (look-live.svelte.ts): every choice of the look in a panel at the
  /// right, and the player under it as it is, playing. Beside the film and not a layer over it, as the
  /// room's panel is: it dims nothing, and what is not under it can be pressed. Onboarding's panel has the
  /// same choices over the demo, for a player with no film open.
  import type { AppearanceKey } from '$lib/appearance';
  import LookChoices from '$lib/components/LookChoices.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { keepFocusInView } from '$lib/dom';
  import { t } from '$lib/i18n.svelte';
  import { dropSeekPreview, lookNow, restoreLook, sameLook, showSeekPreview } from '$lib/look-live.svelte';
  import { overlays } from '$lib/overlays.svelte';
  import { startScreen } from '$lib/start-screen.svelte';
  import { mini } from '$lib/window-prefs.svelte';

  const before = lookNow();
  const changed = $derived(!sameLook(before, lookNow()));

  const close = () => (overlays.look = false);

  // What it is over went: the film, the full bar, or the room at the right.
  $effect(() => {
    if (startScreen.showEmpty || mini.on || overlays.room) close();
  });
  $effect(() => dropSeekPreview);

  function touched(key: AppearanceKey) {
    if (key === 'preview') showSeekPreview();
  }

  const swallow = (e: Event) => e.stopPropagation();

  /// Space and Enter on a button the keyboard is on press that button and are not the player's as well.
  /// After a mouse press they stay the player's, as over onboarding's panel (input.svelte.ts).
  function onKey(e: KeyboardEvent) {
    if (e.code !== 'Space' && e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
    if ((e.target as HTMLElement).matches('button:focus-visible')) e.stopPropagation();
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="looklive afloat"
  role="dialog"
  tabindex="-1"
  aria-labelledby="looklive-title"
  onclick={swallow}
  ondblclick={swallow}
  onpointerdown={swallow}
  onwheel={swallow}
  onkeydown={onKey}
  oncontextmenu={(e) => {
    e.preventDefault();
    e.stopPropagation();
  }}
>
  <header class="looklive-head">
    <h2 class="looklive-title" id="looklive-title">{t('look.live_title')}</h2>
    <button class="looklive-x" aria-label={t('bar.close')} data-tip={t('bar.close')} onclick={close}><Glyph name="cross" size={15} /></button>
  </header>
  <div class="looklive-body" onfocusin={keepFocusInView}>
    <LookChoices form="live" onTouch={touched} />
    <ScrollFade />
  </div>
  <footer class="looklive-foot">
    <button class="looklive-btn" disabled={!changed} onclick={() => restoreLook(before)}>{t('look.as_it_was')}</button>
    <button class="looklive-btn looklive-done" onclick={close}>{t('look.live_done')}</button>
  </footer>
</div>

<style>
  .looklive {
    position: absolute;
    /* Over what stands on the picture, under the context menu and the dialogs (as the room's panel). */
    z-index: 21;
    top: var(--top-reach, 48px);
    right: 10px;
    width: 316px;
    max-width: calc(100% - 20px);
    max-height: max(calc(100% - var(--top-reach, 48px) - var(--bar-reach, 122px) - 12px), min(240px, calc(100% - 64px)));
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--plate-line);
    border-radius: var(--r3);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    outline: none;
    cursor: default;
    animation: looklive-in 0.16s ease;
  }

  @keyframes looklive-in {
    from {
      opacity: 0;
    }
  }

  .looklive-head {
    flex: none;
    display: flex;
    align-items: center;
    padding: 14px 17px 8px;
  }

  .looklive-title {
    flex: 1 1 0;
    min-width: 0;
    margin: 0;
    font-size: 17px;
    line-height: 26px;
    font-weight: 600;
    letter-spacing: var(--tight1);
  }

  .looklive-x {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    margin: -1px -6px -1px 6px;
    padding: 0;
    border: 0;
    border-radius: var(--r1);
    background: transparent;
    color: var(--fg2);
    cursor: pointer;
  }

  .looklive-x:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .looklive-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 4px 17px 8px;
    scrollbar-width: thin;
  }

  .looklive-foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 17px 14px;
  }

  .looklive-btn {
    min-height: 30px;
    margin-left: -12px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--r1);
    background: transparent;
    color: var(--fg2);
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .looklive-btn:hover:not(:disabled) {
    background: var(--fill-hover);
    color: var(--fg);
  }

  .looklive-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .looklive-btn.looklive-done {
    margin-left: 0;
    background: var(--accent-rest);
    color: var(--on-accent);
  }

  .looklive-btn.looklive-done:hover {
    background: var(--accent-hover);
    color: var(--on-accent);
  }

  @media (prefers-reduced-motion: reduce) {
    .looklive {
      animation: none;
    }
  }
</style>
