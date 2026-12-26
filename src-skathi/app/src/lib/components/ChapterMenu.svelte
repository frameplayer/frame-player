<script lang="ts">
  import { tick } from 'svelte';

  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { jumpToChapter, playback } from '$lib/playback.svelte';
  import { stillsInView } from '$lib/menu-stills';
  import { chapterTitle, player } from '$lib/player.svelte';
  import { canHaveStill } from '$lib/stills.svelte';
  import MenuBack from './MenuBack.svelte';
  import MenuBody from './MenuBody.svelte';
  import MenuStill from './MenuStill.svelte';

  interface Props {
    close: () => void;
  }

  let { close }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();

  /// The frame is taken a little into the chapter: a cut's first frame is often black.
  const INTO = 2;
  const pictures = $derived(canHaveStill(player.filePath) && player.videoW > 0);
  $effect(() => {
    if (el && pictures) return stillsInView(el);
  });

  /// The chapter being played is usually out of sight in a list opened at the top. `nearest`, so an item already visible
  /// does not scroll anything.
  $effect(() => {
    void tick().then(() =>
      el?.querySelector('.menu-item.sel')?.scrollIntoView({ block: 'nearest' }),
    );
  });
</script>

<div class="menu chapters" class:pictured={pictures} bind:this={el}>
  <MenuBody>
    <MenuBack />
    <div class="menu-title">{t('osc.chapters')}</div>
    {#each player.chapters as chapter (chapter.index)}
      <button
        class="menu-item chapter-item"
        class:sel={chapter.index === playback.chapterIndex}
        onclick={() => {
          close();
          jumpToChapter(chapter);
        }}
      >
        {#if pictures}<MenuStill of={{ path: player.filePath ?? '', pos: chapter.time + INTO }} />{/if}
        <span class="chapter-name">{chapterTitle(chapter)}</span>
        <span class="hint">{formatTime(chapter.time)}</span>
      </button>
    {/each}
  </MenuBody>
</div>
