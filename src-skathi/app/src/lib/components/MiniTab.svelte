<script lang="ts">
  /// What stays on the screen of a mini player put away past its edge (`mini.stashed`): a strip down its
  /// visible side with an arrow towards the screen, as the system's picture in picture has on a phone.
  /// A click brings the mini player back; a drag moves it along the edge, or off it. The film plays on.
  import { mainWindow } from '$host/window';
  import { t } from '$lib/i18n.svelte';
  import { TAB_W, type Side } from '$lib/mini-geometry';
  import { mini, unstashMini } from '$lib/window-prefs.svelte';

  /// The side it was last put away past, for the strip to fade where it stood.
  let side = $state<Side>('right');
  $effect(() => {
    if (mini.stashed) side = mini.stashed;
  });

  let press: { x: number; y: number } | null = null;
  /// The press became a drag: the system's loop takes the release, but the click may still arrive.
  let dragged = false;

  function down(e: PointerEvent) {
    e.stopPropagation();
    dragged = false;
    press = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
  }

  function move(e: PointerEvent) {
    e.stopPropagation();
    if (!press || (e.clientX - press.x) ** 2 + (e.clientY - press.y) ** 2 <= 25) return;
    press = null;
    dragged = true;
    void mainWindow.startDragging();
  }

  function click(e: MouseEvent) {
    e.stopPropagation();
    press = null;
    if (!dragged) void unstashMini();
    dragged = false;
  }

  const stop = (e: Event) => e.stopPropagation();
  /// No menu: it would open over the strip, for a window that is out of sight.
  function menu(e: Event) {
    e.preventDefault();
    e.stopPropagation();
  }
</script>

{#if mini.on}
  <button
    class="minitab"
    class:shown={mini.stashed !== null}
    class:left={side === 'left'}
    style:width="{TAB_W}px"
    aria-label={t('mini.show')}
    tabindex={mini.stashed ? 0 : -1}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={() => (press = null)}
    onpointercancel={() => (press = null)}
    onclick={click}
    ondblclick={stop}
    oncontextmenu={menu}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={side === 'left' ? 'm9 5 7 7-7 7' : 'm15 5-7 7 7 7'} fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>
{/if}

<style>
  /* Over everything of the player's, the resize strips (50) included: all of it that can be reached is this. */
  .minitab {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 60;
    display: grid;
    place-items: center;
    padding: 0;
    border: none;
    border-radius: 0;
    background: rgba(20, 20, 26, 0.72);
    color: #f2f2f6;
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s ease;
  }

  /* Put away past the left edge, the window's right side is what stays. */
  .minitab.left {
    left: auto;
    right: 0;
  }

  .minitab.shown {
    opacity: 1;
    pointer-events: auto;
  }

  .minitab:hover {
    background: rgba(44, 44, 54, 0.86);
    color: #fff;
  }

  .minitab svg {
    width: 20px;
    height: 20px;
  }

  .minitab:focus-visible {
    outline: 2px solid var(--accent-hi);
    outline-offset: -3px;
  }
</style>
