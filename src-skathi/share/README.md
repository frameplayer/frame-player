# A film sent to the room, from player to player

V2-37 ([the plan and what it found](../../docs/ROADMAP-v2.md)): a library the player sends a room's film with
(`../src/share_module.rs`), and `share-lab`, a program that measures it between two homes. The library asks nobody and
does not count the guests: both are the player's. `share-lab` and its relay road are behind the feature `lab` (on by default), which
the player does not take.

## Two homes

Build it on each side (`cargo build --release`), or take it from the artifacts of the "Share lab" workflow (the
Mac's is a tar, which keeps it runnable).

```bash
share-lab net                          # on each side: what this network does to UDP
share-lab send film.mkv                # prints an invitation
share-lab get INVITATION --mbit 12     # watches three places with a stopwatch, then fetches the rest
share-lab get INVITATION --play        # an address to open in a player instead
```

`send`, and `get` with its stopwatch, print a last line of JSON. It has no address, name or file in it and can be pasted anywhere.

| It says | It means |
|---|---|
| `"udp":"stable"` | an ordinary router: the other side can be told where to send |
| `"udp":"per-destination"` | a new port for everybody: only a router that is not strict will be reached |
| `"route":"same-network"` | both are in one home, so nothing was tested |
| `"why":"silence"` | nothing of the other side's arrived |
| `"why":"one-way"` | theirs arrives, ours is not answered |

Tailscale may stay on: its addresses are never offered. A VPN that carries all traffic (an exit node too) is the
network then, so write down that it was on. `get` refuses to write over a file that is already in the folder.

What the other side learns: your IP address, as with any direct connection. The two STUN servers asked (Cloudflare's
and Google's) see it too. The relay passes the offers on and cannot read them: the invitation's second half is the key.

## Here

| File | What |
|---|---|
| `src/net.rs` | finding a path and connecting over it; `tests/nat.rs` tries it on every pair of imagined routers |
| `src/tap.rs`, `src/stun.rs` | one UDP socket for QUIC, STUN and the checks |
| `src/keys.rs` | the invitation's secret: sealed offers, signed checks |
| `src/metainfo.rs` | hashing the file; reading another member's metainfo, which is not trusted |
| `src/engine.rs` | the torrent session, on loopback only; the sender's file behind a storage that cannot write |
| `src/bridge.rs`, `src/share.rs` | a member as a local port; a task per member that keeps the link |
| `src/room.rs` | offers through the relay, sealed with the invitation's secret (`share-lab`'s road, not the player's) |
| `src/watch.rs`, `examples/line.rs` | a viewer with a stopwatch; the same over an imagined line |

`cargo test` takes about 20 s. `cargo run --release --example line` takes about a minute and prints the plan's table.
