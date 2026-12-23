/**
 * Whether the home screen and the screen of a song stand on black instead of the theme's dark gray
 * (Settings → Appearance, under the home screen). Off unless the viewer turns it on.
 *
 * The page reads `data-black-ground` on the root (app.css, after the themes); the host, which paints the same
 * ground through a fullscreen change, is given `startBase` (bridge.svelte.ts). Written before the first frame
 * from `shell/look.ts`.
 */
const KEY = 'fp.blackGround';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

class BlackGroundState {
  on = $state(read());
}

export const blackGround = new BlackGroundState();

function write() {
  document.documentElement.toggleAttribute('data-black-ground', blackGround.on);
}

export function startBlackGround() {
  write();
}

export function setBlackGround(on: boolean) {
  blackGround.on = on;
  write();
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // not kept past this run
  }
}
