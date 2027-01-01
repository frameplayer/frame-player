//! The LAN file server: one registered file (or HLS directory) behind a random token, for every
//! transport that hands a television a URL. A conversion (`convert.rs`) is served while it is made.

use std::net::{IpAddr, Ipv4Addr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use futures_util::StreamExt as _;
use http_body_util::{combinators::BoxBody, BodyExt, Empty, StreamBody};
use hyper::body::Frame;
use hyper::service::service_fn;
use hyper::{header, Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio_util::io::ReaderStream;

use super::{link, CastService};

// ---- The LAN file server ---------------------------------------------------

/// Read size for one body chunk, matching torrent/http.rs.
const STREAM_CHUNK: usize = 65536;

pub(super) type Body = BoxBody<Bytes, std::io::Error>;

/// What the server will answer for. The route matches on the token alone; the rest of the URL is
/// display only, and a private file's is the token again. For an HLS session `path` is the session
/// *directory*, and what follows the token names one flat file inside it.
pub(super) struct Registered {
    pub(super) token: String,
    pub(super) path: PathBuf,
    pub(super) mime: &'static str,
    pub(super) dir: bool,
    /// A subtitle file handed to a DLNA renderer beside the video, under a token of its own
    /// (`attach_caption`). It dies with this registration.
    pub(super) caption: Option<Caption>,
    /// A torrent still downloading, served through librqbit's blocking stream
    /// (`TorrentService::serve_file`) rather than from `path`.
    pub(super) torrent: Option<TorrentSource>,
    /// What is known of its traffic (`link.rs`).
    pub(super) meter: Arc<link::Meter>,
}

/// What a torrent registration serves.
#[derive(Clone)]
pub(super) struct TorrentSource {
    pub(super) hash: String,
    pub(super) index: usize,
    pub(super) name: String,
    /// The type the answer names: the spelling a DLNA load negotiated and put in its metadata
    /// (`torrent_served_as`).
    pub(super) mime: Option<String>,
}

pub(super) struct Caption {
    token: String,
    path: PathBuf,
    /// Where the renderer fetches it, also named in `CaptionInfo.sec` when a Samsung asks.
    url: String,
    /// A copy this player made, deleted with the registration; never the viewer's own file.
    owned: bool,
}

pub(super) struct ServeShared {
    pub(super) reg: Mutex<Option<Registered>>,
    /// Requests served for the current registration. Zero after a LOAD that the TV accepted is the
    /// firewall signature.
    pub(super) hits: AtomicU64,
    /// Every address that has sent a request for the current registration, in order of first request
    /// (AirPlay names its receiver by it).
    pub(super) peers: Mutex<Vec<IpAddr>>,
    /// The address the server is bound to, which is this machine's own.
    own_ip: IpAddr,
    /// Requests for the current registration from anybody but this machine. AirPlay's player fetches
    /// the URL itself, so `hits` cannot say whether the receiver went past an HLS master playlist,
    /// and one that refuses a variant fetches the master and nothing else (measured).
    pub(super) remote_hits: AtomicU64,
    /// The conversion behind a registration, by its token; inert once another file is registered.
    pub(super) live: Mutex<Option<(String, Arc<super::convert::Conversion>)>>,
    /// Set when the server is stopped, before its task is aborted: the abort lands only when a
    /// worker next polls, and a request read meanwhile must get no answer at all.
    stopped: AtomicBool,
}

impl ServeShared {
    fn new(own_ip: IpAddr) -> Self {
        Self {
            reg: Mutex::new(None),
            hits: AtomicU64::new(0),
            peers: Mutex::new(Vec::new()),
            own_ip,
            remote_hits: AtomicU64::new(0),
            live: Mutex::new(None),
            stopped: AtomicBool::new(false),
        }
    }
}

pub(super) struct Server {
    pub(super) ip: IpAddr,
    port: u16,
    pub(super) shared: Arc<ServeShared>,
    task: crate::net_runtime::JoinHandle<()>,
}

impl Server {
    /// Stop answering at once, and end the listener and its connections as soon as the runtime
    /// gets to them.
    fn halt(&self) {
        self.shared.stopped.store(true, Ordering::SeqCst);
        self.task.abort();
    }

    /// A URL of what is registered now; the name after the token is this function's own.
    #[cfg(test)]
    pub(super) fn url_of_registration(&self) -> Option<String> {
        let reg = self.shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        let r = reg.as_ref()?;
        let name = if r.dir { "master.m3u8" } else { "file" };
        Some(format!("http://{}:{}/c/{}/{name}", self.ip, self.port, r.token))
    }
}

/// The local address the TV can reach: the interface whose subnet contains the device, else any
/// routable IPv4, so a weird netmask does not become a refusal.
fn lan_ip_for(device_ip: IpAddr) -> Option<IpAddr> {
    // No television is on loopback; the tests' receivers are.
    if device_ip.is_loopback() {
        return Some(device_ip);
    }
    let ifaces = if_addrs::get_if_addrs().ok()?;
    let mut candidates: Vec<(Ipv4Addr, Ipv4Addr)> = Vec::new();
    for iface in ifaces {
        if let if_addrs::IfAddr::V4(v4) = iface.addr {
            if v4.ip.is_loopback() || v4.ip.is_link_local() {
                continue;
            }
            candidates.push((v4.ip, v4.netmask));
        }
    }
    pick_lan_ip(&candidates, device_ip).map(IpAddr::V4)
}

fn pick_lan_ip(candidates: &[(Ipv4Addr, Ipv4Addr)], device_ip: IpAddr) -> Option<Ipv4Addr> {
    let IpAddr::V4(device) = device_ip else {
        return candidates.first().map(|(ip, _)| *ip);
    };
    let device = u32::from(device);
    for (ip, mask) in candidates {
        let (ip_u, mask_u) = (u32::from(*ip), u32::from(*mask));
        if mask_u != 0 && (ip_u & mask_u) == (device & mask_u) {
            return Some(*ip);
        }
    }
    candidates.first().map(|(ip, _)| *ip)
}

fn empty() -> Body {
    BoxBody::new(Empty::<Bytes>::new().map_err(|e| match e {}))
}

fn with_cors(mut builder: hyper::http::response::Builder) -> hyper::http::response::Builder {
    // WebVTT subtitles require CORS on both the subtitle and the media responses; harmless elsewhere.
    builder = builder
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        );
    builder
}

fn simple(status: StatusCode) -> Response<Body> {
    with_cors(Response::builder().status(status))
        .body(empty())
        .unwrap()
}

/// The one route: `/c/<token>/<anything>`; everything else is 404. A wrapper, so that every answer
/// is logged in one place: *what the TV asked for* tells a playlist it could not parse from a
/// segment it could not decode, and both from a firewall.
async fn serve_cast(shared: Arc<ServeShared>, req: Request<hyper::body::Incoming>, peer: IpAddr, conn: &link::Conn) -> Response<Body> {
    if !crate::logs::verbose() {
        return serve_cast_inner(shared, req, peer, conn).await;
    }
    let line = format!(
        "{peer} {} {} range={} timeseek={}",
        req.method(),
        req.uri().path(),
        req.headers()
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("-"),
        // A DLNA renderer that means to seek by time asks with this header instead of Range.
        req.headers()
            .get("TimeSeekRange.dlna.org")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("-"),
    );
    let res = serve_cast_inner(shared, req, peer, conn).await;
    // What a renderer that refuses a file was actually told it is.
    let content_type = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("-");
    eprintln!("[cast] http {line} -> {} type={content_type}", res.status().as_u16());
    res
}

/// Who asked, counted for the registration they asked for. Per request, not per connection: a receiver
/// keeps its connection across a change of file, and the list is cleared on every registration. Called
/// under the registration's lock, only for a request that names it.
fn count_peer(shared: &ServeShared, peer: IpAddr) {
    let mut peers = shared.peers.lock().unwrap_or_else(|p| p.into_inner());
    if peers.len() < 16 && !peers.contains(&peer) {
        peers.push(peer);
    }
    if peer != shared.own_ip {
        shared.remote_hits.fetch_add(1, Ordering::Relaxed);
    }
}

async fn serve_cast_inner(shared: Arc<ServeShared>, req: Request<hyper::body::Incoming>, peer: IpAddr, conn: &link::Conn) -> Response<Body> {
    if req.method() == Method::OPTIONS {
        return simple(StatusCode::NO_CONTENT);
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return simple(StatusCode::METHOD_NOT_ALLOWED);
    }

    let path = req.uri().path().to_string();
    let mut parts = path.trim_start_matches('/').splitn(3, '/');
    let (Some("c"), Some(token)) = (parts.next(), parts.next()) else {
        return simple(StatusCode::NOT_FOUND);
    };

    let (base, base_mime, is_dir, torrent, caption, meter) = {
        let reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        match reg.as_ref() {
            Some(r) if r.token == token => {
                count_peer(&shared, peer);
                (r.path.clone(), r.mime, r.dir, r.torrent.clone(), r.caption.as_ref().map(|c| c.url.clone()), Some(r.meter.clone()))
            }
            Some(Registered { caption: Some(c), .. }) if c.token == token => {
                count_peer(&shared, peer);
                (c.path.clone(), caption_mime(&c.path), false, None, None, None)
            }
            _ => return simple(StatusCode::NOT_FOUND),
        }
    };
    // The film's own answers, to the television: AirPlay's player on this machine fetches it too.
    let meter = meter.filter(|_| peer != shared.own_ip || peer.is_loopback());
    // A segment the encoder has not made, a piece the swarm has not brought, a disk waking up: all of
    // it is waited for before there is a body. A `HEAD` is no part of the film.
    let _answering = meter.as_ref().filter(|_| req.method() != Method::HEAD).map(|m| m.answering());
    let measure = |res| match &meter {
        Some(meter) => link::metered(res, meter, conn),
        None => res,
    };
    // **Samsung asks for the subtitle in a request header**: a set that sends `getcaptionInfo.sec: 1`
    // with its request for the video reads the subtitle's URL off `CaptionInfo.sec` in the answer.
    // Answered only when asked: nobody else knows the header.
    let caption_header = caption.filter(|_| {
        req.headers()
            .get("getcaptionInfo.sec")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.trim() == "1")
    });
    if let Some(TorrentSource { hash, index, name, mime }) = torrent {
        shared.hits.fetch_add(1, Ordering::Relaxed);
        let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).map(|v| v.to_string());
        let mut res = crate::torrent::service()
            .serve_file(&hash, index, &name, range, req.method() == Method::HEAD)
            .await;
        // Only over an answer that has a type: a refusal keeps its own.
        if let Some(value) = mime.filter(|_| res.headers().contains_key(header::CONTENT_TYPE)).and_then(|m| hyper::header::HeaderValue::from_str(&m).ok()) {
            res.headers_mut().insert(header::CONTENT_TYPE, value);
        }
        if let Some(value) = caption_header.and_then(|u| hyper::header::HeaderValue::from_str(&u).ok()) {
            res.headers_mut().insert("CaptionInfo.sec", value);
        }
        return measure(res);
    }
    let live = shared
        .live
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
        .filter(|(t, _)| t == token)
        .map(|(_, c)| c.clone());
    if let Some(conversion) = &live {
        if !is_dir {
            shared.hits.fetch_add(1, Ordering::Relaxed);
            return measure(serve_growing(conversion.clone(), base, base_mime, &req).await);
        }
    }
    let (file_path, mime) = if is_dir {
        // One flat component inside the session dir: no leading dot (`..` included), no separators.
        let name = parts.next().unwrap_or("");
        let legal = !name.is_empty()
            && !name.starts_with('.')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-');
        if !legal {
            return simple(StatusCode::NOT_FOUND);
        }
        // A segment not made yet is waited for, so the receiver sees a film that is all there. A
        // `HEAD` never moves the encoder.
        if let (Some(conversion), Some(index)) = (&live, super::convert::segment_index(name)) {
            let ready = if req.method() == Method::HEAD { conversion.probe_segment(index).await } else { conversion.wait_segment(index).await };
            if !ready {
                return simple(StatusCode::SERVICE_UNAVAILABLE);
            }
        }
        // A rendition made whole is as large as what is played of it; a segment's own length says nothing.
        if let Some(meter) = meter.as_ref().filter(|m| live.is_none() && !m.has_size()) {
            let dir = base.clone();
            if let Ok(size) = tokio::task::spawn_blocking(move || super::util::rendition_size(&dir)).await {
                meter.set_size(size);
            }
        }
        (base.join(name), hls_mime(name))
    } else {
        (base, base_mime)
    };
    shared.hits.fetch_add(1, Ordering::Relaxed);

    let Ok(mut file) = tokio::fs::File::open(&file_path).await else {
        return simple(StatusCode::NOT_FOUND);
    };
    let Ok(meta) = file.metadata().await else {
        return simple(StatusCode::INTERNAL_SERVER_ERROR);
    };
    let total = meta.len();

    let mut res = with_cors(
        Response::builder()
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_TYPE, mime)
            // **A DLNA renderer decides whether it may seek from these two headers, not from
            // `Accept-Ranges`.** Measured on an LG: without them it answers "OK" to a `Seek` and never
            // issues a Range request. `DLNA.ORG_OP=01` is "byte-range seek yes, time-seek no"; `11`
            // bought nothing on that set and would mislead a stricter renderer. Cast ignores both.
            .header("transferMode.dlna.org", "Streaming")
            .header(
                "contentFeatures.dlna.org",
                "DLNA.ORG_OP=01;DLNA.ORG_CI=0;\
                 DLNA.ORG_FLAGS=01700000000000000000000000000000",
            ),
    );

    let range = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| super::util::parse_range(v, total));

    let (status, start, len) = match range {
        Some(Some((start, end_inclusive))) => {
            res = res.header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end_inclusive}/{total}"),
            );
            (StatusCode::PARTIAL_CONTENT, start, end_inclusive - start + 1)
        }
        Some(None) => {
            return with_cors(
                Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total}")),
            )
            .body(empty())
            .unwrap()
        }
        None => (StatusCode::OK, 0, total),
    };

    let mut res = res.status(status).header(header::CONTENT_LENGTH, len);
    if let Some(url) = &caption_header {
        res = res.header("CaptionInfo.sec", url.as_str());
    }
    if req.method() == Method::HEAD {
        return res.body(empty()).unwrap();
    }

    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return simple(StatusCode::INTERNAL_SERVER_ERROR);
    }
    let body = StreamBody::new(
        ReaderStream::with_capacity(file.take(len), STREAM_CHUNK).map(|r| r.map(Frame::data)),
    );
    measure(res.body(BoxBody::new(body)).unwrap())
}

/// `cast_mime` by path, for callers outside this module.
pub(crate) fn cast_mime_for(file: &std::path::Path) -> &'static str {
    cast_mime(&file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
}

/// Requests the LAN server has answered for the current registration, whichever transport asked.
pub(crate) fn server_hits(service: &Arc<CastService>) -> u64 {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    inner
        .server
        .as_ref()
        .map(|s| s.shared.hits.load(Ordering::Relaxed))
        .unwrap_or(0)
}

/// Requests for the current file from anybody but this machine: AirPlay's question.
pub(crate) fn server_remote_hits(service: &Arc<CastService>) -> u64 {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    inner
        .server
        .as_ref()
        .map(|s| s.shared.remote_hits.load(Ordering::Relaxed))
        .unwrap_or(0)
}

/// Serve a whole flat directory behind one fresh token: AirPlay's HLS rendition, whose playlists name
/// their segments by bare file name (`load` registers the Cast one itself).
pub(crate) async fn serve_dir(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    dir: &std::path::Path,
    entry: &str,
) -> Result<String, String> {
    let (ip, port, shared) = ensure_server(service, device_ip).await?;
    let token = format!("{:032x}", rand::random::<u128>());
    let url = format!("http://{ip}:{port}/c/{token}/{entry}");
    let mut reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
    *reg = Some(Registered {
        token,
        path: dir.to_path_buf(),
        mime: "application/x-mpegURL",
        dir: true,
        caption: None,
        torrent: None,
        meter: Default::default(),
    });
    shared.hits.store(0, Ordering::Relaxed);
    shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clear();
    shared.remote_hits.store(0, Ordering::Relaxed);
    Ok(url)
}

/// The addresses that have sent a request to the LAN server for the current file.
pub(crate) fn server_peers(service: &Arc<CastService>) -> Vec<IpAddr> {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    inner
        .server
        .as_ref()
        .map(|s| s.shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clone())
        .unwrap_or_default()
}

/// Serve a subtitle file beside whatever is registered now, under a token of its own, and hand back
/// its URL. Named by its token whatever the file is called, so the name never leaves the machine.
/// `owned`: the file is a copy this player made, deleted with the registration. `video` is the URL
/// of the registration the caption goes with, never one that replaced it meanwhile.
pub(crate) fn attach_caption(service: &Arc<CastService>, file: &std::path::Path, owned: bool, video: &str) -> Option<String> {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    let server = inner.server.as_ref()?;
    let mut reg = server.shared.reg.lock().unwrap_or_else(|p| p.into_inner());
    let r = reg.as_mut().filter(|r| video.contains(&format!("/c/{}/", r.token)))?;
    let token = format!("{:032x}", rand::random::<u128>());
    // The extension goes into a URL and a response header (`CaptionInfo.sec`).
    let ext = file
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .filter(|e| !e.is_empty() && e.len() <= 8 && e.bytes().all(|b| b.is_ascii_alphanumeric()))
        .unwrap_or_else(|| "srt".into());
    let url = format!("http://{}:{}/c/{token}/{token}.{ext}", server.ip, server.port);
    r.caption = Some(Caption { token, path: file.to_path_buf(), url: url.clone(), owned });
    Some(url)
}

/// Delete every converted copy in `dir` except the one the current registration serves: DLNA's loads
/// overlap, and an overtaken one must not take the newer one's caption. Under the registration's lock,
/// so no `attach_caption` lands between the look and the delete.
pub(crate) fn clear_unregistered_captions(service: &Arc<CastService>, dir: &std::path::Path) {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    let reg = inner.server.as_ref().map(|s| s.shared.reg.lock().unwrap_or_else(|p| p.into_inner()));
    let keep = served_caption(reg.as_deref());
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if keep.as_ref() != Some(&path) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

/// Delete a converted copy a load made and could not attach, unless the current registration serves
/// that same file: a copy is named after its source, so two loads may share it.
pub(crate) fn forget_unattached_caption(service: &Arc<CastService>, file: &std::path::Path) {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    let reg = inner.server.as_ref().map(|s| s.shared.reg.lock().unwrap_or_else(|p| p.into_inner()));
    if served_caption(reg.as_deref()).as_deref() != Some(file) {
        let _ = std::fs::remove_file(file);
    }
}

/// The converted copy the registration serves, if it serves one of this player's own.
fn served_caption(reg: Option<&Option<Registered>>) -> Option<std::path::PathBuf> {
    reg?.as_ref()?.caption.as_ref().filter(|c| c.owned).map(|c| c.path.clone())
}

/// The torrent registered behind `url` is answered as `mime` from now on: a renderer may refuse an
/// answer that contradicts its metadata. `false` when `url` is not the torrent registered now.
pub(crate) fn torrent_served_as(service: &Arc<CastService>, url: &str, mime: &str) -> bool {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    let Some(server) = inner.server.as_ref() else { return false };
    let mut reg = server.shared.reg.lock().unwrap_or_else(|p| p.into_inner());
    match reg.as_mut() {
        Some(Registered { token, torrent: Some(t), .. }) if url.contains(&format!("/c/{token}/")) => {
            t.mime = Some(mime.to_string());
            true
        }
        _ => false,
    }
}

/// The subtitle types DLNA servers announce.
pub(crate) fn caption_mime(file: &std::path::Path) -> &'static str {
    match file.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).as_deref() {
        Some("smi") | Some("sami") => "smi/caption",
        Some("vtt") => "text/vtt",
        _ => "text/srt",
    }
}

/// Content types inside an HLS session directory.
fn hls_mime(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "m3u8" => "application/x-mpegURL",
        "ts" => "video/mp2t",
        "m4s" => "video/iso.segment",
        "mp4" => "video/mp4",
        "vtt" => "text/vtt",
        _ => "application/octet-stream",
    }
}

/// Content type the receiver probes by, for every common container, because the same server feeds DLNA
/// and AirPlay. A DLNA load passes the type it negotiated instead (`serve_one_file`).
pub(super) fn cast_mime(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" | "mov" => "video/mp4",
        // Never reached through Cast, which prepares or refuses an MKV; a DLNA renderer may take it.
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "avi" => "video/x-msvideo",
        "divx" => "video/divx",
        "ts" | "m2ts" | "mts" => "video/mp2t",
        "mpg" | "mpeg" | "mpe" | "vob" => "video/mpeg",
        "wmv" => "video/x-ms-wmv",
        "asf" => "video/x-ms-asf",
        "flv" => "video/x-flv",
        "3gp" => "video/3gpp",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "m4a" | "m4b" | "aac" => "audio/mp4",
        "flac" => "audio/flac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "weba" => "audio/webm",
        "wav" => "audio/wav",
        "aif" | "aiff" => "audio/aiff",
        _ => "application/octet-stream",
    }
}

/// Bind the LAN server (if it is not up already), register one file behind a fresh token and hand back
/// the URL a device on `device_ip`'s subnet can fetch it from: DLNA and AirPlay. `load` does it for
/// Cast, with its HLS rules.
///
/// `mime` is the `Content-Type` served (`None`: `cast_mime`'s): a DLNA load passes what it put in the
/// DIDL, so the metadata and the answer name one type.
pub(crate) async fn serve_one_file(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    file: &std::path::Path,
    hidden: bool,
    mime: Option<&'static str>,
) -> Result<String, String> {
    let (ip, port, shared) = ensure_server(service, device_ip).await?;
    let basename = file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "video".into());
    let mime = mime.unwrap_or_else(|| cast_mime(&basename));
    let token = format!("{:032x}", rand::random::<u128>());
    // A file under a private root is served under its token plus the extension, so the name never
    // reaches the wire or the television's screen.
    let url_name = if hidden {
        super::util::private_url_name(&token, &basename)
    } else {
        super::util::urlencode(&basename)
    };
    let url = format!("http://{ip}:{port}/c/{token}/{url_name}");
    {
        let mut reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        *reg = Some(Registered {
            token,
            path: file.to_path_buf(),
            mime,
            dir: false,
            caption: None,
            torrent: None,
            meter: Default::default(),
        });
        shared.hits.store(0, Ordering::Relaxed);
        shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clear();
        shared.remote_hits.store(0, Ordering::Relaxed);
    }
    Ok(url)
}

/// Register a running conversion behind a fresh token and answer its URL: the playlist of a Cast
/// conversion, or the DLNA stream. `still`: the caller's load is still wanted.
pub(crate) async fn serve_conversion(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    conversion: Arc<super::convert::Conversion>,
    mime: &'static str,
    still: impl Fn() -> bool,
) -> Result<String, String> {
    use super::convert::{Target, PLAYLIST, STREAM};
    // Asked under the service's lock, so `still` must take no lock itself.
    let wanted = || still() && super::convert::current(service).is_some_and(|c| Arc::ptr_eq(&c, &conversion));
    let (ip, port, shared) = ensure_server_for(service, device_ip, wanted).await?;
    let token = format!("{:032x}", rand::random::<u128>());
    let hls = conversion.info.target == Target::Hls;
    let (path, url) = if hls {
        (conversion.dir.clone(), format!("http://{ip}:{port}/c/{token}/{PLAYLIST}"))
    } else {
        (conversion.dir.join(STREAM), format!("http://{ip}:{port}/c/{token}/{token}.ts"))
    };
    // Registered only while it is still the current conversion: a newer start may have replaced it
    // while the server was being bound.
    let owner = conversion.clone();
    let registered = super::convert::while_current(service, &owner, || {
        if !still() {
            return false;
        }
        let mut reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        *reg = Some(Registered { token: token.clone(), path, mime, dir: hls, caption: None, torrent: None, meter: Default::default() });
        *shared.live.lock().unwrap_or_else(|p| p.into_inner()) = Some((token, conversion));
        shared.hits.store(0, Ordering::Relaxed);
        shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clear();
        shared.remote_hits.store(0, Ordering::Relaxed);
        true
    });
    if registered != Some(true) {
        return Err("canceled".into());
    }
    Ok(url)
}

/// What a growing stream's answer says about itself: streamed, not seekable by bytes (`OP=00`),
/// converted content (`CI=1`).
pub(crate) const LIVE_FEATURES: &str = "DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01700000000000000000000000000000";

/// The DLNA stream while it is encoded: no length, and a body that waits for the file to grow.
///
/// - `bytes=0-` (or no range) is a `200` that follows the encoder to the end of the encode.
/// - `bytes=a-` or `bytes=a-b` is a `206` with exactly the bytes its `Content-Range` names, up to the
///   last one written now: a `206` cannot name an end not yet known (RFC 9110, 14.4). The complete
///   length is `*` while the encode runs.
///
/// The body ends cleanly only after a run that finished: a failed one ends it with an error, so the
/// renderer sees a broken stream and not the end of the film.
async fn serve_growing(
    conversion: Arc<super::convert::Conversion>,
    file: PathBuf,
    mime: &'static str,
    req: &Request<hyper::body::Incoming>,
) -> Response<Body> {
    use super::convert::Phase;
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(parse_live_range);
    let builder = with_cors(
        Response::builder()
            .header(header::CONTENT_TYPE, mime)
            .header("transferMode.dlna.org", "Streaming")
            .header("contentFeatures.dlna.org", LIVE_FEATURES),
    );
    // A start past what exists is waited for while the encoder may still reach it.
    let wanted = range.map_or(0, |(a, _)| a);
    let mut have = conversion.stream_len();
    if wanted > 0 && wanted >= have && req.method() != Method::HEAD {
        let until = std::time::Instant::now() + LIVE_WAIT;
        while have <= wanted && conversion.phase() == Phase::Running && std::time::Instant::now() < until {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            have = conversion.stream_len();
        }
    }
    // `None`: to the end of the stream, whenever that is.
    let (builder, start, limit) = match range {
        Some((0, None)) | None => (builder.status(StatusCode::OK), 0, None),
        Some((start, end)) => {
            // Read after the phase, so no last bytes are missed.
            let phase = conversion.phase();
            let done = phase == Phase::Done;
            if done {
                have = conversion.stream_len();
            }
            let complete = if done { have.to_string() } else { "*".to_string() };
            let last = end.unwrap_or(u64::MAX).min(have.saturating_sub(1));
            if start >= have || last < start {
                return match phase {
                    // Past the end of a finished stream: unsatisfiable, with its length.
                    Phase::Done => with_cors(
                        Response::builder()
                            .status(StatusCode::RANGE_NOT_SATISFIABLE)
                            .header(header::CONTENT_RANGE, format!("bytes */{have}")),
                    )
                    .body(empty())
                    .unwrap(),
                    // Not written yet: a `416` needs a length (`bytes */*` is not one, RFC 9110, 14.4)
                    // and would say the bytes will never be there.
                    Phase::Running => with_cors(Response::builder().status(StatusCode::SERVICE_UNAVAILABLE).header(header::RETRY_AFTER, "1"))
                        .body(empty())
                        .unwrap(),
                    // Nothing more is coming, and how long it would have been is not known.
                    Phase::Failed => simple(StatusCode::INTERNAL_SERVER_ERROR),
                };
            }
            let len = last - start + 1;
            let builder = builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{last}/{complete}"))
                .header(header::CONTENT_LENGTH, len);
            (builder, start, Some(len))
        }
    };
    if req.method() == Method::HEAD {
        return builder.body(empty()).unwrap();
    }
    let Ok(mut handle) = tokio::fs::File::open(&file).await else {
        return simple(StatusCode::NOT_FOUND);
    };
    if start > 0 && handle.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return simple(StatusCode::INTERNAL_SERVER_ERROR);
    }
    // (file, bytes left to send if bounded, when the file last grew)
    let state = (handle, limit, std::time::Instant::now(), conversion);
    let body = futures_util::stream::unfold(state, |(mut handle, left, mut grew, conversion)| async move {
        let mut buf = vec![0u8; STREAM_CHUNK];
        loop {
            if left == Some(0) {
                return None;
            }
            let want = left.map_or(STREAM_CHUNK, |l| l.min(STREAM_CHUNK as u64) as usize);
            match handle.read(&mut buf[..want]).await {
                Ok(0) => {
                    let phase = conversion.phase();
                    // The encoder's last bytes may have landed after the read above. A failed read here
                    // is not the end of the film.
                    if phase != Phase::Running {
                        match handle.read(&mut buf[..want]).await {
                            Ok(0) => {}
                            Ok(n) => {
                                buf.truncate(n);
                                return Some((Ok(Frame::data(Bytes::from(buf))), (handle, left.map(|l| l - n as u64), grew, conversion)));
                            }
                            Err(e) => return Some((Err(e), (handle, Some(0), grew, conversion))),
                        }
                    }
                    match phase {
                        Phase::Done => return None,
                        Phase::Failed => {
                            let e = std::io::Error::other("the conversion failed");
                            return Some((Err(e), (handle, Some(0), grew, conversion)));
                        }
                        // The encoder's own watchdog ends a stuck run; this is for a stream that stops
                        // growing with nothing reporting it.
                        Phase::Running if grew.elapsed() > LIVE_WAIT * 2 => {
                            let e = std::io::Error::other("the conversion stopped growing");
                            return Some((Err(e), (handle, Some(0), grew, conversion)));
                        }
                        Phase::Running => tokio::time::sleep(std::time::Duration::from_millis(100)).await,
                    }
                }
                Ok(n) => {
                    grew = std::time::Instant::now();
                    buf.truncate(n);
                    return Some((Ok(Frame::data(Bytes::from(buf))), (handle, left.map(|l| l - n as u64), grew, conversion)));
                }
                Err(e) => return Some((Err(e), (handle, Some(0), grew, conversion))),
            }
        }
    });
    builder.body(BoxBody::new(StreamBody::new(body))).unwrap()
}

/// How long a reader of the growing stream waits for bytes that are not there yet before it is
/// answered without them.
const LIVE_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// `bytes=a-` or `bytes=a-b` of a stream whose length is not known: `(a, b)`. A suffix range
/// (`bytes=-n`) needs the length and is not one.
fn parse_live_range(value: &str) -> Option<(u64, Option<u64>)> {
    let spec = super::util::bytes_spec(value)?;
    let (a, b) = spec.split(',').next()?.split_once('-')?;
    let start = a.trim().parse().ok()?;
    let end = match b.trim() {
        "" => None,
        b => Some(b.parse().ok()?),
    };
    Some((start, end))
}

pub(super) async fn ensure_server(
    service: &Arc<CastService>,
    device_ip: IpAddr,
) -> Result<(IpAddr, u16, Arc<ServeShared>), String> {
    ensure_server_for(service, device_ip, || true).await
}

/// `ensure_server` for a caller that may stop being wanted while the listener is bound (`wanted`).
pub(super) async fn ensure_server_for(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    wanted: impl Fn() -> bool,
) -> Result<(IpAddr, u16, Arc<ServeShared>), String> {
    let lan_ip = lan_ip_for(device_ip).ok_or("no usable network interface")?;

    {
        let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        // One bound for a device on another subnet is replaced only when a new listener is
        // committed, and only by a caller still wanted then (`commit_server`).
        if let Some(server) = inner.server.as_ref().filter(|s| s.ip == lan_ip) {
            return Ok((server.ip, server.port, server.shared.clone()));
        }
    }

    // The first non-loopback listen: the Windows Defender prompt can appear here. The page warns
    // before calling.
    let listener = TcpListener::bind((lan_ip, 0))
        .await
        .map_err(|e| format!("cannot bind {lan_ip}: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("cannot read bound port: {e}"))?
        .port();

    let shared = Arc::new(ServeShared::new(lan_ip));
    let serve_shared = shared.clone();
    let task = crate::net_runtime::spawn(async move {
        // The connections belong to this task: aborting it drops them too, or a receiver could keep
        // them open past the stop.
        let mut connections = tokio::task::JoinSet::new();
        loop {
            let Ok((stream, peer)) = listener.accept().await else {
                // A listener that cannot accept (out of descriptors) must not spin.
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                continue;
            };
            while connections.try_join_next().is_some() {}
            let shared = serve_shared.clone();
            connections.spawn(async move {
                let socket = link::socket(&stream);
                let conn = &link::Conn::default();
                let io = TokioIo::new(stream);
                let serving = hyper::server::conn::http1::Builder::new()
                    .serve_connection(
                        io,
                        service_fn(move |req| {
                            let shared = shared.clone();
                            async move {
                                // An error, not an answer: hyper closes the connection unanswered.
                                if shared.stopped.load(Ordering::SeqCst) {
                                    return Err("stopped");
                                }
                                Ok(serve_cast(shared, req, peer.ip(), conn).await)
                            }
                        }),
                    );
                tokio::pin!(serving);
                let mut tick = tokio::time::interval(link::TICK);
                tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    tokio::select! {
                        _ = &mut serving => break,
                        // `serving` holds the stream, so the socket is still this connection's.
                        _ = tick.tick() => conn.tick(link::tcp(socket)),
                    }
                }
            });
        }
    });

    let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    commit_server(&mut inner.server, Server { ip: lan_ip, port, shared, task }, wanted)
}

/// Install a listener bound outside the lock, under it. Another call may have installed one meanwhile,
/// and overwriting that would leave its URL behind a listener nobody can stop: one on the same address
/// serves this caller too, and a caller no longer wanted installs nothing.
fn commit_server(
    slot: &mut Option<Server>,
    candidate: Server,
    wanted: impl Fn() -> bool,
) -> Result<(IpAddr, u16, Arc<ServeShared>), String> {
    if let Some(existing) = slot.as_ref().filter(|s| s.ip == candidate.ip) {
        candidate.halt();
        return Ok((existing.ip, existing.port, existing.shared.clone()));
    }
    if !wanted() {
        candidate.halt();
        return Err("canceled".into());
    }
    if let Some(old) = slot.take() {
        old.halt();
    }
    let answer = (candidate.ip, candidate.port, candidate.shared.clone());
    *slot = Some(candidate);
    Ok(answer)
}

/// Take the LAN server down and let go of what it was serving. Every transport that borrows this server
/// has to release it, or the file stays fetchable on the LAN after the session.
pub(super) fn stop_server(server: Option<Server>) {
    let Some(server) = server else { return };
    server.halt();
    let reg = server
        .shared
        .reg
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take();
    // No encoder goes on for nobody. Taken out first: `stop` waits for ffmpeg, and the lock is not
    // held through it.
    let live = server.shared.live.lock().unwrap_or_else(|p| p.into_inner()).take();
    if let Some((_, conversion)) = live {
        conversion.stop();
    }
    // HLS segments and a converted subtitle die with the session; never the viewer's own file.
    if let Some(reg) = reg {
        if reg.dir {
            let _ = std::fs::remove_dir_all(&reg.path);
        }
        if let Some(c) = reg.caption.filter(|c| c.owned) {
            let _ = std::fs::remove_file(&c.path);
        }
    }
}

/// Converted subtitles live under this dot-dir of the casting cache, for one session.
pub(crate) const CAPTION_DIR: &str = ".subs";

/// Which of our addresses a device on `device_ip` would fetch from, for the diagnosis: with none, a
/// cast never starts.
pub(crate) fn lan_ip_for_device(device_ip: IpAddr) -> Option<IpAddr> {
    lan_ip_for(device_ip)
}

/// Release the LAN server only while it still answers for the registration behind `token`, never one a
/// newer load has registered its own file with since.
pub(super) fn release_registration(service: &Arc<CastService>, token: &str) {
    let server = {
        let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        let ours = inner
            .server
            .as_ref()
            .is_some_and(|s| s.shared.reg.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|r| r.token == token));
        if ours { inner.server.take() } else { None }
    };
    stop_server(server);
}

/// Release the LAN server on behalf of a transport with its own disconnect path (DLNA, AirPlay).
pub(crate) fn release_server(service: &Arc<CastService>) {
    let server = {
        let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        // A disconnect: a torrent still being registered registers nothing.
        service.begin_load();
        inner.server.take()
    };
    stop_server(server);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn idle_server(ip: IpAddr, port: u16) -> Server {
        let shared = Arc::new(ServeShared::new(ip));
        Server { ip, port, shared, task: crate::net_runtime::spawn(std::future::pending::<()>()) }
    }

    /// A later commit never replaces the listener installed for the same address, and one for a replaced
    /// conversion installs nothing.
    #[test]
    fn a_listener_bound_meanwhile_does_not_replace_the_installed_one() {
        let ip: IpAddr = "127.0.0.1".parse().unwrap();
        let other: IpAddr = "127.0.0.2".parse().unwrap();
        let mut slot = Some(idle_server(ip, 1000));
        // The stale start's listener, same address: the installed one answers for both.
        let (_, port, _) = commit_server(&mut slot, idle_server(ip, 2000), || false).unwrap();
        assert_eq!(port, 1000);
        assert_eq!(slot.as_ref().map(|s| s.port), Some(1000));
        // Another address, no longer wanted: canceled, and the installed one stays.
        assert_eq!(commit_server(&mut slot, idle_server(other, 3000), || false).err().as_deref(), Some("canceled"));
        assert_eq!(slot.as_ref().map(|s| s.port), Some(1000));
        // Another address, still wanted: it replaces the old one.
        let (_, port, _) = commit_server(&mut slot, idle_server(other, 4000), || true).unwrap();
        assert_eq!(port, 4000);
        assert_eq!(slot.as_ref().map(|s| s.port), Some(4000));
    }

    #[test]
    fn lan_ip_prefers_matching_subnet() {
        let candidates = [
            // A VPN TUN with a /32-ish mask that matches nothing.
            ("10.8.0.2".parse().unwrap(), "255.255.255.255".parse().unwrap()),
            // The real LAN interface.
            ("192.0.2.10".parse().unwrap(), "255.255.255.0".parse().unwrap()),
        ];
        let picked = pick_lan_ip(&candidates, "192.0.2.48".parse().unwrap());
        assert_eq!(picked, Some("192.0.2.10".parse().unwrap()));
        // No subnet matches: the first candidate rather than a refusal.
        let picked = pick_lan_ip(&candidates, "172.16.0.9".parse().unwrap());
        assert_eq!(picked, Some("10.8.0.2".parse().unwrap()));
    }

    /// A growing stream's range, whatever the case of its unit; another unit is not one.
    #[test]
    fn live_ranges_read_the_unit_in_any_case() {
        assert_eq!(parse_live_range("bytes=10-"), Some((10, None)));
        assert_eq!(parse_live_range("Bytes=10-20"), Some((10, Some(20))));
        assert_eq!(parse_live_range("items=10-"), None);
        assert_eq!(parse_live_range("bytes=-10"), None);
    }

    /// What a receiver is told a file is: by the extension, in any case; an unknown one is octet-stream.
    #[test]
    fn content_types_by_extension() {
        assert_eq!(cast_mime("Film.MP4"), "video/mp4");
        assert_eq!(cast_mime("clip.mov"), "video/mp4");
        assert_eq!(cast_mime("show.mkv"), "video/x-matroska");
        assert_eq!(cast_mime("song.opus"), "audio/ogg");
        assert_eq!(cast_mime("archive.rar"), "application/octet-stream");
        assert_eq!(cast_mime("Old.AVI"), "video/x-msvideo");
        assert_eq!(cast_mime("old.divx"), "video/divx");
        assert_eq!(cast_mime("rec.m2ts"), "video/mp2t");
        assert_eq!(cast_mime("dvd.vob"), "video/mpeg");
        assert_eq!(cast_mime_for(std::path::Path::new("/x/y/Z.M4V")), "video/mp4");

        assert_eq!(hls_mime("master.m3u8"), "application/x-mpegURL");
        assert_eq!(hls_mime("seg00012.ts"), "video/mp2t");
        assert_eq!(hls_mime("sub_ru.vtt"), "text/vtt");

        // DLNA's caption types: SubRip for everything unknown.
        assert_eq!(caption_mime(std::path::Path::new("a.SMI")), "smi/caption");
        assert_eq!(caption_mime(std::path::Path::new("a.vtt")), "text/vtt");
        assert_eq!(caption_mime(std::path::Path::new("a.srt")), "text/srt");
        assert_eq!(caption_mime(std::path::Path::new("a")), "text/srt");
    }
}
