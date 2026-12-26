/**
 * The viewer's "HDR output" choice (Settings, Video): mpv's `target-colorspace-hint`, where `no` is
 * SDR and anything else Auto, the default. The host draws by it (src/hdr_choice.rs). Mirrored for
 * what stands over the picture; written from the value mpv was started with (session.ts) and by the
 * settings row (mpv-settings).
 */

let hint = $state('auto');

/** A value that is not one (an empty read) changes nothing. */
export function setHdrHint(value: string | null | undefined): void {
  if (value) hint = value;
}

export const hdrOutput = {
  get allowsHdr(): boolean {
    return hint !== 'no';
  },
};
