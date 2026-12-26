<script lang="ts">
  /// Settings → History: what is remembered of what was watched, and erasing it.
  import { t } from '$lib/i18n.svelte';
  import {
    addAllowedFolder,
    addExcludedFolder,
    allowedFolders,
    clearHistory,
    clearRecent,
    history,
    linkPostersOn,
    removeAllowedFolder,
    removeExcludedFolder,
    toggleAllowLinks,
    toggleHistory,
    toggleLinkPosters,
    whitelistOn,
  } from '$lib/history.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import FolderList from '$lib/components/settings/FolderList.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
</script>

<div class="set-group">{t('sec.history')}</div>
<div class="set-panel">
  <SwitchRow
    id="set.history"
    hint={t('set.history_hint')}
    on={history.prefs.enabled}
    onclick={toggleHistory}
  />

  <!-- The whitelist before the blacklist: it decides first (privacy.ts), and an excluded folder
       then applies inside an allowed one. Dimmed together with disabled history, as the
       exclusions are: when nothing is written, neither list affects anything. -->
  <SettingRow id="set.allowed" hint={t('set.allowed_hint')} muted={!history.prefs.enabled}>
    {#snippet below()}
      <FolderList
        dirs={allowedFolders()}
        empty={t('set.allowed_empty')}
        removeLabel={t('set.allowed_remove')}
        addLabel={t('set.allowed_add')}
        disabled={!history.prefs.enabled}
        add={addAllowedFolder}
        remove={removeAllowedFolder}
      />
    {/snippet}
  </SettingRow>

  <!-- Meaningful only with a whitelist (without one a link is remembered like anything else), so
       dimmed without one rather than hidden: the settings search finds every row it lists, and a
       row that is not there would be a result that leads nowhere. -->
  <SwitchRow
    id="set.allow_links"
    hint={t('set.allow_links_hint')}
    on={history.prefs.allowLinks === true}
    muted={!history.prefs.enabled || !whitelistOn()}
    disabled={!history.prefs.enabled || !whitelistOn()}
    onclick={() => void toggleAllowLinks()}
  />

  <SettingRow id="set.excluded" hint={t('set.excluded_hint')} muted={!history.prefs.enabled}>
    {#snippet below()}
      <FolderList
        dirs={history.prefs.excluded}
        empty={t('set.excluded_empty')}
        removeLabel={t('set.excluded_remove')}
        addLabel={t('set.excluded_add')}
        disabled={!history.prefs.enabled}
        add={addExcludedFolder}
        remove={removeExcludedFolder}
      />
    {/snippet}
  </SettingRow>

  <!-- Muted with the history, like the exclusions above: with nothing
       written there is no card to put a frame on. -->
  <SwitchRow
    id="set.link_posters"
    hint={t('set.link_posters_hint')}
    on={linkPostersOn()}
    muted={!history.prefs.enabled}
    disabled={!history.prefs.enabled}
    onclick={() => void toggleLinkPosters()}
  />
</div>

<div class="set-group">{t('sec.clear')}</div>
<div class="set-panel">
  <SettingRow id="set.clear_recent" hint={t('set.clear_recent_hint')}>
    <button class="btn-outline btn-sm" onclick={clearRecent}>{t('set.clear_recent_btn')}</button>
  </SettingRow>
  <SettingRow id="set.clear" hint={t('set.clear_hint')}>
    <button class="btn-danger" onclick={() => void clearHistory()}>{t('set.clear_btn')}</button>
  </SettingRow>
</div>
