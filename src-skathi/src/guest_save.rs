//! What a guest window changed, kept: its settings and its watch history (guest.rs).
//!
//! A guest's storage is a copy that goes with its window. What the viewer changes there is not
//! lost with it: the guest's page tells apart what changed since the copy (`lib/guest-save.ts`)
//! and hands the changes to the first player, whose page writes them into its own storage, the
//! one file one process writes (`guest_ask::save`). Only when no first player listens does the
//! guest write them into that file itself, which is what this module does, under the lock the
//! socket is taken under: nobody holds the file in memory then, to write an older copy over it.
//!
//! A batch is a JSON array of changes to the storage's keys, each value a string as Web Storage
//! keeps it: `{ "k": key, "v": string | null }` puts a value in place of the old one (`null`
//! removes the key), and `{ "k": key, "e": { id: value }, "r": [id] }` changes entries of a value
//! that is a JSON object (the watch positions, the titles, a set of preferences) and leaves the
//! others as the first player has them now.
use serde_json::{Map, Value};
use std::path::Path;

/// The page's storage as the engine writes it: `{ format, version, entries: [[key, value]] }`.
const FORMAT: &str = "vue-native/storage";

/// Writes a batch into the storage file of a player that is not running.
pub fn apply(file: &Path, lock: &Path, changes: &str) -> Result<(), String> {
    let changes: Vec<Value> = serde_json::from_str(changes).map_err(|e| format!("changes: {e}"))?;
    let _lock = crate::guest_ask::lock(lock).map_err(|e| format!("storage lock: {e}"))?;
    let mut storage: Value = match std::fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("storage: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::json!({ "format": FORMAT, "version": 1, "entries": [] }),
        Err(e) => return Err(format!("storage: {e}")),
    };
    // A file of another make (encrypted at rest, a later version) is not this module's to edit.
    if storage["format"] != FORMAT || storage["version"] != 1 {
        return Err("storage: not a file this version writes".into());
    }
    let entries = storage["entries"].as_array_mut().ok_or("storage: no entries")?;
    for change in &changes {
        merge(entries, change);
    }
    let bytes = serde_json::to_vec(&storage).map_err(|e| format!("storage: {e}"))?;
    // Beside it and renamed into place: a player that starts now reads the old file or the new.
    let new = file.with_extension(format!("json.{}", std::process::id()));
    std::fs::write(&new, bytes).and_then(|()| std::fs::rename(&new, file)).map_err(|e| {
        let _ = std::fs::remove_file(&new);
        format!("storage: {e}")
    })
}

fn merge(entries: &mut Vec<Value>, change: &Value) {
    let Some(key) = change["k"].as_str() else { return };
    let at = entries.iter().position(|entry| entry[0] == key);
    let value = if let Some(patch) = change["e"].as_object() {
        // The value as it is now, when it is an object; anything else gives way to the entries.
        let mut map: Map<String, Value> =
            at.and_then(|i| entries[i][1].as_str()).and_then(|s| serde_json::from_str(s).ok()).unwrap_or_default();
        for (id, entry) in patch {
            map.insert(id.clone(), entry.clone());
        }
        for id in change["r"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            map.remove(id);
        }
        Some(Value::Object(map).to_string())
    } else {
        change["v"].as_str().map(str::to_owned)
    };
    match (at, value) {
        (Some(i), Some(value)) => entries[i] = serde_json::json!([key, value]),
        (None, Some(value)) => entries.push(serde_json::json!([key, value])),
        (Some(i), None) => {
            entries.remove(i);
        }
        (None, None) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_batch_changes_the_keys_it_names_and_the_entries_it_names_in_them() {
        let dir = std::env::temp_dir().join(format!("fp-guest-save-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (file, lock) = (dir.join("localStorage.json"), dir.join("window.sock"));
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [
            ["volume", "70"], ["gone", "x"], ["positions", r#"{"a.mkv":{"pos":1},"b.mkv":{"pos":2}}"#],
        ] });
        std::fs::write(&file, before.to_string()).unwrap();
        let changes = serde_json::json!([
            { "k": "volume", "v": "40" },
            { "k": "gone", "v": null },
            { "k": "new", "v": "1" },
            { "k": "positions", "e": { "c.mkv": { "pos": 3 } }, "r": ["a.mkv"] },
            { "k": "titles", "e": { "c.mkv": "C" }, "r": [] },
        ]);
        apply(&file, &lock, &changes.to_string()).unwrap();
        let after: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let value = |key: &str| after["entries"].as_array().unwrap().iter().find(|e| e[0] == key).map(|e| e[1].as_str().unwrap().to_owned());
        assert_eq!(value("volume").as_deref(), Some("40"));
        assert_eq!(value("gone"), None);
        assert_eq!(value("new").as_deref(), Some("1"));
        let positions: Value = serde_json::from_str(&value("positions").unwrap()).unwrap();
        assert_eq!(positions, serde_json::json!({ "b.mkv": { "pos": 2 }, "c.mkv": { "pos": 3 } }));
        assert_eq!(value("titles").as_deref(), Some(r#"{"c.mkv":"C"}"#));
        // A file of another make is left as it is.
        std::fs::write(&file, r#"{"format":"other","version":1,"entries":[]}"#).unwrap();
        assert!(apply(&file, &lock, "[]").is_err());
        // No file yet: the changes are the first thing in it.
        std::fs::remove_file(&file).unwrap();
        apply(&file, &lock, r#"[{"k":"volume","v":"40"}]"#).unwrap();
        assert!(file.is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
