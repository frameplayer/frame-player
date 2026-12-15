//! Which addresses a renderer's URLs may point at.
//!
//! An SSDP answer is a datagram anybody on the network can send, and its `LOCATION` is fetched at
//! once; the description it names then supplies the control URLs every later request goes to. So
//! those URLs are held to the place a television can be: an address of the local network.
//!
//! - **Allowed**: an IPv4 address of the private ranges (RFC 1918: `10/8`, `172.16/12`,
//!   `192.168/16`) and an IPv6 unique local address (`fc00::/7`). An IPv4-mapped IPv6 address is
//!   judged as the IPv4 address it carries.
//! - **Refused**: loopback, link-local (`169.254/16`, `fe80::/10`), unspecified, multicast,
//!   broadcast, and every other address — a public one, the shared address space of a carrier's
//!   NAT, the documentation ranges.
//! - **A name** is resolved, and refused unless every address it resolves to is allowed. That is
//!   done by the client's own resolver ([`LanOnly`]), so the address judged is the address
//!   connected to: a name that answers once with a LAN address and then with another cannot
//!   slip between a check and the connection.
//! - **A redirect** is followed only to the same scheme and the same host as the request it
//!   answers (any port: the renderer's own other port is still the renderer), and never more
//!   than a few times.
//!
//! A test's renderer is on loopback, and so is a development run's under `FPUI_CAST_DEVICES` (the
//! tests' renderers, named in a file; no discovery runs then, and the file's rows are held to
//! loopback by `cast::listed_devices`). So loopback is allowed in a test build, and in a run whose
//! devices file names a DLNA renderer ([`loopback_allowed`]) — never in a run that discovers; the
//! pure decision ([`ip_allowed`]) takes it as an argument and is tested both ways.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

/// Loopback is a test's renderer, or the one a devices file names, and nothing else.
pub(super) fn loopback_allowed() -> bool {
    static LISTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    cfg!(test)
        || *LISTED.get_or_init(|| {
            crate::cast::listed_devices().is_some_and(|l| l["dlna"].as_array().is_some_and(|rows| !rows.is_empty()))
        })
}

/// How many hops a redirect may take before it is refused.
const MAX_REDIRECTS: usize = 3;

/// Whether a renderer may be reached at `ip`: see the module's list.
pub(super) fn ip_allowed(ip: IpAddr, loopback: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => v4_allowed(v4, loopback),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4_allowed(v4, loopback),
            None => v6_allowed(v6, loopback),
        },
    }
}

fn v4_allowed(ip: Ipv4Addr, loopback: bool) -> bool {
    if ip.is_loopback() {
        return loopback;
    }
    // `is_private` is exactly RFC 1918; link-local, unspecified, multicast and broadcast are
    // outside it, and so is everything public.
    ip.is_private()
}

fn v6_allowed(ip: Ipv6Addr, loopback: bool) -> bool {
    if ip.is_loopback() {
        return loopback;
    }
    // Unique local, `fc00::/7`. Link-local (`fe80::/10`), multicast, unspecified and global are not.
    (ip.segments()[0] & 0xfe00) == 0xfc00
}

/// The URL's host and port, for a log line: never its path or query, which may carry a token.
pub(super) fn host_port(url: &str) -> String {
    match reqwest::Url::parse(url) {
        Ok(u) => match (u.host_str(), u.port_or_known_default()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_string(),
            _ => "?".into(),
        },
        Err(_) => "?".into(),
    }
}

/// Whether a request to `url` may be made: an `http`/`https` URL without credentials whose host is
/// an allowed address, or a name (judged when it is resolved, by [`LanOnly`]). The error says why,
/// with the host and port only.
pub(super) fn check_url(url: &str) -> Result<(), String> {
    check_url_with(url, loopback_allowed())
}

pub(super) fn check_url_with(url: &str, loopback: bool) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "refused: not a URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("refused: {} is not http", parsed.scheme()));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("refused: credentials in the URL".into());
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err("refused: no host".into());
    }
    match host_ip(&parsed) {
        Some(ip) if !ip_allowed(ip, loopback) => Err(format!("refused: {} is not on the local network", host_port(url))),
        _ => Ok(()),
    }
}

/// The URL's host when it is an address rather than a name.
fn host_ip(url: &reqwest::Url) -> Option<IpAddr> {
    let host = url.host_str()?;
    host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host).parse().ok()
}

/// Whether a redirect from `from` to `to` stays on the same renderer: the same scheme and host.
pub(super) fn same_renderer(from: &reqwest::Url, to: &reqwest::Url) -> bool {
    from.scheme() == to.scheme() && from.host_str() == to.host_str()
}

/// The redirect policy of the renderers' client: see the module's list.
pub(super) fn redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        let Some(first) = attempt.previous().first() else {
            return attempt.stop();
        };
        if attempt.previous().len() > MAX_REDIRECTS {
            return attempt.error("refused: too many redirects");
        }
        if !same_renderer(first, attempt.url()) {
            let message = format!("refused: a redirect to {}", host_port(attempt.url().as_str()));
            return attempt.error(message);
        }
        if let Err(e) = check_url(attempt.url().as_str()) {
            return attempt.error(e);
        }
        attempt.follow()
    })
}

/// The renderers' resolver: the system's, with every answer that holds an address not allowed
/// refused whole. An IP literal never reaches a resolver; [`check_url`] judges it.
pub(super) struct LanOnly;

impl reqwest::dns::Resolve for LanOnly {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0)).await?.collect();
            judge_resolved(&host, &addrs, loopback_allowed())?;
            Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// A name's answer is used only when it is not empty and every address in it is allowed.
pub(super) fn judge_resolved(host: &str, addrs: &[SocketAddr], loopback: bool) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if addrs.is_empty() {
        return Err(format!("{host}: no address").into());
    }
    if addrs.iter().any(|a| !ip_allowed(a.ip(), loopback)) {
        return Err(format!("refused: {host} resolves outside the local network").into());
    }
    Ok(())
}

/// The line the verbose log gets when a renderer announces a description at an address other than
/// the one it answered from (`None` when they agree): host and port only. It is not refused — a
/// device with two interfaces may well do it — and the line is how a report would show one.
pub(super) fn location_elsewhere(responder: IpAddr, location: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(location).ok()?;
    parsed.host_str()?;
    // A name is not the address it answered from, as far as this line can tell.
    let same = host_ip(&parsed).is_some_and(|ip| ip.to_canonical() == responder.to_canonical());
    (!same).then(|| format!("[dlna] {responder} announced a description at {}", host_port(location)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn the_local_network_is_allowed_and_nothing_else() {
        for lan in ["192.168.1.20", "10.0.0.7", "172.16.4.1", "172.31.255.254", "fd12:3456::1", "fc00::1", "::ffff:192.168.1.20"] {
            assert!(ip_allowed(ip(lan), false), "{lan}");
        }
        for refused in [
            "127.0.0.1", "::1", "::ffff:127.0.0.1",       // loopback
            "169.254.10.1", "fe80::1",                     // link-local
            "0.0.0.0", "::",                               // unspecified
            "239.255.255.250", "ff02::c", "255.255.255.255", // multicast, broadcast
            "203.0.113.7", "2001:db8::1", "172.32.0.1",       // public
            "100.64.0.1", "192.0.2.48",                    // a carrier's NAT, documentation
        ] {
            assert!(!ip_allowed(ip(refused), false), "{refused}");
        }
        // Loopback only where a test build says so.
        assert!(ip_allowed(ip("127.0.0.1"), true));
        assert!(ip_allowed(ip("::1"), true));
    }

    #[test]
    fn a_url_is_judged_by_its_host() {
        assert!(check_url_with("http://192.168.1.20:9197/dmr/description.xml", false).is_ok());
        assert!(check_url_with("http://[fd00::5]:8080/d.xml", false).is_ok());
        // A name is let through here and judged by the resolver.
        assert!(check_url_with("http://tv.local:8080/d.xml", false).is_ok());
        for refused in [
            "http://127.0.0.1:8080/d.xml",
            "http://203.0.113.7/d.xml",
            "http://169.254.3.3/d.xml",
            "http://[fe80::1]:80/d.xml",
            "http://[::1]/d.xml",
            "file:///etc/passwd",
            "http://user:pw@192.168.1.20/d.xml",
            "nonsense",
        ] {
            assert!(check_url_with(refused, false).is_err(), "{refused}");
        }
        // The reason names the host and the port, never the path.
        let why = check_url_with("http://203.0.113.7:1400/secret?token=abc", false).unwrap_err();
        assert!(why.contains("203.0.113.7:1400") && !why.contains("token") && !why.contains("secret"), "{why}");
    }

    #[test]
    fn a_name_is_used_only_when_all_it_resolves_to_is_allowed() {
        let lan: SocketAddr = "192.168.1.20:0".parse().unwrap();
        let public: SocketAddr = "203.0.113.7:0".parse().unwrap();
        let home: SocketAddr = "127.0.0.1:0".parse().unwrap();
        assert!(judge_resolved("tv.local", &[lan], false).is_ok());
        assert!(judge_resolved("tv.local", &[lan, public], false).is_err());
        assert!(judge_resolved("localhost", &[home], false).is_err());
        assert!(judge_resolved("nothing", &[], false).is_err());
    }

    #[test]
    fn a_description_elsewhere_is_logged_and_not_refused() {
        // The same address: nothing to say.
        assert_eq!(location_elsewhere(ip("192.168.1.20"), "http://192.168.1.20:9197/d.xml"), None);
        assert_eq!(location_elsewhere(ip("::ffff:192.168.1.20"), "http://192.168.1.20:9197/d.xml"), None);
        // Another one: one line, host and port only — and the URL itself still passes.
        let url = "http://192.168.2.30:9197/dmr/description.xml?token=abc";
        let line = location_elsewhere(ip("192.168.1.20"), url).expect("a line");
        assert_eq!(line, "[dlna] 192.168.1.20 announced a description at 192.168.2.30:9197");
        assert!(check_url_with(url, false).is_ok());
    }

    #[test]
    fn a_redirect_stays_on_the_renderer() {
        let url = |s: &str| reqwest::Url::parse(s).unwrap();
        assert!(same_renderer(&url("http://192.168.1.20:9197/a"), &url("http://192.168.1.20:9197/b")));
        assert!(same_renderer(&url("http://192.168.1.20:9197/a"), &url("http://192.168.1.20:8080/b")));
        assert!(!same_renderer(&url("http://192.168.1.20/a"), &url("http://192.168.1.21/b")));
        assert!(!same_renderer(&url("http://192.168.1.20/a"), &url("https://192.168.1.20/b")));
        assert!(!same_renderer(&url("http://127.0.0.1/a"), &url("http://localhost/b")));
    }
}
