//! Adding a torrent, and selecting what the reader asks for.

use std::collections::HashSet;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use librqbit::{AddTorrent, AddTorrentOptions, AddTorrentResponse, ManagedTorrent};

use super::announce::announce_peers;
use super::dirs::{folder_for, folder_name, meta_path, search_is_complete, surely_absent, Dirs};
use super::http::stream_url;
use super::session::SessionPrefs;
use super::status::file_complete;
use super::{Entry, TorrentFile, TorrentInfo, TorrentService};

/// How long to wait for a magnet's metadata: the file list comes from peers, and a torrent with no live
/// seeders never produces one.
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(90);

/// How long to wait for a torrent to become streamable: librqbit's `Initializing` checks and allocates
/// the files on disk, which scales with the size of the *torrent*, not of the file being watched.
const INIT_TIMEOUT: Duration = Duration::from_secs(60);

impl TorrentService {
    /// Resolve a magnet (or a `.torrent` URL/path) into its file list. Added **paused with nothing
    /// selected**: answering "what is in here" must not start a download.
    ///
    /// Given up on when `canceled` completes, with `resolve_canceled`. Only the wait for the metadata is
    /// given up on, which has put nothing anywhere yet; once the metadata is here the add is seen
    /// through, and a later cancel is not heard.
    pub async fn add_until(
        self: &Arc<Self>,
        dirs: &Dirs,
        source: String,
        prefs: &SessionPrefs,
        canceled: impl Future<Output = ()> + Send,
    ) -> Result<TorrentInfo, String> {
        // Counted until the add answers, so the idle check cannot stop the session under a resolve. The
        // guard also schedules a check when it goes: a failed add may have built a session nothing has
        // open.
        let _adding = AddGuard::new(self);
        self.add_inner(dirs, source, prefs, canceled).await
    }

    /// `add_until` with nobody to call it off.
    #[cfg(test)]
    pub async fn add(
        self: &Arc<Self>,
        dirs: &Dirs,
        source: String,
        prefs: &SessionPrefs,
    ) -> Result<TorrentInfo, String> {
        self.add_until(dirs, source, prefs, std::future::pending()).await
    }

    async fn add_inner(
        self: &Arc<Self>,
        dirs: &Dirs,
        source: String,
        prefs: &SessionPrefs,
        canceled: impl Future<Output = ()> + Send,
    ) -> Result<TorrentInfo, String> {
        let (session, port) = self.ensure_started(dirs, prefs).await?;
        let dir = &dirs.state;

        let mut source = source.trim().to_string();
        // librqbit dispatches on a lowercase `magnet:` only, and schemes are case-insensitive.
        if source.get(..7).is_some_and(|s| s.eq_ignore_ascii_case("magnet:")) {
            source.replace_range(..7, "magnet:");
        }

        // A `.torrent` file on disk is the metadata itself. Read here: `AddTorrent::Url` understands
        // `http:`, `https:` and `magnet:` and nothing else.
        let local_file = !source.starts_with("magnet:") && !source.contains("://");
        let file_bytes = if local_file {
            Some(std::fs::read(&source).map_err(|e| format!("{e}"))?)
        } else {
            None
        };

        // The folder is decided *before* the torrent is added and named after the info hash, which a
        // magnet carries in its `xt=urn:btih:`. A `.torrent` **URL** has none to read, so its folder is
        // librqbit's own default (the torrent's name), listed as one that cannot be resumed.
        let hinted_hash = match file_bytes.as_deref() {
            Some(bytes) => Some(
                librqbit::torrent_from_bytes(bytes)
                    .map_err(|e| format!("not a torrent file: {e:#}"))?
                    .info_hash
                    .as_string(),
            ),
            None => librqbit::Magnet::parse(&source)
                .ok()
                .and_then(|m| m.as_id20())
                .map(|id| id.as_string()),
        };

        // The folder is named after the torrent, so the metadata comes first: from the `.torrent` file,
        // from our cached copy (measured: 4.45 ms against a 1.52 s resolve), or from the swarm.
        let mut meta_bytes = match file_bytes {
            Some(bytes) => Some(bytes),
            None => hinted_hash
                .as_ref()
                .and_then(|h| std::fs::read(meta_path(dir, h)).ok())
                // A cut-short copy is as good as none: the swarm is asked, and the copy written again.
                .filter(|b| librqbit::torrent_from_bytes(b).is_ok()),
        };
        let from_cache = meta_bytes.is_some() && !local_file;

        // Unknown here: ask the swarm with `list_only`, which resolves the metadata and returns **before
        // any storage is created**; the add below replays its bytes. A `.torrent` **URL** is asked the
        // same way, so that the wait for a slow server can be called off too.
        let mut seed = None;
        if meta_bytes.is_none() {
            let session_port = session.listen_addr().map(|a| a.port()).unwrap_or(0);
            // Asked for directly: see `announce_peers`.
            let device = self.inner.lock().await.device.clone();
            let resolve = async {
                let peers = match hinted_hash.as_deref() {
                    Some(hash) => Some(
                        announce_peers(&source, hash, session_port, &prefs.proxy, device.as_deref())
                            .await,
                    ),
                    None => None,
                };
                let probe = AddTorrentOptions {
                    list_only: true,
                    initial_peers: peers.clone(),
                    ..Default::default()
                };
                let answer = tokio::time::timeout(
                    RESOLVE_TIMEOUT,
                    session.add_torrent(AddTorrent::from_url(source.as_str()), Some(probe)),
                )
                .await;
                (peers, answer)
            };
            // Dropping the lookup is what ends it, exactly as the timeout does.
            let (peers, answer) = tokio::select! {
                found = resolve => found,
                () = canceled => return Err("resolve_canceled".into()),
            };
            seed = peers;
            match answer {
                Ok(Ok(AddTorrentResponse::ListOnly(r))) => {
                    meta_bytes = Some(r.torrent_bytes.to_vec())
                }
                Ok(Ok(_)) => eprintln!("[torrent] list_only did not answer with a listing"),
                Ok(Err(e)) => return Err(format!("{e:#}")),
                Err(_) => return Err("resolve_timeout".into()),
            }
        }

        // Cached before anything can fail: the next open is instant even if this one goes wrong.
        if let (Some(hash), Some(bytes)) = (hinted_hash.as_deref(), meta_bytes.as_deref()) {
            if !from_cache {
                let path = meta_path(dir, hash);
                if let Some(parent) = path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let _ = std::fs::write(path, bytes);
            }
        }

        let meta_name = meta_bytes.as_deref().and_then(|b| {
            let meta = librqbit::torrent_from_bytes(b).ok()?;
            let name = String::from_utf8_lossy(meta.info.data.name?.as_ref())
                .trim()
                .to_string();
            (!name.is_empty()).then_some(name)
        });

        // A hash-named folder is renamed the first time we can read the torrent's name, and before it is
        // added: a rename under a live torrent fails on Windows and leaves dangling handles on macOS.
        if let (Some(hash), Some(name)) = (hinted_hash.as_deref(), meta_name.as_deref()) {
            self.rename_legacy_folder(dirs, hash, name).await;
        }

        let folder = hinted_hash
            .as_ref()
            .map(|h| folder_for(dirs, h, meta_name.as_deref()));
        // Asked before librqbit creates it: the folder this add is about to put on disk, which a caller
        // that merely looked at the torrent may remove again. Every doubt answers `None`, the side that
        // deletes nothing: no hash, a recorded root that is gone or cannot be read (a drive still waking
        // up may hold this torrent's data), a path whose metadata could not be read.
        let created = folder
            .as_ref()
            .filter(|f| surely_absent(f) && search_is_complete(dirs))
            .map(|f| f.to_string_lossy().into_owned());

        let opts = |initial_peers: Option<Vec<SocketAddr>>| AddTorrentOptions {
            paused: true,
            // Only on the path that fetches metadata from the swarm (see `announce_peers`).
            initial_peers,
            // Continue from what is in the cache directory; otherwise the existing files are an error.
            overwrite: true,
            // Nothing is wanted yet. Unset, librqbit reads it as "everything" and stretches every file to
            // its full length: on NTFS that occupies the whole season, and `torrent_offline_file` could
            // not tell an untouched file from a finished one by its length. Files `select` adds later are
            // not preallocated.
            only_files: Some(Vec::new()),
            // Explicit, because `ManagedTorrentOptions::output_folder` is `pub(crate)`: a folder of
            // librqbit's own choosing could not be read back. The name is `folder_name`'s.
            output_folder: folder
                .as_ref()
                .map(|f| f.to_string_lossy().into_owned()),
            ..Default::default()
        };

        // The bytes are the whole torrent, so this add reaches no network.
        let mut added = None;
        if let Some(bytes) = meta_bytes {
            match tokio::time::timeout(
                RESOLVE_TIMEOUT,
                session.add_torrent(AddTorrent::from_bytes(bytes), Some(opts(seed.clone()))),
            )
            .await
            {
                Ok(Ok(r)) => added = Some(r),
                // A truncated or stale cache file must not make the torrent unopenable.
                Ok(Err(e)) => eprintln!("[torrent] metadata unusable, resolving: {e:#}"),
                Err(_) => eprintln!("[torrent] metadata timed out, resolving"),
            }
        }

        let added = match added {
            Some(r) => r,
            None => tokio::time::timeout(
                RESOLVE_TIMEOUT,
                session.add_torrent(AddTorrent::from_url(source.as_str()), Some(opts(seed))),
            )
            .await
            .map_err(|_| "resolve_timeout".to_string())?
            .map_err(|e| format!("{e:#}"))?,
        };

        let handle = match added {
            AddTorrentResponse::Added(_, h) | AddTorrentResponse::AlreadyManaged(_, h) => h,
            AddTorrentResponse::ListOnly(_) => return Err("torrent not started".into()),
        };

        // The fallback above resolved from the swarm and nothing has cached it, and a `.torrent` URL only
        // learns its own hash here. Best-effort: failing to write it costs a lookup on the next open.
        let mut trackers = Vec::new();
        if let Ok(bytes) = handle.with_metadata(|m| m.torrent_bytes.clone()) {
            trackers = trackers_of(&bytes);
            let path = meta_path(dir, &handle.info_hash().as_string());
            if !path.is_file() {
                if let Some(parent) = path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let _ = std::fs::write(path, &bytes);
            }
        }

        let info_hash = handle.info_hash().as_string();
        let files = handle
            .with_metadata(|meta| {
                meta.file_infos
                    .iter()
                    .enumerate()
                    .map(|(index, fi)| {
                        let path = fi
                            .relative_filename
                            .components()
                            .map(|c| c.as_os_str().to_string_lossy())
                            .collect::<Vec<_>>()
                            .join("/");
                        TorrentFile {
                            index,
                            url: stream_url(port, &info_hash, index, &path),
                            path,
                            size: fi.len,
                        }
                    })
                    .collect::<Vec<_>>()
            })
            .map_err(|e| format!("{e:#}"))?;

        let name = handle.name();

        let mut inner = self.inner.lock().await;
        inner.torrents.entry(info_hash.clone()).or_insert(Entry {
            handle,
            selected: HashSet::new(),
        });

        Ok(TorrentInfo {
            info_hash,
            name,
            files,
            trackers,
            created,
        })
    }

    /// Mark a file wanted, start the torrent if it is not running, and wait until it can be streamed.
    /// Runs on every HTTP request, so it is cheap when nothing is to do.
    ///
    /// The order is load-bearing: `add_torrent` returns while the torrent is still `Initializing`, where
    /// librqbit refuses `update_only_files` and `stream`. So the wait comes first, then the selection,
    /// then the start.
    pub(super) async fn select(self: &Arc<Self>, info_hash: &str, index: usize) -> Result<Arc<ManagedTorrent>, String> {
        // The lock is dropped before each wait: initialization is seconds on a large torrent, and would
        // serialize ffmpeg's parallel connections behind it.
        let (session, handle) = {
            let inner = self.inner.lock().await;
            let session = inner.session.clone().ok_or("no torrent session")?;
            let entry = inner.torrents.get(info_hash).ok_or("unknown torrent")?;
            (session, entry.handle.clone())
        };

        self.wait_ready(&handle).await?;

        // An episode already on disk needs no swarm: `stream()` reads from a *paused* torrent, and blocks
        // only on a missing piece.
        if file_complete(&handle, index) {
            return Ok(handle);
        }

        let wanted = {
            let mut inner = self.inner.lock().await;
            let entry = inner.torrents.get_mut(info_hash).ok_or("unknown torrent")?;
            // A session rebuilt while this waited has a new entry under the same hash: a selection written
            // there for the old handle would make a later request skip selecting on the new one.
            if !Arc::ptr_eq(&entry.handle, &handle) {
                return Err("torrent replaced".into());
            }
            entry.selected.insert(index).then(|| entry.selected.clone())
        };
        if let Some(wanted) = wanted {
            session
                .update_only_files(&handle, &wanted)
                .await
                .map_err(|e| format!("only_files: {e:#}"))?;
        }
        // Started under `gate`, the lock every pause and unpause is made under: of two starts of the
        // same torrent the second would fail as "already live" and answer a valid stream 503.
        {
            let mut paused = self.gate.lock().await;
            if handle.is_paused() {
                session
                    .unpause(&handle)
                    .await
                    .map_err(|e| format!("unpause: {e:#}"))?;
                // Started by a read: no longer the reconciler's to start.
                paused.remove(info_hash);
                // A late read of a torrent the page has let go of must not leave it running: the reconcile
                // that paused it may already have run. One more, queued behind this, pauses it again.
                let gone = !self.open.lock().unwrap_or_else(|p| p.into_inner()).keep.contains(info_hash);
                if gone {
                    let me = self.clone();
                    crate::net_runtime::spawn(async move { me.reconcile().await });
                }
            }
        }
        // Starting can pass back through `Initializing`, where `stream()` would refuse it.
        self.wait_ready(&handle).await?;
        Ok(handle)
    }

    /// Give a torrent whose folder is a bare info hash the readable name of its metadata, when it is
    /// opened. The torrent leaves the session first, and its store entry with it, so this one open
    /// re-hashes what is on disk (measured: ~3.2 s for a 7.5 GB season). A failure leaves the old folder
    /// as it was, and `folder_for` finds it by hash.
    async fn rename_legacy_folder(self: &Arc<Self>, dirs: &Dirs, hash: &str, name: &str) {
        let hash = hash.to_ascii_lowercase();
        // In whichever root it turns up in, and renamed **in place**: another root may be another volume.
        let Some(from) = dirs.roots.iter().map(|r| r.join(&hash)).find(|p| p.is_dir()) else {
            return;
        };
        let to = from.with_file_name(folder_name(&hash, Some(name)));
        if to == from || to.exists() {
            return;
        }

        self.drop_from_session(&hash).await;
        match std::fs::rename(&from, &to) {
            Ok(()) => eprintln!("[torrent] {hash} renamed to {:?}", to.file_name()),
            Err(e) => eprintln!("[torrent] could not rename {hash}: {e}"),
        }
    }

    pub(super) async fn wait_ready(&self, handle: &Arc<ManagedTorrent>) -> Result<(), String> {
        let t0 = std::time::Instant::now();
        let r = self.wait_ready_inner(handle).await;
        let ms = t0.elapsed().as_millis();
        // The wait a viewer sees when reopening a half-watched season.
        if ms > 250 {
            eprintln!("[torrent] initialize took {ms} ms");
        }
        r
    }

    async fn wait_ready_inner(&self, handle: &Arc<ManagedTorrent>) -> Result<(), String> {
        tokio::time::timeout(INIT_TIMEOUT, handle.wait_until_initialized())
            .await
            .map_err(|_| "torrent did not initialize in time".to_string())?
            .map_err(|e| format!("initializing: {e:#}"))
    }

    /// Start fetching a file nobody is reading yet: the next episode, so a season does not stop between
    /// entries. Never more than one ahead: that would be a background client filling the disk.
    pub async fn prefetch(self: &Arc<Self>, info_hash: &str, index: usize) -> Result<(), String> {
        self.select(info_hash, index).await.map(|_| ())
    }

    /// Stop feeding a torrent that is no longer what the player is watching. Paused, not deleted: the
    /// pieces fetched stay. Which torrents are paused is decided by `reconcile` alone, from the set the
    /// page has open, so a release sent before the same torrent was opened again changes nothing.
    pub async fn release(self: &Arc<Self>, _info_hash: &str) {
        self.reconcile().await;
        self.stop_when_idle();
    }
}

/// An add under way, for as long as it is: see `TorrentService::adding`.
struct AddGuard(Arc<TorrentService>);

impl AddGuard {
    fn new(service: &Arc<TorrentService>) -> Self {
        service.adding.fetch_add(1, Ordering::SeqCst);
        // A check already waiting is overtaken by an add.
        service.idle_epoch.fetch_add(1, Ordering::SeqCst);
        AddGuard(service.clone())
    }
}

impl Drop for AddGuard {
    fn drop(&mut self) {
        self.0.adding.fetch_sub(1, Ordering::SeqCst);
        self.0.stop_when_idle();
    }
}

/// The trackers a torrent names, for a magnet rebuilt from an info hash alone (the page's `magnetFor`),
/// which a room hands to every guest: without them a guest has only the DHT, which a network that
/// filters UDP cuts. Bounded and filtered: `announce_list` routinely names dozens, and this travels in
/// a room message.
fn trackers_of(bytes: &[u8]) -> Vec<String> {
    const MAX: usize = 6;
    let Ok(meta) = librqbit::torrent_from_bytes(bytes) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    for raw in meta.iter_announce() {
        let url = String::from_utf8_lossy(raw.as_ref()).trim().to_string();
        // Only what a tracker client can speak.
        let usable = url.starts_with("http://")
            || url.starts_with("https://")
            || url.starts_with("udp://");
        if !usable || out.iter().any(|t| t == &url) {
            continue;
        }
        out.push(url);
        if out.len() == MAX {
            break;
        }
    }
    out
}
