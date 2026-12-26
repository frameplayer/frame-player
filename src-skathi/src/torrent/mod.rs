//! Torrent streaming: a magnet becomes a URL mpv can open. The client inside the process
//! ([librqbit](https://lib.rs/crates/librqbit)) runs a local HTTP server, and mpv's Range requests are
//! the signal for "the viewer is here", which it turns into piece priority.
//!
//! - **The session is lazy**: built on the first `torrent_add`, since it opens sockets and joins the
//!   DHT, and stopped once the page has had none open for `IDLE_GRACE` (`stop_when_idle`).
//! - **The identity lives in the URL path, not in the port**: `/t/<infohash>/<index>/<name.mkv>`, which
//!   the page's `sourceId()` reads. The port changes every run; the name is what ffmpeg probes by.
//! - **What is downloaded is decided by what is being read**: a torrent is added paused with nothing
//!   selected, and a request for a file selects it and unpauses, so a playlist of a season is free.
//! - **The server is loopback-only, on an ephemeral port.**

mod add;
mod announce;
mod commands;
mod dirs;
mod http;
mod session;
mod status;
mod storage;
mod tracks;
mod windows;
pub mod present;
#[cfg(test)]
mod tests;

pub use commands::*;
pub(crate) use dirs::cache_metadata;
pub use tracks::probe_tracks;
pub use windows::{FileRef, Present};

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, AtomicUsize};
use std::sync::Arc;
use std::time::Duration;

use librqbit::{ManagedTorrent, Session};
use serde::Serialize;
use tokio::sync::Mutex as AsyncMutex;

use session::SessionPrefs;

/// One file inside a torrent, as the page needs it. `index` is its position in the torrent's own file
/// list: the half of the source identity that a hash cannot supply.
#[derive(Serialize, Clone)]
pub struct TorrentFile {
    pub index: usize,
    /// Path inside the torrent, `/`-separated on every platform.
    pub path: String,
    pub size: u64,
    /// The URL mpv opens for this file, so the shape of the route stays a fact of one file.
    pub url: String,
}

#[derive(Serialize, Clone)]
pub struct TorrentInfo {
    pub info_hash: String,
    /// The torrent's own name: the folder for a multi-file torrent, the file name for a single one.
    /// `None` for a magnet that carried no `dn`.
    pub name: Option<String>,
    pub files: Vec<TorrentFile>,
    /// The trackers this torrent names, for a magnet rebuilt from its info hash (see `trackers_of`).
    pub trackers: Vec<String>,
    /// The folder this add created: it was not on disk a moment before, and every download root
    /// could be searched for it. The one folder a caller that only looked at a release
    /// (`lib/torrent/probe.svelte.ts`) may delete, and only by this path. `None` whenever in doubt.
    pub created: Option<String>,
}

/// A torrent file as it exists on this disk, for the decoder to open directly.
#[derive(Serialize)]
pub struct LocalFile {
    pub path: String,
    /// Every byte is present. False: only `buffered()` positions may be decoded (see `local_path`).
    pub complete: bool,
}

#[derive(Serialize)]
pub struct TorrentOnDisk {
    /// Directory name inside a root; one without an info hash can be measured and deleted, not
    /// resumed.
    pub folder: String,
    /// Where that folder is, for the page to show it in the file manager.
    pub path: String,
    /// The info hash the folder's name carries.
    pub info_hash: Option<String>,
    pub size: u64,
    /// The torrent's own name, from the metadata cached beside the data: the page's record is of one
    /// installation, and may not have opened this one.
    pub name: Option<String>,
}

/// What the player shows while a torrent is feeding it: the numbers that say *why* it stalled.
#[derive(Serialize, Default)]
pub struct TorrentStatus {
    /// `initializing` | `live` | `paused` | `error` | `gone`
    pub state: String,
    pub error: Option<String>,
    /// Connected peers, and how many have been seen at all.
    pub peers: usize,
    pub peers_seen: usize,
    /// Bytes per second, down and up.
    pub down_bps: f64,
    pub up_bps: f64,
    /// Bytes of the streamed file already on disk, and its total size.
    pub file_done: u64,
    pub file_size: u64,
    /// Whole-torrent figures, for the media info panel.
    pub total_done: u64,
    pub total_size: u64,
}

struct Entry {
    handle: Arc<ManagedTorrent>,
    /// File indices handed to `only_files` so far: librqbit takes the whole set on every update.
    selected: HashSet<usize>,
}

/// How long the session outlives the last torrent the page let go of: long enough for a film reopened
/// from the start screen, a re-upload or the room's film to find it still up, and for the moment
/// between an add answering and the page's `keep`.
const IDLE_GRACE: Duration = Duration::from_secs(45);

pub struct TorrentService {
    /// Under an *async* lock: selecting a file awaits librqbit with it held.
    inner: AsyncMutex<Inner>,
    /// Held while the session is built or stopped: an add that arrives while an idle session is
    /// stopping waits (about a second) and builds a fresh one.
    lifecycle: AsyncMutex<()>,
    /// Adds under way. An add holds nothing until its torrent is in `torrents`, and a magnet's resolve
    /// can take a minute and a half: the idle check must not stop the session under it.
    adding: AtomicUsize,
    /// Moved by every add and every idle check scheduled: a check that wakes to find it moved leaves
    /// the decision to the newer one.
    idle_epoch: AtomicU64,
    /// The torrents the page has open, by info hash, as it last said (`keep`): what keeps the session
    /// alive.
    ///
    /// Declared whole rather than counted per add and release: only the page knows what is on screen,
    /// and an add whose result nobody plays or a release that arrives late would leave a count wrong.
    /// A stream request never adds to it, so a late read cannot keep a swarm up.
    open: std::sync::Mutex<Open>,
    /// Held by `reconcile` (and the idle check) for the whole of a decision. It guards the torrents
    /// `reconcile` paused itself, the only ones it may unpause.
    gate: AsyncMutex<HashSet<String>>,
    /// Tests only: stops the next reconcile that reads this set right after reading it; it says so on
    /// the first channel and waits on the second.
    #[cfg(test)]
    reconcile_hook: std::sync::Mutex<Option<ReconcileHook>>,
    /// `IDLE_GRACE`, or less in a test.
    idle_grace: Duration,
    /// Tests only: a session with no DHT, no trackers and no local discovery.
    offline: bool,
}

/// What the page has open (`TorrentService::keep`), the two halves written
/// together so a reconcile never reads one without the other.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Open {
    /// Every torrent the page holds: kept in the session, never paused by `reconcile`.
    pub(super) keep: HashSet<String>,
    /// The file mpv plays (info hash, file index): its torrent is the only one `reconcile` starts
    /// again after pausing it, and only while that file still needs data.
    pub(super) playing: Option<(String, usize)>,
}

#[cfg(test)]
type ReconcileHook = (
    Open,
    tokio::sync::oneshot::Sender<()>,
    tokio::sync::oneshot::Receiver<()>,
);

impl Default for TorrentService {
    fn default() -> Self {
        TorrentService {
            inner: AsyncMutex::default(),
            lifecycle: AsyncMutex::default(),
            adding: AtomicUsize::new(0),
            idle_epoch: AtomicU64::new(0),
            open: std::sync::Mutex::default(),
            gate: AsyncMutex::default(),
            #[cfg(test)]
            reconcile_hook: std::sync::Mutex::default(),
            idle_grace: IDLE_GRACE,
            offline: false,
        }
    }
}

#[derive(Default)]
struct Inner {
    session: Option<Arc<Session>>,
    /// The local server's port, once it is listening. Zero means not started.
    port: u16,
    /// The local server's accept loop, which owns its listener (`stop_server`).
    server: Option<crate::net_runtime::JoinHandle<()>>,
    /// Which start of the local server this is: a connection accepted before an idle stop is refused
    /// by the server that follows (`serve`).
    server_gen: u64,
    /// By info hash, lower-case hex.
    torrents: HashMap<String, Entry>,
    /// What the **live session** was built with, not the current preferences.
    prefs: SessionPrefs,
    /// The interface the live session is bound to. Beside the preference because `prefs.route` can
    /// resolve to another one later, and a session bound to one that went away sends nothing.
    device: Option<String>,
}
