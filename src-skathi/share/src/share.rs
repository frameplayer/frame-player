//! One share as a whole: the film, and a task per member that keeps a way to them open.

use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::Result;
use serde::Serialize;
use tokio::sync::watch;

use crate::{
    bridge::{ask_metainfo, Bridge},
    engine::{add_peer, Engine, Film},
    metainfo::{Made, Shared},
    net::{Id, Net, NoPath, Offer, Route},
};

const SEARCH: Duration = Duration::from_secs(15);

/// Where a member stands, in the words a room's row would be built from. No address in it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum State {
    Connecting,
    Linked { sender: bool, route: Route, took_ms: u64, rtt_ms: u64 },
    NoPath { why: NoPath, tries: u32 },
    Lost,
}

/// The connection ends with whoever keeps it, also when that is stopped half way: its streams hold
/// handles of their own.
struct Ended(quinn::Connection);

impl Drop for Ended {
    fn drop(&mut self) {
        self.0.close(0u32.into(), b"left");
    }
}

struct Member {
    offer: watch::Sender<Offer>,
    state: watch::Receiver<State>,
    task: tokio::task::JoinHandle<()>,
}

/// Enough of the sender's certificate to know them by: it travels in the invitation.
pub type SenderMark = [u8; 16];

#[derive(Clone, Copy, PartialEq)]
pub enum Role {
    Sender,
    /// Whose film this member takes. Anybody with the invitation may join and pass pieces on, and
    /// only the one who wrote it says which film it is.
    Guest(SenderMark),
}

pub struct Share {
    net: Arc<Net>,
    pub engine: Engine,
    role: Role,
    metainfo: watch::Sender<Option<Vec<u8>>>,
    film: watch::Sender<Option<Film>>,
    members: Mutex<HashMap<Id, Member>>,
}

impl Share {
    pub async fn new(net: Arc<Net>, state: &Path, role: Role) -> Result<Arc<Self>> {
        Ok(Arc::new(Self {
            net,
            engine: Engine::start(state).await?,
            role,
            metainfo: watch::channel(None).0,
            film: watch::channel(None).0,
            members: Mutex::default(),
        }))
    }

    pub async fn offer_file(&self, path: &Path, made: Made) -> Result<Film> {
        let metainfo = made.metainfo.clone();
        let film = self.engine.offer(path, made).await?;
        self.film.send_replace(Some(film.clone()));
        self.metainfo.send_replace(Some(metainfo));
        Ok(film)
    }

    /// Wait for the sender to say which film it is, and start receiving it.
    /// `size`: what this viewer agreed to. Another film than that is not taken.
    pub async fn receive(&self, folder: &Path, size: Option<u64>) -> Result<(Film, Shared)> {
        let bytes = self.metainfo.subscribe().wait_for(Option::is_some).await?.clone().expect("waited for");
        let (film, shared) = self.engine.receive(bytes, folder, size).await?;
        self.film.send_replace(Some(film.clone()));
        Ok((film, shared))
    }

    /// Somebody's offer, new or changed.
    pub fn member(self: &Arc<Self>, mut offer: Offer) {
        if offer.id == self.net.id || !offer.own_id() {
            return;
        }
        offer.sender = matches!(self.role, Role::Guest(mark) if offer.cert.starts_with(&mark));
        let mut members = self.members.lock().unwrap();
        if let Some(m) = members.get(&offer.id) {
            m.offer.send_replace(offer);
            return;
        }
        let id = offer.id;
        let (offer_tx, offer_rx) = watch::channel(offer);
        let (state_tx, state) = watch::channel(State::Connecting);
        let me = self.clone();
        let task = tokio::spawn(async move {
            me.keep(offer_rx, state_tx).await;
        });
        members.insert(id, Member { offer: offer_tx, state, task });
    }

    /// A member who is in the share no more: their connection is closed and no other is made.
    pub fn forget(&self, id: &Id) {
        if let Some(m) = self.members.lock().unwrap().remove(id) {
            m.task.abort();
        }
    }

    pub fn states(&self) -> HashMap<Id, State> {
        self.members.lock().unwrap().iter().map(|(id, m)| (*id, m.state.borrow().clone())).collect()
    }

    /// Until the share stops: whatever goes wrong, the member's next offer may put it right, and
    /// nothing else would start this again.
    async fn keep(&self, offer: watch::Receiver<Offer>, state: watch::Sender<State>) {
        let mut tries = 0;
        loop {
            let them = offer.borrow().clone();
            let linked = async {
                let link = self.net.link(&them, SEARCH).await?;
                let bridge = Bridge::open(link.conn.clone()).await?;
                anyhow::Ok((link, bridge))
            };
            let (link, bridge) = match linked.await {
                Ok(l) => l,
                Err(e) => {
                    tries += 1;
                    match e.downcast::<NoPath>() {
                        Ok(why) => {
                            state.send_replace(State::NoPath { why, tries });
                        }
                        Err(e) => tracing::warn!("a member's link: {e:#}"),
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
            };
            let _ended = Ended(link.conn.clone());
            tries = 0;
            state.send_replace(State::Linked {
                sender: them.sender,
                route: link.route,
                took_ms: link.took.as_millis() as u64,
                rtt_ms: link.conn.rtt().as_millis() as u64,
            });
            let ask = async {
                if them.sender && self.metainfo.borrow().is_none() {
                    let bytes = ask_metainfo(&link.conn).await?;
                    self.metainfo.send_replace(Some(bytes));
                }
                anyhow::Ok(())
            };
            // One connection per pair: a guest dials the sender, and of two guests the smaller id.
            let dial = async {
                if self.role != Role::Sender && (them.sender || self.net.id < them.id) {
                    let film = self.film.subscribe().wait_for(Option::is_some).await?.clone().expect("waited for");
                    add_peer(&film, bridge.addr)?;
                }
                anyhow::Ok(())
            };
            let serve = bridge.serve(self.engine.port, self.metainfo.subscribe());
            tokio::pin!(serve);
            let why = tokio::select! {
                why = &mut serve => why,
                r = async { ask.await?; dial.await } => {
                    if let Err(e) = r { tracing::warn!("a member's film: {e:#}"); }
                    serve.await
                }
            };
            tracing::info!("a link ended: {why}");
            state.send_replace(State::Lost);
        }
    }

    pub async fn stop(&self) {
        for (_, m) in self.members.lock().unwrap().drain() {
            m.task.abort();
        }
        self.net.close();
        self.engine.stop().await;
    }
}

/// Megabits a second since the last call.
pub struct Speed {
    at: Instant,
    bytes: u64,
}

impl Speed {
    pub fn from(bytes: u64) -> Self {
        Self { at: Instant::now(), bytes }
    }
    pub fn mbit(&mut self, bytes: u64) -> f64 {
        let r = bytes.saturating_sub(self.bytes) as f64 * 8e-6 / self.at.elapsed().as_secs_f64().max(1e-3);
        *self = Self::from(bytes);
        r
    }
}
