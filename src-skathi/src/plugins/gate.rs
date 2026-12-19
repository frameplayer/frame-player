//! The way out for what a plugin names and the player fetches: the pictures of its cards, and the film it
//! hands to mpv.
//!
//! An isolate's own `fetch` is held to the plugin's addresses by Skathi: every redirect, every resolved
//! address. An `<img>` and mpv fetch by themselves, and a check of the address they are given says
//! nothing about where a redirect leads, what a playlist names, or what a name resolves to on the
//! viewer's network. So neither is given the address to fetch on its own. Both go through this
//! server on the loopback, which asks the plugin's record at every hop ([`Access::player_may_load`]: what the
//! script may fetch, and the manifest's `mediaHosts`) and dials only what it checked:
//!
//! - **Pictures**: `/p/<ticket>/<address>`. The host fetches it with the cookies of the plugin's own jar,
//!   follows the redirects one by one, and answers with nothing but a picture of a size that can be drawn.
//! - **A film**: an HTTP proxy, mpv's `http-proxy` for that one file. FFmpeg sends it every request of the
//!   file, the segments and the keys of a playlist included: as a whole address for `http:`, as `CONNECT
//!   host:port` for `https:`, where the encryption stays between FFmpeg and the server.
//!
//! **A name is resolved here and the address found is the one dialled**, so a name that changes its
//! answer between a check and a connection changes nothing. A name may lead to a public address, and to an
//! address of a private network only when the viewer granted that address in digits for the same scheme and
//! port (they saw it when they allowed the name): the rule Skathi holds an isolate to (argon-chat/skathi#444,
//! `public_address` in its `webapi/isolate/network.rs`), so a plugin gains nothing by asking the player.
//!
//! **A certificate the viewer accepted (`pin.rs`) is checked here**, for an `https` origin they granted whose
//! certificate the system does not trust. mpv is never told to check nothing: the page hands it the film's
//! address as `http:` and the gate, seeing a pin for the `https` origin of the same host and port, makes the
//! connection itself and holds the server to the pin. The plain hop is the loopback alone.
//!
//! A ticket is a random word the page never shows. Another program of this computer that finds the port has
//! nothing to say to it.
use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime};

use base64::Engine as _;
use reqwest::Url;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;

use super::access::{Access, Via};
use super::kept_on_disk::{self, Header, Place};
use super::Store;

const MAX_HEAD: usize = 32 * 1024;
const HEAD_TIME: Duration = Duration::from_secs(10);
const DIAL_TIME: Duration = Duration::from_secs(10);
/// One address of several: a dead one leaves time for the next.
const ONE_ADDRESS: Duration = Duration::from_secs(4);
/// How long an address is alone before the next is tried beside it. Windows takes two seconds to say that
/// nothing listens on a port, and a name often has an IPv6 address first where its server has none.
const NEXT_ADDRESS: Duration = Duration::from_millis(250);
const MAX_HOPS: usize = 8;

pub(super) const MAX_PICTURE: usize = 8 * 1024 * 1024;
const PICTURE_TIME: Duration = Duration::from_secs(30);
/// Pictures fetched at once, of all plugins.
const PICTURES_AT_ONCE: usize = 12;
/// What is drawn is a card: a picture of more than this is a way to fill memory, not to show a poster.
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 1 << 25;
/// The pictures kept, as they came. A card scrolled out of view and back is not asked of its server again.
/// Their addresses and cookies count as well: a small picture may come by a long address.
const KEPT_BYTES: usize = 48 * 1024 * 1024;
const KEPT_PICTURES: usize = 4096;
/// A picture is used as it is this long after its server gave it or last confirmed it, wherever it is kept.
const KEPT_FOR: Duration = Duration::from_secs(60 * 60);
/// A picture kept on disk and past its hour is asked of its server again: its request waits this long for the answer.
const ASK_AGAIN_TIME: Duration = Duration::from_secs(2);
/// While its server says nothing, a kept picture is shown up to this long after the server last confirmed it.
const STALE_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// Openings of films whose tickets still work: the player's queue may play one again.
const FILMS: usize = 64;
const NOTES: usize = 20;
/// One part of a film read outside mpv (`fetch_part`): the time for its answer, its bytes included.
const PART_TIME: Duration = Duration::from_secs(30);

// ---- Where one may go ----

/// Whether a name may lead to this address. Skathi's `public_address`, which is not exported.
pub(super) fn public_address(addr: IpAddr) -> bool {
    fn public_v4(ip: Ipv4Addr) -> bool {
        let [a, b, _, _] = ip.octets();
        !(ip.is_private() || ip.is_link_local() || ip.is_loopback() || a == 0 || a >= 224 || (a == 100 && (64..128).contains(&b)) || (a == 198 && (18..=19).contains(&b)))
    }
    match addr {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => {
            let s = ip.segments();
            let embedded = |high: u16, low: u16| Ipv4Addr::from((u32::from(high) << 16) | u32::from(low));
            if let Some(v4) = ip.to_ipv4() {
                return public_v4(v4);
            }
            if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
                return public_v4(embedded(s[6], s[7]));
            }
            if s[0] == 0x2002 {
                return public_v4(embedded(s[1], s[2]));
            }
            s[0] & 0xe000 == 0x2000 && s[..2] != [0x2001, 0]
        }
    }
}

/// Which private addresses a name may lead to: those the viewer granted in digits for the scheme and port the
/// name is asked by. None for a request with no record behind it.
#[derive(Clone, Copy)]
struct Granted<'a> {
    access: Option<&'a Access>,
    scheme: &'a str,
}

/// Of what a name resolved to, what may be dialled. `localhost` is a developer's: `Access` lets no other
/// plugin name it.
fn dialable(name: &str, found: impl IntoIterator<Item = SocketAddr>, granted: Granted<'_>) -> Vec<SocketAddr> {
    let local = name.eq_ignore_ascii_case("localhost");
    let private = |a: &SocketAddr| granted.access.is_some_and(|access| access.private_allowed(granted.scheme, a.ip(), a.port()));
    found.into_iter().filter(|a| if local { a.ip().to_canonical().is_loopback() } else { public_address(a.ip()) || private(a) }).collect()
}

async fn resolve(name: &str, port: u16, granted: Granted<'_>) -> Result<Vec<SocketAddr>, String> {
    let found = tokio::net::lookup_host((name, port)).await.map_err(|_| format!("{name} was not found"))?;
    let good = dialable(name, found, granted);
    if good.is_empty() {
        return Err(format!("{name} leads to an address of a private network the viewer did not allow for it"));
    }
    Ok(good)
}

/// The first of `addresses` to answer. The others are let go of.
async fn first_of(addresses: Vec<SocketAddr>) -> Option<TcpStream> {
    let mut tries = tokio::task::JoinSet::new();
    let answered = |done| match done {
        Some(Ok(Ok(Ok(stream)))) => Some(stream),
        _ => None,
    };
    let mut found = None;
    for address in addresses {
        tries.spawn(tokio::time::timeout(ONE_ADDRESS, TcpStream::connect(address)));
        found = tokio::time::timeout(NEXT_ADDRESS, tries.join_next()).await.ok().and_then(answered);
        if found.is_some() {
            break;
        }
    }
    while found.is_none() && !tries.is_empty() {
        found = answered(tries.join_next().await);
    }
    let stream: TcpStream = found?;
    let _ = stream.set_nodelay(true);
    Some(stream)
}

/// A connection to the server of `url`, which the plugin may reach.
async fn dial(access: &Access, url: &Url) -> Result<TcpStream, String> {
    access.player_may_load(url)?;
    let port = url.port_or_known_default().ok_or("an address without a port")?;
    let reach = async {
        // Digits are in the record as they are, or the check above would have refused them.
        let host = url.host_str().unwrap_or_default();
        let addresses = match host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, port)],
            Err(_) => resolve(host, port, Granted { access: Some(access), scheme: url.scheme() }).await?,
        };
        first_of(addresses).await.ok_or_else(|| format!("{} does not answer", url.host_str().unwrap_or_default()))
    };
    tokio::time::timeout(DIAL_TIME, reach).await.map_err(|_| format!("{} does not answer", url.host_str().unwrap_or_default()))?
}

// ---- Tickets ----

#[derive(Default)]
struct Tickets {
    /// The plugin's pictures, by ticket. The record is asked again at each.
    pictures: HashMap<String, String>,
    /// A film, by ticket: whose it is, and where that plugin's record is asked at each connection
    /// ([`Store::film_access`]). An address the viewer took back is refused from then on, the others are
    /// not, and a film goes on when its plugin is switched off under it.
    films: VecDeque<Film>,
    /// What was refused, by plugin, for its author: hosts and reasons, no whole address.
    notes: HashMap<String, VecDeque<String>>,
}

/// One opening's ticket.
struct Film {
    ticket: String,
    plugin: String,
    store: Store,
    /// The `https` origins whose certificate the viewer had accepted when the film was opened: the page
    /// wrote them as `http:` for the hop to the gate, and they are never fetched in plain text, pinned or not.
    pinned: Vec<String>,
    /// What the player could load then. The cookies mpv holds were chosen by it (`Access::strays_to_media`), so a
    /// media host that came with a later version of the plugin is for the next opening, not for this one.
    opened: Arc<Access>,
}

static TICKETS: OnceLock<Mutex<Tickets>> = OnceLock::new();

fn tickets() -> MutexGuard<'static, Tickets> {
    TICKETS.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner())
}

fn word() -> String {
    format!("{:032x}", rand::random::<u128>())
}

fn note(id: &str, text: String) {
    let mut all = tickets();
    let notes = all.notes.entry(id.to_string()).or_default();
    if notes.back() == Some(&text) {
        return;
    }
    if notes.len() >= NOTES {
        notes.pop_front();
    }
    notes.push_back(text);
}

/// What was refused since the last time this was asked, for the plugin's own log.
pub fn take_notes(id: &str) -> Vec<String> {
    tickets().notes.remove(id).map(Vec::from).unwrap_or_default()
}

/// Where the pictures of a plugin are asked for: the address follows, percent-encoded. One for the player's run.
pub fn pictures(store: &Store, id: &str) -> Result<String, String> {
    store.load_access(id)?;
    let port = port()?;
    let mut all = tickets();
    let ticket = match all.pictures.iter().find(|(_, of)| *of == id) {
        Some((ticket, _)) => ticket.clone(),
        None => {
            let ticket = word();
            all.pictures.insert(ticket.clone(), id.to_string());
            ticket
        }
    };
    Ok(format!("http://127.0.0.1:{port}/p/{ticket}/"))
}

/// The proxy a film of the plugin's is opened through, as mpv's `http-proxy` takes it.
pub fn film(store: &Store, id: &str) -> Result<String, String> {
    // FFmpeg goes around a proxy for the hosts this names, and nothing in it can be told not to.
    if std::env::var_os("no_proxy").is_some_and(|v| !v.is_empty()) {
        return Err("the player was started with NO_PROXY set: a plugin's film cannot be held to its addresses".into());
    }
    store.load_access(id)?;
    let opened = store.film_access(id)?;
    let pinned = opened.pins.keys().cloned().collect();
    let port = port()?;
    let ticket = word();
    let mut all = tickets();
    if all.films.len() >= FILMS {
        all.films.pop_front();
    }
    all.films.push_back(Film { ticket: ticket.clone(), plugin: id.to_string(), store: store.clone(), pinned, opened: Arc::new(opened) });
    Ok(format!("http://film:{ticket}@127.0.0.1:{port}"))
}

/// A removed plugin's tickets and pictures go with it: a film of it that plays gets no new connection.
pub fn forget(id: &str) {
    let mut all = tickets();
    all.pictures.retain(|_, of| of != id);
    all.films.retain(|film| film.plugin != id);
    all.notes.remove(id);
    drop(all);
    kept().drop_of(id);
}

/// FFmpeg leaves the proxy out for the hosts of `no_proxy`, in small letters only; everything else here
/// that reads it (reqwest, yt-dlp) reads the large ones as well. Called before any thread is.
///
/// Only where FFmpeg has no proxy of the environment to leave out (`http_proxy`, in small letters, the
/// one it reads): with one, `no_proxy` is what keeps an ordinary stream to a host of the viewer's network
/// off that proxy, so it stays, and a plugin's film is refused instead ([`film`] says why).
pub fn at_start() {
    #[cfg(unix)]
    if let Some(value) = std::env::var_os("no_proxy").filter(|_| std::env::var_os("http_proxy").is_none_or(|p| p.is_empty())) {
        if std::env::var_os("NO_PROXY").is_none() {
            std::env::set_var("NO_PROXY", value);
        }
        std::env::remove_var("no_proxy");
    }
}

// ---- The server ----

/// The server, started by the first ticket.
fn port() -> Result<u16, String> {
    static PORT: Mutex<Option<u16>> = Mutex::new(None);
    let mut port = PORT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(port) = *port {
        return Ok(port);
    }
    let failed = |e: std::io::Error| format!("the plugins' own connection could not be opened: {e}");
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(failed)?;
    listener.set_nonblocking(true).map_err(failed)?;
    let bound = listener.local_addr().map_err(failed)?.port();
    // Registered here, not in the task: a listener the reactor refused (out of resources) is no port to
    // hand out, and the next ticket tries again.
    let listener = crate::net_runtime::within(|| TcpListener::from_std(listener)).map_err(failed)?;
    crate::net_runtime::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _)) => drop(crate::net_runtime::spawn(serve(stream))),
                // Out of descriptors: the next moment may have one.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    });
    *port = Some(bound);
    Ok(bound)
}

struct Head {
    method: String,
    target: String,
    /// As they came, without the line's end.
    lines: Vec<String>,
}

impl Head {
    fn value(&self, name: &str) -> Option<&str> {
        self.lines.iter().find_map(|l| l.split_once(':').filter(|(n, _)| n.trim().eq_ignore_ascii_case(name))).map(|(_, v)| v.trim())
    }
}

async fn read_head(stream: &mut TcpStream) -> Option<Head> {
    let mut bytes = Vec::with_capacity(1024);
    let mut part = [0u8; 2048];
    let end = loop {
        if let Some(at) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
        if bytes.len() > MAX_HEAD {
            return None;
        }
        match stream.read(&mut part).await {
            Ok(n) if n > 0 => bytes.extend_from_slice(&part[..n]),
            _ => return None,
        }
    };
    let text = String::from_utf8(bytes[..end].to_vec()).ok()?;
    let mut lines = text.split("\r\n").map(str::to_string);
    let first = lines.next()?;
    let mut words = first.split(' ');
    let (method, target) = (words.next()?.to_string(), words.next()?.to_string());
    Some(Head { method, target, lines: lines.collect() })
}

async fn say(stream: &mut TcpStream, status: &str, more: &str) {
    let _ = stream.write_all(format!("HTTP/1.1 {status}\r\n{more}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn serve(mut stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let Ok(Some(head)) = tokio::time::timeout(HEAD_TIME, read_head(&mut stream)).await else { return };
    if head.target.starts_with('/') {
        return serve_picture(stream, &head).await;
    }
    serve_film(stream, &head).await;
}

// ---- Films: the proxy ----

fn film_ticket(head: &Head) -> Option<(String, Store, Vec<String>, Arc<Access>)> {
    let given = head.value("proxy-authorization")?.strip_prefix("Basic ")?.trim();
    let pair = String::from_utf8(base64::engine::general_purpose::STANDARD.decode(given).ok()?).ok()?;
    let ticket = pair.strip_prefix("film:")?;
    tickets().films.iter().find(|film| film.ticket == ticket).map(|film| (film.plugin.clone(), film.store.clone(), film.pinned.clone(), film.opened.clone()))
}

async fn serve_film(mut stream: TcpStream, head: &Head) {
    let Some((id, store, was_pinned, opened)) = film_ticket(head) else {
        // FFmpeg sends the ticket only once it is asked for it.
        return say(&mut stream, "407 Proxy Authentication Required", "Proxy-Authenticate: Basic realm=\"film\"\r\n").await;
    };
    let tunnel = head.method == "CONNECT";
    let address = if tunnel { format!("https://{}/", head.target) } else { head.target.clone() };
    let Some(mut url) = Url::parse(&address).ok().filter(|u| tunnel || u.scheme() == "http") else {
        return say(&mut stream, "400 Bad Request", "").await;
    };
    let of = id.clone();
    let access = match crate::net_runtime::spawn_blocking(move || store.film_access(&of)).await.map_err(|e| e.to_string()).and_then(|access| access) {
        Ok(access) => access,
        Err(why) => {
            note(&id, format!("a film was not opened: {why}"));
            return say(&mut stream, "403 Forbidden", "").await;
        }
    };
    // The page writes a pinned origin's film as `http:` (`pin.rs`): its `https` twin is what is asked for.
    let pins = if tunnel { None } else { pinned_twin(&access, &url) };
    if let Some((twin, _)) = &pins {
        url = twin.clone();
    } else if !tunnel && lost_pin(&was_pinned, &url) {
        // Its `http:` was the hop to the gate only: the certificate taken back, it is not fetched in plain text instead.
        note(&id, format!("a film was not opened: the certificate of {} was taken back", host_of(&url)));
        return say(&mut stream, "403 Forbidden", "").await;
    }
    if tunnel && access.pins_of(&url).is_some() {
        // Its certificate is checked here or nowhere: FFmpeg would hold it to the system's trust and fail.
        note(&id, format!("a film was not opened: {} is reached by its accepted certificate through the player, not directly", host_of(&url)));
        return say(&mut stream, "403 Forbidden", "").await;
    }
    if access.player_may_load(&url) == Ok(Via::Media) && opened.player_may_load(&url).is_err() {
        note(&id, format!("a film has to be opened again: {} was added to the plugin since", host_of(&url)));
        return say(&mut stream, "403 Forbidden", "").await;
    }
    let mut server = match dial(&access, &url).await {
        Ok(server) => server,
        Err(why) => {
            note(&id, format!("a film was not opened: {why}"));
            return say(&mut stream, "403 Forbidden", "").await;
        }
    };
    if tunnel {
        if stream.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n").await.is_ok() {
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut server).await;
        }
        return;
    }
    let mut server: Box<dyn Connection> = match &pins {
        None => Box::new(server),
        Some((_, fingerprints)) => match pinned(server, &url, fingerprints).await {
            Ok(tls) => Box::new(tls),
            Err(why) => {
                note(&id, format!("a film was not opened: {why}"));
                return say(&mut stream, "502 Bad Gateway", "").await;
            }
        },
    };
    if server.write_all(forwarded(head, &url).as_bytes()).await.is_err() {
        return say(&mut stream, "502 Bad Gateway", "").await;
    }
    let (mut asks, mut takes) = stream.split();
    let mut more = [0u8; 1];
    // What the server calls its own `https` address is told to mpv as the `http:` one it came by.
    let plain = pins.as_ref().map(|_| (origin_text(&url), origin_text(&plain_twin(&url))));
    // One request to a connection: whatever else the player writes is not passed to this server.
    tokio::select! {
        _ = async { let _ = relay_answer(&mut server, &mut takes, plain.as_ref()).await; let _ = takes.shutdown().await; } => {}
        _ = asks.read(&mut more) => {}
    }
}

/// A connection to a server, plain or within TLS.
trait Connection: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Connection for T {}

fn host_of(url: &Url) -> String {
    url.host_str().unwrap_or_default().to_string()
}

/// `scheme://host:port`, the port always written: how a redirect's address is compared.
fn origin_text(url: &Url) -> String {
    format!("{}://{}:{}", url.scheme(), url.host_str().unwrap_or_default(), url.port_or_known_default().unwrap_or_default())
}

fn plain_twin(url: &Url) -> Url {
    let mut plain = url.clone();
    let port = url.port_or_known_default();
    let _ = plain.set_scheme("http");
    let _ = plain.set_port(port);
    plain
}

/// For a plain `http:` request, the `https` address of the same host and port when the viewer accepted a
/// certificate for it, and that certificate's fingerprints.
fn pinned_twin(access: &Access, url: &Url) -> Option<(Url, Vec<String>)> {
    let mut twin = url.clone();
    let port = url.port_or_known_default()?;
    twin.set_scheme("https").ok()?;
    twin.set_port(Some(port)).ok()?;
    let pins = access.pins_of(&twin)?.to_vec();
    Some((twin, pins))
}

/// Whether a plain `http:` request is for an `https` origin that was pinned when its film was opened.
fn lost_pin(was_pinned: &[String], url: &Url) -> bool {
    let mut twin = url.clone();
    let Some(port) = url.port_or_known_default() else { return false };
    if twin.set_scheme("https").is_err() || twin.set_port(Some(port)).is_err() {
        return false;
    }
    super::state::normal_origin(twin.as_str()).is_ok_and(|origin| was_pinned.contains(&origin))
}

/// TLS over `tcp` to the server of `url`, held to the accepted certificates.
async fn pinned(tcp: TcpStream, url: &Url, fingerprints: &[String]) -> Result<tokio_rustls::client::TlsStream<TcpStream>, String> {
    let config = super::pin::config(fingerprints)?;
    let name = super::pin::server_name(url.host_str().unwrap_or_default())?;
    let shake = tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, tcp);
    tokio::time::timeout(DIAL_TIME, shake)
        .await
        .map_err(|_| format!("{} did not finish its handshake", host_of(url)))?
        .map_err(|e| format!("{}: {e}", host_of(url)))
}

/// The server's answer to the player. With `plain` (the `https` origin and its `http:` twin), a redirect to
/// the same server is told by the address the player asked by, so that it comes back through the pin.
async fn relay_answer<R, W>(server: &mut R, player: &mut W, plain: Option<&(String, String)>) -> std::io::Result<()>
where
    R: tokio::io::AsyncRead + Unpin + ?Sized,
    W: tokio::io::AsyncWrite + Unpin,
{
    let Some((secure, twin)) = plain else {
        tokio::io::copy(server, player).await?;
        return Ok(());
    };
    let mut head = Vec::with_capacity(1024);
    let mut part = [0u8; 2048];
    let end = loop {
        if let Some(at) = head.windows(4).position(|w| w == b"\r\n\r\n") {
            break Some(at);
        }
        if head.len() > MAX_HEAD {
            break None;
        }
        let n = server.read(&mut part).await?;
        if n == 0 {
            break None;
        }
        head.extend_from_slice(&part[..n]);
    };
    match end.and_then(|at| String::from_utf8(head[..at].to_vec()).ok().map(|text| (at, text))) {
        Some((at, text)) => {
            let lines: Vec<String> = text.split("\r\n").map(|line| redirected(line, secure, twin)).collect();
            player.write_all(lines.join("\r\n").as_bytes()).await?;
            player.write_all(&head[at..]).await?;
        }
        None => player.write_all(&head).await?,
    }
    tokio::io::copy(server, player).await?;
    Ok(())
}

/// A `Location` to `secure` (with or without its port written) as one to `twin`; any other line as it is.
fn redirected(line: &str, secure: &str, twin: &str) -> String {
    let Some((name, value)) = line.split_once(':') else { return line.to_string() };
    if !name.trim().eq_ignore_ascii_case("location") {
        return line.to_string();
    }
    let value = value.trim();
    let bare = secure.strip_suffix(":443").unwrap_or(secure);
    // A scheme and a host are the same in any case.
    let strip = |prefix: &str| value.get(..prefix.len()).filter(|head| head.eq_ignore_ascii_case(prefix)).map(|_| &value[prefix.len()..]);
    for prefix in [secure, bare] {
        if let Some(rest) = strip(prefix).filter(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#'])) {
            return format!("{name}: {twin}{rest}");
        }
    }
    line.to_string()
}

/// The request as the server is to see it: its own path, and nothing that was said to the proxy.
fn forwarded(head: &Head, url: &Url) -> String {
    let mut out = format!("{} {}{} HTTP/1.1\r\n", head.method, url.path(), url.query().map(|q| format!("?{q}")).unwrap_or_default());
    for line in &head.lines {
        let name = line.split(':').next().unwrap_or_default().trim().to_ascii_lowercase();
        if !name.starts_with("proxy-") && name != "connection" && name != "keep-alive" {
            out.push_str(line);
            out.push_str("\r\n");
        }
    }
    out.push_str("Connection: close\r\n\r\n");
    out
}

// ---- Pictures ----

#[derive(Clone)]
struct Picture {
    kind: &'static str,
    bytes: Arc<[u8]>,
    /// Every address it was asked of, with the cookies that went there and the certificates it was held to.
    way: Arc<[Hop]>,
    /// When its server gave it or last confirmed it. One read from disk keeps its own: it gets no fresh hour.
    fetched: SystemTime,
    /// What its server is asked again by: the `ETag`, when it is short enough to be a version and not a message
    /// ([`kept_on_disk::ETAG_MAX`]), and the `Last-Modified`.
    etag: Option<String>,
    modified: Option<String>,
}

type Hop = (Url, Option<String>, Option<Vec<String>>);

impl Picture {
    fn size(&self) -> usize {
        self.bytes.len() + self.way.iter().map(|(url, cookies, _)| url.as_str().len() + cookies.as_ref().map_or(0, String::len)).sum::<usize>()
    }

    /// Within its hour: used as it is. A time ahead of the clock proves nothing.
    fn fresh(&self) -> bool {
        self.fetched.elapsed().is_ok_and(|age| age <= KEPT_FOR)
    }
}

#[derive(Default)]
struct Kept {
    /// The oldest first.
    pictures: VecDeque<(String, String, Picture)>,
    /// How many times each plugin was removed: a picture asked for before a removal is not kept after it.
    removals: HashMap<String, u64>,
}

impl Kept {
    fn get(&mut self, id: &str, address: &str) -> Option<Picture> {
        let at = self.pictures.iter().position(|(of, a, ..)| of == id && a == address)?;
        let entry = self.pictures.remove(at)?;
        if !entry.2.fresh() {
            return None;
        }
        let found = entry.2.clone();
        self.pictures.push_back(entry);
        Some(found)
    }

    fn removals_of(&self, id: &str) -> u64 {
        self.removals.get(id).copied().unwrap_or(0)
    }

    /// Kept only while the plugin is the installation it was asked for by (`removals`, read before the fetch), and
    /// only within its hour.
    fn put(&mut self, id: &str, address: &str, picture: Picture, removals: u64) {
        if self.removals_of(id) != removals || !picture.fresh() {
            return;
        }
        // Two cards of one picture were fetched at once, or the one kept is no longer the plugin's to see.
        self.pictures.retain(|(of, a, kept)| !(of == id && a == address) && kept.fresh());
        self.pictures.push_back((id.to_string(), address.to_string(), picture));
        let mut size = self.size();
        while size > KEPT_BYTES || self.pictures.len() > KEPT_PICTURES {
            let Some((_, address, old)) = self.pictures.pop_front() else { break };
            size -= address.len() + old.size();
        }
    }

    fn size(&self) -> usize {
        self.pictures.iter().map(|(_, address, picture)| address.len() + picture.size()).sum()
    }

    fn drop_of(&mut self, id: &str) {
        self.pictures.retain(|(of, ..)| of != id);
        *self.removals.entry(id.to_string()).or_default() += 1;
    }
}

fn kept() -> MutexGuard<'static, Kept> {
    static KEPT: OnceLock<Mutex<Kept>> = OnceLock::new();
    KEPT.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Resolves by [`resolve`]: reqwest dials what this gives and nothing else. Digits never come here; they are
/// in the plugin's record or the check before the request refused them.
struct Names;

impl reqwest::dns::Resolve for Names {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let found = resolve(name.as_str(), 0, Granted { access: None, scheme: "" }).await?;
            Ok(Box::new(found.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// The client for one hop. The shared one dials public addresses alone and trusts what the system trusts; a
/// name the viewer allowed to lead into their network, or an origin whose certificate they accepted, has a
/// client of its own: told the addresses checked here, and holding the server to the pin.
async fn client_for(access: &Access, url: &Url) -> Result<reqwest::Client, String> {
    let host = host_of(url);
    let port = url.port_or_known_default().ok_or("an address without a port")?;
    let pins = access.pins_of(url).map(<[String]>::to_vec);
    let digits = host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>().is_ok();
    let addresses = if digits {
        Vec::new()
    } else {
        let found = resolve(&host, port, Granted { access: Some(access), scheme: url.scheme() }).await?;
        // Every one public: the shared client finds the same by itself.
        if pins.is_none() && found.iter().all(|a| public_address(a.ip())) {
            return client().cloned();
        }
        found
    };
    if pins.is_none() && digits {
        return client().cloned();
    }
    static OWN: OnceLock<Mutex<HashMap<String, reqwest::Client>>> = OnceLock::new();
    let key = format!("{host}|{addresses:?}|{pins:?}");
    let mut own = OWN.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner());
    if let Some(found) = own.get(&key) {
        return Ok(found.clone());
    }
    let mut builder = reqwest::Client::builder()
        .user_agent("FramePlayer")
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(Arc::new(Names))
        .connect_timeout(DIAL_TIME)
        .timeout(PICTURE_TIME);
    if !addresses.is_empty() {
        builder = builder.resolve_to_addrs(&host, &addresses);
    }
    if let Some(pins) = &pins {
        builder = builder.tls_backend_preconfigured(super::pin::config(pins)?);
    }
    let made = builder.build().map_err(|e| e.to_string())?;
    // A handful in a run: a plugin's servers. More are a plugin going round names.
    if own.len() >= 32 {
        own.clear();
    }
    own.insert(key, made.clone());
    Ok(made)
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent("FramePlayer")
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .dns_resolver(Arc::new(Names))
                .connect_timeout(DIAL_TIME)
                .timeout(PICTURE_TIME)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

pub(crate) type Jar = fn(&str, &str) -> Option<String>;

/// Where a plugin may go, as its record says when it is asked: a picture waits for its turn and for every
/// server on its way, and the viewer may have taken an address back meanwhile.
pub(crate) type Grants = Arc<dyn Fn() -> Result<Access, String> + Send + Sync>;

async fn now(grants: &Grants) -> Result<Access, String> {
    let grants = grants.clone();
    crate::net_runtime::spawn_blocking(move || grants()).await.map_err(|e| e.to_string())?
}

/// The cookies the plugin's own requests to an address would carry.
fn own_cookies(id: &str, address: &str) -> Option<String> {
    skathi::isolate_partition(id).ok()?.cookies.header_for(address)
}

async fn cookies_for(id: &str, url: &Url, jar: Jar) -> Option<String> {
    let (of, at) = (id.to_string(), url.to_string());
    crate::net_runtime::spawn_blocking(move || jar(&of, &at)).await.ok().flatten()
}

/// Why a picture was not had.
enum Failed {
    /// No answer, or one that says the server cannot give one now (408, 429, a 5xx).
    Silent(String),
    /// The server took it back: 401, 403, 404, 410.
    Gone(String),
    /// Anything else: an answer that is no picture, a way the plugin may not go.
    Refused(String),
}

impl Failed {
    fn of(status: reqwest::StatusCode, why: String) -> Failed {
        match status.as_u16() {
            401 | 403 | 404 | 410 => Failed::Gone(why),
            408 | 429 | 500..=599 => Failed::Silent(why),
            _ => Failed::Refused(why),
        }
    }

    fn why(self) -> String {
        match self {
            Failed::Silent(why) | Failed::Gone(why) | Failed::Refused(why) => why,
        }
    }
}

/// The picture at `address`, every hop of the way asked of `grants` before it.
async fn fetch_picture(grants: &Grants, id: &str, address: &str, jar: Jar) -> Result<Picture, String> {
    match ask(grants, id, address, jar, None).await {
        Ok(Some(picture)) => Ok(picture),
        Ok(None) => Err("a picture was confirmed that nobody asked about".into()),
        Err(failed) => Err(failed.why()),
    }
}

/// [`fetch_picture`], and with `kept` the address asked whether it still gives that picture, by its validators:
/// `None` is its `304`. The validators go to the address the picture came from and to no other, never along a
/// redirect. A picture with none (none given, or none written down: [`kept_on_disk::names_the_address`]) is asked
/// for whole, and a `304` to that is refused, as it is to a first request.
async fn ask(grants: &Grants, id: &str, address: &str, jar: Jar, kept: Option<&Picture>) -> Result<Option<Picture>, Failed> {
    static AT_ONCE: Semaphore = Semaphore::const_new(PICTURES_AT_ONCE);
    let _turn = AT_ONCE.acquire().await.map_err(|e| Failed::Silent(e.to_string()))?;
    let mut url = Url::parse(address).map_err(|e| Failed::Refused(format!("not an address: {e}")))?;
    let host = |url: &Url| url.host_str().unwrap_or_default().to_string();
    let mut way = Vec::new();
    for hop in 0..MAX_HOPS {
        let access = now(grants).await.map_err(Failed::Refused)?;
        access.player_may_load(&url).map_err(Failed::Refused)?;
        let mut request = client_for(&access, &url).await.map_err(Failed::Silent)?.get(url.clone()).header("accept", "image/*");
        let cookies = cookies_for(id, &url, jar).await;
        if let Some(cookies) = &cookies {
            request = request.header("cookie", cookies);
        }
        let here: Hop = (url.clone(), cookies, access.pins_of(&url).map(<[String]>::to_vec));
        // The validators speak for the picture as it was fetched: asked with other cookies or another accepted
        // certificate than it came by, the answer has to be the picture itself, which is then kept by what was asked.
        let validated = kept.filter(|kept| hop == 0 && (kept.etag.is_some() || kept.modified.is_some()) && kept.way.first() == Some(&here));
        if let Some(kept) = validated {
            if let Some(etag) = &kept.etag {
                request = request.header("if-none-match", etag);
            }
            if let Some(modified) = &kept.modified {
                request = request.header("if-modified-since", modified);
            }
        }
        way.push(here);
        // Without the address: reqwest's own words carry it whole.
        let mut answer = request.send().await.map_err(|e| Failed::Silent(format!("{}: {}", host(&url), cause(&e))))?;
        // Before the redirects: 304 is one of their numbers.
        if answer.status() == reqwest::StatusCode::NOT_MODIFIED {
            return if validated.is_some() { Ok(None) } else { Err(Failed::Refused(format!("{} answered 304", host(&url)))) };
        }
        if answer.status().is_redirection() {
            let next = answer.headers().get("location").and_then(|v| v.to_str().ok()).and_then(|v| url.join(v).ok());
            url = next.ok_or_else(|| Failed::Refused(format!("{} leads nowhere", host(&url))))?;
            continue;
        }
        if !answer.status().is_success() {
            return Err(Failed::of(answer.status(), format!("{} answered {}", host(&url), answer.status().as_u16())));
        }
        let validator = |name: &str, max: usize| answer.headers().get(name).and_then(|v| v.to_str().ok()).filter(|v| !v.is_empty() && v.len() <= max).map(str::to_string);
        let (etag, modified) = (validator("etag", kept_on_disk::ETAG_MAX), validator("last-modified", kept_on_disk::MODIFIED_MAX));
        let mut bytes = Vec::new();
        while let Some(part) = answer.chunk().await.map_err(|e| Failed::Silent(format!("{}: {}", host(&url), cause(&e))))? {
            if bytes.len() + part.len() > MAX_PICTURE {
                return Err(Failed::Refused(format!("a picture of {} is over {} MiB", host(&url), MAX_PICTURE >> 20)));
            }
            bytes.extend_from_slice(&part);
        }
        let (kind, width, height) = measure(&bytes).ok_or_else(|| Failed::Refused(format!("what {} sent is not a picture this player draws", host(&url))))?;
        if !fits(width, height) {
            return Err(Failed::Refused(format!("a picture of {} is {width}x{height}", host(&url))));
        }
        return Ok(Some(Picture { kind, bytes: bytes.into(), way: way.into(), fetched: SystemTime::now(), etag, modified }));
    }
    Err(Failed::Refused(format!("{} leads on and on", host(&url))))
}

/// A picture within [`MAX_SIDE`] and [`MAX_PIXELS`].
fn fits(width: u32, height: u32) -> bool {
    width <= MAX_SIDE && height <= MAX_SIDE && u64::from(width) * u64::from(height) <= MAX_PIXELS
}

/// The kind of a picture this player draws, within the limits; `None` for anything else.
fn drawable(bytes: &[u8]) -> Option<&'static str> {
    measure(bytes).filter(|(_, width, height)| fits(*width, *height)).map(|(kind, ..)| kind)
}

// ---- A film read in parts, outside mpv ----

/// What one request of a film's bytes brought: the bytes, and what the server said of the whole.
#[derive(Debug)]
pub(crate) struct Part {
    pub bytes: Vec<u8>,
    /// The film's whole length, when the server said it (`Content-Range`, or the length of a whole answer).
    pub total: Option<u64>,
    /// The server answered the range (206); otherwise `bytes` is the whole file from its start.
    pub ranged: bool,
    /// The address the bytes came from after the redirects, every one of them checked: the next part is asked
    /// of it, checked again.
    pub url: Url,
    /// What tells this content from another at the same address (`ETag`, else `Last-Modified`), or empty.
    pub stamp: String,
}

/// What the plugin's script gave with a film: the address it opened, and the headers for its requests.
pub(crate) struct Given<'a> {
    pub film: &'a str,
    pub headers: &'a [(String, String)],
}

/// What the plugin's script wrote to prove who it is: not for a server only the player may load from, unless
/// the film itself is there. What else may be a key (`x-api-key`) cannot be told from any other header.
fn names_the_viewer(header: &str) -> bool {
    ["authorization", "cookie"].iter().any(|name| header.eq_ignore_ascii_case(name))
}

/// The bytes `from..from + len` of a plugin's film, every hop of the way asked of `grants` before it, with the
/// plugin's headers (an `Authorization` or a `Cookie` among them stays off a media host that is not the film's
/// own origin) and the cookies of its own jar (none from the jar where the plugin writes `Cookie` itself). A server that ignores the range answers the whole file, which is taken only up to `whole_limit`:
/// a playlist, a segment, a key. What the plugin may not reach, a redirect out of it included, is refused
/// before it is asked; the reason names a host, never the whole address.
pub(crate) async fn fetch_part(
    grants: &Grants,
    id: &str,
    given: Given<'_>,
    address: &str,
    range: (u64, u64),
    whole_limit: usize,
    jar: Jar,
) -> Result<Part, String> {
    let (from, len) = range;
    let mut url = Url::parse(address).map_err(|e| format!("not an address: {e}"))?;
    let host = |url: &Url| url.host_str().unwrap_or_default().to_string();
    let Given { film, headers } = given;
    let own_cookie = headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("cookie"));
    let home = Url::parse(film).ok().map(|film| film.origin());
    for _ in 0..MAX_HOPS {
        let access = now(grants).await?;
        let via = access.player_may_load(&url)?;
        let elsewhere = via == Via::Media && home.as_ref() != Some(&url.origin());
        let mut request = client_for(&access, &url).await?.get(url.clone()).timeout(PART_TIME);
        for (name, value) in headers.iter().filter(|(name, _)| !(elsewhere && names_the_viewer(name))) {
            request = request.header(name.as_str(), value.as_str());
        }
        if !own_cookie {
            if let Some(cookies) = cookies_for(id, &url, jar).await {
                request = request.header("cookie", cookies);
            }
        }
        if len > 0 {
            request = request.header("range", format!("bytes={from}-{}", from + len - 1));
        }
        let mut answer = request.send().await.map_err(|e| format!("{}: {}", host(&url), cause(&e)))?;
        if answer.status().is_redirection() {
            let next = answer.headers().get("location").and_then(|v| v.to_str().ok()).and_then(|v| url.join(v).ok());
            let next = next.ok_or_else(|| format!("{} leads nowhere", host(&url)))?;
            // The plugin's headers and its cookies go with every hop, so a hop off an encrypted connection would
            // send them in the clear: refused, whatever the plugin may reach.
            if url.scheme() == "https" && next.scheme() != "https" {
                return Err(format!("{} leads off an encrypted connection", host(&url)));
            }
            url = next;
            continue;
        }
        let ranged = answer.status().as_u16() == 206;
        if !ranged && !answer.status().is_success() {
            return Err(format!("{} answered {}", host(&url), answer.status().as_u16()));
        }
        let text = |name: &str| answer.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
        let stamp = text("etag").or_else(|| text("last-modified")).unwrap_or_default();
        let total = if ranged {
            text("content-range").and_then(|v| v.rsplit('/').next().and_then(|t| t.trim().parse().ok()))
        } else {
            answer.content_length()
        };
        let limit = if ranged { usize::try_from(len).unwrap_or(usize::MAX) } else { whole_limit };
        if !ranged && total.is_some_and(|t| t > whole_limit as u64) {
            return Err(format!("{} does not give a part of a file of {} MiB", host(&url), total.unwrap_or(0) >> 20));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = answer.chunk().await.map_err(|e| format!("{}: {}", host(&url), cause(&e)))? {
            if bytes.len() + chunk.len() > limit {
                if ranged {
                    bytes.extend_from_slice(&chunk[..limit - bytes.len()]);
                    break;
                }
                return Err(format!("{} does not give a part of a file over {} MiB", host(&url), whole_limit >> 20));
            }
            bytes.extend_from_slice(&chunk);
        }
        let total = total.or_else(|| (!ranged).then_some(bytes.len() as u64));
        return Ok(Part { bytes, total, ranged, url, stamp });
    }
    Err(format!("{} leads on and on", host(&url)))
}

/// Where a plugin may go now, for reading its film outside mpv: asked of its record at every part, so a
/// plugin switched off, or an address the viewer took back, ends the reading at its next request. Unlike a
/// film mpv plays, nothing here goes on for a plugin that is off: it is the player's errand, not the viewer's.
pub(crate) fn film_grants(store: &Store, id: &str) -> Grants {
    let (store, id) = (store.clone(), id.to_string());
    Arc::new(move || store.load_access(&id))
}

/// The plugin's own jar, for a film read outside mpv.
pub(crate) const OWN_JAR: Jar = own_cookies;

/// The innermost reason of a failed request, which names no address.
fn cause(e: &reqwest::Error) -> String {
    let mut at: &dyn std::error::Error = e;
    while let Some(next) = at.source() {
        at = next;
    }
    if std::ptr::eq(at as *const dyn std::error::Error as *const (), e as *const _ as *const ()) { "no answer".into() } else { at.to_string() }
}

/// What a file is and how large its picture, by its first bytes. A drawing (SVG) is none of these: its size
/// says nothing of what drawing it costs.
fn measure(b: &[u8]) -> Option<(&'static str, u32, u32)> {
    let be = |at: usize| Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?));
    let le16 = |at: usize| Some(u32::from(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?)));
    let le24 = |at: usize| Some(u32::from_le_bytes([*b.get(at)?, *b.get(at + 1)?, *b.get(at + 2)?, 0]));
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(("image/png", be(16)?, be(20)?));
    }
    if b.starts_with(b"\xff\xd8\xff") {
        let (w, h) = image::ImageReader::with_format(std::io::Cursor::new(b), image::ImageFormat::Jpeg).into_dimensions().ok()?;
        return Some(("image/jpeg", w, h));
    }
    if b.starts_with(b"GIF8") {
        return Some(("image/gif", le16(6)?, le16(8)?));
    }
    if b.starts_with(b"RIFF") && b.get(8..12)? == b"WEBP" {
        let (w, h) = match b.get(12..16)? {
            b"VP8X" => (le24(24)? + 1, le24(27)? + 1),
            b"VP8L" => {
                let bits = u32::from_le_bytes(b.get(21..25)?.try_into().ok()?);
                ((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
            }
            b"VP8 " => (le16(26)? & 0x3fff, le16(28)? & 0x3fff),
            _ => return None,
        };
        return Some(("image/webp", w, h));
    }
    if b.get(4..8)? == b"ftyp" && matches!(b.get(8..12)?, b"avif" | b"avis" | b"mif1") {
        // Every size the file names ("ispe": a box of a version and two numbers), each judged as one
        // image: one that is over a limit is the size given, else the largest by area. The widest side of
        // one and the tallest of another are no picture's.
        let over = |w: u32, h: u32| w > MAX_SIDE || h > MAX_SIDE || u64::from(w) * u64::from(h) > MAX_PIXELS;
        let sizes = b.windows(4).enumerate().filter(|(_, w)| *w == b"ispe").filter_map(|(at, _)| Some((be(at + 8)?, be(at + 12)?)));
        let (w, h) = sizes.max_by_key(|&(w, h)| (over(w, h), u64::from(w) * u64::from(h)))?;
        return Some(("image/avif", w, h));
    }
    None
}

async fn serve_picture(mut stream: TcpStream, head: &Head) {
    let asked = head.target.strip_prefix("/p/").and_then(|rest| rest.split_once('/'));
    let found = asked.and_then(|(ticket, address)| Some((tickets().pictures.get(ticket)?.clone(), decoded(address)?)));
    let Some((id, address)) = found.filter(|_| head.method == "GET") else {
        return say(&mut stream, "404 Not Found", "").await;
    };
    let of = id.clone();
    let grants: Grants = Arc::new(move || Store::of_app().load_access(&of));
    let Picture { kind, bytes, .. } = match picture(&grants, &id, &address, own_cookies, &Disk::of_app(&id)).await {
        Ok(picture) => picture,
        Err(why) => {
            note(&id, format!("a picture was not shown: {why}"));
            return say(&mut stream, "502 Bad Gateway", "").await;
        }
    };
    // Kept here and nowhere else: the page's own cache is on disk, under the address.
    let head = format!("HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n", bytes.len());
    if stream.write_all(head.as_bytes()).await.is_ok() && stream.write_all(&bytes).await.is_ok() {
        let _ = stream.shutdown().await;
    }
}

/// One kept, or fetched and kept. What is kept is given out only while the whole way to it is the one it
/// would be fetched by now: every address still the plugin's, with the same cookies and the same accepted
/// certificate. A sign-out, another account, an address taken back or a certificate replaced asks the server anew.
/// Memory first, then the disk ([`from_disk`]), then the server.
async fn picture(grants: &Grants, id: &str, address: &str, jar: Jar, disk: &Disk) -> Result<Picture, String> {
    let (found, removals) = {
        let mut kept = kept();
        (kept.get(id, address), kept.removals_of(id))
    };
    if let Some(found) = found {
        let access = now(grants).await?;
        if same_way(&access, id, jar, &found.way).await {
            return Ok(found);
        }
    }
    // Taken before anything is fetched: a clear of the history or a removal of the plugin from here on is not
    // undone by a write that comes after it.
    let epoch = disk.place.epoch();
    let vault = if disk.place.keeps(address) {
        let of = disk.vault.clone();
        crate::net_runtime::spawn_blocking(move || of()).await.unwrap_or(0)
    } else {
        0
    };
    let asked = Asked { id: id.to_string(), address: address.to_string(), removals, epoch, vault, disk: disk.clone(), again: None };
    if let Some(found) = from_disk(grants, jar, &asked).await {
        let found = found?;
        kept().put(id, address, found.clone(), removals);
        return Ok(found);
    }
    let found = fetch_picture(grants, id, address, jar).await?;
    asked.keep(&found, false);
    Ok(found)
}

/// Whether a kept picture's whole way is the one it would be fetched by now: every address still the plugin's, with
/// the same cookies and the same accepted certificate.
async fn same_way(access: &Access, id: &str, jar: Jar, way: &[Hop]) -> bool {
    for (url, cookies, pins) in way {
        // A certificate accepted in place of another is a server the kept picture did not come from.
        if access.player_may_load(url).is_err() || access.pins_of(url).map(<[String]>::to_vec) != *pins || cookies_for(id, url, jar).await != *cookies {
            return false;
        }
    }
    true
}

// ---- Pictures kept between runs ----

/// Where a plugin's pictures are kept between runs ([`kept_on_disk`]), and for which installation.
#[derive(Clone)]
struct Disk {
    place: &'static Place,
    /// The installation the state names for the plugin now (`Record::vault`), 0 for none: read when a picture is
    /// asked for, and again just before one is kept.
    vault: Arc<dyn Fn() -> u64 + Send + Sync>,
}

impl Disk {
    /// The player's, for the plugin `id`. The first one of a run starts the run's clean-up.
    fn of_app(id: &str) -> Disk {
        kept_on_disk::start_once(|| Store::of_app().state().ok().map(|state| state.plugins.values().map(|record| record.vault).collect()));
        let id = id.to_string();
        let vault = move || Store::of_app().state().ok().and_then(|state| state.plugins.get(&id).map(|record| record.vault)).unwrap_or(0);
        Disk { place: kept_on_disk::player(), vault: Arc::new(vault) }
    }
}

/// A request for a picture as things stood when it was made: what a late answer is kept under, if at all.
#[derive(Clone)]
struct Asked {
    id: String,
    address: String,
    /// The plugin's removals in this process ([`Kept::removals_of`]), the purge count and the installation, each
    /// taken before anything was fetched.
    removals: u64,
    epoch: u64,
    vault: u64,
    disk: Disk,
    /// The picture on disk this request asks its server about again, by its version ([`Header::version`]): the one
    /// the answer renews or deletes. None for a request that found none to ask about.
    again: Option<u64>,
}

impl Asked {
    /// A picture its server gave, or confirmed (`renewed`): in memory, and on disk when it came from the address
    /// itself. One that came by a redirect is kept in memory alone, where each address of its way is checked again,
    /// and the file this request asked about again goes: the address no longer gives it. Off the request's way.
    fn keep(&self, picture: &Picture, renewed: bool) {
        kept().put(&self.id, &self.address, picture.clone(), self.removals);
        if self.vault == 0 {
            return;
        }
        let (asked, picture) = (self.clone(), picture.clone());
        drop(crate::net_runtime::spawn_blocking(move || asked.to_disk(&picture, renewed)));
    }

    fn to_disk(&self, picture: &Picture, renewed: bool) -> bool {
        let Disk { place, vault } = &self.disk;
        let [(_, cookies, pins)] = &*picture.way else {
            // The picture this request asked about again, and no other: one kept meanwhile is another answer's.
            if let Some(version) = self.again {
                place.delete(self.vault, &self.address, version);
            }
            return false;
        };
        // A confirmation renews the picture it confirms, and only while that one is still kept; a picture its
        // server gave is a new one, kept over whatever is there.
        let renewal = self.again.filter(|_| renewed);
        let header = Header {
            kind: picture.kind.to_string(),
            fetched: kept_on_disk::seconds(picture.fetched),
            etag: picture.etag.clone(),
            modified: picture.modified.clone(),
            pins: pins.clone(),
            cookies: kept_on_disk::cookies_digest(self.vault, cookies.as_deref()),
            length: picture.bytes.len() as u64,
            version: renewal.unwrap_or_else(kept_on_disk::fresh_version),
        };
        // The installation in the state, not this process's count of removals: another player may have removed it.
        let still = || vault() == self.vault;
        let put = if renewal.is_some() { Place::renew } else { Place::write };
        put(place, self.vault, &self.address, self.epoch, &header, &picture.bytes, &still)
    }

    /// The picture this request asked about again, which its server no longer gives.
    fn forget(&self) {
        let Some(version) = self.again else { return };
        let (place, vault, address) = (self.disk.place, self.vault, self.address.clone());
        drop(crate::net_runtime::spawn_blocking(move || place.delete(vault, &address, version)));
    }
}

/// The picture kept on disk for the address, under the memory's rule: the address still the plugin's, with the same
/// certificates and the same cookies (compared by digest). Within its hour it is used as it is. Past it, its server
/// is asked again ([`revalidate`]) and waited for [`ASK_AGAIN_TIME`] at most; while the server says nothing, the
/// picture is shown up to [`STALE_FOR`] after it was last confirmed, if its way is still the one it came by once the
/// wait is over. `None` when there is none to use.
async fn from_disk(grants: &Grants, jar: Jar, asked: &Asked) -> Option<Result<Picture, String>> {
    if asked.vault == 0 {
        return None;
    }
    let (place, vault, address) = (asked.disk.place, asked.vault, asked.address.clone());
    let stored = crate::net_runtime::spawn_blocking(move || place.read(vault, &address, drawable)).await.ok().flatten()?;
    let url = Url::parse(&asked.address).ok()?;
    let access = now(grants).await.ok()?;
    let cookies = cookies_for(&asked.id, &url, jar).await;
    let pins = access.pins_of(&url).map(<[String]>::to_vec);
    if access.player_may_load(&url).is_err() || pins != stored.header.pins || kept_on_disk::cookies_digest(vault, cookies.as_deref()) != stored.header.cookies {
        return None;
    }
    let asked = &Asked { again: Some(stored.header.version), ..asked.clone() };
    // Checked when it was read: a time no clock holds is a file that is not whole.
    let fetched = stored.fetched;
    let kept = Picture { kind: stored.kind, bytes: stored.bytes.into(), way: [(url, cookies, pins)].into(), fetched, etag: stored.header.etag, modified: stored.header.modified };
    let used = || {
        let (place, address) = (asked.disk.place, asked.address.clone());
        drop(crate::net_runtime::spawn_blocking(move || place.used(vault, &address)));
    };
    if kept.fresh() {
        used();
        return Some(Ok(kept));
    }
    let asking = crate::net_runtime::spawn(revalidate(grants.clone(), jar, asked.clone(), kept.clone()));
    let silent = match tokio::time::timeout(ASK_AGAIN_TIME, asking).await {
        Ok(Ok(Ok(fresh))) => return Some(Ok(fresh)),
        Ok(Ok(Err(Failed::Silent(why)))) => why,
        Ok(Ok(Err(failed))) => return Some(Err(failed.why())),
        Ok(Err(e)) => e.to_string(),
        // Still asking: what comes of it is kept when it comes.
        Err(_) => format!("{} has not answered yet", host_of(&kept.way[0].0)),
    };
    // Shown without its server's word, so judged as things stand after the wait, the checks' own awaits included:
    // the viewer may have signed out, taken the address back or removed the plugin meanwhile, and the thirty days may
    // have run out. A time ahead of the clock proves nothing.
    let still = still_its(grants, jar, asked, &kept.way).await;
    let age = SystemTime::now().duration_since(fetched).unwrap_or(Duration::MAX);
    if age > STALE_FOR || !still {
        return Some(Err(silent));
    }
    used();
    Some(Ok(kept))
}

/// Whether a picture kept on disk may still be shown: the installation the state names is the one it was kept for,
/// and its way is the one it would be fetched by now ([`same_way`]).
async fn still_its(grants: &Grants, jar: Jar, asked: &Asked, way: &[Hop]) -> bool {
    let of = asked.disk.vault.clone();
    let installed = crate::net_runtime::spawn_blocking(move || of()).await.is_ok_and(|vault| vault == asked.vault);
    let Ok(access) = now(grants).await else { return false };
    installed && same_way(&access, &asked.id, jar, way).await
}

/// A kept picture asked of its server again, by its validators. What comes of it is kept whether or not its request
/// still waits: a `304` renews the picture, another picture replaces it, and a server that took it back or answers
/// with no picture takes it off the disk.
async fn revalidate(grants: Grants, jar: Jar, asked: Asked, kept: Picture) -> Result<Picture, Failed> {
    let (fresh, renewed) = match ask(&grants, &asked.id, &asked.address, jar, Some(&kept)).await {
        Ok(Some(fresh)) => (fresh, false),
        Ok(None) => {
            // A `304` speaks for the way it was asked by, and the answer may come after the viewer signed out, took
            // the address back, accepted another certificate or removed the plugin. Judged as things stand then, as
            // a silent server's picture is: neither kept nor shown when it is no longer the plugin's, and not
            // deleted either, since its server did not take it back.
            if !still_its(&grants, jar, &asked, &kept.way).await {
                return Err(Failed::Refused(format!("{} confirmed a picture that is no longer the plugin's to show", host_of(&kept.way[0].0))));
            }
            (Picture { fetched: SystemTime::now(), ..kept }, true)
        }
        Err(failed) => {
            if !matches!(failed, Failed::Silent(_)) {
                asked.forget();
            }
            return Err(failed);
        }
    };
    asked.keep(&fresh, renewed);
    Ok(fresh)
}

/// `encodeURIComponent`, undone.
fn decoded(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(b) = bytes.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        let pair = [bytes.next()?, bytes.next()?];
        out.push(u8::from_str_radix(std::str::from_utf8(&pair).ok()?, 16).ok()?);
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::time::Instant;

    use super::kept_on_disk::Rules;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x10\0\0\0\x18\x08\x02\0\0\0";

    /// A server of one request to a connection: what it was asked is given to `answer`, whose words go back.
    async fn server(answer: impl Fn(String) -> Vec<u8> + Send + Sync + 'static) -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(AtomicUsize::new(0));
        let (answer, count) = (Arc::new(answer), asked.clone());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let (answer, count) = (answer.clone(), count.clone());
                tokio::spawn(async move {
                    let Some(head) = read_head(&mut stream).await else { return };
                    count.fetch_add(1, Ordering::SeqCst);
                    let text = format!("{} {}\n{}", head.method, head.target, head.lines.join("\n"));
                    let _ = stream.write_all(&answer(text)).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        (origin, asked)
    }

    fn answer(status: &str, more: &str, body: &[u8]) -> Vec<u8> {
        [format!("HTTP/1.1 {status}\r\n{more}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes(), body].concat()
    }

    fn granted(origins: &[&str]) -> Grants {
        let access = Access { origins: origins.iter().map(|o| o.to_string()).collect(), ..Access::default() };
        Arc::new(move || Ok(access.clone()))
    }

    /// Hosts the author declared: `hosts`, and `mediaHosts`, which are the player's alone.
    fn declared(hosts: &[&str], media: &[&str]) -> Grants {
        let rules = |all: &[&str]| all.iter().map(|h| crate::plugins::manifest::parse_host_rule(h, true).unwrap()).collect::<Vec<_>>();
        let access = Access { hosts: rules(hosts), media: rules(media), ..Access::default() };
        Arc::new(move || Ok(access.clone()))
    }

    const NO_JAR: Jar = |_, _| None;

    fn pic(bytes: Arc<[u8]>, way: Arc<[Hop]>) -> Picture {
        Picture { kind: "image/png", bytes, way, fetched: SystemTime::now(), etag: None, modified: None }
    }

    /// The history on, nothing purged.
    const OPEN: Rules = Rules { keeps: |_| true, epoch: || 0, commit: |_, _, commit| commit() };

    /// Pictures kept in memory alone, as for an installation from before vaults.
    fn memory() -> Disk {
        Disk { place: kept_on_disk::player(), vault: Arc::new(|| 0) }
    }

    /// A folder of the test's own, and the installation the state names (7), which the test may change.
    struct Shelf {
        disk: Disk,
        place: &'static Place,
        vault: Arc<AtomicU64>,
    }

    fn shelf(name: &str, rules: Rules) -> Shelf {
        let root = std::env::temp_dir().join(format!("fp-gate-kept-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let place: &'static Place = Box::leak(Box::new(Place::at(root, rules)));
        let vault = Arc::new(AtomicU64::new(7));
        let of = vault.clone();
        Shelf { disk: Disk { place, vault: Arc::new(move || of.load(Ordering::SeqCst)) }, place, vault }
    }

    /// What the next run finds: nothing of the plugin's in memory, its removals as they were.
    fn new_run(id: &str) {
        kept().pictures.retain(|(of, ..)| of != id);
    }

    /// A write or a deletion off the request's way, done.
    async fn until(done: impl Fn() -> bool) -> bool {
        for _ in 0..200 {
            if done() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    fn sized(side: u8) -> Vec<u8> {
        [&PNG[..19], &[side], &PNG[20..]].concat()
    }

    #[test]
    fn a_name_leads_to_a_public_address_or_nowhere() {
        let at = |ip: &str| SocketAddr::new(ip.parse().unwrap(), 443);
        let private = [
            "10.0.0.1", "172.16.0.1", "192.168.1.1", "127.0.0.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "::1", "::",
            "::ffff:192.168.1.1", "64:ff9b::c0a8:101", "2002:c0a8:0101::1", "2001::1", "fe80::1", "fd00::1", "ff02::1",
        ];
        let none = Granted { access: None, scheme: "https" };
        for ip in private {
            assert!(dialable("shelf.example", [at(ip)], none).is_empty(), "{ip}");
            // A public address beside it is the only one dialled.
            assert_eq!(dialable("shelf.example", [at(ip), at("93.184.216.34")], none), [at("93.184.216.34")]);
        }
        assert_eq!(dialable("shelf.example", [at("2606:2800:220:1::1")], none).len(), 1);
        assert_eq!(dialable("localhost", [at("127.0.0.1"), at("192.168.1.1"), at("93.184.216.34")], none), [at("127.0.0.1")]);
    }

    #[test]
    fn a_name_leads_to_a_private_address_the_viewer_granted_in_digits_for_its_scheme_and_port() {
        let at = |ip: &str, port: u16| SocketAddr::new(ip.parse().unwrap(), port);
        let access = Access { origins: vec!["https://media.example.net:443".into(), "https://192.168.1.20:443".into()], ..Access::default() };
        let https = Granted { access: Some(&access), scheme: "https" };
        assert_eq!(dialable("media.example.net", [at("192.168.1.20", 443), at("192.168.1.21", 443)], https), [at("192.168.1.20", 443)]);
        assert!(dialable("media.example.net", [at("192.168.1.20", 8443)], https).is_empty(), "another port");
        assert!(dialable("media.example.net", [at("192.168.1.20", 443)], Granted { access: Some(&access), scheme: "http" }).is_empty(), "another scheme");
    }

    #[test]
    fn a_film_opened_by_a_pinned_certificate_is_not_fetched_in_plain_text_once_it_is_taken_back() {
        let pinned = vec!["https://192.168.1.20:8920".to_string()];
        assert!(lost_pin(&pinned, &Url::parse("http://192.168.1.20:8920/film.mkv").unwrap()));
        assert!(!lost_pin(&pinned, &Url::parse("http://192.168.1.20:8096/film.mkv").unwrap()), "another port");
        assert!(!lost_pin(&[], &Url::parse("http://192.168.1.20:8920/film.mkv").unwrap()), "opened over http");
    }

    #[test]
    fn a_redirect_to_the_pinned_server_comes_back_by_its_plain_address() {
        let (secure, twin) = ("https://192.168.1.20:8920", "http://192.168.1.20:8920");
        assert_eq!(redirected("Location: https://192.168.1.20:8920/a?b", secure, twin), "Location: http://192.168.1.20:8920/a?b");
        assert_eq!(redirected("location:https://192.168.1.20:8920", secure, twin), "location: http://192.168.1.20:8920");
        assert_eq!(redirected("Location: https://192.168.1.20:89201/a", secure, twin), "Location: https://192.168.1.20:89201/a", "another port");
        assert_eq!(redirected("Location: https://other.example/a", secure, twin), "Location: https://other.example/a");
        assert_eq!(redirected("Location: https://media.example.net/a", "https://media.example.net:443", "http://media.example.net:443"), "Location: http://media.example.net:443/a");
        assert_eq!(redirected("X-Location: https://192.168.1.20:8920/", secure, twin), "X-Location: https://192.168.1.20:8920/");
        assert_eq!(redirected("Location: HTTPS://MEDIA.EXAMPLE.NET/Next", "https://media.example.net:443", "http://media.example.net:443"), "Location: http://media.example.net:443/Next");
    }

    #[tokio::test]
    async fn an_address_nobody_listens_on_does_not_hold_up_the_next() {
        let here = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = here.local_addr().unwrap();
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let nobody = free.local_addr().unwrap();
        drop(free);
        let started = Instant::now();
        let stream = first_of(vec![nobody, at]).await.unwrap();
        assert_eq!(stream.peer_addr().unwrap(), at);
        // Windows alone takes two seconds over the first.
        assert!(started.elapsed() < Duration::from_millis(1500), "{:?}", started.elapsed());
        assert!(first_of(vec![nobody]).await.is_none());
    }

    #[tokio::test]
    async fn a_picture_is_followed_only_where_the_plugin_may_go() {
        let (other, other_asked) = server(|_| answer("200 OK", "", PNG)).await;
        let to = other.clone();
        let (own, _) = server(move |head| match head.split([' ', '?', '\n']).nth(1).unwrap() {
            "/here" => answer("302 Found", "Location: /poster.png\r\n", b""),
            "/away" => answer("302 Found", &format!("Location: {to}/poster.png\r\n"), b""),
            "/file" => answer("302 Found", "Location: file:///etc/hosts\r\n", b""),
            "/round" => answer("302 Found", "Location: /round\r\n", b""),
            "/page" => answer("200 OK", "Content-Type: image/png\r\n", b"<html>the router's page</html>"),
            "/drawing" => answer("200 OK", "Content-Type: image/svg+xml\r\n", b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            "/huge" => answer("200 OK", "", &[&PNG[..16], &60_000u32.to_be_bytes(), &60_000u32.to_be_bytes(), &PNG[24..]].concat()),
            "/heavy" => answer("200 OK", "", &[PNG, &vec![0; MAX_PICTURE]].concat()),
            "/poster.png" if head.contains("cookie: session=1") => answer("200 OK", "", PNG),
            _ => answer("403 Forbidden", "", b""),
        })
        .await;
        let jar: Jar = |_, _| Some("session=1".into());
        let access = granted(&[&own]);
        let get = |path: &'static str, jar: Jar| {
            let (access, own) = (access.clone(), own.clone());
            async move { fetch_picture(&access, "org.example.gate", &format!("{own}{path}"), jar).await.map(|p| p.kind) }
        };
        assert_eq!(get("/poster.png", jar).await, Ok("image/png"));
        assert_eq!(get("/here", jar).await, Ok("image/png"), "with the cookies at every hop");
        assert!(get("/poster.png", NO_JAR).await.unwrap_err().contains("403"));
        for path in ["/away", "/file", "/round", "/page", "/drawing", "/huge", "/heavy"] {
            let why = get(path, jar).await.expect_err(path);
            assert!(!why.contains('/') || path == "/heavy", "{why}: no address in it");
        }
        assert_eq!(other_asked.load(Ordering::SeqCst), 0, "the server it was led to was never asked");
        // And once allowed there, it goes.
        assert!(fetch_picture(&granted(&[&own, &other]), "org.example.gate", &format!("{own}/away"), jar).await.is_ok());
    }

    #[tokio::test]
    async fn an_address_taken_back_while_a_picture_is_on_its_way_is_not_asked() {
        let (second, second_asked) = server(|_| answer("200 OK", "", PNG)).await;
        let held = Arc::new(Mutex::new(Vec::new()));
        let (to, taken) = (second.clone(), held.clone());
        // Taken back between the first server's answer and the second's turn.
        let (first, _) = server(move |_| {
            taken.lock().unwrap().pop();
            answer("302 Found", &format!("Location: {to}/poster.png\r\n"), b"")
        })
        .await;
        *held.lock().unwrap() = vec![first.clone(), second];
        let grants: Grants = Arc::new(move || Ok(Access { origins: held.lock().unwrap().clone(), ..Access::default() }));
        assert!(fetch_picture(&grants, "org.example.taken", &format!("{first}/poster"), NO_JAR).await.map(|p| p.kind).unwrap_err().contains("may reach"));
        assert_eq!(second_asked.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_picture_is_asked_for_once_while_it_is_kept_and_allowed() {
        let (own, asked) = server(|_| answer("200 OK", "", PNG)).await;
        let address = format!("{own}/poster.png");
        for _ in 0..3 {
            picture(&granted(&[&own]), "org.example.kept", &address, NO_JAR, &memory()).await.unwrap();
        }
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        assert!(picture(&granted(&[]), "org.example.kept", &address, NO_JAR, &memory()).await.is_err(), "the address was taken back");
        // Another plugin's is another's.
        picture(&granted(&[&own]), "org.example.other", &address, NO_JAR, &memory()).await.unwrap();
        assert_eq!(asked.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_kept_picture_is_given_out_only_by_the_way_it_came() {
        static ACCOUNT: AtomicUsize = AtomicUsize::new(1);
        let jar: Jar = |_, _| Some(ACCOUNT.load(Ordering::SeqCst)).filter(|a| *a > 0).map(|a| format!("session={a}"));
        let sized = |side: u8| [&PNG[..19], &[side], &PNG[20..]].concat();
        let (second, second_asked) = server(move |head| if head.contains("session=1") { answer("200 OK", "", &sized(1)) } else if head.contains("session=2") { answer("200 OK", "", &sized(2)) } else { answer("403 Forbidden", "", b"") }).await;
        let to = second.clone();
        let (first, _) = server(move |_| answer("302 Found", &format!("Location: {to}/poster.png\r\n"), b"")).await;
        let (both, address) = (granted(&[&first, &second]), format!("{first}/poster"));
        let get = |access: Grants| { let address = address.clone(); async move { picture(&access, "org.example.way", &address, jar, &memory()).await.map(|p| p.bytes[19]) } };
        assert_eq!((get(both.clone()).await, get(both.clone()).await), (Ok(1), Ok(1)));
        assert_eq!(second_asked.load(Ordering::SeqCst), 1);
        ACCOUNT.store(2, Ordering::SeqCst);
        assert_eq!((get(both.clone()).await, get(both.clone()).await), (Ok(2), Ok(2)), "another account's is its own, and is kept");
        assert_eq!(second_asked.load(Ordering::SeqCst), 2);
        assert!(get(granted(&[&first])).await.is_err(), "where it led is no longer the plugin's");
        ACCOUNT.store(0, Ordering::SeqCst);
        assert!(get(both).await.unwrap_err().contains("403"), "signed out");
    }

    #[tokio::test]
    async fn a_picture_on_disk_names_nothing_of_its_address_and_is_its_installation_s_and_account_s() {
        static ACCOUNT: AtomicUsize = AtomicUsize::new(1);
        let jar: Jar = |_, _| Some(format!("session=s3cr3t{}", ACCOUNT.load(Ordering::SeqCst)));
        let (own, asked) = server(|_| answer("200 OK", "ETag: \"v1\"\r\n", PNG)).await;
        let shelf = shelf("names", OPEN);
        let (id, grants) = ("org.example.named", granted(&[&own]));
        let address = format!("{own}/library/items/zebra/poster.png?quartz=yes&key=hidden");
        picture(&grants, id, &address, jar, &shelf.disk).await.unwrap();
        let file = shelf.place.file_of(7, &address);
        assert!(until(|| file.exists()).await);
        for (name, bytes) in shelf.place.files() {
            let text = format!("{name} {}", String::from_utf8_lossy(&bytes));
            for part in ["127.0.0.1", "http", "library", "items", "zebra", "poster", "quartz", "hidden", "session", "s3cr3t"] {
                assert!(!text.contains(part), "{part} is in {name}");
            }
        }
        new_run(id);
        assert_eq!(picture(&grants, id, &address, jar, &shelf.disk).await.unwrap().bytes[..], *PNG);
        assert_eq!(asked.load(Ordering::SeqCst), 1, "read from disk");
        new_run(id);
        ACCOUNT.store(2, Ordering::SeqCst);
        picture(&grants, id, &address, jar, &shelf.disk).await.unwrap();
        assert_eq!(asked.load(Ordering::SeqCst), 2, "another account's is not this one's");
        // Removed and installed again: the installation has another vault.
        new_run(id);
        shelf.vault.store(8, Ordering::SeqCst);
        picture(&grants, id, &address, jar, &shelf.disk).await.unwrap();
        assert_eq!(asked.load(Ordering::SeqCst), 3, "an earlier installation's are not the later one's");
        new_run(id);
        assert!(picture(&granted(&[]), id, &address, jar, &shelf.disk).await.is_err(), "the address was taken back");
    }

    #[tokio::test]
    async fn past_its_hour_a_picture_on_disk_is_asked_again_and_kept_by_the_answer() {
        static ANSWER: AtomicUsize = AtomicUsize::new(200);
        let (own, asked) = server(|head| {
            let validated = head.to_ascii_lowercase().contains("if-none-match: \"v1\"");
            match ANSWER.load(Ordering::SeqCst) {
                304 if validated => answer("304 Not Modified", "ETag: \"v1\"\r\n", b""),
                304 => answer("200 OK", "", &sized(3)),
                201 => answer("200 OK", "ETag: \"v2\"\r\n", &sized(2)),
                503 => answer("503 Service Unavailable", "", b""),
                403 => answer("403 Forbidden", "", b""),
                _ => answer("200 OK", "ETag: \"v1\"\r\nLast-Modified: Tue, 01 Dec 2026 10:00:00 GMT\r\n", &sized(1)),
            }
        })
        .await;
        let shelf = shelf("again", OPEN);
        let (id, grants, address) = ("org.example.again", granted(&[&own]), format!("{own}/poster.png"));
        let get = || async { picture(&grants, id, &address, NO_JAR, &shelf.disk).await.map(|p| p.bytes[19]) };
        let header = || shelf.place.header_of(7, &address);
        let hour_ago = || kept_on_disk::seconds(SystemTime::now()) - 3600;
        assert_eq!(get().await, Ok(1));
        assert!(until(|| header().is_some()).await);
        assert_eq!(header().unwrap().modified.as_deref(), Some("Tue, 01 Dec 2026 10:00:00 GMT"));
        // Unchanged: the file is the one it was, confirmed now.
        new_run(id);
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        ANSWER.store(304, Ordering::SeqCst);
        assert_eq!(get().await, Ok(1), "by its ETag");
        assert!(until(|| header().is_some_and(|h| h.fetched > hour_ago())).await, "a 304 renews it");
        // Changed: the new one replaces it.
        new_run(id);
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        ANSWER.store(201, Ordering::SeqCst);
        assert_eq!(get().await, Ok(2));
        assert!(until(|| header().is_some_and(|h| h.etag.as_deref() == Some("\"v2\"") && h.fetched > hour_ago())).await);
        // The server cannot answer: the one kept, for thirty days after it was last confirmed.
        new_run(id);
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        ANSWER.store(503, Ordering::SeqCst);
        assert_eq!(get().await, Ok(2));
        new_run(id);
        shelf.place.backdate(7, &address, STALE_FOR);
        assert!(get().await.unwrap_err().contains("503"));
        // Taken back: not shown, and gone.
        new_run(id);
        ANSWER.store(403, Ordering::SeqCst);
        assert!(get().await.unwrap_err().contains("403"));
        assert!(until(|| header().is_none()).await);
        assert_eq!(asked.load(Ordering::SeqCst), 6);
    }

    #[tokio::test]
    async fn a_server_that_says_nothing_holds_a_kept_picture_back_two_seconds_at_most() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let own = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                held.push(stream);
            }
        });
        let shelf = shelf("silent", OPEN);
        let (id, grants, address) = ("org.example.silent", granted(&[&own]), format!("{own}/poster.png"));
        let fetched = kept_on_disk::seconds(SystemTime::now() - KEPT_FOR * 2);
        let header = Header { kind: "image/png".into(), fetched, etag: Some("\"v1\"".into()), modified: None, pins: None, cookies: None, length: PNG.len() as u64, version: 1 };
        assert!(shelf.place.write(7, &address, 0, &header, PNG, &|| true));
        let started = Instant::now();
        assert_eq!(picture(&grants, id, &address, NO_JAR, &shelf.disk).await.unwrap().bytes[..], *PNG);
        assert!(started.elapsed() < ASK_AGAIN_TIME + Duration::from_secs(1));
        new_run(id);
        // Within its thirty days when it was read, past them by the end of the wait.
        let fetched = kept_on_disk::seconds(SystemTime::now() - STALE_FOR + ASK_AGAIN_TIME / 4 * 3);
        assert!(shelf.place.write(7, &address, 0, &Header { fetched, ..header }, PNG, &|| true));
        assert!(picture(&grants, id, &address, NO_JAR, &shelf.disk).await.is_err(), "past its thirty days");
        assert!(shelf.place.header_of(7, &address).is_some(), "kept for the answer still to come");
    }

    #[tokio::test]
    async fn a_sign_out_while_the_server_is_waited_for_keeps_the_kept_picture_back() {
        static ACCOUNT: AtomicUsize = AtomicUsize::new(1);
        let jar: Jar = |_, _| Some(ACCOUNT.load(Ordering::SeqCst)).filter(|a| *a > 0).map(|a| format!("session={a}"));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let own = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                held.push(stream);
            }
        });
        let shelf = shelf("signed-out", OPEN);
        let (id, grants, address) = ("org.example.signed", granted(&[&own]), format!("{own}/poster.png"));
        let fetched = kept_on_disk::seconds(SystemTime::now() - KEPT_FOR * 2);
        let cookies = kept_on_disk::cookies_digest(7, Some("session=1"));
        let header = Header { kind: "image/png".into(), fetched, etag: Some("\"v1\"".into()), modified: None, pins: None, cookies, length: PNG.len() as u64, version: 1 };
        assert!(shelf.place.write(7, &address, 0, &header, PNG, &|| true));
        let signed_out = async {
            tokio::time::sleep(ASK_AGAIN_TIME / 4).await;
            ACCOUNT.store(0, Ordering::SeqCst);
        };
        let (shown, ()) = tokio::join!(picture(&grants, id, &address, jar, &shelf.disk), signed_out);
        assert!(shown.is_err(), "the account's picture, to nobody's");
        new_run(id);
        ACCOUNT.store(1, Ordering::SeqCst);
        let removed = async {
            tokio::time::sleep(ASK_AGAIN_TIME / 4).await;
            shelf.vault.store(0, Ordering::SeqCst);
        };
        let (shown, ()) = tokio::join!(picture(&grants, id, &address, jar, &shelf.disk), removed);
        assert!(shown.is_err(), "a removed plugin's");
    }

    #[tokio::test]
    async fn the_thirty_days_are_judged_once_the_way_is_checked() {
        let (own, _) = server(|_| answer("503 Service Unavailable", "", b"")).await;
        let shelf = shelf("judged", OPEN);
        let (id, grants, address) = ("org.example.judged", granted(&[&own]), format!("{own}/poster.png"));
        // Within its thirty days by two seconds when the server's answer comes, past them once the check after it
        // has read the installation.
        let fetched = kept_on_disk::seconds(SystemTime::now() - STALE_FOR) + 2;
        let header = Header { kind: "image/png".into(), fetched, etag: Some("\"v1\"".into()), modified: None, pins: None, cookies: None, length: PNG.len() as u64, version: 1 };
        assert!(shelf.place.write(7, &address, 0, &header, PNG, &|| true));
        let reads = Arc::new(AtomicUsize::new(0));
        let installation = move || {
            // The first read is the request's own; the second is the check after the answer.
            if reads.fetch_add(1, Ordering::SeqCst) == 1 {
                std::thread::sleep(Duration::from_millis(2500));
            }
            7
        };
        let slow = Disk { place: shelf.place, vault: Arc::new(installation) };
        let shown = picture(&grants, id, &address, NO_JAR, &slow).await.map(|p| p.kind);
        assert!(shown.unwrap_err().contains("503"), "past its thirty days by then");
    }

    #[tokio::test]
    async fn a_confirmation_that_comes_after_a_sign_out_or_a_removal_is_neither_kept_nor_shown() {
        static ACCOUNT: AtomicUsize = AtomicUsize::new(1);
        // What happens while the server answers: 1 the viewer signs out, 2 the plugin is removed.
        static MEANWHILE: AtomicUsize = AtomicUsize::new(0);
        let jar: Jar = |_, _| Some(ACCOUNT.load(Ordering::SeqCst)).filter(|a| *a > 0).map(|a| format!("session={a}"));
        let shelf = shelf("confirmed-late", OPEN);
        let installation = shelf.vault.clone();
        let (own, _) = server(move |head| {
            match MEANWHILE.load(Ordering::SeqCst) {
                1 => ACCOUNT.store(0, Ordering::SeqCst),
                2 => installation.store(0, Ordering::SeqCst),
                _ => {}
            }
            let asked = head.to_ascii_lowercase();
            if asked.contains("if-none-match: \"v1\"") && asked.contains("session=1") { answer("304 Not Modified", "", b"") } else { answer("403 Forbidden", "", b"") }
        })
        .await;
        let (id, grants, address) = ("org.example.late", granted(&[&own]), format!("{own}/poster.png"));
        let fetched = kept_on_disk::seconds(SystemTime::now() - KEPT_FOR * 2);
        let cookies = kept_on_disk::cookies_digest(7, Some("session=1"));
        let header = Header { kind: "image/png".into(), fetched, etag: Some("\"v1\"".into()), modified: None, pins: None, cookies, length: PNG.len() as u64, version: 1 };
        for (meanwhile, what) in [(1, "signed out"), (2, "removed")] {
            new_run(id);
            ACCOUNT.store(1, Ordering::SeqCst);
            shelf.vault.store(7, Ordering::SeqCst);
            assert!(shelf.place.write(7, &address, 0, &header, PNG, &|| true));
            MEANWHILE.store(meanwhile, Ordering::SeqCst);
            assert!(picture(&grants, id, &address, jar, &shelf.disk).await.is_err(), "{what}: not shown");
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert!(kept().get(id, &address).is_none(), "{what}: not kept in memory");
            assert_eq!(shelf.place.header_of(7, &address).map(|h| h.fetched), Some(fetched), "{what}: neither renewed nor deleted");
        }
    }

    #[tokio::test]
    async fn a_validator_that_names_the_address_is_not_written_down() {
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        let (own, _) = server(move |head| {
            let asked = head.to_ascii_lowercase();
            log.lock().unwrap().push(asked.clone());
            if asked.contains("if-modified-since") {
                return answer("304 Not Modified", "", b"");
            }
            // The address as it was asked for, then decoded, with a date beside the second.
            if asked.contains("zebra%20one") {
                answer("200 OK", "ETag: \"/library/zebra one/poster.png\"\r\nLast-Modified: Tue, 01 Dec 2026 10:00:00 GMT\r\n", PNG)
            } else {
                answer("200 OK", "ETag: \"/library/zebra/poster.png?key=hidden\"\r\n", PNG)
            }
        })
        .await;
        let shelf = shelf("validators", OPEN);
        let (id, grants) = ("org.example.validators-named", granted(&[&own]));
        let (asked, decoded) = (format!("{own}/library/zebra/poster.png?key=hidden"), format!("{own}/library/zebra%20one/poster.png"));
        for address in [&asked, &decoded] {
            picture(&grants, id, address, NO_JAR, &shelf.disk).await.unwrap();
            assert!(until(|| shelf.place.header_of(7, address).is_some()).await);
        }
        assert_eq!(shelf.place.header_of(7, &asked).map(|h| (h.etag, h.modified)), Some((None, None)));
        assert_eq!(shelf.place.header_of(7, &decoded).map(|h| (h.etag, h.modified)), Some((None, Some("Tue, 01 Dec 2026 10:00:00 GMT".into()))));
        for (name, bytes) in shelf.place.files() {
            let text = format!("{name} {}", String::from_utf8_lossy(&bytes));
            for part in ["library", "zebra", "poster", "hidden"] {
                assert!(!text.contains(part), "{part} is in {name}");
            }
        }
        // Past their hour: one asked for whole, the other by its date alone.
        new_run(id);
        for address in [&asked, &decoded] {
            shelf.place.backdate(7, address, KEPT_FOR * 2);
            assert_eq!(picture(&grants, id, address, NO_JAR, &shelf.disk).await.unwrap().bytes[..], *PNG);
        }
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 4);
        assert!(seen.iter().all(|asked| !asked.contains("if-none-match")), "no validator that names the address went back");
        assert!(!seen[2].contains("if-modified-since") && seen[3].contains("if-modified-since"));
    }

    #[tokio::test]
    async fn a_kept_picture_from_a_time_no_clock_holds_is_taken_for_one_not_whole() {
        let (own, asked) = server(|_| answer("200 OK", "", PNG)).await;
        let shelf = shelf("no-clock", OPEN);
        let (id, grants, address) = ("org.example.clock", granted(&[&own]), format!("{own}/poster.png"));
        let header = Header { kind: "image/png".into(), fetched: u64::MAX, etag: None, modified: None, pins: None, cookies: None, length: PNG.len() as u64, version: 1 };
        assert!(shelf.place.write(7, &address, 0, &header, PNG, &|| true));
        assert_eq!(picture(&grants, id, &address, NO_JAR, &shelf.disk).await.unwrap().bytes[..], *PNG);
        assert_eq!(asked.load(Ordering::SeqCst), 1, "fetched again");
        assert!(until(|| shelf.place.header_of(7, &address).is_some_and(|h| h.version != 1 && h.fetched != u64::MAX)).await, "and kept again");
    }

    #[tokio::test]
    async fn validators_go_only_with_the_cookies_and_certificates_the_picture_came_by() {
        static ACCOUNT: AtomicUsize = AtomicUsize::new(1);
        let jar: Jar = |_, _| Some(format!("session={}", ACCOUNT.load(Ordering::SeqCst)));
        let (own, _) = server(|head| {
            let validated = head.to_ascii_lowercase().contains("if-none-match");
            if validated { answer("304 Not Modified", "", b"") } else { answer("200 OK", "ETag: \"v2\"\r\n", &sized(2)) }
        })
        .await;
        let (id, grants, address) = ("org.example.validators", granted(&[&own]), format!("{own}/poster.png"));
        let url = Url::parse(&address).unwrap();
        let kept = Picture { etag: Some("\"v1\"".into()), ..pic(sized(1).into(), [(url, Some("session=1".into()), None)].into()) };
        assert!(matches!(ask(&grants, id, &address, jar, Some(&kept)).await, Ok(None)), "the same account: a 304");
        ACCOUNT.store(2, Ordering::SeqCst);
        let Ok(Some(fresh)) = ask(&grants, id, &address, jar, Some(&kept)).await else { panic!("another account is given the picture itself") };
        assert_eq!(fresh.bytes[19], 2);
        assert_eq!(fresh.way[0].1.as_deref(), Some("session=2"), "kept by what was asked");
    }

    #[tokio::test]
    async fn a_picture_kept_without_validators_is_asked_for_whole() {
        let (own, _) = server(|_| answer("304 Not Modified", "", b"")).await;
        let (id, grants, address) = ("org.example.unvalidated", granted(&[&own]), format!("{own}/poster.png"));
        let kept = pic(PNG.into(), [(Url::parse(&address).unwrap(), None, None)].into());
        assert!(matches!(ask(&grants, id, &address, NO_JAR, Some(&kept)).await, Err(Failed::Refused(_))), "a 304 to a request with nothing to compare is no confirmation");
    }

    #[tokio::test]
    async fn a_picture_by_a_redirect_stays_in_memory_and_validators_do_not_follow_one() {
        static MOVED: AtomicUsize = AtomicUsize::new(0);
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        let (second, _) = server(move |head| {
            log.lock().unwrap().push(head);
            answer("200 OK", "ETag: \"v2\"\r\n", &sized(2))
        })
        .await;
        let to = second.clone();
        let (first, _) = server(move |_| match MOVED.load(Ordering::SeqCst) {
            1 => answer("302 Found", &format!("Location: {to}/elsewhere.png\r\n"), b""),
            _ => answer("200 OK", "ETag: \"v1\"\r\n", &sized(1)),
        })
        .await;
        let shelf = shelf("moved", OPEN);
        let (id, grants, address) = ("org.example.moved", granted(&[&first, &second]), format!("{first}/poster.png"));
        picture(&grants, id, &address, NO_JAR, &shelf.disk).await.unwrap();
        let file = shelf.place.file_of(7, &address);
        assert!(until(|| file.exists()).await, "from the address itself");
        new_run(id);
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        MOVED.store(1, Ordering::SeqCst);
        assert_eq!(picture(&grants, id, &address, NO_JAR, &shelf.disk).await.unwrap().bytes[19], 2);
        assert!(until(|| !file.exists()).await, "by a redirect: in memory alone");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert!(!seen[0].to_ascii_lowercase().contains("if-none-match"), "the validators go to the address they came from alone");
    }

    #[tokio::test]
    async fn a_clear_or_a_removal_while_a_picture_is_fetched_keeps_it_off_the_disk() {
        static CLEARS: AtomicU64 = AtomicU64::new(0);
        let rules = Rules { epoch: || CLEARS.load(Ordering::SeqCst), commit: |_, epoch, commit| CLEARS.load(Ordering::SeqCst) <= epoch && commit(), ..OPEN };
        let shelf = shelf("cleared", rules);
        let (own, _) = server(|_| {
            CLEARS.fetch_add(1, Ordering::SeqCst);
            answer("200 OK", "", PNG)
        })
        .await;
        let id = "org.example.cleared";
        assert!(picture(&granted(&[&own]), id, &format!("{own}/cleared.png"), NO_JAR, &shelf.disk).await.is_ok(), "shown all the same");
        let vault = shelf.vault.clone();
        let (other, _) = server(move |_| {
            vault.store(0, Ordering::SeqCst);
            answer("200 OK", "", PNG)
        })
        .await;
        assert!(picture(&granted(&[&other]), id, &format!("{other}/removed.png"), NO_JAR, &shelf.disk).await.is_ok());
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(shelf.place.files(), vec![], "nothing landed, and nothing was left behind");
    }

    #[test]
    fn what_is_kept_has_an_end() {
        let mut kept = Kept::default();
        for n in 0..20 {
            kept.put("a", &n.to_string(), pic(vec![0; KEPT_BYTES / 8].into(), [].into()), 0);
        }
        assert_eq!(kept.pictures.len(), 7, "the addresses take their part");
        kept.drop_of("a");
        assert_eq!((kept.pictures.len(), kept.size()), (0, 0));
        // Asked for before the removal, fetched after it.
        kept.put("a", "late", pic([0].into(), [].into()), 0);
        assert!(kept.pictures.is_empty(), "a picture of the removed plugin is not kept");
        let removals = kept.removals_of("a");
        // Read from disk with the time it was fetched: an hour is an hour wherever it was spent.
        kept.put("a", "read", Picture { fetched: SystemTime::now() - KEPT_FOR * 2, ..pic([0].into(), [].into()) }, removals);
        assert!(kept.get("a", "read").is_none());
        // Small pictures by long addresses, and with large cookies.
        let way = |n: usize| -> Arc<[Hop]> { [(Url::parse(&format!("https://example.org/{n}")).unwrap(), Some("c".repeat(KEPT_BYTES / 8)), None)].into() };
        for n in 0..20 {
            kept.put("a", &"x".repeat(KEPT_BYTES / 8 + n), pic([0].into(), way(n)), removals);
            assert!(kept.size() <= KEPT_BYTES);
        }
        assert_eq!(kept.pictures.len(), 3);
        for n in 0..KEPT_PICTURES + 10 {
            kept.put("a", &n.to_string(), pic([0].into(), [].into()), removals);
        }
        assert_eq!(kept.pictures.len(), KEPT_PICTURES);
    }

    async fn through(port: u16, ticket: Option<&str>, request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let pass = ticket.map(|t| format!("Proxy-Authorization: Basic {}\r\n", base64::engine::general_purpose::STANDARD.encode(format!("film:{t}")))).unwrap_or_default();
        stream.write_all(format!("{request}\r\n{pass}Range: bytes=0-\r\n\r\n").as_bytes()).await.unwrap();
        let mut out = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut out)).await;
        String::from_utf8_lossy(&out).into_owned()
    }

    /// A plugin on, granted `origins`, and a ticket for a film of it.
    fn film_of(id: &str, origins: &[&str]) -> (Store, std::path::PathBuf, String) {
        let (store, dir) = super::super::tests::store(id);
        super::super::tests::running(&store, &dir, id, true, r#"[{"name":"net"}]"#);
        origins.iter().for_each(|o| drop(store.grant_origin(id, o, &[]).unwrap()));
        let proxy = film(&store, id).unwrap();
        let ticket = proxy.strip_prefix("http://film:").unwrap().split('@').next().unwrap().to_string();
        (store, dir, ticket)
    }

    #[tokio::test]
    async fn a_film_outlives_the_switch_and_not_the_address_taken_back_or_the_plugin() {
        let (kept, _) = server(|_| answer("200 OK", "", b"film")).await;
        let (taken, _) = server(|_| answer("200 OK", "", b"film")).await;
        let id = "org.example.outlives";
        let (store, dir, ticket) = film_of(id, &[&kept, &taken]);
        let port = port().unwrap();
        let ask = |origin: &str| { let (ticket, request) = (ticket.clone(), format!("GET {origin}/a.ts HTTP/1.1")); async move { through(port, Some(&ticket), &request).await[..12].to_string() } };
        assert_eq!((ask(&kept).await, ask(&taken).await), ("HTTP/1.1 200".into(), "HTTP/1.1 200".into()));
        store.set_enabled(id, false, "", &crate::plugins::Choice::default()).unwrap();
        assert_eq!((ask(&kept).await, ask(&taken).await), ("HTTP/1.1 200".into(), "HTTP/1.1 200".into()));
        store.revoke_origin(id, &taken).unwrap();
        assert_eq!((ask(&kept).await, ask(&taken).await), ("HTTP/1.1 200".into(), "HTTP/1.1 403".into()));
        store.remove(id).unwrap();
        assert_eq!(ask(&kept).await, "HTTP/1.1 407");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_film_s_requests_reach_its_plugin_s_servers_and_no_others() {
        let (own, _) = server(|head| answer("200 OK", "", head.as_bytes())).await;
        let (other, other_asked) = server(|_| answer("200 OK", "", b"home")).await;
        let port = port().unwrap();
        let (_, dir, ticket) = film_of("org.example.film", &[&own]);
        let host = |origin: &str| origin.trim_start_matches("http://").to_string();

        let got = through(port, Some(&ticket), &format!("GET {own}/a.mp4?x=1 HTTP/1.1\r\nHost: {}", host(&own))).await;
        assert!(got.starts_with("HTTP/1.1 200") && got.contains("GET /a.mp4?x=1\n") && got.contains("Range: bytes=0-"), "{got}");
        assert!(!got.to_lowercase().contains("proxy-") && !got.contains(&ticket), "what was said to the proxy stays here: {got}");

        for request in [
            format!("GET {other}/ HTTP/1.1"),
            format!("CONNECT {} HTTP/1.1", host(&other)),
            // Granted over plain HTTP: a tunnel there is another address.
            format!("CONNECT {} HTTP/1.1", host(&own)),
            "GET http://localhost/ HTTP/1.1".to_string(),
            "GET http://192.168.1.1/ HTTP/1.1".to_string(),
        ] {
            assert!(through(port, Some(&ticket), &request).await.starts_with("HTTP/1.1 403"), "{request}");
        }
        assert!(through(port, None, &format!("GET {own}/a.mp4 HTTP/1.1")).await.starts_with("HTTP/1.1 407"));
        assert!(through(port, Some("guessed"), &format!("GET {own}/a.mp4 HTTP/1.1")).await.starts_with("HTTP/1.1 407"));
        for request in ["GET file:///etc/hosts HTTP/1.1", "GET ftp://example.org/ HTTP/1.1", "GET nothing HTTP/1.1"] {
            assert!(through(port, Some(&ticket), request).await.starts_with("HTTP/1.1 400"), "{request}");
        }
        assert!(through(port, None, "GET /p/guessed/https%3A%2F%2Fexample.org%2Fa.png HTTP/1.1").await.starts_with("HTTP/1.1 404"));
        assert_eq!(other_asked.load(Ordering::SeqCst), 0);
        let notes = take_notes("org.example.film");
        assert!(!notes.is_empty() && notes.iter().all(|n| !n.contains("a.mp4")));
        assert!(take_notes("org.example.film").is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_film_plays_from_a_media_host_its_script_is_not_given() {
        let (undeclared, undeclared_asked) = server(|_| answer("200 OK", "", b"elsewhere")).await;
        let to = undeclared.clone();
        let (media, _) = server(move |head| match head.split([' ', '\n']).nth(1).unwrap() {
            "/moved.m3u8" => answer("302 Found", &format!("Location: {to}/list.m3u8\r\n"), b""),
            "/poster.png" => answer("200 OK", "", PNG),
            "/poster-away.png" => answer("302 Found", &format!("Location: {to}/poster.png\r\n"), b""),
            _ => answer("200 OK", "", b"film"),
        })
        .await;
        let id = "org.example.mediahost";
        let (store, dir) = super::super::tests::store("mediahost");
        let folder = dir.join("work");
        std::fs::create_dir_all(&folder).unwrap();
        // No `net` at all: the script has no fetch, and the player loads.
        let manifest = |hosts: &str| format!(r#"{{"id":"{id}","name":"Shelf","version":"1.0.0","api":1,"mediaHosts":[{hosts}],"permissions":[{{"name":"player.open"}}]}}"#);
        std::fs::write(folder.join("plugin.json"), manifest(&format!("\"{media}\""))).unwrap();
        std::fs::write(folder.join("main.js"), "1").unwrap();
        let info = store.dev_folder(&folder).unwrap();
        assert_eq!((info.media_hosts, info.fetch), (vec![media.clone()], Vec::<String>::new()), "the script is granted nothing");

        let ticket = film(&store, id).unwrap().strip_prefix("http://film:").unwrap().split('@').next().unwrap().to_string();
        let port = port().unwrap();
        let got = through(port, Some(&ticket), &format!("GET {media}/a.mp4 HTTP/1.1")).await;
        assert!(got.starts_with("HTTP/1.1 200") && got.ends_with("film"), "{got}");
        // The redirect is mpv's to follow, and it asks here again.
        let moved = through(port, Some(&ticket), &format!("GET {media}/moved.m3u8 HTTP/1.1")).await;
        assert!(moved.starts_with("HTTP/1.1 302"), "{moved}");
        assert!(through(port, Some(&ticket), &format!("GET {undeclared}/list.m3u8 HTTP/1.1")).await.starts_with("HTTP/1.1 403"));

        let grants = film_grants(&store, id);
        assert!(fetch_picture(&grants, id, &format!("{media}/poster.png"), NO_JAR).await.is_ok());
        assert!(fetch_picture(&grants, id, &format!("{media}/poster-away.png"), NO_JAR).await.map(|p| p.kind).unwrap_err().contains("may reach"));
        assert_eq!(undeclared_asked.load(Ordering::SeqCst), 0);

        // A later version names it: not for the film that plays, whose cookies were chosen before.
        std::fs::write(folder.join("plugin.json"), manifest(&format!("\"{media}\",\"{undeclared}\""))).unwrap();
        store.dev_folder(&folder).unwrap();
        let ask = format!("GET {undeclared}/list.m3u8 HTTP/1.1");
        assert!(through(port, Some(&ticket), &ask).await.starts_with("HTTP/1.1 403"));
        assert!(through(port, Some(&ticket), &format!("GET {media}/a.mp4 HTTP/1.1")).await.starts_with("HTTP/1.1 200"));
        let again = film(&store, id).unwrap().strip_prefix("http://film:").unwrap().split('@').next().unwrap().to_string();
        assert!(through(port, Some(&again), &ask).await.starts_with("HTTP/1.1 200"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// What proves who the viewer is goes to the film's own server and to the author's `hosts`, as ever, and to
    /// no other media host: the API's key is not the CDN's to read.
    #[tokio::test]
    async fn a_key_for_the_api_does_not_go_to_a_media_host() {
        let (cdn, _) = server(|head| answer("200 OK", "", head.as_bytes())).await;
        let to = cdn.clone();
        let (home, _) = server(move |head| match head.contains("/away") {
            true => answer("302 Found", &format!("Location: {to}/film\r\n"), b""),
            false => answer("200 OK", "", head.as_bytes()),
        })
        .await;
        let headers = vec![("authorization".to_string(), "Bearer k".to_string()), ("x-app".to_string(), "1".to_string())];
        let get = |grants: Grants, film: String, address: String, headers: Vec<(String, String)>, jar: Jar| async move {
            let part = fetch_part(&grants, "org.example.keys", Given { film: &film, headers: &headers }, &address, (0, 4096), 4096, jar).await.unwrap();
            String::from_utf8(part.bytes).unwrap().to_lowercase()
        };
        let film = format!("{home}/away");
        let media = || declared(&[], &[&home, &cdn]);
        let own = get(media(), film.clone(), format!("{home}/list"), headers.clone(), NO_JAR).await;
        assert!(own.contains("authorization: bearer k") && own.contains("x-app: 1"), "the film's own server: {own}");
        for address in [film.clone(), format!("{cdn}/film")] {
            let got = get(media(), film.clone(), address, headers.clone(), NO_JAR).await;
            assert!(!got.contains("bearer") && got.contains("x-app: 1"), "{got}");
        }
        let script = declared(&[&cdn], &[&home]);
        assert!(get(script, film.clone(), film.clone(), headers, NO_JAR).await.contains("authorization: bearer k"), "a host of `hosts` is asked as before");

        // The jar answers by host: the session of the one is not sent to the other, and one the plugin wrote itself goes nowhere else.
        static HOME: Mutex<String> = Mutex::new(String::new());
        *HOME.lock().unwrap() = home.clone();
        let jar: Jar = |_, address| address.starts_with(HOME.lock().unwrap().as_str()).then(|| "session=1".to_string());
        assert!(get(media(), film.clone(), format!("{home}/list"), vec![], jar).await.contains("cookie: session=1"));
        assert!(!get(media(), film.clone(), film.clone(), vec![], jar).await.contains("cookie"));
        assert!(!get(media(), film.clone(), film.clone(), vec![("Cookie".into(), "own=1".into())], jar).await.contains("cookie"));
    }

    #[tokio::test]
    async fn a_tunnel_is_one_to_the_server_named() {
        let (own, _) = server(|_| answer("200 OK", "", b"inside")).await;
        let port = port().unwrap();
        let (_, dir, ticket) = film_of("org.example.tunnel", &[&own.replace("http://", "https://")]);
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let pass = base64::engine::general_purpose::STANDARD.encode(format!("film:{ticket}"));
        stream.write_all(format!("CONNECT {} HTTP/1.1\r\nProxy-Authorization: Basic {pass}\r\n\r\n", own.trim_start_matches("http://")).as_bytes()).await.unwrap();
        let mut part = [0u8; 256];
        let n = stream.read(&mut part).await.unwrap();
        assert!(part[..n].starts_with(b"HTTP/1.1 200"));
        stream.write_all(b"GET /x HTTP/1.1\r\n\r\n").await.unwrap();
        let mut out = Vec::new();
        stream.read_to_end(&mut out).await.unwrap();
        assert!(out.ends_with(b"inside"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_picture_is_known_by_its_own_bytes() {
        assert_eq!(measure(PNG), Some(("image/png", 16, 24)));
        assert_eq!(measure(b"GIF89a\x10\0\x20\0"), Some(("image/gif", 16, 32)));
        assert_eq!(measure(b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0\x0f\0\0\x1f\0\0"), Some(("image/webp", 16, 32)));
        for broken in [&b""[..], b"\x89PNG", b"\xff\xd8\xff", b"RIFF\0\0\0\0WEBP", b"GIF8", b"<svg/>", b"\0\0\0\x1cftypavif\0\0"] {
            assert_eq!(measure(broken), None);
        }
        let mut jpeg = Vec::new();
        image::RgbImage::new(20, 30).write_to(&mut std::io::Cursor::new(&mut jpeg), image::ImageFormat::Jpeg).unwrap();
        assert_eq!(measure(&jpeg), Some(("image/jpeg", 20, 30)));
    }

    /// Each `ispe` of an AVIF is one image: two within the limits pass, and one over them is the size given.
    #[test]
    fn an_avif_is_judged_by_each_of_its_sizes() {
        let avif = |sizes: &[(u32, u32)]| {
            let mut b = b"\0\0\0\x1cftypavif\0\0\0\0".to_vec();
            for (w, h) in sizes {
                b.extend_from_slice(b"\0\0\0\x14ispe\0\0\0\0");
                b.extend_from_slice(&w.to_be_bytes());
                b.extend_from_slice(&h.to_be_bytes());
            }
            b
        };
        assert_eq!(measure(&avif(&[(6000, 5000), (5000, 6000)])), Some(("image/avif", 5000, 6000)));
        assert_eq!(measure(&avif(&[(9000, 10), (100, 100)])), Some(("image/avif", 9000, 10)));
        assert_eq!(measure(&avif(&[(100, 100), (5000, 7000)])), Some(("image/avif", 5000, 7000)));
    }

    #[test]
    fn an_address_comes_out_as_it_went_in() {
        assert_eq!(decoded("https%3A%2F%2Fexample.org%2Fa%20b.png%3Fk%3D%D0%B8").as_deref(), Some("https://example.org/a b.png?k=и"));
        assert_eq!(decoded("a%2"), None);
        assert_eq!(decoded("a%zz"), None);
        assert_eq!(decoded("%ff"), None);
    }
}
