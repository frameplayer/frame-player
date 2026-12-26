# Shipping

Signatures, what the two systems think of unknown software, and the update path of version 1: the reasons and the
measurements. The rules are in [`rules/build-and-release.md`](rules/build-and-release.md); version 2's release is
[v2-beta-release.md](v2-beta-release.md). The longer text was here until commit `e94526e3`
(`git show e94526e3:docs/distribution.md`).

## macOS

### The chain, and why its order is not free

Sign the native libraries → build → notarize the app → staple → repack the updater archive → build the disk image →
sign, notarize and staple that.

- **The libraries are signed before the build.** They are copied into the bundle with the signature they have, and
  notarization refuses an ad-hoc one. Signing them inside the finished bundle breaks its seal.
- **The updater archive is repacked after stapling**, because the bundler writes it during the build. Otherwise the disk
  image is right and every automatic update carries a bundle without its ticket.

### The hardened runtime

Notarization needs it, and it is two restrictions:

- **Executable memory.** mpv's LuaJIT needs *allow unsigned executable memory*. *Allow JIT*, the one whose name fits,
  does not help: this LuaJIT does not use the system call it permits, and the process dies with "Invalid Page".
- **Library validation.** Every library must carry the process's team identifier. Ad-hoc code has none, so the app dies on
  its first library. **The hardened runtime is therefore on only when there is a certificate**, and a clean checkout
  still builds a working ad-hoc app.

Three traps:

- The bundler signs with the hardened runtime whenever an entitlements file is named, whatever the flag says. Turning it
  off means clearing both.
- A probe that loads the libraries proves nothing about the bundle. Only starting the bundle does.
- Deep signature verification passes on the broken bundle.

### Gatekeeper's two paths, which decide the unsigned case

| Verdict | What the viewer sees |
|---|---|
| `code has no resources but signature indicates they must be present` | "is damaged and can't be opened", **with no way out** |
| `rejected` | "Apple cannot check it for malicious software", with **Open Anyway** in Privacy & Security |

A build with no bundle signature takes the first path. An **ad-hoc signature** seals the bundle and moves it to the
second, which is why that path is kept for whoever builds from the repository. Since macOS 15 a right click → Open no
longer gets around it.

### The rest

- **The transparent window uses a private interface**, which rules out the Mac App Store. Accepted.
- **The disk image is laid out by a separate tool.** The bundler's own drives the Finder, and on a machine without a
  session it silently ships an image that opens as a plain folder.
- **Homebrew is a tap in a repository of its own**, because the short form of `brew tap` expands to a fixed repository
  name; Homebrew's own collection has a popularity bar. The cask says `auto_updates`, so `brew upgrade` leaves the player
  to its own updater. It points at the **release asset** and not at the bucket, which keeps only a few versions, and it
  declares Apple silicon. It is updated after the release is out, with a deploy key.

## Windows

### SmartScreen reputation

It attaches to the file's hash and to the publisher in the certificate. Unsigned, every build starts from zero. With an
organization-validated certificate it accrues to the publisher, over hundreds to thousands of installs as reported. An
extended-validation one buys it at once. Private keys must live in hardware since 2023, so automated
builds need a cloud signing service.

### Replacing the files instead of reinstalling them

The NSIS installer removes the old version and unpacks solid LZMA, and no code after its call ever runs. The update that
ships is the installation as a zip, swapped file by file. What Windows allows with the process running and the image
mapped was measured first:

| | |
|---|---|
| rename a loaded DLL inside its directory | works |
| rename the running `.exe` | works |
| create a new file at the name just vacated | works |
| **delete** the renamed image | **access denied** |
| delete it once the process has exited | works |
| rename a *directory* holding a loaded DLL | works |

So the relaunched copy waits for `--after-update=<pid>` and removes the leftovers. Files are renamed one by one because
that can be rolled back one by one.

**The compression table**, for the same 259.8 MB installation:

| | Size | Needs |
|---|---|---|
| `-setup.exe`, solid LZMA | 85.6 MB | — |
| zip, deflate level 9 (ships) | **105.9 MB** | nothing: `flate2` is already in the tree |
| zip, zstd level 19 | 93.0 MB | a C codec in the reader, and a zip writer of our own |

The better lever is still untouched: on Windows libmpv and the thumbnail sidecar carry separate copies of FFmpeg.

**No path may be added**, because the uninstaller deletes a list written when it was built, and only an installer run
writes a new one. Such a release goes through the installer once. An `RMDir /r "$INSTDIR"` would solve it and would also
delete `D:\Utilities` for whoever installed there. **A path that was dropped stays on disk and refuses nothing**: the
installer's `/UPDATE` leaves it too, and refusing made every later update download both artifacts.

The set on disk is read by walking the installation, and the payload's manifest lies outside the folder that is
installed. A payload packed wrongly therefore costs a release its fast path and cannot break an installation.

### A copy that lives in its own folder

**What stays outside the folder**: the OpenSubtitles password (the alternative is a password in a folder people copy to
others) and the shell registration, because Windows has no folder-local form of a protocol handler or a file type. The
copy registers itself unless the switch is off. Whoever ran last owns the association; a folder that is just deleted
leaves dead keys. What was displaced is kept and put back, and nothing is undone unless something was displaced.

**The window is made in code** for its data folder: the configuration refuses an absolute one ("is not a relative path,
ignoring config"). An ordinary installation passes no folder and so keeps the one it always had, watch history included.

**The installer's checkbox is on the welcome page because no other can be reached**: `MUI_PAGE_CUSTOMFUNCTION_SHOW` is
taken by the first page after it. Three details keep it safe:

- it is ticked already when the marker is there;
- it acts only when the page was shown, since the updater runs the installer silently and would otherwise move a portable
  copy's state back into the profile;
- the cleaning is in PREUNINSTALL, because the template's own `RMDir "$INSTDIR"` runs before POSTUNINSTALL.

**WebView2 is the one dependency the archive cannot carry**, and without it there is no window to say so in. A missing
runtime is installed with Microsoft's bootstrapper, and failing that the player says so and opens the download page.
Carrying it would add about 75 MB and a file set of its own, which the in-place update cannot serve.

### Testing the Windows update

The whole client path runs locally against a copy of a real installation, with no release and no signing key. **Only a
debug build** reads `FP_UPDATE_ENDPOINT` and `FP_UPDATE_PUBKEY`, and only it accepts `http://`, so a throwaway key and a
loopback server stand in while the signature check stays.

```bash
bun run tauri build --debug --no-bundle
powershell -ExecutionPolicy Bypass -File scripts/update-test.ps1 -WithRegistry
```

The script makes the key, packs and signs a payload with `pack-windows-update.ps1` as the release does, and starts a copy
of the installation with a few bytes added to its executable and a script. Nothing outside the temporary folder changes,
except that `-WithRegistry` points the uninstall entry at the copy and puts it back at the end. `-Auto <seconds>` presses
the button by itself (`FP_UPDATE_AUTO`). Not covered: the page's progress listener and resume snapshot, and the release
workflow.

Two traps in PowerShell scripts:

- **Nothing but ASCII inside a quoted string.** Without a byte-order mark PowerShell 5.1 reads the file in the ANSI code
  page, where the last byte of an em dash becomes a closing quote. A whole function disappeared with no syntax error.
- **`$env:X = ''` deletes the variable**, so an empty `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` leaves the signer waiting at a
  prompt. Pass `--password=`.

### Windows on ARM

- The ARM64 `libmpv-2.dll` imports `vulkan-1.dll` too. LunarG publishes the ARM64 runtime under the platform name `warm`.
  BtbN's `winarm64` FFmpeg is laid out like `win64`.
- **Built on an ARM64 machine, not cross-compiled**: the tests could not run otherwise, and bindgen would read ARM64
  headers with an x64 libclang.
- **An x64 copy on an ARM64 machine stays x64** until somebody runs the ARM64 installer over it. The issue report marks
  it `x86_64 (emulated on ARM64)`.
- Seen on a Snapdragon Surface Laptop with Windows 11 26H1: it installs, decodes with `d3d11va` and shows thumbnails.
  Over an x64 installation the installer asks to remove that first, and settings and history survive. Thumbnails of 4K
  HEVC 10-bit at 60 fps appear slower, as they are decoded in software.

### A store listing

Possible for the Microsoft Store, and it would buy trust and discovery. In the way: the installation is per user and
unpackaged, components lie beside the executable, and **a packaged application's file system is virtualized**. A project
and not a checkbox.

## Releases

Version 1's number is in four files: the package manifest, the bundler's configuration, the crate's manifest and its
lockfile. They cannot be one, because the release gate reads the bundler's literal and a crate cannot read JSON.
`bun run set-version` writes all four, each through an anchor that must match exactly once, and with no argument reports
whether they agree.

A missing signing key or credential does not fail a build: the feature that needs it says that this build has no key.
