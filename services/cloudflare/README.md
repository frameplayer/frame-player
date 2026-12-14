# The relay and the TMDB proxy as Cloudflare Workers

The same two services as [`../relay`](../relay/README.md) and
[`../tmdb`](../tmdb/README.md), on a platform where there is no machine to go
down and a deploy does not end anybody's evening. The Go ones stay: they are
what anybody runs for themselves, and the reference these are compared with.

```bash
cd services/cloudflare && bun install
bun run typecheck && bun run test
bun run test:vectors        # against the Go relay's rules; needs Go
bun run dev:relay           # a local relay on workerd, rooms included
```

## The relay

`relay/index.ts` stands in front, `relay/object.ts` is one room with its
sockets, `relay/room.ts` is the rules, `relay/page.ts` the invitation page.

A room is a Durable Object named by the room's code, so everybody in it reaches
the same one. **Which object a socket belongs to has to be known before the
upgrade is answered**, and the code is in the `hello` that comes after it, so
there are two ways in. A current player puts the code in the address
(`/ws?room=CODE`, or `new`), and its socket ends in the object. A player from
before that opens plain `/ws`: the Worker reads its `hello` and passes messages
between it and the object. The second costs a little CPU per message and
nothing else, and every installed player keeps working.

What the object keeps is encrypted under a key that is deleted with the room.
The platform keeps 30 days of an object's storage history, which cannot be
turned off, and a relay that promises to forget a room cannot leave its
members' names there.

### What differs from the Go relay

Everything a player can see is compared (below). These are known and accepted:

| | Go | Worker |
|---|---|---|
| A dead connection nobody closed | noticed in 20 s, by a protocol ping | 90 s without a message: an object cannot ping, and a hidden window may send one a minute. A closed socket is seen at once by both |
| Joins from one address | 10, then one in 6 s | about the same: the platform's counter is approximate and refused from the 13th to the 15th in practice, per Cloudflare location |
| A limit on the number of rooms, `/metrics`, the `RELAY_*` variables | yes | no: nothing shares a room's memory, and the figures are `bun run usage` |
| A deploy or a restart | forgets the rooms; players remake them | the sockets may close, the room stays |

## The TMDB proxy

`tmdb/index.ts` is only what happens on a miss. Workers Cache stands in front of
it, so a stored answer is returned without running any code, concurrent requests
for one address become one, and a request that the nearest data centre cannot
answer asks an upper tier before it asks TMDB. How long an answer is stored is
the Go service's table, bounded by TMDB's six months in a test. The miss limit is
the same 8 a second per address, counted over ten seconds.

`/health` answers `{"ok":true}` without the Go service's counters: no one
instance has them.

## Is it the same

Two checks, for two kinds of mistake:

- **The rules**: `bun run test:vectors`, in CI. The Go relay plays 1 500 random
  evenings (about 47 000 steps: joining, dropping, returning, stalling, the clock
  landing on both sides of every deadline) and records every message to every
  member. `room.ts` has to say the same, being written out and read back after
  every step as an evicted object would be. The message parser and the invitation
  page are in the same recording.
- **The whole**, by hand, against anything that speaks the protocol. The same
  scenarios are played on a reference relay and on the Worker by both ways in,
  and the transcripts compared: the handshake, storage, alarms, limits, pages.

```bash
RELAY_MIRROR_KEY=test go run ./services/relay &
CONFORMANCE_MIRROR_KEY=test bun run conformance:relay ws://127.0.0.1:8080 ws://127.0.0.1:8787
#   --slow adds the waits of 45 seconds, two minutes and five
bun run conformance:tmdb http://127.0.0.1:8090 https://tmdb-cf.frameplayer.app
```

The mirror key lets the comparison be many viewers instead of one; the local
Worker reads it from `relay/.dev.vars`.

## What it costs

Measured on 14 December 2026 on the deployed workers: 30 simulated viewers in 10
rooms for 15 minutes, pinging and pausing as the player does
(`conformance/load.ts`), then read from Cloudflare's own meter (`usage.ts`).
Prices are Workers Paid's, $5 a month for the account.

| For 1 000 viewer-hours | Used | Beyond the plan |
|---|---|---|
| Object requests (20 messages count as one) | 44 000 | $0.007 |
| Object duration | 200 GB-s | $0.003 |
| Rows written | 22 000 | $0.022 |
| Worker requests | under 25 000 | under $0.008 |
| Worker CPU, for players that do not name their room in the address | 81 s | $0.002 |

So about four cents for a thousand viewer-hours if nothing were included. With
what the plan includes, the first charge (object requests, past a million) comes
at about 22 000 viewer-hours a month, which is 30 people watching around the
clock, and a million viewer-hours would be under $10.

The TMDB proxy is billed for requests that arrive, stored answers included:
$0.30 for a million past the first ten, and under a millisecond of CPU each. A
thousand catalog sessions a day at some 36 requests is about a million a month.

Figures of one's own, for the last day or for a window:

```bash
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… bun run usage 1440
CONFORMANCE_MIRROR_KEY=… bun run load wss://relay-cf.frameplayer.app 10 3 15
```

**What keeps a mistake or an abuser from becoming a bill**, nearest first: the
object never does anything that stops it hibernating, the one thing that makes
duration expensive; a connection is cut past 20 messages a second; joins and
misses are limited per address; a TMDB request is stopped at 50 ms of CPU; and the
account has spending limits (Billing → Spend management), one for Workers and
one for Durable Objects. Those are set in the dashboard, not here. They cover
the **whole account**: reaching one stops every Worker on it, the site's too, so
a limit belongs well above a normal month, with a budget alert below it.

## Deploying

`.github/workflows/services-cloudflare.yml`. A pull request is type-checked,
tested, compared with the Go relay and built, with no secret in reach. A push to
`main` that touches these files does the same, deploys both, and then opens a
room and asks for a film on the real addresses (`bun run smoke`).

The token is the repository's `CLOUDFLARE_API_TOKEN`, the one the site deploys
with. It needs Workers Scripts, Workers KV Storage and Workers Routes to edit;
secrets of the workers are not in CI. They are set once, by hand, and a deploy
leaves them alone:

```bash
bunx wrangler secret put FP_TMDB_KEY -c tmdb/wrangler.jsonc        # required
bunx wrangler secret put TMDB_MIRROR_KEY -c tmdb/wrangler.jsonc    # the mirror's
bunx wrangler secret put RELAY_MIRROR_KEY -c relay/wrangler.jsonc  # the mirror's
```

A fork that wants its own changes the names, `routes` and the KV namespace id in
the two `wrangler.jsonc` files; the Go images are less work.

## Moving the players over, and back

The workers answer at addresses of their own, `relay-cf` and `tmdb-cf`, and no
player uses those. The players' addresses are DNS records proxied by Cloudflare
to the Go services, and a Worker **route** on the same host takes over in front
of the record, so nothing in DNS changes:

1. Set the mirror's real keys on both workers, and check that the mirror reaches
   the services by the public host name and not by the machine's address: a room
   must not exist in two relays.
2. Move TMDB first, it is the one that only the catalog notices. Add
   `{ "pattern": "tmdb.frameplayer.app/*", "zone_name": "frameplayer.app" }` to
   `routes` in `tmdb/wrangler.jsonc` and merge. Watch for 429s from TMDB.
3. The relay the same way, at an hour when few people are watching. Open sockets
   stay on the Go relay until they close; a room in progress is split if
   somebody reconnects, so this ends the evenings of those in one at the time,
   once.
4. Say it where the relay is described as keeping nothing on a disk (the README
   in three languages, `site/src/content/pages/watch-together.mdx`): a room is now
   stored encrypted while it lives, and its key deleted after it.

**Back** is deleting the route in the dashboard (Workers → the worker → Domains
& Routes): the Go services answer again within seconds, as long as they are
still running. Take the line out of `wrangler.jsonc` too, or the next deploy
puts it back.
