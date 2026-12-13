//! A plugin's manifest, `plugin.json`: who it is, which version of the plugin API it was written
//! for, and what it asks for. Everything the player shows about a plugin before running a line of
//! it comes from here, so every field is held to a shape and a length, and a manifest that breaks
//! one is refused whole rather than shown in part.
//!
//! A field this version does not know is ignored: a manifest written for a later player still reads.
use serde::{Deserialize, Serialize};

/// The manifest's own format. A file that says another number is not read.
pub const MANIFEST_VERSION: u32 = 1;

const MAX_HOSTS: usize = 16;
const MAX_SECTIONS: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub manifest: u32,
    /// The plugin's identity: its folder, the name its secrets and its data are filed under.
    pub id: String,
    pub name: String,
    pub version: String,
    /// The version of the plugin API the code was written for. Whether this player still speaks
    /// it is the page's to say (`lib/plugins/compat.ts`): the host only carries the number.
    pub api: u32,
    /// The script, a file of the package's root.
    pub main: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub homepage: String,
    /// The plugin's own mark: the path data of a line glyph in a 24 by 24 box. The player draws it
    /// as it draws its own glyphs, in its own stroke and the colour of the text around it, so a mark
    /// has no colour, no fill and no way to name a file or an address.
    #[serde(default)]
    pub glyph: String,
    /// Hosts the plugin talks to, fixed by its author: `api.example.com`, `*.example.com`, with
    /// an optional `:port`. HTTPS only, and only while the name resolves to a public address.
    #[serde(default)]
    pub hosts: Vec<String>,
    /// The plugin talks to an address the viewer gives it (a server of their own). Each address is
    /// granted by the viewer, one at a time (`state.rs`), and only a plugin that says this may ask.
    #[serde(default)]
    pub user_hosts: bool,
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
    /// Lower case, without the `*.`.
    pub name: String,
    /// `*.name`: any name under it, and never the name itself.
    pub wildcard: bool,
    /// 443 where the entry names none.
    pub port: u16,
}

impl HostRule {
    pub fn matches(&self, host: &str, port: u16) -> bool {
        if port != self.port {
            return false;
        }
        let host = host.to_ascii_lowercase();
        if self.wildcard {
            host.len() > self.name.len() + 1 && host.ends_with(&self.name) && host.as_bytes()[host.len() - self.name.len() - 1] == b'.'
        } else {
            host == self.name
        }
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

/// An identifier: lower-case letters, digits, and single `.` or `-` between them.
pub fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    (3..=64).contains(&bytes.len())
        && bytes.first().is_some_and(u8::is_ascii_alphanumeric)
        && bytes.last().is_some_and(u8::is_ascii_alphanumeric)
        && bytes.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'.' || *b == b'-')
        && !bytes.windows(2).any(|w| !w[0].is_ascii_alphanumeric() && !w[1].is_ascii_alphanumeric())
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

/// A file of the package's root: a name, never a path.
pub fn valid_file_name(name: &str, extension: &str) -> bool {
    let bytes = name.as_bytes();
    name.len() <= 64
        && name.len() > extension.len()
        && name.ends_with(extension)
        && bytes.first().is_some_and(u8::is_ascii_alphanumeric)
        && bytes.iter().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !name.contains("..")
}

/// A language as a locale file is named: `en`, `zh`, `pt-BR`.
pub fn valid_language(code: &str) -> bool {
    let mut parts = code.split('-');
    let primary = parts.next().unwrap_or("");
    let ok_primary = (2..=3).contains(&primary.len()) && primary.bytes().all(|b| b.is_ascii_lowercase());
    let rest: Vec<&str> = parts.collect();
    ok_primary && rest.len() <= 1 && rest.iter().all(|p| (2..=4).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// A host an author may name: a DNS name of two labels or more whose last is letters, so never an
/// address, `localhost` or a bare machine name. Those are reached only by the viewer's own grant.
pub fn parse_host_rule(entry: &str) -> Result<HostRule, String> {
    let bad = || format!("host \"{entry}\" is not a public host name");
    let lower = entry.trim().to_ascii_lowercase();
    let (wildcard, rest) = match lower.strip_prefix("*.") {
        Some(rest) => (true, rest),
        None => (false, lower.as_str()),
    };
    let (name, port) = match rest.rsplit_once(':') {
        Some((name, port)) => (name, port.parse::<u16>().ok().filter(|p| *p != 0).ok_or_else(bad)?),
        None => (rest, 443),
    };
    let labels: Vec<&str> = name.split('.').collect();
    let label_ok = |l: &&str| {
        !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    let tld_ok = labels.last().is_some_and(|l| l.len() >= 2 && l.bytes().all(|b| b.is_ascii_lowercase()));
    // `.local`, `.lan`, `.home.arpa` and the like are a network's own names, not the world's.
    let private = matches!(labels.last().copied(), Some("local" | "lan" | "internal" | "home" | "localhost" | "arpa" | "test" | "invalid" | "example"));
    if name.len() > 253 || labels.len() < 2 || !labels.iter().all(label_ok) || !tld_ok || private {
        return Err(bad());
    }
    Ok(HostRule { name: name.to_string(), wildcard, port })
}

impl Manifest {
    /// Reads and checks a manifest. The error is a sentence for the settings' list.
    pub fn parse(bytes: &[u8]) -> Result<Manifest, String> {
        let m: Manifest = serde_json::from_slice(bytes).map_err(|e| format!("plugin.json: {e}"))?;
        m.check()?;
        Ok(m)
    }

    fn check(&self) -> Result<(), String> {
        if self.manifest != MANIFEST_VERSION {
            return Err(format!("plugin.json is format {}, this player reads format {MANIFEST_VERSION}", self.manifest));
        }
        if !valid_id(&self.id) {
            return Err("the plugin's id must be 3 to 64 lower-case letters, digits, dots and hyphens".into());
        }
        plain(&self.name, "the name", 60, true)?;
        semver::Version::parse(&self.version).map_err(|e| format!("the version \"{}\": {e}", self.version))?;
        if self.api == 0 {
            return Err("the API version must be 1 or more".into());
        }
        if !valid_file_name(&self.main, ".js") {
            return Err(format!("the script \"{}\" must be a .js file in the package's root", self.main));
        }
        plain(&self.author, "the author", 80, false)?;
        plain(&self.description, "the description", 300, false)?;
        plain(&self.homepage, "the home page", 200, false)?;
        if !self.homepage.is_empty() && !self.homepage.starts_with("https://") {
            return Err("the home page must be an https address".into());
        }
        if !self.glyph.is_empty() && !valid_glyph(&self.glyph) {
            return Err("the glyph must be the path data of a line drawing in a 24 by 24 box".into());
        }
        if self.hosts.len() > MAX_HOSTS {
            return Err(format!("more than {MAX_HOSTS} hosts"));
        }
        self.host_rules()?;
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

    pub fn host_rules(&self) -> Result<Vec<HostRule>, String> {
        self.hosts.iter().map(|h| parse_host_rule(h)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(patch: serde_json::Value) -> Result<Manifest, String> {
        let mut base = serde_json::json!({
            "manifest": 1, "id": "org.example.shelf", "name": "Shelf", "version": "1.2.3", "api": 1, "main": "main.js"
        });
        for (k, v) in patch.as_object().unwrap() {
            base[k] = v.clone();
        }
        Manifest::parse(base.to_string().as_bytes())
    }

    #[test]
    fn a_minimal_manifest_reads_and_an_unknown_field_is_ignored() {
        let m = manifest(serde_json::json!({ "future": { "x": 1 } })).unwrap();
        assert_eq!((m.id.as_str(), m.api, m.user_hosts, m.settings), ("org.example.shelf", 1, false, false));
        assert!(m.hosts.is_empty() && m.sections.is_empty());
    }

    #[test]
    fn an_id_is_a_safe_folder_name() {
        for id in ["abc", "org.example.shelf", "a-b.c9"] {
            assert!(valid_id(id), "{id}");
        }
        for id in ["", "ab", "Org.example", "a..b", "a.-b", ".abc", "abc.", "a/b", "a b", "../x", &"a".repeat(65)] {
            assert!(!valid_id(id), "{id}");
        }
    }

    #[test]
    fn the_script_is_a_file_of_the_root() {
        assert!(manifest(serde_json::json!({ "main": "plugin.min.js" })).is_ok());
        for main in ["../main.js", "dir/main.js", "main.mjs", ".js", "main.js/", "a\\b.js"] {
            assert!(manifest(serde_json::json!({ "main": main })).is_err(), "{main}");
        }
    }

    #[test]
    fn a_host_is_a_public_name() {
        assert_eq!(parse_host_rule("API.Example.com").unwrap(), HostRule { name: "api.example.com".into(), wildcard: false, port: 443 });
        assert_eq!(parse_host_rule("*.example.org:8443").unwrap(), HostRule { name: "example.org".into(), wildcard: true, port: 8443 });
        for host in ["localhost", "nas", "192.168.1.10", "10.0.0.1:8096", "[::1]", "nas.local", "router.lan", "*", "*.com", "a..b.com", "-a.com", "example.com:0", "example.com:99999", "https://example.com", "example.com/path"] {
            assert!(parse_host_rule(host).is_err(), "{host}");
        }
    }

    #[test]
    fn a_rule_matches_its_name_and_port_only() {
        let exact = parse_host_rule("api.example.com").unwrap();
        assert!(exact.matches("API.example.com", 443));
        assert!(!exact.matches("api.example.com", 8443));
        assert!(!exact.matches("x.api.example.com", 443));
        assert!(!exact.matches("evilapi.example.com", 443));
        let wild = parse_host_rule("*.example.com").unwrap();
        assert!(wild.matches("a.example.com", 443) && wild.matches("a.b.example.com", 443));
        assert!(!wild.matches("example.com", 443));
        assert!(!wild.matches("badexample.com", 443));
    }

    #[test]
    fn what_the_settings_show_is_held_to_a_length() {
        assert!(manifest(serde_json::json!({ "name": "" })).is_err());
        assert!(manifest(serde_json::json!({ "name": "x".repeat(61) })).is_err());
        assert!(manifest(serde_json::json!({ "name": "a\nb" })).is_err());
        assert!(manifest(serde_json::json!({ "version": "1.0" })).is_err());
        assert!(manifest(serde_json::json!({ "api": 0 })).is_err());
        assert!(manifest(serde_json::json!({ "manifest": 2 })).is_err());
        assert!(manifest(serde_json::json!({ "homepage": "http://example.com" })).is_err());
        for glyph in ["M4 4h16v16H4z", "m12 3.5c-2.5 0-9 12-8 14s15 2.2 16 0S14.5 3.5 12 3.5z M9 14a3 3 0 1 0 6 0", "M1e1 2L20,20"] {
            assert!(manifest(serde_json::json!({ "glyph": glyph })).is_ok(), "{glyph}");
        }
        // Not a path: a file, an address, markup, a path that does not begin with a move.
        let long = format!("M0 0{}", "l1 1".repeat(600));
        for glyph in ["icon.png", "url(https://example.com/x.svg)", "<path d=\"M0 0\"/>", "L4 4h16", "M4 4\" onload=\"x", "M4 4;fill:red", " ", long.as_str()] {
            assert!(manifest(serde_json::json!({ "glyph": glyph })).is_err(), "{glyph}");
        }
        assert!(manifest(serde_json::json!({ "hosts": ["192.168.1.2"] })).is_err());
        assert!(manifest(serde_json::json!({ "sections": [{ "id": "Lib", "title": "x" }] })).is_err());
        assert!(manifest(serde_json::json!({ "sections": [{ "id": "a", "title": "x" }, { "id": "a", "title": "y" }] })).is_err());
        let ok = manifest(serde_json::json!({ "sections": [{ "id": "library", "title": "Library", "search": true }], "userHosts": true, "settings": true })).unwrap();
        assert!(ok.sections[0].search && ok.user_hosts && ok.settings);
    }

    #[test]
    fn a_language_names_a_locale_file() {
        for code in ["en", "ru", "zh", "pt-BR", "zh-Hans"] {
            assert!(valid_language(code), "{code}");
        }
        for code in ["", "e", "EN", "en_US", "en-", "../en", "en-US-x"] {
            assert!(!valid_language(code), "{code}");
        }
    }
}
