<script lang="ts">
  /// The control bar's right-hand tools, folded into one panel. That cluster grows with the *file* (chapters, dubs,
  /// subtitles), and past a certain width it takes the space the center column needs, so play/prev/next slide left of
  /// center: `Controls` decides when that would happen, and which tools exist.
  ///
  /// Picking a row calls the same `toggleMenu` as the button it replaces: the panel is *replaced* by the one it names, by
  /// the one-menu-at-a-time rule.
  import { t } from '$lib/i18n.svelte';
  import { hint } from '$lib/keys.svelte';
  import type { OscMenu } from '$lib/overlays.svelte';
  import { LOOP_LABEL, player } from '$lib/player.svelte';
  import type { TrackBadge } from '$lib/track-badge';
  import Glyph, { type GlyphName } from './start/Glyph.svelte';
  import MenuBody from './MenuBody.svelte';
  import TrackTag from './TrackTag.svelte';

  interface Props {
    /// Which tools this file offers, decided once in `Controls`.
    showQueue: boolean;
    showChapters: boolean;
    showAudio: boolean;
    showSubs: boolean;
    showCast: boolean;
    /// The tags the track buttons carry.
    audioTag: TrackBadge | null;
    subTag: TrackBadge | null;
    onPick: (kind: OscMenu) => void;
    onCycleLoop: () => void;
  }

  let {
    showQueue,
    showChapters,
    showAudio,
    showSubs,
    showCast,
    audioTag,
    subTag,
    onPick,
    onCycleLoop,
  }: Props = $props();
</script>

{#snippet tool(kind: OscMenu, glyph: GlyphName, label: string, badge: TrackBadge | null = null)}
  <!-- Drawn like the context menu's submenu heads: a row that opens a panel has to look different from one that acts. -->
  <button class="menu-item tool" onclick={() => onPick(kind)}>
    <Glyph name={glyph} />
    <span class="label">{label}</span>
    {#if badge}<TrackTag {badge} />{/if}
    <svg class="caret" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="M6 3.5 10.5 8 6 12.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
{/snippet}

<div class="menu moremenu">
  <MenuBody>
    <div class="menu-title">{t('osc.more_title')}</div>
    <!-- The one row that acts in place, as its button does: the panel stays up to show the new mode. -->
    <button class="menu-item tool" class:sel={player.loopMode !== 'off'} onclick={onCycleLoop}>
      <Glyph name="repeat" /><span class="label">{t(LOOP_LABEL[player.loopMode])}</span> <span class="hint">{hint('loop')}</span>
    </button>
    {#if showQueue || showChapters || showAudio || showSubs || showCast}
      <div class="menu-sep"></div>
    {/if}
    {#if showQueue}{@render tool('queue', 'queue', t('osc.queue'))}{/if}
    {#if showChapters}{@render tool('chapter', 'list', t('osc.chapters'))}{/if}
    {#if showAudio}{@render tool('audio', 'headphones', t('osc.audio'), audioTag)}{/if}
    {#if showSubs}{@render tool('sub', 'subs', t('osc.subs'), subTag)}{/if}
    {#if showCast}{@render tool('cast', 'cast', t('cast.tip'))}{/if}
  </MenuBody>
</div>

<style>
  /* Narrower than the lists: labels, not release names. */
  .menu.moremenu {
    min-width: 250px;
  }

  .menu-item .hint {
    color: var(--fg3);
    font-size: 12px;
  }

  .menu-item.tool {
    display: flex;
    align-items: center;
    gap: 11px;
  }

  /* The label takes the slack, so a tag sits against the caret. */
  .menu-item.tool .label {
    flex: 1;
  }

  .menu-item.tool .caret {
    flex: none;
    color: var(--fg3);
  }
</style>
