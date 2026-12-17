//! AirPlay's session without AVFoundation: the rules of `airplay.rs` over a backend that is a
//! script. Nothing here makes a player, a picker or a route detector, presses anything or looks
//! at the network; the LAN server is the real one, on loopback.
use std::sync::Mutex;

use super::*;
use crate::cast::fake::{fetch, fnv};
use crate::cast::tests::{blob, scratch};

/// What the system would say, set by the test, and what the session asked of it, in order.
#[derive(Default)]
struct Fake {
    now: Mutex<Snapshot>,
    calls: Mutex<Vec<String>>,
    ready: Mutex<bool>,
    no_interface: bool,
    no_button: bool,
}

impl Fake {
    fn set(&self, f: impl FnOnce(&mut Snapshot)) {
        f(&mut self.now.lock().unwrap());
    }
    fn said(&self, call: String) {
        self.calls.lock().unwrap().push(call);
    }
    fn calls(&self) -> Vec<String> {
        std::mem::take(&mut self.calls.lock().unwrap())
    }
}

impl Backend for Arc<Fake> {
    fn lan_ip(&self) -> Option<IpAddr> {
        (!self.no_interface).then(|| "127.0.0.1".parse().unwrap())
    }
    fn open(&self, url: &str, position: f64, a: Anchor) -> Result<(), String> {
        self.said(format!("open {} at {position} anchor {},{} {}x{}", url.rsplit('/').next().unwrap_or(""), a.x, a.y, a.w, a.h));
        // The player starts muted, waiting, with its item, and no route.
        self.set(|s| *s = Snapshot { session: true, has_item: true, control: Control::Waiting, ..Default::default() });
        if self.no_button {
            return Err("picker_unavailable".into());
        }
        Ok(())
    }
    fn close(&self) -> f64 {
        self.said("close".into());
        let at = self.now.lock().unwrap().time;
        self.set(|s| *s = Snapshot::default());
        at
    }
    fn snapshot(&self) -> Snapshot {
        self.now.lock().unwrap().clone()
    }
    fn play(&self) {
        self.said("play".into());
    }
    fn pause(&self) {
        self.said("pause".into());
    }
    fn seek(&self, seconds: f64) {
        self.said(format!("seek {seconds}"));
    }
    fn unmute(&self) {
        self.said("unmute".into());
    }
    fn set_item(&self, url: Option<&str>, position: f64) -> Result<(), String> {
        self.said(match url {
            Some(url) => format!("item {} at {position}", url.rsplit('/').next().unwrap_or("")),
            None => "item away".into(),
        });
        // A new item, or none, starts the player's clock again.
        self.set(|s| {
            s.has_item = url.is_some();
            s.time = 0.0;
        });
        Ok(())
    }
    fn select(&self, audio: i64, sub: i64) -> Option<String> {
        let ready = *self.ready.lock().unwrap();
        self.said(format!("select {audio} {sub} ready={ready}"));
        ready.then(|| format!("audio {audio}, subtitle {sub}"))
    }
    fn detect(&self, on: bool) {
        self.said(format!("detect {on}"));
    }
    fn routes(&self) -> bool {
        true
    }
    fn names(&self, on: bool) {
        self.said(format!("names {on}"));
    }
    fn name_of(&self, ip: IpAddr) -> Option<(String, Option<String>)> {
        (ip == "192.0.2.7".parse::<IpAddr>().unwrap()).then(|| ("Living room".to_string(), Some("TV1,1".to_string())))
    }
}

fn session(fake: Fake) -> (Arc<Fake>, AirPlay<Arc<Fake>>) {
    let fake = Arc::new(fake);
    let mut airplay = AirPlay::new(fake.clone());
    airplay.swap_pause = Duration::from_millis(30);
    (fake, airplay)
}

// ---- The judgement, on its own.

fn external(control: Control, time: f64, duration: f64) -> Snapshot {
    Snapshot { session: true, external: true, has_item: true, control, time, duration, ..Default::default() }
}

/// A session starts before there is a television, and two silences end it.
#[test]
fn a_session_that_never_became_a_route_is_not_started() {
    let t0 = Instant::now();
    let mut sh = Shared::default();
    let waiting = Snapshot { session: true, has_item: true, control: Control::Waiting, ..Default::default() };
    // The list is up: however long the viewer looks at it, the session is connecting.
    assert_eq!(judge(&mut sh, &waiting, t0).0, "connecting");
    assert_eq!(judge(&mut sh, &Snapshot { closed_for: None, ..waiting.clone() }, t0 + Duration::from_secs(600)).0, "connecting");
    // Closed, and not yet past the grace: a picked route may still be on its way.
    assert_eq!(judge(&mut sh, &Snapshot { closed_for: Some(3.9), ..waiting.clone() }, t0).0, "connecting");
    // Closed without a pick, or a set whose own AirPlay is off: nothing ever says so.
    let (state, error, ..) = judge(&mut sh, &Snapshot { closed_for: Some(4.1), ..waiting.clone() }, t0);
    assert_eq!((state, error), ("error", Some("not_started")));
    // A route that was external and is no more was stopped (the set's remote, the system's list).
    let mut sh = Shared::default();
    assert_eq!(judge(&mut sh, &external(Control::Playing, 5.0, 100.0), t0).0, "playing");
    assert_eq!(judge(&mut sh, &Snapshot { closed_for: Some(60.0), ..waiting }, t0).0, "stopped");
    // A player or an item that failed is a load that failed, route or no route.
    let failed = Snapshot { failed: true, ..external(Control::Paused, 0.0, 0.0) };
    assert_eq!(judge(&mut Shared::default(), &failed, t0).1, Some("load_failed"));
}

#[test]
fn the_state_is_read_from_the_player_and_from_what_moves() {
    let t0 = Instant::now();
    let mut sh = Shared::default();
    assert_eq!(judge(&mut sh, &external(Control::Paused, 10.0, 100.0), t0).0, "paused");
    // Waiting with a position that stands still is buffering…
    assert_eq!(judge(&mut sh, &external(Control::Waiting, 10.0, 100.0), t0 + Duration::from_secs(1)).0, "buffering");
    // …and with one that moves at about the pace of time it is playing, whatever the player says.
    assert_eq!(judge(&mut sh, &external(Control::Waiting, 10.5, 100.0), t0 + Duration::from_millis(1500)).0, "playing");
    assert_eq!(judge(&mut sh, &external(Control::Waiting, 11.0, 100.0), t0 + Duration::from_secs(2)).0, "playing");
    // A jump is a seek, not playback.
    assert_eq!(judge(&mut sh, &external(Control::Waiting, 60.0, 100.0), t0 + Duration::from_millis(2500)).0, "buffering");
    // The end: paused at the last KNOWN length, because the player says zero once the item ended.
    let (state, _, time, duration) = judge(&mut sh, &external(Control::Paused, 99.6, 0.0), t0 + Duration::from_secs(3));
    assert_eq!((state, time, duration), ("ended", 99.6, 100.0));
    // Paused at zero with no length ever known is paused, not the end.
    assert_eq!(judge(&mut Shared::default(), &external(Control::Paused, 0.0, 0.0), t0).0, "paused");
}

#[test]
fn a_seek_is_the_position_until_it_lands_or_is_given_up() {
    let t0 = Instant::now();
    let mut sh = Shared { seek_target: Some((300.0, t0)), ..Default::default() };
    // The player still answers the old position: the knob stays on the target.
    assert_eq!(judge(&mut sh, &external(Control::Playing, 12.0, 600.0), t0 + Duration::from_secs(1)).2, 300.0);
    // Landed within a second and a half of it: the player is believed again.
    assert_eq!(judge(&mut sh, &external(Control::Playing, 301.2, 600.0), t0 + Duration::from_secs(2)).2, 301.2);
    assert!(sh.seek_target.is_none());
    // A seek the receiver quietly refused does not pin the knob for good.
    let mut sh = Shared { seek_target: Some((300.0, t0)), ..Default::default() };
    assert_eq!(judge(&mut sh, &external(Control::Playing, 13.0, 600.0), t0 + Duration::from_secs(7)).2, 300.0);
    assert_eq!(judge(&mut sh, &external(Control::Playing, 14.0, 600.0), t0 + Duration::from_secs(9)).2, 14.0);
}

#[test]
fn a_fresh_replace_reads_as_loading_until_the_route_is_back() {
    let t0 = Instant::now();
    let mut sh = Shared { saw_external: true, swapping_until: Some(t0 + Duration::from_secs(12)), ..Default::default() };
    // The item was taken away and the route dropped with it: not "stopped".
    let away = Snapshot { session: true, control: Control::Paused, ..Default::default() };
    assert_eq!(judge(&mut sh, &away, t0 + Duration::from_secs(1)).0, "loading");
    // The route came back without an item yet: still loading.
    assert_eq!(judge(&mut sh, &Snapshot { external: true, ..away.clone() }, t0 + Duration::from_secs(2)).0, "loading");
    // Back with the item: the swap is over, and the player is read again.
    assert_eq!(judge(&mut sh, &external(Control::Playing, 40.0, 100.0), t0 + Duration::from_secs(3)).0, "playing");
    assert!(sh.swapping_until.is_none());
    // A route that never comes back is, in the end, a stop.
    let mut sh = Shared { saw_external: true, swapping_until: Some(t0 + Duration::from_secs(12)), ..Default::default() };
    assert_eq!(judge(&mut sh, &away, t0 + Duration::from_secs(13)).0, "stopped");
}

/// Who fetches names the television: anybody but this machine. The player itself opens the URL
/// while the viewer chooses, and that says nothing about a receiver.
#[test]
fn the_receiver_is_whoever_fetches_that_is_not_us() {
    let ip = |s: &str| s.parse::<IpAddr>().unwrap();
    let own = Some(ip("192.0.2.10"));
    assert_eq!(receiver(vec![ip("192.0.2.10")], own), None);
    assert_eq!(receiver(vec![ip("192.0.2.10"), ip("192.0.2.7")], own), Some(ip("192.0.2.7")));
    assert_eq!(receiver(vec![ip("127.0.0.1")], own), None);
    assert_eq!(receiver(vec![], own), None);
}

// ---- The session, over the script and the real LAN server.

#[tokio::test(flavor = "multi_thread")]
async fn a_session_from_the_list_to_the_handback() {
    let dir = scratch("airplay-session");
    let file = dir.join("Film.mp4");
    let bytes = blob(&file, 50_000);
    let cast = CastService::with_cache(dir.join("cache"));
    let (fake, airplay) = session(Fake::default());
    assert_eq!(airplay.status(&cast).state, "idle");
    assert_eq!(airplay.control("play", None).unwrap_err(), "not connected");

    let anchor = Anchor { x: 700.0, y: 520.0, w: 36.0, h: 36.0 };
    airplay.open(&cast, file.to_string_lossy().into_owned(), 42.0, false, Some(anchor)).await.unwrap();
    assert_eq!(fake.calls(), ["names true", "open Film.mp4 at 42 anchor 700,520 36x36"]);

    // Connecting: the player is beside mpv, muted, and nothing has been unmuted.
    let st = airplay.status(&cast);
    assert_eq!((st.state.as_str(), st.fetches, st.peer.as_deref(), st.volume_fixed, st.volume_known), ("connecting", 0, None, true, false));
    assert!(fake.calls().is_empty());
    // The file is served by the token on the address the backend gave, and to nobody as a receiver
    // yet: this machine's own requests do not count.
    let url = crate::cast::served_url_for_tests(&cast).expect("a registration");
    assert!(url.starts_with("http://127.0.0.1:"), "{url}");
    assert_eq!(fetch("GET", &url, None, &[]).await.hash, fnv(&bytes));
    assert_eq!(airplay.status(&cast).fetches, 0);

    // The route goes external: unmuted, once.
    fake.set(|s| {
        s.external = true;
        s.control = Control::Playing;
        s.time = 43.0;
        s.duration = 100.0;
    });
    assert_eq!(airplay.status(&cast).state, "playing");
    assert_eq!(fake.calls(), ["unmute"]);
    airplay.status(&cast);
    assert!(fake.calls().is_empty());

    // The remote. Volume is the set's own.
    airplay.control("pause", None).unwrap();
    airplay.control("seek", Some(80.0)).unwrap();
    assert_eq!(airplay.status(&cast).time, 80.0);
    airplay.control("play", None).unwrap();
    assert_eq!(airplay.control("volume", Some(0.5)).unwrap_err(), "volume_fixed");
    assert_eq!(airplay.control("mute", Some(1.0)).unwrap_err(), "volume_fixed");
    assert!(airplay.control("rewind", None).is_err());
    assert_eq!(fake.calls(), ["pause", "seek 80", "play"]);

    // The handback: where the player was, and nothing left: no player, no server, no browse.
    fake.set(|s| s.time = 81.5);
    assert_eq!(airplay.disconnect(&cast), 81.5);
    assert_eq!(fake.calls(), ["close", "names false"]);
    assert_eq!(fetch("GET", &url, None, &[]).await.status, 0);
    assert_eq!(airplay.status(&cast).state, "idle");
    assert_eq!(airplay.disconnect(&cast), 0.0);
    assert!(fake.calls().is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

/// The queue and the track switch: another item on the same route. And the fallback after a
/// refused rendition: the item away first, the copy after, and the rendition's folder gone.
#[tokio::test(flavor = "multi_thread")]
async fn a_replace_keeps_the_route_and_a_fresh_one_takes_the_item_away_first() {
    let dir = scratch("airplay-replace");
    let cast = CastService::with_cache(dir.join("cache"));
    let hls = dir.join("cache").join(".hls").join("ap-0000000000000002");
    std::fs::create_dir_all(&hls).unwrap();
    std::fs::write(hls.join("master.m3u8"), "#EXTM3U\n").unwrap();
    let copy = dir.join("cache").join("t0123.mp4");
    blob(&copy, 1000);
    let private = dir.join("My Private Film.mkv");
    blob(&private, 1000);
    let (fake, airplay) = session(Fake::default());

    assert_eq!(airplay.replace(&cast, copy.to_string_lossy().into_owned(), 0.0, false, false).await.unwrap_err(), "not connected");
    // The rendition: its folder served whole, the master as the entry, the tracks picked once
    // the item is ready and not before.
    airplay.open(&cast, hls.to_string_lossy().into_owned(), 0.0, true, None).await.unwrap();
    assert_eq!(fake.calls(), ["names true", "open master.m3u8 at 0 anchor 90,8 40x40"]);
    airplay.select(1, -1);
    airplay.status(&cast);
    assert_eq!(fake.calls(), ["select 1 -1 ready=false", "select 1 -1 ready=false"]);
    *fake.ready.lock().unwrap() = true;
    airplay.status(&cast);
    airplay.status(&cast);
    assert_eq!(fake.calls(), ["select 1 -1 ready=true"]);
    fake.set(|s| {
        s.external = true;
        s.control = Control::Playing;
        s.time = 20.0;
    });
    assert_eq!(airplay.status(&cast).state, "playing");
    fake.calls();

    // Refused: the copy, fresh. The route drops with the item and that reads as loading.
    airplay.replace(&cast, copy.to_string_lossy().into_owned(), 20.0, false, true).await.unwrap();
    assert_eq!(fake.calls(), ["item away", "item t0123.mp4 at 20", "seek 20", "play"]);
    assert!(!hls.exists(), "the refused rendition's folder was left");
    fake.set(|s| s.external = false);
    assert_eq!(airplay.status(&cast).state, "loading");
    // Back: the position is held at where the copy was asked to start until the set reports it.
    fake.set(|s| {
        s.external = true;
        s.time = 0.0;
    });
    let st = airplay.status(&cast);
    assert_eq!((st.state.as_str(), st.time), ("playing", 20.0));

    // The next file of the queue, a private one: on the same player, named by its token.
    airplay.replace(&cast, private.to_string_lossy().into_owned(), 0.0, true, false).await.unwrap();
    let said = fake.calls();
    assert_eq!(said.len(), 2, "{said:?}");
    assert!(said[0].starts_with("item ") && said[0].ends_with(".mkv at 0") && !said[0].contains("Private"), "{said:?}");
    assert_eq!(said[1], "play");
    assert!(copy.exists(), "a prepared copy is the cache's to delete, not the session's");

    // A second open is a new session: the old player goes first. One session.
    airplay.open(&cast, copy.to_string_lossy().into_owned(), 0.0, false, None).await.unwrap();
    assert_eq!(fake.calls(), ["close", "names true", "open t0123.mp4 at 0 anchor 90,8 40x40"]);
    assert_eq!(airplay.status(&cast).state, "connecting");
    airplay.disconnect(&cast);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn what_cannot_start_leaves_nothing_behind() {
    let dir = scratch("airplay-refused");
    let file = dir.join("a.mp4");
    blob(&file, 100);
    let path = file.to_string_lossy().into_owned();
    let cast = CastService::with_cache(dir.join("cache"));

    // No way out of the machine: nothing is bound, nothing is opened.
    let (fake, airplay) = session(Fake { no_interface: true, ..Default::default() });
    assert_eq!(airplay.open(&cast, path.clone(), 0.0, false, None).await.unwrap_err(), "no usable network interface");
    assert!(fake.calls().is_empty());
    assert_eq!(airplay.status(&cast).state, "idle");

    // No such file: the same.
    let (fake, airplay) = session(Fake::default());
    assert_eq!(airplay.open(&cast, dir.join("none.mp4").to_string_lossy().into_owned(), 0.0, false, None).await.unwrap_err(), "no such file");
    assert!(fake.calls().is_empty());
    // A folder that is not a rendition of ours is not served as one.
    assert!(airplay.open(&cast, dir.to_string_lossy().into_owned(), 0.0, false, None).await.is_err());
    assert!(crate::cast::served_url_for_tests(&cast).is_none());

    // The picker has no button: the player exists, so the session does, and the page ends it.
    let (fake, airplay) = session(Fake { no_button: true, ..Default::default() });
    assert_eq!(airplay.open(&cast, path, 0.0, false, None).await.unwrap_err(), "picker_unavailable");
    assert_eq!(airplay.status(&cast).state, "connecting");
    airplay.disconnect(&cast);
    assert_eq!(fake.calls().last().map(String::as_str), Some("names false"));
    assert!(crate::cast::served_url_for_tests(&cast).is_none());

    // The menu: detection and the names follow it, and the names outlive it for a session.
    let (fake, airplay) = session(Fake::default());
    airplay.detect(true);
    airplay.detect(false);
    assert_eq!(fake.calls(), ["names true", "detect true", "names false", "detect false"]);
    airplay.open(&cast, file.to_string_lossy().into_owned(), 0.0, false, None).await.unwrap();
    fake.calls();
    airplay.detect(false);
    assert_eq!(fake.calls(), ["detect false"]);
    airplay.disconnect(&cast);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Paused with a seek to the last second still held for the knob: the receiver has not moved, so
/// it has not ended.
#[test]
fn a_held_seek_to_the_end_is_not_the_end() {
    let t0 = Instant::now();
    let mut sh = Shared { seek_target: Some((99.5, t0)), ..Default::default() };
    let (state, _, time, _) = judge(&mut sh, &external(Control::Paused, 50.0, 100.0), t0 + Duration::from_millis(200));
    assert_eq!((state, time), ("paused", 99.5));
    // Landed: now it is the end.
    assert_eq!(judge(&mut sh, &external(Control::Paused, 99.5, 100.0), t0 + Duration::from_secs(1)).0, "ended");
}

/// Paused at the end with a seek back still on its way: the receiver is about to move, and has not
/// ended — the queue must not advance under the seek.
#[test]
fn a_seek_away_from_the_end_is_not_the_end() {
    let t0 = Instant::now();
    let mut sh = Shared { seek_target: Some((50.0, t0)), ..Default::default() };
    let (state, _, time, _) = judge(&mut sh, &external(Control::Paused, 99.5, 100.0), t0 + Duration::from_millis(200));
    assert_eq!((state, time), ("paused", 50.0));
}

/// An open waiting for its turn behind a replace when the viewer disconnects: it opens nothing.
#[tokio::test(flavor = "multi_thread")]
async fn an_open_waiting_behind_a_replace_is_ended_by_a_disconnect() {
    let dir = scratch("airplay-queued-open");
    let (old, new) = (dir.join("old.mp4"), dir.join("new.mp4"));
    blob(&old, 100);
    blob(&new, 100);
    let cast = CastService::with_cache(dir.join("cache"));
    let fake = Arc::new(Fake::default());
    let mut airplay = AirPlay::new(fake.clone());
    // Long against the scheduler: the replace holds the turn for the whole pause, so the open is
    // still waiting for it, with its count read, when the disconnect comes 300 ms in.
    airplay.swap_pause = Duration::from_secs(3);
    let airplay = Arc::new(airplay);
    airplay.open(&cast, old.to_string_lossy().into_owned(), 0.0, false, None).await.unwrap();
    let replacing = {
        let (airplay, cast, path) = (airplay.clone(), cast.clone(), old.to_string_lossy().into_owned());
        tokio::spawn(async move { airplay.replace(&cast, path, 10.0, false, true).await })
    };
    crate::cast::tests::wait_for("the item away", 5, || fake.calls.lock().unwrap().iter().any(|c| c == "item away")).await;
    let opening = {
        let (airplay, cast, path) = (airplay.clone(), cast.clone(), new.to_string_lossy().into_owned());
        tokio::spawn(async move { airplay.open(&cast, path, 0.0, false, None).await })
    };
    tokio::time::sleep(Duration::from_millis(300)).await;
    airplay.disconnect(&cast);
    assert_eq!(opening.await.unwrap().unwrap_err(), "not connected");
    let _ = replacing.await;
    assert!(!fake.calls().iter().any(|c| c.starts_with("open new.mp4")));
    assert_eq!(airplay.status(&cast).state, "idle");
    assert!(crate::cast::served_url_for_tests(&cast).is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

/// A second open whose file is gone ends the session it replaced: nothing of it stays live.
#[tokio::test(flavor = "multi_thread")]
async fn a_second_open_that_fails_leaves_no_session() {
    let dir = scratch("airplay-second-open");
    let file = dir.join("a.mp4");
    blob(&file, 100);
    let cast = CastService::with_cache(dir.join("cache"));
    let (fake, airplay) = session(Fake::default());
    airplay.open(&cast, file.to_string_lossy().into_owned(), 0.0, false, None).await.unwrap();
    fake.calls();
    let gone = dir.join("gone.mp4").to_string_lossy().into_owned();
    assert_eq!(airplay.open(&cast, gone, 0.0, false, None).await.unwrap_err(), "no such file");
    assert_eq!(fake.calls(), ["close", "names false"]);
    assert_eq!(airplay.status(&cast).state, "idle");
    assert_eq!(airplay.control("play", None).unwrap_err(), "not connected");
    assert!(crate::cast::served_url_for_tests(&cast).is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

/// A fresh replace waiting out its swap when the session ends and a new one opens: it puts nothing
/// on the new session, which keeps its own file and item.
#[tokio::test(flavor = "multi_thread")]
async fn a_replace_from_an_ended_session_touches_nothing_of_the_next() {
    let dir = scratch("airplay-stale-replace");
    let (old, new) = (dir.join("old.mp4"), dir.join("new.mp4"));
    blob(&old, 100);
    blob(&new, 100);
    let cast = CastService::with_cache(dir.join("cache"));
    let fake = Arc::new(Fake::default());
    let mut airplay = AirPlay::new(fake.clone());
    // The disconnect and the new open below must come inside the pause: long enough for any
    // scheduler, and the new open waits for the turn the pause holds anyway.
    airplay.swap_pause = Duration::from_secs(2);
    let airplay = Arc::new(airplay);
    airplay.open(&cast, old.to_string_lossy().into_owned(), 0.0, false, None).await.unwrap();
    fake.calls();
    let replacing = {
        let (airplay, cast, path) = (airplay.clone(), cast.clone(), old.to_string_lossy().into_owned());
        tokio::spawn(async move { airplay.replace(&cast, path, 10.0, false, true).await })
    };
    crate::cast::tests::wait_for("the item away", 5, || fake.calls.lock().unwrap().iter().any(|c| c == "item away")).await;
    airplay.disconnect(&cast);
    airplay.open(&cast, new.to_string_lossy().into_owned(), 0.0, false, None).await.unwrap();
    assert_eq!(replacing.await.unwrap().unwrap_err(), "not connected");
    assert_eq!(fake.calls(), ["item away", "close", "names false", "names true", "open new.mp4 at 0 anchor 90,8 40x40"]);
    assert_eq!(crate::cast::served_path(&cast), Some(new.clone()));
    airplay.disconnect(&cast);
    let _ = std::fs::remove_dir_all(&dir);
}
