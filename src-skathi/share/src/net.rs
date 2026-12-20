//! A direct connection between two members, whatever stands between their networks.
//!
//! Both sides send small authenticated checks to every address the other offered. The first one out
//! opens the sender's own router for the answer, which is all "hole punching" is. A check that
//! arrives from an address nobody offered is an address too: that is how a member whose router picks
//! a new port for every destination is still reached by one whose router does not. When a path has
//! answered, one side dials QUIC over it, and each accepts only the certificate in the other's offer.

use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{anyhow, bail, Context, Result};
use futures_util::future::BoxFuture;
use librqbit_dualstack_sockets::BindDevice;
use quinn::{crypto::rustls::{QuicClientConfig, QuicServerConfig}, AsyncUdpSocket, Connection, Endpoint, Runtime};
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime},
    server::danger::{ClientCertVerified, ClientCertVerifier},
    DigitallySignedStruct, DistinguishedName, SignatureScheme,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot};

use crate::{
    keys::{random, Keys, MAC_BYTES},
    stun,
    tap::{self, Tap, CHECK},
};

const ALPN: &[u8] = b"fp-share/1";
const CHECK_EVERY: Duration = Duration::from_millis(200);
/// After the first path answered: how long a better one (the same home network) may still turn up.
const SETTLE: Duration = Duration::from_millis(250);
const DIAL: Duration = Duration::from_secs(5);
/// Addresses tried for one member. An offer is somebody else's list of targets for our packets.
const MAX_PATHS: usize = 16;
/// Of them, those an offer names. The rest is for addresses learned from the checks themselves.
const MAX_OFFERED: usize = 12;

pub type Id = [u8; 8];
type Print = [u8; 32];

/// What a member tells the others about how to reach them. Sealed before it goes to the relay.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Offer {
    /// The beginning of `cert`, so nobody can speak for another member's id (`Offer::own_id`).
    pub id: Id,
    /// SHA-256 of the member's certificate.
    pub cert: Print,
    pub addrs: Vec<SocketAddr>,
    /// This member has the film. Not said in the offer: the receiving side knows it from the
    /// invitation (`share::Role`).
    #[serde(skip)]
    pub sender: bool,
}

impl Offer {
    pub fn own_id(&self) -> bool {
        self.id == id_of(&self.cert)
    }
}

/// What the outside sees of this machine.
#[derive(Clone, Debug)]
pub struct Outside {
    pub addrs: Vec<SocketAddr>,
    pub mapping: Mapping,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mapping {
    /// One outside port whoever is asked: the other side can be told where to send.
    Stable,
    /// A new outside port for every destination ("symmetric"): works only towards a network that is not.
    PerDestination,
    /// No router in between: the outside address is this machine's own.
    Open,
    /// UDP reached only one server, so nothing can be said about the port.
    Unsure,
    /// No answer at all: UDP is closed, or there is no network.
    Blocked,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Route {
    SameMachine,
    SameNetwork,
    Ipv4,
    Ipv6,
}

pub struct Link {
    pub conn: Connection,
    pub route: Route,
    pub took: Duration,
}

/// Why two members have no path. Which side's fault it is cannot be read from this alone.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NoPath {
    /// Nothing of theirs arrived here.
    Silence,
    /// Theirs arrive here, and nothing of ours is ever answered.
    OneWay,
    /// Paths answered, and the connection over them did not come up.
    Dialling,
}

impl Outside {
    /// What was known before, for the kind of address nobody answered about this time: a question
    /// that failed is not an address that changed.
    pub fn or_before(mut self, before: &Self) -> Self {
        for a in &before.addrs {
            if !self.addrs.iter().any(|b| b.is_ipv6() == a.is_ipv6()) {
                self.addrs.push(*a);
            }
        }
        self
    }
}

impl std::fmt::Display for NoPath {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Silence => "no direct path: nothing arrived from the other side",
            Self::OneWay => "no direct path: their packets arrive, ours are not answered",
            Self::Dialling => "a path answered, but no connection came up over it",
        })
    }
}
impl std::error::Error for NoPath {}

enum Heard {
    Ping(SocketAddr, [u8; 8]),
    Pong(SocketAddr, [u8; 8]),
}

#[derive(Default, Debug)]
struct Known(Mutex<HashSet<Print>>);

pub struct Net {
    pub id: Id,
    pub print: Print,
    keys: Arc<Keys>,
    tap: Arc<Tap>,
    endpoint: Endpoint,
    client: quinn::ClientConfig,
    local: Local,
    known: Arc<Known>,
    inner: Arc<Inner>,
}

#[derive(Default)]
struct Inner {
    checks: Mutex<HashMap<Id, mpsc::Sender<Heard>>>,
    stun: Mutex<HashMap<stun::Tx, oneshot::Sender<SocketAddr>>>,
    arrivals: Mutex<HashMap<Print, mpsc::Sender<Connection>>>,
}

/// Where this machine is reached from inside its own networks.
enum Local {
    Given(Vec<SocketAddr>),
    /// Asked of the system each time: a laptop changes networks with a share running.
    Asked { port: u16, v6: bool, loopback: bool, only: Option<Ipv4Addr> },
}

impl Local {
    fn now(&self) -> Vec<SocketAddr> {
        match self {
            Self::Given(a) => a.clone(),
            Self::Asked { port, only: Some(ip), .. } => vec![(*ip, *port).into()],
            Self::Asked { port, v6, loopback, only: None } => if_addrs::get_if_addrs()
                .unwrap_or_default()
                .into_iter()
                .map(|i| i.ip())
                .filter(|ip| worth_offering(ip, *loopback) && (*v6 || ip.is_ipv4()))
                .map(|ip| (ip, *port).into())
                // Beside the address the outside sees, a handful is all a home ever has.
                .take(MAX_OFFERED - 2)
                .collect(),
        }
    }
}

impl Net {
    /// On a real socket. `loopback` offers 127.0.0.1 too, for two players on one machine. `device`:
    /// every packet leaves by this interface and by no other (the torrents' route setting), over
    /// IPv4, which is what such an interface is known by here.
    pub fn bind(keys: Arc<Keys>, loopback: bool, device: Option<&str>) -> Result<Self> {
        let (socket, only) = match device {
            Some(name) => {
                let device = BindDevice::new_from_name(name)?;
                let ip = device.ipv4_addr().with_context(|| format!("{name} has no IPv4 address"))?;
                (one_device(&device)?, Some(ip))
            }
            None => (dual_stack().or_else(|_| std::net::UdpSocket::bind("0.0.0.0:0"))?, None),
        };
        let at = socket.local_addr()?;
        let local = Local::Asked { port: at.port(), v6: at.is_ipv6(), loopback, only };
        Self::with(quinn::TokioRuntime.wrap_udp_socket(socket)?, local, keys)
    }

    /// On any socket: the tests bring one that lives behind an imagined router.
    pub fn on(io: Arc<dyn AsyncUdpSocket>, local: Vec<SocketAddr>, keys: Arc<Keys>) -> Result<Self> {
        Self::with(io, Local::Given(local), keys)
    }

    fn with(io: Arc<dyn AsyncUdpSocket>, local: Local, keys: Arc<Keys>) -> Result<Self> {
        let (tap, mut ours) = Tap::new(io)?;
        let cert = rcgen::generate_simple_self_signed(vec!["share".into()])?;
        let key = PrivateKeyDer::Pkcs8(cert.signing_key.serialize_der().into());
        let cert = cert.cert.der().clone();
        let print = print_of(&cert);
        let known = Arc::new(Known::default());
        let (server, client) = configs(cert, key, known.clone())?;

        let mut config = quinn::EndpointConfig::default();
        config.grease_quic_bit(false);
        let endpoint = Endpoint::new_with_abstract_socket(config, Some(server), tap.clone(), Arc::new(quinn::TokioRuntime))?;

        let net = Self { id: id_of(&print), print, keys, tap, endpoint, client, local, known, inner: Arc::default() };
        let (inner, keys, id) = (net.inner.clone(), net.keys.clone(), net.id);
        tokio::spawn(async move {
            while let Some((from, packet)) = ours.recv().await {
                inner.packet(&keys, id, from, &packet);
            }
        });
        let (inner, endpoint) = (net.inner.clone(), net.endpoint.clone());
        tokio::spawn(async move {
            while let Some(incoming) = endpoint.accept().await {
                let inner = inner.clone();
                // Each on its own, so a handshake nobody finishes holds up no other member.
                tokio::spawn(async move {
                    let Ok(conn) = incoming.await else { return };
                    let waiting = peer_print(&conn).and_then(|p| inner.arrivals.lock().unwrap().get(&p).cloned());
                    match waiting {
                        Some(tx) => {
                            // The dialler's side of the handshake ends before this side has looked at
                            // its certificate, so it waits for this stream to know it was let in.
                            let Ok(mut yes) = conn.open_uni().await else { return };
                            if yes.write_all(&[CHECK]).await.is_ok() && yes.finish().is_ok() {
                                let _ = tx.try_send(conn);
                            }
                        }
                        None => conn.close(0u32.into(), b"not expected"),
                    }
                });
            }
        });
        Ok(net)
    }

    pub fn offer(&self, outside: &Outside) -> Offer {
        let mut addrs = self.local.now();
        for a in &outside.addrs {
            if !addrs.contains(a) {
                addrs.push(*a);
            }
        }
        Offer { id: self.id, cert: self.print, addrs, sender: false }
    }

    /// Ask each server where it sees this socket. More than one, because two different answers are
    /// what tells a router that picks a port per destination.
    pub async fn outside(&self, servers: &[SocketAddr]) -> Outside {
        let asked = servers.iter().map(|s| self.ask(*s));
        let answers: Vec<SocketAddr> = futures_util::future::join_all(asked).await.into_iter().flatten().collect();
        let local = self.local.now();
        let v4: Vec<&SocketAddr> = answers.iter().filter(|a| a.is_ipv4()).collect();
        let mapping = match v4.as_slice() {
            [] if answers.is_empty() => Mapping::Blocked,
            [first, ..] if local.contains(first) => Mapping::Open,
            [first, rest @ ..] if !rest.is_empty() => {
                if rest.iter().all(|a| a == first) { Mapping::Stable } else { Mapping::PerDestination }
            }
            _ => Mapping::Unsure,
        };
        let mut addrs = Vec::new();
        for a in answers {
            if !addrs.contains(&a) {
                addrs.push(a);
            }
        }
        addrs.truncate(2);
        Outside { addrs, mapping }
    }

    async fn ask(&self, server: SocketAddr) -> Option<SocketAddr> {
        let tx = random();
        let (done, mut answer) = oneshot::channel();
        self.inner.stun.lock().unwrap().insert(tx, done);
        let mut seen = None;
        for wait in [300, 600, 1200] {
            self.tap.send(server, &stun::request(&tx));
            if let Ok(a) = tokio::time::timeout(Duration::from_millis(wait), &mut answer).await {
                seen = a.ok();
                break;
            }
        }
        self.inner.stun.lock().unwrap().remove(&tx);
        seen
    }

    /// Find a path to this member and connect over it.
    pub async fn link(&self, peer: &Offer, within: Duration) -> Result<Link> {
        if peer.id == self.id || peer.cert == self.print {
            bail!("that is this player itself");
        }
        self.known.0.lock().unwrap().insert(peer.cert);
        let (heard_tx, mut heard) = mpsc::channel(64);
        let (arrived_tx, mut arrived) = mpsc::channel(1);
        self.inner.checks.lock().unwrap().insert(peer.id, heard_tx);
        self.inner.arrivals.lock().unwrap().insert(peer.cert, arrived_tx);
        let found = self.search(peer, within, &mut heard, &mut arrived).await;
        self.inner.checks.lock().unwrap().remove(&peer.id);
        self.inner.arrivals.lock().unwrap().remove(&peer.cert);
        found
    }

    async fn search(
        &self,
        peer: &Offer,
        within: Duration,
        heard: &mut mpsc::Receiver<Heard>,
        arrived: &mut mpsc::Receiver<Connection>,
    ) -> Result<Link> {
        let started = Instant::now();
        let dialler = self.id < peer.id;
        let mut paths: Vec<SocketAddr> = Vec::new();
        // Held to what this side would offer itself: anybody with the invitation can write an offer.
        let loopback = self.local.now().iter().any(|a| a.ip().is_loopback());
        for a in peer.addrs.iter().take(MAX_OFFERED).filter(|a| worth_offering(&tap::plain(**a).ip(), loopback)) {
            add_path(&mut paths, *a);
        }
        let mut sent: HashMap<[u8; 8], (SocketAddr, Instant)> = HashMap::new();
        let mut answered: Vec<(SocketAddr, Duration)> = Vec::new();
        let (mut pinged, mut dialled) = (false, false);
        let mut settle: Option<Instant> = None;
        let mut dialling: Option<BoxFuture<(SocketAddr, Result<Connection>)>> = None;
        let mut tick = tokio::time::interval(CHECK_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let end = tokio::time::sleep(within);
        tokio::pin!(end);

        loop {
            tokio::select! {
                _ = &mut end => {
                    return Err(match (dialled || !answered.is_empty(), pinged) {
                        (true, _) => NoPath::Dialling,
                        (_, true) => NoPath::OneWay,
                        _ => NoPath::Silence,
                    }.into());
                }
                _ = tick.tick() => {
                    for a in &paths {
                        let tx = random();
                        sent.insert(tx, (*a, Instant::now()));
                        self.tap.send(*a, &self.check(1, &peer.id, &tx));
                    }
                    sent.retain(|_, (_, at)| at.elapsed() < Duration::from_secs(5));
                    if dialling.is_none() && settle.is_some_and(|s| s.elapsed() >= SETTLE) {
                        if let Some((a, _)) = answered.iter().min_by_key(|(a, rtt)| (!is_home(a.ip()), *rtt)).copied() {
                            dialled = true;
                            let connecting = self.endpoint.connect_with(self.client.clone(), a, "share")?;
                            let let_in = async move {
                                let conn = connecting.await?;
                                conn.accept_uni().await?;
                                anyhow::Ok(conn)
                            };
                            dialling = Some(Box::pin(async move {
                                let r = tokio::time::timeout(DIAL, let_in).await;
                                (a, r.map_err(|_| anyhow!("timed out")).and_then(|r| r))
                            }));
                        }
                    }
                }
                Some(h) = heard.recv() => match h {
                    Heard::Ping(from, tx) => {
                        pinged = true;
                        self.tap.send(from, &self.check(2, &peer.id, &tx));
                        add_path(&mut paths, from);
                    }
                    Heard::Pong(from, tx) => {
                        // From the address it was sent to: an answer by another way proves no path.
                        if let Some((to, at)) = sent.remove(&tx) {
                            if to == from && !answered.iter().any(|(a, _)| *a == from) {
                                answered.push((from, at.elapsed()));
                                if dialler { settle.get_or_insert_with(Instant::now); }
                            }
                        }
                    }
                },
                (a, r) = async { dialling.as_mut().expect("guarded").await }, if dialling.is_some() => {
                    dialling = None;
                    match r {
                        Ok(conn) if peer_print(&conn) == Some(peer.cert) => {
                            return Ok(Link { route: route_of(conn.remote_address()), conn, took: started.elapsed() });
                        }
                        Ok(conn) => conn.close(0u32.into(), b"somebody else"),
                        Err(e) => tracing::debug!("dialling failed: {e:#}"),
                    }
                    // It has to answer again before it is dialled again.
                    answered.retain(|(x, _)| *x != a);
                    settle = (!answered.is_empty()).then(Instant::now);
                }
                Some(conn) = arrived.recv() => {
                    return Ok(Link { route: route_of(conn.remote_address()), conn, took: started.elapsed() });
                }
            }
        }
    }

    fn check(&self, kind: u8, to: &Id, tx: &[u8; 8]) -> Vec<u8> {
        let mut b = vec![CHECK, kind];
        b.extend(self.id);
        b.extend(to);
        b.extend(tx);
        b.extend(self.keys.mac(&b));
        b
    }

    pub fn close(&self) {
        self.endpoint.close(0u32.into(), b"left");
    }
}

impl Inner {
    fn packet(&self, keys: &Keys, me: Id, from: SocketAddr, b: &[u8]) {
        if b.first() != Some(&CHECK) {
            if let Some((tx, seen)) = stun::response(b) {
                if let Some(done) = self.stun.lock().unwrap().remove(&tx) {
                    let _ = done.send(tap::plain(seen));
                }
            }
            return;
        }
        // Silence for anything without the room's key: a stranger scanning ports learns nothing.
        if b.len() != 26 + MAC_BYTES || b[10..18] != me || !keys.mac_ok(&b[..26], &b[26..]) {
            return;
        }
        let who: Id = b[2..10].try_into().expect("length checked");
        let tx = b[18..26].try_into().expect("length checked");
        if let Some(peer) = self.checks.lock().unwrap().get(&who) {
            let _ = peer.try_send(if b[1] == 1 { Heard::Ping(from, tx) } else { Heard::Pong(from, tx) });
        }
    }
}

fn add_path(paths: &mut Vec<SocketAddr>, a: SocketAddr) {
    let a = tap::plain(a);
    let target = !a.ip().is_multicast() && !a.ip().is_unspecified() && a.ip() != IpAddr::from([255, 255, 255, 255]) && a.port() != 0;
    if target && paths.len() < MAX_PATHS && !paths.contains(&a) {
        paths.push(a);
    }
}

fn worth_offering(ip: &IpAddr, loopback: bool) -> bool {
    match ip {
        _ if ip.is_loopback() => loopback && ip.is_ipv4(),
        // 100.64.0.0/10 is a provider's inside, or a Tailscale network's: not a way in for anybody
        // else, and for two machines of one tailnet a way that hides whether the direct one works.
        IpAddr::V4(ip) => !ip.is_link_local() && !(ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64),
        // A link-local address needs an interface's number, which is another machine's on another
        // machine; fd7a:115c:a1e0::/48 is Tailscale's.
        IpAddr::V6(ip) => !ip.is_unicast_link_local() && ip.segments()[..3] != [0xfd7a, 0x115c, 0xa1e0],
    }
}

fn is_home(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_loopback(),
    }
}

fn route_of(a: SocketAddr) -> Route {
    match tap::plain(a).ip() {
        ip if ip.is_loopback() => Route::SameMachine,
        ip if is_home(ip) => Route::SameNetwork,
        IpAddr::V4(_) => Route::Ipv4,
        IpAddr::V6(_) => Route::Ipv6,
    }
}

fn dual_stack() -> std::io::Result<std::net::UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV6, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_only_v6(false)?;
    s.bind(&"[::]:0".parse::<SocketAddr>().expect("a constant").into())?;
    Ok(s.into())
}

fn one_device(device: &BindDevice) -> Result<std::net::UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    device.bind_sref(&s, false)?;
    s.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)).into())?;
    Ok(s.into())
}

fn print_of(cert: &CertificateDer) -> Print {
    ring::digest::digest(&ring::digest::SHA256, cert).as_ref().try_into().expect("SHA-256 is 32 bytes")
}

fn id_of(print: &Print) -> Id {
    print[..8].try_into().expect("a print is longer")
}

fn peer_print(conn: &Connection) -> Option<Print> {
    let certs = conn.peer_identity()?.downcast::<Vec<CertificateDer<'static>>>().ok()?;
    certs.first().map(print_of)
}

fn configs(cert: CertificateDer<'static>, key: PrivateKeyDer<'static>, known: Arc<Known>) -> Result<(quinn::ServerConfig, quinn::ClientConfig)> {
    // ring, as everything else of the player's TLS.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let pinned = Arc::new(Pinned { known, provider: provider.clone() });
    let tls13 = &[&rustls::version::TLS13];
    let mut server = rustls::ServerConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(tls13)?
        .with_client_cert_verifier(pinned.clone())
        .with_single_cert(vec![cert.clone()], key.clone_key())?;
    let mut client = rustls::ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(tls13)?
        .dangerous()
        .with_custom_certificate_verifier(pinned)
        .with_client_auth_cert(vec![cert], key)?;
    server.alpn_protocols = vec![ALPN.into()];
    client.alpn_protocols = vec![ALPN.into()];

    let mut transport = quinn::TransportConfig::default();
    transport
        // Well inside the ~30 s after which a home router forgets a quiet UDP port.
        .keep_alive_interval(Some(Duration::from_secs(3)))
        // A laptop that changed its network is looked for again after this.
        .max_idle_timeout(Some(Duration::from_secs(10).try_into()?))
        .max_concurrent_uni_streams(1u32.into())
        .max_concurrent_bidi_streams(32u32.into())
        // A fast line to another continent: 8 MB is 400 Mbit/s at 160 ms.
        .stream_receive_window((8u32 << 20).into())
        .send_window(8 << 20);
    // A lost packet means a full queue to Cubic and nothing to BBR, and on somebody's Wi-Fi it means
    // nothing: a 50 Mbit/s line of 100 ms that loses 3 packets in 1000 carried 5 Mbit/s with the one
    // and 41 with the other (examples/line.rs). quinn calls its BBR experimental.
    transport.congestion_controller_factory(Arc::new(quinn::congestion::BbrConfig::default()));
    let transport = Arc::new(transport);
    let mut server = quinn::ServerConfig::with_crypto(Arc::new(QuicServerConfig::try_from(server).context("QUIC server")?));
    server.transport_config(transport.clone());
    let mut client = quinn::ClientConfig::new(Arc::new(QuicClientConfig::try_from(client).context("QUIC client")?));
    client.transport_config(transport);
    Ok((server, client))
}

/// A certificate is accepted because an offer named it, and for no other reason: there is no
/// authority here and no host name. The signature check is what proves its key is held.
#[derive(Debug)]
struct Pinned {
    known: Arc<Known>,
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl Pinned {
    fn expected(&self, cert: &CertificateDer) -> Result<(), rustls::Error> {
        if self.known.0.lock().unwrap().contains(&print_of(cert)) {
            Ok(())
        } else {
            Err(rustls::Error::General("not a member of this room".into()))
        }
    }

    fn signed(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }
}

fn no_tls12() -> Result<HandshakeSignatureValid, rustls::Error> {
    Err(rustls::Error::General("QUIC is TLS 1.3".into()))
}

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(&self, cert: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        self.expected(cert).map(|()| ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        no_tls12()
    }
    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.signed(message, cert, dss)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

impl ClientCertVerifier for Pinned {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }
    fn verify_client_cert(&self, cert: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: UnixTime) -> Result<ClientCertVerified, rustls::Error> {
        self.expected(cert).map(|()| ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        no_tls12()
    }
    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.signed(message, cert, dss)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}
