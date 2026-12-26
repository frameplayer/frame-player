/**
 * Send the file being watched to the system trash, and move on.
 *
 * **The trash, never a delete**: the host fails rather than falling back to deleting. **A file on disk, nothing
 * else**, and anything else is refused with a message. **mpv lets go first**: the file leaves the queue
 * (`removePlaying`), and only once `path` has moved off it is it trashed, because on Windows an open handle makes
 * the Recycle Bin refuse.
 */

import { trashFile } from '$host/files';

import { cancelAdvance } from './endscreen.svelte';
import { baseName } from './format';
import { forgetRecent } from './history.svelte';
import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { IS_MAC } from './platform';
import { player } from './player.svelte';
import { removePlaying } from './playlist.svelte';
import { isLocalFile } from './source';

/// How long mpv gets to close the file before it is moved anyway.
const RELEASE_CEILING_MS = 3000;

/// On Windows mpv's handle and the storyboard decoder's can each outlive the `path` change by a moment.
const TRASH_ATTEMPTS = 5;
const TRASH_RETRY_MS = 200;

let busy = false;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function trashCurrentFile() {
  const path = player.filePath;
  if (!path) return;
  if (!isLocalFile(path)) {
    showOsd(t(IS_MAC ? 'trash.not_local_mac' : 'trash.not_local_win'));
    return;
  }
  if (busy) return;
  busy = true;
  // Before the wait: a key with nothing on screen for half a second invites a second press.
  showOsd(t(IS_MAC ? 'trash.busy_mac' : 'trash.busy_win'), { sticky: true });
  try {
    // An end-screen countdown still running would skip the file the removal is about to open.
    cancelAdvance();
    await removePlaying();
    const started = performance.now();
    while (player.filePath === path && performance.now() - started < RELEASE_CEILING_MS) {
      await sleep(50);
    }

    let error: unknown = null;
    for (let i = 0; i < TRASH_ATTEMPTS; i++) {
      try {
        await trashFile({ path });
        error = null;
        break;
      } catch (e) {
        error = e;
        await sleep(TRASH_RETRY_MS);
      }
    }
    if (error !== null) throw error;

    // After the file has left mpv, so the position the page commits on the way out is already written.
    forgetRecent(path);
    showOsd(t(IS_MAC ? 'trash.done_mac' : 'trash.done_win'), { sub: baseName(path) });
  } catch (e) {
    console.warn('trash failed:', e);
    showOsd(t(IS_MAC ? 'trash.failed_mac' : 'trash.failed_win'), { sub: baseName(path) });
  } finally {
    busy = false;
  }
}
