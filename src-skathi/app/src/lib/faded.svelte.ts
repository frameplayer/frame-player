import { untrack } from 'svelte';

import { chrome } from './chrome.svelte';
import { fadeOffMs } from './chrome-fade';

/// `hidden()`, once the fade that follows it is over: for taking a faded-out surface off the page
/// (`visibility: hidden`).
///
/// A layer at zero opacity is still repainted, and WebKit's GPU process holds ~200 MB for as long
/// as anything repaints, against 16 MB with the bars hidden. A timer and not a delayed `visibility`
/// transition: in a window whose app is not frontmost WebKit hangs such a transition at 0, and the
/// `opacity` beside it.
///
/// Call during a component's initialization: it owns an effect.
export function faded(hidden: () => boolean) {
  const state = $state({ on: false });
  $effect(() => {
    if (!hidden()) {
      state.on = false;
      return;
    }
    // A little more than the bars' own fade, so the switch lands after its last frame.
    const timer = setTimeout(() => (state.on = true), fadeOffMs(untrack(() => chrome.fadeMs)));
    return () => clearTimeout(timer);
  });
  return state;
}
