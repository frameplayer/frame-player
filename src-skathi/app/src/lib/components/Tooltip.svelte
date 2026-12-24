<script lang="ts">
  /// The custom tooltip. One delegated mechanism serves every `[data-tip]` in
  /// the app (tooltip.svelte.ts); this draws what it hands over, against the
  /// element that carries `data-tip-anchor`, by CSS anchor positioning.
  ///
  /// It has to come after its anchor in the document wherever the anchor is
  /// inside a fixed or absolute box (the bars, a menu): such an anchor is found
  /// only by a box that follows it. So each window draws it last.

  interface Props {
    tooltip: { text: string; below: boolean };
    /// The widest it may be, where the window it is drawn in is narrower than
    /// the style's own limit (a menu level).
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
    /* Centered over the anchor; near a side of the window it slides along until
       it fits, and with no room above it goes under (the margin turns with it).
       `below` prefers under and goes over. The block margin is the gap to the
       anchor and the room kept from the window's top or bottom, the inline one
       the room kept from its sides. */
    position-area: top;
    position-try-fallbacks: flip-block;
    margin: 7px 8px;
    /* A path is the one tip that can be longer than the window, and it is never
       truncated: the useful part is its tail, so an ellipsis would hide exactly
       what is being looked for. It wraps instead.
       360px rather than 520: at the wider size a long path made one enormous
       line that read as a paragraph rather than a label. `anywhere` rather than
       `break-word` because a path or a release name is frequently a single
       unbroken token with no space to break at — `break-word` would leave it
       overflowing the box it was given.
       380 is that 360 plus the tip's own 18px of padding and 2px of border:
       the same box on screen, written as its outer size; the window term keeps
       16px clear of each edge. */
    max-width: min(380px, calc(var(--win-w) - 32px));
    width: max-content;
    overflow-wrap: anywhere;
    /* A tip is one line almost everywhere; the update button's is several —
       a heading, the release's summary, a line per change (release-notes.ts).
       `pre-line` keeps those breaks and still collapses every other run of
       whitespace, so a one-line tip renders exactly as before. */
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
