//! Developer mode's registrations: what `fp-plugin dev` writes so that the player runs a plugin from its
//! author's folder and loads each new build of it without being pointed at the folder by hand.
//!
//! The kit writes `<id>.json` (`{"id", "path", "build"}`) into one folder per user, the same whatever data
//! folder this player runs with (a portable copy, `FPUI_DATA_DIR`), since the kit cannot know which player
//! will read it: [`dir`]. The page reads the list only while the viewer switched developer mode on, asks
//! once about a folder it does not run yet, and loads it again at every new `build`
//! (`lib/plugins/dev-mode.svelte.ts`). Nothing here runs or approves anything: an entry is only an offer.
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{disk, manifest::valid_id};

/// At most this many entries are read; a folder of more is somebody else's doing.
const MAX_ENTRIES: usize = 32;
/// The largest entry read: an id, a path and a number.
const MAX_ENTRY: u64 = 8 * 1024;

/// The folder the kit writes into. `FPUI_PLUGIN_DEV_DIR` overrides it for both (tests, a second setup).
pub fn dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("FPUI_PLUGIN_DEV_DIR") {
        return PathBuf::from(dir);
    }
    #[cfg(target_os = "macos")]
    let base = PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/Application Support");
    #[cfg(windows)]
    let base = PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default());
    #[cfg(not(any(target_os = "macos", windows)))]
    let base = std::env::temp_dir();
    base.join(crate::commands::APP_ID).join("plugins-dev")
}

#[derive(Deserialize)]
struct Entry {
    id: String,
    path: String,
    build: String,
}

/// What this player's record says of a registration's plugin and folder.
#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Known {
    /// It runs that plugin from this very folder, switched on: a new build is loaded without a question.
    On,
    /// From this very folder, switched off by the viewer: a build does not switch it on.
    Off,
    /// No record, or one of another folder or an installed package: only a question may run it.
    No,
}

/// One registration as the page reads it.
#[derive(Serialize, Debug, PartialEq)]
pub struct Link {
    pub id: String,
    /// The folder, as the system names it (followed links, no `..`).
    pub path: String,
    /// Changes with every build the kit writes.
    pub build: String,
    pub known: Known,
}

/// Every readable entry of `dir`, by id. One that cannot be read, names another id than its file, or
/// whose folder is not there is left out: the kit writes it again at its next build.
pub fn read(dir: &Path, known: impl Fn(&str, &Path) -> Known) -> Vec<Link> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut links: Vec<Link> = entries
        .flatten()
        .filter(|e| e.file_name().to_str().is_some_and(|n| n.ends_with(".json") && !n.starts_with('.')))
        .take(MAX_ENTRIES)
        .filter_map(|e| {
            // A file and nothing else: a link could lead anywhere, and a pipe would hold the read for good.
            if !e.file_type().ok()?.is_file() {
                return None;
            }
            let file = e.path();
            let mut bytes = Vec::new();
            std::fs::File::open(&file).ok()?.take(MAX_ENTRY + 1).read_to_end(&mut bytes).ok()?;
            if bytes.len() as u64 > MAX_ENTRY {
                return None;
            }
            let entry: Entry = serde_json::from_slice(&bytes).ok()?;
            let named = file.file_stem()?.to_str()?;
            if named != entry.id || !valid_id(&entry.id) || entry.build.is_empty() || entry.build.len() > 64 {
                return None;
            }
            let path = disk::canonical(Path::new(&entry.path)).ok().filter(|p| p.is_dir())?;
            let known = known(&entry.id, &path);
            Some(Link { id: entry.id, path: path.to_string_lossy().into_owned(), build: entry.build, known })
        })
        .collect();
    links.sort_by(|a, b| a.id.cmp(&b.id));
    links
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(dir: &Path, file: &str, text: &str) {
        std::fs::write(dir.join(file), text).unwrap();
    }

    #[test]
    fn an_entry_is_read_only_as_the_kit_writes_it() {
        let root = std::env::temp_dir().join(format!("fp-dev-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let work = root.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let links = root.join("links");
        std::fs::create_dir_all(&links).unwrap();
        let path = serde_json::to_string(&work.to_string_lossy()).unwrap();
        entry(&links, "org.example.shelf.json", &format!(r#"{{"id":"org.example.shelf","path":{path},"build":"1"}}"#));
        // Another id than its file's, a folder that is not there, no build, a bad id, not JSON.
        entry(&links, "org.example.other.json", &format!(r#"{{"id":"org.example.shelf","path":{path},"build":"1"}}"#));
        entry(&links, "org.example.gone.json", r#"{"id":"org.example.gone","path":"/nowhere/at/all","build":"1"}"#);
        entry(&links, "org.example.nobuild.json", &format!(r#"{{"id":"org.example.nobuild","path":{path},"build":""}}"#));
        entry(&links, "Bad Id.json", &format!(r#"{{"id":"Bad Id","path":{path},"build":"1"}}"#));
        entry(&links, "org.example.broken.json", "{");

        // Too long, and (on a Mac) a link to an entry that would read well.
        entry(&links, "org.example.long.json", &format!(r#"{{"id":"org.example.long","path":{path},"build":"1","pad":"{}"}}"#, "x".repeat(9000)));
        #[cfg(unix)]
        std::os::unix::fs::symlink(links.join("org.example.shelf.json"), links.join("org.example.linked.json")).unwrap();

        let canonical = disk::canonical(&work).unwrap();
        let found = read(&links, |id, at| if id == "org.example.shelf" && at == canonical { Known::On } else { Known::No });
        assert_eq!(found, vec![Link { id: "org.example.shelf".into(), path: canonical.to_string_lossy().into_owned(), build: "1".into(), known: Known::On }]);
        assert!(read(&root.join("missing"), |_, _| Known::On).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
