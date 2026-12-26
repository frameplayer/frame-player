//! The one HTTP client every UPnP conversation goes through, a SOAP action, and `GetProtocolInfo`.

use std::collections::BTreeMap;
use std::time::Duration;

use super::xml::tag;
use super::CONNECTION_MANAGER;

/// One client for every UPnP conversation, so the poll's calls reuse connections. It names itself:
/// reqwest sends no `User-Agent` by default, some renderers sniff it, and the UPnP spec asks for
/// `<OS>/<version> UPnP/1.0 <product>/<version>`.
///
/// **It reaches the local network and nothing else** ([`super::trust`]): a name resolves only to
/// LAN addresses, a redirect stays on the host it left, and no proxy stands in between. An
/// address-literal URL no resolver sees, so every call site checks it first (`trust::check_url`).
pub(crate) fn http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        builder()
            .redirect(super::trust::redirects())
            .dns_resolver(std::sync::Arc::new(super::trust::LanOnly))
            .no_proxy()
            .build()
            .unwrap_or_default()
    })
}

/// The same client without the renderers' address rules, for the router's port check (`upnp.rs`).
pub(crate) fn router_http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| builder().build().unwrap_or_default())
}

fn builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().user_agent(format!(
        "{}/1.0 UPnP/1.0 FramePlayer/{}",
        std::env::consts::OS,
        env!("CARGO_PKG_VERSION")
    ))
}

/// `GetProtocolInfo`: the raw `Sink` value, a long comma-separated list of
/// `http-get:*:<mime>:<flags>`.
pub(super) async fn protocol_info(client: &reqwest::Client, control_url: &str) -> Option<String> {
    let body = format!(
        r#"<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:GetProtocolInfo xmlns:u="{CONNECTION_MANAGER}"/></s:Body></s:Envelope>"#
    );
    super::trust::check_url(control_url).ok()?;
    let response = client
        .post(control_url)
        .header("Content-Type", "text/xml; charset=\"utf-8\"")
        .header("SOAPAction", format!("\"{CONNECTION_MANAGER}#GetProtocolInfo\""))
        .timeout(Duration::from_secs(5))
        .body(body)
        .send()
        .await
        .ok()?;
    // A refusal is no list: a fault's body is not the renderer's word on what it takes.
    if !response.status().is_success() {
        return None;
    }
    let text = response.text().await.ok()?;
    tag(&text, "Sink").map(|s| s.to_string())
}

/// One SOAP call against a service, returning the response body.
pub(super) async fn soap(
    client: &reqwest::Client,
    control_url: &str,
    service: &str,
    action: &str,
    args: &str,
) -> Result<String, String> {
    let body = format!(
        r#"<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:{action} xmlns:u="{service}"><InstanceID>0</InstanceID>{args}</u:{action}></s:Body></s:Envelope>"#
    );
    super::trust::check_url(control_url).map_err(|e| format!("{action}: {e}"))?;
    let response = client
        .post(control_url)
        .header("Content-Type", "text/xml; charset=\"utf-8\"")
        .header("SOAPAction", format!("\"{service}#{action}\""))
        .timeout(Duration::from_secs(8))
        .body(body)
        .send()
        .await
        .map_err(|e| format!("{action}: {e}"))?;
    let status = response.status();
    // An answer cut off is no answer: a caller takes `Ok` for "the renderer did it".
    let text = match response.text().await {
        Ok(text) => text,
        Err(e) if status.is_success() => return Err(format!("{action}: {e}")),
        Err(_) => String::new(),
    };
    if !status.is_success() {
        // The UPnP code inside the SOAP fault is the whole message: 701 "transition not available",
        // 714 "illegal MIME type", 716 "resource not found".
        let code = tag(&text, "errorCode").unwrap_or("?");
        let desc = tag(&text, "errorDescription").unwrap_or("");
        return Err(format!("{action}: HTTP {status}, UPnP error {code} {desc}"));
    }
    Ok(text)
}

/// Whether `soap`'s error is the renderer's own answer (an HTTP status it sent, a fault inside),
/// rather than no answer at all: a connection refused or dropped, a timeout.
pub(super) fn answered(error: &str) -> bool {
    error.contains(": HTTP ") && error.contains("UPnP error")
}

/// Which MIME types a Sink list names, with how many entries each.
pub(super) fn summarize_sink(sink: &str) -> BTreeMap<String, usize> {
    let mut out: BTreeMap<String, usize> = BTreeMap::new();
    for entry in sink.split(',') {
        let parts: Vec<&str> = entry.split(':').collect();
        if parts.len() >= 3 && !parts[2].is_empty() {
            *out.entry(parts[2].to_string()).or_default() += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sink_is_summarized_by_mime() {
        let sink = "http-get:*:video/mp4:DLNA.ORG_PN=AVC_MP4_MP_HD,\
                    http-get:*:video/mp4:DLNA.ORG_PN=AVC_MP4_HP_HD,\
                    http-get:*:video/x-matroska:*";
        let s = summarize_sink(sink);
        assert_eq!(s.get("video/mp4"), Some(&2));
        assert_eq!(s.get("video/x-matroska"), Some(&1));
    }
}
