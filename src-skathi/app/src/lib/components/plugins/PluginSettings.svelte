<script lang="ts">
  /// A plugin's own settings, inside its row of Settings → Plugins: the form the plugin answers
  /// `settings` with, drawn by the player.
  ///
  /// Only a plugin that is on is asked, and asking starts it: its settings usually say whether it
  /// is signed in, which only its own code knows. A press here is the viewer's gesture in that
  /// plugin's interface, as in its section.
  import { untrack } from 'svelte';

  import PluginViewBody from '$lib/components/plugins/PluginViewBody.svelte';
  import { showOsd } from '$lib/osd.svelte';
  import { columnsFor } from '$lib/plugins/layout';
  import { accessOf, ensureSession, noteGesture, pluginById } from '$lib/plugins/runtime.svelte';
  import { pluginSection, refreshPage, type Page } from '$lib/plugins/section.svelte';
  import { cleanResult, cleanView, initialValues, type ActionRef } from '$lib/plugins/views';

  let { id }: { id: string } = $props();

  /// The route actions from here are told with: a page of no section.
  const ROUTE = '@settings';

  const page = $state<Page>({ route: ROUTE, view: null, values: {}, loading: true, error: '', growing: false });
  let busy = $state<string | null>(null);
  let asked = 0;

  const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

  async function load() {
    const mine = ++asked;
    page.loading = true;
    page.error = '';
    try {
      const session = await ensureSession(id);
      const raw = await session.request('settings', {});
      if (mine !== asked) return;
      const plugin = pluginById(id);
      const view = plugin ? cleanView(accessOf(plugin), raw) : null;
      if (!view) throw new Error('the plugin answered with nothing to show');
      page.view = view;
      page.values = initialValues(view);
    } catch (e) {
      if (mine === asked) page.error = words(e);
    } finally {
      if (mine === asked) page.loading = false;
    }
  }

  async function act(action: ActionRef, key: string) {
    if (busy) return;
    noteGesture(id);
    busy = key;
    try {
      const session = await ensureSession(id);
      const raw = await session.request('action', { id: action.id, data: action.data, values: { ...page.values }, route: ROUTE, section: null });
      const plugin = pluginById(id);
      if (!plugin) return;
      const result = cleanResult(accessOf(plugin), raw);
      if (result.toast) showOsd(result.toast);
      if (result.view) {
        page.view = result.view;
        page.values = initialValues(result.view);
        page.error = '';
      } else if (result.refresh) {
        void load();
      }
      // What was done here (a sign-out) changes what the plugin's section shows, if it is up behind the settings.
      if (pluginSection.open?.plugin === id) refreshPage();
    } catch (e) {
      page.error = words(e);
    } finally {
      busy = null;
    }
  }

  /// What the plugin may reach, as one text: an address taken back in the row above this form,
  /// or allowed in the plugin's section, changes what the plugin says about itself.
  const reach = $derived(pluginById(id)?.origins.join('\n') ?? '');
  let shown: string | null = null;

  $effect(() => {
    const now = reach;
    untrack(() => {
      const first = shown === null;
      if (now === shown) return;
      shown = now;
      void load();
      // The section, if it is up behind the settings, shows the same change.
      if (!first && pluginSection.open?.plugin === id) refreshPage();
    });
  });
</script>

<div class="pset">
  <PluginViewBody
    {page}
    {busy}
    columns={columnsFor(0)}
    onfollow={(target, key) => target.action && void act(target.action, key)}
    onact={(action, key) => void act(action, key)}
    onreplace={() => {}}
    ongrow={() => {}}
    onretry={() => void load()}
  />
</div>

<style>
  .pset {
    padding-top: 4px;
  }

  /* In a row of the settings the form stands at the row's own edge, not in the middle of a sheet,
     and what it says and what it offers are one row: the words at the left, the buttons opposite
     them, as an address and its "Take back" are above. A field takes the whole width. */
  .pset :global(.pv-form) {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
    width: 100%;
    margin: 0;
  }

  .pset :global(.pv-form > .pv-text) {
    flex: 1 1 220px;
    min-width: 0;
  }

  .pset :global(.pv-form > .pv-buttons) {
    flex: none;
  }

  .pset :global(.pv-form > .pv-field),
  .pset :global(.pv-form > .pv-switch),
  .pset :global(.pv-form > .pv-chooser),
  .pset :global(.pv-form > .pv-code),
  .pset :global(.pv-form > .link-error) {
    flex: 1 1 100%;
  }

  .pset :global(.pv) {
    padding-bottom: 0;
  }
</style>
