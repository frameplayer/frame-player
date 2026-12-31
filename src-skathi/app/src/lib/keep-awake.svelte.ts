/**
 * The display stays on while a film plays in the window: mpv keeps it on for its own windows only,
 * and here it draws into the page. Only once the tracks say there is a picture, which a link's
 * address does not tell; not on pause, a sound file, the start screen, a minimized window or a film
 * a television plays.
 *
 * While a television plays, the machine stays awake instead, whatever the window does: the file is
 * read from here. The display may go dark.
 */
import { holdDisplay, holdSystem, onWindowSeen, windowSeen } from '$host/awake';

import { AwakeKeeper, CastHold } from './keep-awake';
import { cast } from './cast.svelte';
import { demo } from './demo.svelte';
import { hasPicture, player } from './player.svelte';

export function initKeepAwake() {
  const keeper = new AwakeKeeper(holdDisplay);
  let seen = $state(windowSeen());
  const wanted = $derived(seen && player.hasFile && !player.paused && !cast.remote && !demo.on && hasPicture(player));

  $effect(() => onWindowSeen(() => (seen = windowSeen())));
  $effect(() => {
    keeper.want(wanted);
  });
  $effect(() => () => keeper.want(false));

  const session = new CastHold(new AwakeKeeper((onGone) => holdSystem('Casting to a TV', onGone)));
  $effect(() => session.follow(cast.active, cast.paused));
  $effect(() => () => session.follow(false, false));
}
