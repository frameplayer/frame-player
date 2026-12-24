//! What a plugin may reach, as two questions that are never one:
//!
//! - **What its script may fetch** ([`Access::script_may_fetch`], and the same as patterns for the isolate's
//!   `net.fetch`, [`Access::patterns`]): the manifest's `hosts` and what the viewer granted.
//! - **What the player may load for it** ([`Access::player_may_load`]): all of that, and the manifest's
//!   `mediaHosts`. The film, its subtitle files, whatever its playlist names, the redirects on the way, the
//!   pictures of its interface, and the cookies that go with those.
//!
//! Skathi holds an isolate to its patterns by itself; where the player acts for a plugin it asks the second.
use std::collections::BTreeMap;
use std::net::IpAddr;

use reqwest::Url;

use super::manifest::{self, HostRule};
use super::state::normal_origin;

/// What a plugin may reach, from the viewer's record.
#[derive(Debug, Clone, Default)]
pub struct Access {
    pub hosts: Vec<HostRule>,
    /// The manifest's `mediaHosts`: the player's to load from, never the script's to fetch from.
    pub media: Vec<HostRule>,
    /// What the viewer granted, a granted name's addresses on their network included.
    pub origins: Vec<String>,
    /// The certificates the viewer accepted, by `https` origin (`state::Record::pins`).
    pub pins: BTreeMap<String, Vec<String>>,
}

/// By which half of the record an address is allowed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Via {
    /// A host the author named.
    Declared,
    /// An address the viewer granted.
    Granted,
    /// A host the author named for the player alone (`mediaHosts`).
    Media,
}

impl Access {
    /// Whether the player may load `url` for the plugin: what its script may fetch, and the media hosts.
    pub fn player_may_load(&self, url: &Url) -> Result<Via, String> {
        self.script_may_fetch(url).or_else(|why| {
            let port = url.port_or_known_default().ok_or("an address without a port")?;
            let named = plain_address(url).is_ok_and(|host| self.media.iter().any(|rule| rule.matches(url.scheme(), host, port)));
            if named { Ok(Via::Media) } else { Err(why) }
        })
    }

    /// Whether the plugin's own script may fetch `url`. Never [`Via::Media`].
    pub fn script_may_fetch(&self, url: &Url) -> Result<Via, String> {
        let host = plain_address(url)?;
        let port = url.port_or_known_default().ok_or("an address without a port")?;
        // The viewer's own grant first: it is the wider of the two (plain HTTP, any address).
        if normal_origin(url.as_str()).is_ok_and(|origin| self.origins.contains(&origin)) {
            return Ok(Via::Granted);
        }
        if self.hosts.iter().any(|rule| rule.matches(url.scheme(), host, port)) {
            return Ok(Via::Declared);
        }
        Err(format!("{host}:{port} is not an address this plugin may reach"))
    }

    /// Whether a name of `scheme`, `port` may lead to `ip`, an address of a private network: only when the
    /// viewer granted that very address for the same scheme and port. Skathi's rule for an isolate (#444).
    /// Both sides are compared as canonical addresses: a grant written as an IPv4-mapped IPv6 literal
    /// is the same address as its IPv4 spelling in an answer, and the other way round.
    pub fn private_allowed(&self, scheme: &str, ip: IpAddr, port: u16) -> bool {
        let ip = ip.to_canonical();
        self.origins.iter().filter_map(|o| Url::parse(o).ok()).any(|url| {
            let granted = url.host_str().and_then(|h| h.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>().ok());
            url.scheme() == scheme && url.port_or_known_default() == Some(port) && granted.is_some_and(|g| g.to_canonical() == ip)
        })
    }

    /// Whether a cookie of `domain` given to FFmpeg with a film would go to a media host it was not meant for.
    /// FFmpeg compares the end of the host's name and nothing else: a host's `own` cookie (one without `Domain`)
    /// goes to every name under it, and any cookie to a name that only ends in the same letters. The names under
    /// a wildcard are not known before they are asked for, so this asks the rules. A media host the script may
    /// fetch from as well is one of `hosts`, and no business of this.
    pub fn strays_to_media(&self, domain: &str, own: bool) -> bool {
        let theirs = |rule: &&HostRule| !self.hosts.iter().any(|h| h == *rule || (h.scheme == rule.scheme && h.port == rule.port && h.wildcard && rule.name.ends_with(&format!(".{}", h.name))));
        self.media.iter().filter(theirs).any(|rule| match rule.name.strip_suffix(domain) {
            Some("") => rule.wildcard && own,
            Some(before) => own || !before.ends_with('.'),
            None => rule.wildcard && domain.strip_suffix(&rule.name).is_some_and(|before| before.ends_with('.')),
        })
    }

    /// The fingerprints accepted for the `https` origin of `url`; none for a certificate the system is to judge.
    pub fn pins_of(&self, url: &Url) -> Option<&[String]> {
        if url.scheme() != "https" {
            return None;
        }
        let origin = super::state::normal_origin(url.as_str()).ok()?;
        self.pins.get(&origin).map(Vec::as_slice).filter(|p| !p.is_empty())
    }

    /// What the script may fetch, as URLPatterns for the isolate's `net.fetch`: no media host is in it.
    pub fn patterns(&self) -> Vec<String> {
        let granted = self.origins.iter().filter_map(|origin| {
            let url = Url::parse(origin).ok()?;
            Some(manifest::pattern(url.scheme(), url.host_str()?, url.port_or_known_default()?))
        });
        self.hosts.iter().map(HostRule::pattern).chain(granted).collect()
    }
}

/// The host of an `http` or `https` address with no user in it.
fn plain_address(url: &Url) -> Result<&str, String> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err(format!("only http and https addresses, not {}:", url.scheme()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("an address with a user name in it".into());
    }
    url.host_str().filter(|h| !h.is_empty()).ok_or_else(|| "an address without a host".into())
}

#[cfg(test)]
mod tests {
    use super::super::manifest::parse_host_rule;
    use super::*;

    /// The cases the page's copy of this check is held to as well (`app/src/lib/plugins/`).
    #[test]
    fn the_shared_cases_hold() {
        let text = include_str!("access-vectors.txt");
        let words = |prefix: &str| -> Vec<String> {
            text.lines().find_map(|l| l.strip_prefix(prefix)).map(|rest| rest.split_whitespace().map(str::to_string).collect()).unwrap_or_default()
        };
        let rules = |prefix: &str| words(prefix).iter().map(|h| parse_host_rule(h, false).unwrap()).collect::<Vec<_>>();
        let a = Access { hosts: rules("hosts "), media: rules("mediaHosts "), origins: words("origins "), ..Access::default() };
        assert!(!a.media.is_empty());
        let mut cases = 0;
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            // Every other line is a case: a misspelled one fails here instead of being skipped.
            let (want, address) = line.split_once(' ').unwrap_or((line, ""));
            let want = match want {
                "hosts" | "mediaHosts" | "origins" => continue,
                "declared" => Some(Via::Declared),
                "granted" => Some(Via::Granted),
                "media" => Some(Via::Media),
                "refused" => None,
                _ => panic!("not a case: {line}"),
            };
            assert!(!address.trim().is_empty(), "a case without an address: {line}");
            let url = Url::parse(address).ok();
            assert_eq!(url.as_ref().and_then(|url| a.player_may_load(url).ok()), want, "{address}");
            // The script has all of it but the media hosts.
            assert_eq!(url.as_ref().and_then(|url| a.script_may_fetch(url).ok()), want.filter(|via| *via != Via::Media), "{address}");
            cases += 1;
        }
        // A file that moved or lost its shape would otherwise pass in silence.
        assert!(cases >= 45, "only {cases} cases were read");
    }

    #[test]
    fn the_patterns_are_the_same_record() {
        let a = Access {
            hosts: vec![parse_host_rule("*.example.com", false).unwrap()],
            media: vec![parse_host_rule("video.example.org", false).unwrap()],
            origins: vec!["http://192.168.1.20:8420".into(), "https://home.example.net:443".into(), "http://[fd00::1]:8420".into()],
            ..Access::default()
        };
        assert_eq!(
            a.patterns(),
            ["https://*.example.com/*", "http://192.168.1.20:8420/*", "https://home.example.net/*", "http://[fd00\\:\\:1]:8420/*"]
        );
    }

    #[test]
    fn a_name_leads_to_a_private_address_of_the_same_scheme_and_port_alone() {
        let a = Access { origins: vec!["https://media.example.net:8920".into(), "https://192.168.1.20:8920".into(), "http://[fd00::1]:8096".into()], ..Access::default() };
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert!(a.private_allowed("https", ip("192.168.1.20"), 8920));
        assert!(a.private_allowed("http", ip("fd00::1"), 8096));
        assert!(a.private_allowed("https", ip("::ffff:192.168.1.20"), 8920), "an IPv4 address written as IPv6 is the same");
        assert!(!a.private_allowed("http", ip("192.168.1.20"), 8920), "another scheme");
        assert!(!a.private_allowed("https", ip("192.168.1.20"), 443), "another port");
        assert!(!a.private_allowed("https", ip("192.168.1.21"), 8920), "another address");
        let mapped = Access { origins: vec!["https://[::ffff:192.168.1.30]:8920".into()], ..Access::default() };
        assert!(mapped.private_allowed("https", ip("192.168.1.30"), 8920), "a grant written as IPv6 is the same address");
    }

    #[test]
    fn a_pin_is_of_one_https_origin() {
        let mut a = Access::default();
        a.pins.insert("https://192.168.1.20:8920".into(), vec!["ab".repeat(32)]);
        assert!(a.pins_of(&Url::parse("https://192.168.1.20:8920/x").unwrap()).is_some());
        assert!(a.pins_of(&Url::parse("https://192.168.1.20/x").unwrap()).is_none());
        assert!(a.pins_of(&Url::parse("http://192.168.1.20:8920/x").unwrap()).is_none());
    }

    #[test]
    fn a_hosts_cookie_is_not_for_the_media_hosts_under_it() {
        let rules = |all: &[&str]| all.iter().map(|h| manifest::parse_host_rule(h, false).unwrap()).collect::<Vec<_>>();
        let strays = |hosts: &[&str], media: &[&str], domain: &str, own: bool| Access { hosts: rules(hosts), media: rules(media), ..Access::default() }.strays_to_media(domain, own);
        // `own`: the cookie says no `Domain`, and is the one host's.
        for (media, domain, own, want) in [
            ("*.example.com", "example.com", true, true),
            ("*.example.com", "example.com", false, false),
            ("cdn.example.com", "example.com", true, true),
            ("cdn.example.com", "example.com", false, false),
            ("cdn.example.com", "cdn.example.com", true, false),
            ("*.example.com", "api.example.com", true, true),
            ("*.other-example.com", "example.com", false, true),
            ("video.example.net", "example.com", true, false),
            ("*.example.net", "api.example.com", true, false),
        ] {
            assert_eq!(strays(&["api.example.com"], &[media], domain, own), want, "{domain} to {media}");
        }
        assert!(!strays(&["*.example.com"], &["cdn.example.com", "*.example.com"], "example.com", true), "the script may fetch there itself");
    }
}
