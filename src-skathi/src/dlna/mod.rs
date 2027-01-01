//! DLNA/UPnP AV: the commands the page casts to a MediaRenderer with, plain functions over a service
//! (`service()` is the player's one; a test makes its own), called by `cast_module.rs`.
//!
//! A renderer is the television's own player, and `GetProtocolInfo` says what it takes. Everything is
//! written for the general renderer: the MIME spelling, the `Seek` unit and the control URLs are read
//! from what the device said, not assumed. There is no XML crate: a dozen leaf elements are wanted,
//! and [`xml`] handles the shapes vendors emit; if its string scanning ever needs a third special
//! case, take the dependency instead.

use std::net::IpAddr;
use std::time::Duration;

mod avtransport;
mod caption;
mod control;
mod description;
pub mod discovery;
mod metadata;
mod trust;
mod xml;

pub(crate) use control::{http, router_http};
// What `upnp.rs` (the router's port check) borrows: SSDP and the description's XML.
pub(crate) use description::absolute;
pub(crate) use discovery::{header, ssdp_sockets};
pub(crate) use xml::{chunks, tag};

use avtransport::{parse_hms, seek_to};
use caption::attach_subtitle;
use control::{protocol_info, soap, summarize_sink};
use description::describe;
use discovery::collect_renderers;
use metadata::{extension_of, media_duration, negotiate_mime};

pub(crate) const SSDP_ADDR: &str = "239.255.255.250:1900";
const AVTRANSPORT: &str = "urn:schemas-upnp-org:service:AVTransport:1";
const CONNECTION_MANAGER: &str = "urn:schemas-upnp-org:service:ConnectionManager:1";
const RENDERING_CONTROL: &str = "urn:schemas-upnp-org:service:RenderingControl:1";

// ---- The transport ---------------------------------------------------------
//
// The commands mirror cast/mod.rs (connect, load, status, control, disconnect) and report the same
// status shape, so the page keeps one store and one casting screen.

/// One renderer as the picker shows it, and as `dlna_connect` takes it back.
#[derive(serde::Serialize, serde::Deserialize, Clone, Default)]
pub struct DlnaDeviceInfo {
    pub id: String,
    pub name: String,
    pub model: String,
    pub ip: String,
    /// The SSDP `LOCATION` the description was read from, which the device check reads again; a control
    /// URL does not say it. Empty for a row that did not come from discovery.
    #[serde(default)]
    pub location: String,
    pub control_url: String,
    pub rendering_url: Option<String>,
    /// MIME types the renderer says it accepts.
    pub mimes: Vec<String>,
}

#[derive(Default)]
struct DlnaState {
    /// Same vocabulary as cast/castv2.rs: connecting | loading | playing | paused |
    /// buffering | ended | stopped | error.
    state: String,
    error: Option<String>,
    time: f64,
    reported_at: Option<std::time::Instant>,
    duration: f64,
    volume: f64,
    volume_known: bool,
    /// Whether a non-zero level was ever reported: see the poll for a perpetual zero.
    saw_volume: bool,
    /// Until when a just-sent command's optimistic state survives the renderer's lagging reports: the
    /// LG answers `Pause` and goes on saying `PLAYING` for a poll or two (after a load, `TRANSITIONING`
    /// for six).
    settle_until: Option<std::time::Instant>,
    /// Where a seek was aimed while the renderer was paused, and until when to trust that over its
    /// answer. Measured: a paused renderer keeps reporting the position from before the seek until
    /// playback resumes.
    seek_target: Option<(f64, std::time::Instant)>,
    /// Where the film is to begin, until the renderer is seen there (see [`StartAt`]).
    start_at: Option<StartAt>,
    /// Which `Seek` unit this renderer answered to, once one has (see [`seek_to`]).
    seek_unit: Option<&'static str>,
    /// Whether the renderer has reported `PLAYING` for this film. Until it has, `ERROR_OCCURRED` is a
    /// failed load; after, it is noise from a device that recovered.
    saw_playing: bool,
    /// Which film the state describes: a load counts it up, and a poll's answer about an earlier
    /// one (asked before the load reset the state) is not applied.
    media: u64,
    /// The mute this player last set and the renderer accepted. The poll does not ask `GetMute`, so
    /// this is what the status reports.
    muted: bool,
}

/// The place a load asked for. A renderer still opening the file may answer that `Seek` with success
/// and begin at zero all the same (seen on a Hisense), so it is checked against the position
/// reported while playing, and asked again. Until it is settled the status keeps the place asked for,
/// or an end in between would hand the start of the film back.
struct StartAt {
    target: f64,
    /// The last position reported.
    last: f64,
    /// Reports of `PLAYING` before the target that had moved on: a film that plays from the wrong
    /// place.
    short: u32,
    /// Those that had not: a film still opening or buffering, or a renderer whose position is always
    /// zero.
    still: u32,
}

/// Moving reports of `PLAYING` short of the target before the first repeated `Seek`: one may be from before
/// a seek that worked.
const START_FIRST: u32 = 2;
/// Moving reports between repeats: a renderer buffering at the new place goes on reporting the old one.
const START_EVERY: u32 = 4;
/// Moving reports after which the renderer's own position is taken: five repeats, some twenty
/// seconds.
const START_GIVE_UP: u32 = 22;
/// The same for reports that do not move, some sixty seconds: a large file is slow to open.
const START_STILL: u32 = 66;
/// A position this little before the target is the target: a renderer seeks to a keyframe.
const START_SLACK: f64 = 15.0;

/// What a position reported while a start is pending means.
#[derive(Debug, PartialEq, Eq)]
enum Start {
    /// The renderer is there, or was asked often enough: its position is the film's.
    Settled,
    /// Not there: the report is not shown.
    Pending,
    /// Not there, and the `Seek` is due again.
    Again,
}

impl StartAt {
    fn new(position: f64) -> Option<Self> {
        (position > 1.0).then(|| Self::at(position))
    }

    fn at(target: f64) -> Self {
        Self { target, last: 0.0, short: 0, still: 0 }
    }

    fn report(&mut self, time: f64, playing: bool) -> Start {
        // For a target inside the slack, only a position after zero says that the seek took.
        if time >= (self.target - START_SLACK).max(self.target / 2.0) {
            return Start::Settled;
        }
        // A renderer that is not playing refuses a seek or drops it.
        if !playing {
            return Start::Pending;
        }
        let moved = time > self.last;
        self.last = time;
        if !moved {
            self.still += 1;
            return if self.still >= START_STILL { Start::Settled } else { Start::Pending };
        }
        self.short += 1;
        if self.short >= START_GIVE_UP {
            Start::Settled
        } else if self.short >= START_FIRST && (self.short - START_FIRST).is_multiple_of(START_EVERY) {
            Start::Again
        } else {
            Start::Pending
        }
    }
}

/// How long an optimistic state outranks the renderer's own report: over the measured lag, and
/// short enough that a command it ignored shows as one flicker.
const SETTLE: Duration = Duration::from_millis(2500);

/// How close to the duration counts as "the film finished" rather than "someone pressed stop": the
/// reported position lags the end.
const END_SLACK: f64 = 8.0;

/// The position a `GetPositionInfo` answer gives: `RelTime`, else `AbsTime` (see the poll).
fn position_of(pos: &str) -> Option<f64> {
    tag(pos, "RelTime").and_then(parse_hms).or_else(|| tag(pos, "AbsTime").and_then(parse_hms))
}

/// [`END_SLACK`] for a film of this length: never more than a quarter of it, so a stop early in a
/// short clip is still a stop.
fn end_slack(duration: f64) -> f64 {
    END_SLACK.min(duration / 4.0)
}

/// How long a paused seek's target outranks the renderer's own position: enough to study the frame,
/// bounded so a renderer that never catches up cannot freeze the knob.
const PAUSED_SEEK_HOLD: Duration = Duration::from_secs(120);

/// How long to keep asking a renderer to start before calling the load failed. Well inside the
/// page's own "fetched and never played" timeout, which judges a television that is preparing.
const PLAY_BUDGET: Duration = Duration::from_secs(12);

/// Between `Play` attempts: a renderer still bringing its player up refuses at once.
const PLAY_RETRY: Duration = Duration::from_millis(1200);

/// The turns seeks take on one renderer.
#[derive(Default)]
struct Seeks {
    /// One on the wire at a time: the viewer's waits for a repeated start (`StartAt`) under way, so
    /// the renderer gets it last. A load takes it to begin, so a seek of the film before is over by
    /// then.
    turn: tokio::sync::Mutex<()>,
    /// The number of the newest one asked for, a load counting as one: an older one still waiting is
    /// dropped, or a held key would queue a television's timeouts.
    asked: std::sync::atomic::AtomicU64,
}

impl Seeks {
    fn ask(&self) -> u64 {
        self.asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
    }

    fn newest(&self, ticket: u64) -> bool {
        self.asked.load(std::sync::atomic::Ordering::SeqCst) == ticket
    }
}

/// A renderer that has not answered for this long, over this many polls, is gone (switched off, off
/// the network): the session ends, or it would hold this machine awake for nothing.
const LOST_AFTER: Duration = Duration::from_secs(60);
const LOST_POLLS: u32 = 3;

struct DlnaSession {
    device: DlnaDeviceInfo,
    state: Arc<Mutex<DlnaState>>,
    poll: crate::net_runtime::JoinHandle<()>,
    /// One mute at a time, from the optimistic value to the renderer's answer and the rollback: two
    /// overlapping presses would each capture the other's unconfirmed value and roll back to it.
    mute: Arc<tokio::sync::Mutex<()>>,
    seeks: Arc<Seeks>,
}

/// The list a search fills as it goes.
type Live = Arc<Mutex<Vec<DlnaDeviceInfo>>>;

#[derive(Default)]
struct DlnaInner {
    /// Only while the picker is open, like the mDNS browse.
    discovery: Option<(crate::net_runtime::JoinHandle<()>, Live)>,
    session: Option<DlnaSession>,
}

#[derive(Default)]
pub struct DlnaService {
    inner: Mutex<DlnaInner>,
    /// The number of the newest load, taken when a load is asked for (`begin_load`): an older load
    /// still talking to the renderer sends no further command once a newer one exists.
    loads: std::sync::atomic::AtomicU64,
    /// One load talks to the renderer at a time: a newer one waits for the older one to see it is
    /// superseded, so their `Stop`, `SetAVTransportURI` and `Play` never interleave.
    loading: tokio::sync::Mutex<()>,
}

/// What a load that a newer one replaced answers.
pub const SUPERSEDED: &str = "superseded";

impl DlnaService {
    /// A load begins: it supersedes every older one.
    fn begin_load(&self) -> u64 {
        self.loads.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
    }

    /// A load's turn: taken before it registers anything with the LAN server and held to its end, so
    /// an older load still running never replaces the file, the stream or the subtitle a newer one
    /// registered. `None` when a newer load was asked for while this one waited.
    async fn begin_turn(&self, ticket: u64) -> Option<tokio::sync::MutexGuard<'_, ()>> {
        let turn = self.loading.lock().await;
        self.newest_load(ticket).then_some(turn)
    }

    /// Whether load `ticket` is still the newest.
    pub(super) fn newest_load(&self, ticket: u64) -> bool {
        self.loads.load(std::sync::atomic::Ordering::SeqCst) == ticket
    }
}

/// The player's one service.
pub fn service() -> &'static Arc<DlnaService> {
    static SERVICE: std::sync::OnceLock<Arc<DlnaService>> = std::sync::OnceLock::new();
    SERVICE.get_or_init(Default::default)
}

use std::sync::{Arc, Mutex};

/// Claim a state now and hold it against the renderer's lagging reports; returns what it was, so a
/// refused command can put it back.
fn arm(state: &Arc<Mutex<DlnaState>>, next: &str) -> String {
    let mut guard = state.lock().unwrap_or_else(|p| p.into_inner());
    let previous = guard.state.clone();
    guard.state = next.to_string();
    guard.settle_until = Some(std::time::Instant::now() + SETTLE);
    previous
}

fn set_state(state: &Arc<Mutex<DlnaState>>, f: impl FnOnce(&mut DlnaState)) {
    let mut guard = state.lock().unwrap_or_else(|p| p.into_inner());
    f(&mut guard);
}

pub fn discover_start(service: &Arc<DlnaService>, hints: Vec<String>) -> Result<(), String> {
    // A device list from a file (cast/mod.rs): nothing is searched for.
    if crate::cast::listed_devices().is_some() {
        return Ok(());
    }
    let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    if inner.discovery.is_some() {
        return Ok(());
    }
    let hints = crate::lan_sweep::parse_hints(&hints);
    let list: Arc<Mutex<Vec<DlnaDeviceInfo>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = list.clone();
    // Searched again and again: SSDP replies are UDP, and a device may miss an M-SEARCH. The round's
    // whole list replaces the shown one, which is how a renderer that left goes; an empty round
    // does so only after another, since one search may lose every datagram.
    let task = crate::net_runtime::spawn(async move {
        let mut empty_before = false;
        loop {
            let found = collect_renderers(Duration::from_secs(3), &hints, &sink).await;
            let empty = found.is_empty();
            if !empty || empty_before {
                *sink.lock().unwrap_or_else(|p| p.into_inner()) = found;
            }
            empty_before = empty;
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    inner.discovery = Some((task, list));
    Ok(())
}

pub fn discover_stop(service: &Arc<DlnaService>) {
    let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    if let Some((task, _)) = inner.discovery.take() {
        task.abort();
    }
}

pub fn devices(service: &Arc<DlnaService>) -> Vec<DlnaDeviceInfo> {
    if let Some(listed) = crate::cast::listed_devices() {
        return serde_json::from_value(listed["dlna"].clone()).unwrap_or_default();
    }
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    inner
        .discovery
        .as_ref()
        .map(|(_, list)| list.lock().unwrap_or_else(|p| p.into_inner()).clone())
        .unwrap_or_default()
}

/// Same shape as `CastStatus`: the page reads one store whichever transport is live.
#[derive(serde::Serialize, Default)]
pub struct DlnaStatus {
    pub state: String,
    pub error: Option<String>,
    pub time: f64,
    /// The last position the television itself gave; `time` runs on from it.
    pub reported: f64,
    /// How long ago it gave it, in ms; none before the first.
    pub reported_ago: Option<f64>,
    pub duration: f64,
    pub volume: f64,
    pub muted: bool,
    pub volume_known: bool,
    pub volume_fixed: bool,
    pub fetches: u64,
    pub device: Option<String>,
}

pub fn connect(service: &Arc<DlnaService>, device: DlnaDeviceInfo) -> Result<(), String> {
    let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(old) = inner.session.take() {
        old.poll.abort();
    }
    let state = Arc::new(Mutex::new(DlnaState {
        state: "connecting".into(),
        volume: 1.0,
        ..Default::default()
    }));
    let poll_state = state.clone();
    let seeks: Arc<Seeks> = Arc::default();
    let poll_seeks = seeks.clone();
    let control = device.control_url.clone();
    let rendering = device.rendering_url.clone();
    // Polled rather than subscribed to: GENA eventing would mean running a callback HTTP server
    // for a position that arrives once a second either way.
    let poll = crate::net_runtime::spawn(async move {
        let client = http();
        let mut silent: Option<(std::time::Instant, u32)> = None;
        loop {
            tokio::time::sleep(Duration::from_millis(900)).await;
            let (loaded, media) = {
                let s = poll_state.lock().unwrap_or_else(|p| p.into_inner());
                // Not while a load runs: until it hands over (`buffering`), the renderer may still
                // hold the previous URI, and the load asks after the new one's start itself.
                (!matches!(s.state.as_str(), "connecting" | "loading" | "stopped" | "error"), s.media)
            };
            if !loaded {
                silent = None;
                continue;
            }
            let mut playing = false;
            let info = soap(client, &control, AVTRANSPORT, "GetTransportInfo", "").await;
            silent = match &info {
                Err(e) if !control::answered(e) => {
                    let (since, polls) = silent.unwrap_or((std::time::Instant::now(), 0));
                    Some((since, polls + 1))
                }
                _ => None,
            };
            if silent.is_some_and(|(since, polls)| polls >= LOST_POLLS && since.elapsed() >= LOST_AFTER) {
                eprintln!("[dlna] the renderer has not answered for {} s", LOST_AFTER.as_secs());
                set_state(&poll_state, |s| {
                    if s.media == media {
                        s.state = "error".into();
                        s.error = Some("unreachable".into());
                        s.settle_until = None;
                    }
                });
                continue;
            }
            if let Ok(info) = info {
                if crate::logs::verbose() {
                    eprintln!("[dlna] GetTransportInfo -> {}", info.replace('\n', " "));
                }
                let transport = tag(&info, "CurrentTransportState").unwrap_or("").to_string();
                // A renderer that gave up on the stream says so in `CurrentTransportStatus`, beside a
                // state of `STOPPED` or even `PLAYING`. Before the first `PLAYING` without the error
                // it is a load that died; afterwards, a device that stumbled and recovered.
                let failed = avtransport::errored(&info);
                playing = transport == "PLAYING" && !failed;
                // A stop is judged by where the film was, asked now: the last poll's position lags the
                // end, and the page acts on `stopped` the moment it is published. The later of the two
                // counts, since a renderer may report 0 once stopped. Its length comes from the same
                // answer, for a film whose length was not known.
                let (at_stop, length_at_stop) = if matches!(transport.as_str(), "STOPPED" | "NO_MEDIA_PRESENT") {
                    match soap(client, &control, AVTRANSPORT, "GetPositionInfo", "").await {
                        Ok(p) => (position_of(&p), tag(&p, "TrackDuration").and_then(parse_hms).filter(|d| *d > 0.0)),
                        Err(_) => (None, None),
                    }
                } else {
                    (None, None)
                };
                set_state(&poll_state, |s| {
                    if s.media != media {
                        return;
                    }
                    if failed && !s.saw_playing {
                        s.state = "error".into();
                        s.error = Some("load_failed".into());
                        s.settle_until = None;
                        return;
                    }
                    if playing {
                        s.saw_playing = true;
                    }
                    if s.settle_until.map(|t| t > std::time::Instant::now()).unwrap_or(false) {
                        return;
                    }
                    s.settle_until = None;
                    s.state = match transport.as_str() {
                        "PLAYING" => "playing".into(),
                        "PAUSED_PLAYBACK" | "PAUSED_RECORDING" => "paused".into(),
                        "TRANSITIONING" => "buffering".into(),
                        // "Finished" and "stopped from the TV" arrive as one state and must not stay one,
                        // or a stop on the remote would start the next episode. The position decides.
                        "STOPPED" | "NO_MEDIA_PRESENT" => {
                            if s.duration <= 0.0 {
                                s.duration = length_at_stop.unwrap_or(0.0);
                            }
                            // A start still pending is a place asked for, not one the film was at.
                            let shown = if s.start_at.is_some() { 0.0 } else { s.time };
                            let last = shown.max(at_stop.unwrap_or(0.0));
                            let finished = s.duration > 0.0 && last >= s.duration - end_slack(s.duration);
                            if finished { "ended".into() } else { "stopped".into() }
                        }
                        _ => s.state.clone(),
                    };
                });
            }
            if let Ok(pos) = soap(client, &control, AVTRANSPORT, "GetPositionInfo", "").await {
                // `RelTime` is optional: many renderers answer it `NOT_IMPLEMENTED`, and `AbsTime`
                // carries the same number on a single-track stream.
                let time = position_of(&pos);
                let dur = tag(&pos, "TrackDuration").and_then(parse_hms);
                let mut seek_again = None;
                set_state(&poll_state, |s| {
                    if s.media != media {
                        return;
                    }
                    if let Some(t) = time {
                        // A pending paused seek outranks a report that has not caught up with it, until one
                        // lands near the target or the deadline passes.
                        let stale = match s.seek_target {
                            Some((target, until)) => {
                                if (t - target).abs() < 3.0 || std::time::Instant::now() > until {
                                    s.seek_target = None;
                                    false
                                } else {
                                    true
                                }
                            }
                            None => false,
                        };
                        let starting = match s.start_at.as_mut().map(|at| (at.target, at.report(t, playing))) {
                            Some((target, Start::Again)) => {
                                seek_again = Some(target);
                                true
                            }
                            Some((_, Start::Pending)) => true,
                            Some((_, Start::Settled)) => {
                                s.start_at = None;
                                false
                            }
                            None => false,
                        };
                        if !stale && !starting {
                            s.time = t;
                            s.reported_at = Some(std::time::Instant::now());
                        }
                    }
                    if let Some(d) = dur {
                        if d > 0.0 {
                            s.duration = d;
                        }
                    }
                });
                if let Some(target) = seek_again {
                    let _one_at_a_time = poll_seeks.turn.lock().await;
                    // The viewer's seek or another load replaced the start while this waited.
                    let due = {
                        let s = poll_state.lock().unwrap_or_else(|p| p.into_inner());
                        s.media == media && s.start_at.as_ref().is_some_and(|at| at.target == target)
                    };
                    if !due {
                        continue;
                    }
                    eprintln!("[dlna] the renderer plays from {:.0} s, not from {target:.0} s: Seek again", time.unwrap_or(0.0));
                    let _ = seek_to(client, &control, &poll_state, target).await;
                }
            }
            if let Some(rc) = &rendering {
                // A renderer having RenderingControl does not mean it lets us use it: the LG answers
                // `GetVolume` with UPnP 606 "Action not authorized". A failure marks the volume
                // unknown, which disables the slider and sends keys and wheel to the "volume lives on
                // the TV's own remote" message.
                let args = "<Channel>Master</Channel>";
                let reading = match soap(client, rc, RENDERING_CONTROL, "GetVolume", args).await {
                    Ok(v) => {
                        if crate::logs::verbose() {
                            eprintln!("[dlna] GetVolume -> {}", v.replace('\n', " "));
                        }
                        tag(&v, "CurrentVolume").and_then(|s| s.parse::<f64>().ok())
                    }
                    Err(e) => {
                        if crate::logs::verbose() {
                            eprintln!("[dlna] {e}");
                        }
                        None
                    }
                };
                // Zero from a television that is audibly not silent is not a volume: the LG was also
                // measured answering 200 with `CurrentVolume` 0 while playing at almost full. So a
                // level is trusted once a non-zero one has been seen; otherwise the slider would move
                // and do nothing, or jump the room to full.
                set_state(&poll_state, |s| match reading {
                    Some(level) => {
                        if level > 0.0 {
                            s.saw_volume = true;
                        }
                        s.volume = (level / 100.0).clamp(0.0, 1.0);
                        s.volume_known = s.saw_volume;
                    }
                    None => s.volume_known = false,
                });
            }
        }
    });
    inner.session = Some(DlnaSession { device, state, poll, mute: Arc::default(), seeks });
    Ok(())
}

pub async fn load(
    service: &Arc<DlnaService>,
    cast_service: &Arc<crate::cast::CastService>,
    path: String,
    position: f64,
    title: Option<String>,
    hidden: bool,
    subtitle: Option<String>,
) -> Result<String, String> {
    // Taken before anything is registered: a newer load from here on replaces the served file, and
    // this one sends the renderer nothing more.
    let ticket = service.begin_load();
    let _turn = service.begin_turn(ticket).await.ok_or(SUPERSEDED)?;
    let (ip, advertised, control) = renderer_snapshot(service)?;
    let file = std::path::PathBuf::from(&path);
    if !file.is_file() {
        return Err("no such file".into());
    }
    let ip: std::net::IpAddr = ip.parse().map_err(|_| "bad device address".to_string())?;
    // Asked of the renderer: `cast_mime_for` answers for the Cast ladder, and is only a preference
    // here. One decision for the server's `Content-Type` and the DIDL, by the file system's
    // extension (`clip.mov#1.mp4` is an MP4), never one parsed from a URL.
    let mime = negotiate_mime(&advertised, &local_extension(&file), crate::cast::cast_mime_for(&file));
    // The server answers with the type the metadata names: a renderer can take a mismatch for a
    // file it does not play.
    let url = crate::cast::serve_one_file(cast_service, ip, &file, hidden, Some(mime)).await?;
    let mime = mime.to_string();
    let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
    let duration = media_duration(&file);
    let caption = attach_subtitle(cast_service, subtitle, &url).await;
    // The privacy gate: a hidden file's title stays here.
    let title = if hidden { None } else { title };
    let loaded = avtransport::load_url(service, ticket, &control, url, mime.clone(), size, duration, position, title, caption, false).await;
    // The session may have ended while the file was being registered: the server made for it must
    // not outlive it.
    if loaded.is_err() && service.inner.lock().unwrap_or_else(|p| p.into_inner()).session.is_none() {
        crate::cast::release_server(cast_service);
    }
    // The type it went as, for the issue report.
    loaded.map(|_| mime)
}

/// The same load for a URL somebody else registered: the torrent stream, whose size and duration
/// come from the torrent and from mpv.
#[allow(clippy::too_many_arguments)]
pub async fn load_url(
    service: &Arc<DlnaService>,
    cast_service: &Arc<crate::cast::CastService>,
    url: String,
    mime: String,
    size: u64,
    duration: f64,
    position: f64,
    title: Option<String>,
    subtitle: Option<String>,
) -> Result<(), String> {
    let ticket = service.begin_load();
    let _turn = service.begin_turn(ticket).await.ok_or(SUPERSEDED)?;
    let (_, advertised, control) = renderer_snapshot(service)?;
    // The page picked the MIME from its own table; how to spell it is the renderer's list's word.
    let mime = negotiate_mime(&advertised, &extension_of(&url), &mime).to_string();
    crate::cast::torrent_served_as(cast_service, &url, &mime);
    let duration = (duration > 0.0).then_some(duration);
    let caption = attach_subtitle(cast_service, subtitle, &url).await;
    avtransport::load_url(service, ticket, &control, url, mime, size, duration, position, title, caption, false).await
}

/// The spellings of MPEG-TS a renderer lists, in the order we would rather send them; `video/mpeg`
/// last, since a renderer that lists only it often means a program stream.
const TS_MIMES: [&str; 5] = ["video/mp2t", "video/vnd.dlna.mpeg-tts", "video/mp2ts", "video/x-mpegts", "video/mpeg"];

/// How this renderer spells MPEG-TS: its own spelling if it lists one, `video/mp2t` otherwise.
pub(crate) fn ts_mime(advertised: &[String]) -> &'static str {
    TS_MIMES
        .iter()
        .find(|m| advertised.iter().any(|a| a.eq_ignore_ascii_case(m)))
        .copied()
        .unwrap_or(TS_MIMES[0])
}

/// Hand the renderer the running conversion (`cast/convert.rs`): one MPEG-TS that grows while it is
/// encoded, announced as not seekable, its duration what is left of the film from where it begins.
/// The renderer's position is then counted from that point, which the page adds back.
pub async fn load_converted(
    service: &Arc<DlnaService>,
    cast_service: &Arc<crate::cast::CastService>,
    title: Option<String>,
    hidden: bool,
) -> Result<String, String> {
    // Before the conversion is registered: a seek that starts it again while this load still talks
    // to the renderer supersedes it, and this load's token (gone by then) is never sent.
    let ticket = service.begin_load();
    let _turn = service.begin_turn(ticket).await.ok_or(SUPERSEDED)?;
    let (ip, advertised, control) = renderer_snapshot(service)?;
    let conversion = crate::cast::convert::current(cast_service).ok_or("no conversion")?;
    if conversion.info.target != crate::cast::convert::Target::Ts {
        return Err("not a conversion for this transport".into());
    }
    let ip: std::net::IpAddr = ip.parse().map_err(|_| "bad device address".to_string())?;
    let mime = ts_mime(&advertised);
    let left = (conversion.info.duration - conversion.info.start).max(1.0);
    let url = crate::cast::serve_conversion(cast_service, ip, conversion, mime, || service.newest_load(ticket)).await?;
    let title = if hidden { None } else { title };
    let loaded = avtransport::load_url(service, ticket, &control, url, mime.to_string(), 0, Some(left), 0.0, title, None, true).await;
    if loaded.is_err() && service.inner.lock().unwrap_or_else(|p| p.into_inner()).session.is_none() {
        crate::cast::release_server(cast_service);
    }
    loaded.map(|_| mime.to_string())
}

/// The session's renderer, read once: its address, the types it advertised and its control URL. The
/// URL names it to `avtransport::load_url`, so a load cannot negotiate with one and send to another.
fn renderer_snapshot(service: &Arc<DlnaService>) -> Result<(String, Vec<String>, String), String> {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    let device = &inner.session.as_ref().ok_or("not connected")?.device;
    Ok((device.ip.clone(), device.mimes.clone(), device.control_url.clone()))
}

/// A local file's extension as the file system has it, lower case (`""` for none).
fn local_extension(file: &std::path::Path) -> String {
    file.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

pub fn status(service: &Arc<DlnaService>, cast_service: &Arc<crate::cast::CastService>) -> DlnaStatus {
    let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
    let Some(session) = inner.session.as_ref() else {
        return DlnaStatus {
            state: "idle".into(),
            ..Default::default()
        };
    };
    let s = session.state.lock().unwrap_or_else(|p| p.into_inner());
    // Extrapolated between the renderer's one-second reports, or the seekbar steps.
    let time = match (&s.reported_at, s.state.as_str()) {
        (Some(at), "playing") => s.time + at.elapsed().as_secs_f64(),
        _ => s.time,
    };
    DlnaStatus {
        state: s.state.clone(),
        error: s.error.clone(),
        time,
        reported: s.time,
        reported_ago: s.reported_at.map(|at| at.elapsed().as_secs_f64() * 1000.0),
        duration: s.duration,
        volume: s.volume,
        muted: s.muted,
        volume_known: s.volume_known,
        // DLNA has no "fixed" declaration to read: no RenderingControl is what says it.
        volume_fixed: session.device.rendering_url.is_none(),
        fetches: crate::cast::server_hits(cast_service),
        device: Some(session.device.name.clone()),
    }
}

pub async fn control(service: &Arc<DlnaService>, action: String, value: Option<f64>) -> Result<(), String> {
    let (control, rendering, state, mute_gate, seek_gate) = {
        let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        let session = inner.session.as_ref().ok_or("not connected")?;
        (
            session.device.control_url.clone(),
            session.device.rendering_url.clone(),
            session.state.clone(),
            session.mute.clone(),
            session.seeks.clone(),
        )
    };
    let client = http();
    match action.as_str() {
        // The optimistic state is armed before the round trip: a SOAP call takes a few hundred
        // milliseconds, and a poll in the gap would flip the button back. A refusal rolls it back.
        "play" | "pause" => {
            let playing = action == "play";
            let previous = arm(&state, if playing { "playing" } else { "paused" });
            let call = if playing {
                soap(client, &control, AVTRANSPORT, "Play", "<Speed>1</Speed>").await
            } else {
                soap(client, &control, AVTRANSPORT, "Pause", "").await
            };
            if let Err(e) = call {
                set_state(&state, |s| {
                    s.state = previous;
                    s.settle_until = None;
                });
                return Err(e);
            }
        }
        "seek" => {
            let target = value.unwrap_or(0.0).max(0.0);
            let ticket = seek_gate.ask();
            // Claimed before the call, as above, or a poll in the gap drags the knob back.
            let (media, loading) = {
                let mut s = state.lock().unwrap_or_else(|p| p.into_inner());
                s.time = target;
                let loading = s.state == "loading";
                if loading || s.start_at.is_some() {
                    // The film has not begun where it was to: it begins here instead, checked the
                    // same way.
                    s.start_at = Some(StartAt::at(target));
                }
                if !loading {
                    s.reported_at = Some(std::time::Instant::now());
                    s.settle_until = Some(std::time::Instant::now() + SETTLE);
                }
                (s.media, loading)
            };
            // The load sends it when the renderer has the film.
            if loading {
                return Ok(());
            }
            let _one_at_a_time = seek_gate.turn.lock().await;
            // A newer seek, another film or the session's end came while this waited.
            let current = service.inner.lock().unwrap_or_else(|p| p.into_inner()).session.as_ref().is_some_and(|s| Arc::ptr_eq(&s.state, &state));
            // Read in turn: the seek before may have paused the renderer, or the viewer played it.
            let (same, was_paused) = {
                let s = state.lock().unwrap_or_else(|p| p.into_inner());
                (s.media == media, s.state == "paused")
            };
            if !current || !same || !seek_gate.newest(ticket) {
                return Ok(());
            }
            if was_paused {
                // The measured renderer refuses to seek while paused (UPnP 501 "Action Failed"):
                // resume, seek, pause again, at the price of a fraction of a second of playback.
                let _ = soap(client, &control, AVTRANSPORT, "Play", "<Speed>1</Speed>").await;
                tokio::time::sleep(Duration::from_millis(150)).await;
                let seeked = seek_to(client, &control, &state, target).await;
                tokio::time::sleep(Duration::from_millis(150)).await;
                // Paused again whatever the seek did: the Play above started the film.
                let paused = soap(client, &control, AVTRANSPORT, "Pause", "").await;
                set_state(&state, |s| {
                    // Only what the renderer did is held against its reports: a refused seek leaves the
                    // position to the next report, a refused Pause the state.
                    if seeked.is_ok() {
                        s.time = target;
                        s.reported_at = Some(std::time::Instant::now());
                    }
                    // This seek's hold or none: one left by an earlier paused seek would turn away the
                    // reports of where this one went.
                    s.seek_target = (seeked.is_ok() && paused.is_ok()).then(|| (target, std::time::Instant::now() + PAUSED_SEEK_HOLD));
                    if paused.is_ok() {
                        s.state = "paused".into();
                        s.settle_until = Some(std::time::Instant::now() + SETTLE);
                    } else {
                        s.settle_until = None;
                    }
                });
                seeked?;
                paused?;
            } else {
                seek_to(client, &control, &state, target).await?;
            }
        }
        "volume" => {
            let rc = rendering.ok_or("device has no volume control")?;
            let level = (value.unwrap_or(0.0).clamp(0.0, 1.0) * 100.0).round() as u32;
            let args = format!("<Channel>Master</Channel><DesiredVolume>{level}</DesiredVolume>");
            if let Err(e) = soap(client, &rc, RENDERING_CONTROL, "SetVolume", &args).await {
                // Refused: stop claiming the control exists, so the slider disables itself.
                set_state(&state, |s| s.volume_known = false);
                return Err(e);
            }
            set_state(&state, |s| s.volume = level as f64 / 100.0);
        }
        "mute" => {
            let rc = rendering.ok_or("device has no volume control")?;
            let on = value.unwrap_or(0.0) > 0.5;
            let args = format!(
                "<Channel>Master</Channel><DesiredMute>{}</DesiredMute>",
                if on { 1 } else { 0 }
            );
            // Armed before the round trip, as play and pause are. A refusal rolls back to a value the
            // renderer confirmed, since the press before this one has had its answer.
            let _one_at_a_time = mute_gate.lock().await;
            // A press that waited behind a slow one is not sent to the renderer of a session that
            // ended or was replaced meanwhile.
            let current = service.inner.lock().unwrap_or_else(|p| p.into_inner()).session.as_ref().is_some_and(|s| Arc::ptr_eq(&s.state, &state));
            if !current {
                return Err("not connected".into());
            }
            let previous = {
                let mut s = state.lock().unwrap_or_else(|p| p.into_inner());
                std::mem::replace(&mut s.muted, on)
            };
            if let Err(e) = soap(client, &rc, RENDERING_CONTROL, "SetMute", &args).await {
                set_state(&state, |s| s.muted = previous);
                return Err(e);
            }
        }
        _ => return Err(format!("unknown action {action}")),
    }
    Ok(())
}

/// Stop the renderer and tear the session down; returns the last position, for the handback to mpv.
pub async fn disconnect(service: &Arc<DlnaService>, cast_service: &Arc<crate::cast::CastService>) -> Result<f64, String> {
    // The LAN server is shared with the Cast transport, and a token must not outlive its session.
    crate::cast::release_server(cast_service);
    // Every load still talking to the renderer is superseded, and the command it has on the wire is
    // waited for: a `Play` from a load still retrying must not start the television after its Stop.
    service.begin_load();
    let _turn = service.loading.lock().await;
    // Again once the load in flight has left its turn: it may have brought a server up for itself
    // and skipped its own release because the session was still there. A newer load waits for this
    // turn, so nothing of its is taken down.
    crate::cast::release_server(cast_service);
    let session = {
        let mut inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        inner.session.take()
    };
    let Some(session) = session else {
        return Ok(0.0);
    };
    session.poll.abort();
    let last = {
        let s = session.state.lock().unwrap_or_else(|p| p.into_inner());
        s.time
    };
    let client = http();
    let _ = soap(client, &session.device.control_url, AVTRANSPORT, "Stop", "").await;
    Ok(last)
}

/// The player is quitting: the renderer is told to stop (it would otherwise go on asking a server
/// that is gone), bounded by `GOODBYE`, and the search ends. `cast::shutdown` takes the server down.
pub fn shutdown(service: &Arc<DlnaService>, cast_service: &Arc<crate::cast::CastService>) {
    const GOODBYE: Duration = Duration::from_millis(900);
    discover_stop(service);
    let live = service.inner.lock().unwrap_or_else(|p| p.into_inner()).session.is_some();
    if live {
        crate::net_runtime::block_on(async {
            let _ = tokio::time::timeout(GOODBYE, disconnect(service, cast_service)).await;
        });
    }
}

// ---- Diagnosis --------------------------------------------------------------

/// One line of a device report, in data rather than prose: a stable `id` the page translates, and in
/// `detail` what only this side knows (addresses, lists, the device's own error text).
#[derive(serde::Serialize, Debug)]
pub struct CheckLine {
    pub id: String,
    /// ok | warn | fail | info
    pub state: String,
    pub detail: String,
}

fn line(id: &str, state: &str, detail: impl Into<String>) -> CheckLine {
    CheckLine {
        id: id.to_string(),
        state: state.to_string(),
        detail: detail.into(),
    }
}

/// Everything this player can learn about a device without playing anything: the checks the normal
/// flow makes, with their answers written down, to tell "the network cannot reach it" from "the
/// receiver refused the file" and "the device does not do this". Launching an app on a television to
/// answer a question would be a surprise; the fetch test is a separate, announced step.
pub async fn diagnose(ip: String, cast_port: Option<u16>, dlna_location: Option<String>) -> Vec<CheckLine> {
    let mut out = Vec::new();
    let Ok(addr): Result<IpAddr, _> = ip.parse() else {
        out.push(line("address", "fail", ip.clone()));
        return out;
    };

    // Our interface that would serve this device: the address the television must reach back on.
    match crate::cast::lan_ip_for_device(addr) {
        Some(local) => out.push(line("subnet", "ok", local.to_string())),
        None => out.push(line("subnet", "fail", String::new())),
    }

    if let Some(port) = cast_port {
        let t = std::time::Instant::now();
        match tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::TcpStream::connect((addr, port)),
        )
        .await
        {
            Ok(Ok(_)) => out.push(line("cast_port", "ok", format!("{addr}:{port} · {} ms", t.elapsed().as_millis()))),
            Ok(Err(e)) => out.push(line("cast_port", "fail", format!("{addr}:{port} · {e}"))),
            Err(_) => out.push(line("cast_port", "timeout", format!("{addr}:{port}"))),
        }
        match crate::cast::probe_receiver(addr, port).await {
            Ok(summary) => out.push(line("cast_handshake", "ok", summary)),
            Err(e) => out.push(line("cast_handshake", "fail", e)),
        }
    } else {
        out.push(line("cast_absent", "info", String::new()));
    }

    let Some(location) = dlna_location else {
        out.push(line("dlna_absent", "info", String::new()));
        return out;
    };

    let client = http();
    let renderer = match describe(client, &location).await {
        Ok(r) => r,
        Err(e) => {
            out.push(line("dlna_description", "fail", format!("{location} · {e}")));
            return out;
        }
    };
    out.push(line("dlna_renderer", "ok", format!("{} · {} {}", renderer.friendly_name, renderer.manufacturer, renderer.model)));
    match &renderer.avtransport {
        Some(url) => out.push(line("avtransport", "ok", url.clone())),
        None => out.push(line("avtransport", "fail", renderer.without_avtransport())),
    }

    if let Some(cm) = &renderer.connection_manager {
        match protocol_info(client, cm).await {
            Some(sink) => {
                let mimes = summarize_sink(&sink);
                let video: Vec<&String> = mimes.keys().filter(|m| m.starts_with("video/")).collect();
                out.push(line(
                    "formats",
                    if video.is_empty() { "warn" } else { "ok" },
                    format!(
                        "{} · {}",
                        mimes.len(),
                        video.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")
                    ),
                ));
            }
            None => out.push(line("formats", "warn", String::new())),
        }
    }

    if let Some(scpd) = renderer.avtransport_scpd.as_ref().filter(|u| trust::check_url(u).is_ok()) {
        if let Ok(r) = client.get(scpd).timeout(Duration::from_secs(5)).send().await {
            let xml = r.text().await.unwrap_or_default();
            // By local name, each inside its own element: a prefixed `<av:action>` is an action too.
            let actions: Vec<String> = xml::elements(&xml, "action")
                .into_iter()
                .filter_map(|c| tag(c, "name").map(|s| s.to_string()))
                .collect();
            let seekable = actions.iter().any(|a| a == "Seek");
            out.push(line(
                "seeking",
                if seekable { "ok" } else { "warn" },
                actions.join(", "),
            ));
        }
    }
    if let Some(rc) = &renderer.rendering_control {
        let args = "<Channel>Master</Channel>";
        match soap(client, rc, RENDERING_CONTROL, "GetVolume", args).await {
            Ok(v) => {
                let level = tag(&v, "CurrentVolume").unwrap_or("?").to_string();
                out.push(line(
                    "volume",
                    if level == "0" { "warn" } else { "ok" },
                    level,
                ));
            }
            Err(e) => out.push(line("volume", "warn", e)),
        }
    }
    out
}

#[cfg(test)]
pub(crate) mod fake;
#[cfg(test)]
mod tests;
