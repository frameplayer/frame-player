<script lang="ts">
  /// The play queue: the chapter list's markup plus a remove button and
  /// drag-to-reorder.
  ///
  /// The reorder lives here because nothing outside needs it — a grab offset,
  /// a hovered index and the flag that tells a drag's trailing click from a
  /// real one are as local as state gets.
  ///
  /// A long queue (a plugin's season of a thousand episodes, of which mpv holds a part: `playlist.all`) has a field to
  /// find an entry by, and draws the rows in sight alone, each of one height.
  import { tick, untrack } from 'svelte';

  import { FINISHED_FRACTION, positionsLoad } from '$lib/history.svelte';
  import { t } from '$lib/i18n.svelte';
  import { menuEnds } from '$lib/menu-ends';
  import { stillsInView } from '$lib/menu-stills';
  import { openEntry } from '$lib/playback.svelte';
  import { player } from '$lib/player.svelte';
  import { moveInQueue, playlist, type PlaylistEntry } from '$lib/playlist.svelte';
  import { rowsInSight, titlesWith } from '$lib/queue-window';
  import { MAX_NAME } from '$lib/queue-items';
  import { sourceId } from '$lib/source';
  import { canHaveStill } from '$lib/stills.svelte';
  import { changedList, pickForQueue, queueAsItems, saveQueueAs, saveQueueChanges } from '$lib/queue-mix.svelte';
  import { overlays } from '$lib/overlays.svelte';
  import { savedPlaylist, savedPlaylists } from '$lib/saved-playlists.svelte';
  import Glyph from './start/Glyph.svelte';
  import MenuBack from './MenuBack.svelte';
  import MenuBody from './MenuBody.svelte';
  import MenuStill from './MenuStill.svelte';

  interface Props {
    close: () => void;
    onRemove: (index: number) => void;
  }

  let { close, onRemove }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();

  /// The foot as tall as its actions while one line stands in for them: the panel stands on its lower edge, and a shorter
  /// one would leave a drop at its top outside (`overQueue`), to be opened instead of added.
  let foot = $state<HTMLDivElement | undefined>();
  let footH = $state(0);
  $effect.pre(() => {
    if (overlays.queueDrop) untrack(() => (footH = foot?.getBoundingClientRect().height ?? 0));
  });

  // ---- The list as a playlist ----

  /// The saved list this queue is no longer the same as.
  const changed = $derived(changedList());
  const saveable = $derived(queueAsItems().items.length > 0);
  /// The name being typed; null while nobody is saving.
  let naming = $state<string | null>(null);
  let nameEl = $state<HTMLInputElement | undefined>();

  function startNaming() {
    naming = '';
    void tick().then(() => nameEl?.focus({ preventScroll: true }));
  }

  function onNameKey(e: KeyboardEvent) {
    // The letters are the name's, not the player's keys.
    e.stopPropagation();
    // The Enter and the Escape of an input method are its own.
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      naming = null;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (naming?.trim() && saveQueueAs(naming)) naming = null;
    }
  }

  /// Where each entry was left, read once: the list is open for seconds.
  const positions = positionsLoad();
  /// A minute in, past the cards and the black, or where it was left.
  const INTO = 60;
  /// Songs have no frames, and a stream none that could be decoded.
  const pictures = $derived(
    player.videoW > 0 && playlist.all.length > 0 && playlist.all.every((e) => canHaveStill(e.path)),
  );
  $effect(() => {
    void playlist.all.length;
    if (el && pictures) return stillsInView(el);
  });

  function doneOf(path: string): number {
    const at = positions[sourceId(path)];
    return at && at.dur > 0 && at.pos < at.dur * FINISHED_FRACTION ? at.pos / at.dur : 0;
  }

  /// From here a list is long. A season of any show made by the year is under it, and looks as it always did.
  const LONG = 100;
  const long = $derived(playlist.all.length > LONG);
  /// The one height of a long list's rows: the text's, or the picture's with its padding.
  const ROW = $derived(pictures ? 49 : 34);
  let typed = $state('');
  let top = $state(0);
  let height = $state(300);
  /// The places in the queue of what the field leaves, and those of them that are drawn.
  const left = $derived(long && typed.trim() ? titlesWith(playlist.all.map((e) => e.title), typed) : null);
  const count = $derived(left?.length ?? playlist.all.length);
  const span = $derived<[number, number]>(long ? rowsInSight(count, ROW, top, height) : [0, count]);
  const drawn = $derived(Array.from({ length: span[1] - span[0] }, (_, i) => left?.[span[0] + i] ?? span[0] + i).filter((at) => playlist.all[at]));

  const box = () => el?.querySelector<HTMLElement>('.menu-body') ?? null;
  /// Over the first row, inside the box that scrolls.
  const PAD = 6;
  function scrollTo(to: number) {
    const list = box();
    if (!list) return;
    list.scrollTop = Math.max(0, to);
    top = list.scrollTop;
    height = list.clientHeight;
  }

  $effect(() => {
    if (!long || !el) return;
    const list = box();
    if (!list) return;
    const scrolled = () => {
      top = list.scrollTop;
      height = list.clientHeight;
    };
    list.addEventListener('scroll', scrolled, { passive: true });
    // Opened at the entry that plays, in the middle.
    untrack(() => {
      const at = playlist.all.findIndex((e) => e.index === player.playlistPos);
      // Opened with the keyboard, which the panel has put on a row of the list's top: it goes along (`MenuBody`).
      const keyboard = list.contains(document.activeElement);
      void tick().then(() => {
        if (at < 0) return;
        scrollTo(PAD + at * ROW - (list.clientHeight - ROW) / 2);
        if (keyboard) void focusRow(at);
      });
    });
    return () => list.removeEventListener('scroll', scrolled);
  });

  /// Row `n` of what is listed, brought into sight and given the keyboard.
  async function focusRow(n: number) {
    const list = box();
    if (!list) return;
    const y = PAD + n * ROW;
    if (y < list.scrollTop + ROW || y + 2 * ROW > list.scrollTop + list.clientHeight) scrollTo(y - (list.clientHeight - ROW) / 2);
    await tick();
    el?.querySelector<HTMLElement>(`[data-row="${n}"]`)?.focus({ preventScroll: true });
  }

  function onRowKey(e: KeyboardEvent) {
    const n = Number((e.target as HTMLElement).dataset.row ?? NaN);
    if (!long || Number.isNaN(n) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const to = { ArrowDown: n + 1, ArrowUp: n - 1, Home: 0, End: count - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    if (to < 0) el?.querySelector<HTMLElement>('.queue-find')?.focus({ preventScroll: true });
    else void focusRow(Math.min(count - 1, to));
  }

  /// Typed letters are the field's own, not the player's keys; Enter opens the first of what is left.
  function onFindKey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      if (typed) typed = '';
      else close();
    } else if (e.key === 'ArrowDown' && count) {
      e.preventDefault();
      void focusRow(0);
    } else if (e.key === 'Enter' && typed.trim() && left?.length) {
      e.preventDefault();
      pick(playlist.all[left[0]]);
    }
  }

  function pick(entry: PlaylistEntry) {
    close();
    openEntry(entry);
  }

  /// A film has dozens of entries and the list opens scrolled to the top, so
  /// the one playing is usually out of sight — the only row the viewer has a
  /// reference point for. `nearest`, so a row already visible scrolls nothing.
  $effect(() => {
    if (long) return;
    void tick().then(() =>
      el?.querySelector('.menu-item.sel')?.scrollIntoView({ block: 'nearest' }),
    );
  });

const DRAG_SLOP = 4;

let dragFrom = $state<number | null>(null);
/// Where it would land if released now. Same number as `dragFrom` until the
/// pointer crosses a neighboring row.
let dragTo = $state<number | null>(null);
let dragStartY = 0;
let dragRowHeight = 0;
/// Read from the markup, so it has to be state — the row's lifted styling
/// and the shift of its neighbors both key off it.
let dragArmed = $state(false);
/// The click a drag ends with. `onQueueUp` clears `dragArmed` before the
/// browser sends that click, so the row's handler cannot ask the drag itself —
/// it read a finished drag as a press and opened the entry that was moved.
/// Cleared in the next task: the click is dispatched in the same one as the
/// release, and a later keyboard activation must not be swallowed.
let swallowClick = false;

function onQueueDown(event: PointerEvent, index: number) {
  // The × is a control of its own; a press there is never a drag.
  if ((event.target as HTMLElement).closest('.queue-remove')) return;
  // What the field left out stands between the rows: there is no telling where one would land.
  if (left) return;
  const row = (event.currentTarget as HTMLElement).closest('.queue-row');
  if (!row) return;
  dragStartY = event.clientY;
  dragRowHeight = row.getBoundingClientRect().height || 1;
  dragFrom = index;
  dragTo = index;
  dragArmed = false;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function onQueueMove(event: PointerEvent) {
  if (dragFrom === null) return;
  const traveled = event.clientY - dragStartY;
  if (!dragArmed && Math.abs(traveled) < DRAG_SLOP) return;
  dragArmed = true;
  const steps = Math.round(traveled / dragRowHeight);
  const last = playlist.all.length - 1;
  dragTo = Math.min(last, Math.max(0, dragFrom + steps));
}

async function onQueueUp(event: PointerEvent) {
  const from = dragFrom;
  const to = dragTo;
  const wasDrag = dragArmed;
  if (wasDrag) {
    swallowClick = true;
    setTimeout(() => (swallowClick = false));
  }
  dragFrom = null;
  dragTo = null;
  dragArmed = false;
  try {
    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
  } catch {
    // The capture is gone already — nothing to release.
  }
  // A press that never traveled is a click, and the click handler on the row
  // does the rest.
  if (!wasDrag || from === null || to === null || from === to) return;
  await moveInQueue(from, to);
}

/// How far a row is displaced while a drag is in flight. The dragged row
/// follows the pointer in whole rows; the ones it passes step aside by one.
function queueRowShift(index: number): number {
  if (dragFrom === null || dragTo === null || !dragArmed) return 0;
  if (index === dragFrom) return (dragTo - dragFrom) * dragRowHeight;
  if (dragFrom < dragTo && index > dragFrom && index <= dragTo) return -dragRowHeight;
  if (dragFrom > dragTo && index < dragFrom && index >= dragTo) return dragRowHeight;
  return 0;
}

/// Same reasoning as the chapter list: a season has dozens of entries and the
/// one playing is the only row the viewer has a reference point for.
</script>

{#snippet head()}
  <div class="menu-title">{t('osc.queue')}<span class="menu-count">{playlist.all.length}</span></div>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="menu chapters queue" class:pictured={pictures} class:grabbing={dragArmed} class:long class:dropping={overlays.queueDrop} bind:this={el} onkeydown={onRowKey}>
  {#if long}
    <div class="queue-head">
      <MenuBack />
      {@render head()}
      <input
        class="queue-find"
        type="text"
        spellcheck="false"
        autocomplete="off"
        placeholder={t('plugin.select_filter')}
        aria-label={t('plugin.select_filter')}
        bind:value={typed}
        oninput={() => scrollTo(0)}
        onkeydown={onFindKey}
      />
    </div>
  {/if}
  <MenuBody>
    {#if !long}
      <MenuBack />
      {@render head()}
    {:else if !count}
      <div class="queue-none">{t('plugin.select_none')}</div>
    {:else}
      <div class="queue-space" style:height="{span[0] * ROW}px"></div>
    {/if}
    {#each drawn as at, i (at)}
      {@const entry = playlist.all[at]}
      <!-- A row and its remove button, not a button inside a button: nested
           interactive elements are invalid and the inner one stops being
           reachable. Same shape as the recents card and its × on the start
           screen. -->
      <div
        class="queue-row"
        class:dragging={dragArmed && dragFrom === at}
        style:transform="translateY({queueRowShift(at)}px)"
        style:height={long ? `${ROW}px` : null}
      >
        <button
          class="menu-item chapter-item"
          class:sel={entry.index === player.playlistPos}
          data-row={span[0] + i}
          onpointerdown={(e) => onQueueDown(e, at)}
          onpointermove={onQueueMove}
          onpointerup={(e) => void onQueueUp(e)}
          onpointercancel={(e) => void onQueueUp(e)}
          onclick={() => {
            // A drag ends with a click on the same element; the guard is
            // the flag the pointer handlers leave behind.
            if (swallowClick) {
              swallowClick = false;
              return;
            }
            pick(entry);
          }}
        >
          <svg class="queue-grip" viewBox="0 0 8 14" aria-hidden="true">
            <path d="M2 2h.01M6 2h.01M2 7h.01M6 7h.01M2 12h.01M6 12h.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          </svg>
          {#if pictures}
            <MenuStill
              of={{ path: entry.path, pos: positions[sourceId(entry.path)]?.pos || INTO }}
              done={doneOf(entry.path)}
            />
          {/if}
          <span class="chapter-name">{entry.title}</span>
        </button>
        <button
          class="queue-remove"
          aria-label={t('osc.queue_remove')}
          onclick={() => onRemove(entry.index)}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M1.2 1.2l7.6 7.6M8.8 1.2l-7.6 7.6"/>
          </svg>
        </button>
      </div>
    {/each}
    {#if long && count}
      <div class="queue-space" style:height="{(count - span[1]) * ROW}px"></div>
    {/if}
  </MenuBody>
  <!-- Under the list and not in it: a season's rows would put these out of sight. -->
  <div class="queue-foot" use:menuEnds bind:this={foot} style:min-height={overlays.queueDrop ? `${footH}px` : null}>
    <div class="menu-sep"></div>
    {#if overlays.queueDrop}
      <div class="queue-drop">{t('queue.drop')}</div>
    {:else if naming !== null}
      <div class="queue-name">
        <input
          class="queue-find"
          type="text"
          spellcheck="false"
          autocomplete="off"
          maxlength={MAX_NAME}
          placeholder={t('queue.name')}
          aria-label={t('queue.name')}
          bind:this={nameEl}
          bind:value={naming}
          onkeydown={onNameKey}
        />
        <button class="iconbtn sm" data-tip={t('queue.save_as')} aria-label={t('queue.save_as')} disabled={!naming.trim()} onclick={() => { if (naming && saveQueueAs(naming)) naming = null; }}>
          <Glyph name="check" size={15} />
        </button>
        <button class="iconbtn sm" data-tip={t('subs.cancel')} aria-label={t('subs.cancel')} onclick={() => (naming = null)}>
          <Glyph name="cross" size={14} />
        </button>
      </div>
    {:else}
      <button class="menu-item queue-act" onclick={() => void pickForQueue()}><Glyph name="plus" size={15} /><span>{t('queue.add_files')}</span></button>
      {#if changed}
        <button class="menu-item queue-act" onclick={() => saveQueueChanges()}><Glyph name="check" size={15} /><span>{t('queue.save_changes', { name: changed.name })}</span></button>
      {/if}
      {#if saveable && (changed || !savedPlaylist(playlist.list))}
        <button class="menu-item queue-act" onclick={startNaming}><Glyph name="download" size={15} /><span>{t('queue.save_as')}</span></button>
      {/if}
      {#if savedPlaylists().length}
        <button class="menu-item queue-act" onclick={() => { close(); overlays.playlists = true; }}><Glyph name="queue" size={15} /><span>{t('playlists.open')}</span></button>
      {/if}
    {/if}
  </div>
</div>

<style>
  /* `.queue-row` and `.queue-remove` live in app.css: the subtitle list in the
     track menu is a sibling component using the same markup, and a scoped copy
     here left its rows unstyled. Only the drag, which is this menu's alone,
     stays. */
  .queue-row.dragging {
    position: relative;
    z-index: 1;
    transition: none;
    background: var(--card-hi);
    border-radius: calc(var(--r2) - 5px);
  }

  /* The whole row is what is dragged; this says that it can be. The row
     itself keeps the pointer — a click on it plays the entry — and the grip,
     the one part that only means "move", is where the hand appears. */
  .queue-grip {
    flex: none;
    width: 8px;
    height: 14px;
    color: var(--fg3);
    cursor: grab;
  }

  /* Over the whole panel while a drag is in flight: the pointer leaves the
     grip at once, and the rows it crosses would each put back their own. */
  .menu.queue.grabbing,
  .menu.queue.grabbing :global(*) {
    cursor: grabbing;
  }

  /* Wider than the chapter list it shares its markup with: those are sentences,
     these are release names, and the panel grows with them until the window
     says no. */
  .menu.queue {
    /* The usual height and the rows of actions under the list, which do not scroll with it. */
    --menu-cap: 440px;
    max-width: min(520px, calc(var(--win-w) - 48px));
  }

  /* As wide whatever rows are drawn: the widest of those in sight would be another at every scroll. */
  .menu.queue.long {
    --menu-cap: 540px;
    width: 400px;
  }

  .queue-head {
    display: flex;
    flex-direction: column;
    flex: none;
    padding: 6px 6px 0;
  }

  .queue-find {
    height: 32px;
    margin: 4px 4px 2px;
    padding: 0 10px;
    border: 1px solid var(--line-hi);
    border-radius: calc(var(--r1) - 3px);
    background: var(--card);
    color: var(--fg);
    font: inherit;
    font-size: 13px;
  }

  .queue-find:focus-visible {
    outline: none;
    border-color: var(--accent-hi);
  }

  .queue-foot {
    flex: none;
    padding: 0 6px 6px;
  }

  /* An action beside choices: quieter than a film's name, as in the track menus. */
  .menu-item.queue-act {
    display: flex;
    align-items: center;
    gap: 9px;
    color: var(--fg2);
  }

  .menu-item.queue-act:hover {
    color: var(--fg);
  }

  .queue-act > span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .queue-name {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .queue-name .queue-find {
    flex: 1;
    min-width: 180px;
  }

  .queue-drop {
    padding: 8px 11px;
    color: var(--accent-text);
    font-size: 13.5px;
  }

  .menu.queue.dropping {
    border-color: var(--accent-hi);
  }

  .queue-space {
    flex: none;
  }

  .queue-none {
    padding: 10px 12px;
    color: var(--fg3);
    font-size: 13px;
  }
</style>
