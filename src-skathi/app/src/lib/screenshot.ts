/**
 * Frame export. mpv writes the file itself, so it is what the VO decoded, HDR tone
 * mapping included. `video` is the clean frame; `subtitles` burns them in.
 */

import { screenshotClipPath, screenshotDir, screenshotToClipboard } from '$host/screenshots';
import { join } from '$host/paths';
import { command, getProperty } from '$host/mpv';

import { baseName, fileStem, shotStamp } from './format';
import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { player } from './player.svelte';

/**
 * For the temp file behind clipboard copy, which reaches the clipboard as 8-bit
 * RGBA regardless: compression and mpv's 16-bit output for a 10-bit source would
 * be wasted time.
 */
const CLIPBOARD_SHOT_OPTIONS: Record<string, string> = {
  'screenshot-png-compression': '0',
  'screenshot-png-filter': '0',
  'screenshot-high-bit-depth': 'no',
};

/** Runs `write` with those settings and puts the previous ones back, after a failure too. */
async function withFastScreenshot(write: () => Promise<unknown>) {
  const previous: [string, string][] = [];
  for (const [key, value] of Object.entries(CLIPBOARD_SHOT_OPTIONS)) {
    const was = await getProperty(key, 'string').catch(() => null);
    if (was !== null) previous.push([key, was]);
    await command('set', [key, value]).catch(() => {});
  }
  try {
    await write();
  } finally {
    for (const [key, value] of previous) {
      await command('set', [key, value]).catch(() => {});
    }
  }
}

export async function saveScreenshot(withSubtitles: boolean) {
  if (!player.hasFile) return;
  // A 4K frame is a second of PNG encoding: announced before the work, and sticky, so every exit from
  // here must replace it.
  showOsd(t('osd.shot_saving'), { sticky: true });
  try {
    const dir = await screenshotDir();
    const name = `${fileStem(player.filename ?? '')}_${shotStamp(player.timePos)}.png`;
    await command('screenshot-to-file', [
      await join(dir, name),
      withSubtitles ? 'subtitles' : 'video',
    ]);
    // The folder's name comes from the path the host returned, so the two cannot drift apart.
    showOsd(t('osd.shot_saved'), { sub: `${baseName(dir)}/${name}` });
  } catch (e) {
    showOsd(t('osd.shot_failed'));
    console.warn('screenshot failed:', e);
  }
}

export async function copyScreenshot() {
  if (!player.hasFile) return;
  showOsd(t('osd.shot_copying'), { sticky: true });
  try {
    const path = await screenshotClipPath();
    await withFastScreenshot(() => command('screenshot-to-file', [path, 'video']));
    await screenshotToClipboard({ path });
    showOsd(t('osd.shot_copied'));
  } catch (e) {
    showOsd(t('osd.shot_failed'));
    console.warn('copy frame failed:', e);
  }
}
