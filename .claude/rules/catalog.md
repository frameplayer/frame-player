---
paths:
  - "src-tauri/src/catalog.rs"
  - "{src,src-skathi/app/src}/lib/catalog.svelte.ts"
  - "src/lib/components/CatalogDialog.svelte"
  - "services/tmdb/**"
  - "src-skathi/src/catalog*.rs"
  - "src-skathi/app/src/host/catalog.ts"
  - "services/cloudflare/tmdb/**"
  - "src-skathi/app/src/lib/components/CatalogDialog.svelte"
  - "src-skathi/app/src/lib/covers/**"
  - "src-skathi/src/covers.rs"
---

# catalog — the short form

The short form of [`docs/rules/catalog.md`](../../docs/rules/catalog.md): the modules this area is made of,
its rules one paragraph each, and the commands that exercise it. Claude Code loads this file
by itself when a file it covers is opened with Read/Edit/Write — not when one is read through
Bash, which is why `CLAUDE.md` says to read it before changing the area.

Each line is the rule; the chapter it links to is the whole of it.

**Two generations.** Version 2's host has its own copy of `catalog.rs`, without Tauri (`src-skathi/src/catalog.rs`), behind `native:catalog` (`src-skathi/src/catalog_module.rs`: every call is started and answered by its `done` event on the host's network runtime, as `native:torrents` is), and its page carries a copy of the page side that reaches it through `src-skathi/app/src/host/catalog.ts`. Every rule here holds for both, and a fix to one of those files is made in both generations. What differs in version 2: a release's `.torrent` is cached in version 2's own torrent state folder (`torrent::cache_metadata` there), and a call that panics is answered as an error rather than never.

## Modules

| Path | What lives there |
|---|---|
| `src-tauri/src/catalog.rs` + `src/lib/catalog.svelte.ts` + `CatalogDialog.svelte` | Finding something to watch: TMDB for *what* (posters, localized titles, seasons) and a Torznab-compatible indexer for *where from* (trackers, quality, dubs, seeders, a magnet). On by default with a switch to turn it off; the metadata proxy and the indexer are both settings. See "The catalog" below |

## Rules

- **The catalog is two services and one rule about which answers what.** A metadata service says *what* to watch — posters, localized titles, descriptions, how many seasons a series has — and a Torznab-compatible indexer says … → [catalog](../../docs/rules/catalog.md)
- **A release's tracks are read on a click, and leave nothing behind.** Version 2's Tracks button asks the VPN question, adds the torrent to the one session, holds it while FFmpeg reads the main file's headers over the loopback server, and forgets it afterwards only by the path of the folder the host says the add created (`TorrentInfo.created`, `None` when any recorded root is gone or unreadable) and only if nothing opened it meanwhile; it joins the swarm, so never for a whole list … → [catalog](../../docs/rules/catalog.md)
- **A torrent opened from the catalog keeps its title's pictures, and its card shows them until it has a frame of its own.** Version 2 only. Backdrop first, else the poster; a history frame ("Recently watched" included) replaces them; nothing with the catalog off; an older torrent is looked up once, never because of a launch, and the answer stored … → [catalog](../../docs/rules/catalog.md)
- **Covers send a title read from a file's name and decide here.** Version 2 only, behind *Look up covers* and the catalog switch: a search (≤200 characters, never a path, hash or duration), details for at most three candidates, posters by display size through the catalog's CDN/proxy choice; one lookup per series or torrent, "none" kept 30 days; what TMDB said renewed by id after 150 days and dropped at 180, their terms' limit; the TMDB logo and notice stand in Settings, About, not on the start screen; matching in `covers/score.ts`; no `/match` endpoint; the service rate-limits per client address (`services/tmdb/ratelimit.go`). → [catalog](../../docs/rules/catalog.md)
- **The default metadata proxy has a mirror, and the road that worked is the posters' road too.** `mirror::fetch` (3 s connect, 6 s read, body read inside) tries the mirror on a network failure only; a status is an answer. `followRoad` copies the road into `catalog.proxyRoad` after each list request, since `/health` is too small to meet a front that cuts after a few kilobytes. … → [catalog](../../docs/rules/catalog.md)
- **The metadata proxy on Workers is the code behind a cache, never in front of one.** It runs only on a miss: the token needs `Vary`, a stored answer's lifetime is `cloudflare-cdn-cache-control` (under TMDB's six months), a failure is `no-store`, and nothing is logged; … → [catalog](../../docs/rules/catalog.md)
