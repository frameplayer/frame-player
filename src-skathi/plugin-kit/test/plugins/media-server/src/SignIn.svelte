<script lang="ts">
  import { t } from '@frameplayer/plugin';
  import { server, SignedOut } from './server.svelte';

  type Sent = { values: Record<string, string | boolean> };

  let busy = $state(false);
  // Of the sign-in that set `busy`: another address is another form, which does not wait for this one's answer.
  let attempt = 0;
  let error = $state('');
  let wrongAddress = $state('');

  async function connect({ values }: Sent) {
    wrongAddress = '';
    try {
      await server.connect(String(values.address).trim());
    } catch {
      // Not an address, or not one the player can let a plugin reach.
      wrongAddress = t('signin.address_wrong');
    }
  }

  async function signIn({ values }: Sent) {
    error = '';
    busy = true;
    const mine = ++attempt;
    try {
      await server.signIn(String(values.name), String(values.password));
    } catch (e) {
      if (mine === attempt) error = e instanceof SignedOut ? t('signin.refused') : t('signin.unreachable');
    } finally {
      if (mine === attempt) busy = false;
    }
  }

  function another() {
    attempt++;
    busy = false;
    error = '';
    void server.forgetAddress();
  }
</script>

<fp-stack narrow>
  {#if server.address}
    <fp-heading>{t('signin.title2')}</fp-heading>
    <fp-text tone="muted">{server.address}</fp-text>
    <fp-form label={t('signin.title2')} {busy} {error} onsubmit={signIn}>
      <fp-input name="name" label={t('signin.name')} autofocus />
      <fp-input name="password" label={t('signin.password')} kind="password" />
      <fp-row>
        <fp-button submit kind="primary" {busy}>{t('signin.go')}</fp-button>
        <fp-button kind="quiet" onpress={another}>{t('signin.change')}</fp-button>
      </fp-row>
    </fp-form>
  {:else}
    <fp-heading>{t('signin.title')}</fp-heading>
    <fp-text tone="muted">{t('signin.text')}</fp-text>
    <fp-form label={t('signin.title')} onsubmit={connect}>
      <fp-input name="address" label={t('signin.address')} kind="url" placeholder="http://192.168.1.10:47811" error={wrongAddress} autofocus />
      <fp-row><fp-button submit kind="primary">{t('signin.next')}</fp-button></fp-row>
    </fp-form>
  {/if}
</fp-stack>
