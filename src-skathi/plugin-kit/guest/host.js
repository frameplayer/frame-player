// The plugin's module as the player calls it: `fpStart`, `fpMount`, … are what `attach` returns, and the
// entry the build writes exports them. The plugin's own module never sees these.
import { flushSync, mount, unmount } from 'svelte';
import renderer, { Surface } from './renderer.js';
import Root from './Root.svelte';
import { log } from './index.js';
import { fitted } from './season.js';
import { world } from './state.svelte.js';

const post = (message, transfer) => globalThis.postMessage(message, transfer);

function componentFor(plugin, target) {
  if (target.kind === 'section') {
    const own = plugin.sections;
    return typeof own === 'function' ? own : own?.[target.id];
  }
  return target.kind === 'settings' ? plugin.settings : target.kind === 'search' ? plugin.search : undefined;
}

export function attach(plugin) {
  /** @type {Map<number, { surface: Surface, app: object | null }>} */
  const surfaces = new Map();

  function report(error, surface, fatal = false) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? String(error.stack ?? '') : '';
    log.error(stack.includes(message) ? stack : `${message}\n${stack}`);
    if (surface !== undefined) post({ t: 'error', s: surface, message, stack, fatal });
  }

  function settled(result, surface) {
    if (result && typeof result.then === 'function') result.then(undefined, (error) => report(error, surface));
  }

  /** Svelte's `unmount` settles after the outros, and rejects when an `onDestroy` threw: that is the plugin's error. */
  function end(entry) {
    const done = entry.app ? unmount(entry.app) : undefined;
    entry.app = null;
    return Promise.resolve(done).then(undefined, (error) => report(error));
  }

  globalThis.onmessage = ({ data }) => {
    if (data?.t !== 'ev') return;
    const entry = surfaces.get(data.s);
    if (!entry) return;
    try {
      const results = entry.surface.dispatch(data.n, data.e, data.v ?? {}, data.r);
      if (results) for (const result of results) settled(result, data.s);
    } catch (error) {
      report(error, data.s);
    }
    // The answer goes out with this task and not a microtask later, in one batch.
    try {
      flushSync();
    } catch (error) {
      report(error, data.s);
    }
    entry.surface.writer.flush();
  };

  return {
    async fpStart(init) {
      Object.assign(world, init);
      await plugin.start?.();
      return {
        sections: typeof plugin.sections === 'function' || Object.keys(plugin.sections ?? {}).length > 0,
        settings: !!plugin.settings,
        search: !!plugin.search,
        open: !!plugin.open,
        playback: !!plugin.playback,
      };
    },

    fpMount(id, target) {
      if (surfaces.has(id)) throw new Error(`surface ${id} is already drawn`);
      const component = componentFor(plugin, target);
      if (!component) throw new Error(`the plugin has nothing to draw for ${target.kind} ${target.id ?? ''}`.trim());
      const surface = new Surface(id, (buffer) => post({ t: 'ops', s: id, b: buffer }, [buffer]));
      const entry = { surface, app: null };
      surfaces.set(id, entry);
      const view = {
        title: (text) => post({ t: 'title', s: id, title: String(text) }),
        busy: (on) => post({ t: 'busy', s: id, busy: !!on }),
      };
      const { kind, id: section, route, query } = target;
      entry.app = mount(Root, {
        target: surface.root,
        renderer,
        props: { component, props: { kind, section, route, query }, view, onerror: (error) => report(error, id, true) },
      });
      flushSync();
      surface.writer.flush();
    },

    async fpUnmount(id) {
      const entry = surfaces.get(id);
      if (!entry) return;
      // First, so that what the unmounting writes is not sent: the page has let go of the surface.
      surfaces.delete(id);
      entry.surface.writer.close();
      const done = end(entry);
      flushSync();
      await done;
    },

    async fpOpen(request) {
      if (!plugin.open) throw new Error('the plugin does not open films by their key');
      // The film it answers with (`Plugin.open`) is the player's to play, under the key it asked for. A
      // plugin that has played it itself answers nothing.
      return fitted(await plugin.open(request), request.key) ?? undefined;
    },

    /** Settles when the plugin is done with it: the player waits a moment for the last one before it quits. */
    async fpPlayback(event) {
      try {
        await plugin.playback?.(event);
      } catch (error) {
        report(error);
      }
    },

    fpLocale(locale, strings) {
      world.locale = locale;
      world.strings = strings;
    },
  };
}
