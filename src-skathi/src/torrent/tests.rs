use super::*;

use std::time::Duration;

use super::dirs::{find_folder, folder_for, meta_path, Dirs};
use super::session::{Encryption, SESSION_DIR};

/// Held by every test that builds a session: `listen_port` probes a port and the session binds it a moment
/// later, so two sessions starting at once both see 42800 free. The player has one session. Poisoning is
/// ignored: one failed test must not fail the rest.
fn one_session_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SESSION: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SESSION.lock().unwrap_or_else(|e| e.into_inner())
}

/// The whole thing against a real swarm, reading bytes out of the middle of the file, which is what a seek is.
///
/// ```bash
/// FP_TEST_MAGNET=1 cargo test --bin frameplayer torrent::tests::sintel_smoke -- --nocapture
/// ```
///
/// Off by default: it needs the network, a live swarm and up to a minute. `FP_TEST_MAGNET=1` is Sintel, a
/// Creative Commons film; it also takes a **real magnet**, and `FP_TEST_FILE_INDEX` picks a file out of it.
/// `FP_TEST_PROBE` (`1`, or `all` for every file) dumps the container's own view with `ffprobe` on PATH,
/// chapters included: "is this torrent's file broken or is it us". `swarm_probe` says *why* one is not
/// downloading.
#[test]
fn sintel_smoke() {
    let Ok(arg) = std::env::var("FP_TEST_MAGNET") else {
        return;
    };
    let _session = one_session_at_a_time();
    const SINTEL: &str = "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10\
        &dn=Sintel&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce\
        &tr=udp%3A%2F%2Fexplodie.org%3A6969";
    let magnet = if arg == "1" { SINTEL.to_string() } else { arg };

    // The host's network runtime: `ensure_started` spawns the server on it.
    crate::net_runtime::block_on(async {
        let dir = std::env::temp_dir().join("frameplayer-torrent-smoke");
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = Dirs::single(dir.clone());
        let service = Arc::new(TorrentService::default());

        // `FP_TEST_MSE=only` proves the encryption interoperates with the real world: every peer that
        // will not do MSE is dropped. `off` is the control.
        let prefs = SessionPrefs {
            encryption: match std::env::var("FP_TEST_MSE").unwrap_or_default().as_str() {
                "only" => Encryption::Only,
                "off" => Encryption::Off,
                _ => Encryption::On,
            },
            // `FP_TEST_ROUTE=direct` (or an interface name) checks the bypass with a VPN up: bytes arriving
            // means they arrived past the tunnel.
            route: match std::env::var("FP_TEST_ROUTE").unwrap_or_default().as_str() {
                "" => crate::net_route::Route::Auto,
                "direct" => crate::net_route::Route::Direct,
                name => crate::net_route::Route::Iface { name: name.into() },
            },
            ..Default::default()
        };
        let t0 = std::time::Instant::now();
        // Never seeds: a test must not quietly upload to strangers.
        let info = service.add(&dirs, magnet, &prefs).await.expect("resolve failed");
        println!("resolved in {:?}: {:?}", t0.elapsed(), info.name);
        for f in &info.files {
            println!("  [{}] {} ({} bytes)\n      {}", f.index, f.path, f.size, f.url);
        }

        let video = match std::env::var("FP_TEST_FILE_INDEX") {
            Ok(i) => {
                let i: usize = i.parse().expect("FP_TEST_FILE_INDEX is not a number");
                info.files
                    .iter()
                    .find(|f| f.index == i)
                    .expect("no such file index")
                    .clone()
            }
            Err(_) => info
                .files
                .iter()
                .max_by_key(|f| f.size)
                .expect("no files")
                .clone(),
        };
        println!("\n--- streaming [{}] {} ---", video.index, video.path);

        // The tail (what ffmpeg asks for first on an MP4, the far end of a file nobody has downloaded)
        // and a chunk from the middle (a cold seek). Clamped: Sintel ships ten subtitles of ~1.5 KB.
        let chunk = (64 * 1024u64).min(video.size);
        for (label, range) in [
            ("tail", format!("bytes=-{chunk}")),
            ("middle", {
                let mid = (video.size / 2).min(video.size - chunk);
                format!("bytes={}-{}", mid, mid + chunk - 1)
            }),
        ] {
            let t = std::time::Instant::now();
            let res = reqwest::Client::new()
                .get(&video.url)
                .header("Range", &range)
                .send()
                .await
                .expect("request failed");
            assert_eq!(res.status().as_u16(), 206, "{label}: expected 206");
            let bytes = res.bytes().await.expect("body failed");
            println!("{label} ({range}): {} bytes in {:?}", bytes.len(), t.elapsed());
            assert_eq!(bytes.len() as u64, chunk, "{label}: short read");
        }

        // The storage UI looks at the same thing the streaming code wrote.
        let listed = service.list(&dirs);
        println!("\n--- torrent_list ---");
        for row in &listed {
            println!("  {} hash={:?} size={}", row.folder, row.info_hash, row.size);
        }
        assert!(
            listed
                .iter()
                .any(|r| r.info_hash.as_deref() == Some(info.info_hash.as_str())),
            "the streaming torrent is missing from torrent_list"
        );

        let status = service.status(&info.info_hash, video.index).await;
        println!(
            "state={} peers={} down={:.1} KB/s file={}/{}",
            status.state,
            status.peers,
            status.down_bps / 1024.0,
            status.file_done,
            status.file_size
        );

        // The buffer map, through the call the seekbar polls. A bit order that disagreed with the piece
        // index would still give a plausible list of bands in the wrong places; the **tail** was
        // fetched above, so a correct map ends at the end of the file.
        let bands = service.buffered(&info.info_hash, video.index).await;
        println!("buffered: {bands:?}");
        assert!(!bands.is_empty(), "nothing buffered after two reads");
        for (s, e) in &bands {
            assert!(
                (0.0..=1.0).contains(s) && (0.0..=1.0).contains(e) && s < e,
                "band out of range: {s}..{e}"
            );
        }
        assert!(
            bands.windows(2).all(|w| w[0].1 < w[1].0),
            "bands are unsorted or touching, which the merge should have joined"
        );
        assert!(
            bands.last().unwrap().1 > 0.999,
            "the tail was read but the map does not reach the end of the file: {bands:?}"
        );

        // Read through the server mpv uses, by the same libavformat: a chapter list wrong *here* is
        // wrong in the file.
        let probe = std::env::var("FP_TEST_PROBE").unwrap_or_default();
        let targets: Vec<&TorrentFile> = match probe.as_str() {
            "" => vec![],
            "all" => info.files.iter().collect(),
            _ => vec![&video],
        };
        for f in targets {
            println!("\n--- ffprobe [{}] {} ---", f.index, f.path);
            let out = std::process::Command::new("ffprobe")
                .args([
                    "-v", "error",
                    "-show_entries",
                    "format=duration,start_time:chapter=start_time,end_time",
                    "-of", "compact=p=1:nk=0",
                    &f.url,
                ])
                .output();
            match out {
                Ok(o) => {
                    print!("{}", String::from_utf8_lossy(&o.stdout));
                    let err = String::from_utf8_lossy(&o.stderr);
                    if !err.trim().is_empty() {
                        println!("stderr: {}", err.trim());
                    }
                }
                Err(e) => println!("ffprobe unavailable: {e}"),
            }
        }
    });
}

/// Watch a swarm for a minute: peers found, peers connected, rate, pieces. For a torrent that does not
/// stream: an empty swarm and one connected peer of twenty look identical in the UI. Off by default.
///
/// ```bash
/// FP_TEST_SWARM='magnet:?xt=…' cargo test --bin frameplayer torrent::tests::swarm_probe -- --nocapture
/// ```
#[test]
fn swarm_probe() {
    let Ok(magnet) = std::env::var("FP_TEST_SWARM") else {
        return;
    };
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let dir = std::env::temp_dir().join("frameplayer-swarm-probe");
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = Dirs::single(dir.clone());
        let service = Arc::new(TorrentService::default());

        let info = service
            .add(&dirs, magnet, &SessionPrefs::default())
            .await
            .expect("resolve failed");
        let file = info
            .files
            .iter()
            .max_by_key(|f| f.size)
            .expect("no files")
            .clone();
        println!(
            "{:?}\n  [{}] {} ({} bytes)",
            info.name, file.index, file.path, file.size
        );

        // Started the way playback starts it: one Range request for the head, left running.
        let url = file.url.clone();
        crate::net_runtime::spawn(async move {
            match reqwest::Client::new()
                .get(&url)
                .header("Range", "bytes=0-1048575")
                .send()
                .await
            {
                Ok(r) => {
                    let status = r.status();
                    let n = r.bytes().await.map(|b| b.len()).unwrap_or(0);
                    println!("  [read] {status} {n} bytes");
                }
                Err(e) => println!("  [read] failed: {e}"),
            }
        });

        let (session, handle) = {
            let inner = service.inner.lock().await;
            (
                inner.session.clone().unwrap(),
                inner.torrents[&info.info_hash].handle.clone(),
            )
        };
        let api = librqbit::Api::new(session, None);
        let id = librqbit::api::TorrentIdOrHash::Id(handle.id());

        for i in 0..60 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let s = service.status(&info.info_hash, file.index).await;
            let bands = service.buffered(&info.info_hash, file.index).await;
            let agg = handle
                .stats()
                .live
                .map(|l| {
                    let p = l.snapshot.peer_stats;
                    format!(
                        "queued={} connecting={} live={} dead={} not_needed={}",
                        p.queued, p.connecting, p.live, p.dead, p.not_needed
                    )
                })
                .unwrap_or_default();
            println!(
                "{i:>3}s state={:<12} seen={:<4} down={:>8.1} KB/s file={}/{} bands={} {agg} err={:?}",
                s.state,
                s.peers_seen,
                s.down_bps / 1024.0,
                s.file_done,
                s.file_size,
                bands.len(),
                s.error
            );
        }

        // Which of the seen peers were tried, how often they errored, and whether any chunk came from
        // them. `PeerStatsFilter` is not exported but is `Deserialize`, so it is built from JSON.
        let filter = serde_json::from_str(r#"{"state":"All"}"#).unwrap();
        if let Ok(snap) = api.api_peer_stats(id, filter) {
            println!("\n--- per peer ---");
            for (addr, st) in &snap.peers {
                let c = &st.counters;
                println!(
                    "  {addr:<24} {:<12} attempts={} conns={} errors={} chunks={} bytes={}",
                    st.state,
                    c.connection_attempts,
                    c.connections,
                    c.errors,
                    c.fetched_chunks,
                    c.fetched_bytes
                );
            }
        }
    });
}

/// Opening a torrent must not cost the weight of the torrent: librqbit stretches every file to its full
/// length unless told which are wanted, and `only_files: Some(vec![])` at `add` prevents it. Length rather
/// than allocated blocks: blocks are free on APFS and would make this pass there.
#[test]
fn an_unopened_torrent_allocates_nothing() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-prealloc-torrent");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();

        let payload: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("ep1.mkv"), &payload).unwrap();
        std::fs::write(stage.join("ep2.mkv"), &payload).unwrap();

        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("season"),
                piece_length: Some(32 * 1024),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();

        // The metadata is cached, the data thrown away: a torrent nobody has downloaded yet.
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        std::fs::remove_dir_all(&stage).unwrap();

        let service = Arc::new(TorrentService::default());
        let info = service
            .add(&Dirs::single(base.clone()), format!("magnet:?xt=urn:btih:{hash}"), &SessionPrefs::default())
            .await
            .expect("add failed");
        assert_eq!(info.files.len(), 2);

        // `add` returns while the torrent is still `Initializing`, and the preallocation happens at the
        // *end* of that phase: checked straight after `add`, this passes without the fix.
        let handle = {
            let inner = service.inner.lock().await;
            inner.torrents[&info.info_hash].handle.clone()
        };
        service.wait_ready(&handle).await.expect("never initialized");

        for file in &info.files {
            let path = folder_for(&Dirs::single(base.clone()), &hash, None).join(&file.path);
            let meta = std::fs::metadata(&path)
                .unwrap_or_else(|e| panic!("no file at {}: {e}", path.display()));
            assert_eq!(
                meta.len(),
                0,
                "{} was preallocated to {} bytes — only_files is not empty at add",
                file.path,
                meta.len()
            );
        }

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A file already on disk is served without touching the swarm, proved offline: the torrent never leaves
/// `paused`, and the bytes served are the right ones. Easy to break by reordering `select`.
#[test]
fn complete_file_needs_no_swarm() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-offline-torrent");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();

        // Larger than one piece, so the read spans a few.
        let payload: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("clip.mkv"), &payload).unwrap();

        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("offline"),
                piece_length: Some(32 * 1024),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();

        // The data where `add` will look for it, the metadata where the cache lives.
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();

        let service = Arc::new(TorrentService::default());
        // No trackers: if anything reached for the network, this would hang rather than pass.
        let info = service
            .add(&Dirs::single(base.clone()), format!("magnet:?xt=urn:btih:{hash}"), &SessionPrefs::default())
            .await
            .expect("add failed");
        assert_eq!(info.files.len(), 1);

        let file = &info.files[0];
        let res = reqwest::Client::new()
            .get(&file.url)
            .header("Range", "bytes=100000-100999")
            .send()
            .await
            .expect("request failed");
        assert_eq!(res.status().as_u16(), 206);
        let body = res.bytes().await.unwrap();
        assert_eq!(
            &body[..],
            &payload[100_000..101_000],
            "served the wrong bytes"
        );

        let local = service
            .local_path(&Dirs::single(base.clone()), &info.info_hash, file.index)
            .await
            .expect("local_path found nothing");
        // Staged as a bare info hash and found under the readable name `add` gave it. Spelled out
        // rather than resolved with `folder_for`, which would agree with whatever the code did.
        assert_eq!(
            local.path,
            base.join(format!("offline [{hash}]"))
                .join("clip.mkv")
                .to_string_lossy()
        );
        assert!(local.complete, "a fully seeded file reported incomplete");

        // Still paused: `select` never unpaused it, and no peer was contacted.
        let status = service.status(&info.info_hash, file.index).await;
        assert_eq!(status.state, "paused", "a complete file started the swarm");
        assert_eq!(status.peers, 0);
        assert_eq!(status.file_done, payload.len() as u64);

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A restored torrent must come back still, and must not be re-hashed: the two halves of `fastresume`,
/// pinned offline.
#[test]
fn restored_torrents_start_paused() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-resume-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        let payload: Vec<u8> = (0..2_000_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("clip.mkv"), &payload).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("resume"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let magnet = format!("magnet:?xt=urn:btih:{hash}");

        // First run: just add it, so the store is seeded.
        let first = Arc::new(TorrentService::default());
        let info = first.add(&Dirs::single(base.clone()), magnet.clone(), &SessionPrefs::default()).await.unwrap();
        first.shutdown_session().await;

        // Then say it was RUNNING when the app closed. librqbit honors the flag, so without
        // `pause_restored` this comes back live.
        let store = base.join(SESSION_DIR);
        let mut patched = false;
        for entry in std::fs::read_dir(&store).unwrap().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            if text.contains("\"is_paused\":true") {
                std::fs::write(&path, text.replace("\"is_paused\":true", "\"is_paused\":false"))
                    .unwrap();
                patched = true;
            }
        }
        assert!(patched, "the session store did not record a paused flag");

        // Second run: a fresh service over the same store.
        let second = Arc::new(TorrentService::default());
        second.add(&Dirs::single(base.clone()), magnet, &SessionPrefs::default()).await.unwrap();
        let status = second.status(&info.info_hash, 0).await;
        assert_eq!(
            status.state, "paused",
            "a torrent recorded as running came back running"
        );
        assert_eq!(status.peers, 0);
        // And the resume data survived: it knows it holds the file.
        assert_eq!(status.file_done, payload.len() as u64);
        second.shutdown_session().await;

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// What the engine holds of the first file once it has finished checking it.
async fn checked(service: &TorrentService, hash: &str) -> u64 {
    for _ in 0..200 {
        let status = service.status(hash, 0).await;
        if status.state == "paused" {
            return status.file_done;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the check did not end");
}

/// **Resume data is believed only while the file still matches it.** The first piece held of every file is
/// hashed on the next open, so a file changed between two runs is checked whole and its bad piece fetched
/// again. A fix of ours in the vendored crate (`vendor/README.md`).
#[test]
fn damaged_data_is_not_taken_for_held() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-damaged-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        let mut payload: Vec<u8> = (0..2_000_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("clip.mkv"), &payload).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("damaged"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let magnet = format!("magnet:?xt=urn:btih:{hash}");

        let first = Arc::new(TorrentService::default());
        let info = first.add(&Dirs::single(base.clone()), magnet.clone(), &SessionPrefs::default()).await.unwrap();
        assert_eq!(checked(&first, &info.info_hash).await, payload.len() as u64);
        first.shutdown_session().await;

        // One byte, and the length stays.
        payload[100] ^= 0xff;
        let folder = find_folder(std::slice::from_ref(&base), &hash).unwrap();
        std::fs::write(folder.join("clip.mkv"), &payload).unwrap();

        let second = Arc::new(TorrentService::default());
        second.add(&Dirs::single(base.clone()), magnet, &SessionPrefs::default()).await.unwrap();
        assert_eq!(checked(&second, &info.info_hash).await, payload.len() as u64 - 65536);
        second.shutdown_session().await;

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A deleted torrent must not come back: without `prune_orphaned_store` the next session's restore recreates
/// the folder and every file in it, a nameless zero-byte torrent.
#[test]
fn deleted_torrent_does_not_come_back() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-ghost-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::write(stage.join("clip.mkv"), vec![7u8; 300_000]).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("ghost"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let magnet = format!("magnet:?xt=urn:btih:{hash}");

        // First run: opened once, which is what puts it in the store.
        let first = Arc::new(TorrentService::default());
        first.add(&Dirs::single(base.clone()), magnet.clone(), &SessionPrefs::default()).await.unwrap();
        first.shutdown_session().await;
        let store = base.join(SESSION_DIR).join("session.json");
        assert!(
            std::fs::read_to_string(&store).unwrap().contains(&hash),
            "the store did not record the torrent, so this proves nothing"
        );

        // Deleted in a later run whose session was never built: only the directory goes.
        let second = Arc::new(TorrentService::default());
        // By the folder's own name, as `list` gives it: the open above renamed it.
        let folder = find_folder(std::slice::from_ref(&base), &hash).expect("no folder for the torrent");
        let folder = folder.file_name().unwrap().to_string_lossy().into_owned();
        second.forget(&Dirs::single(base.clone()), &base.join(&folder).to_string_lossy()).await.unwrap();
        assert!(find_folder(std::slice::from_ref(&base), &hash).is_none());
        assert!(!meta.exists(), "the cached metadata outlived the torrent");

        let third = Arc::new(TorrentService::default());
        third.ensure_started(&Dirs::single(base.clone()), &SessionPrefs::default()).await.unwrap();
        assert!(
            find_folder(std::slice::from_ref(&base), &hash).is_none(),
            "the deleted torrent was restored and its folder recreated"
        );
        assert!(
            !std::fs::read_to_string(&store).unwrap().contains(&hash),
            "the deleted torrent is still in the session store"
        );
        assert!(!base.join(SESSION_DIR).join(format!("{hash}.bitv")).exists());
        third.shutdown_session().await;

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A torrent on this disk names itself, with no record on our side: the page's record is per webview, and
/// two builds of the player share the data and not the names.
#[test]
fn disk_names_itself() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-naming-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::write(stage.join("clip.mkv"), vec![1u8; 200_000]).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("The Show S01 [1080p]"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();

        let service = Arc::new(TorrentService::default());
        let unnamed = service.list(&Dirs::single(base.clone()));
        assert_eq!(unnamed.len(), 1);
        assert_eq!(
            unnamed[0].name, None,
            "a name was produced with no metadata to produce it from"
        );

        // The cache `add` writes for its own sake: no session, no swarm.
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let named = service.list(&Dirs::single(base.clone()));
        assert_eq!(named[0].name.as_deref(), Some("The Show S01 [1080p]"));
        assert_eq!(named[0].info_hash.as_deref(), Some(hash.as_str()));

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// With a session running, deleting takes the torrent out of its store there and then. The case is a torrent
/// the session **restored**, which is in the store and not in `inner.torrents`.
#[test]
fn forget_removes_a_restored_torrent_from_the_store() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-forget-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::write(stage.join("clip.mkv"), vec![3u8; 300_000]).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("forget"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        // The metadata cache, so this needs no swarm.
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();

        let first = Arc::new(TorrentService::default());
        first
            .add(&Dirs::single(base.clone()), format!("magnet:?xt=urn:btih:{hash}"), &SessionPrefs::default())
            .await
            .unwrap();
        first.shutdown_session().await;

        // A later run: the torrent is in the session only because it was restored.
        let second = Arc::new(TorrentService::default());
        second.ensure_started(&Dirs::single(base.clone()), &SessionPrefs::default()).await.unwrap();
        let folder = find_folder(std::slice::from_ref(&base), &hash).expect("no folder for the torrent");
        let folder = folder.file_name().unwrap().to_string_lossy().into_owned();
        second.forget(&Dirs::single(base.clone()), &base.join(&folder).to_string_lossy()).await.unwrap();

        let store = base.join(SESSION_DIR).join("session.json");
        assert!(
            !std::fs::read_to_string(&store).unwrap().contains(&hash),
            "a restored torrent was deleted from disk but not from the store"
        );
        second.shutdown_session().await;

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A torrent's folder is known before any of its files are, for a cast to ask whether the download is
/// private. Only a folder that is there is answered: a guess would name the current root.
#[test]
fn torrent_folder_is_the_one_on_disk_or_not_known() {
    use super::commands::torrent_folder_in;
    use std::path::PathBuf;
    const HASH: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";
    /// Removed when the test ends, a failed assertion included.
    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let base = std::env::temp_dir().join(format!("frameplayer-torrent-folder-{}-{nanos}", std::process::id()));
    // Made here and by nobody else: the guard removes only a directory this run created.
    std::fs::create_dir(&base).unwrap();
    let base = Scratch(base);
    let old = base.0.join("old");
    let root = base.0.join("root");
    let state = base.0.join("state");
    for d in [&old, &root, &state] {
        std::fs::create_dir_all(d).unwrap();
    }
    let dirs = Dirs {
        state: state.clone(),
        root: root.clone(),
        roots: vec![root.clone(), old.clone(), state.clone()],
        unreachable: false,
    };

    // Nothing on disk yet: not known. A torrent added without a hash lies under its own name in
    // `state`, not in `root`.
    std::fs::create_dir_all(state.join("Some Film")).unwrap();
    assert_eq!(torrent_folder_in(&dirs, HASH), None);

    // Data written before the root changed is found where it is: an excluded old root must not read
    // as the public new one.
    let moved = old.join(format!("Some Film [{}]", HASH.to_ascii_uppercase()));
    std::fs::create_dir_all(&moved).unwrap();
    assert_eq!(PathBuf::from(torrent_folder_in(&dirs, HASH).unwrap()), moved);

    // Not a hash: no folder.
    assert_eq!(torrent_folder_in(&dirs, "../etc"), None);
}

/// The session goes when the last torrent is let go of, and comes back with the next one. Offline. The
/// decision is made with `idle_check` at moments the test chooses; the timer itself is checked last, on a
/// service with a short grace.
#[test]
fn an_idle_session_stops_and_comes_back() {
    use std::io::{Read as _, Write as _};
    use std::sync::atomic::Ordering;
    let _session = one_session_at_a_time();
    /// Removed when the test ends, a failed assertion included.
    struct Scratch(std::path::PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let scratch = std::env::temp_dir().join(format!("frameplayer-idle-session-{}-{nanos}", std::process::id()));
    // Made here and by nobody else: the guard removes only a directory this run created.
    std::fs::create_dir(&scratch).unwrap();
    let scratch = Scratch(scratch);
    crate::net_runtime::block_on(async {
        let base = scratch.0.clone();
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        let payload: Vec<u8> = (0..100_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("clip.mkv"), &payload).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("idle"),
                piece_length: Some(32 * 1024),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let magnet = format!("magnet:?xt=urn:btih:{hash}");
        // A second torrent with none of its data here: started, it stays live, which is what pausing is
        // seen on. A complete one pauses itself as soon as it starts.
        let partial_stage = base.join("partial-stage");
        std::fs::create_dir_all(&partial_stage).unwrap();
        std::fs::write(partial_stage.join("other.mkv"), vec![7u8; 100_000]).unwrap();
        let partial = librqbit::create_torrent(
            &partial_stage,
            librqbit::CreateTorrentOptions {
                name: Some("partial"),
                piece_length: Some(32 * 1024),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let partial_hash = partial.info_hash().as_string();
        std::fs::remove_dir_all(&partial_stage).unwrap();
        let partial_meta = meta_path(&base, &partial_hash);
        std::fs::write(&partial_meta, partial.as_bytes().unwrap()).unwrap();
        let partial_magnet = format!("magnet:?xt=urn:btih:{partial_hash}");
        let dirs = Dirs::single(base.clone());
        let epoch = |s: &TorrentService| s.idle_epoch.load(Ordering::SeqCst);
        let open = |hashes: &[&str]| hashes.iter().map(|h| h.to_string()).collect::<HashSet<String>>();

        // A grace no timer reaches while the test runs: every check below is made by hand.
        let service = Arc::new(TorrentService {
            idle_grace: Duration::from_secs(3600),
            offline: true,
            ..Default::default()
        });
        let info = service.add(&dirs, magnet.clone(), &SessionPrefs::default()).await.unwrap();
        let bt_port = service.listen_port().await;
        assert_ne!(bt_port, 0, "no listener after an add");

        // Open: the check finds it and leaves the session up.
        service.keep(open(&[&info.info_hash]), None);
        assert!(!service.idle_check(epoch(&service)).await, "an open torrent lost its session");

        // Let go of, then reopened before the check that scheduled.
        service.release(&info.info_hash).await;
        service.keep(open(&[]), None);
        let scheduled = epoch(&service);
        let again = service.add(&dirs, magnet.clone(), &SessionPrefs::default()).await.unwrap();
        service.keep(open(&[&again.info_hash]), None);
        assert_eq!(again.files[0].url, info.files[0].url, "a reopen rebuilt the server");
        assert!(!service.idle_check(scheduled).await, "the earlier check outlived the reopen");
        // A late release decides nothing: an open torrent is not paused by it, seen on the partial one.
        let other = service.add(&dirs, partial_magnet, &SessionPrefs::default()).await.unwrap();
        service.keep(open(&[&again.info_hash, &other.info_hash]), Some((other.info_hash.clone(), 0)));
        let handle = service.select(&other.info_hash, 0).await.unwrap();
        assert!(!handle.is_paused(), "selecting a missing file did not start the torrent");
        service.release(&info.info_hash).await;
        service.release(&other.info_hash).await;
        assert!(!handle.is_paused(), "a late release paused an open torrent");
        assert!(!service.idle_check(epoch(&service)).await, "a late release stopped an open torrent");
        // The set's changes in any order, each settled by a reconcile made here (idempotent, so the
        // spawned ones change nothing after it): the session ends as the newest set says.
        let other_open = open(&[&again.info_hash, &other.info_hash]);
        let play = Some((other.info_hash.clone(), 0));
        let other_gone = open(&[&again.info_hash]);
        // Let go of: paused.
        service.keep(other_gone.clone(), None);
        service.reconcile().await;
        assert!(handle.is_paused(), "a torrent that left the set was not paused");
        // Back in the set but not what mpv plays (the file picker showing it): left paused.
        service.keep(other_open.clone(), None);
        service.reconcile().await;
        assert!(handle.is_paused(), "a torrent only the picker holds was started again");
        // Reopened and played after the pause: started again, with no request to do it.
        service.keep(other_open.clone(), play.clone());
        service.reconcile().await;
        assert!(!handle.is_paused(), "a pause that crossed a reopen was left in place");
        // Let go of, reopened and let go of again before any reconcile ran: paused.
        service.keep(other_gone.clone(), None);
        service.keep(other_open.clone(), play.clone());
        service.keep(other_gone.clone(), None);
        service.reconcile().await;
        assert!(handle.is_paused(), "a torrent let go of twice was left running");
        // And the reverse: open at the end, running at the end.
        service.keep(other_open.clone(), play.clone());
        service.keep(other_gone.clone(), None);
        service.keep(open(&[&again.info_hash, &other.info_hash]), play.clone());
        service.reconcile().await;
        assert!(!handle.is_paused(), "a torrent open at the end was left paused");
        service.keep(other_gone.clone(), None);
        service.reconcile().await;
        assert!(handle.is_paused());
        // The set changing *while* a reconcile is in progress, forced: it is stopped right after reading
        // the reopened set, and the torrent let go of meanwhile. It goes on to unpause; the reconcile the
        // second change spawned runs after it, under the gate.
        let reopened = open(&[&again.info_hash, &other.info_hash]);
        let (reached_tx, reached) = tokio::sync::oneshot::channel();
        let (go, go_rx) = tokio::sync::oneshot::channel();
        let read = Open { keep: reopened.clone(), playing: play.clone() };
        *service.reconcile_hook.lock().unwrap() = Some((read, reached_tx, go_rx));
        service.keep(reopened, play.clone());
        reached.await.expect("no reconcile read the reopened set");
        service.keep(other_gone, None);
        go.send(()).unwrap();
        // Queued behind both under the gate, so it returns after them.
        service.reconcile().await;
        assert!(handle.is_paused(), "a change made during a reconcile was lost");
        // A request for a torrent already let go of: `select` starts it to serve the read, and the
        // reconcile it schedules pauses it again. Waited for, not made here, or this would pass
        // without it.
        service.select(&other.info_hash, 0).await.unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !handle.is_paused() && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(handle.is_paused(), "a request left a let-go-of torrent running");
        drop(handle);
        assert_eq!(service.listen_port().await, bt_port);

        // A keep-alive connection opened now, to see it refused after the stop.
        let url = &info.files[0].url;
        let authority = url.trim_start_matches("http://").split('/').next().unwrap().to_string();
        let path = format!("/{}", url.trim_start_matches("http://").split_once('/').unwrap().1);
        let mut kept = std::net::TcpStream::connect(&authority).unwrap();
        kept.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let ask = format!("HEAD {path} HTTP/1.1\r\nHost: {authority}\r\n\r\n");
        // One whole answer to a HEAD, through the blank line that ends it, so nothing of it is read as
        // the next one. The read timeout bounds one read; the deadline bounds the whole answer.
        let answer = |kept: &mut std::net::TcpStream| {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let mut got = Vec::new();
            let mut byte = [0u8; 1];
            while !got.ends_with(b"\r\n\r\n") {
                assert!(std::time::Instant::now() < deadline, "the answer did not end in time");
                kept.read_exact(&mut byte).expect("the answer did not end");
                got.push(byte[0]);
            }
            String::from_utf8_lossy(&got).into_owned()
        };
        kept.write_all(ask.as_bytes()).unwrap();
        let first = answer(&mut kept);
        assert!(first.starts_with("HTTP/1.1 200"), "the kept connection was not served: {first}");

        // Closed for good: everything goes.
        service.keep(open(&[]), None);
        assert!(service.idle_check(epoch(&service)).await, "the idle session did not stop");
        {
            let inner = service.inner.lock().await;
            assert!(inner.session.is_none() && inner.port == 0 && inner.torrents.is_empty());
        }
        assert_eq!(service.listen_port().await, 0);
        // The BitTorrent port is let go of, not just forgotten; how soon the runtime drops the socket is
        // the runtime's, hence a deadline.
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while std::net::TcpListener::bind((std::net::Ipv6Addr::UNSPECIFIED, bt_port)).is_err() {
            assert!(std::time::Instant::now() < deadline, "port {bt_port} still bound after the stop");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        // No new connection to the old server…
        assert!(reqwest::Client::new().get(url).send().await.is_err(), "the loopback server outlived the session");

        // The next add builds it all again, and the file streams.
        let back = service.add(&dirs, magnet.clone(), &SessionPrefs::default()).await.unwrap();
        assert_ne!(service.listen_port().await, 0, "no session after the add that followed a stop");
        let body = reqwest::Client::new()
            .get(&back.files[0].url)
            .header("Range", "bytes=1000-1999")
            .send()
            .await
            .expect("request failed")
            .bytes()
            .await
            .unwrap();
        assert_eq!(&body[..], &payload[1000..2000], "served the wrong bytes after a restart");
        // …and the connection kept from before the stop is refused.
        kept.write_all(ask.as_bytes()).unwrap();
        let second = answer(&mut kept);
        assert!(second.starts_with("HTTP/1.1 503"), "a connection from before the stop was served: {second}");
        service.shutdown_session().await;
        service.stop_server().await;

        // The timer itself, on a grace short enough to wait out.
        let quick = Arc::new(TorrentService {
            idle_grace: Duration::from_millis(100),
            offline: true,
            ..Default::default()
        });
        let info = quick.add(&dirs, magnet, &SessionPrefs::default()).await.unwrap();
        quick.keep(open(&[&info.info_hash]), None);
        quick.keep(open(&[]), None);
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while quick.inner.lock().await.port != 0 {
            assert!(std::time::Instant::now() < deadline, "the grace's timer did not stop the session");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(quick.inner.lock().await.session.is_none());
    });
}

/// **How long a stream waits for its picture**, measured the way mpv reads: one Range request at the start of
/// the largest file, read as fast as data arrives (at most 512 MiB ahead of the playhead), played at
/// `FP_TEST_BENCH_MBIT` (20 Mbit/s), starting with one second in hand and resuming with one second after a
/// stall. `FP_TEST_BENCH_SECS` (60) of that, then a seek to the middle and as long again.
///
/// ```bash
/// FP_TEST_STREAM_BENCH=/path/to/ubuntu.torrent \
///   cargo test --bin frameplayer torrent::tests::stream_bench -- --nocapture
/// ```
///
/// Off by default: it needs the network and a live swarm. Every run starts from an empty folder of its own. The
/// last line is one `BENCH` row: the start, what was played in each half, the stall after the seek, how many of
/// the bytes fetched never became a checked piece (duplicate requests), and what the minute after the seek added
/// past the seek point and before it (`seek_ahead_mib`, `seek_behind_mib`). Resolving is the swarm's time, and
/// left out.
#[test]
fn stream_bench() {
    let Ok(source) = std::env::var("FP_TEST_STREAM_BENCH") else {
        return;
    };
    let env_num = |name: &str, default: f64| -> f64 {
        std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
    };
    let rate = env_num("FP_TEST_BENCH_MBIT", 20.0) * 1_000_000.0 / 8.0; // bytes per second
    let secs = Duration::from_secs_f64(env_num("FP_TEST_BENCH_SECS", 60.0));
    let label = std::env::var("FP_TEST_BENCH_LABEL").unwrap_or_default();
    let _session = one_session_at_a_time();

    /// What one half of the run saw.
    struct Half {
        start: Option<Duration>,
        played: f64,
        stalled: Duration,
        stalls: u32,
    }

    async fn play(url: &str, offset: u64, rate: f64, secs: Duration) -> Half {
        const AHEAD: u64 = 512 << 20;
        let in_hand = rate; // one second
        let t0 = std::time::Instant::now();
        let mut res = reqwest::Client::new()
            .get(url)
            .header("Range", format!("bytes={offset}-"))
            .send()
            .await
            .expect("request failed");
        assert_eq!(res.status().as_u16(), 206);
        let (mut received, mut playhead) = (0u64, 0f64);
        let mut half = Half { start: None, played: 0.0, stalled: Duration::ZERO, stalls: 0 };
        let mut playing = false;
        let mut stalled_since: Option<std::time::Instant> = None;
        let mut last = t0;
        while t0.elapsed() < secs {
            if received.saturating_sub(playhead as u64) < AHEAD {
                match tokio::time::timeout(Duration::from_millis(20), res.chunk()).await {
                    Ok(Ok(Some(bytes))) => received += bytes.len() as u64,
                    Ok(Ok(None)) => break,
                    Ok(Err(e)) => panic!("body failed: {e}"),
                    Err(_) => {}
                }
            } else {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let now = std::time::Instant::now();
            let dt = now.duration_since(last).as_secs_f64();
            last = now;
            if playing {
                playhead = (playhead + rate * dt).min(received as f64);
                if playhead >= received as f64 {
                    playing = false;
                    half.stalls += 1;
                    stalled_since = Some(now);
                }
            } else if received as f64 - playhead >= in_hand {
                playing = true;
                if half.start.is_none() {
                    half.start = Some(now.duration_since(t0));
                }
                if let Some(s) = stalled_since.take() {
                    half.stalled += now.duration_since(s);
                }
            }
        }
        if let Some(s) = stalled_since {
            half.stalled += s.elapsed();
        }
        half.played = playhead / rate;
        half
    }

    crate::net_runtime::block_on(async {
        let dir = std::env::temp_dir().join(format!(
            "frameplayer-stream-bench-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = Dirs::single(dir.clone());
        let service = Arc::new(TorrentService::default());

        let t = std::time::Instant::now();
        let info = service
            .add(&dirs, source, &SessionPrefs::default())
            .await
            .expect("resolve failed");
        let resolve = t.elapsed();
        let file = info.files.iter().max_by_key(|f| f.size).expect("no files").clone();
        println!("{:?} [{}] {} bytes, resolved in {resolve:.1?}", info.name, file.index, file.size);
        // What the page says once mpv loads the file: without it the torrent is paused.
        service.keep(
            [info.info_hash.clone()].into_iter().collect(),
            Some((info.info_hash.clone(), file.index)),
        );

        // The file's checked bytes before and after its middle, from the buffer map.
        let halves = |ranges: Vec<(f64, f64)>| -> (f64, f64) {
            let size = file.size as f64;
            ranges.iter().fold((0.0, 0.0), |(behind, ahead), &(s, e)| {
                (behind + (e.min(0.5) - s).max(0.0) * size, ahead + (e - s.max(0.5)).max(0.0) * size)
            })
        };

        let first = play(&file.url, 0, rate, secs).await;
        let at_seek = halves(service.buffered(&info.info_hash, file.index).await);
        let second = play(&file.url, file.size / 2, rate, secs).await;
        let after = halves(service.buffered(&info.info_hash, file.index).await);
        // What the minute after the seek brought, past the seek point and before it.
        let (gained_behind, gained_ahead) =
            ((after.0 - at_seek.0) / 1048576.0, (after.1 - at_seek.1) / 1048576.0);

        let handle = {
            let inner = service.inner.lock().await;
            inner.torrents[&info.info_hash].handle.clone()
        };
        let (fetched, checked) = handle
            .stats()
            .live
            .map(|l| (l.snapshot.fetched_bytes, l.snapshot.downloaded_and_checked_bytes))
            .unwrap_or_default();
        service.shutdown_session().await;
        let _ = std::fs::remove_dir_all(&dir);

        let s = |d: Option<Duration>| d.map_or("never".to_string(), |d| format!("{:.1}", d.as_secs_f64()));
        println!(
            "BENCH label={label} resolve={:.1} start={} played={:.1} stalled={:.1} \
             resume={} played_seek={:.1} stalled_seek={:.1} stalls_seek={} \
             fetched_mib={:.1} checked_mib={:.1} unused={:.1}% \
             seek_ahead_mib={gained_ahead:.1} seek_behind_mib={gained_behind:.1}",
            resolve.as_secs_f64(),
            s(first.start),
            first.played,
            first.stalled.as_secs_f64(),
            s(second.start),
            second.played,
            second.stalled.as_secs_f64(),
            second.stalls,
            fetched as f64 / 1048576.0,
            checked as f64 / 1048576.0,
            if fetched > 0 { 100.0 * fetched.saturating_sub(checked) as f64 / fetched as f64 } else { 0.0 },
        );
    });
}

/// A cancel ends the wait for the metadata at once, and leaves nothing behind: no folder, no entry, and no add
/// still counted, which would keep the session up for good. A server that takes the request and never answers
/// makes the wait: the magnet's tracker, the same with a cut-short copy of the metadata in the cache, and the
/// site a `.torrent` link points at.
#[test]
fn canceled_resolve_ends_at_once() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-canceled-resolve");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let dirs = Dirs::single(base.clone());
        let tracker = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let hash = "0123456789abcdef0123456789abcdef01234567";
        let magnet = format!(
            "magnet:?xt=urn:btih:{hash}&tr=http%3A%2F%2F127.0.0.1%3A{}%2Fannounce",
            tracker.local_addr().unwrap().port()
        );
        let service = Arc::new(TorrentService {
            idle_grace: Duration::from_secs(3600),
            offline: true,
            ..Default::default()
        });

        let link = format!("http://127.0.0.1:{}/a.torrent", tracker.local_addr().unwrap().port());
        for (source, cut_short) in [(magnet.clone(), false), (magnet, true), (link, false)] {
            if cut_short {
                let meta = meta_path(&base, hash);
                std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
                std::fs::write(meta, b"").unwrap();
            }
            let cancel = Arc::new(tokio::sync::Notify::new());
            let add = {
                let (service, dirs, cancel) = (service.clone(), dirs.clone(), cancel.clone());
                tokio::spawn(async move {
                    service.add_until(&dirs, source, &SessionPrefs::default(), cancel.notified()).await
                })
            };
            // Held open: the add is now waiting for this answer.
            let _asked = tokio::time::timeout(Duration::from_secs(10), tracker.accept())
                .await
                .expect("the server was never asked")
                .unwrap();
            assert!(!add.is_finished());

            cancel.notify_one();
            let answer = tokio::time::timeout(Duration::from_secs(2), add)
                .await
                .expect("the cancel was not heard")
                .unwrap();
            assert_eq!(answer.err().as_deref(), Some("resolve_canceled"));
            assert_eq!(service.adding.load(std::sync::atomic::Ordering::SeqCst), 0);
            assert!(service.inner.lock().await.torrents.is_empty());
            assert!(find_folder(&dirs.roots, hash).is_none());
        }

        service.shutdown_session().await;
        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A tracker that sends its headers and then nothing holds the open for the announce's own limit.
#[test]
fn a_stalled_announce_body_is_given_up_on() {
    use tokio::io::AsyncWriteExt;
    crate::net_runtime::block_on(async {
        let tracker = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let hash = "0123456789abcdef0123456789abcdef01234567";
        let magnet = format!(
            "magnet:?xt=urn:btih:{hash}&tr=http%3A%2F%2F127.0.0.1%3A{}%2Fannounce",
            tracker.local_addr().unwrap().port()
        );
        let stall = async {
            let (mut asked, _) = tracker.accept().await.unwrap();
            asked.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nd").await.unwrap();
            // Held open for longer than the test waits.
            tokio::time::sleep(Duration::from_secs(60)).await;
        };
        let peers = tokio::select! {
            peers = super::announce::announce_peers(&magnet, hash, 1, "", None) => peers,
            () = stall => unreachable!(),
            () = tokio::time::sleep(Duration::from_secs(15)) => panic!("the announce waited for the body"),
        };
        assert!(peers.is_empty());
    });
}
