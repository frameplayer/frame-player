import { installConsoleLog } from '$lib/console-log';
import { familiesFor } from '$lib/face';
import { typeface } from '$lib/face.svelte';
import { IS_MAC } from '$lib/platform';
import { GLIDES } from '$lib/step-glide';
import { setSmoothWheel } from '$host/app';

// adapter-static with a fallback to index.html: a page of the host's, with no server to render it.
export const ssr = false;

// Before anything else logs: the issue report keeps the console's last lines, those of starting up too.
installConsoleLog();

// A mouse's notch glides on Windows only: on macOS the glide made the wheel worse to scroll with, so
// there a notch moves the page at once, in the engine's boxes and in the page's own (`StepGlide`).
setSmoothWheel(GLIDES);

/// Long enough for a file read from the bundle; past it the page shows in the fallback font.
const FONT_WAIT_MS = 1500;

/**
 * Nothing is rendered until the interface's fonts are in: a box sized by its content and measured in the
 * fallback font may keep that width after the swap, and break its text onto two lines.
 *
 * `unicode-range` loads a face only when text asks for it, so naming the characters is what loads the two
 * subsets. The face is variable, so one weight brings all of them. The viewer's own faces (Settings,
 * Appearance, "Type") are waited for the same way.
 */
export async function load() {
  if (typeof document === 'undefined' || !document.fonts) return;
  await Promise.race([
    Promise.all([
      document.fonts.load('16px Onest', 'Aa'),
      document.fonts.load('16px Onest', 'Яя'),
      ...familiesFor(typeface.face, typeface.digits)
        .filter((f) => f !== 'Onest')
        .map((f) => document.fonts.load(`16px "${f}"`, f.startsWith('FP Digits') ? '0' : 'AaЯя')),
    ]).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, FONT_WAIT_MS)),
  ]);
}
