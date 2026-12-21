/**
 * How many people use Frame Player 2, with the owner's own wrangler login —
 * there is deliberately no endpoint that answers it.
 *
 *   bun run activity             months, weeks and the last 14 days
 *   bun run activity versions    the last 7 days by version and platform
 *   bun run activity ages        the last 30 days by how long ago it was installed
 *   … --local                    the local database of `wrangler dev`
 *
 * The month, the week and the day under way are still filling up.
 */
import { execFileSync } from 'node:child_process'

const args = process.argv.slice(2)
const where = args.includes('--local') ? '--local' : '--remote'

function table(title: string, sql: string) {
  const out = execFileSync(
    'bunx',
    ['wrangler', 'd1', 'execute', 'frame-player-activity', where, '--json', '-c', 'activity/wrangler.jsonc', '--command', sql],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  )
  console.log(title)
  console.table((JSON.parse(out) as Array<{ results: unknown[] }>).flatMap((r) => r.results))
}

// Monday of the day's ISO week.
const WEEK = "date(day, '-' || ((strftime('%w', day) + 6) % 7) || ' days')"

switch (args.find((a) => !a.startsWith('--')) ?? 'summary') {
  case 'summary':
    table(
      'Monthly active (MAU), and new installations',
      `SELECT substr(day, 1, 7) AS month, SUM(new_month) AS mau, SUM(firsts) AS installed,
         ROUND(1.0 * SUM(active) / COUNT(DISTINCT day), 1) AS average_day
       FROM activity GROUP BY month ORDER BY month DESC LIMIT 12`,
    )
    table('Weekly active (WAU)', `SELECT ${WEEK} AS monday, SUM(new_week) AS wau FROM activity GROUP BY monday ORDER BY monday DESC LIMIT 8`)
    table(
      'Daily active (DAU)',
      `SELECT day, SUM(active) AS dau, SUM(CASE platform WHEN 'windows' THEN active ELSE 0 END) AS windows,
         SUM(CASE platform WHEN 'macos' THEN active ELSE 0 END) AS macos, SUM(firsts) AS installed
       FROM activity GROUP BY day ORDER BY day DESC LIMIT 14`,
    )
    break
  case 'versions':
    table(
      'Reports of the last 7 days by version',
      `SELECT version, platform, SUM(active) AS reports FROM activity
       WHERE day > date('now', '-7 days') GROUP BY version, platform ORDER BY reports DESC`,
    )
    break
  case 'ages':
    table(
      'Reports of the last 30 days by age',
      `SELECT age, SUM(active) AS reports, SUM(new_month) AS players_counted_for_a_month FROM activity
       WHERE day > date('now', '-30 days') GROUP BY age ORDER BY reports DESC`,
    )
    break
  default:
    console.error('usage: bun run activity [versions | ages] [--local]')
    process.exit(1)
}
