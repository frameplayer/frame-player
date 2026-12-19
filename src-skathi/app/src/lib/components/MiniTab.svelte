<script lang="ts">
  /// The mini player put away past the edge of the screen (`mini.stashed`): the whole window is this tab then,
  /// an arrow towards the screen over the film's own colours. mpv draws the whole frame over the small window
  /// (`pictureFills`) and the tab blurs it, so the colours move as the film does. A click brings the mini player
  /// back; a drag moves the tab along the edge, or pulls it off.
  import { mainWindow } from '$host/window';
  import { t } from '$lib/i18n.svelte';
  import { TAB_W } from '$lib/mini-geometry';
  import { mini, unstashMini } from '$lib/window-prefs.svelte';

  let press: { x: number; y: number } | null = null;
  /// The press became a drag: the system's loop takes the release, but the click may still arrive.
  let dragged = false;

  function down(e: PointerEvent) {
    e.stopPropagation();
    dragged = false;
    press = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
  }

  /// The button must not keep the keyboard once it is gone, or Enter would stay with it (`takeOffer`). Focused by the
  /// keyboard only (`onmousedown`): a key right after a press went nowhere, and all of them once it left under the press.
  const letGo = (e: Event) => (e.currentTarget as HTMLElement).blur();

  function move(e: PointerEvent) {
    e.stopPropagation();
    // Let go of outside the window, where no release reached the page.
    if (!(e.buttons & 1)) press = null;
    if (!press || (e.clientX - press.x) ** 2 + (e.clientY - press.y) ** 2 <= 25) return;
    press = null;
    dragged = true;
    letGo(e);
    void mainWindow.startDragging();
  }

  function click(e: MouseEvent) {
    e.stopPropagation();
    press = null;
    // A press of the keyboard's (`detail` 0) is no end of a drag.
    const drop = dragged && e.detail !== 0;
    dragged = false;
    if (drop) return;
    letGo(e);
    void unstashMini();
  }

  const stop = (e: Event) => e.stopPropagation();
  /// No menu: it would open over the strip, for a window that is out of sight.
  function menu(e: Event) {
    e.preventDefault();
    e.stopPropagation();
  }
</script>

{#if mini.stashed}
  <button
    class="minitab"
    class:left={mini.stashed === 'left'}
    style:--tab-w="{TAB_W}px"
    aria-label={t('mini.show')}
    onpointerdown={down}
    onmousedown={(e) => e.preventDefault()}
    onpointermove={move}
    onpointerup={() => (press = null)}
    onpointercancel={() => (press = null)}
    onclick={click}
    ondblclick={stop}
    oncontextmenu={menu}
  >
    <span class="arrow">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={mini.stashed === 'left' ? 'm9 5 7 7-7 7' : 'm15 5-7 7 7 7'} fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </span>
  </button>
{/if}

<style>
  /* Over everything of the player's, the resize strips (50) included: the window is this. */
  .minitab {
    position: absolute;
    inset: 0;
    z-index: 60;
    padding: 0;
    border: none;
    border-radius: 0;
    background: var(--tab-veil);
    backdrop-filter: blur(14px) saturate(1.5);
    color: var(--tab-arrow);
    cursor: pointer;
  }

  .minitab:hover {
    background: var(--tab-veil-hover);
  }

  /* The part of the window on the screen: put away past the right edge, its left side. */
  .arrow {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    display: grid;
    place-items: center;
    width: var(--tab-w);
  }

  .left .arrow {
    left: auto;
    right: 0;
  }

  .arrow svg {
    width: 22px;
    height: 22px;
    filter: drop-shadow(0 0 3px var(--tab-arrow-shade));
  }

  .minitab:focus-visible {
    outline: 2px solid var(--accent-hi);
    outline-offset: -3px;
  }
</style>
