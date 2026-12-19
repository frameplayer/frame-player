//! The pictures of plugins kept on disk between runs of the player: the second place [`super::gate`] looks, after
//! its memory and before the server.
//!
//! Filed by installation. Each installation of a plugin has a random number of its own (`Record::vault`); its
//! pictures are in a folder named by that number, each in a file named by a digest of the number and the picture's
//! address. Nothing of an address is written down, nor the cookies that went with it: a file holds the picture, and a
//! header with its kind and length, when its server last gave or confirmed it, the validators to ask it again by, the
//! certificates it was held to, and a digest of the number and the cookies. An installation from before there were
//! vaults (0) keeps its pictures in memory only.
//!
//! The number lies in the player's state, which whoever can read this folder can read as well: they can test a
//! guess of an address against a file's name offline. That is accepted; the pictures themselves lie here as they are.
//!
//! Kept only while the history keeps anything about the address (`thumbs::is_private`), and written through the
//! thumbnails' gate with the purge count taken before the picture was fetched (`commit_cache_write`), its temporary
//! file made under that gate as well: "Clear history" empties the folder ([`Place::clear`]), and a write under way
//! then neither lands nor makes anything after it. A removed installation's folder goes with the rest of its removal
//! ([`Place::drop_vault`]), and one that no installation has goes in a run's clean-up ([`Place::sweep`]).
//!
//! Each picture kept has a version ([`Header::version`]), new when its server gives it and the same when its server
//! confirms it: what a request does to the file because of its server's answer, it does to the version it asked
//! about, never to one another request kept meanwhile ([`Place::renew`], [`Place::delete`]).
//!
//! All of it stays under [`KEPT_BYTES`]: counted once a run, then by what is written and deleted, every change of
//! the files made in one turn ([`Place::turn`]) so that a count of the folder is never overtaken by a change it did
//! not see. Past that, or after a write that failed, the least lately used go: a file's modification time is when it
//! was last used.

use std::fs;
use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::gate::MAX_PICTURE;

/// All the folder together, at the most.
const KEPT_BYTES: u64 = 512 * 1024 * 1024;
/// What a clean-up for room leaves: the next few writes do not each start another.
const TRIMMED_TO: u64 = KEPT_BYTES / 10 * 9;
/// A picture not used in this long goes in the clean-up.
const UNUSED_FOR: Duration = Duration::from_secs(90 * 24 * 60 * 60);
/// A temporary file older than this is a write that never finished.
const TEMP_FOR: Duration = Duration::from_secs(10 * 60);
/// An `ETag` longer than this is not kept: a server's own text, which may name an account or carry a token.
pub(crate) const ETAG_MAX: usize = 128;
/// A `Last-Modified` is a date; anything longer is not one.
pub(crate) const MODIFIED_MAX: usize = 64;
/// What a file begins with, then the header's length (4 bytes, little-endian), the header, the picture.
const MAGIC: &[u8; 4] = b"FPK1";
const HEADER_MAX: usize = 64 * 1024;

/// What a picture is kept with, beside its bytes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Header {
    pub kind: String,
    /// When its server last gave it or confirmed it (a `304`), in seconds since 1970. The file's modification
    /// time is something else: when the picture was last used.
    pub fetched: u64,
    pub etag: Option<String>,
    pub modified: Option<String>,
    /// The certificates it was held to.
    pub pins: Option<Vec<String>>,
    /// A digest of the vault and the cookies that went with it ([`cookies_digest`]); none when none went.
    pub cookies: Option<String>,
    /// The picture's length, against a file cut short.
    pub length: u64,
    /// Which picture this is: drawn when its server gives it ([`fresh_version`]), kept when its server confirms it.
    pub version: u64,
}

/// A picture read back.
pub(crate) struct Stored {
    pub header: Header,
    /// The header's kind, as the bytes themselves say it.
    pub kind: &'static str,
    pub bytes: Vec<u8>,
}

/// The history's rules the folder keeps to: the player's own ([`PLAYER`]), or a test's.
#[derive(Clone, Copy)]
pub(crate) struct Rules {
    /// Whether anything may be kept about this address: the history is on, and keeps links.
    pub keeps: fn(&str) -> bool,
    /// The purge count a write notes before its picture is fetched.
    pub epoch: fn() -> u64,
    /// Runs the commit only while nothing purged the caches since the count, under the purges' gate.
    pub commit: fn(&str, u64, &mut dyn FnMut() -> bool) -> bool,
}

pub(crate) const PLAYER: Rules = Rules {
    keeps: |address| !crate::thumbs::is_private(address),
    epoch: crate::thumbs::cache_epoch,
    commit: |address, epoch, commit| crate::thumbs::commit_cache_write(address, epoch, commit),
};

/// The folder, the rules it keeps to, and what is known of its size.
pub(crate) struct Place {
    root: PathBuf,
    rules: Rules,
    /// The bytes of every picture in it; none until a run's clean-up counted them. Held for every change of the
    /// folder's files ([`Self::turn`]).
    count: Mutex<Option<u64>>,
}

/// The player's folder, among its caches.
pub(crate) fn player() -> &'static Place {
    static PLACE: OnceLock<Place> = OnceLock::new();
    PLACE.get_or_init(|| Place::at(crate::commands::cache_dir().join("plugin-pictures"), PLAYER))
}

/// Once a run, at the first picture: the clean-up, on a thread of its own. `vaults` reads every installation the
/// state has; when it cannot be read, no folder is taken for one of nobody's.
pub(crate) fn start_once(vaults: fn() -> Option<Vec<u64>>) {
    static STARTED: OnceLock<()> = OnceLock::new();
    // A test's folder is shared by every test of the run, whose plugins the state does not know.
    if cfg!(test) {
        return;
    }
    STARTED.get_or_init(|| {
        std::thread::spawn(move || player().sweep(vaults));
    });
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A digest of the vault and a text: what an address or a cookie is known by here.
fn digest(vault: u64, text: &str) -> String {
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    ctx.update(&vault.to_le_bytes());
    ctx.update(&[0]);
    ctx.update(text.as_bytes());
    hex(ctx.finish().as_ref())
}

/// The cookies that went with a picture, as they are compared: a digest under the vault, so that a session is never
/// written down.
pub(crate) fn cookies_digest(vault: u64, cookies: Option<&str>) -> Option<String> {
    cookies.map(|c| digest(vault, c))
}

pub(crate) fn seconds(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// The names of ours, and nothing else is touched: a folder of a vault (16 hexadecimal digits), a picture (64 and
/// `.pic`), a temporary file of one (64, a dot, 16 and `.tmp`).
fn hex_of(text: &str, digits: usize) -> bool {
    text.len() == digits && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn folder_name(name: &str) -> Option<u64> {
    hex_of(name, 16).then(|| u64::from_str_radix(name, 16).ok()).flatten()
}

fn picture_name(name: &str) -> bool {
    name.strip_suffix(".pic").is_some_and(|stem| hex_of(stem, 64))
}

fn temp_name(name: &str) -> bool {
    name.strip_suffix(".tmp").and_then(|rest| rest.split_once('.')).is_some_and(|(stem, tail)| hex_of(stem, 64) && hex_of(tail, 16))
}

fn random() -> u64 {
    let mut b = [0u8; 8];
    let _ = ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut b);
    u64::from_le_bytes(b)
}

/// The version of a picture its server has just given.
pub(crate) fn fresh_version() -> u64 {
    random()
}

/// The size of a real file, never one a link leads to.
fn real_file(path: &Path) -> Option<fs::Metadata> {
    fs::symlink_metadata(path).ok().filter(fs::Metadata::is_file)
}

impl Place {
    pub(crate) fn at(root: PathBuf, rules: Rules) -> Place {
        Place { root, rules, count: Mutex::new(None) }
    }

    /// Whether anything is kept about this address.
    pub(crate) fn keeps(&self, address: &str) -> bool {
        (self.rules.keeps)(address)
    }

    /// The purge count a write notes before its picture is fetched.
    pub(crate) fn epoch(&self) -> u64 {
        (self.rules.epoch)()
    }

    /// The turn every change of the folder's files is made in (a file moved into place or deleted, a folder made or
    /// removed, a clean-up from its count to its last deletion), with the count it keeps. Taken after the purges'
    /// gate and after the plugins' state, never before either: nothing is waited for while it is held.
    fn turn(&self) -> MutexGuard<'_, Option<u64>> {
        self.count.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn folder(&self, vault: u64) -> PathBuf {
        self.root.join(format!("{vault:016x}"))
    }

    pub(crate) fn file_of(&self, vault: u64, address: &str) -> PathBuf {
        self.folder(vault).join(format!("{}.pic", digest(vault, address)))
    }

    /// The picture kept for this address, checked whole: its header read, its length the header's, its bytes a
    /// picture of the header's kind by `valid` (the gate's own measure and limits). Anything wrong with it is no
    /// picture, and its file goes. Not marked used: that is the caller's once the way to it is checked ([`Self::used`]).
    pub(crate) fn read(&self, vault: u64, address: &str, valid: impl Fn(&[u8]) -> Option<&'static str>) -> Option<Stored> {
        if vault == 0 || !self.keeps(address) {
            return None;
        }
        let file = self.file_of(vault, address);
        real_file(&file)?;
        let mut all = Vec::new();
        let read = fs::File::open(&file).and_then(|f| f.take((8 + HEADER_MAX + MAX_PICTURE + 1) as u64).read_to_end(&mut all));
        if read.is_err() {
            return None;
        }
        let whole = Self::split(&all).and_then(|(header, bytes)| {
            let kind = valid(bytes).filter(|kind| *kind == header.kind && header.length == bytes.len() as u64)?;
            Some(Stored { bytes: bytes.to_vec(), header, kind })
        });
        match whole {
            Some(stored) => Some(stored),
            None => {
                self.remove(&file);
                None
            }
        }
    }

    fn split(all: &[u8]) -> Option<(Header, &[u8])> {
        if all.get(..4)? != MAGIC {
            return None;
        }
        let length = u32::from_le_bytes(all.get(4..8)?.try_into().ok()?) as usize;
        if length > HEADER_MAX {
            return None;
        }
        let header = serde_json::from_slice(all.get(8..8 + length)?).ok()?;
        Some((header, all.get(8 + length..)?))
    }

    /// The header of the file kept there, read without its picture.
    fn header_at(file: &Path) -> Option<Header> {
        real_file(file)?;
        let mut head = Vec::new();
        fs::File::open(file).and_then(|f| f.take((8 + HEADER_MAX) as u64).read_to_end(&mut head)).ok()?;
        Self::split(&head).map(|(header, _)| header)
    }

    /// A picture read and found to be the one its way leads to now: used now, for the clean-up's order.
    pub(crate) fn used(&self, vault: u64, address: &str) {
        let file = self.file_of(vault, address);
        if real_file(&file).is_none() {
            return;
        }
        if let Ok(file) = fs::File::options().write(true).open(file) {
            let _ = file.set_modified(SystemTime::now());
        }
    }

    /// Keeps a picture its server has just given, over whatever is kept for the address, in a temporary file of this
    /// writer's own that is moved into place: the last whole file wins. Asked of the history, and committed through
    /// its gate with `epoch`, the purge count taken before the picture was fetched; the temporary file is made under
    /// that gate too. `still` is asked under that gate just before the move: whether the installation in the state is
    /// still the one the picture was fetched for. Whether it landed.
    pub(crate) fn write(&self, vault: u64, address: &str, epoch: u64, header: &Header, bytes: &[u8], still: &dyn Fn() -> bool) -> bool {
        self.put(vault, address, epoch, header, bytes, still, false)
    }

    /// Keeps a picture its server confirmed (a `304`) with its header renewed, as [`Self::write`] does, but only over
    /// the very picture it confirms (`header.version`): one another request deleted or replaced meanwhile, on an
    /// answer of its own, is neither brought back nor overwritten by this one.
    pub(crate) fn renew(&self, vault: u64, address: &str, epoch: u64, header: &Header, bytes: &[u8], still: &dyn Fn() -> bool) -> bool {
        self.put(vault, address, epoch, header, bytes, still, true)
    }

    #[allow(clippy::too_many_arguments)]
    fn put(&self, vault: u64, address: &str, epoch: u64, header: &Header, bytes: &[u8], still: &dyn Fn() -> bool, renewal: bool) -> bool {
        if vault == 0 || !self.keeps(address) {
            return false;
        }
        let Ok(header_bytes) = serde_json::to_vec(header) else { return false };
        if header_bytes.len() > HEADER_MAX || header.length != bytes.len() as u64 {
            return false;
        }
        let dest = self.file_of(vault, address);
        let Some(folder) = dest.parent() else { return false };
        let stem = digest(vault, address);
        let temp = folder.join(format!("{stem}.{:016x}.tmp", random()));
        // Made under the purges' gate: a clear that came first leaves nothing made, and one that comes after takes
        // the file with its folder, so nothing of a picture whose history was cleared is written where a name leads.
        let mut made = None;
        (self.rules.commit)(address, epoch, &mut || {
            let _turn = self.turn();
            let file = fs::create_dir_all(folder).and_then(|()| fs::File::create(&temp));
            let ok = file.is_ok();
            made = Some(file);
            ok
        });
        // Not let through: nothing is kept about the address now, or the caches were cleared since it was asked for.
        let Some(made) = made else { return false };
        let written = made.and_then(|mut out| {
            out.write_all(MAGIC)?;
            out.write_all(&(header_bytes.len() as u32).to_le_bytes())?;
            out.write_all(&header_bytes)?;
            out.write_all(bytes)?;
            out.sync_all()
        });
        if written.is_err() {
            self.discard(&temp);
            // A full disk, most likely: room is made for the next.
            self.trim(None);
            return false;
        }
        let size = (8 + header_bytes.len() + bytes.len()) as u64;
        let mut landed = false;
        (self.rules.commit)(address, epoch, &mut || {
            // Asked before the turn is taken: it reads the plugins' state, whose lock a removal holds while it
            // waits for the turn to delete the installation's folder.
            if !still() {
                return false;
            }
            let mut count = self.turn();
            if renewal && Self::header_at(&dest).is_none_or(|kept| kept.version != header.version) {
                return false;
            }
            let replaced = real_file(&dest).map_or(0, |m| m.len());
            landed = fs::rename(&temp, &dest).is_ok();
            if let Some(n) = count.as_mut().filter(|_| landed) {
                *n = n.saturating_sub(replaced) + size;
            }
            landed
        });
        if !landed {
            self.discard(&temp);
            return false;
        }
        let over = self.turn().is_some_and(|n| n > KEPT_BYTES);
        if over {
            self.trim(None);
        }
        true
    }

    /// A temporary file that is not to land, and its folder when nothing else is in it: a removal may have taken it
    /// while the file was written, and a write that made it for nothing leaves no empty folder behind.
    fn discard(&self, temp: &Path) {
        let _turn = self.turn();
        let _ = fs::remove_file(temp);
        if let Some(folder) = temp.parent() {
            let _ = fs::remove_dir(folder);
        }
    }

    /// The picture a request asked its server about again, which its server no longer gives, or gives only by a
    /// redirect: deleted while it is still the one kept (`version`), and never a later one another request kept
    /// meanwhile on an answer of its own.
    pub(crate) fn delete(&self, vault: u64, address: &str, version: u64) {
        let file = self.file_of(vault, address);
        let mut count = self.turn();
        if Self::header_at(&file).is_some_and(|kept| kept.version == version) {
            Self::unlink(&mut count, &file);
        }
    }

    /// A file that is not whole.
    fn remove(&self, file: &Path) {
        let mut count = self.turn();
        Self::unlink(&mut count, file);
    }

    fn unlink(count: &mut Option<u64>, file: &Path) {
        let Some(meta) = real_file(file) else { return };
        if fs::remove_file(file).is_ok() {
            if let Some(n) = count.as_mut() {
                *n = n.saturating_sub(meta.len());
            }
        }
    }

    /// A folder of ours removed in the turn: the count loses what went, and only that when not all of it could.
    fn remove_folder(count: &mut Option<u64>, folder: &Path) -> std::io::Result<()> {
        let before = Self::size_of(folder);
        let removed = fs::remove_dir_all(folder);
        let left = if removed.is_ok() { 0 } else { Self::size_of(folder) };
        if let Some(n) = count.as_mut() {
            *n = n.saturating_sub(before.saturating_sub(left));
        }
        removed
    }

    /// A removed installation's folder, in its removal's clean-up: an error leaves the removal to be cleaned again.
    pub(crate) fn drop_vault(&self, vault: u64) -> std::io::Result<()> {
        if vault == 0 {
            return Ok(());
        }
        let folder = self.folder(vault);
        let mut count = self.turn();
        let meta = match fs::symlink_metadata(&folder) {
            Ok(meta) => meta,
            // Not there, nor anything it could be in: nothing was kept. Any other error is no proof of that.
            Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Ok(()),
            Err(e) => return Err(e),
        };
        // A link put in its place is taken away, not followed.
        if !meta.is_dir() {
            return fs::remove_file(&folder);
        }
        Self::remove_folder(&mut count, &folder)
    }

    /// "Clear history": every picture of every plugin. Called under the purges' gate, which a write under way then
    /// finds closed to it. A folder that could not be removed stays counted, and the first error is the answer.
    pub(crate) fn clear(&self) -> std::io::Result<()> {
        let mut count = self.turn();
        let (mut left, mut failed) = (0, None);
        for (_, folder) in self.folders() {
            if let Err(e) = fs::remove_dir_all(&folder) {
                left += Self::size_of(&folder);
                failed.get_or_insert(e);
            }
        }
        *count = Some(left);
        failed.map_or(Ok(()), Err)
    }

    /// A run's clean-up: the folders of installations no longer there (`vaults`, when the state can be read), the
    /// temporary files of writes that never finished, then what is past its time or over the size, counting it all.
    ///
    /// The folders are listed before the state is read. A folder is made only for an installation the state named
    /// when its picture was asked for, and a vault is never another installation's, so one listed that the state
    /// read after does not name is a removed installation's; read the other way round, a plugin installed between
    /// the two would lose the folder its first pictures were just kept in.
    pub(crate) fn sweep(&self, vaults: impl FnOnce() -> Option<Vec<u64>>) {
        let folders = self.folders();
        if let Some(vaults) = vaults() {
            let mut count = self.turn();
            for (vault, folder) in folders {
                if !vaults.contains(&vault) {
                    let _ = Self::remove_folder(&mut count, &folder);
                }
            }
        }
        self.trim(None);
    }

    /// The real folders of ours, never one a link leads to.
    fn folders(&self) -> Vec<(u64, PathBuf)> {
        let mut out = Vec::new();
        for entry in fs::read_dir(&self.root).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let Some(vault) = name.to_str().and_then(folder_name) else { continue };
            if fs::symlink_metadata(entry.path()).is_ok_and(|m| m.is_dir()) {
                out.push((vault, entry.path()));
            }
        }
        out
    }

    /// The bytes of the pictures in a folder, as the count has them.
    fn size_of(folder: &Path) -> u64 {
        let pictures = fs::read_dir(folder).into_iter().flatten().flatten().filter(|e| e.file_name().to_str().is_some_and(picture_name));
        pictures.filter_map(|e| real_file(&e.path())).map(|m| m.len()).sum()
    }

    /// What is past its time goes (a temporary file, a picture not used in [`UNUSED_FOR`]), then, when all of it is
    /// over [`KEPT_BYTES`], the least lately used down to [`TRIMMED_TO`]; the count is what is left. All of it in one
    /// turn: a picture that landed while the folders were read would otherwise be counted by its write and then lost
    /// to the total written over it, and one deleted meanwhile counted again. `limit` is a test's own.
    fn trim(&self, limit: Option<u64>) {
        let mut count = self.turn();
        let now = SystemTime::now();
        let age = |m: &fs::Metadata| m.modified().ok().and_then(|at| now.duration_since(at).ok()).unwrap_or_default();
        let mut pictures: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
        for (_, folder) in self.folders() {
            for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
                let path = entry.path();
                let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
                let Some(meta) = real_file(&path) else { continue };
                if temp_name(&name) {
                    if age(&meta) > TEMP_FOR {
                        let _ = fs::remove_file(&path);
                    }
                } else if picture_name(&name) {
                    pictures.push((meta.modified().unwrap_or(UNIX_EPOCH), meta.len(), path));
                }
            }
        }
        pictures.sort_by_key(|(used, ..)| *used);
        let mut total: u64 = pictures.iter().map(|(_, size, _)| size).sum();
        let limit = limit.unwrap_or(if total > KEPT_BYTES { TRIMMED_TO } else { KEPT_BYTES });
        for (used, size, path) in pictures {
            let stale = now.duration_since(used).is_ok_and(|unused| unused > UNUSED_FOR);
            if !stale && total <= limit {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                total = total.saturating_sub(size);
            }
        }
        *count = Some(total);
    }

    /// A test's: the file's confirmation moved into the past, as if it had been kept that long.
    #[cfg(test)]
    pub(crate) fn backdate(&self, vault: u64, address: &str, by: Duration) {
        let file = self.file_of(vault, address);
        let all = fs::read(&file).unwrap();
        let (mut header, bytes) = Self::split(&all).map(|(h, b)| (h, b.to_vec())).unwrap();
        header.fetched -= by.as_secs();
        let header_bytes = serde_json::to_vec(&header).unwrap();
        let out = [MAGIC.as_slice(), &(header_bytes.len() as u32).to_le_bytes(), &header_bytes, &bytes].concat();
        fs::write(file, out).unwrap();
    }

    #[cfg(test)]
    pub(crate) fn header_of(&self, vault: u64, address: &str) -> Option<Header> {
        Self::header_at(&self.file_of(vault, address))
    }

    /// A test's: every folder (with no bytes) and every file in them, by name.
    #[cfg(test)]
    pub(crate) fn files(&self) -> Vec<(String, Vec<u8>)> {
        let mut out = Vec::new();
        for folder in fs::read_dir(&self.root).into_iter().flatten().flatten() {
            out.push((folder.file_name().to_string_lossy().into_owned(), Vec::new()));
            for file in fs::read_dir(folder.path()).into_iter().flatten().flatten() {
                out.push((file.file_name().to_string_lossy().into_owned(), fs::read(file.path()).unwrap_or_default()));
            }
        }
        out
    }

    /// A test's: some picture of `vault`'s, kept whatever the history says. Its file.
    #[cfg(test)]
    pub(crate) fn keep_any(&self, vault: u64, address: &str) -> PathBuf {
        let open = Place::at(self.root.clone(), Rules { keeps: |_| true, epoch: || 0, commit: |_, _, commit| commit() });
        let header = Header { kind: "image/png".into(), fetched: seconds(SystemTime::now()), etag: None, modified: None, pins: None, cookies: None, length: 3, version: 1 };
        assert!(open.write(vault, address, 0, &header, b"PIC", &|| true));
        self.file_of(vault, address)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    /// A folder of the test's own: nothing another test does reaches it.
    fn place(name: &str) -> Place {
        let root = std::env::temp_dir().join(format!("fp-kept-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        Place::at(root, OPEN)
    }

    /// Rules with the history on and nothing purged: a picture is any bytes beginning with `PIC`.
    const OPEN: Rules = Rules { keeps: |_| true, epoch: || 0, commit: |_, _, commit| commit() };
    fn valid(bytes: &[u8]) -> Option<&'static str> {
        bytes.starts_with(b"PIC").then_some("image/png")
    }
    fn header(bytes: &[u8]) -> Header {
        Header {
            kind: "image/png".into(),
            fetched: seconds(SystemTime::now()),
            etag: Some("\"v1\"".into()),
            modified: None,
            pins: None,
            cookies: cookies_digest(7, Some("session=wombat")),
            length: bytes.len() as u64,
            version: 1,
        }
    }
    const YES: &dyn Fn() -> bool = &|| true;

    #[test]
    fn nothing_of_an_address_or_its_cookies_is_written_down() {
        let place = place("nothing");
        let address = "https://media.example.test/Items/zebra/Images/Primary?quartz=yes&api_key=SECRET";
        assert!(place.write(7, address, 0, &header(b"PIC!"), b"PIC!", YES));
        let found = place.read(7, address, valid).expect("kept");
        assert_eq!(found.bytes, b"PIC!");
        for (name, bytes) in place.files() {
            let text = format!("{name} {}", String::from_utf8_lossy(&bytes));
            // Words with letters past `f`: a digest is written in hexadecimal.
            for part in ["media", "example", "Items", "zebra", "Primary", "quartz", "api_key", "SECRET", "session", "wombat"] {
                assert!(!text.contains(part), "{part} is in {name}");
            }
        }
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn another_vault_finds_nothing_and_vault_0_keeps_nothing() {
        let place = place("vault");
        let address = "https://media.example.test/p.png";
        assert!(place.write(7, address, 0, &header(b"PIC"), b"PIC", YES));
        assert!(place.read(8, address, valid).is_none(), "a later installation of the same plugin");
        assert!(!place.write(0, address, 0, &header(b"PIC"), b"PIC", YES));
        assert!(place.read(0, address, valid).is_none());
        assert_eq!(place.folders().len(), 1);
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn two_writers_of_one_address_leave_one_whole_file() {
        let place = std::sync::Arc::new(place("writers"));
        let address = "https://media.example.test/p.png";
        let writers: Vec<_> = (0..8u8)
            .map(|n| {
                let place = place.clone();
                std::thread::spawn(move || {
                    let bytes = [b"PIC".as_slice(), &vec![n; 4096 + usize::from(n)]].concat();
                    place.write(7, address, 0, &header(&bytes), &bytes, YES)
                })
            })
            .collect();
        assert!(writers.into_iter().all(|w| w.join().unwrap()));
        let found = place.read(7, address, valid).expect("one of them, whole");
        let n = found.bytes[3];
        assert_eq!(found.bytes.len(), 3 + 4096 + usize::from(n));
        assert!(found.bytes[3..].iter().all(|b| *b == n), "one writer's bytes, not two");
        assert!(place.files().iter().all(|(name, _)| !name.ends_with(".tmp")));
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn a_write_does_not_land_once_its_installation_is_gone() {
        let place = place("removed");
        let address = "https://media.example.test/p.png";
        // The state names another installation by the time the file would be moved into place.
        assert!(!place.write(7, address, 0, &header(b"PIC"), b"PIC", &|| false));
        // Removed while it was being written: its folder is gone under it.
        let removal = || place.drop_vault(7).is_ok();
        assert!(!place.write(7, address, 0, &header(b"PIC"), b"PIC", &removal));
        assert!(place.read(7, address, valid).is_none());
        assert!(place.files().iter().all(|(name, _)| !name.ends_with(".tmp")));
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn a_file_cut_short_or_not_a_picture_is_no_picture_and_goes() {
        let place = place("damaged");
        let address = "https://media.example.test/p.png";
        assert!(place.write(7, address, 0, &header(b"PIC1234"), b"PIC1234", YES));
        let file = place.file_of(7, address);
        let all = fs::read(&file).unwrap();
        fs::write(&file, &all[..all.len() - 2]).unwrap();
        assert!(place.read(7, address, valid).is_none());
        assert!(!file.exists(), "cut short");
        assert!(place.write(7, address, 0, &header(b"NOT A PICTURE"), b"NOT A PICTURE", YES));
        assert!(place.read(7, address, valid).is_none());
        assert!(!file.exists(), "bytes that are not a picture");
        fs::write(&file, b"FPK1garbage").unwrap();
        assert!(place.read(7, address, valid).is_none());
        assert!(!file.exists(), "no header");
        let _ = fs::remove_dir_all(&place.root);
    }

    static CLEARED: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn with_the_history_off_nothing_is_written_or_read_and_a_clear_stops_a_write_under_way() {
        let place = place("history");
        let address = "https://media.example.test/p.png";
        assert!(place.write(7, address, 0, &header(b"PIC"), b"PIC", YES));
        let off = Place::at(place.root.clone(), Rules { keeps: |_| false, ..OPEN });
        assert!(off.read(7, address, valid).is_none(), "not read");
        assert!(place.file_of(7, address).exists(), "switching the history off deletes nothing");
        assert!(!off.write(7, "https://media.example.test/q.png", 0, &header(b"PIC"), b"PIC", YES), "not written");
        // A clear between the purge count a write took and its commit: the gate refuses it.
        let gate = Place::at(place.root.clone(), Rules { epoch: || CLEARED.load(Ordering::SeqCst), commit: |_, epoch, commit| CLEARED.load(Ordering::SeqCst) <= epoch && commit(), ..OPEN });
        let epoch = gate.epoch();
        CLEARED.fetch_add(1, Ordering::SeqCst);
        assert!(place.clear().is_ok());
        assert!(!gate.write(7, address, epoch, &header(b"PIC"), b"PIC", YES));
        assert!(place.files().is_empty(), "nothing landed, and no temporary file stayed");
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn the_clean_up_takes_nobody_s_folders_old_temporary_files_and_follows_no_link() {
        let place = place("sweep");
        let address = "https://media.example.test/p.png";
        for vault in [7, 9] {
            assert!(place.write(vault, address, 0, &header(b"PIC"), b"PIC", YES));
        }
        let folder = place.folder(7);
        let old = folder.join(format!("{}.{:016x}.tmp", "a".repeat(64), 1));
        let fresh = folder.join(format!("{}.{:016x}.tmp", "b".repeat(64), 2));
        for temp in [&old, &fresh] {
            fs::write(temp, b"half").unwrap();
        }
        fs::File::options().write(true).open(&old).unwrap().set_modified(SystemTime::now() - TEMP_FOR * 2).unwrap();
        // A link among the folders, to files that are not ours.
        let elsewhere = std::env::temp_dir().join(format!("fp-kept-elsewhere-{}", std::process::id()));
        fs::create_dir_all(&elsewhere).unwrap();
        fs::write(elsewhere.join(format!("{}.pic", "c".repeat(64))), b"not ours").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&elsewhere, place.root.join(format!("{:016x}", 11u64))).unwrap();
        place.sweep(|| Some(vec![7]));
        assert!(place.read(7, address, valid).is_some());
        assert!(!place.folder(9).exists(), "an installation the state does not have");
        assert!(!old.exists() && fresh.exists());
        assert!(elsewhere.join(format!("{}.pic", "c".repeat(64))).exists(), "a link is not followed");
        let _ = fs::remove_dir_all(&place.root);
        let _ = fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn the_least_lately_used_go_first_and_the_stale_go_anyway() {
        let place = place("trim");
        let at = |n: u8, ago: u64| {
            let address = format!("https://media.example.test/{n}.png");
            let bytes = [b"PIC".as_slice(), &[0u8; 97]].concat();
            assert!(place.write(7, &address, 0, &header(&bytes), &bytes, YES));
            let file = place.file_of(7, &address);
            fs::File::options().write(true).open(&file).unwrap().set_modified(SystemTime::now() - Duration::from_secs(ago)).unwrap();
            (file, fs::metadata(place.file_of(7, &address)).unwrap().len())
        };
        let (old, size) = at(1, 300);
        let (middle, _) = at(2, 200);
        let (new, _) = at(3, 100);
        place.trim(Some(size * 2));
        assert!(!old.exists() && middle.exists() && new.exists());
        assert_eq!(*place.turn(), Some(size * 2));
        let (stale, _) = at(4, UNUSED_FOR.as_secs() + 60);
        place.trim(None);
        assert!(!stale.exists() && middle.exists());
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn an_answer_about_one_picture_neither_deletes_nor_renews_another() {
        let place = place("versions");
        let address = "https://media.example.test/p.png";
        let version = |version: u64, bytes: &[u8]| Header { version, ..header(bytes) };
        assert!(place.write(7, address, 0, &version(1, b"PIC1"), b"PIC1", YES));
        // Another request kept a newer picture before this one's answer about the first came back.
        assert!(place.write(7, address, 0, &version(2, b"PIC2"), b"PIC2", YES));
        place.delete(7, address, 1);
        assert_eq!(place.read(7, address, valid).expect("the newer one stays").bytes, b"PIC2");
        assert!(!place.renew(7, address, 0, &version(1, b"PIC1"), b"PIC1", YES), "a confirmation of the first does not bring it back");
        assert_eq!(place.read(7, address, valid).unwrap().bytes, b"PIC2");
        // A confirmation of the one kept renews it, and a deletion of that one, however late, takes it renewed.
        let renewed = Header { fetched: header(b"PIC2").fetched + 60, ..version(2, b"PIC2") };
        assert!(place.renew(7, address, 0, &renewed, b"PIC2", YES));
        assert_eq!(place.header_of(7, address), Some(renewed));
        place.delete(7, address, 2);
        assert!(place.header_of(7, address).is_none());
        assert!(!place.renew(7, address, 0, &version(2, b"PIC2"), b"PIC2", YES), "nor one deleted meanwhile");
        assert!(place.files().iter().all(|(name, _)| !name.ends_with(".tmp")));
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn a_write_makes_nothing_after_a_clear_that_came_once_it_was_let_through() {
        static CLEARS: AtomicU64 = AtomicU64::new(0);
        static ROOT: OnceLock<PathBuf> = OnceLock::new();
        static SEEN: Mutex<Vec<Vec<String>>> = Mutex::new(Vec::new());
        fn names() -> Vec<String> {
            let folders = fs::read_dir(ROOT.get().unwrap()).into_iter().flatten().flatten();
            let files = folders.flat_map(|folder| fs::read_dir(folder.path()).into_iter().flatten().flatten());
            files.map(|file| file.file_name().to_string_lossy().into_owned()).collect()
        }
        // The purges' gate, with a clear each time it has let a writer through: what is on disk is noted then.
        let rules = Rules {
            epoch: || CLEARS.load(Ordering::SeqCst),
            commit: |_, epoch, commit| {
                let through = CLEARS.load(Ordering::SeqCst) <= epoch && commit();
                SEEN.lock().unwrap().push(names());
                CLEARS.fetch_add(1, Ordering::SeqCst);
                through
            },
            ..OPEN
        };
        let place = Place { rules, ..place("between") };
        ROOT.set(place.root.clone()).unwrap();
        let epoch = place.epoch();
        assert!(!place.write(7, "https://media.example.test/p.png", epoch, &header(b"PIC"), b"PIC", YES));
        let seen = SEEN.lock().unwrap().clone();
        assert_eq!(seen.len(), 2, "let through once, refused once");
        // The clear after the first pass would have taken what was on disk then; nothing may be made after it.
        assert!(seen[1].iter().all(|name| seen[0].contains(name)), "made after the clear: {:?}", seen[1]);
        assert!(place.files().is_empty(), "and nothing is left");
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn the_clean_up_reads_the_state_after_it_listed_the_folders() {
        let place = place("listed");
        let address = "https://media.example.test/p.png";
        assert!(place.write(9, address, 0, &header(b"PIC"), b"PIC", YES));
        place.sweep(|| {
            let state = Some(vec![7]);
            // A plugin installed right after the state was read, keeping its first picture.
            assert!(place.write(8, address, 0, &header(b"PIC"), b"PIC", YES));
            state
        });
        assert!(!place.folder(9).exists(), "an installation the state does not have");
        assert!(place.read(8, address, valid).is_some(), "one installed after the folders were listed");
        let _ = fs::remove_dir_all(&place.root);
    }

    #[test]
    fn what_is_counted_is_what_the_folder_holds_while_pictures_land_and_clean_ups_run() {
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;
        let place = Arc::new(place("counted"));
        place.trim(None);
        let writers: Vec<_> = (0..4u8)
            .map(|n| {
                let place = place.clone();
                std::thread::spawn(move || {
                    for k in 0..25 {
                        let bytes = [b"PIC".as_slice(), &vec![n; 100 + k]].concat();
                        assert!(place.write(7, &format!("https://media.example.test/{n}/{k}.png"), 0, &header(&bytes), &bytes, YES));
                    }
                })
            })
            .collect();
        let done = Arc::new(AtomicBool::new(false));
        let trimmer = {
            let (place, done) = (place.clone(), done.clone());
            std::thread::spawn(move || {
                while !done.load(Ordering::SeqCst) {
                    place.trim(None);
                    std::thread::sleep(Duration::from_millis(1));
                }
            })
        };
        // Looked at in the turn, between two changes.
        while !writers.iter().all(std::thread::JoinHandle::is_finished) {
            {
                let count = place.turn();
                assert_eq!(*count, Some(Place::size_of(&place.folder(7))));
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        done.store(true, Ordering::SeqCst);
        writers.into_iter().chain([trimmer]).for_each(|thread| thread.join().unwrap());
        assert_eq!(*place.turn(), Some(Place::size_of(&place.folder(7))));
        let _ = fs::remove_dir_all(&place.root);
    }

    #[cfg(unix)]
    #[test]
    fn a_removal_that_cannot_look_at_its_folder_is_not_taken_for_done() {
        use std::os::unix::fs::PermissionsExt;
        let place = place("unseen");
        assert!(place.write(7, "https://media.example.test/p.png", 0, &header(b"PIC"), b"PIC", YES));
        fs::set_permissions(&place.root, fs::Permissions::from_mode(0o600)).unwrap();
        // Run as the administrator, nothing is refused and there is nothing to show.
        let refused = fs::symlink_metadata(place.folder(7)).is_err();
        let dropped = place.drop_vault(7);
        fs::set_permissions(&place.root, fs::Permissions::from_mode(0o755)).unwrap();
        if refused {
            assert!(dropped.is_err(), "an error that is not a missing folder");
            assert!(place.folder(7).exists(), "left for the removal's next clean-up");
        }
        assert!(place.drop_vault(7).is_ok() && !place.folder(7).exists());
        assert!(place.drop_vault(7).is_ok(), "gone already");
        let _ = fs::remove_dir_all(&place.root);
        // Where no folder can be: a file in place of the root.
        fs::write(&place.root, b"not a folder").unwrap();
        assert!(place.drop_vault(7).is_ok());
        let _ = fs::remove_file(&place.root);
    }

    #[cfg(unix)]
    #[test]
    fn a_clear_that_cannot_remove_a_folder_says_so_and_keeps_what_is_left_counted() {
        use std::os::unix::fs::PermissionsExt;
        let place = place("stuck");
        let address = "https://media.example.test/p.png";
        for vault in [7, 9] {
            assert!(place.write(vault, address, 0, &header(b"PIC"), b"PIC", YES));
        }
        place.trim(None);
        // A folder whose files cannot be deleted.
        fs::set_permissions(place.folder(7), fs::Permissions::from_mode(0o500)).unwrap();
        let cleared = place.clear();
        let _ = fs::set_permissions(place.folder(7), fs::Permissions::from_mode(0o755));
        // Run as the administrator, nothing is refused and there is nothing to show.
        if place.folder(7).exists() {
            assert!(cleared.is_err(), "not all cleared, and said so");
            assert!(!place.folder(9).exists(), "the others go all the same");
            let left = Place::size_of(&place.folder(7));
            assert!(left > 0);
            assert_eq!(*place.turn(), Some(left), "what is left, counted");
        }
        let _ = fs::remove_dir_all(&place.root);
    }
}
