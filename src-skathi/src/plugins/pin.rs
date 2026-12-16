//! A server's own certificate, accepted by the viewer: TLS to an `https` origin whose leaf certificate is the
//! one they approved (its SHA-256, `state::Record::pins`), whatever the system thinks of its issuer.
//!
//! The rule is Skathi's for an isolate's `net.pins` (argon-chat/skathi#459): a match stands in for the chain,
//! the name and the dates, and anything else is refused, a certificate the system would trust included. The
//! gate holds the plugin's films and pictures to the same pins, so that mpv is never told to check nothing:
//! for a pinned origin the gate makes the connection itself and mpv reads it plainly over the loopback.
use std::net::IpAddr;
use std::sync::Arc;

use tokio_rustls::rustls;
use tokio_rustls::rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use tokio_rustls::rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use tokio_rustls::rustls::{DigitallySignedStruct, SignatureScheme};

/// The SHA-256 of a certificate, in the spelling the record keeps (64 small hex digits).
pub fn fingerprint(der: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, der).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug)]
struct Pinned {
    fingerprints: Vec<String>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(&self, leaf: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        if self.fingerprints.contains(&fingerprint(leaf.as_ref())) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General("the server's certificate is not the one the viewer accepted".into()))
        }
    }

    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

/// A client configuration that accepts these certificates and nothing else, speaking HTTP/1.1.
pub fn config(fingerprints: &[String]) -> Result<rustls::ClientConfig, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let verifier = Arc::new(Pinned { fingerprints: fingerprints.to_vec(), provider: provider.clone() });
    let mut config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(config)
}

/// The name a handshake is made for: the address itself in digits, a name otherwise (SNI).
pub fn server_name(host: &str) -> Result<ServerName<'static>, String> {
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    match bare.parse::<IpAddr>() {
        Ok(ip) => Ok(ServerName::IpAddress(ip.into())),
        Err(_) => ServerName::try_from(bare.to_string()).map_err(|_| format!("{host} is not a name a certificate is made for")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fingerprint_is_the_sha256_of_the_whole_certificate() {
        // SHA-256 of "abc".
        assert_eq!(fingerprint(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn only_the_accepted_certificate_passes() {
        let verifier = Pinned { fingerprints: vec![fingerprint(b"mine")], provider: Arc::new(rustls::crypto::ring::default_provider()) };
        let name = server_name("192.168.1.20").unwrap();
        let check = |der: &'static [u8]| verifier.verify_server_cert(&CertificateDer::from(der), &[], &name, &[], UnixTime::now()).is_ok();
        assert!(check(b"mine"));
        assert!(!check(b"another"));
        assert!(config(&[fingerprint(b"mine")]).is_ok());
    }

    #[test]
    fn a_handshake_names_digits_as_an_address_and_a_name_as_one() {
        assert!(matches!(server_name("[fd00::1]").unwrap(), ServerName::IpAddress(_)));
        assert!(matches!(server_name("media.example.net").unwrap(), ServerName::DnsName(_)));
    }
}
