// What stands over an HDR picture is brighter than SDR white: the picture's highlights are several times the
// interface's white, and white text over them reads gray even on the dense shades. While an HDR file is open:
// - Skathi is asked for an HDR target (`appWindow.hdrOutput`): a page color alone does not put the window in
//   HDR;
// - `html[data-hdr-text]` turns on the tones the rules in Overrides.svelte use, each `HDR_TEXT_LEVEL` times
//   as bright. Skathi bounds them by the display's current headroom; in an 8-bit window they are white.
//
// Windows: DWM composes a half-float window over the picture in linear light, where a black layer at alpha a
// lets 1 - a through, more than the 8-bit window every shade was chosen in. While the host reports the window
// in half float (`windowHdr`), the root gets `data-hdr-window` and each shade takes the alpha that lets
// through what it does in 8 bits (hdr-tones.ts `halfFloatAlpha`; the values are in the components and
// Overrides.svelte). macOS composes both formats alike and its host has no such call.
import { appWindow, hostCall, optional } from '$host/native';
import { hdrPicture } from '$lib/hdr-picture.svelte';
import { brighter, HDR_TEXT_LEVEL, TONES } from './hdr-tones';

/** The host's report has no event. */
const WINDOW_POLL_MS = 100;

/** Once, from start.ts. */
export function installHdrText(): void {
  const root = document.documentElement;
  for (const [name, hex] of TONES) root.style.setProperty(name, brighter(hex, HDR_TEXT_LEVEL));
  const windowHdr = optional.windowHdr;
  $effect.root(() => {
    $effect(() => {
      const on = hdrPicture.on;
      root.toggleAttribute('data-hdr-text', on);
      hostCall(() => {
        appWindow.hdrOutput = on;
      }, undefined);
    });
    if (!windowHdr) return;
    // Read while an HDR file is open and until the window is back in 8 bits, which Skathi does two
    // seconds after the request is withdrawn.
    let timer: ReturnType<typeof setInterval> | undefined;
    const read = () => {
      const half = hostCall(() => windowHdr(), false);
      root.toggleAttribute('data-hdr-window', half);
      return half;
    };
    $effect(() => {
      if (!hdrPicture.on) return;
      clearInterval(timer);
      read();
      timer = setInterval(read, WINDOW_POLL_MS);
      return () => {
        clearInterval(timer);
        timer = setInterval(() => {
          if (!read()) clearInterval(timer);
        }, WINDOW_POLL_MS);
      };
    });
  });
}
