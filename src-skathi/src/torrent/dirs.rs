//! Where the data lives: the roots, the hash-named folders, the metadata cache.

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::TorrentService;

/// Which directories this feature may read, write and delete in.
///
/// `state` is ours unconditionally: the metadata cache, librqbit's session store and the record of the
/// roots. It stays in the app cache directory whatever the viewer picks, so a drive going missing costs
/// data and not the player's bookkeeping. `root` is where **new** torrents go. `roots` is everywhere data
/// may already be: the current root, every root used before it, and `state`. Lookups scan all of them, and
/// nothing is moved by a change of setting.
///
/// **What may be deleted is decided by `is_ours`**, in front of every destructive path: in a root the viewer
/// chose, anything but a `<Name> [<infohash>]` folder is theirs.
#[derive(Clone, Debug)]
pub struct Dirs {
    pub state: PathBuf,
    pub root: PathBuf,
    pub roots: Vec<PathBuf>,
    /// A recorded root that is not a directory now (an unplugged drive, a folder moved away) and is left
    /// out of `roots`: finding nothing is then no proof of nothing (`search_is_complete`).
    pub unreachable: bool,
}

/// The chosen root, recorded beside the state; a dot-name, so `list` skips it. Read from disk on every
/// use: a command can arrive before the page has said anything.
const ROOTS_FILE: &str = ".roots.json";

#[derive(Serialize, serde::Deserialize, Default)]
struct RootsRecord {
    /// Absent means the default: `state` itself.
    root: Option<String>,
    /// Roots used before, so their data stays findable.
    #[serde(default)]
    seen: Vec<String>,
}

impl Dirs {
    /// Everything in one directory, for the tests.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn single(dir: PathBuf) -> Self {
        Self {
            state: dir.clone(),
            root: dir.clone(),
            roots: vec![dir],
            unreachable: false,
        }
    }

    /// The cache directory rather than Downloads: watching a torrent is a side effect, not a download the
    /// viewer asked to keep. `torrents` in `commands::cache_dir`: `~/Library/Caches` on macOS (no backup),
    /// `%LOCALAPPDATA%` on Windows (no roaming), all of it under `FPUI_DATA_DIR` when that is set.
    fn state_dir() -> Result<PathBuf, String> {
        let dir = cache_root().join("torrents");
        std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {dir:?}: {e}"))?;
        Ok(dir)
    }

    pub(super) fn load() -> Result<Self, String> {
        let state = Self::state_dir()?;
        let record: RootsRecord = std::fs::read(state.join(ROOTS_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();

        let root = record
            .root
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| state.clone());

        let (roots, unreachable) = Self::present_roots(&root, &record.seen, &state);
        Ok(Self { state, root, roots, unreachable })
    }

    /// The roots to search, in order, and whether a recorded one was left out for not being a
    /// directory now. `state` last and always: it is the one root that cannot go missing.
    fn present_roots(root: &Path, seen: &[String], state: &Path) -> (Vec<PathBuf>, bool) {
        let mut roots = vec![root.to_path_buf()];
        roots.extend(seen.iter().map(PathBuf::from));
        roots.push(state.to_path_buf());
        let mut unique = std::collections::HashSet::new();
        roots.retain(|r| unique.insert(r.clone()));
        let before = roots.len();
        roots.retain(|r| r.is_dir());
        let unreachable = roots.len() != before;
        (roots, unreachable)
    }

    /// Record a new root, keeping the previous one in `seen`. Creating it is part of choosing it: one that
    /// cannot be written to fails now, not at the next torrent.
    pub(super) fn set_root(root: Option<&str>) -> Result<(), String> {
        let state = Self::state_dir()?;
        let path = state.join(ROOTS_FILE);
        let mut record: RootsRecord = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();

        if let Some(root) = root {
            let root = PathBuf::from(root);
            std::fs::create_dir_all(&root)
                .map_err(|e| format!("cannot use {}: {e}", root.display()))?;
            // The state directory is already a root: recorded as a chosen one, `is_ours` would treat the
            // whole of it as a viewer's folder.
            let root = (root != state).then(|| root.to_string_lossy().into_owned());
            if let Some(previous) = record.root.replace(root.clone().unwrap_or_default()) {
                if !previous.is_empty() && Some(&previous) != root.as_ref() {
                    record.seen.push(previous);
                }
            }
            if root.is_none() {
                record.root = None;
            }
        } else if let Some(previous) = record.root.take() {
            record.seen.push(previous);
        }

        record.seen.sort();
        record.seen.dedup();
        record.seen.retain(|s| Some(s) != record.root.as_ref());

        let bytes = serde_json::to_vec(&record).map_err(|e| format!("{e}"))?;
        std::fs::write(&path, bytes).map_err(|e| format!("{e}"))
    }

    /// Is this directory one the player created, and may therefore delete? **The whole safety of a
    /// viewer-chosen root rests here.** Inside `state` yes for anything; anywhere else the name must parse
    /// back to an info hash.
    pub(super) fn is_ours(&self, path: &std::path::Path) -> bool {
        let Some(parent) = path.parent() else {
            return false;
        };
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            return false;
        };
        if !self.roots.iter().any(|r| same_dir(r, parent)) {
            return false;
        }
        same_dir(&self.state, parent) || folder_hash(name).is_some()
    }
}

/// The folder the torrent state lives under: see `Dirs::state_dir`.
fn cache_root() -> PathBuf {
    crate::commands::cache_dir()
}

/// Two paths naming the same directory, canonicalized (macOS hands out symlinked homes routinely). A path
/// that cannot be canonicalized does not exist, and nothing may be deleted under it.
pub(super) fn same_dir(a: &std::path::Path, b: &std::path::Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

impl TorrentService {
    pub(super) fn download_dir() -> Result<Dirs, String> {
        Dirs::load()
    }
}

/// The torrent's own name, out of the metadata cached beside its data; `None` for a file that will not
/// parse. Cheap enough for every row of the storage list: 0.16 ms on a 227 KB file.
pub(super) fn cached_name(dir: &std::path::Path, info_hash: &str) -> Option<String> {
    let bytes = std::fs::read(meta_path(dir, info_hash)).ok()?;
    let meta = librqbit::torrent_from_bytes(&bytes).ok()?;
    let name = meta.info.data.name?;
    let name = String::from_utf8_lossy(name.as_ref()).trim().to_string();
    (!name.is_empty()).then_some(name)
}

/// Put a `.torrent` fetched from somewhere else where `add` looks first; returns its hash and name. For
/// the RSS path (`feed.rs`): a `.torrent` URL is the one source `add` cannot name a folder for, so the
/// torrent is then opened as a magnet built from the hash, which finds this file.
pub(crate) fn cache_metadata(bytes: &[u8]) -> Result<(String, Option<String>), String> {
    let meta = librqbit::torrent_from_bytes(bytes).map_err(|_| "not_torrent".to_string())?;
    let hash = meta.info_hash.as_string();
    let name = meta
        .info
        .data
        .name
        .as_ref()
        .map(|n| String::from_utf8_lossy(n.as_ref()).trim().to_string())
        .filter(|n| !n.is_empty());
    let dirs = TorrentService::download_dir()?;
    let path = meta_path(&dirs.state, &hash);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{e}"))?;
    }
    std::fs::write(&path, bytes).map_err(|e| format!("{e}"))?;
    Ok((hash, name))
}

/// Where the cached torrent metadata for an info hash lives: beside the data folders, under a dot-name so
/// `torrent_list` skips it.
pub(super) fn meta_path(dir: &std::path::Path, info_hash: &str) -> PathBuf {
    dir.join(".meta").join(format!("{info_hash}.torrent"))
}

/// Exactly 40 hex characters, which no torrent name is by accident.
pub(super) fn is_info_hash(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The torrent name, made safe to be one path component on both platforms; the rules are Windows'.
/// **Reserved device names** (`CON`, `NUL`, `COM1`…) cannot be a folder, with or without an extension. **A
/// trailing dot or space is silently dropped** by the Win32 layer, so paths built from the name would miss
/// the folder. **The length is capped** because the path limit is still 260 by default, and the hash and the
/// names inside come on top; cut by characters, never by bytes.
fn sanitize_name(name: &str) -> String {
    const MAX_CHARS: usize = 80;
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];

    let mut out = String::with_capacity(name.len().min(MAX_CHARS * 4));
    for c in name.chars().take(MAX_CHARS) {
        // The Windows set, the separators and the control range.
        let safe = match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => ' ',
            // Ours: the hash is written in brackets, and a name's own would make it unparseable.
            '[' | ']' => ' ',
            c if (c as u32) < 0x20 => ' ',
            c => c,
        };
        out.push(safe);
    }

    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut trimmed = collapsed.trim_end_matches('.').trim().to_string();
    // The stem is what makes a name reserved (`com1.2026` is the serial port), so the escape goes at its
    // end, not at the end of the name.
    let stem_len = trimmed.find('.').unwrap_or(trimmed.len());
    if RESERVED
        .iter()
        .any(|r| trimmed[..stem_len].eq_ignore_ascii_case(r))
    {
        trimmed.insert(stem_len, '_');
    }
    trimmed
}

/// `<Name> [<infohash>]`, or the bare hash when there is no name to use. The folder names itself, because
/// `ManagedTorrentOptions.output_folder` is `pub(crate)` and cannot be read back out of librqbit; an index
/// file would be a second source of truth, and a wrong one aims a delete at the wrong path.
pub(super) fn folder_name(hash: &str, name: Option<&str>) -> String {
    let hash = hash.to_ascii_lowercase();
    match name.map(sanitize_name).filter(|n| !n.is_empty()) {
        Some(name) => format!("{name} [{hash}]"),
        None => hash,
    }
}

/// The info hash a folder belongs to, bare or in `<Name> [<hash>]`; `None` for anything else, which can be
/// measured and deleted but not resumed.
pub(super) fn folder_hash(folder: &str) -> Option<String> {
    if is_info_hash(folder) {
        return Some(folder.to_ascii_lowercase());
    }
    let inner = folder.strip_suffix(']')?.rsplit_once(" [")?.1;
    is_info_hash(inner).then(|| inner.to_ascii_lowercase())
}

/// The readable half of a folder name, when it has one.
pub(super) fn folder_label(folder: &str) -> Option<String> {
    let (label, hash) = folder.strip_suffix(']')?.rsplit_once(" [")?;
    (is_info_hash(hash) && !label.is_empty()).then(|| label.to_string())
}

/// Where this torrent's data is, or is about to go. **A folder that already exists always wins**, whatever
/// it is called and in any root the player has used; new data goes to the current root.
pub(super) fn folder_for(dirs: &Dirs, hash: &str, name: Option<&str>) -> PathBuf {
    find_folder(&dirs.roots, hash).unwrap_or_else(|| dirs.root.join(folder_name(hash, name)))
}

/// Whether a search of the download roots for a torrent's folder is complete: every root recorded
/// is there (`Dirs::unreachable`) and can be read now. Only then does finding nothing mean there is
/// nothing; an unplugged or sleeping drive may hold an older folder of the same torrent.
pub(super) fn search_is_complete(dirs: &Dirs) -> bool {
    !dirs.unreachable && dirs.roots.iter().all(|dir| std::fs::read_dir(dir).is_ok())
}

/// Whether `path` is known not to exist: asked, and answered "not found". Any other error (no
/// permission, a drive coming back) is a doubt, where `Path::exists` would say "absent".
pub(super) fn surely_absent(path: &Path) -> bool {
    matches!(std::fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}

/// The existing folder for an info hash, found by reading the directory: a cache holds a handful.
pub(super) fn find_folder(roots: &[PathBuf], hash: &str) -> Option<PathBuf> {
    let hash = hash.to_ascii_lowercase();
    roots.iter().find_map(|dir| {
        std::fs::read_dir(dir).ok()?.flatten().find_map(|e| {
            let name = e.file_name().to_str()?.to_owned();
            (folder_hash(&name)? == hash && e.path().is_dir()).then(|| e.path())
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A root that is recorded but gone, or that cannot be read, makes a missing folder a doubt.
    #[test]
    fn an_incomplete_search_is_a_doubt() {
        let base = std::env::temp_dir().join(format!("fp-roots-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let mut dirs = Dirs::single(base.clone());
        assert!(search_is_complete(&dirs));
        dirs.unreachable = true;
        assert!(!search_is_complete(&dirs));
        dirs.unreachable = false;
        dirs.roots.push(base.join("unplugged"));
        assert!(!search_is_complete(&dirs));
        assert!(surely_absent(&base.join("nothing-here")));
        assert!(!surely_absent(&base));
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// A recorded root that is not a directory any more is dropped from the search and said to be.
    #[test]
    fn a_root_gone_from_disk_is_dropped_and_said() {
        let base = std::env::temp_dir().join(format!("fp-load-{}", std::process::id()));
        let (root, state) = (base.join("chosen"), base.join("state"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&state).unwrap();
        let gone = base.join("unplugged").to_string_lossy().into_owned();

        let (roots, unreachable) = Dirs::present_roots(&root, std::slice::from_ref(&gone), &state);
        assert_eq!(roots, vec![root.clone(), state.clone()]);
        assert!(unreachable);

        let (roots, unreachable) = Dirs::present_roots(&root, &[], &state);
        assert_eq!(roots, vec![root, state]);
        assert!(!unreachable);
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// An error other than "not found" (here no permission to look) is not absence.
    #[cfg(unix)]
    #[test]
    fn a_path_that_cannot_be_looked_at_is_not_absent() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("fp-locked-{}", std::process::id()));
        let locked = base.join("locked");
        std::fs::create_dir_all(locked.join("folder")).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let denied = std::fs::symlink_metadata(locked.join("folder")).is_err();
        let absent = surely_absent(&locked.join("folder"));
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::remove_dir_all(&base).unwrap();
        // Root may look through a locked directory; then there is no error to test.
        if denied {
            assert!(!absent);
        }
    }

    /// Which directory names count as ours: `forget` validates against this too, so it must not accept
    /// anything a torrent could be named.
    #[test]
    fn info_hash_folders() {
        assert!(is_info_hash("08ada5a7a6183aae1e09d831df6748d566095a10"));
        assert!(is_info_hash("0AEA879D465BF5169AE9AC370C33B69834713D92"));
        // 39 and 41 characters, and a non-hex letter in the right place.
        assert!(!is_info_hash("08ada5a7a6183aae1e09d831df6748d566095a1"));
        assert!(!is_info_hash("08ada5a7a6183aae1e09d831df6748d566095a100"));
        assert!(!is_info_hash("08ada5a7a6183aae1e09d831df6748d566095g10"));
        // Real torrent names, which must never be mistaken for ours.
        assert!(!is_info_hash("Dutton.Ranch.S01.2026.WEB-DLRip-AVC.x264.se"));
        assert!(!is_info_hash(""));
        assert!(!is_info_hash(".."));
    }

    /// A folder names its torrent **and** identifies it: a name that does not round-trip is a torrent whose
    /// data cannot be found.
    #[test]
    fn folders_name_their_torrent_and_still_identify_it() {
        const HASH: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";

        // Both layouts answer.
        assert_eq!(folder_hash(HASH).as_deref(), Some(HASH));
        assert_eq!(
            folder_hash("Dutton.Ranch.S01 [08ADA5A7A6183AAE1E09D831DF6748D566095A10]").as_deref(),
            Some(HASH),
            "the hash is the identity and its case is not part of it"
        );

        // Anything that is not ours must not be read as ours: `forget` deletes by this answer.
        assert_eq!(folder_hash("Dutton.Ranch.S01.2026.WEB-DLRip"), None);
        assert_eq!(folder_hash(""), None);
        assert_eq!(folder_hash(".."), None);
        // Brackets a *name* could carry, with nothing that parses inside them.
        assert_eq!(folder_hash("Some Show [1080p]"), None);
        assert_eq!(folder_hash("[08ada5a7a6183aae1e09d831df6748d566095a10]"), None);

        for name in [
            "Dutton.Ranch.S01.2026.WEB-DLRip-AVC.x264",
            // Every character Windows forbids, the separators and our own brackets.
            "A<B>C:D\"E/F\\G|H?I*J [K]",
            // A trailing dot is dropped by Win32 after the folder is created.
            "Show Name...",
            // A reserved device name is not a legal folder in any directory.
            "NUL",
            "com1.2026",
            // Long, and not ASCII: a byte-wise cut here is invalid UTF-8.
            &"Сезон первый в очень длинном названии ".repeat(4),
        ] {
            let folder = folder_name(HASH, Some(name));
            assert_eq!(
                folder_hash(&folder).as_deref(),
                Some(HASH),
                "{name:?} produced {folder:?}, which does not identify its torrent"
            );
            let stem = folder.strip_suffix(&format!(" [{HASH}]")).unwrap();
            assert!(
                !stem.contains(['<', '>', ':', '"', '/', '\\', '|', '?', '*', '[', ']']),
                "{folder:?} carries a character that cannot be in a path"
            );
            assert!(!stem.ends_with(['.', ' ']), "{folder:?} ends in a dropped character");
            assert!(stem.chars().count() <= 81, "{folder:?} is not capped");
            for reserved in ["CON", "PRN", "AUX", "NUL", "COM1"] {
                assert!(
                    !stem.split('.').next().unwrap().eq_ignore_ascii_case(reserved),
                    "{folder:?} is a reserved device name"
                );
            }
        }

        // Nothing to name it with: the bare hash.
        assert_eq!(folder_name(HASH, None), HASH);
        assert_eq!(folder_name(HASH, Some("   ")), HASH);
    }
}
