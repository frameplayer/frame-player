/**
 * Whether the picture on screen is HDR: the file is (PQ or HLG) and the viewer's HDR output choice
 * lets it be drawn so. Its highlights are several times the interface's white, so what stands over
 * it on a translucent shade needs a denser one. The rules that use this sit under `@media
 * (dynamic-range: high)`, which says the display's side.
 */
import { hdrOutput } from './hdr-output.svelte';
import { player } from './player.svelte';
import { upscale } from './upscale.svelte';

export const hdrPicture = {
  get on(): boolean {
    if ((player.sourceTransfer === 'pq' || player.sourceTransfer === 'hlg') && hdrOutput.allowsHdr) return true;
    // An SDR file the NVIDIA driver is converting is an HDR picture too, when both the conversion's
    // own switch and the driver's are on.
    return upscale.hdrActive && upscale.applied.rtxHdr !== false;
  },
};
