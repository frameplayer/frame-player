/**
 * Whether this copy of the player keeps everything beside its own executable, and
 * whether the system points at it. The mode is decided natively by a `.portable`
 * file next to the executable, read before any path is resolved.
 *
 * A portable copy has no installer, so it registers its video types itself, only
 * when the viewer turns the switch on: a copy run from a stick leaves the machine
 * as it found it. The choice is in localStorage, inside the copy's own folder, so
 * a moved copy takes the registration with it at its next start.
 */

import { isGuestWindow } from '$host/new-window';
import { portableState, shellHandlerSet, shellHandlerState, type HandlerState } from '$host/system';

import { IS_MAC } from './platform';

const HANDLER_KEY = 'frameplayer.handler';

class Portable {
  /// Whether this copy keeps its state beside its executable.
  active = $state(false);
  /// Where that state is, shown in the settings in either mode.
  location = $state('');
  /// The viewer's choice, saved in the folder: what the switch shows, even while another copy holds the
  /// types.
  wanted = $state(false);
  /// Whether every file type opens *this* copy, read from the registry: of several copies, whichever
  /// ran last owns the association. Wanted and not held is said under the switch.
  handler = $state(false);
}

export const portable = new Portable();

export async function initPortable() {
  if (IS_MAC) return;
  const state = await portableState().catch((e) => {
    console.warn('portable state failed:', e);
    return null;
  });
  if (!state) return;
  portable.active = state.portable;
  portable.location = state.location;
  // Only a copy nobody installed registers itself: an installation has its associations from the
  // installer. Nor does a window another player opened: the choice is the first player's to keep true,
  // and the host refuses it a registration.
  if (!state.portable || state.installed || isGuestWindow) return;

  portable.wanted = localStorage.getItem(HANDLER_KEY) === 'on';
  // Both ways, so the preference is what is true: "on" is every type opening this copy, "off" is none.
  // The choice is read when its turn in the queue comes, so a click meanwhile is applied after it.
  await serial(async () => {
    const wanted = portable.wanted;
    const now = await readHandler();
    if (wanted ? now !== 'all' : now !== 'none') {
      await change(wanted);
      await readHandler();
    }
  });
}

/// Bumped before and after every change of the registration, against a read that began before one.
let generation = 0;

/// Every change, in the order asked: the host runs each as a task of its own, and an "off" that
/// overtook an earlier "on" would leave the copy registered.
let queue: Promise<void> = Promise.resolve();
function serial(job: () => Promise<void>): Promise<void> {
  queue = queue.then(job, job);
  return queue;
}

async function change(on: boolean) {
  generation++;
  await shellHandlerSet({ on }).catch((e) => {
    console.warn('could not change the shell handler:', e);
  });
  generation++;
}

export async function setHandler(on: boolean) {
  localStorage.setItem(HANDLER_KEY, on ? 'on' : 'off');
  portable.wanted = on;
  await serial(async () => {
    await change(on);
    await readHandler();
  });
}

/**
 * Read again from the registry, changing nothing: another copy may have
 * registered while this one ran.
 */
export async function refreshHandler() {
  if (portable.active) await readHandler();
}

/** `portable.handler` is on only when every type opens this copy: a click then finishes a partial one. */
async function readHandler(): Promise<HandlerState> {
  const began = generation;
  const now = await shellHandlerState().catch((): HandlerState => 'none');
  // A change started or finished meanwhile: its own read follows.
  if (began === generation) portable.handler = now === 'all';
  return now;
}
