//! The layer under `<sk-layer name="preview">`: the preview core's frame (preview.rs) in the seekbar's hover tip,
//! or a storyboard cell as its PQ picture, as a visual in Skathi's underlay, over the video's visual and under the
//! page.
//!
//! One composition swap chain carries both, of the picture's size and kind (8-bit sRGB, or HDR10), presented before
//! the hover is answered, so the element never shows a picture older than its answer; another device or size makes
//! it again. `frame` is clipped to the element's box with its radii and opacity; inside it `visual`, the chain, is
//! offset and scaled. Placement goes on screen with Skathi's own commit; only a new chain is committed here.

use std::sync::{Mutex, OnceLock};

use windows::core::Interface;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use super::preview::{Frame, Gpu};

#[derive(Default)]
struct Tip {
    /// Skathi's composition device and underlay, from the last `attach`.
    device: Option<IDCompositionDevice>,
    underlay: Option<IDCompositionVisual>,
    frame: Option<IDCompositionVisual>,
    clip: Option<IDCompositionRectangleClip>,
    fade: Option<IDCompositionEffectGroup>,
    visual: Option<IDCompositionVisual>,
    added: bool,
    /// The picture: the chain, the device it is on, its size and kind.
    chain: Option<IDXGISwapChain1>,
    chain_dev: Option<ID3D11Device>,
    size: (u32, u32),
    hdr: bool,
    /// The chain is the visual's content: not until its first picture is presented and `SetContent`
    /// took it, so a chain whose first present failed is attached by the next one.
    attached: bool,
    /// The chain holds a presented picture: `attach` puts it on a visual made since (the page mounts the
    /// element after the first cell of an HDR file is presented).
    presented: bool,
    /// The element's last placement, `None` hidden.
    placed: Option<skathi::LayerPlacement>,
    /// The core this chain's device belongs to has closed: let the chain go once hidden.
    orphan: bool,
    /// Why the last answer's picture did not go on the chain; `None`: it did.
    failed: Option<String>,
    attaches: u32,
    places: u32,
}
unsafe impl Send for Tip {}

fn tip() -> &'static Mutex<Tip> {
    static TIP: OnceLock<Mutex<Tip>> = OnceLock::new();
    TIP.get_or_init(|| Mutex::new(Tip::default()))
}

/// `FPUI_PREVIEW_LOG=1`: the layer's attaches and placements, with the core's answers (preview_host.rs).
fn log() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("FPUI_PREVIEW_LOG").is_some())
}

fn ms() -> f64 {
    skathi::monotonic_ns() as f64 / 1e6
}

/// Whether a frame can be shown: the window composes through DirectComposition. Known from the video's own
/// layer, which attaches long before the first hover.
pub fn ready() -> bool {
    VIDEO_COMPOSES.load(std::sync::atomic::Ordering::Relaxed)
}

/// Set by the video's layer when it attaches (mpv.rs `SkVideoLayer::attach`).
pub static VIDEO_COMPOSES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether the last answer's picture is on the layer.
pub fn shown() -> Result<(), String> {
    tip().lock().unwrap().failed.clone().map_or(Ok(()), Err)
}

/// The core closed: its last picture stays while the element is shown, and the chain (with the
/// device it holds) goes once hidden.
pub fn core_closed() {
    let mut t = tip().lock().unwrap();
    t.orphan = true;
    if t.placed.is_none() {
        unsafe { t.release() };
    }
}

/// The page's requests for this layer, by their number (`asked`): the newest asked, the newest exact frame
/// asked, and the newest whose picture went on the chain.
static ASKED: AtomicU64 = AtomicU64::new(0);
static EXACT_SEQ: AtomicU64 = AtomicU64::new(0);
static NEWEST: AtomicU64 = AtomicU64::new(0);

/// The page asks for a picture on this layer, request `seq`, told before the request goes: a cell
/// (`thumb_show`) or (`exact`) the frame under a resting cursor. A cell asked before the newest exact frame,
/// or the core's frame once something was asked after it, stays off the chain.
pub fn asked(seq: u64, exact: bool) {
    ASKED.fetch_max(seq, Ordering::AcqRel);
    if exact {
        EXACT_SEQ.fetch_max(seq, Ordering::AcqRel);
    }
}

/// The cells' device, made at the first cell on the adapter Skathi composes on (mpv.rs `SKATHI_ADAPTER`).
fn cell_gpu() -> Result<Arc<Gpu>, String> {
    static GPU: Mutex<Option<Arc<Gpu>>> = Mutex::new(None);
    let mut g = GPU.lock().unwrap();
    if let Some(gpu) = g.as_ref() {
        return Ok(gpu.clone());
    }
    let luid = (*super::SKATHI_ADAPTER.lock().unwrap()).ok_or("playback has no device yet")?;
    let gpu = Arc::new(Gpu::new(None, Some(luid))?);
    *g = Some(gpu.clone());
    Ok(gpu)
}

/// A PQ picture of thumbs.rs (`pq_cell_words`, R10G10B10A2 words), from a worker: a storyboard cell, or
/// (`exact`) the frame under a resting cursor, written into the chain and presented. One older than the
/// last shown, or asked before the newest exact frame, is dropped.
///
/// `tone`: mpv tone-maps this file (tonemap.rs), so the picture is mapped the same way first, in place,
/// before the layer's lock and only for a request that is still the newest.
pub fn show_cell(words: &mut [u32], size: (u32, u32), seq: u64, exact: bool, tone: Option<&super::tonemap::Lut>) -> Result<(), String> {
    if size.0 == 0 || size.1 == 0 || words.len() < (size.0 * size.1) as usize {
        return Err("an empty cell".into());
    }
    let stale = || (!exact && seq < EXACT_SEQ.load(Ordering::Acquire)) || NEWEST.load(Ordering::Acquire) > seq;
    if let Some(lut) = tone {
        if stale() {
            return Ok(());
        }
        let t0 = std::time::Instant::now();
        lut.map_words(words);
        if log() {
            eprintln!("[fpui preview] t={:.0}ms cell {seq} tone-mapped in {:.2} ms ({}x{})", ms(), t0.elapsed().as_secs_f64() * 1e3, size.0, size.1);
        }
    }
    let gpu = cell_gpu()?;
    // Checked under the layer's lock: `thumb_show` runs on a pool of workers, and an older cell that passed
    // the check first could otherwise reach the chain after a newer one.
    let mut t = tip().lock().unwrap();
    if (!exact && seq < EXACT_SEQ.load(Ordering::Acquire)) || NEWEST.fetch_max(seq, Ordering::AcqRel) > seq {
        return Ok(());
    }
    let r = unsafe { t.present_words(&gpu, words, size) };
    if let Err(e) = &r {
        eprintln!("[fpui preview] the layer, a cell: {e}");
    }
    r
}

/// An answered hover's picture, from the core's control thread: copied into the layer's chain and presented.
/// Not once a cell was asked after it (the cursor moved on): the answer stands, its picture stays off.
pub fn show(f: &Frame) {
    let mut t = tip().lock().unwrap();
    if ASKED.load(Ordering::Acquire) > EXACT_SEQ.load(Ordering::Acquire) {
        t.failed = None;
        return;
    }
    t.failed = unsafe { t.present(f) }.err();
    if let Some(e) = &t.failed {
        eprintln!("[fpui preview] the layer: {e}");
    }
}

impl Tip {
    unsafe fn present(&mut self, f: &Frame) -> Result<(), String> {
        let (w, h) = f.size;
        if w == 0 || h == 0 {
            return Err("an empty frame".into());
        }
        let same = self.chain_for(f.gpu, f.size, f.hdr)?;
        self.orphan = false;
        let chain = self.chain.as_ref().unwrap();
        {
            let _g = f.gpu.lock();
            let buf: ID3D11Texture2D = chain.GetBuffer(0).map_err(|e| format!("GetBuffer: {e}"))?;
            f.gpu.context().CopyResource(&buf, f.texture);
            chain.Present(0, DXGI_PRESENT(0)).ok().map_err(|e| format!("Present: {e}"))?;
        }
        self.presented = true;
        self.show_chain(same)
    }

    /// A cell's words into the chain (HDR10, made on the cells' device if it is not), presented.
    unsafe fn present_words(&mut self, gpu: &Gpu, words: &[u32], (w, h): (u32, u32)) -> Result<(), String> {
        let same = self.chain_for(gpu, (w, h), true)?;
        let chain = self.chain.as_ref().unwrap();
        {
            let _g = gpu.lock();
            let buf: ID3D11Texture2D = chain.GetBuffer(0).map_err(|e| format!("GetBuffer: {e}"))?;
            gpu.context().UpdateSubresource(&buf, 0, None, words.as_ptr().cast(), w * 4, 0);
            chain.Present(0, DXGI_PRESENT(0)).ok().map_err(|e| format!("Present: {e}"))?;
        }
        self.presented = true;
        self.show_chain(same)
    }

    /// The chain for a picture of this size and kind on `gpu`'s device: the one there is, or a new one.
    /// Whether it is the one there was.
    unsafe fn chain_for(&mut self, gpu: &Gpu, (w, h): (u32, u32), hdr: bool) -> Result<bool, String> {
        let same = self.chain.is_some() && self.chain_dev.as_ref() == Some(&gpu.dev) && self.size == (w, h) && self.hdr == hdr;
        if !same {
            let desc = DXGI_SWAP_CHAIN_DESC1 {
                Width: w,
                Height: h,
                // The core's texture's format: the copy is one CopyResource.
                Format: if hdr { DXGI_FORMAT_R10G10B10A2_UNORM } else { DXGI_FORMAT_R8G8B8A8_UNORM },
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                BufferCount: 2,
                Scaling: DXGI_SCALING_STRETCH,
                SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
                AlphaMode: DXGI_ALPHA_MODE_IGNORE,
                ..Default::default()
            };
            let factory = gpu.factory()?;
            let chain = factory.CreateSwapChainForComposition(&gpu.dev, &desc, None).map_err(|e| format!("CreateSwapChainForComposition: {e}"))?;
            if hdr {
                chain
                    .cast::<IDXGISwapChain3>()
                    .and_then(|c3| c3.SetColorSpace1(DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020))
                    .map_err(|e| format!("SetColorSpace1 (HDR10): {e}"))?;
            }
            if log() {
                eprintln!("[fpui preview] t={:.0}ms layer chain {w}x{h} {}", ms(), if hdr { "R10G10B10A2, HDR10" } else { "R8G8B8A8, sRGB (8-bit)" });
            }
            self.chain = Some(chain);
            self.attached = false;
            self.presented = false;
            self.chain_dev = Some(gpu.dev.clone());
            self.size = (w, h);
            self.hdr = hdr;
        }
        Ok(same)
    }

    /// A new chain goes on the visual, with the scale for its size, in one commit; so does one that is not
    /// on it yet. An error when the visual refused it: the picture is not on screen. With no visual yet,
    /// `attach` puts the chain on the one it makes.
    unsafe fn show_chain(&mut self, same: bool) -> Result<(), String> {
        if same && self.attached {
            return Ok(());
        }
        let set = match (&self.visual, &self.chain) {
            (Some(v), Some(chain)) => Some(v.SetContent(chain).map_err(|e| format!("SetContent: {e}"))),
            _ => None,
        };
        self.attached = matches!(set, Some(Ok(())));
        self.apply();
        if let Some(d) = &self.device {
            let _ = d.Commit();
        }
        set.unwrap_or(Ok(()))
    }

    /// The visuals as the last placement says; no commit (Skathi's, or `present`'s).
    unsafe fn apply(&mut self) {
        let (Some(underlay), Some(frame), Some(clip), Some(visual)) = (&self.underlay, &self.frame, &self.clip, &self.visual) else { return };
        match self.placed {
            Some(p) if self.chain.is_some() => {
                let [x, y, w, h] = p.bounds;
                // What of the box is visible (an ancestor's clip), and the box's own rounded corners.
                let (l, t) = (x.max(p.clip[0]), y.max(p.clip[1]));
                let (r, b) = ((x + w).min(p.clip[0] + p.clip[2]), (y + h).min(p.clip[1] + p.clip[3]));
                let _ = clip.SetLeft2(l);
                let _ = clip.SetTop2(t);
                let _ = clip.SetRight2(r.max(l));
                let _ = clip.SetBottom2(b.max(t));
                let [tl, tr, br, bl] = p.radii;
                let _ = clip.SetTopLeftRadiusX2(tl);
                let _ = clip.SetTopLeftRadiusY2(tl);
                let _ = clip.SetTopRightRadiusX2(tr);
                let _ = clip.SetTopRightRadiusY2(tr);
                let _ = clip.SetBottomRightRadiusX2(br);
                let _ = clip.SetBottomRightRadiusY2(br);
                let _ = clip.SetBottomLeftRadiusX2(bl);
                let _ = clip.SetBottomLeftRadiusY2(bl);
                let _ = visual.SetOffsetX2(x);
                let _ = visual.SetOffsetY2(y);
                let (sx, sy) = (w / self.size.0.max(1) as f32, h / self.size.1.max(1) as f32);
                let _ = visual.SetTransform2(&windows_numerics::Matrix3x2 { M11: sx, M12: 0.0, M21: 0.0, M22: sy, M31: 0.0, M32: 0.0 });
                // Opacity through an effect only when the element is faded: an opaque one is drawn straight.
                match (&self.fade, p.opacity < 0.999) {
                    (Some(fade), true) => {
                        let _ = fade.SetOpacity2(p.opacity.max(0.0));
                        let _ = frame.SetEffect(fade);
                    }
                    _ => {
                        let _ = frame.SetEffect(None::<&IDCompositionEffect>);
                    }
                }
                if !self.added {
                    // In front of every sibling in the underlay (`false` with no reference), so over the
                    // video's visual.
                    self.added = underlay.AddVisual(frame, false, None::<&IDCompositionVisual>).is_ok();
                }
            }
            _ => {
                if self.added {
                    let _ = underlay.RemoveVisual(frame);
                    self.added = false;
                }
            }
        }
    }

    unsafe fn release(&mut self) {
        if let Some(v) = &self.visual {
            let _ = v.SetContent(None::<&windows::core::IUnknown>);
        }
        self.chain = None;
        self.attached = false;
        self.presented = false;
        self.chain_dev = None;
        self.size = (0, 0);
        self.orphan = false;
        if log() {
            eprintln!("[fpui preview] t={:.0}ms layer chain released", ms());
        }
    }
}

pub struct PreviewLayer;

impl skathi::Layer for PreviewLayer {
    fn attach(&mut self, host: &skathi::LayerHost) {
        let mut t = tip().lock().unwrap();
        t.attaches += 1;
        unsafe {
            if let (true, Some(underlay), Some(frame)) = (t.added, &t.underlay, &t.frame) {
                let _ = underlay.RemoveVisual(frame);
            }
            t.added = false;
            (t.device, t.underlay, t.frame, t.clip, t.fade, t.visual) = (None, None, None, None, None, None);
            let Some(c) = host.composition else {
                eprintln!("[fpui preview] attach {}: window {} has no DirectComposition", t.attaches, host.window);
                return;
            };
            let device = IDCompositionDevice::from_raw_borrowed(&c.device.as_ptr()).cloned();
            let underlay = IDCompositionVisual::from_raw_borrowed(&c.underlay.as_ptr()).cloned();
            let made = device.as_ref().and_then(|d| {
                let frame = d.CreateVisual().ok()?;
                let clip = d.CreateRectangleClip().ok()?;
                let visual = d.CreateVisual().ok()?;
                frame.SetClip(&clip).ok()?;
                // The rounded clip's edge antialiased; the frame scaled with a filter, not by nearest pixels.
                let _ = frame.SetBorderMode(DCOMPOSITION_BORDER_MODE_SOFT);
                let _ = visual.SetBitmapInterpolationMode(DCOMPOSITION_BITMAP_INTERPOLATION_MODE_LINEAR);
                frame.AddVisual(&visual, false, None::<&IDCompositionVisual>).ok()?;
                let fade = d.CreateEffectGroup().ok();
                Some((frame, clip, visual, fade))
            });
            if log() {
                eprintln!("[fpui preview] t={:.0}ms attach {}: window {}, visuals made {}", ms(), t.attaches, host.window, made.is_some());
            }
            let Some((frame, clip, visual, fade)) = made else { return };
            // A chain with a picture goes on the new visual; one whose first present failed is not shown yet:
            // the next present attaches it.
            if let Some(chain) = t.chain.clone().filter(|_| t.presented) {
                t.attached = visual.SetContent(&chain).is_ok();
            }
            (t.device, t.underlay, t.frame, t.clip, t.fade, t.visual) = (device, underlay, Some(frame), Some(clip), fade, Some(visual));
            t.apply();
        }
    }

    fn place(&mut self, placement: Option<skathi::LayerPlacement>) {
        let mut t = tip().lock().unwrap();
        t.places += 1;
        if log() {
            eprintln!(
                "[fpui preview] t={:.0}ms place {}: {:?} (frame {}x{})",
                ms(),
                t.places,
                placement.as_ref().map(|p| (p.bounds, p.clip, p.radii[0], p.scale, p.opacity)),
                t.size.0,
                t.size.1
            );
        }
        t.placed = placement;
        unsafe {
            t.apply();
            if placement.is_none() && t.orphan {
                t.release();
            }
        }
    }
}
