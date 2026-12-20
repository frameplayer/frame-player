//! The members' offers, passed through the relay as it is today.
//!
//! A prototype's road, not the feature's: an offer travels as the room's content, which the relay
//! repeats to everybody without reading it, so no relay has to be changed or deployed to try this.
//! The real thing wants a message of its own in `shared/sync-protocol.txt`, because a room that is
//! watching something has its content taken.

use std::{sync::Arc, time::Duration};

use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;

use crate::{keys::Keys, net::Offer, share::SenderMark};

pub const RELAY: &str = "wss://relay.frameplayer.app";

pub struct Room {
    pub code: String,
    pub keys: Arc<Keys>,
    /// Whose film it is, in somebody else's invitation.
    pub sender: Option<SenderMark>,
    /// What this member says about itself; said again whenever it changes or somebody new speaks.
    pub say: watch::Sender<Option<Offer>>,
    pub heard: mpsc::Receiver<Offer>,
}

impl Room {
    /// The room, its secret, and whose film it is.
    pub fn invitation(&self, sender: &[u8; 32]) -> String {
        let mark = URL_SAFE_NO_PAD.encode(&sender[..16]);
        format!("{}.{}.{mark}", self.code, self.keys.to_text())
    }

    /// Join the invitation's room, or make one.
    pub async fn join(relay: &str, invitation: Option<&str>) -> Result<Self> {
        let (code, keys, sender) = match invitation {
            Some(i) => {
                let parts: Vec<&str> = i.trim().split('.').collect();
                let [code, secret, mark] = parts[..] else { bail!("an invitation is CODE.SECRET.SENDER") };
                let mark = URL_SAFE_NO_PAD.decode(mark).ok().and_then(|m| SenderMark::try_from(m).ok());
                (code.to_owned(), Keys::from_text(secret)?, Some(mark.context("the invitation is cut short")?))
            }
            None => (String::new(), Keys::new(), None),
        };
        let keys = Arc::new(keys);
        let url = format!("{}/ws?room={}", relay.trim_end_matches('/'), if code.is_empty() { "new" } else { &code });
        let (socket, _) = tokio::time::timeout(Duration::from_secs(10), tokio_tungstenite::connect_async(&url))
            .await
            .context("the relay did not answer")??;
        let (mut out, mut inn) = socket.split();
        let text = |v: Value| Message::text(v.to_string());
        out.send(text(json!({ "t": "hello", "ver": 1, "room": code, "name": "share-lab", "app": "share-lab/0", "caps": [] }))).await?;
        out.send(text(json!({ "t": "ready", "ready": true }))).await?;

        let first = loop {
            let m = tokio::time::timeout(Duration::from_secs(10), inn.next()).await.context("the relay did not answer")?.context("the relay closed")??;
            let Ok(m) = serde_json::from_str::<Value>(m.to_text().unwrap_or("")) else { continue };
            match m["t"].as_str() {
                Some("welcome") => break m,
                Some("error") => bail!("the relay refused: {}", m["code"].as_str().unwrap_or("?")),
                _ => {}
            }
        };
        let code = first["room"].as_str().context("a room without a code")?.to_owned();

        let (say, mut saying) = watch::channel::<Option<Offer>>(None);
        let (tx, heard) = mpsc::channel(32);
        let k = keys.clone();
        tokio::spawn(async move {
            let mut known: Vec<Offer> = Vec::new();
            let mut pending = Some(first["timeline"]["content"].clone());
            let mut alive = tokio::time::interval(Duration::from_secs(25));
            loop {
                let mut speak = false;
                if let Some(offer) = pending.take().and_then(|c| opened(&k, &c)) {
                    // Somebody heard for the first time has not heard this member: the room holds
                    // one content, the last one said.
                    speak = !known.iter().any(|o| o.id == offer.id);
                    if !known.contains(&offer) {
                        known.retain(|o| o.id != offer.id);
                        known.push(offer.clone());
                        if tx.send(offer).await.is_err() {
                            return;
                        }
                    }
                }
                if !speak {
                    tokio::select! {
                        m = inn.next() => {
                            let Some(Ok(m)) = m else { return };
                            if let Ok(m) = serde_json::from_str::<Value>(m.to_text().unwrap_or("")) {
                                if m["t"] == "timeline" {
                                    pending = Some(m["content"].clone());
                                }
                            }
                        }
                        r = saying.changed() => { if r.is_err() { return } speak = true; }
                        _ = alive.tick() => {
                            if out.send(text(json!({ "t": "ping", "c": 0 }))).await.is_err() { return }
                        }
                    }
                }
                // Read only to be said: reading marks it as seen, and an unsaid offer must not be.
                let offer = if speak { saying.borrow_and_update().clone() } else { None };
                if let Some(offer) = offer {
                    let sealed = k.seal(&serde_json::to_vec(&offer).expect("an offer is plain data"));
                    let content = json!({ "kind": "share-lab", "box": sealed });
                    let timeline = json!({ "content": content, "tracks": null, "paused": true, "position": 0, "speed": 1 });
                    if out.send(text(json!({ "t": "timeline", "timeline": timeline }))).await.is_err() {
                        return;
                    }
                }
            }
        });
        Ok(Self { code, keys, sender, say, heard })
    }
}

fn opened(keys: &Keys, content: &Value) -> Option<Offer> {
    let plain = keys.open(content["box"].as_str()?).ok()?;
    serde_json::from_slice(&plain).ok()
}
