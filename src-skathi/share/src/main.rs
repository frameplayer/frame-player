//! The prototype of V2-37, for two computers in two homes. Nothing here is the player's: no
//! questions asked before a file is sent, no limit on guests. It measures, and prints what it found
//! as one line of JSON with no address, name or file in it.
//!
//!     share-lab net                          what this network does to UDP
//!     share-lab send FILM                    prints an invitation, then gives the film out
//!     share-lab get INVITATION [--to DIR]    watches with a stopwatch, then fetches the rest
//!               [--mbit 10]                  the film's bitrate, for the stopwatch
//!               [--play]                     an address for a real player instead of the stopwatch
//!               [--watch-only]               do not fetch the rest
//!     --relay ws://127.0.0.1:8080            another relay; --loopback for two on one machine

use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        Arc,
    },
    time::{Duration, Instant},
};

use anyhow::{bail, Context, Result};
use frameplayer_share::{
    engine::Film,
    keys::Keys,
    metainfo,
    net::Net,
    room::{Room, RELAY},
    share::{Role, Share, Speed, State},
    watch,
};
use serde_json::json;

const STUN: [&str; 2] = ["stun.cloudflare.com:3478", "stun.l.google.com:19302"];

struct Args {
    words: Vec<String>,
    flags: Vec<(String, String)>,
}

impl Args {
    fn read() -> Result<Self> {
        let (mut words, mut flags) = (vec![], vec![]);
        let mut args = std::env::args().skip(1);
        while let Some(a) = args.next() {
            match a.as_str() {
                "--play" | "--watch-only" | "--loopback" => flags.push((a, String::new())),
                "--to" | "--mbit" | "--relay" => {
                    let value = args.next().with_context(|| format!("{a} needs a value"))?;
                    flags.push((a, value));
                }
                _ if a.starts_with("--") => bail!("no such option: {a}"),
                _ => words.push(a),
            }
        }
        Ok(Self { words, flags })
    }
    fn flag(&self, name: &str) -> Option<&str> {
        self.flags.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    // The relay's TLS asks for the process's one provider, and two are compiled in.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "frameplayer_share=info,error".into()))
        .with_writer(std::io::stderr)
        .init();
    let args = Args::read()?;
    let words: Vec<&str> = args.words.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["net"] => {
            let net = Net::bind(Arc::new(Keys::new()), false)?;
            let seen = net.outside(&stun_servers().await).await;
            let v6 = seen.addrs.iter().any(SocketAddr::is_ipv6);
            println!("{}", json!({ "udp": seen.mapping, "ipv6": v6 }));
            Ok(())
        }
        ["send", film] => send(&args, film.into()).await,
        ["get", invitation] => get(&args, invitation).await,
        _ => bail!("share-lab net | send FILM | get INVITATION"),
    }
}

async fn stun_servers() -> Vec<SocketAddr> {
    let found = STUN.iter().map(tokio::net::lookup_host);
    let mut servers = vec![];
    for found in futures_util::future::join_all(found).await {
        let found: Vec<SocketAddr> = found.map(Iterator::collect).unwrap_or_default();
        servers.extend(found.iter().find(|a| a.is_ipv4()));
        servers.extend(found.iter().find(|a| a.is_ipv6()));
    }
    servers
}

/// Join the room, keep saying where this member is, and hand over everybody who speaks.
async fn join(args: &Args, invitation: Option<&str>) -> Result<(Arc<Share>, String, tempdir::Dir)> {
    let mut room = Room::join(args.flag("--relay").unwrap_or(RELAY), invitation).await?;
    let net = Arc::new(Net::bind(room.keys.clone(), args.flag("--loopback").is_some())?);
    let state = tempdir::Dir::new()?;
    let share = Share::new(net.clone(), &state.0, room.sender.map_or(Role::Sender, Role::Guest)).await?;
    let invitation = room.invitation(&net.print);

    let servers = stun_servers().await;
    let mut seen = net.outside(&servers).await;
    eprintln!("this network: {}", json!({ "udp": seen.mapping }));
    let me = share.clone();
    tokio::spawn(async move {
        let mut said = net.offer(&seen);
        room.say.send_replace(Some(said.clone()));
        // Often enough that the router keeps the port while nobody has come yet.
        let mut again = tokio::time::interval(Duration::from_secs(20));
        loop {
            tokio::select! {
                offer = room.heard.recv() => match offer {
                    Some(o) => me.member(o),
                    None => {
                        eprintln!("the relay is gone; whoever is connected stays connected");
                        return;
                    }
                },
                _ = again.tick() => {
                    seen = net.outside(&servers).await.or_before(&seen);
                    let now = net.offer(&seen);
                    if now != said {
                        said = now;
                        room.say.send_replace(Some(said.clone()));
                    }
                }
            }
        }
    });
    Ok((share, invitation, state))
}

async fn send(args: &Args, path: PathBuf) -> Result<()> {
    let size = path.metadata().context("the film")?.len();
    let done = Arc::new(AtomicU64::new(0));
    let stop = Arc::new(AtomicBool::new(false));
    let hashing = {
        let (path, done, stop) = (path.clone(), done.clone(), stop.clone());
        let threads = std::thread::available_parallelism().map_or(2, usize::from) / 2;
        tokio::task::spawn_blocking(move || {
            let started = Instant::now();
            metainfo::make(&path, threads, &done, &stop).map(|made| (made, size as f64 / 1e6 / started.elapsed().as_secs_f64()))
        })
    };
    let (share, invitation, _state) = join(args, None).await.inspect_err(|_| stop.store(true, Relaxed))?;
    println!("invitation: {invitation}");
    while !hashing.is_finished() {
        eprintln!("hashing: {:.0} %", done.load(Relaxed) as f64 / size as f64 * 100.0);
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    let (made, hashed) = hashing.await??;
    let film = share.offer_file(&path, made).await?;
    eprintln!("hashed at {hashed:.0} MB/s");
    eprintln!("sending; Ctrl+C stops");
    tokio::select! {
        () = report(&share, &film) => {}
        _ = tokio::signal::ctrl_c() => {}
    }
    println!("{}", json!({ "hash_mb_s": hashed.round(), "sent_bytes": film.stats().uploaded_bytes, "members": share.states() }));
    share.stop().await;
    Ok(())
}

async fn get(args: &Args, invitation: &str) -> Result<()> {
    let mbit: f64 = args.flag("--mbit").unwrap_or("10").parse()?;
    if !mbit.is_finite() || mbit <= 0.0 {
        bail!("--mbit is the film's bitrate");
    }
    let folder = PathBuf::from(args.flag("--to").unwrap_or("share-lab-received"));
    let started = Instant::now();
    let (share, _, _state) = join(args, Some(invitation)).await?;
    let receiving = share.receive(&folder);
    tokio::pin!(receiving);
    let (film, shared) = loop {
        tokio::select! {
            r = &mut receiving => break r?,
            () = tokio::time::sleep(Duration::from_secs(2)) => eprintln!("{}", json!(share.states())),
        }
    };
    let known = started.elapsed();
    eprintln!("{} — {:.0} MB, {} pieces", shared.name, shared.size as f64 / 1e6, shared.pieces);
    let reporting = { let (share, film) = (share.clone(), film.clone()); tokio::spawn(async move { report(&share, &film).await }) };

    if args.flag("--play").is_some() {
        println!("open in a player: http://{}/film", watch::serve(film.clone()).await?);
        tokio::signal::ctrl_c().await?;
        reporting.abort();
        share.stop().await;
        return Ok(());
    }
    let rate = mbit * 1e6 / 8.0;
    // The start, a long jump ahead, and a jump back to between the two: none of it has arrived.
    let mut views = vec![];
    for (name, from) in [("start", 0.0), ("ahead", 0.6), ("back", 0.3)] {
        let seen = tokio::time::timeout(Duration::from_secs(90), watch::view(&film, from, 10.0, rate)).await;
        let seen = seen.ok().transpose()?;
        eprintln!("{name}: {}", json!(seen));
        views.push(json!({ "at": name, "seen": seen }));
    }
    let mut whole = None;
    if args.flag("--watch-only").is_none() {
        let (at, had) = (Instant::now(), film.stats().progress_bytes);
        film.wait_until_completed().await?;
        whole = Some(json!({
            "bytes": shared.size - had,
            "mbit_s": (shared.size - had) as f64 * 8e-6 / at.elapsed().as_secs_f64().max(1e-3),
        }));
    }
    reporting.abort();
    println!("{}", json!({
        "joined_to_known_ms": known.as_millis() as u64, "watched_at_mbit": mbit, "views": views, "rest": whole, "members": share.states(),
    }));
    share.stop().await;
    Ok(())
}

async fn report(share: &Share, film: &Film) {
    let (mut down, mut up) = (Speed::from(0), Speed::from(0));
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let s = film.stats();
        let linked = share.states().iter().filter(|s| matches!(s, State::Linked { .. })).count();
        eprintln!(
            "{:5.1} %  down {:6.1}  up {:6.1} Mbit/s  members {linked}/{}",
            s.progress_bytes as f64 / s.total_bytes.max(1) as f64 * 100.0,
            down.mbit(s.progress_bytes),
            up.mbit(s.uploaded_bytes),
            share.states().len(),
        );
    }
}

/// The engine's notes of one share, gone with it.
mod tempdir {
    pub struct Dir(pub std::path::PathBuf);
    impl Dir {
        pub fn new() -> std::io::Result<Self> {
            let name: [u8; 8] = frameplayer_share::keys::random();
            let dir = std::env::temp_dir().join(format!("share-lab-{:x}", u64::from_ne_bytes(name)));
            std::fs::create_dir(&dir)?;
            Ok(Self(dir))
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}
