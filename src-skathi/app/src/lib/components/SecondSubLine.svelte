<script lang="ts">
  /// The second subtitle's place, and the handle that moves it. mpv draws the line on its OSD (sublines.lua, see
  /// second-line.ts) and decides *what* is on screen and when (`secondary-sub-text`); here is the place sent to it and an
  /// invisible box over the line to drag it by. Mounted while there is a picture for the line to be over; unmounting
  /// hides it. The line jumps when the bars come and go: mpv has no animation for an overlay.
  import { command } from '$host/mpv';

  import { chrome } from '$lib/chrome.svelte';
  import { playback } from '$lib/playback.svelte';
  import { player } from '$lib/player.svelte';
  import {
    defaultPlace,
    dragPlace,
    parseBox,
    placeArgs,
    placeInForce,
    type Box,
    type LinePlace,
  } from '$lib/second-line';
  import { bars } from '$lib/bars.svelte';
  import { noteDrop, subShift } from '$lib/sub-shift.svelte';
  import { secondSub, secondTrack, setSecondPlace } from '$lib/tracks.svelte';
  import SubHandle from './SubHandle.svelte';

  /// Not while a television plays: the local decoder is parked, and its text would be a frozen line.
  const shown = $derived(secondSub.shown && !playback.remote && secondTrack() !== undefined);
  const windowH = $derived(bars.windowPx || window.innerHeight);

  /// How tall the line may be, in CSS pixels; 0 until sublines.lua has measured, and then the line only
  /// goes over a bar in the window's lower part.
  const need = $derived.by(() => {
    const room = subShift.room;
    if (!room) return 0;
    const place = secondSub.place;
    const one = room.one * windowH;
    // Dropped there, and one line is still clear there: a larger text may have outgrown it.
    const dropped =
      place !== null &&
      subShift.dropOf('second') === place.y &&
      placeInForce(place, windowH, chrome.topBarPx, subShift.band, one, true).y === place.y;
    return dropped ? one : room.two * windowH;
  });
  const controls = $derived(subShift.enabled && (need > 0 || bars.low) ? subShift.band : null);

  /// The viewer's place, clear of the bars while they are up.
  const inForce = $derived(
    placeInForce(
      secondSub.place ?? defaultPlace(subShift.marginY),
      windowH,
      chrome.topBarPx,
      controls,
      need,
      // Out of the bars' way at once, back only once they have faded.
      !subShift.faded,
    ),
  );

  /// The place the line had when the pointer arrived, held while the pointer is over it: the bars come up with the
  /// pointer, and the line stepping out of their way would leave from under it, and come back as they go.
  let held = $state<LinePlace | null>(null);
  let drag = $state<{ start: LinePlace; box: Box } | null>(null);
  let draft = $state<LinePlace | null>(null);
  let snapped = $state(false);

  const place = $derived(draft ?? held ?? inForce);
  const drawn = $derived(parseBox(player.secondBox));
  /// What the handle covers: the line as drawn, or, dragged across the gap between two cues, where it was when the drag
  /// began, so the handle and its pointer capture outlive the line.
  const box = $derived(drawn ?? drag?.box ?? null);
  /// Only while the bars are up or the handle is in use: otherwise it would be a box laid out again at every cue for a
  /// pointer that is not there.
  const handle = $derived(
    drag !== null || (shown && drawn !== null && (!chrome.idle || held !== null)),
  );

  /// The last message sent, so a resize that changes nothing sends nothing.
  let sent = '';

  function send(message: string[]) {
    const key = message.join(' ');
    if (key === sent) return;
    sent = key;
    void command('script-message-to', message).catch(() => {});
  }

  $effect(() => {
    if (!secondSub.drawer) return;
    send(placeArgs(shown, place));
  });

  // A cue that ends under a resting pointer takes the handle away without a `pointerleave`.
  $effect(() => {
    if (!handle) held = null;
  });

  $effect(() => {
    return () => {
      if (secondSub.drawer) send(placeArgs(false, defaultPlace(0)));
    };
  });

  function hover(over: boolean) {
    held = over ? { ...place } : null;
  }

  function start() {
    if (box) drag = { start: { ...place }, box: { ...box } };
  }

  function move(dx: number, dy: number) {
    if (!drag) return;
    const next = dragPlace(drag.start, drag.box, dx, dy, window.innerWidth, window.innerHeight);
    draft = next.place;
    snapped = next.snapped;
  }

  function end(moved: boolean, released: boolean) {
    if (moved && draft) {
      setSecondPlace(draft);
      const one = (subShift.room?.one ?? 0) * windowH;
      const kept = placeInForce(draft, windowH, chrome.topBarPx, subShift.band, one, true);
      noteDrop('second', released && one > 0 && kept.y === draft.y ? draft.y : null);
      held = draft;
    }
    drag = null;
    draft = null;
    snapped = false;
  }
</script>

{#if handle && box}
  <SubHandle {box} guide={snapped} onhover={hover} onstart={start} onmove={move} onend={end} />
{/if}
