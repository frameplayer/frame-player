//! What is drawn when: the size the network sees, how many frames a frame of the film becomes, and at which moments.

use super::net::MULTIPLE;

/// The network's picture, the best first. Measured in animation enlarged to 4K: 720 lines are within 0.7 dB of 1080,
/// 540 lose 1 to 1.4, 360 wobble.
pub const LEVELS: [(usize, usize); 2] = [(1280, 720), (960, 540)];

/// The part of the network's picture a frame fills, and that picture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Small {
    pub vw: usize,
    pub vh: usize,
    pub w: usize,
    pub h: usize,
}

/// A small copy with the frame's own shape, never larger than the frame. `None`: too small to find anything in.
pub fn small(w: usize, h: usize, level: usize) -> Option<Small> {
    let (mw, mh) = LEVELS[level];
    // Stood on its side, a film has its lines the other way.
    let (mw, mh) = if h > w { (mh, mw) } else { (mw, mh) };
    let k = (mw as f64 / w as f64).min(mh as f64 / h as f64).min(1.0);
    let side = |n: usize| ((n as f64 * k / 2.0).round() as usize * 2).max(2);
    let (vw, vh) = (side(w), side(h));
    (vw >= 128 && vh >= 128).then(|| Small { vw, vh, w: vw.next_multiple_of(MULTIPLE), h: vh.next_multiple_of(MULTIPLE) })
}

/// Above this a display is given every other refresh: the eye gains little, and each frame is one more to draw.
const FASTEST: f64 = 150.0;

/// How many frames one of the film becomes, on a display of `hz`, played at `speed`; `None` where the film already has
/// about as many as are shown. `saving`: on battery, one new frame between two. `crowded`: the graphics card has no time
/// left to show them all, and every other refresh is enough where that still doubles the film.
pub fn rate(fps: f64, speed: f64, hz: f64, saving: bool, crowded: bool) -> Option<f64> {
    let film = fps * speed;
    if !film.is_finite() || !hz.is_finite() || film < 5.0 || hz < 20.0 {
        return None;
    }
    let mut to = hz;
    while to > FASTEST {
        to /= 2.0;
    }
    if crowded && to / 2.0 >= 2.0 * film {
        to /= 2.0;
    }
    let mut r = to / film;
    if saving {
        r = r.min(2.0);
    }
    // 23.976 on a display that says 60 or 59.94 is two and a half either way: every fifth is the film's own again.
    let half = (r * 2.0).round() / 2.0;
    if (r - half).abs() < 0.01 * half {
        r = half;
    }
    (r >= 1.2).then_some(r.min(10.0))
}

/// How near a frame of the film a moment is that frame itself.
const NEAR: f64 = 0.02;

/// The moments, as a part of the way from one frame of the film to the next.
#[derive(Debug, Default)]
pub struct Clock {
    next: f64,
}

impl Clock {
    /// Those between this frame and the next, for a frame that becomes `rate`.
    pub fn times(&mut self, rate: f64) -> Vec<f64> {
        let mut out = Vec::new();
        while self.next < 1.0 - NEAR {
            out.push(if self.next < NEAR { 0.0 } else { self.next });
            self.next += 1.0 / rate;
        }
        self.next -= 1.0;
        out
    }

    /// The next frame is shown at its own moment.
    pub fn reset(&mut self) {
        self.next = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILM: f64 = 24000.0 / 1001.0;

    #[test]
    fn the_small_copy_keeps_the_shape() {
        assert_eq!(small(3840, 2160, 0), Some(Small { vw: 1280, vh: 720, w: 1280, h: 736 }));
        assert_eq!(small(1920, 1080, 1), Some(Small { vw: 960, vh: 540, w: 960, h: 544 }));
        assert_eq!(small(3840, 1600, 0), Some(Small { vw: 1280, vh: 534, w: 1280, h: 544 }));
        assert_eq!(small(1440, 1080, 0), Some(Small { vw: 960, vh: 720, w: 960, h: 736 }));
        assert_eq!(small(1080, 1920, 0), Some(Small { vw: 720, vh: 1280, w: 736, h: 1280 }));
        // Never enlarged.
        assert_eq!(small(640, 480, 0), Some(Small { vw: 640, vh: 480, w: 640, h: 480 }));
        assert_eq!(small(160, 90, 0), None);
    }

    #[test]
    fn the_display_says_how_many() {
        assert_eq!(rate(FILM, 1.0, 60.0, false, false), Some(2.5));
        assert_eq!(rate(FILM, 1.0, 59.94, false, false), Some(2.5));
        assert_eq!(rate(24.0, 1.0, 120.0, false, false), Some(5.0));
        assert_eq!(rate(FILM, 1.0, 144.0, false, false), Some(6.0));
        assert_eq!(rate(24.0, 1.0, 240.0, false, false), Some(5.0));
        assert_eq!(rate(25.0, 1.0, 60.0, false, false), Some(2.4));
        assert_eq!(rate(24.0, 1.0, 120.0, true, false), Some(2.0));
        assert_eq!(rate(24.0, 2.0, 120.0, false, false), Some(2.5));
        assert_eq!(rate(24.0, 1.0, 120.0, false, true), Some(2.5));
        assert_eq!(rate(FILM, 1.0, 144.0, false, true), Some(3.0));
        // Halved, this would hardly add anything.
        assert_eq!(rate(FILM, 1.0, 60.0, false, true), Some(2.5));
        assert_eq!(rate(60.0, 1.0, 60.0, false, false), None);
        assert_eq!(rate(50.0, 1.0, 60.0, false, false), Some(1.2));
        assert_eq!(rate(0.0, 1.0, 60.0, false, false), None);
        assert_eq!(rate(f64::NAN, 1.0, 60.0, false, false), None);
    }

    #[test]
    fn the_moments_are_even_and_return_to_the_films_own() {
        let mut c = Clock::default();
        let near = |a: Vec<f64>, b: &[f64]| assert!(a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-9), "{a:?} {b:?}");
        for _ in 0..500 {
            near(c.times(2.5), &[0.0, 0.4, 0.8]);
            near(c.times(2.5), &[0.2, 0.6]);
        }
        c.reset();
        near(c.times(5.0), &[0.0, 0.2, 0.4, 0.6, 0.8]);
        c.reset();
        // Uneven ones too: a second of film is a second of the display.
        assert_eq!((0..25).map(|_| c.times(2.4).len()).sum::<usize>(), 60);
    }
}
