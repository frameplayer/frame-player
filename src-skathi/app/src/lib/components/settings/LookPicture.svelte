<script lang="ts">
  /// The player in small, over the rows of Settings → Appearance: the one picture of the look, with every
  /// choice of it in force. It shows the bar's material, width, density and transport, the seek preview, a
  /// menu in the theme's material, the accent on a glyph that is on, the glyphs' style and the seekbar's
  /// thickness. The choices under it are plain rows: a picture on each card was the same star a dozen times.
  ///
  /// Where everything stands is `look-picture.ts`; here it is drawn at the width there is, and a change of
  /// look moves each part to its new place.
  import { untrack } from 'svelte';
  import { resolve, withPick, type BarStyle } from '$lib/appearance';
  import { appearance } from '$lib/appearance.svelte';
  import { GLYPHS, barIconLine, type GlyphName } from '$lib/bar-icons';
  import { barIcons } from '$lib/bar-icons.svelte';
  import { DEMO_FRAME } from '$lib/demo-frame';
  import { t } from '$lib/i18n.svelte';
  import { FRAME, PICTURE_H, PICTURE_W, REST_W, TIME_W, TRANSPORT_W, VOLUME_W, lookPicture, type Box } from '$lib/look-picture';
  import { LOOK_STILL } from '$lib/look-still';
  import { THICKNESS_PX, seekbarLook, timeReadout } from '$lib/seekbar.svelte';

  let width = $state(0);
  const k = $derived(width / PICTURE_W);
  const look = $derived(appearance.look);
  const row = $derived(seekbarLook.previewText === 'row');
  const pic = $derived(lookPicture(look, resolve(withPick(appearance.picks, 'bar', 'glass'), appearance.caps), row));
  const line = $derived(barIconLine(barIcons.style, look.width === 'floating'));
  const trackH = $derived((3 * THICKNESS_PX[seekbarLook.thickness].track) / THICKNESS_PX.normal.track);

  /// The panel's material. Fading out under the classic bar it keeps the one it had.
  let material = $state<BarStyle>(untrack(() => (appearance.look.bar === 'minimal' ? 'glass' : appearance.look.bar)));
  $effect.pre(() => {
    if (look.bar !== 'minimal') material = look.bar;
  });

  const px = (n: number) => `${Math.round(n * k * 100) / 100}px`;
  const at = (x: number, y: number) => `transform: translate(${px(x)}, ${px(y)})`;
  const boxed = (b: Box) => `${at(b.x, b.y)}; width: ${px(b.w)}; height: ${px(b.h)}`;
  const size = (w: number, h: number) => `width: ${px(w)}; height: ${px(h)}`;
</script>

{#snippet glyph(name: GlyphName, s: number, on = false)}
  {@const g = GLYPHS[barIcons.style][name]}
  <svg viewBox="0 0 24 24" class:on style={size(s, s)}>
    {#if g.fill}<path d={g.fill} fill="currentColor" />{/if}
    {#if g.line}<path d={g.line} fill="none" stroke="currentColor" stroke-width={line} stroke-linecap="round" stroke-linejoin="round" />{/if}
  </svg>
{/snippet}

<div class="lp" class:classic={look.bar === 'minimal'} style="height: {width ? px(PICTURE_H) : 'auto'}; font-size: {px(10.5)}; line-height: {px(14)}" bind:clientWidth={width} aria-hidden="true">
  {#if width}
    <img class="lp-film" src={LOOK_STILL} alt="" />

    <div class="lp-menu" style="top: {px(12)}; right: {px(12)}; width: {px(128)}; padding: {px(5)}">
      {#each [70, 60, 46, 54] as w, i (i)}
        <div class="lp-item" class:on={i === 0} style="height: {px(19)}; padding: 0 {px(8)}"><span style="width: {w}%; height: {px(4)}"></span></div>
      {/each}
    </div>

    <div class="lp-shade" style="height: {px(96)}"></div>
    <div class="lp-panel" data-bar={material} style="{boxed(pic.panel)}; border-radius: {px(12)}"></div>

    <div class="lp-part" style={at(pic.elapsed.x, pic.elapsed.y - 1)}>18:42</div>
    <div class="lp-part lp-total" style="{at(pic.total.right - TIME_W, pic.total.y - 1)}; width: {px(TIME_W)}">{timeReadout.remaining ? '−27:23' : '46:05'}</div>
    <div class="lp-track" style="{at(pic.track.x, pic.track.y - trackH / 2)}; width: {px(pic.track.w)}; height: {px(trackH)}"><span></span></div>

    <div class="lp-part lp-cluster" style="{at(pic.volume.x, pic.volume.y - 8)}; {size(VOLUME_W, 16)}; gap: {px(8)}">
      {@render glyph('volume', 16)}
      <span class="lp-volume" style={size(40, 3)}><span></span></span>
    </div>
    <div class="lp-part lp-cluster" style="{at(pic.transport.x, pic.transport.y - 11)}; {size(TRANSPORT_W, 22)}; gap: {px(11)}">
      {@render glyph('prev', 16)}{@render glyph('pause', 22)}{@render glyph('next', 16)}
    </div>
    <div class="lp-part lp-cluster" style="{at(pic.rest.x, pic.rest.y - 8)}; {size(REST_W, 16)}; gap: {px(10)}">
      {@render glyph('loop', 16, true)}{@render glyph('subs', 16)}{@render glyph('fullscreen', 16)}
    </div>

    <div class="lp-plate" class:shown={look.preview === 'near'} style="{boxed(pic.plate)}; border-radius: {px(8)}"></div>
    <img class="lp-frame" src={DEMO_FRAME} alt="" style="{at(pic.frame.x, pic.frame.y)}; {size(FRAME.w, FRAME.h)}; border-radius: {px(5)}" />
    <div class="lp-text" class:row class:bare={look.preview !== 'above' || look.bar === 'minimal'} style="{at(pic.text.x - 60, pic.text.y)}; width: {px(120)}">
      <div class="lp-words" style="gap: 0 {px(6)}; padding: 0 {px(6)}; border-radius: {px(5)}"><span>24:10</span><span class="lp-chapter">{t('chapter.generic', { n: 3 })}</span></div>
    </div>
  {/if}
</div>

<style>
  .lp {
    position: relative;
    overflow: hidden;
    border-radius: var(--r1);
    background: #0b0503;
    color: #fff;
    white-space: nowrap;
  }

  .lp-film {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
  }

  .lp-panel,
  .lp-part,
  .lp-track,
  .lp-plate,
  .lp-frame,
  .lp-text {
    position: absolute;
    top: 0;
    left: 0;
    transition:
      transform 0.45s cubic-bezier(0.22, 1, 0.36, 1),
      width 0.45s cubic-bezier(0.22, 1, 0.36, 1),
      height 0.45s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.35s ease,
      background-color 0.35s ease,
      border-color 0.35s ease;
  }

  /* Two layers for two bars, each fading where it stands. */
  .lp-shade {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    background: linear-gradient(to bottom, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.35) 40%, rgba(0, 0, 0, 0.85));
    opacity: 0;
    transition: opacity 0.35s ease;
  }

  .classic .lp-shade {
    opacity: 1;
  }

  /* Out first and fast, with everything else waiting for it: the row spreads to the window's sides, and
     went through the panel's edge on its way while the panel was still there. */
  .classic .lp-panel {
    opacity: 0;
    transition: opacity 0.14s ease;
  }

  .classic .lp-part,
  .classic .lp-track,
  .classic .lp-plate,
  .classic .lp-frame,
  .classic .lp-text {
    transition-delay: 0.08s;
  }

  /* Glass: a clear pane, told by its edge. Not the bar's own effect, which takes the video layer. */
  .lp-panel {
    border: 1px solid rgba(255, 255, 255, 0.34);
    background-color: rgba(20, 17, 22, 0.42);
  }

  .lp-panel[data-bar='matte'] {
    border-color: rgba(255, 255, 255, 0.08);
    background-color: rgba(26, 26, 32, 0.97);
  }

  .lp-total {
    text-align: right;
  }

  .lp-track,
  .lp-volume {
    border-radius: 99px;
    background: rgba(255, 255, 255, 0.36);
  }

  .lp-track span,
  .lp-volume span {
    display: block;
    width: 41%;
    height: 100%;
    border-radius: 99px;
    background: #fff;
  }

  .lp-volume span {
    width: 70%;
  }

  .lp-cluster {
    display: flex;
    align-items: center;
  }

  .lp-cluster svg {
    flex: none;
    display: block;
  }

  .lp-cluster svg.on {
    color: var(--accent-bar);
  }

  /* Where the accent is no colour, "on" has a ground, as on the bar. */
  :global(html[data-accent-white]) .lp-cluster svg.on {
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.28);
  }

  .lp-plate {
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(20, 20, 26, 0.92);
    opacity: 0;
  }

  .lp-plate.shown {
    opacity: 1;
  }

  .lp-frame {
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.5);
  }

  .lp-text {
    display: flex;
    justify-content: center;
  }

  .lp-words {
    display: flex;
    flex-direction: column;
    align-items: center;
    background-color: rgba(16, 16, 22, 0.72);
    transition: background-color 0.35s ease;
  }

  .row .lp-words {
    flex-direction: row;
  }

  .bare .lp-words {
    background-color: rgba(16, 16, 22, 0);
  }

  .lp-chapter {
    opacity: 0.85;
  }

  /* A menu, in the theme's own material. */
  .lp-menu {
    position: absolute;
    border: 1px solid var(--plate-line);
    border-radius: var(--r1);
    background-color: var(--plate);
    transition:
      background-color 0.35s ease,
      border-color 0.35s ease,
      border-radius 0.35s ease;
  }

  .lp-item {
    display: flex;
    align-items: center;
    border-radius: calc(var(--r1) - 4px);
  }

  .lp-item.on {
    background: var(--fill-hi);
  }

  .lp-item span {
    display: block;
    border-radius: 99px;
    background: rgba(255, 255, 255, 0.75);
  }

  @media (prefers-reduced-motion: reduce) {
    .lp .lp-panel,
    .lp .lp-part,
    .lp .lp-track,
    .lp .lp-plate,
    .lp .lp-frame,
    .lp .lp-text,
    .lp-shade,
    .lp-words,
    .lp-menu {
      transition: none;
    }
  }
</style>
