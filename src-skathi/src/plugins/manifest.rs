//! A plugin's manifest, `plugin.json`: who it is, which version of the plugin API it was written
//! for, and what it asks for. Everything the player shows about a plugin before running a line of
//! it comes from here, so every field is held to a shape and a length, and a manifest that breaks
//! one is refused whole rather than shown in part.
//!
//! A field this version does not know is ignored: a manifest written for a later player still reads.
use serde::{Deserialize, Serialize};

/// The plugin API this player speaks. A manifest written for a later one is read and shown, and the
/// plugin cannot be switched on (`Store::set_enabled`).
pub const API: u32 = 1;

/// The script of a package: one ES module with everything in it.
pub const MAIN: &str = "main.js";

const MAX_HOSTS: usize = 16;
const MAX_SECTIONS: usize = 4;

/// What a plugin may ask for. What it did not ask for is absent in its isolate, and refused here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Permission {
    #[serde(rename = "net")]
    Net,
    #[serde(rename = "storage")]
    Storage,
    #[serde(rename = "storage.synced")]
    StorageSynced,
    #[serde(rename = "secrets")]
    Secrets,
    #[serde(rename = "player.open")]
    PlayerOpen,
    #[serde(rename = "playback")]
    Playback,
    #[serde(rename = "catalog.open")]
    CatalogOpen,
    #[serde(rename = "toast")]
    Toast,
    #[serde(rename = "image")]
    Image,
    /// Opens an `https` page in the viewer's browser, or an `http` one of a server they allowed the plugin, in answer
    /// to their press (`app.openExternal`).
    #[serde(rename = "browser")]
    Browser,
}

/// One entry of `permissions`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub name: Permission,
    /// The key of the package's own text that says why (`locales/*.json`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Asked for when it is first needed; until the viewer says yes it is not granted.
    #[serde(default)]
    pub optional: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    /// The plugin's identity: its folder, its partition, the name its secrets and its data are filed under.
    pub id: String,
    pub name: String,
    pub version: String,
    pub api: u32,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub description: String,
    /// The plugin's own mark: the path data of a line glyph in a 24 by 24 box. The player draws it
    /// as it draws its own glyphs, in its own stroke and the colour of the text around it, so a mark
    /// has no colour, no fill and no way to name a file or an address.
    #[serde(default)]
    pub glyph: String,
    /// The plugin's coloured icon, a small square PNG as a data URL (`icon.rs`); empty without one. Its
    /// author names a file, and `fp-plugin` puts the picture here: a player that knows only the three
    /// kinds of file of a package would count another hash for one with a fourth, and refuse it. One that is
    /// not such a picture is none ([`shown`]).
    #[serde(default, deserialize_with = "icon_or_none")]
    pub icon: String,
    /// The plugin's own colour, `#rrggbb` in lower case; empty without one. It tints what the icon
    /// stands on, and no button of the player's.
    #[serde(default, deserialize_with = "accent_or_none")]
    pub accent: String,
    /// Hosts the plugin talks to, fixed by its author: `api.example.com`, `*.example.com`, with
    /// an optional `:port`. HTTPS only, and (Skathi's rule) only while the name resolves to a public address.
    #[serde(default)]
    pub hosts: Vec<String>,
    /// Hosts the player may load from for the plugin, and its script may not fetch from: the film, its subtitle
    /// files, what its playlist names, the pictures of its interface. The same entries as `hosts`.
    #[serde(default)]
    pub media_hosts: Vec<String>,
    /// The plugin talks to an address the viewer gives it (a server of their own). Each address is
    /// granted by the viewer, one at a time (`state.rs`), and only a plugin that says this may ask.
    #[serde(default)]
    pub user_hosts: bool,
    #[serde(default)]
    pub permissions: Vec<Ask>,
    /// The plugin's sections of the start screen.
    #[serde(default)]
    pub sections: Vec<Section>,
    /// The plugin has settings of its own to show.
    #[serde(default)]
    pub settings: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub search: bool,
}

/// One entry of `hosts`, parsed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostRule {
    /// `http` only for a plugin run from its author's folder.
    pub scheme: &'static str,
    /// Lower case, without the `*.`.
    pub name: String,
    /// `*.name`: any name under it, and never the name itself.
    pub wildcard: bool,
    /// The scheme's own where the entry names none.
    pub port: u16,
}

impl HostRule {
    pub fn matches(&self, scheme: &str, host: &str, port: u16) -> bool {
        if scheme != self.scheme || port != self.port {
            return false;
        }
        let host = host.to_ascii_lowercase();
        if self.wildcard {
            host.len() > self.name.len() + 1 && host.ends_with(&self.name) && host.as_bytes()[host.len() - self.name.len() - 1] == b'.'
        } else {
            host == self.name
        }
    }

    /// The rule as a URLPattern for an isolate's `net.fetch`.
    pub fn pattern(&self) -> String {
        let star = if self.wildcard { "*." } else { "" };
        pattern(self.scheme, &format!("{star}{}", self.name), self.port)
    }
}

/// `scheme://host:port/*`. The port is written only where it is not the scheme's own, and the colons
/// of an IPv6 address are escaped: a bare one begins a named group in a URLPattern.
pub fn pattern(scheme: &str, host: &str, port: u16) -> String {
    let host = if host.starts_with('[') { host.replace(':', "\\:") } else { host.to_string() };
    match (scheme, port) {
        ("https", 443) | ("http", 80) => format!("{scheme}://{host}/*"),
        _ => format!("{scheme}://{host}:{port}/*"),
    }
}

fn plain(text: &str, what: &str, max: usize, required: bool) -> Result<(), String> {
    if required && text.trim().is_empty() {
        return Err(format!("{what} is empty"));
    }
    if text.chars().count() > max {
        return Err(format!("{what} is longer than {max} characters"));
    }
    if text.chars().any(char::is_control) {
        return Err(format!("{what} has a control character"));
    }
    Ok(())
}

/// An identifier: lower-case letters, digits, and single `.` or `-` between them. It becomes a folder's
/// name, so what Windows keeps for its devices (`con`, `com1.x`) is not one, nor what the host keeps
/// beside those folders (`state.json` and the names `disk::write` and `State::load` make of it).
pub fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    (3..=64).contains(&bytes.len())
        && bytes.first().is_some_and(u8::is_ascii_alphanumeric)
        && bytes.last().is_some_and(u8::is_ascii_alphanumeric)
        && bytes.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'.' || *b == b'-')
        && !bytes.windows(2).any(|w| !w[0].is_ascii_alphanumeric() && !w[1].is_ascii_alphanumeric())
        && !device_name(id)
        && !id.strip_prefix("state.json").is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
}

fn device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("");
    matches!(stem, "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit())
}

/// The longest path data a glyph may be: several times what a 24 px line drawing needs.
const MAX_GLYPH: usize = 2048;

/// Path data and nothing else: the letters of a path's commands, digits, and what stands between
/// numbers, beginning with a move. Whatever such a text draws, it is lines in a box of the player's
/// own; it cannot carry markup, a style or an address.
pub fn valid_glyph(d: &str) -> bool {
    d.len() <= MAX_GLYPH
        && d.trim_start().starts_with(['M', 'm'])
        && d.bytes().all(|b| b.is_ascii_digit() || b" .,-+eEMmLlHhVvCcSsQqTtAaZz".contains(&b))
}

/// A colour as an accent is written: `#` and six hex digits.
pub fn valid_accent(colour: &str) -> bool {
    colour.strip_prefix('#').is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// How a plugin looks is no reason not to run it: a value of any other kind is read as none. An installed
/// package from before these fields may say something else in them, and refused for it, it could only be
/// removed, with everything it keeps. The kit and the catalog's check refuse a bad one.
fn shown<'de, D: serde::Deserializer<'de>>(from: D, read: impl Fn(String) -> Option<String>) -> Result<String, D::Error> {
    Ok(match serde_json::Value::deserialize(from)? {
        serde_json::Value::String(text) => read(text).unwrap_or_default(),
        _ => String::new(),
    })
}

fn icon_or_none<'de, D: serde::Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    shown(from, |icon| super::icon::png_of(&icon).is_ok().then_some(icon))
}

fn accent_or_none<'de, D: serde::Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    shown(from, |accent| valid_accent(&accent).then(|| accent.to_ascii_lowercase()))
}

/// The key of a text in `locales/*.json`.
fn valid_text_key(key: &str) -> bool {
    (1..=100).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// A language as a locale file is named: `en`, `zh`, `pt-BR`. Not the codes Windows keeps for its
/// devices (`con`, `nul`): before Windows 11 `con.json` is the console in whatever folder it is asked for.
pub fn valid_language(code: &str) -> bool {
    let mut parts = code.split('-');
    let primary = parts.next().unwrap_or("");
    let ok_primary = (2..=3).contains(&primary.len()) && primary.bytes().all(|b| b.is_ascii_lowercase()) && !device_name(code);
    let rest: Vec<&str> = parts.collect();
    ok_primary && rest.len() <= 1 && rest.iter().all(|p| (2..=4).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// A host an author may name: a DNS name of two labels or more whose last is letters, so never an
/// address, `localhost` or a bare machine name. Those are reached only by the viewer's own grant.
///
/// `dev`, for a plugin run from its author's folder: any host, `localhost` and an address too, and
/// `http://` in front of it.
pub fn parse_host_rule(entry: &str, dev: bool) -> Result<HostRule, String> {
    let bad = || format!("host \"{entry}\" is not a public host name");
    let lower = entry.trim().to_ascii_lowercase();
    let (scheme, lower, port_of_scheme) = match lower.strip_prefix("http://") {
        Some(rest) if dev => ("http", rest, 80),
        _ => ("https", lower.as_str(), 443),
    };
    let (wildcard, rest) = match lower.strip_prefix("*.") {
        Some(rest) => (true, rest),
        None => (false, lower),
    };
    let (name, port) = match rest.rsplit_once(':') {
        // Digits only: `parse` would take a sign as well, which the page refuses.
        Some((name, port)) => (name, port.bytes().all(|b| b.is_ascii_digit()).then_some(port).and_then(|p| p.parse::<u16>().ok()).filter(|p| *p != 0).ok_or_else(bad)?),
        None => (rest, port_of_scheme),
    };
    let labels: Vec<&str> = name.split('.').collect();
    let label_ok = |l: &&str| {
        !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    let tld_ok = labels.last().is_some_and(|l| l.len() >= 2 && l.bytes().all(|b| b.is_ascii_lowercase()));
    // `.local`, `.lan`, `.home.arpa` and the like are a network's own names, not the world's.
    let private = matches!(labels.last().copied(), Some("local" | "lan" | "internal" | "home" | "localhost" | "arpa" | "test" | "invalid" | "example"));
    if name.len() > 253 || !labels.iter().all(label_ok) || (!dev && (labels.len() < 2 || !tld_ok || private)) {
        return Err(bad());
    }
    Ok(HostRule { scheme, name: name.to_string(), wildcard, port })
}

impl Manifest {
    /// Reads and checks a manifest. The error is a sentence for the settings' list. `dev`: the
    /// manifest of a folder its author runs it from (`parse_host_rule`).
    pub fn parse(bytes: &[u8], dev: bool) -> Result<Manifest, String> {
        // Every version first: a later API may know permissions this player cannot name.
        #[derive(Deserialize)]
        struct Api {
            api: Option<u32>,
        }
        let api = serde_json::from_slice::<Api>(bytes).ok().and_then(|a| a.api).unwrap_or(API);
        let m: Manifest = serde_json::from_slice(bytes).map_err(|e| match api > API {
            true => format!("the plugin is written for API {api}, this player speaks {API}"),
            false => format!("plugin.json: {e}"),
        })?;
        m.check(dev)?;
        Ok(m)
    }

    fn check(&self, dev: bool) -> Result<(), String> {
        if !valid_id(&self.id) {
            return Err("the plugin's id must be 3 to 64 lower-case letters, digits, dots and hyphens".into());
        }
        plain(&self.name, "the name", 60, true)?;
        semver::Version::parse(&self.version).map_err(|e| format!("the version \"{}\": {e}", self.version))?;
        if self.api == 0 {
            return Err("the API version must be 1 or more".into());
        }
        plain(&self.author, "the author", 80, false)?;
        plain(&self.description, "the description", 300, false)?;
        if !self.glyph.is_empty() && !valid_glyph(&self.glyph) {
            return Err("the glyph must be the path data of a line drawing in a 24 by 24 box".into());
        }
        if self.hosts.len() > MAX_HOSTS {
            return Err(format!("more than {MAX_HOSTS} hosts"));
        }
        if self.media_hosts.len() > MAX_HOSTS {
            return Err(format!("more than {MAX_HOSTS} media hosts"));
        }
        for host in self.hosts.iter().chain(&self.media_hosts) {
            parse_host_rule(host, dev)?;
        }
        for (i, ask) in self.permissions.iter().enumerate() {
            let name = serde_json::to_value(ask.name).map(|v| v.to_string()).unwrap_or_default();
            if self.permissions[..i].iter().any(|p| p.name == ask.name) {
                return Err(format!("the permission {name} is listed twice"));
            }
            if ask.reason.as_deref().is_some_and(|key| !valid_text_key(key)) {
                return Err(format!("the reason of {name} must be the key of a text"));
            }
            // Its module has no call that could be refused, and code that imports it does not start without it.
            if ask.optional && ask.name == Permission::Image {
                return Err(format!("the permission {name} cannot be optional"));
            }
        }
        // The consent sheet shows the hosts under this permission: the one without the other would be
        // a line that says nothing, or addresses nobody was told about.
        if self.asks(Permission::Net) != (!self.hosts.is_empty() || self.user_hosts) {
            return Err("the permission \"net\" goes with \"hosts\" or \"userHosts\", and they with it".into());
        }
        // Without one of these nothing of the plugin's is ever loaded from them. They need no `net`: the
        // requests are the player's, and the sheet has a line of its own for them.
        if !self.media_hosts.is_empty() && !self.asks(Permission::PlayerOpen) && self.sections.is_empty() && !self.settings {
            return Err("\"mediaHosts\" goes with the permission \"player.open\", a section or \"settings\"".into());
        }
        if self.sections.len() > MAX_SECTIONS {
            return Err(format!("more than {MAX_SECTIONS} sections"));
        }
        for (i, section) in self.sections.iter().enumerate() {
            let id_ok = (1..=32).contains(&section.id.len()) && section.id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
            if !id_ok {
                return Err(format!("section {}: the id must be 1 to 32 lower-case letters, digits and hyphens", i + 1));
            }
            if self.sections[..i].iter().any(|s| s.id == section.id) {
                return Err(format!("section \"{}\" is listed twice", section.id));
            }
            plain(&section.title, "a section's title", 40, true)?;
        }
        Ok(())
    }

    pub fn asks(&self, permission: Permission) -> bool {
        self.permissions.iter().any(|p| p.name == permission)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(patch: serde_json::Value) -> Result<Manifest, String> {
        let mut base = serde_json::json!({
            "id": "org.example.shelf", "name": "Shelf", "version": "1.2.3", "api": 1
        });
        for (k, v) in patch.as_object().unwrap() {
            base[k] = v.clone();
        }
        Manifest::parse(base.to_string().as_bytes(), false)
    }

    #[test]
    fn a_minimal_manifest_reads_and_an_unknown_field_is_ignored() {
        let m = manifest(serde_json::json!({ "future": { "x": 1 } })).unwrap();
        assert_eq!((m.id.as_str(), m.api, m.user_hosts, m.settings), ("org.example.shelf", 1, false, false));
        assert!(m.hosts.is_empty() && m.sections.is_empty());
    }

    #[test]
    fn an_id_is_a_safe_folder_name() {
        for id in ["abc", "org.example.shelf", "a-b.c9", "com.example", "console", "com10", "state.jsonx", "my.state.json"] {
            assert!(valid_id(id), "{id}");
        }
        for id in ["", "ab", "Org.example", "a..b", "a.-b", ".abc", "abc.", "a/b", "a b", "../x", "con", "aux.example", "com1", "lpt9.x", "state.json", "state.json.new", "state.json.broken", &"a".repeat(65)] {
            assert!(!valid_id(id), "{id}");
        }
    }

    #[test]
    fn a_host_is_a_public_name() {
        assert_eq!(parse_host_rule("API.Example.com", false).unwrap(), HostRule { scheme: "https", name: "api.example.com".into(), wildcard: false, port: 443 });
        assert_eq!(parse_host_rule("*.example.org:8443", false).unwrap(), HostRule { scheme: "https", name: "example.org".into(), wildcard: true, port: 8443 });
        assert!(parse_host_rule("example.org:+443", false).is_err() && parse_host_rule("example.org:", false).is_err());
        assert_eq!(parse_host_rule("example.org:443", false).unwrap().port, 443);
        for host in ["localhost", "nas", "192.168.1.10", "10.0.0.1:8420", "[::1]", "nas.local", "router.lan", "*", "*.com", "a..b.com", "-a.com", "example.com:0", "example.com:99999", "https://example.com", "example.com/path"] {
            assert!(parse_host_rule(host, false).is_err(), "{host}");
        }
    }

    #[test]
    fn a_rule_matches_its_name_and_port_only() {
        let exact = parse_host_rule("api.example.com", false).unwrap();
        assert!(exact.matches("https", "API.example.com", 443));
        assert!(!exact.matches("https", "api.example.com", 8443));
        assert!(!exact.matches("https", "x.api.example.com", 443));
        assert!(!exact.matches("https", "evilapi.example.com", 443));
        let wild = parse_host_rule("*.example.com", false).unwrap();
        assert!(wild.matches("https", "a.example.com", 443) && wild.matches("https", "a.b.example.com", 443));
        assert!(!wild.matches("https", "example.com", 443));
        assert!(!wild.matches("https", "badexample.com", 443));
    }

    #[test]
    fn what_the_settings_show_is_held_to_a_length() {
        assert!(manifest(serde_json::json!({ "name": "" })).is_err());
        assert!(manifest(serde_json::json!({ "name": "x".repeat(61) })).is_err());
        assert!(manifest(serde_json::json!({ "name": "a\nb" })).is_err());
        assert!(manifest(serde_json::json!({ "version": "1.0" })).is_err());
        assert!(manifest(serde_json::json!({ "api": 0 })).is_err());
        for glyph in ["M4 4h16v16H4z", "m12 3.5c-2.5 0-9 12-8 14s15 2.2 16 0S14.5 3.5 12 3.5z M9 14a3 3 0 1 0 6 0", "M1e1 2L20,20"] {
            assert!(manifest(serde_json::json!({ "glyph": glyph })).is_ok(), "{glyph}");
        }
        // Not a path: a file, an address, markup, a path that does not begin with a move.
        let long = format!("M0 0{}", "l1 1".repeat(600));
        for glyph in ["icon.png", "url(https://example.com/x.svg)", "<path d=\"M0 0\"/>", "L4 4h16", "M4 4\" onload=\"x", "M4 4;fill:red", " ", long.as_str()] {
            assert!(manifest(serde_json::json!({ "glyph": glyph })).is_err(), "{glyph}");
        }
        assert!(manifest(serde_json::json!({ "hosts": ["192.168.1.2"], "permissions": [{ "name": "net" }] })).is_err());
        assert!(manifest(serde_json::json!({ "sections": [{ "id": "Lib", "title": "x" }] })).is_err());
        assert!(manifest(serde_json::json!({ "sections": [{ "id": "a", "title": "x" }, { "id": "a", "title": "y" }] })).is_err());
        let ok = manifest(serde_json::json!({ "sections": [{ "id": "library", "title": "Library", "search": true }], "userHosts": true, "settings": true, "permissions": [{ "name": "net" }] })).unwrap();
        assert!(ok.sections[0].search && ok.user_hosts && ok.settings);
    }

    #[test]
    fn a_bad_icon_or_accent_is_none_and_the_plugin_is_read_all_the_same() {
        use crate::plugins::icon::tests::{data_url, png};
        let plain = manifest(serde_json::json!({})).unwrap();
        assert!(plain.icon.is_empty() && plain.accent.is_empty());
        let icon = data_url(&png(128, 128));
        let m = manifest(serde_json::json!({ "icon": icon, "accent": "#22B8C9" })).unwrap();
        assert_eq!((m.icon, m.accent.as_str()), (icon, "#22b8c9"), "the accent in lower case");
        use serde_json::json;
        for bad in [json!("icon.png"), json!(data_url(b"GIF89a")), json!(data_url(&png(128, 64))), json!(7), json!(null), json!({ "src": "icon.png" })] {
            assert_eq!(manifest(json!({ "icon": bad })).unwrap().icon, "", "{bad}");
        }
        for bad in [json!("22b8c9"), json!("#22b"), json!("#22b8c9ff"), json!("#22b8cg"), json!("red"), json!("#+2b8c9"), json!("#22b8c9;"), json!(7), json!(null)] {
            assert_eq!(manifest(json!({ "accent": bad })).unwrap().accent, "", "{bad}");
        }
    }

    #[test]
    fn a_rule_is_a_pattern_of_its_own_scheme_and_port() {
        for (entry, want) in [
            ("api.example.com", "https://api.example.com/*"),
            ("*.example.com", "https://*.example.com/*"),
            ("api.example.com:8443", "https://api.example.com:8443/*"),
        ] {
            assert_eq!(parse_host_rule(entry, false).unwrap().pattern(), want);
        }
        assert_eq!(pattern("http", "[fd00::1]", 8420), "http://[fd00\\:\\:1]:8420/*");
    }

    #[test]
    fn plain_http_and_this_machine_are_a_developers_alone() {
        for (entry, want) in [("http://localhost:8080", "http://localhost:8080/*"), ("http://127.0.0.1", "http://127.0.0.1/*"), ("localhost:8443", "https://localhost:8443/*")] {
            assert!(parse_host_rule(entry, false).is_err(), "{entry}");
            assert_eq!(parse_host_rule(entry, true).unwrap().pattern(), want);
        }
        assert!(parse_host_rule("http://", true).is_err() && parse_host_rule("http://a/b", true).is_err());
    }

    #[test]
    fn a_permission_is_known_listed_once_and_goes_with_its_hosts() {
        let ok = manifest(serde_json::json!({ "permissions": [{ "name": "storage.synced" }, { "name": "secrets", "reason": "why.secrets", "optional": true }] })).unwrap();
        assert!(ok.asks(Permission::StorageSynced) && ok.asks(Permission::Secrets) && !ok.asks(Permission::Storage));
        assert!(ok.permissions[1].optional && !ok.permissions[0].optional);
        for bad in [
            serde_json::json!({ "permissions": [{ "name": "files" }] }),
            serde_json::json!({ "permissions": [{ "name": "toast" }, { "name": "toast" }] }),
            serde_json::json!({ "permissions": [{ "name": "toast", "reason": "<b>" }] }),
            serde_json::json!({ "permissions": [{ "name": "image", "optional": true }] }),
            serde_json::json!({ "permissions": [{ "name": "net" }] }),
            serde_json::json!({ "hosts": ["api.example.com"] }),
            serde_json::json!({ "userHosts": true }),
        ] {
            assert!(manifest(bad.clone()).is_err(), "{bad}");
        }
        let later = manifest(serde_json::json!({ "api": 2, "permissions": [{ "name": "files" }] })).unwrap_err();
        assert!(later.contains("API 2"), "{later}");
        assert_eq!(manifest(serde_json::json!({ "api": 2 })).unwrap().api, 2);
    }

    #[test]
    fn media_hosts_are_hosts_that_go_with_something_to_show_and_need_no_net() {
        let open = serde_json::json!([{ "name": "player.open" }]);
        let with = |hosts: &[&str]| manifest(serde_json::json!({ "mediaHosts": hosts, "permissions": open }));
        assert_eq!(with(&["video.example.com", "*.example.net:8443"]).unwrap().media_hosts.len(), 2);
        for bad in ["localhost", "192.168.1.2", "nas.local", "https://video.example.com", "http://video.example.com", "*", "video.example.com/x"] {
            assert!(with(&[bad]).is_err(), "{bad}");
        }
        let many: Vec<String> = (0..17).map(|n| format!("v{n}.example.com")).collect();
        assert!(with(&many.iter().map(String::as_str).collect::<Vec<_>>()).is_err());
        let alone = |more: serde_json::Value| {
            let mut patch = more;
            patch["mediaHosts"] = serde_json::json!(["video.example.com"]);
            manifest(patch)
        };
        assert!(alone(serde_json::json!({})).is_err());
        assert!(alone(serde_json::json!({ "permissions": [{ "name": "toast" }] })).is_err());
        assert!(alone(serde_json::json!({ "permissions": [{ "name": "net" }, { "name": "player.open" }] })).is_err(), "it does not stand for `hosts`");
        assert!(alone(serde_json::json!({ "settings": true })).is_ok());
        assert!(alone(serde_json::json!({ "sections": [{ "id": "a", "title": "x" }] })).is_ok());
    }

    #[test]
    fn a_language_names_a_locale_file() {
        for code in ["en", "ru", "zh", "pt-BR", "zh-Hans"] {
            assert!(valid_language(code), "{code}");
        }
        for code in ["", "e", "EN", "en_US", "en-", "../en", "en-US-x", "con", "nul"] {
            assert!(!valid_language(code), "{code}");
        }
    }
}
