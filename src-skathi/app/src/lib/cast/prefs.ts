// localStorage: nothing here is an mpv option.

const MODE_KEY = 'frameplayer.castMode';
const CAP_KEY = 'frameplayer.castCacheCap';
const CAP_CHOICES = [0, 5, 20, 50];

export type CastMode = 'auto' | 'prepare' | 'hls';

/**
 * How a file reaches a **Chromecast**. Not a setting: HLS carries only H.264 with stereo there, so
 * the player uses it by itself only where nothing else fits.
 * `localStorage.setItem('frameplayer.castMode', 'hls')` forces it, for testing a receiver.
 */
export function castMode(): CastMode {
  const stored = localStorage.getItem(MODE_KEY);
  return stored === 'hls' || stored === 'prepare' ? stored : 'auto';
}

export function setCastMode(mode: CastMode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // the choice will not survive a restart
  }
}

/// Cap in whole gigabytes; 0 means "keep nothing past the session".
export function castCacheCapGb(): number {
  const value = Number(localStorage.getItem(CAP_KEY) ?? '20');
  return CAP_CHOICES.includes(value) ? value : 20;
}

export function setCastCacheCapGb(gb: number) {
  try {
    localStorage.setItem(CAP_KEY, String(gb));
  } catch {
    // not critical
  }
}
