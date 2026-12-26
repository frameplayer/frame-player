<script lang="ts">
  /// The tag on the audio and subtitle buttons, and on their rows in the folded panel. What it says is `track-badge.ts`.
  import type { TrackBadge } from '$lib/track-badge';

  interface Props {
    badge: TrackBadge;
    /// Pinned to the lower-right corner of the glyph it stands on, rather than in the flow of a menu row.
    corner?: boolean;
    /// The tag's own width, for the glyph that has to make room for it.
    width?: number;
  }

  let { badge, corner = false, width = $bindable(0) }: Props = $props();
</script>

<span class="tag" class:on={badge.on} class:corner bind:offsetWidth={width} aria-hidden="true">{badge.text}</span>

<style>
  /* Dark when off: two white chips side by side pull the eye off the picture. A shade lighter than the scrim at the
     bottom of the bar, so the plate is a shape and not only its letters. */
  .tag {
    display: block;
    height: 12px;
    padding: 0 3px;
    border-radius: 3px;
    font-size: 8.5px;
    font-weight: 600;
    line-height: 12px;
    letter-spacing: 0.03em;
    background: #3a3a46;
    color: #e8e8ec;
    pointer-events: none;
  }

  .tag.on {
    background: var(--accent);
    color: var(--on-accent);
  }

  /* Measured from the glyph's box (`.glyphbox` in Controls.svelte), so it keeps to the corner at any size of the button,
     and adds nothing to its width. The gap to the glyph is a hole the glyph leaves, not a dark rim, which reads as a
     frame over a bright picture: `tagCut` in Controls.svelte is written against these numbers (`TAG_OUT_X`, `TAG_OUT_Y`,
     the height and the corner). */
  .tag.corner {
    position: absolute;
    right: -8px;
    bottom: -5px;
  }
</style>
