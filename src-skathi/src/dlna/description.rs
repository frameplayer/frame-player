//! The device description: which device in it is the renderer, what it is called, and its control
//! URLs resolved against the right base.

use std::time::Duration;

use super::xml::{chunks, elements, tag, unescape, until_close};

#[derive(Debug, Default)]
// `location` is written and not read.
#[allow(dead_code)]
pub struct Renderer {
    /// The device's own UUID, a different one from the Cast id of the same television: the page joins
    /// the transports of one physical device by address.
    pub udn: String,
    pub location: String,
    pub friendly_name: String,
    pub manufacturer: String,
    pub model: String,
    pub device_type: String,
    /// Absolute control URL of the service that takes `SetAVTransportURI` + `Play`. Absent: the device
    /// announces itself and cannot be pushed to.
    pub avtransport: Option<String>,
    pub connection_manager: Option<String>,
    pub rendering_control: Option<String>,
    /// The AVTransport service description, where a renderer lists its actions.
    pub avtransport_scpd: Option<String>,
    /// Every `serviceType` the renderer's part of the description lists, in order: what the device
    /// check reports when there is no AVTransport among them.
    pub service_types: Vec<String>,
}

impl Renderer {
    /// Why there is nothing to push to: the device type and the services it does list.
    pub fn without_avtransport(&self) -> String {
        let services = if self.service_types.is_empty() { "(none)".to_string() } else { self.service_types.join(", ") };
        format!("{} · services: {services}", self.device_type)
    }
}

/// Resolve a description's relative `controlURL` against its base: the device's `URLBase` when it
/// declares one, its LOCATION otherwise. A path-relative URL resolves against the base's directory,
/// not its origin.
pub(crate) fn absolute(base: &str, url: &str) -> String {
    if url.starts_with("http://") || url.starts_with("https://") {
        return url.to_string();
    }
    let Some(scheme_end) = base.find("://") else {
        return url.to_string();
    };
    let after = &base[scheme_end + 3..];
    let host_end = after.find(['/', '?', '#']).map(|i| i + scheme_end + 3).unwrap_or(base.len());
    let origin = &base[..host_end];
    // A scheme-relative URL keeps the base's scheme and nothing else.
    if let Some(rest) = url.strip_prefix("//") {
        return format!("{}//{rest}", &base[..scheme_end + 1]);
    }
    if url.starts_with('/') {
        return format!("{origin}{url}");
    }
    // Up to the last separator of the path: a query or a fragment may hold a `/` of its own.
    let path_end = base[host_end..].find(['?', '#']).map_or(base.len(), |i| host_end + i);
    let dir_end = base[host_end..path_end]
        .rfind('/')
        .map(|i| host_end + i + 1)
        .unwrap_or(host_end);
    format!("{}{}{url}", &base[..dir_end], if dir_end == host_end { "/" } else { "" })
}

/// The host out of a `http://host:port/path` LOCATION, IPv6 literals included.
pub(crate) fn host_of(location: &str) -> String {
    let Some(after) = location.split("://").nth(1) else {
        return String::new();
    };
    let hostport = after.split('/').next().unwrap_or("");
    match hostport.strip_prefix('[') {
        Some(rest) => rest.split(']').next().unwrap_or("").to_string(),
        None => hostport.split(':').next().unwrap_or("").to_string(),
    }
}

/// The part of a description that belongs to the MediaRenderer.
///
/// A root device may embed others in a `<deviceList>` (combined server+renderer boxes do), and a
/// MediaServer has a ConnectionManager too, which answers with what it can serve. A device's own
/// `serviceList` precedes its `deviceList`, so the chunk is cut at the nested list, or at its close.
///
/// With no MediaRenderer anywhere the whole document is returned. In upnp.rs the whole-document walk
/// is the correct reading and must stay: a gateway keeps its WAN services two levels down.
fn renderer_device(xml: &str) -> &str {
    for chunk in chunks(xml, "device") {
        let own = match chunk.find("<deviceList") {
            Some(i) => &chunk[..i],
            None => chunk,
        };
        let own = until_close(own, "device");
        if tag(own, "deviceType").is_some_and(|t| t.contains("MediaRenderer")) {
            return own;
        }
    }
    xml
}

/// Read a device description.
fn parse_description(location: &str, xml: &str) -> Renderer {
    // `URLBase` outranks the LOCATION for relative URLs: UPnP 1.1 deprecates it, and shipping devices
    // still send it, sometimes with another port than the description came from.
    let base = tag(xml, "URLBase")
        .map(unescape)
        .filter(|b| !b.is_empty())
        .unwrap_or_else(|| location.to_string());
    let scope = renderer_device(xml);

    let udn = tag(scope, "UDN").unwrap_or("").trim_start_matches("uuid:").to_string();
    let mut r = Renderer {
        udn,
        location: location.to_string(),
        friendly_name: tag(scope, "friendlyName").map(unescape).unwrap_or_else(|| "?".into()),
        manufacturer: tag(scope, "manufacturer").map(unescape).unwrap_or_else(|| "?".into()),
        model: tag(scope, "modelName").map(unescape).unwrap_or_else(|| "?".into()),
        device_type: tag(scope, "deviceType").unwrap_or("?").to_string(),
        ..Default::default()
    };
    let services = tag(scope, "serviceList").unwrap_or(scope);
    // Each service inside its own element: one that lacks a URL must not take the next one's.
    for chunk in elements(services, "service") {
        let Some(service_type) = tag(chunk, "serviceType") else {
            continue;
        };
        r.service_types.push(service_type.trim().to_string());
        let Some(control) = tag(chunk, "controlURL") else {
            continue;
        };
        let url = absolute(&base, &unescape(control));
        // Not an equality test: AVTransport:1, :2 and :3 are all live.
        if service_type.contains("AVTransport") {
            r.avtransport = Some(url);
            r.avtransport_scpd = tag(chunk, "SCPDURL").map(|u| absolute(&base, &unescape(u)));
        } else if service_type.contains("ConnectionManager") {
            r.connection_manager = Some(url);
        } else if service_type.contains("RenderingControl") {
            r.rendering_control = Some(url);
        }
    }
    r
}

/// Fetch and read a device description; the error is for a report (the HTTP status, or the
/// transport's own error). A status that is not 2xx is a failure: an error page would read as a
/// renderer named `?` with no services.
///
/// **The LOCATION and every URL the description resolves are held to the local network**
/// ([`super::trust`]): a refused LOCATION is not fetched, a redirect leaves only for the same host,
/// and a control URL that points elsewhere is dropped as if the service were not listed.
pub(super) async fn describe(client: &reqwest::Client, location: &str) -> Result<Renderer, String> {
    super::trust::check_url(location)?;
    let response = client
        .get(location)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| without_url(&e))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    // Relative URLs resolve against the document read, which a redirect may have moved; the row
    // keeps the LOCATION it was asked at.
    let read_from = response.url().to_string();
    let xml = response.text().await.map_err(|e| without_url(&e))?;
    let mut renderer = parse_description(&read_from, &xml);
    renderer.location = location.to_string();
    keep_reachable(&mut renderer);
    // The name its owner gave it: an issue report replaces it.
    crate::logs::remember("device", &renderer.friendly_name);
    Ok(renderer)
}

/// Drop each of the description's URLs that is not on the local network, with a verbose line naming
/// its host and port.
fn keep_reachable(renderer: &mut Renderer) {
    for url in [
        &mut renderer.avtransport,
        &mut renderer.avtransport_scpd,
        &mut renderer.connection_manager,
        &mut renderer.rendering_control,
    ] {
        if let Some(e) = url.as_deref().and_then(|u| super::trust::check_url(u).err()) {
            if crate::logs::verbose() {
                eprintln!("[dlna] a control URL of the description: {e}");
            }
            *url = None;
        }
    }
}

/// reqwest's error with the URL taken out: the caller writes the location beside it.
fn without_url(e: &reqwest::Error) -> String {
    let kind = if e.is_timeout() {
        "timed out"
    } else if e.is_connect() {
        "connection failed"
    } else if e.is_decode() || e.is_body() {
        "unreadable answer"
    } else {
        "request failed"
    };
    let mut source = std::error::Error::source(e);
    let mut last = None;
    while let Some(s) = source {
        last = Some(s.to_string());
        source = s.source();
    }
    match last {
        Some(cause) if !cause.is_empty() => format!("{kind}: {cause}"),
        _ => kind.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_urls_resolve_against_the_location() {
        let loc = "http://192.0.2.48:9197/dmr/description.xml";
        assert_eq!(absolute(loc, "/upnp/control/AVTransport1"), "http://192.0.2.48:9197/upnp/control/AVTransport1");
        // Path-relative resolves against the description's *directory* (RFC 3986).
        assert_eq!(absolute(loc, "upnp/control"), "http://192.0.2.48:9197/dmr/upnp/control");
        assert_eq!(absolute("http://192.0.2.48:9197/", "ctl"), "http://192.0.2.48:9197/ctl");
        assert_eq!(absolute("http://192.0.2.48:9197", "ctl"), "http://192.0.2.48:9197/ctl");
        assert_eq!(absolute(loc, "//other:80/x"), "http://other:80/x");
        assert_eq!(absolute(loc, "http://other/x"), "http://other/x");
        // A query on the description's URL is not part of its directory.
        assert_eq!(absolute("http://192.0.2.48:9197/dmr/description.xml?path=/a/b", "ctl"), "http://192.0.2.48:9197/dmr/ctl");
        assert_eq!(absolute("http://192.0.2.48:9197?x=/a", "ctl"), "http://192.0.2.48:9197/ctl");
    }

    /// A service without an `SCPDURL` or a `controlURL` takes nothing from the service after it,
    /// and a device without a `deviceList` nothing from its sibling.
    #[test]
    fn each_service_is_read_inside_its_own_element() {
        let xml = r#"<root><device>
            <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType><UDN>uuid:root</UDN>
            <deviceList>
              <device>
                <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><UDN>uuid:r</UDN>
                <serviceList>
                  <service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/av</controlURL></service>
                  <service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType></service>
                  <service><serviceType>urn:schemas-upnp-org:service:X:1</serviceType><controlURL>/x</controlURL><SCPDURL>/x.xml</SCPDURL></service>
                </serviceList>
              </device>
              <device>
                <deviceType>urn:schemas-upnp-org:device:Other:1</deviceType><UDN>uuid:o</UDN>
                <friendlyName>Sibling</friendlyName>
              </device>
            </deviceList>
        </device></root>"#;
        let r = parse_description("http://192.0.2.5:7676/d.xml", xml);
        assert_eq!(r.udn, "r");
        assert_eq!(r.avtransport.as_deref(), Some("http://192.0.2.5:7676/av"));
        assert_eq!(r.avtransport_scpd, None);
        assert_eq!(r.rendering_control, None);
        assert_eq!(r.friendly_name, "?");
    }

    /// A combined MediaRenderer + MediaServer, the server's ConnectionManager last.
    const COMBINED: &str = r#"<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <URLBase>http://192.0.2.9:2870/</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
    <friendlyName>Salon &amp; Kitchen</friendlyName>
    <manufacturer>ACME</manufacturer>
    <modelName>Q80</modelName>
    <UDN>uuid:renderer-1</UDN>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:AVTransport:3</serviceType>
        <controlURL>/rcr/AVTransport/ctl</controlURL>
        <SCPDURL>/rcr/AVTransport/scpd.xml</SCPDURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>
        <controlURL>/rcr/CM/ctl</controlURL>
      </service>
    </serviceList>
    <deviceList>
      <device>
        <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
        <UDN>uuid:server-1</UDN>
        <serviceList>
          <service>
            <serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>
            <controlURL>/srv/CM/ctl</controlURL>
          </service>
        </serviceList>
      </device>
    </deviceList>
  </device>
</root>"#;

    #[test]
    fn services_come_from_the_renderer_not_its_embedded_server() {
        let r = parse_description("http://192.0.2.9:9197/desc.xml", COMBINED);
        assert_eq!(r.udn, "renderer-1");
        // Decoded, not shown as markup.
        assert_eq!(r.friendly_name, "Salon & Kitchen");
        // URLBase outranks the LOCATION: note the port is 2870, not 9197.
        assert_eq!(r.avtransport.as_deref(), Some("http://192.0.2.9:2870/rcr/AVTransport/ctl"));
        assert_eq!(r.connection_manager.as_deref(), Some("http://192.0.2.9:2870/rcr/CM/ctl"));
        assert_eq!(r.avtransport_scpd.as_deref(), Some("http://192.0.2.9:2870/rcr/AVTransport/scpd.xml"));
    }

    #[test]
    fn a_plain_renderer_is_unaffected_by_the_narrowing() {
        let xml = r#"<root><device>
            <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
            <friendlyName>Plain</friendlyName><UDN>uuid:p</UDN>
            <serviceList><service>
              <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
              <controlURL>/AVTransport/control</controlURL>
            </service></serviceList></device></root>"#;
        let r = parse_description("http://192.0.2.5:7676/dmr", xml);
        assert_eq!(r.avtransport.as_deref(), Some("http://192.0.2.5:7676/AVTransport/control"));
    }

    /// The root device is the MediaServer and the renderer is embedded under it, so the first
    /// `<serviceList>` of the document has no AVTransport. `COMBINED` does not cover this: there the
    /// renderer comes first.
    #[test]
    fn a_renderer_embedded_under_a_server_is_still_found() {
        let xml = r#"<root><device>
            <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
            <friendlyName>Box (server)</friendlyName><UDN>uuid:server-1</UDN>
            <serviceList><service>
              <serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType>
              <controlURL>/srv/CD/ctl</controlURL>
            </service></serviceList>
            <deviceList><device>
              <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
              <friendlyName>Box (screen)</friendlyName><UDN>uuid:renderer-2</UDN>
              <serviceList><service>
                <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
                <controlURL>/rcr/AVT/ctl</controlURL>
              </service></serviceList>
            </device></deviceList></device></root>"#;
        let r = parse_description("http://192.0.2.7:80/d.xml", xml);
        assert_eq!(r.avtransport.as_deref(), Some("http://192.0.2.7:80/rcr/AVT/ctl"));
        assert_eq!(r.udn, "renderer-2");
        assert_eq!(r.friendly_name, "Box (screen)");
        assert!(r.device_type.contains("MediaRenderer"), "{}", r.device_type);
    }

    /// No device declares itself a MediaRenderer: the whole document stays in scope, rather than the
    /// device being dropped from the picker.
    #[test]
    fn an_unrecognized_device_keeps_the_old_whole_document_scope() {
        let xml = r#"<root><device>
            <deviceType>urn:vendor-com:device:Box:1</deviceType>
            <UDN>uuid:v</UDN>
            <deviceList><device><serviceList><service>
              <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
              <controlURL>/x/ctl</controlURL>
            </service></serviceList></device></deviceList></device></root>"#;
        let r = parse_description("http://192.0.2.6:80/d.xml", xml);
        assert_eq!(r.avtransport.as_deref(), Some("http://192.0.2.6:80/x/ctl"));
    }

    #[test]
    fn hosts_survive_ipv6_literals() {
        assert_eq!(host_of("http://192.0.2.48:9197/dmr/d.xml"), "192.0.2.48");
        assert_eq!(host_of("http://192.0.2.48/d.xml"), "192.0.2.48");
        assert_eq!(host_of("http://[2001:db8::1]:8080/d.xml"), "2001:db8::1");
        assert_eq!(host_of("nonsense"), "");
    }

    /// A control URL a description resolves outside the local network is dropped, so the renderer
    /// has nothing to push to rather than a URL the player would post to.
    #[test]
    fn control_urls_off_the_network_are_dropped() {
        let xml = r#"<root><URLBase>http://203.0.113.7:80/</URLBase><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/av</controlURL><SCPDURL>/av.xml</SCPDURL></service>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>http://192.168.1.20/rc</controlURL></service></serviceList></device></root>"#;
        let mut r = parse_description("http://192.168.1.20:9197/d.xml", xml);
        assert!(r.avtransport.is_some());
        keep_reachable(&mut r);
        assert_eq!(r.avtransport, None);
        assert_eq!(r.avtransport_scpd, None);
        assert_eq!(r.rendering_control.as_deref(), Some("http://192.168.1.20/rc"));
    }
}
