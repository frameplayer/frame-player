// The two waits between files, put back as they were for measuring against (KNOWN-ISSUES 111):
// `FPUI_GLASS_CURTAIN_WAIT=fade`: the curtain waits for its whole fade before mpv gets the next file, even where
// the dark came at once; `FPUI_GLASS_SHAPE_SETTLE=<ms>`: how long the window waits after the picture's shape
// changed before it looks at it (40: the old wait). The page's modules are imported only when a switch is set,
// so a run without them evaluates nothing earlier than it always has.
import { mpv as nativeMpv } from '$host/native';

export function installOpenTiming() {
  const mpv = nativeMpv as unknown as { glassEnv?: (name: string) => string };
  if (typeof mpv.glassEnv !== 'function') return;
  if (mpv.glassEnv('FPUI_GLASS_CURTAIN_WAIT') === 'fade') {
    void import('$lib/curtain.svelte').then((c) => {
      c.setCurtainWaitsWholeFade(true);
      console.log('[open] the curtain waits for its whole fade');
    });
  }
  const settle = mpv.glassEnv('FPUI_GLASS_SHAPE_SETTLE');
  if (/^\d+$/.test(settle)) {
    void import('$lib/window-prefs.svelte').then((w) => {
      w.setShapeSettle(Number(settle));
      console.log(`[open] shape settle ${settle} ms`);
    });
  }
}
