//! How well a television is being fed, read off the LAN server's own traffic: bytes handed to the
//! socket, the time our side had nothing to hand over, and what TCP says of the connection. Plus the
//! machine's own stretch of the way: Wi-Fi or cable, and the router's answer. What the figures mean is
//! the page's (`lib/cast/link.ts`).

use std::collections::HashMap;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use bytes::Bytes;
use http_body_util::BodyExt;
use hyper::body::{Frame, SizeHint};
use hyper::{header, Response, StatusCode};
use serde::Serialize;

use super::server::Body;
use super::CastService;

/// How often a connection's TCP state is read, while the connection lives.
pub(super) const TICK: Duration = Duration::from_millis(250);

/// A body that has waited this long for its next bytes is waiting for our side. A read of a local file
/// is pending for a moment at every chunk.
const SOURCE_WAIT: Duration = Duration::from_millis(150);

/// What is going on with one registration. A new registration has a new one, so a body that outlives
/// its file adds nothing to the next.
pub(super) struct Meter {
    id: u64,
    born: Instant,
    sent: AtomicU64,
    /// The whole file's length, once an answer has named it; 0 before, and for a growing stream.
    size: AtomicU64,
    flow: Mutex<Flow>,
}

#[derive(Default)]
struct Flow {
    next: u64,
    /// The bodies being sent now.
    bodies: HashMap<u64, Sending>,
    /// Time some body waited for our side, over the bodies already past that wait.
    waited: Duration,
    rtt_ms: Option<f64>,
    /// Over every connection, closed ones too.
    resent: u64,
    logged: Option<Instant>,
}

#[derive(Default)]
struct Sending {
    /// Since when it waits for our side.
    waiting: Option<Instant>,
    /// The television's receive window has no room, as of the last tick.
    full: bool,
}

impl Default for Meter {
    fn default() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Self {
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            born: Instant::now(),
            sent: AtomicU64::new(0),
            size: AtomicU64::new(0),
            flow: Mutex::new(Flow::default()),
        }
    }
}

/// What the connection is held by now.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Now {
    /// Nothing is being asked for.
    Idle,
    /// The television's buffer has no room: it takes no more for now.
    Full,
    /// There are bytes to send and room for them: the network's pace.
    Net,
    /// Our side has nothing to send yet (the swarm, the disk, the encoder).
    Source,
}

/// One reading, for the page. Counters grow for as long as `id` stays the same.
#[derive(Clone, Debug, Serialize)]
pub struct Reading {
    pub id: u64,
    /// Milliseconds on the meter's own clock.
    pub at: f64,
    pub sent: u64,
    pub size: u64,
    pub source_ms: f64,
    pub now: Now,
    pub rtt: Option<f64>,
    pub resent: u64,
}

impl Meter {
    fn flow(&self) -> std::sync::MutexGuard<'_, Flow> {
        self.flow.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub(super) fn set_size(&self, size: u64) {
        self.size.store(size, Ordering::Relaxed);
    }

    pub(super) fn has_size(&self) -> bool {
        self.size.load(Ordering::Relaxed) > 0
    }

    pub(super) fn read(&self) -> Reading {
        let mut flow = self.flow();
        let now = Instant::now();
        let longest = flow.bodies.values().filter_map(|b| b.waiting).map(|t| now - t).max().unwrap_or_default();
        let held = if flow.bodies.is_empty() {
            Now::Idle
        } else if flow.bodies.values().any(|b| !b.full && b.waiting.is_none_or(|t| now - t < SOURCE_WAIT)) {
            Now::Net
        } else if longest >= SOURCE_WAIT {
            Now::Source
        } else {
            Now::Full
        };
        let reading = Reading {
            id: self.id,
            at: (now - self.born).as_secs_f64() * 1000.0,
            sent: self.sent.load(Ordering::Relaxed),
            size: self.size.load(Ordering::Relaxed),
            source_ms: (flow.waited + longest).as_secs_f64() * 1000.0,
            now: held,
            rtt: flow.rtt_ms,
            resent: flow.resent,
        };
        if crate::logs::verbose() && flow.logged.is_none_or(|t| now - t > Duration::from_secs(5)) {
            flow.logged = Some(now);
            eprintln!(
                "[cast] link {:?} sent={} of {} waited={:.0}ms rtt={:?} resent={}",
                reading.now, reading.sent, reading.size, reading.source_ms, reading.rtt, reading.resent
            );
        }
        reading
    }
}

/// What the LAN server's current registration says of its traffic, or null with no server.
pub fn reading(service: &Arc<CastService>) -> Option<Reading> {
    let meter = {
        let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        let reg = inner.server.as_ref()?.shared.reg.lock().unwrap_or_else(|p| p.into_inner());
        reg.as_ref()?.meter.clone()
    };
    Some(meter.read())
}

/// One connection: whose body it carries, and what it had sent again by the last tick.
#[derive(Default)]
pub(super) struct Conn {
    carries: Mutex<Option<(Weak<Meter>, u64)>>,
    resent: AtomicU64,
}

impl Conn {
    pub(super) fn tick(&self, tcp: Option<Tcp>) {
        let Some(tcp) = tcp else { return };
        let resent = tcp.resent.saturating_sub(self.resent.swap(tcp.resent, Ordering::Relaxed));
        let carried = self.carries.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let Some((meter, body)) = carried.and_then(|(m, b)| Some((m.upgrade()?, b))) else { return };
        let mut flow = meter.flow();
        flow.resent += resent;
        let Some(sending) = flow.bodies.get_mut(&body) else { return };
        // Four segments, and no more than 16 KB: one segment of Windows' loopback is 64 KB, as much as
        // an open window.
        sending.full = tcp.window < (4 * tcp.mss).clamp(2048, 16 * 1024);
        flow.rtt_ms = Some(tcp.rtt_ms);
    }
}

/// `res` counted by `meter` while it is sent over `conn`.
pub(super) fn metered(res: Response<Body>, meter: &Arc<Meter>, conn: &Conn) -> Response<Body> {
    if !res.status().is_success() || hyper::body::Body::is_end_stream(res.body()) {
        return res;
    }
    // Of a rendition's directory the size is known already, and an answer is one segment.
    if let Some(total) = total_of(&res).filter(|_| !meter.has_size()) {
        meter.set_size(total);
    }
    let id = {
        let mut flow = meter.flow();
        flow.next += 1;
        let id = flow.next;
        flow.bodies.insert(id, Sending::default());
        id
    };
    *conn.carries.lock().unwrap_or_else(|p| p.into_inner()) = Some((Arc::downgrade(meter), id));
    res.map(|inner| BodyExt::boxed(Metered { inner, meter: meter.clone(), id }))
}

/// The length of the file an answer is a part of: `bytes a-b/total`, or a whole answer's own.
fn total_of(res: &Response<Body>) -> Option<u64> {
    let text = |name| res.headers().get(name).and_then(|v: &header::HeaderValue| v.to_str().ok());
    match text(header::CONTENT_RANGE) {
        Some(range) => range.rsplit('/').next()?.parse().ok(),
        None if res.status() == StatusCode::OK => text(header::CONTENT_LENGTH)?.parse().ok(),
        None => None,
    }
}

struct Metered {
    inner: Body,
    meter: Arc<Meter>,
    id: u64,
}

impl hyper::body::Body for Metered {
    type Data = Bytes;
    type Error = std::io::Error;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, std::io::Error>>> {
        let polled = Pin::new(&mut self.inner).poll_frame(cx);
        let mut flow = self.meter.flow();
        let Some(sending) = flow.bodies.get_mut(&self.id) else { return polled };
        match &polled {
            Poll::Pending => {
                sending.waiting.get_or_insert_with(Instant::now);
            }
            Poll::Ready(frame) => {
                let waited = sending.waiting.take().map(|t| t.elapsed()).filter(|w| *w >= SOURCE_WAIT);
                flow.waited += waited.unwrap_or_default();
                if let Some(Ok(frame)) = frame {
                    self.meter.sent.fetch_add(frame.data_ref().map_or(0, |d| d.len() as u64), Ordering::Relaxed);
                }
            }
        }
        drop(flow);
        polled
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

impl Drop for Metered {
    fn drop(&mut self) {
        let mut flow = self.meter.flow();
        let waited = flow.bodies.remove(&self.id).and_then(|b| b.waiting).map(|t| t.elapsed()).filter(|w| *w >= SOURCE_WAIT);
        flow.waited += waited.unwrap_or_default();
    }
}

/// What the system says of one connection.
#[derive(Clone, Copy, Debug)]
pub(super) struct Tcp {
    /// Bytes the television still has room for, as it last said.
    window: u32,
    mss: u32,
    rtt_ms: f64,
    resent: u64,
}

#[cfg(unix)]
pub(super) type Socket = std::os::fd::RawFd;
#[cfg(windows)]
pub(super) type Socket = std::os::windows::io::RawSocket;

pub(super) fn socket(stream: &tokio::net::TcpStream) -> Socket {
    #[cfg(unix)]
    return std::os::fd::AsRawFd::as_raw_fd(stream);
    #[cfg(windows)]
    return std::os::windows::io::AsRawSocket::as_raw_socket(stream);
}

/// The caller holds the stream `socket` came from: a closed one's number may be another's.
#[cfg(target_os = "macos")]
pub(super) fn tcp(socket: Socket) -> Option<Tcp> {
    // SAFETY: plain integers, for which zero is a value.
    let mut info: libc::tcp_connection_info = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of_val(&info) as libc::socklen_t;
    // SAFETY: a local of the option's own type and its size; the call writes no more than `len`.
    let rc = unsafe {
        libc::getsockopt(socket, libc::IPPROTO_TCP, libc::TCP_CONNECTION_INFO, (&raw mut info).cast(), &mut len)
    };
    (rc == 0).then(|| Tcp {
        window: info.tcpi_snd_wnd,
        mss: info.tcpi_maxseg,
        rtt_ms: f64::from(info.tcpi_srtt),
        resent: info.tcpi_txretransmitbytes,
    })
}

/// The caller holds the stream `socket` came from.
#[cfg(windows)]
pub(super) fn tcp(socket: Socket) -> Option<Tcp> {
    use windows_sys::Win32::Networking::WinSock::{WSAIoctl, SIO_TCP_INFO, TCP_INFO_v0};
    let version: u32 = 0;
    // SAFETY: plain integers and a bool, for which zero is a value.
    let mut info: TCP_INFO_v0 = unsafe { std::mem::zeroed() };
    let mut got = 0u32;
    // SAFETY: the version the call reads and a local of that version's type, each with its size; no
    // overlapped structure, so nothing is written after it returns.
    let rc = unsafe {
        WSAIoctl(
            socket as _,
            SIO_TCP_INFO,
            (&raw const version).cast(),
            std::mem::size_of::<u32>() as u32,
            (&raw mut info).cast(),
            std::mem::size_of::<TCP_INFO_v0>() as u32,
            &mut got,
            std::ptr::null_mut(),
            None,
        )
    };
    (rc == 0).then(|| Tcp {
        window: info.SndWnd,
        mss: info.Mss,
        rtt_ms: f64::from(info.RttUs) / 1000.0,
        resent: u64::from(info.BytesRetrans),
    })
}

#[cfg(not(any(target_os = "macos", windows)))]
pub(super) fn tcp(_socket: Socket) -> Option<Tcp> {
    None
}

// ---- This machine's own stretch --------------------------------------------

/// From this machine to its router, on the interface the television is served through.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Near {
    /// Null when the interface is not known.
    pub wifi: Option<bool>,
    /// The rate the link was made at, Mbit/s.
    pub mbps: Option<f64>,
    /// dBm; macOS alone says it without asking for the location.
    pub rssi: Option<i64>,
    /// The router's answer; null when it gave none, which a router may choose.
    pub router_ms: Option<f64>,
}

/// Waits on the router's answers, up to two seconds.
pub async fn near(service: &Arc<CastService>) -> Near {
    let ip = {
        let inner = service.inner.lock().unwrap_or_else(|p| p.into_inner());
        inner.server.as_ref().map(|s| s.ip)
    };
    // Loopback is a test's receiver, and a test sends nothing to the network.
    let Some(ip) = ip.filter(|ip| !ip.is_loopback()) else { return Near::default() };
    crate::net_runtime::spawn_blocking(move || near_of(ip)).await.unwrap_or_default()
}

fn near_of(ip: IpAddr) -> Near {
    let Some(link) = crate::net_route::link_of(ip) else { return Near::default() };
    let router_ms = link.router.and_then(|router| {
        let mut answers: Vec<f64> = (0..3).filter_map(|n| ping(router, n)).collect();
        answers.sort_by(f64::total_cmp);
        answers.get(answers.len() / 2).copied()
    });
    Near { wifi: Some(link.wifi), mbps: link.mbps, rssi: link.rssi, router_ms }
}

const PING_WAIT: Duration = Duration::from_millis(600);

/// One echo, without privileges: macOS has a datagram ICMP socket.
#[cfg(unix)]
fn ping(to: std::net::Ipv4Addr, seq: u8) -> Option<f64> {
    use socket2::{Domain, Protocol, Socket, Type};
    use std::io::Read;
    let mut socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::ICMPV4)).ok()?;
    // Type 8, code 0, checksum, id, sequence, and a payload of our own to know the answer by.
    let mut packet = [8, 0, 0, 0, 0, 0, 0, seq, b'f', b'p', b'l', seq];
    let sum = packet.chunks(2).map(|c| u32::from(u16::from_be_bytes([c[0], c[1]]))).sum::<u32>();
    let sum = !(((sum >> 16) + (sum & 0xffff)) as u16);
    packet[2..4].copy_from_slice(&sum.to_be_bytes());
    socket.connect(&std::net::SocketAddr::from((to, 0)).into()).ok()?;
    let sent = Instant::now();
    socket.send(&packet).ok()?;
    while let Some(left) = PING_WAIT.checked_sub(sent.elapsed()).filter(|d| !d.is_zero()) {
        socket.set_read_timeout(Some(left)).ok()?;
        let mut buf = [0u8; 256];
        let n = socket.read(&mut buf).ok()?;
        // macOS hands over the IP header too.
        let skip = if buf[0] >> 4 == 4 { usize::from(buf[0] & 15) * 4 } else { 0 };
        let answer = buf[..n].get(skip..)?;
        if answer.first() == Some(&0) && answer.get(8..12) == Some(&packet[8..12]) {
            return Some(sent.elapsed().as_secs_f64() * 1000.0);
        }
    }
    None
}

#[cfg(windows)]
fn ping(to: std::net::Ipv4Addr, seq: u8) -> Option<f64> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::NetworkManagement::IpHelper::{IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY};
    let payload = [b'f', b'p', b'l', seq];
    // A reply, its data, and the eight bytes an ICMP error may take; u64 for the struct's alignment.
    let mut reply = [0u64; (std::mem::size_of::<ICMP_ECHO_REPLY>() + 64) / 8];
    // SAFETY: no arguments; the handle is closed below on every path.
    let handle = unsafe { IcmpCreateFile() };
    if handle == INVALID_HANDLE_VALUE {
        return None;
    }
    let sent = Instant::now();
    // SAFETY: an open handle, a payload and a reply buffer alive for the call, each with its size.
    let answers = unsafe {
        IcmpSendEcho(
            handle,
            u32::from_ne_bytes(to.octets()),
            payload.as_ptr().cast(),
            payload.len() as u16,
            std::ptr::null(),
            reply.as_mut_ptr().cast(),
            std::mem::size_of_val(&reply) as u32,
            PING_WAIT.as_millis() as u32,
        )
    };
    let took = sent.elapsed().as_secs_f64() * 1000.0;
    // SAFETY: the handle opened above, not used after this.
    unsafe { IcmpCloseHandle(handle) };
    // SAFETY: with an answer counted, the buffer begins with an ICMP_ECHO_REPLY.
    (answers > 0 && unsafe { (*reply.as_ptr().cast::<ICMP_ECHO_REPLY>()).Status } == 0).then_some(took)
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt as _;
    use http_body_util::StreamBody;

    fn body(chunks: usize, gap: Duration) -> Response<Body> {
        let stream = futures_util::stream::iter(0..chunks).then(move |_| async move {
            if !gap.is_zero() {
                tokio::time::sleep(gap).await;
            }
            Ok(Frame::data(Bytes::from(vec![0u8; 1000])))
        });
        Response::builder()
            .status(206)
            .header("Content-Range", "bytes 5-9/4321")
            .body(Body::new(StreamBody::new(stream)))
            .unwrap()
    }

    /// Bytes, the file's length and the time our side kept the connection waiting.
    #[tokio::test]
    async fn a_body_is_counted_and_its_waits_are_ours() {
        let meter = Arc::new(Meter::default());
        let conn = Conn::default();
        let quick = metered(body(3, Duration::ZERO), &meter, &conn);
        assert_eq!(meter.read().now, Now::Net);
        quick.into_body().collect().await.unwrap();
        let r = meter.read();
        assert_eq!((r.sent, r.size, r.now), (3000, 4321, Now::Idle));
        assert_eq!(r.source_ms, 0.0);

        let slow = metered(body(1, Duration::from_millis(400)), &meter, &conn);
        let reading = tokio::spawn(slow.into_body().collect());
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert_eq!(meter.read().now, Now::Source);
        reading.await.unwrap().unwrap();
        assert!(meter.read().source_ms >= 350.0);
        assert_eq!(meter.read().sent, 4000);
    }

    /// A reader that stops reading closes its window: the connection is full, not slow.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_receiver_that_stops_reading_is_full() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = tokio::net::TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
        let (stream, _) = listener.accept().await.unwrap();
        let meter = Arc::new(Meter::default());
        let conn = Conn::default();
        let _body = metered(body(1, Duration::ZERO), &meter, &conn);
        conn.tick(tcp(socket(&stream)));
        assert_eq!(meter.read().now, Now::Net, "{:?}", tcp(socket(&stream)));
        let chunk = vec![0u8; 65536];
        while tokio::time::timeout(Duration::from_millis(500), stream.writable()).await.is_ok() {
            let _ = stream.try_write(&chunk);
        }
        // Windows loopback need not report a shut window to SIO_TCP_INFO; the Mac does.
        conn.tick(tcp(socket(&stream)));
        let r = meter.read();
        assert!(r.rtt.is_some(), "{r:?}");
        if cfg!(target_os = "macos") {
            assert_eq!(r.now, Now::Full, "{:?}", tcp(socket(&stream)));
        }
        drop(client);
    }

    #[test]
    fn an_echo_comes_back_from_loopback() {
        // A machine may refuse the socket or drop the echo; an answer, when there is one, is quick.
        if let Some(ms) = ping(std::net::Ipv4Addr::LOCALHOST, 1) {
            assert!(ms < 600.0);
        } else {
            eprintln!("SKIPPED: no echo on loopback");
        }
    }
}
