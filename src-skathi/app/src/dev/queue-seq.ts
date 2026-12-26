// The `queue:` steps of FPUI_GLASS_SEQ: the queue and the saved playlists driven through the functions their
// buttons call, and read back in `[queue]` lines. `add` takes no comma and no `@`, as every step of the sequence.
import { tick } from 'svelte';

import { overlays } from '$lib/overlays.svelte';
import { advance, openEntry } from '$lib/playback.svelte';
import { player } from '$lib/player.svelte';
import { playlist } from '$lib/playlist.svelte';
import { addToQueue, playPlaylist, saveQueueAs } from '$lib/queue-mix.svelte';
import { savedPlaylists } from '$lib/saved-playlists.svelte';

export async function queueStep(step: string, at: string) {
  const eq = step.indexOf('=');
  const name = eq < 0 ? step : step.slice(0, eq);
  const value = eq < 0 ? '' : step.slice(eq + 1);
  if (name === 'add') await addToQueue(value.split('|').map((src) => ({ src })));
  else if (name === 'save') saveQueueAs(value);
  else if (name === 'play') {
    const list = savedPlaylists()[Number(value) - 1];
    if (list) await playPlaylist(list.id);
    else console.log(`[queue] play ${value}: no such playlist`);
  } else if (name === 'next') advance(1);
  else if (name === 'prev') advance(-1);
  else if (name === 'entry') {
    const entry = playlist.all[Number(value) - 1];
    if (entry) openEntry(entry);
    else console.log(`[queue] entry ${value}: no such entry`);
  } else if (name === 'log') {
    const line = (e: { path: string; index: number }) => `${e.index === player.playlistPos ? '>' : ''}${e.index}:${e.path.split('/').slice(-2).join('/').slice(0, 60)}`;
    console.log(
      `[queue] t=${Math.round(Number(at))} before ${playlist.before.length} mpv ${playlist.entries.length} after ${playlist.after.length} | ${playlist.all.map(line).join(' | ')}` +
        ` | plays ${(player.filePath ?? '-').split('/').slice(-1)[0]} at ${player.timePos.toFixed(1)}${player.paused ? ' paused' : ''} | lists ${savedPlaylists().map((l) => `${l.name}:${l.items.length}@${l.at}`).join(',') || '-'}`,
    );
  } else if (name === 'drop') {
    // Files over the open queue, and gone again: the panel is as tall meanwhile (`overQueue`).
    const box = () => document.querySelector('.menu.queue')?.getBoundingClientRect().height;
    const was = box();
    overlays.queueDrop = true;
    await tick();
    await new Promise((r) => setTimeout(r, 300));
    console.log(`[queue] drop height ${was} -> ${box()}`);
    overlays.queueDrop = false;
  } else console.log(`[queue] unknown step ${step}`);
}
