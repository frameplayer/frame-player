//! What the viewer decided about each plugin, kept by the host in `plugins/state.json`: whether it
//! is on, which package they approved (by its hash, with the hosts and the permissions that package
//! named), which addresses of their own they let it reach, at which level it runs, where it came
//! from, and the names of the secrets it keeps.
//!
//! The host keeps this, not the page's storage, because the host is what enforces it: a request
//! of a plugin is answered from this record alone, so nothing the page or a package on disk says
//! later widens what was approved.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::manifest::{parse_host_rule, Manifest, Permission};
use super::access::Access;
use super::disk;

pub const MAX_ORIGINS: usize = 8;
/// The addresses of the viewer's network one granted name may lead to: a server with an IPv4 and an IPv6
/// address, and the one it had before the router gave it another.
pub const MAX_ADDRESSES: usize = 4;
pub const MAX_SECRETS: usize = 16;

/// The isolate a plugin runs in, in Skathi's names: a VM of its own in the player's process, or a
/// process of its own for a plugin the viewer does not trust.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    #[default]
    Vm,
    Process,
}

/// Where a package was installed from. Updates will need it (a file has nowhere to ask), and so will
/// the viewer's other devices. A file's name and not its path: the folder says nothing to either.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Source {
    /// A `.fpplugin` file, or a folder copied as one.
    File { name: String },
    /// Run from its author's folder and never copied (developer mode).
    Dev { path: PathBuf },
    /// Downloaded from the address a link named (`frameplayer2://plugin/install?url=…&hash=…`), and
    /// installed only because its files had the hash the link carried.
    Link { url: String },
    /// Downloaded from the address the signed catalog index gives for its id, its files those the index
    /// names by their hash (`plugins/index.rs`).
    Catalog { url: String },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Record {
    pub enabled: bool,
    /// The hash of the package the viewer approved; empty for one they have not.
    pub approved: String,
    /// The approved package's `hosts` and `userHosts`.
    pub hosts: Vec<String>,
    pub user_hosts: bool,
    /// Its `mediaHosts`, as the viewer was shown them. A player that does not know the field leaves it out of
    /// what it writes, so a plugin approved there comes here with none and is asked about again ([`Record::agreed`]).
    pub media_hosts: Vec<String>,
    /// What the plugin may use now: what the approved package requires, and those of its optional
    /// permissions the viewer said yes to.
    pub permissions: Vec<Permission>,
    pub level: Level,
    /// Null only for a folder put into the plugins folder by hand.
    pub source: Option<Source>,
    /// Addresses the viewer granted: `scheme://host:port`, as [`normal_origin`] writes them.
    pub origins: Vec<String>,
    /// For a granted name, the addresses of the viewer's own network it led to when they agreed, each as an
    /// origin of the same scheme and port in digits (`http://192.168.1.20:8096`). A name reaches a private
    /// address only so (Skathi's rule for an isolate, and the gate's): the viewer saw these digits.
    pub addresses: BTreeMap<String, Vec<String>>,
    /// The certificates the viewer accepted for a granted `https` origin that the system does not trust (a
    /// server of their own with a certificate it made itself): the SHA-256 of the leaf, 64 small hex digits.
    pub pins: BTreeMap<String, Vec<String>>,
    /// The names of the secrets kept for the plugin: neither system store lists its items, and
    /// removing a plugin has to remove them.
    pub secrets: Vec<String>,
    /// This installation's own part of the keychain's service name (`secret_store`): a random non-zero
    /// number given when the record is made ([`Record::fresh`]) and kept by every update, so a plugin
    /// installed again under the id files its secrets apart from the removed one's, and a cleaner that
    /// stalled on the removed one can delete nothing of the successor's, in whichever process it runs.
    /// 0 for a record written before there were vaults: its secrets are under the id alone.
    pub vault: u64,
}

/// A random non-zero number, for a removal's generation and an installation's vault. Random rather than
/// counted: a counter kept in the state starts again where the state was lost, and a stalled cleaner
/// could then find its own number on somebody else's.
fn nonzero() -> u64 {
    std::iter::repeat_with(rand::random::<u64>).find(|g| *g != 0).unwrap_or(1)
}

impl Record {
    /// A record made for a plugin with none here: a vault of its own.
    pub fn fresh() -> Record {
        Record { vault: nonzero(), ..Record::default() }
    }

    pub fn may(&self, permission: Permission) -> bool {
        self.permissions.contains(&permission)
    }

    /// The author's folder of a plugin in developer mode.
    pub fn dev(&self) -> Option<&Path> {
        match &self.source {
            Some(Source::Dev { path }) => Some(path),
            _ => None,
        }
    }

    /// Whether these files, with everything their manifest names, are what the viewer agreed to. A developer's
    /// folder is agreed to whatever is in it.
    pub fn agreed(&self, manifest: &Manifest, hash: &str) -> bool {
        self.dev().is_some() || (self.approved == hash && self.media_hosts == manifest.media_hosts)
    }

    /// Whether the player loads anything for the plugin: what `net` gives it, or its media hosts.
    pub fn loads(&self) -> bool {
        self.may(Permission::Net) || !self.media_hosts.is_empty()
    }

    /// What the plugin may reach. Without `net` its script reaches nothing, and the player still loads from
    /// the media hosts: those are the player's own requests, agreed to as a line of their own.
    pub fn access(&self) -> Access {
        let dev = self.dev().is_some();
        let rules = |hosts: &[String]| hosts.iter().filter_map(|h| parse_host_rule(h, dev).ok()).collect::<Vec<_>>();
        let media = rules(&self.media_hosts);
        if !self.may(Permission::Net) {
            return Access { media, ..Access::default() };
        }
        let origins: Vec<String> = self
            .origins
            .iter()
            .flat_map(|o| std::iter::once(o.clone()).chain(self.addresses.get(o).into_iter().flatten().cloned()))
            .collect();
        // A pin counts for what may be reached and is `https` alone.
        let pins = self.pins.iter().filter(|(o, _)| o.starts_with("https://") && origins.contains(o)).map(|(o, f)| (o.clone(), f.clone())).collect();
        Access { hosts: rules(&self.hosts), media, origins, pins }
    }
}

/// What `state.json` is written as by this build. A later one may write what this one cannot read (another
/// kind of source, a permission it does not know): it raises this when nothing older may write over it.
pub const FORMAT: u32 = 1;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    /// The [`FORMAT`] of the build that wrote it; 0 for one written before there was one.
    pub format: u32,
    pub plugins: BTreeMap<String, Record>,
    /// Plugins removed whose stores and secrets (by name) are not known to be deleted yet. Nothing new
    /// is installed under such an id.
    pub leaving: BTreeMap<String, Leaving>,
}

/// One removal not finished yet: the names of the secrets it has to delete, the installation's vault
/// they are filed under ([`Record::vault`]), and which removal it is.
///
/// The `generation` is new for every removal (`Leaving::new`), so a cleaner that stalled (on a keychain
/// prompt) and finishes after another player completed this removal, installed a plugin under the id
/// again and removed that one, finds another generation and leaves the later removal's record alone:
/// the names alone would not tell, a successor keeps the same ones. A record written before there were
/// generations reads as 0, which no new removal is given.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "LeavingOnDisk")]
pub struct Leaving {
    pub generation: u64,
    pub secrets: Vec<String>,
    pub vault: u64,
}

impl Leaving {
    pub fn new(secrets: Vec<String>, vault: u64) -> Leaving {
        Leaving { generation: nonzero(), secrets, vault }
    }
}

/// A record as `state.json` may hold it: a bare list of names before there were generations.
#[derive(Deserialize)]
#[serde(untagged)]
enum LeavingOnDisk {
    Names(Vec<String>),
    Record {
        #[serde(default)]
        generation: u64,
        #[serde(default)]
        secrets: Vec<String>,
        #[serde(default)]
        vault: u64,
    },
}

impl From<LeavingOnDisk> for Leaving {
    fn from(on_disk: LeavingOnDisk) -> Leaving {
        match on_disk {
            LeavingOnDisk::Names(secrets) => Leaving { generation: 0, secrets, vault: 0 },
            LeavingOnDisk::Record { generation, secrets, vault } => Leaving { generation, secrets, vault },
        }
    }
}

impl State {
    /// The record as it is on disk. No file is a state with no plugin approved, and so is one that is
    /// not JSON at all, once it is kept beside it. A file that is there and cannot be read now (another
    /// program holds it) is an error: taken for an empty state, the next change would write that over
    /// what the viewer decided about every plugin.
    ///
    /// So is a JSON document this build does not understand: a later version wrote it (a newer
    /// [`FORMAT`], a kind of source or a permission this one does not know) and the viewer went back to
    /// this one. It stays where it is, as it is, and every call that needs the state fails with the
    /// reason: nothing runs, and nothing is tidied, swept or removed on the word of an empty state.
    ///
    /// The file that is not JSON is moved aside only here, by a caller holding the turn between
    /// processes (`Store::turn`); [`State::peek`] reads without it and moves nothing, or a reader could
    /// put aside a state another player repaired and saved since it read the broken one.
    pub fn load(file: &Path) -> Result<State, String> {
        Self::read(file, true)
    }

    /// [`State::load`] for a reader outside the turn: a file that is not JSON reads as the empty state
    /// and stays where it is, for the next writer, who reads it again under the turn, to put aside.
    pub fn peek(file: &Path) -> Result<State, String> {
        Self::read(file, false)
    }

    fn read(file: &Path, keep: bool) -> Result<State, String> {
        let Some(bytes) = disk::read(file).map_err(|e| format!("reading the plugins' state: {e}"))? else {
            return Ok(State::default());
        };
        let later = "the plugins' state was written by a later version of the player; plugins stay off in this one, and nothing of theirs is changed";
        match serde_json::from_slice::<serde_json::Value>(&bytes) {
            Ok(document) => {
                if document.get("format").and_then(serde_json::Value::as_u64).is_some_and(|f| f > u64::from(FORMAT)) {
                    return Err(later.into());
                }
                serde_json::from_value(document).map_err(|e| {
                    eprintln!("[plugins] the state is not one this version reads, and is left as it is: {e}");
                    later.to_string()
                })
            }
            Err(_) if !keep => Ok(State::default()),
            Err(e) => {
                eprintln!("[plugins] the state was not readable and begins empty: {e}");
                disk::keep_broken(file).map_err(|e| format!("the plugins' state is broken and could not be put aside: {e}"))?;
                Ok(State::default())
            }
        }
    }

    pub fn save(&self, file: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(&State { format: FORMAT, ..self.clone() }).map_err(|e| e.to_string())?;
        disk::write(file, &bytes).map_err(|e| format!("saving the plugins' state: {e}"))
    }

    /// Whether the plugin may act at all: on, and running the very package that was approved.
    pub fn active(&self, id: &str) -> Option<&Record> {
        self.plugins.get(id).filter(|r| r.enabled && !r.approved.is_empty())
    }

    /// Records the viewer's approval of a package, with the switches of the sheet they approved it on
    /// (`choice`): one record, so no approval is ever saved without them. A grant to an address stays
    /// only while the package still says it asks for such addresses, and a yes to an optional
    /// permission while it is still asked for and the sheet did not take it back.
    pub fn approve(&mut self, manifest: &Manifest, hash: &str, choice: &Choice) {
        let record = self.plugins.entry(manifest.id.clone()).or_insert_with(Record::fresh);
        record.approved = hash.to_string();
        record.hosts = manifest.hosts.clone();
        record.user_hosts = manifest.user_hosts;
        record.media_hosts = manifest.media_hosts.clone();
        let held = |name: &Permission| !choice.refuse.contains(name) && (record.permissions.contains(name) || choice.give.contains(name));
        record.permissions = manifest.permissions.iter().filter(|p| !p.optional || held(&p.name)).map(|p| p.name).collect();
        if !manifest.user_hosts {
            record.origins.clear();
            record.addresses.clear();
            record.pins.clear();
        }
    }
}

/// The switches of a consent sheet for the permissions the package marks optional: what it gives and
/// what it withholds. What it does not name stays as it was; a required permission is not switched.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Choice {
    pub give: Vec<Permission>,
    pub refuse: Vec<Permission>,
    /// "Install and switch on": a new plugin is installed on. Nothing to an update, which keeps its switch, and
    /// nothing to an approval of files already there.
    pub on: bool,
}

/// An address a viewer may grant, in one spelling: `http://host:port` or `https://host:port`, the
/// port always written, no path, no user. Anything else is refused.
pub fn normal_origin(input: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(input.trim()).map_err(|e| format!("not an address: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("only http and https addresses".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("an address with a user name in it".into());
    }
    let host = url.host_str().filter(|h| !h.is_empty()).ok_or("an address without a host")?;
    let port = url.port_or_known_default().ok_or("an address without a port")?;
    Ok(format!("{}://{}:{}", url.scheme(), host.to_ascii_lowercase(), port))
}

/// An address in digits of the viewer's own network, as an origin of `origin`'s scheme and port: what a granted
/// name is allowed to lead to. Refused for a public address, which a name reaches without being granted it.
pub fn private_origin(origin: &str, address: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(origin).map_err(|e| format!("not an address: {e}"))?;
    let ip: std::net::IpAddr = address.trim().trim_start_matches('[').trim_end_matches(']').parse().map_err(|_| format!("{address} is not an address in digits"))?;
    if super::gate::public_address(ip) {
        return Err(format!("{address} is a public address"));
    }
    let port = url.port_or_known_default().ok_or("an address without a port")?;
    let host = match ip.to_canonical() {
        std::net::IpAddr::V4(v4) => v4.to_string(),
        std::net::IpAddr::V6(v6) => format!("[{v6}]"),
    };
    Ok(format!("{}://{host}:{port}", url.scheme()))
}

/// A certificate's fingerprint in one spelling: 64 small hex digits, the colons of `openssl`'s spelling taken out.
pub fn normal_fingerprint(input: &str) -> Result<String, String> {
    let hex: String = input.trim().chars().filter(|c| *c != ':').collect::<String>().to_ascii_lowercase();
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("a certificate's fingerprint is 64 hex digits (SHA-256)".into());
    }
    Ok(hex)
}

/// A secret's name: what a key of the system's store can carry on both systems.
pub fn valid_secret_key(key: &str) -> bool {
    (1..=64).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(user_hosts: bool) -> Manifest {
        with(user_hosts, r#"{"name":"net"}"#)
    }

    fn with(user_hosts: bool, permissions: &str) -> Manifest {
        let text = format!(
            r#"{{"id":"org.example.shelf","name":"Shelf","version":"1.0.0","api":1,"hosts":["api.example.com"],"userHosts":{user_hosts},"permissions":[{permissions}]}}"#
        );
        Manifest::parse(text.as_bytes(), false).unwrap()
    }

    #[test]
    fn an_optional_permission_is_the_viewers_to_give_and_stays_while_it_is_asked_for() {
        let mut state = State::default();
        let optional = r#"{"name":"net"},{"name":"secrets","optional":true}"#;
        state.approve(&with(false, optional), "a", &Choice::default());
        let record = state.plugins.get_mut("org.example.shelf").unwrap();
        assert!(record.may(Permission::Net) && !record.may(Permission::Secrets));
        record.permissions.push(Permission::Secrets);
        state.approve(&with(false, optional), "b", &Choice::default());
        assert!(state.plugins["org.example.shelf"].may(Permission::Secrets));
        state.approve(&manifest(false), "c", &Choice::default());
        assert_eq!(state.plugins["org.example.shelf"].permissions, [Permission::Net]);
    }

    #[test]
    fn the_sheet_the_approval_was_given_on_is_saved_with_it() {
        let mut state = State::default();
        let optional = r#"{"name":"net"},{"name":"secrets","optional":true},{"name":"toast","optional":true}"#;
        let give = Choice { give: vec![Permission::Secrets, Permission::Net], refuse: vec![], on: false };
        state.approve(&with(false, optional), "a", &give);
        assert_eq!(state.plugins["org.example.shelf"].permissions, [Permission::Net, Permission::Secrets]);
        // Taken back on the next sheet, held before: gone in the same record as the approval.
        let refuse = Choice { give: vec![Permission::Toast], refuse: vec![Permission::Secrets, Permission::Net], on: false };
        state.approve(&with(false, optional), "b", &refuse);
        let record = &state.plugins["org.example.shelf"];
        assert_eq!(record.approved, "b");
        assert_eq!(record.permissions, [Permission::Net, Permission::Toast], "a required one is not refused");
    }

    #[test]
    fn a_record_reaches_nothing_without_the_permission() {
        let mut state = State::default();
        state.approve(&with(false, r#"{"name":"net","optional":true}"#), "a", &Choice::default());
        assert!(state.plugins["org.example.shelf"].access().hosts.is_empty());
        state.approve(&manifest(false), "b", &Choice::default());
        assert_eq!(state.plugins["org.example.shelf"].access().hosts.len(), 1);
    }

    #[test]
    fn media_hosts_are_the_players_with_or_without_net_and_only_as_they_were_shown() {
        let parse = |hosts: &str| Manifest::parse(format!(
            r#"{{"id":"org.example.shelf","name":"Shelf","version":"1.0.0","api":1,"hosts":["api.example.com"],"mediaHosts":{hosts},"permissions":[{{"name":"player.open"}},{{"name":"net","optional":true}}]}}"#
        ).as_bytes(), false).unwrap();
        let manifest = parse(r#"["cdn.example.com"]"#);
        let at = |host: &str| reqwest::Url::parse(&format!("https://{host}/a")).unwrap();
        let mut state = State::default();
        state.approve(&manifest, "a", &Choice::default());
        let record = &state.plugins["org.example.shelf"];
        let access = record.access();
        assert!(record.loads() && record.agreed(&manifest, "a") && !record.agreed(&manifest, "b"));
        assert!(access.player_may_load(&at("cdn.example.com")).is_ok() && access.player_may_load(&at("api.example.com")).is_err(), "net is withheld");
        assert!(access.patterns().is_empty() && access.script_may_fetch(&at("cdn.example.com")).is_err());

        state.approve(&manifest, "a", &Choice { give: vec![Permission::Net], refuse: vec![], on: false });
        let access = state.plugins["org.example.shelf"].access();
        assert!(access.player_may_load(&at("cdn.example.com")).is_ok() && access.player_may_load(&at("api.example.com")).is_ok());
        assert_eq!(access.patterns().len(), 1);
        assert!(access.script_may_fetch(&at("cdn.example.com")).is_err());

        // Written again by a player that does not know the field: the same files, and not what was agreed to.
        let mut text = serde_json::to_value(&state).unwrap();
        text["plugins"]["org.example.shelf"].as_object_mut().unwrap().remove("mediaHosts").unwrap();
        let state: State = serde_json::from_value(text).unwrap();
        let record = &state.plugins["org.example.shelf"];
        assert!(!record.agreed(&manifest, "a") && record.access().player_may_load(&at("cdn.example.com")).is_err());
        assert!(record.agreed(&parse("[]"), "a"), "a plugin that names none is asked about no more than before");
    }

    #[test]
    fn a_plugin_acts_only_while_on_and_approved() {
        let mut state = State::default();
        assert!(state.active("org.example.shelf").is_none());
        state.approve(&manifest(true), "abc", &Choice::default());
        assert!(state.active("org.example.shelf").is_none(), "approved is not on");
        state.plugins.get_mut("org.example.shelf").unwrap().enabled = true;
        let record = state.active("org.example.shelf").unwrap();
        assert_eq!((record.hosts.as_slice(), record.user_hosts), (["api.example.com".to_string()].as_slice(), true));
        state.plugins.get_mut("org.example.shelf").unwrap().approved.clear();
        assert!(state.active("org.example.shelf").is_none());
    }

    #[test]
    fn a_package_that_stops_asking_for_the_viewers_addresses_loses_them() {
        let mut state = State::default();
        state.approve(&manifest(true), "a", &Choice::default());
        state.plugins.get_mut("org.example.shelf").unwrap().origins.push("http://192.168.1.20:8420".into());
        state.approve(&manifest(true), "b", &Choice::default());
        assert_eq!(state.plugins["org.example.shelf"].origins.len(), 1);
        state.approve(&manifest(false), "c", &Choice::default());
        assert!(state.plugins["org.example.shelf"].origins.is_empty());
    }

    #[test]
    fn the_state_survives_a_round_trip_and_a_broken_file_is_an_empty_state() {
        let dir = super::super::package::tests::temp_dir("state");
        let file = dir.join("state.json");
        let mut state = State::default();
        state.approve(&manifest(true), "abc", &Choice::default());
        let record = state.plugins.get_mut("org.example.shelf").unwrap();
        record.level = Level::Process;
        record.source = Some(Source::File { name: "shelf.fpplugin".into() });
        state.save(&file).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.contains(r#""level": "process""#) && text.contains(r#""kind": "file""#), "{text}");
        assert_eq!(State::load(&file).unwrap(), State { format: FORMAT, ..state.clone() });
        std::fs::write(&file, "{ not json").unwrap();
        // A reader outside the turn moves nothing.
        assert_eq!(State::peek(&file).unwrap(), State::default());
        assert!(file.exists() && !dir.join("state.json.broken").exists());
        assert_eq!(State::load(&file).unwrap(), State::default());
        assert_eq!(std::fs::read_to_string(dir.join("state.json.broken")).unwrap(), "{ not json");
        // What cannot be kept is not replaced: a folder is where it would go.
        std::fs::write(dir.join("other.json"), "{ not json").unwrap();
        std::fs::create_dir(dir.join("other.json.broken")).unwrap();
        assert!(State::load(&dir.join("other.json")).is_err());
        assert_eq!(std::fs::read_to_string(dir.join("other.json")).unwrap(), "{ not json");
        assert_eq!(State::load(&dir.join("missing.json")).unwrap(), State::default());
        // There and not readable: a folder stands for a file another program holds.
        std::fs::create_dir(dir.join("held.json")).unwrap();
        assert!(State::load(&dir.join("held.json")).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_state_a_later_version_wrote_is_left_as_it_is_and_read_as_an_error() {
        let dir = super::super::package::tests::temp_dir("later-state");
        let file = dir.join("state.json");
        for text in [
            r#"{"plugins":{"org.example.shelf":{"enabled":true,"approved":"abc","source":{"kind":"later"}}}}"#,
            r#"{"format":99,"plugins":{}}"#,
            r#"{"plugins":{"org.example.shelf":{"permissions":["teleport"]}}}"#,
        ] {
            std::fs::write(&file, text).unwrap();
            assert!(State::load(&file).unwrap_err().contains("later version"), "{text}");
            assert_eq!(std::fs::read_to_string(&file).unwrap(), text, "kept as it was");
            assert!(!dir.join("state.json.broken").exists());
        }
        // One written before there was a format is read, and is saved with this one's.
        std::fs::write(&file, r#"{"plugins":{}}"#).unwrap();
        State::load(&file).unwrap().save(&file).unwrap();
        assert!(std::fs::read_to_string(&file).unwrap().contains(&format!(r#""format": {FORMAT}"#)));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_removal_keeps_its_generation_through_a_save_and_one_of_before_reads_as_none() {
        let dir = super::super::package::tests::temp_dir("leaving-state");
        let file = dir.join("state.json");
        let mut state = State::default();
        let leaving = Leaving::new(vec!["token".into()], 7);
        assert_ne!(leaving.generation, 0);
        assert_ne!(Leaving::new(Vec::new(), 7).generation, leaving.generation, "each removal its own");
        state.leaving.insert("org.example.shelf".into(), leaving.clone());
        state.save(&file).unwrap();
        assert_eq!(State::load(&file).unwrap().leaving["org.example.shelf"], leaving);
        std::fs::write(&file, r#"{"format":1,"leaving":{"org.example.shelf":["token"]}}"#).unwrap();
        assert_eq!(State::load(&file).unwrap().leaving["org.example.shelf"], Leaving { generation: 0, secrets: vec!["token".into()], vault: 0 });
        // A record and a removal of before vaults: their secrets are under the id alone.
        std::fs::write(&file, r#"{"format":1,"plugins":{"org.example.shelf":{"secrets":["token"]}},"leaving":{"org.example.other":{"generation":5,"secrets":[]}}}"#).unwrap();
        let old = State::load(&file).unwrap();
        assert_eq!((old.plugins["org.example.shelf"].vault, old.leaving["org.example.other"].vault), (0, 0));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_origin_has_one_spelling() {
        assert_eq!(normal_origin("HTTPS://Media.Example.com/").unwrap(), "https://media.example.com:443");
        assert_eq!(normal_origin(" http://192.168.1.20:8420/web/index.html ").unwrap(), "http://192.168.1.20:8420");
        assert_eq!(normal_origin("http://[fd00::1]:8420").unwrap(), "http://[fd00::1]:8420");
        for bad in ["media.example.com", "ftp://example.com", "https://user:pw@example.com", "https://", "file:///etc/passwd", ""] {
            assert!(normal_origin(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_secret_has_a_plain_name() {
        assert!(valid_secret_key("token") && valid_secret_key("server.1_token-a"));
        for bad in ["", "Token", "a b", "a/b", &"a".repeat(65)] {
            assert!(!valid_secret_key(bad), "{bad}");
        }
    }
}
