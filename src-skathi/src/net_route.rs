//! Which network interface the torrent traffic leaves by: past the VPN or through it. librqbit
//! scopes the sockets (`SessionOptions::bind_device_name`); this names the interfaces, tells the
//! tunnels and finds the way out without one. The routing table is never touched.
//!
//! No promise that the bypass works: a VPN's kill switch drops scoped packets too, which cannot be
//! seen from here. Only the swarm: not mpv's loopback server, the casting server or the catalog.
//!
//! Version 2's own copy of version 1's `net_route.rs`; a fix both need is made in both files.
//! AirPlay asks it `lan_ip`.

use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};

/// One interface, as the settings list shows it.
#[derive(Clone, Debug, serde::Serialize)]
pub struct NetIface {
    /// What the bind is made with: the BSD name on macOS (`en0`), the alias on Windows (`Wi-Fi`).
    pub name: String,
    /// What a person calls it: "Wi-Fi", "USB 10/100/1000 LAN". Equal to `name`
    /// when the system has nothing better (a VPN's `utun4`).
    pub label: String,
    /// The first usable address, for recognizing which one is which.
    pub addr: Option<String>,
    /// A tunnel rather than a way out of the machine.
    pub vpn: bool,
    /// Has a router behind it. Only such an interface can carry a bypass.
    #[serde(skip)]
    gateway: bool,
    /// Lower first: the order the system itself would prefer them in.
    #[serde(skip)]
    rank: u32,
    #[serde(skip)]
    ips: Vec<IpAddr>,
    #[serde(skip)]
    link: Link,
}

/// What an interface's link is, for the casting screen (`cast/link.rs`).
#[derive(Clone, Copy, Debug, Default)]
pub struct Link {
    pub router: Option<std::net::Ipv4Addr>,
    pub wifi: bool,
    /// The rate the link was made at, Mbit/s.
    pub mbps: Option<f64>,
    /// Wi-Fi's signal, dBm. Windows tells it only to an app allowed the location.
    pub rssi: Option<i64>,
}

/// The link of the interface that holds `ip`.
pub fn link_of(ip: IpAddr) -> Option<Link> {
    let found = interfaces().into_iter().find(|i| i.ips.contains(&ip))?;
    #[cfg(target_os = "macos")]
    return Some(mac_link(&found.name, found.link.router));
    #[cfg(not(target_os = "macos"))]
    Some(found.link)
}

/// The rate and the signal by the interface's name, asked only when one link is wanted.
#[cfg(target_os = "macos")]
fn mac_link(name: &str, router: Option<std::net::Ipv4Addr>) -> Link {
    unsafe extern "C" {
        fn fp_wifi_link(name: *const std::ffi::c_char, mbps: *mut f64, rssi: *mut i64) -> bool;
    }
    let (mut mbps, mut rssi) = (0.0, 0);
    let c = std::ffi::CString::new(name).unwrap_or_default();
    // SAFETY: a NUL-terminated name and two locals, all alive for the call (macos/wifi.m).
    if unsafe { fp_wifi_link(c.as_ptr(), &mut mbps, &mut rssi) } {
        // Zero is "not associated", or not told.
        return Link { router, wifi: true, mbps: (mbps > 0.0).then_some(mbps), rssi: (rssi < 0).then_some(rssi) };
    }
    let mbps = IfAddrs::new().and_then(|list| {
        list.iter().find_map(|ifa| {
            // SAFETY: a name as long-lived as the list; an entry's address is null or a sockaddr, and a
            // link-level entry's data is null or an `if_data`.
            unsafe {
                let ours = std::ffi::CStr::from_ptr(ifa.ifa_name) == c.as_c_str();
                let link = ifa.ifa_addr.as_ref().is_some_and(|a| i32::from(a.sa_family) == libc::AF_LINK);
                let data = (ours && link).then(|| ifa.ifa_data.cast::<libc::if_data>().as_ref()).flatten()?;
                // 32 bits: a faster link reads as the most they hold.
                (data.ifi_baudrate > 0 && data.ifi_baudrate < u32::MAX).then(|| f64::from(data.ifi_baudrate) / 1e6)
            }
        })
    });
    Link { router, wifi: false, mbps, rssi: None }
}

/// What the page asked for; persisted in localStorage, so the spelling is ours.
#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Route {
    /// Whatever the system does: through the VPN when one is up.
    #[default]
    Auto,
    /// The interface the machine would use with no tunnel, found anew for each session built.
    Direct,
    /// One named interface, whatever it is — including a particular tunnel.
    Iface { name: String },
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct NetView {
    pub interfaces: Vec<NetIface>,
    /// The interface `Route::Direct` resolves to now, if there is one.
    pub direct: Option<String>,
    /// The interface the system route to the internet uses right now.
    pub via: Option<String>,
    /// That interface is a tunnel — i.e. `Route::Auto` means "through the VPN".
    pub via_vpn: bool,
}

pub fn view() -> NetView {
    let all = interfaces();
    let direct = direct_of(&all).map(|i| i.name.clone());
    let via = default_route_iface(&all).cloned();
    let via_vpn = via.as_ref().is_some_and(|v| v.vpn);
    // **Only what can carry a torrent is offered**: a way out with a router behind it, or a tunnel.
    // A virtual machine's bridge has an address and no route, so it never finds a peer.
    let interfaces = all.into_iter().filter(|i| i.vpn || i.gateway).collect();
    NetView {
        direct,
        via: via.map(|v| v.name),
        via_vpn,
        interfaces,
    }
}

/// The device name librqbit binds to, or `None` for the system route. An error is a key the page
/// translates: falling back would send the traffic where the viewer asked it not to go.
pub fn resolve(route: &Route) -> Result<Option<String>, String> {
    match route {
        Route::Auto => Ok(None),
        Route::Direct => direct_of(&interfaces())
            .map(|i| Some(i.name.clone()))
            .ok_or_else(|| "route_no_direct".to_string()),
        Route::Iface { name } => {
            if interfaces().iter().any(|i| &i.name == name) {
                Ok(Some(name.clone()))
            } else {
                Err(format!("route_missing:{name}"))
            }
        }
    }
}

/// Our address on the way out past any VPN; failing that, on the system route. For AirPlay's LAN
/// server: the system picks the receiver after the URL exists, so there is no device to choose by.
#[cfg(target_os = "macos")]
pub fn lan_ip() -> Option<IpAddr> {
    let all = interfaces();
    if let Some((iface, ip)) = direct_of(&all).and_then(|i| Some((i, i.ips.iter().find(|ip| ip.is_ipv4()).copied()?))) {
        if crate::logs::verbose() {
            eprintln!("[airplay] the way out is {}", iface.name);
        }
        return Some(ip);
    }
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    sock.connect(SocketAddr::from((Ipv4Addr::new(1, 1, 1, 1), 53))).ok()?;
    Some(sock.local_addr().ok()?.ip())
}

/// A way out that is not a tunnel and has a router behind it, in the system's order.
fn direct_of(list: &[NetIface]) -> Option<&NetIface> {
    list.iter()
        .filter(|i| !i.vpn && i.gateway && i.ips.iter().any(|ip| ip.is_ipv4()))
        .min_by_key(|i| i.rank)
}

/// Which interface the system would send a packet to the internet by. `connect` on a UDP socket
/// sends nothing, only runs the route lookup, so it sees every way a VPN can take the route.
fn default_route_iface(list: &[NetIface]) -> Option<&NetIface> {
    // Any public address serves: nothing is sent.
    let probe = SocketAddr::from((Ipv4Addr::new(1, 1, 1, 1), 53));
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    sock.connect(probe).ok()?;
    let local = sock.local_addr().ok()?.ip();
    list.iter().find(|i| i.ips.contains(&local))
}

/// Never a way out of the machine on macOS: tunnels, and Apple's own peer-to-peer links.
#[cfg(target_os = "macos")]
const MAC_TUNNEL: &[&str] = &["utun", "ipsec", "ppp", "tun", "tap", "wg", "gif", "stf"];
#[cfg(target_os = "macos")]
const MAC_SKIP: &[&str] = &["lo", "awdl", "llw", "anpi", "ap"];

/// Not loopback, not link-local: an idle `utun`, of which every Mac has several, carries only
/// `fe80::`.
fn usable(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified(),
        IpAddr::V6(v6) => {
            !v6.is_loopback() && !v6.is_unspecified() && (v6.segments()[0] & 0xffc0) != 0xfe80
        }
    }
}

fn first_addr(ips: &[IpAddr]) -> Option<String> {
    ips.iter()
        .find(|ip| ip.is_ipv4())
        .or_else(|| ips.first())
        .map(|ip| ip.to_string())
}

#[cfg(target_os = "macos")]
pub fn interfaces() -> Vec<NetIface> {
    use std::collections::BTreeMap;
    use std::ffi::CStr;

    let sc = mac_sc::read();
    let mut by_name: BTreeMap<String, (u32, Vec<IpAddr>)> = BTreeMap::new();
    let Some(list) = IfAddrs::new() else {
        return Vec::new();
    };
    for ifa in list.iter() {
        let flags = ifa.ifa_flags;
        if flags & libc::IFF_UP as u32 == 0 || flags & libc::IFF_RUNNING as u32 == 0 {
            continue;
        }
        // SAFETY: getifaddrs gives every entry a NUL-terminated name, which
        // lives as long as the list does.
        let name = unsafe { CStr::from_ptr(ifa.ifa_name) }.to_string_lossy().into_owned();
        let Some(ip) = sockaddr_ip(ifa.ifa_addr) else {
            continue;
        };
        let entry = by_name.entry(name).or_insert((flags, Vec::new()));
        if usable(&ip) {
            entry.1.push(ip);
        }
    }
    drop(list);

    by_name
        .into_iter()
        .filter(|(name, (_, ips))| {
            !ips.is_empty() && !MAC_SKIP.iter().any(|p| starts_with_unit(name, p))
        })
        .map(|(name, (flags, ips))| {
            let vpn = flags & libc::IFF_POINTOPOINT as u32 != 0
                || MAC_TUNNEL.iter().any(|p| starts_with_unit(&name, p));
            let index = {
                let c = std::ffi::CString::new(name.clone()).unwrap_or_default();
                // SAFETY: a NUL-terminated name alive for the call.
                unsafe { libc::if_nametoindex(c.as_ptr()) }
            };
            NetIface {
                label: sc.labels.get(&name).cloned().unwrap_or_else(|| name.clone()),
                addr: first_addr(&ips),
                gateway: sc.routed.contains_key(&name),
                // Service order first (what System Settings shows as the
                // order of networks), the index as the tie-break.
                rank: sc.routed.get(&name).map_or(1000, |(rank, _)| *rank) * 1000 + index,
                link: Link { router: sc.routed.get(&name).and_then(|(_, router)| *router), ..Link::default() },
                vpn,
                ips,
                name,
            }
        })
        .collect()
}

/// The list `getifaddrs` returns, freed on drop.
#[cfg(target_os = "macos")]
struct IfAddrs(*mut libc::ifaddrs);

#[cfg(target_os = "macos")]
impl IfAddrs {
    fn new() -> Option<Self> {
        let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
        // SAFETY: a local for the call to fill with the head of a list it
        // allocates, and which `Drop` frees.
        (unsafe { libc::getifaddrs(&mut head) } == 0).then_some(Self(head))
    }

    fn iter(&self) -> impl Iterator<Item = &libc::ifaddrs> {
        let mut cur = self.0;
        std::iter::from_fn(move || {
            // SAFETY: a node of the list getifaddrs built, or null at its end;
            // the list lives until `self` is dropped, which the borrow keeps
            // from happening while a node is held.
            let node = unsafe { cur.as_ref() }?;
            cur = node.ifa_next;
            Some(node)
        })
    }
}

#[cfg(target_os = "macos")]
impl Drop for IfAddrs {
    fn drop(&mut self) {
        // SAFETY: the list getifaddrs allocated, freed once, here.
        unsafe { libc::freeifaddrs(self.0) };
    }
}

/// The address in a `sockaddr` from `getifaddrs`, when it is IPv4 or IPv6.
#[cfg(target_os = "macos")]
fn sockaddr_ip(sa: *const libc::sockaddr) -> Option<IpAddr> {
    // SAFETY: null or an address inside the getifaddrs list, alive for the
    // call. Its family says which struct it is, and the system allocates each
    // one at that struct's size, so reading it as that struct stays inside it.
    unsafe {
        match sa.as_ref()?.sa_family as i32 {
            libc::AF_INET => {
                let sin = &*(sa as *const libc::sockaddr_in);
                Some(IpAddr::V4(Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr))))
            }
            libc::AF_INET6 => {
                let sin6 = &*(sa as *const libc::sockaddr_in6);
                Some(IpAddr::from(sin6.sin6_addr.s6_addr))
            }
            _ => None,
        }
    }
}

/// A prefix counts only when what follows it is the unit number.
#[cfg(target_os = "macos")]
fn starts_with_unit(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix)
        .is_some_and(|rest| rest.chars().all(|c| c.is_ascii_digit()))
}

/// What `getifaddrs` does not know: the names people see, and which interfaces have a router, with
/// the rank of the service that owns each.
#[cfg(target_os = "macos")]
mod mac_sc {
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::string::{CFString, CFStringRef};
    use std::collections::HashMap;
    use std::ffi::c_void;

    #[link(name = "SystemConfiguration", kind = "framework")]
    unsafe extern "C" {
        fn SCDynamicStoreCreate(
            alloc: *const c_void,
            name: CFStringRef,
            callout: *const c_void,
            ctx: *const c_void,
        ) -> *const c_void;
        fn SCDynamicStoreCopyValue(store: *const c_void, key: CFStringRef) -> *const c_void;
        fn SCDynamicStoreCopyKeyList(store: *const c_void, pattern: CFStringRef) -> CFArrayRef;
        fn SCNetworkInterfaceCopyAll() -> CFArrayRef;
        fn SCNetworkInterfaceGetBSDName(iface: *const c_void) -> CFStringRef;
        fn SCNetworkInterfaceGetLocalizedDisplayName(iface: *const c_void) -> CFStringRef;
    }

    #[derive(Default)]
    pub struct Sc {
        /// BSD name → "Wi-Fi".
        pub labels: HashMap<String, String>,
        /// BSD name → position of its service in the service order, for every
        /// interface whose IPv4 state names a router.
        pub routed: HashMap<String, (u32, Option<std::net::Ipv4Addr>)>,
    }

    /// A string SystemConfiguration lends (the get rule), copied out.
    fn string_of(r: CFStringRef) -> Option<String> {
        // SAFETY: a non-null CFString owned by an object the caller holds;
        // wrapping under the get rule takes a reference of our own.
        (!r.is_null()).then(|| unsafe { CFString::wrap_under_get_rule(r) }.to_string())
    }

    /// BSD name → the name System Settings shows.
    fn labels() -> HashMap<String, String> {
        let mut labels = HashMap::new();
        // SAFETY: SCNetworkInterfaceCopyAll returns an owned array (the
        // create rule) or null; its items are SCNetworkInterfaces, alive while
        // the array is, and the two getters lend strings `string_of` copies.
        unsafe {
            let all = SCNetworkInterfaceCopyAll();
            if all.is_null() {
                return labels;
            }
            let all: CFArray<CFType> = CFArray::wrap_under_create_rule(all);
            for item in all.iter() {
                let p = item.as_CFTypeRef();
                if let (Some(bsd), Some(label)) = (
                    string_of(SCNetworkInterfaceGetBSDName(p)),
                    string_of(SCNetworkInterfaceGetLocalizedDisplayName(p)),
                ) {
                    labels.insert(bsd, label);
                }
            }
        }
        labels
    }

    /// A session with the dynamic store, released on drop.
    struct Store(CFType);

    impl Store {
        fn new() -> Option<Self> {
            let name = CFString::new("frame-player");
            // SAFETY: the default allocator, a live name, and no callout or
            // context, which the API allows; the store is owned (the create
            // rule) and released by the `CFType` holding it.
            unsafe {
                let store =
                    SCDynamicStoreCreate(std::ptr::null(), name.as_concrete_TypeRef(), std::ptr::null(), std::ptr::null());
                (!store.is_null()).then(|| Self(CFType::wrap_under_create_rule(store)))
            }
        }

        /// The dictionary at `key`.
        fn dict(&self, key: &str) -> Option<CFDictionary<CFString, CFType>> {
            let k = CFString::new(key);
            // SAFETY: a live store and key; the value is owned (the create
            // rule) or null, and every value this module asks for is a
            // dictionary of string keys.
            unsafe {
                let v = SCDynamicStoreCopyValue(self.0.as_CFTypeRef(), k.as_concrete_TypeRef());
                (!v.is_null()).then(|| CFDictionary::wrap_under_create_rule(v as CFDictionaryRef))
            }
        }

        /// The keys matching a pattern.
        fn keys(&self, pattern: &str) -> Option<CFArray<CFType>> {
            let pattern = CFString::new(pattern);
            // SAFETY: a live store and pattern; the array is owned (the create
            // rule) or null.
            unsafe {
                let keys = SCDynamicStoreCopyKeyList(self.0.as_CFTypeRef(), pattern.as_concrete_TypeRef());
                (!keys.is_null()).then(|| CFArray::wrap_under_create_rule(keys))
            }
        }
    }

    fn dict_string(d: &CFDictionary<CFString, CFType>, key: &str) -> Option<String> {
        d.find(CFString::new(key))
            .and_then(|v| v.downcast::<CFString>())
            .map(|s| s.to_string())
    }

    pub fn read() -> Sc {
        let mut sc = Sc { labels: labels(), ..Sc::default() };
        let Some(store) = Store::new() else {
            return sc;
        };

        // The order System Settings shows, as service ids.
        let order: Vec<String> = store
            .dict("Setup:/Network/Global/IPv4")
            .and_then(|d| d.find(CFString::new("ServiceOrder")).map(|v| v.clone()))
            // `CFArray` has no `downcast` (it is generic): checked by type id.
            .filter(|v| v.type_of() == CFArray::<CFType>::type_id())
            // SAFETY: an array, checked by type id just above, held alive by
            // `v`; the get rule takes a reference of our own.
            .map(|v| unsafe { CFArray::<CFType>::wrap_under_get_rule(v.as_CFTypeRef() as CFArrayRef) })
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.downcast::<CFString>().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();

        if let Some(keys) = store.keys("State:/Network/Service/[^/]+/IPv4") {
            for key in keys.iter() {
                let Some(key) = key.downcast::<CFString>().map(|k| k.to_string()) else {
                    continue;
                };
                let Some(d) = store.dict(&key) else { continue };
                let (Some(iface), Some(router)) =
                    (dict_string(&d, "InterfaceName"), dict_string(&d, "Router"))
                else {
                    continue;
                };
                let id = key
                    .trim_start_matches("State:/Network/Service/")
                    .trim_end_matches("/IPv4");
                let rank = order.iter().position(|s| s == id).unwrap_or(999) as u32;
                let e = sc.routed.entry(iface).or_insert((rank, router.parse().ok()));
                if rank < e.0 {
                    *e = (rank, router.parse().ok());
                }
            }
        }
        sc
    }
}

#[cfg(windows)]
pub fn interfaces() -> Vec<NetIface> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
        GAA_FLAG_SKIP_MULTICAST, GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR};

    /// IANA ifType values. Only Ethernet and 802.11 are a way out of the machine; 53, "proprietary
    /// virtual", is what Wintun presents, and so WireGuard and most modern VPNs.
    const IF_ETHERNET: u32 = 6;
    const IF_WIFI: u32 = 71;
    const IF_PPP: u32 = 23;
    const IF_VIRTUAL: u32 = 53;
    const IF_TUNNEL: u32 = 131;
    const IF_LOOPBACK: u32 = 24;
    /// Adapters that present as Ethernet and are VPNs all the same. Matched against the driver
    /// description, lower-cased.
    const VPN_WORDS: &[&str] = &[
        "tap-windows", "wintun", "wireguard", "openvpn", "ovpn", "vpn", "tunnel",
        "nordlynx", "anyconnect", "fortinet", "globalprotect", "pangp", "tailscale",
        "zerotier", "hamachi", "radmin",
    ];

    fn wide(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut len = 0;
        // SAFETY: a NUL-terminated UTF-16 string inside the adapter list's
        // buffer, which outlives every call to this; nothing past the NUL is
        // read.
        unsafe {
            while *p.add(len) != 0 {
                len += 1;
            }
            String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
        }
    }

    fn ip_of(sa: *const SOCKADDR) -> Option<IpAddr> {
        if sa.is_null() {
            return None;
        }
        // By offset: the layout of `sockaddr_in`/`sockaddr_in6` is fixed.
        // SAFETY: an address inside the adapter list's buffer. Its family
        // says which of the two it is, and the system stores each at that
        // struct's size, so the bytes read (4 at 4, 16 at 8) are inside it.
        unsafe {
            let bytes = sa as *const u8;
            match (*sa).sa_family {
                AF_INET => {
                    let mut a = [0u8; 4];
                    std::ptr::copy_nonoverlapping(bytes.add(4), a.as_mut_ptr(), 4);
                    Some(IpAddr::from(a))
                }
                AF_INET6 => {
                    let mut a = [0u8; 16];
                    std::ptr::copy_nonoverlapping(bytes.add(8), a.as_mut_ptr(), 16);
                    Some(IpAddr::from(a))
                }
                _ => None,
            }
        }
    }

    let flags = GAA_FLAG_INCLUDE_GATEWAYS
        | GAA_FLAG_SKIP_ANYCAST
        | GAA_FLAG_SKIP_MULTICAST
        | GAA_FLAG_SKIP_DNS_SERVER;
    // 15 KB is Microsoft's recommended first guess; the call says how much it wanted.
    let mut size: u32 = 15 * 1024;
    let mut buf: Vec<u64> = Vec::new();
    for _ in 0..4 {
        buf = vec![0u64; (size as usize).div_ceil(8)];
        // SAFETY: a buffer of at least `size` bytes, aligned for the structs
        // (u64), with `size` passed by reference as the call wants; no
        // reserved pointer.
        let rc = unsafe {
            GetAdaptersAddresses(
                AF_UNSPEC as u32,
                flags,
                std::ptr::null(),
                buf.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH,
                &mut size,
            )
        };
        match rc {
            0 => break,
            111 /* ERROR_BUFFER_OVERFLOW */ => continue,
            _ => return Vec::new(),
        }
    }

    let mut out = Vec::new();
    let mut cur = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
    while !cur.is_null() {
        // SAFETY: a node the call wrote into `buf`, which outlives the loop;
        // the list ends with a null `Next`.
        let a = unsafe { &*cur };
        cur = a.Next;
        if a.OperStatus != IfOperStatusUp || a.IfType == IF_LOOPBACK {
            continue;
        }
        let mut ips = Vec::new();
        let mut u = a.FirstUnicastAddress;
        while !u.is_null() {
            // SAFETY: as for the adapter, a node inside `buf`.
            let ua = unsafe { &*u };
            if let Some(ip) = ip_of(ua.Address.lpSockaddr) {
                if usable(&ip) {
                    ips.push(ip);
                }
            }
            u = ua.Next;
        }
        if ips.is_empty() {
            continue;
        }
        let gateway = !a.FirstGatewayAddress.is_null();
        let mut router = None;
        let mut g = a.FirstGatewayAddress;
        while !g.is_null() && router.is_none() {
            // SAFETY: as for the adapter, a node inside `buf`.
            let ga = unsafe { &*g };
            if let Some(IpAddr::V4(ip)) = ip_of(ga.Address.lpSockaddr) {
                router = Some(ip);
            }
            g = ga.Next;
        }
        let link = Link {
            router,
            wifi: a.IfType == IF_WIFI,
            // All ones is "not known".
            mbps: (a.TransmitLinkSpeed > 0 && a.TransmitLinkSpeed != u64::MAX).then(|| a.TransmitLinkSpeed as f64 / 1e6),
            rssi: None,
        };
        let description = wide(a.Description).to_lowercase();
        let vpn = matches!(a.IfType, IF_PPP | IF_VIRTUAL | IF_TUNNEL)
            || VPN_WORDS.iter().any(|w| description.contains(w));
        let physical = matches!(a.IfType, IF_ETHERNET | IF_WIFI);
        let name = wide(a.FriendlyName);
        // SAFETY: a union of plain integers, every bit pattern valid.
        let index = unsafe { a.Anonymous1.Anonymous.IfIndex };
        out.push(NetIface {
            label: name.clone(),
            addr: first_addr(&ips),
            vpn,
            // A virtual switch with no router (Hyper-V's Default Switch) is Ethernet too.
            gateway: gateway && physical,
            // Windows' own choice between two ways out is the metric.
            rank: a.Ipv4Metric.saturating_mul(1000).saturating_add(index),
            ips,
            link,
            name,
        });
    }
    out
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn interfaces() -> Vec<NetIface> {
    Vec::new()
}

/// The settings list and what the system route is doing right now.
pub async fn net_interfaces() -> NetView {
    crate::net_runtime::spawn_blocking(view)
        .await
        .unwrap_or(NetView { interfaces: Vec::new(), direct: None, via: None, via_vpn: false })
}

/// Scope a reqwest client to the session's interface, for the player's own requests to trackers. On
/// Windows reqwest has no `interface()`: the interface's address is bound, and the strong host
/// model does the rest.
pub fn scope_client(builder: reqwest::ClientBuilder, device: Option<&str>) -> reqwest::ClientBuilder {
    let Some(device) = device else { return builder };
    #[cfg(target_os = "macos")]
    {
        builder.interface(device)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let ip = interfaces()
            .into_iter()
            .find(|i| i.name == device)
            .and_then(|i| i.ips.into_iter().find(|ip| ip.is_ipv4()));
        match ip {
            Some(ip) => builder.local_address(ip),
            None => builder,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every address the list names is found again with its link, whatever the machine has.
    #[test]
    fn every_listed_address_has_a_link() {
        for iface in interfaces() {
            let link = link_of(iface.ips[0]).expect("the interface listed a moment ago");
            eprintln!("{}: router {} wifi {} mbps {:?} rssi {:?}", iface.name, link.router.is_some(), link.wifi, link.mbps, link.rssi);
            assert!(link.mbps.is_none_or(|m| m > 0.0));
        }
    }

    #[test]
    fn route_wire_format() {
        // The frontend persists these, so the spelling is a contract.
        let r: Route = serde_json::from_str(r#"{"kind":"auto"}"#).unwrap();
        assert_eq!(r, Route::Auto);
        let r: Route = serde_json::from_str(r#"{"kind":"direct"}"#).unwrap();
        assert_eq!(r, Route::Direct);
        let r: Route = serde_json::from_str(r#"{"kind":"iface","name":"en0"}"#).unwrap();
        assert_eq!(r, Route::Iface { name: "en0".into() });
    }

    #[test]
    fn link_local_is_not_usable() {
        assert!(!usable(&"fe80::1".parse().unwrap()));
        assert!(!usable(&"169.254.3.4".parse().unwrap()));
        assert!(usable(&"192.168.1.20".parse().unwrap()));
        assert!(usable(&"fd00::5".parse().unwrap()));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn unit_prefix() {
        assert!(starts_with_unit("utun4", "utun"));
        assert!(!starts_with_unit("en0", "e"));
        assert!(starts_with_unit("ap1", "ap"));
        assert!(!starts_with_unit("apple0x", "ap"));
    }

    /// For looking at: `cargo test --lib net_route::tests::show -- --nocapture`.
    #[test]
    fn show() {
        let v = view();
        for i in &v.interfaces {
            println!(
                "{:<10} {:<28} {:<40} vpn={} gw={} rank={}",
                i.name, i.label, i.addr.clone().unwrap_or_default(), i.vpn, i.gateway, i.rank
            );
        }
        println!("direct={:?} via={:?} via_vpn={}", v.direct, v.via, v.via_vpn);
    }
}
