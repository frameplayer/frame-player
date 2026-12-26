<script lang="ts">
  /// The custom tooltip. One delegated mechanism serves every `[data-tip]` (tooltip.svelte.ts); this draws what it hands
  /// over, by CSS anchor positioning, against the element that carries `data-tip-anchor`. Each window draws it last: an
  /// anchor inside a fixed or absolute box (the bars, a menu) is found only by a box that follows it in the document.

  interface Props {
    tooltip: { text: string; below: boolean };
    /// Where the window it is drawn in is narrower than the style's own limit (a menu level).
    maxWidth?: number | null;
  }

  let { tooltip, maxWidth = null }: Props = $props();
</script>

<div class="tip afloat" class:below={tooltip.below} style:max-width={maxWidth ? `${maxWidth}px` : undefined}>
  {tooltip.text}
</div>

<style>
  .tip {
    position: fixed;
    position-anchor: --tip;
    /* Centered over the anchor; near a side of the window it slides until it fits, and with no room above it goes under.
       `below` is the other way round. The block margin is the gap to the anchor and the room kept from the window's top or
       bottom, the inline one the room kept from its sides. */
    position-area: top;
    position-try-fallbacks: flip-block;
    margin: 7px 8px;
    /* A path can be longer than the window and is never truncated, since its tail is the useful part: it wraps, and
       `anywhere`, because it may be one token with no space to break at. */
    max-width: min(380px, calc(var(--win-w) - 32px));
    width: max-content;
    overflow-wrap: anywhere;
    /* The update button's tip has several lines (release-notes.ts). `pre-line` keeps those breaks and still collapses every
       other run of whitespace. */
    white-space: pre-line;
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    border: 1px solid var(--plate-line);
    border-radius: calc(var(--r1) - 1px);
    color: var(--fg);
    font-size: 12.5px;
    padding: 5px 9px;
    pointer-events: none;
    z-index: 90;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
  }

  .tip.below {
    position-area: bottom;
  }
</style>
