//! Plugins: packages of somebody else's code the viewer installs into the player, kept in the data
//! folder's `plugins/`, one folder each, named after the plugin's id.
//!
//! **Nothing in the player is written for a particular plugin.** The host knows a plugin by its
//! manifest (`manifest.rs`), keeps its package (`package.rs`), keeps what the viewer decided about it
//! (`state.rs`) and answers, for a plugin that is on, what its code cannot do for itself: two small
//! stores of its own (`values.rs`, under `plugin-data/<id>/`) and secrets in the system's store
//! (`credentials.rs`, under `plugin.<id>.<vault>`, one vault per installation). The code runs in a Skathi isolate the page makes: the host
//! hands it over as text and never executes it. Requests are the isolate's own `fetch`, granted from
//! [`access::Access::patterns`]; what the player fetches for a plugin, its pictures and its films, goes
//! through [`gate`].
//!
//! **A plugin that is off does nothing here either.** Every call but the list, the inspection of a
//! package, the switches and the removal asks the record first: no store, no secret, no cookies for a
//! plugin the viewer has not switched on, or one that did not declare the permission.
//!
//! **`state.json` is the truth and the folders follow it.** An installation, an update and a removal go
//! one way: the folder in place is set aside, the new one put there, the state saved, and then
//! `Store::settle` deletes what was set aside, or puts it back where the state was not saved. The same
//! step at the next change or the next start finishes or undoes a change the player was ended in. What a
//! removed plugin kept, its partition included, is named in the state (`State::leaving`) until it is
//! deleted, and nothing is installed or switched on under its id before that.
//!
//! **Developer mode** (`Store::dev_folder`): a plugin run from its author's folder, never copied, its
//! files the approved ones whatever they are, with plain HTTP and this machine among the hosts its
//! manifest may name. Choosing the folder is the consent.
pub mod access;
pub mod dev_links;
pub mod failure;
pub mod fetch;
pub mod gate;
pub mod github;
mod icon;
pub mod index;
pub mod remote;
mod disk;
pub(crate) mod kept_on_disk;
pub mod manifest;
pub mod package;
mod pin;
pub mod state;
pub mod values;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;

use manifest::{valid_id, Ask, Manifest, Permission, Section};
use package::{Package, Texts};
pub use state::Choice;
use state::{normal_fingerprint, normal_origin, private_origin, valid_secret_key, Leaving, Level, Record, Source, State, MAX_ADDRESSES, MAX_ORIGINS, MAX_SECRETS};
use values::Values;

const MAX_SECRET: usize = 2 * 1024;

/// Where plugins are kept. The installed player's is [`Store::of_app`]; a test has its own.
#[derive(Debug, Clone)]
pub struct Store {
    /// `<data>/plugins`: a folder per plugin, and `state.json`.
    pub root: PathBuf,
    /// `<data>/plugin-data`: a folder per plugin for what it stores, apart from its package so that
    /// an update replaces the one and keeps the other.
    pub data: PathBuf,
    /// Deletes the partition of a plugin's isolates, its cookies with it, or says why it could not.
    pub drop_partition: fn(&str) -> Result<(), String>,
}

/// A plugin as the settings list it: its manifest, and what the viewer decided.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub id: String,
    pub name: String,
    pub version: String,
    pub api: u32,
    pub author: String,
    pub description: String,
    pub hosts: Vec<String>,
    pub user_hosts: bool,
    pub media_hosts: Vec<String>,
    pub permissions: Vec<Asked>,
    pub sections: Vec<Section>,
    pub settings: bool,
    /// The plugin's own mark, the path data of a line glyph in a 24 by 24 box; null without one.
    pub glyph: Option<String>,
    /// Its coloured icon, a PNG as a data URL; null without one.
    pub icon: Option<String>,
    /// Its colour, `#rrggbb` in lower case; null without one.
    pub accent: Option<String>,
    /// The package's own words for its name, its description, its sections and its reasons, by language.
    pub labels: BTreeMap<String, Labels>,
    pub hash: String,
    pub enabled: bool,
    /// The viewer approved exactly these files, with everything their manifest names. False for a folder put
    /// there by hand, for one changed since, and for one approved in a player that did not show the viewer its
    /// `mediaHosts` ([`Record::agreed`]); always true in developer mode.
    pub approved: bool,
    pub origins: Vec<String>,
    /// For a granted name, the addresses of the viewer's network it may lead to, as origins in digits.
    pub addresses: BTreeMap<String, Vec<String>>,
    /// The certificates the viewer accepted, by `https` origin: SHA-256 fingerprints, 64 small hex digits.
    pub pins: BTreeMap<String, Vec<String>>,
    pub level: Level,
    /// Where it was installed from; null for a folder put there by hand and for a package not installed.
    pub source: Option<Source>,
    /// What the isolate's `net.fetch` is granted: the hosts and the granted addresses as URLPatterns, and no
    /// media host.
    pub fetch: Vec<String>,
    /// Why the folder is not a plugin that can run, in words; the other fields are then the folder's name.
    pub error: Option<String>,
}

/// A permission of the manifest, and whether the plugin has it now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Asked {
    #[serde(flatten)]
    pub ask: Ask,
    pub granted: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Labels {
    pub name: Option<String>,
    pub description: Option<String>,
    pub sections: BTreeMap<String, String>,
    /// By the key a permission's `reason` names.
    pub reasons: BTreeMap<String, String>,
}

/// A package looked at before it is installed: what it is, and what it would replace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub plugin: Info,
    pub installed: Option<Info>,
    /// What the sheet shows of the plugin it would replace, as one value ([`incumbent_of`]): handed
    /// back with the viewer's yes, and the installation refused if the record is another by then.
    pub incumbent: String,
}

/// The record under a package's id as the consent sheet showed it, as one value: what an update carries
/// over (the switch, the level, the optional permissions said yes to, the granted addresses and their
/// certificates) and which files it was given to. Another player on the same data folder can change
/// the record while the sheet is up, and an installation against the changed one would carry over
/// grants the viewer was never shown. The secrets' names are left out: they are no grant, and a running
/// plugin may keep a new one meanwhile.
fn incumbent_of(record: Option<&Record>) -> String {
    let Some(record) = record else { return "none".into() };
    let shown = Record { secrets: Vec::new(), ..record.clone() };
    let bytes = serde_json::to_vec(&shown).unwrap_or_default();
    ring::digest::digest(&ring::digest::SHA256, &bytes).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// The code of a plugin that is on, for the page to run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Code {
    pub main: String,
    pub locales: BTreeMap<String, Texts>,
    pub hash: String,
}

fn labels_of(locales: &BTreeMap<String, Texts>, manifest: &Manifest) -> BTreeMap<String, Labels> {
    locales
        .iter()
        .map(|(lang, texts)| {
            // A text of the manifest may itself be a key of the locales (`words.ts`): its words come under the usual key.
            let either = |canonical: &str, text: Option<&String>| texts.get(canonical).or_else(|| texts.get(text?)).cloned();
            let sections = manifest.sections.iter().filter_map(|s| Some((s.id.clone(), either(&format!("section.{}", s.id), Some(&s.title))?))).collect();
            let reasons = manifest.permissions.iter().filter_map(|p| p.reason.as_ref()).filter_map(|key| Some((key.clone(), texts.get(key)?.clone()))).collect();
            let (name, description) = (either("manifest.name", Some(&manifest.name)), either("manifest.description", Some(&manifest.description)));
            (lang.clone(), Labels { name, description, sections, reasons })
        })
        .collect()
}

fn info_of(package: &Package, record: Option<&Record>) -> Info {
    let m = &package.manifest;
    let hash = package.hash();
    let approved = record.is_some_and(|r| r.agreed(m, &hash));
    // What was granted says nothing of files nobody approved.
    let granted = record.filter(|_| approved);
    Info {
        id: m.id.clone(),
        name: m.name.clone(),
        version: m.version.clone(),
        api: m.api,
        author: m.author.clone(),
        description: m.description.clone(),
        hosts: m.hosts.clone(),
        user_hosts: m.user_hosts,
        media_hosts: m.media_hosts.clone(),
        permissions: m.permissions.iter().map(|ask| Asked { ask: ask.clone(), granted: granted.is_some_and(|r| r.may(ask.name)) }).collect(),
        sections: m.sections.clone(),
        settings: m.settings,
        glyph: (!m.glyph.is_empty()).then(|| m.glyph.clone()),
        icon: (!m.icon.is_empty()).then(|| m.icon.clone()),
        accent: (!m.accent.is_empty()).then(|| m.accent.clone()),
        labels: labels_of(&package.locales(), m),
        enabled: approved && record.is_some_and(|r| r.enabled),
        approved,
        origins: record.map(|r| r.origins.clone()).unwrap_or_default(),
        addresses: record.map(|r| r.addresses.clone()).unwrap_or_default(),
        pins: record.map(|r| r.pins.clone()).unwrap_or_default(),
        level: record.map(|r| r.level).unwrap_or_default(),
        source: record.and_then(|r| r.source.clone()),
        fetch: granted.map(|r| r.access().patterns()).unwrap_or_default(),
        hash,
        error: None,
    }
}

/// One change at a time, whichever store it is for: a test's stores take turns with the same lock.
/// Never held over the system's secret store, which can wait on a prompt.
static LOCK: Mutex<()> = Mutex::new(());

fn locked() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// How long a change waits for another player on the same data folder (a second copy opened with
/// `open -n`, a development build sharing the folder) to finish its own: a read and a write of the
/// state, a package written, a partition dropped. One held longer is a process stopped while it holds
/// it, and the change is refused (`Kind::Locked`) instead of waited for with nothing able to end the wait.
const STATE_WAIT: Duration = Duration::from_secs(5);

/// A change's turn: this process's [`LOCK`], then the lock between processes on `.state.lock` beside
/// the state, both held until it is dropped. [`LOCK`] comes first, so a thread of this process never
/// waits on the file for another of its own.
struct Turn {
    _across: std::fs::File,
    _held: MutexGuard<'static, ()>,
}

/// A cleaning begun ([`Store::begin_cleaning`]): the removal it is of, and how dropping the partition went.
struct Cleaning {
    leaving: Leaving,
    partition: Result<(), String>,
}

/// One writer of plugins' secrets at a time, so that what a removal deletes is all there is and is not
/// a later plugin's. Taken before [`LOCK`], never while it is held.
fn secrets_turn() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(|e| e.into_inner())
}

/// What developer mode asks of [`Store::dev_link`]: a folder the viewer just said yes to, or a new build of one already running.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum DevLink {
    Accept,
    Reload,
}

impl Store {
    pub fn of_app() -> Store {
        let data = crate::commands::data_dir();
        Store { root: data.join("plugins"), data: data.join("plugin-data"), drop_partition: crate::plugins_module::drop_partition }
    }

    fn state_file(&self) -> PathBuf {
        self.root.join("state.json")
    }

    /// The turn to read the state and write it back ([`Turn`]): without the lock between processes,
    /// another player's save between this one's read and its write would be lost to it (a revoked
    /// address back, a plugin switched off on again), and its half-done change taken for one to undo.
    fn turn(&self) -> Result<Turn, String> {
        let held = locked();
        let path = self.root.join(".state.lock");
        // Only a wait that ran out is another player's doing; a folder or a lock file that cannot be made,
        // opened or locked is the disk's, which trying again does not change.
        let unlocked = |e: std::io::Error| -> String {
            let kind = if e.kind() == std::io::ErrorKind::WouldBlock { failure::Kind::Locked } else { failure::Kind::Unwritable };
            failure::Failure::new(kind, format!("the plugins' state cannot be locked: {e}")).into()
        };
        std::fs::create_dir_all(&self.root).map_err(unlocked)?;
        let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&path).map_err(unlocked)?;
        disk::lock_within(&file, STATE_WAIT).map_err(unlocked)?;
        Ok(Turn { _across: file, _held: held })
    }

    /// An error where it cannot be read now: nobody may act, and nobody is taken for removed.
    fn state(&self) -> Result<State, String> {
        let _held = locked();
        State::peek(&self.state_file())
    }

    /// Every plugin with a record or a folder here, for deciding what else may go: an error where
    /// either cannot be read, and a folder counts because a broken state begins empty.
    pub fn ids(&self) -> Result<BTreeSet<String>, String> {
        let _held = locked();
        let mut ids: BTreeSet<String> = State::peek(&self.state_file())?.plugins.into_keys().collect();
        match std::fs::read_dir(&self.root) {
            Ok(entries) => {
                for entry in entries {
                    ids.insert(entry.map_err(|e| e.to_string())?.file_name().to_string_lossy().into_owned());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
        Ok(ids)
    }

    /// The one way the state and the folders change. Saving the state is what makes a change; one that
    /// failed at any step before leaves both as they were.
    fn change<R>(&self, f: impl FnOnce(&mut State) -> Result<R, String>) -> Result<R, String> {
        let _turn = self.turn()?;
        let before = State::load(&self.state_file())?;
        self.settle(&before);
        let mut state = before.clone();
        let done = f(&mut state).and_then(|out| state.save(&self.state_file()).map(|()| out));
        self.settle(if done.is_ok() { &state } else { &before });
        done
    }

    /// Makes the folders what `state` says. What a change set aside is deleted where the state is of
    /// after it: the approved files are in its place, or its plugin is removed (`State::leaving`).
    /// Otherwise it goes back, and what the change put there goes: also a folder no record is of, and
    /// the empty one that says nothing was there. One that cannot be put back or read now stays for
    /// the next time.
    fn settle(&self, state: &State) {
        for (id, aside) in disk::asides(&self.root) {
            let dir = self.root.join(&id);
            let record = state.plugins.get(&id).filter(|r| r.dev().is_none());
            let approved = |dir: &Path| record.is_some_and(|r| Package::read_dir(dir, false).is_ok_and(|p| p.hash() == r.approved));
            let saved = if record.is_some() { approved(&dir) } else { state.leaving.contains_key(&id) };
            if saved {
                let _ = std::fs::remove_dir_all(aside);
            } else if record.is_none() || !dir.exists() || approved(&aside) {
                let _ = disk::discard(&dir);
                if disk::rename(&aside, &dir).is_ok() {
                    // Goes only while it is empty.
                    let _ = std::fs::remove_dir(&dir);
                }
            }
        }
        for entry in std::fs::read_dir(&self.root).into_iter().flatten().flatten() {
            if entry.file_name().to_string_lossy().starts_with(disk::INCOMING) {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }

    /// At the start of a run: what the last one left half done. The deletion of secrets may wait on the
    /// system's prompt, so it has a thread of its own.
    pub fn tidy(&self) {
        let state = {
            // Never another player's change half done: what it set aside would be put back.
            let Ok(_turn) = self.turn() else { return };
            let Ok(state) = State::load(&self.state_file()) else { return };
            self.settle(&state);
            state
        };
        disk::sweep(&self.data);
        if !state.leaving.is_empty() {
            let store = self.clone();
            std::thread::spawn(move || state.leaving.keys().for_each(|id| store.clean(id).unwrap_or_else(|e| eprintln!("[plugins] {e}"))));
        }
    }

    /// Deletes what a removed plugin kept. Nothing to do for an id nobody was removed under.
    fn clean(&self, id: &str) -> Result<(), String> {
        let _turn = secrets_turn();
        match self.begin_cleaning(id)? {
            Some(cleaning) => self.finish_cleaning(id, cleaning),
            None => Ok(()),
        }
    }

    /// The part of a cleaning that goes by the id, inside one turn: the removal the state names now
    /// (its generation is the cleaner's from here on), its partition, its package, its data. No plugin
    /// is installed under an id that is `leaving`, so nothing deleted here is a later one's, whichever
    /// player cleans and however late (another may have finished this removal already).
    fn begin_cleaning(&self, id: &str) -> Result<Option<Cleaning>, String> {
        let failed = |e: String| format!("what the removed plugin {id} kept is not deleted yet: {e}");
        let _turn = self.turn()?;
        let Some(leaving) = State::load(&self.state_file())?.leaving.remove(id) else { return Ok(None) };
        let partition = (self.drop_partition)(id);
        // The package as well, where it could not be deleted at once: without the id in
        // `leaving` it would be one to put back.
        for (_, aside) in disk::asides(&self.root).into_iter().filter(|(of, _)| of == id) {
            std::fs::remove_dir_all(aside).map_err(|e| failed(e.to_string()))?;
        }
        disk::set_aside(&self.data.join(id)).map_err(|e| failed(e.to_string()))?;
        // Moved aside is not deleted: this id's data, also what an earlier try moved aside, must be
        // gone before the removal is acknowledged, or the next plugin under the id is installed beside it.
        for (_, aside) in disk::asides(&self.data).into_iter().filter(|(of, _)| of == id) {
            std::fs::remove_dir_all(aside).map_err(|e| failed(e.to_string()))?;
        }
        disk::sweep(&self.data);
        // The pictures kept for its pages, by the removed installation's vault: a later one under the id has another.
        kept_on_disk::player().drop_vault(leaving.vault).map_err(|e| failed(e.to_string()))?;
        Ok(Some(Cleaning { leaving, partition }))
    }

    /// The keychain's part, outside the turn (it can wait on the system's prompt), and the record. Each
    /// secret is deleted only while the state, read in a turn just before, still names the very removal
    /// the cleaning began on, and the record goes only if it still does: a cleaner that stalled and
    /// comes back after another player finished this removal, installed under the id and removed that
    /// plugin too, leaves the later removal's record, and its secrets, to the later removal's cleaner.
    fn finish_cleaning(&self, id: &str, cleaning: Cleaning) -> Result<(), String> {
        let failed = |e: String| format!("what the removed plugin {id} kept is not deleted yet: {e}");
        let generation = cleaning.leaving.generation;
        let ours = |state: &State| state.leaving.get(id).is_some_and(|l| l.generation == generation);
        for key in &cleaning.leaving.secrets {
            {
                let _turn = self.turn()?;
                if !ours(&State::load(&self.state_file())?) {
                    return Ok(());
                }
            }
            Self::delete_left(id, &cleaning.leaving, key).map_err(failed)?;
        }
        cleaning.partition.map_err(failed)?;
        self.change(|s| {
            if ours(s) {
                s.leaving.remove(id);
            }
            Ok(())
        })
    }

    /// One secret of a removal, from the removed installation's own vault: a successor under the id has
    /// another, so this deletes nothing of its, however long after the check above it runs and in
    /// whichever process (`secrets_turn` is this process's alone).
    fn delete_left(id: &str, leaving: &Leaving, key: &str) -> Result<(), String> {
        crate::credentials::delete(&secret_store(id, leaving.vault), key)
    }

    /// Inside the change that puts a plugin here, after it was found to be the one the sheet allowed
    /// (`state` is read in the same turn): a new one finds neither stores nor a partition, also where
    /// the state that knew of an old one was lost. A record owns what is kept under the id; a folder
    /// without one owns nothing of it. Read in the same turn as the write, no other player can have
    /// installed the id in between, so nothing deleted here is a successor's.
    fn make_room(&self, id: &str, state: &State) -> Result<(), String> {
        if state.plugins.contains_key(id) {
            return Ok(());
        }
        disk::set_aside(&self.data.join(id)).map_err(|e| format!("what an earlier plugin {id} kept is not deleted yet: {e}"))?;
        disk::sweep(&self.data);
        (self.drop_partition)(id).map_err(|e| format!("the cookies of an earlier plugin {id} are not deleted yet: {e}"))
    }

    /// Deletes the partition of a plugin that is not here (no record, no folder), asked in the turn that
    /// deletes it: an installation under the id between a sweep's first look and this keeps its own.
    pub fn drop_orphan_partition(&self, id: &str) -> Result<(), String> {
        let dir = self.dir_of(id)?;
        let _turn = self.turn()?;
        if State::load(&self.state_file())?.plugins.contains_key(id) || dir.exists() {
            return Ok(());
        }
        (self.drop_partition)(id)
    }

    fn dir_of(&self, id: &str) -> Result<PathBuf, String> {
        // The id becomes a path and the name of a keychain service: nothing but a checked id gets that far.
        valid_id(id).then(|| self.root.join(id)).ok_or_else(|| format!("not a plugin id: {id}"))
    }

    /// The package a record is of: the author's folder in developer mode, its own folder otherwise.
    fn package(&self, id: &str, record: Option<&Record>) -> Result<Package, String> {
        let dir = self.dir_of(id)?;
        let dev = record.and_then(Record::dev);
        let package = Package::read_dir(dev.unwrap_or(&dir), dev.is_some())?;
        if package.manifest.id != id {
            return Err(format!("the folder is for {id} and its plugin is {}: a plugin's folder carries its id", package.manifest.id));
        }
        Ok(package)
    }

    /// The record of a plugin that may act now.
    fn active(&self, id: &str) -> Result<Record, String> {
        allowed(&self.state()?, id, None)
    }

    /// What a film of the plugin's may reach now, the plugin switched on or not: a film goes on when its
    /// plugin is switched off under it. Nothing for one that was removed.
    fn film_access(&self, id: &str) -> Result<access::Access, String> {
        self.state()?.plugins.get(id).map(Record::access).ok_or_else(|| format!("the plugin {id} is not here"))
    }

    /// What the player may load for a plugin that is on, its pictures and its films: an error for one it
    /// loads nothing for. The answer is [`access::Access::player_may_load`]'s to give, never the script's.
    pub fn load_access(&self, id: &str) -> Result<access::Access, String> {
        let record = self.active(id)?;
        if record.loads() { Ok(record.access()) } else { Err(format!("the plugin {id} has no permission \"net\" and no media hosts")) }
    }

    /// Every folder of the plugins folder, a plugin or not (one that cannot be read is listed with
    /// the reason, so a viewer who put it there sees why nothing came of it), and every plugin with a
    /// record, whose folder may be elsewhere (developer mode) or gone: it can still be removed. An error
    /// where the state or the folder cannot be read now, which says nothing of any plugin.
    pub fn list(&self) -> Result<Vec<Info>, String> {
        let _held = locked();
        let state = State::peek(&self.state_file())?;
        let mut names: BTreeSet<String> = state.plugins.keys().cloned().collect();
        match std::fs::read_dir(&self.root) {
            Ok(entries) => names.extend(entries.flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().into_owned())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("reading the plugins' folder: {e}")),
        }
        Ok(names.iter().filter(|n| !n.starts_with('.')).map(|name| self.info(name, state.plugins.get(name))).collect())
    }

    fn info(&self, name: &str, record: Option<&Record>) -> Info {
        match self.package(name, record) {
            Ok(package) => info_of(&package, record),
            Err(error) => Info { id: name.into(), name: name.into(), source: record.and_then(|r| r.source.clone()), error: Some(error), ..Info::default() },
        }
    }

    /// The plugin a package with this id would replace, with what it would take over: its switch, its
    /// store, its addresses. Those were given to the approved files, so where others stand in their
    /// place, or none, a package is not installed over the record until the viewer removes it.
    fn installed(&self, id: &str, state: &State) -> Result<Option<Info>, String> {
        let Some(record) = state.plugins.get(id) else { return Ok(None) };
        let info = self.info(id, Some(record));
        // By the files alone: one whose media hosts were never shown is updated like any other, and its
        // sheet, finding it not approved, shows everything the new package asks for.
        if info.approved || (info.error.is_none() && info.hash == record.approved) { Ok(Some(info)) } else { Err(format!("the files of the installed {id} are gone or changed: remove it first")) }
    }

    /// A package at `path` (a `.fpplugin` file or a folder), read and not installed. One older than the
    /// plugin installed under its id is refused here already, before the viewer is asked.
    pub fn inspect(&self, path: &Path) -> Result<Inspection, String> {
        let package = Package::read(path)?;
        let id = &package.manifest.id;
        let state = self.state()?;
        let installed = self.installed(id, &state)?;
        not_older(installed.as_ref(), &package)?;
        // What is asked about is this package: whether the one installed was approved says nothing of it.
        Ok(Inspection { plugin: info_of(&package, None), installed, incumbent: incumbent_of(state.plugins.get(id)) })
    }

    /// Installs the package at `path`, which must still be the one the viewer was shown (`hash`,
    /// from [`Store::inspect`]), over the record the sheet showed (`incumbent`, from the same
    /// inspection: [`failure::Kind::Changed`] if it is another now). Installing is approving: the sheet they confirmed named its hosts
    /// and its permissions. A new plugin is installed switched off unless the sheet's answer was to switch it on
    /// too (`choice.on`), in the same change, so nothing put under the id since is ever switched on by it; an update keeps the switch, the
    /// level, the store and the granted addresses; the sheet's switches of optional permissions
    /// (`choice`) are saved with the approval. It takes the place of one in developer mode.
    pub fn install(&self, path: &Path, hash: &str, incumbent: &str, choice: &Choice) -> Result<Info, String> {
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        self.put(path, hash, incumbent, choice, Source::File { name }, true)
    }

    /// Installs a package the player downloaded for a link or from the catalog ([`fetch`]), as
    /// [`Store::install`] does, with where it came from and the sheet's switches (`choice`) in the same
    /// change. Never over a plugin in developer mode: a link any web page can aim at does not replace
    /// the folder somebody is writing a plugin in.
    pub fn install_fetched(&self, path: &Path, hash: &str, incumbent: &str, choice: &Choice, source: Source) -> Result<Info, String> {
        self.put(path, hash, incumbent, choice, source, false)
    }

    fn put(&self, path: &Path, hash: &str, incumbent: &str, choice: &Choice, source: Source, over_dev: bool) -> Result<Info, String> {
        let package = Package::read(path)?;
        if package.hash() != hash {
            return Err("the package changed since it was looked at".into());
        }
        speaks(&package.manifest)?;
        let id = &package.manifest.id;
        let dir = self.dir_of(id)?;
        // Nothing one removed under its id kept is left.
        self.clean(id)?;
        let record = self.change(|s| {
            nothing_left(s, id)?;
            if !over_dev && s.plugins.get(id).and_then(Record::dev).is_some() {
                return Err(format!("the plugin {id} runs from a developer's folder: a link does not replace it"));
            }
            // The sheet's yes was to replacing the record it showed, with what that record carried over.
            if incumbent_of(s.plugins.get(id)) != incumbent {
                let detail = format!("the installed {id} changed while its sheet was up: the viewer is asked again");
                return Err(failure::Failure::new(failure::Kind::Changed { id: id.clone() }, detail).into());
            }
            not_older(self.installed(id, s)?.as_ref(), &package)?;
            self.make_room(id, s)?;
            package.write_to(&dir)?;
            let new = !s.plugins.contains_key(id);
            s.approve(&package.manifest, hash, choice);
            let record = s.plugins.entry(id.clone()).or_default();
            record.enabled = if new { choice.on } else { record.enabled && record.dev().is_none() };
            record.source = Some(source);
            Ok(record.clone())
        })?;
        Ok(info_of(&package, Some(&record)))
    }

    /// The sheet's record for a test that is not about it: the one under the package's id now.
    #[cfg(test)]
    pub(crate) fn incumbent_now(&self, path: &Path) -> String {
        let id = Package::read(path).map(|p| p.manifest.id).unwrap_or_default();
        self.state().map(|s| incumbent_of(s.plugins.get(&id))).unwrap_or_default()
    }

    /// [`Store::install`] over the record as it is now, for a test that is not about the sheet's record.
    #[cfg(test)]
    pub(crate) fn install_now(&self, path: &Path, hash: &str, choice: &Choice) -> Result<Info, String> {
        self.install(path, hash, &self.incumbent_now(path), choice)
    }

    /// [`Store::install_fetched`] the same way.
    #[cfg(test)]
    pub(crate) fn install_fetched_now(&self, path: &Path, hash: &str, choice: &Choice, source: Source) -> Result<Info, String> {
        self.install_fetched(path, hash, &self.incumbent_now(path), choice, source)
    }

    /// Developer mode's registrations (`dev_links`), each with what this player's record says of that plugin
    /// and that very folder. A state that cannot be read is an error, and nothing is done with them.
    pub fn dev_links(&self) -> Result<Vec<dev_links::Link>, String> {
        let state = self.state()?;
        Ok(dev_links::read(&dev_links::dir(), |id, path| match state.plugins.get(id) {
            Some(record) if record.dev() == Some(path) => if record.enabled { dev_links::Known::On } else { dev_links::Known::Off },
            _ => dev_links::Known::No,
        }))
    }

    /// Runs a plugin from its author's folder, switched on. Called again for the same folder it
    /// reads the manifest again. Refused for a plugin that is installed or runs from another folder: its
    /// store, its cookies and its secrets would be handed to other files under the same name.
    pub fn dev_folder(&self, path: &Path) -> Result<Info, String> {
        self.dev_folder_as(path, None)
    }

    /// [`Store::dev_folder`] for developer mode's registration of `id` (`dev_links`): refused when the folder
    /// now holds another plugin. `Accept` (the viewer's yes) is refused over any record of `id`: the question
    /// was asked of a plugin with none, and one made since was decided elsewhere. `Reload` is a new build loaded with no question, so it is refused too unless,
    /// in the same turn that writes, the record runs `id` from this very folder and is switched on: a plugin the
    /// viewer switched off or removed meanwhile is not brought back by a build.
    pub fn dev_link(&self, path: &Path, id: &str, how: DevLink) -> Result<Info, String> {
        self.dev_folder_as(path, Some((id, how)))
    }

    fn dev_folder_as(&self, path: &Path, expected: Option<(&str, DevLink)>) -> Result<Info, String> {
        let path = disk::canonical(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let package = Package::read_dir(&path, true)?;
        speaks(&package.manifest)?;
        let id = package.manifest.id.clone();
        if let Some((wanted, _)) = expected {
            if wanted != id {
                return Err(format!("the folder now holds the plugin {id}, not {wanted}"));
            }
        }
        let dir = self.dir_of(&id)?;
        self.clean(&id)?;
        let record = self.change(|s| {
            nothing_left(s, &id)?;
            match expected {
                Some((_, DevLink::Reload)) if !s.plugins.get(&id).is_some_and(|r| r.enabled && r.dev() == Some(path.as_path())) => {
                    return Err(format!("the plugin {id} no longer runs from this folder, switched on"));
                }
                // The question was put for a plugin with no record: one made meanwhile (another player, a switch
                // turned off there) is not overruled by a yes to something else.
                Some((_, DevLink::Accept)) if s.plugins.contains_key(&id) => {
                    return Err(format!("the plugin {id} changed while you were deciding: start again"));
                }
                _ => {}
            }
            if dir.exists() || s.plugins.get(&id).is_some_and(|r| r.dev().is_none()) {
                return Err(format!("the plugin {id} is installed: remove it to run it from a folder"));
            }
            if s.plugins.get(&id).and_then(Record::dev).is_some_and(|from| from != path) {
                return Err(format!("the plugin {id} runs from another folder: remove it to run it from this one"));
            }
            self.make_room(&id, s)?;
            s.approve(&package.manifest, &package.hash(), &Choice::default());
            let record = s.plugins.entry(id).or_default();
            record.enabled = true;
            record.source = Some(Source::Dev { path });
            Ok(record.clone())
        })?;
        Ok(info_of(&package, Some(&record)))
    }

    /// Switches a plugin on or off. On, `hash` is the package the viewer agreed to: the files on
    /// disk must still be it, and it becomes the approved one (a folder put there by hand is
    /// approved here, by the same sheet an installation shows), with that sheet's switches of optional
    /// permissions (`choice`) in the same record: an approval never stands without them. Off ignores it.
    pub fn set_enabled(&self, id: &str, on: bool, hash: &str, choice: &Choice) -> Result<Info, String> {
        if !on {
            // Off whatever became of the files: a package that cannot be read is still switched off.
            let dir = self.dir_of(id)?;
            let record = self.change(|s| {
                if let Some(record) = s.plugins.get_mut(id) {
                    record.enabled = false;
                }
                Ok(s.plugins.get(id).cloned())
            })?;
            return if record.is_some() || dir.exists() { Ok(self.info(id, record.as_ref())) } else { Err("no such plugin".into()) };
        }
        self.clean(id)?;
        let (package, record) = self.change(|s| {
            nothing_left(s, id)?;
            // Read here, after what an earlier change left half done was put right: that may take files away.
            let package = self.package(id, s.plugins.get(id))?;
            speaks(&package.manifest)?;
            if package.hash() != hash && s.plugins.get(id).and_then(Record::dev).is_none() {
                return Err("the plugin's files changed since they were looked at".into());
            }
            // A folder put there by hand owns nothing kept under its id (a state that was lost may have
            // known an earlier plugin's store): the same room an installation makes.
            self.make_room(id, s)?;
            s.approve(&package.manifest, &package.hash(), choice);
            let record = s.plugins.entry(id.to_string()).or_default();
            record.enabled = true;
            let record = record.clone();
            Ok((package, record))
        })?;
        Ok(info_of(&package, Some(&record)))
    }

    /// The level the plugin's next isolate runs at.
    pub fn set_level(&self, id: &str, level: Level) -> Result<(), String> {
        self.change(|s| {
            s.plugins.get_mut(id).ok_or("no such plugin")?.level = level;
            Ok(())
        })
    }

    /// The viewer's answer about a permission the plugin marked optional: in the settings, or on the
    /// sheet they installed it with, when it is still off. Of approved files, on or off.
    pub fn set_permission(&self, id: &str, permission: Permission, on: bool) -> Result<(), String> {
        let package = self.package(id, self.state()?.plugins.get(id))?;
        self.change(|s| {
            nothing_left(s, id)?;
            let record = s.plugins.get(id).filter(|r| !r.approved.is_empty()).ok_or_else(|| format!("the plugin {id} is not approved"))?;
            if record.dev().is_none() && package.hash() != record.approved {
                return Err("the plugin's files changed since they were approved".into());
            }
            if !package.manifest.permissions.iter().any(|p| p.name == permission && p.optional) {
                return Err("the plugin does not ask for this as an optional permission".into());
            }
            let held = &mut s.plugins.get_mut(id).ok_or("no such plugin")?.permissions;
            held.retain(|p| *p != permission);
            if on {
                held.push(permission);
            }
            Ok(())
        })
    }

    /// Removes a plugin and everything kept for it: its package (never an author's folder), its
    /// stores, its secrets, its partition, what was granted to it. May block on the system's secret store.
    ///
    /// A package that is held (on Windows, a file open in it) keeps the plugin whole, to be removed
    /// again. What it kept does not: that is tried again at the next start, and before anything is
    /// installed under its id.
    pub fn remove(&self, id: &str) -> Result<(), String> {
        let dir = self.dir_of(id)?;
        // A folder put there by hand where a plugin was removed: with that removal still named in the
        // state, one that fails here would pass for done, and its files would go.
        self.clean(id)?;
        self.change(|s| {
            nothing_left(s, id)?;
            disk::set_aside(&dir).map_err(|e| format!("removing the plugin: {e}"))?;
            // A removal of its own (`nothing_left` found no earlier one): a cleaner still on an earlier
            // removal acknowledges nothing of this, and its secrets stay in this installation's vault.
            let (secrets, vault) = s.plugins.remove(id).map(|r| (r.secrets, r.vault)).unwrap_or_default();
            s.leaving.insert(id.to_string(), Leaving::new(secrets, vault));
            Ok(())
        })?;
        gate::forget(id);
        // What was found of its films' sound, kept under their references.
        crate::intro::forget_references(&format!("plugin://{id}/"));
        self.clean(id).unwrap_or_else(|e| eprintln!("[plugins] {e}"));
        Ok(())
    }

    /// The code to run: only for a plugin that is on, and only while its files are the approved
    /// ones. In developer mode the files as they are now, whose manifest becomes the record.
    pub fn source(&self, id: &str) -> Result<Code, String> {
        let record = self.active(id)?;
        let package = self.package(id, Some(&record))?;
        let hash = package.hash();
        if hash != record.approved || record.media_hosts != package.manifest.media_hosts {
            if record.dev().is_none() {
                return Err("the plugin's files changed since they were approved, or name media hosts nobody was shown".into());
            }
            speaks(&package.manifest)?;
            self.change(|s| {
                // Still the developer's folder these files were read from, as approved when they were:
                // another player may have replaced it with a package meanwhile, whose approval this
                // reading must not overwrite.
                let now = allowed(s, id, None)?;
                if now.dev() != record.dev() || now.approved != record.approved {
                    let detail = format!("the plugin {id} changed while its files were read");
                    return Err(failure::Failure::new(failure::Kind::Changed { id: id.to_string() }, detail).into());
                }
                s.approve(&package.manifest, &hash, &Choice::default());
                Ok(())
            })?;
        }
        Ok(Code { main: package.script().to_string(), locales: package.locales(), hash })
    }

    /// Lets a plugin reach an address the viewer gave it. The page asks the viewer first, in the
    /// player's own words; here only a plugin whose approved manifest says `userHosts` is granted any.
    /// `addresses`: for a name, the addresses of the viewer's network they were shown it leads to (each in
    /// digits, a public one refused), added to those it was allowed before; the newest are kept.
    pub fn grant_origin(&self, id: &str, address: &str, addresses: &[String]) -> Result<Vec<String>, String> {
        let origin = normal_origin(address)?;
        let name = reqwest::Url::parse(&origin).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        let digits = name.trim_start_matches('[').trim_end_matches(']').parse::<std::net::IpAddr>().is_ok();
        if digits && !addresses.is_empty() {
            return Err("an address in digits leads to no other".into());
        }
        let found = addresses.iter().map(|a| private_origin(&origin, a)).collect::<Result<Vec<_>, _>>()?;
        self.change(|s| {
            allowed(s, id, Some(Permission::Net))?;
            let record = s.plugins.get_mut(id).ok_or("no such plugin")?;
            if !record.user_hosts {
                return Err("this plugin did not ask for addresses of the viewer's".into());
            }
            if !record.origins.contains(&origin) {
                if record.origins.len() >= MAX_ORIGINS {
                    return Err(format!("no more than {MAX_ORIGINS} addresses for a plugin"));
                }
                record.origins.push(origin.clone());
            }
            if !found.is_empty() {
                let kept = record.addresses.entry(origin.clone()).or_default();
                kept.retain(|a| !found.contains(a));
                kept.extend(found.iter().cloned());
                let over = kept.len().saturating_sub(MAX_ADDRESSES);
                kept.drain(..over);
                prune_pins(record);
            }
            Ok(record.origins.clone())
        })
    }

    pub fn revoke_origin(&self, id: &str, origin: &str) -> Result<Vec<String>, String> {
        self.change(|s| {
            let record = s.plugins.get_mut(id).ok_or("no such plugin")?;
            record.origins.retain(|o| o != origin);
            record.addresses.remove(origin);
            prune_pins(record);
            Ok(record.origins.clone())
        })
    }

    /// The certificate the viewer accepted for an `https` origin they granted, in place of any accepted before.
    pub fn pin_origin(&self, id: &str, origin: &str, fingerprint: &str) -> Result<(), String> {
        let origin = normal_origin(origin)?;
        let fingerprint = normal_fingerprint(fingerprint)?;
        if !origin.starts_with("https://") {
            return Err("a certificate is accepted for an https address only".into());
        }
        self.change(|s| {
            allowed(s, id, Some(Permission::Net))?;
            let record = s.plugins.get_mut(id).ok_or("no such plugin")?;
            if !record.access().origins.contains(&origin) {
                return Err("a certificate is accepted only for an address the viewer granted".into());
            }
            record.pins.insert(origin, vec![fingerprint]);
            Ok(())
        })
    }

    /// What a name resolves to that is an address of a private network, in digits: what the viewer is shown,
    /// and asked about, before the name is allowed to lead there. Nothing for an address in digits.
    pub fn private_addresses(origin: &str) -> Result<Vec<String>, String> {
        use std::net::ToSocketAddrs;
        let url = reqwest::Url::parse(&normal_origin(origin)?).map_err(|e| e.to_string())?;
        let host = url.host_str().unwrap_or_default();
        if host.trim_start_matches('[').trim_end_matches(']').parse::<std::net::IpAddr>().is_ok() {
            return Ok(Vec::new());
        }
        let port = url.port_or_known_default().unwrap_or(443);
        let found = (host, port).to_socket_addrs().map_err(|_| format!("{host} was not found"))?;
        let mut out: Vec<String> = Vec::new();
        for a in found.filter(|a| !gate::public_address(a.ip())) {
            let ip = a.ip().to_canonical().to_string();
            if !out.contains(&ip) {
                out.push(ip);
            }
        }
        out.truncate(MAX_ADDRESSES);
        Ok(out)
    }

    /// Whether the player may load `address` for the plugin, and so whether a film's cookies are looked up for
    /// it: those its jar holds for that very host, and no other server's (`film_cookies`).
    pub fn player_may_load(&self, id: &str, address: &str) -> Result<(), String> {
        let url = reqwest::Url::parse(address).map_err(|e| format!("not an address: {e}"))?;
        self.load_access(id)?.player_may_load(&url).map(|_| ())
    }

    /// Reads or changes one of the plugin's stores, the record asked in the same turn ([`Store::turn`],
    /// between processes too): a plugin removed meanwhile, by this player or another on the folder,
    /// does not get its folder back, and two players setting different keys both keep theirs — a
    /// store is read and written back whole. A read takes the turn as well, since reading a broken
    /// store puts it aside.
    fn values<R>(&self, who: Who, synced: bool, change: bool, f: impl FnOnce(&mut Values) -> Result<R, String>) -> Result<R, String> {
        let _turn = self.turn()?;
        let id = who.id;
        who.allowed(&State::load(&self.state_file())?, Some(if synced { Permission::StorageSynced } else { Permission::Storage }))?;
        self.dir_of(id)?;
        let dir = self.data.join(id);
        let mut values = Values::load(&dir, synced)?;
        let out = f(&mut values)?;
        if change {
            values.save(&dir)?;
        }
        Ok(out)
    }

    pub fn store_get<'a>(&self, who: impl Into<Who<'a>>, synced: bool, key: &str) -> Result<Option<String>, String> {
        self.values(who.into(), synced, false, |v| Ok(v.get(key).map(str::to_string)))
    }

    pub fn store_set<'a>(&self, who: impl Into<Who<'a>>, synced: bool, key: &str, value: String) -> Result<(), String> {
        self.values(who.into(), synced, true, |v| v.set(key, value))
    }

    pub fn store_remove<'a>(&self, who: impl Into<Who<'a>>, synced: bool, key: &str) -> Result<(), String> {
        self.values(who.into(), synced, true, |v| {
            v.remove(key);
            Ok(())
        })
    }

    pub fn store_all<'a>(&self, who: impl Into<Who<'a>>, synced: bool) -> Result<BTreeMap<String, String>, String> {
        self.values(who.into(), synced, false, |v| Ok(v.all().into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()))
    }

    /// A secret of the plugin's, from the system's store. May block (a keychain prompt).
    pub fn secret_get<'a>(&self, who: impl Into<Who<'a>>, key: &str) -> Result<Option<String>, String> {
        let who = who.into();
        let id = who.id;
        check_secret_key(key)?;
        // One the record does not name is not asked for: the keychain is slow, and may prompt.
        let record = who.allowed(&self.state()?, Some(Permission::Secrets))?;
        if !record.secrets.iter().any(|k| k == key) {
            return Ok(None);
        }
        crate::credentials::get(&secret_store(id, record.vault), key)
    }

    pub fn secret_set<'a>(&self, who: impl Into<Who<'a>>, key: &str, value: &str) -> Result<(), String> {
        let who = who.into();
        let id = who.id;
        check_secret_key(key)?;
        if value.len() > MAX_SECRET {
            return Err(format!("a secret holds {} KiB", MAX_SECRET / 1024));
        }
        // The name is recorded first: a secret the record does not know would outlive the plugin. A
        // removal from here on waits for its turn and finds the secret under that name.
        let _turn = secrets_turn();
        let (new, vault) = self.change(|s| {
            who.allowed(s, Some(Permission::Secrets))?;
            let record = s.plugins.get_mut(id).ok_or("no such plugin")?;
            let new = !record.secrets.iter().any(|k| k == key);
            if new {
                if record.secrets.len() >= MAX_SECRETS {
                    return Err(format!("no more than {MAX_SECRETS} secrets for a plugin"));
                }
                record.secrets.push(key.to_string());
            }
            Ok((new, record.vault))
        })?;
        let store = secret_store(id, vault);
        let kept = crate::credentials::set(&store, key, value);
        // The name of one that was not kept takes no place, once nothing is known to be under it.
        if kept.is_err() && new && crate::credentials::delete(&store, key).is_ok() {
            self.forget_secret(id, vault, key)?;
        }
        // Another player on the folder may have removed the plugin, and finished cleaning its vault,
        // while this write waited on the keychain: `secrets_turn` is this process's alone. The secret
        // would then be in a vault no record names any more, so the writer deletes it itself.
        if kept.is_ok() && !self.state()?.plugins.get(id).is_some_and(|r| r.vault == vault) {
            crate::credentials::delete(&store, key)?;
            return Err(format!("the plugin {id} was removed while its secret was written"));
        }
        kept
    }

    pub fn secret_remove<'a>(&self, who: impl Into<Who<'a>>, key: &str) -> Result<(), String> {
        let who = who.into();
        let id = who.id;
        check_secret_key(key)?;
        let _turn = secrets_turn();
        let vault = who.allowed(&self.state()?, Some(Permission::Secrets))?.vault;
        crate::credentials::delete(&secret_store(id, vault), key)?;
        self.forget_secret(id, vault, key)
    }

    /// Takes a secret's name out of the record, only while the record is still the installation whose
    /// vault the secret was deleted from: a successor under the id keeps the names of its own.
    fn forget_secret(&self, id: &str, vault: u64, key: &str) -> Result<(), String> {
        self.change(|s| {
            if let Some(record) = s.plugins.get_mut(id).filter(|r| r.vault == vault) {
                record.secrets.retain(|k| k != key);
            }
            Ok(())
        })
    }
}

/// Who a plugin's native call comes from: the plugin, and the files its isolate was started with.
///
/// The page names an isolate `<id>#<hash>` (`instanceName`, `grants.ts`), the hash being the approved
/// files it runs, and Skathi hands that name to every call. An update can replace the files while another
/// player on the same data folder still runs the old ones: its isolate's calls name the old hash, and are
/// refused by the successor's record ([`Who::allowed`], in the same reading as the call's own check), so
/// the old code never acts under a record — a permission, a secret — approved for other files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Who<'a> {
    pub id: &'a str,
    /// None only in a test that is not about it; a caller from an isolate always has it.
    files: Option<&'a str>,
}

impl<'a> Who<'a> {
    /// The isolate's name as the page gives it; one without the files' hash is refused.
    pub fn instance(name: &'a str) -> Result<Who<'a>, String> {
        match name.rsplit_once('#') {
            Some((id, files)) if !id.is_empty() && !files.is_empty() => Ok(Who { id, files: Some(files) }),
            _ => Err(format!("the isolate {name} does not say which files it runs")),
        }
    }

    /// The record, as [`allowed`] gives it, and only while it approves the files this isolate runs.
    fn allowed(&self, state: &State, permission: Option<Permission>) -> Result<Record, String> {
        let record = allowed(state, self.id, permission)?;
        match self.files {
            Some(files) if files != record.approved => Err(format!("the plugin {} was replaced while this copy of it ran: its calls are refused", self.id)),
            _ => Ok(record),
        }
    }
}

#[cfg(test)]
impl<'a> From<&'a str> for Who<'a> {
    fn from(id: &'a str) -> Who<'a> {
        Who { id, files: None }
    }
}

/// The record of a plugin that is on and approved and, with `permission`, has it.
fn allowed(state: &State, id: &str, permission: Option<Permission>) -> Result<Record, String> {
    let record = state.active(id).ok_or_else(|| format!("the plugin {id} is not on"))?;
    match permission {
        Some(p) if !record.may(p) => Err(format!("the plugin {id} has no permission {}", serde_json::to_string(&p).unwrap_or_default())),
        _ => Ok(record.clone()),
    }
}

/// A package is never installed over a later version of its plugin, by any way in: an older one may
/// have a hole the later one closed, and a link or a file that puts it back would reopen it. Going back
/// is removing the plugin and installing the older one, which the viewer does on purpose. Refused as a
/// kind of its own ([`failure::Kind::Older`]) by every way in, a file included: the viewer is owed which
/// versions, and what to do, in their language.
fn not_older(installed: Option<&Info>, package: &Package) -> Result<(), String> {
    let Some(installed) = installed else { return Ok(()) };
    let (Ok(have), Ok(new)) = (semver::Version::parse(&installed.version), semver::Version::parse(&package.manifest.version)) else { return Ok(()) };
    // By precedence: build metadata says nothing of which is later (`1.0.0+a` is not older than `1.0.0+z`).
    if new.cmp_precedence(&have).is_lt() {
        let manifest = &package.manifest;
        let kind = failure::Kind::Older { id: manifest.id.clone(), version: manifest.version.clone(), installed: installed.version.clone() };
        let detail = format!("{} {} is older than the {} installed: remove the plugin first to go back to it", manifest.id, manifest.version, installed.version);
        return Err(failure::Failure::new(kind, detail).into());
    }
    Ok(())
}

/// Keeps the certificates of the origins still granted, directly or as an address a granted name leads
/// to, and only those: an address two names share keeps its pin while either is granted, and one that
/// left the record (revoked, or pushed out of a name's last [`MAX_ADDRESSES`]) does not come back pinned
/// with it, without the viewer being asked again.
fn prune_pins(record: &mut Record) {
    let granted: BTreeSet<String> = record.origins.iter().cloned().chain(record.addresses.values().flatten().cloned()).collect();
    record.pins.retain(|o, _| granted.contains(o));
}

/// Nothing a removed plugin of this id kept is still here, for the next one to find.
fn nothing_left(state: &State, id: &str) -> Result<(), String> {
    if state.leaving.contains_key(id) { Err(format!("the plugin {id} is being removed")) } else { Ok(()) }
}

fn speaks(manifest: &Manifest) -> Result<(), String> {
    (manifest.api <= manifest::API).then_some(()).ok_or_else(|| format!("the plugin is written for API {}, this player speaks {}", manifest.api, manifest::API))
}

fn check_secret_key(key: &str) -> Result<(), String> {
    valid_secret_key(key).then_some(()).ok_or_else(|| format!("not a secret's name: {key}"))
}

/// The part of the system's service name a plugin's secrets are filed under (`credentials.rs`): the id
/// and the installation's vault ([`Record::vault`]), so no two installations under one id share one.
/// Vault 0 is a record of before vaults, whose secrets are under the id alone.
fn secret_store(id: &str, vault: u64) -> String {
    if vault == 0 { format!("plugin.{id}") } else { format!("plugin.{id}.{vault:016x}") }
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

    const ALL: &str = r#"[{"name":"net"},{"name":"storage","reason":"why.storage"},{"name":"storage.synced"},{"name":"secrets"}]"#;

    pub(super) fn manifest(id: &str, hosts: &str, user_hosts: bool, permissions: &str) -> String {
        format!(
            r#"{{"id":"{id}","name":"Shelf","version":"1.0.0","api":1,"hosts":{hosts},"userHosts":{user_hosts},"permissions":{permissions},"sections":[{{"id":"library","title":"Library"}}]}}"#
        )
    }

    pub(super) fn store(tag: &str) -> (Store, PathBuf) {
        let dir = temp_dir(tag);
        (Store { root: dir.join("plugins"), data: dir.join("plugin-data"), drop_partition: |_| Ok(()) }, dir)
    }

    pub(super) fn package_file(dir: &Path, name: &str, manifest: &str, script: &str) -> PathBuf {
        let file = dir.join(name);
        let texts = br#"{"manifest.name":"Polka","section.library":"Biblioteka","why.storage":"Dlya polki"}"#;
        std::fs::write(&file, zip_of(&[("plugin.json", manifest.as_bytes()), ("main.js", script.as_bytes()), ("locales/ru.json", texts)])).unwrap();
        file
    }

    /// Installed and switched on.
    pub(super) fn running(store: &Store, dir: &Path, id: &str, user_hosts: bool, permissions: &str) -> String {
        let hosts = if permissions.contains("\"net\"") { r#"["api.example.com"]"# } else { "[]" };
        let file = package_file(dir, &format!("{id}.fpplugin"), &manifest(id, hosts, user_hosts, permissions), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        store.set_enabled(id, true, &hash, &Choice::default()).unwrap();
        hash
    }

    #[test]
    fn a_state_of_a_later_version_runs_nothing_and_removes_nothing() {
        static DROPPED: Mutex<Vec<String>> = Mutex::new(Vec::new());
        let (store, dir) = store("later");
        let store = Store {
            drop_partition: |id| {
                DROPPED.lock().unwrap().push(id.to_string());
                Ok(())
            },
            ..store
        };
        let id = "org.example.later";
        running(&store, &dir, id, false, ALL);
        store.store_set(id, false, "a", "1".into()).unwrap();
        let file = store.state_file();
        // A later version installed one from a kind of source this one does not know, and was removed for this one.
        let mut text = std::fs::read_to_string(&file).unwrap();
        text = text.replacen(r#""plugins": {"#, r#""plugins": {"org.example.other": {"enabled": true, "approved": "abc", "source": {"kind": "later"}}, "#, 1);
        text = text.replacen(r#""leaving": {}"#, r#""leaving": {"org.example.gone": ["token"]}"#, 1);
        std::fs::write(&file, &text).unwrap();
        std::fs::create_dir_all(store.root.join("org.example.other")).unwrap();
        // The installation made room for the plugin; only what comes after counts.
        DROPPED.lock().unwrap().clear();
        store.tidy();
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(store.list().unwrap_err().contains("later version"));
        assert!(store.ids().is_err() && store.source(id).is_err() && store.store_get(id, false, "a").is_err());
        assert!(store.set_enabled(id, false, "", &Choice::default()).is_err() && store.remove(id).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text, "kept as it was");
        assert!(store.root.join(id).exists() && store.root.join("org.example.other").exists() && store.data.join(id).exists());
        assert!(DROPPED.lock().unwrap().is_empty(), "no partition was deleted");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_text_of_the_manifest_that_is_a_key_brings_its_words() {
        let m: Manifest = serde_json::from_str(r#"{"id":"org.example.keys","name":"app.title","description":"app.about","version":"1.0.0","api":1,"permissions":[],"sections":[{"id":"library","title":"nav.library"}]}"#).unwrap();
        let ru: Texts = [("app.title", "Polka"), ("app.about", "O polke"), ("nav.library", "Biblioteka")].map(|(k, v)| (k.to_string(), v.to_string())).into();
        let en: Texts = [("manifest.name", "Shelf"), ("app.title", "not this")].map(|(k, v)| (k.to_string(), v.to_string())).into();
        let labels = labels_of(&[("ru".to_string(), ru), ("en".to_string(), en)].into(), &m);
        assert_eq!((labels["ru"].name.as_deref(), labels["ru"].description.as_deref(), labels["ru"].sections["library"].as_str()), (Some("Polka"), Some("O polke"), "Biblioteka"));
        assert_eq!((labels["en"].name.as_deref(), labels["en"].description.as_deref()), (Some("Shelf"), None), "the usual key first");
    }

    #[test]
    fn a_package_is_installed_off_and_runs_only_once_switched_on() {
        let (store, dir) = store("install");
        let id = "org.example.install";
        let file = package_file(&dir, "a.fpplugin", &manifest(id, r#"["api.example.com"]"#, true, ALL), "1");
        let seen = store.inspect(&file).unwrap();
        assert!(seen.installed.is_none() && !seen.plugin.approved && !seen.plugin.enabled && seen.plugin.fetch.is_empty());
        assert!(seen.plugin.permissions.iter().all(|p| !p.granted));
        let ru = &seen.plugin.labels["ru"];
        assert_eq!((ru.name.as_deref(), ru.sections["library"].as_str(), ru.reasons["why.storage"].as_str()), (Some("Polka"), "Biblioteka", "Dlya polki"));

        assert!(store.install_now(&file, "not the hash", &Choice::default()).is_err());
        let info = store.install_now(&file, &seen.plugin.hash, &Choice::default()).unwrap();
        assert!(info.approved && !info.enabled);
        assert_eq!(info.source, Some(Source::File { name: "a.fpplugin".into() }));
        assert_eq!(info.fetch, ["https://api.example.com/*"]);
        assert_eq!(store.list().unwrap(), vec![info.clone()]);
        assert!(store.source(id).is_err(), "off: no code is handed out");
        assert!(store.store_get(id, false, "a").is_err() && store.store_set(id, true, "a", "1".into()).is_err());
        assert!(store.secret_get(id, "token").is_err() && store.secret_set(id, "token", "x").is_err());
        assert!(store.player_may_load(id, "https://api.example.com/").is_err());

        let on = store.set_enabled(id, true, &info.hash, &Choice::default()).unwrap();
        assert!(on.enabled && on.permissions.iter().all(|p| p.granted));
        assert_eq!(store.source(id).unwrap().main, "1");
        assert!(store.player_may_load(id, "https://api.example.com/stream").is_ok());
        assert!(store.player_may_load(id, "https://example.com/").is_err());

        let off = store.set_enabled(id, false, "", &Choice::default()).unwrap();
        assert!(!off.enabled && off.approved);
        assert!(store.source(id).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_version_is_older_by_precedence_and_build_metadata_is_not_a_version() {
        let (store, dir) = store("older");
        let id = "org.example.older";
        let at = |name: &str, version: &str| package_file(&dir, name, &manifest(id, "[]", false, "[]").replace("1.0.0", version), "1");
        let first = at("a.fpplugin", "1.0.0-beta.10+z");
        store.install_now(&first, &store.inspect(&first).unwrap().plugin.hash, &Choice::default()).unwrap();
        assert!(store.inspect(&at("b.fpplugin", "1.0.0-beta.9")).is_err(), "beta.9 comes before beta.10");
        let same = at("c.fpplugin", "1.0.0-beta.10+a");
        let hash = store.inspect(&same).expect("the same precedence is not older").plugin.hash;
        store.install_now(&same, &hash, &Choice::default()).unwrap();
        assert!(store.inspect(&at("d.fpplugin", "1.0.0")).is_ok());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn what_was_not_declared_is_refused() {
        let (store, dir) = store("declared");
        let none = "org.example.none";
        running(&store, &dir, none, false, "[]");
        for refused in [
            store.store_get(none, false, "a").map(|_| ()),
            store.store_all(none, true).map(|_| ()),
            store.store_set(none, false, "a", "1".into()),
            store.store_remove(none, true, "a"),
            store.secret_get(none, "a").map(|_| ()),
            store.secret_set(none, "a", "1"),
            store.secret_remove(none, "a"),
            store.player_may_load(none, "https://api.example.com/"),
            store.grant_origin(none, "http://192.168.1.20", &[]).map(|_| ()),
        ] {
            assert!(refused.unwrap_err().contains("no permission"));
        }
        assert!(!store.data.join(none).exists());
        let local = "org.example.local";
        running(&store, &dir, local, false, r#"[{"name":"storage"}]"#);
        store.store_set(local, false, "a", "1".into()).unwrap();
        assert!(store.store_set(local, true, "a", "1".into()).is_err(), "the synced store is its own permission");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_plugin_approved_where_its_media_hosts_were_not_shown_is_asked_about_again() {
        let (store, dir) = store("media-shown");
        let id = "org.example.media";
        let text = |version: &str| format!(
            r#"{{"id":"{id}","name":"Shelf","version":"{version}","api":1,"mediaHosts":["cdn.example.com"],"permissions":[{{"name":"player.open"}}]}}"#
        );
        let file = package_file(&dir, "a.fpplugin", &text("1.0.0"), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        store.set_enabled(id, true, &hash, &Choice::default()).unwrap();
        assert!(store.player_may_load(id, "https://cdn.example.com/a").is_ok());
        assert!(store.player_may_load(id, "https://api.example.com/a").is_err());
        // An older player saved the state without the field.
        store.change(|s| { s.plugins.get_mut(id).unwrap().media_hosts.clear(); Ok(()) }).unwrap();
        assert!(!store.list().unwrap()[0].approved);
        assert!(store.source(id).is_err() && store.player_may_load(id, "https://cdn.example.com/a").is_err());
        // It is updated like any other, and agreed to by the switch.
        let next = package_file(&dir, "b.fpplugin", &text("1.1.0"), "2");
        assert!(store.inspect(&next).unwrap().installed.is_some_and(|i| !i.approved));
        assert!(store.set_enabled(id, true, &hash, &Choice::default()).unwrap().approved);
        assert!(store.source(id).is_ok() && store.player_may_load(id, "https://cdn.example.com/a").is_ok());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_optional_permission_waits_for_the_viewer() {
        let (store, dir) = store("optional");
        let id = "org.example.optional";
        let hash = running(&store, &dir, id, false, r#"[{"name":"storage"},{"name":"secrets","optional":true}]"#);
        assert!(store.secret_set(id, "token", "x").is_err());
        store.set_permission(id, Permission::Secrets, true).unwrap();
        store.secret_set(id, "token", "x").unwrap();
        assert!(store.list().unwrap()[0].permissions.iter().all(|p| p.granted));
        store.set_permission(id, Permission::Secrets, false).unwrap();
        assert!(store.secret_get(id, "token").is_err());
        assert!(store.set_permission(id, Permission::Storage, false).is_err(), "a required one is not switched");
        assert!(store.set_permission(id, Permission::Playback, true).is_err(), "nor one it never named");
        // Given on the sheet of its installation, while it is still off.
        store.set_enabled(id, false, &hash, &Choice::default()).unwrap();
        store.set_permission(id, Permission::Secrets, true).unwrap();
        assert!(store.list().unwrap()[0].permissions.iter().all(|p| p.granted));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_permission_the_sheet_withholds_is_never_approved_with_the_files() {
        let (store, dir) = store("withheld");
        let id = "org.example.withheld";
        let permissions = r#"[{"name":"storage"},{"name":"secrets","optional":true}]"#;
        running(&store, &dir, id, false, permissions);
        store.set_permission(id, Permission::Secrets, true).unwrap();
        // Changed files are asked about again; the sheet takes the permission back, and the switch is saved with it.
        std::fs::write(store.root.join(id).join("main.js"), "2").unwrap();
        let hash = store.list().unwrap()[0].hash.clone();
        let refuse = Choice { give: vec![], refuse: vec![Permission::Secrets], on: false };
        let on = store.set_enabled(id, true, &hash, &refuse).unwrap();
        assert!(on.enabled && on.approved && on.permissions.iter().any(|p| p.ask.name == Permission::Secrets && !p.granted));
        assert!(store.secret_set(id, "token", "x").is_err());
        // An update's sheet likewise, in the one call that approves it.
        let v2 = package_file(&dir, "v2.fpplugin", &manifest(id, "[]", false, permissions), "3");
        let seen = store.inspect(&v2).unwrap().plugin.hash;
        let info = store.install_now(&v2, &seen, &Choice { give: vec![Permission::Secrets], refuse: vec![], on: false }).unwrap();
        assert!(info.permissions.iter().all(|p| p.granted));
        let info = store.install_now(&v2, &seen, &refuse).unwrap();
        assert!(info.enabled && !info.permissions.iter().all(|p| p.granted));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_new_plugin_is_on_only_by_the_sheets_answer_and_an_update_keeps_its_switch() {
        let (store, dir) = store("switched");
        let id = "org.example.switched";
        let on = Choice { on: true, ..Choice::default() };
        let v1 = package_file(&dir, "v1.fpplugin", &manifest(id, "[]", false, r#"[{"name":"storage"}]"#), "1");
        let seen = store.inspect(&v1).unwrap().plugin.hash;
        // Left off, and an update's yes does not switch it on, whatever came with it.
        assert!(!store.install_now(&v1, &seen, &Choice::default()).unwrap().enabled);
        let v2 = package_file(&dir, "v2.fpplugin", &manifest(id, "[]", false, r#"[{"name":"storage"}]"#), "2");
        let newer = store.inspect(&v2).unwrap().plugin.hash;
        assert!(!store.install_now(&v2, &newer, &on).unwrap().enabled);
        store.remove(id).unwrap();
        // "Install and switch on": saved with the installation.
        let info = store.install_now(&v1, &seen, &on).unwrap();
        assert!(info.enabled && info.approved && store.list().unwrap()[0].enabled);
        assert!(store.install_now(&v2, &newer, &Choice::default()).unwrap().enabled);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn files_changed_on_disk_stop_a_plugin_until_they_are_approved() {
        let (store, dir) = store("changed");
        let id = "org.example.changed";
        let hash = running(&store, &dir, id, false, ALL);
        std::fs::write(store.root.join(id).join("main.js"), "2").unwrap();
        let listed = &store.list().unwrap()[0];
        assert!(!listed.approved && !listed.enabled && listed.hash != hash && listed.fetch.is_empty());
        assert!(store.source(id).unwrap_err().contains("changed"));
        assert!(store.set_enabled(id, true, &hash, &Choice::default()).is_err(), "the old approval is not for these files");
        assert!(store.set_enabled(id, true, &listed.hash, &Choice::default()).unwrap().enabled);
        assert_eq!(store.source(id).unwrap().main, "2");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn what_may_go_is_decided_by_records_and_folders_and_by_neither_when_the_state_is_unreadable() {
        let (store, root) = store("ids");
        assert!(store.ids().unwrap().is_empty());
        std::fs::create_dir_all(store.root.join("org.example.shelf")).unwrap();
        std::fs::write(store.state_file(), "{ not json").unwrap();
        assert!(store.ids().unwrap().contains("org.example.shelf"));
        // Only read: the broken file stays for a writer to put aside under the turn.
        assert!(store.state_file().is_file());
        // A folder where the file should be: an error on every system, and not "nothing is here".
        std::fs::remove_file(store.state_file()).unwrap();
        std::fs::create_dir_all(store.state_file()).unwrap();
        assert!(store.ids().is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_folder_put_there_by_hand_is_listed_and_not_approved_and_a_broken_one_says_why() {
        let (store, dir) = store("byhand");
        let id = "org.example.byhand";
        for (folder, of) in [(id, id), ("misnamed", "org.example.other")] {
            std::fs::create_dir_all(store.root.join(folder)).unwrap();
            std::fs::write(store.root.join(folder).join("plugin.json"), manifest(of, "[]", false, "[]")).unwrap();
            std::fs::write(store.root.join(folder).join("main.js"), "1").unwrap();
        }
        std::fs::create_dir_all(store.root.join("empty")).unwrap();
        std::fs::create_dir_all(store.root.join(".incoming-x-1")).unwrap();
        let list = store.list().unwrap();
        assert_eq!(list.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["empty", "misnamed", id]);
        assert!(list[0].error.as_deref().unwrap().contains("plugin.json"));
        assert!(list[1].error.as_deref().unwrap().contains("carries its id"));
        assert!(list[2].error.is_none() && !list[2].approved && !list[2].enabled && list[2].source.is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_update_keeps_the_switch_the_level_the_stores_and_the_grants() {
        let (store, dir) = store("update");
        let id = "org.example.update";
        let h1 = running(&store, &dir, id, true, ALL);
        store.store_set(id, false, "a", "1".into()).unwrap();
        store.store_set(id, true, "a", "2".into()).unwrap();
        store.set_level(id, Level::Process).unwrap();
        assert_eq!(store.grant_origin(id, "http://192.168.1.20:8420/web/", &[]).unwrap(), ["http://192.168.1.20:8420"]);

        let v2 = package_file(&dir, "2.fpplugin", &manifest(id, r#"["api.example.com","*.example.net"]"#, true, ALL), "2");
        let seen = store.inspect(&v2).unwrap();
        assert_eq!(seen.installed.as_ref().unwrap().hash, h1);
        assert_eq!(seen.plugin.hosts.len(), 2);
        let info = store.install_now(&v2, &seen.plugin.hash, &Choice::default()).unwrap();
        assert!(info.enabled && info.approved);
        assert_eq!(info.level, Level::Process);
        assert_eq!(info.fetch, ["https://api.example.com/*", "https://*.example.net/*", "http://192.168.1.20:8420/*"]);
        assert_eq!(store.store_get(id, false, "a").unwrap().as_deref(), Some("1"));
        assert_eq!(store.store_all(id, true).unwrap()["a"], "2");
        assert_eq!(store.source(id).unwrap().main, "2");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_update_carries_over_only_the_record_its_sheet_showed() {
        let (store, dir) = store("incumbent");
        let id = "org.example.incumbent";
        running(&store, &dir, id, true, ALL);
        let v2 = package_file(&dir, "2.fpplugin", &manifest(id, "[]", true, ALL), "2");
        let seen = store.inspect(&v2).unwrap();
        assert!(seen.installed.as_ref().unwrap().origins.is_empty(), "the sheet shows no granted address");
        // Another player on the same data folder grants an address while this player's sheet is up.
        let other = store.clone();
        other.grant_origin(id, "http://192.168.1.20:8420/", &[]).unwrap();
        let changed = store.install(&v2, &seen.plugin.hash, &seen.incumbent, &Choice::default()).unwrap_err();
        assert_eq!(changed, failure::Failure::new(failure::Kind::Changed { id: id.into() }, "").wire());
        assert_eq!(store.source(id).unwrap().main, "1", "nothing installed");
        // Asked again, the sheet shows the grant, and the yes to it installs.
        let again = store.inspect(&v2).unwrap();
        assert_eq!(again.installed.as_ref().unwrap().origins, ["http://192.168.1.20:8420"]);
        let info = store.install(&v2, &again.plugin.hash, &again.incumbent, &Choice::default()).unwrap();
        assert_eq!(info.origins, ["http://192.168.1.20:8420"]);

        // A plugin new to the sheet that another player installs meanwhile is an update the sheet never showed.
        let fresh = "org.example.incumbent.fresh";
        let mine = package_file(&dir, "fresh-2.fpplugin", &manifest(fresh, r#"["api.example.com"]"#, false, ALL), "2");
        let seen = store.inspect(&mine).unwrap();
        assert!(seen.installed.is_none());
        running(&other, &dir, fresh, false, ALL);
        let source = Source::Catalog { url: "https://plugins.example.com/fresh.fpplugin".into() };
        let changed = store.install_fetched(&mine, &seen.plugin.hash, &seen.incumbent, &Choice::default(), source).unwrap_err();
        assert_eq!(changed, failure::Failure::new(failure::Kind::Changed { id: fresh.into() }, "").wire());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The lock a second player on the same data folder takes: another handle on the same file, as
    /// another process would have.
    fn other_players_lock(store: &Store, wait: Duration) -> Option<std::fs::File> {
        let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(store.root.join(".state.lock")).unwrap();
        disk::lock_within(&file, wait).ok().map(|()| file)
    }

    #[test]
    fn a_change_waits_for_another_player_on_the_folder_and_reads_what_it_saved() {
        let (store, dir) = store("across");
        let id = "org.example.across";
        running(&store, &dir, id, true, ALL);
        store.grant_origin(id, "http://192.168.1.20:8420/", &[]).unwrap();
        let other = store.clone();
        // Another player holds the state, and its change is not saved yet: this one waits for it.
        let held = other_players_lock(&store, Duration::ZERO).expect("nobody holds it");
        let (done, answer) = std::sync::mpsc::channel();
        let mine = store.clone();
        let waiting = std::thread::spawn(move || done.send(mine.set_level(id, Level::Process)).unwrap());
        assert!(answer.recv_timeout(Duration::from_millis(300)).is_err(), "the change waits for the other player");
        // What the other player saves meanwhile (the address revoked) is what this change starts from.
        let mut theirs = State::load(&other.state_file()).unwrap();
        theirs.plugins.get_mut(id).unwrap().origins.clear();
        theirs.save(&other.state_file()).unwrap();
        drop(held);
        answer.recv_timeout(STATE_WAIT).unwrap().unwrap();
        waiting.join().unwrap();
        let now = &store.state().unwrap().plugins[id];
        assert_eq!(now.level, Level::Process);
        assert!(now.origins.is_empty(), "the revoked address does not come back");

        // One that holds it past the wait refuses the change, which writes nothing.
        let held = other_players_lock(&store, Duration::ZERO).unwrap();
        let refused = store.set_level(id, Level::Vm).unwrap_err();
        assert_eq!(refused, failure::Failure::new(failure::Kind::Locked, "").wire());
        drop(held);
        assert_eq!(store.state().unwrap().plugins[id].level, Level::Process);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_lock_file_that_cannot_be_opened_is_the_disk_not_another_player() {
        let (store, dir) = store("unwritable");
        let id = "org.example.unwritable";
        running(&store, &dir, id, true, ALL);
        // Something that is not a file where the lock goes: no other player holds anything.
        let lock = store.root.join(".state.lock");
        let _ = std::fs::remove_file(&lock);
        std::fs::create_dir(&lock).unwrap();
        assert_eq!(store.state().unwrap().plugins[id].level, Level::Vm);
        let refused = store.set_level(id, Level::Process).unwrap_err();
        assert_eq!(refused, failure::Failure::new(failure::Kind::Unwritable, "").wire());
        assert_eq!(store.state().unwrap().plugins[id].level, Level::Vm, "nothing was changed");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_late_cleaner_deletes_nothing_of_a_plugin_installed_under_the_id_since() {
        // Another player, at the moment this one drops the removed plugin's partition: it finishes the
        // removal and installs a successor under the id, with something kept, if the state lets it.
        static ROOT: Mutex<Option<(PathBuf, PathBuf)>> = Mutex::new(None);
        static SUCCEEDED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        fn other_player(id: &str) -> Result<(), String> {
            let Some((root, data)) = ROOT.lock().unwrap().take() else { return Ok(()) };
            let probe = Store { root, data, drop_partition: |_| Ok(()) };
            if let Some(_held) = other_players_lock(&probe, Duration::from_millis(100)) {
                let mut state = State::load(&probe.state_file()).unwrap();
                state.leaving.remove(id);
                state.plugins.insert(id.to_string(), Record { approved: "successor".into(), ..Record::default() });
                state.save(&probe.state_file()).unwrap();
                std::fs::create_dir_all(probe.data.join(id)).unwrap();
                std::fs::write(probe.data.join(id).join("kept"), "successor").unwrap();
                SUCCEEDED.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            Ok(())
        }
        let (store, dir) = store("late-cleaner");
        let store = Store { drop_partition: other_player, ..store };
        let id = "org.example.late";
        let file = package_file(&dir, "late.fpplugin", &manifest(id, "[]", false, "[]"), "1");
        let seen = store.inspect(&file).unwrap();
        // Removed earlier, what it kept not deleted yet.
        let mut state = State::load(&store.state_file()).unwrap();
        state.leaving.insert(id.to_string(), Leaving::default());
        state.save(&store.state_file()).unwrap();
        std::fs::create_dir_all(store.data.join(id)).unwrap();
        *ROOT.lock().unwrap() = Some((store.root.clone(), store.data.clone()));
        let _ = store.install(&file, &seen.plugin.hash, &seen.incumbent, &Choice::default());
        // The cleaning held the state while it deleted by the id: the other player could not install.
        assert!(!SUCCEEDED.load(std::sync::atomic::Ordering::SeqCst), "the other player installed while the id was being cleaned");
        assert!(store.state().unwrap().leaving.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_copy_still_running_replaced_files_acts_under_nothing_approved_for_the_new_ones() {
        let (store, dir) = store("instance");
        let id = "org.example.instance";
        let old = running(&store, &dir, id, false, r#"[{"name":"storage"}]"#);
        let old_name = format!("{id}#{old}");
        let before = Who::instance(&old_name).unwrap();
        store.store_set(before, false, "a", "1".into()).unwrap();
        // Another player updates it to files that also keep secrets; this one's isolate still runs the old.
        let file = package_file(&dir, "next.fpplugin", &manifest(id, "[]", false, r#"[{"name":"storage"},{"name":"secrets"}]"#), "2");
        let new = store.inspect(&file).unwrap().plugin.hash;
        store.install_now(&file, &new, &Choice::default()).unwrap();
        assert!(store.state().unwrap().plugins[id].enabled, "an update keeps its switch");
        // The old code's calls name the old files: refused, the secret the update granted included.
        assert!(store.store_get(before, false, "a").unwrap_err().contains("replaced"));
        assert!(store.secret_set(before, "token", "x").unwrap_err().contains("replaced"));
        assert!(store.state().unwrap().plugins[id].secrets.is_empty());
        // The new files' isolate has what was kept and what was granted.
        let new_name = format!("{id}#{new}");
        let after = Who::instance(&new_name).unwrap();
        assert_eq!(store.store_get(after, false, "a").unwrap().as_deref(), Some("1"));
        store.secret_set(after, "token", "x").unwrap();
        // A name that does not say which files it runs is refused before anything is read.
        assert!(Who::instance(id).is_err() && Who::instance(&format!("{id}#")).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_cleaner_past_its_check_deletes_nothing_of_a_successor_whose_secret_has_the_same_name() {
        // A cleaner of another player passed its last check (its removal still `leaving`) and waits on
        // the keychain; meanwhile the removal is finished, a successor installed and its secret kept.
        let (store, dir) = store("vault");
        let id = "org.example.vault";
        let hash = running(&store, &dir, id, false, ALL);
        let file = dir.join(format!("{id}.fpplugin"));
        store.secret_set(id, "token", crate::credentials::STUCK).unwrap();
        store.remove(id).unwrap();
        let stale = store.begin_cleaning(id).unwrap().unwrap();
        crate::credentials::set(&secret_store(id, stale.leaving.vault), "token", "first").unwrap();
        store.clean(id).unwrap();
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        store.set_enabled(id, true, &hash, &Choice::default()).unwrap();
        store.secret_set(id, "token", "successor").unwrap();
        let successor = store.state().unwrap().plugins[id].vault;
        assert_ne!(successor, stale.leaving.vault, "each installation its own vault");
        assert_ne!(successor, 0);
        // The keychain answers the stale cleaner's delete now.
        Store::delete_left(id, &stale.leaving, "token").unwrap();
        assert_eq!(store.secret_get(id, "token").unwrap().as_deref(), Some("successor"));
        // An update keeps the vault, so the secrets stay the plugin's.
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        assert_eq!(store.state().unwrap().plugins[id].vault, successor);
        assert_eq!(store.secret_get(id, "token").unwrap().as_deref(), Some("successor"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_stalled_cleaner_finishes_only_the_removal_it_began_on() {
        let (store, dir) = store("generation");
        let id = "org.example.generation";
        let hash = running(&store, &dir, id, false, ALL);
        let file = dir.join(format!("{id}.fpplugin"));
        // Removed, its secret not deleted yet (the system's store did not let go of it).
        store.secret_set(id, "token", crate::credentials::STUCK).unwrap();
        store.remove(id).unwrap();
        let vault = store.state().unwrap().leaving[id].vault;
        crate::credentials::set(&secret_store(id, vault), "token", "first").unwrap();
        // Two cleaners begin on that removal and stall, as on a keychain prompt; a third finishes it.
        let first = store.begin_cleaning(id).unwrap().unwrap();
        let second = store.begin_cleaning(id).unwrap().unwrap();
        let generation = first.leaving.generation;
        store.clean(id).unwrap();
        assert!(store.state().unwrap().leaving.is_empty());

        // A successor under the id keeps a secret of the same name: the first cleaner, back, leaves it.
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        store.set_enabled(id, true, &hash, &Choice::default()).unwrap();
        store.secret_set(id, "token", "successor").unwrap();
        store.finish_cleaning(id, first).unwrap();
        let successor = store.state().unwrap().plugins[id].vault;
        assert_eq!(crate::credentials::get(&secret_store(id, successor), "token").unwrap().as_deref(), Some("successor"));

        // The successor removed in its turn, its partition held: the second cleaner, back, leaves that
        // removal's record, and the removal's own cleaning finishes it later.
        let held = Store { drop_partition: |_| Err("held".into()), ..store.clone() };
        held.remove(id).unwrap();
        let later = store.state().unwrap().leaving[id].clone();
        assert_ne!(later.generation, generation);
        store.finish_cleaning(id, second).unwrap();
        assert_eq!(store.state().unwrap().leaving.get(id), Some(&later), "the later removal is still to be finished");
        store.clean(id).unwrap();
        assert!(store.state().unwrap().leaving.is_empty());

        // With no secret to delete, the acknowledgement alone tells the removals apart.
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        held.remove(id).unwrap();
        let stalled = store.begin_cleaning(id).unwrap().unwrap();
        assert!(stalled.leaving.secrets.is_empty());
        store.clean(id).unwrap();
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        held.remove(id).unwrap();
        let later = store.state().unwrap().leaving[id].clone();
        store.finish_cleaning(id, stalled).unwrap();
        assert_eq!(store.state().unwrap().leaving.get(id), Some(&later));
        store.clean(id).unwrap();
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_older_version_is_installed_over_a_later_one_by_no_way_in() {
        let (store, dir) = store("older");
        let id = "org.example.older";
        let at = |version: &str, script: &str| package_file(&dir, &format!("{version}.fpplugin"), &manifest(id, "[]", false, "[]").replace("1.0.0", version), script);
        let v2 = at("2.0.0", "2");
        store.install_now(&v2, &store.inspect(&v2).unwrap().plugin.hash, &Choice::default()).unwrap();
        let v1 = at("1.9.9", "1");
        let hash = Package::read(&v1).unwrap().hash();
        assert!(store.inspect(&v1).unwrap_err().contains("older"), "refused before the viewer is asked");
        assert!(store.install_now(&v1, &hash, &Choice::default()).unwrap_err().contains("older"));
        let link = Source::Link { url: "https://plugins.example.com/a.fpplugin".into() };
        assert!(store.install_fetched_now(&v1, &hash, &Choice::default(), link.clone()).unwrap_err().contains("older"));
        assert_eq!(store.source(id).map(|c| c.main).ok(), None, "off, and still 2.0.0's files");
        assert_eq!(store.list().unwrap()[0].version, "2.0.0");
        // The same version again, and a later one, are not going back.
        let same = at("2.0.0", "2b");
        store.install_now(&same, &Package::read(&same).unwrap().hash(), &Choice::default()).unwrap();
        let v3 = at("2.1.0", "3");
        let info = store.install_fetched_now(&v3, &Package::read(&v3).unwrap().hash(), &Choice::default(), link.clone()).unwrap();
        assert_eq!(info.source, Some(link));
        // Removed first, the older one goes in.
        store.remove(id).unwrap();
        store.install_now(&v1, &hash, &Choice::default()).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn developer_mode_never_runs_what_the_viewer_did_not_say_yes_to() {
        let (store, dir) = store("dev-link");
        let id = "org.example.devlink";
        let folder = dir.join("work");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("plugin.json"), manifest(id, "[]", false, "[]")).unwrap();
        std::fs::write(folder.join("main.js"), "1").unwrap();
        // A build is loaded only over a record that runs it from this folder, switched on.
        assert!(store.dev_link(&folder, id, DevLink::Reload).unwrap_err().contains("no longer runs"));
        assert!(!store.state().unwrap().plugins.contains_key(id));
        // The folder must still hold the plugin the question named.
        assert!(store.dev_link(&folder, "org.example.other", DevLink::Accept).unwrap_err().contains("now holds"));
        assert!(store.dev_link(&folder, id, DevLink::Accept).unwrap().enabled);
        assert!(store.dev_link(&folder, id, DevLink::Reload).is_ok());
        // A yes to a plugin that had no record is not a yes over the one made since.
        assert!(store.dev_link(&folder, id, DevLink::Accept).unwrap_err().contains("changed"));
        // Switched off by the viewer: a build does not switch it on again.
        store.set_enabled(id, false, "", &Choice::default()).unwrap();
        assert!(store.dev_link(&folder, id, DevLink::Reload).is_err());
        assert!(!store.state().unwrap().plugins[id].enabled);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_link_never_replaces_a_developers_folder() {
        let (store, dir) = store("link-dev");
        let id = "org.example.linkdev";
        let folder = dir.join("work");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("plugin.json"), manifest(id, "[]", false, "[]")).unwrap();
        std::fs::write(folder.join("main.js"), "1").unwrap();
        store.dev_folder(&folder).unwrap();
        let file = package_file(&dir, "a.fpplugin", &manifest(id, "[]", false, "[]"), "2");
        let hash = Package::read(&file).unwrap().hash();
        let error = store.install_fetched_now(&file, &hash, &Choice::default(), Source::Catalog { url: "https://plugins.example.com/a.fpplugin".into() }).unwrap_err();
        assert!(error.contains("developer"), "{error}");
        assert!(store.state().unwrap().plugins[id].dev().is_some());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_address_is_granted_only_to_a_plugin_that_asked_for_the_viewers_and_only_so_many() {
        let (store, dir) = store("grant");
        let closed = "org.example.closed";
        running(&store, &dir, closed, false, ALL);
        assert!(store.grant_origin(closed, "http://192.168.1.20:8420", &[]).unwrap_err().contains("did not ask"));
        let open = "org.example.open";
        let hash = running(&store, &dir, open, true, ALL);
        store.set_enabled(open, false, "", &Choice::default()).unwrap();
        assert!(store.grant_origin(open, "http://192.168.1.20:8420", &[]).is_err(), "off");
        store.set_enabled(open, true, &hash, &Choice::default()).unwrap();
        assert!(store.grant_origin(open, "ftp://192.168.1.20", &[]).is_err());
        for n in 0..MAX_ORIGINS {
            store.grant_origin(open, &format!("http://192.168.1.{n}:8420"), &[]).unwrap();
        }
        assert_eq!(store.grant_origin(open, "http://192.168.1.0:8420", &[]).unwrap().len(), MAX_ORIGINS, "granted twice is granted once");
        assert!(store.grant_origin(open, "http://192.168.1.99:8420", &[]).is_err());
        assert!(store.player_may_load(open, "http://192.168.1.0:8420/stream").is_ok());
        assert_eq!(store.revoke_origin(open, "http://192.168.1.0:8420").unwrap().len(), MAX_ORIGINS - 1);
        assert!(store.player_may_load(open, "http://192.168.1.0:8420/stream").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_name_brings_the_addresses_it_was_shown_to_lead_to_and_a_pin_stays_with_its_grant() {
        let (store, dir) = store("names");
        let id = "org.example.names";
        running(&store, &dir, id, true, ALL);
        let name = "https://media.example.net:8920";
        assert!(store.grant_origin(id, name, &["8.8.8.8".into()]).unwrap_err().contains("public"), "a public address needs no grant");
        assert!(store.grant_origin(id, "http://192.168.1.20:8096", &["192.168.1.21".into()]).is_err(), "digits lead to no other");
        store.grant_origin(id, name, &["192.168.1.20".into(), "fd00::20".into()]).unwrap();
        let info = store.list().unwrap().into_iter().find(|i| i.id == id).unwrap();
        assert_eq!(info.addresses[name], ["https://192.168.1.20:8920", "https://[fd00::20]:8920"]);
        assert!(info.fetch.contains(&"https://192.168.1.20:8920/*".to_string()), "{:?}", info.fetch);
        // The router gave it others: the newest are kept, so many and no more.
        for n in 30..36 {
            store.grant_origin(id, name, &[format!("192.168.1.{n}")]).unwrap();
        }
        let info = store.list().unwrap().into_iter().find(|i| i.id == id).unwrap();
        assert_eq!(info.addresses[name].len(), MAX_ADDRESSES);
        assert_eq!(info.addresses[name].last().unwrap(), "https://192.168.1.35:8920");

        let fp = "AB:".repeat(31) + "AB";
        assert!(store.pin_origin(id, "https://other.example.net", &fp).is_err(), "not granted");
        assert!(store.pin_origin(id, name, "abc").is_err());
        store.pin_origin(id, name, &fp).unwrap();
        store.pin_origin(id, "https://192.168.1.35:8920", &"cd".repeat(32)).unwrap();
        let info = store.list().unwrap().into_iter().find(|i| i.id == id).unwrap();
        assert_eq!(info.pins[name], ["ab".repeat(32)]);
        // Taken back, the name takes its addresses and their certificates along.
        store.revoke_origin(id, name).unwrap();
        let info = store.list().unwrap().into_iter().find(|i| i.id == id).unwrap();
        assert!(info.addresses.is_empty() && info.pins.is_empty() && info.fetch.iter().all(|p| !p.contains("8920")), "{info:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn removing_a_plugin_removes_everything_kept_for_it() {
        let (store, dir) = store("remove");
        let id = "org.example.remove";
        running(&store, &dir, id, true, ALL);
        store.store_set(id, false, "a", "1".into()).unwrap();
        store.secret_set(id, "token", "s3").unwrap();
        assert_eq!(store.secret_get(id, "token").unwrap().as_deref(), Some("s3"));
        let vault = store.state().unwrap().plugins[id].vault;
        assert!(store.secret_set(id, "Bad Key", "x").is_err());
        assert!(store.secret_set(id, "long", &"x".repeat(MAX_SECRET + 1)).is_err());
        let picture = kept_on_disk::player().keep_any(vault, "https://media.example.org/poster.png");
        let another = kept_on_disk::player().keep_any(vault ^ 1, "https://media.example.org/poster.png");

        store.remove(id).unwrap();
        assert!(store.list().unwrap().is_empty());
        assert!(!store.data.join(id).exists());
        assert!(!picture.parent().unwrap().exists(), "the pictures kept for its pages");
        assert!(another.exists(), "another installation's");
        let _ = std::fs::remove_dir_all(another.parent().unwrap());
        assert_eq!(crate::credentials::get(&secret_store(id, vault), "token").unwrap(), None);
        assert!(store.state().unwrap().plugins.is_empty());
        assert!(store.store_set(id, false, "a", "1".into()).is_err() && !store.data.join(id).exists());
        store.remove(id).unwrap();
        assert!(store.remove("../escape").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A save that fails, while the state can be read: what it is written to first is a folder.
    fn saves_fail(store: &Store, on: bool) {
        let staging = store.root.join("state.json.new");
        if on { std::fs::create_dir(&staging).unwrap() } else { std::fs::remove_dir(&staging).unwrap() }
    }

    fn asides(store: &Store) -> usize {
        disk::asides(&store.root).len() + disk::asides(&store.data).len()
    }

    #[test]
    fn a_change_whose_state_is_not_saved_leaves_everything_as_it_was() {
        let (store, dir) = store("unsaved");
        let id = "org.example.unsaved";
        running(&store, &dir, id, true, ALL);
        store.store_set(id, false, "a", "1".into()).unwrap();
        store.secret_set(id, "token", "s3").unwrap();
        let v2 = package_file(&dir, "2.fpplugin", &manifest(id, "[]", true, ALL), "2");
        let hash = store.inspect(&v2).unwrap().plugin.hash;

        saves_fail(&store, true);
        let before = store.list().unwrap();
        assert!(store.install_now(&v2, &hash, &Choice::default()).is_err());
        assert_eq!((store.list().unwrap(), store.source(id).unwrap().main.as_str(), asides(&store)), (before.clone(), "1", 0));
        assert!(store.remove(id).is_err());
        assert_eq!((store.list().unwrap(), asides(&store)), (before, 0));
        assert_eq!(store.store_get(id, false, "a").unwrap().as_deref(), Some("1"));
        assert_eq!(store.secret_get(id, "token").unwrap().as_deref(), Some("s3"));

        saves_fail(&store, false);
        store.install_now(&v2, &hash, &Choice::default()).unwrap();
        assert_eq!((store.source(id).unwrap().main.as_str(), asides(&store)), ("2", 0));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_change_the_player_was_ended_in_is_undone_at_the_next_start() {
        let (store, dir) = store("ended");
        let id = "org.example.ended";
        running(&store, &dir, id, true, ALL);
        let (place, before) = (store.root.join(id), store.list().unwrap());
        let v2 = Package::read(&package_file(&dir, "2.fpplugin", &manifest(id, "[]", true, ALL), "2")).unwrap();

        // Between the package leaving and the state: a removal, and an update before its files came.
        disk::set_aside(&place).unwrap();
        std::fs::create_dir(store.root.join(".incoming-x-1")).unwrap();
        store.tidy();
        assert_eq!((store.list().unwrap(), asides(&store)), (before.clone(), 0));
        assert!(!store.root.join(".incoming-x-1").exists());
        // An update whose files came and whose state did not.
        v2.write_to(&place).unwrap();
        assert!(store.source(id).is_err(), "the old approval is not for these files");
        store.tidy();
        assert_eq!((store.list().unwrap(), asides(&store)), (before, 0));
        // Saved, and ended before the old files were deleted: they do not come back.
        let aside = disk::set_aside(&place).unwrap().unwrap();
        v2.write_to(&place).unwrap();
        let mut state = store.state().unwrap();
        state.approve(&v2.manifest, &v2.hash(), &Choice::default());
        state.save(&store.state_file()).unwrap();
        store.tidy();
        assert!(!aside.exists() && store.source(id).unwrap().main == "2");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The files of a folder `id` in the plugins folder, put there by nobody but its owner.
    fn by_hand(store: &Store, id: &str, script: &str) -> PathBuf {
        let place = store.root.join(id);
        std::fs::create_dir_all(&place).unwrap();
        std::fs::write(place.join("plugin.json"), manifest(id, "[]", false, "[]")).unwrap();
        std::fs::write(place.join("main.js"), script).unwrap();
        place
    }

    #[test]
    fn a_folder_with_no_record_comes_back_from_a_change_that_failed() {
        let (store, dir) = store("norecord");
        let id = "org.example.norecord";
        let place = by_hand(&store, id, "by hand");
        let script = || std::fs::read_to_string(place.join("main.js")).unwrap();
        let file = package_file(&dir, "1.fpplugin", &manifest(id, "[]", false, "[]"), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;

        saves_fail(&store, true);
        assert!(store.remove(id).is_err());
        assert_eq!((script().as_str(), asides(&store)), ("by hand", 0));
        assert!(store.install_now(&file, &hash, &Choice::default()).is_err());
        assert_eq!((script().as_str(), asides(&store)), ("by hand", 0));
        saves_fail(&store, false);
        // Ended in a removal, and in an installation over it.
        disk::set_aside(&place).unwrap();
        store.tidy();
        assert_eq!((script().as_str(), asides(&store)), ("by hand", 0));
        Package::read(&file).unwrap().write_to(&place).unwrap();
        store.tidy();
        assert_eq!((script().as_str(), asides(&store)), ("by hand", 0));

        store.remove(id).unwrap();
        assert!(!place.exists() && asides(&store) == 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_first_installation_that_failed_leaves_nothing() {
        let (store, dir) = store("first");
        let id = "org.example.first";
        std::fs::create_dir_all(&store.root).unwrap();
        let place = store.root.join(id);
        let file = package_file(&dir, "1.fpplugin", &manifest(id, "[]", false, "[]"), "1");
        let hash = store.inspect(&file).unwrap().plugin.hash;
        saves_fail(&store, true);
        assert!(store.install_now(&file, &hash, &Choice::default()).is_err());
        assert!(!place.exists() && asides(&store) == 0);
        saves_fail(&store, false);
        // Ended before the state was saved.
        Package::read(&file).unwrap().write_to(&place).unwrap();
        store.tidy();
        assert!(store.list().unwrap().is_empty() && !place.exists() && asides(&store) == 0);
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        assert!(store.list().unwrap()[0].approved && asides(&store) == 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn what_a_failed_installation_left_is_not_switched_on_as_it_goes() {
        let (store, dir) = store("leftover");
        let id = "org.example.leftover";
        std::fs::create_dir_all(&store.root).unwrap();
        let file = package_file(&dir, "1.fpplugin", &manifest(id, "[]", false, "[]"), "1");
        // Written, not saved, and held when it was to be undone.
        Package::read(&file).unwrap().write_to(&store.root.join(id)).unwrap();
        let hash = store.inspect(&file).unwrap().plugin.hash;
        assert!(store.set_enabled(id, true, &hash, &Choice::default()).is_err());
        assert!(store.state().unwrap().plugins.is_empty() && !store.root.join(id).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_partition_that_could_not_be_deleted_keeps_its_id_from_the_next() {
        let (mut store, dir) = store("partition");
        let id = "org.example.partition";
        let hash = running(&store, &dir, id, false, "[]");
        let file = dir.join(format!("{id}.fpplugin"));
        let work = dir.join("work");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::write(work.join("plugin.json"), manifest(id, "[]", false, "[]")).unwrap();
        std::fs::write(work.join("main.js"), "1").unwrap();

        let drops = store.drop_partition;
        store.drop_partition = |_| Err("held".into());
        // One that is here keeps its own.
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        store.remove(id).unwrap();
        assert!(store.list().unwrap().is_empty() && store.state().unwrap().leaving.contains_key(id));
        assert!(store.install_now(&file, &hash, &Choice::default()).unwrap_err().contains("held") && store.dev_folder(&work).is_err());
        by_hand(&store, id, "1");
        assert!(store.set_enabled(id, true, &store.list().unwrap()[0].hash, &Choice::default()).unwrap_err().contains("held"));
        std::fs::remove_dir_all(store.root.join(id)).unwrap();
        // Nor where nothing says whose the partition was.
        std::fs::remove_file(store.state_file()).unwrap();
        assert!(store.install_now(&file, &hash, &Choice::default()).unwrap_err().contains("held") && store.dev_folder(&work).is_err());
        assert!(store.list().unwrap().is_empty());

        store.drop_partition = drops;
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_folder_put_where_a_plugin_is_still_leaving_is_not_lost_to_a_removal_that_failed() {
        let (mut store, dir) = store("twice");
        let id = "org.example.twice";
        running(&store, &dir, id, false, "[]");
        let drops = store.drop_partition;
        store.drop_partition = |_| Err("held".into());
        store.remove(id).unwrap();
        let place = by_hand(&store, id, "by hand");
        assert!(store.remove(id).unwrap_err().contains("held") && place.join("main.js").exists());
        store.drop_partition = drops;
        saves_fail(&store, true);
        assert!(store.remove(id).is_err());
        store.tidy();
        assert!(place.join("main.js").exists() && asides(&store) == 0);
        saves_fail(&store, false);
        store.remove(id).unwrap();
        assert!(!place.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_plugin_finds_no_values_of_one_the_lost_state_knew_of() {
        let (store, dir) = store("lost");
        let id = "org.example.lost";
        let hash = running(&store, &dir, id, true, ALL);
        store.store_set(id, false, "a", "1".into()).unwrap();
        // A developer's: its files are elsewhere, and only its values are left here.
        std::fs::remove_dir_all(store.root.join(id)).unwrap();
        std::fs::remove_file(store.state_file()).unwrap();
        store.install_now(&dir.join(format!("{id}.fpplugin")), &hash, &Choice::default()).unwrap();
        store.set_enabled(id, true, &hash, &Choice::default()).unwrap();
        assert!(store.store_all(id, false).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_plugin_finds_no_values_of_one_a_broken_state_knew_of_whose_folder_is_still_here() {
        let (store, dir) = store("broken");
        let id = "org.example.broken";
        let hash = running(&store, &dir, id, true, ALL);
        store.store_set(id, false, "a", "1".into()).unwrap();
        std::fs::write(store.state_file(), "{ not json").unwrap();
        assert!(store.root.join(id).exists());
        store.install_now(&dir.join(format!("{id}.fpplugin")), &hash, &Choice::default()).unwrap();
        store.set_enabled(id, true, &hash, &Choice::default()).unwrap();
        assert!(store.store_all(id, false).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_package_is_not_installed_over_the_record_of_files_that_are_gone() {
        let (store, dir) = store("gone");
        let id = "org.example.gone";
        running(&store, &dir, id, true, ALL);
        store.grant_origin(id, "http://192.168.1.20:8420", &[]).unwrap();
        let v2 = package_file(&dir, "2.fpplugin", &manifest(id, "[]", true, ALL), "2");
        let hash = store.inspect(&v2).unwrap().plugin.hash;
        std::fs::remove_dir_all(store.root.join(id)).unwrap();
        assert!(store.inspect(&v2).unwrap_err().contains("remove it first") && store.install_now(&v2, &hash, &Choice::default()).is_err());
        assert!(store.list().unwrap()[0].error.is_some(), "listed, to be removed");
        store.remove(id).unwrap();
        assert!(store.inspect(&v2).unwrap().installed.is_none());
        let info = store.install_now(&v2, &hash, &Choice::default()).unwrap();
        assert!(!info.enabled && info.origins.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn what_a_removed_plugin_kept_is_deleted_before_another_has_its_id() {
        let (store, dir) = store("leaving");
        let id = "org.example.leaving";
        let hash = running(&store, &dir, id, true, ALL);
        store.store_set(id, false, "a", "1".into()).unwrap();
        store.secret_set(id, "token", crate::credentials::STUCK).unwrap();
        store.remove(id).unwrap();
        assert!(store.list().unwrap().is_empty());
        assert_eq!(store.state().unwrap().leaving[id].secrets, ["token"]);
        let file = dir.join(format!("{id}.fpplugin"));
        assert!(store.install_now(&file, &hash, &Choice::default()).unwrap_err().contains("not deleted yet"));
        // The system's store gives way.
        let vault = store.state().unwrap().leaving[id].vault;
        crate::credentials::set(&secret_store(id, vault), "token", "s3").unwrap();
        store.install_now(&file, &hash, &Choice::default()).unwrap();
        assert!(store.state().unwrap().leaving.is_empty() && !store.data.join(id).exists());
        assert_eq!(crate::credentials::get(&secret_store(id, vault), "token").unwrap(), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_state_that_cannot_be_read_is_an_error_and_lets_nobody_act() {
        let (store, dir) = store("unreadable");
        let id = "org.example.unreadable";
        running(&store, &dir, id, true, ALL);
        store.secret_set(id, "token", "s3").unwrap();
        let (file, aside) = (store.state_file(), dir.join("aside.json"));
        std::fs::rename(&file, &aside).unwrap();
        std::fs::create_dir(&file).unwrap();
        assert!(store.list().is_err() && store.source(id).is_err() && store.film_access(id).is_err());
        assert!(store.player_may_load(id, "https://api.example.com/").is_err() && store.secret_get(id, "token").is_err());
        assert!(store.secret_set(id, "token", "s4").is_err() && store.remove(id).is_err());
        std::fs::remove_dir(&file).unwrap();
        std::fs::rename(&aside, &file).unwrap();
        assert_eq!(store.secret_get(id, "token").unwrap().as_deref(), Some("s3"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_removed_secret_is_forgotten_by_the_record() {
        let (store, dir) = store("secret");
        let id = "org.example.secret";
        running(&store, &dir, id, false, ALL);
        store.secret_set(id, "token", "a").unwrap();
        store.secret_set(id, "token", "b").unwrap();
        assert_eq!(store.state().unwrap().plugins[id].secrets, ["token"]);
        store.secret_remove(id, "token").unwrap();
        assert_eq!(store.secret_get(id, "token").unwrap(), None);
        assert!(store.state().unwrap().plugins[id].secrets.is_empty());
        // One the system did not take holds no place of the few; one it had keeps its name.
        for n in 0..MAX_SECRETS {
            assert!(store.secret_set(id, &format!("k{n}"), crate::credentials::REFUSED).is_err());
        }
        assert!(store.state().unwrap().plugins[id].secrets.is_empty());
        store.secret_set(id, "token", "a").unwrap();
        assert!(store.secret_set(id, "token", crate::credentials::REFUSED).is_err());
        assert_eq!(store.secret_get(id, "token").unwrap().as_deref(), Some("a"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_authors_folder_runs_as_it_is_and_is_never_copied_or_deleted() {
        let (store, dir) = store("dev");
        let id = "org.example.dev";
        let folder = dir.join("work");
        std::fs::create_dir_all(&folder).unwrap();
        let hosts = r#"["http://localhost:8080"]"#;
        std::fs::write(folder.join("plugin.json"), manifest(id, hosts, false, r#"[{"name":"net"}]"#)).unwrap();
        std::fs::write(folder.join("main.js"), "1").unwrap();
        assert!(store.inspect(&folder).is_err(), "plain HTTP is a developer's alone");
        let info = store.dev_folder(&folder).unwrap();
        assert!(info.enabled && info.approved && matches!(info.source, Some(Source::Dev { .. })));
        assert_eq!(info.fetch, ["http://localhost:8080/*"]);
        assert!(!store.root.join(id).exists());

        std::fs::write(folder.join("main.js"), "2").unwrap();
        std::fs::write(folder.join("plugin.json"), manifest(id, hosts, false, r#"[{"name":"net"},{"name":"storage"}]"#)).unwrap();
        let listed = &store.list().unwrap()[0];
        assert!(listed.enabled && listed.hash != info.hash);
        assert!(store.store_set(id, false, "a", "1".into()).is_err(), "not before the new files run");
        assert_eq!(store.source(id).unwrap().main, "2");
        store.store_set(id, false, "a", "1".into()).unwrap();
        store.set_enabled(id, false, "", &Choice::default()).unwrap();
        assert!(store.source(id).is_err());
        assert!(store.dev_folder(&folder).unwrap().enabled);
        // Another folder under the same id would find what this one kept.
        let other = dir.join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::copy(folder.join("plugin.json"), other.join("plugin.json")).unwrap();
        std::fs::write(other.join("main.js"), "3").unwrap();
        assert!(store.dev_folder(&other).unwrap_err().contains("remove it"));
        assert_eq!(store.source(id).unwrap().main, "2");
        assert!(store.dev_folder(&other.join("..").join("work")).is_ok(), "the same folder by another way");

        store.remove(id).unwrap();
        assert!(store.list().unwrap().is_empty() && folder.join("main.js").exists() && !store.data.join(id).exists());

        running(&store, &dir, id, false, "[]");
        assert!(store.dev_folder(&folder).unwrap_err().contains("installed"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_plugin_for_a_later_player_is_shown_and_not_run() {
        let (store, dir) = store("later");
        let id = "org.example.later";
        let text = manifest(id, "[]", false, "[]").replace("\"api\":1", "\"api\":2");
        let file = package_file(&dir, "a.fpplugin", &text, "1");
        let seen = store.inspect(&file).unwrap();
        assert_eq!(seen.plugin.api, 2);
        assert!(store.install_now(&file, &seen.plugin.hash, &Choice::default()).unwrap_err().contains("API 2"));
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
