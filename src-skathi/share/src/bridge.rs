//! One member's connection as the engine sees it: a port on 127.0.0.1.
//!
//! The engine knows peers by address and speaks TCP to them, so each member gets a local port that
//! stands for them. What the engine sends to that port leaves over the member's QUIC connection and
//! enters their engine the same way. The port outlives the connection: when a link is lost and found
//! again, the engine's own redialling picks it up.

use std::net::{Ipv4Addr, SocketAddr};

use anyhow::{bail, Result};
use quinn::{Connection, RecvStream, SendStream};
use tokio::{
    io::AsyncWriteExt,
    net::{TcpListener, TcpStream},
    sync::watch,
};

use crate::metainfo;

/// The first byte of a stream says what it is for.
const PEER: u8 = b'p';
const METAINFO: u8 = b'm';

pub struct Bridge {
    pub addr: SocketAddr,
    link: watch::Sender<Option<Connection>>,
}

impl Bridge {
    pub async fn open() -> Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let addr = listener.local_addr()?;
        let (link, current) = watch::channel::<Option<Connection>>(None);
        tokio::spawn(async move {
            let mut gone = current.clone();
            loop {
                tokio::select! {
                    Ok((tcp, _)) = listener.accept() => {
                        let Some(conn) = current.borrow().clone() else { continue };
                        tokio::spawn(async move {
                            let (mut tx, rx) = conn.open_bi().await?;
                            tx.write_u8(PEER).await?;
                            join(tcp, tx, rx).await
                        });
                    }
                    r = gone.changed() => if r.is_err() { return },
                }
            }
        });
        Ok(Self { addr, link })
    }

    /// Carry this member's traffic until their connection ends. `metainfo` is what they get when
    /// they ask which film it is.
    pub async fn serve(&self, conn: Connection, engine: u16, metainfo: watch::Receiver<Option<Vec<u8>>>) -> quinn::ConnectionError {
        self.link.send_replace(Some(conn.clone()));
        let why = loop {
            let (tx, rx) = match conn.accept_bi().await {
                Ok(s) => s,
                Err(e) => break e,
            };
            let metainfo = metainfo.clone();
            tokio::spawn(async move {
                if let Err(e) = answer(tx, rx, engine, metainfo).await {
                    tracing::debug!("a member's stream ended: {e:#}");
                }
            });
        };
        self.link.send_replace(None);
        why
    }
}

async fn answer(mut tx: SendStream, mut rx: RecvStream, engine: u16, mut metainfo: watch::Receiver<Option<Vec<u8>>>) -> Result<()> {
    let mut kind = [0];
    rx.read_exact(&mut kind).await?;
    match kind[0] {
        PEER => join(TcpStream::connect((Ipv4Addr::LOCALHOST, engine)).await?, tx, rx).await,
        METAINFO => {
            let bytes = metainfo.wait_for(Option::is_some).await?.clone().expect("waited for");
            tx.write_all(&bytes).await?;
            tx.finish()?;
            Ok(())
        }
        other => bail!("a stream for {other}"),
    }
}

async fn join(mut tcp: TcpStream, tx: SendStream, rx: RecvStream) -> Result<()> {
    tcp.set_nodelay(true)?;
    let mut quic = tokio::io::join(rx, tx);
    tokio::io::copy_bidirectional_with_sizes(&mut tcp, &mut quic, 64 << 10, 64 << 10).await?;
    Ok(())
}

pub async fn ask_metainfo(conn: &Connection) -> Result<Vec<u8>> {
    let (mut tx, mut rx) = conn.open_bi().await?;
    tx.write_all(&[METAINFO]).await?;
    tx.finish()?;
    Ok(rx.read_to_end(metainfo::MAX_BYTES).await?)
}
