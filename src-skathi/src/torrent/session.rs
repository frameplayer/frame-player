//! The librqbit session: the preferences baked into it, building it, tearing it down.

use std::sync::atomic::Ordering;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use librqbit::{Session, SessionOptions};

use super::dirs::Dirs;
use super::status::file_complete;
use super::{Inner, Open, TorrentService};

/// librqbit's own session store, inside our cache so that clearing it takes this too. A dot name, so
/// `torrent_list` skips it.
pub(super) const SESSION_DIR: &str = ".session";

/// Ports asked for, in order, before falling back to whatever the OS gives. A range of our own: a
/// router mapping, or a port somebody forwarded by hand, is worth something only if it is stable.
const LISTEN_PORTS: std::ops::Range<u16> = 42800..42900;

/// The port the incoming listener asks for: the first free one of `LISTEN_PORTS`. A listener that
/// cannot bind is fatal to the whole session, so `0` is the fallback. The probe is IPv4, the family
/// another BitTorrent client on this machine would hold; a port taken between the probe and the bind
/// is an error.
fn listen_port() -> u16 {
    LISTEN_PORTS
        .clone()
        .find(|p| std::net::TcpListener::bind((std::net::Ipv4Addr::UNSPECIFIED, *p)).is_ok())
        .unwrap_or(0)
}

/// How long `pause_restored` waits for one restored torrent to leave `Initializing`: normally one or
/// two looks, since `fastresume` leaves nothing to hash.
const RESTORE_SETTLE_TRIES: usize = 100;
const RESTORE_SETTLE_STEP: Duration = Duration::from_millis(20);

/// The preferences baked into a session when it is built: changing any means tearing it down and losing
/// the running torrent. One struct, so the reuse check in `ensure_started` is one `==` and a new
/// preference cannot be forgotten there.
#[derive(Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPrefs {
    /// Upload to other peers while streaming. Off by default — see `set_seeding`.
    pub seeding: bool,
    /// Ask the router to forward the listening port. See `set_port_forward`.
    pub port_forward: bool,
    /// How peer connections are encrypted. See `Encryption`.
    pub encryption: Encryption,
    /// `socks5://[user:pass@]host:port`, or empty for a direct connection.
    ///
    /// **It covers outgoing TCP and the HTTP announces, and nothing else**: the DHT and the UDP
    /// trackers are their own sockets, which librqbit does not send through it. The settings hint
    /// says so.
    pub proxy: String,
    /// Which interface the swarm traffic leaves by: the system route (the default, through the VPN when
    /// one is up), the way out *without* the VPN, or one named interface. See `net_route`.
    ///
    /// It scopes everything librqbit opens and our own `announce_peers`; not the loopback server,
    /// casting, the catalog or the feeds. Past the VPN the swarm sees this machine's own address,
    /// which has to be said wherever it is offered.
    #[serde(default)]
    pub route: crate::net_route::Route,
}

/// Whether to obfuscate the peer stream (MSE/PE). A vocabulary of ours rather than librqbit's: it is
/// persisted and travels over the host boundary.
///
/// The first bytes on the wire are then a Diffie-Hellman exchange rather than `\x13BitTorrent protocol`,
/// so a middlebox has nothing to match. It does **not** hide who is being talked to, nor the DHT and
/// the trackers.
#[derive(Clone, Copy, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Encryption {
    /// Plaintext only.
    Off,
    /// Prefer MSE and fall back to a plaintext redial, so no peer is lost against `Off`.
    #[default]
    On,
    /// MSE or nothing: a peer that will not encrypt is dropped.
    Only,
}

impl Encryption {
    fn mode(self) -> librqbit::MseMode {
        match self {
            Encryption::Off => librqbit::MseMode::Disabled,
            Encryption::On => librqbit::MseMode::Enabled,
            Encryption::Only => librqbit::MseMode::Forced,
        }
    }
}

impl TorrentService {
    /// The session and the HTTP server, created on first use. Takes the directories, so a test can run
    /// the whole path without an app around it.
    pub(super) async fn ensure_started(
        self: &Arc<Self>,
        dirs: &Dirs,
        prefs: &SessionPrefs,
    ) -> Result<(Arc<Session>, u16), String> {
        // The session's own directory is `state`, never the chosen root: ours always carry an explicit
        // folder, so this decides only where librqbit's store and its resume data live.
        let dir = dirs.state.clone();
        // For the whole of the build, the server included: an idle session being stopped finishes first,
        // so the port handed back is one that stays open.
        let _lifecycle = self.lifecycle.lock().await;
        let port = self.ensure_server().await?;
        // Resolved on every call: the interface "past the VPN" names is whichever is the way out right
        // now, and a session bound to another cannot send. A handful of syscalls.
        let route = prefs.route.clone();
        let device = crate::net_runtime::spawn_blocking(move || crate::net_route::resolve(&route))
            .await
            .map_err(|e| e.to_string())??;
        {
            let inner = self.inner.lock().await;
            // Only a session built with these very preferences is reused (`SessionPrefs`).
            if let Some(session) = inner.session.clone() {
                if inner.prefs == *prefs && inner.device == device {
                    return Ok((session, port));
                }
            }
        }
        self.shutdown_session().await;

        // librqbit does not create this itself: without it every torrent fails its initial check with
        // "error storing initial check bitfield".
        let session_dir = dir.join(SESSION_DIR);
        std::fs::create_dir_all(&session_dir)
            .map_err(|e| format!("cannot create the session store: {e}"))?;
        // Before the session, which would restore what this removes.
        prune_orphaned_store(&session_dir);
        let session = Session::new_with_opts(
            dir,
            SessionOptions {
                // Persistence is on for `fastresume` alone: without it librqbit re-hashes the whole
                // torrent on every open, holes included (measured: 3127 ms for a 7.5 GB season with
                // 46 MB fetched, ~2 ms with it). It also restores every torrent when the session is
                // built, hence `pause_restored` below. Data deleted behind our back is caught, not
                // served as zeros. The folder is ours, not librqbit's default in the OS's config
                // directory, so that clearing the cache takes it.
                persistence: Some(librqbit::SessionPersistenceConfig::Json {
                    folder: Some(session_dir),
                }),
                fastresume: true,
                // The DHT keeps no state of its own: its file records the port it bound and rebinds it, so
                // a session rebuilt at once hits "address already in use"; and it is written outside our
                // directory. The cost is a bootstrap of a few hundred milliseconds on a first open.
                dht: (!self.offline).then(|| librqbit::DhtSessionConfig {
                    persistence: None,
                    ..Default::default()
                }),
                disable_trackers: self.offline,
                disable_local_service_discovery: self.offline,
                // Off by default, and that default is a safety decision rather
                // than a technical one: in Germany and several other
                // jurisdictions the exposure from *uploading* copyrighted
                // material is categorically worse than from downloading it, and
                // a video player must not opt its users into that silently.
                // What the flag does is thorough — librqbit stops advertising
                // which pieces it has (no bitfield, no `have`), refuses piece
                // requests outright, and drops peers once the file is complete.
                disable_upload: !prefs.seeding,
                // Without a listener the session announces `port=0`, which trackers refuse outright,
                // leaving the DHT as the only peer source. It also lets NAT-ed seeds connect to us.
                listen: Some(librqbit::ListenerOptions {
                    // Unspecified IPv6 asks for a dual-stack socket: both families.
                    listen_addr: (std::net::Ipv6Addr::UNSPECIFIED, listen_port()).into(),
                    // Opt-in, because it makes this port reachable from the internet while the session
                    // lives. What it buys is large: of ~30 addresses one announce returned, 20–22 never
                    // answered a SYN, and can only be reached if they dial us. upnp.rs says whether the
                    // router did it; librqbit's forwarder reports to nobody.
                    enable_upnp_port_forwarding: prefs.port_forward,
                    ..Default::default()
                }),
                // The default is `Enabled` rather than `Forced`: a peer that will not encrypt is redialed
                // in the clear, so it costs nothing (see `Encryption`).
                mse_mode: prefs.encryption.mode(),
                connect: Some(librqbit::ConnectionOptions {
                    proxy_url: (!prefs.proxy.is_empty()).then(|| prefs.proxy.clone()),
                    ..Default::default()
                }),
                // librqbit's own storage holds a descriptor per file of every torrent ever added, since
                // persistence restores them all; ours opens a file when it is read (torrent_storage.rs).
                default_storage_factory: Some(crate::torrent_storage::storage_factory()),
                // `None` is the system route (see `SessionPrefs::route`).
                bind_device_name: device.clone(),
                ..Default::default()
            },
        )
        .await
        .map_err(|e| format!("torrent session failed: {e:#}"))?;

        // Before anything else can reach it: a torrent that was live when the app last closed is restored
        // live, and would talk to peers for something nobody asked to watch. `select` unpauses on demand.
        pause_restored(&session).await;

        let mut inner = self.inner.lock().await;
        inner.session = Some(session.clone());
        inner.prefs = prefs.clone();
        inner.device = device;
        Ok((session, port))
    }

    /// The port librqbit is listening on, or 0 when no session has been built, a state of its own for
    /// `upnp.rs`: nothing is mapped before the first torrent.
    pub async fn listen_port(&self) -> u16 {
        let inner = self.inner.lock().await;
        inner
            .session
            .as_ref()
            .and_then(|s| s.listen_addr().map(|a| a.port()))
            .unwrap_or(0)
    }

    /// Stop the session and forget every torrent in it. The only way to stop seeding, since
    /// `disable_upload` is fixed when it is built. What was fetched stays on disk.
    pub(super) async fn shutdown_session(&self) {
        let session = {
            let mut inner = self.inner.lock().await;
            inner.torrents.clear();
            inner.session.take()
        };
        if let Some(session) = session {
            session.stop().await;
        }
    }

    /// Stop the session once the page has no torrent in it open (`keep`), after `IDLE_GRACE`: pausing a
    /// torrent ends its peer traffic, not the DHT node, the listener or the router mapping, which belong
    /// to the session. Seeding does not keep it either: a torrent out of the keep set is paused, and a
    /// paused one uploads nothing.
    ///
    /// The loopback server goes with it, and the next add starts both again; the storage screens and
    /// `torrent_offline_file` read the disk without a session.
    ///
    /// Checked at the end of the grace: an add begun since (`idle_epoch`, `adding`), a `keep` since or a
    /// torrent open leaves it up, as one being cast is: the page keeps its file loaded, paused. Decided and stopped under `lifecycle`, so an add arriving meanwhile
    /// waits and builds a fresh session.
    pub(super) fn stop_when_idle(self: &Arc<Self>) {
        let epoch = self.idle_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let me = self.clone();
        crate::net_runtime::spawn(async move {
            tokio::time::sleep(me.idle_grace).await;
            me.idle_check(epoch).await;
        });
    }

    /// What the page has open, said whole: replaces the last set, has the session brought in line with it
    /// (`reconcile`) and schedules the idle check. The set is written here, on the page's thread, so two
    /// calls are applied in the order the page made them.
    pub fn keep(self: &Arc<Self>, keep: HashSet<String>, playing: Option<(String, usize)>) {
        *self.open.lock().unwrap_or_else(|p| p.into_inner()) = Open { keep, playing };
        let me = self.clone();
        crate::net_runtime::spawn(async move { me.reconcile().await });
        self.stop_when_idle();
    }

    /// Bring the session in line with what the page has open, under `gate`.
    ///
    /// **A torrent that leaves the set is paused**, whichever way it left; safe at once, because the set
    /// holds the torrent of mpv's path. **One this paused is unpaused only once mpv plays a file of it
    /// that still needs data** (`playing`): its stream may wait on a missing piece with no new request
    /// to unpause it. Back in the set for any other reason it stays paused, or its old selection would
    /// download the previous episode. A torrent this did not pause is left to `select`.
    ///
    /// Every pause and unpause made for the set happens here, one reconcile at a time, each reading the
    /// set as it is *then*; every change of the set spawns one, which runs after the one in progress. So
    /// the last one leaves the session as the newest set says, whatever the interleaving.
    pub(super) async fn reconcile(&self) {
        let mut paused = self.gate.lock().await;
        let open = self.open.lock().unwrap_or_else(|p| p.into_inner()).clone();
        #[cfg(test)]
        {
            let hook = {
                let mut hook = self.reconcile_hook.lock().unwrap_or_else(|p| p.into_inner());
                match hook.take() {
                    Some((set, reached, go)) if set == open => Some((reached, go)),
                    other => {
                        *hook = other;
                        None
                    }
                }
            };
            if let Some((reached, go)) = hook {
                let _ = reached.send(());
                let _ = go.await;
            }
        }
        // The handles only: a pause waits on the torrent's own lock, which a stream read holds through
        // its `pread`, and `inner` must not wait with it.
        let (session, torrents) = {
            let inner = self.inner.lock().await;
            let torrents: Vec<_> = inner
                .torrents
                .iter()
                .map(|(hash, e)| (hash.clone(), e.handle.clone()))
                .collect();
            (inner.session.clone(), torrents)
        };
        let Some(session) = session else {
            paused.clear();
            return;
        };
        paused.retain(|hash| torrents.iter().any(|(h, _)| h == hash));
        for (hash, handle) in torrents {
            if open.keep.contains(&hash) {
                let reading = matches!(&open.playing, Some((h, index))
                    if *h == hash && !file_complete(&handle, *index));
                if reading && paused.remove(&hash) && handle.is_paused() {
                    let _ = session.unpause(&handle).await;
                }
            } else if !handle.is_paused() && session.pause(&handle).await.is_ok() {
                paused.insert(hash);
            }
        }
    }

    /// Whether any torrent in the session is one the page has open.
    fn is_open(&self, inner: &Inner) -> bool {
        let open = self.open.lock().unwrap_or_else(|p| p.into_inner());
        inner.torrents.keys().any(|h| open.keep.contains(h))
    }

    /// The decision `stop_when_idle` makes at the end of its grace, for the check scheduled as `epoch`;
    /// apart so a test need not race a timer. Answers whether it stopped.
    pub(super) async fn idle_check(&self, epoch: u64) -> bool {
        if self.idle_epoch.load(Ordering::SeqCst) != epoch {
            return false;
        }
        let _lifecycle = self.lifecycle.lock().await;
        // Under the reconcile's lock too: never between a change of the set and its reconcile.
        let mut paused = self.gate.lock().await;
        if self.adding.load(Ordering::SeqCst) > 0 || self.idle_epoch.load(Ordering::SeqCst) != epoch {
            return false;
        }
        let idle = {
            let inner = self.inner.lock().await;
            // The server counts on its own: an add that failed building the session has started it.
            (inner.session.is_some() || inner.port != 0)
                && !self.is_open(&inner)
        };
        if idle {
            eprintln!("[torrent] no torrent open: stopping the session");
            self.shutdown_session().await;
            self.stop_server().await;
            paused.clear();
        }
        idle
    }

    /// Apply the seeding preference to whatever is running. Turning it **off has to take effect now**: a
    /// switch reading "off" while pieces still go out would be a lie about the one behavior with legal
    /// weight. That costs the current stream, which the settings hint warns about.
    pub async fn set_seeding(self: &Arc<Self>, seeding: bool) -> bool {
        self.rebuild_if(|inner| inner.prefs.seeding != seeding).await
    }

    /// The port-mapping preference, on the same terms: "off" over a router still forwarding the port would
    /// be a lie about what this machine exposes. The mapping lapses by itself once the forwarder stops
    /// renewing it (a 60 s lease).
    pub async fn set_port_forward(self: &Arc<Self>, on: bool) -> bool {
        self.rebuild_if(|inner| inner.prefs.port_forward != on).await
    }

    /// The proxy preference, on the same terms: "through this proxy" while pieces still arrive straight
    /// from the swarm would be a lie about where this machine's traffic goes.
    pub async fn set_proxy(self: &Arc<Self>, url: String) -> bool {
        self.rebuild_if(|inner| inner.prefs.proxy != url).await
    }

    /// The encryption preference, on the same terms.
    pub async fn set_encryption(self: &Arc<Self>, mode: Encryption) -> bool {
        self.rebuild_if(|inner| inner.prefs.encryption != mode).await
    }

    /// The route preference, on the same terms: "through the VPN" while pieces still arrive past it would
    /// be a lie.
    pub async fn set_route(self: &Arc<Self>, route: crate::net_route::Route) -> bool {
        self.rebuild_if(|inner| inner.prefs.route != route).await
    }

    /// Tear the session down when a preference baked into it has changed; returns whether it did. The
    /// idle check is scheduled after it, so the loopback server stays for a torrent opened again within
    /// the grace and goes with nothing opened.
    async fn rebuild_if(self: &Arc<Self>, changed: impl FnOnce(&Inner) -> bool) -> bool {
        let _lifecycle = self.lifecycle.lock().await;
        let needed = {
            let inner = self.inner.lock().await;
            inner.session.is_some() && changed(&inner)
        };
        if needed {
            self.shutdown_session().await;
            self.stop_when_idle();
        }
        needed
    }
}

/// Pause everything the session restored from its own store. Through the public `Api`, the only way to
/// enumerate a session's torrents from outside.
async fn pause_restored(session: &Arc<Session>) {
    let api = librqbit::Api::new(session.clone(), None);
    let ids: Vec<_> = api
        .api_torrent_list()
        .torrents
        .into_iter()
        .filter_map(|t| t.id)
        .collect();

    for id in ids {
        let id = librqbit::api::TorrentIdOrHash::Id(id);
        // Wait for it to initialize first: librqbit refuses to pause a torrent in `Initializing`, which
        // then goes live if the store said it was running. A couple of milliseconds with `fastresume`.
        for _ in 0..RESTORE_SETTLE_TRIES {
            match api.api_stats_v1(id) {
                Ok(st) if !matches!(st.state.to_string().as_str(), "initializing") => break,
                Ok(_) => tokio::time::sleep(RESTORE_SETTLE_STEP).await,
                Err(_) => break,
            }
        }
        if let Err(e) = api.api_torrent_action_pause(id).await {
            // Already paused is the success case, and librqbit spells it two ways: "not live" from the
            // state machine, "torrent is already paused" from the action itself.
            let msg = format!("{e:#}");
            if !msg.contains("not live") && !msg.contains("already paused") {
                eprintln!("[torrent] pausing a restored torrent failed: {msg}");
            }
        }
    }
}

/// Forget the torrents in librqbit's store whose data folder is gone: a restore recreates the folder,
/// so such a torrent would come back as a nameless empty copy of itself at every launch. A missing
/// folder is unambiguous: every folder here is ours, and a restored torrent has its own recreated.
///
/// The store is read as plain JSON, librqbit's types being private: `{"torrents": {<id>: {info_hash,
/// output_folder, …}}}`, beside one `<hash>.torrent` and one `<hash>.bitv` per entry. Anything
/// unparseable is left as it is: skipping costs a ghost row, guessing wrong a downloaded season.
fn prune_orphaned_store(session_dir: &std::path::Path) {
    let db_path = session_dir.join("session.json");
    let Ok(text) = std::fs::read_to_string(&db_path) else {
        return;
    };
    let Ok(mut db) = serde_json::from_str::<serde_json::Value>(&text) else {
        eprintln!("[torrent] the session store did not parse; leaving it alone");
        return;
    };
    let Some(torrents) = db.get_mut("torrents").and_then(|t| t.as_object_mut()) else {
        return;
    };

    let mut dropped = Vec::new();
    torrents.retain(|_, t| {
        // An entry that does not say where its data is cannot be judged, so it stays.
        let Some(folder) = t.get("output_folder").and_then(|f| f.as_str()) else {
            return true;
        };
        if std::path::Path::new(folder).is_dir() {
            return true;
        }
        if let Some(hash) = t.get("info_hash").and_then(|h| h.as_str()) {
            dropped.push(hash.to_ascii_lowercase());
        }
        false
    });
    if dropped.is_empty() {
        return;
    }

    // Temp file, then rename: every torrent on this machine is restored from this store.
    let tmp = db_path.with_extension("json.pruning");
    let Ok(bytes) = serde_json::to_vec(&db) else {
        return;
    };
    if std::fs::write(&tmp, bytes).is_err() || std::fs::rename(&tmp, &db_path).is_err() {
        eprintln!("[torrent] could not rewrite the session store");
        let _ = std::fs::remove_file(&tmp);
        return;
    }
    for hash in &dropped {
        // librqbit's resume data and metadata; the copy in `.meta` is ours and `forget` removes it.
        let _ = std::fs::remove_file(session_dir.join(format!("{hash}.torrent")));
        let _ = std::fs::remove_file(session_dir.join(format!("{hash}.bitv")));
    }
    eprintln!(
        "[torrent] dropped {} torrent(s) from the session store: the data is gone",
        dropped.len()
    );
}
