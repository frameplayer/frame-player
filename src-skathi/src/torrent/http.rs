//! The loopback HTTP server mpv opens: `/t/<infohash>/<index>/<name>`, Range and HEAD.

use std::sync::Arc;

use bytes::Bytes;
use futures_util::StreamExt as _;
use http_body_util::{combinators::BoxBody, BodyExt, Empty, StreamBody};
use hyper::body::Frame;
use hyper::service::service_fn;
use hyper::{header, Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio_util::io::ReaderStream;

use super::TorrentService;

/// Read size for one body chunk, as librqbit's own streaming handler has it: well inside one piece
/// (1–16 MB).
const STREAM_CHUNK: usize = 65536;

type Body = BoxBody<Bytes, std::io::Error>;

impl TorrentService {
    /// The loopback HTTP server, started with the first session and kept through every rebuild of it, so
    /// the URLs handed out stay good. It goes only with a session stopped for lack of torrents
    /// (`stop_when_idle`): none of its URLs can be served then, and the next add starts it on a new port.
    pub(super) async fn ensure_server(self: &Arc<Self>) -> Result<u16, String> {
        {
            let inner = self.inner.lock().await;
            if inner.port != 0 {
                return Ok(inner.port);
            }
        }

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("cannot open local stream port: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("cannot read local stream port: {e}"))?
            .port();

        let gen = {
            let mut inner = self.inner.lock().await;
            inner.server_gen += 1;
            inner.server_gen
        };
        let service = self.clone();
        let accept = crate::net_runtime::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    continue;
                };
                let service = service.clone();
                crate::net_runtime::spawn(async move {
                    let io = TokioIo::new(stream);
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(
                            io,
                            service_fn(move |req| {
                                let service = service.clone();
                                async move { Ok::<_, std::convert::Infallible>(service.serve(gen, req).await) }
                            }),
                        )
                        .await;
                });
            }
        });

        let mut inner = self.inner.lock().await;
        inner.port = port;
        inner.server = Some(accept);
        Ok(port)
    }

    /// Close the loopback server: the accept loop, and the listener with it. A connection already accepted
    /// runs on its own task and is closed by what it asks next: its requests carry the start of the server
    /// they were accepted under, and `serve` refuses one from a server that has been stopped. A response
    /// under way ends with the session it reads from.
    pub(super) async fn stop_server(&self) {
        let mut inner = self.inner.lock().await;
        if let Some(accept) = inner.server.take() {
            accept.abort();
        }
        inner.port = 0;
        inner.server_gen += 1;
    }

    /// The one route: `/t/<infohash>/<index>/<anything>`.
    async fn serve(self: Arc<Self>, gen: u64, req: Request<hyper::body::Incoming>) -> Response<Body> {
        // A connection accepted by a server since stopped (`stop_server`).
        if self.inner.lock().await.server_gen != gen {
            return retired();
        }
        if req.method() != Method::GET && req.method() != Method::HEAD {
            return simple(StatusCode::METHOD_NOT_ALLOWED);
        }

        let path = req.uri().path().to_string();
        let mut parts = path.trim_start_matches('/').splitn(4, '/');
        let (Some("t"), Some(hash), Some(index)) = (parts.next(), parts.next(), parts.next()) else {
            return simple(StatusCode::NOT_FOUND);
        };
        let Ok(index) = index.parse::<usize>() else {
            return simple(StatusCode::NOT_FOUND);
        };
        let name = parts.next().unwrap_or("").to_string();
        let range = req
            .headers()
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.to_string());
        let res = self
            .serve_file(hash, index, &name, range, req.method() == Method::HEAD)
            .await;
        // Asked again once the torrent is found: a request admitted just before the stop may have waited
        // through it and a reopen, and found the torrent in a session it was not admitted for.
        if self.inner.lock().await.server_gen != gen {
            return retired();
        }
        res
    }

    /// Serve one file of one torrent, Range and all. Apart from the route for the **cast** server: a
    /// television cannot reach this loopback listener, and exposing it to the LAN would put every torrent
    /// of the session on the network under a guessable path.
    pub(crate) async fn serve_file(
        self: &Arc<Self>,
        hash: &str,
        index: usize,
        name: &str,
        range: Option<String>,
        head_only: bool,
    ) -> Response<Body> {
        // The request itself is what selects the file (mod.rs); why it could not is logged.
        let handle = match self.select(hash, index).await {
            Ok(h) => h,
            Err(e) => {
                eprintln!("[torrent] select {hash}/{index} failed: {e}");
                // Not 404: the file exists and is not ready, and ffmpeg gives up on this attempt rather than
                // on the URL.
                return simple(StatusCode::SERVICE_UNAVAILABLE);
            }
        };

        let mut stream = match handle.stream(index).await {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[torrent] stream {hash}/{index} failed: {e:#}");
                return simple(StatusCode::SERVICE_UNAVAILABLE);
            }
        };
        let total = stream.len();

        let mut res = Response::builder()
            // Without this ffmpeg treats the source as unseekable.
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_TYPE, mime_for(name))
            // A DLNA renderer reads these before it will seek (cast/server.rs sets the same pair).
            .header("transferMode.dlna.org", "Streaming")
            .header(
                "contentFeatures.dlna.org",
                "DLNA.ORG_OP=01;DLNA.ORG_CI=0;\
                 DLNA.ORG_FLAGS=01700000000000000000000000000000",
            );

        let range = range.as_deref().and_then(|v| parse_range(v, total));

        let (status, start, len) = match range {
            Some(Some((start, end_inclusive))) => {
                res = res.header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end_inclusive}/{total}"),
                );
                (
                    StatusCode::PARTIAL_CONTENT,
                    start,
                    end_inclusive - start + 1,
                )
            }
            // Present and unsatisfiable: said so, ffmpeg falls back instead of reading garbage.
            Some(None) => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                    .body(empty())
                    .unwrap()
            }
            None => (StatusCode::OK, 0, total),
        };

        let res = res.status(status).header(header::CONTENT_LENGTH, len);

        if head_only {
            return res.body(empty()).unwrap();
        }

        if start > 0 && stream.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return simple(StatusCode::INTERNAL_SERVER_ERROR);
        }

        let body = StreamBody::new(
            ReaderStream::with_capacity(stream.take(len), STREAM_CHUNK).map(|r| r.map(Frame::data)),
        );
        res.body(BoxBody::new(body)).unwrap()
    }
}

pub(super) fn stream_url(port: u16, info_hash: &str, index: usize, path: &str) -> String {
    // The last component only, for ffmpeg to have an extension: the identity is in the hash and the
    // index.
    let name = path.rsplit('/').next().unwrap_or("video");
    format!(
        "http://127.0.0.1:{port}/t/{info_hash}/{index}/{}",
        urlencode(name)
    )
}

/// Percent-encode everything that is not unreserved. cast/ builds its URLs the same way.
pub(crate) fn urlencode(s: &str) -> String {
    urlencode_bytes(s.as_bytes())
}

pub(super) fn urlencode_bytes(s: &[u8]) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// `Some(Some((start, end_inclusive)))` for a usable range, `Some(None)` for one that is present but
/// unsatisfiable, `None` for a header we do not understand, served as the whole file (RFC 9110). Only
/// the single-range `bytes=` form, which is what ffmpeg sends.
pub(crate) fn parse_range(value: &str, total: u64) -> Option<Option<(u64, u64)>> {
    let spec = value.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (start, end) = spec.split_once('-')?;
    let (start, end) = (start.trim(), end.trim());

    // A suffix range ("last N bytes"): ffmpeg reads a trailing index with it.
    if start.is_empty() {
        let n: u64 = end.parse().ok()?;
        if n == 0 || total == 0 {
            return Some(None);
        }
        let n = n.min(total);
        return Some(Some((total - n, total - 1)));
    }

    let start: u64 = start.parse().ok()?;
    if start >= total {
        return Some(None);
    }
    let end = if end.is_empty() {
        total - 1
    } else {
        end.parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return Some(None);
    }
    Some(Some((start, end)))
}

fn mime_for(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "avi" => "video/x-msvideo",
        "mov" => "video/quicktime",
        "ts" | "m2ts" | "mts" => "video/mp2t",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "m4a" | "aac" => "audio/mp4",
        _ => "application/octet-stream",
    }
}

fn empty() -> Body {
    BoxBody::new(Empty::<Bytes>::new().map_err(|e| match e {}))
}

/// The answer to a request on a connection of a server since stopped.
fn retired() -> Response<Body> {
    Response::builder()
        .status(StatusCode::SERVICE_UNAVAILABLE)
        .header(header::CONNECTION, "close")
        .body(empty())
        .unwrap()
}

fn simple(status: StatusCode) -> Response<Body> {
    Response::builder().status(status).body(empty()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The Range header is the whole seek contract with ffmpeg.
    #[test]
    fn ranges() {
        // Plain, open-ended, and a single byte.
        assert_eq!(parse_range("bytes=0-99", 1000), Some(Some((0, 99))));
        assert_eq!(parse_range("bytes=500-", 1000), Some(Some((500, 999))));
        assert_eq!(parse_range("bytes=0-0", 1000), Some(Some((0, 0))));
        assert_eq!(parse_range(" bytes=10-20 ", 1000), Some(Some((10, 20))));

        // An end past the file is clamped: ffmpeg asks for more than exists near the tail.
        assert_eq!(parse_range("bytes=900-5000", 1000), Some(Some((900, 999))));

        // The last N bytes: how ffmpeg reads an MP4 moov atom at the end of the file, so the first request
        // of playback for many torrents.
        assert_eq!(parse_range("bytes=-100", 1000), Some(Some((900, 999))));
        assert_eq!(parse_range("bytes=-5000", 1000), Some(Some((0, 999))));

        // Present but unsatisfiable → 416; a 200 would have ffmpeg decode from the wrong offset.
        assert_eq!(parse_range("bytes=1000-", 1000), Some(None));
        assert_eq!(parse_range("bytes=50-20", 1000), Some(None));
        assert_eq!(parse_range("bytes=-0", 1000), Some(None));

        // Not understood → None, served as the whole file.
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=0-10,20-30", 1000), None);
        assert_eq!(parse_range("bytes=abc-", 1000), None);
    }

    /// The identity the page reads back out of the URL (`parseTorrentUrl` in source.ts).
    #[test]
    fn urls_carry_the_identity() {
        let url = stream_url(51234, "abcdef", 3, "Season 1/Ep 3 [1080p].mkv");
        assert_eq!(
            url,
            "http://127.0.0.1:51234/t/abcdef/3/Ep%203%20%5B1080p%5D.mkv"
        );
        // The extension survives encoding — ffmpeg probes by it.
        assert!(url.ends_with(".mkv"));
    }

    /// Each byte of the UTF-8 is escaped, a slash inside a name never becomes a path separator, and the
    /// unreserved four stay as they are (RFC 3986), so the extension survives.
    #[test]
    fn names_are_escaped_byte_by_byte() {
        assert_eq!(urlencode("Брат 2.mkv"), "%D0%91%D1%80%D0%B0%D1%82%202.mkv");
        assert_eq!(urlencode("a/b?c#d&e"), "a%2Fb%3Fc%23d%26e");
        assert_eq!(urlencode("A-z_0.9~"), "A-z_0.9~");
        assert_eq!(urlencode("%20"), "%2520");
    }

    /// By the extension and in any case; an unknown one is octet-stream rather than a guess.
    #[test]
    fn mime_by_extension() {
        assert_eq!(mime_for("Film.MKV"), "video/x-matroska");
        assert_eq!(mime_for("a.b.mp4"), "video/mp4");
        assert_eq!(mime_for("clip.m2ts"), "video/mp2t");
        assert_eq!(mime_for("README"), "application/octet-stream");
        assert_eq!(mime_for("noext."), "application/octet-stream");
    }
}
