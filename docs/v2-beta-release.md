# Shipping Frame Player 2 beside version 1

What is built, how a release is made and repaired, and the rules the two players keep towards each other. What
runs is `.github/workflows/release-v2.yml` (and `windows-libs-v2.yml`, `macos-libs-v2.yml`, `rust-v2.yml`) with
`src-skathi/src/update.rs` and `src-skathi/src/import_v1.rs`; where this file and they differ, they are right.

The plan this began as (the alternatives, how other players did it, the order of work, the sources of every
claim, the import's proposed strings) was here until commit `e94526e3`:
`git show e94526e3:docs/v2-beta-release.md`.

Marks: *inferred* follows from something checked, *not checked* says so. `<v2-bucket>` is version 2's storage
bucket. No real name of a bucket, an account or a machine belongs in this file.

## Decided

- **Version 2 is a separate application, "Frame Player 2", for good.** It never takes version 1's identity,
  folders or installation. "Beta" is a state of a version (`2.0.0-beta.N`), never part of a name, an identifier, a
  folder or a feed; 2.0.0 is an ordinary update.
- **The word "beta" stays visible until parity**, which `src-skathi/app/src/host/unavailable.ts` measures.
- **One feed from the first release.** A channel cannot be renamed, so it had its final name (`…-stable`) from the
  start. A pre-release channel comes only after 2.0.0, and only as a switch in the settings.
- **No Windows code-signing certificate for now**; macOS is signed and notarized.
- **No Homebrew cask for the beta.**
- **Version 2 reads version 1's data itself**, from a copy. Version 1 has no export.
- **Torrents are moved, never shared** ("Torrents"). Not built.
- **Announcements are one signed feed for both players**, and an entry has no kind: whom, where, when, and a post.
- **`frameplayer://` is version 1's; version 2 has `frameplayer2://`.**

## Identity: two players on one machine

| | Version 1 | Version 2 |
|---|---|---|
| macOS bundle | `Frame Player.app`, `app.frameplayer` | `Frame Player 2.app`, `app.frameplayer2` |
| Velopack package | — | `FramePlayer2` |
| Channels | — | `osx-arm64-stable`, `win-x64-stable` |
| Windows install folder | `%LOCALAPPDATA%\Frame Player` | `%LOCALAPPDATA%\FramePlayer2` |
| Data folder | `…\app.frameplayer` | `…\app.frameplayer2`, never inside the install folder |
| Single-instance key | `app.frameplayer` | `app.frameplayer2` |
| Windows ProgIds | `FramePlayer.<ext>`, `FramePlayer.Magnet` | `FramePlayer2.<ext>`, `FramePlayer2.Magnet` |
| URL scheme | `frameplayer://` | `frameplayer2://` |
| Keychain service | `app.frameplayer.opensubtitles` | `app.frameplayer2.opensubtitles` |

**What version 2 must not do:**

- **Never become the default for anything by itself.** On Windows it registers its own ProgIds and a
  `RegisteredApplications` entry, so it is offered in *Open with* and Default apps; it never writes an extension's
  default. The keys are written by Velopack's after-install hook and removed by the before-uninstall one. On macOS
  its document types have `LSHandlerRank` `Alternate`.
- **Never declare `frameplayer://`.** Two bundles with one scheme leave the opened application undefined.
- **Never write in version 1's folders.** Issue #81 is the shape of that mistake: a hidden window without a data
  directory of its own wrote into another copy's profile. One function resolves every path.

**The Windows portable copy** (`vpk`'s own zip) updates itself and keeps its state in `FramePlayer2-data` at the
portable root, beside the `current\` an update replaces. It registers itself for file types only when the viewer
turns that on, and never registers the scheme.

## Hosting

`<v2-bucket>` is a bucket of its own, served at `FEED_BASE` (`src-skathi/src/update.rs`). It is not a prefix in
version 1's bucket: a storage token can be limited to one bucket, so what version 2's release holds cannot touch
version 1's manifest, and the two prunes never meet. One folder a platform:

```
osx-arm64/  releases.osx-arm64-stable.json(.sig)   FramePlayer2-<v>-osx-arm64-stable-{full,delta}.nupkg
            Frame Player 2.dmg   Frame Player 2.pkg
win-x64/    releases.win-x64-stable.json(.sig)     FramePlayer2-<v>-win-x64-stable-{full,delta}.nupkg
            FramePlayer2-win-Setup.exe   FramePlayer2-win-Portable.zip
```

The installers' names carry no version, so a link to one stays right. `vpk`'s `RELEASES-*` and `assets.*.json` are
not uploaded: no client reads them.

| What | Name |
|---|---|
| Variables | `R2_BUCKET_V2`, `R2_PUBLIC_URL_V2`; for the library sets `R2_BUCKET_LIBS`, `R2_PUBLIC_URL_LIBS` |
| Secrets | `R2_V2_ACCESS_KEY_ID`, `R2_V2_SECRET_ACCESS_KEY` (`R2_ACCOUNT_ID` is shared with version 1), `V2_FEED_SIGNING_KEY`; Apple's are version 1's, with `APPLE_INSTALLER_CERTIFICATE` added |

While any of them is missing the gate prints which one and releases nothing.

### Channels

One channel for each system and architecture. SemVer orders `2.0.0-beta.N` below `2.0.0`. After 2.0.0 pre-releases
get `<os>-<arch>-pre` in the same package, and a copy that opted in reads both feeds and takes the higher version,
so nothing is published twice (*inferred*, not built).

### The manifest and its signature

Velopack's own feed, `releases.<channel>.json`, is the manifest; there is no second one.

- **The signature** is ed25519 over `"FramePlayer2 feed v1\n" + channel + "\n" +` the feed's bytes, in
  `releases.<channel>.json.sig` as 128 hex digits. The channel is inside the message so that one platform's feed
  cannot be served as the other's.
- **The public keys** are `src-skathi/update-keys.txt`, compiled into the host. To rotate: add the new key, ship a
  release signed with the old one, and only then sign with the new one and take the old line out.
- **The private key** is the `V2_FEED_SIGNING_KEY` secret (PKCS#8 PEM) with an encrypted copy offline. It is not
  version 1's key. Losing it would strand every installed copy.
- `scripts/feed-sign.mjs sign` refuses to write a signature that `update-keys.txt` would not verify, so a wrong
  secret stops a release before anything is uploaded.
- `SignedHttpSource` verifies before Velopack parses, and refuses a feed whose file names leave the folder
  (velopack#1135) or name another package.
- **Not covered: freshness.** Whoever can write the bucket can serve an older signed feed. That withholds an
  update and cannot install an old one, since Velopack does not downgrade.

## The release pipeline

**To release:** `bun run set-version-v2 release` at the repository root, commit, tag the commit `v<VERSION>`, and
push both: `git push --atomic origin main v<VERSION>` ("Changesets and changelog"). The tag starts the release;
a push to `main` alone releases nothing. A tag on a commit `main` does not contain is refused, and a version with
a GitHub release already does nothing.

**A rehearsal** is any other tag `v<VERSION>-…` (`v2.0.0-beta.125-try1`), on any branch: Windows alone is built,
packed and signed, and nothing is published. Delete the tag afterwards. It is how a changed `release-v2.yml` gets
the signing service's approval before a release waits for it ("Signing on Windows").

### The jobs

1. **`check`**: the tag against `src-skathi/VERSION`, the version's form, the configuration; a release or a
   rehearsal.
2. **`build`**, for `osx-arm64` on `macos-26` (the repository variable `V2_MACOS_RUNNER` overrides it) and
   `win-x64` on `windows-2025`: the library set, the page's gates and the notices (macOS), the build with
   `FP_VERSION`, the symbols to Sentry, the previous release (`vpk download`, checked against its signed feed, for
   the delta). macOS then packs, signs and notarizes, and makes its installers; Windows lays out and runs the trial
   pack. No clippy and no tests: `rust-v2.yml` runs them for every change to the crate.
3. **`sign-app`**, **`pack-windows`**, **`sign-setup`**: Windows signed ("Signing on Windows").
4. **`publish`**, only for a release, when both are built and Windows is signed: each feed cut to its newest three
   versions and signed; packages uploaded (`immutable`), then the installers and last the feeds (`no-cache`); the
   public feeds read back and verified; the GitHub release with the installers, this version's `.nupkg` files
   and `SHA256SUMS.txt`; the prune; the site asked to rebuild.

Nothing is uploaded until both platforms are built and signed, so a failure before `publish` leaves the bucket as
it was. "Re-run failed jobs" tries again with the same version and runs nothing that succeeded, Windows' signing
included. When the fix needs a commit, move the tag to it (`git push origin :refs/tags/v<VERSION>`, then tag and
push again), but only if `publish` never uploaded: packages are immutable by name, and a rebuild has other bytes.
After an upload, re-run the failed jobs or release the next version.

**Signing on macOS is `vpk`'s deep signing**: `bundle-macos.sh` lays the bundle out unsigned and
`vpk pack --signAppIdentity` signs every Mach-O in it with the hardened runtime. Version 1 signs its libraries
before the build; do not carry that order over.

**Retention**: a feed lists three versions. The prune deletes only the packages that neither the new feed nor the
one it replaced lists, because a copy may have read the old one a moment earlier. Every version stays on its GitHub
release.

### When something goes wrong

- **No `macos-26` to be had** (a job ends after 15 minutes with "The job was not acquired by Runner"): set the
  repository variable `V2_MACOS_RUNNER` to `macos-15`, and once the run has ended, "Re-run failed jobs"; Windows is
  not built or signed again. The job selects Xcode 26.3 and stops unless the SDK is a 26: an older SDK brings old
  window behavior back. Delete the variable when `macos-26` is back. *Not checked*: that a re-run reads the
  variable's new value; if it does not, cancel and push the tag again (deleted first).
- **A release whose GitHub assets are missing or incomplete is not repaired by the workflow**: the next push sees the
  tag and skips. Copies then download from the bucket, which is no update at all on a network that cuts the
  bucket's transfers. Upload the bucket's packages for that version, the bytes the signed feed already names:
  `gh release upload v<version> <files> --clobber`.
- **The Windows library set is missing**: the release stops and names the `windows-libs-v2.yml` run that will
  publish it. Run the release again after it.

### The libraries

A set is published once, under a hash of what decides it, in the libraries' bucket (`src-skathi/scripts/libs-v2.mjs`;
`v2-macos-arm64-<hash>`, `v2-win-x64-<hash>`). A published name is never written again.

- **macOS**: `macos-libs-v2.yml`, on a push that changes the inputs, on `main` or a `v2-mac-libs-*` / `v2-libs-*`
  branch: `scripts/build-macos-libs-v2.sh`, then `libmpv-smoke.py`, then the publish. A release that finds its set
  missing builds it for itself and does not publish it, so there is one writer.
- **Windows**: `windows-libs-v2.yml`, on `main` or a `v2-win-ffmpeg*` / `v2-win-libs-*` / `v2-libs-*`
  branch:
  `build-windows-libs.ps1` over `src-skathi/patches/windows-libmpv.txt` and `patches/windows/libs.lock`. It takes
  hours: libmpv, FFmpeg as DLLs with `ffmpeg.exe`, and the FFmpeg SDK the thumbnails compile against; casting's
  and playback's checks; the host's clippy and tests; the package's size against the set it replaces. When all of
  that is green its `publish` job uploads the set. The release never builds it.
- **Change a set on such a branch**, so that it is published before the change is merged. A pull request never
  publishes. A runner has no GPU, so the hardware encoders are only listed and tried.
- **Publish an earlier green run without building again**: a manual run with `publish_run_id`.
- **Publish by hand**, when the job cannot: take the `windows-libs-set` artifact of a run whose `libs` and `app`
  jobs passed, check it with `sha256sum -c`, make sure no run is publishing the same name, and upload **the archive
  first and the checksum second** (a fetch refuses an archive without one):

  ```bash
  aws s3 cp v2-win-x64-<hash>.tar.gz        s3://$R2_BUCKET_LIBS/ --endpoint-url https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com
  aws s3 cp v2-win-x64-<hash>.tar.gz.sha256 s3://$R2_BUCKET_LIBS/ --endpoint-url https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com
  FP_LIBS_URL=$R2_PUBLIC_URL_LIBS node src-skathi/scripts/libs-v2.mjs exists windows
  ```

- **To take newer subprojects**, empty `libs.lock` and push: the run resolves them, publishes nothing, and leaves the
  lock it wrote as the `windows-libs-lock` artifact. Commit that, and the next run builds and publishes.

### The client

- The page checks 3 s after the start, every six hours, and when the network comes back or stops being metered. A
  development build has no feed (`FPUI_UPDATE_FEED` and `FPUI_UPDATE_KEY` give it one; a local folder is read
  unverified).
- **A release is downloaded in the background, and the button appears when it is ready** ("Restart to update").
  Not pressed, it is applied as the player quits (`update::apply_on_quit`; `FPUI_UPDATE_APPLY=0` prevents it). A
  background download that fails says nothing.
- **No background download** with "Download updates automatically" off, on a metered or roaming connection, or in a
  Windows portable copy. The button then downloads on the first press and restarts on the second.
- A macOS copy run from the disk image or translocated cannot replace itself: it is told to move to Applications.
- **What's new** comes from the installed package's own notes (`update::installed_notes`), with no network. A fresh
  installation says nothing: only a start Velopack restarted into a version, or one after a kept
  `frameplayer.last-seen-version`, announces it.

**Two hosts, one signed feed.** A package is on the GitHub release and in the bucket, because some networks cut long
transfers from the bucket's host and let the small feed through. Which goes first is `HINT_URL`'s answer by the
request's country; the rule and its limits are in `.claude/rules/v2-build.md` ("An update's packages come from two
hosts"). The bucket is the faster one where both get through (19–36 MB/s against GitHub's 4–29 with stalls). The
feed stays in the bucket: its address is compiled in, and file names in it may not be URLs.

**The download is our own** (`update_fetch.rs`). Velopack's has no timeout and does not resume, so a connection that
died without a reset left the button at "Downloading" for good. Ours: 15 s to connect, 30 s without a byte ends an
attempt, five failed attempts in a row end the download. A `.partial` is resumed only when the `.resume` beside it
names that file's hash and size, because Velopack's patcher writes a `.partial` of the same name.

**Deltas.** A delta is built over the release before it, and Velopack's plan does not ask. The host keeps the plan
only when its deltas are exactly the feed's releases after the installed one and the local base package is that
version (`delta_chain_ok`); otherwise it takes the full package at once. A macOS copy has no base package until its
first update, so that one is always full. A patched package cannot be checked by its hash: the patcher rebuilds the
zip, and a correct one differs from the feed's.

**Not done, the owner's:** Cloudflare does not cache `.nupkg` by default. A cache rule for `*.nupkg` on the updates
host would serve them from the edge; the feeds and signatures must stay uncached.

### CI: the workflows on main

- Both versions live on `main`, each with its own release workflow, gated on its own version: a push releases
  neither unless its version moved.
- **Version 2's release starts from its tag**, version 1's from a push that moved its version. Version 1's tags
  are `v1.x.y`, version 2's `v2.0.0-beta.N` and then `v2.0.0`.
- **Every release of version 2, a beta too, is a full GitHub release and the latest one** (`prerelease: false`,
  `make_latest: true`), and version 1's never is (`make_latest: false` in `release.yml`). `/releases/latest` is
  therefore version 2's: nothing of version 1 may link to it.
- **The concurrency group is `release-v2`**: a release of each version may run at once, two of version 2 may not,
  because the second would read a feed the first is about to replace. The library workflows are separate, and each
  set has one writer.

**Changesets and changelog.** A change a viewer will notice brings a file in `.changeset-v2/` (its README has the
format). `bun run set-version-v2 release` writes the next beta into `src-skathi/VERSION` and
`changelog-v2/<version>.md`, and, when a changeset names `"@frameplayer/plugin"`, the kit's next version and its
`CHANGELOG.md`. The notes go into the packages, where the update button's tooltip reads them, and into the GitHub
release. Version 1's `.changeset/` and `changelog/` are another set: a fix in both players gets one of each.

## Velopack

What of it matters here (crate and `vpk` 1.2.161):

- `vpk` is a .NET tool: every machine that packs needs the .NET 8 SDK. macOS packages are built on a Mac only.
- `VelopackApp::build().run()` comes first in `main`; it may exit or restart the process.
- **The callbacks for install, update and uninstall exist on Windows only**, have 30, 15, 15 and 30 s, and can show
  nothing. So the import does not live in one.
- **It registers no file types and no schemes** (velopack#29): ours are written from those callbacks.
- **Uninstalling deletes the whole `%LOCALAPPDATA%\FramePlayer2`**, so nothing that must survive is kept there. The
  data directory is set explicitly: Skathi's default would land inside it.
- After 10 deltas it takes the full package by itself.
- Notarization works through a keychain profile, not an API key (velopack#762); `ci-keychain-macos.sh` makes one.
- Open upstream: #975 (macOS: the new bundle's signature is not checked before it is applied; our signed feed covers
  it), #1103 (a restart brings the player to the front), #1102 (an interrupted delta takes the full package).
- One maintainer. The feed is static files, so leaving Velopack would replace a client and not the hosting.

## Signing on Windows

The files are signed by [argon-chat/sign-action](https://github.com/argon-chat/sign-action), a reusable workflow
with Argon's certificate (the publisher Windows names is theirs). It works for repositories Argon has enrolled,
only for a `v*` tag pushed, from GitHub's own runners; it receives names and SHA-256s, never the files. Its rules
that shape the release:

- **It signs the files of an artifact, in a job of its own.** `vpk pack` signs in the middle: the app's files with
  its own `Update.exe` (`Squirrel.exe` in the package) and the launcher stub, before the package is zipped, then
  `Setup.exe` after the package is appended to it. So the pack runs twice, both times through
  `scripts/pack-windows.sh` with `vpk-sign.mjs` as the sign command:
  1. `build`: the trial pack, whose sign command copies each file vpk asks for into an artifact. Files Windows
     already trusts (the MSVC runtime) vpk does not ask for, nor the ones `SIGN_EXCLUDE` names: the seven FFmpeg
     DLLs, left unsigned at the service's request. The player, the stub, `Update.exe`, the installer, `libmpv-2.dll`
     and `ffmpeg.exe` are signed.
  2. `sign-app`: the first call signs them.
  3. `pack-windows`: the same pack, whose sign command puts the signed copy in place of each file, and stops if
     the file is not byte for byte the one that was signed, or if the two packs asked for different files. The
     signed files are checked first (`Get-AuthenticodeSignature`), and every `.exe` and `.dll` of the portable
     archive after, but the excluded ones.
  4. `sign-setup`: the second call signs the installer, which carries the package (and with it the signed files).
     The feed does not list it, so nothing else changes.
- **Names are unique within a call**, of letters, digits, spaces and `. _ - + @ ( )`; at most 20 files a call and
  100 a project a day. A release takes about a dozen and the installer: a few full re-runs a day, not more.
- **The first run of a changed `release-v2.yml` waits for Argon's approval**, up to an hour, in `sign-app`. A
  rehearsal tag gets the approval ahead of the release.

An installed copy does not look at the signature: an update is held to the feed's SHA-256, and the feed to our key.
So a signed release updates an unsigned installation like any other.

What a viewer met while the installer was unsigned, and still meets on an older installer: the browser may call
the file uncommon; SmartScreen asks (**More info**, then **Run anyway**), once per download; Smart App Control
blocks it with no way around. Smart App Control judges every DLL too, so the unsigned FFmpeg DLLs may still be
refused where it is on (*not checked*).

## Migration

### Where it stands

Built: onboarding's version 1 card, whose import runs at the set-up's last step, and Settings → General → "Import
from Frame Player 1", which can be repeated. The rule for it is in `.claude/rules/v2-data.md` ("Version 1's data is
read only from a copy").

- **Found**: the installed copy on both systems. On Windows also a portable copy, by the magnet candidacy's command
  or a folder the viewer chooses. The screen does not name a version.
- **Running**: macOS by the bundle identifier. Windows by the store's `LOCK`, which the web view keeps open: the store
  is asked, not a list of processes. The step waits and never quits version 1.
- **Read**: the web view's store from a copy that is deleted afterwards. macOS through the system's `libsqlite3`,
  Windows through `rusty-leveldb`. The Windows reader is tested against a store Chromium wrote
  (`src-skathi/src/import-fixture/`) and **not yet against a WebView2 profile of a real version 1**.
- **Merged** at the next start, before the page reads its stores (`src/relaunch.rs` restarts the player for it).
- **Files**: subtitle fonts, the viewer's own OpenSubtitles key, and `mpv.conf`'s active lines that this player's file
  does not set. Left out of those: options about version 1's own window and folders, options that run something,
  listen, or write a file (filter chains among them), mpv's own records of what is played, and any line that is not
  an option's plain name, which mpv would refuse at its start together with all the others.

Not taken: the window's geometry, `thumbs` (its default changed sides), `tv-devices`, `handler`, storyboards and
other caches, yt-dlp, the `resume` snapshot.

Not built: **the torrents** (below; the screen says they stay in version 1), the OpenSubtitles sign-in (the viewer
signs in again), version 1's version number on the screen.

### Reading version 1's data

| Store | Windows | macOS |
|---|---|---|
| Every `frameplayer.*` key | `%LOCALAPPDATA%\app.frameplayer\EBWebView\Default\Local Storage\leveldb\` | `~/Library/WebKit/app.frameplayer/WebsiteData/Default/<salt>/<salt>/LocalStorage/localstorage.sqlite3`: `ItemTable(key TEXT, value BLOB)`, values in UTF-16LE |
| `mpv.conf` | `%APPDATA%\app.frameplayer\` | `~/Library/Application Support/app.frameplayer/` |
| Fonts, `opensubtitles.key`, `bin/` | `%LOCALAPPDATA%\app.frameplayer\` | the same folder |
| Torrents, caches | the same folder | `~/Library/Caches/app.frameplayer/` |
| A portable copy's | `.data\{config,data,cache,webview}` beside the executable | — |

- **Copy the store's whole folder and open the copy.** Opening a WAL database can create `-wal` and `-shm` beside it
  even for reading, and the import may leave nothing in version 1's folders.
- **Never copy a store in use**: a LevelDB folder copied while it is written mixes files of different moments.
- **An `EBWebView` folder does not prove that version 1 was used** (issue #81 created one on a machine without it).
  Only a store with `frameplayer.*` keys does.

### Merging two sources

The import may be repeated, and may come from two copies of version 1. The rules are `RULES` in
`src-skathi/app/src/lib/import-v1/merge.ts`:

- **The destination's privacy wins.** With the history off on either side, nothing about a video is taken; folders
  excluded on either side filter every store that names one.
- **The newest entry wins**, by its own time. One without a time is taken only where there is none here.
- **What was forgotten here stays forgotten.** `clearHistory` and `forgetRecent` leave a time
  (`frameplayer.forgotten`), filed under a hash of the identity, and an entry older than it is not taken.
- **A setting is taken only where this one still has its default**, field by field for an object.
- **It is an allowlist.** A key the importer does not know is dropped and named in the log, never copied: a store of
  watched paths that version 1 adds later must not slip through unfiltered.
- **One way.** What is watched in version 2 does not go back, and the screen says so.

### Torrents

Not built. What was settled about version 1's store, and the rules for the move:

**Sharing one download folder is refused.** Version 1 may delete anything in its own cache folder and every folder
named by an info hash in a chosen root (`is_ours`, `src-tauri/src/torrent/dirs.rs`). A shared root is exactly the set
it is allowed to delete; on macOS version 2 would go on writing into files already unlinked. Copies of version 1
already installed can never be taught otherwise.

**The move:**

1. **A whole torrent folder, never single files.** Version 1's next start drops a torrent whose folder is gone
   (`prune_orphaned_store`); one with files missing would have them made again, empty.
2. **A rename on the same volume**: from version 1's cache into version 2's, or, for a chosen root, into a
   `Frame Player 2` folder inside it, which becomes a root of version 2.
3. **The destination is held to version 1's own rule.** Read its `.roots.json` and refuse a destination that is one of
   its roots or inside one (that child of a chosen root excepted), whose parent is its cache folder, that contains
   that folder, or whose name parses to an info hash. A path that cannot be made canonical is refused.
4. **Across volumes, copy, verify, register, and only then delete**, after a check of the space that is really
   allocated and with the holes of sparse files kept.
5. **Version 1 must not be running**, asked again before each folder. On macOS a rename under a live torrent leaves
   librqbit writing to a path that no longer exists; on Windows it fails.
6. **A journal, written before each step**, so that a start after a crash can go on or go back: `planned`, `renamed` or
   `copying`, `copied`, `verified`, `registered`, `source-removed`, `done`. Nothing at the source goes before
   `registered`.
7. Version 2 adds each torrent from version 1's `.meta` copy, with no network, and does not take over its resume
   data: one hash of the files at the first open (3.2 s for 7.5 GB).
8. The viewer agrees by a switch, "Remove them from the old version's folder", on by default.

**What stays unsolved**: version 1 can start between a check and a rename, and shows an empty row until its next start.
No data is lost. A "continue watching" card there downloads a moved torrent again into its own folder; items 6 and 7
of [v1-backports.md](v1-backports.md) would tidy that up.

### Privacy

Nothing the import reads leaves the machine, and no request is made for it. Its log carries counts and the names of
keys, never a value or a path. Storyboards are not taken, so a private folder cannot leak one.

## The announcement feed

One signed feed (`announce/feed.json` and `.sig` on version 1's update host) for both players. The schema, the key
and the vectors are `shared/announce/`; version 2's reader is `src-skathi/src/announce.rs` with
`app/src/lib/announce.svelte.ts`.

- **It has a key of its own**, not an update key, and a `serial` that only grows: a player refuses a lower one than it
  has seen. A missing file, a bad signature or an unknown `format` draw nothing.
- **Read** from the verified cache before the first frame, then 5 s after the start and every six hours. No cookies, no
  identifiers. "News and invitations" (Settings → General) turns the request itself off.
- **Links and media only on hosts compiled in**; it never names an update package, and the page opens in the browser.
- **Targeting** is by player (`v1`, `v2`), platform, `minVersion`, dates and a share drawn on the device.
- **It never carries a color or a font**: it says `accent` or `quiet`, and each player answers in its own look. The name
  and the tag are separate fields, so "Beta" goes by an edit of the feed.
- **Never shown** at a start with a file, in fullscreen or the mini player, while casting, in a room, during
  onboarding, or at the very first start. The film's title comes before the button's words.

### Where version 2 stands

Built. Left: a test publish read by a development build (`FP_ANNOUNCE_URL`), then the entry for version 2 itself.

### Publishing

By an agent, on the owner's word, after previews: `announce new`, `check`, `preview`, `publish --to test`,
`publish --to live`, `off <id>`. Drafts and the workflow are in a private repository, because a draft in a public one
is the announcement. The key is a secret there with an encrypted copy offline; the agent starts the workflow and never
holds it. Media goes up first, under names made from its content, and the feed last; then it is read back and verified.

### Room invitations

The relay serves `/j/<code>`. Version 2 copies `/j/<code>?v=2`, and the page offers both players, the link's own
first (`services/relay/page.go`, `openLinks`). A relay that does not know the parameter ignores it. The scheme is
declared in the macOS bundle and registered on Windows by an installed copy only; the uninstall hook takes it out.
Not checked: what version 1 does with a link that names version 2.

### Video in a post

- A post lists its sources in order, and the next is tried when one does not answer.
- **Version 1**: YouTube needs a wrapper page served over HTTP, since an embed from `tauri://localhost` sends no
  Referer and answers "Error 153" (WKWebView). A file plays in `<video>` with subtitles through a blob `<track>`.
- **Version 2** has neither `<video>` nor `<iframe>` switched on: a file plays in the player itself, outside the history
  and the resume snapshot (`announce/played.ts`), and a YouTube one opens `<site>/embed` in the browser. There is no
  way back to the post yet.
- Media is served `no-store`. No video was left in WebKit's or Chrome's caches; WebView2 was not checked.

## From beta to 2.0.0

1. **2.0.0 is an ordinary update** on the channel every copy follows. The gate is parity: no `missing` row in
   `unavailable.ts` that a viewer of version 1 would notice, or each remaining one accepted by name.
2. The word "beta" goes from the version, the site and the feed.
3. Version 1's last releases announce version 2. The last one can download its installer, held to the size and
   SHA-256 in the signed feed. It does not remove itself.
4. Version 2 offers "Remove Frame Player 1" only after an import that succeeded: version 1's own uninstaller on
   Windows, the Trash on macOS. Its data folder stays, and a portable copy is never removed.
5. Version 1's bucket and manifest stay online. Some viewers will stay on it.

## Still to check

- **Version 1's folders before and after.** List and hash every file under `%APPDATA%\app.frameplayer`,
  `%LOCALAPPDATA%\app.frameplayer`, `%LOCALAPPDATA%\Frame Player` and any portable copy (on macOS under
  `~/Library/{Application Support,Caches,WebKit}/app.frameplayer`), before and after installing, running, importing,
  updating and uninstalling version 2. Compare the lists as well as the hashes: a new `-wal`, `-shm` or `LOG` is a
  failure too.
- The Windows importer against the profile of a real version 1.
- An update of a copy in `/Applications` from an account without administrator rights.
- That an updated Windows copy carries no `Zone.Identifier`.
