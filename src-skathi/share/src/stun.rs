//! STUN (RFC 8489), the one question it is asked here: "which address do you see me at?".

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

const COOKIE: u32 = 0x2112_A442;
pub type Tx = [u8; 12];

/// Who is asked: two, because two different answers are what tells a router that picks a port per
/// destination.
const SERVERS: [&str; 2] = ["stun.cloudflare.com:3478", "stun.l.google.com:19302"];

pub async fn servers() -> Vec<SocketAddr> {
    let found = SERVERS.iter().map(tokio::net::lookup_host);
    let mut servers = vec![];
    for found in futures_util::future::join_all(found).await {
        let found: Vec<SocketAddr> = found.map(Iterator::collect).unwrap_or_default();
        servers.extend(found.iter().find(|a| a.is_ipv4()));
        servers.extend(found.iter().find(|a| a.is_ipv6()));
    }
    servers
}

pub fn request(tx: &Tx) -> Vec<u8> {
    let mut b = vec![0x00, 0x01, 0x00, 0x00];
    b.extend(COOKIE.to_be_bytes());
    b.extend(tx);
    b
}

/// The transaction and the address in a successful binding response.
pub fn response(b: &[u8]) -> Option<(Tx, SocketAddr)> {
    if b.len() < 20 || b[..2] != [0x01, 0x01] || b[4..8] != COOKIE.to_be_bytes() {
        return None;
    }
    let tx: Tx = b[8..20].try_into().ok()?;
    let mut attrs = b.get(20..20 + u16::from_be_bytes([b[2], b[3]]) as usize)?;
    let mut plain = None;
    while attrs.len() >= 4 {
        let kind = u16::from_be_bytes([attrs[0], attrs[1]]);
        let len = u16::from_be_bytes([attrs[2], attrs[3]]) as usize;
        let value = attrs.get(4..4 + len)?;
        match kind {
            // XOR-MAPPED-ADDRESS, which routers that rewrite addresses in payloads cannot spoil.
            0x0020 => return Some((tx, address(value, Some(&b[4..20]))?)),
            0x0001 => plain = address(value, None),
            _ => {}
        }
        attrs = attrs.get(4 + len.next_multiple_of(4)..).unwrap_or(&[]);
    }
    Some((tx, plain?))
}

fn address(v: &[u8], mask: Option<&[u8]>) -> Option<SocketAddr> {
    let un = |b: &[u8]| -> Vec<u8> {
        b.iter().enumerate().map(|(i, x)| x ^ mask.map_or(0, |m| m[i])).collect()
    };
    let port = un(v.get(2..4)?);
    let ip: IpAddr = match v.get(1)? {
        1 => Ipv4Addr::from(<[u8; 4]>::try_from(un(v.get(4..8)?)).ok()?).into(),
        2 => Ipv6Addr::from(<[u8; 16]>::try_from(un(v.get(4..20)?)).ok()?).into(),
        _ => return None,
    };
    Some((ip, u16::from_be_bytes([port[0], port[1]])).into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 5769, section 2.2: the sample IPv4 response.
    #[test]
    fn the_rfcs_own_response_is_read() {
        let tx = [0xb7, 0xe7, 0xa7, 0x01, 0xbc, 0x34, 0xd6, 0x86, 0xfa, 0x87, 0xdf, 0xae];
        let mut b = vec![0x01, 0x01, 0x00, 0x1c, 0x21, 0x12, 0xa4, 0x42];
        b.extend(tx);
        b.extend([0x80, 0x22, 0x00, 0x0b]);
        b.extend(b"test vector ");
        b.extend([0x00, 0x20, 0x00, 0x08, 0x00, 0x01, 0xa1, 0x47, 0xe1, 0x12, 0xa6, 0x43]);
        assert_eq!(response(&b), Some((tx, "192.0.2.1:32853".parse().unwrap())));
    }

    #[test]
    fn a_broken_response_is_no_answer() {
        let mut b = request(&[7; 12]);
        assert_eq!(response(&b), None);
        b[0] = 0x01;
        assert_eq!(response(&b), None, "no address in it");
        b[3] = 200;
        assert_eq!(response(&b), None, "longer than it is");
        assert_eq!(response(&[1, 1, 0]), None);
    }
}
