//! CoreML as a backend: the neural engine first, the GPU beside it (`engine.m` has the frameworks).

pub mod motion;

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::engine::{Backend, Look};
use crate::filter::{Config, Picture, Source, Surfaces};
use crate::pack::Model;
use crate::{mlpackage, onnx};

#[repr(C)]
struct CLook {
    w: c_int,
    h: c_int,
    matrix: c_int,
    full_range: c_int,
    chroma: c_int,
}

extern "C" {
    fn fpn_open(err: *mut c_char, n: c_int) -> *mut c_void;
    fn fpn_close(ctx: *mut c_void);
    fn fpn_compile(package: *const c_char, to: *const c_char, err: *mut c_char, n: c_int) -> c_int;
    fn fpn_load(ctx: *mut c_void, compiled: *const c_char, gpu: c_int, w: c_int, h: c_int, err: *mut c_char, n: c_int) -> *mut c_void;
    fn fpn_unload(net: *mut c_void);
    fn fpn_rehearse(net: *mut c_void, err: *mut c_char, n: c_int) -> c_int;
    fn fpn_run(net: *mut c_void, frame: *mut c_void, look: *const CLook, err: *mut c_char, n: c_int) -> *mut c_void;
    fn fpn_upload(format: c_int, w: c_int, h: c_int, full: c_int, planes: *const *const u8, stride: *const i64) -> *mut c_void;
    fn fpn_download(buffer: *mut c_void, w: c_int, h: c_int, to: *mut u8);
    fn fpn_retain(buffer: *mut c_void);
    fn fpn_release(buffer: *mut c_void);
    fn CVPixelBufferGetWidth(buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetHeight(buffer: *mut c_void) -> usize;
}

/// A `CVPixelBufferRef` of our own.
pub struct Buffer(*mut c_void);
unsafe impl Send for Buffer {}
// Read only once made.
unsafe impl Sync for Buffer {}

impl Buffer {
    /// The picture in memory, its 10 bits at the bottom of 16 and the colours apart, for `neural-lab`.
    pub fn yuv420p10(&self, w: usize, h: usize) -> Vec<u8> {
        let (has_w, has_h) = unsafe { (CVPixelBufferGetWidth(self.0), CVPixelBufferGetHeight(self.0)) };
        assert!(w <= has_w && h <= has_h, "{w}x{h} of a picture of {has_w}x{has_h}");
        let mut out = vec![0u8; w * h * 3];
        unsafe { fpn_download(self.0, w as c_int, h as c_int, out.as_mut_ptr()) };
        out
    }
}

impl Drop for Buffer {
    fn drop(&mut self) {
        unsafe { fpn_release(self.0) }
    }
}

pub struct CoreMl {
    ctx: *mut c_void,
    config: Config,
}
// The context is a device, a queue and two pipelines, all of which Metal allows on any thread.
unsafe impl Send for CoreMl {}
unsafe impl Sync for CoreMl {}

impl Drop for CoreMl {
    fn drop(&mut self) {
        unsafe { fpn_close(self.ctx) }
    }
}

pub struct Net(*mut c_void);

impl Drop for Net {
    fn drop(&mut self) {
        unsafe { fpn_unload(self.0) }
    }
}

fn with_error<T>(f: impl FnOnce(*mut c_char, c_int) -> Option<T>) -> Result<T, String> {
    let mut buf = [0 as c_char; 400];
    f(buf.as_mut_ptr(), buf.len() as c_int).ok_or_else(|| unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned())
}

fn c_path(p: &std::path::Path) -> Result<CString, String> {
    use std::os::unix::ffi::OsStrExt;
    CString::new(p.as_os_str().as_bytes()).map_err(|_| "a path with a zero in it".into())
}

/// How many compiled networks are kept: one for each network and picture size that was played.
const KEPT: usize = 12;

impl CoreMl {
    /// The network compiled for this size, made on the first use of the two. Both engines may ask at once.
    fn compiled(&self, model: Model, w: usize, h: usize) -> Result<PathBuf, String> {
        static ONE: Mutex<()> = Mutex::new(());
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let cache = &self.config.cache;
        let name = format!("{}-{w}x{h}", &model.file().sha256[..12]);
        let to = cache.join(format!("{name}.mlmodelc"));
        if to.is_dir() {
            return Ok(to);
        }
        let said = |e: std::io::Error| e.to_string();
        let net = onnx::parse(&self.config.read(model)?)?;
        if !w.is_multiple_of(net.multiple) || !h.is_multiple_of(net.multiple) {
            return Err("an odd size".into());
        }
        let package = cache.join(format!("{name}.mlpackage"));
        let _ = std::fs::remove_dir_all(&package);
        mlpackage::save(&net, w, h, &package).map_err(said)?;
        let made = with_error(|e, n| unsafe { (fpn_compile(c_path(&package).ok()?.as_ptr(), c_path(&to).ok()?.as_ptr(), e, n) == 1).then_some(()) });
        let _ = std::fs::remove_dir_all(&package);
        made?;
        self.tidy(&to);
        Ok(to)
    }

    fn tidy(&self, keep: &std::path::Path) {
        let Ok(dir) = std::fs::read_dir(&self.config.cache) else { return };
        let mut all: Vec<_> = dir
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "mlmodelc") && p != keep)
            .filter_map(|p| Some((std::fs::metadata(&p).ok()?.modified().ok()?, p)))
            .collect();
        all.sort();
        for (_, p) in all.iter().take(all.len().saturating_sub(KEPT - 1)) {
            let _ = std::fs::remove_dir_all(p);
        }
    }
}

/// The networks take an even size; the odd line of a picture is repeated, and cut off again after.
fn even(n: usize) -> usize {
    n.next_multiple_of(2)
}

impl Backend for CoreMl {
    type Frame = Buffer;
    type Picture = (Buffer, usize, usize);
    type Net = Net;

    fn engines(&self) -> usize {
        2
    }

    fn load(&self, model: Model, engine: usize, w: usize, h: usize) -> Result<Net, String> {
        let (w, h) = (even(w), even(h));
        let load = || {
            let made = self.compiled(model, w, h)?;
            let path = c_path(&made)?;
            let net = with_error(|e, n| {
                let p = unsafe { fpn_load(self.ctx, path.as_ptr(), c_int::from(engine == 1), w as c_int, h as c_int, e, n) };
                // Not `then_some`: that would make, and drop, a wrapper around nothing.
                (!p.is_null()).then(|| Net(p))
            });
            // One that was damaged since is made again.
            net.inspect_err(|_| drop(std::fs::remove_dir_all(&made)))
        };
        load().or_else(|_| load())
    }

    fn rehearse(&self, net: &mut Net) -> Result<(), String> {
        with_error(|e, n| unsafe { (fpn_rehearse(net.0, e, n) == 1).then_some(()) })
    }

    fn run(&self, net: &mut Net, frame: Buffer, look: &Look) -> Result<Self::Picture, String> {
        let l = CLook { w: look.w as c_int, h: look.h as c_int, matrix: look.matrix, full_range: c_int::from(look.full_range), chroma: look.chroma };
        with_error(|e, n| {
            let p = unsafe { fpn_run(net.0, frame.0, &l, e, n) };
            (!p.is_null()).then(|| (Buffer(p), look.w * 2, look.h * 2))
        })
    }
}

unsafe extern "C" fn free(opaque: *mut c_void) {
    fpn_release(opaque);
}

impl Surfaces for CoreMl {
    unsafe fn keep(&self, s: &Source) -> Option<Buffer> {
        let p = if s.kind == 1 {
            fpn_retain(s.handle);
            s.handle
        } else {
            fpn_upload(s.format, s.w, s.h, s.full_range, s.planes.as_ptr(), s.stride.as_ptr())
        };
        (!p.is_null()).then(|| Buffer(p))
    }

    fn give(&self, (buffer, w, h): Self::Picture) -> Picture {
        let p = buffer.0;
        std::mem::forget(buffer);
        Picture { handle: p, index: 0, w: w as c_int, h: h as c_int, free, opaque: p }
    }

    unsafe fn open(config: &Config, _: *mut c_void) -> Result<Arc<Self>, String> {
        std::fs::create_dir_all(&config.cache).map_err(|e| e.to_string())?;
        let ctx = with_error(|e, n| {
            let p = unsafe { fpn_open(e, n) };
            (!p.is_null()).then_some(p)
        })?;
        Ok(Arc::new(CoreMl { ctx, config: config.clone() }))
    }
}
