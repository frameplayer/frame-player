<script lang="ts">
  /// The linked choices of the look (appearance.ts) and what goes with them, in three forms:
  /// - `settings`: the Appearance tab, each a settings row under one picture of them all (`LookPicture`);
  /// - `short`: onboarding's step, the four that change the most: the theme, the bar's width, its
  ///   density, the accent. The player behind the panel is the picture, and the theme has cards;
  /// - `live`: all of them in the same panel over the player (the look's live editor, look-live.svelte.ts).
  ///
  /// A choice that nobody picked follows (`appearance.ts`) and says so with an "auto" mark; one that was
  /// picked carries a way back. Every value can be pressed: what stands in its way steps aside, and the
  /// row says what it will come back to (the owner, 2026-12-21; such a value was disabled until then).
  import Glyph from '$lib/components/start/Glyph.svelte';
  import {
    BAR_STYLES,
    DENSITIES,
    PREVIEW_PLACES,
    THEMES,
    TITLES,
    TRANSPORTS,
    WIDTHS,
    offered,
    type Appearance,
    type AppearanceKey,
  } from '$lib/appearance';
  import { appearance, appearanceFollows, resetAppearance, setAppearance, undoMoved } from '$lib/appearance.svelte';
  import { accent } from '$lib/accent.svelte';
  import { BAR_ICON_STYLES } from '$lib/bar-icons';
  import { barIcons, setBarIcons } from '$lib/bar-icons.svelte';
  import AccentPicker from '$lib/components/AccentPicker.svelte';
  import Rounding from '$lib/components/Rounding.svelte';
  import LookPicture from '$lib/components/settings/LookPicture.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { DEMO_FRAME } from '$lib/demo-frame';
  import { glassRim, setGlassRimTint } from '$lib/glass-rim.svelte';
  import { joinList, t } from '$lib/i18n.svelte';
  import { IS_MAC } from '$lib/platform';
  import { PREVIEW_TEXTS, SEEKBAR_THICKNESS, seekbarLook, setPreviewText, setSeekbarThickness, timeReadout, toggleRemaining } from '$lib/seekbar.svelte';
  import { TITLE_ALIGNS, setTitleAlign, titleAlign } from '$lib/title-align.svelte';
  import { WINDOW_BUTTONS } from '$lib/window-look';
  import { setWindowButtons, windowLook } from '$lib/window-look.svelte';

  interface Props {
    form?: 'settings' | 'short' | 'live';
    /// A choice was touched (picked or reset): the host may show what it is about.
    onTouch?: (key: AppearanceKey) => void;
  }

  let { form = 'settings', onTouch }: Props = $props();

  const look = $derived(appearance.look);
  const isles = $derived(look.bar !== 'minimal');

  function choose<K extends AppearanceKey>(key: K, value: Appearance[K]) {
    setAppearance(key, value);
    onTouch?.(key);
  }

  function reset(key: AppearanceKey) {
    resetAppearance(key);
    onTouch?.(key);
  }

  const LABEL = {
    theme: 'look.theme',
    bar: 'look.bar',
    width: 'look.width',
    preview: 'look.preview',
    transport: 'look.transport',
    density: 'look.compact',
    title: 'look.title',
  } as const satisfies Record<AppearanceKey, string>;

  function valueName(key: AppearanceKey, v: string): string {
    if (key === 'theme' || key === 'bar') return t(`look.style_${v as Appearance['theme']}`);
    if (key === 'width') return t(`look.width_${v as Appearance['width']}`);
    if (key === 'preview') return t(`set.preview_place_${v as Appearance['preview']}`);
    if (key === 'transport') return t(`look.transport_${v as Appearance['transport']}`);
    if (key === 'density') return t(v === 'compact' ? 'look.compact_on' : 'look.compact_off');
    return t(`look.title_${v as Appearance['title']}`);
  }

  /// What the last pick did to the others, in a sentence or two.
  const moved = $derived.by(() => {
    const m = appearance.moved;
    if (!m) return '';
    const names = (keys: readonly AppearanceKey[]) => joinList(keys.map((k) => t('look.moved_item', { name: t(LABEL[k]), value: valueName(k, appearance.picks[k] ?? look[k]) })));
    const out: string[] = [];
    for (const why of new Set(m.aside.map((a) => a.why))) if (why) out.push(t(`look.clash_${why}`));
    if (m.aside.length) out.push(t('look.moved_aside', { list: names(m.aside.map((a) => a.key)) }));
    if (m.back.length) out.push(t('look.moved_back', { list: names(m.back) }));
    return out.join(' ');
  });

  /// Whether that sentence stands in this choice's row.
  const noted = (key: AppearanceKey) => moved !== '' && appearance.moved?.by === key;
</script>

{#snippet note(key: AppearanceKey)}
  {#if noted(key)}
    <div class="look-note" role="status">
      <span>{moved}</span>
      <button class="look-reset" onclick={undoMoved}>{t('look.undo')}</button>
    </div>
  {/if}
{/snippet}

<!-- Whether a choice follows, waits or is the viewer's own, beside its name. -->
{#snippet follow(key: AppearanceKey)}
  {#if appearanceFollows(key)}
    <span class="look-auto">{t('look.auto')}</span>
  {:else if key in appearance.waiting}
    <span class="look-auto">{t('look.waits', { value: valueName(key, appearance.picks[key]!) })}</span>
    <!-- A cross and not the words: with them the row is wider than the live panel. -->
    <button class="look-drop" aria-label={t('look.reset')} data-tip={t('look.reset')} onclick={() => reset(key)}><Glyph name="cross" size={10} /></button>
  {:else}
    <button class="look-reset" onclick={() => reset(key)}>{t('look.reset')}</button>
  {/if}
{/snippet}

{#snippet head(key: AppearanceKey)}
  <div class="look-head">
    <span class="look-label">{t(key === 'bar' ? 'look.bar_style' : LABEL[key])}</span>
    <!-- Nothing stands above the theme for it to follow. -->
    {#if key !== 'theme'}{@render follow(key)}{/if}
  </div>
{/snippet}

<!-- A card's picture is the window in small: the demo's sun, one still that is
     already in memory, under the choice as a few plain boxes. `bar` is the
     bar's style. -->
{#snippet themePic(theme: string)}
  <span class="pic">
    <img class="pic-sun" src={DEMO_FRAME} alt="" />
    <span class="pic-menu" data-pic-theme={theme}>
      <span class="pic-text a"></span>
      <span class="pic-text b"></span>
    </span>
    <span class="pic-bar" data-pic-bar={theme}>
      <span class="pic-line"></span>
    </span>
  </span>
{/snippet}

{#snippet pills<K extends AppearanceKey>(key: K, values: readonly Appearance[K][])}
  <div class="segmented" role="group" aria-label={t(LABEL[key])}>
    {#each values as v (v)}
      <button class="segopt" class:sel={look[key] === v} aria-pressed={look[key] === v} disabled={!offered(key, v, appearance.caps)} onclick={() => choose(key, v)}>{valueName(key, v)}</button>
    {/each}
  </div>
{/snippet}

<!-- The panel's form of a row: the player is the picture. -->
{#snippet row<K extends AppearanceKey>(key: K, values: readonly Appearance[K][])}
  <div class="look-row">
    {@render head(key)}
    {@render pills(key, values)}
    {@render note(key)}
  </div>
{/snippet}

<!-- A choice that is linked to nothing: the same pills. -->
{#snippet plain<V extends string | number | boolean>(label: string, values: readonly V[], now: V, name: (v: V) => string, set: (v: V) => void)}
  <div class="segmented" role="group" aria-label={label}>
    {#each values as v (v)}
      <button class="segopt" class:sel={now === v} aria-pressed={now === v} onclick={() => set(v)}>{name(v)}</button>
    {/each}
  </div>
{/snippet}

{#snippet plainRow<V extends string | number | boolean>(label: string, values: readonly V[], now: V, name: (v: V) => string, set: (v: V) => void)}
  <div class="look-row">
    <div class="look-head"><span class="look-label">{label}</span></div>
    {@render plain(label, values, now, name, set)}
  </div>
{/snippet}

{#snippet themeCards()}
  <div class="look-row" role="group" aria-label={t('look.theme')}>
    {@render head('theme')}
    <div class="look-cards">
      {#each THEMES as v (v)}
        <button class="look-card" class:sel={look.theme === v} aria-pressed={look.theme === v} disabled={!offered('theme', v, appearance.caps)} onclick={() => choose('theme', v)}>
          {@render themePic(v)}
          <span class="look-name">{valueName('theme', v)}</span>
        </button>
      {/each}
    </div>
    {@render note('theme')}
  </div>
{/snippet}

{#snippet accentRow()}
  <div class="look-row">
    <div class="look-head">
      <span class="look-label named" id="look-accent">{t('look.accent')}</span>
      <span class="look-auto">{t(`accent.${accent.pick.choice}`)}</span>
    </div>
    <AccentPicker tight labelledby="look-accent" />
  </div>
{/snippet}

{#if form === 'short'}
  <div class="look">
    {@render themeCards()}
    {@render row('width', WIDTHS)}
    {@render row('density', DENSITIES)}
    {@render accentRow()}
  </div>
{:else if form === 'live'}
  <div class="look">
    {@render themeCards()}
    {@render accentRow()}
    {#if isles}
      <div class="look-row">
        <div class="look-head"><span class="look-label">{t('look.rounding')}</span></div>
        <Rounding wide />
      </div>
    {/if}
    <div class="look-part">{t('look.bar')}</div>
    {@render row('bar', BAR_STYLES)}
    {@render row('width', WIDTHS)}
    {@render row('density', DENSITIES)}
    {@render row('transport', TRANSPORTS)}
    {@render row('title', TITLES)}
    {@render plainRow(t('look.title_align'), TITLE_ALIGNS, titleAlign.side, (v) => t(`look.title_align_${v}`), setTitleAlign)}
    {#if !IS_MAC && isles}
      {@render plainRow(t('look.winbuttons'), WINDOW_BUTTONS, windowLook.buttons, (v) => t(`look.winbuttons_${v}`), setWindowButtons)}
    {/if}
    {@render plainRow(t('set.bar_icons'), BAR_ICON_STYLES, barIcons.style, (v) => t(`set.bar_icons_${v}`), setBarIcons)}
    {#if look.bar === 'glass'}
      {@render plainRow(t('set.glass_rim'), [false, true], glassRim.tinted, (v) => t(v ? 'look.on' : 'look.off'), setGlassRimTint)}
    {/if}
    <div class="look-part">{t('sec.look_seekbar')}</div>
    {@render plainRow(t('set.seekbar_thickness'), SEEKBAR_THICKNESS, seekbarLook.thickness, (v) => t(`set.seekbar_${v}`), setSeekbarThickness)}
    {@render plainRow(t('set.time_left'), [false, true], timeReadout.remaining, (v) => t(v ? 'look.on' : 'look.off'), (v) => {
      if (v !== timeReadout.remaining) toggleRemaining();
    })}
    {@render row('preview', PREVIEW_PLACES)}
    {@render plainRow(t('look.preview_text'), PREVIEW_TEXTS, seekbarLook.previewText, (v) => t(`look.preview_text_${v}`), setPreviewText)}
  </div>
{:else}
  <div class="look-picture"><LookPicture /></div>
  <!-- The theme, the accent, the corners, then the bar whole, the top, and the seek preview. -->
  <div>
    <SettingRow id="look.theme" noted={noted('theme')}>
      {@render pills('theme', THEMES)}
      {#snippet more()}{@render note('theme')}{/snippet}
    </SettingRow>
    <SettingRow id="look.accent">
      {#snippet aside()}<span class="look-auto">{t(`accent.${accent.pick.choice}`)}</span>{/snippet}
      <AccentPicker label={t('look.accent')} />
    </SettingRow>
    <!-- What it rounds is the panel's and the islands'; the classic bar has neither. -->
    {#if isles}
      <SettingRow id="look.rounding" hint={t(IS_MAC ? 'look.rounding_hint' : 'look.rounding_hint_win')}>
        <Rounding />
      </SettingRow>
    {/if}
    <SettingRow id="look.bar" noted={noted('bar')}>
      {#snippet aside()}{@render follow('bar')}{/snippet}
      {@render pills('bar', BAR_STYLES)}
      {#snippet more()}{@render note('bar')}{/snippet}
    </SettingRow>
    <SettingRow id="look.width" noted={noted('width')}>
      {#snippet aside()}{@render follow('width')}{/snippet}
      {@render pills('width', WIDTHS)}
      {#snippet more()}{@render note('width')}{/snippet}
    </SettingRow>
    <!-- On or off, so a switch; it follows like the rest until it is switched by hand. -->
    <SwitchRow
      id="look.compact"
      noted={noted('density')}
      on={look.density === 'compact'}
      disabled={!offered('density', 'compact', appearance.caps)}
      onclick={() => choose('density', look.density === 'compact' ? 'regular' : 'compact')}
    >
      {#snippet aside()}{@render follow('density')}{/snippet}
      {#snippet more()}{@render note('density')}{/snippet}
    </SwitchRow>
    <SettingRow id="look.transport">
      {#snippet aside()}{@render follow('transport')}{/snippet}
      {@render pills('transport', TRANSPORTS)}
    </SettingRow>
    <SettingRow id="look.title" noted={noted('title')}>
      {#snippet aside()}{@render follow('title')}{/snippet}
      {@render pills('title', TITLES)}
      {#snippet more()}{@render note('title')}{/snippet}
    </SettingRow>
    <SettingRow id="look.title_align">
      {@render plain(t('look.title_align'), TITLE_ALIGNS, titleAlign.side, (v) => t(`look.title_align_${v}`), setTitleAlign)}
    </SettingRow>
    {#if !IS_MAC && isles}
      <SettingRow id="look.winbuttons">
        {@render plain(t('look.winbuttons'), WINDOW_BUTTONS, windowLook.buttons, (v) => t(`look.winbuttons_${v}`), setWindowButtons)}
      </SettingRow>
    {/if}
    <SettingRow id="look.preview" noted={noted('preview')}>
      {#snippet aside()}{@render follow('preview')}{/snippet}
      {@render pills('preview', PREVIEW_PLACES)}
      {#snippet more()}{@render note('preview')}{/snippet}
    </SettingRow>
    <!-- Not one of the linked choices (it follows nothing, so no "auto"). -->
    <SettingRow id="look.preview_text">
      {@render plain(t('look.preview_text'), PREVIEW_TEXTS, seekbarLook.previewText, (v) => t(`look.preview_text_${v}`), setPreviewText)}
    </SettingRow>
  </div>
{/if}

<style>
  /* Onboarding's panel. */
  .look {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  /* The settings' picture, on the rows' own edges. */
  .look-picture {
    padding: 10px 10px 4px;
  }

  .look-row {
    border-radius: var(--r1);
  }

  .look-head {
    display: flex;
    align-items: center;
    height: 18px;
    margin-bottom: 4px;
  }

  .look-label {
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    margin-right: auto;
  }

  /* The name of what is chosen, beside the label. */
  .look-label.named {
    margin-right: 8px;
  }

  /* Following: a quiet word, not a control. */
  .look-auto {
    color: var(--fg3);
    font-size: 12px;
  }

  .look-reset {
    background: transparent;
    border: none;
    padding: 2px 0;
    color: var(--accent-text);
    font-size: 12px;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .look-drop {
    flex: none;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    margin: 0 -4px 0 2px;
    padding: 0;
    border: 0;
    border-radius: var(--r1);
    background: transparent;
    color: var(--fg3);
    cursor: pointer;
  }

  .look-drop:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .look-reset:hover {
    color: var(--fg);
  }

  .look-cards {
    display: flex;
    gap: 8px;
  }

  .look-card {
    flex: 1 1 0;
    min-width: 0;
    display: block;
    padding: 0;
    background: transparent;
    border: 0;
    color: var(--fg2);
    cursor: pointer;
  }

  .look-card.sel {
    color: #ffffff;
  }

  .look-card.sel .look-name {
    font-weight: 600;
  }

  .look-card:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .look-name {
    display: block;
    padding: 5px 0 0;
    font-size: 12px;
    line-height: 16px;
    text-align: center;
  }

  .pic {
    position: relative;
    display: block;
    height: 52px;
    border: 1px solid var(--line);
    border-radius: var(--r1);
    /* The disc's own darkest tone, for whatever a fraction of a pixel leaves uncovered. */
    background: #6b2208;
    overflow: hidden;
  }

  .look-card:hover .pic {
    border-color: var(--line-hi);
  }

  .look-card.sel .pic {
    border-color: var(--accent-hi);
    box-shadow: 0 0 0 1px var(--accent-hi);
  }

  /* The disc's face, edge to edge of the card: the frame at three times the card's width, its part
     inside the disc (from 23 to 57 % across, from 22 % down), so no sky and no edge of the frame is
     ever in the card, whatever its width or height (the owner, 2026-12-02: the dark sky over the limb
     read as a black edge along the card's top). `translateY` is of the picture's own height. */
  .pic-sun {
    position: absolute;
    top: 0;
    left: -70%;
    width: 300%;
    height: auto;
    transform: translateY(-22%);
  }

  .pic-bar {
    position: absolute;
    left: 6px;
    right: 6px;
    bottom: 5px;
    height: 17px;
    border-radius: 5px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 0 7px;
  }

  /* Glass: a clear pane, told by its edge. */
  .pic-bar[data-pic-bar='glass'] {
    background: rgba(30, 26, 28, 0.5);
    border: 1px solid rgba(255, 255, 255, 0.35);
    padding: 0 6px;
  }

  /* Matte: the same panel, filled and without the edge. */
  .pic-bar[data-pic-bar='matte'] {
    background: rgba(24, 24, 30, 0.96);
  }

  /* The classic bar: no panel, a shade along the window's whole bottom. */
  .pic-bar[data-pic-bar='minimal'] {
    left: 0;
    right: 0;
    bottom: 0;
    border-radius: 0;
    background: linear-gradient(to bottom, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.85));
  }

  .pic-line {
    display: block;
    height: 2px;
    border-radius: 1px;
    background: #ffffff;
  }

  /* A theme card also shows a menu in the theme's material. */
  .pic-menu {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 44%;
    height: 22px;
    border-radius: 5px;
    padding: 5px;
  }

  .pic-menu[data-pic-theme='glass'] {
    background: rgba(26, 24, 28, 0.6);
    border: 1px solid rgba(255, 255, 255, 0.35);
    padding: 4px;
  }

  .pic-menu[data-pic-theme='matte'] {
    background: #1d1d23;
  }

  .pic-menu[data-pic-theme='minimal'] {
    border-radius: 2px;
    background: #0c0c0e;
  }

  .pic-text {
    display: block;
    height: 2px;
    margin-bottom: 4px;
    background: #ffffff;
  }

  .pic-text.a {
    width: 55%;
  }

  .pic-text.b {
    width: 80%;
    opacity: 0.5;
  }

  .look .segopt {
    padding: 3px 4px;
    font-size: 12.5px;
  }

  /* The live editor's groups. */
  .look-part {
    margin-top: 6px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
    color: var(--fg3);
    font-size: 12px;
  }

  /* What a pick moved aside, under the row it was made in. */
  .look-note {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 7px 10px;
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg2);
    font-size: 12.5px;
    line-height: 17px;
  }

  /* In the panel; a settings row keeps its own distance. */
  .look-row .look-note {
    margin-top: 6px;
  }

  .look-note span {
    flex: 1 1 auto;
    min-width: 0;
  }

  .look-note .look-reset {
    flex: none;
  }
</style>
