//! AirPlay, handed to the system: an `AVPlayer` given the casting server's URL, and AVKit's route
//! picker to choose the receiver. macOS only; why, and the measurements: docs/airplay.md.
//!
//! No public API lists AirPlay receivers or picks one, so the menu's row opens the **system's**
//! list (an invisible `AVRoutePickerView` over the bar's cast button, pressed), and the session
//! exists from then on, waiting for an active external route. The rules are here, over a
//! `Backend`, so they are tested without AVFoundation; the real one is `macos/airplay.rs`.
// On Windows only `api` answers; the session's rules are compiled and tested but not reached.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::airplay_hls::is_session_dir;
use crate::cast::CastService;

const TAG: &str = "[airplay]";

/// Where the cast button is, in the page's CSS pixels: the system's list opens beside it.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Anchor {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Where the picker goes when the page gave no anchor: the window's top-left corner.
const NO_ANCHOR: Anchor = Anchor { x: 90.0, y: 8.0, w: 40.0, h: 40.0 };

/// The other transports' status, plus the address that is fetching: the only sign of which
/// television was chosen (`AVPlayer` does not say on macOS).
#[derive(Serialize, Default, Debug)]
pub struct AirPlayStatus {
    pub state: String,
    pub error: Option<String>,
    pub time: f64,
    pub duration: f64,
    pub volume: f64,
    pub muted: bool,
    pub volume_known: bool,
    pub volume_fixed: bool,
    pub fetches: u64,
    pub device: Option<String>,
    pub peer: Option<String>,
    /// The receiver's `model` as it announces it: a bug report records it instead of the set's name.
    pub model: Option<String>,
}

fn idle() -> AirPlayStatus {
    AirPlayStatus { state: "idle".into(), ..Default::default() }
}

/// Seconds after the system's list closes before a session with no external route is called off.
/// A television whose AirPlay setting is off, and a list closed without a pick, both tell the Mac
/// nothing at all, so only this timeout ends them. Measured: 1.5–3 s from a pick to
/// `isExternalPlaybackActive`, and the list does **not** close on a pick, so the route is normally
/// external before this starts. Unmeasured: a receiver that asks for a code typed on the Mac.
const NOT_STARTED_AFTER: f64 = 4.0;

/// A seek counts as landed once the reported position is this close to it.
const SEEK_LANDED: f64 = 1.5;
/// …or after this long: a seek the receiver quietly refused must not pin the knob.
const SEEK_PATIENCE: Duration = Duration::from_secs(8);

/// How long a fresh replace may take to bring the route back before the missing route is read as
/// the viewer stopping AirPlay.
const SWAP_PATIENCE: Duration = Duration::from_secs(12);
/// How long the item stays away in a fresh replace, for the set to close the session it refused.
const SWAP_PAUSE: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Control {
    #[default]
    Paused,
    Waiting,
    Playing,
}

/// What one status poll reads off the player.
#[derive(Clone, Debug, Default)]
pub struct Snapshot {
    pub session: bool,
    pub external: bool,
    pub has_item: bool,
    pub failed: bool,
    pub control: Control,
    pub time: f64,
    /// The item's length, 0 without an item or while it is unknown.
    pub duration: f64,
    /// Seconds since the system's list closed; `None` while it is open or has never been.
    pub closed_for: Option<f64>,
    pub waiting_reason: Option<String>,
}

/// The system's half of a session. `macos/airplay.rs` on a Mac; a script in the tests.
pub trait Backend: Send + Sync + 'static {
    /// Our address on the way out past any VPN, for the LAN server to bind to: the system picks the
    /// receiver after the URL exists, so there is no device address to choose an interface by.
    fn lan_ip(&self) -> Option<IpAddr>;
    /// A player for the URL, muted and playing, and the system's list opened at the anchor.
    fn open(&self, url: &str, position: f64, anchor: Anchor) -> Result<(), String>;
    /// The player stopped, the route and the picker let go; where the player was.
    fn close(&self) -> f64;
    fn snapshot(&self) -> Snapshot;
    fn play(&self);
    fn pause(&self);
    fn seek(&self, seconds: f64);
    fn unmute(&self);
    /// The player's item replaced; `None` takes it away.
    fn set_item(&self, url: Option<&str>, position: f64) -> Result<(), String>;
    /// Tracks of an HLS rendition by their indices in its master; `None` while the item is not ready.
    fn select(&self, audio: i64, sub: i64) -> Option<String>;
    fn detect(&self, on: bool);
    fn routes(&self) -> bool;
    /// The browse for receivers' own names, on or off.
    fn names(&self, on: bool);
    /// The name and the model the receiver at that address announces.
    fn name_of(&self, ip: IpAddr) -> Option<(String, Option<String>)>;
}

/// The facts of a session the status is judged by.
#[derive(Default)]
struct Shared {
    /// Our address, the server's binding.
    lan_ip: Option<IpAddr>,
    /// The route was external at some point: losing it now is a stop, not a failed start.
    saw_external: bool,
    /// A session exists: the name browse outlives the menu for it.
    live: bool,
    unmuted: bool,
    /// The last state reported, for the wire log's one line per change.
    last_logged: String,
    /// The item's length while it was known: **at the end of an item AVPlayer reports a duration of
    /// zero** (measured), so "paused at the end" is judged against this.
    duration: f64,
    /// A seek sent and not yet seen to land. `currentTime` answers the old position until the
    /// television has fetched the new one: without this the knob jumps back and forth.
    seek_target: Option<(f64, Instant)>,
    /// The position at the previous poll. A receiver may keep AVPlayer "waiting to play" while its
    /// own screen plays on, so a position that moves is the stronger evidence.
    last_pos: Option<(f64, Instant)>,
    /// The HLS session directory being served, deleted on a replace or at the session's end.
    hls_dir: Option<PathBuf>,
    /// The tracks to play from an HLS rendition, held until the item is ready to select them.
    selection: Option<(i64, i64)>,
    /// A fresh replace is under way: the external route drops with the item taken away, which must
    /// read as loading, not as the viewer stopping AirPlay, until the route is back or this moment.
    swapping_until: Option<Instant>,
}

/// The state, the error, the position and the length a poll reports. Pure.
fn judge(sh: &mut Shared, now: &Snapshot, at: Instant) -> (&'static str, Option<&'static str>, f64, f64) {
    let external = now.external;
    sh.saw_external |= external;
    let swapping = match sh.swapping_until {
        Some(until) if at < until && !(external && now.has_item) => true,
        Some(_) => {
            sh.swapping_until = None;
            false
        }
        None => false,
    };
    let time = match sh.seek_target {
        Some((target, sent)) if (now.time - target).abs() > SEEK_LANDED && at.duration_since(sent) < SEEK_PATIENCE => target,
        Some(_) => {
            sh.seek_target = None;
            now.time
        }
        None => now.time,
    };
    if now.duration > 0.0 {
        sh.duration = now.duration;
    }
    let duration = sh.duration;
    // Moving at least a quarter of real time since the last poll.
    let advancing = sh.last_pos.is_some_and(|(pos, then)| {
        let dt = at.duration_since(then).as_secs_f64();
        dt > 0.0 && now.time - pos > 0.25 * dt && now.time - pos < 4.0 * dt + 1.0
    });
    sh.last_pos = Some((now.time, at));

    let (state, error) = if swapping {
        ("loading", None)
    } else if now.failed {
        ("error", Some("load_failed"))
    } else if !external {
        if sh.saw_external {
            ("stopped", None)
        } else if now.closed_for.is_some_and(|s| s > NOT_STARTED_AFTER) {
            ("error", Some("not_started"))
        } else {
            ("connecting", None)
        }
    } else {
        match now.control {
            Control::Playing => ("playing", None),
            // `now.time` is the player's own position: a seek to the last second sent while paused has not
            // ended the item. `time` is a held seek's target: one away from the end is about to move back.
            Control::Paused if duration > 0.0 && now.time >= duration - 1.0 && time >= duration - 1.0 => ("ended", None),
            Control::Paused => ("paused", None),
            Control::Waiting if advancing => ("playing", None),
            Control::Waiting => ("buffering", None),
        }
    };
    (state, error, time, duration)
}

/// The receiver among those that have asked the server for the file: anybody but this machine.
fn receiver(peers: Vec<IpAddr>, own: Option<IpAddr>) -> Option<IpAddr> {
    peers.into_iter().find(|p| Some(*p) != own && !p.is_loopback())
}

fn drop_session_dir(dir: Option<PathBuf>, keep: Option<&Path>) {
    if let Some(d) = dir {
        if Some(d.as_path()) != keep && is_session_dir(&d) {
            let _ = std::fs::remove_dir_all(&d);
        }
    }
}

pub struct AirPlay<B: Backend> {
    backend: B,
    shared: Mutex<Shared>,
    swap_pause: Duration,
    /// An open and a replace run one at a time, each to its end, or a replace waiting out a fresh
    /// swap would put its file on a newer session. A disconnect takes no turn: it ends `live`,
    /// which a replace asks after every wait.
    turn: tokio::sync::Mutex<()>,
    /// Counts every disconnect, live session or not: an open overtaken by one while it registered
    /// its file starts none.
    ends: std::sync::atomic::AtomicU64,
}

impl<B: Backend> AirPlay<B> {
    pub fn new(backend: B) -> Self {
        Self { backend, shared: Mutex::default(), swap_pause: SWAP_PAUSE, turn: tokio::sync::Mutex::new(()), ends: Default::default() }
    }

    fn shared<T>(&self, f: impl FnOnce(&mut Shared) -> T) -> T {
        f(&mut self.shared.lock().unwrap_or_else(|p| p.into_inner()))
    }

    /// A file, or an HLS session directory served whole with its master as
    /// the entry. The directory being replaced goes once the new one is up.
    async fn serve(&self, cast: &Arc<CastService>, path: &str, hidden: bool) -> Result<String, String> {
        let ip = self.backend.lan_ip().ok_or("no usable network interface")?;
        self.shared(|s| s.lan_ip = Some(ip));
        let p = Path::new(path);
        let (url, dir) = if p.is_dir() && is_session_dir(p) {
            (crate::cast::serve_dir(cast, ip, p, "master.m3u8").await?, Some(p.to_path_buf()))
        } else {
            if !p.is_file() {
                return Err("no such file".into());
            }
            (crate::cast::serve_one_file(cast, ip, p, hidden, None).await?, None)
        };
        let previous = self.shared(|s| std::mem::replace(&mut s.hls_dir, dir));
        drop_session_dir(previous, Some(p));
        Ok(url)
    }

    pub async fn open(&self, cast: &Arc<CastService>, path: String, position: f64, hidden: bool, anchor: Option<Anchor>) -> Result<(), String> {
        // Read when the open was asked for, not when its turn came: a disconnect in between ends it.
        let ends = self.ends.load(std::sync::atomic::Ordering::SeqCst);
        let _turn = self.turn.lock().await;
        if self.ends.load(std::sync::atomic::Ordering::SeqCst) != ends {
            return Err("not connected".into());
        }
        // One session: whatever an earlier one left goes before this one's file is registered.
        let was_live = self.shared(|s| s.live);
        if was_live {
            self.backend.close();
            drop_session_dir(self.shared(|s| s.hls_dir.take()), None);
        }
        let url = match self.serve(cast, &path, hidden).await {
            Ok(url) => url,
            Err(e) => {
                // The earlier session's player is closed already: end the rest too, or its registration and
                // its browse stay up while the status reads idle.
                if was_live {
                    self.shared(|s| s.live = false);
                    crate::cast::release_server(cast);
                    self.backend.names(false);
                }
                return Err(e);
            }
        };
        if crate::logs::verbose() {
            eprintln!("{TAG} open {url} at {position:.1}");
        }
        // Asked and set under one lock, which the disconnect's own test of `live` takes too: a
        // disconnect that came while the file was registered had no session to end.
        let started = self.shared(|s| {
            if self.ends.load(std::sync::atomic::Ordering::SeqCst) != ends {
                return false;
            }
            let (lan_ip, hls_dir) = (s.lan_ip, s.hls_dir.take());
            *s = Shared { lan_ip, hls_dir, live: true, ..Default::default() };
            true
        });
        if !started {
            crate::cast::release_server(cast);
            drop_session_dir(self.shared(|s| s.hls_dir.take()), None);
            return Err("not connected".into());
        }
        self.backend.names(true);
        let opened = self.backend.open(&url, position, anchor.unwrap_or(NO_ANCHOR));
        // No player was made: there is no session, and the file is not left being served.
        if opened.is_err() && !self.backend.snapshot().session {
            self.disconnect(cast);
        }
        opened
    }

    /// Another file on the live route: the next episode, or the same film with another audio track.
    /// The player and its route stay; only the item changes.
    pub async fn replace(&self, cast: &Arc<CastService>, path: String, position: f64, hidden: bool, fresh: bool) -> Result<(), String> {
        let _turn = self.turn.lock().await;
        if !self.shared(|s| s.live) {
            return Err("not connected".into());
        }
        // After a refused HLS rendition a new item alone was not enough: the set stayed on its AirPlay
        // splash screen (measured). Taking the item away first lets it close the refused session.
        if fresh {
            self.shared(|s| s.swapping_until = Some(Instant::now() + SWAP_PATIENCE));
            self.backend.set_item(None, 0.0)?;
            tokio::time::sleep(self.swap_pause).await;
            if !self.shared(|s| s.live) {
                return Err("not connected".into());
            }
        }
        let url = self.serve(cast, &path, hidden).await?;
        // The session may have ended during either wait: the server must not outlive it.
        if !self.shared(|s| s.live) {
            crate::cast::release_server(cast);
            drop_session_dir(self.shared(|s| s.hls_dir.take()), None);
            return Err("not connected".into());
        }
        self.shared(|s| {
            s.duration = 0.0;
            // Held like any seek until the set reports it (see `seek_target`).
            s.seek_target = (position > 0.5).then(|| (position, Instant::now()));
            s.last_pos = None;
            s.selection = None;
        });
        self.backend.set_item(Some(&url), position)?;
        // On a route already external a replaced item starts from zero (measured), where a fresh
        // player's first item honors its own seek. So the player seeks too.
        if position > 0.5 {
            self.backend.seek(position);
        }
        self.backend.play();
        Ok(())
    }

    pub fn status(&self, cast: &Arc<CastService>) -> AirPlayStatus {
        if !self.shared(|s| s.live) {
            return idle();
        }
        if let Some((audio, sub)) = self.shared(|s| s.selection) {
            self.apply_selection(audio, sub);
        }
        let now = self.backend.snapshot();
        if !now.session {
            return idle();
        }
        if now.external && !self.shared(|s| std::mem::replace(&mut s.unmuted, true)) {
            self.backend.unmute();
        }
        let (state, error, time, duration) = self.shared(|s| judge(s, &now, Instant::now()));
        let peer = receiver(crate::cast::server_peers(cast), self.shared(|s| s.lan_ip));
        if crate::logs::verbose() {
            let line = format!(
                "{state} {} peer={} waiting={}",
                error.unwrap_or("-"),
                peer.map(|p| p.to_string()).unwrap_or("-".into()),
                now.waiting_reason.as_deref().unwrap_or("-"),
            );
            self.shared(|s| {
                if s.last_logged != line {
                    eprintln!("{TAG} {line} t={time:.1} dur={duration:.1}");
                    s.last_logged = line;
                }
            });
        }
        let named = peer.and_then(|p| self.backend.name_of(p));
        AirPlayStatus {
            state: state.into(),
            error: error.map(Into::into),
            time,
            duration,
            volume: 1.0,
            muted: false,
            // The television's volume is its own remote's: AVPlayer's is the Mac's mix.
            volume_known: false,
            volume_fixed: true,
            // The player opens the URL itself while the viewer is choosing: only a fetch by somebody
            // other than this Mac says anything about the television's path to us.
            fetches: if peer.is_some() { crate::cast::server_remote_hits(cast) } else { 0 },
            device: named.as_ref().map(|(name, _)| name.clone()),
            peer: peer.map(|p| p.to_string()),
            model: named.and_then(|(_, model)| model),
        }
    }

    pub fn control(&self, action: &str, value: Option<f64>) -> Result<(), String> {
        if crate::logs::verbose() {
            eprintln!("{TAG} control {action} {value:?}");
        }
        if !self.shared(|s| s.live) {
            return Err("not connected".into());
        }
        match action {
            "play" => self.backend.play(),
            "pause" => self.backend.pause(),
            // Each lands as a fresh Range request from the television at the new offset.
            "seek" => {
                let target = value.unwrap_or(0.0).max(0.0);
                self.shared(|s| s.seek_target = Some((target, Instant::now())));
                self.backend.seek(target);
            }
            "volume" | "mute" => return Err("volume_fixed".into()),
            _ => return Err("unknown action".into()),
        }
        Ok(())
    }

    fn apply_selection(&self, audio: i64, sub: i64) {
        if let Some(said) = self.backend.select(audio, sub) {
            self.shared(|s| s.selection = None);
            if crate::logs::verbose() {
                eprintln!("{TAG} selected {said}");
            }
        }
    }

    /// Which of an HLS rendition's tracks play: at once if the item is ready, else by the status poll.
    pub fn select(&self, audio: i64, sub: i64) {
        self.shared(|s| s.selection = Some((audio, sub)));
        if self.shared(|s| s.live) {
            self.apply_selection(audio, sub);
        }
    }

    /// Ends the session and all it holds. Returns where the player was.
    pub fn disconnect(&self, cast: &Arc<CastService>) -> f64 {
        self.ends.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if !self.shared(|s| std::mem::replace(&mut s.live, false)) {
            return 0.0;
        }
        let t = self.backend.close().max(0.0);
        crate::cast::release_server(cast);
        drop_session_dir(self.shared(|s| s.hls_dir.take()), None);
        self.backend.names(false);
        if crate::logs::verbose() {
            eprintln!("{TAG} disconnect at {t:.1}");
        }
        t
    }

    /// Route detection costs the system a browse, so it runs only while the cast menu is up.
    pub fn detect(&self, on: bool) {
        if on {
            self.backend.names(true);
        } else if !self.shared(|s| s.live) {
            self.backend.names(false);
        }
        self.backend.detect(on);
    }

    /// Whether there is any AirPlay receiver to offer; there is no public way to ask which.
    pub fn routes(&self) -> bool {
        self.backend.routes()
    }
}

/// The calls of `native:cast`, on both systems; on Windows they answer that AirPlay is the Mac's.
pub mod api {
    use super::*;

    #[cfg(not(target_os = "macos"))]
    const UNSUPPORTED: &str = "AirPlay is macOS only";

    #[cfg(target_os = "macos")]
    fn session() -> &'static AirPlay<crate::macos_airplay::Native> {
        static SESSION: std::sync::OnceLock<AirPlay<crate::macos_airplay::Native>> = std::sync::OnceLock::new();
        SESSION.get_or_init(|| AirPlay::new(crate::macos_airplay::Native))
    }

    /// A device list from a file stands in for every discovery (cast/mod.rs), AirPlay's too.
    fn discovery_off() -> bool {
        crate::cast::listed_devices().is_some()
    }

    pub async fn open(path: String, position: f64, hidden: bool, anchor: Option<Anchor>) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        return session().open(crate::cast::service(), path, position, hidden, anchor).await;
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (path, position, hidden, anchor);
            Err(UNSUPPORTED.into())
        }
    }

    pub async fn replace(path: String, position: f64, hidden: bool, fresh: bool) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        return session().replace(crate::cast::service(), path, position, hidden, fresh).await;
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (path, position, hidden, fresh);
            Err(UNSUPPORTED.into())
        }
    }

    pub fn status() -> AirPlayStatus {
        #[cfg(target_os = "macos")]
        return session().status(crate::cast::service());
        #[cfg(not(target_os = "macos"))]
        idle()
    }

    pub fn control(action: String, value: Option<f64>) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        return session().control(&action, value);
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (action, value);
            Err(UNSUPPORTED.into())
        }
    }

    pub fn select(audio: i64, sub: i64) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            session().select(audio, sub);
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (audio, sub);
            Err(UNSUPPORTED.into())
        }
    }

    pub fn disconnect() -> f64 {
        #[cfg(target_os = "macos")]
        return session().disconnect(crate::cast::service());
        #[cfg(not(target_os = "macos"))]
        0.0
    }

    pub fn detect(on: bool) {
        if discovery_off() {
            return;
        }
        #[cfg(target_os = "macos")]
        session().detect(on);
        #[cfg(not(target_os = "macos"))]
        let _ = on;
    }

    pub fn routes() -> bool {
        if discovery_off() {
            return false;
        }
        #[cfg(target_os = "macos")]
        return session().routes();
        #[cfg(not(target_os = "macos"))]
        false
    }

    /// The player is quitting.
    pub fn shutdown() {
        disconnect();
    }
}

#[cfg(test)]
mod tests;
