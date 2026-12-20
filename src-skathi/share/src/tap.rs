//! One UDP socket for everything: QUIC, STUN and the path checks.
//!
//! The router's hole belongs to a port. An address learned through one socket is worth nothing to
//! another, so the checks that open the hole and the connection that uses it have to leave by the
//! same one. QUIC's datagrams carry a set bit (0x40) in their first byte and STUN's never do
//! (RFC 9443), as long as neither side greases that bit, which `net.rs` turns off.

use std::{
    io::{self, IoSliceMut},
    net::{IpAddr, SocketAddr},
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};

use quinn::{
    udp::{RecvMeta, Transmit},
    AsyncUdpSocket, UdpPoller,
};
use tokio::sync::mpsc;

/// The first byte of a path check. STUN has 0x00 and 0x01, QUIC everything from 0x40.
pub const CHECK: u8 = 0x02;

/// Who it came from and what it was.
pub type Packet = (SocketAddr, Vec<u8>);

#[derive(Debug)]
pub struct Tap {
    io: Arc<dyn AsyncUdpSocket>,
    ours: mpsc::Sender<Packet>,
    v6: bool,
}

impl Tap {
    pub fn new(io: Arc<dyn AsyncUdpSocket>) -> io::Result<(Arc<Self>, mpsc::Receiver<Packet>)> {
        let (ours, rx) = mpsc::channel(256);
        let v6 = io.local_addr()?.is_ipv6();
        Ok((Arc::new(Self { io, ours, v6 }), rx))
    }

    /// Best effort, like UDP itself: a full buffer or an unreachable address loses one packet, and
    /// every packet sent here is sent again.
    pub fn send(&self, to: SocketAddr, data: &[u8]) {
        if to.is_ipv6() && !self.v6 {
            return;
        }
        let to = match to.ip() {
            IpAddr::V4(ip) if self.v6 => (ip.to_ipv6_mapped(), to.port()).into(),
            _ => to,
        };
        let _ = self.io.try_send(&Transmit { destination: to, ecn: None, contents: data, segment_size: None, src_ip: None });
    }
}

/// `::ffff:192.0.2.1` as `192.0.2.1`: a dual-stack socket reports the first, offers carry the second.
pub fn plain(a: SocketAddr) -> SocketAddr {
    (a.ip().to_canonical(), a.port()).into()
}

impl AsyncUdpSocket for Tap {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        self.io.clone().create_io_poller()
    }

    fn try_send(&self, transmit: &Transmit) -> io::Result<()> {
        self.io.try_send(transmit)
    }

    fn poll_recv(&self, cx: &mut Context, bufs: &mut [IoSliceMut<'_>], meta: &mut [RecvMeta]) -> Poll<io::Result<usize>> {
        let n = std::task::ready!(self.io.poll_recv(cx, bufs, meta))?;
        for (buf, meta) in bufs.iter_mut().zip(meta.iter_mut()).take(n) {
            meta.len = keep_quic(&mut buf[..meta.len], meta.stride, |packet| {
                // Dropped when nobody keeps up, for the same reason as in `send`.
                let _ = self.ours.try_send((plain(meta.addr), packet.to_vec()));
            });
        }
        Poll::Ready(Ok(n))
    }

    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.io.local_addr()
    }
    fn max_transmit_segments(&self) -> usize {
        self.io.max_transmit_segments()
    }
    fn max_receive_segments(&self) -> usize {
        self.io.max_receive_segments()
    }
    fn may_fragment(&self) -> bool {
        self.io.may_fragment()
    }
}

/// Take our packets out of one received buffer, which the system may have glued together from several
/// datagrams of one sender (`stride` bytes each, the last one shorter). What is left is QUIC's.
fn keep_quic(buf: &mut [u8], stride: usize, mut ours: impl FnMut(&[u8])) -> usize {
    let (mut at, mut kept) = (0, 0);
    while at < buf.len() {
        let end = buf.len().min(at + stride.max(1));
        if buf[at] < 0x40 {
            ours(&buf[at..end]);
        } else {
            buf.copy_within(at..end, kept);
            kept += end - at;
        }
        at = end;
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn our_packets_leave_the_buffer_and_quics_close_up() {
        let mut buf = [0x40, 1, 1, CHECK, 2, 2, 0xc0, 3, 3, 0x00, 4];
        let mut seen = vec![];
        let left = keep_quic(&mut buf, 3, |p| seen.push(p.to_vec()));
        assert_eq!(seen, [vec![CHECK, 2, 2], vec![0x00, 4]]);
        assert_eq!(buf[..left], [0x40, 1, 1, 0xc0, 3, 3]);
        assert_eq!(keep_quic(&mut [], 0, |_| {}), 0);
    }
}
