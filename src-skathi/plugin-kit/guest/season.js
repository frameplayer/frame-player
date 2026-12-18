// How much of a film's season the player is sent.
import { world } from './state.svelte.js';

/** How long a season a player before long seasons takes: one that takes a longer one says so (`world.episodes`). */
const EPISODES = 300;

/**
 * The film with no more of its season than this player takes: the part around the film itself, whose neighbours
 * bring theirs when they are opened.
 */
export function fitted(film, key = film?.key) {
  const list = film?.episodes;
  const most = world.episodes ?? EPISODES;
  if (!Array.isArray(list) || list.length <= most) return film;
  const at = list.findIndex((e) => e?.key === key);
  const from = Math.max(0, Math.min(at - Math.floor(most / 2), list.length - most));
  return { ...film, episodes: list.slice(from, from + most) };
}
