//! mpv's picture as the backdrop of the page's glass: Skathi's layer picture (`Layer::picture`).
//!
//! `FPUI_GLASS=slang` (the default): while the control bar's effect reads the picture, the render
//! thread hands each drawable to that surface in the command buffer that presents it (backdrop.m).
//! Skathi copies it after a GPU wait on our event and composites it under the page.
//!
//! The strip (`FPUI_GLASS_STRIP`, CSS px, default 320; 0 = the whole picture): only the bottom rows
//! of the drawable are handed over, to save memory; Root.svelte places them with `object-position:
//! 50% 100%`. ASSUMPTION: every backdrop reader lies, with its effect's reach, within the strip; one
//! higher up sees no video. A floating bar dragged up takes the strip with it ([`set_strip_want`]).

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

extern "C" {
    fn fp_backdrop_prepare(
        cb: *mut c_void,
        src: *mut c_void,
        strip: u32,
        released: u64,
        out: *mut *mut c_void,
        event: *mut *mut c_void,
        value: *mut u64,
        hdr: *mut i32,
    ) -> i32;
    fn fp_backdrop_set_release(slot: i32, value: u64);
    fn fp_backdrop_bytes() -> i64;
    fn fp_backdrop_trim(released: u64);
    fn fp_backdrop_flush_held() -> u64;
    fn fp_backdrop_held_seq() -> u64;
    fn fp_backdrop_tex_size(tex: *mut c_void, w: *mut u32, h: *mut u32);
    fn fp_backdrop_release_held(upto: u64, page: u64, at: f64);
    fn fp_backdrop_not_before() -> f64;
    fn fp_backdrop_hold(drawable: *mut c_void, seq: u64, fallback_ms: f64);
    fn fp_backdrop_hold_stats(out: *mut i64, ms: *mut f64);
    fn fp_backdrop_watch_window(window: *mut c_void);
}

thread_local! {
    /// The render thread's: the drawable `on_present` just handed over should be held (its sequence).
    static HOLD: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(None) };
}

/// Present-with-page: a drawable is held and presented with the page frame that took its picture, so
/// glass and video change on the same refresh; 50 ms fallback.
///
/// `FPUI_GLASS_SYNC`: `at` at the page frame's target always, `paused` so while paused only, `1` at
/// the submit always, `0` never. Unset, `at`; with a display link asked for by `FPUI_FRAME_SOURCE`,
/// `paused`.
///
/// With `MetalFrameSource::NextDrawable` (app.rs, the default) a page frame has no target and `at`
/// presents at the submit, 5-8 ms later than unheld. A display link's target would put a playing
/// video 60-100 ms behind the audio and starve the drawable pool at 60 fps, hence `paused` there.
///
/// The hold costs HEVC 2160p60 in fullscreen 1-2 dropped frames in 2.3 s (M3 Max): the drawable is
/// out of a pool of two for some 13.5 ms. A third drawable (FPUI_CHILD_DRAWABLES=3) ends the drops
/// but paces the frames less evenly, and a shorter fallback does not help.
#[derive(Clone, Copy, PartialEq)]
enum Sync {
    Off,
    /// Presented right after the page frame that took its picture was submitted.
    Submit,
    /// Presented for that page frame's display target.
    Target,
    /// `Target` while mpv is paused, `Off` while it plays (`paused`).
    TargetPaused,
}

fn sync_mode() -> Sync {
    static S: OnceLock<Sync> = OnceLock::new();
    *S.get_or_init(|| match std::env::var("FPUI_GLASS_SYNC").as_deref() {
        Ok("0") | Ok("off") => Sync::Off,
        Ok("1") => Sync::Submit,
        Ok("paused") => Sync::TargetPaused,
        Ok("at") => Sync::Target,
        // Unset: what suits the window's frame source (app.rs).
        _ => match std::env::var("FPUI_FRAME_SOURCE").as_deref() {
            Ok("auto") | Ok("link") => Sync::TargetPaused,
            _ => Sync::Target,
        },
    })
}

/// mpv's `pause`, as the render thread read it for the frame it presents (mpv.rs).
static PAUSED: AtomicBool = AtomicBool::new(false);

/// Render thread, before presenting a frame: whether mpv is paused.
pub fn set_paused(paused: bool) {
    PAUSED.store(paused, Ordering::Relaxed);
}

/// What this frame's hold is, if any: the mode, resolved for paused or playing.
fn hold_mode() -> Sync {
    match sync_mode() {
        Sync::TargetPaused if PAUSED.load(Ordering::Relaxed) => Sync::Target,
        Sync::TargetPaused => Sync::Off,
        m => m,
    }
}



/// Render thread: the host time an unheld present must not precede (a held drawable presented for
/// a time still ahead, `page_submitted`), or 0.
pub fn not_before() -> f64 {
    unsafe { fp_backdrop_not_before() }
}

/// Render thread, after `on_present`: `Some(seq)` when the present must be held for the page.
pub fn take_hold() -> Option<u64> {
    HOLD.with(|h| h.take())
}

/// Render thread: hold `drawable` (after its command buffer was committed) for the page.
pub fn hold(drawable: *mut c_void, seq: u64) {
    unsafe { fp_backdrop_hold(drawable, seq, 50.0) };
}

/// (page, fallback, superseded) presents of held drawables since the last call, and the time
/// held (avg, max ms).
pub fn hold_stats() -> ([i64; 3], [f64; 2]) {
    let mut o = [0i64; 3];
    let mut ms = [0f64; 2];
    unsafe { fp_backdrop_hold_stats(o.as_mut_ptr(), ms.as_mut_ptr()) };
    (o, ms)
}

/// What the page must do before a held drawable may go with it.
#[derive(Clone, Copy)]
struct Held {
    /// Our sequence (backdrop.m's hold).
    seq: u64,
    /// The picture surface's frame id.
    frame: u64,
    /// Presented for the page frame's target (else right after its submit).
    at_target: bool,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);
static SEQ: AtomicU64 = AtomicU64::new(0);
static COPYING: AtomicBool = AtomicBool::new(false);
/// The picture holds a frame (handed over since the start).
static HAS_FRAME: AtomicBool = AtomicBool::new(false);
/// `child::ms()` of the last present, and of the last redraw asked for, as f64 bits.
static LAST_PRESENT: AtomicU64 = AtomicU64::new(0);
static LAST_KICK: AtomicU64 = AtomicU64::new(0);
/// The size of the frame the picture keeps (w << 32 | h).
static KEPT_SIZE: AtomicU64 = AtomicU64::new(0);
/// The last frames handed over and the size of the drawable each was copied from, in device px (`size_of`): which
/// window a page frame's picture was drawn for. A few are enough: a page frame takes one of the last two or three.
static SIZES: Mutex<[(u64, (u32, u32)); 8]> = Mutex::new([(0, (0, 0)); 8]);
/// The picture frame the last page frame composited (`LayerFrame.picture`), 0 for none.
static TAKEN: AtomicU64 = AtomicU64::new(0);
/// The picture frame handed over last while read; 0 after an unread one.
static HANDED: AtomicU64 = AtomicU64::new(0);
/// A video frame went to the screen while nobody read the picture and was not handed over: the
/// kept frame may be an older picture than the one on screen.
static CONTENT_STALE: AtomicBool = AtomicBool::new(false);

pub fn enabled() -> bool {
    crate::glass::mode().starts_with("slang")
}

/// The video layer's picture surface, when this run draws the bar with the Slang effect.
pub fn picture() -> Option<&'static skathi::SurfaceHandle> {
    static PICTURE: OnceLock<skathi::SurfaceHandle> = OnceLock::new();
    enabled().then(|| {
        PICTURE.get_or_init(|| {
            let surface = skathi::surface("fpui-video-picture");
            // A frame drawn without a backdrop reading the picture: a held drawable would only wait
            // for the 50 ms fallback, a visible stall at every hide. Present it now. UI thread.
            let watch = surface.on_change(|_, event| {
                if let skathi::SurfaceEvent::Changed(info) = event {
                    if !info.visible {
                        flush_held(crate::child::ms(), "the page stopped reading the picture");
                    } else if RETURNED.swap(false, Ordering::Relaxed) {
                        // The first read after the window came back (`fp_backdrop_window_seen`): a present
                        // handed over while read wakes the page for a frame that takes it.
                        crate::child::kick();
                    }
                }
            });
            // For the life of the process.
            std::mem::forget(watch);
            watch_reads(surface.clone());
            surface
        })
    })
}

/// The strip the page asks for, in CSS px ([`set_strip_want`]); 0 until it asks.
static STRIP_WANT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// The page's floating control bar stands higher than the strip reaches (`glass_strip`, app.rs): the strip
/// grows up to the bar's top and the effect's reach, and back to its own height when the bar comes down.
pub fn set_strip_want(css: u32) {
    // a paused picture presents nothing of itself: draw it again, so the new strip is handed over now
    if STRIP_WANT.swap(css, Ordering::Relaxed) != css {
        crate::child::kick();
    }
}

/// The strip's height in CSS px (`FPUI_GLASS_STRIP`, or taller where the page asks), 0 for the whole picture.
fn strip_css() -> f64 {
    static S: OnceLock<f64> = OnceLock::new();
    let base = *S.get_or_init(|| {
        std::env::var("FPUI_GLASS_STRIP").ok().and_then(|v| v.trim().parse::<f64>().ok()).map_or(320.0, |v| v.max(0.0))
    });
    if base <= 0.0 {
        return 0.0;
    }
    base.max(STRIP_WANT.load(Ordering::Relaxed) as f64)
}

/// The strip in the drawable's rows (device px), 0 for the whole picture. A strip as tall as the
/// drawable (the mini player) is the whole picture (backdrop.m).
fn strip_rows() -> u32 {
    let css = strip_css();
    if css <= 0.0 {
        return 0;
    }
    (css * crate::child::scale()).round().max(1.0) as u32
}

/// `child::ms()` of the last hand-over, as f64 bits: the ring is kept for 2 s after it while
/// unread, so the resize steps of a start or a show do not remake it.
static LAST_HAND: AtomicU64 = AtomicU64::new(0);

/// Skathi's release event, as the render thread last asked for it: `page_submitted` runs inside
/// Skathi's present and only reads the event's value, not the surface.
static EVENT: Mutex<Option<skathi::MetalEvent>> = Mutex::new(None);

/// Render thread: Skathi's release event's value now; every copy with a release value at or under
/// it is done.
fn released(picture: &skathi::SurfaceHandle) -> u64 {
    match picture.release_event() {
        Ok(e) => {
            let v = e.signaled_value();
            *EVENT.lock().unwrap() = Some(e);
            v
        }
        Err(_) => 0,
    }
}

/// Any thread: the release event's value, from the event the render thread last had.
fn released_cached() -> u64 {
    EVENT.lock().unwrap().as_ref().map_or(0, |e| e.signaled_value())
}

/// UI thread (`Layer::frame_submitted`): a page frame was handed to Core Animation, and it
/// composited picture frame `taken` (`None`: it read no picture). A held drawable goes when that
/// page frame took its picture or a newer one: at once (`FPUI_GLASS_SYNC=1`) or for the page
/// frame's display target (`at`, when Skathi has one). A page frame that took no picture lets it go
/// at once.
pub fn page_submitted(page: u64, taken: Option<u64>, target_ns: Option<u64>) {
    if picture().is_none() {
        return;
    }
    TAKEN.store(taken.unwrap_or(0), Ordering::Relaxed);
    let held = unsafe { fp_backdrop_held_seq() };
    if held == 0 {
        return;
    }
    let now = crate::child::ms();
    let Some(taken) = taken else {
        flush_held(now, "the page frame took no picture");
        return;
    };
    let Some(h) = *HELD.lock().unwrap() else { return };
    if h.seq != held || taken < h.frame {
        return;
    }
    // Core Animation shows a drawable at the first refresh at or after its time: 1 ms early.
    let at = match (h.at_target, target_ns) {
        (true, Some(t)) => t.saturating_sub(1_000_000) as f64 / 1e9,
        _ => 0.0,
    };
    unsafe { fp_backdrop_release_held(held, h.frame, at) };
    if log_on() {
        eprintln!("[fpui backdrop] t={now:.1} held seq {held} (picture {}) presented with page frame {page} (took {taken}) at {at:.4}", h.frame);
    }
}

/// The size in device px of the drawable picture frame `frame` was copied from, if it is one of the last handed over.
pub fn size_of(frame: u64) -> Option<(u32, u32)> {
    SIZES.lock().unwrap().iter().find(|(f, _)| *f == frame && frame != 0).map(|(_, s)| *s)
}

/// The size of the drawable the frame the picture keeps was copied from ((0, 0) before the first): what a page frame
/// drawn now composites.
pub fn kept_size() -> (u32, u32) {
    let s = KEPT_SIZE.load(Ordering::Relaxed);
    ((s >> 32) as u32, s as u32)
}

/// The drawable size of the picture the last page frame composited, if it composited one of the last handed over:
/// what the page shows under its glass now (the kept one may be newer, handed over and not yet taken).
pub fn taken_size() -> Option<(u32, u32)> {
    size_of(TAKEN.load(Ordering::Relaxed))
}

/// A backdrop reads the picture now: page frames composite it under the glass.
pub fn read_now() -> bool {
    picture().is_some_and(|p| p.info().visible)
}

/// FPUI_PAGE_LOG: the submit times (`LayerFrame.submitted_at`) of the first page frames that took
/// each picture, until `FrameEvent::Presented` names the picture.
static PAGE_SUBMITS: Mutex<std::collections::VecDeque<(u64, u64)>> = Mutex::new(std::collections::VecDeque::new());

/// UI thread (child.rs, FPUI_PAGE_LOG): a page frame that composited `picture` was submitted.
pub fn page_log_submit(picture: u64, submitted_at: u64) {
    let mut q = PAGE_SUBMITS.lock().unwrap();
    if q.back().is_some_and(|(p, _)| *p >= picture) {
        return;
    }
    q.push_back((picture, submitted_at));
    while q.len() > 256 {
        q.pop_front();
    }
}

fn page_log_take(picture: u64) -> Option<u64> {
    let mut q = PAGE_SUBMITS.lock().unwrap();
    while let Some(&(p, at)) = q.front() {
        if p > picture {
            break;
        }
        q.pop_front();
        if p == picture {
            return Some(at);
        }
    }
    None
}

/// FPUI_BENCH=1 (mpv.rs `bench::start`): the presented times of the page frames that took pictures.
pub fn bench_pages() {
    let Some(picture) = picture() else { return };
    let watch = picture.on_frame(|event| {
        if let skathi::FrameEvent::Presented { frame, shown_at, .. } = event {
            extern "C" {
                fn fp_bench_page_shown(id: u64, at: u64);
            }
            // FPUI_PAGE_LOG: from the submit of the first page frame that took this picture to
            // the refresh it was shown on.
            if let Some(submitted) = page_log_take(frame) {
                eprintln!("[page] shown picture {frame} {:.2} ms after its submit", (shown_at as f64 - submitted as f64) / 1e6);
            }
            unsafe { fp_bench_page_shown(frame, shown_at) };
        }
    });
    std::mem::forget(watch);
}

/// The picture is empty only before the first copy, and older than the screen only when playback
/// went on unread and then stopped. In either case, while it is read and nothing was presented for
/// 40 ms, ask mpv for one redraw of its current frame (`child::kick`), at most every 150 ms.
fn watch_reads(picture: skathi::SurfaceHandle) {
    std::thread::Builder::new()
        .name("fpui-backdrop-watch".into())
        .spawn(move || loop {
            // Before mpv's render thread exists (the start screen) there is nothing to keep or redraw:
            // a slow look.
            if !crate::child::drawing() {
                std::thread::sleep(std::time::Duration::from_millis(250));
                continue;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
            let visible = picture.info().visible;
            if !visible
                && crate::child::ms() - f64::from_bits(LAST_HAND.load(Ordering::Relaxed)) > 2000.0
                && unsafe { fp_backdrop_bytes() } > 0
            {
                unsafe { fp_backdrop_trim(released_cached()) };
                if log_on() {
                    eprintln!("[fpui backdrop] t={:.1} unread for 2 s: ring freed ({} KiB left)", crate::child::ms(), unsafe { fp_backdrop_bytes() } / 1024);
                }
            }
            if !visible || (HAS_FRAME.load(Ordering::Acquire) && !CONTENT_STALE.load(Ordering::Relaxed)) {
                continue;
            }
            let now = crate::child::ms();
            let presented = f64::from_bits(LAST_PRESENT.load(Ordering::Relaxed));
            let kicked = f64::from_bits(LAST_KICK.load(Ordering::Relaxed));
            if now - presented > 40.0 && now - kicked > 150.0 {
                LAST_KICK.store(now.to_bits(), Ordering::Relaxed);
                if log_on() {
                    eprintln!("[fpui backdrop] t={now:.1} read with no picture: redraw asked");
                }
                crate::child::kick();
            }
        })
        .ok();
}

fn log_on() -> bool {
    static L: OnceLock<bool> = OnceLock::new();
    *L.get_or_init(|| std::env::var("FPUI_GLASS_LOG").is_ok())
}

/// Render thread: `texture` to the picture, written by `cb`. The frame id and its release value.
fn hand_over(picture: &skathi::SurfaceHandle, cb: *mut c_void, texture: *mut c_void) -> Option<(u64, u64, (u32, u32), bool)> {
    let (mut out, mut event, mut value, mut hdr) = (std::ptr::null_mut(), std::ptr::null_mut(), 0u64, 0i32);
    let slot = unsafe { fp_backdrop_prepare(cb, texture, strip_rows(), released(picture), &mut out, &mut event, &mut value, &mut hdr) };
    if slot < -1 {
        return None;
    }
    let (mut w, mut h) = (0u32, 0u32);
    unsafe { fp_backdrop_tex_size(texture, &mut w, &mut h) };
    // SAFETY: `out` is a live MTLTexture (the drawable's, or our ring's) and `event` our
    // MTLSharedEvent, both on the device the command buffer is on.
    match unsafe { picture.present_metal_texture(out, Some((event, value))) } {
        Ok(p) => {
            unsafe { fp_backdrop_set_release(slot, p.release) };
            LAST_HAND.store(crate::child::ms().to_bits(), Ordering::Relaxed);
            KEPT_SIZE.store((u64::from(w) << 32) | u64::from(h), Ordering::Relaxed);
            {
                let mut sizes = SIZES.lock().unwrap();
                sizes[(p.frame % 8) as usize] = (p.frame, (w, h));
            }
            HAS_FRAME.store(true, Ordering::Release);
            Some((p.frame, p.release, (w, h), hdr != 0))
        }
        Err(e) => {
            static LAST: AtomicU64 = AtomicU64::new(0);
            let now = crate::child::ms();
            // One line a second at most: a Busy surface refuses every frame until it catches up.
            if now - f64::from_bits(LAST.load(Ordering::Relaxed)) > 1000.0 {
                LAST.store(now.to_bits(), Ordering::Relaxed);
                eprintln!("[fpui backdrop] t={now:.1} the picture refused a frame: {e}");
            }
            None
        }
    }
}

/// Render thread, in the command buffer that presents `texture` (the drawable's).
pub fn on_present(cb: *mut c_void, texture: *mut c_void) {
    let Some(picture) = picture() else { return };
    let now = crate::child::ms();
    let gap = now - f64::from_bits(LAST_PRESENT.swap(now.to_bits(), Ordering::Relaxed));
    if !picture.info().visible {
        flush_held(now, "unread");
        HANDED.store(0, Ordering::Relaxed);
        // Nobody reads it: stop handing frames over, but Skathi keeps the last one, so glass shown
        // again over a paused video has it from its first frame.
        if COPYING.swap(false, Ordering::Relaxed) && log_on() {
            eprintln!("[fpui backdrop] t={now:.1} unread: copying stopped, last frame kept");
        }
        // The kept frame must stay the picture on screen, at its size: Skathi maps it onto the
        // layer's placement now. So a present at another size (a resize, a fullscreen change) or
        // one that follows no other for 100 ms (a redraw of a paused picture) is handed over even
        // unread; playing frames are not, and mark the kept one as older than the screen
        // (`watch_reads`).
        let (mut w, mut h) = (0u32, 0u32);
        unsafe { fp_backdrop_tex_size(texture, &mut w, &mut h) };
        let size = (u64::from(w) << 32) | u64::from(h);
        let resized = KEPT_SIZE.load(Ordering::Relaxed) != size;
        // The first present after the window came back into sight (`fp_backdrop_window_seen`).
        let returned = REFRESH.swap(false, Ordering::Relaxed);
        if resized || gap > 100.0 || returned {
            let handed = hand_over(picture, cb, texture);
            CONTENT_STALE.store(handed.is_none(), Ordering::Relaxed);
            if log_on() {
                eprintln!("[fpui backdrop] t={now:.1} unread present handed over ({w}x{h}, resized {resized}, gap {gap:.0} ms, back in sight {returned}, frame {:?})", handed.map(|h| h.0));
            }
        } else {
            CONTENT_STALE.store(true, Ordering::Relaxed);
            if log_on() {
                eprintln!("[fpui backdrop] t={now:.1} present gap {gap:.1} ms unread");
            }
        }
        return;
    }
    CONTENT_STALE.store(false, Ordering::Relaxed);
    REFRESH.store(false, Ordering::Relaxed);
    // Present-with-page only while the page takes the frames (`LayerFrame.picture` reached the one
    // handed over last): a drawable held for a page that is not composing them would stall until
    // the 50 ms fallback and step the picture back.
    let last = HANDED.load(Ordering::Relaxed);
    let taking = last == 0 || TAKEN.load(Ordering::Relaxed) >= last;
    let seq = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let handed = hand_over(picture, cb, texture);
    // a refused copy (every ring slot still awaiting release) is retried by the watchdog: a paused picture
    // would otherwise keep the old frame, or the old strip, until something else redraws it
    CONTENT_STALE.store(handed.is_none(), Ordering::Relaxed);
    HANDED.store(handed.map_or(0, |h| h.0), Ordering::Relaxed);
    // One still held from paused time goes now; `not_before` keeps the first playing frame from
    // overtaking a drawable presented for a target still ahead.
    let mode = hold_mode();
    let hold = handed.is_some() && mode != Sync::Off && taking;
    if let (true, Some((frame, _, _, _))) = (hold, handed) {
        *HELD.lock().unwrap() = Some(Held { seq, frame, at_target: mode == Sync::Target });
        HOLD.with(|h| h.set(Some(seq)));
    } else {
        flush_held(now, "not taken");
    }
    if log_on() {
        let (frame, size, hdr) = handed.map_or((0, (0, 0), false), |h| (h.0, h.2, h.3));
        eprintln!(
            "[fpui backdrop] t={now:.1} present seq {seq} frame {frame} {}x{} hdr {hdr} gap {gap:.1} ms read, {}",
            size.0, size.1, if hold { "held for the page" } else { "unheld" }
        );
    }
    if !COPYING.swap(true, Ordering::Relaxed) && log_on() {
        eprintln!("[fpui backdrop] t={:.1} read: copying (ring {} KiB)", crate::child::ms(), unsafe { fp_backdrop_bytes() } / 1024);
    }
}

/// Render thread: a drawable of a new size is about to be shown with its layer's frame (child.rs
/// `first_of_size`); one still held for the page goes first, and must not be overtaken.
pub fn flush_for_resize() {
    if unsafe { fp_backdrop_held_seq() } != 0 {
        flush_held(crate::child::ms(), "a new size");
    }
}

fn flush_held(now: f64, why: &str) {
    let seq = unsafe { fp_backdrop_flush_held() };
    if seq != 0 && log_on() {
        eprintln!("[fpui backdrop] t={now:.1} held seq {seq} presented ({why})");
    }
}

pub fn ring_bytes() -> i64 {
    unsafe { fp_backdrop_bytes() }
}

/// UI thread, once per window (child.rs `attach`): what the window can be seen as is followed.
pub fn watch_window(window: *mut c_void) {
    unsafe { fp_backdrop_watch_window(window) };
}

/// mpv's render context is gone (mpv.rs `unload`): the glass's picture is the last film's, and goes with it.
pub fn forget() {
    HAS_FRAME.store(false, Ordering::Release);
    CONTENT_STALE.store(false, Ordering::Relaxed);
    KEPT_SIZE.store(0, Ordering::Relaxed);
    HANDED.store(0, Ordering::Relaxed);
    if let Some(p) = picture() {
        p.clear();
        unsafe { fp_backdrop_trim(released(p)) };
    }
}

/// `FPUI_GLASS_RETURN=0`: the picture is not handed over anew when the window comes back into sight.
fn return_on() -> bool {
    static R: OnceLock<bool> = OnceLock::new();
    *R.get_or_init(|| std::env::var("FPUI_GLASS_RETURN").map_or(true, |v| v != "0"))
}

/// The window can be seen (its occlusion state, as last heard).
static SEEN: AtomicBool = AtomicBool::new(true);
/// The next present is handed over although nobody reads the picture yet (render thread, `on_present`).
static REFRESH: AtomicBool = AtomicBool::new(false);
/// The picture's next first read asks for a present of its own (UI thread, the surface's watcher).
static RETURNED: AtomicBool = AtomicBool::new(false);

/// What a change of the window's being seen asks of the picture: `true` when it has to be handed over anew,
/// which is when a window that could not be seen can be again and the picture holds a frame.
fn return_refresh(was_seen: bool, seen: bool, has_frame: bool) -> bool {
    seen && !was_seen && has_frame
}

/// UI thread (backdrop.m, the window's occlusion state): the window can or cannot be seen (KNOWN-ISSUES 63).
/// Unseen, the page reads no picture and the kept one grows old; back in sight, the page's first frame would
/// composite it. So the frame on screen is drawn once more now and handed over unread; should the page's
/// frame come first, the picture's first read asks for one present more, which wakes the page.
#[unsafe(no_mangle)]
pub extern "C" fn fp_backdrop_window_seen(seen: i32) {
    let seen = seen != 0;
    let was = SEEN.swap(seen, Ordering::Relaxed);
    if !enabled() || !return_on() || !return_refresh(was, seen, HAS_FRAME.load(Ordering::Acquire)) {
        return;
    }
    REFRESH.store(true, Ordering::Relaxed);
    RETURNED.store(true, Ordering::Relaxed);
    if log_on() {
        eprintln!("[fpui backdrop] t={:.1} the window is back in sight: redraw asked, to be handed over unread", crate::child::ms());
    }
    crate::child::kick();
}

#[cfg(test)]
mod tests {
    use super::return_refresh;

    #[test]
    fn the_picture_is_handed_over_anew_only_when_the_window_comes_back_with_a_frame() {
        assert!(return_refresh(false, true, true));
        // Still in sight (another occlusion notice with nothing changed), going out of sight, staying out.
        assert!(!return_refresh(true, true, true));
        assert!(!return_refresh(true, false, true));
        assert!(!return_refresh(false, false, true));
        // Nothing was ever handed over: there is no old picture to replace.
        assert!(!return_refresh(false, true, false));
    }
}
