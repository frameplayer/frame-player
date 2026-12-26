---
paths:
  - "src-skathi/app/src/lib/sync/**"
  - "src-skathi/app/src/lib/{room-fit,source}.ts"
  - "src-skathi/app/src/lib/components/Room*.svelte"
  - "src-skathi/app/src/lib/components/ShareDialog.svelte"
  - "src-skathi/app/src/host/share.ts"
  - "src-skathi/src/share_module.rs"
  - "src-skathi/share/**"
---

# Version 2: the room

What version 2's page adds to watching together. The wire and the reconciler are [sync](sync.md)'s; the whole is
[watch-together](../../docs/watch-together.md). `src-skathi/share/` sends a local file from player to player, a crate
apart behind `src/share_module.rs` (`native:share`): the sender's file is never opened for writing, and the engine's
peers are loopback ports only. Drive the panel with the `room:` steps of `FPUI_GLASS_SEQ` against
`go run ./services/relay`.

## What the room watches

- **A local file opened in a room is a copy of the room's film until it cannot be one.** `localOpen` (`lib/sync/content.ts`) tells the two apart, and a copy publishes nothing. The length is waited for before a local file is published (it is 0 at `file-loaded`): without it no guest can compare, and the reconciler stands down.
- **A film a member opens while the room watches another is theirs, and the room is asked or told** (`sync.own`, `wire.elsewhere`). Who may drive is asked in the panel ("Show to everyone" / "Just me"), with the members who cannot open it (`cannotOpen`); a guest of a host-only room is told once. Not asked: a room watching nothing, a room of one, the next file of the room's torrent. While it holds, and while a file is being identified (`wire.identifying`), `wire.shared` is false: nothing they do is published, nothing of the room moves their film, and they report `ready` with reason `elsewhere`. "Back to the room's film" is `backToRoom`.
- **The set-up's backdrop is no file to a room.** Ask "is something open here" with `fileHere` (`lib/sync/apply.svelte.ts`); a room joined meanwhile holds its film until `demo.on` ends (`sync.heldForSetup`).
- **A room's link is an address on the network**: `openContent` hands mpv only what `isStreamAddress` takes, since mpv's other schemes run filters and read local files, and the words are another member's.
- **The magnet a room hands out carries nobody's key.** `shareableMagnet` (`lib/source.ts`) keeps `xt`, `dn` and the trackers `isPersonalTracker` does not flag; `xs`, `as` and `ws` go. `contentOf` passes every room magnet through it, a remembered one too.

## Waiting, and the connection

- **What a member waits for is said in the swarm's words.** `readinessOf` (`lib/sync/ready.ts`) gives `no-peers`, `no-connect` or `slow`; `progressOf` is sent when it grows, at most every 10 s. `wait` and `host` go only to a relay that lists them (`wire.can`). The loading plate stays until the room's film plays (`sync.startingRoomFilm`) and offers UPnP (`turnOnPortForwarding`) where peers are seen and none connect; it is off by default.
- **A lost connection comes back as the same member.** `wire.svelte.ts` keeps `welcome.resume` in memory and sends it in `hello.resume` on every reconnect, with `hello.recreate` if the relay listed it; never on a first join. `hello.caps` lists `resume`, or the relay keeps no seat. Three pings missed in a row (`missedInARow`, 1.5 s each) or a clock gap over 12 s (a sleep) reconnect at once (`reconnectNow`). A create's code becomes `wantRoom`, or a reconnect makes a new room.
- **After a restart of the relay only the remade room's host restores it** (`isHost`), the rules it held and then the timeline, projected to now: a second restatement would put the room on what *they* last saw. `no_room` on a `recreate` is retried once, then `room_gone`. Leaving while disconnected still says `bye` (`releaseSeat`). Back alone, the player publishes what it plays (`restateAlone`).
- **At the end of the film the reconciler stands still, and whoever may drive moves on.** `reconcile` does nothing while `endOfFile.ended` within `END_MARGIN_S` of the length; `noteEnded` publishes one pause; the countdown runs only for a member who may drive (`roomHolds`), and the queue's neighbor is shared without asking (`sameQueue`), only from the film the room is still on.
- **A frame step publishes a pause at the frame reached, 250 ms after the last step**, and holds the reconciler off for a second (`holdFor`), unless something else was published or the room moved since the first press (`stepRun`). A paused room is met to the frame, once per revision (`framedRev`).
- **Whose file failed decides what is said.** The room's is `sync.failed` after the link box's grace (at once for a web page without yt-dlp). A member's own is `sync.ownFailed`: ready, so never "late"; then `reportLoadFailure`, and `backToRoom` if nothing opened meanwhile. `positionAt` never projects past the film's length.

## The panel

- **It stands beside the film and is not a layer over it** (`RoomPanel.svelte`, placed by `roomFit`, tested): under the title bar, over the control bar, across the window below 640px. It is in neither `overlays.any` nor `sheetOpen`: it dims nothing and holds no bars up; only across the window (`roomCovers`) does it count as over the video. Escape takes it after dialogs and menus. What stood at that edge makes room by `--side-reach` and `--side-low`.
- **It does not jump**: the film's line is first and one box in both states, notes stand under it, a new room shows its face at once (`faceOf`'s `creating`), and height glides (`layout-transition`). The rules are behind the gear, a guest of a host-only room sees "Host controls". The list ends in a mask (`bare`), not `ScrollFade`'s paint: the plate is see-through. Its words are `sync/panel.ts` (tested); of another member's file, only what they send.
- **The code's cells are drawn over one real field with `opacity: 0`**, so paste, undo and an input method are the field's.
- **A member's row is the name, what they are and what holds them up, connection bars, the host's "⋯".** The second line is words (`statusOf`), never a badge at the right; three bars are lit by `levelOf`, their words a tooltip (`linkTip`), and sweep for a member coming back (`SWEEP`, `lib/loop.ts`). "⋯" (`memberActions`) is the host's, each action only to a relay that lists it, at 35 % until hover or focus; rows without one keep its place.
- **"Nothing playing" and "people" are words, not controls**: no card or tile, the quiet heading; the film's line has one height in both states, a row's shape while the list arrives.
