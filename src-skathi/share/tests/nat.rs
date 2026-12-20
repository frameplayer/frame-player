//! Which pairs of home networks find each other, with the routers imagined (RFC 4787's terms).
//!
//! A real pair of homes answers for itself only. Here the two things a router decides, which outside
//! port a packet gets and whose packets are let back in, are set by hand, so every pair is tried and
//! the pairs that cannot work are known by name.

use std::{
    collections::{HashMap, HashSet},
    io::{self, IoSliceMut},
    net::{Ipv4Addr, SocketAddr},
    pin::Pin,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::Duration,
};

use frameplayer_share::{
    keys::Keys,
    net::{Mapping, Net, NoPath, Outside, Route},
};
use quinn::{udp::{RecvMeta, Transmit}, AsyncUdpSocket, UdpPoller};
use tokio::sync::mpsc;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Nat {
    /// No router.
    None,
    /// One outside port, open to anybody once used.
    Full,
    /// One outside port, open to the addresses and ports written to: the ordinary home router.
    Port,
    /// A new outside port per destination, open to that destination only: a provider's shared
    /// address, a phone's hotspot, some company networks.
    Symmetric,
    /// UDP goes nowhere.
    Closed,
}

struct Home {
    nat: Nat,
    inside: SocketAddr,
    outside: Ipv4Addr,
    mail: mpsc::UnboundedSender<(SocketAddr, Vec<u8>)>,
    ports: HashMap<Option<SocketAddr>, u16>,
    wrote: HashSet<(u16, SocketAddr)>,
}

#[derive(Default)]
struct World(Mutex<Vec<Home>>);

impl std::fmt::Debug for World {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("World")
    }
}

impl World {
    fn send(&self, from: SocketAddr, to: SocketAddr, data: &[u8]) {
        let mut homes = self.0.lock().unwrap();
        let me = homes.iter_mut().find(|h| h.inside == from).unwrap();
        let seen_as = match me.nat {
            Nat::Closed => return,
            Nat::None => from,
            nat => {
                let key = (nat == Nat::Symmetric).then_some(to);
                let next = 40000 + me.ports.len() as u16;
                let port = *me.ports.entry(key).or_insert(next);
                me.wrote.insert((port, to));
                (me.outside, port).into()
            }
        };
        // The servers that tell an address: anything to port 3478.
        if to.port() == 3478 {
            let _ = me.mail.send((to, stun_answer(data, seen_as)));
            return;
        }
        for h in homes.iter() {
            let open = match h.nat {
                Nat::None => h.inside == to,
                Nat::Closed => false,
                nat => {
                    to.ip() == h.outside
                        && h.ports.values().any(|p| *p == to.port())
                        && (nat == Nat::Full || h.wrote.contains(&(to.port(), seen_as)))
                }
            };
            if open {
                let _ = h.mail.send((seen_as, data.to_vec()));
            }
        }
    }
}

fn stun_answer(request: &[u8], seen: SocketAddr) -> Vec<u8> {
    let SocketAddr::V4(seen) = seen else { unreachable!() };
    let mut b = vec![1, 1, 0, 12];
    b.extend(&request[4..20]);
    b.extend([0, 1, 0, 8, 0, 1]);
    b.extend(seen.port().to_be_bytes());
    b.extend(seen.ip().octets());
    b
}

struct Socket {
    world: Arc<World>,
    at: SocketAddr,
    mail: Mutex<mpsc::UnboundedReceiver<(SocketAddr, Vec<u8>)>>,
}

impl std::fmt::Debug for Socket {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.at)
    }
}

#[derive(Debug)]
struct Ready;
impl UdpPoller for Ready {
    fn poll_writable(self: Pin<&mut Self>, _: &mut Context) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

impl AsyncUdpSocket for Socket {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        Box::pin(Ready)
    }
    fn try_send(&self, t: &Transmit) -> io::Result<()> {
        self.world.send(self.at, t.destination, t.contents);
        Ok(())
    }
    fn poll_recv(&self, cx: &mut Context, bufs: &mut [IoSliceMut<'_>], meta: &mut [RecvMeta]) -> Poll<io::Result<usize>> {
        let Some((from, data)) = std::task::ready!(self.mail.lock().unwrap().poll_recv(cx)) else {
            return Poll::Pending;
        };
        bufs[0][..data.len()].copy_from_slice(&data);
        meta[0] = RecvMeta { addr: from, len: data.len(), stride: data.len(), ecn: None, dst_ip: None };
        Poll::Ready(Ok(1))
    }
    fn local_addr(&self) -> io::Result<SocketAddr> {
        Ok(self.at)
    }
}

async fn home(world: &Arc<World>, n: u8, nat: Nat, keys: &Arc<Keys>) -> (Net, Outside) {
    let outside = Ipv4Addr::new(203, 0, 113, n);
    let inside: SocketAddr = match nat {
        Nat::None => (outside, 5000).into(),
        _ => (Ipv4Addr::new(192, 168, n, 2), 5000).into(),
    };
    let (mail, rx) = mpsc::unbounded_channel();
    world.0.lock().unwrap().push(Home { nat, inside, outside, mail, ports: HashMap::new(), wrote: HashSet::new() });
    let socket = Socket { world: world.clone(), at: inside, mail: Mutex::new(rx) };
    let net = Net::on(Arc::new(socket), vec![inside], keys.clone()).unwrap();
    let servers = ["198.51.100.1:3478".parse().unwrap(), "198.51.100.2:3478".parse().unwrap()];
    let outside = net.outside(&servers).await;
    (net, outside)
}

async fn pair(a: Nat, b: Nat) -> Result<Route, NoPath> {
    let (world, keys) = (Arc::new(World::default()), Arc::new(Keys::new()));
    let (a, seen_a) = home(&world, 1, a, &keys).await;
    let (b, seen_b) = home(&world, 2, b, &keys).await;
    let within = Duration::from_secs(4);
    let (offer_a, offer_b) = (a.offer(&seen_a, true), b.offer(&seen_b, false));
    let (x, y) = tokio::join!(a.link(&offer_b, within), b.link(&offer_a, within));
    match (x, y) {
        (Ok(x), Ok(y)) => {
            let (mut tx, _rx) = x.conn.open_bi().await.unwrap();
            tx.write_all(b"film").await.unwrap();
            tx.finish().unwrap();
            let (_tx, mut rx) = y.conn.accept_bi().await.unwrap();
            assert_eq!(rx.read_to_end(10).await.unwrap(), b"film");
            Ok(x.route)
        }
        (Err(e), Err(_)) => Err(e.downcast().unwrap()),
        (x, y) => panic!("one side only: {:?} {:?}", x.map(|l| l.route), y.map(|l| l.route)),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn every_pair_of_routers() {
    use Nat::*;
    let all = [None, Full, Port, Symmetric, Closed];
    let mut runs = vec![];
    for a in all {
        for b in all {
            runs.push(tokio::spawn(async move { (a, b, pair(a, b).await) }));
        }
    }
    for run in runs {
        let (a, b, got) = run.await.unwrap();
        // What cannot work: no UDP at all, and a port chosen per destination on one side against a
        // router on the other that lets in only whom it was told to expect.
        let hopeless = a == Closed || b == Closed || (a == Symmetric && matches!(b, Symmetric | Port)) || (b == Symmetric && a == Port);
        match got {
            Ok(route) => assert!(!hopeless && route == Route::Ipv4, "{a:?} with {b:?} connected"),
            Err(why) => assert!(hopeless && why == NoPath::Silence, "{a:?} with {b:?}: {why:?}"),
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_router_is_told_by_two_servers() {
    for (nat, says) in [
        (Nat::None, Mapping::Open),
        (Nat::Full, Mapping::Stable),
        (Nat::Port, Mapping::Stable),
        (Nat::Symmetric, Mapping::PerDestination),
        (Nat::Closed, Mapping::Blocked),
    ] {
        let (_net, seen) = home(&Arc::new(World::default()), 1, nat, &Arc::new(Keys::new())).await;
        assert_eq!(seen.mapping, says, "{nat:?}");
    }
}

/// Somebody who knows the addresses but not the room's secret gets no answer, let alone a connection.
#[tokio::test(flavor = "multi_thread")]
async fn a_stranger_is_not_answered() {
    let world = Arc::new(World::default());
    let (a, seen_a) = home(&world, 1, Nat::None, &Arc::new(Keys::new())).await;
    let (b, seen_b) = home(&world, 2, Nat::None, &Arc::new(Keys::new())).await;
    let within = Duration::from_secs(1);
    let (offer_a, offer_b) = (a.offer(&seen_a, true), b.offer(&seen_b, false));
    let (x, y) = tokio::join!(a.link(&offer_b, within), b.link(&offer_a, within));
    assert_eq!(x.err().unwrap().downcast::<NoPath>().unwrap(), NoPath::Silence);
    assert!(y.is_err());
}

/// A member with the room's secret and another certificate than the one offered: the relay, or
/// anybody else, put in the middle.
#[tokio::test(flavor = "multi_thread")]
async fn another_certificate_is_refused() {
    // Which of the two dials is decided by their random ids, and each case fails in its own place.
    let runs = (0..8).map(|_| tokio::spawn(one_wrong_certificate()));
    for run in futures_util::future::join_all(runs).await {
        run.unwrap();
    }
}

async fn one_wrong_certificate() {
    let (world, keys) = (Arc::new(World::default()), Arc::new(Keys::new()));
    let (a, seen_a) = home(&world, 1, Nat::None, &keys).await;
    let (b, seen_b) = home(&world, 2, Nat::None, &keys).await;
    let within = Duration::from_secs(2);
    let (offer_a, mut offer_b) = (a.offer(&seen_a, true), b.offer(&seen_b, false));
    offer_b.cert = [9; 32];
    let (x, y) = tokio::join!(a.link(&offer_b, within), b.link(&offer_a, within));
    assert!(x.is_err() && y.is_err());
}
