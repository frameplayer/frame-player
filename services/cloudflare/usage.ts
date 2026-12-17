/**
 * What the two workers have used, and what a month of it would cost.
 *
 *   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… bun run usage [minutes]
 *
 * The figures are Cloudflare's own (the GraphQL analytics the dashboard draws),
 * so this counts what is billed and not what the code believes it does. The
 * token needs "Account Analytics: Read" and "Workers Scripts: Read". The included amounts are the
 * account's, shared with everything else on it: the money is worked out as if
 * none of them were left, so it is a ceiling.
 */

export {}

const token = process.env.CLOUDFLARE_API_TOKEN
const account = process.env.CLOUDFLARE_ACCOUNT_ID
if (!token || !account) {
  console.error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not set')
  process.exit(2)
}
// `usage.ts 60` is the last hour; `usage.ts <from> <to>` a window of one's own.
const [from, to] = process.argv.slice(2) as string[]
const until = to ? new Date(to) : new Date()
const since = to ? new Date(from) : new Date(until.getTime() - Number(from ?? 24 * 60) * 60_000)
const minutes = (until.getTime() - since.getTime()) / 60_000

const SCRIPTS = ['frame-player-relay', 'frame-player-tmdb']

/** Workers Paid, December 2026: dollars for one of each, past what is included. */
const PRICE = {
  requests: 0.3 / 1e6,
  cpuMs: 0.02 / 1e6,
  objectRequests: 0.15 / 1e6,
  objectGBs: 12.5 / 1e6,
  rowsWritten: 1 / 1e6,
}

async function api(path: string, body?: unknown): Promise<any> {
  const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = (await r.json()) as any
  if (json.errors?.length) throw new Error(json.errors.map((e: any) => e.message).join('; '))
  return json
}

const spaces = (await api(`/accounts/${account}/workers/durable_objects/namespaces?per_page=1000`)).result as {
  id: string
  script: string
}[]
const ns = spaces.find((n) => n.script === 'frame-player-relay')?.id ?? ''

// For its first day a new worker's requests are counted under no name, only
// under the version that answered.
const versions = new Map<string, string>()
for (const script of SCRIPTS) {
  const { items } = (await api(`/accounts/${account}/workers/scripts/${script}/versions?per_page=100`)).result
  for (const { id } of items as { id: string }[]) versions.set(id, script)
}

const query = `query ($account: string!, $ns: string!, $since: Time!, $until: Time!) {
  viewer { accounts(filter: { accountTag: $account }) {
    workers: workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $since, datetime_leq: $until }) {
      sum { requests errors cpuTimeUs } dimensions { scriptName scriptVersion } }
    calls: durableObjectsInvocationsAdaptiveGroups(limit: 100, filter: { namespaceId: $ns, datetime_geq: $since, datetime_leq: $until }) {
      sum { requests errors } dimensions { type } }
    objects: durableObjectsPeriodicGroups(limit: 1, filter: { namespaceId: $ns, datetime_geq: $since, datetime_leq: $until }) {
      sum { activeTime cpuTime duration outboundWebsocketMsgCount rowsRead rowsWritten } }
  } }
}`
const variables = { account, ns, since: since.toISOString(), until: until.toISOString() }
const used = (await api('/graphql', { query, variables })).data.viewer.accounts[0]

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: n < 100 ? 2 : 0 })

function line(what: string, n: number, price = 0): number {
  const month = (n * 30 * 24 * 60) / minutes
  const cost = month * price
  const dollars = price ? `$${cost.toFixed(cost < 1 ? 4 : 2)}` : ''
  console.log(`  ${what.padEnd(38)}${fmt(n).padStart(12)}${fmt(month).padStart(16)}${dollars.padStart(12)}`)
  return cost
}

console.log(`${since.toISOString()} … ${until.toISOString()}`)
console.log(`  ${''.padEnd(38)}${'used'.padStart(12)}${'in a month'.padStart(16)}${'at most'.padStart(12)}`)
let total = 0
for (const script of SCRIPTS) {
  console.log(script)
  const own = used.workers.filter(
    ({ dimensions: d }: any) => d.scriptName === script || versions.get(d.scriptVersion) === script,
  )
  const sum = (key: string) => own.reduce((n: number, w: any) => n + w.sum[key], 0)
  total += line('requests', sum('requests'), PRICE.requests)
  total += line('CPU, ms', sum('cpuTimeUs') / 1000, PRICE.cpuMs)
  line('errors', sum('errors'))
  if (script !== 'frame-player-relay') continue
  for (const c of used.calls) line(`object events: ${c.dimensions.type}`, c.sum.requests)
  const o = used.objects[0]?.sum
  if (!o) continue
  // A message and the close of a socket are events of the "hibernation" kind.
  // Twenty messages are billed as one request, every other event as one. (The
  // dataset has a count of incoming messages too; it stays at zero for sockets
  // that can hibernate.)
  const events = (hibernation: boolean): number =>
    used.calls
      .filter((c: any) => (c.dimensions.type === 'hibernation') === hibernation)
      .reduce((n: number, c: any) => n + c.sum.requests, 0)
  line('messages to players (free)', o.outboundWebsocketMsgCount)
  total += line('object requests as billed', events(false) + events(true) / 20, PRICE.objectRequests)
  total += line('object duration, GB-s', o.duration, PRICE.objectGBs)
  total += line('rows written', o.rowsWritten, PRICE.rowsWritten)
}
console.log(`At this rate, at most $${total.toFixed(2)} a month beside the plan's $5.`)
