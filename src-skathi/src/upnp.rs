//! Asking the router whether the BitTorrent port is really open: most peers of a swarm are behind
//! NAT and can only be reached if they dial us. librqbit's forwarder
//! (`enable_upnp_port_forwarding`) reports to nobody, so this asks the gateway for the mapping
//! librqbit created.
//!
//! A read, never a write: a second writer would fight librqbit over the port. On macOS it needs the
//! Local Network permission; refused, it reports "no router".

use std::time::Duration;

use serde::Serialize;

use crate::dlna::{absolute, chunks, header, router_http as http, ssdp_sockets, tag, SSDP_ADDR};

/// What an Internet Gateway Device announces itself as, and the two services that own port mappings
/// (PPP is what DSL routers expose).
const IGD_ST: &str = "urn:schemas-upnp-org:device:InternetGatewayDevice:1";
const WAN_IP: &str = "urn:schemas-upnp-org:service:WANIPConnection:1";
const WAN_PPP: &str = "urn:schemas-upnp-org:service:WANPPPConnection:1";

/// Short on purpose: this runs while a settings dialog is open, and a router
/// that has not answered a multicast in two seconds is not going to.
const SEARCH_TIMEOUT: Duration = Duration::from_secs(2);
const SOAP_TIMEOUT: Duration = Duration::from_secs(5);

/// What the router said, as an id the frontend translates plus what only this side can see.
#[derive(Serialize, Default)]
pub struct PortStatus {
    /// `off` | `mapped` | `unmapped` | `no_router` | `no_port`
    pub state: String,
    /// The port librqbit is listening on, once there is a session.
    pub port: u16,
    /// Where the mapping points, or the router's own refusal, shown as it is.
    pub detail: Option<String>,
}

/// Ask the gateway whether `port` is forwarded to us.
pub async fn check(port: u16) -> PortStatus {
    if port == 0 {
        return PortStatus {
            state: "no_port".into(),
            ..Default::default()
        };
    }
    let client = http();
    let mut last_error = None;

    let gateways = search().await;
    // Logged: a router with UPnP off and macOS dropping the multicast (no Local Network permission)
    // look the same in the answer.
    eprintln!("[upnp] {} gateway(s) answered for port {port}", gateways.len());

    for location in gateways {
        let Some(xml) = fetch(client, &location).await else {
            continue;
        };
        // Found by scanning for `<service>`, as dlna/description.rs reads a renderer: one control
        // URL is not worth an XML parser. The whole document on purpose, where `renderer_device`
        // narrows to the root device: a gateway keeps the service that owns port mappings two
        // levels down (root → WANDevice → WANConnectionDevice).
        for chunk in chunks(&xml, "service") {
            let Some(kind) = tag(chunk, "serviceType") else {
                continue;
            };
            if kind != WAN_IP && kind != WAN_PPP {
                continue;
            }
            let Some(control) = tag(chunk, "controlURL") else {
                continue;
            };
            let control = absolute(&location, control);
            match mapping(client, &control, kind, port).await {
                Ok(Some(client_addr)) => {
                    return PortStatus {
                        state: "mapped".into(),
                        port,
                        detail: Some(client_addr),
                    }
                }
                // The router understands the question, and librqbit's request did not take.
                Ok(None) => {
                    return PortStatus {
                        state: "unmapped".into(),
                        port,
                        detail: None,
                    }
                }
                Err(e) => last_error = Some(e),
            }
        }
    }

    PortStatus {
        state: "no_router".into(),
        port,
        detail: last_error,
    }
}

/// `Ok(Some(where it points))` for a live mapping, `Ok(None)` when the router
/// says there is none, `Err` when it would not answer the question.
async fn mapping(
    client: &reqwest::Client,
    control_url: &str,
    service: &str,
    port: u16,
) -> Result<Option<String>, String> {
    let body = format!(
        r#"<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:GetSpecificPortMappingEntry xmlns:u="{service}"><NewRemoteHost></NewRemoteHost><NewExternalPort>{port}</NewExternalPort><NewProtocol>TCP</NewProtocol></u:GetSpecificPortMappingEntry></s:Body></s:Envelope>"#
    );
    let response = client
        .post(control_url)
        .header("Content-Type", "text/xml; charset=\"utf-8\"")
        .header(
            "SOAPAction",
            format!("\"{service}#GetSpecificPortMappingEntry\""),
        )
        .timeout(SOAP_TIMEOUT)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("{e}"))?;

    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if status.is_success() {
        let host = tag(&text, "NewInternalClient").unwrap_or("?");
        let internal = tag(&text, "NewInternalPort").unwrap_or("?");
        return Ok(Some(format!("{host}:{internal}")));
    }

    // **714 is the answer, not an error**: `NoSuchEntryInArray` is how an IGD says nothing is
    // mapped on that port. As a failure it would report a working router as an absent one.
    let code = tag(&text, "errorCode").unwrap_or("");
    if code == "714" {
        return Ok(None);
    }
    let desc = tag(&text, "errorDescription").unwrap_or("");
    Err(format!("HTTP {status}, UPnP {code} {desc}").trim().to_string())
}

/// SSDP M-SEARCH for gateways, one socket per usable interface.
async fn search() -> Vec<String> {
    let mut tasks = Vec::new();
    for (_, sock) in ssdp_sockets() {
        tasks.push(crate::net_runtime::spawn(async move {
            let msg = format!(
                "M-SEARCH * HTTP/1.1\r\nHOST: {SSDP_ADDR}\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: {IGD_ST}\r\n\r\n"
            );
            if sock.send_to(msg.as_bytes(), SSDP_ADDR).await.is_err() {
                return Vec::new();
            }
            let mut found: Vec<String> = Vec::new();
            let mut buf = vec![0u8; 4096];
            let deadline = tokio::time::Instant::now() + SEARCH_TIMEOUT;
            loop {
                let left = deadline.saturating_duration_since(tokio::time::Instant::now());
                if left.is_zero() {
                    break;
                }
                let Ok(Ok((n, _))) = tokio::time::timeout(left, sock.recv_from(&mut buf)).await
                else {
                    break;
                };
                if let Some(loc) = header(&String::from_utf8_lossy(&buf[..n]), "location") {
                    if !found.contains(&loc) {
                        found.push(loc);
                    }
                }
            }
            found
        }));
    }

    let mut locations = Vec::new();
    for task in tasks {
        for loc in task.await.unwrap_or_default() {
            if !locations.contains(&loc) {
                locations.push(loc);
            }
        }
    }
    locations
}

async fn fetch(client: &reqwest::Client, location: &str) -> Option<String> {
    client
        .get(location)
        .timeout(SOAP_TIMEOUT)
        .send()
        .await
        .ok()?
        .text()
        .await
        .ok()
}
