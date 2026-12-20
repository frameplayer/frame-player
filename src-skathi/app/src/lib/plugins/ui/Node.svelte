<script lang="ts">
  /// One tag of the schema as the player draws it. The simple ones are here; a tag with a state or a
  /// geometry of its own is a component beside this one.
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import Cards from './Cards.svelte';
  import Choose from './Choose.svelte';
  import Code from './Code.svelte';
  import Copy from './Copy.svelte';
  import Facts from './Facts.svelte';
  import Field from './Field.svelte';
  import { Glyph, iconOf } from './glyph';
  import Self from './Node.svelte';
  import Picture from './Picture.svelte';
  import { loading } from './ahead-pictures';
  import { paragraphs } from './paragraphs';
  import Poster from './Poster.svelte';
  import type { TagProps } from './schema';
  import { roundRow } from './round';
  import Shelf from './Shelf.svelte';
  import type { Surface } from './surface.svelte';
  import TitleActions from './TitleActions.svelte';
  import { textOf, type UiNode } from './tree.svelte';

  /// `round`: told by a title's page to what stands in it, and by a row to its buttons (`roundRow`): draw them round.
  let { node, surface, round = false }: { node: UiNode; surface: Surface; round?: boolean } = $props();

  const RATIO = { poster: '2 / 3', wide: '16 / 9', square: '1 / 1' } as const;
  const IMAGE_WIDTH = { s: 120, m: 240, l: 400, full: '100%' } as const;
  const GAPS = { none: 0, s: 8, m: 16, l: 28 } as const;
  const ACROSS = { stretch: 'stretch', start: 'flex-start', center: 'center', end: 'flex-end' } as const;
  const ALONG = { start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between' } as const;
  const TONE = { normal: '--fg', muted: '--fg2', faint: '--fg3', ok: '--ok', warn: '--warn', error: '--error' } as const;
  const TEXT = { s: '12.5px/17px', m: '14px/20px', l: '16px/23px' } as const;
  const HEAD = { 1: '22px/28px', 2: '16px/22px', 3: '14px/20px' } as const;

  /// `size/line` as two declarations: the shorthand would set the family as well.
  const letters = (of: string) => `font-size: ${of.split('/')[0]}; line-height: ${of.split('/')[1]}`;
  const flex = (gap: keyof typeof GAPS, across: keyof typeof ACROSS) => `gap: ${GAPS[gap]}px; align-items: ${ACROSS[across]}`;

  const BUTTON = { normal: 'btn-fill', primary: 'primary', quiet: 'btn-quiet', danger: 'btn-danger' } as const;

  /// A title's description longer than a few lines is cut to `DETAIL_LINES` with a way to read the rest: the
  /// buttons under it stay in sight, and no plugin has to cut it and draw that button itself. Decided by length,
  /// not by measuring the box, which a resize may not read.
  const DETAIL_LINES = 5;
  const DETAIL_LETTERS = 420;
  const longText = (text: string | undefined) => !!text && (text.length > DETAIL_LETTERS || text.split('\n').length > DETAIL_LINES);
  let whole = $state(false);

  /// A title's page with a `backdrop`: the picture's height, how far the poster reaches up into it, and the
  /// sheet's padding it is drawn across (`.settings-body`: 4px over, 20px each side).
  const HERO = { height: 300, overlap: 120, under: 16, top: 4, side: 20 } as const;
  /// A backdrop that failed to load leaves the shade alone, over the sheet.
  let backdropFailed = $state<string | null>(null);

  /// The least of a button its watched part takes, in per cent: about the round end of a resume button. A share and
  /// not `max(18px, …)`, whose per cent Skathi does not count in a background's size (0.13): it filled the button whole.
  const LEAST_WATCHED = 10;

  function press() {
    surface.fire(node, 'press');
    if (node.props.submit === true) surface.submit(node);
  }
</script>

<!-- A row within a row is told what the page said, not what the row around it made of its own controls. -->
{#snippet children(buttons = false, rows = buttons)}{#each node.kids as kid (kid.id)}<Self node={kid} {surface} round={kid.tag === 'fp-row' ? rows : buttons} />{/each}{/snippet}

{#snippet ring(size: number)}
  <span class="spinner-ring pring" style="width: {size}px; height: {size}px" {@attach spin}></span>
{/snippet}

<!-- Where the sheet has no head of the player's to hold it (a plugin's settings): the section's head has the button itself. -->
{#snippet wayBack(words: string | undefined)}
  {#if words && !surface.headed}
    <button class="btn-quiet pback" onclick={() => surface.fire(node, 'back')}>
      <Glyph name="back" size={16} /><span class="pbutton-text">{words}</span>
    </button>
  {/if}
{/snippet}

<!-- The name of a title and, at its line's end, what else can be done with it. -->
{#snippet titleLine(p: TagProps<'fp-detail'>, over: boolean)}
  <div class="pdetail-line" class:over>
    <h2 class="phead" class:pdetail-name={over} style={over ? undefined : letters(HEAD[1])}>{p.title ?? ''}</h2>
    {#if p.actions?.length}<TitleActions actions={p.actions} {over} onpress={(id) => surface.fire(node, 'action', { id })} />{/if}
  </div>
{/snippet}

{#if node.tag === 'fp-stack'}
  {@const p = node.props as TagProps<'fp-stack'>}
  <div class="pstack" class:narrow={p.narrow} class:grow={p.grow} style={flex(p.gap ?? 'm', p.align ?? 'stretch')}>{@render children()}</div>
{:else if node.tag === 'fp-row'}
  {@const p = node.props as TagProps<'fp-row'>}
  <div class="prow" style="{flex(p.gap ?? 'm', p.align ?? 'center')}; justify-content: {ALONG[p.justify ?? 'start']}">{@render children(roundRow(node.kids, round), round)}</div>
{:else if node.tag === 'fp-text'}
  {@const p = node.props as TagProps<'fp-text'>}
  <p
    class="ptext"
    class:strong={p.strong}
    class:grow={p.grow}
    class:cut={p.lines !== undefined}
    style="color: var({TONE[p.tone ?? 'normal']}); {letters(TEXT[p.size ?? 'm'])}{p.lines === undefined ? '' : `; -webkit-line-clamp: ${p.lines}`}"
  >{textOf(node)}</p>
{:else if node.tag === 'fp-heading'}
  {@const p = node.props as TagProps<'fp-heading'>}
  {@const level = (p.level ?? 2) as 1 | 2 | 3}
  <svelte:element this={`h${level + 1}`} class="phead" class:grow={p.grow} style={letters(HEAD[level])}>{textOf(node)}</svelte:element>
{:else if node.tag === 'fp-button'}
  {@const p = node.props as TagProps<'fp-button'>}
  {@const words = textOf(node)}
  {@const icon = iconOf(p.icon)}
  <button
    class={words ? BUTTON[p.kind ?? 'normal'] : 'iconbtn'}
    class:pbutton={words !== ''}
    class:plarge={words === '' && p.size === 'l'}
    class:pfilled={words === '' && p.size === 'l' && p.kind === 'primary'}
    class:round={round && words !== ''}
    class:leads={words !== '' && (p.busy || icon !== null || !!p.glyph)}
    class:pwatched={words !== '' && !!p.progress}
    style={words && p.progress ? `--watched: ${Math.max(LEAST_WATCHED, 100 * p.progress)}%` : undefined}
    disabled={p.disabled || p.busy}
    aria-busy={p.busy}
    aria-label={p.label || undefined}
    data-tip={p.tip || (words ? undefined : p.label)}
    onclick={press}
  >
    {#if p.busy}{@render ring(words ? 12 : p.size === 'l' ? 20 : 16)}{:else if icon || p.glyph}<Glyph name={icon ?? 'grid'} size={words === '' && p.size === 'l' ? 22 : 16} path={p.glyph} />{/if}
    {#if words}<span class="pbutton-text">{words}</span>{/if}
  </button>
{:else if node.tag === 'fp-input'}
  <Field {node} {surface} />
{:else if node.tag === 'fp-select'}
  <Choose {node} {surface} />
{:else if node.tag === 'fp-tabs'}
  <div class="pstack">
    <Choose {node} {surface} />
    {@render children()}
  </div>
{:else if node.tag === 'fp-switch'}
  {@const p = node.props as TagProps<'fp-switch'>}
  {@const on = node.owned?.value === true}
  <div class="pswitch">
    <div class="pswitch-words">
      <div class="pswitch-label">{p.label ?? ''}</div>
      {#if p.hint}<div class="pswitch-hint">{p.hint}</div>{/if}
    </div>
    <button
      class="switch"
      class:on
      role="switch"
      aria-checked={on}
      aria-label={p.label}
      disabled={p.disabled}
      onclick={() => node.owned?.edit(!on)}
    ><span class="switch-knob"></span></button>
  </div>
{:else if node.tag === 'fp-image'}
  {@const p = node.props as TagProps<'fp-image'>}
  <Picture src={surface.pictureAt(p.src)} alt={p.alt} width={IMAGE_WIDTH[p.size ?? 'm']} ratio={RATIO[p.shape ?? 'wide']} />
{:else if node.tag === 'fp-progress'}
  {@const p = node.props as TagProps<'fp-progress'>}
  <div class="pprogress">
    {#if p.label}<div class="pprogress-label">{p.label}</div>{/if}
    <div class="pbar" role="progressbar" aria-label={p.label} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round((p.value ?? 0) * 100)}>
      <span style="width: {(p.value ?? 0) * 100}%"></span>
    </div>
  </div>
{:else if node.tag === 'fp-spinner'}
  {@const p = node.props as TagProps<'fp-spinner'>}
  <div class="pspinner" role="status">{@render ring(18)}{#if p.label}<span>{p.label}</span>{/if}</div>
{:else if node.tag === 'fp-divider'}
  <div class="pdivider" role="separator"></div>
{:else if node.tag === 'fp-code'}
  <Code {node} />
{:else if node.tag === 'fp-copy'}
  <Copy {node} />
{:else if node.tag === 'fp-shelf'}
  <Shelf {node} {surface} />
{:else if node.tag === 'fp-grid' || node.tag === 'fp-list'}
  <Cards {node} {surface} />
{:else if node.tag === 'fp-detail' && node.props.backdrop}
  {@const p = node.props as TagProps<'fp-detail'>}
  {@const backdrop = surface.pictureAt(p.backdrop)}
  {@const posterW = p.shape === 'wide' ? 228 : 150}
  <!-- The picture from edge to edge of the sheet, the name and the facts on its lower edge, the poster reaching
       up into it; under it the description and what the page holds, beside the poster. -->
  <article class="pdetail hero" style="--hero-h: {HERO.height}px; --hero-top: {HERO.top}px; --hero-side: {HERO.side}px">
    {@render wayBack(p.back)}
    <div class="pdetail-hero">
      <div class="pdetail-art">
        {#if backdrop && backdropFailed !== backdrop}
          <img
            class="pdetail-backdrop"
            src={backdrop}
            alt=""
            draggable="false"
            decoding="async"
            referrerpolicy="no-referrer"
            onerror={() => (backdropFailed = backdrop)}
            {@attach loading(backdrop)}
          />
        {/if}
        <span class="pdetail-shade"></span>
      </div>
      <div class="pdetail-over" style="padding-left: {HERO.side + (p.image ? posterW + 20 : 0)}px">
        {@render titleLine(p, true)}
        {#if p.subtitle}<div class="pdetail-sub">{p.subtitle}</div>{/if}
        {#if p.facts?.length}<div class="pdetail-facts"><Facts facts={p.facts} /></div>{/if}
      </div>
    </div>
    <div class="pdetail-head" style="margin-top: {HERO.under}px">
      {#if p.image}
        <span class="pdetail-poster" style="margin-top: -{HERO.overlap + HERO.under}px">
          <Poster src={surface.pictureAt(p.image)} width={posterW} ratio={RATIO[p.shape ?? 'poster']} progress={p.progress} watched={p.watched} />
        </span>
      {/if}
      <div class="pdetail-words pdetail-gap">
        {#if p.text}
          {@const text = paragraphs(p.text)}
          {@const cut = longText(text) && !whole}
          <div class="pdetail-text">
            <p class="ptext pdescribed" class:cut style={cut ? `-webkit-line-clamp: ${DETAIL_LINES}` : undefined}>{text}</p>
            {#if longText(text)}
              <button class="btn-quiet pmore" aria-expanded={whole} onclick={() => (whole = !whole)}>
                {t(whole ? 'plugin.text_less' : 'plugin.text_more')}
              </button>
            {/if}
          </div>
        {/if}
        {@render children(true)}
      </div>
    </div>
  </article>
{:else if node.tag === 'fp-detail'}
  {@const p = node.props as TagProps<'fp-detail'>}
  <article class="pdetail">
    {@render wayBack(p.back)}
    <div class="pdetail-head">
      {#if p.image}
        <Poster src={surface.pictureAt(p.image)} width={p.shape === 'wide' ? 228 : 150} ratio={RATIO[p.shape ?? 'poster']} progress={p.progress} watched={p.watched} />
      {/if}
      <div class="pdetail-words">
        {@render titleLine(p, false)}
        {#if p.subtitle}<div class="pdetail-sub">{p.subtitle}</div>{/if}
        {#if p.facts?.length}<div class="pdetail-sub"><Facts facts={p.facts} /></div>{/if}
        {#if p.text}
          {@const text = paragraphs(p.text)}
          {@const cut = longText(text) && !whole}
          <p class="ptext pdescribed" class:cut style={cut ? `-webkit-line-clamp: ${DETAIL_LINES}` : undefined}>{text}</p>
          {#if longText(text)}
            <button class="btn-quiet pmore" aria-expanded={whole} onclick={() => (whole = !whole)}>
              {t(whole ? 'plugin.text_less' : 'plugin.text_more')}
            </button>
          {/if}
        {/if}
      </div>
    </div>
    {@render children(true)}
  </article>
{:else if node.tag === 'fp-form'}
  {@const p = node.props as TagProps<'fp-form'>}
  <div class="pstack" role="form" aria-label={p.label} aria-busy={p.busy}>
    {@render children()}
    {#if p.error}<div class="link-error pform-error" role="alert">{p.error}</div>{/if}
  </div>
{:else if node.tag === 'fp-message'}
  {@const p = node.props as TagProps<'fp-message'>}
  {@const icon = iconOf(p.icon) ?? (p.kind === 'warn' || p.kind === 'error' ? 'warn' : null)}
  <div class="pmessage" role={p.kind === 'error' ? 'alert' : 'status'}>
    {#if icon}<span class="pmessage-icon kind-{p.kind ?? 'info'}"><Glyph name={icon} size={26} /></span>{/if}
    <div class="phead" style={letters(HEAD[2])}>{p.title ?? ''}</div>
    {#if p.text}<p class="ptext">{paragraphs(p.text)}</p>{/if}
    {#if node.kids.length}<div class="prow pmessage-acts">{@render children()}</div>{/if}
  </div>
{/if}

<style>
  /* An icon alone, large: as tall as the buttons with words in its row, and nothing under it but its colour on hover. */
  .iconbtn.plarge {
    width: 36px;
    height: 36px;
  }

  .iconbtn.plarge:hover:not(:disabled) {
    background: transparent;
  }

  .iconbtn.plarge:active:not(:disabled) {
    background: var(--press);
  }

  /* Beside a resume button, starting over: round, in the colour of what is left of that one, its icon as its words. */
  .iconbtn.plarge.pfilled {
    border-radius: 50%;
    background: var(--accent-dim);
    color: var(--on-accent);
  }

  .iconbtn.plarge.pfilled:hover:not(:disabled) {
    background: var(--accent-dim);
    box-shadow: inset 0 0 0 40px var(--hover);
  }

  .iconbtn.plarge.pfilled:active:not(:disabled) {
    background: var(--accent-dim);
    box-shadow: inset 0 0 0 40px var(--press);
  }

  .pstack,
  .prow {
    display: flex;
    min-width: 0;
  }

  .pstack {
    flex-direction: column;
    gap: 16px;
  }

  .pstack.narrow {
    width: 100%;
    max-width: 440px;
  }

  .prow {
    flex-wrap: wrap;
  }

  /* What takes the rest of a row: a button beside a long line rather than under it, until less than a
     short line is left. Only a row's child grows; elsewhere it is what it was. */
  :global(.prow) > .grow {
    flex: 1 1 240px;
    max-width: none;
  }

  /* The toggle (22 high) stands level with the label's first line: 20 and 1 over and under it, so without a
     hint the two are one line of 22, and with one, or a label that wraps, the rest goes on below. Not the
     settings' `.row-toggle`, whose label is shorter than its toggle and has room for a hint under it. */
  .pswitch {
    display: flex;
    align-items: flex-start;
    gap: 16px;
  }

  .pswitch-words {
    flex: 1;
    min-width: 0;
  }

  .pswitch-label {
    padding: 1px 0;
    color: var(--fg);
    font-size: 14px;
    line-height: 20px;
  }

  .pswitch-hint {
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 1.4;
  }

  .pswitch .switch {
    margin-top: 0;
  }

  .ptext {
    min-width: 0;
    max-width: 70ch;
    margin: 0;
    color: var(--fg2);
    font-size: 14px;
    line-height: 20px;
    overflow-wrap: anywhere;
    white-space: pre-line;
  }

  /* The ellipsis is what makes the clamp count lines over the whole text: without it Skathi counts the wraps alone,
     so the first paragraph used them all up and each one after it was drawn as one line, cut at the edge. */
  .ptext.cut {
    display: -webkit-box;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ptext.strong {
    font-weight: 500;
  }

  .phead {
    min-width: 0;
    margin: 0;
    overflow-wrap: anywhere;
    color: var(--fg);
    font-weight: 500;
  }

  .pbutton,
  .pback {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    gap: 8px;
    max-width: 100%;
    /* With the padding no more than the 36 (30 when quiet) that a compact select beside it has. */
    line-height: 20px;
  }

  .pbutton-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* An icon before the words: its box has 2 to 3px of its own around the drawing, which the padding and the gap
     do not add to. The drawing stands about 3px nearer the edge than the words do at the other end, as a mark
     reads as beginning further in than a letter does, and about 8 from the words with the box's side and the first letter's counted. */
  .pbutton.leads {
    gap: 5px;
    padding-left: 11px;
  }

  /* The ring fills its box: the side a drawing has in its own. */
  .pbutton.leads > .pring {
    margin: 0 2px;
  }

  .pbutton.leads:global(.btn-quiet),
  .pbutton.leads:global(.btn-danger) {
    padding-left: 8px;
  }

  /* Half its height: the buttons of a title's page, and beside a compact select (`roundRow`). Every kind as tall as the select. */
  .pbutton.round {
    min-height: 36px;
    border-radius: 18px;
  }

  /* The arrow's own line on the content's left edge: it is drawn 5px into its 16px box. */
  .pback {
    align-self: flex-start;
    margin-left: -5px;
    padding-left: 0;
  }

  .hero > .pback {
    margin-bottom: 16px;
  }

  .pring {
    flex: none;
    display: block;
    border: 2px solid var(--line-hi);
    border-top-color: currentColor;
    border-radius: 50%;
  }

  .pspinner {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--fg2);
    font-size: 14px;
    line-height: 20px;
  }

  .pprogress {
    width: 100%;
  }

  .pprogress-label {
    margin-bottom: 6px;
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
  }

  .pbar {
    height: 4px;
    overflow: hidden;
    border-radius: 2px;
    background: var(--fill);
  }

  .pbar span {
    display: block;
    height: 100%;
    background: var(--accent-rest);
  }

  .pdivider {
    align-self: stretch;
    flex: none;
    min-width: 1px;
    height: 1px;
    background: var(--line);
  }

  /* Alone on a line of a row, or it would be a dot in it. */
  :global(.prow) > .pdivider {
    flex-basis: 100%;
  }

  .pdetail {
    display: flex;
    flex-direction: column;
    gap: 20px;
    min-width: 0;
  }

  .pdetail-head {
    display: flex;
    gap: 20px;
  }

  .pdetail-words {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  /* The name takes the line and the actions stand at its end; with less than a short name's room left for it
     they go under it. */
  .pdetail-line {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 8px 16px;
    min-width: 0;
  }

  .pdetail-line > .phead {
    flex: 1 1 240px;
  }

  /* 34px buttons on the middle of a first line 28 high, and 40 over a backdrop. */
  .pdetail-line > :global(.tacts) {
    margin: -3px 0 0;
  }

  .pdetail-line.over > :global(.tacts) {
    margin: 3px 0;
  }

  /* The title's own description, not the text of a row under it, which is centred on its buttons. */
  .ptext.pdescribed {
    margin-top: 6px;
  }

  .pmore {
    align-self: flex-start;
    margin-left: -12px;
  }

  .pdetail-sub {
    color: var(--fg3);
    font-size: 13px;
    line-height: 18px;
  }

  /* A page with a backdrop. The picture is drawn across the sheet's padding, to its edges. */
  .pdetail.hero {
    gap: 0;
  }

  .pdetail-hero {
    position: relative;
    height: var(--hero-h);
    margin: calc(-1 * var(--hero-top)) calc(-1 * var(--hero-side)) 0;
    overflow: hidden;
  }

  /* The picture goes into the sheet at its bottom, so that it has no edge. By a mask on the box: the sheet's own
     colour laid over it was an edge, since the sheet is see-through, and Skathi masks no `<img>`. */
  .pdetail-art {
    position: absolute;
    inset: 0;
    -webkit-mask-image: linear-gradient(to bottom, #000 58%, transparent 100%);
    mask-image: linear-gradient(to bottom, #000 58%, transparent 100%);
  }

  .pdetail-backdrop {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center 30%;
  }

  /* Dark enough under the name. */
  .pdetail-shade {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, rgba(0, 0, 0, 0.25) 0%, rgba(0, 0, 0, 0) 28%, rgba(0, 0, 0, 0.45) 58%, rgba(0, 0, 0, 0.6) 100%);
  }

  .pdetail-over {
    position: absolute;
    right: var(--hero-side);
    bottom: 16px;
    left: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  /* The picture's height is fixed: a name or a second name past its room is cut, not drawn over the top. */
  .pdetail-name {
    display: -webkit-box;
    max-height: 120px;
    overflow: hidden;
    -webkit-line-clamp: 3;
    color: #fff;
    font-size: 34px;
    font-weight: 700;
    line-height: 40px;
    letter-spacing: var(--tight1);
    text-shadow: 0 2px 16px rgba(0, 0, 0, 0.35);
  }

  .pdetail-over .pdetail-sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pdetail-facts {
    color: rgba(255, 255, 255, 0.82);
    font-size: 14px;
    line-height: 20px;
  }

  /* Over the picture's lower edge: lifted off it by a short shadow (a long one is drawn as a dark block under it). */
  .pdetail-poster {
    position: relative;
    flex: none;
    /* Its own height, not that of the words beside it, or its shadow is drawn around an empty column. */
    align-self: flex-start;
    border-radius: var(--r1);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  }

  .pdetail-gap {
    gap: 16px;
  }

  .pdetail-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }

  /* A button that goes on with something fills with how much of it was watched: the whole in a dimmer tone,
     the watched part over it, cut by the button's own shape. A background and not an element, which would have
     to stand under the words. A little still shows (`LEAST_WATCHED`). Three classes and more,
     to outweigh each kind's own rest, hover and press. */
  .pbutton.pwatched.pwatched.pwatched {
    --dim: var(--watched-rest);
    --seen: var(--watched-seen);
    background-color: var(--dim);
    background-image: linear-gradient(var(--seen), var(--seen));
    background-position: left center;
    background-repeat: no-repeat;
    background-size: var(--watched) 100%;
  }

  /* Their words are the fainter ones. */
  .pbutton.pwatched.pwatched.pwatched:global(.btn-quiet),
  .pbutton.pwatched.pwatched.pwatched:global(.btn-danger) {
    --dim: var(--watched-rest-quiet);
    --seen: var(--watched-seen-quiet);
  }

  /* Off or busy, it is the plain pair: its words are the faint ones then, unreadable on an accent. */
  .pbutton.pwatched.pwatched.pwatched:global(.primary):not(:disabled) {
    --dim: var(--accent-dim);
    --seen: var(--accent-seen);
  }

  /* The veil every control takes under the pointer (10 %, 16 % pressed), over both parts, as a shadow that
     fills the button: a background image from a custom property that `:hover` sets is drawn at rest too
     (KNOWN-ISSUES 67). */
  .pbutton.pwatched:hover:not(:disabled) {
    box-shadow: inset 0 0 0 40px var(--hover);
  }

  .pbutton.pwatched:active:not(:disabled) {
    box-shadow: inset 0 0 0 40px var(--press);
  }

  .pform-error {
    margin: 0;
    font-size: 13px;
  }

  .pmessage {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 40px 16px;
    text-align: center;
  }

  .pmessage .ptext {
    max-width: 440px;
  }

  .pmessage-icon {
    color: var(--fg3);
  }

  .pmessage-icon.kind-warn {
    color: var(--warn);
  }

  .pmessage-icon.kind-error {
    color: var(--error);
  }

  .pmessage-acts {
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin-top: 10px;
  }
</style>
