//! A plugin's requests, made by the host: the one way a plugin reaches a network, and where what
//! it may reach is decided.
//!
//! A plugin's code has no `fetch` of its own (the page strips its worker's globals,
//! `lib/plugins/sandbox.ts`), so every request arrives here with the plugin's id, and is answered
//! from the viewer's record of that plugin (`state.rs`) and nothing else:
//!
//! - **A host the author named** (`hosts` of the approved manifest): HTTPS only, and only while the
//!   name resolves to a public address. A name that resolves to this machine or to the viewer's
//!   network is refused at the connection: a manifest must not be a way to a router's admin page.
//! - **An address the viewer granted** (`origins`): exactly that scheme, host and port, plain HTTP
//!   and private addresses included. It is the viewer's own server, and they typed it.
//! - Anything else, any other scheme, and an address with a user name in it: refused.
//!
//! A redirect is a new request and is checked as one, so an allowed host cannot send the plugin
//! on to another. The answer is text, cut off at a ceiling; a request has a deadline.
use std::collections::BTreeMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::Url;
use serde::{Deserialize, Serialize};

use super::manifest::HostRule;
use super::state::normal_origin;

const MAX_REDIRECTS: usize = 5;
const MAX_ANSWER: usize = 8 * 1024 * 1024;
const MAX_BODY: usize = 1024 * 1024;
const MAX_HEADERS: usize = 64;
const MAX_HEADER_VALUE: usize = 8 * 1024;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_TIMEOUT: Duration = Duration::from_secs(120);

/// Headers that describe the connection rather than the request: the client's to write.
const REFUSED_HEADERS: [&str; 9] = ["host", "content-length", "connection", "transfer-encoding", "upgrade", "te", "trailer", "keep-alive", "expect"];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Response {
    pub status: u16,
    /// The address that answered, after redirects.
    pub url: String,
    /// Lower-case names; a header sent twice is its values joined with ", ".
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

/// What a plugin may reach, from the viewer's record.
#[derive(Debug, Clone, Default)]
pub struct Access {
    pub hosts: Vec<HostRule>,
    pub origins: Vec<String>,
}

/// By which half of the record an address is allowed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Via {
    /// A host the author named: HTTPS, public addresses only.
    Declared,
    /// An address the viewer granted.
    Granted,
}

impl Access {
    pub fn check(&self, url: &Url) -> Result<Via, String> {
        if !matches!(url.scheme(), "http" | "https") {
            return Err(format!("only http and https addresses, not {}:", url.scheme()));
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err("an address with a user name in it".into());
        }
        let host = url.host_str().filter(|h| !h.is_empty()).ok_or("an address without a host")?;
        let port = url.port_or_known_default().ok_or("an address without a port")?;
        // The viewer's own grant first: it is the wider of the two (plain HTTP, any address).
        if normal_origin(url.as_str()).is_ok_and(|origin| self.origins.contains(&origin)) {
            return Ok(Via::Granted);
        }
        if url.scheme() == "https" && self.hosts.iter().any(|rule| rule.matches(host, port)) {
            return Ok(Via::Declared);
        }
        Err(format!("{host}:{port} is not an address this plugin may reach"))
    }
}

/// Whether an address is the world's: not this machine, not a private network, not a link's own
/// range, not a carrier's shared range, not multicast.
pub fn public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || o[0] == 0
                || (o[0] == 100 && (64..128).contains(&o[1]))
                || (o[0] == 198 && (18..20).contains(&o[1]))
                || o[0] >= 240)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return public_address(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
                || (first == 0x2001 && v6.segments()[1] == 0x0db8))
        }
    }
}

/// The resolver of the client for hosts an author named: the system's answer, without the
/// addresses that are not public. A name with none left does not connect.
struct PublicOnly;

impl reqwest::dns::Resolve for PublicOnly {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0)).await?.filter(|a| public_address(a.ip())).collect();
            if found.is_empty() {
                return Err(format!("{host} has no public address").into());
            }
            Ok(Box::new(found.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

fn client(via: Via) -> &'static reqwest::Client {
    static DECLARED: OnceLock<reqwest::Client> = OnceLock::new();
    static GRANTED: OnceLock<reqwest::Client> = OnceLock::new();
    let build = |public_only: bool| {
        // reqwest sends no `User-Agent` of its own. A redirect is followed here, one checked hop at
        // a time, never by the client.
        let builder = reqwest::Client::builder()
            .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10));
        let builder = if public_only { builder.dns_resolver(Arc::new(PublicOnly)) } else { builder };
        builder.build().unwrap_or_default()
    };
    match via {
        Via::Declared => DECLARED.get_or_init(|| build(true)),
        Via::Granted => GRANTED.get_or_init(|| build(false)),
    }
}

fn method_of(request: &Request) -> Result<reqwest::Method, String> {
    let name = request.method.as_deref().unwrap_or("GET").to_ascii_uppercase();
    match name.as_str() {
        "GET" => Ok(reqwest::Method::GET),
        "HEAD" => Ok(reqwest::Method::HEAD),
        "POST" => Ok(reqwest::Method::POST),
        "PUT" => Ok(reqwest::Method::PUT),
        "PATCH" => Ok(reqwest::Method::PATCH),
        "DELETE" => Ok(reqwest::Method::DELETE),
        other => Err(format!("the method {other} is not offered")),
    }
}

fn headers_of(request: &Request) -> Result<reqwest::header::HeaderMap, String> {
    if request.headers.len() > MAX_HEADERS {
        return Err(format!("more than {MAX_HEADERS} headers"));
    }
    let mut map = reqwest::header::HeaderMap::new();
    for (name, value) in &request.headers {
        let lower = name.to_ascii_lowercase();
        if REFUSED_HEADERS.contains(&lower.as_str()) || lower.starts_with("proxy-") {
            return Err(format!("the header {name} is the connection's own"));
        }
        if value.len() > MAX_HEADER_VALUE {
            return Err(format!("the header {name} is too long"));
        }
        let name = reqwest::header::HeaderName::from_bytes(lower.as_bytes()).map_err(|_| format!("not a header name: {name}"))?;
        let value = reqwest::header::HeaderValue::from_str(value).map_err(|_| format!("the header {name} has a character a header cannot carry"))?;
        map.insert(name, value);
    }
    Ok(map)
}

/// One request of a plugin, with what the viewer's record lets it reach.
pub async fn fetch(access: Access, request: Request) -> Result<Response, String> {
    let mut method = method_of(&request)?;
    let headers = headers_of(&request)?;
    let mut body = request.body.clone().filter(|_| !matches!(method, reqwest::Method::GET | reqwest::Method::HEAD));
    if body.as_ref().is_some_and(|b| b.len() > MAX_BODY) {
        return Err(format!("the request's body is larger than {} KiB", MAX_BODY / 1024));
    }
    let mut url = Url::parse(&request.url).map_err(|e| format!("not an address: {e}"))?;
    let deadline = request.timeout_ms.map_or(DEFAULT_TIMEOUT, |ms| Duration::from_millis(ms).clamp(Duration::from_secs(1), MAX_TIMEOUT));

    let exchange = async {
        for _hop in 0..=MAX_REDIRECTS {
            let via = access.check(&url)?;
            let mut call = client(via).request(method.clone(), url.clone()).headers(headers.clone());
            if let Some(body) = &body {
                call = call.body(body.clone());
            }
            let mut answer = call.send().await.map_err(|e| plain_error(&e))?;
            let status = answer.status();
            if let Some(next) = status.is_redirection().then(|| answer.headers().get(reqwest::header::LOCATION)).flatten() {
                let next = next.to_str().map_err(|_| "a redirect to an unreadable address".to_string())?;
                url = url.join(next).map_err(|e| format!("a redirect to a bad address: {e}"))?;
                // As a browser does: 303 always, 301 and 302 for anything but a read, become a GET.
                if status == reqwest::StatusCode::SEE_OTHER || (matches!(status.as_u16(), 301 | 302) && method != reqwest::Method::HEAD) {
                    method = reqwest::Method::GET;
                    body = None;
                }
                continue;
            }
            let mut out = BTreeMap::<String, String>::new();
            for (name, value) in answer.headers() {
                let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
                out.entry(name.as_str().to_string()).and_modify(|v| *v = format!("{v}, {value}")).or_insert(value);
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = answer.chunk().await.map_err(|e| plain_error(&e))? {
                if bytes.len() + chunk.len() > MAX_ANSWER {
                    return Err(format!("the answer is larger than {} MiB", MAX_ANSWER / 1024 / 1024));
                }
                bytes.extend_from_slice(&chunk);
            }
            return Ok(Response { status: status.as_u16(), url: url.to_string(), headers: out, body: String::from_utf8_lossy(&bytes).into_owned() });
        }
        Err(format!("more than {MAX_REDIRECTS} redirects"))
    };
    tokio::time::timeout(deadline, exchange).await.unwrap_or_else(|_| Err(format!("no answer in {} s", deadline.as_secs())))
}

/// A transport failure in words, without the address: reqwest's own message names the full URL,
/// query and all, and this text goes to a plugin's log.
fn plain_error(e: &reqwest::Error) -> String {
    let kind = if e.is_timeout() {
        "timed out"
    } else if e.is_connect() {
        "could not connect"
    } else if e.is_body() || e.is_decode() {
        "the answer broke off"
    } else {
        "the request failed"
    };
    // The innermost cause says why (refused, a certificate, a name not found) and names no URL.
    let mut source = std::error::Error::source(e);
    let mut last = String::new();
    while let Some(s) = source {
        last = s.to_string();
        source = s.source();
    }
    if last.is_empty() {
        kind.to_string()
    } else {
        format!("{kind}: {last}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::manifest::parse_host_rule;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn access(hosts: &[&str], origins: &[&str]) -> Access {
        Access { hosts: hosts.iter().map(|h| parse_host_rule(h).unwrap()).collect(), origins: origins.iter().map(|o| o.to_string()).collect() }
    }

    fn check(a: &Access, url: &str) -> Result<Via, String> {
        a.check(&Url::parse(url).unwrap())
    }

    #[test]
    fn an_address_is_reached_by_the_authors_list_or_the_viewers_grant_and_by_nothing_else() {
        let a = access(&["api.example.com", "*.cdn.example.com"], &["http://192.168.1.20:8096"]);
        assert_eq!(check(&a, "https://api.example.com/v1/items?x=1"), Ok(Via::Declared));
        assert_eq!(check(&a, "https://img.cdn.example.com/a.jpg"), Ok(Via::Declared));
        assert_eq!(check(&a, "http://192.168.1.20:8096/Items"), Ok(Via::Granted));
        for refused in [
            "http://api.example.com/",
            "https://api.example.com:8443/",
            "https://example.com/",
            "https://cdn.example.com/",
            "https://api.example.com.evil.test/",
            "http://192.168.1.20:8097/",
            "https://192.168.1.20:8096/",
            "http://192.168.1.21:8096/",
            "https://user:pw@api.example.com/",
            "ftp://api.example.com/",
            "file:///etc/hosts",
        ] {
            assert!(check(&a, refused).is_err(), "{refused}");
        }
    }

    /// The cases the page's copy of this check is held to as well (`app/src/lib/plugins/origin.ts`).
    #[test]
    fn the_shared_cases_hold() {
        let text = include_str!("access-vectors.txt");
        let words = |prefix: &str| -> Vec<String> {
            text.lines().find_map(|l| l.strip_prefix(prefix)).map(|rest| rest.split_whitespace().map(str::to_string).collect()).unwrap_or_default()
        };
        let a = Access { hosts: words("hosts ").iter().map(|h| parse_host_rule(h).unwrap()).collect(), origins: words("origins ") };
        let mut cases = 0;
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            let Some((want, address)) = line.split_once(' ') else { continue };
            let want = match want {
                "declared" => Some(Via::Declared),
                "granted" => Some(Via::Granted),
                "refused" => None,
                _ => continue,
            };
            let got = Url::parse(address).ok().and_then(|url| a.check(&url).ok());
            assert_eq!(got, want, "{address}");
            cases += 1;
        }
        // A file that moved or lost its shape would otherwise pass in silence.
        assert!(cases >= 30, "only {cases} cases were read");
    }

    #[test]
    fn a_public_address_is_none_of_the_private_ranges() {
        for ip in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
            assert!(public_address(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
            "240.0.0.1", "::1", "::", "fe80::1", "fd00::1", "ff02::1", "::ffff:192.168.1.1", "::ffff:127.0.0.1",
        ] {
            assert!(!public_address(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn a_request_is_held_to_a_method_and_to_headers_of_its_own() {
        let request = |method: &str, headers: &[(&str, &str)]| Request {
            url: "https://api.example.com/".into(),
            method: Some(method.into()),
            headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            body: None,
            timeout_ms: None,
        };
        assert!(method_of(&request("post", &[])).is_ok());
        assert!(method_of(&request("CONNECT", &[])).is_err());
        assert!(headers_of(&request("GET", &[("Authorization", "MediaBrowser Token=\"x\""), ("X-A", "1")])).is_ok());
        for bad in [("Host", "x"), ("Content-Length", "3"), ("Proxy-Authorization", "x"), ("X-A", "a\r\nB: c"), ("bad name", "x")] {
            assert!(headers_of(&request("GET", &[bad])).is_err(), "{bad:?}");
        }
    }

    /// A loopback server that answers each connection with the next of `answers`, and says what it was asked.
    async fn serve(answers: Vec<String>) -> (u16, tokio::sync::mpsc::UnboundedReceiver<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (seen, asked) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            for answer in answers {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let mut buf = vec![0u8; 16 * 1024];
                let mut got = Vec::new();
                loop {
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    got.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&got).into_owned();
                    let Some(head_end) = text.find("\r\n\r\n") else {
                        if n == 0 {
                            break;
                        }
                        continue;
                    };
                    let length = text.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0))).unwrap_or(0);
                    if got.len() >= head_end + 4 + length || n == 0 {
                        break;
                    }
                }
                let _ = seen.send(String::from_utf8_lossy(&got).into_owned());
                let _ = socket.write_all(answer.as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        });
        (port, asked)
    }

    fn ok(body: &str) -> String {
        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
    }

    fn get(url: String) -> Request {
        Request { url, method: None, headers: BTreeMap::new(), body: None, timeout_ms: Some(5000) }
    }

    #[test]
    fn a_granted_address_answers_and_the_request_carries_what_was_asked() {
        crate::net_runtime::block_on(async {
            let (port, mut asked) = serve(vec![ok(r#"{"a":1}"#)]).await;
            let a = access(&[], &[&format!("http://127.0.0.1:{port}")]);
            let mut request = get(format!("http://127.0.0.1:{port}/Users/AuthenticateByName"));
            request.method = Some("POST".into());
            request.headers.insert("Authorization".into(), "MediaBrowser Client=\"x\", Token=\"t\"".into());
            request.body = Some(r#"{"Username":"anna"}"#.into());
            let answer = fetch(a, request).await.unwrap();
            assert_eq!((answer.status, answer.body.as_str()), (200, r#"{"a":1}"#));
            assert_eq!(answer.headers["content-type"], "application/json");
            let seen = asked.recv().await.unwrap();
            assert!(seen.starts_with("POST /Users/AuthenticateByName HTTP/1.1\r\n"), "{seen}");
            assert!(seen.contains("authorization: MediaBrowser Client=\"x\", Token=\"t\"\r\n") && seen.ends_with(r#"{"Username":"anna"}"#), "{seen}");
            assert!(seen.to_ascii_lowercase().contains("user-agent: frameplayer/"), "{seen}");
        });
    }

    #[test]
    fn a_redirect_is_followed_inside_what_is_allowed_and_refused_outside_it() {
        crate::net_runtime::block_on(async {
            let (port, _asked) = serve(vec!["HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(), ok("there")]).await;
            let a = access(&[], &[&format!("http://127.0.0.1:{port}")]);
            let answer = fetch(a.clone(), get(format!("http://127.0.0.1:{port}/first"))).await.unwrap();
            assert_eq!((answer.body.as_str(), answer.url.as_str()), ("there", format!("http://127.0.0.1:{port}/next").as_str()));

            let (port, _asked) = serve(vec!["HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()]).await;
            let a = access(&[], &[&format!("http://127.0.0.1:{port}")]);
            let err = fetch(a, get(format!("http://127.0.0.1:{port}/first"))).await.unwrap_err();
            assert!(err.contains("not an address this plugin may reach"), "{err}");
        });
    }

    #[test]
    fn nothing_is_asked_of_an_address_that_is_not_allowed() {
        crate::net_runtime::block_on(async {
            let (port, mut asked) = serve(vec![ok("no")]).await;
            let err = fetch(access(&["api.example.com"], &[]), get(format!("http://127.0.0.1:{port}/"))).await.unwrap_err();
            assert!(err.contains("not an address this plugin may reach"), "{err}");
            assert!(asked.try_recv().is_err());
        });
    }

    #[test]
    fn a_name_the_author_listed_is_not_reached_at_a_private_address() {
        crate::net_runtime::block_on(async {
            // `localhost.example.com`-style names cannot be made up in a test, so the resolver is
            // asked directly: a name that resolves to loopback only has no address left.
            use reqwest::dns::Resolve;
            let name: reqwest::dns::Name = "localhost".parse().unwrap();
            assert!(PublicOnly.resolve(name).await.is_err());
        });
    }

    #[test]
    fn an_answer_over_the_ceiling_is_cut_off_as_a_failure() {
        crate::net_runtime::block_on(async {
            let big = "x".repeat(MAX_ANSWER + 1);
            let (port, _asked) = serve(vec![ok(&big)]).await;
            let a = access(&[], &[&format!("http://127.0.0.1:{port}")]);
            let err = fetch(a, get(format!("http://127.0.0.1:{port}/"))).await.unwrap_err();
            assert!(err.contains("larger"), "{err}");
        });
    }
}
