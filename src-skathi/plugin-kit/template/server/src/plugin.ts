import { definePlugin } from '@frameplayer/plugin';
import Films from './sections/films.svelte';
import { film, films, load } from './server';

export default definePlugin({
  sections: { films: Films },

  // A film from the history: its address, and the key, may have changed since.
  async open({ key, source }) {
    const server = await load();
    // Of a server they have since left.
    if (!server || server.id !== source) return;
    const found = (await films(server)).find((item) => item.id === key);
    return found && film(server, found);
  },
});
