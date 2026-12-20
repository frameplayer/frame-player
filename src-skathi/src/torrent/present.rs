//! A torrent's file opened by FFmpeg where its bytes are present, and nowhere else.
//!
//! A file still downloading is at full length on disk with zeros where pieces have not arrived (`windows.rs`), so
//! FFmpeg is not given its path: it is given an `AVIOContext` of ours that reads the file only inside
//! `Present::spans`, every piece under them verified, and answers a read outside them with an error, never with
//! the zeros. Whatever the decoder wanted outside the windows makes that fingerprint fail (`refused`), and
//! nothing a container names is opened (`io_open` refuses every address).
use std::ffi::{c_char, c_int, c_void, CString};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use ffmpeg::ffi;
use ffmpeg_the_third as ffmpeg;

use super::windows::readable;
use super::Present;

const EPERM: c_int = 1;
const EIO: c_int = 5;
const AVIO_BUFFER: usize = 64 * 1024;

/// What a read was refused or failed: the decoder asked for a byte outside the windows, or the file gave less
/// than it should have (cut short since it was measured, an error of the disk). Either way no fingerprint.
#[derive(Default)]
pub(crate) struct Refused(AtomicBool);

impl Refused {
    pub(crate) fn any(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// What a [`Reader`] reads: the file on disk, or bytes held in memory ([`open_bytes`]).
trait Bytes: Read + Seek + Send {}
impl<T: Read + Seek + Send> Bytes for T {}

struct Reader {
    file: Box<dyn Bytes>,
    spans: Vec<(u64, u64)>,
    len: u64,
    pos: u64,
    refused: Arc<Refused>,
    over: Box<dyn Fn() -> bool + Send>,
}

impl Reader {
    fn read(&mut self, out: &mut [u8]) -> Result<usize, ()> {
        if self.pos >= self.len {
            return Ok(0);
        }
        let n = readable(&self.spans, self.pos, out.len());
        if n == 0 {
            self.refused.0.store(true, Ordering::SeqCst);
            return Err(());
        }
        // Nothing read inside a window before the length measured is a file cut short, not its end: a failure,
        // so that it is told from a file read to its last byte.
        let got = match self.file.seek(SeekFrom::Start(self.pos)).and_then(|_| self.file.read(&mut out[..n])) {
            Ok(got) if got > 0 => got,
            _ => {
                self.refused.0.store(true, Ordering::SeqCst);
                return Err(());
            }
        };
        self.pos += got as u64;
        Ok(got)
    }
}

/// The file opened and probed by FFmpeg, read only inside its windows.
pub(crate) struct Input {
    input: Option<ffmpeg::format::context::Input>,
    pb: *mut ffi::AVIOContext,
}

impl Input {
    pub(crate) fn get(&mut self) -> &mut ffmpeg::format::context::Input {
        self.input.as_mut().expect("open until dropped")
    }
}

impl Input {
    /// What the context reads through, and the context, which is to be dropped first: in this order, as two
    /// locals declared together are dropped last to first.
    pub(crate) fn split(mut self) -> (Keep, ffmpeg::format::context::Input) {
        let input = self.input.take().expect("open until dropped");
        (Keep(std::mem::replace(&mut self.pb, ptr::null_mut())), input)
    }
}

/// What a context taken by [`Input::split`] reads through.
pub(crate) struct Keep(*mut ffi::AVIOContext);

impl Drop for Keep {
    fn drop(&mut self) {
        // SAFETY: made by `open_reader`; its holder drops the context that reads it first.
        unsafe { close(self.0) }
    }
}

impl Drop for Input {
    fn drop(&mut self) {
        // FFmpeg first; the context it read is ours (`AVFMT_FLAG_CUSTOM_IO`) and is closed after it.
        self.input.take();
        // SAFETY: made by `open`, and nothing of FFmpeg's refers to it any more.
        unsafe { close(self.pb) }
    }
}

/// `present` opened by FFmpeg. `over` ends a reading (a deadline), as FFmpeg's interrupt does; `refused` is
/// set when anything outside the windows was asked for.
pub(crate) fn open(present: &Present, over: impl Fn() -> bool + Send + 'static) -> Result<(Input, Arc<Refused>), String> {
    let file = File::open(&present.path).map_err(|e| format!("open: {e}"))?;
    let refused = Arc::new(Refused::default());
    let reader = Reader { file: Box::new(file), spans: present.spans.clone(), len: present.len, pos: 0, refused: refused.clone(), over: Box::new(over) };
    Ok((open_reader(reader, &present.path)?, refused))
}

/// A whole file held in memory, opened by FFmpeg. `name` is for its probe by the extension, never opened.
pub(crate) fn open_bytes(bytes: Vec<u8>, name: &str) -> Result<Input, String> {
    let len = bytes.len() as u64;
    let file = Box::new(std::io::Cursor::new(bytes));
    open_reader(Reader { file, spans: vec![(0, len)], len, pos: 0, refused: Arc::default(), over: Box::new(|| false) }, name)
}

fn open_reader(reader: Reader, name: &str) -> Result<Input, String> {
    // The name, for FFmpeg to probe by its extension; never opened.
    let url = CString::new(name).map_err(|_| "a path with a zero byte".to_string())?;
    // SAFETY: the contexts are FFmpeg's, made and freed here and in `Input::drop`; the reader is owned by the AVIO
    // context, which outlives every callback given it.
    unsafe {
        let buffer = ffi::av_malloc(AVIO_BUFFER).cast::<u8>();
        if buffer.is_null() {
            return Err("FFmpeg's buffer could not be made".into());
        }
        let opaque = Box::into_raw(Box::new(reader)).cast::<c_void>();
        let pb = ffi::avio_alloc_context(buffer, AVIO_BUFFER as c_int, 0, opaque, Some(read_packet), None, Some(seek));
        if pb.is_null() {
            ffi::av_free(buffer.cast());
            drop(Box::from_raw(opaque.cast::<Reader>()));
            return Err("FFmpeg's reader could not be made".into());
        }
        (*pb).seekable = ffi::AVIO_SEEKABLE_NORMAL as c_int;
        let mut ps = ffi::avformat_alloc_context();
        if ps.is_null() {
            close(pb);
            return Err("FFmpeg's context could not be made".into());
        }
        (*ps).pb = pb;
        (*ps).flags |= ffi::AVFMT_FLAG_CUSTOM_IO as c_int;
        (*ps).io_open = Some(io_open);
        (*ps).interrupt_callback = ffi::AVIOInterruptCB { callback: Some(interrupted), opaque };
        let opened = ffi::avformat_open_input(&mut ps, url.as_ptr(), ptr::null(), ptr::null_mut());
        if opened < 0 {
            close(pb);
            return Err(format!("open: {}", ffmpeg::Error::from(opened)));
        }
        let input = Input { input: Some(ffmpeg::format::context::Input::wrap(ps)), pb };
        let found = ffi::avformat_find_stream_info(ps, ptr::null_mut());
        if found < 0 {
            return Err(format!("probe: {}", ffmpeg::Error::from(found)));
        }
        Ok(input)
    }
}

unsafe fn close(mut pb: *mut ffi::AVIOContext) {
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
        Err(()) => ffi::AVERROR(EIO),
    }
}

unsafe extern "C" fn seek(opaque: *mut c_void, offset: i64, whence: c_int) -> i64 {
    let reader = &mut *opaque.cast::<Reader>();
    let len = i64::try_from(reader.len).unwrap_or(i64::MAX);
    if whence & ffi::AVSEEK_SIZE as c_int != 0 {
        return len;
    }
    let to = match whence & !(ffi::AVSEEK_FORCE as c_int) {
        0 => offset,
        1 => i64::try_from(reader.pos).unwrap_or(i64::MAX).saturating_add(offset),
        2 => len.saturating_add(offset),
        _ => return -1,
    };
    // A seek reads nothing: where it lands is judged by the read after it.
    match u64::try_from(to) {
        Ok(to) => {
            reader.pos = to;
            to as i64
        }
        Err(_) => -1,
    }
}

unsafe extern "C" fn interrupted(opaque: *mut c_void) -> c_int {
    c_int::from((*(*opaque.cast::<Reader>()).over)())
}

/// Nothing a file names is opened.
unsafe extern "C" fn io_open(_s: *mut ffi::AVFormatContext, _pb: *mut *mut ffi::AVIOContext, _url: *const c_char, _flags: c_int, _options: *mut *mut ffi::AVDictionary) -> c_int {
    ffi::AVERROR(EPERM)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reader(bytes: &[u8], spans: Vec<(u64, u64)>) -> (Reader, Arc<Refused>, tempfile_path::Path) {
        let path = tempfile_path::Path::new(bytes);
        let refused = Arc::new(Refused::default());
        let r = Reader { file: Box::new(File::open(&path.0).unwrap()), spans, len: bytes.len() as u64, pos: 0, refused: refused.clone(), over: Box::new(|| false) };
        (r, refused, path)
    }

    mod tempfile_path {
        pub struct Path(pub std::path::PathBuf);
        impl Path {
            pub fn new(bytes: &[u8]) -> Path {
                static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
                let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let p = std::env::temp_dir().join(format!("fp-present-{}-{n}", std::process::id()));
                std::fs::write(&p, bytes).unwrap();
                Path(p)
            }
        }
        impl Drop for Path {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(&self.0);
            }
        }
    }

    #[test]
    fn a_hole_is_refused_not_read_as_zeros() {
        let bytes: Vec<u8> = (0..100u8).collect();
        let (mut r, refused, _file) = reader(&bytes, vec![(0, 10), (90, 100)]);
        let mut buf = [0u8; 16];
        assert_eq!(r.read(&mut buf), Ok(10), "cut at the window's end");
        assert_eq!(&buf[..10], &bytes[..10]);
        assert!(!refused.any());
        assert_eq!(r.read(&mut buf), Err(()), "the hole after it");
        assert!(refused.any());

        let (mut r, refused, _file) = reader(&bytes, vec![(0, 10), (90, 100)]);
        r.pos = 92;
        assert_eq!(r.read(&mut buf), Ok(8));
        assert_eq!(&buf[..8], &bytes[92..]);
        assert_eq!(r.read(&mut buf), Ok(0), "the end of the file is its end, not a refusal");
        assert!(!refused.any());
    }
}
