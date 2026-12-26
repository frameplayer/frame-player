//! Finding a renderer: the SSDP search (multicast from every interface, the unicast sweep beside it)
//! and the picker's round, which reads each LOCATION into a device the moment it is heard.

use std::sync::Mutex;
use std::time::Duration;

use super::control::{http, protocol_info, summarize_sink};
use super::description::{describe, host_of};
use super::trust::location_elsewhere;
use super::{DlnaDeviceInfo, SSDP_ADDR};

/// One SSDP search round, sent from every LAN interface separately: from `0.0.0.0` the routing table
/// picks the interface of a multicast datagram, and on Windows a virtual adapter (Hyper-V, WSL, a
/// VPN) wins it. `IP_MULTICAST_IF` decides, which only socket2 exposes. Replies come back unicast to
/// the sending socket.
///
/// A unicast sweep runs beside it, `hints` and every LAN host asked directly (see
/// [`crate::lan_sweep`]), for the router that drops multicast between the two segments.
///
/// Each LOCATION goes out on `found` the moment it is heard; a duplicate is the receiver's to drop.
/// Returns when the round is over. One on another address than the one that answered is passed on and
/// only logged, since a device with two interfaces may announce the other; it is held to the local
/// network when it is read (`describe`).
async fn ssdp_search(
    timeout: Duration,
    hints: &[std::net::Ipv4Addr],
    found: tokio::sync::mpsc::UnboundedSender<String>,
) {
    let mut unicast =
        crate::net_runtime::spawn(ssdp_sweep(timeout, hints.to_vec(), found.clone()));
    let sockets = ssdp_sockets();
    if sockets.is_empty() {
        eprintln!("[dlna] no usable network interface for SSDP");
    }
    if crate::logs::verbose() {
        let names: Vec<String> = sockets.iter().map(|(ip, _)| ip.to_string()).collect();
        eprintln!("[dlna] searching from {}", names.join(", "));
    }

    let mut tasks = Vec::new();
    for (ip, sock) in sockets {
        let found = found.clone();
        tasks.push(crate::net_runtime::spawn(async move {
            for st in [
                "urn:schemas-upnp-org:device:MediaRenderer:1",
                "upnp:rootdevice",
                "ssdp:all",
            ] {
                let msg = format!(
                    "M-SEARCH * HTTP/1.1\r\nHOST: {SSDP_ADDR}\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: {st}\r\n\r\n"
                );
                if let Err(e) = sock.send_to(msg.as_bytes(), SSDP_ADDR).await {
                    eprintln!("[dlna] M-SEARCH from {ip} failed: {e}");
                    return;
                }
            }
            let mut heard: Vec<String> = Vec::new();
            let mut buf = vec![0u8; 8192];
            let deadline = tokio::time::Instant::now() + timeout;
            loop {
                let left = deadline.saturating_duration_since(tokio::time::Instant::now());
                if left.is_zero() {
                    break;
                }
                let Ok(Ok((n, from))) = tokio::time::timeout(left, sock.recv_from(&mut buf)).await
                else {
                    break;
                };
                let text = String::from_utf8_lossy(&buf[..n]);
                if let Some(loc) = header(&text, "location") {
                    if !heard.contains(&loc) {
                        if crate::logs::verbose() {
                            eprintln!("[dlna] {from} -> {loc}");
                            if let Some(line) = location_elsewhere(from.ip(), &loc) {
                                eprintln!("{line}");
                            }
                        }
                        heard.push(loc.clone());
                        let _ = found.send(loc);
                    }
                }
            }
        }));
    }
    drop(found);

    for task in tasks {
        let _ = task.await;
    }
    // The sweep is a fallback, and one stalled on a refused send must not hold the round back. Its
    // own round is the send plus `timeout`, so twice that is generous.
    if tokio::time::timeout(timeout * 2, &mut unicast).await.is_err() {
        unicast.abort();
        eprintln!("[dlna] unicast sweep overran its round, dropped");
    }
}

/// [`ssdp_search`] for a caller that wants the round's whole list at once.
#[allow(dead_code)] // version 1's headless probe asks it; kept for the tests
pub(super) async fn ssdp_locations(timeout: Duration, hints: &[std::net::Ipv4Addr]) -> Vec<String> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    ssdp_search(timeout, hints, tx).await;
    let mut locations: Vec<String> = Vec::new();
    while let Ok(loc) = rx.try_recv() {
        if !locations.contains(&loc) {
            locations.push(loc);
        }
    }
    locations
}

/// Unicast `M-SEARCH` to every sweep target: a UPnP 1.1 device answers it as it answers the
/// multicast one, a 1.0 device may stay silent.
async fn ssdp_sweep(
    timeout: Duration,
    hints: Vec<std::net::Ipv4Addr>,
    found: tokio::sync::mpsc::UnboundedSender<String>,
) {
    let Some(sock) = crate::lan_sweep::socket().await else {
        return;
    };
    let targets = crate::lan_sweep::sweep_targets(&hints);
    crate::lan_sweep::send_all(&sock, &targets, 1900, |host| {
        format!(
            "M-SEARCH * HTTP/1.1\r\nHOST: {host}:1900\r\nMAN: \"ssdp:discover\"\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n"
        )
        .into_bytes()
    })
    .await;
    let mut heard: Vec<String> = Vec::new();
    let mut buf = vec![0u8; 8192];
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        if left.is_zero() {
            break;
        }
        let Ok(Ok((n, from))) = tokio::time::timeout(left, sock.recv_from(&mut buf)).await else {
            break;
        };
        let text = String::from_utf8_lossy(&buf[..n]);
        if let Some(loc) = header(&text, "location") {
            if !heard.contains(&loc) {
                if crate::logs::verbose() {
                    eprintln!("[dlna] unicast {from} -> {loc}");
                    if let Some(line) = location_elsewhere(from.ip(), &loc) {
                        eprintln!("{line}");
                    }
                }
                heard.push(loc.clone());
                let _ = found.send(loc);
            }
        }
    }
}

/// One bound socket per usable IPv4 interface. Loopback and link-local (APIPA, a Wi-Fi adapter with no
/// lease) are skipped: nothing answers there, and each costs the full search timeout.
pub(crate) fn ssdp_sockets() -> Vec<(std::net::Ipv4Addr, tokio::net::UdpSocket)> {
    let mut out = Vec::new();
    for iface in if_addrs::get_if_addrs().unwrap_or_default() {
        let std::net::IpAddr::V4(ip) = iface.ip() else {
            continue;
        };
        if ip.is_loopback() || ip.is_link_local() {
            continue;
        }
        let Ok(sock) = socket2::Socket::new(
            socket2::Domain::IPV4,
            socket2::Type::DGRAM,
            Some(socket2::Protocol::UDP),
        ) else {
            continue;
        };
        let bound = sock
            .set_reuse_address(true)
            .and_then(|()| sock.bind(&std::net::SocketAddrV4::new(ip, 0).into()))
            .and_then(|()| sock.set_multicast_if_v4(&ip))
            .and_then(|()| sock.set_multicast_ttl_v4(4))
            .and_then(|()| sock.set_nonblocking(true));
        if bound.is_err() {
            continue;
        }
        if let Ok(sock) = tokio::net::UdpSocket::from_std(sock.into()) {
            out.push((ip, sock));
        }
    }
    out
}

/// Case-insensitive HTTP-style header lookup, value trimmed.
pub(crate) fn header(text: &str, name: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let (k, v) = line.split_once(':')?;
        (k.trim().eq_ignore_ascii_case(name)).then(|| v.trim().to_string())
    })
}

/// One round of discovery; devices that cannot be pushed to are dropped here.
///
/// Every LOCATION is asked at once and each renderer reaches `live` the moment it is read: one that
/// never answers (measured: a NAS advertising an interface the LAN cannot reach) costs only itself.
///
/// Returns the round's whole list, which replaces `live`: that is how a device that stopped
/// answering leaves.
pub(super) async fn collect_renderers(
    timeout: Duration,
    hints: &[std::net::Ipv4Addr],
    live: &Mutex<Vec<DlnaDeviceInfo>>,
) -> Vec<DlnaDeviceInfo> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let search = ssdp_search(timeout, hints, tx);
    tokio::pin!(search);
    let mut searching = true;
    let mut asked: Vec<String> = Vec::new();
    let mut reads = tokio::task::JoinSet::new();
    let mut out: Vec<DlnaDeviceInfo> = Vec::new();
    loop {
        tokio::select! {
            () = &mut search, if searching => searching = false,
            Some(location) = rx.recv() => {
                if !asked.contains(&location) {
                    asked.push(location.clone());
                    reads.spawn(renderer_at(location));
                }
            }
            Some(read) = reads.join_next(), if !reads.is_empty() => {
                let Ok(Some(device)) = read else { continue };
                // Both searches can hear one renderer, and a multi-homed one answers from each address.
                if out.iter().any(|d| d.id == device.id) {
                    continue;
                }
                let mut shown = live.lock().unwrap_or_else(|p| p.into_inner());
                match shown.iter_mut().find(|d| d.id == device.id) {
                    Some(old) => *old = device.clone(),
                    None => shown.push(device.clone()),
                }
                drop(shown);
                out.push(device);
            }
            else => break,
        }
    }
    out
}

/// Read one LOCATION into a renderer the picker can offer, or `None` for anything else.
async fn renderer_at(location: String) -> Option<DlnaDeviceInfo> {
    let client = http();
    let r = match describe(client, &location).await {
        Ok(r) => r,
        Err(e) => {
            if crate::logs::verbose() {
                eprintln!("[dlna] {location}: no description ({e})");
            }
            return None;
        }
    };
    let control = r.avtransport.clone()?;
    let mimes = match &r.connection_manager {
        Some(cm) => protocol_info(client, cm)
            .await
            .map(|sink| summarize_sink(&sink).keys().cloned().collect())
            .unwrap_or_default(),
        None => Vec::new(),
    };
    let ip = host_of(&location);
    let id = if r.udn.is_empty() { location.clone() } else { r.udn.clone() };
    Some(DlnaDeviceInfo {
        id,
        name: r.friendly_name,
        model: r.model,
        ip,
        location,
        control_url: control,
        rendering_url: r.rendering_control,
        mimes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_are_case_insensitive() {
        let reply = "HTTP/1.1 200 OK\r\nLOCATION: http://x/y.xml\r\nST: upnp:rootdevice\r\n";
        assert_eq!(header(reply, "location"), Some("http://x/y.xml".into()));
        assert_eq!(header(reply, "nope"), None);
    }

    /// The row a found renderer becomes carries the LOCATION it was read from, Samsung's shape included.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_found_renderer_carries_its_location() {
        let tv = super::super::fake::start(super::super::fake::Habits { samsung_paths: true, ..Default::default() }).await;
        let found = renderer_at(tv.location()).await.expect("the renderer");
        assert_eq!(found.location, tv.location());
        assert!(found.location.ends_with("/dmr/description.xml"));
        assert_eq!(found.control_url, format!("http://{}/upnp/control/AVTransport1", tv.addr));
        assert_eq!(found.id, "fake-dlna");
        // An address that answers with an error page is not a renderer.
        assert!(renderer_at(format!("http://{}/nope.xml", tv.addr)).await.is_none());
    }

    /// A LOCATION that redirects is followed on its own host and refused anywhere else — here
    /// `localhost`, which is the same loopback renderer under another host name.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_redirect_is_followed_only_on_the_same_host() {
        let tv = super::super::fake::start(super::super::fake::Habits::default()).await;
        let client = http();
        let here = describe(client, &format!("http://{}/moved.xml", tv.addr)).await.expect("the same host");
        assert_eq!(here.udn, "fake-dlna");
        assert!(here.avtransport.is_some());
        let away = describe(client, &format!("http://{}/away.xml", tv.addr)).await.expect_err("another host");
        assert!(away.contains("refused") && away.contains("localhost"), "{away}");
    }

    /// A LOCATION outside the local network is not fetched at all, and a description whose control
    /// URLs point outside it offers nothing to push to.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_location_off_the_network_is_not_read() {
        for location in ["http://203.0.113.7:1400/d.xml", "http://169.254.1.1/d.xml", "http://[fe80::1]/d.xml"] {
            let why = describe(http(), location).await.expect_err(location);
            assert!(why.starts_with("refused"), "{location}: {why}");
        }
    }
}
