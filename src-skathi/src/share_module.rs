//! `native:share`: a local file sent to the room, from player to player (docs/ROADMAP-v2.md, V2-37).
//!
//! The work is the `share/` crate's: the connections between the members, the film's torrent on
//! loopback, its address for mpv. This module holds the one share this player is in, as its sender or
//! as a guest, and answers the page, which talks to the room (`app/src/lib/sync/share.svelte.ts`):
//! what the members say to each other goes through the relay, and the host never sees the relay.
//!
//! **Nothing here runs before the viewer said yes**: the page calls `share_send` from the sender's
//! dialog and `share_take` from a guest's, and neither hashing nor a socket exists before that.
//!
//! Calls are started and answered by the `done` event, as `native:torrents` does it. Everything that
//! changes by itself (hashing, the links, the speeds) is read with `share_status`.
use std::collections::HashMap;
use std::fs::File;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed, Ordering::SeqCst};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use anyhow::{bail, Context};
use frameplayer_share::{
    engine::Film,
    keys::{random, Keys},
    metainfo::{self, Stamp},
    net::{Id, Mapping, Net, Offer, Outside},
    share::{Role, SenderMark, Share, Speed, State},
    stun, watch,
};
use serde::Serialize;
use serde_json::{json, Value};

/// Members one player is connected to. A small limit on purpose: a share is for people who know each
/// other (the roadmap item, "The law"), and every one of them costs the sender's upload.
const MAX_MEMBERS: usize = 8;
/// Left free on the guest's disk beside the film.
const SPARE: u64 = 512 << 20;
/// Often enough that a router keeps the port, and that a changed network is noticed.
const ASK_AGAIN: Duration = Duration::from_secs(20);

static UI: OnceLock<skathi::Handle> = OnceLock::new();

pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
}

fn job<T, F>(id: f64, work: F)
where
    T: Serialize + Send + 'static,
    F: Future<Output = anyhow::Result<T>> + Send + 'static,
{
    crate::net_runtime::spawn(async move {
        // A task of its own: a panic in it is an answer, not a promise the page waits on forever.
        let answer = match crate::net_runtime::spawn(work).await {
            Ok(Ok(value)) => json!({ "id": id, "ok": true, "value": serde_json::to_value(value).unwrap_or(Value::Null) }),
            Ok(Err(error)) => json!({ "id": id, "ok": false, "error": format!("{error:#}") }),
            Err(e) => {
                eprintln!("[share] a call panicked: {e}");
                json!({ "id": id, "ok": false, "error": "internal error" })
            }
        };
        if let Some(ui) = UI.get() {
            let _ = ui.emit_to("share", "done", &answer);
        }
    });
}

/// What is wrong on this side of the share, in the words the room's rows are built from.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Fault {
    /// The sender's file is not where it was, is not the one that was hashed, cannot be read.
    FileGone,
    FileChanged,
    FileUnreadable,
    /// The guest's disk is full, or cannot be written to.
    NoSpace,
    CannotWrite,
    /// What came is not the film that was offered.
    Refused,
}

struct Running {
    /// When it was asked for (`TURN`): a stop asked for before that is not about it.
    turn: u64,
    share: Arc<Share>,
    net: Arc<Net>,
    /// The page's name for each member (their id in the room), and the share's own.
    who: Mutex<HashMap<String, Id>>,
    outside: Mutex<Outside>,
    /// The sender's file as it was hashed; none on a guest.
    source: Option<(PathBuf, Mutex<Option<Stamp>>)>,
    size: u64,
    hashed: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    film: Mutex<Option<(Film, Option<String>)>>,
    fault: Mutex<Option<Fault>>,
    speed: Mutex<(Speed, Speed)>,
    tasks: Mutex<Vec<tokio::task::JoinHandle<()>>>,
    folder: Folder,
}

/// The share this player is in. One at a time: a room watches one film.
static RUNNING: tokio::sync::Mutex<Option<Arc<Running>>> = tokio::sync::Mutex::const_new(None);
/// Counted by every start and every stop as the page asks for it. A start takes seconds, and one that
/// was overtaken meanwhile is dropped rather than left running with nobody to stop it.
static TURN: AtomicU64 = AtomicU64::new(0);

fn turn() -> u64 {
    TURN.fetch_add(1, SeqCst) + 1
}

/// Whom to ask how this player is reached. A test asks nobody.
async fn servers() -> Vec<std::net::SocketAddr> {
    if cfg!(test) { Vec::new() } else { stun::servers().await }
}

impl Running {
    async fn start(turn: u64, keys: Keys, role: Role, route: &crate::net_route::Route, source: Option<&Path>, size: u64) -> anyhow::Result<Arc<Self>> {
        // The torrents' route setting holds for a share too: past the VPN, or by one interface only.
        let device = crate::net_route::resolve(route).map_err(anyhow::Error::msg)?;
        let folder = Folder::new(&shares_dir())?;
        // Two players on one computer, for trying it out.
        let loopback = std::env::var_os("FPUI_SHARE_LOOPBACK").is_some();
        let net = Arc::new(Net::bind(Arc::new(keys), loopback, device.as_deref())?);
        let outside = net.outside(&servers().await).await;
        eprintln!("[share] this network: {:?}", outside.mapping);
        let share = Share::new(net.clone(), &folder.path.join("state"), role).await?;
        let it = Arc::new(Self {
            turn,
            share,
            net,
            who: Mutex::default(),
            outside: Mutex::new(outside),
            source: source.map(|p| (p.to_owned(), Mutex::new(None))),
            size,
            hashed: Arc::default(),
            stop: Arc::default(),
            film: Mutex::default(),
            fault: Mutex::default(),
            speed: Mutex::new((Speed::from(0), Speed::from(0))),
            tasks: Mutex::default(),
            folder,
        });
        let me = Arc::downgrade(&it);
        it.task(async move {
            loop {
                tokio::time::sleep(ASK_AGAIN).await;
                let Some(me) = me.upgrade() else { return };
                let before = me.outside.lock().unwrap().clone();
                let now = me.net.outside(&servers().await).await.or_before(&before);
                *me.outside.lock().unwrap() = now;
            }
        });
        Ok(it)
    }

    fn task(&self, work: impl Future<Output = ()> + Send + 'static) {
        self.tasks.lock().unwrap().push(tokio::spawn(work));
    }

    fn offer(&self) -> Offer {
        self.net.offer(&self.outside.lock().unwrap())
    }

    fn mapping(&self) -> Mapping {
        self.outside.lock().unwrap().mapping
    }

    /// Hash the film and give it out. Whoever is connected waits for it meanwhile.
    async fn hash(self: Arc<Self>) -> anyhow::Result<()> {
        let (path, stamp) = self.source.as_ref().expect("a sender");
        let (file, done, stop) = (path.clone(), self.hashed.clone(), self.stop.clone());
        let threads = std::thread::available_parallelism().map_or(2, usize::from) / 2;
        let made = tokio::task::spawn_blocking(move || metainfo::make(&file, threads, &done, &stop)).await??;
        *stamp.lock().unwrap() = Some(made.stamp);
        if made.stamp.size != self.size {
            // Written to since its size was told to the room: no guest would take it.
            *self.fault.lock().unwrap() = Some(Fault::FileChanged);
            return Ok(());
        }
        let film = self.share.offer_file(path, made).await?;
        *self.film.lock().unwrap() = Some((film, None));
        Ok(())
    }

    /// Wait for the sender to say which film it is, and give it an address mpv opens.
    async fn take(self: Arc<Self>) -> anyhow::Result<()> {
        let (film, shared) = self.share.receive(&self.folder.path.join("film"), Some(self.size)).await?;
        let (url, door) = watch::serve(film.clone(), &shared.name).await?;
        self.tasks.lock().unwrap().push(door);
        *self.film.lock().unwrap() = Some((film, Some(url)));
        Ok(())
    }

    fn fault(&self) -> Option<Fault> {
        if let Some((path, stamp)) = &self.source {
            let now = match path.metadata() {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Fault::FileGone),
                Err(_) => return Some(Fault::FileUnreadable),
                Ok(m) => Stamp::of(&m).ok(),
            };
            if stamp.lock().unwrap().is_some_and(|then| Some(then) != now) {
                return Some(Fault::FileChanged);
            }
        } else if self.film.lock().unwrap().as_ref().is_some_and(|(f, _)| f.stats().error.is_some()) {
            return Some(self.write_fault());
        }
        *self.fault.lock().unwrap()
    }

    fn write_fault(&self) -> Fault {
        match crate::cast::convert::free_bytes(&self.folder.path) {
            Some(free) if free < 64 << 20 => Fault::NoSpace,
            _ => Fault::CannotWrite,
        }
    }

    fn status(&self) -> Status {
        let (have, sent, url) = match &*self.film.lock().unwrap() {
            Some((film, url)) => {
                let s = film.stats();
                (s.progress_bytes, s.uploaded_bytes, url.clone())
            }
            None => (0, 0, None),
        };
        let (down, up) = {
            let mut speed = self.speed.lock().unwrap();
            (speed.0.mbit(have), speed.1.mbit(sent))
        };
        let states = self.share.states();
        let members = self.who.lock().unwrap().iter().filter_map(|(who, id)| Some((who.clone(), states.get(id)?.clone()))).collect();
        // Each lock is let go of before the next is taken: inside the struct below a guard would live to its
        // end, and `fault` takes the film's again.
        let (offer, udp, fault) = (self.offer(), self.mapping(), self.fault());
        let ready = self.film.lock().unwrap().is_some();
        Status {
            offer,
            udp,
            ready,
            hashed: if self.source.is_some() { self.hashed.load(Relaxed) } else { 0 },
            url,
            have,
            // The sender has the whole film from the start: a jump there is not a speed.
            down: if self.source.is_some() { 0.0 } else { down },
            up,
            members,
            fault,
        }
    }

    async fn stop(&self) {
        self.stop.store(true, Relaxed);
        for t in self.tasks.lock().unwrap().drain(..) {
            t.abort();
        }
        self.share.stop().await;
        *self.film.lock().unwrap() = None;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    /// Where this player is reached. For the members who said yes, and for nobody else.
    offer: Offer,
    udp: Mapping,
    /// The sender's film is hashed and given out; a guest's has begun to arrive.
    ready: bool,
    hashed: u64,
    /// The film's address for mpv, on this machine only.
    url: Option<String>,
    have: u64,
    /// Megabits a second since the last look.
    down: f64,
    up: f64,
    members: HashMap<String, State>,
    fault: Option<Fault>,
}

/// What a share needs on the disk: the engine's notes, and a guest's film. Gone with the share, or at
/// the next start when the player did not get to it.
struct Folder {
    path: PathBuf,
    /// Held while the share runs, so that another copy of the player does not take it for a left one.
    _lock: File,
}

const LOCK: &str = "in-use";

impl Folder {
    fn new(dir: &Path) -> anyhow::Result<Self> {
        let name: [u8; 8] = random();
        let path = dir.join(format!("{:016x}", u64::from_ne_bytes(name)));
        std::fs::create_dir_all(dir)?;
        let _gate = gate(dir)?;
        std::fs::create_dir(&path)?;
        let lock = File::create(path.join(LOCK))?;
        lock.try_lock().context("the share's folder")?;
        Ok(Self { path, _lock: lock })
    }
}

/// Held while a folder is made and while the left ones are swept, so that another copy of the player
/// does not sweep one that has not got its own lock yet.
fn gate(dir: &Path) -> std::io::Result<File> {
    let gate = File::create(dir.join("gate"))?;
    gate.lock()?;
    Ok(gate)
}

impl Drop for Folder {
    fn drop(&mut self) {
        // The engine lets go of its files a moment after it was stopped, and Windows deletes no open file.
        let path = self.path.clone();
        std::thread::spawn(move || {
            for wait in [0, 200, 1000, 3000] {
                std::thread::sleep(Duration::from_millis(wait));
                if std::fs::remove_dir_all(&path).is_ok() || !path.exists() {
                    return;
                }
            }
        });
    }
}

fn shares_dir() -> PathBuf {
    crate::commands::cache_dir().join("shares")
}

/// Delete what a player that was killed left behind. What another copy of it is using stays.
fn sweep(dir: &Path) {
    // No folder for shares: nothing was ever received here.
    let Ok(_gate) = gate(dir) else { return };
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let used = File::open(path.join(LOCK)).is_ok_and(|f| f.try_lock().is_err());
        if !used {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

/// Called once at the player's start, on a thread of its own: a received film is many gigabytes.
pub fn sweep_left() {
    std::thread::spawn(|| sweep(&shares_dir()));
}

/// The share before it runs until the new one is here, so a start that fails takes nothing from a guest
/// who is watching what came so far.
async fn install(it: Arc<Running>) -> anyhow::Result<()> {
    let mut slot = RUNNING.lock().await;
    let overtaken = TURN.load(SeqCst) != it.turn;
    let old = if overtaken { Some(it) } else { slot.replace(it) };
    drop(slot);
    if let Some(old) = old {
        old.stop().await;
    }
    if overtaken {
        bail!("stopped");
    }
    Ok(())
}

/// Asked for at `at`: what was started since stays.
async fn stop_running(at: u64) {
    let it = RUNNING.lock().await.take_if(|it| it.turn <= at);
    if let Some(it) = it {
        it.stop().await;
    }
}

/// The player is quitting (both platforms' quit paths): the others are let go of, and a received film does
/// not stay on the disk until the next start. What cannot be deleted in that moment is swept then.
pub fn shutdown() {
    turn();
    let left = crate::net_runtime::block_on(async {
        let it = RUNNING.lock().await.take()?;
        let _ = tokio::time::timeout(Duration::from_secs(1), it.stop()).await;
        Some(it.folder.path.clone())
    });
    for wait in [0, 100, 300] {
        std::thread::sleep(Duration::from_millis(wait));
        if left.as_ref().is_none_or(|path| std::fs::remove_dir_all(path).is_ok() || !path.exists()) {
            return;
        }
    }
}

async fn running() -> anyhow::Result<Arc<Running>> {
    RUNNING.lock().await.clone().context("no share")
}

/// `start` on its own, and its failure kept as what the status says.
fn work(it: &Arc<Running>, start: impl Future<Output = anyhow::Result<()>> + Send + 'static, as_: impl FnOnce(&Running) -> Fault + Send + 'static) {
    let me = Arc::downgrade(it);
    it.task(async move {
        if let Err(e) = start.await {
            eprintln!("[share] {e:#}");
            if let Some(me) = me.upgrade() {
                *me.fault.lock().unwrap() = Some(as_(&me));
            }
        }
    });
}

async fn send(mine: u64, path: PathBuf, route: crate::net_route::Route) -> anyhow::Result<Value> {
    let size = path.metadata().context("the file cannot be read")?.len();
    let keys = Keys::new();
    let key = keys.to_text();
    let it = Running::start(mine, keys, Role::Sender, &route, Some(&path), size).await?;
    let mark: SenderMark = it.net.print[..16].try_into().expect("a print is longer");
    work(&it, it.clone().hash(), |_| Fault::FileUnreadable);
    let answer = json!({ "key": key, "mark": mark, "size": size });
    install(it).await?;
    Ok(answer)
}

async fn take(mine: u64, key: String, mark: SenderMark, size: u64, route: crate::net_route::Route) -> anyhow::Result<Value> {
    let dir = shares_dir();
    std::fs::create_dir_all(&dir)?;
    if crate::cast::convert::free_bytes(&dir).is_some_and(|free| free < size.saturating_add(SPARE)) {
        bail!("no-space");
    }
    let it = Running::start(mine, Keys::from_text(&key)?, Role::Guest(mark), &route, None, size).await?;
    work(&it, it.clone().take(), |me| match me.write_fault() {
        Fault::NoSpace => Fault::NoSpace,
        _ => Fault::Refused,
    });
    let answer = json!({ "offer": it.offer() });
    install(it).await?;
    Ok(answer)
}

/// `offer` is another member's word, carried by the relay: it is read, and the crate holds it to what
/// this player would offer itself (`net::worth_offering`, `Offer::own_id`).
async fn member(who: String, offer: Value) -> anyhow::Result<()> {
    let it = running().await?;
    let offer: Offer = serde_json::from_value(offer).context("an offer nobody can read")?;
    let mut known = it.who.lock().unwrap();
    if known.get(&who).is_some_and(|id| *id != offer.id) {
        let old = known.remove(&who).expect("just found");
        it.share.forget(&old);
    }
    if !known.contains_key(&who) && known.len() >= MAX_MEMBERS {
        bail!("full");
    }
    // Back in the room under another name, with the share they were in.
    known.retain(|w, id| *id != offer.id || *w == who);
    known.insert(who, offer.id);
    it.share.member(offer);
    Ok(())
}

#[derive(Default)]
pub struct ShareModule;

#[skathi::module(events(done = Value))]
impl ShareModule {
    /// The sender said yes: hash `path` and wait for the guests. Answers `{key, mark, size}`.
    pub fn share_send(&self, id: f64, path: String, route: Value) {
        let mine = turn();
        job(id, async move { send(mine, path.into(), serde_json::from_value(route)?).await });
    }

    /// A guest said yes: answers `{offer}`, or refuses with `no-space`.
    pub fn share_take(&self, id: f64, key: String, mark: Value, size: f64, route: Value) {
        let mine = turn();
        job(id, async move {
            if !(1.0..9e15).contains(&size) {
                bail!("a film of no size");
            }
            take(mine, key, serde_json::from_value(mark)?, size as u64, serde_json::from_value(route)?).await
        });
    }

    /// A member's offer, new or changed. `who`: what the page calls them.
    pub fn share_member(&self, id: f64, who: String, offer: Value) {
        job(id, member(who, offer));
    }

    pub fn share_forget(&self, id: f64, who: String) {
        job(id, async move {
            if let Ok(it) = running().await {
                let known = it.who.lock().unwrap().remove(&who);
                if let Some(id) = known {
                    it.share.forget(&id);
                }
            }
            Ok(())
        });
    }

    /// `Status`, or null when there is no share.
    pub fn share_status(&self, id: f64) {
        job(id, async move {
            let it = RUNNING.lock().await.clone();
            Ok(match it {
                // It asks the disk about the file, which may be on a drive that sleeps.
                Some(it) => Some(tokio::task::spawn_blocking(move || it.status()).await?),
                None => None,
            })
        });
    }

    pub fn share_stop(&self, id: f64) {
        let at = turn();
        job(id, async move {
            stop_running(at).await;
            Ok(())
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_left_folder_is_swept_and_one_in_use_is_not() {
        let dir = std::env::temp_dir().join(format!("fp-shares-{}", std::process::id()));
        let used = Folder::new(&dir).unwrap();
        let left = dir.join("left");
        std::fs::create_dir_all(left.join("film")).unwrap();
        std::fs::write(left.join(LOCK), b"").unwrap();
        sweep(&dir);
        assert!(used.path.exists() && !left.exists());
        let path = used.path.clone();
        drop(used);
        for _ in 0..100 {
            if !path.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The page's whole road, sender and guest being one process by turns is not possible (one share at
    /// a time), so the guest here is the crate's own.
    #[test]
    fn a_file_is_offered_and_a_change_of_it_is_said() {
        crate::net_runtime::block_on(async {
            let dir = std::env::temp_dir().join(format!("fp-share-file-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join("film.mkv");
            std::fs::write(&path, vec![7u8; 3 << 20]).unwrap();
            let said = crate::net_runtime::spawn(send(turn(), path.clone(), Default::default())).await.unwrap().unwrap();
            assert_eq!(said["size"], 3 << 20);
            let it = running().await.unwrap();
            for _ in 0..100 {
                if it.status().ready {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            let s = it.status();
            assert!(s.ready && s.fault.is_none() && s.url.is_none() && s.hashed == 3 << 20);

            std::fs::write(&path, vec![8u8; 2 << 20]).unwrap();
            assert_eq!(it.status().fault, Some(Fault::FileChanged));
            std::fs::remove_file(&path).unwrap();
            assert_eq!(it.status().fault, Some(Fault::FileGone));
            let before = it.turn - 1;
            drop(it);
            crate::net_runtime::spawn(stop_running(before)).await.unwrap();
            assert!(running().await.is_ok());
            crate::net_runtime::spawn(stop_running(turn())).await.unwrap();
            assert!(running().await.is_err());

            // Stopped while it was starting: it does not come back.
            std::fs::write(&path, vec![7u8; 1 << 20]).unwrap();
            let mine = turn();
            turn();
            let late = crate::net_runtime::spawn(send(mine, path, Default::default())).await.unwrap();
            assert!(late.is_err() && running().await.is_err());
            let _ = std::fs::remove_dir_all(&dir);
        });
    }
}
