<script lang="ts">
  /// A list of folders in the settings: the ones the history is kept for, the ones it is not, and the ones the start screen
  /// shows (HistoryTab, LookTab).
  import Glyph from '$lib/components/start/Glyph.svelte';

  type Props = {
    dirs: string[];
    /// In place of an empty list: what no folder means.
    empty: string;
    removeLabel: string;
    addLabel: string;
    disabled?: boolean;
    add: () => unknown;
    remove: (dir: string) => unknown;
  };
  let { dirs, empty, removeLabel, addLabel, disabled = false, add, remove }: Props = $props();
</script>

<div class="folders">
  {#each dirs as dir (dir)}
    <div class="folder-row">
      <span class="folder-ico"><Glyph name="folder" size={15} /></span>
      <!-- `title` has the path whole. -->
      <span class="folder-path" title={dir}><bdi>{dir}</bdi></span>
      <button
        class="folder-remove"
        data-tip={removeLabel}
        aria-label={removeLabel}
        {disabled}
        onclick={() => void remove(dir)}
      >
        <!-- Round-capped ends must stay inside the viewBox, or they are clipped. -->
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M1.2 1.2l7.6 7.6M8.8 1.2l-7.6 7.6" />
        </svg>
      </button>
    </div>
  {:else}
    <div class="folders-empty">{empty}</div>
  {/each}
  <button class="folder-add" {disabled} onclick={() => void add()}>
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M8 3.5v9M3.5 8h9" />
    </svg>
    {addLabel}
  </button>
</div>

<style>
  .folders {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .folder-row {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px 8px 7px 10px;
    border-radius: var(--r1);
    background: var(--card);
  }

  .folder-ico {
    flex: none;
    color: var(--fg3);
  }

  .folder-path {
    flex: 1;
    min-width: 0;
    /* The tail is cut: Skathi has no `direction` to cut the start with. */
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13px;
  }

  .folder-remove {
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

  .folder-remove svg {
    width: 9px;
    height: 9px;
    fill: none;
    display: block;
  }

  .folder-row:hover .folder-remove {
    color: var(--fg);
  }

  .folder-remove:hover {
    background: var(--hover);
    color: var(--fg);
  }


  .folder-add {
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

  .folder-add svg {
    width: 14px;
    height: 14px;
    fill: none;
  }

  .folder-add:hover:not(:disabled) {
    border-color: var(--accent-hi);
    background: rgba(var(--accent-hi-rgb), 0.08);
    color: var(--fg);
  }

  .folder-add:disabled,
  .folder-remove:disabled {
    cursor: default;
  }

  .folder-remove:disabled:hover {
    background: transparent;
    color: var(--fg3);
  }
</style>
