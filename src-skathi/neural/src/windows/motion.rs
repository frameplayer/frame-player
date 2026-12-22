//! The motion network and the frames between, in DirectML and Direct3D 12 (`motion.hlsl`): what `macos/motion.m` is on a
//! Mac. Frames come and go in textures of the player's Direct3D 11, as the upscaler's do.

use std::ffi::{c_int, c_void};
use std::mem::ManuallyDrop;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};

use windows::core::{s, Interface};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Direct3D12::*;
use windows::Win32::Graphics::Dxgi::Common::*;

use super::gpu::{self, got, said, transition, written, Gpu, List};
use super::graph::Graph;
use super::{args, decoded, even, in_memory, lay, library, place, support, theirs, Buffer, Card, Lent, Made, Pool, Shared, Support};
use crate::engine::Look;
use crate::filter::{Picture, Source};
use crate::motion::engine::{Mover, Verdict};
use crate::motion::filter::Surfaces;
use crate::motion::net::{self, SCALES};

/// Whether the network has something to run on.
pub fn able() -> bool {
    match support() {
        Support::Whole => true,
        Support::Library => crate::filter::config().as_ref().and_then(library).is_some(),
        Support::None => false,
    }
}

/// The views a pass may have: what it reads, then what it writes.
const READ: usize = 8;
const WRITE: usize = 2;
/// The passes that are given to the card together at most: four times `gather`, then `settle` and `judge`.
const PASSES: usize = 6;
/// The most numbers one takes.
const NUMBERS: usize = size_of::<Small>() / 4;
/// `Counts` in motion.hlsl.
const COUNTS: usize = 3 + 32 + 32;

const COMMON: D3D12_RESOURCE_STATES = D3D12_RESOURCE_STATE_COMMON;
const READING: D3D12_RESOURCE_STATES = D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE;
const WRITING: D3D12_RESOURCE_STATES = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;

struct Passes {
    root: ID3D12RootSignature,
    see: ID3D12PipelineState,
    gather: ID3D12PipelineState,
    settle: ID3D12PipelineState,
    judge: ID3D12PipelineState,
    draw: ID3D12PipelineState,
}

impl Passes {
    fn new(device: &ID3D12Device) -> Result<Passes, String> {
        let root = gpu::root(device, NUMBERS as u32, READ as u32, WRITE as u32)?;
        let made = |entry| gpu::pipeline(device, &root, include_str!("motion.hlsl"), entry);
        Ok(Passes { see: made(s!("see"))?, gather: made(s!("gather"))?, settle: made(s!("settle"))?, judge: made(s!("judge"))?, draw: made(s!("move"))?, root })
    }
}

/// The cbuffers of motion.hlsl.
#[repr(C)]
struct Small {
    w: i32,
    h: i32,
    vw: i32,
    vh: i32,
    taps: i32,
    /// `scale, y0, ys, c0, cs, kr, kb`.
    colours: [f32; 7],
    cx: f32,
    cy: f32,
    fw: f32,
    fh: f32,
    tw: f32,
    th: f32,
}

#[repr(C)]
struct Stage {
    w: i32,
    h: i32,
    block: i32,
    time: f32,
    vw: i32,
    vh: i32,
}

#[repr(C)]
struct Move {
    w: f32,
    h: f32,
    tw: f32,
    th: f32,
    t: f32,
    fx: f32,
    fy: f32,
}

/// How a shader sees something.
#[derive(Clone, Copy)]
enum View<'a> {
    None,
    /// So many elements of a buffer.
    Numbers(&'a ID3D12Resource, DXGI_FORMAT, usize),
    Texture(&'a ID3D12Resource, DXGI_FORMAT),
    /// A frame's lightness, or its colours.
    Plane(&'a Shared, &'a ID3D12Resource, usize),
}

fn plane(frame: &Shared, n: usize) -> DXGI_FORMAT {
    match (frame.format, n) {
        (DXGI_FORMAT_P010, 0) => DXGI_FORMAT_R16_UNORM,
        (DXGI_FORMAT_P010, _) => DXGI_FORMAT_R16G16_UNORM,
        (_, 0) => DXGI_FORMAT_R8_UNORM,
        _ => DXGI_FORMAT_R8G8_UNORM,
    }
}

/// A film's frame or a drawn one. A clone is the same.
pub type Frame = Arc<Buffer>;

/// A frame as the network sees it: its small copy, and what the encoder says of it.
pub struct Seen {
    has: Kept<[ID3D12Resource; 2]>,
    vw: usize,
    vh: usize,
}

/// The motion to either frame, and the mask.
pub struct Moved(Kept<[ID3D12Resource; 2]>);

/// The card's, and let go of only once it is done with it.
struct Kept<T> {
    card: Arc<Card>,
    thing: ManuallyDrop<Lent<T>>,
}

impl<T> Drop for Kept<T> {
    fn drop(&mut self) {
        // SAFETY: taken once, here.
        self.card.release(unsafe { ManuallyDrop::take(&mut self.thing) });
    }
}

struct Loaded {
    passes: Arc<Passes>,
    w: usize,
    h: usize,
    encoder: Graph,
    blocks: [Graph; 4],
    heap: ID3D12DescriptorHeap,
    lists: Vec<List>,
    counts: ID3D12Resource,
    zeros: ID3D12Resource,
    back: ID3D12Resource,
    /// What the card wrote to `back`; it stays there.
    said: *const u32,
    seen: Arc<Pool<[ID3D12Resource; 2]>>,
    moved: Arc<Pool<[ID3D12Resource; 2]>>,
}

pub struct Net {
    card: Arc<Card>,
    has: ManuallyDrop<Loaded>,
}

impl Drop for Net {
    fn drop(&mut self) {
        // SAFETY: taken once, here.
        self.card.release(unsafe { ManuallyDrop::take(&mut self.has) });
    }
}

struct Pass<'a> {
    /// Where in the heap its views go: another for each of a list's, and of the lists given together.
    n: usize,
    with: &'a ID3D12PipelineState,
    read: &'a [View<'a>],
    write: &'a [View<'a>],
    /// How many pixels it goes over.
    size: (usize, usize),
}

impl Loaded {
    /// One pass into a list, with a cbuffer's numbers.
    fn pass<T>(&self, gpu: &Gpu, l: &ID3D12GraphicsCommandList, numbers: &T, Pass { n, with, read, write, size }: Pass) {
        const { assert!(size_of::<T>() / 4 <= NUMBERS) };
        unsafe {
            let step = gpu.device.GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV) as usize;
            let first = n * (READ + WRITE);
            let at = |i: usize| D3D12_CPU_DESCRIPTOR_HANDLE { ptr: self.heap.GetCPUDescriptorHandleForHeapStart().ptr + (first + i) * step };
            for i in 0..READ {
                view_read(gpu, read.get(i).copied().unwrap_or(View::None), at(i));
            }
            for i in 0..WRITE {
                view_write(gpu, write.get(i).copied().unwrap_or(View::None), at(READ + i));
            }
            l.SetDescriptorHeaps(&[Some(self.heap.clone())]);
            l.SetComputeRootSignature(&self.passes.root);
            l.SetPipelineState(with);
            l.SetComputeRoot32BitConstants(0, (size_of::<T>() / 4) as u32, (&raw const *numbers).cast(), 0);
            l.SetComputeRootDescriptorTable(1, D3D12_GPU_DESCRIPTOR_HANDLE { ptr: self.heap.GetGPUDescriptorHandleForHeapStart().ptr + (first * step) as u64 });
            l.Dispatch(size.0.div_ceil(8) as u32, size.1.div_ceil(8) as u32, 1);
        }
    }
}

const NOTHING: DXGI_FORMAT = DXGI_FORMAT_R16_FLOAT;

unsafe fn view_read(gpu: &Gpu, v: View, at: D3D12_CPU_DESCRIPTOR_HANDLE) {
    let texture = |plane: usize| D3D12_SHADER_RESOURCE_VIEW_DESC_0 { Texture2D: D3D12_TEX2D_SRV { MipLevels: 1, PlaneSlice: plane as u32, ..Default::default() } };
    let numbers = |n: usize| D3D12_SHADER_RESOURCE_VIEW_DESC_0 { Buffer: D3D12_BUFFER_SRV { NumElements: n as u32, ..Default::default() } };
    let (of, format, kind, how) = match v {
        View::None => (None, NOTHING, D3D12_SRV_DIMENSION_BUFFER, numbers(1)),
        View::Numbers(r, format, n) => (Some(r), format, D3D12_SRV_DIMENSION_BUFFER, numbers(n)),
        View::Texture(r, format) => (Some(r), format, D3D12_SRV_DIMENSION_TEXTURE2D, texture(0)),
        View::Plane(f, r, n) => (Some(r), plane(f, n), D3D12_SRV_DIMENSION_TEXTURE2D, texture(n)),
    };
    let d = D3D12_SHADER_RESOURCE_VIEW_DESC { Format: format, ViewDimension: kind, Shader4ComponentMapping: D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING, Anonymous: how };
    gpu.device.CreateShaderResourceView(of, Some(&d), at);
}

unsafe fn view_write(gpu: &Gpu, v: View, at: D3D12_CPU_DESCRIPTOR_HANDLE) {
    let texture = |plane: usize| D3D12_UNORDERED_ACCESS_VIEW_DESC_0 { Texture2D: D3D12_TEX2D_UAV { MipSlice: 0, PlaneSlice: plane as u32 } };
    let numbers = |n: usize| D3D12_UNORDERED_ACCESS_VIEW_DESC_0 { Buffer: D3D12_BUFFER_UAV { NumElements: n as u32, ..Default::default() } };
    let (of, format, kind, how) = match v {
        View::None => (None, NOTHING, D3D12_UAV_DIMENSION_BUFFER, numbers(1)),
        View::Numbers(r, format, n) => (Some(r), format, D3D12_UAV_DIMENSION_BUFFER, numbers(n)),
        View::Texture(r, format) => (Some(r), format, D3D12_UAV_DIMENSION_TEXTURE2D, texture(0)),
        View::Plane(f, r, n) => (Some(r), plane(f, n), D3D12_UAV_DIMENSION_TEXTURE2D, texture(n)),
    };
    let d = D3D12_UNORDERED_ACCESS_VIEW_DESC { Format: format, ViewDimension: kind, Anonymous: how };
    gpu.device.CreateUnorderedAccessView(of, None, Some(&d), at);
}

/// A texture only the card uses.
fn texture(gpu: &Gpu, w: usize, h: usize, format: DXGI_FORMAT) -> Result<ID3D12Resource, String> {
    let d = D3D12_RESOURCE_DESC {
        Dimension: D3D12_RESOURCE_DIMENSION_TEXTURE2D,
        Width: w as u64,
        Height: h as u32,
        DepthOrArraySize: 1,
        MipLevels: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Flags: D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS,
        ..Default::default()
    };
    let mut r = None;
    let made = unsafe { gpu.device.CreateCommittedResource(&D3D12_HEAP_PROPERTIES { Type: D3D12_HEAP_TYPE_DEFAULT, ..Default::default() }, D3D12_HEAP_FLAG_NONE, &d, COMMON, None, &mut r) };
    got(made, r, "graphics memory")
}

pub struct Direct {
    device: ID3D11Device,
    context: ID3D11DeviceContext4,
    /// Made by the engine's thread with the network, as the upscaler's.
    card: OnceLock<Made<Passes>>,
    /// The DirectML that came with the upscaler's networks, where Windows has none.
    directml: Option<PathBuf>,
    pool: Arc<Pool<Shared>>,
    /// Where a frame in memory is put together for the card.
    laid: Mutex<Vec<u8>>,
}
// As the upscaler's: the context is the one thing that is not free-threaded, and it is protected.
unsafe impl Send for Direct {}
unsafe impl Sync for Direct {}

impl Direct {
    fn card(&self) -> Result<(Arc<Card>, Arc<Passes>), String> {
        let made = || {
            let card = Card::new(&self.device, self.directml.as_deref())?;
            let passes = Passes::new(&card.gpu.device)?;
            Ok((Arc::new(card), Arc::new(passes)))
        };
        let (card, passes) = self.card.get_or_init(made).clone()?;
        if card.lost.load(Ordering::SeqCst) {
            return Err("the graphics card is gone".into());
        }
        Ok((card, passes))
    }

    /// A texture the frame fits in, for either Direct3D to write.
    fn texture(&self, w: usize, h: usize, format: DXGI_FORMAT) -> Result<Buffer, String> {
        self.pool.lend(|t| (t.w, t.h, t.format) == (w, h, format), || Shared::new(&self.device, w, h, format, true)).map(Buffer)
    }

    unsafe fn copied(&self, s: &Source) -> Option<Buffer> {
        let (w, h) = (even(usize::try_from(s.w).ok()?), even(usize::try_from(s.h).ok()?));
        let format = |ten| if ten { DXGI_FORMAT_P010 } else { DXGI_FORMAT_NV12 };
        match s.kind {
            2 => {
                let (from, slice, ten) = decoded(&self.device, s)?;
                let to = self.texture(w, h, format(ten)).ok()?;
                // A decoder's surface cannot be shared, and is larger than the picture.
                let part = D3D11_BOX { left: 0, top: 0, front: 0, right: w as u32, bottom: h as u32, back: 1 };
                self.context.CopySubresourceRegion(&to.0.theirs, 0, 0, 0, 0, &from, slice, Some(&part));
                Some(to)
            }
            0 if in_memory(s) => {
                let ten = s.format >= 2;
                let to = self.texture(w, h, format(ten)).ok()?;
                let line = w * if ten { 2 } else { 1 };
                let lies = |offset: usize, w: usize, h: usize| D3D12_PLACED_SUBRESOURCE_FOOTPRINT {
                    Offset: offset as u64,
                    Footprint: D3D12_SUBRESOURCE_FOOTPRINT { Width: w as u32, Height: h as u32, Depth: 1, RowPitch: line as u32, ..Default::default() },
                };
                let mut laid = self.laid.lock().unwrap_or_else(|e| e.into_inner());
                laid.resize(line * h * 3 / 2, 0);
                lay(s, laid.as_mut_ptr(), &[lies(0, w, h), lies(line * h, w / 2, h / 2)]);
                self.context.UpdateSubresource(&to.0.theirs, 0, None, laid.as_ptr().cast(), line as u32, 0);
                Some(to)
            }
            _ => None,
        }
    }

    /// After a piece of work: what it used is let go of only where the card is done with it.
    fn over<T, U>(&self, card: &Arc<Card>, done: Result<T, String>, used: U) -> Result<T, String> {
        if done.is_err() {
            card.give_up();
            card.release((used, self.pool.clone()));
        }
        done
    }

    /// Five planes of `w` by `h`: the motion to the first frame, to the second, and the mask.
    pub fn read(&self, net: &Net, moved: &Moved, w: usize, h: usize) -> Vec<f32> {
        self.download(net, moved, w, h).expect("the motion")
    }

    fn download(&self, net: &Net, moved: &Moved, w: usize, h: usize) -> Result<Vec<f32>, String> {
        let gpu = &net.card.gpu;
        let mut out = vec![0f32; w * h * 5];
        for (n, (from, format, lanes)) in moved.0.thing.iter().zip([(DXGI_FORMAT_R16G16B16A16_FLOAT, 4), (DXGI_FORMAT_R16_FLOAT, 1)]).map(|(r, (f, l))| (r, f, l)).enumerate() {
            let line = (w * lanes * 2).next_multiple_of(256);
            let back = gpu.buffer((line * h) as u64, D3D12_HEAP_TYPE_READBACK)?;
            let lies = D3D12_PLACED_SUBRESOURCE_FOOTPRINT { Offset: 0, Footprint: D3D12_SUBRESOURCE_FOOTPRINT { Format: format, Width: w as u32, Height: h as u32, Depth: 1, RowPitch: line as u32 } };
            let list = &net.has.lists[0];
            list.record(|l| {
                transition(l, &[(from, COMMON, D3D12_RESOURCE_STATE_COPY_SOURCE)]);
                let to = place(&back, D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT, D3D12_TEXTURE_COPY_LOCATION_0 { PlacedFootprint: lies });
                let of = place(from, D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX, D3D12_TEXTURE_COPY_LOCATION_0 { SubresourceIndex: 0 });
                unsafe { l.CopyTextureRegion(&to, 0, 0, 0, &of, None) };
                transition(l, &[(from, D3D12_RESOURCE_STATE_COPY_SOURCE, COMMON)]);
                Ok(())
            })?;
            self.over(&net.card, gpu.run(&[list]), back.clone())?;
            let mut p = std::ptr::null_mut();
            unsafe {
                back.Map(0, None, Some(&mut p)).map_err(said)?;
                for y in 0..h {
                    let row = std::slice::from_raw_parts(p.cast::<u8>().add(y * line).cast::<u16>(), w * lanes);
                    for (i, &v) in row.iter().enumerate() {
                        out[(n * 4 + i % lanes) * w * h + y * w + i / lanes] = from_half(v);
                    }
                }
                back.Unmap(0, None);
            }
        }
        Ok(out)
    }
}

pub(super) fn from_half(h: u16) -> f32 {
    let (sign, e, m) = (if h >> 15 == 1 { -1.0 } else { 1.0 }, i32::from(h >> 10 & 31), f32::from(h & 1023));
    sign * if e == 0 { m * 2f32.powi(-24) } else { (1.0 + m / 1024.0) * 2f32.powi(e - 15) }
}

impl Mover for Direct {
    type Frame = Frame;
    type Net = Net;
    type Seen = Seen;
    type Moved = Moved;

    fn load(&self, w: usize, h: usize) -> Result<Net, String> {
        let (card, passes) = self.card()?;
        let gpu = &card.gpu;
        let (encoder, blocks) = net::nets();
        let make = |n: &crate::onnx::Net, scale: usize, lanes: u32| Graph::new(gpu, n, w / scale, h / scale, Some(lanes)).inspect_err(|_| card.give_up());
        let encoder = make(&encoder, 1, 4)?;
        let mut made = Vec::new();
        for (n, scale) in blocks.iter().zip(SCALES) {
            made.push(make(n, scale, n.widths()[n.output].next_multiple_of(4) as u32)?);
        }
        let blocks = made.try_into().map_err(|_| "four blocks")?;
        let bytes = (COUNTS * 4) as u64;
        let (zeros, at) = gpu.upload(bytes)?;
        let back = gpu.buffer(bytes, D3D12_HEAP_TYPE_READBACK)?;
        let mut said_at = std::ptr::null_mut();
        // SAFETY: both are as long as that.
        unsafe {
            at.write_bytes(0, bytes as usize);
            back.Map(0, None, Some(&mut said_at)).map_err(said)?;
        }
        let has = Loaded {
            passes,
            w,
            h,
            encoder,
            blocks,
            heap: gpu.heap((PASSES * (READ + WRITE)) as u32)?,
            lists: (0..5).map(|_| gpu.list()).collect::<Result<_, _>>()?,
            counts: gpu.buffer(bytes, D3D12_HEAP_TYPE_DEFAULT)?,
            zeros,
            back,
            said: said_at.cast(),
            seen: Arc::default(),
            moved: Arc::default(),
        };
        Ok(Net { card, has: ManuallyDrop::new(has) })
    }

    fn see(&self, net: &mut Net, frame: &Frame, l: &Look, vw: usize, vh: usize) -> Result<Seen, String> {
        let (card, _) = self.card()?;
        let (gpu, has) = (&card.gpu, &*net.has);
        let (w, h) = (has.w, has.h);
        let from = &frame.0;
        if l.w > from.w || l.h > from.h {
            return Err("another size".into());
        }
        let pixels = w * h;
        // Four half floats to a pixel, in either.
        let memory = || Ok([gpu.buffer(pixels as u64 * 8, D3D12_HEAP_TYPE_DEFAULT)?, gpu.buffer(pixels as u64 * 8, D3D12_HEAP_TYPE_DEFAULT)?]);
        let seen = Seen { has: Kept { card: card.clone(), thing: ManuallyDrop::new(has.seen.lend(|_| true, memory)?) }, vw, vh };
        let [picture, features] = &**seen.has.thing;
        let ours = from.ours(gpu)?;
        let a = args(l, from.format == DXGI_FORMAT_P010);
        let shrink = (l.w as f32 / vw as f32).max(l.h as f32 / vh as f32);
        let numbers = Small {
            w: w as i32,
            h: h as i32,
            vw: vw as i32,
            vh: vh as i32,
            taps: if shrink > 1.01 { ((shrink / 2.0).ceil() as i32).max(2) } else { 1 },
            colours: [a.scale, a.y0, a.ys, a.c0, a.cs, a.kr, a.kb],
            cx: if l.chroma == 1 { 0.0 } else { 0.5 },
            cy: if l.chroma == 2 { 0.5 } else { 0.0 },
            fw: l.w as f32,
            fh: l.h as f32,
            tw: 1.0 / from.w as f32,
            th: 1.0 / from.h as f32,
        };
        let done = (|| {
            has.lists[0].record(|l| {
                transition(l, &[(ours, COMMON, READING)]);
                let read = [View::Plane(from, ours, 0), View::Plane(from, ours, 1)];
                let write = [View::Numbers(picture, DXGI_FORMAT_R16G16B16A16_FLOAT, pixels), View::Numbers(&has.encoder.input, DXGI_FORMAT_R16_FLOAT, pixels * 3)];
                has.pass(gpu, l, &numbers, Pass { n: 0, with: &has.passes.see, read: &read, write: &write, size: (w, h) });
                transition(l, &[(ours, READING, COMMON)]);
                written(l);
                Ok(())
            })?;
            has.lists[1].record(|l| {
                transition(l, &[(&has.encoder.output, WRITING, D3D12_RESOURCE_STATE_COPY_SOURCE)]);
                unsafe { l.CopyBufferRegion(features, 0, &has.encoder.output, 0, pixels as u64 * 8) };
                transition(l, &[(&has.encoder.output, D3D12_RESOURCE_STATE_COPY_SOURCE, COMMON)]);
                Ok(())
            })?;
            card.behind(&self.context)?;
            gpu.run(&[&has.lists[0], &has.encoder.list, &has.lists[1]])
        })();
        self.over(&card, done, frame.clone())?;
        Ok(seen)
    }

    fn motion(&self, net: &mut Net, a: &Seen, b: &Seen) -> Result<(Moved, Verdict), String> {
        let (card, _) = self.card()?;
        let (gpu, has) = (&card.gpu, &*net.has);
        let (w, h, vw, vh) = (has.w, has.h, a.vw, a.vh);
        let (motion, light) = (DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_FORMAT_R16_FLOAT);
        let fits = |t: &[ID3D12Resource; 2]| {
            let d = unsafe { t[0].GetDesc() };
            (d.Width as usize, d.Height as usize) == (vw, vh)
        };
        let thing = has.moved.lend(fits, || Ok([texture(gpu, vw, vh, motion)?, texture(gpu, vw, vh, light)?]))?;
        let moved = Moved(Kept { card: card.clone(), thing: ManuallyDrop::new(thing) });
        let [flow, mask] = &**moved.0.thing;
        let ([a, fa], [b, fb]) = (&**a.has.thing, &**b.has.thing);
        let four = |r| View::Numbers(r, motion, w * h);
        let mut read = [View::None, View::None, View::None, View::None, four(a), four(b), four(fa), four(fb)];
        let done = (|| {
            for (i, list) in has.lists.iter().enumerate() {
                let numbers = Stage { w: w as i32, h: h as i32, block: i as i32, time: 0.5, vw: vw as i32, vh: vh as i32 };
                list.record(|l| {
                    if i > 0 {
                        // The answer that has just been written.
                        let (graph, scale, lanes) = (&has.blocks[i - 1], SCALES[i - 1], if i == 4 { 2 } else { 4 });
                        transition(l, &[(&graph.output, WRITING, READING)]);
                        read[i - 1] = View::Numbers(&graph.output, motion, w / scale * (h / scale) * lanes);
                    }
                    if i < 4 {
                        let (sw, sh) = (w / SCALES[i], h / SCALES[i]);
                        let write = [View::Numbers(&has.blocks[i].input, light, sw * sh * net::reads(i))];
                        has.pass(gpu, l, &numbers, Pass { n: i, with: &has.passes.gather, read: &read, write: &write, size: (sw, sh) });
                        written(l);
                        return Ok(());
                    }
                    transition(l, &[(flow, COMMON, WRITING), (mask, COMMON, WRITING), (&has.counts, COMMON, D3D12_RESOURCE_STATE_COPY_DEST)]);
                    let write = [View::Texture(flow, motion), View::Texture(mask, light)];
                    has.pass(gpu, l, &numbers, Pass { n: 4, with: &has.passes.settle, read: &read, write: &write, size: (vw, vh) });
                    unsafe { l.CopyResource(&has.counts, &has.zeros) };
                    transition(l, &[(flow, WRITING, READING), (mask, WRITING, COMMON), (&has.counts, D3D12_RESOURCE_STATE_COPY_DEST, WRITING)]);
                    let read = [View::Texture(flow, motion), View::None, View::None, View::None, four(a), four(b)];
                    let write = [View::Numbers(&has.counts, DXGI_FORMAT_R32_UINT, COUNTS)];
                    has.pass(gpu, l, &numbers, Pass { n: 5, with: &has.passes.judge, read: &read, write: &write, size: (vw / 4, vh / 4) });
                    transition(l, &[(flow, READING, COMMON), (&has.counts, WRITING, D3D12_RESOURCE_STATE_COPY_SOURCE)]);
                    unsafe { l.CopyResource(&has.back, &has.counts) };
                    transition(l, &[(&has.counts, D3D12_RESOURCE_STATE_COPY_SOURCE, COMMON)]);
                    let all: Vec<_> = has.blocks.iter().map(|g| (&g.output, READING, COMMON)).collect();
                    transition(l, &all);
                    Ok(())
                })?;
            }
            let (l, g) = (&has.lists, &has.blocks);
            gpu.run(&[&l[0], &g[0].list, &l[1], &g[1].list, &l[2], &g[2].list, &l[3], &g[3].list, &l[4]])
        })();
        self.over(&card, done, ())?;
        // SAFETY: as long as that, and the card is done with it.
        let said = unsafe { std::slice::from_raw_parts(has.said, COUNTS) };
        let light = |from: usize| -> [u32; 32] { std::array::from_fn(|i| said[from + i]) };
        Ok((moved, Verdict::of(said[0], said[1], said[2], &light(3), &light(35))))
    }

    fn draw(&self, net: &mut Net, a: &Frame, b: &Frame, moved: &Moved, l: &Look, t: f64) -> Result<Frame, String> {
        let (card, _) = self.card()?;
        let (gpu, has) = (&card.gpu, &*net.has);
        let (p, q) = (&a.0, &b.0);
        if (p.w, p.h, p.format) != (q.w, q.h, q.format) {
            return Err("two frames of two kinds".into());
        }
        let to = Arc::new(self.texture(p.w, p.h, p.format)?);
        let [flow, mask] = &**moved.0.thing;
        let (first, second, out) = (p.ours(gpu)?, q.ours(gpu)?, to.0.ours(gpu)?);
        let small = unsafe { flow.GetDesc() };
        let done = (|| {
            has.lists[0].record(|list| {
                let mut into = vec![(first, COMMON, READING), (flow, COMMON, READING), (mask, COMMON, READING), (out, COMMON, WRITING)];
                // A frame against itself, when the network is timed.
                if !Arc::ptr_eq(a, b) {
                    into.push((second, COMMON, READING));
                }
                transition(list, &into);
                for n in 0..2 {
                    let half = |v: usize| if n == 0 { v } else { v.div_ceil(2) };
                    let (w, h, tw, th) = (half(l.w) as f32, half(l.h) as f32, half(p.w), half(p.h));
                    let numbers = Move { w, h, tw: 1.0 / tw as f32, th: 1.0 / th as f32, t: t as f32, fx: w / small.Width as f32, fy: h / small.Height as f32 };
                    let read = [View::Plane(p, first, n), View::Plane(q, second, n), View::Texture(flow, DXGI_FORMAT_R16G16B16A16_FLOAT), View::Texture(mask, DXGI_FORMAT_R16_FLOAT)];
                    has.pass(gpu, list, &numbers, Pass { n, with: &has.passes.draw, read: &read, write: &[View::Plane(&to.0, out, n)], size: (tw, th) });
                }
                let back: Vec<_> = into.into_iter().map(|(r, from, to)| (r, to, from)).collect();
                transition(list, &back);
                Ok(())
            })?;
            // The texture may be one mpv drew from a moment ago.
            card.behind(&self.context)?;
            gpu.run(&[&has.lists[0]])
        })();
        self.over(&card, done, (a.clone(), b.clone(), to.clone()))?;
        Ok(to)
    }
}

unsafe extern "C" fn free(opaque: *mut c_void) {
    drop(Box::from_raw(opaque.cast::<Frame>()));
}

impl Surfaces for Direct {
    unsafe fn keep(&self, s: &Source) -> Option<Frame> {
        self.copied(s).map(Arc::new)
    }

    fn give(&self, frame: Frame) -> Picture {
        let (w, h) = (frame.0.w as c_int, frame.0.h as c_int);
        Picture { handle: frame.0.theirs.as_raw(), index: 0, w, h, free, opaque: Box::into_raw(Box::new(frame)).cast() }
    }

    unsafe fn open(device: *mut c_void) -> Result<Arc<Self>, String> {
        let (device, context) = theirs(device)?;
        let directml = crate::filter::config().as_ref().and_then(library);
        Ok(Arc::new(Direct { device, context, card: OnceLock::new(), directml, pool: Arc::default(), laid: Mutex::default() }))
    }
}

#[cfg(test)]
mod tests;
