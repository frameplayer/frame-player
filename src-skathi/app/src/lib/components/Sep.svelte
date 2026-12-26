<script lang="ts">
  /// The separator between two facts of one line: a dot drawn by CSS, never a "·" in the text, whose size, weight and
  /// height differ in each face. Placed by `Parts.svelte`, which says how it stands in a line.
</script>

<span class="sep" aria-hidden="true"><span class="dot"></span></span>

<style>
  /* Halfway between the middle of the lowercase and the middle of the capitals and digits: a dot on the lowercase's middle
     reads low next to the digits. In all four faces x-height is 0.527 em (`make-faces.py` brings them to Onest's) and the
     capitals 0.70 to 0.71 em, so the middle between is (0.527 + 0.705) / 4 = 0.31 em over the baseline.
     In a baseline row a box with no text stands on the baseline, so the outer box is lifted by that and the dot inside
     lowered by half itself: two boxes, because Skathi drops a `calc()` of a font unit and `px` in an inset or a transform.
     3px falls on whole device pixels at 1x and 2x. */
  .sep {
    flex: none;
    align-self: baseline;
    position: relative;
    top: -0.31em;
    width: 3px;
    height: 3px;
    margin: 0 6px;
  }

  .dot {
    position: relative;
    top: 1.5px;
    display: block;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.6;
  }
</style>
