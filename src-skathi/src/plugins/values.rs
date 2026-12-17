//! What a plugin keeps: two stores of named texts, one for this computer and one ready to follow the
//! viewer to their other devices.
//!
//! They are separate from the first version on, because nobody could later tell a plugin's settings
//! from its cache. The synced one also keeps when each value was written and that one was removed:
//! devices are to be merged name by name, the newest winning, and a removal that left no mark would
//! be undone by a device that has not heard of it.
use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::disk;

/// What the live names and values of a store add up to at most, in bytes of UTF-8.
pub const MAX_LOCAL: usize = 1024 * 1024;
pub const MAX_SYNCED: usize = 64 * 1024;
const MAX_KEY: usize = 128;
const MAX_KEYS: usize = 4096;
/// Marks of removed names; past it the oldest go.
const MAX_REMOVED: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Entry {
    /// The text; null for a name that was removed.
    value: Option<String>,
    /// When, in milliseconds since 1970; 0 in the local store, whose file has no times.
    at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Values {
    entries: BTreeMap<String, Entry>,
    synced: bool,
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn file_name(synced: bool) -> &'static str {
    if synced {
        "synced.json"
    } else {
        "storage.json"
    }
}

impl Values {
    /// The store in `dir`. A file that is not one is put aside and the store begins empty: a plugin
    /// that could never store again would be worse off.
    pub fn load(dir: &Path, synced: bool) -> Result<Values, String> {
        let file = dir.join(file_name(synced));
        let Some(bytes) = disk::read(&file).map_err(|e| format!("reading the plugin's store: {e}"))? else {
            return Ok(Values { entries: BTreeMap::new(), synced });
        };
        let entries = if synced {
            serde_json::from_slice(&bytes)
        } else {
            serde_json::from_slice::<BTreeMap<String, String>>(&bytes)
                .map(|map| map.into_iter().map(|(k, v)| (k, Entry { value: Some(v), at: 0 })).collect())
        };
        let entries = entries.or_else(|e| {
            eprintln!("[plugins] a store was not readable and begins empty: {e}");
            disk::keep_broken(&file).map_err(|e| format!("the plugin's store is broken and could not be put aside: {e}"))?;
            Ok::<_, String>(BTreeMap::new())
        })?;
        Ok(Values { entries, synced })
    }

    pub fn save(&self, dir: &Path) -> Result<(), String> {
        let bytes = if self.synced { serde_json::to_vec(&self.entries) } else { serde_json::to_vec(&self.all()) };
        disk::write(&dir.join(file_name(self.synced)), &bytes.map_err(|e| e.to_string())?).map_err(|e| format!("writing the plugin's store: {e}"))
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.entries.get(key)?.value.as_deref()
    }

    pub fn all(&self) -> BTreeMap<&str, &str> {
        self.entries.iter().filter_map(|(k, e)| Some((k.as_str(), e.value.as_deref()?))).collect()
    }

    /// Refuses, and changes nothing, where the store would hold more than it may.
    pub fn set(&mut self, key: &str, value: String) -> Result<(), String> {
        if key.is_empty() || key.len() > MAX_KEY || key.chars().any(char::is_control) {
            return Err(format!("a name in a store has 1 to {MAX_KEY} bytes and no control characters"));
        }
        let limit = if self.synced { MAX_SYNCED } else { MAX_LOCAL };
        let live = self.entries.iter().filter(|(k, _)| k.as_str() != key).filter_map(|(k, e)| Some((k, e.value.as_deref()?)));
        let (keys, size) = live.fold((0, 0), |(n, size), (k, v)| (n + 1, size + k.len() + v.len()));
        if size + key.len() + value.len() > limit {
            return Err(format!("the plugin's store is full: it holds {} KiB", limit / 1024));
        }
        if keys >= MAX_KEYS {
            return Err(format!("the plugin's store is full: it holds {MAX_KEYS} names"));
        }
        self.entries.insert(key.to_string(), Entry { value: Some(value), at: if self.synced { now() } else { 0 } });
        Ok(())
    }

    pub fn remove(&mut self, key: &str) {
        if !self.synced {
            self.entries.remove(key);
            return;
        }
        if let Some(entry) = self.entries.get_mut(key).filter(|e| e.value.is_some()) {
            *entry = Entry { value: None, at: now() };
        }
        let mut removed: Vec<(u64, String)> = self.entries.iter().filter(|(_, e)| e.value.is_none()).map(|(k, e)| (e.at, k.clone())).collect();
        removed.sort();
        for (_, key) in removed.iter().take(removed.len().saturating_sub(MAX_REMOVED)) {
            self.entries.remove(key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::package::tests::temp_dir;
    use super::*;

    #[test]
    fn a_value_is_kept_replaced_and_removed_in_either_store() {
        for synced in [false, true] {
            let dir = temp_dir("values");
            let mut v = Values::load(&dir, synced).unwrap();
            v.set("a", "1".into()).unwrap();
            v.set("a", "2".into()).unwrap();
            v.set("b", "\"x\"".into()).unwrap();
            v.save(&dir).unwrap();
            let mut again = Values::load(&dir, synced).unwrap();
            assert_eq!(again, v);
            assert_eq!(again.all().into_iter().collect::<Vec<_>>(), [("a", "2"), ("b", "\"x\"")]);
            again.remove("a");
            again.remove("never");
            assert_eq!((again.get("a"), again.get("b")), (None, Some("\"x\"")));
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn a_synced_removal_leaves_its_mark_and_only_so_many() {
        let dir = temp_dir("removed");
        let mut v = Values::load(&dir, true).unwrap();
        for n in 0..MAX_REMOVED + 10 {
            v.set(&format!("k{n}"), "1".into()).unwrap();
            v.remove(&format!("k{n}"));
        }
        assert!(v.all().is_empty());
        assert_eq!(v.entries.len(), MAX_REMOVED);
        assert!(v.entries.values().all(|e| e.at > 1_600_000_000_000));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_full_store_refuses_and_keeps_what_it_had() {
        for (synced, limit) in [(false, 1024 * 1024), (true, 64 * 1024)] {
            let dir = temp_dir("full");
            let mut v = Values::load(&dir, synced).unwrap();
            v.set("a", "x".repeat(limit - 1)).unwrap();
            assert!(v.set("b", String::new()).unwrap_err().contains("full"));
            assert!(v.set("a", "x".repeat(limit)).is_err());
            assert_eq!(v.get("a").map(str::len), Some(limit - 1));
            v.set("a", "small".into()).unwrap();
            v.set("b", "1".into()).unwrap();
            let _ = std::fs::remove_dir_all(dir);
        }
        let mut v = Values { entries: BTreeMap::new(), synced: false };
        assert!(v.set("", "1".into()).is_err() && v.set("a\nb", "1".into()).is_err() && v.set(&"k".repeat(129), "1".into()).is_err());
        for n in 0..MAX_KEYS {
            v.entries.insert(format!("k{n}"), Entry { value: Some(String::new()), at: 0 });
        }
        assert!(v.set("one more", String::new()).is_err());
        assert!(v.set("k1", "1".into()).is_ok());
    }

    #[test]
    fn a_broken_file_is_put_aside() {
        let dir = temp_dir("broken");
        std::fs::write(dir.join("storage.json"), "{ nope").unwrap();
        assert!(Values::load(&dir, false).unwrap().all().is_empty());
        assert!(dir.join("storage.json.broken").exists());
        // What cannot be kept is not written over: a folder is where it would go.
        std::fs::write(dir.join("synced.json"), "{ nope").unwrap();
        std::fs::create_dir(dir.join("synced.json.broken")).unwrap();
        assert!(Values::load(&dir, true).is_err() && dir.join("synced.json").exists());
        let _ = std::fs::remove_dir_all(dir);
    }
}
