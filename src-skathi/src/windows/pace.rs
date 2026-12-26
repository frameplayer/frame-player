//! The pace of a live resize (KNOWN-ISSUES 88): at most one size per slot of whole display frames, every slot the
//! same length. A step costs 12-15 ms; sent at whichever refresh comes first after its work, the steps are even at 60
//! Hz and 12.5 to 20.8 ms apart, mixed, at 240 Hz: a resize that goes by jerks.
//!
//! The wait goes on to the refresh that opens the step's slot, the fewest refreshes that hold what a step has cost
//! lately (`slot`). A step that overruns goes out on the next refresh and the slots count on from there. The sizes
//! the pointer gave meanwhile are not queued: the system's loop reads its latest place. `FPUI_RZ_PACE=0`: a single
//! compositor wait.

use std::cell::Cell;
use std::sync::OnceLock;

use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{DwmFlush, DwmGetCompositionTimingInfo, DWM_TIMING_INFO};

pub fn on() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| !std::env::var("FPUI_RZ_PACE").is_ok_and(|v| v == "0"))
}

/// The steps a slot is chosen from.
const KEPT: usize = 24;
/// A slot holds the step's cost and this much more. Small: the compositor's wait at the end of a step takes it to
/// the slot's refresh whenever the step is done before it, so a slot of 4 at 240 Hz holds any step under 16.7 ms.
const MARGIN_MS: f64 = 0.3;
/// A slot shrinks only when the cost is this much under the smaller one.
const ROOM_MS: f64 = 1.0;
/// The costs a slot is first chosen from: fewer say more about the drag's first steps than about the drag.
const FIRST: usize = 8;
/// A step that comes later than this after the last one starts a new run: the pointer rested.
const RESTED_MS: f64 = 120.0;

thread_local! {
    /// Inside a sizing loop (`in_loop`).
    static IN_LOOP: Cell<bool> = const { Cell::new(false) };
    /// When the last step went out (QPC ms): the return of its wait.
    static LAST_OUT: Cell<Option<f64>> = const { Cell::new(None) };
    /// When the window last finished a message (QPC ms), and the time since `LAST_OUT` the thread spent waiting
    /// for the pointer: from the end of the last message before a step to the step's `WM_SIZING`.
    static LAST_END: Cell<f64> = const { Cell::new(0.0) };
    static IDLE: Cell<f64> = const { Cell::new(0.0) };
    /// What the last steps cost: from one wait's return to the next wait's start (ms), a ring.
    static COST: Cell<[f64; KEPT]> = const { Cell::new([0.0; KEPT]) };
    static COST_N: Cell<usize> = const { Cell::new(0) };
    /// The slot in refreshes, kept across loops so a new drag starts where the last one ended.
    static SLOT: Cell<u32> = const { Cell::new(0) };
    /// The slot has grown in this loop: from then on it only grows until the loop ends. A step near a slot's edge
    /// costs more in the smaller slot, so the slot would go 3, 4, 3, … within a drag: the jerk the pacing is there
    /// to end.
    static HELD: Cell<bool> = const { Cell::new(false) };
}

/// The display's refresh period (ms) from the compositor's timing, 1000/60 when unknown.
fn period_ms() -> f64 {
    let mut t = DWM_TIMING_INFO { cbSize: std::mem::size_of::<DWM_TIMING_INFO>() as u32, ..Default::default() };
    // SAFETY: an out parameter; the null window asks for the desktop's composition.
    let ok = unsafe { DwmGetCompositionTimingInfo(HWND::default(), &mut t) }.is_ok();
    if ok && t.rateRefresh.uiNumerator > 0 && t.rateRefresh.uiDenominator > 0 {
        let hz = f64::from(t.rateRefresh.uiNumerator) / f64::from(t.rateRefresh.uiDenominator);
        if (20.0..=1000.0).contains(&hz) {
            return 1000.0 / hz;
        }
    }
    1000.0 / 60.0
}

/// The slot (in refreshes of `period` ms) for steps that cost `costs` (ms), starting from `now`: the fewest refreshes
/// that hold the typical cost (the 75th; the 90th for the first slot) and the margin; 0 (no slot: the next refresh)
/// until `FIRST` costs are known. A step dearer than its slot goes out a refresh late, once, where a slot grown for a
/// few such steps would slow every one. It shrinks only when the 90th cost fits the smaller slot with `ROOM_MS` to
/// spare.
pub fn slot(costs: &[f64], period: f64, now: u32) -> u32 {
    if costs.len() < FIRST || period <= 0.0 {
        return now;
    }
    let mut s = costs.to_vec();
    s.sort_by(|a, b| a.total_cmp(b));
    let at = |p: f64| s[((s.len() - 1) as f64 * p).round() as usize];
    let refreshes = |ms: f64| (ms / period).ceil().max(1.0) as u32;
    if now == 0 {
        // The first slot holds the 90th: one started at the 75th's edge grows within the drag.
        return refreshes(at(0.9) + MARGIN_MS);
    }
    let grow = refreshes(at(0.75) + MARGIN_MS);
    if grow >= now {
        return grow;
    }
    refreshes(at(0.9) + ROOM_MS).min(now)
}

/// The slot after `slot` chose `next` from `now`, with this loop's history: once the slot has grown in a loop it
/// does not shrink again before the loop ends.
fn settle(now: u32, next: u32) -> u32 {
    if now != 0 && next > now {
        HELD.with(|c| c.set(true));
    } else if next < now && HELD.with(Cell::get) {
        return now;
    }
    next
}

/// A sizing loop begins (`true`) or ends: the next step goes out on the next refresh.
pub fn in_loop(on: bool) {
    IN_LOOP.with(|c| c.set(on));
    LAST_OUT.with(|c| c.set(None));
    IDLE.with(|c| c.set(0.0));
    HELD.with(|c| c.set(false));
}

/// The window has finished a message (any, at any depth), inside a sizing loop.
pub fn message_done() {
    if IN_LOOP.with(Cell::get) {
        LAST_END.with(|c| c.set(crate::rz::ms(crate::rz::qpc())));
    }
}

/// A step begins (`WM_SIZING`): the time since the window's last message was the loop waiting for the pointer,
/// which is not the step's cost. A 240 Hz mouse leaves none; a slow drag leaves most of the step.
pub fn step_begins() {
    if !IN_LOOP.with(Cell::get) || LAST_OUT.with(Cell::get).is_none() {
        return;
    }
    let gap = crate::rz::ms(crate::rz::qpc()) - LAST_END.with(Cell::get);
    if gap > 0.0 {
        IDLE.with(|c| c.set(c.get() + gap));
    }
}

/// The wait in `WM_WINDOWPOSCHANGING` for a step of a sizing loop. Returns what was waited for, for the log.
pub fn wait() -> String {
    let now = crate::rz::ms(crate::rz::qpc());
    let last = LAST_OUT.with(Cell::get);
    let period = period_ms();
    let mut note = String::new();
    let idle = IDLE.with(|c| c.replace(0.0));
    if let Some(last) = last.filter(|l| now - l < RESTED_MS) {
        let cost = (now - last - idle).max(0.0);
        let n = COST_N.with(|c| {
            let n = c.get();
            c.set(n + 1);
            n
        });
        COST.with(|c| {
            let mut v = c.get();
            v[n % KEPT] = cost;
            c.set(v);
        });
        let costs: Vec<f64> = COST.with(Cell::get).into_iter().take((n + 1).min(KEPT)).collect();
        let now_slot = SLOT.with(Cell::get);
        let slot = settle(now_slot, slot(&costs, period, now_slot));
        SLOT.with(|c| c.set(slot));
        // Sleep to half a refresh before the slot's refresh, then the compositor's wait takes it to that refresh.
        let until = last + (f64::from(slot) - 0.5) * period;
        if until > now {
            std::thread::sleep(std::time::Duration::from_secs_f64((until - now) / 1000.0));
        }
        note = format!(" slot {slot} period {period:.2} cost {cost:.1} idle {idle:.1}");
    }
    // SAFETY: no arguments; returns when the compositor has finished a frame.
    let _ = unsafe { DwmFlush() };
    LAST_OUT.with(|c| c.set(Some(crate::rz::ms(crate::rz::qpc()))));
    STEPPED.with(|c| c.set(true));
    note
}

thread_local! {
    /// A step's wait has returned and its `WM_WINDOWPOSCHANGED` has not yet come.
    static STEPPED: Cell<bool> = const { Cell::new(false) };
}

/// In `WM_WINDOWPOSCHANGED`: whether this is a paced step's (and it is no longer pending).
pub fn stepped() -> bool {
    STEPPED.with(|c| c.replace(false))
}

/// The step's page at its size, drawn now: the system's loop takes its messages in its own order (the pointer's
/// next move before a paint), so the paint is made part of the step. An engine with nothing new to draw returns
/// at once.
pub fn paint(hwnd: HWND) {
    use windows::Win32::Graphics::Gdi::{RedrawWindow, RDW_INVALIDATE, RDW_NOCHILDREN, RDW_NOERASE, RDW_UPDATENOW};
    // SAFETY: our own window, on its own thread.
    let _ = unsafe { RedrawWindow(Some(hwnd), None, None, RDW_INVALIDATE | RDW_UPDATENOW | RDW_NOERASE | RDW_NOCHILDREN) };
}

#[cfg(test)]
mod tests {
    use super::slot;

    const P240: f64 = 1000.0 / 240.0;
    const P60: f64 = 1000.0 / 60.0;

    #[test]
    fn a_step_of_13_ms_takes_four_refreshes_at_240_hz_and_one_at_60() {
        let c = [12.5, 13.0, 13.5, 12.8, 14.9, 13.1, 12.9, 13.3];
        assert_eq!(slot(&c, P240, 0), 4);
        assert_eq!(slot(&c, P60, 0), 1);
    }

    #[test]
    fn no_slot_from_the_first_few_steps() {
        assert_eq!(slot(&[30.0, 25.0, 13.0], P240, 0), 0);
        assert_eq!(slot(&[30.0, 25.0, 13.0], P240, 4), 4);
    }

    #[test]
    fn a_step_just_under_the_slot_keeps_it() {
        assert_eq!(slot(&[16.2; 8], P240, 0), 4);
    }

    #[test]
    fn a_dearer_step_grows_the_slot_at_once() {
        assert_eq!(slot(&[16.5; 8], P240, 4), 5);
    }

    #[test]
    fn a_cheaper_step_shrinks_it_only_with_room() {
        // 16.0 holds in 4 refreshes (16.7), but without a millisecond to spare: the slot stays at 5.
        assert_eq!(slot(&[16.0; 10], P240, 5), 5);
        assert_eq!(slot(&[15.0; 10], P240, 5), 4);
    }

    #[test]
    fn a_few_dear_steps_do_not_grow_it() {
        let mut c = [13.5; 24];
        c[2] = 16.6;
        c[9] = 20.2;
        c[15] = 16.7;
        c[20] = 16.4;
        assert_eq!(slot(&c, P240, 4), 4);
    }

    #[test]
    fn the_first_slot_holds_the_90th() {
        // A drag's first costs: the 75th fits 3 refreshes at 240 Hz, the 90th does not.
        let c = [16.6, 10.7, 10.3, 10.7, 10.0, 11.5, 14.2, 11.2];
        assert_eq!(slot(&c, P240, 0), 4);
        assert_eq!(slot(&[10.0; 8], P240, 0), 3);
    }

    #[test]
    fn a_slot_grown_in_a_loop_does_not_shrink_again_in_it() {
        super::in_loop(true);
        assert_eq!(super::settle(0, 3), 3);
        assert_eq!(super::settle(4, 3), 3);
        assert_eq!(super::settle(3, 4), 4);
        assert_eq!(super::settle(4, 3), 4);
        assert_eq!(super::settle(4, 5), 5);
        super::in_loop(false);
        super::in_loop(true);
        assert_eq!(super::settle(4, 3), 3);
        super::in_loop(false);
    }

    #[test]
    fn one_slow_step_in_ten_does_not_set_the_slot() {
        let mut c = [13.0; 24];
        c[3] = 30.0;
        assert_eq!(slot(&c, P240, 0), 4);
    }
}
