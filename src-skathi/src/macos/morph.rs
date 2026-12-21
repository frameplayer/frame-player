//! The mini player's way in and out as one animated change of the window's frame (task 15; morph.m).
//!
//! Until beta.72 the way in and out was the frame in one call, the page laid out at the other mode in the
//! same turn, and Skathi's panel swapped in or out around it. On a real Mac the owner saw the stages that
//! leaves room for: the picture squeezed in the mini player, then a window of the wrong shape with the old
//! picture in its middle, then the picture stretched, then the right frame; and a mini player that landed
//! past the screen's edge. Here the window goes from one frame to the other in steps of one display frame,
//! while the picture is mpv's last drawable held and scaled with the window (child.rs `freeze`, as for the
//! fullscreen transition) and the page's views are hidden: there is no page frame to lay out mid-way, so
//! nothing but the picture shows, at its own shape, every frame. At the end the page is shown again
//! (`thaw`), laid out at the frame it has, and mpv draws at the window's size.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::json;

extern "C" {
    fn fpui_morph(
        win: *mut std::ffi::c_void,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        corner: std::ffi::c_int,
        pad: f64,
        ms: f64,
        ease_out: std::ffi::c_int,
        past: std::ffi::c_int,
        clears: std::ffi::c_int,
        step: extern "C" fn(),
        done: extern "C" fn(),
        out: *mut f64,
    ) -> std::ffi::c_int;
    fn fpui_morph_busy() -> std::ffi::c_int;
    fn fpui_window_frame(win: *mut std::ffi::c_void, out: *mut f64) -> std::ffi::c_int;
    fn fpui_window_place(win: *mut std::ffi::c_void, x: f64, y: f64);
    fn fpui_screen_edges(win: *mut std::ffi::c_void, out: *mut std::ffi::c_int) -> std::ffi::c_int;
    fn fpui_mini_drag() -> std::ffi::c_int;
    fn fpui_window_role(role: std::ffi::c_int);
    fn fpui_pointer_place(out: *mut f64);
    fn fpui_morph_install();
    fn fpui_edges_install();
}

/// Skathi's panel takes the frame it is ordered in at, unconstrained by AppKit (morph.m `fp_constrain`), and its
/// edges show the resize cursor while another application is active (edges.m). Once, at start;
/// `FPUI_PANEL_CONSTRAIN=1` and `FPUI_EDGES_OFF=1` leave AppKit's own ways, for measuring against.
pub fn install() {
    let _ = main(|| unsafe {
        fpui_morph_install();
        // And the mini player's resize cursor while another application is active (edges.m).
        fpui_edges_install();
    });
}

/// The picture is held for a way (from `start` until `done`).
static HELD: AtomicBool = AtomicBool::new(false);

/// The next way eases out (`set_ease`), taken by `start`.
static EASE_OUT: AtomicBool = AtomicBool::new(false);

/// The next way is into the mini player's tab past the edge or back from it (`set_ease`), taken by `start`: the
/// picture fills the window whatever its shape (child.rs `stretch`).
static TAB: AtomicBool = AtomicBool::new(false);

/// The way that runs goes into the tab.
static TO_TAB: AtomicBool = AtomicBool::new(false);

/// The next way may end past its screen's edge (`set_ease`), taken by `start`.
static PAST: AtomicBool = AtomicBool::new(false);

/// The easing of the next way alone: `"out"` moves from its first frame and settles at the end (the fit to a
/// picture's shape: under the ease in and out the window stood still for its first frames with the new film's
/// bars beside it, KNOWN-ISSUES 112); `"past"` the same, and the
/// frame is not kept inside the screen (the mini player put away past its edge); `"back"`
/// its way back from there; anything else, the ease in and out of the mini player's ways. Told by the page in the same turn as `start`, which takes it back to the
/// default whatever it was.
pub fn set_ease(ease: &str) {
    EASE_OUT.store(ease == "out" || ease == "past", Ordering::Relaxed);
    PAST.store(ease == "past", Ordering::Relaxed);
    TAB.store(ease == "past" || ease == "back", Ordering::Relaxed);
}

#[no_mangle]
extern "C" fn fpui_morph_window() -> *mut std::ffi::c_void {
    crate::child::window().cast()
}

extern "C" fn step() {
    crate::child::follow();
}

extern "C" fn done() {
    // The way back has cleared it; the way in leaves it to the page's show, unless no hold is there to end in one.
    if HELD.swap(false, Ordering::Relaxed) {
        if !TO_TAB.load(Ordering::Relaxed) {
            crate::child::way_blur_end();
        }
        crate::child::thaw();
    } else {
        crate::child::way_blur_end();
    }
}

fn main<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    if unsafe { libc::pthread_main_np() } != 0 {
        return Some(work());
    }
    crate::sys::on_main(Duration::from_millis(500), work)
}

/// The window's frame to `x, y, w, h` (CSS px, `y` down from the primary screen's top: Skathi's
/// `getBounds`), or to the bottom right corner of its screen's visible frame `pad` in (`corner`), over
/// `ms`. `grow`: the picture is drawn at the size the window ends at from the start (the way out), else
/// at the size it has (the way in: a larger drawable scaled down). The answer is the frame it goes to,
/// inside its screen's visible frame, or null when there is no window to move.
#[allow(clippy::too_many_arguments)]
pub fn start(x: f64, y: f64, w: f64, h: f64, corner: bool, pad: f64, ms: f64, grow: bool) -> serde_json::Value {
    let ease_out = EASE_OUT.swap(false, Ordering::Relaxed);
    let past = PAST.swap(false, Ordering::Relaxed);
    let tab = TAB.swap(false, Ordering::Relaxed);
    let answer = main(move || unsafe {
        let win = crate::child::window();
        if win.is_null() {
            return None;
        }
        let animate = ms > 0.0;
        if animate && !HELD.swap(true, Ordering::Relaxed) {
            let s = crate::child::scale();
            let target = grow.then(|| ((w * s).round().max(1.0) as u32, (h * s).round().max(1.0) as u32));
            // Fill on the way in: a window with bars around the picture shrinks to the picture's shape, and
            // filling crops the bars, never the picture. Fit on the way out, as the window it grows to shows it.
            crate::child::freeze(target, !grow);
            if tab {
                crate::child::stretch();
                // `calm`: a way of one step, with nothing to soften.
                if ms > 50.0 {
                    crate::child::way_blur(past);
                }
            }
        }
        let mut out = [0f64; 4];
        // After the way before this one has ended, which `fpui_morph` sees to: `done` reads it.
        let r = fpui_morph(win.cast(), x, y, w, h, i32::from(corner), pad, ms, i32::from(ease_out), i32::from(past), i32::from(tab && !past), step, done, out.as_mut_ptr());
        TO_TAB.store(tab && past, Ordering::Relaxed);
        if r != 1 {
            crate::child::way_blur_end();
            if HELD.swap(false, Ordering::Relaxed) {
                crate::child::thaw();
            }
        }
        (r != 0).then_some(out)
    })
    .flatten();
    match answer {
        Some([x, y, w, h]) => json!({ "x": x, "y": y, "width": w, "height": h }),
        None => serde_json::Value::Null,
    }
}

/// A way runs.
pub fn busy() -> bool {
    main(|| unsafe { fpui_morph_busy() != 0 }).unwrap_or(false)
}

/// The frame of the window the picture is in (CSS px, `y` down from the primary screen's top) and its
/// screen's scale, or null with no window. Not Skathi's `getBounds()`, which answers the window whose frame
/// is being committed: in a click on a menu's row, the menu's own window.
pub fn frame() -> serde_json::Value {
    let answer = main(|| unsafe {
        let win = crate::child::window();
        let mut out = [0f64; 5];
        (!win.is_null() && fpui_window_frame(win.cast(), out.as_mut_ptr()) != 0).then_some(out)
    })
    .flatten();
    match answer {
        Some([x, y, w, h, scale]) => json!({ "x": x, "y": y, "width": w, "height": h, "scale": scale }),
        None => serde_json::Value::Null,
    }
}

/// The window moved to `x, y` (as `start`'s), its size kept, past the screen's edge too.
pub fn place(x: f64, y: f64) {
    let _ = main(move || unsafe {
        let win = crate::child::window();
        if !win.is_null() {
            fpui_window_place(win.cast(), x, y);
        }
    });
}

/// The window follows the pointer from here until the button is let go (mini_drag.m), where it is the mini player's or
/// its tab's: 2. 0 where it is not, and the system's own drag takes it; 1 where it is with no button held.
pub fn drag() -> i32 {
    main(|| unsafe { fpui_mini_drag() }).unwrap_or(0)
}

/// What the window is now, `window`, `mini` or `tab`: whose drag is ours, and which has no edges to resize by.
pub fn set_role(role: &str) {
    let role = match role {
        "tab" => 2,
        "mini" => 1,
        _ => 0,
    };
    let _ = main(move || unsafe { fpui_window_role(role) });
}

/// Where the pointer is on the screens (AppKit's points), whichever window it is over.
pub fn pointer() -> serde_json::Value {
    match main(|| {
        let mut out = [0f64; 2];
        unsafe { fpui_pointer_place(out.as_mut_ptr()) };
        out
    }) {
        Some([x, y]) => json!({ "x": x, "y": y }),
        None => serde_json::Value::Null,
    }
}

/// The sides of the window's screen with nothing beyond them, `{left, right}`: no Dock and no other screen
/// (morph.m), or null with no window.
pub fn edges() -> serde_json::Value {
    let answer = main(|| unsafe {
        let win = crate::child::window();
        let mut out = [0 as std::ffi::c_int; 2];
        (!win.is_null() && fpui_screen_edges(win.cast(), out.as_mut_ptr()) != 0).then_some(out)
    })
    .flatten();
    match answer {
        Some([left, right]) => json!({ "left": left != 0, "right": right != 0 }),
        None => serde_json::Value::Null,
    }
}
