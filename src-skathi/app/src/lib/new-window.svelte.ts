/// "Open in a new window": another window of the player, and the viewer's switch that sends every
/// file the system hands over to one.
///
/// **Off by default.** One window that takes the new file is what most players do and what version
/// 1 does (ROADMAP-v2 V2-13 has the count). With the switch on, a file opened from the system while
/// something plays goes to a new window; a player on its start screen still takes it itself, since
/// an empty window beside the film is what nobody asked for. A drop on the window and the open
/// dialog are aimed at this window and stay in it.
///
/// A new window is a process of its own with a copy of the settings (`$host/new-window`): what is
/// changed there, and what is watched there, is handed to the first player to keep (`guest-save.ts`). `isGuestWindow` is what the settings say
/// so by.
import { canOpenWindow, isGuestWindow, openWindow } from '$host/new-window';
import { audioDurations } from '$host/files';
import { looksLikeDub } from './dub-match';
import { extensionOf } from './format';
import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { AUDIO_EXTENSIONS, SUBTITLE_EXTENSIONS, isAudioPath, player } from './player.svelte';

export { isGuestWindow };

const KEY = 'fp.newWindow';

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

class NewWindow {
  /// The viewer's switch: every file from the system in a window of its own.
  each = $state(stored());
  /// Whether this host can open one at all.
  get available(): boolean {
    return canOpenWindow();
  }
}

export const newWindow = new NewWindow();

/** Whether the switch is in the settings: where a window can be opened, and not in one that was. */
export function newWindowOffered(): boolean {
  return newWindow.available && !isGuestWindow;
}

/** The viewer's choice, kept (only when it is not the default). */
export function setEachInNewWindow(on: boolean): void {
  newWindow.each = on;
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* storage refused: the choice lasts for this run */
  }
}

/**
 * Whether these files, arriving from the system now, go to a new window rather than into this one.
 * Not when all of them are subtitles or dubs: those are tracks for the film that plays, and an
 * empty window has nothing to attach them to. A film with its subtitles goes together.
 */
export async function arrivalsGoToNewWindow(paths: readonly string[]): Promise<boolean> {
  if (!newWindow.each || !newWindow.available || !player.hasFile) return false;
  const kind = (path: string) => {
    const ext = extensionOf(path);
    return SUBTITLE_EXTENSIONS.includes(ext) ? 'sub' : AUDIO_EXTENSIONS.includes(ext) ? 'audio' : 'film';
  };
  if (paths.some((path) => kind(path) === 'film')) return true;
  const audios = paths.filter((path) => kind(path) === 'audio');
  if (!audios.length) return false;
  // Sound is a dub or a song, as the loader tells them apart (`loadFiles`): a song is a file to
  // play, and goes to a window of its own; a dub is a track of the film here. A song playing has
  // no dubs.
  const film = player.filePath;
  if (isAudioPath(film) || (player.tracksOf === film && player.pictureTracks === 0)) return true;
  const lengths = await audioDurations({ paths: audios }).catch(() => [] as (number | null)[]);
  return !audios.every((path, i) => looksLikeDub(path, lengths[i] ?? null, film, player.duration));
}

/** Another window, playing `paths` (none: its start screen). Says so when it cannot be opened. */
export async function openInNewWindow(paths: readonly string[] = []): Promise<boolean> {
  try {
    await openWindow({ paths });
    return true;
  } catch (e) {
    console.error('new window:', e);
    showOsd(t('osd.new_window_failed'));
    return false;
  }
}
