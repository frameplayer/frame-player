/**
 * The holiday hat's state (`holiday-hat.ts`): today's date, read again every few minutes so that a
 * player left open across 20 December or 7 January puts the hat on or takes it off by itself, and the
 * season the viewer took it off in. Switched in Settings → Appearance, under the home screen, and only
 * in season.
 */
import { HAT_OFF_KEY, hatSeason, hatWorn, parseHatOff } from './holiday-hat';

function read(): number | null {
  try {
    return parseHatOff(localStorage.getItem(HAT_OFF_KEY));
  } catch {
    return null;
  }
}

/// A developer's date in place of today's (`FPUI_GLASS_HAT_DATE`, dev/hat-date.ts), so that the hat can be
/// looked at outside its season.
let pinned: Date | null = null;

class HolidayHatState {
  today = $state(new Date());
  off = $state<number | null>(read());
  season = $derived(hatSeason(this.today));
  worn = $derived(hatWorn(this.today, this.off));
}

export const holidayHat = new HolidayHatState();

setInterval(() => {
  if (!pinned) holidayHat.today = new Date();
}, 5 * 60_000);

export function pinHatDate(date: Date) {
  pinned = date;
  holidayHat.today = date;
}

/// On: forgets the season it was taken off in. Off: remembers this season only.
export function setHatWorn(worn: boolean) {
  const season = holidayHat.season;
  if (season === null) return;
  holidayHat.off = worn ? null : season;
  try {
    if (worn) localStorage.removeItem(HAT_OFF_KEY);
    else localStorage.setItem(HAT_OFF_KEY, String(season));
  } catch {
    // not kept past this run
  }
}
