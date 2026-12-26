//! DirectML as a backend, on the card the player already draws with. A frame never leaves it: Direct3D 11,
//! which decodes and draws, hands it to Direct3D 12 in a texture both have open, and takes the picture back
//! the same way. `gpu` has the device, `graph` the network, `convert.hlsl` the colors.

mod gpu;
mod graph;
pub mod motion;

use std::ffi::{c_int, c_void};
use std::mem::ManuallyDrop;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use windows::core::{s, Interface};
use windows::Win32::Foundation::{CloseHandle, HMODULE, LUID};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Direct3D12::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIAdapter, IDXGIAdapter1, IDXGIDevice, IDXGIFactory4, IDXGIResource1, DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_SHARED_RESOURCE_READ, DXGI_SHARED_RESOURCE_WRITE};

use crate::engine::{Backend, Look};
use crate::filter::{Config, Source, Surfaces};
use crate::onnx;
use crate::pack::{self, Model};
use gpu::{got, said, transition, written, Dml, Gpu, List};
use graph::Graph;

/// What this Windows has for running a network.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Support {
    /// No card that could.
    None,
    /// A card, and a DirectML that is missing or too old (Windows 10): one is downloaded with the networks.
    Library,
    Whole,
}

/// The card the player draws on (its LUID, `HighPart << 32 | LowPart`), 0 until it is said.
static CARD: AtomicU64 = AtomicU64::new(0);

/// Before anything here is asked: the networks run on the card the picture is on, which need not be the system's
/// first.
pub fn on_card(luid: u64) {
    CARD.store(luid, Ordering::Release);
}

/// That card, or the system's first where none was named or it has gone.
fn card() -> windows::core::Result<IDXGIAdapter1> {
    unsafe {
        let factory = CreateDXGIFactory1::<IDXGIFactory4>()?;
        match CARD.load(Ordering::Acquire) {
            0 => factory.EnumAdapters1(0),
            id => factory.EnumAdapterByLuid(LUID { LowPart: id as u32, HighPart: (id >> 32) as i32 }).or_else(|_| factory.EnumAdapters1(0)),
        }
    }
}

/// Asked once: the devices made to find out take a moment.
pub fn support() -> Support {
    static KNOWN: OnceLock<Support> = OnceLock::new();
    *KNOWN.get_or_init(|| {
        let device = || -> Result<ID3D12Device, String> {
            unsafe {
                let card = card().map_err(said)?;
                if card.GetDesc1().map_err(said)?.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
                    return Err("no graphics card".into());
                }
                gpu::device(&card.cast().map_err(said)?)
            }
        };
        match device() {
            Err(_) => Support::None,
            Ok(d) if Dml::new(&d, None).is_ok() => Support::Whole,
            Ok(_) => Support::Library,
        }
    })
}

/// The networks take an even size; the odd line of a picture is repeated, and cut off again after.
fn even(n: usize) -> usize {
    n.next_multiple_of(2)
}

/// A texture that both Direct3Ds have open, Direct3D 12 from when it first needs it.
struct Shared {
    theirs: ID3D11Texture2D,
    ours: OnceLock<ID3D12Resource>,
    format: DXGI_FORMAT,
    w: usize,
    h: usize,
}
// Textures and their devices are free-threaded; the context, which is not, is protected in `open`.
unsafe impl Send for Shared {}

impl Shared {
    fn new(device: &ID3D11Device, w: usize, h: usize, format: DXGI_FORMAT, written: bool) -> Result<Shared, String> {
        let bind = D3D11_BIND_SHADER_RESOURCE.0 | if written { D3D11_BIND_UNORDERED_ACCESS.0 } else { 0 };
        let d = D3D11_TEXTURE2D_DESC {
            Width: w as u32,
            Height: h as u32,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: bind as u32,
            CPUAccessFlags: 0,
            MiscFlags: (D3D11_RESOURCE_MISC_SHARED | D3D11_RESOURCE_MISC_SHARED_NTHANDLE).0 as u32,
        };
        unsafe {
            let mut t = None;
            let made = device.CreateTexture2D(&d, None, Some(&mut t));
            Ok(Shared { theirs: got(made, t, "a texture")?, ours: OnceLock::new(), format, w, h })
        }
    }

    fn ours(&self, gpu: &Gpu) -> Result<&ID3D12Resource, String> {
        if let Some(r) = self.ours.get() {
            return Ok(r);
        }
        unsafe {
            let handle = self.theirs.cast::<IDXGIResource1>().and_then(|r| r.CreateSharedHandle(None, (DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE).0, None)).map_err(said)?;
            let mut r = None;
            let opened = gpu.device.OpenSharedHandle(handle, &mut r);
            let _ = CloseHandle(handle);
            let r = got(opened, r, "a shared texture")?;
            Ok(self.ours.get_or_init(|| r))
        }
    }
}

/// Things that are done with, for the next ones: the pictures mpv let go of, above all. mpv keeps some past the
/// filter's end, and those are let go of with the last of them.
struct Pool<T>(Mutex<Vec<T>>);

impl<T> Default for Pool<T> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

/// More than mpv and the engine hold at once.
const KEPT: usize = 8;

impl<T> Pool<T> {
    fn free(&self) -> MutexGuard<'_, Vec<T>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// One that is done with, or a new one. Those that no longer fit are let go of.
    fn lend(self: &Arc<Self>, fits: impl Fn(&T) -> bool, make: impl FnOnce() -> Result<T, String>) -> Result<Lent<T>, String> {
        let had = {
            let mut free = self.free();
            free.retain(fits);
            free.pop()
        };
        let thing = had.map_or_else(make, Ok)?;
        Ok(Lent { thing: ManuallyDrop::new(thing), pool: self.clone() })
    }
}

/// Goes back to its pool when it is dropped.
struct Lent<T> {
    thing: ManuallyDrop<T>,
    pool: Arc<Pool<T>>,
}

impl<T> std::ops::Deref for Lent<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.thing
    }
}

impl<T> Drop for Lent<T> {
    fn drop(&mut self) {
        // SAFETY: taken once, here.
        let thing = unsafe { ManuallyDrop::take(&mut self.thing) };
        let mut free = self.pool.free();
        if free.len() < KEPT {
            free.push(thing);
        }
    }
}

/// A finished picture, P010 or NV12.
pub struct Buffer(Lent<Shared>);

impl Buffer {
    /// The picture in memory, its 10 bits at the bottom of 16 and the colors apart, for `neural-lab`.
    pub fn yuv420p10(&self, w: usize, h: usize) -> Vec<u8> {
        let (has_w, has_h) = (self.0.w, self.0.h);
        assert!(w <= has_w && h <= has_h, "{w}x{h} of a picture of {has_w}x{has_h}");
        self.read(w, h).unwrap_or_default().iter().flat_map(|v| v.to_le_bytes()).collect()
    }

    fn read(&self, w: usize, h: usize) -> Result<Vec<u16>, String> {
        let from = &self.0.theirs;
        unsafe {
            let mut d = D3D11_TEXTURE2D_DESC::default();
            from.GetDesc(&mut d);
            (d.Usage, d.BindFlags, d.CPUAccessFlags, d.MiscFlags) = (D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0 as u32, 0);
            let device = from.GetDevice().map_err(said)?;
            let context = device.GetImmediateContext().map_err(said)?;
            let mut t = None;
            let made = device.CreateTexture2D(&d, None, Some(&mut t));
            let t = got(made, t, "a texture")?;
            context.CopyResource(&t, from);
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            context.Map(&t, 0, D3D11_MAP_READ, 0, Some(&mut m)).map_err(said)?;
            let line = |y: usize| m.pData.cast::<u8>().add(y * m.RowPitch as usize);
            let row = |y: usize| -> Vec<u16> {
                if d.Format == DXGI_FORMAT_NV12 {
                    std::slice::from_raw_parts(line(y), w).iter().map(|&v| u16::from(v) << 2).collect()
                } else {
                    std::slice::from_raw_parts(line(y).cast::<u16>(), w).iter().map(|v| v >> 6).collect()
                }
            };
            // The colors lie behind all of the texture's lines, not the picture's.
            let colors: Vec<Vec<u16>> = (0..h / 2).map(|y| row(self.0.h + y)).collect();
            let mut out: Vec<u16> = (0..h).flat_map(row).collect();
            for first in 0..2 {
                out.extend(colors.iter().flat_map(|r| r.iter().skip(first).step_by(2)));
            }
            context.Unmap(&t, 0);
            Ok(out)
        }
    }
}

/// Memory the card reads a software-decoded frame from.
struct Upload {
    buffer: ID3D12Resource,
    at: *mut u8,
    bytes: u64,
}
unsafe impl Send for Upload {}

pub struct Frame {
    /// Ten bits at the top of 16, or eight.
    ten: bool,
    what: What,
}

enum What {
    /// The decoder's, which stays as it is until the filter has its answer.
    Surface(ID3D11Texture2D, u32),
    /// As NV12 or P010 lies in memory for the card.
    Memory(Upload),
    /// No frame, for a rehearsal.
    Nothing,
}
unsafe impl Send for Frame {}

pub struct Direct {
    config: Config,
    device: ID3D11Device,
    context: ID3D11DeviceContext4,
    /// Made by the engine's thread with the first network: it takes a moment, and `open` is called by mpv.
    card: OnceLock<Made<Passes>>,
    pool: Arc<Pool<Shared>>,
    uploads: Mutex<Vec<Upload>>,
}
// The context is the one thing here that is not free-threaded; `open` has it protected.
unsafe impl Send for Direct {}
unsafe impl Sync for Direct {}

/// The card and an engine's passes on it, or why there are none.
type Made<P> = Result<(Arc<Card>, Arc<P>), String>;

struct Card {
    gpu: Gpu,
    /// `Gpu::theirs`, as Direct3D 11 has it.
    fence: ID3D11Fence,
    /// It stopped answering, or was taken away: nothing more is given to it.
    lost: AtomicBool,
}
unsafe impl Send for Card {}
unsafe impl Sync for Card {}

/// The passes round an upscaler's network.
struct Passes {
    root: ID3D12RootSignature,
    before: ID3D12PipelineState,
    after: ID3D12PipelineState,
}

impl Passes {
    fn new(device: &ID3D12Device) -> Result<Passes, String> {
        let (root, source) = (gpu::root(device, ARGS, 3, 3)?, include_str!("convert.hlsl"));
        Ok(Passes { before: gpu::pipeline(device, &root, source, s!("before"))?, after: gpu::pipeline(device, &root, source, s!("after"))?, root })
    }
}

/// The root constants of the passes, `Args` in convert.hlsl.
#[repr(C)]
#[derive(Clone, Copy)]
struct Args {
    size: [i32; 2],
    net: [i32; 2],
    left: i32,
    top: i32,
    scale: f32,
    y0: f32,
    ys: f32,
    c0: f32,
    cs: f32,
    kr: f32,
    kb: f32,
}
const ARGS: u32 = (size_of::<Args>() / 4) as u32;

/// The DirectML downloaded with the networks. Only where it is part of the pack, and only as Microsoft published it:
/// it is code.
fn library(config: &Config) -> Option<PathBuf> {
    (support() == Support::Library && pack::DIRECTML.read(&config.models).is_ok()).then(|| pack::DIRECTML.path(&config.models))
}

/// The player's Direct3D 11, or one of our own where it gave none. Several threads may use its context after this.
///
/// # Safety
/// `device` is null or an `ID3D11Device *`.
unsafe fn theirs(device: *mut c_void) -> Result<(ID3D11Device, ID3D11DeviceContext4), String> {
    let device = match ID3D11Device::from_raw_borrowed(&device) {
        Some(d) => d.clone(),
        None => {
            let mut d = None;
            let card = card().and_then(|c| c.cast::<IDXGIAdapter>()).map_err(said)?;
            let made = D3D11CreateDevice(&card, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut d), None, None);
            got(made, d, "Direct3D 11")?
        }
    };
    let context = device.GetImmediateContext().map_err(said)?;
    // mpv's threads use the context while the engine's does.
    let _ = context.cast::<ID3D11Multithread>().map_err(said)?.SetMultithreadProtected(true);
    let context = context.cast().map_err(said)?;
    Ok((device, context))
}

/// A decoder's texture and its slice, and whether it has ten bits: one of `device`'s that holds the frame.
///
/// # Safety
/// `s.handle` is null or an `ID3D11Texture2D *`.
unsafe fn decoded(device: &ID3D11Device, s: &Source) -> Option<(ID3D11Texture2D, u32, bool)> {
    let texture = ID3D11Texture2D::from_raw_borrowed(&s.handle)?;
    let mut d = D3D11_TEXTURE2D_DESC::default();
    texture.GetDesc(&mut d);
    let ten = match d.Format {
        DXGI_FORMAT_NV12 => false,
        DXGI_FORMAT_P010 => true,
        _ => return None,
    };
    let slice = u32::try_from(s.index).ok().filter(|&n| n < d.ArraySize && d.MipLevels == 1)?;
    let large = d.Width as usize >= even(s.w as usize) && d.Height as usize >= even(s.h as usize);
    // Another device's cannot be copied from.
    let own = texture.GetDevice().is_ok_and(|t| t.as_raw() == device.as_raw());
    (large && own).then(|| (texture.clone(), slice, ten))
}

/// Whether the planes are one of the four formats' in memory.
fn in_memory(s: &Source) -> bool {
    let used = if s.format % 2 == 0 { 3 } else { 2 };
    (0..4).contains(&s.format) && s.planes[..used].iter().all(|p| !p.is_null())
}

impl Card {
    fn new(device: &ID3D11Device, library: Option<&Path>) -> Result<Card, String> {
        unsafe {
            let adapter: IDXGIAdapter = device.cast::<IDXGIDevice>().and_then(|d| d.GetAdapter()).map_err(said)?;
            let gpu = Gpu::new(&adapter, library)?;
            let handle = gpu.shared_fence()?;
            let mut f = None;
            let opened = device.cast::<ID3D11Device5>().and_then(|d| d.OpenSharedFence(handle, &mut f));
            let _ = CloseHandle(handle);
            Ok(Card { fence: got(opened, f, "a shared fence")?, gpu, lost: AtomicBool::new(false) })
        }
    }

    /// What the queue is given next comes behind everything the player's Direct3D 11 was told so far.
    fn behind(&self, context: &ID3D11DeviceContext4) -> Result<(), String> {
        let value = self.gpu.their_value.fetch_add(1, Ordering::SeqCst) + 1;
        unsafe {
            context.Signal(&self.fence, value).map_err(said)?;
            context.Flush();
            self.gpu.queue.Wait(&self.gpu.theirs, value).map_err(said)
        }
    }

    /// After an error: whether the card is to be given anything more. One that still has work stays, with its
    /// queue and its fences, for as long as the process does.
    fn give_up(self: &Arc<Self>) {
        let busy = !self.gpu.idle();
        if busy || unsafe { self.gpu.device.GetDeviceRemovedReason() }.is_err() {
            let known = self.lost.swap(true, Ordering::SeqCst);
            if busy && !known {
                std::mem::forget(self.clone());
            }
        }
    }

    /// Lets go of what the card may be reading, or leaves it be where the card never said it is done.
    fn release<T>(&self, thing: T) {
        if self.gpu.idle() {
            drop(thing);
        } else {
            std::mem::forget(thing);
        }
    }
}

struct Loaded {
    passes: Arc<Passes>,
    graph: Graph,
    /// What the frames are read from: 8 bits, and 10.
    inputs: [Option<Shared>; 2],
    heap: ID3D12DescriptorHeap,
    before: List,
    after: List,
}

pub struct Net {
    card: Arc<Card>,
    look: Look,
    has: ManuallyDrop<Loaded>,
}

impl Drop for Net {
    fn drop(&mut self) {
        // SAFETY: taken once, here.
        self.card.release(unsafe { ManuallyDrop::take(&mut self.has) });
    }
}

/// The numbers the passes calculate with.
fn args(look: &Look, ten: bool) -> Args {
    let (kr, kb) = match look.matrix {
        601 => (0.299, 0.114),
        2020 => (0.2627, 0.0593),
        240 => (0.212, 0.087),
        _ => (0.2126, 0.0722),
    };
    let (step, top) = if ten { (4.0, 1023.0) } else { (1.0, 255.0) };
    let (w, h) = (look.w as i32, look.h as i32);
    Args {
        size: [w, h],
        net: [even(look.w) as i32, even(look.h) as i32],
        left: i32::from(look.chroma != 1),
        top: i32::from(look.chroma == 2),
        scale: if ten { 65535.0 / 64.0 } else { 255.0 },
        y0: if look.full_range { 0.0 } else { 16.0 * step },
        ys: 1.0 / if look.full_range { top } else { 219.0 * step },
        c0: 128.0 * step,
        cs: 1.0 / if look.full_range { top } else { 224.0 * step },
        kr,
        kb,
    }
}

/// How NV12 or P010 of this size lies in a buffer: the planes, and the bytes in all.
fn layout(gpu: &Gpu, ten: bool, w: usize, h: usize) -> ([D3D12_PLACED_SUBRESOURCE_FOOTPRINT; 2], u64) {
    let d = D3D12_RESOURCE_DESC {
        Dimension: D3D12_RESOURCE_DIMENSION_TEXTURE2D,
        Width: even(w) as u64,
        Height: even(h) as u32,
        DepthOrArraySize: 1,
        MipLevels: 1,
        Format: if ten { DXGI_FORMAT_P010 } else { DXGI_FORMAT_NV12 },
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        ..Default::default()
    };
    let (mut planes, mut bytes) = ([D3D12_PLACED_SUBRESOURCE_FOOTPRINT::default(); 2], 0);
    unsafe { gpu.device.GetCopyableFootprints(&d, 0, 2, 0, Some(planes.as_mut_ptr()), None, None, Some(&mut bytes)) };
    (planes, bytes)
}

/// Copies a frame in memory to where the card reads it, as NV12 or P010.
///
/// # Safety
/// The planes hold what the frame's size and strides say, and `to` what `layout` asked for.
unsafe fn lay(s: &Source, to: *mut u8, planes: &[D3D12_PLACED_SUBRESOURCE_FOOTPRINT; 2]) {
    unsafe fn row<'a, T>(s: &Source, plane: usize, y: usize, n: usize) -> &'a [T] {
        std::slice::from_raw_parts(s.planes[plane].offset(y as isize * s.stride[plane] as isize).cast(), n)
    }
    let into = |plane: usize, y: usize| to.add(planes[plane].Offset as usize + y * planes[plane].Footprint.RowPitch as usize);
    let (w, h) = (s.w as usize, s.h as usize);
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    let bytes = if s.format >= 2 { 2 } else { 1 };
    for y in 0..h {
        if s.format == 2 {
            let to = std::slice::from_raw_parts_mut(into(0, y).cast::<u16>(), w);
            to.iter_mut().zip(row::<u16>(s, 0, y, w)).for_each(|(t, v)| *t = v << 6);
        } else {
            std::ptr::copy_nonoverlapping(row::<u8>(s, 0, y, w * bytes).as_ptr(), into(0, y), w * bytes);
        }
    }
    for y in 0..ch {
        match s.format {
            0 => {
                let to = std::slice::from_raw_parts_mut(into(1, y).cast::<[u8; 2]>(), cw);
                to.iter_mut().zip(row::<u8>(s, 1, y, cw).iter().zip(row::<u8>(s, 2, y, cw))).for_each(|(t, (u, v))| *t = [*u, *v]);
            }
            2 => {
                let to = std::slice::from_raw_parts_mut(into(1, y).cast::<[u16; 2]>(), cw);
                to.iter_mut().zip(row::<u16>(s, 1, y, cw).iter().zip(row::<u16>(s, 2, y, cw))).for_each(|(t, (u, v))| *t = [u << 6, v << 6]);
            }
            _ => std::ptr::copy_nonoverlapping(row::<u8>(s, 1, y, cw * 2 * bytes).as_ptr(), into(1, y), cw * 2 * bytes),
        }
    }
}

/// One copy between a texture's plane and a buffer.
fn place(resource: &ID3D12Resource, kind: D3D12_TEXTURE_COPY_TYPE, at: D3D12_TEXTURE_COPY_LOCATION_0) -> D3D12_TEXTURE_COPY_LOCATION {
    // Borrowed: the description is gone before the resource is.
    D3D12_TEXTURE_COPY_LOCATION { pResource: unsafe { std::mem::transmute_copy(resource) }, Type: kind, Anonymous: at }
}

impl Direct {
    fn card(&self) -> Result<(Arc<Card>, Arc<Passes>), String> {
        let made = || {
            let card = Card::new(&self.device, library(&self.config).as_deref())?;
            let passes = Passes::new(&card.gpu.device)?;
            Ok((Arc::new(card), Arc::new(passes)))
        };
        self.card.get_or_init(made).clone()
    }

    fn uploads(&self) -> MutexGuard<'_, Vec<Upload>> {
        self.uploads.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn picture(&self, w: usize, h: usize) -> Result<Buffer, String> {
        self.pool.lend(|t| (t.w, t.h) == (w, h), || Shared::new(&self.device, w, h, DXGI_FORMAT_P010, true)).map(Buffer)
    }

    /// The frame through the passes and the network, into `to`. The card may still be at it after an error.
    fn pass(&self, card: &Card, net: &mut Loaded, frame: &Frame, look: &Look, to: &Shared) -> Result<(), String> {
        let gpu = &card.gpu;
        let (w, h) = (even(look.w), even(look.h));
        let kind = usize::from(frame.ten);
        if net.inputs[kind].is_none() {
            net.inputs[kind] = Some(Shared::new(&self.device, w, h, [DXGI_FORMAT_NV12, DXGI_FORMAT_P010][kind], false)?);
        }
        let Loaded { passes, graph, inputs, heap, before, after } = net;
        let input = inputs[kind].as_ref().ok_or("no texture")?;
        let (from, to) = (input.ours(gpu)?, to.ours(gpu)?);
        let views = |plane: usize| [[DXGI_FORMAT_R8_UNORM, DXGI_FORMAT_R16_UNORM], [DXGI_FORMAT_R8G8_UNORM, DXGI_FORMAT_R16G16_UNORM]][plane];
        unsafe {
            let step = gpu.device.GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV) as usize;
            let at = |n: usize| D3D12_CPU_DESCRIPTOR_HANDLE { ptr: heap.GetCPUDescriptorHandleForHeapStart().ptr + n * step };
            for plane in 0..2 {
                let read = D3D12_SHADER_RESOURCE_VIEW_DESC {
                    Format: views(plane)[kind],
                    ViewDimension: D3D12_SRV_DIMENSION_TEXTURE2D,
                    Shader4ComponentMapping: D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING,
                    Anonymous: D3D12_SHADER_RESOURCE_VIEW_DESC_0 { Texture2D: D3D12_TEX2D_SRV { MipLevels: 1, PlaneSlice: plane as u32, ..Default::default() } },
                };
                gpu.device.CreateShaderResourceView(from, Some(&read), at(plane));
                let write = D3D12_UNORDERED_ACCESS_VIEW_DESC {
                    Format: views(plane)[1],
                    ViewDimension: D3D12_UAV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D12_UNORDERED_ACCESS_VIEW_DESC_0 { Texture2D: D3D12_TEX2D_UAV { MipSlice: 0, PlaneSlice: plane as u32 } },
                };
                gpu.device.CreateUnorderedAccessView(to, None, Some(&write), at(4 + plane));
            }
            let made = D3D12_SHADER_RESOURCE_VIEW_DESC {
                Format: DXGI_FORMAT_R16_FLOAT,
                ViewDimension: D3D12_SRV_DIMENSION_BUFFER,
                Shader4ComponentMapping: D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING,
                Anonymous: D3D12_SHADER_RESOURCE_VIEW_DESC_0 { Buffer: D3D12_BUFFER_SRV { NumElements: (w * h * 12) as u32, ..Default::default() } },
            };
            gpu.device.CreateShaderResourceView(&graph.output, Some(&made), at(2));
            let given = D3D12_UNORDERED_ACCESS_VIEW_DESC {
                Format: DXGI_FORMAT_R16_FLOAT,
                ViewDimension: D3D12_UAV_DIMENSION_BUFFER,
                Anonymous: D3D12_UNORDERED_ACCESS_VIEW_DESC_0 { Buffer: D3D12_BUFFER_UAV { NumElements: (w * h * 3) as u32, ..Default::default() } },
            };
            gpu.device.CreateUnorderedAccessView(&graph.input, None, Some(&given), at(3));

            let numbers = args(look, frame.ten);
            let dispatch = |l: &ID3D12GraphicsCommandList, pipeline: &ID3D12PipelineState, w: usize, h: usize| {
                l.SetDescriptorHeaps(&[Some(heap.clone())]);
                l.SetComputeRootSignature(&passes.root);
                l.SetPipelineState(pipeline);
                l.SetComputeRoot32BitConstants(0, ARGS, (&raw const numbers).cast(), 0);
                l.SetComputeRootDescriptorTable(1, heap.GetGPUDescriptorHandleForHeapStart());
                l.Dispatch(w.div_ceil(8) as u32, h.div_ceil(8) as u32, 1);
            };
            let (common, reading, writing) = (D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
            before.record(|l| {
                let mut state = common;
                if let What::Memory(m) = &frame.what {
                    transition(l, &[(from, common, D3D12_RESOURCE_STATE_COPY_DEST)]);
                    state = D3D12_RESOURCE_STATE_COPY_DEST;
                    for (plane, lies) in layout(gpu, frame.ten, look.w, look.h).0.into_iter().enumerate() {
                        let texture = place(from, D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX, D3D12_TEXTURE_COPY_LOCATION_0 { SubresourceIndex: plane as u32 });
                        let memory = place(&m.buffer, D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT, D3D12_TEXTURE_COPY_LOCATION_0 { PlacedFootprint: lies });
                        l.CopyTextureRegion(&texture, 0, 0, 0, &memory, None);
                    }
                }
                transition(l, &[(from, state, reading)]);
                dispatch(l, &passes.before, w, h);
                transition(l, &[(from, reading, common)]);
                written(l);
                Ok(())
            })?;
            after.record(|l| {
                // DirectML leaves the output as it wrote it: a buffer falls back to common only after the
                // lists that are given together.
                transition(l, &[(to, common, writing), (&graph.output, writing, reading)]);
                dispatch(l, &passes.after, look.w, look.h);
                transition(l, &[(to, writing, common), (&graph.output, reading, common)]);
                Ok(())
            })?;

            if let What::Surface(texture, slice) = &frame.what {
                // A decoder's surface cannot be shared, and is larger than the picture.
                let part = D3D11_BOX { left: 0, top: 0, front: 0, right: w as u32, bottom: h as u32, back: 1 };
                self.context.CopySubresourceRegion(&input.theirs, 0, 0, 0, 0, texture, *slice, Some(&part));
            }
            // Behind that copy, and behind whatever mpv last drew from the picture that is written now.
            card.behind(&self.context)?;
            gpu.run(&[before, &graph.list, after])
        }
    }

    /// The frame's picture, once it is done. It is waited for here: the time this takes is what the engine
    /// chooses by.
    fn make(&self, net: &mut Net, frame: Frame, look: &Look) -> Result<Buffer, String> {
        let card = net.card.clone();
        if card.lost.load(Ordering::SeqCst) {
            return Err("the graphics card is gone".into());
        }
        let to = self.picture(look.w * 2, look.h * 2)?;
        let made = self.pass(&card, &mut net.has, &frame, look, &to.0);
        if let Err(e) = made {
            card.give_up();
            card.release((to, frame));
            return Err(e);
        }
        if let What::Memory(m) = frame.what {
            let mut kept = self.uploads();
            if kept.len() < KEPT {
                kept.push(m);
            }
        }
        Ok(to)
    }

    unsafe fn memory(&self, s: &Source) -> Option<Frame> {
        let ten = s.format >= 2;
        if !in_memory(s) {
            return None;
        }
        let (card, _) = self.card().ok()?;
        let (planes, bytes) = layout(&card.gpu, ten, s.w as usize, s.h as usize);
        let kept = {
            let mut kept = self.uploads();
            kept.retain(|u| u.bytes == bytes);
            kept.pop()
        };
        let upload = match kept {
            Some(u) => u,
            None => card.gpu.upload(bytes).ok().map(|(buffer, at)| Upload { buffer, at, bytes })?,
        };
        lay(s, upload.at, &planes);
        Some(Frame { ten, what: What::Memory(upload) })
    }
}

impl Backend for Direct {
    type Frame = Frame;
    type Picture = (Buffer, usize, usize);
    type Net = Net;

    fn engines(&self) -> usize {
        1
    }

    fn load(&self, model: Model, _: usize, w: usize, h: usize) -> Result<Net, String> {
        let file = self.config.read(model)?;
        self.build(&onnx::parse(&file)?, w, h)
    }

    fn rehearse(&self, net: &mut Net) -> Result<(), String> {
        let look = net.look;
        self.make(net, Frame { ten: false, what: What::Nothing }, &look).map(drop)
    }

    fn run(&self, net: &mut Net, frame: Frame, look: &Look) -> Result<Self::Picture, String> {
        Ok((self.make(net, frame, look)?, look.w * 2, look.h * 2))
    }
}

impl Direct {
    fn build(&self, net: &onnx::Net, w: usize, h: usize) -> Result<Net, String> {
        let (card, passes) = self.card()?;
        if card.lost.load(Ordering::SeqCst) {
            return Err("the graphics card is gone".into());
        }
        let graph = Graph::new(&card.gpu, net, even(w), even(h), None).inspect_err(|_| card.give_up())?;
        let has = Loaded {
            passes,
            graph,
            inputs: [None, None],
            heap: card.gpu.heap(6)?,
            before: card.gpu.list()?,
            after: card.gpu.list()?,
        };
        Ok(Net { card, look: Look { w, h, matrix: 709, full_range: false, chroma: 0 }, has: ManuallyDrop::new(has) })
    }
}

unsafe extern "C" fn free(opaque: *mut c_void) {
    drop(Box::from_raw(opaque.cast::<Buffer>()));
}

impl Surfaces for Direct {
    unsafe fn keep(&self, s: &Source) -> Option<Frame> {
        if s.w < 1 || s.h < 1 {
            return None;
        }
        match s.kind {
            0 => self.memory(s),
            2 => decoded(&self.device, s).map(|(texture, slice, ten)| Frame { ten, what: What::Surface(texture, slice) }),
            _ => None,
        }
    }

    fn give(&self, (buffer, w, h): Self::Picture) -> crate::filter::Picture {
        let handle = buffer.0.theirs.as_raw();
        crate::filter::Picture { handle, index: 0, w: w as c_int, h: h as c_int, free, opaque: Box::into_raw(Box::new(buffer)).cast() }
    }

    unsafe fn open(config: &Config, device: *mut c_void) -> Result<Arc<Self>, String> {
        let (device, context) = theirs(device)?;
        Ok(Arc::new(Direct { config: config.clone(), device, context, card: OnceLock::new(), pool: Arc::default(), uploads: Mutex::default() }))
    }
}

#[cfg(test)]
mod tests;
