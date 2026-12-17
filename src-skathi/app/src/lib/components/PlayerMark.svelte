<script lang="ts">
  /// This player's own icon, version 1's or version 2's, drawn here from the same mark the app icons
  /// are rendered from (`icons/icon-macos.svg`; version 1's `src-tauri/icons/icon-master-macos.svg`):
  /// the cards of onboarding's `from` step show it where another player shows its installed icon.
  let { version, size = 22 }: { version: 1 | 2; size?: number } = $props();
  const id = $props.id();
</script>

<svg width={size} height={size} viewBox="100 100 824 824" aria-hidden="true">
  <defs>
    <linearGradient id="{id}-tile" x1="0" y1="0" x2="0.75" y2="1">
      <stop offset="0" stop-color={version === 1 ? '#191a2e' : '#2a1c15'} />
      <stop offset="1" stop-color={version === 1 ? '#0d0d18' : '#0f0a09'} />
    </linearGradient>
    {#if version === 2}
      <linearGradient id="{id}-mark" gradientUnits="userSpaceOnUse" x1="3" y1="2" x2="20" y2="22">
        <stop offset="0" stop-color="#ffc46b" />
        <stop offset="0.5" stop-color="#f0843a" />
        <stop offset="1" stop-color="#d9501f" />
      </linearGradient>
    {/if}
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#{id}-tile)" />
  <g transform="translate(264.8,264.8) scale(20.6)">
    <path
      fill="none"
      stroke={version === 1 ? '#6366f1' : `url(#${id}-mark)`}
      stroke-width="2.4"
      stroke-linecap="round"
      d="M3.2 7.6V5.9c0-1.5 1.2-2.7 2.7-2.7h1.7M16.4 3.2h1.7c1.5 0 2.7 1.2 2.7 2.7v1.7M20.8 16.4v1.7c0 1.5-1.2 2.7-2.7 2.7h-1.7M7.6 20.8H5.9c-1.5 0-2.7-1.2-2.7-2.7v-1.7"
    />
    <path
      fill={version === 1 ? '#ffffff' : '#fff2dc'}
      stroke={version === 1 ? '#ffffff' : '#fff2dc'}
      stroke-width="1.6"
      stroke-linejoin="round"
      d="M10 9v6l5.4-3z"
    />
  </g>
</svg>
