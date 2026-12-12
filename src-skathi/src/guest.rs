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
//! (`guest_ask.rs`), whose settings the copy is of and which alone can write them out first. The system itself is not a copy: a guest does not change the default player
//! (`default_app.rs`), whose record of what to give back would go with its folder. The account in the
//! system's keychain is the first player's alone: a guest reads none and files none
//! (`credentials.rs`), and a subtitle it downloads stays in its folder.
//!
//! Written for macOS, where nothing keeps a second process from starting. On Windows the single
//! instance would hand the start back to the running player, and the page does not offer it there
//! (`newWindow` in `host/unavailable.ts`).
#[cfg(target_os = "macos")]
use std::path::Path;
use std::path::PathBuf;

const DIR: &str = "FP_GUEST_DIR";
/// Which guest this is among those open when it was started, from 1: where its window stands.
#[cfg(target_os = "macos")]
const INDEX: &str = "FP_GUEST_INDEX";
/// The files a guest opens at its start, a JSON array: a name may hold any character.
#[cfg(target_os = "macos")]
const FILES: &str = "FP_GUEST_FILES";
#[cfg(target_os = "macos")]
const ROOT: &str = "FP_GUEST_ROOT";
#[cfg(target_os = "macos")]
const ORIGIN: &str = "FP_GUEST_ORIGIN";
/// The file in a guest's folder that names its process; a folder without one is still being made.
#[cfg(target_os = "macos")]
const PID_FILE: &str = "guest.pid";
/// What is copied from the first player's data folder: the page's storage, mpv's settings, the
/// small files the host keeps beside them, the imported subtitle fonts and yt-dlp. Copied and not
/// linked, though the last two may be large: a guest can remove a font or update yt-dlp, and that
/// must end with it too (on APFS a copy is a clone, which takes no room until it is written).
#[cfg(target_os = "macos")]
const COPIED: [&str; 7] =
    ["localStorage.json", "config", "default-handlers.json", "preview-verdicts.json", "opensubtitles.key", "subtitle-fonts", "bin"];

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
pub fn may_delete(file: &std::path::Path) -> bool {
    dir().is_none_or(|dir| file.starts_with(dir))
}

/// The files a guest was started with, once. Not on its command line: an argument is resolved
/// there (a link followed to its target), and a file handed over by the system is opened under the
/// name it was given, which is what says it is a `.torrent`.
#[cfg(target_os = "macos")]
pub fn take_files() -> Vec<String> {
    let files = std::env::var(FILES).unwrap_or_default();
    std::env::remove_var(FILES);
    serde_json::from_str(&files).unwrap_or_default()
}

/// Which window this is among those open when it started: 0 the first player, 1 its first guest.
/// The page steps a guest's window aside by it, so a new window does not cover the one it came from.
#[cfg(target_os = "macos")]
pub fn index() -> u32 {
    std::env::var(INDEX).ok().and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// Whether a folder is among the guests' folders, which are made and removed with their windows:
/// nothing a viewer keeps may be put there.
pub fn holds(path: &std::path::Path) -> bool {
    #[cfg(target_os = "macos")]
    return path.starts_with(root());
    // Elsewhere there are no guests, and no folder of theirs.
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        false
    }
}

/// The folder every guest's folder is in: the first player's cache.
#[cfg(target_os = "macos")]
fn root() -> PathBuf {
    std::env::var_os(ROOT).map_or_else(|| crate::commands::cache_dir().join("guests"), PathBuf::from)
}

/// The first player's data folder: what a new guest's settings are copied from.
#[cfg(target_os = "macos")]
fn origin() -> PathBuf {
    std::env::var_os(ORIGIN).map_or_else(crate::commands::data_dir, PathBuf::from)
}

/// Start another window that plays `paths` (none: its start screen).
#[cfg(target_os = "macos")]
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
    // A group of its own: closing the player that opened it is not its end.
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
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
    let mut child = match command.spawn() {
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
    // Waited for, so that it leaves no zombie, and its folder goes when it does. A guest that
    // outlives this process is swept by the next start or the next window (`sweep`).
    std::thread::spawn(move || {
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&dir);
    });
    Ok(())
}

/// Names the process a guest's folder belongs to. Written beside and renamed into place: a sweep
/// by another window reads the old name or the new one, never a file emptied or half written.
#[cfg(target_os = "macos")]
fn name(dir: &Path, pid: u32) -> std::io::Result<()> {
    let new = dir.join(format!("guest.pid.{}", std::process::id()));
    std::fs::write(&new, pid.to_string())?;
    std::fs::rename(&new, dir.join(PID_FILE))
}

/// What this guest's page changed in its storage (`changes`, guest_save.rs), handed to the first
/// player to keep, or written into its storage file when no player has that file open. `closing`:
/// the window is going, and the answer is waited for only briefly.
#[cfg(target_os = "macos")]
pub fn save(changes: &str, closing: bool) -> Result<(), String> {
    if !is_guest() {
        return Err("not a window opened by another".into());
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

/// The copy of the settings a guest starts with. A file that is not there is a setting nobody
/// changed; one that is there and cannot be copied is an error, and no guest starts without it.
#[cfg(target_os = "macos")]
fn fill(origin: &Path, root: &Path, dir: &Path) -> std::io::Result<()> {
    for name in COPIED {
        copy(&origin.join(name), &dir.join(name))?;
    }
    // The one thing linked, not copied: mpv's compiled shaders are the first player's, so a guest's
    // first frame does not wait for a compile. A cache named by its content, which mpv only adds
    // to; nothing a viewer can change or remove is shared (`remove_dir_all` takes a link, never
    // what it points at). Without the link a guest compiles its own.
    if let Some(shaders) = root.parent().map(|cache| cache.join("shaders")) {
        if std::fs::create_dir_all(&shaders).is_ok() {
            let _ = std::os::unix::fs::symlink(&shaders, dir.join("cache").join("shaders"));
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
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
#[cfg(target_os = "macos")]
pub fn claim() {
    let Some(dir) = dir() else { return };
    let _ = name(&dir, std::process::id());
}

/// The folders of guests that are gone. Called by the first player at its start and before each
/// new window: a guest's folder is normally removed by the process that opened it, which may have
/// ended first.
#[cfg(target_os = "macos")]
pub fn sweep_at_start() {
    if !is_guest() {
        sweep(&root());
    }
}

#[cfg(target_os = "macos")]
fn sweep(root: &Path) {
    for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let dir = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) && !in_use(&dir) {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

/// Whether a guest's folder still has its process, or is too new to say.
#[cfg(target_os = "macos")]
fn in_use(dir: &Path) -> bool {
    let named = || std::fs::read_to_string(dir.join(PID_FILE)).ok().and_then(|s| s.trim().parse::<i32>().ok());
    // SAFETY: signal 0 sends nothing; it only asks whether the process is there.
    let alive = |pid: i32| pid > 0 && (unsafe { libc::kill(pid, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM));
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

#[cfg(all(test, target_os = "macos"))]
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
        std::fs::write(origin.join("frameplayer.log"), "not copied").unwrap();
        let dir = root.join("one");
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        fill(&origin, &root, &dir).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("localStorage.json")).unwrap(), "{\"a\":\"1\"}");
        assert_eq!(std::fs::read_to_string(dir.join("config").join("mpv.conf")).unwrap(), "vo=gpu-next\n");
        assert!(!dir.join("subtitle-fonts").is_symlink());
        // A font removed in the guest is still the first player's.
        std::fs::remove_file(dir.join("subtitle-fonts").join("a.ttf")).unwrap();
        assert!(dir.join("cache").join("shaders").is_symlink());
        assert!(!dir.join("frameplayer.log").exists());
        // The copy is the guest's own: writing it leaves the first player's file alone.
        std::fs::write(dir.join("localStorage.json"), "{}").unwrap();
        assert_eq!(std::fs::read_to_string(origin.join("localStorage.json")).unwrap(), "{\"a\":\"1\"}");
        // Deleting the guest's folder takes the links, never what they point at.
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(origin.join("subtitle-fonts").join("a.ttf").is_file());
        assert!(base.join("cache").join("shaders").is_dir());
        let _ = std::fs::remove_dir_all(&base);
    }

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

    #[test]
    fn a_name_replaces_the_one_before_it_and_fails_where_it_cannot_be_written() {
        let dir = scratch("name");
        std::fs::create_dir_all(&dir).unwrap();
        name(&dir, 1).unwrap();
        name(&dir, 2).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join(PID_FILE)).unwrap(), "2");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "nothing is left beside it");
        // What `open` stops a launch on: a folder that is gone takes no name.
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(name(&dir, 3).is_err());
    }

    #[test]
    fn a_sweep_takes_only_the_folders_whose_process_is_gone() {
        let root = scratch("sweep");
        let (live, dead, fresh) = (root.join("live"), root.join("dead"), root.join("fresh"));
        for d in [&live, &dead, &fresh] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(live.join(PID_FILE), std::process::id().to_string()).unwrap();
        // A process that has ended: a child waited for.
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let gone = child.id();
        child.wait().unwrap();
        std::fs::write(dead.join(PID_FILE), gone.to_string()).unwrap();
        // The same name written a moment ago: an opener that went before its guest named itself.
        let young = root.join("young");
        std::fs::create_dir_all(&young).unwrap();
        std::fs::write(young.join(PID_FILE), gone.to_string()).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(120);
        std::fs::File::options().write(true).open(dead.join(PID_FILE)).unwrap().set_modified(old).unwrap();
        sweep(&root);
        assert!(live.is_dir());
        assert!(!dead.exists());
        assert!(young.is_dir(), "a name just written waits out its minute");
        assert!(fresh.is_dir(), "a folder still being made is left");
        let _ = std::fs::remove_dir_all(&root);
    }
}
