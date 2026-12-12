//! Whether fingers are on the trackpad during a scroll, reported to the page as the `scroll-phase`
//! event (`onScrollPhase` in `host/window.ts`). Version 1's `watch_scroll_phase` (its
//! `macos_chrome.rs`), without Tauri.
//!
//! The DOM has nothing like it: while the fingers rest motionless no `wheel` event arrives at all, so
//! "a pause inside the gesture" cannot be told from its end. Without it, scrubbing by a horizontal
//! scroll resumed playback each time the fingers stopped. So the host reads `NSEvent.phase` itself.
//! Skathi passes the phase on to nothing either.
//!
//! The monitor is local and returns every event as it came: the page still gets its `wheel`
//! (a monitor that answers nil takes the event away from the window).

use std::ptr::NonNull;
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

/// From the first call on, `say` hears each scroll event that has a phase. Once per process; main
/// thread (the setup's).
pub fn watch(say: impl Fn(bool) + 'static) {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let block: RcBlock<dyn Fn(NonNull<AnyObject>) -> Id> = RcBlock::new(move |event: NonNull<AnyObject>| -> Id {
            // SAFETY: AppKit calls a local monitor on the main thread with an event alive for the call;
            // `phase` is an NSUInteger property of every scroll event.
            let phase: usize = unsafe { msg_send![event.as_ptr(), phase] };
            if let Some(down) = fingers(phase) {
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
        assert_eq!(fingers(1 << 5), None);
    }
}
