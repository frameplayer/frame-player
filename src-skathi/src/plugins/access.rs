//! What a plugin may reach. Skathi holds an isolate's `fetch` to the patterns it was created with; the
//! same record is asked here where the player acts for a plugin: the cookies of a stream's address
//! (`cookieHeader`), and the patterns themselves, so that the page builds none of its own.
use std::collections::BTreeMap;
use std::net::IpAddr;

use reqwest::Url;

use super::manifest::{self, HostRule};
use super::state::normal_origin;

/// What a plugin may reach, from the viewer's record.
#[derive(Debug, Clone, Default)]
pub struct Access {
    pub hosts: Vec<HostRule>,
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
}

impl Access {
    pub fn check(&self, url: &Url) -> Result<Via, String> {
        if !matches!(url.scheme(), "http" | "https") {
            return Err(format!("only http and https addresses, not {}:", url.scheme()));
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err("an address with a user name in it".into());
        }
        let host = url.host_str().filter(|h| !h.is_empty()).ok_or("an address without a host")?;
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
    pub fn private_allowed(&self, scheme: &str, ip: IpAddr, port: u16) -> bool {
        let host = match ip.to_canonical() {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => format!("[{v6}]"),
        };
        self.origins.contains(&format!("{scheme}://{host}:{port}"))
    }

    /// The fingerprints accepted for the `https` origin of `url`; none for a certificate the system is to judge.
    pub fn pins_of(&self, url: &Url) -> Option<&[String]> {
        if url.scheme() != "https" {
            return None;
        }
        let origin = super::state::normal_origin(url.as_str()).ok()?;
        self.pins.get(&origin).map(Vec::as_slice).filter(|p| !p.is_empty())
    }

    /// The same as URLPatterns, for the isolate's `net.fetch`.
    pub fn patterns(&self) -> Vec<String> {
        let granted = self.origins.iter().filter_map(|origin| {
            let url = Url::parse(origin).ok()?;
            Some(manifest::pattern(url.scheme(), url.host_str()?, url.port_or_known_default()?))
        });
        self.hosts.iter().map(HostRule::pattern).chain(granted).collect()
    }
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
        let a = Access { hosts: words("hosts ").iter().map(|h| parse_host_rule(h, false).unwrap()).collect(), origins: words("origins "), ..Access::default() };
        let mut cases = 0;
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            let Some((want, address)) = line.split_once(' ') else { continue };
            let want = match want {
                "declared" => Some(Via::Declared),
                "granted" => Some(Via::Granted),
                "refused" => None,
                _ => continue,
            };
            let got = Url::parse(address).ok().and_then(|url| a.check(&url).ok());
            assert_eq!(got, want, "{address}");
            cases += 1;
        }
        // A file that moved or lost its shape would otherwise pass in silence.
        assert!(cases >= 30, "only {cases} cases were read");
    }

    #[test]
    fn the_patterns_are_the_same_record() {
        let a = Access {
            hosts: vec![parse_host_rule("*.example.com", false).unwrap()],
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
    }

    #[test]
    fn a_pin_is_of_one_https_origin() {
        let mut a = Access::default();
        a.pins.insert("https://192.168.1.20:8920".into(), vec!["ab".repeat(32)]);
        assert!(a.pins_of(&Url::parse("https://192.168.1.20:8920/x").unwrap()).is_some());
        assert!(a.pins_of(&Url::parse("https://192.168.1.20/x").unwrap()).is_none());
        assert!(a.pins_of(&Url::parse("http://192.168.1.20:8920/x").unwrap()).is_none());
    }
}
