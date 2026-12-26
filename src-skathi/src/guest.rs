//! Another window of the player: a second process, started by one that runs ("Open in a new
//! window", ROADMAP-v2 V2-13).
//!
//! Skathi runs one page per process (one runtime, one document), and the host has one mpv and one
//! video layer, so a window that plays something else is a process of its own. Two processes on one
//! data folder would overwrite each other: the page's storage is one file written whole, and the
//! torrent session is one file too. So the new process is a **guest**: its data folder is a folder
//! of its own under the cache (`guests/<id>`), filled with a copy of the settings as they are at
//! that moment, and deleted when it ends. What a guest changes in the page's storage — a setting,
//! the watch history, a position — is handed to the first player to keep (`guest_save.rs`); what
//! it changes in the files beside it (mpv's settings, a font, yt-dlp) and what it downloads from a
//! swarm ends with it.
//!
//! A guest is told by its environment: `FP_GUEST_DIR` (its folder, which `commands::data_dir` and
//! `cache_dir` answer with), `FP_GUEST_ROOT` (the folder all guests live in) and `FP_GUEST_ORIGIN`
//! (the first player's data folder), so a guest that opens a window makes a sibling, not a guest of
//! its own. It does not make it itself while the first player runs: it asks that one to
//! (`guest_ask.rs`), whose settings the copy is of and which alone can write them out first. The
//! system itself is not a copy: a guest does not change the default player (`macos/default_app.rs`)
//! or register the file types (`windows/shell.rs`), whose record of what to give back would go with
//! its folder, and does not update (`velo::not_updatable`). The account in the system's keychain or
//! Credential Manager is the first player's alone: a guest reads none and files none
//! (`credentials.rs`), and a subtitle it downloads stays in its folder.
//!
//! The same on both systems; what differs is how a process is asked after and started, and how the
//! shaders are linked. On Windows the single instance (`"singleInstance"` of sk.config.json) would
//! hand a second start of an installed copy to the running player, so a guest is started with
//! `SK_SINGLE_INSTANCE=0` and without Skathi's desktop launch (`windows/app.rs`): it neither hands
//! its own start over nor takes the instance's pipe, so a file opened from Explorer while it runs
//! goes to the first player, never to a guest. With the first player closed, the next start from
//! Explorer is a first player again (no guest holds the instance), and its sweep leaves live guests be.
use std::path::{Path, PathBuf};

const DIR: &str = "FP_GUEST_DIR";
/// Which guest this is among those open when it was started, from 1: where its window stands.
const INDEX: &str = "FP_GUEST_INDEX";
/// The files a guest opens at its start, a JSON array: a name may hold any character.
const FILES: &str = "FP_GUEST_FILES";
const ROOT: &str = "FP_GUEST_ROOT";
const ORIGIN: &str = "FP_GUEST_ORIGIN";
/// The file in a guest's folder that names its process; a folder without one is still being made.
const PID_FILE: &str = "guest.pid";
/// What is copied from the first player's data folder: the page's storage, mpv's settings, the
/// small files the host keeps beside them, the imported subtitle fonts, yt-dlp and, by `NETWORKS`,
/// the networks for animation. Copied and not linked, though the last three may be large: a guest
/// can remove a font or the networks or update yt-dlp, and that must end with it too (on APFS a copy is a clone, which takes no room until it is written; on NTFS
/// it is a copy, a few megabytes each). `default-handlers.json` is macOS' alone (`default_app.rs`).
const COPIED: [&str; 8] =
    ["localStorage.json", "config", "default-handlers.json", "preview-verdicts.json", "graphics.json", "opensubtitles.key", "subtitle-fonts", "bin"];

/// The networks for animation, which a guest can do without: a copy that failed, as while the first
/// player deletes them, is a guest that offers their download. What is compiled from them is made again.
const NETWORKS: &str = "upscalers/animejanai";

/// This process's own data folder when it is a guest.
pub fn dir() -> Option<PathBuf> {
    std::env::var_os(DIR).filter(|d| !d.is_empty()).map(PathBuf::from)
}

/// Whether this process is a window opened by another.
pub fn is_guest() -> bool {
    dir().is_some()
}

/// Whether this process may delete a file the page's records call its own download. The first
/// player: always. A guest's records began as a copy of the first player's, and its own downloads
/// are all in its folder (`opensubtitles::save`), so only a file there is its own.
pub fn may_delete(file: &Path) -> bool {
    dir().is_none_or(|dir| file.starts_with(dir))
}

/// The files a guest was started with, once. Not on its command line: an argument is resolved
/// there (a link followed to its target), and a file handed over by the system is opened under the
/// name it was given, which is what says it is a `.torrent`.
pub fn take_files() -> Vec<String> {
    let files = std::env::var(FILES).unwrap_or_default();
    std::env::remove_var(FILES);
    serde_json::from_str(&files).unwrap_or_default()
}

/// Which window this is among those open when it started: 0 the first player, 1 its first guest.
/// The page steps a guest's window aside by it, so a new window does not cover the one it came from.
pub fn index() -> u32 {
    std::env::var(INDEX).ok().and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// Whether a folder is among the guests' folders, which are made and removed with their windows:
/// nothing a viewer keeps may be put there.
pub fn holds(path: &Path) -> bool {
    path.starts_with(root())
}

/// The folder every guest's folder is in: the first player's cache. A portable copy keeps its cache
/// in its own folder (`commands::cache_dir`), so its guests are there too, and nothing leaves it.
fn root() -> PathBuf {
    std::env::var_os(ROOT).map_or_else(|| crate::commands::cache_dir().join("guests"), PathBuf::from)
}

/// The first player's data folder: what a new guest's settings are copied from.
pub fn origin() -> PathBuf {
    std::env::var_os(ORIGIN).map_or_else(crate::commands::data_dir, PathBuf::from)
}

/// Start another window that plays `paths` (none: its start screen).
pub fn open(paths: &[String]) -> Result<(), String> {
    use std::process::{Command, Stdio};
    // A guest asks the first player, whose settings the new window is a copy of: that one writes
    // them out first (guest_ask.rs). When it is not running they are all on disk, and the copy is
    // made here.
    if is_guest() {
        if let Some(answer) = crate::guest_ask::ask(&crate::guest_ask::socket(&origin()), paths) {
            eprintln!("[guest] a window asked of the first player: {answer:?}");
            return answer;
        }
    }
    let root = root();
    sweep(&root);
    // After the sweep, what is left are the guests that run.
    let open = std::fs::read_dir(&root).map_or(0, |entries| entries.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).count());
    let dir = root.join(format!("{:016x}", rand::random::<u64>()));
    std::fs::create_dir_all(dir.join("cache")).map_err(|e| format!("new window: {e}"))?;
    // This process's name until the guest's replaces it: a copy that takes long is not swept by
    // another window being opened, and one whose opener died is.
    if let Err(e) = std::fs::write(dir.join(PID_FILE), std::process::id().to_string()) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!("new window: {e}"));
    }
    let origin = origin();
    // A guest without the settings it was promised is not started: the caller keeps the files.
    if let Err(e) = fill(&origin, &root, &dir) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!("new window: {e}"));
    }
    // A guest downloads no database of openings for its own short life (`skip_times.rs`): it gets a copy.
    crate::skip_times::copy_for(&dir.join("cache"));
    let exe = std::env::current_exe().map_err(|e| format!("new window: {e}"))?;
    let mut command = Command::new(exe);
    command.env(FILES, serde_json::to_string(paths).unwrap_or_default()).env(DIR, &dir).env(INDEX, (open + 1).to_string()).env(ROOT, &root).env(ORIGIN, &origin).stdin(Stdio::null());
    // A run's in-process drivers are that run's: inherited, each window would repeat the steps
    // that opened it. A test hands the new window its own through `FPUI_GUEST_SEQ`.
    command.env_remove("FPUI_GLASS_SEQ").env_remove("FPUI_FS_TEST").env_remove("FPUI_GUEST_SEQ");
    // The first window this process opens, whatever became of it: a window opened for a guest that asked (guest_ask.rs) is this
    // process's child too, and with the same steps it would ask for the next one, without end.
    static HANDED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if let Some(seq) = std::env::var_os("FPUI_GUEST_SEQ").filter(|_| !HANDED.swap(true, std::sync::atomic::Ordering::SeqCst)) {
        command.env("FPUI_GLASS_SEQ", seq);
    }
    // Not handed to the running player by the single instance, which is this one (windows/app.rs
    // also leaves Skathi's desktop launch out in a guest).
    #[cfg(windows)]
    command.env("SK_SINGLE_INSTANCE", "0");
    // Off the chosen card as this player is, when the last start on it failed (windows/gpu_choice.rs).
    #[cfg(windows)]
    if crate::gpu_choice::guests_on_automatic() {
        command.env(crate::gpu_choice::GUEST_AUTO, "1");
    }
    // A group of its own: closing the player that opened it is not its end.
    #[cfg(target_os = "macos")]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, SPAWN_FLAGS | CREATE_BREAKAWAY_FROM_JOB);
    // As a restart (`relaunch.rs`): this process's log file is not the new one's.
    if crate::velo::log_file().is_some() {
        command.stdout(Stdio::null()).stderr(Stdio::null());
    }
    // Written again, for its time: the minute a dead name is given (`in_use`) is counted from the
    // spawn, not from before a copy that may itself take longer than that.
    // Renamed into place, as the guest's name below: a sweep never reads the file emptied.
    // A folder whose name could not be refreshed starts no guest: its minute may be spent already.
    if let Err(e) = name(&dir, std::process::id()) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!("new window: {e}"));
    }
    let spawned = command.spawn();
    // A job that lets nothing break away from it (a launcher's): the guest stays in it, and may end
    // with whatever started this player.
    #[cfg(windows)]
    let spawned = spawned.or_else(|e| {
        if e.raw_os_error() != Some(ERROR_ACCESS_DENIED) {
            return Err(e);
        }
        std::os::windows::process::CommandExt::creation_flags(&mut command, SPAWN_FLAGS);
        command.spawn()
    });
    let mut child = match spawned {
        Ok(child) => child,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(format!("new window: {e}"));
        }
    };
    // A guest that runs without its name in its folder would lose the folder to the next sweep.
    // Renamed into place: a sweep by another window never reads the file half written.
    if let Err(e) = name(&dir, child.id()) {
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!("new window: {e}"));
    }
    eprintln!("[guest] a window started: pid {} index {} by pid {}", child.id(), open + 1, std::process::id());
    // Waited for, so that it leaves no zombie, and its folder goes when it does. A guest that
    // outlives this process is swept by the next start or the next window (`sweep`).
    std::thread::spawn(move || {
        let _ = child.wait();
        remove_when_free(&dir);
        let id = child.id();
        let left = if dir.exists() { "is left to the next sweep" } else { "is removed" };
        eprintln!("[guest] the window of pid {id} ended; its folder {left}");
    });
    Ok(())
}

/// A process group of its own (Ctrl+C in a development console is not the guest's), and no console
/// window for a console build (a release build is a GUI program, which opens none).
#[cfg(windows)]
const SPAWN_FLAGS: u32 = 0x0000_0200 /* CREATE_NEW_PROCESS_GROUP */ | 0x0800_0000 /* CREATE_NO_WINDOW */;
/// Out of a job this player may be in: one that kills its processes when it closes (a terminal's,
/// a launcher's) would take the guest with the player that opened it.
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
#[cfg(windows)]
const ERROR_ACCESS_DENIED: i32 = 5;

/// A guest's folder removed once its process is gone. On Windows a file can stay open a moment past
/// the end of the process that had it (a child it started, a virus scanner, the indexer), and a
/// folder with an open file in it is not removed: tried for a few seconds, then left to the next
/// sweep, which takes a folder whose process is gone whatever is left in it.
fn remove_when_free(dir: &Path) {
    #[cfg(windows)]
    for wait in [100, 200, 400, 800, 1600, 3200] {
        match std::fs::remove_dir_all(dir) {
            Ok(()) => return,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(wait)),
        }
    }
    let _ = std::fs::remove_dir_all(dir);
}

/// Names the process a guest's folder belongs to. Written beside and renamed into place: a sweep
/// by another window reads the old name or the new one, never a file emptied or half written.
/// (On Windows a rename replaces a file another process has open for reading: std opens with
/// every sharing mode, deletion included.)
fn name(dir: &Path, pid: u32) -> std::io::Result<()> {
    let new = dir.join(format!("guest.pid.{}", std::process::id()));
    std::fs::write(&new, pid.to_string())?;
    std::fs::rename(&new, dir.join(PID_FILE))
}

/// What this guest's page changed in its storage (`changes`, guest_save.rs), handed to the first
/// player to keep, or written into its storage file when no player has that file open. `closing`:
/// the window is going, and the answer is waited for only briefly.
pub fn save(changes: &str, closing: bool) -> Result<(), String> {
    if !is_guest() {
        return Err("not a window opened by another".into());
    }
    // One at a time, and never an older batch after a newer: the save as the window closes does
    // not wait for one started before it on a worker, which may get here second. What the newer
    // one carries was worked out with the older in mind, so the older is nothing lost.
    let mut last = SAVED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let number = serde_json::from_str::<serde_json::Value>(changes).ok().and_then(|batch| batch["n"].as_u64());
    if !in_order(&mut last, number) {
        return Ok(());
    }
    let origin = origin();
    let wait = std::time::Duration::from_millis(if closing { 500 } else { 3000 });
    let (by, kept) = match crate::guest_ask::save(&crate::guest_ask::socket(&origin), changes, wait) {
        Some(kept) => ("the first player", kept),
        None => ("its storage file", crate::guest_save::apply(&origin, changes)),
    };
    if let Err(e) = &kept {
        eprintln!("[guest] {} bytes of changes not taken by {by}: {e}", changes.len());
    }
    kept
}

/// The number of the newest batch this window handed over (`n` of the batch, counted by its page).
static SAVED: std::sync::Mutex<u64> = std::sync::Mutex::new(0);

/// Whether a batch is newer than every one before it; one without a number always is.
fn in_order(last: &mut u64, number: Option<u64>) -> bool {
    match number {
        Some(number) if number <= *last => false,
        Some(number) => {
            *last = number;
            true
        }
        None => true,
    }
}

/// The copy of the settings a guest starts with. A file that is not there is a setting nobody
/// changed; one that is there and cannot be copied is an error, and no guest starts without it.
fn fill(origin: &Path, root: &Path, dir: &Path) -> std::io::Result<()> {
    for name in COPIED {
        copy(&origin.join(name), &dir.join(name))?;
    }
    if let Err(e) = copy(&origin.join(NETWORKS), &dir.join(NETWORKS)) {
        eprintln!("[guest] the networks for animation were not copied: {e}");
    }
    // The one thing linked, not copied: mpv's compiled shaders are the first player's, so a guest's
    // first frame does not wait for a compile. A cache named by its content, which mpv only adds
    // to; nothing a viewer can change or remove is shared (`remove_dir_all` takes a link, never
    // what it points at). Without the link a guest compiles its own.
    if let Some(shaders) = root.parent().map(|cache| cache.join("shaders")) {
        if std::fs::create_dir_all(&shaders).is_ok() {
            let _ = link_dir(&shaders, &dir.join("cache").join("shaders"));
        }
    }
    Ok(())
}

/// A link to a folder. macOS: a symbolic link. Windows: a junction, which any user may make (a
/// symbolic link needs Developer Mode or an administrator), and which Windows' renderer reads as
/// the folder itself: mpv's D3D11 shader cache (libplacebo's compiled shaders) and anything else
/// under `cache/shaders`. Removing the guest's folder removes the junction, never what it points at
/// (std's `remove_dir_all` does not descend into a name-surrogate reparse point).
#[cfg(target_os = "macos")]
fn link_dir(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(windows)]
fn link_dir(target: &Path, link: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT};
    use windows_sys::Win32::System::Ioctl::FSCTL_SET_REPARSE_POINT;
    use windows_sys::Win32::System::IO::DeviceIoControl;
    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
    // A junction names a folder on a local volume by its full path, as the object manager spells it.
    let target: Vec<u16> = std::path::absolute(target)?.as_os_str().encode_wide().collect();
    let target = target.strip_prefix(&[92, 92, 63, 92][..]).unwrap_or(&target[..]); // `\\?\`
    if target.starts_with(&[92, 92]) {
        return Err(std::io::Error::other("a junction cannot name a network folder"));
    }
    let substitute: Vec<u16> = r"\??\".encode_utf16().chain(target.iter().copied()).collect();
    let (sub_len, print_len) = (substitute.len() * 2, target.len() * 2);
    // REPARSE_DATA_BUFFER, MountPointReparseBuffer: the four offsets and lengths, then both names
    // each followed by a NUL.
    let data_len = 8 + sub_len + 2 + print_len + 2;
    let too_long = || std::io::Error::other("too long a path for a junction");
    let mut buffer = Vec::with_capacity(8 + data_len);
    buffer.extend_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    buffer.extend_from_slice(&u16::try_from(data_len).map_err(|_| too_long())?.to_le_bytes());
    buffer.extend_from_slice(&0u16.to_le_bytes());
    for field in [0, sub_len, sub_len + 2, print_len] {
        buffer.extend_from_slice(&u16::try_from(field).map_err(|_| too_long())?.to_le_bytes());
    }
    for unit in substitute.iter().chain(&[0]).chain(target).chain(&[0]) {
        buffer.extend_from_slice(&unit.to_le_bytes());
    }
    std::fs::create_dir(link)?;
    let made = (|| {
        let folder = std::fs::OpenOptions::new().write(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).open(link)?;
        let mut returned = 0u32;
        // SAFETY: the handle is open for writing and lives through the call; the buffer is a
        // complete REPARSE_DATA_BUFFER of the length given, and nothing is read back.
        let ok = unsafe {
            DeviceIoControl(folder.as_raw_handle(), FSCTL_SET_REPARSE_POINT, buffer.as_ptr().cast(), buffer.len() as u32, std::ptr::null_mut(), 0, &mut returned, std::ptr::null_mut())
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    })();
    if made.is_err() {
        let _ = std::fs::remove_dir(link);
    }
    made
}

fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
    let meta = match std::fs::metadata(from) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    if meta.is_file() {
        std::fs::copy(from, to)?;
    } else if meta.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy(&entry.path(), &to.join(entry.file_name()))?;
        }
    }
    Ok(())
}

/// A guest names itself in its folder at its start. The player that opened it does so too, right
/// after the spawn, but may be gone before it has: then the folder would still name that player,
/// and be swept from under a guest that runs.
///
/// A guest that cannot name itself does not start: a folder that names nobody alive is deleted by
/// the next sweep, with the settings and the storage of a window that plays.
pub fn claim() {
    let Some(dir) = dir() else { return };
    let pid = std::process::id();
    let named = || std::fs::read_to_string(dir.join(PID_FILE)).is_ok_and(|s| s.trim() == pid.to_string());
    let mut error = None;
    for _ in 0..20 {
        match name(&dir, pid) {
            Ok(()) => return,
            // The player that opened this one has named it meanwhile.
            Err(_) if named() => return,
            Err(e) => error = Some(e),
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    eprintln!("[guest] this window's folder could not be named as its own, and it does not start: {}", error.map(|e| e.to_string()).unwrap_or_default());
    std::process::exit(1);
}

/// The folders of guests that are gone. Called by the first player at its start and before each
/// new window: a guest's folder is normally removed by the process that opened it, which may have
/// ended first.
pub fn sweep_at_start() {
    if !is_guest() {
        sweep(&root());
    }
}

fn sweep(root: &Path) {
    for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let dir = entry.path();
        // Only what `open` makes there, by its name: a folder of anything else's that happens to
        // be in this place (it was not reserved in earlier versions) is not this sweep's to delete.
        let ours = entry.file_name().to_str().is_some_and(|name| name.len() == 16 && name.bytes().all(|b| b.is_ascii_hexdigit()));
        if ours && entry.file_type().is_ok_and(|t| t.is_dir()) && !in_use(&dir) {
            let removed = std::fs::remove_dir_all(&dir);
            eprintln!("[guest] swept the folder of a window that ended ({}): {removed:?}", entry.file_name().to_string_lossy());
        }
    }
}

/// Whether a guest's folder still has its process, or is too new to say.
fn in_use(dir: &Path) -> bool {
    let named = || std::fs::read_to_string(dir.join(PID_FILE)).ok().and_then(|s| s.trim().parse::<i64>().ok());
    // Written less than a minute ago, or unreadable: too new to say.
    let young = |path: &Path| std::fs::metadata(path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_none_or(|age| age < std::time::Duration::from_secs(60));
    match named() {
        // The name changes hands once, from the opener to the guest: a name found dead is read
        // again, since the opener may have handed over and gone between the read and the probe.
        // And a dead name that was written a moment ago may be an opener's that went before its
        // guest, already started, has named itself (`claim`): that folder waits out the minute.
        Some(pid) => alive(pid) || named().is_some_and(|now| now != pid && alive(now)) || young(&dir.join(PID_FILE)),
        // Between the folder's making and the spawn there is no file yet.
        None => young(dir),
    }
}

/// Whether a process with this id is there. One this user may not ask about is there.
#[cfg(target_os = "macos")]
fn alive(pid: i64) -> bool {
    let Ok(pid) = i32::try_from(pid) else { return false };
    // SAFETY: signal 0 sends nothing; it only asks whether the process is there.
    pid > 0 && (unsafe { libc::kill(pid, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM))
}

/// Whether a process with this id is there and has not ended. A process this user may not open is
/// there (an id taken by another user's process since: its folder waits for that one, as on macOS);
/// one that cannot be found, or whose handle is signaled, is gone. A process that has ended stays
/// findable while something holds its handle (the opener's waiting thread), so it is waited on.
#[cfg(windows)]
fn alive(pid: i64) -> bool {
    use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, WAIT_TIMEOUT};
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    let Ok(pid) = u32::try_from(pid) else { return false };
    if pid == 0 {
        return false;
    }
    // SAFETY: a handle of our own, closed once; a wait of 0 ms only reads its state.
    unsafe {
        match OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            Ok(process) => {
                let running = WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
                let _ = CloseHandle(process);
                running
            }
            Err(e) => e.code() == ERROR_ACCESS_DENIED.to_hresult(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-guest-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_guest_gets_a_copy_of_the_settings_and_a_link_to_the_shaders_only() {
        let base = scratch("fill");
        let (origin, root) = (base.join("data"), base.join("cache").join("guests"));
        std::fs::create_dir_all(origin.join("config")).unwrap();
        std::fs::create_dir_all(origin.join("subtitle-fonts")).unwrap();
        std::fs::write(origin.join("localStorage.json"), "{\"a\":\"1\"}").unwrap();
        std::fs::write(origin.join("config").join("mpv.conf"), "vo=gpu-next\n").unwrap();
        std::fs::write(origin.join("subtitle-fonts").join("a.ttf"), "font").unwrap();
        let networks = Path::new("upscalers").join("animejanai");
        std::fs::create_dir_all(origin.join(&networks)).unwrap();
        std::fs::write(origin.join(&networks).join("a.onnx"), "network").unwrap();
        std::fs::write(origin.join("frameplayer.log"), "not copied").unwrap();
        let dir = root.join("one");
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        fill(&origin, &root, &dir).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("localStorage.json")).unwrap(), "{\"a\":\"1\"}");
        assert_eq!(std::fs::read_to_string(dir.join("config").join("mpv.conf")).unwrap(), "vo=gpu-next\n");
        assert!(!dir.join("subtitle-fonts").is_symlink());
        // Nor are the networks deleted there the first player's.
        std::fs::remove_file(dir.join(&networks).join("a.onnx")).unwrap();
        assert!(origin.join(&networks).join("a.onnx").is_file());
        // A font removed in the guest is still the first player's.
        std::fs::remove_file(dir.join("subtitle-fonts").join("a.ttf")).unwrap();
        assert!(dir.join("cache").join("shaders").is_symlink());
        // What the guest's mpv writes through the link is the first player's cache.
        std::fs::write(dir.join("cache").join("shaders").join("shader_1"), "compiled").unwrap();
        assert!(base.join("cache").join("shaders").join("shader_1").is_file());
        assert!(!dir.join("frameplayer.log").exists());
        // The copy is the guest's own: writing it leaves the first player's file alone.
        std::fs::write(dir.join("localStorage.json"), "{}").unwrap();
        assert_eq!(std::fs::read_to_string(origin.join("localStorage.json")).unwrap(), "{\"a\":\"1\"}");
        // Deleting the guest's folder takes the links, never what they point at.
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(origin.join("subtitle-fonts").join("a.ttf").is_file());
        assert!(base.join("cache").join("shaders").join("shader_1").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    // No mode bits on Windows: an unreadable file there is one another process holds without sharing.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_file_that_cannot_be_copied_stops_the_guest() {
        use std::os::unix::fs::PermissionsExt;
        let base = scratch("unreadable");
        let (origin, root) = (base.join("data"), base.join("cache").join("guests"));
        std::fs::create_dir_all(origin.join("config")).unwrap();
        let conf = origin.join("config").join("mpv.conf");
        std::fs::write(&conf, "vo=gpu-next\n").unwrap();
        std::fs::set_permissions(&conf, std::fs::Permissions::from_mode(0o000)).unwrap();
        let dir = root.join("one");
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        assert!(fill(&origin, &root, &dir).is_err());
        std::fs::set_permissions(&conf, std::fs::Permissions::from_mode(0o644)).unwrap();
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_cannot_be_copied_stops_the_guest() {
        use std::os::windows::fs::OpenOptionsExt;
        let base = scratch("unreadable");
        let (origin, root) = (base.join("data"), base.join("cache").join("guests"));
        std::fs::create_dir_all(origin.join("config")).unwrap();
        let conf = origin.join("config").join("mpv.conf");
        std::fs::write(&conf, "vo=gpu-next\n").unwrap();
        // Held open with no sharing: nobody else may read it meanwhile.
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&conf).unwrap();
        let dir = root.join("one");
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        assert!(fill(&origin, &root, &dir).is_err());
        drop(held);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_name_replaces_the_one_before_it_and_fails_where_it_cannot_be_written() {
        let dir = scratch("name");
        std::fs::create_dir_all(&dir).unwrap();
        name(&dir, 1).unwrap();
        // Read by a sweep meanwhile: the rename replaces it all the same.
        let reader = std::fs::File::open(dir.join(PID_FILE)).unwrap();
        name(&dir, 2).unwrap();
        drop(reader);
        assert_eq!(std::fs::read_to_string(dir.join(PID_FILE)).unwrap(), "2");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "nothing is left beside it");
        // What `open` stops a launch on: a folder that is gone takes no name.
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(name(&dir, 3).is_err());
    }

    /// A process that has ended: a child waited for.
    fn ended() -> u32 {
        #[cfg(target_os = "macos")]
        let mut child = std::process::Command::new("true").spawn().unwrap();
        #[cfg(windows)]
        let mut child = std::process::Command::new("cmd").args(["/c", "exit"]).spawn().unwrap();
        let gone = child.id();
        child.wait().unwrap();
        drop(child);
        gone
    }

    #[test]
    fn a_process_is_alive_until_it_ends() {
        assert!(alive(i64::from(std::process::id())));
        assert!(!alive(i64::from(ended())));
        assert!(!alive(0));
        assert!(!alive(-1));
    }

    #[test]
    fn an_older_batch_does_not_follow_a_newer_one() {
        let mut last = 0;
        assert!(in_order(&mut last, Some(1)));
        // The closing save, counted after the one still on its way to a worker, gets here first.
        assert!(in_order(&mut last, Some(3)));
        assert!(!in_order(&mut last, Some(2)), "the older one is dropped: the newer covered it");
        assert!(!in_order(&mut last, Some(3)));
        assert!(in_order(&mut last, None));
        assert!(in_order(&mut last, Some(4)));
    }

    #[test]
    fn a_sweep_takes_only_the_folders_whose_process_is_gone() {
        let root = scratch("sweep");
        let (live, dead, fresh) = (root.join("00000000000000a1"), root.join("00000000000000a2"), root.join("00000000000000a3"));
        // A folder of somebody else's in the same place, with nothing that names a process.
        let other = root.join("downloads");
        std::fs::create_dir_all(&other).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(120);
        for d in [&live, &dead, &fresh] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(live.join(PID_FILE), std::process::id().to_string()).unwrap();
        let gone = ended();
        std::fs::write(dead.join(PID_FILE), gone.to_string()).unwrap();
        // The same name written a moment ago: an opener that went before its guest named itself.
        let young = root.join("00000000000000a4");
        std::fs::create_dir_all(&young).unwrap();
        std::fs::write(young.join(PID_FILE), gone.to_string()).unwrap();
        std::fs::File::options().write(true).open(dead.join(PID_FILE)).unwrap().set_modified(old).unwrap();
        sweep(&root);
        assert!(live.is_dir());
        assert!(!dead.exists());
        assert!(young.is_dir(), "a name just written waits out its minute");
        assert!(fresh.is_dir(), "a folder still being made is left");
        assert!(other.is_dir(), "a folder this player did not make is not its to sweep");
        let _ = std::fs::remove_dir_all(&root);
    }
}
