<script>
  let address = $state('');
  let error = $state('');
  let sent = $state(null);
  let tab = $state('one');
  let more = $state(true);
  function submit(e) {
    if (!e.values.address.startsWith('https://')) return void (error = 'The address begins with https://');
    error = '';
    sent = e.values;
    address = '';
  }
</script>

<fp-tabs label="Parts" value={tab} choices={[{ value: 'one', label: 'One' }, { value: 'two', label: 'Two' }]} onchange={(e) => (tab = e.value)}>
  {#if tab === 'one'}
    <fp-form label="Sign in" {error} onsubmit={submit}>
      <fp-stack narrow>
        <fp-input label="Address" name="address" value={address} oninput={(e) => (address = e.value.trim())} error={error || undefined} />
        <fp-input label="Password" name="password" kind="password" />
        <fp-select label="Quality" name="quality" value="high" choices={[{ value: 'high', label: 'High' }, { value: 'low', label: 'Low' }]} />
        <fp-switch label="More" name="more" checked={more} onchange={(e) => (more = e.checked)} />
        {#if more}<fp-text tone="muted" size="s" lines={2}>More it is</fp-text>{/if}
        <fp-button submit kind="primary">Sign in</fp-button>
      </fp-stack>
    </fp-form>
  {:else}
    <fp-progress value={0.25} label="Copying" /><fp-divider /><fp-spinner label="Loading" />
  {/if}
</fp-tabs>
{#if sent}<fp-text>Sent: {sent.address}, {sent.quality}, {sent.more}</fp-text>{/if}
