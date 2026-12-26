//! What may be deleted: the storage list, forgetting, pruning, relocating, the sweep.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use super::dirs::{
    cached_name, find_folder, folder_hash, folder_label, is_info_hash, meta_path, same_dir, Dirs,
};
use super::{TorrentOnDisk, TorrentService};

/// How long a torrent may take to leave the session before its files are touched anyway. A deadline
/// and not a wait: see `drop_from_session`.
const SESSION_DROP_TIMEOUT: Duration = Duration::from_secs(10);

impl TorrentService {
    /// Everything the torrent cache is holding, measured from disk; neither the session nor any record is
    /// asked, so a folder of a previous run stays visible and deletable. Nor is session membership
    /// reported: a torrent stays in the session, paused, after its film is closed, and "is it playing" is
    /// the page's own fact.
    ///
    /// **Every root, and in a chosen one only what we created** (`is_ours`): a viewer's own folders are
    /// neither listed nor measured.
    pub fn list(&self, dirs: &Dirs) -> Vec<TorrentOnDisk> {
        let mut out = Vec::new();
        for dir in &dirs.roots {
            let Ok(entries) = std::fs::read_dir(dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let Some(folder) = entry.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                if folder.starts_with('.') || !entry.path().is_dir() {
                    continue;
                }
                if !dirs.is_ours(&entry.path()) {
                    continue;
                }
                let info_hash = folder_hash(&folder);
                // The metadata's own name first: the folder's is sanitized and truncated.
                let name = info_hash
                    .as_deref()
                    .and_then(|h| cached_name(&dirs.state, h))
                    .or_else(|| folder_label(&folder));
                out.push(TorrentOnDisk {
                    size: dir_size(&entry.path()),
                    path: entry.path().to_string_lossy().into_owned(),
                    info_hash,
                    name,
                    folder,
                });
            }
        }
        out.sort_by_key(|t| std::cmp::Reverse(t.size));
        out
    }

    /// Take a torrent out of the session, which has to let go of the data before it is touched: on
    /// Windows an open file cannot be removed, and on macOS pieces would go on being written to a path
    /// with no name.
    ///
    /// **No caller may make its disk work conditional on this.** `Session::delete` blocks on the
    /// torrent's state lock, which a stream read holds for the whole of its `pread`, and it can panic on
    /// the metadata a resolving magnet does not have. Hence a spawned task with a deadline, and a failure
    /// that is logged; a store entry with no folder left is collected by `prune_orphaned_store`.
    pub(super) async fn drop_from_session(self: &Arc<Self>, hash: &str) {
        let session = {
            let mut inner = self.inner.lock().await;
            inner.torrents.remove(hash);
            inner.session.clone()
        };
        // The entry may have been the last one open; before any return below.
        self.stop_when_idle();
        // No session is the common case: it is lazy.
        let Some(session) = session else {
            return;
        };
        // By hash, never by a handle: `torrents` is filled by `add` alone, and one the session restored
        // at startup is not in it. `Session::delete` resolves a hash against its own db.
        //
        // `delete_files: false`: the files are the caller's to remove or to keep.
        let Ok(id) = librqbit::api::TorrentIdOrHash::parse(hash) else {
            return;
        };
        let task = crate::net_runtime::spawn(async move { session.delete(id, false).await });
        match tokio::time::timeout(SESSION_DROP_TIMEOUT, task).await {
            Ok(Ok(Ok(()))) => {}
            Ok(Ok(Err(e))) => eprintln!("[torrent] {hash} could not leave the session: {e:#}"),
            Ok(Err(e)) => eprintln!("[torrent] {hash} panicked leaving the session: {e}"),
            Err(_) => eprintln!("[torrent] {hash} did not leave the session in time"),
        }
    }

    /// Hand one torrent's data over to its replacement. The info hash covers the file list, so an uploader
    /// who adds an episode publishes a *different* torrent, whose folder would start empty. Renamed
    /// **before** the new torrent is added, the data is in the folder the new hash asks for, and
    /// `overwrite` makes librqbit verify it.
    ///
    /// The destination is the **bare hash**: the replacement's own name is not known yet, and `add`
    /// renames such a folder as soon as it is.
    pub async fn relocate(
        self: &Arc<Self>,
        dirs: &Dirs,
        old_hash: &str,
        new_hash: &str,
    ) -> Result<(), String> {
        if !is_info_hash(old_hash) || !is_info_hash(new_hash) {
            return Err("bad hash".into());
        }
        let (old_hash, new_hash) = (old_hash.to_ascii_lowercase(), new_hash.to_ascii_lowercase());
        if old_hash == new_hash {
            return Ok(());
        }
        let Some(from) = find_folder(&dirs.roots, &old_hash) else {
            return Err("nothing to move".into());
        };
        // Beside the folder it replaces, not in the current root: `fs::rename` does not cross a volume.
        let to = from.with_file_name(&new_hash);
        if !from.is_dir() {
            return Err("nothing to move".into());
        }
        // Asked by hash: the replacement may already have a folder under its readable name.
        if find_folder(&dirs.roots, &new_hash).is_some() {
            // Merging two folders is a riskier operation than a rename, and the caller loses nothing by
            // opening the new torrent normally.
            return Err("target exists".into());
        }

        // Nor may the storyboard hold a file across the rename (`thumbs::release_under`): Windows will not
        // rename a folder with a file inside it open without FILE_SHARE_DELETE.
        self.drop_from_session(&old_hash).await;
        crate::thumbs::release_under(crate::thumbs::state(), &from);
        // The openings' fingerprints are named by paths that stop existing with the rename.
        crate::thumbs::forget_deleted_folder(&from);

        std::fs::rename(&from, &to).map_err(|e| format!("{e}"))?;
        // It describes the old file list.
        let _ = std::fs::remove_file(meta_path(&dirs.state, &old_hash));
        Ok(())
    }

    /// Drop a torrent from the session and delete its data, in that order: librqbit would otherwise go on
    /// writing into a folder that no longer exists, which some filesystems recreate.
    ///
    /// **It removes a directory tree, in a place the viewer chose**, so the guard is three facts none of
    /// which the caller supplies: the path's parent is a root the player knows, the folder is one it
    /// created (`is_ours`), and the path resolves. It must not be safe *because* of what the UI sends.
    pub async fn forget(self: &Arc<Self>, dirs: &Dirs, path: &str) -> Result<u64, String> {
        let path = PathBuf::from(path);
        // First: nothing below can turn a traversal into something safe.
        if path.components().any(|c| c == std::path::Component::ParentDir) {
            return Err("bad folder".into());
        }
        let Some(folder) = path.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
            return Err("bad folder".into());
        };
        if !path.is_dir() || !dirs.is_ours(&path) {
            return Err("not a torrent folder".into());
        }

        // A folder with no readable hash was never in any session.
        if let Some(hash) = folder_hash(&folder) {
            self.drop_from_session(&hash).await;
            // The metadata describes a torrent that is being thrown away. With no session the store entry
            // stays for `prune_orphaned_store`, the one place that knows librqbit's file format.
            let _ = std::fs::remove_file(meta_path(&dirs.state, &hash));
        }
        // The storyboard holds a finished file open, which on Windows fails the whole delete.
        crate::thumbs::release_under(crate::thumbs::state(), &path);
        crate::thumbs::forget_deleted_folder(&path);

        let size = dir_size(&path);
        std::fs::remove_dir_all(&path).map_err(|e| format!("{e}"))?;
        Ok(size)
    }

    /// Delete some files of a torrent and keep the rest.
    ///
    /// Safe because of librqbit's `validate_fastresume`: it verifies at least one piece of every file the
    /// resume data claims, and a failure throws the whole bitfield away, so a file removed behind its back
    /// is not served as zeros. The price is one re-check on the next open.
    ///
    /// The torrent leaves the session before anything is unlinked (`drop_from_session`). `.meta` is kept:
    /// it is what reopens the torrent without a DHT lookup. Matching is by **file name against what is
    /// inside the folder**: indices move when an uploader inserts an episode, and no name can escape.
    pub async fn forget_files(
        self: &Arc<Self>,
        dirs: &Dirs,
        path: &str,
        names: &[String],
    ) -> Result<u64, String> {
        let path = PathBuf::from(path);
        if path.components().any(|c| c == std::path::Component::ParentDir) {
            return Err("bad folder".into());
        }
        if !path.is_dir() || !dirs.is_ours(&path) {
            return Err("not a torrent folder".into());
        }
        if names.is_empty() {
            return Ok(0);
        }
        let wanted: std::collections::HashSet<&str> = names.iter().map(String::as_str).collect();

        if let Some(hash) = path.file_name().and_then(|n| n.to_str()).and_then(folder_hash) {
            self.drop_from_session(&hash).await;
        }
        // And the storyboard's handle, as in `forget`.
        crate::thumbs::release_under(crate::thumbs::state(), &path);
        crate::thumbs::forget_deleted_folder(&path);

        let mut freed = 0u64;
        remove_named_files(&path, &wanted, &mut freed);
        Ok(freed)
    }
}

/// Delete every file under `dir` whose name is wanted, and any directory left empty by doing so. `dir`
/// itself stays: an absent folder would read as a torrent that vanished.
fn remove_named_files(
    dir: &std::path::Path,
    wanted: &std::collections::HashSet<&str>,
    freed: &mut u64,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        // Never followed: a link points somewhere we may not delete from.
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_symlink() {
            continue;
        }
        if meta.is_dir() {
            remove_named_files(&path, wanted, freed);
            // `remove_dir` refuses a directory that still holds anything.
            let _ = std::fs::remove_dir(&path);
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !wanted.contains(name) {
            continue;
        }
        let size = file_disk_size(&path, &meta);
        if std::fs::remove_file(&path).is_ok() {
            *freed += size;
        }
    }
}

/// The sweep itself, apart from the command for the tests.
pub(super) fn clear_all(dirs: &Dirs) -> u64 {
    let mut freed = 0u64;
    for dir in &dirs.roots {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        let in_state = same_dir(&dirs.state, dir);
        for entry in entries.flatten() {
            let path = entry.path();
            let removed = if path.is_dir() {
                // The dot-named ones are the player's bookkeeping, not torrents.
                let named = entry.file_name();
                let named = named.to_string_lossy();
                if named.starts_with('.') || !dirs.is_ours(&path) {
                    continue;
                }
                crate::thumbs::release_under(crate::thumbs::state(), &path);
                crate::thumbs::forget_deleted_folder(&path);
                let size = dir_size(&path);
                std::fs::remove_dir_all(&path).is_ok().then_some(size)
            } else if in_state {
                let size = dir_size(&path);
                std::fs::remove_file(&path).is_ok().then_some(size)
            } else {
                None
            };
            freed += removed.unwrap_or(0);
        }
    }
    freed
}

/// Bytes a file actually occupies, which is **not** its length: the files are sparse, and `len()` is the
/// whole film from the first second (measured on a season with one episode partly fetched: 7.45 GB
/// against 142 MB in blocks).
///
/// On Windows a sparse file (`torrent_storage.rs` asks for it) is measured by the ranges that are not
/// holes, not by `GetCompressedFileSizeW`: that counts clusters, which NTFS gives a cached write only
/// when it reaches the disk (measured: 42 MB of 129 fourteen seconds after the last write).
#[cfg(unix)]
pub(super) fn file_disk_size(_path: &std::path::Path, meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    // In 512-byte units by POSIX definition, whatever the filesystem's own block size.
    meta.blocks().saturating_mul(512)
}

#[cfg(windows)]
pub(super) fn file_disk_size(path: &std::path::Path, meta: &std::fs::Metadata) -> u64 {
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_MORE_DATA};
    use windows_sys::Win32::System::Ioctl::{FILE_ALLOCATED_RANGE_BUFFER, FSCTL_QUERY_ALLOCATED_RANGES};
    use windows_sys::Win32::System::IO::DeviceIoControl;
    /// FILE_ATTRIBUTE_SPARSE_FILE, spelled out rather than taking a feature for one constant.
    const SPARSE: u32 = 0x200;

    let len = meta.len();
    // A file that is not sparse is allocated whole, and its length is the answer.
    if meta.file_attributes() & SPARSE == 0 {
        return len;
    }
    // std opens with every share mode, so the session's own handle is no obstacle. Any failure falls
    // back to the length.
    let Ok(file) = std::fs::File::open(path) else {
        return len;
    };
    let mut query = FILE_ALLOCATED_RANGE_BUFFER { FileOffset: 0, Length: len as i64 };
    let mut ranges = [FILE_ALLOCATED_RANGE_BUFFER::default(); 64];
    let mut total = 0u64;
    loop {
        let mut returned = 0u32;
        // SAFETY: a handle this function owns for the call; the input is one
        // FILE_ALLOCATED_RANGE_BUFFER and the output an array of them, each
        // with its true size in bytes; no OVERLAPPED (a synchronous handle).
        let ok = unsafe {
            DeviceIoControl(
                file.as_raw_handle(),
                FSCTL_QUERY_ALLOCATED_RANGES,
                (&raw const query).cast(),
                size_of::<FILE_ALLOCATED_RANGE_BUFFER>() as u32,
                ranges.as_mut_ptr().cast(),
                size_of_val(&ranges) as u32,
                &mut returned,
                std::ptr::null_mut(),
            )
        };
        // More ranges than the array holds: what fitted is valid, and the
        // query goes on from the end of the last one.
        // SAFETY: no arguments; reads this thread's last error.
        let more = ok == 0 && unsafe { GetLastError() } == ERROR_MORE_DATA;
        if ok == 0 && !more {
            return len;
        }
        let got = &ranges[..returned as usize / size_of::<FILE_ALLOCATED_RANGE_BUFFER>()];
        total += got.iter().map(|r| r.Length.max(0) as u64).sum::<u64>();
        let Some(last) = got.last().filter(|_| more) else {
            break;
        };
        let next = last.FileOffset + last.Length;
        if next >= len as i64 {
            break;
        }
        query = FILE_ALLOCATED_RANGE_BUFFER { FileOffset: next, Length: len as i64 - next };
    }
    total.min(len)
}

#[cfg(not(any(unix, windows)))]
pub(super) fn file_disk_size(_path: &std::path::Path, meta: &std::fs::Metadata) -> u64 {
    meta.len()
}

pub(crate) fn dir_size(path: &std::path::Path) -> u64 {
    // A symlink is never followed: it may point out of the cache, or loop.
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_symlink() {
        return 0;
    }
    if meta.is_file() {
        return file_disk_size(path, &meta);
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    entries.flatten().map(|e| dir_size(&e.path())).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    /// **The viewer points the player at their film library, and nothing of theirs is listed, measured or
    /// deleted**: every destructive path of the module is asked here to leave alone what it did not create.
    #[test]
    fn a_chosen_root_protects_what_it_did_not_create() {
        const HASH: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";
        let base = std::env::temp_dir().join("frameplayer-chosen-root");
        let _ = std::fs::remove_dir_all(&base);

        let state = base.join("cache");
        let library = base.join("Films");
        // Ours, in the chosen root, exactly as `add` would have written it.
        let ours = library.join(format!("Season [{HASH}]"));
        // Theirs: a folder, and a loose file beside it.
        let theirs = library.join("Holiday 2019");
        let their_file = library.join("notes.txt");
        // A name-based folder in the state directory: deletable there.
        let legacy = state.join("Some.Release.2024.WEB-DL");
        for d in [&state, &library, &ours, &theirs, &legacy] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(ours.join("ep1.mkv"), b"ours").unwrap();
        std::fs::write(theirs.join("beach.mp4"), b"theirs").unwrap();
        std::fs::write(&their_file, b"theirs").unwrap();
        std::fs::write(legacy.join("film.mkv"), b"legacy").unwrap();

        let dirs = Dirs {
            state: state.clone(),
            root: library.clone(),
            roots: vec![library.clone(), state.clone()],
            unreachable: false,
        };
        let service = Arc::new(TorrentService::default());

        // Listing: ours from the chosen root, the legacy folder from the state directory.
        let listed = service.list(&dirs);
        let folders: Vec<&str> = listed.iter().map(|r| r.folder.as_str()).collect();
        assert!(folders.contains(&format!("Season [{HASH}]").as_str()));
        assert!(folders.contains(&"Some.Release.2024.WEB-DL"));
        assert!(!folders.contains(&"Holiday 2019"), "listed a folder we did not create");
        assert_eq!(folders.len(), 2, "listed something unexpected: {folders:?}");

        // Deleting: refused for theirs, and the data is still there afterwards.
        let forget = |p: &std::path::Path| {
            crate::net_runtime::block_on(service.forget(&dirs, &p.to_string_lossy()))
        };
        assert!(forget(&theirs).is_err(), "offered to delete a folder we did not create");
        assert!(theirs.join("beach.mp4").is_file());
        // Not a root of ours at all, and a traversal that lands inside one.
        assert!(forget(&base).is_err());
        assert!(forget(&library.join("..").join("Films").join("Holiday 2019")).is_err());
        assert!(theirs.is_dir());

        // The sweep: the loose file in a chosen root is theirs too.
        clear_all(&dirs);
        assert!(theirs.join("beach.mp4").is_file(), "cleared a folder we did not create");
        assert!(their_file.is_file(), "cleared a file we did not write");
        assert!(!ours.exists(), "did not clear our own torrent");
        assert!(!legacy.exists(), "did not clear the older layout in our own directory");

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Deleting the episodes you have watched keeps the others, and the torrent openable.
    #[test]
    fn watched_episodes_go_and_the_rest_stays() {
        const HASH: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";
        let base = std::env::temp_dir().join("frameplayer-prune-files");
        let _ = std::fs::remove_dir_all(&base);

        let folder = base.join(format!("Season [{HASH}]"));
        let extras = folder.join("extras");
        std::fs::create_dir_all(&extras).unwrap();
        for (path, bytes) in [
            (folder.join("ep1.mkv"), &b"watched"[..]),
            (folder.join("ep2.mkv"), &b"watched"[..]),
            (folder.join("ep3.mkv"), &b"not yet"[..]),
            // In a subfolder: the walk takes the empty directory with it.
            (extras.join("ep0.mkv"), &b"watched"[..]),
        ] {
            std::fs::write(path, bytes).unwrap();
        }
        // Ours, and it must survive.
        let meta = meta_path(&base, HASH);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, b"metadata").unwrap();

        let dirs = Dirs::single(base.clone());
        let service = Arc::new(TorrentService::default());
        let names = ["ep1.mkv".to_string(), "ep2.mkv".to_string(), "ep0.mkv".to_string()];
        let freed = crate::net_runtime::block_on(service.forget_files(
            &dirs,
            &folder.to_string_lossy(),
            &names,
        ))
        .unwrap();

        assert!(!folder.join("ep1.mkv").exists());
        assert!(!folder.join("ep2.mkv").exists());
        assert!(folder.join("ep3.mkv").is_file(), "deleted an episode nobody watched");
        assert!(!extras.exists(), "left an empty directory behind");
        assert!(folder.is_dir(), "removed the torrent instead of pruning it");
        assert!(meta.is_file(), "threw away the metadata that makes reopening free");
        assert!(freed > 0);

        // The same guards as `forget`.
        let outside = base.join("Their Films");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("ep1.mkv"), b"theirs").unwrap();
        let dirs = Dirs {
            state: base.join("cache"),
            root: base.clone(),
            roots: vec![base.clone()],
            unreachable: false,
        };
        std::fs::create_dir_all(&dirs.state).unwrap();
        let refused = crate::net_runtime::block_on(service.forget_files(
            &dirs,
            &outside.to_string_lossy(),
            &names,
        ));
        assert!(refused.is_err(), "pruned a folder we did not create");
        assert!(outside.join("ep1.mkv").is_file());

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Escapes are refused before anything is touched.
    #[test]
    fn forget_refuses_escapes() {
        let base = std::env::temp_dir().join("frameplayer-forget-guard");
        std::fs::create_dir_all(base.join("victim")).unwrap();
        let service = Arc::new(TorrentService::default());

        for bad in [
            "",
            "..",
            "../victim",
            "../../etc",
            "a/b",
            "a\\b",
            ".hidden",
            "sub/../../victim",
        ] {
            let r = crate::net_runtime::block_on(service.forget(&Dirs::single(base.clone()), &base.join(bad).to_string_lossy()));
            assert!(r.is_err(), "{bad:?} should have been refused");
        }
        // The guard is not merely returning errors — nothing was removed.
        assert!(base.join("victim").is_dir());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A sparse file is measured by what it holds, not by its length: two ranges written into a 32 MB file
    /// count as two ranges, at once; the same bytes in a file that is not sparse are the whole file.
    #[cfg(windows)]
    #[test]
    fn a_sparse_file_counts_what_it_holds() {
        use std::io::{Seek, SeekFrom, Write};
        const MB: u64 = 1024 * 1024;
        let base = std::env::temp_dir().join("frameplayer-sparse-size");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let write = |name: &str, sparse: bool| {
            let path = base.join(name);
            let mut f = std::fs::OpenOptions::new().create(true).truncate(true).read(true).write(true).open(&path).unwrap();
            if sparse {
                assert!(crate::torrent_storage::mark_file_sparse(&f));
            }
            f.set_len(32 * MB).unwrap();
            f.write_all(&[7u8; 64 * 1024]).unwrap();
            f.seek(SeekFrom::Start(16 * MB)).unwrap();
            f.write_all(&[7u8; 64 * 1024]).unwrap();
            drop(f);
            let meta = std::fs::metadata(&path).unwrap();
            (meta.len(), file_disk_size(&path, &meta))
        };
        let (len, held) = write("sparse.bin", true);
        assert_eq!(len, 32 * MB);
        assert!((128 * 1024..=MB).contains(&held), "a sparse file with two 64 KB ranges counted {held}");
        let (len, held) = write("plain.bin", false);
        assert_eq!(held, len);
        let _ = std::fs::remove_dir_all(&base);
    }
}
