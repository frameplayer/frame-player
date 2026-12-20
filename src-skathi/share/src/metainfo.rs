//! The torrent a share lives in, made from one file and read back on the other side.
//!
//! Written here rather than by librqbit's `create_torrent`, which reads the file on one thread, has
//! no progress and cannot set the private flag. The `private` flag keeps the engine from telling
//! peers about each other and from asking the DHT; `source` holds random bytes, so the info hash is
//! this share's own and never that of a public release of the same file.

use std::{
    fs::{File, Metadata},
    path::Path,
    sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    sync::Mutex,
    time::SystemTime,
};

use anyhow::{bail, Context, Result};

use crate::keys::random;

/// A guest reads no more than this from another member before it knows what it is.
pub const MAX_BYTES: usize = 4 << 20;

/// 64 MiB, which is enough for a film of 9 TB. Every hashing thread holds a piece in memory.
const MAX_PIECE: u64 = 64 << 20;

/// Small pieces start sooner and seek sooner (nothing is played before its piece is whole), large
/// ones keep the list of hashes short.
pub fn piece_length(size: u64) -> Result<u32> {
    let mut piece = (size / 4096).next_power_of_two().clamp(256 << 10, 4 << 20);
    // The list has to fit into what a guest reads, with room to spare.
    while size.div_ceil(piece) * 20 > MAX_BYTES as u64 * 3 / 4 {
        piece *= 2;
        if piece > MAX_PIECE {
            bail!("the file is too large to share");
        }
    }
    Ok(piece as u32)
}

/// The file as it was when it was hashed. Pieces are given out under those hashes, so a file that is
/// not this one any more is not given out at all.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stamp {
    pub size: u64,
    modified: SystemTime,
}

impl Stamp {
    pub fn of(file: &Metadata) -> std::io::Result<Self> {
        Ok(Self { size: file.len(), modified: file.modified()? })
    }
}

#[derive(Debug)]
pub struct Made {
    pub metainfo: Vec<u8>,
    pub stamp: Stamp,
}

/// Hash the file into a metainfo. `done` counts the bytes, `stop` gives up between two pieces.
pub fn make(path: &Path, threads: usize, done: &AtomicU64, stop: &AtomicBool) -> Result<Made> {
    let name = path.file_name().and_then(|n| n.to_str()).context("the file's name is not text")?;
    let stamp = Stamp::of(&path.metadata()?)?;
    let size = stamp.size;
    if size == 0 {
        bail!("the file is empty");
    }
    let piece = piece_length(size)?;
    let count = size.div_ceil(piece as u64) as usize;
    let (next, hashes) = (AtomicUsize::new(0), Mutex::new(vec![0u8; count * 20]));
    std::thread::scope(|s| {
        let workers: Vec<_> = (0..threads.clamp(1, 8))
            .map(|_| {
                s.spawn(|| -> Result<()> {
                    let file = File::open(path)?;
                    let mut buf = vec![0; piece as usize];
                    loop {
                        // In order, so a disk with a moving head still reads nearly straight through.
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= count {
                            return Ok(());
                        }
                        if stop.load(Ordering::Relaxed) {
                            bail!("stopped");
                        }
                        let at = i as u64 * piece as u64;
                        let part = &mut buf[..(size - at).min(piece as u64) as usize];
                        read_at(&file, at, part)?;
                        let hash = ring::digest::digest(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, part);
                        hashes.lock().unwrap()[i * 20..][..20].copy_from_slice(hash.as_ref());
                        done.fetch_add(part.len() as u64, Ordering::Relaxed);
                    }
                })
            })
            .collect();
        workers.into_iter().try_for_each(|w| w.join().expect("the hashing thread does not panic"))
    })?;

    if Stamp::of(&path.metadata()?)? != stamp {
        bail!("the file changed while it was being read");
    }

    let pieces = hashes.into_inner().unwrap();
    // A bencoded dictionary's keys go in order.
    let mut b = b"d4:infod".to_vec();
    b.extend(format!("6:lengthi{size}e4:name{}:{name}12:piece lengthi{piece}e6:pieces{}:", name.len(), pieces.len()).bytes());
    b.extend(&pieces);
    let salt: [u8; 20] = random();
    b.extend(b"7:privatei1e6:source20:");
    b.extend(salt);
    b.extend(b"ee");
    Ok(Made { metainfo: b, stamp })
}

#[derive(Debug)]
pub struct Shared {
    pub info_hash: String,
    pub name: String,
    pub size: u64,
    pub pieces: usize,
}

/// What another member's metainfo says, or why it is not taken.
///
/// It comes from somebody else and names a file this player will write, so it has to be exactly what
/// `make` writes: one file, private, with a name that is a name and not a way out of the folder.
pub fn read(bytes: &[u8]) -> Result<Shared> {
    let meta = librqbit::torrent_from_bytes(bytes).map_err(|e| anyhow::anyhow!("{e:#}"))?;
    let info = &meta.info.data;
    let size = info.length.context("more than one file")?;
    if !info.private || info.files.is_some() || meta.iter_announce().next().is_some() {
        bail!("not a share");
    }
    let name = info.name.as_ref().and_then(|n| std::str::from_utf8(n.as_ref()).ok()).context("the name is not text")?;
    if !plain_name(name) {
        bail!("the name is not a file's name");
    }
    Ok(Shared {
        info_hash: meta.info_hash.as_string(),
        name: name.into(),
        size,
        pieces: size.div_ceil(info.piece_length.max(1) as u64) as usize,
    })
}

fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('.')
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !name.contains(char::is_control)
}

#[cfg(unix)]
pub fn read_at(file: &File, at: u64, buf: &mut [u8]) -> std::io::Result<()> {
    std::os::unix::fs::FileExt::read_exact_at(file, buf, at)
}

#[cfg(windows)]
pub fn read_at(file: &File, mut at: u64, mut buf: &mut [u8]) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        let n = file.seek_read(buf, at)?;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        buf = &mut buf[n..];
        at += n as u64;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn film(bytes: usize) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Фильм (2024).mkv");
        std::fs::write(&path, (0..bytes).map(|i| (i * 7 % 251) as u8).collect::<Vec<_>>()).unwrap();
        (dir, path)
    }

    #[test]
    fn a_share_is_private_and_never_the_same_twice() {
        let (_dir, path) = film(700_000);
        let done = AtomicU64::new(0);
        let a = make(&path, 3, &done, &AtomicBool::new(false)).unwrap().metainfo;
        assert_eq!(done.load(Ordering::Relaxed), 700_000);
        let read_a = read(&a).unwrap();
        assert_eq!((read_a.name.as_str(), read_a.size, read_a.pieces), ("Фильм (2024).mkv", 700_000, 3));
        let b = make(&path, 1, &done, &AtomicBool::new(false)).unwrap().metainfo;
        assert_ne!(read_a.info_hash, read(&b).unwrap().info_hash);
        // The same file in the same order, whatever the number of threads.
        let hashes = |m: &[u8]| m.windows(8).position(|w| w == b"6:pieces").map(|i| m[i..i + 71].to_vec()).unwrap();
        assert_eq!(hashes(&a), hashes(&b));
    }

    #[test]
    fn a_stopped_hashing_is_an_error() {
        let (_dir, path) = film(700_000);
        assert!(make(&path, 2, &AtomicU64::new(0), &AtomicBool::new(true)).is_err());
    }

    #[test]
    fn a_name_that_leaves_the_folder_is_refused() {
        for bad in ["../film.mkv", "a/b", "C:film", "a\\b", "", ".bashrc", "film.", "a\nb"] {
            assert!(!plain_name(bad), "{bad:?}");
            let m = format!("d4:infod6:lengthi3e4:name{}:{bad}12:piece lengthi262144e6:pieces20:aaaaaaaaaaaaaaaaaaaa7:privatei1eee", bad.len());
            assert!(read(m.as_bytes()).is_err(), "{bad:?}");
        }
        assert!(plain_name("Film. Part 2 [1080p].mkv"));
    }

    #[test]
    fn an_ordinary_torrent_is_not_a_share() {
        let m = |rest: &str| format!("d4:infod6:lengthi3e4:name1:a12:piece lengthi262144e6:pieces20:aaaaaaaaaaaaaaaaaaaa{rest}ee");
        assert!(read(m("7:privatei1e").as_bytes()).is_ok());
        assert!(read(m("").as_bytes()).is_err());
        assert!(read(format!("d8:announce19:http://tracker.test{}", &m("7:privatei1e")[1..]).as_bytes()).is_err());
    }

    #[test]
    fn pieces_grow_with_the_film() {
        for (size, piece) in [(1, 256 << 10), (8 << 30, 2 << 20), (100 << 30, 4 << 20), (1 << 40, 8 << 20)] {
            assert_eq!(piece_length(size).unwrap(), piece);
        }
        for size in [1 << 49, u64::MAX] {
            assert!(piece_length(size).is_err());
        }
    }
}
