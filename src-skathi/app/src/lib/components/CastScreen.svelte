<script lang="ts">
  /// While the TV plays, this window is a remote: the video area becomes a status card. Opaque, because mpv sits paused
  /// behind on a frame the television has long moved past; its ground is drawn once more under the whole interface
  /// (`sk-cast-ground` in shell/Root.svelte), for when the card is away during a fullscreen change.
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { fadeTo } from '$lib/loop';
  import { cast, castLink, castLinkLine, disconnectCast, castStateLabel } from '$lib/cast.svelte';
  import { seek } from '$lib/seek.svelte';
  import { mini } from '$lib/window-prefs.svelte';
  import CastIcon from './CastIcon.svelte';
  import Glyph from './start/Glyph.svelte';
  import Parts from './Parts.svelte';

  interface Props {
    /// What is playing, by the same name the title bar shows.
    title: string;
    onclick: (e: MouseEvent) => void;
  }

  /// A double click is the picture's (`onVideoDblClick` on the page's root, where it bubbles): with a handler here as
  /// well, fullscreen would be asked for twice, in and straight back out.
  let { title, onclick }: Props = $props();
  const stateLine = $derived([
    cast.duration > 0 ? t('cast.position', { time: formatTime(cast.time), total: formatTime(cast.duration) }) : null,
    castStateLabel(),
  ]);
  /// The dot before the state: the accent and pulsing while the television is not yet playing.
  /** The waiting dot's pulse (1.2 s each way, to 0.25; still under reduced motion). */
  const dotWait = fadeTo(0.25, 1200, true);
  const dot = $derived(cast.state === 'playing' ? 'play' : cast.state === 'paused' ? 'hold' : 'wait');

  function endCast(e: MouseEvent) {
    e.stopPropagation();
    void disconnectCast();
  }
  function showLink(e: MouseEvent) {
    e.stopPropagation();
    castLink.open = true;
  }
  const linkLine = $derived(castLinkLine());
  const stop = (e: Event) => e.stopPropagation();
</script>

<!-- A click on the card is a click on the picture: it goes to the same deferred path as the video underneath. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- In a drag too (`data-drag-surface`, read by `onVideoPointerDown`): a press on the ground or the words moves the
     window, the button keeps its own press. -->
<div
  class="overlay castscreen cast-ground"
  data-drag-surface
  onclick={(e) => {
    if ((e.target as HTMLElement).dataset.dragSurface === undefined) return;
    onclick(e);
  }}
>
  {#if mini.on}
    <!-- The mini player. Its own controls stay its own (MiniButton.svelte), shown under the pointer: the chip then steps
         right of the way back, ending the cast takes the free top right corner, and the title gives way to the
         seekbar. -->
    <!-- Away while the seekbar is held: the finer drag's hint (PreciseHint.svelte) stands in the same place. -->
    {#if !seek.dragging}
      <span class="cs-mini-chip">
        <CastIcon kind={cast.kind ?? 'tv'} size={14} />
        <span class="cs-mini-name">{cast.deviceName ?? ''}</span>
      </span>
    {/if}
    <span class="cs-mini-line">
      <span class="cs-mini-title">{title}</span>
      <span class="cs-mini-state">{castStateLabel()}</span>
    </span>
    <button
      class="cs-mini-end"
      data-tip={t('cast.disconnect')}
      aria-label={t('cast.disconnect')}
      onclick={endCast}
      ondblclick={stop}
    >
      <Glyph name="here" size={18} />
    </button>
  {:else}
    <!-- The window: one centered column between the bars. -->
    <div class="castscreen-box" data-drag-surface>
      <span class="castscreen-on">
        <CastIcon kind={cast.kind ?? 'tv'} size={19} />
        <span class="castscreen-name">{cast.deviceName ?? ''}</span>
      </span>
      <span class="castscreen-title">{title}</span>
      <span class="castscreen-state">
        <i class="castscreen-dot {dot}" {@attach dot === 'wait' ? dotWait : null}></i>
        <Parts line={stateLine} wrap center />
      </span>
      <span class="castscreen-acts" data-drag-surface>
        <button
          class="btn-outline castscreen-off"
          data-tip={t('cast.disconnect')}
          aria-label={t('cast.disconnect')}
          onclick={endCast}
          ondblclick={stop}
        >
          <Glyph name="here" />
          {t('cast.continue_here')}
        </button>
        {#if castLink.known}
          <button class="btn-outline castscreen-link" onclick={showLink} ondblclick={stop}>
            <Glyph name={linkLine ? 'warn' : 'signal'} />
            {t('cast.link')}
          </button>
        {/if}
      </span>
      {#if linkLine}<span class="castscreen-note castscreen-slow">{linkLine}</span>{/if}
      {#if cast.volumeFixed}<span class="castscreen-note">{t('cast.volume_fixed')}</span>{/if}
      {#if cast.notice}<span class="castscreen-note">{cast.notice}</span>{/if}
    </div>
  {/if}
</div>

<style>
  /* The ground is `.cast-ground` (app.css), one rule with the ground drawn under the interface through a fullscreen
     change (`sk-cast-ground`, shell/Root.svelte) and the macOS cover over the video layer (child.rs `set_covered`), so
     the hand-over between them does not show. */

  /* Between the two bars. */
  .castscreen-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 9px;
    max-width: 100%;
    padding: var(--top-reach, 48px) 40px var(--bar-floor, 98px);
    color: var(--fg);
    text-align: center;
  }

  /* The words are the card's ground for a press. */
  .castscreen-on,
  .castscreen-title,
  .castscreen-state,
  .castscreen-note {
    pointer-events: none;
  }

  .castscreen-on {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    color: var(--fg2);
    font-size: 14px;
  }

  .castscreen-on :global(.cast-icon) {
    flex: none;
  }

  .castscreen-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }

  /* 34px at a 960px window. */
  .castscreen-title {
    max-width: min(680px, calc(var(--win-w) - 80px));
    /* Room for the letters that reach out of a line this tight, as `.audio-title` has (AudioScreen.svelte). */
    padding: 0.1em 0;
    margin: -0.1em 0;
    font-size: 34px;
    line-height: 1.15;
    font-weight: 600;
    letter-spacing: var(--tight2);
    overflow-wrap: anywhere;
    text-wrap: balance;
    /* Three lines at most, two in a low window, or a long name pushes the button under the control bar. */
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }

  .castscreen-state {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    max-width: 100%;
    color: var(--fg2);
    font-size: 14px;
  }

  .castscreen-dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ok);
  }

  .castscreen-dot.hold {
    background: var(--fg3);
  }

  .castscreen-dot.wait {
    background: var(--accent-hi);
  }

  /* A quiet outlined button (`.btn-outline`), the glyph before the words. */
  .castscreen-acts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 12px;
  }

  button.castscreen-off,
  button.castscreen-link {
    padding-left: 13px;
  }

  .castscreen-note {
    max-width: min(440px, calc(var(--win-w) * 0.8));
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
  }

  .castscreen-slow {
    color: var(--fg);
  }

  @media (max-width: 639px) {
    .castscreen-title {
      font-size: 26px;
    }
  }

  @media (max-height: 420px) {
    .castscreen-box {
      gap: 4px;
    }

    .castscreen-title {
      font-size: 22px;
      -webkit-line-clamp: 2;
      line-clamp: 2;
    }

    .castscreen-acts {
      margin-top: 4px;
    }

    /* The whole of it is in the sheet. */
    .castscreen-slow {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    button.castscreen-off,
    button.castscreen-link {
      min-height: 30px;
      padding: 4px 12px 4px 10px;
      font-size: 13px;
    }

    button.castscreen-off :global(.glyph),
    button.castscreen-link :global(.glyph) {
      width: 16px;
      height: 16px;
    }
  }

  /* No room over the bar: the button's glyph says it, and the sheet the rest. */
  @media (max-height: 379px) {
    .castscreen-slow {
      display: none;
    }
  }

  /* The mini player. Its corners are 30px squares 10px in (MiniButton.svelte), play a 64px circle in the middle, the
     seekbar with its times the bottom 46px or so (`.osc.pip` in Overrides.svelte), shown only under the pointer
     (`.idle-ui` away). The television's chip has the corners' shape and material (`.mini-corner`), and is a label: no
     pointer, no hover. */
  .cs-mini-chip {
    position: absolute;
    top: 10px;
    left: 10px;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    /* Room for both corners, so only the chip's place changes under the pointer, never its width. */
    max-width: calc(100% - 96px);
    height: 30px;
    padding: 0 10px 0 8px;
    border-radius: 8px;
    background: rgba(28, 28, 34, 0.62);
    backdrop-filter: blur(12px);
    color: var(--fg2);
    font-size: 12px;
    line-height: 16px;
    pointer-events: none;
    /* Right of the way back (30px) and a gap of 8 while the corners are shown. */
    transform: translateX(38px);
    transition: transform var(--chrome-fade, 0.25s) ease;
  }

  :global(.player.mini.idle-ui) .cs-mini-chip {
    transform: none;
  }

  /* Under 160px of height the chip's row comes within a few px of play's circle: under the pointer the chip goes. */
  @media (max-height: 159px) {
    .cs-mini-chip {
      opacity: 0;
      transition:
        transform var(--chrome-fade, 0.25s) ease,
        opacity var(--chrome-fade, 0.25s) ease;
    }

    :global(.player.mini.idle-ui) .cs-mini-chip {
      opacity: 1;
    }
  }

  .cs-mini-chip :global(.cast-icon) {
    flex: none;
    color: var(--accent-hi);
  }

  .cs-mini-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }

  .cs-mini-line {
    position: absolute;
    left: 11px;
    right: 11px;
    bottom: 11px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    color: var(--fg);
    pointer-events: none;
    /* Under the pointer the seekbar and its times are where the line is: it goes. */
    opacity: 0;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  :global(.player.mini.idle-ui) .cs-mini-line {
    opacity: 1;
  }

  .cs-mini-title,
  .cs-mini-state {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cs-mini-title {
    font-size: 12.5px;
    line-height: 16px;
    font-weight: 600;
  }

  .cs-mini-state {
    color: var(--fg2);
    font-size: 11.5px;
    line-height: 15px;
  }

  /* The smallest sizes: the title alone. */
  @media (max-height: 159px) {
    .cs-mini-state {
      display: none;
    }
  }

  /* Tall enough for the two lines between play and the times: the line stays, lifted over the times. */
  @media (min-height: 250px) {
    .cs-mini-line {
      opacity: 1;
      transform: translateY(-40px);
      transition: transform var(--chrome-fade, 0.25s) ease;
    }

    :global(.player.mini.idle-ui) .cs-mini-line {
      transform: none;
    }
  }

  button.cs-mini-end {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 20;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: rgba(28, 28, 34, 0.62);
    color: #f2f2f6;
    cursor: pointer;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  button.cs-mini-end:hover {
    background: rgba(48, 48, 58, 0.8);
    color: #fff;
  }

  :global(.player.mini.idle-ui) button.cs-mini-end {
    opacity: 0;
    pointer-events: none;
  }
</style>
