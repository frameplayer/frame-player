/**
 * The display stays on while a film plays in the window.
 *
 * mpv keeps it on for its own windows only, and here it draws into the page, so without this the display
 * dimmed and slept in the middle of a film nobody was touching the mouse of.
 *
 * Only once the tracks say there is a picture: a link to a song does not tell by its address.
 *
 * Not on pause, and not where there is nothing to watch: a sound file, the start screen, a minimized
 * window, or a film a television plays, where the system's own settings decide, as in version 1.
 */
import { holdDisplay, onWindowSeen, windowSeen } from '$host/awake';

import { AwakeKeeper } from './keep-awake';
import { cast } from './cast.svelte';
import { demo } from './demo.svelte';
import { hasPicture, player } from './player.svelte';

/// Started from the page's shell, as the other standing effects are.
export function initKeepAwake() {
  const keeper = new AwakeKeeper(holdDisplay);
  let seen = $state(windowSeen());
  const wanted = $derived(seen && player.hasFile && !player.paused && !cast.remote && !demo.on && hasPicture(player));

  $effect(() => onWindowSeen(() => (seen = windowSeen())));
  $effect(() => {
    keeper.want(wanted);
  });
  $effect(() => () => keeper.want(false));
}
