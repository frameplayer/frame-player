import { definePlugin } from '@frameplayer/plugin';
import { ask, play } from './archive.js';
import Archive from './sections/archive.svelte';

export default definePlugin({
  sections: { archive: Archive },

  // A film from the history, which keeps its key and not its address.
  open: async ({ key }) => play(await ask(`/films/${encodeURIComponent(key)}`)),
});
