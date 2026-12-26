# Watching together

Two or more players holding one timeline: the same film, position and pauses. No media goes through the relay. The rules
that hold the code are in [`rules/sync.md`](rules/sync.md); this is why they are what they are. The longer text was here
until commit `e94526e3` (`git show e94526e3:docs/watch-together.md`).

> **Sync the timeline, not the presentation.** Position, pause, speed and which file is playing are shared. Subtitle
> appearance, volume and window state stay personal.

## Why the wire carries state, not actions

A gesture replayed on the other end is not idempotent, does not survive a lost message, and cannot answer "where should I
be right now" for somebody who stalled or joined late. So what travels is a snapshot of the state after a change:

```
{ content, paused, position, speed, at, rev, by }
target = position + (relayNow - at) / 1000 × speed        (paused ⇒ position)
```

`at` is the relay's clock, so a player has to know only its own offset from one clock. A message that arrives at a bad
moment can simply be dropped: a snapshot computed a second later is as good.

## Out-of-order, duplicated and late messages

**Ordering is by `rev`, which the relay assigns, never by `at`**: every player's idea of the relay's clock is off by up
to half a round trip. TCP keeps the order within one connection, a reconnect drops the previous socket's traffic, and
`welcome` is a full snapshot. A late snapshot still gives the right position, since it is projected from `at`.

Two things in `shouldApply` look like mistakes and are not:

- **`>=` and not `>`**: a refusal is answered with the same revision again, and that is the message that pulls a guest
  back from where they moved to.
- **A `welcome` is applied unconditionally**: a room made afresh counts from zero again.

A member whose outbox on the relay overflows is disconnected and comes back to a fresh snapshot, never fed a part of the
history.

## Correcting drift: speed, not seeking

An exact seek decodes from the keyframe before: **1.9 s** on a 4K60 VP9 file with a keyframe every 5 s, against 0.05 s
for a keyframe seek. Seeking to fix 300 ms would leave the player further behind. A few percent of speed cannot be heard,
because mpv keeps the pitch. The bands (`lib/sync/drift.ts`):

| Difference | What happens |
|---|---|
| ≤ the deadband | nothing |
| ≤ 2 s | the speed is bent so as to erase it over about 10 s, by ±10 % at most |
| > 2 s | one seek |
| paused, > 0.25 s | a seek |

- **The deadband is measured**: twice the clock's uncertainty (half the fastest round trip), between 40 and 150 ms. Two
  players each off by `u` can be `2u` apart while both are right.
- **`positionNow()` extrapolates from when mpv last reported.** The mirror alone is tens of milliseconds old.
- The correction bends the *room's* speed and goes straight to mpv: published, it would have every peer chasing every
  other.

Not ours to fix: two machines have different sound latencies, and a Bluetooth speaker adds 150–300 ms on one side.

## The end of a film, and a frame

The timeline does not know how long a film is.

- **At the end the reconciler stands still.** mpv parks on the last frame while the room's position runs on, so every
  second the player was unpaused and sent past its end. A target further back is somebody who sought, and is followed.
- **The member who gets there first publishes a pause at the length**, once, if they may drive.
- **Only somebody who may drive opens the next file**; nobody else's countdown runs. The next entry of the queue the
  room's film came from goes to the room without a question.
- **A frame step is the room's frame.** It is far under the paused tolerance (0.25 s), so a step publishes a pause at the
  frame reached, shortly after the last one (250 ms in version 2, 350 in version 1), with the reconciler held off
  meanwhile. Whatever else happened since the run's first press replaces it: a held key once put the room back from 20 s
  to 27.7 s over another member's seek.
- **A paused room is met to the frame, once per revision** in version 2: an exact seek lands up to a frame away, and a
  second try would land there again every second. Version 1 does it when the paused position changes (`STEP_ALIGN_S`).

## Readiness: one person buffering stops the room

The relay freezes the room by **stamping a paused timeline**, not by a flag beside it, so every player's projection goes
on working. A newcomer counts as not ready.

- **A pause a person asked for is never lifted by it**, and "play" while somebody is loading means "when they are done".
- **Somebody who stops getting anywhere is let go after 45 seconds** (`readyGrace`), or one dead player holds the evening.
- **The grace runs from progress, not from the join.** A torrent that is still finding peers takes up to 90 s and does
  nothing wrong. A report carries a `progress` counter that the relay only compares; growth or another reason starts the
  grace again, for **five minutes** at most, because the counter is the member's own word.
- **Once the room went on without somebody, their progress does not stop it again**, and letting go lasts until the film
  changes. Otherwise a slow download stopped the room every few minutes: ready, a seek into data that is not there, a
  stall. The host's `wait` brings a member back.
- **Letting go is said aloud**: `late` in the member's entry, while `ready` stays the relay's answer.

## Talking to an older relay, or an older player

Mixed versions are the ordinary case. **A new field costs nothing**, being ignored by whoever does not know it. **A new
message type is answered with `bad_message`**, which the player shows for the rest of the session. So the relay lists what
it understands in `welcome.caps`, a player sends `wait` or `host` only to one that listed them, and `ver` stays 1:
raising it would lock out every installed player. A `hello` carries the player's `app` and `caps`, which the relay hands
to the others unread.

## A lost connection is not leaving

- **`welcome.resume` is a token**, kept in memory and sent back in `hello.resume`. Within **two minutes** the relay puts
  the new connection in the member's place: id, order, host's role, readiness. Without it the host lost the room's
  controls to a moment of bad Wi-Fi.
- **Only `bye` is leaving.** Anything else leaves the member `away`, and the others read "reconnecting". The close frame
  is not a goodbye: a watchdog may close a socket that is alive.
- **Somebody away holds nobody up**, and keeps their readiness. Succession skips them; a host who is away keeps the role
  for the window.
- **When the last connected member goes, a playing film is paused**, as a person's pause. An empty room used to play on,
  and whoever came back landed minutes further.
- **A relay's restart forgets every room.** `hello.recreate` makes it again under its code, and `no_room` on a return
  means "the room closed" and never "check the code".

### The player's half (version 2)

- **A dead socket says nothing, so the pings are watched**: one unanswered for 1.5 s is missed, the next go every 2 s, and
  three missed in a row reconnect. Measured behind a proxy that stopped forwarding: noticed in 14 s, back as the same
  member.
- **A machine that slept** is a gap of over 12 s on a 2 s beat. Skathi keeps the timers of a minimized window, so it is
  never one of those.
- **A created room's code becomes the code a reconnect asks for**, or a host who dropped would make a second room.
- **A room made again is told where it was**: the film as this player *held* it, projected to now, and the rules before
  it. Only the remade room's host says so, or a second member would put the room back to what they last saw.
- **Leaving while reconnecting** opens a socket only to say `bye`; the seat and the controls would otherwise wait out the
  window.
- **Back alone on the room's film, the player publishes what it plays**: the relay had paused the film while it went on
  here.

### The player's half (version 1)

The same, with these differences: a ping unanswered for 2.5 s speeds the clock loop to one a second and three close the
socket; a loop that wakes 15 s late is a machine that slept, and is not judged while the page is hidden. The room's
surfaces read `wire.present` (joined or reconnecting), publishing reads `wire.on`.

**A minimized window.** The web view throttles a hidden page's timers. On macOS throttling is off for the main window
(macOS 14+). **On Windows it was never measured**: the setting does not exist there, and wry does not tell WebView2 that
the window is minimized.

## A link that cannot be opened

A web page that only yt-dlp reads fails at once on a player without it. In version 1 the test is positive
(`looksLikePage`: `.html`, `.php` and the like), because one for known media extensions turned away stream addresses that
have none. Any other failure of the room's film counts after a grace of 2.5 s: mpv's yt-dlp hook raises an error on its
way to success.

## The host can hand the role over

`{t:"host", to}` from the current host. Everything the role means is read from the `host` field, so a handover needs no
other message.

## Identifying what is playing

The relay carries no film, so a room shares what is needed to *find* it.

- **A torrent** is the good case: the info hash and a file index name the file exactly, and the next episode is another
  index.
- **A URL** works where each machine can open it.
- **A local file cannot be named**, so what identifies a copy travels: the release hash (size and 64 KiB from each end, as
  OpenSubtitles has it), the length and the size.
- **A file under a private root** publishes `hidden`.

| Verdict on the viewer's own copy | Meaning |
|---|---|
| the same release | the hashes match |
| a different rip | the lengths agree within 2 s, the hashes do not: approximately right |
| a different file | the lengths disagree: the timeline points somewhere else in this copy |

Nothing is refused on it; the player says it. Two references are compared by *identity*: a title that came late or a
magnet built again must not open the film again for everybody.

### Tracks

Two rules of the room, set by the host beside "only the host controls playback": **the audio track is shared by default**,
since a room listens to one soundtrack, and **subtitles are not**, since sharing them would turn them off for somebody who
needs them. Their size, place and delay are always personal.

- **What travels is a description, never an id**: track 2 in one rip is track 3 in another. `matchTrack` finds it.
- **The choices ride on the timeline, so a publish merges with what the room holds.** `{audio}` alone would erase the
  subtitle choice of whoever shares it.
- A change of these rules is applied when the relay sends it back, for the host too, so everybody learns it from the
  same message.

## Privacy: the seventh enforcement point

The other six ([`rules/sources-and-privacy.md`](rules/sources-and-privacy.md)) speak to a service or a device. This one
speaks to people, through a code that can be passed on.

- **A private file publishes `{ kind: 'hidden' }` and nothing else**, not even to the relay. The timeline still works, and
  the panel says so. `contentOf()` is the only place a reference is built; `release_hash` refuses a private path again in
  Rust.
- **A plugin's film (version 2) is hidden until its viewer says yes**, once per plugin (`plugins/room-share.svelte.ts`):
  its address often holds a key. A yes adds the title, the length and the plugin's name to the same `hidden` reference,
  because a kind of its own would be opened as a torrent by older players. The film's key travels only when the plugin
  marked the film `shareable`; another member's player asks **their** copy of the plugin, at a press the first time in a
  room.
- **The set-up's backdrop is no film** (`isDemoSource`), and **a link is opened only if it is an address on the network**
  (`isStreamAddress`): mpv also takes ones that run filters or read local files, and the words are another member's.

## The bus

Every gesture goes through a verb in `playback.svelte.ts`, and publishing from the verbs is what makes a new control
shared without anybody wiring it. `SYNC_BEHAVIOR` is a `Record<ActionId, 'shared' | 'personal' | 'solo'>`, so an action
nobody decided about does not compile. Only the A–B loop is `solo`: drift correction would fight it every second. A drag
publishes at its release (`onSeekUp`, `endScrub`).

```
sync/wire.svelte.ts     a leaf: imports nothing from the player
      ▲          ▲
      │ publish  │ publish
playback       seek
      ▲
sync/apply.svelte.ts    above everything: player, cast, seek, open, torrent, playlist
```

`check-imports` forbids the cycle this avoids. **A timeline that arrives is not a gesture**: it goes to mpv directly,
because a verb would publish it again, from every peer to every peer.

## The relay

Go, `services/relay/`, one dependency, no database, nothing on disk; a room ends a few minutes after the last person
leaves. Its address is a setting, so running one's own needs no fork. It learns a room's code, the names and what is
watched unless that is hidden. The same relay exists as a Worker
([`services/cloudflare`](../services/cloudflare/README.md)); Go stays the reference.

- **Content is opaque to it**: bounded in size, never parsed, so a new kind of source needs no new relay.
- **A room is a plain mutex, and nothing does I/O under it.** Each member has an outbox; a full one costs that member the
  connection and never the room its progress.
- **Codes are Crockford's base32**, read aloud and typed back, so I, L, O and U are folded onto their look-alikes and not
  refused. 32^6 is a handle and no secret; joins are limited per address.

### The contract between two languages

`shared/sync-protocol.txt` lists every message's fields, and the tests of both sides read it: a renamed field is a zero in
JSON and no error anywhere. **`go test` caches, and the file lies outside the module**, so a mismatch was answered with
`(cached)`. The odd `t.Setenv` at the top of that test is what makes it run.

## Testing it without a second computer

The player is single-instance, so `services/relay/cmd/probe` is the other end of a room:

```bash
go run ./services/relay &
go run ./services/relay/cmd/probe -play -drive             # creates a room, prints the code
go run ./services/relay/cmd/probe -room ABC123 -drive      # joins the player's room
go run ./services/relay/cmd/probe -room ABC123 -skew 300ms # a wrong clock: shows drift being corrected
go run ./services/relay/cmd/probe -room ABC123 -hold 20s   # not ready: shows the freeze
```

## What this deliberately does not do

- **No media through the relay.** Version 2 sends a local file from player to player ([ROADMAP-v2.md](ROADMAP-v2.md),
  V2-37; [`rules/sync.md`](rules/sync.md)); version 1 has nothing like it.
- **No chat.**
- **No list of who else is watching**: a room exists because somebody sent a code.
