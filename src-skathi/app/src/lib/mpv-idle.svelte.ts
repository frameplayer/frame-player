/**
 * mpv leaves while the start screen stands: the reactive half of
 * `player/idle.ts`. Nothing here polls: the effect arms one timer when the last
 * reason to keep mpv goes, and drops it when one comes back.
 */
import { unloadSwitch } from '$host/mpv';

import { cast } from './cast/state.svelte';
import { chrome } from './chrome.svelte';
import { demo } from './demo.svelte';
import { home } from './home.svelte';
import { onboarding } from './onboarding.svelte';
import { opening } from './open.svelte';
import { IS_MAC } from './platform';
import { overlays } from './overlays.svelte';
import { mpvIdle, unloadIn, unloadPlan, type UnloadPlan } from './player/idle';
import { player, playerWantedAt, unloadPlayer } from './player.svelte';
import { startScreen } from './start-screen.svelte';
import { sync } from './sync/apply.svelte';
import { torrent } from './torrent.svelte';

/// A minute: whoever is choosing the next film has it open by then and pays
/// nothing; whoever has left pays 15-60 ms more to mpv's first frame (measured),
/// which the page's own change to the film covers. The Windows host cannot do it yet
/// (`unload` in src/windows/app.rs).
const DEFAULT: UnloadPlan | null = IS_MAC ? { what: 'mpv', afterMs: 60_000 } : null;

/// Call during a component's initialization (a standing effect).
export function initMpvIdle() {
  const plan = unloadPlan(unloadSwitch(), DEFAULT);
  if (!plan) return;
  const idle = $derived(
    mpvIdle(player.ready, startScreen.showEmpty, {
      file: player.hasFile,
      opening: opening.busy,
      torrent: torrent.resolving || torrent.info !== null,
      choosing: opening.linkOpen || chrome.fileDialogOpen || home.dragging,
      onboarding: onboarding.active || demo.on,
      casting: cast.active || cast.closing > 0,
      settings: overlays.settings,
      room: sync.opening,
    }),
  );
  $effect(() => {
    if (!idle) return;
    let timer = setTimeout(function due() {
      const wait = onboarding.starting ? 1000 : unloadIn(performance.now(), playerWantedAt());
      if (wait > 0) timer = setTimeout(due, wait);
      else unloadPlayer(plan.what === 'context');
    }, plan.afterMs);
    return () => clearTimeout(timer);
  });
}
