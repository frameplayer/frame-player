//! Metal for the motion network and the frames between (`motion.m`, `motion.metal`).

use std::ffi::{c_char, c_float, c_int, c_void, CString};
use std::sync::Arc;

use super::{fpn_retain, fpn_upload, with_error, Buffer, CLook};
use crate::engine::Look;
use crate::filter::{Picture, Source};
use crate::motion::filter::Surfaces;
use crate::motion::engine::{Mover, Verdict};
use crate::motion::net::{self, SCALES};
use crate::onnx::{Net, Op};

const SHADER: &str = include_str!("motion.metal");

#[repr(C)]
struct Step {
    kind: c_int,
    x: c_int,
    y: c_int,
    from: c_int,
    to: c_int,
    weight: *const u16,
    bias: *const u16,
}

#[repr(C)]
struct Chain {
    steps: *const Step,
    n: c_int,
    channels: c_int,
    scale: c_int,
}

#[repr(C)]
#[derive(Default)]
struct Said {
    blocks: u32,
    moved: u32,
    apart: u32,
    a: [u32; 32],
    b: [u32; 32],
}

extern "C" {
    fn fpm_open(source: *const c_char, err: *mut c_char, n: c_int) -> *mut c_void;
    fn fpm_load(ctx: *mut c_void, chains: *const Chain, w: c_int, h: c_int, err: *mut c_char, n: c_int) -> *mut c_void;
    fn fpm_see(net: *mut c_void, frame: *mut c_void, look: *const CLook, vw: c_int, vh: c_int, err: *mut c_char, n: c_int) -> *mut c_void;
    fn fpm_motion(net: *mut c_void, a: *mut c_void, b: *mut c_void, said: *mut Said, err: *mut c_char, n: c_int) -> *mut c_void;
    fn fpm_move(net: *mut c_void, a: *mut c_void, b: *mut c_void, motion: *mut c_void, look: *const CLook, t: c_float, err: *mut c_char, n: c_int) -> *mut c_void;
    fn fpm_read(net: *mut c_void, motion: *mut c_void, to: *mut f32);
    fn fpm_release(p: *mut c_void);
}

/// Something of `motion.m`'s.
pub struct Thing(*mut c_void);
// Metal's buffers, textures and queues may be used on any thread; a net's own memory is used by one at a time.
unsafe impl Send for Thing {}
unsafe impl Sync for Thing {}

impl Drop for Thing {
    fn drop(&mut self) {
        unsafe { fpm_release(self.0) }
    }
}

fn thing(f: impl FnOnce(*mut c_char, c_int) -> *mut c_void) -> Result<Thing, String> {
    with_error(|e, n| {
        let p = f(e, n);
        (!p.is_null()).then(|| Thing(p))
    })
}

fn steps(net: &Net) -> Vec<Step> {
    let widths = net.widths();
    let none = std::ptr::null();
    let at = |kind, x: usize, y: usize, to: usize| Step { kind, x: x as c_int, y: y as c_int, from: widths[x] as c_int, to: widths[to] as c_int, weight: none, bias: none };
    let steps = net.ops.iter().enumerate().map(|(i, op)| match op {
        Op::Conv { x, weight, bias } => Step { weight: weight.data.as_ptr(), bias: bias.data.as_ptr(), ..at(0, *x, 0, i + 1) },
        Op::Halve { x, weight, bias } => Step { weight: weight.data.as_ptr(), bias: bias.data.as_ptr(), ..at(1, *x, 0, i + 1) },
        Op::Double { x, weight, bias } => Step { weight: weight.data.as_ptr(), bias: bias.data.as_ptr(), ..at(2, *x, 0, i + 1) },
        Op::Leaky { x } => at(3, *x, 0, i + 1),
        Op::Add { x, y } => at(4, *x, *y, i + 1),
        Op::Shuffle { x, by: 2 } => at(5, *x, 0, i + 1),
        _ => unreachable!("not a step of the motion network"),
    });
    steps.collect()
}

pub struct Metal(Thing);

fn look(l: &Look) -> CLook {
    CLook { w: l.w as c_int, h: l.h as c_int, matrix: l.matrix, full_range: c_int::from(l.full_range), chroma: l.chroma }
}

impl Metal {
    /// Five planes of `w`×`h`: the motion to the first frame, to the second, and the mask.
    pub fn read(&self, net: &Thing, moved: &Thing, w: usize, h: usize) -> Vec<f32> {
        let mut out = vec![0f32; w * h * 5];
        unsafe { fpm_read(net.0, moved.0, out.as_mut_ptr()) };
        out
    }
}

impl Mover for Metal {
    type Frame = Arc<Buffer>;
    type Net = Thing;
    type Seen = Thing;
    type Moved = Thing;

    fn load(&self, w: usize, h: usize) -> Result<Thing, String> {
        let (encoder, blocks) = net::nets();
        let all: Vec<(Vec<Step>, usize, usize)> = std::iter::once((&encoder, 1)).chain(blocks.iter().zip(SCALES)).map(|(n, s)| (steps(n), n.channels, s)).collect();
        let chains: Vec<Chain> = all.iter().map(|(s, channels, scale)| Chain { steps: s.as_ptr(), n: s.len() as c_int, channels: *channels as c_int, scale: *scale as c_int }).collect();
        thing(|e, n| unsafe { fpm_load(self.0 .0, chains.as_ptr(), w as c_int, h as c_int, e, n) })
    }

    fn see(&self, net: &mut Thing, frame: &Self::Frame, l: &Look, vw: usize, vh: usize) -> Result<Thing, String> {
        thing(|e, n| unsafe { fpm_see(net.0, frame.0, &look(l), vw as c_int, vh as c_int, e, n) })
    }

    fn motion(&self, net: &mut Thing, a: &Thing, b: &Thing) -> Result<(Thing, Verdict), String> {
        let mut s = Said::default();
        let m = thing(|e, n| unsafe { fpm_motion(net.0, a.0, b.0, &mut s, e, n) })?;
        Ok((m, Verdict::of(s.blocks, s.moved, s.apart, &s.a, &s.b)))
    }

    fn draw(&self, net: &mut Thing, a: &Self::Frame, b: &Self::Frame, moved: &Thing, l: &Look, t: f64) -> Result<Self::Frame, String> {
        with_error(|e, n| {
            let p = unsafe { fpm_move(net.0, a.0, b.0, moved.0, &look(l), t as c_float, e, n) };
            (!p.is_null()).then(|| Arc::new(Buffer(p)))
        })
    }
}

unsafe extern "C" fn free(opaque: *mut c_void) {
    drop(Box::from_raw(opaque.cast::<Arc<Buffer>>()));
}

impl Surfaces for Metal {
    /// One in memory becomes what a hardware decoder would have given.
    unsafe fn keep(&self, s: &Source) -> Option<Arc<Buffer>> {
        let p = if s.kind == 1 {
            fpn_retain(s.handle);
            s.handle
        } else {
            fpn_upload(s.format, s.w, s.h, s.full_range, s.planes.as_ptr(), s.stride.as_ptr())
        };
        (!p.is_null()).then(|| Arc::new(Buffer(p)))
    }

    fn give(&self, frame: Arc<Buffer>) -> Picture {
        let (w, h) = unsafe { (super::CVPixelBufferGetWidth(frame.0), super::CVPixelBufferGetHeight(frame.0)) };
        Picture { handle: frame.0, index: 0, w: w as c_int, h: h as c_int, free, opaque: Box::into_raw(Box::new(frame)).cast() }
    }

    unsafe fn open(_: *mut c_void) -> Result<Arc<Self>, String> {
        let source = CString::new(SHADER).map_err(|e| e.to_string())?;
        Ok(Arc::new(Metal(thing(|e, n| fpm_open(source.as_ptr(), e, n))?)))
    }
}
