<script lang="ts">
  import AppMark from '../AppMark.svelte';
  import TmdbNote from '../TmdbNote.svelte';
  import { openUrl } from '$host/app';
  import { APP_NAME, isBeta } from '$lib/app-name';
  import { DISCORD_URL, REPO_URL, SITE_URL, supportUrl } from '$lib/links';
  import { locale, t } from '$lib/i18n.svelte';
  import { debugLog, setDebugLog } from '$lib/report.svelte';
  import { checkNow, installUpdate, offered, setAutoDownload, updater } from '$lib/updater.svelte';
  import { isGuestWindow } from '$lib/new-window.svelte';
  import { announce, setNewsEnabled } from '$lib/announce.svelte';
  import { activity, loadLastReport, setActivity } from '$lib/activity.svelte';
  import { crashEnable, crashEnabled } from '$host/catalog';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';

  interface Props {
    /// Raises the third-party notices, a layer above this sheet.
    onLicenses: () => void;
    /// Raises the issue report, a layer above this sheet like the notices.
    onReport: () => void;
    /// Read by the dialog when it opens, whichever tab that is on.
    appVersion: string | null;
    /// The Skathi that draws this sheet. The name is version 1's.
    webviewVersion: string | null;
  }

  let { onLicenses, onReport, appVersion, webviewVersion }: Props = $props();

  /// A click on an anchor would navigate the page itself, so it is handed to the system browser. The href stays for
  /// what it says on hover.
  function openLink(e: MouseEvent, url: string) {
    e.preventDefault();
    void openUrl(url).catch(() => {});
  }

  if (!isGuestWindow) void loadLastReport();

  let crash = $state(true);
  if (!isGuestWindow) void crashEnabled().then((on) => (crash = on));

  /// The check under way, its answer, or the release found by any check.
  const updateLine = $derived.by(() => {
    if (updater.checking) return t('set.update_checking');
    // A failed check is said even while a release found earlier keeps its button.
    if (updater.checked === 'failed') return t('set.update_check_failed');
    if (updater.available) return t('set.update_found', { version: updater.available.version });
    if (updater.checked === 'latest') return t('set.update_latest');
    return undefined;
  });
</script>

<div class="set-group">{t('sec.about')}</div>
<div class="set-panel about">
  <div class="about-top">
    <div class="about-head">
      <AppMark class="about-logo" />
      <div>
        <div class="about-name">{APP_NAME}{#if appVersion && isBeta(appVersion)}<span class="about-tag">{t('set.about_beta')}</span>{/if}</div>
        {#if appVersion}
          <div class="about-version">{t('set.about_version', { version: appVersion })}</div>
        {/if}
        {#if webviewVersion}
          <div class="about-version">{t('set.engine_foot', { version: webviewVersion })}</div>
        {/if}
      </div>
    </div>
    <div class="about-links">
      <a
        class="about-link"
        href={SITE_URL}
        data-tip={t('set.about_site_tip')}
        aria-label={t('set.about_site_tip')}
        onclick={(e) => openLink(e, SITE_URL)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" /></svg>
        frameplayer.app
      </a>
      <a
        class="about-link"
        href={REPO_URL}
        data-tip={t('set.about_github_tip')}
        aria-label={t('set.about_github_tip')}
        onclick={(e) => openLink(e, REPO_URL)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.9 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.9 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.2 4.9 18.2 5.2 18.2 5.2c.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3z" /></svg>
        GitHub
      </a>
      <a
        class="about-link"
        href={DISCORD_URL}
        data-tip={t('set.about_discord_tip')}
        aria-label={t('set.about_discord_tip')}
        onclick={(e) => openLink(e, DISCORD_URL)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" /></svg>
        Discord
      </a>
      <a
        class="about-link"
        href={supportUrl(locale())}
        data-tip={t('set.about_support_tip')}
        aria-label={t('set.about_support_tip')}
        onclick={(e) => openLink(e, supportUrl(locale()))}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="heart" d="M12 20.7s-7.6-4.6-9.4-9.5C1.4 7.9 3.6 4.4 7.1 4.4c2 0 3.6 1.1 4.9 2.9 1.3-1.8 2.9-2.9 4.9-2.9 3.5 0 5.7 3.5 4.5 6.8-1.8 4.9-9.4 9.5-9.4 9.5z" /></svg>
        {t('set.about_support')}
      </a>
    </div>
  </div>
  <!-- The same steps as the title bar's button: download, then restart. Not in a window another player opened: the
       update is that player's (the host refuses it here), and the switch would not be kept. -->
  {#if !isGuestWindow}
  <SettingRow id="set.update_check" hint={updateLine}>
    {#if updater.ready}
      <button class="btn-outline btn-sm" onclick={() => void installUpdate()}>{t('bar.update_restart')}</button>
    {:else if updater.percent !== null}
      <button class="btn-outline btn-sm" disabled>
        {updater.preparing ? t('bar.update_preparing') : t('bar.downloading', { percent: updater.percent })}
      </button>
    {:else if offered()}
      <button class="btn-outline btn-sm" onclick={() => void installUpdate()}>{t('set.update_get')}</button>
    {:else}
      <button class="btn-outline btn-sm" disabled={updater.checking} onclick={() => void checkNow()}>{t('set.update_check_btn')}</button>
    {/if}
  </SettingRow>
  <SwitchRow
    id="set.update_auto"
    hint={t('set.update_auto_hint')}
    on={updater.auto}
    onclick={() => setAutoDownload(!updater.auto)}
  />
  {/if}
  <!-- Off, the player makes no request for the feed at all (announce.svelte.ts). -->
  <SwitchRow id="set.news" hint={t('set.news_hint')} on={announce.enabled} onclick={() => setNewsEnabled(!announce.enabled)} />
  <!-- With the last report whole, as it was sent (activity.svelte.ts). A window another player opened reports nothing. -->
  {#if !isGuestWindow}
    <SwitchRow id="set.activity" hint={t('set.activity_hint')} on={activity.on} onclick={() => setActivity(!activity.on)}>
      {#snippet more()}
        <div class="last-report" data-selectable>
          {activity.last ? t('set.activity_last', { report: JSON.stringify(activity.last) }) : t('set.activity_none')}
        </div>
      {/snippet}
    </SwitchRow>
    <!-- The host's switch (crash.rs): after a press it shows what was kept. -->
    <SwitchRow id="set.crash" hint={t('set.crash_hint')} on={crash} onclick={() => void crashEnable(!crash).then((on) => (crash = on))} />
  {/if}
  <SettingRow id="lic.title" hint={t('set.licenses_foot')}>
    <button class="btn-outline btn-sm" onclick={onLicenses}>{t('set.licenses_open')}</button>
  </SettingRow>
  <!-- Always here, whether or not the catalog and the covers are on: it is what the player uses. -->
  <div class="about-tmdb"><TmdbNote /></div>
  <div class="about-databases">{t('skip.databases_notice')}</div>
</div>

<!-- Here as well as in the report itself: "turn it on, reproduce, collect" starts here. -->
<div class="set-group">{t('sec.report')}</div>
<div class="set-panel">
  <SwitchRow
    id="report.verbose"
    hint={t('report.verbose_hint')}
    on={debugLog.on}
    onclick={() => void setDebugLog(!debugLog.on)}
  />
  <SettingRow id="report.row" hint={t('report.foot')}>
    <button class="btn-outline btn-sm" onclick={onReport}>{t('report.open')}</button>
  </SettingRow>
</div>

<style>
  .last-report {
    margin-top: 6px;
    color: var(--fg3);
    font-size: 11px;
    line-height: 1.45;
    overflow-wrap: anywhere;
    user-select: text;
  }

  .about-tmdb {
    padding: 0 10px 12px;
  }

  /* The row above has its own padding; the note's margin is for a dialog's text. */
  .about-tmdb :global(.tmdb-note) {
    margin-top: 0;
  }

  .about-databases {
    padding: 0 10px 12px;
    color: var(--fg3);
    font-size: 11px;
    line-height: 1.45;
  }

  .about-top {
    padding: 14px 10px 4px;
  }

  .about-head {
    display: flex;
    align-items: center;
    gap: 16px;
  }

  .about-head :global(.about-logo) {
    width: 46px;
    height: 46px;
    flex: none;
  }

  /* A flex row: inline, the tag sits on the baseline with its box hanging under it. */
  .about-name {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--fg);
    font-size: 20px;
    font-weight: 600;
    line-height: 26px;
  }

  .about-tag {
    flex: none;
    height: 20px;
    padding: 0 7px;
    line-height: 20px;
    border-radius: 6px;
    background: rgba(var(--accent-rgb), 0.18);
    color: var(--accent-text);
    font-size: 12px;
    font-weight: 500;
  }

  .about-version {
    margin-top: 2px;
    color: var(--fg3);
    font-size: 13px;
  }

  .about-links {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 14px 0;
  }

  .about-link {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 30px;
    padding: 4px 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    transition:
      background 0.15s ease,
      border-color 0.15s ease,
      color 0.15s ease;
  }

  .about-link:hover {
    border-color: rgba(255, 255, 255, 0.3);
    background: var(--hover);
  }

  .about-link svg {
    width: 15px;
    height: 15px;
    flex: none;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
  }

  .about-link svg .fill {
    fill: currentColor;
    stroke: none;
  }

  /* The heart keeps its red whatever the link's own color does on hover. */
  .about-link svg .heart {
    fill: #f43f5e;
    stroke: none;
  }
</style>
