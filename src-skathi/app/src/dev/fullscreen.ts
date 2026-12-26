// Developer drivers of fullscreen, in process.
import { appWindow, mpv } from '$host/native';

export function installFsRoundtrip(): void {
  // FPUI_GLASS_FS_ROUNDTRIP=1: fullscreen in and out early, which leaves the window key (the system clear
  // glass shows its clear look only then).
  if (mpv.glassEnv('FPUI_GLASS_FS_ROUNDTRIP') === '1') {
    void import('$lib/chrome.svelte').then((c) => {
      setTimeout(() => { console.log('[glass] fs in'); void c.toggleFullscreen(); }, 600);
      setTimeout(() => { console.log('[glass] fs out'); void c.toggleFullscreen(); }, 2600);
      // FPUI_GLASS_FS_SIZE=WxH: the window put back to that size after the round trip, so captures of runs
      // with and without it compare pixel for pixel.
      const size = mpv.glassEnv('FPUI_GLASS_FS_SIZE').split('x').map(Number);
      if (size.length === 2 && size[0] > 0) {
        setTimeout(() => {
          const b = appWindow.getBounds();
          appWindow.setBounds({ ...b, width: size[0], height: size[1] });
          console.log(`[glass] fs size ${size[0]}x${size[1]}`);
        }, 4200);
      }
    });
  }
}

export function installFsAt(): void {
  // FPUI_GLASS_FS_AT=<s>: fullscreen <s> seconds in, after the driver has placed the window.
  const fsAt = Number(mpv.glassEnv('FPUI_GLASS_FS_AT'));
  if (fsAt > 0) {
    void import('$lib/chrome.svelte').then((c) =>
      setTimeout(() => { console.log(`[glass] fullscreen t=${mpv.glassMs().toFixed(1)}`); void c.toggleFullscreen(); }, fsAt * 1000),
    );
  }
}

export function installFsLoop(): void {
  // FPUI_GLASS_FS_LOOP=<n>,<period ms>,<lead s>: <n> fullscreen toggles, one every <period>, the first <lead>
  // seconds in, each logged with the host's clock.
  const fsLoop = mpv.glassEnv('FPUI_GLASS_FS_LOOP').split(',').map(Number);
  if (fsLoop[0] > 0) {
    void import('$lib/chrome.svelte').then((c) => {
      let i = 0;
      const go = () => {
        console.log(`[glass] fs-loop ${++i} t=${mpv.glassMs().toFixed(1)}`);
        void c.toggleFullscreen();
        if (i < fsLoop[0]) setTimeout(go, fsLoop[1] || 1500);
      };
      setTimeout(go, (fsLoop[2] || 5) * 1000);
    });
  }
}
