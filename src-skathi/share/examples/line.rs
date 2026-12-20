//! What a home line does to a share: `cargo run --release --example line`, about half a minute.
//!
//! The two roads of V2-37 side by side (QUIC, and the engine's own uTP), and the whole share watched
//! with a stopwatch, each over the same imagined line: so much upload, so much delay, some loss, and
//! a router that queues 150 ms and drops the rest.

use std::{
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, AtomicU64},
        Arc,
    },
    time::Duration,
};

use anyhow::Result;
use frameplayer_share::{
    keys::{random, Keys},
    metainfo,
    net::{Mapping, Net, Offer, Outside},
    share::{Role, Share},
    watch,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UdpSocket,
    time::Instant,
};

#[derive(Clone, Copy, Debug)]
struct Line {
    mbit: f64,
    one_way_ms: u64,
    loss: f64,
}

const QUEUE: Duration = Duration::from_millis(150);
const RUN: Duration = Duration::from_secs(10);

/// A port that stands for `target` at the other end of the line.
async fn through(line: Line, target: SocketAddr) -> Result<SocketAddr> {
    let (near, far) = (Arc::new(UdpSocket::bind("127.0.0.1:0").await?), Arc::new(UdpSocket::bind("127.0.0.1:0").await?));
    let addr = near.local_addr()?;
    let (who_tx, who) = tokio::sync::watch::channel(None);
    tokio::spawn(one_way(line, near.clone(), far.clone(), tokio::sync::watch::channel(Some(target)).1, Some(who_tx)));
    tokio::spawn(one_way(line, far, near, who, None));
    Ok(addr)
}

async fn one_way(
    line: Line,
    from: Arc<UdpSocket>,
    to: Arc<UdpSocket>,
    target: tokio::sync::watch::Receiver<Option<SocketAddr>>,
    learn: Option<tokio::sync::watch::Sender<Option<SocketAddr>>>,
) {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(Instant, Vec<u8>)>();
    tokio::spawn(async move {
        while let Some((at, data)) = rx.recv().await {
            tokio::time::sleep_until(at).await;
            let target = *target.borrow();
            if let Some(t) = target {
                let _ = to.send_to(&data, t).await;
            }
        }
    });
    let (mut buf, mut free) = (vec![0; 65536], Instant::now());
    while let Ok((n, who)) = from.recv_from(&mut buf).await {
        if let Some(l) = &learn {
            l.send_replace(Some(who));
        }
        let now = Instant::now();
        free = free.max(now);
        if free - now > QUEUE || rand::random::<f64>() < line.loss {
            continue;
        }
        free += Duration::from_secs_f64(n as f64 * 8.0 / (line.mbit * 1e6));
        let _ = tx.send((free + Duration::from_millis(line.one_way_ms), buf[..n].to_vec()));
    }
}

fn nets() -> Result<(Arc<Net>, Arc<Net>)> {
    let keys = Arc::new(Keys::new());
    Ok((Arc::new(Net::bind(keys.clone(), true, None)?), Arc::new(Net::bind(keys, true, None)?)))
}

fn local(net: &Net) -> Offer {
    let mut o = net.offer(&Outside { addrs: vec![], mapping: Mapping::Unsure });
    o.addrs.retain(|a| a.ip().is_loopback());
    o
}

/// The sender is reachable only through the line; the guest is not told of at all, as the sender
/// learns their address from the first check.
async fn offers(line: Line, sender: &Net, guest: &Net) -> Result<(Offer, Offer)> {
    let (mut s, mut g) = (local(sender), local(guest));
    s.addrs = vec![through(line, s.addrs[0]).await?];
    g.addrs = vec![];
    Ok((s, g))
}

async fn measure(mut rx: impl tokio::io::AsyncRead + Unpin) -> Result<f64> {
    let (mut buf, mut got, start) = (vec![0; 1 << 16], 0usize, Instant::now());
    while let Ok(n) = tokio::time::timeout_at(start + RUN, rx.read(&mut buf)).await {
        got += n?;
    }
    Ok(got as f64 * 8e-6 / RUN.as_secs_f64())
}

async fn pour(mut tx: impl tokio::io::AsyncWrite + Unpin) {
    while tx.write_all(&[7; 1 << 14]).await.is_ok() {}
}

async fn quic(line: Line) -> Result<f64> {
    let (a, b) = nets()?;
    let (to_a, to_b) = offers(line, &a, &b).await?;
    let within = Duration::from_secs(10);
    let (x, y) = tokio::join!(a.link(&to_b, within), b.link(&to_a, within));
    let (x, y) = (x?, y?);
    let (tx, _keep) = x.conn.open_bi().await?;
    tokio::spawn(pour(tx));
    let (_keep, rx) = y.conn.accept_bi().await?;
    measure(rx).await
}

async fn utp(line: Line) -> Result<f64> {
    use librqbit_utp::UtpSocketUdp;
    let a = UtpSocketUdp::new_udp("127.0.0.1:0".parse()?).await?;
    let b = UtpSocketUdp::new_udp("127.0.0.1:0".parse()?).await?;
    let to_a = through(line, a.bind_addr()).await?;
    let (x, y) = tokio::join!(a.accept(), async {
        let mut y = b.connect(to_a).await?;
        // An acceptor learns of the connection from its first packet.
        y.write_all(b"!").await.ok();
        Ok::<_, librqbit_utp::Error>(y)
    });
    let (_r, tx) = x?.split();
    let (rx, _w) = y?.split();
    tokio::spawn(pour(tx));
    measure(rx).await
}

async fn share(line: Line, film_mbit: f64) -> Result<String> {
    let dir = std::env::temp_dir().join(format!("share-line-{:x}", u64::from_ne_bytes(random())));
    std::fs::create_dir(&dir)?;
    let (path, rate) = (dir.join("film.mkv"), film_mbit * 1e6 / 8.0);
    std::fs::write(&path, vec![3; (rate * 600.0) as usize])?;
    let (a, b) = nets()?;
    let (to_a, to_b) = offers(line, &a, &b).await?;
    let guest = Role::Guest(a.print[..16].try_into()?);
    let (send, get) = (Share::new(a, &dir.join("a"), Role::Sender).await?, Share::new(b, &dir.join("b"), guest).await?);
    let made = metainfo::make(&path, 4, &AtomicU64::new(0), &AtomicBool::new(false))?;
    send.offer_file(&path, made).await?;
    send.member(to_b);
    get.member(to_a);
    let (film, _) = get.receive(&dir.join("got"), None).await?;
    let mut said = String::new();
    for (name, from) in [("start", 0.0), ("ahead", 0.6), ("back", 0.3)] {
        let v = watch::view(&film, from, 5.0, rate).await?;
        said += &format!("  {name} {:.1} s, {} stalls {:.1} s", v.start_ms as f64 / 1e3, v.stalls, v.stalled_s);
    }
    tokio::join!(send.stop(), get.stop());
    std::fs::remove_dir_all(&dir)?;
    Ok(said)
}

#[tokio::main]
async fn main() -> Result<()> {
    let line = |mbit, one_way_ms, loss| Line { mbit, one_way_ms, loss };
    let mut runs = vec![];
    for l in [line(20.0, 15, 0.0), line(20.0, 15, 0.01), line(50.0, 50, 0.0), line(50.0, 50, 0.003), line(20.0, 100, 0.01)] {
        runs.push(tokio::spawn(async move {
            let (q, u) = tokio::join!(quic(l), utp(l));
            format!("{l:?}: QUIC {:.1}, uTP {:.1} Mbit/s", q.unwrap_or(-1.0), u.unwrap_or(-1.0))
        }));
    }
    for r in runs {
        println!("{}", r.await?);
    }
    let mut runs = vec![];
    for (l, film) in [(line(20.0, 15, 0.0), 8.0), (line(20.0, 15, 0.003), 15.0), (line(50.0, 50, 0.003), 8.0), (line(10.0, 30, 0.0), 8.0)] {
        runs.push(tokio::spawn(async move {
            let r = tokio::time::timeout(Duration::from_secs(50), share(l, film)).await;
            format!("{l:?}, a film of {film} Mbit/s:{}", r.map_or("  not in 50 s".into(), |r| r.unwrap_or_else(|e| format!("  {e:#}"))))
        }));
    }
    for r in runs {
        println!("{}", r.await?);
    }
    Ok(())
}
