<script lang="ts">
  /// "Send the film to the room?" and "Take the film from …?".
  ///
  /// Asked for every share, on both sides, and nothing is read, announced or connected before the yes
  /// (`sync/share.svelte.ts`). Both say what the other people will see and what whoever runs the room
  /// server could: the player takes the server's word for who is who. Closing it in any way is a no,
  /// and there is no "do not ask again".
  import { untrack } from 'svelte';
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { formatTime } from '$lib/format';
  import { joinList, t } from '$lib/i18n.svelte';
  import { parts } from '$lib/parts';
  import { sync, takeShared } from '$lib/sync/apply.svelte';
  import { restated, sameContent } from '$lib/sync/content';
  import { needOf } from '$lib/sync/share-rows';
  import { shownTitle } from '$lib/sync/share-words';
  import { audience, confirmSend, proxied, refuseTake, share } from '$lib/sync/share.svelte';
  import { wire } from '$lib/sync/wire.svelte';
  import { fmtRate, fmtSize } from '$lib/units';

  let { side }: { side: 'send' | 'take' } = $props();
  const sending = untrack(() => side === 'send');

  const film = $derived.by(() => {
    if (!sending) return share.offered?.film ?? null;
    const c = wire.timeline.content;
    return c?.kind === 'file' ? c : null;
  });
  const people = $derived(audience().map((m) => m.name || t('sync.anon')));
  const from = $derived(wire.members.find((m) => m.id === share.offered?.from)?.name || t('sync.anon'));
  const need = $derived(film ? needOf(film) * 1e6 : 0);
  const blocked = $derived(proxied());

  /// Never on by itself.
  let mayShare = $state(false);
  // Said of one film: another one the room moves to meanwhile is another question.
  const asked = untrack(() => film);
  $effect(() => {
    if (sending && !sameContent(asked, film) && !restated(asked, film)) share.dialog = null;
  });

  function close() {
    if (sending) share.dialog = null;
    else refuseTake();
  }
</script>

{#if film}
  <Dialog title={sending ? t('share.send_title') : t('share.take_title', { name: from })} variant="link" onclose={close}>
    <div class="share-film">
      <span class="share-name">{shownTitle(film)}</span>
      <span class="share-meta"><Parts line={parts(fmtSize(film.size || share.offered?.size || 0), film.duration ? formatTime(film.duration) : null)} /></span>
    </div>
    {#if blocked}
      <div class="note bad"><Glyph name="warn" />{t('share.proxy')}</div>
    {:else if sending}
      <ul class="share-facts">
        <li>{people.length ? t('share.send_to', { names: joinList(people) }) : t('share.send_nobody')}</li>
        <li>{t('share.send_direct')}</li>
        <li>{t('share.send_keep')}</li>
        {#if need}<li>{people.length > 1 ? t('share.send_need_all', { each: fmtRate(need), all: fmtRate(need * people.length) }) : t('share.send_need', { each: fmtRate(need) })}</li>{/if}
      </ul>
      <div class="note wait"><Glyph name="warn" />{t('share.trust')}</div>
      <div class="share-right">
        <button
          class="switch"
          class:on={mayShare}
          role="switch"
          aria-checked={mayShare}
          aria-label={t('share.send_right')}
          onclick={() => (mayShare = !mayShare)}
        ><span class="switch-knob"></span></button>
        <span>{t('share.send_right')}</span>
      </div>
    {:else}
      <ul class="share-facts">
        <li>{t('share.take_plays')}</li>
        <li>{t('share.take_seen')}</li>
        <li>{t('share.take_disk', { size: fmtSize(share.offered?.size ?? 0) })}</li>
      </ul>
      <div class="note wait"><Glyph name="warn" />{t('share.trust')}</div>
    {/if}
    {#snippet footer()}
      <button class="btn-fill" onclick={close}>{t(sending ? 'share.cancel' : 'share.take_no')}</button>
      <span class="dlg-space"></span>
      {#if sending}
        <button class="btn-outline" disabled={!mayShare || blocked || !people.length} onclick={() => void confirmSend(sync.match === 'exact')}>
          {t('share.send_yes', { count: people.length })}
        </button>
      {:else}
        <button class="btn-outline" disabled={blocked} onclick={() => void takeShared()}>{t('share.take_yes')}</button>
      {/if}
    {/snippet}
  </Dialog>
{/if}

<style>
  .share-film {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-bottom: 12px;
    padding: 10px 12px;
    border-radius: var(--r1);
    background: var(--card);
  }

  .share-name {
    color: var(--fg);
    font-size: 14px;
    overflow-wrap: anywhere;
  }

  .share-meta {
    color: var(--fg3);
    font-size: 12.5px;
  }

  .share-facts {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0 0 14px;
    padding: 0;
    list-style: none;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
  }

  .share-right {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
    color: var(--fg);
    font-size: 13.5px;
  }
</style>
