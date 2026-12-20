//! What two members of a room prove themselves with, and hide their addresses behind.
//!
//! The relay carries the members' offers (their addresses and certificates) and must be able to
//! neither read nor replace them: whoever can replace a certificate can stand in the middle. So an
//! offer is sealed with a key from a secret that travels with the invitation and never through the
//! relay. Everything else follows from the offer: the certificate pinned in it is what a connection
//! is accepted by.

use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::RngCore;
use ring::{aead, hkdf, hmac};

const SECRET_BYTES: usize = 16;
pub const MAC_BYTES: usize = 16;

pub struct Keys {
    secret: [u8; SECRET_BYTES],
    seal: aead::LessSafeKey,
    check: hmac::Key,
}

impl std::fmt::Debug for Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Keys")
    }
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0; N];
    rand::rng().fill_bytes(&mut b);
    b
}

impl Keys {
    pub fn new() -> Self {
        Self::from_secret(random())
    }

    fn from_secret(secret: [u8; SECRET_BYTES]) -> Self {
        let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, b"frameplayer share 1").extract(&secret);
        // The lengths are the algorithms' own, so neither expand nor the key can refuse them.
        let seal = prk.expand(&[b"offer"], &aead::CHACHA20_POLY1305).expect("hkdf length");
        let check = prk.expand(&[b"check"], hmac::HMAC_SHA256).expect("hkdf length");
        Self { secret, seal: aead::LessSafeKey::new(seal.into()), check: check.into() }
    }

    /// The invitation's half that the relay never sees.
    pub fn to_text(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.secret)
    }

    pub fn from_text(text: &str) -> Result<Self> {
        let raw = URL_SAFE_NO_PAD.decode(text.trim()).context("the invitation's secret is not readable")?;
        Ok(Self::from_secret(raw.try_into().map_err(|_| anyhow!("the invitation's secret is cut short"))?))
    }

    pub fn seal(&self, plain: &[u8]) -> String {
        let nonce: [u8; aead::NONCE_LEN] = random();
        let mut data = plain.to_vec();
        self.seal
            .seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(nonce), aead::Aad::empty(), &mut data)
            .expect("an offer is far below the cipher's limit");
        URL_SAFE_NO_PAD.encode([&nonce[..], &data].concat())
    }

    pub fn open(&self, sealed: &str) -> Result<Vec<u8>> {
        let mut raw = URL_SAFE_NO_PAD.decode(sealed)?;
        if raw.len() < aead::NONCE_LEN {
            bail!("sealed text is too short");
        }
        let mut data = raw.split_off(aead::NONCE_LEN);
        let nonce = aead::Nonce::try_assume_unique_for_key(&raw).map_err(|_| anyhow!("bad nonce"))?;
        let plain = self
            .seal
            .open_in_place(nonce, aead::Aad::empty(), &mut data)
            .map_err(|_| anyhow!("sealed with another secret"))?;
        Ok(plain.to_vec())
    }

    pub fn mac(&self, data: &[u8]) -> [u8; MAC_BYTES] {
        hmac::sign(&self.check, data).as_ref()[..MAC_BYTES].try_into().expect("a SHA-256 tag is longer")
    }

    pub fn mac_ok(&self, data: &[u8], mac: &[u8]) -> bool {
        // Compared as hashes of both, so the time taken says nothing about how many bytes matched.
        mac.len() == MAC_BYTES && hmac::sign(&self.check, &self.mac(data)).as_ref() == hmac::sign(&self.check, mac).as_ref()
    }
}

impl Default for Keys {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_offer_opens_with_the_invitation_and_with_nothing_else() {
        let a = Keys::new();
        let sealed = a.seal(b"offer");
        assert_eq!(Keys::from_text(&a.to_text()).unwrap().open(&sealed).unwrap(), b"offer");
        assert!(Keys::new().open(&sealed).is_err());
        assert!(a.open("AAAA").is_err());
        assert!(Keys::from_text("AAAA").is_err());
    }

    #[test]
    fn a_check_is_bound_to_its_bytes_and_its_room() {
        let a = Keys::new();
        let mac = a.mac(b"ping");
        assert!(a.mac_ok(b"ping", &mac));
        assert!(!a.mac_ok(b"pong", &mac));
        assert!(!Keys::new().mac_ok(b"ping", &mac));
        assert!(!a.mac_ok(b"ping", &mac[..8]));
    }
}
