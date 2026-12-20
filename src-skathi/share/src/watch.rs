//! Watching what is still arriving: a viewer with a stopwatch, and the film over HTTP for a real one.

use std::{
    net::Ipv4Addr,
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use serde::Serialize;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
};

use crate::{engine::Film, keys::random};

/// Seconds of film read at once, read ahead at most, and needed before the picture (re)starts.
const STEP: f64 = 0.25;
const AHEAD: f64 = 10.0;
const READY: f64 = 2.0;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Viewing {
    /// From the press to the picture.
    pub start_ms: u64,
    pub played_s: f64,
    pub stalls: u32,
    pub stalled_s: f64,
}

/// What the picture does with the data as it comes.
#[derive(Default)]
struct Playhead {
    until: f64,
    read: f64,
    started: bool,
    running: bool,
    seen: Viewing,
}

impl Playhead {
    fn pass(&mut self, secs: f64) {
        if !self.running {
            if self.started {
                self.seen.stalled_s += secs;
            }
            return;
        }
        let shown = secs.min(self.read.min(self.until) - self.seen.played_s);
        self.seen.played_s += shown;
        if shown < secs && self.seen.played_s < self.until {
            self.running = false;
            self.seen.stalls += 1;
            self.seen.stalled_s += secs - shown;
        }
    }
    fn got(&mut self, secs: f64, since: Duration, last: bool) {
        self.read += secs;
        if !self.running && (last || self.read - self.seen.played_s >= READY) {
            self.running = true;
            if !self.started {
                self.started = true;
                self.seen.start_ms = since.as_millis() as u64;
            }
        }
    }
}

/// Watch `secs` seconds from this share of the film (0 to 1) on, at `rate` bytes a second.
pub async fn view(film: &Film, from: f64, secs: f64, rate: f64) -> Result<Viewing> {
    let start = Instant::now();
    let mut stream = film.clone().stream(0).await?;
    let len = stream.len();
    let mut left = len - (len as f64 * from) as u64;
    stream.seek(std::io::SeekFrom::Start(len - left)).await?;
    let mut buf = vec![0; ((rate * STEP) as usize).max(1)];
    let (mut head, mut last) = (Playhead { until: secs, ..Default::default() }, Instant::now());
    while head.read < secs && left > 0 {
        while head.running && head.read - head.seen.played_s > AHEAD {
            tokio::time::sleep(Duration::from_millis(50)).await;
            head.pass(last.elapsed().as_secs_f64());
            last = Instant::now();
        }
        let n = (buf.len() as u64).min(left) as usize;
        stream.read_exact(&mut buf[..n]).await?;
        left -= n as u64;
        head.pass(last.elapsed().as_secs_f64());
        last = Instant::now();
        head.got(n as f64 / rate, start.elapsed(), left == 0 || head.read + n as f64 / rate >= secs);
    }
    // All of it is here and running: the rest plays by itself.
    head.seen.played_s = head.read.min(secs);
    Ok(head.seen)
}

/// The film at an address any player opens, on this machine only. Requests for a range are what
/// steers the engine: it fetches where the reader is. The address has a secret in it, since any page
/// open in a browser on this machine can ask a port; it is served while the task lives.
pub async fn serve(film: Film, name: &str) -> Result<(String, tokio::task::JoinHandle<()>)> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let secret: String = random::<16>().iter().map(|b| format!("{b:02x}")).collect();
    let way: Arc<str> = format!("/s/{secret}/").into();
    let name: String = name.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._".contains(&b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect();
    let url = format!("http://{}{way}{name}", listener.local_addr()?);
    let door = tokio::spawn(async move {
        // Aborted with this task: a reader waiting for a piece that will not come would hold the film for good.
        let mut readers = tokio::task::JoinSet::new();
        loop {
            // Out of descriptors, say: the readers there are go on, and the next may be let in.
            let Ok((tcp, _)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            };
            while readers.try_join_next().is_some() {}
            let (film, way) = (film.clone(), way.clone());
            readers.spawn(async move {
                if let Err(e) = request(tcp, film, &way).await {
                    tracing::debug!("a reader left: {e:#}");
                }
            });
        }
    });
    Ok((url, door))
}

async fn request(tcp: TcpStream, film: Film, way: &str) -> Result<()> {
    let mut tcp = BufReader::new(tcp);
    let (mut line, mut first, mut range) = (String::new(), String::new(), None);
    loop {
        line.clear();
        if tcp.read_line(&mut line).await? == 0 || line.trim().is_empty() {
            break;
        }
        if first.is_empty() {
            first = line.clone();
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("range") {
                range = parse_range(value);
            }
        }
    }
    let (method, path) = first.split_once(' ').unwrap_or_default();
    if !path.starts_with(way) {
        tcp.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await?;
        return Ok(());
    }
    let head = method == "HEAD";
    let mut stream = film.stream(0).await?;
    let len = stream.len();
    let (from, to) = match range {
        Some((from, to)) => (from, to.unwrap_or(u64::MAX).min(len - 1)),
        None => (0, len - 1),
    };
    if from > to {
        tcp.write_all(b"HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await?;
        return Ok(());
    }
    let status = if range.is_some() { format!("206 Partial Content\r\nContent-Range: bytes {from}-{to}/{len}") } else { "200 OK".into() };
    let size = to - from + 1;
    tcp.write_all(format!("HTTP/1.1 {status}\r\nAccept-Ranges: bytes\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n").as_bytes()).await?;
    if !head {
        stream.seek(std::io::SeekFrom::Start(from)).await?;
        tokio::io::copy(&mut stream.take(size), &mut tcp).await.context("sending")?;
    }
    Ok(())
}

/// `bytes=from-` and `bytes=from-to`, which is what players ask.
fn parse_range(v: &str) -> Option<(u64, Option<u64>)> {
    let (from, to) = v.trim().strip_prefix("bytes=")?.split_once('-')?;
    Some((from.parse().ok()?, to.parse().ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_gap_in_the_data_is_one_stall_of_its_length() {
        let mut h = Playhead { until: 3.0, ..Default::default() };
        for i in 0..8 {
            assert!(!h.running);
            h.pass(0.1);
            h.got(0.25, Duration::from_millis(100 * (i + 1)), false);
        }
        assert!(h.running);
        h.pass(3.0);
        assert_eq!(h.seen, Viewing { start_ms: 800, played_s: 2.0, stalls: 1, stalled_s: 1.0 });
        h.got(0.25, Duration::ZERO, false);
        h.pass(1.0);
        assert_eq!((h.seen.stalls, h.seen.stalled_s), (1, 2.0));
        h.got(0.5, Duration::ZERO, true);
        // Ten seconds go by, and the three asked for end in the first.
        h.pass(0.75);
        h.got(1.0, Duration::ZERO, true);
        h.pass(10.0);
        assert_eq!((h.seen.played_s, h.seen.stalls, h.seen.stalled_s), (3.0, 1, 2.0));
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range(" bytes=5-\r\n"), Some((5, None)));
        assert_eq!(parse_range("bytes=5-9"), Some((5, Some(9))));
        assert_eq!(parse_range("bytes=-9"), None);
    }
}
