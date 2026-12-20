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
    keys::{random, Keys},
    metainfo,
    net::{Mapping, Net, Offer, Outside, Route},
    share::{Share, State},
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

fn offer(net: &Net, sender: bool) -> Offer {
    let mut offer = net.offer(&Outside { addrs: vec![], mapping: Mapping::Unsure }, sender);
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
    let offers: Vec<Offer> = nets.iter().enumerate().map(|(i, n)| offer(n, i == 0)).collect();
    let mut shares = vec![];
    for (i, net) in nets.iter().enumerate() {
        let share = Share::new(net.clone(), &dir.path().join(format!("state{i}")), i == 0).await.unwrap();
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
    let (mut to_a, mut to_b) = (offer(&a, true), offer(&b, false));
    let open = Arc::new(AtomicBool::new(true));
    to_a.addrs = vec![through(to_a.addrs[0], open.clone()).await];
    to_b.addrs = vec![];
    let (send, get) = (
        Share::new(a, &dir.path().join("a"), true).await.unwrap(),
        Share::new(b, &dir.path().join("b"), false).await.unwrap(),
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
    until(true).await.expect("linked");
    open.store(false, Relaxed);
    until(false).await.expect("noticed");
    open.store(true, Relaxed);

    let made = metainfo::make(&path, 4, &AtomicU64::new(0), &AtomicBool::new(false)).unwrap();
    send.offer_file(&path, made).await.unwrap();
    let folder = dir.path().join("got");
    let (film, _) = tokio::time::timeout(Duration::from_secs(20), get.receive(&folder)).await.unwrap().unwrap();
    tokio::time::timeout(Duration::from_secs(30), film.wait_until_completed()).await.unwrap().unwrap();
    assert!(std::fs::read(folder.join("film.mkv")).unwrap() == bytes, "the copy differs");
}

/// A port that stands for `target`, and lets packets through while `open`.
async fn through(target: SocketAddr, open: Arc<AtomicBool>) -> SocketAddr {
    let near = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let far = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let addr = near.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut x, mut y, mut who) = ([0; 2048], [0; 2048], target);
        loop {
            tokio::select! {
                Ok((n, from)) = near.recv_from(&mut x) => {
                    who = from;
                    if open.load(Relaxed) { let _ = far.send_to(&x[..n], target).await; }
                }
                Ok((n, _)) = far.recv_from(&mut y) => {
                    if open.load(Relaxed) { let _ = near.send_to(&y[..n], who).await; }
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
    let share = Share::new(net, &dir.path().join("state"), true).await.unwrap();
    assert!(share.offer_file(&path, made).await.is_err());
}
