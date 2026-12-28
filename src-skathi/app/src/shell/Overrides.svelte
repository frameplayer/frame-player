<!-- Version 1's stylesheet as Skathi needs it written: each rule makes Skathi draw what WebKit and WebView2
     draw from the same CSS. Measured against the same build in Playwright WebKit and Chromium. -->
<style>
  /* The control bar as a rounded glass panel over the video (`data-glass`, appearance.svelte.ts;
     FPUI_GLASS for a run). The tint and the rim are the page's in every mode; what is behind them is the
     mode's:
     - css: backdrop-filter, Skathi's snapshot of its own frame (the matte bar);
     - slang: --shading: liquid-plus(...) (shaders/liquid-plus.slang), the glass bar. */
  :global(html[data-glass] .osc) {
    /* As far in as the islands at the top (window-look.ts `EDGE_GAP`). */
    left: 10px;
    right: 10px;
    bottom: 10px;
    padding: 6px 16px 10px;
    border-radius: 18px;
    /* Tint and rim over the glass; the env-free knobs for tuning by eye. */
    background: var(--glass-tint, rgba(255, 255, 255, 0.04));
    border: 1px solid var(--glass-rim, rgba(255, 255, 255, 0.18));
  }
  /* The panel on its way to another layout (lib/bar-motion.ts): its material is the plate's, which moves,
     and the bar itself has none. Every rule that gives the bar a material gives it to the plate as well. */
  :global(html[data-glass] .player .osc[data-moving]) {
    background: transparent;
    border-color: transparent;
    backdrop-filter: none;
    --shading: none;
  }
  :global(html[data-glass] .osc[data-moving] > .oscplate) {
    display: block;
    border-radius: var(--panel-r, 18px);
    background: var(--glass-tint, rgba(255, 255, 255, 0.04));
    border: 1px solid var(--glass-rim, rgba(255, 255, 255, 0.18));
  }
  :global(html[data-glass-shown] .osc.hidden) {
    opacity: 1;
    transform: none;
  }
  :global(html[data-glass-shown] .osc.gone) {
    visibility: visible;
  }
  :global(html[data-glass] .osc .oscscrim) {
    display: none;
  }
  :global(html[data-glass] .player.mini .osc) {
    left: 6px;
    right: 6px;
    bottom: 6px;
    padding: 2px 8px 4px;
    border-radius: 12px;
  }
  :global(html[data-glass='css'] .osc),
  :global(html[data-glass='css'] .osc > .oscplate) {
    backdrop-filter: blur(24px);
  }
  /* The bar drawn by a Slang backdrop effect over the default route, the video composited under the page
     as the video layer's picture (Skathi's Layer::picture, backdrop.rs). */
  /* The default glass: an inward refracting rim over a 2px-blurred clear panel. After the sixteen first
     arguments come the video's picture rectangle ("the whole bar" until glass-content.ts writes the real
     one), `isolate` (glass-content.ts, FPUI_GLASS_ISOLATE), the rim (its bezel 24px wide, its pull 26px,
     its light white; Settings can have it take the picture's color) and `limit`: only what is brighter
     than that luminance is darkened, each place by itself. */
  /* A start with a file given to the process (start-cover.ts `installStartBase`, Windows): the base under
     the page is the video layer's black, not the start screen's dark, until the file is open. */
  :global(html[data-start-file] .player.no-video) {
    background: #000;
  }
  :global(html[data-glass='slang'] .osc),
  :global(html[data-glass='slang'] .osc > .oscplate),
  :global(html[data-glass='slang'] .topbar:not(.bare) .isle),
  :global(html[data-glass='slang'] .topbar:not(.bare) .winbtns.round .isle-disc),
  :global(html[data-glass='slang'] .start-glass) {
    --shading: liquid-plus(40px, 14px, 0.08, 3px, 0.6, 2px, 0.6, 24px, 1.25, 0.25, 1, 0, 3, 1, 0.75, 1, -100000px, -100000px, 100000px, 100000px, 2, 24px, 26px, 0, 0.2);
    /* Fewer taps on battery, in energy saving and under CPU pressure (liquid-plus.slang, `quality`). */
    effect-quality: auto;
  }
  /* The islands of the title bar (TopBar.svelte) in the control bar's material, wherever there is a film
     under them. Their `--shading` is one rule each from glass-content.ts, which knows where each stands. */
  :global(html[data-glass] .topbar:not(.bare) .isle),
  :global(html[data-glass] .topbar:not(.bare) .winbtns.round .isle-disc) {
    background: var(--glass-tint, rgba(255, 255, 255, 0.04));
    border-color: var(--glass-rim, rgba(255, 255, 255, 0.18));
  }
  :global(html[data-glass='css'] .topbar:not(.bare) .isle),
  :global(html[data-glass='css'] .topbar:not(.bare) .winbtns.round .isle-disc) {
    background: rgba(20, 20, 26, 0.72);
    backdrop-filter: blur(24px);
  }
  :global(html[data-glass] .topbar .title),
  :global(html[data-glass] .topbar .appname) {
    color: #fff;
  }
  /* FPUI_GLASS_BAR_LAYOUT. `symmetric`: the top inset over the time row matches the bottom inset under the
     controls (whose 34px buttons leave ~8px under the icons). `compact`: the times on the seekbar's line,
     the controls row tighter. */
  :global(html[data-glass][data-bar='symmetric'] .osc) {
    padding-top: 21px;
  }
  :global(html[data-glass][data-bar='compact'] .osc) {
    padding: 8px 16px 3px;
  }
  :global(html[data-glass][data-bar='compact'] .osc .seekrow) {
    flex-wrap: nowrap;
  }
  :global(html[data-glass][data-bar='compact'] .osc .seekwrap) {
    order: 2;
    flex: 1 1 0;
    margin: 0 10px;
  }
  :global(html[data-glass][data-bar='compact'] .osc .seekrow .time:first-child) {
    order: 1;
    margin-right: 0;
  }
  :global(html[data-glass][data-bar='compact'] .osc .seekrow .time:last-child) {
    order: 3;
  }
  :global(html[data-glass][data-bar='compact'] .osc .controls) {
    margin-top: 0;
  }
  :global(html[data-glass][data-bar='compact'] .osc .controls button) {
    height: 30px;
  }
  /* `v1` / `v1-dark` (FPUI_GLASS_BAR_LAYOUT): times above a thick seekbar, transport and volume on the
     left, the other controls on the right. `v1-dark`: the same over a darker tint. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    /* 7px under the controls row: its glyphs sit optically closer to the bottom edge than the times to the top. */
    padding: 14px var(--pad-x) var(--pad-b);
    border-radius: var(--panel-r);
  }
  /* The controls' row and the corners of its two end buttons are counted from these (below, "One edge"). */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --panel-r: var(--bar-r, 16px);
    --pad-x: 22px;
    --pad-b: 7px;
  }
  :global(html[data-glass][data-bar='v1-dark'] .osc),
  :global(html[data-glass][data-bar='v1-dark'] .osc[data-moving] > .oscplate) {
    background: rgba(10, 10, 14, 0.72);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekrow .time),
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.speed) {
    font-size: 14px;
    color: #fff;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekwrap) {
    margin-top: 6px;
    /* SeekBar.svelte's vars. */
    --track-h: 6px;
    --knob: 14px;
  }
  /* The hover preview (the frame, the time, the chapter's title) sits whole above the bar, 8px clear of
     its top edge, whatever the knob's size: two lines do not fit between the edge and the knob. Its box is
     the seekbar's (`position: static` on that does not hand the preview to the bar in Skathi, measured),
     so the way up is the seekbar's height (`100%`) and `--bar-head`, what the bar has above the seekbar:
     its border, its top padding, the time row and the seekbar's margin. The time row's line height is
     written, since a font's own differs between systems. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --bar-head: 38px; /* 1 + 14 + 17 + 6 */
  }
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc) {
    --bar-head: 26px; /* 1 + 2 + 17 + 6 */
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekrow .time) {
    line-height: 17px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip) {
    bottom: calc(100% + var(--bar-head) + var(--strip-h, 0px) + 8px);
    /* Over the picture, not over the glass, where the bar's own text has no shadow. */
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7), 0 0 6px rgba(0, 0, 0, 0.45);
    /* An open preview moves to a new place (bar-motion.ts `glideTip`), and the plate of `near` comes or
       goes on the way: its border fades from none, not from the text's white. Nothing of this runs at a
       hover: a preview that opens has been undisplayed. */
    border-color: transparent;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip .tipplate) {
    border-color: transparent;
    transition:
      background-color 0.42s ease,
      border-color 0.42s ease,
      box-shadow 0.42s ease,
      backdrop-filter 0.42s ease;
  }
  /* That is `above`, the default, one of three places (seekbar.svelte.ts `PREVIEW_PLACES`, a setting). The
     rule for all: the bar's top edge never runs through a line of text.
     `near`: the preview down by the track, 8px clear of the hovered knob (the seekbar's 6px band, half the
     track, the knob's 11.5px), across the bar's edge, so it stands on a plate of its own. The blur keeps
     the edge out of the text, where a see-through fill alone shows it as a step of tone. Over white the
     text keeps 7:1 and more. A time readout under the plate steps aside (SeekBar.svelte). */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near']) {
    bottom: 29px;
    padding: 5px;
    gap: 0;
    border: 1px solid transparent;
    text-shadow: none;
  }
  /* An element of its own under the content, on the popup's border box: the exact frame is a native layer
     under the page, and the plate is cut where it is (SeekBar.svelte `plateCut`). */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .tipplate) {
    inset: -1px;
    border-radius: 13px;
    background: rgba(20, 20, 26, 0.72);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
  }
  /* The text stands 9px from the plate's edges as the eye measures it (the digits' tops, the last
     baseline, the glyphs' sides). The sides are the text's own, so the frame keeps the plate's 5px; the
     title is capped by the frame's width less them, or a long one would widen the plate. */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .tiptext) {
    padding: 0 3px;
    line-height: 16px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .hover-chapter) {
    max-width: calc(var(--thumb-w, 184px) - 6px);
    line-height: 15px;
  }
  /* On the plate the frame needs neither its white outline nor a shadow of its own. */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumb) {
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 8px;
    box-shadow: none;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumb.floor) {
    border-color: transparent;
  }
  /* A held bar takes the frame away and the next hover brings it back (SeekBar.svelte, `away`): the plate
     folds down to its text and opens again. The frame's box goes to nothing in px (a percentage is not
     interpolated, KNOWN-ISSUES 54), and the 5px under it with it: a margin, since a gap stays beside an
     empty box. The frame inside keeps its size, clipped, and fades. Only `away` changes its opacity, so a
     frame arriving at a hover is not faded in. */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumbwrap) {
    display: flex;
    justify-content: center;
    align-items: flex-start;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    margin-bottom: 5px;
    border-radius: 8px;
    transition:
      width 0.2s ease,
      height 0.2s ease,
      margin-bottom 0.2s ease;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumbwrap.away) {
    width: 0;
    height: 0;
    margin-bottom: 0;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumbwrap .thumb) {
    flex: none;
    transition: opacity 0.2s ease;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumbwrap.away .thumb) {
    opacity: 0;
  }
  /* `overlap`: the frame rests on the bar's top edge and the text is under it, straight on the glass. From
     the edge down: the bar's 1px rim, 2px, the time's line (15px), 1px, the chapter's (14px), and 2.5px to
     a hovered knob; the lines' heights are said, since 30px of text is what fits. With no chapter under
     the pointer the text is the time's line alone and the whole preview sits that much lower; crossing
     into a first chapter that starts late, it jumps unanimated. A readout the text reaches steps aside
     (SeekBar.svelte). */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap']) {
    bottom: calc(100% + var(--bar-head) - 33px);
    gap: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'] .tiptext) {
    height: 30px;
    justify-content: flex-start;
    gap: 1px;
    line-height: 15px;
    /* Closer and lighter than over the picture: the glass is already darkened under the text. */
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
  }
  /* No chapter, or the time and the chapter in one row (a setting): one line, the preview a line lower. */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'].nochap .tiptext),
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'].row .tiptext) {
    height: 15px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'] .hover-chapter) {
    margin-top: 0;
    line-height: 14px;
    color: rgba(255, 255, 255, 0.86);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'].row .hover-chapter) {
    line-height: 15px;
  }
  /* The seekbar's parts, straight on the glass, with no underlay and no outline. Three tones 3:1 apart
     need a glass darker than 0.067 (relative luminance), which most pictures give (0.03-0.11 on seven real
     frames, every pair 2.6-4.3). Over a bright flat color the track and the played part come within 2:1,
     and there the knob says where playback is. At 0.42 the two pairs are equally far from 3:1 on the real
     frames. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --seek-track: rgba(255, 255, 255, 0.42);
  }
  /* A chapter boundary is a gap: the track is drawn in pieces (SeekBar.svelte, `pieced`) with the glass
     itself between them. `--seek-gap` is its width (FPUI_GLASS_CHAPTER_GAP writes another,
     chapter-gap.ts). 3px by eye: at 2 it is hard to find between two pieces of a torrent's fainter track,
     at 4 a file of forty chapters reads as a dashed line. On that fainter track a gap is weak at any width
     (1.1-1.7:1 measured); the chapter's title under the pointer says the rest. */
  :global(html[data-glass][data-bar^='v1']) {
    --seek-gap: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seektrack) {
    height: 6px;
    border-radius: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece) {
    background: var(--seek-track);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece.first) {
    border-top-left-radius: 3px;
    border-bottom-left-radius: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece.last) {
    border-top-right-radius: 3px;
    border-bottom-right-radius: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece.played) {
    background: #fff;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekfill) {
    height: 6px;
    background: #fff;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece.first .seekfill) {
    border-radius: 3px 0 0 3px;
  }
  /* What a torrent has on disk, under `data-seek-ranges='line'` (and with the attribute absent): a thin
     white line down the track's middle, apart from the played part by its shape. */
  :global(html[data-glass][data-bar^='v1'] .osc .seekbuffered) {
    top: 2px;
    bottom: 2px;
    border-radius: 1px;
    background: #fff;
  }
  /* What is on disk under the other values of `data-seek-ranges` (seek-ranges.ts): a fill of the track's
     full height, under the played part and the A-B band.
     `fill`, the default: under a source that has a map (`.ranged`) the track steps back to white at 0.16
     and what is there is white at 0.50 (0.405 over the track); a file without a map keeps its track.
     `fill-always`: the fainter track for every source. `edge`: the track stays, what is there is a little
     lighter (0.62 over all) and closed above and below by a white hairline. */
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill'] .osc .seektrack.ranged .seekpiece),
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill-always'] .osc .seekpiece) {
    background: rgba(255, 255, 255, 0.16);
  }
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill'] .osc .seektrack.ranged .seekpiece.played),
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill-always'] .osc .seekpiece.played) {
    background: #fff;
  }
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill'] .osc .seekbuffered),
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill-always'] .osc .seekbuffered) {
    top: 0;
    bottom: 0;
    border-radius: 1px;
    background: rgba(255, 255, 255, 0.405);
  }
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='edge'] .osc .seekbuffered) {
    top: 0;
    bottom: 0;
    box-sizing: border-box;
    border-radius: 0;
    background: rgba(255, 255, 255, 0.345);
    border-top: 1px solid #fff;
    border-bottom: 1px solid #fff;
  }
  /* The A-B segment: a translucent band taller than the track between two solid white posts. Its shape
     tells it from both neighbors, whatever their tones: the played part, which the band's middle
     disappears into, still shows the posts and the band's rows above and below it. */
  :global(html[data-glass][data-bar^='v1'] .osc .abregion) {
    top: -4px;
    bottom: -4px;
    box-sizing: border-box;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.4);
    border-left: 2px solid #fff;
    border-right: 2px solid #fff;
  }
  /* A gap cuts the band as it cuts the track; only the band's own two ends have posts. */
  :global(html[data-glass][data-bar^='v1'] .osc .abregion.cut-head) {
    border-left-width: 0;
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .abregion.cut-tail) {
    border-right-width: 0;
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .abregion.disarmed) {
    background: rgba(255, 255, 255, 0.14);
    border-left-color: rgba(255, 255, 255, 0.6);
    border-right-color: rgba(255, 255, 255, 0.6);
  }
  /* 14px, and 16 under the pointer: at SeekBar.svelte's 1.3 the hovered knob is out of proportion on a 6px
     track. What takes the pointer is the seekbar's whole 18px band, not this. `data-seek-hover` gives the
     hover size to the demo (onboarding's shield keeps the pointer off the bar) and to captures
     (dev/seq.ts). */
  :global(html[data-glass][data-bar^='v1'] .osc .seekknob) {
    width: 14px;
    height: 14px;
    background: #fff;
    opacity: 1;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekwrap:hover .seekknob),
  :global(html[data-glass][data-bar^='v1'][data-seek-hover] .osc .seekknob) {
    transform: translate(-50%, -50%) scale(1.15);
  }
  /* The transport's place (appearance.ts; FPUI_GLASS_TRANSPORT), under any bar: `center` is the
     three-column row (volume, transport, the rest); `left` puts prev/play/next first and the volume after
     them. */
  /* One edge. The seekbar ends on the panel's padding, and the *glyphs* at the two ends of this row end
     there with it: the row reaches past the padding by what the end button has around its ink, `--hang-l`
     and `--hang-r`. The ink's place in each glyph's 24-unit box, from its path:
       the speaker, 3 units in:  (42 - 22) / 2 + 22 * 3 / 24 = 12.75
       fullscreen,  2.95 units in:  (42 - 22) / 2 + 22 * 2.95 / 24 = 12.7
       previous,    4.8 units in:  (28 - 22) / 2 + 22 * 4.8 / 24 = 7.4    (the transport first: its own boxes, below)
       pause,       6.45 units in:  (32 - 32) / 2 + 32 * 6.45 / 24 = 8.6  (one file: play is first)
     taken to a whole pixel, so that every glyph in the row stays on the pixels it was drawn on at 1x. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --hang-l: 13px;
    --hang-r: 13px;
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc) {
    --hang-l: 7px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls) {
    margin: 6px calc(0px - var(--hang-r)) 0 calc(0px - var(--hang-l));
  }
  /* An end button's box stands in the panel's corner, and the corner of its hover fill follows the
     panel's: the panel's radius less the distance between the two edges (the rim and the padding, less
     what the row hangs out; the bottom padding alone under the row). The two distances differ, and Skathi
     does not draw a corner with two radii (measured: `border-bottom-left-radius: 20px 6px` leaves the
     ordinary corner), so it is one, from the nearer edge, never less than the button's ordinary 8px. The
     controls are always the panel's bottom row, so only the bottom corners have it. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --edge-r-l: max(8px, max(calc(var(--panel-r) - 1px - var(--pad-b)), calc(var(--panel-r) - 1px - var(--pad-x) + var(--hang-l))));
    --edge-r-r: max(8px, max(calc(var(--panel-r) - 1px - var(--pad-b)), calc(var(--panel-r) - 1px - var(--pad-x) + var(--hang-r))));
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='center'] .osc .controls .cl-left > button:first-child),
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls .cl-center > button:first-child) {
    border-bottom-left-radius: var(--edge-r-l);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .cl-right > button.fs) {
    border-bottom-right-radius: var(--edge-r-r);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .cl-center) {
    gap: 6px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .cl-left) {
    gap: 6px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .cl-right) {
    gap: 10px;
  }
  :global(html[data-transport='left'] .osc .controls) {
    display: flex;
    align-items: center;
    /* Previous is first here, its ink 7px inside its box ((26 - 20) / 2 + 20 * 4.8 / 24). A panel's rule above outranks this. */
    margin-left: -7px;
  }
  /* One file: play is first, and the pause bars' ink is 8.6px inside its box (32 * 6.45 / 24). */
  :global(html[data-transport='left'] .osc .controls.lone),
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls.lone) {
    margin-left: -8px;
  }
  /* The transport first is one group with the volume after it and keeps its rhythm: its glyphs stand as
     far apart as the speaker from the slider (18.5px on the classic bar, 20.75 on a panel, ink to ink). So
     each box is its glyph and a little; the middle transport keeps its wider boxes. */
  :global(html[data-transport='left'] .osc .controls .cl-center) {
    gap: 2px;
  }
  :global(html[data-transport='left'] .osc .controls .cl-center button) {
    width: 26px;
  }
  :global(html[data-transport='left'] .osc .controls .cl-center button.play) {
    width: 32px;
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls .cl-center) {
    gap: 3px;
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls .cl-center button) {
    width: 28px;
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls .cl-center button.play) {
    width: 32px;
  }
  /* One file: play is first, and its two glyphs do not start at one place (the pause bars 6.45 units in,
     the triangle 7.8). The row is placed for the pause bars; the triangle is drawn 32 * 1.35 / 24 px
     further left, so that both start at the seekbar's end. */
  :global(html[data-transport='left'] .osc .controls.lone button.play svg.tri) {
    transform: translateX(-1.8px);
  }
  :global(html[data-transport='left'] .osc .controls .cl-center) {
    order: 1;
  }
  :global(html[data-transport='left'] .osc .controls .cl-left) {
    order: 2;
    margin-left: 14px;
  }
  :global(html[data-transport='left'] .osc .controls .cl-right) {
    order: 3;
    margin-left: auto;
  }
  /* A compact bar (appearance.ts, the density): the times on the seekbar's own line, at its two ends, and
     on a panel tighter padding, 23px lower in all. It goes with any bar and any place of the transport.
     Nothing stands over a panel's seekbar then, so `--bar-head` is the border and the padding alone. Not
     in the mini player, which has a layout of its own. */
  :global(html[data-glass][data-bar^='v1'][data-density='compact'] .player:not(.mini) .osc) {
    padding: 11px var(--pad-x) var(--pad-b);
    --pad-b: 6px;
    --bar-head: 12px; /* 1 + 11 */
  }
  :global(html[data-density='compact'] .player:not(.mini) .osc .seekrow) {
    flex-wrap: nowrap;
  }
  :global(html[data-density='compact'] .player:not(.mini) .osc .seekrow .seekwrap) {
    order: 2;
    flex: 1 1 0;
    margin: 0 14px;
  }
  :global(html[data-density='compact'] .player:not(.mini) .osc .seekrow .time:first-child) {
    order: 1;
    margin-right: 0;
  }
  :global(html[data-density='compact'] .player:not(.mini) .osc .seekrow .time:last-child) {
    order: 3;
  }
  :global(html[data-glass][data-bar^='v1'][data-density='compact'] .player:not(.mini) .osc .controls) {
    margin-top: 2px;
  }
  /* The floating bar (appearance.ts `width`; its box is written on the element by bar-place.svelte.ts): a
     panel of its own width, with smaller buttons. Compact is its default: 520 wide, 72 high. The row's two
     end glyphs end on the seekbar's ends, as across the window (`--hang-*`):
       the speaker,   3 units in: (32 - 20) / 2 + 20 * 3 / 24 = 8.5
       fullscreen,    3.1 units in: (32 - 20) / 2 + 20 * 3.1 / 24 = 8.6
       previous first, 4.8 units in: (26 - 20) / 2 + 20 * 4.8 / 24 = 7   (below)
       pause first,   6.45 units in: (30 - 28) / 2 + 28 * 6.45 / 24 = 8.5
     taken to a whole pixel. Not in the mini player, which has no row. */
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc) {
    --pad-x: 16px;
    --pad-b: 7px;
    --hang-l: 8px;
    --hang-r: 9px;
    --bar-head: 36px; /* 1 + 12 + 17 + 6 */
    padding: 12px var(--pad-x) var(--pad-b);
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'][data-transport='left'] .player:not(.mini) .osc) {
    --hang-l: 7px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'][data-density='compact'] .player:not(.mini) .osc) {
    --pad-b: 5px;
    --bar-head: 13px; /* 1 + 12 */
    padding: 12px var(--pad-x) var(--pad-b);
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls .cluster) {
    gap: 2px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls .cluster > button) {
    width: 32px;
    height: 32px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls .cluster > button svg) {
    width: 20px;
    height: 20px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls .cluster > button.play) {
    width: 38px;
    height: 32px;
  }
  /* Controls.svelte reads its width, so the fold counts it. */
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls .volumebar) {
    width: 64px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls .cluster > button.play svg) {
    width: 28px;
    height: 28px;
  }
  /* The leveling button keeps its own narrow box (Controls.svelte), the speed its width by its text. */
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls .cluster > button.leveling) {
    width: 28px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls button.speed) {
    height: 32px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'] .player:not(.mini) .osc .controls .volpop) {
    width: 32px;
  }
  /* The transport first keeps its glyph-sized boxes (above), at this bar's glyph. */
  :global(html[data-glass][data-bar^='v1'][data-width='floating'][data-transport='left'] .player:not(.mini) .osc .controls .cl-center > button) {
    width: 26px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'][data-transport='left'] .player:not(.mini) .osc .controls .cl-center > button.play) {
    width: 30px;
  }
  :global(html[data-glass][data-bar^='v1'][data-width='floating'][data-transport='left'] .player:not(.mini) .osc .controls .cl-left) {
    margin-left: 10px;
  }
  /* The bar's menus line up with its own right edge, not the window's line. A bar dragged high opens
     them under it (bar-place.svelte.ts `menusBelow`), into the room it has there. */
  :global(html[data-width='floating'] .player:not(.mini) .osc .menu) {
    right: 0;
  }
  :global(html[data-width='floating'] .player:not(.mini) .osc.below .menu) {
    top: calc(100% + 12px);
    bottom: auto;
    max-height: min(var(--menu-cap), calc(var(--bar-below, 98px) - 44px));
  }
  /* The speed's and the volume's popups too: the way between the button and the plate moves to the plate's top. */
  :global(html[data-width='floating'] .player:not(.mini) .osc.below .speedpop),
  :global(html[data-width='floating'] .player:not(.mini) .osc.below .volpop) {
    top: 100%;
    bottom: auto;
    padding-top: 6px;
    padding-bottom: 0;
  }
  /* FPUI_GLASS_CONTROLS=clean: no text or icon shadows in the glass bar (the glass gives the contrast),
     and a disabled control is the same color at half strength rather than a fixed gray, so it fits a
     bright and a dark picture alike. */
  :global(html[data-glass][data-glass-ctl^='clean'] .osc) {
    --ui-shadow: none;
    --ui-shadow-drop: none;
  }
  :global(html[data-glass][data-glass-ctl^='clean'] .osc .controls button:disabled) {
    color: #e8e8ec;
    opacity: 0.5;
  }
  :global(html[data-glass][data-glass-ctl^='clean'] .osc .volumebar:disabled) {
    opacity: 0.5;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls button) {
    width: 42px;
    height: 36px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls button svg) {
    width: 22px;
    height: 22px;
  }
  /* Play / pause is larger than its neighbors in a box of the row's height, so the bar is no taller. The
     rule above is more specific than Controls.svelte's own, hence this one. */
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.play) {
    width: 46px;
  }
  /* The speed keeps its own width (Controls.svelte, `--speed-em`), not the row's 42. */
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.speed) {
    width: calc(var(--speed-em, 3) * 1em + 8px);
  }
  /* The volume's popup is its button's width (Controls.svelte, `.volpop`). */
  :global(html[data-glass][data-bar^='v1'] .osc .controls .volpop) {
    width: 42px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.play svg) {
    width: 32px;
    height: 32px;
  }
  /* The rules above are not about the overflow panel's rows, which are inside the row. */
  :global(html[data-glass][data-bar^='v1'] .osc .controls .moremenu button) {
    width: 100%;
    height: auto;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .moremenu button svg) {
    width: 16px;
    height: 16px;
  }
  /* Nor about the speed's menu (SpeedMenu.svelte), on any bar. */
  :global(html[data-glass] .osc .controls .speedplate button) {
    width: auto;
    height: 28px;
  }
  :global(html[data-glass] .osc .controls .speedplate button svg) {
    width: 16px;
    height: 16px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .moremenu button.menu-edge) {
    width: 48px;
    height: 27px;
  }
  /* `clean40o`: a disabled control at 40 % with a 1px darker outline. */
  :global(html[data-glass][data-glass-ctl='clean40o'] .osc .controls button:disabled) {
    opacity: 0.4;
  }
  :global(html[data-glass][data-glass-ctl='clean40o'] .osc .controls button:disabled svg) {
    filter: drop-shadow(0 0 0.6px rgba(0, 0, 0, 0.7));
  }
  /* The bar's style (appearance.ts): `glass` is everything above; `matte` is the same panel as a dark
     plate over a blur of the picture (`data-glass='css'` gives it `backdrop-filter`); `minimal` is version
     1's bar, where `data-glass` is absent and no rule here applies. Over white the matte plate keeps the
     bar's white text at 9:1. */
  :global(html[data-bar-style='matte'] .osc),
  :global(html[data-bar-style='matte'] .osc[data-moving] > .oscplate) {
    background: rgba(20, 20, 26, 0.72);
  }
  /* A switch of look: the bar is away while its box, corners and material change
     (appearance.svelte.ts `apply`, which waits the same 140 ms). */
  :global(html[data-look-switch] .topbar .isle),
  :global(html[data-look-switch] .topbar .isle-disc),
  :global(html[data-look-switch] .osc) {
    opacity: 0 !important;
    transition: opacity 0.14s ease !important;
  }
  /* The volume's popup of a narrow bar, in the theme's material. It keeps the bar's own measures; what
     else floats over the picture takes the plate's tokens (app.css). */
  :global(html[data-theme='glass'] .volplate),
  :global(html[data-theme='glass'] .speedplate) {
    background: rgba(20, 20, 26, 0.72);
    backdrop-filter: blur(16px);
    border-color: rgba(255, 255, 255, 0.16);
  }

  :global(html[data-theme='matte'] .volplate),
  :global(html[data-theme='matte'] .speedplate) {
    background: rgba(24, 24, 30, 0.88);
    backdrop-filter: blur(24px);
    border-color: rgba(255, 255, 255, 0.1);
  }

  /* Windows text. sk.config.json keeps `"textRendering": "optimized"` (DirectWrite, grayscale here).
     Measured against Edge 158 on 126 text elements in en/ru/zh:
     - optimized alone: 0.97 of Edge's ink, light text on dark lightest (control panel 0.91, title 0.94);
     - with `font-dilation: luminance`: 1.03 (panel 0.99, title 1.03), the same pixel error and widths;
     - skathi-mode: 1.14 of the ink and 60 % more pixel error;
     - `font-smoothing: subpixel-antialiased`: ClearType fringes, none in Edge;
     - `line-metrics: snapped`: every line box a pixel taller.
     macOS draws this weight itself (CoreText), so the rule is Windows' only (start.ts). */
  :global(html[data-sk-windows]) {
    font-dilation: luminance;
  }

  /* `--ui-shadow-drop` (the logo over the video, +page.svelte) is two drop-shadows; Skathi keeps the first
     and drops the second, the 6px halo. One shadow, a little wider and darker, has 90 % of WebView2's
     darkness (62 % without this; measured on a white strip). */
  :global(.player) {
    --ui-shadow-drop: drop-shadow(0 1px 2.5px rgba(0, 0, 0, 0.75)) !important;
  }

  /* Skathi styles form controls by default (its `ua/forms.css`: a padding, a border, a radius, a fill, a
     text color, `font: 13px/1.35 system-ui`, a focus outline). This puts back the bare box that inherits
     its text, which every rule of this page is written for. `:where()` keeps it at no specificity, so
     every rule of the page wins over it; Skathi ranks its own sheet under any author rule whatever its
     state, so the hover, focus and disabled fills of the defaults go with it.
     `font` and not `font-family`: Skathi drops `font-family: inherit` (or `unset`, `initial`), so it does
     not undo the sheet's `system-ui`; app.css's `button, input { font-family: inherit }` does nothing
     here. One `:global()` to a selector: `css-orphans` splits a list at its commas. */
  :global(:where(button)),
  :global(:where(input)),
  :global(:where(select)),
  :global(:where(textarea)) {
    padding: 0;
    border: 0 none;
    border-radius: 0;
    background-color: transparent;
    color: inherit;
    font: inherit;
    outline: none;
  }

  /* The mini player is the system's picture in picture: no panel and no row of buttons (Osc.svelte `.pip`;
     play, the way back and close are in the picture, MiniButton.svelte), the seekbar along the bottom 12px
     from the window's sides and bottom alike. No knob: the track grows upwards from 4 to 8px under the
     pointer and while pressed. Restated over every bar's rules, panels included. */
  :global(html .player.mini .osc.pip),
  :global(html[data-glass] .player.mini .osc.pip),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip) {
    left: 0;
    right: 0;
    bottom: 0;
    padding: 0 12px 12px;
    border: none;
    border-radius: 0;
    background: transparent;
    backdrop-filter: none;
    --shading: none;
    /* What stands over the seekbar, for the hover preview's place: the time row and its margin. */
    --bar-head: 18px;
  }
  :global(html .player.mini .osc.pip .oscscrim),
  :global(html[data-glass] .player.mini .osc.pip .oscscrim) {
    display: block;
    /* 20px over the bar: 40 shades more of a small picture than the line of times needs. */
    top: -20px;
  }
  :global(html .player.mini .osc.pip .seekrow .seekwrap),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .seekwrap) {
    flex-basis: 100%;
    margin: 3px 0 0;
    padding: 8px 0 0;
    align-items: flex-end;
    --track-h: 4px;
  }
  :global(html .player.mini .osc.pip .seekrow .seekwrap:hover),
  :global(html .player.mini .osc.pip .seekrow .seekwrap.held),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .seekwrap:hover),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .seekwrap.held) {
    --track-h: 8px;
  }
  :global(html .player.mini .osc.pip .seektrack),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seektrack) {
    height: var(--track-h);
    border-radius: 999px;
    transition: height 0.15s ease;
  }
  :global(html .player.mini .osc.pip .seekknob) {
    display: none;
  }
  /* The played part is the track's height in every state, and its end, with no knob over it, is rounded as
     the track's are. The pieces' outer ends are the track's own, a pill. */
  :global(html .player.mini .osc.pip .seekfill),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekfill) {
    top: 0;
    bottom: 0;
    height: auto;
    border-radius: calc(var(--track-h) / 2);
  }
  :global(html .player.mini .osc.pip .seekpiece:not(.first) .seekfill),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekpiece:not(.first) .seekfill) {
    border-top-left-radius: var(--seek-gap-r, 1px);
    border-bottom-left-radius: var(--seek-gap-r, 1px);
  }
  :global(html .player.mini .osc.pip .seekpiece.first),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekpiece.first) {
    border-top-left-radius: calc(var(--track-h) / 2);
    border-bottom-left-radius: calc(var(--track-h) / 2);
  }
  :global(html .player.mini .osc.pip .seekpiece.last),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekpiece.last) {
    border-top-right-radius: calc(var(--track-h) / 2);
    border-bottom-right-radius: calc(var(--track-h) / 2);
  }
  /* The hover preview, compact (SeekBar.svelte, `data-place='mini'`): the frame 4px over the grown track
     (the preview's box is the seekbar's, so `100%` lands on the track's top), and under it one line on the
     small plate. Over the play button in the picture's middle while the pointer is on the bar
     (MiniButton.svelte's z-index is 20). */
  :global(html .player.mini .osc.pip:hover) {
    z-index: 21;
  }
  :global(html .player.mini .osc.pip .hovertip[data-place='mini']),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .hovertip[data-place='mini']) {
    bottom: 100%;
    gap: 3px;
  }
  :global(html .player.mini .osc.pip .hovertip[data-place='mini'] .tiptext) {
    flex-direction: row;
    gap: 5px;
    padding: 1px 6px 2px;
    border-radius: 6px;
    font-size: 11.5px;
    line-height: 15px;
  }
  :global(html .player.mini .osc.pip .hovertip[data-place='mini'] .tiptext > span:first-child) {
    flex: none;
  }
  :global(html .player.mini .osc.pip .hovertip[data-place='mini'] .hover-chapter) {
    min-width: 0;
    font-size: 11.5px;
    line-height: 15px;
  }
  :global(html .player.mini .osc.pip .seekrow .time),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .time) {
    margin-left: 0;
    font-size: 11.5px;
    line-height: 15px;
    color: #fff;
  }
  :global(html .player.mini .osc.pip .seekrow .time:first-child),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .time:first-child) {
    margin-right: auto;
  }
  :global(html .player.mini .osc.pip .seekrow .time:last-child),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .time:last-child) {
    margin-right: 0;
  }

  /* Over an HDR picture in an HDR window what stands over the picture is brighter than SDR white
     (hdr-text.svelte.ts). Icons follow through `currentColor`; an icon with a color of its own is clipped
     at white by Skathi. In an 8-bit window the tones are white. */
  @media (dynamic-range: high) {
    :global(html[data-hdr-text] .topbar .title),
    :global(html[data-hdr-text] .brand .appname),
    :global(html[data-hdr-text] .osc .seekrow .time),
    :global(html[data-hdr-text] .osc .seekrow .bartitle),
    :global(html[data-hdr-text] .osc .controls button:not(.active):not(.cast-on):not(.sel)) {
      color: var(--hdr-text) !important;
    }
    :global(html[data-hdr-text][data-glass][data-bar^='v1'] .osc .seekrow .time),
    :global(html[data-hdr-text][data-glass][data-bar^='v1'] .osc .controls button.speed),
    :global(html[data-hdr-text] .player.mini .osc.pip .seekrow .time),
    :global(html[data-hdr-text] .hovertip .tiptext),
    :global(html[data-hdr-text] .winbtn),
    :global(html[data-hdr-text] .mini-play),
    :global(html[data-hdr-text] .mini-corner),
    :global(html[data-hdr-text] .osd .osd-text),
    :global(html[data-hdr-text] .speedpill-plate),
    :global(html[data-hdr-text] .precise-hint > span.on) {
      color: var(--hdr-white) !important;
    }
    :global(html[data-hdr-text] .hovertip .hover-chapter),
    :global(html[data-hdr-text] .osd .osd-sub),
    :global(html[data-hdr-text] .precise-hint > span:not(.on)) {
      color: var(--hdr-dim) !important;
    }
    /* White boxes beside the brighter times read gray. */
    :global(html[data-hdr-text] .seekfill),
    :global(html[data-hdr-text] .seekpiece.played),
    :global(html[data-hdr-text] .seekknob) {
      background: var(--hdr-white) !important;
    }
    /* A torrent's buffered stretch is SDR white and would read as a dimmer patch of the brighter played
       part. Played is all there, so it is not drawn. */
    :global(html[data-hdr-text] .seekpiece.played .seekbuffered) {
      display: none !important;
    }
    /* The caption buttons' glyphs: a stroke-only path's default fill gives the icon a color of its own,
       which Skathi clips at white; without it the icon is a `currentColor` mask and takes the tone. */
    :global(html[data-hdr-text] .winbtn svg path[stroke]) {
      fill: none !important;
    }
  }

  /* Windows, while the window is in half float for the brighter text (`data-hdr-window`,
     hdr-text.svelte.ts): each shade takes the alpha that lets through what it does in the 8-bit window
     (`halfFloatAlpha`); the shades and plates over the picture have theirs in their components. The mini
     player's bar stays transparent, by its own more specific rule. */
  :global(html[data-hdr-window] .settings-backdrop) {
    background: rgba(0, 0, 0, 0.697);
  }
  :global(html[data-hdr-window]:not([data-theme='matte']):not([data-theme='minimal'])) {
    --plate: rgba(20, 20, 26, 0.967);
    --sheet: rgba(19, 19, 25, 0.967);
  }
  :global(html[data-hdr-window][data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .tipplate),
  :global(html[data-hdr-window][data-theme='glass'] .volplate),
  :global(html[data-hdr-window][data-theme='glass'] .speedplate),
  :global(html[data-hdr-window][data-bar-style='matte'] .topbar:not(.bare) .isle),
  :global(html[data-hdr-window][data-bar-style='matte'] .topbar:not(.bare) .winbtns.round .isle-disc),
  :global(html[data-hdr-window][data-bar-style='matte'] .osc),
  :global(html[data-hdr-window][data-bar-style='matte'] .osc[data-moving] > .oscplate) {
    background: rgba(20, 20, 26, 0.874);
  }
  :global(html[data-hdr-window][data-theme='matte'] .volplate),
  :global(html[data-hdr-window][data-theme='matte'] .speedplate) {
    background: rgba(24, 24, 30, 0.958);
  }
</style>
