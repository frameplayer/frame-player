//! What the scrub engine's pictures are drawn with (scrub.rs): the colours and the place mpv gives the frame it
//! shows, worked out from its own properties. Where the two would not be the same picture there is no [`Look`], and the
//! engine is not used: the picture would change under the viewer at the release. Held against mpv's own frames by
//! `frameplayer --scrub-selftest`.

/// `ScrubLook` of kernels.metal.
#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Look {
    pub rgb: [[f32; 4]; 3],
    pub primaries: [[f32; 4]; 3],
    pub crop: [f32; 4],
    pub colour: [f32; 2],
    pub gamma: f32,
    pub turns: u32,
    pub curve: u32,
    pad: [u32; 3],
}

const AS_CODED: u32 = 0;
const SYSTEM: u32 = 1;
const PRIMARIES: u32 = 2;

type M3 = [[f64; 3]; 3];
const ONE: M3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

/// The film and the picture settings as mpv has them, before the engine's own part (bits a sample) is known.
#[derive(Clone, Debug, PartialEq)]
pub struct Facts {
    /// The matrix' weights of red and blue.
    weights: (f64, f64),
    full: bool,
    curve: u32,
    primaries: M3,
    exponent: f64,
    brightness: f64,
    contrast: f64,
    /// Saturation as a length and hue as an angle.
    chroma: (f64, f64),
    /// Where a colour sample lies: at its pixels' left edge, at their top.
    left: bool,
    top: bool,
    crop: [f64; 4],
    turns: u32,
    /// The picture's place in mpv's window, and that window's size.
    place: [f64; 4],
    window: (f64, f64),
}

impl Facts {
    /// `get` answers a property as its text, empty where there is none; `hdr`: the layer is a PQ one.
    pub fn read(get: impl Fn(&str) -> String, hdr: bool) -> Option<Self> {
        let num = |name: &str| get(name).parse::<f64>().unwrap_or(0.0);
        let film = |name: &str| get(&format!("video-params/{name}"));
        let weights = match film("colormatrix").as_str() {
            "bt.709" => (0.2126, 0.0722),
            "bt.601" => (0.299, 0.114),
            "bt.2020-ncl" => (0.2627, 0.0593),
            "smpte-240m" => (0.2122, 0.0865),
            _ => return None,
        };
        // A filter changes the picture in a way the engine does not know; these are known.
        if get("vf").split(',').any(|f| !f.is_empty() && !["fpsdr", "vtsuperres", "fphost", "fpmotion"].iter().any(|known| f.contains(known))) || get("icc-profile-auto") == "yes" || !get("icc-profile").is_empty() {
            return None;
        }
        let trc = film("gamma");
        let from = film("primaries");
        let light = trc == "pq" || trc == "hlg";
        let (curve, primaries) = if light != hdr {
            // HDR drawn as SDR: mpv's tone mapping.
            return None;
        } else if hdr {
            // PQ goes to a PQ layer as it is coded. HLG is mpv's to turn into PQ, by a curve of its own for the target's peak.
            if from != "bt.2020" || trc != "pq" {
                return None;
            }
            (AS_CODED, ONE)
        } else {
            // mpv leaves this curve as it is coded, and turns any other into it.
            if trc != "bt.1886" {
                return None;
            }
            let to_709 = if from == "bt.709" { ONE } else { between(chromaticities(&from)?, chromaticities("bt.709")?) };
            let system = get("vf").contains("fpsdr");
            match get("target-trc").as_str() {
                "srgb" if system => (SYSTEM, to_709),
                "auto" if !system => (if to_709 == ONE { AS_CODED } else { PRIMARIES }, to_709),
                _ => return None,
            }
        };
        let (w, h) = (num("video-params/w"), num("video-params/h"));
        let window = (num("osd-dimensions/w"), num("osd-dimensions/h"));
        if w <= 0.0 || h <= 0.0 || window.0 <= 0.0 || window.1 <= 0.0 {
            return None;
        }
        // The viewer's, `WxH+X+Y` in the film's own pixels, which the decoder's parameters do not follow; without one, the
        // file's own (Matroska's PixelCrop), which is in them.
        let of_film = match ["w", "h", "x", "y"].map(|n| num(&format!("video-params/crop-{n}"))) {
            [cw, ch, x, y] if cw > 0.0 && ch > 0.0 => [x / w, y / h, cw / w, ch / h],
            _ => [0.0, 0.0, 1.0, 1.0],
        };
        let crop = match get("video-crop") {
            c if c.is_empty() => of_film,
            c => {
                let n: Vec<f64> = c.split(['x', '+']).map_while(|n| n.parse().ok()).collect();
                let &[cw, ch, x, y] = &n[..] else { return None };
                if cw <= 0.0 || ch <= 0.0 { of_film } else { [x / w, y / h, cw / w, ch / h] }
            }
        };
        let turn = num("video-params/rotate");
        if turn % 90.0 != 0.0 {
            return None;
        }
        let (left, top) = match film("chroma-location").as_str() {
            "mpeg1/jpeg" | "center" => (false, false),
            "topleft" | "mpeg2/4/h264/topleft" | "uhd" => (true, true),
            "top" => (false, true),
            _ => (true, false),
        };
        let (l, t) = (num("osd-dimensions/ml"), num("osd-dimensions/mt"));
        let place = [l, t, window.0 - l - num("osd-dimensions/mr"), window.1 - t - num("osd-dimensions/mb")];
        if place[2] < 1.0 || place[3] < 1.0 {
            return None;
        }
        let factor = num("gamma-factor");
        Some(Self {
            weights,
            full: film("colorlevels") == "full",
            curve,
            primaries,
            exponent: 1.0 / (8f64.powf(num("gamma") / 100.0) * if factor > 0.0 { factor } else { 1.0 }),
            brightness: num("brightness") / 100.0,
            contrast: (num("contrast") + 100.0) / 100.0,
            chroma: ((num("saturation") + 100.0) / 100.0, num("hue") / 100.0 * std::f64::consts::PI),
            left,
            top,
            crop,
            turns: (turn / 90.0).rem_euclid(4.0) as u32,
            place,
            window,
        })
    }

    /// For a picture of `bits` a sample whose colour planes are `across` and `down` times smaller.
    pub fn look(&self, bits: i32, across: i32, down: i32) -> Look {
        // A sample as Metal reads it, to its code: 10 bits lie high in 16.
        let (scale, unit) = if bits == 8 { (255.0, 1.0) } else { (65535.0 / f64::from(1 << (16 - bits)), f64::from(1 << (bits - 8))) };
        let (black, luma, middle, chroma) = if self.full {
            let top = f64::from((1 << bits) - 1);
            (0.0, top, 128.0 * unit, top)
        } else {
            (16.0 * unit, 219.0 * unit, 128.0 * unit, 224.0 * unit)
        };
        let (kr, kb) = self.weights;
        let kg = 1.0 - kr - kb;
        let m = [[0.0, 2.0 * (1.0 - kr)], [-2.0 * kb * (1.0 - kb) / kg, -2.0 * kr * (1.0 - kr) / kg], [2.0 * (1.0 - kb), 0.0]];
        let (cos, sin) = (self.chroma.0 * self.chroma.1.cos(), self.chroma.0 * self.chroma.1.sin());
        let rgb = m.map(|[u, v]| {
            let (u, v) = (cos * u - sin * v, sin * u + cos * v);
            let (y, u, v) = (self.contrast / luma, self.contrast * u / chroma, self.contrast * v / chroma);
            [y * scale, u * scale, v * scale, self.brightness - y * black - (u + v) * middle].map(|n| n as f32)
        });
        let shift = |there: bool, smaller: i32| if there && smaller == 2 { 0.25 } else { 0.0 };
        Look {
            rgb,
            primaries: self.primaries.map(|r| [r[0] as f32, r[1] as f32, r[2] as f32, 0.0]),
            crop: self.crop.map(|n| n as f32),
            colour: [shift(self.left, across), shift(self.top, down)],
            gamma: self.exponent as f32,
            turns: self.turns,
            curve: self.curve,
            pad: [0; 3],
        }
    }

    /// The picture's box on a drawable of `size`, which trails mpv's window by a frame through a resize.
    pub fn place_on(&self, size: (u32, u32)) -> [f64; 4] {
        let (x, y) = (f64::from(size.0) / self.window.0, f64::from(size.1) / self.window.1);
        [self.place[0] * x, self.place[1] * y, self.place[2] * x, self.place[3] * y]
    }
}

/// Red, green, blue and white, x and y.
fn chromaticities(name: &str) -> Option<[(f64, f64); 4]> {
    let d65 = (0.3127, 0.3290);
    Some(match name {
        "bt.709" => [(0.640, 0.330), (0.300, 0.600), (0.150, 0.060), d65],
        "bt.601-525" => [(0.630, 0.340), (0.310, 0.595), (0.155, 0.070), d65],
        "bt.601-625" => [(0.640, 0.330), (0.290, 0.600), (0.150, 0.060), d65],
        _ => return None,
    })
}

fn invert(m: M3) -> M3 {
    let c = |r: usize, k: usize| {
        let (a, b, p, q) = ((r + 1) % 3, (r + 2) % 3, (k + 1) % 3, (k + 2) % 3);
        m[a][p] * m[b][q] - m[a][q] * m[b][p]
    };
    let det: f64 = (0..3).map(|k| m[0][k] * c(0, k)).sum();
    std::array::from_fn(|i| std::array::from_fn(|j| c(j, i) / det))
}

fn times(a: M3, b: M3) -> M3 {
    std::array::from_fn(|i| std::array::from_fn(|j| (0..3).map(|k| a[i][k] * b[k][j]).sum()))
}

fn to_xyz(p: [(f64, f64); 4]) -> M3 {
    let xyz = p.map(|(x, y)| [x / y, 1.0, (1.0 - x - y) / y]);
    let m: M3 = std::array::from_fn(|i| std::array::from_fn(|j| xyz[j][i]));
    let inv = invert(m);
    let s: [f64; 3] = std::array::from_fn(|i| (0..3).map(|k| inv[i][k] * xyz[3][k]).sum());
    std::array::from_fn(|i| std::array::from_fn(|j| m[i][j] * s[j]))
}

/// Linear light in one set of primaries to another with the same white.
fn between(from: [(f64, f64); 4], to: [(f64, f64); 4]) -> M3 {
    times(invert(to_xyz(to)), to_xyz(from))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn film(changes: &[(&str, &str)], hdr: bool) -> Option<Facts> {
        let plain = [
            ("video-params/colormatrix", "bt.709"), ("video-params/colorlevels", "limited"), ("video-params/gamma", "bt.1886"),
            ("video-params/primaries", "bt.709"), ("video-params/w", "1920"), ("video-params/h", "1080"), ("target-trc", "auto"),
            ("osd-dimensions/w", "2560"), ("osd-dimensions/h", "1600"), ("osd-dimensions/mt", "80"), ("osd-dimensions/mb", "80"),
        ];
        Facts::read(|n| changes.iter().chain(&plain).find(|(k, _)| *k == n).map_or(String::new(), |(_, v)| (*v).into()), hdr)
    }

    fn at(l: &Look, y: f32, u: f32, v: f32) -> [f32; 3] {
        l.rgb.map(|r| r[0] * y + r[1] * u + r[2] * v + r[3])
    }

    #[test]
    fn black_and_white_are_the_ends_of_the_range() {
        let f = film(&[], false).unwrap();
        let eight = f.look(8, 2, 2);
        let ten = f.look(10, 2, 2);
        for c in at(&eight, 16.0 / 255.0, 128.0 / 255.0, 128.0 / 255.0).into_iter().chain(at(&ten, 64.0 * 64.0 / 65535.0, 512.0 * 64.0 / 65535.0, 512.0 * 64.0 / 65535.0)) {
            assert!(c.abs() < 1e-5, "{c}");
        }
        for c in at(&eight, 235.0 / 255.0, 128.0 / 255.0, 128.0 / 255.0).into_iter().chain(at(&ten, 940.0 * 64.0 / 65535.0, 512.0 * 64.0 / 65535.0, 512.0 * 64.0 / 65535.0)) {
            assert!((c - 1.0).abs() < 1e-5, "{c}");
        }
    }

    #[test]
    fn what_mpv_would_draw_otherwise_is_refused() {
        assert!(film(&[("video-params/gamma", "pq")], false).is_none(), "HDR drawn as SDR is tone-mapped");
        assert!(film(&[("video-params/colormatrix", "dolbyvision")], true).is_none());
        assert!(film(&[("video-params/gamma", "hlg"), ("video-params/primaries", "bt.2020")], true).is_none());
        assert!(film(&[("vf", "yadif")], false).is_none());
        assert!(film(&[("vf", "@fpmotion:fpmotion")], false).is_some());
        assert!(film(&[("video-params/gamma", "gamma2.8")], false).is_none());
        assert!(film(&[("target-trc", "srgb")], false).is_none(), "a curve of the viewer's own");
        assert!(film(&[("video-params/gamma", "pq"), ("video-params/primaries", "bt.2020"), ("video-params/colormatrix", "bt.2020-ncl")], true).is_some());
    }

    #[test]
    fn a_crop_is_a_share_of_the_film() {
        assert_eq!(film(&[("video-crop", "960x540+480+270")], false).unwrap().crop, [0.25, 0.25, 0.5, 0.5]);
        let own = [("video-params/crop-w", "1920"), ("video-params/crop-h", "810"), ("video-params/crop-y", "135")];
        assert_eq!(film(&own, false).unwrap().crop, [0.0, 0.125, 1.0, 0.75]);
        assert_eq!(film(&[("video-crop", "0x0+0+0")], false).unwrap().crop, [0.0, 0.0, 1.0, 1.0]);
    }

    #[test]
    fn the_box_follows_the_drawable() {
        let f = film(&[], false).unwrap();
        assert_eq!(f.place_on((2560, 1600)), [0.0, 80.0, 2560.0, 1440.0]);
        assert_eq!(f.place_on((1280, 800)), [0.0, 40.0, 1280.0, 720.0]);
    }

    #[test]
    fn white_stays_white_between_primaries() {
        for r in between(chromaticities("bt.601-525").unwrap(), chromaticities("bt.709").unwrap()) {
            assert!((r.iter().sum::<f64>() - 1.0).abs() < 1e-9);
        }
    }
}
