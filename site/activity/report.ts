/**
 * The daily activity report of Frame Player 2, as it arrives and as it is
 * checked: pure, so `activity.test.ts` holds it to the player's side
 * (`src-skathi/src/activity.rs`) through `src-skathi/shared/activity-report.json`.
 *
 * Every field is from a closed list or a narrow pattern. There is no free text,
 * no identifier and nothing about what was played, and a body with a field that
 * is not known here is refused rather than trimmed.
 */
export const PLATFORMS = ['windows', 'macos'] as const
export const AGES = ['d0', 'd1_6', 'd7_29', 'd30_89', 'd90plus', 'unknown'] as const

export interface ActivityReport {
  v: 1
  /** The UTC day the report is for. */
  day: string
  platform: (typeof PLATFORMS)[number]
  version: string
  /** This installation's first report, for one made by a version that counts. */
  first: boolean
  /** The first report of this ISO week, and of this month. */
  newWeek: boolean
  newMonth: boolean
  /** How long ago the player was installed. */
  age: (typeof AGES)[number]
}

const FIELDS = ['v', 'day', 'platform', 'version', 'first', 'newWeek', 'newMonth', 'age']
const DAY_MS = 86_400_000

/** A release of version 2 and nothing else: a development build has no number to count under. */
export const VERSION = /^2\.\d{1,3}\.\d{1,3}(-beta\.\d{1,4})?$/

/** The report, or the name of what is wrong with it. `now` is the server's clock. */
export function readReport(body: unknown, now: number): ActivityReport | string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'not an object'
  const b = body as Record<string, unknown>
  if (Object.keys(b).some((k) => !FIELDS.includes(k))) return 'unknown field'
  if (b.v !== 1) return 'v'
  if (!PLATFORMS.includes(b.platform as never)) return 'platform'
  if (!AGES.includes(b.age as never)) return 'age'
  if (typeof b.version !== 'string' || !VERSION.test(b.version)) return 'version'
  for (const flag of ['first', 'newWeek', 'newMonth']) if (typeof b[flag] !== 'boolean') return flag
  // The player's day, a day either side of the server's: the two clocks meet midnight apart.
  if (typeof b.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.day)) return 'day'
  const days = [-1, 0, 1].map((d) => new Date(now + d * DAY_MS).toISOString().slice(0, 10))
  if (!days.includes(b.day)) return 'day'
  return b as unknown as ActivityReport
}
