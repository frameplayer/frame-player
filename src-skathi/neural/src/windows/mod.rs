//! DirectML as a backend, on the card the player already draws with. A frame never leaves it: Direct3D 11,
//! which decodes and draws, hands it to Direct3D 12 in a texture both have open, and takes the picture back
//! the same way. `gpu` has the device, `graph` the network, `convert.hlsl` the colours.

mod gpu;
mod graph;

use std::ffi::{c_int, c_void};
use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use windows::core::Interface;
use windows::Win32::Foundation::{CloseHandle, HMODULE};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Direct3D12::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIAdapter, IDXGIDevice, IDXGIFactory1, IDXGIResource1, DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_SHARED_RESOURCE_READ, DXGI_SHARED_RESOURCE_WRITE};

use crate::engine::{Backend, Look};
use crate::filter::{Config, Source, Surfaces};
use crate::onnx;
use crate::pack::{self, Model};
use gpu::{got, said, transition, written, Args, Dml, Gpu, List, ARGS};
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

/// Asked once: the devices made to find out take a moment.
pub fn support() -> Support {
    static KNOWN: OnceLock<Support> = OnceLock::new();
    *KNOWN.get_or_init(|| {
        let card = || -> Result<ID3D12Device, String> {
            unsafe {
                let first = CreateDXGIFactory1::<IDXGIFactory1>().and_then(|f| f.EnumAdapters1(0)).map_err(said)?;
                if first.GetDesc1().map_err(said)?.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
                    return Err("no graphics card".into());
                }
                gpu::device(&first.cast().map_err(said)?)
            }
        };
        match card() {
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

/// A texture that both Direct3Ds have open.
struct Shared {
    theirs: ID3D11Texture2D,
    ours: ID3D12Resource,
    w: usize,
    h: usize,
}
// Textures and their devices are free-threaded; the context, which is not, is protected in `open`.
unsafe impl Send for Shared {}

impl Shared {
    fn new(device: &ID3D11Device, gpu: &Gpu, w: usize, h: usize, format: DXGI_FORMAT, written: bool) -> Result<Shared, String> {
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
            let theirs = got(made, t, "a texture")?;
            let handle = theirs.cast::<IDXGIResource1>().and_then(|r| r.CreateSharedHandle(None, (DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE).0, None)).map_err(said)?;
            let mut r = None;
            let opened = gpu.device.OpenSharedHandle(handle, &mut r);
            let _ = CloseHandle(handle);
            Ok(Shared { theirs, ours: got(opened, r, "a shared texture")?, w, h })
        }
    }
}

/// The pictures mpv is done with, for the next ones. mpv keeps some past the filter's end, and those are let
/// go of with the last of them.
#[derive(Default)]
struct Pool(Mutex<Vec<Shared>>);

/// More than mpv and the engine hold at once.
const KEPT: usize = 8;

impl Pool {
    fn free(&self) -> MutexGuard<'_, Vec<Shared>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn take(&self, w: usize, h: usize) -> Option<Shared> {
        let mut free = self.free();
        free.retain(|t| (t.w, t.h) == (w, h));
        free.pop()
    }
}

/// A finished picture, P010, which goes back to the pool when it is dropped.
pub struct Buffer {
    texture: ManuallyDrop<Shared>,
    pool: Arc<Pool>,
}

impl Drop for Buffer {
    fn drop(&mut self) {
        // SAFETY: taken once, here.
        let texture = unsafe { ManuallyDrop::take(&mut self.texture) };
        let mut free = self.pool.free();
        if free.len() < KEPT {
            free.push(texture);
        }
    }
}

impl Buffer {
    /// The picture in memory, its 10 bits at the bottom of 16 and the colours apart, for `neural-lab`.
    pub fn yuv420p10(&self, w: usize, h: usize) -> Vec<u8> {
        let (has_w, has_h) = (self.texture.w, self.texture.h);
        assert!(w <= has_w && h <= has_h, "{w}x{h} of a picture of {has_w}x{has_h}");
        self.read(w, h).unwrap_or_default().iter().flat_map(|v| v.to_le_bytes()).collect()
    }

    fn read(&self, w: usize, h: usize) -> Result<Vec<u16>, String> {
        let from = &self.texture.theirs;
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
            let row = |y: usize| std::slice::from_raw_parts(m.pData.cast::<u8>().add(y * m.RowPitch as usize).cast::<u16>(), w);
            let mut out: Vec<u16> = (0..h).flat_map(|y| row(y).iter().map(|v| v >> 6)).collect();
            for first in 0..2 {
                out.extend((h..h + h / 2).flat_map(|y| row(y).iter().skip(first).step_by(2).map(|v| v >> 6)));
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
    card: OnceLock<Result<Arc<Card>, String>>,
    pool: Arc<Pool>,
    uploads: Mutex<Vec<Upload>>,
}
// The context is the one thing here that is not free-threaded; `open` has it protected.
unsafe impl Send for Direct {}
unsafe impl Sync for Direct {}

struct Card {
    gpu: Gpu,
    /// `Gpu::theirs`, as Direct3D 11 has it.
    fence: ID3D11Fence,
    /// It stopped answering, or was taken away: nothing more is given to it.
    lost: AtomicBool,
}
unsafe impl Send for Card {}
unsafe impl Sync for Card {}

impl Card {
    fn new(device: &ID3D11Device, config: &Config) -> Result<Card, String> {
        unsafe {
            let adapter: IDXGIAdapter = device.cast::<IDXGIDevice>().and_then(|d| d.GetAdapter()).map_err(said)?;
            // Only where it is part of the pack, and so was checked with it: any other file of that name is not loaded.
            let library = (support() == Support::Library).then(|| pack::DIRECTML.path(&config.models));
            let gpu = Gpu::new(&adapter, library.as_deref())?;
            let handle = gpu.shared_fence()?;
            let mut f = None;
            let opened = device.cast::<ID3D11Device5>().and_then(|d| d.OpenSharedFence(handle, &mut f));
            let _ = CloseHandle(handle);
            Ok(Card { fence: got(opened, f, "a shared fence")?, gpu, lost: AtomicBool::new(false) })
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
    fn card(&self) -> Result<Arc<Card>, String> {
        self.card.get_or_init(|| Card::new(&self.device, &self.config).map(Arc::new)).clone()
    }

    fn uploads(&self) -> MutexGuard<'_, Vec<Upload>> {
        self.uploads.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn picture(&self, card: &Card, w: usize, h: usize) -> Result<Buffer, String> {
        let texture = match self.pool.take(w, h) {
            Some(t) => t,
            None => Shared::new(&self.device, &card.gpu, w, h, DXGI_FORMAT_P010, true)?,
        };
        Ok(Buffer { texture: ManuallyDrop::new(texture), pool: self.pool.clone() })
    }

    /// The frame through the passes and the network, into `to`. The card may still be at it after an error.
    fn pass(&self, card: &Card, net: &mut Loaded, frame: &Frame, look: &Look, to: &Shared) -> Result<(), String> {
        let gpu = &card.gpu;
        let (w, h) = (even(look.w), even(look.h));
        let kind = usize::from(frame.ten);
        if net.inputs[kind].is_none() {
            net.inputs[kind] = Some(Shared::new(&self.device, gpu, w, h, [DXGI_FORMAT_NV12, DXGI_FORMAT_P010][kind], false)?);
        }
        let Loaded { graph, inputs, heap, before, after } = net;
        let from = inputs[kind].as_ref().ok_or("no texture")?;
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
                gpu.device.CreateShaderResourceView(&from.ours, Some(&read), at(plane));
                let write = D3D12_UNORDERED_ACCESS_VIEW_DESC {
                    Format: views(plane)[1],
                    ViewDimension: D3D12_UAV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D12_UNORDERED_ACCESS_VIEW_DESC_0 { Texture2D: D3D12_TEX2D_UAV { MipSlice: 0, PlaneSlice: plane as u32 } },
                };
                gpu.device.CreateUnorderedAccessView(&to.ours, None, Some(&write), at(4 + plane));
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
                l.SetComputeRootSignature(&gpu.root);
                l.SetPipelineState(pipeline);
                l.SetComputeRoot32BitConstants(0, ARGS, (&raw const numbers).cast(), 0);
                l.SetComputeRootDescriptorTable(1, heap.GetGPUDescriptorHandleForHeapStart());
                l.Dispatch(w.div_ceil(8) as u32, h.div_ceil(8) as u32, 1);
            };
            let (common, reading, writing) = (D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
            before.record(|l| {
                let mut state = common;
                if let What::Memory(m) = &frame.what {
                    transition(l, &[(&from.ours, common, D3D12_RESOURCE_STATE_COPY_DEST)]);
                    state = D3D12_RESOURCE_STATE_COPY_DEST;
                    for (plane, lies) in layout(gpu, frame.ten, look.w, look.h).0.into_iter().enumerate() {
                        let texture = place(&from.ours, D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX, D3D12_TEXTURE_COPY_LOCATION_0 { SubresourceIndex: plane as u32 });
                        let memory = place(&m.buffer, D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT, D3D12_TEXTURE_COPY_LOCATION_0 { PlacedFootprint: lies });
                        l.CopyTextureRegion(&texture, 0, 0, 0, &memory, None);
                    }
                }
                transition(l, &[(&from.ours, state, reading)]);
                dispatch(l, &gpu.before, w, h);
                transition(l, &[(&from.ours, reading, common)]);
                written(l);
                Ok(())
            })?;
            after.record(|l| {
                // DirectML leaves the output as it wrote it: a buffer falls back to common only after the
                // lists that are given together.
                transition(l, &[(&to.ours, common, writing), (&graph.output, writing, reading)]);
                dispatch(l, &gpu.after, look.w, look.h);
                transition(l, &[(&to.ours, writing, common), (&graph.output, reading, common)]);
                Ok(())
            })?;

            if let What::Surface(texture, slice) = &frame.what {
                // A decoder's surface cannot be shared, and is larger than the picture.
                let part = D3D11_BOX { left: 0, top: 0, front: 0, right: w as u32, bottom: h as u32, back: 1 };
                self.context.CopySubresourceRegion(&from.theirs, 0, 0, 0, 0, texture, *slice, Some(&part));
            }
            // Behind that copy, and behind whatever mpv last drew from the picture that is written now.
            let value = gpu.their_value.fetch_add(1, Ordering::SeqCst) + 1;
            self.context.Signal(&card.fence, value).map_err(said)?;
            self.context.Flush();
            gpu.queue.Wait(&gpu.theirs, value).map_err(said)?;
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
        let to = self.picture(&card, look.w * 2, look.h * 2)?;
        let made = self.pass(&card, &mut net.has, &frame, look, &to.texture);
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

    unsafe fn surface(&self, s: &Source) -> Option<Frame> {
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
        let own = texture.GetDevice().is_ok_and(|t| t.as_raw() == self.device.as_raw());
        (large && own).then(|| Frame { ten, what: What::Surface(texture.clone(), slice) })
    }

    unsafe fn memory(&self, s: &Source) -> Option<Frame> {
        let ten = s.format >= 2;
        let used = if s.format % 2 == 0 { 3 } else { 2 };
        if !(0..4).contains(&s.format) || s.planes[..used].iter().any(|p| p.is_null()) {
            return None;
        }
        let card = self.card().ok()?;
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
        let file = std::fs::read(self.config.path(model)).map_err(|e| e.to_string())?;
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
        let card = self.card()?;
        if card.lost.load(Ordering::SeqCst) {
            return Err("the graphics card is gone".into());
        }
        let graph = Graph::new(&card.gpu, net, even(w), even(h)).inspect_err(|_| card.give_up())?;
        let has = Loaded {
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
            2 => self.surface(s),
            _ => None,
        }
    }

    fn give(&self, (buffer, w, h): Self::Picture) -> crate::filter::Picture {
        let handle = buffer.texture.theirs.as_raw();
        crate::filter::Picture { handle, index: 0, w: w as c_int, h: h as c_int, free, opaque: Box::into_raw(Box::new(buffer)).cast() }
    }

    unsafe fn open(config: &Config, device: *mut c_void) -> Result<Arc<Self>, String> {
        let device = match ID3D11Device::from_raw_borrowed(&device) {
            Some(d) => d.clone(),
            None => {
                let mut d = None;
                let made = D3D11CreateDevice(None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut d), None, None);
                got(made, d, "Direct3D 11")?
            }
        };
        let context = device.GetImmediateContext().map_err(said)?;
        // mpv's threads use the context while the engine's does.
        let _ = context.cast::<ID3D11Multithread>().map_err(said)?.SetMultithreadProtected(true);
        let context = context.cast().map_err(said)?;
        Ok(Arc::new(Direct { config: config.clone(), device, context, card: OnceLock::new(), pool: Arc::default(), uploads: Mutex::default() }))
    }
}

#[cfg(test)]
mod tests;
