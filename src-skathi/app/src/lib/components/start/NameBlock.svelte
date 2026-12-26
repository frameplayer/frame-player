<script lang="ts">
  /// The name, what to do first and the ways in: the same block in every layout of the home screen,
  /// centered or at the left. Over the name is the announcement's place, kept whether there is one or
  /// not, so that the name never moves for it.
  import { APP_NAME } from '$lib/app-name';
  import { openUrl } from '$host/app';
  import { locale, t } from '$lib/i18n.svelte';
  import { supportUrl } from '$lib/links';
  import { withKey } from '$lib/keys.svelte';
  import { holidayHat } from '$lib/holiday-hat.svelte';
  import PluginMark from '$lib/components/plugins/PluginMark.svelte';
  import Glyph from './Glyph.svelte';
  import HolidayHat from './HolidayHat.svelte';
  import NewsBadge from './NewsBadge.svelte';

  interface Props {
    /// At the left of two columns: the buttons stand one under another.
    left?: boolean;
    size: 'wide' | 'mid' | 'narrow';
    /// A window with little height.
    low: boolean;
    /// Nothing was watched yet: says what to do, and where the history is kept.
    first: boolean;
    news?: { tag?: string; text: string; quiet?: boolean; onclick: () => void };
    onOpenFile: () => void;
    onOpenLink: () => void;
    /// Null while the catalog is switched off — see StartScreen's props.
    onOpenCatalog: (() => void) | null;
    /// The sections of the plugins that are on: each is a way in, like the catalog.
    sections?: readonly { key: string; label: string; glyph: string | null; icon: string | null; open: () => void }[];
    /// Null until there is a saved playlist.
    onOpenPlaylists?: (() => void) | null;
    onOpenRoom: () => void;
    onOpenSettings: () => void;
  }

  let { left = false, size, low, first, news, onOpenFile, onOpenLink, onOpenCatalog, sections = [], onOpenPlaylists = null, onOpenRoom, onOpenSettings }: Props = $props();

  const support = $derived(supportUrl(locale()));

  /// A link, because it goes somewhere — but a click on an anchor would navigate the page itself, so it is
  /// handed to the system browser.
  function openSupport(e: MouseEvent) {
    e.preventDefault();
    void openUrl(support).catch(() => {});
  }
</script>

<div class="name-block {size}" class:left class:low>
  <div class="name-news">
    {#if news}<NewsBadge {...news} />{/if}
  </div>
  <!-- In season the name's last character, the "2", carries the holiday hat (holiday-hat.ts). -->
  {#if holidayHat.worn}
    <h1>{APP_NAME.slice(0, -1)}<span class="hat-digit">{APP_NAME.slice(-1)}<HolidayHat /></span></h1>
  {:else}
    <h1>{APP_NAME}</h1>
  {/if}
  <p class="name-hint">{t(first ? 'start.empty_hint' : 'start.hint')}</p>
  <div class="ways">
    <button class="way first" data-tip={withKey(t('start.open'), 'open_file')} data-tip-below onclick={onOpenFile}>
      <span>{t('start.open')}</span>
    </button>
    <button class="way" data-tip={withKey(t('start.link'), 'open_link')} data-tip-below onclick={onOpenLink}>
      <Glyph name="link" size={15} /><span>{t('start.link')}</span>
    </button>
    {#if onOpenCatalog}
      <button class="way" onclick={onOpenCatalog}>
        <Glyph name="search" size={15} /><span>{t('start.catalog')}</span>
      </button>
    {/if}
    {#if onOpenPlaylists}
      <button class="way" onclick={onOpenPlaylists}>
        <Glyph name="queue" size={15} /><span>{t('playlists.title')}</span>
      </button>
    {/if}
    {#each sections as section (section.key)}
      <button class="way" onclick={section.open}>
        <PluginMark icon={section.icon} glyph={section.glyph} size={15} glyphSize={15} /><span>{section.label}</span>
      </button>
    {/each}
  </div>
  <div class="name-quiet">
    <button class="name-link" onclick={onOpenRoom}>
      <Glyph name="people" size={15} /><span>{t('sync.title')}</span>
    </button>
    <button class="name-link" onclick={onOpenSettings}>
      <Glyph name="gear" size={15} /><span>{t('set.title')}</span>
    </button>
    <a class="name-link" href={support} data-tip={t('start.support_tip')} data-tip-below aria-label={t('start.support_tip')} onclick={openSupport}>
      <Glyph name="love" size={15} /><span>{t('start.support')}</span>
    </a>
  </div>
  {#if first}
    <p class="name-private">{t('start.empty_private')}</p>
  {/if}
</div>

<style>
  /* Nothing in here grows: a grown item keeps the width it had when its words
     change (KNOWN-ISSUES 56). */
  /* As wide as the window lets its row of ways be: every way stands in one line, however many
     plugins add theirs, and wraps only where the window itself is too narrow for them. The
     sentences keep the measure the block had. */
  .name-block {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    text-align: center;
  }

  .name-hint,
  .name-private {
    max-width: 640px;
    text-wrap: balance;
  }

  .name-block.left {
    align-items: flex-start;
    max-width: none;
    text-align: left;
  }

  /* The announcement's place. */
  .name-news {
    display: flex;
    align-items: flex-end;
    flex: none;
    max-width: 100%;
    height: 50px;
    padding-bottom: 18px;
  }

  .name-block.left .name-news {
    height: 44px;
    padding-bottom: 12px;
  }

  .name-block.low .name-news {
    height: 42px;
    padding-bottom: 10px;
  }

  h1 {
    margin: 0 0 8px;
    color: var(--fg);
    font-size: 42px;
    line-height: 48px;
    font-weight: 600;
    white-space: nowrap;
  }

  .hat-digit {
    position: relative;
    display: inline-block;
  }

  .name-block.mid.left h1 {
    font-size: 38px;
    line-height: 44px;
  }

  .name-block.narrow h1 {
    font-size: 36px;
    line-height: 42px;
  }

  .name-block.low h1 {
    font-size: 30px;
    line-height: 36px;
  }

  .name-hint {
    margin: 0 0 20px;
    color: var(--fg2);
    font-size: 15px;
    line-height: 21px;
  }

  .name-block.low .name-hint {
    margin-bottom: 14px;
    font-size: 14px;
    line-height: 20px;
  }

  .ways {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 12px;
  }

  .name-block.left .ways {
    flex-direction: column;
    flex-wrap: nowrap;
    gap: 10px;
    width: 100%;
  }

  .way {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 40px;
    padding: 0 20px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    color: var(--fg);
    font-size: 15px;
    line-height: 20px;
    white-space: nowrap;
    cursor: pointer;
  }

  .way > :global(.glyph) {
    color: var(--fg2);
  }

  /* On one line with the capitals, which stand 0.3 to 0.7px over the middle of their line in every face of the
     player: the pixel under the icon lifts it by a half, which puts
     its 15px on whole pixels. A plugin's colored icon has the same size: the button is as wide with either. */
  .way > :global(.glyph),
  .way > :global(.plugin-icon),
  .name-link > :global(.glyph) {
    margin-bottom: 1px;
  }

  .way:hover {
    background: var(--hover);
  }

  .way.first {
    border-color: transparent;
    background: var(--accent-rest);
    color: var(--on-accent);
    font-weight: 500;
  }

  .way.first:hover {
    background: var(--accent-hover);
  }

  .way.first:active {
    background: var(--accent-press);
  }

  .name-block.left .way {
    width: 100%;
    min-height: 42px;
  }

  .name-block.narrow .ways {
    gap: 10px;
  }

  .name-block.narrow .way {
    padding: 0 14px;
  }

  .name-block.low .ways {
    gap: 8px;
  }

  .name-block.low .way {
    min-height: 36px;
    padding: 0 13px;
    font-size: 14px;
  }

  .name-quiet {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px 20px;
    margin-top: 18px;
  }

  .name-block.left .name-quiet {
    justify-content: flex-start;
  }

  .name-block.low .name-quiet {
    margin-top: 10px;
  }

  .name-link {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 28px;
    border-radius: 6px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 20px;
    white-space: nowrap;
    cursor: pointer;
  }

  .name-link:hover {
    color: var(--fg);
  }

  .name-private {
    margin: 22px 0 0;
    color: var(--fg3);
    font-size: 13px;
    line-height: 18px;
  }
</style>
