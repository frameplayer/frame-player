//! Files of the plugins folder on a disk other programs read as well.
//!
//! On Windows a file somebody holds (a virus scanner reading what was just written, an indexer, a
//! backup, an editor's folder watch) is refused to everybody else for as long as it is held, and a
//! folder cannot be moved while anything in it is open. Both are over in a moment as a rule, so a
//! call that met one is tried again for half a second; one that still fails changes nothing.
use std::io::{Error, ErrorKind, Result};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// `ERROR_ACCESS_DENIED` (a folder with an open file in it, a file about to go),
/// `ERROR_SHARING_VIOLATION`, `ERROR_LOCK_VIOLATION`.
#[cfg(windows)]
const HELD: &[i32] = &[5, 32, 33];
#[cfg(not(windows))]
const HELD: &[i32] = &[];

const TRIES: u32 = 10;
const PAUSE: Duration = Duration::from_millis(50);

/// What a folder on its way out is called, and one being written. A name with a dot in front is never a plugin's.
const LEAVING: &str = ".removed-";
pub const INCOMING: &str = ".incoming-";

fn patient<T>(mut f: impl FnMut() -> Result<T>) -> Result<T> {
    for _ in 1..TRIES {
        match f() {
            Err(e) if e.raw_os_error().is_some_and(|code| HELD.contains(&code)) => std::thread::sleep(PAUSE),
            done => return done,
        }
    }
    f()
}

/// Takes `file`'s lock between processes, waiting at most `wait` for another to let it go. Those
/// locks are held for moments (a small file read and written, a folder made); one held longer is a
/// process stopped while it holds it (a debugger, a suspended copy), and a blocking `lock()` would wait
/// for it with nothing able to interrupt the wait: no async deadline reaches a thread blocked in it.
pub fn lock_within(file: &std::fs::File, wait: Duration) -> Result<()> {
    let until = std::time::Instant::now() + wait;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(()),
            Err(std::fs::TryLockError::WouldBlock) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_millis(20)),
            Err(std::fs::TryLockError::WouldBlock) => return Err(Error::new(ErrorKind::WouldBlock, format!("another process has held the lock for over {wait:?}"))),
            Err(std::fs::TryLockError::Error(e)) => return Err(e),
        }
    }
}

/// `path` with nothing left to resolve, in the form a person writes: Windows answers a verbatim one
/// (`\\?\D:\plugins\shelf`), which this player would keep and show. The standard library takes the
/// ordinary form of a long path too.
pub fn canonical(path: &Path) -> Result<PathBuf> {
    let path = std::fs::canonicalize(path)?;
    #[cfg(windows)]
    if let Some(text) = path.to_str() {
        if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
            return Ok(format!(r"\\{share}").into());
        }
        if let Some(local) = text.strip_prefix(r"\\?\").filter(|p| p.as_bytes().get(1) == Some(&b':')) {
            return Ok(local.into());
        }
    }
    Ok(path)
}

pub fn rename(from: &Path, to: &Path) -> Result<()> {
    patient(|| std::fs::rename(from, to))
}

/// A file's bytes; `None` where there is no such file, and an error for one that cannot be read now.
pub fn read(file: &Path) -> Result<Option<Vec<u8>>> {
    match patient(|| std::fs::read(file)) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Keeps a file that is not what it should be beside its place, before another is written there.
pub fn keep_broken(file: &Path) -> Result<()> {
    rename(file, &file.with_extension("json.broken"))
}

/// Replaces `file` with `bytes` whole: written beside it and moved over it.
pub fn write(file: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let staging = file.with_extension("json.new");
    patient(|| std::fs::write(&staging, bytes))?;
    rename(&staging, file)
}

fn beside(dir: &Path, prefix: &str) -> Result<PathBuf> {
    let parent = dir.parent().ok_or_else(|| Error::other("a folder without a parent"))?;
    let name = dir.file_name().unwrap_or_default().to_string_lossy();
    Ok(parent.join(format!("{prefix}{name}-{:x}", rand::random::<u32>())))
}

/// Moves the folder out of its place in one step, so that it is there whole or not at all; `None`
/// where there is none. Found again with [`asides`], deleted with [`sweep`].
pub fn set_aside(dir: &Path) -> Result<Option<PathBuf>> {
    move_out(dir, LEAVING)
}

/// An empty folder among [`asides`]: before the change nothing was in `dir`'s place.
pub fn nothing_aside(dir: &Path) -> Result<()> {
    std::fs::create_dir(beside(dir, LEAVING)?)
}

/// Moves a folder nobody will want back out of its place, under the name of one being written.
pub fn discard(dir: &Path) -> Result<()> {
    move_out(dir, INCOMING).map(|_| ())
}

fn move_out(dir: &Path, prefix: &str) -> Result<Option<PathBuf>> {
    let aside = beside(dir, prefix)?;
    match rename(dir, &aside) {
        Ok(()) => Ok(Some(aside)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// What [`set_aside`] moved out of the way in `root`, also in a run before this one: each folder with
/// the name it had.
pub fn asides(root: &Path) -> Vec<(String, PathBuf)> {
    let entries = std::fs::read_dir(root).into_iter().flatten().flatten();
    entries
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            Some((name.strip_prefix(LEAVING)?.rsplit_once('-')?.0.to_string(), entry.path()))
        })
        .collect()
}

/// Deletes all of [`asides`]. Something held stays for the next time.
pub fn sweep(root: &Path) {
    for (_, aside) in asides(root) {
        let _ = std::fs::remove_dir_all(aside);
    }
}

#[cfg(test)]
mod tests {
    use super::super::package::tests::temp_dir;
    use super::*;

    #[test]
    fn a_folder_goes_whole_and_its_remains_are_swept() {
        let root = temp_dir("aside");
        let dir = root.join("org.example.shelf");
        std::fs::create_dir_all(dir.join("locales")).unwrap();
        std::fs::write(dir.join("main.js"), "1").unwrap();
        let aside = set_aside(&dir).unwrap().unwrap();
        assert!(!dir.exists() && aside.join("main.js").exists());
        assert!(set_aside(&dir).unwrap().is_none());
        assert_eq!(asides(&root), [("org.example.shelf".to_string(), aside.clone())]);
        sweep(&root);
        assert!(!aside.exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_resolved_path_is_the_one_a_person_writes() {
        let root = temp_dir("plain");
        let path = canonical(&root.join(".").join("..").join(root.file_name().unwrap())).unwrap();
        assert!(!path.to_string_lossy().starts_with(r"\\?\") && path.is_dir(), "{}", path.display());
        assert_eq!(path.file_name(), root.file_name());
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_held_for_a_moment_is_waited_for() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = temp_dir("held");
        let file = root.join("state.json");
        write(&file, b"old").unwrap();
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&file).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(held);
        });
        assert_eq!(read(&file).unwrap().as_deref(), Some(&b"old"[..]));
        release.join().unwrap();
        // Read by a program that lets nobody write or delete, as a scanner does.
        let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(held);
        });
        write(&file, b"new").unwrap();
        release.join().unwrap();
        assert_eq!(read(&file).unwrap().as_deref(), Some(&b"new"[..]));
        let _ = std::fs::remove_dir_all(root);
    }
}
