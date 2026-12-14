//! Whether fingers are on the trackpad during a scroll, reported to the page as the `scroll-phase`
//! event (`onScrollPhase` in `host/window.ts`). Version 1's `watch_scroll_phase` (its
//! `macos_chrome.rs`), without Tauri.
//!
//! The DOM has nothing like it: while the fingers rest motionless no `wheel` event arrives at all, so
//! "a pause inside the gesture" cannot be told from its end. Without it, scrubbing by a horizontal
//! scroll resumed playback each time the fingers stopped. So the host reads `NSEvent.phase` itself.
//! Skathi passes the phase on to nothing either.
//!
//! The event comes to the page a frame later than the `wheel` it is about (`emit_to`), which is soon
//! enough for a pause and too late to say what a gesture's first event is. So the monitor also keeps
//! what the last scroll event came from ([`last`]), and the page asks for it from inside its `wheel`
//! handler, which Skathi runs within the same event.
//!
//! The monitor is local and returns every event as it came: the page still gets its `wheel`
//! (a monitor that answers nil takes the event away from the window).

use std::ptr::NonNull;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Once;

use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};

use crate::sys::Id;

/// NSEventMaskScrollWheel.
const SCROLL_WHEEL_MASK: u64 = 1 << 22;
/// NSEventPhase: Began, Stationary, Changed (fingers down); Ended, Cancelled (lifted).
const BEGAN: usize = 1 << 0;
const STATIONARY: usize = 1 << 1;
const CHANGED: usize = 1 << 2;
const ENDED: usize = 1 << 3;
const CANCELLED: usize = 1 << 4;
/// Fingers resting on the trackpad, nothing scrolled yet.
const MAY_BEGIN: usize = 1 << 5;

/// What a scroll event came from, in the words the page reads (`ScrollSource`, wheel.ts).
const SOURCES: [&str; 6] = ["began", "moved", "ended", "momentum", "smooth", "notch"];
/// An index into `SOURCES`; past its end until the first scroll event.
static LAST: AtomicU8 = AtomicU8::new(u8::MAX);

/// A trackpad's (or a Magic Mouse's) gesture has a phase while the fingers are down and a momentum phase
/// after; a wheel has neither, and `precise` tells one that reports pixels (`smooth`) from one that
/// reports lines (`notch`).
fn source(phase: usize, momentum: usize, precise: bool) -> u8 {
    if momentum != 0 {
        3
    } else if phase & (BEGAN | MAY_BEGIN) != 0 {
        0
    } else if phase & (ENDED | CANCELLED) != 0 {
        2
    } else if phase != 0 {
        1
    } else if precise {
        4
    } else {
        5
    }
}

/// What the last scroll event of any of our windows came from; `None` before the first.
pub fn last() -> Option<&'static str> {
    SOURCES.get(usize::from(LAST.load(Ordering::Relaxed))).copied()
}

/// What a scroll event's phase says: `Some(true)` fingers on the trackpad, `Some(false)` lifted,
/// `None` neither (a mouse wheel, which has no phase, and the momentum after lifting, which comes with
/// phase none and its own `momentumPhase`).
pub fn fingers(phase: usize) -> Option<bool> {
    if phase & (BEGAN | STATIONARY | CHANGED) != 0 {
        Some(true)
    } else if phase & (ENDED | CANCELLED) != 0 {
        Some(false)
    } else {
        None
    }
}

/// Keeps what `event` came from for [`last`] and returns its phase.
///
/// # Safety
/// `event` is a live NSEvent of the scroll kind; main thread.
unsafe fn note(event: Id) -> usize {
    // SAFETY: the caller's promise; all three are properties of every scroll event.
    let (phase, momentum, precise): (usize, usize, bool) =
        unsafe { (msg_send![event, phase], msg_send![event, momentumPhase], msg_send![event, hasPreciseScrollingDeltas]) };
    LAST.store(source(phase, momentum, precise), Ordering::Relaxed);
    phase
}

/// The test feed's events (ptrtest.m) go to the view past AppKit's queue, and so past the monitor.
#[no_mangle]
extern "C" fn fpui_scroll_note(event: Id) {
    // SAFETY: ptrtest.m passes the scroll event it has just made, on the main thread.
    unsafe { note(event) };
}

/// From the first call on, `say` hears each scroll event that has a phase. Once per process; main
/// thread (the setup's).
pub fn watch(say: impl Fn(bool) + 'static) {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let block: RcBlock<dyn Fn(NonNull<AnyObject>) -> Id> = RcBlock::new(move |event: NonNull<AnyObject>| -> Id {
            // SAFETY: AppKit calls a local monitor on the main thread with an event alive for the call.
            if let Some(down) = fingers(unsafe { note(event.as_ptr()) }) {
                say(down);
            }
            // The event as it came, or scrolling never reaches the page.
            event.as_ptr()
        });
        // SAFETY: the documented class method, on the main thread; AppKit copies the block and keeps
        // it with the monitor, which lives as long as the process (the token is never removed).
        let _: Id = unsafe { msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: SCROLL_WHEEL_MASK, handler: &*block] };
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_phase_says_fingers_down_lifted_or_nothing() {
        assert_eq!(fingers(BEGAN), Some(true));
        assert_eq!(fingers(CHANGED), Some(true));
        assert_eq!(fingers(STATIONARY), Some(true));
        assert_eq!(fingers(ENDED), Some(false));
        assert_eq!(fingers(CANCELLED), Some(false));
        // A mouse wheel, and the momentum after lifting.
        assert_eq!(fingers(0), None);
        // NSEventPhaseMayBegin: fingers touched, no scroll yet; version 1 did not count it.
        assert_eq!(fingers(MAY_BEGIN), None);
    }

    #[test]
    fn a_source_tells_a_trackpad_from_a_wheel() {
        let name = |phase, momentum, precise| SOURCES[usize::from(source(phase, momentum, precise))];
        assert_eq!(name(MAY_BEGIN, 0, true), "began");
        assert_eq!(name(BEGAN, 0, true), "began");
        assert_eq!(name(CHANGED, 0, true), "moved");
        assert_eq!(name(STATIONARY, 0, true), "moved");
        assert_eq!(name(ENDED, 0, true), "ended");
        assert_eq!(name(CANCELLED, 0, true), "ended");
        // The momentum's own phases, its end included.
        for momentum in [BEGAN, CHANGED, ENDED] {
            assert_eq!(name(0, momentum, true), "momentum");
        }
        assert_eq!(name(0, 0, false), "notch");
        assert_eq!(name(0, 0, true), "smooth");
    }
}
