//! The pictures of plugins kept on disk between runs of the player: the second place [`super::gate`] looks,
//! after its memory and before the server. A poster drawn yesterday is drawn at once today.
//!
//! What is kept is what the memory keeps, the way to it included: every address it was asked of, the
//! certificates it was held to, and a digest of the cookies that went there (never the cookies: a session
//! does not go to disk). It is given out under the same rule as the memory's (`gate::picture`): only while
//! that way is still the one the picture would be fetched by now.
//!
//! A picture's address names its version (a server's image tag), so a changed poster is another file and the
//! old one is no longer asked for. Nothing here knows when a film is gone from its server: a picture nobody
//! asked for in [`UNUSED_FOR`] goes, and the least lately used go first when all of them pass [`KEPT_BYTES`].
//! A removed plugin's go with it ([`drop_of`]). They live in the player's caches folder, which the system
//! treats as disposable.

use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// All plugins' pictures together, at the most.
const KEPT_BYTES: u64 = 512 * 1024 * 1024;
/// A picture not asked for in this long is gone.
const UNUSED_FOR: Duration = Duration::from_secs(90 * 24 * 60 * 60);
/// The folder is looked over for the two above at most this often, and at the first picture of a run.
const TRIM_EVERY: Duration = Duration::from_secs(10 * 60);
/// A file of a picture is its header's length (4 bytes, little-endian), the header, the picture.
const HEADER_MAX: usize = 256 * 1024;

/// One address of the way to a picture: where it was asked, a digest of the cookies that went there, the
/// certificates it was held to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Step {
    pub url: String,
    pub cookies: Option<String>,
    pub pins: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize)]
struct Header {
    address: String,
    kind: String,
    way: Vec<Step>,
}

/// A picture as it was kept.
pub struct Stored {
    pub kind: String,
    pub bytes: Vec<u8>,
    pub way: Vec<Step>,
}

fn root() -> PathBuf {
    crate::commands::cache_dir().join("plugin-pictures")
}

fn hex(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// The cookies of one address, as they are compared: a digest, so that a session is never written down.
pub fn cookies_digest(cookies: Option<&str>) -> Option<String> {
    cookies.map(|c| hex(c.as_bytes()))
}

/// A plugin's folder: its id is the author's word, so it is named by a digest of it.
fn folder_of(id: &str) -> PathBuf {
    root().join(&hex(id.as_bytes())[..32])
}

fn file_of(id: &str, address: &str) -> PathBuf {
    folder_of(id).join(hex(address.as_bytes()))
}

/// The picture kept for this address, if there is one; it counts as used now.
pub fn get(id: &str, address: &str) -> Option<Stored> {
    let file = file_of(id, address);
    let all = fs::read(&file).ok()?;
    let (header, bytes) = split(&all)?;
    // Two addresses of one digest are not one picture.
    if header.address != address {
        return None;
    }
    if let Ok(opened) = fs::File::options().write(true).open(&file) {
        let _ = opened.set_modified(SystemTime::now());
    }
    Some(Stored { kind: header.kind, bytes: bytes.to_vec(), way: header.way })
}

fn split(all: &[u8]) -> Option<(Header, &[u8])> {
    let length = u32::from_le_bytes(all.get(..4)?.try_into().ok()?) as usize;
    if length > HEADER_MAX {
        return None;
    }
    let header = serde_json::from_slice(all.get(4..4 + length)?).ok()?;
    Some((header, all.get(4 + length..)?))
}

/// Keeps a picture: written beside its place and moved there, so that a file is whole or absent.
pub fn put(id: &str, address: &str, kind: &str, bytes: &[u8], way: Vec<Step>) {
    let header = Header { address: address.to_string(), kind: kind.to_string(), way };
    let Ok(header) = serde_json::to_vec(&header) else { return };
    if header.len() > HEADER_MAX {
        return;
    }
    let file = file_of(id, address);
    let Some(folder) = file.parent() else { return };
    if fs::create_dir_all(folder).is_err() {
        return;
    }
    let partial = file.with_extension("partial");
    let written = fs::File::create(&partial).and_then(|mut out| {
        out.write_all(&(header.len() as u32).to_le_bytes())?;
        out.write_all(&header)?;
        out.write_all(bytes)
    });
    if written.is_err() || fs::rename(&partial, &file).is_err() {
        let _ = fs::remove_file(&partial);
        return;
    }
    trim_now_and_then();
}

/// A removed plugin's pictures go with it.
pub fn drop_of(id: &str) {
    let _ = fs::remove_dir_all(folder_of(id));
}

fn trim_now_and_then() {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let last = LAST.load(Ordering::Relaxed);
    if last != 0 && now.saturating_sub(last) < TRIM_EVERY.as_secs() {
        return;
    }
    if LAST.compare_exchange(last, now.max(1), Ordering::Relaxed, Ordering::Relaxed).is_ok() {
        trim(&root(), KEPT_BYTES, UNUSED_FOR);
    }
}

/// What is past its time goes, then the least lately used until all of it is within `limit`.
fn trim(root: &Path, limit: u64, unused_for: Duration) {
    let mut files: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
    for folder in fs::read_dir(root).into_iter().flatten().flatten() {
        for entry in fs::read_dir(folder.path()).into_iter().flatten().flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_file() {
                files.push((meta.modified().unwrap_or(UNIX_EPOCH), meta.len(), entry.path()));
            }
        }
    }
    let now = SystemTime::now();
    files.sort_by_key(|(used, ..)| *used);
    let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
    for (used, size, path) in files {
        let stale = now.duration_since(used).is_ok_and(|age| age > unused_for);
        if !stale && total <= limit {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn way() -> Vec<Step> {
        vec![Step { url: "https://media.example/p.jpg".into(), cookies: cookies_digest(Some("a=1")), pins: None }]
    }

    #[test]
    fn a_picture_comes_back_as_it_was_kept_and_only_for_its_address() {
        let (id, address) = ("kept.test.one", "https://media.example/p.jpg?tag=1");
        put(id, address, "image/jpeg", b"\xff\xd8\xffpicture", way());
        let found = get(id, address).expect("kept");
        assert_eq!((found.kind.as_str(), found.bytes.as_slice(), found.way), ("image/jpeg", &b"\xff\xd8\xffpicture"[..], way()));
        assert!(get(id, "https://media.example/p.jpg?tag=2").is_none());
        assert!(get("kept.test.other", address).is_none());
        drop_of(id);
        assert!(get(id, address).is_none());
    }

    #[test]
    fn cookies_are_never_written_down() {
        let (id, address) = ("kept.test.cookies", "https://media.example/c.jpg");
        put(id, address, "image/png", b"\x89PNG", way());
        let all = fs::read(file_of(id, address)).unwrap();
        assert!(!all.windows(3).any(|w| w == b"a=1"));
        drop_of(id);
    }

    #[test]
    fn the_least_lately_used_go_first_and_the_stale_go_anyway() {
        let root = std::env::temp_dir().join(format!("fp-kept-trim-{}", std::process::id()));
        let folder = root.join("plugin");
        fs::create_dir_all(&folder).unwrap();
        let at = |name: &str, ago: u64| {
            let path = folder.join(name);
            fs::write(&path, vec![0u8; 100]).unwrap();
            fs::File::options().write(true).open(&path).unwrap().set_modified(SystemTime::now() - Duration::from_secs(ago)).unwrap();
            path
        };
        let (old, middle, new) = (at("old", 300), at("middle", 200), at("new", 100));
        trim(&root, 250, Duration::from_secs(1000));
        assert!(!old.exists() && middle.exists() && new.exists());
        trim(&root, 1000, Duration::from_secs(150));
        assert!(!middle.exists() && new.exists());
        let _ = fs::remove_dir_all(&root);
    }
}
