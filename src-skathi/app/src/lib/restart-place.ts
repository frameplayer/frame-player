/**
 * Where the open film goes on after the player restarts itself (an update, another graphics card).
 */
import { cast } from './cast.svelte';
import { saveResumeSnapshot } from './history.svelte';
import { playback } from './playback.svelte';
import { player } from './player.svelte';

/**
 * The film as it plays now, on whichever machine: while a television plays it, mpv stands paused at the place it
 * was handed over from. Between two films of a cast's queue mpv has the next one already and the television the
 * last, whose place is not the next one's.
 */
export function keepPlaceForRestart(): void {
  const between = cast.remote && cast.following > 0;
  saveResumeSnapshot({ pos: between ? player.timePos : playback.position, paused: playback.paused });
}
