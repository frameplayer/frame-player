//! Torrent storage that opens a file when it is read and closes it when the budget says so:
//! librqbit's own holds one descriptor per file of every torrent in the session, for good. Running
//! out costs the process hardware decoding and its audio clock (.claude/rules/torrents-core.md).
//!
//! Kept as upstream has it: `init` creates every file, empty (`torrent_offline_file` and `dir_size`
//! read them); Windows gets `FSCTL_SET_SPARSE` before the first write (`file_disk_size` counts on
//! it); `take()` leaves the old storage useless.

use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock, TryLockError, Weak};

use anyhow::Context as _;
use librqbit::storage::filesystem::{FilesystemStorageFactory, OurFileExt};
use librqbit::storage::{BoxStorageFactory, StorageFactory, TorrentStorage};
use librqbit::{ManagedTorrentShared, TorrentMetadata};

/// How many torrent files may hold a descriptor at once, across the session. Too few costs an
/// `open` on the next read, never an error; enough for a file streaming, one prefetched, one
/// checked and a peer set writing.
const OPEN_FILE_BUDGET: usize = 64;

/// Windows wants to be told a file is sparse before anything is written into it.
#[derive(Clone, Copy)]
enum Access {
    Read,
    Write,
}

/// A path, and a descriptor only while it is worth holding.
struct LazyFile {
    /// `None` for a BitTorrent v2 padding entry, which has no file; reading one is a bug.
    path: Option<PathBuf>,
    fd: RwLock<Option<File>>,
    #[cfg(windows)]
    sparse_marked: AtomicBool,
}

impl LazyFile {
    fn new(path: Option<PathBuf>) -> Arc<Self> {
        Arc::new(Self {
            path,
            fd: RwLock::new(None),
            #[cfg(windows)]
            sparse_marked: AtomicBool::new(false),
        })
    }

    /// In `remove_file` the handle goes before the name: Windows refuses to unlink an open file,
    /// and macOS lets the writes go on to a file with no name.
    fn close(&self) {
        let mut fd = self.fd.write().unwrap_or_else(|e| e.into_inner());
        *fd = None;
    }
}

#[cfg(windows)]
pub(crate) fn mark_file_sparse(f: &File) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Ioctl::FSCTL_SET_SPARSE;
    use windows_sys::Win32::System::IO::DeviceIoControl;

    // A refusal is not an error: the file occupies its whole length.
    // SAFETY: the handle of a file `f` keeps open for the call;
    // FSCTL_SET_SPARSE takes no input and gives no output, so every buffer
    // is null with a length of 0, and the call is synchronous (no OVERLAPPED).
    unsafe {
        DeviceIoControl(
            f.as_raw_handle() as _,
            FSCTL_SET_SPARSE,
            std::ptr::null(),
            0,
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        ) != 0
    }
}

/// The descriptor budget, shared by every storage in the process. **FIFO, not LRU, on purpose**:
/// recency would be recorded on every read to save one `open`.
struct FdPool {
    budget: usize,
    open: Mutex<VecDeque<Weak<LazyFile>>>,
}

impl FdPool {
    fn new(budget: usize) -> Self {
        Self {
            budget,
            open: Mutex::new(VecDeque::new()),
        }
    }

    /// Register a freshly opened file and close what the budget no longer covers. **Eviction never
    /// blocks**: a victim somebody is reading is skipped (`try_write`), or two threads each opening
    /// a file while holding another's lock would deadlock.
    fn admit(&self, file: &Arc<LazyFile>) {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        open.push_back(Arc::downgrade(file));

        // A busy victim goes to the back: without a bound this would spin.
        let mut attempts = open.len();
        while open.len() > self.budget && attempts > 0 {
            attempts -= 1;
            let Some(weak) = open.pop_front() else { break };
            // The storage that owned it is gone; the descriptor went with it.
            let Some(victim) = weak.upgrade() else { continue };
            if Arc::ptr_eq(&victim, file) {
                open.push_back(weak);
                continue;
            }
            match victim.fd.try_write() {
                Ok(mut fd) => *fd = None,
                Err(TryLockError::Poisoned(p)) => *p.into_inner() = None,
                Err(TryLockError::WouldBlock) => open.push_back(weak),
            };
        }
    }
}

fn pool() -> &'static Arc<FdPool> {
    static POOL: OnceLock<Arc<FdPool>> = OnceLock::new();
    POOL.get_or_init(|| Arc::new(FdPool::new(OPEN_FILE_BUDGET)))
}

/// Read or write one file, opening it first if it is not open.
fn with_file<R>(
    file: &Arc<LazyFile>,
    pool: &FdPool,
    access: Access,
    f: impl FnOnce(&File) -> anyhow::Result<R>,
) -> anyhow::Result<R> {
    let path = file
        .path
        .as_ref()
        .context("bug: this torrent entry is padding and has no file")?;

    // The common case: already open, and a read lock is all it costs.
    {
        let fd = file.fd.read().unwrap_or_else(|e| e.into_inner());
        if let Some(open) = fd.as_ref() {
            prepare(file, open, access);
            return f(open).with_context(|| format!("error accessing {path:?}"));
        }
    }

    let mut fd = file.fd.write().unwrap_or_else(|e| e.into_inner());
    let fresh = fd.is_none();
    if fresh {
        // Never `create`: a file deleted behind our back must not come back as zeros.
        let open = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .with_context(|| format!("error opening {path:?}"))?;
        #[cfg(windows)]
        file.sparse_marked.store(false, Ordering::Release);
        *fd = Some(open);
    }
    let open = fd.as_ref().expect("just opened");
    prepare(file, open, access);
    let result = f(open).with_context(|| format!("error accessing {path:?}"));
    drop(fd);

    // After the lock, or the pool could pick this very file and find it held.
    if fresh {
        pool.admit(file);
    }
    result
}

#[allow(unused_variables)]
fn prepare(file: &LazyFile, open: &File, access: Access) {
    #[cfg(windows)]
    if matches!(access, Access::Write) && !file.sparse_marked.swap(true, Ordering::AcqRel) {
        mark_file_sparse(open);
    }
}

pub struct LazyStorage {
    output_folder: PathBuf,
    files: Vec<Arc<LazyFile>>,
    pool: Arc<FdPool>,
    /// Set by `take()`: whoever holds the old storage can no longer write through it.
    dead: AtomicBool,
}

impl LazyStorage {
    fn file(&self, file_id: usize) -> anyhow::Result<&Arc<LazyFile>> {
        if self.dead.load(Ordering::Acquire) {
            anyhow::bail!("this storage has been taken over");
        }
        self.files.get(file_id).context("no such file")
    }

    /// Create every file of the torrent, holding none open. Apart from `init`, to be tested without
    /// a librqbit session.
    fn create_files(
        &mut self,
        paths: impl IntoIterator<Item = Option<PathBuf>>,
        allow_overwrite: bool,
    ) -> anyhow::Result<()> {
        let mut files = Vec::new();
        for path in paths {
            let Some(path) = path else {
                files.push(LazyFile::new(None));
                continue;
            };
            std::fs::create_dir_all(path.parent().context("bug: no parent")?)?;
            // Opened only to be created.
            if allow_overwrite {
                OpenOptions::new()
                    .create(true)
                    .truncate(false)
                    .read(true)
                    .write(true)
                    .open(&path)
                    .with_context(|| format!("error opening {path:?} in read/write mode"))?;
            } else {
                OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&path)
                    .with_context(|| {
                        format!("error creating a new file (allow_overwrite = false) {path:?}")
                    })?;
            }
            files.push(LazyFile::new(Some(path)));
        }
        self.files = files;
        Ok(())
    }
}

impl TorrentStorage for LazyStorage {
    fn init(
        &mut self,
        shared: &ManagedTorrentShared,
        metadata: &TorrentMetadata,
    ) -> anyhow::Result<()> {
        self.output_folder = shared.output_folder().to_owned();
        let folder = self.output_folder.clone();
        let paths = metadata.file_infos.iter().map(|f| {
            (!f.attrs.padding).then(|| folder.join(&f.relative_filename))
        });
        let paths: Vec<_> = paths.collect();
        self.create_files(paths, shared.allow_overwrite())
    }

    fn pread_exact(&self, file_id: usize, offset: u64, buf: &mut [u8]) -> anyhow::Result<()> {
        let file = self.file(file_id)?;
        with_file(file, &self.pool, Access::Read, |f| f.pread_exact(offset, buf))
    }

    fn pwrite_all(&self, file_id: usize, offset: u64, buf: &[u8]) -> anyhow::Result<()> {
        let file = self.file(file_id)?;
        with_file(file, &self.pool, Access::Write, |f| f.pwrite_all(offset, buf))
    }

    /// Forwarded: the trait's default would split one chunk into two writes.
    fn pwrite_all_vectored(
        &self,
        file_id: usize,
        offset: u64,
        bufs: [std::io::IoSlice<'_>; 2],
    ) -> anyhow::Result<usize> {
        let file = self.file(file_id)?;
        with_file(file, &self.pool, Access::Write, |f| {
            f.pwrite_all_vectored(offset, bufs)
        })
    }

    fn remove_file(&self, file_id: usize, filename: &Path) -> anyhow::Result<()> {
        // The handle goes before the name (`LazyFile::close`). The removal is by path, so a file id
        // out of range does not matter.
        if let Some(file) = self.files.get(file_id) {
            file.close();
        }
        Ok(std::fs::remove_file(self.output_folder.join(filename))?)
    }

    fn ensure_file_length(&self, file_id: usize, length: u64) -> anyhow::Result<()> {
        let file = self.file(file_id)?;
        with_file(file, &self.pool, Access::Write, |f| Ok(f.set_len(length)?))
    }

    fn remove_directory_if_empty(&self, path: &Path) -> anyhow::Result<()> {
        let path = self.output_folder.join(path);
        if !path.is_dir() {
            anyhow::bail!("cannot remove dir: {path:?} is not a directory")
        }
        if std::fs::read_dir(&path)?.count() == 0 {
            std::fs::remove_dir(&path).with_context(|| format!("error removing {path:?}"))
        } else {
            Ok(())
        }
    }

    fn take(&self) -> anyhow::Result<Box<dyn TorrentStorage>> {
        // The file table is shared, descriptors included; only `dead` is not.
        let next = LazyStorage {
            output_folder: self.output_folder.clone(),
            files: self.files.clone(),
            pool: self.pool.clone(),
            dead: AtomicBool::new(false),
        };
        self.dead.store(true, Ordering::Release);
        Ok(Box::new(next))
    }
}

#[derive(Clone)]
struct LazyStorageFactory {
    pool: Arc<FdPool>,
}

impl StorageFactory for LazyStorageFactory {
    // Boxed here, not by `StorageFactoryExt::boxed`: its wrapper answers `is_type_id` for itself,
    // and the override below would be silently discarded.
    type Storage = Box<dyn TorrentStorage>;

    fn create(
        &self,
        shared: &ManagedTorrentShared,
        _metadata: &TorrentMetadata,
    ) -> anyhow::Result<Box<dyn TorrentStorage>> {
        Ok(Box::new(LazyStorage {
            output_folder: shared.output_folder().to_owned(),
            files: Vec::new(),
            pool: self.pool.clone(),
            dead: AtomicBool::new(false),
        }))
    }

    /// **This is a filesystem storage, and it has to say so**:
    /// `JsonSessionPersistenceStore::update_db` refuses to record a torrent of any other factory,
    /// and every open would re-hash everything. True of it: same folder, same relative paths, same
    /// files.
    fn is_type_id(&self, type_id: std::any::TypeId) -> bool {
        type_id == std::any::TypeId::of::<Self>()
            || type_id == std::any::TypeId::of::<FilesystemStorageFactory>()
    }

    fn clone_box(&self) -> BoxStorageFactory {
        Box::new(self.clone())
    }
}

/// What `SessionOptions::default_storage_factory` is given.
pub fn storage_factory() -> BoxStorageFactory {
    Box::new(LazyStorageFactory {
        pool: pool().clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("frameplayer-storage-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn storage(dir: &Path, budget: usize, count: usize) -> LazyStorage {
        let pool = Arc::new(FdPool::new(budget));
        let mut s = LazyStorage {
            output_folder: dir.to_owned(),
            files: Vec::new(),
            pool,
            dead: AtomicBool::new(false),
        };
        let paths = (0..count).map(|i| Some(dir.join(format!("f{i}.bin"))));
        s.create_files(paths, true).unwrap();
        s
    }

    fn open_count(s: &LazyStorage) -> usize {
        s.files
            .iter()
            .filter(|f| f.fd.read().unwrap().is_some())
            .count()
    }

    #[test]
    fn the_open_file_budget_is_a_ceiling() {
        let dir = scratch("budget");
        let s = storage(&dir, 4, 40);
        for i in 0..40 {
            s.ensure_file_length(i, 8).unwrap();
            s.pwrite_all(i, 0, &[i as u8; 8]).unwrap();
            assert!(
                open_count(&s) <= 4,
                "held {} descriptors at file {i}",
                open_count(&s)
            );
        }
        assert!(open_count(&s) <= 4);
    }

    #[test]
    fn creating_the_files_opens_none_of_them() {
        let dir = scratch("create");
        let s = storage(&dir, 4, 12);
        assert_eq!(open_count(&s), 0);
        for i in 0..12 {
            assert!(dir.join(format!("f{i}.bin")).is_file(), "f{i} was not created");
        }
    }

    /// Positional I/O makes reopening free of consequences.
    #[test]
    fn data_survives_being_evicted() {
        let dir = scratch("evict");
        let s = storage(&dir, 2, 8);
        for i in 0..8u8 {
            s.pwrite_all(i as usize, 0, &[i; 16]).unwrap();
        }
        for i in 0..8u8 {
            let mut buf = [0u8; 16];
            s.pread_exact(i as usize, 0, &mut buf).unwrap();
            assert_eq!(buf, [i; 16], "file {i} came back wrong");
        }
    }

    #[test]
    fn offsets_are_absolute_across_reopens() {
        let dir = scratch("offsets");
        let s = storage(&dir, 1, 3);
        s.ensure_file_length(0, 32).unwrap();
        s.pwrite_all(0, 16, b"tail").unwrap();
        s.pwrite_all(1, 0, b"other").unwrap();
        s.pwrite_all(0, 0, b"head").unwrap();
        let mut buf = [0u8; 4];
        s.pread_exact(0, 16, &mut buf).unwrap();
        assert_eq!(&buf, b"tail");
        s.pread_exact(0, 0, &mut buf).unwrap();
        assert_eq!(&buf, b"head");
    }

    /// librqbit relies on it when a torrent is paused or deleted.
    #[test]
    fn take_leaves_the_old_storage_dead() {
        let dir = scratch("take");
        let s = storage(&dir, 4, 2);
        s.pwrite_all(0, 0, b"x").unwrap();
        let next = s.take().unwrap();
        assert!(s.pwrite_all(0, 0, b"y").is_err(), "the old storage still writes");
        assert!(s.pread_exact(0, 0, &mut [0u8; 1]).is_err());
        let mut buf = [0u8; 1];
        next.pread_exact(0, 0, &mut buf).unwrap();
        assert_eq!(&buf, b"x");
    }

    /// See `LazyFile::close`.
    #[test]
    fn removing_a_file_closes_it_first() {
        let dir = scratch("remove");
        let s = storage(&dir, 4, 2);
        s.pwrite_all(0, 0, b"x").unwrap();
        assert_eq!(open_count(&s), 1);
        s.remove_file(0, Path::new("f0.bin")).unwrap();
        assert_eq!(open_count(&s), 0);
        assert!(!dir.join("f0.bin").exists());
    }
}
