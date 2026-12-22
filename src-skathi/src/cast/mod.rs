//! Version 2's own copy. It began as version 1's `src-tauri/src/cast/mod.rs`; the two are maintained
//! separately since, and a fix both players need is made in both files. What differs: there is no
//! Tauri here, so the commands are plain functions over a service (`service()` is the player's one;
//! a test makes its own), called by `cast_module.rs` (`native:cast`); the cache is version 2's
//! (`<data>/cache/cast`); a torrent still downloading is read through the process's one torrent
//! service (`serve_torrent`); `shutdown` ends everything when
//! the player quits; and the device lists can be read from a file instead of the network
//! (`FPUI_CAST_DEVICES`, loopback addresses only: the tests' receivers).
//!
//! Casting to TV (Google Cast): a URL handoff, never pixel streaming.
//!
//! The TV fetches the file over the LAN from an HTTP server this module runs
//! and decodes it itself; mpv stops decoding for the duration. This is the only
//! model that carries a release as it is. See docs/casting.md for the research,
//! the measured numbers and the dead ends.
//!
//! Three decisions worth stating up front, because each replaces an "obvious"
//! implementation that is wrong:
//!
//! **The CASTV2 protocol is spoken directly, not through `rust_cast`.** The
//! wire format is 4-byte-BE-length-framed protobuf envelopes whose payloads are
//! JSON in four namespaces (connection, heartbeat, receiver, media) — one
//! ~60-line hand-encoded message type. `rust_cast` was read and rejected: its
//! MessageManager holds the stream mutex across a blocking `read_exact` with no
//! timeout, so a play/pause command issued while its receive loop waits for
//! traffic stalls for up to seconds, which is exactly wrong for a remote
//! control. Async ownership here means a `select!` pump: commands are handled
//! the moment they arrive, frames are read by a dedicated task (cancellation
//! safety — a `select!` that cancels a half-read frame corrupts the framing),
//! and heartbeat is a timer, not a hope.
//!
//! **The server binds the LAN interface on the chosen device's subnet** — never
//! `127.0.0.1` (the TV opens the socket) and never `0.0.0.0` (no reason to
//! listen on every VPN and virtual adapter). Which interface is computed from
//! the device's own IP against `if-addrs` netmasks, which is what makes a
//! multi-homed host (VPN TUN, Hyper-V switch, APIPA Wi-Fi stub) work by
//! construction. Nothing binds and nothing browses until the viewer opens the
//! picker: same rule as the torrent session and the yt-dlp probe.
//!
//! **The server serves exactly one registered file, keyed by a random token.**
//! It is never a directory server: an unknown token is 404, and the token dies
//! with the cast session. A file under a private root is registered with its
//! name withheld — the URL basename becomes the token itself plus the
//! extension (the extension is load-bearing: the receiver probes by it), and
//! the LOAD metadata carries no title, so neither the wire nor the TV screen
//! names the file. That is this feature's slice of the docs/rules/sources-and-privacy.md rule that
//! every new path by which something about a file leaves this machine is
//! another privacy enforcement point.

use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Serialize;
use tokio::sync::mpsc;

mod castv2;
pub mod convert;
pub mod discovery;
mod prepare;
mod server;
mod util;

pub use discovery::CastDeviceInfo;
pub use prepare::{SoundOut, TrackSource};
pub(crate) use castv2::probe_receiver;
pub(crate) use prepare::{ffmpeg_bin, ffmpeg_command, run_ffmpeg_job, HLS_DIR, PRIVATE_DIR};
pub(crate) use server::{
    attach_caption, caption_mime, cast_mime_for, clear_unregistered_captions, forget_unattached_caption, lan_ip_for_device, release_server, serve_conversion, serve_dir,
    serve_one_file, server_hits, server_peers, server_remote_hits, torrent_served_as, CAPTION_DIR, LIVE_FEATURES,
};

use castv2::{run_session, Cmd, StatusInner};
use discovery::Discovery;
use prepare::{
    dlna_sound_args, dlna_sound_plan, prepare_key, prune_cast_cache, resolve_sound, run_prepare, run_sound_prepare, sound_caps, sound_key,
    tracks_command, tracks_key,
};
use server::{cast_mime, ensure_server_for, release_registration, stop_server, Registered, Server, TorrentSource};
use util::{dir_size, urlencode};

// ---- The cast session ------------------------------------------------------

#[derive(Serialize, Default)]
pub struct CastStatus {
    pub state: String,
    pub error: Option<String>,
    pub time: f64,
    pub duration: f64,
    pub volume: f64,
    pub muted: bool,
    /// Whether any receiver status has reported a volume at all, and whether
    /// the device declared it un-adjustable (`controlType: "fixed"`). The
    /// volume slider is disabled in either negative case: a control that
    /// silently does nothing is the failure mode this app keeps rooting out.
    pub volume_known: bool,
    pub volume_fixed: bool,
    /// Requests the LAN server has answered for the current file. Zero while
    /// the TV claims to be loading is the firewall signature.
    pub fetches: u64,
    pub device: Option<String>,
}

struct Session {
    device: CastDeviceInfo,
    cmd_tx: mpsc::UnboundedSender<Cmd>,
    status: Arc<Mutex<StatusInner>>,
    task: crate::net_runtime::JoinHandle<()>,
}

type Progress = Arc<dyn Fn(f64) + Send + Sync>;

#[derive(Default)]
pub struct CastService {
    inner: Mutex<Inner>,
    /// The running prepare (ffmpeg child) and its job's number, outside `inner`
    /// so canceling never contends with the session lock.
    prepare: Mutex<Option<(u64, std::process::Child)>>,
    jobs: AtomicU64,
    /// Bumped by every `prepare_cancel`. A prepare reads it when it is asked for, and a cancel
    /// that comes before its ffmpeg is parked (nothing there to kill yet), or after its ffmpeg
    /// has left the slot, still ends it: `run_ffmpeg_job` checks it at both ends.
    cancels: AtomicU64,
    /// Set by `shutdown`: no ffmpeg starts after it.
    closing: AtomicBool,
    /// Who hears how far a prepare has got, 0..1 (`native:cast`'s `prepare` event).
    progress: Mutex<Option<Progress>>,
    /// The casting cache, when it is not the player's own (a test's).
    cache: Option<PathBuf>,
    /// The conversion a session is playing (`convert.rs`), and the number of the attempt that owns
    /// it: a stop bumps the number, so an attempt still reading its file ends instead of installing.
    convert: Mutex<convert::ConvertSlot>,
    /// Held by every sweep of the cast cache from its list of what to spare to its last deletion,
    /// and by a conversion from creating its directory to installing itself as the current one: a
    /// sweep never sees a conversion's directory without the conversion that owns it.
    pub(crate) dirs: Mutex<()>,
    /// The number of the newest LOAD asked for (`load`, `load_converted`), taken when it is asked
    /// for: an older load that reaches the receiver's connection after a newer one sends nothing,
    /// so the receiver never ends on an older item — nor shows its title.
    loads: AtomicU64,
    /// Held from a load's check that it is still the newest, through its registration, to its LOAD
    /// being queued on the connection: a newer load's registration and send come wholly before or
    /// wholly after it, so an older load never replaces the token a newer one sent.
    load_turn: tokio::sync::Mutex<()>,
    /// A test's pause between a conversion's probe and its install: the window a stop must close.
    #[cfg(test)]
    pub(crate) convert_pause: AtomicU64,
    /// Prepared copies the page let go of that could not be deleted then (a file the server still
    /// held open, on Windows): retried at the next cast start and when the player quits
    /// (`retry_forgotten`), and taken off the list when a prepare hands the copy out again.
    forgotten: Mutex<Vec<PathBuf>>,
    /// This process's shared lock on the cast cache's `.instance` file, held for its life: how a
    /// player starting beside it knows the cache's private copies are not a previous run's
    /// (`sweep_private`).
    instance: Mutex<Option<std::fs::File>>,
    /// A test's deadline for an unanswered LOAD, in milliseconds (0: `castv2::LOAD_DEADLINE`).
    #[cfg(test)]
    pub(crate) load_deadline_ms: AtomicU64,
}

#[derive(Default)]
struct Inner {
    discovery: Option<Discovery>,
    session: Option<Session>,
    server: Option<Server>,
}

/// What a load that a newer one replaced answers: the page has moved on to the newer one.
pub const SUPERSEDED: &str = "superseded";

impl CastService {
    /// A load is asked for: it supersedes every older one.
    fn begin_load(&self) -> u64 {
        self.loads.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn newest_load(&self, ticket: u64) -> bool {
        self.loads.load(Ordering::SeqCst) == ticket
    }

    /// How long a LOAD a session sends may go unanswered.
    fn load_deadline(&self) -> std::time::Duration {
        #[cfg(test)]
        if let Some(ms) = Some(self.load_deadline_ms.load(Ordering::Relaxed)).filter(|&ms| ms > 0) {
            return std::time::Duration::from_millis(ms);
        }
        castv2::LOAD_DEADLINE
    }

    /// A service with a cache of its own: a test's.
    #[cfg(test)]
    pub(crate) fn with_cache(dir: PathBuf) -> Arc<Self> {
        Arc::new(Self { cache: Some(dir), ..Default::default() })
    }

    pub fn on_progress(&self, listener: impl Fn(f64) + Send + Sync + 'static) {
        *self.progress.lock().unwrap_or_else(|p| p.into_inner()) = Some(Arc::new(listener));
    }

    pub(crate) fn report_progress(&self, fraction: f64) {
        let listener = self.progress.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(listener) = listener {
            listener(fraction);
        }
    }

    /// `<data>/cache/cast`: prepared copies, and the transient `.hls`, `.subs` and `.private` under it.
    pub(crate) fn cache_dir(&self) -> PathBuf {
        self.cache.clone().unwrap_or_else(|| crate::commands::cache_dir().join("cast"))
    }

    /// Where a prepared copy of a file goes: `.private` for a private one ([`PRIVATE_DIR`]).
    fn copies_dir(&self, private: bool) -> PathBuf {
        let dir = self.cache_dir();
        if private { dir.join(PRIVATE_DIR) } else { dir }
    }

    /// A copy handed out again is wanted: a delete still owed for it is not made.
    fn unforget(&self, copy: &std::path::Path) {
        self.forgotten.lock().unwrap_or_else(|p| p.into_inner()).retain(|p| p != copy);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// The player's one service.
pub fn service() -> &'static Arc<CastService> {
    static SERVICE: OnceLock<Arc<CastService>> = OnceLock::new();
    SERVICE.get_or_init(|| {
        let service: Arc<CastService> = Default::default();
        // A private file's copy left by a previous run (a crash, a delete the system refused): no
        // private copy outlives the run it was made in. Before anything can prepare one, and only
        // with no other player live on the same cache.
        let alone = sweep_private(&service);
        // A conversion a previous run left (ended without its quit path) is film-sized and
        // nobody's: swept once, off the caller's thread, sparing one this run may already have
        // started — and, like the private copies, not while another player may be serving one.
        // The lock stays exclusive until this sweep is done too, so a player starting meanwhile
        // waits for it rather than finding the cache half swept.
        if alone {
            let sweeper = service.clone();
            std::thread::spawn(move || {
                convert::sweep_stale(&sweeper);
                share_instance_lock(&sweeper);
            });
        }
        service
    })
}

// ---- A device list from a file (developer switch) --------------------------

/// `FPUI_CAST_DEVICES=<file>`: the cast menu's lists come from this JSON file
/// (`{"cast": [CastDeviceInfo…], "dlna": [DlnaDeviceInfo…]}`) and **no discovery runs at all**: no
/// mDNS, no SSDP, no sweep. It exists so a test run can pick a receiver of its own without the
/// player ever looking at the network it is on; a device whose address is not loopback is dropped,
/// so the switch cannot be pointed at a television.
pub(crate) fn listed_devices() -> Option<serde_json::Value> {
    let file = std::env::var_os("FPUI_CAST_DEVICES")?;
    let text = std::fs::read_to_string(file).unwrap_or_default();
    Some(loopback_only(serde_json::from_str(&text).unwrap_or(serde_json::Value::Null)))
}

/// The two lists of a devices file, with every device that is not on loopback taken out.
fn loopback_only(all: serde_json::Value) -> serde_json::Value {
    let keep = |kind: &str| -> Vec<serde_json::Value> {
        let on_loopback = |d: &&serde_json::Value| {
            let own = d["ip"].as_str().and_then(|ip| ip.parse::<IpAddr>().ok()).is_some_and(|ip| ip.is_loopback());
            // A renderer is reached by its URLs, not by `ip`: they are held to loopback too.
            // The LOCATION is a URL the device check fetches, so it is one of them (empty: not given).
            let urls = ["control_url", "rendering_url", "location"].iter().all(|k| match d[*k].as_str() {
                Some("") if *k == "location" => true,
                Some(url) => url_on_loopback(url),
                None => true,
            });
            own && urls
        };
        all[kind].as_array().map(|list| list.iter().filter(on_loopback).cloned().collect()).unwrap_or_default()
    };
    serde_json::json!({ "cast": keep("cast"), "dlna": keep("dlna") })
}

/// An `http` URL whose host, as a client resolves it, is a loopback address. Parsed, not read
/// by its prefix: `http://127.0.0.1:5@192.0.2.7/` starts like loopback and is a request to
/// 192.0.2.7 (`127.0.0.1` and `5` the credentials). Credentials are refused outright, and a name
/// (`localhost` included) is not an address.
fn url_on_loopback(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else { return false };
    if parsed.scheme() != "http" || !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let host = parsed.host_str().unwrap_or_default();
    let host = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host);
    host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

// ---- Commands --------------------------------------------------------------

pub fn discover_start(service: &Arc<CastService>, hints: Vec<String>) -> Result<(), String> {
    if listed_devices().is_some() {
        return Ok(());
    }
    let mut inner = service.lock();
    if inner.discovery.is_none() {
        inner.discovery = Some(Discovery::start(crate::lan_sweep::parse_hints(&hints))?);
    }
    Ok(())
}

pub fn discover_stop(service: &Arc<CastService>) {
    let discovery = service.lock().discovery.take();
    if let Some(discovery) = discovery {
        discovery.stop();
    }
}

pub fn devices(service: &Arc<CastService>) -> Vec<CastDeviceInfo> {
    if let Some(listed) = listed_devices() {
        return serde_json::from_value(listed["cast"].clone()).unwrap_or_default();
    }
    service.lock().discovery.as_ref().map(Discovery::list).unwrap_or_default()
}

pub fn connect(service: &Arc<CastService>, device: CastDeviceInfo) -> Result<(), String> {
    let old = service.lock().session.take();
    if let Some(old) = old {
        // A leftover session for another device: tell it to hang up, but do not
        // wait: the new connection must not queue behind the old TV's timeout.
        let _ = old.cmd_tx.send(Cmd::Disconnect);
        drop(old.task);
    }

    let status = Arc::new(Mutex::new(StatusInner {
        state: "connecting".into(),
        rate: 1.0,
        volume: 1.0,
        ..Default::default()
    }));
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let task = crate::net_runtime::spawn(run_session(device.clone(), status.clone(), cmd_rx, service.load_deadline()));

    // Two connects at once: the later one wins, and the earlier one's session, parked here a
    // moment ago, is told to hang up rather than left running with nobody to end it.
    let raced = service.lock().session.replace(Session { device, cmd_tx, status, task });
    if let Some(raced) = raced {
        let _ = raced.cmd_tx.send(Cmd::Disconnect);
    }
    Ok(())
}

/// The LAN server for a load, bound only while the load is the newest: one a newer load superseded
/// while its listener was being bound answers `superseded`, as it would at any later check.
async fn server_for_load(
    service: &Arc<CastService>,
    device_ip: IpAddr,
    ticket: u64,
) -> Result<(IpAddr, u16, Arc<server::ServeShared>), String> {
    ensure_server_for(service, device_ip, || service.newest_load(ticket))
        .await
        .map_err(|e| if service.newest_load(ticket) { e } else { SUPERSEDED.into() })
}

/// Register the file with the LAN server and tell the TV to open it.
///
/// `hidden` is the privacy gate: the URL carries the token instead of the
/// file's name and the LOAD metadata carries no title, so nothing on the wire
/// or the TV screen names what is being watched.
pub async fn load(
    service: &Arc<CastService>,
    path: String,
    position: f64,
    title: Option<String>,
    hidden: bool,
    hls: Option<String>,
) -> Result<(), String> {
    let ticket = service.begin_load();
    let file = PathBuf::from(&path);
    if !file.is_file() {
        return Err("no such file".into());
    }
    // For HLS `path` is the playlist; the registration is its session
    // directory, and the URL always names the playlist: a fixed name, so a
    // private file's name never enters the URL on this route either.
    let is_hls = hls.is_some();
    let serve_root = if is_hls {
        file.parent().ok_or("playlist has no directory")?.to_path_buf()
    } else {
        file.clone()
    };
    // A session directory is served whole and removed when it is displaced, so it must be one the
    // segmenter made: directly inside the cache's HLS folder, compared after both are resolved.
    if is_hls {
        let base = service.cache_dir().join(HLS_DIR).canonicalize().ok();
        let parent = serve_root.canonicalize().ok().and_then(|d| d.parent().map(std::path::Path::to_path_buf));
        if base.is_none() || parent != base {
            return Err("not a prepared session".into());
        }
    }

    let (device_ip, cmd_tx) = {
        let inner = service.lock();
        let session = inner.session.as_ref().ok_or("not connected")?;
        (session.device.ip.clone(), session.cmd_tx.clone())
    };
    let device_ip: IpAddr = device_ip.parse().map_err(|_| "bad device ip".to_string())?;

    // From here to the send, one load at a time, and only the newest: two loads that both bound
    // their server would otherwise register and send in either order, the receiver ending on the
    // older item — under the older item's title — while its token no longer served anything. The
    // listener is taken inside the turn too: one taken before it could be released by the load
    // ahead (its session gone) while this one waited, and this one's URL would name a listener
    // that is stopped.
    let _turn = service.load_turn.lock().await;
    // A load a newer one has superseded does not bind a listener, nor replace the newer one's.
    if !service.newest_load(ticket) {
        return Err(SUPERSEDED.into());
    }
    let (ip, port, shared) = server_for_load(service, device_ip, ticket).await?;
    // Asked again once the listener is there: an existing one is reused without the `wanted` test,
    // and a load superseded meanwhile answers so rather than registering and sending.
    if !service.newest_load(ticket) {
        return Err(SUPERSEDED.into());
    }

    let basename = file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "video".into());
    let mime = if is_hls { "application/x-mpegURL" } else { cast_mime(&basename) };
    let token = format!("{:032x}", rand::random::<u128>());
    let url_name = if !is_hls && hidden {
        util::private_url_name(&token, &basename)
    } else {
        urlencode(&basename)
    };
    let url = format!("http://{}/c/{token}/{url_name}", std::net::SocketAddr::new(ip, port));
    let replaced = {
        let mut reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        let old = reg.take();
        *reg = Some(Registered { token: token.clone(), path: serve_root.clone(), mime, dir: is_hls, caption: None, torrent: None });
        shared.hits.store(0, Ordering::Relaxed);
        shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clear();
        shared.remote_hits.store(0, Ordering::Relaxed);
        old
    };
    // A displaced HLS session (the audio switch) leaves its segment directory
    // behind; it is transient by contract, so it goes now rather than at
    // disconnect. Never the one just registered, and never a conversion's that is
    // still the current one: that directory is its owner's to remove (`convert::stop`),
    // and a later converted load would serve it again.
    if let Some(old) = replaced {
        let converting = convert::current(service).is_some_and(|c| c.dir == old.path);
        if old.dir && old.path != serve_root && !converting {
            let _ = std::fs::remove_dir_all(&old.path);
        }
    }

    // The session this load was for may have ended while the server was being bound (a disconnect,
    // another device picked): `disconnect` found no server to stop then, so the one made here would
    // stay up with its file and its token and nobody to end it. It goes, and the load with it.
    let current = service.lock().session.as_ref().is_some_and(|s| s.cmd_tx.same_channel(&cmd_tx));
    if !current {
        release_registration(service, &token);
        return Err("session ended".into());
    }
    cmd_tx
        .send(Cmd::Load { url, mime, title: if hidden { None } else { title }, position, hls_format: hls })
        .map_err(|_| "session ended".to_string())
}

/// Hand the receiver the running conversion (`convert.rs`): its playlist, registered with the LAN
/// server so that a segment not made yet is held until it is. The same privacy rule as `load`: a
/// file under a private root goes without its title (the URL never carries a name here).
pub async fn load_converted(service: &Arc<CastService>, position: f64, title: Option<String>, hidden: bool) -> Result<(), String> {
    let ticket = service.begin_load();
    let conversion = convert::current(service).ok_or("no conversion")?;
    if conversion.info.target != convert::Target::Hls {
        return Err("not a conversion for this transport".into());
    }
    let (device_ip, cmd_tx) = {
        let inner = service.lock();
        let session = inner.session.as_ref().ok_or("not connected")?;
        (session.device.ip.clone(), session.cmd_tx.clone())
    };
    let device_ip: IpAddr = device_ip.parse().map_err(|_| "bad device ip".to_string())?;
    // The turn is taken before the conversion is registered: two loads of the same conversion would
    // otherwise each register a token, and the older one could replace the token the newer one sent.
    let _turn = service.load_turn.lock().await;
    if !service.newest_load(ticket) {
        return Err(SUPERSEDED.into());
    }
    // Committed and registered only while this is the newest load, which a disconnect is not.
    let url = serve_conversion(service, device_ip, conversion.clone(), "application/x-mpegURL", || service.newest_load(ticket))
        .await
        .map_err(|e| if service.newest_load(ticket) { e } else { SUPERSEDED.into() })?;
    let current = service.lock().session.as_ref().is_some_and(|s| s.cmd_tx.same_channel(&cmd_tx));
    if !current {
        // What this load registered, and only that: the token is the URL's segment after `/c/`.
        if let Some(token) = url.split("/c/").nth(1).and_then(|rest| rest.split('/').next()) {
            release_registration(service, token);
        }
        return Err("session ended".into());
    }
    // Sent while the conversion is still the current one: a newer conversion's load, on this same
    // connection, is sent after this one or this one is not sent at all.
    let load = Cmd::Load {
        url,
        mime: "application/x-mpegURL",
        title: if hidden { None } else { title },
        position,
        hls_format: Some("ts".into()),
    };
    if !service.newest_load(ticket) {
        return Err(SUPERSEDED.into());
    }
    convert::while_current(service, &conversion, || cmd_tx.send(load).map_err(|_| "session ended".to_string()))
        .unwrap_or_else(|| Err("canceled".into()))
}

/// LOAD a URL `load` did not register: the torrent stream (`serve_torrent`),
/// and any address a receiver can fetch by itself.
pub fn load_url(
    service: &Arc<CastService>,
    url: String,
    name: String,
    position: f64,
    title: Option<String>,
) -> Result<(), String> {
    let cmd_tx = service.lock().session.as_ref().ok_or("not connected")?.cmd_tx.clone();
    cmd_tx
        .send(Cmd::Load { url, mime: cast_mime(&name), title, position, hls_format: None })
        .map_err(|_| "session ended".to_string())
}

/// Register an **incomplete** torrent file as the thing the LAN server serves,
/// and hand back its URL (for `load_url` and DLNA's `load_url`).
///
/// This is the rung the whole HLS detour was built for and could not deliver:
/// segmenting costs the file's codecs (H.264 + stereo on the measured receiver),
/// while a renderer that takes the container plays the release untouched —
/// HEVC, surround and all — and librqbit's blocking reads feed it exactly as
/// they feed mpv, turning the television's own Range requests into piece
/// priority. The privacy rule is unchanged: one source behind a random token,
/// and a private-root file is named after the token instead of itself.
///
/// It is a load like the others in what it replaces: it takes a number when it is asked for, so a
/// local load asked for earlier and still binding answers `superseded` instead of replacing the
/// torrent with an older film, and it registers only while it is itself the newest.
pub async fn serve_torrent(
    service: &Arc<CastService>,
    info_hash: String,
    index: usize,
    name: String,
    device_ip: String,
    hidden: bool,
) -> Result<String, String> {
    let ticket = service.begin_load();
    let device_ip: IpAddr = device_ip.parse().map_err(|_| "bad device address".to_string())?;
    // The listener is taken inside the turn, as `load` takes it.
    let _turn = service.load_turn.lock().await;
    if !service.newest_load(ticket) {
        return Err(SUPERSEDED.into());
    }
    let (ip, port, shared) = server_for_load(service, device_ip, ticket).await?;
    let token = format!("{:032x}", rand::random::<u128>());
    let url_name = if hidden { util::private_url_name(&token, &name) } else { urlencode(&name) };
    let url = format!("http://{}/c/{token}/{url_name}", std::net::SocketAddr::new(ip, port));
    {
        // Under the service's lock, where a disconnect supersedes it: the listener is still the
        // installed one and this is still the newest load, or nothing is registered.
        let inner = service.lock();
        if !service.newest_load(ticket) {
            return Err(SUPERSEDED.into());
        }
        if !inner.server.as_ref().is_some_and(|s| Arc::ptr_eq(&s.shared, &shared)) {
            return Err("canceled".into());
        }
        let mut reg = shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        *reg = Some(Registered {
            token,
            // Unused on this route, but a registration without a path would
            // mean an Option threaded through every reader for nothing.
            path: PathBuf::new(),
            mime: cast_mime(&name),
            dir: false,
            caption: None,
            torrent: Some(TorrentSource { hash: info_hash.to_ascii_lowercase(), index, name, mime: None }),
        });
        shared.hits.store(0, Ordering::Relaxed);
        shared.peers.lock().unwrap_or_else(|p| p.into_inner()).clear();
        shared.remote_hits.store(0, Ordering::Relaxed);
    }
    Ok(url)
}

pub fn control(service: &Arc<CastService>, action: &str, value: Option<f64>) -> Result<(), String> {
    let cmd = match action {
        "play" => Cmd::Play,
        "pause" => Cmd::Pause,
        "seek" => Cmd::Seek(value.unwrap_or(0.0).max(0.0)),
        "volume" => Cmd::SetVolume(value.unwrap_or(1.0)),
        "mute" => Cmd::SetMuted(value.unwrap_or(0.0) != 0.0),
        _ => return Err("unknown action".into()),
    };
    let inner = service.lock();
    let session = inner.session.as_ref().ok_or("not connected")?;
    session.cmd_tx.send(cmd).map_err(|_| "session ended".to_string())
}

pub fn status(service: &Arc<CastService>) -> CastStatus {
    let inner = service.lock();
    let Some(session) = inner.session.as_ref() else {
        return CastStatus { state: "idle".into(), ..Default::default() };
    };
    let fetches = inner.server.as_ref().map(|s| s.shared.hits.load(Ordering::Relaxed)).unwrap_or(0);
    let status = session.status.lock().unwrap_or_else(|p| p.into_inner());
    let time = match (&status.reported_at, status.state.as_str()) {
        // Extrapolate only while the TV says it is moving; a paused or
        // buffering report stands as reported.
        (Some(at), "playing") => status.media_time + at.elapsed().as_secs_f64() * status.rate,
        _ => status.media_time,
    };
    CastStatus {
        state: status.state.clone(),
        error: status.error.clone(),
        time,
        duration: status.duration,
        volume: status.volume,
        muted: status.muted,
        volume_known: status.volume_control.is_some(),
        volume_fixed: status.volume_control.as_deref() == Some("fixed"),
        fetches,
        device: Some(session.device.name.clone()),
    }
}

/// End the session: the TV goes back to its home screen, the LAN server closes,
/// the registered file is forgotten. Returns the last known TV position so the
/// caller can hand playback back to mpv at the right frame.
pub fn disconnect(service: &Arc<CastService>) -> f64 {
    let (last, _) = end_session(service);
    last
}

/// `disconnect`, and the session's task for a caller that has to see the goodbyes sent (`shutdown`).
fn end_session(service: &Arc<CastService>) -> (f64, Option<crate::net_runtime::JoinHandle<()>>) {
    let (session, server) = {
        let mut inner = service.lock();
        // Every load still on its way is superseded, under the lock its listener is committed and a
        // torrent registered under: none of them installs a listener or a file after the session.
        service.begin_load();
        (inner.session.take(), inner.server.take())
    };
    let mut last = 0.0;
    let mut task = None;
    if let Some(session) = session {
        {
            let status = session.status.lock().unwrap_or_else(|p| p.into_inner());
            last = match (&status.reported_at, status.state.as_str()) {
                (Some(at), "playing") => status.media_time + at.elapsed().as_secs_f64() * status.rate,
                _ => status.media_time,
            };
        }
        // Fire-and-forget: the pump sends the polite goodbyes and ends. If the
        // wire is already dead the task times out on its own; nothing waits.
        let _ = session.cmd_tx.send(Cmd::Disconnect);
        task = Some(session.task);
    }
    stop_server(server);
    (last, task)
}

/// The player is quitting. Whatever is live ends here, because nothing ends it afterwards: the
/// receiver is told to stop (or it would go on asking a server that is gone, and show its error
/// screen), the LAN server and its token go, a running ffmpeg is killed with its partial file
/// left to the job that owns it, and a conversion — its encoder, and an attempt still starting one —
/// ends and takes its directory with it. Bounded: a television that does not answer costs
/// `GOODBYE` at most.
pub fn shutdown(service: &Arc<CastService>) {
    const GOODBYE: std::time::Duration = std::time::Duration::from_millis(700);
    service.closing.store(true, Ordering::Relaxed);
    prepare_cancel(service);
    convert::stop(service);
    discover_stop(service);
    let (_, task) = end_session(service);
    if let Some(task) = task {
        crate::net_runtime::block_on(async {
            let _ = tokio::time::timeout(GOODBYE, task).await;
        });
    }
    // The server has let go of what it served: a delete owed since may go through now.
    retry_forgotten(service);
}

// ---- Prepare: remux / audio-transcode into a Cast-ready MP4 ----------------
//
// The commands; what they run is in prepare.rs.

fn made(out: &std::path::Path) -> bool {
    out.is_file() && out.metadata().map(|m| m.len() > 0).unwrap_or(false)
}

/// The cache probe, separated from `prepare` so the frontend can skip the
/// "preparing…" popup entirely for a variant that already exists: a progress
/// popup for work that takes no time reads as a glitch when it flashes and as
/// a hang when anything delays its replacement.
pub fn prepare_cached(
    service: &Arc<CastService>,
    path: String,
    audio_index: i64,
    transcode_audio: bool,
    sound: Option<SoundOut>,
) -> Option<String> {
    let src = PathBuf::from(&path);
    let meta = src.metadata().ok()?;
    let sound = match sound {
        Some(sound) => Some(resolve_sound(sound, &sound_caps(&ffmpeg_bin()?))),
        None => None,
    };
    let out = service
        .copies_dir(crate::thumbs::is_private(&path))
        .join(prepared_name(&src, &meta, audio_index, transcode_audio, sound.as_ref()));
    // Wanted again before it is looked at: an owed delete retried meanwhile is not made after this.
    service.unforget(&out);
    made(&out).then(|| out.to_string_lossy().into_owned())
}

/// The prepared copy's file name in the cache: a sound copy under its own key and container, the
/// picture's MP4 under the rung's.
fn prepared_name(
    src: &std::path::Path,
    meta: &std::fs::Metadata,
    audio_index: i64,
    transcode_audio: bool,
    sound: Option<&SoundOut>,
) -> String {
    match sound {
        Some(sound) => format!("{}.{}", sound_key(src, meta, audio_index, sound), sound.ext),
        None => format!("{}.mp4", prepare_key(src, meta, audio_index, transcode_audio)),
    }
}

#[derive(serde::Deserialize)]
pub struct PrepareArgs {
    pub path: String,
    pub audio_index: i64,
    pub transcode_audio: bool,
    #[serde(default)]
    pub channels: i64,
    #[serde(default)]
    pub hevc_tag: bool,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub cap_bytes: f64,
    /// HLS only: fMP4 segments instead of TS.
    #[serde(default)]
    pub fmp4: bool,
    /// A sound file's copy (`SoundOut`), in place of the MP4 with a picture.
    #[serde(default)]
    pub sound: Option<SoundOut>,
}

/// A partial file of its own for each prepare run. Two runs of one copy (the same file asked for
/// twice) shared `<key>.part`: the second ffmpeg opened it before it displaced the first, and the
/// first, canceled, deleted the second's file — whose rename then failed (macOS) once it finished.
/// Each run now removes only its own partial file; the copy's name is still the key's.
fn partial_path(dir: &std::path::Path, key: &str) -> PathBuf {
    static RUN: AtomicU64 = AtomicU64::new(0);
    dir.join(format!("{key}.{}.part", RUN.fetch_add(1, Ordering::Relaxed)))
}

pub async fn prepare(service: &Arc<CastService>, a: PrepareArgs) -> Result<String, String> {
    let generation = claim_prepare(service);
    let src = PathBuf::from(&a.path);
    let meta = src.metadata().map_err(|e| format!("{e}"))?;
    let dir = service.copies_dir(crate::thumbs::is_private(&a.path));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let ffmpeg = ffmpeg_bin().ok_or("no ffmpeg binary")?;
    let sound = a.sound.clone().map(|sound| resolve_sound(sound, &sound_caps(&ffmpeg)));
    let name = prepared_name(&src, &meta, a.audio_index, a.transcode_audio, sound.as_ref());
    let out = dir.join(&name);
    service.unforget(&out);
    if made(&out) {
        return Ok(out.to_string_lossy().into_owned());
    }
    // A name of its own for each run: a run that a newer one displaced cleans up its own partial
    // file, never the newer one's under the same key.
    let stem = name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(&name);
    let tmp = partial_path(&dir, stem);

    let service = service.clone();
    let out_result = out.clone();
    crate::net_runtime::spawn_blocking(move || {
        let cap = a.cap_bytes.max(0.0) as u64;
        match &sound {
            Some(sound) => {
                run_sound_prepare(&service, &ffmpeg, &src, &tmp, &out_result, a.audio_index, sound, a.duration, cap, generation)
            }
            None => run_prepare(
                &service, &ffmpeg, &src, &tmp, &out_result,
                a.audio_index, a.transcode_audio, a.channels, a.hevc_tag, a.duration, cap, generation,
            ),
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(out.to_string_lossy().into_owned())
}

#[derive(serde::Deserialize)]
pub struct TracksArgs {
    pub path: String,
    #[serde(default)]
    pub audio: Vec<TrackSource>,
    #[serde(default)]
    pub subs: Vec<TrackSource>,
    #[serde(default)]
    pub hevc_tag: bool,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub cap_bytes: f64,
    #[serde(default)]
    pub probe: bool,
}

/// A copy with exactly the tracks asked for: the video stream-copied, the
/// audio tracks in the order given (each copied, or E-AC-3 where the receiver
/// lacks the codec), the first flagged default, and any text subtitle tracks as
/// `mov_text`. External files (a dub from the release's own folders, a
/// subtitle file) are extra inputs. It is AirPlay's copy, which asks for one
/// audio track and no subtitles; ported with the rest of the prepare because
/// it is the same ffmpeg invocation and the same cache.
///
/// `probe` answers only from the cache: `Some` if this exact copy exists.
pub async fn prepare_tracks(service: &Arc<CastService>, a: TracksArgs) -> Result<Option<String>, String> {
    // A probe only looks, and replaces nothing. Anything else is the viewer's newest pick, cached or
    // not, and claims the prepare first, before the disk is read: an older prepare still encoding
    // stops rather than runs on unused, and one still reading starts nothing after this.
    let generation = (!a.probe).then(|| claim_prepare(service));
    let src = PathBuf::from(&a.path);
    let meta = src.metadata().map_err(|e| format!("{e}"))?;
    // Private when the film is, or any file a track comes from.
    let private = std::iter::once(a.path.as_str())
        .chain(a.audio.iter().chain(&a.subs).filter_map(|t| t.file.as_deref()))
        .any(crate::thumbs::is_private);
    let dir = service.copies_dir(private);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let key = tracks_key(&src, &meta, &a.audio, &a.subs, a.hevc_tag);
    let out = dir.join(format!("{key}.mp4"));
    service.unforget(&out);
    let Some(generation) = generation else {
        return Ok(made(&out).then(|| out.to_string_lossy().into_owned()));
    };
    if made(&out) {
        return Ok(Some(out.to_string_lossy().into_owned()));
    }
    let ffmpeg = ffmpeg_bin().ok_or("no ffmpeg binary")?;
    let tmp = partial_path(&dir, &key);
    let cmd = tracks_command(&ffmpeg, &src, &tmp, &a.audio, &a.subs, a.hevc_tag);
    let service = service.clone();
    let out_result = out.clone();
    let (duration, cap) = (a.duration, a.cap_bytes.max(0.0) as u64);
    crate::net_runtime::spawn_blocking(move || {
        if let Err(e) = run_ffmpeg_job(&service, cmd, duration, generation) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        std::fs::rename(&tmp, &out_result).map_err(|e| format!("{e}"))?;
        prune_cast_cache(out_result.parent().unwrap_or(std::path::Path::new(".")), &out_result, cap);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(out.to_string_lossy().into_owned()))
}

#[derive(serde::Deserialize)]
pub struct DlnaSoundArgs {
    pub path: String,
    /// The sound codecs (FFmpeg's names) the renderer is not known to decode.
    pub codecs: Vec<String>,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub cap_bytes: f64,
}

/// A DLNA renderer's copy of the film with the sound it cannot decode re-encoded (prepare.rs, "A
/// DLNA renderer's copy"), or `None` when no track of the file needs it — the original goes then.
/// A copy is the size of the film, so the disk is asked first (`no_space`).
pub async fn dlna_sound_copy(service: &Arc<CastService>, a: DlnaSoundArgs) -> Result<Option<String>, String> {
    let generation = claim_prepare(service);
    let src = PathBuf::from(&a.path);
    let meta = src.metadata().map_err(|e| format!("{e}"))?;
    let probe_src = src.clone();
    let codecs = a.codecs.clone();
    let plan = crate::net_runtime::spawn_blocking(move || dlna_sound_plan(&probe_src, &codecs))
        .await
        .map_err(|e| e.to_string())??;
    if prepare_generation(service) != generation {
        return Err("canceled".into());
    }
    if plan.encode.is_empty() {
        return Ok(None);
    }
    let dir = service.copies_dir(crate::thumbs::is_private(&a.path));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let key = {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        "dlna-sound-v1".hash(&mut h);
        prepare_key(&src, &meta, -1, false).hash(&mut h);
        plan.hash(&mut h);
        format!("d{:015x}", h.finish() >> 4)
    };
    let out = dir.join(format!("{key}.mkv"));
    service.unforget(&out);
    if made(&out) {
        return Ok(Some(out.to_string_lossy().into_owned()));
    }
    // The older copies the cap would give way to after this one are given way to first, when the
    // disk is short only by them.
    let need = meta.len().saturating_add(convert::DISK_SPARE);
    let cap = a.cap_bytes.max(0.0) as u64;
    if convert::free_bytes(&dir).is_some_and(|free| free < need) {
        prune_cast_cache(&dir, &out, cap.saturating_sub(meta.len()));
        if convert::free_bytes(&dir).is_some_and(|free| free < need) {
            return Err("no_space".into());
        }
    }
    let ffmpeg = ffmpeg_bin().ok_or("no ffmpeg binary")?;
    let tmp = partial_path(&dir, &key);
    let mut cmd = ffmpeg_command(&ffmpeg);
    cmd.args(dlna_sound_args(&src.to_string_lossy(), &tmp.to_string_lossy(), &plan));
    let service = service.clone();
    let out_result = out.clone();
    let duration = a.duration;
    crate::net_runtime::spawn_blocking(move || {
        if let Err(e) = run_ffmpeg_job(&service, cmd, duration, generation) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        std::fs::rename(&tmp, &out_result).map_err(|e| format!("{e}"))?;
        prune_cast_cache(out_result.parent().unwrap_or(std::path::Path::new(".")), &out_result, cap);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(out.to_string_lossy().into_owned()))
}

/// The address a registration is fetched at, without its name: a test's way to ask the server
/// what a session that does not report its URL registered.
#[cfg(test)]
pub(crate) fn served_url_for_tests(service: &Arc<CastService>) -> Option<String> {
    let inner = service.lock();
    let server = inner.server.as_ref()?;
    server.url_of_registration()
}

/// What the LAN server is answering for right now, for a sweep outside this module (AirPlay's).
pub(crate) fn served_path(service: &Arc<CastService>) -> Option<PathBuf> {
    served(service)
}

/// What the LAN server is answering for right now (a file, or a session directory), so a sweep of
/// leftovers never takes the one being played.
fn served(service: &Arc<CastService>) -> Option<PathBuf> {
    let inner = service.lock();
    let server = inner.server.as_ref()?;
    let reg = server.shared.reg.lock().unwrap_or_else(|p| p.into_inner());
    reg.as_ref().map(|r| r.path.clone())
}

/// Generate a complete HLS rendition of the file: a VOD playlist plus
/// keyframe-cut segments, video stream-copied, audio per the usual rung.
///
/// **Everything is generated before the LOAD**: at stream-copy speed that is
/// the same seconds the MP4 prepare takes — because a playlist ffmpeg wrote to
/// the end is accurate (real segment durations, ENDLIST present) and the
/// receiver-compatibility questions (E-AC-3-in-HLS, HEVC-in-fMP4) get a clean
/// test with no synthetic-playlist noise in the way. Serving while generating
/// is the on-the-fly step, and it comes after the TV proves it plays our HLS
/// at all (casting.md, the HLS analysis).
///
/// The session directory is transient by contract: removed at disconnect (or
/// when a track switch replaces it), and leftovers from crashed runs are swept
/// here — skipping whatever directory is currently being served.
pub async fn hls_prepare(service: &Arc<CastService>, a: PrepareArgs) -> Result<String, String> {
    let PrepareArgs { path, audio_index, transcode_audio, channels, fmp4, duration, .. } = a;
    let generation = claim_prepare(service);
    let src = PathBuf::from(&path);
    if !src.is_file() {
        return Err("no such file".into());
    }
    let base = service.cache_dir().join(HLS_DIR);
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;

    // Sweep leaked sessions — but never the directory a live cast is serving
    // from (a track switch prepares the next rendition while the old one still
    // feeds the TV), nor a running conversion's (a DLNA one is served as the file
    // inside its directory).
    {
        let _dirs = service.dirs.lock().unwrap_or_else(|p| p.into_inner());
        let keep = convert::in_use(service);
        if let Ok(entries) = std::fs::read_dir(&base) {
            for entry in entries.flatten() {
                if !keep.contains(&entry.path()) {
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
    }

    let dir = base.join(format!("{:016x}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ffmpeg = ffmpeg_bin().ok_or("no ffmpeg binary")?;
    let playlist = dir.join("index.m3u8");

    let service = service.clone();
    let playlist_result = playlist.clone();
    crate::net_runtime::spawn_blocking(move || {
        let mut cmd = ffmpeg_command(&ffmpeg);
        cmd.arg("-y")
            .args(["-hide_banner", "-loglevel", "error", "-nostats"])
            .args(["-progress", "pipe:1"])
            .arg("-i")
            .arg(&src)
            .args(["-map", "0:v:0"])
            .args(["-map", &prepare::audio_map(audio_index)])
            .args(["-c:v", "copy"]);
        // **The audio ladder is a property of the transport, not of the file.**
        // The progressive path passes E-AC-3 through to the TV's own decoder
        // and 5.1 comes out; HLS goes through the receiver's browser pipeline,
        // and this one takes AAC stereo and nothing else — measured on the real
        // TV, one rendition per cell: E-AC-3 refused in TS and in fMP4 and
        // refused again from a master playlist's CODECS, AC-3 refused, and AAC
        // 5.1 accepted and then *killed the receiver app* a few segments in.
        // So HLS always transcodes, and it says so in the settings hint: the
        // mode costs surround. `transcode_audio` describes the progressive
        // rung and is deliberately not consulted here.
        let _ = transcode_audio;
        cmd.args(["-c:a", "aac", "-b:a", "192k"]);
        if channels == 6 {
            // **A plain `-ac 2` throws the LFE away**, and on a soundbar that
            // is the most audible thing about the fold-down: measured on the
            // rotating-tone file, the LFE second reads −13.9 dB in the source
            // and **−90.3 dB** after ffmpeg's own downmix — not attenuated,
            // gone. (Which is the standard Dolby downmix behavior, and the
            // right call for broadcast, where LFE is +10 dB in band and would
            // overload; here it just means an action scene loses its bass.)
            // `lfe_mix_level` on the resampler does not change it — measured,
            // no effect at all — so the matrix is written out by hand.
            // Coefficients are the ITU downmix normalized by 1/(1+2·0.707) so
            // nothing clips (measured peak −12.1 dB against −10.9 dB before),
            // with LFE carried at the same weight as center and surround: the
            // LFE second comes back at −16.8 dB, in line with its neighbours.
            // Written in channel *indices* rather than names on purpose — 5.1
            // and 5.1(side) share the order FL FR FC LFE S/BL S/BR, and a
            // named formula would fail on whichever of the two it was not
            // written for. Anything else (stereo already, or 7.1) takes the
            // stock downmix.
            cmd.args([
                "-af",
                "pan=stereo|c0=0.4142*c0+0.2929*c2+0.2929*c4+0.2929*c3\
                 |c1=0.4142*c1+0.2929*c2+0.2929*c5+0.2929*c3",
            ]);
        } else {
            cmd.args(["-ac", "2"]);
        }
        cmd.args(["-f", "hls"])
            .args(["-hls_time", "4"])
            .args(["-hls_playlist_type", "vod"])
            .args(["-hls_flags", "independent_segments"]);
        if fmp4 {
            // HEVC is out of spec in TS segments; fMP4 is its HLS home. And the
            // MP4 path's `hvc1` tag is needed here for the same reason it is
            // needed there — measured: without it ffmpeg writes `hev1` into
            // init.mp4 (parameter sets in-band), which the receiver refuses
            // with "could not open this file". fMP4 is only ever chosen for
            // HEVC (`hlsVariant`), so the tag needs no codec test of its own.
            cmd.args(["-tag:v", "hvc1"]);
            cmd.args(["-hls_segment_type", "fmp4"])
                .args(["-hls_fmp4_init_filename", "init.mp4"]);
            cmd.arg("-hls_segment_filename")
                .arg(dir.join("seg%05d.m4s"));
        } else {
            cmd.arg("-hls_segment_filename")
                .arg(dir.join("seg%05d.ts"));
        }
        cmd.arg(&playlist);

        let result = run_ffmpeg_job(&service, cmd, duration, generation);
        if result.is_err() {
            let _ = std::fs::remove_dir_all(&dir);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(playlist_result.to_string_lossy().into_owned())
}

/// Bytes the cast cache holds (prepared MP4s and any HLS session dirs),
/// measured from disk: no record of ours to trust.
pub fn cache_size(service: &Arc<CastService>) -> u64 {
    dir_size(&service.cache_dir())
}

/// Delete everything the cast cache holds except what a live session is using.
/// Files the OS refuses to delete (still open by a serving stream) are simply
/// skipped: the LRU catches them later.
pub fn clear_cache(service: &Arc<CastService>) -> u64 {
    let dir = service.cache_dir();
    // The served file or directory, the directory a served file is in (a DLNA conversion's
    // stream), and the running conversion's — a conversion starting meanwhile waits for the sweep.
    let _dirs = service.dirs.lock().unwrap_or_else(|p| p.into_inner());
    let keep = convert::in_use(service);
    let mut freed = 0u64;
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        // The players' lock: deleting it would let the next start take another one and sweep.
        if keep.contains(&path) || entry.file_name() == INSTANCE_LOCK {
            continue;
        }
        if path.is_dir() {
            // The HLS dot-dir: clear its sessions, sparing the served one.
            if let Ok(sub) = std::fs::read_dir(&path) {
                for session in sub.flatten() {
                    let session = session.path();
                    if keep.contains(&session) {
                        continue;
                    }
                    let size = dir_size(&session);
                    let gone = if session.is_dir() { std::fs::remove_dir_all(&session) } else { std::fs::remove_file(&session) };
                    if gone.is_ok() {
                        freed += size;
                    }
                }
            }
        } else {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if std::fs::remove_file(&path).is_ok() {
                freed += size;
            }
        }
    }
    freed
}

/// The cancel generation a prepare asked for now belongs to (`CastService::cancels`).
pub(crate) fn prepare_generation(service: &Arc<CastService>) -> u64 {
    service.cancels.load(Ordering::SeqCst)
}

/// A prepare that replaces whatever came before it takes the generation for itself when it is asked
/// for, in one step: a prepare asked for earlier and still reading its file then starts nothing and
/// cannot displace this one's ffmpeg once that runs ("a second prepare ends the first", whichever
/// transport each is for), and two asked for at once never share a generation. An ffmpeg already
/// running for an older one is ended here too, not when this one parks its own: a claim that finds
/// its copy cached parks none.
pub(crate) fn claim_prepare(service: &Arc<CastService>) -> u64 {
    let generation = service.cancels.fetch_add(1, Ordering::SeqCst) + 1;
    end_parked(service);
    generation
}

pub fn prepare_cancel(service: &Arc<CastService>) {
    service.cancels.fetch_add(1, Ordering::SeqCst);
    end_parked(service);
}

/// Kill the parked ffmpeg, if any: its job, of an older generation, answers "canceled". One parked
/// after this sees the moved generation and ends itself (`run_ffmpeg_job`).
fn end_parked(service: &Arc<CastService>) {
    let child = service.prepare.lock().unwrap_or_else(|p| p.into_inner()).take();
    if let Some((_, mut child)) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Delete one prepared file: the privacy half of the cache, since a prepared copy
/// of a file under a private root must not outlive its cast session. The path
/// must be a file directly inside the cast cache, so this cannot be aimed at anything else:
/// compared after both are resolved, so `..` in the argument leads nowhere.
pub fn forget_prepared(service: &Arc<CastService>, path: String) -> Result<(), String> {
    let dir = service.cache_dir();
    let target = PathBuf::from(&path);
    // An AirPlay rendition the page cut and the receiver never took (a later pick overtook it, its
    // replace failed): a session directory of `airplay_hls`, directly under its root, never the one
    // being served. Nothing registers it, so nothing else would take it away at the end.
    if crate::airplay_hls::is_session_dir(&target) {
        let root = crate::airplay_hls::sessions_root(service).canonicalize();
        let parent = target.parent().and_then(|p| p.canonicalize().ok());
        return match (parent, root) {
            (Some(parent), Ok(root)) if parent == root => {
                let real = target.canonicalize().ok();
                if real.is_some() && real == served(service).and_then(|p| p.canonicalize().ok()) {
                    return Ok(());
                }
                delete_or_owe(service, &target);
                Ok(())
            }
            (None, _) | (_, Err(_)) => Ok(()),
            _ => Err("not a prepared file".into()),
        };
    }
    // A file, named: never a folder (the cache's own, `.private`) nor a path with `..` in it,
    // whose parent is the cache however far up the `..` leads.
    // Nor a dot-file: the cache's own (the players' `.instance` lock), never a copy, which are named
    // by their keys.
    let dotted = target.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'));
    if target.components().any(|c| matches!(c, std::path::Component::ParentDir)) || target.file_name().is_none() || target.is_dir() || dotted {
        return Err("not a prepared file".into());
    }
    // Directly inside the cache, or inside its private copies' folder.
    let parent = target.parent().and_then(|p| p.canonicalize().ok());
    let inside = match (&parent, dir.canonicalize()) {
        (Some(parent), Ok(dir)) => *parent == dir || *parent == dir.join(PRIVATE_DIR),
        // No such folder: nothing was prepared, so there is nothing to forget.
        _ => return if target.starts_with(&dir) && !path.contains("..") { Ok(()) } else { Err("not a prepared file".into()) },
    };
    if !inside {
        return Err("not a prepared file".into());
    }
    delete_or_owe(service, &target);
    Ok(())
}

/// Delete a copy the page let go of, or put it on the list of deletes still owed: the server may
/// hold the file open for a beat after a disconnect, and Windows refuses to delete an open file.
fn delete_or_owe(service: &Arc<CastService>, target: &std::path::Path) {
    // The list's lock from before the delete to the copy going on it: a prepare handing the same
    // copy out again (`unforget`) comes wholly before the delete or after the copy is owed.
    let mut owed = service.forgotten.lock().unwrap_or_else(|p| p.into_inner());
    let gone = if target.is_dir() { std::fs::remove_dir_all(target) } else { std::fs::remove_file(target) };
    match gone {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            // The error, never the path: a private copy's name is a key, but its folder is the user's.
            if crate::logs::verbose() {
                eprintln!("[cast] a prepared copy was not deleted ({e}); retried later");
            }
            if !owed.iter().any(|p| p == target) {
                owed.push(target.to_path_buf());
            }
        }
    }
}

/// The deletes still owed (`forget_prepared`), tried again: at the start of a cast and when the
/// player quits. A copy the LAN server answers for now is left for the next time; one that is gone
/// already, or goes now, leaves the list.
pub fn retry_forgotten(service: &Arc<CastService>) {
    // Held through the deletes: a prepare handing one of these copies out again (`unforget`, which
    // takes the same lock before it looks at the file) comes wholly before — the copy is no longer
    // owed and stays — or wholly after, and finds it gone and makes it again.
    let mut owed = service.forgotten.lock().unwrap_or_else(|p| p.into_inner());
    if owed.is_empty() {
        return;
    }
    let served = served(service);
    owed.retain(|path| {
        if served.as_ref() == Some(path) {
            return true;
        }
        let gone = if path.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) };
        matches!(gone, Err(e) if e.kind() != std::io::ErrorKind::NotFound)
    });
    if !owed.is_empty() && crate::logs::verbose() {
        eprintln!("[cast] {} prepared cop{} still not deleted", owed.len(), if owed.len() == 1 { "y" } else { "ies" });
    }
}

/// The file every player holds a shared lock on (`sweep_private`).
const INSTANCE_LOCK: &str = ".instance";

/// At start: the private copies' folder and the converted subtitles a previous run left are
/// deleted whole. Nothing is served yet, and no prepare has run.
///
/// **Only when no other player is running on the same cache.** Two processes can share it: a
/// development run beside the installed player, a second start the single instance does not catch
/// (`SK_SINGLE_INSTANCE=0`, `open -n`). Each holds a shared lock on `<cache>/cast/.instance` for its
/// life; a start first asks for the lock exclusively, and sweeps only when it gets it — nobody else
/// holds one. It keeps it exclusive through every sweep of the start, this one and the conversions'
/// that follows off the thread, and only then shares it (`share_instance_lock`): a player starting
/// meanwhile finds it held, does not sweep, and takes its own shared lock once the sweeps are done
/// (on a thread of its own, so its start does not wait). With another player live the sweep is left
/// to the next start that finds itself alone (that player's own copies are deleted at its own
/// sessions' ends). A lock the system cannot give at all (no such folder, a file system without
/// locks) sweeps, as before. What a sweep cannot delete is owed (`forgotten`), retried as any
/// refused delete is.
///
/// Returns whether it swept; if it did, the caller shares the lock when its last sweep is done.
pub(crate) fn sweep_private(service: &Arc<CastService>) -> bool {
    let dir = service.cache_dir();
    let _ = std::fs::create_dir_all(&dir);
    let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(INSTANCE_LOCK));
    let alone = match &lock {
        Ok(file) => match file.try_lock() {
            Ok(()) => true,
            Err(std::fs::TryLockError::WouldBlock) => false,
            Err(std::fs::TryLockError::Error(_)) => true,
        },
        Err(_) => true,
    };
    if alone {
        for leftover in [PRIVATE_DIR, CAPTION_DIR] {
            let path = dir.join(leftover);
            match std::fs::remove_dir_all(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    eprintln!("[cast] the copies a previous run left were not all deleted: {e}");
                    // What is left is owed, file by file, and retried with the rest.
                    let left: Vec<PathBuf> =
                        std::fs::read_dir(&path).map(|d| d.flatten().map(|e| e.path()).collect()).unwrap_or_default();
                    service.forgotten.lock().unwrap_or_else(|p| p.into_inner()).extend(left);
                }
            }
        }
    } else if crate::logs::verbose() {
        eprintln!("[cast] another player uses the cast cache: its private copies are left to it");
    }
    let Ok(file) = lock else { return alone };
    if alone {
        // Still exclusive: the caller shares it once the conversions are swept too.
        *service.instance.lock().unwrap_or_else(|p| p.into_inner()) = Some(file);
        return alone;
    }
    // Shared from here on, so the next start sees this player as live — at once, or after the
    // start that holds it exclusively has finished sweeping.
    match file.try_lock_shared() {
        Ok(()) | Err(std::fs::TryLockError::Error(_)) => {
            *service.instance.lock().unwrap_or_else(|p| p.into_inner()) = Some(file);
        }
        Err(std::fs::TryLockError::WouldBlock) => {
            let service = service.clone();
            std::thread::spawn(move || {
                let _ = file.lock_shared();
                *service.instance.lock().unwrap_or_else(|p| p.into_inner()) = Some(file);
            });
        }
    }
    alone
}

/// The start's sweeps are done: the exclusive lock `sweep_private` took becomes this player's shared
/// one for the rest of its life. Not atomic (a lock cannot be turned into the other kind in place on
/// every system), so a start in the instant between finds the cache free — before this player has
/// served or prepared anything a sweep could take.
pub(crate) fn share_instance_lock(service: &CastService) {
    if let Some(file) = service.instance.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
        let _ = file.unlock();
        let _ = file.lock_shared();
    }
}

// ---- Tests -----------------------------------------------------------------

#[cfg(test)]
pub(crate) mod fake;
#[cfg(test)]
pub(crate) mod tests;
