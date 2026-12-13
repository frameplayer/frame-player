<script lang="ts">
  /// The holiday hat, drawn over the "2" of the home screen's name (holiday-hat.ts says when). It is
  /// placed in em, so it follows every size the name takes; the text itself does not change. The cap
  /// sits high and leans right, so the digit's top stays readable: lit and shadowed sides on the cone,
  /// its fold darker, a fur brim with tufts along its top, a round pompom, and a faint shadow under the
  /// brim so that the white fur does not run into the white digit. The owner set the pose and the
  /// placement by hand on 2026-12-13.
  const uid = $props.id();
  const cone = `hat-cone-${uid}`;
  const fur = `hat-fur-${uid}`;
  const pom = `hat-pom-${uid}`;
  const TUFTS = [
    [-3.6, -1.05],
    [-2.2, -0.9],
    [-0.8, -1.05],
    [0.6, -0.9],
    [2, -1.05],
    [3.4, -0.9],
  ];
</script>

<svg class="holiday-hat" viewBox="0 0 48 48" aria-hidden="true">
  <defs>
    <linearGradient id={cone} gradientUnits="userSpaceOnUse" x1="-4" y1="-7" x2="4" y2="0">
      <stop offset="0" stop-color="#ff6b4f" />
      <stop offset=".45" stop-color="#d9302a" />
      <stop offset="1" stop-color="#981717" />
    </linearGradient>
    <linearGradient id={fur} gradientUnits="userSpaceOnUse" x1="0" y1="-1.6" x2="0" y2="1.5">
      <stop offset="0" stop-color="#ffffff" />
      <stop offset=".6" stop-color="#f3ece2" />
      <stop offset="1" stop-color="#cdbfae" />
    </linearGradient>
    <radialGradient id={pom} cx=".38" cy=".34" r=".7">
      <stop offset="0" stop-color="#ffffff" />
      <stop offset=".7" stop-color="#efe6da" />
      <stop offset="1" stop-color="#c4b5a2" />
    </radialGradient>
  </defs>
  <g transform="translate(17.9 27.6) rotate(15) scale(1.4)">
    <ellipse cx=".3" cy="1.5" rx="4.2" ry="1.05" fill="#000" opacity=".24" />
    <path d="M-3.6 0C-3.3-3.8-1.2-6.8 2.4-7.6C4.3-8 5.7-7 6-5.2C4.8-5.7 3.7-5.5 3.1-4.7C2.5-3.1 3.2-1.3 3.6 0Z" fill="url(#{cone})" />
    <path d="M-3.6 0C-3.3-3.8-1.2-6.8 2.4-7.6C.2-6.4-1.6-3.6-1.6 0Z" fill="#ff8a6a" opacity=".45" />
    <path d="M3.6 0C3.2-1.3 2.5-3.1 3.1-4.7C3.7-5.5 4.8-5.7 6-5.2C5.2-4.4 4.2-4.2 3.9-3.4C3.6-2.2 4-1 4.2 0Z" fill="#7a0f10" opacity=".55" />
    <rect x="-4.5" y="-1.1" width="9" height="2.5" rx="1.25" fill="url(#{fur})" />
    {#each TUFTS as [cx, cy], i (i)}
      <circle {cx} {cy} r=".62" fill="url(#{fur})" />
    {/each}
    <circle cx="6.1" cy="-4.9" r="1.55" fill="url(#{pom})" />
  </g>
</svg>

<style>
  /* 2 em square, its origin 0.4 em left of the digit and 0.95 em over it: the cap's own frame is
     in the viewBox's units, 24 to the em. */
  .holiday-hat {
    position: absolute;
    left: -0.4em;
    top: -0.95em;
    width: 2em;
    height: 2em;
    overflow: visible;
    pointer-events: none;
  }
</style>
