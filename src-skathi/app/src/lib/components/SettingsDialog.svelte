<script lang="ts">
  /// The settings dialog's shell: the menu of sections, the search over every row of every section, the page's
  /// head, and what has to live as long as the sheet does. Each section is a component under `settings/`,
  /// mounted only while it shows; what the sections and their rows are is `$lib/settings/sections.ts`.
  /// Mounting is opening: the caller renders this only while the sheet is up.
  import { canSetDefault } from '$lib/default-app.svelte';
  import { isGuestWindow, newWindowOffered } from '$lib/new-window.svelte';
  import { gpuOffered, readGpu } from '$lib/gpu-choice.svelte';
  import { playPriorityOffered } from '$lib/play-priority.svelte';
  import { tick, untrack } from 'svelte';
  import { webviewVersion as webviewVersionHost } from '$host/app';
  import { userMpvConf } from '$host/mpv';
  import { getVersion } from '$host/app';
  import { getProperty } from '$host/mpv';

  import Dialog from '$lib/components/Dialog.svelte';
  import GeneralTab from '$lib/components/settings/GeneralTab.svelte';
  import LookTab from '$lib/components/settings/LookTab.svelte';
  import VideoTab from '$lib/components/settings/VideoTab.svelte';
  import PlaybackTab from '$lib/components/settings/PlaybackTab.svelte';
  import AudioTab from '$lib/components/settings/AudioTab.svelte';
  import SubsTab from '$lib/components/settings/SubsTab.svelte';
  import TorrentsTab from '$lib/components/settings/TorrentsTab.svelte';
  import TvTab from '$lib/components/settings/TvTab.svelte';
  import PluginsTab from '$lib/components/settings/PluginsTab.svelte';
  import KeysTab from '$lib/components/settings/KeysTab.svelte';
  import HistoryTab from '$lib/components/settings/HistoryTab.svelte';
  import AboutTab from '$lib/components/settings/AboutTab.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import Glyph, { type GlyphName } from '$lib/components/start/Glyph.svelte';
  import ConfFoot from '$lib/components/settings/ConfFoot.svelte';
  import { MpvSettings } from '$lib/settings/mpv-settings.svelte';
  import { mark, markRow } from '$lib/settings/mark.svelte';
  import {
    ROWS,
    SECTIONS,
    SECTION_GROUPS,
    SECTION_LABEL,
    rowTexts,
    searchRows,
    type Need,
    type SectionId,
  } from '$lib/settings/sections';
  import { locale, t } from '$lib/i18n.svelte';
  import { ACTIONS, actionLabel, actionMatches, chordLabel, chordsOf, type ActionId } from '$lib/keys.svelte';
  import { appearance } from '$lib/appearance.svelte';
  import { catalog } from '$lib/catalog.svelte';
  import { holidayHat } from '$lib/holiday-hat.svelte';
  import { onboardingOffered } from '$lib/onboarding.svelte';
  import { IS_MAC } from '$lib/platform';
  import { plugins } from '$lib/plugins/runtime.svelte';
  import { portable } from '$lib/portable.svelte';
  import { windowTransition } from '$lib/window-transition';
  import { player } from '$lib/player.svelte';
  import { chrome, deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { overlays } from '$lib/overlays.svelte';
  import { SHEET_INSET } from '$lib/settings-place';
  import { settingsAt, takeCarried } from '$lib/settings-place.svelte';
  import { torrentPrefs, type Encryption, type Route } from '$lib/torrent.svelte';
  import { showOsd } from '$lib/osd.svelte';

  interface Props {
    onclose: () => void;
    /// The page's, because they act on the torrent session and its data, not on a setting.
    onToggleSeeding: () => void;
    onTogglePortForward: () => void;
    onSetProxy: (url: string) => void;
    onSetEncryption: (mode: Encryption) => void;
    onSetRoute: (route: Route) => void;
    onClearTorrentCache: () => void;
    /// Raises the third-party notices, a layer above this sheet. A callback: the page owns the surface stack.
    onLicenses: () => void;
    /// The issue report, a layer above this sheet like the notices.
    onReport: () => void;
    /// Starts the setup again: the page closes this sheet and what is playing. With `import`, its import
    /// step alone.
    onOnboarding: (only?: 'import') => void;
    /// The look's live editor over the player: the page closes this sheet for it.
    onLookLive: () => void;
    /// The section to open on, when the viewer was sent here for one setting.
    initialTab?: string | null;
  }

  let {
    onclose,
    onToggleSeeding,
    onTogglePortForward,
    onSetProxy,
    onSetEncryption,
    onSetRoute,
    onClearTorrentCache,
    onLicenses,
    onReport,
    onOnboarding,
    onLookLive,
    initialTab = null,
  }: Props =
    $props();

  const mpv = new MpvSettings();

  /// The decoder mpv picked (`hwdec-current`): a silent fallback to software shows nowhere else, and makes
  /// every exact seek on 4K60 slow.
  let hwdecCurrent = $state<string | null>(null);
  /// The Skathi that draws this sheet (the host's `runtime.version`).
  let webviewVersion = $state<string | null>(null);
  let appVersion = $state<string | null>(null);

  const SECTION_ICON: Record<SectionId, GlyphName> = {
    general: 'gear', look: 'look', playback: 'play', video: 'film', audio: 'audio', subs: 'subs',
    torrents: 'download', tv: 'cast', plugins: 'plug', keys: 'keys', history: 'hidden', about: 'info',
  };

  let section = $state<SectionId>(SECTIONS.find((id) => id === initialTab) ?? 'general');

  $effect(() => {
    settingsAt.section = section;
  });

  // See `settingsOnKeys`: Escape on the shortcuts page is the recorder's.
  $effect(() => {
    overlays.settingsOnKeys = section === 'keys' && !query.trim();
    return () => {
      overlays.settingsOnKeys = false;
    };
  });

  /// A request to open made while the settings are open leads to the section it names.
  let answered = settingsAt.asked;
  $effect(() => {
    if (settingsAt.asked === answered) return;
    answered = settingsAt.asked;
    const id = SECTIONS.find((s) => s === overlays.settingsTab);
    if (id) untrack(() => open(id));
  });

  let pageEl = $state<HTMLDivElement | undefined>();
  let navEl = $state<HTMLDivElement | undefined>();
  let searchEl = $state<HTMLInputElement | undefined>();
  let backEl = $state<HTMLButtonElement | undefined>();

  function open(id: SectionId) {
    section = id;
    query = '';
    pluginPage = id === 'plugins' ? overlays.settingsPlugin : null;
    overlays.settingsPlugin = null;
    pageEl?.scrollTo({ top: 0 });
  }

  // ---- The search ----
  /// What the settings showed in their window, when they have just left it for the sheet, which is a new
  /// dialog (`SettingsHost`).
  const carried = takeCarried('query', 'scroll', 'plugin', 'listScroll');
  let query = $state(carried?.query ?? '');
  let scrollBack = carried?.scroll ?? 0;
  // The mirror outlives a dialog: one closed while scrolled would hand its place to the next.
  settingsAt.shows.scroll = scrollBack;

  $effect(() => {
    settingsAt.shows.query = query;
  });

  // ---- A plugin's own page ----
  /// The plugin whose page stands in the Plugins section's place (`PluginsTab`): the one the settings
  /// were opened for (`openPluginSettings`), or the one whose row was pressed.
  let pluginPage = $state<string | null>(carried?.plugin ?? overlays.settingsPlugin);
  overlays.settingsPlugin = null;
  /// Where the list was when a row of it was pressed.
  let listScroll = carried?.listScroll ?? 0;
  settingsAt.shows.listScroll = listScroll;

  $effect(() => {
    settingsAt.shows.plugin = pluginPage;
  });

  /// The focus follows only when the keyboard is what pressed: no ring for a mouse.
  async function showPlugin(id: string, byKey: boolean) {
    listScroll = settingsAt.shows.listScroll = pageEl?.scrollTop ?? 0;
    // The page says its own refusals; what was refused in the list is not about this plugin.
    plugins.error = '';
    pluginPage = id;
    await tick();
    pageEl?.scrollTo({ top: 0 });
    if (byKey) backEl?.focus({ preventScroll: true });
  }

  async function closePlugin(byKey: boolean) {
    const id = pluginPage;
    pluginPage = null;
    plugins.error = '';
    await tick();
    pageEl?.scrollTo({ top: listScroll });
    if (byKey) [...(pageEl?.querySelectorAll<HTMLElement>('[data-plugin]') ?? [])].find((r) => r.dataset.plugin === id)?.querySelector<HTMLElement>('.plug-open')?.focus({ preventScroll: true });
  }

  $effect(() => {
    const page = pageEl;
    if (!page) return;
    if (scrollBack) {
      // After the first layout, when the page has its height.
      const at = scrollBack;
      scrollBack = 0;
      requestAnimationFrame(() => (page.scrollTop = at));
    }
    const onscroll = () => (settingsAt.shows.scroll = page.scrollTop);
    page.addEventListener('scroll', onscroll, { passive: true });
    return () => page.removeEventListener('scroll', onscroll);
  });

  function has(need: Need): boolean {
    switch (need) {
      case 'mac':
        return IS_MAC;
      case 'win':
        return !IS_MAC;
      case 'space':
        return !!windowTransition.fsSpace;
      case 'panel':
        return appearance.caps.panel;
      case 'onboarding':
        return onboardingOffered();
      case 'catalog':
        return catalog.enabled;
      case 'defaultApp':
        return canSetDefault();
      case 'gpu':
        return gpuOffered();
      case 'playPriority':
        return playPriorityOffered;
      case 'newWindow':
        return newWindowOffered();
      // A window another player opened neither registers nor updates (guest.rs), and on Windows
      // its default-apps row would offer a button it does not show.
      case 'handler':
        return portable.active && !isGuestWindow;
      case 'defaultAppRow':
        return IS_MAC || !isGuestWindow;
      case 'updates':
        return !isGuestWindow;
      // The holiday hat's switch is there only in season (holiday-hat.ts).
      case 'holiday':
        return holidayHat.season !== null;
      case 'isles':
        return appearance.caps.panel && appearance.look.bar !== 'minimal';
      case 'winIsles':
        return !IS_MAC && appearance.caps.panel && appearance.look.bar !== 'minimal';
      case 'glass':
        return appearance.caps.panel && appearance.look.bar === 'glass';
    }
  }

  const index = $derived(rowTexts(ROWS, (key) => t(key), has, locale()));
  const atPlugin = $derived(section === 'plugins' && !!pluginPage && !query.trim());
  const hits = $derived(searchRows(index, query));
  const keyHits = $derived(query.trim() ? ACTIONS.filter((a) => actionMatches(a.id, query)) : []);

  async function goTo(id: SectionId, row: string) {
    open(id);
    await tick();
    const page = pageEl;
    const el = page?.querySelector<HTMLElement>(`[data-set="${row}"]`);
    if (!page || !el) return;
    const box = page.getBoundingClientRect();
    const at = el.getBoundingClientRect();
    page.scrollTo({ top: page.scrollTop + at.top - box.top - Math.max(0, (box.height - at.height) / 2) });
    markRow(row);
    // The keyboard goes to the row, so that Tab reaches its control next. Not to the control itself: the
    // Enter that led here may repeat, and the row may be the one that erases the history.
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  }

  $effect(() => () => {
    mark.id = null;
  });

  /// Enter opens the best answer, an arrow goes down into the list, Escape
  /// clears the field before it closes the sheet.
  function onSearchKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (hits[0]) void goTo(hits[0].def.section, hits[0].def.id);
      else if (keyHits[0]) void goTo('keys', `key:${keyHits[0].id}`);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      pageEl?.querySelector<HTMLElement>('.hit')?.focus();
    } else if (e.key === 'Escape' && query) {
      e.preventDefault();
      e.stopPropagation();
      query = '';
    }
  }

  /// Up and down through a list of buttons, with the way back to the field.
  function walk(e: KeyboardEvent, box: HTMLElement | undefined, selector: string): HTMLElement | null {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step || !box) return null;
    const list = [...box.querySelectorAll<HTMLElement>(selector)];
    const at = list.findIndex((el) => el === document.activeElement);
    if (at < 0) return null;
    e.preventDefault();
    e.stopPropagation();
    const next = list[at + step] ?? null;
    next?.focus();
    return next;
  }

  function onHitKey(e: KeyboardEvent) {
    const first = pageEl?.querySelector('.hit') === document.activeElement;
    if (!walk(e, pageEl, '.hit') && e.key === 'ArrowUp' && first) searchEl?.focus();
  }

  // ---- The frame ----
  /// Under this width of the window the menu is icons alone and the search
  /// field moves into the page's head.
  const NARROW = 780;
  let windowW = $state(window.innerWidth);
  /// Read at the release of a resize by hand, not at each of its steps: the sheet is hidden
  /// meanwhile (`hideWhileResizing`), and a step crossing `NARROW` would lay its other layout out
  /// for nothing, as `--win-w` is not written before the release either.
  function readWindowWidth() {
    if (!deferWhileResizing(readWindowWidth)) windowW = window.innerWidth;
  }
  $effect(() => () => forgetDeferred(readWindowWidth));
  /// The settings are in a window of their own (`settings-place.ts`): the layout goes by that window's width,
  /// and neither the control bar nor the film is under them.
  const apart = $derived(overlays.settingsApart);
  /// `NARROW` is a width of the player's window, whose sheet is that less the
  /// backdrop's two margins; a window of the settings' own is all sheet.
  const frameW = $derived(apart && settingsAt.width ? settingsAt.width + 2 * SHEET_INSET.side : windowW);
  const narrow = $derived(frameW < NARROW);

  /// The sheet takes the window down to the backdrop's own margin, with the control bar away: its box does not
  /// depend on whether the bar was shown, or on a setting that changes the bar's layout. In a window of
  /// their own the bar stays the player's.
  $effect(() => {
    chrome.oscAway = !apart;
    return () => {
      chrome.oscAway = false;
    };
  });

  /// The picture slider being dragged, which turns the sheet see-through (`peek` on Dialog). The control bar is
  /// kept away from the first touch until the sheet closes. Not in a window of their own, where a cleared
  /// sheet would show that window's plate: `peekFor` never says "dragging" there.
  let peeking = $state<string | null>(null);
  const peekFor = {
    get: () => (apart ? null : peeking),
    set: (key: string | null) => {
      if (!apart) peeking = key;
    },
  };

  $effect(() => () => {
    chrome.tuning = false;
  });
  // ---- Held for the tabs ----
  // A tab is unmounted when another one is shown, and has to find these as it left them. What each one is, is
  // written on the tab's prop.
  let proxyVal = $state(torrentPrefs.proxy);
  let torrentDir = $state<string | null>(null);
  let torrentDirDefault = $state(true);
  let castCacheBytes = $state<number | null>(null);
  let keyNote = $state<{ id: ActionId; text: string } | null>(null);

  async function loadSettings() {
    void mpv.loadAudioDevices();
    void readGpu();
    try {
      const conf = await userMpvConf();
      player.mpvConfPath = conf.path;
      const map: Record<string, string | null> = {};
      for (const s of mpv.SETTINGS) map[s.key] = null;
      for (const [k, v] of conf.options) if (k in map) map[k] = v;
      mpv.settingsValues = map;
      void mpv.refreshHdrStatus();
      void webviewVersionHost()
        .then((v) => (webviewVersion = v))
        .catch(() => {});
      void getVersion()
        .then((v) => (appVersion = v))
        .catch(() => {});
      hwdecCurrent = player.hasFile
        ? ((await getProperty('hwdec-current', 'string').catch(() => null)) ?? null)
        : null;
    } catch (e) {
      // The sheet is already on screen (mounting opened it), so a failure has to take it away again.
      showOsd(t('osd.settings_failed'));
      console.warn('reading the settings failed:', e);
      onclose();
    }
  }

  /// The display's HDR state is kept fresh while the sheet is up: it follows the Windows HDR toggle and the window
  /// moving to another monitor, and on macOS the EDR headroom fluctuates.
  $effect(() => {
    void loadSettings();
    const timer = setInterval(() => void mpv.refreshHdrStatus(), 3000);
    return () => clearInterval(timer);
  });

  /// A language search left open belongs to the tab that opened it.
  $effect(() => {
    void section;
    return () => {
      mpv.langPickerFor = null;
      mpv.langQuery = '';
    };
  });
</script>

<svelte:window onresize={readWindowWidth} />

{#snippet icon(id: SectionId)}
  <Glyph name={SECTION_ICON[id]} />
{/snippet}

{#snippet search()}
  <div class="set-search">
    <Glyph name="search" />
    <input
      type="text"
      spellcheck="false"
      autocapitalize="off"
      autocorrect="off"
      placeholder={t('set.search')}
      aria-label={t('set.search_label')}
      bind:this={searchEl}
      bind:value={query}
      onkeydown={onSearchKey}
    />
    {#if query}
      <button class="set-search-x" aria-label={t('set.search_clear')} onclick={() => { query = ''; searchEl?.focus(); }}>
        <svg viewBox="0 0 10 10" aria-hidden="true"><path stroke="currentColor" stroke-width="1.2" stroke-linecap="round" d="M1.2 1.2l7.6 7.6M8.8 1.2l-7.6 7.6" /></svg>
      </button>
    {/if}
  </div>
{/snippet}

<Dialog title={t('set.title')} variant="split" peek={!!peeking} hideWhileResizing={!apart} {onclose}>
  <div class="set-nav" class:icons={narrow}>
    {#if !narrow}{@render search()}{/if}
    <!-- An arrow opens the section it lands on. -->
    <div
      class="set-menu"
      role="tablist"
      tabindex="-1"
      aria-orientation="vertical"
      bind:this={navEl}
      onkeydown={(e) => walk(e, navEl, '.set-tab')?.click()}
    >
      <ScrollFade top />
      {#each SECTION_GROUPS as group, i (group.label)}
        <div class="set-menu-title" class:first={i === 0}>{t(group.label)}</div>
        {#each group.sections as id (id)}
          {@const on = section === id && !query.trim()}
          <button
            class="set-tab"
            class:on
            role="tab"
            aria-selected={on}
            aria-label={t(SECTION_LABEL[id])}
            data-tip={narrow ? t(SECTION_LABEL[id]) : undefined}
            tabindex={section === id ? 0 : -1}
            onclick={() => open(id)}
          >
            {@render icon(id)}
            <span class="set-tab-name">{t(SECTION_LABEL[id])}</span>
          </button>
        {/each}
      {/each}
      <ScrollFade />
    </div>
  </div>

  <div class="set-page peek-keep" class:peeking={!!peeking}>
    <div class="set-head" class:inner={atPlugin}>
      {#if atPlugin}
        <button
          class="iconbtn set-back"
          data-tip={t('plugin.back')}
          aria-label={t('plugin.back')}
          bind:this={backEl}
          onclick={(e) => void closePlugin(e.currentTarget.matches(':focus-visible'))}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.75 4l-4 4 4 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      {/if}
      <h2 class="set-title">{t(query.trim() ? 'set.search_title' : SECTION_LABEL[section])}</h2>
      {#if narrow}{@render search()}{/if}
      <button class="set-close" data-tip={t('set.close')} aria-label={t('bar.close')} onclick={onclose}>
        <svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10" /></svg>
      </button>
    </div>
    <div class="set-body scrollable" role="tabpanel" tabindex="-1" bind:this={pageEl} onkeydown={onHitKey}>
      <ScrollFade top />
      {#if query.trim()}
        {#if !hits.length && !keyHits.length}
          <div class="settings-foot">{t('set.search_none', { query: query.trim() })}</div>
        {:else}
          <div class="settings-foot hits-count" aria-live="polite">
            {t('set.search_found', { n: hits.length + keyHits.length })}
          </div>
        {/if}
        {#if hits.length}
          <div class="set-panel">
            {#each hits as hit (hit.def.id)}
              <button class="hit" onclick={() => void goTo(hit.def.section, hit.def.id)}>
                <span class="hit-icon">{@render icon(hit.def.section)}</span>
                <span class="hit-text">
                  <span class="hit-name">{hit.label}</span>
                  <span class="hit-where">{t('set.search_crumb', { tab: hit.section, group: hit.group })}</span>
                </span>
              </button>
            {/each}
          </div>
        {/if}
        {#if keyHits.length}
          <div class="set-group">{t('set.search_in_keys')}</div>
          <div class="set-panel">
            {#each keyHits as action (action.id)}
              <button class="hit" onclick={() => void goTo('keys', `key:${action.id}`)}>
                <span class="hit-icon">{@render icon('keys')}</span>
                <span class="hit-text">
                  <span class="hit-name">{actionLabel(action.id)}</span>
                  <span class="hit-where">{t('set.search_crumb', { tab: t('set.tab_keys'), group: t(`kgroup.${action.group}`) })}</span>
                </span>
                {#each chordsOf(action.id) as chord (chord)}
                  <span class="hit-key">{chordLabel(chord)}</span>
                {/each}
              </button>
            {/each}
          </div>
        {/if}
      {:else if section === 'general'}
        <GeneralTab onImport={() => onOnboarding('import')} onOnboarding={() => onOnboarding()} />
      {:else if section === 'look'}
        <LookTab onLive={onLookLive} />
      {:else if section === 'torrents'}
        <TorrentsTab
          {onToggleSeeding}
          {onTogglePortForward}
          {onSetProxy}
          {onSetEncryption}
          {onSetRoute}
          {onClearTorrentCache}
          bind:proxyVal={proxyVal}
          bind:torrentDir={torrentDir}
          bind:torrentDirDefault={torrentDirDefault}
        />
      {:else if section === 'tv'}
        <TvTab bind:castCacheBytes={castCacheBytes} />
      {:else if section === 'plugins'}
        <PluginsTab bind:shown={pluginPage} onopen={(id, byKey) => void showPlugin(id, byKey)} />
      {:else if section === 'playback'}
        <PlaybackTab />
      {:else if section === 'keys'}
        <KeysTab bind:keyNote={keyNote} />
      {:else if section === 'history'}
        <HistoryTab />
      {:else if section === 'about'}
        <AboutTab {onLicenses} {onReport} {appVersion} {webviewVersion} />
      {:else}
        {#if section === 'video'}
          <VideoTab {mpv} {hwdecCurrent} bind:peeking={peekFor.get, peekFor.set} />
        {:else if section === 'audio'}
          <AudioTab {mpv} />
        {:else}
          <SubsTab {mpv} bind:peeking={peekFor.get, peekFor.set} />
        {/if}
        <ConfFoot />
      {/if}
      <ScrollFade />
    </div>
  </div>
</Dialog>

<style>
  /* No padding of its own: the menu is the whole column wide, so its scrollbar runs down the column's edge and its
     fade covers it from side to side. `--nav-inset` is the field's distance from the sheet's inner edges, and the
     tabs stand on it too. */
  .set-nav {
    --nav-inset: 10px;
    flex: none;
    width: 216px;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--line);
    background: rgba(255, 255, 255, 0.025);
  }

  /* Concentric with the sheet's corner: less the inset and the sheet's border. Never under 3px: the minimal
     theme's 10px sheet leaves nothing to take the inset from. */
  .set-nav .set-search {
    --search-r: max(3px, calc(var(--r3) - 1px - var(--nav-inset)));
    margin: var(--nav-inset) var(--nav-inset) 0;
    border-radius: var(--search-r);
  }

  .set-search {
    flex: none;
    display: flex;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 4px 0 11px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg3);
  }

  .set-search:focus-within {
    border-color: var(--accent-hi);
  }

  .set-search input {
    flex: 1;
    min-width: 0;
    height: 24px;
    color: var(--fg);
    font-size: 14px;
  }

  .set-search input:focus-visible {
    outline: none;
  }

  /* 4px from the field's inner edge above, below and at the right, and concentric with its corner. */
  .set-search-x {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: max(2px, calc(var(--search-r, var(--r1)) - 5px));
    color: var(--fg3);
    cursor: pointer;
  }

  .set-search-x:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .set-search-x svg {
    width: 9px;
    height: 9px;
  }

  .set-menu {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 2px var(--nav-inset) 10px;
    /* The nav's own lift over the sheet (its background, above), for the fade at its foot. */
    --fade-fill: color-mix(in srgb, rgb(var(--sheet-rgb)) 97.5%, #fff);
  }

  .set-menu-title {
    padding: 16px 11px 5px;
    color: var(--fg3);
    font-size: 12.5px;
    font-weight: 500;
    line-height: 16px;
  }

  /* 2px between two rows, so a row under the pointer stands apart from the chosen one. */
  .set-tab {
    display: flex;
    align-items: center;
    gap: 11px;
    width: 100%;
    height: 32px;
    padding: 0 11px;
    border-radius: calc(var(--r2) - 5px);
    color: var(--fg2);
    font-size: 13.5px;
    text-align: left;
    cursor: pointer;
  }

  .set-tab + .set-tab {
    margin-top: 2px;
  }

  .set-tab:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .set-tab.on {
    background: var(--fill);
    color: var(--fg);
    font-weight: 500;
  }

  .set-tab:focus-visible {
    outline-offset: -2px;
  }

  .set-tab-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* A low window: a line in place of each group's title, and the whole menu is in view without scrolling
     (`setwin:audit` measures it). */
  @media (max-height: 640px) {
    .set-menu-title {
      height: 1px;
      padding: 0;
      margin: 6px 11px;
      overflow: hidden;
      background: var(--line);
      color: transparent;
      font-size: 1px;
      line-height: 1px;
    }

    /* A class, not `:first-child`: the menu's first child is its top fade. */
    .set-menu-title.first {
      visibility: hidden;
      margin: 0 11px 4px;
    }

    .set-tab {
      height: 26px;
    }
  }

  /* Icons alone, with the names as tooltips. */
  .set-nav.icons {
    --nav-inset: 8px;
    width: 52px;
  }

  .set-nav.icons .set-menu {
    padding-top: 12px;
  }

  .set-nav.icons .set-tab {
    justify-content: center;
    padding: 0;
  }

  .set-nav.icons .set-tab-name,
  .set-nav.icons .set-menu-title {
    display: none;
  }

  .set-page {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .set-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px 14px 10px 22px;
  }

  /* With the way back before it: the title keeps its line, and the arrow hangs into the margin. */
  .set-head.inner {
    gap: 4px;
    padding-left: 14px;
  }

  .set-head.inner .set-search,
  .set-head.inner .set-close {
    margin-left: 8px;
  }

  .set-back svg {
    width: 18px;
    height: 18px;
  }

  .set-title {
    flex: 1 0 auto;
    max-width: 100%;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 20px;
    font-weight: 600;
    line-height: 26px;
  }

  .set-head .set-search {
    flex: 0 1 190px;
    min-width: 100px;
  }

  .set-close {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--r1);
    color: var(--fg2);
    cursor: pointer;
  }

  .set-close svg {
    width: 10px;
    height: 10px;
  }

  .set-close:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .set-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 4px 22px 18px;
  }

  .hits-count {
    margin: 0 2px 8px;
  }

  .hit {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--r1);
    text-align: left;
    cursor: pointer;
  }

  .hit::before {
    content: '';
    position: absolute;
    left: 10px;
    right: 10px;
    top: 0;
    height: 1px;
    background: var(--line);
  }

  .hit:first-child::before {
    display: none;
  }

  .hit:hover {
    background: var(--hover);
  }

  .hit:focus-visible {
    outline-offset: -2px;
  }

  .hit-icon {
    flex: none;
    color: var(--fg3);
  }

  .hit-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .hit-name {
    color: var(--fg);
    font-size: 14px;
    line-height: 19px;
  }

  .hit-where {
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
  }

  .hit-key {
    flex: none;
    padding: 0 7px;
    border: 1px solid var(--line-hi);
    border-radius: 6px;
    color: var(--fg2);
    font-size: 12.5px;
    line-height: 20px;
    white-space: nowrap;
  }

  /* See-through while a slider is dragged: the page stays (Dialog's `peek`) and
     keeps of itself only the card the slider is in. */
  .set-body > :global(*),
  .set-head {
    transition: opacity 0.15s ease;
  }

  .set-page.peeking .set-head,
  .set-page.peeking .set-body > :global(:not(.peek-keep)) {
    opacity: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .set-body > :global(*),
    .set-head {
      transition: none;
    }
  }
</style>
