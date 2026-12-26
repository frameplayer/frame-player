<script lang="ts">
  /// The third-party notices, by name, with the license of each and its text one press away (`notices.ts`). LGPL-2.1
  /// section 6 asks that the notice *accompany the distribution*, which the bundled file does; this is the readable form,
  /// since on Windows a `.md` often has no handler to open it with.
  ///
  /// Read on mount: the file is large and opened rarely.
  import { tick } from 'svelte';
  import { thirdPartyNotices } from '$host/files';
  import { revealItemInDir } from '$host/app';
  import { resolveResource } from '$host/paths';

  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { IS_MAC } from '$lib/platform';
  import { t } from '$lib/i18n.svelte';
  import { findNotices, parseNotices, type Notice } from '$lib/notices';
  import { settingsAt, takeCarried } from '$lib/settings-place.svelte';

  interface Props {
    onclose: () => void;
  }

  let { onclose }: Props = $props();

  /// A narrower word finds the rest.
  const LIMIT = 80;

  let all = $state.raw<Notice[] | null>(null);
  let failed = $state(false);
  /// What the notices showed in the settings' window, when the settings have just left it for the sheet
  /// (`SettingsHost`), which makes a new dialog.
  const carried = takeCarried('noticesQuery', 'notice');
  let query = $state(carried?.noticesQuery ?? '');
  let shown = $state.raw<Notice | null>(null);

  $effect(() => {
    settingsAt.shows.noticesQuery = query;
    settingsAt.shows.notice = shown?.id ?? null;
  });
  let searchEl = $state<HTMLInputElement | undefined>();
  let bodyEl = $state<HTMLElement | undefined>();

  const list = $derived(all ? findNotices(all, query, LIMIT) : []);

  $effect(() => {
    void load();
  });

  async function load() {
    try {
      all = parseNotices(await thirdPartyNotices());
      if (carried?.notice) shown = all.find((n) => n.id === carried.notice) ?? null;
    } catch (e) {
      console.error('notices:', e);
      failed = true;
    }
    await tick();
    searchEl?.focus();
  }

  async function show(notice: Notice | null) {
    const from = shown;
    shown = notice;
    await tick();
    // The keyboard follows: to the way back, and back to the row it came from.
    const back = notice ? '.lic-back' : from ? `[data-notice="${CSS.escape(from.id)}"]` : null;
    if (back) bodyEl?.querySelector<HTMLElement>(back)?.focus();
  }

  function onSearchKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && query) {
      e.preventDefault();
      e.stopPropagation();
      query = '';
    } else if (e.key === 'Enter' && query && list[0]) {
      e.preventDefault();
      void show(list[0]);
    }
  }

  /// For somebody who wants to keep, print or diff the notices.
  async function reveal() {
    try {
      await revealItemInDir(await resolveResource('THIRD-PARTY-NOTICES.md'));
    } catch (e) {
      console.error('notices reveal:', e);
    }
  }
</script>

<Dialog title={t('lic.title')} scrollable {onclose}>
  <div class="lic" bind:this={bodyEl}>
    {#if shown}
      <button class="btn-quiet lic-back" onclick={() => void show(null)}>
        <Glyph name="back" size={14} />{t('ctx.back')}
      </button>
      <div class="lic-head">
        <span class="lic-name">{shown.name}</span>
        <span class="lic-id"><Parts line={[shown.version, shown.license]} /></span>
      </div>
      <pre class="lic-text" data-selectable>{shown.text}</pre>
    {:else if all}
      <p class="lic-intro">{t('lic.intro')}</p>
      <input
        class="link-input lic-search"
        type="text"
        spellcheck="false"
        autocapitalize="off"
        autocorrect="off"
        placeholder={t('lic.search')}
        aria-label={t('lic.search')}
        bind:this={searchEl}
        bind:value={query}
        onkeydown={onSearchKey}
      />
      {#each list as notice (notice.id)}
        <button class="lic-row" data-notice={notice.id} onclick={() => void show(notice)}>
          <span class="lic-name">{notice.name}</span>
          <span class="lic-id">{notice.license}</span>
          <span class="lic-go"><Glyph name="next" size={14} /></span>
        </button>
      {:else}
        <p class="lic-intro">{t('lic.none')}</p>
      {/each}
    {:else if failed}
      <p class="lic-intro">{t('lic.failed')}</p>
    {:else}
      <p class="lic-intro">{t('lic.loading')}</p>
    {/if}
  </div>
  {#snippet footer()}
    <span class="dlg-space"></span>
    <button class="btn-quiet" onclick={reveal}>
      {t(IS_MAC ? 'lic.reveal_mac' : 'lic.reveal_win')}
    </button>
  {/snippet}
</Dialog>

<style>
  .lic {
    display: flex;
    flex-direction: column;
  }

  .lic-intro {
    margin: 0 0 12px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--fg2);
  }

  .link-input.lic-search {
    margin: 0 0 6px;
  }

  .lic-row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 38px;
    padding: 4px 8px;
    border-bottom: 1px solid var(--line);
    text-align: left;
    cursor: pointer;
  }

  .lic-row:hover {
    background: var(--hover);
  }

  .lic-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
  }

  /* The license's own name is data and can be a sentence ("A WITH B OR C"). */
  .lic-id {
    flex: none;
    max-width: 55%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg3);
    font-size: 13px;
  }

  .lic-go {
    flex: none;
    color: var(--fg3);
  }

  button.lic-back {
    align-self: flex-start;
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: -8px;
    padding: 4px 10px 4px 8px;
  }

  .lic-head {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin: 6px 0 10px;
  }

  .lic-head .lic-name {
    font-size: 15px;
  }

  /* `pre-wrap` rather than `pre`: a license text is not guaranteed to be hard-wrapped. `overflow-wrap` catches the
     URLs. */
  .lic-text {
    margin: 0;
    padding: 12px;
    border-radius: var(--r2);
    background: rgba(0, 0, 0, 0.3);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.45;
    color: var(--fg2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    /* The page sets `user-select: none`, which every child inherits. */
    user-select: text;
    -webkit-user-select: text;
  }
</style>
