/**
 * The holiday hat on the "2" of the home screen's name: when it is worn, and what a viewer who took it
 * off has said.
 *
 * The season runs from 20 December to 7 January by the local date, the year's last days and the New
 * Year holidays together (VLC's cone wears its hat from the 354th day of the year to the 31st of
 * December; a fixed date does not move by a day in a leap year, and the holidays are not cut at New
 * Year). A season is named by the year of its 20 December, so 1–7 January 2027 belong to season 2026.
 *
 * Taking the hat off holds for that season only: it is a joke, and turning it off once is not a wish
 * never to see it again. The switch says when it comes back. One number is stored, the season it was
 * taken off in; anything else (absent, unreadable, an older season) is a hat that is on.
 */

export const HAT_OFF_KEY = 'frameplayer.hatOff';

/// The season `date` falls in, by its local calendar, or null outside one.
export function hatSeason(date: Date): number | null {
  const month = date.getMonth();
  const day = date.getDate();
  if (month === 11 && day >= 20) return date.getFullYear();
  if (month === 0 && day <= 7) return date.getFullYear() - 1;
  return null;
}

/// The season the hat was taken off in, as stored.
export function parseHatOff(raw: string | null): number | null {
  if (raw === null || !/^\d{4}$/.test(raw)) return null;
  return Number(raw);
}

/// Whether the hat is worn on `date`.
export function hatWorn(date: Date, off: number | null): boolean {
  const season = hatSeason(date);
  return season !== null && season !== off;
}
