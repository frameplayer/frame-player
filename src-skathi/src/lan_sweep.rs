//! Finding a television when a router drops multicast between its segments. Began as version 1's
//! `lan_sweep.rs`; a fix both need is made in both files.
//!
//! - **Cast: `:8009` open, then `GET :8008/setup/eureka_info`** (cast/discovery.rs). An mDNS query
//!   to the device's own address goes unanswered (measured).
//! - **DLNA: unicast `M-SEARCH`** to `host:1900`; a UPnP 1.0 renderer may stay silent.
//!
//! Remembered addresses first, then every host of each LAN subnet. Browse-only, no help where
//! unicast between clients is refused too, and it must never hold back what the multicast search
//! heard ([`send_all`]).

use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

/// Subnets wider than this are not swept whole, only the /24 around our own address: a /16 would
/// read as a scan.
const WIDEST_PREFIX: u8 = 22;

/// Datagrams per burst before a short pause: each new address needs an ARP resolution, and the
/// kernel holds only a few packets per pending entry. **On macOS over Wi-Fi a larger burst is
/// refused**: `sendto` answers `EAGAIN` from the nineteenth datagram; at 8 per 4 ms none were.
const BURST: usize = 8;
const BURST_PAUSE: Duration = Duration::from_millis(4);

/// The LAN interfaces a sweep may cover: IPv4, private, not loopback, link-local, a tunnel or a
/// virtual switch (by interface name). A tunnel's address is often private too: a corporate network
/// is not to be swept.
fn lan_interfaces() -> Vec<(Ipv4Addr, u8)> {
    let mut out = Vec::new();
    for iface in if_addrs::get_if_addrs().unwrap_or_default() {
        let if_addrs::IfAddr::V4(v4) = &iface.addr else {
            continue;
        };
        if v4.ip.is_loopback() || v4.ip.is_link_local() || !v4.ip.is_private() {
            continue;
        }
        if is_tunnel_name(&iface.name) {
            continue;
        }
        out.push((v4.ip, v4.prefixlen));
    }
    out
}

fn is_tunnel_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["utun", "tun", "tap", "wg", "ppp", "ipsec", "tailscale", "zt", "bridge", "vmnet", "vboxnet", "docker", "veth", "vethernet"]
        .iter()
        .any(|p| name.starts_with(p))
}

/// Every address a sweep asks, in order: the remembered ones, then each subnet's hosts. Never our
/// own, a network or a broadcast address, and nothing twice.
pub(crate) fn targets(ifaces: &[(Ipv4Addr, u8)], hints: &[Ipv4Addr]) -> Vec<Ipv4Addr> {
    let own: Vec<Ipv4Addr> = ifaces.iter().map(|(ip, _)| *ip).collect();
    let mut out: Vec<Ipv4Addr> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for ip in hints {
        if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || own.contains(ip) {
            continue;
        }
        if seen.insert(*ip) {
            out.push(*ip);
        }
    }
    for (ip, prefix) in ifaces {
        if *prefix > 30 {
            continue;
        }
        let prefix = if *prefix < WIDEST_PREFIX { 24 } else { *prefix };
        let mask = u32::MAX << (32 - prefix);
        let net = u32::from(*ip) & mask;
        let broadcast = net | !mask;
        for host in (net + 1)..broadcast {
            let host = Ipv4Addr::from(host);
            if own.contains(&host) {
                continue;
            }
            if seen.insert(host) {
                out.push(host);
            }
        }
    }
    out
}

/// The sweep's address list for this machine right now.
pub(crate) fn sweep_targets(hints: &[Ipv4Addr]) -> Vec<Ipv4Addr> {
    targets(&lan_interfaces(), hints)
}

/// The page's remembered addresses, less anything that is not a plain IPv4 literal.
pub(crate) fn parse_hints(hints: &[String]) -> Vec<Ipv4Addr> {
    hints.iter().filter_map(|h| h.parse().ok()).collect()
}

/// Bound to the wildcard address on purpose: a unicast datagram's interface is the routing table's
/// to choose.
pub(crate) async fn socket() -> Option<tokio::net::UdpSocket> {
    tokio::net::UdpSocket::bind("0.0.0.0:0").await.ok()
}

/// Send `payload(host)` to every target on `port`, paced. Errors are ignored: most hosts of a sweep
/// do not exist, and some stacks report that per datagram.
///
/// **A plain syscall, not tokio's `send_to`**: tokio reads the `EAGAIN` above as "not writable" and
/// waits for kqueue, on some networks for good. Through `SockRef` it is an error returned at once,
/// retried once after a pause.
pub(crate) async fn send_all(
    sock: &tokio::net::UdpSocket,
    targets: &[Ipv4Addr],
    port: u16,
    payload: impl Fn(Ipv4Addr) -> Vec<u8>,
) {
    let raw = socket2::SockRef::from(sock);
    for (i, host) in targets.iter().enumerate() {
        let bytes = payload(*host);
        let to = socket2::SockAddr::from(SocketAddr::from((*host, port)));
        if let Err(e) = raw.send_to(&bytes, &to) {
            if e.kind() == std::io::ErrorKind::WouldBlock {
                tokio::time::sleep(BURST_PAUSE).await;
                let _ = raw.send_to(&bytes, &to);
            }
        }
        if (i + 1) % BURST == 0 {
            tokio::time::sleep(BURST_PAUSE).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    #[test]
    fn a_24_is_every_host_but_ours_with_hints_first() {
        let t = targets(&[(ip("192.168.1.10"), 24)], &[ip("192.168.1.77"), ip("10.0.0.5")]);
        assert_eq!(t[0], ip("192.168.1.77"));
        assert_eq!(t[1], ip("10.0.0.5"));
        assert_eq!(t.len(), 2 + 254 - 2); // the hint is not repeated, our own address is skipped
        assert!(!t.contains(&ip("192.168.1.10")));
        assert!(!t.contains(&ip("192.168.1.0")));
        assert!(!t.contains(&ip("192.168.1.255")));
    }

    #[test]
    fn a_wide_subnet_is_narrowed_to_our_24() {
        let t = targets(&[(ip("10.1.2.3"), 16)], &[]);
        assert_eq!(t.len(), 253);
        assert!(t.iter().all(|h| h.octets()[..3] == [10, 1, 2]));
    }

    #[test]
    fn a_22_is_swept_whole_and_a_point_to_point_link_not_at_all() {
        assert_eq!(targets(&[(ip("172.16.4.1"), 22)], &[]).len(), 1021);
        assert!(targets(&[(ip("172.16.4.1"), 32)], &[]).is_empty());
    }

    #[test]
    fn our_own_address_is_never_a_hint() {
        let t = targets(&[(ip("192.168.0.2"), 30)], &[ip("192.168.0.2")]);
        assert_eq!(t, vec![ip("192.168.0.1")]);
    }
}
