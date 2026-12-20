//! A plugin's film read in parts by FFmpeg, for what the Skip button needs: the sound of its first minutes
//! and of its last (`intro.rs`), never the whole of it.
//!
//! **FFmpeg never reaches the network itself.** It is given an `AVIOContext` of ours for the film and an
//! `io_open` of ours for everything the film names (a playlist's segments, its renditions), and both read
//! through the gate (`gate::fetch_part`): every hop asked of the plugin's record before it is made, the plugin's
//! headers and its own cookies, the addresses it may reach and nothing else, the viewer's accepted certificates
//! held. Anything that is not `http:` or `https:` is refused at `io_open`, so FFmpeg's own protocols (a file, a
//! pipe, `crypto+`) are never asked. An encrypted playlist is therefore not read, and has no detection.
//!
//! **Bounded**: a reading has a byte budget for everything it fetches (`Limits::bytes`) and a deadline; either
//! ends it as FFmpeg's interrupt does, and a fingerprint of part of a window is never kept (`intro.rs` treats a
//! read cut short as no fingerprint).
//!
//! **Only the windows.** A server that answers ranges is read where FFmpeg seeks, in parts of `CHUNK`; one
//! that does not is read whole only up to `WHOLE_LIMIT` (a playlist, a segment), so a plain file from such a
//! server has no detection. A segmented stream fetches only the segments FFmpeg asks for, and the picture's
//! renditions are left out (`intro.rs` discards every stream but the sound before reading).
//!
//! The reading runs on a thread that may block (a worker of the host's, the network runtime's blocking pool);
//! each part waits on the network runtime (`net_runtime::block_on`).
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use ffmpeg::ffi;
use ffmpeg_the_third as ffmpeg;

use super::gate::{self, Grants, Jar};

/// One request of a film read in parts.
pub(crate) const CHUNK: u64 = 2 * 1024 * 1024;
/// The most taken of a server that answers no range: a playlist, a segment, a key.
pub(crate) const WHOLE_LIMIT: usize = 48 * 1024 * 1024;
/// The C library's numbers, the same on both systems (POSIX and the Windows CRT).
const EPERM: c_int = 1;
const EIO: c_int = 5;
const ENOMEM: c_int = 12;
/// FFmpeg's buffer for one opened address.
const AVIO_BUFFER: usize = 64 * 1024;

/// A plugin's film as the page names it: whose, under which reference (`plugin://…`, what a fingerprint is
/// kept under), at which address now, with the plugin's headers. The address is never kept here.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct Film {
    pub plugin: String,
    pub reference: String,
    pub address: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
}

/// `Reading::failure` when the reading itself ended it.
const OUT_OF_TIME: &str = "out of time";
const OVER_BUDGET: &str = "over its budget";

/// How much one reading may fetch, and until when.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Limits {
    pub bytes: u64,
    pub deadline: Instant,
}

/// What every address of one reading shares: where it may go, what it may spend.
pub(crate) struct Reading {
    grants: Grants,
    jar: Jar,
    plugin: String,
    /// The film's own address: what its credentials are for (`gate::fetch_part`).
    film: String,
    headers: Vec<(String, String)>,
    limits: Limits,
    spent: AtomicU64,
    /// Why the reading stopped, when something it read failed: FFmpeg's own error says less.
    pub failure: std::sync::Mutex<Option<String>>,
}

impl Reading {
    pub(crate) fn new(grants: Grants, jar: Jar, film: &Film, limits: Limits) -> Arc<Reading> {
        Arc::new(Reading {
            grants,
            jar,
            plugin: film.plugin.clone(),
            film: film.address.clone(),
            headers: film.headers.clone(),
            limits,
            spent: AtomicU64::new(0),
            failure: std::sync::Mutex::new(None),
        })
    }

    /// Ended by its deadline or its budget, whichever read was the first to be refused for it. A reading that came
    /// to its end with the budget spent to the last byte did not.
    pub(crate) fn ran_out(&self) -> bool {
        self.over() || self.failure.lock().unwrap_or_else(|e| e.into_inner()).as_deref().is_some_and(|why| why == OUT_OF_TIME || why == OVER_BUDGET)
    }

    /// Past its deadline or its budget: FFmpeg's interrupt asks this.
    pub(crate) fn over(&self) -> bool {
        Instant::now() >= self.limits.deadline || self.spent.load(Ordering::Relaxed) > self.limits.bytes
    }

    pub(crate) fn spent(&self) -> u64 {
        self.spent.load(Ordering::Relaxed)
    }

    fn fail(&self, why: String) -> String {
        let mut failure = self.failure.lock().unwrap_or_else(|e| e.into_inner());
        failure.get_or_insert_with(|| why.clone());
        why
    }

    fn part(&self, address: &str, from: u64, len: u64) -> Result<gate::Part, String> {
        // A reading that failed keeps no fingerprint (`intro.rs`): nothing more is fetched for it, so a failed
        // body, whose bytes are not counted, is not followed by requests that spend the budget again.
        if let Some(why) = self.failure.lock().unwrap_or_else(|e| e.into_inner()).clone() {
            return Err(why);
        }
        if self.over() {
            return Err(self.fail(if Instant::now() >= self.limits.deadline { OUT_OF_TIME.into() } else { OVER_BUDGET.into() }));
        }
        // No request asks for more than the budget has left: a part, or the whole of a server without ranges.
        let budget = self.limits.bytes.saturating_sub(self.spent.load(Ordering::Relaxed));
        if budget == 0 {
            return Err(self.fail(OVER_BUDGET.into()));
        }
        let len = if len == 0 { 0 } else { len.min(budget) };
        let whole = WHOLE_LIMIT.min(usize::try_from(budget).unwrap_or(usize::MAX));
        let left = self.limits.deadline.saturating_duration_since(Instant::now());
        let fetch = gate::fetch_part(&self.grants, &self.plugin, gate::Given { film: &self.film, headers: &self.headers }, address, (from, len), whole, self.jar);
        let part = crate::net_runtime::block_on(async { tokio::time::timeout(left, fetch).await })
            .map_err(|_| self.fail(OUT_OF_TIME.into()))?
            .map_err(|e| {
                // A segment this reading would have taken with more of its budget left: the budget ended it.
                let short = whole < WHOLE_LIMIT && e.contains(gate::NO_PARTS);
                self.fail(if short { OVER_BUDGET.into() } else { e })
            })?;
        let spent = self.spent.fetch_add(part.bytes.len() as u64, Ordering::Relaxed) + part.bytes.len() as u64;
        if spent > self.limits.bytes {
            return Err(self.fail(OVER_BUDGET.into()));
        }
        Ok(part)
    }
}

/// One address read in parts: the film, or one thing it names.
pub(crate) struct Reader {
    reading: Arc<Reading>,
    /// Where the next part is asked: the address after the first answer's redirects, checked again at each part.
    url: String,
    pos: u64,
    /// The whole length, when known.
    pub total: Option<u64>,
    /// The server answers ranges; otherwise `buf` is the whole of it from 0.
    pub ranged: bool,
    /// What the first answer said tells this content from another (`ETag`, `Last-Modified`).
    pub stamp: String,
    buf: Vec<u8>,
    buf_at: u64,
}

impl Reader {
    /// Opened by its first part.
    pub(crate) fn open(reading: Arc<Reading>, address: &str) -> Result<Reader, String> {
        let first = reading.part(address, 0, CHUNK)?;
        Ok(Reader {
            url: first.url.to_string(),
            pos: 0,
            total: first.total,
            ranged: first.ranged,
            stamp: first.stamp,
            buf: first.bytes,
            buf_at: 0,
            reading,
        })
    }

    fn at_end(&self, at: u64) -> bool {
        self.total.is_some_and(|total| at >= total) || (!self.ranged && at >= self.buf.len() as u64)
    }

    /// Reads at the current place; 0 at the end.
    pub(crate) fn read(&mut self, out: &mut [u8]) -> Result<usize, String> {
        if out.is_empty() || self.at_end(self.pos) {
            return Ok(0);
        }
        let inside = self.pos >= self.buf_at && self.pos < self.buf_at + self.buf.len() as u64;
        if !inside {
            if !self.ranged {
                return Ok(0);
            }
            let part = self.reading.part(&self.url, self.pos, CHUNK)?;
            if !part.ranged {
                // A server that gave a range once and not now: what it sends is not the part asked for.
                return Err(self.reading.fail("the server stopped giving parts".into()));
            }
            // Another representation under the same address (a new upload, another server behind it): its
            // bytes are not the rest of the first one's, and a fingerprint of both would be kept under the first.
            if part.stamp != self.stamp || matches!((self.total, part.total), (Some(a), Some(b)) if a != b) {
                return Err(self.reading.fail("the film changed while it was read".into()));
            }
            if part.bytes.is_empty() {
                return Ok(0);
            }
            self.total = self.total.or(part.total);
            self.buf = part.bytes;
            self.buf_at = self.pos;
        }
        let from = usize::try_from(self.pos - self.buf_at).unwrap_or(usize::MAX);
        let n = out.len().min(self.buf.len() - from);
        out[..n].copy_from_slice(&self.buf[from..from + n]);
        self.pos += n as u64;
        Ok(n)
    }

    /// Moves to `to`; nothing is fetched until it is read.
    pub(crate) fn seek(&mut self, to: u64) -> Result<u64, String> {
        if !self.ranged && to > self.buf.len() as u64 {
            return Err("past the end of what the server gave".into());
        }
        self.pos = to;
        Ok(to)
    }

    /// The whole length, when known: what FFmpeg's `AVSEEK_SIZE` asks.
    pub(crate) fn size(&self) -> Option<u64> {
        self.total.or_else(|| (!self.ranged).then_some(self.buf.len() as u64))
    }
}

// ---- FFmpeg's side ----

/// What FFmpeg's callbacks of one input are given.
struct Io {
    reading: Arc<Reading>,
}

/// A plugin's film opened by FFmpeg, every byte of it through the gate.
pub(crate) struct Input {
    input: Option<ffmpeg::format::context::Input>,
    main: *mut ffi::AVIOContext,
    io: *mut Io,
}

impl Input {
    pub(crate) fn get(&mut self) -> &mut ffmpeg::format::context::Input {
        self.input.as_mut().expect("open until dropped")
    }
}

impl Drop for Input {
    fn drop(&mut self) {
        // FFmpeg first: it closes what the film named through `io_close2`, and leaves the film's own context,
        // which is ours (`AVFMT_FLAG_CUSTOM_IO`), to be closed after it.
        self.input.take();
        // SAFETY: both were made by `open` and nothing of FFmpeg's refers to them any more.
        unsafe {
            close_avio(self.main);
            drop(Box::from_raw(self.io));
        }
    }
}

/// The film at `film.address`, opened and probed by FFmpeg through the gate. `reading` bounds it.
pub(crate) fn open(film: &Film, reading: Arc<Reading>) -> Result<(Input, Reader), String> {
    let reader = Reader::open(reading.clone(), &film.address)?;
    let probe = Reader { reading: reading.clone(), url: reader.url.clone(), pos: 0, total: reader.total, ranged: reader.ranged, stamp: reader.stamp.clone(), buf: reader.buf.clone(), buf_at: 0 };
    let url = CString::new(film.address.as_str()).map_err(|_| "an address with a zero byte".to_string())?;
    // SAFETY: the context and the AVIO contexts are FFmpeg's, made and freed here and in `Input::drop`; the
    // `Io` box outlives every callback that is given it, since it is freed only after the context is.
    unsafe {
        let io = Box::into_raw(Box::new(Io { reading: reading.clone() }));
        let main = avio_for(probe);
        if main.is_null() {
            drop(Box::from_raw(io));
            return Err("FFmpeg's reader could not be made".into());
        }
        let mut ps = ffi::avformat_alloc_context();
        if ps.is_null() {
            close_avio(main);
            drop(Box::from_raw(io));
            return Err("FFmpeg's context could not be made".into());
        }
        (*ps).pb = main;
        (*ps).flags |= ffi::AVFMT_FLAG_CUSTOM_IO as c_int;
        (*ps).opaque = io.cast();
        (*ps).io_open = Some(io_open);
        (*ps).io_close2 = Some(io_close2);
        (*ps).interrupt_callback = ffi::AVIOInterruptCB { callback: Some(interrupted), opaque: io.cast() };
        let mut options: *mut ffi::AVDictionary = ptr::null_mut();
        // A segmented stream asks its next segment of the connection of the last, which is FFmpeg's own and not
        // ours: one connection a segment, each through `io_open`.
        for (key, value) in [(c"http_persistent", c"0"), (c"http_multiple", c"0")] {
            ffi::av_dict_set(&mut options, key.as_ptr(), value.as_ptr(), 0);
        }
        let opened = ffi::avformat_open_input(&mut ps, url.as_ptr(), ptr::null(), &mut options);
        ffi::av_dict_free(&mut options);
        if opened < 0 {
            // FFmpeg freed its context and left ours.
            close_avio(main);
            drop(Box::from_raw(io));
            return Err(reading.failure.lock().ok().and_then(|f| f.clone()).unwrap_or_else(|| format!("open: {}", ffmpeg::Error::from(opened))));
        }
        let input = Input { input: Some(ffmpeg::format::context::Input::wrap(ps)), main, io };
        let found = ffi::avformat_find_stream_info(ps, ptr::null_mut());
        if found < 0 {
            return Err(reading.failure.lock().ok().and_then(|f| f.clone()).unwrap_or_else(|| format!("probe: {}", ffmpeg::Error::from(found))));
        }
        Ok((input, reader))
    }
}

/// An AVIO context reading `reader`, which it then owns (freed by `close_avio`).
unsafe fn avio_for(reader: Reader) -> *mut ffi::AVIOContext {
    let seekable = reader.ranged || reader.size().is_some();
    let buffer = ffi::av_malloc(AVIO_BUFFER).cast::<u8>();
    if buffer.is_null() {
        return ptr::null_mut();
    }
    let opaque = Box::into_raw(Box::new(reader)).cast::<c_void>();
    let pb = ffi::avio_alloc_context(buffer, AVIO_BUFFER as c_int, 0, opaque, Some(read_packet), None, Some(seek));
    if pb.is_null() {
        ffi::av_free(buffer.cast());
        drop(Box::from_raw(opaque.cast::<Reader>()));
        return ptr::null_mut();
    }
    (*pb).seekable = if seekable { ffi::AVIO_SEEKABLE_NORMAL as c_int } else { 0 };
    pb
}

/// Frees an AVIO context of `avio_for` and its reader.
unsafe fn close_avio(mut pb: *mut ffi::AVIOContext) {
    if pb.is_null() {
        return;
    }
    let reader = (*pb).opaque.cast::<Reader>();
    if !reader.is_null() {
        drop(Box::from_raw(reader));
    }
    ffi::av_freep(ptr::addr_of_mut!((*pb).buffer).cast());
    ffi::avio_context_free(&mut pb);
}

unsafe extern "C" fn read_packet(opaque: *mut c_void, buf: *mut u8, size: c_int) -> c_int {
    let reader = &mut *opaque.cast::<Reader>();
    let out = std::slice::from_raw_parts_mut(buf, usize::try_from(size).unwrap_or(0));
    match reader.read(out) {
        Ok(0) => ffi::AVERROR_EOF,
        Ok(n) => c_int::try_from(n).unwrap_or(c_int::MAX),
        Err(_) => ffi::AVERROR(EIO),
    }
}

unsafe extern "C" fn seek(opaque: *mut c_void, offset: i64, whence: c_int) -> i64 {
    let reader = &mut *opaque.cast::<Reader>();
    let size = reader.size();
    if whence & ffi::AVSEEK_SIZE as c_int != 0 {
        return size.map_or(-1, |s| i64::try_from(s).unwrap_or(i64::MAX));
    }
    let to = match whence & !(ffi::AVSEEK_FORCE as c_int) {
        0 => offset,
        1 => i64::try_from(reader.pos).unwrap_or(i64::MAX).saturating_add(offset),
        2 => match size {
            Some(s) => i64::try_from(s).unwrap_or(i64::MAX).saturating_add(offset),
            None => return -1,
        },
        _ => return -1,
    };
    match u64::try_from(to).ok().map(|to| reader.seek(to)) {
        Some(Ok(at)) => i64::try_from(at).unwrap_or(-1),
        _ => -1,
    }
}

unsafe extern "C" fn interrupted(opaque: *mut c_void) -> c_int {
    c_int::from((*opaque.cast::<Io>()).reading.over())
}

/// What the film names (a playlist's segments and renditions, a reference in a container), through the gate.
/// Only `http:` and `https:`, only for reading: FFmpeg's own protocols are never asked.
unsafe extern "C" fn io_open(s: *mut ffi::AVFormatContext, pb: *mut *mut ffi::AVIOContext, url: *const c_char, flags: c_int, _options: *mut *mut ffi::AVDictionary) -> c_int {
    let io = &*(*s).opaque.cast::<Io>();
    let Ok(address) = CStr::from_ptr(url).to_str() else { return ffi::AVERROR(EPERM) };
    let scheme_ok = address.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("http://")) || address.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://"));
    if !scheme_ok || flags & ffi::AVIO_FLAG_WRITE as c_int != 0 {
        io.reading.fail("the film names something that is not an address on the web".into());
        return ffi::AVERROR(EPERM);
    }
    match Reader::open(io.reading.clone(), address) {
        Ok(reader) => {
            let made = avio_for(reader);
            if made.is_null() {
                return ffi::AVERROR(ENOMEM);
            }
            *pb = made;
            0
        }
        Err(_) => ffi::AVERROR(EIO),
    }
}

unsafe extern "C" fn io_close2(_s: *mut ffi::AVFormatContext, pb: *mut ffi::AVIOContext) -> c_int {
    close_avio(pb);
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::access::Access;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A server on the loopback that answers ranges of `body` at `/film`, and whatever `more` says elsewhere.
    fn server(body: Vec<u8>, more: impl Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'static) -> (String, Arc<AtomicU64>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(AtomicU64::new(0));
        let (count, body, more) = (asked.clone(), Arc::new(body), Arc::new(more));
        crate::net_runtime::spawn(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            while let Ok((mut stream, _)) = listener.accept().await {
                let (count, body, more) = (count.clone(), body.clone(), more.clone());
                tokio::spawn(async move {
                    let mut head = vec![0; 8192];
                    let n = stream.read(&mut head).await.unwrap_or(0);
                    let head = String::from_utf8_lossy(&head[..n]).to_string();
                    count.fetch_add(1, Ordering::SeqCst);
                    let path = head.split(' ').nth(1).unwrap_or("").to_string();
                    let range = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("range: bytes=").map(str::to_string));
                    let answer = if let Some(answer) = more(&head) {
                        answer
                    } else if path.starts_with("/film") {
                        let (from, to) = range
                            .and_then(|r| r.split_once('-').map(|(a, b)| (a.trim().parse::<usize>().unwrap(), b.trim().parse::<usize>().unwrap())))
                            .unwrap_or((0, body.len() - 1));
                        let to = to.min(body.len() - 1);
                        let part = &body[from..=to];
                        [format!("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {from}-{to}/{}\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len(), part.len()).into_bytes(), part.to_vec()].concat()
                    } else {
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()
                    };
                    let _ = stream.write_all(&answer).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        (origin, asked)
    }

    fn reading(origins: &[&str], bytes: u64) -> (Arc<Reading>, Film) {
        let access = Access { origins: origins.iter().map(|o| o.to_string()).collect(), ..Access::default() };
        let grants: Grants = Arc::new(move || Ok(access.clone()));
        let film = Film { plugin: "org.example.remote".into(), reference: "plugin://org.example.remote/_/k".into(), address: String::new(), headers: vec![("x-key".into(), "secret".into())] };
        let limits = Limits { bytes, deadline: Instant::now() + Duration::from_secs(20) };
        (Reading::new(grants, |_, _| None, &film, limits), film)
    }

    #[test]
    fn a_film_is_read_in_the_parts_asked_for() {
        let body: Vec<u8> = (0..(CHUNK as usize * 3 + 1000)).map(|i| (i % 251) as u8).collect();
        let (origin, asked) = server(body.clone(), |_| None);
        let (reading, _) = reading(&[&origin], u64::MAX);
        let mut r = Reader::open(reading.clone(), &format!("{origin}/film")).unwrap();
        assert_eq!((r.total, r.ranged, r.stamp.as_str()), (Some(body.len() as u64), true, "\"v1\""));
        // Near the end, without the parts between.
        let at = CHUNK * 3;
        r.seek(at).unwrap();
        let mut out = vec![0; 500];
        assert_eq!(r.read(&mut out).unwrap(), 500);
        assert_eq!(&out[..], &body[at as usize..at as usize + 500]);
        assert_eq!(asked.load(Ordering::SeqCst), 2, "the first part and the last, nothing between");
        assert!(reading.spent() < CHUNK * 2 + 2000);
        r.seek(body.len() as u64).unwrap();
        assert_eq!(r.read(&mut out).unwrap(), 0, "the end");
    }

    #[test]
    fn a_reading_ends_at_its_budget() {
        let body = vec![7u8; CHUNK as usize * 4];
        let (origin, _) = server(body, |_| None);
        let (reading, _) = reading(&[&origin], CHUNK + 10);
        let mut r = Reader::open(reading.clone(), &format!("{origin}/film")).unwrap();
        r.seek(CHUNK * 2).unwrap();
        // No request asks past the budget: what is left of it is fetched, and nothing after.
        let mut out = vec![0; 64];
        assert_eq!(r.read(&mut out).unwrap(), 10);
        assert_eq!(reading.spent(), CHUNK + 10);
        r.seek(CHUNK * 3).unwrap();
        assert!(r.read(&mut out).unwrap_err().contains("budget"));
        assert!(reading.failure.lock().unwrap().is_some(), "a reading cut by its budget keeps no fingerprint");
    }

    #[test]
    fn a_film_that_changes_while_it_is_read_is_no_film() {
        let body = vec![3u8; CHUNK as usize * 3];
        // The first part says one representation, every later one another.
        let first = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let (origin, _) = server(Vec::new(), move |head| {
            if head.split(' ').nth(1)? != "/swapped" {
                return None;
            }
            let (from, tag) = if first.swap(false, Ordering::SeqCst) { (0, "v1") } else { (CHUNK, "v2") };
            let part = &body[from as usize..(from + CHUNK) as usize];
            let head = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {from}-{}/{}\r\nETag: \"{tag}\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                from + CHUNK - 1,
                body.len(),
                part.len()
            );
            Some([head.into_bytes(), part.to_vec()].concat())
        });
        let (reading, _) = reading(&[&origin], u64::MAX);
        let mut r = Reader::open(reading.clone(), &format!("{origin}/swapped")).unwrap();
        assert_eq!(r.stamp, "\"v1\"");
        r.seek(CHUNK).unwrap();
        let mut out = vec![0; 16];
        assert!(r.read(&mut out).unwrap_err().contains("changed"));
        assert!(reading.failure.lock().unwrap().is_some());
        // And nothing more is fetched for it.
        r.seek(CHUNK * 2).unwrap();
        assert!(r.read(&mut out).unwrap_err().contains("changed"));
    }

    #[test]
    fn a_film_is_followed_only_where_the_plugin_may_go() {
        let (elsewhere, elsewhere_asked) = server(vec![1; 10], |_| None);
        let to = elsewhere.clone();
        let (origin, _) = server(vec![2; 10], move |head| {
            let path = head.split(' ').nth(1)?;
            match path {
                "/away" => Some(format!("HTTP/1.1 302 Found\r\nLocation: {to}/film\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").into_bytes()),
                "/file" => Some(b"HTTP/1.1 302 Found\r\nLocation: file:///etc/hosts\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()),
                "/round" => Some(b"HTTP/1.1 302 Found\r\nLocation: /round\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()),
                "/keyed" if !head.to_ascii_lowercase().contains("x-key: secret") => Some(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()),
                "/keyed" => Some(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc".to_vec()),
                "/huge" => Some(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", WHOLE_LIMIT + 1).into_bytes()),
                _ => None,
            }
        });
        // A reading that failed asks nothing more, so each attempt is a reading of its own.
        let fresh = || self::reading(&[&origin], u64::MAX).0;
        for path in ["/away", "/file", "/round", "/huge"] {
            let why = Reader::open(fresh(), &format!("{origin}{path}")).err().expect(path);
            assert!(!why.contains("://"), "{why}: no address in it");
        }
        assert_eq!(elsewhere_asked.load(Ordering::SeqCst), 0, "the server it was led to was never asked");
        assert!(Reader::open(fresh(), &format!("{elsewhere}/film")).is_err(), "nor asked directly");
        // The plugin's headers go with it; a server that gives no range is taken whole when small.
        let r = Reader::open(fresh(), &format!("{origin}/keyed")).unwrap();
        assert_eq!((r.ranged, r.size()), (false, Some(3)));
        // And once allowed there, it goes.
        let (both, _) = self::reading(&[&origin, &elsewhere], u64::MAX);
        assert!(Reader::open(both, &format!("{origin}/away")).is_ok());
    }

    #[test]
    fn a_reading_refused_for_its_budget_ran_out_and_one_that_ended_on_it_did_not() {
        let (origin, _) = server(vec![7; CHUNK as usize * 2], |_| None);
        let (reading, _) = reading(&[&origin], CHUNK);
        let mut r = Reader::open(reading.clone(), &format!("{origin}/film")).unwrap();
        assert!(!reading.ran_out(), "spent to the last byte, and nothing refused");
        r.seek(CHUNK).unwrap();
        assert!(r.read(&mut [0; 16]).is_err());
        assert!(reading.ran_out());
    }

    #[test]
    fn a_whole_segment_larger_than_what_is_left_ran_out_of_the_budget() {
        let (origin, _) = server(Vec::new(), |head| {
            (head.split(' ').nth(1)? == "/segment").then(|| [b"HTTP/1.1 200 OK\r\nContent-Length: 600\r\nConnection: close\r\n\r\n".to_vec(), vec![7; 600]].concat())
        });
        let (reading, _) = reading(&[&origin], 1000);
        assert!(Reader::open(reading.clone(), &format!("{origin}/segment")).is_ok());
        assert!(Reader::open(reading.clone(), &format!("{origin}/segment")).is_err());
        assert!(reading.ran_out());
    }

    /// A playlist of one segment at `segment`, served at `/list.m3u8` by a server of its own.
    fn listing(segments: &[String]) -> String {
        let lines: String = segments.iter().map(|s| format!("#EXTINF:10,\n{s}\n")).collect();
        let list = format!("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n{lines}#EXT-X-ENDLIST\n");
        let (origin, _) = server(Vec::new(), move |head| {
            (head.split(' ').nth(1)? == "/list.m3u8").then(|| [format!("HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", list.len()).into_bytes(), list.clone().into_bytes()].concat())
        });
        origin
    }

    fn read_all(film: &Film, reading: Arc<Reading>) {
        crate::thumbs::init();
        if let Ok((mut input, _)) = open(film, reading) {
            for item in input.get().packets() {
                if item.is_err() {
                    break;
                }
            }
        }
    }

    #[test]
    fn ffmpeg_opens_nothing_but_an_address_the_plugin_may_reach() {
        // A playlist naming a segment on a server the plugin may not reach, and one by FFmpeg's own protocol:
        // neither is fetched.
        let (elsewhere, elsewhere_asked) = server(vec![0x47; 188 * 50], |_| None);
        let origin = listing(&[format!("{elsewhere}/film.ts")]);
        let (reading, mut film) = reading(&[&origin], 64 * 1024 * 1024);
        film.address = format!("{origin}/list.m3u8");
        read_all(&film, reading.clone());
        assert_eq!(elsewhere_asked.load(Ordering::SeqCst), 0, "a segment off the plugin's addresses was never asked");
        assert!(reading.failure.lock().unwrap().as_deref().is_some_and(|why| why.contains("not an address this plugin may reach")));
        let local = listing(&["file:///etc/hosts.ts".into()]);
        let (reading, mut film_local) = self::reading(&[&local], 64 * 1024 * 1024);
        film_local.address = format!("{local}/list.m3u8");
        read_all(&film_local, reading.clone());
        assert!(reading.failure.lock().unwrap().as_deref().is_some_and(|why| why.contains("not an address on the web")), "{:?}", reading.failure.lock().unwrap());
        // The same playlist with that server allowed: its segment is fetched, through the gate.
        let (allowed, _) = self::reading(&[&origin, &elsewhere], 64 * 1024 * 1024);
        read_all(&film, allowed);
        assert!(elsewhere_asked.load(Ordering::SeqCst) > 0, "the segment is read through io_open once allowed");
    }
}
