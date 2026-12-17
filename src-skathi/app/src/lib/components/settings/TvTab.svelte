<script lang="ts">
  /// Settings → Casting: the cache casting keeps for files a television cannot
  /// play as they are, the conversions allowed without asking
  /// (`convert-memory.ts`), and the server a room of "watching together" goes
  /// through.
  import { castCacheSize, castClearCache } from '$host/cast';

  import SetField from '$lib/components/settings/SetField.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import { DEFAULT_RELAY, relayUrl, setRelayUrl } from '$lib/sync/wire.svelte';
  import { t } from '$lib/i18n.svelte';
  import {
    castCacheCapGb,
    convertKind,
    forgetConversions,
    loadAllowances,
    setCastCacheCapGb,
    type ConvertAllowance,
  } from '$lib/cast.svelte';
  import { showOsd } from '$lib/osd.svelte';
  import { fmtSize } from '$lib/units';

  interface Props {
    /// The cache's size on disk, as last read. The dialog's rather than this
    /// tab's, so a second visit shows the last answer while it asks again.
    castCacheBytes: number | null;
  }

  let { castCacheBytes = $bindable() }: Props = $props();

  // ---- The TV (casting) tab ----
  let castCapVal = $state(castCacheCapGb());
  const CAST_CAP_CHOICES = [0, 5, 20, 50];


  function setCastCapHere(gb: number) {
    castCapVal = gb;
    setCastCacheCapGb(gb);
  }

  async function refreshCastCacheSize() {
    castCacheBytes = await castCacheSize().catch(() => null);
  }

  // This tab is mounted only while it is showing, so mounting is the visit.
  $effect(() => {
    void refreshCastCacheSize();
  });

  // ---- Conversions allowed without asking ----
  let allowed = $state<ConvertAllowance[]>(loadAllowances());

  function allowedLine(entry: ConvertAllowance): string {
    const device = entry.name || entry.model;
    if (entry.scope === 'device') return t('cast.convert_allowed_row_device', { device });
    return t('cast.convert_allowed_row', { device, kind: convertKind(entry) ?? '' });
  }

  function forgetAllowedHere() {
    forgetConversions();
    allowed = loadAllowances();
    showOsd(t('cast.convert_allowed_forgotten'));
  }

  async function clearCastCacheHere() {
    const freed = await castClearCache().catch(() => 0);
    showOsd(t('cast.cache_cleared', { size: fmtSize(freed) }));
    void refreshCastCacheSize();
  }

  // ---- Watching together ----
  // Written when the field is left rather than on every keystroke: a half-typed host is a
  // host, and storing it means the room dialog would try to open it if the
  // viewer left the sheet without blurring the field.
  let relayVal = $state(relayUrl());

  function saveRelay(next: string) {
    setRelayUrl(next);
    // Read back rather than kept: `setRelayUrl` trims and drops a trailing
    // slash, and an empty entry falls back to the default — so the field has to
    // show what will actually be used, not what was typed.
    relayVal = relayUrl();
  }
</script>

<div class="set-group">{t('sec.cast')}</div>
<div class="set-panel">
  <SettingRow id="cast.set_cache" hint={t('cast.cache_hint')}>
    {#snippet more()}
      {#if castCacheBytes !== null}
        <div class="setting-hint">{t('cast.cache_size', { size: fmtSize(castCacheBytes) })}</div>
      {/if}
    {/snippet}
    {#snippet below()}
      <div class="cache-foot">
        <button class="btn-danger" onclick={() => void clearCastCacheHere()}>
          {t('cast.cache_clear')}
        </button>
      </div>
    {/snippet}
    <div class="segmented">
      {#each CAST_CAP_CHOICES as cap (cap)}
        <button
          class="segopt"
          class:sel={castCapVal === cap}
          onclick={() => setCastCapHere(cap)}
        >
          {cap === 0 ? t('cast.cache_none') : t('cast.cap_gb', { n: cap })}
        </button>
      {/each}
    </div>
  </SettingRow>
  <SettingRow id="cast.set_convert_allowed" hint={t('cast.convert_allowed_hint')}>
    {#snippet more()}
      {#if allowed.length === 0}
        <div class="setting-hint">{t('cast.convert_allowed_none')}</div>
      {:else}
        {#each allowed as entry, i (i)}
          <div class="setting-hint">{allowedLine(entry)}</div>
        {/each}
      {/if}
    {/snippet}
    {#snippet below()}
      <div class="cache-foot">
        <button class="btn-danger" disabled={allowed.length === 0} onclick={forgetAllowedHere}>
          {t('cast.convert_allowed_forget')}
        </button>
      </div>
    {/snippet}
  </SettingRow>
</div>

<div class="set-group">{t('sec.together')}</div>
<div class="set-panel">
  <!-- Watching together needs a server both ends agree on, and this is where
       it lives rather than in the room dialog: practically nobody runs their
       own, so a field on the way into every room was asking a question with
       one answer. The room dialog points here when the address turns out to
       be wrong, which is the only moment it matters.

       Beside casting rather than under the history: both are watching on
       another screen than this one, and the history tab is one story of what
       is remembered and erasing it.

       Empty means the default — `setRelayUrl` removes the key rather than
       storing a blank — so the placeholder is the address itself and
       clearing the field restores it instead of turning the feature off. -->
  <SettingRow id="sync.relay_label" hint={t('sync.relay_hint')}>
    <SetField
      value={relayVal}
      placeholder={DEFAULT_RELAY}
      label={t('sync.relay_label')}
      onsave={saveRelay}
    />
  </SettingRow>
</div>

<style>
  .cache-foot {
    display: flex;
  }
</style>
