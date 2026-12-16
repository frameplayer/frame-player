<script lang="ts">
  import { t } from '@frameplayer/plugin';
  import { server } from './server.svelte';
  import SignIn from './SignIn.svelte';
</script>

{#if server.signedIn}
  <fp-stack>
    <fp-row justify="between">
      <fp-stack gap="none">
        <fp-text strong>{server.name}</fp-text>
        <fp-text tone="faint" size="s">{server.address}</fp-text>
      </fp-stack>
      <fp-button kind="danger" onpress={() => server.signOut()}>{t('settings.sign_out')}</fp-button>
    </fp-row>
    <fp-divider />
    <fp-switch
      label={t('settings.hide_watched')}
      hint={t('settings.hide_watched_hint')}
      checked={server.hideWatched}
      onchange={(e) => server.setHideWatched(e.checked)}
    />
  </fp-stack>
{:else}
  <SignIn />
{/if}
