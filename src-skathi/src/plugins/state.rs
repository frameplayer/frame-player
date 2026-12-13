//! What the viewer decided about each plugin, kept by the host in `plugins/state.json`: whether it
//! is on, which package they approved (by its hash, with the hosts that package named), which
//! addresses of their own they let it reach, and the names of the secrets it keeps.
//!
//! The host keeps this, not the page's storage, because the host is what enforces it: a request
//! of a plugin is answered from this record alone, so nothing the page or a package on disk says
//! later widens what was approved.
use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::manifest::Manifest;

pub const MAX_ORIGINS: usize = 8;
pub const MAX_SECRETS: usize = 16;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Record {
    pub enabled: bool,
    /// The hash of the package the viewer approved; empty for one they have not.
    pub approved: String,
    /// The approved package's `hosts` and `userHosts`.
    pub hosts: Vec<String>,
    pub user_hosts: bool,
    /// Addresses the viewer granted: `scheme://host:port`, as [`normal_origin`] writes them.
    pub origins: Vec<String>,
    /// The names of the secrets kept for the plugin: neither system store lists its items, and
    /// removing a plugin has to remove them.
    pub secrets: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub plugins: BTreeMap<String, Record>,
}

impl State {
    /// The record as it is on disk; a missing or unreadable file is a state with no plugin approved.
    pub fn load(file: &Path) -> State {
        std::fs::read(file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
    }

    pub fn save(&self, file: &Path) -> Result<(), String> {
        let err = |e: std::io::Error| format!("saving the plugins' state: {e}");
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(err)?;
        }
        let staging = file.with_extension("json.new");
        std::fs::write(&staging, serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?).map_err(err)?;
        std::fs::rename(&staging, file).map_err(err)
    }

    /// Whether the plugin may act at all: on, and running the very package that was approved.
    pub fn active(&self, id: &str) -> Option<&Record> {
        self.plugins.get(id).filter(|r| r.enabled && !r.approved.is_empty())
    }

    /// Records the viewer's approval of a package. A grant to an address stays only while the
    /// package still says it asks for such addresses.
    pub fn approve(&mut self, manifest: &Manifest, hash: &str) {
        let record = self.plugins.entry(manifest.id.clone()).or_default();
        record.approved = hash.to_string();
        record.hosts = manifest.hosts.clone();
        record.user_hosts = manifest.user_hosts;
        if !manifest.user_hosts {
            record.origins.clear();
        }
    }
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

/// A secret's name: what a key of the system's store can carry on both systems.
pub fn valid_secret_key(key: &str) -> bool {
    (1..=64).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(user_hosts: bool) -> Manifest {
        Manifest::parse(
            format!(r#"{{"manifest":1,"id":"org.example.shelf","name":"Shelf","version":"1.0.0","api":1,"main":"main.js","hosts":["api.example.com"],"userHosts":{user_hosts}}}"#).as_bytes(),
        )
        .unwrap()
    }

    #[test]
    fn a_plugin_acts_only_while_on_and_approved() {
        let mut state = State::default();
        assert!(state.active("org.example.shelf").is_none());
        state.approve(&manifest(true), "abc");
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
        state.approve(&manifest(true), "a");
        state.plugins.get_mut("org.example.shelf").unwrap().origins.push("http://192.168.1.20:8096".into());
        state.approve(&manifest(true), "b");
        assert_eq!(state.plugins["org.example.shelf"].origins.len(), 1);
        state.approve(&manifest(false), "c");
        assert!(state.plugins["org.example.shelf"].origins.is_empty());
    }

    #[test]
    fn the_state_survives_a_round_trip_and_a_broken_file_is_an_empty_state() {
        let dir = super::super::package::tests::temp_dir("state");
        let file = dir.join("state.json");
        let mut state = State::default();
        state.approve(&manifest(true), "abc");
        state.save(&file).unwrap();
        assert_eq!(State::load(&file), state);
        std::fs::write(&file, "{ not json").unwrap();
        assert_eq!(State::load(&file), State::default());
        assert_eq!(State::load(&dir.join("missing.json")), State::default());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_origin_has_one_spelling() {
        assert_eq!(normal_origin("HTTPS://Media.Example.com/").unwrap(), "https://media.example.com:443");
        assert_eq!(normal_origin(" http://192.168.1.20:8096/web/index.html ").unwrap(), "http://192.168.1.20:8096");
        assert_eq!(normal_origin("http://[fd00::1]:8096").unwrap(), "http://[fd00::1]:8096");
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
