<script lang="ts">
  /// Settings → Subtitles: which track mpv picks, and how it draws it.
  import { filmBehind } from '$lib/start-screen.svelte';
  import { subtitleFontAdd, subtitleFontRemove, subtitleFontsDir, subtitleFontsList } from '$host/subtitle-fonts';
  import { open } from '$host/dialogs';
  import { command } from '$host/mpv';

  import { joinList, t } from '$lib/i18n.svelte';
  import type { MpvSettings } from '$lib/settings/mpv-settings.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import MpvRows from '$lib/components/settings/MpvRows.svelte';
  import { setSubLift, subShift } from '$lib/sub-shift.svelte';
  import { chrome, withFileDialog } from '$lib/chrome.svelte';
  import { holdSlider } from '$lib/dom';
  import { showOsd } from '$lib/osd.svelte';
  import { isUserConfKey, player } from '$lib/player.svelte';

  interface Props {
    mpv: MpvSettings;
    /// The subtitle slider being dragged — see VideoTab's.
    peeking: string | null;
  }

  let { mpv, peeking = $bindable() }: Props = $props();
  /// A file in the player's font folder and the families it declares, what `sub-font` can be set to
  /// (subtitle_fonts.rs). None for a file that cannot be read as a font.
  interface ImportedFont {
    name: string;
    families: string[];
  }

  let fonts = $state<ImportedFont[]>([]);
  let fontBusy = $state(false);

  const fontDef = $derived(mpv.SETTINGS.find((s) => s.key === 'sub-font'));
  /// Compared as libass compares it, without case.
  const currentFamily = $derived((mpv.settingsValues['sub-font'] ?? '').trim().toLowerCase());

  function isCurrent(font: ImportedFont): boolean {
    return !!currentFamily && font.families.some((f) => f.toLowerCase() === currentFamily);
  }

  $effect(() => {
    void refreshFonts().then((ok) => {
      if (!ok) showOsd(t('osd.font_failed'));
    });
  });

  async function refreshFonts(): Promise<boolean> {
    try {
      fonts = await subtitleFontsList();
      return true;
    } catch (e) {
      console.warn('subtitle_fonts_list failed:', e);
      return false;
    }
  }

  async function applyFontDirectory(): Promise<boolean> {
    if (!player.ready) return true;
    if (isUserConfKey('sub-fonts-dir')) return false;
    const directory = await subtitleFontsDir();
    // mpv compares option values before notifying its subtitle decoder: a different value first, so reloading the
    // same directory sees file changes. sublines.lua follows it into `osd-fonts-dir`.
    await command('set', ['sub-fonts-dir', '']);
    await command('set', ['sub-fonts-dir', directory]);
    return true;
  }

  /// Anything unnamed is a general failure, and its text goes to the console.
  function fontError(e: unknown): string {
    switch (String(e)) {
      case 'font_exists':
        return t('osd.font_exists');
      case 'font_invalid':
        return t('osd.font_invalid');
      case 'font_size':
        return t('osd.font_size');
      default:
        return t('osd.font_failed');
    }
  }

  /// Clicking the current font again goes back to mpv's default.
  function useFont(font: ImportedFont) {
    if (!fontDef || !font.families.length) return;
    mpv.setSetting(fontDef, isCurrent(font) ? null : font.families[0]);
  }

  async function addFont() {
    if (fontBusy) return;
    fontBusy = true;
    try {
      const path = await withFileDialog(() =>
        open({
          multiple: false,
          filters: [{ name: t('vset.font_files'), extensions: ['otc', 'otf', 'ttc', 'ttf'] }],
        }),
      );
      if (!path) return;
      await subtitleFontAdd({ path });
      const listed = await refreshFonts();
      const applied = await applyFontDirectory();
      if (!listed) showOsd(t('osd.font_failed'));
      else showOsd(t(applied ? 'osd.font_added' : 'osd.font_override'));
    } catch (e) {
      showOsd(fontError(e));
      console.warn('subtitle_font_add failed:', e);
    } finally {
      fontBusy = false;
    }
  }

  async function removeFont(font: ImportedFont) {
    if (fontBusy) return;
    fontBusy = true;
    try {
      await subtitleFontRemove({ name: font.name });
      // libass silently replaces a family nothing provides: the choice goes back to default, unless another file
      // (another weight, say) still declares it.
      const wasCurrent = isCurrent(font);
      const listed = await refreshFonts();
      if (wasCurrent && fontDef && !fonts.some(isCurrent)) mpv.setSetting(fontDef, null);
      const applied = await applyFontDirectory();
      if (!listed) showOsd(t('osd.font_failed'));
      else showOsd(t(applied ? 'osd.font_removed' : 'osd.font_override'));
    } catch (e) {
      showOsd(t('osd.font_failed'));
      console.warn('subtitle_font_remove failed:', e);
    } finally {
      fontBusy = false;
    }
  }

  /// The sheet goes see-through while a look slider is dragged, or a subtitle's size, place or opacity cannot be judged.
  /// The bars go too (`tuning`), which takes the subtitles' lift off: what is seen is where they really sit.
  function startPeek(key: string, e: PointerEvent) {
    if (e.button !== 0) return;
    // See-through only over a film (`filmBehind`): over the start screen nothing is hidden.
    if (filmBehind()) {
      peeking = key;
      chrome.tuning = true;
    }
    holdSlider(e, () => (peeking = null));
  }
</script>

<div class="set-group">{t('sec.sub_choice')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="choice" />
</div>
<div class="set-group">{t('sec.sub_look')}</div>
<div class="set-panel peek-keep" class:peeking={!!peeking}>
  <MpvRows {mpv} group="look" onpeek={startPeek} {peeking} />
  <!-- Not a line of mpv.conf: the lift is the player's own. -->
  <SwitchRow
    id="set.sub_lift"
    hint={t('set.sub_lift_hint')}
    on={subShift.enabled}
    onclick={() => setSubLift(!subShift.enabled)}
  />
</div>
<div class="set-group">{t('sec.sub_fonts')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="fonts" />
  <!-- A row is also the way to pick its family. -->
  <SettingRow id="vset.fonts" hint={t('vset.fonts_hint')}>
    {#snippet below()}
      <div class="fonts">
        {#each fonts as font (font.name)}
          {@const current = isCurrent(font)}
          <div class="font-row" class:current>
            <button
              class="font-pick"
              aria-pressed={current}
              disabled={!font.families.length}
              onclick={() => useFont(font)}
            >
              <svg class="font-check" viewBox="0 0 16 16" aria-hidden="true">
                {#if current}
                  <path
                    d="M3.5 8.5l3 3 6-7"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                {/if}
              </svg>
              <span class="font-text">
                <span class="font-family">{font.families[0] ?? font.name}</span>
                <span class="font-file" title={font.name}>
                  {#if !font.families.length}
                    {t('vset.font_unreadable')}
                  {:else if font.families.length > 1}
                    {t('vset.font_also', { families: joinList(font.families.slice(1)) })}
                  {:else}
                    {font.name}
                  {/if}
                </span>
              </span>
            </button>
            <button
              class="font-remove"
              data-tip={t('vset.font_remove')}
              aria-label={t('vset.font_remove')}
              disabled={fontBusy}
              onclick={() => void removeFont(font)}
            >
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M1.2 1.2l7.6 7.6M8.8 1.2l-7.6 7.6" />
              </svg>
            </button>
          </div>
        {:else}
          <div class="fonts-empty">{t('vset.fonts_empty')}</div>
        {/each}
        <button class="font-add" disabled={fontBusy} onclick={() => void addFont()}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M8 3.5v9M3.5 8h9" />
          </svg>
          {t('vset.font_add')}
        </button>
      </div>
    {/snippet}
  </SettingRow>
</div>

<style>
  /* While a slider is dragged only its own row is left: the sheet has gone transparent (Dialog's `peek`), and this panel,
     its direct child, is kept and hides its other rows itself. The rows are `MpvRows`', hence `:global`. */
  .set-panel.peek-keep.peeking {
    background: transparent;
    box-shadow: none;
  }

  .peek-keep > :global(*) {
    transition: opacity 0.15s ease;
  }

  .set-panel.peek-keep.peeking > :global(:not(.live)) {
    opacity: 0;
  }

  /* ---- Imported fonts ---- */
  .fonts {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .font-row {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px 3px 4px;
    border-radius: var(--r1);
    background: var(--card);
  }

  .font-row.current {
    background: rgba(var(--accent-rgb), 0.18);
  }

  .font-pick {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 4px 6px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .font-pick:disabled {
    cursor: default;
  }

  .font-check {
    flex: none;
    width: 15px;
    height: 15px;
    color: var(--accent-text);
  }

  .font-text {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .font-family,
  .font-file {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .font-family {
    color: var(--fg);
    font-size: 13px;
  }

  .font-row.current .font-family {
    color: var(--fg);
  }

  .font-file {
    color: var(--fg3);
    font-size: 12px;
  }

  .font-remove {
    flex: none;
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--fg3);
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .font-remove svg {
    width: 9px;
    height: 9px;
    fill: none;
    display: block;
  }

  .font-row:hover .font-remove {
    color: var(--fg);
  }

  .font-remove:hover:not(:disabled) {
    background: var(--hover);
    color: var(--fg);
  }

  .fonts-empty {
    padding: 4px 2px;
    color: var(--fg3);
    font-size: 13px;
  }

  .font-add {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 8px 10px;
    border: 1px dashed var(--line-hi);
    border-radius: var(--r1);
    background: transparent;
    color: var(--fg2);
    font-size: 13px;
    cursor: pointer;
    transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
  }

  .font-add svg {
    width: 14px;
    height: 14px;
    fill: none;
  }

  .font-add:hover:not(:disabled) {
    border-color: var(--accent-hi);
    background: rgba(var(--accent-hi-rgb), 0.08);
    color: var(--fg);
  }

  .font-add:disabled,
  .font-remove:disabled {
    cursor: default;
  }
</style>

