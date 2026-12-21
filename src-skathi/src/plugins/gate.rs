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
use tokio::sync::{watch, Semaphore};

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
/// A picture whose request came to one its asker may not be given (the access changed meanwhile) is asked for again,
/// this many times in all at most.
const TRIES: usize = 3;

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
    /// Every address it was asked of, with a digest of the cookies that went there ([`kept_on_disk::cookies_digest`],
    /// under `vault`) and the certificates it was held to. A picture read from disk has the one its header names.
    way: Arc<[Hop]>,
    /// When its server gave it or last confirmed it. One read from disk keeps its own: it gets no fresh hour.
    fetched: SystemTime,
    /// What its server is asked again by: the `ETag`, when it is an entity-tag ([`entity_tag`]) short enough to be a
    /// version and not a message ([`kept_on_disk::ETAG_MAX`]), and the `Last-Modified`.
    etag: Option<String>,
    modified: Option<String>,
    /// The installation it was asked for: the plugin's removals in this process ([`Kept::removals_of`]) and the vault the
    /// state named (`Record::vault`, 0 for none), both read before anything was fetched.
    removals: u64,
    vault: u64,
}

type Hop = (Url, Option<String>, Option<Vec<String>>);

impl Picture {
    fn size(&self) -> usize {
        self.bytes.len() + self.way.iter().map(|(url, cookies, _)| url.as_str().len() + cookies.as_ref().map_or(0, String::len)).sum::<usize>()
    }

    /// Within its hour: used as it is.
    fn fresh(&self) -> bool {
        self.within(KEPT_FOR)
    }

    /// No older than `may_be`. A time ahead of the clock proves nothing.
    fn within(&self, may_be: Duration) -> bool {
        self.fetched.elapsed().is_ok_and(|age| age <= may_be)
    }
}

#[derive(Default)]
struct Kept {
    /// The oldest first.
    pictures: VecDeque<(String, String, Picture)>,
    /// How many times each plugin was removed: a picture asked for before a removal is neither kept nor given out after it.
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
    /// only within its hour. Compared here, in the same lock as the put: [`given`] waits for the state and the jar, and
    /// a removal may come in between.
    fn put(&mut self, id: &str, address: &str, picture: Picture) {
        if self.removals_of(id) != picture.removals || !picture.fresh() {
            return;
        }
        // The one kept before, which its request found no longer the plugin's to see, or one past its hour.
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
    /// Its server was not asked: the plugin is switched off, its state cannot be read, or the address itself is no
    /// longer one it may load. That says nothing of the picture, so the file kept for the address stays.
    Unasked(String),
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
            Failed::Silent(why) | Failed::Gone(why) | Failed::Refused(why) | Failed::Unasked(why) => why,
        }
    }
}

/// An entity-tag as HTTP writes one (RFC 9110, 8.8.3): `"…"` or `W/"…"`, with nothing inside but visible characters
/// other than `"`. Anything else is no validator: `If-None-Match: *` above all asks whether the address has any
/// picture, not whether it still has this one, and a server says yes to it after replacing the picture.
fn entity_tag(text: &str) -> bool {
    let tag = text.strip_prefix("W/").unwrap_or(text);
    let inside = tag.strip_prefix('"').and_then(|rest| rest.strip_suffix('"'));
    inside.is_some_and(|inside| inside.bytes().all(|b| b == 0x21 || (0x23..=0x7e).contains(&b) || b >= 0x80))
}

impl Asked {
    /// The picture at the address, every hop of the way asked of the record before it, and with `kept` the address
    /// asked whether it still gives that picture, by its validators: `None` is its `304`. The validators go to the
    /// address the picture came from and to no other, never along a redirect. A picture with none (none given, none
    /// that is an entity-tag, or none written down: [`kept_on_disk::names_the_address`]) is asked for whole, and a
    /// `304` to that is refused, as it is to a first request.
    async fn ask(&self, kept: Option<&Picture>) -> Result<Option<Picture>, Failed> {
        static AT_ONCE: Semaphore = Semaphore::const_new(PICTURES_AT_ONCE);
        let Asking { grants, id, address, jar, .. } = &self.asking;
        let _turn = AT_ONCE.acquire().await.map_err(|e| Failed::Silent(e.to_string()))?;
        let mut url = Url::parse(address).map_err(|e| Failed::Refused(format!("not an address: {e}")))?;
        let host = |url: &Url| url.host_str().unwrap_or_default().to_string();
        let mut way = Vec::new();
        for hop in 0..MAX_HOPS {
            let access = now(grants).await.map_err(Failed::Unasked)?;
            // The address itself refused is the plugin's doing, and its server was not asked; one it was led to is its
            // server's answer, a picture given only by a redirect.
            access.player_may_load(&url).map_err(if hop == 0 { Failed::Unasked } else { Failed::Refused })?;
            let mut request = client_for(&access, &url).await.map_err(Failed::Silent)?.get(url.clone()).header("accept", "image/*");
            let cookies = cookies_for(id, &url, *jar).await;
            if let Some(cookies) = &cookies {
                request = request.header("cookie", cookies);
            }
            let here: Hop = (url.clone(), kept_on_disk::cookies_digest(self.vault, cookies.as_deref()), access.pins_of(&url).map(<[String]>::to_vec));
            // The validators speak for the picture as it was fetched: asked with other cookies or another accepted
            // certificate than it came by, the answer has to be the picture itself, which is then kept by what was asked.
            let validators = kept
                .filter(|kept| hop == 0 && kept.way.first() == Some(&here))
                .map(|kept| (kept.etag.as_deref().filter(|etag| entity_tag(etag)), kept.modified.as_deref()))
                .filter(|(etag, modified)| etag.is_some() || modified.is_some());
            if let Some((etag, modified)) = validators {
                if let Some(etag) = etag {
                    request = request.header("if-none-match", etag);
                }
                if let Some(modified) = modified {
                    request = request.header("if-modified-since", modified);
                }
            }
            way.push(here);
            // Without the address: reqwest's own words carry it whole.
            let mut answer = request.send().await.map_err(|e| Failed::Silent(format!("{}: {}", host(&url), cause(&e))))?;
            // Before the redirects: 304 is one of their numbers.
            if answer.status() == reqwest::StatusCode::NOT_MODIFIED {
                return if validators.is_some() { Ok(None) } else { Err(Failed::Refused(format!("{} answered 304", host(&url)))) };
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
            let (etag, modified) = (validator("etag", kept_on_disk::ETAG_MAX).filter(|etag| entity_tag(etag)), validator("last-modified", kept_on_disk::MODIFIED_MAX));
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
            let (removals, vault) = (self.removals, self.vault);
            return Ok(Some(Picture { kind, bytes: bytes.into(), way: way.into(), fetched: SystemTime::now(), etag, modified, removals, vault }));
        }
        Err(Failed::Refused(format!("{} leads on and on", host(&url))))
    }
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

/// In the reason when a server that answers no range has more than the limit.
pub(crate) const NO_PARTS: &str = "does not give a part of a file";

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
            return Err(format!("{} {NO_PARTS} of {} MiB", host(&url), total.unwrap_or(0) >> 20));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = answer.chunk().await.map_err(|e| format!("{}: {}", host(&url), cause(&e)))? {
            if bytes.len() + chunk.len() > limit {
                if ranged {
                    bytes.extend_from_slice(&chunk[..limit - bytes.len()]);
                    break;
                }
                return Err(format!("{} {NO_PARTS} over {} MiB", host(&url), whole_limit >> 20));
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

/// One kept, or fetched and kept, and given out only by [`given`]. Memory first; then the request for the picture
/// under way, or a new one ([`request`]), which looks at the disk and then the server. Whoever waited for a request
/// checks its outcome again by their own way. One it fails (an address taken back, another account, another
/// installation meanwhile), and an answer the request itself found no longer the plugin's ([`Outcome::Overtaken`]),
/// is asked for again once that request is over, by a request of its own, [`TRIES`] times at most: joined again while
/// it publishes, the same request would only give the same picture. A failure is said at once: the server's refusal,
/// its silence, no picture, or a plugin that may not ask.
async fn picture(grants: &Grants, id: &str, address: &str, jar: Jar, disk: &Disk) -> Result<Picture, String> {
    let asking = Asking { grants: grants.clone(), id: id.to_string(), address: address.to_string(), jar, disk: disk.clone() };
    for _ in 0..TRIES {
        let found = kept().get(id, address);
        if let Some(found) = found {
            if given(&asking, &found, KEPT_FOR).await {
                return Ok(found);
            }
        }
        let (outcome, mut told) = request(&asking).await;
        match outcome {
            Outcome::Picture(found, may_be) if given(&asking, &found, may_be).await => return Ok(found),
            Outcome::Picture(..) | Outcome::Overtaken => {}
            Outcome::Failed(why) => return Err(why),
        }
        // Nothing more is told: this waits for the request's end.
        let _ = told.changed().await;
    }
    Err("the plugin's access changed while its picture was asked for".into())
}

/// The one check before a picture is given out, wherever it comes from: memory, the disk, its server, a `304`, or the
/// disk while its server says nothing. The installation it was asked for is the one the state names, and the plugin was
/// not removed here since; every address of its way is still the plugin's, with the same cookies (by their digest) and
/// the same accepted certificate; and it is no older than `may_be`. The removals and the age are judged last, after
/// the waits for the record, the state and the jar, during which the plugin may be removed and the thirty days run out.
async fn given(asking: &Asking, picture: &Picture, may_be: Duration) -> bool {
    let (grants, vault) = (asking.grants.clone(), asking.disk.vault.clone());
    let Ok((Ok(access), installed)) = crate::net_runtime::spawn_blocking(move || (grants(), vault())).await else { return false };
    if installed != picture.vault {
        return false;
    }
    for (url, cookies, pins) in picture.way.iter() {
        // A certificate accepted in place of another is a server the picture did not come from.
        if access.player_may_load(url).is_err() || access.pins_of(url).map(<[String]>::to_vec) != *pins {
            return false;
        }
        if kept_on_disk::cookies_digest(picture.vault, cookies_for(&asking.id, url, asking.jar).await.as_deref()) != *cookies {
            return false;
        }
    }
    kept().removals_of(&asking.id) == picture.removals && picture.within(may_be)
}

// ---- Pictures kept between runs ----

/// Where a plugin's pictures are kept between runs ([`kept_on_disk`]), and for which installation.
#[derive(Clone)]
struct Disk {
    place: &'static Place,
    /// The installation the state names for the plugin now (`Record::vault`), 0 for none: read when a picture is
    /// asked for, when one is given out, and just before one is kept.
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

/// Whom a picture is asked for, and how: the plugin and the address, its record and its jar as they are whenever they
/// are asked, and where its pictures are kept.
#[derive(Clone)]
struct Asking {
    grants: Grants,
    id: String,
    address: String,
    jar: Jar,
    disk: Disk,
}

/// A request for a picture, as things stood when it began.
#[derive(Clone)]
struct Asked {
    asking: Asking,
    /// The plugin's removals in this process ([`Kept::removals_of`]), the installation the state names (0 for none) and
    /// the purge count, each taken before anything was fetched: a removal or a clear of the history from then on is
    /// not undone by what comes of it.
    removals: u64,
    vault: u64,
    epoch: u64,
}

/// What a request for a picture came to, for everyone who asked for it while it lasted.
#[derive(Clone)]
enum Outcome {
    /// The picture, and how old it may be when it is given out: its hour, or the thirty days of one shown while its
    /// server says nothing.
    Picture(Picture, Duration),
    /// What its server answered was no longer the plugin's to show when it came: the viewer signed out or the cookies
    /// changed, an address was taken back, another certificate accepted, the plugin removed or installed again. Nothing
    /// of it is published, and whoever waited asks again, by a request of its own: the answer is no failure of the
    /// picture's, and the next request asks by the plugin's way as it is now.
    Overtaken,
    /// Why there is none: its server took it back or said nothing, what came is no picture, or the plugin may not ask.
    Failed(String),
}

/// What a request's answer does to the file kept for its address.
#[derive(Clone, Copy)]
enum OnDisk {
    /// Nothing: none was read, its server was not asked, or what came is no longer the plugin's and its server did not
    /// take it back.
    Nothing,
    /// Read and given out: used now, for the clean-up's order.
    Used,
    /// Its server gave a picture from the address itself: kept over whatever is there.
    Write,
    /// Its server confirmed it (a `304`): its header gets the new time ([`Place::confirm`]).
    Confirm,
    /// Its server took it back, answers with something that is no picture, or gives one only by a redirect.
    Delete,
}

/// The requests for pictures under way: one for a plugin's address at a time, a picture asked of its server again
/// included, from the disk and the server to the publication of what came of it ([`Asked::publish`]). Whoever asks for
/// the picture meanwhile waits for that one's outcome and does not ask the server: two answers about one picture,
/// coming back in either order, would each decide what is kept, and the later would undo the other. An address of a
/// plugin's is one installation's at a time, so the file a vault and an address name has one request at a time too.
type UnderWay = HashMap<(String, String), watch::Receiver<Option<Outcome>>>;

fn under_way() -> MutexGuard<'static, UnderWay> {
    static UNDER_WAY: OnceLock<Mutex<UnderWay>> = OnceLock::new();
    UNDER_WAY.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// A request's entry in [`under_way`], with the sender of its outcome. It goes with the request's task however that
/// ends, a panic included: the entry first, then the sender, so whoever waits for the request's end finds it no longer
/// under way, and the list keeps no request that ended without an answer. Only its own entry is taken off, never one
/// of a request begun after it.
struct Entry {
    key: (String, String),
    own: watch::Receiver<Option<Outcome>>,
    tell: watch::Sender<Option<Outcome>>,
}

impl Drop for Entry {
    fn drop(&mut self) {
        let mut all = under_way();
        if all.get(&self.key).is_some_and(|entry| entry.same_channel(&self.own)) {
            all.remove(&self.key);
        }
    }
}

/// The outcome of the request for the picture under way, or of a new one, and where it is told, whose sender goes with
/// the request's end. A request runs on a task of its own to its end, whoever stops waiting for it; its outcome is told
/// as soon as it is known, and the next request for the picture begins only once what came of it is published, on
/// disk as well.
async fn request(asking: &Asking) -> (Outcome, watch::Receiver<Option<Outcome>>) {
    let key = (asking.id.clone(), asking.address.clone());
    let (mut outcome, begun) = {
        let mut all = under_way();
        match all.get(&key) {
            Some(told) => (told.clone(), None),
            None => {
                let (tell, told) = watch::channel(None);
                all.insert(key.clone(), told.clone());
                (told.clone(), Some(Entry { key, own: told, tell }))
            }
        }
    };
    // Spawned once the list is let go of: an entry that ends takes it again, and a task that cannot start ends at once.
    if let Some(entry) = begun {
        let asking = asking.clone();
        drop(crate::net_runtime::spawn(async move {
            let asked = Asked::begin(asking).await;
            let (outcome, on_disk) = asked.answer().await;
            asked.publish(outcome, on_disk, &entry.tell).await;
            // Here at the latest, and by unwinding if anything above panics.
            drop(entry);
        }));
    }
    let told = outcome.wait_for(Option::is_some).await.map(|told| told.clone());
    (told.ok().flatten().unwrap_or_else(|| Outcome::Failed("the request for the picture ended without an answer".into())), outcome)
}

impl Asked {
    async fn begin(asking: Asking) -> Asked {
        let removals = kept().removals_of(&asking.id);
        let epoch = asking.disk.place.epoch();
        let of = asking.disk.vault.clone();
        let vault = crate::net_runtime::spawn_blocking(move || of()).await.unwrap_or(0);
        Asked { asking, removals, vault, epoch }
    }

    /// What the disk and the server say of the picture, judged by [`given`] before anything of it is published (an
    /// answer it fails is [`Outcome::Overtaken`]), and what that does to the file kept for the address.
    ///
    /// A picture on disk that is still the plugin's by its installation and its way is used as it is within its hour.
    /// Past it, its server is asked again by its validators. While the kept picture could still be shown in its place
    /// (within [`STALE_FOR`]), the server is waited for [`ASK_AGAIN_TIME`] at most and then let go of, with its permit:
    /// a confirmation that would come later is lost, and the next request asks again. While the server says nothing,
    /// the kept picture is shown, judged once the wait is over. Without one, the server is asked as for any picture.
    async fn answer(&self) -> (Outcome, OnDisk) {
        let kept = match self.read_kept().await {
            // Its installation and its way, whatever its age.
            Some(kept) if given(&self.asking, &kept, Duration::MAX).await => Some(kept),
            _ => None,
        };
        if let Some(kept) = kept.as_ref().filter(|kept| kept.fresh()) {
            return (Outcome::Picture(kept.clone(), KEPT_FOR), OnDisk::Used);
        }
        let answer = match &kept {
            Some(kept) if kept.within(STALE_FOR) => {
                let silent = || Failed::Silent(format!("{} has not answered yet", host_of(&kept.way[0].0)));
                tokio::time::timeout(ASK_AGAIN_TIME, self.ask(Some(kept))).await.unwrap_or_else(|_| Err(silent()))
            }
            kept => self.ask(kept.as_ref()).await,
        };
        let (picture, on_disk) = match (answer, kept) {
            // From the address itself it is kept over whatever is there. By a redirect it is kept in memory alone, where
            // each address of its way is checked again, and the file asked about goes: the address no longer gives it.
            (Ok(Some(new)), kept) => {
                let on_disk = if new.way.len() == 1 { OnDisk::Write } else if kept.is_some() { OnDisk::Delete } else { OnDisk::Nothing };
                (new, on_disk)
            }
            (Ok(None), Some(kept)) => (Picture { fetched: SystemTime::now(), ..kept }, OnDisk::Confirm),
            (Ok(None), None) => return (Outcome::Failed("a picture was confirmed that nobody asked about".into()), OnDisk::Nothing),
            // No answer: the kept picture stands in while it passes the check. When it does not, that is a failure
            // and not an answer overtaken: the server said nothing to this request, and would have as little to say
            // to the next.
            (Err(Failed::Silent(why)), Some(kept)) => {
                return if given(&self.asking, &kept, STALE_FOR).await { (Outcome::Picture(kept, STALE_FOR), OnDisk::Used) } else { (Outcome::Failed(why), OnDisk::Nothing) };
            }
            // The server was not asked, so it did not take the picture back.
            (Err(Failed::Unasked(why)), _) => return (Outcome::Failed(why), OnDisk::Nothing),
            (Err(failed), Some(_)) => return (Outcome::Failed(failed.why()), OnDisk::Delete),
            (Err(failed), None) => return (Outcome::Failed(failed.why()), OnDisk::Nothing),
        };
        // An answer speaks for the way it was asked by, and may come after the viewer signed out, took an address back,
        // accepted another certificate or removed the plugin: then it is neither published nor shown, and the file is
        // not deleted either, since its server did not take it back. Nor is it a failure: the picture is asked for
        // again, by the plugin's way as it is by then.
        if given(&self.asking, &picture, KEPT_FOR).await {
            (Outcome::Picture(picture, KEPT_FOR), on_disk)
        } else {
            (Outcome::Overtaken, OnDisk::Nothing)
        }
    }

    /// The picture kept on disk for the address, read whole ([`Place::read`]), with the way its header names: the
    /// address, the digest of its cookies, its certificates. Judged by the caller.
    async fn read_kept(&self) -> Option<Picture> {
        if self.vault == 0 {
            return None;
        }
        let (place, vault, address) = (self.asking.disk.place, self.vault, self.asking.address.clone());
        let stored = crate::net_runtime::spawn_blocking(move || place.read(vault, &address, drawable)).await.ok().flatten()?;
        let url = Url::parse(&self.asking.address).ok()?;
        let Header { etag, modified, pins, cookies, .. } = stored.header;
        Some(Picture { kind: stored.kind, bytes: stored.bytes.into(), way: [(url, cookies, pins)].into(), fetched: stored.fetched, etag, modified, removals: self.removals, vault })
    }

    /// The one place what a request came to is published: the picture in memory (within its hour, and while the plugin
    /// is the installation it was asked for: [`Kept::put`]), then the outcome told to whoever waits for it, then the
    /// file kept for the address as its server's answer says. The last is waited for to its end, the request with it,
    /// so the next request for the picture reads what this one left; the waiters are not.
    async fn publish(&self, outcome: Outcome, on_disk: OnDisk, tell: &watch::Sender<Option<Outcome>>) {
        let picture = match &outcome {
            Outcome::Picture(picture, _) => Some(picture.clone()),
            Outcome::Overtaken | Outcome::Failed(_) => None,
        };
        if let Some(picture) = &picture {
            kept().put(&self.asking.id, &self.asking.address, picture.clone());
        }
        tell.send_replace(Some(outcome));
        if self.vault == 0 || matches!(on_disk, OnDisk::Nothing) {
            return;
        }
        let asked = self.clone();
        let _ = crate::net_runtime::spawn_blocking(move || asked.to_disk(picture.as_ref(), on_disk)).await;
    }

    fn to_disk(&self, picture: Option<&Picture>, on_disk: OnDisk) {
        let Asked { asking: Asking { address, disk: Disk { place, vault: now }, .. }, vault, epoch, .. } = self;
        // The installation in the state, not this process's count of removals: another player may have removed it.
        let still = || now() == *vault;
        let header = |picture: &Picture| Header {
            kind: picture.kind.to_string(),
            fetched: kept_on_disk::seconds(picture.fetched),
            etag: picture.etag.clone(),
            modified: picture.modified.clone(),
            pins: picture.way[0].2.clone(),
            cookies: picture.way[0].1.clone(),
            length: picture.bytes.len() as u64,
        };
        match (on_disk, picture) {
            (OnDisk::Used, _) => place.used(*vault, address),
            (OnDisk::Delete, _) => place.delete(*vault, address),
            (OnDisk::Write, Some(picture)) => {
                place.write(*vault, address, *epoch, &header(picture), &picture.bytes, &still);
            }
            (OnDisk::Confirm, Some(picture)) => {
                place.confirm(*vault, address, *epoch, &header(picture), &picture.bytes, &still);
            }
            _ => {}
        }
    }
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
        Picture { kind: "image/png", bytes, way, fetched: SystemTime::now(), etag: None, modified: None, removals: 0, vault: 0 }
    }

    /// The history on, nothing purged.
    const OPEN: Rules = Rules { keeps: |_| true, epoch: || 0, commit: |_, _, commit| commit() };

    /// Pictures kept in memory alone, as for an installation from before vaults.
    fn memory() -> Disk {
        Disk { place: kept_on_disk::player(), vault: Arc::new(|| 0) }
    }

    /// A request begun now, for a plugin whose pictures are kept in memory alone.
    async fn asked(grants: &Grants, id: &str, address: &str, jar: Jar) -> Asked {
        Asked::begin(Asking { grants: grants.clone(), id: id.into(), address: address.into(), jar, disk: memory() }).await
    }

    /// The picture at `address` from its server, every hop of the way asked of `grants` before it.
    async fn fetch_picture(grants: &Grants, id: &str, address: &str, jar: Jar) -> Result<Picture, String> {
        match asked(grants, id, address, jar).await.ask(None).await {
            Ok(Some(picture)) => Ok(picture),
            Ok(None) => Err("a picture was confirmed that nobody asked about".into()),
            Err(failed) => Err(failed.why()),
        }
    }

    /// A picture past its hour, kept on disk with the validator `"v1"`.
    fn kept_past_its_hour(shelf: &Shelf, address: &str, bytes: &[u8], cookies: Option<&str>) {
        let fetched = kept_on_disk::seconds(SystemTime::now() - KEPT_FOR * 2);
        let cookies = kept_on_disk::cookies_digest(7, cookies);
        let header = Header { kind: "image/png".into(), fetched, etag: Some("\"v1\"".into()), modified: None, pins: None, cookies, length: bytes.len() as u64 };
        assert!(shelf.place.write(7, address, 0, &header, bytes, &|| true));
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

    /// What the next run finds: nothing of the plugin's in memory, its removals as they were, and on disk what its
    /// requests left. A run ends once they have published ([`settled`]): memory emptied while one still writes its
    /// file, the next picture asked for would join that request and be given its outcome, not what the disk holds.
    async fn new_run(id: &str) {
        assert!(until(|| !under_way().keys().any(|(of, _)| of == id)).await, "a request of {id} is still under way");
        kept().pictures.retain(|(of, ..)| of != id);
    }

    /// The request for a picture over, what came of it published on disk as well.
    async fn settled(id: &str, address: &str) {
        let key = (id.to_string(), address.to_string());
        assert!(until(|| !under_way().contains_key(&key)).await);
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
        new_run(id).await;
        assert_eq!(picture(&grants, id, &address, jar, &shelf.disk).await.unwrap().bytes[..], *PNG);
        assert_eq!(asked.load(Ordering::SeqCst), 1, "read from disk");
        new_run(id).await;
        ACCOUNT.store(2, Ordering::SeqCst);
        picture(&grants, id, &address, jar, &shelf.disk).await.unwrap();
        assert_eq!(asked.load(Ordering::SeqCst), 2, "another account's is not this one's");
        // Removed and installed again: the installation has another vault.
        new_run(id).await;
        shelf.vault.store(8, Ordering::SeqCst);
        picture(&grants, id, &address, jar, &shelf.disk).await.unwrap();
        assert_eq!(asked.load(Ordering::SeqCst), 3, "an earlier installation's are not the later one's");
        new_run(id).await;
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
        new_run(id).await;
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        ANSWER.store(304, Ordering::SeqCst);
        assert_eq!(get().await, Ok(1), "by its ETag");
        assert!(until(|| header().is_some_and(|h| h.fetched > hour_ago())).await, "a 304 renews it");
        // Changed: the new one replaces it.
        new_run(id).await;
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        ANSWER.store(201, Ordering::SeqCst);
        assert_eq!(get().await, Ok(2));
        assert!(until(|| header().is_some_and(|h| h.etag.as_deref() == Some("\"v2\"") && h.fetched > hour_ago())).await);
        // The server cannot answer: the one kept, for thirty days after it was last confirmed.
        new_run(id).await;
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        ANSWER.store(503, Ordering::SeqCst);
        assert_eq!(get().await, Ok(2));
        new_run(id).await;
        shelf.place.backdate(7, &address, STALE_FOR);
        assert!(get().await.unwrap_err().contains("503"));
        // Taken back: not shown, and gone.
        new_run(id).await;
        ANSWER.store(403, Ordering::SeqCst);
        assert!(get().await.unwrap_err().contains("403"));
        assert!(until(|| header().is_none()).await);
        assert_eq!(asked.load(Ordering::SeqCst), 6);
    }

    /// A server that takes every connection and says nothing on it: how many it was asked, and how many of them were
    /// let go of by the player.
    async fn silent_server() -> (String, Arc<AtomicUsize>, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let own = format!("http://{}", listener.local_addr().unwrap());
        let (asked, let_go) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (count, gone) = (asked.clone(), let_go.clone());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                count.fetch_add(1, Ordering::SeqCst);
                let gone = gone.clone();
                tokio::spawn(async move {
                    let mut sink = [0u8; 1024];
                    while matches!(stream.read(&mut sink).await, Ok(n) if n > 0) {}
                    gone.fetch_add(1, Ordering::SeqCst);
                });
            }
        });
        (own, asked, let_go)
    }

    #[tokio::test]
    async fn a_server_that_says_nothing_holds_a_kept_picture_back_two_seconds_at_most_and_is_let_go_of_then() {
        let (own, asked, let_go) = silent_server().await;
        let shelf = shelf("silent", OPEN);
        let (id, grants, address) = ("org.example.silent", granted(&[&own]), format!("{own}/poster.png"));
        kept_past_its_hour(&shelf, &address, PNG, None);
        let started = Instant::now();
        assert_eq!(picture(&grants, id, &address, NO_JAR, &shelf.disk).await.unwrap().bytes[..], *PNG);
        assert!(started.elapsed() < ASK_AGAIN_TIME + Duration::from_secs(1));
        // Its request ends with the wait, its permit and its connection with it: a page that has the old picture does
        // not leave a request behind it for the rest of the thirty seconds.
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        assert!(until(|| let_go.load(Ordering::SeqCst) == 1).await, "the request goes on after the wait");
        new_run(id).await;
        // Within its thirty days when it was read, past them by the end of the wait.
        let fetched = kept_on_disk::seconds(SystemTime::now() - STALE_FOR + ASK_AGAIN_TIME / 4 * 3);
        let header = Header { fetched, ..shelf.place.header_of(7, &address).unwrap() };
        assert!(shelf.place.write(7, &address, 0, &header, PNG, &|| true));
        assert!(picture(&grants, id, &address, NO_JAR, &shelf.disk).await.is_err(), "past its thirty days");
        assert!(until(|| let_go.load(Ordering::SeqCst) == 2).await);
        assert!(shelf.place.header_of(7, &address).is_some(), "not deleted: its server did not take it back");
    }

    #[tokio::test]
    async fn a_sign_out_while_the_server_is_waited_for_keeps_the_kept_picture_back() {
        static ACCOUNT: AtomicUsize = AtomicUsize::new(1);
        let jar: Jar = |_, _| Some(ACCOUNT.load(Ordering::SeqCst)).filter(|a| *a > 0).map(|a| format!("session={a}"));
        let (own, ..) = silent_server().await;
        let shelf = shelf("signed-out", OPEN);
        let (id, grants, address) = ("org.example.signed", granted(&[&own]), format!("{own}/poster.png"));
        kept_past_its_hour(&shelf, &address, PNG, Some("session=1"));
        let signed_out = async {
            tokio::time::sleep(ASK_AGAIN_TIME / 4).await;
            ACCOUNT.store(0, Ordering::SeqCst);
        };
        let (shown, ()) = tokio::join!(picture(&grants, id, &address, jar, &shelf.disk), signed_out);
        assert!(shown.is_err(), "the account's picture, to nobody's");
        new_run(id).await;
        ACCOUNT.store(1, Ordering::SeqCst);
        let removed = async {
            tokio::time::sleep(ASK_AGAIN_TIME / 4).await;
            shelf.vault.store(0, Ordering::SeqCst);
        };
        let (shown, ()) = tokio::join!(picture(&grants, id, &address, jar, &shelf.disk), removed);
        assert!(shown.is_err(), "a removed plugin's");
    }

    #[tokio::test]
    async fn the_age_is_judged_once_the_way_is_checked() {
        let (own, _) = server(|_| answer("503 Service Unavailable", "", b"")).await;
        let id = "org.example.judged";
        let address = format!("{own}/poster.png");
        // Within its thirty days by a second when it is checked, past them once the installation has been read.
        let installation = || {
            std::thread::sleep(Duration::from_millis(1500));
            7
        };
        let disk = Disk { place: kept_on_disk::player(), vault: Arc::new(installation) };
        let asking = Asking { grants: granted(&[&own]), id: id.into(), address: address.clone(), jar: NO_JAR, disk };
        let way: Arc<[Hop]> = [(Url::parse(&address).unwrap(), None, None)].into();
        let kept = Picture { fetched: SystemTime::now() - STALE_FOR + Duration::from_secs(1), vault: 7, removals: kept().removals_of(id), ..pic(PNG.into(), way) };
        assert!(!given(&asking, &kept, STALE_FOR).await, "past its thirty days by then");
        assert!(given(&asking, &kept, STALE_FOR + Duration::from_secs(60)).await, "and its way is the plugin's");
    }

    #[tokio::test]
    async fn an_answer_that_comes_after_a_sign_out_or_a_removal_is_neither_kept_nor_shown() {
        static ACCOUNT: AtomicUsize = AtomicUsize::new(1);
        // What happens while the server answers: 1 the viewer signs out, 2 the plugin is removed by another player,
        // 3 by this one.
        static MEANWHILE: AtomicUsize = AtomicUsize::new(0);
        // Whether the server gives a new picture rather than confirm the one kept.
        static NEW: AtomicUsize = AtomicUsize::new(0);
        const ID: &str = "org.example.late";
        let jar: Jar = |_, _| Some(ACCOUNT.load(Ordering::SeqCst)).filter(|a| *a > 0).map(|a| format!("session={a}"));
        let shelf = shelf("confirmed-late", OPEN);
        let installation = shelf.vault.clone();
        let (own, _) = server(move |head| {
            match MEANWHILE.load(Ordering::SeqCst) {
                1 => ACCOUNT.store(0, Ordering::SeqCst),
                2 => installation.store(0, Ordering::SeqCst),
                3 => kept().drop_of(ID),
                _ => {}
            }
            let asked = head.to_ascii_lowercase();
            if !(asked.contains("if-none-match: \"v1\"") && asked.contains("session=1")) {
                return answer("403 Forbidden", "", b"");
            }
            if NEW.load(Ordering::SeqCst) == 1 { answer("200 OK", "ETag: \"v2\"\r\n", &sized(2)) } else { answer("304 Not Modified", "", b"") }
        })
        .await;
        let (grants, address) = (granted(&[&own]), format!("{own}/poster.png"));
        for (meanwhile, new, what) in [(1, 0, "signed out, 304"), (2, 0, "removed, 304"), (3, 0, "removed here, 304"), (1, 1, "signed out, 200"), (2, 1, "removed, 200"), (3, 1, "removed here, 200")] {
            new_run(ID).await;
            ACCOUNT.store(1, Ordering::SeqCst);
            shelf.vault.store(7, Ordering::SeqCst);
            kept_past_its_hour(&shelf, &address, PNG, Some("session=1"));
            let fetched = shelf.place.header_of(7, &address).unwrap().fetched;
            MEANWHILE.store(meanwhile, Ordering::SeqCst);
            NEW.store(new, Ordering::SeqCst);
            assert!(picture(&grants, ID, &address, jar, &shelf.disk).await.is_err(), "{what}: not shown");
            MEANWHILE.store(0, Ordering::SeqCst);
            assert!(kept().get(ID, &address).is_none(), "{what}: not kept in memory");
            let header = shelf.place.header_of(7, &address).map(|h| (h.fetched, h.etag));
            assert_eq!(header, Some((fetched, Some("\"v1\"".into()))), "{what}: neither renewed, replaced nor deleted");
        }
    }

    #[tokio::test]
    async fn one_who_waited_for_another_installation_s_request_asks_by_a_request_of_its_own() {
        // Every file kept slowly: the request goes on publishing a while after its outcome was told.
        let rules = Rules {
            commit: |_, _, commit| {
                std::thread::sleep(Duration::from_millis(200));
                commit()
            },
            ..OPEN
        };
        let shelf = shelf("reinstalled", rules);
        let (own, asked) = server(|_| answer("200 OK", "", PNG)).await;
        let (id, grants, address) = ("org.example.reinstalled", granted(&[&own]), format!("{own}/poster.png"));
        picture(&grants, id, &address, NO_JAR, &shelf.disk).await.unwrap();
        // Removed and installed again by another player while that request is still keeping its picture.
        shelf.vault.store(8, Ordering::SeqCst);
        let found = picture(&grants, id, &address, NO_JAR, &shelf.disk).await;
        assert_eq!(found.map(|p| p.vault), Ok(8), "the later installation's own");
        assert_eq!(asked.load(Ordering::SeqCst), 2);
        settled(id, &address).await;
        assert!(shelf.place.read(8, &address, drawable).is_some() && shelf.place.read(7, &address, drawable).is_none());
    }

    #[tokio::test]
    async fn an_answer_that_comes_after_the_cookies_changed_is_asked_for_again_with_the_new_ones() {
        static ACCOUNT: AtomicUsize = AtomicUsize::new(1);
        let jar: Jar = |_, _| Some(format!("session={}", ACCOUNT.load(Ordering::SeqCst)));
        // The first answer comes once the viewer has signed in as another account.
        let (own, asked) = server(|head| {
            if head.contains("session=1") {
                ACCOUNT.store(2, Ordering::SeqCst);
                answer("200 OK", "", &sized(1))
            } else {
                answer("200 OK", "", &sized(2))
            }
        })
        .await;
        let shelf = shelf("cookies-changed", OPEN);
        let (id, grants, address) = ("org.example.cookies-changed", granted(&[&own]), format!("{own}/poster.png"));
        let shown = picture(&grants, id, &address, jar, &shelf.disk).await.map(|p| p.bytes[19]);
        assert_eq!(shown, Ok(2), "the new account's picture, not a placeholder");
        assert_eq!(asked.load(Ordering::SeqCst), 2, "asked again with the new cookies");
        settled(id, &address).await;
        assert_eq!(kept().get(id, &address).map(|p| p.bytes[19]), Some(2));
        let header = shelf.place.header_of(7, &address).map(|h| h.cookies);
        assert_eq!(header, Some(kept_on_disk::cookies_digest(7, Some("session=2"))), "the first answer was thrown away");
    }

    #[tokio::test]
    async fn one_who_joined_a_request_a_reinstallation_overtook_is_given_the_picture_by_a_request_of_its_own() {
        // The first answer comes after a while, the next at once.
        let (own, asked, most) = one_answer_then_another(answer("200 OK", "", PNG), answer("200 OK", "", PNG)).await;
        let shelf = shelf("overtaken", OPEN);
        let (id, grants, address) = ("org.example.overtaken", granted(&[&own]), format!("{own}/poster.png"));
        let get = || async { picture(&grants, id, &address, NO_JAR, &shelf.disk).await.map(|p| p.vault) };
        let joined = async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            assert!(under_way().contains_key(&(id.to_string(), address.clone())), "the first request is still waiting for its answer");
            get().await
        };
        // Removed and installed again by another player while the first answer is on its way.
        let reinstalled = async {
            tokio::time::sleep(Duration::from_millis(150)).await;
            shelf.vault.store(8, Ordering::SeqCst);
        };
        let (first, joined, ()) = tokio::join!(get(), joined, reinstalled);
        assert_eq!((first, joined), (Ok(8), Ok(8)), "the later installation's picture, not the earlier one's error");
        assert_eq!((asked.load(Ordering::SeqCst), most.load(Ordering::SeqCst)), (2, 1), "one request after the other");
        settled(id, &address).await;
        assert!(shelf.place.read(8, &address, drawable).is_some() && shelf.place.read(7, &address, drawable).is_none());
    }

    /// A server whose first answer comes after a while and whose later answers come at once: how many requests it
    /// had, and the most it had at once.
    async fn one_answer_then_another(first: Vec<u8>, then: Vec<u8>) -> (String, Arc<AtomicUsize>, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let own = format!("http://{}", listener.local_addr().unwrap());
        let (asked, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (count, at_once, now) = (asked.clone(), most.clone(), Arc::new(AtomicUsize::new(0)));
        let answers: Arc<[Vec<u8>; 2]> = Arc::new([first, then]);
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let (n, answers, at_once, now) = (count.fetch_add(1, Ordering::SeqCst), answers.clone(), at_once.clone(), now.clone());
                tokio::spawn(async move {
                    let Some(_) = read_head(&mut stream).await else { return };
                    at_once.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    if n == 0 {
                        tokio::time::sleep(Duration::from_millis(300)).await;
                    }
                    let _ = stream.write_all(&answers[n.min(1)]).await;
                    let _ = stream.shutdown().await;
                    now.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });
        (own, asked, most)
    }

    #[tokio::test]
    async fn a_picture_is_asked_of_its_server_by_one_request_at_a_time_whatever_order_the_answers_come_in() {
        let not_modified = || answer("304 Not Modified", "", b"");
        let gone = || answer("403 Forbidden", "", b"");
        let changed = || answer("200 OK", "ETag: \"v2\"\r\n", &sized(2));
        let orders = [("304 then 403", not_modified(), gone()), ("403 then 304", gone(), not_modified()), ("304 then 200", not_modified(), changed()), ("200 then 304", changed(), not_modified())];
        for (n, (order, first, then)) in orders.into_iter().enumerate() {
            let (own, asked, most) = one_answer_then_another(first, then).await;
            let shelf = shelf(&format!("orders-{n}"), OPEN);
            let (id, grants, address) = (format!("org.example.orders{n}"), granted(&[&own]), format!("{own}/poster.png"));
            let get = || async {
                let got = picture(&grants, &id, &address, NO_JAR, &shelf.disk).await.map(|p| p.bytes[19]);
                settled(&id, &address).await;
                got
            };
            let in_memory = || kept().get(&id, &address).map(|p| p.bytes[19]);
            let on_disk = || shelf.place.read(7, &address, drawable).map(|s| s.bytes[19]);
            kept_past_its_hour(&shelf, &address, &sized(1), None);
            // Two cards of one picture at once, past its hour: the second waits for the first's request.
            let (one, two) = tokio::join!(get(), get());
            assert_eq!((asked.load(Ordering::SeqCst), most.load(Ordering::SeqCst)), (1, 1), "{order}: asked once");
            assert_eq!(one, two, "{order}: both given what the one request came to");
            // The second answer is to a request that asks about what the first left, as it left it.
            match order {
                "304 then 403" => {
                    assert_eq!((one, in_memory(), on_disk()), (Ok(1), Some(1), Some(1)));
                    assert!(shelf.place.header_of(7, &address).unwrap().fetched > kept_on_disk::seconds(SystemTime::now() - KEPT_FOR), "{order}: renewed");
                    new_run(&id).await;
                    shelf.place.backdate(7, &address, KEPT_FOR * 2);
                    assert!(get().await.unwrap_err().contains("403"));
                    assert_eq!((in_memory(), on_disk()), (None, None), "{order}: gone");
                }
                "403 then 304" => {
                    assert!(one.unwrap_err().contains("403"));
                    assert_eq!((in_memory(), on_disk()), (None, None), "{order}: gone");
                    // Nothing is kept to ask about, so nothing to confirm: a 304 to a request for the whole picture is
                    // no picture, and the one taken back does not come back.
                    assert!(get().await.unwrap_err().contains("304"));
                    assert_eq!((in_memory(), on_disk()), (None, None), "{order}: not brought back");
                }
                "304 then 200" => {
                    assert_eq!((one, in_memory(), on_disk()), (Ok(1), Some(1), Some(1)));
                    new_run(&id).await;
                    shelf.place.backdate(7, &address, KEPT_FOR * 2);
                    assert_eq!(get().await, Ok(2));
                    assert_eq!((in_memory(), on_disk()), (Some(2), Some(2)), "{order}: replaced");
                }
                _ => {
                    assert_eq!((one, in_memory(), on_disk()), (Ok(2), Some(2), Some(2)));
                    assert_eq!(get().await, Ok(2), "{order}: from memory");
                    new_run(&id).await;
                    shelf.place.backdate(7, &address, KEPT_FOR * 2);
                    // The confirmation is of the newer picture, by its own validator.
                    assert_eq!(get().await, Ok(2));
                    assert_eq!((in_memory(), on_disk()), (Some(2), Some(2)), "{order}: the newer one, confirmed");
                    assert_eq!(shelf.place.header_of(7, &address).unwrap().etag.as_deref(), Some("\"v2\""));
                }
            }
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
        new_run(id).await;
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
        let header = Header { kind: "image/png".into(), fetched: u64::MAX, etag: None, modified: None, pins: None, cookies: None, length: PNG.len() as u64 };
        assert!(shelf.place.write(7, &address, 0, &header, PNG, &|| true));
        assert_eq!(picture(&grants, id, &address, NO_JAR, &shelf.disk).await.unwrap().bytes[..], *PNG);
        assert_eq!(asked.load(Ordering::SeqCst), 1, "fetched again");
        assert!(until(|| shelf.place.header_of(7, &address).is_some_and(|h| h.fetched != u64::MAX)).await, "and kept again");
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
        let kept = Picture { etag: Some("\"v1\"".into()), ..pic(sized(1).into(), [(url, kept_on_disk::cookies_digest(0, Some("session=1")), None)].into()) };
        let request = asked(&grants, id, &address, jar).await;
        assert!(matches!(request.ask(Some(&kept)).await, Ok(None)), "the same account: a 304");
        ACCOUNT.store(2, Ordering::SeqCst);
        let Ok(Some(fresh)) = request.ask(Some(&kept)).await else { panic!("another account is given the picture itself") };
        assert_eq!(fresh.bytes[19], 2);
        assert_eq!(fresh.way[0].1, kept_on_disk::cookies_digest(0, Some("session=2")), "kept by what was asked");
    }

    #[tokio::test]
    async fn a_picture_kept_without_validators_is_asked_for_whole() {
        let (own, _) = server(|_| answer("304 Not Modified", "", b"")).await;
        let (id, grants, address) = ("org.example.unvalidated", granted(&[&own]), format!("{own}/poster.png"));
        let kept = pic(PNG.into(), [(Url::parse(&address).unwrap(), None, None)].into());
        let request = asked(&grants, id, &address, NO_JAR).await;
        assert!(matches!(request.ask(Some(&kept)).await, Err(Failed::Refused(_))), "a 304 to a request with nothing to compare is no confirmation");
        // Nor is one whose only validator is no entity-tag.
        let star = Picture { etag: Some("*".into()), ..kept };
        assert!(matches!(request.ask(Some(&star)).await, Err(Failed::Refused(_))), "If-None-Match: * asks about any picture");
    }

    #[test]
    fn an_entity_tag_is_a_quoted_one() {
        for tag in ["\"v1\"", "W/\"5f3c-1a2b\"", "\"\"", "\"a!#~\""] {
            assert!(entity_tag(tag), "{tag}");
        }
        for tag in ["*", "v1", "W/v1", "\"a\"b\"", "\"a b\"", "\"", "W/\"", " \"v1\"", "w/\"v1\""] {
            assert!(!entity_tag(tag), "{tag}");
        }
    }

    #[tokio::test]
    async fn an_etag_that_is_no_entity_tag_is_neither_kept_nor_sent() {
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        let (own, _) = server(move |head| {
            let asked = head.to_ascii_lowercase();
            log.lock().unwrap().push(asked.clone());
            if asked.contains("if-none-match") { answer("304 Not Modified", "", b"") } else { answer("200 OK", "ETag: *\r\n", PNG) }
        })
        .await;
        let shelf = shelf("star", OPEN);
        let (id, grants, address) = ("org.example.star", granted(&[&own]), format!("{own}/poster.png"));
        let get = || async {
            let got = picture(&grants, id, &address, NO_JAR, &shelf.disk).await.map(|p| p.kind);
            settled(id, &address).await;
            got
        };
        assert_eq!(get().await, Ok("image/png"));
        assert_eq!(shelf.place.header_of(7, &address).map(|h| h.etag), Some(None), "not kept");
        // Past its hour, asked for whole: nothing went with it to compare.
        new_run(id).await;
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        assert_eq!(get().await, Ok("image/png"));
        // One that an earlier build kept is not sent either.
        new_run(id).await;
        let header = Header { etag: Some("*".into()), ..shelf.place.header_of(7, &address).unwrap() };
        assert!(shelf.place.write(7, &address, 0, &header, PNG, &|| true));
        shelf.place.backdate(7, &address, KEPT_FOR * 2);
        assert_eq!(get().await, Ok("image/png"));
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert!(seen.iter().all(|asked| !asked.contains("if-none-match")), "If-None-Match: * went");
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
        new_run(id).await;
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
        // A removal takes the plugin out of the state, its grants with it: the answer that comes after it is asked for
        // again, and that request finds no plugin to ask for.
        let installed = |origin: &str| -> Grants {
            let (vault, access) = (shelf.vault.clone(), Access { origins: vec![origin.to_string()], ..Access::default() });
            Arc::new(move || if vault.load(Ordering::SeqCst) == 0 { Err("the plugin is not here".into()) } else { Ok(access.clone()) })
        };
        let vault = shelf.vault.clone();
        let (other, other_asked) = server(move |_| {
            vault.store(0, Ordering::SeqCst);
            answer("200 OK", "", PNG)
        })
        .await;
        let removed = picture(&installed(&other), id, &format!("{other}/removed.png"), NO_JAR, &shelf.disk).await;
        assert_eq!(removed.map(|p| p.vault), Err("the plugin is not here".into()), "nor shown: another player removed it");
        // Removed here: the state first, then what the gate keeps. Neither shown nor kept in memory.
        shelf.vault.store(7, Ordering::SeqCst);
        let vault = shelf.vault.clone();
        let (here, here_asked) = server(move |_| {
            vault.store(0, Ordering::SeqCst);
            kept().drop_of("org.example.cleared");
            answer("200 OK", "", PNG)
        })
        .await;
        let removed = picture(&installed(&here), id, &format!("{here}/removed.png"), NO_JAR, &shelf.disk).await;
        assert_eq!(removed.map(|p| p.vault), Err("the plugin is not here".into()), "nor shown: removed here");
        assert!(kept().get(id, &format!("{here}/removed.png")).is_none());
        assert_eq!((other_asked.load(Ordering::SeqCst), here_asked.load(Ordering::SeqCst)), (1, 1));
        for address in [format!("{own}/cleared.png"), format!("{other}/removed.png"), format!("{here}/removed.png")] {
            settled(id, &address).await;
        }
        assert_eq!(shelf.place.files(), vec![], "nothing landed, and nothing was left behind");
    }

    #[tokio::test]
    async fn a_plugin_that_may_not_ask_the_server_deletes_nothing_of_what_it_kept() {
        static READS: AtomicUsize = AtomicUsize::new(0);
        let (own, asked) = server(|_| answer("403 Forbidden", "", b"")).await;
        let shelf = shelf("unasked", OPEN);
        let (id, address) = ("org.example.unasked", format!("{own}/poster.png"));
        let access = Access { origins: vec![own.clone()], ..Access::default() };
        // The plugin as its record is read for the check of the kept picture, and as it is read a moment later, when
        // its server would be asked.
        for (what, then) in [("switched off", Err("the plugin is off".to_string())), ("its state unread", Err("the state cannot be read".to_string())), ("the address taken back", Ok(Access::default()))] {
            new_run(id).await;
            kept_past_its_hour(&shelf, &address, PNG, None);
            let fetched = shelf.place.header_of(7, &address).unwrap().fetched;
            READS.store(0, Ordering::SeqCst);
            let (first, then) = (access.clone(), then.clone());
            let grants: Grants = Arc::new(move || if READS.fetch_add(1, Ordering::SeqCst) == 0 { Ok(first.clone()) } else { then.clone() });
            assert!(picture(&grants, id, &address, NO_JAR, &shelf.disk).await.is_err(), "{what}: not shown");
            settled(id, &address).await;
            assert_eq!(shelf.place.header_of(7, &address).map(|h| h.fetched), Some(fetched), "{what}: its server did not take it back");
        }
        assert_eq!(asked.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_request_that_panics_is_no_longer_under_way() {
        // The purge count cannot be read: the request's task panics before anything is asked.
        let shelf = shelf("panicked", Rules { epoch: || panic!("the purge count cannot be read"), ..OPEN });
        let (own, asked) = server(|_| answer("200 OK", "", PNG)).await;
        let (id, grants, address) = ("org.example.panicked", granted(&[&own]), format!("{own}/poster.png"));
        let found = picture(&grants, id, &address, NO_JAR, &shelf.disk).await.map(|p| p.vault);
        assert_eq!(found, Err("the request for the picture ended without an answer".into()));
        // Its entry went with its task: nothing of it is left under way.
        settled(id, &address).await;
        assert_eq!(asked.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn what_is_kept_has_an_end() {
        let mut kept = Kept::default();
        for n in 0..20 {
            kept.put("a", &n.to_string(), pic(vec![0; KEPT_BYTES / 8].into(), [].into()));
        }
        assert_eq!(kept.pictures.len(), 7, "the addresses take their part");
        kept.drop_of("a");
        assert_eq!((kept.pictures.len(), kept.size()), (0, 0));
        // Asked for before the removal, fetched after it.
        kept.put("a", "late", pic([0].into(), [].into()));
        assert!(kept.pictures.is_empty(), "a picture of the removed plugin is not kept");
        let removals = kept.removals_of("a");
        let pic = |bytes: Arc<[u8]>, way: Arc<[Hop]>| Picture { removals, ..pic(bytes, way) };
        // Read from disk with the time it was fetched: an hour is an hour wherever it was spent.
        kept.put("a", "read", Picture { fetched: SystemTime::now() - KEPT_FOR * 2, ..pic([0].into(), [].into()) });
        assert!(kept.get("a", "read").is_none());
        // Small pictures by long addresses, asked for and led to.
        let way = |n: usize| -> Arc<[Hop]> { [(Url::parse(&format!("https://example.org/{n}/{}", "u".repeat(KEPT_BYTES / 8))).unwrap(), None, None)].into() };
        for n in 0..20 {
            kept.put("a", &"x".repeat(KEPT_BYTES / 8 + n), pic([0].into(), way(n)));
            assert!(kept.size() <= KEPT_BYTES);
        }
        assert_eq!(kept.pictures.len(), 3);
        for n in 0..KEPT_PICTURES + 10 {
            kept.put("a", &n.to_string(), pic([0].into(), [].into()));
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
