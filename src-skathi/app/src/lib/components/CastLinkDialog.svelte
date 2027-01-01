<script lang="ts">
  /// How well the film reaches the television, stretch by stretch: the internet (a torrent still downloading), this
  /// computer to the router, and on to the television. Every figure is read off the film's own traffic, so looking costs
  /// the network nothing but three small questions to the router.
  import Dialog from '$lib/components/Dialog.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import { cast, castLink, castLinkLine, nearLevel, swarmLevel, tvLevel, type LinkLevel } from '$lib/cast.svelte';
  import { t } from '$lib/i18n.svelte';
  import type { Part } from '$lib/parts';
  import { torrent } from '$lib/torrent.svelte';
  import { fmtRate } from '$lib/units';

  /// A glyph of its own for each level, so the state is not the color's alone.
  const MARK = { ok: 'check', warn: 'warn', bad: 'cross', unknown: 'clock' } as const;
  const WORD = { ok: 'cast.link_ok', warn: 'cast.link_edge', bad: 'cast.link_bad', unknown: 'cast.link_unknown' } as const;

  const need = $derived(castLink.need);
  const totals = $derived(castLink.totals);
  const near = $derived(castLink.near);

  interface Stretch {
    name: string;
    level: LinkLevel;
    /// Null before the first answer.
    facts: Part[] | null;
  }

  const stretches = $derived.by((): Stretch[] => {
    const rows: Stretch[] = [];
    const swarm = torrent.status;
    if (castLink.swarm && swarm && swarm.file_done < swarm.file_size) {
      const rate = swarm.down_bps * 8;
      rows.push({ name: t('cast.link_net'), level: swarmLevel(rate, need), facts: [fmtRate(rate), t('cast.link_peers', { count: swarm.peers })] });
    }
    rows.push({
      name: t('cast.link_near'),
      level: nearLevel(near, need),
      facts: near
        ? [
            near.wifi === null ? null : t(near.wifi ? 'cast.link_wifi' : 'cast.link_cable'),
            near.mbps === null ? null : t('info.mbps', { value: Math.round(near.mbps) }),
            near.rssi === null ? null : t('cast.link_signal', { value: near.rssi }),
            near.router_ms === null ? null : delay(near.router_ms),
          ]
        : null,
    });
    rows.push({
      name: t('cast.link_far'),
      level: tvLevel(totals, need, castLink.cause === 'network'),
      facts: totals
        ? [
            fmtRate(totals.rate),
            totals.easy >= 0.5 && !castLink.cause ? t('cast.link_full') : null,
            totals.rtt === null ? null : delay(totals.rtt),
            totals.resent >= 0.005 ? t('cast.link_resent', { value: (totals.resent * 100).toFixed(1) }) : null,
          ]
        : null,
    });
    return rows;
  });

  function delay(ms: number): string {
    return t('cast.link_delay', { value: Math.max(1, Math.round(ms)) });
  }

  const line = $derived(castLinkLine());
</script>

<Dialog
  title={t('cast.link')}
  sub={[cast.deviceName, need ? t('cast.link_need', { value: fmtRate(need) }) : null]}
  variant="diag"
  onclose={() => (castLink.open = false)}
>
  {#if line}<p class="link-why">{line}</p>{/if}
  <ul class="link-list">
    {#each stretches as row (row.name)}
      <li class="link-row {row.level}">
        <Glyph name={MARK[row.level]} size={17} />
        <span class="link-text">
          <span class="link-name">{row.name}</span>
          <span class="link-facts"><Parts line={row.facts ?? [t('cast.link_measuring')]} wrap /></span>
        </span>
        <span class="link-level">{t(WORD[row.level])}</span>
      </li>
    {/each}
  </ul>
  {#snippet footer()}
    <span class="dlg-note">{t('cast.link_hint')}</span>
  {/snippet}
</Dialog>

<style>
  .link-why {
    margin: 0 0 10px;
    color: var(--fg);
    font-size: 13px;
    line-height: 19px;
  }

  .link-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .link-row {
    display: flex;
    gap: 12px;
    padding: 8px 2px;
    color: var(--fg3);
  }

  .link-row > :global(.glyph) {
    flex: none;
    margin-top: 1px;
  }

  .link-row.ok > :global(.glyph) {
    color: var(--ok);
  }

  .link-row.warn > :global(.glyph) {
    color: var(--warn);
  }

  .link-row.bad > :global(.glyph) {
    color: var(--error);
  }

  .link-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .link-name {
    color: var(--fg);
    font-size: 13px;
    line-height: 18px;
    font-weight: 500;
  }

  .link-facts {
    color: var(--fg2);
    font-size: 12.5px;
    line-height: 17px;
  }

  .link-level {
    flex: none;
    color: var(--fg2);
    font-size: 12.5px;
    line-height: 18px;
  }
</style>
