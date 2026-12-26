import { definePlugin } from '@frameplayer/plugin';
import Library from './sections/Library.svelte';
import Settings from './Settings.svelte';
import { server, type Item } from './server.svelte';

export default definePlugin({
  sections: { library: Library },
  search: Library,
  settings: Settings,
  start: () => server.load(),

  // A film from the history: its address may have changed since.
  async open({ key, source, variant }) {
    // Of a server they have since left.
    if (source !== server.id) return;
    const mine = server.session;
    // An episode comes with its season: the player's Next and Previous, and the next one at the end, ask `open` again.
    const [item, episodes] = await Promise.all([server.call<Item>(`/api/items/${key}`), server.season(key)]);
    // Or left, or signed out, while it answered: `film` would name the new one's address, or no token.
    if (source !== server.id || mine !== server.session) return;
    return { key, title: item.title, group: item.group, episodes, ...server.film(key, variant), resume: { position: item.position, updatedAt: item.watched } };
  },

  async playback(event) {
    // A film closed before it was under way has no place to tell of.
    if (event.source === server.id && event.position > 0 && ['progress', 'ended', 'stopped'].includes(event.type)) {
      await server.call('/api/progress', { method: 'POST', body: JSON.stringify({ id: event.key, position: event.position }) });
      // The page left behind the film shows where it was left, when the viewer comes back to it.
      if (event.type !== 'progress') server.progress++;
    }
  },
});
