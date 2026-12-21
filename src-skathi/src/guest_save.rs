//! What a guest window changed, kept: its settings and its watch history (guest.rs).
//!
//! A guest's storage is a copy that goes with its window. What the viewer changes there is not
//! lost with it: the guest's page tells apart what changed since the copy (`lib/guest-save.ts`)
//! and hands the changes to the first player, whose page writes them into its own storage, the
//! one file one process writes (`guest_ask::save`). Only when no player has that file in memory
//! does the guest write them into it itself, which is what this module does.
//!
//! **Who has the file in memory is a lock, not a guess.** A player that is not a guest holds
//! `storage.owner` in its data folder locked for as long as it lives (`own_for_life`); the lock
//! goes with the process, however it ends. It is a shared lock: two copies of the player on one
//! folder each hold it, and it stands until the last of them has ended. A guest that finds
//! nobody listening on the socket takes the lock alone for the length of its write, or is refused: a player that runs and does not
//! listen (it could not bind its socket) would write its older copy of the file over the guest's
//! changes, and saying "kept" then would be false. A player that starts during the write waits
//! for the lock, and reads the file the guest wrote.
//!
//! **The first player's history rules are applied here too**, from the file: the guest's copy of
//! them may be older (a folder excluded since, a whitelist chosen), and what its own page refuses
//! while it runs must not get in once it is closed. They are judged by the same decision the page
//! and the thumbnail cache ask (`thumbs::decide`), with the torrents' folder the first player last
//! wrote down. What the rules a guest hands over make private goes from the stores and the lists
//! here; the frames cached for it go at the first player's next start, which this marks
//! (`PURGE_KEY`), because only that player's page knows how to ask its host for them.
//!
//! A batch is `{ "stores": [key], "changes": [change] }`. `stores` are the keys of the stores
//! about videos, whose entries are named by the video (`IDENTIFIED_STORES` of the page). A change
//! is one of: `{ "k": key, "v": string | null }`, a value in place of the old one (`null` removes
//! the key); `{ "k": key, "e": { id: value }, "r": [id] }`, entries of a value that is a JSON
//! object, the others staying as they are (with `"o": true` the entries go last, in their order);
//! `{ "k": key, "p": { "add": [dir], "del": [dir],
//! "set": {…} } }`, the history's rules, where two windows may each have excluded a folder.
use serde_json::{Map, Value};
use std::path::Path;

/// The page's storage as the engine writes it: `{ format, version, entries: [[key, value]] }`.
const FORMAT: &str = "vue-native/storage";
const STORAGE: &str = "localStorage.json";
const OWNER: &str = "storage.owner";
/// Where the first player writes down the torrents' folder it last learned (privacy.ts).
const TORRENT_ROOT_KEY: &str = "frameplayer.torrentRoot";
/// Set when the rules narrowed here: the first player purges at its next start (history.svelte.ts).
const PURGE_KEY: &str = "frameplayer.privacyPurge";
/// The remembered torrents, keyed by the bare info hash (`TORRENTS_KEY` of the page).
const TORRENTS_KEY: &str = "frameplayer.torrents";
/// The start screen's covers (`COVERS_KEY` of the page): a series' entry is `<folder>\n<title>`.
const COVERS_KEY: &str = "frameplayer.covers";

/// The identity a store's entry is judged by: its key, except the remembered torrents', whose bare
/// hash is the torrent `torrent:<hash>/`, and the covers', whose series entry is judged by its
/// folder (the part before the title) — as the page's `IDENTIFIED_STORES` names them. Judged as a
/// bare hash a torrent is a source no folder holds, which a whitelist refuses; judged whole, a
/// series rooted at an excluded folder would not be under it.
fn identity<'a>(store: &str, id: &'a str) -> std::borrow::Cow<'a, str> {
    if store == TORRENTS_KEY {
        std::borrow::Cow::Owned(format!("torrent:{}/", id.to_ascii_lowercase()))
    } else if store == COVERS_KEY {
        std::borrow::Cow::Borrowed(id.split('\n').next().unwrap_or(id))
    } else {
        std::borrow::Cow::Borrowed(id)
    }
}

/// The lock of whoever has the storage file in memory: `alone` for a guest's write, which no
/// player may be running beside; shared for a player, beside any number of others. `None`:
/// held the other way (a player runs, or a guest writes).
fn own(dir: &Path, alone: bool) -> std::io::Result<Option<std::fs::File>> {
    let file = std::fs::File::options().create(true).truncate(false).write(true).open(dir.join(OWNER))?;
    // The whole file's lock, each system's own (`flock`, `LockFileEx`); it goes when the file is
    // closed, and with the process.
    match if alone { file.try_lock() } else { file.try_lock_shared() } {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

/// A player that is not a guest says the storage file is its own, until it ends. Before the engine
/// reads the file: a guest in the middle of a write holds the lock for milliseconds, and is waited
/// for. A second copy of the player on the same folder holds it as well, so the file stays some
/// player's until the last of them has ended.
pub fn own_for_life(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    // However long the guest's write takes: a player that started without the lock would read the
    // file as it was and write that over what the guest was told is kept. The write is a read, a
    // merge and a rename, and the lock goes with a guest that ends in the middle of it.
    let mut failed = 0;
    loop {
        match own(dir, false) {
            // Never closed: the lock is this process's for as long as it runs.
            Ok(Some(file)) => return std::mem::forget(file),
            Ok(None) => {}
            // Asked again for five seconds: an error may be of the moment (no descriptor free),
            // and says nothing of whether a guest writes. One that stays is a place with no locks
            // at all, or a folder that cannot be written: a guest cannot write there either, and
            // a player that did not start for it would be the greater loss.
            Err(e) => {
                failed += 1;
                if failed == 100 {
                    return eprintln!("[guest] the storage file could not be marked as this player's: {e}");
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// Writes a batch into the storage file of a data folder no player has open.
pub fn apply(dir: &Path, batch: &str) -> Result<(), String> {
    let batch: Value = serde_json::from_str(batch).map_err(|e| format!("changes: {e}"))?;
    // Asked a few times: a lock just let go (another window's write, a moment ago) is held on for
    // an instant by any process that was being started meanwhile, until it becomes its own program.
    let mut owner = None;
    for attempt in 0..20 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        owner = own(dir, true).map_err(|e| format!("storage: {e}"))?;
        if owner.is_some() {
            break;
        }
    }
    let _owner = owner.ok_or("a player runs there and does not listen")?;
    let file = dir.join(STORAGE);
    let mut storage: Value = match std::fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("storage: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::json!({ "format": FORMAT, "version": 1, "entries": [] }),
        Err(e) => return Err(format!("storage: {e}")),
    };
    // A file of another make (encrypted at rest, a later version) is not this module's to edit.
    if storage["format"] != FORMAT || storage["version"] != 1 {
        return Err("storage: not a file this version writes".into());
    }
    let entries = storage["entries"].as_array_mut().ok_or("storage: no entries")?;
    merge(entries, &batch);
    let bytes = serde_json::to_vec(&storage).map_err(|e| format!("storage: {e}"))?;
    // Beside it and renamed into place: nothing reads the file half written.
    let new = file.with_extension(format!("json.{}", std::process::id()));
    std::fs::write(&new, bytes).and_then(|()| std::fs::rename(&new, &file)).map_err(|e| {
        let _ = std::fs::remove_file(&new);
        format!("storage: {e}")
    })
}

/// The history's rules as the file has them: whether it is on, the folders left out of it, the
/// whitelist, and the torrents' folder it is judged by.
struct Rules {
    on: bool,
    privacy: crate::thumbs::PrivacyState,
}

impl Rules {
    fn of(entries: &[Value], key: &str) -> Rules {
        let prefs = object_of(entries, key).unwrap_or_default();
        let list = |field: &str| prefs.get(field).map(|e| strings(e).map(str::to_owned).collect()).unwrap_or_default();
        let on = prefs.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        Rules {
            on,
            privacy: crate::thumbs::PrivacyState {
                all: !on,
                roots: list("excluded"),
                allowed: list("allowed"),
                links: prefs.get("allowLinks").and_then(Value::as_bool).unwrap_or(false),
                torrent_root: value_of(entries, TORRENT_ROOT_KEY).unwrap_or_default().to_owned(),
            },
        }
    }

    fn keeps(&self, id: &str) -> bool {
        !crate::thumbs::decide(id, &self.privacy)
    }

    /// Whether these rules have a whitelist (an allowed folder that is not blank).
    fn whitelist(&self) -> bool {
        self.privacy.allowed.iter().any(|root| !root.trim().is_empty())
    }
}

fn value_of<'a>(entries: &'a [Value], key: &str) -> Option<&'a str> {
    entries.iter().find(|entry| entry[0] == key).and_then(|entry| entry[1].as_str())
}

fn object_of(entries: &[Value], key: &str) -> Option<Map<String, Value>> {
    value_of(entries, key).and_then(|raw| serde_json::from_str(raw).ok())
}

fn put(entries: &mut Vec<Value>, key: &str, value: Option<String>) {
    let at = entries.iter().position(|entry| entry[0] == key);
    match (at, value) {
        (Some(i), Some(value)) => entries[i] = serde_json::json!([key, value]),
        (None, Some(value)) => entries.push(serde_json::json!([key, value])),
        (Some(i), None) => {
            entries.remove(i);
        }
        (None, None) => {}
    }
}

fn strings(value: &Value) -> impl Iterator<Item = &str> {
    value.as_array().into_iter().flatten().filter_map(Value::as_str)
}

fn merge(entries: &mut Vec<Value>, batch: &Value) {
    let stores: Vec<&str> = strings(&batch["stores"]).collect();
    let lists: Vec<&str> = strings(&batch["lists"]).collect();
    let changes: Vec<&Value> = batch["changes"].as_array().into_iter().flatten().collect();
    // The rules first: what else is in the batch is judged by them as they then are.
    for change in &changes {
        if let (Some(key), Some(rules)) = (change["k"].as_str(), change["p"].as_object()) {
            rule(entries, key, rules, &stores, &lists);
        }
    }
    let rules = changes.iter().find_map(|change| change["p"].as_object().and(change["k"].as_str()));
    let rules = Rules::of(entries, rules.unwrap_or("frameplayer.history"));
    // When the history was last cleared there: what was recorded before it is part of what went.
    let cleared = object_of(entries, "frameplayer.forgotten").and_then(|f| f.get("cleared").and_then(Value::as_f64)).unwrap_or(0.0);
    // And when "Continue watching" was, for the stores it is made of (`recent` of the batch).
    let recent: Vec<&str> = strings(&batch["recent"]["keys"]).collect();
    let recent_cleared = batch["recent"]["cleared"].as_str().and_then(|key| value_of(entries, key)).and_then(|at| at.parse::<f64>().ok()).unwrap_or(0.0);
    let since_clear = |key: &str, entry: &Value| {
        let cleared = if recent.contains(&key) { cleared.max(recent_cleared) } else { cleared };
        entry.get("ts").and_then(Value::as_f64).is_none_or(|ts| ts >= cleared)
    };
    for change in changes {
        let Some(key) = change["k"].as_str() else { continue };
        let about_videos = stores.contains(&key);
        if let Some(patch) = change["e"].as_object() {
            // The value as it is now, when it is an object; anything else gives way to the entries.
            let mut map = object_of(entries, key).unwrap_or_default();
            for (id, entry) in patch {
                if !about_videos || (rules.keeps(&identity(key, id)) && since_clear(key, entry)) {
                    // `o`: the order of the entries says which was chosen last (guest-save.ts, `ORDERED`).
                    if change["o"] == true {
                        map.shift_remove(id);
                    }
                    map.insert(id.clone(), entry.clone());
                }
            }
            for id in strings(&change["r"]) {
                map.remove(id);
            }
            put(entries, key, Some(Value::Object(map).to_string()));
        } else if change["p"].is_null() {
            match change["v"].as_str() {
                // A list of what was watched (the links opened) is kept only while the history is
                // on, and only the items the rules keep: one at a time, as the page remembers one.
                Some(_) if lists.contains(&key) && !rules.on => {}
                Some(value) if lists.contains(&key) => {
                    if let Ok(Value::Array(list)) = serde_json::from_str::<Value>(value) {
                        let kept: Vec<&Value> = list.iter().filter(|item| item.as_str().is_some_and(|s| rules.keeps(s))).collect();
                        put(entries, key, Some(serde_json::json!(kept).to_string()));
                    }
                }
                Some(value) if !about_videos => put(entries, key, Some(value.to_owned())),
                // A store about videos travels as its entries, each judged by the rules; one
                // handed over whole has nothing to be judged by, and is not written.
                Some(_) => {}
                None => put(entries, key, None),
            }
        }
    }
}

/// Folders added to a list and taken off it, as a change names them.
fn edit_list(rules: &Map<String, Value>, field: &str, add: Option<&Value>, del: Option<&Value>) -> (Vec<String>, usize, usize) {
    let mut list: Vec<String> = rules.get(field).map(|e| strings(e).map(str::to_owned).collect()).unwrap_or_default();
    let added: Vec<String> = add.map(|a| strings(a).filter(|dir| !list.iter().any(|e| e == dir)).map(str::to_owned).collect()).unwrap_or_default();
    let before = list.len();
    if let Some(del) = del {
        list.retain(|dir| !strings(del).any(|d| d == dir));
    }
    let removed = before - list.len();
    let n = added.len();
    list.extend(added);
    (list, n, removed)
}

/// A change to the history's rules: folders excluded and no longer excluded, allowed folders added
/// and taken off, and the fields set — all applied before anything is judged, so a batch that
/// takes off two allowed folders is judged by where it ends, not by the step between. What the
/// stores and the lists hold about what the rules made private goes, as it does in the player
/// itself: a folder newly excluded, a first allowed folder, one taken off while others stay, links
/// switched off.
fn rule(entries: &mut Vec<Value>, key: &str, change: &Map<String, Value>, stores: &[&str], lists: &[&str]) {
    let before = Rules::of(entries, key);
    let mut rules = object_of(entries, key).unwrap_or_default();
    let (excluded, excluded_added, _) = edit_list(&rules, "excluded", change.get("add"), change.get("del"));
    rules.insert("excluded".into(), serde_json::json!(excluded));
    let (allowed, _, allowed_removed) = edit_list(&rules, "allowed", change.get("allowAdd"), change.get("allowDel"));
    // Written only when there is a list to write: rules that never had a whitelist stay as they were.
    if rules.contains_key("allowed") || change.contains_key("allowAdd") || change.contains_key("allowDel") {
        rules.insert("allowed".into(), serde_json::json!(allowed));
    }
    for (field, value) in change.get("set").and_then(Value::as_object).into_iter().flatten() {
        rules.insert(field.clone(), value.clone());
    }
    put(entries, key, Some(Value::Object(rules).to_string()));
    let after = Rules::of(entries, key);
    // The history switched back on with a whitelist is a narrowing too: a whitelist narrowed while
    // it was off deleted nothing then (the page's `toggleHistory` purges for the same reason).
    let narrowed = excluded_added > 0
        || (after.whitelist()
            && (!before.whitelist() || allowed_removed > 0 || (before.privacy.links && !after.privacy.links) || (!before.on && after.on)));
    if !narrowed {
        return;
    }
    // Judged with the history switch left out: switching it off deletes nothing.
    // Torrents are not judged here at all: they wait for the page (`doomed_now` with no folder),
    // which the mark below sends to purge at its start, after asking the host where torrents go.
    // The folder written down in this storage may be stale — the host commits a change of it
    // before the page writes it down, and the first player may have closed in between — and a
    // stale folder must not decide what is deleted.
    let judge = crate::thumbs::PrivacyState { all: false, torrent_root: String::new(), ..after.privacy };
    let inside = |id: &str| crate::thumbs::doomed_now(id, &judge);
    put(entries, PURGE_KEY, Some("1".into()));
    for list in lists {
        if let Some(Value::Array(items)) = value_of(entries, list).and_then(|raw| serde_json::from_str(raw).ok()) {
            let kept: Vec<&Value> = items.iter().filter(|item| !item.as_str().is_some_and(inside)).collect();
            if kept.len() != items.len() {
                put(entries, list, Some(serde_json::json!(kept).to_string()));
            }
        }
    }
    for store in stores {
        // A bare list of paths (an older version's shape of the downloaded subtitles).
        if let Some(Value::Array(list)) = value_of(entries, store).and_then(|raw| serde_json::from_str(raw).ok()) {
            let kept: Vec<&Value> = list.iter().filter(|path| !path.as_str().is_some_and(inside)).collect();
            if kept.len() != list.len() {
                put(entries, store, Some(serde_json::json!(kept).to_string()));
            }
            continue;
        }
        let Some(mut map) = object_of(entries, store) else { continue };
        // One object about one video (the snapshot a restart restores) goes whole or stays whole:
        // its fields are not videos.
        if let Some(path) = map.get("path").and_then(Value::as_str) {
            if inside(path) {
                put(entries, store, None);
            }
            continue;
        }
        let before = map.len();
        map.retain(|id, _| !inside(&identity(store, id)));
        if map.len() != before {
            put(entries, store, Some(Value::Object(map).to_string()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_series_cover_is_judged_by_its_folder() {
        assert_eq!(identity(COVERS_KEY, "/films/show\nshow"), "/films/show");
        assert_eq!(identity(COVERS_KEY, "torrent:abc/"), "torrent:abc/");
        assert_eq!(identity("frameplayer.positions", "/films/a\nb"), "/films/a\nb");
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-guest-save-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn stored(dir: &Path, key: &str) -> Option<String> {
        let after: Value = serde_json::from_slice(&std::fs::read(dir.join(STORAGE)).unwrap()).unwrap();
        value_of(after["entries"].as_array().unwrap(), key).map(str::to_owned)
    }

    #[test]
    fn entries_whose_order_counts_go_last_and_the_others_stay() {
        let dir = scratch("ordered");
        let look = r#"{"v":2,"density":"compact","preview":"overlap","theme":"matte"}"#;
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [["look", look]] });
        std::fs::write(dir.join(STORAGE), before.to_string()).unwrap();
        apply(&dir, r#"{"stores":[],"changes":[{"k":"look","e":{"density":"compact"},"r":[],"o":true}]}"#).unwrap();
        assert_eq!(stored(&dir, "look").as_deref(), Some(r#"{"v":2,"preview":"overlap","theme":"matte","density":"compact"}"#));
    }

    #[test]
    fn a_batch_changes_the_keys_it_names_and_the_entries_it_names_in_them() {
        let dir = scratch("merge");
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [
            ["volume", "70"], ["gone", "x"], ["positions", r#"{"/f/a.mkv":{"pos":1},"/f/b.mkv":{"pos":2}}"#],
        ] });
        std::fs::write(dir.join(STORAGE), before.to_string()).unwrap();
        let batch = serde_json::json!({ "stores": ["positions", "titles"], "changes": [
            { "k": "volume", "v": "40" },
            { "k": "gone", "v": null },
            { "k": "new", "v": "1" },
            { "k": "positions", "e": { "/f/c.mkv": { "pos": 3 } }, "r": ["/f/a.mkv"] },
            { "k": "titles", "e": { "/f/c.mkv": "C" }, "r": [] },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        assert_eq!(stored(&dir, "volume").as_deref(), Some("40"));
        assert_eq!(stored(&dir, "gone"), None);
        assert_eq!(stored(&dir, "new").as_deref(), Some("1"));
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        assert_eq!(positions, serde_json::json!({ "/f/b.mkv": { "pos": 2 }, "/f/c.mkv": { "pos": 3 } }));
        assert_eq!(stored(&dir, "titles").as_deref(), Some(r#"{"/f/c.mkv":"C"}"#));
        // A file of another make is left as it is.
        std::fs::write(dir.join(STORAGE), r#"{"format":"other","version":1,"entries":[]}"#).unwrap();
        assert!(apply(&dir, r#"{"stores":[],"changes":[]}"#).is_err());
        // No file yet: the changes are the first thing in it.
        std::fs::remove_file(dir.join(STORAGE)).unwrap();
        apply(&dir, r#"{"stores":[],"changes":[{"k":"volume","v":"40"}]}"#).unwrap();
        assert_eq!(stored(&dir, "volume").as_deref(), Some("40"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_files_own_history_rules_judge_what_a_guest_recorded() {
        let dir = scratch("rules");
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [
            ["frameplayer.history", r#"{"enabled":true,"excluded":["/Private"]}"#],
            ["positions", r#"{"/films/old.mkv":{"pos":1},"/work/x.mkv":{"pos":2}}"#],
            ["frameplayer.resume", r#"{"path":"/work/x.mkv","pos":2}"#],
        ] });
        std::fs::write(dir.join(STORAGE), before.to_string()).unwrap();
        // A folder excluded since the guest's copy keeps its video out; a setting is not a video.
        let batch = serde_json::json!({ "stores": ["positions", "frameplayer.resume"], "changes": [
            { "k": "positions", "e": { "/private/a.mkv": { "pos": 9 }, "/films/b.mkv": { "pos": 5 } }, "r": [] },
            { "k": "prefs", "e": { "/private/a.mkv": 1 }, "r": [] },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        assert_eq!(positions, serde_json::json!({ "/films/old.mkv": { "pos": 1 }, "/work/x.mkv": { "pos": 2 }, "/films/b.mkv": { "pos": 5 } }));
        assert!(stored(&dir, "prefs").unwrap().contains("/private/a.mkv"));
        // What was recorded before the history was cleared there is not put back; a list of what
        // was watched is not written while the history is off; a list of paths loses the folder's.
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [
            ["frameplayer.history", r#"{"enabled":false,"excluded":[]}"#],
            ["frameplayer.forgotten", r#"{"cleared":1000,"ids":{},"before":0}"#],
            ["subs", r#"["/work/a.srt","/films/b.srt"]"#],
            ["recentCleared", "2000"],
        ] });
        let other = scratch("rules-2");
        std::fs::write(other.join(STORAGE), before.to_string()).unwrap();
        let batch = serde_json::json!({ "stores": ["positions", "tracks", "subs"], "lists": ["links"], "recent": { "keys": ["positions"], "cleared": "recentCleared" }, "changes": [
            { "k": "tracks", "e": { "/films/new.mkv": { "sid": "2", "ts": 1500 } }, "r": [] },
            { "k": "links", "v": r#"["https://example.com/a"]"# },
            { "k": "frameplayer.history", "p": { "add": ["/work"], "del": [], "set": { "enabled": true } } },
            { "k": "positions", "e": { "/films/old.mkv": { "pos": 1, "ts": 1999 }, "/films/new.mkv": { "pos": 2, "ts": 2001 } }, "r": [] },
        ] });
        apply(&other, &batch.to_string()).unwrap();
        assert_eq!(stored(&other, "links").as_deref(), Some(r#"["https://example.com/a"]"#), "the rules in the batch come first, and turn the history on");
        assert_eq!(stored(&other, "positions").as_deref(), Some(r#"{"/films/new.mkv":{"pos":2,"ts":2001}}"#));
        assert!(stored(&other, "tracks").is_some(), "a track choice is not part of what clearing the list empties");
        assert_eq!(stored(&other, "subs").as_deref(), Some(r#"["/films/b.srt"]"#));
        let batch = serde_json::json!({ "stores": [], "lists": ["links"], "changes": [
            { "k": "frameplayer.history", "p": { "add": [], "del": [], "set": { "enabled": false } } },
            { "k": "links", "v": r#"["https://example.com/b"]"# },
        ] });
        apply(&other, &batch.to_string()).unwrap();
        assert!(!stored(&other, "links").unwrap().contains("/b"));
        let _ = std::fs::remove_dir_all(&other);
        // A store about videos handed over whole is not written, whatever it holds; its removal is.
        let batch = serde_json::json!({ "stores": ["positions", "subs"], "changes": [
            { "k": "positions", "v": r#"{"/private/a.mkv":{"pos":9}}"# },
            { "k": "subs", "v": r#"["/private/a.srt"]"# },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        assert!(!stored(&dir, "positions").unwrap().contains("/private/a.mkv"));
        assert_eq!(stored(&dir, "subs"), None);
        // A folder the guest excluded joins the list, and what the file held about it goes;
        // the folder the file had excluded meanwhile stays excluded.
        let batch = serde_json::json!({ "stores": ["positions", "frameplayer.resume"], "changes": [
            { "k": "positions", "e": { "/work/y.mkv": { "pos": 7 } }, "r": [] },
            { "k": "frameplayer.history", "p": { "add": ["/work"], "del": [], "set": { "seenLimit": 50 } } },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        let rules: Value = serde_json::from_str(&stored(&dir, "frameplayer.history").unwrap()).unwrap();
        assert_eq!(rules, serde_json::json!({ "enabled": true, "excluded": ["/Private", "/work"], "seenLimit": 50 }));
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        assert_eq!(positions, serde_json::json!({ "/films/old.mkv": { "pos": 1 }, "/films/b.mkv": { "pos": 5 } }));
        assert_eq!(stored(&dir, "frameplayer.resume"), None);
        // History switched off: nothing about a video is added, and a removal still is one.
        let batch = serde_json::json!({ "stores": ["positions"], "changes": [
            { "k": "frameplayer.history", "p": { "add": [], "del": [], "set": { "enabled": false } } },
            { "k": "positions", "e": { "/films/c.mkv": { "pos": 1 } }, "r": ["/films/old.mkv"] },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        assert_eq!(positions, serde_json::json!({ "/films/b.mkv": { "pos": 5 } }));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_a_player_has_open_is_not_written_into() {
        let dir = scratch("owner");
        // Two copies of the player on one folder: each holds it, and it stands until both have gone.
        let first = own(&dir, false).unwrap().expect("nobody writes there");
        let second = own(&dir, false).unwrap().expect("a second player holds it beside the first");
        let refused = Err("a player runs there and does not listen".into());
        assert_eq!(apply(&dir, r#"{"stores":[],"changes":[{"k":"volume","v":"40"}]}"#), refused);
        drop(first);
        assert_eq!(apply(&dir, r#"{"stores":[],"changes":[{"k":"volume","v":"40"}]}"#), refused);
        assert!(!dir.join(STORAGE).exists());
        drop(second);
        // A child another test started in that moment holds a copy of the lock until it has
        // become its own program: waited out.
        let written = (0..100).any(|_| {
            apply(&dir, r#"{"stores":[],"changes":[{"k":"volume","v":"40"}]}"#).is_ok() || {
                std::thread::sleep(std::time::Duration::from_millis(10));
                false
            }
        });
        assert!(written);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_whitelist_is_kept_and_enforced_when_the_first_player_is_closed() {
        let hash = "0123456789abcdef0123456789abcdef01234567";
        let dir = scratch("whitelist");
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [
            ["frameplayer.history", r#"{"enabled":true,"excluded":[],"allowed":["/A","/B"]}"#],
            ["frameplayer.torrentRoot", "/A/torrents"],
            ["positions", r#"{"/A/x.mkv":{"pos":1},"/B/y.mkv":{"pos":2},"/C/z.mkv":{"pos":3}}"#],
            ["links", r#"["https://example.com/a"]"#],
        ] });
        std::fs::write(dir.join(STORAGE), before.to_string()).unwrap();
        // Both allowed folders taken off in one batch: judged where it ends (no whitelist), so
        // nothing goes, not /A's records against /B alone.
        let batch = serde_json::json!({ "stores": ["positions"], "lists": ["links"], "changes": [
            { "k": "frameplayer.history", "p": { "add": [], "del": [], "allowDel": ["/A", "/B"], "set": {} } },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        let rules: Value = serde_json::from_str(&stored(&dir, "frameplayer.history").unwrap()).unwrap();
        assert_eq!(rules["allowed"], serde_json::json!([]));
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        assert_eq!(positions.as_object().unwrap().len(), 3);
        assert_eq!(stored(&dir, PURGE_KEY), None);
        // A first allowed folder narrows: what is outside it goes, the start is marked, and what
        // the guest recorded is judged by it — a file, a link, a torrent by its folder.
        let batch = serde_json::json!({ "stores": ["positions"], "lists": ["links"], "changes": [
            { "k": "frameplayer.history", "p": { "add": [], "del": [], "allowAdd": ["/A"], "set": {} } },
            { "k": "positions", "e": {
                "/A/new.mkv": { "pos": 4 }, "/C/new.mkv": { "pos": 5 },
                "https://example.com/v": { "pos": 6 }, format!("torrent:{hash}/0"): { "pos": 7 },
            }, "r": [] },
            { "k": "links", "v": format!(r#"["https://example.com/b","magnet:?xt=urn:btih:{hash}"]"#) },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        let mut ids: Vec<&String> = positions.as_object().unwrap().keys().collect();
        ids.sort();
        assert_eq!(ids, [&"/A/new.mkv".to_string(), &"/A/x.mkv".to_string(), &format!("torrent:{hash}/0")]);
        assert_eq!(stored(&dir, PURGE_KEY).as_deref(), Some("1"));
        assert_eq!(stored(&dir, "links").unwrap(), format!(r#"["magnet:?xt=urn:btih:{hash}"]"#));
        // Links switched on widen and are then kept, one at a time.
        let batch = serde_json::json!({ "stores": ["positions"], "lists": ["links"], "changes": [
            { "k": "frameplayer.history", "p": { "add": [], "del": [], "set": { "allowLinks": true } } },
            { "k": "links", "v": r#"["https://example.com/c","relative.mkv"]"# },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        assert_eq!(stored(&dir, "links").as_deref(), Some(r#"["https://example.com/c"]"#));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_narrowing_here_judges_each_store_by_its_own_identity_and_shape() {
        let hash = "0123456789abcdef0123456789abcdef01234567";
        let dir = scratch("identities");
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [
            ["frameplayer.history", r#"{"enabled":false,"excluded":[],"allowed":["/A"]}"#],
            ["frameplayer.torrentRoot", "/A/torrents"],
            [TORRENTS_KEY, format!(r#"{{"{hash}":{{"name":"S"}}}}"#)],
            ["frameplayer.resume", r#"{"path":"/A/x.mkv","pos":2}"#],
            ["positions", r#"{"/A/x.mkv":{"pos":1},"/C/z.mkv":{"pos":3}}"#],
        ] });
        std::fs::write(dir.join(STORAGE), before.to_string()).unwrap();
        // The history switched on here, with a whitelist in place: a narrowing.
        let batch = serde_json::json!({ "stores": ["positions", TORRENTS_KEY, "frameplayer.resume"], "changes": [
            { "k": "frameplayer.history", "p": { "add": [], "del": [], "set": { "enabled": true } } },
            { "k": TORRENTS_KEY, "e": { "ffffffffffffffffffffffffffffffffffffffff": { "name": "T" } }, "r": [] },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        assert_eq!(stored(&dir, PURGE_KEY).as_deref(), Some("1"));
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        assert_eq!(positions, serde_json::json!({ "/A/x.mkv": { "pos": 1 } }));
        // A torrent whose folder is allowed stays, and one handed over is taken, by its identity.
        let torrents: Value = serde_json::from_str(&stored(&dir, TORRENTS_KEY).unwrap()).unwrap();
        assert_eq!(torrents.as_object().unwrap().len(), 2);
        // The snapshot of an allowed file stays whole.
        assert_eq!(stored(&dir, "frameplayer.resume").as_deref(), Some(r#"{"path":"/A/x.mkv","pos":2}"#));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_narrowing_before_the_torrents_folder_is_known_keeps_torrents_for_it_to_decide() {
        let hash = "0123456789abcdef0123456789abcdef01234567";
        let dir = scratch("no-torrent-root");
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [
            ["frameplayer.history", r#"{"enabled":true,"excluded":[]}"#],
            [TORRENTS_KEY, format!(r#"{{"{hash}":{{"name":"S"}}}}"#)],
            ["positions", format!(r#"{{"/A/x.mkv":{{"pos":1}},"/C/z.mkv":{{"pos":3}},"torrent:{hash}/0":{{"pos":5}}}}"#)],
        ] });
        std::fs::write(dir.join(STORAGE), before.to_string()).unwrap();
        // The first whitelist, chosen in another window: files outside it go, torrents wait.
        let batch = serde_json::json!({ "stores": ["positions", TORRENTS_KEY], "changes": [
            { "k": "frameplayer.history", "p": { "add": [], "del": [], "allowAdd": ["/A"], "set": {} } },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        assert_eq!(stored(&dir, PURGE_KEY).as_deref(), Some("1"));
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        assert_eq!(positions, serde_json::json!({ "/A/x.mkv": { "pos": 1 }, format!("torrent:{hash}/0"): { "pos": 5 } }));
        let torrents: Value = serde_json::from_str(&stored(&dir, TORRENTS_KEY).unwrap()).unwrap();
        assert_eq!(torrents.as_object().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_narrowing_here_leaves_torrents_to_the_page_even_with_a_folder_written_down() {
        let hash = "0123456789abcdef0123456789abcdef01234567";
        let dir = scratch("stale-torrent-root");
        let before = serde_json::json!({ "format": FORMAT, "version": 1, "entries": [
            ["frameplayer.history", r#"{"enabled":true,"excluded":[]}"#],
            ["frameplayer.torrentRoot", "/Cache/torrents"],
            [TORRENTS_KEY, format!(r#"{{"{hash}":{{"name":"S"}}}}"#)],
            ["positions", format!(r#"{{"/C/z.mkv":{{"pos":3}},"torrent:{hash}/0":{{"pos":5}}}}"#)],
        ] });
        std::fs::write(dir.join(STORAGE), before.to_string()).unwrap();
        let batch = serde_json::json!({ "stores": ["positions", TORRENTS_KEY], "changes": [
            { "k": "frameplayer.history", "p": { "add": [], "del": [], "allowAdd": ["/A"], "set": {} } },
        ] });
        apply(&dir, &batch.to_string()).unwrap();
        assert_eq!(stored(&dir, PURGE_KEY).as_deref(), Some("1"));
        let positions: Value = serde_json::from_str(&stored(&dir, "positions").unwrap()).unwrap();
        assert_eq!(positions, serde_json::json!({ format!("torrent:{hash}/0"): { "pos": 5 } }));
        let torrents: Value = serde_json::from_str(&stored(&dir, TORRENTS_KEY).unwrap()).unwrap();
        assert_eq!(torrents.as_object().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
