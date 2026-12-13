// `FPUI_GLASS_HAT_DATE=YYYY-MM-DD`: the holiday hat (lib/holiday-hat.ts) goes by that date instead of today's, so
// that it and its switch can be looked at outside the season.
import { mpv as nativeMpv } from '$host/native';
import { pinHatDate } from '$lib/holiday-hat.svelte';

export function installHatDate() {
  const mpv = nativeMpv as unknown as { glassEnv?: (name: string) => string };
  if (typeof mpv.glassEnv !== 'function') return;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(mpv.glassEnv('FPUI_GLASS_HAT_DATE'));
  if (!m) return;
  pinHatDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  console.log(`[hat] date pinned to ${m[0]}`);
}
