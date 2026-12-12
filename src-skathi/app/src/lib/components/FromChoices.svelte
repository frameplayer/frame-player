<script lang="ts">
  /// Onboarding's `from` step: where the viewer comes from, as one card per player — version 1 where
  /// its data was found, the players this system has a preset for (those on this machine first, with
  /// the icon their own installation shows), and this player's own. A card is the preset itself,
  /// applied as it is picked (`chooseOrigin`): the Habits step after it is already set as that player
  /// has it. Version 1's card opens the import's switches; the import runs at the last step's button.
  ///
  /// A player that is not installed has no icon of its own here: no other player's artwork ships
  /// with this one, so its card shows the first letter of its name.
  import { untrack } from 'svelte';
  import ImportChoices from '$lib/components/ImportChoices.svelte';
  import { t } from '$lib/i18n.svelte';
  import { importV1 } from '$lib/import-v1.svelte';
  import { chooseOrigin, onboarding } from '$lib/onboarding.svelte';
  import { IS_MAC } from '$lib/platform';
  import { PLAYER_NAMES, cardOrder, type PresetId } from '$lib/presets';

  type Card = PresetId | 'v1';

  const cards = $derived(cardOrder(onboarding.found, IS_MAC ? 'mac' : 'win', onboarding.canImport));

  function found(card: Card) {
    return onboarding.found.find((f) => f.id === card);
  }

  /// Why the card is offered, or what the preset is like where nothing was found.
  function line(card: Card): string {
    if (card === 'v1') return t('onb.from_v1_found');
    const f = found(card);
    if (f?.opensVideo) return t('onb.from_opens');
    if (f?.installed) return t('onb.from_installed');
    return t(`onb.from_trait_${card}`);
  }

  // Version 1's values arrive after its store is read, and leave with its settings' switch: the card,
  // while chosen, follows both.
  $effect(() => {
    void importV1.data;
    void importV1.picked.settings;
    if (onboarding.origin === 'v1') untrack(() => chooseOrigin('v1'));
  });
</script>

<div class="fr">
  <div class="fr-cards" role="radiogroup" aria-label={t('onb.from_title')}>
    {#each cards as card (card)}
      {@const icon = card === 'v1' ? null : (found(card)?.icon ?? null)}
      <button
        class="fr-card"
        class:sel={onboarding.origin === card}
        role="radio"
        aria-checked={onboarding.origin === card}
        disabled={importV1.busy}
        onclick={() => chooseOrigin(card)}
      >
        {#if icon}
          <img class="fr-icon" src={icon} alt="" />
        {:else}
          <span class="fr-icon fr-letter" aria-hidden="true">{PLAYER_NAMES[card].slice(0, 1).toUpperCase()}</span>
        {/if}
        <span class="fr-text">
          <span class="fr-name">{PLAYER_NAMES[card]}</span>
          <span class="fr-line" class:found={card === 'v1' || !!found(card)}>{line(card)}</span>
        </span>
      </button>
    {/each}
  </div>
  {#if onboarding.origin === 'v1'}
    <ImportChoices compact />
  {:else}
    <p class="fr-note">{t('onb.from_note', { settings: t('set.title'), tab: t('set.tab_general') })}</p>
  {/if}
</div>

<style>
  .fr {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .fr-cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }

  .fr-card {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 6px 8px;
    background: var(--card);
    border: 1.5px solid var(--line);
    border-radius: var(--r1);
    color: var(--fg2);
    text-align: left;
    cursor: pointer;
  }

  .fr-card:hover {
    background: var(--card-hover);
  }

  .fr-card.sel {
    border-color: var(--accent-hi);
    color: var(--fg);
  }

  .fr-card:disabled {
    cursor: default;
  }

  .fr-icon {
    flex: none;
    width: 24px;
    height: 24px;
  }

  .fr-letter {
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    background: var(--line);
    color: var(--fg2);
    font-size: 12px;
    font-weight: 600;
  }

  .fr-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .fr-name {
    font-size: 13px;
    font-weight: 500;
    line-height: 17px;
  }

  .fr-card.sel .fr-name {
    font-weight: 600;
  }

  .fr-line {
    color: var(--fg3);
    font-size: 11.5px;
    line-height: 15px;
    overflow-wrap: anywhere;
  }

  .fr-line.found {
    color: var(--accent-text);
  }

  .fr-note {
    margin: 0;
    color: var(--fg3);
    font-size: 12px;
    line-height: 16px;
  }
</style>
