//! Plugins: packages of somebody else's code the viewer installs into the player, kept in the data
//! folder's `plugins/`, one folder each, named after the plugin's id.
//!
//! **Nothing in the player is written for a particular plugin.** The host knows a plugin by its
//! manifest (`manifest.rs`), keeps its package (`package.rs`), keeps what the viewer decided about it
//! (`state.rs`) and carries out, for a plugin that is on, the three things its code cannot do for
//! itself: a request to an address it may reach (`net.rs`), a small store of its own
//! (`plugin-data/<id>/storage.json`) and secrets in the system's store (`credentials.rs`, under
//! `plugin.<id>`). The code itself is run by the page, in a worker whose globals are stripped
//! (`app/src/lib/plugins/`): the host hands it over as text and never executes it.
//!
//! **A plugin that is off does nothing here either.** Every call but the list, the inspection of a
//! package and the removal asks `State::active` first: no request, no read of its store, no secret
//! for a plugin the viewer has not switched on, or one whose files are no longer the package they
//! approved.
pub mod manifest;
pub mod net;
pub mod package;
pub mod state;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;

use manifest::{valid_id, Manifest, Section};
use package::{Package, Texts};
use state::{normal_origin, valid_secret_key, Record, State, MAX_ORIGINS, MAX_SECRETS};

const MAX_STORAGE: usize = 1024 * 1024;
const MAX_SECRET: usize = 8 * 1024;

/// Where plugins are kept. The installed player's is [`Store::of_app`]; a test has its own.
#[derive(Debug, Clone)]
pub struct Store {
    /// `<data>/plugins`: a folder per plugin, and `state.json`.
    pub root: PathBuf,
    /// `<data>/plugin-data`: a folder per plugin for what it stores, apart from its package so that
    /// an update replaces the one and keeps the other.
    pub data: PathBuf,
}

/// What the page is told about a plugin: its manifest, and the viewer's decisions.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub id: String,
    pub name: String,
    pub version: String,
    pub api: u32,
    pub author: String,
    pub description: String,
    pub homepage: String,
    pub hosts: Vec<String>,
    pub user_hosts: bool,
    pub sections: Vec<Section>,
    pub settings: bool,
    /// The plugin's own mark, the path data of a line glyph in a 24 by 24 box; null without one.
    pub glyph: Option<String>,
    /// The package's own words for its name, its description and its sections, by language.
    pub labels: BTreeMap<String, Labels>,
    pub hash: String,
    pub enabled: bool,
    /// The viewer approved exactly these files. False for a folder put there by hand, and for one
    /// changed since.
    pub approved: bool,
    pub origins: Vec<String>,
    /// Why the folder is not a plugin that can run, in words; the other fields are then the folder's name.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Labels {
    pub name: Option<String>,
    pub description: Option<String>,
    pub sections: BTreeMap<String, String>,
}

/// A package looked at before it is installed: what it is, and what it would replace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub plugin: Info,
    pub installed: Option<Info>,
}

/// The code of a plugin that is on, for the page to run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Source {
    pub main: String,
    pub locales: BTreeMap<String, Texts>,
    pub hash: String,
}

fn labels_of(locales: &BTreeMap<String, Texts>, manifest: &Manifest) -> BTreeMap<String, Labels> {
    locales
        .iter()
        .map(|(lang, texts)| {
            let sections = manifest.sections.iter().filter_map(|s| Some((s.id.clone(), texts.get(&format!("section.{}", s.id))?.clone()))).collect();
            (lang.clone(), Labels { name: texts.get("manifest.name").cloned(), description: texts.get("manifest.description").cloned(), sections })
        })
        .collect()
}

fn info_of(package: &Package, record: Option<&Record>) -> Info {
    let m = &package.manifest;
    let hash = package.hash();
    let approved = record.is_some_and(|r| r.approved == hash);
    Info {
        id: m.id.clone(),
        name: m.name.clone(),
        version: m.version.clone(),
        api: m.api,
        author: m.author.clone(),
        description: m.description.clone(),
        homepage: m.homepage.clone(),
        hosts: m.hosts.clone(),
        user_hosts: m.user_hosts,
        sections: m.sections.clone(),
        settings: m.settings,
        glyph: (!m.glyph.is_empty()).then(|| m.glyph.clone()),
        labels: labels_of(&package.locales(), m),
        enabled: approved && record.is_some_and(|r| r.enabled),
        approved,
        origins: record.map(|r| r.origins.clone()).unwrap_or_default(),
        hash,
        error: None,
    }
}

/// One state at a time, whichever store it is for: a test's stores take turns with the same lock.
static LOCK: Mutex<()> = Mutex::new(());

impl Store {
    pub fn of_app() -> Store {
        let data = crate::commands::data_dir();
        Store { root: data.join("plugins"), data: data.join("plugin-data") }
    }

    fn state_file(&self) -> PathBuf {
        self.root.join("state.json")
    }

    fn read<R>(&self, f: impl FnOnce(&State) -> R) -> R {
        let _held = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        f(&State::load(&self.state_file()))
    }

    fn change<R>(&self, f: impl FnOnce(&mut State) -> Result<R, String>) -> Result<R, String> {
        let _held = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut state = State::load(&self.state_file());
        let out = f(&mut state)?;
        state.save(&self.state_file())?;
        Ok(out)
    }

    fn dir_of(&self, id: &str) -> Result<PathBuf, String> {
        // The id becomes a path and the name of a keychain service: nothing but a checked id gets that far.
        valid_id(id).then(|| self.root.join(id)).ok_or_else(|| format!("not a plugin id: {id}"))
    }

    fn installed(&self, id: &str) -> Result<Package, String> {
        let package = Package::read_dir(&self.dir_of(id)?)?;
        if package.manifest.id != id {
            return Err(format!("the folder is named {id} and its plugin {}: a plugin's folder carries its id", package.manifest.id));
        }
        Ok(package)
    }

    /// The record of a plugin that may act now.
    fn active(&self, id: &str) -> Result<Record, String> {
        self.read(|s| s.active(id).cloned()).ok_or_else(|| format!("the plugin {id} is not on"))
    }

    /// Every folder of the plugins folder, a plugin or not: one that cannot be read is listed with
    /// the reason, so a viewer who put it there sees why nothing came of it.
    pub fn list(&self) -> Vec<Info> {
        let mut names: Vec<String> = std::fs::read_dir(&self.root)
            .map(|entries| entries.flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        names.retain(|n| !n.starts_with('.'));
        names.sort();
        let state = self.read(State::clone);
        names
            .into_iter()
            .map(|name| match self.installed(&name) {
                Ok(package) => info_of(&package, state.plugins.get(&name)),
                Err(error) => Info { id: name.clone(), name, error: Some(error), ..Info::default() },
            })
            .collect()
    }

    /// A package at `path` (a `.fpplugin` file or a folder), read and not installed.
    pub fn inspect(&self, path: &Path) -> Result<Inspection, String> {
        let package = Package::read(path)?;
        let record = self.read(|s| s.plugins.get(&package.manifest.id).cloned());
        let installed = self.installed(&package.manifest.id).ok().map(|p| info_of(&p, record.as_ref()));
        // What is asked about is this package: whether the one installed was approved says nothing of it.
        let mut plugin = info_of(&package, None);
        plugin.origins = record.map(|r| r.origins).unwrap_or_default();
        Ok(Inspection { plugin, installed })
    }

    /// Installs the package at `path`, which must still be the one the viewer was shown (`hash`,
    /// from [`Store::inspect`]). Installing is approving: the sheet they confirmed named its hosts.
    /// A new plugin is installed switched off; an update keeps the switch as it was.
    pub fn install(&self, path: &Path, hash: &str) -> Result<Info, String> {
        let package = Package::read(path)?;
        if package.hash() != hash {
            return Err("the package changed since it was looked at".into());
        }
        package.write_to(&self.dir_of(&package.manifest.id)?)?;
        let record = self.change(|s| {
            s.approve(&package.manifest, hash);
            Ok(s.plugins[&package.manifest.id].clone())
        })?;
        Ok(info_of(&package, Some(&record)))
    }

    /// Switches a plugin on or off. On, `hash` is the package the viewer agreed to: the files on
    /// disk must still be it, and it becomes the approved one (a folder put there by hand is
    /// approved here, by the same sheet an installation shows).
    pub fn set_enabled(&self, id: &str, on: bool, hash: &str) -> Result<Info, String> {
        let package = self.installed(id)?;
        if on && package.hash() != hash {
            return Err("the plugin's files changed since they were looked at".into());
        }
        let record = self.change(|s| {
            if on {
                s.approve(&package.manifest, hash);
            }
            let record = s.plugins.entry(id.to_string()).or_default();
            record.enabled = on;
            Ok(record.clone())
        })?;
        Ok(info_of(&package, Some(&record)))
    }

    /// Removes a plugin and everything kept for it: its package, its store, its secrets, the
    /// addresses granted to it. May block on the system's secret store.
    pub fn remove(&self, id: &str) -> Result<(), String> {
        let dir = self.dir_of(id)?;
        let record = self.change(|s| Ok(s.plugins.remove(id)))?;
        for key in record.map(|r| r.secrets).unwrap_or_default() {
            // A secret that cannot be removed does not keep the plugin installed.
            if let Err(e) = crate::credentials::delete(&secret_store(id), &key) {
                eprintln!("[plugins] {id}: a secret was not removed: {e}");
            }
        }
        for folder in [dir, self.data.join(id)] {
            match std::fs::remove_dir_all(&folder) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("removing the plugin: {e}")),
                _ => {}
            }
        }
        Ok(())
    }

    /// The code to run: only for a plugin that is on, and only while its files are the approved ones.
    pub fn source(&self, id: &str) -> Result<Source, String> {
        let record = self.active(id)?;
        let package = self.installed(id)?;
        let hash = package.hash();
        if hash != record.approved {
            return Err("the plugin's files changed since they were approved".into());
        }
        Ok(Source { main: package.script().to_string(), locales: package.locales(), hash })
    }

    /// What a plugin that is on may reach.
    pub fn access(&self, id: &str) -> Result<net::Access, String> {
        let record = self.active(id)?;
        let hosts = record.hosts.iter().filter_map(|h| manifest::parse_host_rule(h).ok()).collect();
        Ok(net::Access { hosts, origins: record.origins })
    }

    /// Lets a plugin reach an address the viewer gave it. The page asks the viewer first, in the
    /// player's own words; here only a plugin whose approved manifest says `userHosts` is granted any.
    pub fn grant_origin(&self, id: &str, address: &str) -> Result<Vec<String>, String> {
        let origin = normal_origin(address)?;
        self.active(id)?;
        self.change(|s| {
            let record = s.plugins.get_mut(id).ok_or("no such plugin")?;
            if !record.user_hosts {
                return Err("this plugin did not ask for addresses of the viewer's".into());
            }
            if !record.origins.contains(&origin) {
                if record.origins.len() >= MAX_ORIGINS {
                    return Err(format!("no more than {MAX_ORIGINS} addresses for a plugin"));
                }
                record.origins.push(origin);
            }
            Ok(record.origins.clone())
        })
    }

    pub fn revoke_origin(&self, id: &str, origin: &str) -> Result<Vec<String>, String> {
        self.change(|s| {
            let record = s.plugins.get_mut(id).ok_or("no such plugin")?;
            record.origins.retain(|o| o != origin);
            Ok(record.origins.clone())
        })
    }

    fn storage_file(&self, id: &str) -> Result<PathBuf, String> {
        self.dir_of(id)?;
        Ok(self.data.join(id).join("storage.json"))
    }

    /// What the plugin stored: one JSON text, as it wrote it.
    pub fn storage_read(&self, id: &str) -> Result<Option<String>, String> {
        self.active(id)?;
        match std::fs::read_to_string(self.storage_file(id)?) {
            Ok(text) => Ok(Some(text)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("reading the plugin's store: {e}")),
        }
    }

    pub fn storage_write(&self, id: &str, text: &str) -> Result<(), String> {
        self.active(id)?;
        if text.len() > MAX_STORAGE {
            return Err(format!("a plugin's store holds {} KiB", MAX_STORAGE / 1024));
        }
        let file = self.storage_file(id)?;
        let err = |e: std::io::Error| format!("writing the plugin's store: {e}");
        std::fs::create_dir_all(file.parent().unwrap_or(&self.data)).map_err(err)?;
        let staging = file.with_extension("json.new");
        std::fs::write(&staging, text).map_err(err)?;
        std::fs::rename(&staging, &file).map_err(err)
    }

    /// A secret of the plugin's, from the system's store. May block (a keychain prompt).
    pub fn secret_get(&self, id: &str, key: &str) -> Result<Option<String>, String> {
        self.active(id)?;
        check_secret_key(key)?;
        crate::credentials::get(&secret_store(id), key)
    }

    pub fn secret_set(&self, id: &str, key: &str, value: &str) -> Result<(), String> {
        self.active(id)?;
        check_secret_key(key)?;
        if value.len() > MAX_SECRET {
            return Err(format!("a secret holds {} KiB", MAX_SECRET / 1024));
        }
        // The name is recorded first: a secret the record does not know would outlive the plugin.
        self.change(|s| {
            let record = s.plugins.get_mut(id).ok_or("no such plugin")?;
            if !record.secrets.iter().any(|k| k == key) {
                if record.secrets.len() >= MAX_SECRETS {
                    return Err(format!("no more than {MAX_SECRETS} secrets for a plugin"));
                }
                record.secrets.push(key.to_string());
            }
            Ok(())
        })?;
        crate::credentials::set(&secret_store(id), key, value)
    }

    pub fn secret_delete(&self, id: &str, key: &str) -> Result<(), String> {
        self.active(id)?;
        check_secret_key(key)?;
        crate::credentials::delete(&secret_store(id), key)?;
        self.change(|s| {
            if let Some(record) = s.plugins.get_mut(id) {
                record.secrets.retain(|k| k != key);
            }
            Ok(())
        })
    }
}

fn check_secret_key(key: &str) -> Result<(), String> {
    valid_secret_key(key).then_some(()).ok_or_else(|| format!("not a secret's name: {key}"))
}

/// The part of the system's service name a plugin's secrets are filed under (`credentials.rs`).
fn secret_store(id: &str) -> String {
    format!("plugin.{id}")
}

/// What this build of the player can decode, by FFmpeg's own codec names: what a plugin tells a
/// media server so that the server sends a stream the player can play, and transcodes only what it
/// cannot. mpv decodes with the same libraries the host links.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Capabilities {
    pub video: Vec<String>,
    pub audio: Vec<String>,
    pub subtitle: Vec<String>,
}

pub fn capabilities() -> Capabilities {
    use ffmpeg_the_third::sys;
    let mut out = Capabilities::default();
    let mut cursor: *mut std::ffi::c_void = std::ptr::null_mut();
    loop {
        // SAFETY: `av_codec_iterate` walks FFmpeg's static codec table with `cursor` as its place;
        // what it returns lives for the process, and `avcodec_get_name` answers a static string.
        let (kind, name) = unsafe {
            let Some(codec) = sys::av_codec_iterate(&mut cursor).as_ref() else { break };
            if sys::av_codec_is_decoder(codec) == 0 {
                continue;
            }
            (codec.type_, std::ffi::CStr::from_ptr(sys::avcodec_get_name(codec.id)).to_string_lossy().into_owned())
        };
        match kind {
            sys::AVMediaType::VIDEO => out.video.push(name),
            sys::AVMediaType::AUDIO => out.audio.push(name),
            sys::AVMediaType::SUBTITLE => out.subtitle.push(name),
            _ => {}
        }
    }
    for list in [&mut out.video, &mut out.audio, &mut out.subtitle] {
        list.sort();
        list.dedup();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::package::tests::{temp_dir, zip_of};
    use super::*;

    fn manifest(id: &str, hosts: &str, user_hosts: bool) -> String {
        format!(
            r#"{{"manifest":1,"id":"{id}","name":"Shelf","version":"1.0.0","api":1,"main":"main.js","hosts":{hosts},"userHosts":{user_hosts},"sections":[{{"id":"library","title":"Library"}}]}}"#
        )
    }

    fn store(tag: &str) -> (Store, PathBuf) {
        let dir = temp_dir(tag);
        (Store { root: dir.join("plugins"), data: dir.join("plugin-data") }, dir)
    }

    fn package_file(dir: &Path, name: &str, manifest: &str, script: &str) -> PathBuf {
        let file = dir.join(name);
        std::fs::write(&file, zip_of(&[("plugin.json", manifest.as_bytes()), ("main.js", script.as_bytes()), ("locales/ru.json", br#"{"manifest.name":"Polka","section.library":"Biblioteka"}"#)])).unwrap();
        file
    }

    #[test]
    fn a_package_is_installed_off_and_runs_only_once_switched_on() {
        let (store, dir) = store("install");
        let id = "org.example.install";
        let file = package_file(&dir, "a.fpplugin", &manifest(id, r#"["api.example.com"]"#, true), "1");
        let seen = store.inspect(&file).unwrap();
        assert!(seen.installed.is_none() && !seen.plugin.approved && !seen.plugin.enabled);
        assert_eq!(seen.plugin.labels["ru"].name.as_deref(), Some("Polka"));
        assert_eq!(seen.plugin.labels["ru"].sections["library"], "Biblioteka");

        assert!(store.install(&file, "not the hash").is_err());
        let info = store.install(&file, &seen.plugin.hash).unwrap();
        assert!(info.approved && !info.enabled);
        assert_eq!(store.list(), vec![info.clone()]);
        assert!(store.source(id).is_err(), "off: no code is handed out");
        assert!(store.access(id).is_err() && store.storage_read(id).is_err() && store.secret_get(id, "token").is_err());

        let on = store.set_enabled(id, true, &info.hash).unwrap();
        assert!(on.enabled);
        assert_eq!(store.source(id).unwrap().main, "1");
        assert_eq!(store.access(id).unwrap().hosts.len(), 1);

        let off = store.set_enabled(id, false, "").unwrap();
        assert!(!off.enabled && off.approved);
        assert!(store.source(id).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn files_changed_on_disk_stop_a_plugin_until_they_are_approved() {
        let (store, dir) = store("changed");
        let id = "org.example.changed";
        let file = package_file(&dir, "a.fpplugin", &manifest(id, "[]", false), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        store.install(&file, &hash).unwrap();
        store.set_enabled(id, true, &hash).unwrap();
        std::fs::write(store.root.join(id).join("main.js"), "2").unwrap();
        let listed = &store.list()[0];
        assert!(!listed.approved && !listed.enabled && listed.hash != hash);
        assert!(store.source(id).unwrap_err().contains("changed"));
        assert!(store.set_enabled(id, true, &hash).is_err(), "the old approval is not for these files");
        assert!(store.set_enabled(id, true, &listed.hash).unwrap().enabled);
        assert_eq!(store.source(id).unwrap().main, "2");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_folder_put_there_by_hand_is_listed_and_not_approved_and_a_broken_one_says_why() {
        let (store, dir) = store("byhand");
        let id = "org.example.byhand";
        std::fs::create_dir_all(store.root.join(id)).unwrap();
        std::fs::write(store.root.join(id).join("plugin.json"), manifest(id, "[]", false)).unwrap();
        std::fs::write(store.root.join(id).join("main.js"), "1").unwrap();
        std::fs::create_dir_all(store.root.join("misnamed")).unwrap();
        std::fs::write(store.root.join("misnamed").join("plugin.json"), manifest("org.example.other", "[]", false)).unwrap();
        std::fs::write(store.root.join("misnamed").join("main.js"), "1").unwrap();
        std::fs::create_dir_all(store.root.join("empty")).unwrap();
        std::fs::create_dir_all(store.root.join(".incoming-x-1")).unwrap();
        let list = store.list();
        assert_eq!(list.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["empty", "misnamed", id]);
        assert!(list[0].error.as_deref().unwrap().contains("plugin.json"));
        assert!(list[1].error.as_deref().unwrap().contains("carries its id"));
        assert!(list[2].error.is_none() && !list[2].approved && !list[2].enabled);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_update_keeps_the_switch_the_store_and_the_grants() {
        let (store, dir) = store("update");
        let id = "org.example.update";
        let v1 = package_file(&dir, "1.fpplugin", &manifest(id, "[]", true), "1");
        let h1 = store.inspect(&v1).unwrap().plugin.hash;
        store.install(&v1, &h1).unwrap();
        store.set_enabled(id, true, &h1).unwrap();
        store.storage_write(id, r#"{"a":1}"#).unwrap();
        assert_eq!(store.grant_origin(id, "http://192.168.1.20:8096/web/").unwrap(), ["http://192.168.1.20:8096"]);

        let v2 = package_file(&dir, "2.fpplugin", &manifest(id, r#"["api.example.com"]"#, true), "2");
        let seen = store.inspect(&v2).unwrap();
        assert_eq!(seen.installed.as_ref().unwrap().hash, h1);
        assert!(seen.installed.as_ref().unwrap().hosts.is_empty() && seen.plugin.hosts == ["api.example.com"]);
        let info = store.install(&v2, &seen.plugin.hash).unwrap();
        assert!(info.enabled && info.approved);
        assert_eq!(info.origins, ["http://192.168.1.20:8096"]);
        assert_eq!(store.storage_read(id).unwrap().as_deref(), Some(r#"{"a":1}"#));
        assert_eq!(store.source(id).unwrap().main, "2");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_address_is_granted_only_to_a_plugin_that_asked_for_the_viewers_and_only_so_many() {
        let (store, dir) = store("grant");
        let closed = "org.example.closed";
        let file = package_file(&dir, "a.fpplugin", &manifest(closed, "[]", false), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        store.install(&file, &hash).unwrap();
        assert!(store.grant_origin(closed, "http://192.168.1.20:8096").is_err(), "off");
        store.set_enabled(closed, true, &hash).unwrap();
        assert!(store.grant_origin(closed, "http://192.168.1.20:8096").unwrap_err().contains("did not ask"));

        let open = "org.example.open";
        let file = package_file(&dir, "b.fpplugin", &manifest(open, "[]", true), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        store.install(&file, &hash).unwrap();
        store.set_enabled(open, true, &hash).unwrap();
        assert!(store.grant_origin(open, "ftp://192.168.1.20").is_err());
        for n in 0..MAX_ORIGINS {
            store.grant_origin(open, &format!("http://192.168.1.{n}:8096")).unwrap();
        }
        assert_eq!(store.grant_origin(open, "http://192.168.1.0:8096").unwrap().len(), MAX_ORIGINS, "granted twice is granted once");
        assert!(store.grant_origin(open, "http://192.168.1.99:8096").is_err());
        assert_eq!(store.revoke_origin(open, "http://192.168.1.0:8096").unwrap().len(), MAX_ORIGINS - 1);
        assert_eq!(store.access(open).unwrap().origins.len(), MAX_ORIGINS - 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn removing_a_plugin_removes_everything_kept_for_it() {
        let (store, dir) = store("remove");
        let id = "org.example.remove";
        let file = package_file(&dir, "a.fpplugin", &manifest(id, "[]", true), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        store.install(&file, &hash).unwrap();
        store.set_enabled(id, true, &hash).unwrap();
        store.storage_write(id, "{}").unwrap();
        store.secret_set(id, "token", "s3").unwrap();
        assert_eq!(store.secret_get(id, "token").unwrap().as_deref(), Some("s3"));
        assert!(store.secret_set(id, "Bad Key", "x").is_err());
        assert!(store.storage_write(id, &" ".repeat(MAX_STORAGE + 1)).is_err());

        store.remove(id).unwrap();
        assert!(store.list().is_empty());
        assert!(!store.data.join(id).exists());
        assert_eq!(crate::credentials::get(&secret_store(id), "token").unwrap(), None);
        assert!(store.read(|s| s.plugins.is_empty()));
        store.remove(id).unwrap();
        assert!(store.remove("../escape").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_deleted_secret_is_forgotten_by_the_record() {
        let (store, dir) = store("secret");
        let id = "org.example.secret";
        let file = package_file(&dir, "a.fpplugin", &manifest(id, "[]", false), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        store.install(&file, &hash).unwrap();
        store.set_enabled(id, true, &hash).unwrap();
        store.secret_set(id, "token", "a").unwrap();
        store.secret_set(id, "token", "b").unwrap();
        assert_eq!(store.read(|s| s.plugins[id].secrets.clone()), ["token"]);
        store.secret_delete(id, "token").unwrap();
        assert_eq!(store.secret_get(id, "token").unwrap(), None);
        assert!(store.read(|s| s.plugins[id].secrets.is_empty()));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_build_says_what_it_decodes() {
        let found = capabilities();
        assert!(found.video.iter().any(|c| c == "h264"), "{:?}", found.video);
        assert!(found.audio.iter().any(|c| c == "aac"), "{:?}", found.audio);
        assert!(found.subtitle.iter().any(|c| c == "subrip" || c == "ass"), "{:?}", found.subtitle);
    }
}
