/**
 * The holiday hat on the "2" of the home screen's name. Its season runs from 20 December to 7
 * January by the local date, and is named by the year of its 20 December. Taking it off holds for
 * that season: the one number stored is the season it was taken off in, and anything else is a hat
 * that is on.
 */

export const HAT_OFF_KEY = 'frameplayer.hatOff';

/// By the local calendar; null outside a season.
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

export function hatWorn(date: Date, off: number | null): boolean {
  const season = hatSeason(date);
  return season !== null && season !== off;
}
