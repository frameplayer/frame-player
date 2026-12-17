//! When a turn of the layer route starts, in `video-sync=display-resample` (ROADMAP-v2 V2-22).
//!
//! `vo_libmpv` has no vsync timestamps: mpv counts each `mpv_render_context_report_swap` as one refresh
//! and times every frame by that count. A refresh with no report is invisible to it (the frame on screen
//! stays a refresh longer than mpv thinks), and with frame blending (`interpolation=yes`) the weights of
//! every later blend are computed for the wrong moment (docs/native-frames.md, "display-sync analysis").
//! The render thread therefore reports as soon as `mpv_render_context_render` returns (`FPUI_SWAP_AT=present`
//! for the old place, after the present) and plans its turns here:
//!
//! - A turn starts at its refresh's phase point (half a refresh minus the running render time after the
//!   vblank, so the present lands near the middle of the refresh), one refresh after the last turn's.
//! - mpv's update arriving a little after that point still gets the refresh: a turn may start up to
//!   `late` past it (`FPUI_LATE_MS`, 3 ms by default, never more than a third of a refresh so render and
//!   present still make the compositor's latch; 0: never late) instead of waiting a whole refresh.
//! - Past that, the refreshes skipped are counted as lost (nothing reported them to mpv).
//!
//! `FPUI_PACE_DIV=N` (developer switch, 1–8) turns once every N refreshes and tells mpv the display runs at
//! its rate / N: a 240 Hz panel paced as a 60 Hz one (each present held for four refreshes by the
//! compositor), which is how the 60 Hz cadence is measured on a faster display.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

/// mpv blends frames now (`interpolation=yes` while `video-sync` is a display mode), as the control
/// thread last read it: every refresh is then drawn, a repeat included, because a repeat is a new blend.
pub static BLENDING: AtomicBool = AtomicBool::new(false);

/// Turns paced, refreshes lost between them, turns that started past their phase point.
pub static TURNS: AtomicU64 = AtomicU64::new(0);
pub static LOST: AtomicU64 = AtomicU64::new(0);
pub static LATE: AtomicU64 = AtomicU64::new(0);

/// `FPUI_PACE_DIV`: refreshes per turn, 1 unless set (clamped to 1–8).
pub fn divisor() -> u64 {
    std::env::var("FPUI_PACE_DIV").ok().and_then(|v| v.parse::<u64>().ok()).unwrap_or(1).clamp(1, 8)
}

/// `FPUI_LATE_MS`: how late a turn may start, in ns (3 ms unless set).
pub fn late_from_env() -> u64 {
    let ms: f64 = std::env::var("FPUI_LATE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(3.0);
    (ms.max(0.0) * 1e6) as u64
}

/// `FPUI_SWAP_AT=present`: report the swap after the present, as before V2-22.
pub fn report_at_present() -> bool {
    std::env::var("FPUI_SWAP_AT").is_ok_and(|v| v == "present")
}

/// A gap longer than this is a pause (no update came), not a loss.
const GAP_NS: u64 = 250_000_000;

/// One turn as planned: when to start (monotonic ns), how many refreshes before it went unreported, and
/// whether it starts past its phase point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Turn {
    pub at: u64,
    pub lost: u64,
    pub late: bool,
}

pub struct Pacer {
    div: u64,
    late: u64,
    /// The phase point the last turn was planned for.
    last: Option<u64>,
}

impl Pacer {
    pub fn new(div: u64, late: u64) -> Self {
        Pacer { div: div.max(1), late, last: None }
    }

    /// Plans the next turn from the display's last vblank and refresh period, the running render time and
    /// the time now (all ns of the same monotonic clock).
    pub fn plan(&mut self, now: u64, vblank: u64, period: u64, render: u64) -> Turn {
        let period = period.max(1);
        let step = period * self.div;
        let origin = vblank + (period / 2).saturating_sub(render);
        let late = self.late.min(period / 3);
        // The phase point of the refresh nearest to `t`.
        let grid = |t: u64| -> u64 {
            if t >= origin {
                origin + (t - origin + period / 2) / period * period
            } else {
                origin.saturating_sub((origin - t + period / 2) / period * period)
            }
        };
        let (mut at, continuing) = match self.last {
            Some(last) if now.saturating_sub(last) < GAP_NS => (grid(last + step), true),
            _ => {
                // The first turn after a pause: the first phase point no further back than `late`.
                let from = now.saturating_sub(late);
                let at = if from <= origin { origin - (origin - from) / period * period } else { origin + (from - origin).div_ceil(period) * period };
                (at, false)
            }
        };
        let mut lost = 0;
        if now > at + late {
            let k = (now - at - late).div_ceil(step);
            at = grid(at + k * step);
            if continuing {
                lost = k * self.div;
            }
        }
        self.last = Some(at);
        Turn { at: at.max(now), lost, late: now > at }
    }

    /// Counts a planned turn.
    pub fn count(turn: &Turn) {
        TURNS.fetch_add(1, Ordering::Relaxed);
        LOST.fetch_add(turn.lost, Ordering::Relaxed);
        if turn.late {
            LATE.fetch_add(1, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: u64 = 16_666_667; // 60 Hz
    const MS: u64 = 1_000_000;

    #[test]
    fn turns_once_a_refresh_at_the_phase_point() {
        let mut p = Pacer::new(1, 3 * MS);
        // Render 2 ms: the phase point is 6.33 ms after the vblank.
        let t = p.plan(1000 * P + MS, 1000 * P, P, 2 * MS);
        assert_eq!(t.at, 1000 * P + P / 2 - 2 * MS);
        assert_eq!((t.lost, t.late), (0, false));
        // Right after the turn (render done): the next refresh's point, never the same refresh again.
        let t2 = p.plan(t.at + 2 * MS, 1000 * P, P, 2 * MS);
        assert_eq!(t2.at, t.at + P);
        assert_eq!(t2.lost, 0);
    }

    #[test]
    fn a_late_update_keeps_its_refresh() {
        let mut p = Pacer::new(1, 3 * MS);
        let t = p.plan(1000 * P, 1000 * P, P, 2 * MS);
        // The update for the next refresh arrives 2 ms past its point: start now, nothing lost.
        let due = t.at + P;
        let t2 = p.plan(due + 2 * MS, 1001 * P, P, 2 * MS);
        assert_eq!(t2.at, due + 2 * MS);
        assert!(t2.late);
        assert_eq!(t2.lost, 0);
    }

    #[test]
    fn without_late_turns_the_refresh_is_lost_and_counted() {
        let mut p = Pacer::new(1, 0);
        let t = p.plan(1000 * P, 1000 * P, P, 2 * MS);
        let due = t.at + P;
        let t2 = p.plan(due + 2 * MS, 1001 * P, P, 2 * MS);
        assert_eq!(t2.at, due + P);
        assert_eq!(t2.lost, 1);
    }

    #[test]
    fn late_is_capped_at_a_third_of_a_refresh() {
        let p240 = 4_166_667;
        let mut p = Pacer::new(1, 3 * MS);
        let t = p.plan(1000 * p240, 1000 * p240, p240, MS);
        let due = t.at + p240;
        // 2 ms late at 240 Hz is past a third of a refresh (1.39 ms): the next refresh, one lost.
        let t2 = p.plan(due + 2 * MS, 1001 * p240, p240, MS);
        assert_eq!(t2.at, due + p240);
        assert_eq!(t2.lost, 1);
    }

    #[test]
    fn a_pause_is_not_a_loss() {
        let mut p = Pacer::new(1, 3 * MS);
        p.plan(1000 * P, 1000 * P, P, 2 * MS);
        let t = p.plan(1100 * P, 1100 * P, P, 2 * MS);
        assert_eq!(t.lost, 0);
        assert_eq!(t.at, 1100 * P + P / 2 - 2 * MS);
    }

    #[test]
    fn a_divisor_turns_every_nth_refresh() {
        let p240 = 4_166_667;
        let mut p = Pacer::new(4, 3 * MS);
        let t = p.plan(1000 * p240, 1000 * p240, p240, MS);
        // Skathi's vblank moved on by one refresh meanwhile; the cadence stays four refreshes.
        let t2 = p.plan(t.at + MS, 1001 * p240, p240, MS);
        assert_eq!(t2.at, t.at + 4 * p240);
        // Missing a turn loses four refreshes of the panel (one of mpv's).
        let t3 = p.plan(t2.at + 4 * p240 + 2 * MS, 1009 * p240, p240, MS);
        assert_eq!(t3.at, t2.at + 8 * p240);
        assert_eq!(t3.lost, 4);
    }

    #[test]
    fn the_grid_follows_a_drifting_vblank() {
        let mut p = Pacer::new(1, 3 * MS);
        let t = p.plan(1000 * P, 1000 * P, P, 2 * MS);
        // The vblank Skathi reports is 0.3 ms later than the old grid: the next point follows it.
        let vb = 1001 * P + 300_000;
        let t2 = p.plan(t.at + MS, vb, P, 2 * MS);
        assert_eq!(t2.at, vb + P / 2 - 2 * MS);
    }
}
