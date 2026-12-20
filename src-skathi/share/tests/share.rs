//! The whole road on one machine: a file, its torrent, QUIC between three members, the file again.

use std::{
    net::SocketAddr,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        Arc,
    },
    time::Duration,
};

use frameplayer_share::{
    engine::Engine,
    keys::{random, Keys},
    metainfo,
    net::{Mapping, Net, Offer, Outside, Route},
    share::{Role, Share, State},
    watch,
};

const SIZE: usize = 24 << 20;

fn film(dir: &Path) -> (std::path::PathBuf, Vec<u8>) {
    let path = dir.join("film.mkv");
    let block: [u8; 4099] = random();
    let bytes: Vec<u8> = block.iter().cycle().take(SIZE).enumerate().map(|(i, b)| b ^ (i >> 12) as u8).collect();
    std::fs::write(&path, &bytes).unwrap();
    (path, bytes)
}

fn guest_of(sender: &Net) -> Role {
    Role::Guest(sender.print[..16].try_into().unwrap())
}

fn offer(net: &Net) -> Offer {
    let mut offer = net.offer(&Outside { addrs: vec![], mapping: Mapping::Unsure });
    // This machine only, whatever else it is connected to.
    offer.addrs.retain(|a| a.ip().is_loopback());
    offer
}

#[tokio::test(flavor = "multi_thread")]
async fn a_film_reaches_two_guests_and_the_original_is_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let (path, bytes) = film(dir.path());
    // A file the sender itself may not write to is shared all the same.
    let mut mode = path.metadata().unwrap().permissions();
    mode.set_readonly(true);
    std::fs::set_permissions(&path, mode).unwrap();
    let before = path.metadata().unwrap().modified().unwrap();

    let keys = Arc::new(Keys::new());
    let nets: Vec<Arc<Net>> = (0..3).map(|_| Arc::new(Net::bind(keys.clone(), true).unwrap())).collect();
    let offers: Vec<Offer> = nets.iter().map(|n| offer(n)).collect();
    let mut shares = vec![];
    for (i, net) in nets.iter().enumerate() {
        let role = if i == 0 { Role::Sender } else { guest_of(&nets[0]) };
        let share = Share::new(net.clone(), &dir.path().join(format!("state{i}")), role).await.unwrap();
        for o in &offers {
            share.member(o.clone());
        }
        shares.push(share);
    }
    let made = metainfo::make(&path, 4, &AtomicU64::new(0), &AtomicBool::new(false)).unwrap();
    shares[0].offer_file(&path, made).await.unwrap();

    for (i, share) in shares.iter().enumerate().skip(1) {
        let folder = dir.path().join(format!("guest{i}"));
        let (film, shared) = tokio::time::timeout(Duration::from_secs(20), share.receive(&folder)).await.unwrap().unwrap();
        assert_eq!((shared.name.as_str(), shared.size), ("film.mkv", SIZE as u64));
        // From the middle first, as a guest who joins late.
        let seen = tokio::time::timeout(Duration::from_secs(20), watch::view(&film, 0.5, 1.0, 4e6)).await.unwrap().unwrap();
        assert!(seen.played_s >= 1.0, "{seen:?}");
        tokio::time::timeout(Duration::from_secs(30), film.wait_until_completed()).await.unwrap().unwrap();
        assert!(std::fs::read(folder.join("film.mkv")).unwrap() == bytes, "the copy differs");
        assert!(share.states().iter().all(|s| matches!(s, State::Linked { route: Route::SameMachine, .. })), "{:?}", share.states());
    }
    assert!(std::fs::read(&path).unwrap() == bytes);
    assert_eq!(path.metadata().unwrap().modified().unwrap(), before);
    for s in &shares {
        s.stop().await;
    }
}

/// A network that goes away and comes back: the member is found again and the film goes on.
#[tokio::test(flavor = "multi_thread")]
async fn a_lost_link_is_found_again() {
    let dir = tempfile::tempdir().unwrap();
    let (path, bytes) = film(dir.path());
    let keys = Arc::new(Keys::new());
    let (a, b) = (Arc::new(Net::bind(keys.clone(), true).unwrap()), Arc::new(Net::bind(keys, true).unwrap()));
    let (mut to_a, mut to_b) = (offer(&a), offer(&b));
    let guest = guest_of(&a);
    // Slow, so that the film is still on its way when the line is cut.
    let line = Arc::new(AtomicU64::new(SLOW));
    to_a.addrs = vec![through(to_a.addrs[0], line.clone()).await];
    to_b.addrs = vec![];
    let (send, get) = (
        Share::new(a, &dir.path().join("a"), Role::Sender).await.unwrap(),
        Share::new(b, &dir.path().join("b"), guest).await.unwrap(),
    );
    send.member(to_b);
    get.member(to_a);
    let is = |s: &Share, linked: bool| matches!(s.states()[0], State::Linked { .. }) == linked;
    let until = |linked: bool| {
        let (send, get) = (send.clone(), get.clone());
        tokio::time::timeout(Duration::from_secs(20), async move {
            while !is(&send, linked) || !is(&get, linked) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
    };
    let made = metainfo::make(&path, 4, &AtomicU64::new(0), &AtomicBool::new(false)).unwrap();
    send.offer_file(&path, made).await.unwrap();
    let folder = dir.path().join("got");
    let (film, _) = tokio::time::timeout(Duration::from_secs(20), get.receive(&folder)).await.unwrap().unwrap();
    until(true).await.expect("linked");
    while film.stats().progress_bytes == 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    line.store(CUT, Relaxed);
    assert!(!film.stats().finished, "the film was through before the line was cut");
    until(false).await.expect("noticed");
    line.store(FAST, Relaxed);
    until(true).await.expect("linked again");
    // At once, and not when the engine's pause for a lost peer is over.
    tokio::time::timeout(Duration::from_secs(8), film.wait_until_completed()).await.unwrap().unwrap();
    assert!(std::fs::read(folder.join("film.mkv")).unwrap() == bytes, "the copy differs");
}

/// The name is the sender's choice, and a file the guest already has is not theirs to write over.
#[tokio::test(flavor = "multi_thread")]
async fn a_guests_own_file_is_not_written_over() {
    let dir = tempfile::tempdir().unwrap();
    let (path, _) = film(dir.path());
    let made = metainfo::make(&path, 4, &AtomicU64::new(0), &AtomicBool::new(false)).unwrap();
    let engine = Engine::start(&dir.path().join("state")).await.unwrap();
    let folder = dir.path().join("got");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("film.mkv"), b"mine").unwrap();
    assert!(engine.receive(made.metainfo, &folder).await.is_err());
    assert_eq!(std::fs::read(folder.join("film.mkv")).unwrap(), b"mine");
}

/// A try that came to nothing leaves the name free for the next one.
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_start_leaves_no_file() {
    let dir = tempfile::tempdir().unwrap();
    let (path, _) = film(dir.path());
    let made = metainfo::make(&path, 4, &AtomicU64::new(0), &AtomicBool::new(false)).unwrap();
    let state = dir.path().join("state");
    let engine = Engine::start(&state).await.unwrap();
    // The engine has nowhere to write its record.
    std::fs::remove_dir_all(&state).unwrap();
    let folder = dir.path().join("got");
    assert!(engine.receive(made.metainfo, &folder).await.is_err());
    assert!(!folder.join("film.mkv").exists());
}

/// Anybody with the invitation can write an offer, and must not be able to write one for another.
#[tokio::test(flavor = "multi_thread")]
async fn an_offer_in_anothers_name_is_not_taken() {
    let dir = tempfile::tempdir().unwrap();
    let keys = Arc::new(Keys::new());
    let net = |_| Arc::new(Net::bind(keys.clone(), true).unwrap());
    let (a, b, stranger) = (net(0), net(1), net(2));
    let share = Share::new(a.clone(), &dir.path().join("state"), Role::Sender).await.unwrap();
    for cert in [stranger.print, a.print] {
        share.member(Offer { cert, ..offer(&b) });
    }
    assert!(share.states().is_empty());
    share.member(offer(&b));
    assert_eq!(share.states().len(), 1);
    share.stop().await;
}

const CUT: u64 = 0;
const SLOW: u64 = 1;
const FAST: u64 = 2;

/// A port that stands for `target`, over a line that can be slowed and cut.
async fn through(target: SocketAddr, line: Arc<AtomicU64>) -> SocketAddr {
    let near = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let far = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let addr = near.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut x, mut y, mut who) = ([0; 2048], [0; 2048], target);
        loop {
            tokio::select! {
                Ok((n, from)) = near.recv_from(&mut x) => {
                    who = from;
                    if line.load(Relaxed) != CUT { let _ = far.send_to(&x[..n], target).await; }
                }
                Ok((n, _)) = far.recv_from(&mut y) => {
                    if line.load(Relaxed) != CUT { let _ = near.send_to(&y[..n], who).await; }
                    if line.load(Relaxed) == SLOW { tokio::time::sleep(Duration::from_micros(50)).await; }
                }
            }
        }
    });
    addr
}

/// The engine takes the hashes made a moment ago on trust, and checks a few. A file that changed in
/// between must not be given out under them.
#[tokio::test(flavor = "multi_thread")]
async fn a_file_changed_after_hashing_is_not_shared() {
    let dir = tempfile::tempdir().unwrap();
    let (path, _) = film(dir.path());
    let made = metainfo::make(&path, 4, &AtomicU64::new(0), &AtomicBool::new(false)).unwrap();
    std::fs::write(&path, vec![0; SIZE]).unwrap();
    let net = Arc::new(Net::bind(Arc::new(Keys::new()), true).unwrap());
    let share = Share::new(net, &dir.path().join("state"), Role::Sender).await.unwrap();
    assert!(share.offer_file(&path, made).await.is_err());
}
